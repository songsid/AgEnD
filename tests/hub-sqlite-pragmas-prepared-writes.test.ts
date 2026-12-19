/**
 * M-4849 W1-2 (P4a): Hub SQLite read pragmas (cache_size, temp_store, mmap_size) without
 * weakening durability/security pragmas (synchronous=FULL, secure_delete=ON, foreign_keys=ON),
 * plus bounded prepared-statement reuse for hot audit and write queries.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes, randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyHubMigrations, createHubUnitOfWork, openHubDatabase } from "../src/hub/db.js";
import { createHubAudit, HUB_AUDIT_MIGRATION } from "../src/hub/audit/index.js";
import { clearHubReadStatements, runHubSql } from "../src/hub/read-statement.js";

const dbs: Database.Database[] = [];
const dirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const db of dbs.splice(0)) {
    clearHubReadStatements(db);
    if (db.open) db.close();
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("M-4849 W1-2: Hub SQLite pragmas and prepared write/audit statements", () => {
  it("openHubDatabase sets read performance pragmas while preserving FULL durability and secure_delete", () => {
    const home = mkdtempSync(join(tmpdir(), "agend-w1-2-db-"));
    dirs.push(home);
    const db = openHubDatabase(home, "hub/hub.sqlite", { create: true });
    dbs.push(db);

    expect(db.pragma("journal_mode", { simple: true })).toBe("wal");
    expect(db.pragma("foreign_keys", { simple: true })).toBe(1);
    expect(db.pragma("busy_timeout", { simple: true })).toBe(5000);
    expect(db.pragma("secure_delete", { simple: true })).toBe(1);
    expect(db.pragma("synchronous", { simple: true })).toBe(2); // FULL
    expect(db.pragma("cache_size", { simple: true })).toBe(-65536); // 64 MiB
    expect(db.pragma("temp_store", { simple: true })).toBe(2); // MEMORY
    expect(db.pragma("mmap_size", { simple: true })).toBe(268435456); // 256 MiB
  });

  it("runHubSql prepares write statements once per connection, refuses read-only/closed handles, and clears cleanly", () => {
    const db = new Database(":memory:");
    dbs.push(db);
    db.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, val TEXT NOT NULL)");

    expect(() => runHubSql(db, "SELECT * FROM items")).toThrow("read-only");

    const prepare = vi.spyOn(db, "prepare");
    const sql = "INSERT INTO items(id, val) VALUES(?, ?)";
    for (let i = 1; i <= 25; i++) {
      const res = runHubSql(db, sql, i, `v-${i}`);
      expect(res.changes).toBe(1);
    }
    expect(prepare.mock.calls.filter(([q]) => q === sql)).toHaveLength(1);
    expect(db.prepare("SELECT COUNT(*) n FROM items").get()).toEqual({ n: 25 });

    clearHubReadStatements(db);
    runHubSql(db, sql, 26, "v-26");
    expect(prepare.mock.calls.filter(([q]) => q === sql)).toHaveLength(2);

    db.close();
    expect(() => runHubSql(db, sql, 27, "v-27")).toThrow("closed");
  });

  it("runHubSql bounds cached writes at 128 and executes overflow freshly", () => {
    const db = new Database(":memory:");
    dbs.push(db);
    db.exec("CREATE TABLE kv (k TEXT PRIMARY KEY, v INTEGER)");
    const prepare = vi.spyOn(db, "prepare");
    for (let i = 0; i < 140; i++) {
      const sql = `INSERT OR REPLACE INTO kv(k, v) VALUES('k${i}', ?)`;
      runHubSql(db, sql, i);
      runHubSql(db, sql, i + 1);
    }
    const counts = Array.from({ length: 140 }, (_, i) =>
      prepare.mock.calls.filter(([q]) => q === `INSERT OR REPLACE INTO kv(k, v) VALUES('k${i}', ?)`).length,
    );
    expect(counts.slice(0, 128)).toEqual(Array(128).fill(1));
    expect(counts.slice(128)).toEqual(Array(12).fill(2));
  });

  it("createHubAudit incurs zero per-write db.prepare() calls across repeated content writes and reads", () => {
    const db = new Database(":memory:");
    dbs.push(db);
    applyHubMigrations(db, [HUB_AUDIT_MIGRATION]);
    const uow = createHubUnitOfWork(db);
    const audit = createHubAudit({ db, contentKey: randomBytes(32), now: () => 1_700_000_000_000 });

    const prepare = vi.spyOn(db, "prepare");
    const refs: string[] = [];
    for (let i = 0; i < 30; i++) {
      const ref = uow.atomic((tx) => {
        const r = audit.content.put(tx, { question: `message-${i}` });
        audit.append(tx, {
          id: randomUUID(),
          sequence: 0,
          at: 1_700_000_000_000 + i,
          requestId: `req-${i}`,
          actor: { kind: "local-host" },
          action: "question.accepted",
          result: "allowed",
          policyVersion: 1,
          contentRef: r,
        });
        return r;
      });
      refs.push(ref);
    }

    for (let i = 0; i < refs.length; i++) {
      expect(audit.content.get(refs[i]!)).toEqual({ question: `message-${i}` });
    }

    expect(prepare).toHaveBeenCalledTimes(0);
    expect(audit.verifyChain()).toEqual({ ok: true, checked: 30 });
  });
});
