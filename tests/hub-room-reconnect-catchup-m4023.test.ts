/**
 * M-4023 (Prism's web scan, M-4013 P2): an open Hub room missed a message sent while its stream was away. A phone loses
 * the stream while B is posted; EventSource reconnects by itself and later delivers C, but nothing replays B, and coming
 * back to the foreground marked C read — the thread showed A and C with B missing, for good.
 *
 * Now the room catches up when the stream opens again, and when the page comes back to the foreground: it reads the
 * newest page (older ones until it meets a held message) and merges it in the room's order, each message once.
 *
 * The real hub web client (its one shared EventSource, now told when that source opens again) over the rooms fixture,
 * whose stream drops while "away".
 */
import { afterEach, describe, expect, it } from "vitest";
import { page } from "./helpers/app-harness.js";
import { createHubRoomsFixture, FIXTURE_ME } from "./support/hub-rooms-fixture.js";

const g = globalThis as any;
const realFetch = g.fetch, realES = g.EventSource;
const mounted: ReturnType<typeof page>[] = [];
afterEach(() => { for (const p of mounted.splice(0)) p.restore(); g.fetch = realFetch; g.EventSource = realES; });

/** The fixture's stream, with what a phone does to it: `drop()` (nothing arrives), `reopen()` (open again, as EventSource does). */
function droppable(fx: ReturnType<typeof createHubRoomsFixture>) {
  const all: any[] = [];
  class PhoneEventSource extends (fx.EventSource as any) {
    opens = new Set<(e: unknown) => void>();
    constructor(url: string) {
      super(url); all.push(this);
      setTimeout(() => this.fireOpen(), 0);                      // the first open, as a browser does once connected
    }
    addEventListener(name: string, fn: (e: unknown) => void) { if (name === "open") this.opens.add(fn); else super.addEventListener(name, fn); }
    fireOpen() { if (this.readyState === 2) return; this.readyState = 1; for (const fn of [...this.opens]) fn({}); }
    drop() { this.readyState = 0; }                              // CONNECTING: the fixture delivers nothing meanwhile
  }
  return { EventSource: PhoneEventSource, current: () => all.at(-1) };
}

const until = async (f: () => boolean, n = 400) => { for (let i = 0; i < n && !f(); i++) await new Promise(r => setTimeout(r, 5)); expect(f()).toBe(true); };

async function room(opts: { pages?: number } = {}) {
  const p = page(); mounted.push(p);
  const fx = createHubRoomsFixture(), phone = droppable(fx);
  const ROOM = "room-rd";
  const r = fx.rooms.find(x => x.id === ROOM)!;
  r.messages = r.messages.slice(0, 1);                          // A: one message already in the room
  const extra = opts.pages ?? 0;
  g.fetch = (url: string, init?: any) => fx.fetch(url, init);
  g.EventSource = phone.EventSource;
  const client = (await import("/ui/js/hub-client.js")).createHubWebClient();
  expect((await client.session()).signedIn).toBe(true);
  const { createRoomStore } = await import("/ui/js/hub-room-thread.js");
  const store = createRoomStore(ROOM, { client, meId: FIXTURE_ME.id });
  await until(() => store.loaded());
  await until(() => phone.current()?.readyState === 1);
  await new Promise(r => setTimeout(r, 10));                     // the first open has been seen
  const post = (text: string) => {
    const res = fx.handle({ method: "POST", path: `/hub/v1/rooms/${ROOM}/messages`, headers: { "x-agend-hub-csrf": fx.csrf }, body: { text, idempotencyKey: `key-${text}` } });
    expect(res?.status).toBe(200);
  };
  const texts = () => store.raw().map((m: any) => m.text);
  return { store, phone, post, texts, first: r.messages[0]!.text as string, extra, fx, ROOM };
}

