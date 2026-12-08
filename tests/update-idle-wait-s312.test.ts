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
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askFleetIdle, fleetIdleAnswer, updateIdleRequest, waitForIdleFleet, type FleetIdleAnswer } from "../src/update-idle-wait.js";
import type { BarrierSnapshot } from "../src/update-quiescence.js";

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

describe("S-312: agend update waits before any lock or attempt — every launch, the Go back too", () => {
  const cli = readFileSync(join(__dirname, "..", "src", "cli.ts"), "utf8");
  it("the wait comes before runTransactionUpdate and runGoBackUpdate, and a timeout returns before either", () => {
    const wait = "await waitForIdleFleetBeforeUpdate()";
    const tx = cli.indexOf("const r = runTransactionUpdate("), goBack = cli.indexOf("const r = runGoBackUpdate(");
    const waits = [...cli.matchAll(/await waitForIdleFleetBeforeUpdate\(\) === "timeout"/g)].map(m => m.index!);
    expect(waits).toHaveLength(2);
    expect(waits.some(i => i < goBack && goBack - i < 400)).toBe(true);
    expect(waits.some(i => i < tx && tx - i < 1200)).toBe(true);
    expect(cli).toContain(wait);
    expect(cli).toContain("`  ✗ Not updated to v${targetVersion}: the fleet isn't idle — nothing was changed.`");
  });
});
