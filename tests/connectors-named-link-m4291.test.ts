/**
 * M-4291 (decision 7933bf90; #4946, #4950): Settings → AgEnD connectors over the public link — on the fixed (named) link,
 * for a verified admin only. The temporary link answers 404 before dispatch; anyone else over the link gets 403
 * connectors_local_only (the tab's #4950 line). A change stays a held change: proposed over the link only by that verified
 * admin, and run only as the confirmed replay.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("../src/logger.js", async original => {
  const silent: Record<string, unknown> = new Proxy({}, { get: (_t, key) => (key === "child" ? () => silent : key === "level" ? "silent" : () => {}) });
  return { ...await original<typeof import("../src/logger.js")>(), createLogger: () => silent };
});
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const { createPublicWebGateway, isPublicWebRoute, isPublicConnectorsRoute } = await import("../src/public-web-gateway.js");
const { handleSettingsRequest } = await import("../src/settings-api.js");
const { bindGatewayRequest } = await import("../src/web-request-context.js");
const { WebSessionStore, csrfTokenFor, tokenEpoch } = await import("../src/web-session.js");
const { ConnectorSettings } = await import("../src/connector-settings.js");
const { ConnectorSecrets } = await import("../src/connector-secrets.js");
const { SettingsHttpConfirmation } = await import("../src/settings-http-confirmation.js");
const { FleetManager } = await import("../src/fleet-manager.js");

const TOKEN = "d".repeat(48), HOST = "dash.example.org", EXPOSURE = "f".repeat(32), ORIGIN = `https://${HOST}`;
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** Every connectors route the tab calls, with its method. */
const ROUTES: Array<[string, string]> = [
  ["GET", "/api/settings/connectors"], ["GET", "/api/settings/connectors/import"],
  ["POST", "/api/settings/connectors/stage"], ["POST", "/api/settings/connectors/import/preview"], ["POST", "/api/settings/connectors/import/reveal"],
  ["POST", "/api/settings/connectors/servers/wiki/test"], ["PUT", "/api/settings/connectors/servers/wiki"], ["DELETE", "/api/settings/connectors/servers/wiki"],
  ["PUT", "/api/settings/connectors/servers/wiki/agents"], ["POST", "/api/settings/connectors/servers/wiki/review"],
];

describe("M-4291: the gateway passes AgEnD connectors on the fixed link only", () => {
  it("the route list names each route with its method, and no other method", () => {
    for (const [m, p] of ROUTES) {
      expect([m, p, isPublicWebRoute(m, p)]).toEqual([m, p, true]);
      expect(isPublicConnectorsRoute(m, p)).toBe(true);
    }
    for (const [m, p] of [["DELETE", "/api/settings/connectors"], ["POST", "/api/settings/connectors"], ["GET", "/api/settings/connectors/stage"],
      ["GET", "/api/settings/connectors/servers/wiki"], ["POST", "/api/settings/connectors/servers/wiki"], ["GET", "/api/settings/connectors/servers/wiki/test"],
      ["DELETE", "/api/settings/connectors/servers/wiki/agents"], ["POST", "/api/settings/connectors/servers/wiki/other"], ["GET", "/api/settings/connectors/import/reveal"]] as const) {
      expect([m, p, isPublicWebRoute(m, p)]).toEqual([m, p, false]);
    }
  });

  it("the temporary link's host: 404 before dispatch for every connectors route; the fixed hostname: dispatched", async () => {
    let callback!: (req: unknown, res: unknown) => void;
    const server: any = Object.assign(new EventEmitter(), { setTimeout: vi.fn(), listen: (_p: number, _h: string, cb: () => void) => cb(), address: () => ({ port: 1 }), close() {}, closeAllConnections() {} });
    const dispatch = vi.fn();
    const g = createPublicWebGateway({ hostname: HOST, exposureId: EXPOSURE, isCurrent: () => true, isOpen: () => true, dispatch, create: ((cb: any) => { callback = cb; return server; }) as never });
    await g.listen();
    const call = (host: string, method: string, path: string) => {
      let status = 0;
      callback(Object.assign(new EventEmitter(), { method, url: path, headers: { host } }), { headersSent: false, setHeader() {}, writeHead(c: number) { status = c; }, end() {} });
      return status;
    };
    g.setHost("sample.trycloudflare.com");
    for (const [m, p] of ROUTES) expect([m, p, call("sample.trycloudflare.com", m, p)]).toEqual([m, p, 404]);
    expect(dispatch).not.toHaveBeenCalled();
    g.setHost(HOST);
    for (const [m, p] of ROUTES) call(HOST, m, p);
    expect(dispatch).toHaveBeenCalledTimes(ROUTES.length);
  });
});