describe("M-4023: an open Hub room catches up after its stream was away", () => {
  it("A, then B while the stream is away, then C after it reconnects: A, B, C, each once and in order", async () => {
    const { store, phone, post, texts, first } = await room();
    const arrivals: unknown[] = [];
    store.subscribe((_: unknown, rows: unknown[] = []) => arrivals.push(...rows));
    expect(texts()).toEqual([first]);
    phone.current().drop();
    post("B");                                                    // committed; its event is lost
    expect(texts()).toEqual([first]);
    phone.current().fireOpen();                                   // EventSource reconnects by itself
    await until(() => texts().includes("B"));
    expect(arrivals).toEqual([]);
    post("C");                                                    // delivered live on the reopened stream
    await until(() => texts().includes("C"));
    expect(texts()).toEqual([first, "B", "C"]);
    expect(new Set(store.raw().map((m: any) => m.id)).size).toBe(3);
  });

  it("coming back to the foreground catches up first, then marks the room's real newest message read", async () => {
    const { store, phone, post, texts, first, fx, ROOM } = await room();
    phone.current().drop();
    post("B");
    // No reopen yet (a backgrounded phone): the foreground catches up by itself.
    await store.catchUp();
    expect(texts()).toEqual([first, "B"]);
    const read = await store.markRead();
    expect(read.ok).toBe(true);
    const r = fx.rooms.find(x => x.id === ROOM)!;
    expect(r.readUpTo).toBe(r.messages.at(-1)!.id);
    // Background again, foreground again, then the stream reconnects: nothing doubles.
    await store.catchUp();
    phone.current().fireOpen();
    await new Promise(r => setTimeout(r, 30));
    expect(texts()).toEqual([first, "B"]);
  });

  it("more missed than one page: older pages are read until they meet what is held, nothing skipped or doubled", async () => {
    const { store, phone, post, texts, first } = await room();
    phone.current().drop();
    const missed = Array.from({ length: 120 }, (_, i) => `M${i}`);
    for (const t of missed) post(t);
    phone.current().fireOpen();
    await until(() => texts().length === 121);
    expect(texts()).toEqual([first, ...missed]);
    void store;
  });

  it("a room opened while the shared stream is reconnecting still catches up when it opens again", async () => {
    const p = page(); mounted.push(p);
    const fx = createHubRoomsFixture(), phone = droppable(fx);
    const r = fx.rooms.find(x => x.id === "room-rd")!; r.messages = r.messages.slice(0, 1);
    g.fetch = (url: string, init?: any) => fx.fetch(url, init); g.EventSource = phone.EventSource;
    const client = (await import("/ui/js/hub-client.js")).createHubWebClient();
    await client.session();
    const off = client.subscribeRooms({});                        // another view (the room list) holds the stream
    await until(() => phone.current()?.readyState === 1);
    await new Promise(res => setTimeout(res, 10));
    phone.current().drop();                                       // the phone loses it, and EventSource is reconnecting…
    const { createRoomStore } = await import("/ui/js/hub-room-thread.js");
    const store = createRoomStore("room-rd", { client, meId: FIXTURE_ME.id });   // …when this room opens
    await until(() => store.loaded());
    expect(fx.handle({ method: "POST", path: "/hub/v1/rooms/room-rd/messages", headers: { "x-agend-hub-csrf": fx.csrf }, body: { text: "B", idempotencyKey: "key-B" } })?.status).toBe(200);
    phone.current().fireOpen();
    await until(() => store.raw().some((m: any) => m.text === "B"));
    expect(store.raw().filter((m: any) => m.text === "B")).toHaveLength(1);
    off();
  });

  it("a message that arrives on the stream while the catch-up is reading stays after what it read, once", async () => {
    const { store, phone, post, texts, first } = await room();
    phone.current().drop();
    post("B");
    phone.current().fireOpen();
    post("C");                                                    // live, possibly before the catch-up's page returns
    await until(() => texts().includes("B") && texts().includes("C"));
    await store.catchUp();
    expect(texts()).toEqual([first, "B", "C"]);
  });
});

