/**
 * M-4804 (the user, 12-19): on a phone the drawer's filter block (the field, 狀態 / CLI, the count) sits at the bottom, as
 * on a desk; the agents start at the top under the two tiles. With the keyboard up the drawer is the visible view, so the
 * field stays above the keyboard; on a short view (the keyboard up makes most phones one) the whole drawer scrolls and
 * the filter stays at its bottom. The desk's sidebar is not touched; #5515's alignment of the tiles holds.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const css = readFileSync(join(process.cwd(), "src", "ui", "shared", "app.css"), "utf8");
const rule = (sel: string, from = css) => new RegExp(`(^|\\n)\\s*${sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`).exec(from)?.[2] ?? "";
const order = (sel: string) => Number(/order: (-?\d+)/.exec(rule(sel))?.[1]);

describe("M-4804 the phone drawer's filter at the bottom", () => {
  it("the order: head, tiles, the agents, then the filter, then the foot", () => {
    expect([order(".sidebar.fleet-side .side-head"), order(".sidebar.fleet-side .side-nav > .side-row"), order(".sidebar.fleet-side #instanceList"),
      order(".sidebar.fleet-side .side-foot")]).toEqual([0, 2, 3, 5]);
    expect(rule(".sidebar.fleet-side .v-filter")).toMatch(/order: 4; position: relative; padding: var\(--s-2\) var\(--drawer-gutter, var\(--s-3\)\); border: 0; border-top: 1px solid var\(--border\);/);
  });
  it("a short view scrolls the whole drawer with the filter held at its bottom; the keyboard up makes the drawer the visible view", () => {
    const short = /@media \(max-height: 500px\) \{([\s\S]*?)\n  \}/.exec(css.slice(css.indexOf("M-4804")))![1];
    expect(short).toContain(".sidebar.fleet-side .v-filter { position: sticky; bottom: 0; z-index: 2; background: var(--bg-sidebar); }");
    expect(rule(".kb-open .sidebar.fleet-side")).toBe(" bottom: auto; height: var(--view-h, 100dvh); padding-bottom: 0; ");
  });
  it("#5515 holds: beside its own + the filter row and the tiles end var(--s-2) from the edge; the desk's filter stays sticky at the list's bottom", () => {
    expect(rule(".sidebar.fleet-side:has(.v-filter-new) .v-filter")).toContain("padding-right: var(--s-2);");
    // M-4827 (Art): in the full drawer the filter row, the tiles and the account row all end at the footer's inset
    // (var(--drawer-gutter), var(--s-4) there): the tiles keep their own var(--s-4), no override; the narrow drawer keeps var(--s-2).
    expect(rule(".sidebar.fleet-side:not(.drawer-narrow):has(.v-filter-new) .v-filter")).toContain("padding-right: var(--drawer-gutter);");
    expect(rule(".sidebar.fleet-side:not(.drawer-narrow):has(.v-filter-new) .side-nav:has(.side-overview)")).toBe("");
    expect(css).toContain("\n  .v-filter { position: sticky; bottom: 0; z-index: 2; background: var(--bg-sidebar); }");   // the desk's, unchanged
    // M-4827 (agy review): no top-level .v-filter rule after it may set a position (the same weight would undo sticky).
    const sticky = css.indexOf("\n  .v-filter { position: sticky; bottom: 0;");
    const later = [...css.slice(sticky).matchAll(/\n\.v-filter \{([^}]*)\}/g)].map(m => m[1]);
    expect(later.filter(d => /position:/.test(d)), "a later top-level .v-filter rule sets position").toEqual([]);
  });
});
