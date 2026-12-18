/**
 * #5500 (web chat motion A): the motion tokens and the quick wins on them.
 * - tokens.css: the kept and the new tokens; under reduced motion every duration is 0.
 * - The message entry (createThread().enter(), #5188) runs on --t-med / --ease-out with a 4px offset (chat-motion-m4454
 *   keeps its once-only, live-only behaviour).
 * - The jump-to-latest pill is always mounted: hidden, inert and out of the tab order while not needed, and idle too, so
 *   app.css's idle rule hides it on a tab without chat-motion.css (an old app.css after an upgrade); no style attribute
 *   (the CSP); its fade lives in chat-motion.css.
 * - The activity card's and the subagent row's chevrons turn on the tokens.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { installDom, settle } from "./helpers/mini-dom.js";
import { h, page, type AppPage } from "./helpers/app-harness.js";

const read = (...p: string[]) => readFileSync(join(process.cwd(), ...p), "utf8");
const tokens = read("src", "ui", "shared", "tokens.css"), motion = read("src", "ui", "shared", "chat-motion.css");
const rule = (css: string, sel: string) => new RegExp(`(^|\\n)${sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`).exec(css)?.[2] ?? "";

describe("#5500 the motion tokens", () => {
  it("keeps --t-fast, --t-med and --ease, and adds the exit, word, reveal and leave durations and the out/in eases", () => {
    const root = /:root \{[\s\S]*?\n\}/.exec(tokens)![0];
    for (const [name, value] of [["--t-fast", "120ms"], ["--t-med", "200ms"], ["--ease", "cubic-bezier(0.2, 0, 0, 1)"], ["--t-exit", "160ms"], ["--t-word", "300ms"],
      ["--t-reveal", "350ms"], ["--t-leave", "560ms"], ["--ease-out", "cubic-bezier(0.16, 1, 0.3, 1)"], ["--ease-in", "cubic-bezier(0.7, 0, 0.84, 0)"]]) {
      expect(root, name).toContain(`${name}: ${value};`);
    }
  });
  it("reduced motion zeroes every duration token", () => {
    const reduced = /@media \(prefers-reduced-motion: reduce\) \{\s*:root \{([^}]*)\}/.exec(tokens)![1];
    const durations = [...new Set([...tokens.matchAll(/(--t-[a-z]+):\s*\d+ms/g)].map((m) => m[1]))];
    expect(durations.sort()).toEqual(["--t-exit", "--t-fast", "--t-leave", "--t-med", "--t-reveal", "--t-word"]);
    for (const d of durations) expect(reduced, d).toContain(`${d}: 0ms;`);
  });
  it("the message entry reads --t-med and --ease-out and moves at most 4px", () => {
    const thread = read("src", "ui", "shared", "chat-thread.js");
    expect(thread).toContain('motionToken("--t-med", "200ms")');
    expect(thread).toContain('motionToken("--ease-out", "cubic-bezier(0.16, 1, 0.3, 1)")');
    expect(thread).toContain('{ transform: "translateY(4px)", opacity: 0 }');
    expect(thread).not.toMatch(/translateY\(6px\)|duration: 150/);
  });
});

describe("#5500 the chevrons turn on the tokens", () => {
  it("the activity card's two chevrons and the subagent row's ▸", () => {
    const app = read("src", "ui", "shared", "app.css"), sub = read("src", "ui", "shared", "subagent-row.css");
    const token = "transition: transform var(--t-fast, 120ms) var(--ease, cubic-bezier(0.2, 0, 0, 1));";
    expect(rule(app, ".act-block .act-chev")).toContain(token);
    expect(rule(app, ".act-block .log-chev")).toContain(token);
    expect(rule(sub, ".subagent-progress > summary::before")).toContain(token);
    expect(rule(sub, ".subagent-progress[open] > summary::before")).toContain("transform: rotate(90deg);");
  });
});

describe("#5500 the jump-to-latest pill fades instead of popping", () => {
  let panel: any, current: AppPage;
  beforeAll(async () => {
    const base = installDom({ storage: { agend_tour_done: "1" } });
    // @ts-expect-error — a JS module of the app, with no types
    panel = await import("../src/ui/panel-chat.js");
    const { appStore } = await import("/assets/app-store.js");
    panel.boot({ stream: { on() {} }, boot: {}, deps: { fetch: () => new Promise(() => {}) } });
    appStore.set({ ready: true, instances: [{ name: "w", status: "running" }] });
    base.restore();
    current = page({ url: "http://127.0.0.1:19280/ui/chat/w", storage: { agend_tour_done: "1", agend_lang: "en" } });
    panel.store.state.msgs.w = [{ boot: "b", id: 1, instance: "w", sender: "w", role: "agent", text: "hi", ts: new Date().toISOString() }];
  });
  afterAll(async () => { await current.unmount(); panel.forgetKeptThreads(); current.restore(); });

  it("at the bottom: mounted, hidden, inert, out of the tab order, and idle (app.css hides it without chat-motion.css)", async () => {
    await current.mount(h(panel.ChatPanel, { route: { instance: "w" }, navKey: "w" })); await settle();
    const pill = current.document.querySelector(".jump-dock .jump-latest") as any;
    expect(pill).not.toBeNull();
    expect([pill.classList.contains("is-hidden") && pill.classList.contains("is-idle"), pill.inert === true || pill.hasAttribute("inert"), pill.getAttribute("aria-hidden"), String(pill.getAttribute("tabindex") ?? pill.tabIndex)])
      .toEqual([true, true, "true", "-1"]);
    // An old app.css with no chat-motion.css (a tab kept across an upgrade): its idle rule alone keeps it unseen and untappable.
    const app = read("src", "ui", "shared", "app.css");
    expect(rule(app, ".jump-latest.is-idle:not(:focus-visible)")).toBe(" opacity: 0; pointer-events: none; ");
    expect(pill.hasAttribute("style"), "no style attribute (the CSP)").toBe(false);
  });

  it("the fade: out-eased in, in-eased out, a 4px rise, visibility held until the exit ends; reduced motion: none", () => {
    expect(rule(motion, ".jump-latest")).toMatch(/opacity var\(--t-med, 200ms\) var\(--ease-out, cubic-bezier\(0\.16, 1, 0\.3, 1\)\)/);
    const hidden = rule(motion, ".jump-latest.is-hidden");
    expect(hidden).toMatch(/opacity: 0; translate: 0 4px; visibility: hidden; pointer-events: none;/);
    expect(hidden).toMatch(/opacity var\(--t-exit, 160ms\) var\(--ease-in, cubic-bezier\(0\.7, 0, 0\.84, 0\)\)/);
    expect(hidden).toMatch(/visibility 0s linear var\(--t-exit, 160ms\)/);
    expect(motion).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\.jump-latest, \.jump-latest\.is-hidden \{ transition: none; translate: none; \}/);
    // Only opacity and the 4px translate move (never top/bottom/height): the pill floats in its 0 px dock.
    const pill = [...motion.matchAll(/\.jump-latest[^{]*\{[^}]*\}/g)].map(m => m[0]).join("\n");   // (#5501 adds other rules)
    expect(pill).toContain("transition:");
    expect(pill).not.toMatch(/transition:[^;]*(top|bottom|height|margin)/);
  });

  it("chat-motion.css is linked once by the chat and served as a public asset", async () => {
    expect(current.document.querySelectorAll('link[data-chat-motion-css="1"]').length).toBeLessThanOrEqual(1);
    panel.linkMotionCss(current.document); panel.linkMotionCss(current.document);
    expect(current.document.querySelectorAll('link[data-chat-motion-css="1"]').length).toBe(1);
    expect(read("src", "auth-api.ts")).toContain('"chat-motion.css": { file: join("shared", "chat-motion.css"), type: "text/css; charset=utf-8" },');
  });
});
