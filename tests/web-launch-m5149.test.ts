/**
 * M-5149: a dashboard that opens faster, and a live stream that sends what changed.
 * - The status over the stream: whole once, then only what moved; put together again it is the status the fleet built, for
 *   any sequence of changes, and nothing told before changes under its reader. Who does not ask (an older page, a guest)
 *   gets whole frames, as before.
 * - The page's first read: the chat, the status and where both end in one answer, asked for before the page's code. The
 *   stream opens from there, so a message said between the two is not lost; without that read, everything goes as before.
 * - `/` answers a signed-in member with the app itself; anyone else is still sent to /ui.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request, ServerResponse, type IncomingMessage, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import vm from "node:vm";
import { FleetManager } from "../src/fleet-manager.js";
import { broadcastSseEvent, handleWebRequest, withEarlyReads, type WebApiContext } from "../src/web-api.js";
import { WebChatHistory } from "../src/web-chat-history.js";
import { bindGuestRequest } from "../src/web-guest-access.js";
import { tokenEpoch } from "../src/web-session.js";
import { STATUS_KEPT, statusFrameFor, statusRevision, streamTakesChanges } from "../src/web-status-changes.js";

const TOKEN = "m".repeat(48);
const { createStatusChanges } = await import("/assets/status-changes.js") as any;
const parse = (frame: string) => ({ event: /^event: (.*)$/m.exec(frame)![1]!, data: JSON.parse(/^data: (.*)$/m.exec(frame)![1]!) });
const plain = (v: unknown) => { const o = JSON.parse(JSON.stringify(v)); delete o.status_rev; return o; };
/** A stream and the page at its other end: what each frame makes of the status. */
function pair(rev: string | null = null, page = createStatusChanges()) {
  const res = {} as ServerResponse;
  streamTakesChanges(res, rev);
  return { page, told: (status: unknown) => {
    const frame = statusFrameFor(res, status)!, { event, data } = parse(frame);
    return { event, data, bytes: frame.length, status: event === "status" ? page.whole(data, data.status_rev) : page.apply(data) };
  } };
}
const agent = (name: string, more: object = {}) => ({ name, display_name: name.toUpperCase(), status: "running", state: "idle", cost: 1, tags: ["x"], description: "d".repeat(400), ...more });

