/**
 * #1620: a PUT /api/settings/fleet/web body, read the same way by the confirmation gate's projection
 * (settings-effect.ts) and by the handler (settings-api.ts) — so the gate never proposes what the handler would refuse,
 * a read-only web field included (#1627 review). `null` puts a value back to its default (the key leaves fleet.yaml);
 * null overall = nothing to change. The session hours' bounds are the validator's, run on the whole result; the
 * terminal's minutes are checked here (the loader clamps an out-of-range value to 1..20, so the validator never sees
 * one — Settings must not write one).
 */
import { publicLinkPatchShape } from "./public-web-link.js";
import { UPLOAD_MB_RANGE } from "./web-upload.js";
import type { WebConfig, WebGuestsConfig, WebVerifiedAuthorityConfig } from "./types.js";

export const WEB_TERMINAL_TTL_MINUTES = { min: 1, max: 20 } as const;
/** What Settings → Web may write; everything else under web: / web_terminal: is fleet.yaml's. */
export const WEB_SETTINGS_BODY_KEYS = ["dashboard_preview", "notify_login", "experimental", "echo_to_channel", "log_tab", "log_thinking", "usage_report_on_public_link", "office_levels", "preview_cdn", "login_qr", "public_link", "session", "web_terminal", "guests", "verified_authority", "chat_archive", "upload_max_file_mb", "upload_max_total_mb", "upload_confirm_lower"] as const;

