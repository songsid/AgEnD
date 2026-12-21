import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startLinuxTerminal } from "../src/linux-runtime-terminal.js";
import { LinuxTurns } from "../src/linux-runtime-turns.js";
import type { LinuxSelection } from "../src/linux-runtime-readiness.js";
import { installedWorker } from "../src/linux-runtime-binding.js";

const cleanup: Array<() => void> = [];
afterEach(() => { for (const fn of cleanup.splice(0)) fn(); });

function fixture() {
  const home = mkdtempSync(join(tmpdir(), "terminal-"));
  const machineId = randomUUID(), agentId = randomUUID(), sessionId = randomUUID();
  const turns = new LinuxTurns(home, machineId);
  cleanup.push(() => { turns.close(); rmSync(home, { recursive: true, force: true }); });
  turns.connect(machineId, 1);
  turns.reconcile(1, []);
  const executable = join(home, "fixture"), profile = join(home, "profile");
  mkdirSync(profile, { mode: 0o700 });
  writeFileSync(executable, "#!" + process.execPath + '\nconsole.log("Logged in")\n', { mode: 0o700 });
  const policy = { machineId, home, roots: [], accounts: [{ backend: "codex" as const, name: "work", executable, profile }] };
  const selection: LinuxSelection = { agentId, backend: "codex", name: "work", workspace: { kind: "private" } };
  const grant = { machineId, agentId, sessionId, generation: 1,
    capabilities: ["linux","exec","linux-turns","linux-terminal"], current: vi.fn(() => true) };
  let exit!: () => void, lost!: () => void;
  const exited = new Promise<void>((resolve, reject) => { exit = resolve; lost = () => reject(Error()); });
  const pty = { write: vi.fn((_value: string): "written" | "unknown" => "written"), stop: vi.fn(), exited };
  const host = { spawn: vi.fn(() => pty), uncertain: vi.fn() };
  const open = () => startLinuxTerminal(turns, host, policy, selection, sessionId, grant);
  return { open, grant, pty, host, turns, home, exit, lost, agentId, sessionId, machineId, selection };
}

describe.runIf(process.platform === "linux")("paired Linux terminal ownership (#5285)", () => {
  it("stays dormant and refuses older peers and revoked preflight", async () => {
    expect(installedWorker).toBeUndefined();
    const r = fixture();
    r.grant.capabilities.pop();
    expect(r.open).toThrow();
    r.grant.capabilities.push("linux-terminal");
    const s = r.open();
    r.grant.current.mockReturnValue(false);
    expect(await s.ready).toBe(false);
    expect((await s.finished).state).toBe("cancelled");
    expect(r.host.spawn).not.toHaveBeenCalled();
  });

  it("never substitutes a missing account", async () => {
    const r = fixture();
    r.selection.name = "missing";
    expect((await r.open().finished).state).toBe("failed");
    expect(r.host.spawn).not.toHaveBeenCalled();
  });

  it("fences competing writers, switches, turns and new launches until confirmed exit", async () => {
    const r = fixture(), s = r.open();
    expect(await s.ready).toBe(true);
    expect(r.host.spawn).toHaveBeenCalledWith(expect.objectContaining({ permission: "read-only" }), "codex", expect.any(Function));
    for (const key of ["machineId","sessionId","agentId"])
      expect(() => s.claim({ ...r.grant, [key]: randomUUID() })).toThrow();
    const writer = s.claim(r.grant);
    expect(() => s.claim(r.grant)).toThrow();
    const input = randomUUID();
    expect(writer.write(input, "hello")).toBe("written");
    expect(() => writer.write(input, "again")).toThrow();
    expect(() => writer.write(randomUUID(), "界".repeat(32768))).toThrow();
    expect(r.pty.write).toHaveBeenCalledTimes(1);
    expect(() => r.turns.start(1, { agentId:r.agentId, requestId:randomUUID() }, async () => "completed")).toThrow();
    r.grant.current.mockReturnValue(false);
    expect(() => writer.write(randomUUID(), "revoked")).toThrow();
    r.grant.current.mockReturnValue(true);
    writer.stop();
    expect(r.pty.stop).toHaveBeenCalledTimes(1);
    expect(r.turns.busy(r.agentId)).toBe(true);
    expect(() => writer.write(randomUUID(), "stopping")).toThrow();
    r.exit();
    expect((await s.finished).state).toBe("cancelled");
    expect(r.turns.busy(r.agentId)).toBe(false);
  });

  it("keeps the durable unknown result if notification fails", async () => {
    const r = fixture(), s = r.open(), input = randomUUID();
    expect(await s.ready).toBe(true);
    const writer = s.claim(r.grant);
    r.pty.write.mockReturnValueOnce("unknown");
    r.host.uncertain.mockImplementation(() => { throw Error(); });
    expect(writer.write(input, "message")).toBe("unknown");
    expect(() => writer.write(input, "message")).toThrow();
    expect(r.pty.write).toHaveBeenCalledTimes(1);
    r.exit();
    await s.finished;
  });

  it("reports unknown input and never resends it on reconnect or journal reopen", async () => {
    const r = fixture(), s = r.open(), input = randomUUID();
    expect(await s.ready).toBe(true);
    const w = s.claim(r.grant);
    r.pty.write.mockImplementationOnce(() => { throw Error("unknown"); });
    expect(w.write(input, "private message")).toBe("unknown");
    expect(r.host.uncertain).toHaveBeenCalledExactlyOnceWith(r.sessionId,input);
    r.turns.disconnect(1);
    expect(r.pty.stop).not.toHaveBeenCalled();
    expect(() => w.write(randomUUID(), "offline")).toThrow();
    r.turns.connect(r.machineId, 2);
    const grant = { ...r.grant, generation:2 };
    expect(() => s.claim(grant)).toThrow();
    expect(r.turns.reconcile(2, [])[0].state).toBe("running");
    const next = s.claim(grant);
    expect(next.unknown).toEqual([input]);
    expect(() => w.write(randomUUID(), "late")).toThrow();
    expect(() => next.write(input, "private message")).toThrow();
    expect(r.pty.write).toHaveBeenCalledTimes(1);
    r.lost();
    expect((await s.finished).state).toBe("unknown");
    const reopened = new LinuxTurns(r.home,r.machineId);
    try {
      reopened.connect(r.machineId,3);
      reopened.reconcile(3,[]);
      expect(reopened.busy(r.agentId)).toBe(true);
      expect(reopened.terminalUnknown(3,{ requestId:r.sessionId,agentId:r.agentId })).toEqual([input]);
      expect(readFileSync(join(r.home,"turns-"+r.machineId+".sqlite")).includes("private message")).toBe(false);
      expect(r.pty.write).toHaveBeenCalledTimes(1);
    } finally { reopened.close(); }
  });
});
