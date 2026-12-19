// M-4738: real Shell, store and router. Only filter values survive reload.
// M-4827 (the user's plan A): 狀態 and CLI are one menu behind ONE filter button beside the field (its badge: how many
// filters are set), no longer two disclosures under it. The same promises hold for that one menu.
import { afterEach, describe, expect, it } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const mounted: AppPage[] = [];
const realFetch = (globalThis as { fetch?: unknown }).fetch;
afterEach(async () => {
  for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); }
  (globalThis as { fetch?: unknown }).fetch = realFetch;
  const nav = await import("/assets/instance-nav.js");
  nav.navStore.set({ order: { groups: new Map(), insts: new Map() }, collapsed: new Set(), filter: { q: "", status: [], cli: [] } });
  (await import("/assets/app-i18n.js")).setLang("en");
});

const live = (name: string, o: Record<string, unknown> = {}) => ({ name, status: "running", backend: "claude-code", model: "opus", context_pct: 10, tags: [], execution_state: "idle", ...o });
const INSTANCES = [
  live("web-dev", { execution_state: "working" }),
  live("api-server", { backend: "codex", state: "awaiting_input" }),
  live("docs-writer", { backend: "kiro-cli" }),
  live("qa-bot", { status: "stopped", backend: "grok" }),
];
const Stub = (name: string) => ({ Component: () => h("div", { class: `stub-${name}` }, name) });
const PANELS = new Map([["chat", Stub("chat")], ["view", Stub("view")], ["fleet", Stub("fleet")], ["settings", Stub("settings")], ["needs", Stub("needs")]]);

async function app(storage: Record<string, string> = {}, before?: (pg: AppPage) => void) {
  const pg = page({ url: "http://127.0.0.1:19280/ui/chat/web-dev", storage: { agend_tour_done: "1", ...storage } });
  mounted.push(pg);
  before?.(pg);
  (globalThis as { fetch?: unknown }).fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });
  const { startRouter } = await import("/assets/app-nav.js");
  const { applyStatus } = await import("/assets/app-store.js");
  const { Shell } = await import("/assets/app-shell.js");
  startRouter(pg.window);
  applyStatus({ instances: INSTANCES });
  (await import("/assets/instance-nav.js")).loadNavPrefs();
  await pg.mount(h(Shell, { panels: PANELS, onNewInstance() {} }));
  await settle(3);
  return pg;
}
/** A page load: the page before it is gone, its storage carried over. */
async function reload(prev: AppPage) {
  const storage = Object.fromEntries(prev.storage);
  await prev.unmount(); prev.restore(); mounted.splice(mounted.indexOf(prev), 1);
  return app(storage);
}

const btn = (pg: AppPage) => pg.root.querySelector("button.nav-filter-btn") as any;
const menu = (pg: AppPage) => pg.root.querySelector(".nav-filter-menu") as any;
/** The filter as the page shows it: aria-expanded, the badge, and each open group's legend with its checkbox labels. */
const shown = (pg: AppPage) => ({ expanded: btn(pg).getAttribute("aria-expanded"), badge: btn(pg).querySelector(".nav-filter-n")?.textContent ?? null,
  groups: menu(pg) ? (menu(pg).querySelectorAll("fieldset.nav-filter-group") as any[]).map((g: any) => [g.querySelector("legend").textContent,
    g.querySelectorAll(".nav-chip").map((c: any) => c.textContent)]) : [] });
const toggle = async (pg: AppPage) => { btn(pg).click(); await settle(); };
const chip = (pg: AppPage, label: string) => menu(pg).querySelectorAll(".nav-chip").find((c: any) => c.textContent === label).querySelector("input");
const STATUS = ["working", "needs you", "starting", "idle", "stopped", "crashed"];
const CLIS = ["Claude Code", "Codex", "Grok Build", "Kiro CLI"];

describe("the filter menu opens behind one button", () => {
  it("closed on a first visit; the button opens both groups; aria-expanded follows", async () => {
    const pg = await app();
    expect(pg.root.querySelector(".nav-facets"), "no facet row under the field any more").toBeNull();
    expect(shown(pg)).toEqual({ expanded: "false", badge: null, groups: [] });
    await toggle(pg);
    expect(shown(pg)).toEqual({ expanded: "true", badge: null, groups: [["Status", STATUS], ["CLI", CLIS]] });
    expect(menu(pg).querySelector(".nav-filter-reset"), "Clear only once something is set").toBeNull();
    await toggle(pg);
    expect(shown(pg)).toEqual({ expanded: "false", badge: null, groups: [] });
  });

  it("the button is a real button: type=button, a dialog it names, the word Filter", async () => {
    const pg = await app();
    const b = btn(pg);
    expect([b.tagName, b.getAttribute("type"), b.getAttribute("title"), b.getAttribute("aria-label"), b.getAttribute("aria-haspopup")])
      .toEqual(["BUTTON", "button", "Filter", "Filter", "dialog"]);
    await toggle(pg);
    expect([menu(pg).getAttribute("role"), menu(pg).getAttribute("aria-label")]).toEqual(["dialog", "Filter"]);
  });

  it("two clicks before the page renders again: both count (back where it was)", async () => {
    const pg = await app();
    btn(pg).click(); btn(pg).click(); await settle();
    expect([shown(pg).expanded, pg.storage.get("agend_nav_facets")]).toEqual(["false", undefined]);
  });
});

