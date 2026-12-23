/**
 * M-5314 (user 12-23): the idle wait is for idle and automatic updates only. A manual update — typed, Update now,
 * /update now, Go back — starts over working agents, says how many it interrupts, and waits at most two minutes for what
 * is over in a moment (a message being handed over, the fleet's own start, a topic check). The fleet's hold (barrier.arm)
 * accepts it too: without that, a busy fleet would refuse it. No fleet is started: scratch homes, a fake clock.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("../src/logger.js", async original => {
  const silent: Record<string, unknown> = new Proxy({}, { get: (_t, key) => (key === "child" ? () => silent : key === "level" ? "silent" : () => {}) });
  return { ...await original<typeof import("../src/logger.js")>(), createLogger: () => silent };
});
import { setLocale, tForLocale } from "../src/locale.js";
import { barrierHand } from "../src/update-hands.js";
import { askFleetIdle, askManualStart, interruptedLine, manualStartAnswer, MANUAL_START_WAIT_MS, waitForManualStart, type ManualStartAnswer } from "../src/update-idle-wait.js";
import { listHandback, newAttemptId, openAttempt, readCurrent, type AttemptRecord } from "../src/update-journal.js";
import { formatUpdateProgress } from "../src/update-progress.js";
import { barrierIdle, handOffUnderWay, QuiescenceBarrier, type BarrierAgent, type BarrierSnapshot } from "../src/update-quiescence.js";
import { takeUpdateLaunch, UPDATE_WAIT_IDLE_ENV } from "../src/update-selection-preflight.js";

const home = mkdtempSync(join(tmpdir(), "agend-m5314-home-"));
process.env.AGEND_HOME = home;
const { FleetManager } = await import("../src/fleet-manager.js");

const dirs: string[] = [];
const scratch = () => { const d = mkdtempSync(join(tmpdir(), "agend-m5314-")); dirs.push(d); return d; };
afterEach(() => { setLocale("en"); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
afterAll(() => rmSync(home, { recursive: true, force: true }));

const working: BarrierAgent = { process: "running", execution: "working" };
const snapOf = (o: Partial<BarrierSnapshot> = {}): BarrierSnapshot => ({
  pin: false, inPause: false, startupComplete: true, shuttingDown: false, reconcileInFlight: false, anotherClaim: false,
  scheduleInRun: false, outboxInFlight: false, agents: [{ process: "running", execution: "idle" }], pending: [], ...o,
});
function opened(dir = scratch()): { dir: string; attempt: AttemptRecord } {
  const r = openAttempt(dir, { id: newAttemptId(new Date("2026-12-23T01:00:00Z"), "5314abcd"), kind: "update", updater: { pid: process.pid, start: { processStart: "x" } },
    from: { name: "@songsid/agend", version: "2.4.8", integrity: null }, to: { name: "@songsid/agend", version: "2.4.9", integrity: null } });
  if (!r.ok) throw new Error(r.reason);
  return { dir, attempt: r.attempt };
}

describe("the fleet's answer to a manual update", () => {
  it("working agents, a pause window and a message waiting for its agent to be idle don't hold it; it says how many agents work", () => {
    expect(manualStartAnswer(snapOf(), false, 0)).toEqual({ start: "ready", working: 0 });
    expect(manualStartAnswer(snapOf({ inPause: true, agents: [working, working] }), false, 2)).toEqual({ start: "ready", working: 2 });
    expect(manualStartAnswer(snapOf({ agents: [{ ...working, pendingIdleGated: true }] }), false, 1)).toEqual({ start: "ready", working: 1 });
    expect(manualStartAnswer(snapOf({ agents: [{ process: "starting", execution: "unknown" }] }), false, 1)).toEqual({ start: "ready", working: 1 });
  });
  it.each(["workerInFlight", "restartInFlight", "stopInFlight", "handOffInFlight", "ipcConnectInFlight", "webEchoTail", "pasteQueued"] as const)(
    "a hand-off under way (%s) holds it for a moment; a stopped agent's doesn't", key => {
      const snap = snapOf({ agents: [{ ...working, [key]: true }] });
      expect(manualStartAnswer(snap, false, 1)).toEqual({ start: "soon", why: "hand-off", working: 1 });
      expect(handOffUnderWay(snapOf({ agents: [{ process: "stopped", execution: "unknown", [key]: true },
        { process: "paused", daemonProcess: "stopped", execution: "unknown", [key]: true }] }))).toBe(false);
    });
  it("an outbox delivery, a starting fleet and a topic check are over in a moment; a pin, a stop, another claim and request-context refuse", () => {
    expect(manualStartAnswer(snapOf({ outboxInFlight: true }), false, 0)).toMatchObject({ start: "soon", why: "hand-off" });
    expect(manualStartAnswer(snapOf({ startupComplete: false }), false, 0)).toMatchObject({ start: "soon", why: "starting" });
    expect(manualStartAnswer(snapOf({ reconcileInFlight: true }), false, 0)).toMatchObject({ start: "soon", why: "reconcile" });
    expect(manualStartAnswer(snapOf({ pin: true, inPause: true }), false, 0)).toMatchObject({ start: "refused", why: "pin" });
    expect(manualStartAnswer(snapOf({ shuttingDown: true }), false, 0)).toMatchObject({ start: "refused", why: "shutdown" });
    expect(manualStartAnswer(snapOf({ anotherClaim: true }), false, 0)).toMatchObject({ start: "refused", why: "claim" });
    expect(manualStartAnswer(snapOf(), true, 3)).toEqual({ start: "refused", why: "request-context", working: 3 });
  });
});

describe("the hold (barrier.arm)", () => {
  it("manual: held over working agents, a hand-off and a pause window, with the outbox prefix written; not manual: busy, nothing written", () => {
    const { dir, attempt } = opened();
    const snap = snapOf({ outboxInFlight: true, agents: [working], pending: [{ deliveryId: "d-1", createdSeq: 4 }] });
    expect(barrierIdle(snap)).toBe(false);
    const automatic = new QuiescenceBarrier(dir); automatic.bind(attempt);
    expect(automatic.secondCheck(snap)).toBe("busy");
    expect(automatic.secondCheck(snapOf({ inPause: true }))).toBe("refused");
    expect(automatic.armed()).toBe(false);
    expect(listHandback(dir, attempt.id)).toEqual([]);
    const manual = new QuiescenceBarrier(dir); manual.bind(attempt);
    expect(manual.secondCheck({ ...snap, inPause: true }, true)).toBe("held");
    expect(manual.armed()).toBe(true);
    expect(listHandback(dir, attempt.id)).toMatchObject([{ kind: "inbox", item: { kind: "reference", deliveryId: "d-1", createdSeq: 4 } }]);
  });
  it.each([["pin", { pin: true }], ["stopping", { shuttingDown: true }], ["starting", { startupComplete: false }], ["a topic check", { reconcileInFlight: true }], ["another claim", { anotherClaim: true }]] as Array<[string, Partial<BarrierSnapshot>]>)(
    "manual is still refused: %s", (_name, over) => {
      const { dir, attempt } = opened();
      const barrier = new QuiescenceBarrier(dir); barrier.bind(attempt);
      expect(barrier.secondCheck(snapOf(over), true)).toBe("refused");
      expect(barrier.armed()).toBe(false);
    });

  /** The updater's hand and a real FleetManager's own mailbox pass, on one home; the fleet has a working agent. */
  function mailbox(over: Record<string, unknown> = {}) {
    const { dir, attempt } = opened();
    const fm = new FleetManager(dir) as any, self = { nonce: "a".repeat(32), pid: process.pid };
    let t = 0;
    Object.assign(fm, { startupComplete: true, updateControlSelf: () => self, updateSenderLive: () => true, updateRequestContextOn: () => false, updateBarrierSnapshot: () => snapOf({ agents: [working] }), ...over });
    const x = { from: { pid: process.pid, token: "t" }, now: () => t, sleep: (ms: number) => { t += ms; fm.updateControlTick(); } };
    const stop = () => { fm.stormWindow.shutdown(); fm.spawnGate.shutdown(); };
    return { dir, attempt, fm, self, x, stop };
  }
  it("over the mailbox: a manual update is held by a fleet with a working agent; an automatic one isn't", () => {
    const m = mailbox();
    try {
      expect(barrierHand(m.dir, m.self, m.x)(m.attempt)).toEqual({ ok: false, reason: "the fleet isn't idle" });
      expect(m.fm.updateBarrier).toBeNull();
      expect(barrierHand(m.dir, m.self, { ...m.x, manual: true })(m.attempt)).toEqual({ ok: true });
      expect(m.fm.updateBarrier.barrier.armed()).toBe(true);
      expect(readCurrent(m.dir).state).toBe("open");
    } finally { m.stop(); }
  });
  it("request-context on refuses a manual update as well", () => {
    const m = mailbox({ updateRequestContextOn: () => true });
    try { expect(barrierHand(m.dir, m.self, { ...m.x, manual: true })(m.attempt)).toEqual({ ok: false, reason: "the fleet can't hold for the update (refused)" }); }
    finally { m.stop(); }
  });
});