// M-4031 (M-4013 P2): the first page was read before a live change to one of its rows and arrived after it; the older
// copy overwrote the streamed fields (a reaction disappeared). A page read now keeps a row the stream changed after the
// read started, and loads its other rows as read.
describe("M-4031: a slow snapshot does not overwrite newer live message state", () => {
  function heldPages() {
    const pending: Array<(r: any) => void> = [];
    let handlers: Record<string, (d: any) => void> = {};
    const client = {
      room: async () => ({ ok: true, room: { id: "r", kind: "group", name: "Room" }, me: { id: "me", role: "member" }, members: [] }),
      roomMessages: () => new Promise((done) => { pending.push(done); }),
      subscribeRooms: (h: Record<string, (d: any) => void>) => { handlers = h; return () => {}; },
      markRoomRead: async () => ({ ok: true }),
    };
    return { client, answer: (r: any) => pending.shift()!(r), waiting: () => pending.length, emit: (type: string, data: any) => handlers[type]?.(data) };
  }
  const row = (id: string, sequence: number, extra: Record<string, unknown> = {}) =>
    ({ id, roomId: "r", sequence, at: sequence, author: { kind: "person", id: "p", name: "Example person" }, text: `text ${id}`, mentions: [], ...extra });

  it("the first page, held while a reaction streams in on one of its rows: the reaction stays, the other rows load", async () => {
    const p = page(); mounted.push(p);
    const { createRoomStore } = await import("/ui/js/hub-room-thread.js");
    const h = heldPages(), store = createRoomStore("r", { client: h.client, meId: "me" });
    await until(() => h.waiting() === 1);
    const reaction = [{ emoji: "👍", count: 1, mine: false }];
    h.emit("message.updated", { roomId: "r", message: row("x", 2, { reactions: reaction }) });
    h.answer({ ok: true, more: false, messages: [row("w", 1), row("x", 2), row("y", 3)] });   // read before the reaction
    await until(() => store.loaded());
    const byId = (id: string) => store.raw().find((m: any) => m.id === id);
    expect(byId("x").reactions).toEqual(reaction);
    expect(store.raw().map((m: any) => m.id)).toEqual(["w", "x", "y"]);
  });

  it("a catch-up read held while a row changes live: the live copy stays", async () => {
    const p = page(); mounted.push(p);
    const { createRoomStore } = await import("/ui/js/hub-room-thread.js");
    const h = heldPages(), store = createRoomStore("r", { client: h.client, meId: "me" });
    await until(() => h.waiting() === 1);
    h.answer({ ok: true, more: false, messages: [row("w", 1), row("x", 2)] });
    await until(() => store.loaded());
    const catching = store.catchUp();
    await until(() => h.waiting() === 1);
    h.emit("message.updated", { roomId: "r", message: row("x", 2, { text: "edited live" }) });
    h.answer({ ok: true, more: false, messages: [row("w", 1), row("x", 2), row("y", 3)] });
    await catching;
    expect(store.raw().find((m: any) => m.id === "x").text).toBe("edited live");
    expect(store.raw().map((m: any) => m.id)).toEqual(["w", "x", "y"]);
  });
});

