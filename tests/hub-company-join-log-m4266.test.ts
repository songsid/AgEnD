/** M-4266: every step of a company join is one Fleet log line keyed by its operation id; the Hub logs what it refuses; no secret, body or person in either. */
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
import { createServer as tcpServer, type AddressInfo, type LookupFunction, type Server } from "node:net";
import { createServer as httpsServer } from "node:https";
import { companyJoinRig } from "./support/hub-company-join-rig.js";
import { CompanyJoinController } from "../src/hub/join/local.js";
import { CompanyJoinClient, type CompanyJoinRequestTrace } from "../src/hub/join/client.js";
import { readLocalJoin } from "../src/hub/join/local-journal.js";
import { pkceChallenge } from "../src/hub/join/protocol.js";
import { HubMemberProfileStore } from "../src/hub/profile.js";
import { currentBinding } from "../src/hub/member/pairing-api.js";
import { MEMBER_COMPONENTS } from "../src/hub/runtime.js";
import { sha256 } from "../src/hub/identity.js";
import { HubProtocolError } from "../src/hub/validation.js";
import { EventEmitter } from "node:events";
import { handleSettingsRequest, logJoinRoute } from "../src/settings-api.js";
import { CompanyJoinRemoteError } from "../src/hub/join/client.js";
import { SettingsHttpConfirmation } from "../src/settings-http-confirmation.js";
import { SettingsConfirmationStore } from "../src/settings-confirmation.js";

const cleanup: Array<() => void | Promise<void>> = [];
beforeAll(async () => { await Promise.all([MEMBER_COMPONENTS.execution!(), MEMBER_COMPONENTS.exposures!()]); });
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); vi.restoreAllMocks(); });
const lookup: LookupFunction = (_host, options, callback) => options.all
  ? (callback as unknown as (error: null, addresses: { address: string; family: number }[]) => void)(null, [{ address: "127.0.0.1", family: 4 }])
  : callback(null, "127.0.0.1", 4);
type HubLine = { level: string; message: string; meta?: Record<string, unknown> };

async function hub(hubLines: HubLine[] = []) {
  const r = await companyJoinRig(port => { dc.port = port; }, { log: (level, message, meta) => { hubLines.push({ level, message, meta }); } }); cleanup.push(r.close);
  const admin = await r.signIn("alice"); await r.enable(admin);
  expect((await r.call(admin, "PUT", "/hub/v1/admin/company-join", { enabled: true, expectedRevision: 1 })).status).toBe(200);
  return r;
}
/** A Fleet controller over the real transport, its log lines collected as daemon.log would get them. */
function fleet(r: Awaited<ReturnType<typeof hub>>, now?: () => number) {
  const home = mkdtempSync(join(tmpdir(), "company-join-log-")); chmodSync(home, 0o700);
  cleanup.push(() => rmSync(home, { recursive: true, force: true }));
  const lines: Array<[string, Record<string, unknown>]> = [];
  let enabled = false, controller!: CompanyJoinController;
  const session = { ownerKey: {}, sessionId: "b".repeat(64), authorityEpoch: 1, hostHere: true, current: () => true };
  controller = new CompanyJoinController({ home, schedule: false, ...(now ? { now } : {}),
    client: new CompanyJoinClient({ ca: readFileSync(r.certs.caCert), lookup, trace: entry => controller.traced(entry) }),
    log: (event, fields) => { lines.push([event, fields]); },
    snapshot: () => ({ membership: enabled, binding: existsSync(join(home, "hub-member/state.json")) ? sha256(readFileSync(join(home, "hub-member/state.json"))) : null }),
    enableMembership: (current, accept) => { if (!current()) throw Error("Lost fixture authority"); enabled = true; accept(); },
    activate: () => {}, link: () => "offline" });
  cleanup.push(() => controller.close());
  return { home, lines, controller, session, authority: { session, confirmedCurrent: () => true } };
}
const requests = (lines: Array<[string, Record<string, unknown>]>) => lines.filter(([e]) => e === "request").map(([, f]) => f);
const SAFE = /^[A-Za-z0-9_.:[\]/+-]{1,64}$/;

