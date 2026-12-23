/**
 * Server-side web sessions.
 *
 * The cookie is an opaque 256-bit random id and nothing else: it is not derived
 * from `web.token`, from a login code, or from anything a guess could be
 * checked against offline. The server keeps only `sha256(id)`, so neither the
 * process nor the file on disk can be replayed as a cookie.
 *
 * What that buys over the old `sha256(web.token)` cookie:
 * - it expires on the *server* (absolute cap + sliding idle), not only in the
 *   browser's `Max-Age`;
 * - one device can be signed out without signing out the rest;
 * - a stolen one is one session, not a value shared by every device.
 *
 * `tokenEpoch` keeps the property the old cookie had for free: `agend web-token
 * rotate` (a separate process) changes `web.token`, every record made under the
 * old one stops matching on its next request, and no restart is needed.
 *
 * Sessions are persisted (hashes only) because Settings can restart the fleet,
 * and a session that lived only in memory would sign the operator out at the
 * moment they pressed the button — with no way back except a new chat code.
 *
 * See `docs/design/web-unification-secure-login.zh-TW.md` §3.3.
 */
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export type SessionSurface = "local" | "gateway";
/**
 * `admin` may do everything the panel can; `read` is reserved for the read-only tier (design D6). #1920: `guest` is a
 * non-admin signed in as their own account (`owner`, always set), allowed only GUEST_ROUTES within a scope derived on
 * every request (web-guest-access.ts). No code issues one yet (phase 2).
 */
export type SessionTier = "admin" | "read" | "guest";

export interface SessionPolicy {
  /** Hard cap from creation; activity never extends it. */
  readonly absoluteMs: number;
  /** Slides with activity, never past the absolute cap. */
  readonly idleMs: number;
}

const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;

/**
 * Design D4. The gateway numbers are shorter because a session there is reachable from the internet. Its 8 h is the
 * longest a temporary link lives (user, 2026-10-29): a session over the link may last as long as the link, and never
 * longer than the tier's own policy or the link itself (`exposureEnd`).
 */
export const DEFAULT_SESSION_POLICY: Readonly<Record<SessionSurface, SessionPolicy>> = {
  local: { absoluteMs: 48 * HOUR, idleMs: 48 * HOUR },   // #1670: two days without signing in again (user, 2026-10-12)
  gateway: { absoluteMs: 8 * HOUR, idleMs: 30 * MINUTE },
};

/**
 * #1620: the bounds an operator may set the LOCAL policy within (`web.session.local.*`, in hours). The gateway's own
 * bounds are PUBLIC_LINK_SESSION_BOUNDS (#3708), and they apply only with a fixed hostname.
 */
export const LOCAL_SESSION_HOURS = { min: 1, max: 720 } as const;

/**
 * #1620: the local policy `web.session.local` asks for, or the default for what it leaves out. Defensive — a value the
 * validator would refuse never gives a looser policy than asked for or than the default: below the minimum is the
 * minimum, above the maximum or not a number is the default, and an idle window above the absolute limit is cut to it
 * (#1622 review).
 */
export function localSessionPolicy(cfg: { absolute_hours?: unknown; idle_hours?: unknown } | undefined): SessionPolicy {
  const def = DEFAULT_SESSION_POLICY.local;
  const ms = (v: unknown, fallback: number): number => typeof v !== "number" || !Number.isFinite(v) || v > LOCAL_SESSION_HOURS.max ? fallback
    : Math.max(v, LOCAL_SESSION_HOURS.min) * HOUR;
  const absoluteMs = ms(cfg?.absolute_hours, def.absoluteMs);
  return { absoluteMs, idleMs: Math.min(ms(cfg?.idle_hours, def.idleMs), absoluteMs) };
}

/**
 * #1920 §5.4: a guest's session — by default shorter than an admin's (12 h / 2 h), never longer than the surface's own
 * policy (on this computer `web.session.local`; on the public link the link's limits, and the link's own end, win).
 * M-3276 (the user, 11-17): `web.guests.session` may go as far as an admin's own — absolute 1–720 h (LOCAL_SESSION_HOURS),
 * idle 15 min–720 h (in minutes).
 */
export const GUEST_SESSION_POLICY: SessionPolicy = { absoluteMs: 12 * HOUR, idleMs: 2 * HOUR };
export const GUEST_SESSION_BOUNDS = { absoluteHours: { min: 1, max: LOCAL_SESSION_HOURS.max }, idleMinutes: { min: 15, max: LOCAL_SESSION_HOURS.max * 60 } } as const;

/** The guest policy `web.guests.session` asks for, or the default for what it leaves out; defensive as localSessionPolicy. */
export function guestSessionPolicy(cfg: { absolute_hours?: unknown; idle_minutes?: unknown } | undefined): SessionPolicy {
  const { absoluteHours: a, idleMinutes: i } = GUEST_SESSION_BOUNDS;
  const ms = (v: unknown, min: number, max: number, unit: number, fallback: number): number =>
    typeof v !== "number" || !Number.isFinite(v) || v > max ? fallback : Math.max(v, min) * unit;
  const absoluteMs = ms(cfg?.absolute_hours, a.min, a.max, HOUR, GUEST_SESSION_POLICY.absoluteMs);
  return { absoluteMs, idleMs: Math.min(ms(cfg?.idle_minutes, i.min, i.max, MINUTE, GUEST_SESSION_POLICY.idleMs), absoluteMs) };
}