export type WebSettingsBody = {
  echo?: boolean;
  notifyLogin?: WebConfig["notify_login"];
  /** #1218: the Log tab on (true) or off (false). */
  logTab?: boolean;
  /** AGEND-181: thinking in the chat timeline (web.log_thinking; default off). */
  logThinking?: boolean;
  /** #2122: the usage report over the public link (web.usage_report_on_public_link; M-3278: on by default). */
  usageOnPublicLink?: boolean;
  dashboardPreview?: boolean;
  /** #2661: Office levels (web.office_levels). */
  officeLevels?: boolean;
  /** #2911 (7): CDN libraries in HTML previews (web.preview_cdn). */
  previewCdn?: boolean;
  /** Refs #3061 (P2b): the QR code on the new-device sign-in page (web.login_qr). */
  loginQr?: boolean;
  publicLink?: NonNullable<WebConfig["public_link"]>;
  session: Record<string, number | null> | null;
  /** #3708: `session.public_link` — the public link's own limits (idle_minutes, absolute_hours). */
  publicLinkSession?: Record<string, number | null> | null;
  terminal: Record<string, boolean | number | null> | null;
  /** #1920 phase 3: guest sign-in (Settings → Web sign-ins → Guests). */
  guests?: GuestsPatch;
  /** #1939 S2a: web authority (Settings → Web → Web authority). */
  verifiedAuthority?: VerifiedAuthorityPatch;
  /**
   * M-3281: `chat_archive.files_max_gb` — the archived chat files' size limit (GB; null: back to the default, 5). Lowering it
   * below what is kept removes the oldest files, so that write carries `confirm_remove: true` (the page's confirmation that
   * named how much goes); without it the handler refuses with what would be removed.
   */
  chatArchive?: { filesMaxGb: number | null; confirmRemove: boolean };
  /**
   * M-4244: `upload_max_file_mb` / `upload_max_total_mb` — the web chat's upload limits (whole MB, UPLOAD_MB_RANGE; null:
   * back to the default, 50 / 100). A file above the whole message's limit is allowed as the validator allows it (with its
   * warning): what applies is the smaller (uploadLimits()). Prism on #4963: a change that lowers the ceiling of files
   * already served (servedCeilingBytes) is saved only with `upload_confirm_lower: true`, the page's confirmation naming the
   * new ceiling; the handler refuses it otherwise (409 confirm_lower, with that ceiling), judged against the live config,
   * so a page that loaded older limits still asks.
   */
  uploads?: { fileMb?: number | null; totalMb?: number | null; confirmLower: boolean };
};
/** M-4244: one upload limit as Settings writes it: a whole number of MB in UPLOAD_MB_RANGE, or null (the default). */
function uploadMb(v: unknown): boolean {
  return v === null || (typeof v === "number" && Number.isInteger(v) && v >= UPLOAD_MB_RANGE.min && v <= UPLOAD_MB_RANGE.max);
}
/** The whole body, or what is wrong with it (the handler's 400 message). */
export function parseWebSettingsBody(body: unknown): WebSettingsBody | { error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)
    || Object.keys(body).some(key => !(WEB_SETTINGS_BODY_KEYS as readonly string[]).includes(key))) return { error: "unknown web field" };
  const patch = body as Record<string, unknown>;
  if (patch.notify_login !== undefined && typeof patch.notify_login !== "boolean" && patch.notify_login !== "dm") return { error: "notify_login must be a boolean" };
  if (patch.echo_to_channel !== undefined && typeof patch.echo_to_channel !== "boolean") return { error: "echo_to_channel must be a boolean" };
  if (patch.log_tab !== undefined && typeof patch.log_tab !== "boolean") return { error: "log_tab must be a boolean" };
  if (patch.dashboard_preview !== undefined && typeof patch.dashboard_preview !== "boolean") return { error: "dashboard_preview must be a boolean" };
  if (patch.log_thinking !== undefined && typeof patch.log_thinking !== "boolean") return { error: "log_thinking must be a boolean" };
  if (patch.usage_report_on_public_link !== undefined && typeof patch.usage_report_on_public_link !== "boolean") return { error: "usage_report_on_public_link must be a boolean" };
  if (patch.office_levels !== undefined && typeof patch.office_levels !== "boolean") return { error: "office_levels must be a boolean" };
  if (patch.preview_cdn !== undefined && typeof patch.preview_cdn !== "boolean") return { error: "preview_cdn must be a boolean" };
  if (patch.login_qr !== undefined && typeof patch.login_qr !== "boolean") return { error: "login_qr must be a boolean" };
  // Its shape only: whether the merged result fits its mode (a quick tunnel's 1..480, auto_open only with a hostname) is
  // the validator's, run on the whole result by the gate's projection and by the handler.
  if (patch.public_link !== undefined && !publicLinkPatchShape(patch.public_link)) return { error: "invalid public_link settings" };
  // #2793: its one feature, Canvas Worker effects, was removed; a stale page's switch is refused, not stored.
  if (patch.experimental !== undefined) return { error: "Canvas Worker effects were removed; experimental has nothing to set" };
  const session = webSessionPatch(patch.session);
  const publicLinkSession = webPublicLinkSessionPatch(patch.session);
  if (session === "invalid" || publicLinkSession === "invalid") return { error: "session must be { local?: { absolute_hours?, idle_hours? }, public_link?: { absolute_hours?, idle_minutes? } } with numbers or null" };
  const terminal = webTerminalPatch(patch.web_terminal);
  if (terminal === "invalid") return { error: "web_terminal must be { enabled?: boolean|null, ttl_minutes?: 1..20|null }" };
  const guests = guestsPatch(patch.guests);
  if (guests === "invalid") return { error: "guests must be { enabled?, chat?: boolean|null, open_instances?: { <connection>: [instance…]|null }, narrow?: { \"<connection>:<user>\": [instance…]|null }, grants?: { \"<connection>:<user>\": { name?, instances: [instance…] }|null } }" };
  const verifiedAuthority = verifiedAuthorityPatch(patch.verified_authority);
  if (verifiedAuthority === "invalid") return { error: "verified_authority must be { enabled?, loopback_only?: boolean|null, max_session_hours?: number|null }" };
  if (patch.upload_max_file_mb !== undefined && !uploadMb(patch.upload_max_file_mb)) return { error: `upload_max_file_mb must be a whole number from ${UPLOAD_MB_RANGE.min} to ${UPLOAD_MB_RANGE.max}, or null` };
  if (patch.upload_max_total_mb !== undefined && !uploadMb(patch.upload_max_total_mb)) return { error: `upload_max_total_mb must be a whole number from ${UPLOAD_MB_RANGE.min} to ${UPLOAD_MB_RANGE.max}, or null` };
  if (patch.upload_confirm_lower !== undefined && typeof patch.upload_confirm_lower !== "boolean") return { error: "upload_confirm_lower must be a boolean" };
  const uploads = patch.upload_max_file_mb !== undefined || patch.upload_max_total_mb !== undefined ? {
    confirmLower: patch.upload_confirm_lower === true,
    ...(patch.upload_max_file_mb !== undefined ? { fileMb: patch.upload_max_file_mb as number | null } : {}),
    ...(patch.upload_max_total_mb !== undefined ? { totalMb: patch.upload_max_total_mb as number | null } : {}),
  } : null;
  const chatArchive = chatArchivePatch(patch.chat_archive);
  if (chatArchive === "invalid") return { error: "chat_archive must be { files_max_gb: 0..100000|null, confirm_remove?: boolean }" };
  return {
    ...(patch.notify_login !== undefined ? { notifyLogin: patch.notify_login as WebConfig["notify_login"] } : {}),
    ...(patch.echo_to_channel !== undefined ? { echo: patch.echo_to_channel as boolean } : {}),
    ...(patch.log_tab !== undefined ? { logTab: patch.log_tab as boolean } : {}),
    ...(patch.dashboard_preview !== undefined ? { dashboardPreview: patch.dashboard_preview as boolean } : {}),
    ...(patch.log_thinking !== undefined ? { logThinking: patch.log_thinking as boolean } : {}),
    ...(patch.usage_report_on_public_link !== undefined ? { usageOnPublicLink: patch.usage_report_on_public_link as boolean } : {}),
    ...(patch.office_levels !== undefined ? { officeLevels: patch.office_levels as boolean } : {}),
    ...(patch.preview_cdn !== undefined ? { previewCdn: patch.preview_cdn as boolean } : {}),
    ...(patch.login_qr !== undefined ? { loginQr: patch.login_qr as boolean } : {}),
    ...(patch.public_link !== undefined ? { publicLink: patch.public_link as NonNullable<WebConfig["public_link"]> } : {}),
    ...(guests ? { guests } : {}),
    ...(verifiedAuthority ? { verifiedAuthority } : {}),
    ...(chatArchive ? { chatArchive } : {}),
    ...(uploads ? { uploads } : {}),
    ...(publicLinkSession ? { publicLinkSession } : {}),
    session, terminal,
  };
}

