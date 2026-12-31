/**
 * M-5444 PR 2: who gets the key of a chat copy, and whose choice it is. The rule everywhere: no key for anyone but a complete admin sign-in on this
 * computer or over the fixed link, and no key that an ended sign-in, a rotated token, a renewed secret or a restored home could make again. And a copy that
 * a person turned off in a browser is not turned on there by anything but that person.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer, request, type Server } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { atomicWriteFileSync } from "../src/atomic-write.js";
import { CHAT_COPY_FILE, ChatCopyKeys, OFF_RENEW_DAYS, chatCopyOff, chatCopyOffCookies, chatCopyOffRenewal } from "../src/web-chat-copy.js";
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
  it("a damaged file, or one that can't be read, gives another key; one that can't be written none; never an error", () => {
    const dir = scratch(), k = key(new ChatCopyKeys({ dataDir: dir })), path = join(dir, CHAT_COPY_FILE);
    for (const bad of ["{ nope", "[]", "null", JSON.stringify({ version: 2, secret: "c".repeat(64), tokenEpoch: EPOCH }), JSON.stringify({ version: 1, secret: "short", tokenEpoch: EPOCH })]) { writeFileSync(path, bad); expect(key(new ChatCopyKeys({ dataDir: dir })).key, bad).not.toBe(k.key); expect(file(dir).secret).toMatch(/^[0-9a-f]{64}$/); }
    const warn = vi.fn(), lost = new ChatCopyKeys({ dataDir: scratch(), onWarn: warn, write: () => { throw new Error("EACCES"); } }); expect([lost.keyFor(SID, EPOCH), lost.keyFor(SID, EPOCH)]).toEqual([null, null]); expect(warn).toHaveBeenCalledTimes(1);
  });
  it("a secret that could not be read at the start is ended by a renewal all the same", () => {
    const dir = scratch(), old = key(new ChatCopyKeys({ dataDir: dir })), blind = new ChatCopyKeys({ dataDir: dir, read: () => { throw Object.assign(new Error("EIO"), { code: "EIO" }); } }); expect(blind.renewPending).toBe(true);
    expect([blind.renew(), blind.renewPending]).toEqual([true, false]); expect(file(dir)).not.toHaveProperty("secret"); expect(key(new ChatCopyKeys({ dataDir: dir })).key).not.toBe(old.key);
  });
});

describe("whose choice it is", () => {
  const ann = { adapterId: "discord", userId: "u1" }, ben = { adapterId: "discord", userId: "u2" }, here = { publicLink: false, secure: false }, link = { publicLink: true, secure: true };
  /** A browser: what it holds after these answers, sent as it would be to a page here or over the link. */
  const browser = () => { const jar = new Map<string, string>(); return { jar, header: (https = false) => [...jar].filter(([n]) => https || !n.startsWith("__Host-")).map(([n, v]) => `${n}=${v}`).join("; ") || undefined,
    take: (cookies: string[] | null) => { if (!cookies) throw new Error("refused"); for (const c of cookies) { const [pair, ...attrs] = c.split("; "), [n, v] = pair!.split("=") as [string, string]; if (attrs.includes("Max-Age=0")) jar.delete(n); else jar.set(n, v); } } }; };
  it("is on until turned off; then off for that account in that browser, and nobody else's", () => {
    const b = browser(); expect(chatCopyOff(b.header(), false, ann)).toBe(false); b.take(chatCopyOffCookies(b.header(), here, ann, true)); expect([ann, ben, undefined].map((o) => chatCopyOff(b.header(), false, o))).toEqual([true, false, false]);
    b.take(chatCopyOffCookies(b.header(), here, undefined, true)); b.take(chatCopyOffCookies(b.header(), here, ann, false)); expect([ann, ben, undefined].map((o) => chatCopyOff(b.header(), false, o))).toEqual([false, false, true]);
    b.take(chatCopyOffCookies(b.header(), here, undefined, false)); expect(b.jar.size).toBe(0);
  });
  const DAY = 86_400_000, NOW = 20_000 * DAY + 5_000;
  it("is a cookie scripts can't read, kept as long as a browser keeps one, with no name in it; over https only the `__Host-` one", () => {
    const [plain, ...rest] = chatCopyOffCookies(undefined, here, ann, true, NOW)!, [secure, ...more] = chatCopyOffCookies(undefined, link, ann, true, NOW)!; expect([rest, more]).toEqual([[], []]);
    expect(plain).toMatch(/^agend_chat_copy_off_[0-9a-f]{16}=20000; Path=\/; HttpOnly; SameSite=Strict; Max-Age=34560000$/); expect(secure).toMatch(/^__Host-agend_chat_copy_off_[0-9a-f]{16}=20000; Path=\/; HttpOnly; SameSite=Strict; Max-Age=34560000; Secure$/); expect(plain).not.toMatch(/discord|u1/);
  });
  it("the same address with and without https: turned on again there, no other cookie keeps it off; the plain one stays readable without https, and doesn't count over the public link", () => {
    const b = browser(), tls = { publicLink: false, secure: true }; b.take(chatCopyOffCookies(b.header(), here, ann, true)); expect(chatCopyOff(b.header(true), false, ann)).toBe(true); expect(chatCopyOff(b.header(true), true, ann)).toBe(false);
    const both = chatCopyOffCookies(b.header(true), tls, ann, true)!; expect(both.map((c) => [c.startsWith("__Host-"), c.includes("Secure")])).toEqual([[true, true], [false, false]]); b.take(both); expect(b.jar.size).toBe(2);
    b.take(chatCopyOffCookies(b.header(true), tls, ann, false)); expect([b.jar.size, chatCopyOff(b.header(true), false, ann), chatCopyOff(b.header(), false, ann)]).toEqual([0, false, false]);
  });
  it("turned off without https, then one https page, then without https again: still off (Fable, #5881)", () => {
    const b = browser(), tls = { publicLink: false, secure: true }; b.take(chatCopyOffCookies(b.header(), here, ann, true, NOW)); const later = NOW + (OFF_RENEW_DAYS + 1) * DAY;
    expect(chatCopyOff(b.header(true), false, ann)).toBe(true); const page = chatCopyOffRenewal(b.header(true), tls, ann, later); expect(page).toHaveLength(2); b.take(page);
    const plain = page.find((c) => !c.startsWith("__Host-"))!; expect(plain).not.toContain("Secure"); expect(chatCopyOff(b.header(), false, ann)).toBe(true);
    b.take(chatCopyOffCookies(b.header(true), tls, ann, true, later)); expect(chatCopyOff(b.header(), false, ann)).toBe(true);
  });
  it("can't be turned on where the answer couldn't delete every cookie that says off: refused, for this account only; over https it can", () => {
    // A browser may send the `__Host-` cookie without https too: to http://localhost, or when a proxy stops saying that it was https.
    const b = browser(); b.take(chatCopyOffCookies(undefined, { publicLink: false, secure: true }, ann, true, NOW)); const all = b.header(true); expect(chatCopyOff(all, false, ann)).toBe(true);
    expect([chatCopyOffCookies(all, here, ann, false, NOW), chatCopyOffCookies(all, here, ben, false, NOW) !== null, chatCopyOffCookies(all, here, ann, true, NOW) !== null]).toEqual([null, true, true]); b.take(chatCopyOffCookies(all, { publicLink: false, secure: true }, ann, false, NOW)); expect(b.jar.size).toBe(0);
  });
  it("whatever the cookie holds, it is there: off, until that person turns it on", () => {
    const name = chatCopyOffCookies(undefined, here, ann, true)![0]!.split("=")[0]; for (const odd of ["1", "", "abc", "99999999"]) { expect(chatCopyOff(`a=b; ${name}=${odd}`, false, ann), odd).toBe(true); expect(chatCopyOff(`a=b; ${name}=${odd}`, false, ben), odd).toBe(false); expect(chatCopyOffCookies(`${name}=${odd}`, here, ann, false)![0]).toContain("Max-Age=0"); }
  });
  it("an answer carries nobody else's choice: two made from the same cookies, arriving in either order, end the same (Prism, #5881)", () => {
    // Two Fleets on one host name, two tabs, two accounts: each request was sent before the other's answer was there.
    for (const reversed of [false, true]) for (const [annDoes, benDoes] of [[true, true], [false, true], [true, false], [false, false]] as const) {
      const b = browser(); if (!annDoes) b.take(chatCopyOffCookies(b.header(), here, ann, true, NOW)); if (!benDoes) b.take(chatCopyOffCookies(b.header(), here, ben, true, NOW)); const sent = b.header();
      const answers = [chatCopyOffCookies(sent, here, ann, annDoes, NOW), chatCopyOffCookies(sent, here, ben, benDoes, NOW)]; for (const a of reversed ? answers.reverse() : answers) b.take(a); expect([chatCopyOff(b.header(), false, ann), chatCopyOff(b.header(), false, ben)], `${reversed} ${annDoes} ${benDoes}`).toEqual([annDoes, benDoes]);
    }
    // …and a page's own renewal, late, after another account's choice.
    const b = browser(); b.take(chatCopyOffCookies(b.header(), here, ann, true, NOW)); const later = NOW + 40 * DAY, late = chatCopyOffRenewal(b.header(), here, ann, later); expect(late).toHaveLength(1); b.take(chatCopyOffCookies(b.header(), here, ben, true, later)); b.take(late); expect([ann, ben].map((o) => chatCopyOff(b.header(), false, o))).toEqual([true, true]);
  });
  describe("two Fleets on one host name (M-5455)", () => {
    const one = { ...here, host: "nas:19280" }, two = { ...here, host: "nas:19281" }, off = (b: ReturnType<typeof browser>, at: { host: string }, who: typeof ann | undefined = ann) => chatCopyOff(b.header(), false, who, at.host);
    it("each keeps its own choice, whoever makes it and in whichever order", () => {
      const b = browser(); b.take(chatCopyOffCookies(b.header(), one, ann, true)); expect([off(b, one), off(b, two), off(b, one, ben)]).toEqual([true, false, false]); b.take(chatCopyOffCookies(b.header(), two, ann, true)); b.take(chatCopyOffCookies(b.header(), one, ann, false));
      expect([off(b, one), off(b, two)]).toEqual([false, true]); expect(chatCopyOffRenewal(b.header(), one, ann)).toEqual([]); expect(chatCopyOff(b.header(), false, ann, "NAS:19281")).toBe(true);
    });
    it("a choice from before still says off at both; each page then gives its address one of its own, and only once", () => {
      const b = browser(); b.take(chatCopyOffCookies(undefined, here, ann, true, NOW)); expect([off(b, one), off(b, two), off(b, one, ben)]).toEqual([true, true, false]);
      const page = chatCopyOffRenewal(b.header(), one, ann, NOW); expect(page).toHaveLength(1); b.take(page); expect(b.jar.size).toBe(2); expect(chatCopyOffRenewal(b.header(), one, ann, NOW)).toEqual([]); b.take(chatCopyOffRenewal(b.header(), two, ann, NOW)); expect(b.jar.size).toBe(3);
      b.take(chatCopyOffCookies(b.header(), one, ann, false)); expect([off(b, one), off(b, two), b.jar.size]).toEqual([false, true, 1]);   // on here: the old one goes too, the other Fleet's own stays
    });
    it("turned on before any page renewed it: on, and not off again at the next page", () => {
      const b = browser(); b.take(chatCopyOffCookies(undefined, here, ann, true, NOW)); b.take(chatCopyOffCookies(b.header(), one, ann, false)); expect([off(b, one), b.jar.size, chatCopyOffRenewal(b.header(), one, ann, NOW)]).toEqual([false, 0, []]);
    });
    it("an old one that only https can delete refuses 'on' without https, as before", () => {
      const b = browser(); b.take(chatCopyOffCookies(undefined, { publicLink: false, secure: true }, ann, true, NOW)); expect(chatCopyOffCookies(b.header(true), one, ann, false)).toBeNull(); b.take(chatCopyOffCookies(b.header(true), { ...one, secure: true }, ann, false)); expect(b.jar.size).toBe(0);
    });
  });
  it("a page sets it anew only when it is OFF_RENEW_DAYS old, so a late page hardly ever brings back what the person just turned on", () => {
    const b = browser(); expect(chatCopyOffRenewal(b.header(), here, ann, NOW)).toEqual([]); b.take(chatCopyOffCookies(b.header(), here, ann, true, NOW)); for (const days of [0, 1, OFF_RENEW_DAYS - 1]) expect(chatCopyOffRenewal(b.header(), here, ann, NOW + days * DAY), String(days)).toEqual([]);
    const again = chatCopyOffRenewal(b.header(), here, ann, NOW + OFF_RENEW_DAYS * DAY); expect(again[0]).toMatch(/=20030; .*Max-Age=34560000/); b.take(again); expect(chatCopyOffRenewal(b.header(), here, ann, NOW + OFF_RENEW_DAYS * DAY)).toEqual([]);
    const name = [...b.jar.keys()][0]; for (const odd of ["", "x", "20099"]) expect(chatCopyOffRenewal(`${name}=${odd}`, here, ann, NOW), odd).toHaveLength(1);
  });
});

