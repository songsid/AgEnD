/**
 * M-5898 (the phone walk M-5874): with the 45% limit (M-4764) a question card's last answer sat below the card's edge on a
 * small phone, with nothing pointing to it. Now what is asked scrolls inside the card, and its answers stay under it.
 * mini-dom has no layout: the sizes here are set by the test. The real page at 320-390 px is measured in a browser (the card).
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import "/assets/chat-strings.js";
import { PromptCard } from "/ui/js/prompt-card.js";
import { remoteCardPrompt } from "../src/remote-card-prompt.js";
import { setLocale } from "../src/locale.js";

const css = readFileSync(new URL("../src/ui/shared/app.css", import.meta.url), "utf8");
const watchers: Array<{ run: () => void; els: any[]; on: boolean }> = [];
class Watch { me: (typeof watchers)[number]; constructor(run: () => void) { this.me = { run, els: [], on: true }; watchers.push(this.me); } observe(el: any) { this.me.els.push(el); } disconnect() { this.me.on = false; } }
/** The browser says `el` has a new size: everyone who watches it measures again. */
const resized = async (el: any) => { for (const w of watchers) if (w.on && w.els.includes(el)) w.run(); await settle(); };
const g = globalThis as any, had = g.ResizeObserver;
const pages: AppPage[] = [];
afterEach(async () => { for (const p of pages.splice(0)) { await p.unmount(); p.restore(); } watchers.length = 0; g.ResizeObserver = had; });

const prompt = (over: object = {}) => ({ nonce: "n", text: "Execute `npm run deploy`", links: [], expiresAt: Date.now() + 60_000, actions: [
  { id: "a", label: "1. Allow once" }, { id: "b", label: "2. Deny" }, { id: "t", label: "Type an answer", input: true }], ...over });
async function card(p: object = prompt()) {
  g.ResizeObserver = Watch;
  const pg = page(); pages.push(pg);
  const draw = (x: object) => pg.mount(h("div", { class: "prompts" }, h(PromptCard, { prompt: x, answer() {} })));
  await draw(p);
  return { pg, draw, q: pg.root.querySelector(".prompt-q") };
}
const size = (el: any, all: number, seen: number, top = 0) => { el.scrollHeight = all; el.clientHeight = seen; el.scrollTop = top; };

