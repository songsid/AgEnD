/**
 * M-5135: the Hub's retention purge frees pages inside the database; reclaimFreePages gives them back to the disk in small
 * yielding steps, only on a database created with auto_vacuum INCREMENTAL. Scratch home, no Hub started.
 */
import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openHubDatabase, reclaimFreePages } from "../src/hub/db.js";

const homes: string[] = [];
afterEach(() => { for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }); });
function fresh(incrementalVacuum?: boolean) {
  const home = mkdtempSync(join(tmpdir(), "agend-5135-")); homes.push(home);
  const db = openHubDatabase(home, "hub/test.sqlite", { create: true, ...(incrementalVacuum === undefined ? {} : { incrementalVacuum }) });
  db.exec("CREATE TABLE t(id INTEGER PRIMARY KEY, body TEXT NOT NULL)");
  const insert = db.prepare("INSERT INTO t(body) VALUES (?)");
  db.transaction(() => { for (let i = 0; i < 2000; i++) insert.run("x".repeat(2000)); })();
  db.exec("DELETE FROM t WHERE id <= 1800");                    // what a purge leaves: free pages inside the file
  return { home, db };
}
const n = (db: ReturnType<typeof fresh>["db"], p: string) => Number(db.pragma(p, { simple: true }));

describe("M-5135: reclaimFreePages", () => {
  it("an incremental database: every free page goes back, a few per step, the rows kept", async () => {
    const { db } = fresh(true);
    expect(n(db, "auto_vacuum")).toBe(2);
    const free = n(db, "freelist_count"), pages = n(db, "page_count");
    expect(free).toBeGreaterThan(100);
    let turns = 0;
    const reclaimed = await reclaimFreePages(db, () => true, { pagesPerStep: 8, yieldTurn: async () => { turns++; } });
    expect(reclaimed).toBe(free);
    expect(n(db, "freelist_count")).toBe(0);
    expect(n(db, "page_count")).toBeLessThanOrEqual(pages - free);  // and the pointer-map pages they needed
    expect(turns).toBeGreaterThanOrEqual(Math.ceil(free / 8));     // the loop yielded between steps
    expect((db.prepare("SELECT count(*) c FROM t").get() as { c: number }).c).toBe(200);
    db.close();
  });
  it("a database created before (auto_vacuum NONE, the default): nothing done, its free pages are reused", async () => {
    for (const option of [undefined, false]) {
      const { db } = fresh(option);
      expect(n(db, "auto_vacuum")).toBe(0);
      const free = n(db, "freelist_count");
      expect(await reclaimFreePages(db, () => true)).toBe(0);
      expect(n(db, "freelist_count")).toBe(free);
      db.close();
    }
  });
  it("stops at once when the Hub is no longer current (closing or fenced)", async () => {
    const { db } = fresh(true);
    const free = n(db, "freelist_count");
    let steps = 0;
    const reclaimed = await reclaimFreePages(db, () => steps < 3, { pagesPerStep: 8, yieldTurn: async () => { steps++; } });
    expect(reclaimed).toBeLessThanOrEqual(3 * 8);
    expect(n(db, "freelist_count")).toBe(free - reclaimed);
    expect(await reclaimFreePages(db, () => false)).toBe(0);
    db.close();
  });
  it("an existing database keeps its mode when opened again (turning it on later would be a full VACUUM)", () => {
    const { home, db } = fresh(false);
    db.close();
    const again = openHubDatabase(home, "hub/test.sqlite", { create: false, incrementalVacuum: true });
    try { expect(n(again, "auto_vacuum")).toBe(0); } finally { again.close(); }
    expect(statSync(join(home, "hub/test.sqlite")).size).toBeGreaterThan(0);
  });
});
