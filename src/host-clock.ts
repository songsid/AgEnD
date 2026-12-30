/**
 * M-4267: this computer's clock, for Settings' "The AgEnD computer's clock" row — whether automatic time sync is on, how far
 * the clock is from the Hub (the member link's measurement) and, on WSL, from Windows, and Sync time now.
 *
 * Sync time now runs one fixed command, chosen here and never from the request: on WSL `hwclock -s` (WSL's hardware
 * clock follows Windows; a WSL clock that fell behind after sleep is set from it), on another Linux a restart of
 * systemd-timesyncd (an NTP sync now) only when it is the active time service, else `hwclock -s`. The request names only
 * which of the two the page was shown (`method`): a plan that changed since is refused, never run in its place. It runs only when this process may
 * set the clock: root, or CAP_SYS_TIME with the hardware clock readable for hwclock. Otherwise the row shows the command
 * to run with sudo. Linux only: native Windows and macOS have no row.
 */
import { accessSync, constants, existsSync, readFileSync } from "node:fs";
import { execFile } from "./child-process.js";
import { detectWsl, realHost, windowsReach, type WslHost } from "./wsl-host.js";

export type ClockMethod = "hwclock" | "timesyncd";
export interface ClockCommandResult { ok: boolean; stdout: string }
export type ClockRunner = (file: string, args: string[], timeoutMs: number) => Promise<ClockCommandResult>;

/** No account environment, shell or user PATH; bounded time and output. */
export const runClockCommand: ClockRunner = (file, args, timeoutMs) => new Promise(resolve => {
  try {
    execFile(file, args, { encoding: "utf8", cwd: "/", env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LC_ALL: "C", LANG: "C" }, timeout: timeoutMs,
      killSignal: "SIGKILL", maxBuffer: 16 * 1024 }, (error, stdout) => resolve({ ok: !error, stdout: String(stdout ?? "") }));
  } catch { resolve({ ok: false, stdout: "" }); }
});

export interface HostClockDeps {
  platform: NodeJS.Platform;
  host: WslHost;
  run: ClockRunner;
  /** This computer's clock, and one no time sync steps: their difference moving is a step of the clock. */
  now(): number;
  steady(): number;
  uid(): number | null;
  /** /proc/self/status, or null. */
  procStatus(): string | null;
  readable(path: string): boolean;
  exists(path: string): boolean;
  sleep(ms: number): Promise<void>;
}

export function realClockDeps(): HostClockDeps {
  return {
    platform: process.platform, host: realHost(), run: runClockCommand, now: Date.now, steady: () => performance.now(),
    uid: () => typeof process.getuid === "function" ? process.getuid() : null,
    procStatus: () => { try { return readFileSync("/proc/self/status", "utf8"); } catch { return null; } },
    readable: path => { try { accessSync(path, constants.R_OK); return true; } catch { return false; } },
    exists: path => existsSync(path),
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms).unref?.()),
  };
}

/** The row exists only on Linux (WSL included). */
export const hostClockSupported = (platform: NodeJS.Platform): boolean => platform === "linux";

const CAP_SYS_TIME = 25n;
/** CAP_SYS_TIME in this process's effective set. */
export function hasCapSysTime(status: string | null): boolean {
  const hex = status?.match(/^CapEff:\s+([0-9a-f]{1,16})$/m)?.[1];
  return hex !== undefined && ((BigInt(`0x${hex}`) >> CAP_SYS_TIME) & 1n) === 1n;
}

export interface AutoSync { on: boolean; synchronized: boolean }
/** `timedatectl show`: NTP (auto sync on) and NTPSynchronized. null: no timedatectl answer. */
export async function readAutoSync(deps: HostClockDeps): Promise<AutoSync | null> {
  const r = await deps.run("timedatectl", ["show", "-p", "NTP", "-p", "NTPSynchronized"], 3_000);
  if (!r.ok) return null;
  const value = (key: string) => r.stdout.match(new RegExp(`^${key}=(yes|no)$`, "m"))?.[1];
  const on = value("NTP"), synchronized = value("NTPSynchronized");
  if (on === undefined || synchronized === undefined) return null;
  return { on: on === "yes", synchronized: synchronized === "yes" };
}

export interface ClockPlan { platform: "wsl" | "linux"; method: ClockMethod; canSet: boolean; command: string }
/** The one command each method runs (with sudo in the page's copy-to-run line). */
export const CLOCK_COMMANDS: Readonly<Record<ClockMethod, string>> = { hwclock: "hwclock -s", timesyncd: "systemctl restart systemd-timesyncd" };
export const isClockMethod = (value: unknown): value is ClockMethod => value === "hwclock" || value === "timesyncd";
const TIMESYNCD = ["/usr/lib/systemd/systemd-timesyncd", "/lib/systemd/systemd-timesyncd"];
/** Which command Sync time now runs here, and whether this process may run it. */
export async function clockPlan(deps: HostClockDeps): Promise<ClockPlan> {
  const wsl = detectWsl(deps.host).wsl;
  // #4991 F1: timesyncd only when it is the running time service. Where chronyd (or another) keeps the time — chronyd's
  // unit Conflicts= timesyncd — or after `timedatectl set-ntp false`, a restart would replace that service or undo the choice.
  const timesyncd = !wsl && TIMESYNCD.some(path => deps.exists(path))
    && (await deps.run("systemctl", ["is-active", "--quiet", "systemd-timesyncd"], 3_000)).ok;
  const method: ClockMethod = timesyncd ? "timesyncd" : "hwclock";
  const root = deps.uid() === 0;
  // timesyncd is restarted through systemd (root); hwclock sets the clock (CAP_SYS_TIME) from the hardware clock it reads.
  const canSet = method === "timesyncd" ? root : (root || hasCapSysTime(deps.procStatus())) && deps.readable("/dev/rtc0");
  return { platform: wsl ? "wsl" : "linux", method, canSet, command: `sudo ${CLOCK_COMMANDS[method]}` };
}

const WINDOWS_TIME = "[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()";
/** WSL only: Windows' time minus this computer's (ms), from one Windows PowerShell read. undefined: not WSL, or no answer. */
export async function readWindowsOffset(deps: HostClockDeps): Promise<number | undefined> {
  const reach = windowsReach(deps.host);
  if (!reach.ok) return undefined;
  const r = await deps.run(reach.powershell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", WINDOWS_TIME], 8_000);
  // PowerShell's start-up comes before the read: the answer's arrival is the nearest moment to it.
  const arrived = deps.now(), text = r.stdout.trim();
  if (!r.ok || !/^[0-9]{12,15}$/.test(text)) return undefined;
  return Number(text) - arrived;
}

export interface ClockSyncResult { ok: boolean; method: ClockMethod; stepMs: number }
/** Runs the plan's command once and reports how far this computer's clock moved (its step against the steady clock). */
export async function syncClock(deps: HostClockDeps, plan: ClockPlan): Promise<ClockSyncResult> {
  const base = deps.now() - deps.steady();
  let ok: boolean;
  if (plan.method === "hwclock") ok = (await deps.run("hwclock", ["-s"], 10_000)).ok;   // CLOCK_COMMANDS
  else {
    ok = (await deps.run("systemctl", ["restart", "systemd-timesyncd"], 10_000)).ok;
    // A restarted timesyncd syncs at once; wait (bounded) for it to say so.
    for (let i = 0; ok && i < 10; i++) {
      if ((await readAutoSync(deps))?.synchronized) break;
      await deps.sleep(1_000);
    }
  }
  return { ok, method: plan.method, stepMs: Math.round(deps.now() - deps.steady() - base) };
}
