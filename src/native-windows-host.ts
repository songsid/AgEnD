/**
 * AgEnD 3.0 prototype (M-5204, S-426): the coordinator itself on native Windows, with no WSL.
 *
 * tmux has no Windows build, so a fleet there runs only agents that need none (`runtime: windows`, the per-turn exec
 * adapter). Every question "is this that kind of host?" is asked here, so the POSIX paths stay as they are.
 */
import { readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFileSync } from "./atomic-write.js";

export function hostHasTmux(platform: NodeJS.Platform = process.platform): boolean {
  return platform !== "win32";
}

/** Why an agent that needs a terminal pane is refused on such a host. */
export const NO_TMUX_ON_WINDOWS =
  "This AgEnD runs directly on Windows, where agents that need tmux cannot start. Create the agent with the Native Windows runtime, or run AgEnD in WSL.";

/**
 * The stop request on native Windows, where SIGTERM ends a process without its handler: `agend fleet stop` leaves this
 * file in the AgEnD home, and the fleet it names shuts down as for a signal. It needs no port, no config and no web
 * server, so it also works while the fleet starts. Whoever can write to the home could end the process anyway.
 */
export const HOST_STOP_FILE = "host-stop.json";

export interface FleetOwner { pid: number; nonce: string }

/** The fleet that holds this home's lock (its pid and the lock's one-time nonce), or null. */
export function fleetOwner(dataDir: string): FleetOwner | null {
  try {
    const { pid, nonce, role } = JSON.parse(readFileSync(join(dataDir, "fleet.lock"), "utf8")) as { pid?: unknown; nonce?: unknown; role?: unknown };
    return Number.isSafeInteger(pid) && (pid as number) > 1 && typeof nonce === "string" && nonce && (role === undefined || role === "fleet")
      ? { pid: pid as number, nonce } : null;
  } catch { return null; }
}

/** Ask exactly this fleet to stop. A later fleet has another nonce, so a request left behind never stops it. */
export function requestHostStop(dataDir: string, owner: FleetOwner): void {
  atomicWriteFileSync(join(dataDir, HOST_STOP_FILE), JSON.stringify({ nonce: owner.nonce }) + "\n", { mode: 0o600 });
}

/** After that fleet has ended: remove a request it never read (a second stop while it was shutting down). */
export function clearHostStop(dataDir: string, owner: FleetOwner): void {
  const file = join(dataDir, HOST_STOP_FILE);
  try { if ((JSON.parse(readFileSync(file, "utf8")) as { nonce?: unknown }).nonce === owner.nonce) unlinkSync(file); } catch { /* none, or not ours */ }
}

/** The fleet's side: `stop` runs once, when a request names this fleet. Returns the way to end the watch. */
export function watchHostStop(dataDir: string, nonce: string, stop: () => void, everyMs = 500): () => void {
  const file = join(dataDir, HOST_STOP_FILE);
  const timer = setInterval(() => {
    let asked: unknown;
    try { asked = (JSON.parse(readFileSync(file, "utf8")) as { nonce?: unknown }).nonce; } catch { return; }   // none, or not readable yet
    if (asked !== nonce) return;
    clearInterval(timer);
    try { unlinkSync(file); } catch { /* it names this fleet only: harmless when left */ }
    stop();
  }, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}

/** PowerShell's arguments that print one process's command line; the id is a number, so nothing can be injected. */
export function windowsCommandLineArgs(pid: number): string[] {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error("Not a process id");
  return ["-NoProfile", "-NonInteractive", "-Command",
    `[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CommandLine`];
}
