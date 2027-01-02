/**
 * M-6012 (follow-on to M-6009 / #6275, Cairn §3 review):
 * 1. Slim layout swaps happen outside the open and close slides (only transforms during slides), in push, box, chat & Hub.
 * 2. Zero box.offsetHeight reads, minHeight writes, or style.height writes for empty/single-line drafts without clipping wraps.
 * 3. Per-composer .kb-composer-focus class replaces :has(.composer-box:focus-within) ancestor rules and holds through close.
 * 4. Blank thread taps keep the phone keyboard open while message bubble taps still dismiss; links/images/selection/scrolls intact.
 * 5. Enabled and disabled Send keep focus; Send while Zhuyin/IME composes keeps focus and sends nothing (policy pending).
 * 6. Touch on composer Attach 📎 opens its menu without blurring #msgIn, while keyboard/VoiceOver focus navigation stays intact.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const mounted: AppPage[] = [];
afterEach(async () => { for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } });

const barCss = () => readFileSync(join(import.meta.dirname, "..", "src", "ui", "shared", "chat-work-bar.css"), "utf8");
const hubCss = () => readFileSync(join(import.meta.dirname, "..", "src", "ui", "shared", "hub-chat.css"), "utf8");

describe("M-6012: smooth phone keyboard slides, per-composer focus, zero-write single-line, IME Send, Attach menu & blank tap", () => {
  it("CSS replaces :has(.composer-box:focus-within) and :has(.chat-main > .dock...) with .kb-composer-focus / [data-kb-slim] and holds through [data-kb-closing]", () => {
    const bar = barCss().slice(barCss().indexOf("/* M-6009"));
    const hub = hubCss().slice(hubCss().indexOf("/* M-6009"));
    expect(bar).not.toContain(":has(.composer-box:focus-within)");
    expect(bar).not.toContain(":has(.chat-main > .dock");
    expect(bar).toContain(".shell:is(.kb-open, [data-kb-still], [data-kb-opening], [data-kb-closing]):not(.sb-open) .p-chat.kb-composer-focus > .panel-head");
    expect(bar).toContain(".p-chat[data-kb-slim] > .panel-head");
    expect(bar).toContain(".p-chat[data-kb-slim] .dock:not([data-kb-held])::after");
    expect(hub).not.toContain(":has(.composer-box:focus-within)");
    expect(hub).toContain(".shell:is(.kb-open, [data-kb-opening], [data-kb-closing]):not(.sb-open) .hub-chat.kb-composer-focus .hub-chat-head");
  });

  it("chat & box modes apply data-kb-slim before open measurement, hold slim/held/head-held through close slide, and handle rapid reopen, stale onfinish, drop(true) & reduced motion", async () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui/chat/web-dev", storage: { agend_tour_done: "1" }, matchNarrow: true });
    mounted.push(pg);
    const g = globalThis as any;
    const origMatch = g.matchMedia, origRO = g.ResizeObserver, origRAF = g.requestAnimationFrame, origCAF = g.cancelAnimationFrame;
    let reduceMotion = false;
    g.matchMedia = (q: string) => ({ matches: /prefers-reduced-motion:\s*reduce/.test(q) ? reduceMotion : /pointer:\s*coarse|max-width:\s*899px/.test(q), addEventListener() {}, removeEventListener() {} });
    const roCbs: Array<() => void> = [];
    g.ResizeObserver = class { constructor(cb: () => void) { roCbs.push(cb); } observe() {} unobserve() {} disconnect() {} };
    g.requestAnimationFrame = (cb: () => void) => { cb(); return 1; };
    g.cancelAnimationFrame = () => {};

    try {
      const { createLift, liftOf, setKbMove } = await import("/assets/keyboard-move.js" as string);

      // Helper to attach mock WAAPI .animate() returning controllable Animation objects.
      const attachAnim = (el: any) => {
        const list: Array<{ cancelled: boolean; onfinish: (() => void) | null; cancel: () => void; effect: { setKeyframes: ReturnType<typeof vi.fn> } }> = [];
        el.animate = () => {
          const anim = { cancelled: false, onfinish: null as (() => void) | null, cancel() { this.cancelled = true; }, effect: { setKeyframes: vi.fn() } };
          list.push(anim);
          return anim;
        };
        return list;
      };

      // 1) CHAT MODE: pre-slide slim swap + scrollTop compensation + ResizeObserver no-op on initial delivery + close hold until onfinish.
      setKbMove("chat");
      const panel = pg.document.createElement("div") as any; panel.setAttribute("class", "panel p-chat");
      const main = pg.document.createElement("div") as any; main.setAttribute("class", "chat-main");
      const scroller = pg.document.createElement("div") as any; scroller.setAttribute("class", "scroller");
      const thread = pg.document.createElement("div") as any; thread.setAttribute("class", "thread");
      const dock = pg.document.createElement("div") as any; dock.setAttribute("class", "dock");
      const box = pg.document.createElement("div") as any; box.setAttribute("class", "composer-box");
      const ta = pg.document.createElement("textarea") as any;
      scroller.appendChild(thread); box.appendChild(ta); dock.appendChild(box);
      main.appendChild(scroller); main.appendChild(dock); panel.appendChild(main); pg.document.body.appendChild(panel);

      let scH = 620, listH = 1800, scTop = listH - scH, scRectReads = 0;
      let slimBeforePlace = false;
      Object.defineProperty(scroller, "clientHeight", { configurable: true, get: () => (panel.hasAttribute("data-kb-slim") ? 760 : scH) });
      Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: () => listH });
      Object.defineProperty(scroller, "scrollTop", { configurable: true, get: () => scTop, set: (v: number) => { scTop = v; } });
      Object.defineProperty(thread, "clientHeight", { configurable: true, get: () => listH });
      scroller.getBoundingClientRect = () => { scRectReads++; return { top: 28, bottom: 788, height: 760, left: 0, right: 390, width: 390 }; };
      thread.getBoundingClientRect = () => ({ top: 28, bottom: 788, height: 760, left: 0, right: 390, width: 390 });
      box.getBoundingClientRect = () => { slimBeforePlace = panel.hasAttribute("data-kb-slim"); return { top: 792, bottom: 836, height: 44, left: 0, right: 390, width: 390 }; };

      const dockAnims = attachAnim(dock), scAnims = attachAnim(scroller);
      const lift = createLift();
      lift.raise(liftOf(ta), 480, 364, true);

      expect(slimBeforePlace, "chat mode applies data-kb-slim BEFORE measuring own/freeRoom").toBe(true);
      expect(scTop, "pinned scroller scrollTop compensated immediately on pre-slide swap").toBe(1800 - 760);
      expect(dock.hasAttribute("data-kb-lifted")).toBe(true);

      // Spurious initial ResizeObserver callback with unchanged heights causes zero rect reads and zero setKeyframes.
      scRectReads = 0;
      for (const cb of roCbs) cb();
      expect(scRectReads, "initial unchanged ResizeObserver does zero rect reads during open slide").toBe(0);
      expect(dockAnims[0]!.effect.setKeyframes, "zero setKeyframes during open slide").not.toHaveBeenCalled();

      // Close slide: data-kb-slim and data-kb-dropping stay ON until the last WAAPI onfinish fires.
      lift.drop(false);
      expect(dock.hasAttribute("data-kb-lifted"), "data-kb-lifted cleared on drop").toBe(false);
      expect(dock.hasAttribute("data-kb-dropping"), "data-kb-dropping held during close slide").toBe(true);
      expect(panel.hasAttribute("data-kb-slim"), "data-kb-slim held during close slide").toBe(true);

      const closeDockAnim = dockAnims.at(-1)!;
      const closeScAnim = scAnims.at(-1)!;
      // First element finishing does NOT drop slim while second animation is still running.
      closeDockAnim.onfinish?.();
      expect(panel.hasAttribute("data-kb-slim"), "slim stays until ALL close animations finish").toBe(true);
      // Last element finishing restores chrome once and compensates pinned scrollTop.
      closeScAnim.onfinish?.();
      expect(panel.hasAttribute("data-kb-slim"), "slim cleared once close slide finishes").toBe(false);
      expect(dock.hasAttribute("data-kb-dropping"), "data-kb-dropping cleared once close slide finishes").toBe(false);
      expect(scTop, "pinned scrollTop compensated after full chrome returns").toBe(1800 - 620);

      // Rapid reopen mid-close: cancels close, ignores stale onfinish, stays slim and open.
      lift.raise(liftOf(ta), 480, 364, true);
      lift.drop(false);
      const staleDock = dockAnims.at(-1)!, staleSc = scAnims.at(-1)!;
      expect(panel.hasAttribute("data-kb-slim")).toBe(true);
      lift.raise(liftOf(ta), 480, 364, true);
      expect(staleDock.cancelled, "rapid reopen cancels in-flight close animation").toBe(true);
      expect(dock.hasAttribute("data-kb-dropping"), "dropping marker cleared on reopen").toBe(false);
      expect(panel.hasAttribute("data-kb-slim"), "slim stays on through reopen").toBe(true);
      // Stale completion firing late must NOT clear the active slim state.
      staleDock.onfinish?.(); staleSc.onfinish?.();
      expect(panel.hasAttribute("data-kb-slim"), "stale close onfinish ignored").toBe(true);

      // Immediate close drop(true) mid-drop clears immediately.
      lift.drop(false);
      expect(panel.hasAttribute("data-kb-slim")).toBe(true);
      lift.drop(true);
      expect(panel.hasAttribute("data-kb-slim"), "drop(true) clears mid-drop immediately").toBe(false);
      expect(dock.hasAttribute("data-kb-dropping")).toBe(false);

      // Reduced motion clears immediately on drop(false) with no deferred state.
      reduceMotion = true;
      lift.raise(liftOf(ta), 480, 364, true);
      expect(panel.hasAttribute("data-kb-slim")).toBe(true);
      lift.drop(false);
      expect(panel.hasAttribute("data-kb-slim"), "reduced motion restores immediately").toBe(false);
      reduceMotion = false;

      // 2) BOX MODE: holds data-kb-head-held, data-kb-held, data-kb-slim through close slide and preserves closed headH on rapid reopen.
      setKbMove("box");
      const head = pg.document.createElement("header") as any; head.setAttribute("class", "panel-head");
      head.getBoundingClientRect = () => ({ top: 0, bottom: panel.hasAttribute("data-kb-slim") ? 28 : 48, height: panel.hasAttribute("data-kb-slim") ? 28 : 48, left: 0, right: 390, width: 390 });
      panel.insertBefore(head, main);
      dock.getBoundingClientRect = () => ({ top: 700, bottom: 844, height: 144, left: 0, right: 390, width: 390 });
      const boxAnims = attachAnim(box);
      const boxLift = createLift();
      boxLift.raise(liftOf(ta), 480, 364, true);
      expect(panel.style["--kb-head-h"]).toBe("48px");
      expect(dock.hasAttribute("data-kb-held")).toBe(true);
      boxLift.drop(false);
      expect(panel.hasAttribute("data-kb-head-held"), "box head reservation stays during close slide").toBe(true);
      expect(dock.hasAttribute("data-kb-held"), "box dock hold stays during close slide").toBe(true);
      expect(panel.hasAttribute("data-kb-slim"), "box slim stays during close slide").toBe(true);
      // Rapid reopen mid-close keeps the original closed 48px headH (does not re-measure slim 28px header).
      boxLift.raise(liftOf(ta), 480, 364, true);
      expect(panel.style["--kb-head-h"], "rapid reopen preserves closed 48px headH instead of slim 28px").toBe("48px");
      boxLift.drop(false);
      boxAnims.at(-1)!.onfinish?.();
      expect(panel.hasAttribute("data-kb-head-held"), "box head reservation released after close finishes").toBe(false);
      expect(dock.hasAttribute("data-kb-held"), "box dock hold released after close finishes").toBe(false);
      expect(panel.hasAttribute("data-kb-slim"), "box slim released after close finishes").toBe(false);
      setKbMove("push");
    } finally {
      g.matchMedia = origMatch; g.ResizeObserver = origRO; g.requestAnimationFrame = origRAF; g.cancelAnimationFrame = origCAF;
    }
  });

  it("fitComposerHeight and rowKey perform zero box.offsetHeight reads and zero style writes for empty/single-line edits, while never clipping wrapped drafts", async () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui/chat/web-dev", storage: { agend_tour_done: "1" }, matchNarrow: true });
    mounted.push(pg);
    const { ComposerInput } = await import("/assets/chat-composer.js" as string);
    const { useState } = await import("/assets/app-html.js" as string);

    let setRowKey!: (v: boolean) => void;
    let setDraft!: (v: string) => void;
    const Host = () => {
      const [kb, setKb] = useState(false);
      const [val, setVal] = useState("");
      setRowKey = setKb; setDraft = setVal;
      return h("div", { class: "composer-box" }, h(ComposerInput, {
        value: val,
        placeholder: "Message…",
        onValue: setVal,
        send: { hidden: false, disabled: !val, label: "Send", onClick() {} },
        rowKey: kb,
      }));
    };
    await pg.mount(h(Host, {}));
    await settle(2);

    const box = pg.root.querySelector(".composer-box") as any;
    const ta = pg.root.querySelector("#msgIn") as any;
    let boxReads = 0, minWrites = 0, hWrites = 0;
    let curH = ta.style.height, curMin = box.style.minHeight ?? "";
    let clientH = 32, scrollH = 32;
    Object.defineProperty(box, "offsetHeight", { configurable: true, get: () => { boxReads++; return 44; } });
    Object.defineProperty(box.style, "minHeight", { configurable: true, get: () => curMin, set: (v: string) => { minWrites++; curMin = v; } });
    Object.defineProperty(ta.style, "height", { configurable: true, get: () => curH, set: (v: string) => { hWrites++; curH = v; } });
    Object.defineProperty(ta, "clientHeight", { configurable: true, get: () => clientH });
    Object.defineProperty(ta, "scrollHeight", { configurable: true, get: () => scrollH });

    // 1. Empty rowKey toggle -> 0 reads, 0 writes.
    setRowKey(true); await settle(2);
    expect([boxReads, minWrites, hWrites], "empty rowKey toggle: zero reads/writes").toEqual([0, 0, 0]);

    // 2. Single-line typing (both adding AND deleting) -> 0 reads, 0 writes.
    for (const text of ["a", "ab", "abc", "ab", "a", "x"]) {
      setDraft(text); await settle(2);
    }
    expect([boxReads, minWrites, hWrites], "single-line add/delete/replace: zero reads/writes").toEqual([0, 0, 0]);

    // 3. Single-line rowKey toggle -> 0 reads, 0 writes.
    setRowKey(false); await settle(2);
    expect([boxReads, minWrites, hWrites], "single-line rowKey toggle: zero reads/writes").toEqual([0, 0, 0]);

    // 4. Single paragraph WITHOUT newline wraps to 2 lines (scrollHeight > clientHeight) -> grows immediately, never clipped!
    scrollH = 56;
    setDraft("a long single paragraph without any newline that wraps onto a second line"); await settle(2);
    expect(curH, "wrapping single paragraph grows to 56px").toBe("56px");
    expect(boxReads, "wrap growth does not even need box.offsetHeight").toBe(0);

    // 5. Wrapped draft DOES refit on rowKey toggle so it is never clipped.
    clientH = 56; scrollH = 68;
    setRowKey(true); await settle(2);
    expect(curH, "wrapped draft re-measures on rowKey toggle").toBe("68px");
  });

  it("Send keeps focus (enabled & disabled), and Send while Zhuyin/IME composes keeps focus and sends nothing (never queues on blur)", async () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui/chat/web-dev", storage: { agend_tour_done: "1" }, matchNarrow: true });
    mounted.push(pg);
    const { ComposerInput } = await import("/assets/chat-composer.js" as string);
    const { useState } = await import("/assets/app-html.js" as string);

    const sent: string[] = [];
    let setValExt!: (v: string) => void;
    const Host = () => {
      const [val, setVal] = useState("");
      setValExt = setVal;
      return h("div", { class: "composer-box" }, h(ComposerInput, {
        value: val,
        placeholder: "Message…",
        onValue: setVal,
        send: { hidden: false, disabled: !val.trim(), label: "Send", onClick: () => sent.push(val) },
      }));
    };
    await pg.mount(h(Host, {}));
    await settle(2);

    const comp = pg.root.querySelector(".composer") as any;
    const ta = pg.root.querySelector("#msgIn") as any;
    const btn = pg.root.querySelector("#sendBtn") as any;
    btn.getBoundingClientRect = () => ({ left: 340, right: 384, top: 800, bottom: 844, width: 44, height: 44 });
    ta.focus();
    expect(pg.document.activeElement).toBe(ta);

    // 1. Candidate-only Zhuyin (value "", Send disabled): mousedown & touch tap over disabled Send prevent blur and send nothing.
    expect(btn.disabled).toBe(true);
    fire(ta, "compositionstart", { data: "" });
    ta.value = "ㄓ";
    fire(ta, "input", { isComposing: true, inputType: "insertCompositionText", data: "ㄓ" });
    const disMouse = fire(comp, "mousedown", { button: 0, clientX: 360, clientY: 820 });
    expect(disMouse.defaultPrevented, "mousedown over disabled Send prevents blur").toBe(true);
    fire(comp, "touchstart", { touches: [{ clientX: 360, clientY: 820 }] });
    const disTouch = fire(comp, "touchend", { changedTouches: [{ clientX: 360, clientY: 820 }], cancelable: true });
    expect(disTouch.defaultPrevented, "stationary touch over disabled Send prevents blur").toBe(true);
    expect(pg.document.activeElement).toBe(ta);
    expect(sent).toEqual([]);
    ta.value = "";
    fire(ta, "compositionend", { data: "" }); await settle(2);

    // 2. Committed prefix "今天" (Send enabled!) + active Zhuyin composing "ㄓ": tap Send keeps focus and sends NOTHING.
    setValExt("今天"); await settle(2);
    expect(btn.disabled).toBe(false);
    fire(ta, "compositionstart", { data: "" });
    ta.value = "今天ㄓ";
    fire(ta, "input", { isComposing: true, inputType: "insertCompositionText", data: "ㄓ" });
    const enMouse = fire(btn, "mousedown", { button: 0 });
    expect(enMouse.defaultPrevented, "mousedown on enabled Send prevents blur").toBe(true);
    fire(btn, "click", { button: 0 }); await settle(2);
    expect(sent, "Send while composing sends nothing (no partial prefix)").toEqual([]);
    expect(pg.document.activeElement, "focus stays on textarea").toBe(ta);

    // Blur later must NOT trigger a queued send.
    fire(ta, "blur"); await settle(2);
    expect(sent, "later blur does not fire a surprise queued send").toEqual([]);

    // 2b. Prism P2: Send touch press during composition -> pointerup -> compositionend -> delayed touch click (50 ms later) -> STILL sends NOTHING!
    fire(ta, "compositionstart", { data: "" });
    ta.value = "今天ㄓ";
    fire(ta, "input", { isComposing: true, inputType: "insertCompositionText", data: "ㄓ" });
    fire(btn, "pointerdown", { pointerType: "touch" });
    fire(btn, "pointerup", { pointerType: "touch" });
    ta.value = "今天找";
    fire(ta, "compositionend", { data: "找" }); await settle(2);
    await new Promise((r) => setTimeout(r, 50));
    fire(btn, "mousedown", { button: 0 });
    fire(btn, "click", { button: 0, detail: 1 }); await settle(2);
    expect(sent, "delayed touch click after pointerup + compositionend still sends nothing").toEqual([]);

    // 2c. Lumen note #1: mouse press on Send during composition released OFF the button (no pointerup/click on Send),
    // then commit, then fresh mouse click on Send works on the very first click (never ignored once).
    fire(ta, "compositionstart", { data: "" });
    ta.value = "今天找ㄅ";
    fire(ta, "input", { isComposing: true, inputType: "insertCompositionText", data: "ㄅ" });
    fire(btn, "pointerdown", { pointerType: "mouse" });
    // Released outside #sendBtn (so neither pointerup nor click fires on btn).
    ta.value = "今天找";
    fire(ta, "compositionend", { data: "找" }); await settle(2);

    // 3. After committing "今天找", a fresh Send click/tap works on the first try and keeps focus.
    ta.focus();
    ta.value = "今天找";
    fire(ta, "input", { target: ta }); await settle(2);
    fire(btn, "pointerdown", { pointerType: "mouse" });
    const md2 = fire(btn, "mousedown", { button: 0 });
    expect(md2.defaultPrevented).toBe(true);
    fire(btn, "pointerup", { pointerType: "mouse" });
    fire(btn, "click", { button: 0, detail: 1 }); await settle(2);
    expect(sent).toEqual(["今天找"]);
    expect(pg.document.activeElement).toBe(ta);

    // 4. With an attachment (Send enabled even when draft text is "") + active Zhuyin composing:
    // tapping or double-tapping Send keeps focus and sends NOTHING, and later blur sends NOTHING.
    const sentAtt: string[] = [];
    let stopFired = 0, isStop = false;
    let rerenderAtt!: () => void;
    const AttHost = () => {
      const [val, setVal] = useState("");
      const [, bump] = useState(0);
      rerenderAtt = () => bump((n: number) => n + 1);
      return h("div", { class: "composer-box" }, h(ComposerInput, {
        ids: { msgIn: "attMsg", sendBtn: "attSend" },
        value: val,
        placeholder: "Message…",
        onValue: setVal,
        send: isStop
          ? { hidden: false, stop: true, disabled: false, label: "Stop", onClick: () => { stopFired++; } }
          : { hidden: false, disabled: false, label: "Send", onClick: () => { sentAtt.push(val || "<file>"); isStop = true; rerenderAtt(); } },
      }));
    };
    await pg.mount(h(AttHost, {})); await settle(2);
    const attTa = pg.root.querySelector("#attMsg") as any;
    const attBtn = pg.root.querySelector("#attSend") as any;
    attTa.focus();
    fire(attTa, "compositionstart", { data: "" });
    attTa.value = "ㄓ";
    fire(attTa, "input", { isComposing: true, inputType: "insertCompositionText", data: "ㄓ" });
    // Double tap while composing with attachment -> sends nothing, keeps focus.
    fire(attBtn, "mousedown", { button: 0 }); fire(attBtn, "click", { button: 0 });
    fire(attBtn, "mousedown", { button: 0 }); fire(attBtn, "click", { button: 0 });
    await settle(2);
    expect(sentAtt, "double-tap Send while composing with attachment sends nothing").toEqual([]);
    expect(pg.document.activeElement).toBe(attTa);
    fire(attTa, "blur"); await settle(2);
    expect(sentAtt, "blur after blocked Send with attachment never queues a send").toEqual([]);
    // After composition commits, Send fires once and immediate second tap of a double tap does NOT trigger Stop (DOUBLE_TAP_MS).
    attTa.focus();
    attTa.value = "檔"; fire(attTa, "compositionend", { data: "檔" }); await settle(2);
    fire(attBtn, "click", { button: 0 }); await settle(2);
    fire(attBtn, "click", { button: 0 }); await settle(2);
    expect(sentAtt, "committed attachment + text sent once").toEqual(["檔"]);
    expect(stopFired, "second tap of double tap does not trigger Stop").toBe(0);
  });

  it("Fleet ChatPanel composer enforces Zhuyin Send policy (composing-only, prefix+composing, attachment, blur)", async () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui/chat/web-dev", storage: { agend_tour_done: "1" }, matchNarrow: true });
    mounted.push(pg);
    const g = globalThis as any, origMatch = g.matchMedia;
    g.matchMedia = (q: string) => ({ matches: /pointer:\s*coarse/.test(q) && !/max-height/.test(q), addEventListener() {}, removeEventListener() {} });
    try {
      const app = await import("/assets/app-store.js" as string);
      const panel = await import("/ui/js/panel-chat.js" as string);
      const sentBodies: any[] = [];
      const fetch = async (path: string, init: { body?: unknown } = {}) => {
        if (path === "/ui/send") sentBodies.push(typeof init.body === "string" ? JSON.parse(init.body) : init.body);
        return { ok: true, status: 200, json: async () => (path.startsWith("/ui/history") ? { messages: [] } : {}) };
      };
      const subs = new Map<string, Array<(d: any) => void>>();
      const stream = { on(n: string, fn: (d: any) => void) { subs.set(n, [...(subs.get(n) ?? []), fn]); return () => {}; }, emit(n: string, d: any) { for (const fn of subs.get(n) ?? []) fn(d); } };
      stream.on("status", app.applyStatus);
      panel.boot({ stream, boot: null, deps: { fetch, toast() {}, setTimeout: () => 0 } });
      stream.emit("status", { uptime: 1, instances: [{ name: "web-dev", status: "running", state: "idle", backend: "claude-code" }] });
      await pg.mount(h("main", { id: "main", tabIndex: -1 }, h(panel.ChatPanel, { route: { panel: "chat", instance: "web-dev" }, navKey: "chat|m6012" })));
      await settle(3);

      const ta = pg.root.querySelector("#msgIn") as any;
      const sendBtn = pg.root.querySelector("#sendBtn") as any;
      ta.focus();
      ta.value = "你好"; fire(ta, "input", { target: ta }); await settle(2);
      fire(ta, "compositionstart", { data: "" });
      ta.value = "你好ㄇ"; fire(ta, "input", { isComposing: true, inputType: "insertCompositionText", data: "ㄇ" });
      fire(sendBtn, "mousedown", { button: 0 }); fire(sendBtn, "click", { button: 0 }); await settle(2);
      expect(sentBodies, "Fleet ChatPanel blocks Send while Zhuyin composes").toEqual([]);
      expect(pg.document.activeElement).toBe(ta);
      ta.value = "你好嗎"; fire(ta, "compositionend", { data: "嗎" }); await settle(2);
      fire(sendBtn, "click", { button: 0 }); await settle(2);
      expect(sentBodies.map((b) => b.message), "Fleet ChatPanel sends full committed text").toEqual(["你好嗎"]);
    } finally {
      g.matchMedia = origMatch;
    }
  });

  it("Attach 📎 menu keeps typing focus on touch (synchronous file picker / secret dialog), while keyboard activation preserves menu focus", async () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui/chat/web-dev", storage: { agend_tour_done: "1" }, matchNarrow: true });
    mounted.push(pg);
    const g = globalThis as any, origMatch = g.matchMedia;
    g.matchMedia = (q: string) => ({ matches: /pointer:\s*coarse/.test(q), addEventListener() {}, removeEventListener() {} });
    try {
      const { ComposerInput } = await import("/assets/chat-composer.js" as string);
      let secretOpened = 0;
      await pg.mount(h("div", { class: "composer-box" }, h(ComposerInput, {
        value: "",
        placeholder: "Message…",
        onValue() {},
        attach: { title: "Attach", menuLabel: "Attach files", onFiles() {} },
        secret: { title: "Send a secret", onClick: () => { secretOpened++; } },
        send: { hidden: false, disabled: true, label: "Send", onClick() {} },
      })));
      await settle(2);

      const ta = pg.root.querySelector("#msgIn") as any;
      const attachBtn = pg.root.querySelector("#attachBtn") as any;
      const fileIn = pg.root.querySelector('input[type="file"]') as any;
      let filePickerSync = 0;
      fileIn.addEventListener("click", () => { filePickerSync++; });

      // 1. Touch tap on 📎 opens menu without blurring #msgIn or stealing focus to first menuitem.
      ta.focus();
      expect(pg.document.activeElement).toBe(ta);
      fire(attachBtn, "pointerdown", { pointerType: "touch" });
      const md = fire(attachBtn, "mousedown", { button: 0 });
      expect(md.defaultPrevented, "touch mousedown on 📎 prevents blur").toBe(true);
      fire(attachBtn, "click", { detail: 1 }); await settle(2);
      const items = pg.root.querySelectorAll('[role="menuitem"]');
      expect(items.length, "2-item menu opened").toBe(2);
      expect(pg.document.activeElement, "#msgIn keeps focus while menu is open").toBe(ta);

      // Choosing 附加檔案 invokes hidden file input synchronously without stealing focus to #attachBtn.
      fire(items[0], "click"); await settle(2);
      expect(filePickerSync, "file picker triggered synchronously").toBe(1);
      expect(pg.document.activeElement, "did not bounce focus onto #attachBtn").not.toBe(attachBtn);

      // Touch open again and choose 傳送機密: secret dialog owns focus (no bounce back to #attachBtn).
      ta.focus();
      fire(attachBtn, "pointerdown", { pointerType: "touch" });
      fire(attachBtn, "mousedown", { button: 0 });
      fire(attachBtn, "click", { detail: 1 }); await settle(2);
      const items2 = pg.root.querySelectorAll('[role="menuitem"]');
      fire(items2[1], "click"); await settle(2);
      expect(secretOpened).toBe(1);
      expect(pg.document.activeElement).not.toBe(attachBtn);

      // 2. Keyboard activation (ArrowDown / Enter) preserves accessible menu focus & Escape return.
      attachBtn.focus();
      fire(attachBtn, "keydown", { key: "ArrowDown" }); await settle(2);
      const kbItems = pg.root.querySelectorAll('[role="menuitem"]');
      expect(kbItems.length).toBe(2);
      expect(pg.document.activeElement, "keyboard open focuses first menuitem").toBe(kbItems[0]);
      fire(kbItems[0], "keydown", { key: "Escape" }); await settle(2);
      expect(pg.document.activeElement, "Escape returns focus to trigger").toBe(attachBtn);
    } finally {
      g.matchMedia = origMatch;
    }
  });

  it("blank thread tap keeps phone keyboard open in Fleet & Hub; message bubbles, links, images, scrolls, swipes and desktop still behave as before", async () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui/chat/web-dev", storage: { agend_tour_done: "1" }, matchNarrow: true });
    mounted.push(pg);
    const g = globalThis as any, origMatch = g.matchMedia;
    let isCoarse = true;
    g.matchMedia = (q: string) => ({ matches: /pointer:\s*coarse/.test(q) ? isCoarse : false, addEventListener() {}, removeEventListener() {} });

    try {
      const { installBlankThreadTap, isBlankThreadTarget } = await import("/assets/composer-focus.js" as string);

      const buildChat = (panelCls: string, kbAttr: "kb-open" | "data-kb-slim") => {
        const shell = pg.document.createElement("div") as any; shell.setAttribute("class", kbAttr === "kb-open" ? "shell kb-open" : "shell");
        const panel = pg.document.createElement("div") as any; panel.setAttribute("class", panelCls);
        if (kbAttr === "data-kb-slim") panel.setAttribute("data-kb-slim", "");
        const scroller = pg.document.createElement("div") as any; scroller.setAttribute("class", "scroller");
        const host = pg.document.createElement("div") as any; host.setAttribute("class", "thread-host");
        const thread = pg.document.createElement("div") as any; thread.setAttribute("class", "thread");
        const msg = pg.document.createElement("div") as any; msg.setAttribute("class", "msg agent"); msg.setAttribute("data-key", "b-1");
        const meta = pg.document.createElement("div") as any; meta.setAttribute("class", "meta");
        const time = pg.document.createElement("span") as any; time.setAttribute("class", "time");
        const quote = pg.document.createElement("button") as any; quote.setAttribute("class", "msg-quote");
        const svg = pg.document.createElement("svg") as any;
        const body = pg.document.createElement("div") as any; body.setAttribute("class", "md");
        const link = pg.document.createElement("a") as any; link.setAttribute("href", "https://example.com");
        const img = pg.document.createElement("img") as any;
        const empty = pg.document.createElement("div") as any; empty.setAttribute("class", "empty");
        const jump = pg.document.createElement("div") as any; jump.setAttribute("class", "jump-dock");
        const jumpBtn = pg.document.createElement("button") as any;
        meta.appendChild(time); quote.appendChild(svg); body.appendChild(link); body.appendChild(img);
        msg.appendChild(meta); msg.appendChild(quote); msg.appendChild(body);
        thread.appendChild(msg); host.appendChild(thread); scroller.appendChild(host); scroller.appendChild(empty);
        jump.appendChild(jumpBtn); scroller.appendChild(jump);
        const dock = pg.document.createElement("div") as any; dock.setAttribute("class", "dock");
        const cbox = pg.document.createElement("div") as any; cbox.setAttribute("class", "composer-box");
        const comp = pg.document.createElement("div") as any; comp.setAttribute("class", "composer");
        const ta = pg.document.createElement("textarea") as any; ta.id = "msgIn";
        comp.appendChild(ta); cbox.appendChild(comp); dock.appendChild(cbox);
        panel.appendChild(scroller); panel.appendChild(dock); shell.appendChild(panel); pg.document.body.appendChild(shell);
        const off = installBlankThreadTap(scroller);
        return { shell, panel, scroller, host, thread, msg, time, quote, svg, body, link, img, empty, jumpBtn, ta, off };
      };

      for (const [label, panelCls, kbAttr] of [["Fleet chat", "panel p-chat", "data-kb-slim"], ["Hub chat", "hub-chat", "kb-open"]] as const) {
        const c = buildChat(panelCls, kbAttr);
        c.ta.focus();
        // Blank targets: scroller, thread-host, thread (gutters/gaps), empty-state background.
        for (const el of [c.scroller, c.host, c.thread, c.empty]) {
          expect(isBlankThreadTarget(c.scroller, el), `${label}: blank target`).toBe(true);
          const md = fire(el, "mousedown", { button: 0 });
          expect(md.defaultPrevented, `${label}: mousedown on blank keeps focus`).toBe(true);
          fire(el, "touchstart", { touches: [{ clientX: 20, clientY: 100 }] });
          const te = fire(el, "touchend", { changedTouches: [{ clientX: 22, clientY: 102 }], cancelable: true });
          expect(te.defaultPrevented, `${label}: stationary tap on blank keeps focus`).toBe(true);
        }
        // Non-blank targets: message bubble, timestamp, quote chip, nested SVG, link, image, jump button -> NOT prevented.
        for (const el of [c.msg, c.time, c.quote, c.svg, c.body, c.link, c.img, c.jumpBtn]) {
          expect(isBlankThreadTarget(c.scroller, el), `${label}: non-blank target`).toBe(false);
          const md = fire(el, "mousedown", { button: 0 });
          expect(md.defaultPrevented, `${label}: mousedown on non-blank allows normal dismiss/action`).toBe(false);
          fire(el, "touchstart", { touches: [{ clientX: 100, clientY: 200 }] });
          const te = fire(el, "touchend", { changedTouches: [{ clientX: 100, clientY: 200 }], cancelable: true });
          expect(te.defaultPrevented, `${label}: tap on non-blank allows normal dismiss/action`).toBe(false);
        }
        // Vertical scroll drag (>= 10px) and horizontal drawer swipe (>= 60px) are never cancelled.
        fire(c.thread, "touchstart", { touches: [{ clientX: 50, clientY: 200 }] });
        fire(c.thread, "touchmove", { touches: [{ clientX: 50, clientY: 240 }] });
        expect(fire(c.thread, "touchend", { changedTouches: [{ clientX: 50, clientY: 240 }], cancelable: true }).defaultPrevented, "vertical scroll not prevented").toBe(false);

        fire(c.thread, "touchstart", { touches: [{ clientX: 50, clientY: 200 }] });
        fire(c.thread, "touchmove", { touches: [{ clientX: 130, clientY: 202 }] });
        expect(fire(c.thread, "touchend", { changedTouches: [{ clientX: 130, clientY: 202 }], cancelable: true }).defaultPrevented, "drawer swipe not prevented").toBe(false);

        // Multi-touch pinch not prevented.
        fire(c.thread, "touchstart", { touches: [{ clientX: 50, clientY: 200 }, { clientX: 150, clientY: 200 }] });
        expect(fire(c.thread, "touchend", { changedTouches: [{ clientX: 50, clientY: 200 }], cancelable: true }).defaultPrevented, "pinch not prevented").toBe(false);

        // Desktop fine pointer not prevented.
        isCoarse = false;
        expect(fire(c.thread, "mousedown", { button: 0 }).defaultPrevented, "desktop mouse not prevented").toBe(false);
        isCoarse = true;

        c.off();
        c.shell.remove();
      }
    } finally {
      g.matchMedia = origMatch;
    }
  });

  it("per-composer .kb-composer-focus scopes to the active pane only and holds through [data-kb-closing] in push and Hub, clearing immediately in native mode", async () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui/chat/web-dev", storage: { agend_tour_done: "1" }, matchNarrow: true });
    mounted.push(pg);
    const g = globalThis as any, origMatch = g.matchMedia, origVV = g.window?.visualViewport;
    let vvH = 844;
    const vvListeners = new Map<string, Set<() => void>>();
    const vv = {
      width: 390,
      get height() { return vvH; },
      offsetTop: 0,
      scale: 1,
      addEventListener(k: string, fn: () => void) { if (!vvListeners.has(k)) vvListeners.set(k, new Set()); vvListeners.get(k)!.add(fn); },
      removeEventListener(k: string, fn: () => void) { vvListeners.get(k)?.delete(fn); },
    };
    g.window.innerHeight = 844;
    Object.defineProperty(g.window, "visualViewport", { configurable: true, value: vv });
    g.matchMedia = (q: string) => ({ matches: /pointer:\s*coarse|max-width:\s*899px/.test(q) && !/prefers-reduced-motion/.test(q), addEventListener() {}, removeEventListener() {} });

    try {
      const { startRouter } = await import("/assets/app-nav.js" as string);
      const { Shell, shellStore } = await import("/assets/app-shell.js" as string);
      const { setKbMove } = await import("/assets/keyboard-move.js" as string);
      shellStore.set({ keyboard: false, kbStill: false, drawer: false, collapsed: false });
      startRouter(pg.window);
      setKbMove("push");

      const Body = () => h("div", {},
        h("div", { class: "panel p-chat", id: "paneA" },
          h("div", { class: "scroller" }),
          h("div", { class: "dock" }, h("div", { class: "composer-box" }, h("div", { class: "composer" }, h("textarea", { id: "msgA" })))),
        ),
        h("div", { class: "panel p-chat", id: "paneB" },
          h("div", { class: "scroller" }),
          h("div", { class: "dock" }, h("div", { class: "composer-box" }, h("div", { class: "composer" }, h("textarea", { id: "msgB" })))),
        ),
        h("input", { id: "searchBox", type: "text" }),
      );
      await pg.mount(h(Shell, { panels: new Map([["chat", { Component: Body }]]), onNewInstance() {} }));
      await settle(3);

      const shell = pg.root.querySelector(".shell") as any;
      const paneA = pg.root.querySelector("#paneA") as any;
      const paneB = pg.root.querySelector("#paneB") as any;
      const msgA = pg.root.querySelector("#msgA") as any;
      const searchBox = pg.root.querySelector("#searchBox") as any;

      // Focus msgA -> ONLY paneA gets .kb-composer-focus, never paneB.
      msgA.focus(); fire(msgA, "focusin");
      vvH = 480; for (const fn of vvListeners.get("resize") ?? []) fn();
      await settle(2);
      expect(paneA.classList.contains("kb-composer-focus"), "active paneA has .kb-composer-focus").toBe(true);
      expect(paneB.classList.contains("kb-composer-focus"), "sibling paneB untouched").toBe(false);

      // Blur msgA while viewport is still short (push close ease): data-kb-closing is set and .kb-composer-focus holds until closing ends.
      msgA.blur(); fire(msgA, "focusout", { relatedTarget: null });
      await settle(2);
      expect(shell.hasAttribute("data-kb-closing"), "push enters data-kb-closing").toBe(true);
      expect(paneA.classList.contains("kb-composer-focus"), "paneA holds .kb-composer-focus during data-kb-closing").toBe(true);

      // Wait past CLOSE_MS (320ms) for closing to end -> both clear together.
      vvH = 844; for (const fn of vvListeners.get("resize") ?? []) fn();
      await new Promise((r) => setTimeout(r, 380));
      for (const fn of vvListeners.get("resize") ?? []) fn();
      await settle(2);
      expect(shell.hasAttribute("data-kb-closing"), "data-kb-closing cleared after CLOSE_MS").toBe(false);
      expect(paneA.classList.contains("kb-composer-focus"), ".kb-composer-focus cleared once close ease finishes").toBe(false);

      // Focus moving to an unrelated text input clears .kb-composer-focus immediately.
      msgA.focus(); fire(msgA, "focusin");
      expect(paneA.classList.contains("kb-composer-focus")).toBe(true);
      searchBox.focus(); fire(msgA, "focusout", { relatedTarget: searchBox }); fire(searchBox, "focusin");
      expect(paneA.classList.contains("kb-composer-focus"), "focus to search clears chat focus immediately").toBe(false);

      // Native mode: no close slide, so .kb-composer-focus clears immediately on blur.
      setKbMove("native");
      msgA.focus(); fire(msgA, "focusin");
      vvH = 480; for (const fn of vvListeners.get("resize") ?? []) fn();
      await settle(2);
      expect(paneA.classList.contains("kb-composer-focus")).toBe(true);
      msgA.blur(); fire(msgA, "focusout", { relatedTarget: null });
      await settle(2);
      expect(shell.hasAttribute("data-kb-closing"), "native never sets data-kb-closing").toBe(false);
      expect(paneA.classList.contains("kb-composer-focus"), "native clears .kb-composer-focus immediately on blur").toBe(false);
      setKbMove("push");
    } finally {
      g.matchMedia = origMatch;
      if (origVV !== undefined) Object.defineProperty(g.window, "visualViewport", { configurable: true, value: origVV });
    }
  });

  it("HubShell holds .hub-chat.kb-composer-focus through [data-kb-closing], and Hub RoomComposer / plain #attachBtn keep focus & block Send while Zhuyin composes", async () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui/hub", storage: { agend_tour_done: "1" }, matchNarrow: true });
    mounted.push(pg);
    const g = globalThis as any, origMatch = g.matchMedia, origVV = g.window?.visualViewport;
    let vvH = 844;
    const vvListeners = new Map<string, Set<() => void>>();
    const vv = {
      width: 390,
      get height() { return vvH; },
      offsetTop: 0,
      scale: 1,
      addEventListener(k: string, fn: () => void) { if (!vvListeners.has(k)) vvListeners.set(k, new Set()); vvListeners.get(k)!.add(fn); },
      removeEventListener(k: string, fn: () => void) { vvListeners.get(k)?.delete(fn); },
    };
    g.window.innerHeight = 844;
    Object.defineProperty(g.window, "visualViewport", { configurable: true, value: vv });
    g.matchMedia = (q: string) => ({ matches: /pointer:\s*coarse|max-width:\s*899px/.test(q) && !/prefers-reduced-motion/.test(q), addEventListener() {}, removeEventListener() {} });

    try {
      const { startRouter } = await import("/assets/app-nav.js" as string);
      const { HubShell, shellStore } = await import("/assets/hub-shell.js" as string);
      const { RoomComposer } = await import("/ui/js/hub-room-composer.js" as string);
      shellStore.set({ keyboard: false, kbStill: false, drawer: false, collapsed: false });
      startRouter(pg.window);
      const sent: string[] = [];
      const detail = { room: { id: "r1", kind: "group", name: "Ops" }, members: [], settings: { attachmentsEnabled: true } };
      const store = { send: async (text: string) => { sent.push(text); return { ok: true }; } };
      const inputRef = { current: null as any }, insertRef = { current: null };

      const HubPanelStub = () => h("div", { class: "hub-chat", id: "hubPane" },
        h("div", { class: "scroller hub-scroller" }),
        h("div", { class: "dock hub-dock" }, h(RoomComposer, { draftKey: "room\ntest\nr1", store, detail, inputRef, insertRef })),
      );
      await pg.mount(h(HubShell, { panels: new Map([["hub", { Component: HubPanelStub }]]) }));
      await settle(3);

      const shell = pg.root.querySelector(".shell") as any;
      const hubPane = pg.root.querySelector("#hubPane") as any;
      const ta = pg.root.querySelector("#msgIn") as any;
      const sendBtn = pg.root.querySelector("#sendBtn") as any;
      const attachBtn = pg.root.querySelector("#attachBtn") as any;

      // Focus Hub RoomComposer -> hubPane gets .kb-composer-focus.
      ta.focus(); fire(ta, "focusin");
      vvH = 480; for (const fn of vvListeners.get("resize") ?? []) fn();
      await settle(2);
      expect(hubPane.classList.contains("kb-composer-focus"), "Hub pane has .kb-composer-focus").toBe(true);

      // Plain #attachBtn on touch calls preventDefault on mousedown so keyboard doesn't blink before picker opens.
      if (attachBtn) {
        const mdA = fire(attachBtn, "mousedown", { button: 0 });
        expect(mdA.defaultPrevented, "Hub plain #attachBtn prevents mousedown blur on touch").toBe(true);
      }

      // Send while Zhuyin composes in Hub RoomComposer sends nothing and keeps focus.
      ta.value = "今天"; fire(ta, "input", { target: ta }); await settle(2);
      fire(ta, "compositionstart", { data: "" });
      ta.value = "今天ㄓ"; fire(ta, "input", { isComposing: true, inputType: "insertCompositionText", data: "ㄓ" });
      fire(sendBtn, "mousedown", { button: 0 });
      fire(sendBtn, "click", { button: 0 }); await settle(2);
      expect(sent, "Hub RoomComposer blocks Send while composing").toEqual([]);
      expect(pg.document.activeElement).toBe(ta);

      // Blur while viewport is still short -> HubShell enters data-kb-closing and holds .kb-composer-focus until CLOSE_MS.
      ta.blur(); fire(ta, "focusout", { relatedTarget: null });
      await settle(2);
      expect(shell.hasAttribute("data-kb-closing"), "HubShell enters data-kb-closing").toBe(true);
      expect(hubPane.classList.contains("kb-composer-focus"), "Hub pane holds .kb-composer-focus through close").toBe(true);
      vvH = 844; for (const fn of vvListeners.get("resize") ?? []) fn();
      await new Promise((r) => setTimeout(r, 380));
      for (const fn of vvListeners.get("resize") ?? []) fn();
      await settle(2);
      expect(shell.hasAttribute("data-kb-closing")).toBe(false);
      expect(hubPane.classList.contains("kb-composer-focus"), "Hub pane restores after close finishes").toBe(false);
    } finally {
      g.matchMedia = origMatch;
      if (origVV !== undefined) Object.defineProperty(g.window, "visualViewport", { configurable: true, value: origVV });
    }
  });

  it("FLIP open slide inverts .scroller from old visual bottom (zero downward drop) and slide-freeze defers chat-thread render(), resized() and onScroll() until slide ends", async () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui/chat/web-dev", storage: { agend_tour_done: "1" }, matchNarrow: true });
    mounted.push(pg);
    const g = globalThis as any;
    const origMatch = g.matchMedia;
    g.matchMedia = (q: string) => ({ matches: /pointer:\s*coarse|max-width:\s*899px/.test(q) && !/prefers-reduced-motion/.test(q), addEventListener() {}, removeEventListener() {} });

    try {
      await import("/assets/chat-render.js" as string);
      const { createThread } = await import("/assets/chat-thread.js" as string);
      const { CLOSE_MS, createLift, isKbSliding, liftOf, onKbSlideEnd, setKbMove } = await import("/assets/keyboard-move.js" as string);
      setKbMove("chat");

      const panel = pg.document.createElement("div") as any; panel.setAttribute("class", "panel p-chat");
      const main = pg.document.createElement("div") as any; main.setAttribute("class", "chat-main");
      const scroller = pg.document.createElement("div") as any; scroller.setAttribute("class", "scroller");
      const thread = pg.document.createElement("div") as any; thread.setAttribute("class", "thread");
      const dock = pg.document.createElement("div") as any; dock.setAttribute("class", "dock");
      const box = pg.document.createElement("div") as any; box.setAttribute("class", "composer-box");
      const ta = pg.document.createElement("textarea") as any;
      scroller.appendChild(thread); box.appendChild(ta); dock.appendChild(box);
      main.appendChild(scroller); main.appendChild(dock); panel.appendChild(main); pg.document.body.appendChild(panel);

      // Before data-kb-slim: scroller bottom is 664 (above 180px closed dock). After data-kb-slim: scroller bottom is 788 (+124px).
      let scTop = 1800 - 620;
      Object.defineProperty(scroller, "clientHeight", { configurable: true, get: () => (panel.hasAttribute("data-kb-slim") ? 760 : 620) });
      Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: () => 1800 });
      Object.defineProperty(scroller, "scrollTop", { configurable: true, get: () => scTop, set: (v: number) => { scTop = v; } });
      scroller.getBoundingClientRect = () => ({ top: panel.hasAttribute("data-kb-slim") ? 28 : 44, bottom: panel.hasAttribute("data-kb-slim") ? 788 : 664, height: panel.hasAttribute("data-kb-slim") ? 760 : 620, left: 0, right: 390, width: 390 });
      thread.getBoundingClientRect = () => scroller.getBoundingClientRect();
      let boxBottom = 836;
      box.getBoundingClientRect = () => {
        const liftPx = parseFloat(dock.style["--kb-lift"] || "0") || 0;
        return { top: boxBottom - 44 - liftPx, bottom: boxBottom - liftPx, height: 44, left: 0, right: 390, width: 390 };
      };

      const captured: Record<string, { frames: any[]; currentTime: number | null; onfinish: (() => void) | null }> = {};
      for (const [k, el] of [["dock", dock], ["scroller", scroller]] as const) {
        el.animate = (frames: any[]) => { const a = { frames, currentTime: null as number | null, cancel() {}, onfinish: null as (() => void) | null, effect: {} }; captured[k] = a; return a; };
      }

      const th = createThread(thread, scroller, {
        t: (k: string) => k, tf: (k: string) => k, isUser: (m: any) => m.role === "user",
        onJump() {}, onEmpty() {}, setPreviewOptIn() {}, copyText: async () => true, download() {}, toggleWrap() {},
      });
      th.render([{ boot: "b", id: 1, instance: "w", sender: "w", role: "agent", text: "first", ts: "2027-01-01T00:00:00Z" }], { restore: null });
      expect(thread.querySelectorAll(".msg").length).toBe(1);

      // Start open slide (real async rAF): FLIP inverts scroller from -124px (exact pre-tap visual position 664) up to -356px.
      const lift = createLift();
      lift.raise(liftOf(ta), 480, 364, true);
      expect(isKbSliding(), "isKbSliding true immediately while rAF waits").toBe(true);
      await settle(2);
      expect(captured.scroller!.frames[0].transform, "FLIP frame 0 holds old visual position (-124px, zero downward drop)").toBe("translateY(-124px)");
      expect(captured.scroller!.frames.at(-1).transform, "FLIP final frame reaches lifted position (-356px)").toBe("translateY(-356px)");

      // Streaming text & new bubble arriving mid-slide are deferred (zero DOM mutations during the slide!).
      th.render([
        { boot: "b", id: 1, instance: "w", sender: "w", role: "agent", text: "first (streamed)", ts: "2027-01-01T00:00:00Z" },
        { boot: "b", id: 2, instance: "w", sender: "w", role: "agent", text: "new bubble mid-slide", ts: "2027-01-01T00:01:00Z" },
      ]);
      expect(thread.querySelectorAll(".msg").length, "no new bubble drawn while sliding").toBe(1);

      // Slide ends: queued updates flush in one go!
      captured.dock!.onfinish?.();
      captured.scroller!.onfinish?.();
      expect(isKbSliding(), "isKbSliding false once slide ends").toBe(false);
      expect(thread.querySelectorAll(".msg").length, "deferred bubble flushed in one go after slide").toBe(2);
      expect(thread.textContent).toContain("new bubble mid-slide");

      // Prism P2 #1: retargeting a live slide (tallChanged) and a FIX_MS correction started from onfinish keep slide freeze held (zero premature flush).
      const lift2 = createLift();
      let flushCount = 0;
      lift.drop(true);
      lift2.raise(liftOf(ta), 480, 364, true);
      await settle(2);
      expect(isKbSliding()).toBe(true);
      onKbSlideEnd(() => { flushCount++; });
      // Retarget mid-rise (tallChanged from 844 to 860): slide freeze must stay continuously held (no premature flush).
      lift2.raise(liftOf(ta), 496, 364, false);
      await settle(2);
      expect(isKbSliding(), "slide freeze stays held across retarget").toBe(true);
      expect(flushCount, "zero premature flush on retarget").toBe(0);
      // Finish the rise after box bottom moved (triggers a FIX_MS/retarget correction inside onfinish): freeze stays held until correction finishes!
      boxBottom = 816;
      const prevDock = captured.dock!, prevSc = captured.scroller!;
      prevDock.onfinish?.();
      prevSc.onfinish?.();
      await settle(2);
      expect(isKbSliding(), "slide freeze stays held when onfinish starts a FIX_MS correction").toBe(true);
      expect(flushCount, "zero flush while FIX_MS correction animates").toBe(0);
      // Finish the FIX_MS/retarget correction with box steady at 816 -> now want === px and flush fires once!
      captured.dock!.onfinish?.();
      captured.scroller!.onfinish?.();
      expect(isKbSliding(), "slide freeze releases once correction finishes").toBe(false);
      expect(flushCount, "queued updates flush once after correction finishes").toBe(1);
      boxBottom = 836;
      lift2.drop(true);

      // Prism P2 #2 & #2-rev: full close lands .scroller at -124px (664px visual bottom -> 0px snap on clearSlim),
      // and rapid reopen halfway through a 356px close samples live -178px transform for BOTH dock and scroller (zero jump to 0 / -124)!
      lift2.raise(liftOf(ta), 480, 364, true);
      await settle(2);
      captured.dock!.onfinish?.();
      captured.scroller!.onfinish?.();
      lift2.drop(false);
      expect(captured.scroller!.frames.at(-1).transform, "close slide lands at -124px (664px) so clearSlim has 0px snap").toBe("translateY(-124px)");
      // Advance close animation to 50% (smoothstep(0.5) = 0.5 -> 356 * 0.5 = 178px) and trigger rapid reopen!
      captured.dock!.currentTime = CLOSE_MS / 2;
      captured.scroller!.currentTime = CLOSE_MS / 2;
      lift2.raise(liftOf(ta), 480, 364, true);
      expect(captured.dock!.frames[0].transform, "mid-close rapid reopen starts dock at sampled -178px (not 0px)").toBe("translateY(-178px)");
      expect(captured.scroller!.frames[0].transform, "mid-close rapid reopen starts scroller at sampled -178px (not -124px)").toBe("translateY(-178px)");
      captured.dock!.onfinish?.();
      captured.scroller!.onfinish?.();
      expect(isKbSliding(), "rapid reopen finishes cleanly").toBe(false);

      lift2.drop(true);
      th.dispose(true);
      setKbMove("push");
    } finally {
      g.matchMedia = origMatch;
    }
  });

  it("11. Multi-line draft restores exact closed height after 4-chat/push close (no stale slim height)", async () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui/chat/web-dev", storage: { agend_tour_done: "1" }, matchNarrow: true });
    mounted.push(pg);
    const g = globalThis as any;
    const origMatch = g.matchMedia;
    g.matchMedia = (q: string) => ({ matches: /pointer:\s*coarse|max-width:\s*899px/.test(q) && !/prefers-reduced-motion/.test(q), addEventListener() {}, removeEventListener() {} });

    try {
      const { beginKbSlide, createLift, endKbSlide, liftOf, setKbMove } = await import("/assets/keyboard-move.js" as string);
      const { ComposerInput } = await import("/assets/chat-composer.js" as string);
      const { html, render, useState } = await import("/assets/app-html.js" as string);

      // Part A: chat mode open/close with a 3-line draft (82px closed card vs 76px slim flat bar).
      setKbMove("chat");
      const panel = pg.document.createElement("div") as any; panel.setAttribute("class", "panel p-chat");
      const main = pg.document.createElement("div") as any; main.setAttribute("class", "chat-main");
      const scroller = pg.document.createElement("div") as any; scroller.setAttribute("class", "scroller");
      const thread = pg.document.createElement("div") as any; thread.setAttribute("class", "thread");
      const dock = pg.document.createElement("div") as any; dock.setAttribute("class", "dock");
      const box = pg.document.createElement("div") as any; box.setAttribute("class", "composer-box");
      const row = pg.document.createElement("div") as any; row.setAttribute("class", "composer");
      const ta = pg.document.createElement("textarea") as any;
      ta.value = "one\ntwo\nthree";
      ta.style.height = "82px";
      Object.defineProperty(ta, "scrollHeight", { configurable: true, get: () => (panel.hasAttribute("data-kb-slim") ? 76 : 82) });
      Object.defineProperty(ta, "clientHeight", { configurable: true, get: () => parseInt(ta.style.height, 10) || (panel.hasAttribute("data-kb-slim") ? 76 : 82) });
      row.appendChild(ta); box.appendChild(row); dock.appendChild(box);
      scroller.appendChild(thread); main.appendChild(scroller); main.appendChild(dock); panel.appendChild(main); pg.document.body.appendChild(panel);

      let scTop = 1800 - 620;
      Object.defineProperty(scroller, "clientHeight", { configurable: true, get: () => (panel.hasAttribute("data-kb-slim") ? 760 : 620) });
      Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: () => 1800 });
      Object.defineProperty(scroller, "scrollTop", { configurable: true, get: () => scTop, set: (v: number) => { scTop = v; } });
      scroller.getBoundingClientRect = () => ({ top: panel.hasAttribute("data-kb-slim") ? 28 : 44, bottom: panel.hasAttribute("data-kb-slim") ? 788 : 664, height: panel.hasAttribute("data-kb-slim") ? 760 : 620, left: 0, right: 390, width: 390 });
      thread.getBoundingClientRect = () => scroller.getBoundingClientRect();
      box.getBoundingClientRect = () => {
        const liftPx = parseFloat(dock.style["--kb-lift"] || "0") || 0;
        return { top: 836 - (parseInt(ta.style.height, 10) || 82) - liftPx, bottom: 836 - liftPx, height: parseInt(ta.style.height, 10) || 82, left: 0, right: 390, width: 390 };
      };
      const anims: Record<string, any> = {};
      for (const [k, el] of [["dock", dock], ["scroller", scroller]] as const) {
        el.animate = () => { const a = { cancel() {}, onfinish: null as (() => void) | null, effect: {} }; anims[k] = a; return a; };
      }

      const lift = createLift();
      lift.raise(liftOf(ta), 480, 364, true);
      expect(ta.style.height, "FLIP pre-slide open refits multi-line textarea to slim 76px immediately").toBe("76px");
      await settle(2);
      anims.dock.onfinish?.(); anims.scroller.onfinish?.();
      lift.drop(false);
      expect(panel.hasAttribute("data-kb-slim"), "data-kb-slim stays held during close slide").toBe(true);
      expect(ta.style.height, "textarea stays 76px during close slide").toBe("76px");
      anims.dock.onfinish?.(); anims.scroller.onfinish?.();
      expect(panel.hasAttribute("data-kb-slim"), "data-kb-slim cleared on close finish").toBe(false);
      expect(ta.style.height, "clearSlim restores exact closed 82px height before scrollTop restore").toBe("82px");
      expect(scTop, "scrollTop restored to exact closed bottom").toBe(1800 - 620);
      setKbMove("push");

      // Part B: ComposerInput rowKey defers refit while isKbSliding() (push/Hub data-kb-closing) until slide end.
      const host = pg.document.createElement("div") as any;
      pg.document.body.appendChild(host);
      let slimCss = true;
      let setRowKey!: (v: boolean) => void;
      function Harness() {
        const [rk, setRk] = useState(true);
        setRowKey = setRk;
        return html`<div class="composer-box"><${ComposerInput} value=${"one\ntwo\nthree"} placeholder="Type" onValue=${() => {}} rowKey=${rk} send=${{ hidden: false, disabled: false, label: "Send", onClick: () => {} }} /></div>`;
      }
      render(html`<${Harness} />`, host);
      await settle(2);
      const ta2 = host.querySelector("textarea") as any;
      Object.defineProperty(ta2, "scrollHeight", { configurable: true, get: () => (slimCss ? 76 : 82) });
      Object.defineProperty(ta2, "clientHeight", { configurable: true, get: () => parseInt(ta2.style.height, 10) || 76 });
      ta2.style.height = "76px";

      const tok = Symbol("test-close-slide");
      beginKbSlide(tok);
      setRowKey(false);
      await settle(2);
      expect(ta2.style.height, "rowKey refit deferred while push/Hub close slide holds slim CSS").toBe("76px");
      slimCss = false;
      endKbSlide(tok);
      expect(ta2.style.height, "rowKey refit runs on onKbSlideEnd after slim CSS is removed, restoring 82px").toBe("82px");

      render(null, host);

      // Part C (Prism P2): near-bottom unpinned reader with a 3-line draft must not have scrollTop clamped below
      // the final valid position when refitSlimField measures height: "auto" (both .composer-box minHeight hold and
      // unpinned scrollTop guard keep scrollTop intact on open and close).
      setKbMove("chat");
      let minHeightSeenWhileAuto = "";
      let clampedDuringAuto = false;
      box.style.minHeight = "12px";
      Object.defineProperty(box, "offsetHeight", { configurable: true, get: () => (panel.hasAttribute("data-kb-slim") ? 88 : 94) });
      // Wrap ta.scrollHeight getter so reading it while height === "auto" records box.style.minHeight and simulates
      // browser scrollTop clamping if .composer-box were not held at its current offsetHeight.
      Object.defineProperty(ta, "scrollHeight", {
        configurable: true,
        get: () => {
          if (ta.style.height === "auto") {
            minHeightSeenWhileAuto = box.style.minHeight;
            const wantLock = panel.hasAttribute("data-kb-slim") ? 88 : 94;
            if ((parseInt(box.style.minHeight || "0", 10) || 0) < wantLock) {
              clampedDuringAuto = true;
              const collapsedMax = 1800 - ((panel.hasAttribute("data-kb-slim") ? 760 : 620) + 44);
              if (scTop > collapsedMax) scTop = collapsedMax;
            }
          }
          return panel.hasAttribute("data-kb-slim") ? 76 : 82;
        },
      });
      // Near-bottom unpinned reader: 10px above bottom (closed max = 1180, scTop = 1170, NOT pinned).
      // Simulate real browser clamping to final slim max (1040) on data-kb-slim open.
      scTop = 1170;
      const origSetAttr = panel.setAttribute.bind(panel);
      panel.setAttribute = (k: string, v: string) => {
        origSetAttr(k, v);
        if (k === "data-kb-slim" && scTop > 1800 - 760) scTop = 1800 - 760;
      };
      ta.style.height = "82px";
      const lift3 = createLift();
      lift3.raise(liftOf(ta), 480, 364, true);
      expect(minHeightSeenWhileAuto, "refitSlimField holds .composer-box minHeight during auto measurement on open").toBe("88px");
      expect(box.style.minHeight, "minHeight sentinel restored exactly after open measurement").toBe("12px");
      expect(clampedDuringAuto, "no unheld auto collapse during open").toBe(false);
      expect(scTop, "near-bottom unpinned reader lands at exact valid slim max (1040), never clamped to 996").toBe(1040);
      await settle(2);
      anims.dock.onfinish?.(); anims.scroller.onfinish?.();

      // Scroll slightly up while open (1030, unpinned 10px above slim max 1040) and close:
      // minHeight is held during close measurement and unpinned scTop stays 1030!
      scTop = 1030;
      minHeightSeenWhileAuto = "";
      lift3.drop(false);
      anims.dock.onfinish?.(); anims.scroller.onfinish?.();
      expect(minHeightSeenWhileAuto, "refitSlimField holds .composer-box minHeight during auto measurement on close").toBe("94px");
      expect(box.style.minHeight, "minHeight sentinel restored exactly after close measurement").toBe("12px");
      expect(scTop, "unpinned reader scrollTop stays at 1030 across close").toBe(1030);
      setKbMove("push");
    } finally {
      g.matchMedia = origMatch;
    }
  });
});
