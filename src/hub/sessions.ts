/**
 * AgEnD Hub P1, slice 3: Hub web sessions (hub.md §1 "Web entry", §5 "S1/S3").
 *
 * - Sign-in goes through S2's directory (`signIn`), never through a fleet session, bearer token or member credential.
 * - The cookie is `__Host-agend_hub_<hubId>` (Secure, HttpOnly, Path=/, no Domain, SameSite=Strict). Only that one name
 *   is ever looked at; a fleet's cookies (`agend_session`, `__Host-agend_session`, …) are never read or parsed, and the
 *   fleet never reads this one.
 * - Mutations need the page's own origin (`Origin` = the configured webOrigin) and a CSRF token derived from the
 *   session token, which only a same-origin read of /hub/v1/session can learn.
 * - The session row and the server's switch are read on each call. The directory's eligibility on
 *   `requirePerson`/`requireAdmin` is the person's kept answer (hub.md §5 "Kept eligibility", M-4143): sign-in reads it,
 *   a 12-hour background refresh and the administrator's check read it again, and an older answer is read on use.
 *   An ineligible person's sessions end.
 * - Local-host repair sign-in is reserved: P1 refuses it (requireAdmin is the configured administrator's current
 *   directory identity).
 */
import type { AuditAddressLookup } from "./audit/addresses.js";
import type Database from "better-sqlite3";
import { readHubSqlRow, readHubSqlRows, runHubSql } from "./read-statement.js";
import { recordHubEnding, type HubPendingReason } from "./audit/pending.js";
import type { DenialReason } from "./audit/denials.js";
import { hubAcceptsOrigin } from "./web-aliases.js";
import { hubDevices, type HubDevice } from "./device-gate/devices.js";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { HubProtocolError } from "./validation.js";
import { personKeyString } from "./identity.js";
import type { HubActor, HubRequestContext, PersonKey, SignInResult } from "./types.js";
import { recentHubDirectoryAuthentication, prepareHubDirectorySessionRotation, completeHubDirectorySessionRotation, type HubDirectorySessionRotation } from "./session-directory-transition.js";
import type { HubDirectoryDecisionRequest } from "./settings-directory-decision.js";
import { HUB_ELIGIBILITY_STALE_MS, type HubCore } from "./http/core.js";
import { HUB_SESSION_DEFAULT_LIMITS, hubSessionLimits, withinHubSessionLimits } from "./session-limits.js";

/** Absolute and idle lifetimes of a Hub session by default; the administrator's own are in hub_session_limits (M-3592). */
/** Sign-in attempts: per login label in a window, and in flight in all. */
const SIGNIN_WINDOW = 5 * 60_000, SIGNIN_PER_LOGIN = 5, SIGNIN_INFLIGHT = 8, SIGNIN_KEYS = 4096;
const LOGIN_MAX = 256, PASSWORD_MAX = 1024;

const digest = (s: string) => createHash("sha256").update(s).digest("hex");
export const hubCookieName = (hubId: string) => `__Host-agend_hub_${hubId}`;
/** The CSRF token of a session: derived from its token, so it is never stored and only the session's holder can know it. */
export const hubCsrfOf = (token: string) => digest(`agend-hub-csrf\u0000${token}`);

/**
 * This Hub's session token from a Cookie header — only the exact `__Host-agend_hub_<hubId>` name, only 64 lowercase hex.
 * Every other cookie (a fleet's included) is skipped by name without its value being used.
 */
export function readHubCookie(header: string | string[] | undefined, hubId: string): string | null {
  const name = hubCookieName(hubId);
  const text = Array.isArray(header) ? header.join("; ") : header;
  if (typeof text !== "string" || text.length > 8192) return null;
  let found: string | null = null;
  for (const part of text.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0 || part.slice(0, eq).trim() !== name) continue;
    if (found !== null) return null;                    // two values for our name: neither is trusted
    found = part.slice(eq + 1).trim();
  }
  return found !== null && /^[a-f0-9]{64}$/.test(found) ? found : null;
}
export function hubSetCookie(hubId: string, token: string, maxAgeMs: number): string {
  return `${hubCookieName(hubId)}=${token}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${Math.max(0, Math.floor(maxAgeMs / 1000))}`;
}
export function hubClearCookie(hubId: string): string {
  return `${hubCookieName(hubId)}=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0`;
}

