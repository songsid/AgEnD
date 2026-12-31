/**
 * #6243: what outlasts the browser that did it, over the fixed public link, on a real Fleet object behind the server's handlers.
 * - An assistant token: a verified administrator's signed in with their own chat account, which is told before the browser gets the
 *   secret; the token is that account's, and ends with "Not me" on that browser and with /web revoke. Listing and revoking: any admin's.
 * - A saved Claude credential: the same person, told before and after; nothing changes when they can't be told.
 * - AgEnD connectors: a verified administrator's, asked again when a change is applied.
 * - "Allow connections from outside", on a Fleet with no chat connection: only Off, by the verified owner.
 */
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
import { handleSettingsRequest } from "../src/settings-api.js";
import { handleWebRequest } from "../src/web-api.js";
import { noticeName } from "../src/link-chat-admin.js";
import { MuseDoorTokens, museDoorTokensPath } from "../src/muse-door-tokens.js";
import { isFixedLinkRoute, isPublicWebRoute } from "../src/public-web-gateway.js";
import { linkVerifiedChange } from "../src/settings-effect.js";
import { WEB_CSRF_HEADER } from "../src/web-auth.js";
import { bindGatewayRequest } from "../src/web-request-context.js";
import { OUTSIDE_ANSWER_MS, OUTSIDE_LINK_OWNER } from "../src/web-remote-access.js";
import { csrfTokenFor, tokenEpoch } from "../src/web-session.js";

const TOKEN = "c".repeat(48), HOST = "agend.example.com", QUICK = "sample.trycloudflare.com", EXPOSURE = "e".repeat(32);
const DOOR = "/api/settings/muse-door", KEYS = "/ui/claude-credentials", SECRET = "synthetic-" + "k".repeat(40);
const roots: string[] = [], fleets: Array<{ fm: FleetManager; any: any }> = [];
afterEach(() => {
  for (const f of fleets.splice(0)) { f.any.settingsConfirmation?.store?.close?.(); f.fm.stormWindow.shutdown(); f.fm.spawnGate.shutdown(); }
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
  vi.useRealTimers(); vi.restoreAllMocks();
});
interface Who { tier?: "admin" | "read" | "guest"; link?: "fixed" | "temporary" | null; verified?: boolean; user?: string; owner?: boolean }

