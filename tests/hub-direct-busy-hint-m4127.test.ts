/**
 * M-4127: in a Hub 1:1, my message waiting on ◷ while its agent is answering my previous message says why, under it:
 * "Still answering your previous message; this one is next." / 「對方正在回覆上一則，回完就會收到」. It goes at ✓, and never
 * shows while the agent is idle (that wait is M-4126) or when the agent's fleet reports no state at all.
 *
 * Prism #4776: the agent's presence is exposure-wide, so it can't say whose turn it is. The words need the Hub's own
 * evidence: my previous question's answer row is working (its turn began), and this question's queued row counts exactly
 * one open question to the agent before it (a count across askers: so that one is mine, and this one is next).
 *
 * The room view already carries the agent's state (`room.agent.presence` + `reported`), and the Hub pushes room.changed
 * when it changes (M-3596). A reconnect's catch-up reads that detail again too (a change missed while away is not kept),
 * unless a newer room.changed came while it was out.
 */
import { afterEach, describe, expect, it } from "vitest";
import { page } from "./helpers/app-harness.js";

const mounted: ReturnType<typeof page>[] = [];
afterEach(() => { for (const p of mounted.splice(0)) p.restore(); });

const EN = "Still answering your previous message; this one is next.", ZH = "對方正在回覆上一則，回完就會收到";
const me = { kind: "person", id: "me", name: "Reader" }, agent = { kind: "agent", id: "notes", name: "Notes" };
const ask = (id: string, receiptStage: string, author: any = me) => ({ id, roomId: "r", at: 1, author, text: `Question ${id}`, mentions: [], stage: "working", receiptStage });
/** An open question's answer row, as the Hub projects it: working (its turn began) or queued with how many are ahead. */
const row = (q: string, extra: Record<string, unknown>) => ({ id: `${q}:answer`, roomId: "r", at: 2, author: agent, text: "", mentions: [], answerTo: q, stage: "working", ...extra });
/** My previous question, being answered; then mine on ◷, next in line. */
const busy = (ahead = 1) => [ask("p", "delivered"), row("p", { stage: "working", startedAt: 1 }), ask("q", "queued"), row("q", { stage: "queued", ahead })];

async function load(lang = "en") {
  const p = page(); mounted.push(p);
  const { setLang } = await import("/assets/app-i18n.js"); setLang(lang, { store: false });
  return await import("/ui/js/hub-room-thread.js");
}
/** The messages carrying the hint: a note on my own message (drawn right under its bubble), never a thread line of its own. */
const hints = (view: any[], text = EN) => view.filter((x) => x.statusNote === text);

