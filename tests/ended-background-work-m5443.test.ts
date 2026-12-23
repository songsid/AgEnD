/**
 * M-5443: an idle agent whose own background jobs a restart ended is told once. Real manager, daemon, marker file and SQLite,
 * and Claude Code's real exit question; no native CLI, tmux or network.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const io = vi.hoisted(() => ({ forbidden: vi.fn(() => { throw Error("forbidden native effect"); }) }));
vi.mock("node:child_process", async load => ({ ...await load<typeof import("node:child_process")>(), exec: io.forbidden, execFile: io.forbidden,
  execFileSync: io.forbidden, execSync: io.forbidden, spawn: io.forbidden, spawnSync: io.forbidden, fork: io.forbidden }));
vi.mock("node:net", async load => ({ ...await load<typeof import("node:net")>(), createServer: io.forbidden, connect: io.forbidden, createConnection: io.forbidden }));
vi.mock("../src/backend/factory.js", () => ({ createBackend: io.forbidden }));
vi.mock("../src/logger.js", async load => ({ ...await load<typeof import("../src/logger.js")>(), createLogger: () => pino({ level: "silent" }) }));
import { ClaudeCodeBackend } from "../src/backend/claude-code.js";
import { MuseBackend } from "../src/backend/muse.js";
import { readBackgroundWorkEndedMarker, readEndedIdleWork, settleEndedIdleWork, writeBackgroundWorkEndedMarker } from "../src/background-work-ended.js";
import { Daemon } from "../src/daemon.js";
import { FleetManager } from "../src/fleet-manager.js";
import { buildEndedWorkNotice, decideEndedWork, type EndedWork } from "../src/ended-background-work.js";
import type { RecoveryLive } from "../src/working-recovery.js";

const EXIT = readFileSync(join(process.cwd(), "tests", "fixtures", "claude-2.1.348-background-work-exit.pane.txt"), "utf8");
const roots: string[] = [], fleets: any[] = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  vi.spyOn(performance, "now").mockImplementation(() => Date.now()); io.forbidden.mockClear();
});
afterEach(() => {
  for (const fm of fleets.splice(0)) { fm.deliveryOutbox?.close(); fm.scheduler?.db.close(); fm.eventLog?.close(); }
  vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs();
  roots.splice(0).forEach(p => rmSync(p, { recursive: true, force: true })); expect(io.forbidden).not.toHaveBeenCalled();
});

const config = (root: string, more: object = {}) => ({ backend: "claude-code", working_directory: root,
  restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 }, context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 }, log_level: "silent", ...more });

/** A running agent of `backend`, whose CLI answers its quit command with `exit`. */
function agent(dir: string, cfg: any, exit = EXIT, backend: any = { binaryName: "claude", getQuitCommand: () => "/exit", getSessionId: () => "session-1",
  quitBlockedByDialog: (p: string) => ClaudeCodeBackend.prototype.quitBlockedByDialog.call({}, p),
  tellsEndedBackgroundWork: () => ClaudeCodeBackend.prototype.tellsEndedBackgroundWork.call({}), getBusyPattern: () => /BUSY/, getReadyPattern: () => /READY/ }) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const d = new Daemon("worker", cfg, dir, true, backend, undefined, pino({ level: "silent" }) as any) as any;
  let alive = true;
  d.processStatus = "running"; d.instanceState = "idle"; d.recoveryBootSettled = true; d.launchSettledAt = performance.now(); d.launchConversation = "own";
  d.tmux = { getWindowId: () => "@1", capturePane: async () => exit, getPaneStatus: async () => ({ alive }), sendSpecialKey: async () => true, sendKeys: async () => true, killWindow: async () => {} };
  d.checkpointSessionId = async () => {}; d.sendQuitSequence = async () => { d.instanceState = "working"; return true; };
  d.killProcessTree = async () => { alive = false; };
  return d;
}
/** The agent took in a request of the owner's (or `meta`), worked, and is idle again. */
function worked(d: any, meta: Record<string, string> = { delivery_id: "d-1" }) {
  d.noteWorkOrigin(meta); d.workOrigin = null; d.ownedWorkingSession = "session-1";
}
const stop = async (d: any) => { const stopping = d.stop(); await vi.advanceTimersByTimeAsync(8_000); await stopping; };