// Prism's review of #4670 (6128049537): three orderings the first version missed.
describe("Prism #4670: a reconnect while the first page is out; a reply's parent; an empty room that misses many", () => {
  const row = (id: string, sequence: number, extra: Record<string, unknown> = {}) =>
    ({ id, roomId: "r", sequence, at: sequence, author: { kind: "person", id: "p", name: "Example person" }, text: `text ${id}`, mentions: [], ...extra });
  /** A room client whose pages answer only when the test says so; `server` is what the Hub holds now. */
  function held(server: any[]) {
    const pending: Array<{ args: any; done: (r: any) => void }> = [];
    let handlers: Record<string, (d?: any) => void> = {};
    const page = (args: any) => {
      const all = server.slice().sort((a, b) => a.sequence - b.sequence);
      const end = args?.before ? all.findIndex((m) => m.id === args.before) : all.length;
      const limit = args?.limit ?? 50, start = Math.max(0, end - limit);
      return { ok: true, messages: all.slice(start, end), more: start > 0 };
    };
    const client = {
      room: async () => ({ ok: true, room: { id: "r", kind: "group", name: "Room" }, me: { id: "me", role: "member" }, members: [] }),
      roomMessages: (_id: string, args: any) => new Promise((done) => { pending.push({ args, done }); }),
      subscribeRooms: (h: Record<string, (d?: any) => void>) => { handlers = h; return () => {}; },
      markRoomRead: async () => ({ ok: true }),
    };
    return {
      client, waiting: () => pending.length,
      /** Answer the oldest pending read with what the server held when it was asked (`snapshot`) or now. */
      answer: (snapshot?: any) => { const p = pending.shift()!; p.done(snapshot ?? page(p.args)); },
      snapshot: (args?: any) => page(args),
      emit: (type: string, data?: any) => handlers[type]?.(data),
    };
  }

  it("(1) the stream comes back while the first page is still out: the room catches up once that page lands", async () => {
    const p = page(); mounted.push(p);
    const { createRoomStore } = await import("/ui/js/hub-room-thread.js");
    const server = [row("a", 1)];
    const h = held(server), store = createRoomStore("r", { client: h.client, meId: "me" });
    await until(() => h.waiting() === 1);
    const first = h.snapshot({ limit: 50 });                     // the first read, taken before B
    server.push(row("b", 2));                                    // B, posted while the stream was away
    h.emit("reconnected");                                       // the stream is back before the first page lands
    h.answer(first);
    await until(() => h.waiting() === 1);                         // the catch-up read
    h.answer();
    await until(() => store.raw().some((m: any) => m.id === "b"));
    expect(store.raw().map((m: any) => m.id)).toEqual(["a", "b"]);
  });

  it("(2) a reply's live parent update survives a held catch-up read, and a first page that brings the parent later", async () => {
    const p = page(); mounted.push(p);
    const { createRoomStore } = await import("/ui/js/hub-room-thread.js");
    const waitingAsk = { total: 1, answered: 0, working: 1, later: 0 }, answeredAsk = { total: 1, answered: 1, working: 0, later: 0 };
    // The first page is held; the reply and its parent's new ask arrive live before the parent is loaded at all.
    const server = [row("q", 1, { ask: waitingAsk })];
    const h = held(server), store = createRoomStore("r", { client: h.client, meId: "me" });
    await until(() => h.waiting() === 1);
    const old = h.snapshot({ limit: 50 });
    h.emit("message.updated", { roomId: "r", message: row("ans", 2, { replyTo: "q" }), parent: { id: "q", ask: answeredAsk } });
    h.answer(old);
    await until(() => store.loaded());
    expect(store.raw().find((m: any) => m.id === "q").ask).toEqual(answeredAsk);
    // A catch-up read held with the parent still waiting, while another answer's update moves it on.
    const catching = store.catchUp();
    await until(() => h.waiting() === 1);
    const stale = { ok: true, more: false, messages: [row("q", 1, { ask: waitingAsk }), row("ans", 2, { replyTo: "q" })] };
    const later = { total: 2, answered: 2, working: 0, later: 0 };
    h.emit("message.updated", { roomId: "r", message: row("ans2", 3, { replyTo: "q" }), parent: { id: "q", ask: later } });
    h.answer(stale);
    await catching;
    expect(store.raw().find((m: any) => m.id === "q").ask).toEqual(later);
  });

  it("(4) a live parent update overlays only its ask: a reaction made while offline, in the held page, is kept too", async () => {
    const p = page(); mounted.push(p);
    const { createRoomStore } = await import("/ui/js/hub-room-thread.js");
    const waitingAsk = { total: 2, answered: 0, working: 2, later: 0 }, oneAsk = { total: 2, answered: 1, working: 1, later: 0 };
    const server = [row("q", 1, { ask: waitingAsk })];
    const h = held(server), store = createRoomStore("r", { client: h.client, meId: "me" });
    await until(() => h.waiting() === 1);
    h.answer();
    await until(() => store.loaded());
    expect(store.raw().find((m: any) => m.id === "q").reactions).toBeUndefined();
    // Offline, another client reacts to the parent; the catch-up's page carries that reaction (and the old ask).
    const reaction = [{ emoji: "👍", count: 1, mine: false }];
    const catching = store.catchUp();
    await until(() => h.waiting() === 1);
    const page1 = { ok: true, more: false, messages: [row("q", 1, { ask: waitingAsk, reactions: reaction })] };
    // While that page is out, a reply's event moves the parent's ask.
    h.emit("message.updated", { roomId: "r", message: row("ans", 2, { replyTo: "q" }), parent: { id: "q", ask: oneAsk } });
    h.answer(page1);
    await catching;
    const q = store.raw().find((m: any) => m.id === "q");
    expect(q.ask).toEqual(oneAsk);
    expect(q.reactions).toEqual(reaction);
  });

  it("(3) an empty room that misses 501 messages keeps its way to the older ones", async () => {
    const p = page(); mounted.push(p);
    const { createRoomStore } = await import("/ui/js/hub-room-thread.js");
    const server: any[] = [];
    const h = held(server), store = createRoomStore("r", { client: h.client, meId: "me" });
    await until(() => h.waiting() === 1);
    h.answer();                                                  // empty
    await until(() => store.loaded());
    expect(store.more()).toBe(false);
    for (let i = 1; i <= 501; i++) server.push(row(`m${i}`, i));
    h.emit("reconnected");
    await until(() => h.waiting() === 1);
    h.answer();
    await until(() => store.raw().length === 50);
    expect(store.more()).toBe(true);
    const loading = store.older();
    await until(() => h.waiting() === 1);
    h.answer();
    expect(await loading).toBe(true);
    expect(store.raw()).toHaveLength(100);
    expect(store.raw()[0].id).toBe("m402");
  });
});
