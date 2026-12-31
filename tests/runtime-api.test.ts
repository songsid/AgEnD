import { IncomingMessage, ServerResponse, createServer, type Server } from "node:http";
import { Readable } from "node:stream";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RuntimeCoordinator } from "../src/runtime-coordinator.js";
import { AgentRuntimeChanges } from "../src/agent-runtime-change.js";
import { LinuxDashboard } from "../src/linux-runtime-dashboard.js";
import { handleRuntimeRequest, type RuntimeApiContext } from "../src/runtime-api.js";
import { WebSessionStore, csrfTokenFor, tokenEpoch } from "../src/web-session.js";
import { WEB_SESSION_COOKIE, WEB_SESSION_COOKIE_SECURE } from "../src/web-auth.js";
import { bindGatewayRequest } from "../src/web-request-context.js";
import { RuntimeInstallService } from "../src/runtime-install.js";
import { createHash } from "node:crypto";

const token = "t".repeat(48), homes: string[] = [], hubs: RuntimeCoordinator[] = [], servers: Server[] = [];
function context(linuxPairing?: true, linuxDispatch?: true) {
  const home = mkdtempSync(join(tmpdir(), "agend-runtime-api-")); homes.push(home); const hub = new RuntimeCoordinator(home, { linuxPairing, linuxDispatch }); hubs.push(hub);
  const ctx: RuntimeApiContext = { webToken: token, runtimeCoordinator: () => hub }; return { hub, ctx };
}
function request(path: string, method = "GET", body: unknown = {}): IncomingMessage {
  const req = Readable.from([JSON.stringify(body)]) as unknown as IncomingMessage;
  req.method = method; req.url = path; req.headers = { host: "localhost", "x-agend-token": token };
  Object.defineProperty(req, "socket", { value: { remoteAddress: "127.0.0.1" }, configurable: true }); return req;
}
class Response extends ServerResponse {
  status = 0; body = ""; bytes = Buffer.alloc(0); sentHeaders: Record<string, string | number | readonly string[] | undefined> = {};
  override writeHead(code: number, headers?: unknown): this { this.status = code; this.sentHeaders = headers && typeof headers === "object" && !Array.isArray(headers) ? headers as import("node:http").OutgoingHttpHeaders : {}; return this; }
  override end(chunk?: unknown): this { this.body += String(chunk ?? ""); if (chunk !== undefined) this.bytes = Buffer.concat([this.bytes, Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))]); return this; }
}
/** #3327: a local administrator SESSION (cookie + CSRF, no header token) — the only one that may create a pairing code or approve. */
function adminSession(ctx: RuntimeApiContext) {
  const store = new WebSessionStore(); (ctx as { webSessions?: WebSessionStore }).webSessions = store;
  const { sessionId, record } = store.create({ tier: "admin", surface: "local", label: "test", tokenEpoch: tokenEpoch(token) });
  const as = (req: IncomingMessage) => { delete req.headers["x-agend-token"]; req.headers.cookie = `${WEB_SESSION_COOKIE}=${sessionId}`; req.headers.origin = "http://localhost"; req.headers["x-agend-csrf"] = csrfTokenFor(sessionId); return req; };
  const run = (path: string, method = "GET", body: unknown = {}) => { const req = as(request(path, method, body)), res = new Response(req); const handled = handleRuntimeRequest(req, res, new URL(path, "http://localhost"), ctx); return { req, res, handled }; };
  return { store, record, sessionId, run };
}
function run(ctx: RuntimeApiContext, path: string, method = "GET", body: unknown = {}) {
  const req = request(path, method, body), res = new Response(req); const handled = handleRuntimeRequest(req, res, new URL(path, "http://localhost"), ctx); return { req, res, handled };
}
beforeEach(() => vi.stubEnv("AGEND_REMOTE_RUNTIME", "1"));
afterEach(async () => {
  vi.unstubAllEnvs(); vi.restoreAllMocks();
  for (const h of hubs.splice(0)) h.close();
  for (const s of servers.splice(0)) await new Promise<void>(done => s.close(() => done()));
  for (const path of homes.splice(0)) { if (!resolve(path).startsWith(resolve(tmpdir()) + sep)) throw Error("Unsafe test cleanup"); rmSync(path, { recursive: true, force: true }); }
});

