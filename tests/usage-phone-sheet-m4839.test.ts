/**
 * M-4839 (user 12-20): phone AI Subscription Usage sheet ("AI 訂閱用量").
 * - UsageDialog mounts inside .panel-head, so phone header tap rules inflated every row's ↻ (26→44 px) and ↑↓ (28→44 px),
 *   bloating compact rows (+20 px) and full cards (+34 px) and clipping the bottom MUSE card.
 * - Bar tracks at 0% blended into --surface with a stray min-width sliver, and rows with no reset time read as a blank hole.
 * - Folded one-line (.is-one) and pooled rows overrode font-size / column-gap, shifting the % and reset columns vs sibling rows.
 */
import { readFileSync } from "node:fs";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { page, settle, type AppPage } from "./helpers/app-harness.js";

const CSS = readFileSync(new URL("../src/ui/shared/app.css", import.meta.url), "utf8");

let usage: any, meter: any, htm: any, pg: AppPage | null = null;
beforeAll(async () => {
  const p0 = page({ storage: { agend_tour_done: "1" } });
  p0.document.documentElement.setAttribute("data-prefs", JSON.stringify({ rev: 1, values: {} }));
  usage = await import("/assets/usage-dialog.js");
  meter = await import("/assets/usage-meter.js");
  htm = await import("/assets/app-html.js");
  p0.restore();
});
afterEach(async () => {
  if (pg) { await pg.unmount(); pg.restore(); pg = null; }
});

describe("M-4839: phone usage sheet compact rows, 0% bar track, alignment & card clipping", () => {
  it("UsageDialog tags its dialog with cls='u-dlg' so phone sheet rules stay scoped", async () => {
    pg = page({ storage: { agend_tour_done: "1" } });
    (globalThis as any).fetch = async () => ({
      ok: true, status: 200, headers: { get: () => null },
      json: async () => ({ fetchedAt: new Date().toISOString(), providers: [] }),
    });
    await pg.mount(htm.html`<${usage.UsageDialog} owner="test" onClose=${() => {}} />`);
    await settle(10);
    const dlg = pg.root.querySelector("dialog");
    expect(dlg?.className).toContain("u-dlg");
    expect(dlg?.className).toContain("dlg-wide");
  });

  it("CompactMeter and UsageMetric mark 0% fills with data-zero and empty reset slots with data-empty without adding text nodes", async () => {
    pg = page({ storage: { agend_tour_done: "1" } });
    const H = 3_600_000;
    const soon = new Date(Date.now() + 3 * H).toISOString();
    const zeroNoReset = { type: "percent", label: "Session", used: 0, windowMs: 5 * H };
    const fullWithReset = { type: "percent", label: "Weekly", used: 100, windowMs: 168 * H, resetsAt: soon };
    await pg.mount(htm.html`<div>
      <${meter.CompactMeter} m=${zeroNoReset} />
      <${meter.CompactMeter} m=${fullWithReset} />
      <${usage.UsageMetric} m=${zeroNoReset} />
      <${usage.UsageMetric} m=${fullWithReset} />
    </div>`);
    await settle(10);

    const cms = [...pg.root.querySelectorAll(".u-cm")] as any[];
    expect(cms).toHaveLength(2);
    expect(cms[0].querySelector(".u-cm-fill").hasAttribute("data-zero")).toBe(true);
    expect(cms[0].querySelector(".u-cm-reset").hasAttribute("data-empty")).toBe(true);
    expect(cms[0].querySelector(".u-cm-reset").firstChild).toBeNull();
    expect(cms[1].querySelector(".u-cm-fill").hasAttribute("data-zero")).toBe(false);
    expect(cms[1].querySelector(".u-cm-reset").hasAttribute("data-empty")).toBe(false);
    expect(cms[1].querySelector(".u-cm-pct").textContent).toBe("100%");

    const fills = [...pg.root.querySelectorAll(".u-fill")] as any[];
    expect(fills).toHaveLength(2);
    expect(fills[0].hasAttribute("data-zero")).toBe(true);
    expect(fills[1].hasAttribute("data-zero")).toBe(false);
  });

  it("CSS keeps phone usage rows as compact as desktop while keeping tappable rows comfortable", () => {
    expect(CSS).toContain(".panel-head .u-dlg .icon-btn.u-account-refresh { min-width: 26px; min-height: 26px; }");
    expect(CSS).toContain(".panel-head .u-dlg .u-order .icon-btn { min-width: 28px; min-height: 28px; }");
    expect(CSS).toContain(".panel-head .u-dlg .u-cg-toggle { min-width: 0; min-height: 0; }");
    expect(CSS).toContain(".panel-head .u-dlg .btn-sm { min-height: 30px; }");
    expect(CSS).toMatch(/\.u-dlg \.dlg-body \{[^}]*padding: 0 var\(--s-3\) max\(var\(--s-4\), env\(safe-area-inset-bottom\)\);[^}]*min-height: 0;/);
    expect(CSS).toMatch(/@media \(pointer: coarse\) \{\s*\.u-crow\.is-one \{ min-height: var\(--tap\); \}/);
    // Full cards must not shrink/clip inside flex scroll containers (matches .u-cgroup).
    expect(CSS).toMatch(/\.u-provider \{ flex: none;/);
  });

  it("CSS draws a visible track at 0%, removes the 0% fill sliver, shows a quiet dash in empty reset slots, and aligns % and reset columns across all meter modes", () => {
    expect(CSS).toMatch(/\.u-cm-bar \{[^}]*background: color-mix\(in srgb, var\(--text\) 14%, var\(--surface-2\)\);/);
    expect(CSS).toMatch(/\.u-meter \{[^}]*background: color-mix\(in srgb, var\(--text\) 14%, var\(--surface-2\)\);/);
    expect(CSS).toContain(".u-fill[data-zero], .u-cm-fill[data-zero] { min-width: 0; }");
    expect(CSS).toMatch(/\.u-cm-reset\[data-empty\]::before \{ content: "—";/);
    expect(CSS).toContain(".u-cm { --u-cm-tag: 2.2em; }");
    expect(CSS).toContain(":lang(zh) .u-cm { --u-cm-tag: 2.6em; }");
    // Every meter shares var(--fs-sm) so narrow desktop rail is-one bars keep room without drifting columns.
    expect(CSS).toMatch(/\.u-cm \{[^}]*font-size: var\(--fs-sm\);/);
    expect(CSS).toContain("@media (hover: hover) { .u-crow:hover { background: var(--surface-2); } }");
    // No per-mode font-size or column-gap drift that shifts % and reset columns out of alignment.
    expect(CSS).not.toMatch(/\.u-crow\.is-one:has\(\.u-account-refresh\) > \.u-cm/);
    expect(CSS).not.toMatch(/\.u-crow\.is-pooled \.u-cm \{[^}]*column-gap:/);
  });
});