/** M-3281: the bounds of `web.chat_archive.files_max_gb` (GB), as the validator's. */
export const CHAT_ARCHIVE_FILES_GB = { min: 0, max: 100_000 } as const;
/** M-3281: `chat_archive` as Settings writes it — only `files_max_gb` (retention_days stays fleet.yaml's). */
function chatArchivePatch(v: unknown): { filesMaxGb: number | null; confirmRemove: boolean } | null | "invalid" {
  if (v === undefined) return null;
  if (!v || typeof v !== "object" || Array.isArray(v)) return "invalid";
  const o = v as Record<string, unknown>;
  if (Object.keys(o).some(k => k !== "files_max_gb" && k !== "confirm_remove") || !("files_max_gb" in o)) return "invalid";
  const gb = o.files_max_gb;
  if (gb !== null && (typeof gb !== "number" || !Number.isFinite(gb) || gb < CHAT_ARCHIVE_FILES_GB.min || gb > CHAT_ARCHIVE_FILES_GB.max)) return "invalid";
  if (o.confirm_remove !== undefined && typeof o.confirm_remove !== "boolean") return "invalid";
  return { filesMaxGb: gb as number | null, confirmRemove: o.confirm_remove === true };
}

/**
 * #1920 phase 3: `guests` — `{ enabled?, chat?: boolean | null, open_instances?: { <connection id>: [instance…] | null },
 * narrow?: { "<connection id>:<user id>": [instance…] | null } }`; null = back to the default (the key leaves fleet.yaml).
 * M-3276: `session?: { absolute_hours?: number | null, idle_minutes?: number | null }` — a guest's sign-in limits (Settings →
 * Access & security → Guests). Names and numbers are checked for shape here; the validator judges the whole result (its
 * bounds, idle ≤ absolute).
 */
export type GuestsPatch = {
  enabled?: boolean | null;
  chat?: boolean | null;
  open_instances?: Record<string, string[] | null>;
  narrow?: Record<string, string[] | null>;
  /** #2348: per `<connection id>:<user id>` — the grant (replaced whole), or null to remove it. */
  grants?: Record<string, { name?: string; instances: string[]; level?: "trusted" } | null>;
  /** M-3276: the guest session limits, each a number or null (back to the default). */
  session?: { absolute_hours?: number | null; idle_minutes?: number | null };
  /**
   * M-3734 (Prism #4461 P2): a precondition, never written — each named person's grant as the page showed it (null: none),
   * or "unset": no grants saved yet (#1920's derived access). Checked when the change is admitted and again when it
   * applies (a confirmation's replay): a grant changed since it was read refuses the whole save (409), so a whole-grant
   * write never puts back what someone else changed meanwhile, and what the page warned about is what is written.
   */
  if_grants?: Record<string, { name?: string; instances: string[]; level?: "trusted" } | null> | "unset";
};
const GUEST_ACCOUNT_KEY = /^[A-Za-z0-9_.-]{1,64}:[0-9A-Za-z_-]{1,64}$/;
/** #2348: one grant as the patch carries it: `{ name?, instances, level? }`, or null (removed). #2855: level "chat" (the
 * default) is kept as no level at all; "trusted" is kept. */