describe("the updater's short wait", () => {
  function run(answers: (ManualStartAnswer | null)[], over: { stillMine?: () => boolean } = {}) {
    let t = 0, marks = 0;
    const sleeps: number[] = [], logs: string[] = [];
    const done = waitForManualStart({ ask: async () => (answers.length > 1 ? answers.shift()! : answers[0]!), sleep: async ms => { sleeps.push(ms); t += ms; }, now: () => t,
      log: l => logs.push(l), maxMs: MANUAL_START_WAIT_MS, onWait: () => { marks++; }, ...over });
    return { done, sleeps, logs, marks: () => marks, waited: () => sleeps.reduce((a, b) => a + b, 0) };
  }
  it("agents working: goes on at once, with no wait and no record touched", async () => {
    const r = run([{ start: "ready", working: 3 }]);
    expect(await r.done).toEqual({ result: "go-on", working: 3 });
    expect([r.sleeps, r.logs, r.marks()]).toEqual([[], [], 0]);
  });
  it("says why it waits, in the Fleet's language", async () => {
    const said = async (why: "starting" | "reconcile" | "hand-off") => { const r = run([{ start: "soon", why, working: 0 }, { start: "ready", working: 0 }]); await r.done; return r.logs; };
    expect([await said("starting"), await said("reconcile")]).toEqual([["  … The Fleet is still starting. Waiting up to 2 minutes."], ["  … The Fleet is checking its topics. Waiting up to 2 minutes."]]);
    setLocale("zh-TW");
    expect([await said("starting"), await said("reconcile"), await said("hand-off")]).toEqual([["  … Fleet 還在啟動中，最多等 2 分鐘。"],
      ["  … Fleet 正在檢查主題，最多等 2 分鐘。"], ["  … 有一則訊息正在交接，最多等 2 分鐘。"]]);
    expect([interruptedLine(1), interruptedLine(4)]).toEqual(["  ℹ 有 1 個 Agent 正在工作，會停下幾分鐘。更新後，可能需要你請它繼續。", "  ℹ 有 4 個 Agent 正在工作，會停下幾分鐘。更新後，有些可能需要你請它繼續。"]);
  });
  it("two minutes gone: Go back and the update say why in the Fleet's language, and the update's record stays in English", () => {
    const cli = readFileSync(new URL("../src/cli.ts", import.meta.url), "utf8");
    expect(cli).toContain("`  ✗ ${t(NOT_BACK[started.why])}`");
    expect(cli).toMatch(/console\.error\(`  ✗ \$\{t\(NOT_UPDATED\[started\.why\], targetVersion\)\}`\);\s*failUpdateRecord\(`✗ \$\{tForLocale\("en", NOT_UPDATED\[started\.why\], targetVersion\)\}`\);/);
    const words = (locale: "en" | "zh-TW") => [tForLocale(locale, "update.terminal.notUpdatedStarting", "2.5.0"), tForLocale(locale, "update.terminal.notUpdatedTopics", "2.5.0"),
      tForLocale(locale, "update.terminal.notBackStarting"), tForLocale(locale, "update.terminal.notBackTopics")];
    expect(words("en")).toEqual(["Not updated to v2.5.0: the Fleet is still starting. Nothing was changed. Try again in a few minutes.",
      "Not updated to v2.5.0: the Fleet is still checking its topics. Nothing was changed. Try again in a few minutes.",
      "Not gone back: the Fleet is still starting. Nothing was changed. Try again in a few minutes.", "Not gone back: the Fleet is still checking its topics. Nothing was changed. Try again in a few minutes."]);
    expect(words("zh-TW")).toEqual(["沒有更新到 v2.5.0。Fleet 還在啟動中，版本維持不變，請過幾分鐘再試。", "沒有更新到 v2.5.0。Fleet 還在檢查主題，版本維持不變，請過幾分鐘再試。",
      "沒有退回上一版。Fleet 還在啟動中，版本維持不變，請過幾分鐘再試。", "沒有退回上一版。Fleet 還在檢查主題，版本維持不變，請過幾分鐘再試。"]);
  });
  it("a hand-off that ends: goes on then; one that never does: goes on after two minutes", async () => {
    const ends = run([{ start: "soon", why: "hand-off", working: 1 }, { start: "ready", working: 1 }]);
    expect(await ends.done).toEqual({ result: "go-on", working: 1 });
    expect(ends.logs).toEqual(["  … A message is being handed over. Waiting up to 2 minutes."]);
    const never = run([{ start: "soon", why: "hand-off", working: 2 }]);
    expect(await never.done).toEqual({ result: "go-on", working: 2 });
    expect([never.waited(), never.logs.length, never.marks()]).toEqual([120_000, 1, 1]);
  });
  it.each(["starting", "reconcile"] as const)("%s that outlasts two minutes stops it, with that reason", async why => {
    const r = run([{ start: "soon", why, working: 0 }]);
    expect(await r.done).toEqual({ result: "not-ready", why });
    expect(r.waited()).toBe(120_000);
  });
  it("no answer, or a refusal that isn't passing: goes on, and the hold gives the reason", async () => {
    expect(await run([null]).done).toEqual({ result: "go-on", working: 0 });
    expect(await run([{ start: "refused", why: "pin", working: 1 }]).done).toEqual({ result: "go-on", working: 1 });
  });
  it("a restart that replaced its record while it waited stops it", async () => {
    let asks = 0;
    const r = run([{ start: "soon", why: "starting", working: 0 }], { stillMine: () => ++asks < 2 });
    expect(await r.done).toEqual({ result: "superseded" });
  });
});

