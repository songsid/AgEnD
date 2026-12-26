import { measureSyncWork } from "../sync-work-attribution.js";
import { EFFORT_CAPABILITIES } from "./effort-metadata.js";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { getAgendHome } from "../paths.js";
import {
  credentialHomeSpec,
  credentialProfileHome,
  credentialProfileStoreHome,
  prepareCredentialProfileHome,
  resolveCredentialProfile,
} from "./credential-profile.js";
import {
  type KiroAgentSpec, kiroAgentName, kiroFleetTag, writeKiroAgent, removeKiroAgent, writeSharedKiroMcpEntries, kiroOwnMcpServerNames, readKiroAgentServers, expectedKiroServers,
  removeSharedKiroMcpEntries, writeTaggedKiroSteering, removeTaggedKiroSteering, kiroSteeringOwnership,
} from "./kiro-agent.js";
import { connectorsOnlyStatus, type ConnectorsOnlyStatus } from "../agend-connectors-only.js";
import {
  type KiroIdentityDecision, resolveKiroIdentity, listKiroV1Sessions, listKiroV2Sessions, readKiroClassicLinks, confirmKiroAgentSwitch,
  kiroAgentConfirmed, forgetKiroIdentity, kiroIdentityNeedsStore, kiroRecordedConversation, kiroCanonicalDirectory, KiroIdentityError, type KiroStoreRead,
  kiroEngineFloor, kiroCarryCandidate,
} from "./kiro-identity.js";
import { readKiroLedger, kiroHasNoLaunchRecord } from "./kiro-engine-ledger.js";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync, unlinkSync, statSync } from "node:fs";
import { type BackendAgentSwitch, type BackendLaunchWarning, type BackendSessionProof, type CliBackend, type CliBackendConfig, type ErrorPattern, type StartupDialog, type RuntimeDialog, type RemoteCardOption, type RemoteInputCard, type RemoteQuestionCard, type SteerComposerMode, KiroCompatibilityError, UnsupportedCliError, ResumeBlockedError, resolveBinary, shellQuote, validateEffort, validateModel, warnIfModelMismatch } from "./types.js";
import { KIRO_SESSION_ID_COMMAND, kiroTitleCommand } from "../kiro-session-proof.js";
import { PIE_CLASS } from "../tui-glyphs.js";
import { KIRO_EXPIRED_LOGIN_SCREEN, KIRO_LOGIN_REQUIRED_SCREEN } from "../login-flows.js";
import { t } from "../locale.js";
import { quotaLine } from "../quota-notice.js";
import { sharedKiroV2StoreLane } from "./kiro-v2-store.js";
import { KIRO_CLASSIC_LINKS_NOT_PREPARED, type KiroClassicLinks } from "./kiro-classic-links.js";
import { decideKiroModelError, readKiroKnownModels, readKiroModelRecords, readKiroV1SavedModel, readKiroV2SavedModel, writeKiroModelRecords, KIRO_FALLBACK_MODEL, type KiroModelErrorVerdict, type KiroModelRecords, type KiroModelSwitch } from "./kiro-retired-model.js";
import { recordKiroLaunch } from "./kiro-engine-ledger.js";
import { forgetKiroV3Identity, resolveKiroV3Resume } from "./kiro-v3-identity.js";
import { KIRO_RESUME_SUMMARY_OVERRIDE } from "../kiro-resume-summary.js";
import type { KiroLogLaunch } from "../kiro-log-gate.js";
import type { KiroTranscriptLaunch } from "../transcript-sources.js";

// Kiro CLI feature gates. These are deliberately separate: the flags shipped
// in different releases, so one broad "old Kiro" check would still crash some
// supported versions with an unknown argument. Every row below was read from
// `chat --help` of the archived release binary (tests/fixtures/kiro-help/).
// - 1.27.0: --tui / --legacy-ui. Before this, classic was the only UI and
//   neither --legacy-ui nor --classic existed.
// - 2.3.0: --agent-engine, but its values were `rust` (default) | `kas`:
//   `--agent-engine=v1` exits 2 there.
// - 2.4.0: --agent-engine v1|v2|kas, and `--legacy-ui` only with v1.
// - 2.6.0: https://kiro.dev/changelog/cli/2-6/ (initial effort flag)
// - 2.8.0: --agent-engine v1|v2|v3, plus --v3.
export const KIRO_LEGACY_UI_MIN = "1.27.0";
export const KIRO_EFFORT_FLAG_MIN = "2.6.0";
/** Oldest kiro-cli AgEnD claims: older ones still launch, with a warning. */
export const KIRO_SUPPORTED_MIN = "2.21.0";
/**
 * Lowest version whose `--agent` and `--resume-id` the per-instance agent and conversation (#906) were verified on
 * (2.21.0 and 2.28.0, docs/design/kiro-per-instance-agent.md). Below it an instance launches as before.
 */
export const KIRO_INSTANCE_AGENT_MIN = "2.21.0";
/**
 * Newest kiro-cli run live under AgEnD. Above it the launch flags come from
 * the binary's own --help instead of the version table, and the operator is
 * told the version is unverified.
 */
export const KIRO_TESTED_MAX = "2.34.0";

/**
 * kiro-cli versions, per TUI front-end, whose mid-turn steering AgEnD drives (#1405). Only kiro's TUI steers — typed
 * input while a turn runs is injected into it ("steer", the default) or held for its end ("queue", Ctrl+S toggles); the
 * legacy UI swallows it. A version/front-end is listed once a live run of it — a real account, a steer and a
 * queued message mid-tool — has been captured (tests/fixtures/kiro-steer-1405, 2026-10-08: 2.27.1 `--tui
 * --agent-engine=v2` and `--v3`, 2.28.0 `--tui --agent-engine=v2`; identical rows on all three). Any other version,
 * 2.28.0's v3, the legacy UI and an undetected version all deliver a steer as an ordinary message after the turn.
 * 2.34.0 TUI was checked on the user-authorized #2598 D5 run (tests/fixtures/kiro-2.34.0-tui-d5):
 * native steer during a read-only tool, a fleet message queued mid-tool, and a native queue entry in the busy turn.
 */
export const KIRO_STEER_VERIFIED: Readonly<Record<string, ReadonlyArray<"tui" | "v3">>> = {
  "2.27.1": ["tui", "v3"],
  "2.28.0": ["tui"],
  "2.34.0": ["tui"],
};

/**
 * The TUI composer's interrupt mode, read off its own row: the LAST row starting at column 0 with `›` (transcript user
 * rows are indented), below which only blank rows or right-aligned hints (`/copy to clipboard`) may follow. Its text is
 * the empty composer's placeholder (tui.js, identical in 2.21.0, 2.27.1 and 2.28.0; 2.21.0 shows no elapsed time):
 *
 *   `› Kiro is working · 12s · Type to steer · Ctrl+S to queue`   → "steer"
 *   `› Kiro is working · 12s · Type to queue · Ctrl+S to steer`   → "queue"  (also `· Type to queue` alone: a spec task run)
 *   `› ask a question or describe a task ↵`                        → "idle"  (exactly; also plan mode's and tangent's
 *                                                                      complete forms — never a prefix of typed text)
 *
 * Any other text on the composer's row is typed text: "text" — positive evidence the box holds something. The goal,
 * editing, initializing, spec-description and shell placeholders are other modes, and the ASCII glyph set (`.`/`enter`,
 * never seen on a real pane of ours) is not read: null, like a screen with no composer row (a dialog) — null is never
 * evidence of either an empty or a full box. The toggle key's label is whatever the user bound; it is read past, never
 * pressed.
 */
/** #2682: the takeover hold's key (RuntimeDialog.pattern); kiroTakeoverActive decides, this never matches a pane. */
const KIRO_TAKEOVER_KEY = /(?!)kiro-takeover/;

/** The composer's `›` row in `rows` and how many typed-text rows continue below it; null when there is none. */
function findKiroComposerRow(rows: string[]): { index: number; continued: number } | null {
  let i = rows.length - 1;
  while (i >= 0 && (rows[i] === "" || /^[ \t]{20,}\S/.test(rows[i]!))) i--;
  // Typed text of more than one line continues below the `›` row, each row indented two spaces (live, 2.27.1 and
  // 2.28.0, TUI v2 and v3): the composer starts at the `›` row above them.
  let continued = 0;
  while (i >= 0 && /^ {2,19}\S/.test(rows[i]!)) { i--; continued++; }
  const row = rows[i];
  return row !== undefined && /^›[ \t]+\S/.test(row) ? { index: i, continued } : null;
}

