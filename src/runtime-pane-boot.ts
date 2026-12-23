/** Read-only OS incarnation proof. A failed query is unknown, never evidence that a process exited. */
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { join } from "node:path";
import { execFile } from "./child-process.js";
import { nativeCliEnvironment } from "./windows-cli-worker.js";
export function paneSystemBootId(ticks: string): string {
  if (ticks.trim() !== ticks || !/^\d{17,20}$/.test(ticks)) throw Error("Windows boot identity is unconfirmed");
  return createHash("sha256").update("agend-windows-boot-v1:" + ticks).digest("hex");
}
/**
 * PowerShell for the boot time, as WMI writes it (`20261223143000.500000+480`). Everything this file and the install lock
 * ask Windows uses .NET and `[wmi]` only, no cmdlet: a cmdlet makes PowerShell look through its modules first, which took
 * 22 to 37 s on a hosted Windows runner in the environment `nativeCliEnvironment` leaves (S-496); `[wmi]` took 0.2 s.
 */
export const WINDOWS_BOOT_TIME = "([wmi]'Win32_OperatingSystem=@').LastBootUpTime";
/**
 * That time as .NET ticks in UTC: the number `(Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().Ticks`
 * gives, which install.ps1, local-pane-control.ps1 and records written before S-496 use. Reckoned here from the offset
 * in the text, so an hour that a clock change repeats cannot be taken for the other one.
 */
export function windowsBootTicks(wmiTime: string): string {
  const parts = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)\.(\d{6})([+-]\d{3})$/.exec(wmiTime);
  if (!parts) throw Error("Windows boot time is unconfirmed");
  const [year, month, day, hour, minute, second, micros, offset] = parts.slice(1).map(Number) as [number, number, number, number, number, number, number, number];
  const at = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  // Date.UTC rolls an impossible date over to a possible one; such a text is not a time.
  if (at.toISOString().replace(/\D/g, "").slice(0, 14) !== wmiTime.slice(0, 14)) throw Error("Windows boot time is unconfirmed");
  return String((BigInt(at.getTime()) - BigInt(offset) * 60_000n) * 10_000n + BigInt(micros) * 10n + 621_355_968_000_000_000n);
}
export async function readPaneSystemBootId(): Promise<string | undefined> {
  if (process.platform !== "win32") return undefined;
  try {
    const script = "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; [Console]::Write(" + WINDOWS_BOOT_TIME + ")";
    const result = await promisify(execFile)(join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
      ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
      { timeout: 30_000, maxBuffer: 4096, windowsHide: true, env: nativeCliEnvironment() });
    return paneSystemBootId(windowsBootTicks(result.stdout.trim()));
  } catch { return undefined; }
}
/** Command line of a process, read-only; unknown (undefined) when it cannot be read, which is never evidence either way. */
export async function readProcessCommandLine(pid: number): Promise<string | undefined> {
  if (process.platform !== "win32" || !Number.isSafeInteger(pid) || pid <= 0) return undefined;
  try {
    const script = `$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; [Console]::Write(([wmi]"Win32_Process.Handle='${pid}'").CommandLine)`;
    const result = await promisify(execFile)(join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
      ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
      { timeout: 30_000, maxBuffer: 65_536, windowsHide: true, env: nativeCliEnvironment() });
    return result.stdout.trim() || undefined;
  } catch { return undefined; }
}
/**
 * The profile lock's PID when a readable command line shows it is no Runtime (Windows reuses PIDs after a restart), else undefined.
 * A Runtime that is really running, or one whose command line cannot be read, is never reported, so it keeps its lock.
 */
export async function reusedRuntimeLockPid(holder: number | undefined, readCommandLine: (pid: number) => Promise<string | undefined> = readProcessCommandLine): Promise<number | undefined> {
  if (holder === undefined || holder === process.pid) return undefined;
  const line = await readCommandLine(holder);
  return line !== undefined && !/runtime-cli/i.test(line) ? holder : undefined;
}
