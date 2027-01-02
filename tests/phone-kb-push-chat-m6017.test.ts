/**
 * M-6017 (real-iPhone beta.20 review m6012-verify):
 * 1. Push mode (default) open: apply slim layout on tap/focus (`data-kb-opening` + `.kb-composer-focus`) before the
 *    keyboard rises, never mid-rise, freezing thread updates via `isKbSliding()`, handing off seamlessly to `.kb-open`
 *    when `visualViewport.resize` arrives, and leaving programmatic focus / desktop / closed state untouched.
 * 2. Push mode (Fleet + Hub) close: hold `data-kb-closing` + `.kb-composer-focus` until BOTH `CLOSE_MS` (320 ms) AND
 *    the visual viewport have settled back to full height (+100 ms settle tail for iOS's trailing keyboard frames),
 *    capped at `FOLLOW_MS` (800 ms) so it can never wedge.
 * 3. Chat mode open: eliminate the ~20–45 px overshoot from remembered IME-expanded keyboard height or uncapped Pro Max
 *    portrait fallback (`kbOpenGuess` + non-composing `seenOpen` / `agend_kb_open_px`, plus smooth ease-down if a late
 *    `visualViewport.resize` is still shorter than an already-risen animation).
 */
import { afterEach, describe, expect, it } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const mounted: AppPage[] = [];
afterEach(async () => { for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } });

function makeVV(initialH = 844, initialW = 390) {
  let height = initialH, width = initialW, offsetTop = 0;
  const listeners = new Map<string, Set<() => void>>();
  const vv = {
    get width() { return width; },
    set width(v: number) { width = v; },
    get height() { return height; },
    set height(v: number) { height = v; },
    get offsetTop() { return offsetTop; },
    set offsetTop(v: number) { offsetTop = v; },
    scale: 1,
    addEventListener(k: string, fn: () => void) { if (!listeners.has(k)) listeners.set(k, new Set()); listeners.get(k)!.add(fn); },
    removeEventListener(k: string, fn: () => void) { listeners.get(k)?.delete(fn); },
    emit(k: string) { for (const fn of listeners.get(k) ?? []) fn(); },
  };
  return vv;
}