function guestGrant(v: unknown): { name?: string; instances: string[]; level?: "trusted" } | null | "invalid" {
  if (v === null) return null;
  if (!v || typeof v !== "object" || Array.isArray(v)) return "invalid";
  const g = v as Record<string, unknown>;
  if (Object.keys(g).some((k) => k !== "name" && k !== "instances" && k !== "level")) return "invalid";
  if (g.name !== undefined && (typeof g.name !== "string" || g.name.length > 100)) return "invalid";
  if (g.level !== undefined && g.level !== "chat" && g.level !== "trusted") return "invalid";
  const instances = guestList(g.instances);
  if (instances === "invalid" || instances === null) return "invalid";
  return { ...(typeof g.name === "string" && g.name ? { name: g.name } : {}), instances, ...(g.level === "trusted" ? { level: "trusted" as const } : {}) };
}
const GUEST_LIST_MAX = 200;
function guestList(v: unknown): string[] | null | "invalid" {
  if (v === null) return null;
  if (!Array.isArray(v) || v.length > GUEST_LIST_MAX || v.some((n) => typeof n !== "string" || !n || n.length > 128) || new Set(v).size !== v.length) return "invalid";
  return [...v] as string[];
}
function guestMap(v: unknown, key: RegExp): Record<string, string[] | null> | null | "invalid" {
  if (v === undefined) return null;
  if (!v || typeof v !== "object" || Array.isArray(v)) return "invalid";
  const out: Record<string, string[] | null> = Object.create(null);
  for (const [k, raw] of Object.entries(v)) {
    if (!key.test(k)) return "invalid";
    const list = guestList(raw);
    if (list === "invalid") return "invalid";
    out[k] = list;
  }
  return Object.keys(out).length ? out : null;
}
export function guestsPatch(raw: unknown): GuestsPatch | null | "invalid" {
  if (raw === undefined) return null;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "invalid";
  const out: GuestsPatch = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k === "enabled" || k === "chat") { if (v !== null && typeof v !== "boolean") return "invalid"; out[k] = v as boolean | null; continue; }
    if (k === "open_instances" || k === "narrow") {
      const map = guestMap(v, k === "narrow" ? GUEST_ACCOUNT_KEY : /^[A-Za-z0-9_.-]{1,64}$/);
      if (map === "invalid") return "invalid";
      if (map) out[k] = map;
      continue;
    }
    if (k === "session") {
      if (!v || typeof v !== "object" || Array.isArray(v)) return "invalid";
      const session: { absolute_hours?: number | null; idle_minutes?: number | null } = {};
      for (const [key, n] of Object.entries(v)) {
        if ((key !== "absolute_hours" && key !== "idle_minutes") || (n !== null && (typeof n !== "number" || !Number.isFinite(n)))) return "invalid";
        session[key] = n as number | null;
      }
      if (Object.keys(session).length) out.session = session;
      continue;
    }
    if (k === "if_grants") {
      if (v === "unset") { out.if_grants = "unset"; continue; }
      if (!v || typeof v !== "object" || Array.isArray(v)) return "invalid";
      const expected: Record<string, { name?: string; instances: string[]; level?: "trusted" } | null> = Object.create(null);
      const entries = Object.entries(v);
      if (!entries.length || entries.length > 500) return "invalid";
      for (const [key, raw] of entries) {
        if (!GUEST_ACCOUNT_KEY.test(key)) return "invalid";
        const grant = guestGrant(raw);
        if (grant === "invalid") return "invalid";
        expected[key] = grant;
      }
      out.if_grants = expected;
      continue;
    }
    if (k === "grants") {
      if (!v || typeof v !== "object" || Array.isArray(v)) return "invalid";
      const grants: Record<string, { name?: string; instances: string[] } | null> = Object.create(null);
      const entries = Object.entries(v);
      if (entries.length > 500) return "invalid";
      for (const [key, raw] of entries) {
        if (!GUEST_ACCOUNT_KEY.test(key)) return "invalid";
        const grant = guestGrant(raw);
        if (grant === "invalid") return "invalid";
        grants[key] = grant;
      }
      // #2365 review: `{}` is meaningful — it makes grants the scope with no one in it (default deny), so it is kept.
      out.grants = grants;
      continue;
    }
    return "invalid";
  }
  return Object.keys(out).length ? out : null;
}
/**
 * M-3734: why a guests patch's precondition (`if_grants`) no longer holds against `current` (web.guests now), or null when
 * it holds or there is none. A grant is compared as the patch carries one: its name, its agents in order, its level.
 */
