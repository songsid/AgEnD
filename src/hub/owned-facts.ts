/** Only immutable SQL facts are eligible. Never memoize a permit, current(), a
 * decision in progress, a timestamp from the clock, or an external callback. */
import type Database from "better-sqlite3";
import type { HubOwnerLease } from "./owner-lease.js";
import { ownsHubTransport } from "./owner-protocol.js";
import { HubProtocolError } from "./validation.js";

const tables = [
  "hub_settings_head", "hub_settings_operations", "hub_directory_epoch", "hub_session_limits",
  "hub_web_address_head", "hub_web_address_operations", "hub_member_address_head", "hub_member_address_operations",
  "hub_group_policy", "hub_schema", "hub_role_cutover", "hub_role_expiry_terms", "hub_instance",
] as const;
const mounts = new WeakMap<Database.Database, () => symbol>();

/** Install after role cutover. Partial schema or trigger conflict leaves all readers physical. */
export function installOwnedFacts(db: Database.Database, lease: HubOwnerLease): void {
  if (mounts.has(db) || !ownsHubTransport(db, lease)) return;
  const sample = db.prepare("PRAGMA data_version").pluck();
  const initial = sample.get();
  if (!Number.isSafeInteger(initial)) return;
  let generation = Symbol(), retired = false;
  try {
    db.function("agend_fact_dirty", () => { generation = Symbol(); return null; });
    db.transaction(() => {
      for (const table of tables) {
        for (const op of ["INSERT", "UPDATE", "DELETE"]) {
          db.exec(`CREATE TEMP TRIGGER agend_fact_${table}_${op} BEFORE ${op} ON main.${table}
            BEGIN SELECT agend_fact_dirty(); END`);
        }
      }
    })();
  } catch { return; }
  mounts.set(db, () => {
    try {
      if (!retired && lease.held() && sample.get() === initial) return generation;
    } catch { /* Fail closed on loss of the connection or lease. */ }
    retired = true;
    throw new HubProtocolError("unavailable");
  });
}

/** Cache only committed snapshots. Invalidation survives rollbacks. The next
 * transaction may read fresh data but cannot publish it beyond that transaction. */
export function ownedFact<T>(db: Database.Database, load: () => T): () => T {
  let cached: { generation: symbol; value: T } | undefined;
  return () => {
    const current = mounts.get(db);
    if (!current) return load();
    const generation = current();
    if (cached?.generation === generation) return cached.value;
    const value = load();
    if (current() !== generation) throw new HubProtocolError("unavailable");
    if (!db.inTransaction) cached = { generation, value };
    return value;
  };
}

export function usesOwnedFacts(db: Database.Database): boolean {
  return mounts.has(db);
}
