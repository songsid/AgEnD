import { quotaNoticeProblem } from "./quota-notice-config.js";
import { updatesLoosened, updatesProblems } from "./update-settings.js";
import { createHash } from "node:crypto";
import { t } from "./locale.js";
import { SettingsConfirmationError, type SettingsChangeSection } from "./settings-confirmation.js";
import { settingsFingerprint } from "./settings-transaction.js";
import { STATUS_EMOJI_CONFIG_KEYS } from "./status-emojis.js";
import { namedLinkEffective, quickLinkEffective } from "./authority/web-authority.js";
import type { SettingsChangeAuthority } from "./settings-authority.js";
import { GUEST_SESSION_BOUNDS, guestSessionPolicy, LOCAL_SESSION_HOURS, localSessionPolicy, PUBLIC_LINK_SESSION_BOUNDS, publicLinkSessionPolicy } from "./web-session.js";
import { APPEARANCE_BOUNDS, APPEARANCE_DEFAULTS } from "./web-appearance-limits.js";
import { DASHBOARD_FEATURES, SEPARATE_FEATURE_KEYS, dashboardFeatureDefault, featureConfigKey, separateAccessValue, type DashboardFeature } from "./dashboard-permissions.js";
import { isCodexSpeed } from "./backend/codex-speed.js";
import { validCredentialProfileName } from "./runtime-credential-profiles.js";
import { CREDENTIAL_HOMES, isCredentialProfileName } from "./backend/credential-profile.js";
import { settingsSummary, summaryLine, summaryMessage as message, type SettingsSummaryLine, type SettingsSummaryPart, type SettingsSummaryPresentation } from "./settings-summary.js";

export const SETTINGS_DIFF_RECORDS = 32;
export const SETTINGS_DIFF_UNITS = 4096;
const immediate = new Set([
  "backend", "cli_adapter", "model", "effort", "thinking", "thinking_level", "display_name", "name", "description", "locale",
  "notice_delivery", "notify_login", "tips", "tips_enabled", "auto_pause_after", "context_lines", "tool_progress", "reply_completion_guard", "web_echo",
  "echo_to_channel", "status_emojis", "persona", "emoji", "hang_detector", "guardian", "watchdog", "timeout_minutes",
  "enabled", "startup_concurrency", "spawn_concurrency", "spawn_stagger_ms", "warm_cap", "idle_timeout",
  // #2346: offered by Settings (General → Defaults / Advanced, the agent dialog) and refused here before — a small set of
  // values that changes how an agent logs or talks to its tools, not who may reach it. (Bot-to-bot visibility is judged by
  // direction below, #2346 review: it decides what the public link's board and search show.)
  "log_level", "agent_mode",
  // #2346: defaults.startup.{concurrency, stagger_delay_ms} (its children, below), read at each spawn.
  "startup",
]);
/** A config key whose value is a credential: confirmed by fingerprint, never shown (and redacted on read, #1490). */
export const SETTINGS_SECRET_KEY = /^(?:token|secret|password|api_key|bot_token|web_token|tunnel_token)$/i;
const publicKeys = new Set(["id", "type", "group_id", "general_channel_id", "bot_token_env", "token_env", "mode",
  "working_directory", "project_roots", "adapter_id", "adapterId", "channelId", "instanceName", "createdBy", "createdAt",
  "hostname", "tunnel_token_env", "origin_port", "preview_hostname", "allowed_hosts", "protocol", "name", "directory", "topic_name", "topic_id", "channel_id", "systemPrompt", "operations", "workflow", "primary", "pre_task_command", "instructions", "tool_permissions", "mcp_tools", "skip_permissions",
  // #2346: which tools an agent gets (full: the fleet's own) — shown and confirmed, never applied quietly.
  "tool_set",
  // Defaults.task_board.leader is an instance's name (the board's leader). Shown in the confirmation as it is, not hidden or refused.
  "leader"]);
