import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { HubTransportStore, migrateHubTransportStore } from "../src/hub/store.js";
import { HubPairingService } from "../src/hub/pairing.js";
import * as protocol from "../src/hub/owner-protocol.js";

const cleanups: (() => void)[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const clean of cleanups.splice(0)) clean();
});

function fixture() {
  const home = mkdtempSync(join(tmpdir(), "transport-test-"));
  const db = new Database(join(home, "state.db"));
  cleanups.push(() => { db.close(); rmSync(home, { recursive: true, force: true }); });
  migrateHubTransportStore(db);
  let floor = 0, held = true;
  const read = vi.fn(() => floor);
  const store = new HubTransportStore(db, { floor: { read, raise: n => { floor = n; } }, appendAudit() {} });
  store.initialize();
  const id = randomUUID();
  const audit = { requestId: randomUUID(), actor: { kind: "local-host" }, action: "fixture", result: "completed", at: Date.now() } as const;
  store.mutate(audit, state => {
    state.fleets.push({ id, owner: { realm: "lab", objectId: randomUUID() }, credentialHash: null, generation: 1, status: "active" });
  });
  const lease = { home, held: () => held, release() { held = false; } };
  const pairing = new HubPairingService({ store, enabled: () => true, directory: {} as never, identity: {} as never, fenceFleet() {} });
  const activate = () => {
    // Only substitute the platform capability check. Exercise real SQLite triggers and data_version.
    vi.spyOn(protocol, "ownsHubTransport").mockReturnValue(true);
    store.enableOwnedReads(lease);
    read.mockClear();
  };
  const current = () => pairing.bindingCurrent(id, 1, 0);
  return { db, audit, store, read, current, activate, lease, mismatch() { floor++; } };
}

it("keeps the physical fence without proven ownership and checks the floor before activation", () => {
  const r = fixture();
  r.store.enableOwnedReads(r.lease);
  r.read.mockClear();
  for (let i = 0; i < 10; i++) expect(r.current()).toBe(true);
  expect(r.read).toHaveBeenCalledTimes(10);
  r.mismatch();
  expect(r.activate).toThrow("uncertain");
  expect(r.current()).toBe(false);
});

it("shares a validated image for bindings and synchronously publishes only committed bytes", () => {
  const r = fixture();
  r.activate();
  const clone = vi.spyOn(globalThis, "structuredClone");
  for (let i = 0; i < 10; i++) expect(r.current()).toBe(true);
  expect(r.read).not.toHaveBeenCalled();
  expect(clone).not.toHaveBeenCalled();
  clone.mockRestore();
  const leaked = r.store.mutate(r.audit, state => {
    state.fleets[0]!.status = "revoked";
    state.revocationVersion++;
    return state;
  }, () => { expect(r.current()).toBe(true); });
  leaked.fleets[0]!.status = "active";
  r.read.mockClear();
  expect(r.current()).toBe(false);
  expect(r.store.read().fleets[0]!.status).toBe("revoked");
  expect(r.store.readVersion()).toEqual({ revision: 2, revocationVersion: 1 });
  expect(r.read).not.toHaveBeenCalled();
});

it("does not publish a nested transaction image after rollback past a raised floor", () => {
  const r = fixture();
  r.activate();
  expect(() => r.db.transaction(() => {
    r.store.mutate(r.audit, state => { state.revocationVersion++; });
    expect(r.store.readVersion().revocationVersion).toBe(1);
    throw Error("rollback");
  })()).toThrow("rollback");
  expect(r.current()).toBe(false);
  expect(() => r.store.readVersion()).toThrow("uncertain");
});

it.each(["owner", "foreign", "local"])("refuses stale authority after %s change", kind => {
  const r = fixture();
  r.activate();
  expect(r.current()).toBe(true);
  if (kind === "owner") r.lease.release();
  if (kind === "foreign") {
    const other = new Database(r.db.name);
    try { other.exec("CREATE TABLE changed(x)"); } finally { other.close(); }
  }
  if (kind === "local") r.db.exec("DELETE FROM hub_transport_state");
  expect(r.current()).toBe(false);
  expect(() => r.store.readVersion()).toThrow("uncertain");
});
