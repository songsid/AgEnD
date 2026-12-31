/**
 * M-3111 (the user, iPhone Safari, 2.4.0-alpha.4): with the keyboard open a black band sat between the composer and the
 * keyboard, and the box jumped as the keyboard rose ("破圖感"). iOS Safari keeps the page at its tallest (100dvh) and pans
 * the page short of the view (under interactive-widget=resizes-content): the page's background showed under the box, and
 * on the way down the page stayed short, then snapped. With the keyboard up — and for a moment after a field gains or
 * loses focus, every frame — the shell is now the visible view itself: its height and where it was panned, set on the
 * shell (inline) only then; the rest of the time it has its stylesheet height and no transform.
 * The real Shell (tests/helpers/app-harness.ts), a fake visualViewport with offsetTop/scale and its scroll event.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const mounted: AppPage[] = [];
afterEach(async () => { for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } });

function fakeViewport(width: number, height: number) {
  const subs = new Map<string, Set<() => void>>();
  const on = (n: string) => { if (!subs.has(n)) subs.set(n, new Set()); return subs.get(n)!; };
  return {
    width, height, offsetTop: 0, scale: 1,
    addEventListener(n: string, fn: () => void) { on(n).add(fn); }, removeEventListener(n: string, fn: () => void) { on(n).delete(fn); },
    listeners(n: string) { return on(n).size; },
    emit(n: string) { for (const fn of [...on(n)]) fn(); },
  };
}
const IPHONE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";
const Stub = (name: string) => ({ Component: () => h("div", { class: `stub-${name}` }, h("textarea", { id: "box" }), h("input", { id: "box2" }), h("input", { id: "box3", "data-saves-on-blur": "" }), h("button", { id: "tab", type: "button" }, "Teams"),
  h("button", { id: "send", type: "button", onMouseDown: (e: any) => e.preventDefault() }, "Send")) });
const PANELS = new Map([["chat", Stub("chat")], ["view", Stub("view")], ["fleet", Stub("fleet")], ["settings", Stub("settings")], ["needs", Stub("needs")]]);

async function phone(o: { pointer?: "coarse" | "fine"; standalone?: boolean; ua?: string; hub?: boolean } = {}) {
  const pg = page({ url: o.hub ? "http://127.0.0.1:19280/ui/hub" : "http://127.0.0.1:19280/ui/chat/web-dev", storage: { agend_tour_done: "1" }, matchNarrow: true });
  mounted.push(pg);
  const coarse = (o.pointer ?? "coarse") === "coarse";
  (globalThis as any).matchMedia = (q: string) => ({ matches: /max-width/.test(q) || (coarse && /pointer:\s*coarse/.test(q)) || (!!o.standalone && /display-mode:\s*standalone/.test(q)), addEventListener() {}, removeEventListener() {} });
  (globalThis as any).navigator.userAgent = o.ua ?? (o.standalone ? IPHONE_UA : "Mozilla/5.0 (Linux; Android 14)");
  const vv = fakeViewport(390, 844);
  pg.window.visualViewport = vv; pg.window.innerHeight = 844;
  // M-3327: the shell undoes a pan with scrollTo(0, 0); the browser then reports the view unpanned (a scroll event).
  const scrolls: number[][] = [];
  pg.window.scrollTo = (x: number, y: number) => { scrolls.push([x, y]); if (vv.offsetTop) { vv.offsetTop = 0; vv.emit("scroll"); } };
  (globalThis as any).fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });
  const { startRouter } = await import("/assets/app-nav.js");
  const { applyStatus } = await import("/assets/app-store.js");
  startRouter(pg.window);
  if (o.hub) {
    const { HubShell, shellStore } = await import("/assets/hub-shell.js");
    shellStore.set({ keyboard: false });
    await pg.mount(h(HubShell, { panels: new Map([["hub", Stub("hub")]]) }));
  } else {
    const { Shell, shellStore } = await import("/assets/app-shell.js");
    shellStore.set({ keyboard: false });
    applyStatus({ instances: [{ name: "web-dev", status: "running", backend: "claude-code" }] });
    await pg.mount(h(Shell, { panels: PANELS, onNewInstance() {} }));
  }
  await settle(3);
  const vars = () => { const el = pg.root.querySelector(".shell") as any; return [el.style.height || null, el.style.transform || null]; };   // the mini DOM's style: setProperty writes the key
  const kb = () => (pg.root.querySelector(".shell") as any).classList.contains("kb-open");
  const focus = async () => { const el = pg.root.querySelector("#box") as any; el.focus(); fire(el, "focusin"); await settle(); };
  const blur = async () => { const el = pg.root.querySelector("#box") as any; el.blur(); fire(el, "focusout"); await settle(); };
  const frames = (n = 3) => new Promise((r) => setTimeout(r, 20 * n));
  const closing = () => (pg.root.querySelector(".shell") as any).hasAttribute("data-kb-closing");
  return { pg, vv, vars, kb, focus, blur, frames, scrolls, closing };
}

const T = { pointerType: "touch" };
describe("M-3111: with the keyboard up the shell is the visible view", () => {
  // M-3327 (the user's iPhone recording, beta.11): following the pan with translateY(offsetTop) dropped the header to
  // mid-screen over a black band and pushed the box under the keyboard. The shell is the view's height at the top; a pan is
  // undone (scrollTo 0), never followed with a transform.
  it("up: the view's height at the top; a pan is undone (scrollTo 0), never followed; nothing set before the keyboard", async () => {
    const { vv, vars, kb, focus, scrolls } = await phone();
    expect(vars()).toEqual([null, null]);
    await focus();
    vv.height = 480; vv.offsetTop = 300; vv.emit("resize"); await settle();
    expect([kb(), ...vars(), vv.offsetTop]).toEqual([true, "480px", null, 0]);
    expect(scrolls).toEqual([[0, 0]]);
    vv.offsetTop = 312; vv.emit("scroll"); await settle();                 // Safari pans again: undone again
    expect([...vars(), vv.offsetTop, scrolls.length]).toEqual(["480px", null, 0, 2]);
  });

  // beta.4 (the user, iPhone): every keypress made the page re-align. While the field keeps focus the shell stays the view
  // even if the keyboard state dips for a moment: the height and pan are never handed back to the stylesheet mid-typing.
  it("typing: a keyboard state that dips for a moment leaves the shell as the view (no re-align on a keystroke)", async () => {
    const { vv, vars, focus, scrolls } = await phone();
    const { shellStore } = await import("/assets/app-shell.js");
    await focus();
    vv.height = 480; vv.offsetTop = 120; vv.emit("resize"); await settle();
    await new Promise((r) => setTimeout(r, 900));                         // past the focus follow window
    const seen: Array<Array<string | null>> = [];
    const before = scrolls.length;
    for (const top of [132, 120, 140, 120]) {
      shellStore.set({ keyboard: false });                                 // the state dips (one reading said "down")
      vv.offsetTop = top; vv.emit("scroll"); await settle();
      seen.push(vars());
    }
    // M-3206: a pan that comes and goes with a keystroke no longer moves the shell (it stays as the view, at its place);
    // M-3327: nor is it undone per key.
    expect(seen).toEqual([["480px", null], ["480px", null], ["480px", null], ["480px", null]]);
    expect(scrolls.length).toBe(before);
  });

  // M-3206 (the user, iPhone, beta.5): typing still flickered. Per key, iOS reported the view a little differently — the
  // suggestion bar (44 px) on and off, a few px of pan — and the shell followed every reading, so the box moved on every key
  // and back. Settled, a reading must hold before the shell takes it; a lasting one is taken then; a new width at once.
  it("typing, settled: per-key readings (the suggestion bar on and off, a pan) move nothing; one that holds is taken", async () => {
    const { vv, vars, kb, focus, scrolls } = await phone();
    await focus();
    vv.height = 480; vv.offsetTop = 0; vv.emit("resize"); await settle();
    await new Promise((r) => setTimeout(r, 900));                         // past the focus follow window
    const seen: Array<Array<string | boolean | null>> = [];
    for (const [hh, top] of [[436, 0], [480, 0], [480, 12], [480, 0], [436, 0], [480, 0]]) {
      vv.height = hh; vv.offsetTop = top; vv.emit("resize"); vv.emit("scroll"); await settle();
      await new Promise((r) => setTimeout(r, 60));                         // the next key comes ~60 ms later
      seen.push([kb(), ...vars()]);
    }
    expect(seen.every((s) => JSON.stringify(s) === JSON.stringify([true, "480px", null])), JSON.stringify(seen)).toBe(true);
    vv.height = 436; vv.offsetTop = 0; vv.emit("resize"); await settle();  // the bar stays: taken once it has held
    expect(vars(), "not yet").toEqual(["480px", null]);
    await new Promise((r) => setTimeout(r, 400));
    expect([kb(), ...vars()]).toEqual([true, "436px", null]);
    const before = scrolls.length;
    vv.offsetTop = 30; vv.emit("scroll"); await new Promise((r) => setTimeout(r, 400));   // a pan that stays: undone (M-3327)
    expect([...vars(), scrolls.length - before, vv.offsetTop]).toEqual(["436px", null, 1, 0]);
    vv.width = 844; vv.height = 300; vv.offsetTop = 0; vv.emit("resize"); await settle();   // turned: at once
    expect(vars()).toEqual(["300px", null]);
  });
  it("typing, settled with no keyboard (the field kept its focus): the keyboard coming up is followed at once", async () => {
    const { vv, vars, kb, focus } = await phone();
    await focus();
    await new Promise((r) => setTimeout(r, 900));                         // focused, no keyboard yet, past the follow window
    expect(vars()).toEqual(["844px", null]);
    vv.height = 480; vv.offsetTop = 0; vv.emit("resize"); await settle();
    expect([kb(), ...vars()]).toEqual([true, "480px", null]);
  });

  // M-3244 (the user, iPhone, beta.7, Zhuyin): while an IME composes the keyboard's state waits for compositionend — the
  // shell's height must not. A view that got shorter mid-composition (the keyboard coming up as the first key is typed, or the
  // candidate bar) is followed; the view growing back waits for compositionend.
  it("composing: the keyboard coming up mid-composition — the shell is the view at once, not the whole screen", async () => {
    const { pg, vv, vars, kb, focus } = await phone();
    await focus();
    const box = pg.root.querySelector("#box") as any;
    fire(box, "compositionstart", { data: "" });
    vv.height = 436; vv.emit("resize"); await settle();
    expect(vars(), "the box would sit under the keyboard at 844px").toEqual(["436px", null]);
    expect(kb(), "the keyboard's state still waits for compositionend").toBe(false);
    fire(box, "compositionend", { data: "你" }); await settle();
    expect([kb(), ...vars()]).toEqual([true, "436px", null]);
  });
  it("composing, settled: the candidate bar shortens the view — followed after the hold; it going away grows nothing until compositionend (and typing stopped)", async () => {
    const { pg, vv, vars, kb, focus } = await phone();
    await focus();
    vv.height = 480; vv.emit("resize"); await settle();
    await new Promise((r) => setTimeout(r, 900));                         // past the focus follow window
    const box = pg.root.querySelector("#box") as any;
    fire(box, "compositionstart", { data: "" });
    vv.height = 436; vv.emit("resize"); await new Promise((r) => setTimeout(r, 400));   // past the 300 ms hold
    expect([kb(), ...vars()]).toEqual([true, "436px", null]);
    vv.height = 480; vv.emit("resize"); await new Promise((r) => setTimeout(r, 400));
    expect(vars(), "growing waits for the IME").toEqual(["436px", null]);
    fire(box, "compositionend", { data: "你" }); await new Promise((r) => setTimeout(r, 400));
    // M-3265: grown back by a bar's height only once typing has stopped (2 s), not per character (web-typing-steady-m3265).
    expect([kb(), ...vars()], "the next character's bar may come: nothing yet").toEqual([true, "436px", null]);
    await new Promise((r) => setTimeout(r, 1700));
    expect([kb(), ...vars()]).toEqual([true, "480px", null]);
  });

  // #4011 review: one reading as tall as no keyboard, while the field keeps focus, is on hold — the shell keeps the height it
  // had until the hold says the keyboard really went (else the box drops under a keyboard that is still there).
  it("typing: a one-off full-height reading keeps the shell's height until the hold ends", async () => {
    const { vv, vars, kb, focus } = await phone();
    await focus();
    vv.height = 480; vv.offsetTop = 0; vv.emit("resize"); await settle();
    await new Promise((r) => setTimeout(r, 900));                         // past the focus follow window
    vv.height = 844; vv.emit("resize"); await settle();
    expect([kb(), ...vars()], "held").toEqual([true, "480px", null]);
    vv.height = 480; vv.emit("resize"); await settle();                    // the keyboard was there all along
    expect([kb(), ...vars()]).toEqual([true, "480px", null]);
  });

  // M-3327 (the user's recording): iOS reports the taller view only once the keyboard has gone (~350 ms). Following the view
  // held the box mid-air over a black band, then dropped it in one frame. Leaving the field, the shell takes its full height
  // (the tallest view) at once, easing down (data-kb-closing) as the keyboard slides away over it.
  it("down: leaving the field, the shell takes its full height at once (easing: data-kb-closing), then its stylesheet's", async () => {
    const { vv, vars, kb, focus, blur, frames, closing } = await phone();
    await focus();
    vv.height = 480; vv.offsetTop = 0; vv.emit("resize"); await settle();
    await new Promise((r) => setTimeout(r, 900));                         // settled
    expect(closing()).toBe(false);
    await blur();                                                          // the keyboard falls; the view still says 480
    expect([kb(), ...vars(), closing()]).toEqual([false, "844px", null, true]);
    vv.height = 660; await frames();                                       // the view grows late: nothing moves
    expect([...vars(), closing()]).toEqual(["844px", null, true]);
    vv.height = 844; vv.emit("resize"); await frames();
    expect([...vars(), closing()], "the ease runs its own time, whenever the reading comes").toEqual(["844px", null, true]);
    // Settled: the stylesheet's height again once the follow window (800 ms) has run out and its last frame has run.
    // M-4366: wait for that state, not a fixed 900 ms — under CI load the last frame came after the timer (got '844px').
    await vi.waitFor(() => expect([...vars(), closing()]).toEqual([null, null, false]), { timeout: 5000, interval: 20 });
  });
  it("M-3327: a tap on a box that already had the focus (no focus event): a keyboard-sized pan is undone at once, not held", async () => {
    const { vv, vars, focus, scrolls } = await phone();
    await focus();
    await new Promise((r) => setTimeout(r, 900));                         // focused, no keyboard, past the follow window
    vv.offsetTop = 380; vv.emit("scroll"); await settle();                 // iOS pans to show the box as its keyboard rises
    expect([scrolls.length, vv.offsetTop, ...vars()]).toEqual([1, 0, "844px", null]);
  });
  // #4894 (Settings → Hub on a phone: right after typing in a search, the first tap on a kind tab did nothing): the tap's
  // mousedown moved the focus, the shell refitted there for the keyboard going down, the tab moved under the finger before
  // the mouseup, and the click landed on the form. A focus change a tap makes is taken after its click.
  it("#4894: a tap on a tab right after typing: nothing about the shell changes between the tap's focus and its click; then the keyboard's going is taken", async () => {
    const { pg, vv, vars, kb, focus, frames, closing } = await phone();
    await focus();
    vv.height = 480; vv.emit("resize"); await settle();
    await new Promise((r) => setTimeout(r, 900));                         // typing, settled
    const box = pg.root.querySelector("#box") as any, tab = pg.root.querySelector("#tab") as any;
    fire(tab, "pointerdown", T); fire(tab, "pointerup", T);                      // touchstart/touchend, then the compat mousedown:
    box.blur(); fire(box, "focusout", { relatedTarget: tab }); tab.focus(); fire(tab, "focusin");
    await frames();
    expect([kb(), ...vars(), closing()], "the shell is as it was until the click").toEqual([true, "480px", null, false]);
    fire(tab, "click"); await frames();
    expect(kb(), "after the click: the keyboard's going, as a focus change with no tap gives it").toBe(false);
  });
  it("#4894: a tap with no click (it slid off) takes the focus change after TAP_MS; a focus with no tap at once (the control)", async () => {
    const { pg, vv, vars, kb, focus, frames } = await phone();
    await focus();
    vv.height = 480; vv.emit("resize"); await settle();
    await new Promise((r) => setTimeout(r, 900));
    const box = pg.root.querySelector("#box") as any, tab = pg.root.querySelector("#tab") as any;
    fire(tab, "pointerdown", T); fire(tab, "pointerup", T);
    box.blur(); fire(box, "focusout", { relatedTarget: tab }); tab.focus(); fire(tab, "focusin");
    await frames();
    expect(kb()).toBe(true);
    await new Promise((r) => setTimeout(r, 400));
    expect(kb()).toBe(false);
    // No tap: a script's or a key's focus change is taken at once.
    await new Promise((r) => setTimeout(r, 900));
    await focus(); vv.height = 480; vv.emit("resize"); await settle();
    await new Promise((r) => setTimeout(r, 900));
    box.blur(); fire(box, "focusout", { relatedTarget: tab }); tab.focus(); fire(tab, "focusin"); await settle();
    expect(kb()).toBe(false);
  });
  // Prism #4895: a resize, a pan or a follow frame while the tap is held would lay the shell out for the focus the tap
  // moved (they read activeElement): held too, through the click's own release, then taken.
  it("#4894: a resize and a pan during the held tap move nothing until the click; then the view is taken", async () => {
    const { pg, vv, vars, kb, focus, frames } = await phone();
    await focus();
    vv.height = 480; vv.emit("resize"); await settle();
    await new Promise((r) => setTimeout(r, 900));
    const box = pg.root.querySelector("#box") as any, tab = pg.root.querySelector("#tab") as any;
    fire(tab, "pointerdown", T); fire(tab, "pointerup", T);
    box.blur(); fire(box, "focusout", { relatedTarget: tab }); tab.focus(); fire(tab, "focusin");
    vv.height = 844; vv.emit("resize"); vv.offsetTop = 20; vv.emit("scroll"); await frames();
    expect([kb(), ...vars()], "held: the shell as it was").toEqual([true, "480px", null]);
    fire(tab, "click");
    expect([kb(), ...vars()], "the click's own release: still as it was").toEqual([true, "480px", null]);
    await frames();
    expect(kb()).toBe(false);
  });
  it("#4894: a cancelled touch, a mouse on a touch screen, or a key after the tap: the focus change is taken at once (Prism #4895)", async () => {
    const { pg, vv, kb, focus } = await phone();
    const box = pg.root.querySelector("#box") as any, tab = pg.root.querySelector("#tab") as any;
    const typed = async () => { await focus(); vv.height = 480; vv.emit("resize"); await settle(); await new Promise((r) => setTimeout(r, 900)); expect(kb()).toBe(true); };
    const leave = async () => { box.blur(); fire(box, "focusout", { relatedTarget: tab }); tab.focus(); fire(tab, "focusin"); await settle(); };
    await typed(); fire(tab, "pointerdown", T); fire(tab, "pointercancel", T); await leave();
    expect(kb(), "cancelled touch").toBe(false);
    await typed(); fire(tab, "pointerdown", { pointerType: "mouse" }); fire(tab, "pointerup", { pointerType: "mouse" }); await leave();
    expect(kb(), "a mouse").toBe(false);
    await typed(); fire(tab, "pointerdown", T); fire(tab, "pointerup", T); fire(box, "keydown", { key: "Tab" }); await leave();
    expect(kb(), "a key").toBe(false);
  });
  it("#4894 (Lumen): Send after typing keeps the focus in the box, so the keyboard stays up; a focus change after its click isn't held", async () => {
    const { pg, vv, vars, kb, focus, frames } = await phone();
    await focus();
    vv.height = 480; vv.emit("resize"); await settle();
    await new Promise((r) => setTimeout(r, 900));
    const box = pg.root.querySelector("#box") as any, send = pg.root.querySelector("#send") as any, tab = pg.root.querySelector("#tab") as any;
    fire(send, "pointerdown", T); fire(send, "pointerup", T); fire(send, "mousedown"); fire(send, "click"); await frames();
    expect([kb(), ...vars()], "Send's mousedown keeps the focus: no focus event, the keyboard stays").toEqual([true, "480px", null]);
    // The tap is over at its click: a focus change right after it (a script, within the 350 ms) is taken at once.
    box.blur(); fire(box, "focusout", { relatedTarget: tab }); tab.focus(); fire(tab, "focusin"); await settle();
    expect(kb()).toBe(false);
  });
  it("#4894: a tap into a text field is never held: its keyboard coming up is fitted before any click", async () => {
    const { pg, vv, vars, kb, frames } = await phone();
    const box = pg.root.querySelector("#box") as any;
    fire(box, "pointerdown", T); fire(box, "pointerup", T); box.focus(); fire(box, "focusin");
    vv.height = 480; await frames();                                       // the keyboard rising, no resize event: followed
    expect([kb(), ...vars()]).toEqual([true, "480px", null]);
    // From that field to another by a tap: the keyboard stays, at once (no click yet).
    const other = pg.root.querySelector("#box2") as any;
    fire(other, "pointerdown", T); fire(other, "pointerup", T);
    box.blur(); fire(box, "focusout", { relatedTarget: other }); other.focus(); fire(other, "focusin"); await frames();
    expect([kb(), ...vars()]).toEqual([true, "480px", null]);
  });
  it("M-3327: focus going from the box to another text field is not the keyboard going away", async () => {
    const { pg, vv, vars, kb, focus, frames, closing } = await phone();
    await focus();
    vv.height = 480; vv.emit("resize"); await settle();
    const box = pg.root.querySelector("#box") as any, other = pg.root.querySelector("#box2") as any;
    box.blur(); fire(box, "focusout", { relatedTarget: other }); other.focus(); fire(other, "focusin"); await frames();
    expect([kb(), ...vars(), closing()]).toEqual([true, "480px", null, false]);
  });

  it("follows the keyboard as it rises: a view that changes with no resize event is picked up on the next frames", async () => {
    const { vv, vars, focus, frames } = await phone();
    await focus();
    vv.height = 700; await frames();                                       // mid-animation, before it counts as a keyboard: followed
    expect(vars()).toEqual(["700px", null]);
    vv.height = 520; vv.offsetTop = 260; await frames();                    // the keyboard's height reached: up, fitted, no event
    expect([...vars(), vv.offsetTop]).toEqual(["520px", null, 0]);          // M-3327: the pan undone, not followed
    vv.height = 480; vv.offsetTop = 300; await frames();
    expect([...vars(), vv.offsetTop]).toEqual(["480px", null, 0]);
  });

  it("pinch-zoomed, the view is not the screen: nothing is fitted; a desk's fine pointer never fits", async () => {
    const zoomed = await phone();
    await zoomed.focus();
    zoomed.vv.scale = 2; zoomed.vv.height = 422; zoomed.vv.emit("resize"); await settle();
    expect(zoomed.vars()).toEqual([null, null]);
    for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); }
    const desk = await phone({ pointer: "fine" });
    await desk.focus();
    desk.vv.height = 480; desk.vv.emit("resize"); await settle();
    expect([desk.kb(), ...desk.vars()]).toEqual([false, null, null]);
  });

  it("unmounted: the listeners go, and a queued frame does nothing", async () => {
    const { pg, vv, vars, focus } = await phone();
    await focus();
    vv.height = 480; vv.emit("resize"); await settle();
    expect(vars()[0]).toBe("480px");
    await pg.unmount();
    expect([vv.listeners("resize"), vv.listeners("scroll")]).toEqual([0, 0]);
    vv.height = 300; vv.emit("resize"); await new Promise((r) => setTimeout(r, 60));   // a frame still queued finds nothing to fit
    mounted.splice(mounted.indexOf(pg), 1); pg.restore();
  });

  it("the stylesheet keeps the page's own height (100vh, then 100dvh) and no transform on the shell", () => {
    const css = readFileSync(join(process.cwd(), "src/ui/shared/app.css"), "utf8");
    expect(css).toContain(".shell { display: flex; height: 100vh; height: 100dvh; overflow: hidden; position: relative; }");
    // S-1549: a frame that is only hidden is still scrolled by scrollIntoView, and the top bar with it (smoke-top-bar-stays-s1549 shows it in a browser).
    expect(css).toContain(".main { flex: 1; min-width: 0; display: flex; flex-direction: column; overflow: hidden; overflow: clip; position: relative; }");
    expect(css).not.toMatch(/\.shell[^{]*\{[^}]*transform/);
  });
});

// M-3327 (the user: "sometimes it stalls, sometimes it doesn't"): what iOS does first varies — the pan or the shorter view on
// the way up; the focusout or the late taller view on the way down. The result must not depend on that order: no transform
// ever, the pan undone, the full height at the focusout (eased only while the view still says keyboard), never held.
describe("M-3327: the keyboard's events in either order", () => {
  async function watched() {
    const t = await phone();
    const shell = t.pg.root.querySelector(".shell") as any, st = shell.style, set = st.setProperty.bind(st);
    const transforms: string[] = [];
    st.setProperty = (k: string, v: string) => { if (k === "transform") transforms.push(v); set(k, v); };
    const blurTo = async () => { const el = t.pg.root.querySelector("#box") as any; el.blur(); fire(el, "focusout", { relatedTarget: null }); };
    return { ...t, transforms, blurTo };
  }
  it.each([["the pan first, then the shorter view", true], ["the shorter view first, then the pan", false]])("open — %s: the view's height at the top, the pan undone, no transform", async (_n, panFirst) => {
    const t = await watched();
    await t.focus();
    const pan = () => { t.vv.offsetTop = 380; t.vv.emit("scroll"); }, shorter = () => { t.vv.height = 480; t.vv.emit("resize"); };
    if (panFirst) { pan(); await t.frames(1); shorter(); } else { shorter(); await t.frames(1); pan(); }
    await t.frames();
    expect([t.kb(), ...t.vars(), t.vv.offsetTop, t.scrolls.length, t.transforms]).toEqual([true, "480px", null, 0, 1, []]);
  });
  it.each([["focusout first, the taller view 350 ms later (iOS)", 350], ["focusout first, the taller view 100 ms later", 100]])("close — %s: the full height at the focusout, eased to the end", async (_n, late) => {
    const t = await watched();
    await t.focus();
    t.vv.height = 480; t.vv.emit("resize"); await new Promise((r) => setTimeout(r, 900));
    await t.blurTo(); await t.frames(1);
    expect([t.kb(), ...t.vars(), t.closing()], "at the focusout").toEqual([false, "844px", null, true]);
    await new Promise((r) => setTimeout(r, late));
    t.vv.height = 844; t.vv.emit("resize"); await t.frames(1);
    expect(t.vars()[0]).toBe("844px");
    if (late < 300) expect(t.closing(), "the ease is not cut short by an early reading").toBe(true);
    await new Promise((r) => setTimeout(r, 400));
    expect(t.closing()).toBe(false);
    expect(t.transforms).toEqual([]);
  });
  it("close — the taller view first, focusout 50 ms later: the full height at the focusout (not held 300 ms), not eased", async () => {
    const t = await watched();
    await t.focus();
    t.vv.height = 480; t.vv.emit("resize"); await new Promise((r) => setTimeout(r, 900));
    t.vv.height = 844; t.vv.emit("resize"); await t.frames(1);
    expect(t.vars()[0], "still focused: a full-height reading is held (beta.4: a key can say that)").toBe("480px");
    await new Promise((r) => setTimeout(r, 30));
    await t.blurTo(); await t.frames(1);
    expect([t.kb(), ...t.vars(), t.closing(), t.transforms]).toEqual([false, "844px", null, false, []]);
  });
});

describe("M-4054: a home-screen app turned to landscape and back — the keyboard iOS no longer reports", () => {
  // The user's recording (iPhone, home-screen app, 注音): after a turn, the keyboard came up but the view stayed the whole
  // screen (WebKit 218983 / 259902) — no resize, no pan — and the composer sat under the keyboard until it went away.
  const turn = async (vv: any, pg: any, w: number, h: number) => { vv.width = w; vv.height = h; pg.window.innerHeight = h; vv.emit("resize"); await settle(); };
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const writes = () => { const ls = (globalThis as any).localStorage, n = { count: 0 }, set = ls.setItem.bind(ls); ls.setItem = (k: string, v: string) => { if (k === "agend_kb_px") n.count++; set(k, v); }; return n; };
  const seenKeyboard = async (o: { standalone?: boolean; ua?: string } = {}) => {
    const t = await phone({ standalone: o.standalone ?? true, ua: o.ua });
    // Before the turn: a keyboard iOS reported (the view 844 → 490) and held (a settled reading is learned), then put away.
    await t.focus(); t.vv.height = 490; t.vv.emit("resize"); await wait(400); await settle();
    const before = [t.kb(), t.vars()[0]];
    await t.blur(); t.vv.height = 844; t.vv.emit("resize"); await wait(400); await settle();
    // Landscape and back to portrait.
    await turn(t.vv, t.pg, 844, 390); await wait(50);
    await turn(t.vv, t.pg, 390, 844); await wait(50);
    return { ...t, before };
  };
  it("home-screen app: after the turn, a focus with no keyboard reading takes the keyboard last seen — the box above it", async () => {
    const { focus, vars, kb, before } = await seenKeyboard();
    await focus();
    const early = [kb(), vars()[0]];                       // within STALE_MS: a real reading may still come
    await wait(800); await settle();
    expect([before, early, kb(), vars()[0]]).toEqual([[true, "490px"], [false, "844px"], true, "490px"]);
  });
  it("home-screen app: a real reading that comes later is followed (the stand-in ends), and leaving the field gives the screen back", async () => {
    const { vv, focus, blur, vars, kb } = await seenKeyboard();
    await focus(); await wait(800); await settle();
    const stood = vars()[0];
    vv.height = 470; vv.emit("resize"); await wait(400); vv.emit("resize"); await settle();   // a settled change holds DOWN_HOLD_MS
    const real = [kb(), vars()[0]];
    await blur(); vv.height = 844; vv.emit("resize");
    await vi.waitFor(() => expect(vars()[0]).toBeNull(), { timeout: 5000, interval: 20 });
    expect([stood, real, kb(), vars()[0]]).toEqual(["490px", [true, "470px"], false, null]);
  });
  it("home-screen app, nothing seen yet on this phone: an estimate of the keyboard, never the whole screen", async () => {
    const t = await phone({ standalone: true });
    await turn(t.vv, t.pg, 844, 390); await turn(t.vv, t.pg, 390, 844);
    await t.focus(); await wait(800); await settle();
    expect([t.kb(), t.vars()[0]]).toEqual([true, `${844 - Math.round(844 * 0.43)}px`]);
  });
  it("Safari (not a home-screen app), and a home-screen app never turned: a focus with no reading changes nothing (the control)", async () => {
    const safari = await seenKeyboard({ standalone: false });
    await safari.focus(); await wait(800); await settle();
    const s1 = [safari.kb(), safari.vars()[0]];
    for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); }
    const t = await phone({ standalone: true });
    await t.focus(); await wait(800); await settle();
    expect([s1, [t.kb(), t.vars()[0]]]).toEqual([[false, "844px"], [false, "844px"]]);
  });
  // Prism #4689 P1: turned with the keyboard up and the field focused past STALE_MS, the new width's view is real (205 px):
  // never the stand-in (its tallest is not measured yet — a zero-height shell).
  it("a turn with the keyboard up and the field kept: the new width's real view, never a zero-height shell", async () => {
    const t = await phone({ standalone: true });
    await t.focus(); t.vv.height = 490; t.vv.emit("resize"); await wait(800); await settle();
    await turn(t.vv, t.pg, 844, 205); await wait(800); await settle();
    expect([t.kb(), t.vars()[0]]).toEqual([true, "205px"]);
  });
  // Prism #4689 P2: a window made wider in the same orientation, or a zoom, is not a turn; and a turn arms one focus only.
  it("a resize in the same orientation is not a turn: a hardware-keyboard focus (no reading) changes nothing, twice", async () => {
    const t = await phone({ standalone: true });
    await turn(t.vv, t.pg, 430, 844);
    const out: unknown[] = [];
    for (let k = 0; k < 2; k++) { await t.focus(); await wait(800); await settle(); out.push([t.kb(), t.vars()[0]]); await t.blur(); await wait(1000); await settle(); }
    expect(out).toEqual([[false, "844px"], [false, "844px"]]);
  });
  it("after a turn the stand-in lasts one focus: a second hardware-keyboard focus changes nothing", async () => {
    const t = await phone({ standalone: true });
    await turn(t.vv, t.pg, 844, 390); await turn(t.vv, t.pg, 390, 844);
    await t.focus(); await wait(800); await settle();
    const first = [t.kb(), t.vars()[0]];
    await t.blur(); await wait(1000); await settle();
    await t.focus(); await wait(800); await settle();
    expect([first, [t.kb(), t.vars()[0]]]).toEqual([[true, `${844 - Math.round(844 * 0.43)}px`], [false, "844px"]]);
  });
  it("not iOS (an installed app on another touch platform): a turn arms nothing", async () => {
    const t = await phone({ standalone: true, ua: "Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile" });
    await turn(t.vv, t.pg, 844, 390); await turn(t.vv, t.pg, 390, 844);
    await t.focus(); await wait(800); await settle();
    expect([t.kb(), t.vars()[0]]).toEqual([false, "844px"]);
  });
  // Prism #4689 (second review): a closing keyboard's reading 10 ms before the field is left (the view half grown) is never
  // learned — the settled 364 px is kept, and the next unreported keyboard gets it.
  it("a closing keyboard's reading just before leaving the field is not learned: the settled one is kept and used after the next turn", async () => {
    const t = await phone({ standalone: true });
    await t.focus(); t.vv.height = 480; t.vv.emit("resize"); await wait(1000); await settle();
    t.vv.height = 680; t.vv.emit("resize"); await wait(10);
    await t.blur(); t.vv.height = 844; t.vv.emit("resize"); await wait(1000); await settle();
    const kept = JSON.parse((globalThis as any).localStorage.getItem("agend_kb_px"));
    await turn(t.vv, t.pg, 844, 390); await turn(t.vv, t.pg, 390, 844);
    await t.focus(); await wait(800); await settle();
    expect([kept, t.kb(), t.vars()[0]]).toEqual([{ portrait: 364 }, true, "480px"]);
  });
  // Prism #4689 (third review): the closing keyboard's reading, then the full view while the field keeps the focus, then the
  // field left a second later — the half-grown reading is retired when the view grows back, never left to age.
  it("a closing reading followed by the full view, the field still focused: retired, the settled keyboard kept", async () => {
    const t = await phone({ standalone: true });
    await t.focus(); t.vv.height = 480; t.vv.emit("resize"); await wait(1000); await settle();
    t.vv.height = 680; t.vv.emit("resize"); await wait(10);
    t.vv.height = 844; t.vv.emit("resize"); await wait(1000);
    await t.blur(); await wait(1000); await settle();
    const kept = JSON.parse((globalThis as any).localStorage.getItem("agend_kb_px"));
    await turn(t.vv, t.pg, 844, 390); await turn(t.vv, t.pg, 390, 844);
    await t.focus(); await wait(800); await settle();
    expect([kept, t.kb(), t.vars()[0]]).toEqual([{ portrait: 364 }, true, "480px"]);
  });
  // Prism #4689 (second review): from one text field to another with the stand-in up, the shell never goes back to the
  // whole screen — not between the focusout and the focusin, not in the follow window, not after.
  it("the stand-in up, the focus moved to another text field: the same height in every frame of the move", async () => {
    const t = await phone({ standalone: true });
    await turn(t.vv, t.pg, 844, 390); await turn(t.vv, t.pg, 390, 844);
    await t.focus(); await wait(800); await settle();
    const stood = t.vars()[0];
    const box = t.pg.root.querySelector("#box") as any, other = t.pg.root.querySelector("#box2") as any;
    const seen: unknown[] = [];
    box.blur(); fire(box, "focusout", { relatedTarget: other }); seen.push(t.vars()[0]);
    other.focus(); fire(other, "focusin"); seen.push(t.vars()[0]);
    for (let k = 0; k < 8; k++) { await wait(100); seen.push(t.vars()[0]); }
    expect([stood, t.kb(), [...new Set(seen)]]).toEqual([`${844 - Math.round(844 * 0.43)}px`, true, [`${844 - Math.round(844 * 0.43)}px`]]);
  });
  // Prism #4689 P3: the keyboard is kept in memory and written once per field, the latest settled one (a shorter keyboard
  // replaces a taller one); never in a Safari tab.
  it("learned keyboards: one write per field, equal readings write nothing more, a shorter keyboard replaces a taller one; Safari writes nothing", async () => {
    const t = await phone({ standalone: true });
    const n = writes();
    await t.focus(); t.vv.height = 480; t.vv.emit("resize"); await wait(400); t.vv.emit("resize"); t.vv.emit("resize"); await settle();
    const duringField = n.count;
    await t.blur(); t.vv.height = 844; t.vv.emit("resize"); await wait(1000); await settle();
    const first = [n.count, JSON.parse((globalThis as any).localStorage.getItem("agend_kb_px"))];
    await t.focus(); t.vv.height = 480; t.vv.emit("resize"); await wait(400); await settle();
    await t.blur(); t.vv.height = 844; t.vv.emit("resize"); await wait(1000); await settle();
    const same = n.count;
    await t.focus(); t.vv.height = 540; t.vv.emit("resize"); await wait(400); await settle();
    await t.blur(); t.vv.height = 844; t.vv.emit("resize"); await wait(1000); await settle();
    const shorter = JSON.parse((globalThis as any).localStorage.getItem("agend_kb_px"));
    for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); }
    const s = await phone({ standalone: false });
    const m = writes();
    await s.focus(); s.vv.height = 480; s.vv.emit("resize"); await wait(400); await settle();
    await s.blur(); s.vv.height = 844; s.vv.emit("resize"); await wait(1000); await settle();
    expect([duringField, first, same, shorter, m.count]).toEqual([0, [1, { portrait: 364 }], 1, { portrait: 304 }, 0]);
  });
});

describe("M-4055: the composer's box keeps to the view the shell is", () => {
  it("with the keyboard up the shell carries the view's height as --view-h; gone with the keyboard", async () => {
    const { vv, focus, blur, pg } = await phone();
    const shell = () => pg.root.querySelector(".shell") as any;
    await focus(); vv.height = 480; vv.emit("resize"); await settle();
    expect(shell().style["--view-h"]).toBe("480px");
    await blur(); vv.height = 844; vv.emit("resize");
    // The shell holds 844px until the last frame after the 800 ms follow window.
    await vi.waitFor(() => expect(shell().style["--view-h"] ?? null).toBeNull(), { timeout: 5000, interval: 20 });
  });

  // M-4937: deterministic regression for the TOCTOU race in follow()'s rAF step().
  // When fit() reads now() < followUntil and step()'s trailing now() check crosses followUntil,
  // step() must still schedule one final frame so unfit(el) runs and clears height / --view-h.
  it.each(["app-shell", "hub-shell"] as const)("M-4937 (%s): a frame straddling followUntil still schedules the cleanup frame and clears height / --view-h", async (which) => {
    let clock = 1_000;
    const nowSpy = vi.spyOn(performance, "now").mockImplementation(() => clock);
    const rafQueue = new Map<number, () => void>();
    let rafId = 0;
    try {
      const pg = page({ url: which === "hub-shell" ? "http://127.0.0.1:19280/ui/hub" : "http://127.0.0.1:19280/ui/chat/web-dev", storage: { agend_tour_done: "1" }, matchNarrow: true });
      mounted.push(pg);
      (globalThis as any).matchMedia = (q: string) => ({ matches: /max-width/.test(q) || /pointer:\s*coarse/.test(q), addEventListener() {}, removeEventListener() {} });
      (globalThis as any).navigator.userAgent = IPHONE_UA;
      (globalThis as any).requestAnimationFrame = (fn: () => void) => { const id = ++rafId; rafQueue.set(id, fn); return id; };
      (globalThis as any).cancelAnimationFrame = (id: number) => { rafQueue.delete(id); };
      const vv = fakeViewport(390, 844);
      pg.window.visualViewport = vv; pg.window.innerHeight = 844;
      pg.window.scrollTo = () => {};
      (globalThis as any).fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });
      const { startRouter } = await import("/assets/app-nav.js");
      startRouter(pg.window);
      if (which === "hub-shell") {
        const { HubShell, shellStore } = await import("/assets/hub-shell.js");
        shellStore.set({ keyboard: false });
        await pg.mount(h(HubShell, { panels: new Map([["hub", Stub("hub")]]) }));
      } else {
        const { applyStatus } = await import("/assets/app-store.js");
        const { Shell, shellStore } = await import("/assets/app-shell.js");
        shellStore.set({ keyboard: false });
        applyStatus({ instances: [{ name: "web-dev", status: "running", backend: "claude-code" }] });
        await pg.mount(h(Shell, { panels: PANELS, onNewInstance() {} }));
      }
      await settle(3);

      const shell = pg.root.querySelector(".shell") as any;
      const box = pg.root.querySelector("#box") as any;
      box.focus(); fire(box, "focusin"); await settle();
      vv.height = 480; vv.emit("resize"); await settle();
      expect(shell.style["--view-h"]).toBe("480px");

      // Leave the field at t = 2000 -> followUntil = 2800.
      clock = 2_000;
      box.blur(); fire(box, "focusout"); await settle();
      vv.height = 844; vv.emit("resize"); await settle();
      expect(shell.style["--view-h"]).toBe("844px");
      expect(rafQueue.size).toBe(1);

      // Simulate the exact race: step() begins at 2799.5 (< 2800) so fit() keeps 844px,
      // then the clock crosses 2800.5 (>= 2800) before step() finishes.
      // Advance inside performance.now() rather than shell.style.setProperty so memoized
      // unchanged-frame writes (M-5923 PR 2) still exercise the exact same straddling frame.
      let crossed = false, readsAtEdge = 0;
      nowSpy.mockImplementation(() => {
        if (clock === 2_799.5 && ++readsAtEdge >= 2) { clock = 2_800.5; crossed = true; return 2_799.5; }
        return clock;
      });
      clock = 2_799.5;
      const runOneFrame = () => {
        const next = rafQueue.entries().next();
        if (next.done) return false;
        const [id, fn] = next.value;
        rafQueue.delete(id);
        fn();
        return true;
      };
      expect(runOneFrame()).toBe(true);
      expect(crossed).toBe(true);
      // Bounded drain: at most a handful of follow-up frames should clear inline height and --view-h, then stop.
      let drained = 0;
      while (drained < 5 && runOneFrame()) drained++;
      expect(shell.style["--view-h"] ?? null).toBeNull();
      expect(shell.style.height || null).toBeNull();
      expect(shell.hasAttribute("data-kb-closing")).toBe(false);
      expect(rafQueue.size).toBe(0);
    } finally {
      nowSpy.mockRestore();
    }
  });
});

// M-5152 (the user, iPhone home-screen app, beta.4: in the app switcher, a keyboard's height of blank under the composer
// with no keyboard open; not reproducible): coming back iOS shows no keyboard — even with a field still focused — and the
// view may report nothing new. Every keyboard state from before is dropped and the view measured afresh on the way back
// (visibilitychange, pageshow, the window's focus); a window resize is measured like the view's own. A gap set with no
// text field focused, or found on the way back, is noted with numbers only (agend_kb_diag), never the text.
describe("M-5152: a keyboard's gap never outlives the keyboard (back from the app switcher or another app)", () => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const turn = async (vv: any, pg: any, w: number, h: number) => { vv.width = w; vv.height = h; pg.window.innerHeight = h; vv.emit("resize"); await settle(); };
  const setVisible = async (pg: any, on: boolean) => {
    Object.defineProperty(pg.document, "visibilityState", { configurable: true, get: () => (on ? "visible" : "hidden") });
    fire(pg.document as any, "visibilitychange"); await settle();
  };
  const fireWin = async (pg: any, type: string) => { pg.window.dispatchEvent(new (pg.window.Event ?? Event)(type)); await settle(); };
  const diag = () => JSON.parse((globalThis as any).localStorage.getItem("agend_kb_diag") || "[]");

  it("home-screen app, turned, field focused (the stand-in's gap), then away and back: the whole screen", async () => {
    const t = await phone({ standalone: true });
    await t.focus(); t.vv.height = 490; t.vv.emit("resize"); await wait(400); await settle();   // a keyboard seen and learned
    await t.blur(); t.vv.height = 844; t.vv.emit("resize"); await wait(400); await settle();
    await turn(t.vv, t.pg, 844, 390); await turn(t.vv, t.pg, 390, 844);
    await t.focus(); await wait(800); await settle();
    const stood = t.vars()[0];                               // M-4054's stand-in: the keyboard iOS did not report
    await setVisible(t.pg, false);                           // the app switcher / another app: iOS takes the keyboard away
    await setVisible(t.pg, true);                            // back: no keyboard, the view unchanged; the box was let go (S-1616)
    await wait(400); await settle();
    expect([stood, t.kb(), t.vars()[0]]).toEqual(["490px", false, null]);
  });

  it("the field lost while away with no focusout, the view unchanged: pageshow gives the screen back, noted without text", async () => {
    const t = await phone({ standalone: true });
    const box = t.pg.root.querySelector("#box") as any; box.value = "a private draft";
    // Past the focus's follow window (800 ms), so only the way back can refit (Prism #5749: not the follow frames).
    await t.focus(); t.vv.height = 490; t.vv.emit("resize"); await wait(1100); await settle();
    const up = [t.kb(), t.vars()[0]];
    box.blur(); t.vv.height = 844;                           // gone while hidden: no focusout, no resize reached the page
    await fireWin(t.pg, "pageshow");
    await vi.waitFor(() => expect(t.vars()[0]).toBeNull(), { timeout: 3000, interval: 20 });
    const notes = diag();
    expect([up, t.kb()]).toEqual([[true, "490px"], false]);
    expect(notes.at(-1)).toMatchObject({ why: "back-with-gap:pageshow", field: false, viewH: 844 });
    expect(JSON.stringify(notes)).not.toContain("private");
  });

  // S-1616 (the user, iPhone, the AgEnD and Hub home-screen apps: 注音's candidates vanished in the Hub after a switch): the
  // Hub's shell has the same way back.
  it("the Hub: the field lost while away with no focusout, the view unchanged: pageshow gives the screen back", async () => {
    const t = await phone({ standalone: true, hub: true });
    const box = t.pg.root.querySelector("#box") as any;
    await t.focus(); t.vv.height = 490; t.vv.emit("resize"); await wait(1100); await settle();
    const up = [t.kb(), t.vars()[0]];
    box.blur(); t.vv.height = 844;
    await fireWin(t.pg, "pageshow");
    await vi.waitFor(() => expect(t.vars()[0]).toBeNull(), { timeout: 3000, interval: 20 });
    expect([up, t.kb()]).toEqual([[true, "490px"], false]);
  });
  // What iOS keeps for a home-screen app left with a text field focused is lost for as long as it runs (its candidates): the
  // field is let go. Not in Safari's own tabs, nor on Android, which bring the keyboard back.
  const leftFocused = async (hub: boolean, height: number) => {
    const t = await phone({ standalone: true, hub });
    const box = t.pg.root.querySelector("#box") as any; box.value = "a draft";
    await t.focus(); t.vv.height = height; t.vv.emit("resize"); await wait(400); await settle();
    const had = t.pg.document.activeElement === box;
    await setVisible(t.pg, false);
    expect([had, t.pg.document.activeElement === box, box.value]).toEqual([true, false, "a draft"]);
    t.vv.height = 844; await setVisible(t.pg, true); await wait(1100); await settle();
    expect([t.kb(), t.vars()[0]]).toEqual([false, null]);
    await t.focus();                                         // a tap takes it again
    expect(t.pg.document.activeElement === box).toBe(true);
  };
  it("the Hub, a home-screen app: left with the box focused, its keyboard up: the box is let go and its text stays", () => leftFocused(true, 490));
  it("the Hub, a home-screen app: left with the box focused, no keyboard raised: the box is let go and its text stays", () => leftFocused(true, 844));
  it("the Fleet, a home-screen app: left with the box focused, its keyboard up: the box is let go and its text stays", () => leftFocused(false, 490));
  it("the Fleet, a home-screen app: left with the box focused, no keyboard raised: the box is let go and its text stays", () => leftFocused(false, 844));
  it.each([["the Hub", true], ["the Fleet", false]] as const)("%s, a home-screen app: any text field is let go, but one that saves when it loses the focus keeps it", async (_name, hub) => {
    const t = await phone({ standalone: true, hub });
    const kept: boolean[] = [];
    for (const id of ["#box2", "#box3"]) {
      const el = t.pg.root.querySelector(id) as any; el.focus(); fire(el, "focusin"); await settle();
      await setVisible(t.pg, false); await setVisible(t.pg, true);
      kept.push(t.pg.document.activeElement === el);
    }
    expect(kept).toEqual([false, true]);
  });
  // A text field with a blur or change handler either saves there (then it says so, and is not let go) or does something
  // harmless, and is on this list. A new one: mark it data-saves-on-blur, or add it here.
  it("every text field that acts when it loses the focus is marked or known to be harmless", () => {
    const HARMLESS: Record<string, number> = {
      "settings-dialogs.js": 1,                              // a new channel's id: looks up what it would do
      "settings-hub-company-join.js": 1,                     // a Hub's address: asks whether it answers
      "shared/chat-composer.js": 1,                          // the message box: its draft, on this device
      "workspace-panel.js": 3,                               // notes the focus only
    };
    const files = readdirSync(join("src", "ui"), { recursive: true }).map((f) => String(f).replaceAll("\\", "/")).filter((f) => f.endsWith(".js") && !f.includes("vendor/"));
    const unmarked: Record<string, number> = {}; let marked = 0;
    for (const f of files) {
      const s = readFileSync(join("src", "ui", f), "utf8");
      for (const m of s.matchAll(/<(input|textarea)\b/g)) {
        let i = m.index + m[0].length, depth = 0;            // to the tag's own ">", past what stands in ${…}
        for (; i < s.length; i++) {
          if (depth === 0 && s[i] === ">") break;
          if (s[i] === "{") depth++; else if (s[i] === "}") depth--;
        }
        const tag = s.slice(m.index, i);
        if (/type="?(checkbox|radio|file|range|color)/.test(tag) || !/\bon(Change|Blur|FocusOut)=/i.test(tag)) continue;
        if (/\bdata-saves-on-blur\b/.test(tag)) marked++; else unmarked[f] = (unmarked[f] ?? 0) + 1;
      }
    }
    expect([unmarked, marked]).toEqual([HARMLESS, 6]);
  });
  // The user's steps: a chat opened (its box has the focus, no keyboard), AgEnD's box tapped, and back to the Hub with
  // AgEnD's keyboard still up: the view is read a keyboard short at first, and iOS tells nothing when it has grown.
  const backUnderKeyboard = async (hub: boolean) => {
    const t = await phone({ standalone: true, hub });
    const box = t.pg.root.querySelector("#box") as any;
    await t.focus(); await wait(900); await settle();
    await setVisible(t.pg, false); t.vv.height = 490; await setVisible(t.pg, true);
    expect([t.pg.document.activeElement === box, t.kb(), t.vars()[0]]).toEqual([false, false, null]);
    t.vv.height = 844; await wait(1000); await settle();
    expect([t.kb(), t.vars()[0]]).toEqual([false, null]);
    await t.focus(); t.vv.height = 500; t.vv.emit("resize"); await settle();
    expect([t.kb(), t.vars()[0]]).toEqual([true, "500px"]);
  };
  it("the Hub, a home-screen app: back while the other app's keyboard is still up: no keyboard of its own, and the next tap starts afresh", () => backUnderKeyboard(true));
  it("the Fleet, a home-screen app: back while the other app's keyboard is still up: no keyboard of its own, and the next tap starts afresh", () => backUnderKeyboard(false));
  it.each([["the Hub", true], ["the Fleet", false]] as const)("%s in a tab, the box still focused: a first reading short by the other app's keyboard is measured again", async (_name, hub) => {
    const t = await phone({ hub });
    await t.focus(); await wait(900); await settle();
    await setVisible(t.pg, false); t.vv.height = 490; await setVisible(t.pg, true);
    t.vv.height = 844;                                       // grown, with no event
    await wait(1300); await settle();
    expect([t.kb(), t.vars()[0]]).toEqual([false, "844px"]);
  });
  it("the Hub, a home-screen app: focused again before it came back: let go on the way back", async () => {
    const t = await phone({ standalone: true, hub: true });
    const box = t.pg.root.querySelector("#box") as any;
    await setVisible(t.pg, false); box.focus(); await setVisible(t.pg, true);
    expect(t.pg.document.activeElement === box).toBe(false);
  });
  it("the Hub, a home-screen app: a first load's late pageshow leaves the box to who types in it; a restored page's lets it go", async () => {
    const t = await phone({ standalone: true, hub: true });
    const box = t.pg.root.querySelector("#box") as any;
    await t.focus(); await fireWin(t.pg, "pageshow");
    expect(t.pg.document.activeElement === box).toBe(true);
    const back = new (t.pg.window.Event ?? Event)("pageshow"); Object.defineProperty(back, "persisted", { value: true });
    t.pg.window.dispatchEvent(back); await settle();
    expect(t.pg.document.activeElement === box).toBe(false);
  });
  it.each([["Safari's own tab", IPHONE_UA], ["Android", undefined]] as const)("the Hub in %s: left and back, the box keeps the focus", async (_name, ua) => {
    const t = await phone({ hub: true, ua });
    const box = t.pg.root.querySelector("#box") as any;
    await t.focus(); await setVisible(t.pg, false); await setVisible(t.pg, true);
    expect(t.pg.document.activeElement === box).toBe(true);
  });
  it("the Hub: a composition open when the app was left, never ended: back with the box focused, the whole screen", async () => {
    const t = await phone({ hub: true });
    const box = t.pg.root.querySelector("#box") as any;
    await t.focus(); t.vv.height = 490; t.vv.emit("resize"); await wait(400); await settle();
    fire(box, "compositionstart"); await wait(1000); await settle();
    const up = [t.kb(), t.vars()[0]];
    await setVisible(t.pg, false); t.vv.height = 844; await setVisible(t.pg, true);
    await wait(1100); await settle();
    expect([up, t.kb(), t.vars()[0]]).toEqual([[true, "490px"], false, "844px"]);
  });
  it("the Hub: back in the app and composing again: a pan mid-composition is undone only once the IME is done", async () => {
    const t = await phone({ hub: true });
    const box = t.pg.root.querySelector("#box") as any;
    await t.focus(); t.vv.height = 490; t.vv.emit("resize"); await wait(900); await settle();
    fire(box, "compositionstart"); await setVisible(t.pg, false); t.vv.height = 844; await setVisible(t.pg, true); await wait(400); await settle();
    t.vv.height = 490; t.vv.emit("resize"); await settle();                 // a tap brings the keyboard; the box had the focus all along
    const before = t.scrolls.length;
    // iOS goes on with the composition: its keys come, with no new compositionstart.
    fire(box, "input", { isComposing: true, inputType: "insertCompositionText", data: "ㄐ" });
    t.vv.offsetTop = 40; t.vv.emit("scroll"); await wait(400); await settle();
    fire(box, "input", { isComposing: true, inputType: "insertCompositionText", data: "ㄐㄧ" }); await wait(400); await settle();
    expect(t.scrolls.length - before, "no scroll while the IME composes").toBe(0);
    fire(box, "input", { isComposing: false, inputType: "insertFromComposition", data: "機" }); await wait(400); await settle();
    expect([t.scrolls.length - before, t.vv.offsetTop, t.vars()[0]]).toEqual([1, 0, "490px"]);
  });
  it("the Hub: a pan right after the focus, composing (compositionstart to its end): no scroll until the end", async () => {
    const t = await phone({ standalone: true, hub: true });
    const box = t.pg.root.querySelector("#box") as any;
    await t.focus(); t.vv.height = 490; t.vv.emit("resize"); await settle();
    fire(box, "compositionstart");
    const before = t.scrolls.length;
    t.vv.offsetTop = 60; t.vv.emit("scroll"); await wait(1000); await settle();
    expect([t.scrolls.length - before, t.kb()]).toEqual([0, true]);
    fire(box, "compositionend"); await wait(400); await settle();
    expect([t.scrolls.length - before, t.vv.offsetTop]).toEqual([1, 0]);
  });
  it("the Hub: the listeners of the way back go with the shell", async () => {
    const t = await phone({ standalone: true, hub: true });
    await t.pg.unmount(); mounted.splice(mounted.indexOf(t.pg), 1);
    t.vv.height = 490;
    await expect((async () => { await setVisible(t.pg, true); await fireWin(t.pg, "pageshow"); await fireWin(t.pg, "focus"); })()).resolves.toBeUndefined();
    const { shellStore } = await import("/assets/hub-shell.js");
    expect(shellStore.get().keyboard).toBe(false);
    t.pg.restore();
  });

  // Prism #5749: an IME composition open when the app was left (注音: compositionstart, never its end) — on the way back,
  // with the box still focused and the view grown back silently, the composition holds nothing: the whole screen.
  it("a composition open when the app was left, never ended: back with the box focused, the whole screen", async () => {
    const t = await phone();                                 // a tab: a home-screen app's box is let go (S-1616)
    const box = t.pg.root.querySelector("#box") as any;
    await t.focus(); t.vv.height = 490; t.vv.emit("resize"); await wait(400); await settle();
    fire(box, "compositionstart"); await wait(1000); await settle();
    const up = [t.kb(), t.vars()[0]];
    await setVisible(t.pg, false); t.vv.height = 844; await setVisible(t.pg, true);
    await wait(1100); await settle();
    expect([up, t.kb(), t.vars()[0]]).toEqual([[true, "490px"], false, "844px"]);
  });

  it("composing while visible is unchanged: the view growing back by a bar mid-composition keeps the shell (M-3244)", async () => {
    const t = await phone({ standalone: true });
    const box = t.pg.root.querySelector("#box") as any;
    await t.focus(); t.vv.height = 490; t.vv.emit("resize"); await wait(400); await settle();
    fire(box, "compositionstart"); t.vv.height = 446; t.vv.emit("resize"); await wait(400); await settle();   // the candidate bar
    t.vv.height = 490; t.vv.emit("resize"); await wait(400); await settle();                                 // still composing
    expect([t.kb(), t.vars()[0]]).toEqual([true, "446px"]);
  });

  // M-5877 (the user, iPhone, 注音: the candidates vanished and the chat then ended mid-screen, blank where the keyboard was):
  // iOS can drop a composition with no compositionend, the field still focused. A keyboard's worth of room back is the
  // keyboard gone, whatever the IME last said; a bar's height still waits (the test above).
  it("a composition iOS dropped without a compositionend: the keyboard gone for good, the shell takes the whole screen", async () => {
    const t = await phone({ standalone: true });
    const box = t.pg.root.querySelector("#box") as any;
    await t.focus(); t.vv.height = 490; t.vv.emit("resize"); await wait(900); await settle();
    fire(box, "compositionstart"); t.vv.height = 446; t.vv.emit("resize"); await wait(400); await settle();
    expect([t.kb(), t.vars()[0]]).toEqual([true, "446px"]);
    t.vv.height = 844; t.vv.emit("resize"); await settle();
    expect(t.vars()[0], "one reading alone moves nothing").toBe("446px");
    await wait(1200); await settle();
    expect([t.kb(), t.vars()[0]]).toEqual([false, "844px"]);
  });
  it("the Hub: a composition iOS dropped without a compositionend, the keyboard gone for good: the whole screen", async () => {
    const t = await phone({ standalone: true, hub: true });
    const box = t.pg.root.querySelector("#box") as any;
    await t.focus(); t.vv.height = 490; t.vv.emit("resize"); await wait(900); await settle();
    fire(box, "compositionstart"); t.vv.height = 446; t.vv.emit("resize"); await wait(400); await settle();
    expect([t.kb(), t.vars()[0]]).toEqual([true, "446px"]);
    t.vv.height = 844; t.vv.emit("resize"); await settle();
    expect(t.vars()[0], "one reading alone moves nothing").toBe("446px");
    await wait(1200); await settle();
    expect([t.kb(), t.vars()[0]]).toEqual([false, "844px"]);
  });
  // Prism #6142: after a turn, the stand-in for a keyboard iOS doesn't report (M-4054) must end with the first real reading,
  // a composition open or not; else it stood where the keyboard had been. Each in both shells.
  describe.each([["the Fleet page", false], ["the Hub", true]] as const)("%s, turned", (_name, hub) => {
    const turned = async () => { const t = await phone({ standalone: true, hub }); await turn(t.vv, t.pg, 844, 390); await wait(50); await turn(t.vv, t.pg, 390, 844); await wait(50); return { ...t, box: t.pg.root.querySelector("#box") as any }; };
    const stand = `${844 - Math.round(844 * 0.43)}px`;
    it("before the focus; the composition starts before the keyboard's first reading and never ends: the keyboard gone, the whole screen", async () => {
      const t = await turned();
      await t.focus(); fire(t.box, "compositionstart"); await wait(100);
      t.vv.height = 446; t.vv.emit("resize"); await wait(900); await settle();
      expect(t.vars()[0]).toBe("446px");
      t.vv.height = 844; t.vv.emit("resize"); await wait(2000); await settle();
      expect([t.kb(), t.vars()[0]]).toEqual([false, "844px"]);
    });
    it("before the focus, and no reading ever comes: the stand-in stays, a composition open or started under it", async () => {
      const t = await turned();
      await t.focus(); fire(t.box, "compositionstart"); await wait(1600); await settle();
      expect(t.vars()[0], "started before the stand-in").toBe(stand);
      fire(t.box, "compositionend"); await wait(400); await settle();
      expect([t.kb(), t.vars()[0]]).toEqual([true, stand]);
      fire(t.box, "compositionstart"); await wait(1200); await settle();
      expect([t.kb(), t.vars()[0]], "started under it").toEqual([true, stand]);
    });
    it("mid-composition, which never ends: the keyboard gone, the whole screen, and no keyboard left on", async () => {
      const t = await phone({ standalone: true, hub }), box = t.pg.root.querySelector("#box") as any;
      await t.focus(); t.vv.height = 490; t.vv.emit("resize"); await wait(900); await settle();
      fire(box, "compositionstart");
      t.vv.width = 844; t.vv.height = 205; t.pg.window.innerHeight = 390; t.vv.emit("resize"); await wait(500); await settle();
      expect([t.kb(), t.vars()[0]]).toEqual([true, "205px"]);
      t.vv.height = 390; t.vv.emit("resize"); await wait(1500); await settle();
      expect([t.kb(), t.vars()[0]]).toEqual([false, "390px"]);
    });
  });
  it("a full-height reading that comes and goes while composing still moves nothing", async () => {
    const t = await phone({ standalone: true });
    const box = t.pg.root.querySelector("#box") as any;
    await t.focus(); t.vv.height = 490; t.vv.emit("resize"); await wait(900); await settle();
    fire(box, "compositionstart");
    for (let i = 0; i < 4; i++) { t.vv.height = 844; t.vv.emit("resize"); await wait(120); t.vv.height = 490; t.vv.emit("resize"); await wait(120); }
    await wait(400); await settle();
    expect([t.kb(), t.vars()[0]]).toEqual([true, "490px"]);
  });

  it("the window's focus with a field focused and its keyboard really up: measured, never reset (the box stays above it)", async () => {
    const t = await phone({ standalone: true });
    await t.focus(); t.vv.height = 490; t.vv.emit("resize"); await wait(400); await settle();
    await fireWin(t.pg, "focus"); await wait(400); await settle();
    expect([t.kb(), t.vars()[0]]).toEqual([true, "490px"]);
  });

  it("a window resize is measured like the view's own", async () => {
    const t = await phone({ standalone: true });
    await t.focus(); t.vv.height = 490; await fireWin(t.pg, "resize"); await wait(50); await settle();
    expect([t.kb(), t.vars()[0]]).toEqual([true, "490px"]);
  });
});
