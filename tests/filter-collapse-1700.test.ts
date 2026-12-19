// M-4738: real Shell, store and router. Only filter values survive reload.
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

const facets = (pg: AppPage) => pg.root.querySelectorAll(".nav-facet") as any[];
const facet = (pg: AppPage, i: number) => facets(pg)[i];
const head = (pg: AppPage, i: number) => facet(pg, i).querySelector("button.nav-facet-head") as any;
/** One group as the page shows it: header label, aria-expanded, the selected count, the checkbox labels. */
const shown = (pg: AppPage, i: number) => {
  const f = facet(pg, i);
  return { label: f.querySelector(".nav-facet-label").textContent, expanded: head(pg, i).getAttribute("aria-expanded"),
    sum: f.querySelector(".nav-facet-n")?.textContent ?? null, chips: f.querySelectorAll(".nav-chip").map((c: any) => c.textContent) };
};
const toggle = async (pg: AppPage, i: number) => { head(pg, i).click(); await settle(); };
const chip = (pg: AppPage, i: number, label: string) => facet(pg, i).querySelectorAll(".nav-chip").find((c: any) => c.textContent === label).querySelector("input");
const STATUS = ["working", "needs you", "starting", "idle", "stopped", "crashed"];
const CLIS = ["Claude Code", "Codex", "Grok Build", "Kiro CLI"];

describe("a filter group folds and opens behind its header", () => {
  it("folded on a first visit; the header button opens one group at a time; aria-expanded follows", async () => {
    const pg = await app();
    expect([shown(pg, 0), shown(pg, 1)]).toEqual([
      { label: "Status", expanded: "false", sum: null, chips: [] }, { label: "CLI", expanded: "false", sum: null, chips: [] }]);
    await toggle(pg, 0);
    expect([shown(pg, 0), shown(pg, 1)]).toEqual([
      { label: "Status", expanded: "true", sum: null, chips: STATUS }, { label: "CLI", expanded: "false", sum: null, chips: [] }]);
    await toggle(pg, 1);
    expect([shown(pg, 0).expanded, shown(pg, 1)]).toEqual(["false", { label: "CLI", expanded: "true", sum: null, chips: CLIS }]);
    await toggle(pg, 1);
    expect([shown(pg, 0), shown(pg, 1).expanded]).toEqual([{ label: "Status", expanded: "false", sum: null, chips: [] }, "false"]);
  });

  it("the header is a real button: type=button, aria-controls the list it opens, a label naming the action", async () => {
    const pg = await app();
    const b = head(pg, 0);
    expect([b.tagName, b.getAttribute("type"), b.getAttribute("title")]).toEqual(["BUTTON", "button", "Show Status filters"]);
    await toggle(pg, 0);
    const list = facet(pg, 0).querySelector(".nav-facet-list");
    expect([head(pg, 0).getAttribute("aria-controls"), list.getAttribute("id"), list.getAttribute("role"), head(pg, 0).getAttribute("title")])
      .toEqual(["nav-facet-status", "nav-facet-status", "group", "Hide Status filters"]);
  });

  it("two clicks before the page renders again: both count (back where it was)", async () => {
    const pg = await app();
    head(pg, 1).click(); head(pg, 1).click(); await settle();
    expect([shown(pg, 1).expanded, pg.storage.get("agend_nav_facets")]).toEqual(["false", undefined]);
  });
});

