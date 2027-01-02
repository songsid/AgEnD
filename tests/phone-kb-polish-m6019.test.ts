/**
 * M-6019 (beta.21 real-iPhone polish, P1 / P2 / P4):
 * - P1 (push open, Fleet + Hub): touch mousedown on empty composer (unfocused or cold-focused) calls
 *   focus({ preventScroll: true }) and activates data-kb-opening immediately; pointerdown never shifts the dock;
 *   M-3327 pan-first unpan runs immediately; expired opening window with no keyboard stops taking taps (noKbField)
 *   until blur or a keyboard appears; non-empty boxes stay with the browser so caret placement lands under the finger.
 * - P2 (push close, Fleet + Hub): holds data-kb-closing + .kb-composer-focus while viewport is still moving toward
 *   baseline (zero early pop-back), then restores within ~1–2 frames (~35 ms, not 150 ms) once viewport settles.
 * - P4 (chat mode open): FLIP [data-kb-wait] preserves --kb-wait-y (= chatStart) on .scroller so frame 0 never drops
 *   the thread downward or shifts the top line before rAF attaches WAAPI, and cleans --kb-wait-y on rAF; chat open
 *   uses WAIT_MS + 3 ms delay (closing the ~10 px lead gap within KB_TIGHT) while box mode keeps WAIT_MS.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const mounted: AppPage[] = [];
afterEach(async () => { for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } });

function makeVV(initialH = 844, initialW = 390) {
  let height = initialH, width = initialW, offsetTop = 0;
  const listeners = new Map<string, Set<() => void>>();
  return {
    get width() { return width; }, set width(v: number) { width = v; },
    get height() { return height; }, set height(v: number) { height = v; },
    get offsetTop() { return offsetTop; }, set offsetTop(v: number) { offsetTop = v; },
    scale: 1,
    addEventListener(k: string, fn: () => void) { if (!listeners.has(k)) listeners.set(k, new Set()); listeners.get(k)!.add(fn); },
    removeEventListener(k: string, fn: () => void) { listeners.get(k)?.delete(fn); },
    emit(k: string) { for (const fn of listeners.get(k) ?? []) fn(); },
  };
}

describe("M-6019: phone keyboard polish (P1 push open, P2 push close, P4 chat open)", () => {
  it("P1: push open (Fleet + Hub) takes empty composer mousedown with preventScroll, keeps M-3327 pan-first unpan, stops after no-kb timeout, and leaves non-empty boxes and pointerdown alone", async () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui/chat/web-dev", storage: { agend_tour_done: "1" }, matchNarrow: true });
    mounted.push(pg);
    const g = globalThis as any, origMatch = g.matchMedia, origVV = g.window?.visualViewport, origFetch = g.fetch;
    const vv = makeVV(844, 390);
    const scrolls: number[][] = [];
    g.window.innerHeight = 844;
    g.window.scrollTo = (x: number, y: number) => { scrolls.push([x, y]); vv.offsetTop = 0; };
    Object.defineProperty(g.window, "visualViewport", { configurable: true, value: vv });
    g.matchMedia = (q: string) => ({
      matches: /pointer:\s*coarse|max-width:\s*899px/.test(q) && !/prefers-reduced-motion/.test(q),
      addEventListener() {}, removeEventListener() {},
    });
    g.fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });

    try {
      const { startRouter } = await import("/assets/app-nav.js" as string);
      const { Shell, shellStore } = await import("/assets/app-shell.js" as string);
      const { HubShell } = await import("/assets/hub-shell.js" as string);
      const { setKbMove } = await import("/assets/keyboard-move.js" as string);
      setKbMove("push");
      shellStore.set({ keyboard: false, kbStill: false, drawer: false, collapsed: false });
      startRouter(pg.window);

      const ChatStub = () => h("div", { class: "panel p-chat", id: "chatPane" },
        h("div", { class: "scroller" }),
        h("div", { class: "dock" },
          h("div", { class: "composer-box", "data-composer-focus": "" },
            h("div", { class: "composer", "data-composer-focus": "" },
              h("button", { type: "button", id: "attachBtn" }, "📎"),
              h("textarea", { id: "msgIn", rows: 1 }),
            ),
          ),
        ),
      );
      await pg.mount(h(Shell, { panels: new Map([["chat", { Component: ChatStub }]]) }));
      await settle(3);

      const shell = pg.root.querySelector(".shell") as any;
      const msgIn = pg.root.querySelector("#msgIn") as any;
      const attachBtn = pg.root.querySelector("#attachBtn") as any;
      const focusCalls: unknown[] = [];
      const rawFocus = msgIn.focus.bind(msgIn), rawBlur = msgIn.blur.bind(msgIn);
      msgIn.focus = (opts?: unknown) => { focusCalls.push(opts); rawFocus(); fire(msgIn, "focusin"); };
      msgIn.blur = () => { rawBlur(); fire(msgIn, "focusout"); };

      // Cold-focus case (chat just opened, #msgIn already programmatically focused with no keyboard):
      rawFocus(); fire(msgIn, "focusin");
      await settle(2);
      expect(shell.hasAttribute("data-kb-opening"), "programmatic focus does not trigger opening").toBe(false);

      // Touch tap on already-focused #msgIn: pointerdown leaves dock still; mousedown focuses with preventScroll + opens slim at once!
      fire(msgIn, "pointerdown", { pointerType: "touch" });
      expect(shell.hasAttribute("data-kb-opening"), "pointerdown does not shift dock before tap lands").toBe(false);
      fire(msgIn, "pointerup", { pointerType: "touch" });
      const md = fire(msgIn, "mousedown", { button: 0 });
      expect(md.defaultPrevented, "Fleet push composer intercepts touch mousedown").toBe(true);
      expect(focusCalls, "Fleet push calls focus({ preventScroll: true })").toEqual([{ preventScroll: true }]);
      expect(shell.hasAttribute("data-kb-opening"), "Fleet cold-focus tap activates slim immediately on mousedown").toBe(true);

      // M-3327 pan-first regression guard: if iOS still reports offsetTop > 0 before vv.height shrinks, unpan runs at once.
      scrolls.length = 0;
      vv.offsetTop = 220; vv.emit("scroll");
      await settle(2);
      expect(scrolls.length, "Fleet still unpans pan-first immediately (M-3327)").toBeGreaterThan(0);

      // Tapping Attach button is never stolen by pressed().
      fire(attachBtn, "pointerdown", { pointerType: "touch" });
      fire(attachBtn, "pointerup", { pointerType: "touch" });
      expect(fire(attachBtn, "mousedown", { button: 0 }).defaultPrevented, "Attach button not stolen").toBe(false);

      // Hub parity: HubShell push open also intercepts touch mousedown with preventScroll + immediate slim + mid-rise unpan defer.
      await pg.unmount();
      shellStore.set({ keyboard: false, kbStill: false, drawer: false, collapsed: false });
      vv.height = 844; vv.offsetTop = 0; scrolls.length = 0;
      const HubStub = () => h("div", { class: "panel hub-chat", id: "hubPane" },
        h("div", { class: "scroller" }),
        h("div", { class: "hub-dock" },
          h("div", { class: "composer-box", "data-composer-focus": "" },
            h("div", { class: "composer", "data-composer-focus": "" },
              h("textarea", { id: "hubMsgIn", rows: 1 }),
            ),
          ),
        ),
      );
      await pg.mount(h(HubShell, { panels: new Map([["chat", { Component: HubStub }]]) }));
      await settle(3);
      const hubShell = pg.root.querySelector(".shell") as any;
      const hubIn = pg.root.querySelector("#hubMsgIn") as any;
      const hubFocusCalls: unknown[] = [];
      const hubRawFocus = hubIn.focus.bind(hubIn), hubRawBlur = hubIn.blur.bind(hubIn);
      hubIn.focus = (opts?: unknown) => { hubFocusCalls.push(opts); hubRawFocus(); fire(hubIn, "focusin"); };
      hubIn.blur = () => { hubRawBlur(); fire(hubIn, "focusout"); };

      hubRawFocus(); fire(hubIn, "focusin");
      await settle(2);
      expect(hubShell.hasAttribute("data-kb-opening")).toBe(false);
      fire(hubIn, "pointerdown", { pointerType: "touch" });
      expect(hubShell.hasAttribute("data-kb-opening"), "Hub pointerdown does not shift dock").toBe(false);
      fire(hubIn, "pointerup", { pointerType: "touch" });
      expect(fire(hubIn, "mousedown", { button: 0 }).defaultPrevented, "Hub push composer intercepts touch mousedown").toBe(true);
      expect(hubFocusCalls, "Hub push calls focus({ preventScroll: true })").toEqual([{ preventScroll: true }]);
      expect(hubShell.hasAttribute("data-kb-opening"), "Hub cold-focus tap activates slim immediately on mousedown").toBe(true);

      vv.offsetTop = 200; vv.emit("scroll");
      await settle(2);
      expect(scrolls.length, "Hub still unpans pan-first immediately (M-3327)").toBeGreaterThan(0);

      // Lumen finding (hardware / floating / overlay keyboard): when an opening window expires with no viewport shrink,
      // subsequent taps on that focused field are left to the browser (caret placement works) until blur or a real keyboard.
      for (const which of ["fleet", "hub"] as const) {
        await pg.unmount();
        shellStore.set({ keyboard: false, kbStill: false, drawer: false, collapsed: false });
        vv.height = 844; vv.offsetTop = 0;
        const Stub = () => h("div", { class: which === "fleet" ? "panel p-chat" : "panel hub-chat", id: "noKbPane" },
          h("div", { class: "scroller" }),
          h("div", { class: which === "fleet" ? "dock" : "hub-dock" },
            h("div", { class: "composer-box", "data-composer-focus": "" },
              h("div", { class: "composer", "data-composer-focus": "" },
                h("textarea", { id: "noKbIn", rows: 1 }),
              ),
            ),
          ),
        );
        await pg.mount(h(which === "fleet" ? Shell : HubShell, { panels: new Map([["chat", { Component: Stub }]]) }));
        await settle(3);
        const s = pg.root.querySelector(".shell") as any;
        const inp = pg.root.querySelector("#noKbIn") as any;
        const rf = inp.focus.bind(inp), rb = inp.blur.bind(inp);
        inp.focus = () => { rf(); fire(inp, "focusin"); };
        inp.blur = () => { rb(); fire(inp, "focusout", { relatedTarget: null }); };

        // First tap takes over with preventScroll + opening window.
        fire(inp, "pointerdown", { pointerType: "touch" });
        fire(inp, "pointerup", { pointerType: "touch" });
        expect(fire(inp, "mousedown", { button: 0 }).defaultPrevented, `${which}: first tap intercepted`).toBe(true);
        expect(s.hasAttribute("data-kb-opening"), `${which}: first tap opens slim`).toBe(true);
        fire(inp, "click");

        // Opening window expires (>600 ms) with NO viewport shrink (hardware / floating keyboard).
        await new Promise((r) => setTimeout(r, 640));
        vv.emit("resize");
        await settle(2);
        expect(s.hasAttribute("data-kb-opening"), `${which}: opening reverted when no keyboard appeared`).toBe(false);

        // Second tap on the still-focused field must NOT be intercepted (browser places caret natively) and must not re-flash slim.
        fire(inp, "pointerdown", { pointerType: "touch" });
        fire(inp, "pointerup", { pointerType: "touch" });
        expect(fire(inp, "mousedown", { button: 0 }).defaultPrevented, `${which}: second tap left to browser for caret`).toBe(false);
        fire(inp, "click");
        expect(s.hasAttribute("data-kb-opening"), `${which}: second tap does not re-flash slim`).toBe(false);

        // After blurring, a fresh tap gets the phone opening behavior again when empty;
        // if the box already has text, pressed() leaves it to the browser so the caret lands where the finger tapped.
        inp.blur();
        await settle(2);
        inp.value = "existing draft";
        fire(inp, "pointerdown", { pointerType: "touch" });
        fire(inp, "pointerup", { pointerType: "touch" });
        expect(fire(inp, "mousedown", { button: 0 }).defaultPrevented, `${which}: non-empty box left to browser for caret placement`).toBe(false);
        // Browser focus still triggers slim opening on focusin.
        inp.focus();
        expect(s.hasAttribute("data-kb-opening"), `${which}: non-empty box still opens slim via focusin`).toBe(true);
        fire(inp, "click");
        inp.blur();
        await settle(2);
        inp.value = "";
        fire(inp, "pointerdown", { pointerType: "touch" });
        fire(inp, "pointerup", { pointerType: "touch" });
        expect(fire(inp, "mousedown", { button: 0 }).defaultPrevented, `${which}: fresh empty tap after blur intercepted again`).toBe(true);
        expect(s.hasAttribute("data-kb-opening"), `${which}: fresh empty tap after blur opens slim again`).toBe(true);
      }
    } finally {
      g.matchMedia = origMatch; g.fetch = origFetch;
      if (origVV !== undefined) Object.defineProperty(g.window, "visualViewport", { configurable: true, value: origVV });
    }
  });

  it("P2: push close (Fleet + Hub) holds while viewport is still moving and restores within ~1 frame once settled (no 150 ms linger)", async () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui/chat/web-dev", storage: { agend_tour_done: "1" }, matchNarrow: true });
    mounted.push(pg);
    const g = globalThis as any, origMatch = g.matchMedia, origVV = g.window?.visualViewport, origFetch = g.fetch;
    const vv = makeVV(844, 390);
    g.window.innerHeight = 844;
    Object.defineProperty(g.window, "visualViewport", { configurable: true, value: vv });
    g.matchMedia = (q: string) => ({
      matches: /pointer:\s*coarse|max-width:\s*899px/.test(q) && !/prefers-reduced-motion/.test(q),
      addEventListener() {}, removeEventListener() {},
    });
    g.fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });

    try {
      const { startRouter } = await import("/assets/app-nav.js" as string);
      const { Shell, shellStore } = await import("/assets/app-shell.js" as string);
      const { HubShell } = await import("/assets/hub-shell.js" as string);
      const { setKbMove } = await import("/assets/keyboard-move.js" as string);
      setKbMove("push");
      startRouter(pg.window);

      for (const which of ["fleet", "hub"] as const) {
        shellStore.set({ keyboard: false, kbStill: false, drawer: false, collapsed: false });
        vv.height = 844;
        const Stub = () => h("div", { class: which === "fleet" ? "panel p-chat" : "panel hub-chat", id: "pane" },
          h("div", { class: "scroller" }),
          h("div", { class: which === "fleet" ? "dock" : "hub-dock" },
            h("div", { class: "composer-box" }, h("div", { class: "composer" }, h("textarea", { id: "in", rows: 1 }))),
          ),
        );
        await pg.mount(h(which === "fleet" ? Shell : HubShell, { panels: new Map([["chat", { Component: Stub }]]) }));
        await settle(3);

        const shell = pg.root.querySelector(".shell") as any;
        const pane = pg.root.querySelector("#pane") as any;
        const input = pg.root.querySelector("#in") as any;

        input.focus(); fire(input, "focusin");
        vv.height = 480; vv.emit("resize");
        await settle(2);

        // Blur: keyboard still 60 px up past CLOSE_MS (200 ms) -> stays held (zero early pop-back).
        input.blur(); fire(input, "focusout", { relatedTarget: null });
        await new Promise((r) => setTimeout(r, 220));
        vv.height = 844 - 60; vv.emit("resize");
        await settle(2);
        expect(shell.hasAttribute("data-kb-closing"), `${which}: still held with 60 px remaining`).toBe(true);
        expect(pane.classList.contains("kb-composer-focus"), `${which}: .kb-composer-focus held with 60 px remaining`).toBe(true);

        // Viewport reaches closed baseline (844) -> restores within ~40 ms (1–2 frames), NOT 100+ ms!
        vv.height = 844; vv.emit("resize");
        await new Promise((r) => setTimeout(r, 40));
        vv.emit("resize");
        await settle(2);
        expect(shell.hasAttribute("data-kb-closing"), `${which}: restores quickly (~1 frame) after reaching baseline`).toBe(false);
        expect(pane.classList.contains("kb-composer-focus"), `${which}: .kb-composer-focus clears quickly after baseline`).toBe(false);

        await pg.unmount();
      }
    } finally {
      g.matchMedia = origMatch; g.fetch = origFetch;
      if (origVV !== undefined) Object.defineProperty(g.window, "visualViewport", { configurable: true, value: origVV });
    }
  });

  it("P4: chat-mode FLIP [data-kb-wait] sets --kb-wait-y to chatStart (zero frame-0 thread drop) and adds +3 ms chat lead delay vs box", async () => {
    const css = readFileSync(join(import.meta.dirname, "..", "src", "ui", "shared", "app.css"), "utf8");
    expect(css).toContain(".shell[data-kb-closing] { transition: height 0.18s cubic-bezier(0.32, 0.72, 0, 1); }");
    expect(css).toContain(".chat-main > [data-kb-follows][data-kb-wait] { transform: translateY(calc(-1 * var(--kb-wait-y, 0px))); }");

    const pg = page({ url: "http://127.0.0.1:19280/ui/chat/web-dev", storage: { agend_tour_done: "1" }, matchNarrow: true });
    mounted.push(pg);
    const g = globalThis as any, origMatch = g.matchMedia, origRAF = g.requestAnimationFrame, origCAF = g.cancelAnimationFrame;
    g.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    const rafs: Array<() => void> = [];
    g.requestAnimationFrame = (fn: () => void) => { rafs.push(fn); return rafs.length; };
    g.cancelAnimationFrame = () => {};

    try {
      const { createLift, liftOf, setKbMove, WAIT_MS } = await import("/assets/keyboard-move.js" as string);
      const ChatStub = () => h("div", { class: "panel p-chat", id: "chatPane" },
        h("div", { class: "panel-head" }),
        h("div", { class: "chat-main" },
          h("div", { class: "scroller", id: "scroller" }, h("div", { class: "thread", id: "thread" })),
          h("div", { class: "dock", id: "dock" },
            h("div", { class: "composer-box", id: "box" }, h("div", { class: "composer" }, h("textarea", { id: "msgIn", rows: 1 }))),
          ),
        ),
      );
      await pg.mount(h(ChatStub, {}));
      await settle(2);

      const pane = pg.root.querySelector("#chatPane") as any;
      const scroller = pg.root.querySelector("#scroller") as any;
      const thread = pg.root.querySelector("#thread") as any;
      const dock = pg.root.querySelector("#dock") as any;
      const box = pg.root.querySelector("#box") as any;
      const msgIn = pg.root.querySelector("#msgIn") as any;

      // Simulate dock shrinking by 120 px when data-kb-slim is applied (scroller bottom grows from 724 -> 844).
      scroller.scrollHeight = 1400; scroller.clientHeight = 670; scroller.scrollTop = 730;
      scroller.getBoundingClientRect = () => {
        const slim = pane.hasAttribute("data-kb-slim");
        return { top: slim ? 32 : 52, bottom: slim ? 800 : 680, height: slim ? 768 : 628, left: 0, right: 390, width: 390 };
      };
      thread.getBoundingClientRect = () => {
        const slim = pane.hasAttribute("data-kb-slim");
        return { top: 0, bottom: slim ? 800 : 680, height: 1400, left: 0, right: 390, width: 390 };
      };
      box.getBoundingClientRect = () => ({ top: 800, bottom: 844, height: 44, left: 0, right: 390, width: 390 });

      const calls: Array<{ el: any; opts: any }> = [];
      const mockAnim = (el: any) => (_frames: any[], opts: any) => {
        calls.push({ el, opts });
        return { cancel() {}, onfinish: null, effect: { setKeyframes() {} } };
      };
      dock.animate = mockAnim(dock);
      scroller.animate = mockAnim(scroller);
      box.animate = mockAnim(box);

      // Chat mode: before rAF fires, scroller MUST have data-kb-wait AND --kb-wait-y: 120px (zero 1-frame drop!).
      setKbMove("chat");
      const lift = createLift();
      lift.raise(liftOf(msgIn), 844 - 356, 356, true);
      expect(scroller.hasAttribute("data-kb-wait"), "chat scroller holds data-kb-wait before rAF").toBe(true);
      expect(scroller.style["--kb-wait-y"], "chat scroller preserves chatStart (120px) during data-kb-wait").toBe("120px");
      expect(dock.style["--kb-wait-y"] || "", "dock starts at 0px").toBe("");

      // Flush rAF: --kb-wait-y cleaned, WAAPI delay is WAIT_MS + 3 for chat mode!
      while (rafs.length) rafs.shift()!();
      expect(scroller.hasAttribute("data-kb-wait"), "data-kb-wait cleared on rAF").toBe(false);
      expect(scroller.style["--kb-wait-y"] || "", "--kb-wait-y cleared on rAF").toBe("");
      const chatDelay = calls.find((c) => c.el === dock)?.opts.delay;
      expect(chatDelay, "chat mode open delay is WAIT_MS + 3 ms").toBe(WAIT_MS + 3);
      lift.drop(true);

      // Box mode keeps WAIT_MS (unchanged).
      calls.length = 0; rafs.length = 0;
      setKbMove("box");
      lift.raise(liftOf(msgIn), 844 - 356, 356, true);
      while (rafs.length) rafs.shift()!();
      const boxDelay = calls.find((c) => c.el === box)?.opts.delay;
      expect(boxDelay, "box mode open delay stays WAIT_MS").toBe(WAIT_MS);
      lift.drop(true);
      setKbMove("push");
    } finally {
      g.matchMedia = origMatch; g.requestAnimationFrame = origRAF; g.cancelAnimationFrame = origCAF;
    }
  });
});
