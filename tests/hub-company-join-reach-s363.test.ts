/**
 * S-363: each company-join failure is told apart — in the join step log and in the code the Start route answers — rather
 * than "unavailable" (「目前無法確認結果」). Reproduced on the owned Hub rig: a redirect answering instead of the Hub (a
 * network sign-in page, a proxy), the member port presenting a certificate that is not the Hub's (TLS inspection), the
 * Hub's own 503 (restarting, updating), a journal this computer cannot write, and two Starts at once.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
const net = vi.hoisted(() => ({ dc: 0, member: 0, to: 0 }));
vi.mock("node:tls", async original => {
  const real = await original<typeof import("node:tls")>();
  return { ...real, connect: (options: import("node:tls").ConnectionOptions, callback?: () => void) => {
    const o = { ...options };
    if (o.host === "127.0.0.1" && o.port === 636) o.port = net.dc;
    if (o.host === "hub.example.test") o.host = "127.0.0.1";
    if (net.to && o.port === net.member) o.port = net.to;                    // the member port answered by something else
    return real.connect(o, callback);
  } };
});
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { createServer as httpsServer, type Server } from "node:https";
import type { AddressInfo, LookupFunction } from "node:net";
import { companyJoinRig } from "./support/hub-company-join-rig.js";
import { CompanyJoinController } from "../src/hub/join/local.js";
import { CompanyJoinClient, CompanyJoinClockError, CompanyJoinReachError } from "../src/hub/join/client.js";
import { HubProtocolError } from "../src/hub/validation.js";
import { MEMBER_COMPONENTS } from "../src/hub/runtime.js";
import { sha256 } from "../src/hub/identity.js";
import { handleSettingsRequest } from "../src/settings-api.js";
import { createSettingsReplay } from "../src/settings-request-capability.js";
import { SettingsExecution } from "../src/settings-transaction.js";

const cleanup: Array<() => void | Promise<void>> = [];
beforeAll(async () => { await Promise.all([MEMBER_COMPONENTS.execution!(), MEMBER_COMPONENTS.exposures!()]); });
afterEach(async () => { net.to = 0; for (const close of cleanup.splice(0).reverse()) await close(); vi.restoreAllMocks(); });
const lookup: LookupFunction = (_host, options, callback) => options.all
  ? (callback as unknown as (error: null, addresses: { address: string; family: number }[]) => void)(null, [{ address: "127.0.0.1", family: 4 }])
  : callback(null, "127.0.0.1", 4);

async function hub() {
  const r = await companyJoinRig(port => { net.dc = port; }); cleanup.push(r.close);
  net.member = Number(new URL(r.memberOrigin).port);
  const admin = await r.signIn("alice"); await r.enable(admin);
  expect((await r.call(admin, "PUT", "/hub/v1/admin/company-join", { enabled: true, expectedRevision: 1 })).status).toBe(200);
  return r;
}
type Rig = Awaited<ReturnType<typeof hub>>;
function fleet(r: Rig, skew = 0) {
  const home = mkdtempSync(join(tmpdir(), "company-join-reach-")); chmodSync(home, 0o700);
  cleanup.push(() => { chmodSync(home, 0o700); rmSync(home, { recursive: true, force: true }); });
  let enabled = false;
  const now = () => Date.now() + skew, lines: Array<{ event: string; fields: Record<string, unknown> }> = [];
  const session = { ownerKey: {}, sessionId: "b".repeat(64), authorityEpoch: 1, hostHere: true, current: () => true };
  const controller: CompanyJoinController = new CompanyJoinController({ home, schedule: false, now, log: (event, fields) => { lines.push({ event, fields }); },
    client: new CompanyJoinClient({ ca: readFileSync(r.certs.caCert), lookup, now, trace: entry => controller.traced(entry) }),
    snapshot: () => ({ membership: enabled, binding: existsSync(join(home, "hub-member/state.json")) ? sha256(readFileSync(join(home, "hub-member/state.json"))) : null }),
    enableMembership: (current, accept) => { if (!current()) throw Error("lost"); enabled = true; accept(); }, activate: () => {}, link: () => "offline" });
  cleanup.push(() => controller.close());
  return { home, controller, session, lines, authority: { session, confirmedCurrent: () => true } };
}
const startInput = (address: string) => ({ address, label: "Fleet", fleetOrigin: "http://127.0.0.1:4444" });
const refusedStart = (f: ReturnType<typeof fleet>) => f.lines.filter(l => l.event === "start" && l.fields.outcome === "refused").map(l => { const { operationId: _, ...rest } = l.fields; return rest; });
const heldLine = (f: ReturnType<typeof fleet>) => f.lines.find(l => l.event === "held")?.fields;
async function listen(server: Server): Promise<number> {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  cleanup.push(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  return (server.address() as AddressInfo).port;
}
/** A server on the member port with the Hub's own key (the pin holds), answering every request with `status` and `body`. */
const asHub = (r: Rig, status: number, body: unknown) => listen(httpsServer({ key: readFileSync(join(r.home, "hub/keys/tls-key.pem")), cert: readFileSync(join(r.home, "hub/keys/tls-cert.pem")) },
  (_req, res) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); }));

