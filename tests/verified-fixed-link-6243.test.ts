/**
 * #6243: Settings items over the fixed public link, on a real Fleet object behind the same handlers the server uses.
 * - One check (FleetManager.verifiedLinkAdmin) says who is a verified administrator there; the routes, the held change, its
 *   Apply and the page's mark all read it.
 * - The failed sign-ins, the clock and "Revoke other devices' authorization" need that; the first-use guide an admin session.
 * - What stops a change between asking and applying: the link closed, the authorization revoked or run out, the admin right
 *   gone, "Only the AgEnD computer can authorize" turned on.
 * - The temporary link has none of the opened items.
 */
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import yaml from "js-yaml";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("node:child_process", async original => ({ ...await original<typeof import("node:child_process")>(),
  spawn: () => { throw Error("No process"); }, execFile: () => { throw Error("No CLI"); }, execFileSync: () => { throw Error("No CLI"); }, execSync: () => { throw Error("No CLI"); }, spawnSync: () => { throw Error("No CLI"); } }));
vi.mock("../src/tmux-manager.js", async original => ({ ...await original<typeof import("../src/tmux-manager.js")>(), TmuxManager: new Proxy({}, { get: () => () => { throw Error("No tmux"); } }) }));
vi.mock("../src/logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn(), child() { return this; } }) }));
import { AccessManager } from "../src/channel/access-manager.js";
import { FleetManager } from "../src/fleet-manager.js";
import { handleAuthRequest } from "../src/auth-api.js";
import { handleSettingsRequest } from "../src/settings-api.js";
import { handleWebRequest, serveAppShell } from "../src/web-api.js";
import { createPublicWebGateway, isFixedLinkRoute, isPublicWebRoute } from "../src/public-web-gateway.js";
import { HOST_CLOCK_SYNC_PATH, linkVerifiedChange } from "../src/settings-effect.js";
import { WEB_CSRF_HEADER } from "../src/web-auth.js";
import { guestRouteDecision } from "../src/web-guest-access.js";
import { bindGatewayRequest } from "../src/web-request-context.js";
import { csrfTokenFor, tokenEpoch } from "../src/web-session.js";

const TOKEN = "c".repeat(48), HOST = "agend.example.com", QUICK = "sample.trycloudflare.com", EXPOSURE = "e".repeat(32);
const FAILURES = "/auth/signin-failures", CLOCK = "/api/settings/host-clock", REVOKE = "/api/settings/web-authority/revoke", LIMITS = "/api/settings/fleet/appearance", HW = { method: "hwclock" };
const roots: string[] = [], fleets: Array<{ fm: FleetManager; any: any }> = [];
afterEach(() => {
  for (const f of fleets.splice(0)) { for (const p of f.any.pendingNonceButtons.values()) clearTimeout(p.timer); f.any.settingsConfirmation?.store?.close?.(); f.fm.stormWindow.shutdown(); f.fm.spawnGate.shutdown(); }
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
  vi.useRealTimers(); vi.restoreAllMocks();
});
interface Who { tier?: "admin" | "read" | "guest"; link?: "fixed" | "temporary" | null; verified?: boolean; user?: string }

function fleet() {
  const dir = mkdtempSync(join(tmpdir(), "agend-6243-")); roots.push(dir);
  const fm = new FleetManager(dir), any = fm as any;
  const channel = { id: "a", type: "telegram", mode: "topic", bot_token_env: "T", group_id: "-1001", access: { mode: "locked", allowed_users: ["1", "2"] } };
  const config = { defaults: { backend: "codex" }, channels: [channel], instances: { general_a: { working_directory: dir, general_topic: true, channel_id: "a", topic_id: 1 } },
    web: { public_link: { hostname: HOST }, verified_authority: { enabled: true } } };
  any.configPath = join(dir, "fleet.yaml"); writeFileSync(any.configPath, yaml.dump(config)); fm.fleetConfig = config as never;
  const adapter = Object.assign(new EventEmitter(), { id: "a", type: "telegram", notifyAlert: vi.fn(async (chatId: string) => ({ chatId, messageId: "prompt" })),
    editMessageRemoveButtons: vi.fn(async () => {}), sendText: vi.fn(async () => ({ chatId: "-1001", messageId: "notice" })) });
  fm.adapter = adapter as never; fm.adapters.set("a", adapter as never);
  fm.worlds.set("a", { id: "a", adapter, groupId: "-1001", channelConfig: channel, accessManager: new AccessManager(channel.access as never, join(dir, "a.json")) } as never);
  any.adapterState.set("a", { status: "connected", retryCount: 0 });
  vi.spyOn(any, "notifyFleetError").mockReturnValue(true);
  writeFileSync(join(dir, "web.token"), TOKEN, { mode: 0o600 }); any.initializeWebSessions();
  const ran: string[] = [], timesyncd = { on: false, probe: async () => {} };
  any.hostClockDeps = () => ({ platform: "linux", host: { env: {}, osRelease: "6.8.0-generic", binfmt: [], exists: () => false }, now: Date.now, steady: () => 0, uid: () => 0, procStatus: () => null,
    readable: () => true, exists: () => timesyncd.on, sleep: async () => {}, run: async (file: string, args: string[] = []) => { ran.push([file, ...args].join(" ").trim()); if (args[0] === "is-active") await timesyncd.probe(); return { ok: true, stdout: file === "timedatectl" ? "NTP=yes\nNTPSynchronized=yes\n" : "" }; } });
  const setupCheck = { view: () => ({ state: "open", agent: "helper" }), start: vi.fn(() => ({ state: "waiting", agent: "helper" })), later: vi.fn(), dismiss: vi.fn(), putAway: false, dismissed: false };
  any.setupCheck = () => ({ ...setupCheck, frame: () => ({}) });
  const links = { fixed: true, temporary: true };
  /** A browser: its own session, over the link it signed in on; `verified`: its account confirmed it. */
  const browser = (who: Who = {}) => {
    const link = who.link === undefined ? "fixed" : who.link, tier = who.tier ?? "admin", host = link === "fixed" ? HOST : link ? QUICK : "127.0.0.1:19280", origin = `${link ? "https" : "http"}://${host}`;
    const s = any.webSessions.create({ tier, surface: link ? "gateway" : "local", ...(link ? { exposureId: EXPOSURE } : {}), label: "phone", tokenEpoch: tokenEpoch(TOKEN), ...(tier === "read" ? {} : { owner: { adapterId: "a", userId: who.user ?? "1" } }) });
    if (who.verified !== false && tier === "admin") expect(any.authorizeWebSession(s.record, link === "fixed" ? "named_link" : link ? "quick_link" : "loopback", !!link)).toMatchObject({ ok: true });
    const request = (method: string, path: string): any => {
      const req = Object.assign(new EventEmitter(), { method, url: path, socket: { remoteAddress: "127.0.0.1" }, destroy: vi.fn(), resume: vi.fn(), headers: { host, origin, "sec-fetch-site": "same-origin", "content-type": "application/json",
        cookie: `${link ? "__Host-" : ""}agend_session=${s.sessionId}`, [WEB_CSRF_HEADER]: csrfTokenFor(s.sessionId), "idempotency-key": `${method} ${path} ${Math.random()}` } });
      if (link) bindGatewayRequest(req, { surface: "gateway", ...(link === "fixed" ? { named: true } : {}), exposureId: EXPOSURE, expectedOrigin: origin, isCurrent: () => links[link] });
      return req;
    };
    const call = (method: string, path: string, body?: unknown, beforeBody?: () => void) => new Promise<{ status: number; body: any }>((resolve, reject) => {
      const req = request(method, path), url = new URL(path, "http://localhost");
      let status = 0; const res: any = Object.assign(new EventEmitter(), { headersSent: false, destroyed: false, setHeader() {}, writeHead(c: number) { status = c; this.headersSent = true; return this; },
        end(t = "") { resolve({ status, body: t ? JSON.parse(String(t)) : null }); } });
      const next = (q: any, r: any, u: URL) => handleSettingsRequest(q, r, u, any) || handleWebRequest(q, r, u, any);
      try {
        if (!(handleAuthRequest(req, res, url, any) || any.settingsGate().handle(req, res, url, next) || next(req, res, url))) resolve({ status: 404, body: null });
        queueMicrotask(() => { beforeBody?.(); if (body !== undefined) req.emit("data", Buffer.from(JSON.stringify(body))); req.emit("end"); });
      } catch (e) { reject(e); }
    });
    return { record: s.record, req: request("GET", "/ui"), call };
  };
  const web = () => (fm.fleetConfig as any).web.verified_authority;
  return { fm, any, browser, ran, timesyncd, links, setupCheck, web, demote: () => { channel.access.allowed_users = ["2"]; }, store: () => any.settingsGate().store };
}
const mine = () => { const f = fleet(); fleets.push(f); return f; };

describe("who is a verified administrator over the fixed link", () => {
  it("the account confirmed this browser and is an administrator", () => {
    const f = mine(); expect(f.fm.verifiedLinkAdmin(f.browser().req)).toBe(true);
  });
  it.each<[string, Who]>([["an administrator this browser isn't confirmed for", { verified: false }], ["a read-only session", { tier: "read" }], ["a guest", { tier: "guest" }],
    ["a verified administrator over the temporary link", { link: "temporary" }], ["one on the AgEnD computer (no link to judge)", { link: null }]])("not %s", (_what, who) => {
    const f = mine(); expect(f.fm.verifiedLinkAdmin(f.browser(who).req)).toBe(false);
  });
  it.each<[string, (f: ReturnType<typeof fleet>) => void]>([
    ["the link closed", f => { f.links.fixed = false; }], ["authorization was revoked", f => { f.fm.revokeWebAuthority(); }],
    ["the account is no administrator any more", f => { f.demote(); }], ["only the AgEnD computer can authorize", f => { f.web().loopback_only = true; }],
    ["the fixed-link option is off", f => { f.web().named_link = false; }], ["web authority is off", f => { f.web().enabled = false; }],
    ["its confirmation ran out", () => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(Date.now() + 49 * 3_600_000); }],
  ])("no longer once %s", (_what, change) => {
    const f = mine(), b = f.browser(); expect(f.fm.verifiedLinkAdmin(b.req), "control").toBe(true);
    change(f); expect(f.fm.verifiedLinkAdmin(b.req)).toBe(false);
  });
  it("a check that fails is a refusal", () => {
    const f = mine(), b = f.browser(); vi.spyOn(f.any, "webAuthority").mockImplementation(() => { throw Error("unreadable"); });
    expect(f.fm.verifiedLinkAdmin(b.req)).toBe(false);
  });
  it("the page reads the same answer with this browser's authorization, on the fixed link only", async () => {
    const f = mine(), of = async (who: Who) => (await f.browser(who).call("GET", "/ui/authorization")).body.fixedLink;
    expect([await of({}), await of({ verified: false }), await of({ link: "temporary" }), await of({ link: null })]).toEqual(["verified", "admin", undefined, undefined]);
  });
});

