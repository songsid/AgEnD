import { measureSyncWork } from "../sync-work-attribution.js";
import type { KiroLogLaunch } from "../kiro-log-gate.js";
import type { KiroTranscriptLaunch } from "../transcript-sources.js";
import { execFileSync } from "node:child_process";
import { accessSync, constants, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { codexHostSelection } from "../codex-host-selection.js";

/** Observable execution state derived from the active CLI pane. */
export type InstanceState = "idle" | "working" | "stuck";

/** Interaction metadata is presentation only; execution/lifecycle gates remain three-valued. */
export type InteractionKind = "permission" | "dangerous_command" | "login" | "dialog" | "grok_free_usage" | "kiro_choice" | "suspected_terminal_input" | "safety_review" | "policy_recourse";
export interface CodexTranscriptLocation {
  sessionsDir: string;
  resumed: { path: string | null; id: string } | null;
}
export interface InteractionOwner {
  bootId: string;
  spawnGeneration: number;
  launchAttempt: number;
  launchFenceEpoch: number;
}
export interface InteractionSnapshot {
  phase: "clear" | "candidate" | "waiting" | "unverified";
  kind: InteractionKind | null;
  /** Code-owned category, never a captured command, path, or credential. */
  reason: InteractionKind | null;
  episode: number | null;
  owner: InteractionOwner;
  since: number | null;
  observedAt: number | null;
  confirmedAt: number | null;
  ageMs: number | null;
  stale: boolean;
  suspected: boolean;
}

/** Point-in-time state returned by the daemon's IPC state query. */
export interface InstanceStateSnapshot {
  state: InstanceState;
  /** Milliseconds since the pane content last changed. */
  unchangedForMs: number;
  /** Unix timestamp of the most recent successful pane observation. */
  observedAt: number;
  /** Unix timestamp of the most recent state transition. */
  stateChangedAt: number;
  interaction?: InteractionSnapshot;
}

export interface McpServerEntry {
  command: string;
  args: string[];
  env: Record<string, string>;
}

/**
 * The installed CLI cannot run this instance as configured without changing
 * what it is — e.g. a kiro-cli that no longer offers the engine the instance's
 * conversation lives in (#1109). Thrown by buildCommand before anything is
 * launched. The fleet reports it and does not auto-retry: the same binary
 * refuses the same way until someone changes the binary or the config.
 */
export class UnsupportedCliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsupportedCliError";
  }
}

/** Kiro's retired Classic launch must remain visible even though no pane was started. */
export class KiroCompatibilityError extends UnsupportedCliError {}

/** A retained conversation cannot be selected safely. Stop without retry; this is not a CLI/engine incompatibility. */
export class ResumeBlockedError extends UnsupportedCliError {
  constructor(message: string, readonly remedy: string) { super(message); this.name = "ResumeBlockedError"; }
}

/** M-5996: repeated starts could not resume the conversation. It is kept, and a person decides between another try and a new one. */
export class ResumeHeldError extends ResumeBlockedError {
  constructor(message: string, readonly attempts: number) { super(message, ""); this.name = "ResumeHeldError"; }
}

/** See CliBackend.agentSwitch. */
export interface BackendAgentSwitch {
  agent: string;
  /** The switch was already confirmed for this conversation: the layout is only checked. */
  alreadyConfirmed: boolean;
  /** The agent the live layout shows, or null when it cannot be read. */
  readActive(pane: string): string | null;
  command: string;
  /**
   * Records the confirmed switch; returns what the instance's operator should know. `quiet` (#1794): changes nothing
   * for the user and needs nothing from them — logged and kept on the instance's Log tab, not posted to its topic.
   */
  confirm(): BackendLaunchWarning[];
}

/** A launch-time warning; see BackendAgentSwitch.confirm for `quiet`. */
export interface BackendLaunchWarning { message: string; quiet?: boolean }

/** See CliBackend.sessionProof. */
export interface BackendSessionProof {
  /** The conversation this launch resumed by id, or null on a fresh start. */
  pinned: string | null;
  sessionIdCommand: string;
  /** `/title <instance name>`, or null when the name cannot be sent. */
  titleCommand: string | null;
  /**
   * #2683: the composer as a one-line command sees it: `""` when positively empty, the typed text of a one-row draft,
   * or null when it cannot be read (busy, another mode, no composer). Only `""` admits a command.
   */
  readComposer(pane: string): string | null;
  /** #2683: the id in kiro's `/session-id` alert (`"none"` included), only where that alert is painted; else null. */
  readSessionIdAlert(pane: string): string | null;
}

export interface CliBackendConfig {
  /** Server-owned reference only; never a secret value or accepted web/backend option. */
  managedClaudeCredential?: import("../claude-credential-launch.js").ManagedClaudeBinding;
  /** Server-owned Classic policy only; not a field accepted from tool arguments. */
  classicRestriction?: import("../classic-cli-guard.js").ClassicRestrictedPlan;
  workingDirectory: string;
  instanceDir: string;
  instanceName: string;
  /** M-4515: the agent's display name (`instances.<name>.display_name`), when it has one. */
  displayName?: string;
  mcpServers: Record<string, McpServerEntry>;
  /**
   * S-341: "Only AgEnD connectors" (`instances.<name>.only_agend_connectors`): the CLI loads only `mcpServers`, none
   * of its own. A backend that supports it applies it after `checkOnlyAgendConnectors` (src/agend-connectors-only.ts).
   */
  onlyAgendConnectors?: boolean;
  skipPermissions?: boolean;
  model?: string;
  /** Reasoning effort for backends that take it as a launch flag. */
  effort?: string;
  /**
   * AGEND-181: ask the CLI to write its thinking summaries to its transcript (Claude Code's `showThinkingSummaries`:
   * without it the transcript's thinking blocks are empty). Set only while `web.log_thinking` is on (off by default: then nothing of Claude's settings is touched);
   * read at each launch, so a running instance picks it up when it next starts.
   */
  thinkingSummaries?: boolean;
  /** Kiro-only UI/agent profile. Defaults to "legacy". */
  kiroUi?: "legacy" | "tui" | "v3";
  /** When true, backend should not resume a previous session (crash recovery). */
  skipResume?: boolean;
  /** Checked by the daemon at launch, never supplied by backend options. */
  conversionReference?: string;
  /** Daemon-owned same-session CLI repair only; never a new conversation fallback. */
  resumeSessionId?: string;
  /** M-5961 (claude-code): exactly this conversation, resumed or begun under this id. The daemon's record decides; nothing else is asked. */
  claudeConversation?: { id: string; resume: boolean };
  /** Fleet instructions content to inject into the CLI's additive system prompt mechanism. */
  instructions?: string;
  /** Agent communication mode: "mcp" (default) or "cli" (HTTP endpoint). */
  agentMode?: "mcp" | "cli";
  /** Health server port for CLI mode (agend-agent connects here). */
  agentPort?: number;
  /** Per-backend options merged from fleet defaults + instance config (e.g. { provider: "glm" }). */
  backendOptions?: Record<string, unknown>;
  /**
   * #2072: a credential profile's login store (credentialProfileStoreHome), for a probe that reads an ACCOUNT's
   * catalog — claude-code's `GET /v1/models` then uses that profile's token, not the default login's.
   */
  credentialStoreHome?: string;
  /** Daemon-owned explicit catalog discovery; ordinary probes retain their documented fallback. */
  catalogDiscovery?: boolean;
  /** Fleet-owned directory for a Codex catalog child's sign-in reservation. */
  codexCatalogDataDir?: string;
  /** Daemon-owned localhost Muse usage relay, prepared before spawn. */
  museBaseUrl?: string;
  /**
   * Working directories of the OTHER configured instances on the same backend,
   * read lazily. Codex needs it only when its session DB is unreadable, to
   * decide whether `resume --last` could take a sibling worktree's session
   * (#984). Kiro's pre-ledger adoption (#1624) needs the complete fleet +
   * ClassicBot roster, including stopped instances, to prove an unshared cwd.
   * Absent means "unknown", which a backend must treat as unsafe.
   */
  peerWorkingDirectories?: () => string[];
}

/** Action to take when an error pattern is detected in PTY output. */
/**
 * `nudge_continue`: a transient failure of a turn the CLI otherwise survived intact (Codex "model is at capacity"): the
 * context is still live, so after a pause the daemon tells the agent to keep going — it does not restart or switch model.
 */
export type ErrorActionType = "notify" | "failover" | "restart" | "pause" | "backoff_restart" | "nudge_continue";

/** Categorizes detected errors for logging and response. */
export type ErrorType = "rate_limit" | "auth_error" | "crash" | "network" | "quota" | "timeout" | "model_error" | "config_error" | "outdated_cli" | "stale_auth";

