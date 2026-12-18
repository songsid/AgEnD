/**
 * M-4794: the quick-replies fold button swapped between two characters, "›" closed and "⌄" open. They drew at different
 * sizes, weights and heights (the open one thin, small and below the circle's centre). And the line under it was 8px
 * shorter folded, because the chip list's 4px padding lives outside the 32px button, so the composer jumped on a toggle.
 * Now one SVG chevron, the accent colour in both states, rotated by CSS when open, centred in a round button; and the line
 * keeps the open list's height when folded. The real heights are measured in the PR's captures.
 */
import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { fire, settle } from "./helpers/mini-dom.js";
import type { AppPage } from "./helpers/app-harness.js";

const css = readFileSync("src/ui/shared/app.css", "utf8");
let page: AppPage | null = null;
afterEach(async () => { if (page) { await page.unmount(); page.restore(); page = null; } vi.unstubAllGlobals(); });

async function mount() {
  vi.resetModules();
  const { h, page: create } = await import("./helpers/app-harness.js");
  const made = create();
  page = made;
  const view = { rev: 1, values: { "chat.quickReplies": { "team:ops": ["first", "second"] } } };
  made.document.documentElement.setAttribute("data-prefs", JSON.stringify(view));
  vi.stubGlobal("fetch", async () => ({ ok: true, json: async () => view }));
  const ui = await import("/ui/js/quick-replies.js" as string);
  function View() {
    const data = ui.useReplyLists();
    return h(ui.QuickReplies, { lists: data, scope: ui.replyKey(data, "a", ["ops"]), store: { sendQuickReply: vi.fn() }, target: "a", insert: vi.fn(), draft: "" });
  }
  await made.mount(h(View, {}));
  return { fold: () => made.root.querySelector(".qr-fold") };
}

it("the fold button draws the same chevron open and closed; only aria-expanded (and so the CSS rotation) changes", async () => {
  const { fold } = await mount();
  const first = fold().getAttribute("aria-expanded");
  const icon = () => fold().querySelector("svg.qr-fold-icon")?.outerHTML;
  const before = icon();
  expect(before).toContain('d="M6 3.5 10.5 8 6 12.5"');
  expect(fold().textContent.trim()).toBe("");                   // no text glyph at all, so no font fallback
  fire(fold(), "click");
  await settle();
  expect(fold().getAttribute("aria-expanded")).toBe(first === "true" ? "false" : "true");
  expect(icon()).toBe(before);
});

it("the chevron rotates a quarter turn open, is centred in a round button and uses the accent colour in both states", () => {
  expect(css).toContain('.qr-fold[aria-expanded="true"] .qr-fold-icon { transform: rotate(90deg); }');
  expect(css).toContain(".qr .qr-fold { display: inline-flex; align-items: center; justify-content: center; padding: 0; width: var(--qr-btn); height: var(--qr-btn); }");
  expect(css).toContain(".qr .qr-add, .qr .qr-fold { color: var(--accent); }");
  expect(css).toContain("@media (prefers-reduced-motion: reduce) { .qr-fold-icon { transition: none; } }");
});

it("the line keeps the open list's height when folded, at both button sizes", () => {
  expect(css).toContain(".qr { --qr-btn: 32px;");
  expect(css).toContain(".qr button { flex: none; background: var(--surface); color: var(--text); border: 0; border-radius: var(--r-full); padding: 4px 12px; min-height: var(--qr-btn);");
  expect(css).toContain(".qr-list { overflow-x: auto; padding: 4px; }");
  expect(css).toContain(".qr-line { min-height: calc(var(--qr-btn) + 8px); }");
  expect(css).toMatch(/@media \(max-width: 899px\), \(pointer: coarse\) \{\n {2}\.qr \{ --qr-btn: 44px; \}/);
});