describe("runtime administration API", () => {
  it("is opt-in and reads disabled state without creating the service", () => {
    vi.stubEnv("AGEND_REMOTE_RUNTIME", ""); const get = vi.fn(), ctx = { webToken: token, runtimeCoordinator: get };
    const list = run(ctx, "/ui/runtimes"); expect(list.res.status).toBe(200); expect(JSON.parse(list.res.body)).toEqual({ enabled: false, machines: [] });
    expect(run(ctx, "/ui/runtimes/pairing", "POST").res.status).toBe(404); expect(get).not.toHaveBeenCalled();
  });
  it("requires local administrator authorization and rejects public links and cross-origin writes", () => {
    const { ctx, hub } = context(), create = vi.spyOn(hub, "createPairing");
    for (const kind of ["missing", "origin", "gateway"]) {
      const req = request("/ui/runtimes/pairing", "POST"), res = new Response(req);
      if (kind === "missing") delete req.headers["x-agend-token"];
      if (kind === "origin") req.headers.origin = "https://foreign.example";
      if (kind === "gateway") bindGatewayRequest(req, { surface: "gateway", exposureId: "a".repeat(32), expectedOrigin: "https://public.example", isCurrent: () => true });
      handleRuntimeRequest(req, res, new URL(req.url!, "http://localhost"), ctx); expect(res.status).toBe(403);
    }
    expect(create).not.toHaveBeenCalled();
  });
  describe("the installer hash the dashboard pins in the copied command", () => {
    const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
    const bytes = Buffer.from("zip fixture");
    const service = (over: ConstructorParameters<typeof RuntimeInstallService>[0] = {}) => new RuntimeInstallService({ bundle: () => ({ bytes, filename: "agend-runtime-windows-2.3.5.zip", version: "2.3.5", sha256: sha(bytes) }), template: () => "# t\n$v='@@AGEND_RUNTIME_VERSION@@'\n$h='@@AGEND_RUNTIME_SHA256@@'\n", ...over });
    it("reports the version and the SHA-256 of the exact script the public route sends, to a local administrator only", () => {
      const { ctx: base } = context(), installer = service(), ctx: RuntimeApiContext = { ...base, runtimeInstaller: () => installer };
      const answer = run(ctx, "/ui/runtimes/installer");
      expect(answer.handled).toBe(true); expect(answer.res.status).toBe(200);
      const info = JSON.parse(answer.res.body);
      // what the public route sends, hashed independently
      const req = request("/runtime/install.ps1", "GET"); delete req.headers["x-agend-token"];
      let sent = Buffer.alloc(0); const out = new Response(req); out.end = ((chunk?: Buffer) => { sent = Buffer.from(chunk ?? ""); return out; }) as never;
      expect(installer.handle(req, out, new URL("/runtime/install.ps1", "http://localhost"))).toBe(true);
      expect(info).toEqual({ version: "2.3.5", scriptSha256: sha(sent), scriptBytes: sent.length, bundleSha256: sha(bytes) });
      expect(answer.res.sentHeaders["Cache-Control"]).toBe("no-store");
      // not for anyone else: no token, a foreign origin and a public gateway link are all refused, and nothing is built for them
      const build = vi.fn(() => ({ bytes, filename: "x.zip", version: "2.3.5", sha256: sha(bytes) })), guarded: RuntimeApiContext = { ...base, runtimeInstaller: () => service({ bundle: build }) };
      for (const kind of ["missing", "origin", "gateway"]) {
        const r = request("/ui/runtimes/installer"), res = new Response(r);
        if (kind === "missing") delete r.headers["x-agend-token"];
        if (kind === "origin") r.headers.origin = "https://foreign.example";
        if (kind === "gateway") bindGatewayRequest(r, { surface: "gateway", exposureId: "a".repeat(32), expectedOrigin: "https://public.example", isCurrent: () => true });
        handleRuntimeRequest(r, res, new URL(r.url!, "http://localhost"), guarded); expect(res.status, kind).toBe(403);
      }
      expect(build).not.toHaveBeenCalled();
    });
    it("is absent while remote runtimes are off, takes no options, is read-only, and fails plainly when the installer cannot be built", () => {
      const { ctx: base } = context(), ctx: RuntimeApiContext = { ...base, runtimeInstaller: () => service() };
      vi.stubEnv("AGEND_REMOTE_RUNTIME", ""); expect(run(ctx, "/ui/runtimes/installer").res.status).toBe(404); vi.stubEnv("AGEND_REMOTE_RUNTIME", "1");
      expect(run(ctx, "/ui/runtimes/installer?x=1").res.status).toBe(400);
      expect(run(ctx, "/ui/runtimes/installer", "POST").res.status).toBe(404);
      const broken: RuntimeApiContext = { ...base, runtimeInstaller: () => service({ bundle: () => { throw new Error("ENOENT /srv/secret"); } }) };
      const failed = run(broken, "/ui/runtimes/installer"); expect(failed.res.status).toBe(503); expect(failed.res.body).toContain("unavailable"); expect(failed.res.body).not.toContain("secret");
      expect(run({ ...base }, "/ui/runtimes/installer").res.status).toBe(503);   // a context without the installer service
    });
  });
  it("requires a session's CSRF proof and administrator tier", async () => {
    for (const tier of ["admin", "read", "guest"] as const) {
      const { ctx: base } = context(), store = new WebSessionStore(), ctx: RuntimeApiContext = { ...base, webSessions: store };
      const session = store.create({ tier, surface: "local", label: "test", tokenEpoch: tokenEpoch(token), ...(tier === "guest" ? { owner: { adapterId: "tg", userId: "1" } } : {}) });
      const make = (csrf: boolean) => { const req = request("/ui/runtimes/pairing", "POST"), res = new Response(req); delete req.headers["x-agend-token"]; req.headers.cookie = `${WEB_SESSION_COOKIE}=${session.sessionId}`; req.headers.origin = "http://localhost"; if (csrf) req.headers["x-agend-csrf"] = csrfTokenFor(session.sessionId); handleRuntimeRequest(req, res, new URL(req.url!, "http://localhost"), ctx); return res; };
      expect(make(false).status).toBe(403); const res = make(true); await vi.waitFor(() => expect(res.status).toBe(tier === "admin" ? 201 : 403));
    }
  });
  describe("install-command tokens need the same authorization as a pairing code", () => {
    it("is refused to read, guest and gateway callers and to a session without its CSRF proof; only an administrator session on the local dashboard makes or revokes one", async () => {
      for (const tier of ["admin", "read", "guest"] as const) {
        const { ctx: base, hub } = context(), store = new WebSessionStore(), ctx: RuntimeApiContext = { ...base, webSessions: store }, issue = vi.spyOn(hub, "createEnrollment");
        const session = store.create({ tier, surface: "local", label: "test", tokenEpoch: tokenEpoch(token), ...(tier === "guest" ? { owner: { adapterId: "tg", userId: "1" } } : {}) });
        const make = (path: string, csrf: boolean) => { const req = request(path, "POST"), res = new Response(req); delete req.headers["x-agend-token"]; req.headers.cookie = `${WEB_SESSION_COOKIE}=${session.sessionId}`; req.headers.origin = "http://localhost"; if (csrf) req.headers["x-agend-csrf"] = csrfTokenFor(session.sessionId); handleRuntimeRequest(req, res, new URL(req.url!, "http://localhost"), ctx); return res; };
        expect(make("/ui/runtimes/enrollment", false).status).toBe(403);                      // no CSRF proof
        const res = make("/ui/runtimes/enrollment", true); await vi.waitFor(() => expect(res.status).toBe(tier === "admin" ? 201 : 403));
        expect(issue).toHaveBeenCalledTimes(tier === "admin" ? 1 : 0);
        const revoke = make(`/ui/runtimes/enrollment/${hub.listEnrollments()[0]?.id ?? "00000000-0000-4000-8000-000000000000"}/revoke`, true); await vi.waitFor(() => expect(revoke.status).toBe(tier === "admin" ? 200 : 403));
        if (tier === "admin") expect(JSON.parse(res.body).token).toMatch(/^agend_enroll_/); else expect(res.body).not.toMatch(/agend_enroll_/);
      }
    });
    it("is refused on a public gateway link and to a foreign Origin, for making, revoking and listing", () => {
      const { ctx, hub } = context(), issue = vi.spyOn(hub, "createEnrollment"), revoke = vi.spyOn(hub, "revokeEnrollment"), id = "00000000-0000-4000-8000-000000000000";
      for (const kind of ["origin", "gateway"]) for (const [path, method] of [["/ui/runtimes/enrollment", "POST"], [`/ui/runtimes/enrollment/${id}/revoke`, "POST"], ["/ui/runtimes", "GET"]] as const) {
        const req = request(path, method), res = new Response(req);
        if (kind === "origin") req.headers.origin = "https://foreign.example";
        if (kind === "gateway") bindGatewayRequest(req, { surface: "gateway", exposureId: "a".repeat(32), expectedOrigin: "https://public.example", isCurrent: () => true });
        handleRuntimeRequest(req, res, new URL(req.url!, "http://localhost"), ctx); expect(res.status, `${kind} ${path}`).toBe(403); expect(res.body).not.toMatch(/agend_enroll_/);
      }
      expect(issue).not.toHaveBeenCalled(); expect(revoke).not.toHaveBeenCalled();
    });
    it("is refused to the bare header token, which is what #3327 keeps from pairing a computer: it makes, revokes and lists nothing", () => {
      const { ctx, hub } = context(), issue = vi.spyOn(hub, "createEnrollment"), revoke = vi.spyOn(hub, "revokeEnrollment"), { id } = hub.createEnrollment("admin:0123456789abcdef");
      issue.mockClear();
      for (const [path, method] of [["/ui/runtimes/enrollment", "POST"], [`/ui/runtimes/enrollment/${id}/revoke`, "POST"]] as const) {
        const { res } = run(ctx, path, method); expect(res.status, path).toBe(403); expect(res.body).not.toMatch(/agend_enroll_/);
      }
      expect(issue).not.toHaveBeenCalled(); expect(revoke).not.toHaveBeenCalled(); expect(hub.listEnrollments()[0]?.status).toBe("unused");
      const listed = run(ctx, "/ui/runtimes"); expect(listed.res.status).toBe(200); expect(JSON.parse(listed.res.body).enrollments, "the header token is shown no install-command token, not even a status").toEqual([]);
    });
    it("is made and revoked by an administrator session, recorded under that session's opaque handle and never under a header-token name", async () => {
      const { ctx, hub } = context(), admin = adminSession(ctx), issue = vi.spyOn(hub, "createEnrollment"), revoke = vi.spyOn(hub, "revokeEnrollment");
      const made = admin.run("/ui/runtimes/enrollment", "POST"); await vi.waitFor(() => expect(made.res.status).toBe(201));
      const { id } = JSON.parse(made.res.body) as { id: string };
      expect(issue).toHaveBeenCalledWith(expect.stringMatching(/^admin:[a-f0-9]{16}$/));
      const ended = admin.run(`/ui/runtimes/enrollment/${id}/revoke`, "POST"); await vi.waitFor(() => expect(ended.res.status).toBe(200));
      expect(revoke).toHaveBeenCalledWith(id, expect.stringMatching(/^admin:[a-f0-9]{16}$/)); expect(hub.listEnrollments()[0]?.status).toBe("revoked");
      const listed = admin.run("/ui/runtimes"); expect(JSON.parse(listed.res.body).enrollments).toEqual([expect.objectContaining({ id, status: "revoked" })]);
      expect(listed.res.body).not.toMatch(/agend_enroll_|tokenHash/);
    });
    it("rechecks authorization after reading the body: the session withdrawn meanwhile issues and revokes nothing", async () => {
      const { ctx, hub } = context(), admin = adminSession(ctx), issue = vi.spyOn(hub, "createEnrollment"), revoke = vi.spyOn(hub, "revokeEnrollment"), { id } = hub.createEnrollment("admin:0123456789abcdef");
      issue.mockClear(); const a = admin.run("/ui/runtimes/enrollment", "POST"), b = admin.run(`/ui/runtimes/enrollment/${id}/revoke`, "POST");
      admin.store.revokeByHandle(admin.record.handle); await vi.waitFor(() => { expect(a.res.status).toBe(403); expect(b.res.status).toBe(403); });
      expect(issue).not.toHaveBeenCalled(); expect(revoke).not.toHaveBeenCalled(); expect(hub.listEnrollments()[0]?.status).toBe("unused");
    });
  });
  it("rechecks authorization after reading a mutation body", async () => {
    const { ctx, hub } = context(), admin = adminSession(ctx), create = vi.spyOn(hub, "createPairing"), { res } = admin.run("/ui/runtimes/pairing", "POST");
    admin.store.revokeByHandle(admin.record.handle); await vi.waitFor(() => expect(res.status).toBe(403)); expect(create).not.toHaveBeenCalled();
  });
  it("creates a single-use pairing code and approves (a local admin session), lists pending machines, renames and revokes them", async () => {
    const { ctx, hub } = context(), admin = adminSession(ctx), create = admin.run("/ui/runtimes/pairing", "POST"); await vi.waitFor(() => expect(create.res.status).toBe(201));
    const p = JSON.parse(create.res.body), pending = hub.pair({ code: p.code, name: "Desk", platform: "win32" });
    const list = JSON.parse(run(ctx, "/ui/runtimes").res.body); expect(list.machines[0].status).toBe("pending"); expect(JSON.stringify(list)).not.toMatch(/Hash|credential|claimSecret/);
    const approved = admin.run(`/ui/runtimes/machines/${pending.machineId}/approve`, "POST", { fingerprint: hub.machine(pending.machineId)?.pairingFingerprint });
    await vi.waitFor(() => expect(approved.res.status).toBe(200)); expect(JSON.parse(approved.res.body).machine.status).toBe("offline");
    for (const [op, body, expected] of [["rename", { name: "Work PC" }, "Work PC"], ["revoke", {}, "revoked"]] as const) {
      const result = run(ctx, `/ui/runtimes/machines/${pending.machineId}/${op}`, "POST", body); await vi.waitFor(() => expect(result.res.status).toBe(200)); const machine = JSON.parse(result.res.body).machine; expect(op === "rename" ? machine.name : machine.status).toBe(expected);
    }
  });
  describe("rejecting a computer that asks to pair", () => {
    const waiting = (hub: RuntimeCoordinator) => { const code = hub.createPairing().code; return hub.pair({ code, name: "Desk", platform: "win32" }); };
    it("drops a request that is still waiting: the Runtime's claim is refused, the computer is gone from the list's waiting set, nothing was approved", async () => {
      const { ctx, hub } = context(), pending = waiting(hub), result = run(ctx, `/ui/runtimes/machines/${pending.machineId}/reject`, "POST");
      await vi.waitFor(() => expect(result.res.status).toBe(200)); expect(JSON.parse(result.res.body).machine.status).toBe("revoked");
      expect(() => hub.claim({ machineId: pending.machineId, claimSecret: pending.claimSecret })).toThrow(/invalid or expired/);
      expect(hub.machine(pending.machineId)).toMatchObject({ status: "revoked" }); expect(hub.machine(pending.machineId)?.approvedAt).toBeUndefined();
    });
    it("is refused with 409 for a computer that was approved meanwhile, which stays approved and keeps its credential path", async () => {
      const { ctx, hub } = context(), pending = waiting(hub), revoke = vi.spyOn(hub, "revoke");
      hub.approve(pending.machineId, hub.machine(pending.machineId)?.pairingFingerprint);
      const result = run(ctx, `/ui/runtimes/machines/${pending.machineId}/reject`, "POST");
      await vi.waitFor(() => expect(result.res.status).toBe(409)); expect(JSON.parse(result.res.body)).toMatchObject({ code: "not-pending", error: "This computer was already handled" });
      expect(revoke).not.toHaveBeenCalled(); expect(hub.machine(pending.machineId)).toMatchObject({ status: "offline" });
      expect(hub.claim({ machineId: pending.machineId, claimSecret: pending.claimSecret })).toMatchObject({ status: "approved" });   // it can still collect its credential
    });
    it("is refused with 409 for a computer already revoked, and the plain revoke route still works for an approved one", async () => {
      const { ctx, hub } = context(), pending = waiting(hub); hub.revoke(pending.machineId);
      const again = run(ctx, `/ui/runtimes/machines/${pending.machineId}/reject`, "POST"); await vi.waitFor(() => expect(again.res.status).toBe(409));
      const approved = waiting(hub); hub.approve(approved.machineId, hub.machine(approved.machineId)?.pairingFingerprint);
      const revoke = run(ctx, `/ui/runtimes/machines/${approved.machineId}/revoke`, "POST"); await vi.waitFor(() => expect(revoke.res.status).toBe(200));
      expect(hub.machine(approved.machineId)?.status).toBe("revoked");
    });
    it("clears a request that has run out, which the list marks as expired and no longer approvable", async () => {
      let now = 1_000_000; const home = mkdtempSync(join(tmpdir(), "agend-runtime-api-")); homes.push(home); const hub = new RuntimeCoordinator(home, { now: () => now }); hubs.push(hub);
      const ctx: RuntimeApiContext = { webToken: token, runtimeCoordinator: () => hub }, pending = waiting(hub), other = waiting(hub);
      expect(JSON.parse(run(ctx, "/ui/runtimes").res.body).machines.map((machine: { pairingExpired?: boolean }) => machine.pairingExpired)).toEqual([undefined, undefined]);
      now += 11 * 60_000;
      const listed = JSON.parse(run(ctx, "/ui/runtimes").res.body).machines as Array<{ id: string; status: string; pairingExpired?: boolean }>;
      expect(listed.map(machine => [machine.status, machine.pairingExpired])).toEqual([["pending", true], ["pending", true]]);
      expect(() => hub.approve(pending.machineId, hub.machine(pending.machineId)?.pairingFingerprint)).toThrow(/no longer pending/);
      const cleared = run(ctx, `/ui/runtimes/machines/${pending.machineId}/reject`, "POST"); await vi.waitFor(() => expect(cleared.res.status).toBe(200));
      expect(hub.machine(pending.machineId)).toMatchObject({ status: "revoked" }); expect(hub.machine(other.machineId)).toMatchObject({ status: "pending", pairingExpired: true });
    });
    it("is refused to a public gateway link and a foreign Origin, and takes no field", async () => {
      const { ctx, hub } = context(), pending = waiting(hub), reject = vi.spyOn(hub, "reject");
      for (const kind of ["origin", "gateway"]) {
        const req = request(`/ui/runtimes/machines/${pending.machineId}/reject`, "POST"), res = new Response(req);
        if (kind === "origin") req.headers.origin = "https://foreign.example";
        if (kind === "gateway") bindGatewayRequest(req, { surface: "gateway", exposureId: "a".repeat(32), expectedOrigin: "https://public.example", isCurrent: () => true });
        handleRuntimeRequest(req, res, new URL(req.url!, "http://localhost"), ctx); expect(res.status, kind).toBe(403);
      }
      const extra = run(ctx, `/ui/runtimes/machines/${pending.machineId}/reject`, "POST", { fingerprint: "x" }); await vi.waitFor(() => expect(extra.res.status).toBe(400));
      expect(reject).not.toHaveBeenCalled(); expect(hub.machine(pending.machineId)?.status).toBe("pending");
    });
  });
  it("returns inventory freshness without exposing credentials", () => {
    const { ctx, hub } = context(), p = hub.createPairing(), pending = hub.pair({ code: p.code, name: "Desk", platform: "win32" });
    const response = run(ctx, `/ui/runtimes/machines/${pending.machineId}/inventory`); expect(response.res.status).toBe(200); expect(JSON.parse(response.res.body)).toEqual({ machineId: pending.machineId, inventory: null, updatedAt: null, status: "pending" });
  });
  it.each([null, [], { unexpected: true }])("rejects malformed pairing input %j", async body => {
    const { ctx, hub } = context(), admin = adminSession(ctx), create = vi.spyOn(hub, "createPairing"), { res } = admin.run("/ui/runtimes/pairing", "POST", body);
    await vi.waitFor(() => expect(res.status).toBe(400)); expect(create).not.toHaveBeenCalled();
  });
});

