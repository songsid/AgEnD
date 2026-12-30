/**
 * M-5237: `fleet.pid` is a claim, not proof. After a crash or a reboot the number in it can be another program of the
 * same person, so no command signals it before detached-fleet-stop.ts proves the owner (`agend restart`'s and `agend
 * install`'s proof: the same publication, the same process start, a fleet's command line). That holds for a reload too:
 * SIGHUP ends a program that has no handler for it.
 *  - the fleet: signalled right after the proof is taken again;
 *  - gone, or another program: nothing is signalled, and the stale file is removed while it is the one read here;
 *  - not provable (unreadable, not a pid, another user's process): nothing is signalled and the file stays.
 */
import { execFileSync } from "node:child_process";
import { unlinkSync } from "node:fs";
import { clearStoppedPublication, detachedFleetOwner, FLEET_STOP_TIMEOUT_MS, realDetachedOwnerProbes, type DetachedOwner, type DetachedOwnerProbes } from "./detached-fleet-stop.js";
import { t } from "./locale.js";

export type FleetSignalResult =
  | { state: "signalled"; pid: number; owner: DetachedOwner }
  | { state: "none" }
  | { state: "stale"; pid: number }
  | { state: "unproven"; pid: number | null };

export interface FleetSignalIo {
  probes: DetachedOwnerProbes;
  kill(pid: number, signal: "SIGTERM" | "SIGHUP"): void;
  unlink(path: string): void;
  sleep(ms: number): Promise<void>;
  now(): number;
  log(line: string): void;
  error(line: string): void;
}

export const realFleetSignalIo: FleetSignalIo = {
  probes: realDetachedOwnerProbes,
  kill: (pid, signal) => { process.kill(pid, signal); },
  unlink: unlinkSync,
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
  now: () => performance.now(),
  log: line => console.log(line),
  error: line => console.error(line),
};