describe("the Hub address answered by something else", () => {
  it("a redirect (a network sign-in page, a proxy) is its own kind: the lookup says redirect, Start is refused as a redirect and logs it", async () => {
    const r = await hub(), f = fleet(r);
    const web = { key: readFileSync(r.certs.key), cert: readFileSync(r.certs.cert) };
    const portal = `https://hub.example.test:${await listen(httpsServer(web, (_q, s) => { s.writeHead(302, { Location: "https://portal.example.test/login", "Content-Type": "text/html" }); s.end(); }))}`;
    const other = `https://hub.example.test:${await listen(httpsServer(web, (_q, s) => { s.writeHead(404, { "Content-Type": "text/html" }); s.end("<html>404</html>"); }))}`;
    expect(await f.controller.probe({ address: portal, fleetOrigin: "http://127.0.0.1:4444" }, f.session)).toMatchObject({ ok: false, reason: "redirect" });
    expect(await f.controller.probe({ address: other, fleetOrigin: "http://127.0.0.1:4444" }, f.session)).toMatchObject({ ok: false, reason: "not-hub" });
    const refused = await f.controller.start(startInput(portal), f.authority).then(() => null, (e: unknown) => e);
    expect(refused).toBeInstanceOf(CompanyJoinReachError); expect(refused).toMatchObject({ kind: "redirect", code: "unavailable" });
    await expect(f.controller.start(startInput(other), f.authority)).rejects.toMatchObject({ kind: "not-hub" });
    expect(refusedStart(f)).toEqual([{ via: "start", outcome: "refused", code: "unavailable", kind: "redirect" }, { via: "start", outcome: "refused", code: "unavailable", kind: "not-hub" }]);
  }, 30_000);
});

describe("the member port", () => {
  it("another certificate (TLS inspection) is held as member-certificate, not a changed Hub identity", async () => {
    const r = await hub(), f = fleet(r);
    net.to = await listen(httpsServer({ key: readFileSync(r.certs.key), cert: readFileSync(r.certs.cert) }, (_q, s) => { s.writeHead(200, { "Content-Type": "application/json" }); s.end("{}"); }));
    expect(await f.controller.start(startInput(r.webOrigin), f.authority)).toMatchObject({ state: "held", reason: "member-certificate" });
    expect(heldLine(f)).toMatchObject({ reason: "member-certificate", error: "CompanyJoinReachError", kind: "member-certificate", code: "unavailable" });
    expect(f.lines.find(l => l.event === "request" && l.fields.request === "push.challenge")?.fields).toMatchObject({ result: "failed", error: "pin-mismatch" });
  }, 30_000);

  it("the Hub's own 503 (restarting, updating) is held as hub-unavailable on the first push, and -recover once the Hub may have the request", async () => {
    const r = await hub(), f = fleet(r);
    net.to = await asHub(r, 503, { code: "unavailable" });
    expect(await f.controller.start(startInput(r.webOrigin), f.authority)).toMatchObject({ state: "held", reason: "hub-unavailable" });
    expect(heldLine(f)).toMatchObject({ reason: "hub-unavailable", error: "CompanyJoinReachError", kind: "hub-unavailable" });
    // A second attempt reaches the Hub; then the Hub restarts while it holds the request.
    net.to = 0; const g = fleet(r);
    const pending = await g.controller.start(startInput(r.webOrigin), g.authority);
    expect(pending).toMatchObject({ state: "awaiting-sign-in" });
    net.to = await asHub(r, 503, { code: "unavailable" });
    expect(await g.controller.status(pending.operationId, g.session)).toMatchObject({ state: "held", reason: "hub-unavailable-recover" });
    net.to = 0;
    expect(await g.controller.resume(pending.operationId, g.authority)).toMatchObject({ state: "awaiting-sign-in", operationId: pending.operationId });
  }, 30_000);

  it("a redirect on the member port (a network sign-in page there) is still the member port not reached", async () => {
    const r = await hub(), f = fleet(r);
    net.to = await listen(httpsServer({ key: readFileSync(join(r.home, "hub/keys/tls-key.pem")), cert: readFileSync(join(r.home, "hub/keys/tls-cert.pem")) },
      (_q, s) => { s.writeHead(302, { Location: "https://portal.example.test/", "Content-Type": "text/html" }); s.end(); }));
    expect(await f.controller.start(startInput(r.webOrigin), f.authority)).toMatchObject({ state: "held", reason: "member-unreachable" });
    expect(heldLine(f)).toMatchObject({ kind: "member-unreachable" });
  }, 30_000);

  it("another certificate after the push holds member-certificate-recover", async () => {
    const r = await hub(), f = fleet(r);
    const pending = await f.controller.start(startInput(r.webOrigin), f.authority);
    net.to = await listen(httpsServer({ key: readFileSync(r.certs.key), cert: readFileSync(r.certs.cert) }, (_q, s) => { s.writeHead(200, { "Content-Type": "application/json" }); s.end("{}"); }));
    expect(await f.controller.status(pending.operationId, f.session)).toMatchObject({ state: "held", reason: "member-certificate-recover" });
  }, 30_000);
});