describe("runtime package download", () => {
  const path = "/ui/runtimes/download/windows";
  function setup() {
    const coordinator = vi.fn((): RuntimeCoordinator => { throw Error("Downloads must not create a coordinator"); });
    const ctx: RuntimeApiContext = { webToken: token, runtimeCoordinator: coordinator };
    const file = { bytes: Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff]), filename: "agend-runtime-windows-2.3.3.zip", sha256: "a".repeat(64), version: "2.3.3" };
    const bundle = vi.fn(() => file);
    const download = (req = request(path)) => {
      const res = new Response(req);
      expect(handleRuntimeRequest(req, res, new URL(req.url!, "http://localhost"), ctx, bundle)).toBe(true);
      return res;
    };
    return { ctx, file, bundle, coordinator, download };
  }
  it("serves an exact binary attachment, and HEAD metadata, without starting the execution service", () => {
    const { file, bundle, coordinator, download } = setup();
    const get = download();
    expect(get.status).toBe(200); expect(get.bytes).toEqual(file.bytes);
    expect(get.sentHeaders).toMatchObject({ "Content-Type": "application/zip", "Content-Length": file.bytes.length,
      "Content-Disposition": 'attachment; filename="agend-runtime-windows-2.3.3.zip"', "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff", "X-Agend-SHA256": file.sha256 });
    const head = download(request(path, "HEAD")); expect(head.status).toBe(200); expect(head.bytes.length).toBe(0);
    expect(head.sentHeaders).toEqual(get.sentHeaders); expect(bundle).toHaveBeenCalledTimes(2); expect(coordinator).not.toHaveBeenCalled();
  });
  it("uses the local administrator session for ordinary browser downloads", () => {
    const { ctx, download } = setup(), store = new WebSessionStore(); Object.assign(ctx, { webSessions: store });
    const session = store.create({ tier: "admin", surface: "local", label: "download", tokenEpoch: tokenEpoch(token) });
    const req = request(path); delete req.headers["x-agend-token"]; req.headers.cookie = `${WEB_SESSION_COOKIE}=${session.sessionId}`;
    expect(download(req).status).toBe(200);
  });
  it("rejects unauthenticated, public gateway and read/guest sessions before reading program files", () => {
    const { ctx, bundle, coordinator, download } = setup(), store = new WebSessionStore(); Object.assign(ctx, { webSessions: store });
    const missing = request(path); delete missing.headers["x-agend-token"]; expect(download(missing).status).toBe(403);
    const gateway = request(path); bindGatewayRequest(gateway, { surface: "gateway", exposureId: "a".repeat(32), expectedOrigin: "https://public.example", isCurrent: () => true });
    expect(download(gateway).status).toBe(403);
    for (const tier of ["read", "guest"] as const) {
      const session = store.create({ tier, surface: "local", label: "denied", tokenEpoch: tokenEpoch(token), ...(tier === "guest" ? { owner: { adapterId: "tg", userId: "1" } } : {}) });
      const req = request(path); delete req.headers["x-agend-token"]; req.headers.cookie = `${WEB_SESSION_COOKIE}=${session.sessionId}`;
      expect(download(req).status).toBe(403);
    }
    expect(bundle).not.toHaveBeenCalled(); expect(coordinator).not.toHaveBeenCalled();
  });
  /** #6243: an administrator session on the fixed link; `verified`: what the Fleet's one check answers, read at each step. */
  function overLink(verified: { now: boolean }) {
    const all = setup(), store = new WebSessionStore(), check = vi.fn((_req: IncomingMessage, scope?: string) => verified.now && scope === "fixed"); Object.assign(all.ctx, { webSessions: store, verifiedLinkAdmin: check });
    const { sessionId } = store.create({ tier: "admin", surface: "gateway", exposureId: "a".repeat(32), label: "link", tokenEpoch: tokenEpoch(token) });
    const ask = (p: string, method = "GET", body?: unknown) => {
      const req = request(p, method, body); delete req.headers["x-agend-token"];
      Object.assign(req.headers, { host: "public.example", origin: "https://public.example", cookie: `${WEB_SESSION_COOKIE_SECURE}=${sessionId}`, "x-agend-csrf": csrfTokenFor(sessionId) });
      bindGatewayRequest(req, { surface: "gateway", named: true, exposureId: "a".repeat(32), expectedOrigin: "https://public.example", isCurrent: () => true });
      return all.download(req);
    };
    return { ...all, check, ask };
  }
  it("#6243: over the public link an administrator who isn't verified gets no package and no installer pin, and is told who does", () => {
    const { bundle, coordinator, ask } = overLink({ now: false });
    for (const [p, method] of [[path, "POST"], [path, "GET"], [path, "HEAD"], ["/ui/runtimes/installer", "GET"]] as const) {
      const res = ask(p, method, { server: "https://agend.lan:8443" });
      expect([p, res.status, JSON.parse(res.body).code], p).toEqual([p, 403, "verified_admin_required"]);
    }
    expect(bundle).not.toHaveBeenCalled(); expect(coordinator).not.toHaveBeenCalled();
  });
  it("#6243: a verified one gets both, the package only with an address the Runtime can reach directly", async () => {
    const { bundle, file, ctx, ask } = overLink({ now: true }), pin = { version: "2.3.3", scriptSha256: "b".repeat(64), scriptBytes: 1, bundleSha256: "a".repeat(64) }; Object.assign(ctx, { runtimeInstaller: () => ({ installer: () => pin }) });
    expect(JSON.parse(ask("/ui/runtimes/installer").body)).toEqual(pin);
    const ok = ask(path, "POST", { server: "https://agend.lan:8443" }); await vi.waitFor(() => expect(ok.status).toBe(200)); expect(ok.bytes).toEqual(file.bytes); expect(bundle).toHaveBeenLastCalledWith({ serverOrigin: "https://agend.lan:8443" });
    bundle.mockClear();
    for (const server of ["https://public.example", "https://PUBLIC.example/", "https://public.example:8443", "https://public.example.", "http://agend.lan"]) {
      const res = ask(path, "POST", { server }); await vi.waitFor(() => expect(res.status, server).toBe(400)); expect(JSON.parse(res.body).code, server).toBe(server.startsWith("http:") ? undefined : "link_address");
    }
    expect(ask(path).status).toBe(400); expect(ask(path, "HEAD").status).toBe(400); expect(bundle).not.toHaveBeenCalled();
  });
  it("#6243: no longer verified once the address arrived: no package", async () => {
    const verified = { now: true }, { bundle, ask } = overLink(verified), res = ask(path, "POST", { server: "https://agend.lan:8443" }); verified.now = false;
    await vi.waitFor(() => expect(res.status).toBe(403)); expect(JSON.parse(res.body).code).toBe("verified_admin_required"); expect(bundle).not.toHaveBeenCalled();
  });
  it("rejects caller-selected paths and remains unavailable when the preview is disabled", () => {
    const { bundle, coordinator, download } = setup();
    expect(download(request(path + "?path=connection.json")).status).toBe(400);
    vi.stubEnv("AGEND_REMOTE_RUNTIME", ""); expect(download().status).toBe(404);
    expect(bundle).not.toHaveBeenCalled(); expect(coordinator).not.toHaveBeenCalled();
  });
  it("creates a connection-ready download only from an authenticated bounded POST, never query or Host defaults",async()=>{
    const {bundle,coordinator,download,file}=setup();
    const ready=download(request(path,"POST",{server:"https://fleet.example.test:10443"}));await vi.waitFor(()=>expect(ready.status).toBe(200));expect(ready.bytes).toEqual(file.bytes);expect(bundle).toHaveBeenLastCalledWith({serverOrigin:"https://fleet.example.test:10443"});
    expect(coordinator).not.toHaveBeenCalled();bundle.mockClear();
    for(const body of [{server:"http://192.0.2.5"},{server:"https://user:password@fleet.example"},{server:"https://fleet.example/path"},{server:"https://fleet.example",code:"SECRET"},{server:"x".repeat(5000)}]){
      const bad=download(request(path,"POST",body));await vi.waitFor(()=>expect(bad.status).toBe(400));
    }
    expect(download(request(path+"?server=https://fleet.example")).status).toBe(400);expect(bundle).not.toHaveBeenCalled();
  });
  it("requires browser CSRF proof and rechecks authorization after reading connection-ready download input",async()=>{
    const {ctx,bundle,download}=setup(),store=new WebSessionStore();Object.assign(ctx,{webSessions:store});
    const session=store.create({tier:"admin",surface:"local",label:"download",tokenEpoch:tokenEpoch(token)});
    const req=request(path,"POST",{server:"https://fleet.example.test"});delete req.headers["x-agend-token"];req.headers.cookie=`${WEB_SESSION_COOKIE}=${session.sessionId}`;req.headers.origin="http://localhost";
    expect(download(req).status).toBe(403);expect(bundle).not.toHaveBeenCalled();
    req.headers["x-agend-csrf"]=csrfTokenFor(session.sessionId);const valid=download(req);await vi.waitFor(()=>expect(valid.status).toBe(200));
    bundle.mockClear();const held=download(request(path,"POST",{server:"https://fleet.example.test"}));(ctx as {webToken:string|null}).webToken=null;await vi.waitFor(()=>expect(held.status).toBe(403));expect(bundle).not.toHaveBeenCalled();
  });
  it("returns an actionable unavailable response without leaking host paths or a partial ZIP", () => {
    const { bundle, coordinator, download } = setup(); bundle.mockImplementation(() => { throw Error("ENOENT /private/profile/connection.json"); });
    const res = download(); expect(res.status).toBe(503); expect(res.sentHeaders["Content-Type"]).toContain("application/json");
    expect(JSON.parse(res.body).error).toContain("Update or reinstall AgEnD"); expect(res.body).not.toMatch(/private|connection\.json|ENOENT/);
    expect(coordinator).not.toHaveBeenCalled();
  });
});

