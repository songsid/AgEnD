/**
 * M-5725: Settings → Updates — move AgEnD update controls out of Settings → Advanced into their own
 * top-level Settings section (/settings/updates), placed right before Advanced in the Fleet group,
 * keeping old deep links (/settings/advanced#settings-update, /settings/advanced#update, /settings/update)
 * and in-app links working with no behaviour change.
 */
import { afterEach, describe, expect, it } from "vitest";
import { shellRoute, SETTINGS_SECTIONS as SERVER_SECTIONS, LEGACY_SETTINGS as SERVER_LEGACY } from "../src/web-shell-routes.js";
import { buildSettingsImpactSchema } from "../src/instance-config-impact.js";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { MiniEvent } from "./helpers/mini-dom.js";

const schema = buildSettingsImpactSchema();
const mounted: AppPage[] = [];
const realFetch = (globalThis as { fetch?: unknown }).fetch;

afterEach(async () => {
  for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); }
  (globalThis as { fetch?: unknown }).fetch = realFetch;
  const i18n = await import("/assets/app-i18n.js");
  i18n.setLang("en", { store: false });
});

function installSettingsFetch() {
  (globalThis as { fetch?: unknown }).fetch = async (path: string, init: { method?: string } = {}) => {
    const method = init.method ?? "GET";
    const body = (() => {
      if (method !== "GET") return { ok: true };
      if (path === "/api/settings/schema") return { ...schema, provider_secrets: false };
      if (path === "/api/settings/fleet/raw") return { defaults: { locale: "en" }, instances: {}, channels: [] };
      if (path === "/api/settings/classic") return { defaults: {}, channels: {} };
      if (path === "/api/settings/connections") return [];
      if (path === "/api/fleet") return { version: "2.5.1-beta.4", instances: [] };
      if (path === "/ui/update") return { admin: true, current: "2.5.1-beta.4", offer: null, checked_at: null, check_failed: false, progress: null, now: Date.now() };
      return {};
    })();
    return { ok: true, status: 200, json: async () => body };
  };
}