/**
 * #3708: the public link's (gateway) limits, `web.session.public_link`: idle 5 min–24 h, absolute 1 h–7 days. They take
 * effect only with a fixed hostname (a named tunnel, `web.public_link.hostname`); on a quick tunnel a value can only
 * shorten the defaults (30 min / 8 h), never lengthen them. Never longer than the account's own policy either
 * (policyFor: `web.session.local` for an admin, `web.guests.session` for a guest).
 */
export const PUBLIC_LINK_SESSION_BOUNDS = { idleMinutes: { min: 5, max: 1440 }, absoluteHours: { min: 1, max: 168 } } as const;

/**
 * #3708: the public-link policy `web.session.public_link` asks for, defensive as localSessionPolicy: below the minimum is
 * the minimum, above the maximum or not a number is the default, idle cut to absolute. `named` false (a quick tunnel):
 * the defaults are a ceiling.
 */
export function publicLinkSessionPolicy(cfg: { absolute_hours?: unknown; idle_minutes?: unknown } | undefined, named: boolean): SessionPolicy {
  const def = DEFAULT_SESSION_POLICY.gateway, { absoluteHours: a, idleMinutes: i } = PUBLIC_LINK_SESSION_BOUNDS;
  const ms = (v: unknown, min: number, max: number, unit: number, fallback: number): number =>
    typeof v !== "number" || !Number.isFinite(v) || v > max ? fallback : Math.max(v, min) * unit;
  const asked = { absoluteMs: ms(cfg?.absolute_hours, a.min, a.max, HOUR, def.absoluteMs), idleMs: ms(cfg?.idle_minutes, i.min, i.max, MINUTE, def.idleMs) };
  return shorter(asked, named ? asked : def);
}

/** The tighter of two policies, its idle window never past its absolute one. */
function shorter(a: SessionPolicy, b: SessionPolicy): SessionPolicy {
  const absoluteMs = Math.min(a.absoluteMs, b.absoluteMs);
  return { absoluteMs, idleMs: Math.min(a.idleMs, b.idleMs, absoluteMs) };
}

/** More than this and the least recently used one is dropped (#1920: admins' and read sessions; guests count apart). */
export const MAX_WEB_SESSIONS = 8;
/** #1920: guests never push an admin out — their own caps, the least recently used of their kind dropped first. */
export const MAX_GUEST_SESSIONS = 64;
export const MAX_GUEST_SESSIONS_PER_ACCOUNT = 4;

/** `lastSeen` is only written to disk this often; creation and revocation always write. */
export const SESSION_PERSIST_DEBOUNCE_MS = 60 * 1000;

const SESSION_ID_PATTERN = /^[0-9a-f]{64}$/;
const HASH_PATTERN = /^[0-9a-f]{64}$/;
const HANDLE_PATTERN = /^[0-9a-f]{16}$/;
const LABEL_MAX = 80;

export interface SessionRecord {
  /** Opaque, safe to show and to name in a revoke request. Not the id and not its hash. */
  readonly handle: string;
  readonly idHash: string;
  readonly created: number;
  lastSeen: number;
  /** #1620: lowered (never raised) when the local policy is shortened — see WebSessionStore.limit(). */
  absoluteExpiry: number;
  idleExpiry: number;
  readonly tier: SessionTier;
  readonly surface: SessionSurface;
  /** The public link it was made over; M-3399: a fixed link's session is moved to the link's next exposure (adoptLink). */
  exposureId?: string;
  /**
   * M-3399: a fixed (named) link's identity — its configurationKey (hostname, token, port, protocol) — when made over one.
   * Its session outlives a fleet restart or update and rejoins the same link when it opens again; a hostname or token
   * change (another key) ends it. Absent over a quick link (its next hostname is a new one) and locally.
   */
  readonly linkKey?: string;
  /** What the person sees in the device list. Display only, never an input to a decision. */
  readonly label: string;
  /** `sha256(web.token)` when the session was made; a mismatch means the token was rotated. */
  readonly tokenEpoch: string;
  /**
   * #1827: the account the session was signed in as — the Discord or Telegram user its sign-in code was sent to
   * privately. Agents see web messages from it under that account's id (still `via web`), and it is the web person
   * whose name follows them across devices. None: an `agend web` code, or a session from before — the host operator.
   * For recognition only: never an authorization input (#1756 — a web message has no verified platform actor).
   */
  readonly owner?: { readonly adapterId: string; readonly userId: string };
  /**
   * #2910 D1: signed in with a code the host's own shell asked for (`agend web --code`) — never a code sent to an
   * account. On a web-only fleet such a session, on this computer, is the host operator (authority/web-authority.ts).
   * Always an admin session with no owner.
   */
  readonly host?: true;
  /**
   * #3008: signed in from outside — through the public link a web-only fleet's admin opened with "Allow connections
   * from outside" — with the authenticator app's code. On that fleet, while the switch is on, it is this computer's
   * admin too (authority/web-authority.ts). Always an admin session over the link, with no owner.
   */
  readonly remote?: "totp";
  /**
   * Refs #3061 (P2a): how the session was approved, for display only — never an input to a decision. "device": signed
   * in by a code a signed-in, owner-verified device approved (web-device-login.ts). Such a session is an ordinary admin
   * session on the local surface: no `host`, no `remote`, no owner — so it carries no owner authority until that is
   * separately verified (authority/web-authority.ts reads none of this field).
   * "totp" (M-2855): signed in with an admin's authenticator code (POST /auth/totp) as that admin's own session or the
   * web-only fleet's plain admin session — any surface, no `host`, no `remote` (the outside session says so by `remote`).
   */
  readonly via?: "device" | "totp";
}