describe("folded with chips on, the header says what is on", () => {
  it("keeps the counts across dismissal and reload, but never restores an open panel", async () => {
    const pg = await app({ agend_nav_facets: '{"status":true,"cli":true}' });
    expect([shown(pg, 0).expanded, shown(pg, 1).expanded]).toEqual(["false", "false"]);
    await toggle(pg, 0);
    expect(pg.document.activeElement).toBe(chip(pg, 0, "working"));
    fire(chip(pg, 0, "idle"), "change"); await settle();
    fire(chip(pg, 0, "idle"), "keydown", { key: "Escape" }); await settle();
    expect(pg.document.activeElement).toBe(head(pg, 0));
    expect(shown(pg, 0).expanded).toBe("false");
    await toggle(pg, 1);
    fire(chip(pg, 1, "Codex"), "change"); fire(chip(pg, 1, "Kiro CLI"), "change"); await settle();
    expect(shown(pg, 1).sum).toBe("2");
    expect(head(pg, 1).getAttribute("aria-label")).toBe("CLI · 2 selected");
    fire(pg.root, "click"); await settle();
    expect(pg.document.activeElement).toBe(head(pg, 1));
    expect(shown(pg, 1).expanded).toBe("false");
    expect(head(pg, 1).getAttribute("title")).toBe("Show CLI filters (Codex, Kiro CLI)");
    const again = await reload(pg);
    expect([shown(again, 0).sum, shown(again, 1).sum, shown(again, 1).expanded]).toEqual(["1", "2", "false"]);
    (again.root.querySelector(".nav-facet-reset") as any).click(); await settle();
    expect([shown(again, 0).sum, shown(again, 1).sum]).toEqual([null, null]);
  });

  it("names the selected count in zh-TW", async () => {
    const pg = await app({ agend_instance_filter: JSON.stringify({ q: "", status: ["idle", "working", "stopped"], cli: ["codex"] }) });
    (await import("/assets/app-i18n.js")).setLang("zh-TW"); await settle();
    expect(head(pg, 0).getAttribute("aria-label")).toBe("狀態 · 已選 3 個");
    expect(head(pg, 1).getAttribute("title")).toBe("顯示CLI篩選 (Codex)");
  });

  it("a disappearing CLI trigger cannot reopen or steal focus when a second backend returns", async () => {
    const pg = await app();
    const { applyStatus } = await import("/assets/app-store.js");
    const pair = INSTANCES.slice(0, 2);
    applyStatus({ instances: pair }); await settle();
    await toggle(pg, 1);
    expect(shown(pg, 1).expanded).toBe("true");
    applyStatus({ instances: pair.slice(0, 1) }); await settle();
    expect(facets(pg)).toHaveLength(1);
    const search = pg.root.querySelector("#filterInput");
    search.focus();
    applyStatus({ instances: pair }); await settle();
    expect(shown(pg, 1).expanded).toBe("false");
    expect(pg.document.activeElement).toBe(search);
  });

  it("never sent to the host: a toggle writes no /ui/prefs", async () => {
    const pg = await app();
    const calls: string[] = [];
    (globalThis as { fetch?: unknown }).fetch = async (url: string) => { calls.push(String(url)); return { ok: false, status: 404, json: async () => ({}) }; };
    await toggle(pg, 0); await toggle(pg, 1); await settle(3);
    expect(calls.filter((u) => u.includes("prefs"))).toEqual([]);
  });

  it("a storage that refuses (blocked, full): the groups still fold and open — this page only", async () => {
    const pg = await app({}, () => {
      const ls = (globalThis as any).localStorage;
      ls.getItem = () => { throw new Error("SecurityError"); };
      ls.setItem = () => { throw new Error("QuotaExceededError"); };
    });
    expect(shown(pg, 0).expanded).toBe("false");
    await toggle(pg, 0);
    expect([shown(pg, 0).expanded, shown(pg, 0).chips]).toEqual(["true", STATUS]);
    await toggle(pg, 0);
    expect(shown(pg, 0).expanded).toBe("false");
  });
});

// M-4804: on a phone the filter sits at the drawer's bottom; with the keyboard up the visible view is shorter than the
// layout's. A menu is placed by the visible view, so at the bottom it opens upward and never under the keyboard.
describe("M-4804 a facet menu opens toward the room in the visible view", () => {
  const openAt = async (rect: { top: number; bottom: number }, view: { innerHeight: number; visual?: { offsetTop: number; height: number } }) => {
    const pg = await app();
    const win = pg.window as any;
    win.innerHeight = view.innerHeight;
    win.visualViewport = view.visual ?? null;
    (pg.root.querySelector(".nav-facets") as any).getBoundingClientRect = () => ({ ...rect, left: 0, right: 300, width: 300, height: rect.bottom - rect.top });
    await toggle(pg, 0);
    const list = facet(pg, 0).querySelector(".nav-facet-list") as any;
    return { below: list.classList.contains("below"), max: list.style.maxHeight };
  };
  it("at the drawer's bottom with the keyboard up: upward, sized to the room above (the layout's height would have said below)", async () => {
    // Layout view 844 tall, the keyboard leaves 420 visible; the row sits at 360–400 of the visible view.
    expect(await openAt({ top: 360, bottom: 400 }, { innerHeight: 844, visual: { offsetTop: 0, height: 420 } })).toEqual({ below: false, max: "348px" });
  });
  it("near the top of the view: downward, as before", async () => {
    expect(await openAt({ top: 80, bottom: 120 }, { innerHeight: 844, visual: { offsetTop: 0, height: 844 } })).toEqual({ below: true, max: "712px" });
  });
  it("no visualViewport (an older browser): the window's height, as before", async () => {
    expect(await openAt({ top: 700, bottom: 740 }, { innerHeight: 844 })).toEqual({ below: false, max: "688px" });
  });
});