describe("when the file can't be written", () => {
  const rig = () => { const dir = scratch(), st = { full: false }; const make = () => new ChatCopyKeys({ dataDir: dir, write: (...a) => { if (st.full) throw new Error("ENOSPC"); atomicWriteFileSync(...a); } }); return { dir, st, make }; };
  it("a renewal holds after a restart all the same: the old secret is struck out in place; no new key until it can be saved", () => {
    const h = rig(), keys = h.make(), old = key(keys); h.st.full = true; expect([keys.renew(), keys.renewPending, keys.keyFor(SID, EPOCH)]).toEqual([true, false, null]); expect(file(h.dir).secret).toBe("x".repeat(64)); const again = h.make(); expect(again.keyFor(SID, EPOCH)).toBeNull();
    h.st.full = false; expect(key(again).key).not.toBe(old.key); expect(file(h.dir).secret).toMatch(/^[0-9a-f]{64}$/);
  });
  it("nor can that: it is pending, tried again when the setting is read, also once it is back on", () => {
    const h = rig(), keys = h.make(), old = key(keys), path = join(h.dir, CHAT_COPY_FILE), text = readFileSync(path, "utf8"); h.st.full = true; rmSync(path); mkdirSync(path);           // a folder in its place: opening it to write fails
    expect([keys.renew(), keys.renewPending, keys.keyFor(SID, EPOCH), keys.renew()]).toEqual([false, true, null, false]); rmSync(path, { recursive: true }); writeFileSync(path, text); h.st.full = false;
    (FleetManager.prototype as any).enforceChatCopySwitch.call({ fleetConfig: { web: { chat_copy: true } }, chatCopy: keys }); expect(keys.renewPending).toBe(false); expect(file(h.dir)).not.toHaveProperty("secret"); expect(key(h.make()).key).not.toBe(old.key);
  });
});

