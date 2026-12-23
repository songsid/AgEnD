import { credentialProfileLaunchAt } from "../../backend/credential-profile.js";
import { bounded } from "../../log-steps.js";
import type { AdapterCapabilities } from "../types.js";

/**
 * The name an ACP instance's own MCP server is declared under in `session/new`. It is deliberately not `agend`, the name
 * every tmux backend writes into its config files: grok merges the project's `.mcp.json` over what the client passes, by
 * name, so a leftover tmux `agend` entry (a launch shim that needs variables only a tmux launch sets, shared by every
 * instance in that folder) replaced the ACP one and the agent started with no tools. A name no tmux backend writes cannot
 * collide with anything they leave behind, and nothing of theirs has to be edited or removed (the file can be shared with
 * a tmux instance that is running). Tools are named `<name>__<tool>` by grok and `mcp_<name>_<tool>` by agy.
 */
export const ACP_MCP_SERVER_NAME = "agend_acp";

/**
 * One launch profile per CLI that ships official ACP. A profile is data: how to start the CLI's ACP server, which
 * versions are known to behave, and what that CLI's `initialize` answer looks like. The shared client does the rest.
 */
export interface AcpProfile {
  readonly id: "grok" | "agy";
  /** The `backend` value this profile serves. */
  readonly backend: string;
  /** Name used in messages. */
  readonly label: string;
  /** The binary's name, for locating it. */
  readonly binary: string;
  /**
   * The oldest release this profile starts (a floor): an older one is refused, with what to do about it. It decides starting only: the
   * standard methods (`initialize`, `session/new|load|prompt|cancel`, `session/request_permission`) are all the floor vouches for.
   */
  readonly minVersion: string;
  /**
   * Each non-standard field or quirk this profile depends on, with the releases it was verified on (#3731 review, must-fix 4). A release
   * outside a behaviour's range takes that behaviour's safe path (`behaviourGate`); the range is backed by real, redacted fixtures, and a
   * test fails when a range's ends have none.
   */
  readonly verified: Readonly<Partial<Record<GatedBehaviour, VerifiedRange>>>;
  /** How to take the CLI to a release that works, as the refusal words it. */
  readonly upgradeHint: string;
  /** Arguments after the binary. */
  args(options: { model?: string; effort?: string; skipPermissions?: boolean }): string[];
  /** The agent's version as it reports it in the `initialize` result, or null when it does not. */
  versionOf(initializeResult: unknown): string | null;
  /** Environment variables (besides the common ones) this CLI needs to reach its account or endpoint. */
  readonly passEnv: readonly (string | RegExp)[];
  /** Variables always set on the child (after the allow-list). */
  readonly fixedEnv?: Readonly<Record<string, string>>;
  /**
   * How a NAMED account (`backend_options.<cli>.credential_profile`) is told to the CLI, given the account's own folder: the
   * variables it is started with and the arguments that go right after the binary. Everything the CLI keeps for that sign-in
   * (login, sessions) lives in that folder. A profile without it cannot run a named account.
   */
  accountLaunch?(folder: string): { env: Record<string, string>; args: string[] } | null;
  /**
   * How a message is added to the turn that is running, without cancelling it (ACP itself has none). `method`: the CLI's own extension (grok).
   * `prompt`: a second `session/prompt` for the same session while the first is outstanding, which the CLI folds into the running turn (agy). Absent:
   * an interruption can only be `session/cancel` and a new prompt. Only valid while a `session/prompt` is outstanding.
   */
  readonly interject?:
    | {
      readonly via: "method";
      readonly method: string;
      params(sessionId: string, text: string): unknown;
      /** Whether the CLI's answer says the message was taken into the turn. */
      accepted(result: unknown): boolean;
    }
    | { readonly via: "prompt" };
  /** What the instance can do under this profile. */
  readonly capabilities: AdapterCapabilities;
  /**
   * The context window (tokens) of the session's current model, read from what the CLI sends when it opens a session and when its
   * models change (grok: `models` of `session/new`, and `_x.ai/models/update`), for a CLI whose usage reports carry no window of their
   * own. Absent: the usage report carries its own (`usage_update.size`).
   */
  contextWindowOf?(models: unknown): number | null;
  /**
   * How the per-instance `agend` MCP server may be declared in `session/new`: stdio always works; http / sse only
   * when the agent advertised `mcpCapabilities` for it (agy advertises none, so only stdio).
   */
  readonly mcpTransport: "stdio";
  /**
   * When the CLI starts the MCP servers it is given. `with_session`: while the session opens (grok), so a server that is still not
   * connected 45 s later is missing. `first_prompt`: for a new session only when the first prompt arrives (agy), though a resumed one
   * (`session/load`) connects as it loads; an instance nobody has written to yet is not a missing server, so the check waits for a turn.
   */
  readonly mcpConnects: "with_session" | "first_prompt";
}