describe("runtime non-browser public pairing endpoints", () => {
  it("does not accept browser credentials, queries or plain remote HTTP", () => {
    const { hub } = context();
    for (const kind of ["origin", "cookie", "remote", "query"]) {
      const req = request("/runtime/v1/pair", "POST"), res = new Response(req);
      if (kind === "origin") req.headers.origin = "http://localhost";
      if (kind === "cookie") req.headers.cookie = "session=anything";
      if (kind === "remote") Object.defineProperty(req, "socket", { value: { remoteAddress: "192.0.2.8" } });
      expect(hub.handlePublicRequest(req, res, new URL(req.url! + (kind === "query" ? "?code=secret" : ""), "http://localhost"))).toBe(true); expect(res.status).toBe(403);
    }
  });
  it("pairs and polls approval over actual loopback HTTP without browser cookies", async () => {
    const { hub } = context(), p = hub.createPairing(), server = createServer((req, res) => { if (!hub.handlePublicRequest(req, res, new URL(req.url!, "http://localhost"))) { res.writeHead(404); res.end(); } }); servers.push(server);
    server.listen(0, "127.0.0.1"); await once(server, "listening"); const address = server.address(); if (!address || typeof address === "string") throw Error("No port"); const base = `http://127.0.0.1:${address.port}`;
    const post = (path: string, body: unknown) => fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const response = await post("/runtime/v1/pair", { code: p.code, name: "Desk", platform: "win32" }); expect(response.status).toBe(201); const paired = await response.json() as { machineId: string; claimSecret: string };
    const body = { machineId: paired.machineId, claimSecret: paired.claimSecret };
    expect((await post("/runtime/v1/claim", body)).status).toBe(202); hub.approve(paired.machineId, hub.machine(paired.machineId)?.pairingFingerprint);
    const claim = await post("/runtime/v1/claim", body); expect(claim.status).toBe(200); const identity = await claim.json() as { credential: string }; expect(identity.credential).toMatch(/^[a-f0-9]{64}$/);
    expect((await post("/runtime/v1/claim", body)).status).toBe(400);
  });
});

