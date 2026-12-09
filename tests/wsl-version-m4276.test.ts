/**
 * M-4276: WSL before 3.0.1 can leave a wslhost thread spinning (microsoft/WSL #41173). The version is read from
 * `wsl.exe --version` (UTF-16LE, in the Windows display language) at start and once a day, never by a page; below 3.0.1
 * Settings → host monitoring says how to update.
 */
import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WslVersionWatch, decodeWslOutput, parseWslVersion, wslNeedsUpdate } from "../src/wsl-version.js";

/** This host's real `wsl.exe --version` (zh-TW Windows, WSL 3.0.5): UTF-16LE without a BOM, full-width colons. */
const REAL_ZH_TW = Buffer.from("VwBTAEwAIABIcixnGv8gADMALgAwAC4ANQAuADAADQAKADhow19IcixnGv8gADYALgAxADgALgA1ADgALgAxAC0AMQANAAoAVwBTAEwAZwAgAEhyLGca/yAAMQAuADAALgA3ADkADQAKAE0AUwBSAEQAQwAgAEhyLGca/yAAMQAuADIALgA3ADMAOQAxAA0ACgBEAGkAcgBlAGMAdAAzAEQAIABIcixnGv8gADEALgA2ADEAMQAuADEALQA4ADEANQAyADgANQAxADEADQAKAEQAWABDAG8AcgBlACAASHIsZxr/IAAxADAALgAwAC4AMgA2ADEAMAAwAC4AMQAtADIANAAwADMAMwAxAC0AMQA0ADMANQAuAGcAZQAtAHIAZQBsAGUAYQBzAGUADQAKAFcAaQBuAGQAbwB3AHMAIABIcixnGv8gADEAMAAuADAALgAyADYAMQAwADAALgA5ADkAMQAxAA0ACgA=", "base64");
const utf16 = (text: string, bom = false) => Buffer.concat([bom ? Buffer.from([0xff, 0xfe]) : Buffer.alloc(0), Buffer.from(text, "utf16le")]);
const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

it("reads the real localized output: the first dotted version is WSL's, not the kernel's or Windows'", () => {
  const text = decodeWslOutput(REAL_ZH_TW);
  expect(text).toContain("WSL 版本"); expect(text).toContain("核心版本");
  expect(parseWslVersion(text)).toBe("3.0.5.0");
});

it.each([
  ["English, with a BOM", utf16("WSL version: 2.6.1.0\r\nKernel version: 6.6.87.2-1\r\nWSLg version: 1.0.66\r\nWindows version: 10.0.26100.4652\r\n", true), "2.6.1.0"],
  ["zh-TW, no BOM", utf16("WSL 版本： 2.6.3.0\r\n核心版本： 6.6.87.2-1\r\nWindows 版本： 10.0.26100.4652\r\n"), "2.6.3.0"],
  ["German", utf16("WSL-Version: 2.5.10.0\r\nKernelversion: 6.6.87.2-1\r\n"), "2.5.10.0"],
  ["Japanese", utf16("WSL バージョン: 3.0.1.0\r\nカーネル バージョン: 6.6.87.2-1\r\n"), "3.0.1.0"],
  ["UTF-8 (WSL_UTF8=1)", Buffer.from("WSL version: 2.6.1.0\nKernel version: 6.6.87.2-1\n", "utf8"), "2.6.1.0"],
])("parses %s", (_name, bytes, version) => {
  expect(parseWslVersion(decodeWslOutput(bytes))).toBe(version);
});

it("an answer without a WSL version (an old inbox wsl.exe's usage text, nothing) gives no version", () => {
  for (const text of ["", "Usage: wsl.exe [Argument] [Options...] [CommandLine]", "Windows 10.0", "version 2.6"]) expect(parseWslVersion(text), text).toBeNull();
  expect(parseWslVersion(decodeWslOutput(utf16("Invalid command line option: --version\r\n")))).toBeNull();
});