describe("M-4127: toThreadMessages", () => {
  it("on my ◷ message, next after my previous one being answered: a note on that message; gone at ✓", async () => {
    const { toThreadMessages } = await load();
    const view = (messages: any[], agentBusy = true) => toThreadMessages(messages, { meId: "me", ids: new Map(), direct: true, agentBusy });
    const waiting = view(busy());
    const q = waiting.find((x: any) => x.text === "Question q");
    expect(q.delivery).toBe("queued");
    expect(hints(waiting)).toEqual([q]);                                                    // on the message it is about
    expect(waiting.some((x: any) => x.role === "status" && x.text === EN), "not a left-column status line").toBe(false);
    const handed = busy(); handed[2] = ask("q", "delivered");
    expect(hints(view(handed))).toHaveLength(0);                                             // ✓
    handed[2] = ask("q", "failed");
    expect(hints(view(handed))).toHaveLength(0);
  });

  it("only with the Hub's evidence: my previous turn working and exactly that one ahead", async () => {
    const { toThreadMessages } = await load();
    const view = (messages: any[]) => toThreadMessages(messages, { meId: "me", ids: new Map(), direct: true, agentBusy: true });
    // Someone else's question is also ahead: this one is not next.
    expect(hints(view(busy(2)))).toHaveLength(0);
    // Nothing of mine is being answered (the agent works for someone else; my previous was answered).
    expect(hints(view([ask("p", "answered"), { ...row("p", { stage: undefined }), text: "Answer" }, ask("q", "queued"), row("q", { stage: "queued", ahead: 1 })]))).toHaveLength(0);
    expect(hints(view([ask("q", "queued"), row("q", { stage: "queued", ahead: 1 })]))).toHaveLength(0);
    // My previous is only queued, not begun (no turn of mine in progress).
    expect(hints(view([ask("p", "queued"), row("p", { stage: "queued", ahead: 0 }), ask("q", "queued"), row("q", { stage: "queued", ahead: 1 })]))).toHaveLength(0);
    // No queued row for it yet (the Hub hasn't projected its place): no claim.
    expect(hints(view([ask("p", "delivered"), row("p", { stage: "working", startedAt: 1 }), ask("q", "queued")]))).toHaveLength(0);
    // Two of mine waiting behind my previous: only the first is next.
    const two = view([...busy(), ask("q2", "queued"), row("q2", { stage: "queued", ahead: 2 })]);
    expect(hints(two).map((x: any) => x.roomMessage)).toEqual(["q"]);
    // The previous turn is someone else's question to the same agent in another room: not in this thread, no claim.
    expect(hints(view([ask("p", "delivered", { ...me, id: "someone" }), row("p", { stage: "working", startedAt: 1 }), ask("q", "queued"), row("q", { stage: "queued", ahead: 1 })]))).toHaveLength(0);
  });

  it("never when the agent is not busy, for someone else's message, or in a group room", async () => {
    const { toThreadMessages } = await load();
    expect(hints(toThreadMessages(busy(), { meId: "me", ids: new Map(), direct: true, agentBusy: false }))).toHaveLength(0);
    expect(hints(toThreadMessages(busy(), { meId: "me", ids: new Map(), direct: true }))).toHaveLength(0);   // default: not busy
    expect(hints(toThreadMessages(busy(), { meId: "other", ids: new Map(), direct: true, agentBusy: true }))).toHaveLength(0);
    expect(hints(toThreadMessages(busy(), { meId: "me", ids: new Map(), direct: false, agentBusy: true }))).toHaveLength(0);
  });

  it("zh-TW words", async () => {
    const { toThreadMessages } = await load("zh-TW");
    expect(hints(toThreadMessages(busy(), { meId: "me", ids: new Map(), direct: true, agentBusy: true }), ZH)).toHaveLength(1);
  });
});

describe("M-4127: drawn under my own bubble (the Fleet chat's resend-line spot)", () => {
  it("the thread draws the note inside my message, after its bubble; an agent's message never gets one", async () => {
    const p = page({ url: "http://127.0.0.1:19280/ui", storage: {} }); mounted.push(p);
    const chatThread = await import("/assets/chat-thread.js");
    const list = p.document.createElement("div"), sc = p.document.createElement("div"); sc.append(list); p.document.body.append(sc);
    const t = (k: string) => k;
    const th = chatThread.createThread(list, p.document.createElement("div"), { t, tf: t, isUser: (x: any) => x.role === "user", onJump() {}, onEmpty() {} });
    th.attach(sc);
    th.render([{ boot: "b", id: 1, role: "user", sender: "me", ts: "2026-12-03T00:00:00Z", text: "Question q", delivery: "queued", statusNote: EN },
      { boot: "b", id: 2, role: "agent", sender: "Notes", ts: "2026-12-03T00:00:01Z", text: "Answer", statusNote: "never drawn" }]);
    const mine = list.querySelector(".msg.user") as any;
    const note = mine.querySelector(".msg-note");
    expect(note.textContent).toBe(EN);
    const kids = [...mine.childNodes];
    expect(kids.indexOf(note)).toBeGreaterThan(kids.indexOf(mine.querySelector(".body")));   // a child of my message, after the bubble
    expect(kids.indexOf(mine.querySelector(".body"))).toBeGreaterThanOrEqual(0);
    expect(list.querySelector(".msg.agent .msg-note")).toBeNull();
    expect(list.querySelector(".msg.status-line")).toBeNull();
    th.dispose(true);
  });

  it("styled like the time line (secondary colour), right-aligned, no bar", async () => {
    const { readFileSync } = await import("node:fs");
    const css = readFileSync(new URL("../src/ui/shared/app.css", import.meta.url), "utf8");
    const rule = css.slice(css.indexOf(".msg-note {"), css.indexOf("}", css.indexOf(".msg-note {")) + 1);
    expect(rule).toContain("font-size: var(--fs-xs)");
    expect(rule).toContain("color: var(--text-2)");
    expect(rule).toContain("text-align: right");
    expect(rule).toContain("line-height: 1.4");                                   // two lines on a phone stay one note
    expect(rule).not.toMatch(/border/);
  });
});