/**
 * The behaviours that rest on something ACP does not define, each gated by the releases it was verified on:
 *  - `ownTool`: telling a permission request for this instance's own `agend_acp` tools apart (grok: `_meta["x.ai/tool"].name` plus
 *    `rawInput.variant`; agy: the tool's `name`), so that with `skipPermissions: false` they are allowed without asking. Safe path: they ask.
 *  - `interject`: adding a message to the running turn (grok `_x.ai/interject`; agy folding a second `session/prompt` into the running turn).
 *    Safe path: the message waits in the queue; nothing is interjected or cancelled.
 *  - `cancelAfterLoad`: agy 1.5.9 dropped the first `session/cancel` after `session/load`, so an interruption's cancel is asked again every
 *    2 s until the turn ends. Repeating a cancel is harmless whatever the release does, so its safe path is the same: keep asking.
 *  - `asksPermission`: started without its own auto-approve flag, the CLI sends `session/request_permission` before it runs a tool, so
 *    `skipPermissions: false` can hold (agy 1.5.24 and later run every tool without asking). Safe path: an instance with
 *    `skipPermissions: false` is not started, and says why; with permissions skipped (the default) it changes nothing.
 */
export type GatedBehaviour = "ownTool" | "interject" | "cancelAfterLoad" | "asksPermission";
export const GATED_BEHAVIOURS: readonly GatedBehaviour[] = ["ownTool", "interject", "cancelAfterLoad", "asksPermission"];

/** A behaviour's verified releases, inclusive, and the fixtures (files under tests/fixtures/acp, named `<cli>-<version>-…`) that show it. */
export interface VerifiedRange { readonly from: string; readonly through: string; readonly fixtures: readonly string[] }

/**
 * `verified`: this release is within the behaviour's range. `unverified`: it is not (newer, older, or no readable version): the safe path.
 * `absent`: the profile does not depend on that behaviour at all.
 */
export type BehaviourGate = "verified" | "unverified" | "absent";
export function behaviourGate(profile: AcpProfile, behaviour: GatedBehaviour, version: string | null | undefined): BehaviourGate {
  const range = profile.verified[behaviour];
  if (!range) return "absent";
  const low = compareVersions(version, range.from), high = compareVersions(version, range.through);
  return low !== null && high !== null && low >= 0 && high <= 0 ? "verified" : "unverified";
}
/** The behaviours this release takes the safe path for (shown on the instance in the dashboard). */
export function unverifiedBehaviours(profile: AcpProfile, version: string | null | undefined): GatedBehaviour[] {
  return GATED_BEHAVIOURS.filter(b => behaviourGate(profile, b, version) === "unverified");
}

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null);

