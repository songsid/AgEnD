/**
 * M-4764 (the user 12-18, a phone): a long chat prompt — the Hub sharing-policy offer, its message and two levels each
 * with an example and what it holds back — sits in the composer's dock (panel-chat.js: <Prompts> inside .dock), outside
 * the thread's scroller. With no cap it took most of the screen, and a swipe on it moved nothing (the dock does not
 * scroll), most of all with the keyboard up (the view ~480 px). The prompts now take at most 45% of the visible view and
 * scroll on their own, never handing the swipe to the page; a card keeps its height (the list scrolls, nothing is cut).
 * Isolation: reads the stylesheet and the chat panel's source only (the real app at 390 px is the capture on the card).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("../src/ui/shared/app.css", import.meta.url), "utf8");
const chat = readFileSync(new URL("../src/ui/panel-chat.js", import.meta.url), "utf8");
const rules = (sel: string) => css.split("\n").filter(l => l.startsWith(`${sel} {`));

describe("M-4764: chat prompts never trap the screen", () => {
  it("the prompts sit in the dock, outside the thread's scroller (why they need their own scroll)", () => {
    expect(chat).toMatch(/class="dock"><div class="dock-col">[\s\S]{0,400}<\$\{Prompts\} name=\$\{name\} \/>/);
  });
  it("capped at 45% of the visible view, scrolling on their own: a valid vh base, the dvh version only where dvh exists", () => {
    const capped = rules(".prompts").find(l => l.includes("max-height"))!;
    expect(capped, "a capped .prompts rule").toBeTruthy();
    // #5476 review (Prism P3): the base must be valid everywhere — a var() line with an unknown unit would leave none.
    expect(capped).toContain("max-height: calc(var(--view-h, 100vh) * 0.45);");
    expect(capped).not.toContain("dvh");
    expect(capped).toContain("overflow-y: auto;");
    expect(capped).toContain("overscroll-behavior: contain;");
    expect(css).toContain("@supports (height: 100dvh) { .prompts { max-height: calc(var(--view-h, 100dvh) * 0.45); } }");
  });
  it("keyboard up with a prompt: the prompts and the box share the view (30% and 20%, the box never under one line)", () => {
    // #5476 review (Prism P2): alone, 45% + the box's view − 300px (180 of 480 px) left the thread nothing.
    expect(css).toContain(".shell.kb-open .prompts { max-height: calc(var(--view-h, 100vh) * 0.3); }");
    expect(css).toContain(".shell.kb-open .dock-col:has(> .prompts) .composer textarea { max-height: max(48px, calc(var(--view-h, 100vh) * 0.2)); }");
    // The box rule without a prompt stays as it was (M-4055).
    expect(css).toContain(".shell.kb-open .composer textarea { max-height: min(240px, max(48px, calc(var(--view-h, 100dvh) - 300px))); }");
    // :has(> .prompts) needs the prompts as the dock column's own child.
    expect(chat).toMatch(/<div class="dock-col">\s*<\$\{Prompts\} name=\$\{name\} \/>/);
  });
  it("a card keeps its height: the list scrolls, a card is never squashed", () => {
    expect(css).toContain(".prompts > .prompt { flex-shrink: 0; }");
  });
});
