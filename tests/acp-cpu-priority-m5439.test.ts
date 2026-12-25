/**
 * M-5439: an agent that runs over ACP is started by AgEnD itself, without the launch command that lowers the others
 * (M-5434). AgEnD lowers it right after the start; on Linux that is a matter of each thread.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { getPriority, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AcpAdapter } from "../src/adapters/acp/acp-adapter.js";
import { AGY_PROFILE } from "../src/adapters/acp/profiles.js";
import type { InstanceRunner } from "../src/adapters/types.js";
import { AGENT_NICE, lowerAgentProcess, type AgentCpuPriority, type PriorityPorts } from "../src/agent-priority.js";

const base = getPriority(), posix = process.platform !== "win32", linux = process.platform === "linux";
const lowered = Math.max(base, AGENT_NICE);
const ended: (() => Promise<unknown> | void)[] = [];
afterEach(async () => { for (const end of ended.splice(0).reverse()) await end(); });
/** Every thread's nice value, as the kernel has it (field 19 of its stat line; the name before it can hold spaces). */
const threads = (pid: number): number[] => readdirSync(`/proc/${pid}/task`).map(t => { const s = readFileSync(`/proc/${pid}/task/${t}/stat`, "utf8"); return Number(s.slice(s.lastIndexOf(")") + 2).split(" ")[16]); });

describe.skipIf(!posix)("a real ACP agent process", () => {
  async function start(cpuPriority?: AgentCpuPriority) {
    const dir = mkdtempSync(join(tmpdir(), "acp-5439-")); ended.push(() => rmSync(dir, { recursive: true, force: true }));
    const adapter = new AcpAdapter({
      profile: { ...AGY_PROFILE, args: () => [join(import.meta.dirname, "fixtures", "acp", "fake-acp-agent.mjs")] }, command: process.execPath, cwd: dir, instanceDir: dir, mcpServers: [],
      logger: { info() {}, warn() {}, error() {} }, env: { PATH: process.env.PATH }, childEnv: { FAKE_ACP_STATE: dir, FAKE_ACP_VERSION: "1.5.8" }, makeRunner: () => ({}) as InstanceRunner,
      ...(cpuPriority ? { cpuPriority } : {}),
    });
    ended.push(() => adapter.stop()); await adapter.start();
    return adapter.pid!;
  }
  it.each([[undefined, lowered], ["low", lowered], ["normal", base]] as const)("cpu_priority %s: it runs at nice %i, all its threads too, and AgEnD keeps its own", async (setting, nice) => {
    const pid = await start(setting);
    expect(getPriority(pid)).toBe(nice);
    if (linux) expect([...new Set(threads(pid))]).toEqual([nice]);
    expect(getPriority()).toBe(base);
  });
});

describe.skipIf(!linux)("a process that already has threads", () => {
  it("each of them is lowered, and what any of them starts afterwards inherits it", async () => {
    const script = `const { Worker } = require("node:worker_threads"), cp = require("node:child_process");
      const ask = () => cp.execFileSync(process.execPath, ["-p", "require('node:os').getPriority()"], { encoding: "utf8" }).trim();
      const w = [1, 2, 3].map(() => new Worker('const { parentPort } = require("node:worker_threads"), cp = require("node:child_process"); parentPort.on("message", () => parentPort.postMessage(cp.execFileSync(process.execPath, ["-p", "require(\\\\"node:os\\\\").getPriority()"], { encoding: "utf8" }).trim())); parentPort.postMessage("up")', { eval: true }));
      const next = (x) => new Promise((r) => x.once("message", r));
      Promise.all(w.map(next)).then(() => { console.log("up"); process.stdin.once("data", async () => { const got = [ask()]; for (const x of w) { const a = next(x); x.postMessage(1); got.push(await a); } console.log(got.join(" ")); process.exit(0); }); });`;
    const child = spawn(process.execPath, ["-e", script], { stdio: ["pipe", "pipe", "inherit"] }); ended.push(() => { child.kill("SIGKILL"); });
    const line = () => new Promise<string>(r => child.stdout.once("data", (d: Buffer) => r(d.toString().trim())));
    expect(await line()).toBe("up");
    expect(threads(child.pid!).length, "the case is real: more than the main thread").toBeGreaterThan(4);
    lowerAgentProcess(child.pid, "low");
    expect([...new Set(threads(child.pid!))]).toEqual([lowered]);
    const answer = line(); child.stdin.write("go\n");
    expect((await answer).split(" ")).toEqual(Array(4).fill(String(lowered)));
  }, 30_000);
});

describe("lowerAgentProcess", () => {
  const ports = (nice: Record<number, number>, over: Partial<PriorityPorts> = {}) => {
    const set: number[] = [];
    return { set, nice, ports: { platform: "linux", threads: () => Object.keys(nice).map(Number), get: (id: number) => nice[id]!, set: (id: number, to: number) => { set.push(id); nice[id] = to; }, ...over } as PriorityPorts };
  };
  it("the main thread first, then the others; a thread that came meanwhile is found in the next pass", () => {
    const p = ports({ 7: 0, 8: 0 }); let seen = 0;
    lowerAgentProcess(7, undefined, { ...p.ports, threads: () => { if (seen++ === 1) p.nice[9] = 0; return Object.keys(p.nice).map(Number); } });
    expect(p.set).toEqual([7, 8, 9]); expect(p.nice).toEqual({ 7: AGENT_NICE, 8: AGENT_NICE, 9: AGENT_NICE });
  });
  it("never raises one that is lower already", () => { const p = ports({ 7: 15, 8: 0 }); lowerAgentProcess(7, "low", p.ports); expect(p.nice).toEqual({ 7: 15, 8: AGENT_NICE }); });
  it.each([["normal", "linux"], ["low", "win32"]] as const)("cpu_priority %s on %s: nothing is touched", (priority, platform) => { const p = ports({ 7: 0 }); lowerAgentProcess(7, priority, { ...p.ports, platform }); expect(p.set).toEqual([]); });
  it("no pid, not allowed, gone, or a thread that ended: the agent's start goes on", () => {
    const no = (code: string) => () => { throw Object.assign(new Error(code), { code }); };
    expect(() => lowerAgentProcess(undefined, "low")).not.toThrow();
    for (const over of [{ set: no("EACCES") }, { get: no("ESRCH") }, { threads: no("ENOENT") }]) expect(() => lowerAgentProcess(7, "low", ports({ 7: 0 }, over).ports)).not.toThrow();
    const p = ports({ 7: 0, 8: 0, 9: 0 }); lowerAgentProcess(7, "low", { ...p.ports, get: id => id === 8 ? no("ESRCH")() as never : p.nice[id]! });
    expect(p.nice, "the thread after the one that ended is lowered too").toEqual({ 7: AGENT_NICE, 8: 0, 9: AGENT_NICE });
  });
  it("endless new threads don't hold the start up", () => { let id = 10; const p = ports({ 7: 0 }); lowerAgentProcess(7, "low", { ...p.ports, threads: () => { p.nice[++id] = 0; return [id]; } }); expect(p.set).toHaveLength(6); });
});

it("each ACP agent gets its own setting, as the launch command does", () => {
  const lifecycle = readFileSync(join(import.meta.dirname, "..", "src", "instance-lifecycle.ts"), "utf8");
  expect(lifecycle.match(/new AcpAdapter\(/g), "one place builds the adapter").toHaveLength(1);
  expect(lifecycle).toContain("cpuPriority: p.config.cpu_priority,");
});