type EndingRow = Pick<SessionRow, "id" | "realm" | "object_id" | "created_at" | "seen_at" | "expires_at"> & { origin: string | null };
interface SessionRow { id: string; person: string; realm: string; object_id: string; display_name: string; login_label: string; created_at: number; seen_at: number; expires_at: number; state: string; directory_epoch: number }
export interface HubSessionView { sessionId: string; person: PersonKey; displayName: string; login: string; admin: boolean; csrf: string }

interface AttemptBudget { since: number; count: number; pending: number }
type Budgets = Map<string, AttemptBudget>;
interface Reservation { budgets: Budgets; key: string; budget: AttemptBudget }

/** Reserve before awaiting the directory so concurrent attempts cannot overbook the last slot. */
function reserveAttempt(budgets: Budgets, key: string, now: number): Reservation | "full" | "limited" {
  let budget = budgets.get(key);
  if (budget && now - budget.since >= SIGNIN_WINDOW) {
    // Let the old binds settle in their own window before starting the next one.
    if (budget.pending) return "limited";
    budget.since = now;
    budget.count = 0;
    budgets.delete(key);
    budgets.set(key, budget); // Keep windows ordered by start time.
  }
  if (!budget) {
    if (budgets.size >= SIGNIN_KEYS) {
      // At most SIGNIN_INFLIGHT older entries can be pending. Reclaim just the slot we need.
      for (const [id, item] of budgets) {
        if (now - item.since < SIGNIN_WINDOW) break;
        if (item.pending) continue;
        budgets.delete(id);
        break;
      }
      if (budgets.size >= SIGNIN_KEYS) return "full";
    }
    budget = { since: now, count: 0, pending: 0 };
    budgets.set(key, budget);
  }
  if (budget.count + budget.pending >= SIGNIN_PER_LOGIN) return "limited";
  budget.pending++;
  return { budgets, key, budget };
}

function settleAttempt(attempt: Reservation, result?: SignInResult) {
  const { budgets, key, budget } = attempt;
  budget.pending--;
  if (result?.ok) budget.count = 0;
  else if (result && result.reason !== "unavailable" && result.reason !== "backpressure") budget.count++;
  if (!budget.pending && !budget.count) budgets.delete(key);
}

/** M-5838: why a sign-in at an address with the device gate was refused before any password was checked. */
export class HubDeviceRefusal extends Error {
  constructor(readonly status: number, readonly code: "device-required" | "device-account") { super(code); }
}

export class HubSessions {
  private readonly failures: Budgets = new Map();
  private readonly accountFailures: Budgets = new Map();
  private signingIn = 0;

  constructor(private readonly core: HubCore) {}
  private attemptTime(): number { return this.core.deps.signInClock?.() ?? performance.now(); }
  private get hubId() { return this.core.deps.config.hubId; }
  isAdmin(person: PersonKey): boolean { return personKeyString(person) === personKeyString(this.core.deps.config.administrator); }