const idLists = new Set(["allowed_users", "admin_users", "allowed_groups", "allowed_guilds"]);
/** Literal text, never an ANSI/control sequence or a clickable mention. */
export function settingsDisplay(value: unknown): string {
  return (typeof value === "string" ? value : JSON.stringify(value) ?? "absent")
    .replace(/[\p{Cc}\p{Cf}]/gu, char => `\\u{${char.codePointAt(0)!.toString(16)}}`)
    .replace(/@/g, "[at]").replace(/[\\`*_~[\]()<>|]/g, char => `\\${char}`);
}
const word = (key: string, ...args: (string | number)[]): SettingsSummaryPart => message(`settings_confirm.summary.${key}`, ...args);
function displayParts(value: unknown, defaulted = false): SettingsSummaryPart[] {
  return value === undefined || defaulted && value === null ? [word(defaulted ? "default" : "absent")] : [settingsDisplay(value)];
}
function changeLine(text: string, label: SettingsSummaryPart[], old: unknown, next: unknown, defaulted = false): SettingsSummaryLine {
  return summaryLine(text, ...label, ": ", ...displayParts(old, defaulted), " → ", ...displayParts(next, defaulted));
}
function fingerprint(value: unknown): string {
  if (value === undefined || value === null || value === "") return "absent";
  return createHash("sha256").update(String(value)).digest("hex").slice(0, 12);
}
function fingerprintParts(value: unknown): SettingsSummaryPart[] { const valueHash = fingerprint(value); return valueHash === "absent" ? [word("absent")] : [valueHash]; }
/**
 * A long free text for a confirmation card: its length, fingerprint and first words — never the whole of it. Only an
 * agent's `systemPrompt` is shown this way, and only when it is long (a short text or a `file:` reference is still listed
 * whole, as it always was), so a text of up to 24,000 characters neither fills the 4,096 the card holds
 * (confirmation_diff_too_large) nor changes without the person seeing that it changed.
 */
const TEXT_HEAD_CHARS = 40;
const LONG_TEXT_CHARS = 240;
function longTextSummary(value: unknown): { text: string; parts: SettingsSummaryPart[] } {
  if (typeof value !== "string" || value === "") return { text: settingsDisplay(t("settings_confirm.summary.text_none")), parts: [word("text_none")] };
  const flat = value.replace(/\s+/g, " ").trim();
  const head = settingsDisplay(`“${[...flat].slice(0, TEXT_HEAD_CHARS).join("")}${[...flat].length > TEXT_HEAD_CHARS ? "…" : ""}”`);
  return { text: `${t("settings_confirm.summary.text_chars", value.length)}, ${t("settings_confirm.summary.fingerprint")} ${fingerprint(value)}, ${head}`,
    parts: [word("text_chars", value.length), ", ", word("fingerprint"), " ", ...fingerprintParts(value), ", ", head] };
}
function same(a: unknown, b: unknown): boolean { return settingsFingerprint(a) === settingsFingerprint(b); }
function object(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value); }
/**
 * #1490 (Fable's 2.2 audit): an immediate key that holds an object is not an immediate subtree. Only these children
 * of one are immediate — anything else under it (`persona: { bot_token, allowed_users }`) is judged on its own path:
 * a secret or an id list is confirmed, anything else is refused, never skipped with its parent.
 */
const IMMEDIATE_CHILDREN: Readonly<Record<string, ReadonlySet<string>>> = {
  status_emojis: new Set<string>(STATUS_EMOJI_CONFIG_KEYS),
  notice_delivery: new Set(["login", "tips"]),
  hang_detector: new Set(["enabled", "timeout_minutes"]),
  startup: new Set(["concurrency", "stagger_delay_ms"]),
};
/**
 * #2346: lists of plain labels the agent dialog edits (tags, fallback models) apply directly, like the immediate scalars
 * — never under an access, credential or control key, and only while every item is a string.
 */
const PLAIN_LISTS = new Set(["tags", "model_failover"]);
const SENSITIVE_SEGMENT = /access|permission|admin|credential|secret|public_link|mcp|auth|pre_task|instruction|project_roots/i;
const scalar = (value: unknown): boolean => value === undefined || value === null || typeof value !== "object";
/**
 * #1620: web exposure settings that are judged by DIRECTION. Tightening (a shorter session, the browser terminal off,
 * a shorter terminal session) applies directly; loosening goes to the #1423 confirmation — whatever the key's name says
 * elsewhere (`enabled` is an immediate key everywhere else). `undefined` (the key removed) is its default.
 * The terminal's minutes are compared as stored: the loader's clamp to 1..20 never reverses an order, so a stored
 * decrease is never an effective increase.
 */
const DIRECTIONAL: ReadonlyArray<{ path: readonly string[]; def: number | boolean; looser(old: any, next: any): boolean }> = [
  { path: ["fleet", "hub_member", "enabled"], def: false, looser: (a, b) => b === true && a !== true },
  { path: ["fleet", "hub_member", "room_history"], def: true, looser: (a, b) => b !== false && a === false },
  // M-5947: not a fleet.yaml key (it belongs to one Hub pairing); judged the same way: on is confirmed, off applies at once.
  { path: ["fleet", "hub_member", "account_recognition"], def: false, looser: (a, b) => b === true && a !== true },
  { path: ["fleet", "web", "experimental", "canvas_worker"], def: false, looser: (a, b) => b === true && a !== true },
  { path: ["fleet", "web_terminal", "enabled"], def: true, looser: (a, b) => b === true && a !== true },
  { path: ["fleet", "web_terminal", "ttl_minutes"], def: 10, looser: (a, b) => b > a },
  // #1218: the Log tab shows each agent's steps on the web (the public link included): turning it on is confirmed.
  { path: ["fleet", "web", "log_tab"], def: false, looser: (a, b) => b === true && a !== true },
  // AGEND-181/197: thinking in the chat's activity block is OFF unless turned on (and shown only to an admin session, for an
  // agent whose tool_progress is on). Turning it on is confirmed like the Log itself; turning it off never is.
  { path: ["fleet", "web", "log_thinking"], def: false, looser: (a, b) => b === true && a !== true },
  { path: ["fleet", "web", "dashboard_preview"], def: false, looser: (a, b) => b === true && a !== true },
  // #2122: the usage report over the public link applies at once either way. The default (off) is the gate — a link may
  // be shared with people who should not see 400 days of usage; the switch is reached only from a signed-in session on
  // the dashboard reached directly, and it shows counts and amounts, not content: a second confirmation stops nothing more.
  { path: ["fleet", "web", "usage_report_on_public_link"], def: true, looser: () => false },   // M-3278: on by default
  // M-2255: Settings → Runtime. Switching a Windows runtime on lets agents run more — this PC's Windows CLIs, or other
  // computers that pair with the fleet — so it waits for a General admin; switching one off applies at once.
  { path: ["fleet", "monitoring", "enabled"], def: false, looser: () => false },
  { path: ["fleet", "monitoring", "agent_footprint"], def: false, looser: () => false },
  { path: ["fleet", "runtimes", "windows_cli"], def: false, looser: (a, b) => b === true && a !== true },
  { path: ["fleet", "runtimes", "remote_runtime"], def: false, looser: (a, b) => b === true && a !== true },
  // #2953 1.8: how many Windows agents run at once on each computer applies at once either way — it is load, not reach
  // (the switches above decide what may run at all). A value not of its kind is still never applied quietly.
  { path: ["fleet", "runtimes", "max_agents_per_machine"], def: 4, looser: () => false },
  // #2661: Office levels apply at once either way: a level is a badge (the numbers behind it follow the usage report's rules).
  { path: ["fleet", "web", "office_levels"], def: true, looser: () => false },
  // #2911 (7): CDN libraries in previews apply at once either way (design, approved by the leader): the default (off) is
  // the gate. Its threat is third-party requests that can carry data out — the leak class previews already have (WebRTC,
  // navigation; the banner says so); the account boundary (G1) does not change. The switch is reached only from a
  // signed-in session on the dashboard reached directly (never over the public link), so a confirmation stops nothing more.
  { path: ["fleet", "web", "preview_cdn"], def: false, looser: () => false },
  // Refs #3061 (P2b): the QR on the new-device sign-in page applies at once either way. It encodes the page's own address and
  // the code that page is already showing — nothing that signs anyone in — so showing it widens no one's reach; whoever
  // scans it still has to be signed in as the verified owner to approve (the same approval, rate limits and entry
  // condition as typing the code). A confirmation would stop nothing more.
  { path: ["fleet", "web", "login_qr"], def: false, looser: () => false },
  // M-3281: the archived chat files' size limit applies at once either way: it is disk space, not reach (who may read the
  // archive does not change). Lowering it removes files, so the page asks first, naming how much goes, and the handler
  // refuses a lowering that would remove any without that confirmation (`confirm_remove`).
  { path: ["fleet", "web", "chat_archive", "files_max_gb"], def: 5, looser: () => false },
  // M-4244: the web chat's upload limits apply at once either way: they are size, not reach (who may upload, and where a
  // file goes, do not change; the server still reads each file's type from its bytes). The public link keeps its own 95 MB.
  { path: ["fleet", "web", "upload_max_file_mb"], def: 50, looser: () => false },
  { path: ["fleet", "web", "upload_max_total_mb"], def: 100, looser: () => false },
  // #1629 r4.1 Q3 (b): the card's upload limits and the picture quota — a lower one applies directly, a higher one is
  // confirmed. Judged as the limit they GIVE (clamped to the bounds, as the loader does): 9999 → 5000 changes nothing.
  ...Object.entries(APPEARANCE_BOUNDS).flatMap(([group, keys]) => Object.entries(keys as Record<string, readonly [number, number]>).map(([key, [floor, ceiling]]) => {
    const def = (APPEARANCE_DEFAULTS as Record<string, Record<string, number>>)[group]![key]!;
    const given = (v: number) => (Number.isInteger(v) ? Math.min(ceiling, Math.max(floor, v)) : def);
    return { path: ["fleet", "web", "appearance", group, key], def, looser: (a: number, b: number) => given(b) > given(a) };
  })),
];
/** null: not a directional key (judged as before); true/false: whether this change loosens it. */
function loosens(path: readonly string[], old: unknown, next: unknown): boolean | null {
  const rule = DIRECTIONAL.find(r => r.path.length === path.length && r.path.every((k, i) => k === path[i]));
  if (!rule) return null;
  const a = old === undefined || old === null ? rule.def : old, b = next === undefined || next === null ? rule.def : next;
  if (typeof a !== typeof rule.def || typeof b !== typeof rule.def) return true;   // not a value of its kind: never quietly
  return rule.looser(a, b);
}
const SESSION_LOCAL = ["fleet", "web", "session", "local"] as const;
const SESSION_KEYS: readonly string[] = ["absolute_hours", "idle_hours"];
/**
 * #1620 (#1627 review): the local session limits are judged as the policy they GIVE — what the store enforces
 * (localSessionPolicy), not the stored numbers: a hand-written `absolute_hours: 1000` is enforced as the 48 h default,
 * so 1000 → 72 lengthens sessions and is confirmed (and 1000 → 24 only shortens them). Returns the changed keys to name (empty: it only tightens), or
 * null when the change is not just these two limits (it is then walked key by key, as before).
 */
function sessionChange(old: unknown, next: unknown): Array<[string, unknown, unknown]> | null {
  if ((old !== undefined && old !== null && !object(old)) || (next !== undefined && next !== null && !object(next))) return null;
  const a: Record<string, unknown> = object(old) ? old : {}, b: Record<string, unknown> = object(next) ? next : {};
  const changed = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(k => !same(a[k], b[k]));
  if (changed.some(k => !SESSION_KEYS.includes(k))) return null;
  const before = localSessionPolicy(a), after = localSessionPolicy(b);
  const looser: Record<string, boolean> = { absolute_hours: after.absoluteMs > before.absoluteMs, idle_hours: after.idleMs > before.idleMs };
  // A new value the store would not take as written (out of bounds, not a number) is never applied quietly.
  const taken = (v: unknown) => v === undefined || v === null
    || (typeof v === "number" && Number.isFinite(v) && v >= LOCAL_SESSION_HOURS.min && v <= LOCAL_SESSION_HOURS.max);
  const odd = changed.filter(k => !taken(b[k]));
  if (!odd.length && !looser.absolute_hours && !looser.idle_hours) return [];
  // Each key names its own loosening: the absolute limit never depends on idle_hours, and the idle window a longer
  // absolute limit lifts (it was cut to it) is named by absolute_hours, which grew.
  return changed.filter(k => looser[k] || odd.includes(k)).map(k => [k, a[k], b[k]]);
}
const SESSION_PUBLIC_LINK = ["fleet", "web", "session", "public_link"] as const;
/**
 * #3708: the public link's limits, judged as sessionChange judges the local ones — by the policy they GIVE with a fixed
 * hostname (the longest they can give: a quick tunnel only caps them more), so lengthening is always confirmed, even
 * while no hostname is set (adding one later lets them take effect). Shortening applies directly.
 */
function publicLinkSessionChange(old: unknown, next: unknown): Array<[string, unknown, unknown]> | null {
  if ((old !== undefined && old !== null && !object(old)) || (next !== undefined && next !== null && !object(next))) return null;
  const a: Record<string, unknown> = object(old) ? old : {}, b: Record<string, unknown> = object(next) ? next : {};
  const changed = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(k => !same(a[k], b[k]));
  if (changed.some(k => k !== "absolute_hours" && k !== "idle_minutes")) return null;
  const before = publicLinkSessionPolicy(a, true), after = publicLinkSessionPolicy(b, true);
  const looser: Record<string, boolean> = { absolute_hours: after.absoluteMs > before.absoluteMs, idle_minutes: after.idleMs > before.idleMs };
  const { absoluteHours: ah, idleMinutes: im } = PUBLIC_LINK_SESSION_BOUNDS;
  const range: Record<string, { min: number; max: number }> = { absolute_hours: ah, idle_minutes: im };
  const taken = (k: string, v: unknown) => v === undefined || v === null
    || (typeof v === "number" && Number.isFinite(v) && v >= range[k]!.min && v <= range[k]!.max);
  const odd = changed.filter(k => !taken(k, b[k]));
  if (!odd.length && !looser.absolute_hours && !looser.idle_minutes) return [];
  return changed.filter(k => looser[k] || odd.includes(k)).map(k => [k, a[k], b[k]]);
}
const GUESTS = ["fleet", "web", "guests"] as const;
/** At the gate's root (fleet.web.guests) and at the fleet's (web.guests — settings-authority.ts walks a fleet alone). */
const atGuests = (path: readonly string[]): boolean => (path.length === 3 && GUESTS.every((k, i) => path[i] === k))
  || (path.length === 2 && path[0] === "web" && path[1] === "guests");
const GUEST_JUDGED: readonly string[] = ["enabled", "chat", "open_instances", "narrow", "grants", "session"];
/**
 * #1920 phase 3: guest sign-in is judged by what it lets guests reach. Confirmed: turning it on, letting guests chat,
 * naming more agents for an open connection, and widening or lifting one guest's narrowing. Applied directly: the
 * reverse of each (it only takes away). A value not of its kind is never applied quietly. Returns the loosening entries
 * to name (empty: it only tightens), or null when the change touches something else (then walked key by key).
 */
function guestsChange(old: unknown, next: unknown): Array<[string, unknown, unknown]> | null {
  if ((old !== undefined && old !== null && !object(old)) || (next !== undefined && next !== null && !object(next))) return null;
  const a: Record<string, unknown> = object(old) ? old : {}, b: Record<string, unknown> = object(next) ? next : {};
  const changed = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(k => !same(a[k], b[k]));
  if (changed.some(k => !GUEST_JUDGED.includes(k))) return null;
  const out: Array<[string, unknown, unknown]> = [];
  const flag = (key: "enabled" | "chat", def: boolean) => {
    if (!changed.includes(key)) return;
    const x = a[key] ?? def, y = b[key] ?? def;
    if (typeof x !== "boolean" || typeof y !== "boolean" || (y === true && x !== true)) out.push([key, a[key], b[key]]);
  };
  flag("enabled", false); flag("chat", true);
  // M-3276: the session limits, judged as sessionChange judges the local ones — by the policy they GIVE
  // (guestSessionPolicy): a longer sign-in or idle window is confirmed; a shorter one applies at once; a value the store
  // would not take as written (out of bounds, not a number) is never applied quietly.
  if (changed.includes("session")) {
    const sa = a.session, sb = b.session;
    if ((sa !== undefined && sa !== null && !object(sa)) || (sb !== undefined && sb !== null && !object(sb))) out.push(["session", sa, sb]);
    else {
      const x: Record<string, unknown> = object(sa) ? sa : {}, y: Record<string, unknown> = object(sb) ? sb : {};
      const before = guestSessionPolicy(x), after = guestSessionPolicy(y);
      const looser: Record<string, boolean> = { absolute_hours: after.absoluteMs > before.absoluteMs, idle_minutes: after.idleMs > before.idleMs };
      const { absoluteHours: ah, idleMinutes: im } = GUEST_SESSION_BOUNDS;
      const range: Record<string, { min: number; max: number }> = { absolute_hours: ah, idle_minutes: im };
      for (const key of new Set([...Object.keys(x), ...Object.keys(y)])) {
        if (same(x[key], y[key])) continue;
        const v = y[key];
        const taken = Object.hasOwn(range, key) && (v === undefined || v === null || (typeof v === "number" && Number.isFinite(v) && v >= range[key]!.min && v <= range[key]!.max));
        if (!taken || looser[key]) out.push([`session.${key}`, x[key], y[key]]);
      }
    }
  }
  const lists = (v: unknown): Record<string, unknown> => (object(v) ? v : {});
  const names = (v: unknown): string[] | null => (Array.isArray(v) && v.every(n => typeof n === "string") ? v as string[] : null);
  for (const key of ["open_instances", "narrow"] as const) {
    if (!changed.includes(key)) continue;
    const x = lists(a[key]), y = lists(b[key]);
    if ((a[key] !== undefined && !object(a[key])) || (b[key] !== undefined && !object(b[key]))) { out.push([key, a[key], b[key]]); continue; }
    for (const entry of new Set([...Object.keys(x), ...Object.keys(y)])) {
      const before = Object.hasOwn(x, entry) ? x[entry] : undefined, after = Object.hasOwn(y, entry) ? y[entry] : undefined;
      if (same(before, after)) continue;
      const bn = before === undefined ? null : names(before), an = after === undefined ? null : names(after);
      if ((before !== undefined && !bn) || (after !== undefined && !an)) { out.push([`${key}.${entry}`, before, after]); continue; }
      // open_instances: more names reach more. narrow: lifting it (gone) or adding names widens; setting one narrows.
      const added = (an ?? []).some(n => !(bn ?? []).includes(n));
      const looser = key === "open_instances" ? added : (after === undefined && before !== undefined) || (before !== undefined && added);
      if (looser) out.push([`${key}.${entry}`, before, after]);
    }
  }
  // #2348: grants. Adding one, or an agent to one, widens; removing one, an agent from one, or renaming applies at once.
  // Taking the key away altogether brings the derived scope back: a widening. Adding the key (even empty) is default
  // deny for everyone it does not name.
  if (changed.includes("grants")) {
    const ga = a.grants, gb = b.grants;
    if ((ga !== undefined && !object(ga)) || (gb !== undefined && !object(gb))) out.push(["grants", ga, gb]);
    else if (ga !== undefined && gb === undefined) out.push(["grants", ga, gb]);
    else {
      const x = lists(ga), y = lists(gb);
      const grantNames = (v: unknown): string[] | null => (object(v) ? names(v.instances) : null);
      for (const entry of new Set([...Object.keys(x), ...Object.keys(y)])) {
        const before = Object.hasOwn(x, entry) ? x[entry] : undefined, after = Object.hasOwn(y, entry) ? y[entry] : undefined;
        if (same(before, after) || after === undefined) continue;                     // unchanged, or removed: narrows
        const bn = before === undefined ? [] : grantNames(before), an = grantNames(after);
        if (bn === null || an === null) { out.push([`grants.${entry}`, before, after]); continue; }   // not of its kind: never quietly
        // #2855: Chat → Trusted widens (a read-only View and search); Trusted → Chat takes away.
        const level = (v: unknown) => (object(v) && v.level === "trusted" ? "trusted" : "chat");
        if (an.some(n => !bn.includes(n)) || (level(after) === "trusted" && level(before) !== "trusted")) out.push([`grants.${entry}`, before, after]);
      }
    }
  }
  return out;
}
const VERIFIED = ["fleet", "web", "verified_authority"] as const;
/** At the gate's root (fleet.web.verified_authority) and at the fleet's (web.verified_authority), as atGuests. */
const atVerified = (path: readonly string[]): boolean => (path.length === 3 && VERIFIED.every((k, i) => path[i] === k))
  || (path.length === 2 && path[0] === "web" && path[1] === "verified_authority");
/**
 * #1939 §0.1: web authority's keys apply at once, either way — the switch, "Only the AgEnD computer can authorize" and the
 * hours grant nothing by themselves (a session still needs its account's Confirm in Discord or Telegram), so no change
 * to them waits for a confirmation. Returns [] (nothing to confirm), or null when the change touches another key (then
 * walked key by key, as everything else).
 * #2453 (§0.2): except `named_link` turned on — the one switch that lets a session reached from the internet qualify. It
 * is confirmed (a stolen session must not open the internet path by itself); off applies at once, as every narrowing.
 * §0.3: likewise `quick_link`, judged on its value as in force (explicit, else the release default): a key removed to
 * inherit is a change of value too.
 */
function verifiedAuthorityChange(old: unknown, next: unknown): Array<[string, unknown, unknown]> | null {
  if ((old !== undefined && old !== null && !object(old)) || (next !== undefined && next !== null && !object(next))) return null;
  const a: Record<string, any> = object(old) ? old : {}, b: Record<string, any> = object(next) ? next : {};
  const changed = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(k => !same(a[k], b[k]));
  if (changed.some(k => !["enabled", "loopback_only", "max_session_hours", "named_link", "quick_link"].includes(k))) return null;
  const held: Array<[string, unknown, unknown]> = [];
  if (!namedLinkEffective(a) && namedLinkEffective(b)) held.push(["named_link", a.named_link, b.named_link]);
  if (!quickLinkEffective(a) && quickLinkEffective(b)) held.push(["quick_link", a.quick_link, b.quick_link]);
  return held;
}
/** A key under a named map (an instance or connection name), not a field: its name says nothing about its kind. */
const namedEntry = (path: readonly string[], at: number): boolean => ["channels", "instances"].includes(path.at(at - 1) ?? "");
function ordinary(path: readonly string[], old: unknown, next: unknown): boolean {
  // An immediate value only exists under settings/configuration, never under access/credential/control.
  if (path.some(key => SENSITIVE_SEGMENT.test(key))) return false;
  if (namedEntry(path, -1)) return false;
  if (!scalar(old) || !scalar(next)) return false;              // an object or a list is walked, child by child
  const key = path.at(-1) ?? "", parent = path.at(-2);
  if (parent !== undefined && !namedEntry(path, -2) && immediate.has(parent)) return IMMEDIATE_CHILDREN[parent]?.has(key) ?? false;
  return immediate.has(key);
}
/**
 * M-2446: an agent's (or the defaults') Codex speed — `…backend_options.codex.speed`, fast | standard or unset — is an
 * ordinary setting, like the model: it applies directly. Exactly that path and those values; anything else under
 * backend_options (a credential profile, a provider) is still judged by the rules below.
 */
function codexSpeedPath(path: readonly string[], old: unknown, next: unknown): boolean {
  if (path.at(-1) !== "speed" || path.at(-2) !== "codex" || path.at(-3) !== "backend_options") return false;
  // fleet.defaults.backend_options… or fleet.instances.<name>.backend_options… (the walk starts at the effect's root).
  if (!(path.at(-4) === "defaults" && path.at(-5) === "fleet") && !(path.at(-5) === "instances" && path.at(-6) === "fleet")) return false;
  const allowed = (v: unknown) => v === undefined || v === null || isCodexSpeed(v);
  return allowed(old) && allowed(next);
}
/**
 * #3335: Accounts selects an existing CLI sign-in by name; it does not install a credential or grant web authority.
 * The existing admin/CSRF gate and signed-out-profile check still apply. Save is the person's action, without an
 * additional confirmation (721ca0c3). Only this schema-owned leaf is immediate, never arbitrary credential fields.
 */
function accountProfilePath(path: readonly string[], old: unknown, next: unknown): boolean {
  if (path.at(-1) !== "credential_profile" || path.at(-3) !== "backend_options") return false;
  // An agent's, the fleet default's, or (M-2909) a ClassicBot room's own: classic.channels.<key>.backend_options.<cli>.credential_profile.
  const fleetLeaf = path[0] === "fleet" && ((path.length === 5 && path[1] === "defaults") || (path.length === 6 && path[1] === "instances"));
  const roomLeaf = path[0] === "classic" && path.length === 6 && path[1] === "channels";
  if (!fleetLeaf && !roomLeaf) return false;
  if (!Object.hasOwn(CREDENTIAL_HOMES, path.at(-2)!)) return false;
  const allowed = (v: unknown) => v === undefined || v === null || typeof v === "string" && isCredentialProfileName(v);
  return allowed(old) && allowed(next);
}
function plainList(path: readonly string[], old: unknown, next: unknown): boolean {
  if (!PLAIN_LISTS.has(path.at(-1) ?? "") || namedEntry(path, -1) || path.some(key => SENSITIVE_SEGMENT.test(key))) return false;
  // Only an agent's own list or the defaults' (#2346 review: never a child of an immediate key, e.g. startup.tags).
  if (!(path.at(-2) === "defaults" || path.at(-3) === "instances")) return false;
  const strings = (v: unknown): boolean => v === undefined || v === null || (Array.isArray(v) && v.every(item => typeof item === "string"));
  return strings(old) && strings(next);
}
const VISIBILITY_RANK: Readonly<Record<string, number>> = { hidden: 0, summary: 1, full: 2 };
const VISIBILITY = "cross_instance_visibility";
/** The defaults' or an agent's bot-to-bot visibility: judged by visibilityWidening, not key by key. */
const visibilityPath = (path: readonly string[]): boolean => path.at(-1) === VISIBILITY && (path.at(-2) === "defaults" || path.at(-3) === "instances");
/** The fleet in a diff's root: `{ fleet }`, or a fleet (or the part of one a caller compares) itself. */
function fleetIn(root: unknown): Record<string, any> | null {
  if (!object(root)) return null;
  return object(root.fleet) ? root.fleet : root;
}
/** What a change to bot-to-bot visibility widens, as summary lines (none: it only narrows, or leaves it). */
function visibilityWidening(before: unknown, after: unknown): SettingsSummaryLine[] {
  const b = fleetIn(before), a = fleetIn(after), out: SettingsSummaryLine[] = [];
  if (!a) return out;
  const valid = (v: unknown): v is string => typeof v === "string" && Object.hasOwn(VISIBILITY_RANK, v);
  const fallback = (f: Record<string, any> | null): string => (valid(f?.defaults?.[VISIBILITY]) ? f!.defaults[VISIBILITY] : "full");
  const own = (f: Record<string, any> | null, name: string): unknown => (object(f?.instances) && object(f!.instances[name]) ? f!.instances[name][VISIBILITY] : undefined);
  const effective = (f: Record<string, any> | null, name: string): string => { const v = own(f, name); return valid(v) ? v : fallback(f); };
  const line = (label: string, from: string, to: string, labelParts: SettingsSummaryPart[] = [settingsDisplay(label)], fromParts: SettingsSummaryPart[] = [settingsDisplay(from)]) => out.push(summaryLine(`${settingsDisplay(label)}: ${settingsDisplay(from)} → ${settingsDisplay(to)}`, ...labelParts, ": ", ...fromParts, " → ", settingsDisplay(to)));
  // A value the validator would refuse is never applied quietly (the resolver would read it as unset).
  // An agent whose own setting changed is named on its own line; the agents a wider default opens up only through
  // inheritance are counted on the default's line (#2346 review: one line each would pass SETTINGS_DIFF_RECORDS).
  const inheritors: string[] = [];
  for (const name of Object.keys(object(a.instances) ? a.instances : {})) {
    if (!b || !object(b.instances) || !object(b.instances[name])) continue;          // a new agent is confirmed whole
    const raw = own(a, name), ownChanged = !same(raw, own(b, name));
    if (raw !== undefined && raw !== null && !valid(raw) && ownChanged) { line(`instances.${name}.${VISIBILITY}`, String(own(b, name) ?? t("settings_confirm.summary.default")), String(raw), undefined, own(b, name) == null ? [word("default")] : [settingsDisplay(String(own(b, name)))]); continue; }
    if (VISIBILITY_RANK[effective(a, name)]! <= VISIBILITY_RANK[effective(b, name)]!) continue;
    if (ownChanged) line(t("settings_confirm.summary.in_effect", `instances.${name}.${VISIBILITY}`), effective(b, name), effective(a, name), [word("in_effect", settingsDisplay(`instances.${name}.${VISIBILITY}`))]);
    else inheritors.push(name);
  }
  const rawDefault = object(a.defaults) ? a.defaults[VISIBILITY] : undefined, wasDefault = object(b?.defaults) ? b!.defaults[VISIBILITY] : undefined;
  const shown = 5, more = inheritors.length > shown ? t("settings_confirm.summary.more", inheritors.length - shown) : "";
  const who = inheritors.length ? `${t("settings_confirm.summary.inherit", inheritors.length, settingsDisplay(inheritors.slice(0, shown).join(", ")))}${more}` : "";
  const whoParts: SettingsSummaryPart[] = inheritors.length ? [word("inherit", inheritors.length, settingsDisplay(inheritors.slice(0, shown).join(", "))), ...(inheritors.length > shown ? [word("more", inheritors.length - shown)] : [])] : [];
  if (rawDefault !== undefined && rawDefault !== null && !valid(rawDefault) && !same(rawDefault, wasDefault)) out.unshift(summaryLine(`${settingsDisplay(`defaults.${VISIBILITY}`)}: ${settingsDisplay(String(wasDefault ?? t("settings_confirm.summary.default")))} → ${settingsDisplay(String(rawDefault))}${who}`, settingsDisplay(`defaults.${VISIBILITY}`), ": ", ...(wasDefault == null ? [word("default")] : [settingsDisplay(String(wasDefault))]), " → ", settingsDisplay(String(rawDefault)), ...whoParts));
  else if (VISIBILITY_RANK[fallback(a)]! > VISIBILITY_RANK[fallback(b)]! || inheritors.length) {
    out.unshift(summaryLine(`${settingsDisplay(t("settings_confirm.summary.in_effect", `defaults.${VISIBILITY}`))}: ${settingsDisplay(fallback(b))} → ${settingsDisplay(fallback(a))}${who}`, word("in_effect", settingsDisplay(`defaults.${VISIBILITY}`)), ": ", settingsDisplay(fallback(b)), " → ", settingsDisplay(fallback(a)), ...whoParts));
  }
  return out;
}
const DASHBOARD = "dashboard";
/** #2601/#2692: the features kept beside `dashboard` under their own key (office_access, office_pack_access, scene_access). */
const SEPARATE_KEYS: readonly string[] = Object.values(SEPARATE_FEATURE_KEYS);
/** The defaults' or an agent's dashboard switches, whole or one feature: judged by dashboardWidening, not key by key. */
const dashboardPath = (path: readonly string[]): boolean =>
  (SEPARATE_KEYS.includes(path.at(-1) ?? "") && (path.at(-2) === "defaults" || path.at(-3) === "instances")) ||
  (path.at(-1) === DASHBOARD && (path.at(-2) === "defaults" || path.at(-3) === "instances"))
  || (path.at(-2) === DASHBOARD && (path.at(-3) === "defaults" || path.at(-4) === "instances"));
/**
 * What a change to the dashboard switches (dashboard-permissions.ts) opens up, as summary lines (none: it only switches
 * features off, or leaves them). Judged as what each agent gets per feature — its own value, else the default's, else
 * allowed (off for an OFF_UNLESS_ON feature, #2578) — as bot-to-bot visibility is: switching off applies
 * directly; switching on (or a value the validator would refuse) waits for the confirmation.
 */
function dashboardWidening(before: unknown, after: unknown): SettingsSummaryLine[] {
  const b = fleetIn(before), a = fleetIn(after), out: SettingsSummaryLine[] = [];
  if (!a) return out;
  const switches = (v: unknown): Record<string, unknown> => (object(v) ? v : {});
  const features = new Set<string>(DASHBOARD_FEATURES);
  for (const f of [a, b]) {
    for (const k of Object.keys(switches(f?.defaults?.[DASHBOARD]))) features.add(k);
    for (const inst of Object.values(object(f?.instances) ? f!.instances : {})) for (const k of Object.keys(switches(object(inst) ? inst[DASHBOARD] : undefined))) features.add(k);
  }
  const separate = (feature: string): feature is DashboardFeature => Object.hasOwn(SEPARATE_FEATURE_KEYS, feature);
  const fallback = (f: Record<string, any> | null, feature: string): unknown => separate(feature) ? separateAccessValue(f?.defaults, feature) : switches(f?.defaults?.[DASHBOARD])[feature];
  const own = (f: Record<string, any> | null, name: string, feature: string): unknown => (object(f?.instances) && object(f!.instances[name]) ? (separate(feature) ? separateAccessValue(f!.instances[name], feature) : switches(f!.instances[name][DASHBOARD])[feature]) : undefined);
  const on = (v: unknown, inherited: boolean): boolean => (typeof v === "boolean" ? v : inherited);
  const line = (label: string, from: unknown, to: unknown, labelParts: SettingsSummaryPart[] = [settingsDisplay(label)], fromParts: SettingsSummaryPart[] = displayParts(from)) => out.push(summaryLine(`${settingsDisplay(label)}: ${settingsDisplay(from)} → ${settingsDisplay(to)}`, ...labelParts, ": ", ...fromParts, " → ", ...displayParts(to)));
  // A value the validator would refuse (not a boolean, or no such feature) is never applied quietly.
  const odd = (v: unknown, feature: string) => v !== undefined && v !== null && (typeof v !== "boolean" || !(DASHBOARD_FEATURES as readonly string[]).includes(feature));
  for (const feature of features) {
    const key = featureConfigKey(feature);
    const defA = fallback(a, feature), defB = fallback(b, feature), unset = dashboardFeatureDefault(feature);
    const inheritors: string[] = [];
    for (const name of Object.keys(object(a.instances) ? a.instances : {})) {
      if (!b || !object(b.instances) || !object(b.instances[name])) continue;          // a new agent is confirmed whole
      const raw = own(a, name, feature), ownChanged = !same(raw, own(b, name, feature));
      if (ownChanged && odd(raw, feature)) { line(`instances.${name}.${key}`, own(b, name, feature) ?? "default", raw, undefined, displayParts(own(b, name, feature), true)); continue; }
      const was = on(own(b, name, feature), on(defB, unset)), now = on(raw, on(defA, unset));
      if (was || !now) continue;
      if (ownChanged) line(`instances.${name}.${key} (in effect)`, false, true, [word("in_effect", settingsDisplay(`instances.${name}.${key}`))]);
      else inheritors.push(name);
    }
    const shown = 5, more = inheritors.length > shown ? ` +${inheritors.length - shown} more` : "";
    const who = inheritors.length ? ` — ${inheritors.length} agent(s) inherit it: ${settingsDisplay(inheritors.slice(0, shown).join(", "))}${more}` : "";
    const whoParts: SettingsSummaryPart[] = inheritors.length ? [word("inherit", inheritors.length, settingsDisplay(inheritors.slice(0, shown).join(", "))), ...(inheritors.length > shown ? [word("more", inheritors.length - shown)] : [])] : [];
    if (odd(defA, feature) && !same(defA, defB)) out.unshift(summaryLine(`${settingsDisplay(`defaults.${key}`)}: ${settingsDisplay(defB ?? "default")} → ${settingsDisplay(defA)}${who}`, settingsDisplay(`defaults.${key}`), ": ", ...displayParts(defB, true), " → ", settingsDisplay(defA), ...whoParts));
    else if ((on(defA, unset) && !on(defB, unset)) || inheritors.length) out.unshift(summaryLine(`${settingsDisplay(`defaults.${key} (in effect)`)}: ${settingsDisplay(on(defB, unset))} → ${settingsDisplay(on(defA, unset))}${who}`, word("in_effect", settingsDisplay(`defaults.${key}`)), ": ", settingsDisplay(on(defB, unset)), " → ", settingsDisplay(on(defA, unset)), ...whoParts));
  }
  return out;
}
/** A child of an immediate key that is not one of its known children (see IMMEDIATE_CHILDREN). */
function unknownImmediateChild(path: readonly string[]): boolean {
  const key = path.at(-1), parent = path.at(-2);
  if (key === undefined || parent === undefined || namedEntry(path, -2) || !immediate.has(parent)) return false;
  return !(IMMEDIATE_CHILDREN[parent]?.has(key) ?? false);
}
export interface SettingsChangeDiff {
  section: SettingsChangeSection;
  summary: readonly string[];
  summary_i18n?: SettingsSummaryPresentation;
  fingerprint: string;
  affectedConnections: readonly string[];
  /** Private normalized effect scope, populated by prepareSettingsEffect. */
  authority?: SettingsChangeAuthority;
  /**
   * #2453 (§0.2) / §0.3: the effect turns `web.verified_authority.named_link` or `quick_link` on, whatever else the change
   * holds — judged from the config before and after (prepareSettingsEffect), never the body. AGEND-122: it is confirmed as
   * any change is (a signed-in admin's Apply now), but every confirmation from another device posts a Notice, and while the
   * owner asks for a code it is never confirmed over a link (fleet-manager.ts).
   */
  opensLink?: true;
  /**
   * M-4291: an AgEnD connectors change that adds or changes a stdio command (connector-settings.ts, planSave): arbitrary
   * code run as the Fleet's account. Confirmed as any change is (the 11-09 rule); a confirmation off the AgEnD computer
   * posts the never-silent security Notice naming the command (fleet-manager.ts, settingsRemoteNoticeKind "command").
   */
  stdioCommand?: true;
}
/** Compare the entire normalized effect, including removals and primary/order. */
export function settingsChangeDiff(before: unknown, after: unknown, options: {
  operation: string; force?: boolean; secret?: { key: string; before?: string; after: string };
  /** M-4350: the agent deleted here goes with its worktree's uncommitted work (the person chose to discard it). */
  discarding?: string;
}): SettingsChangeDiff | null {
  const summary: string[] = [], display: Array<string | SettingsSummaryLine> = []; const affected = new Set<string>();
  let section: SettingsChangeSection = options.secret ? "secret" : "channel";
  const add = (line: string | SettingsSummaryLine): void => {
    summary.push(typeof line === "string" ? line : line.text); display.push(line);
    if (summary.length > SETTINGS_DIFF_RECORDS || summary.join("\n").length > SETTINGS_DIFF_UNITS)
      throw new SettingsConfirmationError(413, "confirmation_diff_too_large");
  };
  const walk = (old: unknown, next: unknown, path: string[]): void => {
    if (same(old, next)) return;
    // An agent deleted whole is one line: its fields go with it — nothing in it is set or shown — so none of them is
    // classified. Walking them refused every agent with a free-text or unknown field (a description, a display name),
    // and an agent could not be deleted from Settings at all.
    if (path.at(-2) === "instances" && old !== undefined && next === undefined) {
      if (options.discarding !== undefined && path.at(-1) === options.discarding) {
        add(summaryLine(`${settingsDisplay(path.join("."))}: deleted, discarding uncommitted worktree changes`, settingsDisplay(path.join(".")), ": ", word("deleted_discarding")));
      } else add(summaryLine(`${settingsDisplay(path.join("."))}: deleted`, settingsDisplay(path.join(".")), ": ", word("deleted")));
      return;
    }
    if (path.length === SESSION_LOCAL.length && SESSION_LOCAL.every((k, i) => path[i] === k)) {
      const looser = sessionChange(old, next);
      if (looser) {
        if (looser.length && section !== "secret") section = "access";
        for (const [key, a, b] of looser) add(changeLine(`${settingsDisplay([...path, key].join("."))}: ${settingsDisplay(a ?? "default")} → ${settingsDisplay(b ?? "default")}`, [settingsDisplay([...path, key].join("."))], a, b, true));
        return;
      }
    }
    if (path.length === SESSION_PUBLIC_LINK.length && SESSION_PUBLIC_LINK.every((k, i) => path[i] === k)) {
      const looser = publicLinkSessionChange(old, next);
      if (looser) {
        if (looser.length && section !== "secret") section = "access";
        for (const [key, a, b] of looser) add(changeLine(`${settingsDisplay([...path, key].join("."))}: ${settingsDisplay(a ?? "default")} → ${settingsDisplay(b ?? "default")}`, [settingsDisplay([...path, key].join("."))], a, b, true));
        return;
      }
    }
    if (atVerified(path)) {
      const looser = verifiedAuthorityChange(old, next);
      if (looser) {
        if (looser.length && section !== "secret") section = "access";
        for (const [key, a, b] of looser) add(changeLine(`${settingsDisplay([...path, key].join("."))}: ${settingsDisplay(a ?? "default")} → ${settingsDisplay(b ?? "default")}`, [settingsDisplay([...path, key].join("."))], a, b, true));
        return;
      }
    }
    if (atGuests(path)) {
      const looser = guestsChange(old, next);
      if (looser) {
        if (looser.length && section !== "secret") section = "access";
        for (const [key, a, b] of looser) add(changeLine(`${settingsDisplay([...path, key].join("."))}: ${settingsDisplay(a ?? "default")} → ${settingsDisplay(b ?? "default")}`, [settingsDisplay([...path, key].join("."))], a, b, true));
        return;
      }
    }
    // M-3770 1.4 (#4487 review P1): Settings → Version and update. What lets an update go ahead sooner (automatic mode, a pin
    // lifted or changed, a pause window removed or changed) is confirmed; what only holds updates back applies at once.
    // At the fleet's root here and at the bare fleet's in the authority classifier (settings-authority.ts), as systemPrompt below.
    if ((path.length === 2 && path[0] === "fleet" && path[1] === "updates") || (path.length === 1 && path[0] === "updates")) {
      if (updatesProblems(next).length) throw new SettingsConfirmationError(400, "invalid_updates");
      for (const key of updatesLoosened(old, next)) {
        const was = object(old) ? old[key] : undefined, now = object(next) ? next[key] : undefined;
        add(changeLine(`${settingsDisplay(`fleet.updates.${key}`)}: ${settingsDisplay(was ?? "none")} → ${settingsDisplay(now ?? "none")}`, [settingsDisplay(`fleet.updates.${key}`)], was, now, true));
      }
      return;
    }
    const direction = loosens(path, old, next);
    if (direction === false) return;                             // #1620: tightening applies directly
    if (direction === true) { section = section === "secret" ? section : "access"; add(changeLine(`${settingsDisplay(path.join("."))}: ${settingsDisplay(old ?? "default")} → ${settingsDisplay(next ?? "default")}`, [settingsDisplay(path.join("."))], old, next, true)); return; }
    if (visibilityPath(path)) return;                                // judged as a whole, by direction (below)
    if (dashboardPath(path)) return;                                 // likewise: the dashboard switches, by direction
    // S-35 / #3731: a new agent's CLI, model and execution mode are what will run with the person's sign-in; the confirmer
    // sees them (they were "ordinary" keys and silently left out of the card).
    if (path.length === 2 && path[0] === "new_instance" && (path[1] === "backend" || path[1] === "model" || path[1] === "cli_adapter")
      && (next === undefined || (typeof next === "string" && next.length <= 128 && !/[\p{Cc}\p{Cf}]/u.test(next)))) {
      if (next !== undefined && next !== "") add(changeLine(`${settingsDisplay(path.join("."))}: ${settingsDisplay(old ?? "absent")} → ${settingsDisplay(next)}`, [settingsDisplay(path.join("."))], old, next));
      return;
    }
    // Exactly this validated preference subtree. No credential/access field can hide inside it.
    if (path.at(-1) === "quota_notice" && ((path.length === 3 && path[0] === "fleet" && path[1] === "defaults") || (path.length === 4 && ((path[0] === "fleet" && path[1] === "instances") || (path[0] === "classic" && path[1] === "channels"))))) {
      const fleet = path[1] === "defaults";
      if ([old, next].every(v => v === undefined || v === null || !quotaNoticeProblem(v, fleet))) return;
      throw new SettingsConfirmationError(400, "unsupported_quota_notice");
    }
    // An agent's systemPrompt (its "Agent instructions") when it is long: the card is judged from the fleet's root
    // (fleet.instances.<name>.…) and the authority classifier (settings-authority.ts) from `instances.<name>.…` — both
    // must give this short line, or the long text would be listed there. The change's own fingerprint (below) still covers
    // every character: what is confirmed is exactly this text.
    if (path.at(-1) === "systemPrompt" && path.at(-3) === "instances" && (path.length === 3 || (path.length === 4 && path[0] === "fleet"))
      && (old === undefined || old === null || typeof old === "string") && (next === undefined || next === null || typeof next === "string")
      && ((typeof old === "string" ? old.length : 0) > LONG_TEXT_CHARS || (typeof next === "string" ? next.length : 0) > LONG_TEXT_CHARS)) {
      { const was = longTextSummary(old), now = longTextSummary(next); add(summaryLine(`${settingsDisplay(path.join("."))}: ${was.text} → ${now.text}`, settingsDisplay(path.join(".")), ": ", ...was.parts, " → ", ...now.parts)); }
      return;
    }
    // #3731: skipPermissions (the agent runs its tools without asking; unset means yes) is judged by direction, like the web
    // switches above: asking for permissions again (false) applies directly; any other change falls through to the existing
    // access/confirmation flow below (preserving "absent" for unset values and rejecting non-boolean sensitive shapes).
    if (path.at(-1) === "skipPermissions" && path.at(-3) === "instances" && next === false) return;
    // The fleet validator has already checked this display-only instance reference.
    if (path.at(-3) === "instances" && path.at(-1) === "reports_to"
      && (path.length === 3 || path.length === 4 && path[0] === "fleet")) return;
    if (ordinary(path, old, next) || plainList(path, old, next) || codexSpeedPath(path, old, next) || accountProfilePath(path, old, next)) return;
    if (path.some(key => /access|permission|admin/i.test(key)) && section !== "secret") section = "access";
    const key = path.at(-1) ?? "configuration", label = settingsDisplay(path.join("."));
    // Native creation projects a strictly validated request at this exact root. These fields affect where code
    // runs and what it can write, so display and confirm them rather than making them globally public/immediate.
    if (path.length === 2 && path[0] === "new_instance" && ["runtime", "sandbox", "machineId", "tags", "native_adapter", "credentialProfile"].includes(key)) {
      const valid = (value: unknown) => value === undefined || (key === "runtime" ? value === "windows"
        : key === "credentialProfile" ? typeof value === "string" && validCredentialProfileName(value)
        : key === "sandbox" ? value === "read-only" || value === "workspace-write"
        : key === "native_adapter" ? value === "exec" || value === "pane"
        : key === "tags" ? Array.isArray(value) && value.length <= 32 && value.every(tag => typeof tag === "string" && tag.length > 0 && tag.length <= 64)
        : typeof value === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value));
      if (!valid(old) || !valid(next)) throw new SettingsConfirmationError(400, "unsupported_sensitive_effect");
      add(changeLine(`${label}: ${settingsDisplay(old)} → ${settingsDisplay(next)}`, [label], old, next)); return;
    }
    // Rollback-safe drive preference: only the exact schema-owned letter may be displayed.
    if (["fleet.monitoring.wsl_drive", "monitoring.wsl_drive"].includes(path.join("."))) {
      const valid = (value: unknown) => value === undefined || (typeof value === "string" && /^[A-Z]?$/.test(value));
      if (!valid(old) || !valid(next)) throw new SettingsConfirmationError(400, "unsupported_sensitive_effect");
      add(changeLine(`${label}: ${settingsDisplay(old)} → ${settingsDisplay(next)}`, [label], old, next)); return;
    }
    // Under an immediate key, only its known children are settings; a secret or an id list is still confirmed below.
    if (unknownImmediateChild(path) && !SETTINGS_SECRET_KEY.test(key) && !idLists.has(key)) throw new SettingsConfirmationError(400, "unsupported_sensitive_effect");
    if (SETTINGS_SECRET_KEY.test(key)) { section = "secret"; add(summaryLine(`${label}: ${t("settings_confirm.summary.fingerprint")} ${fingerprint(old)} → ${fingerprint(next)}`, label, ": ", word("fingerprint"), " ", ...fingerprintParts(old), " → ", ...fingerprintParts(next))); return; }
    if (idLists.has(key)) {
      section = "access";
      if ((old !== undefined && !Array.isArray(old)) || (next !== undefined && !Array.isArray(next))) {
        add(changeLine(`${label}: ${settingsDisplay(old)} → ${settingsDisplay(next)}`, [label], old, next)); return;
      }
      const a = (old ?? []) as unknown[], b = (next ?? []) as unknown[];
      // M-4386: an integer past 2^53 cannot be trusted to hold the digits that were written, so no ID it names can be
      // shown or kept. Say which one and how to write it; anything else that is not an ID keeps the bare refusal.
      const unsafe = [...a, ...b].find(id => typeof id === "number" && Number.isInteger(id) && !Number.isSafeInteger(id));
      if (unsafe !== undefined)
        throw new SettingsConfirmationError(400, "unsupported_sensitive_identity", t("settings_confirm.unsafe_id", path.join("."), settingsDisplay(unsafe)));
      if ([...a, ...b].some(id => typeof id !== "string" && (typeof id !== "number" || !Number.isSafeInteger(id))))
        throw new SettingsConfirmationError(400, "unsupported_sensitive_identity");
      const role = key === "admin_users" ? path.includes("classic") ? "Classic admin (C)" : "fleet admin (F)" : key === "allowed_users" ? path.includes("access") && !path.includes("classic") ? "fleet admin (F)" : "user" : key === "allowed_groups" ? "group" : "guild";
      const roleKey = key === "admin_users" ? path.includes("classic") ? "classicAdmin" : "fleetAdmin" : key === "allowed_users" ? path.includes("access") && !path.includes("classic") ? "fleetAdmin" : "user" : key === "allowed_groups" ? "group" : "guild";
      for (const id of a) if (!b.some(candidate => same(candidate, id))) add(summaryLine(`${label}: remove ${role} ID ${settingsDisplay(id)}`, label, ": ", word("remove"), " ", word(`role.${roleKey}`), ` ID ${settingsDisplay(id)}`));
      for (const id of b) if (!a.some(candidate => same(candidate, id))) add(summaryLine(`${label}: add ${role} ID ${settingsDisplay(id)}`, label, ": ", word("add"), " ", word(`role.${roleKey}`), ` ID ${settingsDisplay(id)}`));
      if (!same(a, b) && a.length === b.length && a.every(id => b.some(candidate => same(candidate, id)))) add(summaryLine(`${label}: order ${settingsDisplay(a)} → ${settingsDisplay(b)}`, label, ": ", word("order"), ` ${settingsDisplay(a)} → ${settingsDisplay(b)}`));
      if (next === undefined) add(summaryLine(`${label}: field removed (inherit/omitted policy)`, label, ": ", word("removed")));
      return;
    }
    if (path.at(-1) === "channels" && (Array.isArray(old) || Array.isArray(next))) {
      const a = Array.isArray(old) ? old : [], b = Array.isArray(next) ? next : [];
      const identity = (item: any, index: number): string => String(item?.id ?? item?.type ?? `channel-${index}`);
      const aIds = a.map(identity), bIds = b.map(identity);
      if (!same(aIds, bIds)) add(summaryLine(`${label}: ordered connections / primary ${settingsDisplay(aIds)} → ${settingsDisplay(bIds)}`, label, ": ", word("connections"), ` ${settingsDisplay(aIds)} → ${settingsDisplay(bIds)}`));
      for (const id of new Set([...aIds, ...bIds])) {
        const previous = a[aIds.indexOf(id)], candidate = b[bIds.indexOf(id)];
        const start = summary.length;
        if (!previous || !candidate) add(summaryLine(`${label}: ${candidate ? "add" : "remove"} connection ${settingsDisplay(id)}`, label, ": ", word(candidate ? "add" : "remove"), " ", word("connection"), ` ${settingsDisplay(id)}`));
        walk(previous, candidate, [...path, id]);
        if (summary.length !== start) affected.add(id);
      }
      return;
    }
    if (object(old) || object(next)) {
      if (old !== undefined && old !== null && !object(old) || next !== undefined && next !== null && !object(next)) {
        throw new SettingsConfirmationError(400, "unsupported_sensitive_effect");
      }
      const a = object(old) ? old : {}, b = object(next) ? next : {};
      for (const child of new Set([...Object.keys(a), ...Object.keys(b)])) walk(Object.hasOwn(a, child) ? a[child] : undefined, Object.hasOwn(b, child) ? b[child] : undefined, [...path, child]);
      return;
    }
    // Unknown nested structures cannot disappear into an ordinary PATCH or opaque count.
    if (Array.isArray(old) || Array.isArray(next)) {
      if ([...(Array.isArray(old) ? old : []), ...(Array.isArray(next) ? next : [])].some(object))
        throw new SettingsConfirmationError(400, "unsupported_sensitive_effect");
      // An unknown string array can contain credentials just like an unknown
      // scalar. Only schema-owned public fields may reveal its actual values.
      if (!publicKeys.has(key)) throw new SettingsConfirmationError(400, "unsupported_sensitive_effect");
    }
    if ((typeof old === "string" || typeof next === "string") && !publicKeys.has(key))
      throw new SettingsConfirmationError(400, "unsupported_sensitive_effect");
    add(changeLine(`${label}: ${settingsDisplay(old)} → ${settingsDisplay(next)}`, [label], old, next));
  };
  if (options.secret) add(summaryLine(`${settingsDisplay(options.secret.key)}: ${t("settings_confirm.summary.fingerprint")} ${fingerprint(options.secret.before)} → ${fingerprint(options.secret.after)}`, settingsDisplay(options.secret.key), ": ", word("fingerprint"), " ", ...fingerprintParts(options.secret.before), " → ", ...fingerprintParts(options.secret.after)));
  walk(before, after, []);
  // #2346 review: bot-to-bot visibility decides what an agent's topic, the dashboard's search and the public link's board
  // show of it. Judged as the mode each agent gets (its own, else the default, else full) and the default's own (it covers
  // every name with no setting): narrowing applies directly; widening — or a value the validator would refuse — waits.
  const widened = visibilityWidening(before, after);
  if (widened.length && section !== "secret") section = "access";
  for (const line of widened) add(line);
  // The dashboard switches the same way: switching a feature off applies directly; switching one on waits.
  const opened = dashboardWidening(before, after);
  if (opened.length && section !== "secret") section = "access";
  for (const line of opened) add(line);
  if (!summary.length && options.force) add(summaryLine(`${settingsDisplay(options.operation)}: confirmed operation`, settingsDisplay(options.operation), ": ", word("confirmed")));
  if (!summary.length) return null;
  summary.unshift(settingsDisplay(options.operation)); display.unshift(settingsDisplay(options.operation));
  if (summary.length > SETTINGS_DIFF_RECORDS || summary.join("\n").length > SETTINGS_DIFF_UNITS) throw new SettingsConfirmationError(413, "confirmation_diff_too_large");
  return { section, ...settingsSummary(display), fingerprint: settingsFingerprint([options.operation, before, after, options.secret, ...(options.discarding !== undefined ? [{ discarding: options.discarding }] : [])]), affectedConnections: [...affected] };
}
