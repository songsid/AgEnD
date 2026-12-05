/**
 * M-3770 2.5 (Fable's #4554 hardening): the fleet names itself as a generation only from a fleet-role fleet.lock
 * record. An update fence held as the process lock (never done today: only cli.ts sets it, with the fleet role) would
 * otherwise let the barrier arm and the hand-back answer with the updater's nonce.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FleetManager } from "../src/fleet-manager.js";
import { acquireFleetLock, createUpdateFence, releaseFleetLock, setProcessFleetLock, type FleetLockHandle } from "../src/fleet-lock.js";

const dirs: string[] = [];
const held: FleetLockHandle[] = [];
const self = (): { nonce: string; pid: number } | null => (FleetManager.prototype as any).updateControlSelf.call({});

afterEach(() => {
  setProcessFleetLock(undefined as unknown as FleetLockHandle);
  for (const h of held.splice(0)) releaseFleetLock(h);
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const home = (): string => { const d = mkdtempSync(join(tmpdir(), "m3770-self-")); dirs.push(d); return d; };

describe("M-3770 2.5: updateControlSelf answers only for a fleet-role lock", () => {
  it("no process lock: null", () => {
    expect(self()).toBeNull();
  });

  it("the fleet's own lock: its nonce and this pid", () => {
    const h = acquireFleetLock(home());
    held.push(h);
    setProcessFleetLock(h);
    expect(self()).toEqual({ nonce: h.record.nonce, pid: process.pid });
  });

  it("an update fence as the process lock: null, never the updater's nonce", () => {
    const r = createUpdateFence(home(), { pid: process.pid, attemptId: "20261205T000000Z-0123abcd" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    held.push(r.handle);
    expect(r.handle.record.role).toBe("update");
    setProcessFleetLock(r.handle);
    expect(self()).toBeNull();
  });
});
