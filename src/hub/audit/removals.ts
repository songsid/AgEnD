/**
 * M-5863: taking access away must not wait for its audit record. Until now a failed audit write undid every change, also
 * a sign-out, a revoked Fleet or a paused agent. For the changes listed here the record is written in a savepoint of its
 * own: if that alone fails, the change still commits, and what is missing is kept as a gap.
 *
 * The promise is "an audit failure alone never blocks a removal". It isn't "always": on a full disk SQLite may undo the
 * whole transaction, and then the removal reports its failure as before.
 *
 * Everything that isn't listed stays as it was: no record, no change. That includes the way back (resume, grant, enable)
 * and changes that both give and take.
 */
import type Database from "better-sqlite3";
import type { HubAuditRecord } from "../types.js";

type Removal = Pick<HubAuditRecord, "action" | "result"> & Partial<Pick<HubAuditRecord, "reasonCode" | "contentRef">>;
const always = (): boolean => true;
const because = (test: (reason: string) => boolean) => (record: Removal): boolean => test(record.reasonCode ?? "");
/** By action. A few actions are written for both directions or for a bare attempt: their reason says which one it is. */
const REMOVALS: Readonly<Record<string, (record: Removal) => boolean>> = Object.freeze({
  "session.signed-out": always,
  "device.removed": always,
  "person.eligibility-changed": because(reason => reason.startsWith("active-to-disabled:")),
  "person.directory-checked": because(reason => reason.startsWith("not-eligible:")),
  "grant.revoked": always,
  "exposure.frozen": always,
  "exposure.paused": always,
  "exposure.sharing-authorization-changed": because(reason => reason === "paused"),
  "exposure.withdrawn": always,
  "member.revoked": always,
  "member.owner-revoked": always,
  "member.left": always,
  "pairing.quick-stopped": always,
  "pairing.owner-cancelled": always,
  "pairing.permission-removed": always,
  "enrolment-code.revoked": always,
  "mcp.disconnected": always,
  "mcp.ended": always,
  "personal.disconnect": always,
  "preview-share.stopped": always,
});
export const HUB_REMOVAL_ACTIONS: readonly string[] = Object.freeze(Object.keys(REMOVALS));

/** A pairing's records say "allowed" for a change that is made, the others "completed". A refused or held attempt took nothing away. */
export function isHubRemoval(record: Removal): boolean {
  return (record.result === "completed" || record.result === "allowed") && record.contentRef === undefined && Object.hasOwn(REMOVALS, record.action) && REMOVALS[record.action]!(record);
}

/** One row per action: when a record first and last went missing, and how many did. Bounded by the list above. */
export const HUB_AUDIT_GAPS_SQL = `CREATE TABLE IF NOT EXISTS hub_audit_gaps (
  action TEXT PRIMARY KEY, first_at INTEGER NOT NULL, last_at INTEGER NOT NULL, missing INTEGER NOT NULL CHECK(missing >= 1)
);`;
type Gap = { first: number; last: number; missing: number };
/** Gaps that could not be stored either; `settleHubAuditGaps` stores them in a transaction of its own. */
const unsaved = new WeakMap<Database.Database, Map<string, Gap>>();
type GapLog = (action: string, requestId: string) => void;
const logs = new WeakMap<Database.Database, GapLog>();
/** Where a missing record is told at once (the Hub's log): the action's code and the request's id, nothing else. */
export function onHubAuditGap(db: Database.Database, log: GapLog): void { logs.set(db, log); }
export const unsavedHubAuditGaps = (db: Database.Database): ReadonlyMap<string, Readonly<Gap>> => unsaved.get(db) ?? new Map();

