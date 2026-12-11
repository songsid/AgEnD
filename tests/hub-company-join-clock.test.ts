/**
 * A Fleet whose clock is off from the Hub's. The Hub stamps its own time on every join answer (X-AgEnD-Hub-Time), and the
 * Fleet judges the challenge's 30 s window — and the Hub's member certificate dates — in the Hub's time: up to a minute off
 * either way (and any amount within 5 minutes), a company join completes. Before, 0.2 s behind already held the attempt
 * "stale" (「目前無法確認結果」). Past 5 minutes it is refused with how far and which way, before any sign-in. Every Hub
 * request line in the join step log carries the measured offset (clockOffsetMs).
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
const dc = vi.hoisted(() => ({ port: 0 }));
vi.mock("node:tls", async original => {
  const real = await original<typeof import("node:tls")>();
  return { ...real, connect: (options: import("node:tls").ConnectionOptions, callback?: () => void) => real.connect({ ...options,
    ...(options.host === "127.0.0.1" && options.port === 636 ? { port: dc.port } : {}),
    ...(options.host === "hub.example.test" ? { host: "127.0.0.1" } : {}) }, callback) };
});
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:https";
import type { AddressInfo, LookupFunction } from "node:net";
import { companyJoinRig } from "./support/hub-company-join-rig.js";
import { CompanyJoinController } from "../src/hub/join/local.js";
import { CompanyJoinClient, CompanyJoinClockError } from "../src/hub/join/client.js";
import { pkceChallenge } from "../src/hub/join/protocol.js";
import { MEMBER_COMPONENTS } from "../src/hub/runtime.js";
import { sha256 } from "../src/hub/identity.js";
import { hubTimeOf } from "../src/hub/clock.js";
import { handleSettingsRequest } from "../src/settings-api.js";
import { createSettingsReplay } from "../src/settings-request-capability.js";
import { SettingsExecution } from "../src/settings-transaction.js";
import { SettingsHttpConfirmation } from "../src/settings-http-confirmation.js";
import { SettingsConfirmationStore } from "../src/settings-confirmation.js";
import { EventEmitter } from "node:events";

const cleanup: Array<() => void | Promise<void>> = [];
beforeAll(async () => { await Promise.all([MEMBER_COMPONENTS.execution!(), MEMBER_COMPONENTS.exposures!()]); });
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); vi.restoreAllMocks(); });
const lookup: LookupFunction = (_host, options, callback) => options.all
  ? (callback as unknown as (error: null, addresses: { address: string; family: number }[]) => void)(null, [{ address: "127.0.0.1", family: 4 }])
  : callback(null, "127.0.0.1", 4);
const MIN = 60_000;

async function hub(now?: () => number) {
  const r = await companyJoinRig(port => { dc.port = port; }, { now }); cleanup.push(r.close);
  const admin = await r.signIn("alice"); await r.enable(admin);
  expect((await r.call(admin, "PUT", "/hub/v1/admin/company-join", { enabled: true, expectedRevision: 1 })).status).toBe(200);
  return r;
}
type Rig = Awaited<ReturnType<typeof hub>>;
function fleet(r: Rig, skew: number | (() => number)) {
  const home = mkdtempSync(join(tmpdir(), "company-join-clock-")); chmodSync(home, 0o700);
  cleanup.push(() => rmSync(home, { recursive: true, force: true }));
  let enabled = false;
  const now = () => Date.now() + (typeof skew === "number" ? skew : skew()), lines: Array<{ event: string; fields: Record<string, unknown> }> = [];
  const session = { ownerKey: {}, sessionId: "b".repeat(64), authorityEpoch: 1, hostHere: true, current: () => true };
  const controller: CompanyJoinController = new CompanyJoinController({ home, schedule: false, now, log: (event, fields) => { lines.push({ event, fields }); },
    client: new CompanyJoinClient({ ca: readFileSync(r.certs.caCert), lookup, now, trace: entry => controller.traced(entry) }),
    snapshot: () => ({ membership: enabled, binding: existsSync(join(home, "hub-member/state.json")) ? sha256(readFileSync(join(home, "hub-member/state.json"))) : null }),
    enableMembership: (current, accept) => { if (!current()) throw Error("lost"); enabled = true; accept(); }, activate: () => {}, link: () => "offline" });
  cleanup.push(() => controller.close());
  return { controller, session, lines, authority: { session, confirmedCurrent: () => true } };
}
const startInput = (r: Rig) => ({ address: r.webOrigin, label: "Fleet", fleetOrigin: "http://127.0.0.1:4444" });

describe("a Fleet clock off from the Hub's: the join judges the Hub's windows in the Hub's time", () => {
  it.each([[-60_000, "carol"], [60_000, "alice"], [-200, "carol"], [-5_000, "carol"]] as const)(
    "%i ms off: the lookup says the offset, Start reaches the Hub sign-in, the sign-in completes the join, and every request line says the offset", async (skew, person) => {
      const r = await hub(), f = fleet(r, skew);
      const probe = await f.controller.probe({ address: r.webOrigin, fleetOrigin: "http://127.0.0.1:4444" }, f.session);
      expect(probe).toMatchObject({ ok: true, companyJoin: true });
      expect(Math.abs((probe as { clockOffsetMs: number }).clockOffsetMs + skew)).toBeLessThan(1_000);
      const pending = await f.controller.start(startInput(r), f.authority);
      expect(pending).toMatchObject({ state: "awaiting-sign-in", reason: null });
      const bridge = f.controller.bridge(pending.operationId, f.session);
      const opened = await r.call(null, "POST", "/hub/join/open", new URLSearchParams({ requestId: bridge.requestId, state: bridge.state }).toString(),
        { "Content-Type": "application/x-www-form-urlencoded", Origin: "http://127.0.0.1:4444" });
      const browser = await r.signIn(person); browser.cookie += "; " + opened.cookie;
      expect((await r.call(browser, "POST", "/hub/v1/join/approve", { requestId: bridge.requestId })).status).toBe(200);
      expect(await f.controller.status(pending.operationId, f.session)).toMatchObject({ state: "saved", issued: true });
      const requests = f.lines.filter(l => l.event === "request");
      expect(requests.map(l => l.fields.request)).toEqual(expect.arrayContaining(["metadata", "push.challenge", "push", "status", "redeem"]));
      for (const l of requests) {
        expect(l.fields.result, String(l.fields.request)).toBe("ok");
        expect(Math.abs(Number(l.fields.clockOffsetMs) + skew), String(l.fields.request)).toBeLessThan(1_000);
      }
    }, 30_000);

  it("finishes a skewed Fleet's first redeem after the former one-minute deadline", async () => {
    let elapsed = 0;
    const r = await hub(() => Date.now() + elapsed), f = fleet(r, () => elapsed - 2_500);
    const pending = await f.controller.start(startInput(r), f.authority);
    const bridge = f.controller.bridge(pending.operationId, f.session);
    const opened = await r.call(null, "POST", "/hub/join/open", new URLSearchParams({ requestId: bridge.requestId, state: bridge.state }).toString(),
      { "Content-Type": "application/x-www-form-urlencoded", Origin: startInput(r).fleetOrigin });
    expect(opened.status).toBe(303);
    const browser = await r.signIn("carol"); browser.cookie += "; " + opened.cookie;
    expect((await r.call(browser, "POST", "/hub/v1/join/approve", { requestId: bridge.requestId })).status).toBe(200);
    elapsed = 75_000;
    expect(await f.controller.status(pending.operationId, f.session)).toMatchObject({ state: "saved", issued: true });
    expect(f.lines.some(l => l.event === "request" && l.fields.request === "redeem" && l.fields.result === "ok")).toBe(true);
  }, 30_000);

  it.each([[-6 * MIN, "behind"], [6 * MIN, "ahead"]] as const)("%i ms off (past 5 minutes): the lookup says so before any sign-in, and Start is refused as the clock", async (skew, way) => {
    const r = await hub(), f = fleet(r, skew);
    const probe = await f.controller.probe({ address: r.webOrigin, fleetOrigin: "http://127.0.0.1:4444" }, f.session) as { ok: false; reason: string; clockOffsetMs: number };
    expect(probe).toMatchObject({ ok: false, reason: "clock" });
    expect(Math.abs(probe.clockOffsetMs + skew)).toBeLessThan(1_000);
    const refused = await f.controller.start(startInput(r), f.authority).then(() => null, (error: unknown) => error);
    expect(refused).toBeInstanceOf(CompanyJoinClockError);
    expect((refused as CompanyJoinClockError).reason).toBe(`clock-${way}-360`);
    expect(f.lines.map(l => l.fields.request)).not.toContain("push.challenge");                    // nothing reached the member port
  }, 30_000);

  it("#4987 F1: a clock that jumps after the push holds the attempt as the clock with Recover; corrected, Recover completes the join", async () => {
    const r = await hub(); let skew = 0;
    const f = fleet(r, () => skew);
    const pending = await f.controller.start(startInput(r), f.authority);
    expect(pending).toMatchObject({ state: "awaiting-sign-in", reason: null });
    skew = -6 * MIN;                                                    // WSL after sleep: 6 minutes behind, the Hub holds the request
    expect(await f.controller.status(pending.operationId, f.session)).toMatchObject({ state: "held", reason: "clock-behind-360-recover" });
    skew = 0;                                                           // sudo hwclock -s
    expect(await f.controller.resume(pending.operationId, f.authority)).toMatchObject({ state: "awaiting-sign-in", operationId: pending.operationId });
    const bridge = f.controller.bridge(pending.operationId, f.session);
    const opened = await r.call(null, "POST", "/hub/join/open", new URLSearchParams({ requestId: bridge.requestId, state: bridge.state }).toString(),
      { "Content-Type": "application/x-www-form-urlencoded", Origin: "http://127.0.0.1:4444" });
    const carol = await r.signIn("carol"); carol.cookie += "; " + opened.cookie;
    expect((await r.call(carol, "POST", "/hub/v1/join/approve", { requestId: bridge.requestId })).status).toBe(200);
    await vi.waitFor(async () => expect(await f.controller.status(pending.operationId, f.session)).toMatchObject({ state: "saved", issued: true }), { timeout: 10_000, interval: 500 });
  }, 30_000);

  it.each([[360_400, "clock-behind-360"], [-301_600, "clock-ahead-302"]] as const)("#4987 F2: the Start route answers a clock refusal (%i ms) with its clock code, not stale", async (offsetMs, code) => {
    const start = vi.fn(async () => { throw new CompanyJoinClockError(offsetMs); });
    const execution = new SettingsExecution({ current: () => true, snapshot: () => null });
    const session = { ownerKey: {}, sessionId: "s".repeat(64), authorityEpoch: 1, hostHere: true, current: () => true, fleetOrigin: "http://127.0.0.1:4444" };
    const path = "/api/hub/member/company-join/start";
    const req = createSettingsReplay({ method: "POST", url: path, binding: "owner", localAdmin: () => true, localSession: session, confirmedCurrent: () => true,
      body: Buffer.from(JSON.stringify({ address: "https://hub.example.test", label: "Fleet", handoffId: randomUUID() })) }, execution);
    const ctx: any = { logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }, webToken: "fixture-token", webSessions: null,
      fleetConfig: { defaults: {}, instances: {} }, getRawFleetConfig: () => ({}), hubCompanyJoin: async () => ({ start, display: () => null }),
      hubMemberPairing: () => ({}), hubCompanySession: () => session };
    const answer = await new Promise<{ status: number; body: any }>(resolve => {
      let status = 0;
      const res: any = { writeHead(n: number) { status = n; }, setHeader() {}, end(text: string) { resolve({ status, body: JSON.parse(text) }); } };
      expect(handleSettingsRequest(req, res, new URL(path, "http://127.0.0.1"), ctx)).toBe(true);
    });
    execution.close();
    expect(start).toHaveBeenCalledOnce();
    expect(answer).toEqual({ status: 409, body: { ok: false, error: code } });
  });

  it("#4987 F2: through the confirmation gate, the held Start's outcome detail keeps the clock code with its digits", async () => {
    const store = new SettingsConfirmationStore({ audit: vi.fn(), notify: vi.fn() }); cleanup.push(() => store.close());
    const session = { ownerKey: {}, sessionId: "a".repeat(64), authorityEpoch: 1, hostHere: true, current: () => true };
    const gate = new SettingsHttpConfirmation(store, { principal: () => ({ id: session.sessionId, label: "Host", source: "web_session", current: () => true, localAdmin: () => true, localSession: session }),
      baseline: async () => ({ config: { defaults: {}, instances: {} } as any, classic: {}, fingerprint: "unchanged" }), snapshot: () => "constant", directCompanyJoin: true,
      companyJoinPolicy: () => true, totp: { state: () => "ready", confirm: () => ({ error: "wrong" }) }, selfConfirm: vi.fn(() => null) } as any);
    const req = new EventEmitter() as any; req.method = "POST"; req.url = "/api/hub/member/company-join/start"; req.headers = { cookie: "private", "idempotency-key": "clock-start" }; req.destroy = () => {};
    const first = await new Promise<any>(resolve => {
      const res = { destroyed: false, headersSent: false, setHeader: vi.fn(), writeHead() { this.headersSent = true; }, end(text: string) { resolve(JSON.parse(text)); } } as any;
      gate.handle(req, res, new URL(req.url, "http://127.0.0.1:4444"), (_replay, output) => { output.writeHead(409); output.end(JSON.stringify({ ok: false, error: "clock-behind-312" })); return true; });
      queueMicrotask(() => { req.emit("data", Buffer.from(JSON.stringify({ address: "https://hub.example.test", label: "My Fleet" }))); req.emit("end"); });
    });
    await vi.waitFor(() => expect(store.get(first.pending_change.id, session.sessionId)?.outcome).toMatchObject({ detail: "apply_rejected: clock-behind-312" }));
  });

  it("the clock reason: whole seconds, the way it is off", () => {
    expect(new CompanyJoinClockError(312_400).reason).toBe("clock-behind-312");
    expect(new CompanyJoinClockError(-301_600).reason).toBe("clock-ahead-302");
    expect(new CompanyJoinClockError(-301_600)).toMatchObject({ name: "CompanyJoinClockError", code: "stale" });
  });

  it("the Hub's time in an answer: its own header (exact) before the Date header (whole seconds); neither, none", () => {
    expect(hubTimeOf({ "x-agend-hub-time": "1700000000123", date: "Tue, 14 Nov 2023 22:13:20 GMT" })).toEqual({ at: 1_700_000_000_123, exact: true });
    expect(hubTimeOf({ date: "Tue, 14 Nov 2023 22:13:20 GMT" })).toEqual({ at: 1_700_000_000_000, exact: false });
    expect(hubTimeOf({ "x-agend-hub-time": "soon", date: "Tue, 14 Nov 2023 22:13:20 GMT" })).toEqual({ at: 1_700_000_000_000, exact: false });
    expect(hubTimeOf({})).toBeUndefined();
  });

  describe("the challenge window still holds, in the Hub's time", () => {
    type Answer = { hubTime?: number; date?: number; expiresAt: number };
    async function member(r: Rig, answer: (now: number) => Answer) {
      const key = { key: readFileSync(join(r.home, "hub/keys/tls-key.pem")), cert: readFileSync(join(r.home, "hub/keys/tls-cert.pem")) };
      const reached: string[] = [];
      const server: Server = createServer(key, (q, s) => {
        const a = answer(Date.now()); reached.push(String(q.url));
        if (q.url !== "/hub/v1/join/challenge") { s.writeHead(200, { "Content-Type": "application/json" }); s.end(JSON.stringify({ reached: true })); return; }
        s.sendDate = a.date !== undefined;
        s.writeHead(200, { "Content-Type": "application/json", ...(a.date !== undefined ? { Date: new Date(a.date).toUTCString() } : {}),
          ...(a.hubTime !== undefined ? { "X-AgEnD-Hub-Time": String(a.hubTime) } : {}) });
        s.end(JSON.stringify({ nonce: randomBytes(32).toString("hex"), expiresAt: a.expiresAt }));
      });
      await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
      cleanup.push(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
      const client = new CompanyJoinClient({ ca: readFileSync(r.certs.caCert), lookup });
      const metadata = await client.discover(r.webOrigin, () => true);
      const k = generateKeyPairSync("ed25519");
      const binding = { hub: { ...metadata.hub, memberOrigin: `https://hub.example.test:${(server.address() as AddressInfo).port}` }, publicKey: k.publicKey.export({ type: "spki", format: "pem" }).toString(),
        fleetOrigin: "http://127.0.0.1:4444", requestId: randomUUID(), operationId: randomUUID(), fleetId: randomUUID(), verifierS256: pkceChallenge(randomBytes(32).toString("base64url")) };
      return { reached, command: () => new CompanyJoinClient({ lookup }).command(binding, "status", {}, k.privateKey, () => true) };
    }
    it.each([
      ["already expired at the Hub's time", (now: number) => ({ hubTime: now + MIN, expiresAt: now + MIN - 1 })],
      ["living longer than 30 s at the Hub's time", (now: number) => ({ hubTime: now - MIN, expiresAt: now - MIN + 30_500 })],
      ["(Date header only) already expired at the Hub's time", (now: number) => ({ date: now - MIN, expiresAt: now - MIN - 2_000 })],
      ["(Date header only) living longer than 31 s at the Hub's time", (now: number) => ({ date: now + MIN, expiresAt: now + MIN + 33_000 })],
      ["(no Hub time) living longer than 30 s by this computer's clock", (now: number) => ({ expiresAt: now + 45_000 })],
    ] as const)("refused: a challenge %s", async (_n, answer) => {
      const r = await hub(), m = await member(r, answer);
      await expect(m.command()).rejects.toMatchObject({ code: "stale" });
      expect(m.reached).toEqual(["/hub/v1/join/challenge"]);
    });
    it.each([
      ["the Hub's own time, a minute ahead (its header before a Date header 10 minutes off)", (now: number) => ({ hubTime: now + MIN, date: now - 10 * MIN, expiresAt: now + MIN + 30_000 })],
      ["the Hub's own time, a minute behind", (now: number) => ({ hubTime: now - MIN, expiresAt: now - MIN + 30_000 })],
      ["an older Hub's Date header, a minute behind", (now: number) => ({ date: now - MIN, expiresAt: now - MIN + 29_000 })],
      // The Date header is whole seconds: a challenge 30.5 s from a whole-second Hub time is within the window plus that rounding.
      ["an older Hub's Date header, 30.5 s from its whole-second time", (now: number) => { const at = Math.floor((now - MIN) / 1000) * 1000; return { date: at, expiresAt: at + 30_500 }; }],
    ] as const)("taken: a fresh challenge by %s", async (_n, answer) => {
      const r = await hub(), m = await member(r, answer);
      await expect(m.command()).resolves.toEqual({ reached: true });
    });
    it("a challenge from a Hub whose clock is past 5 minutes off is refused as the clock, before any proof is sent", async () => {
      const r = await hub(), m = await member(r, now => ({ hubTime: now + 6 * MIN, expiresAt: now + 6 * MIN + 30_000 }));
      const refused = await m.command().then(() => null, (error: unknown) => error);
      expect(refused).toBeInstanceOf(CompanyJoinClockError);
      expect((refused as CompanyJoinClockError).reason).toBe("clock-behind-360");
      expect(m.reached).toEqual(["/hub/v1/join/challenge"]);
    });
  });
});
