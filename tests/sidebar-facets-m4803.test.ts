/**
 * M-4803 (the user, phone, 12-19): under the sidebar filter, 「狀態」 sat left, 「CLI」 alone near the middle and the count far
 * right; the Fleet drawer's two overview tiles ended short of the filter row.
 * - #5447 gave every facet `flex: 1`: two facets split the row, so the second started at its middle. Each facet is as wide
 *   as its header now, the two sit together (a small gap), and the count or Clear keeps the right end.
 * - #5228 gave the tiles var(--s-4) on both sides while the filter row beside its + ends var(--s-2) from the edge (M-3217):
 *   with that +, the tiles end there too.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const css = readFileSync(join(process.cwd(), "src", "ui", "shared", "app.css"), "utf8");
const rule = (sel: string) => new RegExp(`(^|\\n)\\s*${sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`).exec(css)?.[2] ?? "";

describe("M-4803 the sidebar filter row", () => {
  // M-4827 replaced the facet row (狀態 and CLI moved into one filter menu): tests/sidebar-bottom-m4827.test.ts.
  it("with the filter's own + beside the field, the Fleet drawer's overview tiles end where the filter row does", () => {
    expect(rule(".sidebar.fleet-side:has(.v-filter-new) .v-filter")).toContain("padding-right: var(--s-2);");
    // M-4827 (Art): in the full drawer the filter row, the tiles and the account row all end at the footer's inset
    // (var(--drawer-gutter), var(--s-4) there): the tiles keep their own var(--s-4), no override; the narrow drawer keeps var(--s-2).
    expect(rule(".sidebar.fleet-side:not(.drawer-narrow):has(.v-filter-new) .v-filter")).toContain("padding-right: var(--drawer-gutter);");
    expect(rule(".sidebar.fleet-side:not(.drawer-narrow):has(.v-filter-new) .side-nav:has(.side-overview)")).toBe("");
  });
});
