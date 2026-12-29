/**
 * M-5877 (the user, iPhone, 注音, the agent working): the 選字 bar disappears and the text stays as bopomofo. A page ends an
 * IME's composition when it replaces the box, takes its focus or writes its value. This pins that the Fleet chat's real
 * composer does none of the three while the agent works, also when the box lost the focus for a moment with the composition
 * still open (iOS: a screenshot, the home indicator) and the IME goes on with no new compositionstart.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fire, settle } from "./helpers/mini-dom.js";
import type { AppPage } from "./helpers/app-harness.js";

const pages: AppPage[] = [];
afterEach(async () => { for (const pg of pages.splice(0)) { await pg.unmount(); pg.restore(); } });
function fakeStream() {
  const subs = new Map<string, Array<(d: any) => void>>();
  return { on(n: string, fn: (d: any) => void) { subs.set(n, [...(subs.get(n) ?? []), fn]); return () => {}; }, emit(n: string, d: any) { for (const fn of subs.get(n) ?? []) fn(d); } };
}

/** The Fleet chat on a phone; `writes`: every value the page itself puts in the box while an IME composes. */
async function chat() {
  vi.resetModules();
  const harness = await import("./helpers/app-harness.js");
  const p = harness.page({ storage: { agend_tour_done: "1" } });
  pages.push(p);
  (globalThis as any).matchMedia = (q: string) => ({ matches: /max-width: 899px|pointer:\s*coarse/.test(q), addEventListener() {}, removeEventListener() {} });
  const app = await import("/assets/app-store.js" as string);
  const panel = await import("/ui/js/panel-chat.js" as string);
  const sent: string[] = [];                                               // the text of every message the page sends
  const fetch = async (path: string, init: any = {}) => { if (path === "/ui/send") sent.push(JSON.parse(init.body).message); return answer(path); };
  const answer = (path: string) => ({ ok: true, status: 200, json: async () => (path.startsWith("/ui/history") ? { messages: [] } : {}) });
  const stream = fakeStream();
  stream.on("status", app.applyStatus);
  panel.boot({ stream, boot: null, deps: { fetch, toast() {}, setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms) } });
  let up = 1;
  const status = (over: Record<string, unknown> = {}) => stream.emit("status", { uptime: ++up, instances: [{ name: "fleet-lead", status: "running", state: "idle", backend: "claude-code", ...over }] });
  status();
  await p.mount(harness.h("main", { id: "main" }, harness.h(panel.ChatPanel, { route: { panel: "chat", instance: "fleet-lead" }, navKey: "chat|w" })));
  await settle();
  const doc = (globalThis as any).document, box = p.root.querySelector("#msgIn") as any;
  box.focus(); fire(box, "focusin");
  const writes: string[] = [];
  let text = String(box.value ?? ""), typing = false, composing = false;
  Object.defineProperty(box, "value", { configurable: true, get: () => text, set(v) { text = String(v); if (composing && !typing) writes.push(text); } });
  const put = (v: string) => { typing = true; box.value = v; typing = false; box.selectionStart = box.selectionEnd = v.length; };
  /** What a working agent sends the page: its state, a turn's seconds, a sub-agent, the context filling up, a message. */
  const works = async () => {
    stream.emit("activity", { instance: "fleet-lead", state: "working" }); await settle(4);
    status({ state: "working", context_pct: 74, model: "claude-opus-5-6" }); await settle(4);
    status({ state: "working", context_pct: 75, model: "claude-opus-5-6", subagents: { running: 1, items: [{ id: "a1", title: "Checks" }] } }); await settle(4);
    stream.emit("message", { instance: "fleet-lead", sender: "fleet-lead", role: "agent", text: "Still on it.", ts: new Date().toISOString(), boot: "b", id: up });
    await new Promise((r) => setTimeout(r, 1100)); await settle(4);          // the working line's own second
  };
  /** Press Send: what the page sends is its draft, not what the box shows. */
  const send = async () => { fire(p.root.querySelector("#sendBtn") as any, "click"); await settle(6); return sent; };
  return { p, doc, box, writes, put, works, send, now: () => p.root.querySelector("#msgIn"),
    start() { composing = true; fire(box, "compositionstart", { data: "" }); },
    key(before: string, k: string) { put(before + k); fire(box, "compositionupdate", { data: k }); fire(box, "input", { isComposing: true, inputType: "insertCompositionText", data: k }); },
    /** The IME puts the chosen word in, still flagged as composing, and no compositionend follows. */
    commitNoEnd(before: string, chosen: string) { composing = false; put(before + chosen); fire(box, "input", { isComposing: true, inputType: "insertFromComposition", data: chosen }); },
    blur() { fire(box, "blur"); fire(box, "focus"); fire(box, "focusin"); },
    commit(before: string, chosen: string) { composing = false; put(before + chosen); fire(box, "compositionend", { data: chosen }); fire(box, "input", { isComposing: false, inputType: "insertFromComposition", data: chosen }); },
    type(v: string) { put(v); fire(box, "input", { inputType: "insertText", data: v }); } };
}

