/**
 * #3731 design review, must-fix 5: the agent process's lifetime across a daemon crash. The child runs in its own process group (its tool
 * subprocesses with it), its pid and start time are kept in the instance directory, and the next start — before it opens or resumes the
 * session — stops a leftover that is verifiably this instance's previous child, and refuses to start when something alive cannot be verified.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AcpAdapter } from "../src/adapters/acp/acp-adapter.js";
import { AcpLeftoverError, CHILD_RECORD_FILE, clearChildRecord, hostProcesses, readChildRecord, retireLeftover, type ProcessPorts } from "../src/adapters/acp/child-record.js";
import { AGY_PROFILE } from "../src/adapters/acp/profiles.js";

const FAKE = join(import.meta.dirname, "fixtures", "acp", "fake-acp-agent.mjs");
const logger = { info() {}, warn() {}, error() {}, debug() {} };
const dirs: string[] = [];
const cleanup: Array<() => void> = [];
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), "acpl-")); dirs.push(d); return d; };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const until = async (cond: () => boolean, ms = 6000, what = "condition") => { const end = Date.now() + ms; while (!cond()) { if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await sleep(20); } };
/** Waits for an outcome, then the test asserts it: a missing outcome fails on its assertion, never on a wait that runs out. */
const settle = async (cond: () => boolean, ms = 6000) => { const end = Date.now() + ms; while (!cond() && Date.now() < end) await new Promise(r => setTimeout(r, 25)); };
const alive = (pid: number) => hostProcesses.alive(pid);
afterEach(async () => {
  for (const c of cleanup.splice(0)) { try { c(); } catch { /* gone */ } }
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Fake process ports: a table of pids with start times and group members, and the signals sent. */
function ports(table: Record<number, { ticks: string | null; group?: number[] }>, boot = "boot-1"): ProcessPorts & { signals: string[] } {
  const signals: string[] = [];
  const live = new Set(Object.keys(table).map(Number));
  const members = new Map(Object.entries(table).map(([pid, v]) => [Number(pid), new Set(v.group ?? [])]));
  return {
    signals,
    startTicks: pid => (live.has(pid) ? table[pid]!.ticks : null),
    bootId: () => boot,
    alive: pid => live.has(pid),
    groupAlive: pgid => live.has(pgid) || (members.get(pgid)?.size ?? 0) > 0,
    killGroup: (pgid, signal) => { signals.push(`${signal}:-${pgid}`); live.delete(pgid); members.get(pgid)?.clear(); },
    descendantGroups: () => [],
    sleep: async () => undefined,
  };
}
const record = (dir: string, r: Record<string, unknown>) => writeFileSync(join(dir, CHILD_RECORD_FILE), JSON.stringify({ v: 1, binary: "grok", recordedAt: 1, bootId: "boot-1", ...r }));

describe("the rules for what a previous agent process left", () => {
  it("no record, or nothing of it alive: nothing to do (the record is dropped)", async () => {
    const dir = tmp();
    expect(await retireLeftover(dir, ports({}))).toBe("none");
    record(dir, { pid: 4242, startTicks: "100" });
    expect(await retireLeftover(dir, ports({}))).toBe("none");
    expect(existsSync(join(dir, CHILD_RECORD_FILE))).toBe(false);
  });
  it("its leader alive with the recorded start time: this instance's previous child — the whole group is stopped", async () => {
    const dir = tmp(); record(dir, { pid: 4242, startTicks: "100" });
    const p = ports({ 4242: { ticks: "100", group: [4243] } });
    expect(await retireLeftover(dir, p)).toBe("stopped");
    expect(p.signals).toEqual(["SIGTERM:-4242"]);
    expect(readChildRecord(dir)).toBeNull();
  });
  it("its leader dead but its tool processes alive in its group: the group is stopped (a live group's id is never a new pid)", async () => {
    const dir = tmp(); record(dir, { pid: 4242, startTicks: "100" });
    const p = ports({});
    (p as any).groupAlive = (g: number) => g === 4242 && !p.signals.length;
    expect(await retireLeftover(dir, p)).toBe("stopped");
    expect(p.signals).toEqual(["SIGTERM:-4242"]);
  });
  it("the pid alive with another start time, or the host restarted: not ours — nothing is signalled", async () => {
    const dir = tmp(); record(dir, { pid: 4242, startTicks: "100" });
    const reused = ports({ 4242: { ticks: "999" } });
    expect(await retireLeftover(dir, reused)).toBe("not-ours");
    expect(reused.signals).toEqual([]);
    record(dir, { pid: 4242, startTicks: "100" });
    const rebooted = ports({ 4242: { ticks: "100" } }, "boot-2");
    expect(await retireLeftover(dir, rebooted)).toBe("not-ours");
    expect(rebooted.signals).toEqual([]);
  });
  it("alive but its start time cannot be read (or was never recorded): the start is refused, nothing is signalled, the record is kept", async () => {
    const dir = tmp(); record(dir, { pid: 4242, startTicks: "100" });
    const unreadable = ports({ 4242: { ticks: null } });
    await expect(retireLeftover(dir, unreadable)).rejects.toThrow(AcpLeftoverError);
    expect(unreadable.signals).toEqual([]);
    expect(readChildRecord(dir)?.pid).toBe(4242);
    record(dir, { pid: 4242, startTicks: null });
    await expect(retireLeftover(dir, ports({ 4242: { ticks: "100" } }))).rejects.toThrow(/cannot be verified/);
  });
  it("an older child's exit never removes a newer child's record (it names its own pid)", () => {
    const dir = tmp(); record(dir, { pid: 5000, startTicks: "200" });
    clearChildRecord(dir, 4242);
    expect(readChildRecord(dir)?.pid).toBe(5000);
    clearChildRecord(dir, 5000);
    expect(readChildRecord(dir)).toBeNull();
  });
  it("a leftover that will not stop refuses the start", async () => {
    const dir = tmp(); record(dir, { pid: 4242, startTicks: "100" });
    const stuck = ports({ 4242: { ticks: "100" } });
    stuck.killGroup = (g, s) => { stuck.signals.push(`${s}:-${g}`); };      // it ignores every signal
    await expect(retireLeftover(dir, stuck)).rejects.toThrow(/did not stop/);
    expect(stuck.signals).toEqual(["SIGTERM:-4242", "SIGKILL:-4242"]);
  });
});

// ── real processes: the fake agent and a `sleep` it runs as a tool ──
function adapter(dir: string, state: string) {
  const profile = { ...AGY_PROFILE, args: () => [FAKE] };
  return new AcpAdapter({ profile, command: process.execPath, cwd: dir, instanceDir: dir, mcpServers: [], logger, env: { PATH: process.env.PATH },
    childEnv: { FAKE_ACP_STATE: state, FAKE_ACP_VERSION: "1.5.24" }, makeRunner: () => ({}) as never });
}
const toolPid = (state: string): number | undefined => readFileSync(join(state, "calls.jsonl"), "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l)).find(c => c.toolPid)?.toolPid;

describe.skipIf(process.platform === "win32")("with real processes", () => {
  it("the child is recorded while it runs, in a group of its own; stopping it stops the tool it was running", async () => {
    const dir = tmp(), state = tmp();
    const a = adapter(dir, state);
    await a.start();
    const pid = a.pid!;
    expect(readChildRecord(dir)).toMatchObject({ pid, startTicks: hostProcesses.startTicks(pid) });
    expect(readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1]!.split(" ")[2]).toBe(String(pid));   // its process group id is its own pid
    void a.prompt("#bgsleep").catch(() => undefined);
    await until(() => !!toolPid(state), 4000, "the tool process");
    const tool = toolPid(state)!;
    expect(alive(tool)).toBe(true);
    await a.stop();
    await settle(() => !alive(tool) && !alive(pid), 6000);
    expect(!alive(tool) && !alive(pid), "the group to stop").toBe(true);
    expect(readChildRecord(dir)).toBeNull();
  });

  it("a daemon that was killed left its child running a tool: the next start stops both before it opens the session; exactly one agent process remains", async () => {
    const dir = tmp(), state = tmp();
    const old = adapter(dir, state);                                        // the daemon that will be killed: it never stops its child
    await old.start();
    const oldPid = old.pid!;
    void old.prompt("#bgsleep").catch(() => undefined);
    await until(() => !!toolPid(state), 4000, "the tool process");
    const tool = toolPid(state)!;
    cleanup.push(() => process.kill(-oldPid, "SIGKILL"));
    const fresh = adapter(dir, state);                                      // the daemon that starts again, on the same instance directory
    await fresh.start();
    cleanup.push(() => void fresh.stop());
    await settle(() => !alive(oldPid) && !alive(tool), 6000);
    expect(!alive(oldPid) && !alive(tool), "the leftover to be stopped").toBe(true);
    expect(fresh.pid).not.toBe(oldPid);
    expect(alive(fresh.pid!)).toBe(true);
    expect(readChildRecord(dir)?.pid).toBe(fresh.pid);                    // the old child's exit did not remove the new record
    expect(fresh.isNewSession).toBe(false);                               // and it resumed the same session, now alone on it
    await fresh.stop();
  });

  it("a recorded pid that is alive but cannot be verified refuses the start, and is not touched", async () => {
    const dir = tmp(), state = tmp();
    const stranger = spawn("sleep", ["30"], { stdio: "ignore", detached: true });
    cleanup.push(() => process.kill(-stranger.pid!, "SIGKILL"));
    await until(() => alive(stranger.pid!), 2000, "the stranger");
    record(dir, { pid: stranger.pid, startTicks: null, bootId: hostProcesses.bootId() });
    const a = adapter(dir, state);
    await expect(a.start()).rejects.toThrow(AcpLeftoverError);
    expect(a.pid).toBeUndefined();                                         // nothing was spawned
    expect(alive(stranger.pid!)).toBe(true);
  });

  it("a tool the agent started in a session of its own (as grok runs a shell command under setsid) is stopped with it, and with a leftover", async () => {
    const dir = tmp(), state = tmp();
    const a = adapter(dir, state);
    await a.start();
    void a.prompt("#bgsleep #setsid").catch(() => undefined);
    await until(() => !!toolPid(state), 4000, "the tool process");
    const tool = toolPid(state)!;
    expect(readFileSync(`/proc/${tool}/stat`, "utf8").split(") ")[1]!.split(" ")[2]).toBe(String(tool));   // its own group, not the agent's
    await a.stop();
    await settle(() => !alive(tool), 6000);
    expect(!alive(tool), "the setsid tool to stop").toBe(true);
    const s2 = tmp(), old = adapter(dir, s2);                                // and when a killed daemon left it running
    await old.start();
    const oldPid = old.pid!;
    void old.prompt("#bgsleep #setsid").catch(() => undefined);
    await until(() => !!toolPid(s2), 4000, "the second tool");
    const tool2 = toolPid(s2)!;
    cleanup.push(() => { process.kill(-oldPid, "SIGKILL"); process.kill(-tool2, "SIGKILL"); });
    const fresh = adapter(dir, s2);
    await fresh.start();
    cleanup.push(() => void fresh.stop());
    await settle(() => !alive(oldPid) && !alive(tool2), 6000);
    expect(!alive(oldPid) && !alive(tool2), "the leftover and its setsid tool").toBe(true);
    await fresh.stop();
  });

  it("an agent process that dies takes the tool it was running with it", async () => {
    const dir = tmp(), state = tmp();
    const a = adapter(dir, state);
    await a.start();
    void a.prompt("#bgsleep").catch(() => undefined);
    await until(() => !!toolPid(state), 4000, "the tool process");
    const tool = toolPid(state)!;
    process.kill(a.pid!, "SIGKILL");                                       // only the agent process: its tool would be orphaned
    await settle(() => !alive(tool), 6000);
    expect(!alive(tool), "the tool to go with it").toBe(true);
    expect(readChildRecord(dir)).toBeNull();
  });
});