/** `true` when `work` was done in a savepoint of its own; `false` when it failed and left nothing. Throws when the transaction itself is gone. */
function alone(db: Database.Database, work: () => unknown): boolean {
  try {
    db.transaction(() => {
      const out = work();
      if (out && typeof (out as { then?: unknown }).then === "function") {
        void Promise.resolve(out).catch(() => {});
        throw new Error("Hub audit must be synchronous");
      }
    })();
    return true;
  } catch (error) {
    if (!db.inTransaction) throw error;
    return false;
  }
}
type GapStatements = { readonly all: Database.Statement; readonly remove: Database.Statement };
/** Prepared once per database: the look for gaps runs with every record (M-4849). `null`: the table wasn't there. */
const statements = new WeakMap<Database.Database, GapStatements | null>();
export function prepareHubAuditGaps(db: Database.Database): GapStatements | null {
  let found = statements.get(db);
  if (found === undefined) {
    try { found = { all: db.prepare("SELECT * FROM hub_audit_gaps ORDER BY action"), remove: db.prepare("DELETE FROM hub_audit_gaps WHERE action=?") }; }
    catch { found = null; }   // a database from before the table
    statements.set(db, found);
  }
  return found;
}
const insertGap = (db: Database.Database, action: string, gap: Gap): void => {
  db.prepare(`INSERT INTO hub_audit_gaps(action, first_at, last_at, missing) VALUES(?,?,?,?) ON CONFLICT(action) DO UPDATE SET
    first_at=min(first_at, excluded.first_at), last_at=max(last_at, excluded.last_at), missing=missing+excluded.missing`).run(action, gap.first, gap.last, gap.missing);
  if (statements.get(db) === null) statements.delete(db);   // the table came later: look for gaps from now on
};

/**
 * Store the gaps kept in memory, in a transaction of its own: they leave the memory only once that has committed. In a
 * caller's transaction a later rollback would lose them (Fable). A gap from a removal that was itself undone is counted
 * too: one too many is better than one that nobody hears of.
 */
export function settleHubAuditGaps(db: Database.Database): void {
  const waiting = unsaved.get(db);
  if (!waiting?.size || !db.open || db.inTransaction) return;
  try { db.transaction(() => { for (const [action, gap] of waiting) insertGap(db, action, gap); })(); }
  catch { return; }   // tried again with the next record
  unsaved.delete(db);
}
/** After the current transaction, which is synchronous. */
const settleSoon = (db: Database.Database): void => { if (unsaved.get(db)?.size) setImmediate(() => settleHubAuditGaps(db)); };

/** A record that is missing: stored as a gap in the caller's transaction, or kept in memory when that fails too. */
export function noteHubAuditGap(db: Database.Database, action: string, at: number, missing = 1): void {
  if (alone(db, () => insertGap(db, action, { first: at, last: at, missing }))) return;
  const all = unsaved.get(db) ?? new Map<string, Gap>(), before = all.get(action);
  all.set(action, before ? { first: Math.min(before.first, at), last: Math.max(before.last, at), missing: before.missing + missing } : { first: at, last: at, missing });
  unsaved.set(db, all);
  settleSoon(db);
}

/** The record that says others are missing. */
export const HUB_AUDIT_GAP_ACTION = "audit.gap";
const HOUR_MS = 3_600_000;
/**
 * Called with every record that is written: what went missing before it goes into the chain as well, one record per action
 * with how many and from when to when, and is then no longer a gap. Without this the chain would look whole (Fable).
 * A record of a removal is reported at once; an event that found no room (audit/pending.ts) at most hourly per action,
 * or a full table would add a record to every other one. If the report itself fails, the gap stays for the next record.
 */
export function reportHubAuditGaps(db: Database.Database, at: number, write: (reason: string) => void): void {
  settleSoon(db);
  const prepared = prepareHubAuditGaps(db);
  if (!prepared) return;
  let gaps: { action: string; first_at: number; last_at: number; missing: number }[];
  try { gaps = prepared.all.all() as typeof gaps; }
  catch { return; }   // the look for gaps never fails the record that was just written
  const due = gaps.filter(gap => Object.hasOwn(REMOVALS, gap.action) || at - gap.first_at >= HOUR_MS);
  if (due.length) alone(db, () => {
    for (const gap of due) {
      write(`${gap.action}:${gap.missing}:${gap.first_at}:${gap.last_at}`);
      prepared.remove.run(gap.action);
    }
  });
}

/** Write a removal's record in the caller's transaction, without letting its failure undo the removal. */
export function auditHubRemoval(db: Database.Database, record: Removal & { requestId: string; at: number }, write: () => unknown): void {
  if (!db.inTransaction) throw new Error("Hub audit is written only inside a transaction");
  if (alone(db, write)) return;
  noteHubAuditGap(db, record.action, record.at);
  try { logs.get(db)?.(record.action, record.requestId); } catch { /* the log can't undo a removal either */ }
}
