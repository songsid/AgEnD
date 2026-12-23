/**
 * M-5324: an agent that paused itself while the fleet ran. The pause ends its CLI but leaves the daemon's process status at
 * "running", so every idle check counted it as busy until it woke or the fleet restarted. A real Daemon pauses here, on a
 * stand-in pane (no tmux, no CLI), because a fake daemon that says "stopped" is what hid this. Each idle check is asked:
 * the Hub-requested update, Update when idle (and the names it waits for), and the update transaction (`/update/idle`, the barrier).
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Daemon } from "../src/daemon.js";
import { FleetManager } from "../src/fleet-manager.js";
import { writePausedMarker } from "../src/pause-marker.js";
import { openAttempt } from "../src/update-journal.js";
import { barrierIdle, handOffUnderWay, QuiescenceBarrier } from "../src/update-quiescence.js";

const cleanup: (() => void)[] = [];
afterEach(() => { for (const f of cleanup.splice(0).reverse()) f(); vi.restoreAllMocks(); });

function rig(opts: { daemon?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "m5324-")); cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const fm = new FleetManager(dir) as any;
  const quiet = () => {}; fm.logger = { info: quiet, warn: quiet, error: quiet, debug: quiet, trace: quiet, child: () => fm.logger };
  fm.fleetConfig = { instances: { sleepy: { working_directory: dir }, awake: { working_directory: dir } }, defaults: {} };
  fm.startupComplete = true;
  const instanceDir = fm.getInstanceDir("sleepy"); mkdirSync(instanceDir, { recursive: true });
  let alive = true, release: () => void = () => {};
  const daemon = opts.daemon === false ? null : new Daemon("sleepy", {
    working_directory: dir, auto_pause_after: 30, log_level: "error",
    restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 }, context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 },
  } as never, instanceDir, false, { getQuitCommand: () => "exit", getSessionId: () => null, getReadyPattern: () => /^>$/m,
    getErrorPatterns: () => [], getRuntimeDialogs: () => [] } as never, undefined, fm.logger) as any;
  if (daemon) {
    daemon.tmux = { getWindowId: () => "@1", capturePane: async () => ">", getPaneStatus: async () => ({ alive }) };
    daemon.setProcessStatus("running"); daemon.instanceState = "idle"; fm.instanceStateCache.set("sleepy", { state: "idle" });
    vi.spyOn(daemon, "checkpointSessionId").mockResolvedValue(undefined);
    vi.spyOn(daemon, "freezeRuntimeMonitors").mockImplementation(() => {}); vi.spyOn(daemon, "resumeRuntimeMonitors").mockImplementation(() => {});
    // The quit is held until the test lets the CLI go: that is the "pausing" window.
    vi.spyOn(daemon, "sendQuitSequence").mockImplementation(async () => { await new Promise<void>(done => { release = () => { alive = false; done(); }; }); });
    fm.daemons.set("sleepy", daemon); cleanup.push(() => fm.daemons.delete("sleepy"));
  }
  const status = fm.getInstanceStatus.bind(fm), execution = fm.getInstanceExecutionState.bind(fm);
  vi.spyOn(fm, "getInstanceStatus").mockImplementation((name: unknown) => name === "awake" ? "running" : status(name));
  vi.spyOn(fm, "getInstanceExecutionState").mockImplementation((name: unknown) => name === "awake" ? "idle" : execution(name));
  vi.spyOn(fm, "getInstanceInteraction").mockReturnValue(null);
  vi.spyOn(fm, "hasPendingIdleGatedDelivery").mockReturnValue(false);
  /** Every idle check's answer, side by side: they must agree. */
  const idle = () => ({ hub: fm.hubUpdateIdle(), whenIdle: fm.hubUpdateIdle(fm.localIdleOwned ?? null), waitsFor: fm.updateBusyNames(),
    updater: fm.updateIdleAnswer().idle, barrier: barrierIdle(fm.updateBarrierSnapshot()) });
  const pausing = async () => { const flight = daemon!.pause("idle"); await vi.waitFor(() => expect(daemon!.sendQuitSequence).toHaveBeenCalled()); return { flight, letGo: () => release() }; };
  return { fm, daemon, idle, pausing, paused: async () => { const p = await pausing(); p.letGo(); await p.flight; } };
}
const IDLE = { hub: true, whenIdle: true, waitsFor: [], updater: "idle", barrier: true };
const BUSY = { hub: false, whenIdle: false, waitsFor: ["sleepy"], updater: "busy", barrier: false };

