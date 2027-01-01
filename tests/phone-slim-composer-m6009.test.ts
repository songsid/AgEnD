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
    // 1. Box mode overlay header keeps thread stationary when header slims (chat-main sits inside chat-split).
    expect(block).toContain('html[data-kb-move="box"] .p-chat:has(> .chat-split > .chat-main) > .panel-head { position: absolute; top: 0; left: 0; right: 0; z-index: 25; }');
    expect(block).not.toContain(":has(> .chat-main");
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
    // 4. Flat ~40pt cardless composer directly on keyboard bar (0px gap) with 44px tap targets preserved.
    expect(block).toContain("border-radius: 0;");
    expect(block).toContain("--composer-line: 31px;");
    expect(block).toContain("min-height: 39px;");
    expect(block).toContain("padding-block: calc((var(--composer-line) - var(--lh-md)) / 2);");
    expect(block).toContain("width: var(--tap);");
    expect(block).toContain("height: var(--tap);");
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
    expect(block).toContain(".shell.kb-open:not(.sb-open) .hub-chat:has(.composer-box:focus-within) .hub-chat-head");
    expect(block).toContain("min-height: 28px;");
    expect(block).toContain(".hub-dock :is(.work-bar, .hub-files-off)");
    expect(block).toContain("border-radius: 0;");
    expect(block).toContain("--composer-line: 31px;");
    expect(block).toContain("min-height: 39px;");
    expect(block).toContain("width: var(--tap);");
    expect(block).toContain("height: var(--tap);");
    expect(block).toContain("background-clip: content-box;");
    expect(block.slice(block.indexOf("{") + 1)).not.toContain("max-height:");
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

  it("chat-thread stays pinned when keyboard-open chrome collapse grows .scroller (clamping scrollTop) then Reply partially shrinks it before onScroll", async () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui/chat/web-dev", storage: { agend_tour_done: "1" }, matchNarrow: true });
    mounted.push(pg);
    await import("/assets/chat-render.js" as string);
    const { createThread } = await import("/assets/chat-thread.js" as string);
    const scroller = pg.document.createElement("div") as any;
    const list = pg.document.createElement("div") as any;
    scroller.appendChild(list); pg.document.body.appendChild(scroller);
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

    // 1. Keyboard opens & hides work-line + quick replies: scroller grows to 739 -> browser clamps scrollTop to 2000-739=1261.
    // 2. Reply bar renders in the same turn before onScroll: scroller shrinks to 687 (still > lastView 626), scrollTop stays 1261.
    viewH = 687;
    top = totalH - 739;
    th.onScroll();
    expect(top, "re-pinned to bottom of 687px scroller instead of unpinning").toBe(totalH - 687);
  });
});
