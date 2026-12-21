/**
 * M-4827 (the user's plan A, 12-19). On a phone: 「› 狀態」「› CLI」 and "89 / 89" sat on a row of their own; the sort
 * panel opened DOWNWARD at full width from the drawer's bottom (clipped, over the settings row) while 狀態 opened upward;
 * 設定 was a short grey box and 登入狀態 a tall round pill.
 * - One filter row: the field (the count at its right end, only while filtering), the filter button (a badge), sort, +.
 * - Phone: the filter and sort menus are bottom sheets (handle, side margins, safe area); desk: the filter menu is an
 *   upward card sized to its content.
 * - One 44 px account row: the sign-in state (its menu opens upward) and a gear for Settings, framed like the field.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (f: string) => readFileSync(join(process.cwd(), "src", "ui", "shared", f), "utf8");
const css = read("app.css").replace(/\/\*[\s\S]*?\*\//g, "");
/** Every declaration block whose selector list names `sel` exactly (at any nesting). */
const decl = (sel: string) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(m => m[1]!.split(",").map(s => s.trim()).includes(sel)).map(m => m[2]!).join(";");

describe("M-4827 the filter menu", () => {
  it("on a desk: a card that opens upward from the filter row, as wide as its content", () => {
    const d = decl(".nav-filter-menu");
    expect(d).toMatch(/position:\s*absolute/);
    expect(d).toMatch(/bottom:\s*calc\(100% \+ 4px\)/);
    expect(d).toMatch(/width:\s*max-content/);
    expect(d).toMatch(/overflow-y:\s*auto/);
    expect(decl(".nav-sheet-scrim")).toMatch(/display:\s*none/);
  });
  it("on a phone: the filter and sort menus are one bottom sheet — fixed, side margins, above the home bar, a grab handle", () => {
    const sheet = decl(".sidebar.fleet-side .nav-sheet");
    for (const rule of [/position:\s*fixed/, /left:\s*var\(--s-2\)/, /right:\s*var\(--s-2\)/, /bottom:\s*calc\(var\(--s-2\) \+ env\(safe-area-inset-bottom\)\)/,
      /top:\s*auto/, /overflow-y:\s*auto/, /max-height:\s*min\(75dvh/]) expect(sheet).toMatch(rule);
    expect(decl(".sidebar.fleet-side .nav-sheet::before")).toMatch(/content:\s*""/);
    expect(decl(".sidebar.fleet-side .nav-sheet-scrim")).toMatch(/position:\s*fixed/);
    const nav = read("instance-nav.js");
    expect(nav).toContain('class=${`nav-sort-menu${phone ? " nav-sheet" : ""}`}');
    expect(nav).toContain('class="nav-filter-menu nav-sheet"');
    // A sheet is sized by app.css: the sort menu's fit gives it no height from the list section's bottom.
    expect(nav).toMatch(/getComputedStyle\?\.\(menu\)\.position === "fixed"\) \{ menu\.style\.removeProperty\("max-height"\); return; \}/);
  });
  it("the scrim closes on click, not pointerdown (the tap must not fall through to an agent row)", () => {
    const nav = read("instance-nav.js");
    expect(nav.match(/class="nav-sheet-scrim" aria-hidden="true" onClick=/g)).toHaveLength(2);
    expect(nav).not.toMatch(/nav-sheet-scrim[^>]*onPointerDown/);
  });
  it("Escape closes the sort menu, not the drawer under it (the shell's Escape closes the drawer)", () => {
    const nav = read("instance-nav.js");
    expect(nav).toContain('if (e.key !== "Escape" || e.isComposing) return;\n      e.preventDefault(); e.stopPropagation(); setOpen(false);\n      box.current?.querySelector(".nav-sort-btn")?.focus({ preventScroll: true });');
  });
  it("one phone row: nothing wraps under the field", () => {
    expect(decl(".sidebar.fleet-side .v-filter")).toMatch(/flex-wrap:\s*nowrap/);
    expect(css).not.toMatch(/\.nav-facets?\b/);
  });
});