export interface ErrorPattern {
  /** Optional low-usage reminder; delivered once per account by the usage evaluator instead. */
  quotaAdvisory?: true;
  pattern: RegExp;
  type: ErrorType;
  action: ErrorActionType;
  /** Human-readable description for notifications. */
  message: string;
  /** Build the notification text from the regex match, when a static string
   * would lose information the user needs. `message` stays the fallback for
   * when the match can't be re-derived. Receives the LAST match in the pane,
   * i.e. the most recent occurrence. */
  formatMessage?: (match: RegExpMatchArray) => string;
  /** The short line a person reads (src/quota-notice.ts), built when it fires so it is in the fleet's language; with
   * it the incident is posted as that line, and `message` stays the English one for logs and webhooks. Receives the
   * last match, or null when it can't be re-derived. */
  notice?: (match: RegExpMatchArray | null) => string;
  /** Run the backend's live quota check before surfacing a quota notice. */
  verifyQuota?: boolean;
  /** M-4946: false for per-pool/plan limits that already show in their own usage bucket and must not overwrite the whole account's Usage row (Antigravity). Defaults to true when omitted. */
  accountCap?: boolean;
  /** A quota pause the live usage-window check cannot judge (codex workspace credits and spend caps are not one of
   * its windows): pause without asking it. Only for rows anchored to the CLI's own error decoration. */
  skipUsageVerify?: boolean;
  /** Occurrences already on the first live composer of a spawn are resumed history (codex reprints its error rows
   * on resume), not a new incident: only later ones count. */
  historyUntilLiveComposer?: boolean;
  /** Skip the 5-min per-type notification cooldown so every occurrence notifies
   * (e.g. Kiro "Response timed out" — each timeout should reach the user). */
  skipCooldown?: boolean;
  /** Don't enter the "waiting for recovery" state after this error. Use for
   * self-recovering errors (e.g. a timeout — the CLI is back at its prompt
   * immediately) whose backend ready-pattern only matches the startup banner,
   * so waiting would block ALL future error detection forever. */
  skipRecoveryWait?: boolean;
  /** The CLI is still working the request this notice is about (e.g. Claude Code
   * retrying an API call): it has NOT interrupted itself, so the lifecycle keeps
   * the turn's Cancel button instead of retiring it. */
  inProgress?: boolean;
  /** This error is a property of the BACKEND (its service is unreachable), not
   * of one instance: every instance on that CLI fails at once. The lifecycle
   * then records a fleet-level backend outage, notifies ONCE fleet-wide instead
   * of per instance, and the daemon stops spending `--resume` attempts (and
   * sessions) on it while it lasts. Only meaningful with type "network". */
  fleetWide?: boolean;
}

/** A selectable model, surfaced by `/model` (id is what gets applied). */
export interface ModelOption {
  id: string;
  label: string;
  description?: string;
  /** Context window the account API reports for this model (claude `max_input_tokens`); absent when unknown. */
  maxInputTokens?: number;
  /**
   * The effort levels this model accepts, in AgEnD's canonical order (claude `capabilities.effort`). `[]`: the model
   * has no effort setting (Haiku 4.5); absent: unknown, so the backend's own list applies.
   */
  effortLevels?: string[];
}

/** How long a cached CLI env (`<AGEND_HOME>/cli-env/<backend>.json`) is valid; after that nothing may read it. */
export const CLI_ENV_TTL_MS = 24 * 60 * 60 * 1000;

/** What a CLI's input box holds (CliBackend.readInputRow). */
export interface InputBox {
  /** The typed text, rows joined with "\n", without the prompt glyph or continuation indent; "" when empty. */
  text: string;
  /** Pastes the CLI shows collapsed (`[Pasted text #3 +11 lines]`): the pasted text itself is NOT in `text`. */
  collapsedPastes: number;
  /**
   * The CLI holds a queue of submitted messages attached to this box, as the reader can vouch for structurally
   * (claude-code: the queued placeholder in the box and the queue marker right above it, #1169). Absent otherwise.
   * A reader backend's queue evidence is this, never a marker matched anywhere on the pane.
   */
  queued?: boolean;
  /**
   * M-4323: how many entries that queue holds, when the reader can count them (muse). Lets a second hand-off into a
   * queue that is already there show as new; absent, the queue counts as one.
   */
  queuedEntries?: number;
  /**
   * #5068: whether the reader could tell how many entries the queue holds (muse). false: queue-shaped rows run off the
   * screen or do not parse — a queue may be there that cannot be counted, so no count on this screen proves anything.
   * Absent: the reader does not count entries.
   */
  queueKnown?: boolean;
  /** #5068: the text of the queue's last entry, its rows joined by spaces (muse), when the queue reads. */
  lastQueuedEntry?: string;
}

/** The composer's state (CliBackend.readSteerComposer, #1405): an empty composer's interrupt mode, or typed text in it. */
export type SteerComposerMode = "steer" | "queue" | "idle" | "text";

/** Result of probing a CLI backend's environment at startup (cached to disk). */
export interface CliEnv {
  backend: string;
  version?: string;
  authenticated?: boolean;
  currentModel?: string;
  models: ModelOption[];
  /**
   * Extended account catalog behind the "/model → more models" tier (claude:
   * live `GET /v1/models` plus [1m] variants). Kept separate from `models` so
   * the quick-pick tier stays short.
   */
  apiModels?: ModelOption[];
  /** Explicit catalog probe could not refresh its account tier, even if static aliases are available. */
  catalogRefreshFailed?: boolean;
  /**
   * Effort levels the CLI's own `--help` lists (antigravity, #1328), in AgEnD's canonical order. `[]`: the help was
   * read and lists none (the fallback applies); absent: the help could not be read.
   */
  effortLevels?: string[];
  /**
   * The binary file the probe ran (antigravity, #1825): what is at `path`, by size and mtime. While that same file is
   * installed, its catalog and levels still describe it past the TTL — the launch and /effort read them by it.
   */
  binary?: CliBinaryIdentity;
  /** Epoch ms the probe ran (drives the cache TTL). */
  probedAt: number;
}

/** A binary file, as `stat` sees it (no CLI runs): its path, size and mtime. */
export interface CliBinaryIdentity { path: string; size: number; mtimeMs: number }

/** The identity of the file at `path`, or null when it cannot be stat'ed. */
export function cliBinaryIdentity(path: string): CliBinaryIdentity | null {
  try {
    const st = statSync(path);
    return st.isFile() ? { path, size: st.size, mtimeMs: st.mtimeMs } : null;
  } catch { return null; }
}

/** Backends whose installed CLI versions are surfaced by `/sysinfo`. */
export const SYSINFO_BACKEND_IDS = ["claude-code", "codex", "kiro-cli", "grok", "antigravity", "muse"] as const;
export type SysInfoBackendId = typeof SYSINFO_BACKEND_IDS[number];

/** A cached version snapshot; `probing` means no cached version is available yet. */
export interface BackendCliVersionInfo {
  version: string | null;
  probing: boolean;
}
export type BackendCliVersionSnapshot = Record<SysInfoBackendId, BackendCliVersionInfo>;

/** Timeout on the `<binary> --version` step of a CLI env probe. */
export const CLI_PROBE_VERSION_TIMEOUT_MS = 5_000;

/**
 * Longest timeout carried by any single leaf operation inside a CLI env probe —
 * the catalog fetch in the claude-code probe, which uses this constant.
 */
export const CLI_PROBE_LONGEST_LEAF_MS = 8_000;

/**
 * Longest chain of bounded steps a CLI env probe runs back to back: the version
 * check followed by the catalog fetch.
 *
 * Derived from the two constants above rather than written out, so raising
 * either step raises this automatically. A caller that imposes its own deadline
 * must clear THIS, not merely the longest single leaf: a deadline above 8s but
 * below 13s still truncates a probe that would have succeeded, which is the
 * "bound the chain, not the leaf" lesson from the usage hang.
 *
 * Note this covers the bounded steps only — `listModels` carries no explicit
 * timeout of its own, so a probe can still exceed this. That is what the
 * caller's deadline is a backstop for.
 */
export const CLI_PROBE_LONGEST_CHAIN_MS = CLI_PROBE_VERSION_TIMEOUT_MS + CLI_PROBE_LONGEST_LEAF_MS;

/** Parse a CLI version probe into its first bounded output line. */
export function parseCliVersionOutput(output: string): string | undefined {
  return output.trim().split(/\r?\n/, 1)[0]?.trim().slice(0, 80) || undefined;
}

/** Best-effort `<binary> --version` (first line, trimmed). Never throws. */
export function probeCliVersion(binaryPath: string, env?: NodeJS.ProcessEnv): string | undefined {
  try {
    const out = execFileSync(binaryPath, ["--version"], {
      encoding: "utf-8",
      timeout: CLI_PROBE_VERSION_TIMEOUT_MS,
      stdio: ["ignore", "pipe", "ignore"],
      ...(env ? { env } : {}),
    });
    return parseCliVersionOutput(out);
  } catch { return undefined; }
}