describe("M-4266 the Fleet's join log", () => {
  it("a join's every step is one line keyed by its operation id; no key, token, verifier, label, body or person in the Fleet or Hub log", async () => {
    const hubLines: HubLine[] = [], r = await hub(hubLines), f = fleet(r);
    const pending = await f.controller.start({ address: r.webOrigin, label: "Clean Fleet", fleetOrigin: "http://127.0.0.1:4444" }, f.authority);
    const id = pending.operationId;
    const bridge = f.controller.bridge(id, f.session);
    const opened = await r.call(null, "POST", "/hub/join/open", new URLSearchParams({ requestId: bridge.requestId, state: bridge.state }).toString(),
      { "Content-Type": "application/x-www-form-urlencoded", Origin: "http://127.0.0.1:4444" });
    const carol = await r.signIn("carol"); carol.cookie += "; " + opened.cookie;
    expect((await r.call(carol, "POST", "/hub/v1/join/approve", { requestId: bridge.requestId })).status).toBe(200);
    expect(await f.controller.status(id, f.session)).toMatchObject({ state: "saved", issued: true });

    expect(f.lines.map(([e]) => e)).toEqual(expect.arrayContaining(["request", "start", "status", "redeem", "saved"]));
    expect(f.lines.find(([e]) => e === "start")![1]).toEqual({ operationId: id, via: "start", outcome: "accepted", state: "awaiting-sign-in", reason: null });
    // Every line is this attempt's.
    for (const [, fields] of f.lines) expect(fields.operationId).toBe(id);
    // Each Hub request: which, where, how far, how long, and how it ended.
    const member = new URL(r.memberOrigin), web = new URL(r.webOrigin);
    expect(requests(f.lines).map(t => t.request)).toEqual(["metadata", "push.challenge", "push", "status.challenge", "status", "redeem.challenge", "redeem", "ack.challenge", "ack"]);
    for (const t of requests(f.lines)) {
      const at = t.request === "metadata" ? web : member;
      expect(t).toMatchObject({ host: "hub.example.test", port: Number(at.port), ip: "127.0.0.1", result: "ok", status: 200, contentType: "application/json", phase: "body" });
      expect(t.ms).toEqual(expect.any(Number)); expect(Math.abs(t.clockOffsetMs as number)).toBeLessThanOrEqual(2_000);
    }
    expect(f.lines.filter(([e]) => e === "status").map(([, s]) => s.state)).toEqual(["identity-approved"]);

    // Nothing secret, no body and no person: only words, numbers, host names and addresses.
    const journal = readLocalJoin(f.home, id), hubId = currentBinding(f.home)!.hubId;
    const profile = new HubMemberProfileStore(f.home, hubId).readProfile();
    const text = JSON.stringify(f.lines) + JSON.stringify(hubLines);
    const secrets = [journal.privateKey.split("\n")[1]!, journal.verifier, journal.browserState, journal.binding.verifierS256, journal.binding.publicKey.split("\n")[1]!,
      profile.credential, sha256(profile.credential), bridge.state, "Clean Fleet", "carol", "Carol", "Dummy-carol", profile.owner.objectId, "@", "BEGIN", "proof", "nonce"];
    for (const secret of secrets) expect(text, secret).not.toContain(secret);
    for (const [, fields] of f.lines) for (const value of Object.values(fields)) if (typeof value === "string") expect(value).toMatch(SAFE);
  });

  it("cancel, a resume past the deadline and an expired attempt each say so, with the same operation id", async () => {
    let skew = 0;
    const r = await hub(), f = fleet(r, () => Date.now() + skew);
    const first = await f.controller.start({ address: r.webOrigin, label: "Fleet", fleetOrigin: "http://127.0.0.1:4444" }, f.authority);
    await f.controller.cancel(first.operationId, f.session);
    expect(f.lines.find(([e]) => e === "cancel")![1]).toEqual({ operationId: first.operationId, outcome: "cancelled", remote: "ended", issued: false });
    expect(requests(f.lines).filter(t => String(t.request).startsWith("cancel")).map(t => [t.request, t.result])).toEqual([["cancel.challenge", "ok"], ["cancel", "ok"]]);

    const second = await f.controller.start({ address: r.webOrigin, label: "Fleet", fleetOrigin: "http://127.0.0.1:4444" }, f.authority);
    skew = 600_001;
    await f.controller.status(second.operationId, f.session);
    expect(f.lines.find(([e, x]) => e === "expired" && x.operationId === second.operationId)![1]).toMatchObject({ reason: "expired", stage: "held" });
    await expect(f.controller.resume(second.operationId, f.authority)).rejects.toMatchObject({ code: "expired" });
    expect(f.lines.at(-1)).toEqual(["expired", { operationId: second.operationId, via: "resume", outcome: "refused", code: "expired" }]);
  });

  it("a Start refused before its journal is logged refused with its code, keyed by the id its requests used", async () => {
    const r = await hub(), f = fleet(r);
    await expect(f.controller.start({ address: r.webOrigin, label: "Fleet", fleetOrigin: "https://hub.example.test:4444" }, f.authority)).rejects.toThrow();
    expect(f.lines).toEqual([["start", { operationId: expect.any(String), via: "start", outcome: "refused", code: "separate-hostnames" }]]);
  });
});