function mine(chat = true) {
  const dir = mkdtempSync(join(tmpdir(), "agend-6243k-")); roots.push(dir);
  const fm = new FleetManager(dir), any = fm as any; fleets.push({ fm, any });
  const channel = { id: "a", type: "telegram", mode: "topic", bot_token_env: "T", group_id: "-1001", access: { mode: "locked", allowed_users: ["1", "2"] } };
  const config = { defaults: { backend: "codex" }, ...(chat ? { channels: [channel] } : {}), instances: { general_a: { working_directory: dir, general_topic: true, ...(chat ? { channel_id: "a", topic_id: 1 } : {}) } },
    web: { public_link: { hostname: HOST }, verified_authority: { enabled: true } } };
  any.configPath = join(dir, "fleet.yaml"); writeFileSync(any.configPath, yaml.dump(config)); fm.fleetConfig = config as never;
  const direct = vi.fn(async (_user: string, _text: string, _opts?: unknown) => ({ chatId: "1", messageId: "dm" }));
  const adapter = Object.assign(new EventEmitter(), { id: "a", type: "telegram", sendDirect: direct, notifyAlert: vi.fn(async (chatId: string) => ({ chatId, messageId: "prompt" })),
    editMessageRemoveButtons: vi.fn(async () => {}), editMessage: vi.fn(async () => {}), sendText: vi.fn(async () => ({ chatId: "-1001", messageId: "notice" })) });
  if (chat) {
    fm.adapter = adapter as never; fm.adapters.set("a", adapter as never);
    fm.worlds.set("a", { id: "a", adapter, groupId: "-1001", channelConfig: channel, accessManager: new AccessManager(channel.access as never, join(dir, "a.json")) } as never);
    any.adapterState.set("a", { status: "connected", retryCount: 0 });
  }
  vi.spyOn(any, "notifyFleetError").mockReturnValue(true);
  writeFileSync(join(dir, "web.token"), TOKEN, { mode: 0o600 }); any.initializeWebSessions();
  const links = { fixed: true, temporary: true };
  const browser = (who: Who = {}) => {
    const link = who.link === undefined ? "fixed" : who.link, tier = who.tier ?? "admin", host = link === "fixed" ? HOST : link ? QUICK : "127.0.0.1:19280", origin = `${link ? "https" : "http"}://${host}`;
    const s = any.webSessions.create({ tier, surface: link ? "gateway" : "local", ...(link ? { exposureId: EXPOSURE } : {}), label: "phone", tokenEpoch: tokenEpoch(TOKEN),
      ...(!chat ? { remote: "totp" } : tier === "read" || who.owner === false ? {} : { owner: { adapterId: "a", userId: who.user ?? "1" } }) });
    if (chat && who.verified !== false && tier === "admin" && who.owner !== false) expect(any.authorizeWebSession(s.record, link === "fixed" ? "named_link" : link ? "quick_link" : "loopback", !!link)).toMatchObject({ ok: true });
    const request = (method: string, path: string): any => {
      const req = Object.assign(new EventEmitter(), { method, url: path, socket: { remoteAddress: "127.0.0.1" }, destroy: vi.fn(), resume: vi.fn(), headers: { host, origin, "sec-fetch-site": "same-origin", "content-type": "application/json",
        cookie: `${link ? "__Host-" : ""}agend_session=${s.sessionId}`, [WEB_CSRF_HEADER]: csrfTokenFor(s.sessionId), "idempotency-key": `${method} ${path} ${Math.random()}` } });
      if (link) bindGatewayRequest(req, { surface: "gateway", named: link === "fixed", exposureId: EXPOSURE, expectedOrigin: origin, isCurrent: () => links[link] });
      return req;
    };
    const call = (method: string, path: string, body?: unknown, beforeBody?: () => void) => new Promise<{ status: number; body: any }>((resolve, reject) => {
      const req = request(method, path), url = new URL(path, "http://localhost");
      let status = 0; const res: any = Object.assign(new EventEmitter(), { headersSent: false, destroyed: false, setHeader() {}, writeHead(c: number) { status = c; this.headersSent = true; return this; },
        end(t = "") { resolve({ status, body: t ? JSON.parse(String(t)) : null }); } });
      const next = (q: any, r: any, u: URL) => handleSettingsRequest(q, r, u, any) || handleWebRequest(q, r, u, any);
      try {
        if (!(any.settingsGate().handle(req, res, url, next) || next(req, res, url))) resolve({ status: 404, body: null });
        queueMicrotask(() => { beforeBody?.(); if (body !== undefined) req.emit("data", Buffer.from(JSON.stringify(body))); req.emit("end"); });
      } catch (e) { reject(e); }
    });
    return { record: s.record, req: request("GET", "/ui"), call };
  };
  const tokens = () => new MuseDoorTokens(dir);
  const live = () => tokens().list().filter(t => t.revokedAt === null).map(t => t.label);
  return { dir, fm, any, direct, adapter, links, browser, tokens, live, demote: () => { channel.access.allowed_users = ["2"]; }, web: () => (fm.fleetConfig as any).web.verified_authority };
}
type Fleet = ReturnType<typeof mine>;
const make = (b: { call: (...a: any[]) => Promise<any> }, label = "my Muse", before?: () => void) => b.call("POST", DOOR, { label }, before);
const NOT_VERIFIED: Array<[string, Who]> = [["an administrator who isn't verified", { verified: false }], ["a read-only session", { tier: "read" }], ["a guest", { tier: "guest" }], ["the temporary link", { link: "temporary" }]];
const LOST: Array<[string, (f: Fleet) => void]> = [["the link closed", f => { f.links.fixed = false; }], ["the browser's confirmation was revoked", f => { f.fm.revokeWebAuthority(); }],
  ["the account is no administrator any more", f => { f.demote(); }], ["only the AgEnD computer can authorize", f => { f.web().loopback_only = true; }]];