  /** Directory sign-in → a new session. Errors are generic to the browser ("denied"), bounded to the audit. */
  /** `origin`: the address the sign-in came from (at a gated address the gate's own reading, elsewhere the same-origin Origin header); one of the Hub's other addresses is kept on the session (M-4300). */
  /** `pass`: the browser's device pass, needed at an address with the device gate (M-5838); only its own account signs in there. */
  /** `refused`: told once when the sign-in is refused, with the account when the directory chose one (M-5864). */
  async signIn(login: unknown, password: unknown, origin?: unknown, pass?: unknown, refused?: (reason: DenialReason<"sign-in">, person?: PersonKey) => void, from?: AuditAddressLookup): Promise<{ token: string; view: HubSessionView; maxAgeMs: number }> {
    this.core.atomic(() => undefined); // refuse an old mount before sending credentials to its directory
    if (typeof login !== "string" || typeof password !== "string" || !login.trim() || !password
      || login.length > LOGIN_MAX || password.length > PASSWORD_MAX) throw new HubProtocolError("invalid");
    const label = login.trim();
    const key = digest(label.toLowerCase()), now = this.core.now();
    const no = (reason: DenialReason<"sign-in">, person?: PersonKey): void => { try { refused?.(reason, person); } catch { /* noting it never changes the answer */ } };
    let device: HubDevice | null;
    try { device = this.requiredDevice(origin, pass); } catch (error) { if (error instanceof HubDeviceRefusal) no("no-device"); throw error; }
    if (this.signingIn >= SIGNIN_INFLIGHT) { no("busy"); throw new HubProtocolError("backpressure"); }
    const loginAttempt = reserveAttempt(this.failures, key, this.attemptTime());
    // Unverified names cannot exhaust access for everyone. At capacity, skip tracking
    // new labels only. The in-flight limit and resolved-account checks still apply.
    if (loginAttempt === "limited") { no("limited"); throw new HubProtocolError("backpressure"); }
    // M-5838: another account's name counts against this pass, never against that account, so a pass can neither lock
    // anyone out nor try names without end.
    const deviceAttempt = device ? reserveAttempt(this.failures, digest(`device\u0000${device.id}`), this.attemptTime()) : null;
    if (deviceAttempt === "limited") { if (loginAttempt !== "full") settleAttempt(loginAttempt); no("limited", device!.person); throw new HubProtocolError("backpressure"); }
    this.signingIn++;
    let result: SignInResult | undefined;
    let account: Reservation | undefined;
    /** Undefined: the directory chose no account for the typed name. */
    let own: boolean | undefined;
    /** The account the directory chose for the typed name, for the audit only. */
    let chosen: PersonKey | undefined;
    /** At a gated address, a name that isn't the pass's own account: the same answer whether or not that name exists. */
    const otherAccount = () => !!device && own !== true && (result?.ok !== false || result.reason !== "unavailable") && !(own === undefined && result?.ok === false && result.reason === "backpressure");
    try {
      result = await this.core.directoryLogin(label, () => this.core.deps.directory.signIn(label, password, person => {
        if (account) return false; // a driver cannot reserve twice for one attempt
        chosen = person;
        if (device) { own = personKeyString(person) === personKeyString(device.person); if (!own) return false; }
        const attempt = reserveAttempt(this.accountFailures, digest(personKeyString(person)), this.attemptTime());
        if (attempt === "full" || attempt === "limited") return false;
        account = attempt;
        return true;
      }));
    } finally {
      this.signingIn--;
      const other = result !== undefined && otherAccount();
      if (loginAttempt !== "full") settleAttempt(loginAttempt, other ? undefined : result);
      if (deviceAttempt && deviceAttempt !== "full") settleAttempt(deviceAttempt, other ? { ok: false, reason: "invalid-credentials" } : undefined);
      if (account) settleAttempt(account, result);
    }
    this.core.atomic(() => undefined); // held old-directory results cannot mint a new-epoch session
    if (otherAccount()) { no("other-account", chosen); throw new HubDeviceRefusal(403, "device-account"); }
    if (!result.ok) {
      if (result.reason === "unavailable") throw new HubProtocolError("unavailable");
      no(result.reason === "backpressure" ? "limited" : "credentials", chosen);
      if (result.reason === "backpressure") throw new HubProtocolError("backpressure");
      throw new HubProtocolError("denied");
    }
    const person = result.person.key, id = personKeyString(person);
    if (device && id !== personKeyString(device.person)) throw new HubDeviceRefusal(403, "device-account");
    const token = randomBytes(32).toString("hex"), sessionId = randomUUID();
    const displayName = (result.person.displayName || result.person.login || label).slice(0, 256);
    const request = randomUUID(), maxAgeMs = this.core.atomic((db, tx) => {
      const { absoluteMs } = hubSessionLimits(db);                // M-3592: the administrator's limit at sign-in
      // A person row is created only by successful directory sign-in. Its first insertion is the durable claim
      // witness; checking it in this same transaction keeps concurrent sign-ins from claiming/auditing twice.
      const firstAdmin = this.isAdmin(person) && !readHubSqlRow(db, "SELECT 1 FROM hub_people WHERE person=?", id);
      runHubSql(db, `INSERT INTO hub_people(person, realm, object_id, display_name, login_label, status, last_checked_at) VALUES(?,?,?,?,?,'active',?)
        ON CONFLICT(person) DO UPDATE SET display_name=excluded.display_name, login_label=excluded.login_label, status='active', last_checked_at=excluded.last_checked_at`,
        id, person.realm, person.objectId, displayName, result.person.login.slice(0, LOGIN_MAX), now);
      this.core.dropKeptGroups(db, id);   // M-4150 B (Fable R2, #4805): a sign-in reads the person's AD groups again
      runHubSql(db, "INSERT INTO hub_sessions(token_hash, id, person, created_at, seen_at, expires_at, state, directory_epoch) VALUES(?,?,?,?,?,?,'active',?)",
        digest(token), sessionId, id, now, now, now + absoluteMs, this.core.directoryEpoch);
      runHubSql(db, "INSERT INTO hub_session_authentication VALUES(?,?,?)", sessionId, this.core.directoryEpoch, now);
      if (typeof origin === "string" && origin !== this.core.deps.config.webOrigin && hubAcceptsOrigin(origin, this.core.deps.config)) {
        runHubSql(db, "INSERT INTO hub_session_origins(session_id, origin) VALUES(?,?)", sessionId, origin);
      }
      if (device) {
        // The pass may have been removed while the directory answered.
        if (!hubDevices.find(db, pass, device.origin, device.person.realm, now)) throw new HubDeviceRefusal(401, "device-required");
        hubDevices.bindSession(db, sessionId, device.id);
      }
      this.core.audit(tx, { requestId: request, actor: { kind: "person", person }, action: "session.signed-in", result: "completed" });
      if (firstAdmin) this.core.audit(tx, { requestId: randomUUID(), actor: { kind: "person", person }, action: "administrator.claimed", result: "completed" });
      return absoluteMs;
    });
    if (from) this.core.deps.signedIn?.(request, from);
    return { token, maxAgeMs,
      view: { sessionId, person, displayName, login: result.person.login, admin: this.isAdmin(person), csrf: hubCsrfOf(token) } };
  }