function harness(tier: "admin" | "read" = "admin") {
  const dir = mkdtempSync(join(tmpdir(), "m4291-")); dirs.push(dir);
  const fleetConfig = { defaults: {}, instances: { alpha: {} }, mcp_servers: {} } as any;
  const connectors = new ConnectorSettings({ dataDir: dir, config: () => fleetConfig, raw: () => ({ instances: { alpha: {} } }) as any, secrets: new ConnectorSecrets(dir) });
  const sessions = new WebSessionStore();
  const s = sessions.create({ tier, surface: "gateway", exposureId: EXPOSURE, label: "t", tokenEpoch: tokenEpoch(TOKEN) });
  let overLink = true;
  const asked: unknown[] = [];
  const saveFleetConfig = vi.fn();
  const ctx: any = { webToken: TOKEN, webSessions: sessions, fleetConfig, dataDir: dir, logger: { info() {}, warn() {}, debug() {}, error() {} },
    connectors: () => connectors, saveFleetConfig, connectorsOverLink: (req: unknown) => { asked.push(req); return overLink; } };
  const request = (method: string, path: string, json?: unknown, link: { named?: boolean } | null = { named: true }) => new Promise<{ status: number; body: any }>((resolve) => {
    const headers: Record<string, string> = { host: HOST, origin: ORIGIN, cookie: `__Host-agend_session=${s.sessionId}`, "sec-fetch-site": "same-origin",
      "x-agend-csrf": csrfTokenFor(s.sessionId), "content-type": "application/json" };
    const req = Object.assign(new EventEmitter(), { method, url: path, headers, destroy: vi.fn() });
    if (link) bindGatewayRequest(req as never, { surface: "gateway", named: link.named, exposureId: EXPOSURE, expectedOrigin: ORIGIN, isCurrent: () => true });
    let status = 0;
    const res = Object.assign(new EventEmitter(), { headersSent: false, destroyed: false, once() {}, setHeader() {}, writeHead(c: number) { status = c; (res as any).headersSent = true; },
      end: (t = "") => resolve({ status, body: t ? JSON.parse(String(t)) : null }) });
    expect(handleSettingsRequest(req as never, res as never, new URL(path, ORIGIN), ctx)).toBe(true);
    queueMicrotask(() => { req.emit("data", Buffer.from(JSON.stringify(json ?? {}))); req.emit("end"); });
  });
  return { ctx, connectors, saveFleetConfig, request, asked, set: (v: boolean) => { overLink = v; } };
}