describe("the status as changes", () => {
  it("whole once, then only the fields that moved, and the page has the fleet's status after each", () => {
    const s = pair(), one = { instances: [agent("a"), agent("b", { compact: { at: 1 } })], uptime: 1, startup: { phase: "starting" } };
    expect(s.told(one).event).toBe("status");
    const two = { instances: [agent("a", { state: "working", cost: 2 }), agent("b")], uptime: 2 };
    const r = s.told(two);
    expect(r.event).toBe("status_changes");
    expect(r.data).toMatchObject({ set: { uptime: 2 }, gone: ["startup"], rows: [["a", { state: "working", cost: 2 }], ["b", {}, ["compact"]]] });
    expect(r.data).not.toHaveProperty("names");
    expect(plain(r.status)).toEqual(two);
    expect(s.told(two).data).toEqual({ base: r.data.rev, rev: r.data.rev });      // nothing moved: still a frame (the page's sign of life)
  });
  it("any run of agents added, removed, reordered and changed: the page's status equals the fleet's, earlier ones unchanged", () => {
    let seed = 7; const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const s = pair(), names = ["a", "b", "c", "d", "constructor", "中文"], told: Array<[unknown, string]> = [];
    for (let i = 0; i < 300; i++) {
      const list = names.filter(() => rnd(5) > 0).sort(() => rnd(3) - 1);
      const status: any = { instances: list.map(n => ({ name: n, state: ["idle", "working", null][rnd(3)], cost: rnd(3), ...(rnd(2) ? { compact: { at: rnd(3) } } : {}), gone: undefined })), uptime: i };
      if (rnd(2)) status.startup = { phase: rnd(2) ? "starting" : "ready" };
      const got = s.told(status).status;
      expect(plain(got)).toEqual(JSON.parse(JSON.stringify(status)));
      told.push([got, JSON.stringify(got)]);
    }
    for (const [got, was] of told) expect(JSON.stringify(got)).toBe(was);
  });
  it("a row nothing touched keeps its object, and a status the fleet changes afterwards does not change what was told", () => {
    const s = pair(), live = { instances: [agent("a"), agent("b")], uptime: 1 };
    const first = s.told(live).status;
    live.instances[0]!.state = "working";
    const next = s.told({ instances: [agent("a", { state: "working" }), agent("b")], uptime: 1 });
    expect(next.data.rows).toEqual([["a", { state: "working" }]]);
    expect(next.status.instances[1]).toBe(first.instances[1]);
    expect(first.instances[0].state).toBe("idle");
  });
  it("a new stream that names a recent status gets the changes since; an unknown or old one, the whole", () => {
    const one = { instances: [agent("a")], uptime: 1 }, rev = statusRevision(one)!;
    const page = createStatusChanges(); page.whole(one, rev);
    const back = pair(page.rev(), page).told({ instances: [agent("a", { cost: 9 })], uptime: 1 });
    expect(back.event).toBe("status_changes");
    expect(plain(back.status).instances[0].cost).toBe(9);
    for (let i = 0; i <= STATUS_KEPT; i++) statusRevision({ instances: [], uptime: i });
    expect(pair(rev).told({ instances: [] }).event).toBe("status");
    expect(pair("nobody-1").told({ instances: [] }).event).toBe("status");
  });
  it("changes from a status the page does not have are refused, not put onto the wrong one", () => {
    const page = createStatusChanges(); page.whole({ instances: [] }, "p-1");
    expect(page.apply({ base: "p-2", rev: "p-3" })).toBeNull();
    expect(page.rev()).toBe("");
  });
  it("two rows of one name cannot be told apart: that status goes whole, and so does the next", () => {
    const res = {} as ServerResponse; streamTakesChanges(res, null);
    expect(statusFrameFor(res, { instances: [agent("a"), agent("a")] })).toBeNull();
    expect(parse(statusFrameFor(res, { instances: [agent("a")] })!).event).toBe("status");
  });
});

