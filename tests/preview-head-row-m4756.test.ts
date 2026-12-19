/**
 * M-4756 (the user 12-18): the HTML preview header staggered — the toolbar wrapped to two rows inside the title row, so
 * the title, Pages (3) and ✕ were centred against both (three baselines) and ⋯ sat alone on a row. The toolbar now never
 * wraps inside the title row: it shares that row only when all of it fits (preview-panel.js measures it and sets
 * data-stack on the head otherwise), and always takes its own row below 960px, the width the secondary actions fold
 * into ⋯ at. The effort chip opens a list as its neighbours do, and now shows their ▾.
 * Isolation: reads the sources only (the measure needs a browser: the capture evidence is on #M-4756).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("../src/ui/shared/app.css", import.meta.url), "utf8");
const js = readFileSync(new URL("../src/ui/shared/preview-panel.js", import.meta.url), "utf8");

describe("M-4756: the HTML preview header keeps one aligned row, or gives the toolbar its own", () => {
  it("the toolbar never wraps inside the title row", () => {
    expect(css).toContain(".pv-html-head > .pv-panel-bar { min-width: 0; padding: 0; flex-wrap: nowrap; }");
  });
  it("measured not to fit: its own full row under the title, ⋯ at the row's end, its gap unchanged (no flip-flop)", () => {
    expect(css).toContain(".pv-html-head[data-stack] { flex-wrap: wrap; row-gap: var(--s-2); }");
    const bar = css.split("\n").find(l => l.startsWith(".pv-html-head[data-stack] > .pv-panel-bar {"))!;
    expect(bar).toContain("order: 1; flex: 1 0 100%; flex-wrap: wrap;");
    expect(bar).not.toMatch(/gap:/);
    expect(css).toContain(".pv-html-head[data-stack] > .pv-panel-bar > .pv-toolbar-more { margin-inline-start: auto; }");
  });
  it("below the fold width (960px, as preview-panel.js) it always has its own row", () => {
    expect(js).toMatch(/size > 0 && size < 960/);
    expect(css).toMatch(/@container \(max-width: 959px\) \{\n  \.pv-html-head \{ flex-wrap: wrap;/);
    expect(css).not.toContain("@container (max-width: 759px) {\n  .pv-html-head");
  });
  it("the measure: the toolbar's own controls against the head less the title's minimum and the other buttons; safe without a browser", () => {
    expect(js).toContain('head.toggleAttribute("data-stack", !toolbarFits(head, el, TITLE_RESERVE_REM * rem));');
    expect(js).toMatch(/typeof ResizeObserver !== "function"\s*\|\| typeof globalThis\.getComputedStyle !== "function"\) return undefined;/);
    expect(js).toMatch(/function toolbarFits\(head, bar, titleReserve\) \{[\s\S]*?pv-panel-title"\) \? titleReserve :[\s\S]*?\n\}/);
    expect(css, "a stacked head keeps the title's 10rem: the measure reserves exactly that").not.toMatch(/\[data-stack\] > \.pv-panel-title/);
  });
});

describe("M-4756: the effort chip shows its ▾ as the backend and model chips do", () => {
  it("the chip's text ends in ▾", () => {
    const chat = readFileSync(new URL("../src/ui/panel-chat.js", import.meta.url), "utf8");
    expect(chat).toContain('onClick=${() => pick("effort")}>${effortChip(inst)} ▾</button>');
  });
});
