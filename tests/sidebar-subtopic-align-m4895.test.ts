/**
 * M-4895: follow-up to M-4884 (#5638) for compact sidebar sub-topic families:
 * 1. Normal rows, parent rows with .topic-toggle (▾/▸), and indented sub-topic rows share one exact backend-icon
 *    and meta column x-position (no 30–34 px left shift on parent rows, no 4 px right shift on sub-topic rows).
 * 2. Sub-topic rows follow the same compact meta rules ("No info" / 「無資訊」 when empty).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";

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

async function mountCompact(instances: any[], { lang = "en", favorites = [] as string[] } = {}) {
  const pg = page({
    url: "http://127.0.0.1:19280/ui/chat/sub-with-meta",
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

describe("M-4895: sub-topic parent and child rows share the compact icon/meta column", () => {
  it("renders fixed .inst-meta with 'No info'/'無資訊' on empty sub-topic rows and keeps meta on non-empty sub-topics", async () => {
    const now = Date.now();
    const { pg, i18n, nav } = await mountCompact([
      { name: "normal-row", display_name: "General Bot", backend: "claude-code", status: "running", last_reply: new Date(now - 3 * 86_400_000).toISOString(), context_pct: 17 },
      { name: "parent-row", display_name: "網站助手", backend: "claude-code", status: "running", last_reply: new Date(now - 20 * 60_000).toISOString(), context_pct: 39 },
      { name: "sub-with-meta", parent: "parent-row", sub_topic: { title: "升級計畫", state: "open" }, backend: "claude-code", status: "running", last_reply: null, last_agent_turn: null, context_pct: 5 },
      { name: "sub-empty", parent: "parent-row", sub_topic: { title: "空白子主題", state: "open" }, backend: "codex", status: "paused", last_reply: null, last_agent_turn: null, context_pct: null },
    ], { favorites: ["normal-row", "parent-row"] });

    const rowLi = (n: string) => pg.root.querySelector(`[data-agent-row="${n}"]`) as any;
    expect(rowLi("parent-row").querySelector(".topic-toggle")).toBeTruthy();
    expect(rowLi("sub-with-meta").getAttribute("data-reporting-depth")).toBe("1");
    expect(rowLi("sub-with-meta").querySelector(".inst-branch")?.textContent).toBe("↳");
    expect(rowLi("sub-with-meta").querySelector(".inst-line > .inst-cli")).toBeTruthy();
    expect(rowLi("sub-with-meta").querySelector(".inst-meta > .inst-ctx")?.textContent).toBe("5%");
    expect(rowLi("sub-with-meta").querySelector(".inst-meta-empty")).toBeNull();

    // Empty sub-topic row follows the exact same "No info" / 「無資訊」 rule
    const emptySub = rowLi("sub-empty");
    expect(emptySub.querySelector(".inst-branch")?.textContent).toBe("↳");
    expect(emptySub.querySelector(".inst-line > .inst-cli")).toBeTruthy();
    expect(emptySub.querySelector(".inst-line2 > .inst-meta > .inst-meta-empty")?.textContent).toBe("No info");
    const descId = emptySub.querySelector("a.v-inst").getAttribute("aria-describedby");
    expect(descId).toBeTruthy();
    expect(pg.root.querySelector(`[id="${descId}"]`)?.textContent).toBe("No info");

    // zh-TW switches placeholder to exact Leader copy PASS string 「無資訊」
    i18n.setLang("zh-TW", { store: false });
    await settle(4);
    expect(emptySub.querySelector(".inst-line2 > .inst-meta > .inst-meta-empty")?.textContent).toBe("無資訊");
    expect(pg.root.querySelector(`[id="${emptySub.querySelector("a.v-inst").getAttribute("aria-describedby")}"]`)?.textContent).toBe("無資訊");

    // Detailed mode stays untouched (no .inst-meta / .inst-meta-empty)
    nav.sidebarDensityStore.set({ value: "detailed", layout: "desk" });
    await settle(4);
    expect(pg.root.querySelectorAll(".inst-meta, .inst-meta-empty").length).toBe(0);
  });

  it("CSS balances parent toggle width on non-parent compact rows and removes the 4 px .inst-text gap override on sub-topics", () => {
    const css = readFileSync(join(process.cwd(), "src", "ui", "shared", "app.css"), "utf8");
    // Sub-topic rows keep .inst-text gap: var(--s-2) so .inst-cli never shifts 4 px right
    expect(css).not.toContain(".inst-nav.compact .inst-text:has(.inst-branch)");

    // Shared toggle column width (28px desk, var(--tap) on coarse pointer after the default)
    const defIdx = css.indexOf(".inst-nav.compact { --topic-w: 28px; }");
    const coarseIdx = css.indexOf("@media (pointer: coarse) { .inst-nav.compact { --topic-w: var(--tap); } }");
    expect(defIdx).toBeGreaterThan(-1);
    expect(coarseIdx).toBeGreaterThan(defIdx);

    // Fixed toggle width + matching right-edge padding on parent vs non-parent compact rows
    expect(css).toContain(".inst-nav.compact .topic-toggle { box-sizing: border-box; width: var(--topic-w); min-width: var(--topic-w); }");
    expect(css).toContain(".inst-nav.compact .v-li:has(> .topic-toggle) > .v-inst { padding-inline-end: var(--s-2); }");
    expect(css).toContain(".inst-nav.compact:has(.topic-toggle) .v-li:not(:has(> .topic-toggle)) > .v-inst { padding-inline-end: calc(var(--s-2) + 2px + var(--topic-w)); }");
  });
});