/**
 * The tool's name when the request is for a tool of this instance's own `agend` MCP server, else null — and null means
 * "ask". Only fields the CLI itself sets are believed; `rawInput` (the model's arguments) and `title` (display text, and
 * for a shell tool the command line) can both be made to say `agend__reply`, so neither is ever read on its own.
 * Gated by `verified.ownTool` (`behaviourGate`). Shapes, from real permission requests (grok 1.0.77, agy 1.5.9; tests/fixtures/acp/*agend-tool-permission*):
 *  - grok: `kind: "other"`, `_meta["x.ai/tool"].name === "use_tool"`, `rawInput.variant === "UseTool"` (the CLI's own
 *    discriminator; the model's arguments are nested under `tool_input`) and `rawInput.tool_name === "<server>__<tool>"`.
 *    A Bash or Write call has another variant and another `_meta` name, whatever extra keys the model puts in its input.
 *  - agy: `kind: "other"` and the tool's registered name in `name` (`mcp_<server>_<tool>`); its `rawInput` is the model's
 *    arguments and its `title` is "Run <name>", so only `name` is read. A shell or file tool has its own name and kind.
 * `profile`: the CLI that sent the request. Given (the runner always gives it), only that CLI's shape is read: a grok request is never
 * read by agy's `name` rule, and an agy request is never read by grok's `_meta` rule.
 */
export function ownToolName(tool: unknown, profile?: Pick<AcpProfile, "id">): string | null {
  const t = tool && typeof tool === "object" ? tool as Record<string, unknown> : null;
  if (!t || t.kind !== "other") return null;
  const input = t.rawInput && typeof t.rawInput === "object" ? t.rawInput as Record<string, unknown> : null;
  const meta = t._meta && typeof t._meta === "object" ? (t._meta as Record<string, unknown>)["x.ai/tool"] : undefined;
  const grokMeta = meta && typeof meta === "object" ? meta as Record<string, unknown> : null;
  // grok always sends its `_meta`: a grok request without it is not one of grok's own-tool requests; agy never sends grok's `_meta`.
  if (profile && (profile.id === "grok") !== (grokMeta !== null)) return null;
  let candidate: unknown;
  if (grokMeta) {
    if (grokMeta.name !== "use_tool" || !input || input.variant !== "UseTool") return null;
    candidate = input.tool_name;
  } else {
    candidate = t.name;
  }
  if (typeof candidate !== "string") return null;
  const m = (grokMeta ? new RegExp(`^${ACP_MCP_SERVER_NAME}__([a-z][a-z0-9_]{0,63})$`) : new RegExp(`^mcp_${ACP_MCP_SERVER_NAME}_([a-z][a-z0-9_]{0,63})$`)).exec(candidate);
  return m ? m[1]! : null;
}

const COMMON: AdapterCapabilities = {
  // The protocol defines no mid-turn input, so this stays false. An interruption is each CLI's own business (`AcpProfile.interject`: grok's `_x.ai/interject`, agy's folded second
  // prompt), with `session/cancel` and a new prompt as the fallback; a plain message sent during a turn is queued until it ends.
  steer: false,
  livePermissions: true,
  liveThought: true,
  contextUsage: false,
  quota: false,
  paneView: false,
};