describe("an assistant token made over the fixed link", () => {
  it("is the administrator's own account's, which is told before the browser gets the secret", async () => {
    const f = mine(), b = f.browser(); let atNotice: string[] = [];
    f.direct.mockImplementationOnce(async () => { atNotice = f.live(); return { chatId: "1", messageId: "dm" }; });
    const r = await make(b); expect(r).toMatchObject({ status: 200, body: { ok: true, label: "my Muse" } });
    expect(f.tokens().verify(r.body.secret)).toMatchObject({ personId: "person:a:1", madeBy: b.record.handle, revokedAt: null });
    expect(atNotice).toEqual(["my Muse"]); expect(f.direct).toHaveBeenCalledOnce();
    const [user, text] = f.direct.mock.calls[0]!; expect(user).toBe("1");
    for (const words of ['"my Muse"', "phone", "/web revoke", "Personal assistant"]) expect(text).toContain(words);
    expect(text).not.toContain(r.body.secret); expect(readFileSync(museDoorTokensPath(f.dir), "utf8")).not.toContain(r.body.secret);
  });
  it.each(NOT_VERIFIED)("%s makes none, and nobody is told", async (_what, who) => {
    const f = mine(); expect((await make(f.browser(who))).status).toBe(403); expect(f.live()).toEqual([]); expect(f.direct).not.toHaveBeenCalled();
  });
  it.each(LOST)("%s while the name was on its way: none", async (_what, change) => {
    const f = mine(), r = await make(f.browser(), "x", () => change(f)); expect(r.status).toBe(403); expect(f.live()).toEqual([]); expect(f.direct).not.toHaveBeenCalled();
  });
  it.each([...LOST, ["that browser was signed out", (f: Fleet) => { f.any.webSessions.revokeAll(); }] as const])("%s while the account was being told: no secret, and the token is revoked", async (_what, change) => {
    const f = mine(); f.direct.mockImplementationOnce(async () => { change(f); return { chatId: "1", messageId: "dm" }; });
    const r = await make(f.browser()); expect(r.status).toBe(403); expect(r.body.secret).toBeUndefined(); expect(f.live()).toEqual([]);
  });
  it("the account can't be told: no token, and the reason", async () => {
    const f = mine(); f.direct.mockRejectedValueOnce(Error("blocked")); const dropped = vi.spyOn(f.any, "assistantTokenRevoked");
    expect(await make(f.browser())).toEqual({ status: 503, body: { error: "notice_failed" } }); expect(f.live()).toEqual([]); expect(dropped).toHaveBeenCalledOnce();
  });
  it("another administrator revoked it while the account was being told: its secret is never shown", async () => {
    const f = mine(); f.direct.mockImplementationOnce(async () => { f.tokens().revoke(f.tokens().list()[0]!.id); return { chatId: "1", messageId: "dm" }; });
    expect(await make(f.browser())).toEqual({ status: 409, body: { error: "revoked" } }); expect(f.live()).toEqual([]);
  });
  it("the list says why this browser can't make one; any administrator lists and revokes there, as on the AgEnD computer", async () => {
    const f = mine(), made = (await make(f.browser({ link: null }), "from home")).body.id;
    expect(f.direct).not.toHaveBeenCalled(); expect(f.tokens().list()[0]!.madeBy).toBeUndefined();   // on the computer: as before
    expect((await f.browser().call("GET", DOOR)).body.make).toBeUndefined(); expect((await f.browser({ link: null }).call("GET", DOOR)).body.make).toBeUndefined();
    const plain = f.browser({ verified: false }); expect(await plain.call("GET", DOOR)).toMatchObject({ status: 200, body: { make: "verified", tokens: [{ label: "from home" }] } });
    for (const who of [{ link: "temporary" }, { tier: "guest" }, { tier: "read" }] as Who[]) { expect((await f.browser(who).call("GET", DOOR)).status).toBe(403); expect((await f.browser(who).call("POST", `${DOOR}/revoke`, { id: made })).status).toBe(403); }
    expect(await plain.call("POST", `${DOOR}/revoke`, { id: made })).toMatchObject({ status: 200, body: { revoked: true } }); expect(f.live()).toEqual([]);
  });
  it("on a Fleet with no chat connection there is nobody to tell: none is made, and the list says so", async () => {
    const f = mine(false); f.any.verifiedLinkAdmin = () => true; const b = f.browser();
    expect((await b.call("GET", DOOR)).body.make).toBe("chat_account"); expect(await make(b)).toEqual({ status: 403, body: { error: "chat_account_required" } }); expect(f.live()).toEqual([]);
  });
});