describe("M-4266 each failing Hub request names where and why", () => {
  async function member(r: Awaited<ReturnType<typeof hub>>, memberOrigin: string, over: Record<string, unknown> = {}) {
    const traces: CompanyJoinRequestTrace[] = [];
    const client = new CompanyJoinClient({ ca: readFileSync(r.certs.caCert), lookup, trace: t => traces.push(t) });
    const metadata = await client.discover(r.webOrigin, () => true); traces.length = 0;
    const key = generateKeyPairSync("ed25519");
    const binding = { hub: { ...metadata.hub, memberOrigin, ...over }, publicKey: key.publicKey.export({ type: "spki", format: "pem" }).toString(),
      fleetOrigin: "http://127.0.0.1:4444", requestId: randomUUID(), operationId: randomUUID(), fleetId: randomUUID(), verifierS256: pkceChallenge(randomBytes(32).toString("base64url")) };
    const error = await client.command(binding, "push", { label: "Laptop", stateHash: "a".repeat(64), invitation: null }, key.privateKey, () => true).catch((e: unknown) => e);
    return { traces, error, binding, client, key };
  }
  const listen = async (server: Server | ReturnType<typeof httpsServer>) => {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve)); cleanup.push(() => new Promise<void>(resolve => server.close(() => resolve())));
    return (server.address() as AddressInfo).port;
  };
  const hubKey = (r: Awaited<ReturnType<typeof hub>>) => ({ key: readFileSync(join(r.home, "hub/keys/tls-key.pem")), cert: readFileSync(join(r.home, "hub/keys/tls-cert.pem")) });

  it("refused: the member port's host, port and ECONNREFUSED, at connect", async () => {
    const r = await hub(), closed = await new Promise<number>(resolve => { const s = tcpServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as AddressInfo).port; s.close(() => resolve(p)); }); });
    const { traces, binding } = await member(r, `https://hub.example.test:${closed}`);
    expect(traces).toEqual([{ operationId: binding.operationId, request: "push.challenge", host: "hub.example.test", port: closed, phase: "connect", ms: expect.any(Number), result: "failed", error: "ECONNREFUSED" }]);
  });
  it("something else answering there: a proxy's HTML page (not-json) or a captive portal's redirect, with its status and content type", async () => {
    const r = await hub();
    const html = await listen(httpsServer(hubKey(r), (_q, s) => { s.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); s.end("<html>proxy</html>"); }));
    expect((await member(r, `https://hub.example.test:${html}`)).traces[0]).toMatchObject({ request: "push.challenge", port: html, phase: "body", result: "failed", status: 200, contentType: "text/html", error: "not-json" });
    const portal = await listen(httpsServer(hubKey(r), (_q, s) => { s.writeHead(302, { Location: "https://portal.example.test/login?mac=00", "Content-Type": "text/html" }); s.end(); }));
    const t = (await member(r, `https://hub.example.test:${portal}`)).traces[0]!;
    expect(t).toMatchObject({ status: 302, contentType: "text/html", error: "redirect" });
    expect(JSON.stringify(t)).not.toContain("portal");   // never the Location
  });
  it("a certificate that is not the pinned Hub's (TLS inspection, another server): pin-mismatch", async () => {
    const r = await hub(), { traces } = await member(r, r.memberOrigin, { spkiSha256: "a".repeat(64) });
    expect(traces[0]).toMatchObject({ request: "push.challenge", phase: "tls", result: "failed", error: "pin-mismatch", ip: "127.0.0.1" });
  });
  it("a 200 answer that is not the expected shape: bad-shape, not ok (the challenge, and the Hub's metadata)", async () => {
    const r = await hub();
    const json = await listen(httpsServer(hubKey(r), (_q, s) => { s.writeHead(200, { "Content-Type": "application/json" }); s.end("{}"); }));
    expect((await member(r, `https://hub.example.test:${json}`)).traces[0]).toMatchObject({ request: "push.challenge", status: 200, contentType: "application/json", result: "failed", error: "bad-shape" });
    const web = await listen(httpsServer({ key: readFileSync(r.certs.key), cert: readFileSync(r.certs.cert) }, (_q, s) => { s.writeHead(200, { "Content-Type": "application/json" }); s.end("{}"); }));
    const traces: CompanyJoinRequestTrace[] = [];
    await new CompanyJoinClient({ ca: readFileSync(r.certs.caCert), lookup, trace: t => traces.push(t) }).discover(`https://hub.example.test:${web}`, () => true).catch(() => {});
    expect(traces[0]).toMatchObject({ request: "metadata", status: 200, result: "failed", error: "bad-shape" });
  });
  it("an invalid 200 answer to a purpose request: bad-shape in the log, and the same refusal for the caller as before", async () => {
    const r = await hub(), hubKey2 = hubKey(r);
    let nonce = 0;
    const port = await listen(httpsServer(hubKey2, (q, s) => {
      s.writeHead(200, { "Content-Type": "application/json" });
      s.end(q.url === "/hub/v1/join/challenge" ? JSON.stringify({ nonce: (++nonce).toString(16).padStart(64, "0"), expiresAt: Date.now() + 20_000 }) : JSON.stringify({ state: "pending" }));
    }));
    const traces: CompanyJoinRequestTrace[] = [];
    const client = new CompanyJoinClient({ ca: readFileSync(r.certs.caCert), lookup, trace: t => traces.push(t) });
    const metadata = await client.discover(r.webOrigin, () => true);
    const key = generateKeyPairSync("ed25519");
    const binding = { hub: { ...metadata.hub, memberOrigin: `https://hub.example.test:${port}` }, publicKey: key.publicKey.export({ type: "spki", format: "pem" }).toString(),
      fleetOrigin: "http://127.0.0.1:4444", requestId: randomUUID(), operationId: randomUUID(), fleetId: randomUUID(), verifierS256: pkceChallenge(randomBytes(32).toString("base64url")) };
    const strict = (v: unknown) => { if ((v as any)?.issued === undefined) throw new HubProtocolError("invalid"); return v; };
    const checked = await client.command(binding, "status", {}, key.privateKey, () => true, { check: strict }).catch((e: unknown) => e);
    expect(checked).toBeInstanceOf(HubProtocolError); expect(checked).toMatchObject({ code: "invalid" });
    expect(traces.at(-1)).toMatchObject({ request: "status", status: 200, result: "failed", error: "bad-shape" });
    expect(await client.command(binding, "status", {}, key.privateKey, () => true)).toEqual({ state: "pending" });   // no check: as before
    expect(traces.at(-1)).toMatchObject({ request: "status", result: "ok" });
  });
  it("a TCP connection whose TLS handshake never finishes (MTU, a stuck middlebox): timeout in the tls phase", async () => {
    const r = await hub(), sockets: import("node:net").Socket[] = [];
    const port = await listen(tcpServer(socket => { sockets.push(socket); }));
    cleanup.push(() => { for (const s of sockets) s.destroy(); });
    const { traces } = await member(r, `https://hub.example.test:${port}`);
    expect(traces[0]).toMatchObject({ request: "push.challenge", phase: "tls", result: "failed", error: "timeout", ip: "127.0.0.1" });
    expect(traces[0]!.ms).toBeGreaterThanOrEqual(4900);
  }, 15_000);
  it("the Hub's own refusal: its status, content type and code (refused, not failed)", async () => {
    const r = await hub(), { traces, binding, client, key } = await member(r, r.memberOrigin);
    traces.length = 0;
    await client.command(binding, "redeem", { verifier: randomBytes(32).toString("base64url") }, key.privateKey, () => true).catch(() => {});
    expect(traces.at(-1)).toMatchObject({ request: "redeem", result: "refused", status: 403, contentType: "application/json", hubCode: "denied", phase: "body" });
  });
  it("a name that does not resolve (DNS in WSL): ENOTFOUND in the dns phase; a clock that is off: its offset in ms (the Hub's time minus this computer's)", async () => {
    const r = await hub(), traces: CompanyJoinRequestTrace[] = [];
    const none: LookupFunction = (host, _o, callback) => callback(Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: "ENOTFOUND" }), "", 4);
    await new CompanyJoinClient({ ca: readFileSync(r.certs.caCert), lookup: none, trace: t => traces.push(t) }).discover(r.webOrigin, () => true, { operationId: randomUUID() }).catch(() => {});
    expect(traces[0]).toMatchObject({ request: "metadata", host: "hub.example.test", phase: "dns", result: "failed", error: "ENOTFOUND" });
    await new CompanyJoinClient({ ca: readFileSync(r.certs.caCert), lookup, now: () => Date.now() - 300_000, trace: t => traces.push(t) }).discover(r.webOrigin, () => true).catch(() => {});
    expect(traces[1]!.clockOffsetMs).toBeGreaterThanOrEqual(299_000);
  });
});