/** Signal the fleet `pidPath` publishes, only once it is proven to be one. */
export function signalPublishedFleet(pidPath: string, signal: "SIGTERM" | "SIGHUP", io: FleetSignalIo = realFleetSignalIo): FleetSignalResult {
  let owner: DetachedOwner | null;
  try { owner = detachedFleetOwner(pidPath, io.probes); } catch { return { state: "unproven", pid: null }; }
  if (!owner) return { state: "none" };
  const { pid } = owner;
  if (!Number.isSafeInteger(pid) || pid <= 1) return { state: "unproven", pid: null };
  // The first look claims the process start; the second, right before the signal, proves it is still that process.
  let state = owner.inspect();
  if (state === "fleet") state = owner.inspect();
  if (state === "fleet") {
    try { io.kill(pid, signal); return { state: "signalled", pid, owner }; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") return { state: "unproven", pid }; }
  } else if (state !== "gone" && state !== "other") return { state: "unproven", pid };
  clearPublication(pidPath, owner, io);
  return { state: "stale", pid };
}

const STOP_POLL_MS = 200;

const processGone = (pid: number, io: FleetSignalIo): boolean => {
  try { io.probes.kill0(pid); return io.probes.exited(pid); }
  catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
};
const clearPublication = (pidPath: string, owner: DetachedOwner, io: FleetSignalIo): void => {
  clearStoppedPublication(pidPath, owner, { readPidFile: io.probes.readPidFile, unlink: io.unlink });
};
const fleetExited = (pid: number, owner: DetachedOwner, io: FleetSignalIo): boolean => {
  const state = owner.inspect();
  // A new fleet may publish itself as soon as this one is gone: then only the signalled process tells.
  return state === "gone" || state === "other" || (state === "unknown" && processGone(pid, io));
};
/** Wait for the signalled fleet process to exit (sharing the 5-minute outer stop budget) and clear its stale PID file. */
async function waitForFleetExit(pidPath: string, pid: number, owner: DetachedOwner, io: FleetSignalIo, timeoutMs: number): Promise<boolean> {
  const deadline = io.now() + timeoutMs;
  while (true) {
    if (fleetExited(pid, owner, io)) {
      clearPublication(pidPath, owner, io);
      return true;
    }
    const remaining = deadline - io.now();
    if (remaining <= 0) return false;
    await io.sleep(Math.min(STOP_POLL_MS, remaining));
  }
}

/** Why nothing was signalled, and what to do about it. */
export function unprovenFleetText(pidPath: string, pid: number | null): string {
  return pid === null ? t("cli.fleet_pid_unreadable", pidPath) : t("cli.fleet_pid_unproven", pid, pidPath);
}

/** `agend fleet stop`: its exit code. */
export async function stopFleetByPid(pidPath: string, io: FleetSignalIo = realFleetSignalIo, timeoutMs = FLEET_STOP_TIMEOUT_MS): Promise<number> {
  const result = signalPublishedFleet(pidPath, "SIGTERM", io);
  if (result.state === "none") { io.error("Fleet is not running (no PID file found)"); return 1; }
  if (result.state === "stale") { io.error(t("cli.fleet_pid_stale")); return 1; }
  if (result.state === "unproven") { io.error(unprovenFleetText(pidPath, result.pid)); return 1; }
  if (await waitForFleetExit(pidPath, result.pid, result.owner, io, timeoutMs)) {
    io.log("Fleet stopped");
    return 0;
  }
  io.error(`Fleet (PID ${result.pid}) is still running after ${Math.round(timeoutMs / 1000)} seconds. Run the same command again to keep waiting.`);
  return 1;
}

/** `agend stop` without a service (`fallback: false`), or when its service manager can't be reached: its exit code. */
export async function stopServiceFleetByPid(pidPath: string, fallback: boolean, io: FleetSignalIo = realFleetSignalIo, timeoutMs = FLEET_STOP_TIMEOUT_MS): Promise<number> {
  const result = signalPublishedFleet(pidPath, "SIGTERM", io);
  if (result.state === "unproven") { io.error(unprovenFleetText(pidPath, result.pid)); return 1; }
  if (result.state !== "signalled") {
    io.log(result.state === "stale" ? "Fleet not running."
      : fallback ? "Service is not running or already stopped." : "No service installed and no running fleet found.");
    return 0;
  }
  if (await waitForFleetExit(pidPath, result.pid, result.owner, io, timeoutMs)) {
    io.log(fallback ? `Stopped fleet via PID (${result.pid}). Service manager unavailable.` : `Stopped fleet (PID ${result.pid})`);
    return 0;
  }
  io.error(`Fleet (PID ${result.pid}) is still running after ${Math.round(timeoutMs / 1000)} seconds. Run the same command again to keep waiting.`);
  return 1;
}

/**
 * Before a setup starts the service it just wrote (service-installer.ts activateService): the hand-started fleet, if
 * there is one, is asked to stop and given two seconds. A fleet that can't be proven may still be running, so this
 * throws and no service starts beside it.
 */
export function stopFleetBeforeService(pidPath: string, io: FleetSignalIo = realFleetSignalIo): void {
  const result = signalPublishedFleet(pidPath, "SIGTERM", io);
  if (result.state === "unproven") throw new Error(unprovenFleetText(pidPath, result.pid));
  if (result.state !== "signalled") return;
  for (let i = 0; i < 20; i++) {
    const state = result.owner.inspect();
    if (state === "gone" || state === "other") break;
    execFileSync("sleep", ["0.1"]);
  }
  clearPublication(pidPath, result.owner, io);
}

/** `agend reload`: its exit code. */
export function reloadFleetByPid(pidPath: string, io: FleetSignalIo = realFleetSignalIo): number {
  const result = signalPublishedFleet(pidPath, "SIGHUP", io);
  if (result.state === "signalled") { io.log(`✓ Sent SIGHUP to fleet (PID ${result.pid}) — config will be reloaded`); return 0; }
  io.error(result.state === "none" ? "Fleet is not running. Start with: agend start"
    : result.state === "stale" ? `Fleet process not found (PID ${result.pid}). It may have crashed.` : unprovenFleetText(pidPath, result.pid));
  return 1;
}

/** After `agend schedule add`, `update`, `delete`, `enable` or `disable`: a running fleet reads the schedules now. */
export function notifyFleetReload(pidPath: string, io: FleetSignalIo = realFleetSignalIo): void {
  const result = signalPublishedFleet(pidPath, "SIGHUP", io);
  if (result.state === "unproven") io.error(unprovenFleetText(pidPath, result.pid));
  else io.log(result.state === "signalled" ? "Fleet manager notified to reload config." : "Fleet manager not running. Config will be loaded on next start.");
}

/** Quickstart, after it wrote fleet.yaml: `done` is its own line for a fleet that was told. */
export function quickstartReload(pidPath: string, done: string, io: FleetSignalIo = realFleetSignalIo): void {
  const result = signalPublishedFleet(pidPath, "SIGHUP", io);
  if (result.state === "signalled") io.log(done);
  else if (result.state === "unproven") io.error(`  ${unprovenFleetText(pidPath, result.pid)}`);
}