describe("what ends it", () => {
  const notMe = async (f: Fleet, b: { record: any }) => {
    const requests = f.any.sessionAuthorizationRequests(); const out = requests.deps.signOut(b.record.handle); return out as { durable: boolean; tokens?: string };
  };
  it("Not me on that browser revokes the tokens it made, no one else's, and names them", async () => {
    const f = mine(), a = f.browser(), other = f.browser({ user: "2" }), home = f.browser({ link: null }); const dropped = vi.spyOn(f.any, "assistantTokenRevoked");
    await make(a, "one"); await make(a, "two"); await make(other, "theirs"); await make(home, "home");
    const out = await notMe(f, a); expect(f.live()).toEqual(["theirs", "home"]); expect(dropped).toHaveBeenCalledTimes(2);
    for (const name of ["one", "two"]) expect(out.tokens).toContain(`"${name}"`); expect(out.tokens).not.toContain("theirs");
    expect((await notMe(f, a)).tokens).toBeUndefined();
  });
  it("/web revoke revokes every one made over the link, and leaves those made on the AgEnD computer", async () => {
    const f = mine(); await make(f.browser(), "one"); await make(f.browser({ user: "2" }), "theirs"); await make(f.browser({ link: null }), "home");
    const r = f.fm.revokeWebSessions(); expect(f.live()).toEqual(["home"]); expect(r.tokens).toBe("\nAlso revoked: 2 personal assistant token(s) made over the public link.");
    expect(f.fm.revokeWebSessions()).toEqual({ count: 0, durable: true });
  });
  it("its reply in a General topic others read says how many, never a token's name", async () => {
    const f = mine(); await make(f.browser(), "Sam private"); await make(f.browser({ user: "2" }), "Lee private"); f.adapter.sendText.mockClear();
    await f.any.topicCommands.handleDashboardCommand({ source: "telegram", adapterId: "a", chatId: "-1001", threadId: "1", messageId: "9", userId: "1", username: "sam", text: "/web revoke", timestamp: new Date() });
    const said = f.adapter.sendText.mock.calls as unknown as Array<[string, string]>; expect(said).toHaveLength(1); expect(said[0]![0]).toBe("-1001");
    expect(said[0]![1]).toContain("Also revoked: 2 personal"); expect(said[0]![1]).not.toContain("private"); expect(f.live()).toEqual([]);
    await make(f.browser(), "Sam private"); vi.spyOn(MuseDoorTokens.prototype, "revokeMadeBy").mockImplementation(() => { throw Error("Sam private"); });
    await f.any.topicCommands.handleDashboardCommand({ source: "telegram", adapterId: "a", chatId: "-1001", threadId: "1", messageId: "10", userId: "1", username: "sam", text: "/web revoke", timestamp: new Date() });
    expect(said[1]![1]).toContain("couldn't be revoked"); expect(said[1]![1]).not.toContain("private");
  });
  it("one that can't be revoked is said, never kept quiet", async () => {
    const f = mine(), b = f.browser(); await make(b); vi.spyOn(MuseDoorTokens.prototype, "revokeMadeBy").mockImplementation(() => { throw Error("disk"); });
    expect((await notMe(f, b)).tokens).toContain("couldn't be revoked"); expect(f.fm.revokeWebSessions().tokens).toContain("couldn't be revoked");
  });
  it("the administrator right gone: the token is nobody's", async () => {
    const f = mine(); await make(f.browser()); expect(f.fm.museDoorOwnerCurrent("1", "a")).toBe(true); f.demote(); expect(f.fm.museDoorOwnerCurrent("1", "a")).toBe(false);
  });
  it("a stored token whose maker isn't a session is not read; one from before has none", () => {
    const f = mine(), t = f.tokens(); t.create("old", "person:a:1", "Pat"); expect(() => t.create("x", "person:a:1", "Pat", "not a handle")).toThrow("not valid");
    const path = museDoorTokensPath(f.dir), file = JSON.parse(readFileSync(path, "utf8")); expect(f.live()).toEqual(["old"]);
    file.tokens[0].madeBy = "?"; writeFileSync(path, JSON.stringify(file)); expect(f.live()).toEqual([]);
  });
  it("a name in the notice is one quoted line that can't pass for a link or other text", () => {
    expect(noticeName("my\nMuse\u202e [x](https://a.example.com) `y` <@1>")).toBe('"my Muse xhttps: a.example.com y @1"'); expect(noticeName("\u200b")).toBe('"?"'); expect(noticeName("我的 Muse")).toBe('"我的 Muse"');
  });
});

