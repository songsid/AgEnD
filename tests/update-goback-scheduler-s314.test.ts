/**
 * S-314 (leader 12-09): Go back restores scheduler.db from before the update, but what ran since stays ran — the
 * later last_triggered_at and the run rows carry forward, a one-shot consumed after the update stays consumed, and
 * configuration (a cron schedule deleted since) reverts. Real SchedulerDb files; the real Scheduler starts on the result.
 */
import Database from "better-sqlite3";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { carrySchedulerRuns } from "../src/update-goback-scheduler.js";
import { SchedulerDb } from "../src/scheduler/db.js";
import { Scheduler } from "../src/scheduler/scheduler.js";
import { DEFAULT_SCHEDULER_CONFIG } from "../src/scheduler/types.js";

const dirs: string[] = [];
const open: Array<{ close(): void }> = [];
// Keep boundary() stable across the snapshot, the update and the restore.
const nextTick = Date.parse("2026-12-14T13:30:00Z");
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(nextTick - 150_000);
});
afterEach(() => {
  for (const o of open.splice(0)) { try { o.close(); } catch { /* closed */ } }
  vi.useRealTimers();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const P = { message: "m", source: "w", target: "w", reply_chat_id: "1", reply_thread_id: null, timezone: "UTC" };
const sqlTime = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");
// The latest five-minute boundary at or before now.
const boundary = (now = Date.now()) => now - (now % 300_000);

/** A snapshot db (the home before the update) and its copy that "the new version" goes on with. */
function rig(seed: (db: SchedulerDb, raw: Database.Database) => void) {
  const root = mkdtempSync(join(tmpdir(), "s314-")); dirs.push(root);
  const home = join(root, "home"), aside = join(root, "work", "replaced");
  mkdirSync(home); mkdirSync(aside, { recursive: true });
  const db = new SchedulerDb(join(home, "scheduler.db"));
  const raw = new Database(join(home, "scheduler.db"));
  seed(db, raw);
  raw.close(); db.close();
  copyFileSync(join(home, "scheduler.db"), join(aside, "scheduler.db"));   // the update starts from the same state
  const after = (fn: (db: SchedulerDb, raw: Database.Database) => void) => {
    const d = new SchedulerDb(join(aside, "scheduler.db")), r = new Database(join(aside, "scheduler.db"));
    fn(d, r); r.close(); d.close();
  };
  const read = () => {
    const r = new Database(join(home, "scheduler.db"), { readonly: true });
    const out = { schedules: r.prepare("SELECT id, at, last_triggered_at, last_status FROM schedules ORDER BY id").all() as any[],
      runs: r.prepare("SELECT id, schedule_id, status FROM schedule_runs ORDER BY id").all() as any[] };
    r.close(); return out;
  };
  return { home, aside, after, read };
}
const setLast = (raw: Database.Database, id: string, at: number, status = "ok") =>
  raw.prepare("UPDATE schedules SET last_triggered_at = ?, last_status = ? WHERE id = ?").run(sqlTime(at), status, id);

describe("S-314: Go back keeps what ran since the update", () => {
  it("a schedule in both keeps the later last run and gets the run rows recorded since; idempotent", () => {
    let id = "";
    const r = rig((db, raw) => { id = db.create({ ...P, cron: "*/5 * * * *" }).id; db.recordRun(id, "ok"); setLast(raw, id, boundary() - 600_000); });
    r.after((db, raw) => { db.recordRun(id, "ok"); db.recordRun(id, "failed", "x"); setLast(raw, id, boundary(), "failed"); });
    const first = carrySchedulerRuns(r.home, r.aside);
    expect(first).toEqual({ ok: true, advanced: [id], removedOneShots: [], runsAdded: 2, stampedDeleted: [] });
    const s = r.read();
    expect(s.schedules[0]).toMatchObject({ id, last_triggered_at: sqlTime(boundary()), last_status: "failed" });
    expect(s.runs.map(x => x.status)).toEqual(["ok", "ok", "failed"]);
    // A retried step: nothing duplicated, nothing moved.
    expect(carrySchedulerRuns(r.home, r.aside)).toEqual({ ok: true, advanced: [], removedOneShots: [], runsAdded: 0, stampedDeleted: [] });
    expect(r.read()).toEqual(s);
  });

  it("a one-shot consumed after the update is removed; one still pending in both stays", () => {
    let fired = "", pending = "";
    const r = rig(db => { fired = db.create({ ...P, at: new Date(Date.now() - 60_000).toISOString() }).id; pending = db.create({ ...P, at: new Date(Date.now() + 3_600_000).toISOString() }).id; });
    r.after(db => { db.recordRun(fired, "ok"); db.delete(fired); });   // the scheduler consumes a one-shot on its run
    expect(carrySchedulerRuns(r.home, r.aside)).toMatchObject({ ok: true, removedOneShots: [fired] });
    expect(r.read().schedules.map(s => s.id)).toEqual([pending]);
  });

  it("configuration reverts: a cron schedule deleted after the update comes back, an edit is undone, one created since is gone", () => {
    let cron = "", edited = "";
    const r = rig(db => { cron = db.create({ ...P, cron: "0 9 * * *" }).id; edited = db.create({ ...P, cron: "0 8 * * *" }).id; });
    let created = "";
    r.after((db, raw) => { db.delete(cron); raw.prepare("UPDATE schedules SET message = 'new' WHERE id = ?").run(edited); created = db.create({ ...P, cron: "0 7 * * *" }).id; db.recordRun(created, "ok"); });
    // S-367 (Fable): the deleted cron schedule is back, its last run set to the Go back's time; a replay at that time changes nothing.
    const at = Date.parse("2026-12-09T10:00:00Z");
    expect(carrySchedulerRuns(r.home, r.aside, at)).toEqual({ ok: true, advanced: [], removedOneShots: [], runsAdded: 0, stampedDeleted: [cron] });
    expect(r.read().schedules.find(s => s.id === cron)?.last_triggered_at).toBe("2026-12-09 10:00:00");
    const once = r.read();
    expect(carrySchedulerRuns(r.home, r.aside, at)).toMatchObject({ ok: true, stampedDeleted: [] });
    expect(r.read()).toEqual(once);
    const ids = r.read().schedules.map(s => s.id);
    expect(ids).toContain(cron); expect(ids).not.toContain(created);
    const raw = new Database(join(r.home, "scheduler.db"), { readonly: true }); open.push(raw);
    expect((raw.prepare("SELECT message FROM schedules WHERE id = ?").get(edited) as any).message).toBe("m");
  });

  it("never moves a last run backwards", () => {
    let id = "";
    const r = rig((db, raw) => { id = db.create({ ...P, cron: "*/5 * * * *" }).id; setLast(raw, id, boundary()); });
    r.after((_db, raw) => { setLast(raw, id, boundary() - 600_000); });
    expect(carrySchedulerRuns(r.home, r.aside)).toMatchObject({ ok: true, advanced: [] });
    expect(r.read().schedules[0].last_triggered_at).toBe(sqlTime(boundary()));
  });

  it("reads the current db's WAL (a fleet stopped without a checkpoint) from a private copy; the set-aside files are untouched", () => {
    let id = "";
    const r = rig((db, raw) => { id = db.create({ ...P, cron: "*/5 * * * *" }).id; setLast(raw, id, boundary() - 600_000); });
    // The newer version's last run sits only in its WAL: copy the files while the connection is open.
    const live = new Database(join(r.aside, "scheduler.db")); live.pragma("journal_mode = WAL"); live.pragma("wal_autocheckpoint = 0");
    live.prepare("UPDATE schedules SET last_triggered_at = ? WHERE id = ?").run(sqlTime(boundary()), id);
    const frozen = join(r.aside, "..", "frozen"); mkdirSync(frozen);
    for (const s of ["", "-wal", "-shm"]) if (existsSync(join(r.aside, "scheduler.db" + s))) copyFileSync(join(r.aside, "scheduler.db" + s), join(frozen, "scheduler.db" + s));
    live.close();
    rmSync(r.aside, { recursive: true }); mkdirSync(r.aside);
    for (const s of ["", "-wal", "-shm"]) if (existsSync(join(frozen, "scheduler.db" + s))) copyFileSync(join(frozen, "scheduler.db" + s), join(r.aside, "scheduler.db" + s));
    expect(existsSync(join(r.aside, "scheduler.db-wal"))).toBe(true);
    const hash = () => ["", "-wal"].map(s => readFileSync(join(r.aside, "scheduler.db" + s)).toString("base64"));
    const before = hash();
    expect(carrySchedulerRuns(r.home, r.aside)).toMatchObject({ ok: true, advanced: [id] });
    expect(hash()).toEqual(before);
  });

  it("the current db missing or unreadable: the plain restore stands, with the reason", () => {
    let id = "";
    const r = rig((db, raw) => { id = db.create({ ...P, cron: "*/5 * * * *" }).id; setLast(raw, id, boundary() - 600_000); });
    const before = r.read();
    writeFileSync(join(r.aside, "scheduler.db"), "not a database");
    expect(carrySchedulerRuns(r.home, r.aside)).toMatchObject({ ok: false, reason: expect.stringContaining("current scheduler.db can't be read") });
    expect(r.read()).toEqual(before);
    rmSync(join(r.aside, "scheduler.db"));
    expect(carrySchedulerRuns(r.home, r.aside)).toMatchObject({ ok: false, reason: expect.stringContaining("wasn't set aside") });
    expect(r.read()).toEqual(before);
  });

  it("no scheduler.db restored: nothing to do", () => {
    const root = mkdtempSync(join(tmpdir(), "s314-")); dirs.push(root);
    expect(carrySchedulerRuns(join(root, "h"), join(root, "a"))).toEqual({ ok: true, advanced: [], removedOneShots: [], runsAdded: 0, stampedDeleted: [] });
  });

  it.each([200, 1_200, 150_000])("starting %i ms before the next tick fires only the pending one-shot, then both crons at the tick", async msToTick => {
    vi.setSystemTime(nextTick - msToTick);
    let cron = "", fired = "", pending = "", deleted = "";
    const r = rig((db, raw) => {
      cron = db.create({ ...P, cron: "*/5 * * * *" }).id; setLast(raw, cron, boundary() - 300_000 - 1_000);   // before the update
      deleted = db.create({ ...P, cron: "*/5 * * * *" }).id; setLast(raw, deleted, boundary() - 300_000 - 1_000);   // S-367: deleted after it
      fired = db.create({ ...P, at: new Date(Date.now() - 120_000).toISOString() }).id;
      pending = db.create({ ...P, at: new Date(Date.now() - 30_000).toISOString() }).id;                     // overdue, never run
    });
    // The newer version ran the cron occurrence and the first one-shot (consumed); the second one-shot was still due.
    r.after((db, raw) => { db.recordRun(cron, "ok"); setLast(raw, cron, boundary()); db.recordRun(fired, "ok"); db.delete(fired); db.recordRun(deleted, "ok"); db.delete(deleted); });
    expect(carrySchedulerRuns(r.home, r.aside)).toMatchObject({ ok: true, advanced: [cron], removedOneShots: [fired], stampedDeleted: [deleted] });
    const runs: string[] = [];
    const s = new Scheduler(join(r.home, "scheduler.db"), sch => { runs.push(sch.id); }, { ...DEFAULT_SCHEDULER_CONFIG, default_timezone: "UTC" }, () => true);
    open.push({ close: () => s.shutdown() });
    s.init();
    // The overdue one-shot fires on startup. Both crons have a new occurrence at 13:30 UTC.
    await vi.advanceTimersByTimeAsync(msToTick - 1);
    expect(runs).toEqual([pending]);
    await vi.advanceTimersByTimeAsync(1);
    expect(runs.slice(1).sort()).toEqual([cron, deleted].sort());
  });
});

describe("S-314 (Fable #4998 nit): no error of the carry's own rolls Go back back", () => {
  it("no private copy can be made (the work dir unwritable): ok:false, the plain restore stands", () => {
    let id = "";
    const r = rig((db, raw) => { id = db.create({ ...P, cron: "*/5 * * * *" }).id; setLast(raw, id, boundary() - 600_000); });
    r.after((_db, raw) => { setLast(raw, id, boundary()); });
    const before = r.read();
    const work = join(r.aside, "..");
    chmodSync(work, 0o500);
    try {
      expect(carrySchedulerRuns(r.home, r.aside)).toMatchObject({ ok: false, reason: expect.stringContaining("no private copy") });
    } finally { chmodSync(work, 0o700); }
    expect(r.read()).toEqual(before);
  });
});
