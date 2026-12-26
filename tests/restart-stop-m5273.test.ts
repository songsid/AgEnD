/**
 * M-5273: the in-process restart (SIGUSR2) never asked whether a stop had begun: it went on to ask for each agent's start
 * (the closed spawn gate refuses them), and to say "Fleet ready" and "Fleet restart complete", while AgEnD shut down. Real FleetManager, restart, stop
 * and progress message; agents, tmux and the chat are inert. Each case ends the restart at one of its waits.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FleetManager } from "../src/fleet-manager.js";
import { RestartProgress } from "../src/restart-progress.js";
import { TmuxManager } from "../src/tmux-manager.js";

const dirs: string[] = [];
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

type Point = "the first notice" | "the idle wait" | "an agent link closes" | "the agents stop" | "the tmux windows are listed" | "a tmux window closes" | "the last tmux window closes"
  | "the first General starts" | "the progress message is posted" | "the other agents start" | "the queued starts are turned away"
  | "the ready line is made" | "the ready line is written" | "the ready line can't be written" | "the first topics are told";
type End = "a stop" | "a newer start" | "nothing";

function rig(agents: number) {
  const dir = mkdtempSync(join(tmpdir(), "agend-5273-")); dirs.push(dir);
  vi.stubEnv("AGEND_HOME", dir); vi.stubEnv("HOME", dir);
  const fm = new FleetManager(dir) as any, log: string[] = [];
  const names = ["general", "general2", ...Array.from({ length: agents }, (_, i) => `worker${i}`)];
  const config = { channel: { id: "telegram", type: "telegram", mode: "topic", group_id: "-100" }, defaults: {},
    instances: Object.fromEntries(names.map((n, i) => [n, { working_directory: join(dir, n), topic_id: i + 1, ...(i < 2 ? { general_topic: true } : {}) }])) };
  const hooks: Partial<Record<Point, () => void>> = {}, at = (point: Point) => { const run = hooks[point]; delete hooks[point]; run?.(); };
  // What the restart does and a stop does too is noted only while no stop runs: "a newer start" covers those steps.
  const own = (step: string) => { if (!fm.shuttingDown) log.push(step); };
  let waited = false;
  const adapter = {
    id: "telegram", type: "telegram", stop: async () => {}, removeAllListeners() {},
    sendText: async (chatId: string, text: string) => {
      log.push(`send ${text.split("\n")[0]}`);
      at(/Fleet restarting/.test(text) ? "the progress message is posted" : /Fleet restart complete/.test(text) ? "the first topics are told" : /ready/i.test(text) ? "the ready line is written" : "the first notice");
      return { messageId: "m", chatId };
    },
    editMessage: async (_c: string, _m: string, text: string) => { log.push(`edit ${text.split("\n")[0]}`); if (/✅/.test(text)) at("the ready line is written"); },
  };
  fm.fleetConfig = structuredClone(config); fm.configPath = join(dir, "fleet.yaml"); fm.adapter = adapter; fm.adapters.set("telegram", adapter);
  fm.worlds.set("telegram", { adapter, groupId: "-100", stop: async () => {} });
  for (const n of names) fm.daemons.set(n, { getInstanceState: () => "idle", waitForIdle: async () => { if (!waited) { waited = true; log.push("wait until idle"); } at("the idle wait"); } });
  const link = (name: string) => ({ connected: true, close: async () => { own(`close ${name}'s link`); at("an agent link closes"); }, send: () => log.push("reminder") });
  for (const n of names) fm.instanceIpcClients.set(n, link(n));
  fm.memoryPressure.sample = fm.memoryPressure.snapshot = () => ({ level: "normal" });            // the real batches: five at a time
  Object.assign(fm, {
    probeCliEnvs() {}, recordWorkingRestartIntent() {}, clearStatuslineWatchers() {}, observeWorkingState() {}, startStatuslineWatcher() {}, reregisterClassicChannels() {},
    readyProgressAdapter: () => adapter,
    loadConfig: () => { log.push("load the config"); return structuredClone(config); },
    stopInstance: async (name: string) => { own(`stop ${name}`); await null; at("the agents stop"); },
    startInstanceUnattended: async (name: string) => { log.push(`start ${name}`); at("the first General starts"); return true; },
    startInstancesWithConcurrency: async () => {
      log.push("start the others"); at("the other agents start");
      if (hooks["the queued starts are turned away"]) { at("the queued starts are turned away"); throw new Error("Spawn gate shut down before task started"); }
    },
    workingRecovery: { ready: () => log.push("recovery ready"), reset() {}, stop() {}, close() {} },
  });
  const configured = fm.configuredStartupInstanceNames.bind(fm);
  fm.configuredStartupInstanceNames = (...args: unknown[]) => { if (log.includes("recovery ready")) at("the ready line is made"); return configured(...args); };
  vi.spyOn(TmuxManager, "listWindows").mockImplementation(async () => { own("list the windows"); at("the tmux windows are listed"); return [{ id: "@1", name: "general" }, { id: "@2", name: "worker0" }] as any; });
  vi.spyOn(TmuxManager.prototype, "killWindow").mockImplementation(async () => { log.push("close a window"); at(log.filter(l => l === "close a window").length === 2 ? "the last tmux window closes" : "a tmux window closes"); });
  const summary = fm.completionSummary.bind(fm);
  fm.completionSummary = (...args: unknown[]) => { log.push("make the ready line"); return summary(...args); };
  return { fm, log, hooks, link };
}

async function settle(work: Promise<unknown>): Promise<void> {
  let done = false; const seen = work.finally(() => { done = true; }); seen.catch(() => {});
  for (let i = 0; i < 400 && !done; i++) { await vi.advanceTimersByTimeAsync(500); await new Promise(r => setImmediate(r)); }
  expect(done, "it ends").toBe(true); await seen;
}

/** Restart, and end it at `point`; what the restart still did after that. */
async function run(point: Point, end: End, agents: number) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  const { fm, log, hooks } = rig(agents);
  if (point === "the ready line can't be written") {
    const { finish } = RestartProgress.prototype;
    vi.spyOn(RestartProgress.prototype, "finish").mockImplementation(async function (this: RestartProgress, ...args) {
      if (!hooks[point]) return finish.apply(this, args);
      hooks[point]!(); return false;                                  // the chat never answered within its time
    });
  }
  let other: Promise<void> | undefined, from = -1;
  hooks[point] = () => {
    from = log.length;
    if (end === "nothing") return;
    if (end === "a newer start") fm.startAllWithinDeadline = async () => {};
    other = end === "a stop" ? fm.stopAll() : fm.startAll(fm.configPath);
  };
  await settle(fm.restartInstances());
  expect(from, `it got to: ${point}`).toBeGreaterThanOrEqual(0);
  const after = log.slice(from);
  if (other) await settle(other);
  return { after, log, fm };
}