describe("this Fleet", () => {
  it("a journal it cannot write: the Start log names the errno, and nothing reaches the member port", async () => {
    const r = await hub(), f = fleet(r);
    chmodSync(f.home, 0o500);
    const refused = await f.controller.start(startInput(r.webOrigin), f.authority).then(() => null, (e: unknown) => e);
    expect(refused).toMatchObject({ code: "EACCES" });
    expect(refusedStart(f)).toEqual([{ via: "start", outcome: "refused", code: "EACCES" }]);
    expect(f.lines.map(l => l.fields.request)).not.toContain("push.challenge");
  }, 30_000);

  it("two Starts at once: the second is refused as conflict (another attempt is open), not denied", async () => {
    const r = await hub(), f = fleet(r);
    const both = await Promise.allSettled([1, 2].map(() => f.controller.start(startInput(r.webOrigin), f.authority)));
    expect(both.filter(b => b.status === "fulfilled")).toHaveLength(1);
    const refused = both.find(b => b.status === "rejected") as PromiseRejectedResult;
    expect(refused.reason).toBeInstanceOf(HubProtocolError); expect(refused.reason).toMatchObject({ code: "conflict" });
  }, 30_000);

  it("a clock past 5 minutes refused at Start logs its clock code without -recover (nothing was sent)", async () => {
    const r = await hub(), f = fleet(r, -15 * 60_000);
    await expect(f.controller.start(startInput(r.webOrigin), f.authority)).rejects.toBeInstanceOf(CompanyJoinClockError);
    expect(refusedStart(f)).toEqual([{ via: "start", outcome: "refused", code: expect.stringMatching(/^clock-behind-(899|900|901)$/) }]);
  }, 30_000);
});

describe("the Start route's code", () => {
  const fsError = (code: string) => Object.assign(new Error(`${code}: write`), { code });
  it.each([
    [new CompanyJoinReachError("unreachable"), "reach-unreachable"], [new CompanyJoinReachError("certificate"), "reach-certificate"],
    [new CompanyJoinReachError("not-hub", "invalid"), "reach-not-hub"], [new CompanyJoinReachError("redirect"), "reach-redirect"],
    // Held kinds never come out of Start as a refusal; if one did, it keeps the old code.
    [new CompanyJoinReachError("member-unreachable"), "unavailable"], [new CompanyJoinReachError("hub-unavailable"), "unavailable"],
    [fsError("EACCES"), "local-write"], [fsError("ENOSPC"), "local-write"], [fsError("EROFS"), "local-write"], [fsError("EPERM"), "local-write"], [fsError("EDQUOT"), "local-write"],
    [fsError("ENOENT"), "unavailable"], [new Error("other"), "unavailable"], [new HubProtocolError("conflict"), "conflict"],
  ] as const)("%o → %s", async (error, code) => {
    const start = vi.fn(async () => { throw error; });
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
});
