/**
 * M-4895 / M-4927 (Art variant C):
 * 1. Open sub-topics stay listed under their parent with ↳ and in-row indentation (no outer margin gap, whole row
 *    clickable), with no inline .topic-toggle button and no right-side --topic-w reserve.
 * 2. Collapse / expand ("Collapse sub-topics" / 「收合子主題」) lives only in the parent's ⋯ menu and persists
 *    per-parent in agend_closed_topics.
 * 3. Sub-topic rows keep status dots, independent blue unread dots (.inst-unread), and "No info" / 「無資訊」 when
 *    empty, sharing one exact CLI/meta column across normal, parent, and child rows.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const g = globalThis as any;
const mounted: AppPage[] = [];
const realFetch = g.fetch;

afterEach(async () => {
  for (const p of mounted.splice(0)) {
    await p.unmount();
    p.restore();
  }
  g.fetch = realFetch;
  const i18n = await import("/assets/app-i18n.js");
  i18n.setLang("en", { store: false });
});

async function mountCompact(instances: any[], { lang = "en", favorites = [] as string[], path = "/ui/chat/normal-row" } = {}) {
  const pg = page({
    url: `http://127.0.0.1:19280${path}`,
    storage: { agend_tour_done: "1", agend_sidebar_density: "compact" },
  });
  mounted.push(pg);
  g.fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });
  const i18n = await import("/assets/app-i18n.js");
  i18n.setLang(lang, { store: false });
  const { startRouter } = await import("/assets/app-nav.js");
  const { applyStatus } = await import("/assets/app-store.js");
  const { Shell } = await import("/assets/app-shell.js");
  const nav = await import("/assets/instance-nav.js");
  nav.sidebarDensityStore.set({ value: "compact", layout: "desk" });
  nav.navStore.set({ ...nav.navStore.get(), favorites });
  startRouter(pg.window);
  applyStatus({ instances });
  const Stub = { Component: () => h("div", null) };
  await pg.mount(h(Shell, { panels: new Map([["chat", Stub], ["settings", Stub], ["fleet", Stub], ["needs", Stub]]), onNewInstance() {} }));
  await settle(6);
  return { pg, i18n, nav };
}

describe("M-4927 (variant C): always-listed sub-topics, no row toggle, ⋯ menu collapse, unread dot, and aligned CLI/meta", () => {
  it("lists open sub-topics with in-row indent class, no inline toggle, unread dot independent of status, and 'No info'/'無資訊' when empty", async () => {
    const now = Date.now();
    const { pg, i18n, nav } = await mountCompact([
      { name: "normal-row", display_name: "General Bot", backend: "claude-code", status: "running", last_reply: new Date(now - 3 * 86_400_000).toISOString(), context_pct: 17 },
      { name: "parent-row", display_name: "網站助手", backend: "claude-code", status: "running", last_reply: new Date(now - 20 * 60_000).toISOString(), context_pct: 39 },
      { name: "sub-with-meta", parent: "parent-row", sub_topic: { title: "升級計畫", state: "open" }, backend: "claude-code", status: "running", last_reply: new Date(now - 5 * 60_000).toISOString(), last_agent_turn: null, context_pct: 5 },
      { name: "sub-empty", parent: "parent-row", sub_topic: { title: "空白子主題", state: "open" }, backend: "codex", status: "paused", last_reply: null, last_agent_turn: null, context_pct: null },
    ], { favorites: ["normal-row", "parent-row"] });

    const rowLi = (n: string) => pg.root.querySelector(`[data-agent-row="${n}"]`) as any;
    expect(pg.root.querySelector(".topic-toggle")).toBeNull();
    expect(rowLi("sub-with-meta").classList.contains("is-subtopic")).toBe(true);
    expect(rowLi("sub-with-meta").getAttribute("data-reporting-depth")).toBe("1");
    expect(rowLi("sub-with-meta").querySelector(".inst-branch")?.textContent).toBe("↳");
    expect(rowLi("sub-with-meta").querySelector(".inst-line > .inst-cli")).toBeTruthy();
    expect(rowLi("sub-with-meta").querySelector(".inst-meta > .inst-ctx")?.textContent).toBe("5%");
    expect(rowLi("sub-with-meta").querySelector(".inst-meta-empty")).toBeNull();
    // Unread blue dot independent of status dot
    expect(rowLi("sub-with-meta").querySelector(".inst-status.ok")).toBeTruthy();
    expect(rowLi("sub-with-meta").querySelector(".inst-name.has-unread .inst-unread")).toBeTruthy();
    expect(rowLi("sub-with-meta").querySelector("a.v-inst").getAttribute("aria-label")).toContain("Unread");
    expect(rowLi("sub-empty").querySelector(".inst-unread")).toBeNull();

    // Empty sub-topic row follows the exact same "No info" / 「無資訊」 rule
    const emptySub = rowLi("sub-empty");
    expect(emptySub.classList.contains("is-subtopic")).toBe(true);
    expect(emptySub.querySelector(".inst-branch")?.textContent).toBe("↳");
    expect(emptySub.querySelector(".inst-line > .inst-cli")).toBeTruthy();
    expect(emptySub.querySelector(".inst-line2 > .inst-meta > .inst-meta-empty")?.textContent).toBe("No info");
    const descId = emptySub.querySelector("a.v-inst").getAttribute("aria-describedby");
    expect(descId).toBeTruthy();
    expect(pg.root.querySelector(`[id="${descId}"]`)?.textContent).toBe("No info");

    // Parent ⋯ menu holds "Collapse sub-topics" / "收合子主題" and persists collapse
    const openParentMenu = async () => {
      fire(rowLi("parent-row").querySelector(".inst-row-menu > button"), "click");
      await settle(4);
      return [...pg.root.querySelectorAll('.menu-list[role="menu"] [role="menuitem"]')] as any[];
    };
    const items = await openParentMenu();
    const collapseBtn = items.find(b => b.textContent.trim() === "Collapse sub-topics");
    expect(collapseBtn).toBeTruthy();
    fire(collapseBtn, "click");
    await settle(4);
    expect(rowLi("sub-with-meta")).toBeNull();
    expect(rowLi("sub-empty")).toBeNull();
    expect(JSON.parse(localStorage.getItem("agend_closed_topics")!)).toEqual(["parent-row"]);
    // Collapsed parent keeps unread indicator when a hidden child is unread
    expect(rowLi("parent-row").querySelector(".inst-name.has-unread .inst-unread")).toBeTruthy();

    // zh-TW menu wording & expand back
    i18n.setLang("zh-TW", { store: false });
    await settle(4);
    const zhItems = await openParentMenu();
    const expandBtn = zhItems.find(b => b.textContent.trim() === "展開子主題");
    expect(expandBtn).toBeTruthy();
    fire(expandBtn, "click");
    await settle(4);
    expect(rowLi("sub-empty").querySelector(".inst-line2 > .inst-meta > .inst-meta-empty")?.textContent).toBe("無資訊");
    expect(pg.root.querySelector(`[id="${rowLi("sub-empty").querySelector("a.v-inst").getAttribute("aria-describedby")}"]`)?.textContent).toBe("無資訊");
    const zhOpenItems = await openParentMenu();
    expect(zhOpenItems.some(b => b.textContent.trim() === "收合子主題")).toBe(true);

    // Detailed mode stays untouched (no .inst-meta / .inst-meta-empty)
    nav.sidebarDensityStore.set({ value: "detailed", layout: "desk" });
    await settle(4);
    expect(pg.root.querySelectorAll(".inst-meta, .inst-meta-empty").length).toBe(0);
  });

  it("CSS removes the #5646 --topic-w reserve and .topic-toggle, keeps uniform .inst-text gap, and uses in-row indent on sub-topics", () => {
    const css = readFileSync(join(process.cwd(), "src", "ui", "shared", "app.css"), "utf8");
    expect(css).not.toContain("--topic-w");
    expect(css).not.toContain(".topic-toggle");
    expect(css).not.toContain(".inst-nav.compact .inst-text:has(.inst-branch)");
    expect(css).toContain(".v-li.is-subtopic[data-reporting-depth] { margin-inline-start: 0; }");
    expect(css).toContain(".inst-nav .v-li.is-subtopic > .v-inst { padding-inline-start: calc(var(--s-3) + var(--s-2)); }");
    expect(css).toContain(".inst-nav.compact .v-li.is-subtopic > .v-inst { padding-inline-start: var(--s-4); gap: var(--s-1); }");
    expect(css).toContain(".sidebar.fleet-side:not(.drawer-narrow) .v-li.is-subtopic > .v-inst { padding-inline-start: calc(var(--s-3) + var(--s-2)); }");
    expect(css).toContain(".inst-unread { flex: none; width: 6px; height: 6px; border-radius: 50%; background: var(--accent); display: inline-block; }");
  });
});