function fleet(more: object = {}) {
  const root = mkdtempSync(join(tmpdir(), "ended-work-")); roots.push(root);
  vi.stubEnv("AGEND_HOME", root); vi.stubEnv("HOME", root);
  const cfg = config(root, more);
  /** A new fleet process on the same home: what a restart or an update leaves. */
  const boot = () => {
    const fm = new FleetManager(root) as any; fleets.push(fm);
    fm.fleetConfig = { defaults: { delivery_worker: "off" }, instances: { worker: cfg } };
    fm.scheduleDeliveryOutboxPump = vi.fn(); fm.emitSseEvent = vi.fn();
    fm.ensureDeliveryOutbox(); clearInterval(fm.workingRecoveryTimer);
    vi.spyOn(fm.memoryPressure, "snapshot").mockImplementation(() => ({ level: "normal", sampledAt: Date.now(), recovering: false }));
    vi.spyOn(fm.stormWindow, "isActive").mockReturnValue(false);
    const dir = fm.getInstanceDir("worker");
    const launch = (exit?: string, backend?: any) => { const d = agent(dir, cfg, exit, backend); fm.lifecycle.daemons.set("worker", d); return d; };
    const tick = () => { fm.workingRecovery.tick(); fm.endedWork.tick(); };
    const settled = async () => { fm.startupComplete = true; fm.workingRecovery.ready(); tick(); await vi.advanceTimersByTimeAsync(121_000); tick(); tick(); };
    const told = () => fm.deliveryOutbox.db.prepare("SELECT payload_json,state FROM deliveries WHERE source_key LIKE 'background-ended:%'").all()
      .map((r: any) => JSON.parse(r.payload_json).content as string);
    const down = () => { fm.deliveryOutbox.close(); fleets.splice(fleets.indexOf(fm), 1); };
    return { fm, dir, launch, tick, settled, told, down };
  };
  return { root, boot };
}

describe("the proof a stop leaves", () => {
  it("an idle Claude Code agent with a running job: whose work it was, by ids and enums only", async () => {
    const f = fleet().boot(), d = f.launch(); worked(d);
    await stop(d);
    expect(readEndedIdleWork(f.dir)).toEqual({ at: expect.any(Number), bootId: d.bootId, configuration: expect.stringMatching(/^[a-f0-9]{64}$/), sessionId: "session-1", workOrigin: "open" });
    expect(readBackgroundWorkEndedMarker(f.dir, 0)?.reason).toBe("stop"); // people are told as before
  });
  it("none when nothing ran, when the agent was working, and for a CLI that did not opt in", async () => {
    const quiet = fleet().boot(), q = quiet.launch("READY"); worked(q); await stop(q);
    expect(existsSync(join(quiet.dir, "background-work-ended.json"))).toBe(false);
    const busy = fleet().boot(), b = busy.launch(); worked(b); b.instanceState = "working"; await stop(b);
    expect(readBackgroundWorkEndedMarker(busy.dir, 0)).not.toBeNull(); expect(readEndedIdleWork(busy.dir)).toBeNull();
    expect((MuseBackend.prototype as any).tellsEndedBackgroundWork).toBeUndefined();
    const other = fleet().boot(), o = other.launch(EXIT, { binaryName: "muse", getQuitCommand: () => "/quit", getSessionId: () => null, quitBlockedByDialog: () => true, getBusyPattern: () => /BUSY/ });
    worked(o); await stop(o);
    expect(readBackgroundWorkEndedMarker(other.dir, 0)).not.toBeNull(); expect(readEndedIdleWork(other.dir)).toBeNull();
  });
  it("an idle pause is no restart", async () => {
    const f = fleet().boot(), d = f.launch(); worked(d); d.idleAtStop = d.idleWorkNow();
    expect(await d.cancelQuitConfirmation("pause (idle)")).toBe(true);
    expect(readBackgroundWorkEndedMarker(f.dir, 0)?.reason).toBe("pause (idle)"); expect(readEndedIdleWork(f.dir)).toBeNull();
  });
  it("a damaged or unknown marker proves nothing open; settling keeps what people are told", () => {
    const dir = mkdtempSync(join(tmpdir(), "ended-marker-")); roots.push(dir);
    const file = join(dir, "background-work-ended.json"), idle = { bootId: "b", configuration: "c", sessionId: null, workOrigin: "open" as const };
    for (const raw of ["not json", "{}", JSON.stringify({ at: 1, reason: "stop" }), JSON.stringify({ at: 1, reason: "stop", idle: { bootId: 7 } })]) { writeFileSync(file, raw); expect(readEndedIdleWork(dir)).toBeNull(); }
    writeFileSync(file, JSON.stringify({ at: 1, reason: "stop", idle: { ...idle, workOrigin: "OPEN" } })); expect(readEndedIdleWork(dir)?.workOrigin).toBe("unknown");
    writeBackgroundWorkEndedMarker(dir, "stop", 5, idle);
    settleEndedIdleWork(dir, 4); expect(readEndedIdleWork(dir)?.at).toBe(5); // a newer stop's
    settleEndedIdleWork(dir, 5); expect(readEndedIdleWork(dir)).toBeNull(); expect(readBackgroundWorkEndedMarker(dir, 5)).toEqual({ at: 5, reason: "stop" });
  });
});