export interface SessionSummary {
  readonly handle: string;
  readonly created: number;
  readonly lastSeen: number;
  readonly absoluteExpiry: number;
  readonly idleExpiry: number;
  readonly tier: SessionTier;
  readonly surface: SessionSurface;
  readonly label: string;
  readonly current: boolean;
  /** Refs #3061 (P2b): how it was approved — display only, never an input to a decision (sessionVia). */
  readonly via: SessionVia;
}

/**
 * Refs #3061 (P2b): how a session came to be, for the device list. "host": the code this computer's shell asked for
 * (`agend web --code`). "device": a code a signed-in owner approved on another device (web-device-login.ts). "totp": the
 * authenticator app's code, from outside. "code": any other one-time code (a chat's `/web`, for a fleet that has one).
 * Derived from what the record already carries, so a session from before this field is described too. Display only:
 * authority/web-authority.ts never reads it.
 */
export type SessionVia = "code" | "host" | "device" | "totp";
/**
 * Refs #3061 (P2b), AGEND-138: one row of Settings → Devices & sign-in (fleet-manager webDeviceRows) — one per session, of
 * any tier, on any fleet. The role is `tier` + `verified` (the app's roleName()). Nothing here signs anyone in.
 */
export interface WebDeviceRow {
  /** Opaque, what a sign-out names; not the session id and not its hash. */
  readonly handle: string;
  readonly label: string;
  readonly tier: SessionTier;
  readonly via: SessionVia;
  /** An admin session whose owner authorization is valid: the §3 verdict as it would be used from where it signs in. Display only. */
  readonly verified: boolean;
  /** The reader's own session. */
  readonly current: boolean;
  readonly surface: SessionSurface;
  readonly created: number;
  readonly lastSeen: number;
  /** The sooner of its two ends (the cap from creation, the idle window). */
  readonly expiresAt: number;
  /** May the reader sign this one out (the server checks again at the sign-out). Never true for the reader's own: that is Sign out. */
  readonly canSignOut: boolean;
  /** Why not: `owner_required` (a web-only fleet: only the verified owner) or `other_admin` (a chat fleet: only that admin). */
  readonly signOutBlocked?: "owner_required" | "other_admin";
}
export function sessionVia(record: Pick<SessionRecord, "host" | "remote" | "via">): SessionVia {
  return record.via === "device" ? "device" : record.host === true ? "host" : record.remote === "totp" || record.via === "totp" ? "totp" : "code";
}

export function sessionIdHash(sessionId: string): string {
  return createHash("sha256").update(`agend-web-session-id-v2:${sessionId}`).digest("hex");
}

/** Binds a session to the `web.token` it was issued under. */
export function tokenEpoch(webToken: string): string {
  return createHash("sha256").update(`agend-web-epoch-v1:${webToken}`).digest("hex");
}

/**
 * The value a page sends back in `X-Agend-CSRF`.
 *
 * Derived from the session id so it needs no storage, and different from the
 * cookie value so it can be handed to script that must never see the cookie.
 */
export function csrfTokenFor(sessionId: string): string {
  return createHash("sha256").update(`agend-web-csrf-v1:${sessionId}`).digest("hex");
}