describe("M-4291: the handler admits a verified admin on the fixed link only", () => {
  it("a verified admin on the fixed link reads the list and the import list, and tests a server, as on this computer", async () => {
    const h = harness();
    expect(await h.request("GET", "/api/settings/connectors")).toMatchObject({ status: 200, body: { servers: [] } });
    expect((await h.request("GET", "/api/settings/connectors/import")).status).toBe(200);
    expect(h.asked.length).toBeGreaterThanOrEqual(2);
  });

  it("not a verified admin (the settings role says no): 403 connectors_local_only, before any work", async () => {
    const h = harness(); h.set(false);
    const view = vi.spyOn(h.connectors, "view");
    for (const [m, p] of ROUTES) {
      const r = await h.request(m, p, { value: "x" });
      expect([m, p, r.status, r.body?.error]).toEqual([m, p, 403, "connectors_local_only"]);
    }
    expect(view).not.toHaveBeenCalled();
  });

  it("a request that reached the handler from the temporary link is refused too (no context callback says yes)", async () => {
    const h = harness();
    h.ctx.connectorsOverLink = undefined;
    expect(await h.request("GET", "/api/settings/connectors", undefined, { named: false })).toMatchObject({ status: 403, body: { error: "connectors_local_only" } });
  });

  it("a read-only session is refused even where the role check would pass", async () => {
    const h = harness("read");
    expect(await h.request("GET", "/api/settings/connectors")).toMatchObject({ status: 403, body: { error: "admin_required" } });
  });

  it("a role that lapses while the body is read: the answer is refused", async () => {
    const h = harness();
    const stage = vi.spyOn(h.connectors, "stage");
    let calls = 0; h.ctx.connectorsOverLink = () => ++calls === 1;
    expect(await h.request("POST", "/api/settings/connectors/stage", { value: "syn-value" })).toMatchObject({ status: 403, body: { error: "connectors_local_only" } });
    expect(stage).not.toHaveBeenCalled();
  });

  it("a change over the link is never written directly: only as the confirmed replay", async () => {
    const h = harness();
    const server = { type: "stdio", command: "npx", args: ["wiki-mcp@1.2.3"] };
    expect(await h.request("PUT", "/api/settings/connectors/servers/wiki", { server })).toMatchObject({ status: 403, body: { error: "admin_confirmation_required" } });
    expect(await h.request("DELETE", "/api/settings/connectors/servers/wiki")).toMatchObject({ status: 403, body: { error: "admin_confirmation_required" } });
    expect(h.saveFleetConfig).not.toHaveBeenCalled();
  });

  it("this computer's own dashboard is unchanged: no link, no question asked", async () => {
    const h = harness();
    h.ctx.webToken = TOKEN;
    const r = await h.request("GET", "/api/settings/connectors", undefined, null);
    expect(r.status).not.toBe(403);
    expect(h.asked).toEqual([]);
  });
});

describe("M-4291: a change is proposed over the link only by a verified admin", () => {
  function gate(overLink: boolean) {
    const principal = vi.fn(() => null);
    const g = new SettingsHttpConfirmation({} as never, { principal, baseline: async () => { throw Error("not reached"); }, snapshot: () => null,
      connectorsOverLink: () => overLink } as never);
    const propose = (link: { named: boolean } | null) => new Promise<{ status: number; body: any }>((resolve) => {
      const req = Object.assign(new EventEmitter(), { method: "PUT", url: "/api/settings/connectors/servers/wiki", headers: { "content-type": "application/json" }, destroy: vi.fn() });
      if (link) bindGatewayRequest(req as never, { surface: "gateway", named: link.named, exposureId: EXPOSURE, expectedOrigin: ORIGIN, isCurrent: () => true });
      let status = 0;
      const res = Object.assign(new EventEmitter(), { headersSent: false, destroyed: false, once() {}, setHeader() {}, writeHead(c: number) { status = c; (res as any).headersSent = true; },
        end: (t = "") => resolve({ status, body: t ? JSON.parse(String(t)) : null }) });
      expect(g.handle(req as never, res as never, new URL("/api/settings/connectors/servers/wiki", ORIGIN), () => false)).toBe(true);
      queueMicrotask(() => { req.emit("data", Buffer.from(JSON.stringify({ server: { type: "stdio", command: "npx" } }))); req.emit("end"); });
    });
    return { propose, principal };
  }
  it("not a verified admin: 403 connectors_local_only, nothing held", async () => {
    const g = gate(false);
    expect(await g.propose({ named: true })).toMatchObject({ status: 403, body: { error: "connectors_local_only" } });
    expect(await g.propose({ named: false })).toMatchObject({ status: 403, body: { error: "connectors_local_only" } });
  });
  it("a verified admin on the fixed link, and this computer's own page, go on to the held change as before", async () => {
    for (const link of [{ named: true }, null]) {
      const r = await gate(true).propose(link);
      expect(r.body?.error).not.toBe("connectors_local_only");
    }
  });
});

describe("M-4291: FleetManager.connectorsOverLink", () => {
  const ask = (named: boolean | null, ok: boolean | "throw") => {
    const req = Object.assign(new EventEmitter(), { headers: {} });
    if (named !== null) bindGatewayRequest(req as never, { surface: "gateway", named, exposureId: EXPOSURE, expectedOrigin: ORIGIN, isCurrent: () => true });
    const self = { settingsRole: () => { if (ok === "throw") throw Error("boom"); return { role: ok ? { ok: true } : { ok: false, reason: "link_off" }, handle: "h" }; } };
    return (FleetManager.prototype as any).connectorsOverLink.call(self, req);
  };
  it("yes only on the fixed link with the settings role ok", () => {
    expect(ask(true, true)).toBe(true);
    expect(ask(true, false)).toBe(false);
    expect(ask(false, true)).toBe(false);
    expect(ask(null, true)).toBe(false);
    expect(ask(true, "throw")).toBe(false);
  });
});

