import { ownedFact } from "./owned-facts.js";
import { readHubSqlRow } from "./read-statement.js";
/** #3425: browser authority is separate from the member transport's revocationVersion. No I/O on import. */
import type Database from "better-sqlite3";
import { HubProtocolError } from "./validation.js";
import { recordHubEnding } from "./audit/pending.js";

/** Required schema: an older binary must refuse this component instead of ignoring browser authority. */
export const HUB_SESSION_EPOCH_MIGRATION = Object.freeze({
  component: "s3-session-epoch", version: 1,
  up(db: Database.Database): void {
    const column = (db.prepare("PRAGMA table_info(hub_sessions)").all() as { name: string }[]).some(c => c.name === "directory_epoch");
    const table = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='hub_directory_epoch'").get();
    if (column !== table) throw new HubProtocolError("uncertain");
    if (!table) {
      db.exec(`CREATE TABLE hub_directory_epoch(singleton INTEGER PRIMARY KEY CHECK(singleton=1), epoch INTEGER NOT NULL CHECK(epoch>=0));
        INSERT INTO hub_directory_epoch VALUES(1,0);
        ALTER TABLE hub_sessions ADD COLUMN directory_epoch INTEGER NOT NULL DEFAULT 0 CHECK(directory_epoch>=0)`);
    }
    // A lost existing row is never recreated at zero. Migration retries cannot revive earlier cookies.
    readHubSessionEpoch(db);
  },
});

const readers = new WeakMap<Database.Database, () => number>();
export function readHubSessionEpoch(db: Database.Database): number {
  let reader = readers.get(db);
  if (!reader) {
    reader = ownedFact(db, () => load(db));
    readers.set(db, reader);
  }
  return reader();
}
function load(db: Database.Database): number {
  try {
    const row = readHubSqlRow(db, "SELECT epoch FROM hub_directory_epoch WHERE singleton=1") as { epoch: number } | undefined;
    if (!row || !Number.isSafeInteger(row.epoch) || row.epoch < 0) throw new HubProtocolError("uncertain");
    return row.epoch;
  } catch { throw new HubProtocolError("uncertain"); }
}

/**
 * Only the future settings-v2 decision's owning transaction calls this; it does NOT start/commit a transaction,
 * authorize a change, write a file, or replace the shared sealed writer. The caller owns audit, floor, operation,
 * binding, material and complete notice rows in that SAME decision. Actor rotation, if any, inserts a fresh row
 * afterward in that transaction; no old token or recent-auth proof is carried forward.
 */
export function advanceHubSessionEpoch(db: Database.Database, expected: number, at = Date.now()): number {
  if (!db.inTransaction || !Number.isSafeInteger(expected) || expected < 0) throw new HubProtocolError("invalid");
  if (readHubSessionEpoch(db) !== expected) throw new HubProtocolError("conflict");
  const next = expected + 1;
  if (!Number.isSafeInteger(next)) throw new HubProtocolError("unavailable");
  const result = db.prepare("UPDATE hub_directory_epoch SET epoch=? WHERE singleton=1 AND epoch=?").run(next, expected);
  if (result.changes !== 1) throw new HubProtocolError("conflict");
  const ended = db.prepare("UPDATE hub_sessions SET state='ended' WHERE directory_epoch<=? AND state='active'").run(expected).changes;
  if (ended) recordHubEnding(db, { action: "session.revoked", reason: "directory-changed", channel: "host", actor: { kind: "system" }, at, count: ended });
  // M-4143 (Fable R1): a kept directory answer counts only for the settings it was read under. New settings (a narrower
  // filter or base) may leave out someone the Hub kept as eligible, and owner-side checks are not tied to that person's own
  // session: every kept answer goes, so each person's next check reads the directory again (HubCore.current).
  db.prepare("UPDATE hub_people SET status='unknown' WHERE status<>'unknown'").run();
  // M-4150 B: kept AD group facts go too (a Hub mounted before that table existed has none to drop).
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='hub_people_groups'").get()) db.prepare("DELETE FROM hub_people_groups").run();
  return next;
}
