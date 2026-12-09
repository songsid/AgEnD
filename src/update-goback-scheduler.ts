/**
 * S-314 (leader 12-09): Go back restores scheduler.db from before the update, but what ran since stays ran.
 *
 * The restored database's schedules are compared with the set-aside current one (the database the newer version
 * ran on), matched by schedule id:
 *   1. A schedule in both keeps the later last_triggered_at (and its last_status), so the startup catch-up doesn't
 *      fire an occurrence the agent already got. The run rows recorded since are appended, by run id (idempotent).
 *   2. A one-shot (`at`) in the restored database but gone from the current one fired (it is consumed on its run) or
 *      was deleted after the update: it is removed, so it never fires twice.
 *   3. Everything else stays as the snapshot had it — definitions, edits, and a cron schedule deleted after the
 *      update (Go back reverts configuration). S-367 (Fable): such a schedule's last run is set to the Go back's time,
 *      so its startup catch-up can't repeat an occurrence it may have delivered before it was deleted.
 * Not an authority: when the current database is missing or can't be read, the plain restore stands (today's
 * behaviour) and the reason is returned for the log. Runs in Go back's install step, never in the recovery bundle
 * (update-restore.ts stays built-ins only).
 */
import Database from "better-sqlite3";
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

export const SCHEDULER_DB = "scheduler.db";
const SIDECARS = ["-wal", "-shm"] as const;

interface Row { id: string; at: string | null; last_triggered_at: string | null; last_status: string | null }
interface RunRow { id: number; schedule_id: string; triggered_at: string; status: string; detail: string | null }

export type SchedulerCarry =
  | { ok: true; advanced: string[]; removedOneShots: string[]; runsAdded: number; stampedDeleted: string[] }
  | { ok: false; reason: string };

/** SQLite's datetime('now') has no zone (UTC); ISO strings do. NaN when unreadable. */
function ms(t: string | null): number {
  if (!t) return Number.NaN;
  return Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(t) ? t : `${t.replace(" ", "T")}Z`);
}

/**
 * After the home restore: `home` holds the restored scheduler.db, `asideDir` the current one. Changes only the restored
 * database. Idempotent: run again, it changes nothing.
 */
export function carrySchedulerRuns(home: string, asideDir: string, goBackTime: number = Date.now()): SchedulerCarry {
  const restoredPath = join(home, SCHEDULER_DB), currentPath = join(asideDir, SCHEDULER_DB);
  if (!existsSync(restoredPath)) return { ok: true, advanced: [], removedOneShots: [], runsAdded: 0, stampedDeleted: [] };
  if (!existsSync(currentPath)) return { ok: false, reason: "the current scheduler.db wasn't set aside" };

  // A private copy of the current database (with its sidecars): opened writable so SQLite can replay its WAL, and
  // the set-aside files are never touched.
  // Fable #4998 nit: no error here throws out of Go back's install step (which would roll the whole Go back back).
  let tmp: string;
  try { tmp = mkdtempSync(join(dirname(asideDir), "scheduler-current-")); }
  catch (err) { return { ok: false, reason: `no private copy of the current scheduler.db can be made (${(err as Error).message})` }; }
  let current: Database.Database | null = null, restored: Database.Database | null = null;
  try {
    let schedules: Row[], runs: RunRow[];
    try {
      copyFileSync(currentPath, join(tmp, SCHEDULER_DB));
      for (const s of SIDECARS) if (existsSync(currentPath + s)) copyFileSync(currentPath + s, join(tmp, SCHEDULER_DB + s));
      current = new Database(join(tmp, SCHEDULER_DB), { fileMustExist: true });
      schedules = current.prepare("SELECT id, at, last_triggered_at, last_status FROM schedules").all() as Row[];
      runs = current.prepare("SELECT id, schedule_id, triggered_at, status, detail FROM schedule_runs ORDER BY id").all() as RunRow[];
    } catch (err) {
      return { ok: false, reason: `the current scheduler.db can't be read (${(err as Error).message})` };
    }
    const now = new Map(schedules.map(s => [s.id, s]));

    const advanced: string[] = [], removedOneShots: string[] = [], stampedDeleted: string[] = [];
    const goBackAt = new Date(goBackTime).toISOString().slice(0, 19).replace("T", " ");   // SQLite's datetime('now') shape
    let runsAdded = 0;
    try {
    restored = new Database(restoredPath, { fileMustExist: true });
    restored.pragma("foreign_keys = ON");
    const db = restored;
    db.transaction(() => {
      for (const r of db.prepare("SELECT id, at, last_triggered_at, last_status FROM schedules").all() as Row[]) {
        const c = now.get(r.id);
        if (!c) {
          if (r.at) { db.prepare("DELETE FROM schedules WHERE id = ?").run(r.id); removedOneShots.push(r.id); }
          // A recurring one deleted since: back as configuration, its catch-up starting from now (never moved backwards).
          else if (Number.isNaN(ms(r.last_triggered_at)) || ms(r.last_triggered_at) < ms(goBackAt)) {
            db.prepare("UPDATE schedules SET last_triggered_at = ? WHERE id = ?").run(goBackAt, r.id);
            stampedDeleted.push(r.id);
          }
          continue;
        }
        const later = ms(c.last_triggered_at), was = ms(r.last_triggered_at);
        if (!Number.isNaN(later) && (Number.isNaN(was) || later > was)) {
          db.prepare("UPDATE schedules SET last_triggered_at = ?, last_status = ? WHERE id = ?").run(c.last_triggered_at, c.last_status, r.id);
          advanced.push(r.id);
        }
      }
      const has = db.prepare("SELECT 1 FROM schedules WHERE id = ?");
      const add = db.prepare("INSERT OR IGNORE INTO schedule_runs (id, schedule_id, triggered_at, status, detail) VALUES (?, ?, ?, ?, ?)");
      for (const run of runs) {
        if (!has.get(run.schedule_id)) continue;
        runsAdded += add.run(run.id, run.schedule_id, run.triggered_at, run.status, run.detail).changes;
      }
    })();
    } catch (err) {
      // One transaction: on a failure nothing of it landed, and the plain restore stands.
      return { ok: false, reason: `the restored scheduler.db can't be updated (${(err as Error).message})` };
    }
    return { ok: true, advanced, removedOneShots, runsAdded, stampedDeleted };
  } finally {
    // Cleanup never changes the answer: the restored database's transaction has already committed or rolled back.
    try { current?.close(); } catch { /* closing a read copy */ }
    try { restored?.close(); } catch { /* the transaction is settled */ }
    try { rmSync(tmp, { recursive: true, force: true }); } catch { /* a leftover private copy under the attempt */ }
  }
}
