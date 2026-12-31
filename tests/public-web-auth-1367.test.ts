import { WebSigninFailures } from "../src/web-signin-failures.js";
import { EventEmitter } from "node:events";
import { ServerResponse, type IncomingMessage } from "node:http";
import { performance } from "node:perf_hooks";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSessionStore, tokenEpoch, csrfTokenFor } from "../src/web-session.js";
import { GuestLoginCodes, LOGIN_BREAKER_THRESHOLD, WebLoginCodes } from "../src/web-login.js";
import { decideWebGate } from "../src/web-auth.js";
import { handleAuthRequest } from "../src/auth-api.js";
import { bindGatewayRequest } from "../src/web-request-context.js";
import { createPublicWebGateway, isFixedLinkRoute, isPublicWebRoute } from "../src/public-web-gateway.js";
import { handleViewRequest } from "../src/view-api.js";
import { handleSettingsRequest } from "../src/settings-api.js";
import { handleWebRequest } from "../src/web-api.js";
const id = "a".repeat(32), second = "b".repeat(32), token = "c".repeat(48), origin = "https://sample.trycloudflare.com";
const logger = { info: vi.fn(), debug: vi.fn(), error: vi.fn(), warn: vi.fn() };
function request(path: string, method = "GET", headers: Record<string, string> = {}) {
  const req = Object.assign(new EventEmitter(), { method, url: path, headers: { host: "sample.trycloudflare.com", ...headers } as Record<string, string>, destroy: vi.fn() });
  let status = 0, body = ""; const out: any = {};
  const res = { destroyed: false, headersSent: false, setHeader: (k: string, v: any) => { out[k] = v; }, writeHead: (code: number, h = {}) => { status = code; Object.assign(out, h); }, end: (text = "") => { body = text; }, destroy: vi.fn() };
  return { req, res, out, status: () => status, body: () => body, json: () => JSON.parse(body), feed: (value: unknown) => { req.emit("data", Buffer.from(JSON.stringify(value))); req.emit("end"); } };
}
function bind(req: object, current = () => true, exposureId = id) { bindGatewayRequest(req, { surface: "gateway", exposureId, expectedOrigin: origin, isCurrent: current }); }
function trip(codes: WebLoginCodes, audience = "local") {
  for (let n = 0; n < LOGIN_BREAKER_THRESHOLD; n++) {
    if (!codes.hasOutstandingCode) codes.issue({ epoch: tokenEpoch(token), audience });
    codes.redeem("ZZZZZZZZ", tokenEpoch(token), audience);
  }
}
async function flush() { for (let n = 0; n < 20; n++) await Promise.resolve(); }
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
describe("public credential scopes, real auth handlers", () => {
  it("local/header credentials never cross public surface; exact public cookie only", () => {
    const store = new WebSessionStore();
    const local = store.create({ tier: "admin", surface: "local", label: "fixture", tokenEpoch: tokenEpoch(token) });
    const pub = store.create({ tier: "admin", surface: "gateway", exposureId: id, label: "fixture", tokenEpoch: tokenEpoch(token) });
    const h = request("/ui", "GET", { "x-agend-token": token, cookie: `__Host-agend_session=${local.sessionId}` }); bind(h.req);
    expect(decideWebGate(h.req, new URL("/ui", origin), token, store).kind).toBe("reject");
    h.req.headers.cookie = `__Host-agend_session=${pub.sessionId}`;
    expect(decideWebGate(h.req, new URL("/ui", origin), token, store).kind).toBe("allow");
    const next = request("/ui", "GET", { cookie: h.req.headers.cookie }); bind(next.req, () => true, second);
    expect(decideWebGate(next.req, new URL("/ui", origin), token, store).kind).toBe("reject");
    const normal = request("/ui", "GET", { cookie: h.req.headers.cookie });
    expect(decideWebGate(normal.req, new URL("/ui", origin), token, store).kind).toBe("reject");
  });
  it("scope mismatch does not touch idle lifetime; legacy gateway record fails closed", () => {
    let now = 0; const store = new WebSessionStore({ now: () => now });
    const p = store.create({ tier: "admin", surface: "gateway", exposureId: id, label: "fixture", tokenEpoch: tokenEpoch(token) });
    now = 100; expect(store.authenticate(p.sessionId, tokenEpoch(token))).toBeNull(); expect(p.record.lastSeen).toBe(0);
    expect(store.authenticate(p.sessionId, tokenEpoch(token), { surface: "gateway", exposureId: id })?.lastSeen).toBe(100);
    const legacy = store.create({ tier: "admin", surface: "gateway", label: "fixture", tokenEpoch: tokenEpoch(token) });
    expect(store.authenticate(legacy.sessionId, tokenEpoch(token), { surface: "gateway", exposureId: id })).toBeNull();
  });
  it("a candidate session is unusable even with its id until activation", () => {
    const store = new WebSessionStore(); const candidate = store.create({ tier: "admin", surface: "gateway", exposureId: id, label: "fixture", tokenEpoch: tokenEpoch(token), pending: true });
    const scope = { surface: "gateway" as const, exposureId: id };
    expect(store.authenticate(candidate.sessionId, tokenEpoch(token), scope)).toBeNull(); expect(store.list()).toEqual([]);
    expect(store.activate(candidate.sessionId)).toBe(true); expect(store.authenticate(candidate.sessionId, tokenEpoch(token), scope)).not.toBeNull();
  });
  it("pending public credentials never reach disk, including a concurrent local save", () => {
    const dir = mkdtempSync(join(tmpdir(), "agend-public-session-"));
    try {
      const store = new WebSessionStore({ dataDir: dir });
      const local = store.create({ tier: "admin", surface: "local", label: "local", tokenEpoch: tokenEpoch(token) });
      const candidate = store.create({ tier: "admin", surface: "gateway", exposureId: id, label: "phone", tokenEpoch: tokenEpoch(token), pending: true });
      store.flush();
      const path = join(dir, "web-sessions.json");
      expect(JSON.parse(readFileSync(path, "utf8")).sessions.map((r: any) => r.idHash)).toEqual([local.record.idHash]);
      const reloaded = new WebSessionStore({ dataDir: dir });
      expect(reloaded.authenticate(candidate.sessionId, tokenEpoch(token), { surface: "gateway", exposureId: id })).toBeNull();
      expect(store.activate(candidate.sessionId)).toBe(true); store.flush();
      expect(JSON.parse(readFileSync(path, "utf8")).sessions.map((r: any) => r.idHash)).toContain(candidate.record.idHash);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it("single code audience, same breaker; stale failure cannot withdraw newer issuance", () => {
    const codes = new WebLoginCodes({ generate: () => "ABCDEFGH" });
    const local = codes.issue({ epoch: tokenEpoch(token) }); expect(codes.redeem(local.display, tokenEpoch(token), id).kind).toBe("invalid");
    expect(codes.redeem(local.display, tokenEpoch(token)).kind).toBe("ok");
    const a = codes.issue({ epoch: tokenEpoch(token), audience: id }); const b = codes.issue({ epoch: tokenEpoch(token), audience: second });
    codes.revokeIfCurrent(a.issuanceId); expect(codes.redeem(b.display, tokenEpoch(token), second).kind).toBe("ok");
    codes.issue({ epoch: tokenEpoch(token), audience: id }); for (let n = 0; n < 5; n++) codes.redeem("ZZZZZZZZ", tokenEpoch(token), id);
    expect(codes.hasOutstandingCode).toBe(false);
  });
  it("awaits required public notice before activation/cookie; close after await cannot revive", async () => {
    const store = new WebSessionStore(), codes = new WebLoginCodes(); let current = true, finish!: () => void;
    const notice = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    const issued = codes.issue({ epoch: tokenEpoch(token), audience: id, owner: { adapterId: "owner", userId: "admin", chatId: "G" } });
    const h = request("/auth/login", "POST", { origin, "content-type": "application/json", "x-forwarded-proto": "http" }); bind(h.req, () => current);
    handleAuthRequest(h.req as never, h.res as never, new URL(h.req.url, origin), { webToken: token, webSessions: store, webLoginCodes: codes, logger: logger as never, confirmPublicWebLogin: notice });
    h.feed({ code: issued.display }); await flush(); expect(notice).toHaveBeenCalledTimes(1); expect(h.status()).toBe(0);
    expect(store.list()).toEqual([]); expect(h.out["Set-Cookie"]).toBeUndefined();
    current = false; finish(); await flush(); expect(h.status()).toBe(503); expect(store.size).toBe(0); expect(h.out["Set-Cookie"]).toBeUndefined();
  });
  it.each(["admin", "guest"] as const)("M-5982: %s code, the bot's id given to the other chat app while the notice is on its way: no session, no cookie, the code spent", async tier => {
    for (const moved of [true, false]) {
      const store = new WebSessionStore(), codes = new WebLoginCodes(), guests = new GuestLoginCodes(); let app = "discord", finish!: () => void;
      const notice = vi.fn(() => new Promise<void>(resolve => { finish = resolve; })), verify = vi.fn();
      const issued = tier === "admin"
        ? codes.issue({ epoch: tokenEpoch(token), audience: id, owner: { adapterId: "owner", userId: "7", chatId: "G" }, private: true, app: "discord" })
        : guests.issue({ epoch: tokenEpoch(token), audiences: [id], recipient: { adapterId: "owner", userId: "7" }, private: true, app: "discord" })!;
      const signIn = () => {
        const h = request("/auth/login", "POST", { origin, "content-type": "application/json" }); bind(h.req);
        handleAuthRequest(h.req as never, h.res as never, new URL(h.req.url, origin), { webToken: token, webSessions: store, webLoginCodes: codes, webGuestLoginCodes: guests, logger: logger as never,
          guestSignInAllowed: () => true, proofStillOf: (_id, sentBy) => sentBy === app, confirmPublicWebLogin: notice, confirmGuestPublicWebLogin: notice, authorizeSignedInSession: verify });
        h.feed({ code: issued.display }); return h;
      };
      const h = signIn(); await flush(); expect(notice).toHaveBeenCalledTimes(1);
      if (moved) app = "telegram";
      finish(); await flush();
      expect([h.status(), store.size, !!h.out["Set-Cookie"], verify.mock.calls.length]).toEqual(moved ? [503, 0, false, 0] : [200, 1, true, 1]);
      app = "discord";
      const again = signIn(); await flush(); expect(again.status()).toBe(401);
    }
  });
  it.each(["response", "request", "response-property"] as const)("%s disconnect prevents a late notice ACK from activating an orphan session", async side => {
    const dir = mkdtempSync(join(tmpdir(), "agend-public-disconnect-"));
    try {
      const store = new WebSessionStore({ dataDir: dir }), codes = new WebLoginCodes();
      let finish!: () => void; const notice = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
      const create = vi.spyOn(store, "create");
      const issued = codes.issue({ epoch: tokenEpoch(token), audience: id, owner: { adapterId: "owner", userId: "admin", chatId: "G" } });
      const h = request("/auth/login", "POST", { origin, "content-type": "application/json" }); bind(h.req);
      const res = new ServerResponse(h.req as unknown as IncomingMessage);
      handleAuthRequest(h.req as never, res, new URL(h.req.url, origin), { webToken: token, webSessions: store, webLoginCodes: codes, logger: logger as never, confirmPublicWebLogin: notice });
      h.feed({ code: issued.display }); await flush(); expect(notice).toHaveBeenCalledTimes(1);
      const candidate = create.mock.results[0].value.sessionId as string;
      if (side === "response") { res.destroy(); res.emit("close"); }
      else if (side === "request") { Object.assign(h.req, { aborted: true }); h.req.emit("aborted"); }
      else res.destroy(); // Without a socket, no close event: final fence must check liveness too.
      if (side !== "response-property") expect(store.size).toBe(0);
      finish(); await flush();
      expect(store.authenticate(candidate, tokenEpoch(token), { surface: "gateway", exposureId: id })).toBeNull();
      expect(store.size).toBe(0); expect(res.getHeader("Set-Cookie")).toBeUndefined();
      expect(new WebSessionStore({ dataDir: dir }).list()).toEqual([]);
      res.destroy();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it("confirmed public sign-in produces Secure cookie despite forwarded headers, public notice even notify=false", async () => {
    const store = new WebSessionStore(), codes = new WebLoginCodes(); const notice = vi.fn(async () => {}), localNotice = vi.fn();
    const issued = codes.issue({ epoch: tokenEpoch(token), audience: id, owner: { adapterId: "owner", userId: "admin", chatId: "G" } });
    const h = request("/auth/login", "POST", { origin, "content-type": "application/json", "x-forwarded-proto": "http" }); bind(h.req);
    handleAuthRequest(h.req as never, h.res as never, new URL(h.req.url, origin), { webToken: token, webSessions: store, webLoginCodes: codes, logger: logger as never, confirmPublicWebLogin: notice, onWebLogin: localNotice });
    h.feed({ code: issued.display }); await flush(); expect(h.status()).toBe(200); expect(notice).toHaveBeenCalled(); expect(localNotice).not.toHaveBeenCalled();
    expect(h.out["Set-Cookie"]).toMatch(/^__Host-agend_session_[0-9a-f]{16}=.*; Secure$/); expect(store.list()[0]?.surface).toBe("gateway");
  });
  it("never-settling notice fails at 5 seconds and late ACK cannot activate", async () => {
    vi.useFakeTimers(); let mono = 0; vi.spyOn(performance, "now").mockImplementation(() => mono);
    const store = new WebSessionStore(), codes = new WebLoginCodes(); let finish!: () => void;
    const issued = codes.issue({ epoch: tokenEpoch(token), audience: id, owner: { adapterId: "owner", userId: "admin", chatId: "G" } });
    const h = request("/auth/login", "POST", { origin, "content-type": "application/json" }); bind(h.req);
    handleAuthRequest(h.req as never, h.res as never, new URL(h.req.url, origin), { webToken: token, webSessions: store, webLoginCodes: codes, logger: logger as never, confirmPublicWebLogin: () => new Promise(resolve => { finish = resolve; }) });
    h.feed({ code: issued.display }); await flush(); mono = 5000; await vi.advanceTimersByTimeAsync(5000);
    expect(h.status()).toBe(503); finish(); await flush(); expect(store.size).toBe(0); expect(h.out["Set-Cookie"]).toBeUndefined();
  });
  it("public Origin must include the right HTTPS scheme; writes retain CSRF checks", () => {
    const store = new WebSessionStore(); const p = store.create({ tier: "admin", surface: "gateway", exposureId: id, label: "fixture", tokenEpoch: tokenEpoch(token) });
    const h = request("/ui/send", "POST", { origin: origin.replace("https", "http"), cookie: `__Host-agend_session=${p.sessionId}`, "x-agend-csrf": csrfTokenFor(p.sessionId) }); bind(h.req);
    expect(decideWebGate(h.req, new URL("/ui/send", origin), token, store).kind).toBe("reject"); h.req.headers.origin = origin;
    expect(decideWebGate(h.req, new URL("/ui/send", origin), token, store).kind).toBe("allow");
    delete (h.req.headers as any)["x-agend-csrf"]; expect(decideWebGate(h.req, new URL("/ui/send", origin), token, store).kind).toBe("reject");
  });
  it("direct public View reads are gated even when local View is open", () => {
    const h = request("/api/pane/worker"); bind(h.req); const read = vi.fn(() => []);
    const ctx = { webToken: token, webSessions: new WebSessionStore(), fleetConfig: { web: { view_access: "open" }, instances: {} }, classicChannels: { getAll: read } };
    handleViewRequest(h.req as never, h.res as never, new URL(h.req.url, origin), ctx as never);
    expect(h.status()).toBe(401); expect(read).not.toHaveBeenCalled();
    // A valid local control reaches roster evaluation and returns 404, with no FS/tmux/DB.
    const local = request("/api/pane/worker");
    handleViewRequest(local.req as never, local.res as never, new URL(local.req.url, origin), ctx as never);
    expect(local.status()).toBe(404); expect(read).toHaveBeenCalledOnce();
  });
  it("the real public UI handler emits poll-only data and never asks for a preview origin", () => {
    const store = new WebSessionStore(); const p = store.create({ tier: "admin", surface: "gateway", exposureId: id, label: "phone", tokenEpoch: tokenEpoch(token) });
    const h = request("/ui", "GET", { cookie: `__Host-agend_session=${p.sessionId}` }); bind(h.req);
    const previewForUi = vi.fn(() => ({ previewOrigin: "http://private:1" }));
    expect(handleWebRequest(h.req as never, h.res as never, new URL(h.req.url, origin), { webToken: token, webSessions: store, previewForUi } as never)).toBe(true);
    expect(h.status()).toBe(200); expect(h.body()).toContain('data-web-transport="poll"');
    expect(h.body()).toContain('data-preview-origin=""'); expect(previewForUi).not.toHaveBeenCalled();
  });
  it("M-3278 5/5: on the fixed (named) link an admin's page streams (no poll mark); its read-only session and a quick tunnel's admin poll", () => {
    const store = new WebSessionStore();
    const page = (tier: "admin" | "read", named: boolean) => {
      const p = store.create({ tier, surface: "gateway", exposureId: id, label: "phone", tokenEpoch: tokenEpoch(token) });
      const h = request("/ui", "GET", { cookie: `__Host-agend_session=${p.sessionId}` });
      bindGatewayRequest(h.req, { surface: "gateway", named, exposureId: id, expectedOrigin: origin, isCurrent: () => true });
      expect(handleWebRequest(h.req as never, h.res as never, new URL(h.req.url, origin), { webToken: token, webSessions: store } as never)).toBe(true);
      expect(h.status()).toBe(200);
      return h.body().includes('data-web-transport="poll"');
    };
    expect([page("admin", true), page("read", true), page("admin", false)]).toEqual([false, true, true]);
  });
  it("a public Settings body buffered across close cannot save config", async () => {
    const store = new WebSessionStore(); const p = store.create({ tier: "admin", surface: "gateway", exposureId: id, label: "fixture", tokenEpoch: tokenEpoch(token) }); let current = true;
    // A defaults edit (#1620; M-3278: the web settings are an admin's over the link too, below).
    const h = request("/api/settings/fleet/defaults", "PUT", { origin, cookie: `__Host-agend_session=${p.sessionId}`, "x-agend-csrf": csrfTokenFor(p.sessionId) }); bind(h.req, () => current);
    const cfg = { defaults: {}, instances: {} }, save = vi.fn();
    handleSettingsRequest(h.req as never, h.res as never, new URL(h.req.url, origin), { webToken: token, webSessions: store, fleetConfig: cfg, saveFleetConfig: save } as never);
    current = false; h.feed({ model: "x" }); await flush(); expect(save).not.toHaveBeenCalled(); expect(h.status()).toBe(401);
  });
  it("M-3278: a public request to the web settings is an admin session's as anywhere — its body read and saved (#1620)", async () => {
    const store = new WebSessionStore(); const p = store.create({ tier: "admin", surface: "gateway", exposureId: id, label: "fixture", tokenEpoch: tokenEpoch(token) });
    const h = request("/api/settings/fleet/web", "PUT", { origin, cookie: `__Host-agend_session=${p.sessionId}`, "x-agend-csrf": csrfTokenFor(p.sessionId) }); bind(h.req, () => true);
    const cfg = { defaults: {}, instances: {} }, save = vi.fn();
    handleSettingsRequest(h.req as never, h.res as never, new URL(h.req.url, origin), { webToken: token, webSessions: store, fleetConfig: cfg, saveFleetConfig: save } as never);
    h.feed({ echo_to_channel: false }); await flush(); expect(h.status()).toBe(200); expect(save).toHaveBeenCalledTimes(1);
  });
  it("exposure revocation never signs out local sessions", () => {
    const store = new WebSessionStore(); const local = store.create({ tier: "admin", surface: "local", label: "local", tokenEpoch: tokenEpoch(token) });
    const pub = store.create({ tier: "admin", surface: "gateway", exposureId: id, label: "public", tokenEpoch: tokenEpoch(token) });
    expect(store.revokeExposure(id).count).toBe(1); expect(store.authenticate(local.sessionId, tokenEpoch(token))).not.toBeNull(); expect(store.authenticate(pub.sessionId, tokenEpoch(token), { surface: "gateway", exposureId: id })).toBeNull();
  });
  it("a local breaker does not pause a public guest login; an exposure breaker does not pause a local login", async () => {
    const codes = new WebLoginCodes(), guests = new GuestLoginCodes(), store = new WebSessionStore();
    const confirmGuest = vi.fn(async () => {}), confirmAdmin = vi.fn(async () => {});
    trip(codes);
    expect(codes.pausedForMs()).toBeGreaterThan(0); expect(codes.pausedForMs(id)).toBe(0);
    const guest = guests.issue({ epoch: tokenEpoch(token), recipient: { adapterId: "owner", userId: "alice" }, audiences: ["local", id] })!;
    const pub = request("/auth/login", "POST", { origin, "content-type": "application/json" }); bind(pub.req);
    handleAuthRequest(pub.req as never, pub.res as never, new URL(pub.req.url, origin), { webToken: token, webSessions: store, webLoginCodes: codes, webGuestLoginCodes: guests,
      guestSignInAllowed: () => true, logger: logger as never, confirmPublicWebLogin: confirmAdmin, confirmGuestPublicWebLogin: confirmGuest });
    pub.feed({ code: guest.display }); await flush();
    expect(pub.status()).toBe(200); expect(confirmGuest).toHaveBeenCalled(); expect(confirmAdmin).not.toHaveBeenCalled();
    expect(store.list()).toEqual([expect.objectContaining({ tier: "guest", surface: "gateway" })]);

    const other = new WebLoginCodes(), localStore = new WebSessionStore();
    trip(other, id);
    expect(other.pausedForMs(id)).toBeGreaterThan(0); expect(other.pausedForMs()).toBe(0);
    const issued = other.issue({ epoch: tokenEpoch(token) });
    const localOrigin = "http://127.0.0.1:19280";
    const loc = request("/auth/login", "POST", { host: "127.0.0.1:19280", origin: localOrigin, "content-type": "application/json" });
    handleAuthRequest(loc.req as never, loc.res as never, new URL(loc.req.url, localOrigin), { webToken: token, webSessions: localStore, webLoginCodes: other, logger: logger as never });
    loc.feed({ code: issued.display }); await flush();
    expect(loc.status()).toBe(200); expect(localStore.list()).toEqual([expect.objectContaining({ tier: "admin", surface: "local" })]);
  });
});
describe("dedicated gateway manifest and sockets", () => {
  it.each(["/health", "/agent", "/status", "/activity", "/api/activity", "/auth/issue-code", "/restart/worker", "/frame", "/api/settings/unknown"])("excludes %s", path => { for (const method of ["GET", "POST", "PUT"]) expect(isPublicWebRoute(method, path)).toBe(false); });
  // M-3278 (part 5): GET /ui/events is on the list (the gateway passes it on the fixed link only — link-sse-named-m3278).
  it("/ui/events: GET only", () => { expect(isPublicWebRoute("GET", "/ui/events")).toBe(true); for (const m of ["POST", "PUT"]) expect(isPublicWebRoute(m, "/ui/events")).toBe(false); });
  it("real gateway rejects foreign hosts, pre-open data, absolute and malformed targets; closes tracked upgrades after listener", async () => {
    let callback!: (req: any, res: any) => void; const order: string[] = []; let open = false, current = true;
    const server: any = Object.assign(new EventEmitter(), { setTimeout: vi.fn(), listen: (_p: number, host: string, cb: () => void) => { expect(host).toBe("127.0.0.1"); cb(); }, address: () => ({ port: 321 }), close: () => order.push("listener"), closeAllConnections: () => order.push("connections") });
    const dispatch = vi.fn(); const g = createPublicWebGateway({ exposureId: id, isCurrent: () => current, isOpen: () => open, dispatch, create: ((cb: any) => { callback = cb; return server; }) as never });
    await g.listen(); g.setHost("sample.trycloudflare.com");
    const ready = request("/signin"); callback(ready.req, ready.res); expect(ready.status()).toBe(200); expect(ready.body()).toContain(g.readinessMarker);
    const data = request("/view"); callback(data.req, data.res); expect(data.status()).toBe(503); open = true;
    const foreign = request("/ui", "GET", { host: "localhost" }); callback(foreign.req, foreign.res); expect(foreign.status()).toBe(403);
    for (const path of ["http://sample.trycloudflare.com/ui", "//sample.trycloudflare.com/ui", "/api/profile/%ZZ"]) { const h = request(path); callback(h.req, h.res); expect(h.status()).toBe(400); }
    const h = request("/view"); callback(h.req, h.res); expect(dispatch).toHaveBeenCalledTimes(1);
    const socket = Object.assign(new EventEmitter(), { destroy: vi.fn(() => order.push("socket")) }); server.emit("connection", socket); server.emit("upgrade", {}, socket); expect(socket.destroy).toHaveBeenCalled();
    order.length = 0; current = false; g.close(); expect(order).toEqual(["listener", "connections", "socket"]);
    const old = request("/view"); callback(old.req, old.res); expect(old.status()).toBe(403);
  });
});

describe("private failed sign-in audit", () => {
  const audit = "/auth/signin-failures";
  const peer = "192.0.2.5";
  function fixture() {
    const summary = vi.fn(), failures = new WebSigninFailures(summary);
    const sessions = new WebSessionStore(), codes = new WebLoginCodes(), guests = new GuestLoginCodes();
    const ctx = { webToken: token, webSessions: sessions, webLoginCodes: codes, webGuestLoginCodes: guests,
      webSigninFailures: failures, logger: logger as never, guestSignInAllowed: () => false };
    async function attempt(code: string, cf: string, link?: "named" | "quick", totp?: "wrong" | "paused") {
      const path = totp ? "/auth/totp" : "/auth/login";
      const h = request(path, "POST", { origin, "content-type": "application/json", "cf-connecting-ip": cf, "x-forwarded-for": "192.0.2.99" });
      Object.assign(h.req, { socket: { remoteAddress: peer } });
      if (link) bindGatewayRequest(h.req, { surface: "gateway", named: link === "named", exposureId: id, expectedOrigin: origin, isCurrent: () => true });
      handleAuthRequest(h.req as never, h.res as never, new URL(path, origin), { ...ctx,
        totpSignIn: () => totp === "paused" ? { kind: "paused", retryAfterMs: 1000 } : { kind: "wrong" } });
      h.feed({ code }); await flush();
      return h.status();
    }
    function read(tier?: "guest" | "read" | "admin", link = false) {
      const sid = tier && sessions.create({ tier, ...(tier === "guest" ? { owner: { adapterId: "owner", userId: "guest" } } : {}), surface: link ? "gateway" : "local", ...(link ? { exposureId: id } : {}),
        label: "fixture", tokenEpoch: tokenEpoch(token) }).sessionId;
      const h = request(audit, "GET", sid ? { cookie: `__Host-agend_session=${sid}` } : { "x-agend-token": token });
      if (link) bind(h.req);
      handleAuthRequest(h.req as never, h.res as never, new URL(audit, origin), ctx);
      return h;
    }
    return { summary, failures, codes, guests, attempt, read };
  }
  it("uses only listener provenance and a single validated address, and never records a supplied code", async () => {
    vi.useFakeTimers();
    const { attempt, failures, summary, read } = fixture();
    for (const link of ["named", "quick"] as const) {
      expect(await attempt("SECRET42", "2001:db8::7", link)).toBe(401);
    }
    for (const bad of ["", "192.0.2.1, 192.0.2.2", "fe80::1%SECRET42", "invalid"]) await attempt("SECRET42", bad, "named");
    await attempt("SECRET42", "192.0.2.10");
    expect(failures.recent().map(r => r.address)).toEqual([peer, peer, peer, peer, peer, "2001:db8::7", "2001:db8::7"]);
    const local = read("admin");
    expect(local.status()).toBe(200);
    expect(local.out["Cache-Control"]).toBe("no-store");
    expect(local.json().failures).toEqual(failures.recent());
    expect(local.json().failures[0]).toMatchObject({ method: "code", publicLink: false, reason: "invalid" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(summary).toHaveBeenCalledOnce();
    expect(JSON.stringify([local.json(), summary.mock.calls])).not.toContain("SECRET42");
  });
  // #6243: over the fixed public link a verified administrator reads it (verified-fixed-link-6243.test.ts); nobody else over a link.
  it("refuses public admins who aren't verified, guests, read sessions and a header token", () => {
    const { read } = fixture();
    expect([isPublicWebRoute("GET", audit), isFixedLinkRoute("GET", audit)]).toEqual([true, true]);
    for (const r of [read("admin", true), read("guest"), read("read"), read()]) {
      expect([403, 404]).toContain(r.status());
      expect(r.json()).not.toHaveProperty("failures");
    }
  });
  it("records expired codes but excludes successful sign-ins and their codes", async () => {
    vi.useFakeTimers();
    const { attempt, failures, codes } = fixture();
    const expired = codes.issue({ epoch: tokenEpoch(token) });
    vi.advanceTimersByTime(6 * 60_000);
    expect(await attempt(expired.display, peer)).toBe(401);
    const valid = codes.issue({ epoch: tokenEpoch(token) });
    expect(await attempt(valid.display, peer)).toBe(200);
    expect(failures.recent()).toEqual([{ at: Date.now(), address: peer, method: "code", reason: "invalid", publicLink: false }]);
  });
  it("counts refused guests, authenticator failures and pauses without changing the response", async () => {
    vi.useFakeTimers();
    const { attempt, failures, codes, guests } = fixture();
    const guest = guests.issue({ epoch: tokenEpoch(token), recipient: { adapterId: "owner", userId: "guest" }, audiences: [id] })!;
    expect(await attempt(guest.display, peer, "quick")).toBe(401);
    expect(await attempt("000000", peer, "named", "wrong")).toBe(401);
    expect(await attempt("000000", peer, "named", "paused")).toBe(429);
    trip(codes, id);
    expect(await attempt("SECRET42", peer, "quick")).toBe(429);
    expect(failures.recent().map(r => [r.method, r.reason])).toEqual([
      ["code", "paused"], ["authenticator", "paused"], ["authenticator", "invalid"], ["code", "guest"],
    ]);
  });
  it("bounds a flood across changing IPs and drops expired rows", () => {
    vi.useFakeTimers(); vi.setSystemTime(0);
    const { failures, summary } = fixture();
    for (let n = 1; n <= 150; n++) {
      const h = request("/auth/login", "POST", { "cf-connecting-ip": "192.0.2." + n }); bind(h.req);
      failures.record(h.req as never, "code", "invalid");
    }
    expect(failures.recent()).toHaveLength(100);
    expect(failures.recent()[0]?.address).toBe("192.0.2.150");
    vi.advanceTimersByTime(60_000);
    expect(summary).toHaveBeenCalledOnce();
    expect(summary.mock.calls[0]![0].groups).toEqual([expect.objectContaining({ count: 150 })]);
    failures.record(request("/auth/login").req as never, "code", "paused");
    failures.flush();
    vi.advanceTimersByTime(7 * 86400_000 - 60_000);
    expect(summary).toHaveBeenCalledTimes(2);
    expect(failures.recent()).toHaveLength(1);
    vi.advanceTimersByTime(60_000);
    expect(failures.recent()).toHaveLength(0);
  });
});