/** #2675: one row of a card's list — an option, or a sub-option on a sub-options page. `n` counts from 1. */
export interface RemoteCardOption {
  n: number;
  title: string;
  recommended: boolean;
  description: string | null;
  /** A filtered CLI card retains the physical row, independent of its displayed choices. */
  row?: number;
  /**
   * The one key that answers this option, with no cursor walk. A static report closes with q, never Enter. M-4111: a
   * screen with no options, only a footer (Claude's "Enter to continue · Esc to cancel"), answers each with its key.
   * Only a code-owned reader sets this.
   */
  submitKey?: "q" | "Enter" | "Escape";
  /** Code-owned human confirmation before a session-changing choice. */
  confirmation?: { title: string; message: string; confirmLabel: string };
  /** M-3757: a plain subtitle shown under the option's button (the CLI's own label stays the button's words). */
  hint?: string;
  /**
   * M-3757: a usage-credits choice: asks to be confirmed in words that name the agent (remoteCardPrompt builds them,
   * since only it knows whose card this is). `picker`: Claude's /model picker variant, where the choice moves the agent to `model`.
   */
  usageCredits?: { model: string; picker: boolean };
  /** M-3757: what the option does, read from its label: the compact card names it in the UI's language. */
  role?: RemoteCardRole;
  /** Sub-options page only: whether its box is ticked. */
  checked?: boolean;
}

/** M-3757: an option of Claude's usage-credits prompt, by what it does. */
export type RemoteCardRole = "switch" | "credits" | "not-now" | "keep" | "admin" | "upgrade";
/** M-3757: a card the dashboard shows in its compact form (a one-line title and the options by role, the CLI's words folded). */
export interface RemoteCardView {
  kind: "usage-credits"; agent: string; model: string; target: string | null; picker: boolean;
  /** The CLI's own words (its question and option labels), shown only when asked for. */
  raw: string;
}

/**
 * #2675: a question a CLI shows in place of its composer (kiro V3's agent Question card), read from the pane so that a
 * person can answer it from the chat. `identity` is what is being asked — the title, the question and the rows' titles —
 * never the cursor, a tick or a typed answer, so moving through the card does not make it another card.
 */
export interface RemoteQuestionCard {
  kind: "question";
  identity: string;
  /** `Question`, or `<name> > Question`. */
  title: string;
  question: string;
  /** options: the numbered options; suboptions: an option's `[✓]` rows; freetext: a typed answer is being written. */
  page: "options" | "suboptions" | "freetext";
  options: RemoteCardOption[];
  /** The card offers a typed answer (`Type a different answer…` or its feedback variant). */
  freeText: boolean;
  /** The `❯` row: an index into options, options.length for the typed-answer row; null on the freetext page. */
  cursor: number | null;
  /** freetext page: what the typed-answer row shows (a long answer is clipped at the card's edge). */
  typed: string | null;
  /** The card's width in columns (its dividers'): how long a typed-answer row clipped at the edge is. */
  rowWidth: number;
  /** Horizontal option strip (e.g. OpenCode `Allow once   Always allow   Reject`): walk with Left/Right, not Up/Down. */
  horizontal?: true;
  /**
   * #2910 D4: Esc is not offered — on this dialog it is not a harmless skip (Claude's trust screen exits the CLI); its
   * own options say every choice there is (selection-card.ts).
   */
  noSkip?: true;
  /**
   * M-4287: typing reaches the typed answer only with the cursor on its row (Muse's "Tell Muse what to do instead"):
   * a typed answer first walks there. Elsewhere any typed character starts it (Kiro, Claude).
   */
  typeOnRow?: true;
  /** Legacy CLI-dialog marker (#2910 D4). #3334 also posts it in chat, with owning-adapter fleet-admin authority. */
  webOnly?: true;
  /**
   * #3731: a permission request of an ACP agent (`skipPermissions: false`). It is not keyed into a terminal: the buttons answer
   * the agent over the protocol, so the card's closing line and its expiry say that instead of pointing at the pane / View.
   */
  acpPermission?: true;
  /** Only a unique reject_once may be automated, including overflow found at chat render time. */
  acpCanDeny?: boolean;
  /** The step store could not preserve the full permission preview. */
  acpOverflow?: "deny" | "review";
  /** A command or permission decision. Chat must not offer approval from a partial preview. */
  approval?: true;
  /** A CLI-owned selection may change trust or policy. Restrict previews without automatically keying it. */
  reviewInFull?: true;
  /** Safety decisions require a signed-in human; script-token prompt clicks cannot answer them. */
  humanOnly?: true;
  /** M-3757: the usage-credits prompt's models, for the compact card (the agent is named where the card is posted). */
  /** Provider-policy recourse: preserve its semantic reason when the remote card folds the wait. */
  policyRecourse?: true;
  usageCreditsPrompt?: { model: string; target: string | null; picker: boolean };
}

/**
 * #2675: an MCP server's request for input (kiro V3's `Input requested` card). Only declining or cancelling it is done
 * from the chat: its fields and links stay in the pane. `rows` is the card's body with the URL row masked.
 */
export interface RemoteInputCard {
  kind: "input";
  identity: string;
  server: string;
  mode: "form" | "url";
  rows: string[];
  /** The rows that are actions (Submit, Decline, Open in browser, …), in order. */
  actions: string[];
  /** The text of the `❯` row. */
  cursorRow: string;
}

export type RemoteCard = RemoteQuestionCard | RemoteInputCard;

/** What proves a dialog's answer: a new row on the screen, or (M-6008) what the CLI itself wrote down since, bound to the moment before the last key. */
export interface AnswerProof { count(pane: string): number; newest(pane: string): boolean; written?(): boolean }

