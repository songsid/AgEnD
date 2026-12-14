/**
 * M-4440 (the user 12-12): focus mode is one switch for every chat, kept in this browser. Through the real panel-chat.js
 * and chat-thread.js in the mini DOM: the switch refilters the chat on screen at once, another chat opens with focus on,
 * and turning it off there brings every hidden row back. Another tab's switch (the storage event) moves this page too.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { installDom, MiniEvent, settle } from "./helpers/mini-dom.js";
import { h, page, type AppPage } from "./helpers/app-harness.js";

const ORIGIN = "http://127.0.0.1:19280";
let panel: any, current: AppPage;
const ts = (i: number) => new Date(1_800_000_000_000 + i * 1000).toISOString();
const rows = (name: string) => [
  { boot: "b", id: 1, instance: name, sender: "you", role: "user", text: `ask ${name}`, ts: ts(1) },
  { boot: "b", id: 2, instance: name, sender: "Leader", role: "status", crossInstance: true, text: `Leader → ${name}: hi`, ts: ts(2) },
  { boot: "b", id: 3, instance: name, sender: name, role: "agent", text: `report ${name}`, ts: ts(3) },
];

beforeAll(async () => {
  const base = installDom({ storage: { agend_tour_done: "1" } });
  // @ts-expect-error — a JS module of the app, with no types
  panel = await import("../src/ui/panel-chat.js");
  const { appStore } = await import("/assets/app-store.js");
  panel.boot({ stream: { on() {} }, boot: {}, deps: { fetch: () => new Promise(() => {}) } });
  let clock = 0; panel.setThreadClock(() => (clock += 5000));
  appStore.set({ ready: true, instances: [{ name: "w", status: "running" }, { name: "x", status: "running" }] });
  base.restore();
  current = page({ url: `${ORIGIN}/ui/chat/w`, storage: { agend_tour_done: "1", agend_lang: "en" } });
  panel.store.state.msgs.w = rows("w");
  panel.store.state.msgs.x = rows("x");
});
afterAll(async () => { await current.unmount(); panel.forgetKeptThreads(); current.restore(); });

const show = (name: string) => current.mount(h(panel.ChatPanel, { route: { instance: name }, navKey: name })).then(() => settle());
const thread = () => current.document.querySelector(".thread") as any;
const has = (s: string) => (thread()?.textContent || "").includes(s);

describe("M-4440 one focus switch for every chat", () => {
  it("on in one chat: that chat refilters at once, another chat opens with it on, and off there brings every row back", async () => {
    await show("w");
    expect([has("ask w"), has("Leader → w: hi"), has("report w")]).toEqual([true, true, true]);
    panel.setFocus(true); await settle();
    expect([has("ask w"), has("Leader → w: hi"), has("report w")]).toEqual([true, false, true]);
    await show("x");
    expect([panel.focusOf(), has("ask x"), has("Leader → x: hi"), has("report x")]).toEqual([true, true, false, true]);
    panel.setFocus(false); await settle();
    expect([has("Leader → x: hi"), has("report x")]).toEqual([true, true]);
    await show("w");
    expect([has("Leader → w: hi"), has("report w")]).toEqual([true, true]);
  });
  it("another tab turns it on, then Show all there: an open page follows both, its switch and rows — never toggled here, and with its value held", async () => {
    await show("w");
    const sw = () => current.document.querySelector(".focus-switch")?.getAttribute("aria-checked");
    const strip = () => current.document.querySelectorAll(".focus-strip").length;
    const otherTab = async (key: string | null, value: string | null) => {
      if (value === null) localStorage.removeItem("agend_chat_focus"); else localStorage.setItem("agend_chat_focus", value);
      const e: any = new MiniEvent("storage", { cancelable: false }); e.key = key; e.eventPhase = 2; e.target = current.window;
      (current.window as any)._fire(e, false); await settle();
    };
    panel.setFocus(false); panel.focusStore.set({ on: null }); await settle();   // a page just opened, never toggled here
    expect([sw(), strip(), has("Leader → w: hi")]).toEqual(["false", 0, true]);
    await otherTab("agend_chat_focus", "1");
    expect([panel.focusOf(), sw(), strip(), has("Leader → w: hi")]).toEqual([true, "true", 1, false]);
    await otherTab("agend_chat_focus", null);
    expect([panel.focusOf(), sw(), strip(), has("Leader → w: hi")]).toEqual([false, "false", 0, true]);
    panel.setFocus(false); await settle();                           // held in this page: off
    expect([sw(), strip(), has("Leader → w: hi")]).toEqual(["false", 0, true]);
    await otherTab("agend_chat_focus", "1");
    expect([panel.focusOf(), sw(), strip(), has("Leader → w: hi"), has("report w")]).toEqual([true, "true", 1, false, true]);
    await otherTab("agend_other_key", null);                         // another key: ignored, though the stored value is now off
    expect([panel.focusOf(), sw()]).toEqual([true, "true"]);
    await otherTab("agend_chat_focus", null);                        // Show all over there
    expect([panel.focusOf(), sw(), strip(), has("Leader → w: hi")]).toEqual([false, "false", 0, true]);
    await otherTab("agend_chat_focus", "1"); await otherTab(null, null);   // a clear() of the storage: off
    expect([panel.focusOf(), sw(), has("Leader → w: hi")]).toEqual([false, "false", true]);
    expect(localStorage.getItem("agend_chat_focus")).toBe(null);
  });
});