describe("a saved Claude credential over the fixed link", () => {
  const PUT = { profile: null, revision: 0, kind: "api-key", value: SECRET }, DELETE = { profile: null, revision: 1, confirm: true };
  const keys = () => { const f = mine(); const change = vi.fn(async (..._a: any[]) => ({ credential: { revision: 1, kind: "api-key" }, pending: [] })); f.any.changeClaudeCredential = change;
    f.any.claudeCredentialMetadata = () => ({ revision: 1, kind: "api-key", source: "managed" }); f.any.claudeCredentialConsumers = () => ({ users: [], revision: "a".repeat(64) }); f.any.auditClaudeCredential = vi.fn(); return { ...f, change }; };
  it.each<[string, unknown, string]>([["PUT", PUT, "was replaced"], ["DELETE", DELETE, "was removed"], ["POST", { profile: null, revision: 1, source: "subscription", confirm: true }, "signs in with a subscription"]])("%s: told before anything changes, and again after", async (method, body, words) => {
    const f = keys(); let changedAtNotice = -1; f.direct.mockImplementationOnce(async () => { changedAtNotice = f.change.mock.calls.length; return { chatId: "1", messageId: "dm" }; });
    const r = await f.browser().call(method, KEYS, body); expect(r.status).toBe(200); expect(changedAtNotice).toBe(0); expect(f.change).toHaveBeenCalledOnce(); expect(f.change.mock.calls[0]![3]).toEqual({ adapterId: "a", userId: "1" });
    await vi.waitFor(() => expect(f.direct).toHaveBeenCalledTimes(2)); expect(f.direct.mock.calls.map(c => c[0])).toEqual(["1", "1"]);
    expect(f.direct.mock.calls[0]![1]).toContain("/web revoke"); expect(f.direct.mock.calls[1]![1]).toContain(words); expect(JSON.stringify([f.direct.mock.calls, r])).not.toContain(SECRET);
  });
  it("it is read as on the AgEnD computer, never with the value", async () => {
    const r = await keys().browser().call("GET", KEYS); expect(r).toMatchObject({ status: 200, body: { credential: { kind: "api-key" }, consumers: { users: [] } } }); expect(r.body.setupTokenOnly).toBeUndefined();
  });
  it.each(NOT_VERIFIED)("%s is refused, and nobody is told", async (_what, who) => {
    const f = keys(); for (const [m, body] of [["GET"], ["PUT", PUT], ["DELETE", DELETE]] as const) expect([m, (await f.browser(who).call(m, KEYS, body)).status]).toEqual([m, expect.toSatisfy((s: number) => s === 401 || s === 403)]);
    expect(f.change).not.toHaveBeenCalled(); expect(f.direct).not.toHaveBeenCalled();
  });
  it("the refusal offers authorizing this browser only where that helps", async () => {
    const f = keys(); expect((await f.browser({ verified: false }).call("GET", KEYS)).body).toMatchObject({ verificationRequired: true });
    f.any.linkChatAdmin = () => null; expect((await f.browser().call("GET", KEYS)).body).toEqual({ error: "credential_local_verified_required" });
  });
  it("the account can't be told: nothing changes, and the reason", async () => {
    const f = keys(); f.direct.mockRejectedValueOnce(Error("blocked")); expect(await f.browser().call("PUT", KEYS, PUT)).toEqual({ status: 503, body: { error: "credential_notice_failed" } }); expect(f.change).not.toHaveBeenCalled();
  });
  it.each(LOST)("%s while the account was being told: nothing changes", async (_what, change) => {
    const f = keys(); f.direct.mockImplementationOnce(async () => { change(f); return { chatId: "1", messageId: "dm" }; });
    expect((await f.browser().call("PUT", KEYS, PUT)).status).toBe(403); expect(f.change).not.toHaveBeenCalled();
  });
  it("the change itself asks again whether that browser still may", async () => {
    const f = keys(), b = f.browser(); await b.call("PUT", KEYS, PUT); const may = f.change.mock.calls[0]![5] as () => boolean; expect(may()).toBe(true); f.fm.revokeWebAuthority(); expect(may()).toBe(false);
  });
  it("the gateway passes it on the fixed address only", () => {
    for (const m of ["GET", "PUT", "POST", "DELETE"]) expect([isFixedLinkRoute(m, KEYS), isPublicWebRoute(m, KEYS)]).toEqual([true, true]); expect(isPublicWebRoute("PATCH", KEYS)).toBe(false);
  });
});

