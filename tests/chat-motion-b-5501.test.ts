/**
 * #5501 (web chat motion B). The permission cards' entry and leave live in web-chat-c4 (its real prompt flow); the sent
 * bubble's sending → sent fade in chat-motion-m4454. Here:
 * - the work bar: a state change while the chat shows fades the new state in (opacity only, its elements kept, so a
 *   focused Stop keeps focus); a first draw or a chat switch doesn't; reduced motion (0 ms tokens) doesn't;
 * - the activity card keeps its body for --t-reveal while it closes, so its height can collapse; 0 ms: at once;
 * - every loop is frame-limited (steps()) and pauses with the tab hidden (motion-paused) or the block off screen (act-off);
 * - the <details> height rules (interpolate-size on ::details-content), the leaving card's fade-then-collapse, and the
 *   fixed work bar height left as it was.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fire, installDom, MiniElement, settle } from "./helpers/mini-dom.js";
import { h, page, type AppPage } from "./helpers/app-harness.js";

const read = (...p: string[]) => readFileSync(join(process.cwd(), ...p), "utf8");
const motion = read("src", "ui", "shared", "chat-motion.css");
const rule = (sel: string) => new RegExp(`(^|\\n)${sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`).exec(motion)?.[2] ?? "";

let panel: any, activity: any, app: any, pg: AppPage | null = null;
beforeAll(async () => {
  const base = installDom({});
  panel = await import("/ui/js/panel-chat.js");
  activity = await import("/ui/js/chat-activity.js");
  app = await import("/assets/app-store.js");
  panel.boot({ stream: { on() {} }, boot: {}, deps: { fetch: () => new Promise(() => {}), now: () => 100 } });
  base.restore();
});
afterEach(async () => {
  if (pg) { await pg.unmount(); panel.forgetKeptThreads(); pg.restore(); pg = null; }
  delete (MiniElement.prototype as any).animate;
  vi.unstubAllGlobals();
  for (const [v, d] of views.splice(0)) { if (d) Object.defineProperty(v, "getComputedStyle", d); else delete v.getComputedStyle; }
});
/** The page's motion tokens (the test DOM has no stylesheet) and a recording Element.animate. */
const views: Array<[any, PropertyDescriptor | undefined]> = [];
function tokens(values: Record<string, string>) {
  const gcs = () => ({ getPropertyValue: (n: string) => values[n] ?? "" });
  vi.stubGlobal("getComputedStyle", gcs);
  const view = pg?.document && (pg.document as any).defaultView;
  if (view && view !== globalThis) { views.push([view, Object.getOwnPropertyDescriptor(view, "getComputedStyle")]); Object.defineProperty(view, "getComputedStyle", { configurable: true, writable: true, value: gcs }); }
  const calls: Array<{ el: any; frames: any; timing: any }> = [];
  (MiniElement.prototype as any).animate = function (this: any, frames: any, timing: any) { calls.push({ el: this, frames, timing }); return { effect: { target: this }, cancel() {} }; };
  return calls;
}
const status = (w: string, x = "idle") => app.applyStatus({ instances: [{ name: "w", status: "running", state: w }, { name: "x", status: "running", state: x }] });

