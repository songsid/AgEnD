import { subTopicOf, SUB_TOPIC_IDLE_PAUSE_MS } from "./sub-topic.js";
import { setNoticeMode } from "./notice-delivery.js";
import { PaneContextCache } from "./pane-context-cache.js";
import { sanitizeInstanceName } from "./instance-names.js";
import { LOGIN_BACKEND_ALIASES } from "./login-flows.js";
import { measureSyncWork } from "./sync-work-attribution.js";
import { LOOPBACK_HOST_NAMES } from "./web-host-guard.js";
import { readFileSync, existsSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { exec, spawn } from "./child-process.js";
import { promisify } from "node:util";
import { join, basename } from "node:path";
import { homedir, release } from "node:os";
import { createRequire } from "node:module";

const execAsync = promisify(exec);
import type { FleetContext } from "./fleet-context.js";
import type { ChannelAdapter, InboundMessage, SendOpts } from "./channel/types.js";
import { ReplyTargetGoneError, StrictReplyRefusedError } from "./channel/message-edit-errors.js";
import { DEFAULT_INSTANCE_CONFIG, newInstanceKiroUi, NEW_INSTANCE_CONNECTORS_ONLY, primaryChannel } from "./config.js";
import { discordGeneralChannelId } from "./discord-general.js";
import { formatCents } from "./cost-guard.js";
import { truncateDisplay, MODEL_DISPLAY_WIDTH_MAX } from "./ls-rows.js";
import { detectPlatform } from "./service-installer.js";
import { getTmuxSessionName } from "./paths.js";
import { tmuxArgs as tmuxArgsFor, tmuxBinary, tmuxEnvOption } from "./tmux-binary.js";
import { t, getLocale, tForLocale, type Locale } from "./locale.js";
import { commandSpec, decideCommand, telegramMenu, type TelegramMenu } from "./command-table.js";
import { runVisibilityCommand } from "./cross-instance-notice.js";
import type { ChannelConfig } from "./types.js";
import {
  clampContextPercent,
  parseContextPercent,
  parseMuseContextPercent,
  parseTokenContextRatio,
  type TokenContextRatio,
} from "./context-percent.js";
import { isGeneralInstance } from "./general-instance.js";
import { instanceSupportsSteer } from "./steer-capability.js";
import { compareSemver } from "./update-check.js";
import { SYSINFO_BACKEND_IDS, type BackendCliVersionSnapshot, type SysInfoBackendId } from "./backend/types.js";
import { recordInternalRequest } from "./fleet-control-audit.js";
import { selfCommand } from "./cli-entry.js";
import { GENERAL_POINTING_REFUSALS, placeSuffix } from "./topic-link.js";

/** Where `/dashboard` points a phone user, until the public link (#1367) gives them a menu option. */
export const WEB_REMOTE_DOCS_URL = "https://github.com/songsid/AgEnD/blob/main/docs/web-dashboard.md#reaching-it-from-elsewhere";

export { parseContextPercent, parseMuseContextPercent, parseTokenContextRatio } from "./context-percent.js";
export type { TokenContextRatio } from "./context-percent.js";

/** Longest one setMyCommands call may take. */
const TELEGRAM_COMMANDS_TIMEOUT_MS = 10_000;

type ExecutionFleetContext = FleetContext & {
  sendHumanControl?(instanceName: string, payload: Record<string, unknown>, origin: import("./human-delivery-receipts.js").HumanOrigin | undefined, originalBody: string, opts?: { admin?: boolean }): boolean;
  getInstanceExecutionState?(instanceName: string): "idle" | "working" | "stuck" | null;
  /** The running launch's own steer capability (CliBackend.supportsSteer, #1405); undefined when it has none to give. */
  instanceLaunchSupportsSteer?(instanceName: string): boolean | undefined;
  /** The instance runs over ACP: it has no terminal, so what is typed into a pane is answered, not sent. */
  instanceRunsAcp?(instanceName: string): boolean;
  /** How an interruption from `meta`'s sender would go on an ACP instance (#3731 review must-fix 3). */
  acpSteerMode?(instanceName: string, meta?: Record<string, string>, admin?: boolean): "add" | "interrupt" | "idle" | "held" | "held_unverified" | undefined;
  humanOriginIsAdmin?(origin: import("./human-delivery-receipts.js").HumanOrigin | undefined): boolean;
  classicContactRestricted?(instanceName: string): boolean;
};

/** Sanitize a directory name into a valid instance name. Keeps Unicode letters (incl. CJK). */
export { sanitizeInstanceName };

/** Digits of the topic id kept in a fresh instance-name suffix; lengthened on collision. */
export const INSTANCE_NAME_SUFFIX_DIGITS = 6;

/**
 * Build `<base>-t<last N digits of topicId>` (#1301): when the full-id form
 * is free, N starts at 6 and lengthens on collision, up to the full id.
 * `exists` must cover fleet.yaml keys and instance dirs (a stale tmux window
 * with no config or dir is an orphan that startup cleanup kills — the
 * `-t<digits>` shape is what its matcher recognises). Every name this
 * allocator emits matches the orphan predicate (`isOrphanInstanceWindowName`),
 * so a deleted instance's leftover window is always reaped.
 *
 * A taken candidate is reused as-is ONLY when `isSameTopic` proves the
 * existing entry belongs to this same topic (retry/rebind of a partially
 * created instance keeps the deterministic old path instead of opening a
 * second entry) — this applies to the full form and to every short or
 * lengthened form, so a rebind never allocates a duplicate entry for one
 * topic (#1305 P2-2). A name owned by a *different* topic — including a
 * short suffix that happens to equal another topic's full id (e.g. Discord
 * `blog-t123456` vs Telegram topic `123456`) — is never reused. When even
 * the full-id form is taken by a different topic, allocation refuses with an
 * error (use a different `topic_name`) instead of inventing a non-`-t<digits>`
 * name, so one topic's bind can never overwrite another topic's
 * `working_directory`/`topic_id` (#1305 P1). When `isSameTopic` is omitted
 * the legacy rule applies (a taken full form is reused, taken short forms
 * are skipped); production callers always pass it. A dir-only collision (no
 * config) can never prove same-topic, so callers must report it as a
 * different topic.
 */
export function uniqueInstanceName(
  base: string,
  topicId: number | string,
  exists: (name: string) => boolean,
  isSameTopic?: (name: string) => boolean,
): string {
  const clean = sanitizeInstanceName(base);
  const id = String(topicId);
  const full = `${clean}-t${id}`;
  const candidates: string[] = [];
  for (let n = Math.min(INSTANCE_NAME_SUFFIX_DIGITS, id.length); n < id.length; n++) {
    candidates.push(`${clean}-t${id.slice(-n)}`);
  }
  candidates.push(full);
  // First pass: reuse any candidate already owned by this same topic
  // (retry/rebind keeps the deterministic old path instead of opening a
  // second entry). Every candidate is scanned before anything is allocated:
  // a freed shorter form must not shadow a longer form this topic still owns.
  // Without a proof function the legacy rule applies (a taken full form is
  // reused, taken short forms are skipped).
  for (const name of candidates) {
    if (exists(name) && (isSameTopic?.(name) ?? name === full)) return name;
  }
  // Second pass: the first free candidate, short first.
  for (const name of candidates) {
    if (!exists(name)) return name;
  }
  // Even the full-id form is owned by a different topic: refuse. Callers
  // surface this (handleCreate responds an error and rolls back the topic;
  // bindAndStart throws), so creation fails closed with a clear hint.
  throw new Error(
    `Instance name "${full}" is already used by a different topic; ` +
    `use a different topic_name for topic "${id}".`,
  );
}

/**
 * Base user-facing label for one instance name (#1301): an explicit
 * display_name wins; otherwise only a full snowflake-length `-t<digits>`
 * suffix (19+ digits, the pre-2.1.12 form) is shortened to its last 6,
 * keeping the `-t` shape. Allocator-lengthened suffixes (7–18 digits, #1301
 * collision path) are shown whole. This is only the *base* label — two
 * legacy 19-digit names sharing tail6 still shorten identically, so every
 * fleet renderer must go through `assignDisplayLabels`, which disambiguates
 * against the whole fleet (#1305 P2-1). Agent-facing uses (the `[from:…]`
 * header, logs, lookups) keep the real name — agents address by it.
 */
export function displayInstanceName(name: string, displayName?: string | null): string {
  const dn = displayName?.trim();
  if (dn) return dn;
  return name.replace(/-t(\d{19,})$/, (_, digits: string) => `-t${digits.slice(-6)}`);
}

/**
 * Fleet-wide effective display labels (#1305 P2-1). The base label is
 * shortened only while it stays unique across every entry's effective label
 * — legacy (19-digit), new short, lengthened, and explicit `display_name`
 * entries all compete in one namespace. On collision a `-t<digits>` name
 * lengthens its shown tail just enough to be unique; an explicit
 * `display_name` collision (or an exhausted digit tail) is qualified with the
 * real name. Lookup names are untouched — only the shown label changes.
 * Entries are processed in name order so the result is deterministic.
 */
export function assignDisplayLabels(
  entries: { name: string; displayName?: string | null }[],
): Map<string, string> {
  const sorted = [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const used = new Set<string>();
  const out = new Map<string, string>();
  for (const { name, displayName } of sorted) {
    const explicit = displayName?.trim() || undefined;
    let label = explicit ?? displayInstanceName(name);
    if (used.has(label)) label = disambiguateLabel(name, explicit, label, used);
    used.add(label);
    out.set(name, label);
  }
  return out;
}

function disambiguateLabel(
  name: string,
  explicit: string | undefined,
  base: string,
  used: Set<string>,
): string {
  if (!explicit) {
    const m = name.match(/^(.*-t)(\d+)$/);
    if (m) {
      const [, prefix, digits] = m;
      const shown = digits.length >= 19 ? 6 : digits.length;
      for (let len = shown + 1; len <= digits.length; len++) {
        const candidate = `${prefix}${digits.slice(-len)}`;
        if (!used.has(candidate)) return candidate;
      }
    }
  }
  // Every fallback is checked against the same namespace: real names are
  // unique, but they are NOT unique against arbitrary display_name strings,
  // so even the real-name-shaped fallback must be verified. The numbered
  // loop always terminates (i is unbounded) and is deterministic for a
  // given fleet, since entries are processed in name order.
  const short = displayInstanceName(name);
  let candidate = `${base} (${short})`;
  for (let i = 2; used.has(candidate); i++) {
    candidate = `${base} (${short}) (#${i})`;
  }
  return candidate;
}

/** Allowed filename for /save and /load (no path separators, no shell/inject chars). */
export const SAVE_FILENAME_RE = /^[\w.-]+$/;

/** Backends with a native side-question command that does not steer the active turn. */
export const BTW_SUPPORTED_BACKENDS = new Set(["claude-code"]);

/**
 * Build the backend-specific session-save command, or null if the backend has no
 * /save equivalent. kiro-cli → `/chat save <name>`; claude-code → `/export <name>.md`.
 */
export function saveCommandForBackend(backend: string, filename: string, force = false): string | null {
  if (backend === "kiro-cli") return force ? `/chat save ${filename} -f` : `/chat save ${filename}`;
  if (backend === "claude-code") return `/export ${filename}.md`;
  return null;
}

/** Extract the filename argument from `/save <name>` or `/save@bot <name>`. */
export function parseSaveFilename(text: string): string {
  const m = text.match(/^\/save(?:@\S+)?(?:\s+(.*))?$/);
  return (m?.[1] ?? "").trim();
}

/** Shared message when a backend doesn't support /save. */

export function parsePauseWakeCommand(text: string): { action: "pause" | "wake"; instance?: string } | null {
  const match = text.match(/^\/(pause|wake)(?:@\S+)?(?:\s+(\S+))?$/);
  if (!match) return null;
  return { action: match[1] as "pause" | "wake", instance: match[2] };
}

/** os.release(), guarded — purely informational, must never break /sysinfo. */
function osRelease(): string {
  try { return release(); } catch { return "?"; }
}

/**
 * `tmux -V`, memoised. One short synchronous exec for the lifetime of the
 * process — /sysinfo is on-demand and rare, and the version cannot change under
 * a running fleet (the server would have to restart with it).
 */
let cachedTmuxVersion: string | null = null;
function tmuxVersion(): string {
  if (cachedTmuxVersion === null) {
    try {
      cachedTmuxVersion = measureSyncWork("topic.tmuxVersion", () => execFileSync(tmuxBinary(), ["-V"], { encoding: "utf-8", timeout: 3000, ...tmuxEnvOption() }).trim());
    } catch {
      cachedTmuxVersion = "not found";
    }
  }
  return cachedTmuxVersion;
}

const SYSINFO_BACKEND_LABEL_KEYS: Record<SysInfoBackendId, string> = {
  "claude-code": "sysinfo.backend_cli_claude_code",
  codex: "sysinfo.backend_cli_codex",
  "kiro-cli": "sysinfo.backend_cli_kiro_cli",
  grok: "sysinfo.backend_cli_grok",
  antigravity: "sysinfo.backend_cli_antigravity",
  muse: "sysinfo.backend_cli_muse",
};

function backendCliRows(versions?: BackendCliVersionSnapshot, translate: typeof t = t): string[][] {
  return SYSINFO_BACKEND_IDS.map(id => {
    const info = versions?.[id];
    return [translate(SYSINFO_BACKEND_LABEL_KEYS[id]), info?.version
      ?? (info?.probing ? translate("sysinfo.cli_version_probing") : translate("sysinfo.cli_version_unknown"))];
  });
}

/**
 * Board 0340ec89: agy's own `/compact` summarizes the conversation (verified live on 1.3.6: "Conversation compacted ·
 * 5 steps summarized", tests/fixtures/agy-1.3.6-compact.pane.txt). agy's release notes add it in 1.3.5, and the 1.3.5
 * binary registers it ("Compact the conversation now (summarize history to free up the context window)"), so 1.3.5 is
 * the floor. AgEnD used to send `/clear` for an agy compact, which wiped the conversation instead. An agy known to be
 * older than that is refused (null), never cleared; an agy whose version is not known yet gets `/compact` (a version
 * without it ignores the line).
 */
export const AGY_COMPACT_MIN_VERSION = "1.3.5";
export function compactCommandForBackend(backend: string, version?: string | null): string | null {
  if (backend !== "antigravity") return "/compact";
  const v = typeof version === "string" ? version.match(/\d+\.\d+\.\d+/)?.[0] : undefined;
  return v && (compareSemver(v, AGY_COMPACT_MIN_VERSION) ?? 0) < 0 ? null : "/compact";
}

/**
 * Backends whose `/compact` verifiably takes custom summarization instructions
 * (#1145). Checked against the real CLIs, not assumed:
 *  - claude-code 2.1.288: `/compact <text>` appends the text to the summary
 *    request under `Additional Instructions:` (confirmed in the request body).
 *  - codex 0.160.0: `/compact <text>` is NOT a compaction — the whole line is
 *    submitted as an ordinary chat message. Passing the text would turn a
 *    compact into a prompt, so it must never be appended.
 *  - grok 1.0.46: the binary answers "/compact takes no arguments."
 *  - opencode 1.18: `/compact` calls session.summarize with no text.
 *  - kiro-cli: takes none (audit); antigravity's own /compact (1.3.5+, board 0340ec89) takes none either.
 *  - muse 1.4.2: accepts the line (empty session: "nothing to summarize") but
 *    no use of the text is verifiable — unsupported until shown otherwise.
 */
export function backendSupportsCompactInstructions(backend: string): boolean {
  return backend === "claude-code";
}

/** Longest custom-instructions text AgEnD pastes (one line; refused, never truncated, beyond it). */
export const COMPACT_INSTRUCTIONS_MAX = 1000;

/**
 * One line, no control characters: the text is pasted into a TUI whose Enter
 * submits it, so a newline would end the command and run the rest as a message.
 * Blank means "none" (Claude Code ignores whitespace-only text the same way).
 */
export function normalizeCompactInstructions(raw: unknown): string {
  return String(raw ?? "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** The optional argument of a typed `/compact [@bot] [instructions]`, or null when the text is not /compact. */
export function parseCompactCommand(text: string): { instructions: string } | null {
  const match = text.trim().match(/^\/compact(?:@\S+)?(?:\s+([\s\S]*))?$/);
  return match ? { instructions: match[1] ?? "" } : null;
}

/**
 * Full conversation-reset command for a backend NAME. Keep this routing-only
 * lookup in sync with CliBackend.getClearCommand(); the fleet process does not
 * own the backend object that lives inside each daemon.
 */
export function clearCommandForBackend(backend: string): string | null {
  switch (backend) {
    case "claude-code":
    case "codex":
    case "kiro-cli":
    case "antigravity":
    case "opencode2":
    case "opencode":
    case "muse":
    case "mock":
      return "/clear";
    case "grok":
      return "/new";
    default:
      return null;
  }
}

/** @deprecated Prefer t("clear.unsupported") at the user-facing call site. */
export const CLEAR_UNSUPPORTED_MSG = "⚠️ Clear is not supported for this backend.";

/**
 * Extract context-usage % from a captured CLI pane. Scans bottom-up so the
 * MOST RECENT prompt wins (a captured scrollback may hold several). Covers the
 * common CLI prompt formats:
 *   kiro-cli classic:  "6% !>"        kiro-cli TUI: "◔ 6%" (any pie glyph)
 *   bracketed:         "[6%]"         claude/others prompt: "6% ❯" / "6% >"
 *   codex TUI footer:  "Context 94% left" (remaining) or "Context 6% used"
 *   opencode footer:   "1.2K (6%)"   (token count then parenthesized %)
 *   grok title bar:     "12K / 500K" (used tokens / context window)
 * All values returned are context USED (low % = fresh session); codex's
 * "N% left" is remaining, so it's inverted to 100 - N.
 */
export function formatContextUsageLine(context: number, tokenRatio: TokenContextRatio | null = null): string {
  const rounded = Math.round(context);
  const localized = t("ctx.used", rounded);
  return tokenRatio
    ? localized.replace(`${rounded}%`, `${tokenRatio.usedLabel} / ${tokenRatio.totalLabel} (${rounded}%)`)
    : localized;
}

/** Claude Code statusline.json context used % (null if missing / unreadable). */
export function readStatuslineContextPct(dataDir: string, instanceName: string): number | null {
  return measureSyncWork("topic.readStatuslineContextPct", () => readStatuslineContextPctSync(dataDir, instanceName));
}
function readStatuslineContextPctSync(dataDir: string, instanceName: string): number | null {
  return statuslineContextPct(readStatuslineJson(dataDir, instanceName));
}
/**
 * #1956 step 3: an instance's statusline.json, parsed — undefined when there is none or it is not JSON. A caller that
 * needs several of its fields reads it once (the fleet's status read it three times per instance per build).
 */
export function readStatuslineJson(dataDir: string, instanceName: string): unknown {
  // One call: a missing file is the read's ENOENT (no existsSync first).
  try { return JSON.parse(readFileSync(join(dataDir, "instances", instanceName, "statusline.json"), "utf-8")); }
  catch { return undefined; }
}
const statuslineHeld = new Map<string, { id: string; value: unknown }>();
/**
 * S-351 (S-342 F2): readStatuslineJson for the fleet status build — parsed again only when the file changed (its inode,
 * size and change times), so a build of N instances is N stats, not N reads and parses. The value is shared: read only.
 */
export function readStatuslineJsonCached(dataDir: string, instanceName: string): unknown {
  const path = join(dataDir, "instances", instanceName, "statusline.json");
  let id: string;
  try { const st = statSync(path, { bigint: true }); id = `${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`; }
  catch { statuslineHeld.delete(path); return undefined; }
  const held = statuslineHeld.get(path);
  if (held && held.id === id) return held.value;
  const value = readStatuslineJson(dataDir, instanceName);
  statuslineHeld.set(path, { id, value });
  return value;
}
/** The context percentage a parsed statusline reports (readStatuslineContextPct's rule). */
export function statuslineContextPct(data: unknown): number | null {
  try { return clampContextPercent((data as { context_window?: { used_percentage?: unknown } } | null | undefined)?.context_window?.used_percentage); }
  catch { return null; }
}

/**
 * Claude Code's statusline payload reports the model that actually served the
 * current session. This can differ from fleet.yaml after the CLI rejects a
 * plan-gated model and keeps using its previous/default model.
 */
export function readStatuslineModel(dataDir: string, instanceName: string): string | null {
  return measureSyncWork("topic.readStatuslineModel", () => readStatuslineModelSync(dataDir, instanceName));
}
function readStatuslineModelSync(dataDir: string, instanceName: string): string | null {
  return statuslineModel(readStatuslineJson(dataDir, instanceName));
}
/**
 * M-4466: the reasoning effort a parsed Claude Code statusline reports in use (`effort.level`, e.g. "high"), or null.
 * Claude Code writes it whether or not an effort was set, so with none set it is the level the CLI chose itself.
 */
export function statuslineEffort(data: unknown): string | null {
  try {
    const level = (data as { effort?: { level?: unknown } } | null | undefined)?.effort?.level;
    if (typeof level !== "string") return null;
    const word = level.trim().toLowerCase();
    return /^[a-z][a-z0-9-]{0,15}$/.test(word) ? word : null;
  } catch {
    return null;
  }
}
/** The model a parsed statusline reports (readStatuslineModel's rule). */
export function statuslineModel(data: unknown): string | null {
  try {
    const model = (data as { model?: { id?: unknown; display_name?: unknown } } | null | undefined)?.model;
    const id = typeof model?.id === "string" ? model.id.trim() : "";
    const displayName = typeof model?.display_name === "string" ? model.display_name.trim() : "";
    if (displayName && id && displayName !== id) return `${displayName} (${id})`;
    return id || displayName || null;
  } catch {
    return null;
  }
}

/** Live-pane scrape used by /ctx, /status Ctx, and /view sidebar. */
export function scrapePaneContext(
  instanceName: string,
  backend: string,
): { context: number | null; tokenRatio: TokenContextRatio | null } {
  try {
    // Scrollback (-S -60) so a recent footer/statusline is kept even mid-output.
    const baseArgs = ["capture-pane", "-t", `${getTmuxSessionName()}:${instanceName}`, "-p", "-S", "-60"];
    const tmuxArgs = tmuxArgsFor(baseArgs);
    const pane = measureSyncWork("topic.scrapePaneContext", () => execFileSync(tmuxBinary(), tmuxArgs, {
      ...tmuxEnvOption(),
      encoding: "utf-8",
      timeout: 2000,
      stdio: ["pipe", "pipe", "pipe"],
    }));
    if (backend === "muse") return { context: parseMuseContextPercent(pane), tokenRatio: null };
    const tokenRatio = backend === "grok" ? parseTokenContextRatio(pane) : null;
    const context = tokenRatio?.percentage ?? parseContextPercent(pane);
    return { context, tokenRatio };
  } catch {
    return { context: null, tokenRatio: null };
  }
}

const paneContextCache = new PaneContextCache();

/** Forget a deleted instance and revoke any outstanding refresh for its old pane. */
export function forgetInstanceContext(instanceName: string): void {
  paneContextCache.forget(instanceName);
}

/**
 * Shared context percentage for /ctx, /status and View, using the same pane parsers.
 * Claude Code prefers its authoritative statusline.json.
 * Polled reads return cached values immediately and refresh through the captured
 * owner after the monotonic 8s interval. A missing pane owner returns unknown.
 * Explicit /ctx retains its synchronous authoritative read via bypassCache.
 */
export function resolveInstanceContext(
  dataDir: string,
  instanceName: string,
  backend: string,
  opts?: { bypassCache?: boolean; source?: import("./pane-context-cache.js").PaneContextSource | null; statusline?: unknown;
    /** What the instance itself reports (an ACP agent has no screen to read): used as it is, before anything else is tried. */
    reported?: { context: number; tokenRatio: TokenContextRatio | null } | null },
): { context: number | null; tokenRatio: TokenContextRatio | null } {
  if (opts?.reported) return opts.reported;
  if (backend === "claude-code") {
    // #1956: a caller that already read the statusline passes it (`statusline` present, even undefined: no file).
    const fromFile = opts && "statusline" in opts ? statuslineContextPct(opts.statusline) : readStatuslineContextPct(dataDir, instanceName);
    if (fromFile != null) return { context: fromFile, tokenRatio: null };
  }

  if (opts?.bypassCache) {
    const scraped = scrapePaneContext(instanceName, backend);
    paneContextCache.record(dataDir, instanceName, backend, scraped, opts.source);
    return scraped;
  }

  return paneContextCache.resolve(dataDir, instanceName, backend, opts?.source);
}

const PROFILE_RE = /^\/profile(?:@\w+)?(?:\s+([\s\S]*))?$/;
const RESTART_RE = /^\/restart(?:@[A-Za-z0-9_]*)?(?:\s+(.*))?$/i;
const LEGACY_INSTALL_RE = /^\/install[-_]cli(?:@\S+)?(?:\s+([\s\S]*))?$/;
const VISIBILITY_RE = /^\/visibility(?:@\S+)?(?:\s+([\s\S]*))?$/i;
/** `/update`, `/update@bot`, and the same with a trailing `now`. `/update nowhere` is the agent's text. */
const UPDATE_RE = /^\/update(?:@\S+)?(?:\s+now)?$/i;
/** `/name` or `/name@bot`. */
const bare = (name: string) => (text: string) => text === `/${name}` || text.startsWith(`/${name}@`);
/** `/name`, `/name@bot`, or `/name <args>`. */
const withArgs = (name: string) => (text: string) => bare(name)(text) || text.startsWith(`/${name} `);
type TypedForms = ReadonlyArray<readonly [string, (text: string, source: string | undefined) => boolean]>;

/**
 * The typed forms each dispatcher runs, in its order. The one recognizer for both the command-table gate and the
 * dispatch (#1399 review): a form no handler runs (`/STATUS`, `/status report`, `/pause one two`) is text for the
 * agent, and the table never answers it either.
 */
const GENERAL_FORMS: TypedForms = [
  ["profile", (text, source) => source === "telegram" && PROFILE_RE.test(text)],
  ["status", bare("status")],
  ["restart", text => RESTART_RE.test(text)],
  ["sysinfo", text => bare("sysinfo")(text) || text === "/sys-info" || text === "/sys_info"],
  ["doctor", bare("doctor")],
  ["usage", bare("usage")],
  ["tips", withArgs("tips")],
  ["login", withArgs("login")],
  ["install-cli", text => LEGACY_INSTALL_RE.test(text)],
  ["update", text => UPDATE_RE.test(text.trim())],
  // #1569: /web is the same command — recognized here as /dashboard, so the gate, refusals and handler are one path.
  ["dashboard", text => withArgs("dashboard")(text) || withArgs("web")(text)],
  ["visibility", text => VISIBILITY_RE.test(text)],
];
const INSTANCE_FORMS: TypedForms = [
  ["tips", withArgs("tips")],
  ["pause", text => parsePauseWakeCommand(text)?.action === "pause"],
  ["wake", text => parsePauseWakeCommand(text)?.action === "wake"],
  ["collab", bare("collab")],
  ["effort", withArgs("effort")],
  ["model", withArgs("model")],
  ["backend", withArgs("backend")],
  ["compact", text => parseCompactCommand(text) !== null],
  ["steer", withArgs("steer")],
  ["btw", withArgs("btw")],
  ["clear", bare("clear")],
  ["cancel", bare("cancel")],
  ["save", withArgs("save")],
  ["raw", text => text === "/raw" || text.startsWith("/raw ")],
  ["ctx", bare("ctx")],
];
const typedCommand = (forms: TypedForms, text: string, source: string | undefined): string | undefined =>
  forms.find(([, matches]) => matches(text, source))?.[0];
/** A typed name that is another spelling of a command-table entry. */
const TELEGRAM_COMMAND_ALIASES: Readonly<Record<string, string>> = { "install-cli": "login" };

/** A Telegram menu: locks from the command table's Telegram column (#1177), descriptions from the locale. */
const menuCommands = (which: TelegramMenu): Array<{ command: string; description: string }> => telegramMenu(which).map(({ name, lock, argHint }) => ({
  command: name,
  description: lock + t(`slash.${name}`) + (argHint ? ` ${t(argHint)}` : ""),
}));
/** #2870: an id Telegram can take as a chat id (a user's private chat, or a group): an integer of at most 16 digits. */
const isTelegramChatId = (id: string): boolean => /^-?\d{1,16}$/.test(id) && Number.isSafeInteger(Number(id));

/** What follows a typed `/web` (or `/dashboard`): "" to sign in, "revoke" to sign out. */
const webArg = (msg: InboundMessage): string =>
  (msg.text ?? "").trim().replace(/^\/(?:dashboard|web)(?:@\S+)?/i, "").trim().toLowerCase();

export class TopicCommands {
  constructor(private ctx: ExecutionFleetContext) {}

  /** Get the adapter that should reply to a given inbound message */
  /**
   * #754: who may run a typed Telegram command is decided by the command table — the same rule a Discord slash
   * command goes through (`decideCommand`), here with its Telegram column — before any handler runs. `msg.adapterId`
   * is the topic's owning adapter (ownedCopy), so the admin it asks about is that bot's. A command the table does not
   * know (`/raw`) or does not handle here (a passthrough cell) is left to the handlers below. `command` is what the
   * dispatcher recognized (GENERAL_FORMS / INSTANCE_FORMS), so the table judges exactly what would run.
   *
   * Synchronous on purpose (#1399 review): the decision, the handler's own checks and the command's effect run in one
   * stretch, so the instance cannot be rebound to another bot between the check and the act. The refusal, if any.
   */
  private tableRefusal(msg: InboundMessage, command: string | undefined, scope: "general" | "fleet"): [string, ...unknown[]] | null {
    const spec = command ? commandSpec(TELEGRAM_COMMAND_ALIASES[command] ?? command) : undefined;
    if (!spec) return null;
    const fleetAdmin = (): "ok" | "disabled" | "denied" => this.ctx.isFleetAdmin(msg.userId, msg.adapterId) || (spec.name === "dashboard" && this.webAdmin(msg)) ? "ok"
      : this.ctx.hasFleetAdmins && !this.ctx.hasFleetAdmins(msg.adapterId) ? "disabled" : "denied";
    const decision = decideCommand(spec, scope, {
      fleetAdmin,
      // In a fleet topic the channel's own admin IS the owning bot's fleet admin.
      channelAdmin: () => fleetAdmin() === "ok",
      classicAdmin: () => false,
    }, "telegram");
    if (decision.allow || "passthrough" in decision) return null;
    // A command off for want of fleet admins names where they go (`{0}` in its disabled reply).
    if (decision.reply === spec.disabled) return [...decision.reply, this.adminListKey(msg.adapterId)] as [string, ...unknown[]];
    return decision.reply as [string, ...unknown[]];
  }

  /** M-5956: a plain `/web` signs the person in, whichever of the fleet's bots of that chat app they asked (webAskAdmin). */
  private webAdmin(msg: InboundMessage): boolean {
    return !!msg.adapterId && !!this.ctx.webAskAdmin?.(msg.userId, msg.adapterId, webArg(msg));
  }

  /** Where the adapter's fleet-admin list is in fleet.yaml (the fleet's answer; a bare key without it). */
  private adminListKey(adapterId?: string): string {
    return this.ctx.adminListKey?.(adapterId) ?? "access.allowed_users";
  }

  private async sendRefusal(msg: InboundMessage, [key, ...args]: [string, ...unknown[]]): Promise<void> {
    const adapter = this.getReplyAdapter(msg);
    if (!adapter) return;
    // #1990: a refusal that sends the person to General links to it.
    const text = t(key, ...(args as never[])) + (GENERAL_POINTING_REFUSALS.has(key) ? placeSuffix({ kind: "general" }, "General") : "");
    const out = this.placed(msg, text);
    await adapter.sendText(msg.chatId, out.text, out.opts).catch(() => {});
  }

  /** #1990: a reply in the message's own chat, its place tokens rendered for the world it came from. */
  private placed(msg: InboundMessage, text: string): { text: string; opts?: SendOpts } {
    return this.ctx.renderPlaces?.(msg.adapterId, text, { threadId: msg.threadId }) ?? { text, opts: { threadId: msg.threadId } };
  }

  private getReplyAdapter(msg: InboundMessage): ChannelAdapter | null {
    if (msg.adapterId && this.ctx.adapters) {
      return this.ctx.adapters.get(msg.adapterId) ?? this.ctx.adapter;
    }
    return this.ctx.adapter;
  }

  /**
   * #1346: keep only the owning adapter's copy. When several bots share a
   * guild they each receive the same message; the copy that wins the
   * cross-adapter dedup race is arbitrary, so commands must not follow the
   * receiver. A non-owner copy runs no command and answers nothing (null) —
   * the message falls through to normal delivery, which canonicalizes
   * routing to the owner. Replies and permission checks below then use the
   * owner automatically. Without an instance (or owner info) there is
   * nothing to judge by and the copy proceeds as before.
   */
  private ownedCopy(msg: InboundMessage, instanceName?: string): InboundMessage | null {
    if (!instanceName) return msg;
    const owner = this.ctx.getInstanceAdapterId?.(instanceName);
    if (!msg.adapterId || !owner || msg.adapterId === owner) {
      return !msg.adapterId && owner ? { ...msg, adapterId: owner } : msg;
    }
    return null;
  }

  /** Parse and dispatch commands from the General topic */
  async handleGeneralCommand(msg: InboundMessage, instanceName?: string): Promise<boolean> {
    const owned = this.ownedCopy(msg, instanceName);
    if (!owned) return false;
    msg = owned;
    const text = msg.text?.trim();
    if (!text) return false;
    const command = typedCommand(GENERAL_FORMS, text, msg.source);
    if (command === "dashboard" && this.ctx.isGuestWebAsk?.(msg.adapterId, msg.userId, webArg(msg))) {
      await this.noteDeprecatedDashboard(msg);
      return this.guestWeb(msg);
    }
    // #2359: a removed leftover answers with a pointer, not /login's admin gate.
    if (command === "install-cli") {
      const adapter = this.getReplyAdapter(msg);
      if (adapter) await adapter.sendText(msg.chatId, t("login.install_cli_moved"), { threadId: msg.threadId }).catch(() => {});
      return true;
    }
    const refusal = this.tableRefusal(msg, command, "general");
    if (refusal) { await this.sendRefusal(msg, refusal); return true; }

    if (command === "profile") {
      await this.ctx.runProfileCommand?.(msg, text.match(PROFILE_RE)![1]?.trim());
      return true;
    }

    if (command === "status") {
      await this.handleStatusCommand(msg);
      return true;
    }

    if (command === "restart") {
      const mode = text.match(RESTART_RE)![1]?.trim().toLowerCase();
      await this.handleRestartCommand(msg, mode);
      return true;
    }

    if (command === "sysinfo") {
      await this.handleSysInfoCommand(msg);
      return true;
    }

    if (command === "doctor") {
      await this.handleDoctorCommand(msg);
      return true;
    }

    if (command === "usage") {
      await this.handleUsageCommand(msg);
      return true;
    }

    if (command === "tips") {
      await this.handleTipsCommand(msg);
      return true;
    }

    if (command === "login") {
      await this.handleLoginCommand(msg);
      return true;
    }

    if (command === "update") {
      await this.handleUpdateCommand(msg);
      return true;
    }

    if (command === "dashboard") {
      await this.noteDeprecatedDashboard(msg);
      await this.handleDashboardCommand(msg);
      return true;
    }

    if (command === "visibility") {
      await this.handleVisibilityCommand(msg, text.match(VISIBILITY_RE)![1] ?? "");
      return true;
    }

    return false;
  }

  /**
   * General's action-first menu. The click owns private issuance; no URL or code exists in this copy.
   */
  getDashboardMenuText(): string {
    const access = this.ctx.getDashboardAccess?.();
    return access?.ready && access.token ? t("dashboard.menu_instruction") : t("dashboard.starting");
  }

  /**
   * Pure, secret-free dashboard/menu copy. Issuance belongs to the private
   * delivery action; rendering or previewing this text cannot retire a code.
   */
  getDashboardText(_htmlSpoiler = false, showRemoteHint = true): string {
    const port = this.ctx.fleetConfig?.health_port ?? 19280;
    const host = (this.ctx.fleetConfig as { hostname?: string } | null | undefined)?.hostname || "localhost";
    const access = this.ctx.getDashboardAccess?.();
    if (!access?.ready || !access.token) return t("dashboard.starting");
    const base = `http://${host}:${port}`;
    return [
      t("dashboard.title"),
      "",
      t("dashboard.signin", base),
      "",
      `• View:      ${base}/view`,
      `• Dashboard: ${base}/ui`,
      `• Settings:  ${base}/settings`,
      "",
      t("dashboard.code_help"),
      // #1366: a loopback address does not open on a phone — say where the way in is documented.
      ...(showRemoteHint && (LOOPBACK_HOST_NAMES.includes(host.toLowerCase()) || host === "::1") ? ["", t("dashboard.remote_hint", WEB_REMOTE_DOCS_URL)] : []),
    ].join("\n");
  }

  /**
   * #1920 step 4: a non-admin's typed `/web` while guest sign-in is on — in General or any topic of the fleet (the
   * table keeps /web for fleet admins, so this runs before it). The code goes by DM; only a short line is posted here.
   */
  private async guestWeb(msg: InboundMessage): Promise<boolean> {
    const adapter = this.getReplyAdapter(msg);
    if (!adapter || !msg.adapterId || !this.ctx.guestWebCommand) return false;
    const arg = webArg(msg);
    return this.ctx.guestWebCommand({ adapterId: msg.adapterId, userId: msg.userId, username: msg.username, arg,
      replyHere: text => adapter.sendText(msg.chatId, text, { threadId: msg.threadId }) });
  }

  /** #2359: typed `/dashboard` (not `/web`) still runs, after a one-line deprecation notice. */
  private invokedDeprecatedDashboard(msg: InboundMessage): boolean {
    return /^\/dashboard(?:@\S+)?(?:\s|$)/i.test((msg.text ?? "").trim());
  }

  private async noteDeprecatedDashboard(msg: InboundMessage): Promise<void> {
    if (!this.invokedDeprecatedDashboard(msg)) return;
    const adapter = this.getReplyAdapter(msg);
    if (adapter) await adapter.sendText(msg.chatId, t("dashboard.deprecated"), { threadId: msg.threadId }).catch(() => {});
  }

  /**
   * /dashboard (TG): admin-only menu in General; codes are sent privately.
   * `/dashboard revoke` also closes the public link and signs browsers out.
   */
  private async handleDashboardCommand(msg: InboundMessage): Promise<void> {
    const adapter = this.getReplyAdapter(msg);
    if (!adapter) return;
    const chatId = msg.chatId;
    const threadId = msg.threadId;
    // An empty list means the command is off, unless a sibling bot lists this person (webAdmin).
    const listed = this.webAdmin(msg);
    if (!listed && !this.ctx.hasFleetAdmins(msg.adapterId)) { await adapter.sendText(chatId, t("dashboard.disabled", this.adminListKey(msg.adapterId)), { threadId }); return; }
    if (!listed && !this.ctx.isFleetAdmin(msg.userId, msg.adapterId)) { await adapter.sendText(chatId, t("not_authorized"), { threadId }); return; }

    const arg = webArg(msg);
    if (arg === "revoke") {
      const result = this.ctx.revokeWebSessions?.() ?? { count: 0, durable: true };
      // Not durable: they are signed out now, but a restart may bring them back — say so, never "done".
      await adapter.sendText(chatId, result.durable ? t("dashboard.revoked", result.count) : t("dashboard.revoked_not_durable", result.count), { threadId });
      return;
    }

    if (msg.source === "telegram") await this.ctx.dashboardMenu?.(msg);
    else await adapter.sendText(chatId, this.getDashboardText(), { threadId });
  }

  /** Handle /ctx or /compact in any instance topic — returns true if handled */
  async handleInstanceCommand(msg: InboundMessage, instanceName: string): Promise<boolean> {
    const owned = this.ownedCopy(msg, instanceName);
    if (!owned) return false;
    msg = owned;
    const text = msg.text?.trim();
    if (!text) return false;
    const inGeneral = !!this.ctx.fleetConfig?.instances[instanceName]?.general_topic;
    // A General command typed in an instance topic is recognized too, in its General forms only: the table points it
    // to General (#1148) instead of handing it to the agent. No branch below runs it.
    const command = typedCommand(INSTANCE_FORMS, text, msg.source)
      ?? (inGeneral ? undefined : typedCommand(GENERAL_FORMS, text, msg.source));
    if (command === "dashboard" && this.ctx.isGuestWebAsk?.(msg.adapterId, msg.userId, webArg(msg))) {
      await this.noteDeprecatedDashboard(msg);
      return this.guestWeb(msg);
    }
    const refusal = this.tableRefusal(msg, command, inGeneral ? "general" : "fleet");
    if (refusal) { await this.sendRefusal(msg, refusal); return true; }

    // Tips are informational and should appear where requested, including a
    // worker topic. This also keeps Telegram text commands aligned with
    // Discord's channel-local slash-command behavior.
    if (command === "tips") {
      await this.handleTipsCommand(msg);
      return true;
    }

    if (command === "pause" || command === "wake") {
      const pauseWake = parsePauseWakeCommand(text)!;
      const adapter = this.getReplyAdapter(msg);
      if (!adapter) return false;
      if (!this.ctx.isFleetAdmin(msg.userId, msg.adapterId)) {
        await adapter.sendText(msg.chatId, t("permission.denied"), { threadId: msg.threadId });
        return true;
      }

      const isGeneral = inGeneral;
      if (isGeneral && !pauseWake.instance) {
        await adapter.sendText(msg.chatId, t(`${pauseWake.action}.usage`), { threadId: msg.threadId });
        return true;
      }
      const target = isGeneral ? pauseWake.instance! : instanceName;
      if (!this.ctx.fleetConfig?.instances[target]) {
        await adapter.sendText(msg.chatId, t("instance.not_found", target), { threadId: msg.threadId });
        return true;
      }
      // #754 audit: a General speaks for its own bot's instances only — an admin of this bot is not one of another's.
      if (isGeneral && this.ctx.getInstanceAdapterId && this.ctx.getInstanceAdapterId(target) !== msg.adapterId) {
        await adapter.sendText(msg.chatId, t("instance.other_bot", target), { threadId: msg.threadId });
        return true;
      }
      if (pauseWake.action === "pause" && isGeneralInstance(this.ctx.fleetConfig, target)) {
        await adapter.sendText(msg.chatId, t("general.pause_forbidden"), { threadId: msg.threadId });
        return true;
      }
      await adapter.sendText(msg.chatId, await this.runPauseWake(target, pauseWake.action), { threadId: msg.threadId });
      return true;
    }

    if (command === "collab") {
      const adapter = this.getReplyAdapter(msg);
      if (!adapter) return false;
      // Channel-admin, as the Discord slash command (#754 audit): it changes how the instance is reached.
      if (!this.ctx.isFleetAdmin(msg.userId, msg.adapterId)) {
        await adapter.sendText(msg.chatId, t("permission.denied"), { threadId: msg.threadId });
        return true;
      }
      const isCollab = this.ctx.toggleFleetCollab(instanceName);
      await adapter.sendText(msg.chatId, isCollab
        ? t("collab.on")
        : t("collab.off"),
        { threadId: msg.threadId });
      return true;
    }

    if (command === "effort") {
      const adapter = this.getReplyAdapter(msg);
      if (!adapter) return false;
      if (!this.ctx.isFleetAdmin(msg.userId, msg.adapterId)) {
        await adapter.sendText(msg.chatId, t("permission.denied"), { threadId: msg.threadId });
        return true;
      }
      const level = text.replace(/^\/effort(@\S+)?/, "").trim();
      if (level) {
        const reply = await this.ctx.applyEffort?.(instanceName, level)
          ?? t("effort.unsupported", this.effectiveBackend(instanceName));
        await adapter.sendText(msg.chatId, reply, { threadId: msg.threadId });
      } else if (this.ctx.promptEffortMenu) {
        // No arg → inline keyboard menu (TG), same shape as /model.
        const fallback = await this.ctx.promptEffortMenu(
          instanceName, msg.userId, msg.threadId ?? msg.chatId, adapter, msg.chatId, msg.threadId, msg.adapterId,
        );
        if (fallback) await adapter.sendText(msg.chatId, fallback, { threadId: msg.threadId });
      }
      return true;
    }

    if (command === "model") {
      const adapter = this.getReplyAdapter(msg);
      if (!adapter) return false;
      if (!this.ctx.isFleetAdmin(msg.userId, msg.adapterId)) {
        await adapter.sendText(msg.chatId, t("permission.denied"), { threadId: msg.threadId });
        return true;
      }
      const name = text.replace(/^\/model(@\S+)?/, "").trim();
      if (name) {
        const reply = await this.ctx.applyModel(instanceName, name);
        await adapter.sendText(msg.chatId, reply, { threadId: msg.threadId });
      } else if (this.ctx.promptModelMenu) {
        // No arg → inline keyboard menu (TG)
        const fallback = await this.ctx.promptModelMenu(
          instanceName, msg.userId, msg.threadId ?? msg.chatId, adapter, msg.chatId, msg.threadId, msg.adapterId,
        );
        if (fallback) await adapter.sendText(msg.chatId, fallback, { threadId: msg.threadId });
      } else {
        await adapter.sendText(msg.chatId, t("model.usage"), { threadId: msg.threadId });
      }
      return true;
    }

    if (command === "backend") {
      const adapter = this.getReplyAdapter(msg);
      if (!adapter) return false;
      // #1806: the same gate as /model.
      if (!this.ctx.isFleetAdmin(msg.userId, msg.adapterId)) {
        await adapter.sendText(msg.chatId, t("permission.denied"), { threadId: msg.threadId });
        return true;
      }
      if (this.ctx.runBackendCommand) {
        await this.ctx.runBackendCommand(instanceName, text, msg.userId, msg.threadId ?? msg.chatId, adapter, msg.chatId, msg.threadId, msg.adapterId);
      } else {
        await adapter.sendText(msg.chatId, t("backend.usage"), { threadId: msg.threadId });
      }
      return true;
    }

    if (command === "compact") {
      const compact = parseCompactCommand(text)!;
      const adapter = this.getReplyAdapter(msg);
      if (!adapter) return false;
      // Channel-admin, as the Discord slash command (#754 audit): it rewrites the instance's context.
      if (!this.ctx.isFleetAdmin(msg.userId, msg.adapterId)) {
        await adapter.sendText(msg.chatId, t("permission.denied"), { threadId: msg.threadId });
        return true;
      }
      const result = await this.sendCompact(instanceName, compact.instructions);
      await adapter.sendText(msg.chatId, result, { threadId: msg.threadId });
      return true;
    }

    if (command === "steer") {
      const adapter = this.getReplyAdapter(msg);
      if (!adapter) return false;
      // Deliberately NOT admin-gated: anyone who can speak in this topic can
      // already send the instance a message; /steer only changes WHEN it lands
      // (mid-turn instead of after), and it goes through the full [user:]
      // formatting — unlike /raw, which bypasses it and is gated.
      const content = text.replace(/^\/steer(@\S+)?/, "").trim();
      if (!content) {
        await adapter.sendText(msg.chatId, t("steer.usage"), { threadId: msg.threadId });
        return true;
      }
      const result = this.sendSteer(instanceName, content, msg);
      await adapter.sendText(msg.chatId, result, { threadId: msg.threadId });
      return true;
    }

    if (command === "btw") {
      const adapter = this.getReplyAdapter(msg);
      if (!adapter) return false;
      // Like /steer, /btw is not admin-gated: anyone who can send the agent a
      // normal message may ask a side question. Claude owns the isolation from
      // the active turn; AgEnD only submits its native command immediately.
      const content = text.replace(/^\/btw(@\S+)?/, "").trim();
      if (!content) {
        await adapter.sendText(msg.chatId, t("btw.usage"), { threadId: msg.threadId });
        return true;
      }
      const result = this.sendBtw(instanceName, content, msg);
      await adapter.sendText(msg.chatId, result, { threadId: msg.threadId });
      return true;
    }

    if (command === "clear") {
      const adapter = this.getReplyAdapter(msg);
      if (!adapter) return false;
      if (!this.ctx.isFleetAdmin(msg.userId, msg.adapterId)) {
        await adapter.sendText(msg.chatId, t("permission.denied"), { threadId: msg.threadId });
        return true;
      }
      if (!this.ctx.promptClearConfirmation) {
        await adapter.sendText(msg.chatId, t("clear.prompt_unavailable"), { threadId: msg.threadId });
        return true;
      }
      const fallback = await this.ctx.promptClearConfirmation(
        instanceName,
        msg.threadId ?? msg.chatId,
        adapter,
        msg.chatId,
        msg.threadId,
      );
      if (fallback) await adapter.sendText(msg.chatId, fallback, { threadId: msg.threadId });
      return true;
    }

    if (command === "cancel") {
      const adapter = this.getReplyAdapter(msg);
      if (!adapter) return false;
      const ok = this.ctx.cancelInstance(instanceName);
      await adapter.sendText(msg.chatId, ok ? t("cancel.sent", instanceName) : t("cancel.not_running", instanceName), { threadId: msg.threadId });
      return true;
    }

    if (command === "save") {
      const adapter = this.getReplyAdapter(msg);
      if (!adapter) return false;
      // Channel-admin, as the Discord slash command (#754 audit): it writes a file in the instance's directory.
      if (!this.ctx.isFleetAdmin(msg.userId, msg.adapterId)) {
        await adapter.sendText(msg.chatId, t("permission.denied"), { threadId: msg.threadId });
        return true;
      }
      const filename = parseSaveFilename(text);
      if (!filename) {
        await adapter.sendText(msg.chatId, t("save.usage"), { threadId: msg.threadId });
        return true;
      }
      if (!SAVE_FILENAME_RE.test(filename)) {
        await adapter.sendText(msg.chatId, t("filename.invalid"), { threadId: msg.threadId });
        return true;
      }
      const result = await this.sendSave(instanceName, filename);
      await adapter.sendText(msg.chatId, result, { threadId: msg.threadId });
      return true;
    }

    // `/raw <text>` is pasted into the CLI as typed, with no [user:] envelope (daemon.ts): it is CLI input, so only
    // the owning bot's fleet admin may send it (#754 audit). An admin's falls through to delivery unchanged.
    if (command === "raw") {
      const adapter = this.getReplyAdapter(msg);
      if (!this.ctx.isFleetAdmin(msg.userId, msg.adapterId)) {
        if (adapter) await adapter.sendText(msg.chatId, t("permission.denied"), { threadId: msg.threadId });
        return true;
      }
      // An ACP agent has no terminal to type into: `/raw` would reach it as a question.
      if (this.runsAcp(instanceName)) {
        if (adapter) await adapter.sendText(msg.chatId, t("acp.unsupported_command", "/raw", instanceName), { threadId: msg.threadId });
        return true;
      }
      return false;
    }

    if (command !== "ctx") return false;

    const adapter = this.getReplyAdapter(msg);
    if (!adapter) return false;

    const reply = await this.getCtxText(instanceName);
    await adapter.sendText(msg.chatId, reply, { threadId: msg.threadId });
    return true;
  }

  async runPauseWake(instanceName: string, action: "pause" | "wake"): Promise<string> {
    if (action === "pause" && isGeneralInstance(this.ctx.fleetConfig, instanceName)) {
      return t("general.pause_forbidden");
    }
    try {
      const result = await this.ctx.changeInstancePauseState(instanceName, action);
      if (result === "not_idle") return t("pause.not_idle", instanceName);
      return t(result === "paused" ? "pause.success" : "wake.success", instanceName);
    } catch (err) {
      return t(`${action}.failed`, instanceName, (err as Error).message);
    }
  }

  private runsAcp(instanceName: string): boolean { return this.ctx.instanceRunsAcp?.(instanceName) === true; }

  /** Resolve the effective backend name for fleet or classic instances. */
  private effectiveBackend(instanceName: string): string {
    const classicBackend = this.ctx.classicChannels?.getChannelIdByInstance(instanceName)
      ? this.ctx.classicChannels.getBackendByInstance(instanceName, this.ctx.fleetConfig?.defaults?.backend)
      : undefined;
    return this.ctx.fleetConfig?.instances[instanceName]?.backend
      ?? classicBackend
      ?? this.ctx.fleetConfig?.defaults?.backend ?? "claude-code";
  }

  /** Get context usage text for an instance (shared by TG + DC) */
  async getCtxText(instanceName: string): Promise<string> {
    // Classic instances live in classicBot.yaml, not fleet.yaml → consult the
    // classic channel manager for those so we don't mis-report defaults.backend.
    const backend = this.effectiveBackend(instanceName);
    // Fresh scrape for /ctx (user is asking right now) — bypass short cache.
    const { context, tokenRatio } = resolveInstanceContext(
      this.ctx.dataDir,
      instanceName,
      backend,
      { bypassCache: true, source: this.ctx.getPaneContextSource?.(instanceName), reported: this.ctx.reportedContext?.(instanceName) },
    );
    const contextLine = context == null ? null : formatContextUsageLine(context, tokenRatio);
    // Effective model (resolves per-instance → fleet default → classic channel →
    // the CLI's own default) via the shared resolver, so /ctx and /model agree.
    const modelDisplay = backend === "claude-code"
      ? readStatuslineModel(this.ctx.dataDir, instanceName)
        ?? this.ctx.modelDisplayForInstance?.(instanceName)
      : this.ctx.modelDisplayForInstance?.(instanceName);
    const modelLine = modelDisplay ? `\n${t("ctx.model", modelDisplay)}` : "";
    const effortLine = this.effortLineFor(instanceName, backend);
    const autoPauseLine = this.autoPauseLineFor(instanceName);
    const pausedLine = (this.ctx.getInstanceStatus?.(instanceName) ?? "running") === "paused"
      ? `\n${t("ctx.paused")}`
      : "";
    return context != null
      ? `${contextLine}\n${t("ctx.backend", backend)}${modelLine}${effortLine}${autoPauseLine}${pausedLine}\n${t("ctx.instance", instanceName)}`
      : `${t("ctx.unavailable")}\n${t("ctx.backend", backend)}${modelLine}${effortLine}${autoPauseLine}${pausedLine}\n${t("ctx.instance", instanceName)}`;
  }

  /**
   * The `/ctx` effort line, or "" when there is nothing honest to say.
   *
   * Unlike the model, effort has no file the CLI writes back, so all we can show
   * is what we configured. That shapes every rule here:
   *
   * - Backends that take no effort setting say nothing.
   * - antigravity carries its effort in the model name itself, which `/ctx`
   *   already prints on the model line — repeating it would look like two
   *   separate settings.
   * - With no effort configured we print nothing rather than a placeholder, the
   *   same way an unknown model omits its line instead of showing a dash.
   * - A `runtime` backend (claude, grok) can be re-tuned inside its own TUI
   *   without telling us, so the value is labelled as the configured one. For a
   *   `restart` backend (kiro, codex) effort is a launch flag, so what we
   *   configured is what is running and no caveat is needed.
   */
  private effortLineFor(instanceName: string, backend: string): string {
    const strategy = this.ctx.effortStrategyFor?.(instanceName) ?? "unsupported";
    if (strategy === "unsupported") return "";
    if (backend === "antigravity" || backend === "agy") return "";
    const effort = this.ctx.resolveInstanceEffort?.(instanceName)?.effort;
    if (!effort) return "";
    return `\n${t(strategy === "runtime" ? "ctx.effort_configured" : "ctx.effort", effort)}`;
  }

  /**
   * The `/ctx` auto-pause line: effective value, both fleet-topic and Classic instances.
   *
   * Fleet-topic:   instance override → fleet defaults → 0 (disabled)
   * Classic:       classicChannels.getAutoPauseAfterByInstance → fleet defaults → 0
   *
   * Unit: auto_pause_after is already in minutes. 0 = disabled.
   */
  private autoPauseLineFor(instanceName: string): string {
    // General is the dispatcher — it must stay warm and is never auto-paused
    // regardless of the configured value (same rule as daemon.ts:1433).
    if (isGeneralInstance(this.ctx.fleetConfig, instanceName)) {
      return `\n${t("ctx.auto_pause_disabled")}`;
    }
    const fleetDefault = this.ctx.fleetConfig?.defaults?.auto_pause_after;
    let minutes: number | undefined;
    if (this.ctx.classicChannels?.getChannelIdByInstance(instanceName)) {
      // Classic instance: channel → classicBot defaults → fleet defaults
      minutes = this.ctx.classicChannels.getAutoPauseAfterByInstance?.(instanceName, fleetDefault) ?? fleetDefault ?? 0;
    } else {
      const config = this.ctx.fleetConfig?.instances[instanceName];
      minutes = subTopicOf(config) ? SUB_TOPIC_IDLE_PAUSE_MS / 60_000 : config?.auto_pause_after ?? fleetDefault ?? 0;
    }
    if (!minutes) return `\n${t("ctx.auto_pause_disabled")}`;
    return `\n${t("ctx.auto_pause", `${minutes}m`)}`;
  }

  /** Send the backend-appropriate compact command to an instance's tmux pane */
  async sendCompact(instanceName: string, instructions?: string): Promise<string> {
    return this.compactInstance(instanceName, instructions).text;
  }

  /**
   * sendCompact, saying whether the command was handed to the daemon (the web chat follows a sent one to its end,
   * board 003648ac). `notify` runs only when it is about to be handed over; its id rides along so the daemon says when
   * the command reached the pane (`raw_paste_written`). A write the IPC refuses is not sent.
   */
  compactInstance(instanceName: string, instructions?: string, notify?: () => string | null): { sent: boolean; text: string } {
    if (this.runsAcp(instanceName)) return { sent: false, text: t("acp.unsupported_command", "/compact", instanceName) };
    const ipc = this.ctx.instanceIpcClients.get(instanceName);
    if (ipc?.connected) {
      const classicBackend = this.ctx.classicChannels?.getChannelIdByInstance(instanceName)
        ? this.ctx.classicChannels.getBackendByInstance(instanceName, this.ctx.fleetConfig?.defaults?.backend)
        : undefined;
      const backend = this.ctx.fleetConfig?.instances[instanceName]?.backend
        ?? classicBackend
        ?? this.ctx.fleetConfig?.defaults?.backend ?? "claude-code";
      const agyVersion = backend === "antigravity" ? this.ctx.getBackendCliVersionSnapshot?.()?.antigravity?.version ?? null : null;
      const base = compactCommandForBackend(backend, agyVersion);
      if (base === null) return { sent: false, text: t("compact.unsupported_version", backend, agyVersion ?? "?", AGY_COMPACT_MIN_VERSION) };
      const custom = normalizeCompactInstructions(instructions);
      if (custom.length > COMPACT_INSTRUCTIONS_MAX) {
        // Refuse rather than cut: a truncated instruction is a different instruction.
        return { sent: false, text: t("compact.instructions_too_long", String(COMPACT_INSTRUCTIONS_MAX)) };
      }
      const id = notify?.() ?? this.ctx.compactFollowId?.(instanceName, backend) ?? null;   // M-4553: a report for any caller
      const paste = (content: string) => {
        const sent = ipc.send({ type: "raw_paste", content, context_reset: "compact", ...(id ? { notify_written: id } : {}) }) !== false;
        if (sent) this.ctx.onCompactSent?.(instanceName, backend, id);   // M-4553: followed up once its write is reported
        return sent;
      };
      if (!custom) {
        if (!paste(base)) return { sent: false, text: t("compact.not_connected") };
        return { sent: true, text: t("compact.sent", base) };
      }
      if (backendSupportsCompactInstructions(backend)) {
        if (!paste(`${base} ${custom}`)) return { sent: false, text: t("compact.not_connected") };
        return { sent: true, text: t("compact.sent_with_instructions", base) };
      }
      // Compact as asked, without the text, and say so — never send it (codex
      // would take it for a chat message) and never drop it unannounced.
      if (!paste(base)) return { sent: false, text: t("compact.not_connected") };
      return { sent: true, text: `${t("compact.sent", base)}\n${t("compact.instructions_ignored", backend)}` };
    }
    return { sent: false, text: t("compact.not_connected") };
  }

  /** Whether the instance backend exposes a verified full-reset command. */
  supportsClear(instanceName: string): boolean {
    if (this.runsAcp(instanceName)) return false;
    return clearCommandForBackend(this.effectiveBackend(instanceName)) !== null;
  }

  /**
   * Steer: interject a message into the instance's CURRENT turn. The daemon
   * pastes it into the busy CLI instead of queueing for idle (falling back to
   * the queue if the TUI swallows busy input — see Daemon.steerMessage).
   */
  /**
   * Backends whose TUI accepts a busy-pane paste as steering input,
   * live-verified: claude-code and codex buffer-then-submit at the turn
   * boundary, grok accepts it in its input line. kiro's legacy TUI swallows
   * the paste outright; its TUI front-ends steer, so kiro answers per launch
   * (#1405). opencode/antigravity are unverified — for those
   * the user gets an honest "not supported" instead of a silent queue
   * fallback that looks like a steer but behaves like a normal message.
   */
  sendSteer(
    instanceName: string,
    content: string,
    msg: Pick<InboundMessage, "chatId" | "messageId" | "username" | "userId" | "threadId" | "adapterId" | "source" | "humanOrigin" | "humanOriginalBody"> & { webGuest?: boolean },
    opts: { admin?: boolean } = {},
  ): string {
    const backend = this.effectiveBackend(instanceName);
    const acp = this.runsAcp(instanceName);
    const launchSupportsSteer = this.ctx.instanceLaunchSupportsSteer?.(instanceName);
    if (!acp && !instanceSupportsSteer(backend, launchSupportsSteer)) {
      // A backend that answers per launch (kiro, #1405) can steer, just not as this instance runs now.
      return launchSupportsSteer === false ? t("steer.unsupported_launch", backend) : t("steer.unsupported", backend);
    }
    const ipc = this.ctx.instanceIpcClients.get(instanceName);
    if (!ipc?.connected) return t("steer.not_connected");
    const isAdmin = opts.admin === true || this.ctx.humanOriginIsAdmin?.(msg.humanOrigin) === true;
    // #3731 review §4: in a restricted Classic room, non-admin steer is queued like a normal message rather than interjecting.
    const restrictedNonAdmin = !isAdmin && this.ctx.classicContactRestricted?.(instanceName) === true;
    const payload = {
      type: restrictedNonAdmin ? "fleet_inbound" : "steer",
      content,
      delivery_epoch: this.ctx.getDeliveryEpoch?.(instanceName) ?? undefined,
      meta: {
        chat_id: msg.chatId,
        message_id: msg.messageId ?? "",
        user: msg.username,
        user_id: msg.userId,
        thread_id: msg.threadId ?? "",
        adapter_id: msg.adapterId ?? "",
        source: msg.source,
        ...(msg.webGuest ? { web_guest: "1" } : {}),     // #2855: "[user:… via web (guest), id:…]", as /ui/send
      },
    };
    // Decided before the message is handed over (the runner's queue changes once it is): an ACP agent's running turn is cut short only for the
    // sender who started it or a fleet admin; anyone else's /steer waits in the queue and the reply says it could not interject.
    const mode = acp
      ? (restrictedNonAdmin
        ? (["working", "stuck"].includes(this.ctx.getInstanceExecutionState?.(instanceName) ?? "") ? "held" : "idle")
        : this.ctx.acpSteerMode?.(instanceName, payload.meta as Record<string, string>, isAdmin)
          ?? (["working", "stuck"].includes(this.ctx.getInstanceExecutionState?.(instanceName) ?? "") ? "held" : "idle"))
      : undefined;
    const sent = this.ctx.sendHumanControl
      ? this.ctx.sendHumanControl(instanceName, payload, msg.humanOrigin, msg.humanOriginalBody ?? content, { admin: isAdmin })
      : ipc.send(payload) !== false;
    if (!sent) return t("steer.not_connected");
    if (restrictedNonAdmin) return t("steer.queued_restricted", instanceName);
    if (!acp) return t("steer.sent", instanceName);
    return t(mode === "add" ? "steer.added_acp" : mode === "interrupt" ? "steer.interrupted_acp" : mode === "held" ? "steer.held_acp"
      : mode === "held_unverified" ? "steer.held_unverified_acp" : "steer.idle_acp", instanceName);
  }

  /** Ask a Claude Code side question without folding it into the active turn. */
  sendBtw(
    instanceName: string,
    content: string,
    msg: Pick<InboundMessage, "chatId" | "messageId" | "username" | "userId" | "threadId" | "adapterId" | "source" | "humanOrigin" | "humanOriginalBody"> & { webGuest?: boolean },
  ): string {
    const backend = this.effectiveBackend(instanceName);
    if (!BTW_SUPPORTED_BACKENDS.has(backend)) return t("btw.unsupported", backend);
    const ipc = this.ctx.instanceIpcClients.get(instanceName);
    if (!ipc?.connected) return t("btw.not_connected");
    const payload = {
      type: "btw",
      content,
      delivery_epoch: this.ctx.getDeliveryEpoch?.(instanceName) ?? undefined,
      meta: {
        chat_id: msg.chatId,
        message_id: msg.messageId ?? "",
        user: msg.username,
        user_id: msg.userId,
        thread_id: msg.threadId ?? "",
        adapter_id: msg.adapterId ?? "",
        source: msg.source,
        ...(msg.webGuest ? { web_guest: "1" } : {}),     // #2855: "[user:… via web (guest), id:…]", as /ui/send
      },
    };
    const sent = this.ctx.sendHumanControl
      ? this.ctx.sendHumanControl(instanceName, payload, msg.humanOrigin, msg.humanOriginalBody ?? content)
      : ipc.send(payload) !== false;
    if (!sent) return t("btw.not_connected");
    return t("btw.sent", instanceName);
  }

  /** Send the backend-appropriate full conversation reset through raw_paste. */
  async sendClear(instanceName: string): Promise<string> {
    return this.clearInstance(instanceName).text;
  }

  /** sendClear, saying whether the command was handed to the daemon (board 003648ac: the web chat's card then leaves). */
  clearInstance(instanceName: string): { sent: boolean; text: string } {
    if (this.runsAcp(instanceName)) return { sent: false, text: t("acp.unsupported_command", "/clear", instanceName) };
    const backend = this.effectiveBackend(instanceName);
    const cmd = clearCommandForBackend(backend);
    if (!cmd) return { sent: false, text: t("clear.unsupported") };

    const ipc = this.ctx.instanceIpcClients.get(instanceName);
    if (ipc?.connected) {
      const sent = ipc.send({
        type: "raw_paste",
        content: cmd,
        context_reset: "clear",
        ...(backend === "kiro-cli" ? { confirm_clear: true } : {}),
      }) !== false;
      return sent ? { sent: true, text: t("clear.sent", cmd) } : { sent: false, text: t("clear.not_connected") };
    }
    return { sent: false, text: t("clear.not_connected") };
  }

  /** Send a backend-appropriate session-save command to a fleet-topic instance. */
  async sendSave(instanceName: string, filename: string): Promise<string> {
    if (this.runsAcp(instanceName)) return t("acp.unsupported_command", "/save", instanceName);
    const classicBackend = this.ctx.classicChannels?.getChannelIdByInstance(instanceName)
      ? this.ctx.classicChannels.getBackendByInstance(instanceName, this.ctx.fleetConfig?.defaults?.backend)
      : undefined;
    const backend = this.ctx.fleetConfig?.instances[instanceName]?.backend
      ?? classicBackend
      ?? this.ctx.fleetConfig?.defaults?.backend ?? "claude-code";
    const cmd = saveCommandForBackend(backend, filename);
    if (!cmd) return t("save.unsupported");
    const ipc = this.ctx.instanceIpcClients.get(instanceName);
    if (ipc?.connected) {
      ipc.send({ type: "raw_paste", content: cmd });
      return t("save.sent", cmd, instanceName);
    }
    return t("save.not_connected");
  }

  private async handleRestartCommand(msg: InboundMessage, mode?: string): Promise<void> {
    const adapter = this.getReplyAdapter(msg);
    if (!adapter) return;
    const chatId = msg.chatId;
    const threadId = msg.threadId;

    if (!this.ctx.isFleetAdmin(msg.userId, msg.adapterId)) {
      await adapter.sendText(chatId, t("not_authorized"), { threadId });
      return;
    }

    if (mode && mode !== "full") {
      await adapter.sendText(chatId, t("restart.usage"), { threadId });
      return;
    }

    recordInternalRequest(this.ctx.dataDir, "restart", `command /restart ${mode ?? "graceful"} by ${msg.adapterId}:${msg.userId}`);
    if (mode !== "full") {
      await adapter.sendText(chatId, t("restart.graceful"), { threadId });
      process.kill(process.pid, "SIGUSR2");
      return;
    }

    const sent = await adapter.sendText(chatId, t("restart.full_preparing"), { threadId, editable: true });
    if (!this.ctx.requestFullRestart) {
      await adapter.editMessage(sent.chatId, sent.messageId, t("restart.full_launch_failed"), sent.threadId)
        .catch(() => { /* production FleetManager always supplies the reload bridge */ });
      return;
    }
    await this.ctx.requestFullRestart(adapter, sent.chatId, sent.threadId, sent.messageId);
  }

  /**
   * `/usage` — AI subscription usage for CLI backends used by running or paused
   * instances, one compact message. Same permission level as /ctx (none): whoever
   * can talk to the fleet may see how much headroom it has left. Vendor rate
   * limits are protected by the shared 5-minute cache, not by gating callers.
   */
  private async handleUsageCommand(msg: InboundMessage): Promise<void> {
    const adapter = this.getReplyAdapter(msg);
    if (!adapter) return;
    try {
      const { getUsageSnapshot } = await import("./usage/usage-api.js");
      const { renderUsageHtml, renderUsageMarkdown } = await import("./usage/format-rich.js");
      const payload = await getUsageSnapshot(false, this.ctx.getActiveUsageProviderIds?.());
      // Each platform gets its native rich format: Telegram needs parse_mode
      // HTML; Discord renders Markdown in plain content. Anything else falls back
      // to Markdown, which degrades to readable text.
      if (adapter.type === "telegram") {
        await adapter.sendText(msg.chatId, renderUsageHtml(payload), { threadId: msg.threadId, format: "html" });
      } else {
        await adapter.sendText(msg.chatId, renderUsageMarkdown(payload), { threadId: msg.threadId });
      }
    } catch (err) {
      await adapter.sendText(msg.chatId, t("usage.failed", (err as Error).message), { threadId: msg.threadId });
    }
  }

  /**
   * `/login [backend] | cancel` — remote CLI re-login.
   * Fleet-admin only: the flow emits live authorization URLs/codes, and anyone
   * completing one binds their own account to this fleet's CLI.
   */
  private async handleLoginCommand(msg: InboundMessage): Promise<void> {
    const adapter = this.getReplyAdapter(msg);
    if (!adapter) return;
    if (!this.ctx.isFleetAdmin(msg.userId, msg.adapterId)) {
      await adapter.sendText(msg.chatId, t("permission.denied"), { threadId: msg.threadId });
      return;
    }
    if (!this.ctx.startLoginSession || !this.ctx.promptLoginBackends || !this.ctx.cancelLoginSession) {
      await adapter.sendText(msg.chatId, t("login.no_session"), { threadId: msg.threadId });
      return;
    }
    const arg = msg.text.trim().replace(/^\/login(?:@\S+)?/, "").trim();
    const chat = {
      adapter,
      adapterId: msg.adapterId ?? adapter.id,
      chatId: msg.chatId,
      threadId: msg.threadId,
      userId: msg.userId,
    };
    if (!arg) {
      const failure = await this.ctx.promptLoginBackends(chat);
      if (failure) await adapter.sendText(msg.chatId, failure, { threadId: msg.threadId });
      return;
    }
    if (arg === "cancel") {
      await adapter.sendText(msg.chatId, await this.ctx.cancelLoginSession(), { threadId: msg.threadId });
      return;
    }
    // `<backend> [profile]` (#1699 part 2): a second word is the credential profile to sign in; nothing more.
    const words = arg.split(/\s+/);
    // A profile only after a backend this fleet can sign in: `/login reinstall codex` stays a usage error (#1137).
    if (words.length > 2 || (words.length === 2 && !Object.hasOwn(LOGIN_BACKEND_ALIASES, words[0]!.toLowerCase()))) {
      await adapter.sendText(msg.chatId, t("login.usage"), { threadId: msg.threadId });
      return;
    }
    const [backend, profile] = words as [string, string | undefined];
    const started = profile !== undefined
      ? await this.ctx.startLoginSession(backend, chat, { profile })
      : await this.ctx.startLoginSession(backend, chat);
    // null → the still-valid-auth confirmation prompt was posted instead.
    if (started) await adapter.sendText(msg.chatId, started, { threadId: msg.threadId });
  }

  private async handleTipsCommand(msg: InboundMessage): Promise<void> {
    const adapter = this.getReplyAdapter(msg);
    if (!adapter || !this.ctx.fleetConfig) return;
    const mode = msg.text.trim().replace(/^\/tips(?:@\S+)?/, "").trim().toLowerCase();
    if (mode === "advanced on") {
      if (!this.ctx.isFleetAdmin(msg.userId, msg.adapterId)) {
        await adapter.sendText(msg.chatId, t("permission.denied"), { threadId: msg.threadId });
        return;
      }
      await adapter.sendText(
        msg.chatId,
        this.ctx.unlockAdvancedTips?.(msg.userId)
          ? t("tips.advanced.unlocked")
          : t("tips.unavailable"),
        { threadId: msg.threadId },
      );
      return;
    }
    if (mode === "on" || mode === "off") {
      if (!this.ctx.isFleetAdmin(msg.userId, msg.adapterId)) {
        await adapter.sendText(msg.chatId, t("permission.denied"), { threadId: msg.threadId });
        return;
      }
      setNoticeMode(this.ctx.fleetConfig, "tips", mode === "on");
      this.ctx.saveFleetConfig();
      await adapter.sendText(msg.chatId, t(mode === "on" ? "tips.enabled" : "tips.disabled"), {
        threadId: msg.threadId,
      });
      return;
    }
    if (mode) {
      await adapter.sendText(msg.chatId, t("tips.usage"), { threadId: msg.threadId });
      return;
    }
    const result = await this.ctx.promptTip?.(
      // The instance name scopes prompt cleanup; the Tip is posted at the
      // caller's current chat/thread below.
      Object.entries(this.ctx.fleetConfig.instances)
        .find(([, config]) => config.general_topic === true
          && (!config.channel_id || config.channel_id === msg.adapterId))?.[0] ?? "general",
      adapter,
      msg.chatId,
      msg.threadId,
    ) ?? "unavailable";
    if (result === "empty") {
      await adapter.sendText(msg.chatId, t("tips.empty"), { threadId: msg.threadId });
    } else if (result === "unavailable") {
      await adapter.sendText(msg.chatId, t("tips.unavailable"), { threadId: msg.threadId });
    }
  }

  private async handleStatusCommand(msg: InboundMessage): Promise<void> {
    const adapter = this.getReplyAdapter(msg);
    if (!adapter || !this.ctx.fleetConfig) return;
    // Admin-gated: /status shows the whole fleet's instance table.
    if (!this.ctx.isFleetAdmin(msg.userId, msg.adapterId)) {
      await adapter.sendText(msg.chatId, t("cmd.admin_required", "/status"), { threadId: msg.threadId });
      return;
    }
    const text = await this.getStatusText();
    await adapter.sendText(msg.chatId, text, { threadId: msg.threadId });
  }

  /** Fleet-wide display labels for status/sysinfo tables (#1305 P2-1):
   * display_name first, else a 19+-digit `-t<digits>` suffix shortened to its
   * last 6 — lengthened only while the label stays unique across every
   * instance, so same-tail legacy entries remain distinguishable. Keeps rows
   * short so a large fleet's table fits Discord's 2000-char limit. The FULL
   * name is still used for all lookups — only the displayed label changes. */
  private displayLabels(): Map<string, string> {
    const instances = this.ctx.fleetConfig?.instances ?? {};
    const names = new Set(Object.keys(instances));
    for (const ch of this.ctx.classicChannels?.getAll() ?? []) names.add(ch.instanceName);
    return assignDisplayLabels([...names].map((name) => ({
      name,
      displayName: (instances as Record<string, { display_name?: string }>)[name]?.display_name,
    })));
  }

  /** Collect once for the platform text and the web report. */
  private collectStatus(translate: typeof t = t): { rows: string[][]; notes: string[]; empty?: string } {
    if (!this.ctx.fleetConfig) return { rows: [], notes: [], empty: translate("status.no_config") };

    const rows: string[][] = [];
    let pausedCount = 0;
    const fleetNames = new Set(Object.keys(this.ctx.fleetConfig.instances));
    const instances = [
      ...Object.keys(this.ctx.fleetConfig.instances).map(name => ({ name, classic: false })),
      ...(this.ctx.classicChannels?.getAll() ?? [])
        .filter(ch => !fleetNames.has(ch.instanceName))
        .map(ch => ({ name: ch.instanceName, classic: true })),
    ];

    const labels = this.displayLabels();
    for (const { name, classic } of instances) {
      const status = this.ctx.getInstanceStatus(name);
      const executionState = status === "paused" ? "paused"
        : status === "running" ? this.ctx.getInstanceExecutionState?.(name) ?? null
          : null;
      const costPaused = this.ctx.costGuard?.isLimited(name);
      if (status === "paused") pausedCount++;

      const backend = classic
        ? this.ctx.classicChannels?.getBackendByInstance(name, this.ctx.fleetConfig.defaults?.backend) ?? "-"
        : this.ctx.fleetConfig.instances[name]?.backend ?? this.ctx.fleetConfig.defaults?.backend ?? "-";
      // Same source as /ctx (statusline for claude-code, pane scrape otherwise).
      // Without this, kiro/grok/codex always showed "-" in the Ctx column.
      const { context } = backend === "-"
        ? { context: null as number | null }
        : resolveInstanceContext(this.ctx.dataDir, name, backend, { source: this.ctx.getPaneContextSource?.(name), reported: this.ctx.reportedContext?.(name) });
      const contextStr = context == null ? "-" : `${Math.round(context)}%`;

      // Merged State (#1052): lifecycle + execution state in one column. The
      // old Status icon column duplicated it (⏸/⏸, 🟢/🟢); IPC duplicated it
      // too (✗ exactly when State is stopped/crashed/—) and stays queryable
      // via /api/fleet's per-instance `ipc` flag.
      const stateLabel = status === "paused" || costPaused || executionState === "paused" ? `⏸ ${translate("state.paused")}`
        : status === "stopped" ? `✗ ${translate("state.stopped")}`
          : status === "crashed" ? `🔴 ${translate("state.crashed")}`
            : executionState === "idle" ? `🟢 ${translate("state.idle")}`
              : executionState === "working" ? `🔵 ${translate("state.working")}`
                : executionState === "stuck" ? `🔴 ${translate("state.stuck")}`
                  // Running but no execution snapshot yet: the old Status
                  // column showed 🟢 here — say running, never idle or "—".
                  : `🟢 ${translate("state.running")}`;
      const displayName = labels.get(name) ?? name;
      // Model: same source as /ctx — live statusline for claude-code, the
      // effective resolver otherwise — capped so one long name cannot blow
      // the table wider.
      const modelDisplay = backend === "claude-code"
        ? readStatuslineModel(this.ctx.dataDir, name) ?? this.ctx.modelDisplayForInstance?.(name) ?? "default"
        : this.ctx.modelDisplayForInstance?.(name) ?? "default";
      const model = truncateDisplay(modelDisplay, MODEL_DISPLAY_WIDTH_MAX);
      // "-" distinguishes "backend has no effort setting" from an unset one:
      // an empty cell would read as missing data rather than not-applicable.
      const effort = this.ctx.resolveInstanceEffort?.(name).effort ?? "-";
      // M-3943: the account it signs in with — "default" for the shared login, "-" where the backend has no profiles.
      const profile = backend === "-" ? "-" : this.ctx.credentialProfileLabel?.(name, backend) ?? "-";
      rows.push([displayName, backend, profile, model, contextStr, effort, stateLabel]);
    }

    if (rows.length === 0) return { rows: [], notes: [], empty: translate("status.no_instances") };
    const lines = [translate("status.paused_count", pausedCount)];
    const limitCents = this.ctx.costGuard?.getLimitCents() ?? 0;
    const totalCents = this.ctx.costGuard?.getFleetTotalCents() ?? 0;
    if (limitCents > 0) {
      lines.push("", translate("status.daily_cost", formatCents(totalCents), formatCents(limitCents)));
    }

    // Adapter states (only show if any are not connected)
    const adapterStates = this.ctx.getAdapterStates?.();
    if (adapterStates && adapterStates.size > 0) {
      const issues = [...adapterStates.entries()].filter(([, s]) => s.status !== "connected");
      if (issues.length > 0) {
        lines.push("", `**${translate("status.adapters")}**`);
        for (const [id, s] of adapterStates) {
          const icon = s.status === "connected" ? "✅" : s.status === "retrying" ? "🔄" : "❌";
          lines.push(`  ${icon} ${id}: ${s.status}${s.lastError ? ` (${s.lastError.slice(0, 60)})` : ""}`);
        }
      }
    }

    return { rows, notes: lines };
  }

  /** Platform text keeps its existing columns and formatting. */
  async getStatusText(): Promise<string> {
    const data = this.collectStatus();
    if (data.empty) return data.empty;
    return [
      `## ${t("status.title")}`, "", t("status.table_header"),
      "|----------|---------|---------|-------|-----|--------|-------|",
      ...data.rows.map(row => `| ${row.join(" | ")} |`), "", ...data.notes,
    ].join("\n");
  }

  /** No Markdown parsing and no cost column in the web payload, including its text fallback. */
  async getWebReport(command: "status" | "sysinfo", locale: Locale = getLocale()): Promise<import("./command-report.js").CommandReportAnswer> {
    const say: typeof t = (key, ...args) => tForLocale(locale, key, ...args);
    let report: import("./command-report.js").CommandReport;
    if (command === "status") {
      const data = this.collectStatus(say);
      const headers = say("status.table_header").split("|").map(x => x.trim()).filter(Boolean);
      report = {
        title: say("status.title"),
        columns: headers,
        rows: data.rows.map(row => [...row.slice(0, -1), row[row.length - 1].replace(/^[⏸✗🔴🟢🔵]\s*/u, "")]),
        notes: data.empty ? [data.empty] : data.notes.map(line => line.replace(/\*\*/g, "")),
      };
    } else {
      const data = this.collectSysInfo(this.ctx.getBackendCliVersionSnapshot?.(), locale);
      report = {
        title: say("sysinfo.title"),
        columns: [say("sysinfo.metric"), say("sysinfo.value")],
        rows: [...data.metrics, ...data.backends],
        notes: [...data.summary, ...data.resources.map(([label, url]) => `${label}: ${url}`)],
      };
    }
    return { report, text: [
      report.title, report.columns.join(" · "),
      ...report.rows.map(row => row.join(" · ")), ...report.notes,
    ].join("\n") };

  }

  private async handleSysInfoCommand(msg: InboundMessage): Promise<void> {
    const adapter = this.getReplyAdapter(msg);
    if (!adapter) return;
    const platform = adapter.type === "discord" ? "discord" : "telegram";
    await this.sendSysInfo(text => adapter.sendText(msg.chatId, text, { threadId: msg.threadId }), { platform });
  }

  /** Share the send-completion gate across topic messages and Discord slash replies. */
  async sendSysInfo(
    send: (text: string) => Promise<unknown>,
    opts?: { platform?: "telegram" | "discord" },
  ): Promise<void> {
    const text = await this.getSysInfoTextAsync(opts);
    try {
      await send(text);
    } finally {
      this.ctx.refreshBackendCliVersions?.();
    }
  }

  /**
   * Get system info as formatted text.
   *
   * System-level only. The per-instance table (state/IPC/cost) moved to /status,
   * which was already the fleet-per-instance view — the two tables overlapped on
   * everything but the IPC column, and each command answered half of "is the
   * machine fine and are the instances fine".
   *
   * @param opts.platform - "telegram" uses markdown table, "discord" uses plain lines
   */
  async getSysInfoTextAsync(opts?: { platform?: "telegram" | "discord" }): Promise<string> {
    const backendCliVersions = this.ctx.getBackendCliVersionSnapshot?.();
    return this.getSysInfoText({ ...opts, backendCliVersions });
  }

  private collectSysInfo(versions?: BackendCliVersionSnapshot, locale: Locale = getLocale()) {
    const say: typeof t = (key, ...args) => tForLocale(locale, key, ...args);
    const info = this.ctx.getSysInfo();
    const host=this.ctx.hostHealthSnapshot?.();
    const hostMetrics=host?[host.cpu,host.memory,host.disks]:[],fresh=hostMetrics.filter(m=>m.status==='ok').length;
    const sampleTimes=hostMetrics.map(m=>m.sampledAt).filter((at):at is number=>at!==null),sampleAge=sampleTimes.length?Math.max(0,Math.round((Date.now()-Math.min(...sampleTimes))/1000)):null;
    const upHours = Math.floor(info.uptime_seconds / 3600);
    const upMins = Math.floor((info.uptime_seconds % 3600) / 60);
    const require = createRequire(import.meta.url);
    const agendVersion = require("../package.json").version ?? "unknown";
    const tipsLang = locale === "zh-TW" ? "zh" : "en";
    return {
      metrics: [
        ["AgEnD", `v${agendVersion}`],
        ["OS", `${process.platform} ${osRelease()} (${process.arch})`],
        ["Node", process.version],
        ["tmux", tmuxVersion()],
        [say("sysinfo.uptime"), `${upHours}h ${upMins}m`],
        [say("sysinfo.memory"), `${info.memory_mb.rss} MB RSS`],
        [say("sysinfo.heap"), `${info.memory_mb.heapUsed} / ${info.memory_mb.heapTotal} MB`],
      ],
      backends: backendCliRows(versions, say),
      summary: [
        ...(host?.enabled?[locale==='zh-TW'?`主機監測：${host.alerts?.active.length??0} 個問題；${host.alerts?.state==='failed'?'警示無法使用':'快取資料'}；${fresh}/3 項有效；${sampleAge===null?'尚無取樣':sampleAge+' 秒前'}`:`Host monitoring: ${host.alerts?.active.length??0} issues; ${host.alerts?.state==='failed'?'alerts unavailable':'cached readings'}; ${fresh}/3 fresh; ${sampleAge===null?'no samples':sampleAge+' s old'}`]:[]),
        `${say("sysinfo.instances")}: ${info.running_count} ${say("sysinfo.running")}, ${info.paused_count} ${say("sysinfo.paused")}`,
        ...(info.fleet_mem_mb !== null ? [`${say("sysinfo.fleet_mem")}: ${(info.fleet_mem_mb / 1024).toFixed(1)} GB`] : []),
        `${say("sysinfo.system_mem")}: ${info.system_mem_gb.used} / ${info.system_mem_gb.total} GB`,
      ],
      resources: [
        [say("sysinfo.docs"), "https://songsid.github.io/AgEnD"],
        [say("sysinfo.tips"), `https://songsid.github.io/AgEnD/tips-${tipsLang}.html`],
        [say("sysinfo.github"), "https://github.com/songsid/AgEnD"],
      ],
    };
  }

  getSysInfoText(opts?: { platform?: "telegram" | "discord"; backendCliVersions?: BackendCliVersionSnapshot }): string {
    const data = this.collectSysInfo(opts?.backendCliVersions);
    const metrics = opts?.platform === "discord"
      ? data.metrics.map(([key, value]) => `${key}: ${value}`)
      : ["", `| ${t("sysinfo.metric")} | ${t("sysinfo.value")} |`, "|--------|-------|",
        ...data.metrics.map(row => `| ${row.join(" | ")} |`)];
    return [
      `## ${t("sysinfo.title")}`, ...metrics, "",
      `**${t("sysinfo.backend_clis")}**`, ...data.backends.map(([key, value]) => `- ${key}: ${value}`),
      "", ...data.summary, "", `📚 **${t("sysinfo.resources")}**`,
      ...data.resources.map(([key, url]) => `- ${key}: ${url}`),
    ].join("\n");
  }

  private async handleUpdateCommand(msg: InboundMessage): Promise<void> {
    const adapter = this.getReplyAdapter(msg);
    if (!adapter) return;
    const chatId = msg.chatId;
    const threadId = msg.threadId;

    // Access control — only fleet admins of THIS adapter can trigger an update; empty = disabled
    if (!this.ctx.hasFleetAdmins(msg.adapterId)) {
      await adapter.sendText(chatId, t("update.disabled", this.adminListKey(msg.adapterId)), { threadId });
      return;
    }
    if (!this.ctx.isFleetAdmin(msg.userId, msg.adapterId)) {
      await adapter.sendText(chatId, t("not_authorized"), { threadId });
      return;
    }

    // Bare `/update` posts the card. `/update now` keeps today's immediate path.
    const immediate = /^\/update(?:@\S+)?\s+now\b/i.test((msg.text ?? "").trim());
    if (!immediate) {
      // M-3967: the card itself, with its buttons, where it was typed (the fresh check first).
      if (this.ctx.showUpdateCard) {
        const here = { adapter, adapterId: msg.adapterId ?? adapter.id, chatId, ...(threadId ? { threadId } : {}) };
        let words = await this.ctx.showUpdateCard(here);
        // M-4120: the card is already here and current: no second card; a reply to it points there. Prism #4769 (1): the
        // reply is strict, so a card deleted on the platform is learned (nothing is sent) and the card is posted again.
        if (words !== null && typeof words === "object" && words.kept) {
          try { await adapter.sendText(chatId, t("update.chatcard.here"), { threadId, replyTo: words.kept, replyStrict: true }); return; }
          catch (err) {
            // Prism #4769 r2: refused for another reason (the card is not known gone): said in words that claim no reply.
            if (!(err instanceof ReplyTargetGoneError)) {
              if (!(err instanceof StrictReplyRefusedError)) throw err;
              await adapter.sendText(chatId, t("update.chatcard.here_unquoted"), { threadId });
              return;
            }
          }
          // The proof names that card: under the sync's lock it replaces only that card, never a newer one (r2).
          words = await this.ctx.showUpdateCard({ ...here, replaceGone: words.kept });
          // A newer card is already here (another /update replaced it first): a reply to that one.
          if (words !== null && typeof words === "object") {
            await adapter.sendText(chatId, t("update.chatcard.here"), { threadId, ...(words.kept ? { replyTo: words.kept } : {}) });
            return;
          }
        }
        if (words !== null && typeof words === "object") await adapter.sendText(chatId, t("update.chatcard.here"), { threadId });
        else if (words !== null) await adapter.sendText(chatId, words, { threadId });
        return;
      }
      const words = this.ctx.describeFreshUpdateOffer ? await this.ctx.describeFreshUpdateOffer() : this.ctx.describeUpdateOffer?.();
      await adapter.sendText(chatId, words ?? t("update.offer.none", "AgEnD"), { threadId });
      return;
    }
    const refused = this.ctx.refuseImmediateUpdate?.();
    if (refused) {
      await adapter.sendText(chatId, refused, { threadId });
      return;
    }

    // S-315 (Prism #5000 P2-1): another update holds the machine: said, and nothing posted as this one's progress.
    if (this.ctx.chatUpdateBusy?.()) {
      await adapter.sendText(chatId, t("update.failure.busy"), { threadId });
      return;
    }
    const sent = await adapter.sendText(chatId, t("update.progress.preparing", 0), { threadId, editable: true });
    await this.ctx.refreshUpdateOffer?.({ forRun: true });   // M-3964: the run's label is what it installs; M-4041: no card under it
    const allowed = () => this.ctx.hasFleetAdmins(msg.adapterId) && this.ctx.isFleetAdmin(msg.userId, msg.adapterId) && !this.ctx.isFleetStopping();
    const place = { adapter, chatId, ...(threadId ? { threadId } : {}), messageId: sent.messageId };
    if (!allowed() || !this.ctx.launchChatUpdate) {
      // Prism #5000 P2-1: refused here (the right lost during the re-check, or no fleet launch), it says so on its own
      // message — no receipt is written, so an update another start published meanwhile is never touched.
      try { await adapter.editMessage(chatId, sent.messageId, t(allowed() ? "update.failure.launch" : "not_authorized"), threadId); }
      catch { /* best effort: the refusal is the absence of a launch */ }
      return;
    }
    this.ctx.beginUpdateRun?.();
    // S-315: through the fleet, as slash /update and the Hub notice: it claims the machine when free (a launch key, so
    // selection may choose Phase 2), proves the pre-flight again, resolves the INSTALLED agend (#1450 C5: verified, by
    // absolute path, never whatever `agend` is first on PATH) and launches it independently with its log.
    await this.ctx.launchChatUpdate(`command /update by ${msg.adapterId}:${msg.userId}`, place, allowed);
  }

  /** #1302: `/visibility [full|summary|hidden]` in the General topic. */
  private async handleVisibilityCommand(msg: InboundMessage, arg: string): Promise<void> {
    const adapter = this.getReplyAdapter(msg);
    if (!adapter || !this.ctx.fleetConfig) return;
    // Same rule as /doctor: this adapter's fleet admins only, and an empty list is "nobody", not "everybody".
    if (!this.ctx.hasFleetAdmins(msg.adapterId) || !this.ctx.isFleetAdmin(msg.userId, msg.adapterId)) {
      await adapter.sendText(msg.chatId, t("not_authorized"), { threadId: msg.threadId });
      return;
    }
    const reply = runVisibilityCommand(this.ctx.fleetConfig, arg, () => this.ctx.saveFleetConfig());
    await adapter.sendText(msg.chatId, reply, { threadId: msg.threadId });
  }

  private async handleDoctorCommand(msg: InboundMessage): Promise<void> {
    const adapter = this.getReplyAdapter(msg);
    if (!adapter) return;
    const chatId = msg.chatId;
    const threadId = msg.threadId;

    // Same rule as /update: this adapter's fleet admins only, and an empty list is "nobody", not "everybody".
    if (!this.ctx.hasFleetAdmins(msg.adapterId) || !this.ctx.isFleetAdmin(msg.userId, msg.adapterId)) {
      await adapter.sendText(chatId, t("not_authorized"), { threadId });
      return;
    }

    await adapter.sendText(chatId, t("doctor.running"), { threadId });
    // Async, and execFile rather than a shell string: as execSync this froze the
    // whole fleet event loop for up to 30s — no IPC, no delivery, no WATCHDOG
    // ping — and any allowlisted user could trigger it with /doctor.
    const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, "");
    const backend = this.ctx.fleetConfig?.defaults?.backend || "claude-code";
    let output: string;
    try {
      const { execFile } = await import("./child-process.js");
      const { promisify } = await import("node:util");
      // This CLI on this Node, not whichever `agend` is first on PATH (#1450 C5).
      const doctor = selfCommand(["backend", "doctor", backend]);
      const { stdout } = await promisify(execFile)(doctor.command, doctor.args, {
        timeout: 30_000,
        encoding: "utf-8",
      });
      output = stripAnsi(stdout) || t("doctor.no_output");
    } catch (err) {
      const e = err as { stdout?: string; message?: string };
      output = stripAnsi(e.stdout ?? e.message ?? t("doctor.failed"));
    }
    await adapter.sendText(chatId, output, { threadId });
  }

  /** Reply with redirect when message arrives in an unbound topic */
  async handleUnboundTopic(msg: InboundMessage): Promise<void> {
    const adapter = this.getReplyAdapter(msg);
    if (!adapter) return;
    const out = this.placed(msg, t("topic.unbound") + placeSuffix({ kind: "general" }, "General"));
    await adapter.sendText(msg.chatId, out.text, out.opts);
  }

  /**
   * Handle provider-confirmed topic deletion without deleting instance data.
   * Topology observations are not user authorization for worktree removal.
   */
  handleTopicDeleted(
    threadId: string,
    evidence: { source: "provider-event" | "provider-probe"; adapterId?: string; generation?: number } = { source: "provider-event" },
  ): void {
    const target = this.ctx.routingTable.get(threadId);
    if (!target) return;
    if (target.kind === "general") {
      this.ctx.logger.debug({ instanceName: target.name, threadId }, "Ignoring delete event for General topic");
      return;
    }

    this.ctx.quarantineMissingTopic(threadId, target, evidence);
  }

  /** Create instance config, save fleet.yaml, start daemon, connect IPC. */
  async bindAndStart(dirPath: string, topicId: number | string): Promise<string> {
    if (!this.ctx.fleetConfig) throw new Error("Fleet config not loaded");
    // #3055 review (Prism P1): the topic of an agent being deleted is going away on the platform right now — a new
    // agent bound to it would lose it. The deletion re-checked ownership just before; this keeps that check true.
    if (this.ctx.isTopicDeletionInFlight?.(topicId)) throw new Error("This topic is being deleted with its agent; try again in a moment.");

    // Short unique suffix (#1301), same rule as create_instance. Reuse of a
    // taken name requires proof it belongs to this same topic (#1305 P1):
    // full topic_id string equality; a dir-only collision (no config entry)
    // can never prove that, so it counts as a different topic.
    const instances = this.ctx.fleetConfig?.instances ?? {};
    const wanted = String(topicId);
    const instanceName = uniqueInstanceName(basename(dirPath), topicId, (candidate) =>
      candidate in instances
      || existsSync(this.ctx.getInstanceDir(candidate)),
    (candidate) => {
      const owner = (instances as Record<string, { topic_id?: unknown }>)[candidate];
      return owner != null && String(owner.topic_id) === wanted;
    });

    this.ctx.fleetConfig.instances[instanceName] = {
      working_directory: dirPath,
      topic_id: topicId,
      restart_policy: this.ctx.fleetConfig.defaults.restart_policy ?? DEFAULT_INSTANCE_CONFIG.restart_policy,
      log_level: this.ctx.fleetConfig.defaults.log_level ?? DEFAULT_INSTANCE_CONFIG.log_level,
    };
    const newKiroUi = newInstanceKiroUi(undefined, this.ctx.fleetConfig.defaults);   // #2598
    if (newKiroUi) this.ctx.fleetConfig.instances[instanceName].kiro_ui = newKiroUi;
    Object.assign(this.ctx.fleetConfig.instances[instanceName], NEW_INSTANCE_CONNECTORS_ONLY);   // S-341, C23

    this.ctx.saveFleetConfig();
    this.ctx.routingTable.set(String(topicId), { kind: "instance", name: instanceName });

    // startInstance awaits lifecycle.start → daemon.start (IPC listening) →
    // connectIpcToInstance. By the time it resolves, IPC is already wired —
    // the previous code's 5s sleep + second connect was leftover paranoia.
    await this.ctx.startInstance(instanceName, this.ctx.fleetConfig.instances[instanceName], true);

    this.ctx.logger.info({ instanceName, topicId }, "Topic bound and started");
    return instanceName;
  }

  async autoCreateTopics(): Promise<void> {
    const pending = await this.createMissingTopics();
    if (!pending.size) return;
    for (const [name, id] of pending) this.ctx.fleetConfig!.instances[name].topic_id = id;
    this.ctx.saveFleetConfig();
  }

  /** Resolve missing bindings without mutating live config. Reload checks the batch after the last platform call. */
  async createMissingTopics(only?: ReadonlySet<string>): Promise<Map<string, number | string>> {
    const pending = new Map<string, number | string>();
    const primary = primaryChannel(this.ctx.fleetConfig);
    if (!this.ctx.fleetConfig || !primary?.group_id) return pending;
    const botToken = process.env[primary.bot_token_env];
    if (!botToken) return pending;

    const channels = this.ctx.fleetConfig?.channels ?? (this.ctx.fleetConfig?.channel ? [this.ctx.fleetConfig.channel] : []);
    for (const [name, config] of Object.entries(this.ctx.fleetConfig.instances)) {
      if (only && !only.has(name)) continue;
      // A child may have a Discord thread, never a standalone channel (even after restart).
      if (config.sub_topic) continue;
      // Native headless runtimes currently publish through shared web chat, not an external channel binding.
      if (config.runtime === "windows") continue;
      if (config.topic_id != null) continue;

      // #1549 review: the agent's own connection decides — its channel_id, else the first. A topic is made, or a
      // General bound, only in that connection's chat: an owner that is not configured is left unbound, and nothing
      // is borrowed from another connection (a topic in the old group, the old bot's General).
      const ownerId = (config as { channel_id?: string }).channel_id;
      const owner = ownerId != null ? channels.find(c => (c.id ?? c.type) === ownerId) : channels[0];
      if (!owner) {
        this.ctx.logger.warn({ name, channelId: ownerId }, "Agent's connection is not configured — leaving its topic unbound");
        continue;
      }

      if (config.general_topic) {
        if (owner.type === "discord") {
          // Use the helper so legacy files (top-level general_channel_id) still work.
          const gcid = discordGeneralChannelId(owner as unknown as Record<string, unknown>);
          // A Discord general needs a real channel id — NOT the TG-convention
          // "1", which makes the DC adapter throw fetching channel "1". Skip
          // (leave unbound) if there's no valid channel to bind to.
          if (gcid == null || !/^\d{17,}$/.test(gcid)) {
            this.ctx.logger.warn({ name }, "Discord general has no valid general_channel_id — skipping topic bind (set channel.options.general_channel_id)");
            continue;
          }
          pending.set(name, gcid);
        } else {
          pending.set(name, 1);
        }
        this.ctx.logger.info({ name, topicId: pending.get(name), platformType: owner.type }, "Resolved General topic");
        continue;
      }

      // A new topic is made through the primary connection only (createForumTopic's adapter): an agent of another
      // connection is not given a topic in the primary's group.
      if (owner !== channels[0]) {
        this.ctx.logger.info({ name, channelId: ownerId }, "Agent belongs to another connection — not auto-creating a topic in the primary group");
        continue;
      }

      try {
        const topicName = basename(config.working_directory);
        const threadId = await this.ctx.createForumTopic(topicName);
        pending.set(name, threadId);
        this.ctx.logger.info({ name, topicId: threadId, topicName }, "Auto-created topic");
      } catch (err) {
        this.ctx.logger.warn({ name, err }, "Failed to auto-create topic");
      }
    }

    return pending;
  }

  /**
   * Register the Telegram command menus (what "/" suggests) for one Telegram connection, or — with no argument — for
   * every Telegram connection in the config. Called by the fleet whenever a Telegram adapter starts or is rebuilt
   * (primary or not), so a connection added or rebound in Settings has its menu without a fleet restart.
   *
   * Two menus, with different needs:
   *  - the fleet menu, on the fleet's forum group (`chat` and `chat_administrators` of `group_id`) — needs `group_id`;
   *  - the ClassicBot menu, only in the chats ClassicBot answers (#2870): a `chat` scope for each of this bot's
   *    ClassicBot rooms and each Telegram id in classicBot.yaml's allowed_users, admin_users and allowed_groups
   *    (classicMenuChats). A Telegram connection that runs ClassicBot alone needs no `group_id` for it (#1191).
   * The broad scopes — `default`, `all_private_chats`, `all_group_chats` — are emptied explicitly: Telegram keeps a list
   * once set, so not writing them would leave the old menu to every stranger who opens the bot. A chat granted later
   * (General's Allow) gets its scope at once (addClassicMenuChat); the whole set is written again whenever the adapter
   * starts. A chat taken off the lists keeps its scope until removed by hand (Telegram has no way to list them).
   */
  async registerBotCommands(channel?: ChannelConfig): Promise<void> {
    const channels = channel ? [channel]
      : this.ctx.fleetConfig?.channels ?? (this.ctx.fleetConfig?.channel ? [this.ctx.fleetConfig.channel] : []);
    for (const ch of channels) {
      if (ch.type === "telegram") await this.registerTelegramMenus(ch);
    }
  }

  private async registerTelegramMenus(ch: ChannelConfig): Promise<void> {
    const adapterId = ch.id ?? ch.type;
    const botToken = process.env[ch.bot_token_env];
    if (!botToken) {
      this.ctx.logger.warn({ adapterId }, "Skipping Telegram bot-command registration — the bot token is not set");
      return;
    }
    // #1736: honour telegram_api_root the same way the adapter does.
    const apiRoot = (ch.telegram_api_root ?? "https://api.telegram.org").replace(/\/+$/, "");
    const fleetCommands = menuCommands("fleet");
    const classicCommands = menuCommands("classic");

    const setCommands = (commands: Array<{ command: string; description: string }>, scope: Record<string, string | number>): Promise<void> =>
      this.setTelegramCommands(apiRoot, botToken, commands, scope);

    // A chat_administrators scope has higher precedence than the chat scope.
    // Keep both synchronized so a stale admin-only list from BotFather or an
    // older deployment cannot hide newly added commands from fleet admins.
    // Try every scope even if one fails: a bad fleet chat id must not prevent
    // the default Classic menu from being refreshed (or vice versa).
    // #2870: the fleet group keeps its own scopes; the ClassicBot chats never include it.
    const fleetGroup = ch.group_id != null ? String(ch.group_id) : "";
    const classicChats = this.classicMenuChats(adapterId).filter(id => id !== fleetGroup);
    const registrations: Array<{
      commands: Array<{ command: string; description: string }>;
      scope: Record<string, string | number>;
    }> = [
      ...(ch.group_id ? [
        { commands: fleetCommands, scope: { type: "chat", chat_id: ch.group_id } },
        { commands: fleetCommands, scope: { type: "chat_administrators", chat_id: ch.group_id } },
      ] : []),
      { commands: [], scope: { type: "default" } },
      { commands: [], scope: { type: "all_private_chats" } },
      { commands: [], scope: { type: "all_group_chats" } },
      ...classicChats.map(id => ({ commands: classicCommands, scope: { type: "chat", chat_id: Number(id) } })),
    ];
    const failures: Error[] = [];
    for (const registration of registrations) {
      try {
        await setCommands(registration.commands, registration.scope);
      } catch (err) {
        failures.push(err instanceof Error ? err : new Error(String(err)));
      }
    }
    if (failures.length > 0) {
      this.ctx.logger.warn({ err: new AggregateError(failures, failures.map(error => error.message).join("; ")), adapterId },
        "Failed to register bot commands (non-fatal)");
      return;
    }
    this.ctx.logger.info({
      adapterId,
      fleetCommandCount: ch.group_id ? fleetCommands.length : 0,
      classicCommandCount: classicCommands.length,
      classicChats: classicChats.length,
      scopes: registrations.map(r => r.scope.type),
    }, ch.group_id
      ? "Registered Telegram bot commands: fleet chat/admin, the ClassicBot chats; the broad scopes emptied"
      : "Registered Telegram bot commands: the ClassicBot chats; the broad scopes emptied (no group_id: no fleet menu)");
  }

  /**
   * #2870: the Telegram chats ClassicBot answers on this bot — its rooms here, and the Telegram ids in classicBot.yaml's
   * allowed_users, admin_users and allowed_groups (a private chat's id is its user's). Those lists are shared with
   * Discord: an id that cannot be a Telegram chat (a Discord snowflake is 17–20 digits; Telegram's fit 52 bits) is left
   * out rather than refused by Telegram on every start.
   */
  classicMenuChats(adapterId: string): string[] {
    const classic = this.ctx.classicChannels;
    if (!classic) return [];
    const ids = new Set<string>();
    // The gate's own test (isClassicChannel): this bot's rooms, and an untyped legacy room the primary adapter serves.
    for (const room of classic.getAll()) if (classic.isClassicChannel(room.channelId, adapterId)) ids.add(String(room.channelId));
    const d = classic.getDefaults();
    for (const list of [d.allowed_users, d.admin_users, d.allowed_groups]) for (const id of Array.isArray(list) ? list : []) ids.add(String(id));
    return [...ids].filter(isTelegramChatId);
  }

  /**
   * #2870: give one chat the ClassicBot menu now — a chat General just allowed (or whose user it made a ClassicBot
   * admin) — without waiting for the next adapter start. Telegram connections only; never the fleet group.
   */
  async addClassicMenuChat(adapterId: string, chatId: string): Promise<void> {
    if (!isTelegramChatId(chatId)) return;
    const channels = this.ctx.fleetConfig?.channels ?? (this.ctx.fleetConfig?.channel ? [this.ctx.fleetConfig.channel] : []);
    const ch = channels.find(c => (c.id ?? c.type) === adapterId);
    if (!ch || ch.type !== "telegram" || (ch.group_id != null && String(ch.group_id) === chatId)) return;
    const botToken = process.env[ch.bot_token_env];
    if (!botToken) return;
    const apiRoot = (ch.telegram_api_root ?? "https://api.telegram.org").replace(/\/+$/, "");
    const commands = menuCommands("classic");
    try {
      await this.setTelegramCommands(apiRoot, botToken, commands, { type: "chat", chat_id: Number(chatId) });
      this.ctx.logger.info({ adapterId }, "Registered the ClassicBot menu for a newly allowed chat");
    } catch (err) {
      this.ctx.logger.warn({ err, adapterId }, "Failed to register the ClassicBot menu for a newly allowed chat (non-fatal; the next start registers it)");
    }
  }

  /** One Telegram setMyCommands for one scope; throws unless Telegram says it took it. */
  private async setTelegramCommands(apiRoot: string, botToken: string, commands: Array<{ command: string; description: string }>,
    scope: Record<string, string | number>): Promise<void> {
    const response = await fetch(
      `${apiRoot}/bot${botToken}/setMyCommands`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ commands, scope }),
        // Registration runs beside the adapter's login, never in front of it; it must also end on its own.
        signal: AbortSignal.timeout(TELEGRAM_COMMANDS_TIMEOUT_MS),
      },
    );
    type TelegramApiResponse = { ok?: boolean; result?: boolean; description?: string };
    let result: TelegramApiResponse | null = null;
    try {
      result = await response.json() as TelegramApiResponse;
    } catch { /* handled by the validation below */ }
    // fetch() resolves on Telegram 4xx/5xx. Without checking both layers we
    // logged a successful registration while Telegram kept the old (often
    // four-command) menu indefinitely.
    if (!response.ok || result?.ok !== true || result.result !== true) {
      throw new Error(
        `Telegram setMyCommands failed (${response.status}): ${result?.description ?? "invalid Bot API response"}`,
      );
    }
  }

}