describe("M-5898: a question card's answers stay in view", () => {
  it("what is asked is one box; the answers and the typed answer are outside it", async () => {
    const { pg, q } = await card(), el = pg.root.querySelector(".prompt");
    expect(q.parentNode).toBe(el);
    expect(q.textContent).toContain("Execute `npm run deploy`"); expect(q.querySelector("time")).toBeTruthy();
    expect(q.querySelectorAll("button, input")).toHaveLength(0);
    expect(el.querySelectorAll(".acts button")).toHaveLength(2); expect(el.querySelector(".prompt-text input")).toBeTruthy();
  });
  it("a long question fades at its end until it is read, and the Tab key stops on it", async () => {
    const { q } = await card(), resize = () => resized(q);
    expect([q.hasAttribute("data-more-below"), q.hasAttribute("tabindex")], "it fits").toEqual([false, false]);
    size(q, 200, 80); await resize();                                   // the keyboard opened: less room, the same card
    expect([q.hasAttribute("data-more-below"), q.getAttribute("tabindex")]).toEqual([true, "0"]);
    q.scrollTop = 120; fire(q, "scroll"); await settle();
    expect([q.hasAttribute("data-more-below"), q.getAttribute("tabindex")], "read to its end").toEqual([false, "0"]);
    size(q, 200, 200); await resize();
    expect([q.hasAttribute("data-more-below"), q.hasAttribute("tabindex")], "it fits again").toEqual([false, false]);
  });
  it("where even the answers don't fit, the card's own end fades; its buttons are the Tab key's stops", async () => {
    const { pg, draw } = await card(), el = pg.root.querySelector(".prompt");
    size(el, 300, 200); await draw(prompt());
    expect([el.hasAttribute("data-more-below"), el.hasAttribute("tabindex")]).toEqual([true, false]);
    el.scrollTop = 100; fire(el, "scroll"); await settle(); expect(el.hasAttribute("data-more-below")).toBe(false);
  });
  /** A question longer than its room: 200 of 80. */
  const long = async () => {
    const c = await card(), more = () => c.pg.root.querySelector(".prompt-more"), box = c.pg.root.querySelector(".prompt");
    size(c.q, 200, 80, 30); await resized(c.q);
    return { ...c, more, box, open: () => c.q.classList.contains("open"), key: async (key: string) => { fire(c.q, "keydown", { key }); await settle(); } };
  };
  it("all of it is one press away: \"Show more\" opens it where it was read to, \"Show less\" folds it back", async () => {
    const c = await long();
    expect([c.more().textContent, c.more().getAttribute("aria-expanded"), c.more().tagName]).toEqual(["Show more", "false", "BUTTON"]);
    fire(c.more(), "click"); size(c.q, 200, 200); await resized(c.q);
    expect([c.open(), c.more().textContent, c.more().getAttribute("aria-expanded"), c.box.scrollTop]).toEqual([true, "Show less", "true", 30]);
    fire(c.more(), "click"); size(c.q, 200, 80); await resized(c.q);
    expect([c.open(), c.more().textContent, c.box.scrollTop]).toEqual([false, "Show more", 0]);
  });
  it("a tap on the words does the same, and so do Enter and Space; a link in them, or words being selected, don't", async () => {
    const c = await long(), words = c.q.querySelector(".txt");
    fire(words, "click"); await settle(); expect(c.open()).toBe(true);
    fire(words, "click"); await settle(); expect(c.open()).toBe(false);
    await c.key("Enter"); expect(c.open()).toBe(true); await c.key(" "); expect(c.open()).toBe(false); await c.key("a"); expect(c.open()).toBe(false);
    const had = g.getSelection; g.getSelection = () => "npm run";
    try { fire(words, "click"); await settle(); expect(c.open()).toBe(false); } finally { g.getSelection = had; }
    await c.draw(prompt({ text: "See the docs", links: [{ offset: 8, length: 4, url: "/ui/chat/docs" }] })); await resized(c.q);
    fire(c.q.querySelector("a.st-link"), "click"); await settle(); expect(c.open()).toBe(false);
  });
  it("a question that fits has no \"Show more\", and a tap on it does nothing", async () => {
    const { pg, q } = await card(); fire(q.querySelector(".txt"), "click"); await settle();
    expect(pg.root.querySelector(".prompt-more")).toBeNull(); expect(q.classList.contains("open")).toBe(false);
  });
  it("a swipe goes on from the question to the card to the list; only a lone card keeps it, or its question while the card doesn't scroll", async () => {
    // The swipes themselves, with two cards in a real browser: scripts/manual/smoke/smoke-prompt-swipe-m5898.mts (CI's UI gate).
    const keep = css.split("\n").filter((l) => /^\.prompts\b/.test(l) && l.includes("overscroll-behavior"));
    expect(keep.map((l) => l.slice(0, l.indexOf(" {")))).toEqual([".prompts", ".prompts > .prompt:only-child, .prompts > .prompt:only-child:not([data-scrolls]) > .prompt-q"]);
    const { pg, q } = await card(), box = pg.root.querySelector(".prompt");
    expect(box.hasAttribute("data-scrolls")).toBe(false);
    size(box, 260, 180); await resized(q); await resized(box); expect(box.hasAttribute("data-scrolls")).toBe(true);
    size(box, 180, 180); await resized(box); expect(box.hasAttribute("data-scrolls")).toBe(false);
  });
  it("new words in the same card are measured again; a card that goes stops watching", async () => {
    const { pg, draw, q } = await card();
    size(q, 300, 80); await draw(prompt({ text: "A much longer question" }));
    expect(q.hasAttribute("data-more-below")).toBe(true); expect(q.style["--prompt-q-all"]).toBe("300px");
    await pg.unmount(); expect(watchers.some((w) => w.on)).toBe(false);
  });
  it("on the dashboard a permission's first line is short, so the command shows on a narrow phone; Discord and Telegram keep theirs", () => {
    const ask = { kind: "question", identity: "q", title: "Permission", question: "Execute `npm run deploy`", page: "options", options: [{ n: 1, title: "Allow once", recommended: false, description: null }],
      freeText: false, cursor: null, typed: null, rowWidth: 0, noSkip: true, webOnly: true, acpPermission: true } as any;
    const first = (locale: "en" | "zh-TW") => { setLocale(locale); const p = remoteCardPrompt("w", ask, "API gateway"); return [p.webMessage!.split("\n")[0], p.message.split("\n")[0]]; };
    try {
      expect(first("en")).toEqual(["🔐 API gateway wants to run a tool:", "🔐 w asks for permission to run a tool:"]);
      expect(first("zh-TW")).toEqual(["🔐 API gateway 要求執行工具：", "🔐 w 要求權限執行工具："]);
    } finally { setLocale("en"); }
  });
  it("the card is at most the list's height, and only the question in it gives way", () => {
    expect(css).toContain(".prompts > .prompt { display: flex; flex-direction: column; max-height: inherit; overflow-y: auto; }");
    expect(css).toContain(".prompts > .prompt > * { flex: none; }");
    expect(css).toContain(".prompts > .prompt > .prompt-q { flex: 0 1 auto; min-height: min(3lh, var(--prompt-q-all, 0px)); overflow-y: auto; }");
    expect(css).toMatch(/\.prompts > \.prompt > \.prompt-q\[data-more-below\] \{[^}]*[^-]mask-image: linear-gradient/);
    expect(css).toMatch(/\.prompts > \.prompt\[data-more-below\] \{[^}]*[^-]mask-image: linear-gradient/);
    expect(css).toContain(".prompts > .prompt > .prompt-q.open { flex: none; }");
  });
});
