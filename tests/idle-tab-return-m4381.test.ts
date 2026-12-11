/**
 * M-4381 (the user, 12-11: the dashboard is slow when a long-idle tab comes back). Measured on a fleet of 50 agents, 25
 * busy, with tabs frozen as Chrome's and Edge's sleeping tabs are, the network gone while asleep: coming back took about
 * a quarter of a second, a reload five times that. What it spent:
 *  - every stream (re)connect sent every retained message's delivery state in one frame (half a megabyte on 25 busy
 *    agents, more with each one): now the most recently moved, within a poll's catch-up budget (CATCH_UP_MAX);
 *  - a reconnect's replay (Last-Event-ID) had no budget at all: now the newest within it, then `gap` — the page reads
 *    its chats' newest history again, as after a truncated poll (M-2260), never a silent hole;
 *  - a catch-up's messages were drawn one at a time (a redraw of the chat on screen per message): now one per chat;
 *  - the steps of the chat on screen were read once for being shown and once per batch of messages: now once.
 */
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { ServerResponse, type IncomingMessage } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { handleWebRequest, type WebApiContext } from "../src/web-api.js";
import { CATCH_UP_MAX, WebChatHistory } from "../src/web-chat-history.js";
import { guestRecentDeliveries } from "../src/web-guest-access.js";
import { page, settle, type AppPage } from "./helpers/app-harness.js";
import { installDom } from "./helpers/mini-dom.js";

const TOKEN = "m".repeat(48);
const ts = (i: number) => new Date(1_800_000_000_000 + i * 1000).toISOString();

/** A busy fleet's history: `agents` agents, `each` person messages apiece, every one delivered. */
function busyFleet(agents: number, each: number, late?: string) {
  const h = new WebChatHistory({ boot: "bb" });
  let i = 0;
  for (let n = 0; n < each; n++) for (let a = 0; a < agents; a++) {
    const instance = `a${a}`, messageId = `web-${a}-${n}`;
    h.record({ instance, sender: "Han", role: "user", text: `round ${++i}`, ts: ts(i), messageId });
    if (messageId !== late) h.setDelivery(instance, messageId, "delivered");
  }
  return h;
}

/** Open /ui/events against `history` (with a Last-Event-ID when given); the frames it wrote on connect. */
function connect(history: WebChatHistory, lastEventId?: string) {
  const req = Object.assign(Readable.from([]), { method: "GET", url: "/ui/events", headers: { "x-agend-token": TOKEN, ...(lastEventId ? { "last-event-id": lastEventId } : {}) } }) as unknown as IncomingMessage & EventEmitter;
  const res = new ServerResponse(req);
  const written: string[] = [];
  Object.assign(res, { writeHead() { return res; }, write(chunk: string) { written.push(chunk); return true; } });
  const ctx = {
    webToken: TOKEN, dataDir: "/tmp", sseClients: new Set(), fleetConfig: { instances: {} }, logger: { info() {}, debug() {}, error() {} },
    getUiStatus: () => ({ instances: [] }), emitSseEvent: () => {}, webChatHistory: history,
  } as unknown as WebApiContext;
  handleWebRequest(req, res, new URL("http://localhost/ui/events"), ctx);
  res.emit("close");
  const frames = written.join("").split("\n\n").filter(Boolean).map((f) => ({ event: /^event: (.*)$/m.exec(f)?.[1], data: /^data: (.*)$/m.exec(f)?.[1] ?? "" }));
  return { frames, of: (event: string) => frames.filter((f) => f.event === event) };
}