describe("who is told", () => {
  const work: EndedWork = { at: 1, bootId: "old", configuration: "c", sessionId: "s", workOrigin: "open" };
  const live: RecoveryLive = { owner: "o", configuration: "c", sessionId: null, idle: true, paused: false, stopped: false, legacyPending: false, legacyCovered: false,
    nativeWork: false, cancelled: false, background: null, conversation: "own", restricted: false, inputSinceLaunch: false, settledForMs: 120_000 };
  const say = (w: Partial<EndedWork> = {}, l: Partial<RecoveryLive> | null = {}, enabled = true) => {
    const v = decideEndedWork({ ...work, ...w }, l && { ...live, ...l }, "new", enabled); return "reason" in v ? `${v.outcome}:${v.reason}` : v.outcome;
  };
  it("an idle agent on the same conversation, once it is settled", () => {
    expect(say()).toBe("ready"); expect(say({}, { sessionId: "s", conversation: null })).toBe("ready");
    expect(say({}, { settledForMs: 119_999 })).toBe("deferred:awaiting_stability"); expect(say({}, { settledForMs: undefined })).toBe("deferred:awaiting_stability");
    expect(say({}, { idle: false })).toBe("deferred:not_idle"); expect(say({}, { paused: true })).toBe("deferred:not_idle");
    expect(say({}, { legacyPending: true })).toBe("deferred:legacy_pending"); expect(say({}, null)).toBe("deferred:not_running");
    expect(say({ bootId: "new" })).toBe("deferred:still_stopping");
  });
  it("never after an outside request, or when AgEnD can't tell", () => {
    expect(say({ workOrigin: "restricted" })).toBe("excluded:restricted_request"); expect(say({ workOrigin: "unknown" })).toBe("excluded:origin_unknown");
    expect(say({}, { restricted: true })).toBe("excluded:restricted_request"); expect(say({}, { restricted: null })).toBe("deferred:origin_unreadable");
  });
  it("never on another conversation, account or folder, with the setting off, or to an agent that is at work again", () => {
    expect(say({}, { sessionId: "other" })).toBe("excluded:session_changed"); expect(say({}, { configuration: "x" })).toBe("excluded:configuration_changed");
    expect(say({}, { conversation: "fresh" })).toBe("excluded:fresh_conversation"); expect(say({}, { conversation: "folder" })).toBe("excluded:shared_folder");
    expect(say({}, { conversation: "folder", sharedFolder: false })).toBe("ready"); expect(say({}, { crashLoopFresh: true })).toBe("excluded:fresh_conversation");
    expect(say({}, { freshChoice: true })).toBe("excluded:fresh_session_choice"); expect(say({}, {}, false)).toBe("excluded:opted_out");
    for (const at of [{ inputSinceLaunch: true }, { nativeWork: true }, { legacyCovered: true }]) expect(say({}, at)).toBe("excluded:already_active");
  });
  it("says what happened and never tells it to repeat the job blindly", () => {
    expect(buildEndedWorkNotice("update")).toMatch(/^\[system:background-jobs\] You were restarted while you were idle \(AgEnD was being updated\), and background jobs you had started were still running\. They ended with the restart\. First check /);
    for (const cause of ["manual_restart", "unknown_interruption"] as const) expect(buildEndedWorkNotice(cause)).toContain("while you were idle, and background jobs");
    expect(buildEndedWorkNotice("update")).toMatch(/start again only what is still needed and still yours\. If nothing is left to do, do nothing\. AgEnD sends this once\.$/);
  });
});