  /** The pass a sign-in at this address needs, or null where there is no device gate. */
  private requiredDevice(origin: unknown, pass: unknown): HubDevice | null {
    if (typeof origin !== "string" || !this.core.deps.config.deviceGates?.includes(origin)) return null;
    const device = this.core.atomic(db => hubDevices.find(db, pass, origin, this.core.deps.directory.realm, this.core.now()));
    if (!device) throw new HubDeviceRefusal(401, "device-required");
    return device;
  }

  /** Internal server adapters only; never mounted as token/ref lookup routes. */
  recentAuthentication(actor: Extract<HubDirectoryDecisionRequest["actor"], { kind: "hub-administrator" }>,permit?:import("./roles/authority.js").HubManagementPermit): number | null {
    return recentHubDirectoryAuthentication(this.core, actor,permit);
  }
  prepareDirectoryRotation(token: string, actor: Extract<HubDirectoryDecisionRequest["actor"], { kind: "hub-administrator" }>): HubDirectorySessionRotation {
    return prepareHubDirectorySessionRotation(this.core, token, actor);
  }
  completeDirectoryRotation(rotation: HubDirectorySessionRotation, operationId: string) {
    return completeHubDirectorySessionRotation(this.core, rotation, operationId);
  }

  /** The current session of this token, or null (ended, expired, idle, or the server fenced). Refreshes "seen", unless the Hub itself asks (`seen` false). */
  session(token: string | null, seen = true): (HubSessionView & { token: string }) | null {
    // S-346 F7: core.atomic fences liveness inside the transaction; a fenced Hub refuses "unavailable" (null below).
    if (!token) return null;
    const now = this.core.now();
    try { return this.core.atomic((db) => {
      const row = readHubSqlRow(db, `SELECT s.id, s.person, s.created_at, s.seen_at, s.expires_at, s.state, s.directory_epoch, p.realm, p.object_id, p.display_name, p.login_label, o.origin
        FROM hub_sessions s JOIN hub_people p ON p.person = s.person LEFT JOIN hub_session_origins o ON o.session_id = s.id WHERE s.token_hash = ?`, digest(token)) as (SessionRow & { origin: string | null }) | undefined;
      if (!row || row.state !== "active" || row.directory_epoch !== this.core.directoryEpoch) return null;
      if (this.endIfOver(db, row, now)) return null;
      if (seen && now - row.seen_at > 60_000) runHubSql(db, "UPDATE hub_sessions SET seen_at=? WHERE id=?", now, row.id);
      const person = { realm: row.realm, objectId: row.object_id };
      return { token, sessionId: row.id, person, displayName: row.display_name, login: row.login_label, admin: this.isAdmin(person), csrf: hubCsrfOf(token) };
    }); } catch (error) {
      // An old mounted handler/context is no longer an authenticated session. Corrupt authority remains 503.
      if (error instanceof HubProtocolError && error.code === "unavailable") return null;
      throw error;
    }
  }