describe("an agent that paused itself while the fleet runs (M-5324)", () => {
  it("counts as idle for every idle check, although its process status still says running", async () => {
    const r = rig();
    expect(r.idle()).toEqual(IDLE);
    await r.paused();
    expect(r.fm.getInstanceStatus("sleepy")).toBe("paused");
    expect(r.daemon.getProcessStatus()).toBe("running");               // the cause: the idle checks must not wait for "stopped"
    expect(r.idle()).toEqual(IDLE);
  });

  it("lets the update transaction hold the fleet", async () => {
    const r = rig(); await r.paused();
    const id = "20261223T010203Z-a1b2c3d4", home = r.fm.dataDir;
    const opened = openAttempt(home, { id, kind: "update", updater: { pid: process.pid, start: { processStart: "self" } },
      from: { name: "@songsid/agend", version: "1.0.0", integrity: null }, to: { name: "@songsid/agend", version: "1.0.1", integrity: null } } as never);
    if (!opened.ok) throw new Error(opened.reason);
    const barrier = new QuiescenceBarrier(home); barrier.bind(opened.attempt);
    expect(barrier.secondCheck(r.fm.updateBarrierSnapshot())).toBe("held");
  });

  it("is busy while the pause is still ending its CLI", async () => {
    const r = rig(); const p = await r.pausing();
    expect(r.fm.getInstanceStatus("sleepy")).toBe("paused");           // the status already says so; the CLI is still there
    expect(r.idle()).toEqual(BUSY);
    p.letGo(); await p.flight;
    expect(r.idle()).toEqual(IDLE);
  });

  it("is busy while it wakes, and idle again when the wake failed", async () => {
    const r = rig(); await r.paused();
    let finish!: (ready: boolean) => void;
    vi.spyOn(r.daemon, "trySpawn").mockImplementation(() => new Promise<boolean>(done => { finish = done; }));
    const waking = r.daemon.wake(1_000, "message"); waking.catch(() => {});
    await vi.waitFor(() => expect(r.daemon.trySpawn).toHaveBeenCalled());
    expect(r.idle()).toEqual(BUSY);
    finish(false); await expect(waking).rejects.toThrow("Wake failed");
    expect(r.idle()).toEqual(IDLE);
  });

  // Fable on #5806: a schedule wakes the daemon directly, so the fleet's own wake signals don't show this wait.
  it("is busy while its wake waits for a credential change to end", async () => {
    const r = rig(); await r.paused();
    let release!: () => void;
    r.daemon.claudeCredentialWakeHold = new Promise<void>(done => { release = () => { r.daemon.claudeCredentialWakeHold = null; done(); }; });
    expect(r.idle()).toEqual(IDLE);                                    // a credential change alone wakes nobody
    let finish!: (ready: boolean) => void;
    vi.spyOn(r.daemon, "trySpawn").mockImplementation(() => new Promise<boolean>(done => { finish = done; }));
    const waking = r.daemon.wake(1_000, "schedule"); waking.catch(() => {});
    expect(r.idle()).toEqual(BUSY);
    release(); await vi.waitFor(() => expect(r.daemon.trySpawn).toHaveBeenCalled());
    expect(r.idle()).toEqual(BUSY);                                    // no gap between the wait and the wake itself
    finish(false); await expect(waking).rejects.toThrow("Wake failed");
    expect(r.idle()).toEqual(IDLE);
  });

  it("is busy as soon as a wake is admitted, before the daemon starts it", async () => {
    const r = rig(); await r.paused();
    const flight = vi.spyOn(r.fm.lifecycle, "wakeInFlight").mockImplementation((name: unknown) => name === "sleepy");
    expect(r.idle()).toEqual(BUSY);
    expect(handOffUnderWay(r.fm.updateBarrierSnapshot())).toBe(true);  // a manual update gives the waking agent its moment too
    flight.mockReturnValue(false); r.fm.wakeCoordinator = { isWaking: (name: string) => name === "sleepy" };
    expect(r.idle()).toEqual(BUSY);
    r.fm.wakeCoordinator = null;
    expect(r.idle()).toEqual(IDLE);
    expect(handOffUnderWay(r.fm.updateBarrierSnapshot())).toBe(false);
  });

  it.each([
    ["a message being handed to it", (fm: any) => fm.handOffsInFlight.set("sleepy", Promise.resolve())],
    ["its queue worker on a message", (fm: any) => fm.queueWorkers.set("sleepy", { busy: true })],
    ["a restart of it", (fm: any) => fm.restartsInFlight.set("sleepy", Promise.resolve())],
  ] as const)("is busy with %s", async (_what, hold) => {
    const r = rig(); await r.paused(); hold(r.fm);
    const { hub, whenIdle, updater, barrier } = r.idle();
    expect({ hub, whenIdle, updater, barrier }).toEqual({ hub: false, whenIdle: false, updater: "busy", barrier: false });
  });
});

it("an agent that was already paused when the fleet started (no daemon) is idle for the update transaction too", () => {
  const r = rig({ daemon: false }); writePausedMarker(r.fm.getInstanceDir("sleepy"), Date.now(), "idle");
  expect(r.fm.getInstanceStatus("sleepy")).toBe("paused");
  expect(r.idle()).toEqual(IDLE);
});