describe("GET /ui/events and /ui/history", () => {
  let status: any, ctx: any, history: WebChatHistory;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    status = { instances: Array.from({ length: 40 }, (_, i) => agent(`a${i}`)), uptime: 0 };
    history = new WebChatHistory({ boot: "bb" });
    ctx = { webToken: TOKEN, webSessions: null, dataDir: "/tmp", fleetConfig: { instances: {} }, logger: { info() {}, debug() {}, warn() {}, error() {} },
      sseClients: new Set(), sseHeartbeatMs: 10_000, getUiStatus: () => ({ ...status }), emitSseEvent() {}, webChatHistory: history };
  });
  afterEach(() => { vi.useRealTimers(); });
  const guest = { owner: { adapterId: "discord", userId: "1" }, scope: () => new Set(["a0"]), current: () => true };
  function ask(url: string, opts: { guest?: boolean } = {}) {
    const req = Object.assign(Readable.from([]), { method: "GET", url, headers: { "x-agend-token": TOKEN } }) as unknown as IncomingMessage;
    if (opts.guest) bindGuestRequest(req, guest as never);
    const res = new ServerResponse(req); let text = "";
    Object.assign(res, { writeHead() { return res; }, write(s: string) { text += s; return true; }, end(s?: string) { text += s ?? ""; return res; } });
    expect(handleWebRequest(req, res, new URL(url, "http://localhost"), ctx as WebApiContext)).toBe(true);
    return { json: () => JSON.parse(text), take: () => { const t = text; text = ""; return t.split("\n\n").filter(Boolean).map(parse); }, close: () => res.emit("close") };
  }
  const said = (text: string, instance = "a0") => history.record({ instance, sender: "agent", role: "agent", text, ts: new Date().toISOString() });

  it("ticks and pushed statuses are changes for a page that asks, whole for one that does not and for a guest", () => {
    const mine = ask("/ui/events?status=changes"), old = ask("/ui/events"), theirs = ask("/ui/events?status=changes", { guest: true });
    const page = createStatusChanges();
    const first = mine.take()[0]!; page.whole(first.data, first.data.status_rev);
    old.take();
    expect(theirs.take()[0]).toMatchObject({ event: "status", data: { instances: [{ name: "a0" }] } });     // its first frame too: its own agent, nothing of the fleet
    status = { ...status, uptime: 10, instances: [agent("a0", { state: "working" }), ...status.instances.slice(1)] };
    vi.advanceTimersByTime(10_000);
    const tick = mine.take()[0]!, whole = old.take()[0]!;
    expect(tick.event).toBe("status_changes");
    expect(JSON.stringify(tick.data).length).toBeLessThan(JSON.stringify(whole.data).length / 20);
    expect(plain(page.apply(tick.data))).toEqual(whole.data);
    const scoped = theirs.take()[0]!;
    expect(scoped).toMatchObject({ event: "status", data: { instances: [{ name: "a0", state: "working" }] } });
    expect(Object.keys(scoped.data)).toEqual(["instances"]);
    status = { ...status, uptime: 11 };
    broadcastSseEvent(ctx.sseClients, "status", status);
    expect(plain(page.apply(mine.take()[0]!.data))).toEqual(status);
    expect(old.take()[0]!.event).toBe("status");
    expect(theirs.take()[0]!.data.instances).toHaveLength(1);
    for (const s of [mine, old, theirs]) s.close();
  });
  it("the first read carries the status and where it ends; the stream opened from there brings what came between, once", () => {
    said("before");
    const read = ask("/ui/history?instance=a0&limit=200&status=1").json();
    expect(read.messages.map((m: any) => m.text)).toEqual(["before"]);
    expect(read).toMatchObject({ cursor: history.pollCursor(), tickCursor: history.tickCursor(), statusRev: expect.any(String) });
    expect(read.status).toEqual(JSON.parse(JSON.stringify(status)));
    said("between", "a1");
    status = { ...status, uptime: 5 };
    const s = ask(`/ui/events?status=changes&rev=${read.statusRev}&after=${read.cursor}&ticks=${read.tickCursor}`), frames = s.take();
    expect(frames[0]).toMatchObject({ event: "status_changes", data: { base: read.statusRev, set: { uptime: 5 } } });
    expect(frames.filter(f => f.event === "message").map(f => f.data.text)).toEqual(["between"]);
    s.close();
    const plainOpen = ask("/ui/events"); expect(plainOpen.take().filter(f => f.event === "message")).toEqual([]); plainOpen.close();
  });
  it("a guest's read never carries the fleet's status or its cursors, and its stream replays nothing for them", () => {
    said("before"); said("other agent's", "a1");
    history.record({ instance: "a0", sender: "agent", role: "agent", text: "in its channel", ts: new Date().toISOString(), channel: true });
    const read = ask("/ui/history?instance=a0&limit=200&status=1", { guest: true }).json();
    for (const key of ["status", "statusRev", "cursor", "tickCursor"]) expect(read).not.toHaveProperty(key);
    expect(read.messages.map((m: any) => m.text)).toEqual(["in its channel"]);        // one it may see: only the refused cursor keeps it off the stream
    const s = ask("/ui/events?status=changes&after=bb-0&ticks=bb-0", { guest: true });
    expect(s.take().map(f => f.event)).not.toContain("message"); s.close();
  });
  it("without status=1 the history answer is the one it was", () => {
    expect(Object.keys(ask("/ui/history?instance=a0").json()).sort()).toEqual(["boot", "lastId", "messages", "recentUserMessages", "resendOwner"]);
  });
});

