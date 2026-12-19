import type Database from "better-sqlite3";
import type { HubCore, HubOperationPermit } from "../http/core.js";

/** A request-local shortcut for rechecking SQL rows only. total_changes covers writes on this
 * connection (including triggers), data_version commits by other connections. Take the stamp
 * under the same lock as the read. Never reuse a snapshot from a caller's open transaction
 * (it could roll back). Time, service lifetime and non-SQL dependencies still need live checks. */
export function stamped<T>(core: HubCore, read: (db: Database.Database) => T, permit?: HubOperationPermit) {
  const { value, probe, stamp } = core.atomic(db => {
    const value = read(db);
    const probe = db.prepare("SELECT total_changes(), data_version FROM pragma_data_version").raw().safeIntegers();
    return { value, probe, stamp: probe.get() as bigint[] };
  }, permit);
  const committed = !probe.database.inTransaction;
  return { value, unchanged: () => {
    if (!committed || !core.live()) return false;
    const next = probe.get() as bigint[];
    return next[0] === stamp[0] && next[1] === stamp[1];
  } };
}
