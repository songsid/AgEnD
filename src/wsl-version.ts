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

/** `wsl.exe` writes UTF-16LE: an ASCII character's high byte is zero, and UTF-8 text has no zero byte. Without one it is UTF-8 (WSL_UTF8=1). */
export function decodeWslOutput(bytes: Buffer): string {
  return bytes.includes(0) ? bytes.toString("utf16le") : bytes.toString("utf8");
}

/**
 * The WSL version from `wsl.exe --version`. Each line is a label in the Windows display language and a number, and the label
 * may come either side of the name ("WSL version: 2.6.1.0", "WSL 版本： 2.6.1.0", "Version de WSL : 2.0.14.0"), so the line is
 * the first that names WSL as a word of its own (never "WSLg"), and its number counts only whole: three or four parts of up
 * to five digits, with no other digit or dot touching it. Anything else is no answer.
 */
export function parseWslVersion(text: string): string | null {
  const line = text.split(/\r?\n/).find(l => /(?<![A-Za-z0-9])WSL(?![A-Za-z0-9])/.test(l));
  const found = line ? /(?<![\d.])\d+(?:\.\d+){2,3}(?![\d.])/.exec(line)?.[0] : undefined;
  return found && found.split(".").every(part => part.length <= 5) ? found : null;
}

/** True when `version` is before 3.0.1 (a fourth part does not matter: 3.0.1.0 is 3.0.1). */
export function wslNeedsUpdate(version: string): boolean {
  const have = version.split(".").map(Number), want = WSL_FIXED_VERSION.split(".").map(Number);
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

/** Reads at start, then every 24 h; `update()` is what the page shows (the last WSL version read, or nothing). */
export class WslVersionWatch {
  private version: string | null = null;
  private timer: unknown = null;
  /** Bumped by start and stop: a read answers only for the run that started it. */
  private generation = 0;
  /** The run whose read is in flight (one at a time per run; a new run reads at once). */
  private reading: number | null = null;
  private started = false;
  constructor(private readonly deps: WslVersionDeps = { run: defaultRun }) {}
  start(): void {
    if (this.started) return;
    this.started = true;
    const run = ++this.generation;
    void this.read(run);
    const set = this.deps.setTimer ?? ((fn, ms) => setInterval(fn, ms));
    const timer = set(() => { void this.read(run); }, DAY_MS);
    if (typeof timer === "object" && timer?.unref) timer.unref();
    this.timer = timer;
  }
  stop(): void {
    if (this.timer !== null) (this.deps.clearTimer ?? (t => clearInterval(t as ReturnType<typeof setInterval>)))(this.timer);
    this.timer = null; this.started = false; this.generation++;   // a read still in flight answers for nobody
  }
  private async read(run: number): Promise<void> {
    if (this.reading === run) return;
    this.reading = run;
    try {
      const version = parseWslVersion(decodeWslOutput(await this.deps.run()));
      // Only a WSL version replaces the last one: an older WSL without --version, interop off, or output without that line tells nothing new.
      if (run === this.generation && version) this.version = version;
      else if (!version) this.deps.warn?.("WSL version could not be read");
    } catch { this.deps.warn?.("WSL version could not be read"); }
    finally { if (this.reading === run) this.reading = null; }
  }
  /** The notice's facts: the version, only when it is before 3.0.1. */
  update(): { version: string } | null {
    return this.version && wslNeedsUpdate(this.version) ? { version: this.version } : null;
  }
}