describe("one message per stop", () => {
  it("after a restart the idle agent is told once, also when the fleet restarts again", async () => {
    const f = fleet(), one = f.boot(), d = one.launch(); worked(d); await stop(d); one.down();
    const two = f.boot(); two.launch("READY"); two.tick(); expect(two.told()).toEqual([]); // not before the fleet is stable
    await two.settled(); expect(two.told()).toHaveLength(1); expect(readEndedIdleWork(two.dir)).toBeNull();
    await two.settled(); expect(two.told()).toHaveLength(1); two.down();
    const three = f.boot(); three.launch("READY"); await three.settled(); expect(three.told()).toHaveLength(1);
  });
  it("two restarts in a row, before the first one's message: still told, and once", async () => {
    const f = fleet(), one = f.boot(), d = one.launch(); worked(d); await stop(d); one.down();
    const two = f.boot(), again = two.launch("READY"); two.tick(); await stop(again); two.down();
    const three = f.boot(); three.launch("READY"); await three.settled(); expect(three.told()).toHaveLength(1);
  });
  it("a fleet that dies between the message and the settled marker does not send a second one", async () => {
    const f = fleet(), one = f.boot(), d = one.launch(); worked(d); await stop(d); one.down();
    const marker = readFileSync(join(one.dir, "background-work-ended.json"));
    const two = f.boot(); two.launch("READY"); await two.settled(); expect(two.told()).toHaveLength(1);
    two.fm.deliveryOutbox.db.prepare("UPDATE deliveries SET state='delivered'").run(); two.down(); // else the waiting first one would hide a second
    writeFileSync(join(two.dir, "background-work-ended.json"), marker);
    const three = f.boot(); three.launch("READY"); await three.settled(); expect(three.told()).toHaveLength(1);
    expect(readEndedIdleWork(three.dir)).toBeNull();
  });
  it("names the update only for a stop of the run before", async () => {
    const f = fleet(), one = f.boot(), d = one.launch(); worked(d); one.fm.recordWorkingRestartIntent("update"); await stop(d); one.down();
    vi.spyOn(performance, "timeOrigin", "get").mockReturnValue(Date.now());
    const two = f.boot(); two.launch("READY"); await two.settled(); expect(two.told()[0]).toContain("(AgEnD was being updated)");
    two.fm.deliveryOutbox.db.prepare("UPDATE deliveries SET state='delivered'").run();
    const own = two.launch(); worked(own); await stop(own); two.launch("READY"); await two.settled(); // this agent's own restart, same run
    expect(two.told()).toHaveLength(2); expect(two.told()[1]).not.toContain("updated");
  });
  it("a kill leaves no marker, and nothing is said", async () => {
    const f = fleet(), one = f.boot(); worked(one.launch()); one.down();
    const two = f.boot(); two.launch("READY"); await two.settled(); expect(two.told()).toEqual([]);
  });
  it.each([["a person's stop", async (one: any) => { one.fm.noteStoppedByPerson("worker"); }, {}, undefined],
    ["a Hub question in that launch", async () => {}, {}, { web_guest: "1" }],
    ["the setting off", async () => {}, { resume_interrupted_work: false }, undefined]] as const)("not after %s", async (_name, after, cfg, meta) => {
    const f = fleet(cfg), one = f.boot(), d = one.launch(); worked(d, meta as any); await stop(d); await after(one); one.down();
    const two = f.boot(); two.launch("READY"); await two.settled(); expect(two.told()).toEqual([]); expect(readEndedIdleWork(two.dir)).toBeNull();
  });
  it("a person's stop also takes back a message that waits, whether already stored or not", async () => {
    const f = fleet(), one = f.boot(), d = one.launch(); worked(d); await stop(d); one.down();
    const two = f.boot(); two.launch("READY"); two.tick(); two.fm.noteStoppedByPerson("worker");
    await two.settled(); expect(two.told()).toEqual([]);                                   // same daemon, still up while it stops
    const own = two.launch(); worked(own); await stop(own); two.launch("READY"); await two.settled(); expect(two.told()).toHaveLength(1);
    two.fm.deliveryOutbox.admitSystemNotice("worker", "background-ended:worker-2:1", "another agent's"); two.fm.noteStoppedByPerson("worker");
    const states = two.fm.deliveryOutbox.db.prepare("SELECT source_key k,state s FROM deliveries ORDER BY created_seq").all().map((r: any) => [r.k.replace(/\d{5,}$/, "T"), r.s]);
    expect(states).toEqual([["background-ended:worker:T", "cancelled"], ["background-ended:worker-2:1", "queued"]]);
  });
  it("a message that reached the agent first makes it needless, for good", async () => {
    const f = fleet(), one = f.boot(), d = one.launch(); worked(d); await stop(d); one.down();
    const two = f.boot(), next = two.launch("READY"); worked(next, { delivery_id: "d-2" }); two.tick();
    expect(readEndedIdleWork(two.dir)).toBeNull(); await two.settled(); expect(two.told()).toEqual([]);
  });
  it("waits while something else is on its way to the agent, or an update's trial holds", async () => {
    const f = fleet(), one = f.boot(), d = one.launch(); worked(d); await stop(d); one.down();
    const two = f.boot(); two.launch("READY"); two.fm.deliveryOutbox.admitSystemNotice("worker", "other:1", "something else");
    await two.settled(); expect(two.told()).toEqual([]); expect(readEndedIdleWork(two.dir)).not.toBeNull();
    two.fm.deliveryOutbox.db.prepare("UPDATE deliveries SET state='cancelled' WHERE source_key='other:1'").run();
    const refused = vi.spyOn(two.fm.deliveryOutbox, "admissionsRefused").mockReturnValue(true); two.tick(); expect(two.told()).toEqual([]);
    refused.mockReturnValue(false); two.tick(); expect(two.told()).toHaveLength(1);
  });
  it("waits for a calm fleet, and while the working recovery still has something open for the agent", async () => {
    const f = fleet(), one = f.boot(), d = one.launch(); worked(d); await stop(d); one.down();
    const two = f.boot(); two.launch("READY");
    const storm = vi.spyOn(two.fm.stormWindow, "isActive").mockReturnValue(true); await two.settled(); expect(two.told()).toEqual([]);
    storm.mockReturnValue(false); two.tick(); await vi.advanceTimersByTimeAsync(31_000);
    const open = vi.spyOn(two.fm.deliveryOutbox.workingRecovery, "get").mockReturnValue({ outcome: "deferred" } as any);
    two.fm.endedWork.tick(); expect(two.told()).toEqual([]);
    open.mockRestore(); two.tick(); expect(two.told()).toHaveLength(1);
  });
});
