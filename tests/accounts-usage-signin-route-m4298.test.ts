/**
 * M-4298: POST /ui/accounts/claude-usage — a setup-token profile's usage-only sign-in: `{ profile, keepAlive }` sets its
 * Keep sign-in alive switch, `{ profile, disconnect: true }` signs it out and removes it. Dispatched before the accounts
 * prefix (whose `POST /ui/accounts/<backend>` would read "claude-usage" as a backend); Keep sign-in alive's own gate: the
 * signed-in admin session only (never the CLI's token, a read or guest session, no CSRF). The sign-in window's check
 * carries `usage` only with a profile.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer, request, type Server } from "node:http";
import { bindGatewayRequest } from "../src/web-request-context.js";
import { WebSessionStore, csrfTokenFor, tokenEpoch } from "../src/web-session.js";
import { handleWebRequest, type WebApiContext } from "../src/web-api.js";

describe("POST /ui/accounts/claude-usage", () => {
  const servers: Server[] = [];
  afterEach(async () => { for (const s of servers.splice(0)) await new Promise<void>(r => s.close(() => r())); });
  async function fixture(gateway = false, named = false) {
    const exposureId = "e".repeat(32);
    const token = "usage-signin-scratch-token";
    const sessions = new WebSessionStore({});
    const add = vi.fn(() => ({ ok: true } as any));
    const keep = vi.fn((_p: string, _e: boolean, _by: string) => true);
    const disconnect = vi.fn(async (_p: string, _by: string) => true);
    const renew = vi.fn(async (_p: string, current: () => boolean) => current() ? "renewed" : null);
    const check = vi.fn(async () => ({ message: "x" }));
    const refresh = vi.fn(async (_id: string, _generation: number, _current: () => boolean, _renewIfDue: boolean) => ({ providers: [], result: null }));
    const copies = vi.fn(async (_action: unknown, current: () => boolean) => current() ? { rows: [], total: 0 } : null);
    const info = vi.fn();
    const ctx = { accountTranscriptCopies: copies, logger: { info }, usageRefreshContext: (id: string) => id === "claude:work"
      ? { profile: "work", source: "statusline" } : null, refreshAccountUsage: refresh, webToken: token, webSessions: sessions, addAccountProfile: add, setUsageSigninKeepAlive: keep, disconnectUsageSignin: disconnect, renewUsageSignin: renew,
      webBackendLogins: { check, view: () => null } } as unknown as WebApiContext;
    const server = createServer((req, res) => {
      if (gateway) bindGatewayRequest(req, { surface: "gateway", exposureId, expectedOrigin: origin, isCurrent: () => true, ...(named ? { named: true } : {}) });
      if (!handleWebRequest(req, res, new URL(req.url!, "http://localhost"), ctx)) { res.writeHead(404); res.end(); } });
    servers.push(server);
    await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const session = (tier: "admin" | "read" | "guest" = "admin") => {
      const made = sessions.create({ tier, surface: gateway ? "gateway" : "local", ...(gateway ? { exposureId } : {}), label: "Firefox on Linux", tokenEpoch: tokenEpoch(token), ...(tier === "guest" ? { owner: { adapterId: "discord", userId: "g1" } } : {}) });
      return { cookie: (gateway ? "__Host-" : "") + `agend_session=${made.sessionId}`, origin, "x-agend-csrf": csrfTokenFor(made.sessionId), "content-type": "application/json" } as Record<string, string>;
    };
    const call = (method: string, headers: Record<string, string>, body?: unknown, path = "/ui/accounts/claude-usage") => new Promise<{ status: number; body: any }>((resolve, reject) => {
      const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
      const r = request(`${origin}${path}`, { method, headers: { ...headers, ...(data ? { "content-length": String(data.length) } : {}) } }, res => {
        const chunks: Buffer[] = []; res.on("data", c => chunks.push(c));
        res.on("end", () => { const raw = Buffer.concat(chunks).toString(); resolve({ status: res.statusCode!, body: raw ? JSON.parse(raw) : null }); });
      });
      r.on("error", reject); r.end(data);
    });
    return { info, sessions, copies, refresh, add, keep, disconnect, renew, check, token, origin, session, call };
  }

  it("accepts only admin CSRF requests with a receipt ID, never a supplied transcript path", async () => {
    const f = await fixture(), path = "/ui/accounts/transcript-copies";
    const body = { action: "clean", id: "38875b68-1cbc-4cb3-942c-9fe07036a6db" };
    const missing = f.session();
    delete missing["x-agend-csrf"];
    for (const headers of [missing, f.session("read"), f.session("guest")]) {
      expect((await f.call("POST", headers, body, path)).status).toBeGreaterThanOrEqual(400);
    }
    expect((await f.call("POST", f.session(), { ...body, path: "other" }, path)).status).toBe(400);
    expect(f.copies).not.toHaveBeenCalled();
    expect((await f.call("POST", f.session(), body, path)).status).toBe(200);
    expect(f.copies).toHaveBeenCalledWith(body, expect.any(Function));
  });

  it("requires admin and CSRF, and distinguishes an explicit quota-aware press from an older tab", async () => {
    const f = await fixture(), path = "/ui/accounts/usage-refresh?keys=1", body = { id: "claude:work" };
    for (const tier of ["guest", "read"] as const) expect((await f.call("POST", f.session(tier), body, path)).status).toBe(403);
    const { "x-agend-csrf": _csrf, ...headers } = f.session();
    expect((await f.call("POST", headers, body, path)).status).toBe(401);
    expect((await f.call("POST", f.session(), { ...body, renew: true }, path)).status).toBe(400);
    expect(f.refresh).not.toHaveBeenCalled();
    expect((await f.call("POST", f.session(), body, path)).status).toBe(200);
    expect(f.refresh).toHaveBeenCalledWith(body.id, 1, expect.any(Function), false, true);
    expect((await f.call("POST", f.session(), { ...body, renewIfDue: true }, path)).status).toBe(200);
    expect(f.refresh).toHaveBeenLastCalledWith(body.id, 1, expect.any(Function), false, true);
    const renewal = { ...body, action: "renew-usage-signin" };
    expect((await f.call("POST", f.session(), { ...renewal, renewIfDue: true }, path)).status).toBe(400);
    expect((await f.call("POST", f.session(), renewal, path)).status).toBe(200);
    expect(f.refresh).toHaveBeenLastCalledWith(body.id, 1, expect.any(Function), true, true);
    expect(f.renew).not.toHaveBeenCalled();
  });
  it("keeps the existing scope for a temporary-link admin pressing refresh", async () => {
    const f = await fixture(true);
    const result = await f.call("POST", f.session(), { id: "codex" }, "/ui/accounts/usage-refresh?keys=1");
    expect(result.status).toBe(200);
    expect(f.refresh).toHaveBeenCalledWith("codex", 1, expect.any(Function), false, false);
  });
  it("lets a fixed-link admin refresh an account without agents, as locally (M-4753)", async () => {
    const f = await fixture(true, true);
    const result = await f.call("POST", f.session(), { id: "codex" }, "/ui/accounts/usage-refresh?keys=1");
    expect(result.status).toBe(200);
    expect(f.refresh).toHaveBeenCalledWith("codex", 1, expect.any(Function), false, true);
  });
  it("logs the failed press with only the known profile, reading source and HTTP status", async () => {
    const f = await fixture(), headers = f.session(), path = "/ui/accounts/usage-refresh";
    const press = (id = "claude:work") => f.call("POST", headers, { id }, path);
    await press();
    expect(f.info).not.toHaveBeenCalled();
    f.refresh.mockResolvedValueOnce(null as any);
    expect((await press()).status).toBe(409);
    expect(f.info).toHaveBeenCalledWith({ profile: "work", source: "statusline", status: 409 }, "Account usage refresh failed");
    f.refresh.mockRejectedValueOnce(new Error("private detail"));
    expect((await press()).status).toBe(500);
    expect(f.info).toHaveBeenCalledWith({ profile: "work", source: "statusline", status: 500 }, "Account usage refresh failed");
    f.refresh.mockResolvedValueOnce(null as any);
    await press("claude:untrusted");
    expect(JSON.stringify(f.info.mock.calls)).not.toMatch(/private detail|untrusted|agend_session/);
  });

  it("records a dropped connection once without logging error text", async () => {
    const f = await fixture();
    let release!: () => void;
    const logged = new Promise<void>(resolve => f.info.mockImplementationOnce(() => resolve()));
    const r = request(f.origin + "/ui/accounts/usage-refresh", { method: "POST", headers: f.session() });
    r.on("error", () => {});
    f.refresh.mockImplementationOnce(async () => {
      r.destroy();
      await new Promise<void>(resolve => { release = resolve; });
      return { providers: [], result: null };
    });
    r.end(JSON.stringify({ id: "claude:work" }));
    try {
      await logged;
      expect(f.info).toHaveBeenCalledWith({ profile: "work", source: "statusline", transport: "client_disconnected" }, "Account usage refresh failed");
    } finally { release?.(); }
  });

  it("withdraws fallback permission and refuses the response when a refresh session is revoked", async () => {
    const f = await fixture(), headers = f.session();
    const fallback = vi.fn();
    f.refresh.mockImplementationOnce(async (_id, _generation, current, renewIfDue) => {
      expect(current()).toBe(true);
      f.sessions.revokeAll();
      if (renewIfDue && current()) fallback();
      return { providers: [], result: null };
    });
    expect(await f.call("POST", headers, { id: "claude:work", action: "renew-usage-signin" }, "/ui/accounts/usage-refresh"))
      .toEqual({ status: 409, body: { error: "accounts_session_changed" } });
    expect(fallback).not.toHaveBeenCalled();
  });

  it("the admin session sets the switch and disconnects — never + Add account", async () => {
    const f = await fixture();
    expect(await f.call("POST", f.session(), { profile: "work", keepAlive: false })).toEqual({ status: 200, body: { ok: true } });
    expect(f.keep).toHaveBeenCalledWith("work", false, "Firefox on Linux");
    expect(await f.call("POST", f.session(), { profile: "work", disconnect: true })).toEqual({ status: 200, body: { ok: true } });
    expect(f.disconnect).toHaveBeenCalledWith("work", "Firefox on Linux");
    f.disconnect.mockResolvedValueOnce(false);
    expect(await f.call("POST", f.session(), { profile: "work", disconnect: true })).toEqual({ status: 404, body: { error: "usage_signin_not_found" } });
    expect(f.add).not.toHaveBeenCalled();
  });
  it("no session, the CLI's token, a read or guest session, no CSRF header, another method: refused, nothing called", async () => {
    const f = await fixture(), body = { profile: "work", disconnect: true };
    expect((await f.call("POST", { origin: f.origin, "content-type": "application/json" }, body)).status).toBe(401);
    expect(await f.call("POST", { "x-agend-token": f.token, origin: f.origin, "content-type": "application/json" }, body)).toMatchObject({ status: 403, body: { error: "accounts_need_a_local_admin" } });
    for (const tier of ["read", "guest"] as const) expect((await f.call("POST", f.session(tier), body)).status, tier).toBe(403);
    const { "x-agend-csrf": _c, ...noCsrf } = f.session();
    expect((await f.call("POST", noCsrf, body)).status).toBe(401);
    expect((await f.call("GET", f.session())).status).toBe(405);
    expect([f.keep.mock.calls.length, f.disconnect.mock.calls.length, f.add.mock.calls.length]).toEqual([0, 0, 0]);
  });
  it.each(["revoked", "replaced"])("refuses the result when the original admin is %s during renewal", async mode => {
    const f = await fixture(), headers = f.session();
    const other = f.sessions.create({ tier: "admin", surface: "local", label: "Other admin", tokenEpoch: tokenEpoch(f.token) });
    let stillCurrent: boolean | undefined;
    f.renew.mockImplementationOnce(async (_profile, current) => {
      vi.spyOn(f.sessions, "authenticate").mockReturnValue(mode === "revoked" ? null : other.record);
      stillCurrent = current();
      return "renewed";
    });
    expect(await f.call("POST", headers, { profile: "work", renew: true })).toEqual({
      status: 409, body: { error: "accounts_session_changed" },
    });
    expect(stillCurrent).toBe(false);
  });
  it("only an admin session with CSRF can request a manual renewal", async () => {
    const f = await fixture(), body = { profile: "work", renew: true };
    const { "x-agend-csrf": _csrf, ...noCsrf } = f.session();
    for (const headers of [noCsrf, f.session("read"), f.session("guest"), { "x-agend-token": f.token, origin: f.origin, "content-type": "application/json" }]) {
      expect((await f.call("POST", headers, body)).status).toBeGreaterThanOrEqual(400);
    }
    expect(f.renew).not.toHaveBeenCalled();
    expect(await f.call("POST", f.session(), body)).toEqual({ status: 200, body: { ok: true, result: "renewed" } });
    expect(f.renew).toHaveBeenCalledWith("work", expect.any(Function));
    expect(f.keep).not.toHaveBeenCalled();
    expect(f.disconnect).not.toHaveBeenCalled();
  });
  it("a strict body", async () => {
    const f = await fixture(), a = f.session();
    for (const bad of [{ profile: "work", renew: false }, { profile: "work", renew: true, disconnect: true }, { profile: "work", renew: true, prompt: "x" }, { profile: "work" }, { profile: "work", keepAlive: "no" }, { profile: "work", disconnect: false }, { profile: "work", keepAlive: true, disconnect: true }, { keepAlive: true }, { profile: "", keepAlive: true }]) {
      expect((await f.call("POST", a, bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect([f.keep.mock.calls.length, f.disconnect.mock.calls.length]).toEqual([0, 0]);
  });
  it("the sign-in window's check carries `usage` only with a profile", async () => {
    const f = await fixture(), a = f.session();
    expect((await f.call("POST", a, { backend: "claude-code", profile: "work", usage: true }, "/ui/backend-login/check")).status).toBe(200);
    expect(f.check).toHaveBeenLastCalledWith(expect.objectContaining({ label: "Firefox on Linux" }), "claude-code", "work", true);
    expect((await f.call("POST", a, { backend: "claude-code", usage: true }, "/ui/backend-login/check")).status).toBe(400);
    expect((await f.call("POST", a, { backend: "claude-code", profile: "work", usage: false }, "/ui/backend-login/check")).status).toBe(400);
    expect(f.check).toHaveBeenCalledTimes(1);
  });
});