describe("the page's stream", () => {
  let S: any;
  beforeEach(async () => { vi.useFakeTimers(); S = await import("/assets/app-stream.js"); });
  afterEach(() => { vi.useRealTimers(); });
  const flush = () => vi.advanceTimersByTimeAsync(0);
  function world(transport?: string) {
    const sources: any[] = [], fetched: string[] = [], got: any[] = []; let answer: any = { status: { instances: [], uptime: 99 }, messages: [], cursor: "bb-9" };
    class ES { l: Record<string, Function> = {}; onerror: any = null; closed = false; constructor(readonly url: string) { sources.push(this); }
      addEventListener(n: string, f: Function) { this.l[n] = f; } close() { this.closed = true; }
      frame(n: string, data: unknown, lastEventId?: string) { this.l[n]?.({ data: JSON.stringify(data), lastEventId }); } }
    const env = { EventSource: ES, document: { hidden: false, addEventListener() {}, removeEventListener() {} }, console, performance: { now: () => Date.now() }, random: () => 1,
      setTimeout, clearTimeout, setInterval, clearInterval, fetch: async (url: string) => { fetched.push(url); return { ok: true, status: 200, json: async () => answer }; } };
    const s = S.createStream({ mode: "full", transport, env });
    s.on("status", (d: any) => got.push(d));
    return { s, sources, fetched, got, answer: (a: any) => { answer = a; } };
  }
  const read = { status: { instances: [{ name: "a", state: "idle" }], uptime: 1 }, statusRev: "p-1", cursor: "bb-4", tickCursor: "bb-2", messages: [] };

  it("draws the first read's status at once and opens one stream from where that read ended", async () => {
    const w = world(); let answered!: (d: unknown) => void;
    w.s.start(new Promise(r => { answered = r; }));
    await flush(); expect(w.sources).toHaveLength(0);
    answered(read); await flush();
    expect(w.got).toEqual([read.status]);
    expect(w.sources.map(x => x.url)).toEqual(["/ui/events?status=changes&rev=p-1&after=bb-4&ticks=bb-2"]);
    w.sources[0].frame("status_changes", { base: "p-1", rev: "p-2", rows: [["a", { state: "working" }]] }); await flush();
    expect(w.got.at(-1)).toEqual({ instances: [{ name: "a", state: "working" }], uptime: 1 });
    expect(w.s.connection()).toBe("live");
  });
  it("no first read (an older shell), or one that failed: the stream opens as it always did", async () => {
    const a = world(); a.s.start(); expect(a.sources.map(x => x.url)).toEqual(["/ui/events?status=changes"]);
    const b = world(); b.s.start(Promise.resolve(null)); await flush(); expect(b.sources.map(x => x.url)).toEqual(["/ui/events?status=changes"]);
  });
  it("a page left while the first read was out opens nothing until it is back, and then one stream", async () => {
    const w = world(); let answered!: (d: unknown) => void;
    w.s.start(new Promise(r => { answered = r; })); w.s.suspend(); answered(read); await flush();
    expect(w.sources).toHaveLength(0);
    w.s.resume(); await flush(); expect(w.sources.filter(x => !x.closed)).toHaveLength(1);
  });
  it("a chat loaded by a Retry caught up meanwhile: the stream opens from the later end, not the first read's", async () => {
    const w = world(); let answered!: (d: unknown) => void;
    w.s.start(new Promise(r => { answered = r; })); void w.s.catchUp(); await flush(); answered(read); await flush();
    expect(w.sources.map(x => x.url)).toEqual(["/ui/events?status=changes&after=bb-9"]);
    expect(w.got.at(-1).uptime).toBe(99);
  });
  it("changes that do not fit: nothing wrong is drawn, and a new stream asks for the whole status", async () => {
    const w = world(); w.s.start(Promise.resolve(read)); await flush(); w.got.length = 0;
    w.sources[0].frame("status_changes", { base: "p-7", rev: "p-8", set: { uptime: 3 } });
    expect(w.got).toEqual([]); expect(w.sources[0].closed).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(w.sources[1].url).toBe("/ui/events?status=changes");
  });
  it("changes that arrive in one burst after a sleep each build on the one before", async () => {
    const w = world(); w.s.start(Promise.resolve(read)); await flush();
    for (let i = 1; i <= 50; i++) w.sources[0].frame("status_changes", { base: `p-${i}`, rev: `p-${i + 1}`, set: { uptime: i + 1 } });
    await flush();
    expect(w.got.at(-1).uptime).toBe(51); expect(w.got.length).toBeLessThan(5);
  });
  it("a page that polls: its polls start at once, and the first read's status only stands until one answers", async () => {
    const w = world("poll"); w.s.start(Promise.resolve(read)); expect(w.fetched).toEqual(["/ui/poll?after="]);
    await flush(); expect(w.sources).toHaveLength(0); expect(w.got.at(-1).uptime).toBe(99);
    const late = world("poll"); let answered!: (d: unknown) => void;
    late.s.start(new Promise(r => { answered = r; })); await flush(); answered(read); await flush();
    expect(late.got.map(d => d.uptime)).toEqual([99]);
  });
});