describe("closed with filters on, the button says how many", () => {
  it("keeps the count across dismissal and reload, but never restores an open menu", async () => {
    const pg = await app({ agend_nav_facets: '{"status":true,"cli":true}' });
    expect(shown(pg).expanded).toBe("false");
    await toggle(pg);
    expect(pg.document.activeElement).toBe(chip(pg, "working"));
    fire(chip(pg, "idle"), "change"); await settle();
    fire(chip(pg, "idle"), "keydown", { key: "Escape" }); await settle();
    expect(pg.document.activeElement).toBe(btn(pg));
    expect(shown(pg).expanded).toBe("false");
    await toggle(pg);
    fire(chip(pg, "Codex"), "change"); fire(chip(pg, "Kiro CLI"), "change"); await settle();
    expect(shown(pg).badge).toBe("3");
    expect(btn(pg).getAttribute("aria-label")).toBe("Filter · 3 selected");
    fire(pg.root, "pointerdown"); await settle();
    expect(shown(pg).expanded).toBe("false");
    expect(pg.root.querySelector(".v-filter-box .nav-shown"), "the count shows while filtering, in the field").toBeTruthy();
    const again = await reload(pg);
    expect([shown(again).badge, shown(again).expanded]).toEqual(["3", "false"]);
    await toggle(again);
    const clear = menu(again).querySelector(".nav-filter-reset") as any;
    clear.focus();   // activated from the keyboard: the focus is on Clear itself (opening the menu had put it on the first box)
    expect(again.document.activeElement).toBe(clear);
    clear.click(); await settle();
    expect(shown(again).badge).toBeNull();
    expect(again.root.querySelector(".nav-filter-reset"), "Clear goes with the last filter").toBeNull();
    expect(again.document.activeElement, "focus moves to the menu's first box, not the page (audit P3)").toBe(chip(again, "working"));
    expect(shown(again).expanded, "the menu stays open").toBe("true");
    expect(again.root.querySelector(".v-filter-box .nav-shown"), "and goes with the filter").toBeNull();
  });

  it("names the selected count in zh-TW", async () => {
    const pg = await app({ agend_instance_filter: JSON.stringify({ q: "", status: ["idle", "working", "stopped"], cli: ["codex"] }) });
    (await import("/assets/app-i18n.js")).setLang("zh-TW"); await settle();
    expect([btn(pg).getAttribute("aria-label"), btn(pg).getAttribute("title")]).toEqual(["篩選 · 已選 4 個", "篩選"]);
    await toggle(pg);
    expect(shown(pg).groups.map(([g]) => g)).toEqual(["狀態", "CLI"]);
  });

  it("a CLI group that goes and comes back: the menu never reopens or steals focus", async () => {
    const pg = await app();
    const { applyStatus } = await import("/assets/app-store.js");
    const pair = INSTANCES.slice(0, 2);
    applyStatus({ instances: pair }); await settle();
    await toggle(pg);
    expect(shown(pg).groups.map(([g]) => g)).toEqual(["Status", "CLI"]);
    applyStatus({ instances: pair.slice(0, 1) }); await settle();
    expect(shown(pg).groups.map(([g]) => g)).toEqual(["Status"]);
    const search = pg.root.querySelector("#filterInput");
    search.focus(); fire(search, "focusin"); await settle();
    expect(shown(pg).expanded, "focus leaving the menu closes it").toBe("false");
    applyStatus({ instances: pair }); await settle();
    expect(shown(pg).expanded).toBe("false");
    expect(pg.document.activeElement).toBe(search);
  });

  it("never sent to the host: opening and closing writes no /ui/prefs", async () => {
    const pg = await app();
    const calls: string[] = [];
    (globalThis as { fetch?: unknown }).fetch = async (url: string) => { calls.push(String(url)); return { ok: false, status: 404, json: async () => ({}) }; };
    await toggle(pg); await toggle(pg); await settle(3);
    expect(calls.filter((u) => u.includes("prefs"))).toEqual([]);
  });

  it("a storage that refuses (blocked, full): the menu still opens and closes — this page only", async () => {
    const pg = await app({}, () => {
      const ls = (globalThis as any).localStorage;
      ls.getItem = () => { throw new Error("SecurityError"); };
      ls.setItem = () => { throw new Error("QuotaExceededError"); };
    });
    expect(shown(pg).expanded).toBe("false");
    await toggle(pg);
    expect([shown(pg).expanded, shown(pg).groups[0]]).toEqual(["true", ["Status", STATUS]]);
    await toggle(pg);
    expect(shown(pg).expanded).toBe("false");
  });
});