describe("GET /update/idle?start=manual on the fleet's own listener", () => {
  let fm: any, port = 0, dir = "", snap = snapOf();
  const get = (path: string, headers: Record<string, string> = {}) => new Promise<{ status: number; body: string }>((resolve, reject) => {
    const r = request({ host: "127.0.0.1", port, method: "GET", path, headers: { host: `127.0.0.1:${port}`, ...headers } }, res => {
      let b = ""; res.on("data", c => { b += c; }); res.on("end", () => resolve({ status: res.statusCode ?? 0, body: b }));
    });
    r.on("error", reject); r.end();
  });
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "agend-m5314-fleet-"));
    writeFileSync(join(dir, "fleet.yaml"), `health_port: 0\ninstances:\n  dev:\n    working_directory: ${dir}\n    backend: claude-code\n`);
    fm = new FleetManager(dir);
    const q = () => {}; fm.logger = { info: q, warn: q, error: q, debug: q, trace: q, fatal: q, child: () => fm.logger };
    fm.notifyFleetError = () => true; fm.loadConfig(join(dir, "fleet.yaml"));
    Object.assign(fm, { updateBarrierSnapshot: () => snap, updateBusyNames: () => ["dev", "ops"] });
    fm.initializeWebAuthTokens(); fm.startHealthServer(0);
    await vi.waitFor(() => expect(fm.getDashboardAccess().ready).toBe(true));
    port = (fm.healthServer.address() as { port: number }).port;
  });
  afterAll(async () => { await new Promise<void>(r => fm.healthServer?.close(() => r())); rmSync(dir, { recursive: true, force: true }); });

  it("a busy fleet: ready for a manual update, with the agents it interrupts; busy for an automatic one; no fence raised", async () => {
    const token = fm.getDashboardAccess().token as string;
    snap = snapOf({ agents: [working] });
    expect(await askManualStart(port, token)).toEqual({ start: "ready", working: 2 });
    expect(await askFleetIdle(port, token)).toEqual({ idle: "busy" });
    snap = snapOf({ outboxInFlight: true });
    expect(await askManualStart(port, token)).toEqual({ start: "soon", why: "hand-off", working: 2 });
    expect(fm.updateBarrier ?? null).toBeNull();
  });
  it("the host's token only; a fleet that answers without it, or the older way, is no answer", async () => {
    const none = await get("/update/idle?start=manual");
    expect([401, 403]).toContain(none.status);
    expect(none.body).not.toMatch(/"working"/);
    expect(await askManualStart(port, "wrong")).toBeNull();
    expect(await askManualStart(port, "")).toBeNull();
    const reply = (body: unknown) => (async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch;
    for (const body of [{ idle: "busy" }, { start: "ready" }, { start: "ready", working: -1 }, { start: "soon", working: 1 }, { start: "maybe", working: 1 }]) expect(await askManualStart(port, "t", reply(body)), JSON.stringify(body)).toBeNull();
  });
});

