/**
 * M-3960: a fleet started with a persisted-paused instance. Startup skips it ("Persisted paused instance — skipping
 * startup"), so it has no daemon. Both idle checks — the Hub-requested update (hubUpdateIdle) and the local Update when
 * idle card (updateBusyNames, its waitingFor) — must count it as idle, and still count a wake on its way as busy.
 * The real FleetManager status path; the other agent's state is stubbed; no daemon, CLI or tmux is started.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { FleetManager } from "../src/fleet-manager.js";
import { clearPausedMarker, hasPausedMarker, writePausedMarker } from "../src/pause-marker.js";

const cleanup: (() => void)[] = [];
afterEach(() => { for (const f of cleanup.splice(0).reverse()) f(); vi.restoreAllMocks(); });

async function startedFleet() {
  const dir = mkdtempSync(join(tmpdir(), "m3960-")); cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const fm = new FleetManager(dir) as any;
  const quiet = () => {}; fm.logger = { info: quiet, warn: quiet, error: quiet, debug: vi.fn(), trace: quiet, child: () => fm.logger };
  const sleeper = { working_directory: join(dir, "work-sleeper") }, awake = { working_directory: join(dir, "work-awake") };
  fm.fleetConfig = { instances: { awake, sleeper }, defaults: {} };
  // Startup diagnostics would start real samplers; this test only needs the start path's pause decision.
  vi.spyOn(fm, "startHostMonitoringRuntime").mockImplementation(() => {}); fm.memoryPressure = undefined;
  mkdirSync(fm.getInstanceDir("sleeper"), { recursive: true }); writePausedMarker(fm.getInstanceDir("sleeper"), Date.now() - 3_600_000, "operator");
  await fm.startInstance("sleeper", sleeper, true);
  fm.startupComplete = true;
  // The other agent is up and idle (its daemon is out of scope here); the paused one goes through the real status path.
  const real = fm.getInstanceStatus.bind(fm);
  vi.spyOn(fm, "getInstanceStatus").mockImplementation((name: unknown) => name === "awake" ? "running" : real(name));
  vi.spyOn(fm, "getInstanceExecutionState").mockImplementation((name: unknown) => name === "awake" ? "idle" : "unknown");
  vi.spyOn(fm, "getInstanceInteraction").mockReturnValue(null);
  vi.spyOn(fm, "hasPendingIdleGatedDelivery").mockReturnValue(false);
  return fm;
}

it("counts a persisted-paused instance with no daemon as idle for the Hub update and Update when idle", async () => {
  const fm = await startedFleet();
  expect(fm.logger.debug).toHaveBeenCalledWith({ name: "sleeper" }, "Persisted paused instance — skipping startup");
  expect(fm.daemons.has("sleeper")).toBe(false);
  expect(hasPausedMarker(fm.getInstanceDir("sleeper"))).toBe(true);
  expect(fm.getInstanceStatus("sleeper")).toBe("paused");
  expect(fm.hubUpdateIdle()).toBe(true);
  expect(fm.hubUpdateIdle(fm.localIdleOwned ?? null)).toBe(true);   // the local card's agentsIdle
  expect(fm.updateBusyNames()).toEqual([]);                          // the local card's waitingFor
});

it("still counts the paused instance as busy while a wake is on its way", async () => {
  const fm = await startedFleet();
  const flight = vi.spyOn(fm.lifecycle, "wakeInFlight").mockImplementation((name: unknown) => name === "sleeper");
  expect(fm.hubUpdateIdle()).toBe(false);
  expect(fm.updateBusyNames()).toEqual(["sleeper"]);
  flight.mockReturnValue(false);
  fm.wakeCoordinator = { isWaking: (name: string) => name === "sleeper" };
  expect(fm.hubUpdateIdle()).toBe(false);
  expect(fm.updateBusyNames()).toEqual(["sleeper"]);
  fm.wakeCoordinator = null;
  expect(fm.hubUpdateIdle()).toBe(true);
});

// Prism #4634: a cold wake clears the pause marker before its daemon exists (binary resolution, then registration), so in
// that window the status reads stopped. The wake must still hold both checks, ahead of the stopped/crashed skip.
it("counts a cold wake as busy in the window after it cleared the pause marker and before its daemon exists", async () => {
  const fm = await startedFleet();
  let finish!: () => void;
  fm.lifecycle.wakeFlights.set("sleeper", new Promise<void>(resolve => { finish = resolve; }));
  clearPausedMarker(fm.getInstanceDir("sleeper"));
  expect(fm.daemons.has("sleeper")).toBe(false);
  expect(fm.getInstanceStatus("sleeper")).toBe("stopped");
  expect(fm.hubUpdateIdle()).toBe(false);
  expect(fm.updateBusyNames()).toEqual(["sleeper"]);
  // The coordinator's admission alone holds them too.
  fm.lifecycle.wakeFlights.delete("sleeper"); finish();
  fm.wakeCoordinator = { isWaking: (name: string) => name === "sleeper" };
  expect(fm.hubUpdateIdle()).toBe(false);
  expect(fm.updateBusyNames()).toEqual(["sleeper"]);
  // Settled with no daemon (a wake that failed): stopped, not busy.
  fm.wakeCoordinator = null;
  expect(fm.hubUpdateIdle()).toBe(true);
  expect(fm.updateBusyNames()).toEqual([]);
});

it("keeps a paused instance whose daemon is still live as busy until its process stops", async () => {
  const fm = await startedFleet();
  let status = "running";
  fm.daemons.set("sleeper", { isPaused: true, getProcessStatus: () => status });
  cleanup.push(() => fm.daemons.delete("sleeper"));
  expect(fm.getInstanceStatus("sleeper")).toBe("paused");
  expect(fm.hubUpdateIdle()).toBe(false);
  expect(fm.updateBusyNames()).toEqual(["sleeper"]);
  status = "stopped";
  expect(fm.hubUpdateIdle()).toBe(true);
  expect(fm.updateBusyNames()).toEqual([]);
});

it("exposes the lifecycle's wake flight", async () => {
  const fm = await startedFleet();
  expect(fm.lifecycle.wakeInFlight("sleeper")).toBe(false);
  fm.lifecycle.wakeFlights.set("sleeper", Promise.resolve());
  expect(fm.lifecycle.wakeInFlight("sleeper")).toBe(true);
  fm.lifecycle.wakeFlights.delete("sleeper");
});

const attempt = { id: "20261217T061553Z-82418caf", stage: "opened" };

it("allows both the transaction wait and arm for a persisted pause without a daemon", async () => {
  const fm = await startedFleet();
  expect(fm.daemons.has("sleeper")).toBe(false);
  expect(fm.updateIdleAnswer()).toEqual({ idle: "idle" });
  try {
    expect(fm.armUpdateBarrier(attempt)).toEqual({ status: "ok", value: "held" });
  } finally {
    fm.setUpdateBarrier(null);
  }
});

it("holds the transaction for a wake before and after the marker clears", async () => {
  const fm = await startedFleet();
  fm.wakeCoordinator = { isWaking: (name: string) => name === "sleeper" };
  expect(fm.updateIdleAnswer()).toEqual({ idle: "busy" });
  clearPausedMarker(fm.getInstanceDir("sleeper"));
  expect(fm.updateIdleAnswer()).toEqual({ idle: "busy" });
  fm.wakeCoordinator = null;
  expect(fm.updateIdleAnswer()).toEqual({ idle: "idle" });
});

it.each(["running", undefined])("keeps a paused daemon with process status %s busy for a transaction", async status => {
  const fm = await startedFleet();
  fm.daemons.set("sleeper", { isPaused: true, getProcessStatus: () => status });
  cleanup.push(() => fm.daemons.delete("sleeper"));
  expect(fm.updateIdleAnswer()).toEqual({ idle: "busy" });
});

it("rechecks lifecycle admission and outstanding work at arm even after an idle poll", async () => {
  const fm = await startedFleet();
  expect(fm.updateIdleAnswer()).toEqual({ idle: "idle" });
  fm.lifecycle.wakeFlights.set("sleeper", Promise.resolve());
  expect(fm.armUpdateBarrier(attempt).value).toBe("busy");
  fm.lifecycle.wakeFlights.delete("sleeper");
  fm.restartsInFlight.set("sleeper", Promise.resolve());
  expect(fm.armUpdateBarrier(attempt).value).toBe("busy");
  expect(fm.updateBarrier).toBeNull();
});
