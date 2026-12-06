// S-327: the real S-230 guard Go back runs under its locks (update-goback-guard.ts), on Sentinel's read rules (S-252
// acceptance 3): an ordinary read-only open of the live outbox behind the boot check's confinement, a missing live DB a
// refusal for now (thrown, never an empty handle or a created DB), the live handle closed even when the copy's open throws.
import Database from "better-sqlite3";
import { copyFileSync, existsSync, mkdtempSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RequestContextInstallationStore } from "../src/request-context-installation.js";
import { registerRequestContextDispatcher } from "../src/request-context-compatibility.js";
import { realGoBackGuard } from "../src/update-goback-guard.js";

const ID = "20261127T180000Z-a1b2c3d4", AT = Date.parse("2026-11-27T18:00:00Z");
const dirs: string[] = [];
afterEach(() => { vi.restoreAllMocks(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
function home(prepare?: (db: Database.Database) => void) {
  const h = mkdtempSync(join(tmpdir(), "gb-guard-")); dirs.push(h);
  const db = new Database(join(h, "delivery-outbox.db"));
  db.exec("CREATE TABLE marker(v TEXT); INSERT INTO marker VALUES ('x')");
  prepare?.(db);
  db.close();
  return h;
}
/** On activated, the retained attempt in its invalidates (the S-230 fixture's real transaction, no hand-written SQL). */
const activate = (invalidates: string[]) => (db: Database.Database) => {
  db.exec("CREATE TABLE deliveries(id TEXT);CREATE TABLE delivery_attempts(id TEXT)");
  registerRequestContextDispatcher(db, 1);
  new RequestContextInstallationStore(db).activate({ epoch: "e1", owner: "fleet", activatedAt: AT + 1, invalidates, offeredLatestDeadline: invalidates.length ? AT + 86_400_000 : null },
    { owner: "fleet", current: () => true }, { current: () => true, release() {} }, () => true, 0);
};

describe("S-327: Go back's real S-230 guard", () => {
  it("a missing live outbox DB refuses for now (throws) and creates nothing", () => {
    const h = mkdtempSync(join(tmpdir(), "gb-guard-")); dirs.push(h);
    expect(() => realGoBackGuard(join(h, "delivery-outbox.db"), ID, AT, null)).toThrow(/live delivery-outbox\.db is missing/);
    expect(existsSync(join(h, "delivery-outbox.db"))).toBe(false);
  });

  it("no activation history and a snapshot that lists no outbox: allowed (S-230's answer, passed through)", () => {
    const h = home();
    expect(realGoBackGuard(join(h, "delivery-outbox.db"), ID, AT, null)).toBe(true);
  });

  it("On activated after the update (its id invalidated): the guard's own false", () => {
    const h = home(activate([ID]));
    expect(realGoBackGuard(join(h, "delivery-outbox.db"), ID, AT, null)).toBe(false);
  });

  it("a valid activation that doesn't name the update, and a snapshot from before it: false (the image differs)", () => {
    const before = home();
    const snap = join(mkdtempSync(join(tmpdir(), "gb-snap-")), "delivery-outbox.db"); dirs.push(join(snap, ".."));
    copyFileSync(join(before, "delivery-outbox.db"), snap);
    const h = home(activate([]));
    const close = vi.spyOn(Database.prototype, "close");
    expect(realGoBackGuard(join(h, "delivery-outbox.db"), ID, AT, snap)).toBe(false);
    expect(close.mock.contexts.filter(db => (db as Database.Database).name === snap)).toHaveLength(1);   // Fable P3-1: the copy's handle closed
  });

  it("Fable #4876 P2-3: the live read is SQLite's current WAL view — an activation committed but not checkpointed, its writer still open, gives false", () => {
    const h = home();
    const writer = new Database(join(h, "delivery-outbox.db"));
    try {
      writer.pragma("journal_mode = WAL");
      writer.pragma("wal_autocheckpoint = 0");
      activate([ID])(writer);
      expect(statSync(join(h, "delivery-outbox.db-wal")).size).toBeGreaterThan(0);                 // only in the WAL
      expect(realGoBackGuard(join(h, "delivery-outbox.db"), ID, AT, null)).toBe(false);
    } finally { writer.close(); }
  });

  it("the live DB redirected through a symlink is refused (the boot check's confinement)", () => {
    const real = home();
    const h = mkdtempSync(join(tmpdir(), "gb-guard-")); dirs.push(h);
    symlinkSync(join(real, "delivery-outbox.db"), join(h, "delivery-outbox.db"));
    expect(() => realGoBackGuard(join(h, "delivery-outbox.db"), ID, AT, null)).toThrow();
  });

  it("the live DB is opened read-only and must exist; the live handle closes even when the copy's open throws", () => {
    const h = home();
    const close = vi.spyOn(Database.prototype, "close");
    const missingCopy = join(h, "no-such-copy", "delivery-outbox.db");
    expect(() => realGoBackGuard(join(h, "delivery-outbox.db"), ID, AT, missingCopy)).toThrow();
    expect(existsSync(missingCopy)).toBe(false);                                                    // fileMustExist: nothing created
    // The boot check's own handle and the guard's live handle: both closed (one each), though the copy's open threw.
    const live = join(h, "delivery-outbox.db");
    expect(close.mock.contexts.filter(db => (db as Database.Database).name === live)).toHaveLength(2);
  });
});