describe("M-5725: Settings → Updates section & deep-link compatibility", () => {
  it("places updates right before advanced in Fleet group and matches server/client routes", async () => {
    const routes = await import("/assets/app-route.js");
    const fleet = routes.SETTINGS_GROUPS.find((g: any) => g.id === "fleet");
    expect(fleet.sections.slice(-3)).toEqual(["hub", "updates", "advanced"]);
    expect(routes.SETTINGS_SECTIONS).toEqual([...SERVER_SECTIONS]);
    expect(SERVER_LEGACY.update).toBe("updates");
    expect(routes.LEGACY_SETTINGS.update).toBe("updates");

    expect(shellRoute("GET", "/settings/updates")).toEqual({ kind: "shell", route: { panel: "settings", section: "updates" } });
    expect(shellRoute("GET", "/settings/update")).toEqual({ kind: "shell", route: { panel: "settings", section: "updates" } });
    expect(routes.parseRoute("/settings/updates")).toEqual({ panel: "settings", section: "updates" });
    expect(routes.parseRoute("/settings/update")).toEqual({ panel: "settings", section: "updates" });
    expect(routes.settingsPath("updates")).toBe("/settings/updates");
    expect(routes.sectionPath("updates")).toBe("/settings/updates");
  });

  it("redirects legacy update deep links (/settings/advanced#settings-update, #update, /settings/update) without breaking /settings/advanced", async () => {
    const routes = await import("/assets/app-route.js");
    expect(routes.legacySettingsTarget("/settings/advanced", "", "#settings-update")).toBe("/settings/updates#settings-update");
    expect(routes.legacySettingsTarget("/settings/advanced", "", "#update")).toBe("/settings/updates#settings-update");
    expect(routes.legacySettingsTarget("/settings/update", "", "")).toBe("/settings/updates");
    expect(routes.legacySettingsTarget("/settings/advanced", "", "")).toBeNull();
    expect(routes.legacySettingsTarget("/settings/advanced", "", "#other")).toBeNull();

    const pg = page({ url: "http://127.0.0.1:19280/settings/advanced#settings-update" });
    mounted.push(pg);
    const nav = await import("/assets/app-nav.js");
    nav.startRouter(pg.window);
    expect(pg.window.location.pathname).toBe("/settings/updates");
    expect(pg.window.location.hash).toBe("#settings-update");
    expect(nav.navStore.get().route).toEqual({ panel: "settings", section: "updates" });

    nav.navigate("/settings/advanced");
    expect(pg.window.location.pathname).toBe("/settings/advanced");
    expect(nav.navStore.get().route).toEqual({ panel: "settings", section: "advanced" });

    nav.navigate("/settings/advanced#settings-update");
    expect(pg.window.location.pathname).toBe("/settings/updates");
    expect(pg.window.location.hash).toBe("#settings-update");
    expect(nav.navStore.get().route).toEqual({ panel: "settings", section: "updates" });

    // Clicking an old /settings/advanced#settings-update link while already on /settings/advanced also redirects.
    nav.navigate("/settings/advanced");
    const a = pg.document.createElement("a");
    a.setAttribute("href", "/settings/advanced#settings-update");
    pg.root.appendChild(a);
    a.click();
    expect(pg.window.location.pathname).toBe("/settings/updates");
    expect(pg.window.location.hash).toBe("#settings-update");
    expect(nav.navStore.get().route).toEqual({ panel: "settings", section: "updates" });

    // Same-document popstate to /settings/advanced#settings-update redirects cleanly without looping.
    nav.navigate("/settings/advanced");
    pg.window.history.pushState(null, "", "/settings/advanced#settings-update");
    const seqBeforePop = nav.navStore.get().seq;
    pg.window.dispatchEvent(new MiniEvent("popstate"));
    expect(pg.window.location.pathname).toBe("/settings/updates");
    expect(pg.window.location.hash).toBe("#settings-update");
    expect(nav.navStore.get().route).toEqual({ panel: "settings", section: "updates" });
    expect(nav.navStore.get().seq).toBe(seqBeforePop + 1);

    // Same-document hashchange to /settings/advanced#settings-update redirects once; subsequent hashchange is a no-op.
    nav.navigate("/settings/advanced");
    pg.window.history.replaceState(null, "", "/settings/advanced#settings-update");
    const seqBeforeHash = nav.navStore.get().seq;
    pg.window.dispatchEvent(new MiniEvent("hashchange"));
    expect(pg.window.location.pathname).toBe("/settings/updates");
    expect(pg.window.location.hash).toBe("#settings-update");
    expect(nav.navStore.get().seq).toBe(seqBeforeHash + 1);
    pg.window.dispatchEvent(new MiniEvent("hashchange"));
    expect(nav.navStore.get().seq).toBe(seqBeforeHash + 1);

    // Non-legacy hashes on /settings/advanced are untouched by hashchange (no redirect, no navStore bump).
    nav.navigate("/settings/advanced");
    pg.window.history.replaceState(null, "", "/settings/advanced#other");
    const seqNonLegacy = nav.navStore.get().seq;
    pg.window.dispatchEvent(new MiniEvent("hashchange"));
    expect(pg.window.location.pathname).toBe("/settings/advanced");
    expect(pg.window.location.hash).toBe("#other");
    expect(nav.navStore.get().seq).toBe(seqNonLegacy);

    // Leave guard still blocks popstate redirect when there are unsaved changes.
    const dropGuard = nav.setLeaveGuard(() => false);
    try {
      nav.navigate("/settings/advanced", { force: true });
      pg.window.history.pushState(null, "", "/settings/advanced#settings-update");
      pg.window.dispatchEvent(new MiniEvent("popstate"));
      expect(pg.window.location.pathname).toBe("/settings/advanced");
      expect(nav.navStore.get().route).toEqual({ panel: "settings", section: "advanced" });
    } finally {
      dropGuard();
    }
  });

  it("renders Version and update in Updates (EN + zh-TW) and removes it from Advanced", async () => {
    const pg = page({ url: "http://127.0.0.1:19280/settings/updates", storage: { agend_tour_done: "1" } });
    mounted.push(pg);
    installSettingsFetch();
    const { SettingsPanel } = await import("/ui/js/panel-settings.js");

    await pg.mount(h(SettingsPanel, { route: { panel: "settings", section: "updates" }, navKey: "settings:updates|1" }));
    await settle(16);
    expect(pg.root.querySelector(".s-update")).toBeTruthy();
    expect(pg.root.querySelector(".s-advanced-layout")).toBeNull();
    expect(pg.root.querySelector(".s-page-head h2")?.textContent).toBe("Updates");
    expect(pg.root.querySelector(".s-page-lead")?.textContent).toBe("Check for new versions of AgEnD and control when updates run.");

    const i18n = await import("/assets/app-i18n.js");
    i18n.setLang("zh-TW", { store: false });
    await pg.unmount();
    await pg.mount(h(SettingsPanel, { route: { panel: "settings", section: "updates" }, navKey: "settings:updates|2" }));
    await settle(16);
    expect(pg.root.querySelector(".s-page-head h2")?.textContent).toBe("更新");
    expect(pg.root.querySelector(".s-page-lead")?.textContent).toBe("檢查 AgEnD 的新版本，並決定什麼時候更新。");

    i18n.setLang("en", { store: false });
    await pg.unmount();
    await pg.mount(h(SettingsPanel, { route: { panel: "settings", section: "advanced" }, navKey: "settings:advanced|3" }));
    await settle(16);
    expect(pg.root.querySelector(".s-update")).toBeNull();
    expect(pg.root.querySelector(".s-advanced-layout")).toBeTruthy();
  });

  it("searchSettings finds Version and update under updates in both EN and zh-TW", async () => {
    const reg = await import("/ui/js/settings-registry.js");
    expect(reg.searchSettings("update").some((e: any) => e.id === "updates.update" && e.section === "updates")).toBe(true);
    expect(reg.searchSettings("更新").some((e: any) => e.id === "updates.update" && e.section === "updates")).toBe(true);
  });
});