// More than five agents: one progress message, edited to the ready line. Fewer: the ready line is its own message.
const POINTS: Array<[Point, number]> = [
  ["the first notice", 2], ["the idle wait", 2], ["an agent link closes", 2], ["the agents stop", 2], ["the agents stop", 6], ["the tmux windows are listed", 2], ["a tmux window closes", 2], ["the last tmux window closes", 2],
  ["the first General starts", 2], ["the progress message is posted", 8], ["the other agents start", 2], ["the queued starts are turned away", 2],
  ["the ready line is made", 2], ["the ready line is made", 8], ["the ready line is written", 2], ["the ready line is written", 8], ["the ready line can't be written", 8], ["the first topics are told", 8],
];

describe("M-5273: a stop during an in-process restart ends the restart", () => {
  for (const end of ["a stop", "a newer start"] as const) it.each(POINTS)(`${end} while %s (%i agents): nothing more is started, closed or said`, async (point, agents) => {
    const { after } = await run(point, end, agents);
    // The first three topics are told in one go: the other two of that batch were already on their way.
    const rest = point === "the first topics are told" ? ["send Fleet restart complete. Continue from where you left off.", "send Fleet restart complete. Continue from where you left off."] : [];
    expect(after).toEqual(rest);
  });

  it.each([2, 8])("the control: a restart nobody ends does all of it (%i agents)", async agents => {
    const { log } = await run("the first notice", "nothing", agents);
    expect(log.filter(l => /^start /.test(l))).toEqual(["start general", "start general2", "start the others"]);
    expect(log).toContain("recovery ready");
    expect(log.filter(l => /ready/i.test(l) && /^(send|edit) /.test(l) && !/🔄/.test(l))).toHaveLength(1);
    expect(log.filter(l => /Fleet restart complete/.test(l))).toHaveLength(agents + 2);
    expect(log.filter(l => l === "close a window")).toHaveLength(2);
  });

  // Prism's replays (M-5304): the check has to come inside the loop, the batches and the queue, not after them.
  it("a newer start's agent link, added while the old restart closes another, stays open", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    const { fm, log, hooks, link } = rig(2);
    fm.instanceIpcClients.clear(); fm.instanceIpcClients.set("worker0", link("worker0"));
    const added = link("worker1"); let next: Promise<void> | undefined;
    fm.startAllWithinDeadline = async () => { fm.instanceIpcClients.set("worker1", added); };
    hooks["an agent link closes"] = () => { next = fm.startAll(fm.configPath); };
    await settle(fm.restartInstances()); await next;
    expect(log.filter(l => /link$/.test(l))).toEqual(["close worker0's link"]);
    expect(fm.instanceIpcClients.get("worker1"), "and it is still registered").toBe(added);
  });

  it("eight agents stop in batches of five: a newer start during the first keeps the other three", async () => {
    const { log } = await run("the agents stop", "a newer start", 6);
    expect(log.filter(l => /^stop /.test(l))).toEqual(["general", "general2", "worker0", "worker1", "worker2"].map(n => `stop ${n}`));
    const control = await run("the agents stop", "nothing", 6);
    expect(control.log.filter(l => /^stop /.test(l))).toHaveLength(8);
  });

  for (const end of ["a newer start", "nothing"] as const) it(`the real start queue, two at a time: ${end === "nothing" ? "every agent and room starts" : "what still waits is not started by the old restart"}`, async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    const { fm } = rig(4), started: string[] = [], held: Array<() => void> = [];
    delete fm.startInstancesWithConcurrency;
    const load = fm.loadConfig; fm.loadConfig = () => ({ ...load(), defaults: { startup: { concurrency: 2, stagger_delay_ms: 0 } } });
    fm.classicChannels = { getAll: () => [{ instanceName: "room", channelId: "c", adapterId: "telegram" }], close() {}, stop() {} };
    const start = (name: string) => { started.push(name); return /^general/.test(name) ? Promise.resolve(true) : new Promise<boolean>(done => held.push(() => done(true))); };
    fm.startInstanceUnattended = start; fm.startClassicInstanceUnattended = (room: any) => start(room.instanceName);
    const restart = fm.restartInstances(); restart.catch(() => {});
    for (let i = 0; i < 100 && held.length < 2; i++) { await vi.advanceTimersByTimeAsync(100); await new Promise(r => setImmediate(r)); }
    expect(started).toEqual(["general", "general2", "worker0", "worker1"]);
    fm.startAllWithinDeadline = async () => {};
    if (end === "a newer start") await fm.startAll(fm.configPath);
    const release = setInterval(() => { for (const go of held.splice(0)) go(); }, 100);
    await settle(restart); clearInterval(release);
    expect(started.slice(4)).toEqual(end === "nothing" ? ["worker2", "worker3", "room"] : []);
  });

  it("a start that fails on its own still fails the restart", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    const { fm } = rig(2); fm.startInstancesWithConcurrency = async () => { throw new Error("broken"); };
    await expect(settle(fm.restartInstances())).rejects.toThrow("broken");
  });

  it("a restart asked for while the fleet is stopping does nothing", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    const { fm, log } = rig(2), stop = fm.stopAll();
    await settle(fm.restartInstances());
    expect(log).toEqual([]);
    await settle(stop);
  });

  for (const how of ["a stop", "another restart"] as const) it(`${how} drops the last restart's ready line while the chat still owes it`, async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    const { fm } = rig(8), send = fm.adapter.editMessage;
    fm.adapter.editMessage = async () => { throw Object.assign(Error("Too Many Requests"), { error_code: 429, parameters: { retry_after: 600 } }); };
    await settle(fm.restartInstances());
    const owed = fm.restartRun.progress;
    expect(owed.terminalDeferred).toBe(true);
    fm.adapter.editMessage = send;
    const other = how === "a stop" ? fm.stopAll() : fm.restartInstances();
    expect(owed.terminalDeferred).toBe(false);
    await settle(other);
  });
});