function readKiroComposer(pane: string): { mode: SteerComposerMode; text: string } | null {
  const rows = pane.split("\n").map(row => row.replace(/\s+$/, ""));
  const at = findKiroComposerRow(rows);
  if (!at) return null;
  let row = rows[at.index]!;
  // A placeholder is one row: with continuation rows below it, this is typed text — unless its first row is another
  // mode's placeholder. #2682: a narrow pane word-wraps a placeholder onto indented rows; joined, a COMPLETE known form
  // reads as itself (an idle placeholder is then idle, not unreadable); anything else stays unreadable.
  if (at.continued > 0) {
    if (!/^›[ \t]+(?:Kiro is working\b|ask a question or describe a task\b|Goal (?:Active|Paused):|Editing queued message \d|Initializing\b|describe what "|running shell command\b)/.test(row)) {
      return { mode: "text", text: row.replace(/^›[ \t]+/, "") };
    }
    row = [row, ...rows.slice(at.index + 1, at.index + 1 + at.continued).map(r => r.trim())].join(" ");
    const mode = kiroPlaceholderMode(row);
    return mode ? { mode, text: row.replace(/^›[ \t]+/, "") } : null;
  }
  const text = row.replace(/^›[ \t]+/, "");
  const mode = kiroPlaceholderMode(row);
  if (mode) return { mode, text };
  // Other placeholders (and anything the ASCII glyph set paints) are not typed text.
  if (/^›[ \t]+(?:Kiro is working\b|Goal (?:Active|Paused):|Editing queued message \d|Initializing\b|describe what "|running shell command\b|ask a question or describe a task (?:\.|enter\b))/.test(row)) return null;
  return { mode: "text", text };
}

/** The empty composer's mode from its whole placeholder (`›  …`, one row or wrapped rows joined); null when it is none. */
function kiroPlaceholderMode(row: string): "steer" | "queue" | "idle" | null {
  const working = String.raw`^›[ \t]+Kiro is working(?:[ \t]+·[ \t]+[^·]+?)?[ \t]+·[ \t]+`;
  if (new RegExp(`${working}Type to steer[ \\t]+·[ \\t]+[^·]+?[ \\t]+to queue$`).test(row)) return "steer";
  if (new RegExp(`${working}Type to queue(?:[ \\t]+·[ \\t]+[^·]+?[ \\t]+to steer)?$`).test(row)) return "queue";
  const idle = String.raw`^›[ \t]+ask a question or describe a task`;
  if (new RegExp(`${idle}[ \\t]+↵$`).test(row)
    || new RegExp(`${idle}[ \\t]+↵[ \\t]+·[ \\t]+exit plan mode: shift\\+tab$`).test(row)
    || new RegExp(`${idle}[ \\t]+·[ \\t]+/tangent to go back[ \\t]+·[ \\t]+/tangent ls to view$`).test(row)) return "idle";
  return null;
}

export function readKiroSteerComposer(pane: string): SteerComposerMode | null {
  return readKiroComposer(pane)?.mode ?? null;
}

/** The typed text on the composer's row when it reads "text" (its first row, as kiro paints it); else null. */
export function readKiroComposerText(pane: string): string | null {
  const c = readKiroComposer(pane);
  return c?.mode === "text" ? c.text : null;
}

/**
 * #2683: the composer as a one-line housekeeping command (`/session-id`, `/title …`) sees it: `""` when it is
 * positively empty (the idle placeholder, nothing else), the typed text of a single-row draft, or null for anything
 * else (busy, another mode, wrapped text, no composer). A typed slash command opens kiro's command menu below the box
 * (live 2.34.0, tui and V3; tests/fixtures/kiro-session-id-2681):
 *
 *   `› /session-id`
 *   `/session-id    Print the current session ID`
 *   `──────…`
 *   ` esc to cancel · ↵ to select`
 *
 * and its `›` row is read past that menu. Enter there runs the highlighted entry, the command itself.
 */
export function readKiroCommandComposer(pane: string): string | null {
  const rows = pane.split("\n").map(row => row.replace(/\s+$/, ""));
  let i = rows.length - 1;
  while (i >= 0 && (rows[i] === "" || /^[ \t]{20,}\S/.test(rows[i]!))) i--;
  if (i >= 2 && /^ esc to cancel · .*↵ to select$/.test(rows[i]!) && /^─{20,}$/.test(rows[i - 1]!)) {
    let r = i - 2, entries = 0;
    while (r >= 0 && entries < 12 && /^\/[\w-]+ {2,}\S/.test(rows[r]!)) { r--; entries++; }
    const row = rows[r];
    return entries > 0 && row !== undefined && /^›[ \t]+\/\S/.test(row) ? row.replace(/^›[ \t]+/, "") : null;
  }
  const at = findKiroComposerRow(rows);
  if (!at || at.continued > 0) return null;
  const c = readKiroComposer(pane);
  return c?.mode === "idle" ? "" : c?.mode === "text" ? c.text : null;
}

/**
 * #2683: kiro's own answer to `/session-id`, where only that answer is painted: the alert at the bottom of the chat,
 * on the rows right above the footer (the divider within 8 rows above the composer, and the trust banner's divider
 * above that one when it is shown). Live 2.34.0, tui and V3 (tests/fixtures/kiro-session-id-2681):
 *
 *   `• Session ID: <id>`
 *   `  Resume with: kiro-cli --resume-id <id>`      (the same id)
 *
 * or `• Session ID: none` alone. It is a transient alert (10 s), not a turn. The same lines anywhere else (a quoted
 * user row is `  › …`, an answer scrolls up) are not read; an agent answer that ends with them would sit in the same
 * place, which is why the daemon also requires that the alert was not there before it typed the command. Null when no
 * such alert is shown.
 */
export function readKiroSessionIdAlert(pane: string): string | null {
  const rows = pane.split("\n").map(row => row.replace(/\s+$/, ""));
  const at = findKiroComposerRow(rows);
  if (!at) return null;
  let d = at.index - 1;
  while (d >= 0 && at.index - d <= 8 && !/^─{20,}$/.test(rows[d]!)) d--;
  if (d < 0 || !/^─{20,}$/.test(rows[d]!)) return null;
  if (d >= 2 && /^ \S/.test(rows[d - 1]!) && /^─{20,}$/.test(rows[d - 2]!)) d -= 2;   // ` Trust All Tools active …`
  if (rows[d - 1] === "• Session ID: none") return "none";
  // M-5025: 3.13.0 paints the alert on ONE row, cut with "…" when it does not fit (captured offline at 120 and 80 columns):
  //   `• Session ID: sess_<uuid> Resume with: kiro-cli --resume-id sess_<uuid>` (or `… Resume with: kiro-cli -…`)
  // The id is read from its complete first half; the tail must be kiro's own resume hint for that same id, whole or cut.
  const one = /^• Session ID: ([A-Za-z0-9][A-Za-z0-9_.-]{0,199}) Resume with: (\S.*)$/.exec(rows[d - 1] ?? "");
  if (one && one[1] !== "none") {
    const hint = `kiro-cli --resume-id ${one[1]}`, tail = one[2]!;
    return tail === hint || (tail.endsWith("…") && tail.length > 1 && hint.startsWith(tail.slice(0, -1))) ? one[1]! : null;
  }
  const id = /^ {2}Resume with: kiro-cli --resume-id ([A-Za-z0-9][A-Za-z0-9_.-]{0,199})$/.exec(rows[d - 1] ?? "")?.[1];
  return id !== undefined && id !== "none" && rows[d - 2] === `• Session ID: ${id}` ? id : null;
}

/**
 * #2676: a collapsed paste on the composer's row. The TUI shows a paste of more than 10 lines or 500 characters as one
 * chip (2.34.0 tui.js: `n>1 ? "${n} lines" : "${r} chars"`, then `▸`, then the `Press Tab to expand` hint):
 *
 *   `›  42 lines ▸   Press Tab to expand`   → 42
 *   `›  657 chars ▸   Press Tab to expand`  → 1 (one line, shown only by its length)
 *
 * `text` is the row's text (readKiroComposerText). Null when it is not such a chip.
 */
export function readKiroCollapsedPasteLines(text: string): number | null {
  const m = /^(\d+) (lines|chars) ▸(?:[ \t]+Press Tab to expand)?$/.exec(text.trim());
  if (!m) return null;
  return m[2] === "lines" ? Number(m[1]) : 1;
}

/**
 * #2682: another program owns kiro's pane, so a paste and an Enter would go into it instead of the chat (captured on
 * 2.34.0, tests/fixtures/kiro-2.34.0-takeover-2682). Read from kiro's own rows first:
 * - a focused `/kvim` panel: `── Neovim · focused · Ctrl+\ to chat · :q to close ──`, or `· the agent is waiting on you:`
 *   (unfocused, `Neovim · Ctrl+\ to edit`, the composer has the keys again);
 * - a running `!` command (tui, V3): its PTY takes every keystroke, while the composer still reads busy
 *   (`Kiro is working · Type to steer`) — the nearest turn above kiro's footer is `  › !…`, with only its indented
 *   output and `• Running...` below (kiroBusyTurn; a turn it cannot see is not called a takeover here, but no busy
 *   input is typed into it either: KiroBackend.busyTurnTakesInput);
 * - an editor or pager kiro started (`/editor`, `/transcript`, a full-screen `!vim`/`!less`): no composer row, kiro's
 *   temp file `kiro-editor-XXXXXX/prompt.md` or `kiro-raw-XXXXXX/conversation.md` on screen;
 * - legacy: a `!` command running from its prompt row (the bottom row is the prompt with `!…` after the marker: the
 *   command took the terminal before kiro painted anything else), and its `/editor` and `/reply` temp file
 *   `q_prompt_<uuid>.md` with no prompt row at the bottom;
 * and, only where kiro's input row is not on screen (every engine; legacy's `/editor` and `/reply` run `$EDITOR`), the
 * program's own bottom rows: vi/vim/nvim (`~` rows, its ruler, `-- INSERT --`), less (`:`, `(END)`), more
 * (`--More--`), nano (`GNU nano` and `^X Exit`). `/fullscreen` is not a takeover: the same composer takes input.
 */
export function kiroTakeoverActive(pane: string, ui: "legacy" | "tui" | "v3"): boolean {
  const rows = pane.split("\n").map(row => row.replace(/\s+$/, ""));
  if (ui === "legacy") {
    const prompt = kiroLegacyPromptAtBottom(rows);
    if (prompt !== null) return prompt.startsWith("!");
    if (rows.some(row => /\/q_prompt_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.md\b/.test(row))) return true;
    return fullScreenProgramAtBottom(rows);
  }
  if (rows.some(row => /^─+ Neovim · (?:focused · |the agent is waiting on you: )/.test(row))) return true;
  const at = findKiroComposerRow(rows);
  if (at) {
    const mode = readKiroComposer(pane)?.mode;
    return (mode === "steer" || mode === "queue") && kiroBusyTurn(rows, at.index) === "shell";
  }
  if (rows.some(row => /\/kiro-(?:editor|raw)-[A-Za-z0-9]{6}\/(?:prompt|conversation)\.md\b/.test(row))) return true;
  return fullScreenProgramAtBottom(rows);
}

/**
 * #2682: the legacy UI's prompt row as the last non-blank row — `4% !>` (trust-all) or `4% >`, with an optional
 * `[agent]` prefix and mode glyph, as getBottomReadyPattern — and the text after its marker (a placeholder hint, a
 * draft, or a `!` command it is running); null when the bottom row is not the prompt.
 */
export function kiroLegacyPromptAtBottom(rows: string[]): string | null {
  const last = [...rows].reverse().find(row => row.trim() !== "");
  const m = last === undefined ? null : /^\s*(?:\[[^\]]*\]\s*)?\d+%\s*(?:[^\s\d%!❯>]{1,2}\s+)?(?:!\s?[❯>]|❯|>)(.*)$/.exec(last);
  return m ? m[1]!.trim() : null;
}

/**
 * #2682: what the busy turn nearest above kiro's footer is: "shell" — a `!` command still running (its `  › !` row with
 * only its output and `• Running...` below), "agent" — positive evidence of the agent's turn first (another user row,
 * one of kiro's bullets, its spinner), "unknown" — no footer, or nothing that says either up to the top of the pane.
 * Everything else is passed over, never taken as evidence: the footer and its notes however they wrap, dividers, the
 * tray and tips, indented output.
 */
function kiroBusyTurn(rows: string[], composer: number): "shell" | "agent" | "unknown" {
  let d = composer - 1;
  while (d >= 0 && composer - d <= 8 && !/^─{20,}$/.test(rows[d]!)) d--;
  if (d < 0 || !/^─{20,}$/.test(rows[d]!)) return "unknown";                     // no footer divider within reach
  for (let r = d - 1; r >= 0; r--) {
    const row = rows[r]!;
    if (/^ {2}› !/.test(row)) return "shell";
    if (/^ {2}› /.test(row) || /^• (?!Running\.\.\.$)\S/.test(row) || /^\S[ \t]+(?:Thinking|Working)(?:\.{3}|…)/.test(row)) return "agent";
  }
  return "unknown";
}

/**
 * #2682: whether a busy composer's typed input goes to kiro's own turn: only when that turn is seen to be the agent's.
 * A `!` command's PTY would take it, and a turn it cannot see might be one.
 */
export function kiroBusyTurnTakesInput(pane: string): boolean {
  const rows = pane.split("\n").map(row => row.replace(/\s+$/, ""));
  const at = findKiroComposerRow(rows);
  return at !== null && kiroBusyTurn(rows, at.index) === "agent";
}

/** #2682: a full-screen editor or pager's own bottom rows (vi/vim/nvim, less, more, nano), whoever started it. */
function fullScreenProgramAtBottom(rows: string[]): boolean {
  const shown = rows.filter(row => row.trim() !== "");
  const last = shown[shown.length - 1]?.trim() ?? "";
  if (last === ":" || /\(END\)$/.test(last) || /^--More--/.test(last)) return true;                          // less, more
  if (/^-- (?:INSERT|REPLACE|VISUAL(?: LINE| BLOCK)?) --/.test(last)) return true;                             // vi modes
  if (/\s\d+,\d+(?:-\d+)?\s+(?:All|Top|Bot|\d+%)$/.test(last)) return true;                                     // vi ruler
  if (shown.slice(-7, -1).filter(row => row === "~").length >= 3) return true;                                // vi's empty lines
  return shown.slice(-2).some(row => /\^X Exit/.test(row)) && rows.some(row => /^\s*GNU nano\b/.test(row));   // nano
}

export interface KiroCliCompatibility {
  version?: string;
  supportsLegacyUi: boolean;
  supportsTui: boolean;
  /** `--v3` exists, i.e. this binary has an engine AgEnD must not drift into. */
  supportsV3: boolean;
  /** Values `--agent-engine` accepts; null when the flag does not exist. */
  agentEngines: readonly string[] | null;
  supportsEffortFlag: boolean;
  /**
   * `chat --agent` and `chat --resume-id` both exist: the per-instance agent and conversation can be used (#906).
   * Absent means no — today's command.
   */
  supportsInstanceAgent?: boolean;
  source: "version" | "help" | "unknown";
}

type KiroProbeRunner = (binaryPath: string, args: string[]) => string;

const UNKNOWN_KIRO_COMPATIBILITY: KiroCliCompatibility = {
  supportsLegacyUi: false,
  supportsTui: false,
  supportsV3: false,
  agentEngines: null,
  supportsEffortFlag: false,
  supportsInstanceAgent: false,
  source: "unknown",
};

interface CachedKiroCompatibility {
  cacheKey: string;
  compatibility: KiroCliCompatibility;
  probedAt: number;
}

const compatibilityCache = new Map<string, CachedKiroCompatibility>();
const warnedUnsupportedEffortCacheKeys = new Set<string>();
/** Binary generations whose version-gate warning already went out. */
const warnedVersionGateCacheKeys = new Set<string>();

/**
 * A picker may change its model labels or credit wording between Kiro releases.
 * This broad test is only a safety hold: it must never select an option or
 * claim a service outage. A ready prompt below the picker makes it history.
 */
const KIRO_MODEL_PICKER_HEADER = /^\s*Select model(?: \(type to search\):|:\s+type to search)\s*$/m;

function kiroModelPickerAtTail(pane: string): boolean {
  const lines = pane.replace(/\r/g, "").split("\n");
  let pickerIndex = -1;
  for (let index = lines.length - 1; index >= 0; index--) {
    if (KIRO_MODEL_PICKER_HEADER.test(lines[index])) {
      pickerIndex = index;
      break;
    }
  }
  if (pickerIndex < 0) return false;
  const tail = lines.slice(pickerIndex + 1);
  const composer = readKiroSteerComposer(tail.join("\n"));
  if (tail.some(line => /^\s*\d+%[^\n]*[!❯>]\s+\S/.test(line)) || (composer !== null && composer !== "text")) return false;
  return tail.some(line => /^\s*[>❯›]\s*\*?\s*\S/.test(line));
}

const KIRO_TRUST_HEADER = "Warning: Kiro is running in trust all tools mode";
const KIRO_TRUST_PATTERN = /^\s*(?:Warning: Kiro is running in trust all tools mode|Do you trust the files\?)\s*$/m;
const KIRO_TRUST_OPTIONS = ["No, exit", "Yes, I accept", "Yes, and don't ask again"] as const;
const KIRO_TRUST_BODY_1 = "In this mode, Kiro will execute all tool calls — including shell commands, file operations, and MCP tools — without asking for your approval.";
const KIRO_TRUST_BODY_2 = "This mode is intended for sandboxed or disposable environments only. Do not use it on a machine with access to sensitive data or production systems.";
const KIRO_TRUST_BODY_3 = "By proceeding, you confirm that you understand the risks and accept responsibility for all actions taken during this session.";
const KIRO_CARD_MIN_DIV_WIDTH = 40;

function kiroMaxRowWidth(rows: readonly string[]): number {
  let max = 0;
  for (const row of rows) {
    const len = row.length;
    if (len > max) max = len;
  }
  return max;
}

/**
 * M-5670: strict remoteCard reader for Kiro's held "Warning: Kiro is running in trust all tools mode" dialog.
 * Only activates via the holdOnly entry when auto-answer does not apply (non-trust-all launch, cursor on standing
 * "Yes, and don't ask again", or after the one-shot launch fence). Drops the standing "Yes, and don't ask again"
 * choice so chat offers only Escape refusal ("No, exit") and per-session "Yes, I accept".
 */
export function readKiroTrustPromptCard(pane: string): RemoteQuestionCard | null {
  if (pane.length > 256_000) return null;
  const state = kiroTrustPromptState(pane);
  if (!state.active || state.cursor === null) return null;
  const rows = pane.replace(/\r/g, "").split("\n").map(row => row.trimEnd());
  let header = -1;
  let headerCount = 0;
  for (let i = 0; i < rows.length; i++) {
    if (KIRO_TRUST_PATTERN.test(rows[i]!)) { header = i; headerCount++; }
  }
  if (header < 1 || headerCount !== 1) return null;
  if (rows[header] !== ` ${KIRO_TRUST_HEADER}`) return null;

  const body = rows.slice(header + 1);
  const divTop = rows[header - 1]!;
  const divMid = body[0] ?? "";
  if (!/^ ─{40,}$/.test(divTop) || divTop !== divMid) return null;
  const divWidth = divTop.length - 1;
  if (divWidth < KIRO_CARD_MIN_DIV_WIDTH || divWidth + 2 < kiroMaxRowWidth(rows)) return null;

  const choice = (row: string, label: string) => {
    if (row.trim() === label) return true;
    const hit = /^\s*(\S)\s+(.+)$/.exec(row);
    return hit?.[2] === label;
  };
  const first = body.findIndex(row => choice(row, KIRO_TRUST_OPTIONS[0]));
  if (first < 1) return null;
  const tail = body.slice(first).filter(row => row.trim());
  if (tail.length !== 5 || tail[3] !== divTop) return null;

  // Every non-blank row inside the dialog frame must keep Kiro's leading space (zero col-0 rows).
  for (let i = header - 1; i < rows.length; i++) {
    if (rows[i]!.trim() && !rows[i]!.startsWith(" ")) return null;
  }

  // Verify the exact three warning paragraphs (wrap-tolerant) so a forged body never passes.
  const descText = body.slice(1, first).map(row => row.trim()).filter(Boolean).join("\n");
  const expectedBody = new RegExp(`^${wrapTolerant(KIRO_TRUST_BODY_1)}\\n${wrapTolerant(KIRO_TRUST_BODY_2)}\\n${wrapTolerant(KIRO_TRUST_BODY_3)}$`);
  if (!expectedBody.test(descText)) return null;

  // Standing "Yes, and don't ask again" (row 2) is intentionally omitted; real pane row/cursor stay aligned.
  const options: RemoteCardOption[] = [
    { n: 1, title: KIRO_TRUST_OPTIONS[0], recommended: false, description: null, submitKey: "Escape" },
    { n: 2, title: KIRO_TRUST_OPTIONS[1], recommended: false, description: null, row: 1 },
  ];
  const question = [KIRO_TRUST_HEADER, KIRO_TRUST_BODY_1, KIRO_TRUST_BODY_2, KIRO_TRUST_BODY_3].join("\n\n");
  const identity = `kiro-trust-all-tools:${createHash("sha256").update(JSON.stringify([KIRO_TRUST_HEADER, ...KIRO_TRUST_OPTIONS])).digest("hex")}`;

  return {
    kind: "question",
    identity,
    title: "Kiro",
    question,
    approval: true,
    page: "options",
    options,
    freeText: false,
    cursor: state.cursor,
    typed: null,
    rowWidth: 0,
    noSkip: true,
    webOnly: true,
    humanOnly: true,
  };
}

/**
 * #849A: only the captured 2.27.1 TUI trust-all-tools layout can receive a
 * key. Unknown layouts remain held. A live composer or model picker below
 * the header makes it history, not a consent request. The old synthetic
 * workspace-trust shape is observable but never auto-accepted.
 */
export function kiroTrustPromptState(pane: string): KiroLaunchPromptState {
  const none: KiroLaunchPromptState = { active: false, cursor: null };
  if (kiroModelPickerAtTail(pane)) return none;
  const rows = pane.replace(/\r/g, "").split("\n").map(row => row.trimEnd());
  let header = -1;
  for (let index = rows.length - 1; index >= 0; index--) {
    if (KIRO_TRUST_PATTERN.test(rows[index])) { header = index; break; }
  }
  if (header < 0) return none;
  const body = rows.slice(header + 1);
  if (body.some(row => KIRO_COMPOSER_ROW.test(row))) return none;
  const choice = (row: string, label: string) => {
    if (row.trim() === label) return { glyph: null };
    const hit = /^\s*(\S)\s+(.+)$/.exec(row);
    return hit?.[2] === label ? { glyph: hit[1] } : null;
  };
  const held: KiroLaunchPromptState = { active: true, cursor: null };
  if (rows[header].trim() !== KIRO_TRUST_HEADER) {
    // A question alone is not permission evidence. A structurally selected
    // two-choice workspace prompt is held for a human, not navigated.
    return body.some(row => choice(row, KIRO_TRUST_OPTIONS[0]))
      && body.some(row => choice(row, KIRO_TRUST_OPTIONS[1])) ? held : none;
  }
  const first = body.findIndex(row => choice(row, KIRO_TRUST_OPTIONS[0]) !== null);
  if (first < 0) return held;
  if (body.slice(0, first).some(row => KIRO_TRUST_OPTIONS.some(label => choice(row, label)))) return held;
  const options = body.slice(first).filter(row => row.trim());
  // Exact labels/order, divider and key-hint tail from the native fixture.
  // No inferred two-option layout, added option, or arbitrary output suffix.
  if (options.length !== 5 || !/^─{3,}$/.test(options[3].trim())
    || !/^esc to cancel\s*·\s*↑↓ to navigate\s*·\s*↵ to select$/.test(options[4].trim())) return held;
  const hits = KIRO_TRUST_OPTIONS.map((label, index) => choice(options[index], label));
  if (hits.some(hit => !hit)) return held;
  const marked = hits.flatMap((hit, index) => hit!.glyph === null ? [] : [index]);
  if (marked.length !== 1 || !KIRO_PROMPT_CURSOR.test(hits[marked[0]]!.glyph!)) return held;
  return { active: true, cursor: marked[0] };
}

function kiroTrustPromptDialogs(trustAll: boolean): RuntimeDialog[] {
  const guarded = { pattern: KIRO_TRUST_PATTERN, blocksDelivery: true, inputBlocked: true, verifyAfterKeys: true, oncePerLaunch: true } as const;
  const at = (pane: string, cursor: number) => {
    const state = kiroTrustPromptState(pane);
    return trustAll && state.active && state.cursor === cursor;
  };
  return [
    {
      ...guarded, keys: ["Down"], autoResolutionKey: "kiro-trust-all-tools-step",
      description: "Kiro trust confirmation — one step off 'No, exit'",
      isActive: pane => at(pane, 0),
    },
    {
      ...guarded, keys: ["Enter"], autoResolutionKey: "kiro-trust-all-tools-confirm",
      description: "Kiro trust confirmation — confirm per-session 'Yes, I accept'",
      isActive: pane => at(pane, 1),
    },
    {
      pattern: KIRO_TRUST_PATTERN, keys: [], holdOnly: true, blocksDelivery: true, inputBlocked: true,
      description: "Kiro trust confirmation — unsafe or unverified choice; holding for a human",
      isActive: pane => kiroTrustPromptState(pane).active,
      requestIdentity: pane => readKiroTrustPromptCard(pane)?.identity ?? null,
      remoteCard: readKiroTrustPromptCard,
    },
  ];
}

const KIRO_WORKSPACE_TRUST_HEADER = "Trust this workspace?";
const KIRO_WORKSPACE_TRUST_PATTERN = /^\s*Trust this workspace\?\s*$/m;
const KIRO_WORKSPACE_TRUST_OPTIONS = ["Trust, continue", "Don't trust, exit"] as const;
const KIRO_WORKSPACE_TRUST_GRANT = "Trusting lets Kiro use this workspace's configuration. Kiro will be able to read, edit, and execute files here.";
/** The folder text, or the two home-directory rows (kiro does not save trust for home, so it asks every launch). */
const KIRO_WORKSPACE_TRUST_FOLDER = "This folder can contain hooks, agents, MCP servers and workflows that run commands on your machine. Only trust folders you know.";
const KIRO_WORKSPACE_TRUST_HOME = "This is your home directory; its .kiro configuration is your user-level configuration. Trust for home isn't saved; you'll be asked each launch.";
const KIRO_WORKSPACE_TRUST_TAIL = /^esc to exit\s*·\s*↑↓ to navigate\s*·\s*↵ to select$/;
const KIRO_WORKSPACE_TRUST_REVOKE = "Revoke later by removing workspaceTrusted from";

/**
 * #2345: kiro-cli 2.33.0's V3 (kas) engine asks "Trust this workspace?" before its TUI mounts, in every folder without
 * `workspaceTrusted` in ~/.kiro/workspace-roots/<hash>/permissions.yaml (home: every launch). Only the captured layouts
 * (tests/fixtures/kiro-2.33.0-audit) have a known cursor: the header between dividers, the folder or home text, the two
 * options in order, a divider, the key-hint tail, then only the wrapped revoke path (folder layout only). The error,
 * mid-session "cancel" and notice variants, and any other shape, are active with an unknown cursor — held, never keyed.
 */
export function kiroWorkspaceTrustState(pane: string): KiroLaunchPromptState {
  const none: KiroLaunchPromptState = { active: false, cursor: null };
  const rows = pane.replace(/\r/g, "").split("\n").map(row => row.trimEnd());
  let header = -1;
  for (let index = rows.length - 1; index >= 0; index--) {
    if (KIRO_WORKSPACE_TRUST_PATTERN.test(rows[index])) { header = index; break; }
  }
  if (header < 0) return none;
  const body = rows.slice(header + 1);
  if (body.some(row => KIRO_COMPOSER_ROW.test(row))) return none;
  // Declined: kiro printed why it quit below the prompt it left on screen.
  if (new RegExp(wrapTolerant("Kiro exited without loading this folder.")).test(body.join("\n"))) return none;
  // A question alone is not a prompt: a decline row ("Don't trust, exit|cancel") must be below it.
  if (!body.some(row => /^\s*(?:\S\s+)?Don't trust, \S+$/.test(row))) return none;
  const held: KiroLaunchPromptState = { active: true, cursor: null };
  const divider = (row: string | undefined) => row !== undefined && /^─{3,}$/.test(row.trim());
  if (rows[header].trim() !== KIRO_WORKSPACE_TRUST_HEADER || !divider(rows[header - 1]) || !divider(body[0])) return held;
  const choice = (row: string, label: string) => {
    if (row.trim() === label) return { glyph: null };
    const hit = /^\s*(\S)\s+(.+)$/.exec(row);
    return hit?.[2] === label ? { glyph: hit[1] } : null;
  };
  const first = body.findIndex(row => choice(row, KIRO_WORKSPACE_TRUST_OPTIONS[0]) !== null);
  if (first < 0) return held;
  // The folder path (wrapped as kiro paints it), then the folder or home text, then the grant text.
  const description = body.slice(1, first).map(row => row.trim()).filter(Boolean).join("\n");
  const text = (lead: string) => new RegExp(`^[^\\n]+(?:\\n[^\\n]+)*?\\n${wrapTolerant(lead)}\\n${wrapTolerant(KIRO_WORKSPACE_TRUST_GRANT)}$`);
  const home = text(KIRO_WORKSPACE_TRUST_HOME).test(description);
  if (!home && !text(KIRO_WORKSPACE_TRUST_FOLDER).test(description)) return held;
  const rest = body.slice(first).filter(row => row.trim());
  if (rest.length < 4 || !divider(rest[2]) || !KIRO_WORKSPACE_TRUST_TAIL.test(rest[3].trim())) return held;
  const after = rest.slice(4).map(row => row.trim());
  if (home ? after.length > 0 : !kiroWorkspaceTrustRevoke(after)) return held;
  const hits = KIRO_WORKSPACE_TRUST_OPTIONS.map((label, index) => choice(rest[index], label));
  if (hits.some(hit => !hit)) return held;
  const marked = hits.flatMap((hit, index) => hit!.glyph === null ? [] : [index]);
  if (marked.length !== 1 || !KIRO_PROMPT_CURSOR.test(hits[marked[0]]!.glyph!)) return held;
  return { active: true, cursor: marked[0] };
}

/** "Revoke later by removing workspaceTrusted from" and the permissions file it names, hard-wrapped at the pane width. */
function kiroWorkspaceTrustRevoke(rows: string[]): boolean {
  const joined = rows.join("\n");
  if (!joined.startsWith(KIRO_WORKSPACE_TRUST_REVOKE)) return false;
  const path = joined.slice(KIRO_WORKSPACE_TRUST_REVOKE.length).replace(/^[ \t]+|^\n/, "").replace(/\n/g, "");
  return /^\S.*\/\.kiro\/workspace-roots\/[0-9a-f]+\/permissions\.(?:yaml|json)$/.test(path);
}

/**
 * M-5670: strict remoteCard reader for Kiro V3's held "Trust this workspace?" dialog.
 * Only activates via the holdOnly entry when auto-answer does not apply (non-trust-all launch, cursor moved to
 * "Don't trust, exit", or after the one-shot launch fence).
 */
export function readKiroWorkspaceTrustCard(pane: string): RemoteQuestionCard | null {
  if (pane.length > 256_000) return null;
  const state = kiroWorkspaceTrustState(pane);
  if (!state.active || state.cursor === null) return null;
  const rows = pane.replace(/\r/g, "").split("\n").map(row => row.trimEnd());
  let header = -1;
  let headerCount = 0;
  for (let i = 0; i < rows.length; i++) {
    if (KIRO_WORKSPACE_TRUST_PATTERN.test(rows[i]!)) { header = i; headerCount++; }
  }
  if (header < 1 || headerCount !== 1) return null;
  if (rows[header] !== ` ${KIRO_WORKSPACE_TRUST_HEADER}`) return null;

  const body = rows.slice(header + 1);
  const divTop = rows[header - 1]!;
  const divMid = body[0] ?? "";
  if (!/^ ─{40,}$/.test(divTop) || divTop !== divMid) return null;
  const divWidth = divTop.length - 1;
  if (divWidth < KIRO_CARD_MIN_DIV_WIDTH || divWidth + 2 < kiroMaxRowWidth(rows)) return null;

  const choice = (row: string, label: string) => {
    if (row.trim() === label) return true;
    const hit = /^\s*(\S)\s+(.+)$/.exec(row);
    return hit?.[2] === label;
  };
  const first = body.findIndex(row => choice(row, KIRO_WORKSPACE_TRUST_OPTIONS[0]));
  if (first < 1) return null;
  const rest = body.slice(first).filter(row => row.trim());
  if (rest.length < 4 || rest[2] !== divTop) return null;

  // Every non-blank row from the top divider through the end of the prompt must stay indented (zero col-0 rows).
  for (let i = header - 1; i < rows.length; i++) {
    if (rows[i]!.trim() && !rows[i]!.startsWith(" ")) return null;
  }

  // Separate the wrapped workspace path from Kiro's known folder/home explanation.
  const descRows = body.slice(1, first).map(row => row.trim()).filter(Boolean);
  const descText = descRows.join("\n");
  const extract = (lead: string) =>
    new RegExp(`^([^\\n]+(?:\\n[^\\n]+)*?)\\n(${wrapTolerant(lead)})\\n(${wrapTolerant(KIRO_WORKSPACE_TRUST_GRANT)})$`).exec(descText);
  const homeMatch = extract(KIRO_WORKSPACE_TRUST_HOME);
  const folderMatch = homeMatch ? null : extract(KIRO_WORKSPACE_TRUST_FOLDER);
  const match = homeMatch ?? folderMatch;
  if (!match) return null;
  const pathText = match[1]!.replace(/\n/g, "");
  if (!pathText || pathText.length > 1000 || /[\x00-\x1f]/.test(pathText)) return null;
  const leadText = homeMatch ? KIRO_WORKSPACE_TRUST_HOME : KIRO_WORKSPACE_TRUST_FOLDER;

  const options: RemoteCardOption[] = [
    { n: 1, title: KIRO_WORKSPACE_TRUST_OPTIONS[0], recommended: false, description: null, row: 0 },
    { n: 2, title: KIRO_WORKSPACE_TRUST_OPTIONS[1], recommended: false, description: null, submitKey: "Escape" },
  ];
  const question = [KIRO_WORKSPACE_TRUST_HEADER, pathText, leadText, KIRO_WORKSPACE_TRUST_GRANT].join("\n\n");
  const identity = `kiro-workspace-trust:${createHash("sha256").update(JSON.stringify([KIRO_WORKSPACE_TRUST_HEADER, pathText, homeMatch ? "home" : "folder"])).digest("hex")}`;

  return {
    kind: "question",
    identity,
    title: "Kiro",
    question,
    approval: true,
    page: "options",
    options,
    freeText: false,
    cursor: state.cursor,
    typed: null,
    rowWidth: 0,
    noSkip: true,
    webOnly: true,
    humanOnly: true,
  };
}

/**
 * #2345: under --trust-all-tools the operator already lets kiro run every tool in this folder, and the trust-all
 * confirmation that follows is answered on the same opt-in — so the captured prompt with the cursor on its default
 * "Trust, continue" gets Enter. A cursor on "Don't trust, exit" was moved there by someone: held, not overridden. Without
 * trust-all, or in any other layout, it is held for a human, and no delivery's Enter can answer it.
 */
function kiroWorkspaceTrustDialogs(trustAll: boolean): RuntimeDialog[] {
  return [
    {
      pattern: KIRO_WORKSPACE_TRUST_PATTERN, keys: ["Enter"], autoResolutionKey: "kiro-workspace-trust-confirm",
      blocksDelivery: true, inputBlocked: true, verifyAfterKeys: true, oncePerLaunch: true,
      description: "Kiro workspace trust (V3) — confirm 'Trust, continue' under --trust-all-tools",
      isActive: pane => { const state = kiroWorkspaceTrustState(pane); return trustAll && state.active && state.cursor === 0; },
    },
    {
      pattern: KIRO_WORKSPACE_TRUST_PATTERN, keys: [], holdOnly: true, blocksDelivery: true, inputBlocked: true,
      description: "Kiro workspace trust (V3) — answer 'Trust this workspace?' in the instance pane",
      isActive: pane => kiroWorkspaceTrustState(pane).active,
      requestIdentity: pane => readKiroWorkspaceTrustCard(pane)?.identity ?? null,
      remoteCard: readKiroWorkspaceTrustCard,
    },
  ];
}

const KIRO_MCP_INPUT_HEADER = /^\s*Input requested · \S.*$/;
const KIRO_MCP_INPUT_FOOTER = /^\s*esc to cancel · ↑↓ to navigate · enter to select(?: · ctrl\+s to submit)?$/;

/**
 * #2587: kiro-cli 2.34.0's V3 engine answers an MCP server's `elicitation/create` (a tool asking the user for input)
 * with a card in place of the composer: a divider, `Input requested · <server>`, a divider, the server's message and
 * one row per form field then Submit / Decline (form mode) — or Host, URL and Open in browser / Copy URL / I'll open it
 * myself / Decline / Cancel (url mode) — with exactly one `❯` cursor row, a divider, and the key hints as the last row
 * (tests/fixtures/kiro-2.34.0-audit). Bottom-anchored: the card is live only while it is what the pane ends with. The
 * answer can carry credentials or a sign-in, so it is the person's: never a key, and no delivery's Enter may land in it.
 */
export function kiroMcpInputRequestActive(pane: string): boolean {
  const rows = pane.replace(/\r/g, "").split("\n").map(row => row.trimEnd());
  let last = rows.length - 1;
  while (last >= 0 && !rows[last].trim()) last--;
  if (last < 0 || !KIRO_MCP_INPUT_FOOTER.test(rows[last])) return false;
  const divider = (row: string | undefined) => row !== undefined && /^─{3,}$/.test(row.trim());
  if (!divider(rows[last - 1])) return false;
  let header = -1;
  for (let index = last - 2; index >= 1; index--) {
    if (KIRO_MCP_INPUT_HEADER.test(rows[index])) { header = index; break; }
  }
  if (header < 0 || !divider(rows[header - 1]) || !divider(rows[header + 1])) return false;
  const body = rows.slice(header + 2, last - 1);
  // A V3 composer (`›` at column 0) inside means the card is history. A lone `>` is a form field's own input caret.
  if (body.some(row => divider(row) || /^›(?:[ \t]|$)/.test(row))) return false;
  return body.filter(row => /^\s*❯\s+\S/.test(row)).length === 1;
}

const KIRO_QUESTION_HEADER = /^\s*(?:\S.* > )?Question$/;
const KIRO_QUESTION_FOOTER = /^\s*esc to (?:cancel|go back) · ↑↓ to navigate(?: · space to toggle)? · ↵ to submit$/;

/**
 * #2592: kiro's V3 engine shows the agent's question to the user (`question_request`) as a card in place of the
 * composer: a divider, `Question` (or `<name> > Question`), the question, numbered options (a description row under
 * one, `(recommended)` after one) and `Type a different answer…`, a divider, and the key hints as the last row — or, in
 * an option's sub-options, `[✓] <title>` rows and `esc to go back · … · space to toggle · ↵ to submit`
 * (tests/fixtures/kiro-question-2592; unchanged from 2.33.1 to 2.34.0). Any typed character turns the card into a free
 * answer and Enter submits it, so a delivered message would become the answer to a question nobody read. The person
 * answers it in the pane (the user's decision on #2592); it is never keyed. Bottom-anchored like
 * kiroMcpInputRequestActive: the header is the row right under the nearest divider above the key hints' divider.
 */
export function kiroQuestionCardActive(pane: string): boolean {
  const rows = pane.replace(/\r/g, "").split("\n").map(row => row.trimEnd());
  let last = rows.length - 1;
  while (last >= 0 && !rows[last].trim()) last--;
  if (last < 0 || !KIRO_QUESTION_FOOTER.test(rows[last])) return false;
  const divider = (row: string | undefined) => row !== undefined && /^─{3,}$/.test(row.trim());
  if (!divider(rows[last - 1])) return false;
  let top = last - 2;
  while (top >= 0 && !divider(rows[top])) top--;
  if (top < 0 || !KIRO_QUESTION_HEADER.test(rows[top + 1] ?? "")) return false;
  const body = rows.slice(top + 2, last - 1);
  // The question, then the options: a V3 composer (`›` at column 0) among them means the card is history.
  if (body.length < 2 || body.some(row => /^›(?:[ \t]|$)/.test(row))) return false;
  return body.filter(row => /^\s*❯\s+\S/.test(row)).length === 1;
}

/**
 * M-5671: the bottom of a Question card whose top is off the screen. kiro 3.x puts an empty row between options, so
 * about 15 of them no longer fit AgEnD's 36 rows (tests/fixtures/kiro-long-question-5665, *-options-25-rows-36). The key
 * hints and their divider end the pane, nothing above them is the card's own top, and the rows are its options.
 */
export function kiroQuestionCutActive(pane: string): boolean {
  const rows = pane.replace(/\r/g, "").split("\n").map(row => row.trimEnd());
  let last = rows.length - 1;
  while (last >= 0 && !rows[last].trim()) last--;
  if (last < 1 || !KIRO_QUESTION_FOOTER.test(rows[last])) return false;
  const divider = (row: string) => /^─{3,}$/.test(row.trim());
  if (!divider(rows[last - 1])) return false;
  const body = rows.slice(0, last - 1);
  if (body.some(row => divider(row) || /^›(?:[ \t]|$)/.test(row))) return false;
  return body.filter(row => KIRO_QUESTION_OPTION_ROW.test(row) || KIRO_QUESTION_SUBOPTION_ROW.test(row)).length >= 2;
}

/** #2675: the live card's rows — the header row, the body between it and the key hints' divider, and the key hints. */
function kiroCardRows(pane: string, headerAt: (rows: string[], last: number) => number): { header: string; body: string[]; footer: string; width: number } | null {
  const rows = pane.replace(/\r/g, "").split("\n").map(row => row.trimEnd());
  let last = rows.length - 1;
  while (last >= 0 && !rows[last].trim()) last--;
  const header = headerAt(rows, last);
  return header < 0 ? null : { header: rows[header].trim(), body: rows.slice(header + 1, last - 1), footer: rows[last].trim(), width: rows[last - 1].trim().length };
}

const KIRO_QUESTION_OPTION_ROW = /^ (❯| ) (\d+)\. +(.*?)( \(recommended\))?$/;
const KIRO_QUESTION_SUBOPTION_ROW = /^ (❯| ) \[(✓| )\] (.*)$/;
const KIRO_QUESTION_FREE_ROW = /^ (❯| ) (Type a different answer…|or type feedback to request changes)$/;

/**
 * #2675: the live Question card (see kiroQuestionCardActive), read for a person to answer from the chat: the question,
 * the numbered options (`(recommended)` and the description row under one), the typed-answer row, and where the `❯`
 * is (tui.js `A0`; tests/fixtures/kiro-question-2592). On a sub-options page the rows are the `[✓]` boxes; while an
 * answer is being typed the last row is `❯ <text>`. A row the shapes above do not account for is a wrapped title (the
 * card's own indent) or description (deeper), joined to the row it continues; one before any option belongs to the
 * question. Null when the card is not live, or when it is in a shape this reader does not know.
 */
export function readKiroQuestionCard(pane: string): RemoteQuestionCard | null {
  if (!kiroQuestionCardActive(pane)) return null;
  const card = kiroCardRows(pane, (rows, last) => {
    let top = last - 2;
    while (top >= 0 && !/^─{3,}$/.test(rows[top].trim())) top--;
    return top + 1;
  });
  if (!card) return null;
  const page: RemoteQuestionCard["page"] = /space to toggle/.test(card.footer) ? "suboptions" : "options";
  const question: string[] = [];
  const options: RemoteCardOption[] = [];
  let cursor: number | null = null, freeText = false, typed: string | null = null, freeRow = false;
  for (const row of card.body) {
    const option = page === "options" ? KIRO_QUESTION_OPTION_ROW.exec(row) : null;
    const sub = page === "suboptions" ? KIRO_QUESTION_SUBOPTION_ROW.exec(row) : null;
    const free = page === "options" ? KIRO_QUESTION_FREE_ROW.exec(row) : null;
    if (freeRow) return null;   // nothing follows the typed-answer row
    if (option && Number(option[2]) === options.length + 1) {
      if (option[1] === "❯") cursor = options.length;
      options.push({ n: options.length + 1, title: option[3], recommended: option[4] !== undefined, description: null });
    } else if (sub) {
      if (sub[1] === "❯") cursor = options.length;
      options.push({ n: options.length + 1, title: sub[3], recommended: false, description: null, checked: sub[2] === "✓" });
    } else if (free) {
      freeText = true; freeRow = true;
      if (free[1] === "❯") cursor = options.length;
    } else if (page === "options" && options.length > 0 && /^ ❯ /.test(row)) {
      freeText = true; freeRow = true; typed = row.slice(3);
    } else if (!row.trim()) {
      continue;
    } else if (options.length === 0) {
      question.push(row.replace(/^ /, ""));
    } else {
      const lastOption = options[options.length - 1];
      if (/^ {5,}\S/.test(row)) lastOption.description = lastOption.description === null ? row.trim() : `${lastOption.description} ${row.trim()}`;
      else if (lastOption.description === null) lastOption.title = `${lastOption.title} ${row.trim()}`;
      else return null;
    }
  }
  if (options.length === 0 || question.length === 0) return null;
  const typing = typed !== null;
  if (typing ? cursor !== null : cursor === null) return null;
  const titles = options.map(option => `${option.n}. ${option.title}`).join("\n");
  return {
    kind: "question", identity: `${card.header}\n${question.join("\n")}\n${page === "suboptions" ? "sub" : "options"}\n${titles}`,
    title: card.header, question: question.join("\n").trim(), page: typing ? "freetext" : page, options, freeText, cursor, typed, rowWidth: card.width,
  };
}

const KIRO_MCP_INPUT_ACTIONS = new Set(["Submit", "Decline", "Open in browser", "Copy URL", "I'll open it myself", "Cancel"]);

/**
 * #2675: the live MCP `Input requested` card (see kiroMcpInputRequestActive), read for the chat: the server, the body
 * as painted, with the `URL:` row masked (a sign-in link stays in the pane), its action rows, and the `❯` row. Its
 * identity is the server, the mode, the message's first row and the actions: moving or filling in a field keeps it.
 */
export function readKiroMcpInputCard(pane: string): RemoteInputCard | null {
  if (!kiroMcpInputRequestActive(pane)) return null;
  const card = kiroCardRows(pane, (rows, last) => {
    for (let index = last - 2; index >= 1; index--) if (KIRO_MCP_INPUT_HEADER.test(rows[index])) return index;
    return -1;
  });
  if (!card) return null;
  // The URL row is masked, and so is every row after it up to the next action row: a long URL wraps (#2677 review).
  let inUrl = false;
  const body = card.body.slice(1).flatMap(row => {
    if (/^\s*URL: /.test(row)) { inUrl = true; return [row.replace(/URL: .*$/, "URL: (shown in the instance pane)")]; }
    if (inUrl && KIRO_MCP_INPUT_ACTIONS.has(row.replace(/^ ❯ /, "   ").trim())) inUrl = false;
    return inUrl ? [] : [row];
  });
  const strip = (row: string) => row.replace(/^ ❯ /, "   ").trim();
  const cursorRow = body.find(row => /^\s*❯\s+\S/.test(row));
  if (!cursorRow) return null;
  return {
    kind: "input", server: card.header.replace(/^Input requested · /, ""),
    mode: /ctrl\+s to submit/.test(card.footer) ? "form" : "url",
    rows: body.map(row => row.replace(/^ ❯ /, "   ").replace(/^ {3}/, "")).filter(row => row.trim()),
    actions: body.map(strip).filter(row => KIRO_MCP_INPUT_ACTIONS.has(row)),
    cursorRow: strip(cursorRow),
    // The focused field paints extra rows (its value, its caret) and a typed value changes its row: neither is another request.
    identity: `${card.header}\n${/ctrl\+s to submit/.test(card.footer) ? "form" : "url"}\n${strip(body[0] ?? "")}\n${body.map(strip).filter(row => KIRO_MCP_INPUT_ACTIONS.has(row)).join("|")}`,
  };
}

/**
 * Kiro's service-unavailable path opens the same picker as `/model`, but only
 * the former needs incident escalation. The runtime scanner and delivery gate
 * share this bottom-anchored test: a warning in old scrollback, an ordinary
 * `/model` picker, or a quoted transcript followed by a prompt is not enough.
 * Model rows are validated for their credit multiplier; it is precisely why
 * AgEnD must not pick a replacement on the user's behalf.
 */
export function kiroUnavailableModelPickerActive(pane: string): boolean {
  const lines = pane.replace(/\r/g, "").split("\n");
  let pickerIndex = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (KIRO_MODEL_PICKER_HEADER.test(lines[i])) {
      pickerIndex = i;
      break;
    }
  }
  if (pickerIndex < 0) return false;

  const context = lines.slice(Math.max(0, pickerIndex - 8), pickerIndex);
  let troubleIndex = -1;
  for (let i = context.length - 1; i >= 0; i--) {
    if (/^\s*Kiro is having trouble responding right now:\s*$/.test(context[i])) {
      troubleIndex = i;
      break;
    }
  }
  if (troubleIndex < 0) return false;
  const warning = context.slice(troubleIndex + 1).join(" ").replace(/\s+/g, " ");
  if (!/^ ?The model you['’]ve selected is temporarily unavailable\. Please select a different model\. ?$/.test(warning)) return false;

  const cursorRow = /^\s*[>❯›]\s*\*?\s*[a-z0-9][a-z0-9._/-]*\s+\d+(?:\.\d+)?x credits\b/i;
  const modelRow = /^\s*\*?\s*[a-z0-9][a-z0-9._/-]*\s+\d+(?:\.\d+)?x credits\b/i;
  let cursorCount = 0;
  let modelCount = 0;
  let wrappedDescription = false;
  for (const line of lines.slice(pickerIndex + 1)) {
    if (!line.trim()) continue;
    if (cursorRow.test(line)) {
      cursorCount++;
      modelCount++;
      wrappedDescription = false;
    } else if (modelRow.test(line)) {
      modelCount++;
      wrappedDescription = false;
    } else if (modelCount > 0 && !wrappedDescription && /^(?:[a-z][a-z ]+|[0-9]+)$/i.test(line)) {
      // tmux capture-pane does not join a long description that wraps at the
      // viewport edge. The real 80-column picker splits "DeepSeek V3.2"
      // across lines, leaving just "2" on the second line.
      wrappedDescription = true;
    } else {
      return false;
    }
  }
  return cursorCount === 1 && modelCount >= 1;
}

export interface KiroLaunchPromptSpec {
  /** Text that identifies the prompt; the LAST occurrence heads it. */
  header: string;
  /** Option labels, in screen order (matched as a row prefix). */
  options: readonly string[];
}

export interface KiroLaunchPromptState {
  /** The prompt is the current interactive region of the pane. */
  active: boolean;
  /** Index into `options` of the one row with a recognised cursor; null = unknown. */
  cursor: number | null;
}

const KIRO_PROMPT_CURSOR = /^[❯›>]$/;
const KIRO_PROMPT_FOOTER = /navigate|select|↑|↓|\benter\b|\besc\b/i;

/**
 * Whether a kiro launch prompt owns the pane right now, and where its cursor
 * is. Bottom-anchored on purpose: below the header come only its description,
 * then exactly its option rows in order, then at most a short key-hint footer.
 * A quoted copy of the prompt in a transcript has the reply and the composer
 * row (`12% !>`) below it, so it is not active and never receives a key.
 *
 * The cursor is known only when exactly one option row carries a glyph AgEnD
 * recognises; any other glyph, none, or two is "unknown" — still active, so
 * it is held for a human, never answered.
 */
export function kiroLaunchPromptState(pane: string, spec: KiroLaunchPromptSpec): KiroLaunchPromptState {
  const none: KiroLaunchPromptState = { active: false, cursor: null };
  const rows = pane.replace(/\r/g, "").split("\n").map(row => row.replace(/\s+$/, ""));
  let header = -1;
  for (let i = rows.length - 1; i >= 0; i--) {
    if (rows[i].includes(spec.header)) { header = i; break; }
  }
  if (header < 0) return none;
  const body = rows.slice(header + 1);
  const optionRow = (row: string, label: string) => {
    const match = /^\s*(?:(\S)\s+)?(.*)$/.exec(row);
    if (match && match[2].startsWith(label)) return { glyph: match[1] ?? null };
    // No glyph: the label itself starts the row.
    return row.trim().startsWith(label) ? { glyph: null } : null;
  };
  const first = body.findIndex(row => optionRow(row, spec.options[0]) !== null);
  if (first < 0) return none;
  // A composer row anywhere below the header — before the options or after
  // them — means this is quoted history with the input box back on screen.
  // Checked before the footer test, whose keywords (enter/select/esc) a
  // composer line can contain.
  if (body.some(row => KIRO_COMPOSER_ROW.test(row))) return none;
  const optionRows = body.slice(first).filter(row => row.trim());
  if (optionRows.length < spec.options.length) return none;
  const glyphs: (string | null)[] = [];
  for (let i = 0; i < spec.options.length; i++) {
    const hit = optionRow(optionRows[i], spec.options[i]);
    if (!hit) return none;
    glyphs.push(hit.glyph);
  }
  const trailing = optionRows.slice(spec.options.length);
  if (trailing.length > 2 || !trailing.every(row => KIRO_PROMPT_FOOTER.test(row))) return none;
  const marked = glyphs.map((g, i) => (g !== null ? i : -1)).filter(i => i >= 0);
  if (marked.length !== 1 || !KIRO_PROMPT_CURSOR.test(glyphs[marked[0]]!)) return { active: true, cursor: null };
  return { active: true, cursor: marked[0] };
}

/** Kiro's legacy input row, or the archived TUI's column-zero `›` composer (including typed text). */
const KIRO_COMPOSER_ROW = /^\s*(?:\[[^\]]*\]\s*)?\d+%\s*\S{0,2}\s*!?\s*[❯>]|^\s*[!❯>]\s*$|^›(?:[ \t]|$)/;

/**
 * Launch prompts that would move an instance off its engine (#1109). Text
 * from the kiro-cli 2.27.0 binary (crates/chat-cli/src/launch/v3_ease_in.rs,
 * auto_migrate.rs); not yet seen live — the V3 prompt is offered to 25% of
 * internal users only.
 *
 * The first option of each is the one that switches, so it is never confirmed:
 * a cursor verified on it gets ONE Down, and only a later capture that shows
 * the cursor on the option that changes nothing gets Enter. Anything else —
 * an unrecognised cursor, "Don't ask again" (saved for the whole machine), or
 * a Down that did not move the cursor — is held for a human: deliveries stay
 * blocked and the parked-dialog report fires.
 */
const KIRO_V3_EASE_IN: KiroLaunchPromptSpec = {
  header: "CLI 3.0 is becoming the default experience",
  options: ["Switch to 3.0 and upgrade my configs", "Remind me later", "Don't ask again"],
};
const KIRO_AGENT_UPGRADE: KiroLaunchPromptSpec = {
  header: "Your agent configs are still in the 2.0 format",
  options: ["Enable auto-upgrade", "Not now"],
};
/**
 * #1308: kiro-cli 2.28.0's Classic nudge (crates/chat-cli/src/launch/classic_nudge.rs), shown before a Classic
 * session starts, including one launched with the pinned `--legacy-ui --agent-engine=v1`. "Switch to 3.0" saves v3 as
 * the machine-wide default and reruns the session in 3.0; "Remind me later" only stores a 7-day snooze
 * (`classicNudge.snoozeUntil`). It has no "don't ask again", so it returns weekly. Captured live from 2.28.0
 * (tests/fixtures/kiro-2.28.0-classic-nudge/). The header is the description's first words, which stay on its first
 * row however narrow the pane; the rest of the description re-wraps with the width.
 */
export const KIRO_CLASSIC_NUDGE: KiroLaunchPromptSpec = {
  header: "Classic is being deprecated with the Kiro CLI 3.0",
  options: ["Switch to 3.0 and upgrade my agent configs", "Remind me later"],
};

/**
 * #1784: kiro-cli 2.30.0 renamed "3.0" to "V3" (and "2.0" to "V2") in all three prompts above, so none of their specs matched
 * any more: the Classic nudge's first option is now "Switch to V3 and upgrade my agent configs", the ease-in prompt
 * opens "You're using Kiro CLI V2. Switch to V3 today.", and the agent-config prompt says "V2 format". Unrecognised, the
 * nudge was neither answered nor held — a legacy instance sat at it taking no messages (its Enter gate held them), and
 * a TUI instance has no such gate. Same choices, same safe answers; the 2.29 wording stays for hosts still on it.
 * Captured live from 2.30.0 (tests/fixtures/kiro-2.30.0-audit/); the other two from the 2.30.0 binary's own text.
 */
export const KIRO_CLASSIC_NUDGE_V3: KiroLaunchPromptSpec = {
  header: "Classic is being deprecated with the Kiro CLI 3.0",
  options: ["Switch to V3 and upgrade my agent configs", "Remind me later"],
};
const KIRO_V3_EASE_IN_V2_USER: KiroLaunchPromptSpec = {
  header: "You're using Kiro CLI V2",
  options: ["Switch to V3 and upgrade my configs", "Remind me later", "Don't ask again"],
};
const KIRO_AGENT_UPGRADE_V2_FORMAT: KiroLaunchPromptSpec = {
  header: "Your agent configs are still in the V2 format",
  options: ["Enable auto-upgrade", "Not now"],
};

function kiroLaunchPromptDialogs(spec: KiroLaunchPromptSpec, name: string, key: string, keep: number): RuntimeDialog[] {
  const pattern = new RegExp(spec.header.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const state = (pane: string) => kiroLaunchPromptState(pane, spec);
  const guarded = { pattern, blocksDelivery: true, inputBlocked: true, verifyAfterKeys: true } as const;
  return [
    {
      ...guarded,
      keys: ["Down"],
      description: `${name} — cursor on '${spec.options[0]}': one step down`,
      isActive: pane => { const s = state(pane); return s.active && s.cursor === 0; },
      autoResolutionKey: `${key}-step`,
    },
    {
      ...guarded,
      keys: ["Enter"],
      description: `${name} — confirm '${spec.options[keep]}'`,
      isActive: pane => { const s = state(pane); return s.active && s.cursor === keep; },
      autoResolutionKey: `${key}-confirm`,
    },
    {
      pattern,
      keys: [],
      holdOnly: true,
      blocksDelivery: true,
      inputBlocked: true,
      description: `${name} — not on a choice AgEnD can make safely; holding for a human`,
      isActive: pane => state(pane).active,
    },
  ];
}

const KIRO3_CHOICE_HEADER = "Kiro CLI 3.0 is here.";
const KIRO3_CHOICE_STANDING_OPT = "Stay on V2, don't ask again";
const KIRO3_CHOICE_VARIANTS: ReadonlyArray<readonly string[]> = [
  ["Continue with V3", "Exit"],
  ["Switch to V3", "Keep V2"],
  ["Switch to the terminal UI and launch", "Exit"],
  ["Continue with V3", "Stay on V2, remind me later", KIRO3_CHOICE_STANDING_OPT],
];

/** 3.0 keeps the old flags in help, but these menus cannot preserve Classic. Never answer them. */
export function kiro3ChoiceActive(pane: string): boolean {
  return KIRO3_CHOICE_VARIANTS.some(options => kiroLaunchPromptState(pane, { header: KIRO3_CHOICE_HEADER, options }).active);
}

/**
 * M-5670: strict remoteCard reader for Kiro's held "Kiro CLI 3.0 is here." launch choice dialog.
 * Drops standing "Stay on V2, don't ask again" so chat never persists a standing opt-out.
 */
export function readKiro3ChoiceCard(pane: string): RemoteQuestionCard | null {
  if (pane.length > 256_000) return null;
  let matchedOptions: readonly string[] | null = null;
  let cursor: number | null = null;
  for (const variant of KIRO3_CHOICE_VARIANTS) {
    const state = kiroLaunchPromptState(pane, { header: KIRO3_CHOICE_HEADER, options: variant });
    if (state.active && state.cursor !== null) {
      matchedOptions = variant;
      cursor = state.cursor;
      break;
    }
  }
  if (!matchedOptions || cursor === null) return null;

  const rows = pane.replace(/\r/g, "").split("\n").map(row => row.trimEnd());
  let header = -1;
  let headerCount = 0;
  for (let i = 0; i < rows.length; i++) {
    if (rows[i]!.includes(KIRO3_CHOICE_HEADER)) { header = i; headerCount++; }
  }
  if (header < 0 || headerCount !== 1) return null;
  // Launch screen must start cleanly at column 0 with zero non-blank lines above it (rejects transcript quotes).
  if (!rows[header]!.startsWith(KIRO3_CHOICE_HEADER)) return null;
  for (let i = 0; i < header; i++) {
    if (rows[i]!.trim()) return null;
  }

  const exactOptionRow = (row: string, label: string): { glyph: string | null } | null => {
    const cur = /^ {0,2}([❯›>]) (.+)$/.exec(row);
    if (cur && cur[2] === label) return { glyph: cur[1]! };
    const plain = /^ {2,4}(\S.*)$/.exec(row);
    if (plain && plain[1] === label) return { glyph: null };
    return null;
  };

  const body = rows.slice(header + 1);
  const first = body.findIndex(row => exactOptionRow(row, matchedOptions![0]!) !== null);
  if (first < 0) return null;

  // Validate exact option rows in screen order with exactly one cursor and no forged suffixes.
  const afterFirst = body.slice(first).filter(row => row.trim());
  if (afterFirst.length < matchedOptions.length) return null;
  let exactCursor = -1;
  for (let i = 0; i < matchedOptions.length; i++) {
    const hit = exactOptionRow(afterFirst[i]!, matchedOptions[i]!);
    if (!hit) return null;
    if (hit.glyph !== null) {
      if (exactCursor >= 0) return null;
      exactCursor = i;
    }
  }
  if (exactCursor !== cursor) return null;

  // Description lines (header + paragraph rows before options): bounded, zero cursor/composer rows.
  const descLines = [rows[header]!, ...body.slice(0, first)].map(row => row.trim()).filter(Boolean);
  if (descLines.length === 0 || descLines.length > 12) return null;
  if (descLines.some(row => /^[❯›>]\s/.test(row) || KIRO_COMPOSER_ROW.test(row))) return null;

  // Filter out standing "Stay on V2, don't ask again" while keeping real pane row indices for walking.
  const options: RemoteCardOption[] = [];
  for (let i = 0; i < matchedOptions.length; i++) {
    const label = matchedOptions[i]!;
    if (label === KIRO3_CHOICE_STANDING_OPT) continue;
    options.push({ n: options.length + 1, title: label, recommended: false, description: null, row: i });
  }
  if (options.length < 2) return null;

  const question = descLines.join("\n");
  const identity = `kiro-3-choice:${createHash("sha256").update(JSON.stringify([descLines, matchedOptions])).digest("hex")}`;

  return {
    kind: "question",
    identity,
    title: "Kiro",
    question,
    approval: true,
    page: "options",
    options,
    freeText: false,
    cursor: exactCursor,
    typed: null,
    rowWidth: 0,
    noSkip: true,
    webOnly: true,
    humanOnly: true,
  };
}

function kiro3ChoiceDialog(): RuntimeDialog {
  return { pattern: /Kiro CLI 3\.0 is here\./, keys: [], holdOnly: true, blocksDelivery: true, inputBlocked: true,
    interactionKind: "kiro_choice", description: t("kiro3.running"), isActive: kiro3ChoiceActive,
    requestIdentity: pane => readKiro3ChoiceCard(pane)?.identity ?? null,
    remoteCard: readKiro3ChoiceCard };
}

/** Advertised compatibility aliases do not prove the retired V1 engine exists. */
function kiro3Classic(ui: string, compat: KiroCliCompatibility): boolean {
  const version = parseSemver(compat.version);
  return ui === "legacy" && !!version && version[0] >= 3;
}

const KIRO_ENGINE_PROMPT_DIALOGS: RuntimeDialog[] = [
  ...kiroLaunchPromptDialogs(KIRO_V3_EASE_IN, "Kiro V3 ease-in prompt", "kiro-v3-ease-in", 1),
  ...kiroLaunchPromptDialogs(KIRO_AGENT_UPGRADE, "Kiro 3.0 agent-config upgrade prompt", "kiro-agent-upgrade", 1),
  ...kiroLaunchPromptDialogs(KIRO_CLASSIC_NUDGE, "Kiro Classic deprecation nudge", "kiro-classic-nudge", 1),
  ...kiroLaunchPromptDialogs(KIRO_V3_EASE_IN_V2_USER, "Kiro V3 ease-in prompt", "kiro-v3-ease-in", 1),
  ...kiroLaunchPromptDialogs(KIRO_AGENT_UPGRADE_V2_FORMAT, "Kiro V3 agent-config upgrade prompt", "kiro-agent-upgrade", 1),
  ...kiroLaunchPromptDialogs(KIRO_CLASSIC_NUDGE_V3, "Kiro Classic deprecation nudge", "kiro-classic-nudge", 1),
];

function parseSemver(value: string | undefined): [number, number, number] | undefined {
  const match = value?.match(/\b(\d+)\.(\d+)\.(\d+)\b/);
  if (!match) return undefined;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function versionAtLeast(version: [number, number, number], minimum: string): boolean {
  const required = parseSemver(minimum)!;
  for (let i = 0; i < 3; i++) {
    if (version[i] !== required[i]) return version[i] > required[i];
  }
  return true;
}

/** Verified carry/reconcile stays on supported 2.x and requires the same capabilities as launch. */
export function supportsVerifiedKiroMigration(compat: KiroCliCompatibility): boolean {
  // `version` retains the complete --version line (e.g. "kiro-cli 2.34.0").
  const version = parseSemver(compat.version);
  return !!version && version[0] === 2 && versionAtLeast(version, "2.34.0")
    && compat.supportsTui && compat.supportsInstanceAgent === true && compat.agentEngines?.includes("v2") === true;
}

function helpAdvertisesFlag(help: string, flag: string): boolean {
  // clap prints a short alias first when there is one: `  -r, --resume`.
  return new RegExp(`^\\s*(?:-[A-Za-z0-9],\\s*)?${flag}(?:[ =<,]|$)`, "m").test(help);
}

/**
 * The values `chat --help` lists for --agent-engine, or null without the flag.
 * clap prints them as `[possible values: v2, v1, v3]` a few lines below the
 * flag; the quoted names in its description are the fallback.
 */
export function parseKiroAgentEngines(help: string): string[] | null {
  const lines = help.split("\n");
  const at = lines.findIndex(line => KIRO_HELP_OPTION_ROW.test(line) && /--agent-engine\b/.test(line));
  if (at < 0) return null;
  // Only this option's own description/value block: it ends at the next
  // option row, so a neighbour's `[possible values: …]` is never read as ours.
  let end = at + 1;
  while (end < lines.length && !KIRO_HELP_OPTION_ROW.test(lines[end])) end++;
  const block = lines.slice(at, end);
  for (const line of block) {
    const listed = line.match(/\[possible values:\s*([^\]]+)\]/);
    if (listed) return listed[1].split(",").map(v => v.trim()).filter(Boolean);
  }
  const quoted = [...block.slice(1).join(" ").matchAll(/"([a-z0-9]+)"/gi)].map(m => m[1]);
  // Present but without legible values: [] — nothing to pin to, so refused.
  return [...new Set(quoted)];
}

/** A clap option row: `  -r, --resume`, `      --agent-engine <ENGINE>`. */
const KIRO_HELP_OPTION_ROW = /^\s*(?:-[A-Za-z0-9],\s*)?--[a-z][a-z0-9-]*/;

/**
 * Whether `help` is kiro's `chat --help` at all. Every release from 1.26 to
 * 2.27 prints the clap usage line and the --trust-all-tools / --resume options
 * AgEnD launches with. An empty or truncated help proves nothing — in
 * particular not that the binary is old enough to have no engine to pin.
 */
function isKiroChatHelp(help: string): boolean {
  return /^Usage:\s+\S*kiro\S*\s+chat\b/m.test(help)
    && helpAdvertisesFlag(help, "--trust-all-tools")
    && helpAdvertisesFlag(help, "--resume");
}

/** What a released kiro-cli version accepts, per the table above. */
function compatibilityFromVersion(version: string, parsed: [number, number, number]): KiroCliCompatibility {
  const has = (min: string) => versionAtLeast(parsed, min);
  return {
    version,
    supportsLegacyUi: has(KIRO_LEGACY_UI_MIN),
    supportsTui: has(KIRO_LEGACY_UI_MIN),
    supportsV3: has("2.8.0"),
    agentEngines: has("2.8.0") ? ["v2", "v1", "v3"]
      : has("2.4.0") ? ["v2", "v1", "kas"]
      : has("2.3.0") ? ["rust", "kas"]
      : null,
    supportsEffortFlag: has(KIRO_EFFORT_FLAG_MIN),
    supportsInstanceAgent: has(KIRO_INSTANCE_AGENT_MIN),
    source: "version",
  };
}

function compatibilityFromHelp(version: string | undefined, help: string): KiroCliCompatibility {
  if (!isKiroChatHelp(help)) return { ...UNKNOWN_KIRO_COMPATIBILITY, version };
  return {
    version,
    supportsLegacyUi: helpAdvertisesFlag(help, "--legacy-ui"),
    supportsTui: helpAdvertisesFlag(help, "--tui"),
    supportsV3: helpAdvertisesFlag(help, "--v3"),
    agentEngines: parseKiroAgentEngines(help),
    supportsEffortFlag: helpAdvertisesFlag(help, "--effort"),
    // The flags are listed long before 2.21, but the behaviour #906 relies on was verified from 2.21 on: an unknown or
    // older version keeps today's command.
    supportsInstanceAgent: helpAdvertisesFlag(help, "--agent") && helpAdvertisesFlag(help, "--resume-id")
      && (() => { const v = parseSemver(version); return !!v && versionAtLeast(v, KIRO_INSTANCE_AGENT_MIN); })(),
    source: "help",
  };
}

/**
 * #2598 (D1): kiro-cli-chat skips its self-update when this is set (2.30.0 and 2.34.0 both read it). AgEnD pins the
 * kiro version it has audited; an in-place update can swap the engine a running fleet depends on (3.0 drops legacy).
 * Every chat AgEnD starts carries it: the instance launch (a shell prefix) and the probes (their child env). The
 * host-wide `app.disableAutoupdates` setting is the operator's half; this holds even where that was never set.
 */
export const KIRO_NO_AUTO_UPDATE = "KIRO_NO_AUTO_UPDATE";

/** A kiro child's environment: the given one (default: ours) with self-update off. */
export function kiroChildEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...base, [KIRO_NO_AUTO_UPDATE]: "1" };
}

/**
 * Probe once per binary generation. A version AgEnD has run (<= TESTED_MAX)
 * is answered from the table without a second CLI call; anything newer, or a
 * version string that does not parse, is answered by the binary's own
 * `chat --help` — 3.0 included, which is exactly where the table stops being
 * evidence.
 */
export function probeKiroCliCompatibility(
  binaryPath: string,
  run: KiroProbeRunner = (binary, args) => measureSyncWork(args[0] === "--version" ? "kiro.version" : "kiro.help", () => execFileSync(binary, args, {
    encoding: "utf-8",
    timeout: 5000,
    stdio: ["ignore", "pipe", "ignore"],
    env: kiroChildEnv(),
  })),
): KiroCliCompatibility {
  return measureSyncWork("kiro.compatibilitySync", () => probeKiroCliCompatibilitySync(binaryPath, run));
}
function probeKiroCliCompatibilitySync(binaryPath: string, run: KiroProbeRunner): KiroCliCompatibility {
  let version: string | undefined;
  try {
    version = run(binaryPath, ["--version"]).trim().split("\n")[0].slice(0, 80) || undefined;
  } catch { /* fall through to capability help */ }

  const parsed = parseSemver(version);
  if (parsed && !versionAtLeast(parsed, nextPatch(KIRO_TESTED_MAX))) {
    return compatibilityFromVersion(version!, parsed);
  }
  try {
    return compatibilityFromHelp(version, run(binaryPath, ["chat", "--help"]));
  } catch {
    // An untested 2.x whose help cannot be read is still a 2.x; a 3.x or an
    // unidentified binary is not something to guess about.
    if (parsed && !versionAtLeast(parsed, "3.0.0")) return compatibilityFromVersion(version!, parsed);
    return { ...UNKNOWN_KIRO_COMPATIBILITY, version };
  }
}

function nextPatch(version: string): string {
  const [major, minor, patch] = parseSemver(version)!;
  return `${major}.${minor}.${patch + 1}`;
}

export type KiroLaunchPlan =
  | { kind: "launch"; ui: "legacy" | "tui" | "v3"; flags: string[] }
  | { kind: "refuse"; reason: string };

/**
 * Pin the UI AND the engine on every launch (#1109). A flag outranks kiro's
 * persisted `chat.agentEngine`, which the V3 ease-in prompt writes for the
 * whole machine and which kiro 3.0 may default to V3. An instance's
 * conversation lives in its engine's store — classic sqlite, V2 JSON, V3 KAS —
 * and moving between them forks it one way, so a launch AgEnD cannot pin to
 * the instance's own engine is refused, never run on whatever kiro defaults to.
 */
/** One attempt's launch plan (#906): see KiroBackend.planInstanceLaunch. */
interface KiroInstanceLaunch {
  cwd: string;
  skipResume: boolean;
  engine: "v1" | "v2" | "v3" | null;
  credentialProfile: string | null;
  mode: "legacy" | "resume" | "fresh";
  /** Legacy mode's launch warning, if any — or, #2714, why a recorded conversation was given up. */
  reason: string | null;
  /** #2714: for the log and the Log tab only — a compaction followed, or why one was not. */
  notes?: string[];
  agent: string | null;
  id?: string;
  agentConfirmed: boolean;
}

/** #2714: what a resume decision says about a compaction, for the log and the Log tab. */
function kiroCompactionNotes(decision: Extract<KiroIdentityDecision, { mode: "resume" }>): string[] {
  const notes: string[] = [];
  if (decision.followed?.length) notes.push(t("kiro.compaction_followed", decision.followed[0]!, decision.id));
  const kept = decision.kept;
  if (kept?.reason === "unreadable") notes.push(t("kiro.compaction_kept_unreadable", decision.id));
  else if (kept?.reason === "over-budget") notes.push(t("kiro.compaction_kept_over_budget", decision.id));
  else if (kept?.reason === "ambiguous") notes.push(t("kiro.compaction_kept_ambiguous", decision.id, kept.from, kept.candidates.join(", ")));
  else if (kept?.reason === "not-ours") notes.push(t("kiro.compaction_kept_not_ours", decision.id, kept.from, kept.candidate));
  return notes;
}

/** #2598 B3: engines in the order a conversation can move between them (never back). */
const KIRO_ENGINE_RANK: Record<"legacy" | "tui" | "v3", number> = { legacy: 1, tui: 2, v3: 3 };

/** Binary generations already told they cannot isolate (once each). */
const warnedNoInstanceAgentKeys = new Set<string>();
/** Instances already told about an untagged steering file (once each). */
const warnedUntaggedSteering = new Set<string>();

/**
 * #1800: the in-session `/agent swap` after a resume (#906 §3) is SUSPENDED. A user's kiro instance lost AgEnD's
 * tools after the swap and could not `reply`. Until that is understood, a resumed conversation keeps the agent it was
 * saved under and gets AgEnD's server and instructions from the shared files — the setup kiro instances ran on before
 * #906 — whether or not an earlier switch was recorded. Fresh conversations still start as the instance's own agent
 * (`--agent`). Re-enabling waits for the cause (#1800) and belongs to the kiro v2/v3 plan (#849). Tests that
 * exercise the switch itself turn it back on.
 */
export const kiroResumeAgentSwitch = { enabled: false };

/** The classic (v1) conversation store an instance launches with: its credential profile's, else the shared one. */
export function kiroV1DbPath(credentialProfile: string | null): string {
  const home = credentialProfile
    ? credentialProfileStoreHome(getAgendHome(), "kiro-cli", credentialProfile)
    : join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "kiro-cli");
  return join(home, "data.sqlite3");
}

/** The TUI (v2) session files: `<KIRO_HOME or ~/.kiro>/sessions/cli` — not per credential profile. */
export function kiroV2SessionsDir(): string {
  return join(process.env.KIRO_HOME?.trim() || join(homedir(), ".kiro"), "sessions", "cli");
}

/**
 * Adoption evidence (#906 §2): the engine ledger shows this instance launched here — same directory, credential
 * profile and engine — before #906 (no "--agent" in that launch). Without that
 * evidence, only the separately guarded #1624 pre-ledger fallback may adopt.
 */
export function kiroLaunchedHereBefore(instance: string, workingDirectory: string, credentialProfile: string | null, engine: "v1" | "v2", ledgerPath?: string): boolean {
  const ledger = readKiroLedger(ledgerPath);
  const entry = Object.hasOwn(ledger, instance) ? ledger[instance] : undefined;
  if (!entry || resolve(entry.workingDirectory) !== resolve(workingDirectory) || entry.credentialProfile !== credentialProfile) return false;
  return entry.lastLaunch.ui === (engine === "v1" ? "legacy" : "tui") && !entry.lastLaunch.flags.includes("--agent");
}

/** The legacy UI's prompt row: an optional `[agent]`, the context percentage, an optional mode glyph, the marker. */
const LEGACY_PROMPT_ROW = /^\s*(?:\[([^\]]+)\]\s*)?\d+%\s*(?:[^\s\d%!❯>]{1,2}\s+)?(?:!\s?[❯>]|❯|>)/;
/** A TUI status row: `<agent> · <model> · …`. */
const TUI_STATUS_ROW = /^\s*(\S+) · /;
const RULE_ROW = /^[\s─━│┃╭╮╰╯┌┐└┘]*$/;
/** The right-aligned hint under the TUI input row: far right, a slash command or two. */
const TUI_HINT_ROW = /^\s{20,}\/[\w-]+(?: [\w-]+)*(?: · \/[\w-]+(?: [\w-]+)*)*$/;

/**
 * The agent the live layout shows (#906 §3) — never a name quoted in the conversation above it:
 *  - legacy: the pane's last non-empty row, only when it is the prompt row; `[name]` on it, or the default agent;
 *  - TUI / v3: the status row directly above the input row (the last `›` row; earlier `›` rows are the user's past
 *    messages, which sit above it), skipping rule rows.
 * Null when the layout cannot be read.
 */
export function readActiveKiroAgent(pane: string, ui: "legacy" | "tui" | "v3"): string | null {
  const rows = pane.split("\n").map(r => r.replace(/\s+$/, ""));
  if (ui === "legacy") {
    const last = [...rows].reverse().find(r => r.trim() !== "");
    const m = last ? LEGACY_PROMPT_ROW.exec(last) : null;
    return m ? (m[1] ?? "kiro_default") : null;
  }
  let input = -1;
  for (let i = rows.length - 1; i >= 0; i--) if (/^\s*›/.test(rows[i]!)) { input = i; break; }
  if (input < 0) return null;
  // The live bottom layout ends with the input row: below it only blank or rule rows and the right-aligned hint
  // (`/copy to clipboard`, `/sessions to resume · …`). Anything else — a modal, a panel, output — means the pair
  // above it is not the live one (#1416 review).
  for (let i = input + 1; i < rows.length; i++) {
    const row = rows[i]!;
    if (row.trim() === "" || RULE_ROW.test(row) || TUI_HINT_ROW.test(row)) continue;
    return null;
  }
  for (let i = input - 1; i >= 0; i--) {
    if (RULE_ROW.test(rows[i]!)) continue;
    const m = TUI_STATUS_ROW.exec(rows[i]!);
    return m ? m[1]! : null;
  }
  return null;
}

/** Model on Kiro 2.34's live footer (status, cwd, optional branch, blank, idle composer).
 * Separate from readActiveKiroAgent: do not widen the disabled agent-switch action's reader.
 */
export function readActiveKiroModel(pane: string, expectedAgent?: string): string | null {
  if (readKiroSteerComposer(pane) !== "idle") return null;
  const rows = pane.split("\n").map(row => row.replace(/\s+$/, "")), at = findKiroComposerRow(rows);
  if (!at) return null;
  let cwd = false, branch = false;
  // Footer only. Never search backwards through arbitrary output or a model picker for a matching model.
  for (let i = at.index - 1; i >= Math.max(0, at.index - 8); i--) {
    const row = rows[i]!;
    if (!row.trim() || RULE_ROW.test(row)) continue;
    if (!branch && /^\s*\([^()\r\n]{1,128}\)\s*$/.test(row)) { branch = true; continue; }
    if (!cwd && /^\s*(?:\/[^\x00-\x1f]*|~(?:\/[^\x00-\x1f]*)?)\s*$/.test(row)) { cwd = true; continue; }
    const status = /^\s*(\S+) · ([A-Za-z0-9_.:/-]{1,128}) · .+$/.exec(row);
    return cwd && status && (expectedAgent === undefined || status[1] === expectedAgent) ? status[2]! : null;
  }
  return null;
}

export function planKiroLaunch(ui: "legacy" | "tui" | "v3", compat: KiroCliCompatibility): KiroLaunchPlan {
  const version = compat.version ?? "of unknown version";
  if (kiro3Classic(ui, compat)) return { kind: "refuse", reason: t("kiro3.classic", version.replace(/^kiro-cli\s+/, "")) };
  if (ui === "v3") return { kind: "launch", ui, flags: ["--v3"] };
  const engines = compat.agentEngines;
  // A binary with no engine choice at all (before 2.3) has nowhere to drift —
  // but only a version AgEnD knows proves that. Read from --help, a missing
  // selector is just a missing selector: a new release that dropped it must
  // not be launched on its default.
  const knownOld = compat.source === "version";
  const singleEngine = knownOld && engines === null && !compat.supportsV3;
  // 2.3 offered rust|kas with rust (the legacy engine) as its default. Only
  // the version table may say "this is 2.3": a newer help that happens to
  // list `rust` without v1/v2 is a new release, and its default is unknown.
  const rustEra = knownOld && engines?.includes("rust") === true && !compat.supportsV3;
  if (ui === "legacy") {
    if (!compat.supportsLegacyUi) {
      // Before 1.27 classic was the only UI: nothing to select.
      if (!compat.supportsTui && singleEngine) return { kind: "launch", ui, flags: [] };
      return {
        kind: "refuse",
        reason: `kiro-cli ${version} no longer offers the legacy UI (--legacy-ui) this instance runs on. `
          + "AgEnD will not start it on another UI or engine: its conversation would not come along (#1109). "
          + "Install a kiro-cli 2.x to keep using it; moving instances to the terminal UI is #1110.",
      };
    }
    if (engines?.includes("v1")) return { kind: "launch", ui, flags: ["--legacy-ui", "--agent-engine=v1"] };
    if (singleEngine || rustEra) return { kind: "launch", ui, flags: ["--legacy-ui"] };
    return {
      kind: "refuse",
      reason: `kiro-cli ${version} has --legacy-ui but no v1 agent engine to pin it to `
        + `(--agent-engine accepts: ${engines?.join(", ") || "nothing AgEnD recognises"}). `
        + "AgEnD will not let it pick an engine on its own (#1109).",
    };
  }
  // tui
  if (!compat.supportsTui) {
    if (singleEngine) return { kind: "launch", ui, flags: [] };
    return { kind: "refuse", reason: `kiro-cli ${version} has no --tui flag; AgEnD cannot tell which UI it would start (#1109).` };
  }
  if (engines?.includes("v2")) return { kind: "launch", ui, flags: ["--tui", "--agent-engine=v2"] };
  if (singleEngine || rustEra) return { kind: "launch", ui, flags: ["--tui"] };
  return {
    kind: "refuse",
    reason: `kiro-cli ${version} has no v2 agent engine to pin the terminal UI to `
      + `(--agent-engine accepts: ${engines?.join(", ") || "nothing AgEnD recognises"}). `
      + "AgEnD will not let it pick an engine on its own (#1109).",
  };
}

function kiroBinaryCacheKey(binaryPath: string): string {
  try {
    const stat = statSync(binaryPath);
    // Kiro may upgrade its binary in place. Metadata makes a new binary
    // generation probe again without putting synchronous CLI calls on every
    // createBackend() hot path.
    return `${binaryPath}\0${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}`;
  } catch {
    // If the binary is installed later, its new stat-derived key invalidates
    // this conservative "unavailable" result automatically.
    return `${binaryPath}\0unavailable`;
  }
}

/**
 * How long an "unknown" probe result is reused. A binary that exists but did
 * not answer (a 5s timeout on a loaded host) refuses its launch, and the
 * fleet's startup retry must get a fresh probe rather than the same miss.
 */
const UNKNOWN_COMPATIBILITY_TTL_MS = 60_000;

function cachedKiroCliCompatibility(binaryPath: string, run?: KiroProbeRunner): CachedKiroCompatibility {
  const cacheKey = kiroBinaryCacheKey(binaryPath);
  const cached = compatibilityCache.get(cacheKey);
  if (cached && (cached.compatibility.source !== "unknown" || Date.now() - cached.probedAt < UNKNOWN_COMPATIBILITY_TTL_MS)) {
    return cached;
  }
  const entry = { cacheKey, compatibility: probeKiroCliCompatibility(binaryPath, run), probedAt: Date.now() };
  compatibilityCache.set(cacheKey, entry);
  return entry;
}

/** Process-level memo used by backend construction; exported for regression tests. */
export function getCachedKiroCliCompatibility(
  binaryPath: string,
  run?: KiroProbeRunner,
): KiroCliCompatibility {
  return cachedKiroCliCompatibility(binaryPath, run).compatibility;
}

/** Test-only reset for the process-level compatibility and warning memo. */
export function resetKiroCompatibilityCacheForTests(): void {
  compatibilityCache.clear();
  warnedUnsupportedEffortCacheKeys.clear();
  warnedVersionGateCacheKeys.clear();
}

/** The kiro-cli compatibility AgEnD last probed for a launch: read by kiro_engine_status, which never probes itself. */
export interface KiroCompatibilitySnapshot {
  binaryPath: string;
  compatibility: KiroCliCompatibility;
  at: string;
}
let lastKiroCompatibility: KiroCompatibilitySnapshot | null = null;
export function lastKiroCompatibilitySnapshot(): KiroCompatibilitySnapshot | null {
  return lastKiroCompatibility;
}
function publishKiroCompatibility(binaryPath: string, compatibility: KiroCliCompatibility): void {
  lastKiroCompatibility = { binaryPath, compatibility, at: new Date().toISOString() };
}

/**
 * #1636: regex source for `text` as it may sit in a pane read without joining wrapped rows (the error monitor's
 * capture has no `-J`, and `window-size latest` lets an attached terminal make the pane narrow): tmux wraps at the
 * column, mid-word, and drops a row's trailing spaces — so a row break may fall between any two characters, and a
 * space may be lost at a row's end. Nothing else is loosened: a gap between words is a space or a row break, never
 * nothing (Prism, #1637 R3), and the words and their order are exact.
 */
export function wrapTolerant(text: string): string {
  const chars = [...text];
  let out = "";
  chars.forEach((ch, i) => {
    if (ch === " ") { out += "(?:[ \\t]*\\n[ \\t]*|[ \\t]+)"; return; }          // a space, or one row break (spaces either side)
    if (i > 0 && chars[i - 1] !== " ") out += "\\n?";                          // a break inside a word
    out += ch.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  });
  return out;
}
const KIRO_MESSAGE_LEAD = "^[ \\t]*(?:\u25CF[ \\t]*)?(?:\u26A0\uFE0F?[ \\t]*)?";   // a row start, then the TUI's ● and the ⚠️, if any
/** #1636: kiro's throttling lines (upstream Amazon Q Developer CLI, Throttling branch); see getErrorPatterns. */
export const KIRO_RATE_LIMIT_SCREEN = new RegExp(
  KIRO_MESSAGE_LEAD + wrapTolerant("Kiro rate limit reached:") + "[ \\t]*\\r?\\n[ \\t]*"
  + wrapTolerant("Request quota exceeded. Please wait a moment and try again."),
  "m",
);
/** #1636: kiro's monthly cap (MonthlyLimitReached branch); see getErrorPatterns. */
export const KIRO_REQUEST_LIMIT_SCREEN = new RegExp(
  KIRO_MESSAGE_LEAD + "(?:" + ["Hourly", "Daily", "Weekly", "Monthly"].map(wrapTolerant).join("|") + ")"
  + wrapTolerant(" request limit reached") + "(?:[ \\t]*$|" + wrapTolerant(" - The limits reset on") + "\\b)",
  "m",
);

/** #2598: Kiro 2.34 lists a carried UUID in both V2 and classic; this proves presence, not a missing session. */
export const KIRO_AMBIGUOUS_RESUME_SCREEN = new RegExp(
  wrapTolerant('Error: Session id "') + '[A-Za-z0-9_.\\n-]{1,256}' + wrapTolerant('" is ambiguous (')
  + "\\d+" + wrapTolerant(" matches)."), "m",
);

/** Startup budget for a `--resume` launch (60% first output, 40% ready). */
export const KIRO_RESUME_STARTUP_BUDGET_MS = 60_000;

export class KiroBackend implements CliBackend {
  readonly binaryName = "kiro-cli";
  private replyGuardOptedIn = false;

  /** Only legacy/TUI launch plans have verified turn-end signals (#1144). */
  get replyCompletionGuard(): boolean {
    return this.replyGuardOptedIn;
  }

  private binaryPath: string;
  private compatibility: KiroCliCompatibility;
  private compatibilityCacheKey?: string;
  /** Injected by tests: never re-probed. */
  private readonly fixedCompatibility: boolean;
  private warnedUnsupportedEffort = false;
  /**
   * UI flavour and trust mode of the LAST command built. The Enter-drop
   * delivery gate (dropsEnterWhileBusy / getBottomReadyPattern) is specific to
   * the legacy UI's prompt row, so both are derived from what was actually
   * launched rather than assumed. Defaults match kiro's config defaults
   * (`kiro_ui: legacy`, `--trust-all-tools`) for a backend that has not built a
   * command yet.
   */
  private activeUi: "legacy" | "tui" | "v3" = "legacy";
  private activeTrustAll = true;
  /** Version-gate notice for the launch just built (consumeLaunchWarning). */
  private launchWarning: string | null = null;
  /** #2648: what this launch's model came from, for a model error to be judged by (decideKiroModelError). */
  private launchModels: { instanceDir: string; ownModel: string | null; launchModel: string | null; conversation: string | null } | null = null;
  /**
   * What this launch attempt resumes and as which agent (#906), resolved once per attempt in writeConfig — it claims
   * conversations and records fresh starts — and read by the buildCommand that follows it.
   */
  private launchPlan: KiroInstanceLaunch | null = null;
  /** The plan of the command last built: what agentSwitch() works from. */
  private activePlan: KiroInstanceLaunch | null = null;
  /** #1218: the last launch built in full (cleared when a build starts, set only when it returns). */
  private builtLaunch: KiroLogLaunch | null = null;
  private preparedV2Store: { key: string; store: KiroStoreRead } | null = null;
  /** #2738: a classic launch's compaction links, worked out in prepareLaunch on their worker lane (off the loop). */
  private preparedClassicLinks: { key: string; links: KiroClassicLinks } | null = null;
  /** #2648: the saved model of the v2 conversation this instance has recorded, read in prepareLaunch (off the loop). */
  private preparedV2Model: { key: string; id: string; model: string | null } | null = null;
  private storePreparation = 0;
  private preparedCarry: { key: string; error: string | null } | null = null;
  private storeKey(config: CliBackendConfig): string {
    return JSON.stringify([config.instanceName, config.workingDirectory, kiroCanonicalDirectory(config.workingDirectory), config.kiroUi,
      resolveCredentialProfile(config.backendOptions), !!config.skipResume, getAgendHome(), kiroV2SessionsDir(), kiroCanonicalDirectory(kiroV2SessionsDir())]);
  }

  private readPreparedV2Store(config: CliBackendConfig): KiroStoreRead {
    if (this.preparedV2Store?.key !== this.storeKey(config)) {
      throw new KiroIdentityError("v2 session discovery was not prepared for this launch");
    }
    return this.preparedV2Store.store;
  }

  /** Not prepared for this launch: unproven, so the launch stays on the recorded conversation (never read here). */
  private readPreparedClassicLinks(config: CliBackendConfig): KiroClassicLinks {
    return this.preparedClassicLinks?.key === this.storeKey(config) ? this.preparedClassicLinks.links
      : KIRO_CLASSIC_LINKS_NOT_PREPARED;
  }

  /** Metadata only: identity claims/config writes remain synchronous, after
   * the daemon rechecks its launch admission following this await. */
  async prepareLaunch(config?: CliBackendConfig): Promise<void> {
    const preparation = ++this.storePreparation;
    this.preparedV2Store = null;
    this.preparedV2Model = null;
    this.preparedCarry = null;
    this.preparedClassicLinks = null;
    if (!config) return;
    this.assertLaunchSupported(config);
    if (!this.fixedCompatibility) this.compatibility = cachedKiroCliCompatibility(this.binaryPath).compatibility;
    const key = this.storeKey(config);
    const classic = planKiroLaunch(config.kiroUi ?? "legacy", this.compatibility);
    if (classic.kind === "launch" && classic.flags.includes("--agent-engine=v1") && this.compatibility.supportsInstanceAgent && !config.skipResume) {
      // #2738: whether the recorded conversation was compacted reads every transcript of the key — a GB on a
      // long-lived instance. Worked out here on the worker lane; writeConfig only looks the answer up.
      const links = await readKiroClassicLinks(config.workingDirectory, kiroV1DbPath(resolveCredentialProfile(config.backendOptions)));
      if (preparation === this.storePreparation && key === this.storeKey(config)) this.preparedClassicLinks = { key, links };
      return;
    }
    if (config.kiroUi !== "tui") return;
    const plan = planKiroLaunch("tui", this.compatibility);
    if (plan.kind !== "launch" || !plan.flags.includes("--agent-engine=v2") || !this.compatibility.supportsInstanceAgent) return;
    const opts = { instance: config.instanceName, engine: "v2" as const, workingDirectory: config.workingDirectory,
      credentialProfile: resolveCredentialProfile(config.backendOptions), skipResume: config.skipResume, agendHome: getAgendHome() };
    if (!config.skipResume && this.needsCarryPreparation()) {
      try {
        this.preparedCarry = { key, error: null };
        if (kiroCarryCandidate(opts)) {
          const reply = await sharedKiroV2StoreLane.read({ keys: [], sessionsDir: kiroV2SessionsDir(), carry: {
            ...opts, sessionsDir: kiroV2SessionsDir(), dbPath: kiroV1DbPath(opts.credentialProfile),
          } });
          if (preparation !== this.storePreparation || key !== this.storeKey(config)) return;
          this.preparedCarry = { key, error: reply.kind === "unreadable" ? reply.detail : null };
          if (reply.kind === "unreadable") return;
          if (reply.carry?.archivePath) this.addLaunchWarning(t("kiro.archive_done", reply.carry.archivePath));
          if (reply.carry?.repaired) this.addLaunchWarning(t("kiro.carry_pin_repaired"));
        }
      } catch (err) { this.preparedCarry = { key, error: (err as Error).message }; return; }
    }
    if (kiroIdentityNeedsStore(opts)) {
      const store = await listKiroV2Sessions(config.workingDirectory, kiroV2SessionsDir());
      if (preparation === this.storePreparation && key === this.storeKey(config)) this.preparedV2Store = { key, store };
    }
    // #2648: only for an instance with no model of its own, and only the conversation it has recorded (the resolver
    // in writeConfig may pick another — then nothing is foreseen, and a model error is handled after the launch).
    const recorded = !config.model && !config.skipResume ? kiroRecordedConversation(opts) : null;
    if (recorded) {
      const model = await readKiroV2SavedModel(kiroV2SessionsDir(), recorded);
      if (preparation === this.storePreparation && key === this.storeKey(config)) this.preparedV2Model = { key, id: recorded, model };
    }
  }

  private needsCarryPreparation(): boolean {
    const v = /(?:^|\s)(\d+)\.(\d+)\.(\d+)/.exec(this.compatibility.version ?? "");
    return !!v && (Number(v[1]) > 2 || (Number(v[1]) === 2 && Number(v[2]) >= 34));
  }

  private assertCarryPrepared(config: CliBackendConfig): void {
    if (config.kiroUi !== "tui" || config.skipResume || !this.needsCarryPreparation()) return;
    const opts = { agendHome: getAgendHome(), instance: config.instanceName, workingDirectory: config.workingDirectory,
      credentialProfile: resolveCredentialProfile(config.backendOptions) };
    let required: boolean;
    try { required = !!kiroCarryCandidate(opts); }
    catch (err) { throw new ResumeBlockedError(t("kiro.archive_failed", (err as Error).message), t("kiro.archive_remedy")); }
    if (this.preparedCarry?.key === this.storeKey(config) && this.preparedCarry.error) throw new ResumeBlockedError(t("kiro.archive_failed", this.preparedCarry.error), t("kiro.archive_remedy"));
    if (required && this.preparedCarry?.key !== this.storeKey(config)) throw new ResumeBlockedError(t("kiro.archive_failed", "carry preparation is missing"), t("kiro.archive_remedy"));
  }

  constructor(private instanceDir: string, compatibility?: KiroCliCompatibility) {
    this.binaryPath = resolveBinary("kiro-cli");
    this.fixedCompatibility = compatibility !== undefined;
    if (compatibility) {
      this.compatibility = compatibility;
    } else {
      const cached = cachedKiroCliCompatibility(this.binaryPath);
      this.compatibility = cached.compatibility;
      this.compatibilityCacheKey = cached.cacheKey;
      publishKiroCompatibility(this.binaryPath, this.compatibility);
    }
  }

  assertLaunchSupported(config: CliBackendConfig): void {
    if (!this.fixedCompatibility) {
      const current = cachedKiroCliCompatibility(this.binaryPath);
      this.compatibility = current.compatibility;
      this.compatibilityCacheKey = current.cacheKey;
    }
    if (kiro3Classic(config.kiroUi ?? "legacy", this.compatibility)) {
      this.replyGuardOptedIn = false;
      this.builtLaunch = null;
      publishKiroCompatibility(this.binaryPath, this.compatibility);
      throw new KiroCompatibilityError(t("kiro3.classic", (this.compatibility.version ?? "3.x").replace(/^kiro-cli\s+/, "")));
    }
  }

  requiresDeliveryEnterRetry(): boolean {
    // Kiro has no native Enter-submitted input queue, and its TUI can swallow
    // Enter while still processing a paste (post-restart redraw, or a large
    // paste on a slow host) while producing output that looks busy — so
    // observation alone cannot decide whether the message was submitted. A
    // second bare Enter is safe for Kiro on every delivery: verified live that
    // it is a no-op both at an empty prompt and during generation.
    return true;
  }

  dropsEnterWhileBusy(): boolean {
    // Verified live (kiro-cli 2.21.0, --legacy-ui): text pasted while a shell
    // tool ran surfaced in the prompt row after the turn, UNSUBMITTED, and the
    // next message's Enter submitted both as one. Enter during a turn is
    // discarded, not queued — so the daemon must not treat a quiet pane as an
    // open prompt (tool execution and backend retries are silent for seconds).
    //
    // Legacy UI with --trust-all-tools only: the gate needs a prompt row it can
    // recognise row-locally, and the daemon fails CLOSED without one. The
    // v3/new TUI paints a different screen; without trust-all the legacy row
    // would be a bare `N% >`, indistinguishable from tool output such as
    // `100% > done` — and never verified live. Both keep the silence gate until
    // their ready marker is verified.
    return this.activeUi === "legacy" && this.activeTrustAll;
  }

  /** #1405: the TUI front-end this instance was launched with, on a version listed in KIRO_STEER_VERIFIED. */
  supportsSteer(): boolean {
    if (this.activeUi === "legacy") return false;
    // compatibility.version is kiro-cli's own `--version` line ("kiro-cli 2.27.1").
    const version = parseSemver(this.compatibility.version)?.join(".");
    return version !== undefined && Object.hasOwn(KIRO_STEER_VERIFIED, version)
      && KIRO_STEER_VERIFIED[version].includes(this.activeUi);
  }

  /** #1405: the TUI composer's mode; never read on the legacy UI, whose prompt row has no such mode. */
  readSteerComposer(pane: string): SteerComposerMode | null {
    return this.activeUi === "legacy" ? null : readKiroSteerComposer(pane);
  }

  readSteerComposerText(pane: string): string | null {
    return this.activeUi === "legacy" ? null : readKiroComposerText(pane);
  }

  /** #2676: the line count a collapsed paste chip on the composer's row names (readKiroCollapsedPasteLines). */
  readSteerComposerPasteLines(text: string): number | null {
    return this.activeUi === "legacy" ? null : readKiroCollapsedPasteLines(text);
  }

  /**
   * Live evidence (kiro-cli 2.21.0, 2026-09-03): `--resume` prints nothing
   * until the conversation comes back from the backend ("Picking up where we
   * left off…") — >15s blank while runtime.us-east-1.kiro.dev timed out and
   * kiro retried every 10s — and the default 25s budget (15s to first output)
   * declared it dead, cleared the session, and started fresh. A fresh prompt
   * is local (~5s even with MCP), so it keeps the default budget.
   */
  getStartupBudgetMs(ctx: { resume: boolean }): number | undefined {
    return ctx.resume ? KIRO_RESUME_STARTUP_BUDGET_MS : undefined;
  }

  resumeBlockedPattern(): RegExp { return KIRO_AMBIGUOUS_RESUME_SCREEN; }

  retainedResumeBlock(): { reason: string; remedy: string } | null {
    const plan = this.activePlan;
    if (!plan || plan.engine !== "v2" || plan.mode !== "resume" || !plan.id || !this.activeInstance) return null;
    let carried = true;
    try { carried = kiroCarryCandidate({ agendHome: getAgendHome(), instance: this.activeInstance, workingDirectory: plan.cwd, credentialProfile: plan.credentialProfile })?.id === plan.id; }
    catch { /* lost ownership proof is also a hold, never authority to discard history */ }
    return carried ? { reason: t("kiro.carry_resume_failed"), remedy: t("kiro.archive_remedy") } : null;
  }


  retriesResumeOnStartupFailure(): boolean {
    // A resume miss is far more often "the backend was slow" than "the session
    // is broken"; one more attempt before abandoning the conversation is cheap.
    return true;
  }

  getBottomReadyPattern(): RegExp | null {
    if (!this.dropsEnterWhileBusy()) return null;
    // Legacy-UI prompt row, live captures: "51% !>", "1% !> How can I help?",
    // "2% !> Not sure where to start? …" (placeholder hint shares the row), and
    // the mode-glyph form "20% λ !>". While a tool runs the bottom row is the
    // tool banner ("Purpose: …"); while generating it is "⠇ Thinking…" — neither
    // matches, which is exactly the point.
    //
    // Anchored to the ROW START: the context percentage is the first thing on
    // the prompt row, then an optional mode glyph, then the marker. Unanchored
    // (`\d+%[^\n]*[!❯>]`) matched ordinary tool output such as
    // `Progress 50% > /tmp/output` or `download 100% -> done` and declared a busy
    // pane ready. Under --trust-all-tools (the only mode the gate runs in) the
    // ASCII marker is `!>` and its `!` is REQUIRED, so a bare `100% > done` at a
    // row start is not a prompt either; the glyph form `8% ❯` (see
    // getReadyPattern) needs no `!` because `❯` never occurs in tool output.
    //
    // kiro-cli 2.14+ may prefix the prompt row with a bracketed agent name, e.g.
    // "[global_zh_tw] 31% !>" (user-defined agent names can be any string). Allow
    // an optional bracketed prefix before the percentage — but ONLY a single
    // `[name]` at the start; anything else (like `Progress [x] 50%`) must not match.
    return /^\s*(?:\[[^\]]*\]\s*)?\d+%\s*(?:[^\s\d%!❯>]{1,2}\s+)?(?:!\s?[❯>]|❯)/;
  }

  /** S-352 F7: a refused or failed build must not leave the previous launch's plan for agentSwitch, transcriptLaunch,
   *  sessionProof or the carry check to read. */
  private clearLaunchState(): void {
    this.replyGuardOptedIn = false;
    this.builtLaunch = null;
    this.activePlan = null;
    this.activeSpec = null;
    this.activeInstance = null;
  }

  buildCommand(config: CliBackendConfig): string {
    // Fail closed before a launch, including refused/failed command builds.
    // V3 has a different engine and no verified completion signal yet (#1144).
    this.clearLaunchState();
    this.assertLaunchSupported(config);
    this.assertCarryPrepared(config);
    const ui = config.kiroUi ?? "legacy";
    // #2598 B3: never back onto an older engine than this instance has run on — that resumes the frozen copy and loses
    // everything done since. Before any probe: no kiro-cli flag or version changes the answer.
    const floor = kiroEngineFloor(getAgendHome(), config.instanceName);
    if (floor && KIRO_ENGINE_RANK[ui] < KIRO_ENGINE_RANK[floor === "v2" ? "tui" : "v3"]) {
      throw new UnsupportedCliError(t("kiro.engine_floor", config.instanceName, ui, floor === "v2" ? "tui" : "v3"));
    }
    // Every launch re-reads the binary generation: a crash-respawn reuses this
    // backend, and kiro-cli may have replaced itself in place since the last
    // launch (an auto-update to a release without this instance's engine).
    // Cheap — a stat and a map lookup unless the binary changed.
    if (!this.fixedCompatibility) {
      const current = cachedKiroCliCompatibility(this.binaryPath);
      this.compatibility = current.compatibility;
      this.compatibilityCacheKey = current.cacheKey;
    }
    // What this launch is judged by, for kiro_engine_status to read without probing.
    publishKiroCompatibility(this.binaryPath, this.compatibility);
    if (this.compatibility.source === "unknown") {
      // Neither --version nor chat --help answered: a missing or wedged binary,
      // or a loaded host timing out. Launching blind could start kiro on its
      // default engine; fail this attempt and let the startup retry re-probe.
      throw new Error(`kiro-cli at ${this.binaryPath} did not answer --version or chat --help, so AgEnD cannot pin its UI and engine; not launching (#1109)`);
    }
    const plan = planKiroLaunch(ui, this.compatibility);
    if (plan.kind === "refuse") throw new UnsupportedCliError(plan.reason);
    // #2598: a shell assignment, so it reaches kiro-cli-chat through `kiro-cli chat` and any credential-home prefix.
    let cmd = `${KIRO_NO_AUTO_UPDATE}=1 ${this.binaryPath} chat`;
    for (const flag of plan.flags) cmd += ` ${flag}`;
    this.noteVersionGate();
    const credentialProfile = resolveCredentialProfile(config.backendOptions);
    // #906: the plan writeConfig resolved for this attempt (a direct buildCommand, as in tests, resolves its own).
    const prepared = this.launchPlan && this.launchPlan.cwd === config.workingDirectory && this.launchPlan.skipResume === !!config.skipResume;
    const lp = prepared ? this.launchPlan! : this.planInstanceLaunch(config);
    if (!prepared && lp.reason) this.addLaunchWarning(lp.reason);
    if (!prepared) this.quietLaunchNotes.push(...lp.notes ?? []);
    this.launchPlan = null;
    this.activePlan = lp;
    this.activeSpec = lp.mode === "legacy" ? null : this.agentSpec(config);
    this.activeInstance = config.instanceName;
    recordKiroLaunch({
      instance: config.instanceName,
      workingDirectory: config.workingDirectory,
      credentialProfile,
      kiroVersion: this.compatibility.version ?? null,
      ui,
      // "--agent" marks a launch made after #906: such an instance is never adopted again (kiroLaunchedHereBefore).
      flags: lp.mode !== "legacy" ? [...plan.flags, "--agent"] : plan.flags,
    });
    // Record what is actually being launched for the delivery gate (see
    // dropsEnterWhileBusy): the legacy prompt row exists only under
    // --legacy-ui; a binary from before 1.27 paints its own classic screen.
    this.activeUi = plan.flags.includes("--legacy-ui") ? "legacy" : ui === "v3" ? "v3" : "tui";
    this.activeTrustAll = config.skipPermissions !== false;
    if (config.skipPermissions !== false) cmd += " --trust-all-tools";
    let resumeLaunch = false;
    if (lp.mode !== "legacy") {
      // Its own agent: on a fresh start it takes effect at once; on a resume kiro brings back the conversation's saved
      // agent instead (E6), and the daemon switches it on screen (agentSwitch).
      cmd += ` --agent ${shellQuote(lp.agent!)}`;
      if (lp.mode === "resume") { cmd += ` --resume-id ${shellQuote(lp.id!)}`; resumeLaunch = true; }
    } else if (ui === "v3") {
      // Legacy mode, V3: it resumes only the session it owns, by id (kiro-v3-identity.ts) — its `--resume` would take
      // the newest conversation in the directory from ANY engine and convert a classic one into a new V3 copy.
      const id = resolveKiroV3Resume(config.instanceName, config.workingDirectory, credentialProfile, { skipResume: config.skipResume });
      if (id) { cmd += ` --resume-id ${shellQuote(id)}`; resumeLaunch = true; }
    } else if (!config.skipResume && ui === "legacy") {
      // Legacy mode, classic: the boolean form — kiro resumes the directory's newest conversation. Not isolated
      // between instances sharing the directory (#1410); an instance launches like this only without the
      // per-instance plan (an old kiro-cli, or a conversation store AgEnD could not read on adoption).
      cmd += " --resume";
      resumeLaunch = true;
    } else if (!config.skipResume && ui === "tui") {
      // #2598 B3: never the boolean form under the TUI — it takes the directory's newest conversation from EITHER
      // engine, and on a classic one makes a TUI fork of it (the wrong conversation, possibly another instance's). A
      // TUI launch without its per-instance plan starts fresh instead, and says so.
      this.addLaunchWarning(t("kiro.tui_no_plan_fresh"));
    }
    const resumed = lp.mode === "resume" && lp.id && (lp.engine === "v1" || lp.engine === "v2") ? { engine: lp.engine, id: lp.id } : null;
    const fallbackModel = !config.model && resumed && config.instanceDir
      ? this.retiredModelFallback(config, resumed, credentialProfile) : null;
    this.launchModels = config.instanceDir
      ? { instanceDir: config.instanceDir, ownModel: config.model ?? null, launchModel: config.model ?? fallbackModel, conversation: resumed?.id ?? null }
      : null;
    if (config.model) {
      const model = validateModel(config.model);
      warnIfModelMismatch("kiro-cli", model);
      cmd += ` --model ${shellQuote(model)}`;
    } else if (fallbackModel) {
      cmd += ` --model ${shellQuote(validateModel(fallbackModel))}`;
    }
    if (config.effort) {
      const effort = validateEffort(config.effort);
      if (this.compatibility.supportsEffortFlag) {
        cmd += ` --effort ${effort}`;
      } else if (this.shouldWarnUnsupportedEffort()) {
        const detected = this.compatibility.version
          ? `detected ${this.compatibility.version}`
          : "unknown version";
        console.warn(`[agend] kiro-cli ${detected} does not support the --effort launch flag (requires >= ${KIRO_EFFORT_FLAG_MIN}); configured effort "${effort}" was not applied`);
      }
    }
    // kiro-cli-chat injects "In a few words, summarize our conversation so far." as the first
    // user turn on resume of a non-empty conversation. AgEnD does not consume that summary;
    // the agent then reply()s it to the channel. A positional INPUT replaces the default
    // without a model turn (kiro-resume-summary.ts). Proven only for classic/legacy UI
    // (boolean --resume and --resume-id). TUI and V3 launches are unchanged.
    if (resumeLaunch && ui === "legacy") cmd += ` ${shellQuote(KIRO_RESUME_SUMMARY_OVERRIDE)}`;
    // Deliberately NOT `--require-mcp-startup` (#1111). Kiro has no per-server
    // "required": the flag exits 3 when ANY enabled MCP server fails, and that
    // includes the user's own servers from ~/.kiro/settings/mcp.json. One
    // third-party server breaking on a kiro-cli update (outline, 2.27) took
    // down every kiro instance at once. Like claude and codex, a broken
    // third-party server now costs only its own tools; whether AgEnD's fleet
    // server connected is the daemon's check (fleet MCP startup watch), which
    // knows which server is which.
    const command = this.withCredentialProfile(config, cmd);
    this.replyGuardOptedIn = plan.ui === "legacy" || plan.ui === "tui";
    this.builtLaunch = { engine: lp.engine, mode: lp.mode, credentialProfile };
    return command;
  }

  /**
   * Point this instance at its own copy of the kiro credential store.
   *
   * Without `credential_profile` nothing is prepended and nothing is created,
   * so an instance that has not opted in launches byte-for-byte the command it
   * launched before this existed.
   */
  private withCredentialProfile(config: CliBackendConfig, cmd: string): string {
    const profile = resolveCredentialProfile(config.backendOptions);
    if (!profile) return cmd;
    const spec = credentialHomeSpec(this.binaryName)!;
    const home = credentialProfileHome(getAgendHome(), this.binaryName, profile);
    prepareCredentialProfileHome(spec, home);
    return `${spec.env}=${shellQuote(home)} ${cmd}`;
  }

  /**
   * P3 of #1109: tell the operator, once per binary generation, when the
   * kiro-cli in use is outside the range AgEnD has run. Never blocks a launch:
   * below KIRO_SUPPORTED_MIN it still works, and above KIRO_TESTED_MAX the
   * flags were already checked against the binary's own --help.
   */
  private noteVersionGate(): void {
    const parsed = parseSemver(this.compatibility.version);
    if (!parsed) return;
    const key = this.compatibilityCacheKey ?? `instance:${this.compatibility.version}`;
    if (warnedVersionGateCacheKeys.has(key)) return;
    let warning: string | null = null;
    if (!versionAtLeast(parsed, KIRO_SUPPORTED_MIN)) {
      warning = t("kiro.version_below_supported", parsed.join("."), KIRO_SUPPORTED_MIN);
    } else if (versionAtLeast(parsed, nextPatch(KIRO_TESTED_MAX))) {
      warning = t("kiro.version_untested", parsed.join("."), KIRO_TESTED_MAX);
    }
    if (!warning) return;
    warnedVersionGateCacheKeys.add(key);
    // Appended: the launch's isolation warnings (#906, recorded by writeConfig) must not be overwritten by this one.
    this.addLaunchWarning(warning);
  }

  /** Board 907c7899: classic and TUI V2 say on the pane how a /compact ended (verified 2.30.0); V3 is not read. */
  compactPaneUi(): "legacy" | "tui" | null {
    return this.activeUi === "v3" ? null : this.activeUi;
  }

  consumeLaunchWarning(): string | null {
    const warning = this.launchWarning;
    this.launchWarning = null;
    return warning;
  }

  private quietLaunchNotes: string[] = [];
  consumeQuietLaunchNotes(): string[] { const notes = this.quietLaunchNotes; this.quietLaunchNotes = []; return notes; }

  private shouldWarnUnsupportedEffort(): boolean {
    if (!this.compatibilityCacheKey) {
      if (this.warnedUnsupportedEffort) return false;
      this.warnedUnsupportedEffort = true;
      return true;
    }
    if (warnedUnsupportedEffortCacheKeys.has(this.compatibilityCacheKey)) return false;
    warnedUnsupportedEffortCacheKeys.add(this.compatibilityCacheKey);
    return true;
  }

  writeConfig(config: CliBackendConfig): void {
    this.assertLaunchSupported(config);
    this.assertCarryPrepared(config);
    // WORKAROUND: kiro-cli ignores the "env" block of an MCP server entry — the server subprocess inherits the fleet
    // manager's env, with a stale AGEND_SOCKET_PATH from whichever daemon wrote last. Each server therefore runs
    // through a wrapper script that exports this instance's env and execs the real server.
    for (const [name, entry] of Object.entries(config.mcpServers)) {
      const allEnv = { ...entry.env, AGEND_INSTANCE_NAME: config.instanceName };
      const wrapperPath = join(this.instanceDir, `mcp-wrapper-${name}.sh`);
      const envExports = Object.entries(allEnv)
        .map(([k, v]) => `export ${k}='${String(v).replace(/'/g, "'\\''")}'`)
        .join("\n");
      // 0o700 (owner-only rwx): wrapper inlines sensitive env (tokens, socket paths).
      // Other users on the host must not be able to read it. Set mode at creation
      // to avoid a world-readable window between writeFileSync and chmodSync.
      writeFileSync(
        wrapperPath,
        `#!/bin/bash\n${envExports}\n# Wait for IPC socket to be ready (up to 10s)\nfor i in $(seq 1 20); do [ -S "$AGEND_SOCKET_PATH" ] && break; sleep 0.5; done\nexec ${[entry.command, ...entry.args].map(shellQuote).join(" ")}\n`,
        { mode: 0o700 },
      );
      // Re-chmod in case the file already existed with looser permissions (writeFileSync's
      // mode only applies on create).
      chmodSync(wrapperPath, 0o700);
    }

    // #906: which conversation this attempt resumes, and as which agent — resolved once, here.
    const plan = this.planInstanceLaunch(config);
    this.preparedV2Store = null;
    this.launchPlan = plan;
    if (plan.reason) this.addLaunchWarning(plan.reason);
    this.quietLaunchNotes.push(...plan.notes ?? []);
    const spec = this.agentSpec(config);
    const root = dirname(this.instanceDir);
    this.connectorsOnlyMode = plan.mode === "legacy" ? "legacy"
      : plan.mode === "resume" && (!plan.agentConfirmed || !kiroResumeAgentSwitch.enabled) ? "shared" : "agent";
    if (plan.mode === "legacy") {
      // Not isolated (an old kiro-cli, or adoption with an unreadable store): the shared files as before, each
      // written only where it is free, and removed only by provenance.
      this.noteShared("mcp.json", writeSharedKiroMcpEntries(spec));
      if (config.instructions) this.noteShared("steering", writeTaggedKiroSteering(spec, config.instructions));
      this.noteShared("mcp.json", removeSharedKiroMcpEntries(spec, root, false));
      return;
    }
    // Throws when a file that is not this instance's agent is in the way: never overwritten, launch refused.
    writeKiroAgent(spec, config.instructions);
    if (plan.mode === "resume" && (!plan.agentConfirmed || !kiroResumeAgentSwitch.enabled)) {
      // The resumed conversation comes back as its saved agent (`--agent` is ignored on resume), so until the switch
      // is confirmed on screen it gets its AgEnD server and instructions from the shared files (design §3). With the
      // switch suspended, always — an earlier recorded switch included.
      this.noteShared("mcp.json", writeSharedKiroMcpEntries(spec));
      if (config.instructions) this.noteShared("steering", writeTaggedKiroSteering(spec, config.instructions));
      this.noteShared("mcp.json", removeSharedKiroMcpEntries(spec, root, false));
      return;
    }
    // Running as its own agent: nothing of this instance belongs in the shared files any more.
    this.noteShared("mcp.json", removeSharedKiroMcpEntries(spec, root, true));
    this.noteShared("steering", removeTaggedKiroSteering(spec));
  }

  /** This instance's agent, by its fleet and its own wrapper scripts. */
  private agentSpec(config: CliBackendConfig): KiroAgentSpec {
    return {
      workingDirectory: config.workingDirectory,
      instance: config.instanceName,
      fleet: kiroFleetTag(getAgendHome()),
      instanceDir: this.instanceDir,
      serverNames: Object.keys(config.mcpServers),
      // S-341 "Only AgEnD connectors": the agent file leaves out the global and workspace mcp.json servers.
      ...(config.onlyAgendConnectors ? { includeMcpJson: false } : {}),
    };
  }

  /** S-341: how this launch runs: as its own agent file, or through the shared mcp.json (legacy, or a resume not yet switched). */
  private connectorsOnlyMode: "agent" | "legacy" | "shared" = "agent";
  /**
   * S-341 "Only AgEnD connectors": only an instance running as its own agent can leave the mcp.json servers out (its
   * agent file says `includeMcpJson: false`). kiro-cli cannot list one agent's servers, so the check reads back the
   * agent file this launch wrote. A legacy launch, or a resume still coming back as its saved agent, uses the shared
   * mcp.json: there the switch does not apply, and the reason says so.
   */
  async checkOnlyAgendConnectors(config: CliBackendConfig, cwd: string): Promise<ConnectorsOnlyStatus> {
    if (this.connectorsOnlyMode !== "agent") {
      return connectorsOnlyStatus("kiro-cli", "not-applied", { code: this.connectorsOnlyMode === "legacy" ? "kiro_shared" : "kiro_resume", detail: this.connectorsOnlyMode === "legacy"
        ? "this kiro-cli launch uses the shared MCP file, so its own servers load too."
        : "this resumed conversation keeps its saved Kiro agent, which uses the shared MCP file. It applies when the conversation runs as this agent." });
    }
    const spec = this.agentSpec(config), agent = readKiroAgentServers(spec), ours = new Set(Object.keys(expectedKiroServers(spec)));
    if (!agent || agent.includeMcpJson !== false) return connectorsOnlyStatus("kiro-cli", "not-verified", { detail: "AgEnD could not read back this agent's Kiro agent file at this launch." });
    const still = agent.servers.filter(name => !ours.has(name));
    return still.length
      ? connectorsOnlyStatus("kiro-cli", "partly", { stillLoads: still, detail: "listed in this agent's Kiro agent file" })
      : connectorsOnlyStatus("kiro-cli", "active", { leftOut: kiroOwnMcpServerNames(cwd) });
  }

  /** A shared file AgEnD could not bring to the state isolation needs: said, never reported as isolated. */
  private noteShared(file: "mcp.json" | "steering", outcome: string): void {
    if (outcome === "conflict") this.addLaunchWarning(t("kiro.shared_conflict", file));
    else if (outcome === "unreadable" || outcome === "failed") this.addLaunchWarning(t("kiro.shared_unreadable", file));
    else if (outcome === "untagged-legacy" && !warnedUntaggedSteering.has(this.instanceDir)) {
      warnedUntaggedSteering.add(this.instanceDir);
      this.addLaunchWarning(t("kiro.untagged_steering"));
    }
  }

  /**
   * #2648 steps 1 and 3: the model a resumed conversation is launched on instead of its saved one, or null to launch as
   * before. Only for an instance with no model of its own. The conversation's current saved model decides, every
   * launch: one kiro's cached list no longer has is switched to kiro's default; one it has — or, without a list, one
   * other than the model that failed (a later /model choice, or the default kiro saved after a switch) — is launched
   * as saved, even after an earlier switch (#2649 review). Only when the saved model cannot be read does a recorded
   * switch (step 2's restart) still apply. Announced once per conversation; the record also keeps that dedupe.
   */
  private retiredModelFallback(config: CliBackendConfig, resumed: { engine: "v1" | "v2"; id: string }, credentialProfile: string | null): string | null {
    const records = readKiroModelRecords(config.instanceDir);
    let entry: KiroModelSwitch | undefined = records.switched[resumed.id];
    const known = readKiroKnownModels(getAgendHome());
    const prepared = this.preparedV2Model;
    const saved = resumed.engine === "v1"
      ? readKiroV1SavedModel({ id: resumed.id, workingDirectory: config.workingDirectory, dbPath: kiroV1DbPath(credentialProfile) })
      : prepared && prepared.key === this.storeKey(config) && prepared.id === resumed.id ? prepared.model : null;
    if (saved) {
      // Step 2's restart recorded no model: the one saved now is the one that failed — unless it is the default the
      // switch put there (kiro saves the model a launch ran on).
      if (entry && entry.from === null && saved !== entry.to) entry.from = saved;
      const supported = known ? known.models.has(saved) : !!entry && (saved === entry.to || (entry.from !== null && saved !== entry.from));
      if (supported || (!known && !entry)) {
        if (entry && entry.from !== saved) this.saveModelRecords(config.instanceDir, records);
        return null;
      }
      if (!entry || entry.from !== saved) entry = records.switched[resumed.id] = { from: saved, to: known?.defaultModel ?? entry?.to ?? KIRO_FALLBACK_MODEL, announced: entry?.announced ?? false };
    } else if (!entry) {
      return null;
    }
    if (!entry.announced) {
      this.addLaunchWarning(t("kiro.retired_model_switched", config.instanceName, entry.from ?? t("kiro.retired_model_unknown"), entry.to));
      entry.announced = true;
    }
    this.saveModelRecords(config.instanceDir, records);
    return entry.to;
  }

  private saveModelRecords(instanceDir: string, records: KiroModelRecords): void {
    try { writeKiroModelRecords(instanceDir, records); } catch { /* the next launch decides again; at worst it says so again */ }
  }

  /** #2648 steps 2 and 4: what a model error on this launch should do (records it); null before any launch. */
  onModelError(): KiroModelErrorVerdict | null {
    const m = this.launchModels;
    if (!m) return null;
    return decideKiroModelError(m.instanceDir, m, readKiroKnownModels(getAgendHome())?.defaultModel ?? KIRO_FALLBACK_MODEL);
  }

  private addLaunchWarning(message: string): void {
    this.launchWarning = this.launchWarning ? `${this.launchWarning}\n${message}` : message;
  }

  /**
   * The launch plan of one attempt (#906, design §2/§5): the engine the plan pins, and — when this kiro-cli has
   * `--agent` and `--resume-id` — the conversation this instance owns and whether it already runs as its agent.
   * Anything else is legacy mode: today's command, not isolated.
   */
  private planInstanceLaunch(config: CliBackendConfig): KiroInstanceLaunch {
    const ui = config.kiroUi ?? "legacy";
    if (!this.fixedCompatibility) {
      const current = cachedKiroCliCompatibility(this.binaryPath);
      this.compatibility = current.compatibility;
      this.compatibilityCacheKey = current.cacheKey;
    }
    const plan = planKiroLaunch(ui, this.compatibility);
    const flags = plan.kind === "launch" ? plan.flags : [];
    const engine: KiroInstanceLaunch["engine"] = flags.includes("--agent-engine=v1") ? "v1"
      : flags.includes("--agent-engine=v2") ? "v2" : ui === "v3" ? "v3" : null;
    const credentialProfile = resolveCredentialProfile(config.backendOptions);
    const base = { cwd: config.workingDirectory, skipResume: !!config.skipResume, engine, credentialProfile };
    const legacy = (reason: string | null): KiroInstanceLaunch => ({ ...base, mode: "legacy", reason, agent: null, agentConfirmed: false });
    if (plan.kind !== "launch" || this.compatibility.source === "unknown") return legacy(null); // buildCommand refuses
    if (!this.compatibility.supportsInstanceAgent || !engine) {
      const key = this.compatibilityCacheKey ?? this.binaryPath;
      if (warnedNoInstanceAgentKeys.has(key)) return legacy(null);
      warnedNoInstanceAgentKeys.add(key);
      return legacy(t("kiro.no_instance_agent", this.compatibility.version ?? "?", KIRO_INSTANCE_AGENT_MIN));
    }
    const agent = kiroAgentName(config.instanceName, kiroFleetTag(getAgendHome()));
    const agendHome = getAgendHome();
    let decision: KiroIdentityDecision;
    if (engine === "v3") {
      // V3 keeps its own identity (kiro-v3-identity.ts); only whether it runs as the agent is recorded here.
      const id = resolveKiroV3Resume(config.instanceName, config.workingDirectory, credentialProfile, { skipResume: config.skipResume });
      decision = id
        ? { mode: "resume", id, agentConfirmed: kiroAgentConfirmed(agendHome, config.instanceName, "v3", config.workingDirectory, credentialProfile, id) }
        : { mode: "fresh" };
    } else {
      decision = resolveKiroIdentity({
        instance: config.instanceName,
        engine,
        workingDirectory: config.workingDirectory,
        credentialProfile,
        skipResume: config.skipResume,
        agendHome,
        readStore: () => engine === "v1"
          ? listKiroV1Sessions(config.workingDirectory, kiroV1DbPath(credentialProfile), this.readPreparedClassicLinks(config))
          : this.readPreparedV2Store(config),
        launchedBefore: () => kiroLaunchedHereBefore(config.instanceName, config.workingDirectory, credentialProfile, engine),
        upgradeAdoption: () => {
          if (!kiroHasNoLaunchRecord(config.instanceName)) return null;
          try {
            const peers = config.peerWorkingDirectories?.();
            if (!peers || !peers.every(p => typeof p === "string" && p.length > 0)) return "unknown-peers";
            const cwd = kiroCanonicalDirectory(config.workingDirectory);
            return peers.some(p => kiroCanonicalDirectory(p) === cwd) ? "shared-directory" : "eligible";
          } catch { return "unknown-peers"; }
        },
      });
    }
    if (decision.mode === "legacy") return legacy(t("kiro.identity_legacy", decision.reason));
    if (decision.mode === "resume") {
      return { ...base, mode: "resume", id: decision.id, agent, agentConfirmed: decision.agentConfirmed, reason: null, notes: kiroCompactionNotes(decision) };
    }
    const reasons = [decision.notice ? t(`kiro.upgrade_${decision.notice.replaceAll("-", "_")}`) : null,
      decision.lost ? t("kiro.claim_lost", decision.lost.id, t(`kiro.claim_lost_${decision.lost.claim.replaceAll("-", "_")}`)) : null,
      decision.unrecorded ? t("kiro.identity_unreadable", decision.unrecorded) : null];
    return { ...base, mode: "fresh", agent, agentConfirmed: true, reason: reasons.filter(r => r !== null).join("\n") || null };
  }

  /**
   * After a resume as the instance's agent (#906 §3): what the daemon needs to read the active agent off the live
   * layout and, when it is not ours, switch to it with `/agent swap` and confirm. Null when there is nothing to do.
   */
  agentSwitch(): BackendAgentSwitch | null {
    const plan = this.activePlan;
    if (!kiroResumeAgentSwitch.enabled) return null;
    if (!plan || plan.mode !== "resume" || !plan.agent || !plan.id || !plan.engine) return null;
    const { agent, id, engine, cwd, credentialProfile } = plan;
    const ui = this.activeUi;
    return {
      agent,
      alreadyConfirmed: plan.agentConfirmed,
      readActive: (pane: string) => readActiveKiroAgent(pane, ui),
      command: `/agent swap ${agent}`,
      confirm: () => {
        const warnings: BackendLaunchWarning[] = [];
        if (!this.activeInstance || !confirmKiroAgentSwitch(getAgendHome(), this.activeInstance, engine, cwd, credentialProfile, id)) {
          // #1794: quiet. The conversation already runs as its own agent; only AgEnD's record is missing, so the shared
          // entries stay (as after a timeout) and the next launch confirms again. Nothing for the user to do.
          warnings.push({ message: t("kiro.switch_unrecorded"), quiet: true });
          return warnings;
        }
        plan.agentConfirmed = true;
        const spec = this.activeSpec;
        if (spec) {
          const mcp = removeSharedKiroMcpEntries(spec, dirname(this.instanceDir), true);
          // Posted: the user's own shared file could not be read or rewritten, so this instance's entries stay in a file
          // every kiro session in the directory loads — until the user fixes it (#1794).
          if (mcp === "unreadable" || mcp === "failed") warnings.push({ message: t("kiro.shared_unreadable", "mcp.json") });
          const steering = removeTaggedKiroSteering(spec);
          if (steering === "failed" || steering === "unreadable") warnings.push({ message: t("kiro.shared_unreadable", "steering") });
        }
        return warnings;
      },
    };
  }

  private activeSpec: KiroAgentSpec | null = null;
  private activeInstance: string | null = null;

  signInScreenActive(pane: string): boolean {
    return KIRO_EXPIRED_LOGIN_SCREEN.test(pane) || KIRO_LOGIN_REQUIRED_SCREEN.test(pane);
  }

  getReadyPattern(): RegExp {
    // Startup: trust/banner text. Daily prompt: "22% !>" / "8% ❯";
    // Kiro may insert mode glyphs between them, e.g. "20% λ !>".
    // TUI statusline: the context indicator shown while waiting for input,
    // e.g. "◑ 27%". The glyph steps through PIE_GLYPHS as the window fills,
    // so all of them have to match — not just the low-usage "◔".
    return new RegExp(
      `All tools are now trusted|Trust All Tools active|Credits:.*Time:`
      + `|ask a question or describe a task|\\d+%.*[!❯>]|${PIE_CLASS}\\s*\\d+%`,
      "m",
    );
  }

  getBusyPattern(): RegExp {
    // Live legacy-UI capture (2026-08-13): Kiro leaves its ordinary ready
    // statusline ("64% λ !>") on screen while the model is generating, and
    // paints a separate braille-spinner line such as "⠹ Thinking...".  The
    // ready marker therefore cannot distinguish idle from thinking by itself.
    //
    // Kiro does not always erase the spinner row after a turn. A multiline
    // search across the whole pane therefore treated a historical spinner as
    // live forever, even when a newer `72% λ !>` prompt was visible below it.
    // The live spinner is the last non-blank row in every captured working
    // frame; require that position so completed-turn history cannot veto ready.
    // Use horizontal whitespace explicitly — `\s` would cross row boundaries.
    // TUI/v2 also leaves its context-ready indicator visible while working.
    // Live 2.27.1 capture: the bottom composer becomes "› Kiro is working ·
    // 1s · Type to steer · Ctrl+S to queue". Only that live bottom row vetoes
    // idle; historical copies above a fresh prompt must not pin it busy.
    return /(?:^|\n)[ \t]*[\u2800-\u28ff][ \t]+(?:Thinking|Working)(?:\.{3}|…)[ \t]*(?:\n[ \t]*)*$|(?:^|\n)[ \t]*›[ \t]+Kiro is working[ \t]+·[^\n]*(?:\n[ \t]*)*$/i;
  }

  /**
   * The tool kiro is running right now, for the live progress line.
   *
   * kiro announces every tool call in the pane and reports its completion
   * separately. Captured from a live pane:
   *
   *   I will run the following command: … (using tool: shell)
   *   Purpose: Merge #419
   *    - Completed in 67.914s
   *
   * So "running" is not a marker but a *relationship*: the last announcement with
   * no completion line after it. Comparing positions is what makes this usable —
   * matching `(using tool: …)` alone would leave the last tool of the turn pinned
   * to the progress line forever.
   *
   * `Purpose:` is included when kiro emitted one, because "shell: Merge #419" says
   * far more than "shell". It is agent-written text; the caller flattens and caps
   * it.
   */
  getPaneActivity(pane: string): string | null {
    const announcements = [...pane.matchAll(/\(using tool: ([^)\n]+)\)/g)];
    const last = announcements.at(-1);
    if (last?.index === undefined) return null; // index 0 is a valid position

    const after = pane.slice(last.index);
    // #1734: match completion on its own line (normal case) OR at end of a line after output
    // with no trailing newline. Anchor to the duration format and end-of-line so that tool
    // output merely containing "- Completed in" mid-line does not trigger a false idle.
    if (/(?:^|[ \t])- Completed in \d+(?:\.\d+)?s[ \t]*$/m.test(after)) return null;

    const purpose = after.match(/^\s*Purpose:\s*(.+)$/m);
    return purpose ? `${last[1]}: ${purpose[1].trim()}` : last[1];
  }

  getErrorPatterns(): ErrorPattern[] {
    return [
      // 3.5.0 added a startup warning, "warning: chat.defaultModel <id>: is not available, so the session keeps its
      // default model": kiro carries on with its default, so it is no model error (a match would restart a resumed
      // agent onto the fallback model, decideKiroModelError). Excluded per line, by its "chat.defaultModel" prefix too:
      // the error monitor reads the pane unjoined, and below ~105 columns "keeps its default model" wraps to the next
      // row while the first still reads "model … not available" (Fable, #4242 F1). Everything else matches as before.
      { pattern: /^(?!.*(?:keeps its default model|chat\.defaultModel)).*model.*not available|Please use '\/model'/im, type: "model_error", action: "notify", message: "Model unavailable — use /model to switch" },
      { pattern: /Response timed out/i, type: "timeout", action: "notify", message: "Kiro response timed out (generation too long) — please try again", skipCooldown: true, skipRecoveryWait: true },
      // Session/login expiry. kiro had NO auth pattern, so an expired login was
      // silent: it kept accepting work and failing every turn. Strings taken from
      // the kiro-cli binary itself ("You are not logged in, please log in with",
      // AWS SSO "ExpiredTokenException", "no device registration found for token")
      // rather than guessed. Deliberately specific — bare "Unauthorized"/"Not
      // logged in" would false-positive on an agent merely discussing auth code.
      {
        // Ordering is load-bearing: the monitor takes the FIRST matching pattern,
        // and kiro prints `Kiro is having trouble responding right now:` as the
        // header for *every* failure kind — so the generic entry (now last) used
        // to swallow auth failures and label them "Rate limit". Worse than the
        // wrong label: classified as rate_limit it only notified, so the
        // auth auto-pause never fired and the instance kept feeding messages to a
        // CLI that could not answer (issue #440).
        //
        // `No token` / `dispatch failure` are what an expired-or-missing login
        // actually prints at runtime; the other three come from the kiro-cli
        // binary. Classic 2.x (`kiro-cli-chat`) also prints two mid-session
        // expiry lines that were missing here, so the pane looked like an
        // ordinary error instead of login-required (#3093):
        // `Authentication expired - please log in again` and
        // `Your login session has expired. Please log in again using:`
        // (NUL-terminated runs in the 2.x chat binary at offsets 92920605 /
        // 92921521). A prefix, or another sentence that only contains
        // "expired", is not either line.
        // The No-token alternative is anchored to kiro's numbered error
        // list (`   2: dispatch failure (other): No token`) rather than matched as
        // a bare keyword, because this fleet maintains AgEnD and an agent quoting
        // this very error must not pause itself.
        // The last alternative is the sign-in screen kiro-cli drops to BY
        // ITSELF when the stored token expires (kiro-cli 2.14.2). It prints no
        // error at all — the prompt is simply replaced — so none of the strings
        // above appear, nothing matches, and the pane then sits unchanged until
        // the hang detector reports "no screen change for 10 minutes, no ready
        // prompt": a whole fleet of kiro instances showing "working / possibly
        // stuck" with deliveries failing, when the real answer was "log in
        // again" (reported by an external user on AgEnD beta.13).
        //
        // It lives in THIS entry rather than a new one on purpose: same cause,
        // same remedy, same action, so one message covers both and the
        // first-match ordering above stays intact.
        //
        // Both of its lines are required together (the binary contains
        // ", let's get you signed in!" — the product name is runtime-filled),
        // so a transcript quoting one of them is not a sign-in screen. Any
        // match here is still only a TRIGGER: the lifecycle confirms every
        // auth_error with the token-free `kiro-cli whoami` probe before pausing
        // anything, and drops it when the credentials turn out to be fine.
        pattern: new RegExp(
          "You are not logged in|ExpiredTokenException|no device registration found for token"
          + "|Access denied:.*bearer token.*invalid"
          + "|Authentication expired - please log in again"
          + "|Your login session has expired\\. Please log in again using:"
          + "|^\\s*\\d+:\\s*(?:dispatch failure[^\\n]*?)?No token\\s*$"
          + `|${KIRO_EXPIRED_LOGIN_SCREEN.source}`,
          "im",
        ),
        type: "auth_error",
        action: "pause",
        message: "Kiro account is not connected or its login expired — connect it in Settings → AI accounts & keys → Accounts, or send /login in chat",
      },
      // Backend unreachable. Live 2026-09-03: runtime.us-east-1.kiro.dev stopped
      // answering for hours; every kiro instance printed
      //   `1: dispatch failure (timeout): request timed out: error sending
      //    request for url (https://runtime.us-east-1.kiro.dev/)`
      // and retried every 10s. Distinct from the auth line above
      // (`dispatch failure (other): No token`, matched first). fleetWide: this is
      // one outage, not N incidents — the lifecycle notifies once and the daemon
      // stops burning `--resume` attempts (and sessions) while it lasts.
      // skipRecoveryWait: kiro is back at its prompt between retries.
      //
      // Matched on kiro's numbered error structure (`   1: dispatch failure
      // (timeout)` at a row start — the live line wraps after it, which is why
      // the URL alternative is unanchored) rather than on the bare phrase: an
      // agent quoting "dispatch failure (timeout)" in conversation must not mark
      // the whole backend down and change every instance's startup semantics.
      // The URL alternative requires the complete sentence plus a kiro.dev host.
      {
        pattern: /^\s*\d+:\s*dispatch failure \(timeout\)|request timed out: error sending request for url \((https?:\/\/[^)\s]*kiro\.dev[^)\s]*)\)/im,
        type: "network",
        action: "notify",
        message: "Kiro backend unreachable — requests to the kiro.dev runtime are timing out",
        formatMessage: match => {
          const host = match[1]?.match(/^https?:\/\/([^/]+)/)?.[1];
          return host
            ? `Kiro backend unreachable — requests to ${host} are timing out`
            : "Kiro backend unreachable — requests to the kiro.dev runtime are timing out";
        },
        skipRecoveryWait: true,
        fleetWide: true,
      },
      // #384: the AgEnD MCP server died, or something wrote non-JSON-RPC to its
      // stdout and kiro dropped the connection. kiro keeps running and keeps
      // answering, so nothing looks broken — but every fleet tool is gone, which
      // for an AgEnD instance means it can no longer reply, report, or delegate.
      // It cannot reconnect in-session; only a restart re-establishes the
      // transport, which is why this is the one kiro error with action "restart".
      //
      // Both alternatives are matched on their full structure rather than on a
      // keyword. An agent discussing this very failure — plausible in a fleet that
      // maintains AgEnD — must not restart itself, so "MCP" or "transport closed"
      // alone would be far too eager. The quoted server name and the complete
      // stdout sentence are things kiro prints, not things people paraphrase.
      //
      // No skipCooldown: if MCP is broken in a way a restart cannot fix, the
      // default 5-minute per-pattern cooldown is what keeps this from becoming a
      // restart loop.
      {
        pattern: /Transport to MCP server '[^']+' is closed|non-JSON-RPC output to stdout which caused the connection to close/,
        type: "crash",
        action: "restart",
        message: "MCP transport closed — fleet tools were unavailable, restarting to reconnect",
        // No formatMessage. The obvious thing to extract is the quoted server
        // name, but it is always `agend-<instance-name>` and the notification is
        // already addressed to that instance — it would restate the one thing the
        // reader already knows. It would also only work half the time:
        // resolveErrorMessage formats the LAST match in the pane, and kiro prints
        // the stdout sentence after the transport line, so the name is usually not
        // in the match that gets formatted.
      },
      // #1636: throttling as the chat prints it. kiro's chat path (upstream Amazon Q Developer CLI,
      // crates/chat-cli/src/cli/chat/mod.rs, Throttling branch) prints
      //    ⚠️  Kiro rate limit reached:
      //       Request quota exceeded. Please wait a moment and try again.
      // with `display_err_message = false` — no `having trouble responding` header and no exception name — so
      // nothing below ever matched it. Both lines are required, the first at a line start (after the TUI's `●`
      // bullet or the warning sign, if any): an agent quoting the message in a sentence (this fleet discusses
      // AgEnD's own errors) does not match. Both lines are matched as a narrow pane may wrap them (wrapTolerant;
      // Prism, #1637 R2).
      {
        pattern: KIRO_RATE_LIMIT_SCREEN,
        type: "rate_limit",
        action: "notify",
        message: "Kiro rate limit reached — the service asked to wait; retry shortly",
      },
      // #1636: the monthly cap (MonthlyLimitReached branch: it prints this and returns, again with no header). The
      // phrase is its whole line — the free tier's form, followed by a paragraph that ends with the reset date — or
      // is followed on the same line by ` - The limits reset on MM/01.` (a subscriber's form). Not a later line: the
      // free tier's reset date sits five lines below and more once the pane wraps, and the error monitor reads the
      // pane without joining wrapped rows, so a narrow pane (window-size latest) can split that sentence anywhere
      // (Prism, #1637 R1); the phrase and the same-line reset are matched as a narrow pane may wrap them
      // (wrapTolerant, R2). A mention inside a sentence, a list item or quotes does not match. kiro has only a
      // monthly cap today; every period is accepted so a new one is not silently missed.
      {
        pattern: KIRO_REQUEST_LIMIT_SCREEN,
        type: "rate_limit",
        action: "notify",
        message: "Kiro request limit reached — it resets on the date kiro shows",
        notice: () => quotaLine("Kiro", "requests"),
      },
      // Real throttling, matched on the exceptions kiro actually raises (all four
      // are present in the binary) rather than on the shared header.
      {
        pattern: /ThrottlingException|TooManyRequestsException|RequestThrottledException|SlowDownException/,
        type: "rate_limit",
        action: "notify",
        message: "Kiro is being throttled by the service — retry shortly",
      },
      // LAST on purpose: this header wraps every failure kind, so it must only
      // catch what nothing above explained. Message no longer claims a rate limit
      // — that assertion is what sent operators looking at quota for an auth bug.
      // (Dedup is keyed by `type:pattern.source`, so this keeps its own baseline
      // independent of the throttling entry above.)
      {
        pattern: /having trouble responding/i,
        type: "rate_limit",
        action: "notify",
        message: "Kiro reported a failure — see the instance pane for the cause",
      },
    ];
  }

  getStartupDialogs(): StartupDialog[] {
    return [
      kiro3ChoiceDialog(),
      ...KIRO_ENGINE_PROMPT_DIALOGS,
      ...kiroTrustPromptDialogs(this.activeTrustAll),
      ...kiroWorkspaceTrustDialogs(this.activeTrustAll),
    ];
  }

  getRuntimeDialogs(): RuntimeDialog[] {
    return [
      // The engine prompts can paint after the startup scan has moved on.
      kiro3ChoiceDialog(),
      ...KIRO_ENGINE_PROMPT_DIALOGS,
      {
        // A service/model outage can drop Kiro into the interactive /model
        // picker. Its choices range across credit multipliers and capability
        // tiers, so this must be a human decision, never an automatic Enter or
        // Escape. The ordinary /model menu alone is intentionally not matched.
        pattern: KIRO_MODEL_PICKER_HEADER,
        keys: [],
        description: "Kiro model unavailable — choose a replacement model in the instance pane",
        blocksDelivery: true,
        holdOnly: true,
        inputBlocked: true,
        isActive: kiroUnavailableModelPickerActive,
      },
      {
        // Any active /model picker owns stdin, even if a future Kiro release
        // changes the exact warning, credit wording or row layout. Keep this
        // after the verified-outage case: it never labels /model as an outage.
        pattern: KIRO_MODEL_PICKER_HEADER,
        keys: [],
        description: "Kiro model picker — manual selection required",
        blocksDelivery: true,
        holdOnly: true,
        inputBlocked: true,
        isActive: kiroModelPickerAtTail,
      },
      {
        // #2587: an MCP server's input request (kiro-cli 2.34.0 V3) owns stdin until the person answers or cancels it.
        pattern: KIRO_MCP_INPUT_HEADER,
        keys: [],
        description: "Kiro MCP server is asking for input — answer it in the instance pane",
        blocksDelivery: true,
        holdOnly: true,
        inputBlocked: true,
        isActive: kiroMcpInputRequestActive,
        requestIdentity: pane => readKiroMcpInputCard(pane)?.identity ?? null,
        remoteCard: readKiroMcpInputCard,
      },
      {
        // #2592: the agent's question to the user owns stdin until the person answers or cancels it.
        pattern: KIRO_QUESTION_HEADER,
        keys: [],
        description: "Kiro agent is asking a question — answer it in the instance pane",
        blocksDelivery: true,
        holdOnly: true,
        inputBlocked: true,
        isActive: kiroQuestionCardActive,
        requestIdentity: pane => readKiroQuestionCard(pane)?.identity ?? null,
        remoteCard: readKiroQuestionCard,
        tallWindow: "keep",
      },
      {
        // M-5671: the same question, taller than the window. The daemon makes the window taller, and the entry above reads it.
        pattern: KIRO_QUESTION_FOOTER,
        keys: [],
        description: "Kiro agent is asking a question too long for its window — answer it in the agent's terminal",
        blocksDelivery: true,
        holdOnly: true,
        inputBlocked: true,
        isActive: kiroQuestionCutActive,
        tallWindow: "grow",
      },
      ...kiroTrustPromptDialogs(this.activeTrustAll),
      ...kiroWorkspaceTrustDialogs(this.activeTrustAll),
      {
        // #2682: an editor, a pager, a `!` command or a focused /kvim owns the pane: a paste and an Enter would go into
        // it. Last, so every dialog above keeps its own words; held for the person, never keyed.
        pattern: KIRO_TAKEOVER_KEY,
        keys: [],
        description: "Kiro's terminal is in use by another program (an editor, a pager or a ! command) — finish or close it in the instance pane",
        blocksDelivery: true,
        holdOnly: true,
        inputBlocked: true,
        isActive: pane => kiroTakeoverActive(pane, this.activeUi),
      },
    ];
  }

  /**
   * #2682: kiro's own input row, read positively, before an idle delivery. TUI and V3: the composer reads "idle", or
   * "text" (a draft, as before); busy, another mode (a goal, the tray being edited) or no composer at all — an unknown
   * full-screen program, a blank frame — is not a screen to type into. Legacy: its prompt row is the bottom row (`4% !>`,
   * or `4% >` without trust-all, live 2.34.0), not running a `!` command. Anything else: the delivery waits.
   */
  /** #2682: the busy composer's input reaches kiro's own turn (kiroBusyTurnTakesInput), not a `!` command's PTY. */
  busyTurnTakesInput(pane: string): boolean {
    return this.activeUi !== "legacy" && kiroBusyTurnTakesInput(pane);
  }

  idleComposerReady(pane: string): boolean {
    if (this.activeUi === "legacy") {
      const prompt = kiroLegacyPromptAtBottom(pane.split("\n").map(row => row.replace(/\s+$/, "")));
      return prompt !== null && !prompt.startsWith("!");
    }
    const mode = readKiroSteerComposer(pane);
    return mode === "idle" || mode === "text";
  }

  getContextUsage(): number | null {
    return null;
  }

  logLaunch(): KiroLogLaunch | null { return this.builtLaunch ? { ...this.builtLaunch } : null; }

  /**
   * #2598 B1: the store is the launch's engine's (v1 = the classic sqlite store, v2 = the TUI's session files), and the
   * conversation is the one the launch resumed by id. A fresh or legacy-mode launch owns no id yet.
   */
  transcriptLaunch(): KiroTranscriptLaunch | null {
    const built = this.builtLaunch, plan = this.activePlan;
    if (!built) return null;
    return { engine: built.engine, sessionId: plan?.mode === "resume" && plan.id ? plan.id : null };
  }

  /**
   * M-2025: `/session-id` and `/title` exist on tui and V3 only. Legacy keeps
   * the tmux window name and the sqlite lookup.
   */
  sessionProof(): BackendSessionProof | null {
    const ui = this.activeUi;
    if (ui !== "tui" && ui !== "v3") return null;
    const pinned = this.transcriptLaunch()?.sessionId ?? null;
    return {
      pinned,
      sessionIdCommand: KIRO_SESSION_ID_COMMAND,
      titleCommand: this.activeInstance ? kiroTitleCommand(this.activeInstance) : null,
      readComposer: readKiroCommandComposer,
      readSessionIdAlert: readKiroSessionIdAlert,
    };
  }

  workingSessionId(): string | null {
    // TUI/V3 use the live /session-id proof instead. Legacy --resume alone has no pin.
    return this.activeUi === "legacy" ? this.transcriptLaunch()?.sessionId ?? null : null;
  }

  emptyRecoveryInput(pane: string): boolean {
    return this.activeUi === "legacy" ? kiroLegacyPromptAtBottom(pane.split("\n")) === ""
      : readKiroCommandComposer(pane) === "";
  }

  /** #906: an instance's own conversation by id, or — an older kiro-cli — whichever the folder has. */
  launchedConversation(): "own" | "folder" | "fresh" {
    const plan = this.activePlan;
    return !plan || plan.skipResume || plan.mode === "fresh" ? "fresh" : plan.mode === "resume" ? "own" : "folder";
  }
  inputBoxHoldsText(pane: string): boolean { return readKiroComposerText(pane) !== null; }

  getSessionId(): string | null {
    // Kiro manages sessions internally via SQLite keyed by working directory.
    // No external session ID needed — --resume handles it automatically.
    return null;
  }

  getQuitCommand(): string { return "/quit"; }

  getCompactCommand(): string { return "/compact"; }
  getClearCommand(): string { return "/clear"; }
  getClearConfirmationDialog(): RuntimeDialog {
    return {
      pattern: /Are you sure\?[\s\S]{0,240}?This will erase the conversation history[\s\S]{0,240}?\[y\/n\]:/i,
      keys: ["y", "Enter"],
      description: "Kiro conversation clear confirmation — auto-confirm",
    };
  }

  // The strategy for a blind paste: restart. A TUI (v2 engine) instance from 2.30.0 takes `/model ID` and `/effort LEVEL` in place,
  // typed and verified by the fleet through CLI_RUNTIME_SWITCH (M-3180), with this restart as its fallback; classic and V3 restart.
  getModelSwitchStrategy(): "runtime" | "restart" { return "restart"; }

  /**
   * Parse `chat --list-models --format json` once. Verified format:
   * `{ "models": [{ model_name, model_id, description, ... }], "default_model": "auto" }`.
   * A bare array (older/other shape) is tolerated. Never throws.
   */
  private readModelsPayload(): { models: import("./types.js").ModelOption[]; defaultModel?: string } {
    try {
      const out = execFileSync(this.binaryPath, ["chat", "--list-models", "--format", "json"],
        { encoding: "utf-8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"], env: kiroChildEnv() });
      const parsed = JSON.parse(out);
      const arr: unknown[] = Array.isArray(parsed) ? parsed : (parsed?.models ?? []);
      const models = arr.map((m: unknown) => {
        if (typeof m === "string") return { id: m, label: m };
        const o = m as Record<string, unknown>;
        const id = String(o.model_id ?? o.id ?? o.name ?? o.model ?? "");
        const label = String(o.model_name ?? o.name ?? o.label ?? id);
        const desc = typeof o.description === "string" ? o.description : undefined;
        return desc ? { id, label, description: desc } : { id, label };
      }).filter(o => o.id);
      const dm = Array.isArray(parsed) ? undefined : parsed?.default_model;
      return { models, defaultModel: typeof dm === "string" && dm.trim() ? dm.trim() : undefined };
    } catch { /* unknown flag/format — fall back to free-text */ }
    return { models: [] };
  }

  async listModels(): Promise<import("./types.js").ModelOption[]> {
    return this.readModelsPayload().models;
  }

  async probeCLIEnv() {
    const { models, defaultModel } = this.readModelsPayload();
    return { version: this.compatibility.version, models, currentModel: defaultModel };
  }

  // kiro-cli interrupts generation on Ctrl+C (others use Escape).
  getCancelKey(): string { return "C-c"; }

  // `kiro-cli chat --effort <EFFORT>` (low|medium|high|xhigh|max) — it is on the
  // `chat` SUBCOMMAND, which is why a top-level `--help` search misses it. No
  // `/effort` in the classic command table, so changing it needs a respawn (the TUI's: see getModelSwitchStrategy). Keep
  // this capability surface stable when the binary is absent or old; buildCommand
  // is the compatibility boundary that omits an unsupported flag and warns.
  getEffortStrategy(): "runtime" | "restart" { return EFFORT_CAPABILITIES["kiro-cli"].strategy; }
  getEffortLevels(): string[] { return [...EFFORT_CAPABILITIES["kiro-cli"].levels]; }

  cleanup(config: CliBackendConfig): void {
    // By provenance only (#906 §4/§6): the agent file and its .bak when they are this instance's, the shared mcp.json
    // entries run by this instance's own wrappers, and a steering file carrying this fleet's tag for it. The user's,
    // another fleet's, and untagged steering from before the tag existed are kept.
    try {
      const spec = this.agentSpec(config);
      removeKiroAgent(spec);
      removeSharedKiroMcpEntries(spec, dirname(this.instanceDir), true);
      removeTaggedKiroSteering(spec);
    } catch { /* best effort */ }
  }

  /** Delete or replace: forget which conversations this instance owns (they stay in kiro's store). */
  forget(instanceName: string): void {
    try { forgetKiroIdentity(getAgendHome(), instanceName); } catch { /* best effort */ }
    try { forgetKiroV3Identity(instanceName, getAgendHome()); } catch { /* best effort */ }
  }
}