describe("M-4381 the server: what a stream (re)connect sends is bounded like a poll's catch-up", () => {
  it("25 busy agents, 250 messages each: the delivery frame is within the budget (it was every retained message), the newest moves in it", () => {
    const h = busyFleet(25, 250, "web-0-0");
    h.setDelivery("a0", "web-0-0", "delivered");                       // the oldest message of all moves last
    const all = JSON.stringify(h.deliveries()).length;
    expect(all).toBeGreaterThan(3 * CATCH_UP_MAX.bytes);               // before: this whole list on every connect
    const [frame] = connect(h).of("deliveries");
    const sent = JSON.parse(frame!.data) as Array<{ messageId: string }>;
    expect(frame!.data.length).toBeLessThanOrEqual(CATCH_UP_MAX.bytes + sent.length + 1);   // the entries, and the list's commas
    expect(sent.at(-1)).toMatchObject({ messageId: "web-0-0", delivery: "delivered" });
    expect(sent.map((d) => d.messageId)).toContain("web-24-249");      // the newest round's
    expect(sent.map((d) => d.messageId)).not.toContain("web-1-0");     // an early one that moved early: left out
  });
  it("#5157 review: a cut delivery frame is followed by `gap`, with no message missed (a tick-only cut), so the chats reread their history", () => {
    const h = busyFleet(25, 250);
    const c = connect(h);                                              // a reconnect that missed no message: no Last-Event-ID replay
    expect(c.of("message")).toEqual([]);
    const at = (e: string) => c.frames.findIndex((f) => f.event === e);
    expect(at("gap")).toBeGreaterThan(at("deliveries"));               // the history read after it carries every message's tick
  });
  it("#5157 review: a guest's deliveries are its own, within the same budget, measured on what it may see", () => {
    const h = new WebChatHistory({ boot: "bb" });
    let i = 0;
    for (let n = 0; n < 250; n++) for (let a = 0; a < 25; a++) {
      const instance = `a${a}`, mine = a % 2 === 0, messageId = `web-${a}-${n}`;
      h.record({ instance, sender: mine ? "Guest" : "Han", from: mine ? "tg:7" : "tg:1", role: "user", text: `round ${++i}`, ts: ts(i), messageId } as never);
      h.setDelivery(instance, messageId, "delivered");
    }
    const guest = { owner: { adapterId: "tg", userId: "7" }, scope: () => new Set(Array.from({ length: 25 }, (_, a) => `a${a}`)), current: () => true } as never;
    const w = guestRecentDeliveries(h, guest, (guest as any).scope());
    expect(w.truncated).toBe(true);
    expect(JSON.stringify(w.deliveries).length).toBeLessThanOrEqual(CATCH_UP_MAX.bytes + w.deliveries.length + 1);
    expect(w.deliveries.every((d) => Number(d.instance.slice(1)) % 2 === 0)).toBe(true);   // only its own messages
    expect(w.deliveries.at(-1)).toMatchObject({ messageId: "web-24-249" });
    const few = guestRecentDeliveries(busyFleet(2, 2), guest, (guest as any).scope());
    expect(few).toEqual({ deliveries: [], truncated: false });          // none of them its own: nothing, and nothing cut
  });
  it("a small fleet: every delivery, as before, and no gap", () => {
    const h = busyFleet(3, 5);
    const c = connect(h);
    expect(JSON.parse(c.of("deliveries")[0]!.data)).toHaveLength(15);
    expect(c.of("gap")).toEqual([]);
  });
  it("a replay from a Last-Event-ID long ago: the newest within the budget, then `gap`; a short one whole, no gap", () => {
    const h = new WebChatHistory({ boot: "bb" });
    for (let i = 1; i <= 400; i++) h.record({ instance: ["w", "x"][i % 2]!, sender: "a", role: "agent", text: `reply ${i} ${"x".repeat(3000)}`, ts: ts(i) });
    const long = connect(h, "bb-1");
    const msgs = long.of("message");
    expect(msgs.reduce((a, f) => a + f.data.length, 0)).toBeLessThanOrEqual(CATCH_UP_MAX.bytes + 4096);
    expect(JSON.parse(msgs.at(-1)!.data).text).toMatch(/^reply 400 /);
    expect(long.frames.findIndex((f) => f.event === "gap")).toBeGreaterThan(long.frames.lastIndexOf(msgs.at(-1)!));
    const short = connect(h, "bb-397");
    expect(short.of("message").map((f) => JSON.parse(f.data).text.split(" ")[1])).toEqual(["398", "399", "400"]);
    expect(short.of("gap")).toEqual([]);
  });
});

let p: AppPage;
beforeAll(() => { p = page({ url: "http://localhost/ui/chat/w", storage: { agend_lang: "en" } }); });
afterAll(() => p.restore());

function streamEnv() {
  const sources: any[] = [], reads: Array<{ url: string; open: (body: unknown) => void }> = [];
  class ES { url: string; listeners: Record<string, Function> = {}; onerror: Function | null = null;
    constructor(url: string) { this.url = url; sources.push(this); } addEventListener(n: string, f: Function) { this.listeners[n] = f; } close() {} }
  const env = { EventSource: ES, setTimeout, clearTimeout, setInterval, clearInterval, console,
    fetch: (u: string) => new Promise((resolve) => reads.push({ url: u, open: (body) => resolve({ ok: true, status: 200, json: async () => body }) })) };
  return { env, sources, reads };
}
const snap = (over: Record<string, unknown> = {}) => ({ status: { instances: [] }, messages: [], cursor: "bb-5", deliveries: [], prompts: [], needs: [], ...over });

