// S-313: a trial (or rollback, or old) generation whose process is already gone ends the takeover wait at once instead
// of after its 60 s bound — the S-252 rig's scenario 2 (ro-s2: start-planned 14:31:28, rolling-back 14:32:28). Proven
// gone: a detached fleet's spawned pid no longer exists; a systemd unit failed, or went inactive after it was seen
// starting (never while it waits to restart, never before its start job ran).
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { takeoverWait, updaterManager, waitTakeover, type HostEnv } from "../src/update-host.js";
import { serviceManager, type Run } from "../src/update-recovery/service-manager.js";
import { realHands } from "../src/update-recovery/recover.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const scratch = () => { const d = mkdtempSync(join(tmpdir(), "s313-")); dirs.push(d); return d; };
const lock = (home: string, nonce: string, pid: number) =>
  writeFileSync(join(home, "fleet.lock"), JSON.stringify({ pid, nonce, createdAt: new Date().toISOString(), role: "fleet" }) + "\n");

function host(o: { spawned?: boolean | number; alive?: Set<number> } = {}) {
  let t = 0;
  const alive = o.alive ?? new Set<number>();
  const x: HostEnv = {
    run: () => ({ status: 1, stdout: "" }), uid: () => 501, sleep: ms => { t += ms; }, now: () => t,
    realpath: p => p, readFile: () => null, exists: pid => alive.has(pid), kill: () => true,
    spawnDetached: () => o.spawned ?? true, execPath: "/n/node", unlink: () => true,
  };
  return { x, alive, clock: () => t };
}

describe("S-313: the takeover wait ends once the started process is gone", () => {
  it("gone after 1 s: null at once (not after 60 s); never gone: the full bound, as before", () => {
    const home = scratch();
    let t = 0;
    const d = { now: () => t, sleep: (ms: number) => { t += ms; }, timeoutMs: 60_000 };
    expect(takeoverWait(home, "n".repeat(32), { ...d, exited: () => t >= 1000 })).toBeNull();
    expect(t).toBe(1000);
    t = 0;
    expect(takeoverWait(home, "n".repeat(32), { ...d, exited: () => false })).toBeNull();
    expect(t).toBe(60_000);
    t = 0;
    expect(takeoverWait(home, "n".repeat(32), d)).toBeNull();
    expect(t).toBe(60_000);
  });

  it("a takeover that lands just before the exit still counts (one more read after the exit)", () => {
    const home = scratch(), nonce = "n".repeat(32);
    let reads = 0;
    expect(takeoverWait(home, nonce, { now: () => 0, sleep: () => {}, timeoutMs: 60_000,
      exited: () => { reads += 1; lock(home, nonce, 4242); return true; } })).toBe(4242);
    expect(reads).toBe(1);
    // The updater's hand passes the probe through.
    const h = host();
    const other = scratch();
    expect(waitTakeover(other, h.x)(nonce, () => h.clock() >= 500)).toBeNull();
    expect(h.clock()).toBe(500);
  });

  it("the recovery runner's hands (recover.cjs) end early the same way", () => {
    const home = scratch();
    const started = performance.now();
    expect(realHands(home, 60_000).waitTakeover("n".repeat(32), () => true)).toBeNull();
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});

describe("S-313: a detached fleet — the pid it spawned", () => {
  const start = (m: ReturnType<typeof updaterManager>) => m.start({ nonce: "n".repeat(32), gen: "trial" });
  it("its spawned pid gone: exited; alive: not; a host that can't say the pid: never proven (as before)", () => {
    const h = host({ spawned: 9100, alive: new Set([9100]) });
    const m = updaterManager(scratch(), null, () => ["/n/node", "/p/dist/cli.js"], h.x);
    expect(m.exited?.()).toBe(false);                                  // nothing started yet
    expect(start(m)).toBe(true);
    expect(m.exited?.()).toBe(false);
    h.alive.delete(9100);
    expect(m.exited?.()).toBe(true);
    const unknown = host({ spawned: true });
    const m2 = updaterManager(scratch(), null, () => ["/n/node", "/p/dist/cli.js"], unknown.x);
    expect(start(m2)).toBe(true);
    expect(m2.exited?.()).toBe(false);
    const failed = updaterManager(scratch(), null, () => ["/n/node", "/p/dist/cli.js"], host({ spawned: false }).x);
    expect(start(failed)).toBe(false);
  });
});

describe("S-313: systemd — the unit's state after the start", () => {
  const SYSTEMD = { kind: "systemd" as const, unit: "agend.service", fragmentPath: "/u/agend.service" };
  function unit(states: string[]) {
    const run: Run = (_command, args) => (args.includes("is-active") ? { status: 0, stdout: `${states.length > 1 ? states.shift() : states[0]}\n` } : { status: 0, stdout: "" });
    let t = 0;
    return serviceManager(SYSTEMD, { run, uid: 1000, sleep: ms => { t += ms; }, now: () => t });
  }

  it("failed: gone; inactive only after it was seen starting or running; waiting to restart (activating) is not gone", () => {
    const failed = unit(["failed"]); failed.start();
    expect(failed.exited?.()).toBe(true);
    const ranThenStopped = unit(["activating", "active", "inactive"]); ranThenStopped.start();
    expect([ranThenStopped.exited?.(), ranThenStopped.exited?.(), ranThenStopped.exited?.()]).toEqual([false, false, true]);
    const beforeJob = unit(["inactive", "inactive", "activating", "inactive"]); beforeJob.start();
    expect([beforeJob.exited?.(), beforeJob.exited?.(), beforeJob.exited?.(), beforeJob.exited?.()]).toEqual([false, false, false, true]);
    const restarting = unit(["activating"]); restarting.start();
    expect([restarting.exited?.(), restarting.exited?.()]).toEqual([false, false]);
  });

  it("a new start forgets what the last one saw", () => {
    const m = unit(["active", "inactive", "inactive"]);
    m.start();
    expect(m.exited?.()).toBe(false);
    m.start();
    expect(m.exited?.()).toBe(false);                                  // inactive, but this start's job hasn't been seen
  });

  it("launchd: never proven (Phase 2 there comes with S-260)", () => {
    const m = serviceManager({ kind: "launchd", unit: "com.agend.fleet", fragmentPath: "/la/x.plist" }, { run: () => ({ status: 113, stdout: "" }), uid: 501, sleep: () => {}, now: () => 0 });
    expect(m.exited).toBeUndefined();
  });
});
