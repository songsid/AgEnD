import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createHubUnitOfWork, hubTxDatabase } from "../src/hub/db.js";
import { HubCore } from "../src/hub/http/core.js";
import { s3bRig } from "./helpers/hub-s3b-rig.js";

it("defers the read lock, fences writes through nested callbacks and restores the caller's mode", async () => {
  const r = await s3bRig();
  try {
    const core = new HubCore({ ...r.httpDeps, uow: createHubUnitOfWork(r.db) }, hubTxDatabase);
    const mode = () => r.db.pragma("query_only", { simple: true });
    const write = () => r.db.exec("INSERT INTO audit_rows VALUES('write')");
    expect(() => core.readAtomic(write)).toThrow();
    expect(() => core.readAtomic(() => core.atomic(write))).toThrow();
    expect(() => core.readAtomic(() => Promise.resolve())).toThrow();
    expect(mode()).toBe(0);
    core.atomic(() => {
      core.readAtomic(() => {
        expect(core.readAtomic(mode)).toBe(1);
        expect(mode()).toBe(1);
      });
      write();
    });
    expect(r.db.prepare("SELECT count(*) FROM audit_rows").pluck().get()).toBe(1);
    r.db.pragma("query_only=ON");
    try { expect(core.readAtomic(mode)).toBe(1); expect(mode()).toBe(1); }
    finally { r.db.pragma("query_only=OFF"); }
  } finally { await r.close(); }
});

it("can read a committed snapshot while another connection holds the WAL writer slot", async () => {
  const r = await s3bRig();
  const dir = mkdtempSync(join(tmpdir(), "hub-snapshot-"));
  const file = join(dir, "snapshot.sqlite");
  const db = new Database(file, { timeout: 0 });
  try {
    db.pragma("journal_mode=WAL");
    db.exec("CREATE TABLE hub_directory_epoch(singleton INTEGER PRIMARY KEY, epoch INTEGER); INSERT INTO hub_directory_epoch VALUES(1,0)");
    const core = new HubCore({ ...r.httpDeps, uow: createHubUnitOfWork(db) }, hubTxDatabase);
    const writer = new Database(file);
    try {
      writer.exec("BEGIN IMMEDIATE; UPDATE hub_directory_epoch SET epoch=1");
      expect(() => core.atomic(() => 0)).toThrow();
      expect(core.readAtomic(d => d.prepare("SELECT epoch FROM hub_directory_epoch").pluck().get())).toBe(0);
      writer.exec("COMMIT");
      expect(() => core.readAtomic(() => 0)).toThrow();
    } finally { writer.close(); }
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
    await r.close();
  }
});
