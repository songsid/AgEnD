/**
 * M-5693: Phone ergonomics — Settings tap targets to 44 px (agent-defaults, look, web-dashboard)
 * and Fleet phone tabs show visible text labels on a horizontally scrollable row.
 * (Fleet Teams Delete into the overflow menu is covered by #6026.)
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";

const mounted: AppPage[] = [];
const realFetch = (globalThis as { fetch?: unknown }).fetch;

afterEach(async () => {
  for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); }
  (globalThis as { fetch?: unknown }).fetch = realFetch;
  const i18n = await import("/assets/app-i18n.js");
  i18n.setLang("en", { store: false });
});

describe("M-5693: Settings phone tap targets (agent-defaults, look, web-dashboard)", () => {
  it("ui-gate-tap-allowlist.json removes all 85 exemptions for agent-defaults, look, and web-dashboard", () => {
    const allow = JSON.parse(readFileSync("scripts/manual/smoke/ui-gate-tap-allowlist.json", "utf8")) as Record<string, number>;
    const remaining = Object.keys(allow).filter((k) => /^(agent-defaults|look|web-dashboard) /.test(k));
    expect(remaining).toEqual([]);
    expect(Object.keys(allow).length).toBe(21);
    expect(Object.values(allow).reduce((a, b) => a + b, 0)).toBe(27);
  });

  it("app.css enforces --tap (44px) on phone for agent-defaults, look, and web-dashboard controls", () => {
    const css = readFileSync("src/ui/shared/app.css", "utf8");
    expect(css).toContain('[data-section="agent-defaults"], [data-section="look"], [data-section="web-dashboard"]');
    expect(css).toContain('[data-section="agent-defaults"] .s-use .s-tipbtn { min-height: var(--tap); min-width: var(--tap);');
    expect(css).toContain('[data-section="agent-defaults"] .s-seg-opt { min-height: var(--tap); min-width: var(--tap); }');
    expect(css).toContain('[data-section="look"] .card-size .seg-item { min-height: var(--tap); min-width: var(--tap); }');
    expect(css).toContain('[data-section="look"] .s-look-toggle-line > label { min-height: var(--tap); min-width: var(--tap);');
    expect(css).toContain('[data-section="web-dashboard"] :is(.s-setting-details, .s-app-icon-help) > summary { min-height: var(--tap);');
    expect(css).toContain(':is([data-section="look"], [data-section="web-dashboard"]) .s-learn { position: relative; width: var(--tap); height: var(--tap);');
  });

  it("AppIconCard hides the backing #s-app-icon-file input so only the Choose button is a tap target", () => {
    const src = readFileSync("src/ui/settings-appearance.js", "utf8");
    expect(src).toContain('<input ref=${file} type="file" hidden id="s-app-icon-file"');
  });

  it("ModsCard uses a focusable button wired to a sibling hidden file input and drops the dead CSS rule", async () => {
    const pg = page({ url: "http://127.0.0.1:19280/settings/look" });
    mounted.push(pg);
    (globalThis as { fetch?: unknown }).fetch = async () => ({ ok: true, status: 200, json: async () => ({ mods: [], staged: null, proposals: [] }) });
    const { ModsCard } = await import("/ui/js/settings-mods.js");
    await pg.mount(h(ModsCard, {}));
    await settle(4);

    expect(pg.root.querySelector(".s-mod-import > label.btn")).toBeNull();
    const btn = pg.root.querySelector('.s-mod-import > button.btn[type="button"]') as any;
    const input = pg.root.querySelector('.s-mod-import > input[type="file"]') as any;
    expect(btn).toBeTruthy();
    expect(btn.disabled).toBe(false);
    expect(btn.hidden).toBe(false);
    expect(btn.getAttribute("tabindex")).toBeNull();
    expect(btn.textContent).toContain("Import a mod file");
    expect(input).toBeTruthy();
    expect(input.hidden).toBe(true);
    let clicked = 0;
    input.click = () => { clicked += 1; };
    btn.click();
    expect(clicked).toBe(1);

    const css = readFileSync("src/ui/shared/app.css", "utf8");
    expect(css).toContain('[data-section="look"] .s-mod-import > .btn { min-height: var(--tap); }');
    expect(css).not.toContain(".s-mod-import > label.btn > input.sr-only");
  });

  it("English Settings search hint has no Chinese word (Art locale fix)", () => {
    const strings = readFileSync("src/ui/settings-strings.js", "utf8");
    expect(strings).toContain('searchSettings: "Search settings"');
    expect(strings).not.toContain("token, 語言");
  });
});

describe("M-5693: Fleet phone tabs show visible labels", () => {
  async function mountFleet(tab: string, opts: { narrow?: boolean; lang?: "en" | "zh-TW" } = {}) {
    const pg = page({ url: `http://127.0.0.1:19280/ui/fleet/${tab}`, storage: { agend_tour_done: "1" }, matchNarrow: opts.narrow });
    mounted.push(pg);
    (globalThis as { fetch?: unknown }).fetch = async () => ({ ok: true, status: 200, json: async () => ({ schedules: [], teams: {}, general: null, instances: [] }) });
    const i18n = await import("/assets/app-i18n.js");
    if (opts.lang) i18n.setLang(opts.lang, { store: false });
    const { startRouter } = await import("/assets/app-nav.js");
    const { applyStatus, appStore } = await import("/assets/app-store.js");
    const { Shell } = await import("/assets/app-shell.js");
    // @ts-expect-error — JS module without .d.ts
    const { FleetPanel } = await import("../src/ui/panel-fleet.js");
    appStore.set({ viewOnly: false });
    startRouter(pg.window);
    applyStatus({ instances: [{ name: "alpha", status: "running", backend: "claude-code", tags: [] }] });
    await pg.mount(h(Shell, { panels: new Map<string, unknown>([["fleet", { Component: FleetPanel }]]), onNewInstance() {} }));
    await settle(6);
    return pg;
  }

  it("renders visible text labels alongside icons in Fleet phone tabs (EN)", async () => {
    const en = await mountFleet("schedules", { narrow: true, lang: "en" });
    const enLabels = [...en.root.querySelectorAll(".fleet-phone-tabs > a > span")].map((s: any) => s.textContent.trim());
    expect(enLabels).toEqual(expect.arrayContaining(["Tasks", "Schedules", "Teams", "Org chart", "Cache", "Usage", "Authorizations"]));

    const css = readFileSync("src/ui/shared/app.css", "utf8");
    expect(css).not.toMatch(/\.fleet-phone-tabs \.seg-item span \{[^}]*clip:/);
    expect(css).not.toMatch(/\.p-fleet\b[^{]*\.seg-item[^{]*span\s*\{[^}]*clip:/);
    expect(css).not.toContain(".p-fleet .seg-item:not(.active) > span");
    expect(css).toMatch(/\.p-fleet > \.panel-head \.fleet-phone-tabs \{[^}]*overflow-x: auto/);
  });

  it("renders visible text labels alongside icons in Fleet phone tabs (zh-TW)", async () => {
    const zh = await mountFleet("schedules", { narrow: true, lang: "zh-TW" });
    const zhLabels = [...zh.root.querySelectorAll(".fleet-phone-tabs > a > span")].map((s: any) => s.textContent.trim());
    expect(zhLabels).toEqual(expect.arrayContaining(["任務", "排程", "團隊", "組織圖", "快取", "用量", "授權"]));
  });
});
