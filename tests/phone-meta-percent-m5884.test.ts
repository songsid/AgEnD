/**
 * M-5884: a phone's line above the box never cuts the context's percentage. Its words are parts of their own, so the style sheet can let them go whole,
 * one after the other; all of them stay in the page. Where they go is the browser's to work out: measured there (the PR), not here.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, expect, it } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire, installDom } from "./helpers/mini-dom.js";

const css = readFileSync(join(import.meta.dirname, "..", "src/ui/shared/chat-work-bar.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const answer = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "{}" }), calls: string[] = [];
let p: AppPage | null = null, chat: any;
beforeAll(async () => {
  // @ts-expect-error -- a JS module of the app, with no types
  await import("../src/ui/chat-render.js");
  const dom = installDom({ storage: { agend_tour_done: "1" } }); (globalThis as any).fetch = answer;
  // @ts-expect-error -- a JS module of the app, with no types
  chat = await import("../src/ui/panel-chat.js");
  chat.boot({ stream: { on() {} }, boot: null, deps: { fetch: (path: string) => { calls.push(path); return new Promise(() => {}); } } }); dom.restore();
});
afterEach(async () => { await p?.unmount(); (await import("/assets/app-i18n.js")).setLang("en", { store: false }); p?.restore(); p = null; calls.length = 0; });
const line = async (inst: Record<string, unknown>, lang = "en") => {
  p = page({ url: `http://127.0.0.1:19280/ui/chat/dev-${lang.toLowerCase()}`, storage: { agend_tour_done: "1" }, matchNarrow: true }); (globalThis as any).fetch = answer; (await import("/assets/app-i18n.js")).setLang(lang, { store: false });
  const { startRouter } = await import("/assets/app-nav.js"), { applyStatus } = await import("/assets/app-store.js"), { Shell } = await import("/assets/app-shell.js");
  startRouter(p.window); applyStatus({ instances: [{ name: `dev-${lang.toLowerCase()}`, status: "running", backend: "claude-code", model: "opus", effort: "high", context_pct: 72, ...inst }] });
  await p.mount(h(Shell, { panels: new Map([["chat", { load: async () => chat.ChatPanel }]]), onNewInstance() {} })); await settle(8);
  return (sel: string) => p!.root.querySelector(`.p-chat ${sel}`) as any;
};
const parts = (el: any) => [...el.children].map((c: any) => c.textContent);

it("working: the word, the time and the percentage are three parts, in reading order, the separator with the part before it", async () => {
  const $ = await line({ execution_state: "working" }), fit = $(".chat-meta-doing .chat-meta-fit"), said = parts(fit);
  expect(said.at(-1)).toBe("72%"); expect(said[0]).toMatch(/^Working( · | )$/); expect(said.join("")).toMatch(/^Working( \d+:\d\d)? · 72%$/);
});
it.each([["stuck", /^Looks stuck/], ["idle", /^Opus · high$/]])("%s: the text may be cut, the percentage is beside it, not in it", async (execution_state, text) => {
  const $ = await line({ execution_state }), [cut, pct, ...rest] = parts($(".chat-meta-left .chat-meta-text"));
  expect(cut).toMatch(text); expect(cut).not.toContain("%"); expect(pct).toBe(" · 72%"); expect(rest).toEqual([]); expect($(".chat-meta-doing")).toBeNull();
});
it("no percentage known: no empty part, no separator left over", async () => {
  const $ = await line({ execution_state: "working", context_pct: null }); expect($(".chat-meta-fit").textContent).toMatch(/^Working( \d+:\d\d)?$/);
});
it.each([["en", "Stop", " reply"], ["zh-TW", "停止", "回覆"]])("Stop is a word and its rest (%s), and still stops", async (lang, word, rest) => {
  const $ = await line({ execution_state: "working" }, lang), stop = $(".chat-meta-stop"); expect(parts(stop)).toEqual([word, rest]);
  fire(stop, "click"); await settle(4); expect(calls).toContain(`/ui/cancel/dev-${lang.toLowerCase()}`);
});
it("the style sheet: the percentage is placed first and never shrinks; words that go are cut away whole, not taken out of the page", () => {
  const rule = (sel: string) => { const i = css.indexOf(`  ${sel} {`); expect(i, sel).toBeGreaterThan(-1); return css.slice(i, css.indexOf("}", i)); };
  expect(rule(".chat-meta-doing")).toContain("grid-template-columns: auto minmax(5ch, max-content);"); expect(rule(".chat-meta-text")).toContain("grid-template-columns: minmax(0, max-content) auto;");
  expect(rule(".chat-meta-fit")).toMatch(/flex-flow: row-reverse wrap; justify-content: flex-end;[^}]*height: var\(--lh-xs\)[^}]*overflow: hidden/);
  expect(rule(".work-line > .chat-meta")).toContain("min-width: min-content;");
  // Measured at 320 px in English with the pill and Stop: 8 px gaps put "Not verified" 5 px past the screen.
  expect(css).toMatch(/\.work-line:has\(> \.subagent-progress\) > \.chat-meta \{ gap: var\(--s-1\); padding-inline-start: 0; \}/); expect(css).toMatch(/\.work-line:has\(> \.subagent-progress\) \.chat-meta-right \{ gap: var\(--s-1\); \}/);
  // "Not verified ·" may go only where Authorize stays, in its amber (the leader's condition): no rule cuts it anywhere else, and the button never shrinks away.
  const lets = [...css.matchAll(/([^{}]+)\{[^{}]*\}/g)].flatMap(([, sel]) => sel!.split(",")).filter((sel) => /webauth-row/.test(sel) && /> \.note/.test(sel) && !/pending/.test(sel)); expect(lets.length).toBeGreaterThan(0);
  for (const sel of lets) expect(sel, sel.trim()).toContain(":has(> .webauth-ask)"); expect(rule(".chat-meta-right .webauth-row :is(button, a)")).toMatch(/min-width: var\(--tap\);[^}]*color: var\(--warn\)/);
  for (const [, sel, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) if (/chat-meta-(more|fit|cut|text)/.test(sel!)) expect(body, sel!.trim()).not.toMatch(/display:\s*none|visibility:\s*hidden/);
});
