/** M-5864: tells whoever hands events on that this database has a new one. It may still be undone: look, don't count. */
import type Database from "better-sqlite3";

const listeners = new WeakMap<Database.Database, () => void>();
export function onHubAuditSignal(db: Database.Database, listener: () => void): () => void {
  listeners.set(db, listener);
  return () => { if (listeners.get(db) === listener) listeners.delete(db); };
}
/** Called inside the transaction of the change: it never fails it. */
export function signalHubAudit(db: Database.Database): void {
  try { listeners.get(db)?.(); } catch { /* the event is in the database either way */ }
}