// ── The leader's B: a stdio command added or changed over the link waits for the General/DM card, or the host ──
const { prepareSettingsEffect } = await import("../src/settings-effect.js");

function planner() {
  const dir = mkdtempSync(join(tmpdir(), "m4291-plan-")); dirs.push(dir);
  const fleetConfig = { defaults: {}, instances: { alpha: {} },
    mcp_servers: { wiki: { type: "stdio", command: "npx", args: ["wiki-mcp@1.2.3"], display_name: "Wiki" }, docs: { type: "http", url: "https://docs.example.invalid/mcp" } } } as any;
  const connectors = new ConnectorSettings({ dataDir: dir, config: () => fleetConfig, raw: () => ({ instances: { alpha: {} } }) as any, secrets: new ConnectorSecrets(dir) });
  const plan = (method: string, path: string, body: unknown = {}) => connectors.plan(method, path, body, "owner");
  return { plan, connectors, fleetConfig };
}

describe("M-4291 B: which connector changes are a stdio command", () => {
  const S = "/api/settings/connectors/servers";
  it("a new stdio server, or a change to its command, arguments or environment, is", () => {
    const { plan } = planner();
    expect(plan("PUT", `${S}/fresh`, { server: { type: "stdio", command: "node", args: ["x.js"] } }).stdioCommand).toBe(true);
    expect(plan("PUT", `${S}/wiki`, { server: { type: "stdio", command: "npx", args: ["wiki-mcp@1.2.4"], display_name: "Wiki" } }).stdioCommand).toBe(true);
    expect(plan("PUT", `${S}/wiki`, { server: { type: "stdio", command: "bash", args: ["wiki-mcp@1.2.3"], display_name: "Wiki" } }).stdioCommand).toBe(true);
    expect(plan("PUT", `${S}/wiki`, { server: { type: "stdio", command: "npx", args: ["wiki-mcp@1.2.3"], display_name: "Wiki", env: { WIKI_MODE: "write" } } }).stdioCommand).toBe(true);
    expect(plan("PUT", `${S}/docs`, { server: { type: "stdio", command: "npx", args: ["docs-mcp"] } }).stdioCommand).toBe(true);   // web address → a command
  });
  it("a renamed stdio server, an HTTP server, agents, removal and a tools review are not", () => {
    const { plan } = planner();
    expect(plan("PUT", `${S}/wiki`, { server: { type: "stdio", command: "npx", args: ["wiki-mcp@1.2.3"], display_name: "Team wiki" } }).stdioCommand).toBeUndefined();
    expect(plan("PUT", `${S}/web`, { server: { type: "http", url: "https://web.example.invalid/mcp" } }).stdioCommand).toBeUndefined();
    expect(plan("PUT", `${S}/wiki/agents`, { agents: ["alpha"], fleet_default: false }).stdioCommand).toBeUndefined();
    expect(plan("DELETE", `${S}/wiki`).stdioCommand).toBeUndefined();
    expect(plan("POST", `${S}/wiki/review`, { hash: "a".repeat(64) }).stdioCommand).toBeUndefined();
  });
  it("the held change's effect carries it, and only for those", () => {
    const { connectors, fleetConfig } = planner();
    const ctx: any = { config: fleetConfig, classic: null, connectorChange: (m: string, p: string, b: unknown, binding: string) => connectors.plan(m, p, b, binding) };
    const fresh = prepareSettingsEffect("PUT", `${S}/fresh`, { server: { type: "stdio", command: "node", args: ["x.js"] } }, ctx, "owner");
    expect(fresh.diff?.stdioCommand).toBe(true);
    const web = prepareSettingsEffect("PUT", `${S}/web`, { server: { type: "http", url: "https://web.example.invalid/mcp" } }, ctx, "owner");
    expect(web.diff?.stdioCommand).toBeUndefined();
  });
});

