/**
 * M-5465 (the user): the docked usage panel starts under the page's header, which keeps the whole width.
 *  - the panel is told where the header ends, again whenever the header or what is above it changes, and for the next
 *    page's header; nothing is left watching when it is hidden;
 *  - the styles: only what is below the header makes room; two chats side by side, and a window under 1200 px, are not touched.
 * The layout itself is measured in a real browser: scripts/manual/smoke/smoke-m5465-usage-below-header.mts.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";

let tools: any;
beforeAll(async () => { const base = page({}); tools = await import("/assets/header-tools.js"); base.restore(); });
const mounted: AppPage[] = [];
afterEach(async () => { for (const p of mounted.splice(0).reverse()) { await p.unmount(); p.restore(); } vi.unstubAllGlobals(); });

/** The two observers, driven by hand. */
class Watcher { static all: Watcher[] = []; seen: any[] = []; constructor(public fn: () => void) { Watcher.all.push(this); } observe(el: any) { this.seen.push(el); } disconnect() { this.seen = []; } }
class Sizes extends Watcher {} class Parts extends Watcher {}
const fire = (kind: typeof Watcher) => { for (const w of Watcher.all) if (w instanceof kind && w.seen.length) w.fn(); };

async function shell() {
  Watcher.all = [];
  const pg = page({ url: "http://127.0.0.1:19280/ui/chat/a", storage: { agend_usage_rail: "1" } }); mounted.push(pg);
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} })); vi.stubGlobal("ResizeObserver", Sizes); vi.stubGlobal("MutationObserver", Parts); vi.stubGlobal("fetch", () => new Promise(() => {}));
  pg.document.body.dataset.usagePanel = "1"; tools.initUsageRail();
  const at = { main: 0, head: 52 }, box = (el: any, y: () => number, edge: "top" | "bottom") => { el.getBoundingClientRect = () => ({ top: 0, bottom: 0, [edge]: y() }); };
  const Page = ({ panel = "chat", head = true, k = "one" }: any) => h("div", { class: "shell" }, h("main", { class: "main" }, h("div", { class: "panel", key: k, ref: () => {} }, head ? h("header", { class: "panel-head", ref: (el: any) => { if (el) box(el, () => at.head, "bottom"); } }) : null, h("div", { class: "panel-body" }))),
    h(tools.UsageRail, { route: { panel, instance: "a" } }));
  await pg.mount(h(Page, {})); await settle(6);
  box(pg.root.querySelector(".main"), () => at.main, "top"); fire(Sizes);
  const rail = () => pg.root.querySelector(".u-rail") as any;
  return { pg, at, rail, Page, top: () => rail()?.style["--rail-top"] };
}

describe("where the panel starts", () => {
  it("where the header ends; again when it wraps, and when a line stands above the page", async () => {
    const s = await shell(); expect(s.top()).toBe("52px"); s.at.head = 96.5; fire(Sizes); expect(s.top()).toBe("96.5px"); s.at.main = 10; fire(Sizes); expect(s.top()).toBe("86.5px");
    const w = Watcher.all.find((x) => x instanceof Sizes && x.seen.length)!; expect(w.seen.map((e) => e.getAttribute("class"))).toEqual(["panel", "panel-head"]);
  });
  it("another page's header is followed from then on; a page without one: the usual place", async () => {
    const s = await shell(); s.at.head = 60; await s.pg.mount(h(s.Page, { k: "two" })); await settle(6); fire(Parts); expect(s.top()).toBe("60px");
    const w = Watcher.all.find((x) => x instanceof Sizes && x.seen.length)!; expect(w.seen[1]).toBe(s.pg.root.querySelector(".panel-head"));
    await s.pg.mount(h(s.Page, { k: "three", head: false })); await settle(6); fire(Parts); expect(s.top()).toBeUndefined();
  });
  it("hidden: nothing is watched any more; shown again: it is told again", async () => {
    const s = await shell(); tools.setUsageRail(false); await settle(6); expect(s.rail()).toBeNull(); expect(Watcher.all.every((w) => w.seen.length === 0)).toBe(true);
    s.at.head = 70; tools.setUsageRail(true); await settle(6); expect(s.top()).toBe("70px");
  });
  it("a browser without these observers keeps the usual place, and says nothing", async () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui/chat/a", storage: { agend_usage_rail: "1" } }); mounted.push(pg); vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} })); vi.stubGlobal("ResizeObserver", undefined); vi.stubGlobal("fetch", () => new Promise(() => {}));
    pg.document.body.dataset.usagePanel = "1"; tools.initUsageRail(); await pg.mount(h("div", { class: "shell" }, h("main", { class: "main" }), h(tools.UsageRail, { route: { panel: "chat" } }))); await settle(6); expect((pg.root.querySelector(".u-rail") as any).style["--rail-top"]).toBeUndefined();
  });
});

describe("the styles", () => {
  const css = readFileSync(join(import.meta.dirname, "../src/ui/shared/app.css"), "utf-8"), at = css.indexOf("/* M-5465"), block = css.slice(at, css.indexOf("\n}\n", at));
  it("only from the panel's own width on, only the usage panel, and only beside one page with a header of its own", () => {
    expect(block).toContain(`@media ${tools.RAIL_MEDIA} {`); const rules = block.split("\n").filter((l) => /^\s+\./.test(l)); expect(rules).toHaveLength(4);
    for (const r of rules) { expect(r).toContain('.u-rail[data-trust="usage"]'); expect(r).toMatch(/> \.main > \.p(anel|-chat)/); }
  });
  it("the page's room, the header's reach and the panel are the same width; until it is told, the panel starts under one row", () => {
    const width = /\n\.u-rail \{ width: (\d+)px;/.exec(css)![1]; expect([...block.matchAll(/(\d+)px[;) +]/g)].map((m) => m[1]).filter((n) => n !== "1200" && n !== "1")).toEqual([width, width, width]); expect(block).toContain("top: var(--rail-top, var(--header-h));");
  });
});
