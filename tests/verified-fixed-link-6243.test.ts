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
import { RuntimeCoordinator } from "../src/runtime-coordinator.js";

const TOKEN = "c".repeat(48), HOST = "agend.example.com", QUICK = "sample.trycloudflare.com", EXPOSURE = "e".repeat(32);
const FAILURES = "/auth/signin-failures", CLOCK = "/api/settings/host-clock", REVOKE = "/api/settings/web-authority/revoke", LIMITS = "/api/settings/fleet/appearance", HW = { method: "hwclock" };
const roots: string[] = [], fleets: Array<{ fm: FleetManager; any: any }> = [];
afterEach(() => {
  for (const f of fleets.splice(0)) { for (const p of f.any.pendingNonceButtons.values()) clearTimeout(p.timer); f.any.settingsConfirmation?.store?.close?.(); f.fm.stormWindow.shutdown(); f.fm.spawnGate.shutdown(); }
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
  vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs();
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
    expect(store.needsVerifiedLink(id)).toBe("fixed");
    const ask = (req: unknown) => f.any.settingsSelfConfirmation(store, req, id);
    expect([ask(f.browser().req) !== null, ask(f.browser({ link: null }).req) !== null, ask(plain.req), ask(f.browser({ link: "temporary" }).req)]).toEqual([true, true, null, null]);
    vi.spyOn(f.any, "strictFor").mockReturnValue(true);
    vi.spyOn(f.any, "webRemoteAccess").mockReturnValue({ isEnrolled: () => true, strictOf: () => true });
    expect([f.any.settingsTotpState(store, f.browser().req, id), f.any.settingsTotpState(store, plain.req, id), f.any.settingsCodeSession(store, plain.req, id)]).toEqual(["ready", null, null]);
    // A change that needs no verified administrator is confirmed as before.
    vi.spyOn(store, "needsVerifiedLink").mockReturnValue(null);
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
    expect([linkVerifiedChange("POST", HOST_CLOCK_SYNC_PATH), linkVerifiedChange("GET", HOST_CLOCK_SYNC_PATH), linkVerifiedChange("PUT", "/api/settings/fleet/web")]).toEqual(["fixed", null, null]);
    const of = (path: string) => linkVerifiedChange("POST", `/api/hub/member/${path}`);
    expect(["start", "resume", "repair-trust", "reconnect", "remove"].map(s => of(`company-join/${s}`))).toEqual(["fixed", "fixed", "fixed", "fixed", null]);
    expect(["connect", "confirm", "disconnect"].map(s => of(`pairing/${s}`))).toEqual(["any", "any", null]);
    expect(["PUT", "GET"].map(m => linkVerifiedChange(m, "/api/settings/hub/account-recognition"))).toEqual(["fixed", null]);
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
    const routes = [["GET", FAILURES], ["GET", CLOCK], ["POST", HOST_CLOCK_SYNC_PATH], ["GET", "/ui/setup-check"], ["POST", "/ui/setup-check"], ["POST", "/ui/setup-check/later"], ["POST", "/ui/setup-check/dismiss"]] as const;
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
    for (const [m, p] of [["GET", LIMITS], ["PUT", LIMITS], ["POST", FAILURES], ["DELETE", CLOCK], ["GET", HOST_CLOCK_SYNC_PATH], ["GET", "/ui/setup-check/later"], ["POST", "/ui/setup-check/other"]] as const) expect([m, p, isFixedLinkRoute(m, p)]).toEqual([m, p, false]);
  });
});