describe("M-4381 the page: a catch-up in one hand-over, the stream's gap heard", () => {
  it("a catch-up's messages come as one `messages` to a listener that takes them so, then its gap; per message otherwise", async () => {
    const { createStream } = await import("/assets/app-stream.js") as any;
    const e = streamEnv(), s = createStream({ mode: "full", env: e.env });
    const seen: string[] = [];
    s.on("messages", (list: any[], extra: any) => seen.push(`messages:${list.map((m) => m.id).join(",")}:${extra.source}`));
    s.on("message", (m: any) => seen.push(`message:${m.id}`)); s.on("gap", () => seen.push("gap"));
    s.start();
    const read = s.catchUp();
    e.reads[0]!.open(snap({ messages: [{ id: 7 }, { id: 8 }, { id: 9 }], truncated: true }));
    await expect(read).resolves.toBe(true);
    expect(seen).toEqual(["messages:7,8,9:poll", "message:7", "message:8", "message:9", "gap"]);
    s.close();
  });
  it("#5157 review: with a batch listener and a per-message one (the Test Room's dialogue) on one stream, each hears every message", async () => {
    const { createStream } = await import("/assets/app-stream.js") as any;
    const e = streamEnv(), s = createStream({ mode: "full", env: e.env });
    const batch: number[][] = [], single: Array<[number, boolean]> = [];
    s.on("messages", (list: any[]) => batch.push(list.map((m) => m.id)));
    s.on("message", (m: any, extra: any) => single.push([m.id, !!extra?.batched]));
    s.start();
    const read = s.catchUp();
    e.reads[0]!.open(snap({ messages: [{ id: 1 }, { id: 2 }] }));
    await expect(read).resolves.toBe(true);
    expect(batch).toEqual([[1, 2]]);
    expect(single).toEqual([[1, false], [2, false]]);                  // each as before: `{ source: "poll" }`, nothing added
    s.close();
    const e2 = streamEnv(), s2 = createStream({ mode: "full", env: e2.env }), alone: Array<[number, boolean]> = [];
    s2.on("message", (m: any, extra: any) => alone.push([m.id, !!extra?.batched]));
    s2.start();
    const read2 = s2.catchUp();
    e2.reads[0]!.open(snap({ messages: [{ id: 3 }] }));
    await read2;
    expect(alone).toEqual([[3, false]]);                               // no batch listener: no mark, as before
    s2.close();
  });
  it("`gap` on the stream (a reconnect's replay was cut) reaches the chats, in order after the replayed messages", async () => {
    const { createStream } = await import("/assets/app-stream.js") as any;
    const e = streamEnv(), s = createStream({ mode: "full", env: e.env });
    const seen: string[] = [];
    s.on("message", (m: any) => seen.push(`message:${m.id}`)); s.on("gap", () => seen.push("gap"));
    s.start();
    const L = e.sources[0].listeners;
    L.message({ data: JSON.stringify({ id: 400 }), lastEventId: "bb-400" });
    L.gap({ data: "{}" });
    expect(seen).toEqual(["message:400", "gap"]);
    s.close();
  });
  it("the chat store draws a catch-up once per chat it touched, and says the newest reply once", async () => {
    const { createChatStore } = await import("/ui/js/chat-store.js") as any;
    const announce = vi.fn();
    const st = createChatStore({ fetch: vi.fn(), t: (k: string) => k, toast: vi.fn(), announce, now: () => 1, setTimeout, confirm: vi.fn() });
    st.setCurrent("w");
    const drawn: string[] = [];
    st.subscribe((instance: string, kind: string) => { if (kind === "msgs") drawn.push(instance); });
    const msg = (id: number, instance = "w") => ({ boot: "bb", id, instance, sender: instance, role: "agent", text: `m${id}`, ts: ts(id) });
    st.ingestMany([...Array.from({ length: 100 }, (_, i) => msg(i + 1)), msg(101, "x"), msg(102, "x")]);
    expect(drawn).toEqual(["w", "x"]);
    expect(st.state.msgs.w).toHaveLength(100);
    expect(announce).toHaveBeenCalledTimes(1);
    const late = msg(104);
    st.ingestMany([late]);                                             // a catch-up of one; the stream then hands the same
    drawn.length = 0; announce.mockClear();
    st.ingest(late, { source: "poll" });                               // object to `message`: this store's already, skipped
    expect([drawn, announce.mock.calls.length, st.state.msgs.w.filter((m: any) => m.id === 104).length]).toEqual([[], 0, 1]);
    st.ingest(msg(103));                                               // a live message: drawn at once, as before
    expect(drawn).toEqual(["w"]);
  });
});