describe("local Linux pairing (#5285)", () => {
  const path = "/ui/runtimes/linux/pairing";
  it("leaves no list or operation on a normal host", () => {
    const { ctx } = context(), admin = adminSession(ctx);
    expect(JSON.parse(admin.run("/ui/runtimes").res.body)).not.toHaveProperty("linuxMachines");
    expect(admin.run(path, "POST").res.status).toBe(404);
  });
  it("requires a current local admin session even after reading the body", async () => {
    const { ctx, hub } = context(true), admin = adminSession(ctx), issue = vi.spyOn(hub.linux!, "issue");
    expect(run(ctx, path, "POST").res.status).toBe(403);
    expect(JSON.parse(run(ctx, "/ui/runtimes").res.body)).not.toHaveProperty("linuxMachines");
    const { res } = admin.run(path, "POST");
    admin.store.revokeByHandle(admin.record.handle);
    await vi.waitFor(() => expect(res.status).toBe(403));
    expect(issue).not.toHaveBeenCalled();
  });
  it("keeps Linux pairing from a gateway administrator who isn't verified there", () => {
    const {ctx,hub}=context(true), store=new WebSessionStore();
    Object.assign(ctx,{webSessions:store});
    const exposureId="e".repeat(32), origin="https://public.example";
    const {sessionId}=store.create({tier:"admin",surface:"gateway",exposureId,label:"link",tokenEpoch:tokenEpoch(token)});
    const linux=hub.linux!;
    const {machineId}=linux.pair({platform:"linux",name:"Build",environment:"wsl2",code:linux.issue().code});
    const pending=linux.list()[0];
    if (!("fingerprint" in pending)) throw Error("missing pending fingerprint");
    const base="/ui/runtimes/linux/"+machineId;
    const gateway=(url:string,method="GET",body={})=>{
      const req=request(url,method,body);
      delete req.headers["x-agend-token"];
      Object.assign(req.headers,{host:"public.example",origin,cookie:`${WEB_SESSION_COOKIE_SECURE}=${sessionId}`,"x-agend-csrf":csrfTokenFor(sessionId)});
      bindGatewayRequest(req,{surface:"gateway",exposureId,expectedOrigin:origin,isCurrent:()=>true});
      const res=new Response(req);
      handleRuntimeRequest(req,res,new URL(url,origin),ctx);
      return res;
    };
    const list=gateway("/ui/runtimes");
    expect(list.status).toBe(200);
    expect(JSON.parse(list.body)).toMatchObject({enabled:true,enrollments:[]});
    expect(JSON.parse(list.body)).not.toHaveProperty("linuxMachines");
    expect(gateway(path,"POST").status).toBe(403);
    expect(gateway(base+"/approve","POST",{fingerprint:pending.fingerprint,acceptPrivileges:true}).status).toBe(403);
    expect(gateway(base+"/revoke","POST").status).toBe(403);
    expect(linux.list()).toMatchObject([{id:machineId,status:"pending",approved:false}]);
  });
  it("binds approval to the selected ID, fingerprint and explicit privileges, then revokes", async () => {
    const { ctx, hub } = context(true), admin = adminSession(ctx);
    const post = async (url: string, body: object, status: number) => {
      const { res } = admin.run(url, "POST", body);
      await vi.waitFor(() => expect(res.status).toBe(status));
      return JSON.parse(res.body);
    };
    const linux = hub.linux!;
    const { code } = await post(path, {}, 201);
    const input = { platform:"linux", name:"Build", environment:"wsl2", code };
    const a = linux.pair(input), b = linux.pair({ ...input, code: linux.issue().code });
    const list = () => JSON.parse(admin.run("/ui/runtimes").res.body).linuxMachines;
    const machines = list();
    expect(machines).toHaveLength(2);
    expect(JSON.stringify(machines)).not.toContain(a.claimSecret);
    expect(JSON.stringify(machines)).not.toContain(code);
    const url = "/ui/runtimes/linux/" + a.machineId;
    const fingerprint = machines[0].fingerprint;
    await post(url+"/approve", { fingerprint }, 400);
    await post(url+"/approve", { fingerprint, acceptPrivileges:false }, 400);
    expect(list()[0].approved).toBe(false);
    await post(url+"/approve", { fingerprint: machines[1].fingerprint, acceptPrivileges:true }, 400);
    expect(list().map((m:any)=>m.approved)).toEqual([false,false]);
    await post(url+"/approve", { fingerprint, acceptPrivileges:true }, 200);
    const claim = linux.claim({ platform:"linux", machineId:a.machineId, claimSecret:a.claimSecret });
    expect(claim.status).toBe("approved");
    await post(url+"/revoke", {}, 200);
    expect(list()).toMatchObject([{ id:a.machineId, status:"revoked" }, { id:b.machineId, approved:false }]);
  });
});