describe("AgEnD connectors over the fixed link", () => {
  it("a verified administrator's only; each change is asked for and applied by one", () => {
    const f = mine(); expect(f.fm.connectorsOverLink(f.browser().req)).toBe(true); for (const [, who] of [...NOT_VERIFIED, ["the computer", { link: null }]] as Array<[string, Who]>) expect(f.fm.connectorsOverLink(f.browser(who).req)).toBe(false);
    const S = "/api/settings/connectors/servers/wiki"; for (const [m, p] of [["PUT", S], ["DELETE", S], ["PUT", `${S}/agents`], ["POST", `${S}/review`]] as const) expect([m, p, linkVerifiedChange(m, p)]).toEqual([m, p, "fixed"]);
    expect(linkVerifiedChange("GET", S)).toBeNull();
  });
  it("unverified, the tab's routes answer 403 and nothing is read", async () => {
    const f = mine(); expect(await f.browser({ verified: false }).call("GET", "/api/settings/connectors")).toEqual({ status: 403, body: { error: "connectors_local_only" } }); expect((await f.browser().call("GET", "/api/settings/connectors")).status).toBe(200);
  });
});

describe("Allow connections from outside, over the fixed link", () => {
  const outside = (link: "fixed" | "temporary" = "fixed") => {
    const f = mine(false), close = vi.fn(async () => ({ confirmed: true })); let on = true;
    f.any.webRemoteAccessState = { get outside() { return on; }, setOutside: vi.fn((v: boolean) => { on = v; return "ok"; }), status: () => ({ enrolled: true, enrolledAt: 1, strict: false, pausedForMs: 0 }), admitted: new Set() };
    f.any.publicWebLink = { openSignin: () => ({ owner: OUTSIDE_LINK_OWNER, exposureId: EXPOSURE, url: `https://${HOST}` }), exposureId: EXPOSURE, ownerOf: () => OUTSIDE_LINK_OWNER, endOf: () => null, close, getStatus: () => ({ state: "open" }) };
    f.any.getPublicWebStatus = () => ({ state: "open" }); f.any.authenticatorCodeAsked = () => false;
    const b = f.browser({ link });
    const store = f.any.sessionAuthorizationStore(), epoch = f.any.webAuthorityState().epoch; store.authorize(b.record.handle, { adapterId: "host", userId: "operator" }, Date.now(), epoch, Date.now() + 3_600_000, link === "fixed" ? "named_link" : "quick_link");
    return { ...f, b, close, turnOn: () => { on = true; }, isOn: () => on };
  };
  it("the verified owner turns it off: everyone from outside is signed out at once, and the link closes once the answer is out", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); const f = outside();
    expect((await f.b.call("GET", "/ui/outside")).body).toMatchObject({ here: false, outside: true, offOverLink: true });
    expect(await f.b.call("POST", "/ui/outside/switch", { on: false })).toEqual({ status: 200, body: { ok: true } });
    expect(f.isOn()).toBe(false); expect(f.any.webSessions.findByHandle(f.b.record.handle)).toBeFalsy(); expect(f.close).not.toHaveBeenCalled();
    vi.advanceTimersByTime(OUTSIDE_ANSWER_MS); expect(f.close).toHaveBeenCalledWith("outside off", EXPOSURE);
  });
  it("turned on again on the computer meanwhile: the link stays", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); const f = outside(); await f.b.call("POST", "/ui/outside/switch", { on: false }); f.turnOn(); vi.advanceTimersByTime(OUTSIDE_ANSWER_MS); expect(f.close).not.toHaveBeenCalled();
  });
  it.each<[string, (f: ReturnType<typeof outside>) => void]>([["its confirmation ended", f => { f.fm.revokeWebAuthority(); }], ["the link closed", f => { f.links.fixed = false; }], ["only the AgEnD computer can authorize", f => { f.web().loopback_only = true; }]])("%s: refused, and it stays on", async (_what, change) => {
    const f = outside(), r = await f.b.call("POST", "/ui/outside/switch", { on: false }, () => change(f)); expect(r.status).toBeGreaterThanOrEqual(400); expect(f.isOn()).toBe(true); expect(f.close).not.toHaveBeenCalled();
  });
  it("the same owner, verified over the temporary link: refused, and not offered", async () => {
    const f = outside("temporary"); expect(f.any.liveOwner(f.b.req, { hostOnly: false }), "control: verified there").not.toBeNull();
    expect((await f.b.call("GET", "/ui/outside")).body.offOverLink).toBeUndefined(); expect(await f.b.call("POST", "/ui/outside/switch", { on: false })).toEqual({ status: 403, body: { error: "outside_not_here" } }); expect(f.isOn()).toBe(true);
  });
  it("on is never answered over a link", async () => { const f = outside(); expect(await f.b.call("POST", "/ui/outside/switch", { on: true })).toEqual({ status: 403, body: { error: "outside_not_here" } }); });
});