describe("the chat's first visit", () => {
  const deps = (fetch: unknown, firstRead: unknown) => ({ fetch, firstRead, t: (k: string) => k, toast() {}, announce() {}, now: () => 1, setTimeout, confirm: async () => true });
  const message = (text: string) => ({ boot: "bb", id: 1, instance: "a", sender: "agent", role: "agent", text, ts: new Date().toISOString() });
  it("uses the read already on its way, once; another chat, or a failed one, asks", async () => {
    const { createChatStore } = await import("/ui/js/chat-store.js") as any;
    const asked: string[] = [], fetch = async (url: string) => { asked.push(url); return { ok: true, status: 200, json: async () => ({ messages: [message("asked")] }) }; };
    const st = createChatStore(deps(fetch, { instance: "a", done: Promise.resolve({ messages: [message("early")] }) }));
    await Promise.resolve(); await Promise.resolve();
    expect(st.state.msgs.a.map((m: any) => m.text)).toEqual(["early"]);            // before the chat is drawn: drawn once, with them
    await st.openHistory("b"); expect(asked).toHaveLength(1);
    await st.openHistory("a"); expect(asked).toHaveLength(1);
    let answered!: (r: unknown) => void;
    const slow = createChatStore(deps(fetch, { instance: "a", done: new Promise(r => { answered = r; }) }));
    const visit = slow.openHistory("a"); answered({ messages: [message("early")] }); await visit;
    expect(asked).toHaveLength(1); expect(slow.state.msgs.a.map((m: any) => m.text)).toEqual(["early"]);
    expect(st.state.msgs.a.map((m: any) => m.text)).toEqual(["early"]);
    const failed = createChatStore(deps(fetch, { instance: "a", done: Promise.resolve(null) }));
    await failed.openHistory("a"); expect(asked).toHaveLength(2);
    expect(failed.state.msgs.a.map((m: any) => m.text)).toEqual(["asked"]);
  });
  // The 2.4.x sync of M-5223 (#5773): a chat this read filled counts as loaded; one that no read filled says so.
  it("a chat it loaded keeps its messages when a later read fails; one that nothing loaded says the read failed", async () => {
    const { createChatStore } = await import("/ui/js/chat-store.js") as any;
    const down = async () => { throw new TypeError("down"); };
    const st = createChatStore(deps(down, { instance: "a", done: Promise.resolve({ messages: [message("early")] }) }));
    await Promise.resolve(); await Promise.resolve();
    st.onGap(); await st.openHistory("a");
    expect([st.historyState("a"), st.state.msgs.a.map((m: any) => m.text)]).toEqual(["", ["early"]]);
    const none = createChatStore(deps(down, { instance: "a", done: Promise.resolve(null) }));
    await none.openHistory("a");
    expect(none.historyState("a")).toBe("failed");
  });
});