describe("the page's marks", () => {
  const body = (f: ReturnType<typeof fleet>, who: Who) => {
    let page = ""; const req = Object.assign(f.browser(who).req, { url: "/settings/hub" });
    serveAppShell(req, { setHeader() {}, writeHead() {}, end(b?: string) { page = String(b ?? ""); }, headersSent: false } as never, f.any, "full");
    return /<body[^>]*>/.exec(page)![0];
  };
  it("data-fixed-link says verified or admin, for an admin session on the fixed link only; Group permissions is marked there too", () => {
    const f = mine(); vi.spyOn(f.any, "hubGroupPermissions").mockReturnValue(true);
    const marks = (who: Who) => { const b = body(f, who); return [/data-fixed-link="(\w+)"/.exec(b)?.[1], b.includes('data-hub-groups="1"')]; };
    expect(marks({})).toEqual(["verified", true]);
    expect(marks({ verified: false })).toEqual(["admin", true]);
    expect(marks({ tier: "read" })).toEqual([undefined, false]);
    expect(marks({ link: "temporary" })).toEqual([undefined, false]);
    expect(marks({ link: null })).toEqual([undefined, true]);
  });
});

describe("the items that need one", () => {
  it("recent failed sign-ins and the clock are answered", async () => {
    const f = mine(), b = f.browser();
    expect(await b.call("GET", FAILURES)).toEqual({ status: 200, body: { failures: [] } });
    expect(await b.call("GET", CLOCK)).toMatchObject({ status: 200, body: { platform: "linux", canSet: true, method: "hwclock" } });
  });
  it("the clock is asked for again after its commands: a link that closed while they ran gets no answer", async () => {
    const f = mine(), b = f.browser(); f.timesyncd.on = true; f.timesyncd.probe = async () => { f.links.fixed = false; };
    expect(await b.call("GET", CLOCK)).toEqual({ status: 403, body: { error: "verified_admin_required" } });
  });
  it("Sync time now is a held change, applied by the same browser", async () => {
    const f = mine(), b = f.browser(), held = await b.call("POST", HOST_CLOCK_SYNC_PATH, HW);
    expect(held.status).toBe(202);
    await vi.waitFor(() => expect(f.store().inspect(held.body.pending_change.id)?.state).toBe("applied"));
    expect(f.ran).toContain("hwclock -s");
  });
  it("Revoke other devices' authorization ends the others' and keeps this one", async () => {
    const f = mine(), b = f.browser(), other = f.browser({ user: "2" });
    expect((await b.call("GET", "/api/settings/web-authority")).body.you).toEqual({ handle: b.record.handle, canRevoke: true });
    expect(await b.call("POST", REVOKE, {})).toMatchObject({ status: 200, body: { ok: true, kept: true } });
    expect([f.fm.verifiedLinkAdmin(b.req), f.fm.verifiedLinkAdmin(other.req)]).toEqual([true, false]);
  });
  it("…but not once the link closed while the request's body arrived", async () => {
    const f = mine(), b = f.browser(), epoch = f.fm.webAuthorityState().epoch;
    expect((await b.call("POST", REVOKE, {}, () => { f.links.fixed = false; })).status).toBeGreaterThanOrEqual(400);
    expect(f.fm.webAuthorityState().epoch).toBe(epoch);
  });
  it.each<[string, Who]>([["an administrator who isn't verified", { verified: false }], ["a read-only session", { tier: "read" }], ["a guest", { tier: "guest" }], ["the temporary link", { link: "temporary" }]])("%s: each is refused, and nothing runs", async (_what, who) => {
    const f = mine(), b = f.browser(who), epoch = f.fm.webAuthorityState().epoch;
    for (const [method, path, body] of [["GET", FAILURES], ["GET", CLOCK], ["POST", HOST_CLOCK_SYNC_PATH, HW], ["POST", REVOKE, {}]] as const) {
      const r = await b.call(method, path, body); expect([401, 403, 404], `${method} ${path}`).toContain(r.status); expect(r.body).not.toHaveProperty("failures");
    }
    expect([f.ran, f.store().list(b.record.idHash), f.fm.webAuthorityState().epoch]).toEqual([[], [], epoch]);
  });
});