describe("M-4266 the Hub logs a join request it refuses", () => {
  it("malformed or refused, with step, status, code and the Fleet's operation id; never the body", async () => {
    const hubLines: HubLine[] = [], r = await hub(hubLines);
    const bad = await r.call(null, "POST", "/hub/v1/join/push", "label=Laptop", { Origin: undefined, "Content-Type": "text/plain" });
    expect(bad.status).toBe(400);
    const operationId = randomUUID();
    const refused = await r.call(null, "POST", "/hub/v1/join/status", { binding: { operationId, label: "Laptop" }, proof: "p".repeat(40), payload: {} }, { Origin: undefined });
    expect(refused.status).toBeGreaterThanOrEqual(400);
    const lines = hubLines.filter(l => l.message === "Hub company join request refused");
    expect(lines[0]).toEqual({ level: "warn", message: "Hub company join request refused", meta: { step: "push", status: 400, code: "invalid" } });
    expect(lines[1]!.meta).toMatchObject({ step: "status", operationId, code: expect.any(String), status: refused.status });
    expect(JSON.stringify(hubLines)).not.toContain("Laptop"); expect(JSON.stringify(hubLines)).not.toContain("pppp");
    // #4982 r1 P2: the fold is on fixed fields: new operation ids in an unauthenticated body open no new lines.
    for (let i = 0; i < 5; i++) await r.call(null, "POST", "/hub/v1/join/status", { binding: { operationId: randomUUID() }, proof: "p".repeat(40), payload: {} }, { Origin: undefined });
    expect(hubLines.filter(l => l.message === "Hub company join request refused")).toHaveLength(2);
  });
});

