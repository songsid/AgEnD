/**
 * M-5444 PR 2: who gets the key of a chat copy, and whose choice it is. The rule everywhere: no key for anyone but a complete admin sign-in on this
 * computer or over the fixed link, and no key that an ended sign-in, a rotated token, a renewed secret or a restored home could make again.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer, request, type Server } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHAT_COPY_FILE, CHAT_COPY_OFF_MAX, ChatCopyKeys, chatCopyAfterRestore, chatCopyWho } from "../src/web-chat-copy.js";
import { WebSessionStore, csrfTokenFor, sessionIdHash, tokenEpoch } from "../src/web-session.js";
import { handleWebRequest, type WebApiContext } from "../src/web-api.js";
import { bindGatewayRequest } from "../src/web-request-context.js";
import { isPublicWebRoute } from "../src/public-web-gateway.js";
import { GUEST_ROUTES } from "../src/web-guest-access.js";
import { keepWithdrawnWebSignins } from "../src/update-restore-web-signin.js";
import { planRestore } from "../src/restore-plan.js";
import { FleetManager } from "../src/fleet-manager.js";

const dirs: string[] = []; const scratch = () => { const d = mkdtempSync(join(tmpdir(), "chat-copy-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const SID = "a".repeat(64), OTHER = "b".repeat(64), EPOCH = tokenEpoch("token-1"), NEXT = tokenEpoch("token-2");
const file = (dir: string) => JSON.parse(readFileSync(join(dir, CHAT_COPY_FILE), "utf8"));

describe("the key", () => {
  it("is the same for the same sign-in, also after a restart; another sign-in has another", () => {
    const dir = scratch(), k = new ChatCopyKeys({ dataDir: dir }).keyFor(SID, EPOCH), again = new ChatCopyKeys({ dataDir: dir });
    expect(again.keyFor(SID, EPOCH)).toEqual(k); expect(Buffer.from(k.key, "base64")).toHaveLength(32); expect(k.mark).toMatch(/^[0-9a-f]{16}$/);
    const other = again.keyFor(OTHER, EPOCH); expect(other.key).not.toBe(k.key); expect(other.mark).not.toBe(k.mark);
  });
  it("a rotated web token and renew() make every earlier key impossible to make again", () => {
    const dir = scratch(), keys = new ChatCopyKeys({ dataDir: dir }), first = keys.keyFor(SID, EPOCH), rotated = keys.keyFor(SID, NEXT);
    expect(rotated.key).not.toBe(first.key); expect(keys.keyFor(SID, EPOCH).key).not.toBe(first.key);        // …not even with the old token back
    const before = keys.keyFor(SID, EPOCH); keys.renew(); expect(file(dir)).not.toHaveProperty("secret"); expect(keys.keyFor(SID, EPOCH).key).not.toBe(before.key);
  });
  it("comes from a secret of its own in a private file that holds neither the key, the sign-in nor the token", () => {
    const dir = scratch(), k = new ChatCopyKeys({ dataDir: dir }).keyFor(SID, EPOCH), text = readFileSync(join(dir, CHAT_COPY_FILE), "utf8");
    expect(statSync(join(dir, CHAT_COPY_FILE)).mode & 0o777).toBe(0o600); expect(file(dir).secret).toMatch(/^[0-9a-f]{64}$/);
    for (const v of [k.key, Buffer.from(k.key, "base64").toString("hex"), k.mark, SID, sessionIdHash(SID), "token-1"]) expect(text).not.toContain(v);
  });
  it("a damaged or unwritable file gives another key, never an error", () => {
    const dir = scratch(), k = new ChatCopyKeys({ dataDir: dir }).keyFor(SID, EPOCH);
    for (const bad of ["{ nope", "[]", JSON.stringify({ version: 2, secret: "c".repeat(64), tokenEpoch: EPOCH }), JSON.stringify({ version: 1, secret: "short", tokenEpoch: EPOCH, off: "x" })]) { writeFileSync(join(dir, CHAT_COPY_FILE), bad); expect(new ChatCopyKeys({ dataDir: dir }).keyFor(SID, EPOCH).key).not.toBe(k.key); }
    const warn = vi.fn(), blocked = scratch(); writeFileSync(join(blocked, "home"), ""); const lost = new ChatCopyKeys({ dataDir: join(blocked, "home"), onWarn: warn });
    expect(lost.keyFor(SID, EPOCH).key).toHaveLength(44); expect(warn).toHaveBeenCalled(); expect(lost.setOff({ who: "d".repeat(64) }, true)).toBe(false);
  });
});

describe("whose choice it is", () => {
  const owner = { adapterId: "discord", userId: "u1" }, session = (o?: typeof owner, id = SID) => ({ idHash: sessionIdHash(id), absoluteExpiry: 5_000, ...(o ? { owner: o } : {}) }), device = (o = owner, more = {}) => ({ idHash: "e".repeat(64), owner: o, ...more });
  it("an account on its own device keeps it across sign-ins; anything less is that sign-in's only", () => {
    const mine = chatCopyWho(session(owner), device()); expect(mine).not.toHaveProperty("until"); expect(chatCopyWho(session(owner, OTHER), device())).toEqual(mine);
    for (const w of [chatCopyWho(session(owner), null), chatCopyWho(session(), device()), chatCopyWho(session(owner), device({ adapterId: "discord", userId: "u2" })), chatCopyWho(session(owner), device(owner, { tier: "guest" }))]) { expect(w.until).toBe(5_000); expect(w.who).not.toBe(mine.who); }
    expect(chatCopyWho(session({ adapterId: "discord", userId: "u2" }), device({ adapterId: "discord", userId: "u2" })).who).not.toBe(mine.who);
  });
  it("is on until turned off, survives a restart and a renewed secret, and a sign-in's own ends with it", () => {
    const dir = scratch(); let now = 1_000; const make = () => new ChatCopyKeys({ dataDir: dir, now: () => now }), a = { who: "1".repeat(64) }, b = { who: "2".repeat(64), until: 5_000 }, keys = make();
    expect(keys.isOff(a)).toBe(false); expect([keys.setOff(a, true), keys.setOff(b, true)]).toEqual([true, true]); keys.renew(); keys.keyFor(SID, NEXT);
    expect([make().isOff(a), make().isOff(b)]).toEqual([true, true]); now = 6_000; expect([make().isOff(a), make().isOff(b)]).toEqual([true, false]);
    expect(make().setOff(a, false)).toBe(true); expect(make().isOff(a)).toBe(false); expect(file(dir).off).toEqual([]);
  });
  it("is bounded, the oldest going first", () => {
    const keys = new ChatCopyKeys(); const who = (i: number) => ({ who: i.toString(16).padStart(64, "0") }); for (let i = 0; i <= CHAT_COPY_OFF_MAX; i++) keys.setOff(who(i), true);
    expect([keys.isOff(who(0)), keys.isOff(who(1)), keys.isOff(who(CHAT_COPY_OFF_MAX))]).toEqual([false, true, true]);
  });
  it("a choice that lasts is not pushed out by choices that end with their sign-in", () => {
    const keys = new ChatCopyKeys({ now: () => 1_000 }), who = (i: number) => i.toString(16).padStart(64, "0"), mine = { who: who(1) }; keys.setOff(mine, true);
    for (let i = 2; i <= CHAT_COPY_OFF_MAX + 40; i++) keys.setOff({ who: who(i), until: 9_000 }, true); expect([keys.isOff(mine), keys.isOff({ who: who(2) }), keys.isOff({ who: who(CHAT_COPY_OFF_MAX + 40) })]).toEqual([true, false, true]);
  });
});

describe("after a restore", () => {
  it("the snapshot's secret never comes back, and whoever had turned it off, before or since, still has", () => {
    const off = (n: string) => ({ who: n.repeat(64), at: 1 }), body = (secret: string, ...list: object[]) => JSON.stringify({ version: 1, secret: secret.repeat(64), tokenEpoch: EPOCH, off: list });
    const out = JSON.parse(chatCopyAfterRestore(body("a", off("1")), body("b", off("2")))!); expect(out).toEqual({ version: 1, off: [off("1"), off("2")] });
    expect(chatCopyAfterRestore(JSON.stringify(out), body("b", off("2")))).toBe(JSON.stringify(out));                                          // run again: the same
    expect([chatCopyAfterRestore(body("a"), null), chatCopyAfterRestore("{ nope", "also nope"), chatCopyAfterRestore(null, null)]).toEqual([null, null, null]);
    const home = scratch(), aside = scratch(); mkdirSync(home, { recursive: true }); writeFileSync(join(home, CHAT_COPY_FILE), body("a", off("1"))); writeFileSync(join(aside, CHAT_COPY_FILE), body("b", off("2")));
    keepWithdrawnWebSignins(home, aside); expect(file(home)).toEqual({ version: 1, off: [off("1"), off("2")] });
    writeFileSync(join(home, CHAT_COPY_FILE), body("a")); keepWithdrawnWebSignins(home, scratch()); expect(existsSync(join(home, CHAT_COPY_FILE))).toBe(false);
  });
});

it("an exported archive holds who turned it off, never the secret; nobody did: no file", () => {
  const data = scratch(), home = scratch(); writeFileSync(join(data, "fleet.yaml"), "instances: {}\n"); const keys = new ChatCopyKeys({ dataDir: data }); keys.keyFor(SID, EPOCH);
  const planned = () => (planRestore(data, home).files as Map<string, { json?: string; bytes: number }>).get(`fleet/${CHAT_COPY_FILE}`); expect(planned()).toBeUndefined();
  keys.setOff({ who: "1".repeat(64) }, true); const p = planned()!; expect(JSON.parse(p.json!)).toEqual({ version: 1, off: [{ who: "1".repeat(64), at: expect.any(Number) }] }); expect(p.bytes).toBe(Buffer.byteLength(p.json!)); expect(file(data)).toHaveProperty("secret");
});

describe("web.chat_copy: false", () => {
  it("ends every copy at once: when the setting changes or is read again, and at a start, without waiting for a page", () => {
    const enforce = (FleetManager.prototype as any).enforceChatCopySwitch as (this: object) => void, keys = new ChatCopyKeys(), first = keys.keyFor(SID, EPOCH), fleet = (web?: object) => ({ fleetConfig: { web }, chatCopy: keys });
    enforce.call(fleet({})); enforce.call(fleet({ chat_copy: true })); expect(keys.keyFor(SID, EPOCH)).toEqual(first); enforce.call(fleet({ chat_copy: false })); expect(keys.keyFor(SID, EPOCH).key).not.toBe(first.key); expect(() => enforce.call({ fleetConfig: null, chatCopy: null })).not.toThrow();
    const dir = scratch(); writeFileSync(join(dir, "web.token"), "c".repeat(48), { mode: 0o600 }); const saved = new ChatCopyKeys({ dataDir: dir }).keyFor(SID, EPOCH), fm = new FleetManager(dir) as any; fm.fleetConfig = { instances: {}, web: { chat_copy: false } }; fm.initializeWebSessions();
    expect(file(dir)).not.toHaveProperty("secret"); expect(fm.chatCopy.keyFor(SID, EPOCH).key).not.toBe(saved.key);
    const src = readFileSync("src/fleet-manager.ts", "utf8"); expect(src.match(/this\.enforceGuestSwitch\(\);[^\n]*\n\s*this\.enforceChatCopySwitch\(\);/g)).toHaveLength(2);        // a reload, and a Settings save
  });
});

describe("the page and the route", () => {
  const servers: Server[] = []; afterEach(async () => { for (const s of servers.splice(0)) await new Promise<void>((r) => s.close(() => r())); });
  type Kind = { tier?: "admin" | "read" | "guest"; link?: "fixed" | "temporary" };
  async function fixture(web: Record<string, unknown> = {}) {
    const token = "scratch-token", sessions = new WebSessionStore({ linkKeyOf: (id: string) => (id === "fixed" ? "f".repeat(64) : null) }), chatCopy = new ChatCopyKeys(), fleetConfig = { web, instances: {} };
    const ctx = { webToken: token, webSessions: sessions, chatCopy, fleetConfig, verifyReturningDevice: () => null, logger: { info() {}, warn() {}, error() {}, debug() {} } } as unknown as WebApiContext;
    const server = createServer((req, res) => {
      const link = req.headers["x-test-link"];
      if (link) bindGatewayRequest(req, { surface: "gateway", exposureId: String(link), expectedOrigin: origin, isCurrent: () => true, ...(link === "fixed" ? { named: true } : {}) } as Parameters<typeof bindGatewayRequest>[1]);
      if (!handleWebRequest(req, res, new URL(req.url!, "http://localhost"), ctx)) { res.writeHead(404); res.end(); }
    });
    servers.push(server); await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const as = (k: Kind = {}) => {
      const tier = k.tier ?? "admin", made = sessions.create({ tier, surface: k.link ? "gateway" : "local", label: "Phone", tokenEpoch: tokenEpoch(token), ...(k.link ? { exposureId: k.link } : {}), ...(tier === "guest" ? { owner: { adapterId: "discord", userId: "g1" } } : {}) })!;
      return { sessionId: made.sessionId, headers: { cookie: `${k.link ? "__Host-" : ""}agend_session=${made.sessionId}`, origin, "x-agend-csrf": csrfTokenFor(made.sessionId), "content-type": "application/json", ...(k.link ? { "x-test-link": k.link } : {}) } as Record<string, string> };
    };
    const call = (method: string, path: string, headers: Record<string, string>, body?: unknown) => new Promise<{ status: number; text: string; cache?: string }>((resolve, reject) => {
      const r = request(`${origin}${path}`, { method, headers }, (res) => { const c: Buffer[] = []; res.on("data", (d) => c.push(d)); res.on("end", () => resolve({ status: res.statusCode!, text: Buffer.concat(c).toString(), cache: res.headers["cache-control"] })); }); r.on("error", reject); r.end(body === undefined ? undefined : JSON.stringify(body));
    });
    const mark = (html: string) => ({ state: /data-chat-copy="([^"]*)"/.exec(html)?.[1], key: /data-chat-copy-key="([^"]*)"/.exec(html)?.[1], mark: /data-chat-copy-mark="([^"]*)"/.exec(html)?.[1] });
    return { as, call, chatCopy, fleetConfig, sessions, token, mark, page: async (who: { headers: Record<string, string> }) => { const r = await call("GET", "/ui", who.headers); return { ...r, ...mark(r.text) }; } };
  }
  it("an admin here and over the fixed link: the page carries this sign-in's key and is never stored", async () => {
    const f = await fixture();
    for (const k of [{}, { link: "fixed" as const }]) {
      const who = f.as(k), r = await f.page(who), want = f.chatCopy.keyFor(who.sessionId, tokenEpoch(f.token));
      expect(r.status).toBe(200); expect({ state: r.state, key: r.key, mark: r.mark }).toEqual({ state: "on", ...want }); expect(r.cache).toContain("no-store");
    }
  });
  it("a temporary link, a guest, a read-only sign-in, and everyone while it is off for the Fleet: no key, no mark, not offered", async () => {
    const f = await fixture();
    for (const k of [{ link: "temporary" }, { tier: "guest" }, { tier: "guest", link: "fixed" }, { tier: "read" }] as Kind[]) {
      const who = f.as(k), r = await f.page(who); expect(r.text, JSON.stringify(k)).not.toContain("data-chat-copy"); const q = await f.call("GET", "/ui/chat-copy", who.headers); expect(q.text).not.toMatch(/"offered":true|"key"/);
      expect((await f.call("POST", "/ui/chat-copy", who.headers, { on: true })).status).toBeGreaterThanOrEqual(400);
    }
    const who = f.as(), before = (await f.page(who)).key; f.fleetConfig.web = { chat_copy: false }; expect((await f.page(who)).text).not.toContain("data-chat-copy");
    f.fleetConfig.web = {}; const after = (await f.page(who)).key; expect(after).toBeTruthy(); expect(after).not.toBe(before);                      // copies from before can't be read again
  });
  it("turned off: the page says so and has no key; turned on again, the answer brings it", async () => {
    const f = await fixture(), who = f.as(), other = f.as(), key = (await f.page(who)).key;
    expect(JSON.parse((await f.call("GET", "/ui/chat-copy", who.headers)).text)).toEqual({ offered: true, on: true, scope: "sign-in" });
    const off = await f.call("POST", "/ui/chat-copy", who.headers, { on: false }); expect(JSON.parse(off.text)).toEqual({ offered: true, on: false, scope: "sign-in" });
    const r = await f.page(who); expect([r.state, r.key]).toEqual(["off", undefined]); expect((await f.page(other)).state).toBe("on");
    const on = await f.call("POST", "/ui/chat-copy", who.headers, { on: true }); expect(JSON.parse(on.text)).toMatchObject({ on: true, key }); expect(on.cache).toContain("no-store");
    expect((await f.call("POST", "/ui/chat-copy", who.headers, { on: "yes" })).status).toBe(400); expect((await f.call("POST", "/ui/chat-copy", { ...who.headers, "x-agend-csrf": "" }, { on: false })).status).toBeGreaterThanOrEqual(400);
  });
  it("an ended sign-in gets nothing", async () => {
    const f = await fixture(), who = f.as(); expect((await f.page(who)).key).toBeTruthy(); f.sessions.revokeAll(); expect((await f.call("GET", "/ui", who.headers)).text).not.toContain("data-chat-copy");
  });
  it("is served over the public link, and is not a guest's route", () => {
    for (const m of ["GET", "POST"]) { expect(isPublicWebRoute(m, "/ui/chat-copy")).toBe(true); expect(GUEST_ROUTES.some((r) => (r.methods as readonly string[]).includes(m) && r.pattern.test("/ui/chat-copy"))).toBe(false); }
  });
});
