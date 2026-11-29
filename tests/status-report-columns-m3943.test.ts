/**
 * M-3943 slice B: the web status report's columns sort and filter like a spreadsheet's — Sort A to Z / Z to A and a
 * checkbox per value in each column's menu, Clear filter, Clear sort and filters — and the choice is this browser's,
 * kept across a reload. Pure helpers first, then the real chat page.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fire, settle } from "./helpers/mini-dom.js";
import type { AppPage } from "./helpers/app-harness.js";
// @ts-expect-error — a page module: plain JS, no declarations (as the other ../src/ui imports)
import { applyColumns, columnValues, columnsActive, loadColumns, NO_COLUMNS, saveColumns, toggleValue } from "../src/ui/report-columns.js";

const ROWS = [
  ["beta", "codex", "work", "45%", "idle"],
  ["alpha", "claude-code", "default", "9%", "paused"],
  ["gamma", "grok", "-", "-", "idle"],
  ["delta", "codex", "default", "100%", "working"],
];
const names = (rows: string[][]) => rows.map(row => row[0]);

describe("report columns: sorting and filtering", () => {
  it("sorts A to Z and Z to A, numbers by value, blanks last both ways", () => {
    expect(names(applyColumns(ROWS, { sort: { col: 0, dir: "asc" }, hidden: {} }))).toEqual(["alpha", "beta", "delta", "gamma"]);
    expect(names(applyColumns(ROWS, { sort: { col: 3, dir: "asc" }, hidden: {} }))).toEqual(["alpha", "beta", "delta", "gamma"]);
    expect(names(applyColumns(ROWS, { sort: { col: 3, dir: "desc" }, hidden: {} })), "blank still last").toEqual(["delta", "beta", "alpha", "gamma"]);
    expect(names(applyColumns(ROWS, { sort: { col: 1, dir: "asc" }, hidden: {} })), "ties keep their order").toEqual(["alpha", "beta", "delta", "gamma"]);
    expect(applyColumns(ROWS, NO_COLUMNS)).toBe(ROWS);
  });

  it("mixed Latin and CJK: Latin first in both languages, Z to A the exact reverse; each language orders within its group", async () => {
    const i18n = await import("/assets/app-i18n.js" as string);
    const rows = [["示範"], ["二號"], ["code-reviewer"], ["General 總管"], ["alpha"], ["agent 10"], ["agent 9"]];
    const before = i18n.lang();
    try {
      for (const language of ["en", "zh-TW"]) {
        i18n.setLang(language);
        const asc = names(applyColumns(rows, { sort: { col: 0, dir: "asc" }, hidden: {} }));
        expect(asc, language).toEqual(["agent 9", "agent 10", "alpha", "code-reviewer", "General 總管", "二號", "示範"]);
        expect(names(applyColumns(rows, { sort: { col: 0, dir: "desc" }, hidden: {} })), language).toEqual([...asc].reverse());
        expect(columnValues(rows, 0), language).toEqual(asc);
      }
      // Within the CJK group the language orders: zh-TW by strokes, English by Unicode's default (radical) order.
      const han = [["八"], ["二"]];
      i18n.setLang("zh-TW");
      expect(names(applyColumns(han, { sort: { col: 0, dir: "asc" }, hidden: {} }))).toEqual(["二", "八"]);
    } finally { i18n.setLang(before); }
  });

  it("hides the unticked values of each column, combined; a value it has not seen is shown", () => {
    const state = { sort: null, hidden: { 1: ["codex"], 4: ["paused"] } };
    expect(names(applyColumns(ROWS, state))).toEqual(["gamma"]);
    expect(names(applyColumns([...ROWS, ["epsilon", "kiro-cli", "team", "1%", "idle"]], state))).toEqual(["gamma", "epsilon"]);
    expect(columnsActive(ROWS, state)).toBe(true);
    expect(columnsActive(ROWS, { sort: null, hidden: { 1: ["antigravity"] } }), "hides nothing these rows have").toBe(false);
  });

  it("lists a column's values A to Z with blanks last; Select all hides all, then shows all", () => {
    expect(columnValues(ROWS, 2)).toEqual(["default", "work", "-"]);
    const values = columnValues(ROWS, 1);
    const none = toggleValue(NO_COLUMNS, 1, undefined, values);
    expect(none.hidden[1]).toEqual(values);
    expect(applyColumns(ROWS, none)).toEqual([]);
    expect(toggleValue(none, 1, undefined, values).hidden).toEqual({});
    const one = toggleValue(NO_COLUMNS, 1, "grok", values);
    expect(one.hidden).toEqual({ 1: ["grok"] });
    expect(toggleValue(one, 1, "grok", values).hidden, "ticked again").toEqual({});
  });
});

describe("report columns: kept per browser", () => {
  const saved = new Map<string, string>();
  const storage = { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => { saved.set(k, v); }, removeItem: (k: string) => { saved.delete(k); } };
  afterEach(() => { saved.clear(); vi.unstubAllGlobals(); });

  it("round-trips a choice for the same columns; other columns or a broken entry start clean", () => {
    vi.stubGlobal("localStorage", storage);
    const state = { sort: { col: 2, dir: "desc" }, hidden: { 1: ["codex"] } };
    saveColumns("status", 7, state);
    expect(loadColumns("status", 7)).toEqual(state);
    expect(loadColumns("status", 6), "the report's columns changed").toEqual(NO_COLUMNS);
    saved.set("agend.reportColumns.status", "{not json");
    expect(loadColumns("status", 7)).toEqual(NO_COLUMNS);
    saved.set("agend.reportColumns.status", JSON.stringify({ columns: 7, sort: { col: 9, dir: "asc" }, hidden: { 1: ["codex", 3], 12: ["x"] } }));
    expect(loadColumns("status", 7), "out-of-range parts are dropped").toEqual({ sort: null, hidden: { 1: ["codex"] } });
    saveColumns("status", 7, NO_COLUMNS);
    expect(saved.has("agend.reportColumns.status"), "nothing to keep: removed").toBe(false);
  });

  it("works without storage, and when storage refuses", () => {
    vi.stubGlobal("localStorage", { getItem() { throw new Error("denied"); }, setItem() { throw new Error("denied"); }, removeItem() { throw new Error("denied"); } });
    expect(loadColumns("status", 7)).toEqual(NO_COLUMNS);
    expect(() => saveColumns("status", 7, { sort: { col: 0, dir: "asc" }, hidden: {} })).not.toThrow();
  });
});

describe("the status report's column menus (the real chat page)", () => {
  const pages: AppPage[] = [];
  afterEach(async () => { for (const pg of pages.splice(0)) { await pg.unmount(); pg.restore(); } });

  const REPORT = {
    title: "Fleet status", columns: ["Instance", "Backend", "Profile", "Model", "Ctx", "Effort", "State"],
    rows: [
      ["worker-b", "codex", "work", "example-model", "45%", "medium", "idle"],
      ["worker-a", "claude-code", "default", "example-model", "9%", "high", "paused"],
      ["room-c", "codex", "default", "example-model", "-", "-", "idle"],
      ["worker-d", "grok", "-", "example-model", "100%", "-", "working"],
    ],
    notes: ["Paused instances: 1"],
  };

  async function statusReport(storage: Record<string, string> = {}) {
    vi.resetModules();
    const harness = await import("./helpers/app-harness.js");
    const p = harness.page({ storage: { agend_tour_done: "1", ...storage } });
    pages.push(p);
    const app = await import("/assets/app-store.js" as string);
    const panel = await import("/ui/js/panel-chat.js" as string);
    const subs = new Map<string, Array<(d: any) => void>>();
    const stream = { on(n: string, fn: (d: any) => void) { subs.set(n, [...(subs.get(n) ?? []), fn]); return () => {}; }, emit(n: string, d: any) { for (const fn of subs.get(n) ?? []) fn(d); } };
    stream.on("status", app.applyStatus);
    const fetch = async (path: string) => ({ ok: true, status: 200, json: async () => (path.startsWith("/ui/history") ? { messages: [] } : path === "/ui/command" ? { report: REPORT } : {}) });
    panel.boot({ stream, boot: null, deps: { fetch, toast() {}, setTimeout: () => 0 } });
    stream.emit("status", { uptime: 1, instances: [{ name: "w", status: "running", state: "idle", backend: "claude-code" }] });
    await p.mount(harness.h("main", { id: "main" }, harness.h(panel.ChatPanel, { route: { panel: "chat", instance: "w" }, navKey: "chat|w" })));
    await settle();
    const box = p.root.querySelector("#msgIn");
    box.value = "/status"; fire(box, "input"); await settle();
    fire(box, "keydown", { key: "Enter" }); await settle(8);
    const card = () => p.root.querySelector(".cmd-card");
    const rows = () => [...card().querySelectorAll(".us-table tbody tr")].map((tr: any) => tr.querySelector("td").textContent);
    const header = (i: number) => card().querySelectorAll(".us-table thead th")[i];
    const open = async (i: number) => { fire(header(i).querySelector("button[aria-haspopup=menu]"), "click"); await settle(); return header(i).querySelector("[role=menu]"); };
    const item = (menu: any, label: string) => [...menu.querySelectorAll("[role=menuitem], [role=menuitemradio], [role=menuitemcheckbox]")].find((el: any) => el.textContent.trim() === label);
    return { p, card, rows, header, open, item, storage: p.storage ?? (globalThis as any).localStorage };
  }

  it("each header opens its menu: Sort Z to A orders the rows and marks the header", async () => {
    const c = await statusReport();
    expect(c.rows()).toEqual(["worker-b", "worker-a", "room-c", "worker-d"]);
    const menu = await c.open(0);
    expect(menu.getAttribute("aria-label")).toBe("Sort and filter: Instance");
    expect([...menu.querySelectorAll("[role=menuitem], [role=menuitemradio], [role=menuitemcheckbox]")].map((el: any) => el.textContent.trim()))
      .toEqual(["Sort A to Z", "Sort Z to A", "Select all", "room-c", "worker-a", "worker-b", "worker-d", "Clear filter"]);
    fire(c.item(menu, "Sort Z to A"), "click"); await settle();
    expect(c.rows()).toEqual(["worker-d", "worker-b", "worker-a", "room-c"]);
    expect(c.header(0).getAttribute("aria-sort")).toBe("descending");
    expect(c.card().querySelector(".cmd-report-count").textContent).toContain("4 entries");
  });

  it("unticking values hides those rows, the count says so, and Clear sort and filters puts it all back", async () => {
    const c = await statusReport();
    let menu = await c.open(2);
    fire(c.item(menu, "default"), "click"); await settle();
    expect(c.rows()).toEqual(["worker-b", "worker-d"]);
    expect(c.header(2).querySelector("[role=menu]"), "a checkbox keeps the menu open").not.toBeNull();
    expect(c.item(c.header(2).querySelector("[role=menu]"), "default").getAttribute("aria-checked")).toBe("false");
    fire(c.item(c.header(2).querySelector("[role=menu]"), "- (Blank)"), "click"); await settle();
    expect(c.rows()).toEqual(["worker-b"]);
    expect(c.card().querySelector(".cmd-report-count").textContent).toContain("Showing 1 of 4");
    menu = c.header(2).querySelector("[role=menu]");
    fire(c.item(menu, "Clear filter"), "click"); await settle();
    expect(c.rows()).toHaveLength(4);
    menu = await c.open(1);
    fire(c.item(menu, "codex"), "click"); await settle();
    expect(c.rows()).toEqual(["worker-a", "worker-d"]);
    fire(c.card().querySelector("[data-report-clear]"), "click"); await settle();
    expect(c.rows()).toEqual(["worker-b", "worker-a", "room-c", "worker-d"]);
    expect(c.card().querySelector("[data-report-clear]")).toBeNull();
  });

  it("the choice is kept for the next /status in this browser", async () => {
    const first = await statusReport();
    fire(first.item(await first.open(1), "Sort A to Z"), "click"); await settle();
    fire(first.item(await first.open(6), "paused"), "click"); await settle();
    const kept = (globalThis as any).localStorage.getItem("agend.reportColumns.status");
    expect(JSON.parse(kept)).toEqual({ columns: 7, sort: { col: 1, dir: "asc" }, hidden: { 6: ["paused"] } });
    const done = pages.pop()!; await done.unmount(); done.restore();   // one page at a time: the harness owns the DOM
    const again = await statusReport({ "agend.reportColumns.status": kept });
    expect(again.rows()).toEqual(["worker-b", "room-c", "worker-d"]);
    expect(again.header(1).getAttribute("aria-sort")).toBe("ascending");
  });

  it("a phone gets the same menus as a row of buttons (the table's header is hidden there)", async () => {
    const c = await statusReport();
    const bar = c.card().querySelector(".report-col-bar");
    expect(bar.getAttribute("role")).toBe("group");
    expect([...bar.querySelectorAll("button[aria-haspopup=menu]")].map((b: any) => b.getAttribute("aria-label")))
      .toEqual(REPORT.columns.map(col => `Sort and filter: ${col}`));
  });
});
