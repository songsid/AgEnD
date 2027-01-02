/**
 * M-5688 (the user, iPhone: the page moves after the keyboard, not with it): this browser's choice of what moves when a phone's
 * keyboard opens. "push" is as ever; "box" lifts only the input box, at the focus, and never resizes the page; "native" leaves
 * it to the phone. The real Shell on a fake visualViewport that reports the keyboard late, as iOS does. What it looks like on
 * a real iPhone no test here can say.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const mounted: AppPage[] = [];
afterEach(async () => { for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } });
const Stub = { Component: () => h("div", { class: "chat-main" }, h("div", { class: "scroller", id: "scroller" }, h("div", { class: "thread", id: "thread" }, h("div", { class: "msg agent", id: "msg1", tabIndex: -1 }, h("span", { id: "msgText" }, "Hello"), h("button", { id: "msgAct", type: "button" }, "Copy")))), h("div", { class: "jump-dock", id: "latest" }), h("div", { class: "dock", id: "dock" }, h("div", { class: "dock-col" }, h("div", { class: "composer-box", id: "cbox", "data-composer-focus": "" }, h("div", { class: "composer", id: "cpad", "data-composer-focus": "" }, h("textarea", { id: "box" })), h("button", { id: "send", type: "button" }, "Send")))), h("textarea", { id: "other" })) };

async function phone(mode: string | null) {
  const pg = page({ url: "http://127.0.0.1:19280/ui/chat/web-dev", storage: { agend_tour_done: "1", ...(mode ? { agend_kb_move: mode } : {}) }, matchNarrow: true }); mounted.push(pg);
  (globalThis as any).matchMedia = (q: string) => ({ matches: /max-width/.test(q) || /pointer:\s*coarse/.test(q), addEventListener() {}, removeEventListener() {} });
  const subs = new Map<string, Set<() => void>>(), on = (n: string) => { if (!subs.has(n)) subs.set(n, new Set()); return subs.get(n)!; };
  const vv = { width: 390, height: 844, offsetTop: 0, scale: 1, addEventListener: (n: string, f: () => void) => { on(n).add(f); }, removeEventListener: (n: string, f: () => void) => { on(n).delete(f); } };
  const scrolls: number[] = [];
  const view = async (px: number, top = 0) => { vv.height = px; vv.offsetTop = top; for (const f of [...on("resize"), ...on("scroll")]) f(); await settle(); };
  pg.window.visualViewport = vv; pg.window.innerHeight = 844; pg.window.scrollTo = (_x: number, y: number) => { scrolls.push(y); };
  (globalThis as any).fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });
  const { startRouter } = await import("/assets/app-nav.js"), { applyStatus } = await import("/assets/app-store.js");
  const shell = await import("/assets/app-shell.js"), move = await import("/assets/keyboard-move.js");
  shell.shellStore.set({ keyboard: false, kbStill: false, drawer: false, collapsed: false });
  startRouter(pg.window); applyStatus({ instances: [{ name: "web-dev", status: "running", backend: "claude-code" }, { name: "web-two", status: "running", backend: "claude-code" }] });
  await pg.mount(h(shell.Shell, { panels: new Map(["chat", "view", "fleet", "settings", "needs"].map(k => [k, Stub])), onNewInstance() {} })); await settle(3);
  const q = (sel: string) => pg.root.querySelector(sel) as any, slides: Array<{ from: string; to: string; steps: number; wait: number; ms: number }> = [], runs: Array<{ startTime: number | null }> = [];
  const place = (el: any, bottom: number, height: number) => {
    // As a browser: the box with the transform it has (app.css), where the lift put it.
    el.getBoundingClientRect = () => { let b = bottom; for (let n = el; n; n = n.parentNode) b -= parseFloat(n.style?.["--kb-lift"]) || 0; return { top: b - height, bottom: b, height, left: 0, right: 390, width: 390 }; };
    el.animate = (frames: any[], o: any) => { const run = { cancel() {}, onfinish: null as any, startTime: null as number | null }; runs.push(run); slides.push({ from: frames[0].transform, to: frames.at(-1).transform, steps: frames.length, wait: o.delay ?? 0, ms: o.duration }); setTimeout(() => run.onfinish?.(), 0); return run; };
  };
  place(q("#dock"), 844, 104); place(q("#scroller"), 740, 640); place(q("#latest"), 740, 0); q("#thread").getBoundingClientRect = () => ({ bottom: 740 });
  place(q("#cbox"), 810, 60);
  const heights: Array<string | null> = [], el = q(".shell");
  const look = () => { heights.push(el.style.height || null); };
  const field = (sel: string) => {
    const f = q(sel);
    const T = { pointerType: "touch" }, tap = () => { fire(f, "pointerdown", T); fire(f, "pointerup", T); };
    // A finger's tap focuses the field between its pointerup and its click; `byPage`: the app focuses it, with no tap.
    return { el: f, focus: async () => { tap(); f.focus(); fire(f, "focusin"); fire(f, "click"); look(); }, byPage: async () => { f.focus(); fire(f, "focusin"); look(); }, again: async () => { tap(); fire(f, "click"); look(); }, leave: async () => { f.blur(); fire(f, "focusout"); look(); } };
  };
  const lifted = (sel = "#cbox") => ({ on: q(sel).getAttribute("data-kb-lifted") !== null, by: q(sel).style["--kb-lift"] || null });
  const state = () => { look(); return { height: el.style.height || null, kbOpen: el.classList.contains("kb-open"), still: el.getAttribute("data-kb-still") !== null }; };
  return { pg, q, view, field, lifted, state, slides, runs, scrolls, heights, place, shell, move, wait: (ms: number) => new Promise(r => setTimeout(r, ms)) };
}
const STILL = { height: "844px", kbOpen: false, still: true };

describe("box: only the input box moves", () => {
  it("lifted at the focus, before any reading of the view; the late reading corrects the box; the page never changes its size", async () => {
    const p = await phone("box"), f = p.field("#box");
    await f.focus();
    expect(p.lifted(), "844 − 43 % estimate: 481 px in view, 0 px gap directly on keyboard (M-6009)").toEqual({ on: true, by: `${810 - 481}px` });
    expect(p.q("#dock").style.height, "the dock keeps its height, so a longer draft moves no message").toBe("104px");
    await settle(); expect(p.state()).toEqual(STILL);
    await p.view(500); expect([p.lifted().by, p.state()], "iOS's own reading").toEqual([`${810 - 500}px`, STILL]);
    await p.wait(900); expect([p.lifted().by, p.state()]).toEqual(["310px", STILL]);
    await f.leave(); expect(p.lifted()).toEqual({ on: false, by: null });
    expect(p.q("#dock").style.height, "M-6012: dock height stays held through the close slide").toBe("104px");
    await settle(); expect(p.q("#dock").style.height || null, "released once the close slide finishes").toBe(null);
    await p.view(844); await p.wait(950); expect(p.state()).toEqual({ height: null, kbOpen: false, still: false });
    expect(new Set(p.heights.filter(Boolean)), "every height the page had meanwhile").toEqual(new Set(["844px"]));
    const up = { from: "translateY(0px)", steps: 61, wait: 110, ms: 350 };
    expect(p.slides.map((x) => ({ ...x, from: x.from.replace("-0px", "0px"), to: x.to.replace("-0px", "0px") })), "up with the keyboard; the same way to the real height; down with it").toEqual([{ ...up, to: "translateY(-329px)" }, { ...up, to: "translateY(-310px)" }, { from: "translateY(-310px)", to: "translateY(0px)", steps: 61, wait: 0, ms: 170 }]);
  });
  it("the next time it goes straight to where this phone's keyboard was", async () => {
    const p = await phone("box"), f = p.field("#box");
    await f.focus(); await p.view(500); await p.wait(850); await f.leave(); await p.view(844); await p.wait(900);
    const n = p.slides.length; await f.focus(); expect(p.lifted().by).toBe("310px"); await settle(); await p.view(500); await p.wait(60);
    expect(p.slides.slice(n).map((x) => x.to), "one way, nothing left to correct").toEqual(["translateY(-310px)"]);
  });
  it("one start for the whole opening: when the real height comes, the box goes on from where the keyboard is (it jumped 25 px ahead)", async () => {
    const p = await phone("chat"), f = p.field("#box"), doc = (globalThis as any).document, had = Object.getOwnPropertyDescriptor(doc, "timeline"), line = { currentTime: 5000 };
    Object.defineProperty(doc, "timeline", { configurable: true, value: line });
    try {
      await f.focus(); await p.wait(60); const first = p.runs.map((r) => r.startTime); expect(first).toHaveLength(3); expect(typeof first[0]).toBe("number");
      line.currentTime = 5031; await p.view(500); await p.wait(30);   // the page's clock and the animations' are not read at one moment
      expect(p.runs.slice(3).map((r) => r.startTime), "box, Latest button and messages: all from the opening's own start").toEqual([first[0], first[0], first[0]]); expect(new Set(first).size).toBe(1);
      await p.wait(850); await f.leave(); await p.wait(60); expect(p.runs.at(-1)!.startTime, "the way back lets the browser anchor to its first paint").toBeNull();
    } finally { if (had) Object.defineProperty(doc, "timeline", had); else delete doc.timeline; }
  });
  it("where the browser can, the movement under way is only given its new place: nothing is stopped or started again", async () => {
    const p = await phone("chat"), f = p.field("#box"), said: string[] = [];
    for (const id of ["#dock", "#latest", "#scroller"]) {
      p.q(id).animate = (frames: any[]) => { said.push(`${id} starts for ${frames.at(-1).transform}`); return { cancel() { said.push(`${id} stopped`); }, onfinish: null, startTime: null, effect: { setKeyframes(next: any[]) { said.push(`${id} goes on to ${next.at(-1).transform}, ${next.length} steps`); } } }; };
    }
    await f.focus(); await p.wait(60); expect(said.splice(0)).toEqual(["#dock", "#latest", "#scroller"].map((id) => `${id} starts for translateY(-329px)`));
    await p.view(500); expect(said.splice(0)).toEqual(["#dock", "#latest", "#scroller"].map((id) => `${id} goes on to translateY(-310px), 61 steps`));
    expect([p.q("#dock").style["--kb-lift"], p.q("#scroller").style["--kb-lift"]]).toEqual(["310px", "310px"]);
  });
  it("typing moves nothing: a few px, a pan, a candidate bar that comes and goes", async () => {
    const p = await phone("box"), f = p.field("#box"); await f.focus(); await p.view(500); await p.wait(850); const n = p.slides.length;
    for (const [px, top] of [[494, 0], [500, 6], [456, 0], [500, 0]] as const) { await p.view(px, top); expect(p.lifted().by).toBe("310px"); }
    expect([p.slides.length, p.state()]).toEqual([n, STILL]);
  });
  it("no keyboard comes (a hardware one): the box goes back to its own place", async () => {
    const p = await phone("box"), f = p.field("#box"); await f.focus(); await p.wait(1500);
    expect([p.lifted(), p.q("#dock").style.height || null, p.state().still]).toEqual([{ on: false, by: null }, null, false]);
  });
  it("a chat that focuses its box as it opens (no tap, no keyboard on a phone): nothing moves; the tap that follows brings both", async () => {
    for (const mode of ["box", "chat"] as const) {
      const at = mode === "box" ? "#cbox" : "#dock", p = await phone(mode), f = p.field("#box"); await f.byPage(); await p.wait(60);
      expect([p.lifted(at).on, p.slides.length, p.q("#dock").style.height || null, p.state().still], mode).toEqual([false, 0, null, false]);
      await p.wait(900); expect([p.lifted(at).on, p.slides.length], mode).toEqual([false, 0]);
      await f.again(); expect(p.lifted(at), `${mode}: at the tap, though no focus event came`).toEqual({ on: true, by: "329px" });
      await p.view(500); await p.wait(850); expect(p.lifted(at).by).toBe("310px");
      const n = p.slides.length; await f.again(); await p.wait(60); expect([p.lifted(at).by, p.slides.length], "a tap to place the caret, the keyboard up: nothing").toEqual(["310px", n]);
      await p.pg.unmount(); p.pg.restore(); mounted.pop();
    }
  });
  it("the press itself is taken: focused without a scroll of the page, the caret in the box; a box that had the focus is not left", async () => {
    const p = await phone("box"), f = p.field("#box"), T = { pointerType: "touch" }, el = f.el; el.value = "half"; const said: string[] = [], focus = el.focus.bind(el), blur = el.blur.bind(el);
    el.focus = (o: any) => { said.push(`focus ${JSON.stringify(o)}`); focus(); fire(el, "focusin"); }; el.blur = () => { said.push("blur"); blur(); fire(el, "focusout"); };
    el.setSelectionRange = (a: number, b: number) => { said.push(`caret ${a} ${b}`); };
    const press = () => { fire(el, "pointerdown", T); fire(el, "pointerup", T); const own = !fire(el, "mousedown", { button: 0 }).defaultPrevented; fire(p.q("#dock"), "click"); return own; };
    let behind = 0; p.q("#dock").addEventListener("click", () => { behind++; });
    expect([press(), said.splice(0), p.lifted()]).toEqual([false, ['focus {"preventScroll":true}', "caret 4 4"], { on: true, by: "329px" }]);
    expect(behind, "its click, on what is behind the moved box, goes no further: there the caret would be cleared").toBe(0);
    await p.view(500); await p.wait(850); expect([press(), said.splice(0)], "the keyboard is up: the browser's own press, its caret").toEqual([true, []]); expect(behind, "and its own click").toBe(1);
    await f.leave(); await p.view(844); await p.wait(950); await f.byPage(); await p.wait(900); expect(p.lifted().on).toBe(false); said.splice(0);
    expect([press(), said.splice(0), p.lifted()], "focused by the page before").toEqual([false, ["blur", 'focus {"preventScroll":true}'], { on: true, by: "310px" }]);
  });
  it("native and non-composer fields: the press is the browser's", async () => {
    const T = { pointerType: "touch" };
    // Native mode: composer press stays the browser's.
    const nat = await phone("native"), natBox = nat.field("#box").el;
    fire(natBox, "pointerdown", T); fire(natBox, "pointerup", T);
    expect(fire(natBox, "mousedown", { button: 0 }).defaultPrevented, "native composer").toBe(false);
    await nat.pg.unmount(); nat.pg.restore(); mounted.pop();
    // Push mode: non-composer fields stay the browser's (M-6019 P1 intercepts push chat composers for preventScroll).
    const push = await phone(null), other = push.field("#other").el;
    fire(other, "pointerdown", T); fire(other, "pointerup", T);
    expect(fire(other, "mousedown", { button: 0 }).defaultPrevented, "push non-composer").toBe(false);
    await push.pg.unmount(); push.pg.restore(); mounted.pop();
  });
  it("a keyboard that comes without a tap on the box (Reply in a message's menu): the box follows once its reading comes, without the wait", async () => {
    const p = await phone("box"), f = p.field("#box"); await f.byPage(); await p.wait(60); expect(p.lifted().on).toBe(false);
    await p.view(500); expect(p.lifted()).toEqual({ on: true, by: "310px" }); expect(p.slides.length).toBe(1);
  });
  it("the box stays the same one: the draft, the focus, and Send under the finger", async () => {
    const p = await phone("box"), f = p.field("#box"), T = { pointerType: "touch" }; f.el.value = "half a sentence";
    await f.focus(); await p.view(500); await p.wait(850);
    expect([p.q("#box") === f.el, f.el.value, (p.pg.root.ownerDocument ?? document).activeElement === f.el]).toEqual([true, "half a sentence", true]);
    const send = p.q("#send"); fire(send, "pointerdown", T); fire(send, "pointerup", T); f.el.blur(); fire(f.el, "focusout"); send.focus();
    expect(p.lifted().by, "held until the tap's click").toBe("310px"); fire(send, "click"); await p.wait(30); expect(p.lifted().on).toBe(false);
  });
  it("the sidebar's filter row is lifted too, and the sidebar keeps its whole height", async () => {
    const p = await phone("box"); p.shell.openDrawer(); await settle(); p.place(p.q(".v-filter"), 779, 60);
    await p.field("#filterInput").focus();
    expect([p.lifted(".v-filter"), p.state(), p.q(".shell").getAttribute("data-kb-left")]).toEqual([{ on: true, by: `${779 - 481}px` }, STILL, "tall"]);
  });
  it("any other field: as ever, the page moves up", async () => {
    const p = await phone("box"), f = p.field("#other"); await f.focus(); await p.view(480); await p.wait(850);
    expect(p.state()).toEqual({ height: "480px", kbOpen: true, still: false }); expect(p.lifted().on).toBe(false);
  });
});

describe("chat: the messages go with the box", () => {
  const by = (p: any, id: string) => p.q(id).style["--kb-lift"] || null;
  it("dock and messages by the same way; the page keeps its size, the dock may grow with the draft", async () => {
    const p = await phone("chat"), f = p.field("#box"); await f.focus();
    expect([by(p, "#dock"), by(p, "#latest"), by(p, "#scroller"), by(p, "#cbox"), p.q("#dock").style.height || null]).toEqual(["329px", "329px", "329px", null, null]);
    await p.wait(40); await p.view(500); await p.wait(850); expect([by(p, "#dock"), by(p, "#scroller"), p.state()]).toEqual(["310px", "310px", STILL]);
    await f.leave(); expect([by(p, "#dock"), by(p, "#scroller"), p.q("#scroller").getAttribute("data-kb-follows")]).toEqual([null, null, null]);
    expect(p.slides.map((x) => x.to.replace("-0px", "0px"))).toEqual(["-329px", "-329px", "-329px", "-310px", "-310px", "-310px", "0px", "0px", "0px"].map((y) => `translateY(${y})`));
  });
  // M-5877 (the user, iPhone, this choice: the keyboard over the box's lower edge until it was left): Reply
  // focuses the box with no tap, the phone scrolls the page to it, and the box's place was read just then, once.
  it("Reply, the page scrolled by the phone as the keyboard comes: the box still ends on the keyboard", async () => {
    const p = await phone("chat"), f = p.field("#box"), win = p.pg.window as any;
    await f.byPage(); await p.wait(60);
    win.scrollY = 44; p.place(p.q("#cbox"), 810 - 44, 60);
    win.scrollTo = () => { win.scrollY = 0; p.place(p.q("#cbox"), 810, 60); };
    await p.view(500, 44); await p.view(500); await p.wait(200);
    expect([by(p, "#dock"), by(p, "#scroller")]).toEqual(["310px", "310px"]);
  });
  it("its place read wrong, for whatever reason: read again once the box has stopped, and put right", async () => {
    const p = await phone("chat"), f = p.field("#box"); await f.byPage(); await p.wait(900);
    p.place(p.q("#cbox"), 780, 60); const read = p.view(500); expect(by(p, "#dock")).toBe("280px");
    p.place(p.q("#cbox"), 810, 60); await read; await p.wait(60);                       // in its own place before the slide has ended
    expect([by(p, "#dock"), by(p, "#scroller")]).toEqual(["310px", "310px"]);
    const n = p.slides.length; await p.wait(200); expect(p.slides.length, "and then nothing moves any more").toBe(n);
  });
  it("a short chat: the room under its last message is used up first, so its messages stay below the header", async () => {
    for (const [bottom, lift] of [[640, "229px"], [300, "0px"]] as const) {
      const p = await phone("chat"); p.q("#thread").getBoundingClientRect = () => ({ bottom: bottom - (parseFloat(p.q("#scroller").style["--kb-lift"]) || 0) }); await p.field("#box").focus();
      expect([by(p, "#dock"), by(p, "#scroller")], String(bottom)).toEqual(["329px", lift]);
      await p.pg.unmount(); p.pg.restore(); mounted.pop();
    }
  });
  it("a reply that comes in at the same keyboard: the messages go up as the room under them goes, and nothing is watched afterwards (#6024 review)", async () => {
    const g = globalThis as any, had = g.ResizeObserver, eyes: any[] = [];
    g.ResizeObserver = class { on = new Set<any>(); constructor(public run: () => void) { eyes.push(this); } observe(el: any) { this.on.add(el); } unobserve(el: any) { this.on.delete(el); } disconnect() { this.on.clear(); } };
    try {
      const p = await phone("chat"), f = p.field("#box"); let end = 300;                 // 440 px free under the last message
      const mine = () => eyes.filter((e) => e.on.has(p.q("#scroller")));                   // the sidebar watches sizes of its own
      const list = () => { const el = p.q(".thread"); el.getBoundingClientRect = () => ({ bottom: end - (parseFloat(p.q("#scroller").style["--kb-lift"]) || 0) }); return el; };
      const grown = async (to: number) => { end = to; for (const e of mine()) e.run(); await settle(); };
      const first = list(); await f.focus(); await p.view(500); await p.wait(850);
      expect([by(p, "#dock"), by(p, "#scroller")]).toEqual(["310px", "0px"]);
      expect(mine().map((e) => [e.on.size, e.on.has(first)]), "one watch: the scroller and the list").toEqual([[2, true]]);
      const n = p.slides.length; await grown(650); expect([by(p, "#dock"), by(p, "#latest"), by(p, "#scroller"), p.slides.length], "90 px free now: 220 px, at once").toEqual(["310px", "310px", "220px", n]);
      await grown(740); expect(by(p, "#scroller"), "no room left: with the box").toBe("310px");
      await grown(500); expect(by(p, "#scroller"), "a message taken away").toBe("70px");
      const next = g.document.createElement("div"); next.setAttribute("class", "thread"); first.replaceWith(next); list(); await grown(720);
      expect([by(p, "#scroller"), mine().map((e) => [e.on.size, e.on.has(next)])], "another list in its place").toEqual(["290px", [[2, true]]]);
      await f.leave(); expect([mine().length, by(p, "#scroller")], "the keyboard gone").toEqual([0, null]);
    } finally { if (had) g.ResizeObserver = had; else delete g.ResizeObserver; }
  });
  it("a reply that comes in while the keyboard is still rising: deferred while the slide animates and applied in one go when it finishes (M-6012)", async () => {
    const g = globalThis as any, had = g.ResizeObserver; let run = () => {};
    g.ResizeObserver = class { constructor(public r: () => void) {} observe(el: any) { if (el.getAttribute?.("id") === "scroller") run = this.r; } unobserve() {} disconnect() {} };
    try {
      const p = await phone("chat"); let end = 300; p.q("#thread").getBoundingClientRect = () => ({ bottom: end - (parseFloat(p.q("#scroller").style["--kb-lift"]) || 0) });
      // Hold WAAPI open animations open so we can observe mid-slide deferral vs post-slide flush.
      const held: Array<{ onfinish: (() => void) | null }> = [];
      for (const id of ["#dock", "#scroller", "#latest"]) {
        p.q(id).animate = () => { const a = { cancel() {}, onfinish: null as (() => void) | null, startTime: null, effect: {} }; held.push(a); return a; };
      }
      await p.field("#box").focus(); await p.wait(40); expect(by(p, "#scroller")).toBe("0px");
      end = 700; run(); await settle();
      expect(by(p, "#scroller"), "ResizeObserver refit deferred while open slide animates").toBe("0px");
      for (const a of held.splice(0)) a.onfinish?.();
      await settle();
      expect(by(p, "#scroller"), "deferred refit applied in one go once open slide finishes").toBe("289px");
    } finally { if (had) g.ResizeObserver = had; else delete g.ResizeObserver; }
  });
  it("the sidebar's filter as with box", async () => {
    const p = await phone("chat"); p.shell.openDrawer(); await settle(); p.place(p.q(".v-filter"), 779, 60); await p.field("#filterInput").focus();
    expect([by(p, ".v-filter"), by(p, "#dock"), p.state()]).toEqual(["298px", null, STILL]);
  });
});

describe("the box's way", () => {
  it("is the keyboard's own, as measured on the user's iPhone: the box waits until the edge reaches it, then stays on it", async () => {
    await phone(null); const { toGo, way, SPRING_MS } = await import("/assets/keyboard-move.js");
    // One opening, read from the recording (px of its 380 pt travel still to go, each 1/60 s, from 0.700 s; its start: 0.658 s).
    const seen = [830, 664, 518, 398, 298, 216, 162, 120, 88, 64, 46, 32, 24, 16, 12, 8];
    seen.forEach((px, i) => expect(Math.abs(1140 * toGo(42 + i * 1000 / 60) - px), `frame ${i}: ${px}`).toBeLessThan(12));
    const K = 364, L = 330, up = way(L, K, true), down = way(L, K, false);
    expect([up[0], up.at(-1), down[0], down.at(-1)]).toEqual([0, L, L, 0]);
    up.forEach((y: number, i: number) => { const edge = K * (1 - toGo(i / (up.length - 1) * SPRING_MS)); expect(y, `step ${i}`).toBeCloseTo(Math.max(0, edge - (K - L)), 0); if (i) expect(y).toBeGreaterThanOrEqual(up[i - 1]); });
  });
});

describe("native: the phone moves the page", () => {
  it("nothing is resized, lifted or scrolled back while typing; a scroll the phone left behind is undone afterwards", async () => {
    const p = await phone("native"), f = p.field("#box"); await f.focus(); await p.view(500, 340); await p.wait(850); await p.view(500, 300);
    expect([p.state(), p.lifted().on, p.scrolls]).toEqual([STILL, false, []]);
    await f.leave(); await p.view(844, 12); expect(p.scrolls).toEqual([]); await p.wait(950);
    expect([p.state(), p.scrolls]).toEqual([{ height: null, kbOpen: false, still: false }, [0]]);
  });
});

describe("the choice", () => {
  it("none, or one this version doesn't know: the page moves up, as ever", async () => {
    for (const mode of [null, "sideways"]) {
      const p = await phone(mode), f = p.field("#box"); await f.focus(); expect(p.lifted().on).toBe(false);
      await p.view(480); await p.wait(850); expect([p.move.kbMoveStore.get().mode, p.state()], String(mode)).toEqual(["push", { height: "480px", kbOpen: true, still: false }]);
      await p.pg.unmount(); p.pg.restore(); mounted.pop();
    }
  });
  it("kept in this browser; the default leaves nothing behind; the page's own size under the keyboard goes with it", async () => {
    const p = await phone(null), served = "width=device-width, interactive-widget=resizes-content", doc = (globalThis as any).document, was = doc.querySelector, meta = { c: served, getAttribute: () => meta.c, setAttribute: (_: string, v: string) => { meta.c = v; } };
    doc.querySelector = (s: string) => (s === 'meta[name="viewport"]' ? meta : was.call(doc, s));
    try {
      p.move.setKbMove("box"); expect([p.pg.storage.get("agend_kb_move"), meta.c]).toEqual(["box", "width=device-width, interactive-widget=resizes-visual"]);
      p.move.setKbMove("nonsense"); expect(p.move.kbMoveStore.get().mode).toBe("box");
      p.move.setKbMove("push"); expect([p.pg.storage.has("agend_kb_move"), meta.c]).toEqual([false, served]);
    } finally { doc.querySelector = was; }
  });
  it("the served page has the size rule the choice swaps", () => {
    expect(readFileSync(join(import.meta.dirname, "..", "src", "ui", "app.html"), "utf8")).toMatch(/<meta name="viewport" content="[^"]*interactive-widget=resizes-content/);
  });
});

describe("M-5923 PR 1: visible keyboard glitches on iPhone", () => {
  const by = (p: any, id: string) => p.q(id).style["--kb-lift"] || null;

  it("M-5923: tapping composer padding calls preventScroll in box, chat, and push, never in native", async () => {
    const { focusComposerPadding } = await import("/assets/composer-focus.js" as string);
    for (const [mode, want] of [["box", { preventScroll: true }], ["chat", { preventScroll: true }], ["push", { preventScroll: true }], ["native", undefined]] as const) {
      const p = await phone(mode), pad = p.q("#cpad"), box = p.q("#box"), seen: unknown[] = [];
      const plain = box.focus.bind(box);
      box.focus = (o?: unknown) => { seen.push(o); plain(); };
      const ev: any = { type: "click", target: pad, currentTarget: pad, defaultPrevented: false, button: 0, isPrimary: true, preventDefault() { this.defaultPrevented = true; } };
      focusComposerPadding(ev, box);
      expect(seen, mode).toEqual([want]);
      await p.pg.unmount(); p.pg.restore(); mounted.pop();
    }
  });

  it("M-5923: pressed() takes a touch press on composer padding in box, chat, and push (preventScroll), leaving controls and native alone", async () => {
    const T = { pointerType: "touch" };
    for (const mode of ["box", "chat", "push"] as const) {
      const p = await phone(mode), pad = p.q("#cpad"), box = p.q("#box"), send = p.q("#send"), said: string[] = [];
      const focus = box.focus.bind(box);
      box.focus = (o: any) => { said.push(`focus ${JSON.stringify(o)}`); focus(); fire(box, "focusin"); };
      fire(pad, "pointerdown", T); fire(pad, "pointerup", T);
      const prevented = fire(pad, "mousedown", { button: 0 }).defaultPrevented;
      expect([prevented, said], `${mode} padding`).toEqual([true, ['focus {"preventScroll":true}']]);
      if (mode !== "push") expect(by(p, mode === "box" ? "#cbox" : "#dock"), `${mode} lifted`).toBe("329px");
      await p.view(500); await p.wait(850);
      // Pressing a control inside the dock is never stolen.
      fire(send, "pointerdown", T); fire(send, "pointerup", T);
      expect(fire(send, "mousedown", { button: 0 }).defaultPrevented, `${mode} control`).toBe(false);
      await p.pg.unmount(); p.pg.restore(); mounted.pop();
    }
    const nat = await phone("native"), pad = nat.q("#cpad");
    fire(pad, "pointerdown", T); fire(pad, "pointerup", T);
    expect(fire(pad, "mousedown", { button: 0 }).defaultPrevented, "native").toBe(false);
    await nat.pg.unmount(); nat.pg.restore(); mounted.pop();
  });

  it("M-5923: box and chat never call scrollTo(0, 0) while iOS is actively panning; push still unpans at once and native never while typing", async () => {
    const p = await phone("chat"), f = p.field("#box");
    await f.focus();
    // Simulate iOS actively panning before and as the keyboard reading arrives.
    await p.view(844, 12);
    await p.view(844, 48);
    await p.view(500, 96);
    expect(p.scrolls, "no scrollTo(0, 0) mid-pan").toEqual([]);
    await p.wait(160);
    expect(p.scrolls, "residual scroll undone once pan settles").toEqual([0]);
    expect([by(p, "#dock"), by(p, "#scroller")]).toEqual(["310px", "310px"]);
    await p.pg.unmount(); p.pg.restore(); mounted.pop();

    // push mode non-regression: unpans immediately.
    const push = await phone("push");
    await push.field("#box").focus();
    await push.view(480, 96);
    expect(push.scrolls.length, "push unpans immediately").toBeGreaterThan(0);
    expect(push.scrolls[0]).toBe(0);
    await push.pg.unmount(); push.pg.restore(); mounted.pop();

    // native mode non-regression: never unpans while typing.
    const nat = await phone("native");
    await nat.field("#box").focus();
    await nat.view(480, 96);
    await nat.wait(160);
    expect(nat.scrolls, "native never unpans while typing").toEqual([]);
  });

  it("M-5923: a tall-height jitter mid-rise when lift is unchanged resumes the spring instead of snapping", async () => {
    const p = await phone("chat"), f = p.field("#box");
    const active: Array<{ cancelled: boolean; onfinish: any }> = [];
    for (const id of ["#dock", "#latest", "#scroller"]) {
      p.q(id).animate = (frames: any[], o: any) => {
        const r = { cancelled: false, cancel() { this.cancelled = true; }, onfinish: null as any, startTime: null as number | null };
        active.push(r);
        p.slides.push({ from: frames[0].transform, to: frames.at(-1).transform, steps: frames.length, wait: o.delay ?? 0, ms: o.duration });
        return r;
      };
    }
    await f.focus(); await p.wait(30);
    expect(active.length).toBe(3);
    // Shift tallest by +4 px and anchor by +4 px while keeping view unchanged (tall changes by >1 px, want === px).
    const before = active.length;
    p.pg.window.innerHeight = 848;
    p.place(p.q("#cbox"), 814, 60);
    await p.view(485);
    expect(active.slice(0, before).every((r) => r.cancelled), "old run stopped to re-measure").toBe(true);
    expect(active.length, "spring resumed instead of snapping").toBe(before + 3);
    expect(active.slice(before).every((r) => !r.cancelled)).toBe(true);
  });

  it("M-5923: closing does not pin startTime before paint and matches iOS dismiss duration (CLOSE_MS)", async () => {
    const p = await phone("chat"), f = p.field("#box"), doc = (globalThis as any).document;
    const had = Object.getOwnPropertyDescriptor(doc, "timeline");
    Object.defineProperty(doc, "timeline", { configurable: true, value: { currentTime: 9000 } });
    try {
      await f.focus(); await p.view(500); await p.wait(850);
      const beforeRuns = p.runs.length, beforeSlides = p.slides.length;
      await f.leave(); await p.wait(40);
      const closeRuns = p.runs.slice(beforeRuns), closeSlides = p.slides.slice(beforeSlides);
      expect(closeRuns.length).toBe(3);
      expect(closeRuns.map((r) => r.startTime), "unpinned so browser anchors to first painted frame").toEqual([null, null, null]);
      expect(closeSlides.map((s) => s.ms), "CLOSE_MS matches iOS dismiss").toEqual([p.move.CLOSE_MS, p.move.CLOSE_MS, p.move.CLOSE_MS]);
      expect(p.move.CLOSE_MS).toBeLessThan(p.move.SPRING_MS);
    } finally { if (had) Object.defineProperty(doc, "timeline", had); else delete doc.timeline; }
  });

  it("M-5923: tapping non-interactive chat space dismisses immediately in chat and box; controls still wait for click; push keeps tapQueue", async () => {
    const T = { pointerType: "touch" };
    // chat mode: tapping a plain message (tabindex=-1, not a button) bypasses tapQueue on focusout so
    // visualViewport movement releases drop() immediately before click, while controls stay queued for click (#4894).
    const c = await phone("chat"), cf = c.field("#box");
    await cf.focus(); await c.view(500); await c.wait(850);
    const msg = c.q("#msgText");
    fire(msg, "pointerdown", T); fire(msg, "pointerup", T); cf.el.blur(); fire(cf.el, "focusout", { relatedTarget: c.q("#msg1") }); fire(c.q("#msg1"), "focusin", { relatedTarget: cf.el });
    // Before viewport moves or click arrives, box stays aligned (does not dive early); first viewport resize drops it before click.
    expect(by(c, "#dock"), "aligned until viewport moves or click fires").toBe("310px");
    await c.view(540);
    expect(by(c, "#dock"), "non-interactive tap drops on viewport movement before click").toBe(null);
    fire(msg, "click");

    // chat mode: tapping an interactive button inside the moving thread still waits in tapQueue for click even if viewport moves (#4894).
    await cf.focus(); await c.view(500); await c.wait(850);
    const act = c.q("#msgAct");
    fire(act, "pointerdown", T); fire(act, "pointerup", T); cf.el.blur(); fire(cf.el, "focusout", { relatedTarget: act }); act.focus(); fire(act, "focusin", { relatedTarget: cf.el });
    await c.view(540);
    expect(by(c, "#dock"), "chat button inside thread still held in tapQueue until click").toBe("310px");
    fire(act, "click"); await c.wait(30);
    expect(by(c, "#dock"), "dropped after click").toBe(null);
    await c.pg.unmount(); c.pg.restore(); mounted.pop();

    // push mode non-regression: tapping non-interactive space still holds in tapQueue until click (#4894).
    const push = await phone("push"), pf = push.field("#box");
    await pf.focus(); await push.view(480); await push.wait(850);
    const pmsg = push.q("#msgText");
    fire(pmsg, "pointerdown", T); fire(pmsg, "pointerup", T); pf.el.blur(); fire(pf.el, "focusout", { relatedTarget: push.q("#msg1") });
    expect(push.state().height, "push still holds focusout until click").toBe("480px");
    fire(pmsg, "click"); await push.wait(30);
    expect(push.state().height, "push expands after click").toBe("844px");
  });

  it("M-5923: drop() aligns start to visualViewport resize/scroll or tap release (no fixed delay) and cancels on refocus", async () => {
    const T = { pointerType: "touch" };
    const p = await phone("chat"), f = p.field("#box"), msg = p.q("#msgText");

    // 1. Tap order pointerdown -> pointerup -> focusout -> click: stays lifted at focusout, drops synchronously on click.
    await f.focus(); await p.view(500); await p.wait(850);
    fire(msg, "pointerdown", T); fire(msg, "pointerup", T); f.el.blur(); fire(f.el, "focusout", { relatedTarget: p.q("#msg1") });
    expect(by(p, "#dock"), "no early dive before click or viewport change").toBe("310px");
    fire(msg, "click");
    expect(by(p, "#dock"), "drops synchronously on click").toBe(null);

    // 2. Early focusout on pointerdown -> pointerup releases drop() on finger lift.
    await f.focus(); await p.view(500); await p.wait(850);
    fire(msg, "pointerdown", T); f.el.blur(); fire(f.el, "focusout", { relatedTarget: p.q("#msg1") });
    expect(by(p, "#dock"), "held while finger is still down").toBe("310px");
    fire(msg, "pointerup", T);
    expect(by(p, "#dock"), "drops on pointerup").toBe(null);

    // 3. visualViewport scroll change releases drop() before click.
    await f.focus(); await p.view(500, 10); await p.wait(850);
    fire(msg, "pointerdown", T); fire(msg, "pointerup", T); f.el.blur(); fire(f.el, "focusout", { relatedTarget: p.q("#msg1") });
    expect(by(p, "#dock")).toBe("310px");
    await p.view(500, 0);
    expect(by(p, "#dock"), "drops on viewport scroll movement").toBe(null);
    fire(msg, "click");

    // 4. Refocusing a text field before release cancels the pending drop cleanly.
    await f.focus(); await p.view(500); await p.wait(850);
    const slidesBefore = p.slides.length;
    fire(msg, "pointerdown", T); fire(msg, "pointerup", T); f.el.blur(); fire(f.el, "focusout", { relatedTarget: p.q("#msg1") });
    expect(by(p, "#dock")).toBe("310px");
    await f.focus();
    fire(msg, "click");
    expect(by(p, "#dock"), "stays lifted after refocus").toBe("310px");
    expect(p.slides.length, "no close animation fired").toBe(slidesBefore);

    // 5. Non-touch blur (e.g. keyboard Done button / Escape) drops at once without waiting for vv.resize.
    await f.leave();
    expect(by(p, "#dock"), "non-touch blur drops immediately").toBe(null);
  });

  it("M-5923: closeWay uses a gentle S-curve matching iOS dismiss (no dive behind keyboard, chat stays locked to box)", async () => {
    const p = await phone("chat"), f = p.field("#box");
    // Verify mathematical curve properties directly: smoothstep starts gently (0 initial slope) instead of diving like way().
    const curve = p.move.closeWay(330, 330, 24);
    const steep = p.move.way(330, 330, false, 24);
    expect(curve[0]).toBe(330);
    expect(curve.at(-1)).toBe(0);
    // At 25% of duration (index 6/24): smoothstep keeps 84.4% (278.4px) vs opening-spring way()'s steep drop (~120px).
    expect(curve[6]).toBeGreaterThan(260);
    expect(curve[6]).toBeGreaterThan(steep[6] + 100);
    // Chat-mode lockstep: box - thread === freeRoom (156px) on every frame while thread > 0.
    const chatCurve = p.move.closeWay(174, 330, 24);
    for (let i = 0; i < curve.length; i++) {
      if (chatCurve[i] > 0) expect(Math.abs((curve[i] - chatCurve[i]) - 156)).toBeLessThanOrEqual(0.2);
    }

    // Verify drop() actually passes closeWay() keyframes (not steep way()) with unpinned startTime and CLOSE_MS.
    const captured: any[][] = [];
    const origAnim = p.q("#dock").animate;
    await f.focus(); await p.view(500); await p.wait(850);
    p.q("#dock").animate = (frames: any[], o: any) => { captured.push(frames); return origAnim.call(p.q("#dock"), frames, o); };
    await f.leave();
    expect(captured.length).toBe(1);
    const q1Idx = Math.round((captured[0].length - 1) / 4);
    const q1 = parseFloat(String(captured[0][q1Idx]?.transform).replace(/[^\d.-]/g, ""));
    expect(Math.abs(q1), "emitted close animation uses gentle closeWay at 25% mark").toBeGreaterThan(250);
  });
});

describe("M-5923 PR 2: smoothness (no per-frame reflows, steady layers, no flash, dense keyframes)", () => {
  it("M-5923 PR 2: follow() ticks do not rewrite unchanged shell or host styles; push still updates when height changes", async () => {
    const p = await phone("chat"), f = p.field("#box");
    await f.focus(); await p.view(500);
    const shellEl = p.q(".shell"), dockEl = p.q("#dock");
    let shellWrites = 0, hostViewWrites = 0;
    const origShellSet = shellEl.style.setProperty.bind(shellEl.style);
    const origShellAttr = shellEl.setAttribute.bind(shellEl);
    const origDockSet = dockEl.style.setProperty.bind(dockEl.style);
    shellEl.style.setProperty = (k: string, v: string) => { shellWrites++; return origShellSet(k, v); };
    shellEl.setAttribute = (k: string, v: string) => { shellWrites++; return origShellAttr(k, v); };
    dockEl.style.setProperty = (k: string, v: string) => { if (k === "--view-h") hostViewWrites++; return origDockSet(k, v); };
    await p.wait(120);
    expect([shellWrites, hostViewWrites], "zero redundant writes across follow() rAF ticks").toEqual([0, 0]);
    await p.pg.unmount(); p.pg.restore(); mounted.pop();

    // push mode non-regression: updates immediately when view height changes.
    const push = await phone("push");
    await push.field("#box").focus();
    await push.view(480);
    expect(push.state().height).toBe("480px");
    await push.view(420);
    expect(push.state().height).toBe("420px");
  });

  it("M-5923 PR 2: raise() batches all layout reads before DOM writes and skips per-tick refit() when ResizeObserver watches", async () => {
    const g = globalThis as any, had = g.ResizeObserver;
    g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
    try {
      const p = await phone("chat"), f = p.field("#box");
      const ops: string[] = [];
      let threadReads = 0;
      for (const id of ["#cbox", "#scroller", "#thread"]) {
        const el = p.q(id), orig = el.getBoundingClientRect.bind(el);
        el.getBoundingClientRect = () => { ops.push(`read:${id}`); if (id === "#scroller" || id === "#thread") threadReads++; return orig(); };
      }
      for (const id of ["#dock", "#scroller", "#latest"]) {
        const el = p.q(id), origAttr = el.setAttribute.bind(el), origProp = el.style.setProperty.bind(el.style);
        el.setAttribute = (k: string, v: string) => { ops.push(`write:${id}:${k}`); return origAttr(k, v); };
        el.style.setProperty = (k: string, v: string) => { ops.push(`write:${id}:${k}`); return origProp(k, v); };
      }
      await f.focus();
      const firstWrite = ops.findIndex((x) => x.startsWith("write:"));
      const readAfterWrite = ops.slice(firstWrite).filter((x) => x.startsWith("read:"));
      expect(firstWrite, "reads ran before writes").toBeGreaterThan(0);
      expect(readAfterWrite, "no layout read after any write in raise()").toEqual([]);
      // Steady follow() ticks with ResizeObserver active do not poll scroller/thread rects (one post-settle refit on onfinish is allowed).
      await p.view(500); await p.wait(40);
      threadReads = 0;
      await p.wait(120);
      expect(threadReads, "no per-tick refit() rect reads while ResizeObserver watches").toBe(0);
    } finally { if (had) g.ResizeObserver = had; else delete g.ResizeObserver; }
  });

  it("M-5923 PR 2: steady data-kb-move root attribute and CSS layer rules for box and chat, absent for push and native", async () => {
    const p = await phone(null), root = (globalThis as any).document.documentElement;
    expect(root.getAttribute("data-kb-move")).toBe(null);
    p.move.setKbMove("box"); expect(root.getAttribute("data-kb-move")).toBe("box");
    p.move.setKbMove("chat"); expect(root.getAttribute("data-kb-move")).toBe("chat");
    p.move.setKbMove("native"); expect(root.getAttribute("data-kb-move")).toBe(null);
    p.move.setKbMove("push"); expect(root.getAttribute("data-kb-move")).toBe(null);
    const css = readFileSync(join(import.meta.dirname, "..", "src", "ui", "shared", "app.css"), "utf8");
    expect(css).toContain('html[data-kb-move="box"] .dock .composer-box');
    expect(css).toContain('html[data-kb-move="chat"] .chat-main { overflow: clip; }');
    expect(css).toContain('html[data-kb-move="chat"] .chat-main > .dock { position: relative; z-index: 30; will-change: transform; }');
  });

  it("M-5923 PR 2: opening holds resting transform via data-kb-wait until rAF attaches WAAPI (no 1-frame --kb-lift flash)", async () => {
    const p = await phone("chat"), f = p.field("#box"), doc = (globalThis as any).document;
    const had = Object.getOwnPropertyDescriptor(doc, "timeline"), line = { currentTime: 4000 };
    Object.defineProperty(doc, "timeline", { configurable: true, value: line });
    try {
      const T = { pointerType: "touch" };
      const made: Array<{ startTime: number | null }> = [];
      for (const id of ["#dock", "#latest", "#scroller"]) {
        p.q(id).animate = () => { const r = { cancel() {}, onfinish: null, startTime: null as number | null }; made.push(r); return r; };
      }
      fire(f.el, "pointerdown", T); fire(f.el, "pointerup", T);
      f.el.focus(); fire(f.el, "focusin");
      // Synchronously right after focusin (before rAF): --kb-lift is set, data-kb-wait holds translateY(0px) so no 1-frame flash occurs.
      expect(p.q("#dock").style["--kb-lift"]).toBe("329px");
      expect(["#dock", "#latest", "#scroller"].map((id) => p.q(id).getAttribute("data-kb-wait")), "all lifted/following nodes held at translateY(0px) before rAF").toEqual(["", "", ""]);
      expect(made.length, "WAAPI animation waits for rAF so attach + startTime pin happen together").toBe(0);
      const css = readFileSync(join(import.meta.dirname, "..", "src", "ui", "shared", "app.css"), "utf8");
      expect(css).toContain(".dock .composer-box[data-kb-lifted][data-kb-wait]");
      expect(css).toContain(".chat-main > [data-kb-follows][data-kb-wait] { transform: translateY(calc(-1 * var(--kb-wait-y, 0px))); }");
      line.currentTime = 4016;
      await p.wait(40);
      expect(["#dock", "#latest", "#scroller"].map((id) => p.q(id).getAttribute("data-kb-wait")), "data-kb-wait cleared when rAF attaches WAAPI").toEqual([null, null, null]);
      expect(made.length).toBe(3);
      expect(made.every((r) => typeof r.startTime === "number" && r.startTime > 4000), "pinned on fresh rAF timeline").toBe(true);
      // Leaving before rAF clears data-kb-wait cleanly.
      await f.leave(); await p.wait(950);
      fire(f.el, "pointerdown", T); fire(f.el, "pointerup", T);
      f.el.focus(); fire(f.el, "focusin"); fire(f.el, "click");
      expect(p.q("#dock").getAttribute("data-kb-wait")).toBe("");
      await f.leave();
      expect(["#dock", "#latest", "#scroller"].map((id) => p.q(id).getAttribute("data-kb-wait")), "cleaned up on stop/drop").toEqual([null, null, null]);
    } finally { if (had) Object.defineProperty(doc, "timeline", had); else delete doc.timeline; }
  });

  it("M-5923 PR 2: way() defaults to 60 steps (61 keyframes, finer than 120 Hz frames)", async () => {
    await phone(null);
    const { way, SPRING_MS, WAY_STEPS } = await import("/assets/keyboard-move.js");
    const up = way(330, 364, true);
    expect(WAY_STEPS).toBe(60);
    expect(up.length).toBe(61);
    expect(SPRING_MS / (up.length - 1), "step interval under 8.33 ms for 120 Hz").toBeLessThan(8.33);
  });
});