export function guestsPreconditionFailure(current: WebGuestsConfig | undefined, patch: GuestsPatch): { account?: string } | null {
  const want = patch.if_grants;
  if (!want) return null;
  const saved = current?.grants;
  if (want === "unset") return saved === undefined ? null : {};
  if (saved === undefined) return { account: Object.keys(want)[0] };
  const norm = (g: unknown) => {
    const v = guestGrant(g);
    return v && v !== "invalid" ? JSON.stringify([v.name ?? "", v.instances, v.level ?? "chat"]) : v === null ? "none" : "invalid";
  };
  for (const [account, grant] of Object.entries(want)) {
    const have = Object.hasOwn(saved, account) ? saved[account] : null;
    if (norm(have) !== norm(grant)) return { account };
  }
  return null;
}

/**
 * M-3734 (Prism #4461 R1): "Start from today's guests" (`if_grants: "unset"` with `grants`) must be today's derived access
 * exactly — each guest with any agent now gets a grant of exactly those agents, and no one else gets one. Checked against
 * the scopes the fleet computes now (`scopes`: each account's derived agents; undefined: not known here, refused), when
 * the save is admitted and again as it applies, so access narrowed since the page read it is never put back.
 */
export function guestsConversionFailure(patch: GuestsPatch, scopes: Record<string, string[]> | undefined): { account?: string } | null {
  if (patch.if_grants !== "unset" || !patch.grants) return null;
  if (!scopes) return {};
  const now = new Map(Object.entries(scopes).filter(([, list]) => Array.isArray(list) && list.length > 0));
  const asked = Object.entries(patch.grants).filter(([, grant]) => grant && grant.instances.length > 0);
  if (asked.length !== now.size) return { account: [...now.keys()].find((k) => !asked.some(([a]) => a === k)) ?? asked.find(([a]) => !now.has(a))?.[0] };
  const same = (a: string[], b: string[]) => a.length === b.length && [...a].sort().every((n, i) => n === [...b].sort()[i]);
  for (const [account, grant] of asked) if (!now.has(account) || !same(grant!.instances, now.get(account)!)) return { account };
  return null;
}

