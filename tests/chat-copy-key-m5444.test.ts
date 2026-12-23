/**
 * M-5444 PR 2: who gets the key of a chat copy, and whose choice it is. The rule everywhere: no key for anyone but a complete admin sign-in on this
 * computer or over the fixed link, and no key that an ended sign-in, a rotated token, a renewed secret or a restored home could make again.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer, request, type Server } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { atomicWriteFileSync } from "../src/atomic-write.js";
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
/** The key, where there must be one. */
const key = (keys: ChatCopyKeys, id = SID, epoch = EPOCH) => { const k = keys.keyFor(id, epoch); if (!k) throw new Error("no key"); return k; };
const file = (dir: string) => JSON.parse(readFileSync(join(dir, CHAT_COPY_FILE), "utf8"));

describe("the key", () => {
  it("is the same for the same sign-in, also after a restart; another sign-in has another", () => {
    const dir = scratch(), k = key(new ChatCopyKeys({ dataDir: dir }), SID, EPOCH), again = new ChatCopyKeys({ dataDir: dir });
    expect(key(again, SID, EPOCH)).toEqual(k); expect(Buffer.from(k.key, "base64")).toHaveLength(32); expect(k.mark).toMatch(/^[0-9a-f]{16}$/);
    const other = key(again, OTHER, EPOCH); expect(other.key).not.toBe(k.key); expect(other.mark).not.toBe(k.mark);
  });
  it("a rotated web token and renew() make every earlier key impossible to make again", () => {
    const dir = scratch(), keys = new ChatCopyKeys({ dataDir: dir }), first = key(keys, SID, EPOCH), rotated = key(keys, SID, NEXT);
    expect(rotated.key).not.toBe(first.key); expect(key(keys, SID, EPOCH).key).not.toBe(first.key);        // …not even with the old token back
    const before = key(keys, SID, EPOCH); keys.renew(); expect(file(dir)).not.toHaveProperty("secret"); expect(key(keys, SID, EPOCH).key).not.toBe(before.key);
  });
  it("comes from a secret of its own in a private file that holds neither the key, the sign-in nor the token", () => {
    const dir = scratch(), k = key(new ChatCopyKeys({ dataDir: dir }), SID, EPOCH), text = readFileSync(join(dir, CHAT_COPY_FILE), "utf8");
    expect(statSync(join(dir, CHAT_COPY_FILE)).mode & 0o777).toBe(0o600); expect(file(dir).secret).toMatch(/^[0-9a-f]{64}$/);
    for (const v of [k.key, Buffer.from(k.key, "base64").toString("hex"), k.mark, SID, sessionIdHash(SID), "token-1"]) expect(text).not.toContain(v);
  });
  it("a damaged secret gives another key, a file that can't be written none; never an error", () => {
    const dir = scratch(), k = key(new ChatCopyKeys({ dataDir: dir })); writeFileSync(join(dir, CHAT_COPY_FILE), JSON.stringify({ version: 1, secret: "short", tokenEpoch: EPOCH, off: [] })); expect(key(new ChatCopyKeys({ dataDir: dir })).key).not.toBe(k.key);
    const warn = vi.fn(), lost = new ChatCopyKeys({ dataDir: scratch(), onWarn: warn, write: () => { throw new Error("EACCES"); } });
    expect([lost.keyFor(SID, EPOCH), lost.keyFor(SID, EPOCH), lost.setOff({ who: "d".repeat(64) }, true), lost.isOff({ who: "d".repeat(64) })]).toEqual([null, null, false, false]); expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe("whose choice it is", () => {
  const owner = { adapterId: "discord", userId: "u1" }, session = (o?: typeof owner, id = SID) => ({ idHash: sessionIdHash(id), absoluteExpiry: 5_000, ...(o ? { owner: o } : {}) }), device = (o = owner, more = {}) => ({ idHash: "e".repeat(64), owner: { ...o, chatId: "G" }, ...more });
  it("an account on its own device keeps it across sign-ins; anything less is that sign-in's only", () => {
    const mine = chatCopyWho(session(owner), [device()]); expect(mine).not.toHaveProperty("until"); expect(chatCopyWho(session(owner, OTHER), [device()])).toEqual(mine);
    for (const w of [chatCopyWho(session(owner), [null]), chatCopyWho(session(), [device()]), chatCopyWho(session(owner), [device({ adapterId: "discord", userId: "u2" })]), chatCopyWho(session(owner), [device(owner, { tier: "guest" })])]) { expect(w.until).toBe(5_000); expect(w.who).not.toBe(mine.who); }
    expect(chatCopyWho(session({ adapterId: "discord", userId: "u2" }), [device({ adapterId: "discord", userId: "u2" })]).who).not.toBe(mine.who);
  });
  it("follows the browser when a sign-in replaces its device, and picks this account's among several", () => {
    const first = device(), next = device(owner, { idHash: "f".repeat(64), line: first.idHash }), theirs = device({ adapterId: "discord", userId: "u2" }), mine = chatCopyWho(session(owner), [first]);
    expect(chatCopyWho(session(owner, OTHER), [next])).toEqual(mine); expect(chatCopyWho(session(owner), [null, theirs, next])).toEqual(mine); expect(chatCopyWho(session(owner), [device(owner, { idHash: "f".repeat(64) })]).who).not.toBe(mine.who);
  });
  it("is on until turned off, survives a restart and a renewed secret, and a sign-in's own ends with it", () => {
    const dir = scratch(); let now = 1_000; const make = () => new ChatCopyKeys({ dataDir: dir, now: () => now }), a = { who: "1".repeat(64) }, b = { who: "2".repeat(64), until: 5_000 }, keys = make();
    expect(keys.isOff(a)).toBe(false); expect([keys.setOff(a, true), keys.setOff(b, true)]).toEqual([true, true]); keys.renew(); key(keys, SID, NEXT);
    expect([make().isOff(a), make().isOff(b)]).toEqual([true, true]); now = 6_000; expect([make().isOff(a), make().isOff(b)]).toEqual([true, false]);
    expect(make().setOff(a, false)).toBe(true); expect(make().isOff(a)).toBe(false); expect(file(dir).off).toEqual([]);
  });
  const who = (i: number) => i.toString(16).padStart(64, "0"), full = () => { const dir = scratch(); writeFileSync(join(dir, CHAT_COPY_FILE), JSON.stringify({ version: 1, off: Array.from({ length: CHAT_COPY_OFF_MAX }, (_, i) => ({ who: who(i), at: i + 1 })) })); return { dir, keys: new ChatCopyKeys({ dataDir: dir, now: () => 1_000 }) }; };
  it("no room: the new choice is refused, of either kind, and nobody else's goes for it; turning it on again always works", () => {
    const f = full(), mine = { who: who(9_001) }, once = { who: who(9_002), until: 9_000 }; expect([f.keys.setOff(mine, true), f.keys.isOff(mine), f.keys.setOff(once, true), f.keys.isOff(once)]).toEqual([false, false, false, false]);
    expect(file(f.dir).off).toHaveLength(CHAT_COPY_OFF_MAX); expect([f.keys.isOff({ who: who(0) }), f.keys.setOff({ who: who(0) }, true)]).toEqual([true, true]);        // changing one's own needs no room
    expect([f.keys.setOff({ who: who(1) }, false), f.keys.setOff(once, true), f.keys.isOff(once), f.keys.isOff({ who: who(2) })]).toEqual([true, true, true, true]);
  });
});

describe("when the file is there and can't be read", () => {
  const eio = () => { throw Object.assign(new Error("EIO: i/o error, read"), { code: "EIO" }); }, me = { who: "1".repeat(64) };
  const rig = () => { const dir = scratch(), first = new ChatCopyKeys({ dataDir: dir }), old = key(first); first.setOff(me, true); const st = { bad: true }, warn = vi.fn(), text = readFileSync(join(dir, CHAT_COPY_FILE), "utf8"); return { dir, old, st, warn, text, keys: new ChatCopyKeys({ dataDir: dir, onWarn: warn, read: (p) => (st.bad ? eio() : readFileSync(p, "utf8")) }) }; };
  it("no key, no choice and no writing until it can be; then whoever had turned it off still has, and the key is the one from before", () => {
    const h = rig(); expect([h.keys.ready(), h.keys.keyFor(SID, EPOCH), h.keys.isOff({ who: "2".repeat(64) }), h.keys.setOff({ who: "2".repeat(64) }, true)]).toEqual([false, null, true, false]);
    expect(readFileSync(join(h.dir, CHAT_COPY_FILE), "utf8")).toBe(h.text); expect(h.warn).toHaveBeenCalledTimes(1); h.st.bad = false; expect([h.keys.ready(), h.keys.isOff(me), h.keys.isOff({ who: "2".repeat(64) })]).toEqual([true, true, false]); expect(key(h.keys)).toEqual(h.old);
  });
  it("a renewal meanwhile holds once it can be read: the old secret never counts again, the choices stay", () => {
    const h = rig(); expect([h.keys.renew(), h.keys.renewPending]).toEqual([false, true]); h.st.bad = false; expect([h.keys.ready(), h.keys.renewPending, h.keys.isOff(me)]).toEqual([true, false, true]); expect(key(h.keys).key).not.toBe(h.old.key);
  });
  it("one that isn't what AgEnD writes is left as it is, and holds everything back too; one that isn't there at all is a fresh start", () => {
    for (const bad of ["{ nope", "[]", "null", JSON.stringify({ version: 2, off: [] }), JSON.stringify({ version: 1, off: "x" })]) { const dir = scratch(), path = join(dir, CHAT_COPY_FILE); writeFileSync(path, bad); const k = new ChatCopyKeys({ dataDir: dir }); expect([k.keyFor(SID, EPOCH), k.setOff(me, true), readFileSync(path, "utf8")], bad).toEqual([null, false, bad]); rmSync(path); expect([k.ready(), k.isOff(me), !!k.keyFor(SID, EPOCH)]).toEqual([true, false, true]); }
  });
});

describe("when the file can't be written", () => {
  const rig = () => { const dir = scratch(), st = { full: false }, warn = vi.fn(); const make = () => new ChatCopyKeys({ dataDir: dir, onWarn: warn, write: (...a) => { if (st.full) throw new Error("ENOSPC"); atomicWriteFileSync(...a); } }); return { dir, st, warn, make }; };
  const me = { who: "1".repeat(64) }, you = { who: "2".repeat(64) };
  it("a choice that isn't saved is not made: neither way", () => {
    const h = rig(), keys = h.make(); keys.setOff(me, true); h.st.full = true;
    expect([keys.setOff(me, false), keys.isOff(me), keys.setOff(you, true), keys.isOff(you)]).toEqual([false, true, false, false]); expect([h.make().isOff(me), h.make().isOff(you)]).toEqual([true, false]);
    h.st.full = false; expect([keys.setOff(me, false), keys.isOff(me)]).toEqual([true, false]);
  });
  it("a renewal holds after a restart all the same: the old secret is struck out in place, the choices stay; no new key until it can be saved", () => {
    const h = rig(), keys = h.make(), old = key(keys); keys.setOff(me, true); h.st.full = true; expect([keys.renew(), keys.renewPending, keys.keyFor(SID, EPOCH)]).toEqual([true, false, null]);
    expect(file(h.dir)).toMatchObject({ secret: "x".repeat(64), off: [{ who: me.who }] }); const again = h.make(); expect(again.isOff(me)).toBe(true); expect(again.keyFor(SID, EPOCH)).toBeNull();
    h.st.full = false; expect(key(again).key).not.toBe(old.key); expect(file(h.dir).secret).toMatch(/^[0-9a-f]{64}$/);
  });
  it("nor can that: it is pending, tried again when the setting is read, also once it is back on", () => {
    const h = rig(), keys = h.make(), old = key(keys), path = join(h.dir, CHAT_COPY_FILE), text = readFileSync(path, "utf8"); h.st.full = true; rmSync(path); mkdirSync(path);           // a folder in its place: opening it to write fails
    expect([keys.renew(), keys.renewPending, keys.keyFor(SID, EPOCH), keys.renew()]).toEqual([false, true, null, false]); rmSync(path, { recursive: true }); writeFileSync(path, text); h.st.full = false;
    (FleetManager.prototype as any).enforceChatCopySwitch.call({ fleetConfig: { web: { chat_copy: true } }, chatCopy: keys }); expect(keys.renewPending).toBe(false); expect(file(h.dir)).not.toHaveProperty("secret"); expect(key(h.make()).key).not.toBe(old.key);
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
  const data = scratch(), home = scratch(); writeFileSync(join(data, "fleet.yaml"), "instances: {}\n"); const keys = new ChatCopyKeys({ dataDir: data }); key(keys, SID, EPOCH);
  const planned = () => (planRestore(data, home).files as Map<string, { json?: string; bytes: number }>).get(`fleet/${CHAT_COPY_FILE}`); expect(planned()).toBeUndefined();
  keys.setOff({ who: "1".repeat(64) }, true); const p = planned()!; expect(JSON.parse(p.json!)).toEqual({ version: 1, off: [{ who: "1".repeat(64), at: expect.any(Number) }] }); expect(p.bytes).toBe(Buffer.byteLength(p.json!)); expect(file(data)).toHaveProperty("secret");
});

describe("web.chat_copy: false", () => {
  it("ends every copy at once: when the setting changes or is read again, and at a start, without waiting for a page", () => {
    const enforce = (FleetManager.prototype as any).enforceChatCopySwitch as (this: object) => void, keys = new ChatCopyKeys(), first = key(keys, SID, EPOCH), fleet = (web?: object) => ({ fleetConfig: { web }, chatCopy: keys });
    enforce.call(fleet({})); enforce.call(fleet({ chat_copy: true })); expect(key(keys, SID, EPOCH)).toEqual(first); enforce.call(fleet({ chat_copy: false })); expect(key(keys, SID, EPOCH).key).not.toBe(first.key); expect(() => enforce.call({ fleetConfig: null, chatCopy: null })).not.toThrow();
    const dir = scratch(); writeFileSync(join(dir, "web.token"), "c".repeat(48), { mode: 0o600 }); const saved = key(new ChatCopyKeys({ dataDir: dir }), SID, EPOCH), fm = new FleetManager(dir) as any; fm.fleetConfig = { instances: {}, web: { chat_copy: false } }; fm.initializeWebSessions();
    expect(file(dir)).not.toHaveProperty("secret"); expect(fm.chatCopy.keyFor(SID, EPOCH).key).not.toBe(saved.key);
    const src = readFileSync("src/fleet-manager.ts", "utf8"); expect(src.match(/this\.enforceGuestSwitch\(\);[^\n]*\n\s*this\.enforceChatCopySwitch\(\);/g)).toHaveLength(2);        // a reload, and a Settings save
  });
});

describe("the page and the route", () => {
  const servers: Server[] = []; afterEach(async () => { for (const s of servers.splice(0)) await new Promise<void>((r) => s.close(() => r())); });
  type Kind = { tier?: "admin" | "read" | "guest"; link?: "fixed" | "temporary" };
  async function fixture(web: Record<string, unknown> = {}, chatCopy = new ChatCopyKeys()) {
    const token = "scratch-token", sessions = new WebSessionStore({ linkKeyOf: (id: string) => (id === "fixed" ? "f".repeat(64) : null) }), fleetConfig = { web, instances: {} };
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
  it("turning it on that can't be saved: 500, and the next page is still without a key; off likewise stays on", async () => {
    const dir = scratch(); let full = false; const f = await fixture({}, new ChatCopyKeys({ dataDir: dir, write: (...a) => { if (full) throw new Error("ENOSPC"); atomicWriteFileSync(...a); } })), who = f.as();
    expect((await f.call("POST", "/ui/chat-copy", who.headers, { on: false })).status).toBe(200); full = true; const failed = await f.call("POST", "/ui/chat-copy", who.headers, { on: true }); expect(failed.status).toBe(500); expect(failed.text).not.toContain('"key"');
    let r = await f.page(who); expect([r.state, r.key]).toEqual(["off", undefined]); full = false; expect((await f.call("POST", "/ui/chat-copy", who.headers, { on: true })).status).toBe(200);
    full = true; expect((await f.call("POST", "/ui/chat-copy", who.headers, { on: false })).status).toBe(500); r = await f.page(who); expect(r.state).toBe("on");
    f.chatCopy.renew(); r = await f.page(who); expect(r.status).toBe(200); expect(r.text).not.toContain("data-chat-copy");                         // no key can be saved: a page without one
  });
  it("no room for the choice: 500, and it is still on; while the choices can't be read: not offered, no key on the page, nothing turned back on", async () => {
    const dir = scratch(), who = (i: number) => i.toString(16).padStart(64, "0"); writeFileSync(join(dir, CHAT_COPY_FILE), JSON.stringify({ version: 1, off: Array.from({ length: CHAT_COPY_OFF_MAX }, (_, i) => ({ who: who(i), at: 1 })) })); let bad = false;
    const f = await fixture({}, new ChatCopyKeys({ dataDir: dir })), me = f.as(), no = await f.call("POST", "/ui/chat-copy", me.headers, { on: false }); expect([no.status, JSON.parse(no.text)]).toEqual([500, { error: "chat_copy_not_saved" }]); expect((await f.page(me)).state).toBe("on");
    const g = await fixture({}, new ChatCopyKeys({ dataDir: scratch() })), them = g.as(); await g.call("POST", "/ui/chat-copy", them.headers, { on: false }); const store = g.chatCopy as any, path = store.path; store.unread = true; store.read = (p: string) => { if (bad) throw Object.assign(new Error("EIO"), { code: "EIO" }); return readFileSync(p, "utf8"); }; bad = true;
    const text = readFileSync(path, "utf8"), page = await g.page(them); expect(page.status).toBe(200); expect(page.text).not.toContain("data-chat-copy"); expect(JSON.parse((await g.call("GET", "/ui/chat-copy", them.headers)).text)).toEqual({ offered: false, on: false }); expect((await g.call("POST", "/ui/chat-copy", them.headers, { on: true })).status).toBe(403);
    expect(readFileSync(path, "utf8")).toBe(text); bad = false; expect((await g.page(them)).state).toBe("off");
  });
  it("an ended sign-in gets nothing", async () => {
    const f = await fixture(), who = f.as(); expect((await f.page(who)).key).toBeTruthy(); f.sessions.revokeAll(); expect((await f.call("GET", "/ui", who.headers)).text).not.toContain("data-chat-copy");
  });
  it("is served over the public link, and is not a guest's route", () => {
    for (const m of ["GET", "POST"]) { expect(isPublicWebRoute(m, "/ui/chat-copy")).toBe(true); expect(GUEST_ROUTES.some((r) => (r.methods as readonly string[]).includes(m) && r.pattern.test("/ui/chat-copy"))).toBe(false); }
  });
});
