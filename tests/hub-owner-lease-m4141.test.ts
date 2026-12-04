import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { takeHubOwnerLease, withHubSettingsWrite } from "../src/hub/owner-lease.js";
import { HUB_OWNER_LEASE_FILE } from "../src/hub/owner-lease-paths.js";
import { hubMigrationsWithOwner, markHubOwnerProtocol, supportsNativeHubOwnership } from "../src/hub/owner-protocol.js";
import { applyHubMigrations, assertHubMigrationsCurrent, openHubDatabase } from "../src/hub/db.js";
import { takeSnapshot, walkScope } from "../src/update-snapshot.js";
import { restoreHome } from "../src/update-restore.js";

const binding = createRequire(import.meta.url).resolve("better-sqlite3");
function attemptFromAnotherProcess(home: string) {
  const child = spawnSync(process.execPath, ["-e", `
    const Database = require(process.argv[1]);
    try {
      const db = new Database(process.argv[2], {fileMustExist: true, timeout: 0});
      db.exec("BEGIN EXCLUSIVE");
      db.close();
      console.log("acquired");
    } catch (error) {
      console.log(error.code ?? error.name);
    }
  `, binding, join(home, HUB_OWNER_LEASE_FILE)], { encoding: "utf8", timeout: 5000 });
  expect(child.status, child.stderr).toBe(0);
  return child.stdout.trim();
}

describe.skipIf(process.platform === "win32")("Hub owner lease", () => {
  let home: string;
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), "hub-owner-lease-")); });
  afterEach(() => { rmSync(home, { recursive: true, force: true }); });

  it("locks the inode across processes and releases only when the owner closes it", () => {
    const lease = takeHubOwnerLease(home);
    try {
      expect(lease.held()).toBe(true);
      expect(attemptFromAnotherProcess(home)).toBe("SQLITE_BUSY");
      expect(() => takeHubOwnerLease(home)).toThrow(/already in use/);
      expect(attemptFromAnotherProcess(home)).toBe("SQLITE_BUSY");
    } finally { lease.release(); }
    lease.release();
    expect(lease.held()).toBe(false);
    expect(attemptFromAnotherProcess(home)).toBe("acquired");
  });

  it("requires a live owner to open a marked database and refuses the old migration registry", () => {
    const owner = takeHubOwnerLease(home);
    const db = openHubDatabase(home, "hub/hub.sqlite", { create: true });
    const migrations = [{ component: "s5-instance", version: 1, up() {} }];
    try {
      applyHubMigrations(db, migrations);
      expect(hubMigrationsWithOwner(db, migrations, owner)).toEqual(migrations);
      db.prepare("INSERT INTO hub_schema VALUES ('s5-owner-lease', 1)").run();
      expect(() => applyHubMigrations(db, migrations)).toThrow(/this version does not know/);
      expect(() => hubMigrationsWithOwner(db, migrations, undefined)).toThrow(/lock is required/);
      assertHubMigrationsCurrent(db, hubMigrationsWithOwner(db, migrations, owner));
    } finally { db.close(); owner.release(); }
  });

  it("does not mark a different database with the server ownership protocol", () => {
    const owner = takeHubOwnerLease(home);
    const db = openHubDatabase(home, "hub/wrong.sqlite", { create: true });
    try {
      applyHubMigrations(db, []);
      expect(() => markHubOwnerProtocol(db, owner)).toThrow(/ownership is not proven/);
      expect(db.prepare("SELECT component FROM hub_schema").all()).toEqual([]);
    } finally { db.close(); owner.release(); }
    expect(supportsNativeHubOwnership(owner)).toBe(false);
  });

  it("lets the synchronous settings writer borrow the owner without reopening its inode", () => {
    const lease = takeHubOwnerLease(home);
    try {
      withHubSettingsWrite(home, () => expect(attemptFromAnotherProcess(home)).toBe("SQLITE_BUSY"));
      expect(lease.held()).toBe(true);
      expect(attemptFromAnotherProcess(home)).toBe("SQLITE_BUSY");
    } finally { lease.release(); }
  });

  it("recognizes aliases and refuses to follow a lease-file symlink", () => {
    const lease = takeHubOwnerLease(home);
    try {
      const alias = join(home, "alias");
      symlinkSync(home, alias);
      expect(() => takeHubOwnerLease(alias)).toThrow(/already in use/);
    } finally { lease.release(); }
    rmSync(join(home, HUB_OWNER_LEASE_FILE));
    symlinkSync("target", join(home, HUB_OWNER_LEASE_FILE));
    expect(() => takeHubOwnerLease(home)).toThrow("AgEnD couldn't confirm that the Hub is stopped. Stop the Hub and try again.");
  });

  it("refuses to restore retained Hub data while the owner holds the lease", () => {
    const attempt = mkdtempSync(join(tmpdir(), "hub-owner-restore-"));
    const proveWritersGone = () => ({ ok: true as const });
    const floor = join(home, "hub/floors/transport");
    mkdirSync(join(home, "hub/floors"), { recursive: true });
    writeFileSync(floor, "1");
    const snap = takeSnapshot(home, attempt, { proveWritersGone });
    expect(snap.ok).toBe(true);
    writeFileSync(floor, "2");
    const lease = takeHubOwnerLease(home);
    try {
      expect(restoreHome(home, attempt, { proveWritersGone })).toMatchObject({
        ok: false, manual: true, reason: expect.stringContaining("owner lease"),
      });
      expect(restoreHome(home, attempt, { proveWritersGone, takeHubRestoreLease: takeHubOwnerLease })).toMatchObject({
        ok: false, manual: false, reason: expect.stringContaining("already in use"),
      });
      expect(existsSync(join(attempt, "restore.log"))).toBe(false);
      expect(readFileSync(floor, "utf8")).toBe("2");
    } finally {
      lease.release();
      rmSync(attempt, { recursive: true, force: true });
    }
  });

  it("walks and snapshots the home without opening the lease inode", () => {
    const attempt = mkdtempSync(join(tmpdir(), "hub-owner-snapshot-"));
    const lease = takeHubOwnerLease(home);
    try {
      writeFileSync(join(home, "fleet.yaml"), "fleet: []\n");
      expect(walkScope(home).files).toEqual(["fleet.yaml"]);
      const snapshot = takeSnapshot(home, attempt, { proveWritersGone: () => ({ ok: true }) });
      expect(snapshot.ok).toBe(true);
      expect(attemptFromAnotherProcess(home)).toBe("SQLITE_BUSY");
    } finally {
      lease.release();
      rmSync(attempt, { recursive: true, force: true });
    }
  });
});