describe("M-4266 refusals before the controller, and status polls", () => {
  function route(path: string, body: unknown, o: { session?: boolean; reject?: unknown } = {}) {
    const req: any = Object.assign(new EventEmitter(), { method: "POST", url: path, headers: { "content-type": "application/json" } });
    const controller = { probe: vi.fn(async () => { if (o.reject) throw o.reject; return { ok: true }; }), display: () => null };
    const logger = { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() };
    const ctx: any = { logger, webToken: "fixture-token", webSessions: null, fleetConfig: { defaults: {}, instances: {} }, getRawFleetConfig: () => ({}),
      hubCompanyJoin: async () => controller, hubMemberPairing: () => ({}),
      hubCompanySession: () => o.session === false ? null : { current: () => true, fleetOrigin: "http://127.0.0.1:4444", sessionId: "s" } };
    const answer = new Promise<{ status: number; body: any }>(resolve => {
      let status = 0;
      const res: any = { writeHead(n: number) { status = n; }, setHeader() {}, end(text: string) { resolve({ status, body: JSON.parse(text) }); } };
      expect(handleSettingsRequest(req, res, new URL(path, "http://127.0.0.1"), ctx)).toBe(true);
    });
    queueMicrotask(() => { req.emit("data", Buffer.from(JSON.stringify(body))); req.emit("end"); });
    return { answer, logger };
  }
  it("a route refusal is one hub_company_join.route line with its route, status and code; the same again within a minute is not repeated", async () => {
    const first = route("/api/hub/member/company-join/probe", { address: "https://hub.example.test" }, { session: false });
    expect(await first.answer).toMatchObject({ status: 403 });
    expect(first.logger.warn).toHaveBeenCalledWith({ event: "hub_company_join.route", route: "probe", status: 403, code: "private_session_required" }, "Hub company join route refused");
    const again = route("/api/hub/member/company-join/probe", { address: "https://hub.example.test" }, { session: false });
    await again.answer; expect(again.logger.warn).not.toHaveBeenCalled();
    const hub = route("/api/hub/member/company-join/probe", { address: "https://hub.example.test" }, { reject: new CompanyJoinRemoteError("incompatible") });
    expect(await hub.answer).toMatchObject({ status: 409, body: { error: "incompatible" } });
    expect(hub.logger.warn).toHaveBeenCalledWith({ event: "hub_company_join.route", route: "probe", status: 409, code: "incompatible" }, "Hub company join route refused");
  });
  it("the confirmation gate's refusals go through the same once-a-minute fold, apart from the route's", () => {
    const logger = { warn: vi.fn() };
    logJoinRoute({ logger }, "reconnect", 403, "private_session_required", "confirmation");
    logJoinRoute({ logger }, "reconnect", 403, "private_session_required", "confirmation");
    logJoinRoute({ logger }, "reconnect", 403, "private_session_required");
    expect(logger.warn.mock.calls.map(c => c[0])).toEqual([
      { event: "hub_company_join.route", route: "reconnect", stage: "confirmation", status: 403, code: "private_session_required" },
      { event: "hub_company_join.route", route: "reconnect", status: 403, code: "private_session_required" }]);
  });
  it("Start refused at the confirmation gate (not a private admin session) is reported with its route and code", async () => {
    const store = new SettingsConfirmationStore({ audit: vi.fn(), notify: vi.fn() }); cleanup.push(() => store.close());
    const refused = vi.fn();
    const gate = new SettingsHttpConfirmation(store, { principal: () => ({ id: "x", label: "Host", source: "header_token", current: () => true }) as any,
      baseline: async () => ({ config: { defaults: {}, instances: {} } as any, classic: {}, fingerprint: "f" }), snapshot: () => "s", directCompanyJoin: true, companyJoinRefused: refused });
    const req = new EventEmitter() as any; req.method = "POST"; req.url = "/api/hub/member/company-join/start"; req.headers = {}; req.destroy = () => {};
    const body = await new Promise<any>(resolve => {
      const res = { destroyed: false, headersSent: false, setHeader: vi.fn(), writeHead() { this.headersSent = true; }, end(text: string) { resolve(JSON.parse(text)); } } as any;
      gate.handle(req, res, new URL(req.url, "http://127.0.0.1:4444"), () => true);
      queueMicrotask(() => { req.emit("data", Buffer.from(JSON.stringify({ address: "https://hub.example.test", label: "My Fleet" }))); req.emit("end"); });
    });
    expect(body).toEqual({ error: "private_session_required" });
    expect(refused).toHaveBeenCalledWith("start", 403, "private_session_required");
  });
  it("status polls: a line when the outcome changes, not every poll", () => {
    const lines: Array<[string, Record<string, unknown>]> = [];
    const controller = new CompanyJoinController({ home: tmpdir(), schedule: false, log: (e, f) => { lines.push([e, f]); }, client: { discover: vi.fn(), command: vi.fn() } as any,
      snapshot: () => ({ membership: false, binding: null }), enableMembership: () => {}, activate: () => {}, link: () => "offline" });
    cleanup.push(() => controller.close());
    const poll = (over: Partial<CompanyJoinRequestTrace> = {}) => controller.traced({ operationId: "op", request: "status", host: "hub.example.test", port: 9443, phase: "body", ms: 3, result: "ok", status: 200, ...over });
    poll(); poll({ ms: 9 }); poll();
    poll({ result: "failed", status: undefined, phase: "connect", error: "ECONNREFUSED" }); poll({ result: "failed", status: undefined, phase: "connect", error: "ECONNREFUSED" });
    poll();
    controller.traced({ operationId: "op", request: "push", host: "hub.example.test", port: 9443, phase: "body", ms: 3, result: "ok", status: 200 });
    expect(lines.map(([, f]) => `${f.request}:${f.result}`)).toEqual(["status:ok", "status:failed", "status:ok", "push:ok"]);
  });
});