  /**
   * End this active session if it is over, and record that once (M-5863). The end is final here, whoever notices it: a
   * session of an address that was taken off the list must not work again when the address comes back. A read may write
   * this event because only the browser that still has the session's cookie gets here, and only once per sign-in (Fable).
   * True when it is over.
   */
  private endIfOver(db: Database.Database, row: EndingRow, now: number): boolean {
    const { config } = this.core.deps;
    let reason: HubPendingReason<"session.expired"> | null = null;
    // M-4300: signed in at one of the Hub's other addresses that is no longer listed.
    if (row.origin !== null && !hubAcceptsOrigin(row.origin, config)) reason = "address-removed";
    // M-5838: at an address with the device gate, a sign-in lives only as long as the pass it was made with. One made
    // there before the gate was turned on has no pass, so it ends.
    else if (row.origin !== null && config.deviceGates?.includes(row.origin) && !hubDevices.sessionLive(db, row.id, row.origin, now)) reason = "device-pass-ended";
    else {
      // M-3592: the administrator's limits now. A lower absolute limit ends a session signed in before it (by its sign-in
      // time); a higher one never lengthens one (its expires_at was set at sign-in).
      const limits = hubSessionLimits(db);
      if (row.expires_at <= now || now >= row.created_at + limits.absoluteMs) reason = "absolute-limit";
      else if (!withinHubSessionLimits(row, limits, now)) reason = "idle-limit";
    }
    if (reason === null) return false;
    // Only the statement that ends it records it: a read and the sweep never both do.
    if (runHubSql(db, "UPDATE hub_sessions SET state='ended' WHERE id=? AND state='active'", row.id).changes === 1) {
      recordHubEnding(db, { action: "session.expired", reason, channel: "web", actor: { kind: "system" }, at: now, targetPerson: { realm: row.realm, objectId: row.object_id } });
    }
    return true;
  }

  /** End the sessions nobody came back to, a few at a time. Returns how many ended. */
  sweep(batch = 200): number {
    const now = this.core.now();
    let after = "", ended = 0;
    for (;;) {
      const next = this.core.atomic(db => {
        const rows = readHubSqlRows(db, `SELECT s.id, s.created_at, s.seen_at, s.expires_at, p.realm, p.object_id, o.origin FROM hub_sessions s
          JOIN hub_people p ON p.person=s.person LEFT JOIN hub_session_origins o ON o.session_id=s.id WHERE s.state='active' AND s.id>? ORDER BY s.id LIMIT ?`, after, batch) as EndingRow[];
        for (const row of rows) if (this.endIfOver(db, row, now)) ended++;
        return rows.length === batch ? rows.at(-1)!.id : null;
      });
      if (next === null) return ended;
      after = next;
    }
  }

  /** Call after the session's current check in the same synchronous turn. */
  streamDeadline(sessionId: string): number | null {
    return this.core.atomic(db => {
      const row = readHubSqlRow(db, `SELECT s.created_at, s.seen_at, s.expires_at, p.last_checked_at
        FROM hub_sessions s JOIN hub_people p ON p.person=s.person
        WHERE s.id=? AND s.state='active' AND p.status='active'`, sessionId) as
        (Pick<SessionRow, "created_at" | "seen_at" | "expires_at"> & { last_checked_at: number }) | undefined;
      if (!row || !Number.isSafeInteger(row.last_checked_at)) return null;
      const limits = hubSessionLimits(db);
      // Passive streams skip the request-time directory refresh, so reconnect by the same eligibility deadline.
      return Math.min(row.expires_at, row.created_at + limits.absoluteMs, row.seen_at + limits.idleMs,
        row.last_checked_at + HUB_ELIGIBILITY_STALE_MS);
    });
  }

