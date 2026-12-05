/**
 * M-4171: on a phone the sidebar is a drawer. Closing it hides it at once (`visibility: hidden`) while its transform slides
 * it out. A row's ⋯ menu (`.v-li > .inst-row-menu`, which is also an `.inst-workspace`), the workspace button on a hovered
 * or focused row and the favourite star said `visibility: visible`, which a hidden parent cannot override: those buttons
 * stayed drawn and slid across the page as faint "•••" marks, and stayed in the tab order. They now say `inherit`, so
 * they show where their row shows: always on an open drawer or a desk sidebar, never on a closed drawer.
 *
 * The browser rule is the CSS cascade, so this pins it at the source: no sidebar-row rule may set `visibility: visible`.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const UI = join(__dirname, "..", "src", "ui");
const cssFiles = (dir: string): string[] => readdirSync(dir, { withFileTypes: true })
  .flatMap((e) => e.isDirectory() ? cssFiles(join(dir, e.name)) : e.name.endsWith(".css") ? [join(dir, e.name)] : []);
/** Every rule's selector and declarations, @media blocks included (their inner rules are matched as plain rules). */
const rules = (css: string) => [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .map((m) => ({ selector: m[1].trim(), decls: m[2].trim() }));
const all = cssFiles(UI).flatMap((f) => rules(readFileSync(f, "utf8")).map((r) => ({ ...r, file: f.slice(UI.length + 1) })));
const app = rules(readFileSync(join(UI, "shared", "app.css"), "utf8"));
const decl = (selector: string) => app.find((r) => r.selector === selector)?.decls ?? null;

// A selector piece that reaches inside a sidebar row: the drawer's own rule (`.sb-open .sidebar`) is not one.
const ROW = /\.(v-li|inst-row-menu|inst-workspace|inst-star)\b|\.sidebar\b.*\s\S/;

describe("M-4171: a closed drawer hides its rows' buttons", () => {
  it("no sidebar-row rule forces visibility: visible (a closed drawer's hidden would not reach it)", () => {
    const offenders = all.filter((r) => /(^|;)\s*visibility:\s*visible\b/.test(r.decls)
      && r.selector.split(",").some((piece) => ROW.test(piece.trim())));
    expect(offenders.map((r) => `${r.file}: ${r.selector}`)).toEqual([]);
  });

  it("the row menu, the hovered row's workspace button and the star inherit their row's visibility", () => {
    expect(decl(".v-li > .inst-row-menu")).toContain("visibility: inherit;");
    expect(decl(".v-li:hover > .inst-workspace, .v-li:focus-within > .inst-workspace")).toBe("visibility: inherit;");
    expect(decl(".inst-nav:not(.fav-editing) .v-li:hover .inst-star, .inst-nav:not(.fav-editing) .v-li:focus-within .inst-star")).toBe("visibility: inherit;");
    // At rest a row's workspace button is still hidden until hover or focus, and the drawer still hides as it closes.
    expect(decl(".v-li > .inst-workspace")).toContain("visibility: hidden;");
    expect(decl(".sb-open .sidebar")).toContain("visibility: visible;");
  });
});