it.each([["2.6.1.0", true], ["2.6.3", true], ["3.0.0.0", true], ["1.2.5.0", true], ["3.0.1", false], ["3.0.1.0", false], ["3.0.5.0", false], ["3.1.0.0", false], ["10.0.0", false]])("%s needs the update: %s", (version, older) => {
  expect(wslNeedsUpdate(version)).toBe(older);
});

it("reads once at start and once a day; reading the notice never runs wsl.exe", async () => {
  let output = utf16("WSL version: 2.6.1.0\r\n", true);
  const run = vi.fn(async () => output), timers: Array<{ fn: () => void; ms: number; unref: ReturnType<typeof vi.fn> }> = [];
  const watch = new WslVersionWatch({ run, setTimer: (fn, ms) => { const t = { fn, ms, unref: vi.fn() }; timers.push(t); return t; }, clearTimer: vi.fn() });
  expect(watch.update()).toBeNull();
  watch.start(); watch.start(); await flush();
  expect(run).toHaveBeenCalledTimes(1); expect(timers).toHaveLength(1);
  expect(timers[0]!.ms).toBe(24 * 60 * 60 * 1000); expect(timers[0]!.unref).toHaveBeenCalled();
  for (let i = 0; i < 100; i++) expect(watch.update()).toEqual({ version: "2.6.1.0" });
  expect(run).toHaveBeenCalledTimes(1);
  output = utf16("WSL version: 3.0.5.0\r\n", true);
  timers[0]!.fn(); await flush();
  expect(run).toHaveBeenCalledTimes(2); expect(watch.update()).toBeNull();
});

it("a daily read that fails keeps the last answer", async () => {
  let fail = false; let tick!: () => void;
  const watch = new WslVersionWatch({ run: async () => { if (fail) throw new Error("interop off"); return utf16("WSL version: 2.6.1.0\r\n"); }, setTimer: fn => { tick = fn; return {}; } });
  watch.start(); await flush(); expect(watch.update()).toEqual({ version: "2.6.1.0" });
  fail = true; tick(); await flush(); expect(watch.update()).toEqual({ version: "2.6.1.0" });
});

it("a read that fails, or a WSL on 3.0.1 or later, shows no notice", async () => {
  const failing = new WslVersionWatch({ run: async () => { throw new Error("interop off"); }, setTimer: () => ({}) });
  failing.start(); await flush(); expect(failing.update()).toBeNull();
  const current = new WslVersionWatch({ run: async () => REAL_ZH_TW, setTimer: () => ({}) });
  current.start(); await flush(); expect(current.update()).toBeNull();
});

it("stop clears the daily timer; a read already running is not started twice", async () => {
  let release!: (b: Buffer) => void;
  const run = vi.fn(() => new Promise<Buffer>(r => { release = r; })), clearTimer = vi.fn(), timer = { unref: vi.fn() };
  let tick!: () => void;
  const watch = new WslVersionWatch({ run, setTimer: fn => { tick = fn; return timer; }, clearTimer });
  watch.start(); tick(); expect(run).toHaveBeenCalledTimes(1);
  release(utf16("WSL version: 2.6.1.0\r\n")); await flush(); expect(watch.update()).toEqual({ version: "2.6.1.0" });
  watch.stop(); expect(clearTimer).toHaveBeenCalledWith(timer);
});

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
it("FleetManager: the host-health answer carries the remembered version only when it is before 3.0.1", async () => {
  const { FleetManager } = await import("../src/fleet-manager.js");
  const dir = mkdtempSync(join(tmpdir(), "agend-wsl-m4276-")); dirs.push(dir);
  const fm = new FleetManager(dir) as any;
  expect(fm.hostHealthSnapshot().wslUpdate).toBeUndefined();   // not WSL: no watch
  const run = vi.fn(async () => utf16("WSL version: 2.6.1.0\r\n", true));
  fm.wslVersionWatch = new WslVersionWatch({ run, setTimer: () => ({}) }); fm.wslVersionWatch.start(); await flush();
  expect(fm.hostHealthSnapshot().wslUpdate).toEqual({ version: "2.6.1.0" });
  expect(fm.hostHealthSnapshot()).toMatchObject({ version: 1, enabled: false });
  expect(run).toHaveBeenCalledTimes(1);
  fm.wslVersionWatch = new WslVersionWatch({ run: async () => REAL_ZH_TW, setTimer: () => ({}) }); fm.wslVersionWatch.start(); await flush();
  expect(fm.hostHealthSnapshot().wslUpdate).toBeUndefined();
});