describe("M-4291 B: proposed over the link, it is held for the General/DM card or the host", () => {
  function gate(link: { named: boolean } | null, server: unknown) {
    const { connectors, fleetConfig } = planner();
    const proposals: any[] = [];
    const store: any = {
      findRequest: () => null,
      propose: (p: any) => { proposals.push(p); return { view: { id: "1".repeat(32), state: "pending", summary: [] }, reused: false }; },
      get: () => null,
    };
    const principal = { id: "sess", label: "Owner", source: link ? "public_link" : "web_session", current: () => true, requester: { handle: "h", label: "Owner" }, localAdmin: () => true };
    const g = new SettingsHttpConfirmation(store, { principal: () => principal,
      baseline: async () => ({ config: fleetConfig, classic: null, fingerprint: "f", connectorChange: (m: string, p: string, b: unknown, binding: string) => connectors.plan(m, p, b, binding) }),
      snapshot: () => null, connectorsOverLink: () => true, selfConfirm: () => null } as never);
    return new Promise<{ status: number; proposals: any[] }>((resolve) => {
      const req = Object.assign(new EventEmitter(), { method: "PUT", url: "/api/settings/connectors/servers/fresh", headers: { "content-type": "application/json" }, destroy: vi.fn() });
      if (link) bindGatewayRequest(req as never, { surface: "gateway", named: link.named, exposureId: EXPOSURE, expectedOrigin: ORIGIN, isCurrent: () => true });
      let status = 0;
      const res = Object.assign(new EventEmitter(), { headersSent: false, destroyed: false, once() {}, setHeader() {}, writeHead(c: number) { status = c; (res as any).headersSent = true; },
        end: () => resolve({ status, proposals }) });
      expect(g.handle(req as never, res as never, new URL("/api/settings/connectors/servers/fresh", ORIGIN), () => false)).toBe(true);
      queueMicrotask(() => { req.emit("data", Buffer.from(JSON.stringify({ server }))); req.emit("end"); });
    });
  }
  const STDIO = { type: "stdio", command: "node", args: ["x.js"] }, HTTP = { type: "http", url: "https://web.example.invalid/mcp" };
  it("a stdio command over the fixed link: held, marked host-or-card", async () => {
    const r = await gate({ named: true }, STDIO);
    expect(r.status).toBe(202);
    expect(r.proposals.map(p => p.hostOrCardOnly)).toEqual([true]);
  });
  it("the same change on this computer's own page, or an HTTP server over the link: held as before, not marked", async () => {
    expect((await gate(null, STDIO)).proposals.map(p => p.hostOrCardOnly)).toEqual([undefined]);
    expect((await gate({ named: true }, HTTP)).proposals.map(p => p.hostOrCardOnly)).toEqual([undefined]);
  });
});

describe("M-4291 B: no browser off the AgEnD computer confirms it — no Apply now, no code", () => {
  const actor = { adapter_id: "host", user_id: "host" };
  const self = (onHost: boolean, strict = false) => ({
    settingsRole: () => ({ role: { ok: true, actor, account: false, onHost, outsideSession: false }, handle: "h" }),
    settingsCodeRole: () => ({ role: { ok: true, actor, account: false, onHost, outsideSession: false }, handle: "h" }),
    strictFor: () => strict, settingsRemoteNoticeKind: () => null, logger: { info() {} },
    webRemoteAccess: () => ({ isEnrolled: () => true }),
  });
  const store = (flag: boolean) => ({ hostOrCardOnly: () => flag, codePolicy: () => null, opensLink: () => false });
  const P = FleetManager.prototype as any;
  it("Apply now: refused off the computer when marked; offered on it, and for an unmarked change", () => {
    expect(P.settingsSelfConfirmation.call(self(false), store(true), {}, "id")).toBeNull();
    expect(P.settingsSelfConfirmation.call(self(true), store(true), {}, "id")).not.toBeNull();
    expect(P.settingsSelfConfirmation.call(self(false), store(false), {}, "id")).not.toBeNull();
  });
  it("the authenticator code: never asked for a marked change (the page names the General card), still for others", () => {
    expect(P.settingsTotpState.call(self(false, true), store(true), {}, "id")).toBeNull();
    expect(P.settingsTotpState.call(self(false, true), store(false), {}, "id")).toBe("ready");
    expect(P.settingsCodeSession.call(self(false, true), store(true), {}, "id")).toBeNull();
  });
});