/** `web.guests` after a patch (a copy; null removes; an emptied map leaves; nothing left: undefined), and the file edits. */
export function applyGuestsPatch(current: WebGuestsConfig | undefined, patch: GuestsPatch):
  { next: WebGuestsConfig | undefined; changes: Array<{ path: string[]; value: unknown; remove?: true }> } {
  const next: WebGuestsConfig = { ...current };
  const changes: Array<{ path: string[]; value: unknown; remove?: true }> = [];
  for (const key of ["enabled", "chat"] as const) {
    if (!(key in patch)) continue;
    const v = patch[key];
    if (v === null || v === undefined) { delete next[key]; changes.push({ path: ["web", "guests", key], value: undefined, remove: true }); }
    else { next[key] = v; changes.push({ path: ["web", "guests", key], value: v }); }
  }
  for (const key of ["open_instances", "narrow"] as const) {
    const map = patch[key];
    if (!map) continue;
    // Keyed by name (a connection, an account): own keys only, never a prototype's.
    const merged: Record<string, string[]> = Object.create(null);
    for (const [k, list] of Object.entries(current?.[key] ?? {})) merged[k] = list;
    for (const [k, list] of Object.entries(map)) {
      if (list === null) { delete merged[k]; changes.push({ path: ["web", "guests", key, k], value: undefined, remove: true }); }
      else { merged[k] = list; changes.push({ path: ["web", "guests", key, k], value: list }); }
    }
    if (Object.keys(merged).length) next[key] = { ...merged }; else delete next[key];
  }
  // M-3276: the session limits, key by key (null removes one; an emptied session leaves).
  if (patch.session) {
    const merged: { absolute_hours?: number; idle_minutes?: number } = { ...(current?.session ?? {}) };
    for (const key of ["absolute_hours", "idle_minutes"] as const) {
      if (!(key in patch.session)) continue;
      const v = patch.session[key];
      if (v === null || v === undefined) { delete merged[key]; changes.push({ path: ["web", "guests", "session", key], value: undefined, remove: true }); }
      else { merged[key] = v; changes.push({ path: ["web", "guests", "session", key], value: v }); }
    }
    if (Object.keys(merged).length) next.session = merged; else delete next.session;
  }
  // #2348: grants, each replaced whole or removed. An emptied map stays ({}): its presence is what makes grants the
  // only scope, and taking the last person's access away must not bring the derived scope back.
  if (patch.grants) {
    const merged: Record<string, { name?: string; instances: string[] }> = Object.create(null);
    for (const [k, grant] of Object.entries(current?.grants ?? {})) merged[k] = grant;
    for (const [k, grant] of Object.entries(patch.grants)) {
      if (grant === null) { delete merged[k]; changes.push({ path: ["web", "guests", "grants", k], value: undefined, remove: true }); }
      else { merged[k] = grant; changes.push({ path: ["web", "guests", "grants", k], value: grant }); }
    }
    next.grants = { ...merged };
    // Written when the map ends up empty — the last one removed, or grants turned on with no one in them yet.
    if (!Object.keys(merged).length) changes.push({ path: ["web", "guests", "grants"], value: {} });
  }
  return { next: Object.keys(next).length ? next : undefined, changes };
}

/**
 * #1939 S2a: `verified_authority` — `{ enabled?, loopback_only?: boolean | null, max_session_hours?: number | null }`; null
 * = back to the default (the key leaves fleet.yaml). The validator judges the hours' bounds; settings-change.ts which
 * change loosens it.
 */
export type VerifiedAuthorityPatch = {
  enabled?: boolean | null;
  loopback_only?: boolean | null;
  max_session_hours?: number | null;
  named_link?: boolean | null;
  quick_link?: boolean | null;
};
export function verifiedAuthorityPatch(raw: unknown): VerifiedAuthorityPatch | null | "invalid" {
  if (raw === undefined) return null;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "invalid";
  const out: VerifiedAuthorityPatch = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k === "enabled" || k === "loopback_only" || k === "named_link" || k === "quick_link") { if (v !== null && typeof v !== "boolean") return "invalid"; out[k] = v as boolean | null; continue; }
    if (k === "max_session_hours") { if (v !== null && !(typeof v === "number" && Number.isFinite(v))) return "invalid"; out[k] = v as number | null; continue; }
    return "invalid";
  }
  return Object.keys(out).length ? out : null;
}
/** `web.verified_authority` after a patch (a copy; null removes; nothing left: undefined), and the file edits. */
export function applyVerifiedAuthorityPatch(current: WebVerifiedAuthorityConfig | undefined, patch: VerifiedAuthorityPatch):
  { next: WebVerifiedAuthorityConfig | undefined; changes: Array<{ path: string[]; value: unknown; remove?: true }> } {
  const next: WebVerifiedAuthorityConfig = { ...current };
  const changes: Array<{ path: string[]; value: unknown; remove?: true }> = [];
  for (const key of ["enabled", "loopback_only", "max_session_hours", "named_link", "quick_link"] as const) {
    if (!(key in patch)) continue;
    const v = patch[key];
    if (v === null || v === undefined) { delete next[key]; changes.push({ path: ["web", "verified_authority", key], value: undefined, remove: true }); }
    else { (next as Record<string, unknown>)[key] = v; changes.push({ path: ["web", "verified_authority", key], value: v }); }
  }
  return { next: Object.keys(next).length ? next : undefined, changes };
}

