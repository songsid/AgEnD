/** M-5444 PR 1: how long a chat took to show its first message, as one log line. The page measures without getting in the way; the server writes numbers only. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createServer, request, type Server } from "node:http";
import { h, page, type AppPage } from "./helpers/app-harness.js";
import { CHAT_OPENED_PER_MINUTE, chatOpenedLimiter, chatOpenedLine, ownTimeHeader, parseChatOpened, requestArrived } from "../src/chat-open-log.js";
import { WebSessionStore, csrfTokenFor, tokenEpoch } from "../src/web-session.js";
import { handleWebRequest, type WebApiContext } from "../src/web-api.js";
import { bindGatewayRequest } from "../src/web-request-context.js";
import { isPublicWebRoute } from "../src/public-web-gateway.js";
import { GUEST_ROUTES } from "../src/web-guest-access.js";

const GOOD = { how: "load", first: 1290, page: 410, reload: false, phone: true, app: true, copy: false };

describe("the line", () => {
  it("is the page's numbers and the server's own word for the link", () => {
    expect(chatOpenedLine(parseChatOpened(GOOD)!, "fixed")).toBe("Chat opened how=load first=1290 page=410 reload=0 device=phone app=1 link=fixed copy=0");
    expect(chatOpenedLine(parseChatOpened({ how: "switch", first: 310, reload: false, phone: false, app: false, copy: true })!, "local")).toBe("Chat opened how=switch first=310 reload=0 device=desk app=0 link=local copy=1");
  });
  it("takes nothing else: no text, no odd numbers, nothing missing; what is extra is dropped", () => {
    for (const bad of [null, [], "x", { ...GOOD, how: "load x=1" }, { ...GOOD, first: "1290" }, { ...GOOD, first: -1 }, { ...GOOD, first: 1.5 }, { ...GOOD, first: 60_001 }, { ...GOOD, page: "410\nfake" }, { ...GOOD, phone: 1 }, { ...GOOD, copy: undefined }]) expect(parseChatOpened(bad), JSON.stringify(bad)).toBeNull();
    expect(parseChatOpened({ ...GOOD, chat: "atlas", text: "hello" })).toEqual(GOOD);
  });
  it("refuses text and switch reports in the load-only compression field", () => {
    expect(parseChatOpened({ ...GOOD, compressed: "gzip" })).toBeNull();
    expect(parseChatOpened({ ...GOOD, how: "switch", compressed: true })).toBeNull();
  });
  // S-793: the page's own time in three parts. An older page sends none of them, and its line stays as it was.
  it("the three parts of the page's time, all or none", () => {
    const PARTS = { connect: 180, server: 190, download: 40 };
    expect(chatOpenedLine(parseChatOpened({ ...GOOD, ...PARTS })!, "fixed")).toBe("Chat opened how=load first=1290 page=410 connect=180 server=190 download=40 reload=0 device=phone app=1 link=fixed copy=0");
    for (const bad of [{ ...GOOD, connect: 180 }, { ...GOOD, ...PARTS, server: undefined }, { ...GOOD, ...PARTS, server: "190" }, { ...GOOD, ...PARTS, download: -1 }, { ...GOOD, ...PARTS, connect: 60_001 }, { ...GOOD, ...PARTS, page: undefined }]) expect(parseChatOpened(bad), JSON.stringify(bad)).toBeNull();
  });
  it("in the page: they add up to the page's time, and a browser that doesn't tell all of them sends none", async () => {
    const pg = page({ url: "http://127.0.0.1:19280/" });
    try {
      const { pageParts } = await import("/ui/js/chat-open-time.js") as any;
      expect(pageParts({ requestStart: 180.4, responseStart: 370.2, responseEnd: 410.4 })).toEqual({ connect: 180, server: 190, download: 40 });
      for (const none of [null, undefined, {}, { requestStart: 0, responseStart: 370, responseEnd: 410 }, { requestStart: 180, responseStart: 0, responseEnd: 410 }, { requestStart: 180, responseStart: 370 }]) expect(pageParts(none)).toEqual({});
    } finally { pg.restore(); }
  });
  // S-958: how much of "server" is AgEnD's own work. Only beside the three parts, and never more than the whole wait.
  it("the server's own time, beside the parts; one that can't be right is left out, and the rest stays", () => {
    const PARTS = { connect: 180, server: 190, download: 40 }, line = "Chat opened how=load first=1290 page=410 connect=180 server=190 download=40";
    expect(chatOpenedLine(parseChatOpened({ ...GOOD, ...PARTS, own: 15 })!, "fixed")).toBe(`${line} own=15 reload=0 device=phone app=1 link=fixed copy=0`);
    expect(chatOpenedLine(parseChatOpened({ ...GOOD, ...PARTS, own: 0 })!, "fixed")).toContain(" own=0 ");
    for (const own of [undefined, null, "15", -1, 1.5, 191, NaN, "15\nfake"]) expect(chatOpenedLine(parseChatOpened({ ...GOOD, ...PARTS, own })!, "fixed")).toBe(`${line} reload=0 device=phone app=1 link=fixed copy=0`);
    expect(parseChatOpened({ ...GOOD, own: 15 })).toEqual(GOOD);
  });
  it("in the page: from AgEnD's own entry, not from one a proxy added; an older server or browser gives none", async () => {
    const pg = page({ url: "http://127.0.0.1:19280/" });
    try {
      const { pageParts } = await import("/ui/js/chat-open-time.js") as any, nav = { requestStart: 180.4, responseStart: 370.2, responseEnd: 410.4 }, parts = { connect: 180, server: 190, download: 40 };
      expect(pageParts({ ...nav, serverTiming: [{ name: "cfEdge", duration: 9 }, { name: "agend", duration: 15 }] })).toEqual({ ...parts, own: 15 });
      for (const serverTiming of [undefined, [], [{ name: "cfEdge", duration: 9 }], [{ name: "agend", duration: -1 }], [{ name: "agend" }]]) expect(pageParts({ ...nav, serverTiming })).toEqual(parts);
      expect(pageParts({ serverTiming: [{ name: "agend", duration: 15 }] })).toEqual({});
    } finally { pg.restore(); }
  });
  // S-958: when the app's code was ready, and why no copy was shown.
  it("code only for a page that was opened, miss only without a copy, in fixed words", () => {
    const line = (o: object) => chatOpenedLine(parseChatOpened({ ...GOOD, ...o })!, "fixed");
    expect(line({ code: 820, miss: "none" })).toBe("Chat opened how=load first=1290 page=410 code=820 reload=0 device=phone app=1 link=fixed copy=0 miss=none");
    expect(line({ connect: 180, server: 190, download: 40, own: 15, code: 820, miss: "late" })).toBe("Chat opened how=load first=1290 page=410 connect=180 server=190 download=40 own=15 code=820 reload=0 device=phone app=1 link=fixed copy=0 miss=late");
    expect(chatOpenedLine(parseChatOpened({ how: "switch", first: 310, reload: false, phone: false, app: false, copy: false, miss: "none" })!, "local")).toBe("Chat opened how=switch first=310 reload=0 device=desk app=0 link=local copy=0 miss=none");
    for (const bad of [{ code: "820" }, { code: -1 }, { code: 60_001 }, { how: "switch", page: undefined, code: 820 }, { miss: "none\nfake" }, { miss: "atlas" }, { miss: true }, { copy: true, miss: "none" }]) expect(parseChatOpened({ ...GOOD, ...bad }), JSON.stringify(bad)).toBeNull();
  });
  it("at most so many a minute", () => {
    let now = 0; const allow = chatOpenedLimiter(() => now);
    for (let i = 0; i < CHAT_OPENED_PER_MINUTE; i++) expect(allow()).toBe(true);
    expect(allow()).toBe(false); now = 60_000; expect(allow()).toBe(true);
  });
});

describe("POST /ui/chat-opened", () => {
  const servers: Server[] = [];
  afterEach(async () => { for (const s of servers.splice(0)) await new Promise<void>((r) => s.close(() => r())); });
  async function fixture() {
    const token = "scratch-token", sessions = new WebSessionStore({}), lines: string[] = [];
    const ctx = { webToken: token, webSessions: sessions, logger: { info: (l: unknown) => { if (typeof l === "string") lines.push(l); }, warn() {}, error() {}, debug() {} } } as unknown as WebApiContext;
    const server = createServer((req, res) => {
      const link = req.headers["x-test-link"];
      if (link) bindGatewayRequest(req, { surface: "gateway", exposureId: "e1", expectedOrigin: origin, isCurrent: () => true, ...(link === "fixed" ? { named: true } : {}) } as Parameters<typeof bindGatewayRequest>[1]);
      if (!handleWebRequest(req, res, new URL(req.url!, "http://localhost"), ctx)) { res.writeHead(404); res.end(); }
    });
    servers.push(server); await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const as = (tier: "admin" | "read" | "guest", link = "") => {
      const made = sessions.create({ tier, surface: link ? "gateway" : "local", label: "Phone", tokenEpoch: tokenEpoch(token), ...(link ? { exposureId: "e1" } : {}), ...(tier === "guest" ? { owner: { adapterId: "discord", userId: "g1" } } : {}) })!;
      return { cookie: `${link ? "__Host-" : ""}agend_session=${made.sessionId}`, origin, "x-agend-csrf": csrfTokenFor(made.sessionId), "content-type": "application/json", ...(link ? { "x-test-link": link } : {}) } as Record<string, string>;
    };
    const post = (headers: Record<string, string>, body: unknown) => new Promise<number>((resolve, reject) => {
      const r = request(`${origin}/ui/chat-opened`, { method: "POST", headers }, (res) => { res.resume(); res.on("end", () => resolve(res.statusCode!)); }); r.on("error", reject); r.end(JSON.stringify(body));
    });
    return { as, post, lines, origin };
  }
  it("an admin's page: one line, on this computer", async () => {
    const f = await fixture(); expect(await f.post(f.as("admin"), { ...GOOD, chat: "atlas" })).toBe(204);
    expect(f.lines).toEqual(["Chat opened how=load first=1290 page=410 reload=0 device=phone app=1 link=local copy=0"]);
  });
  it("a bad report, a guest, a read-only session, no session and no CSRF value: refused, nothing written", async () => {
    const f = await fixture(), admin = f.as("admin");
    expect(await f.post(admin, { ...GOOD, first: "x" })).toBe(400);
    for (const h of [f.as("guest"), f.as("read"), { origin: f.origin, "content-type": "application/json" }, { ...admin, "x-agend-csrf": "" }]) expect(await f.post(h, GOOD)).toBeGreaterThanOrEqual(401);
    expect(f.lines).toEqual([]);
  });
  it("is served over the public link for an admin, and is not a guest's route", () => {
    expect(isPublicWebRoute("POST", "/ui/chat-opened")).toBe(true); expect(isPublicWebRoute("GET", "/ui/chat-opened")).toBe(false);
    expect(GUEST_ROUTES.some((r) => (r.methods as readonly string[]).includes("POST") && r.pattern.test("/ui/chat-opened"))).toBe(false);
  });
});

describe("the server's own time on a page's answer (S-958)", () => {
  const servers: Server[] = [];
  afterEach(async () => { for (const s of servers.splice(0)) await new Promise<void>((r) => s.close(() => r())); });
  it("counts from when the request came in, first call only, and says nothing for one it never saw", () => {
    let now = 100; const req = {} as Parameters<typeof requestArrived>[0], clock = () => now;
    expect(ownTimeHeader(req, clock)).toEqual({}); requestArrived(req, clock); now = 112.6; requestArrived(req, clock); now = 115.4;
    expect(ownTimeHeader(req, clock)).toEqual({ "Server-Timing": "agend;dur=15" });
  });
  it("a chat's page of a full sign-in has it; other pages, a guest and a refused request don't", async () => {
    const token = "scratch-token", sessions = new WebSessionStore({});
    const ctx = { webToken: token, webSessions: sessions, fleetConfig: { instances: {} }, logger: { info() {}, warn() {}, error() {}, debug() {} } } as unknown as WebApiContext;
    const server = createServer((req, res) => { requestArrived(req); if (!handleWebRequest(req, res, new URL(req.url!, "http://localhost"), ctx)) { res.writeHead(404); res.end(); } });
    servers.push(server); await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const get = (path: string, tier?: "admin" | "guest") => new Promise<{ status: number; timing: unknown }>((resolve, reject) => {
      const made = tier ? sessions.create({ tier, surface: "local", label: "Phone", tokenEpoch: tokenEpoch(token), ...(tier === "guest" ? { owner: { adapterId: "discord", userId: "100000000000000001" } } : {}) } as Parameters<WebSessionStore["create"]>[0]) : null;
      const r = request(`${origin}${path}`, { headers: made ? { cookie: `agend_session=${made.sessionId}` } : {} }, (res) => { res.resume(); res.on("end", () => resolve({ status: res.statusCode!, timing: res.headers["server-timing"] })); }); r.on("error", reject); r.end();
    });
    const chat = await get("/ui/chat/atlas", "admin"); expect(chat.status).toBe(200); expect(chat.timing).toMatch(/^agend;dur=\d{1,5}$/);
    expect(await get("/ui/needs", "admin")).toEqual({ status: 200, timing: undefined });
    expect((await get("/ui/chat/atlas", "guest")).timing).toBeUndefined(); expect((await get("/ui/chat/atlas")).timing).toBeUndefined();
  });
});

describe("the page", () => {
  let p: AppPage, m: any, nav: any, app: any, chat: any, now = 0, frames: Array<() => void> = [], sent: Array<{ url: string; body: any }> = [], keptCopy: any = null, change: () => void = () => {}, watching = 0, reads: Array<(messages: unknown[] | null) => void> = [];
  const g = globalThis as any, saved: Record<string, unknown> = {};
  const set = (k: string, v: unknown) => { saved[k] = g[k]; g[k] = v; };
  beforeAll(async () => { p = page({ url: "http://127.0.0.1:19280/ui/chat/atlas" }); nav = await import("/assets/app-nav.js" as string); app = await import("/assets/app-store.js" as string);
    m = await import("/ui/js/chat-open-time.js" as string); chat = await import("/ui/js/panel-chat.js" as string);
    const deps = { fetch: (url: string) => new Promise((ok) => { if (String(url).includes("/ui/history?")) reads.push((messages) => ok({ ok: !!messages, status: messages ? 200 : 503, json: async () => ({ messages }) })); else ok({ ok: true, status: 200, json: async () => ({}) }); }) };
    chat.boot({ stream: { on: () => () => {} }, boot: null, deps: { ...deps, chatCopy: { read: async () => keptCopy } } }); });
  /** The app's own two steps: the address says what is shown, and app.js says what the page was opened on. */
  const choose = (name: string | null) => nav.navStore.set((x: any) => ({ route: { panel: "chat", ...(name ? { instance: name } : {}) }, seq: x.seq + 1 }));
  const openedOn = (name: string | null) => { choose(name); app.appStore.set({ bootChat: name }); m.resetChatOpenTime(); };
  afterAll(() => p.restore());
  beforeEach(() => {
    now = 0; frames = []; sent = []; watching = 0; reads = []; openedOn("atlas");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); vi.spyOn(performance, "now").mockImplementation(() => now);
    set("requestAnimationFrame", (fn: () => void) => { frames.push(fn); return 0; });
    set("fetch", async (url: string, o: any) => { sent.push({ url, body: JSON.parse(o.body) }); return { ok: true }; });
    set("MutationObserver", class { constructor(fn: () => void) { change = fn; } observe() { watching++; } disconnect() { watching--; } });
    visible(true);
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); for (const [k, v] of Object.entries(saved)) g[k] = v; });
  let state = "visible"; const visible = (v: boolean) => { state = v ? "visible" : "hidden"; Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state }); };
  const list = () => { let has = false; return { el: { querySelector: () => (has ? {} : null) }, draw: () => { has = true; change(); } }; };
  const paint = () => { for (let i = 0; i < 2; i++) for (const f of frames.splice(0)) f(); };

  it.each([[400, 1], [1200, 0], [0, undefined]])("reports compression once for a page of %i encoded bytes", async (encodedBodySize, bit) => {
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([{ responseEnd: 410, encodedBodySize, decodedBodySize: 1200 } as PerformanceNavigationTiming]);
    const l = list(); m.timeChatOpen(l.el, "atlas"); now = 1300; l.draw(); paint();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sent).toHaveLength(1);
    const line = chatOpenedLine(parseChatOpened(sent[0]!.body)!, "fixed");
    if (bit === undefined) expect(line).not.toContain("compressed=");
    else expect(line).toContain(` compressed=${bit} `);
  });
  it("counts the page's first chat from the page's start, and reports it once, only after the chat has settled", async () => {
    const l = list(); now = 900; m.timeChatOpen(l.el, "atlas"); now = 1300; l.draw(); expect(watching).toBe(0); now = 1316; paint();
    await vi.advanceTimersByTimeAsync(3_900); expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(200); expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ url: "/ui/chat-opened", body: { how: "load", first: 1316, phone: false, app: false, copy: false } });
    expect(parseChatOpened(sent[0]!.body)).not.toBeNull();
  });
  it("says when the app's code was ready, for the page's first chat only, and why there was no copy as it is known when it reports", async () => {
    now = 820; m.resetChatOpenTime(); const looked: { at: number; why: string | null } = { at: 830, why: null };
    const l = list(); m.timeChatOpen(l.el, "atlas", () => false, () => looked); now = 1300; l.draw(); paint(); looked.why = "late";
    now = 2_000; choose("bo"); const k = list(); m.timeChatOpen(k.el, "bo", () => true, () => ({ at: 2_000, why: "none" })); k.draw(); paint();
    choose("cy"); const o = list(); m.timeChatOpen(o.el, "cy"); o.draw(); paint();
    now = 3_000; choose("di"); const q = list(); m.timeChatOpen(q.el, "di", () => false, () => ({ at: 2_999, why: "none" })); q.draw(); paint();   // looked up before this opening: not its reason
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sent.map((s) => [s.body.how, s.body.code, s.body.copy, s.body.miss])).toEqual([["load", 820, false, "late"], ["switch", undefined, true, undefined], ["switch", undefined, false, undefined], ["switch", undefined, false, undefined]]);
    for (const s of sent) expect(parseChatOpened(s.body)).not.toBeNull();
  });
  it("counts another chat from when it was chosen; one that is there already counts too", async () => {
    m.timeChatOpen(list().el, "atlas").stop(); const l = list(); l.draw(); now = 5_000; choose("bo"); now = 5_010; m.timeChatOpen(l.el, "bo"); now = 5_040; paint();
    await vi.advanceTimersByTimeAsync(5_000); expect(sent.map((s) => s.body)).toEqual([expect.objectContaining({ how: "switch", first: 40 })]); expect(sent[0]!.body).not.toHaveProperty("page");
  });
  it("left before a message came, in the background, or never drawn: nothing", async () => {
    const left = list(); m.timeChatOpen(left.el, "atlas").stop(); left.draw(); paint();
    choose("bo"); const away = list(); m.timeChatOpen(away.el, "bo"); visible(false); document.dispatchEvent(new (g.Event)("visibilitychange")); visible(true); away.draw(); paint();
    visible(false); choose("cy"); const dark = list(); m.timeChatOpen(dark.el, "cy"); dark.draw(); paint();
    await vi.advanceTimersByTimeAsync(10_000); expect(sent).toEqual([]);
  });
  it("reports a bounded number a page, and nothing it does can break the chat", async () => {
    for (let i = 0; i < 30; i++) { choose(`a${i}`); const l = list(); m.timeChatOpen(l.el, `a${i}`); l.draw(); paint(); }
    await vi.advanceTimersByTimeAsync(10_000); expect(sent).toHaveLength(20);
    g.fetch = () => { throw new Error("no network"); }; openedOn("atlas"); const l = list(); m.timeChatOpen(l.el, "atlas"); l.draw(); paint();
    await expect(vi.advanceTimersByTimeAsync(10_000)).resolves.not.toThrow(); expect(() => m.timeChatOpen(null, "atlas").stop()).not.toThrow();
  });
  it("a page that was opened on no chat has no 'load': the one picked 15 s later counts from the pick", async () => {
    openedOn(null); now = 15_000; choose("bo"); now = 15_030; const l = list(); m.timeChatOpen(l.el, "bo"); now = 15_300; l.draw(); now = 15_316; paint();
    await vi.advanceTimersByTimeAsync(5_000); expect(sent.map((x) => x.body)).toEqual([expect.objectContaining({ how: "switch", first: 316 })]);
  });
  it("a chat nobody just chose is not timed: drawn anew where it was, beside another, or still there from before", async () => {
    const first = list(); m.timeChatOpen(first.el, "atlas").stop(); for (const name of ["atlas", "beside"]) { const l = list(); m.timeChatOpen(l.el, name); l.draw(); }
    choose("bo"); m.timeChatOpen(null, "bo"); const again = list(); m.timeChatOpen(again.el, "bo"); again.draw(); paint(); await vi.advanceTimersByTimeAsync(5_000); expect([sent, watching]).toEqual([[], 0]);
  });
  it("stops watching at the deadline, counted from the choice, and when the history has settled without a message", async () => {
    const l = list(); now = 20_000; m.timeChatOpen(l.el, "atlas"); expect(watching).toBe(1); await vi.advanceTimersByTimeAsync(39_900); expect(watching).toBe(1); await vi.advanceTimersByTimeAsync(200); expect(watching).toBe(0);
    choose("bo"); const e = list(), t = m.timeChatOpen(e.el, "bo"); t.settled(); expect(watching).toBe(0); e.draw(); paint();
    choose("cy"); const d = list(), u = m.timeChatOpen(d.el, "cy"); d.draw(); u.settled(); paint(); await vi.advanceTimersByTimeAsync(5_000); expect(sent).toHaveLength(1); expect(vi.getTimerCount()).toBe(0);
  });

  describe("in the chat itself", () => {
    const row = (instance: string, id: number) => ({ instance, boot: "b0", id, role: "user", sender: "Han", text: `m${id}`, ts: "2026-12-24T08:00:00.000Z" });
    const show = async (name: string | null) => { choose(name); const drawn = p.mount(h(chat.ChatPanel, { route: { panel: "chat", ...(name ? { instance: name } : {}) }, navKey: `chat:${name}|1|en` })); await turns(); await drawn; };
    const turns = async () => { for (let i = 0; i < 20; i++) { await vi.advanceTimersByTimeAsync(1); for (const f of frames.splice(0)) f(); } };
    beforeEach(() => { app.applyStatus({ uptime: 1, connections: 0, instances: ["dot", "eve", "fay", "gus"].map((name) => ({ name, status: "running", state: "idle", execution_state: "idle" })) }); });
    afterEach(async () => { keptCopy = null; const gone = p.unmount(); await turns(); await gone; });   // the harness waits on the timers this test turns
    const answer = async (messages: unknown[] | null) => { for (const f of reads.splice(0)) f(messages); await turns(); };
    const seen = async () => { change(); await turns(); await vi.advanceTimersByTimeAsync(5_000); return sent.filter((x) => x.url === "/ui/chat-opened").map((x) => x.body); };
    it("the picker, then a chat 15 s later: 'switch', from the pick", async () => {
      openedOn(null); await show(null); now = 15_000; await show("dot"); now = 15_200; await answer([row("dot", 1)]); expect(await seen()).toEqual([expect.objectContaining({ how: "switch", first: 200 })]);
    });
    it("from the device's copy: 'copy', timed to the copy, once, although the full chat takes the list over before it is painted", async () => {
      app.appStore.set({ ready: false, instances: [] }); openedOn("ida"); keptCopy = { saved: Date.now(), below: null, messages: [{ boot: "b0", id: 1, role: "agent", sender: "ida", text: "kept", ts: "2026-12-24T08:00:00.000Z" }] }; now = 600;
      const drawn = p.mount(h(chat.ChatPanel, { route: { panel: "chat", instance: "ida" }, navKey: "chat:ida|1|en" })); for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(1); await drawn; expect(p.root.querySelector(".p-chat .msg[data-key]")).not.toBeNull(); change();
      app.applyStatus({ uptime: 1, connections: 0, instances: [{ name: "ida", status: "running", state: "idle", execution_state: "idle" }] }); for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(1); now = 640; await turns(); now = 4_400; keptCopy = null; await answer([row("ida", 1), row("ida", 2)]);
      expect(await seen()).toEqual([expect.objectContaining({ how: "load", first: 640, copy: true })]);
    });
    const waitingCopy = () => { let give: (v: any) => void = () => {}; const p = new Promise((ok) => { give = ok; }); return { p, give }; };
    it("no copy of this chat: miss=none, also when the server answers while the copy is still being looked up", async () => {
      app.applyStatus({ uptime: 1, connections: 0, instances: ["hal", "kit"].map((name) => ({ name, status: "running", state: "idle", execution_state: "idle" })) });
      keptCopy = null; await show("hal"); await answer([row("hal", 1)]); expect(await seen()).toEqual([expect.objectContaining({ copy: false, miss: "none" })]); sent.length = 0;
      const slow = waitingCopy(); keptCopy = slow.p; await show("kit"); await answer([row("kit", 1)]); slow.give(null); expect(await seen()).toEqual([expect.objectContaining({ copy: false, miss: "none" })]);
    });
    it("a copy that came after the server's answer: miss=late, and it is not shown", async () => {
      app.applyStatus({ uptime: 1, connections: 0, instances: [{ name: "lou", status: "running", state: "idle", execution_state: "idle" }] });
      const slow = waitingCopy(); keptCopy = slow.p; await show("lou"); await answer([row("lou", 2)]);
      slow.give({ saved: Date.now(), below: null, messages: [{ boot: "b0", id: 1, role: "agent", sender: "lou", text: "kept", ts: "2026-12-24T08:00:00.000Z" }] });
      expect(await seen()).toEqual([expect.objectContaining({ copy: false, miss: "late" })]); expect(p.root.querySelector(".p-chat .thread")?.textContent ?? "").not.toContain("kept");
    });
    it("the reason is one opening's: back in a chat that is drawn anew without a lookup, there is none, and the first opening keeps its own", async () => {
      app.applyStatus({ uptime: 1, connections: 0, instances: ["mia", "dot"].map((name) => ({ name, status: "running", state: "idle", execution_state: "idle" })) });
      const slow = waitingCopy(); keptCopy = slow.p; now = 1_000; await show("mia"); now = 1_100; await answer([row("mia", 1)]); change(); await turns();
      now = 1_300; await show(null); now = 1_500; await show("mia"); expect(reads).toEqual([]);           // under THREAD_PASS_MS: a new list, the same messages
      slow.give(null); expect((await seen()).map((b) => [b.how, b.copy, b.miss])).toEqual([["switch", false, "none"], ["switch", false, undefined]]);
    });
    it("a chat that held a live message before it was opened: no lookup, no reason", async () => {
      app.applyStatus({ uptime: 1, connections: 0, instances: [{ name: "nia", status: "running", state: "idle", execution_state: "idle" }] });
      chat.store.ingest(row("nia", 5)); now = 1_000; await show("nia"); await answer([row("nia", 5)]);
      const [body, ...more] = await seen(); expect(more).toEqual([]); expect(body).toMatchObject({ how: "switch", copy: false }); expect(body).not.toHaveProperty("miss");
    });
    it("an empty chat, and the first message sent 20 s later: nothing", async () => {
      await show("eve"); expect(watching).toBe(1); await answer([]); expect(watching).toBe(0); now = 20_000; chat.store.ingest(row("eve", 1)); await turns(); expect(p.root.querySelector(".p-chat .msg[data-key]")).not.toBeNull(); expect(await seen()).toEqual([]);
    });
    it("a chat that couldn't be read, and read again 20 s later: nothing", async () => {
      await show("fay"); expect(watching).toBe(1); await answer(null); expect(watching).toBe(0); now = 20_000; void chat.store.openHistory("fay"); await turns(); await answer([row("fay", 1)]); expect(p.root.querySelector(".p-chat .msg[data-key]")).not.toBeNull(); expect(await seen()).toEqual([]);
    });
    it("a chat the page was opened on: 'load', from the page's start", async () => {
      openedOn("gus"); now = 700; await show("gus"); now = 1_100; await answer([row("gus", 1)]); expect(await seen()).toEqual([expect.objectContaining({ how: "load", first: 1_100, copy: false })]);
    });
  });
});