it("Go back never brings a secret back, and an exported archive holds none", () => {
  const home = scratch(), aside = scratch(); new ChatCopyKeys({ dataDir: home }).keyFor(SID, EPOCH); keepWithdrawnWebSignins(home, aside); expect(existsSync(join(home, CHAT_COPY_FILE))).toBe(false);
  writeFileSync(join(home, "fleet.yaml"), "instances: {}\n"); new ChatCopyKeys({ dataDir: home }).keyFor(SID, EPOCH); expect([...planRestore(home, scratch()).files.keys()].filter((k) => k.includes("chat-copy"))).toEqual([]);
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
    const ctx = { webToken: token, webSessions: sessions, chatCopy, fleetConfig, logger: { info() {}, warn() {}, error() {}, debug() {} } } as unknown as WebApiContext;
    const server = createServer((req, res) => {
      const link = req.headers["x-test-link"]; if (req.headers["x-test-renamed"]) res.setHeader("Set-Cookie", "agend_session_now=1; Path=/; HttpOnly");      // as the gate does for a browser still on the old name
      if (link) bindGatewayRequest(req, { surface: "gateway", exposureId: String(link), expectedOrigin: origin, isCurrent: () => true, ...(link === "fixed" ? { named: true } : {}) } as Parameters<typeof bindGatewayRequest>[1]);
      if (!handleWebRequest(req, res, new URL(req.url!, "http://localhost"), ctx)) { res.writeHead(404); res.end(); }
    });
    servers.push(server); await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const as = (k: Kind = {}, owner?: { adapterId: string; userId: string }) => {
      const tier = k.tier ?? "admin", made = sessions.create({ tier, surface: k.link ? "gateway" : "local", label: "Phone", tokenEpoch: tokenEpoch(token), ...(k.link ? { exposureId: k.link } : {}), ...(tier === "guest" ? { owner: { adapterId: "discord", userId: "g1" } } : owner ? { owner } : {}) })!;
      return { sessionId: made.sessionId, headers: { cookie: `${k.link ? "__Host-" : ""}agend_session=${made.sessionId}`, origin, "x-agend-csrf": csrfTokenFor(made.sessionId), "content-type": "application/json", ...(k.link ? { "x-test-link": k.link } : {}) } as Record<string, string> };
    };
    const call = (method: string, path: string, headers: Record<string, string>, body?: unknown) => new Promise<{ status: number; text: string; cache?: string; set: string[] }>((resolve, reject) => {
      const r = request(`${origin}${path}`, { method, headers }, (res) => { const c: Buffer[] = []; res.on("data", (d) => c.push(d)); res.on("end", () => resolve({ status: res.statusCode!, text: Buffer.concat(c).toString(), cache: res.headers["cache-control"], set: res.headers["set-cookie"] ?? [] })); }); r.on("error", reject); r.end(body === undefined ? undefined : JSON.stringify(body));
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
  /** The same browser goes on: this request's cookies, with what the answer set. */
  const after = (who: { headers: Record<string, string> }, set: string[]) => { const jar = new Map(who.headers.cookie!.split("; ").map((c) => c.split("=") as [string, string])); for (const c of set) { const [n, v] = c.split(";")[0]!.split("=") as [string, string]; if (/Max-Age=0/.test(c)) jar.delete(n); else jar.set(n, v); } who.headers.cookie = [...jar].map((c) => c.join("=")).join("; "); };
  it("turned off: the answer and the next page say so, without a key, and an old choice is kept for longer by a page; turned on again, the answer brings the key", async () => {
    const f = await fixture(); for (const k of [{}, { link: "fixed" as const }]) {
      const who = f.as(k), had = (await f.page(who)).key; expect(JSON.parse((await f.call("GET", "/ui/chat-copy", who.headers)).text)).toEqual({ offered: true, on: true });
      const off = await f.call("POST", "/ui/chat-copy", who.headers, { on: false }); expect([off.status, JSON.parse(off.text)]).toEqual([200, { offered: true, on: false }]); expect(off.set).toHaveLength(1); after(who, off.set);
      const r = await f.page(who); expect([r.state, r.key, r.set]).toEqual(["off", undefined, []]); const [name] = off.set[0]!.split("="), old = await f.page({ headers: { ...who.headers, cookie: who.headers.cookie!.replace(new RegExp(`${name}=\\d+`), `${name}=1`) } }); expect([old.state, old.set]).toEqual(["off", off.set]); expect(JSON.parse((await f.call("GET", "/ui/chat-copy", who.headers)).text)).toEqual({ offered: true, on: false }); expect((await f.page(f.as(k))).state).toBe("on");
      const on = await f.call("POST", "/ui/chat-copy", who.headers, { on: true }); expect(JSON.parse(on.text)).toMatchObject({ offered: true, on: true, key: had }); expect(on.cache).toContain("no-store"); after(who, on.set); expect((await f.page(who)).state).toBe("on");
    }
    const who = f.as(); expect((await f.call("POST", "/ui/chat-copy", who.headers, { on: "yes" })).status).toBe(400); expect((await f.call("POST", "/ui/chat-copy", { ...who.headers, "x-agend-csrf": "" }, { on: false })).status).toBeGreaterThanOrEqual(400);
  });
  it("M-5455: one browser, two Fleets on one host name: off in one leaves the other on; an old cookie is off in both and is kept by each page for its own address", async () => {
    const a = await fixture(), b = await fixture(), x = a.as(), y = b.as(), sent = (who: { headers: Record<string, string> }, extra: string) => ({ headers: { ...who.headers, cookie: `${who.headers.cookie}; ${extra}` } });
    const own = (await a.call("POST", "/ui/chat-copy", x.headers, { on: false })).set[0]!.split(";")[0]!; expect([(await a.page(sent(x, own))).state, (await b.page(sent(y, own))).state]).toEqual(["off", "on"]);
    const old = chatCopyOffCookies(undefined, { publicLink: false, secure: false }, undefined, true)![0]!.split(";")[0]!, [p, q] = [await a.page(sent(x, old)), await b.page(sent(y, old))]; expect([p.state, p.key, q.state, q.key]).toEqual(["off", undefined, "off", undefined]);
    expect([p.set.length, q.set.length]).toEqual([1, 1]); const names = [old, own, q.set[0]!].map(c => c.split("=")[0]); expect(p.set[0]!.split("=")[0]).toBe(names[1]); expect(new Set(names).size).toBe(3);
    const on = await a.call("POST", "/ui/chat-copy", sent(x, `${old}; ${own}`).headers, { on: true }); expect(on.set.map(c => [c.split("=")[0], /Max-Age=0/.test(c)]).sort()).toEqual([[names[0], true], [names[1], true]].sort());
  });
  it("never takes another cookie of the same answer away: a browser that is just given its session cookie under the current name gets both", async () => {
    const f = await fixture(), who = f.as(), renamed = { ...who.headers, "x-test-renamed": "1" }, both = (set: string[]) => set.map((c) => c.split("=")[0]!.replace(/_[0-9a-f]{16}$/, "")).sort();
    const off = await f.call("POST", "/ui/chat-copy", renamed, { on: false }); expect(both(off.set)).toEqual(["agend_chat_copy_off", "agend_session_now"]); after(who, off.set);
    const old = who.headers.cookie!.replace(/(agend_chat_copy_off_[0-9a-f]{16})=\d+/, "$1=1"), page = await f.page({ headers: { ...who.headers, cookie: old, "x-test-renamed": "1" } }); expect([page.state, both(page.set)]).toEqual(["off", ["agend_chat_copy_off", "agend_session_now"]]);
    expect(both((await f.call("POST", "/ui/chat-copy", { ...who.headers, "x-test-renamed": "1" }, { on: true })).set)).toEqual(["agend_chat_copy_off", "agend_session_now"]);
  });
  it("a refused choice says so and changes nothing: never 'on' for someone who asked for off, nor a key for a choice that wasn't made", async () => {
    let full = false; const f = await fixture({}, new ChatCopyKeys({ dataDir: scratch(), write: (...a) => { if (full) throw new Error("ENOSPC"); atomicWriteFileSync(...a); } }));
    const left = f.as(), name = (await f.call("POST", "/ui/chat-copy", left.headers, { on: false })).set[0]!.split("=")[0]!; left.headers.cookie += `; __Host-${name}=1`;
    const no = await f.call("POST", "/ui/chat-copy", left.headers, { on: true }); expect([no.status, JSON.parse(no.text), no.set]).toEqual([500, { error: "chat_copy_not_saved" }, []]); expect((await f.page(left)).state).toBe("off");
    const other = f.as(); after(other, (await f.call("POST", "/ui/chat-copy", other.headers, { on: false })).set); full = true; f.chatCopy.renew(); const still = await f.call("POST", "/ui/chat-copy", other.headers, { on: true }); expect([still.status, still.set]).toEqual([500, []]); expect(still.text).not.toContain('"key"'); expect((await f.page(other)).state).toBe("off");
    const third = await f.page(f.as()); expect(third.status).toBe(200); expect(third.text).not.toContain("data-chat-copy");                         // no key can be saved: a page without one
  });
  it("an ended sign-in gets nothing", async () => {
    const f = await fixture(), who = f.as(); expect((await f.page(who)).key).toBeTruthy(); f.sessions.revokeAll(); expect((await f.call("GET", "/ui", who.headers)).text).not.toContain("data-chat-copy");
  });
  it("is served over the public link, and is not a guest's route", () => {
    for (const m of ["GET", "POST"]) { expect(isPublicWebRoute(m, "/ui/chat-copy")).toBe(true); expect(GUEST_ROUTES.some((r) => (r.methods as readonly string[]).includes(m) && r.pattern.test("/ui/chat-copy"))).toBe(false); }
  });
});
