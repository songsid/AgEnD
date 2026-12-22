/**
 * M-4756 (the user 12-18): the AI usage rows cut 「↻19小時」 at the right. The compact meter's reset column was a fixed
 * 3.7em, which 「↻ 19小時」 filled exactly with the fixture's font and overflowed with a wider system CJK font (the cell
 * clips: overflow hidden). Every layout of the meter now takes one width from --u-cm-reset (each row of a list the same,
 * so the bars stay aligned), and zh gets room for the widest reset, 「↻ 47小時」.
 * Isolation: reads the stylesheet only.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("../src/ui/shared/app.css", import.meta.url), "utf8");
const rules = css.split("\n").filter(line => /\.u-cm \{[^}]*grid-template-columns/.test(line));

describe("M-4756: the usage meter's reset column", () => {
  it("every layout of the meter (plain, one line, one line without a bar, pooled, with models) ends in the shared reset width", () => {
    expect(rules.map(r => r.slice(0, r.indexOf("{")).trim())).toEqual([".u-crow.is-one .u-cm",
      // M-5121: a one-line row too narrow for a bar (EN, zh-TW) — tag, percent and reset, no bar; still the shared reset.
      ".u-crow.is-one:not(.has-models) > .u-cm", ".u-crow.is-one.has-models > .u-cm",
      ":lang(zh) .u-crow.is-one:not(.has-models) > .u-cm", ":lang(zh) .u-crow.is-one.has-models > .u-cm",
      ".u-cm", ".u-crow.is-pooled .u-cm", ".u-crow.has-models .u-cm"]);
    for (const r of rules) expect(r, r).toMatch(/grid-template-columns:[^;]*2\.9em var\(--u-cm-reset\);/);
  });
  it("3.7em as before; zh wider, room for 「↻ 47小時」", () => {
    expect(css).toContain(".u-cm { --u-cm-reset: 3.7em; }");
    const zh = /:lang\(zh\) \.u-cm \{ --u-cm-reset: ([\d.]+)em; \}/.exec(css);
    expect(zh, "a zh width").toBeTruthy();
    expect(Number(zh![1])).toBeGreaterThanOrEqual(4.4);
  });
  it("the cell still clips rather than pushing the row wider (a fixed column, the bars aligned)", () => {
    expect(css).toMatch(/\.u-cm-reset \{[^}]*white-space: nowrap;[^}]*overflow: hidden;/);
  });
});
