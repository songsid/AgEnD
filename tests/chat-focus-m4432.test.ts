/**
 * M-4432 (#5162, the user 12-12, both toggles): a focus mode in the web chat shows only the messages meant for the
 * person — their own, the agent's replies to them, AgEnD's own lines to them — and hides tool/activity steps and one
 * agent's messages to another. One state for every chat, kept in this browser (M-4440: localStorage), nothing deleted: the switch under the box
 * (a phone's status line), the button shown while nothing on screen is for the person, the strip with Show all.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { page, type AppPage } from "./helpers/app-harness.js";
import { installDom } from "./helpers/mini-dom.js";
import { WebChatHistory } from "../src/web-chat-history.js";

const ts = (i: number) => new Date(1_800_000_000_000 + i * 1000).toISOString();
const row = (id: number, over: Record<string, unknown>) => ({ boot: "b", id, instance: "w", sender: "w", text: `row ${id}`, ts: ts(id), ...over });

describe("M-4432 the rule: what is for the person", () => {
  let chat: any, pg: AppPage;
  beforeAll(async () => { pg = page({ url: "http://127.0.0.1:19280/ui/chat/w", storage: { agend_lang: "en" } }); chat = await import("/ui/js/panel-chat.js"); });
  afterAll(() => pg.restore());
  it("keeps the person's messages, the agent's replies and AgEnD's own lines; hides steps and agent-to-agent rows", () => {
    const f = chat.forMe;
    expect(f(row(1, { role: "user" }))).toBe(true);
    expect(f(row(2, { role: "agent", buttons: { id: "b", buttons: [] }, attachments: [{ name: "a.txt" }] }))).toBe(true);
    expect(f(row(3, { role: "user", boot: "out", outgoing: { state: "failed" } }))).toBe(true);
    expect(f(row(4, { role: "status", sender: "AgEnD", text: "w stopped." }))).toBe(true);           // AgEnD to the person
    expect(f(row(5, { role: "status", sender: "w", text: "a reply on a web-only fleet" }))).toBe(true);
    expect(f(row(6, { role: "status", crossInstance: true, text: "Leader → w: on it" }))).toBe(false);   // marked by the server
    expect(f(row(7, { role: "status", text: "w → Prism: pushed", links: [{ start: 4, end: 9, url: "/ui/chat/p" }] }))).toBe(false);   // an older row
    expect(f(row(8, { role: "status", text: "AgEnD: see → the log", links: [] }))).toBe(true);   // an arrow alone is not a cross row
    expect(f({ role: "activity", boot: "act", id: "act:t1:0", group: {} })).toBe(false);
  });
  it("M-4440: one state for every chat, kept in this browser: another chat and a reload keep it, Show all clears it", () => {
    expect([chat.focusOf(), localStorage.getItem("agend_chat_focus")]).toEqual([false, null]);
    chat.setFocus(true);
    expect([chat.focusOf(), localStorage.getItem("agend_chat_focus"), sessionStorage.getItem("agend_chat_focus"), sessionStorage.getItem("agend_chat_focus:w")]).toEqual([true, "1", null, null]);
    chat.focusStore.set({ on: null });                               // a reload, or a new tab: read back from localStorage
    expect(chat.focusOf()).toBe(true);
    chat.setFocus(false);
    expect([chat.focusOf(), localStorage.getItem("agend_chat_focus")]).toEqual([false, null]);
    chat.focusStore.set({ on: null });
    expect(chat.focusOf()).toBe(false);
  });
  it("the approved words, EN and zh-TW", async () => {
    const i18n = await import("/assets/app-i18n.js") as any;
    const words = () => ["chatFocus.onlyForYou", "chatFocus.switchLabel", "chatFocus.lead", "chatFocus.showAll"].map((k) => i18n.t(k)).concat(i18n.t("chatFocus.hidden", 12));
    i18n.setLang("en");
    expect(words()).toEqual(["Only messages for you", "Focus", "Show only messages for you", "Show all", "12 hidden"]);
    i18n.setLang("zh-TW");
    try { expect(words()).toEqual(["只看給你的訊息", "專注", "只顯示給你的訊息", "顯示全部", "已隱藏 12 則"]); }
    finally { i18n.setLang("en"); }
  });
});

describe("M-4432 the server: an agent-to-agent line is marked, kept across a restart, and only on a status line", () => {
  it("recorded with crossInstance and restored with it after a restart; never on a person's or an agent's message", () => {
    let saved: unknown[] = [];
    const store = { schedule: (_instance: string, rows: () => unknown[]) => { saved = rows(); } } as never;
    const h = new WebChatHistory({ boot: "b1", store });
    const cross = h.record({ instance: "w", sender: "Leader", role: "status", text: "Leader → w: on it", ts: ts(1), crossInstance: true });
    const user = h.record({ instance: "w", sender: "Alex", role: "user", text: "hi", ts: ts(2), crossInstance: true });
    const agent = h.record({ instance: "w", sender: "w", role: "agent", text: "hello", ts: ts(3), crossInstance: true });
    expect([cross.crossInstance, user.crossInstance, agent.crossInstance]).toEqual([true, undefined, undefined]);
    expect((saved as any[]).map((r) => r.crossInstance)).toEqual([true, undefined, undefined]);   // what is written to disk
    const again = new WebChatHistory({ boot: "b2" });                 // the next fleet start
    again.restore("w", saved);
    expect(again.list("w").map((m: any) => m.crossInstance)).toEqual([true, undefined, undefined]);
  });
});

describe("M-4432 the thread: hidden rows filtered once per pass, and what is on screen", () => {
  let thread: any, i18n: any;
  beforeAll(async () => {
    // @ts-expect-error — a JS module of the app, with no types
    await import("../src/ui/chat-render.js");
    const base = installDom({ storage: { agend_tour_done: "1" } });
    thread = await import("/ui/js/chat-thread.js");
    await import("/ui/js/chat-strings.js");
    i18n = await import("/assets/app-i18n.js");
    base.restore();
  });
  let pg: AppPage | null = null;
  afterEach(() => { pg?.restore(); pg = null; });
  function mount(focus: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
    pg = page({ storage: { agend_tour_done: "1" } });
    const doc = pg.document as any;
    const scroller = doc.createElement("div"), list = doc.createElement("div");
    scroller.append(list); doc.body.append(scroller);
    const th = thread.createThread(list, scroller, {
      t: (k: string) => i18n.t(k), tf: (k: string, ...a: unknown[]) => i18n.t(k, ...a), isUser: (x: any) => x.role === "user", onJump() {}, onEmpty() {},
      setPreviewOptIn() {}, copyText: async () => true, download() {}, toggleWrap() {}, focus, ...extra,
    });
    return { list, th, scroller };
  }
  const rows = [row(1, { role: "user" }), row(2, { role: "status", crossInstance: true, text: "Leader → w: hi" }), row(3, { role: "agent", text: "report" })];
  it("rows the page hides are not drawn; the kept rows keep their nodes when the filter changes", () => {
    let focus = false;
    const { list, th } = mount({ rule: (x: any) => x.role !== "status", on: () => focus });
    th.render(rows);
    const text = () => (list.textContent || "");
    expect([list.children.length, text().includes("Leader → w: hi")]).toEqual([3, true]);
    const agentNode = list.querySelector('[data-key="b-3"]');
    focus = true; th.render(rows);
    expect([list.children.length, text().includes("Leader → w: hi")]).toEqual([2, false]);
    expect(list.querySelector('[data-key="b-3"]')).toBe(agentNode);   // the same node: not rebuilt
    focus = false; th.render(rows);
    expect([list.children.length, text().includes("Leader → w: hi")]).toEqual([3, true]);   // nothing deleted
  });
  it("inView answers from the rows on screen, in the list's order", () => {
    const { list, th, scroller } = mount({ rule: () => true, on: () => false });
    th.render(rows);
    const kids = [...list.children] as any[];
    // The test DOM has no layout: give each row a box (40 px tall, stacked) and the scroller a 40 px window on row 2.
    kids.forEach((n, i) => { n.getBoundingClientRect = () => ({ top: i * 40 - 40, bottom: i * 40, height: 40 }); });
    (scroller as any).getBoundingClientRect = () => ({ top: 0, bottom: 40, height: 40 });
    const keyOf = (x: any) => `${x.boot}-${x.id}`;
    const onScreen: string[] = [];
    th.inView((x: any) => { onScreen.push(keyOf(x)); return false; });
    expect(onScreen).toEqual([keyOf(rows[1])]);                         // only row 2 (40–80 px, shifted by -40) is on screen
    expect(th.inView((x: any) => x.role === "status")).toBe(true);
    expect(th.inView((x: any) => x.role === "agent")).toBe(false);
  });
  // ── Prism on #5171 ──
  const status = (id: number) => row(id, { role: "status", crossInstance: true, text: `Leader → w: ${id}` });
  it("M-4708: a sparse older page reaches its one reply in the same draw, with one rule check per held row", () => {
    let calls = 0;
    const { th, list } = mount({ rule: (x: any) => { calls++; return x.role !== "status"; }, on: () => true });
    const held = Array.from({ length: 200 }, (_, i) => status(i + 101));
    th.render(held);
    calls = 0;
    th.render([row(1, { role: "agent" }), ...Array.from({ length: 99 }, (_, i) => status(i + 2)), ...held], { keep: true });
    expect(list.querySelector('[data-key="b-1"]')).toBeTruthy();
    expect(th.hiddenCount).toBe(299);
    expect(calls).toBe(300);
  });
  it("M-4708: pinned Show all fills in across frames, preserving replies and allowing an immediate jump", () => {
    let on = true;
    const { th, list } = mount({ rule: (x: any) => x.role !== "status", on: () => on });
    const held = Array.from({ length: 500 }, (_, i) => i === 1 ? row(2, { role: "agent" }) : status(i + 1));
    th.render(held);
    const reply = list.querySelector('[data-key="b-2"]');
    expect(reply).toBeTruthy();
    on = false;
    th.render(held, { refilter: true });
    expect(list.children.length).toBeLessThan(50);
    expect(list.textContent).toContain("Leader → w: 500");
    expect(list.querySelector('[data-key="b-2"]')).toBe(reply);
    expect(th.reveal("b-1")).toBe(true);
    expect(list.children.length).toBe(500);
    expect(list.querySelector('[data-key="b-2"]')).toBe(reply);
    expect(th.unseen).toBe(0);
  });
  it("the hidden count is kept with the draw, and a scroll never runs the rule over the history", () => {
    let calls = 0;
    const { th, scroller } = mount({ rule: (x: any) => { calls++; return x.role !== "status"; }, on: () => false });
    th.render([row(1, { role: "user" }), status(2), status(3), row(4, { role: "agent" })]);
    expect(th.hiddenCount).toBe(2);
    calls = 0;
    for (let i = 0; i < 5; i++) { (scroller as any).scrollTop = i; th.onScroll(); }
    expect(calls).toBe(0);                                             // only the draw applies the rule
  });
  it("focus on and nothing left to scroll: the older page is asked for, so the report beyond the window can come", async () => {
    let older = 0;
    const { th } = mount({ rule: (x: any) => x.role !== "status", on: () => true }, { onTop: () => { older++; } });
    th.render([status(1), status(2), status(3)]);                      // every held row hidden: the thread doesn't overflow
    await new Promise((r) => setTimeout(r, 5));                         // asked on a later tick (after the store's load)
    expect(older).toBeGreaterThan(0);
  });
  it("a jump to a row the focus mode hides turns focus off and shows it (not 'gone')", async () => {
    let on = true, notices = 0;
    const { th, list } = mount({ rule: (x: any) => x.role !== "status", on: () => on, onUnhide: () => { on = false; th.render(rows, { refilter: true }); } },
      { notice: () => { notices++; } });
    th.render(rows);
    expect((list.textContent || "").includes("Leader → w: hi")).toBe(false);
    expect(await th.jumpTo("b-2")).toBe(true);
    expect([on, notices, (list.textContent || "").includes("Leader → w: hi")]).toEqual([false, 0, true]);
  });
  it("turning focus off while reading up: the rows that come back are not counted as new", () => {
    let on = true;
    const { th, scroller } = mount({ rule: (x: any) => x.role !== "status", on: () => on });
    th.render([row(1, { role: "user" }), status(2), status(3), row(4, { role: "agent" })]);
    Object.assign(scroller as any, { scrollHeight: 2000, clientHeight: 200 });
    (scroller as any).scrollTop = 1800; th.onScroll(); (scroller as any).scrollTop = 0; th.onScroll();   // the reader went up
    const before = th.unseen;
    on = false; th.render([row(1, { role: "user" }), status(2), status(3), row(4, { role: "agent" })], { refilter: true });
    expect(th.unseen).toBe(before);
  });
  // ── Prism on #5171, round 2 ──
  it("the real store and thread: focus on from a cold open, 40 hidden rows held, an older page all hidden — the report on the page after comes", async () => {
    const { createChatStore } = await import("/ui/js/chat-store.js") as any;
    const hid = (id: number) => ({ boot: "b", id, instance: "w", role: "status", sender: "Leader", text: `Leader → w: ${id}`, ts: ts(id), crossInstance: true });
    const pages: Record<string, unknown> = {
      // Older: all hidden, and short — drawn whole by the page's render, which alone can ask again (inside the store's load).
      "b-100": { messages: [hid(70), hid(71), hid(72)], more: true },
      "b-70": { messages: [{ boot: "b", id: 60, instance: "w", role: "agent", sender: "w", text: "the report", ts: ts(60) }, hid(61)], more: false },
    };
    const asked: string[] = [];
    const fetch = async (url: string) => {
      const before = /before=([^&]+)/.exec(url)?.[1] ?? "";
      asked.push(decodeURIComponent(before));
      return { ok: true, status: 200, json: async () => pages[decodeURIComponent(before)] ?? { messages: [], more: false } };
    };
    const st = createChatStore({ fetch, t: (k: string) => k, toast: () => {}, announce: () => {}, now: () => 1, setTimeout, confirm: async () => true });
    st.state.msgs.w = Array.from({ length: 40 }, (_, i) => hid(100 + i));   // the newest 40 held, every one hidden (> THREAD_TAIL)
    let th: any;
    const m = mount({ rule: (x: any) => x.role !== "status", on: () => true }, { onTop: () => { void st.loadOlder("w"); } });
    th = m.th;
    st.subscribe((name: string, kind: string) => { if (name === "w" && kind === "page") th.render(st.threadRows("w"), { keep: true }); });   // as the page does, at once
    th.render(st.threadRows("w"));
    const t0 = Date.now();
    while (!(m.list.textContent || "").includes("the report") && Date.now() - t0 < 3000) await new Promise((r) => setTimeout(r, 20));
    expect(asked).toEqual(["b-100", "b-70"]);                          // two pages asked for, one after the other
    expect((m.list.textContent || "").includes("the report")).toBe(true);
  });
  it("a thread cleared to empty: no hidden count, no rows on screen, and the page is told", () => {
    let reports = 0;
    const { th } = mount({ rule: (x: any) => x.role !== "status", on: () => false }, { onJump: () => { reports++; } });
    th.render([row(1, { role: "user" }), status(2), status(3)]);
    expect(th.hiddenCount).toBe(2);
    reports = 0;
    th.render([]);
    expect([th.hiddenCount, th.inView(() => true), reports > 0]).toEqual([0, false, true]);
  });
});