it("review: the number comes whole from the line that names WSL itself (never WSLg's, kernel's or Windows')", () => {
  expect(parseWslVersion("Version de WSL : 2.0.14.0\r\nVersion du noyau : 5.15.133.1-1\r\n")).toBe("2.0.14.0");
  expect(parseWslVersion("Versión de WSL: 2.6.1.0\r\n")).toBe("2.6.1.0");
  expect(parseWslVersion("Kernel version: 6.6.87.2-1\r\nWSL version: 3.0.1.0\r\n")).toBe("3.0.1.0");
  for (const text of [
    "WSLg version: 1.0.79\r\nMSRDC version: 1.2.7391\r\nWindows version: 10.0.26100.4652\r\n",   // components only
    "WSL version: 2.6.123456.0\r\n",   // an overlong part is not cut down to a match
    "WSL version: 2.6.1.0.5\r\n",      // five parts
    "WSL version: v2.6\r\nKernel version: 6.6.87.2-1\r\n",   // the WSL line has none: another line's number is never borrowed
  ]) expect(parseWslVersion(text), text).toBeNull();
});

it("review: output without a WSL version (exit 0) keeps the last version read", async () => {
  let out = utf16("WSL version: 2.6.1.0\r\n"); let tick!: () => void; const warn = vi.fn();
  const watch = new WslVersionWatch({ run: async () => out, setTimer: fn => { tick = fn; return {}; }, warn });
  watch.start(); await flush(); expect(watch.update()).toEqual({ version: "2.6.1.0" });
  out = utf16("WSLg version: 1.0.79\r\n"); tick(); await flush();
  expect(watch.update()).toEqual({ version: "2.6.1.0" }); expect(warn).toHaveBeenCalledOnce();
});

it("review: stop retires a read in flight; a start while it is pending reads again at once", async () => {
  const pending: Array<(b: Buffer) => void> = [];
  const run = vi.fn(() => new Promise<Buffer>(r => { pending.push(r); }));
  const watch = new WslVersionWatch({ run, setTimer: () => ({}), clearTimer: () => {} });
  watch.start(); expect(run).toHaveBeenCalledTimes(1);
  watch.stop();
  pending[0]!(utf16("WSL version: 2.6.1.0\r\n")); await flush();
  expect(watch.update()).toBeNull();   // answered after stop: published nowhere
  watch.start(); watch.stop(); watch.start();
  expect(run).toHaveBeenCalledTimes(3);   // each new run reads at once, whatever is still in flight
  pending[1]!(utf16("WSL version: 2.5.0.0\r\n")); await flush(); expect(watch.update()).toBeNull();   // an earlier run's answer
  pending[2]!(utf16("WSL version: 2.6.3.0\r\n")); await flush(); expect(watch.update()).toEqual({ version: "2.6.3.0" });
});

it("review: an earlier run's read ending does not let the current run start a second read beside its own", async () => {
  const pending: Array<(b: Buffer) => void> = [], ticks: Array<() => void> = [];
  const run = vi.fn(() => new Promise<Buffer>(r => { pending.push(r); }));
  const watch = new WslVersionWatch({ run, setTimer: fn => { ticks.push(fn); return {}; }, clearTimer: () => {} });
  watch.start(); watch.stop(); watch.start();
  expect(run).toHaveBeenCalledTimes(2);
  pending[0]!(utf16("WSL version: 2.5.0.0\r\n")); await flush();   // the stopped run's read ends
  ticks[1]!(); expect(run).toHaveBeenCalledTimes(2);   // the current run's own read is still in flight
  pending[1]!(utf16("WSL version: 2.6.3.0\r\n")); await flush(); expect(watch.update()).toEqual({ version: "2.6.3.0" });
});