/** #6243, part 2: Settings → Hub over the fixed link. The Hub's own controllers are stand-ins; the Fleet, its gate and its handlers are real. */
describe("Hub items over the fixed link", () => {
  const JOIN = "/api/hub/member/company-join", PAIR = "/api/hub/member/pairing", RECOGNIZE = "/api/settings/hub/account-recognition", HUB = "https://hub.example.org";
  const ID = "a1111111-1111-4111-8111-111111111111", BINDING = "b".repeat(64), DIGEST = "c".repeat(64), START = { address: HUB, label: "My Fleet" }, CURRENT = { hubId: ID, binding: BINDING, address: HUB };
  /** What reaches the Hub controllers, and the Notices posted. */
  function hub(pairing: Record<string, unknown> = { state: "unpaired" }) {
    const f = mine(), ran: Array<[string, any]> = [], view = { ...pairing }, op = { operationId: ID, state: "awaiting-sign-in" };
    const act = (name: string, answer: unknown) => vi.fn(async (input: any) => { ran.push([name, input]); return answer; });
    const join = { start: act("start", op), reconnect: act("reconnect", op), remove: act("remove", { removed: true }), probe: act("probe", { ok: true }), bound: () => true, current: vi.fn(() => null), display: () => ({ hubName: "Team Hub", webOrigin: HUB }) };
    const gate = { opened: async () => {} };
    f.any.hubCompanyJoin = async () => { await gate.opened(); return join; };
    f.any.hubMemberPairingApi = { view: () => view, boundHub: () => ({ hubId: ID, binding: BINDING }), connect: act("connect", { ok: true }), confirmFingerprint: act("confirm", { ok: true }), disconnect: act("disconnect", { ok: true }) };
    const consent = { view: () => ({ on: false, available: true, binding: BINDING, hub: { name: "Team Hub", webOrigin: HUB }, account: "directory/x", accountName: "Sam" }), set: vi.fn((on: boolean) => { ran.push(["recognize", on]); return { on }; }) };
    f.any.hubRecognition = consent;
    const notices = () => f.any.notifyFleetError.mock.calls.map((c: unknown[]) => String(c[0]));
    const settled = async (r: { body: any }) => { await vi.waitFor(() => expect(["applied", "failed", "stale"]).toContain(f.store().inspect(r.body.pending_change.id)?.state)); return f.store().inspect(r.body.pending_change.id).state; };
    return { ...f, ran, gate, notices, settled, consent };
  }
  const NOT_VERIFIED: Array<[string, Who]> = [["an administrator who isn't verified", { verified: false }], ["a read-only session", { tier: "read" }], ["a guest", { tier: "guest" }], ["a verified administrator over the temporary link", { link: "temporary" }]];

  it("the sign-in's session returns to the link's own address, whatever Host the request names", () => {
    const f = mine(), b = f.browser(); b.req.headers.host = "elsewhere.example.org";
    const s = f.any.hubCompanySession(b.req);
    expect(s).toMatchObject({ fleetOrigin: `https://${HOST}`, overLink: true, hostHere: false, sessionId: b.record.idHash }); expect(s.current()).toBe(true);
    const local = f.any.hubCompanySession(f.browser({ link: null }).req); expect(local.fleetOrigin).toBe("http://127.0.0.1:19280"); expect(local).not.toHaveProperty("overLink");
  });
  it.each(NOT_VERIFIED)("%s has no such session", (_what, who) => { const f = mine(); expect(f.any.hubCompanySession(f.browser(who).req)).toBeNull(); });
  it("nor has a request with the header token", () => { const f = mine(), b = f.browser(); b.req.headers["x-agend-token"] = TOKEN; expect(f.any.hubCompanySession(b.req)).toBeNull(); });
  it.each<[string, (f: ReturnType<typeof fleet>) => void]>([["the link closes", f => { f.links.fixed = false; }], ["the confirmation is revoked", f => { f.fm.revokeWebAuthority(); }],
    ["the account loses the administrator right", f => { f.demote(); }], ["the fixed-link option is turned off", f => { f.web().named_link = false; }]])("a sign-in under way ends when %s", (_what, change) => {
    const f = mine(), s = f.any.hubCompanySession(f.browser().req); expect(s.current()).toBe(true); change(f); expect(s.current()).toBe(false);
  });

  it.each([["start", START], ["reconnect", CURRENT]] as const)("a verified administrator's %s runs at once, for the link's address, and posts a Notice", async (step, body) => {
    const h = hub(), r = await h.browser().call("POST", `${JOIN}/${step}`, body);
    expect(r.status).toBe(202); expect(await h.settled(r)).toBe("applied");
    expect(h.ran).toEqual([[step, expect.objectContaining({ address: HUB, fleetOrigin: `https://${HOST}` })]]);
    await vi.waitFor(() => expect(h.notices()).toHaveLength(1)); expect(h.notices()[0]).toContain("connects this Fleet to a Hub"); expect(h.notices()[0]).toContain(HUB);
  });
  it("on the AgEnD computer it runs as before, with no Notice", async () => {
    const h = hub(), r = await h.browser({ link: null, verified: false }).call("POST", `${JOIN}/start`, START);
    expect(await h.settled(r)).toBe("applied"); expect(h.ran[0]![1].fleetOrigin).toBe("http://127.0.0.1:19280"); await new Promise(ok => setTimeout(ok, 5)); expect(h.notices()).toEqual([]);
  });
  it.each(NOT_VERIFIED)("%s: sign-in, Reconnect, the Hub look-up and account recognition are refused, and nothing runs", async (_what, who) => {
    const h = hub(), b = h.browser(who), asks = [["POST", `${JOIN}/start`, START], ["POST", `${JOIN}/reconnect`, CURRENT], ["POST", `${JOIN}/resume`, { operationId: ID }], ["POST", `${JOIN}/probe`, { address: HUB }],
      ["GET", `${JOIN}?operationId=${ID}`], ["GET", RECOGNIZE], ["PUT", RECOGNIZE, { enabled: true, binding: BINDING }], ["PUT", RECOGNIZE, { enabled: false }]] as const;
    for (const [method, path, body] of asks) { const r = await b.call(method, path, body); expect([401, 403, 404], `${method} ${path}`).toContain(r.status); if (who.verified === false) expect(r.body.error, `${method} ${path}`).toBe("verified_admin_required"); }
    expect([h.ran, h.store().list(b.record.idHash)]).toEqual([[], []]);
  });
  it("a link that closes while the sign-in is being prepared: nothing is started", async () => {
    const h = hub(); h.gate.opened = async () => { h.links.fixed = false; };
    const r = await h.browser().call("POST", `${JOIN}/start`, START); expect(await h.settled(r)).not.toBe("applied"); expect(h.ran).toEqual([]);
  });
  it("an administrator whose own switch asks for their code is asked for it over the link too, and only a verified one", async () => {
    const h = hub(); vi.spyOn(h.any, "strictFor").mockReturnValue(true); vi.spyOn(h.any, "webRemoteAccess").mockReturnValue({ isEnrolled: () => true, strictOf: () => true, enrollmentOf: () => "e" });
    const b = h.browser(), r = await b.call("POST", `${JOIN}/start`, START), id = r.body.pending_change.id;
    expect([r.body.pending_change.state, h.any.settingsTotpState(h.store(), b.req, id)]).toEqual(["pending", "ready"]); expect(h.ran).toEqual([]);
    h.fm.revokeWebAuthority(); expect(h.any.settingsTotpState(h.store(), b.req, id)).toBeNull();
  });
  it("any administrator of the fixed link reads the saved connection and removes it, as on the AgEnD computer; not over the temporary link", async () => {
    const h = hub({ state: "paired", hub: { memberOrigin: "https://member.example.org" } }), b = h.browser({ verified: false });
    expect(await b.call("GET", JOIN)).toEqual({ status: 200, body: { ok: true, bound: true, operation: null, display: { hubName: "Team Hub", webOrigin: HUB } } });
    const r = await b.call("POST", `${JOIN}/remove`, CURRENT); expect(r.status).toBe(202); expect(await h.settled(r)).toBe("applied"); expect(h.ran.map(x => x[0])).toEqual(["remove"]);
    for (const who of [{ link: "temporary" }, { tier: "guest" }] as Who[]) expect([401, 403, 404]).toContain((await h.browser(who).call("GET", JOIN)).status);
  });

  it("connecting with a code: a verified administrator over either link; another is refused there, and not on the AgEnD computer", async () => {
    const h = hub(), CODE = { address: HUB, code: "ABCD-1234-EF56" };
    for (const link of ["fixed", "temporary"] as const) {
      expect(await h.browser({ link, verified: false }).call("POST", `${PAIR}/connect`, CODE), link).toEqual({ status: 403, body: { error: "verified_admin_required" } });
      const r = await h.browser({ link }).call("POST", `${PAIR}/connect`, CODE); expect(r.status, link).toBe(202); expect(await h.settled(r)).toBe("applied");
    }
    expect((await h.browser({ link: null, verified: false }).call("POST", `${PAIR}/connect`, CODE)).status).toBe(202);
  });
  it("a connection asked for on this computer's network owes that Notice too if it is ever applied over a link, and only then", async () => {
    const h = hub({ state: "pending", memberOrigin: "https://member.example.org", fingerprint: { digest: DIGEST } }), hold = vi.spyOn(h.any, "settingsSelfConfirmation").mockReturnValue(null);
    const r = await h.browser({ link: null }).call("POST", `${PAIR}/confirm`, { digest: DIGEST }), id = r.body.pending_change.id, store = h.store(); hold.mockRestore(); expect(store.inspect(id).state).toBe("pending");
    const kind = (onHost: boolean, overLink: boolean) => h.any.settingsRemoteNoticeKind(store, id, onHost, overLink); expect([kind(false, true), kind(false, false), kind(true, false)]).toEqual(["hub", null, null]);
    h.any.settingsSelfConfirmation(store, h.browser({ link: null }).req, id).done(store.inspect(id)); expect(h.notices()).toEqual([]);
    h.any.settingsSelfConfirmation(store, h.browser().req, id).done(store.inspect(id)); expect(h.notices()).toHaveLength(1); expect(h.notices()[0]).toContain("connects this Fleet to a Hub");
  });
  it("its last step is told in a Notice over a link; Disconnect stays any administrator's", async () => {
    const h = hub({ state: "pending", memberOrigin: "https://member.example.org", fingerprint: { digest: DIGEST } });
    expect((await h.browser({ verified: false }).call("POST", `${PAIR}/confirm`, { digest: DIGEST })).status).toBe(403);
    expect(await h.settled(await h.browser().call("POST", `${PAIR}/confirm`, { digest: DIGEST }))).toBe("applied"); await vi.waitFor(() => expect(h.notices()).toHaveLength(1)); expect(h.notices()[0]).toContain("connects this Fleet to a Hub");
    const d = hub({ state: "paired", hub: { memberOrigin: "https://member.example.org" } });
    expect(await d.settled(await d.browser({ verified: false }).call("POST", `${PAIR}/disconnect`, { hubId: ID, binding: BINDING }))).toBe("applied"); expect(d.ran.map(x => x[0])).toEqual(["disconnect"]);
  });
  it("a code's connection confirmed over the temporary link needs a verified administrator there too", async () => {
    const h = hub(), self = vi.spyOn(h.any, "settingsSelfConfirmation").mockReturnValue(null), b = h.browser({ link: "temporary" });
    const r = await b.call("POST", `${PAIR}/connect`, { address: HUB, code: "ABCD-1234-EF56" }), id = r.body.pending_change.id; self.mockRestore();
    expect(h.store().needsVerifiedLink(id)).toBe("any"); expect(h.any.settingsSelfConfirmation(h.store(), b.req, id)).not.toBeNull();
    h.fm.revokeWebAuthority(); expect(h.any.settingsSelfConfirmation(h.store(), b.req, id)).toBeNull();
    expect((await h.store().decide(id, "confirm", { label: "General", current: () => true })).state).toBe("stale"); expect(h.ran).toEqual([]);
  });

  it("whose account agents recognize: read, turned on with a Notice, and off at once", async () => {
    const h = hub(), b = h.browser(); expect((await b.call("GET", RECOGNIZE)).body).toMatchObject({ ok: true, on: false, account: "directory/x" });
    const r = await b.call("PUT", RECOGNIZE, { enabled: true, binding: BINDING }); expect(r.status).toBe(202); expect(await h.settled(r)).toBe("applied");
    await vi.waitFor(() => expect(h.notices()).toHaveLength(1)); expect(h.notices()[0]).toContain("lets agents recognize a Hub account");
    expect(await b.call("PUT", RECOGNIZE, { enabled: false })).toMatchObject({ status: 200 }); expect(h.ran).toEqual([["recognize", true], ["recognize", false]]); expect(h.notices()).toHaveLength(1);
  });
  it.each<[string, (h: ReturnType<typeof hub>) => void]>([["the link closed", h => { h.links.fixed = false; }], ["the browser's confirmation was revoked", h => { h.fm.revokeWebAuthority(); }]])("…but not off once %s while the request's body arrived", async (_what, change) => {
    const h = hub(); expect((await h.browser().call("PUT", RECOGNIZE, { enabled: false }, () => { change(h); })).status).toBeGreaterThanOrEqual(400); expect(h.ran).toEqual([]);
  });
});

