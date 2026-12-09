/**
 * M-4276: which WSL this host runs, for one update notice. WSL before 3.0.1 can leave a wslhost thread spinning when a
 * Windows program it started closes at the wrong moment (microsoft/WSL #41173); it builds up until WSL restarts, and AgEnD
 * starts Windows programs often. Running `wsl.exe` is itself such a program, so the version is read once when the fleet
 * starts and then once a day — never by a page or a poll, which only see the remembered answer.
 */
import { existsSync } from "node:fs";
import { promisify } from "node:util";
import { execFile } from "./child-process.js";

/** The first WSL release with the fix. */
export const WSL_FIXED_VERSION = "3.0.1";
const DAY_MS = 24 * 60 * 60 * 1000;

/** `wsl.exe` writes UTF-16LE (a BOM, or the zero high byte of an ASCII character; UTF-8 text has no zero byte); anything else is read as UTF-8 (WSL_UTF8=1). */
export function decodeWslOutput(bytes: Buffer): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString("utf16le");
  return bytes.includes(0) ? bytes.toString("utf16le") : bytes.toString("utf8");
}

/**
 * The WSL version from `wsl.exe --version`: its first line names it (in the Windows display language: "WSL version: 2.6.1.0",
 * "WSL 版本: 2.6.1.0"), before the kernel's and the others, so the first dotted number of three or four parts is the one.
 */
export function parseWslVersion(text: string): string | null {
  return /(?<![\d.])(\d{1,5}\.\d{1,5}\.\d{1,5}(?:\.\d{1,5})?)(?![\d.])/.exec(text)?.[1] ?? null;
}

/** True when `version` is before 3.0.1 (a fourth part does not matter: 3.0.1.0 is 3.0.1). */
export function wslNeedsUpdate(version: string): boolean {
  const have = version.split(".").slice(0, 3).map(Number), want = WSL_FIXED_VERSION.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((have[i] ?? 0) !== want[i]) return (have[i] ?? 0) < want[i]!;
  return false;
}

export interface WslVersionDeps {
  /** `wsl.exe --version`'s stdout. */
  run(): Promise<Buffer>;
  setTimer?(fn: () => void, ms: number): { unref?(): void } | number;
  clearTimer?(timer: unknown): void;
  warn?(message: string): void;
}

/** Windows' own copy first: a daemon's PATH often lacks the Windows folders (appendWindowsPath=false, systemd). */
const SYSTEM_WSL = "/mnt/c/Windows/System32/wsl.exe";
const defaultRun = async (): Promise<Buffer> =>
  (await promisify(execFile)(existsSync(SYSTEM_WSL) ? SYSTEM_WSL : "wsl.exe", ["--version"], { encoding: "buffer", timeout: 10_000, windowsHide: true, maxBuffer: 64 * 1024 })).stdout as Buffer;

/** Reads at start, then every 24 h; `update()` is what the page shows (the last answer, or nothing). */
export class WslVersionWatch {
  private version: string | null = null;
  private timer: unknown = null;
  private reading = false;
  private started = false;
  constructor(private readonly deps: WslVersionDeps = { run: defaultRun }) {}
  start(): void {
    if (this.started) return;
    this.started = true;
    void this.read();
    const set = this.deps.setTimer ?? ((fn, ms) => setInterval(fn, ms));
    const timer = set(() => { void this.read(); }, DAY_MS);
    if (typeof timer === "object" && timer?.unref) timer.unref();
    this.timer = timer;
  }
  stop(): void {
    if (this.timer !== null) (this.deps.clearTimer ?? (t => clearInterval(t as ReturnType<typeof setInterval>)))(this.timer);
    this.timer = null; this.started = false;
  }
  private async read(): Promise<void> {
    if (this.reading) return;
    this.reading = true;
    try { this.version = parseWslVersion(decodeWslOutput(await this.deps.run())); }
    catch { this.version = null; this.deps.warn?.("WSL version could not be read"); }   // an older WSL without --version, or interop off: no notice
    finally { this.reading = false; }
  }
  /** The notice's facts: the version, only when it is before 3.0.1. */
  update(): { version: string } | null {
    return this.version && wslNeedsUpdate(this.version) ? { version: this.version } : null;
  }
}
