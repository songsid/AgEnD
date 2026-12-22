import { describe, expect, it } from "vitest";
import { hostHasTmux, hostStopVerdict, windowsCommandLineArgs } from "../src/native-windows-host.js";
import { isFleetStartCommandLine } from "../src/fleet-lock.js";

describe("native Windows host (S-426)", () => {
  it("has no tmux on Windows only", () => {
    expect(hostHasTmux("win32")).toBe(false);
    expect(hostHasTmux("linux")).toBe(true);
    expect(hostHasTmux("darwin")).toBe(true);
  });

  const local = { via: "header-token", gateway: false, peer: "loopback" } as const;
  it("stops only for the host's token, straight from this computer", () => {
    expect(hostStopVerdict(local, "win32")).toEqual({ ok: true });
    for (const change of [{ via: "session" }, { via: null }, { gateway: true }, { peer: "lan" }] as const)
      expect(hostStopVerdict({ ...local, ...change }, "win32")).toEqual({ ok: false, status: 403 });
  });
  it("adds no stop request where signals work", () => {
    expect(hostStopVerdict(local, "linux")).toBeNull();
    expect(hostStopVerdict(local, "darwin")).toBeNull();
  });

  it("asks PowerShell about a process id and nothing else", () => {
    expect(windowsCommandLineArgs(4321).at(-1)).toContain("'ProcessId=4321'");
    for (const bad of [0, -1, 1.5, Number.NaN, "1'; calc" as unknown as number]) expect(() => windowsCommandLineArgs(bad)).toThrow();
  });
  it("recognises a fleet by its Windows command line", () => {
    expect(isFleetStartCommandLine(String.raw`"C:\Program Files\nodejs\node.exe" D:\a\AgEnD\dist\cli.js fleet start`)).toBe(true);
    expect(isFleetStartCommandLine(String.raw`C:\Windows\System32\svchost.exe -k netsvcs`)).toBe(false);
  });
});
