/**
 * M-5645 (the user's iPhone recording, home-screen app, 2.5.0-beta.13): in a chat with the keyboard up, a tap on ‹ opened the
 * drawer at the keyboard's height, with its Settings row missing and black below, for half a second; then it jumped to the
 * whole screen. The tap left the focus in the box, so the shell went by the keyboard until iOS reported the taller view.
 * The real Shell on a fake visualViewport whose taller reading comes late, as iOS's does. The layout itself is measured in
 * WebKit by smoke-phone-drawer-keyboard-m5645 (CI's keyboard-suite job).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const mounted: AppPage[] = [];
afterEach(async () => { for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } });
const src = (name: string) => readFileSync(join(import.meta.dirname, "..", "src", "ui", "shared", name), "utf8");
const Stub = { Component: () => h("div", {}, h("textarea", { id: "box" }), h("button", { id: "go", type: "button" }, "Go")) };

async function phone({ narrow = true, width = 390, height = 844 } = {}) {
  const pg = page({ url: "http://127.0.0.1:19280/ui/chat/web-dev", storage: { agend_tour_done: "1" }, matchNarrow: narrow }); mounted.push(pg);
  (globalThis as any).matchMedia = (q: string) => ({ matches: (narrow && /max-width/.test(q)) || /pointer:\s*coarse/.test(q) && !/max-width/.test(q) || /display-mode:\s*standalone/.test(q), addEventListener() {}, removeEventListener() {} });
  const subs = new Map<string, Set<() => void>>(), on = (n: string) => { if (!subs.has(n)) subs.set(n, new Set()); return subs.get(n)!; };
  const vv = { width, height, offsetTop: 0, scale: 1, addEventListener: (n: string, f: () => void) => { on(n).add(f); }, removeEventListener: (n: string, f: () => void) => { on(n).delete(f); } };
  const view = async (px: number) => { vv.height = px; for (const f of [...on("resize")]) f(); await settle(); };
  pg.window.visualViewport = vv; pg.window.innerHeight = height; pg.window.scrollTo = () => {};
  (globalThis as any).fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });
  const { startRouter } = await import("/assets/app-nav.js"), { applyStatus } = await import("/assets/app-store.js");
  const shell = await import("/assets/app-shell.js");
  shell.shellStore.set({ keyboard: false, drawer: false, collapsed: false });
  startRouter(pg.window); applyStatus({ instances: [{ name: "web-dev", status: "running", backend: "claude-code" }] });
  await pg.mount(h(shell.Shell, { panels: new Map(["chat", "view", "fleet", "settings", "needs"].map(k => [k, Stub])), onNewInstance() {} })); await settle(3);
  const el = () => pg.root.querySelector(".shell") as any, box = pg.root.querySelector("#box") as any;
  // A browser says so when a field loses the focus; the mini DOM's blur() alone does not.
  const blur = box.blur.bind(box); box.blur = () => { blur(); fire(box, "focusout"); };
  // Typing for a while: the 800 ms in which the shell follows the view after the box got the focus are over.
  const type = async (px: number) => { box.focus(); fire(box, "focusin"); await view(px); await new Promise(r => setTimeout(r, 850)); };
  const seen = () => ({ open: el().classList.contains("sb-open"), kb: el().classList.contains("kb-open"), height: el().style.height || null, view: el().style["--view-h"] || null, left: el().getAttribute("data-kb-left") });
  return { pg, shell, box, view, type, seen, focused: () => (pg.root.ownerDocument ?? document).activeElement === box, wait: (ms: number) => new Promise(r => setTimeout(r, ms)) };
}
const WHOLE = { open: true, kb: false, height: "844px", view: "844px", left: "tall" };

describe("opening the drawer with the keyboard up", () => {
  it("the box is left first, and the drawer has the whole height at once, not when iOS reports it", async () => {
    for (const how of ["openDrawer", "toggleSidebar"] as const) {
      const p = await phone(); await p.type(480);
      expect(p.seen()).toEqual({ open: false, kb: true, height: "480px", view: "480px", left: null });
      p.shell[how]();                                                 // the view still says 480: the keyboard is sliding away
      expect({ ...p.seen(), open: true, kb: false }, `${how}: already before the drawer is drawn (WebKit showed one frame too short)`).toEqual(WHOLE);
      await settle();
      expect([p.focused(), p.seen()], how).toEqual([false, WHOLE]);
      await p.wait(200); expect(p.seen(), "still, while it slides").toEqual(WHOLE);
      await p.view(844); expect(p.seen(), "iOS's late reading changes nothing").toEqual(WHOLE);
      await p.wait(900); expect(p.seen(), "then the stylesheet's own height").toEqual({ open: true, kb: false, height: null, view: null, left: null });
      await p.pg.unmount(); p.pg.restore(); mounted.pop();
    }
  });
  // Every render comes after the current task, so the state right after the click's handler is what the drawer's first frame has.
  it("a tap whose own touch takes the focus first (held until its click, #4894): the drawer's first frame has the whole height too", async () => {
    const p = await phone(); await p.type(480); const T = { pointerType: "touch" }, go = p.pg.root.querySelector("#go") as any;
    fire(go, "pointerdown", T); fire(go, "pointerup", T); p.box.blur(); await settle();
    expect(p.shell.shellStore.get().keyboard, "held: nothing moves under the finger before the click").toBe(true);
    fire(go, "click"); p.shell.openDrawer();
    expect([p.shell.shellStore.get().keyboard, p.shell.shellStore.get().drawer, p.seen().view, p.seen().left]).toEqual([false, true, "844px", "tall"]);
    await settle(); expect(p.seen()).toEqual(WHOLE);
  });
  it("the same tap giving the focus to the button (WebKit does) or the page's main area: no way back to the keyboard's height", async () => {
   for (const to of ["#go", "#main"]) {
    const p = await phone(); await p.type(480); const T = { pointerType: "touch" }, go = p.pg.root.querySelector("#go") as any, next = p.pg.root.querySelector(to) as any;
    fire(go, "pointerdown", T); fire(go, "pointerup", T); p.box.blur(); next.focus(); fire(next, "focusin"); fire(go, "click"); p.shell.openDrawer();
    expect([p.shell.shellStore.get().keyboard, p.seen().view, p.seen().left], to).toEqual([false, "844px", "tall"]);
    await settle(); expect(p.seen(), to).toEqual(WHOLE); await p.wait(200); expect(p.seen(), to).toEqual(WHOLE);
    await p.pg.unmount(); p.pg.restore(); mounted.pop();
   }
  });
  it("later, a button that takes the focus is no keyboard going away: the view as it is", async () => {
    const p = await phone(); await p.type(480); p.box.blur(); await p.view(844); await p.wait(900);
    await p.view(760); const go = p.pg.root.querySelector("#go") as any; go.focus(); fire(go, "focusin"); await settle();   // a browser's toolbar is back
    expect([p.seen().view, p.seen().left]).toEqual(["760px", null]);
  });
  it("a quick swipe opens it: the touch just before holds nothing back", async () => {
    const p = await phone(); await p.type(480); fire(p.pg.root.querySelector("#go") as any, "pointerdown", { pointerType: "touch" });
    p.shell.openDrawer();
    expect([p.focused(), p.shell.shellStore.get().keyboard, p.seen().view, p.seen().left]).toEqual([false, false, "844px", "tall"]);
    await settle(); expect(p.seen()).toEqual(WHOLE);
  });
  it("a tap inside the open drawer is still held until its click (#4894)", async () => {
    const p = await phone(); p.shell.openDrawer(); await settle(); const filter = p.pg.root.querySelector(".v-filter-box input") as any, go = p.pg.root.querySelector("#go") as any;
    filter.focus(); fire(filter, "focusin"); await p.view(480);
    fire(go, "pointerdown", { pointerType: "touch" }); filter.blur(); fire(filter, "focusout"); p.shell.shellStore.set({ banner: null });
    expect(p.shell.shellStore.get().keyboard, "another change of the shell doesn't let it go early").toBe(true);
    fire(go, "click"); await p.wait(20); expect(p.shell.shellStore.get().keyboard).toBe(false);
  });
  it("on its side the phone is a short screen with or without the keyboard: the whole height, but the short layout stays", async () => {
    const p = await phone({ width: 844, height: 390 }); await p.type(180);
    p.shell.openDrawer(); await settle();
    expect(p.seen()).toEqual({ open: true, kb: false, height: "390px", view: "390px", left: "" });
  });
  it("the drawer's own filter: leaving it gives the height back at once too", async () => {
    const p = await phone(); p.shell.openDrawer(); await settle();
    const filter = p.pg.root.querySelector(".v-filter-box input") as any; filter.focus(); fire(filter, "focusin"); await p.view(480); await p.wait(850);
    expect(p.seen()).toEqual({ open: true, kb: true, height: "480px", view: "480px", left: null });
    p.shell.openDrawer(); await settle(); expect(p.seen().kb, "opening an open drawer takes no focus away").toBe(true);
    filter.blur(); fire(filter, "focusout"); expect([p.seen().view, p.seen().left], "at once").toEqual(["844px", "tall"]);
    await settle(); expect(p.seen()).toEqual(WHOLE);
  });
});

describe("what stays as it was", () => {
  it("no text field focused: nothing is left, nothing set", async () => {
    const p = await phone(), go = p.pg.root.querySelector("#go") as any; let blurred = 0; go.blur = () => { blurred++; }; go.focus();
    p.shell.openDrawer(); await settle();
    expect([blurred, p.seen()]).toEqual([0, { open: true, kb: false, height: null, view: null, left: null }]);
  });
  it("closing the drawer takes no focus away", async () => {
    const p = await phone(); p.shell.openDrawer(); await settle(); let blurred = 0; p.box.focus(); p.box.blur = () => { blurred++; };
    p.shell.toggleSidebar(); await settle(); expect([p.seen().open, blurred]).toEqual([false, 0]);
  });
  it("a wide screen's sidebar takes no focus away", async () => {
    const w = await phone({ narrow: false, width: 1366, height: 900 }); let blurred = 0; w.box.focus(); w.box.blur = () => { blurred++; };
    w.shell.toggleSidebar(); await settle(); expect([w.pg.root.querySelector(".sb-collapsed") !== null, blurred]).toEqual([true, 0]);
  });
});

describe("the stylesheet", () => {
  const css = src("app.css"), rule = (sel: string) => { const at = css.indexOf(`  ${sel} {`); return at < 0 ? "" : css.slice(css.indexOf("{", at) + 1, css.indexOf("}", at)).trim(); };
  it("while the keyboard goes, the drawer has the shell's height, not the page's bottom", () => expect(rule(".shell[data-kb-left] .sidebar")).toBe("bottom: auto; height: var(--view-h, 100dvh);"));
  it("each short-page rule that moves the drawer's rows is undone after it, on a tall screen", () => {
    const last = css.lastIndexOf(".sidebar.fleet-side:not(.drawer-narrow) .side-foot { padding-bottom: max("), T = '.shell[data-kb-left="tall"] ';
    for (const [sel, want] of [[".sidebar", "padding-bottom: env(safe-area-inset-bottom); overflow-y: visible;"], [".sidebar.fleet-side #instanceList", "flex: 1; min-height: 0; overflow-y: auto;"],
      [".sidebar.fleet-side .v-filter", "position: relative;"], [".sidebar.fleet-side .side-foot", "padding-bottom: var(--s-2);"], [".sidebar.fleet-side:not(.drawer-narrow) .side-foot", "padding-bottom: var(--s-3);"]] as const) {
      expect(rule(T + sel), sel).toBe(want); expect(css.indexOf(`  ${T}${sel} {`), sel).toBeGreaterThan(last);
    }
  });
  it("both shells keep leaving when something that is no text field takes the focus", () => {
    const line = /      const still = leaving && .*\n      leaving = .*\n      if \(still\) leaving = true;\n/, app = line.exec(src("app-shell.js"))?.[0];
    expect(app).toBeTruthy(); expect(line.exec(src("hub-shell.js"))?.[0]).toBe(app);
  });
  it("both shells open the follow window before the fit when a field is left", () => {
    for (const f of ["app-shell.js", "hub-shell.js"]) expect(src(f).match(/      if \(leaving\) follow\(\);\n      check\(\); follow\(\);\n/g), f).toHaveLength(1);
  });
  it("the Hub's own copy of the keyboard fit takes a held tap at the opening as well", () => {
    const line = /    let drawerOpen = .*\n    const offDrawer = .*\n/, app = line.exec(src("app-shell.js"))?.[0];
    expect(app).toBeTruthy(); expect(line.exec(src("hub-shell.js"))?.[0]).toBe(app); expect(src("hub-shell.js").match(/      offDrawer\(\);\n/g)).toHaveLength(1);
  });
  it("the Hub's own copy of the keyboard fit sets the same mark", () => {
    const line = /const kbLeft = .*\n/, app = line.exec(src("app-shell.js"))?.[0];
    expect(app).toBeTruthy(); expect(line.exec(src("hub-shell.js"))?.[0]).toBe(app);
    for (const f of ["app-shell.js", "hub-shell.js"]) { expect(src(f).match(/kbLeft\(el, left\);/g), f).toHaveLength(1); expect(src(f).match(/kbLeft\(el, false\);/g), f).toHaveLength(1); }
  });
});