describe("M-4827 heights and the divider (the user, 12-19: 「沒對上高度」, two lines ~3 px apart)", () => {
  const D = ".sidebar.fleet-side:not(.drawer-narrow)";
  it("the field is a fixed 44 px (the drawer's controls' height), its focus ring inside: focusing never grows it", () => {
    const box = decl(`${D} .v-filter-box`);
    for (const rule of [/box-sizing:\s*border-box/, /height:\s*var\(--tap\)/, /min-height:\s*0/, /border:\s*1px solid var\(--border\)/]) expect(box).toMatch(rule);
    expect(decl(`${D} .v-filter-box:focus-within`)).toMatch(/box-shadow:\s*inset/);
    expect(decl(`${D} .v-filter-box input`)).toMatch(/height:\s*100%/);
  });
  it("filter, sort and + are boxed squares of that height and the field's radius", () => {
    // (`decl` splits a selector list at its commas: this one's are inside :is(), so read its block directly.)
    const btn = css.split(`${D} :is(.nav-filter-btn, .nav-sort-phone > .icon-btn, .v-filter-new) {`)[1]?.split("}")[0] ?? "";
    for (const rule of [/width:\s*var\(--tap\)/, /height:\s*var\(--tap\)/, /border:\s*1px solid var\(--border\)/, /border-radius:\s*var\(--r-sm\)/, /background:\s*var\(--surface\)/])
      expect(btn).toMatch(rule);
  });
  it("one divider: the filter row keeps no top line of its own beside the rows' inset dividers", () => {
    expect(decl(`${D} .v-filter`)).toMatch(/border-top:\s*0/);
  });
});

describe("M-4827 / M-4884 the account row", () => {
  it("one row: wide Settings button and compact square status-dot button, framed like the field (its radius), 44 px on a phone", () => {
    const frame = decl(".account-row .side-settings");
    expect(frame).toMatch(/border-radius:\s*var\(--r-sm\)/);
    expect(decl(".account-row .session > .icon-btn")).toMatch(/border-radius:\s*var\(--r-sm\)/);
    expect(decl(".v-filter-box")).toMatch(/border-radius:\s*var\(--r-sm\)/);
    expect(decl(".account-row > .session")).toMatch(/flex:\s*none/);
    expect(decl(".account-row .session > .icon-btn")).toMatch(/width:\s*36px/);
    // Art: on a desk every control in the two rows is 36 px and both rows share the filter row's 12 px inset (filter over square button).
    expect(decl(".nav-filter-btn")).toMatch(/width:\s*36px; height:\s*36px/);
    expect(decl(".v-filter-box input")).toMatch(/height:\s*36px/);
    expect(decl(".account-row")).toMatch(/padding-inline:\s*var\(--s-3\)/);
    expect(decl(".v-filter")).toMatch(/padding:\s*var\(--s-2\) var\(--s-3\) var\(--s-1\)/);
    expect(decl(".sidebar.fleet-side.drawer-narrow .account-row")).toMatch(/padding-right:\s*var\(--s-2\)/);
    expect(decl(".account-row")).toMatch(/min-height:\s*44px/);
    // Every Fleet-side footer's session button, the guest's included (no account row there): agy review.
    expect(decl(".sidebar.fleet-side .side-foot .session > .side-row")).toMatch(/min-height:\s*var\(--tap\)/);
    expect(decl(".sidebar.fleet-side .account-row .side-settings")).toMatch(/min-height:\s*var\(--tap\)/);
    expect(decl(".sidebar.fleet-side .account-row .session > .icon-btn")).toMatch(/width:\s*var\(--tap\)/);
    expect(css, "the old round pill is gone").not.toMatch(/side-foot \.session > \.side-row \{[^}]*--r-full/);
  });
  it("the state itself, not 「登入狀態」: only where the shell asks for it (status), the menu unchanged", () => {
    const shell = read("app-shell.js"), session = read("app-session.js");
    expect(shell).toContain('<div class="side-foot account-row" data-trust="navigation">');
    expect(shell).toContain("<${SessionMenu} status=${true} />");
    expect(session).toContain('const label = me ? t(status ? "app.signedIn" : "app.session") : t("app.signIn");');
    // The menu keeps its role line and the web-authority chip (the leader: keep the verification signal reachable).
    expect(session).toContain("<${AuthorizeChip} />");
    expect(session).toMatch(/class="role" data-role=/);
  });
});