/** A dialog that may appear at runtime and needs auto-dismissal via key sequences. */
export interface RuntimeDialog {
  /** Exclude this hold from generic assistant/automatic prompt handling. */
  humanOnly?: true;
  /** Pattern to detect the dialog in PTY output. */
  pattern: RegExp;
  /** Key sequence to dismiss: strings are literal text, "Up"/"Down"/"Enter"/"Escape" are special keys. */
  keys: string[];
  /** Human-readable description for logging. */
  description: string;
  /**
   * While this dialog is on screen the pane is NOT deliverable: no paste, no
   * Enter, no native-queue or steer hand-off. Opt-in on purpose — the delivery
   * gate runs on every ordinary message against the whole viewport, so only
   * patterns that cannot match transcript prose belong here (require the
   * dialog's structure: selector glyph, numbered options, exact wording).
   * Absent means the runtime scanner may still auto-dismiss the dialog, but
   * delivery is not held for it.
   */
  blocksDelivery?: boolean;
  /**
   * When present, decides whether the dialog is the CURRENT interactive region
   * of the pane — typically bottom-anchored: the menu rows are the last thing
   * on screen apart from the dialog's own footer, and no ready prompt follows
   * them. Used instead of `pattern` wherever a match would block delivery or
   * send keys; `pattern` stays the cheap identity/pre-filter. Without it a
   * transcript that quotes the dialog verbatim (a pasted pane capture, this
   * very bug being discussed) would count as a live dialog and receive keys.
   */
  isActive?(pane: string): boolean;
  /**
   * M-4044: called once by the runtime poller as soon as the last of `keys` was accepted (each write accepted), before
   * any wait or verification. A dialog whose answer is a one-time authorization (grok's Stop-subagents answer for AgEnD's own Stop)
   * spends it here, so a dialog still showing — or an identical one replacing it — is not answered again.
   */
  onAnswered?(): void;
  /**
   * M-4238: an answer worth a line on the agent's Log tab. When the last of `keys` was accepted, the daemon emits
   * `dialog_answer_logged` with this code-owned event type and `detail()` (read before `onAnswered`); the fleet writes it
   * to the event log. Only for answers that make a choice a person would want to see.
   */
  answerLog?: { event: "claude_account_copied"; detail: () => Record<string, unknown> };
  /**
   * M-4417: positive evidence that the logged answer took effect. Called once when the answer is logged, it binds what it
   * proves to that answer (null: nothing to prove). The daemon counts `count` in the scrollback at once (the baseline),
   * then watches for a short while: proof is one MORE such row than the baseline, and `newest` holding on the screen —
   * the key's acceptance, or an old row back in view, is not proof. Only then `dialog_answer_confirmed`. Never runs a key.
   */
  answerConfirmed?: () => AnswerProof | null;
  /**
   * WHICH request the dialog is showing — the text that identifies it (what is being asked, about which path or
   * command), verbatim, excluding anything that merely ticks (a spinner, a timer, a status line). Two screens with
   * equal identity are the same request; different identities are different requests. Return null when the dialog is
   * not live. Optional: without it the daemon can only compare whole screens, and treats any difference as "not
   * proven either way" (it never concludes that a request was replaced, so it keeps the dialog's parked clock running).
   * Must be a pure function of the pane and must not be logged or sent anywhere: it can hold command arguments.
   */
  requestIdentity?(pane: string): string | null;
  /**
   * Recognise the dialog but NEVER answer it. Implies `blocksDelivery`. If it
   * persists, the daemon reports it for a human. Use for dialogs whose default
   * option is destructive when the exact shape is not the one we know how to
   * navigate — e.g. a variant of Claude's session-resume prompt, where a blind
   * Enter picks "Resume from summary" and drops the full context. `keys` is
   * ignored.
   */
  holdOnly?: boolean;
  /**
   * This dialog owns stdin while it is visible.  Unlike a generic runtime
   * dialog, the daemon exposes the state separately so the pane monitor can
   * suppress false stuck/auto-pause decisions while a CLI is waiting for a
   * human choice.
   */
  inputBlocked?: boolean;
  /**
   * #2675: read the live card for a person to answer from the chat (null when it is not live). Only hold-only dialogs
   * carry one; the daemon answers it on a verified cursor, one key at a time, never with `keys`.
   */
  remoteCard?(pane: string, columns?: number): RemoteCard | null;
  /** Re-read pane width for cards that need it to distinguish wrapped text from a real border. */
  remoteCardUsesPaneWidth?: boolean;
  /**
   * M-5671: this dialog can be taller than the window. "grow": its top is off the screen, so the daemon makes the
   * window taller and reads it again; "keep": it is on screen in full, and the window stays as it is until it closes.
   */
  tallWindow?: "grow" | "keep";
  /**
   * M-5670: read the live card from a styled pane capture (`capture-pane -p -e`) when selection is shown only by ANSI
   * SGR highlight (e.g. OpenCode's horizontal buttons). Called by the daemon only while this dialog is active.
   */
  remoteCardStyled?(styledPane: string): RemoteCard | null;
  /** Optional static presentation category; only structural predicates qualify. */
  interactionKind?: InteractionKind;
  /**
   * AgEnD answers this dialog itself (`keys`), so while it is on screen nobody else is waiting to: it is not a person's
   * interaction (no awaiting_input, no Needs-you item) unless its answers are reported as ignored. Without it, a
   * dialog the runtime scanner closes ~5 s after it paints raced the Needs-you ping (#2844).
   */
  answeredByAgend?: boolean;
  /**
   * This dialog only paints for a live incident: the newest `historyUntilLiveComposer` error row on screen with it is
   * the current failure, never resumed history, even when no live composer was seen before it in this spawn (#2844).
   */
  marksLiveIncident?: boolean;
  /**
   * #2872: the incident this dialog IS, raised once AgEnD's own keys are verified to have closed it (verifyAfterKeys):
   * a quota modal that leaves no error row behind (grok's weekly limit) still pauses the instance with one notice.
   * Never from the pane: a stale screen cannot raise it, so a wake cannot pause again on it.
   */
  dismissIncident?: { type: ErrorType; action: ErrorActionType; message: string; notice?: string | ((pane: string) => string); accountCap?: boolean };
  /**
   * #2872: send `keys` that are not special keys as typed characters (`send-keys -l`), never as a paste: a paste ends
   * with Enter, which on a picker submits the option under the cursor.
   */
  literalKeys?: boolean;
  /** #2872: the parked notice adds this advice (Claude's session-resume prompt only). */
  parkedAdvice?: "claude-resume" | "claude-account-owner" | "codex-hooks-review" | "claude-mcp-signin";
  /**
   * A held dialog that a sibling entry could have answered automatically: why it didn't, as log fields (daemon.log, once
   * per hold). Log only, never shown in a channel; null when there is nothing to add.
   */
  heldReason?: (pane: string) => Record<string, unknown> | null;
  /** What the daemon answered, as log fields, written with its "dismissing" line (log only; null: nothing to add). */
  answerDetail?: (pane: string) => Record<string, unknown> | null;
  /**
   * The daemon may re-read the pane under the write lock after sending these
   * keys.  This is intentionally opt-in: most dialogs are fire-and-forget,
   * while safety-critical dialogs must prove that the prompt disappeared
   * before any follow-up system message is submitted.
   */
  verifyAfterKeys?: boolean;
  /**
   * Send the notice only after {@link verifyAfterKeys} observes this dialog
   * gone.  The text is code-owned and must never include command arguments.
   */
  postDismissNotice?: { text: string; label: string; retryAfterDismissal?: boolean;
    /** M-4433: the notice built from the screen that was answered (code-owned, never command arguments); `text` if it throws. */
    build?: (pane: string) => string;
    /**
     * Prism #5165 P2: the request on this screen ONLY when its card is complete and positively identified (a partial
     * repaint gives null), never logged or sent. When the screen right after the key shows a complete request different
     * from the answered one, the answered prompt is proven gone and its notice is confirmed; otherwise nothing is.
     */
    completeRequest?: (pane: string) => string | null };
  /**
   * #5906: AgEnD declined something in the agent's name: why, in code-owned words (never the command), from the screen that was
   * answered. Told to the person once the prompt is proven gone after the key. Needs {@link postDismissNotice}.retryAfterDismissal.
   */
  declinedReason?: (pane: string) => string;
  /**
   * A key used only for the daemon's generation fence.  Implementations must
   * return a stable, non-secret value; never include pane contents or tokens.
   */
  autoResolutionKey?: string;
  /**
   * Each named safety phase is claimed once for the physical launch attempt, shared by startup and runtime.
   * A redraw, a clear screen or an uncertain send ACK never releases it. Requires a code-owned autoResolutionKey.
   * Absent retains the existing per-visible-dialog behavior.
   */
  oncePerLaunch?: boolean;
  /**
   * The keys are safe to send AGAIN on the same screen (every meaning they can have there keeps the session — e.g.
   * Escape on Claude's cold-resume prompt). A CLI that paints a menu before it takes input drops a key sent too early;
   * a one-shot answer would then leave the dialog up for good. With this set, the claimed answer may be re-sent — at
   * most `max` sends in all while the dialog stays visible, each only once the same dialog is still on screen at least
   * `afterMs` after the previous send. Requires verifyAfterKeys and a code-owned autoResolutionKey; never with
   * oncePerLaunch. The dialog's own isActive must be exact: anything else on screen is never sent these keys.
   */
  retrySafe?: { max: number; afterMs: number };
}

/**
 * A self-clearing TUI phase during which an input row may be visible but Enter
 * is not accepted (for example Codex while it paints `Resuming session…`).
 *
 * This is deliberately separate from {@link RuntimeDialog}: nobody should send
 * keys to clear it, so the delivery path may wait for it while holding the pane
 * write lock without starving the dialog dismisser.  Implementations must make
 * `isActive` structural and current-screen-aware.  A loose whole-pane match can
 * be triggered by transcript prose quoting the very diagnostic text.
 */
export interface InputUnavailableTransient {
  /** Cheap identity/pre-filter; never authoritative by itself. */
  pattern: RegExp;
  /** Human-readable description for bounded-wait diagnostics. */
  description: string;
  /** Whether this transient owns the current interactive screen. */
  isActive(pane: string): boolean;
}

/**
 * A dialog that may appear during CLI startup (trust prompts, session pickers, etc.).
 * With `fatal` set, the screen cannot be dismissed by keypresses (e.g. a corrupt
 * claude.json modal whose only choices are "exit" and "reset config"): the daemon
 * reports the error instead of sending keys — `keys` is ignored and should be [].
 * This must be detected as a dialog, not left to the ready check: such modals
 * often contain the `❯` selector that ready patterns match, so they would
 * otherwise pass as ready and queued messages would be typed into the modal.
 */
export type StartupDialog = RuntimeDialog & {
  fatal?: { type: ErrorType; action: ErrorActionType; message: string };
};

/** A CLI's live input box as drawn (#829): its rows, and the pane width they were wrapped to. */
export interface InputDraft {
  rows: readonly string[];
  width: number;
}

export interface CliBackend {
  /** Observation ownership only; never a model-selection capability. */
  modelObservationLaunch?(): import("../claude-model-observation.js").ClaudeModelLaunch;
  /** Metadata-only proof binding for an ordinary local managed Claude launch. */
  credentialObservationLaunch?(): {launch:import("../claude-model-observation.js").ClaudeModelLaunch;binding:Readonly<import("../claude-credential-launch.js").ManagedClaudeBinding>;sourceCurrent():boolean} | null;
  /** The CLI binary name (e.g. "claude", "codex", "agy") */
  readonly binaryName: string;

  /**
   * Opt in to the human-turn reply completion guard.  The guard treats a
   * busy→idle edge with no adapter-confirmed `reply` as a delivery incident and
   * may ask the model once to send the missing conclusion.  Absent means false;
   * enable only after the backend's turn-end signal has been replay-tested.
   */
  readonly replyCompletionGuard?: boolean;

  /**
   * #1510: the guard's turn end must also be read from the CLI's own transcript (the source's `turns`): the turn that
   * took the delivery ended, and nothing started since. Without that evidence (no source, the delivery not found in
   * the transcript followed) no recovery starts. Absent means the pane alone decides, as for claude-code and kiro.
   */
  readonly turnEndFromTranscript?: boolean;

  /**
   * Whether the CLI accepts Enter-submitted input while it is busy and queues
   * that input for a later turn, or for the running turn's next step (Claude Code
   * at a tool boundary, Codex after the next tool call, muse at the next model
   * step). When true, the daemon may hand a complete
   * paste+Enter transaction to the CLI without first waiting for an idle pane.
   * Absent means false.
   */
  supportsQueuedInput?(): boolean;
  /** #6059: an ordinary busy handoff needs a verified launch, owned transcript
   * and write-ahead record. Null keeps this launch on next-turn delivery. */
  busyQueueSession?(): string | null;
  /** Whether the CLI can identify this draft before Enter, and does on the last capture. */
  /** A queue-only reader leaves idle submissions and recovery unchanged. */
  busyQueueInput?(pane: string): InputBox | null;
  busyQueueFits?(wire: string): boolean;
  busyQueueDraft?(pane: string, wire: string): boolean;