/** Printable, bounded, and never empty: a label is drawn in a page by other people's code. */
export function sanitizeLabel(raw: string): string {
  const cleaned = raw.replace(/[\u0000-\u001f\u007f<>"'`&]/g, "").replace(/\s+/g, " ").trim().slice(0, LABEL_MAX);
  return cleaned || "unknown device";
}

/**
 * "Chrome on macOS" out of a User-Agent, coarse on purpose — it is a hint for a person, not a fingerprint. The desktop app adds `AgEnDDesktop/…` to its own (S-483);
 * a web page cannot change the header of a visitor's browser, but any program can send that name, as it can send "Chrome": the label proves nothing. A person would
 * pass over a notice with AgEnD's own name more easily, so it is given only to a request that came straight from this computer (`here`); any other is "Chrome".
 */
export function labelFromUserAgent(userAgent: string | undefined, here = false): string {
  if (!userAgent) return "unknown device";
  const ua = userAgent;
  const browser = here && / AgEnDDesktop\/\d/.test(ua) ? "AgEnD Desktop"
    : /Edg\//.test(ua) ? "Edge"
    : /OPR\/|Opera/.test(ua) ? "Opera"
      : /Firefox\//.test(ua) ? "Firefox"
        : /Chrome\/|CriOS\//.test(ua) ? "Chrome"
          : /Safari\//.test(ua) ? "Safari"
            : /curl\//.test(ua) ? "curl"
              : "browser";
  const os = /iPhone|iPad|iOS/.test(ua) ? "iOS"
    : /Android/.test(ua) ? "Android"
      : /Mac OS X|Macintosh/.test(ua) ? "macOS"
        : /Windows/.test(ua) ? "Windows"
          : /Linux|X11/.test(ua) ? "Linux"
            : "";
  return sanitizeLabel(os ? `${browser} on ${os}` : browser);
}

/** The three file operations the store makes, so a test can make one of them fail. */
export interface SessionFileOps {
  writeFileSync: typeof writeFileSync;
  renameSync: typeof renameSync;
  unlinkSync: typeof unlinkSync;
  /** fsync a file descriptor. Injected for tests; default is fsyncSync. */
  fsyncSync?: typeof fsyncSync;
  /** Open a path. Injected for tests; default is openSync. */
  openSync?: typeof openSync;
  /** Close a fd. Injected for tests; default is closeSync. */
  closeSync?: typeof closeSync;
}

export interface WebSessionStoreOptions {
  /** Where `web-sessions.json` lives. Omit for a memory-only store (tests). */
  readonly dataDir?: string;
  /** Override individual file operations (tests only). */
  readonly fileOps?: Partial<SessionFileOps>;
  readonly now?: () => number;
  readonly policy?: Partial<Record<SessionSurface, SessionPolicy>>;
  /**
   * #1620: the local policy, read at every check (fleet.yaml's `web.session.local`, which a Settings save or a reload
   * can change while the fleet runs). Takes precedence over `policy.local`.
   */
  readonly localPolicy?: () => SessionPolicy;
  /** #1920: a guest's policy, read at every check (`web.guests.session`); never longer than the surface's. */
  readonly guestPolicy?: () => SessionPolicy;
  /** #3708: the public link's policy in force now (`web.session.public_link`, named tunnel only); absent: `policy.gateway`. */
  readonly gatewayPolicy?: () => SessionPolicy;
  /** The wall-clock end of the public link a session is made over (null: none, or not that link): it never outlives it. */
  readonly exposureEnd?: (exposureId: string) => number | null;
  /** M-3399: the open fixed link's identity for this exposure (null: a quick link, or not the link open now). */
  readonly linkKeyOf?: (exposureId: string) => string | null;
  readonly maxSessions?: number;
  readonly onWarn?: (message: string) => void;
}

/** #1827: a bound account as the sessions file keeps it: both ids, short, one line. */
function isOwner(v: unknown): v is { adapterId: string; userId: string } {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  const id = (s: unknown) => typeof s === "string" && s.length >= 1 && s.length <= 128 && !/[\u0000-\u001f\u007f]/.test(s);
  return Object.keys(o).length === 2 && id(o.adapterId) && id(o.userId);
}

function isRecord(value: unknown): value is SessionRecord {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return typeof v.handle === "string" && HANDLE_PATTERN.test(v.handle)
    && typeof v.idHash === "string" && HASH_PATTERN.test(v.idHash)
    && typeof v.created === "number" && Number.isFinite(v.created)
    && typeof v.lastSeen === "number" && Number.isFinite(v.lastSeen)
    && typeof v.absoluteExpiry === "number" && Number.isFinite(v.absoluteExpiry)
    && typeof v.idleExpiry === "number" && Number.isFinite(v.idleExpiry)
    && (v.tier === "admin" || v.tier === "read" || (v.tier === "guest" && v.owner !== undefined))
    && (v.surface === "local" || v.surface === "gateway")
    && (v.exposureId === undefined || (typeof v.exposureId === "string" && /^[0-9a-f]{32}$/.test(v.exposureId)))
    && (v.linkKey === undefined || (typeof v.linkKey === "string" && /^[0-9a-f]{64}$/.test(v.linkKey) && v.surface === "gateway" && typeof v.exposureId === "string"))
    && (v.owner === undefined || isOwner(v.owner))
    && (v.host === undefined || (v.host === true && v.tier === "admin" && v.owner === undefined && v.surface === "local"))
    && (v.remote === undefined || (v.remote === "totp" && v.tier === "admin" && v.owner === undefined && v.host === undefined && v.surface === "gateway" && typeof v.exposureId === "string"))
    && (v.via === undefined || (v.via === "device" && v.tier === "admin" && v.owner === undefined && v.host === undefined && v.remote === undefined && v.surface === "local")
      || (v.via === "totp" && v.tier === "admin" && v.host === undefined && v.remote === undefined))
    && typeof v.label === "string" && v.label.length <= LABEL_MAX
    && typeof v.tokenEpoch === "string" && HASH_PATTERN.test(v.tokenEpoch);
}

/** One account, as a map key (adapter ids and user ids never hold a newline). */
const accountKey = (o: { adapterId: string; userId: string }): string => `${o.adapterId}\n${o.userId}`;

export class WebSessionStore {
  private readonly pending = new Set<string>();
  private readonly byHash = new Map<string, SessionRecord>();
  private readonly now: () => number;
  private readonly policy: Record<SessionSurface, SessionPolicy>;
  private readonly localPolicy: (() => SessionPolicy) | null;
  private readonly guestPolicy: () => SessionPolicy;
  private readonly gatewayPolicy: (() => SessionPolicy) | null;
  private readonly exposureEnd: (exposureId: string) => number | null;
  private readonly linkKeyOf: (exposureId: string) => string | null;
  private readonly maxSessions: number;
  private readonly path: string | null;
  /** #3270: where "a host session was once authorized" is kept — its own file, so a failed session save (which removes web-sessions.json) cannot forget it. */
  private readonly markerPath: string | null;
  private hostAuthorized = false;
  private readonly warn: (message: string) => void;
  private dirty = false;
  private lastPersist = 0;
  private readonly ops: SessionFileOps;
  /** The sessions the file on disk holds right now, as far as this process knows. */
  private persisted = new Set<string>();

  constructor(opts: WebSessionStoreOptions = {}) {
    this.now = opts.now ?? Date.now;
    this.policy = {
      local: opts.policy?.local ?? DEFAULT_SESSION_POLICY.local,
      gateway: opts.policy?.gateway ?? DEFAULT_SESSION_POLICY.gateway,
    };
    this.localPolicy = opts.localPolicy ?? null;
    this.guestPolicy = opts.guestPolicy ?? (() => GUEST_SESSION_POLICY);
    this.gatewayPolicy = opts.gatewayPolicy ?? null;
    this.exposureEnd = opts.exposureEnd ?? (() => null);
    this.linkKeyOf = opts.linkKeyOf ?? (() => null);
    this.maxSessions = opts.maxSessions ?? MAX_WEB_SESSIONS;
    this.path = opts.dataDir ? join(opts.dataDir, "web-sessions.json") : null;
    this.markerPath = opts.dataDir ? join(opts.dataDir, "web-host-authorized") : null;
    this.warn = opts.onWarn ?? (() => {});
    this.ops = { writeFileSync, renameSync, unlinkSync, fsyncSync, openSync, closeSync, ...opts.fileOps };
    // #3270: authorized before if the marker is there. A fleet from before the marker (or one that lost it) is recognised by
    // `load()`, from a host session recorded in the sessions file — a file that holds nothing but guest or remote sessions, or
    // an empty list, says nothing about the operator and leaves a new fleet its first-install code.
    if (this.markerPath && existsSync(this.markerPath)) this.hostAuthorized = true;
    this.load();
  }

  get size(): number { return this.byHash.size; }

  /** How long a session on this surface may sit unused before it ends. For showing people, not for deciding. */
  idleWindowMs(surface: SessionSurface, tier: SessionTier = "admin"): number { return this.policyFor(surface, tier).idleMs; }

  /**
   * The policy in force for a surface now (#1620: the local one as configured at this moment; #3708: the gateway's too).
   * #1920: a guest's is its own policy, never longer than the surface's. An admin's on the public link is never longer
   * than its own `web.session.local` either (2026-10-29: the link's cap rose to 8 h).
   */
  private policyFor(surface: SessionSurface, tier: SessionTier): SessionPolicy {
    const local = this.localPolicy ? this.localPolicy() : this.policy.local;
    if (surface === "local") return tier === "guest" ? shorter(local, this.guestPolicy()) : local;
    const gateway = this.gatewayPolicy ? this.gatewayPolicy() : this.policy.gateway;
    return shorter(gateway, tier === "guest" ? this.guestPolicy() : local);
  }

  /**
   * #1620: a session's limits under the policy in force NOW. Shortening takes effect on existing sessions: the
   * absolute limit is never later than created + the current absolute window, the idle limit never later than the
   * last use + the current idle window. Lengthening never raises an existing session's absolute limit (an expired
   * or shortened session cannot be revived by a config change); the next use moves its idle limit by the new window,
   * up to that absolute limit. New sessions get the new windows whole.
   */
  private limit(record: SessionRecord): void {
    const p = this.policyFor(record.surface, record.tier);
    const absoluteExpiry = Math.min(record.absoluteExpiry, record.created + p.absoluteMs);
    const idleExpiry = Math.min(record.idleExpiry, record.lastSeen + p.idleMs, absoluteExpiry);
    if (absoluteExpiry !== record.absoluteExpiry || idleExpiry !== record.idleExpiry) {
      record.absoluteExpiry = absoluteExpiry;
      record.idleExpiry = idleExpiry;
      this.dirty = true;
    }
  }

  /**
   * Make a session. The id is returned once and never stored; the caller puts it
   * in a cookie and forgets it.
   */
  create(input: { tier: SessionTier; surface: SessionSurface; label: string; tokenEpoch: string; exposureId?: string; pending?: boolean; owner?: { adapterId: string; userId: string }; host?: true; remote?: "totp"; via?: "device" | "totp" }): { sessionId: string; record: SessionRecord } {
    // #1920: a guest is always someone's own account; never a guest of nobody.
    if (input.tier === "guest" && !input.owner) throw new Error("a guest session needs its owner");
    const now = this.now();
    this.purgeExpired(now);
    const sessionId = randomBytes(32).toString("hex");
    const policy = this.policyFor(input.surface, input.tier);
    const linkEnd = input.exposureId ? this.exposureEnd(input.exposureId) : null;
    const linkKey = input.surface === "gateway" && input.exposureId ? this.linkKeyOf(input.exposureId) : null;
    const absoluteExpiry = Math.min(now + policy.absoluteMs, linkEnd ?? Infinity);
    const record: SessionRecord = {
      handle: randomBytes(8).toString("hex"),
      idHash: sessionIdHash(sessionId),
      created: now,
      lastSeen: now,
      absoluteExpiry,
      idleExpiry: Math.min(now + policy.idleMs, absoluteExpiry),
      tier: input.tier,
      surface: input.surface,
      ...(input.exposureId ? { exposureId: input.exposureId } : {}),
      ...(linkKey && /^[0-9a-f]{64}$/.test(linkKey) ? { linkKey } : {}),
      label: sanitizeLabel(input.label),
      tokenEpoch: input.tokenEpoch,
      ...(input.owner ? { owner: { adapterId: input.owner.adapterId, userId: input.owner.userId } } : {}),
      ...(input.host === true && input.tier === "admin" && !input.owner && input.surface === "local" ? { host: true as const } : {}),
      ...(input.remote === "totp" && input.tier === "admin" && !input.owner && input.host !== true && input.surface === "gateway" && input.exposureId ? { remote: "totp" as const } : {}),
      // Refs #3061: only ever on a local admin session with nothing else that carries authority (see SessionRecord.via).
      ...(input.via === "device" && input.tier === "admin" && !input.owner && input.host !== true && !input.remote && input.surface === "local" ? { via: "device" as const } : {}),
      // M-2855: an authenticator sign-in that is not the outside session (that one says so by `remote`). Display only.
      ...(input.via === "totp" && input.tier === "admin" && input.host !== true && !input.remote ? { via: "totp" as const } : {}),
    };
    this.byHash.set(record.idHash, record);
    if (input.pending) this.pending.add(record.idHash);
    if (record.host === true) this.markHostAuthorized();
    this.enforceCaps();
    this.persistNow();
    return { sessionId, record };
  }

  /**
   * The session this id belongs to, if it is still good.
   *
   * Expiry and a rotated `web.token` are decided here, on the server, on every
   * call — nothing is taken on the cookie's word. An expired or stale record is
   * deleted as it is found so it cannot be revived by a clock or config change.
   *
   * `touch: false` is for a stream that re-checks itself on a timer: counting
   * that as activity would keep an idle session alive for as long as a tab is
   * open.
   */
  authenticate(sessionId: string | undefined, currentEpoch: string, opts: { touch?: boolean; surface?: SessionSurface; exposureId?: string } = {}): SessionRecord | null {
    if (!sessionId || !SESSION_ID_PATTERN.test(sessionId)) return null;
    const record = this.byHash.get(sessionIdHash(sessionId));
    if (!record || this.pending.has(record.idHash)) return null;
    if (record.surface !== (opts.surface ?? "local")
      || (record.surface === "gateway" && (!opts.exposureId || record.exposureId !== opts.exposureId))) return null;
    const now = this.now();
    this.limit(record);
    if (now >= record.absoluteExpiry || now >= record.idleExpiry || record.tokenEpoch !== currentEpoch) {
      this.byHash.delete(record.idHash);
      this.persistNow();
      return null;
    }
    if (opts.touch !== false) {
      record.lastSeen = now;
      record.idleExpiry = Math.min(now + this.policyFor(record.surface, record.tier).idleMs, record.absoluteExpiry);
      this.dirty = true;
      this.persistIfDue(now);
    }
    return record;
  }

  /**
   * #3270: a host session (the one `agend web`'s code makes) has EVER been made on this fleet. Set by the first one and
   * never cleared — not by signing out, not by expiry, not by rotating the token — so "no host session right now" cannot
   * pass for "first install": an operator who signs out every day never gets a first-install code. Decides whether a
   * host code may be a first-install (bootstrap) code, and withdraws an unused one the moment it turns true.
   */
  get hostEverAuthorized(): boolean { return this.hostAuthorized; }

  private markHostAuthorized(): void {
    if (this.hostAuthorized) return;
    this.hostAuthorized = true;
    if (!this.markerPath) return;
    try {
      mkdirSync(dirname(this.markerPath), { recursive: true, mode: 0o700 });
      writeFileSync(this.markerPath, `${new Date(this.now()).toISOString()}\n`, { mode: 0o600 });
    } catch (err) {
      // Kept in memory for this run; a restart that cannot read it would treat the fleet as new — say so.
      this.warn(`could not record that a host session was authorized (${(err as Error).message}): a restart may offer a first-install code again`);
    }
  }

  /** Recheck a retained server record without retaining/replaying its bearer cookie. */
  isCurrent(record: SessionRecord, currentEpoch: string): boolean {
    if (this.byHash.get(record.idHash) === record) this.limit(record);
    return this.byHash.get(record.idHash) === record && !this.pending.has(record.idHash)
      && record.tokenEpoch === currentEpoch && this.now() < record.absoluteExpiry && this.now() < record.idleExpiry;
  }

  /** A candidate has no usable credential until the public notice and final fence passed. */
  activate(sessionId: string): boolean {
    const hash = sessionIdHash(sessionId);
    const record = this.byHash.get(hash);
    if (!record || !this.pending.delete(hash)) return false;
    record.lastSeen = this.now();
    this.enforceCaps();
    this.persistNow();
    return this.byHash.has(hash);
  }

  /**
   * M-3399: the fixed link `linkKey` is open again as `exposureId` (after a restart or an update): its kept sessions rejoin
   * it. Sessions kept for another fixed link (the hostname or token changed meanwhile) end. Each keeps its own expiry.
   */
  adoptLink(linkKey: string, exposureId: string): { adopted: number; ended: string[]; durable: boolean } {
    let adopted = 0;
    const ended: string[] = [];
    for (const [hash, record] of this.byHash) {
      if (record.surface !== "gateway" || !record.linkKey || record.exposureId === exposureId) continue;
      if (record.linkKey === linkKey) { record.exposureId = exposureId; adopted++; }
      else { this.byHash.delete(hash); this.pending.delete(hash); ended.push(record.handle); }
    }
    return { adopted, ended, durable: adopted || ended.length ? this.persistNow() : true };
  }

  revokeExposure(exposureId: string): { count: number; durable: boolean } {
    let count = 0;
    for (const [hash, record] of this.byHash) {
      if (record.surface === "gateway" && record.exposureId === exposureId) {
        this.byHash.delete(hash); this.pending.delete(hash); count++;
      }
    }
    return { count, durable: this.persistNow() };
  }

  /**
   * Every live session, newest activity first. `currentIdHash` marks the caller's own. #1920: `only` keeps those a
   * non-admin may see (their own, web-guest-access.ts).
   */
  list(currentIdHash?: string, only?: (r: SessionRecord) => boolean): SessionSummary[] {
    this.purgeExpired(this.now());
    return [...this.byHash.values()].filter(r => !this.pending.has(r.idHash) && (!only || only(r)))
      .sort((a, b) => b.lastSeen - a.lastSeen)
      .map(r => ({
        handle: r.handle,
        created: r.created,
        lastSeen: r.lastSeen,
        absoluteExpiry: r.absoluteExpiry,
        idleExpiry: r.idleExpiry,
        tier: r.tier,
        surface: r.surface,
        label: r.label,
        current: r.idHash === currentIdHash,
        via: sessionVia(r),
      }));
  }

  /*
   * Every revocation says whether it is DURABLE: whether a restart could bring the revoked session back.
   * Memory forgets it at once; the file may not. A caller that reports "signed out" must not report it
   * when it is not durable — the operator would believe a session is dead that the next start revives.
   */

  /** #1920 §3.2: the accounts with a live guest session, each once — for the background room-membership reads. */
  guestOwners(): Array<{ adapterId: string; userId: string }> {
    this.purgeExpired(this.now());
    const seen = new Map<string, { adapterId: string; userId: string }>();
    for (const r of this.byHash.values()) {
      if (r.tier !== "guest" || !r.owner || this.pending.has(r.idHash)) continue;
      seen.set(`${r.owner.adapterId}\u0000${r.owner.userId}`, { adapterId: r.owner.adapterId, userId: r.owner.userId });
    }
    return [...seen.values()];
  }

  /** #1920 phase 3 (Settings → Guests): each account with a live guest session — how many, and when last seen. */
  guestActivity(): Array<{ adapterId: string; userId: string; sessions: number; lastSeen: number }> {
    this.purgeExpired(this.now());
    const by = new Map<string, { adapterId: string; userId: string; sessions: number; lastSeen: number }>();
    for (const r of this.byHash.values()) {
      if (r.tier !== "guest" || !r.owner || this.pending.has(r.idHash)) continue;
      const k = `${r.owner.adapterId}\u0000${r.owner.userId}`, cur = by.get(k);
      if (cur) { cur.sessions++; cur.lastSeen = Math.max(cur.lastSeen, r.lastSeen); }
      else by.set(k, { adapterId: r.owner.adapterId, userId: r.owner.userId, sessions: 1, lastSeen: r.lastSeen });
    }
    return [...by.values()];
  }

  /**
   * #1939 S2b: the live session with this handle (an active one, not expired — limits applied), or null. Read-only: a
   * Confirm tapped in Discord is judged against the session as it is at that moment.
   */
  findByHandle(handle: string): SessionRecord | null {
    if (!HANDLE_PATTERN.test(handle)) return null;
    const now = this.now();
    for (const record of this.byHash.values()) {
      if (record.handle !== handle || this.pending.has(record.idHash)) continue;
      this.limit(record);
      return now < record.absoluteExpiry && now < record.idleExpiry ? record : null;
    }
    return null;
  }

  /** #1920: `only` as in list() — a session it rejects is not found. */
  revokeByHandle(handle: string, only?: (r: SessionRecord) => boolean): { found: boolean; durable: boolean } {
    if (!HANDLE_PATTERN.test(handle)) return { found: false, durable: true };
    for (const [hash, record] of this.byHash) {
      if (record.handle === handle && (!only || only(record))) {
        this.byHash.delete(hash);
        this.pending.delete(hash);
        return { found: true, durable: this.persistNow() };
      }
    }
    return { found: false, durable: true };
  }

  revokeById(sessionId: string): { removed: boolean; durable: boolean } {
    if (!SESSION_ID_PATTERN.test(sessionId)) return { removed: false, durable: true };
    const hash = sessionIdHash(sessionId);
    this.pending.delete(hash);
    const removed = this.byHash.delete(hash);
    return { removed, durable: removed ? this.persistNow() : true };
  }

  /** Every session (#1920: or every one `only` keeps): how many there were, and whether the revocation is durable. */
  revokeAll(only?: (r: SessionRecord) => boolean): { count: number; durable: boolean } {
    if (only) {
      let count = 0;
      for (const [hash, record] of this.byHash) if (only(record)) { this.byHash.delete(hash); this.pending.delete(hash); count++; }
      return { count, durable: count ? this.persistNow() : true };
    }
    const count = this.byHash.size;
    this.byHash.clear();
    this.pending.clear();
    return { count, durable: this.persistNow() };
  }

  /** Write anything pending. Called on shutdown. */
  flush(): void {
    if (this.dirty) this.persistNow();
  }

  private purgeExpired(now: number): void {
    let removed = false;
    for (const [hash, record] of this.byHash) {
      this.limit(record);
      if (now >= record.absoluteExpiry || now >= record.idleExpiry) { this.byHash.delete(hash); this.pending.delete(hash); removed = true; }
    }
    if (removed) this.dirty = true;
  }

  /**
   * The caps: admins' and read sessions together; guests apart (#1920) — per account, then all guests — so a guest
   * signing in never drops an admin's session, and one account cannot fill the guests' room.
   *
   * Pending public candidates (#1490 row 20) sit in their own pool at the same cap: they must not evict an
   * active session, and admission (`activate`) then applies the active cap. Guests keep their separate caps.
   */
  private enforceCaps(): void {
    const notGuest = (r: SessionRecord) => r.tier !== "guest";
    this.enforcePool(notGuest, this.maxSessions);
    const accounts = new Set<string>();
    for (const r of this.byHash.values()) if (r.tier === "guest") accounts.add(accountKey(r.owner!));
    for (const key of accounts) {
      const mine = (r: SessionRecord) => r.tier === "guest" && accountKey(r.owner!) === key;
      this.enforcePool(mine, MAX_GUEST_SESSIONS_PER_ACCOUNT);
    }
    const guest = (r: SessionRecord) => r.tier === "guest";
    this.enforcePool(guest, MAX_GUEST_SESSIONS);
  }

  /** Cap active and pending members of `which` separately, each at `cap`, so a candidate cannot bump a live session. */
  private enforcePool(which: (r: SessionRecord) => boolean, cap: number): void {
    const active = (r: SessionRecord) => which(r) && !this.pending.has(r.idHash);
    const pending = (r: SessionRecord) => which(r) && this.pending.has(r.idHash);
    while (this.count(active) > cap) this.evictLeastRecentlyUsed(active);
    while (this.count(pending) > cap) this.evictLeastRecentlyUsed(pending);
  }

  private count(which: (r: SessionRecord) => boolean): number {
    let n = 0;
    for (const record of this.byHash.values()) if (which(record)) n++;
    return n;
  }

  private evictLeastRecentlyUsed(which: (r: SessionRecord) => boolean): void {
    let oldest: SessionRecord | null = null;
    for (const record of this.byHash.values()) {
      if (which(record) && (!oldest || record.lastSeen < oldest.lastSeen)) oldest = record;
    }
    if (oldest) { this.byHash.delete(oldest.idHash); this.pending.delete(oldest.idHash); }
  }

  private persistIfDue(now: number): void {
    if (this.dirty && now - this.lastPersist >= SESSION_PERSIST_DEBOUNCE_MS) this.persistNow();
  }

  /**
   * Write the store. Returns whether it is DURABLE: whether a restart is now unable to bring back a
   * session memory has dropped — true when the file was replaced, when the old file held nothing memory
   * dropped (it is merely behind), or when it was removed; false only when a stale file is still there.
   *
   * The failure path matters more than the success path. Memory forgets a revoked
   * session at once; if the file cannot be replaced it still holds that session, and a
   * restart would read it back — a revoked session, alive again. So when a write fails:
   * the store stays owing the disk a write (`dirty`, retried by the next change, the
   * next debounce and shutdown), and if the old file holds anything memory has since
   * dropped, the old file is removed. A restart then finds no sessions and everyone
   * signs in again, which is the failure that is safe; it says so, loudly, when even
   * that removal is impossible.
   */
  private persistNow(): boolean {
    this.lastPersist = this.now();
    if (!this.path) { this.dirty = false; return true; }
    const dir = dirname(this.path);
    const temp = `${this.path}.tmp-${process.pid}-${randomBytes(6).toString("hex")}`;
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const body = JSON.stringify({ version: 1, sessions: [...this.byHash.values()].filter(r => !this.pending.has(r.idHash)) });
      this.ops.writeFileSync(temp, body, { encoding: "utf8", mode: 0o600, flag: "wx" });
      // fsync before rename so data survives a power loss between write and rename.
      const tmpFd = (this.ops.openSync ?? openSync)(temp, "r+");
      try { (this.ops.fsyncSync ?? fsyncSync)(tmpFd); } finally { (this.ops.closeSync ?? closeSync)(tmpFd); }
      this.ops.renameSync(temp, this.path);
      // Dir fsync: best-effort; rename already succeeded so data is safe.
      // openSync is inside the try so an EACCES on the directory does not
      // propagate after rename has already succeeded.
      let dirFd: number | undefined;
      try {
        dirFd = (this.ops.openSync ?? openSync)(dir, "r");
        (this.ops.fsyncSync ?? fsyncSync)(dirFd);
      } catch { /* best effort */ } finally {
        if (dirFd !== undefined) (this.ops.closeSync ?? closeSync)(dirFd);
      }
      try { chmodSync(this.path, 0o600); } catch { /* best effort */ }
      this.persisted = new Set([...this.byHash.keys()].filter(hash => !this.pending.has(hash)));
      this.dirty = false;
      return true;
    } catch (err) {
      try { this.ops.unlinkSync(temp); } catch { /* never created or already moved */ }
      this.dirty = true;
      const message = (err as Error).message;
      const staleOnDisk = [...this.persisted].some(hash => !this.byHash.has(hash));
      if (!staleOnDisk) {
        // Nothing on disk that memory has dropped: the file is merely behind, and a restart only loses the newest sign-ins.
        this.warn(`web sessions could not be saved (will retry): ${message}`);
        return true;
      }
      try {
        this.ops.unlinkSync(this.path);
        this.persisted = new Set();
        this.warn(`web sessions could not be saved (${message}); removed the old file so a restart cannot bring back a revoked session — everyone will have to sign in again`);
        return true;
      } catch {
        this.warn(`web sessions could not be saved (${message}) and the old file could not be removed: a restart may restore sessions that were revoked since the last successful save. Fix the permissions on ${this.path}`);
        return false;
      }
    }
  }

  private load(): void {
    if (!this.path) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.path, "utf8"));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") this.warn("web sessions file is unreadable — starting with none");
      return;
    }
    const list = (parsed as { sessions?: unknown } | null)?.sessions;
    if (!Array.isArray(list)) return;
    // #3270: a host session on record — expired or not — proves this fleet has had its operator sign in (an upgrade from before
    // the marker existed); make that permanent in the marker. Nothing else in the file counts.
    if (list.some(entry => isRecord(entry) && entry.host === true)) this.markHostAuthorized();
    const now = this.now();
    for (const entry of list) {
      if (!isRecord(entry)) continue;
      const record = { ...entry };
      this.limit(record);                  // #1620: a policy shortened while the fleet was down applies at once
      if (now >= record.absoluteExpiry || now >= record.idleExpiry) continue;
      this.byHash.set(record.idHash, record);
    }
    this.enforceCaps();
    this.persisted = new Set([...this.byHash.keys()].filter(hash => !this.pending.has(hash)));
  }
}