  signOut(token: string | null): void {
    if (!token) return;
    this.core.atomic((db, tx) => {
      const row = readHubSqlRow(db, "SELECT s.id, p.realm, p.object_id FROM hub_sessions s JOIN hub_people p ON p.person = s.person WHERE s.token_hash=? AND s.state='active'", digest(token)) as { id: string; realm: string; object_id: string } | undefined;
      if (!row) return;
      runHubSql(db, "UPDATE hub_sessions SET state='ended' WHERE id=?", row.id);
      this.core.deps.companyJoin?.sessionEnded(row.id);
      this.core.audit(tx, { requestId: randomUUID(), actor: { kind: "person", person: { realm: row.realm, objectId: row.object_id } }, action: "session.signed-out", result: "completed" });
    });
  }

  /** Same origin and the session's CSRF token: what every mutation needs (constant-time compare). */
  sameOrigin(req: IncomingMessage): boolean {
    // M-4300: the Hub address or one of the other addresses its host owner listed (hub.webAliases), exactly.
    if (!hubAcceptsOrigin(req.headers.origin, this.core.deps.config)) return false;
    const site = req.headers["sec-fetch-site"];
    return site === undefined || site === "same-origin";
  }
  csrfOk(req: IncomingMessage, token: string): boolean {
    const sent = req.headers["x-agend-hub-csrf"];
    if (typeof sent !== "string" || !/^[a-f0-9]{64}$/.test(sent)) return false;
    return timingSafeEqual(Buffer.from(sent, "hex"), Buffer.from(hubCsrfOf(token), "hex"));
  }

  /**
   * The request context of hub.md §5 for this request's cookie. `current()` authenticates again (session row, switch);
   * `requirePerson()` adds the person's directory eligibility as the Hub keeps it (M-4143: sign-in and the background refresh read it); `requireAdmin()` is the configured administrator's identity, fresh.
   * `seen` false: for work that goes on after the request. Checking for it doesn't keep the sign-in from going idle.
   */
  context(req: IncomingMessage, seen = true): HubRequestContext & { token: string | null } {
    const token = readHubCookie(req.headers.cookie, this.hubId);
    const requestId = randomUUID();
    const current = async (): Promise<HubActor> => {
      const s = this.session(token, seen);
      if (!s) throw new HubProtocolError("revoked");
      return { kind: "directory", person: s.person, sessionId: s.sessionId };
    };
    const requirePerson = async (): Promise<PersonKey> => {
      const actor = await current();
      if (actor.kind !== "directory") throw new HubProtocolError("denied");
      if (!(await this.core.eligible(actor.person))) throw new HubProtocolError("revoked");
      await current();                                     // the session may have ended while the directory answered
      return actor.person;
    };
    const legacyAdmin = async (): Promise<HubActor> => {
      const person = await requirePerson();
      if (!this.isAdmin(person)) throw new HubProtocolError("denied");
      return current();
    };
    const identityCurrent = () => this.session(token, seen) !== null;
    const isIdentityCurrent = (person: PersonKey, sessionId: string) => {
      const s = this.session(token, seen);
      return s !== null && s.sessionId === sessionId && personKeyString(s.person) === personKeyString(person);
    };
    const base: HubRequestContext = {requestId,current,isCurrent:identityCurrent,isIdentityCurrent,requirePerson,requireAdmin:legacyAdmin};
    let administrative: import("./roles/authority.js").HubManagementPermit | undefined;
    const requireAdmin = async (): Promise<HubActor> => {
      if (!this.core.deps.roleAdmin || !this.core.deps.management) return legacyAdmin();
      // Authority captures the identity-only context, avoiding a recursive proof fence.
      administrative = await this.core.deps.management.require(base,"hub.admin");
      administrative.assertCurrent(); return administrative.actor;
    };
    const isCurrent = () => {
      if (!identityCurrent()) return false;
      try {
        if (administrative) administrative.assertAuthority ? administrative.assertAuthority() : administrative.assertCurrent();
        return true;
      } catch { return false; }
    };
    return {requestId,door:"web-session",token,current,isCurrent,isIdentityCurrent,requirePerson,requireAdmin};
  }
}