  /**
   * Whether THIS launch takes a busy paste+Enter into the running turn (/steer, send_to_instance steer:true) — for a
   * backend where that depends on how the instance was launched (kiro: only its TUI front-ends, on a verified version;
   * #1405). Absent, the backend-name table in steer-capability.ts decides.
   */
  supportsSteer?(): boolean;

  /**
   * What the composer does with typed input on this screen, for a CLI whose busy input either steers the running turn
   * or waits for its end, by a mode the user switches (kiro TUI: Ctrl+S; #1405). The empty composer reads "steer"
   * (busy, steers), "queue" (busy, waits for the turn's end) or "idle" (the empty idle prompt); "text" is positive
   * evidence the box holds typed text; null is anything it cannot vouch for — a dialog, an unknown row — and never
   * counts as either an empty or a full box. A steer is pasted only on "steer" (or, once the turn has ended, "idle"),
   * never after switching the user's mode.
   */
  readSteerComposer?(pane: string): SteerComposerMode | null;

  /**
   * The typed text on the composer's row when readSteerComposer reads "text" (#1405), else null: what a steer's pre-Enter
   * check matches against its own payload, so a draft that is not this delivery's paste is never taken for it.
   */
  readSteerComposerText?(pane: string): string | null;

  /**
   * #2676: when that row text is a collapsed paste (kiro TUI: a long paste shown as `42 lines ▸`), the number of lines it
   * names — 1 for a one-line paste shown only by its length; else null. A pre-Enter check matches it against its own
   * payload's line count.
   */
  readSteerComposerPasteLines?(text: string): number | null;

  /**
   * Whether every submission needs a defensive second Enter. Some TUIs swallow
   * Enter while still processing a paste (a startup redraw, or a large paste on
   * a slow host) while emitting output that looks like a successful idle→busy
   * transition — so the swallow cannot be reliably observed. Only meaningful
   * for backends without a native input queue, where a bare Enter is a no-op
   * at an empty prompt and during generation. Absent means false.
   */
  requiresDeliveryEnterRetry?(): boolean;

  /**
   * Whether the TUI DROPS an Enter that arrives while it is generating or
   * running a tool, while still accepting the typed text as typeahead (Kiro's
   * legacy UI, verified live on kiro-cli 2.21.0). For such a TUI, a quiet pane
   * is not evidence of readiness: a shell/MCP tool can run for many seconds
   * without painting anything, and a paste+Enter landing in that window leaves
   * the text sitting unsubmitted in the prompt row until the next Enter — which
   * then submits two messages as one. When true, the daemon requires the
   * bottom-anchored ready marker (`getBottomReadyPattern`) before pasting and
   * FAILS CLOSED without it (a non-blank pane whose bottom row is not the
   * prompt is treated as busy — the prompt may simply have scrolled out of the
   * viewport behind tool output), verifies SUBMISSION (not just "some output")
   * after Enter, and submits any stranded text before pasting a new message.
   * Return true only for a UI whose prompt row the pattern below recognises;
   * other UI flavours of the same CLI should return false and keep the
   * silence gate. Absent means false.
   */
  dropsEnterWhileBusy?(): boolean;

  /**
   * Ready marker tested against ONE pane row at a time (the LAST non-blank row
   * for readiness), so `^` anchors the row start — anchor it: an unanchored
   * marker matches ordinary tool output (`Progress 50% > /tmp/out`). Distinct
   * from `getReadyPattern()`, which may match anywhere on screen (a prompt
   * higher up is history). Required for `dropsEnterWhileBusy()` backends.
   */
  getBottomReadyPattern?(): RegExp | null;

  /**
   * Positive current-screen input evidence for backends whose prompt is above
   * a footer (Codex). A header, percentage or historical prompt alone is not
   * enough to write into a pane that may still be changing terminal modes.
   */
  isDeliveryInputReadyPane?(pane: string): boolean;

  /** Live footer identity, for an ephemeral pre-paste transcript binding. Never resume intent or cwd discovery. */
  readRawPasteSession?(pane: string): { sessionId: string; sessionsDir: string } | null;

  /**
   * Complete ownership of a composer whose wrapped input is longer than isDeliveryInputReadyPane's tail window: its `›`
   * row and every continuation row down to the footer are proven. Absent: no such proof.
   */
  ownsComposerRows?(pane: string): boolean;

  /** Positive own-box evidence for legacy composers, including numbered drafts; not a submission-evidence reader. */
  isDeliveryComposerPane?(pane: string): boolean;

  /**
   * #2682: whether this screen positively shows the CLI's own idle input box, asked before an idle delivery. False
   * (another program owns the pane, a frame it cannot read) makes the delivery wait. Absent: not asked.
   */
  idleComposerReady?(pane: string): boolean;

  /**
   * #2682: for a busy composer (readSteerComposer "steer"/"queue"), whether typed input reaches the CLI's own turn —
   * false when a command started from the composer owns the keystrokes (kiro's `!cmd`) or the turn cannot be seen. A busy
   * hand-off (steer, #2676) is admitted only on true. Absent: not asked.
   */
  busyTurnTakesInput?(pane: string): boolean;

  /**
   * A structural reader for the CLI's live input box (#1200, claude-code): what the box holds right now, or null when the
   * current screen has no box it can vouch for (a dialog, an unknown layout). Unlike `getBottomReadyPattern` it reads
   * the box as a region — the rows between its own frame — so the transcript above and the footer below are never
   * mistaken for input. With it the daemon can tell a delivery that left the box (submitted) from one still sitting in
   * it (stranded), where a backend without one can only say "unverifiable".
   */
  readInputRow?(pane: string): InputBox | null;
  /** null until this launch reports its session directories. */
  referenceGranted?(folder: string): boolean | null;
  /** M-5325: for a CLI without `readInputRow`: true when AgEnD can see text in the box. False or absent proves nothing. */
  inputBoxHoldsText?(pane: string): boolean;
  /**
   * M-5325: which conversation the last buildCommand continued: this instance's "own" (an id kept for it alone), the
   * latest one of its "folder" (another agent, or a person, may have made it), or none ("fresh").
   */
  launchedConversation?(): import("../working-recovery.js").LaunchConversation;
  /** M-5063: the input-box row whose faint text (a prompt suggestion) the pane leaves out of plain captures. */
  composerFaint?(): import("../ansi-faint.js").ComposerFaint;

  /** Exclude UI labels that can repeat a message ID before counting submission echoes. */
  submissionEvidencePane?(pane: string): string;

  /**
   * M-3098: the lead markers (`[agend-delivery-id:…]`, `[hid:…]`) this CLI shows as taken — echoed into its transcript
   * or held in its own queue — above the live input box. For a CLI that cuts its echo short (Grok: three rows and a
   * `…`), the envelope's trailing message_id never reaches the screen; the lead marker does. Only with a readable box.
   */
  readTakenMarkers?(pane: string): string[];

  /** A readerless CLI can still prove an owned human write from its newest
   * submitted bubble and empty busy composer. Never authorizes a retry. */
  confirmsHumanSubmission?(pane: string, wire: string): boolean;
  /**
   * #5068: a busy hand-off (supportsQueuedInput) only into a positively empty box: whatever is typed there would go into
   * the queue with the paste on the one Enter (muse). Checked when the hand-off is chosen and on the last capture
   * before the write; a box with anything in it waits for idle, where the foreign-draft guard applies.
   */
  busyHandOffNeedsEmptyBox?(): boolean;
  /**
   * #5068: whether `shown` — the box's text or one queue entry, as the reader returns them — is exactly `pasted` as this
   * CLI draws it (muse: the same text with its line breaks and wrapping as spaces; never a collapsed label, which is
   * only a length). Attribution of a queue entry to this paste.
   */
  pasteShownAs?(pasted: string, shown: string): boolean;
  /**
   * #5068: whether this CLI shows `text` whole once pasted (muse collapses a long paste to a label that carries only
   * its length). false: never handed into a busy queue, where nothing could attribute the entry to this paste.
   */
  busyHandOffShowsWhole?(text: string): boolean;

  /**
   * Marker the CLI paints when it has accepted input into its own pending
   * queue rather than starting a turn (codex: the `↳` row under "Messages to
   * be submitted after next tool call"). Only meaningful for
   * `supportsQueuedInput()` backends, and only used as corroboration when the
   * input row itself cannot be located — the primary proof of submission is
   * that the pasted text has LEFT the input row.
   */
  getQueuedInputMarker?(): RegExp | null;

  /**
   * Startup budget override, in ms, for reaching first output + ready state.
   * `ctx.resume` is true when the CLI is launched with session resume. Return
   * undefined to use `startup_timeout_ms` / the 25s default. Kiro's `--resume`
   * needs a backend round trip before it paints anything (blank for >15s while
   * the runtime host retried, live 2026-09-03) whereas a fresh prompt is local
   * — so only the resume launch should get more time; a fresh start must stay
   * tight. The daemon never lowers a user-configured `startup_timeout_ms`.
   */
  getStartupBudgetMs?(ctx: { resume: boolean }): number | undefined;

