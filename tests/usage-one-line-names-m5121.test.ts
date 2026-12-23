/**
 * M-5121 (the user, 12-22): the usage panel's one line per login gave its head a fixed 32–34% of the row; in a ~334px
 * panel the ⓘ, ↻ and cached clock left the name one letter. The head's basis now has a floor: about 8 characters of
 * name beside those controls. The layout itself is measured in a real browser:
 * scripts/manual/smoke/smoke-usage-one-line-names-m5121.mts (the UI gate).
 */
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const CSS = readFileSync(new URL("../src/ui/shared/app.css", import.meta.url), "utf8");
const rule = (sel: string) => {
  const at = CSS.indexOf("\n" + sel + " {"), i = at < 0 ? -1 : at + 1;   // a rule of its own, not a nested selector
  expect(i, `${sel} is in app.css`).toBeGreaterThan(-1);
  return CSS.slice(i, CSS.indexOf("}", i));
};

it("the one-line head is never narrower than the name's floor beside its controls (with and without ↻)", () => {
  expect(rule(".u-crow.is-one > .u-crow-head")).toMatch(/flex: 0 0 max\(32%, calc\(8ch \+ 43px\)\)/);
  expect(rule(".u-crow.is-one > .u-crow-head:has(.u-account-refresh)")).toMatch(/flex-basis: max\(34%, calc\(8ch \+ 66px\)\)/);
});

it("a row too narrow for a bar drops it (ruling A), at its own width: one-line rows only, the tag sized to its text", () => {
  expect(CSS).toMatch(/\.u-crow\.is-one \{ container: u-one \/ inline-size; font-size: var\(--fs-sm\); \}/);
  const block = (w: string) => { const at = CSS.indexOf(`@container u-one (max-width: ${w})`); expect(at, w).toBeGreaterThan(-1); return CSS.slice(at, CSS.indexOf("\n}", at)); };
  // EN plain / model-bound, zh-TW plain / model-bound (the leader's look pass: the 390px phone keeps bars of 24px+).
  for (const [w, row] of [["22.4em", ".u-crow.is-one:not(.has-models)"], ["23.8em", ".u-crow.is-one.has-models"],
    ["24.1em", ":lang(zh) .u-crow.is-one:not(.has-models)"], ["25.1em", ":lang(zh) .u-crow.is-one.has-models"]]) {
    const b = block(w);
    expect(b).toContain(`${row} .u-cm-bar { display: none; }`);
    expect(b).toContain(`${row} > .u-cm { flex: none; grid-template-columns: auto 2.9em var(--u-cm-reset); gap: 3px; }`);
    expect(b).toContain(`${row} > .u-crow-head, ${row} > .u-crow-head:has(.u-account-refresh) { flex: 1 1 0; min-width: 0; }`);
  }
  // Nowhere else is the bar hidden: full and every-window rows keep it.
  expect(CSS.match(/\.u-cm-bar \{ display: none; \}/g)?.length).toBe(4);
});

it("the controls the floor counts are still those sizes (a change to them must revisit the floor)", () => {
  expect(rule(".info-tip-btn")).toMatch(/width: 18px/);
  expect(rule(".icon-btn.u-account-refresh")).toMatch(/width: 26px/);
});