describe("applying is checked like asking", () => {
  /** A held clock change nobody has applied yet. */
  async function held(f: ReturnType<typeof fleet>, b: ReturnType<ReturnType<typeof fleet>["browser"]>) {
    const self = vi.spyOn(f.any, "settingsSelfConfirmation").mockReturnValue(null);
    const r = await b.call("POST", HOST_CLOCK_SYNC_PATH, HW); self.mockRestore();
    expect([r.status, r.body.pending_change.state]).toEqual([202, "pending"]);
    return r.body.pending_change.id as string;
  }
  it.each<[string, (f: ReturnType<typeof fleet>) => void]>([
    ["the link closes", f => { f.links.fixed = false; }], ["the confirmation is revoked", f => { f.fm.revokeWebAuthority(); }],
    ["the account loses the administrator right", f => { f.demote(); }], ["only the AgEnD computer can authorize any more", f => { f.web().loopback_only = true; }],
  ])("%s between asking and applying: the change ends, even when an administrator confirms it in chat", async (_what, change) => {
    const f = mine(), id = await held(f, f.browser()); change(f);
    expect((await f.store().decide(id, "confirm", { label: "General", current: () => true })).state).toBe("stale");
    expect(f.ran).not.toContain("hwclock -s");
  });
  it("control: with nothing changed, the same confirmation applies it", async () => {
    const f = mine(), id = await held(f, f.browser());
    expect((await f.store().decide(id, "confirm", { label: "General", current: () => true })).state).toBe("applied");
    expect(f.ran).toContain("hwclock -s");
  });
  it.each<[string, ((f: ReturnType<typeof fleet>) => void) | null]>([
    ["the link closes", f => { f.links.fixed = false; }], ["the confirmation is revoked", f => { f.fm.revokeWebAuthority(); }], ["control: nothing changes", null],
  ])("%s while the clock is still being read, after the change was applied: the command runs only in the control", async (_what, change) => {
    const f = mine(); f.timesyncd.on = true;
    const self = vi.spyOn(f.any, "settingsSelfConfirmation").mockReturnValue(null);
    const r = await f.browser().call("POST", HOST_CLOCK_SYNC_PATH, { method: "timesyncd" }); self.mockRestore();
    let release!: () => void, reading!: () => void; const held = new Promise<void>(ok => { release = ok; }), started = new Promise<void>(ok => { reading = ok; });
    f.timesyncd.probe = () => { reading(); return held; }; f.ran.length = 0;
    const decided = f.store().decide(r.body.pending_change.id, "confirm", { label: "General", current: () => true });
    await started; change?.(f); release();
    expect((await decided).state === "applied").toBe(change === null);
    expect(f.ran.includes("systemctl restart systemd-timesyncd")).toBe(change === null);
  });
  it("over a link neither Apply now nor a code is offered to a browser that isn't verified; on this computer Apply now is", async () => {
    const f = mine(), id = await held(f, f.browser()), store = f.store(), plain = f.browser({ verified: false });
    expect(store.needsVerifiedLink(id)).toBe(true);
    const ask = (req: unknown) => f.any.settingsSelfConfirmation(store, req, id);
    expect([ask(f.browser().req) !== null, ask(f.browser({ link: null }).req) !== null, ask(plain.req), ask(f.browser({ link: "temporary" }).req)]).toEqual([true, true, null, null]);
    vi.spyOn(f.any, "strictFor").mockReturnValue(true);
    vi.spyOn(f.any, "webRemoteAccess").mockReturnValue({ isEnrolled: () => true, strictOf: () => true });
    expect([f.any.settingsTotpState(store, f.browser().req, id), f.any.settingsTotpState(store, plain.req, id), f.any.settingsCodeSession(store, plain.req, id)]).toEqual(["ready", null, null]);
    // A change that needs no verified administrator is confirmed as before.
    vi.spyOn(store, "needsVerifiedLink").mockReturnValue(false);
    expect(f.any.settingsTotpState(store, plain.req, id)).toBe("ready");
  });
  it("a change asked for on this computer is that browser's own: a browser on the link, verified or not, can't apply it", async () => {
    const f = mine(), id = await held(f, f.browser({ link: null }));
    for (const verified of [true, false]) expect(await f.browser({ verified }).call("POST", `/api/settings/pending/${id}/confirm`, {})).toEqual({ status: 404, body: { error: "not_found" } });
    expect([f.store().inspect(id).state, f.ran.includes("hwclock -s")]).toEqual(["pending", false]);
  });
  it("…and an Apply now that was allowed ends with the confirmation behind it", async () => {
    const f = mine(), b = f.browser(), id = await held(f, b), self = f.any.settingsSelfConfirmation(f.store(), b.req, id);
    expect(self.current()).toBe(true); f.fm.revokeWebAuthority(); expect(self.current()).toBe(false);
  });
  it("names exactly the changes it is about", () => {
    expect([linkVerifiedChange("POST", HOST_CLOCK_SYNC_PATH), linkVerifiedChange("GET", HOST_CLOCK_SYNC_PATH), linkVerifiedChange("PUT", "/api/settings/fleet/web")]).toEqual([true, false, false]);
  });
});

