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
import { HUB_AUDIT_GAPS_SQL } from "./removals.js";

type EventSpec = { readonly target: "session" | "device" | "settings"; readonly reasons: readonly string[] };
/** Every action that may wait here, what it is about, and its reasons. A new one is added here first. */
export const HUB_PENDING_EVENTS = Object.freeze({
  "session.expired": { target: "session", reasons: ["absolute-limit", "idle-limit", "address-removed", "device-pass-ended"] },
  "session.revoked": { target: "session", reasons: ["web-address-changed", "directory-changed"] },
  "device.ended": { target: "device", reasons: ["address-removed"] },
  "settings.email-changed": { target: "settings", reasons: ["turned-on", "turned-off", "server", "sender", "password", "other"] },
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
 * Store one event in the caller's transaction. True when it is new, false when this change (`once`) is already there.
 * Anything outside the lists throws, and names only which field was wrong, never its value.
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
  const written = db.prepare(`INSERT INTO hub_audit_pending(id, at, action, reason, channel, actor_kind, actor_id, target_kind, target_id, target_person, affected, once_key)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(once_key) DO NOTHING`).run(randomUUID(), event.at, event.action, event.reason, event.channel,
    event.actor.kind, event.actor.kind === "person" ? personKeyString(event.actor.person) : null, spec.target, event.targetId ?? null,
    event.targetPerson ? personKeyString(event.targetPerson) : null, affected,
    event.once === undefined ? null : `${event.action}/${event.reason}/${event.once}`);
  return written.changes === 1;
}
