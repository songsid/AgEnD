/** S-496: AgEnD's look at a Windows process loads no PowerShell module, and gives the values older records and install.ps1 hold. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const said = vi.hoisted(() => ({ stdout: "", scripts: [] as string[] }));
vi.mock("../src/child-process.js", () => ({
  spawn: vi.fn(),
  execFile: vi.fn((_file: string, args: string[], _options: unknown, done: (error: Error | null, result?: { stdout: string; stderr: string }) => void) => {
    said.scripts.push(Buffer.from(args[args.indexOf("-EncodedCommand") + 1]!, "base64").toString("utf16le"));
    done(null, { stdout: said.stdout, stderr: "" });
  }),
}));
import { paneSystemBootId, readPaneSystemBootId, readProcessCommandLine, windowsBootTicks } from "../src/runtime-pane-boot.js";
import { observeRuntimeProcess } from "../src/runtime-update-lock.js";

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
beforeEach(() => { said.stdout = ""; said.scripts = []; Object.defineProperty(process, "platform", { ...platform, value: "win32" }); });
afterEach(() => { Object.defineProperty(process, "platform", platform); });

describe("the boot time, from WMI's text to .NET's UTC ticks", () => {
  // 638_000_000_000_000_000 ticks are 2022-09-28 22:13:20 UTC.
  it.each([
    ["20220928221320.000000+000", "638000000000000000"],
    ["20220929061320.000000+480", "638000000000000000"],
    ["20220928171320.000000-300", "638000000000000000"],
    ["20220929034320.123456+330", "638000000001234560"],
    ["20240229235959.999999+000", "638448479999999990"],
  ])("%s is %s", (text, ticks) => expect(windowsBootTicks(text)).toBe(ticks));
  it("tells the two passes of an hour that a clock change repeats apart", () =>
    expect(BigInt(windowsBootTicks("20261101013000.000000-300")) - BigInt(windowsBootTicks("20261101013000.000000-240"))).toBe(36_000_000_000n));
  it.each(["", "638000000000000000", "20220928221320", "20220928221320.000000", "20220928221320.000000+48", "20221329221320.000000+000", "20230229000000.000000+000", "20220928221320.******+***", " 20220928221320.000000+000"])(
    "refuses %j", text => expect(() => windowsBootTicks(text)).toThrow("unconfirmed"));
});

describe("what AgEnD asks PowerShell", () => {
  it("the install lock's look: start time and boot value, exactly as given", async () => {
    said.stdout = "639021234567891234 20220929061320.000000+480";
    expect(await observeRuntimeProcess(process.pid)).toEqual({ state: "alive", proof: { pid: process.pid, birth: "639021234567891234", boot: paneSystemBootId("638000000000000000") } });
  });
  it.each(["", "639021234567891234", " 20220929061320.000000+480", "639021234567891234 638000000000000000", "x 20220929061320.000000+480"])("an answer it cannot read is unknown, never gone: %j", async stdout => {
    said.stdout = stdout;
    expect(await observeRuntimeProcess(process.pid)).toEqual({ state: "unknown" });
  });
  it("the pane's boot value is the same as the lock's", async () => {
    said.stdout = "20220929061320.000000+480";
    expect(await readPaneSystemBootId()).toBe(paneSystemBootId("638000000000000000"));
    said.stdout = "638000000000000000";
    expect(await readPaneSystemBootId()).toBeUndefined();
  });
  it("no question uses a cmdlet: each would make PowerShell look through its modules first", async () => {
    await observeRuntimeProcess(process.pid); await readPaneSystemBootId(); await readProcessCommandLine(process.pid);
    expect(said.scripts).toHaveLength(3);
    for (const script of said.scripts) expect(script).not.toMatch(/\b[A-Z][a-z]+-[A-Z]\w+/);
    expect(said.scripts[0]).toContain(`GetProcessById(${process.pid})`);
    expect(said.scripts[2]).toContain(`Win32_Process.Handle='${process.pid}'`);
  });
});