describe("the first-use guide and the route list", () => {
  it("an admin session on the fixed link has the guide, verified or not; guests, read-only sessions and the temporary link don't", async () => {
    const f = mine();
    expect((await f.browser({ verified: false }).call("GET", "/ui/setup-check")).body).toMatchObject({ state: "open", agent: "helper" });
    expect((await f.browser({ verified: false }).call("POST", "/ui/setup-check?agent=helper", {})).body.state).toBe("waiting");
    for (const who of [{ tier: "read" }, { tier: "guest" }, { link: "temporary" }] as Who[]) expect([401, 403, 404]).toContain((await f.browser(who).call("POST", "/ui/setup-check/later", {})).status);
    expect(f.setupCheck.later).not.toHaveBeenCalled();
  });
  it("an admin session on the fixed link reads and changes the identity card's upload limits, verified or not; a guest doesn't", async () => {
    const f = mine(), b = f.browser({ verified: false }), lower = { portrait: { max_kib: 512 } }, kib = () => (f.fm.fleetConfig as any).web.appearance?.portrait?.max_kib;
    expect((await b.call("GET", LIMITS)).body.effective.portrait.max_kib).toBe(1536);
    for (const tier of ["read", "guest"] as const) expect([401, 403], tier).toContain((await f.browser({ tier }).call("GET", LIMITS)).status);
    // A guest's request never reaches the handler; no code issues a read-only session yet (web-session.ts).
    for (const m of ["GET", "PUT"]) expect(guestRouteDecision(m, new URL(LIMITS, "http://localhost"), new Set(["general_a"])).kind).toBe("deny");
    expect((await b.call("PUT", LIMITS, lower)).status).toBe(200); expect(kib()).toBe(512);
  });
  it("the gateway passes these routes on the fixed address and answers 404 on the temporary one before anything runs", async () => {
    const routes = [["GET", LIMITS], ["PUT", LIMITS], ["GET", FAILURES], ["GET", CLOCK], ["POST", HOST_CLOCK_SYNC_PATH], ["GET", "/ui/setup-check"], ["POST", "/ui/setup-check"], ["POST", "/ui/setup-check/later"], ["POST", "/ui/setup-check/dismiss"]] as const;
    let callback!: (req: unknown, res: unknown) => void; const dispatch = vi.fn();
    const server: any = Object.assign(new EventEmitter(), { setTimeout: vi.fn(), listen: (_p: number, _h: string, cb: () => void) => cb(), address: () => ({ port: 1 }), close() {}, closeAllConnections() {} });
    const g = createPublicWebGateway({ hostname: HOST, exposureId: EXPOSURE, isCurrent: () => true, isOpen: () => true, dispatch, create: ((cb: any) => { callback = cb; return server; }) as never });
    await g.listen();
    const call = (host: string, method: string, url: string) => { let status = 0;
      callback(Object.assign(new EventEmitter(), { method, url, headers: { host } }), { headersSent: false, setHeader() {}, writeHead(c: number) { status = c; }, end() {} }); return status; };
    g.setHost(QUICK);
    for (const [m, p] of routes) expect([m, p, isPublicWebRoute(m, p), isFixedLinkRoute(m, p), call(QUICK, m, p)]).toEqual([m, p, true, true, 404]);
    expect(dispatch).not.toHaveBeenCalled();
    g.setHost(HOST); for (const [m, p] of routes) call(HOST, m, p);
    expect(dispatch).toHaveBeenCalledTimes(routes.length);
    for (const [m, p] of [["POST", LIMITS], ["POST", FAILURES], ["DELETE", CLOCK], ["GET", HOST_CLOCK_SYNC_PATH], ["GET", "/ui/setup-check/later"], ["POST", "/ui/setup-check/other"]] as const) expect([m, p, isFixedLinkRoute(m, p)]).toEqual([m, p, false]);
  });
});
