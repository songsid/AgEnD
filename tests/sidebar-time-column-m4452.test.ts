/**
 * M-4452 (the user 12-12, a screenshot of the compact desktop sidebar at about 340 px): the name was cut at x≈125 while
 * the time + % column (min-width 8.6em, kept for the longest possible "yesterday 100%") left about 65 px empty before the ★.
 * The column is now as wide as the widest row's own time and % (measured from what the rows show: --inst-meta-w on the
 * list), so it sits right before the ★, every row's time still starts at the same x, and the name takes the rest.
 * Layout itself is checked in the browser captures; here: the measurement (fake boxes) and the CSS that reads it.
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { page, type AppPage } from "./helpers/app-harness.js";

let pg: AppPage | null = null;
afterEach(() => { pg?.restore(); pg = null; });
const load = async () => { pg = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } }); return await import("/assets/instance-nav.js"); };

type Box = { left: number; right: number } | null;
/** A list of rows, each meta's children given as boxes (null: not shown, e.g. the short time outside a narrow row). */
function fakeList(rows: Box[][], start?: string) {
  const vars = new Map<string, string>(start ? [["--inst-meta-w", start]] : []);
  const calls: string[] = [];
  const metas = rows.map(kids => ({ children: kids.map(b => ({
    getClientRects: () => (b ? [b] : []),
    getBoundingClientRect: () => b ?? { left: 0, right: 0 },
  })) }));
  return {
    vars, calls,
    el: {
      querySelectorAll: (sel: string) => (sel === ".inst-meta" ? metas : []),
      style: {
        getPropertyValue: (k: string) => vars.get(k) ?? "",
        setProperty: (k: string, v: string) => { calls.push(`set ${k} ${v}`); vars.set(k, v); },
        removeProperty: (k: string) => { calls.push(`remove ${k}`); vars.delete(k); },
      },
    },
  };
}

describe("M-4452: the time + % column is as wide as the widest row's own", () => {
  it("the widest row's shown children, from its first to its last (rounded up); hidden children never count", async () => {
    const { sizeMetaColumn } = await load();
    const list = fakeList([
      [{ left: 138, right: 186 }, null, { left: 190, right: 214 }],          // 「6 小時前 31%」: 76 px
      [{ left: 138, right: 197.2 }, null, { left: 201, right: 229.4 }],      // 「26 天前 17%」: 91.4 px, the widest
      [{ left: 138, right: 170 }, null],                                       // a time with no %
    ]);
    sizeMetaColumn(list.el);
    expect(list.vars.get("--inst-meta-w")).toBe("92px");
    // A row with no % whose (full) time is the widest: its hidden short time comes last and is not where it ends.
    const timeOnly = fakeList([[{ left: 138, right: 190 }, null, { left: 194, right: 214 }], [{ left: 138, right: 238 }, null]]);
    sizeMetaColumn(timeOnly.el);
    expect(timeOnly.vars.get("--inst-meta-w")).toBe("100px");
  });

  it("nothing shown to measure (no rows, or none drawn yet): the variable is removed, so the CSS keeps 8.6em", async () => {
    const { sizeMetaColumn } = await load();
    const list = fakeList([[null, null]], "92px");
    sizeMetaColumn(list.el);
    expect([list.vars.has("--inst-meta-w"), list.calls]).toEqual([false, ["remove --inst-meta-w"]]);
    const empty = fakeList([]);
    sizeMetaColumn(empty.el);
    expect(empty.vars.has("--inst-meta-w")).toBe(false);
  });

  it("an unchanged width writes nothing (a redraw every tick never touches the style); a changed one is written once", async () => {
    const { sizeMetaColumn } = await load();
    const list = fakeList([[{ left: 0, right: 80 }]], "80px");
    sizeMetaColumn(list.el);
    expect(list.calls).toEqual([]);
    const grown = fakeList([[{ left: 0, right: 95 }]], "80px");
    sizeMetaColumn(grown.el); sizeMetaColumn(grown.el);
    expect(grown.calls).toEqual(["set --inst-meta-w 95px"]);
    expect(() => sizeMetaColumn(null)).not.toThrow();
  });

  it("the sidebar measures after every draw and when the list's width changes", () => {
    const src = readFileSync("src/ui/shared/instance-nav.js", "utf8");
    expect(src).toContain("const measure = el => { sizeMetaColumn(el); updateEdge(el); };");
    expect(src).toContain("useLayoutEffect(() => { measure(list.current); });");
    expect(src).toMatch(/new ResizeObserver\(\(\) => measure\(el\)\);\n\s+ro\.observe\(el\);\n\s+return \(\) => ro\.disconnect\(\);\n\s+\}, \[\]\);/);
  });

  it("the CSS reads it everywhere the column is kept (compact, a narrow row), with today's sizes until measured", () => {
    const css = readFileSync("src/ui/shared/app.css", "utf8");
    expect(css).toContain(".inst-nav.compact .inst-meta { font-size: var(--fs-xs); min-width: var(--inst-meta-w, 8.6em); }");
    expect(css).toContain(".inst-nav.compact .inst-line2 > .inst-meta { min-width: var(--inst-meta-w, 7em); }");
    expect(css).not.toContain(".inst-nav:not(.compact) .inst-meta");   // M-4456: the phone's detailed rows are the desk's
    expect(css).not.toMatch(/\.inst-meta[^{]*\{[^}]*min-width: (?:8\.6|7)em;/);          // no fixed width left
    // Still left-aligned (every row's time at the same x) and last in the row, the name flexing before it.
    expect(css).toContain(".inst-meta { display: inline-flex; align-items: baseline; gap: 4px; flex: none; justify-content: flex-start; white-space: nowrap; }");
    expect(css).toContain(".inst-nav.compact .inst-line { min-width: 0; }");
  });
});