describe("M-6017: push-mode slim swap before rise, viewport-settled close, and chat-mode open no-overshoot", () => {
  it("1. Push mode open applies data-kb-opening + .kb-composer-focus on touch tap before vv.resize, freezes slides, hands off to .kb-open, and ignores programmatic focus / controls / desktop", async () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui/chat/web-dev", storage: { agend_tour_done: "1" }, matchNarrow: true });
    mounted.push(pg);
    const g = globalThis as any, origMatch = g.matchMedia, origVV = g.window?.visualViewport;
    const vv = makeVV(844, 390);
    g.window.innerHeight = 844;
    Object.defineProperty(g.window, "visualViewport", { configurable: true, value: vv });
    let coarseMatch = true;
    g.matchMedia = (q: string) => ({
      matches: coarseMatch && /pointer:\s*coarse|max-width:\s*899px/.test(q) && !/prefers-reduced-motion/.test(q),
      addEventListener() {}, removeEventListener() {},
    });

    try {
      const { startRouter } = await import("/assets/app-nav.js" as string);
      const { Shell, shellStore } = await import("/assets/app-shell.js" as string);
      const { isKbSliding, setKbMove } = await import("/assets/keyboard-move.js" as string);
      setKbMove("push");
      shellStore.set({ keyboard: false, kbStill: false, drawer: false, collapsed: false });
      startRouter(pg.window);

      const ChatStub = () => h("div", { class: "panel p-chat", id: "chatPane" },
        h("div", { class: "scroller" }),
        h("div", { class: "dock" },
          h("div", { class: "composer-box", "data-composer-focus": "" },
            h("div", { class: "composer", "data-composer-focus": "" },
              h("button", { type: "button", id: "attachBtn", class: "icon-btn" }, "📎"),
              h("textarea", { id: "msgIn", rows: 1 }),
              h("button", { type: "button", id: "sendBtn", class: "btn-send" }, "Send"),
            ),
          ),
        ),
      );
      await pg.mount(h(Shell, { panels: new Map([["chat", { Component: ChatStub }]]) }));
      await settle(3);

      const shell = pg.root.querySelector(".shell") as any;
      const chatPane = pg.root.querySelector("#chatPane") as any;
      const msgIn = pg.root.querySelector("#msgIn") as any;
      const attachBtn = pg.root.querySelector("#attachBtn") as any;

      // Programmatic focus (e.g. chat just opened, no touch tap) must NOT activate slim layout.
      msgIn.focus(); fire(msgIn, "focusin");
      await settle(2);
      expect(shell.hasAttribute("data-kb-opening"), "programmatic focus does not set data-kb-opening").toBe(false);
      expect(shell.classList.contains("kb-open"), "programmatic focus does not set kb-open").toBe(false);
      msgIn.blur(); fire(msgIn, "focusout", { relatedTarget: null });
      await settle(2);

      // Tapping Attach button while keyboard is closed must NOT trigger data-kb-opening.
      fire(attachBtn, "pointerdown", { pointerType: "touch" });
      await settle(2);
      expect(shell.hasAttribute("data-kb-opening"), "tapping Attach button does not set data-kb-opening").toBe(false);
      fire(attachBtn, "pointerup", { pointerType: "touch" });

      // Pointerdown alone must NOT move the dock out from under the finger before focus lands (fixes Chromium .tap()
      // hit-testing & prevents scroll-drag flashes). Cancelled touch clears cleanly without ever flashing slim layout.
      fire(msgIn, "pointerdown", { pointerType: "touch" });
      expect(shell.hasAttribute("data-kb-opening"), "pointerdown alone does not shift dock before focus").toBe(false);
      fire(msgIn, "pointercancel", { pointerType: "touch" });
      expect(shell.hasAttribute("data-kb-opening"), "pointercancel leaves data-kb-opening off").toBe(false);

      // Touch tap focusing #msgIn applies slim layout IMMEDIATELY on focusin (~100 ms before keyboard rises / vv.resize)!
      fire(msgIn, "pointerdown", { pointerType: "touch" });
      msgIn.focus(); fire(msgIn, "focusin");
      expect(shell.hasAttribute("data-kb-opening"), "data-kb-opening set immediately on touch focusin before keyboard rises").toBe(true);
      expect(chatPane.classList.contains("kb-composer-focus"), ".kb-composer-focus set immediately on focusin").toBe(true);
      expect(isKbSliding(), "slide freeze active during push open").toBe(true);
      fire(msgIn, "pointerup", { pointerType: "touch" }); fire(msgIn, "click");
      await settle(2);
      expect(shell.hasAttribute("data-kb-opening"), "data-kb-opening stays active while waiting for vv.resize").toBe(true);

      // vv.resize arrives: data-kb-opening holds synchronously until Preact paints .kb-open (zero un-slimmed gap),
      // then clears cleanly once .kb-open lands and releases openSlide!
      vv.height = 480; vv.emit("resize");
      expect(shell.hasAttribute("data-kb-opening") || shell.classList.contains("kb-open"), "no un-slimmed gap between data-kb-opening and .kb-open").toBe(true);
      await settle(3);
      expect(shell.classList.contains("kb-open"), ".kb-open now active").toBe(true);
      expect(shell.hasAttribute("data-kb-opening"), "data-kb-opening cleared cleanly on handover to .kb-open").toBe(false);
      expect(chatPane.classList.contains("kb-composer-focus"), ".kb-composer-focus stays active").toBe(true);
      expect(isKbSliding(), "slide freeze released once keyboard is open").toBe(false);

      // Reset to closed, programmatically focus #msgIn (no keyboard), then tap already-focused #msgIn -> click wakes push opening!
      vv.height = 844; vv.emit("resize");
      msgIn.blur(); fire(msgIn, "focusout", { relatedTarget: null });
      await new Promise((r) => setTimeout(r, 460));
      vv.emit("resize");
      await settle(2);
      msgIn.focus(); fire(msgIn, "focusin");
      await settle(2);
      expect(shell.hasAttribute("data-kb-opening"), "programmatic focus still does not set data-kb-opening").toBe(false);
      fire(msgIn, "pointerdown", { pointerType: "touch" });
      fire(msgIn, "pointerup", { pointerType: "touch" });
      fire(msgIn, "click");
      expect(shell.hasAttribute("data-kb-opening"), "tapping already-focused #msgIn activates data-kb-opening on click before rise").toBe(true);
      msgIn.blur(); fire(msgIn, "focusout", { relatedTarget: null });
      await settle(2);

      // Reset to closed and verify desktop (!coarse) never sets data-kb-opening.
      vv.height = 844; vv.emit("resize");
      msgIn.blur(); fire(msgIn, "focusout", { relatedTarget: null });
      await settle(2);
      coarseMatch = false;
      fire(msgIn, "pointerdown", { pointerType: "mouse" });
      msgIn.focus(); fire(msgIn, "focusin");
      await settle(2);
      expect(shell.hasAttribute("data-kb-opening"), "desktop never sets data-kb-opening").toBe(false);
    } finally {
      g.matchMedia = origMatch;
      if (origVV !== undefined) Object.defineProperty(g.window, "visualViewport", { configurable: true, value: origVV });
    }
  });

  it("2. Push mode close (Fleet + Hub) holds data-kb-closing past CLOSE_MS while viewport is still short, then waits CLOSE_SETTLE_MS after vv.height settles", async () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui/chat/web-dev", storage: { agend_tour_done: "1" }, matchNarrow: true });
    mounted.push(pg);
    const g = globalThis as any, origMatch = g.matchMedia, origVV = g.window?.visualViewport;
    const vv = makeVV(844, 390);
    g.window.innerHeight = 844;
    Object.defineProperty(g.window, "visualViewport", { configurable: true, value: vv });
    g.matchMedia = (q: string) => ({
      matches: /pointer:\s*coarse|max-width:\s*899px/.test(q) && !/prefers-reduced-motion/.test(q),
      addEventListener() {}, removeEventListener() {},
    });

    try {
      const { startRouter } = await import("/assets/app-nav.js" as string);
      const { Shell, shellStore } = await import("/assets/app-shell.js" as string);
      const { setKbMove } = await import("/assets/keyboard-move.js" as string);
      setKbMove("push");
      shellStore.set({ keyboard: false, kbStill: false, drawer: false, collapsed: false });
      startRouter(pg.window);

      const ChatStub = () => h("div", { class: "panel p-chat", id: "chatPane" },
        h("div", { class: "scroller" }, h("button", { type: "button", id: "outsideBtn" }, "Copy")),
        h("div", { class: "dock" },
          h("div", { class: "composer-box" }, h("div", { class: "composer" }, h("textarea", { id: "msgIn", rows: 1 }))),
        ),
      );
      await pg.mount(h(Shell, { panels: new Map([["chat", { Component: ChatStub }]]) }));
      await settle(3);

      const shell = pg.root.querySelector(".shell") as any;
      const chatPane = pg.root.querySelector("#chatPane") as any;
      const msgIn = pg.root.querySelector("#msgIn") as any;
      const outsideBtn = pg.root.querySelector("#outsideBtn") as any;

      // Open keyboard in push mode.
      msgIn.focus(); fire(msgIn, "focusin");
      vv.height = 480; vv.emit("resize");
      await settle(2);
      expect(chatPane.classList.contains("kb-composer-focus")).toBe(true);

      // Focus moves from composer to a button outside .composer-box (paired focusout + focusin, Prism b8cfab40):
      // both data-kb-closing AND .kb-composer-focus stay held while viewport is moving (120 px at 220 ms, 60 px at 320 ms)
      // until viewport settles at closed baseline + settle tail.
      msgIn.blur(); fire(msgIn, "focusout", { relatedTarget: outsideBtn });
      outsideBtn.focus(); fire(outsideBtn, "focusin");
      await settle(2);
      expect(shell.hasAttribute("data-kb-closing")).toBe(true);
      expect(chatPane.classList.contains("kb-composer-focus"), "Fleet: paired focusin on outside button keeps .kb-composer-focus during close").toBe(true);
      await new Promise((r) => setTimeout(r, 220));
      vv.height = 844 - 120; vv.emit("resize"); // 120 px still covered (< 150 px, > 12 px baseline!)
      await settle(2);
      expect(shell.hasAttribute("data-kb-closing"), "Fleet: 120 px remaining at 220 ms stays held").toBe(true);
      await new Promise((r) => setTimeout(r, 110));
      vv.height = 844 - 60; vv.emit("resize"); // 60 px still covered past 320 ms!
      await settle(2);
      expect(shell.hasAttribute("data-kb-closing"), "Fleet: 60 px remaining past CLOSE_MS stays held").toBe(true);
      expect(chatPane.classList.contains("kb-composer-focus"), "Fleet: .kb-composer-focus stays held while 60 px remains").toBe(true);

      // Now iOS reaches closed baseline (844): still holds through CLOSE_SETTLE_MS (~100 ms) for trailing keyboard frames.
      vv.height = 844; vv.emit("resize");
      await settle(2);
      expect(shell.hasAttribute("data-kb-closing"), "holds briefly for trailing keyboard frames right after vv.height returns to 844").toBe(true);
      expect(chatPane.classList.contains("kb-composer-focus")).toBe(true);

      // After settle tail (>120 ms), both clear together!
      await new Promise((r) => setTimeout(r, 140));
      vv.emit("resize");
      await settle(2);
      expect(shell.hasAttribute("data-kb-closing"), "data-kb-closing clears once viewport is settled").toBe(false);
      expect(chatPane.classList.contains("kb-composer-focus"), ".kb-composer-focus clears once viewport is settled").toBe(false);

      // Rapid reopen mid-close hands off from data-kb-closing to data-kb-opening with zero gap!
      msgIn.focus(); fire(msgIn, "focusin");
      vv.height = 480; vv.emit("resize");
      await settle(2);
      msgIn.blur(); fire(msgIn, "focusout", { relatedTarget: null });
      await settle(2);
      expect(shell.hasAttribute("data-kb-closing")).toBe(true);
      vv.height = 844;
      fire(msgIn, "pointerdown", { pointerType: "touch" });
      msgIn.focus(); fire(msgIn, "focusin");
      expect(shell.hasAttribute("data-kb-opening"), "rapid reopen mid-close sets data-kb-opening immediately").toBe(true);
      expect(chatPane.classList.contains("kb-composer-focus"), "rapid reopen keeps .kb-composer-focus").toBe(true);
      fire(msgIn, "pointerup", { pointerType: "touch" });

      // HubShell parity (Prism S-1856 P2 #3): push open pre-rise + moving-close baseline hold (120 px / 60 px -> 0 px).
      fire(msgIn, "click");
      await pg.unmount();
      const origFetch = g.fetch;
      g.fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });
      try {
        const { HubShell } = await import("/assets/hub-shell.js" as string);
        shellStore.set({ keyboard: false, kbStill: false, drawer: false, collapsed: false });
        vv.height = 844;
        const HubStub = () => h("div", { class: "panel hub-chat", id: "hubPane" },
          h("div", { class: "scroller" }, h("button", { type: "button", id: "hubOutsideBtn" }, "Copy")),
          h("div", { class: "hub-dock" },
            h("div", { class: "composer-box" }, h("div", { class: "composer" }, h("textarea", { id: "hubMsgIn", rows: 1 }))),
          ),
        );
        await pg.mount(h(HubShell, { panels: new Map([["chat", { Component: HubStub }]]) }));
        await settle(3);
        const hubShell = pg.root.querySelector(".shell") as any;
        const hubPane = pg.root.querySelector("#hubPane") as any;
        const hubIn = pg.root.querySelector("#hubMsgIn") as any;
        const hubOutsideBtn = pg.root.querySelector("#hubOutsideBtn") as any;

        fire(hubIn, "pointerdown", { pointerType: "touch" });
        expect(hubShell.hasAttribute("data-kb-opening"), "Hub: pointerdown alone does not shift dock before focus").toBe(false);
        hubIn.focus(); fire(hubIn, "focusin");
        expect(hubShell.hasAttribute("data-kb-opening"), "Hub: data-kb-opening set immediately on touch focusin").toBe(true);
        expect(hubPane.classList.contains("kb-composer-focus"), "Hub: .kb-composer-focus set immediately on focusin").toBe(true);
        fire(hubIn, "pointerup", { pointerType: "touch" }); fire(hubIn, "click");
        vv.height = 480; vv.emit("resize");
        await settle(3);
        expect(hubShell.classList.contains("kb-open"), "Hub: .kb-open active").toBe(true);
        expect(hubShell.hasAttribute("data-kb-opening"), "Hub: data-kb-opening cleared on handover").toBe(false);

        // Paired focusout + focusin onto an outside button keeps .kb-composer-focus through viewport settlement (Prism b8cfab40).
        hubIn.blur(); fire(hubIn, "focusout", { relatedTarget: hubOutsideBtn });
        hubOutsideBtn.focus(); fire(hubOutsideBtn, "focusin");
        await settle(2);
        expect(hubShell.hasAttribute("data-kb-closing")).toBe(true);
        expect(hubPane.classList.contains("kb-composer-focus"), "Hub: paired focusin on outside button keeps .kb-composer-focus during close").toBe(true);
        await new Promise((r) => setTimeout(r, 220));
        vv.height = 844 - 120; vv.emit("resize");
        await settle(2);
        expect(hubShell.hasAttribute("data-kb-closing"), "Hub: 120 px remaining at 220 ms stays held").toBe(true);
        await new Promise((r) => setTimeout(r, 110));
        vv.height = 844 - 60; vv.emit("resize");
        await settle(2);
        expect(hubShell.hasAttribute("data-kb-closing"), "Hub: 60 px remaining past CLOSE_MS stays held").toBe(true);
        expect(hubPane.classList.contains("kb-composer-focus"), "Hub: .kb-composer-focus stays held while 60 px remains").toBe(true);
        vv.height = 844; vv.emit("resize");
        await settle(2);
        expect(hubShell.hasAttribute("data-kb-closing"), "Hub: holds through settle tail after reaching baseline").toBe(true);
        await new Promise((r) => setTimeout(r, 140));
        vv.emit("resize");
        await settle(2);
        expect(hubShell.hasAttribute("data-kb-closing"), "Hub: clears after settle tail").toBe(false);
        expect(hubPane.classList.contains("kb-composer-focus"), "Hub: .kb-composer-focus clears after settle tail").toBe(false);
      } finally {
        g.fetch = origFetch;
      }
    } finally {
      g.matchMedia = origMatch;
      if (origVV !== undefined) Object.defineProperty(g.window, "visualViewport", { configurable: true, value: origVV });
    }
  });

  it("3. Chat mode open avoids ~20–45 px overshoot: Pro Max 956 pt caps cold-start portrait guess at 364 px, IME candidate expansion never poisons base opening height, and late shorter resize eases smoothly", async () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui/chat/web-dev", storage: { agend_tour_done: "1" }, matchNarrow: true });
    mounted.push(pg);
    const g = globalThis as any, origMatch = g.matchMedia, origVV = g.window?.visualViewport;
    // Simulate iPhone 16 Pro Max logical viewport (440x956).
    const vv = makeVV(956, 440);
    g.window.innerHeight = 956;
    Object.defineProperty(g.window, "visualViewport", { configurable: true, value: vv });
    g.matchMedia = (q: string) => ({
      matches: /pointer:\s*coarse|max-width:\s*899px/.test(q) && !/prefers-reduced-motion/.test(q),
      addEventListener() {}, removeEventListener() {},
    });

    try {
      const { startRouter } = await import("/assets/app-nav.js" as string);
      const { Shell, shellStore } = await import("/assets/app-shell.js" as string);
      const { createLift, liftOf, setKbMove, WAIT_MS } = await import("/assets/keyboard-move.js" as string);
      setKbMove("chat");
      shellStore.set({ keyboard: false, kbStill: false, drawer: false, collapsed: false });
      startRouter(pg.window);

      const ChatStub = () => h("div", { class: "panel p-chat", id: "chatPane" },
        h("div", { class: "scroller" }, h("div", { class: "thread" })),
        h("div", { class: "dock", id: "dockEl" },
          h("div", { class: "composer-box", id: "boxEl" }, h("div", { class: "composer" }, h("textarea", { id: "msgIn", rows: 1 }))),
        ),
      );
      await pg.mount(h(Shell, { panels: new Map([["chat", { Component: ChatStub }]]) }));
      await settle(3);

      const dock = pg.root.querySelector("#dockEl") as any;
      const box = pg.root.querySelector("#boxEl") as any;
      const msgIn = pg.root.querySelector("#msgIn") as any;
      box.getBoundingClientRect = () => {
        const liftPx = parseFloat(dock.style["--kb-lift"] || "0") || 0;
        return { top: 912 - liftPx, bottom: 956 - liftPx, height: 44, left: 0, right: 440, width: 440 };
      };

      // Part A: Cold-start open on 956 pt iPhone Pro Max must guess <= 364 px (NOT 0.43 * 956 = 411 px!).
      fire(msgIn, "pointerdown", { pointerType: "touch" });
      msgIn.focus(); fire(msgIn, "focusin");
      fire(msgIn, "pointerup", { pointerType: "touch" }); fire(msgIn, "click");
      await settle(2);
      const coldLift = parseFloat(dock.style["--kb-lift"] || "0");
      expect(coldLift, "Pro Max cold-start portrait lift capped at 364 px (eliminates 47 px overshoot)").toBe(364);

      // Part A2 (Prism dfea0ecd): quick composition starts BEFORE 300 ms settle (356 px -> compositionstart at 50 ms ->
      // 386 px -> compositionend -> blur). Raw seenHere holds 386, but no settled pre-IME sample qualified -> next open
      // must use the capped 364 px default, NEVER raw seenHere (386 px)!
      vv.height = 956 - 356; vv.emit("resize");
      await new Promise((r) => setTimeout(r, 50));
      fire(msgIn, "compositionstart", { data: "" });
      vv.height = 956 - 386; vv.emit("resize");
      await settle(2);
      fire(msgIn, "compositionend", { data: "快" });
      msgIn.blur(); fire(msgIn, "focusout", { relatedTarget: null });
      vv.height = 956; vv.emit("resize");
      await new Promise((r) => setTimeout(r, 260));
      await settle(2);
      expect(dock.style["--kb-lift"] || "", "keyboard closed cleanly after quick composition").toBe("");

      fire(msgIn, "pointerdown", { pointerType: "touch" });
      msgIn.focus(); fire(msgIn, "focusin");
      fire(msgIn, "pointerup", { pointerType: "touch" }); fire(msgIn, "click");
      await settle(2);
      const quickLift = parseFloat(dock.style["--kb-lift"] || "0");
      expect(quickLift, "after quick composition with no settled pre-IME sample, falls back to capped 364 px (never raw seenHere 386)").toBe(364);

      // Real keyboard fires a mid-rise reading (170 px) before reaching its resting 356 px height (Prism S-1856 P2 #2),
      // then settles for >300 ms, then Zhuyin composition expands candidate bar to 386 px (+30 px).
      vv.height = 956 - 170; vv.emit("resize");
      await new Promise((r) => setTimeout(r, 40));
      vv.height = 956 - 356; vv.emit("resize");
      await new Promise((r) => setTimeout(r, 340));
      vv.emit("resize");
      await settle(2);
      fire(msgIn, "compositionstart", { data: "" });
      vv.height = 956 - 386; vv.emit("resize");
      await settle(2);
      fire(msgIn, "compositionend", { data: "測試" });
      msgIn.blur(); fire(msgIn, "focusout", { relatedTarget: null });
      vv.height = 956; vv.emit("resize");
      await new Promise((r) => setTimeout(r, 260));
      await settle(2);
      expect(dock.style["--kb-lift"] || "", "keyboard closed cleanly before Part B reopen").toBe("");

      // Part B: Next open must use the settled base height (356 px) — NEVER mid-rise 170 px, NEVER IME-expanded 386 px!
      fire(msgIn, "pointerdown", { pointerType: "touch" });
      msgIn.focus(); fire(msgIn, "focusin");
      fire(msgIn, "pointerup", { pointerType: "touch" }); fire(msgIn, "click");
      await settle(2);
      const nextLift = parseFloat(dock.style["--kb-lift"] || "0");
      expect(nextLift, "subsequent open uses settled base 356 px height (not mid-rise 170 or IME 386)").toBe(356);

      // Part C: If a live rise in createLift already rose past a shorter late vv.resize (364 -> 320 px), it starts a
      // smooth FIX_MS ease-down from live lift; and a second reading (325 px) one frame later retargets from live lift
      // instead of replacing keyframes with a 0-based opening spring (Prism S-1856 P2 #1).
      msgIn.blur(); fire(msgIn, "focusout", { relatedTarget: null });
      vv.height = 956; vv.emit("resize");
      await settle(2);
      const scroller = pg.root.querySelector(".scroller") as any;
      const captured: Array<{ el: any; frames: any[]; opts: any; setCalls: any[][] }> = [];
      const mockAnimate = (el: any) => (frames: any[], opts: any) => {
        const rec = { el, frames, opts, setCalls: [] as any[][] };
        captured.push(rec);
        return { cancel() {}, onfinish: null, effect: { setKeyframes(kf: any[]) { rec.setCalls.push(kf); } } };
      };
      dock.animate = mockAnimate(dock);
      scroller.animate = mockAnimate(scroller);
      const origGetCS = g.getComputedStyle;
      let fakeTransform = "matrix(1, 0, 0, 1, 0, -355)";
      g.getComputedStyle = () => ({ transform: fakeTransform });
      try {
        const lift = createLift();
        lift.raise(liftOf(msgIn), 956 - 364, 364, true);
        await settle(2);
        await new Promise((r) => setTimeout(r, WAIT_MS + 25));
        captured.length = 0;
        // 1st late reading: shorter (320 px) after spring reached 355 px -> starts FIX_MS ease 355 -> 320.
        lift.raise(liftOf(msgIn), 956 - 320, 320, false);
        const dockFixes1 = captured.filter((c) => c.el === dock);
        expect(dockFixes1.length, "overshot rise starts a smooth ease-down animation").toBe(1);
        expect(dockFixes1[0]!.frames[0].transform, "ease starts from live sampled -355px (zero snap)").toBe("translateY(-355px)");
        expect(dockFixes1[0]!.frames.at(-1).transform, "ease lands cleanly on real -320px").toBe("translateY(-320px)");
        // 2nd reading one frame later while FIX_MS is active (325 px, still within rising()): must retarget from live
        // sampled lift (-342px) -> -325px and NEVER call setKeyframes with a 0-based spring!
        fakeTransform = "matrix(1, 0, 0, 1, 0, -342)";
        lift.raise(liftOf(msgIn), 956 - 325, 325, false);
        const dockFixes2 = captured.filter((c) => c.el === dock);
        expect(dockFixes1[0]!.setCalls.length, "never replaces FIX_MS keyframes with a 0-based spring").toBe(0);
        expect(dockFixes2.length, "second reading starts a retargeted FIX_MS ease").toBe(2);
        expect(dockFixes2[1]!.frames[0].transform, "retarget starts from live sampled -342px (never 0px)").toBe("translateY(-342px)");
        expect(dockFixes2[1]!.frames.at(-1).transform, "retarget lands cleanly on -325px").toBe("translateY(-325px)");
        lift.drop(true);
      } finally {
        delete dock.animate;
        delete scroller.animate;
        g.getComputedStyle = origGetCS;
      }

      setKbMove("push");
    } finally {
      g.matchMedia = origMatch;
      if (origVV !== undefined) Object.defineProperty(g.window, "visualViewport", { configurable: true, value: origVV });
    }
  });

  it("4. Chromium tap hit-test + m3244 IME composition: pointerdown never shifts dock before focus, so tap lands on #msgIn and shell fits 480 -> 436 px while composing", async () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui/chat/web-dev", storage: { agend_tour_done: "1" }, matchNarrow: true });
    mounted.push(pg);
    const g = globalThis as any, origMatch = g.matchMedia, origVV = g.window?.visualViewport;
    const vv = makeVV(844, 390);
    g.window.innerHeight = 844;
    Object.defineProperty(g.window, "visualViewport", { configurable: true, value: vv });
    g.matchMedia = (q: string) => ({
      matches: /pointer:\s*coarse|max-width:\s*899px/.test(q) && !/prefers-reduced-motion/.test(q),
      addEventListener() {}, removeEventListener() {},
    });

    try {
      const { startRouter } = await import("/assets/app-nav.js" as string);
      const { Shell, shellStore } = await import("/assets/app-shell.js" as string);
      const { setKbMove } = await import("/assets/keyboard-move.js" as string);
      setKbMove("push");
      shellStore.set({ keyboard: false, kbStill: false, drawer: false, collapsed: false });
      startRouter(pg.window);

      const ChatStub = () => h("div", { class: "panel p-chat", id: "chatPane" },
        h("div", { class: "scroller" }),
        h("div", { class: "dock" },
          h("div", { class: "composer-box" }, h("div", { class: "composer" }, h("textarea", { id: "msgIn", rows: 1 }))),
        ),
      );
      await pg.mount(h(Shell, { panels: new Map([["chat", { Component: ChatStub }]]) }));
      await settle(3);

      const shell = pg.root.querySelector(".shell") as any;
      const main = pg.root.querySelector("#main") as any;
      const chatPane = pg.root.querySelector("#chatPane") as any;
      const msgIn = pg.root.querySelector("#msgIn") as any;

      // Model real phone CSS: closed dock sits above 34 px safe-area padding (top 775..809); slim dock drops 34 px to 809..844.
      const msgInRect = () => {
        const slim = (shell.classList.contains("kb-open") || shell.hasAttribute("data-kb-opening")) && chatPane.classList.contains("kb-composer-focus");
        return slim ? { top: 809, bottom: 844 } : { top: 775, bottom: 809 };
      };

      // Simulate Chromium's page.locator("#msgIn").tap(): sample center y = 792 before pointerdown, then hit-test
      // at y = 792 on pointerup/click — if pointerdown shifted the dock down 34 px, y = 792 misses #msgIn and focuses #main!
      const tapY = Math.round((msgInRect().top + msgInRect().bottom) / 2);
      fire(msgIn, "pointerdown", { pointerType: "touch" });
      const afterDown = msgInRect();
      const hitTarget = tapY >= afterDown.top && tapY <= afterDown.bottom ? msgIn : main;
      hitTarget.focus(); fire(hitTarget, "focusin");
      fire(hitTarget, "pointerup", { pointerType: "touch" }); fire(hitTarget, "click");
      await settle(2);

      expect(g.document.activeElement, "tap focuses #msgIn, not #main").toBe(msgIn);
      expect(shell.hasAttribute("data-kb-opening"), "slim layout activates immediately on focusin before vv.resize").toBe(true);

      // m3244 1-bar sequence: keyboard up (480 px), then IME compositionstart + candidate bar (436 px).
      vv.height = 480; vv.emit("resize");
      await settle(3);
      expect(shell.classList.contains("kb-open"), "kb-open active at 480 px").toBe(true);
      expect(shell.style.height, "shell matches 480 px view").toBe("480px");

      fire(msgIn, "compositionstart", { data: "ㄋ" });
      vv.height = 436; vv.emit("resize");
      await settle(2);
      expect(shell.classList.contains("kb-open"), "kb-open stays active mid-composition").toBe(true);
      expect(shell.style.height, "m3244: shell shrinks to 436 px candidate bar mid-composition so box stays on screen").toBe("436px");

      // Candidate bar hiding mid-composition does not grow shell before compositionend.
      vv.height = 480; vv.emit("resize");
      await settle(2);
      expect(shell.style.height, "m3244: bar gone mid-composition grows nothing yet").toBe("436px");
    } finally {
      g.matchMedia = origMatch;
      if (origVV !== undefined) Object.defineProperty(g.window, "visualViewport", { configurable: true, value: origVV });
    }
  });
});