  /**
   * Whether a failed resume launch should be retried ONCE with resume before
   * the session is abandoned. For CLIs whose resume depends on a remote round
   * trip, the first miss is usually the backend being slow, not the session
   * being corrupt — and dropping to a fresh session loses the conversation.
   * The daemon bounds this to one extra attempt. Absent means false.
   */
  /**
   * Whether a failed resume is retried once before the session is given up.
   *
   * Defaults to TRUE for every backend: a first miss is usually slowness, not a
   * broken session. It was per-backend opt-in and only kiro implemented it, so
   * claude-code gave up its session on the first timeout — the footgun that
   * cost users their history. Backends override to false only with a reason.
   */
  retriesResumeOnStartupFailure?(): boolean;

  /**
   * #1217: what this CLI prints when the session it was told to resume does
   * not exist — positive proof the stored session id can be set aside. Each
   * CLI words it differently; a backend that names none is judged by the Claude
   * phrasing AgEnD always used. Must match only the CLI's own message.
   */
  resumeMissingPattern?(): RegExp;

  /** A retained session is positively present but blocked (for example duplicate-store ambiguity). Never abandon it. */
  resumeBlockedPattern?(): RegExp;
  /** A carried conversation may never silently fall back to a fresh one, even on other startup failures. */
  retainedResumeBlock?(): { reason: string; remedy: string } | null;

  /**
   * #1217: a dialog the CLI shows in answer to its quit command that must not
   * be answered by a stray key (Claude's "Background work is running": Enter
   * picks "Exit and stop tasks"). When the stop flow sees it, it presses
   * Escape (cancel, never a choice) and stops the process itself.
   */
  quitBlockedByDialog?(pane: string): boolean;

  /**
   * M-5443: quitBlockedByDialog proves the agent's own background jobs were running, and an agent that was idle then is
   * told once after the restart that they ended. Opted in per CLI, each with its own run of the real one.
   */
  tellsEndedBackgroundWork?(): boolean;

  /** M-5712: a prompt for a person waits on this screen, and no dialog matches it because text was left in the input box. */
  promptBehindUnsentText?(pane: string): boolean;

  /**
   * #1717: true while the CLI has background work running that an
   * AgEnD-initiated silent pause must not kill. The pause flow defers that
   * cycle while this holds; explicit stop/restart still proceed (via
   * quitBlockedByDialog when the CLI confirms its exit).
   */
  backgroundWorkRunning?(pane: string): boolean;

  /**
   * Whether the TUI can emit terminal output while its visible pane is
   * unchanged (for example, rerunning and repainting a status-line hook).
   *
   * The daemon normally treats every tmux control-mode output event as immediate
   * evidence of work. Backends with periodic cosmetic redraws instead require a
   * pane capture to confirm that visible content actually changed. Absent means
   * false.
   */
  hasPeriodicPaneRedraw?(): boolean;

  /**
   * Positive, structural proof that a periodically-redrawing TUI is parked at
   * its live input prompt.  This is deliberately stronger than
   * `getReadyPattern()`: many TUIs leave their header, context meter and even
   * input chrome visible while a turn is still running.  The daemon may use
   * two consecutive positive captures to recover working -> idle even when
   * cosmetic animation prevents the ordinary silence debounce from firing.
   *
   * Return false for an unfamiliar layout.  False negatives merely retain the
   * existing working state; false positives can retire Cancel and admit a new
   * delivery into a busy CLI.
   */
  isPeriodicRedrawIdlePane?(pane: string): boolean;

  /** Execution-idle proof while retaining draft text. State observation only: never proof of empty input or permission to write/pause. */
  isDraftIdlePane?(pane: string): boolean;

  /**
   * #2770 (ii): for a TUI that repaints periodically only in some layouts (Claude's background-agent list), whether
   * this pane is one. Absent: every pane is (isPeriodicRedrawIdlePane applies always, as for Codex and Muse). When
   * present, the daemon uses the periodic-idle path only while the latest capture said true, and its ordinary
   * motion-means-work reading otherwise.
   */
  periodicRedrawFrom?(pane: string): boolean;

  /**
   * Escape hatch for a footer layout the structural proof does not know
   * (#978): true only for the backend's own live, empty composer with no busy
   * marker and no dialog on screen. The daemon uses it solely after the pane
   * content has stayed identical for a while, so an unrecognised footer can
   * no longer pin the instance in `working` forever. Must stay stricter than
   * any ready pattern: false positives admit a delivery into a busy CLI.
   */
  isStableUnknownLayoutIdlePane?(pane: string): boolean;

  /** Build the shell command string to launch the CLI in a tmux window. */
  buildCommand(config: CliBackendConfig): string;
  classicNativeGuard?(plan: import("../classic-cli-guard.js").ClassicRestrictedPlan): import("../contact-auth-types.js").ContactGuardStatus;

  /**
   * A warning the last buildCommand wants the operator to see (e.g. Codex's
   * session DB was unreadable and the launch fell back, #984). Cleared on read.
   */
  consumeLaunchWarning?(): string | null;
  /**
   * Board 907c7899: the pane layout a /compact's end can be read from in this launch (kiro-compact-pane.ts), or null
   * when it can't. Only kiro has one; every other backend's compaction is followed through its transcript or not at all.
   */
  compactPaneUi?(): "legacy" | "tui" | null;
  /**
   * #1811: notes about the last buildCommand that go to daemon.log and the Log tab only, never to a channel (an effort
   * the launch could not pass, and why). Cleared on read.
   */
  consumeQuietLaunchNotes?(): string[];
  /**
   * #1218 (kiro): the last launch this backend built in full — its engine, how it chose its conversation, its credential
   * profile — or null (none, or the last build threw). For the Log's reason only: it never selects what is read.
   */
  logLaunch?(): KiroLogLaunch | null;
  /**
   * #2598 B1 (kiro): which conversation store the running launch writes, and the conversation it owns, for the
   * transcript monitor. Null before any launch was built.
   */
  transcriptLaunch?(): KiroTranscriptLaunch | null;

  /**
   * Whether the launch the last buildCommand produced can paint an
   * input-unavailable transient at all (Codex: only a resume shows "Resuming
   * session…"). A pane can be quoted verbatim by a transcript, so a transient
   * is only honoured while AgEnD's own launch state says one can be on screen.
   * Undefined means yes.
   */
  launchMayShowInputTransient?(): boolean;

  /** Positive pre-launch quota history, read only from the exact conversation being resumed. */
  codexTranscriptLocation?(): CodexTranscriptLocation;
  quotaReplayHistory?(): { messages: readonly string[]; current(): boolean } | null;
  /** Grok wake: the command explicitly resumes the preserved window's conversation. */
  resumesPreservedQuotaHistory?(): boolean;

  /** Write all config files the CLI needs before launch. */
  writeConfig(config: CliBackendConfig): void;

  /** Read context window usage percentage (0-100). Returns null if unavailable. */
  getContextUsage(): number | null;

  /**
   * Read session ID for resume capability. Returns null if unavailable. Synchronous, so it must be
   * cheap: a backend that has to ask a CLI answers from what `refreshSessionId` last found.
   */
  getSessionId(): string | null;
  /** Exact conversation selected for this launch. Never infer from newest cwd or a stale checkpoint. */
  workingSessionId?(): string | null;
  /** Recovery only, for CLIs without readInputRow. Require a positively empty live composer. */
  emptyRecoveryInput?(pane: string, sessionId: string | null): boolean;
  /**
   * M-5441: on this CLI an empty input box, with the continuation's own id on screen, proves that it was sent. Opt in only
   * after a round with the real CLI: a sent message shows its id, and an unsent one can be nowhere but in the box.
   */
  emptyRecoveryInputProvesSent?(): boolean;
  /** #3810: exact UUID passed to this launch, never inferred from newest cwd files. */
  getDeliverySessionId?(): string | null;
  /**
   * Optional: look the session id up the slow way (a CLI listing) without blocking the event loop,
   * and make `getSessionId()` answer with the result. Single-flight; never rejects; resolves to what
   * `getSessionId()` returns afterwards. Backends whose id is a file read or null do not implement it.
   */
  refreshSessionId?(): Promise<string | null>;

  /**
   * S-678: is this CLI's own sign-in screen what the pane shows now? Others are told that the agent is signed out from it, so it
   * is structural and bound to the live bottom of the pane: the same words in a conversation don't count. Without it (OpenCode
   * shows no such screen) the agent is never read as signed out from its pane.
   */
  signInScreenActive?(pane: string): boolean;

  /** Regex to detect when the CLI is ready to accept input. */
  getReadyPattern(): RegExp;

  /**
   * Optional per-line UI chrome filter for emergency pane-text proxy replies.
   * Keep this distinct from whole-pane readiness: a structural ready regex
   * may require adjacent lines and can never match one isolated line.
   */
  isProxyReplyChromeLine?(line: string): boolean;