/** `session`: `{ local?: {…}, public_link?: {…} }` — its `local` part, `{ absolute_hours?, idle_hours? }` with numbers or null. */
export function webSessionPatch(raw: unknown): Record<string, number | null> | null | "invalid" {
  return sessionPart(raw, "local", ["absolute_hours", "idle_hours"]);
}
/** #3708: its `public_link` part, `{ absolute_hours?, idle_minutes? }` with numbers or null (bounds: the validator's). */
export function webPublicLinkSessionPatch(raw: unknown): Record<string, number | null> | null | "invalid" {
  return sessionPart(raw, "public_link", ["absolute_hours", "idle_minutes"]);
}
function sessionPart(raw: unknown, part: "local" | "public_link", keys: readonly string[]): Record<string, number | null> | null | "invalid" {
  if (raw === undefined) return null;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "invalid";
  if (Object.keys(raw).some(k => k !== "local" && k !== "public_link")) return "invalid";
  const value = (raw as Record<string, unknown>)[part];
  if (value === undefined) return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) return "invalid";
  const out: Record<string, number | null> = {};
  for (const [k, v] of Object.entries(value)) {
    if (!keys.includes(k) || !(v === null || (typeof v === "number" && Number.isFinite(v)))) return "invalid";
    out[k] = v as number | null;
  }
  return Object.keys(out).length ? out : null;
}

/** `web_terminal`: `{ enabled?: boolean | null, ttl_minutes?: 1..20 | null }` — nothing else (bind, tunnel: fleet.yaml). */
export function webTerminalPatch(raw: unknown): Record<string, boolean | number | null> | null | "invalid" {
  if (raw === undefined) return null;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "invalid";
  const out: Record<string, boolean | number | null> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k === "enabled" && (v === null || typeof v === "boolean")) out[k] = v;
    else if (k === "ttl_minutes" && (v === null || (typeof v === "number" && Number.isInteger(v)
      && v >= WEB_TERMINAL_TTL_MINUTES.min && v <= WEB_TERMINAL_TTL_MINUTES.max))) out[k] = v;
    else return "invalid";
  }
  return Object.keys(out).length ? out : null;
}

/**
 * #1629 r4.1 Q3 (b): a PUT /api/settings/fleet/appearance body — the identity card's upload limits and the picture
 * quota, `{ portrait?: { max_width?, max_height?, max_kib? }, banner?: {…}, instance_quota?: { files?, mib? } }`, each a
 * whole number or null (back to the default). Read the same way by the confirmation gate and the handler. Bounds are
 * not checked here: the loader clamps (web-appearance-limits.ts), and a value beyond a bound is stored as written and
 * said so — Settings shows the effective value next to it.
 */
export const APPEARANCE_SETTINGS_FIELDS: Readonly<Record<string, readonly string[]>> = {
  portrait: ["max_width", "max_height", "max_kib"],
  banner: ["max_width", "max_height", "max_kib"],
  instance_quota: ["files", "mib"],
};
export type AppearanceSettingsChange = { group: string; key: string; value: number | null };
export function parseAppearanceSettingsBody(body: unknown): AppearanceSettingsChange[] | { error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "expected an object" };
  const changes: AppearanceSettingsChange[] = [];
  for (const [group, raw] of Object.entries(body)) {
    const fields = Object.hasOwn(APPEARANCE_SETTINGS_FIELDS, group) ? APPEARANCE_SETTINGS_FIELDS[group]! : null;
    if (!fields) return { error: `unknown appearance field: ${group}` };
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { error: `${group} must be an object` };
    for (const [key, value] of Object.entries(raw)) {
      if (!fields.includes(key)) return { error: `unknown appearance field: ${group}.${key}` };
      if (value !== null && !(typeof value === "number" && Number.isSafeInteger(value) && value > 0)) return { error: `${group}.${key} must be a whole number or null` };
      changes.push({ group, key, value: value as number | null });
    }
  }
  return changes;
}

/** `web.appearance` after `changes` (a copy; a key set to null leaves, an emptied group leaves; nothing left: undefined). */
export function applyAppearanceChanges(current: unknown, changes: readonly AppearanceSettingsChange[]): Record<string, Record<string, number>> | undefined {
  const out: Record<string, Record<string, number>> = {};
  if (current && typeof current === "object" && !Array.isArray(current)) {
    for (const [g, v] of Object.entries(current)) if (v && typeof v === "object" && !Array.isArray(v)) out[g] = { ...(v as Record<string, number>) };
  }
  for (const c of changes) {
    const group = (out[c.group] ??= {});
    if (c.value === null) delete group[c.key]; else group[c.key] = c.value;
    if (!Object.keys(group).length) delete out[c.group];
  }
  return Object.keys(out).length ? out : undefined;
}