describe("what it says about the agents it interrupts", () => {
  it("the terminal: nothing with none working, one, several", () => {
    expect([interruptedLine(0), interruptedLine(1), interruptedLine(4)]).toEqual([null, "  ℹ 1 agent is working. It stops for a few minutes. You may need to tell it to continue afterwards.",
      "  ℹ 4 agents are working. They stop for a few minutes. Some may need you to tell them to continue afterwards."]);
  });
  it("the chat's progress: until the new version starts, in both languages", () => {
    const text = (stage: string, interrupted?: number) => formatUpdateProgress({ startedAt: 0, pid: 1, progress: { stage, version: "2.4.9", target: { adapterId: "a", chatId: "c", messageId: "m" }, ...(interrupted ? { interrupted } : {}) } } as never, 1000);
    for (const stage of ["preparing", "downloading", "installed", "stopping"]) {
      expect(text(stage, 2)).toMatch(/\n2 agents are working\. They stop for a few minutes\. Some may need you to tell them to continue afterwards\.$/);
      expect(text(stage)).not.toContain("working");
    }
    expect(text("preparing", 1)).toContain("\n1 agent is working.");
    for (const stage of ["starting", "complete", "failed"]) expect(text(stage, 2)).not.toContain("working");
    setLocale("zh-TW");
    expect(text("preparing", 2)).toContain("\n有 2 個 Agent 正在工作，會停下幾分鐘。更新後，有些可能需要你請它繼續。");
  });
});