describe("early-reads.js", () => {
  const code = readFileSync("src/ui/shared/early-reads.js", "utf8");
  function run(pathname: string, last: string | null, answer: any = { ok: true, json: async () => ({ messages: [], status: {}, cursor: "bb-1" }) }) {
    const asked: string[] = [], window: any = {};
    vm.runInNewContext(code, { window, location: { pathname }, localStorage: { getItem: () => last }, AbortController, setTimeout, clearTimeout,
      fetch: async (url: string) => { asked.push(url); if (answer instanceof Error) throw answer; return answer; } });
    return { asked, first: window.AgendFirstRead };
  }
  it("asks for the chat this page opens: the address's, else the last one (app.js's own rule); nothing on any other page", async () => {
    expect(run("/ui/chat/%E4%B8%AD%20b", "x").asked).toEqual(["/ui/history?instance=%E4%B8%AD%20b&limit=200&status=1"]);
    for (const p of ["/", "/ui"]) expect(run(p, "last").first.instance).toBe("last");
    for (const [p, last] of [["/ui", null], ["/settings", "x"], ["/ui/chat/%E0%A4", "x"]] as const) expect(run(p, last).asked).toEqual([]);
    await expect(run("/ui", "a").first.done).resolves.toMatchObject({ cursor: "bb-1" });
  });
  it("a refusal, a failure or an answer of another shape is no first read", async () => {
    for (const a of [{ ok: false, json: async () => ({}) }, new Error("offline"), { ok: true, json: async () => ({ messages: [] }) }]) await expect(run("/ui", "a", a).first.done).resolves.toBeNull();
  });
  it("the same number of messages as the chat's own read", () => {
    const held = /LIVE_HELD = (\d+)/.exec(readFileSync("src/ui/chat-store.js", "utf8"))![1];
    expect(code).toContain(`&limit=${held}&status=1`);
  });
  it("in the page: before every other script and preload, no comment lines, one bare <script> (sendPanelHtml's nonce)", () => {
    const page = withEarlyReads('<head>\n<title>AgEnD</title>\n<script type="importmap">{}</script></head>');
    expect(page.indexOf("AgendFirstRead")).toBeLessThan(page.indexOf("<title>"));
    expect(page.match(/<script>/g)).toHaveLength(1);
    expect(page).not.toMatch(/^\s*\/\//m);
  });
});

describe("over real HTTP", () => {
  let dir = "", fm: any, port = 0;
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "agend-launch-")); fm = new FleetManager(dir);
    const quiet = () => {}; fm.logger = { info: quiet, warn: quiet, error: quiet, debug: quiet, trace: quiet, fatal: quiet, child: () => fm.logger };
    vi.spyOn(fm, "notifyFleetError").mockImplementation(() => true);
    fm.initializeWebAuthTokens(); fm.startHealthServer(0);
    await vi.waitFor(() => expect(fm.getDashboardAccess().ready).toBe(true));
    port = ((fm.healthServer as Server).address() as { port: number }).port;
  });
  afterEach(async () => { await new Promise<void>(r => fm.healthServer.close(() => r())); fm.healthServer = null; vi.restoreAllMocks(); rmSync(dir, { recursive: true, force: true }); });
  const create = (tier: string) => fm.webSessions.create({ tier, surface: "local", label: "t", tokenEpoch: tokenEpoch(fm.getDashboardAccess().token), ...(tier === "guest" ? { owner: { adapterId: "discord", userId: "111111111111111111" } } : {}) });
  const session = (tier: string) => `agend_session=${create(tier).sessionId}`;
  const get = (path: string, cookie = "") => new Promise<any>((resolve, reject) => request({ host: "127.0.0.1", port, path, headers: { ...(cookie ? { cookie } : {}), accept: "text/html" } }, res => {
    let body = ""; res.on("data", c => { body += c; }); res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body })); }).on("error", reject).end());
  const nonceless = (r: any) => r.body.replace(/nonce="[^"]+"/g, "nonce");

  it("/ is the app for a signed-in member, the same page as /ui; a guest, no session and a session that ended are sent to /ui", async () => {
    const admin = session("admin"), root = await get("/", admin), ui = await get("/ui", admin);
    expect([root.status, ui.status]).toEqual([200, 200]);
    expect(nonceless(root)).toBe(nonceless(ui));
    expect(root.headers["cache-control"]).toBe(ui.headers["cache-control"]);
    const ended = create("admin"); fm.webSessions.revokeByHandle(ended.record.handle);
    for (const cookie of ["", session("guest"), "agend_session=nonsense", `agend_session=${ended.sessionId}`]) expect((await get("/", cookie)).headers.location, cookie.slice(0, 20)).toBe("/ui");
  }, 30_000);
  it("the first read is in a member's chat page only, with the page's own nonce", async () => {
    const admin = session("admin"), chat = await get("/ui/chat/a", admin);
    const nonce = /script-src[^;]*'nonce-([^']+)'/.exec(String(chat.headers["content-security-policy"]))![1];
    expect(chat.body).toMatch(new RegExp(`<script nonce="${nonce!.replace(/[+/]/g, "\\$&")}">\\(function`));
    for (const p of ["/settings", "/ui/fleet"]) expect((await get(p, admin)).body, p).not.toContain("AgendFirstRead");
    expect((await get("/ui", session("guest"))).body).not.toContain("AgendFirstRead");
  }, 30_000);
});