  /**
   * Regex matching a marker that means "generating right now", if the TUI has one.
   *
   * Several TUIs keep their input box (and therefore their ready marker) on screen
   * the whole time they work, so a ready match alone cannot distinguish idle from
   * busy. When this is supplied, a match **vetoes** ready: the pane is treated as
   * not-ready no matter what `getReadyPattern()` says.
   *
   * Only worth implementing when the marker is present *only* while generating.
   * A pattern that lingers after the work finishes is worse than none, because the
   * instance would never be seen as idle again. Omit if unsure.
   */
  getBusyPattern?(): RegExp | null;

  /**
   * A monotonic counter the CLI itself paints while it is generating — the elapsed seconds of its live status row —
   * or null when the pane shows none. The state machine reads a counter that MOVED between two captures as proof the
   * turn is alive, independent of whatever else on the screen did or did not repaint; one that did not move, for as
   * long as the stuck timeout, is a frozen pane. Must be read off the CLI's own status row only (never a quoted
   * example in the transcript) and must not be a clock the daemon could mistake for progress.
   */
  getLiveProgressTick?(pane: string): number | null;

  /**
   * What the CLI is doing right now, read off a pane capture, for the live
   * progress line. Return null when nothing is running or it cannot be told.
   *
   * A *function* rather than a regex because "currently running" is usually a
   * relationship between two markers — a tool announcement with no completion
   * line after it — not a single match.
   *
   * Purely cosmetic: nothing decides anything from the result, so returning null
   * always is a valid implementation and simply leaves the progress line showing
   * elapsed time. Prefer that over guessing. Keep the text short; the caller caps
   * and flattens it, but a tool name beats a truncated sentence.
   */
  getPaneActivity?(pane: string): string | null;

  /** Error patterns to detect in PTY output during operation. */
  getErrorPatterns?(): ErrorPattern[];

  /**
   * Interactive dialogs that can appear during operation (not just startup).
   * The daemon's error monitor auto-dismisses these by sending the specified keys.
   */
  getRuntimeDialogs?(): RuntimeDialog[];

  /**
   * Self-clearing startup/runtime phases that visibly expose an input row but
   * do not yet accept Enter.  The daemon checks these during startup, before a
   * write, and immediately before every delivery Enter.
   */
  getInputUnavailableTransients?(): InputUnavailableTransient[];

  /**
   * Dialogs that may appear during CLI startup (trust prompts, confirmation dialogs).
   * The daemon's dismissDialogsUntilReady auto-dismisses these before the CLI is ready.
   */
  getStartupDialogs?(): StartupDialog[];

  /**
   * Optional: async launch preparation before `writeConfig` (CLI probes or read-only session discovery)
   * — the daemon passes this attempt's config, then rechecks launch admission before any config/identity writes, so
   * `buildCommand` never forks. Must not throw; a failed probe means "unknown", not a failed launch.
   */
  prepareLaunch?(config?: CliBackendConfig): Promise<void>;
  /**
   * S-341: with `config.onlyAgendConnectors`, after `writeConfig` and before `buildCommand`: check the MCP server set
   * this launch's CLI will load (in `cwd`), arrange what `buildCommand` needs to leave the others out, and say what
   * was found. Must not throw and must stay bounded: a check that cannot finish is "not-verified", never a failed
   * launch. A backend without it: the daemon records "unsupported".
   */
  checkOnlyAgendConnectors?(config: CliBackendConfig, cwd: string): Promise<import("../agend-connectors-only.js").ConnectorsOnlyStatus>;
  /** Read-only admission, before any launch preparation or configuration writes. Throws to refuse. */
  assertLaunchSupported?(config: CliBackendConfig): void | Promise<void>;

  /**
   * Optional (#906): after a launch that resumed a conversation, the agent it must run as and how to tell from the
   * live layout which agent it runs as now. The daemon switches it with `command` when the layout shows another one,
   * and calls `confirm` once the layout shows `agent` (returns warnings to surface). Null: nothing to check.
   */
  agentSwitch?(): BackendAgentSwitch | null;
  /**
   * Optional (M-2025): after a tui/V3 launch, type `/session-id` (compare with `pinned`)
   * and `/title` into a positively empty composer. Null on engines that have no these commands.
   */
  sessionProof?(): BackendSessionProof | null;
  /** Optional: the instance is being deleted or replaced — forget per-instance state kept outside its directory. */
  forget?(instanceName: string): void;

  /** Pre-approve a working directory to skip trust dialogs on startup. */
  preTrust?(workingDirectory: string, config?: CliBackendConfig): void;

  /** Resolve working directory (e.g. create symlink to avoid hidden paths). Returns resolved path. */
  resolveWorkingDirectory?(workingDirectory: string, instanceName?: string): string;

  /**
   * Slash/text command to gracefully quit the CLI (e.g. "/exit", "/quit"),
   * typed then followed by Enter. Return null when the CLI has no quit command
   * and quits via a key chord instead — implement getQuitKey() in that case.
   */
  getQuitCommand(): string | null;

  /**
   * The tmux key chord that quits the CLI, for backends whose quit is a keypress
   * rather than a typed command (e.g. grok Ctrl+Q). Consulted only when
   * getQuitCommand() returns null. Values are tmux send-keys names (e.g. "C-q").
   */
  getQuitKey?(): string;

  /**
   * Number of times to send getQuitKey(). Defaults to one. Some TUIs use a
   * two-stage Ctrl+C flow (first cancels/arms exit, second confirms exit).
   */
  getQuitKeyPresses?(): number;

  /**
   * In-session command to compact/reset the conversation context. Most CLIs use
   * "/compact"; some (e.g. Codex) use "/compact" too, OpenCode uses "/compact".
   * Used by the /compact fleet command.
   */
  getCompactCommand(): string;

  /**
   * In-session command that starts a fresh conversation and discards the
   * current conversation context. Return null when the backend has no known,
   * verified equivalent. Used by the admin-only /clear fleet command.
   */
  getClearCommand(): string | null;

  /**
   * Optional confirmation shown after getClearCommand() is submitted. AgEnD
   * already obtains an admin confirmation in the channel, so a backend that
   * adds its own terminal prompt can be answered automatically. The daemon
   * only consults this for /clear deliveries; ordinary runtime dialogs and
   * manually typed commands are not affected.
   */
  getClearConfirmationDialog?(): RuntimeDialog | null;

  /**
   * The tmux key that interrupts the CLI's current generation WITHOUT quitting —
   * "Escape" for most, "C-c" (Ctrl+C) for kiro-cli. Used by the cancel button and
   * /cancel. Values are tmux send-keys names.
   */
  getCancelKey(): string;
  /** A second Escape is valid only on this backend's active interrupt confirmation. */
  interruptFooter?(pane: string): "busy" | "confirm" | null;

  /**
   * M-4044: the daemon has just sent getCancelKey() for the person's Stop (cancel button, /cancel). A backend whose CLI
   * may answer that key with a question of its own (grok: "Subagents are still running. Stop them?") uses this to tell
   * its own Stop from a person's key in an attached pane. Optional; side-effect free for everyone else.
   */
  noteCancelSent?(): void;

  /**
   * The CLI's live input box as drawn: its rows (none when it is empty) and the
   * pane width they were wrapped to, or null when the screen is not a layout
   * this backend can read. Only for a CLI that puts text back into the box by
   * itself — muse restores the interrupted prompt there after a cancel (#829),
   * and the next delivery would be pasted onto it. Must describe the LIVE box
   * only, never a transcript echo above it.
   */
  inputDraft?(pane: string): InputDraft | null;

  /**
   * True only when `draft` is exactly how this CLI draws `text` in its box:
   * every character, with line breaks only where its own wrapping puts them.
   * Anything it cannot prove (a collapsed paste, an unknown width) is false.
   */
  inputDraftShows?(draft: InputDraft, text: string): boolean;

  /**
   * tmux key names that remove one line of the input box per round, whatever
   * the cursor position, and are harmless on an empty box. Sent as one
   * send-keys sequence; the daemon re-reads inputDraft between rounds.
   */
  getClearInputKeys?(): readonly string[];

  /** Clean up config files on shutdown. */
  cleanup?(config: CliBackendConfig): void;

  /**
   * Optional post-stop cleanup/wait run after the tmux window is gone, or after a pause had to end the CLI by a signal (e.g. stopping an instance-owned detached
   * session host and waiting boundedly for its session lock to release before a restart launches).
   */
  afterStop?(): Promise<void>;

  /**
   * M-4087: the launch's window was just created or respawned (respawn-window -k: the previous CLI was killed; a new
   * window: the previous pane had died), so files only an earlier launch's CLI used can go. Best effort; never throws.
   */
  launchSpawned?(): void;

  /**
   * List selectable models for `/model`. Best-effort — may exec the CLI's own
   * model-listing subcommand (formats vary and are UNVERIFIED for some CLIs) or
   * return a static alias set. Return [] when unknown; callers fall back to
   * free-text `/model <name>`. Must never throw.
   */
  listModels?(config: CliBackendConfig): Promise<ModelOption[]>;

  /**
   * How a model switch takes effect for this backend:
   * "runtime" — paste the CLI's in-session `/model <name>` (only clean for CLIs
   * with a one-shot command, e.g. claude-code); "restart" — persist + respawn
   * (universal; use for picker-style CLIs like kiro/opencode/antigravity).
   * Absent ⇒ treated as "restart".
   */
  getModelSwitchStrategy?(model: string): "runtime" | "restart";

