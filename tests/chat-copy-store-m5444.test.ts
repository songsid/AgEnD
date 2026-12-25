/**
 * M-5444 PR 3: the copy itself. What is written, that nothing of it can be read from outside, and the two rules that end it. The browser's database is a
 * plain in-memory one with the same steps (openIndexedDb is exercised in a real browser by scripts/manual/smoke/smoke-m5444-chat-copy.mts).
 */
import { describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
// @ts-expect-error product UI
import { COPY, keepable, lockOf, openChatCopy, revOf, takeChatCopyMark, toKeep } from "../src/ui/shared/chat-copy.js";

const NOW = Date.parse("2026-12-24T08:00:00Z"), DAY = 86_400_000;
const sign = () => ({ on: true, key: randomBytes(32).toString("base64"), mark: randomBytes(8).toString("hex") });
/** The database's steps, in memory; `raw` is what a program that reads the browser's files would see. */
function memory() {
  const raw = { meta: new Map<string, any>(), chats: new Map<string, any>() }, at = (s: string) => (s === "meta" ? raw.meta : raw.chats), owner = (m: string) => raw.meta.get("mark") === m;
  return { raw, claim: async (m: string) => { const same = owner(m); if (!same) { raw.meta.clear(); raw.chats.clear(); raw.meta.set("mark", m); } return same; }, get: async (s: string, id: string) => at(s).get(id),
    owned: async (m: string, change: Array<[string, string, unknown]>, rev: string) => { if (!owner(m)) return false; if (revOf(raw.meta.get("list")) !== rev) return "changed"; for (const [s, id, v] of change) { if (v === undefined) at(s).delete(id); else at(s).set(id, v); } return true; },
    wipe: async (m: string) => { if (!owner(m)) return false; raw.meta.delete("list"); raw.chats.clear(); return true; }, close() {} };
}
const msg = (id: number, more: Record<string, unknown> = {}) => ({ boot: "b0", id, instance: "atlas", role: id % 2 ? "user" : "agent", sender: id % 2 ? "Han" : "atlas", text: `message ${id}`, ts: new Date(NOW - 60_000).toISOString(), ...more });
const open = (marked: any, store: any, now = () => NOW) => openChatCopy(marked, { store, now }) as Promise<any>;
/** Everything the database holds, as text: names, keys and bytes. */
const seen = (store: ReturnType<typeof memory>) => [...store.raw.meta, ...store.raw.chats].map(([k, v]) => k + (typeof v === "string" ? v : Buffer.from(v.iv).toString("latin1") + Buffer.from(v.data).toString("latin1"))).join("\n");

describe("what is kept", () => {
  it("text of people and agents, and messages between agents; never AgEnD's own, an approval, a request for a secret, or an empty one", () => {
    expect(keepable(msg(1, { attachments: [{}, {}], buttons: { id: "x" }, delivery: "delivered", from: "discord:1", messageId: "m", previews: [1], reactions: ["x"] }))).toEqual({ boot: "b0", id: 1, role: "user", sender: "Han", text: "message 1", ts: expect.any(String), files: 2 });
    expect(keepable(msg(2, { role: "status", crossInstance: true, links: [{ start: 0 }] }))).toMatchObject({ role: "status", crossInstance: true, links: [{ start: 0 }] });
    for (const no of [msg(1, { role: "status", sender: "AgEnD", text: "Your sign-in code is ABCD-EFGH" }), msg(2, { contactTicket: { id: 1 } }), msg(2, { secretRequest: { id: "s" } }), msg(2, { text: "" }), msg(2, { boot: 7 }), null]) expect(keepable(no)).toBeNull();
  });
  it("M-5573: where a person's message stands and its mark, each of its own kind; never the id it could be sent or resent with", () => {
    const at = new Date(NOW - 30_000).toISOString(), marks = (more: any, id = 1) => { const { boot: _b, id: _i, role: _r, sender: _s, text: _t, ts: _ts, ...rest } = keepable(msg(id, { messageId: "web-1", from: "discord:1", ...more })) as any; return rest; };
    expect(marks({ sentAt: at, delivery: "delivered" })).toEqual({ sentAt: at }); expect(marks({ delivery: "queued" })).toEqual({ delivery: "queued" });
    for (const steer of ["added", "interrupted", "sent", "unsupported", "refused", "held", "held_unverified"]) expect(marks({ steer, delivery: "processing", sentAt: at })).toEqual({ steer, delivery: "processing", sentAt: at });
    expect(marks({ steer: "constructor", delivery: "failed", sentAt: "soon" })).toEqual({}); expect(marks({ steer: ["added"], delivery: { queued: 1 }, sentAt: 7 })).toEqual({}); expect(marks({ steer: "added", delivery: "failed" })).toEqual({ steer: "added" });
    expect(marks({ steer: "added", delivery: "queued", sentAt: at }, 2)).toEqual({});                         // an agent's own message has none of these
  });
  it("the newest 50, no older than 7 days, 256 KiB a chat, oldest first", () => {
    const many = Array.from({ length: 80 }, (_, i) => msg(i)); expect(toKeep(many, NOW).map((m: any) => m.id)).toEqual(many.slice(30).map((m) => m.id));
    expect(toKeep([msg(1, { ts: new Date(NOW - 8 * DAY).toISOString() }), msg(2)], NOW).map((m: any) => m.id)).toEqual([2]);
    const big = Array.from({ length: 5 }, (_, i) => msg(i, { text: "字".repeat(30_000) })); const kept = toKeep(big, NOW); expect(kept.map((m: any) => m.id)).toEqual([3, 4]); expect(Buffer.byteLength(JSON.stringify(kept))).toBeLessThanOrEqual(COPY.chatBytes);
  });
});

describe("the lock", () => {
  it("what was written comes back for the same sign-in; from outside there is no text, name, time or key to see", async () => {
    const s = sign(), store = memory(), c = await open(s, store); await c.write("atlas-secret-name", [msg(1), msg(2)]);
    expect(await c.read("atlas-secret-name")).toEqual({ saved: NOW, below: null, messages: [msg(1), msg(2)].map(keepable) }); await c.write("atlas-secret-name", [msg(1), msg(2)], { px: 141, width: 390 }); expect(await c.read("atlas-secret-name")).toMatchObject({ below: { px: 141, width: 390 } }); expect(await (await open(s, store)).read("atlas-secret-name")).toMatchObject({ saved: NOW });
    const all = seen(store); for (const v of ["message 1", "atlas", "Han", "2026-12", String(NOW), s.key, Buffer.from(s.key, "base64").toString("latin1"), Buffer.from(s.key, "base64").toString("hex")]) expect(all).not.toContain(v);
    expect([...store.raw.meta.keys()].sort()).toEqual(["list", "mark"]); expect([...store.raw.chats.keys()]).toEqual([expect.stringMatching(/^[0-9a-f]{64}$/)]);
  });
  it("every write uses a new random value, and a record opens only in its own place", async () => {
    const s = sign(), store = memory(), c = await open(s, store); await c.write("a", [msg(1)]); const first = [...store.raw.chats.values()][0]; await c.write("a", [msg(1)]); const again = [...store.raw.chats.values()][0];
    expect(Buffer.from(again.iv)).not.toEqual(Buffer.from(first.iv)); await c.write("b", [msg(2)]); const [x, y] = [...store.raw.chats.keys()], v = store.raw.chats.get(x); store.raw.chats.set(x, store.raw.chats.get(y)); store.raw.chats.set(y, v);
    expect([await c.read("a"), await c.read("b")]).toEqual([null, null]); expect(store.raw.chats.size).toBe(0);                 // and what doesn't open is deleted
  });
  it("the page's key is taken off the page, and an incomplete or 'off' mark gives none", async () => {
    const s = sign(), body: any = { dataset: { chatCopy: "on", chatCopyKey: s.key, chatCopyMark: s.mark, mode: "full" } }; expect(takeChatCopyMark(body)).toEqual(s); expect(body.dataset).toEqual({ mode: "full" });
    expect([takeChatCopyMark({ dataset: { chatCopy: "off" } }), takeChatCopyMark({ dataset: {} }), takeChatCopyMark({ dataset: { chatCopy: "on", chatCopyKey: s.key } })]).toEqual([{ off: true }, null, null]);
    const store = memory(); for (const bad of [null, { off: true }, { ...s, key: "c2hvcnQ=" }, { ...s, key: "%" }]) expect(await open(bad, store)).toBeNull(); expect(store.raw.meta.size).toBe(0);
  });
});

describe("when it goes", () => {
  it("another sign-in finds nothing, and an old tab can neither write into the new one's copy nor delete it", async () => {
    const store = memory(), before = await open(sign(), store); await before.write("atlas", [msg(1)]); const after = await open(sign(), store); expect(store.raw.chats.size).toBe(0); expect(await after.read("atlas")).toBeNull();
    await after.write("atlas", [msg(3)]); const was = seen(store); await before.write("atlas", [msg(5)]); await before.only(new Set()); expect(await before.read("atlas")).toBeNull(); expect(before.closed).toBe(true); expect(seen(store)).toBe(was);
    expect((await after.read("atlas")).messages.map((m: any) => m.id)).toEqual([3]);
  });
  it("M-5491: the chat's head is kept and given back, inside the encryption like the names; a copy without one has none", async () => {
    const s = sign(), store = memory(), c = await open(s, store), head = { name: "atlas", display_name: "Atlas the Secret", model: "opus" };
    await c.write("atlas", [msg(1)], null, head); await c.write("plain", [msg(2)]);
    expect([(await c.read("atlas")).head, "head" in (await c.read("plain"))]).toEqual([head, false]);
    const raw = [...store.raw.chats.values(), ...store.raw.meta.values()].map((v: any) => (typeof v === "string" ? v : Buffer.from(v.data).toString("latin1"))).join(""); expect(raw).not.toContain("Atlas the Secret");
  });
  it("a list that doesn't open: all of it goes; one chat that doesn't: that chat", async () => {
    const s = sign(), store = memory(); let c = await open(s, store); await c.write("a", [msg(1)]); await c.write("b", [msg(2)]);
    const a = [...store.raw.chats.keys()][0]!; store.raw.chats.set(a, { iv: new Uint8Array(12), data: new ArrayBuffer(40) }); expect(await c.read("a")).toBeNull(); expect((await c.read("b")).messages).toHaveLength(1); expect(store.raw.chats.size).toBe(1);
    store.raw.meta.set("list", { iv: new Uint8Array(12), data: new ArrayBuffer(40) }); c = await open(s, store); expect(await c.read("b")).toBeNull(); expect([store.raw.chats.size, store.raw.meta.has("list")]).toEqual([0, false]);
  });
  it("older than 7 days, an agent that is gone, nothing left to keep, and the 11th chat: gone", async () => {
    let now = NOW; const store = memory(), c = await open(sign(), store, () => now); for (let i = 0; i < 11; i++) { now += 1; await c.write(`agent${i}`, [msg(i)]); }
    expect(store.raw.chats.size).toBe(COPY.chats); expect(await c.read("agent0")).toBeNull(); expect(await c.read("agent10")).not.toBeNull();
    await c.only(new Set(["agent9", "agent10"])); expect(store.raw.chats.size).toBe(2); await c.write("agent9", [msg(1, { role: "status" })]); expect(await c.read("agent9")).toBeNull(); expect(store.raw.chats.size).toBe(1);
    now += 7 * DAY + 1; expect(await c.read("agent10")).toBeNull(); expect(store.raw.chats.size).toBe(0);
  });
  it("two writes at once both count, and a database that fails is no copy, never an error", async () => {
    const store = memory(), c = await open(sign(), store); await Promise.all([c.write("a", [msg(1)]), c.write("b", [msg(2)]), c.write("c", [msg(3)])]); for (const n of ["a", "b", "c"]) expect(await c.read(n)).not.toBeNull();
    c.close(); expect(await c.read("a")).toBeNull(); expect(await c.write("a", [msg(1)])).toBeNull();
    const bad = { ...memory(), owned: async () => { throw new Error("full"); } }, d = await open(sign(), bad); expect(await d.write("a", [msg(1)])).toBeNull(); expect(await d.read("a")).toBeNull();
    expect(await open(sign(), { claim: async () => { throw new Error("refused"); } })).toBeNull();
  });
});

it("opens with the lock alone, again and again, and nothing in the lock gives the key back; without one there is no copy", async () => {
  const s = sign(), store = memory(), lock = await lockOf(s), held = { on: true, mark: s.mark, lock: Promise.resolve(lock) }, a = await open(held, store); await a.write("x", [msg(1)]); expect(await (await open(held, store)).read("x")).not.toBeNull(); expect(await (await open(s, store)).read("x")).not.toBeNull();
  expect(Object.values(lock).every((v) => typeof v === "function")).toBe(true); expect(JSON.stringify(lock)).toBe("{}"); expect(await open({ on: true, mark: s.mark, lock: Promise.resolve(null) }, store)).toBeNull();
});

describe("7 days, also for a chat nobody opens again", () => {
  const recent = (now: number, id: number) => msg(id, { ts: new Date(now - 1_000).toISOString() });
  it("goes when the copy is opened, when another chat is written, when the agents are known, and when the page is looked at again", async () => {
    for (const how of ["open", "write", "only", "prune"] as const) {
      let now = NOW; const s = sign(), store = memory(), a = await open(s, store, () => now); await a.write("left", [msg(1)]); now += 4 * DAY; await a.write("later", [recent(now, 2)]); now += 3 * DAY + 1_000; expect(store.raw.chats.size).toBe(2);
      const c = how === "open" ? await open(s, store, () => now) : a; if (how === "write") await c.write("new", [recent(now, 3)]); if (how === "only") await c.only(new Set(["left", "later"])); if (how === "prune") await c.prune(); await c.read("later");
      expect(store.raw.chats.size, how).toBe(how === "write" ? 2 : 1); expect(await c.read("left"), how).toBeNull(); expect(await c.read("later"), how).not.toBeNull();
    }
  });
  it("nothing is touched before that", async () => {
    let now = NOW; const s = sign(), store = memory(), a = await open(s, store, () => now); await a.write("x", [msg(1)]); const was = seen(store); now += 7 * DAY; await a.prune(); await (await open(s, store, () => now)).prune(); expect(seen(store)).toBe(was);
  });
});

describe("two tabs of one sign-in", () => {
  const names = (l: Array<{ name: string }>) => l.map((x) => x.name).sort();
  /** What is there in truth: every record belongs to a chat on the list, and the other way round. */
  const whole = async (s: any, store: ReturnType<typeof memory>, want: string[]) => { const c = await open(s, store), got: string[] = []; for (const n of want) if (await c.read(n)) got.push(n); expect(got).toEqual(want); expect(store.raw.chats.size).toBe(want.length); };
  it("each writes another chat at the same moment: both are kept, whichever comes first", async () => {
    const s = sign(), store = memory(), a = await open(s, store), b = await open(s, store);
    for (let i = 0; i < 5; i++) await Promise.all([a.write(`a${i}`, [msg(1)]), b.write(`b${i}`, [msg(2)])]);
    await whole(s, store, names([..."01234"].flatMap((i) => [{ name: `a${i}` }, { name: `b${i}` }])));
  });
  it("the cap of 10 and an agent that is gone count for both together; nothing is left behind that no list names", async () => {
    let now = NOW; const s = sign(), store = memory(), a = await open(s, store, () => now), b = await open(s, store, () => now);
    for (let i = 0; i < 8; i++) { now++; await Promise.all([a.write(`a${i}`, [msg(1)]), b.write(`b${i}`, [msg(2)])]); } expect(store.raw.chats.size).toBe(COPY.chats);
    await Promise.all([a.only(new Set(["a7", "b7", "b6"])), b.write("b9", [msg(3)])]); const c = await open(s, store, () => now); expect(await c.read("a7")).not.toBeNull(); expect(await c.read("a6")).toBeNull(); expect(store.raw.chats.size).toBeLessThanOrEqual(4); expect(await c.read("b9")).not.toBeNull();
  });
  it("one finds a chat too old while the other writes it anew: the new one stays; and a tab that never wins gives up", async () => {
    let now = NOW; const s = sign(), store = memory(), a = await open(s, store, () => now), b = await open(s, store, () => now); await a.write("x", [msg(1)]); now += 8 * DAY; const fresh = msg(5, { ts: new Date(now - 1_000).toISOString() });
    await Promise.all([a.read("x"), b.write("x", [fresh])]); expect((await (await open(s, store, () => now)).read("x"))?.messages.map((m: any) => m.id)).toEqual([5]);
    const busy = { ...store, owned: async () => "changed" }, c = await open(s, busy, () => now); expect(await c.write("y", [fresh])).toBeNull(); expect(c.closed).toBe(false);
  });
});
