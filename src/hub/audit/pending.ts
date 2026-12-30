/**
 * M-5863: security events `hub_audit` has no record of (a sign-in that ended by itself, a removed address, the Hub's
 * e-mail settings). They wait here, in the Hub's own database and in the transaction of the change they describe, for the
 * recorder (M-5864). Not in `hub_audit`: `audit.view` lists every row of that table, and what it shows is a decision of
 * its own.
 *
 * Only what the lists below name is ever stored: no free text, no typed name, no address, no message or request id, no
 * token. An event id is always a fresh one, made here.
 */
import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { personKeyString } from "../directory/index.js";
import type { HubMigration } from "../db.js";
import type { PersonKey } from "../types.js";
import { HubProtocolError } from "../validation.js";
import { signalHubAudit } from "./signal.js";
import { auditHubRemoval, HUB_AUDIT_GAPS_SQL, noteHubAuditGap } from "./removals.js";

/**
 * What happens at the class's limit (Fable, M-5863): a changed setting is refused, for a change without its record is what
 * the audit exists to prevent. An access that ended goes through, and the missing record is a gap; so does turning e-mail
 * off (`recordHubEnding`), or a full table would keep the Hub sending. The newest is the one
 * that isn't stored, so a flood can't push older evidence out. One class never uses another's room.
 */
export const HUB_PENDING_LIMITS = Object.freeze({ setting: 5_000, ended: 20_000 });
type EventSpec = { readonly target: "session" | "device" | "settings"; readonly kind: keyof typeof HUB_PENDING_LIMITS; readonly reasons: readonly string[] };
/** Every action that may wait here, what it is about, and its reasons. A new one is added here first. */
export const HUB_PENDING_EVENTS = Object.freeze({
  "session.expired": { target: "session", kind: "ended", reasons: ["absolute-limit", "idle-limit", "address-removed", "device-pass-ended"] },
  "session.revoked": { target: "session", kind: "ended", reasons: ["web-address-changed", "directory-changed", "limits-lowered"] },
  "device.ended": { target: "device", kind: "ended", reasons: ["address-removed"] },
  "settings.email-changed": { target: "settings", kind: "setting", reasons: ["turned-on", "turned-off", "server", "sender", "password", "language"] },
} as const satisfies Record<string, EventSpec>);
export type HubPendingAction = keyof typeof HUB_PENDING_EVENTS;
export type HubPendingReason<A extends HubPendingAction> = (typeof HUB_PENDING_EVENTS)[A]["reasons"][number];
/** Where a change came from, as the server knows it, never as a request says. */
export const HUB_PENDING_CHANNELS = Object.freeze(["web", "member", "host", "schedule"] as const);
export type HubPendingChannel = (typeof HUB_PENDING_CHANNELS)[number];
/** `unknown`: nobody was verified. It carries nothing that a request claimed. */
export type HubPendingActor = { kind: "person"; person: PersonKey } | { kind: "local-host" } | { kind: "system" } | { kind: "unknown" };

export interface HubPendingEvent<A extends HubPendingAction = HubPendingAction> {
  action: A;
  reason: HubPendingReason<A>;
  channel: HubPendingChannel;
  actor: HubPendingActor;
  /** When the Hub noticed: for a session, the next visit or the sweep, not the moment its limit passed. */
  at: number;
  /** A device's own id, never its pass. A session has none here: its id opens nothing, but it isn't for a log either (Fable). */
  targetId?: string;
  /** The person this happened to, when the server knows it: whose session or device it was. Never a typed name. */
  targetPerson?: PersonKey;
  /** How many were affected, when one change ends many. */
  count?: number;
  /** The same change seen twice is stored once: a key of the change itself, e.g. the operation id of a settings decision. */
  once?: string;
}

