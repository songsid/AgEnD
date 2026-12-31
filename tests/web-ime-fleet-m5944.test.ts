/**
 * M-5944 (the user, iPhone, beta.13, 注音): the candidate row often disappears while typing in the Fleet chat
 * (in every keyboard mode; Hub chat is fine), and iOS shows "使用 Siri 輸入" in its place.
 *
 * This pins every unguarded mid-composition path found in the M-5944 audit:
 * 1. Fleet chat SSE re-renders (`appStore` status frames), the 1 s `ChatMetaLine` working tick, and `fitPhoneLine`
 *    reflows never read `selectionStart`/`selectionEnd`/`getSelection`, never overwrite `textarea.value`, and never
 *    mutate `[data-gone]` or force `getBoundingClientRect()` reflows inside `.dock` while composing.
 * 2. `chat-composer.js` Holes A & B (`isComposing` input without `compositionstart`, and Backspace/delete after a
 *    brief blur `cut`) keep composition ownership intact across `chat-composer.js`, `panel-chat.js`, `text-undo.js`,
 *    and `chat-quote.js`.
 * 3. `chooseRef` / `refOpen` `onKeyDown` in `panel-chat.js` leave IME keys alone while composing.
 * 4. `hub-room-composer.js` never reads `selectionStart`/`selectionEnd` inside `compositionstart`.
 * 5. `composer-focus.js` skips `removeAllRanges()` and `focus()` when the textarea is already focused.
 * 6. `app-shell.js` and `keyboard-move.js` skip `raise()`, `refit()`, `mine.onfinish`, `settlePan()`, `pressed()`,
 *    and `lift.drop()` while composing, flushing deferred updates once `compositionend` fires.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fire, MiniEvent, settle } from "./helpers/mini-dom.js";
import type { AppPage } from "./helpers/app-harness.js";

function fakeStream() {
  const subs = new Map<string, Array<(d: any) => void>>();
  return {
    on(n: string, fn: (d: any) => void) { subs.set(n, [...(subs.get(n) ?? []), fn]); return () => {}; },
    emit(n: string, d: any) { for (const fn of subs.get(n) ?? []) fn(d); },
  };
}

const pages: AppPage[] = [];
const offs: Array<() => void> = [];
afterEach(async () => {
  for (const f of offs.splice(0)) f();
  for (const pg of pages.splice(0)) { await pg.unmount(); pg.restore(); }
  vi.useRealTimers();
});

async function fleetChat(opts: { working?: boolean } = {}) {
  vi.resetModules();
  const harness = await import("./helpers/app-harness.js");
  const p = harness.page({ storage: { agend_tour_done: "1" }, matchNarrow: true });
  pages.push(p);
  (globalThis as any).matchMedia = (q: string) => ({
    matches: /max-width:\s*899px|pointer:\s*coarse/.test(q),
    addEventListener() {}, removeEventListener() {},
  });
  const app = await import("/assets/app-store.js" as string);
  const panel = await import("/ui/js/panel-chat.js" as string);
  const undo = await import("/assets/text-undo.js" as string);
  offs.push(undo.installTextUndo({ doc: (globalThis as any).document, win: { Event: MiniEvent }, mac: false }) || (() => {}));

  const fetch = async (path: string) => ({
    ok: true, status: 200,
    json: async () => (path.startsWith("/ui/history") ? { messages: [] } : path.startsWith("/ui/authorization") ? { state: "verified" } : {}),
  });
  const stream = fakeStream();
  stream.on("status", app.applyStatus);
  panel.boot({ stream, boot: null, deps: { fetch, toast() {}, setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms) } });
  let up = 1;
  const emitStatus = (over: Record<string, unknown> = {}) => stream.emit("status", {
    uptime: ++up,
    instances: [
      { name: "fleet-lead", status: "running", state: opts.working ? "working" : "idle", execution_state: opts.working ? "working" : "idle", backend: "claude-code", model: "opus", effort: "high", context_pct: 72, ...over },
      { name: "other-agent", status: "running", state: up % 2 ? "working" : "idle", backend: "claude-code", context_pct: 30 + (up % 10) },
    ],
  });
  emitStatus();
  await p.mount(harness.h("main", { id: "main" }, harness.h(panel.ChatPanel, { route: { panel: "chat", instance: "fleet-lead" }, navKey: "chat|w" })));
  await settle(6);

  const doc = (globalThis as any).document;
  const box = p.root.querySelector("#msgIn") as any;
  const workLine = p.root.querySelector(".work-line") as any;
  const meta = p.root.querySelector(".chat-meta") as any;
  box.focus(); fire(box, "focusin");

  let composing = false, typing = false;
  let text = String(box.value ?? ""), start = 0, end = 0;
  const selReads: string[] = [], valueWrites: string[] = [], styleWrites: string[] = [], reflows: string[] = [];

  Object.defineProperty(box, "value", {
    configurable: true,
    get: () => text,
    set(v) { text = String(v); if (composing && !typing) valueWrites.push(text); },
  });
  Object.defineProperty(box, "selectionStart", {
    configurable: true,
    get() { if (composing) selReads.push("selectionStart"); return start; },
    set(v) { start = v; },
  });
  Object.defineProperty(box, "selectionEnd", {
    configurable: true,
    get() { if (composing) selReads.push("selectionEnd"); return end; },
    set(v) { end = v; },
  });
  const realSel = doc.getSelection;
  doc.getSelection = (...a: unknown[]) => { if (composing) selReads.push("getSelection"); return realSel ? realSel.apply(doc, a) : null; };
  offs.push(() => { doc.getSelection = realSel; });

  const st = box.style, setP = st.setProperty?.bind(st);
  if (setP) st.setProperty = (k: string, v: string) => { if (composing) styleWrites.push(`style.${k}`); return setP(k, v); };
  let hVal = st.height;
  Object.defineProperty(st, "height", {
    configurable: true,
    get: () => hVal,
    set(v) { if (composing) styleWrites.push(`height=${v}`); hVal = v; },
  });

  if (meta) {
    const origRect = meta.getBoundingClientRect?.bind(meta);
    meta.getBoundingClientRect = () => {
      if (composing) reflows.push("meta.rect");
      return origRect ? origRect() : { right: 120 };
    };
  }

  const put = (v: string) => { typing = true; box.value = v; typing = false; start = end = v.length; };
  return {
    p, doc, box, workLine, meta, stream, emitStatus, put,
    selReads, valueWrites, styleWrites, reflows,
    setComposing(on: boolean) { composing = on; },
  };
}

describe("M-5944: Fleet chat leaves value, selection and dock untouched while composing 注音", () => {
  it("SSE re-render, 1 s working tick and fitPhoneLine observers mid-composition touch nothing and flush after compositionend", async () => {
    const origRO = (globalThis as any).ResizeObserver;
    const origMO = (globalThis as any).MutationObserver;
    const roCbs: Array<() => void> = [];
    const moCbs: Array<() => void> = [];
    (globalThis as any).ResizeObserver = class {
      cb: () => void;
      constructor(cb: () => void) { this.cb = cb; }
      observe() { roCbs.push(this.cb); }
      disconnect() {}
    };
    (globalThis as any).MutationObserver = class {
      cb: () => void;
      constructor(cb: () => void) { this.cb = cb; }
      observe() { moCbs.push(this.cb); }
      disconnect() {}
    };
    offs.push(() => { (globalThis as any).ResizeObserver = origRO; (globalThis as any).MutationObserver = origMO; });

    const c = await fleetChat({ working: true });
    c.put("好 "); fire(c.box, "input", { inputType: "insertText", data: "好 " }); await settle(4);

    // Begin 注音 composition.
    c.setComposing(true);
    fire(c.box, "compositionstart", { data: "" });
    c.put("好 ㄐ"); fire(c.box, "input", { isComposing: true, inputType: "insertCompositionText", data: "ㄐ" });
    c.put("好 ㄐㄧ"); fire(c.box, "input", { isComposing: true, inputType: "insertCompositionText", data: "ㄐㄧ" });

    // Record elapsed text before the 1 s tick.
    const timeEl = c.p.root.querySelector(".chat-meta-time") as any;
    const timeBefore = timeEl?.textContent ?? "";

    // Fire SSE status re-renders (both another agent and this agent's context %), a message, keyup/click,
    // the 1 s working tick, and the MutationObserver + ResizeObserver that drive fitPhoneLine.
    c.emitStatus({ state: "working", execution_state: "working", context_pct: 74 }); await settle(4);
    c.emitStatus({ state: "working", execution_state: "working", context_pct: 75, subagents: { running: 1, items: [{ id: "s1", title: "Work" }] } }); await settle(4);
    c.stream.emit("message", { instance: "fleet-lead", sender: "fleet-lead", role: "agent", text: "Working on it.", ts: new Date().toISOString(), boot: "b", id: 99 });
    fire(c.box, "keyup", { key: "ArrowLeft", isComposing: true, keyCode: 229 });
    fire(c.box, "click");
    for (const cb of moCbs) cb();
    for (const cb of roCbs) cb();
    await new Promise((r) => setTimeout(r, 1150));
    await settle(4);

    expect(c.selReads, "no selection reads mid-composition").toEqual([]);
    expect(c.valueWrites, "no value writes mid-composition").toEqual([]);
    expect(c.styleWrites, "no textarea style writes mid-composition").toEqual([]);
    expect(c.reflows, "no fitPhoneLine reflows mid-composition").toEqual([]);
    expect(c.box.value).toBe("好 ㄐㄧ");
    if (timeEl) expect(timeEl.textContent, "1 s elapsed tick paused while composing").toBe(timeBefore);

    // End composition: deferred fitPhoneLine runs and the committed text becomes the draft.
    let postReflows = 0;
    const origRect = c.meta.getBoundingClientRect;
    c.meta.getBoundingClientRect = () => { postReflows++; return origRect(); };
    c.setComposing(false);
    c.put("好 機");
    fire(c.box, "compositionend", { data: "機" });
    fire(c.box, "input", { isComposing: false, inputType: "insertFromComposition", data: "機" });
    await settle(6);
    expect(c.box.value).toBe("好 機");
    expect(postReflows, "deferred fitPhoneLine flushed on compositionend").toBeGreaterThan(0);
  });

  it("Hole A: composing input without compositionstart latches composing so SSE re-renders never overwrite value or read selection", async () => {
    const c = await fleetChat({ working: true });
    const quote = await import("/ui/js/chat-quote.js" as string);
    const undo = await import("/assets/text-undo.js" as string);
    const list = c.doc.createElement("div"); c.doc.body.append(list);
    offs.push(quote.installQuoteSelection(list, { insert() {}, canQuote: () => true, phone: () => true, field: () => c.box, targets: () => [] }));
    c.put("早 "); fire(c.box, "input", { inputType: "insertText", data: "早 " }); await settle(4);

    // iOS sends a composing input with no prior compositionstart, followed by an unflagged keyup and SSE re-render.
    c.setComposing(true);
    c.put("早 ㄅㄚ");
    fire(c.box, "input", { isComposing: true, inputType: "insertCompositionText", data: "ㄅㄚ" });
    fire(c.box, "keyup", { key: "a", isComposing: false, keyCode: 65 });
    c.emitStatus({ context_pct: 78 }); await settle(4);

    expect(c.valueWrites, "value not overwritten with stale draft").toEqual([]);
    expect(c.selReads, "selection not read during implicit composition or unflagged keyup").toEqual([]);
    expect(c.box.value).toBe("早 ㄅㄚ");

    // Commit without compositionend (non-composing insertFromComposition) + ordinary follow-up edit:
    // implicit state clears so both commit and later edits reach onValue, and undo works.
    c.setComposing(false);
    c.put("早 八");
    fire(c.box, "input", { isComposing: false, inputType: "insertFromComposition", data: "八" });
    c.emitStatus({ context_pct: 79 }); await settle(4);
    expect(c.box.value, "commit reached draft without compositionend").toBe("早 八");

    fire(c.box, "beforeinput", { isComposing: false, inputType: "insertText", data: "!" });
    c.put("早 八!");
    fire(c.box, "input", { isComposing: false, inputType: "insertText", data: "!" });
    c.emitStatus({ context_pct: 80 }); await settle(4);
    expect(c.box.value, "subsequent ordinary edit reached draft").toBe("早 八!");

    // Undo works immediately (h.composing was cleared on implicit commit).
    undo.step(c.box, false, { Event: MiniEvent });
    await settle(2);
    expect(c.box.value, "undo after implicit commit restores prior step").toBe("早 八");
  });

  it("Hole B: Backspace inside Zhuyin after a transient blur keeps composing intact across SSE re-renders and text-undo", async () => {
    const c = await fleetChat({ working: true });
    c.put("你好 "); fire(c.box, "input", { inputType: "insertText", data: "你好 " }); await settle(4);

    c.setComposing(true);
    fire(c.box, "compositionstart", { data: "" });
    c.put("你好 ㄐㄧ");
    fire(c.box, "input", { isComposing: true, inputType: "insertCompositionText", data: "ㄐㄧ" });
    // Transient blur without compositionend sets `cut = true`.
    fire(c.box, "blur"); fire(c.box, "focusout"); await settle(2);
    fire(c.box, "focus"); fire(c.box, "focusin");
    c.selReads.length = 0; c.valueWrites.length = 0; c.styleWrites.length = 0;
    // User presses Backspace to fix a Zhuyin symbol (deleteContentBackward / deleteCompositionText, still isComposing).
    c.put("你好 ㄐ");
    fire(c.box, "beforeinput", { isComposing: true, inputType: "deleteContentBackward" });
    fire(c.box, "input", { isComposing: true, inputType: "deleteContentBackward" });
    c.emitStatus({ context_pct: 80 }); await settle(4);
    c.put("你好 ");
    fire(c.box, "input", { isComposing: true, inputType: "deleteCompositionText" });
    c.emitStatus({ context_pct: 81 }); await settle(4);

    expect(c.valueWrites, "value not overwritten after Backspace under cut").toEqual([]);
    expect(c.selReads, "selection not read after Backspace under cut").toEqual([]);
    expect(c.styleWrites, "style.height not rewritten after Backspace under cut").toEqual([]);

    // Commit without compositionend still finalizes cleanly.
    c.setComposing(false);
    c.put("你好 嗎");
    fire(c.box, "input", { isComposing: true, inputType: "insertFromComposition", data: "嗎" });
    await settle(4);
    expect(c.box.value).toBe("你好 嗎");
  });

  it("chooseRef / # task-ref popup ignores Arrow/Enter keys while composing", async () => {
    vi.resetModules();
    const harness = await import("./helpers/app-harness.js");
    const p = harness.page({ storage: { agend_tour_done: "1" }, matchNarrow: false });
    pages.push(p);
    (globalThis as any).matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    const app = await import("/assets/app-store.js" as string);
    const panel = await import("/ui/js/panel-chat.js" as string);
    let sendCalls = 0;
    const fetch = async (path: string, init?: any) => {
      if (init?.method === "POST" || path.includes("/send")) sendCalls++;
      return {
        ok: true, status: 200,
        json: async () => (path.startsWith("/ui/history") ? { messages: [] } : path.startsWith("/ui/tasks") ? { tasks: [{ code: "M-5944", title: "Zhuyin", status: "open" }] } : {}),
      };
    };
    const stream = fakeStream();
    stream.on("status", app.applyStatus);
    panel.boot({ stream, boot: null, deps: { fetch, toast() {}, setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms) } });
    stream.emit("status", { uptime: 1, instances: [{ name: "fleet-lead", status: "running", state: "idle", backend: "claude-code" }] });
    await p.mount(harness.h("main", { id: "main" }, harness.h(panel.ChatPanel, { route: { panel: "chat", instance: "fleet-lead" }, navKey: "chat|w" })));
    await settle(6);

    const box = p.root.querySelector("#msgIn") as any;
    box.focus(); fire(box, "focusin");
    box.value = "#"; box.selectionStart = 1; box.selectionEnd = 1;
    fire(box, "input", { inputType: "insertText", data: "#" });
    await new Promise((r) => setTimeout(r, 150)); await settle(6);

    // Start composition while the # popup is open: ArrowDown and unflagged Enter (keyCode 13, isComposing false)
    // must neither pick a card nor fall through to composerKey/submit.
    fire(box, "compositionstart", { data: "" });
    const arrow = fire(box, "keydown", { key: "ArrowDown", isComposing: false, keyCode: 40 });
    const enter229 = fire(box, "keydown", { key: "Enter", isComposing: false, keyCode: 229 });
    const enterPlain = fire(box, "keydown", { key: "Enter", isComposing: false, keyCode: 13 });
    await settle(4);
    expect(arrow.defaultPrevented).toBe(false);
    expect(enter229.defaultPrevented).toBe(false);
    expect(enterPlain.defaultPrevented).toBe(false);
    expect(box.value).toBe("#");
    expect(sendCalls, "unflagged Enter while composing must not submit draft").toBe(0);
  });

  it("guest slash command submission does not throw when inst.commands is missing", async () => {
    vi.resetModules();
    const harness = await import("./helpers/app-harness.js");
    const p = harness.page({ url: "http://127.0.0.1:19280/ui/chat/fleet-lead", storage: { agend_tour_done: "1" }, matchNarrow: false });
    pages.push(p);
    p.document.body.setAttribute("data-tier", "guest");
    (globalThis as any).matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    const app = await import("/assets/app-store.js" as string);
    const panel = await import("/ui/js/panel-chat.js" as string);
    let sendCalls = 0;
    const fetch = async (path: string, init?: any) => {
      if (init?.method === "POST") sendCalls++;
      return { ok: true, status: 200, json: async () => (path.startsWith("/ui/history") ? { messages: [] } : {}) };
    };
    const stream = fakeStream();
    stream.on("status", app.applyStatus);
    panel.boot({ stream, boot: null, deps: { fetch, toast() {}, setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms) } });
    stream.emit("status", { uptime: 1, instances: [{ name: "fleet-lead", status: "running", state: "idle", backend: "claude-code" }] });
    await p.mount(harness.h("main", { id: "main" }, harness.h(panel.ChatPanel, { route: { panel: "chat", instance: "fleet-lead" }, navKey: "chat|w" })));
    await settle(6);

    const box = p.root.querySelector("#msgIn") as any;
    box.focus(); fire(box, "focusin");
    box.value = "/status"; box.selectionStart = 7; box.selectionEnd = 7;
    fire(box, "input", { inputType: "insertText", data: "/status" });
    await settle(4);
    expect(() => fire(box, "keydown", { key: "Enter", keyCode: 13 })).not.toThrow();
    await settle(4);
    expect(sendCalls, "disallowed guest slash command refused without sending").toBe(0);
    expect(box.value, "draft kept to edit after refusal").toBe("/status");
  });
});

describe("M-5944: Hub room composer never reads selectionStart/End inside compositionstart", () => {
  it("compositionstart uses prior caret instead of querying selectionStart/selectionEnd", async () => {
    vi.resetModules();
    const harness = await import("./helpers/app-harness.js");
    const pg = harness.page({ storage: { agend_tour_done: "1" } });
    pages.push(pg);
    const { RoomComposer } = await import("/ui/js/hub-room-composer.js" as string);
    await pg.mount(harness.h(RoomComposer, {
      store: { send: vi.fn() },
      detail: { room: { id: "r1", kind: "group", name: "Room" }, me: { id: "me" }, settings: {}, members: [] },
    }));
    await settle(4);
    const box = pg.root.querySelector("textarea") as any;
    box.value = "hi "; box.selectionStart = 3; box.selectionEnd = 3;
    box.focus(); fire(box, "focusin");

    let reads = 0;
    Object.defineProperty(box, "selectionStart", { configurable: true, get() { reads++; return 3; }, set() {} });
    Object.defineProperty(box, "selectionEnd", { configurable: true, get() { reads++; return 3; }, set() {} });

    fire(box, "compositionstart", { data: "" });
    fire(box, "beforeinput", { isComposing: true, inputType: "insertCompositionText", data: "ㄐ" });
    fire(box, "input", { isComposing: true, inputType: "insertCompositionText", data: "ㄐ" });
    expect(reads, "no selection reads in compositionstart or composing inputs").toBe(0);
  });

  it("RoomComposer implicit composition clears on commit without compositionend so Enter submits", async () => {
    vi.resetModules();
    const harness = await import("./helpers/app-harness.js");
    const pg = harness.page({ storage: { agend_tour_done: "1" }, matchNarrow: false });
    pages.push(pg);
    (globalThis as any).matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    const send = vi.fn(async () => ({ ok: true }));
    const { RoomComposer } = await import("/ui/js/hub-room-composer.js" as string);
    await pg.mount(harness.h(RoomComposer, {
      store: { send },
      detail: { room: { id: "r1", kind: "group", name: "Room" }, me: { id: "me" }, settings: {}, members: [] },
    }));
    await settle(4);
    const box = pg.root.querySelector("textarea") as any;
    box.focus(); fire(box, "focusin");

    // Implicit composition with no compositionstart and no compositionend.
    box.value = "ㄐ"; box.selectionStart = 1; box.selectionEnd = 1;
    fire(box, "input", { isComposing: true, inputType: "insertCompositionText", data: "ㄐ" });
    box.value = "機"; box.selectionStart = 1; box.selectionEnd = 1;
    fire(box, "input", { isComposing: false, inputType: "insertFromComposition", data: "機" });
    await settle(4);
    box.value = "機!"; box.selectionStart = 2; box.selectionEnd = 2;
    fire(box, "input", { isComposing: false, inputType: "insertText", data: "!" });
    await settle(4);

    fire(box, "keydown", { key: "Enter", keyCode: 13 });
    await settle(4);
    expect(send, "RoomComposer Enter submits after implicit commit without compositionend").toHaveBeenCalledTimes(1);
  });

  it("S-1616: the Hub's working line above the box waits while an IME composes in it, and goes on after", async () => {
    vi.resetModules();
    const harness = await import("./helpers/app-harness.js");
    const pg = harness.page({ url: "http://127.0.0.1:19280/ui/hub", storage: { agend_tour_done: "1" }, matchNarrow: false });
    pages.push(pg);
    (globalThis as any).matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    const { RoomComposer } = await import("/ui/js/hub-room-composer.js" as string);
    const { DirectStatusBar } = await import("/ui/js/hub-room-thread.js" as string);
    const imeRef: { current: null | (() => boolean) } = { current: null };
    let drawn = 0;
    const statusOf = () => { drawn += 1; return { kind: "working", text: "Working", since: Date.now() - 5000 }; };
    const detail = { room: { id: "r1", kind: "direct", name: "Room" }, me: { id: "me" }, settings: {}, members: [] };
    await pg.mount(harness.h("div", null, harness.h(DirectStatusBar, { imeRef, statusOf }), harness.h(RoomComposer, { imeRef, store: { send: async () => ({ ok: true }) }, detail })));
    await settle(4);
    const box = pg.root.querySelector("textarea") as any;
    box.focus(); fire(box, "focusin");
    fire(box, "compositionstart", { data: "" });
    const before = drawn;
    await new Promise((r) => setTimeout(r, 1300)); await settle();
    expect(drawn - before, "nothing drawn above the box mid-composition").toBe(0);
    fire(box, "compositionend", { data: "機" });
    await vi.waitFor(() => expect(drawn).toBeGreaterThan(before), { timeout: 3000, interval: 50 });
  });

  it("RoomComposer keeps mid-text caret after click + 229 keydown so composing before an @mention shifts bindings cleanly", async () => {
    vi.resetModules();
    const harness = await import("./helpers/app-harness.js");
    const pg = harness.page({ storage: { agend_tour_done: "1" }, matchNarrow: false });
    pages.push(pg);
    (globalThis as any).matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    const send = vi.fn(async () => ({ ok: true }));
    const insertRef: { current: ((text: string, bind?: { id: string; name: string }) => void) | null } = { current: null };
    const { RoomComposer } = await import("/ui/js/hub-room-composer.js" as string);
    await pg.mount(harness.h(RoomComposer, {
      store: { send },
      insertRef,
      detail: {
        room: { id: "r1", kind: "group", name: "Room" },
        me: { id: "me" },
        settings: {},
        members: [{ id: "ext-1", kind: "external", name: "Bot", displayName: "Bot" }],
      },
    }));
    await settle(4);
    const box = pg.root.querySelector("textarea") as any;
    box.focus(); fire(box, "focusin");

    // Insert a bound external @Bot mention at offset 0: "@Bot ".
    insertRef.current?.("@Bot", { id: "ext-1", name: "Bot" });
    await settle(4);
    expect(box.value).toBe("@Bot ");

    // Click at offset 0 (before @Bot) inside the already-focused box, then press an IME key (keyCode 229).
    let sel = 0, reads = 0, composing = false;
    Object.defineProperty(box, "selectionStart", { configurable: true, get() { if (composing) reads++; return sel; }, set(v) { sel = v; } });
    Object.defineProperty(box, "selectionEnd", { configurable: true, get() { if (composing) reads++; return sel; }, set(v) { sel = v; } });
    fire(box, "pointerup");
    fire(box, "click");
    composing = true;
    fire(box, "keydown", { key: "Process", keyCode: 229, isComposing: true });
    fire(box, "compositionstart", { data: "" });
    expect(reads, "no selection reads on 229 keydown or compositionstart").toBe(0);

    // Commit "機 " before "@Bot ": bound mention offset shifts from 0 to 2.
    composing = false;
    box.value = "機 @Bot "; sel = 2;
    fire(box, "compositionend", { data: "機 " });
    await settle(2);
    fire(box, "input", { isComposing: false, inputType: "insertFromComposition", data: "機 " });
    await settle(4);

    fire(box, "keydown", { key: "Enter", keyCode: 13 });
    await settle(4);
    expect(send).toHaveBeenCalledTimes(1);
    const call = send.mock.calls[0] as any[];
    expect(call[0]).toBe("機 @Bot");
    expect(call[1]?.bindings, "bound @Bot shifted from offset 0 to 2").toEqual([{ id: "ext-1", name: "Bot", start: 2 }]);
  });
});

describe("M-5944: composer-focus, keyboard-move and app-shell skip while composing", () => {
  it("focusComposerPadding skips removeAllRanges() and focus() when the textarea is already focused", async () => {
    vi.resetModules();
    const harness = await import("./helpers/app-harness.js");
    const pg = harness.page({ storage: { agend_tour_done: "1" } });
    pages.push(pg);
    const { focusComposerPadding } = await import("/assets/composer-focus.js" as string);
    await pg.mount(harness.h("div", { class: "composer", "data-composer-focus": "" }, harness.h("textarea", { id: "box" })));
    await settle();
    const pad = pg.root.querySelector(".composer") as any, box = pg.root.querySelector("#box") as any;
    let cleared = 0, focused = 0;
    (pg.document as any).getSelection = () => ({ removeAllRanges() { cleared++; } });
    const origFocus = box.focus.bind(box);
    box.focus = () => { focused++; origFocus(); };

    // Already focused: keep focus (preventDefault) without clearing selection or refocusing.
    origFocus();
    const ev1: any = { type: "click", target: pad, currentTarget: pad, defaultPrevented: false, button: 0, isPrimary: true, preventDefault() { this.defaultPrevented = true; } };
    focusComposerPadding(ev1, box);
    expect([ev1.defaultPrevented, cleared, focused]).toEqual([true, 0, 0]);

    // Not focused: focuses normally.
    box.blur();
    const ev2: any = { type: "click", target: pad, currentTarget: pad, defaultPrevented: false, button: 0, isPrimary: true, preventDefault() { this.defaultPrevented = true; } };
    focusComposerPadding(ev2, box);
    expect([ev2.defaultPrevented, cleared, focused]).toEqual([true, 1, 1]);
  });

  it("createLift skips raise(), refit() and mine.onfinish while composing, then flushes deferred refit on compositionend", async () => {
    vi.resetModules();
    const harness = await import("./helpers/app-harness.js");
    const pg = harness.page({ storage: { agend_tour_done: "1" } });
    pages.push(pg);
    const roCbs: Array<() => void> = [];
    const origRO = (globalThis as any).ResizeObserver;
    (globalThis as any).ResizeObserver = class {
      constructor(cb: () => void) { roCbs.push(cb); }
      observe() {}
      disconnect() {}
    };
    offs.push(() => { (globalThis as any).ResizeObserver = origRO; });

    const { createLift } = await import("/assets/keyboard-move.js" as string);
    await pg.mount(harness.h("div", { class: "chat-main" },
      harness.h("div", { class: "scroller", id: "sc" }, harness.h("div", { class: "thread", id: "th" })),
      harness.h("div", { class: "dock", id: "dock" }, harness.h("div", { class: "composer-box", id: "cbox" }))));
    await settle();
    const sc = pg.root.querySelector("#sc") as any, th = pg.root.querySelector("#th") as any;
    const dock = pg.root.querySelector("#dock") as any, cbox = pg.root.querySelector("#cbox") as any;
    let thBottom = 500;
    sc.getBoundingClientRect = () => ({ bottom: 700 });
    th.getBoundingClientRect = () => ({ bottom: thBottom });
    cbox.getBoundingClientRect = () => ({ bottom: 830 - parseFloat(dock.style["--kb-lift"] || "0") });
    dock.getBoundingClientRect = () => ({ bottom: 844 - parseFloat(dock.style["--kb-lift"] || "0"), height: 60 });
    const anims: Array<{ onfinish?: () => void }> = [];
    for (const el of [dock, sc]) el.animate = () => { const a = { onfinish: undefined, cancel() {}, effect: {} }; anims.push(a); return a; };

    let composing = false;
    const lift = createLift({ isComposing: () => composing });
    const target = { host: dock, anchor: cbox, hold: null, thread: sc, latest: null, gap: 8 };
    lift.raise(target, 500, 344, true);
    await new Promise((r) => setTimeout(r, 30));
    expect(dock.style["--kb-lift"]).toBe("338px");
    expect(sc.style["--kb-lift"]).toBe("138px");

    // Start composing: raise (candidate bar shrinks view by 44 px), ResizeObserver refit (new message grows thread),
    // and mine.onfinish must all skip DOM/style writes and new animations.
    composing = true;
    const animBefore = anims.length;
    thBottom = 680;
    lift.raise(target, 456, 388, false);
    for (const cb of roCbs) cb();
    for (const a of anims.slice()) a.onfinish?.();
    expect(dock.style["--kb-lift"], "host --kb-lift unchanged while composing").toBe("338px");
    expect(dock.style["--view-h"], "host --view-h unchanged while composing").toBe("500px");
    expect(sc.style["--kb-lift"], "thread --kb-lift unchanged while composing").toBe("138px");
    expect(anims.length, "no new WAAPI animation while composing").toBe(animBefore);

    // Composition ends: flush() applies the deferred thread refit even with no viewport change.
    composing = false;
    lift.flush();
    expect(sc.style["--kb-lift"], "deferred refit flushed after compositionend").toBe("318px");
  });

  it("app-shell settlePan and pressed skip while composing in chat mode, and settlePan runs after compositionend", async () => {
    vi.resetModules();
    const harness = await import("./helpers/app-harness.js");
    const pg = harness.page({ url: "http://127.0.0.1:19280/ui/chat/web-dev", storage: { agend_tour_done: "1", agend_kb_move: "chat" }, matchNarrow: true });
    pages.push(pg);
    (globalThis as any).matchMedia = (q: string) => ({ matches: /max-width|pointer:\s*coarse/.test(q), addEventListener() {}, removeEventListener() {} });
    const subs = new Map<string, Set<() => void>>();
    const vv: any = {
      width: 390, height: 844, offsetTop: 0, scale: 1,
      addEventListener(n: string, fn: () => void) { (subs.get(n) ?? subs.set(n, new Set()).get(n)!).add(fn); },
      removeEventListener(n: string, fn: () => void) { subs.get(n)?.delete(fn); },
      emit(n: string) { for (const fn of [...(subs.get(n) ?? [])]) fn(); },
    };
    pg.window.visualViewport = vv; pg.window.innerHeight = 844;
    const scrolls: number[][] = [];
    pg.window.scrollTo = (x: number, y: number) => { scrolls.push([x, y]); vv.offsetTop = 0; };
    (globalThis as any).fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });

    const { startRouter } = await import("/assets/app-nav.js" as string);
    const { applyStatus } = await import("/assets/app-store.js" as string);
    const { Shell, shellStore } = await import("/assets/app-shell.js" as string);
    shellStore.set({ keyboard: false, kbStill: false });
    startRouter(pg.window);
    applyStatus({ instances: [{ name: "web-dev", status: "running", backend: "claude-code" }] });
    const Stub = {
      Component: () => harness.h("div", { class: "chat-main" },
        harness.h("div", { class: "scroller" }, harness.h("div", { class: "thread" })),
        harness.h("div", { class: "dock", id: "dock", "data-composer-focus": "" },
          harness.h("div", { class: "composer-box", id: "cbox", "data-composer-focus": "" },
            harness.h("div", { class: "composer", id: "cpad", "data-composer-focus": "" },
              harness.h("textarea", { id: "box" }))))),
    };
    await pg.mount(harness.h(Shell, { panels: new Map([["chat", Stub], ["view", Stub], ["fleet", Stub], ["settings", Stub], ["needs", Stub]]), onNewInstance() {} }));
    await settle(4);

    const box = pg.root.querySelector("#box") as any, pad = pg.root.querySelector("#cpad") as any;
    let blurs = 0, focuses = 0;
    const origBlur = box.blur.bind(box), origFocus = box.focus.bind(box);
    box.blur = () => { blurs++; origBlur(); };
    box.focus = () => { focuses++; origFocus(); };

    origFocus(); fire(box, "focusin"); await settle();
    vv.height = 500; vv.offsetTop = 0; vv.emit("resize"); await settle();

    // Start composing, then introduce a pan and simulate pressed() with keyboard=false.
    fire(box, "compositionstart", { data: "" });
    vv.offsetTop = 36; vv.emit("scroll");
    await new Promise((r) => setTimeout(r, 180));
    expect(scrolls, "settlePan skipped scrollTo while composing").toEqual([]);

    shellStore.set({ keyboard: false, kbStill: false });
    await new Promise((r) => setTimeout(r, 850));
    fire(pad, "pointerdown", { pointerType: "touch" });
    fire(pad, "pointerup", { pointerType: "touch" });
    fire(pad, "mousedown", { button: 0 });
    expect([blurs, focuses], "pressed() never blurred or refocused while composing").toEqual([0, 0]);

    // End composition: settlePan now clears the remaining pan once DOWN_HOLD_MS + PAN_SETTLE_MS elapse.
    fire(box, "compositionend", { data: "好" });
    await new Promise((r) => setTimeout(r, 520));
    expect(scrolls.length, "settlePan ran after compositionend").toBeGreaterThan(0);
  });

  it("app-shell flushes ResizeObserver-deferred thread refit on compositionend even after followUntil expires with no viewport change", async () => {
    vi.resetModules();
    const harness = await import("./helpers/app-harness.js");
    const pg = harness.page({ url: "http://127.0.0.1:19280/ui/chat/web-dev", storage: { agend_tour_done: "1", agend_kb_move: "chat" }, matchNarrow: true });
    pages.push(pg);
    (globalThis as any).matchMedia = (q: string) => ({ matches: /max-width|pointer:\s*coarse/.test(q), addEventListener() {}, removeEventListener() {} });
    const roCbs: Array<() => void> = [];
    const origRO = (globalThis as any).ResizeObserver;
    (globalThis as any).ResizeObserver = class {
      constructor(cb: () => void) { roCbs.push(cb); }
      observe() {}
      disconnect() {}
    };
    offs.push(() => { (globalThis as any).ResizeObserver = origRO; });
    const subs = new Map<string, Set<() => void>>();
    const vv: any = {
      width: 390, height: 844, offsetTop: 0, scale: 1,
      addEventListener(n: string, fn: () => void) { (subs.get(n) ?? subs.set(n, new Set()).get(n)!).add(fn); },
      removeEventListener(n: string, fn: () => void) { subs.get(n)?.delete(fn); },
      emit(n: string) { for (const fn of [...(subs.get(n) ?? [])]) fn(); },
    };
    pg.window.visualViewport = vv; pg.window.innerHeight = 844;
    pg.window.scrollTo = () => {};
    (globalThis as any).fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });

    const { startRouter } = await import("/assets/app-nav.js" as string);
    const { applyStatus } = await import("/assets/app-store.js" as string);
    const { Shell, shellStore } = await import("/assets/app-shell.js" as string);
    shellStore.set({ keyboard: false, kbStill: false });
    startRouter(pg.window);
    applyStatus({ instances: [{ name: "web-dev", status: "running", backend: "claude-code" }] });
    const Stub = {
      Component: () => harness.h("div", { class: "chat-main" },
        harness.h("div", { class: "scroller", id: "sc" }, harness.h("div", { class: "thread", id: "th" })),
        harness.h("div", { class: "dock", id: "dock", "data-composer-focus": "" },
          harness.h("div", { class: "composer-box", id: "cbox", "data-composer-focus": "" },
            harness.h("div", { class: "composer", id: "cpad", "data-composer-focus": "" },
              harness.h("textarea", { id: "box" }))))),
    };
    await pg.mount(harness.h(Shell, { panels: new Map([["chat", Stub], ["view", Stub], ["fleet", Stub], ["settings", Stub], ["needs", Stub]]), onNewInstance() {} }));
    await settle(4);

    const sc = pg.root.querySelector("#sc") as any, th = pg.root.querySelector("#th") as any;
    const dock = pg.root.querySelector("#dock") as any, cbox = pg.root.querySelector("#cbox") as any;
    const box = pg.root.querySelector("#box") as any;
    let thBottom = 500;
    sc.getBoundingClientRect = () => ({ bottom: 700 });
    th.getBoundingClientRect = () => ({ bottom: thBottom });
    cbox.getBoundingClientRect = () => ({ bottom: 830 - parseFloat(dock.style["--kb-lift"] || "0") });
    dock.getBoundingClientRect = () => ({ bottom: 844, height: 60 });

    box.focus(); fire(box, "focusin"); await settle();
    vv.height = 500; vv.emit("resize"); await settle();
    expect(sc.style["--kb-lift"]).toBe("138px");

    // Wait past FOLLOW_MS (800 ms), then compose and grow thread via ResizeObserver with NO viewport change.
    await new Promise((r) => setTimeout(r, 850));
    fire(box, "compositionstart", { data: "" });
    thBottom = 680;
    for (const cb of roCbs) cb();
    expect(sc.style["--kb-lift"], "thread refit deferred while composing").toBe("138px");

    fire(box, "compositionend", { data: "好" });
    expect(sc.style["--kb-lift"], "deferred thread refit flushed on compositionend after followUntil").toBe("318px");
  });

  it("push mode: unpan skips scrollTo while composing, and active compositionupdate keeps imeOpen from dropping .kb-open", async () => {
    vi.resetModules();
    const harness = await import("./helpers/app-harness.js");
    const pg = harness.page({ url: "http://127.0.0.1:19280/ui/chat/web-dev", storage: { agend_tour_done: "1", agend_kb_move: "push" }, matchNarrow: true });
    pages.push(pg);
    (globalThis as any).matchMedia = (q: string) => ({ matches: /max-width|pointer:\s*coarse/.test(q), addEventListener() {}, removeEventListener() {} });
    const subs = new Map<string, Set<() => void>>();
    const vv: any = {
      width: 390, height: 844, offsetTop: 0, scale: 1,
      addEventListener(n: string, fn: () => void) { (subs.get(n) ?? subs.set(n, new Set()).get(n)!).add(fn); },
      removeEventListener(n: string, fn: () => void) { subs.get(n)?.delete(fn); },
      emit(n: string) { for (const fn of [...(subs.get(n) ?? [])]) fn(); },
    };
    pg.window.visualViewport = vv; pg.window.innerHeight = 844;
    const scrolls: number[][] = [];
    pg.window.scrollTo = (x: number, y: number) => { scrolls.push([x, y]); vv.offsetTop = 0; };
    (globalThis as any).fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });

    const { startRouter } = await import("/assets/app-nav.js" as string);
    const { applyStatus } = await import("/assets/app-store.js" as string);
    const { Shell, shellStore } = await import("/assets/app-shell.js" as string);
    shellStore.set({ keyboard: false, kbStill: false });
    startRouter(pg.window);
    applyStatus({ instances: [{ name: "web-dev", status: "running", backend: "claude-code" }] });
    const Stub = { Component: () => harness.h("div", null, harness.h("textarea", { id: "box" })) };
    await pg.mount(harness.h(Shell, { panels: new Map([["chat", Stub], ["view", Stub], ["fleet", Stub], ["settings", Stub], ["needs", Stub]]), onNewInstance() {} }));
    await settle(4);

    const box = pg.root.querySelector("#box") as any;
    box.focus(); fire(box, "focusin"); await settle();
    vv.height = 500; vv.offsetTop = 0; vv.emit("resize"); await settle();
    expect(shellStore.get().keyboard).toBe(true);

    // Start composing: pan + transient full-height viewport during active composition updates must neither scrollTo nor drop kb-open.
    fire(box, "compositionstart", { data: "" });
    vv.offsetTop = 40; vv.emit("scroll");
    expect(scrolls, "push unpan skipped while composing").toEqual([]);

    vv.height = 844; vv.emit("resize");
    for (let i = 0; i < 8; i++) {
      await new Promise((r) => setTimeout(r, 150));
      fire(box, "compositionupdate", { data: "ㄐ" });
    }
    expect(shellStore.get().keyboard, "active compositionupdate kept kb-open from dropping").toBe(true);

    // End composition: pan clears.
    vv.height = 500; vv.offsetTop = 40;
    fire(box, "compositionend", { data: "機" }); await settle();
    await new Promise((r) => setTimeout(r, 380));
    expect(scrolls.length, "push unpan ran after compositionend").toBeGreaterThan(0);
  });

  it("holdsTap keeps [data-composer-focus] padding taps in tapQueue so a grazed padding tap does not drop lift before click", async () => {
    vi.resetModules();
    const harness = await import("./helpers/app-harness.js");
    const pg = harness.page({ url: "http://127.0.0.1:19280/ui/chat/web-dev", storage: { agend_tour_done: "1", agend_kb_move: "chat" }, matchNarrow: true });
    pages.push(pg);
    (globalThis as any).matchMedia = (q: string) => ({ matches: /max-width|pointer:\s*coarse/.test(q), addEventListener() {}, removeEventListener() {} });
    const subs = new Map<string, Set<() => void>>();
    const vv: any = {
      width: 390, height: 844, offsetTop: 0, scale: 1,
      addEventListener(n: string, fn: () => void) { (subs.get(n) ?? subs.set(n, new Set()).get(n)!).add(fn); },
      removeEventListener(n: string, fn: () => void) { subs.get(n)?.delete(fn); },
      emit(n: string) { for (const fn of [...(subs.get(n) ?? [])]) fn(); },
    };
    pg.window.visualViewport = vv; pg.window.innerHeight = 844;
    pg.window.scrollTo = () => {};
    (globalThis as any).fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });

    const { startRouter } = await import("/assets/app-nav.js" as string);
    const { applyStatus } = await import("/assets/app-store.js" as string);
    const { Shell, shellStore } = await import("/assets/app-shell.js" as string);
    shellStore.set({ keyboard: false, kbStill: false });
    startRouter(pg.window);
    applyStatus({ instances: [{ name: "web-dev", status: "running", backend: "claude-code" }] });
    const Stub = {
      Component: () => harness.h("div", { class: "chat-main" },
        harness.h("div", { class: "scroller" }, harness.h("div", { class: "thread" })),
        harness.h("div", { class: "dock", id: "dock", "data-composer-focus": "" },
          harness.h("div", { class: "composer-box", id: "cbox", "data-composer-focus": "" },
            harness.h("div", { class: "composer", id: "cpad", "data-composer-focus": "" },
              harness.h("textarea", { id: "box" }))))),
    };
    await pg.mount(harness.h(Shell, { panels: new Map([["chat", Stub], ["view", Stub], ["fleet", Stub], ["settings", Stub], ["needs", Stub]]), onNewInstance() {} }));
    await settle(4);

    const dock = pg.root.querySelector("#dock") as any, cbox = pg.root.querySelector("#cbox") as any;
    const pad = pg.root.querySelector("#cpad") as any, box = pg.root.querySelector("#box") as any;
    cbox.getBoundingClientRect = () => ({ bottom: 830 });
    dock.getBoundingClientRect = () => ({ bottom: 844, height: 60 });

    box.focus(); fire(box, "focusin"); await settle();
    vv.height = 500; vv.emit("resize"); await settle();
    expect(dock.hasAttribute("data-kb-lifted")).toBe(true);

    // Grazed padding tap: focusout on pointerdown must stay in tapQueue (not drop on pointerup).
    fire(pad, "pointerdown", { pointerType: "touch" });
    box.blur(); fire(box, "focusout", { relatedTarget: null });
    fire(pad, "pointerup", { pointerType: "touch" });
    expect(dock.hasAttribute("data-kb-lifted"), "lift stayed intact across pointerup for padding tap").toBe(true);
  });

  it("push mode: imeOpen schedules a recheck at the grace deadline so a dismissed keyboard with no further events drops .kb-open", async () => {
    vi.resetModules();
    const harness = await import("./helpers/app-harness.js");
    const pg = harness.page({ url: "http://127.0.0.1:19280/ui/chat/web-dev", storage: { agend_tour_done: "1", agend_kb_move: "push" }, matchNarrow: true });
    pages.push(pg);
    (globalThis as any).matchMedia = (q: string) => ({ matches: /max-width|pointer:\s*coarse/.test(q), addEventListener() {}, removeEventListener() {} });
    const subs = new Map<string, Set<() => void>>();
    const vv: any = {
      width: 390, height: 844, offsetTop: 0, scale: 1,
      addEventListener(n: string, fn: () => void) { (subs.get(n) ?? subs.set(n, new Set()).get(n)!).add(fn); },
      removeEventListener(n: string, fn: () => void) { subs.get(n)?.delete(fn); },
      emit(n: string) { for (const fn of [...(subs.get(n) ?? [])]) fn(); },
    };
    pg.window.visualViewport = vv; pg.window.innerHeight = 844;
    pg.window.scrollTo = () => {};
    (globalThis as any).fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });

    const { startRouter } = await import("/assets/app-nav.js" as string);
    const { applyStatus } = await import("/assets/app-store.js" as string);
    const { Shell, shellStore } = await import("/assets/app-shell.js" as string);
    shellStore.set({ keyboard: false, kbStill: false });
    startRouter(pg.window);
    applyStatus({ instances: [{ name: "web-dev", status: "running", backend: "claude-code" }] });
    const Stub = { Component: () => harness.h("div", null, harness.h("textarea", { id: "box" })) };
    await pg.mount(harness.h(Shell, { panels: new Map([["chat", Stub], ["view", Stub], ["fleet", Stub], ["settings", Stub], ["needs", Stub]]), onNewInstance() {} }));
    await settle(4);

    const box = pg.root.querySelector("#box") as any;
    box.focus(); fire(box, "focusin"); await settle();
    vv.height = 500; vv.emit("resize"); await settle();
    expect(shellStore.get().keyboard).toBe(true);

    // Keyboard dismisses immediately after a compositionupdate with focus retained, no compositionend, and ONE single resize.
    fire(box, "compositionstart", { data: "" });
    fire(box, "compositionupdate", { data: "ㄐ" });
    vv.height = 844; vv.emit("resize");
    // No further events: grace timer (320 ms) + roomSince hold (320 ms) + downSince hold (320 ms) clears .kb-open automatically.
    await new Promise((r) => setTimeout(r, 1150));
    expect(shellStore.get().keyboard, "dismissed keyboard cleared after grace deadline with no further events").toBe(false);
  });

  it("app-shell tracks implicit composition without compositionstart across viewport resize/pan and flushes on insertFromComposition", async () => {
    vi.resetModules();
    const harness = await import("./helpers/app-harness.js");
    const pg = harness.page({ url: "http://127.0.0.1:19280/ui/chat/web-dev", storage: { agend_tour_done: "1", agend_kb_move: "chat" }, matchNarrow: true });
    pages.push(pg);
    (globalThis as any).matchMedia = (q: string) => ({ matches: /max-width|pointer:\s*coarse/.test(q), addEventListener() {}, removeEventListener() {} });
    const subs = new Map<string, Set<() => void>>();
    const vv: any = {
      width: 390, height: 844, offsetTop: 0, scale: 1,
      addEventListener(n: string, fn: () => void) { (subs.get(n) ?? subs.set(n, new Set()).get(n)!).add(fn); },
      removeEventListener(n: string, fn: () => void) { subs.get(n)?.delete(fn); },
      emit(n: string) { for (const fn of [...(subs.get(n) ?? [])]) fn(); },
    };
    pg.window.visualViewport = vv; pg.window.innerHeight = 844;
    const scrolls: number[][] = [];
    pg.window.scrollTo = (x: number, y: number) => { scrolls.push([x, y]); vv.offsetTop = 0; };
    (globalThis as any).fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });

    const { startRouter } = await import("/assets/app-nav.js" as string);
    const { applyStatus } = await import("/assets/app-store.js" as string);
    const { Shell, shellStore } = await import("/assets/app-shell.js" as string);
    shellStore.set({ keyboard: false, kbStill: false });
    startRouter(pg.window);
    applyStatus({ instances: [{ name: "web-dev", status: "running", backend: "claude-code" }] });
    const Stub = {
      Component: () => harness.h("div", { class: "chat-main" },
        harness.h("div", { class: "scroller" }, harness.h("div", { class: "thread" })),
        harness.h("div", { class: "dock", id: "dock", "data-composer-focus": "" },
          harness.h("div", { class: "composer-box", id: "cbox", "data-composer-focus": "" },
            harness.h("div", { class: "composer", id: "cpad", "data-composer-focus": "" },
              harness.h("textarea", { id: "box" }))))),
    };
    await pg.mount(harness.h(Shell, { panels: new Map([["chat", Stub], ["view", Stub], ["fleet", Stub], ["settings", Stub], ["needs", Stub]]), onNewInstance() {} }));
    await settle(4);

    const dock = pg.root.querySelector("#dock") as any, cbox = pg.root.querySelector("#cbox") as any;
    const box = pg.root.querySelector("#box") as any;
    cbox.getBoundingClientRect = () => ({ bottom: 830 - parseFloat(dock.style["--kb-lift"] || "0") });
    dock.getBoundingClientRect = () => ({ bottom: 844, height: 60 });

    box.focus(); fire(box, "focusin"); await settle();
    vv.height = 500; vv.emit("resize"); await settle();
    expect(dock.style["--view-h"]).toBe("500px");

    // Implicit composing input with NO compositionstart: viewport change and pan must not refit or scrollTo.
    fire(box, "input", { isComposing: true, inputType: "insertCompositionText", data: "ㄐ" });
    vv.height = 460; vv.offsetTop = 36; vv.emit("resize"); vv.emit("scroll");
    await new Promise((r) => setTimeout(r, 180));
    expect(dock.style["--view-h"], "no lift refit during implicit composition").toBe("500px");
    expect(scrolls, "no settlePan during implicit composition").toEqual([]);

    // Commit without compositionend clears implicit state and flushes both lift and pan.
    fire(box, "input", { isComposing: false, inputType: "insertFromComposition", data: "機" });
    await new Promise((r) => setTimeout(r, 220));
    expect(dock.style["--view-h"], "lift flushed after implicit commit").toBe("460px");
    expect(scrolls.length, "settlePan flushed after implicit commit").toBeGreaterThan(0);
  });

  it("Lumen: composing-flagged insertText after compositionend never latches composing in Fleet, Hub, text-undo, or app-shell", async () => {
    // 1. Fleet chat (chat-composer.js + panel-chat.js + text-undo.js): compositionend -> composing insertText -> plain typing -> Send + Undo.
    vi.resetModules();
    const harness = await import("./helpers/app-harness.js");
    const p = harness.page({ storage: { agend_tour_done: "1" }, matchNarrow: false });
    (globalThis as any).matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    const app = await import("/assets/app-store.js" as string);
    const panel = await import("/ui/js/panel-chat.js" as string);
    const undo = await import("/assets/text-undo.js" as string);
    const offUndo = undo.installTextUndo({ doc: (globalThis as any).document, win: { Event: MiniEvent }, mac: false }) || (() => {});
    const sentFleet: string[] = [];
    const fetch = async (path: string, init?: any) => {
      if (init?.method === "POST" && init?.body) {
        try { const b = JSON.parse(String(init.body)); sentFleet.push(b.message ?? b.text ?? ""); } catch { /* ignore */ }
      }
      return { ok: true, status: 200, json: async () => (path.startsWith("/ui/history") ? { messages: [] } : {}) };
    };
    const stream = fakeStream();
    stream.on("status", app.applyStatus);
    panel.boot({ stream, boot: null, deps: { fetch, toast() {}, setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms) } });
    stream.emit("status", { uptime: 1, instances: [{ name: "fleet-lead", status: "running", state: "idle", backend: "claude-code" }] });
    await p.mount(harness.h("main", { id: "main" }, harness.h(panel.ChatPanel, { route: { panel: "chat", instance: "fleet-lead" }, navKey: "chat|w" })));
    await settle(6);

    const fbox = p.root.querySelector("#msgIn") as any;
    fbox.focus(); fire(fbox, "focusin");
    fire(fbox, "compositionstart", { data: "" });
    fbox.value = "機"; fbox.selectionStart = 1; fbox.selectionEnd = 1;
    fire(fbox, "compositionend", { data: "機" });
    fire(fbox, "input", { isComposing: true, inputType: "insertText", data: "機" });
    fire(fbox, "beforeinput", { isComposing: false, inputType: "insertText", data: "器" });
    fbox.value = "機器"; fbox.selectionStart = 2; fbox.selectionEnd = 2;
    fire(fbox, "input", { isComposing: false, inputType: "insertText", data: "器" });
    await settle(4);
    expect(fbox.value).toBe("機器");
    // text-undo did not latch composing: Ctrl+Z undoes "機器" -> "機", then redo restores "機器".
    undo.step(fbox, false, { Event: MiniEvent });
    expect(fbox.value, "text-undo works after composing-flagged insertText").toBe("機");
    undo.step(fbox, true, { Event: MiniEvent });
    expect(fbox.value).toBe("機器");
    fire(fbox, "keydown", { key: "Enter", keyCode: 13 });
    await settle(4);
    expect(sentFleet, "Fleet chat sent full text").toContain("機器");
    offUndo(); await p.unmount(); p.restore();

    // 2. Hub RoomComposer: compositionend -> composing insertText -> plain typing -> Send.
    vi.resetModules();
    const h2 = await import("./helpers/app-harness.js");
    const pgHub = h2.page({ storage: { agend_tour_done: "1" }, matchNarrow: false });
    (globalThis as any).matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    const hubSend = vi.fn(async () => ({ ok: true }));
    const { RoomComposer } = await import("/ui/js/hub-room-composer.js" as string);
    await pgHub.mount(h2.h(RoomComposer, {
      store: { send: hubSend },
      detail: { room: { id: "r1", kind: "group", name: "Room" }, me: { id: "me" }, settings: {}, members: [] },
    }));
    await settle(4);
    const hbox = pgHub.root.querySelector("textarea") as any;
    hbox.focus(); fire(hbox, "focusin");
    fire(hbox, "compositionstart", { data: "" });
    hbox.value = "機"; hbox.selectionStart = 1; hbox.selectionEnd = 1;
    fire(hbox, "compositionend", { data: "機" });
    fire(hbox, "input", { isComposing: true, inputType: "insertText", data: "機" });
    hbox.value = "機器"; hbox.selectionStart = 2; hbox.selectionEnd = 2;
    fire(hbox, "input", { isComposing: false, inputType: "insertText", data: "器" });
    await settle(4);
    fire(hbox, "keydown", { key: "Enter", keyCode: 13 });
    await settle(4);
    expect(hubSend).toHaveBeenCalledTimes(1);
    expect((hubSend.mock.calls[0] as any[])[0], "Hub RoomComposer sent full text").toBe("機器");
    await pgHub.unmount(); pgHub.restore();

    // 3. app-shell.js: compositionend -> composing insertText does not re-latch composing (unpan runs).
    vi.resetModules();
    const h3 = await import("./helpers/app-harness.js");
    const pgShell = h3.page({ url: "http://127.0.0.1:19280/ui/chat/web-dev", storage: { agend_tour_done: "1", agend_kb_move: "push" }, matchNarrow: true });
    pages.push(pgShell);
    (globalThis as any).matchMedia = (q: string) => ({ matches: /max-width|pointer:\s*coarse/.test(q), addEventListener() {}, removeEventListener() {} });
    const subs = new Map<string, Set<() => void>>();
    const vv: any = {
      width: 390, height: 844, offsetTop: 0, scale: 1,
      addEventListener(n: string, fn: () => void) { (subs.get(n) ?? subs.set(n, new Set()).get(n)!).add(fn); },
      removeEventListener(n: string, fn: () => void) { subs.get(n)?.delete(fn); },
      emit(n: string) { for (const fn of [...(subs.get(n) ?? [])]) fn(); },
    };
    pgShell.window.visualViewport = vv; pgShell.window.innerHeight = 844;
    const scrolls: number[][] = [];
    pgShell.window.scrollTo = (x: number, y: number) => { scrolls.push([x, y]); vv.offsetTop = 0; };
    (globalThis as any).fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });
    const { startRouter } = await import("/assets/app-nav.js" as string);
    const { applyStatus } = await import("/assets/app-store.js" as string);
    const { Shell, shellStore } = await import("/assets/app-shell.js" as string);
    shellStore.set({ keyboard: false, kbStill: false });
    startRouter(pgShell.window);
    applyStatus({ instances: [{ name: "web-dev", status: "running", backend: "claude-code" }] });
    const Stub = { Component: () => h3.h("div", null, h3.h("textarea", { id: "box" })) };
    await pgShell.mount(h3.h(Shell, { panels: new Map([["chat", Stub], ["view", Stub], ["fleet", Stub], ["settings", Stub], ["needs", Stub]]), onNewInstance() {} }));
    await settle(4);
    const sbox = pgShell.root.querySelector("#box") as any;
    sbox.focus(); fire(sbox, "focusin"); await settle();
    vv.height = 500; vv.emit("resize"); await settle();
    fire(sbox, "compositionstart", { data: "" });
    fire(sbox, "compositionend", { data: "機" });
    fire(sbox, "input", { isComposing: true, inputType: "insertText", data: "機" });
    vv.offsetTop = 40; vv.emit("scroll");
    expect(scrolls.length, "app-shell did not latch composing on insertText after compositionend").toBeGreaterThan(0);
  });
});
