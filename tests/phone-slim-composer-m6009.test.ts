/**
 * M-6009 (the user, iPhone, v3 thin bar): phone chat (Fleet and Hub) slims its chrome while the keyboard is open across
 * every keyboard mode (push, box, chat, native) while leaving keyboard-closed, desktop, and tablet pixel-identical to today.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const mounted: AppPage[] = [];
afterEach(async () => { for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } });

const barCss = () => readFileSync(join(import.meta.dirname, "..", "src", "ui", "shared", "chat-work-bar.css"), "utf8");
const hubCss = () => readFileSync(join(import.meta.dirname, "..", "src", "ui", "shared", "hub-chat.css"), "utf8");
const panelChat = () => readFileSync(join(import.meta.dirname, "..", "src", "ui", "panel-chat.js"), "utf8");
const panelHub = () => readFileSync(join(import.meta.dirname, "..", "src", "ui", "panel-hub.js"), "utf8");

describe("M-6009: phone slim stack while typing", () => {
  it("liftOf sets gap: 0 in box and chat modes so the flat composer sits directly on the keyboard bar", async () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui/chat/web-dev", storage: { agend_tour_done: "1" }, matchNarrow: true });
    mounted.push(pg);
    const { liftOf, setKbMove } = await import("/assets/keyboard-move.js" as string);
    const dock = pg.document.createElement("div"); dock.setAttribute("class", "dock");
    const box = pg.document.createElement("div"); box.setAttribute("class", "composer-box");
    const ta = pg.document.createElement("textarea");
    box.appendChild(ta); dock.appendChild(box); pg.document.body.appendChild(dock);

    setKbMove("box");
    expect(liftOf(ta)?.gap, "box mode gap is 0").toBe(0);
    setKbMove("chat");
    expect(liftOf(ta)?.gap, "chat mode gap is 0").toBe(0);
    setKbMove("push");
    expect(liftOf(ta), "push mode does not lift").toBeNull();
  });

  it("ComposerInput re-measures a non-empty draft when rowKey toggles on keyboard open/close, and defers while composing", async () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui/chat/web-dev", storage: { agend_tour_done: "1" }, matchNarrow: true });
    mounted.push(pg);
    const { ComposerInput } = await import("/assets/chat-composer.js" as string);
    const { useState } = await import("/assets/app-html.js" as string);

    let setRowKey!: (v: boolean) => void;
    let measuredH = 44;
    const Host = () => {
      const [kb, setKb] = useState(false);
      setRowKey = setKb;
      return h(ComposerInput, {
        value: "hello",
        placeholder: "Message…",
        onValue() {},
        send: { hidden: false, disabled: false, label: "Send", onClick() {} },
        rowKey: kb,
      });
    };
    await pg.mount(h(Host, {}));
    await settle(2);
    const ta = pg.root.querySelector("#msgIn") as any;
    Object.defineProperty(ta, "scrollHeight", { configurable: true, get: () => measuredH });

    // Initial mount measured at 44px; keyboard opens -> flat composer measures at 31px.
    measuredH = 31;
    setRowKey(true);
    await settle(2);
    expect(ta.style.height, "re-measured to slim 31px on keyboard open").toBe("31px");

    // Mid-composition rowKey flip must NOT touch style.height until compositionend.
    fire(ta, "compositionstart", { data: "" });
    measuredH = 44;
    setRowKey(false);
    await settle(2);
    expect(ta.style.height, "deferred while IME composes").toBe("31px");

    fire(ta, "compositionend", { data: "hello" });
    await settle(2);
    expect(ta.style.height, "flushed after compositionend").toBe("44px");
  });

  it("panel-chat.js passes narrow keyboard state as rowKey to ComposerInput", () => {
    const src = panelChat();
    expect(src).toContain("const kbSlim = useStore(shellModule.shellStore, (st) => narrow && !!st.keyboard);");
    expect(src).toContain("rowKey=${kbSlim}");
  });

  it("chat-work-bar.css scopes M-6009 thin header, hidden rows, flat 40pt composer (44pt tap targets), and box overlay header to phones only", () => {
    const css = barCss();
    const start = css.indexOf("/* M-6009");
    expect(start).toBeGreaterThan(0);
    const block = css.slice(start);
    expect(block).toContain("@media (max-width: 899px), (pointer: coarse) and (max-height: 500px) and (max-width: 1023px)");
    // 1. Box mode steady overlay header: normal flow when closed (never covers Start button/pre-thread controls or
    // double-pads chat-card + chat_header widget); reserves measured closed height once on .p-chat only while lifted.
    expect(block).toContain('html[data-kb-move="box"] .p-chat[data-kb-head-held] { position: relative; padding-top: var(--kb-head-h, 0); }');
    expect(block).toContain('html[data-kb-move="box"] .p-chat[data-kb-head-held] > .panel-head { position: absolute; top: 0; left: 0; right: 0; z-index: 25; }');
    expect(block).not.toContain(":has(> .chat-main");
    expect(block).not.toContain(":is(.chat-card, .aw-chat_header)");
    // 2. Thin ~28pt header (status dot + name only, status-text and buttons hidden while keeping dialogs).
    expect(block).toContain("min-height: 28px;");
    expect(block).toContain("order: -1;");
    expect(block).toContain("> .panel-head .panel-sub .status");
    expect(block).toContain("font-size: 0;");
    expect(block).toContain("> .panel-head :is(.sb-open, .sb-new, .sb-search, .inst-switch)");
    expect(block).toContain("> .panel-head .panel-actions > :not(.dlg)");
    // 3. Model/focus (.composer-hit > .work-line on phones) and quick replies (.qr) hidden while typing in all modes; box holds dock height without moving thread.
    expect(block).toContain(":is(.composer-hit > .work-line, .composer-shortcuts > :is(.work-line, .qr))");
    expect(block).toContain(".p-chat .dock[data-kb-held] { overflow: visible; padding-inline: 0; }");
    expect(block).toContain("visibility: hidden;");
    // 4. Flat 44pt whole-pixel cardless composer directly on keyboard bar (0px gap, 0px button protrusion, 44px tap targets preserved).
    expect(block).toContain("border-radius: 0;");
    expect(block).toContain("--composer-line: var(--s-7);");
    expect(block).toContain("min-height: var(--tap);");
    expect(block).toContain("padding: calc((var(--tap) - var(--s-7)) / 2) max(var(--s-2), env(safe-area-inset-right)) calc((var(--tap) - var(--s-7)) / 2) max(var(--s-2), env(safe-area-inset-left));");
    expect(block).toContain("padding-block: calc((var(--composer-line) - var(--lh-md)) / 2);");
    expect(block).toContain("width: var(--tap);");
    expect(block).toContain("height: var(--tap);");
    expect(block).toContain("margin-block: calc((var(--composer-line) - var(--tap)) / 2);");
    expect(block).toContain("background-clip: content-box;");
    // 5. Does not override today's max-height rules inside the M-6009 block (long drafts grow to today's cap then scroll inside).
    expect(block.slice(block.indexOf("{") + 1)).not.toContain("max-height:");
    // 6. Scoped to Fleet .p-chat only (never Hub composers).
    expect(block).not.toContain(".hub-room-composer");
  });

  it("Hub RoomComposer re-measures a non-empty draft when shellStore.keyboard toggles, and defers while composing", async () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui/hub", storage: { agend_tour_done: "1" }, matchNarrow: true });
    mounted.push(pg);
    const { shellStore } = await import("/assets/shell-core.js" as string);
    const { RoomComposer } = await import("/ui/js/hub-room-composer.js" as string);
    shellStore.set({ keyboard: false });

    const detail = { room: { id: "r1", kind: "group", name: "Ops" }, members: [], settings: {} };
    const store = { send: async () => ({ ok: true }) };
    const inputRef = { current: null as any }, insertRef = { current: null };
    await pg.mount(h(RoomComposer, { draftKey: "room\ntest\nr1", store, detail, inputRef, insertRef }));
    await settle(2);
    const ta = pg.root.querySelector("#msgIn") as any;
    ta.value = "hello hub";
    fire(ta, "input", { target: ta });
    await settle(2);

    let measuredH = 31;
    Object.defineProperty(ta, "scrollHeight", { configurable: true, get: () => measuredH });
    shellStore.set({ keyboard: true });
    await settle(2);
    expect(ta.style.height, "Hub RoomComposer re-measured on keyboard open").toBe("31px");

    fire(ta, "compositionstart", { data: "" });
    measuredH = 44;
    shellStore.set({ keyboard: false });
    await settle(2);
    expect(ta.style.height, "Hub RoomComposer deferred while composing").toBe("31px");

    fire(ta, "compositionend", { data: "hello hub" });
    await settle(2);
    expect(ta.style.height, "Hub RoomComposer flushed after compositionend").toBe("44px");
  });

  it("panel-hub.js passes narrow keyboard state as rowKey and hub-chat.css scopes M-6009 thin header, hidden rows and flat composer to phone keyboard-open", () => {
    const src = panelHub();
    expect(src).toContain("const kbSlim = useStore(shellStore, (st) => !wide && !!st.keyboard);");
    expect(src).toContain("rowKey=${kbSlim}");

    const css = hubCss();
    const start = css.indexOf("/* M-6009");
    expect(start).toBeGreaterThan(0);
    const block = css.slice(start);
    expect(block).toContain("@media (max-width: 899px), (pointer: coarse) and (max-height: 500px) and (max-width: 1023px)");
    expect(block).toContain(".shell:is(.kb-open, [data-kb-opening], [data-kb-closing]):not(.sb-open) .hub-chat.kb-composer-focus .hub-chat-head");
    expect(block).not.toContain(":has(.composer-box:focus-within)");
    expect(block).toContain("min-height: 28px;");
    expect(block).toContain(".hub-dock :is(.work-bar, .hub-files-off)");
    expect(block).toContain(".hub-dock > .dock-col > :not(.composer-box):not(.composer-row):not(.work-bar):not(.hub-files-off)");
    expect(block).toContain("order: -1;");
    expect(block).toContain("border-radius: 0;");
    expect(block).toContain("--composer-line: var(--s-7);");
    expect(block).toContain("min-height: var(--tap);");
    expect(block).toContain("padding: calc((var(--tap) - var(--s-7)) / 2) max(var(--s-2), env(safe-area-inset-right)) calc((var(--tap) - var(--s-7)) / 2) max(var(--s-2), env(safe-area-inset-left));");
    expect(block).toContain("width: var(--tap);");
    expect(block).toContain("height: var(--tap);");
    expect(block).toContain("margin-block: calc((var(--composer-line) - var(--tap)) / 2);");
    expect(block).toContain("background-clip: content-box;");
    expect(block.slice(block.indexOf("{") + 1)).not.toContain("max-height:");
  });

  it("M-6010 geometry invariants: whole-pixel textarea padding and 0 px button protrusion below .composer/.shell in both Fleet and Hub", () => {
    const tokens = readFileSync(join(import.meta.dirname, "..", "src", "ui", "shared", "tokens.css"), "utf8");
    const px = (name: string) => {
      const m = tokens.match(new RegExp(`${name}:\\s*(\\d+)px`));
      expect(m, `token ${name} found`).toBeTruthy();
      return Number(m![1]);
    };
    const tap = px("--tap"), s7 = px("--s-7"), s1 = px("--s-1"), lhMd = px("--lh-md");
    // Exact integer textarea vertical padding: (32 - 24) / 2 = 4 px (no .5 px subpixel rounding on 3x Retina).
    expect((s7 - lhMd) % 2, "textarea padding-block is a whole pixel").toBe(0);
    expect((s7 - lhMd) / 2, "textarea padding-block is non-negative").toBeGreaterThanOrEqual(0);
    // Exact integer composer vertical padding and button negative margin: 6 px + (-6 px) = 0 px protrusion below .shell.
    expect((tap - s7) % 2, "composer padding-block and button margin-block are whole pixels").toBe(0);
    const padBlock = (tap - s7) / 2;
    const btnMarginBlock = (s7 - tap) / 2;
    expect(padBlock + btnMarginBlock, "44 px buttons never protrude below .composer/.dock/.shell").toBeGreaterThanOrEqual(0);
    // Send drawn at 36x36 inside 44x44 tap target (44 - 2*4 = 36).
    expect(tap - 2 * s1, "Send drawn at 36x36 inside 44x44 tap target").toBe(36);
    for (const [label, css] of [["Fleet chat-work-bar.css", barCss()], ["Hub hub-chat.css", hubCss()]] as const) {
      const block = css.slice(css.indexOf("/* M-6009"));
      expect(block, `${label}: no odd 31px --composer-line`).not.toContain("--composer-line: 31px");
      expect(block, `${label}: uses even var(--s-7) --composer-line`).toContain("--composer-line: var(--s-7);");
      expect(block, `${label}: uses var(--tap) min-height`).toContain("min-height: var(--tap);");
      expect(block, `${label}: composer padding-block balances button margin-block`).toContain("padding: calc((var(--tap) - var(--s-7)) / 2)");
      expect(block, `${label}: Send drawn at 36x36 via var(--s-1) padding`).toContain(".composer > :is(.btn-send, .btn-stop)");
      expect(block, `${label}: Send padding var(--s-1)`).toContain("padding: var(--s-1);");
    }
  });

  it("fitComposerHeight locks .composer-box minHeight during auto re-measure so sibling .scroller never bounces in WebKit", async () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui/chat/web-dev", storage: { agend_tour_done: "1" }, matchNarrow: true });
    mounted.push(pg);
    const { fitComposerHeight } = await import("/assets/chat-composer.js" as string);
    const box = pg.document.createElement("div") as any; box.setAttribute("class", "composer-box");
    box.style.minHeight = "";
    const ta = pg.document.createElement("textarea") as any;
    box.appendChild(ta); pg.document.body.appendChild(box);
    Object.defineProperty(box, "offsetHeight", { configurable: true, get: () => 110 });
    let minDuringAuto = "";
    Object.defineProperty(ta, "scrollHeight", {
      configurable: true,
      get: () => { minDuringAuto = box.style.minHeight; return 79; },
    });
    ta.style.height = "92px";
    fitComposerHeight(ta, "one\ntwo\nthree");
    expect(minDuringAuto, "box minHeight held while measuring auto").toBe("110px");
    expect(ta.style.height, "measured height applied").toBe("79px");
    expect(box.style.minHeight, "box minHeight restored after measure").toBe("");
  });

  it("chat-thread stays pinned when keyboard-open chrome collapse grows .scroller (clamping scrollTop) then Reply partially shrinks it before onScroll, and leaves non-keyboard growth alone", async () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui/chat/web-dev", storage: { agend_tour_done: "1" }, matchNarrow: true });
    mounted.push(pg);
    await import("/assets/chat-render.js" as string);
    const { createThread } = await import("/assets/chat-thread.js" as string);
    const shell = pg.document.createElement("div") as any; shell.setAttribute("class", "shell");
    const scroller = pg.document.createElement("div") as any;
    const list = pg.document.createElement("div") as any;
    scroller.appendChild(list); shell.appendChild(scroller); pg.document.body.appendChild(shell);
    let viewH = 626, top = 0;
    const totalH = 2000;
    Object.defineProperty(scroller, "clientHeight", { configurable: true, get: () => viewH });
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: () => totalH });
    Object.defineProperty(scroller, "scrollTop", {
      configurable: true,
      get: () => top,
      set: (v: number) => { top = Math.max(0, Math.min(v, totalH - viewH)); },
    });
    const th = createThread(list, scroller, {
      t: (k: string) => k, tf: (k: string) => k, isUser: (m: any) => m.role === "user",
      onJump() {}, onEmpty() {}, setPreviewOptIn() {}, copyText: async () => true, download() {}, toggleWrap() {},
    });
    th.render([{ boot: "b", id: 1, instance: "w", sender: "w", role: "agent", text: "hi", ts: "2027-01-01T00:00:00Z" }], { restore: null });
    expect(top).toBe(totalH - 626);

    // 1. Keyboard opens (.shell.kb-open) & hides work-line + quick replies: scroller grows to 739 -> browser clamps scrollTop to 2000-739=1261.
    // 2. Reply bar renders in the same turn before onScroll: scroller shrinks to 687 (still > lastView 626), scrollTop stays 1261.
    shell.classList.add("kb-open");
    viewH = 687;
    top = totalH - 739;
    th.onScroll();
    expect(top, "re-pinned to bottom of 687px scroller during keyboard open").toBe(totalH - 687);

    // 3. Outside keyboard transition (keyboard closed): view growth does NOT snap an unrelated jump back to bottom.
    shell.classList.remove("kb-open");
    viewH = 740;
    top = 400;
    th.onScroll();
    expect(top, "non-keyboard view growth does not snap back to bottom").toBe(400);
  });

  it("chat-thread explicit reveal() stays at the jumped row even after view growth during keyboard open with no recent pointer input", async () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui/chat/web-dev", storage: { agend_tour_done: "1" }, matchNarrow: true });
    mounted.push(pg);
    await import("/assets/chat-render.js" as string);
    const { createThread } = await import("/assets/chat-thread.js" as string);
    const shell = pg.document.createElement("div") as any; shell.setAttribute("class", "shell kb-open");
    const scroller = pg.document.createElement("div") as any;
    const list = pg.document.createElement("div") as any;
    scroller.appendChild(list); shell.appendChild(scroller); pg.document.body.appendChild(shell);
    let viewH = 626, top = 0;
    const totalH = 2000;
    Object.defineProperty(scroller, "clientHeight", { configurable: true, get: () => viewH });
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: () => totalH });
    Object.defineProperty(scroller, "scrollTop", {
      configurable: true,
      get: () => top,
      set: (v: number) => { top = Math.max(0, Math.min(v, totalH - viewH)); },
    });
    const th = createThread(list, scroller, {
      t: (k: string) => k, tf: (k: string) => k, isUser: (m: any) => m.role === "user",
      onJump() {}, onEmpty() {}, setPreviewOptIn() {}, copyText: async () => true, download() {}, toggleWrap() {},
    });
    th.render([
      { boot: "b", id: 1, instance: "w", sender: "w", role: "agent", text: "older", ts: "2027-01-01T00:00:00Z" },
      { boot: "b", id: 2, instance: "w", sender: "w", role: "agent", text: "latest", ts: "2027-01-01T00:01:00Z" },
    ], { restore: null });
    expect(top, "starts pinned at bottom (1374)").toBe(totalH - 626);

    // View grows from 626 to 687 while keyboard is open, then explicit reveal() centers the older row at 400 before scroll fires (no pointer input).
    viewH = 687;
    const olderNode = list.querySelector('[data-key="b-1"]') as any;
    expect(olderNode, "older message node rendered").toBeTruthy();
    olderNode.scrollIntoView = () => { top = 400; };
    expect(th.reveal("b-1"), "reveal succeeds").toBe(true);
    th.onScroll();
    expect(top, "explicit reveal stays at 400 instead of snapping back to 1313").toBe(400);
  });

  it("box mode reserves header space once on .p-chat only while lifted: stopped native pane Start control and chat-card + chat_header widget layouts both stay clear closed and open", async () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui/chat/web-dev", storage: { agend_tour_done: "1" }, matchNarrow: true });
    mounted.push(pg);
    const { createLift, liftOf, setKbMove } = await import("/assets/keyboard-move.js" as string);
    setKbMove("box");

    const buildPanel = (opts: { card?: boolean; widget?: boolean; preThreadControl?: boolean; headH: number }) => {
      const panel = pg.document.createElement("div") as any; panel.setAttribute("class", "panel p-chat");
      const head = pg.document.createElement("header") as any; head.setAttribute("class", "panel-head");
      head.getBoundingClientRect = () => ({ top: 0, bottom: opts.headH, height: opts.headH, left: 0, right: 390, width: 390 });
      panel.appendChild(head);
      let card: any = null, widget: any = null, startBtn: any = null;
      if (opts.card) { card = pg.document.createElement("div"); card.setAttribute("class", "chat-card"); panel.appendChild(card); }
      if (opts.widget) { widget = pg.document.createElement("div"); widget.setAttribute("class", "aw-chat_header"); panel.appendChild(widget); }
      const split = pg.document.createElement("div") as any; split.setAttribute("class", "chat-split");
      const main = pg.document.createElement("div") as any; main.setAttribute("class", "chat-main");
      if (opts.preThreadControl) {
        startBtn = pg.document.createElement("button"); startBtn.setAttribute("class", "native-pane-recovery-start");
        main.appendChild(startBtn);
      }
      const scroller = pg.document.createElement("div") as any; scroller.setAttribute("class", "scroller");
      const dock = pg.document.createElement("div") as any; dock.setAttribute("class", "dock");
      dock.getBoundingClientRect = () => ({ top: 700, bottom: 844, height: 144, left: 0, right: 390, width: 390 });
      const box = pg.document.createElement("div") as any; box.setAttribute("class", "composer-box");
      box.getBoundingClientRect = () => ({ top: 780, bottom: 836, height: 56, left: 8, right: 382, width: 374 });
      const ta = pg.document.createElement("textarea") as any;
      box.appendChild(ta); dock.appendChild(box);
      main.appendChild(scroller); main.appendChild(dock); split.appendChild(main); panel.appendChild(split);
      pg.document.body.appendChild(panel);
      return { panel, head, card, widget, startBtn, dock, box, ta };
    };

    const headVar = (el: any) => el.style["--kb-head-h"] ?? "";
    // Layout 1 (P2): no card/widget, pre-thread control (stopped native pane Start button) before .scroller.
    const nativePane = buildPanel({ preThreadControl: true, headH: 48 });
    // Keyboard closed: normal flow — .panel-head is NOT held/absolute, so Start button sits below it.
    expect(nativePane.panel.hasAttribute("data-kb-head-held"), "closed native pane stays in normal flow").toBe(false);
    expect(headVar(nativePane.panel), "no closed padding reservation").toBe("");
    // Keyboard open: header space reserved ONCE on .p-chat before .chat-split (above Start button and .scroller).
    const lift1 = createLift();
    const target1 = liftOf(nativePane.ta);
    expect(target1?.panel).toBe(nativePane.panel);
    expect(target1?.head).toBe(nativePane.head);
    lift1.raise(target1, 480, 364, true);
    expect(nativePane.panel.hasAttribute("data-kb-head-held"), "open reserves header space once on .p-chat").toBe(true);
    expect(headVar(nativePane.panel), "exact measured closed header height held").toBe("48px");
    expect(nativePane.dock.hasAttribute("data-kb-held"), "dock height held simultaneously").toBe(true);
    // Keyboard closed again: restored cleanly to normal flow.
    lift1.drop(true);
    expect(nativePane.panel.hasAttribute("data-kb-head-held"), "released on close").toBe(false);
    expect(headVar(nativePane.panel), "css var cleared on close").toBe("");

    // Layout 2 (P3): both .chat-card and .aw-chat_header widget present.
    const cardAndWidget = buildPanel({ card: true, widget: true, headH: 52 });
    expect(cardAndWidget.panel.hasAttribute("data-kb-head-held"), "closed card+widget stays in normal flow").toBe(false);
    expect(cardAndWidget.card.style.marginTop || "", "no per-card margin hack").toBe("");
    expect(cardAndWidget.widget.style.marginTop || "", "no per-widget margin hack").toBe("");
    const lift2 = createLift();
    lift2.raise(liftOf(cardAndWidget.ta), 480, 364, true);
    expect(cardAndWidget.panel.hasAttribute("data-kb-head-held"), "open card+widget reserves space once on .p-chat").toBe(true);
    expect(headVar(cardAndWidget.panel), "exact measured header height held once").toBe("52px");
    expect(cardAndWidget.card.style.marginTop || "", "card gets no extra margin when open").toBe("");
    expect(cardAndWidget.widget.style.marginTop || "", "widget gets no extra margin when open").toBe("");
    lift2.drop(true);
    expect(cardAndWidget.panel.hasAttribute("data-kb-head-held"), "card+widget released on close").toBe(false);
    expect(headVar(cardAndWidget.panel), "card+widget css var cleared on close").toBe("");
    setKbMove("push");
  });
});