export const GROK_PROFILE: AcpProfile = {
  id: "grok",
  backend: "grok",
  label: "grok",
  binary: "grok",
  minVersion: "1.0.77",
  verified: {
    ownTool: { from: "1.0.77", through: "1.0.92", fixtures: ["grok-1.0.77-agend-acp-tool-permission.json", "grok-1.0.92-agend-tool-permission.json"] },
    interject: { from: "1.0.92", through: "1.0.92", fixtures: ["grok-1.0.92-interject.jsonl"] },
    asksPermission: { from: "1.0.77", through: "1.0.92", fixtures: ["grok-1.0.77-tool.jsonl", "grok-1.0.92-agend-tool.jsonl"] },
  },
  upgradeHint: "Update it (`grok update`), or set cli_adapter to tmux for this instance.",
  // --no-auto-update: as the terminal backend runs it (an update prompt on launch would corrupt readiness); the version policy is the floor above, not this flag.
  // --no-leader: this process is the only client and owns its own MCP children (no shared leader to leak identity).
  // --always-approve: `skipPermissions` (default on, as for the tmux backend, src/backend/grok.ts). The runner's own answer is the backstop.
  args: ({ model, effort, skipPermissions }) => ["--no-auto-update", "agent", "--no-leader", ...(skipPermissions !== false ? ["--always-approve"] : []), ...(model ? ["--model", model] : []), ...(effort ? ["--reasoning-effort", effort] : []), "stdio"],
  versionOf: result => {
    const v = obj(obj(result)?._meta)?.agentVersion;
    return typeof v === "string" ? v : null;
  },
  // grok's `_x.ai/interject` {sessionId, text} → {"result": {"status": "queued"}}: the message joins the running turn at its next safe point, the tool call that was
  // running is not cancelled (recorded on 1.0.92, tests/fixtures/acp/grok-1.0.92-interject.jsonl: one turn, one `end_turn`, the answer covers both messages). Not
  // announced in `initialize`. Used only on a release in `verified.interject`.
  interject: { via: "method", method: "_x.ai/interject", params: (sessionId, text) => ({ sessionId, text }), accepted: result => (obj(obj(result)?.result) ?? obj(result))?.status === "queued" },   // grok wraps the answer: `{"result":{"status":"queued"}}` (1.0.77)
  passEnv: ["XAI_API_KEY", /^GROK_/],
  // grok reports each model call's tokens in its own `_x.ai/session_notification`, and the current model's window in `models` (`_meta.totalContextTokens`).
  contextWindowOf: models => {
    const m = obj(models);
    const current = typeof m?.currentModelId === "string" ? m.currentModelId : null;
    const list = Array.isArray(m?.availableModels) ? m.availableModels : [];
    const entry = list.map(obj).find(e => e && e.modelId === current);
    const size = obj(entry?._meta)?.totalContextTokens;
    return typeof size === "number" && Number.isFinite(size) && size > 0 ? size : null;
  },
  // grok keeps its login (`auth.json`), sessions and settings under GROK_HOME (default ~/.grok); checked with grok 1.0.77: a fresh GROK_HOME answers "You are not authenticated".
  accountLaunch: folder => ({ env: { GROK_HOME: folder }, args: [] }),
  capabilities: { ...COMMON, contextUsage: true },
  mcpTransport: "stdio",
  mcpConnects: "with_session",
};

