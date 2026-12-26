/**
 * M-3842 / M-5666: disabled buttons stay readable. The capture checks on #4497 found them nearly unreadable on dark
 * (opacity 0.45), and #5996 found the 75% mix into --bg too pale in light mode (down to 2.93:1 on --surface-2).
 * The shared `.btn:disabled` now draws off buttons with plain `--text-3`, no fill and a dashed edge. This checks the
 * rule's shape, and that its text reaches WCAG AA (4.5:1) on the page (`--bg`), on a card (`--surface`) and on raised
 * rows (`--surface-2`) in every theme block and palette tokens.css defines.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SHARED = join(process.cwd(), "src", "ui", "shared");
const TOKENS = readFileSync(join(SHARED, "tokens.css"), "utf8");
const APP = readFileSync(join(SHARED, "app.css"), "utf8");

const hex = (h: string) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const lum = (rgb: number[]) => { const c = rgb.map(v => v / 255).map(x => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!; };
const contrast = (a: number[], b: number[]) => { const [x, y] = [lum(a), lum(b)]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
/** color-mix(in srgb, a 75%, b): the off button's text. */
const mix = (a: number[], b: number[], p = 0.75) => a.map((v, i) => v * p + b[i]! * (1 - p));

/** Every block in tokens.css that sets --text-3, --bg and --surface as #rrggbb. */
function themes(): Array<{ name: string; t: Record<string, string> }> {
  const out: Array<{ name: string; t: Record<string, string> }> = [];
  for (const m of TOKENS.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const t = Object.fromEntries([...m[2]!.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})\s*;/gi)].map(x => [x[1]!, x[2]!]));
    if (t["text-3"] && t["text-2"] && t.bg && t.surface) out.push({ name: m[1]!.trim().replace(/\s+/g, " ").slice(0, 80), t });
  }
  return out;
}

describe("M-3842: disabled buttons", () => {
  it("one shared rule: no opacity; muted text from the theme, no fill, a dashed edge; a ghost button keeps no edge", () => {
    const rule = APP.match(/\n\.btn:disabled \{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toContain("opacity: 1");
    expect(rule).toContain("color: var(--text-3)");
    expect(rule).toContain("background: transparent");
    expect(rule).toContain("border-style: dashed");
    // M-4819: the off button keeps the outline edge colour, dashed.
    expect(rule).toContain("border-color: color-mix(in srgb, var(--border-strong) 60%, var(--bg))");
    expect(APP.match(/\n\.btn \{([^}]*)\}/)?.[1] ?? "").toContain("border: 1px solid color-mix(in srgb, var(--border-strong) 60%, var(--bg))");
    expect(APP).toMatch(/\n\.btn-ghost:disabled \{ border-color: transparent; \}/);
    expect(APP).toMatch(/\n\.btn-send:disabled \{ background: var\(--surface-2\); color: var\(--text-3\); border-color: transparent; border-style: solid; \}/);
    expect(APP).not.toMatch(/\.btn(-[a-z]+)?:disabled \{[^}]*opacity: 0\./);           // no button faded by opacity
    expect(APP).not.toContain(".contact-grant-dialog .btn-primary:disabled");           // no per-page override left
    // No rule fades an off button that carries .btn: the chat's reply and poll buttons (.rb-btn) included (#4576 review).
    for (const m of APP.matchAll(/([^{}]*\.rb-btn[^{}]*:disabled[^{}]*)\{([^}]*)\}/g)) expect(m[2], m[1]!.trim()).not.toMatch(/opacity:\s*0?\.\d/);
    expect(APP).toMatch(/\.rb-btn\.chosen, \.rb-btn\.chosen:disabled \{[^}]*border-style: solid;/);          // the chosen answer keeps its solid green edge
    expect(APP).toMatch(/\n\.rb-row\.poll \.rb-btn:disabled:not\(\.chosen\) \{ color: var\(--text-2\); \}/);   // a closed poll's tallies stay readable
  });
  it("its text reaches WCAG AA (4.5:1) on the page, on a card, and on --surface-2 in every theme and palette", () => {
    const all = themes();
    expect(all.length).toBeGreaterThanOrEqual(10);                                        // dark, light ×2, four palettes × tones
    for (const { name, t } of all) {
      const off = hex(t["text-3"]!);
      expect(contrast(off, hex(t.bg!)), `${name} on --bg`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(off, hex(t.surface!)), `${name} on --surface`).toBeGreaterThanOrEqual(4.5);
      if (t["surface-2"]) expect(contrast(off, hex(t["surface-2"]!)), `${name} on --surface-2`).toBeGreaterThanOrEqual(4.5);
      // a closed poll's choices (--text-2, nothing faded) on the page and a card
      expect(contrast(hex(t["text-2"]!), hex(t.bg!)), `${name} poll on --bg`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(hex(t["text-2"]!), hex(t.surface!)), `${name} poll on --surface`).toBeGreaterThanOrEqual(4.5);
      if (t["surface-2"]) expect(contrast(hex(t["text-3"]!), hex(t["surface-2"]!)), `${name} Send's icon on --surface-2`).toBeGreaterThanOrEqual(4.5);
    }
  });
  it("M-4819: an outline button's edge (--border-strong 60% into the page) reaches about 2:1, well above --border", () => {
    let checked = 0;
    for (const m of TOKENS.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const t = Object.fromEntries([...m[2]!.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})\s*;/gi)].map(x => [x[1]!, x[2]!]));
      if (!(t.border && t["border-strong"] && t.bg && t.surface)) continue;
      const name = m[1]!.trim().replace(/\s+/g, " ").slice(0, 80), edge = mix(hex(t["border-strong"]!), hex(t.bg!), 0.6);
      expect(contrast(edge, hex(t.bg!)), `${name} edge on --bg`).toBeGreaterThanOrEqual(1.95);
      expect(contrast(edge, hex(t.surface!)), `${name} edge on --surface`).toBeGreaterThanOrEqual(1.8);
      expect(contrast(edge, hex(t.bg!)), `${name} edge vs --border`).toBeGreaterThan(contrast(hex(t.border!), hex(t.bg!)) + 0.4);
      checked++;
    }
    expect(checked).toBeGreaterThanOrEqual(10);
  });
  it("M-4820: no page pins its own outline edge back to --border (the task board's touch ring, the Orca card's Copy pills)", () => {
    const board = readFileSync(join(SHARED, "task-board.css"), "utf8"), hub = readFileSync(join(SHARED, "hub-ai-apps.css"), "utf8");
    const ring = board.match(/\.tb-view-actions \.btn\):not\(\.btn-primary, \.btn-ghost\) \{([^}]*)\}/)?.[1] ?? "";
    expect(ring).toContain("box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--border-strong) 60%, var(--bg))");
    expect(hub).not.toMatch(/\.hub-bridge-line \.hub-app-button \{[^}]*border-color/);
  });
  it("the style guide states the rule", () => {
    const guide = readFileSync(join(process.cwd(), "docs", "design", "ui-style-guide.md"), "utf8");
    expect(guide).toContain("**Disabled controls** (M-3842, M-5666)");
    expect(guide).toContain("at least 4.5:1 against the page, a card and `--surface-2`");
    expect(guide).toContain("**Outline button edge** (M-4819)");
    expect(guide).toContain("identified by its label, which meets 4.5:1");
  });
});
