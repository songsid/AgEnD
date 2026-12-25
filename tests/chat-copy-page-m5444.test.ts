/**
 * M-5444 PR 3: the copy in the chat. It is there until the server's answer, says so, offers nothing to act on, and is replaced whole; the page writes only
 * what the server settled, and without a key it deletes instead. The copy itself (its lock, its end) is chat-copy-store-m5444.test.ts.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
// @ts-expect-error -- plain JS, no types
import { DB_NAME } from "../src/ui/shared/chat-copy.js";

const NOW = "2026-12-24T08:00:00.000Z";
let p: AppPage, i18n: any, app: any, chat: any, store: any, ChatCopyPref: any, waiting: Array<{ path: string; reply: (r: any) => void }> = [], copies: Record<string, any> = {};
const fetchFake = (url: string) => new Promise<any>((resolve, reject) => { const path = String(url).replace("http://127.0.0.1:19280", ""); waiting.push({ path, reply: (r) => (r.throws ? reject(new TypeError("Failed to fetch")) : resolve({ ok: true, status: 200, json: async () => r.body ?? {} })) }); });
const thaw = async (answer: (path: string) => any = () => ({})) => { const now = waiting; waiting = []; for (const w of now) w.reply(answer(w.path)); await settle(15); };
beforeAll(async () => {
  p = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } }); (globalThis as any).fetch = fetchFake;
  i18n = await import("/assets/app-i18n.js" as string); app = await import("/assets/app-store.js" as string); chat = await import("/ui/js/panel-chat.js" as string);
  ({ ChatCopyPref } = await import("/ui/js/settings-chat-copy.js" as string));   // here, with the page's own Preact: a group below loads its modules anew
  chat.boot({ stream: { on: () => () => {} }, boot: null, deps: { fetch: fetchFake, chatCopy: { read: async (n: string) => copies[n] ?? null } } }); store = chat.store;
});
beforeEach(() => { waiting = []; copies = {}; }); afterEach(async () => { await p.unmount(); i18n.setLang("en"); }); afterAll(() => { p.restore(); delete (globalThis as any).fetch; });
const q = (s: string) => p.root.querySelector(s) as any, text = () => p.root.textContent ?? "", keptLine = () => q(".kept-line")?.textContent.trim() ?? null;
const row = (instance: string, id: number, body: string, more = {}) => ({ instance, boot: "b0", id, role: id % 2 ? "user" : "agent", sender: id % 2 ? "Han" : instance, text: body, ts: NOW, ...more });
const saved = (...m: any[]) => ({ saved: Date.parse(NOW), messages: m.map(({ instance: _i, ...k }) => k) });
const history = (messages: unknown[]) => (path: string) => (path.startsWith("/ui/history?") ? { body: { messages } } : {});
const open = async (name: string) => { app.applyStatus({ uptime: 1, connections: 0, instances: [{ name, status: "running", state: "idle", execution_state: "idle" }] }); await p.mount(h(chat.ChatPanel, { route: { panel: "chat", instance: name }, navKey: `chat:${name}|1|${i18n.lang()}` })); await settle(10); };

describe("a kept chat", () => {
  for (const [lang, name, updating] of [["en", "ann", /^Saved copy from .+ · updating…$/], ["zh-TW", "bob", /^.+ 存下的內容 · 更新中…$/]] as const)
    it(`${lang}: is on screen before any answer and says what it is; the answer replaces it whole`, async () => {
      i18n.setLang(lang); copies[name] = saved(row(name, 1, "kept question"), row(name, 2, "kept answer, later removed")); await open(name);
      expect([text().includes("kept question"), text().includes("later removed"), q(".p-chat .sk-say"), store.historyState(name)]).toEqual([true, true, null, "kept"]); expect(keptLine()).toMatch(updating);
      await thaw(history([row(name, 1, "kept question"), row(name, 4, "new answer")]));
      expect([text().includes("later removed"), text().includes("new answer"), keptLine(), store.historyState(name)]).toEqual([false, true, null, ""]); expect(store.state.msgs[name].some((m: any) => m.kept)).toBe(false);
    });
  it("offers nothing to act on until then: no reply, no copy button, no older pages, nothing to write back", async () => {
    copies.cat = saved(row("cat", 1, "q"), row("cat", 2, "a", { files: 2 }), row("cat", 4, "b", { files: 1 })); await open("cat");
    expect(p.root.querySelectorAll('.p-chat .msg [data-act="reply"], .p-chat .msg [data-act="copyMsg"]')).toHaveLength(0); expect(p.root.querySelectorAll(".p-chat .msg")).toHaveLength(3); expect(text()).toContain("2 files not kept in this browser"); expect(text()).toContain("1 file not kept in this browser");
    expect(store.settledMessages("cat")).toBeNull(); expect(await store.loadOlder("cat")).toBe(false); expect(waiting.some((w) => w.path.includes("/older"))).toBe(false);
    await thaw(history([row("cat", 1, "q"), row("cat", 2, "a")])); expect(p.root.querySelectorAll('.p-chat .msg [data-act="reply"]').length).toBeGreaterThan(0); expect(store.settledMessages("cat")).toHaveLength(2);
  });
  it("a quote in it is there to read only, also after the read failed; from the server it shows that message again. Files not kept are a note, not the agent's words", async () => {
    const quoting = (more = {}) => row("oda", 2, "an answer", { replyTo: { boot: "b0", id: 1, sender: "Han", role: "user", text: "the question" }, ...more }); copies.oda = saved(quoting({ files: 2 })); await open("oda");
    const still = () => { const e = q(".p-chat .msg-quote"); expect([e.tagName, e.textContent.includes("the question"), p.root.querySelectorAll('.p-chat [data-act="jumpQuote"]').length]).toEqual(["DIV", true, 0]); }; still();
    expect(q(".p-chat .kept-note").textContent).toBe("2 files not kept in this browser"); expect(q(".p-chat .msg .md").textContent).not.toContain("not kept"); await thaw((path) => (path.startsWith("/ui/history?") ? { throws: true } : {})); expect(store.historyState("oda")).toBe("keptFailed"); still();
    q(".kept-line button").click(); await settle(5); await thaw(history([row("oda", 1, "the question"), quoting()])); expect(q('.p-chat [data-act="jumpQuote"]')?.tagName).toBe("BUTTON"); expect(q(".p-chat .kept-note")).toBeNull();
  });
  it("one from yesterday says so in the middle of its sentence", async () => {
    copies.pia = { ...saved(row("pia", 1, "old")), saved: Date.now() - 86_400_000 }; await open("pia"); expect(keptLine()).toMatch(/^Saved copy from yesterday \d/);
  });
  it("the server can't be reached: the copy stays, says so, and Try again asks once more", async () => {
    copies.dan = saved(row("dan", 1, "still here")); await open("dan"); await thaw((path) => (path.startsWith("/ui/history?") ? { throws: true } : {}));
    expect([text().includes("still here"), store.historyState("dan")]).toEqual([true, "keptFailed"]); expect(keptLine()).toMatch(/couldn't update.*Try again$/); q(".kept-line button").click(); await settle(5); expect(keptLine()).toMatch(/updating…$/);
    await thaw(history([row("dan", 1, "still here")])); expect([keptLine(), store.historyState("dan")]).toEqual([null, ""]);
  });
  it("a page just opened, before the server has said which agents there are: the copy is there all the same, and the chat goes on with the same list", async () => {
    app.appStore.set({ ready: false, instances: [] }); copies.ivy = saved(row("ivy", 1, "kept question"), row("ivy", 2, "kept answer"));
    const panel = () => h(chat.ChatPanel, { route: { panel: "chat", instance: "ivy" }, navKey: `chat:ivy|1|${i18n.lang()}` }); await p.mount(panel()); await settle(10);
    expect([text().includes("kept answer"), q(".p-chat .sk-say"), q(".p-chat textarea")]).toEqual([true, null, null]); expect(keptLine()).toMatch(/updating…$/); expect(waiting.some((w) => w.path.startsWith("/ui/history?"))).toBe(false);
    const list = q(".p-chat .thread"), shown = q('.p-chat .msg[data-key="b0-2"]'); expect([!!list, !!shown]).toEqual([true, true]); app.applyStatus({ uptime: 1, connections: 0, instances: [{ name: "ivy", status: "running", state: "idle", execution_state: "idle" }] }); await settle(10);
    expect([q(".p-chat .thread") === list, q('.p-chat .msg[data-key="b0-2"]') === shown], "handed over, not drawn again, however soon the answer came").toEqual([true, true]); expect(q(".p-chat textarea")).not.toBeNull(); expect(keptLine()).toMatch(/updating…$/); await thaw(history([row("ivy", 2, "kept answer"), row("ivy", 4, "new answer")])); expect([text().includes("new answer"), text().includes("kept question"), keptLine()]).toEqual([true, false, null]);
  });
  it("keeps the room the chat had under its messages, on a page as wide as then; otherwise the usual", async () => {
    const g = globalThis as any, width = g.innerWidth, height = g.innerHeight; g.innerWidth = 390; g.innerHeight = 844;
    try {
      for (const [name, below, want] of [["kim", { px: 141, width: 390 }, "141px"], ["lee", { px: 141, width: 1366 }, ""], ["max", { px: 700, width: 390 }, ""], ["ned", null, ""]] as const) {
        app.appStore.set({ ready: false, instances: [] }); copies[name] = { ...saved(row(name, 1, "kept")), below }; await p.mount(h(chat.ChatPanel, { route: { panel: "chat", instance: name }, navKey: `chat:${name}|1|en` })); await settle(10);
        expect(q(".kept-room")?.style.height || "", name).toBe(want); await p.unmount();
      }
    } finally { g.innerWidth = width; g.innerHeight = height; }
  });
  it("the same with no copy: the loading lines, as before", async () => {
    app.appStore.set({ ready: false, instances: [] }); await p.mount(h(chat.ChatPanel, { route: { panel: "chat", instance: "jon" }, navKey: `chat:jon|1|${i18n.lang()}` })); await settle(10); expect(q(".p-chat .sk-say")).not.toBeNull(); expect(q(".p-chat .msg")).toBeNull();
  });
  it("never beside or instead of the server's: a copy that comes late, or after a live message, is not shown; an empty answer empties the chat", async () => {
    let give!: (v: any) => void; copies.eve = new Promise((r) => { give = r; }); await open("eve"); await thaw(history([row("eve", 5, "real")])); give(saved(row("eve", 1, "too late"))); await settle(10); expect([text().includes("too late"), text().includes("real")]).toEqual([false, true]);
    let later!: (v: any) => void; copies.fay = new Promise((r) => { later = r; }); await open("fay"); store.ingest(row("fay", 9, "just now")); later(saved(row("fay", 1, "older copy"))); await settle(10); expect([text().includes("older copy"), text().includes("just now")]).toEqual([false, true]);
    copies.gus = saved(row("gus", 1, "gone on the server")); await open("gus"); await thaw(history([])); expect(text()).not.toContain("gone on the server"); expect(q(".p-chat .empty")).not.toBeNull();
  });
  it("a live message meanwhile stays through the change", async () => {
    copies.hal = saved(row("hal", 1, "kept")); await open("hal"); store.ingest(row("hal", 9, "just now")); await settle(10); expect([text().includes("kept"), text().includes("just now")]).toEqual([true, true]);
    await thaw(history([row("hal", 1, "kept")])); expect([text().includes("just now"), store.state.msgs.hal.map((m: any) => m.id)]).toEqual([true, [1, 9]]);
  });
});

describe("the page's side", () => {
  let keep: any, idb: { dropped: number }, end: () => void; const g = globalThis as any;
  beforeEach(async () => { vi.resetModules(); idb = { dropped: 0 }; g.indexedDB = { deleteDatabase: () => { idb.dropped++; const r: any = {}; queueMicrotask(() => r.onsuccess?.()); return r; }, open: () => { throw new Error("not here"); } }; g.AgendAuth = { onSessionEnd: (fn: () => void) => { end = fn; } }; keep = await import("/ui/js/chat-copy-keep.js" as string); });
  afterEach(() => { delete g.indexedDB; delete g.AgendAuth; });
  const body = (d: Record<string, string>) => ({ dataset: d }) as any;
  it("without a key, or turned off: whatever copy is here is deleted, and nothing is read", async () => {
    for (const d of [{}, { chatCopy: "off" }] as Array<Record<string, string>>) { const before = idb.dropped, s = keep.startChatCopy(body(d)); await settle(5); expect(idb.dropped).toBe(before + 1); expect(await s.read("a")).toBeNull(); }
  });
  it("with one: the key leaves the page, a database that refuses is no copy, and the end of the sign-in deletes it", async () => {
    const d: any = { chatCopy: "on", chatCopyKey: Buffer.alloc(32, 7).toString("base64"), chatCopyMark: "0123456789abcdef" }, s = keep.startChatCopy(body(d)); expect(d).toEqual({}); await settle(5); expect([idb.dropped, await s.read("a")]).toEqual([0, null]);
    end(); await settle(5); expect(idb.dropped).toBe(1);
  });
  it("the pages that load none of this delete the same database by its name", () => {
    for (const f of ["app.js", "signin.js"]) expect(readFileSync(`src/ui/shared/${f}`, "utf8")).toContain(`deleteDatabase("${DB_NAME}")`);
  });
  it("how the last chat looked is kept only where the copy is, and goes with it (M-5491)", async () => {
    const key = "agend_first_look", store = new Map<string, string>(), was = g.localStorage; g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
    const on = () => ({ chatCopy: "on", chatCopyKey: Buffer.alloc(32, 7).toString("base64"), chatCopyMark: "0123456789abcdef" });
    try {
      for (const d of [{}, { chatCopy: "off" }] as Array<Record<string, string>>) { store.set(key, "x"); keep.startChatCopy(body(d)); expect(store.has(key), JSON.stringify(d)).toBe(false); }
      store.set(key, "x"); keep.startChatCopy(body(on())); expect(store.has(key)).toBe(true); await keep.deleteChatCopyNow(); expect(store.has(key)).toBe(false);
      store.set(key, "x"); keep.startChatCopy(body(on())); expect(store.has(key)).toBe(true); end(); expect(store.has(key)).toBe(false);
    } finally { g.localStorage = was; }
  });
  it("and how the last chat looked goes in the same places, for a session that ended without a sign-out (M-5491)", () => {
    const key = /const KEY = "([^"]+)"/.exec(readFileSync("src/ui/shared/first-look.js", "utf8"))![1]!, at = (f: string) => readFileSync(`src/ui/shared/${f}`, "utf8").split("\n").filter((l) => l.includes(`localStorage.removeItem("${key}")`));
    expect(at("signin.js")).toEqual([expect.stringContaining("if (r.status === 401)")]); expect(at("app.js")).toEqual([expect.stringContaining('if (mode !== "full")')]);
  });
  it("deleted is deleted: what was still to be written before it is not written after", async () => {
    vi.useFakeTimers(); try {
      const subs: Array<(n: string, k: string) => void> = [], rows = [row("a", 1, "x")], reads = vi.fn(() => rows), fresh = await import("/assets/app-store.js" as string); fresh.applyStatus({ uptime: 1, connections: 0, instances: [{ name: "a", status: "running", state: "idle", execution_state: "idle" }] });
      keep.startChatCopy(body({ chatCopy: "on", chatCopyKey: Buffer.alloc(32, 7).toString("base64"), chatCopyMark: "0123456789abcdef" })); keep.keepChats({ subscribe: (f: any) => { subs.push(f); }, settledMessages: reads }); const said = () => { for (const f of subs) f("a", "msgs"); };
      said(); reads.mockClear(); await vi.advanceTimersByTimeAsync(2_000); const gone = keep.deleteChatCopyNow(); await vi.advanceTimersByTimeAsync(10); await gone; await vi.advanceTimersByTimeAsync(10_000); expect(reads).not.toHaveBeenCalled(); expect(idb.dropped).toBeGreaterThan(0);
      said(); reads.mockClear(); await vi.advanceTimersByTimeAsync(4_000); expect(reads).toHaveBeenCalled();                                          // the next change is kept again
    } finally { vi.useRealTimers(); }
  });
  it("the page keeps the lock, not the key's text", () => {
    const src = readFileSync("src/ui/chat-copy-keep.js", "utf8"); expect(src.match(/marked = (?!locked\(|null|\{ off: true \})/g)).toBeNull(); expect(src.match(/marked = locked\(/g)).toHaveLength(2); expect(src).toContain("({ on: true, mark: m.mark, lock:".slice(1));
  });
  it("turning it off deletes first, also when the server can't be reached", async () => {
    keep.startChatCopy(body({ chatCopy: "on", chatCopyKey: Buffer.alloc(32, 7).toString("base64"), chatCopyMark: "0123456789abcdef" })); await settle(5); const was = g.fetch; g.fetch = async () => { throw new TypeError("offline"); };
    try { expect(await keep.chooseChatCopy(false)).toBeNull(); expect(idb.dropped).toBe(1); } finally { g.fetch = was; }
  });
});

describe("Lumen's look (#5882)", () => {
  const css = readFileSync("src/ui/shared/app.css", "utf8"), rule = (sel: string) => css.split("\n").find((l) => l.startsWith(`${sel} {`)) ?? "";
  it("the line at the top stands on its own ground with an edge, so a message under it reads as scrolled away; a kept file's note is small and muted", () => {
    expect(rule(".kept-line")).toMatch(/position: sticky;.*background: var\(--bg\);.*border-bottom: 1px solid var\(--border\);/); expect(rule(".kept-note")).toMatch(/font-size: var\(--fs-xs\);.*color: var\(--text-3\);/);
  });
  it("in Preferences the label breaks evenly, and the help is one text without gaps between its sentences", () => {
    expect(rule(".p-settings .s-pref-chat-copy > span")).toContain("text-wrap: balance"); i18n.setLang("zh-TW"); expect(i18n.t("chatCopy.keepHelp")).toMatch(/。/); expect(i18n.t("chatCopy.keepHelp")).not.toMatch(/。\s/); i18n.setLang("en");
    expect(readFileSync("src/ui/settings-chat-copy.js", "utf8")).toContain('<small>${t("chatCopy.keepHelp")}</small>');
  });
});

describe("the switch in Preferences", () => {
  const g = globalThis as any; let was: any, secure: any, answer: any, posted: any[];
  beforeEach(() => { was = g.fetch; secure = g.isSecureContext; g.isSecureContext = true; posted = []; g.fetch = async (_u: string, o: any = {}) => { if (o.method === "POST") posted.push(JSON.parse(o.body)); if (!answer) throw new TypeError("offline"); return { ok: true, status: 200, json: async () => answer }; }; });
  afterEach(() => { g.fetch = was; g.isSecureContext = secure; });
  const show = async () => { await p.mount(h(ChatCopyPref, {})); await settle(10); return text(); };
  it("is not there where no copy is offered, or the server can't say", async () => { answer = { offered: false, on: false }; expect(await show()).toBe(""); await p.unmount(); answer = null; expect(await show()).toBe(""); });
  it("stays where it was put while the server is asked, and doesn't take a second press meanwhile", async () => {
    answer = { offered: true, on: true }; await show(); let reply!: () => void; const plain = g.fetch; g.fetch = async (u: string, o: any = {}) => { if (o.method === "POST") await new Promise<void>((r) => { reply = r; }); return plain(u, o); };
    const box = q("#pref-chat-copy"); box.checked = false; fire(box, "change"); await settle(15); expect([q("#pref-chat-copy").checked, q("#pref-chat-copy").disabled, q("#chatCopyDrop")]).toEqual([false, true, null]);
    answer = { offered: true, on: false }; reply(); await settle(15); expect([q("#pref-chat-copy").checked, q("#pref-chat-copy").disabled]).toEqual([false, false]);
  });
  it("a choice that couldn't be saved says so, and the switch goes back", async () => {
    answer = { offered: true, on: true }; await show(); answer = null; const box = q("#pref-chat-copy"); box.checked = false; fire(box, "change"); await settle(15);
    expect(posted).toEqual([{ on: false }]); expect(text()).toContain("This couldn't be saved. Try again."); expect(q("#pref-chat-copy").checked).toBe(true);
  });
});
