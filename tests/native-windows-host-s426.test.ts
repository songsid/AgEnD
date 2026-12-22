import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { clearHostStop, fleetOwner, HOST_STOP_FILE, hostHasTmux, requestHostStop, watchHostStop, windowsCommandLineArgs } from "../src/native-windows-host.js";
import { isFleetStartCommandLine } from "../src/fleet-lock.js";

describe("native Windows host (S-426)", () => {
  it("has no tmux on Windows only", () => {
    expect(hostHasTmux("win32")).toBe(false);
    expect(hostHasTmux("linux")).toBe(true);
    expect(hostHasTmux("darwin")).toBe(true);
  });

  const owner = { pid: 4321, nonce: "a".repeat(32) };
  const home = () => mkdtempSync(join(tmpdir(), "s426-"));
  const lock = (dir: string, record: object) => writeFileSync(join(dir, "fleet.lock"), JSON.stringify(record) + "\n");

  it("finds the fleet that holds the lock, and no one else", () => {
    const dir = home();
    expect(fleetOwner(dir)).toBeNull();
    lock(dir, { ...owner, role: "fleet", createdAt: "x" }); expect(fleetOwner(dir)).toEqual(owner);
    lock(dir, owner); expect(fleetOwner(dir)).toEqual(owner);
    for (const other of [{ ...owner, role: "update" }, { ...owner, role: "setup-host" }, { ...owner, pid: 1 }, { ...owner, nonce: "" }]) {
      lock(dir, other); expect(fleetOwner(dir)).toBeNull();
    }
    writeFileSync(join(dir, "fleet.lock"), "{"); expect(fleetOwner(dir)).toBeNull();
  });

  it("stops the fleet the request names, once, and removes the request", () => {
    vi.useFakeTimers();
    try {
      const dir = home(); let stops = 0;
      watchHostStop(dir, owner.nonce, () => { stops++; });
      vi.advanceTimersByTime(2000); expect(stops).toBe(0);
      requestHostStop(dir, owner); vi.advanceTimersByTime(500);
      expect(stops).toBe(1); expect(existsSync(join(dir, HOST_STOP_FILE))).toBe(false);
      requestHostStop(dir, owner); vi.advanceTimersByTime(5000); expect(stops).toBe(1);
    } finally { vi.useRealTimers(); }
  });

  it("ignores a request for an earlier fleet and a damaged one, and still hears the right one", () => {
    vi.useFakeTimers();
    try {
      const dir = home(); let stops = 0;
      requestHostStop(dir, { pid: 99, nonce: "b".repeat(32) });
      watchHostStop(dir, owner.nonce, () => { stops++; });
      vi.advanceTimersByTime(2000); expect(stops).toBe(0);
      writeFileSync(join(dir, HOST_STOP_FILE), "{"); vi.advanceTimersByTime(2000); expect(stops).toBe(0);
      requestHostStop(dir, owner); vi.advanceTimersByTime(500); expect(stops).toBe(1);
    } finally { vi.useRealTimers(); }
  });

  it("removes a request the ended fleet never read, but not one for a later fleet", () => {
    const dir = home(), later = { pid: 99, nonce: "b".repeat(32) };
    clearHostStop(dir, owner);
    requestHostStop(dir, owner); clearHostStop(dir, owner); expect(existsSync(join(dir, HOST_STOP_FILE))).toBe(false);
    requestHostStop(dir, later); clearHostStop(dir, owner); expect(existsSync(join(dir, HOST_STOP_FILE))).toBe(true);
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
