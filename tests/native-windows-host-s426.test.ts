import { existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { clearHostStop, fleetOwner, HOST_STOP_FILES, hostHasTmux, hostStopFile, requestHostStop, watchHostStop, windowsCommandLineArgs } from "../src/native-windows-host.js";
import { isFleetStartCommandLine, readProcessCommandLine } from "../src/fleet-lock.js";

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
      expect(stops).toBe(1); expect(existsSync(join(dir, hostStopFile(owner.nonce)))).toBe(false);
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
      writeFileSync(join(dir, hostStopFile(owner.nonce)), "{"); vi.advanceTimersByTime(2000); expect(stops).toBe(0);
      requestHostStop(dir, owner); vi.advanceTimersByTime(500); expect(stops).toBe(1);
    } finally { vi.useRealTimers(); }
  });

  it("a late request for an earlier fleet, and its clean-up, leave a newer fleet's request alone", () => {
    vi.useFakeTimers();
    try {
      const dir = home(), earlier = { pid: 99, nonce: "b".repeat(32) }; let stops = 0;
      watchHostStop(dir, owner.nonce, () => { stops++; });
      requestHostStop(dir, owner);
      requestHostStop(dir, earlier); clearHostStop(dir, earlier);
      expect(readdirSync(dir)).toEqual([hostStopFile(owner.nonce)]);
      vi.advanceTimersByTime(5000); expect(stops).toBe(1); expect(readdirSync(dir)).toEqual([]);
      requestHostStop(dir, owner); clearHostStop(dir, owner); expect(readdirSync(dir)).toEqual([]);   // never read: cleaned up
      clearHostStop(dir, owner);
    } finally { vi.useRealTimers(); }
  });

  it("a starting fleet removes requests left for earlier fleets, and nothing else", () => {
    vi.useFakeTimers();
    try {
      const dir = home(), earlier = { pid: 99, nonce: "b".repeat(32) }; let stops = 0;
      requestHostStop(dir, earlier); writeFileSync(join(dir, `${hostStopFile(earlier.nonce)}.12.0a1b2c3d.tmp`), "");
      const kept = [`${hostStopFile(earlier.nonce)}.bak`, "fleet.yaml", hostStopFile(owner.nonce)];
      writeFileSync(join(dir, kept[0]!), ""); writeFileSync(join(dir, kept[1]!), ""); requestHostStop(dir, owner);
      watchHostStop(dir, owner.nonce, () => { stops++; });
      expect(readdirSync(dir).sort()).toEqual([...kept].sort());
      vi.advanceTimersByTime(500); expect(stops).toBe(1);   // its own early request was kept and heard
    } finally { vi.useRealTimers(); }
  });

  it("names the file after the nonce without showing it", () => {
    expect(hostStopFile(owner.nonce)).toMatch(HOST_STOP_FILES);
    expect(hostStopFile(owner.nonce)).not.toContain(owner.nonce);
    expect(hostStopFile(owner.nonce)).not.toBe(hostStopFile("b".repeat(32)));
    expect(hostStopFile("../../x")).toMatch(HOST_STOP_FILES);
  });

  it("asks PowerShell about a process id and nothing else", () => {
    expect(Buffer.from(windowsCommandLineArgs(4321).at(-1)!, "base64").toString("utf16le")).toContain(`[wmi]"Win32_Process.Handle='4321'"`);
    for (const bad of [0, -1, 1.5, Number.NaN, "1'; calc" as unknown as number]) expect(() => windowsCommandLineArgs(bad)).toThrow();
  });
  it.runIf(process.platform === "win32")("reads this process's own command line on a real Windows", () => {
    expect(readProcessCommandLine(process.pid)).toMatch(/node/i);
  }, 20_000);
  it("recognises a fleet by its Windows command line", () => {
    expect(isFleetStartCommandLine(String.raw`"C:\Program Files\nodejs\node.exe" D:\a\AgEnD\dist\cli.js fleet start`)).toBe(true);
    expect(isFleetStartCommandLine(String.raw`C:\Windows\System32\svchost.exe -k netsvcs`)).toBe(false);
  });
});