describe("which updates wait for idle", () => {
  it("the mark is read once and removed, so nothing the updater starts inherits it", () => {
    const env: NodeJS.ProcessEnv = { [UPDATE_WAIT_IDLE_ENV]: "1" };
    expect(takeUpdateLaunch(env)).toEqual({ key: undefined, chat: false, waitIdle: true });
    expect(env).toEqual({});
    expect("waitIdle" in takeUpdateLaunch({ [UPDATE_WAIT_IDLE_ENV]: "0" })).toBe(false);
    expect("waitIdle" in takeUpdateLaunch({})).toBe(false);                             // a typed `agend update`
  });
  it("agend update: only a marked launch waits for idle and arms as one; anything else, and every Go back, is manual", () => {
    const cli = readFileSync(join(__dirname, "..", "src", "cli.ts"), "utf8");
    expect(cli).toContain("const manual = !UPDATE_LAUNCH.waitIdle;");
    expect(cli).toContain('const waited = manual ? "go-on" : await waitForIdleFleetBeforeUpdate(true);');
    expect(cli.match(/await waitForIdleFleetBeforeUpdate\(/g)).toHaveLength(1);
    expect(cli).toContain("cliEntry: canonicalCliEntry(), manual }, {");
    expect(cli).toContain("const interrupted = UPDATE_LAUNCH.waitIdle ? 0 : interruptedSaid ?? await sayInterruptedAgents();");
    // M-5321: said by the update once it goes ahead (beforeHold), never while it may still be refused.
    expect(cli.match(/interruptedLine\(/g)).toHaveLength(2);
    expect(cli).toContain('beforeHold: () => { if (started?.result === "go-on") { interruptedSaid = started.working; started.sayInterrupted?.(); } },');
    expect(cli).toContain("beforeHold: () => started.sayInterrupted?.(),");
    expect(cli.indexOf("const started = await startManualUpdate(false);")).toBeLessThan(cli.indexOf("const r = runGoBackUpdate("));
  });
});