describe("who may set up a Hub", () => {
  it("a verified administrator over the fixed link, and one signed in with a chat account on the AgEnD computer itself; nobody else", () => {
    const f = mine(), may = (who: Who, change?: (req: any) => void) => { const { req } = f.browser(who); change?.(req); return f.fm.hubSetupSession(req); };
    expect(may({})?.overLink).toEqual({ who: expect.any(String) }); const here = may({ link: null }); expect(here?.current()).toBe(true); expect(here).not.toHaveProperty("overLink");
    for (const who of [{ verified: false }, { link: "temporary" }, { tier: "read" }, { tier: "guest" }, { link: null, verified: false }, { link: null, tier: "read" }, { link: null, tier: "guest" }] as Who[]) expect(may(who), JSON.stringify(who)).toBeNull();
    // Verified, but from another computer on the network, through a proxy, or with the header token.
    for (const change of [(r: any) => { r.socket.remoteAddress = "192.0.2.7"; }, (r: any) => { r.headers["x-forwarded-for"] = "192.0.2.7"; }, (r: any) => { r.headers["x-agend-token"] = TOKEN; }]) expect(may({ link: null }, change)).toBeNull();
  });
  it.each<[string, (f: ReturnType<typeof fleet>) => void]>([["the confirmation is revoked", f => { f.fm.revokeWebAuthority(); }], ["the account loses the administrator right", f => { f.demote(); }]])("…no longer once %s", (_what, change) => {
    const f = mine(), here = f.fm.hubSetupSession(f.browser({ link: null }).req)!, link = f.fm.hubSetupSession(f.browser().req)!; change(f); expect([here.current(), link.current()]).toEqual([false, false]);
  });
});