describe("M-4127: the room store follows the agent's reported state", () => {
  /** A 1:1 room's client: the room GET carries the agent's state; `push(type, data)` is the Hub's stream. `holdRoom`:
   * the next room GETs wait until `release()`, answered with the state as it was when asked. */
  function fakeClient(agentState: { presence: string; reported?: boolean }) {
    const handlers: any[] = [], held: Array<() => void> = [];
    let messages: any[] = busy(), holding = false, holdOne = false, pageFails = false;
    const room = () => ({ id: "r", kind: "direct", name: "Notes", agent: { exposureId: "notes", name: "Notes", owner: { name: "Owner" }, ...agentState } });
    const client = {
      room: async () => { const answer = { ok: true, room: room(), me: { id: "me" }, members: [] };
        if (holdOne) { holdOne = false; return new Promise((done) => held.push(() => done(answer))); }
        return holding ? new Promise((done) => held.push(() => done(answer))) : answer; },
      roomMessages: async () => (pageFails ? { ok: false, code: "failed" } : { ok: true, messages, more: false }),
      roomPins: async () => ({ ok: true, pins: [] }),
      markRoomRead: async () => ({ ok: true }),
      subscribeRooms: (h: any) => { handlers.push(h); return () => {}; },
    };
    const push = (type: string, data?: any) => { for (const h of handlers) h[type]?.(data); };
    return { client, push,
      set: (next: typeof agentState) => { agentState = next; push("room.changed", { roomId: "r", room: room() }); },
      /** The agent's state changes while the stream is away: no event reaches the page. */
      missed: (next: typeof agentState) => { agentState = next; },
      hold: () => { holding = true; }, holdNext: () => { holdOne = true; }, failPages: () => { pageFails = true; }, release: () => { holding = false; held.splice(0).forEach((go) => go()); }, held: () => held.length,
      /** What the Hub's page holds now (changed while the stream was away: no event reaches the page). */
      page: (next: any[]) => { messages = next; },
      deliver: () => { messages = messages.map((m) => (m.id === "q" ? ask("q", "delivered") : m)); push("message.updated", { roomId: "r", message: ask("q", "delivered") }); } };
  }
  const until = async (f: () => boolean) => { for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 5)); expect(f()).toBe(true); };

  it("idle: none; reported working: shown; ✓: gone; working but never reported by its fleet: none", async () => {
    const { createRoomStore } = await load();
    const fx = fakeClient({ presence: "idle", reported: true });
    const store = createRoomStore("r", { client: fx.client, meId: "me" });
    await until(() => store.loaded());
    expect(hints(store.messages())).toHaveLength(0);                          // idle (M-4126's wait, not this one)
    fx.set({ presence: "working", reported: true });
    expect(hints(store.messages())).toHaveLength(1);
    fx.set({ presence: "idle", reported: true });
    expect(hints(store.messages())).toHaveLength(0);
    fx.set({ presence: "working" });                                          // no state from its fleet
    expect(hints(store.messages())).toHaveLength(0);
    fx.set({ presence: "working", reported: true });
    fx.deliver();                                                             // ✓: handed over
    expect(store.messages().find((m: any) => m.text === "Question q").delivery).toBe("processing");
    expect(hints(store.messages())).toHaveLength(0);
    store.stop?.();
  });

  it("a question I send while my previous one is being answered gets the hint: its queued row is read after the send", async () => {
    const { createRoomStore } = await load();
    const handlers: any[] = [];
    let messages: any[] = [ask("p", "delivered"), row("p", { stage: "working", startedAt: 1 })];
    const client = {
      room: async () => ({ ok: true, room: { id: "r", kind: "direct", name: "Notes", agent: { exposureId: "notes", name: "Notes", owner: { name: "Owner" }, presence: "working", reported: true } }, me: { id: "me" }, members: [] }),
      roomMessages: async () => ({ ok: true, messages, more: false }),
      roomPins: async () => ({ ok: true, pins: [] }), markRoomRead: async () => ({ ok: true }),
      subscribeRooms: (h: any) => { handlers.push(h); return () => {}; },
      // The Hub stores it with its queued row; its answer (and the stream's copy) is the question alone.
      sendRoomMessage: async (_id: string, body: any) => { const q = { ...ask("q", "queued"), idempotencyKey: body.idempotencyKey };
        messages = [...messages, q, row("q", { stage: "queued", ahead: 1 })]; return { ok: true, message: q }; },
    };
    const store = createRoomStore("r", { client, meId: "me" });
    await until(() => store.loaded());
    await store.send("Question q");
    await until(() => hints(store.messages()).length === 1);
    expect(hints(store.messages())[0].roomMessage).toBe("q");
    store.stop?.();
  });

  it("a working → idle change missed while the stream was away is read again on reconnect", async () => {
    const { createRoomStore } = await load();
    const fx = fakeClient({ presence: "working", reported: true });
    const store = createRoomStore("r", { client: fx.client, meId: "me" });
    await until(() => store.loaded());
    expect(hints(store.messages())).toHaveLength(1);
    fx.missed({ presence: "idle", reported: true });
    fx.push("reconnected");
    await until(() => hints(store.messages()).length === 0);
    store.stop?.();
  });

  it("a reconnect publishes the recovered messages at once, even while its detail read is held (Prism #4776)", async () => {
    const { createRoomStore } = await load();
    const fx = fakeClient({ presence: "working", reported: true });
    const store = createRoomStore("r", { client: fx.client, meId: "me" });
    await until(() => store.loaded());
    const missed = { id: "m-missed", roomId: "r", at: 3, author: agent, text: "Missed while away", mentions: [] };
    fx.page([...busy(), missed]);
    fx.hold();
    fx.push("reconnected");
    await until(() => fx.held() > 0);
    await until(() => store.messages().some((m: any) => m.text === "Missed while away"));
    fx.release();
    store.stop?.();
  });

  it("my previous question cancelled while I was away: the page drops its working row, and no hint claims it (Prism #4776)", async () => {
    const { createRoomStore } = await load();
    const fx = fakeClient({ presence: "working", reported: true });
    const store = createRoomStore("r", { client: fx.client, meId: "me" });
    await until(() => store.loaded());
    expect(hints(store.messages())).toHaveLength(1);
    // Cancelled; someone else's question is now first, so mine still counts one ahead. The page has no row for "p".
    fx.page([ask("p", "cancelled"), ask("q", "queued"), row("q", { stage: "queued", ahead: 1 })]);
    fx.push("reconnected");
    await until(() => !store.raw().some((m: any) => m.id === "p:answer"));
    expect(hints(store.messages())).toHaveLength(0);
    store.stop?.();
  });

  it("my previous question cancelled on the stream, its working row still held: no hint", async () => {
    const { createRoomStore } = await load();
    const fx = fakeClient({ presence: "working", reported: true });
    const store = createRoomStore("r", { client: fx.client, meId: "me" });
    await until(() => store.loaded());
    expect(hints(store.messages())).toHaveLength(1);
    fx.push("message.updated", { roomId: "r", message: ask("p", "cancelled") });
    expect(store.raw().some((m: any) => m.id === "p:answer" && m.stage === "working")).toBe(true);   // the row the stream left
    expect(hints(store.messages())).toHaveLength(0);
    store.stop?.();
  });

  it("a reconnect's detail read does not undo a newer detail read applied while it was out", async () => {
    const { createRoomStore } = await load();
    const fx = fakeClient({ presence: "idle", reported: true });
    const store = createRoomStore("r", { client: fx.client, meId: "me" });
    await until(() => store.loaded());
    fx.holdNext();
    fx.push("reconnected");                                                   // its room GET answers idle, later
    await until(() => fx.held() > 0);
    fx.missed({ presence: "working", reported: true });
    fx.push("member.changed", { roomId: "r" });                               // the room read again: working, applied
    await until(() => hints(store.messages()).length === 1);
    fx.release();
    await new Promise((r) => setTimeout(r, 30));
    expect(hints(store.messages()), "the newer read stands").toHaveLength(1);
    store.stop?.();
  });

  it("two catch-ups' detail reads answered in request order: the later one (idle) stands (Prism #4776)", async () => {
    const { createRoomStore } = await load();
    const fx = fakeClient({ presence: "working", reported: true });
    const store = createRoomStore("r", { client: fx.client, meId: "me" });
    await until(() => store.loaded());
    fx.hold();
    fx.push("reconnected");                                                   // asked while working
    await until(() => fx.held() === 1);
    await new Promise((r) => setTimeout(r, 10));                              // its page read is done: the next is a new catch-up
    fx.missed({ presence: "idle", reported: true });
    fx.push("reconnected");                                                   // asked once idle
    await until(() => fx.held() === 2);
    fx.release();                                                             // answered in the order asked
    await until(() => hints(store.messages()).length === 0);
    await new Promise((r) => setTimeout(r, 20));
    expect(hints(store.messages())).toHaveLength(0);
    store.stop?.();
  });

  it("a catch-up whose message read fails still applies its detail read (idle: no hint) (Prism #4776)", async () => {
    const { createRoomStore } = await load();
    const fx = fakeClient({ presence: "working", reported: true });
    const store = createRoomStore("r", { client: fx.client, meId: "me" });
    await until(() => store.loaded());
    expect(hints(store.messages())).toHaveLength(1);
    fx.missed({ presence: "idle", reported: true });
    fx.failPages();
    fx.push("reconnected");
    await until(() => hints(store.messages()).length === 0);
    store.stop?.();
  });

  it("a reconnect's detail read does not undo a newer room.changed that came while it was out", async () => {
    const { createRoomStore } = await load();
    const fx = fakeClient({ presence: "idle", reported: true });
    const store = createRoomStore("r", { client: fx.client, meId: "me" });
    await until(() => store.loaded());
    fx.hold();
    fx.push("reconnected");                                                   // its room GET answers idle, later
    await until(() => fx.held() > 0);
    fx.set({ presence: "working", reported: true });                         // newer, on the stream
    expect(hints(store.messages())).toHaveLength(1);
    fx.release();
    await new Promise((r) => setTimeout(r, 30));
    expect(hints(store.messages()), "the live state stands").toHaveLength(1);
    store.stop?.();
  });

  it("in a group room the same catch-up keeps a member's newer presence.changed", async () => {
    const { createRoomStore } = await load();
    const held: Array<() => void> = [], handlers: any[] = [];
    let presence = "working", holding = false;
    const detail = () => ({ ok: true, room: { id: "g", kind: "group", name: "Team" }, me: { id: "me" }, members: [{ id: "notes", kind: "agent", name: "Notes", presence }] });
    const client = {
      room: async () => { const answer = detail(); return holding ? new Promise((done) => held.push(() => done(answer))) : answer; },
      roomMessages: async () => ({ ok: true, messages: [], more: false }), roomPins: async () => ({ ok: true, pins: [] }), markRoomRead: async () => ({ ok: true }),
      subscribeRooms: (h: any) => { handlers.push(h); return () => {}; },
    };
    const store = createRoomStore("g", { client, meId: "me" });
    await until(() => store.loaded());
    holding = true;
    for (const h of handlers) h.reconnected?.();                                  // its detail read answers "working", later
    await until(() => held.length > 0);
    presence = "idle";
    for (const h of handlers) h["presence.changed"]?.({ roomId: "g", memberId: "notes", presence: "idle" });
    held.splice(0).forEach((go) => go());
    await new Promise((r) => setTimeout(r, 30));
    expect(store.detail().members[0].presence).toBe("idle");
    store.stop?.();
  });
});
