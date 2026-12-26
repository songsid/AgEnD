/**
 * M-5696: the UI gate on the ten Core pages (scripts/manual/smoke/smoke-core-ui-gate-m5696.mts runs in CI's ui-gate job, in
 * a real Chrome). Here, without a browser: the gate is found by the runner and opens every Core page; its list of known
 * gaps is well-formed and only shrinks; and the measures it sends to the browser parse there.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { discover } from "../scripts/ci/ui-gate-smokes.mjs";
import { CORE_PAGES, GATE_KINDS } from "../scripts/manual/smoke-fixture/gate-pages.mjs";
import { contrastMeasure, focusEnd, focusStart, focusStep, pageMeasure } from "../scripts/manual/smoke-fixture/ui-gate-page.mjs";
import { beyond, lower, sorted, stale, total, widen, type Known } from "../scripts/manual/smoke-fixture/ui-gate-ratchet.mjs";

const SMOKE = "scripts/manual/smoke/smoke-core-ui-gate-m5696.mts";
const list = JSON.parse(readFileSync("scripts/manual/smoke/ui-gate-core-allowlist.json", "utf8")) as Known;

describe("the Core gate", () => {
  it("runs with the other UI gate smokes in CI, and opens all ten Core pages, and the phone's list of an agent's details", () => {
    expect(discover().map((s: { file: string }) => s.file)).toContain(SMOKE);
    expect(CORE_PAGES).toEqual(["signin", "chat", "needs", "notices", "search", "details", "details-list", "log", "view", "windows-agent", "setup-wizard"]);
    const spec = /const PAGES: Record<CorePage, GatePage> = \{([\s\S]*?)\n\};/.exec(readFileSync(SMOKE, "utf8"))![1]!;
    for (const page of CORE_PAGES) expect(spec, page).toMatch(new RegExp(`^  "?${page}"?: \\{ root: `, "m"));
  });
  it("lists known gaps by kind, each with a count, for pages that exist, sorted as the gate writes them", () => {
    expect(Object.keys(list)).toEqual([...GATE_KINDS]);
    expect(JSON.stringify(list)).toBe(JSON.stringify(sorted(list, GATE_KINDS)));
    for (const [kind, places] of Object.entries(list)) for (const [place, n] of Object.entries(places)) {
      expect(Number.isInteger(n) && n > 0, `${kind}: ${place}`).toBe(true);
      const words = place.split(" "), page = words[1];
      expect(CORE_PAGES, `${kind}: ${place}`).toContain(page);
      expect(kind === "contrast" ? ["light", "dark"] : ["desk", "phone"], place).toContain(words[0]);
    }
  });
  it("sends the browser code that parses there", () => {
    for (const code of [pageMeasure(), pageMeasure(".p-chat"), contrastMeasure(".p-chat"), focusStart(".p-chat"), focusStep(".p-chat"), focusEnd]) {
      expect(() => new Function(`return ${code}`)).not.toThrow();
      expect(code).not.toContain("__name");
    }
    expect(pageMeasure()).toContain("const root = document.body;");
    expect(pageMeasure(".p-chat")).toContain('const root = document.querySelector(".p-chat");');
  });
});

describe("the list only shrinks", () => {
  const allowed: Known = { tap: { "chat button.a": 2, "log a.b": 1 }, focus: {} };
  it("a new place and a higher count are beyond it; the same or fewer are not", () => {
    expect(beyond({ "chat button.a": 2, "log a.b": 0 }, allowed.tap)).toEqual([]);
    expect(beyond({ "chat button.a": 3, "view i.c": 1 }, allowed.tap)).toEqual(["chat button.a ×3 (allowed 2)", "view i.c ×1 (allowed 0)"]);
    expect(beyond({ x: 1 })).toEqual(["x ×1 (allowed 0)"]);
  });
  it("a gap that is gone, or has fewer places, is stale", () => {
    expect(stale({ tap: { "chat button.a": 1 } }, allowed)).toEqual(["tap: chat button.a (1 now, 2 listed)", "tap: log a.b (0 now, 1 listed)"]);
    expect(stale({ tap: { "chat button.a": 2, "log a.b": 1 } }, allowed)).toEqual([]);
  });
  it("lowering writes the smaller list, and refuses when anything would rise", () => {
    expect(lower({ tap: { "chat button.a": 1 } }, allowed, ["tap", "focus"])).toEqual({ list: { tap: { "chat button.a": 1 }, focus: {} } });
    expect(lower({ tap: { "chat button.a": 1 }, focus: { "desk chat a": 1 } }, allowed, ["tap", "focus"])).toEqual({ rises: ["focus: desk chat a ×1 (allowed 0)"] });
  });
  it("two cases of one page keep the larger count, never the sum", () => {
    expect(widen({ a: 2, b: 1 }, { a: 1, b: 3, c: 1 })).toEqual({ a: 2, b: 3, c: 1 });
    expect(total({ a: 2, b: 3 })).toBe(5);
    expect(total()).toBe(0);
  });
});