  /**
   * How this CLI's reasoning-effort setting can be changed.
   *
   * - `runtime`   — the TUI accepts `/effort <level>`; paste it, no restart.
   * - `restart`   — effort is a launch flag only; persist it and respawn.
   * - `unsupported` (or absent) — the CLI has no effort concept.
   *
   * Verified per CLI by running its `--help` on 2026-08-02; see each backend.
   */
  getEffortStrategy?(): "runtime" | "restart" | "unsupported";

  /**
   * Effort levels this CLI accepts, in increasing order. AgEnD's canonical set
   * is low|medium|high|xhigh|max; a backend supporting fewer returns its own
   * list and the caller clamps to the nearest supported level — visibly.
   */
  getEffortLevels?(): string[];

  /**
   * Probe the CLI environment at startup: version, available models, and
   * (best-effort) auth/current model. Result is cached to disk so `/model` and
   * status views read it without re-running the CLI. Must never throw.
   */
  /** A fresh installed launcher, used by the one same-session model-version repair. */
  refreshLaunchBinary?(path: string): void;

  probeCLIEnv?(config: CliBackendConfig): Promise<{ version?: string; authenticated?: boolean; currentModel?: string; models: ModelOption[]; effortLevels?: string[]; binary?: CliBinaryIdentity }>;

  /**
   * Ask the CLI to refresh its OWN model catalog before the next probe reads it.
   *
   * For a backend whose probe only reads a file the CLI maintains (codex's
   * models_cache.json), re-reading that file is not a refresh: the list is as
   * old as the last time the CLI itself fetched it. This makes the CLI fetch.
   * Called only by an explicit refresh — never by the startup or /model probe —
   * and it may throw; the caller reports a failed refresh and keeps the old list.
   */
  refreshModelCatalog?(config?: CliBackendConfig): Promise<void>;
}

/**
 * Resolve the full path to a CLI binary.
 * tmux new-window runs commands in a minimal shell without user PATH,
 * so we resolve at daemon startup time when the full PATH is available.
 */
function commonBinaryDirs(): string[] {
  const dirs = [
    dirname(process.execPath),
    join(homedir(), ".local", "bin"),
    join(homedir(), ".npm-global", "bin"),
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
  ];

  // Root installations often retain Codex under an nvm prefix while sudo's
  // secure_path omits it. Probe every installed nvm Node bin as a fallback.
  try {
    const nvmVersions = join(homedir(), ".nvm", "versions", "node");
    for (const version of readdirSync(nvmVersions).sort().reverse()) {
      dirs.push(join(nvmVersions, version, "bin"));
    }
  } catch { /* nvm is optional */ }

  // Also cover custom npm prefixes such as ~/.npm-global.
  try {
    const prefix = measureSyncWork("backend.npmPrefix", () => execFileSync("npm", ["prefix", "-g"], {
      encoding: "utf-8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim());
    if (prefix) dirs.push(join(prefix, "bin"));
  } catch { /* npm may not be in the restricted PATH */ }

  return [...new Set(dirs)];
}

/**
 * #2072: paths the availability snapshot (backend-availability.ts) already resolved off the loop, by binary name. A
 * backend constructed on the fleet loop (`/model`, `/effort`) then needs no synchronous `which`. Only the default
 * lookup (no caller-given fallback dirs) uses a hint; null forgets one.
 */
const resolvedHints = new Map<string, string>();
export function noteResolvedBinary(name: string, path: string | null): void {
  if (path) resolvedHints.set(name, path); else resolvedHints.delete(name);
}

export function resolveBinary(name: string, fallbackDirs?: readonly string[]): string {
  const selected = name === "codex" ? codexHostSelection() : null;
  if (selected) return selected.binary;
  const hint = fallbackDirs ? undefined : resolvedHints.get(name);
  if (hint) return hint;
  return measureSyncWork("backend.resolveBinary", () => resolveBinarySync(name, fallbackDirs));
}
function resolveBinarySync(name: string, fallbackDirs?: readonly string[]): string {
  try {
    const resolved = measureSyncWork("backend.which", () => execFileSync("which", [name], { encoding: "utf-8" }).trim());
    if (resolved) return resolved;
  } catch { /* search common absolute locations below */ }

  for (const dir of fallbackDirs ?? commonBinaryDirs()) {
    const candidate = join(dir, name);
    try {
      accessSync(candidate, constants.X_OK);
      if (statSync(candidate).isFile()) return candidate;
    } catch { /* try next candidate */ }
  }
  return name; // final fallback keeps the previous shell-PATH behavior
}

/**
 * Whitelist for model names embedded into the shell command line.
 * Allows letters, digits, dot, underscore, hyphen, colon, slash
 * (e.g. "claude-3-5-sonnet", "gpt-4o-mini-2024-07-18", "openrouter/anthropic:beta").
 * Throws if `model` contains anything else, since `buildCommand` returns a
 * shell string consumed by tmux and we cannot rely on argv-style quoting.
 */
// Brackets admit Claude Code's 1M-context suffix (opus[1m] — binary-verified
// "append [1m] to the model name for 1M"). They are shell GLOB characters,
// so every command-line embed of a model MUST go through shellQuote(): an
// unquoted opus[1m] can pathname-expand in bash and aborts zsh outright.
const SAFE_MODEL_RE = /^[A-Za-z0-9._:/[\]-]+$/;
/**
 * Guard an effort level before it reaches a shell command line. Same reasoning
 * as validateModel: the value originates from a chat message, and the launch
 * command is a string. Only the canonical levels are allowed through.
 */
export function validateEffort(effort: string): string {
  const level = effort.trim().toLowerCase();
  if (!/^(low|medium|high|xhigh|max)$/.test(level)) {
    throw new Error(`Invalid effort level: ${effort}`);
  }
  return level;
}

export function validateModel(model: string): string {
  if (!SAFE_MODEL_RE.test(model)) {
    throw new Error(`Invalid model name: ${JSON.stringify(model)} — must match ${SAFE_MODEL_RE}`);
  }
  return model;
}

/**
 * #2010: Claude Code's prompt-cache TTL as an opt-in per instance (`backend_options.claude-code.prompt_cache_ttl`).
 * Unset (the default) leaves the CLI's automatic choice; a value is passed as CLAUDE_CODE_PROMPT_CACHE_TTL and
 * CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL on the next launch.
 */
export const PROMPT_CACHE_TTLS = ["1h", "5m"] as const;
export type PromptCacheTtl = typeof PROMPT_CACHE_TTLS[number];
export function promptCacheTtl(backendOptions: Record<string, unknown> | undefined): PromptCacheTtl | null {
  const v = backendOptions?.prompt_cache_ttl;
  return typeof v === "string" && (PROMPT_CACHE_TTLS as readonly string[]).includes(v) ? v as PromptCacheTtl : null;
}

/** Guard a provider name before embedding it in a shell command. */
export function validateProvider(provider: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(provider)) {
    throw new Error(`Invalid provider name: "${provider}" — only alphanumeric, underscore, hyphen allowed`);
  }
  return provider;
}

/** Known model prefixes/patterns per backend. Used only for advisory warnings. */
const BACKEND_MODEL_PATTERNS: Record<string, RegExp> = {
  "claude-code": /^(sonnet|opus|haiku|opusplan|best|fable|claude)/i,
  "kiro-cli": /^(claude|sonnet|opus|haiku|auto|gpt|deepseek|minimax|glm|qwen)/i,
  "codex": /^(gpt|o[0-9]|chatgpt)/i,
  "opencode": /./,  // opencode accepts anything (provider-dependent)
  // Current agy emits slugs (gemini-3.6-flash-high); older versions emitted
  // display names (Gemini 3.5 Flash (High)). Accept both forms.
  "antigravity": /^(gemini|claude|gpt[- ])/i,
  "grok": /^grok/i,  // grok-4.5, grok-4.3, grok-code, grok-build-0.1
};

/** Check if a model name is compatible with the given backend. */
export function isModelCompatible(backendName: string, model: string): boolean {
  // Own keys only: "__proto__" or "toString" names no backend (#1815 review).
  const pattern = Object.prototype.hasOwnProperty.call(BACKEND_MODEL_PATTERNS, backendName) ? BACKEND_MODEL_PATTERNS[backendName] : undefined;
  if (!pattern) return true; // unknown backend — pass through
  return pattern.test(model);
}

/**
 * Warn (but never block) when a model name doesn't match the backend's typical
 * pattern. The model is still passed through to the CLI — the CLI is the source
 * of truth for which models it accepts, and new model names (e.g. "fable")
 * appear faster than this heuristic can track. Silently dropping --model would
 * leave the CLI on its default model, which is worse than a loud CLI error.
 */
export function warnIfModelMismatch(backendName: string, model: string): void {
  if (!isModelCompatible(backendName, model)) {
    console.warn(`[agend] model "${model}" doesn't match typical pattern for ${backendName}, passing through anyway`);
  }
}

/** POSIX single-quote escape for embedding arbitrary values in a shell command. */
export function shellQuote(s: string): string {
  return `'${s.replace(/'/g, "'\\''")}'`;
}