describe("M-4381 a long absence: both reconnect frames cut, one recovery (#5157 review)", () => {
  it("the replay and the deliveries both over the budget: one `gap` after both, and the shown chat reads its history once", async () => {
    const h = busyFleet(25, 250);
    for (let i = 1; i <= 400; i++) h.record({ instance: "w", sender: "a", role: "agent", text: `reply ${i} ${"x".repeat(3000)}`, ts: ts(10_000 + i) });
    const c = connect(h, "bb-1");
    expect(c.of("gap")).toHaveLength(1);
    expect(c.frames.findIndex((f) => f.event === "gap")).toBeGreaterThan(c.frames.findIndex((f) => f.event === "deliveries"));
    const { createStream } = await import("/assets/app-stream.js") as any;
    const { createChatStore } = await import("/ui/js/chat-store.js") as any;
    const e = streamEnv(), s = createStream({ mode: "full", env: e.env });
    const reads: string[] = [];
    const st = createChatStore({ fetch: vi.fn(async (u: string) => { reads.push(String(u)); return { ok: true, status: 200, json: async () => ({ messages: [] }) }; }),
      t: (k: string) => k, toast: vi.fn(), announce: vi.fn(), now: () => 1, setTimeout, confirm: vi.fn() });
    st.setCurrent("w");
    st.attach(s);
    s.start();
    const L = e.sources[0].listeners;
    for (const f of c.frames) if (f.event && L[f.event]) L[f.event]({ data: f.data, lastEventId: "" });
    await settle(5);
    expect(reads.filter((u) => u.startsWith("/ui/history?instance=w"))).toHaveLength(1);
    s.close();
  });
});

describe("M-4381 the steps of the chat on screen: one read for being shown and what the catch-up brought", () => {
  let act: any;
  beforeAll(async () => {
    // @ts-expect-error — a JS module of the app, with no types
    await import("../src/ui/chat-render.js");
    const base = installDom({ storage: { agend_tour_done: "1" } });
    act = await import("/ui/js/chat-activity.js");
    base.restore();
  });
  it("shown, then the poll's batch and the history after its gap: one read, SETTLE_MS after the first", async () => {
    const fetcher = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ enabled: true, supported: true, key: "1-2", steps: [], before: null, after: 10, ev: 0 }) }));
    const timers: Array<() => void> = [];
    const feed = act.observeActivity("w", { fetcher, changed: () => {}, streamOn: () => () => {}, setTimer: () => ({}), clearTimer: () => {}, shown: () => true,
      defer: (fn: () => void, ms: number) => { expect(ms).toBe(act.SETTLE_MS); timers.push(fn); return timers.length; }, undefer: () => {} });
    feed.start();
    await settle(5);
    expect(fetcher).toHaveBeenCalledTimes(1);                          // the first read of this showing, as before
    globalThis.document.dispatchEvent(new Event("visibilitychange"));   // shown again…
    feed.nudge(); feed.nudge();                                        // …and the catch-up's poll and history came
    await settle(5);
    expect([fetcher.mock.calls.length, timers.length]).toEqual([1, 1]);   // they ride on the read the showing has due
    timers.shift()!();
    await settle(5);
    expect(fetcher).toHaveBeenCalledTimes(2);
    feed.nudge();                                                      // later, a live message: read at once, as before
    await settle(5);
    expect([fetcher.mock.calls.length, timers.length]).toEqual([3, 0]);
    feed.stop(); act.forgetActivity();
  });
  it("#5157 review: a steps tick and an overdue renewal inside the settle window ride on its read too", async () => {
    const fetcher = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ enabled: true, supported: true, key: "1-2", steps: [], before: null, after: 10, ev: 0 }) }));
    const timers: Array<() => void> = [], intervals: Array<() => void> = [];
    let tick: ((d: unknown) => void) | null = null;
    const feed = act.observeActivity("w", { fetcher, changed: () => {}, streamOn: (n: string, f: (d: unknown) => void) => { if (n === "steps_tick") tick = f; return () => {}; },
      setTimer: (fn: () => void) => { intervals.push(fn); return intervals.length; }, clearTimer: () => {}, shown: () => true, polling: () => true,
      defer: (fn: () => void) => { timers.push(fn); return timers.length; }, undefer: () => {} });
    feed.start();
    await settle(5);
    expect(fetcher).toHaveBeenCalledTimes(1);
    globalThis.document.dispatchEvent(new Event("visibilitychange"));
    tick!({ instance: "w" });                                          // a buffered steps tick…
    for (const f of intervals) f();                                    // …and the overdue poll and renewal timers
    await settle(5);
    expect([fetcher.mock.calls.length, timers.length]).toEqual([1, 1]);
    timers.shift()!();
    await settle(5);
    expect(fetcher).toHaveBeenCalledTimes(2);                          // one read for all of them
    tick!({ instance: "w" });                                          // outside the window: a tick reads at once, as before
    await settle(5);
    expect(fetcher).toHaveBeenCalledTimes(3);
    feed.stop(); act.forgetActivity();
  });
});