export const HUB_AUDIT_PENDING_MIGRATION: HubMigration = Object.freeze({
  component: "s5-audit-pending",
  version: 1,
  up(db: Database.Database) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS hub_audit_pending (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        at INTEGER NOT NULL,
        action TEXT NOT NULL,
        reason TEXT NOT NULL,
        channel TEXT NOT NULL,
        actor_kind TEXT NOT NULL CHECK((actor_kind = 'person') = (actor_id IS NOT NULL)),
        actor_id TEXT,
        target_kind TEXT NOT NULL,
        target_id TEXT,
        target_person TEXT,
        affected INTEGER NOT NULL DEFAULT 1 CHECK(affected >= 1),
        once_key TEXT UNIQUE
      );
      CREATE INDEX IF NOT EXISTS hub_audit_pending_at ON hub_audit_pending(at);
      ${HUB_AUDIT_GAPS_SQL}
    `);
  },
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ACTORS: readonly string[] = ["person", "local-host", "system", "unknown"];
const refuse = (what: string): never => { throw new Error(`Hub audit: invalid ${what}`); };

/**
 * Store one event in the caller's transaction. True when it is new, false when this change (`once`) is already there or
 * there is no room for an ended access (a gap then). Anything outside the lists throws, and names only which field was
 * wrong, never its value.
 */
export function appendHubPendingEvent<A extends HubPendingAction>(db: Database.Database, event: HubPendingEvent<A>): boolean {
  if (!db.inTransaction) throw new Error("Hub audit is written only inside a transaction");
  if (!Object.hasOwn(HUB_PENDING_EVENTS, event.action)) refuse("action");
  const spec: EventSpec = HUB_PENDING_EVENTS[event.action];
  if (!spec.reasons.includes(event.reason)) refuse("reason");
  if (!HUB_PENDING_CHANNELS.includes(event.channel)) refuse("channel");
  if (!ACTORS.includes(event.actor?.kind)) refuse("actor");
  if (!Number.isSafeInteger(event.at) || event.at < 0) refuse("time");
  const affected = event.count ?? 1;
  if (!Number.isSafeInteger(affected) || affected < 1) refuse("count");
  if (event.targetId !== undefined && (spec.target !== "device" || !UUID.test(event.targetId))) refuse("target");
  if (event.targetPerson !== undefined && spec.target === "settings") refuse("target");
  if (event.once !== undefined && !UUID.test(event.once)) refuse("change key");
  const same = Object.keys(HUB_PENDING_EVENTS).filter(action => HUB_PENDING_EVENTS[action as HubPendingAction].kind === spec.kind);
  const waiting = db.prepare(`SELECT COUNT(*) FROM hub_audit_pending WHERE action IN (${same.map(() => "?").join(",")})`).pluck().get(...same) as number;
  if (waiting >= HUB_PENDING_LIMITS[spec.kind]) {
    if (spec.kind === "setting") throw new HubProtocolError("unavailable");
    noteHubAuditGap(db, event.action, event.at, affected);
    return false;
  }
  const once = event.once === undefined ? null : `${event.action}/${event.reason}/${event.once}`;
  // Asked first: an insert that finds its key taken still uses up a number, and a number without a row is a missing event (M-5864).
  if (once !== null && db.prepare("SELECT 1 FROM hub_audit_pending WHERE once_key = ?").get(once)) return false;
  const written = db.prepare(`INSERT INTO hub_audit_pending(id, at, action, reason, channel, actor_kind, actor_id, target_kind, target_id, target_person, affected, once_key)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(once_key) DO NOTHING`).run(randomUUID(), event.at, event.action, event.reason, event.channel,
    event.actor.kind, event.actor.kind === "person" ? personKeyString(event.actor.person) : null, spec.target, event.targetId ?? null,
    event.targetPerson ? personKeyString(event.targetPerson) : null, affected,
    once);
  if (written.changes === 1) signalHubAudit(db);
  return written.changes === 1;
}

/** An access that ended by itself or with many others, or e-mail turned off: recorded beside the change, which never waits for its record. */
export function recordHubEnding(db: Database.Database, event: HubPendingEvent): void {
  auditHubRemoval(db, { action: event.action, result: "completed", requestId: "-", at: event.at }, () => { appendHubPendingEvent(db, event); });
}

const DAY_MS = 86_400_000;
/** How much longer than its retention an event waits for a recorder that is stopped (the user's decision, 2026-12-30). */
export const HUB_PENDING_HOLD_DAYS = 30;
/**
 * Remove events older than the Hub's event retention, at most one day's worth in a run and `rows` at a time: a clock that
 * jumped ahead can't empty the table at once (Fable). `recordedTo`: a recorder is in use and has everything up to there;
 * what it doesn't have yet stays `HUB_PENDING_HOLD_DAYS` longer. Returns how many went.
 */
export function purgeHubPendingEvents(db: Database.Database, eventDays: number, now: number, rows = 500, recordedTo?: number): number {
  const oldest = db.prepare("SELECT MIN(at) FROM hub_audit_pending").pluck().get() as number | null;
  if (oldest === null) return 0;
  const before = Math.min(now - eventDays * DAY_MS, oldest + DAY_MS), held = recordedTo === undefined ? before : Math.min(before, now - (eventDays + HUB_PENDING_HOLD_DAYS) * DAY_MS);
  const remove = db.prepare(`DELETE FROM hub_audit_pending WHERE sequence IN
    (SELECT sequence FROM hub_audit_pending WHERE at < ? AND (sequence <= ? OR at < ?) ORDER BY sequence LIMIT ?)`);
  let gone = 0;
  for (let n = rows; n === rows; gone += n) n = remove.run(before, recordedTo ?? Number.MAX_SAFE_INTEGER, held, rows).changes;
  return gone;
}
