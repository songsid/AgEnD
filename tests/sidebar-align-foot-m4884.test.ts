/**
 * M-4884:
 * 1. Compact sidebar agent rows without meta (no reply time, no context %) keep a fixed meta column so the backend
 *    icon stays in the same column across all rows, and show "No info" (en) / 「無資訊」 (zh-TW).
 * 2. Sidebar bottom row (.side-foot.account-row) makes Settings the wide button on the left (gear + label) and the
 *    account control a compact square person-icon + corner status-dot button on the right (accessible name & tooltip
 *    "Signed in" / 「已登入」 when signed in, "Sign in" / 「登入」 when signed out; popover opens upward across the
 *    row) while preserving M-4870 .kb-open / safe-area rules.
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

async function mountSidebar(instances: any[], { lang = "en", path = "/ui", session }: { lang?: string; path?: string; session?: any } = {}) {
  const pg = page({ url: `http://127.0.0.1:19280${path}`, storage: { agend_tour_done: "1", agend_sidebar_density: "compact" } });
  mounted.push(pg);
  g.fetch = async (url: string) => {
    if (url === "/auth/session" && session) return { ok: true, status: 200, json: async () => session };
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const i18n = await import("/assets/app-i18n.js");
  i18n.setLang(lang, { store: false });
  const { startRouter } = await import("/assets/app-nav.js");
  const { applyStatus } = await import("/assets/app-store.js");
  const { Shell } = await import("/assets/app-shell.js");
  const nav = await import("/assets/instance-nav.js");
  nav.sidebarDensityStore.set({ value: "compact", layout: "desk" });
  startRouter(pg.window);
  applyStatus({ instances });
  const Stub = { Component: () => h("div", null) };
  await pg.mount(h(Shell, { panels: new Map([["chat", Stub], ["settings", Stub], ["fleet", Stub], ["needs", Stub]]), onNewInstance() {} }));
  await settle(6);
  return { pg, i18n, nav };
}

describe("M-4884: compact row fixed meta column and placeholder", () => {
  it("renders the fixed .inst-meta column with 'No info' (en) and '無資訊' (zh-TW) on rows without meta, and keeps normal rows unchanged", async () => {
    const now = Date.now();
    const { pg, i18n, nav } = await mountSidebar([
      { name: "with-meta", backend: "claude-code", status: "running", last_reply: new Date(now - 6 * 86_400_000).toISOString(), context_pct: 22 },
      { name: "paused-empty", backend: "claude-code", status: "paused", last_reply: null, last_agent_turn: null, context_pct: null },
      { name: "codex-empty", backend: "codex", status: "paused", last_reply: null, last_agent_turn: null, context_pct: null },
      { name: "time-only", backend: "codex", status: "running", last_reply: new Date(now - 18 * 86_400_000).toISOString(), context_pct: null },
    ]);

    const rowOf = (n: string) => pg.root.querySelector(`[data-agent-row="${n}"] a.v-inst`) as any;
    const emptyRow = rowOf("paused-empty");
    expect(emptyRow.querySelector(".inst-line > .inst-cli")).toBeTruthy();
    expect(emptyRow.querySelector(".inst-line2 > .inst-meta > .inst-meta-empty")?.textContent).toBe("No info");
    const descId = emptyRow.getAttribute("aria-describedby");
    expect(descId).toBeTruthy();
    expect(pg.root.querySelector(`[id="${descId}"]`)?.textContent).toBe("No info");

    // Normal rows keep their meta and never show the placeholder
    expect(rowOf("with-meta").querySelector(".inst-meta-empty")).toBeNull();
    expect(rowOf("with-meta").querySelector(".inst-meta > .inst-ctx")?.textContent).toBe("22%");
    expect(rowOf("time-only").querySelector(".inst-meta-empty")).toBeNull();
    expect(rowOf("time-only").querySelector(".inst-meta > .inst-when")?.textContent).toBe("18 d ago");

    // Switch to zh-TW: exact Leader copy PASS string 「無資訊」
    i18n.setLang("zh-TW", { store: false });
    await settle(4);
    expect(rowOf("paused-empty").querySelector(".inst-line2 > .inst-meta > .inst-meta-empty")?.textContent).toBe("無資訊");
    expect(rowOf("codex-empty").querySelector(".inst-line2 > .inst-meta > .inst-meta-empty")?.textContent).toBe("無資訊");
    expect(pg.root.querySelector(`[id="${rowOf("paused-empty").getAttribute("aria-describedby")}"]`)?.textContent).toBe("無資訊");

    // Detailed mode never adds .inst-meta or .inst-meta-empty
    nav.sidebarDensityStore.set({ value: "detailed", layout: "desk" });
    await settle(4);
    expect(pg.root.querySelectorAll(".inst-meta, .inst-meta-empty").length).toBe(0);
  });

  it("sizeMetaColumn includes .inst-meta-empty rows in --inst-meta-w measurement", async () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } });
    mounted.push(pg);
    const { sizeMetaColumn } = await import("/assets/instance-nav.js");
    const vars = new Map<string, string>();
    const fakeEl = {
      querySelectorAll: (sel: string) => sel === ".inst-meta" ? [
        { children: [{ getClientRects: () => [{ left: 140, right: 184 }], getBoundingClientRect: () => ({ left: 140, right: 184 }) }] }, // "No info" = 44px
        { children: [{ getClientRects: () => [{ left: 140, right: 176 }], getBoundingClientRect: () => ({ left: 140, right: 176 }) }] }, // "無資訊" = 36px
      ] : [],
      style: {
        getPropertyValue: (k: string) => vars.get(k) ?? "",
        setProperty: (k: string, v: string) => { vars.set(k, v); },
        removeProperty: (k: string) => { vars.delete(k); },
      },
    };
    sizeMetaColumn(fakeEl);
    expect(vars.get("--inst-meta-w")).toBe("44px");
  });
});

describe("M-4884: sidebar bottom row makes Settings wide on the left and account a small square dot button on the right", () => {
  it("renders wide Settings button first and dot-only account button second with intact accessible labels, tooltips, and popover (en and zh-TW)", async () => {
    const { fire } = await import("./helpers/mini-dom.js");
    const session = { label: "Alex", tier: "admin", expiresAt: Date.now() + 3_600_000, idleMs: 600_000 };
    const { pg, i18n } = await mountSidebar([], { path: "/settings", session });
    const foot = pg.root.querySelector("#sidebar .side-foot.account-row") as any;
    expect(foot).toBeTruthy();

    const direct = [...foot.children];
    expect(direct).toHaveLength(2);
    expect(direct[0].tagName.toLowerCase()).toBe("a");
    expect(direct[0].classList.contains("side-row")).toBe(true);
    expect(direct[0].classList.contains("side-settings")).toBe(true);
    expect(direct[0].getAttribute("href")).toBe("/settings");
    expect(direct[0].textContent.trim()).toBe("Settings");
    expect(direct[0].getAttribute("aria-current")).toBe("page");

    expect(direct[1].classList.contains("session")).toBe(true);
    const dotBtn = direct[1].querySelector("button.icon-btn.side-session-dot");
    expect(dotBtn).toBeTruthy();
    expect(dotBtn.textContent.trim()).toBe("");
    expect(dotBtn.querySelector(".side-session-ic svg")).toBeTruthy();
    expect(dotBtn.querySelector(".side-session-ic .dot.ok")).toBeTruthy();
    expect(dotBtn.getAttribute("aria-label")).toBe("Signed in");
    expect(dotBtn.getAttribute("title")).toBe("Signed in");

    // Focusable / tab order inside .side-foot puts wide Settings button before square status-dot button
    const tabbables = [...foot.querySelectorAll("a[href], button")];
    expect(tabbables[0]).toBe(direct[0]);
    expect(tabbables[1]).toBe(dotBtn);

    // Clicking the dot button opens the unchanged Session dialog
    fire(dotBtn, "click");
    await settle(6);
    const pop = direct[1].querySelector(".pop[role='dialog']");
    expect(pop).toBeTruthy();
    expect(pop.querySelector("h3")?.textContent).toContain("Signed in · Alex");

    i18n.setLang("zh-TW", { store: false });
    await settle(4);
    expect(direct[0].textContent.trim()).toBe("設定");
    expect(dotBtn.getAttribute("aria-label")).toBe("已登入");
    expect(dotBtn.getAttribute("title")).toBe("已登入");
  });

  it("shows a grey dot (no .ok) with 'Sign in' / '登入' accessible name and tooltip when signed out", async () => {
    const { pg, i18n } = await mountSidebar([], { path: "/ui" });
    const dotBtn = pg.root.querySelector("#sidebar .side-foot.account-row .session button.icon-btn.side-session-dot") as any;
    expect(dotBtn).toBeTruthy();
    expect(dotBtn.textContent.trim()).toBe("");
    expect(dotBtn.querySelector(".side-session-ic svg")).toBeTruthy();
    expect(dotBtn.querySelector(".side-session-ic .dot")).toBeTruthy();
    expect(dotBtn.querySelector(".side-session-ic .dot.ok")).toBeNull();
    expect(dotBtn.getAttribute("aria-label")).toBe("Sign in");
    expect(dotBtn.getAttribute("title")).toBe("Sign in");

    i18n.setLang("zh-TW", { store: false });
    await settle(4);
    expect(dotBtn.getAttribute("aria-label")).toBe("登入");
    expect(dotBtn.getAttribute("title")).toBe("登入");
  });

  it("keeps .inst-meta-empty styling, swapped account-row sizing, and M-4870 .kb-open / safe-area rules intact in app.css", () => {
    const css = readFileSync(join(process.cwd(), "src", "ui", "shared", "app.css"), "utf8");
    expect(css).toContain(".inst-nav.compact .inst-meta-empty { flex: none; font-size: var(--fs-xs); line-height: var(--lh-xs); color: var(--text-3); white-space: nowrap; }");
    expect(css).toContain(".account-row > .session { flex: none; }");
    expect(css).toContain(".account-row .session > .icon-btn { width: 36px; height: 36px; }");
    expect(css).toContain(".side-session-ic > .dot { position: absolute; right: -2px; bottom: -2px; width: 8px; height: 8px; box-shadow: 0 0 0 2px var(--surface); }");
    expect(css).toContain(".sidebar.fleet-side .account-row .session > .icon-btn { width: var(--tap); height: var(--tap); }");
    expect(css).toContain(".kb-open .sidebar.fleet-side { bottom: auto; height: var(--view-h, 100dvh); padding-bottom: 0; }");
    expect(css).toContain(".kb-open .sidebar.fleet-side .side-foot { display: none; }");
  });
});