it("keeps Linux placement behind dispatch and the same local session through the body read",async()=>{
  const check="/ui/runtimes/linux/check", save="/ui/runtimes/linux/save";
  for(const {ctx} of [context(),context(true),context(true,true)]){
    const admin=adminSession(ctx);
    expect(JSON.parse(admin.run("/ui/runtimes").res.body)).not.toHaveProperty("linuxLocations");
    for(const path of [check,save]) expect(admin.run(path,"POST").res.status).toBe(404);
  }
  const {ctx,hub}=context(true,true),admin=adminSession(ctx);
  const operation=vi.fn(async()=>({ticket:"test"}));
  ctx.linuxDashboard={linux:hub.linux,machines:()=>[],run:operation} as any;
  expect(JSON.parse(admin.run("/ui/runtimes").res.body).linuxLocations).toEqual([]);
  expect(JSON.parse(run(ctx,"/ui/runtimes").res.body)).not.toHaveProperty("linuxLocations");
  expect(run(ctx,check,"POST").res.status).toBe(403);
  const ok=admin.run(check,"POST").res;
  await vi.waitFor(()=>expect(ok.status).toBe(200));
  const held=admin.run(save,"POST").res;
  admin.store.revokeByHandle(admin.record.handle);
  await vi.waitFor(()=>expect(held.status).toBe(403));
  expect(operation).toHaveBeenCalledOnce();
});

