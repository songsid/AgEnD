/**
 * M-5705: three false alarms the page gate raised on the Fleet pages. The code the gate sends to the browser runs here
 * against a small stand-in page (elements with a look that focus changes); its self-test checks the same in a real Chrome.
 * - A focus ring drawn on something inside the focused element (an SVG node's shape) counts as visible focus.
 * - A control that appears during the Tab walk is judged by its own outline, also when the boxes around it were there before.
 * - One address a page expects a 404 from is no page error there; any other status, address or page still is one.
 */
import { describe, expect, it } from "vitest";
import { takeExpected404 } from "../scripts/manual/smoke-fixture/page-gate-watch.mjs";
import { focusStart, focusStep } from "../scripts/manual/smoke-fixture/ui-gate-page.mjs";

type Look = Record<string, string>;
const PLAIN: Look = { outlineStyle: "none", outlineWidth: "0px", outlineColor: "", borderTopColor: "grey", stroke: "none", strokeWidth: "1px", fill: "none", opacity: "1" };
const RING: Look = { outlineStyle: "solid", outlineWidth: "2px" };
class El {
  children: El[] = []; parentElement: El | null = null; tabIndex = -1; look: Look = {}; endless = false;
  constructor(readonly doc: Page, readonly tagName: string, public id = "", readonly cls = "") {}
  add(...els: El[]): this { for (const e of els) { e.parentElement = this; this.children.push(e); } return this; }
  prepend(e: El): void { this.add(e); }
  remove(): void { const p = this.parentElement; if (p) p.children = p.children.filter((x) => x !== this); }
  getAttribute(name: string): string | null { return name === "class" ? this.cls || null : null; }
  querySelectorAll(): El[] { return this.children.flatMap((c) => [c, ...c.querySelectorAll()]); }
  contains(e: El | null): boolean { return !!e && (e === this || this.querySelectorAll().includes(e)); }
  getAnimations(): unknown[] { return this.endless ? [{ effect: { target: this } }] : []; }
  focus(): void { this.doc.activeElement = this; }
  blur(): void { this.doc.activeElement = this.doc.body; }
}
class Page {
  body = new El(this, "BODY"); activeElement: El = this.body;
  readonly root = new El(this, "DIV", "root");
  private readonly win: Record<string, unknown> = {};
  constructor() { this.body.add(this.root); }
  el(tag: string, id = "", cls = ""): El { return new El(this, tag, id, cls); }
  createElement(tag: string): El { return this.el(tag.toUpperCase()); }
  querySelector(sel: string): El | null { return sel === "#root" ? this.root : null; }
  getElementById(id: string): El | null { return this.body.querySelectorAll().find((e) => e.id === id) ?? null; }
  getAnimations(): unknown[] { return []; }
  run(code: string): any { return new Function("window", "document", "getComputedStyle", `return ${code}`)(this.win, this, (e: El, pseudo?: string) => (pseudo ? PLAIN : { ...PLAIN, ...e.look })); }
  start(): void { expect(this.run(focusStart("#root"))).toBe(true); }
  /** Tab to `e`: `change` is what the page does when it gets focus. */
  tab(e: El, change: () => void = () => {}): { out: boolean; path: string; seen: boolean } { e.focus(); change(); return this.run(focusStep("#root")); }
}

describe("focus shown on something inside the focused element", () => {
  const chart = () => { const p = new Page(), shape = p.el("rect", "", "oc-card"), node = p.el("g", "", "oc-node").add(shape); p.root.add(p.el("svg").add(node)); p.start(); return { p, node, shape }; };
  it("a drawn node whose shape gets the ring is seen", () => {
    const { p, node, shape } = chart();
    expect(p.tab(node, () => { shape.look = { stroke: "blue", strokeWidth: "2.5px" }; })).toMatchObject({ out: false, seen: true });
  });
  it("one that changes nothing is not, and its place names the node by its class", () => {
    const { p, node } = chart();
    expect(p.tab(node)).toEqual({ out: false, seen: false, path: "div#root > svg > g.oc-node" });
  });
  it("something inside that moves by itself proves nothing", () => {
    const { p, node, shape } = chart(); shape.endless = true;
    expect(p.tab(node, () => { shape.look = { opacity: "0.4" }; }).seen).toBe(false);
  });
  it("a field whose frame gets the ring is still seen; a change four boxes up is not its ring", () => {
    const build = () => { const p = new Page(), input = p.el("input"), a = p.el("div"), b = p.el("div"), c = p.el("div"), far = p.el("div"); p.root.add(far.add(c.add(b.add(a.add(input))))); p.start(); return { p, input, a, far }; };
    const near = build(); expect(near.p.tab(near.input, () => { near.a.look = { borderTopColor: "blue" }; }).seen).toBe(true);
    const off = build(); expect(off.p.tab(off.input, () => { off.far.look = { borderTopColor: "blue" }; }).seen).toBe(false);
  });
});

describe("a control that appears during the walk", () => {
  const board = () => { const p = new Page(), avatar = p.el("button", "", "avatar"), column = p.el("div", "", "column").add(avatar); p.root.add(column); p.start();
    const link = p.el("a", "", "toc-open"), card = p.el("div", "toc-4", "tb-owner-card").add(link); return { p, avatar, column, link, card }; };
  it("its own outline is seen, although the boxes around it were there before", () => {
    const { p, avatar, column, link, card } = board();
    p.tab(avatar, () => { column.add(card); });
    expect(p.tab(link, () => { link.look = RING; })).toMatchObject({ out: false, seen: true });
  });
  it("without one it is not, whatever else changed; the counter in an id is left out of its place", () => {
    const { p, avatar, column, link, card } = board();
    p.tab(avatar, () => { column.add(card); });
    expect(p.tab(link, () => { column.look = { backgroundColor: "yellow" }; })).toEqual({ out: false, seen: false, path: "div.column > div#toc.tb-owner-card > a.toc-open" });
  });
});

describe("an expected 404", () => {
  const url = "http://127.0.0.1:4000/ui/api/installed", line = (status: number, at: string) => `Failed to load resource: the server responded with a status of ${status} (x) @ ${at}`;
  it("exactly that address with exactly 404 is taken out, with or without a query", () => {
    const errors = [line(404, url), line(404, `${url}?v=1`)];
    expect(takeExpected404(errors, 0, url)).toBe(true);
    expect(errors).toEqual([]);
  });
  it("another status, another address and another page's line stay errors", () => {
    const before = line(404, url), other = [line(500, url), line(404, `${url}/more`), line(404, "http://127.0.0.1:4000/ui/api"), "TypeError: x is not a function"];
    const errors = [before, ...other];
    expect(takeExpected404(errors, 1, url)).toBe(false);
    expect(errors).toEqual([before, ...other]);
  });
  it("a page that never asked says so", () => { expect(takeExpected404([], 0, url)).toBe(false); });
});