export const AGY_PROFILE: AcpProfile = {
  id: "agy",
  backend: "antigravity",
  label: "agy",
  binary: "agy",
  minVersion: "1.5.8",
  verified: {
    // agy 1.5.24, 1.5.27, 1.5.28, 1.5.29, 1.5.30, 1.5.31, 1.5.32, 1.6.1, 1.6.2 and 1.6.3 run the instance's own MCP tools without asking at all (tests/fixtures/acp/agy-1.5.2{4,7,8,9}-agend-tool-no-permission.jsonl, agy-1.5.3{0,1,2}-…, agy-1.6.{1,2,3}-…),
    // so there is no request whose shape could be checked (from 1.5.27 the call is also reported differently: `call_mcp_tool`, kind `execute`): the range stays at
    // the release that asked. A request on any other release asks a person.
    ownTool: { from: "1.5.9", through: "1.5.9", fixtures: ["agy-1.5.9-agend-acp-tool-permission.json"] },
    interject: { from: "1.5.24", through: "1.6.3", fixtures: ["agy-1.5.24-interject-fold.jsonl", "agy-1.5.27-interject-fold.jsonl", "agy-1.5.28-interject-fold.jsonl", "agy-1.5.29-interject-fold.jsonl", "agy-1.5.30-interject-fold.jsonl", "agy-1.5.31-interject-fold.jsonl", "agy-1.5.32-interject-fold.jsonl", "agy-1.6.1-interject-fold.jsonl", "agy-1.6.2-interject-fold.jsonl", "agy-1.6.3-interject-fold.jsonl"] },
    cancelAfterLoad: { from: "1.5.24", through: "1.6.3", fixtures: ["agy-1.5.24-cancel-after-load.jsonl", "agy-1.5.27-cancel-after-load.jsonl", "agy-1.5.28-cancel-after-load.jsonl", "agy-1.5.29-cancel-after-load.jsonl", "agy-1.5.30-cancel-after-load.jsonl", "agy-1.5.31-cancel-after-load.jsonl", "agy-1.5.32-cancel-after-load.jsonl", "agy-1.6.1-cancel-after-load.jsonl", "agy-1.6.2-cancel-after-load.jsonl", "agy-1.6.3-cancel-after-load.jsonl"] },
    // agy asked before running a tool on 1.5.8 and 1.5.9 (agy-1.5.8-tool.jsonl, agy-1.5.9-tool.jsonl); from 1.5.24 through 1.6.3 it asks for none
    // (the *-agend-tool-no-permission.jsonl and *-interject-fold.jsonl fixtures run a shell tool and an MCP tool unasked), so the range ends at 1.5.9.
    asksPermission: { from: "1.5.8", through: "1.5.9", fixtures: ["agy-1.5.8-tool.jsonl", "agy-1.5.9-tool.jsonl"] },
  },
  upgradeHint: "Update it (`agy update`), or set cli_adapter to tmux for this instance.",
  // --dangerously-skip-permissions: listed by `agy acp --help` ("Auto-approve all tool permission requests"); `skipPermissions`, as for the tmux backend.
  args: ({ skipPermissions }) => ["acp", ...(skipPermissions !== false ? ["--dangerously-skip-permissions"] : [])],
  // agy has no flag to stop its self-update. The binary names this variable, but agy 1.5.9 IGNORES it (measured: with it set in the child's environment, the
  // background updater still ran and replaced the binary with 1.5.10). It is kept for a release that honours it; the version policy (a floor, newer releases
  // start with a warning) does not depend on it.
  fixedEnv: { AGY_CLI_DISABLE_AUTO_UPDATE: "1" },
  versionOf: result => {
    const v = obj(obj(result)?.agentInfo)?.version;
    return typeof v === "string" ? v : null;
  },
  // agy folds a second `session/prompt` sent for the same session while the first runs into the running turn: the tool in progress is not cancelled, the first request is
  // answered `end_turn` at once and the work goes on, and the second request answers (`end_turn`) when everything is done (recorded on 1.5.24,
  // tests/fixtures/acp/agy-1.5.24-interject-fold.jsonl; the same on 1.5.27, 1.5.28, 1.5.29, 1.5.30, 1.5.31, 1.5.32, 1.6.1, 1.6.2 and 1.6.3). Used only on a release in `verified.interject`.
  interject: { via: "prompt" },
  passEnv: ["GEMINI_API_KEY", "GOOGLE_API_KEY", /^GOOGLE_/, /^ANTIGRAVITY_/],
  // The same launch the terminal backend gives a named agy account (`--app_data_dir <folder relative to ~/.gemini>` right after the binary, and the registry's pin that keeps the sign-in in the folder's file).
  accountLaunch: folder => credentialProfileLaunchAt("antigravity", folder),
  capabilities: { ...COMMON, contextUsage: true },
  mcpTransport: "stdio",
  mcpConnects: "first_prompt",
};

const PROFILES: readonly AcpProfile[] = [GROK_PROFILE, AGY_PROFILE];

export function acpProfileFor(backend: string): AcpProfile | undefined {
  return PROFILES.find(p => p.backend === backend);
}

export type VersionVerdict = { ok: true; version: string | null; verified: boolean; warning?: string } | { ok: false; message: string };