it.each([false,true])("distinguishes a rejected Linux check from session loss during the probe (revoked=%s)",async revoked=>{
  const {ctx,hub}=context(true,true), admin=adminSession(ctx);
  const operation=vi.fn(async()=>{
    if(revoked) admin.store.revokeByHandle(admin.record.handle);
    throw Error("private probe detail");
  });
  ctx.linuxDashboard={linux:hub.linux,machines:()=>[],run:operation} as any;
  const {res}=admin.run("/ui/runtimes/linux/check","POST");
  await vi.waitFor(()=>expect(res.status).not.toBe(0));
  expect(operation).toHaveBeenCalledOnce();
  expect(res.status).toBe(revoked?403:409);
  expect(JSON.parse(res.body)).toEqual({});
});

it("refuses a Linux ticket for a General with a custom name before probing the machine", async () => {
  const { ctx, hub } = context(true, true), admin = adminSession(ctx);
  const linux = hub.linux!, dispatch = linux.dispatch!;
  const probe = vi.spyOn(dispatch, "check").mockResolvedValue(true);
  vi.spyOn(dispatch, "canCheck").mockReturnValue(true);
  const config: import("../src/types.js").InstanceConfig = {
    backend: "codex", working_directory: "/project", general_topic: true, log_level: "info",
    restart_policy: { max_retries: 3, backoff: "linear", reset_after: 60 },
  };
  const changes = new AgentRuntimeChanges({
    config: () => config, defaults: () => ({}), generation: () => "boot", epoch: () => 1,
    transition: vi.fn(), idle: vi.fn(), prepare: vi.fn(), closed: vi.fn(), fresh: vi.fn(), save: vi.fn(), changed: vi.fn(),
  });
  ctx.linuxDashboard = new LinuxDashboard(linux, { changes, available: () => true, commit: vi.fn() });
  const check = async () => {
    const { res } = admin.run("/ui/runtimes/linux/check", "POST", {
      name: "Juniper", revision: changes.describe("Juniper").revision,
      machineId: "22345678-1234-4321-abcd-123456789012", generation: 1,
      backend: "codex", account: "studio", workspace: { kind: "private" }, permission: "read-only",
    });
    await vi.waitFor(() => expect(res.status).not.toBe(0));
    return { status: res.status, body: JSON.parse(res.body) };
  };
  expect(await check()).toEqual({ status: 409, body: {} });
  expect(probe).not.toHaveBeenCalled();
  config.general_topic = false;
  expect(await check()).toEqual({ status: 200, body: { ticket: expect.any(String) } });
  expect(probe).toHaveBeenCalledOnce();
});