describe("#5501 the work bar", () => {
  it("a state change while the chat shows fades the new state in; a first draw, a chat switch and reduced motion don't", async () => {
    pg = page({ url: "http://127.0.0.1:19280/ui/chat/w", storage: { agend_tour_done: "1", agend_lang: "en" } });
    const calls = tokens({ "--t-med": "200ms" });
    status("working", "working");
    await pg.mount(h(panel.ChatPanel, { route: { instance: "w" }, navKey: "w" })); await settle();
    const bar = () => pg!.document.querySelector(".work-bar") as any;
    expect([bar().className, calls.length], "first draw: no fade").toEqual(["work-bar working", 0]);
    const stop = bar().querySelector(".btn-stop");
    status("stuck", "working"); await settle();
    expect(bar().className).toBe("work-bar stuck");
    expect(bar().querySelector(".btn-stop"), "the same Stop (its focus is kept)").toBe(stop);
    expect(calls.map(c => [c.el.className, c.frames, c.timing.duration]).sort()).toEqual(
      [["elapsed", [{ opacity: 0 }, { opacity: 1 }], 200], ["lbl", [{ opacity: 0 }, { opacity: 1 }], 200], ["pulse", [{ opacity: 0 }, { opacity: 1 }], 200]]);
    calls.length = 0;
    await pg.mount(h(panel.ChatPanel, { route: { instance: "x" }, navKey: "x" })); await settle();
    expect([bar().className, calls.length], "a chat switch: no fade").toEqual(["work-bar working", 0]);
    status("idle", "working"); await settle();
    await pg.mount(h(panel.ChatPanel, { route: { instance: "w" }, navKey: "w" })); await settle();
    status("working", "working"); await settle();
    expect(calls.length, "idle → working while shown: the new state fades in").toBe(3);
  });

  it("reduced motion (0 ms tokens): a state change is instant", async () => {
    pg = page({ url: "http://127.0.0.1:19280/ui/chat/w", storage: { agend_tour_done: "1", agend_lang: "en" } });
    const calls = tokens({ "--t-med": "0ms" });
    status("working");
    await pg.mount(h(panel.ChatPanel, { route: { instance: "w" }, navKey: "w" })); await settle();
    status("stuck"); await settle();
    expect([(pg.document.querySelector(".work-bar") as any).className, calls.length]).toEqual(["work-bar stuck", 0]);
  });

  it("its height stays chat-work-bar.css's (30 px, 44 px touch, 22 px phone line): motion B sets none, and its loops move nothing but opacity and transform", () => {
    const bar = read("src", "ui", "shared", "chat-work-bar.css");
    expect(bar).toContain(".work-bar { box-sizing: border-box; block-size: 30px; min-block-size: 30px; max-block-size: 30px; overflow: hidden; }");
    expect(bar).toContain(".work-bar { block-size: var(--tap, 44px); min-block-size: var(--tap, 44px); max-block-size: var(--tap, 44px); }");
    expect(bar).toContain(".p-chat .work-bar { block-size: 22px; min-block-size: 22px; max-block-size: 22px; overflow: visible; }");
    expect(motion).not.toMatch(/\.work-bar[^{]*\{[^}]*(block-size|height|padding|margin)/);
    expect(motion).toContain("@keyframes wb-pulse { 0%, 100% { opacity: 0.55; } 50% { opacity: 1; } }");
    expect(motion).toContain("@keyframes wb-shimmer { from { transform: translateX(-100%); } to { transform: translateX(100%); } }");
    // The shimmer's band is light enough that the text stays readable at its peak (the capture review: 60% was not).
    const bands = [...motion.matchAll(/color-mix\(in srgb, var\(--surface\) (\d+)%, transparent\)/g)];
    expect(bands, "the work bar's and the live step's shimmer bands").toHaveLength(2);
    for (const band of bands) expect(Number(band[1])).toBeLessThanOrEqual(35);
    expect(motion, "no literal colour (the stylesheet literals ratchet)").not.toMatch(/var\(--surface, #/);
  });
});

describe("#5501 every loop is frame-limited and pauses", () => {
  it("steps() on the pulse and the shimmers; paused with the tab hidden and with the live block off screen; none under reduced motion", () => {
    expect(rule(".work-bar .pulse, .chat-meta .chat-meta-dot")).toContain("animation: wb-pulse 1.2s steps(6) infinite;");
    expect(rule(".work-bar.working .lbl::after")).toContain("animation: wb-shimmer 2.4s steps(24) infinite;");
    expect(rule(".act-block.live .act-spin")).toContain("animation: wb-pulse 1.2s steps(6) infinite;");
    expect(rule(".act-block.live .act-title.act-now::after")).toContain("animation: wb-shimmer 2.4s steps(24) infinite;");
    for (const a of motion.matchAll(/animation: ([a-z-]+) [^;]*infinite/g)) expect(a[0], "every loop steps").toMatch(/steps\(\d+\)/);
    expect(rule(":root.motion-paused .work-bar .pulse, :root.motion-paused .chat-meta .chat-meta-dot, :root.motion-paused .work-bar.working .lbl::after")).toContain("animation-play-state: paused;");
    expect(motion).toMatch(/:root\.motion-paused \.act-block\.live \.act-spin, :root\.motion-paused \.act-block\.live \.act-title\.act-now::after,\s*\.act-off \.act-block\.live \.act-spin, \.act-off \.act-block\.live \.act-title\.act-now::after \{ animation-play-state: paused; \}/);
    const reduced = /@media \(prefers-reduced-motion: reduce\) \{([\s\S]*)\}\s*$/.exec(motion.slice(motion.indexOf("#5501")))![1];
    for (const sel of [".work-bar .pulse, .chat-meta .chat-meta-dot { animation: none; }", ".work-bar.working .lbl::after { content: none; animation: none; }",
      ".act-block.live .act-spin { animation: none; }", ".act-block.live .act-title.act-now::after { content: none; animation: none; }"]) expect(reduced).toContain(sel);
  });

  it("the root carries motion-paused while the tab is hidden, and the listener is added once", () => {
    const listeners: Array<() => void> = [], cls = new Set<string>(), attrs = new Map<string, string>();
    const root = { classList: { toggle: (c: string, on: boolean) => (on ? cls.add(c) : cls.delete(c)) }, hasAttribute: (n: string) => attrs.has(n), setAttribute: (n: string, v: string) => attrs.set(n, v) };
    const doc: any = { documentElement: root, hidden: false, addEventListener: (_: string, f: () => void) => listeners.push(f) };
    panel.trackMotionPause(doc); panel.trackMotionPause(doc);
    expect([listeners.length, cls.has("motion-paused")]).toEqual([1, false]);
    doc.hidden = true; listeners[0]();
    expect(cls.has("motion-paused")).toBe(true);
    doc.hidden = false; listeners[0]();
    expect(cls.has("motion-paused")).toBe(false);
  });

  it("the live block's row is watched on screen (act-off off screen) and let go when unmounted", () => {
    const base = installDom({});
    const seen: any[] = [], gone: any[] = [];
    let cb: (e: Array<{ target: any; isIntersecting: boolean }>) => void = () => {};
    vi.stubGlobal("IntersectionObserver", class { constructor(f: any) { cb = f; } observe(n: any) { seen.push(n); } unobserve(n: any) { gone.push(n); } });
    try {
      const node = (globalThis as any).document.createElement("div");
      const handle = activity.mountActivity(node, { items: [{ id: "a", kind: "tool", cat: "read", status: "running" }], trailing: [], busy: true }, () => ({ thinking: true }));
      expect(seen).toContain(node);
      cb([{ target: node, isIntersecting: false }]);
      expect(node.classList.contains("act-off")).toBe(true);
      cb([{ target: node, isIntersecting: true }]);
      expect(node.classList.contains("act-off")).toBe(false);
      handle.unmount();
      expect(gone).toContain(node);
    } finally { base.restore(); }
  });
});

describe("#5501 <details> height", () => {
  it("the activity card and the subagent row open and close over --t-reveal on interpolate-size (never JS measurement)", () => {
    expect(rule(".act-block, .subagent-progress")).toContain("interpolate-size: allow-keywords;");
    const box = rule(".act-block::details-content, .subagent-progress::details-content");
    expect(box).toMatch(/block-size: 0; overflow: clip;/);
    expect(box).toMatch(/transition: block-size var\(--t-reveal, 350ms\) var\(--ease-out, cubic-bezier\(0\.16, 1, 0\.3, 1\)\),\s*content-visibility var\(--t-reveal, 350ms\) allow-discrete;/);
    expect(rule(".act-block[open]::details-content, .subagent-progress[open]::details-content")).toContain("block-size: auto;");
    for (const f of ["chat-activity.js", "subagent-row.js"]) expect(read("src", "ui", f), f).not.toMatch(/scrollHeight|offsetHeight|getBoundingClientRect/);
  });

  it("the activity card keeps its body for --t-reveal while it closes; 0 ms: it goes at once", async () => {
    const base = installDom({});
    try {
      const run = async (ms: string) => {
        vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: (n: string) => (n === "--t-reveal" ? ms : "") }));
        const node = (globalThis as any).document.createElement("div");
        (globalThis as any).document.body.append(node);
        const handle = activity.mountActivity(node, { items: [{ id: "a", kind: "tool", cat: "read", status: "done" }], trailing: [], ended: true }, () => ({ thinking: true }));
        const sum = () => node.querySelector(".act-sum"), body = () => node.querySelector(".act-body");
        fire(sum(), "click"); await settle();
        const open = () => sum().getAttribute("aria-expanded") === "true";
        const opened = [open(), !!body()];
        fire(sum(), "click"); await settle();
        const closing = [open(), !!body()];
        await new Promise(r => setTimeout(r, 400)); await settle();
        const after = !!body();
        handle.unmount(); node.remove();
        return { opened, closing, after };
      };
      expect(await run("350ms")).toEqual({ opened: [true, true], closing: [false, true], after: false });
      expect(await run("0ms")).toEqual({ opened: [true, true], closing: [false, false], after: false });
    } finally { base.restore(); }
  });
});

describe("#5501 a leaving permission card", () => {
  it("fades over --t-exit, then collapses over --t-leave (after the fade), inert and untappable; Safari/Firefox: the height goes after the fade", () => {
    const leave = rule(".prompts > .prompt.prompt-leave");
    expect(leave).toMatch(/interpolate-size: allow-keywords; overflow: clip; pointer-events: none;/);
    expect(leave).toMatch(/opacity: 0; block-size: 0;/);
    expect(leave).toMatch(/opacity var\(--t-exit, 160ms\) var\(--ease-in, [^)]*\)\),/);
    expect(leave).toMatch(/block-size var\(--t-leave, 560ms\) var\(--ease-in, [^)]*\)\) var\(--t-exit, 160ms\)/);
    expect(leave).toContain("transition-behavior: allow-discrete;");
  });
});
