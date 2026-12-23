/**
 * S-312: `agend update` waits for an idle fleet BEFORE any lock or attempt (design update-transaction-m3770.md §2.3,
 * #4493: an unused `opened` attempt never stays open while the fleet waits). The fleet answers GET /update/idle —
 * read-only, the host's header token only, like /update/preflight — and the updater asks again with a backoff while the
 * fleet is busy or still starting, up to updates.maxIdleWait.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("../src/logger.js", async original => {
  const silent: Record<string, unknown> = new Proxy({}, { get: (_t, key) => (key === "child" ? () => silent : key === "level" ? "silent" : () => {}) });
  return { ...await original<typeof import("../src/logger.js")>(), createLogger: () => silent };
});
import { createServer, request, type Server } from "node:http";
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askFleetIdle, fleetIdleAnswer, updateIdleRequest, waitForIdleFleet, type FleetIdleAnswer } from "../src/update-idle-wait.js";
import { getLocale, setLocale, t } from "../src/locale.js";
import type { BarrierSnapshot } from "../src/update-quiescence.js";
import { cleanupWatchVerdict } from "../src/restart-progress.js";
import { SETTLED_SHOWN_MS, webProgressOf } from "../src/web-update.js";
import { beginFullRestartProgress, beginUpdateProgress, endUpdateWait, holdsUpdateWait, isUpdateInProgress, isUpdateUnderway, markUpdateInProgress, markUpdateWaiting, readUpdateProgress, UPDATE_MARKER_MAX_AGE_MS } from "../src/update-marker.js";

const home = mkdtempSync(join(tmpdir(), "agend-s312-home-"));
process.env.AGEND_HOME = home;
const { FleetManager } = await import("../src/fleet-manager.js");
const { WEB_SESSION_COOKIE } = await import("../src/web-auth.js");
const { tokenEpoch } = await import("../src/web-session.js");

const idleSnap = (o: Partial<BarrierSnapshot> = {}): BarrierSnapshot => ({
  pin: false, inPause: false, startupComplete: true, shuttingDown: false, reconcileInFlight: false, anotherClaim: false,
  scheduleInRun: false, outboxInFlight: false, agents: [{ process: "running", execution: "idle" }], pending: [], ...o,
});

describe("S-312: the fleet's answer", () => {
  it("the barrier's own predicate, with no fence: idle, busy, refused with why (starting included), request-context refused", () => {
    expect(fleetIdleAnswer(idleSnap(), false)).toEqual({ idle: "idle" });
    expect(fleetIdleAnswer(idleSnap({ agents: [{ process: "running", execution: "busy" }] }), false)).toEqual({ idle: "busy" });
    expect(fleetIdleAnswer(idleSnap({ outboxInFlight: true }), false)).toEqual({ idle: "busy" });
    expect(fleetIdleAnswer(idleSnap({ startupComplete: false }), false)).toEqual({ idle: "refused", why: "starting" });
    expect(fleetIdleAnswer(idleSnap({ pin: true }), false)).toEqual({ idle: "refused", why: "pin" });
    expect(fleetIdleAnswer(idleSnap(), true)).toEqual({ idle: "refused", why: "request-context" });
  });

  it("the route's rule: the host's header token only — never a browser session, never the public link, never nobody", () => {
    expect(updateIdleRequest("header-token", false)).toEqual({ ok: true });
    expect(updateIdleRequest("session", false)).toMatchObject({ ok: false, status: 403 });
    expect(updateIdleRequest("header-token", true)).toMatchObject({ ok: false, status: 403 });
    expect(updateIdleRequest(null, false)).toMatchObject({ ok: false, status: 403 });
  });
});

describe("S-312: GET /update/idle on the fleet's own listener", () => {
  let fm: any, port = 0, dir: string, snap = idleSnap();
  const get = (headers: Record<string, string> = {}) => new Promise<{ status: number; body: string }>((resolve, reject) => {
    const r = request({ host: "127.0.0.1", port, method: "GET", path: "/update/idle", headers: { host: `127.0.0.1:${port}`, ...headers } }, res => {
      let b = ""; res.on("data", c => { b += c; }); res.on("end", () => resolve({ status: res.statusCode ?? 0, body: b }));
    });
    r.on("error", reject); r.end();
  });
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "agend-s312-fleet-"));
    writeFileSync(join(dir, "fleet.yaml"), `health_port: 0\ninstances:\n  dev:\n    working_directory: ${dir}\n    backend: claude-code\n`);
    fm = new FleetManager(dir);
    const q = () => {}; fm.logger = { info: q, warn: q, error: q, debug: q, trace: q, fatal: q, child: () => fm.logger };
    fm.notifyFleetError = () => true; fm.loadConfig(join(dir, "fleet.yaml"));
    fm.updateBarrierSnapshot = () => snap;
    fm.initializeWebAuthTokens(); fm.startHealthServer(0);
    await vi.waitFor(() => expect(fm.getDashboardAccess().ready).toBe(true));
    port = (fm.healthServer.address() as { port: number }).port;
    fm.initializeWebSessions?.();
  });
  afterAll(async () => {
    await new Promise<void>(r => fm.healthServer?.close(() => r()));
    rmSync(dir, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true });
  });

  it("an unauthenticated call, a wrong token and an admin browser session are refused, with no answer in the body", async () => {
    for (const r of [await get(), await get({ "X-Agend-Token": "not-the-token" }),
      await get({ cookie: `${WEB_SESSION_COOKIE}=${fm.webSessions.create({ tier: "admin", surface: "local", label: "admin", tokenEpoch: tokenEpoch(fm.getDashboardAccess().token) }).sessionId}` })]) {
      expect([401, 403]).toContain(r.status);
      expect(r.body).not.toMatch(/"idle"\s*:/);
    }
  });

  it("F2: a waiting update holds back no crash alert (isPlannedRestart); once it goes on, it does", () => {
    const now = Date.now();
    expect(markUpdateWaiting(dir, { now, pid: process.pid, untilMs: 3_600_000, create: true })).toBe(true);
    expect(isUpdateInProgress(dir)).toBe(true);
    expect(fm.isPlannedRestart()).toBe(false);
    endUpdateWait(dir, process.pid, "go-on");
    expect(fm.isPlannedRestart()).toBe(true);
    unlinkSync(join(dir, "update-in-progress.json"));
    expect(fm.isPlannedRestart()).toBe(false);
  });

  it("the host's token gets the answer, read now from the fleet's snapshot; asking changes nothing", async () => {
    const token = fm.getDashboardAccess().token as string;
    snap = idleSnap({ agents: [{ process: "running", execution: "busy" }] });
    expect(JSON.parse((await get({ "X-Agend-Token": token })).body)).toEqual({ idle: "busy" });
    snap = idleSnap();
    expect(JSON.parse((await get({ "X-Agend-Token": token })).body)).toEqual({ idle: "idle" });
    expect(fm.updateBarrier ?? null).toBeNull();                  // no barrier attached, no fence
    expect(await askFleetIdle(port, token)).toEqual({ idle: "idle" });
    expect(await askFleetIdle(port, "wrong")).toBeNull();
  });
});

describe("S-312: the updater's wait", () => {
  function fleet(answers: (FleetIdleAnswer | null)[], o: { maxMs: number; firstPollMs?: number; maxPollMs?: number }) {
    let t = 0, asks = 0;
    const sleeps: number[] = [], logs: string[] = [];
    const run = waitForIdleFleet({
      ask: async () => { asks += 1; return answers.length > 1 ? answers.shift()! : answers[0]!; },
      sleep: async ms => { sleeps.push(ms); t += ms; }, now: () => t, log: l => logs.push(l), ...o,
    });
    return { run, sleeps, logs, asks: () => asks };
  }

  it("busy, then still starting, then idle: asks again with a pause doubling to its cap; the waiting line once", async () => {
    const f = fleet([{ idle: "busy" }, { idle: "refused", why: "starting" }, { idle: "busy" }, { idle: "idle" }], { maxMs: 3_600_000, maxPollMs: 3000 });
    expect(await f.run).toBe("idle");
    expect(f.sleeps).toEqual([1000, 2000, 3000]);
    expect(f.logs).toEqual(["  … The fleet is busy. Waiting up to 1 hour for it to be idle."]);
  });

  it("waits through a topic sweep that would refuse the arm, then arms once idle", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agend-update-sweep-"));
    const fm: any = new FleetManager(dir);
    fm.startupComplete = true;
    fm.deliveryPumpRunning = true;
    const attempt = { id: "20261217T061553Z-82418caf", stage: "opened" };
    let finishSweep!: () => void;
    const sweep = new Promise<void>(resolve => { finishSweep = resolve; });
    fm.runTopicCleanup = () => sweep;
    let now = 0;
    try {
      const result = await waitForIdleFleet({
        ask: async () => fm.updateIdleAnswer(), now: () => now, maxMs: 5000, log: () => {},
        sleep: async ms => {
          now += ms;
          if (now === 1000) {
            fm.deliveryPumpRunning = false;
            void fm.scheduleTopicCleanup();
            expect(fm.updateIdleAnswer()).toEqual({ idle: "refused", why: "reconcile" });
            expect(fm.armUpdateBarrier(attempt)).toEqual({ status: "ok", value: "refused" });
            expect(fm.updateBarrier).toBeNull();
          } else {
            finishSweep();
            await fm.topicCleanupInFlight;
          }
        },
      });
      expect(result).toBe("idle");
      expect(now).toBe(3000);
      expect(fm.armUpdateBarrier(attempt)).toEqual({ status: "ok", value: "held" });
    } finally {
      finishSweep();
      fm.setUpdateBarrier(null);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("counts reconciliation against the original wait deadline", async () => {
    const f = fleet([{ idle: "refused", why: "reconcile" }], { maxMs: 1500 });
    expect(await f.run).toBe("timeout");
    expect(f.sleeps).toEqual([1000, 500]);
  });

  it("localizes the wait and both outcomes without changing timeout or supersession", async () => {
    const before = getLocale();
    try {
      for (const locale of ["en", "zh-TW"] as const) {
        setLocale(locale);
        const zh = locale === "zh-TW";
        for (const [maxMs, words] of [[60_000, zh ? "1 分鐘" : "1 minute"], [90 * 60_000, zh ? "90 分鐘" : "90 minutes"],
          [3_600_000, zh ? "1 小時" : "1 hour"], [7_200_000, zh ? "2 小時" : "2 hours"]] as const) {
          const f = fleet([{ idle: "busy" }], { maxMs, firstPollMs: maxMs });
          expect(await f.run).toBe("timeout");
          expect(f.logs).toEqual([zh ? `  … Fleet 忙碌中，正在等它閒下來，最多等 ${words}。` : `  … The fleet is busy. Waiting up to ${words} for it to be idle.`]);
        }
        expect(t("update.terminal.timeout", "2.5.1")).toBe(zh ? "等待時間到了，Fleet 仍在忙碌，這次更新到 v2.5.1 已取消。版本維持不變。"
          : "Not updated to v2.5.1: the fleet isn't idle — nothing was changed.");
        expect(t("update.terminal.replaced")).toBe(zh ? "等待期間有重新啟動或其他更新接手，這次更新已取消。"
          : "Not updated: a restart or another update took over while it waited. Nothing was changed.");
        expect(t("update.terminal.backReplaced")).toBe(zh ? "等待期間有重新啟動或其他更新接手，這次「退回上一版」已取消。"
          : "Not gone back: a restart or another update took over while it waited. Nothing was changed.");
      }
    } finally { setLocale(before); }
  });

  it("always busy: timeout once the wait is spent, never sleeping past it; the line once", async () => {
    const f = fleet([{ idle: "busy" }], { maxMs: 10 * 60_000 });
    expect(await f.run).toBe("timeout");
    expect(f.sleeps.reduce((a, b) => a + b, 0)).toBe(10 * 60_000);
    expect(f.asks()).toBe(1 + 5 + 19);                           // pauses of 1, 2, 4, 8, 16 s, then 30 s (the last one cut short)
    expect(f.logs).toHaveLength(1);
  });

  it("idle at once says nothing; no answer or a refusal that isn't passing goes on as before (the barrier gives its reason)", async () => {
    const idle = fleet([{ idle: "idle" }], { maxMs: 60_000 });
    expect([await idle.run, idle.sleeps, idle.logs]).toEqual(["idle", [], []]);
    for (const a of [null, { idle: "refused", why: "pin" } as const, { idle: "refused", why: "pause" } as const, { idle: "refused", why: "request-context" } as const]) {
      const f = fleet([a], { maxMs: 60_000 });
      expect(await f.run).toBe("asIs");
      expect(f.asks()).toBe(1);
    }
    const once = fleet([{ idle: "busy" }], { maxMs: 0 });
    expect([await once.run, once.asks()]).toEqual(["timeout", 1]);
  });

  it("askFleetIdle: anything but a well-formed 200 is no answer", async () => {
    let reply: { status: number; body: string } = { status: 200, body: "{}" };
    const server: Server = createServer((_req, res) => { res.writeHead(reply.status); res.end(reply.body); });
    await new Promise<void>(r => server.listen(0, "127.0.0.1", () => r()));
    const p = (server.address() as { port: number }).port;
    try {
      for (const [status, body] of [[200, "{}"], [200, "not json"], [200, '{"idle":"maybe"}'], [200, '{"idle":"refused"}'], [403, '{"idle":"idle"}']] as const) {
        reply = { status, body };
        expect(await askFleetIdle(p, "t")).toBeNull();
      }
      reply = { status: 200, body: '{"idle":"refused","why":"starting"}' };
      expect(await askFleetIdle(p, "t")).toEqual({ idle: "refused", why: "starting" });
      expect(await askFleetIdle(p, "")).toBeNull();
    } finally { await new Promise<void>(r => server.close(() => r())); }
    expect(await askFleetIdle(p, "t", fetch, 500)).toBeNull();      // nothing listening
  });
});

describe("S-312 F2: the update's record while it waits", () => {
  const T0 = 1_800_000_000_000, MIN = 60_000, WAITER = 4242, FLEET = 4141;
  const alive = (live: number[]) => (pid: number) => live.includes(pid);
  const scratch = () => { const d = mkdtempSync(join(tmpdir(), "agend-s312-marker-")); return d; };
  const target = { adapterId: "web", chatId: "c", messageId: "m1" };

  it("a fleet launch's record waiting over 15 min: an update for admission, never underway; underway for 15 min once it goes on", () => {
    const d = scratch();
    try {
      expect(beginUpdateProgress(d, target, T0)).toBe(true);           // the fleet's launch record, "preparing"
      expect(markUpdateWaiting(d, { now: T0 + 1000, pid: WAITER, untilMs: 24 * 60 * MIN, create: true })).toBe(true);
      expect(readUpdateProgress(d)?.pid).toBe(process.pid);            // the launch's writer pid is kept
      const live = alive([WAITER]);
      for (const at of [T0 + 5 * MIN, T0 + 20 * MIN, T0 + 10 * 60 * MIN]) {
        expect(isUpdateInProgress(d, at, live), `admission @${(at - T0) / MIN}m`).toBe(true);
        expect(isUpdateUnderway(d, at, live), `underway @${(at - T0) / MIN}m`).toBe(false);
      }
      expect(isUpdateInProgress(d, T0 + 20 * MIN, alive([]))).toBe(false);          // the waiting updater is gone
      expect(isUpdateInProgress(d, T0 + 25 * 60 * MIN, live)).toBe(false);          // past its wait
      // The wait ends at 20 min: the update goes on, its 15 minutes counted from now.
      endUpdateWait(d, WAITER, "go-on", T0 + 20 * MIN);
      expect(readUpdateProgress(d)?.progress.stage).toBe("preparing");
      expect(isUpdateUnderway(d, T0 + 20 * MIN, live)).toBe(true);
      expect(isUpdateUnderway(d, T0 + 34 * MIN, live)).toBe(true);
      expect(isUpdateUnderway(d, T0 + 20 * MIN + UPDATE_MARKER_MAX_AGE_MS, live)).toBe(false);
      markUpdateInProgress(d, T0 + 21 * MIN, WAITER);                   // the updater's own mark keeps that start
      expect(isUpdateUnderway(d, T0 + 34 * MIN, live)).toBe(true);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  it("a typed update's own record: created for the wait (exclusive), removed if the wait times out; a launch's is left for its failed stage", () => {
    const d = scratch();
    try {
      expect(markUpdateWaiting(d, { now: T0, pid: WAITER, untilMs: MIN, create: false })).toBe(false);   // Go back: none made
      expect(isUpdateInProgress(d, T0, alive([WAITER]))).toBe(false);
      expect(markUpdateWaiting(d, { now: T0, pid: WAITER, untilMs: MIN, create: true })).toBe(true);
      expect(isUpdateInProgress(d, T0 + 1000, alive([WAITER]))).toBe(true);
      endUpdateWait(d, WAITER, "timeout", T0 + MIN);
      expect(isUpdateInProgress(d, T0 + MIN, alive([WAITER]))).toBe(false);
      expect(readUpdateProgress(d)).toBeNull();

      beginUpdateProgress(d, target, T0);
      markUpdateWaiting(d, { now: T0, pid: WAITER, untilMs: MIN, create: true });
      endUpdateWait(d, 9999, "timeout", T0 + MIN);                      // not this updater's wait: untouched
      expect(holdsUpdateWait(d, WAITER)).toBe(true);
      endUpdateWait(d, WAITER, "timeout", T0 + MIN);
      expect(holdsUpdateWait(d, WAITER)).toBe(false);
      expect(readUpdateProgress(d)?.progress.target.messageId).toBe("m1");          // the launch's receipt stays
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  it("a full restart while an update waits replaces its record: the wait is no longer held, so the updater stops", () => {
    const d = scratch();
    try {
      beginUpdateProgress(d, target, T0);
      markUpdateWaiting(d, { now: T0, pid: WAITER, untilMs: MIN, create: true });
      expect(isUpdateUnderway(d, T0 + 1000, alive([WAITER, FLEET]))).toBe(false);    // the restart isn't refused
      expect(beginFullRestartProgress(d, { ...target, messageId: "r1" }, T0 + 2000)).toBe(true);
      expect(holdsUpdateWait(d, WAITER)).toBe(false);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  it("F3: after a wait, the receipt is aged from when the update went on — the cleanup watch and the web's settled view", () => {
    const t = { adapterId: "a", chatId: "c", messageId: "m-1" };
    const startedAt = T0, now = T0 + 20 * MIN;
    const marker = (cleanup: "pending" | "done", activeSince?: number) => ({ startedAt, pid: 1, ...(activeSince !== undefined ? { activeSince } : {}),
      progress: { operation: "update", stage: "complete", target: t, cleanup, ...(cleanup === "done" ? { warning: "w", cleanupCommand: "sudo x" } : {}) } }) as never;
    const receipt = { startedAt, messageId: "m-1", operation: "update" } as const;
    expect(cleanupWatchVerdict(marker("pending", now - 2 * MIN), receipt, now)).toEqual({ action: "wait" });
    expect(cleanupWatchVerdict(marker("done", now - 2 * MIN), receipt, now)).toEqual({ action: "append", warning: "w", cleanupCommand: "sudo x" });
    expect(cleanupWatchVerdict(marker("pending", now - 16 * MIN), receipt, now)).toEqual({ action: "release" });
    expect(cleanupWatchVerdict(marker("pending"), receipt, now)).toEqual({ action: "release" });   // no wait: today's rule
    // The web keeps a settled update for a day from when it went on, so a long wait doesn't hide it at once.
    const settled = (activeSince?: number) => ({ startedAt, pid: 1, ...(activeSince !== undefined ? { activeSince } : {}), progress: { operation: "update", stage: "failed", target: t } }) as never;
    const late = T0 + SETTLED_SHOWN_MS + MIN;
    expect(webProgressOf(settled(late - 5 * MIN), late)).toMatchObject({ stage: "failed", started_at: startedAt });
    expect(webProgressOf(settled(), late)).toBeNull();
  });

  it("the wait marks the record once, at the first busy answer; a replaced record stops the wait", async () => {
    let t = 0, marks = 0, mine = true;
    const answers: FleetIdleAnswer[] = [{ idle: "busy" }, { idle: "busy" }, { idle: "busy" }, { idle: "idle" }];
    const d = { ask: async () => answers.shift()!, sleep: async (ms: number) => { t += ms; }, now: () => t, log: () => {}, maxMs: 3_600_000,
      onWait: () => { marks += 1; }, stillMine: () => mine };
    expect(await waitForIdleFleet(d)).toBe("idle");
    expect(marks).toBe(1);
    expect(await waitForIdleFleet({ ...d, ask: async () => ({ idle: "idle" }) })).toBe("idle");
    expect(marks).toBe(1);                                             // idle at once: nothing marked
    const busy = { ...d, ask: async () => { if (marks >= 2) mine = false; return { idle: "busy" } as FleetIdleAnswer; } };
    expect(await waitForIdleFleet(busy)).toBe("superseded");
    expect(marks).toBe(2);
  });
});

describe("S-312: agend update waits before any lock or attempt (M-5314: an idle or automatic one for idle, a manual one for a moment)", () => {
  const cli = readFileSync(join(__dirname, "..", "src", "cli.ts"), "utf8");
  it("the wait comes before runTransactionUpdate and runGoBackUpdate, and a timeout returns before either", () => {
    const tx = cli.indexOf("const r = runTransactionUpdate("), goBack = cli.indexOf("const r = runGoBackUpdate(");
    const waits = [...cli.matchAll(/await startManualUpdate\((true|false)\)/g)].map(m => m.index!);
    expect(waits).toHaveLength(2);
    expect(cli.indexOf("await waitForIdleFleetBeforeUpdate(true)")).toBeGreaterThan(goBack);
    expect(cli.indexOf("await waitForIdleFleetBeforeUpdate(true)")).toBeLessThan(cli.indexOf("markUpdateInProgress(DATA_DIR, Date.now(), process.pid, { writerBound: true });"));
    expect(waits.some(i => i < goBack && goBack - i < 800)).toBe(true);
    expect(waits.some(i => i < tx && tx - i < 2500)).toBe(true);
    // F2: the update's own "in progress" mark comes after the wait, never before it.
    // Prism #5177: written once the transaction holds the home lock (its homeHeld hook, an argument of runTransactionUpdate).
    const mark = cli.indexOf("homeHeld: () => markOwnUpdate({ writerBound: true }),");
    expect(waits.some(i => i < tx && tx < mark)).toBe(true);
    // Crash alerts and a full restart defer only to an update past its wait.
    const fm = readFileSync(join(__dirname, "..", "src", "fleet-manager.ts"), "utf8");
    expect(fm).toMatch(/isPlannedRestart\(\): boolean \{[\s\S]{0,200}return this\.shuttingDown \|\| isUpdateUnderway\(this\.dataDir\);/);
    expect(fm).toMatch(/if \(this\.shuttingDown \|\| isUpdateUnderway\(this\.dataDir\)\) \{\n\s*this\.logger\.warn\(\{ adapterId: target\.adapterId \}, "Full restart refused because another planned restart is active"\);/);
    expect(fm).toContain('["installed", "stopping", "starting"].includes(progress.stage) : isUpdateUnderway(this.dataDir);');
    expect(cli).toContain('t("update.terminal.timeout", targetVersion)');
    expect(cli).toContain('t("update.terminal.replaced")');
    expect(cli).toContain('t("update.terminal.backReplaced")');
  });
});