describe("M-5877: composing 注音 while the agent works", () => {
  it("the same box keeps the focus and the bopomofo, and the page writes nothing in it", async () => {
    const c = await chat();
    c.type("好 "); await settle(4);
    c.start(); c.key("好 ", "ㄐ"); c.key("好 ", "ㄐㄧ");
    await c.works();
    c.key("好 ", "ㄐㄧㄣ");
    await c.works();
    expect(c.now(), "the box is not replaced").toBe(c.box);
    expect(c.doc.activeElement, "the focus stays").toBe(c.box);
    expect([c.box.value, c.writes]).toEqual(["好 ㄐㄧㄣ", []]);
    c.commit("好 ", "今"); await settle(4);
    expect(c.box.value).toBe("好 今");
  });

  it("the focus lost for a moment with the composition still open: the IME goes on, and the page still writes nothing in it", async () => {
    const c = await chat();
    c.type("好 "); await settle(4);
    c.start(); c.key("好 ", "ㄐ"); c.key("好 ", "ㄐㄧ");
    fire(c.box, "blur"); await settle(4); fire(c.box, "focus"); fire(c.box, "focusin");    // no compositionend, no new compositionstart
    c.key("好 ", "ㄐㄧㄣ");
    await c.works();
    expect([c.box.value, c.writes]).toEqual(["好 ㄐㄧㄣ", []]);
    c.commit("好 ", "今"); await settle(4);
    expect(c.box.value).toBe("好 今");
    await c.works();
    expect(c.box.value, "what was chosen is the draft").toBe("好 今");
  });

  it("the mark never sticks: after the commit, a late input still flagged as composing doesn't keep the draft from the box's text", async () => {
    const c = await chat();
    c.start(); c.key("", "ㄐ"); fire(c.box, "blur"); fire(c.box, "focus"); c.key("", "ㄐㄧㄣ");
    c.commit("", "今");
    fire(c.box, "input", { isComposing: true, inputType: "insertFromComposition", data: "今" }); await settle(4);
    c.type("今天"); await settle(4);
    await c.works();
    expect(c.box.value).toBe("今天");
    expect(c.p.root.querySelector("#sendBtn")!.disabled, "there is something to send").toBe(false);
  });

  it.each([["right after it", false], ["after one more key of the same composition", true]])("after a lost focus, a commit with no compositionend is final (%s): the draft and the message sent are what the box shows", async (_when, more) => {
    const c = await chat();
    c.start(); c.key("", "ㄐ"); c.blur(); await settle(4);
    if (more) { c.key("", "ㄐㄧㄣ"); await settle(4); }
    c.commitNoEnd("", "今"); await settle(4); await c.works();
    expect(c.box.value, "the commit alone is the draft: a redraw leaves it").toBe("今");
    c.type("今天"); await settle(4);
    expect(await c.send()).toEqual(["今天"]);
  });

  it("after a lost focus, a commit with no compositionend is sent as it is, with nothing typed after it", async () => {
    const c = await chat();
    c.start(); c.key("", "ㄐ"); c.blur(); await settle(4); c.commitNoEnd("", "今"); await settle(4);
    expect(await c.send()).toEqual(["今"]);
  });

  it("the focus lost twice in one composition: the IME goes on both times, and the next word composes as usual", async () => {
    const c = await chat();
    c.start(); c.key("", "ㄐ"); c.blur(); c.blur(); await settle(4);
    c.key("", "ㄐㄧㄣ"); await c.works();
    expect([c.box.value, c.writes]).toEqual(["ㄐㄧㄣ", []]);
    c.commitNoEnd("", "今"); await settle(4);
    c.start(); c.key("今", "ㄊ"); await c.works();
    expect([c.box.value, c.writes]).toEqual(["今ㄊ", []]);
    c.commit("今", "天"); await settle(4);
    expect(await c.send()).toEqual(["今天"]);
  });

  it("a composition the blur really ended: what is typed next is the draft", async () => {
    const c = await chat();
    c.start(); c.key("", "ㄐ"); fire(c.box, "blur"); await settle(4); fire(c.box, "focus");
    c.type("ㄐok"); await settle(4);
    await c.works();
    expect(c.box.value).toBe("ㄐok");
  });
});
