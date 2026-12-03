/**
 * M-4127: in a Hub 1:1, my message waiting on ◷ while its agent reports a turn in progress says why, under it:
 * "Still answering your previous message; this one is next." / 「對方正在回覆上一則，回完就會收到」. It goes at ✓, and it
 * never shows while the agent is idle (that wait is M-4126) or when the agent's fleet reports no state at all.
 * The room view already carries the agent's state (`room.agent.presence` + `reported`), and the Hub pushes room.changed
 * when it changes (M-3596): no new server field.
 */
import { afterEach, describe, expect, it } from "vitest";
import { page } from "./helpers/app-harness.js";

const mounted: ReturnType<typeof page>[] = [];
afterEach(() => { for (const p of mounted.splice(0)) p.restore(); });

const EN = "Still answering your previous message; this one is next.", ZH = "對方正在回覆上一則，回完就會收到";
const me = { kind: "person", id: "me", name: "Reader" }, agent = { kind: "agent", id: "notes", name: "Notes" };
const ask = (id: string, receiptStage: string, author = me) => ({ id, roomId: "r", at: 1, author, text: `Question ${id}`, mentions: [], stage: "working", receiptStage });

async function load(lang = "en") {
  const p = page(); mounted.push(p);
  const { setLang } = await import("/assets/app-i18n.js"); setLang(lang, { store: false });
  return await import("/ui/js/hub-room-thread.js");
}
const hints = (view: any[], text = EN) => view.filter((x) => x.role === "status" && x.text === text);

describe("M-4127: toThreadMessages", () => {
  it("under my ◷ 1:1 message while the agent is busy, one line tied to it; gone at ✓ and ✓✓", async () => {
    const { toThreadMessages } = await load();
    const view = (messages: any[], agentBusy = true) => toThreadMessages(messages, { meId: "me", ids: new Map(), direct: true, agentBusy });
    const waiting = view([ask("q", "queued")]);
    expect(waiting[0].delivery).toBe("queued");
    expect(hints(waiting)).toHaveLength(1);
    expect(hints(waiting)[0]).toMatchObject({ progressOf: "q", bare: true, wrap: true });   // a phone shows it whole, never "… More"
    expect(waiting.indexOf(hints(waiting)[0])).toBe(1);                       // right under the message it is about
    expect(hints(view([ask("q", "delivered")]))).toHaveLength(0);             // ✓
    expect(hints(view([ask("q", "consumed")]))).toHaveLength(0);              // ✓✓
    expect(hints(view([ask("q", "failed")]))).toHaveLength(0);
    // Two waiting behind the same turn: both say so.
    expect(hints(view([ask("q1", "queued"), ask("q2", "queued")]))).toHaveLength(2);
  });

  it("never when the agent is not busy, for someone else's message, or in a group room", async () => {
    const { toThreadMessages } = await load();
    expect(hints(toThreadMessages([ask("q", "queued")], { meId: "me", ids: new Map(), direct: true, agentBusy: false }))).toHaveLength(0);
    expect(hints(toThreadMessages([ask("q", "queued")], { meId: "me", ids: new Map(), direct: true }))).toHaveLength(0);   // default: not busy
    expect(hints(toThreadMessages([ask("q", "queued", { ...me, id: "someone" })], { meId: "me", ids: new Map(), direct: true, agentBusy: true }))).toHaveLength(0);
    expect(hints(toThreadMessages([ask("q", "queued")], { meId: "me", ids: new Map(), direct: false, agentBusy: true }))).toHaveLength(0);
  });

  it("zh-TW words", async () => {
    const { toThreadMessages } = await load("zh-TW");
    expect(hints(toThreadMessages([ask("q", "queued")], { meId: "me", ids: new Map(), direct: true, agentBusy: true }), ZH)).toHaveLength(1);
  });
});

describe("M-4127: the room store follows the agent's reported state", () => {
  /** A 1:1 room's client: the room GET carries the agent's presence; `push(type, data)` is the Hub's stream. */
  function fakeClient(agentState: { presence: string; reported?: boolean }) {
    const handlers: any[] = [];
    let messages = [ask("q", "queued")];
    const room = () => ({ id: "r", kind: "direct", name: "Notes", agent: { exposureId: "notes", name: "Notes", owner: { name: "Owner" }, ...agentState } });
    const client = {
      room: async () => ({ ok: true, room: room(), me: { id: "me" }, members: [] }),
      roomMessages: async () => ({ ok: true, messages, more: false }),
      roomPins: async () => ({ ok: true, pins: [] }),
      markRoomRead: async () => ({ ok: true }),
      subscribeRooms: (h: any) => { handlers.push(h); return () => {}; },
    };
    const push = (type: string, data: any) => { for (const h of handlers) h[type]?.(data); };
    return { client, push, set: (next: typeof agentState) => { agentState = next; push("room.changed", { roomId: "r", room: room() }); },
      deliver: () => { messages = [ask("q", "delivered")]; push("message.updated", { roomId: "r", message: messages[0] }); } };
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
    fx.set({ presence: "idle", reported: true });                             // the turn ended before mine was taken
    expect(hints(store.messages())).toHaveLength(0);
    fx.set({ presence: "working", reported: true });
    fx.deliver();                                                             // ✓: handed over
    expect(store.messages()[0].delivery).toBe("processing");
    expect(hints(store.messages())).toHaveLength(0);
    store.stop?.();
  });

  it("an agent whose fleet reports no state never shows it, even as working", async () => {
    const { createRoomStore } = await load();
    const fx = fakeClient({ presence: "working" });
    const store = createRoomStore("r", { client: fx.client, meId: "me" });
    await until(() => store.loaded());
    expect(store.messages()[0].delivery).toBe("queued");
    expect(hints(store.messages())).toHaveLength(0);
    store.stop?.();
  });
});
