/**
 * M-4756, #5469 review (Prism): the preview toolbar's fit measure must never reverse its own layout. It read the title's
 * CURRENT min-width — 10rem in the shared row, 0 once stacked — so in a band of widths every pass flipped: stacked →
 * more room → unstacked → less room → stacked (Prism's replay: 720/880 px available, true/false/true/false…). The title
 * now counts at a fixed reservation (10rem) and keeps that min-width when stacked, so the answer is the same on every
 * pass and changes only when the head itself grows or shrinks.
 * A small layout model stands in for the browser: the measure reads offsetWidth, clientWidth, children and computed
 * styles only. The title's computed min-width deliberately follows the stack state, as the old CSS did.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { installDom } from "./helpers/mini-dom.js";

let toolbarFits: (head: any, bar: any, titleReserve: number) => boolean;
let RESERVE_REM: number;
beforeAll(async () => {
  const base = installDom({ storage: { agend_tour_done: "1" } });
  // @ts-expect-error — a JS module of the app, with no types
  const m = await import("../src/ui/shared/preview-panel.js");
  toolbarFits = m.toolbarFits; RESERVE_REM = m.TITLE_RESERVE_REM;
  base.restore();
});
const realGcs = (globalThis as any).getComputedStyle;
afterEach(() => { (globalThis as any).getComputedStyle = realGcs; });

type El = { cls: string[]; w: number; children: El[]; style: Record<string, string>; clientWidth?: number };
const el = (cls: string, w: number, style: Record<string, string> = {}, children: El[] = []): El => ({ cls: cls.split(" "), w, children, style });
const views = new WeakMap<El, any>();   // one wrapper per element: the measure compares nodes by identity, as the DOM's
const view = (e: El): any => {
  if (!views.has(e)) views.set(e, {
    get offsetWidth() { return e.w; }, get clientWidth() { return e.clientWidth ?? e.w; },
    classList: { contains: (c: string) => e.cls.includes(c) }, get children() { return e.children.map(view); }, __e: e,
  });
  return views.get(e);
};

/** Prism's case: head 1000px with 12+12 padding and 16px gaps; title (reserve 160), Pages 50, ✕ 30; an 800px toolbar. */
function rig(headWidth: number, toolbar = 800) {
  const bar = el("pv-panel-bar", toolbar, { columnGap: "8px", position: "static" }, [el("btn", toolbar, { position: "static" })]);
  const title = el("pv-panel-title", 400, { minWidth: "160px", position: "static" });
  const head = el("pv-panel-head pv-html-head", headWidth, { columnGap: "16px", paddingLeft: "12px", paddingRight: "12px", position: "static" },
    [title, el("pv-pages-toggle", 50, { position: "static" }), bar, el("pv-panel-close", 30, { position: "static" })]);
  head.clientWidth = headWidth;
  let stacked = false;
  // The old CSS: a stacked head relaxed the title to min-width 0. Kept here, so a measure that reads it would flip.
  (globalThis as any).getComputedStyle = (v: any) => {
    const e: El = v.__e;
    return { ...e.style, ...(e === title ? { minWidth: stacked ? "0px" : "160px" } : {}) };
  };
  const v = { head: view(head), bar: view(bar) };
  return {
    pass() { stacked = !toolbarFits(v.head, v.bar, RESERVE_REM * 16); return stacked; },
    grow(w: number) { head.w = w; head.clientWidth = w; },
  };
}

describe("M-4756: the toolbar fit measure is stable", () => {
  it("the reservation is the CSS's 10rem", () => {
    expect(RESERVE_REM).toBe(10);
  });
  it("in Prism's band (720 px available with the title reserved, 880 without) six passes agree: stacked every time", () => {
    const r = rig(1000);
    expect(Array.from({ length: 6 }, () => r.pass())).toEqual([true, true, true, true, true, true]);
  });
  it("grown wide enough, it unstacks — and stays so; shrunk again, it stacks — and stays so", () => {
    const r = rig(1000);
    r.pass();
    r.grow(1100);   // 1100 − 24 − (160 + 50 + 30) − 3×16 = 788 < 800: still stacked
    expect(Array.from({ length: 4 }, () => r.pass())).toEqual([true, true, true, true]);
    r.grow(1120);   // 808 ≥ 800: fits
    expect(Array.from({ length: 4 }, () => r.pass())).toEqual([false, false, false, false]);
    r.grow(1000);
    expect(Array.from({ length: 4 }, () => r.pass())).toEqual([true, true, true, true]);
  });
  it("a control in the options dialog or out of the flow does not count", () => {
    const bar = el("pv-panel-bar", 0, { columnGap: "8px", position: "static" }, [el("btn", 300, { position: "static" }), el("pv-toolbar-dialog", 900, { position: "static" }), el("pop", 900, { position: "fixed" })]);
    const head = el("pv-panel-head pv-html-head", 600, { columnGap: "16px", paddingLeft: "12px", paddingRight: "12px", position: "static" }, [el("pv-panel-title", 200, { position: "static" }), bar]);
    head.clientWidth = 600;
    (globalThis as any).getComputedStyle = (v: any) => v.__e.style;
    expect(toolbarFits(view(head), view(bar), 160)).toBe(true);   // 300 ≤ 600 − 24 − 160 − 16
  });
});
