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
  it("capped at 45% of the visible view (the keyboard's --view-h; 45vh where dvh is unknown), scrolling on their own", () => {
    const capped = rules(".prompts").find(l => l.includes("max-height"))!;
    expect(capped, "a capped .prompts rule").toBeTruthy();
    expect(capped).toContain("max-height: 45vh; max-height: calc(var(--view-h, 100dvh) * 0.45);");
    expect(capped).toContain("overflow-y: auto;");
    expect(capped).toContain("overscroll-behavior: contain;");
  });
  it("a card keeps its height: the list scrolls, a card is never squashed", () => {
    expect(css).toContain(".prompts > .prompt { flex-shrink: 0; }");
  });
});