/** `x.y.z` (anything after the third number — a build, a pre-release tag — is ignored) as three numbers, or null. */
export function parseVersion(version: string | null | undefined): [number, number, number] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec((version ?? "").trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
/** -1, 0, 1; null when either is not a version. */
export function compareVersions(a: string | null | undefined, b: string | null | undefined): number | null {
  const x = parseVersion(a), y = parseVersion(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! < y[i]! ? -1 : 1;
  return 0;
}
/** Whether `version` has what came in `from` (no `from`: every release has it; a version that cannot be read does not). */
export function versionAtLeast(version: string | null | undefined, from: string | undefined): boolean {
  if (!from) return true;
  const c = compareVersions(version, from);
  return c !== null && c >= 0;
}

/**
 * The version policy: the floor decides starting. A release older than `minVersion` is refused with what to do; any other starts. A release outside
 * a gated behaviour's verified range (or one whose version the handshake does not give, or that is not x.y.z) starts too, with one warning naming
 * the behaviours that take their safe path (`behaviourGate`); `verified` is false then, and the dashboard shows it on the instance.
 */
export function checkVersion(profile: AcpProfile, initializeResult: unknown): VersionVerdict {
  const version = profile.versionOf(initializeResult);
  const below = compareVersions(version, profile.minVersion);
  if (below !== null && below < 0) {
    return { ok: false, message: `${profile.label} ${cliText(version, 40)} is older than ${profile.label} ${profile.minVersion}, the oldest release cli_adapter: acp works with. It is not started, and it does not fall back to tmux. ${profile.upgradeHint}` };
  }
  const unverified = unverifiedBehaviours(profile, version);
  if (!unverified.length) return { ok: true, version, verified: true };
  const what = unverified.map(b => `${b} (verified ${profile.verified[b]!.from === profile.verified[b]!.through ? profile.verified[b]!.from : `${profile.verified[b]!.from}–${profile.verified[b]!.through}`})`).join(", ");
  const which = version === null || parseVersion(version) === null ? `reported ${version === null ? "no version" : `the version "${cliText(version, 40)}"`}: an unverified version` : `${cliText(version, 40)} is an unverified version`;
  return { ok: true, version, verified: false, warning: `${profile.label} ${which} for ${what}: starting anyway, those take their safe path (own tools ask, interjections wait in the queue${unverified.includes("asksPermission") ? ", and an instance with skipPermissions: false is not started" : ""})` };
}

/**
 * Text the CLI supplied (its version, an error message, its stderr tail, a value it offers), made fit for a message, a notice or a log line:
 * one line, secrets masked with the steps' masking, at most `max` characters. Anything that is not a string is empty.
 */
export function cliText(text: unknown, max = 200): string {
  return typeof text === "string" ? bounded(text.replace(/\s+/g, " ").trim(), max).text : "";
}
/** A list the CLI supplied (the values it offers), each item through `cliText`, at most `limit` of them. */
export function cliList(values: readonly unknown[], limit = 20, max = 60): string {
  const shown = values.slice(0, limit).map(v => cliText(v, max)).filter(Boolean);
  return values.length > limit ? `${shown.join(", ")}, …` : shown.join(", ");
}

const COMMON_ENV: readonly (string | RegExp)[] = [
  "PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", /^LC_/, "TMPDIR", "TZ",
  /^XDG_/, "SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS",
  /^https?_proxy$/i, /^no_proxy$/i, "WSL_DISTRO_NAME", "WSL_INTEROP",
];

/**
 * The child's whole environment, built from an allow-list: common process basics plus what this CLI needs for its
 * account. Fleet tokens, web secrets and other instances' variables are not passed on.
 */
export function buildChildEnv(profile: AcpProfile, source: NodeJS.ProcessEnv, extra: Readonly<Record<string, string>> = {}, named = false): Record<string, string> {
  const env: Record<string, string> = {};
  // A NAMED account is its own sign-in: the variables that reach the default account (an API key, the CLI's home) are not passed on, so it can never run under them.
  const wanted = [...COMMON_ENV, ...(named ? [] : profile.passEnv)];
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue;
    if (wanted.some(w => (typeof w === "string" ? w === key : w.test(key)))) env[key] = value;
  }
  env.TERM = "dumb";
  return { ...env, ...profile.fixedEnv, ...extra };
}