/** #6243, part 3: Settings → Runtime over a link. The Fleet, its checks and the Runtime's own records are real; no computer connects. */
describe("Runtime items over a link", () => {
  const PANE = "/api/settings/local-pane-root", LINUX = "/ui/runtimes/linux/pairing";
  function runtime() {
    vi.stubEnv("AGEND_REMOTE_RUNTIME", "1");
    const f = mine(), hub = new RuntimeCoordinator(mkdtemp(), { linuxPairing: true }), select = vi.fn(async () => ({ state: "private" }));
    Object.assign(f.any, { runtimeCoordinator: () => hub, localPaneRootStatus: () => null, selectLocalPaneRoot: select, runtimeInstaller: () => ({ installer: () => ({ scriptSha256: "a".repeat(64) }) }) });
    const windows = () => { const m = hub.pair({ code: hub.createPairing().code, name: "Desk <b>", platform: "win32" }); return { id: m.machineId, path: `/ui/runtimes/machines/${m.machineId}/approve`, body: { fingerprint: hub.machine(m.machineId)!.pairingFingerprint! }, status: () => hub.machine(m.machineId)!.status }; };
    const linux = () => { const { machineId } = hub.linux!.pair({ code: hub.linux!.issue().code, platform: "linux", name: "Build", environment: "native" }), row = () => hub.linux!.list().find(m => m.id === machineId)! as any;
      return { path: `/ui/runtimes/linux/${machineId}/approve`, revoke: `/ui/runtimes/linux/${machineId}/revoke`, body: { fingerprint: row().fingerprint, acceptPrivileges: true }, approved: () => row()?.approved }; };
    return { ...f, hub, select, windows, linux, notices: () => f.any.notifyFleetError.mock.calls.map((c: unknown[]) => String(c[0])) };
  }
  const mkdtemp = () => { const d = mkdtempSync(join(tmpdir(), "agend-6243-rt-")); roots.push(d); return d; };
  const CODE = { error: expect.any(String), code: "verified_admin_required" };

  it("Windows codes, install-command tokens and approval: a verified administrator over either link, nobody else over one", async () => {
    const r = runtime();
    for (const link of ["fixed", "temporary"] as const) {
      const w = r.windows(), no = r.browser({ link, verified: false }), yes = r.browser({ link });
      for (const [path, body] of [["/ui/runtimes/pairing", {}], ["/ui/runtimes/enrollment", {}], [w.path, w.body]] as const) expect(await no.call("POST", path, body), `${link} ${path}`).toEqual({ status: 403, body: CODE });
      expect([w.status(), r.hub.listEnrollments().filter(e => e.status === "unused").length]).toEqual(["pending", 0]);
      expect((await yes.call("POST", "/ui/runtimes/pairing", {})).status).toBe(201); const made = await yes.call("POST", "/ui/runtimes/enrollment", {}); expect(made.status).toBe(201);
      expect((await yes.call("POST", w.path, w.body)).status).toBe(200); expect(w.status()).toBe("offline");
      // Ending an unused token, or a computer's connection, takes something away: any administrator's, as before.
      expect((await no.call("POST", `/ui/runtimes/enrollment/${made.body.id}/revoke`, {})).status).toBe(200); expect((await no.call("POST", w.path.replace("approve", "revoke"), {})).status).toBe(200);
    }
    for (const who of [{ tier: "read" }, { tier: "guest" }] as Who[]) expect((await r.browser(who).call("POST", "/ui/runtimes/pairing", {})).status).toBe(403);
  });
  it("on the AgEnD computer any administrator does them as before, with no Notice", async () => {
    const r = runtime(), w = r.windows(), l = r.linux(), b = r.browser({ link: null, verified: false });
    expect([(await b.call("POST", "/ui/runtimes/pairing", {})).status, (await b.call("POST", w.path, w.body)).status, (await b.call("POST", l.path, l.body)).status]).toEqual([201, 200, 200]); expect(r.notices()).toEqual([]);
  });
  it.each(["windows", "linux"] as const)("a %s computer approved over the link is told in a Notice, with who did it and its name as plain text", async kind => {
    const r = runtime(), c = r[kind](); expect((await r.browser().call("POST", c.path, c.body)).status).toBe(200);
    expect(r.notices()).toHaveLength(1); expect(r.notices()[0]).toContain("approved a computer over a public link"); expect(r.notices()[0]).toContain(kind === "windows" ? '"Desk ?b?"' : '"Build"'); expect(r.notices()[0]).not.toContain("<b>");
  });
  it("a Notice that fails doesn't undo the approval or change its answer", async () => {
    const r = runtime(), w = r.windows(); r.any.runtimeApprovedOverLink = () => { throw Error("no"); }; expect((await r.browser().call("POST", w.path, w.body)).status).toBe(200); expect(w.status()).toBe("offline");
  });
  it("Linux and WSL 2: codes, approval, revoking and the list for a verified administrator over the fixed link only", async () => {
    const r = runtime(), l = r.linux(), list = async (who: Who) => (await r.browser(who).call("GET", "/ui/runtimes")).body;
    expect((await list({})).linuxMachines).toHaveLength(1);
    const no = await list({ verified: false }); expect(no.linuxNeedsVerified).toBe(true); expect(no).not.toHaveProperty("linuxMachines");
    const temporary = await list({ link: "temporary" }); expect(temporary).not.toHaveProperty("linuxMachines"); expect(temporary).not.toHaveProperty("linuxNeedsVerified");
    for (const who of [{ verified: false }, { link: "temporary" }, { tier: "read" }, { tier: "guest" }] as Who[])
      for (const [path, body] of [[LINUX, {}], [l.path, l.body], [l.revoke, {}]] as const) expect((await r.browser(who).call("POST", path, body)).status, `${JSON.stringify(who)} ${path}`).toBe(403);
    expect(l.approved()).toBe(false); const yes = r.browser();
    expect((await yes.call("POST", LINUX, {})).status).toBe(201); expect((await yes.call("POST", l.path, l.body)).status).toBe(200); expect(l.approved()).toBe(true);
  });
  it.each<[string, (f: ReturnType<typeof fleet>) => void]>([["the link closed", f => { f.links.fixed = false; }], ["the confirmation was revoked", f => { f.fm.revokeWebAuthority(); }]])("nothing is let in once %s while the request's body arrived", async (_what, change) => {
    for (const kind of ["windows", "linux"] as const) {
      const r = runtime(), c = r[kind](); expect((await r.browser().call("POST", c.path, c.body, () => { change(r); })).status).toBe(403); expect("status" in c ? c.status() : c.approved()).toBe("status" in c ? "pending" : false); expect(r.notices()).toEqual([]);
    }
  });
  it("the package and the installer's pin: the fixed link's verified administrator, and never for the link's own address", async () => {
    const r = runtime(), ZIP = "/ui/runtimes/download/windows", PIN = "/ui/runtimes/installer";
    expect((await r.browser().call("GET", PIN)).status).toBe(200); expect(await r.browser().call("POST", ZIP, { server: `https://${HOST}` })).toMatchObject({ status: 400, body: { code: "link_address" } });
    for (const who of [{ verified: false }, { link: "temporary" }] as Who[]) for (const [m, p] of [["GET", PIN], ["POST", ZIP]] as const) expect(await r.browser(who).call(m, p, m === "POST" ? { server: "https://agend.lan" } : undefined)).toEqual({ status: 403, body: CODE });
  });
  it("the private folder for Windows panes: read and switched by a verified administrator over the fixed link, through the same confirmation", async () => {
    const r = runtime(), b = r.browser(); expect(await b.call("GET", PANE)).toEqual({ status: 200, body: { state: null } });
    const made = await b.call("POST", PANE, {}); expect(made.status).toBe(202); const id = made.body.pending_change.id; expect(r.store().needsVerifiedLink(id)).toBe("fixed");
    await vi.waitFor(() => expect(r.store().inspect(id)?.state).toBe("applied")); expect(r.select).toHaveBeenCalledTimes(1);
    for (const who of [{ verified: false }, { link: "temporary" }, { tier: "read" }, { tier: "guest" }] as Who[]) { const no = r.browser(who); for (const [m, body] of [["GET", undefined], ["POST", {}]] as const) expect([401, 403, 404], `${JSON.stringify(who)} ${m}`).toContain((await no.call(m, PANE, body)).status); expect(r.store().list(no.record.idHash)).toEqual([]); }
    expect(r.select).toHaveBeenCalledTimes(1); expect([isFixedLinkRoute("GET", PANE), isFixedLinkRoute("POST", PANE), isFixedLinkRoute("PUT", PANE), isPublicWebRoute("GET", PANE), isPublicWebRoute("PUT", PANE)]).toEqual([true, true, false, true, false]);
  });
});
