/**
 * M-4053 (Ridge's Settings review M-4049, #3 #7 #8), on the real SettingsPanel with every request answered in memory:
 * - #3 the leave question counts unsaved changes as the Save bar does (two "You" preferences are one staged entry
 *   carrying count 2: the question said 1 while the bar said 2); Cancel keeps both, Discard drops both.
 * - #8 each list's filter says what it filters: agents, or connections and ClassicBot rooms; an empty connection or
 *   room filter says so and offers Clear filter; a Fleet with no connection offers New connection.
 * - #7 AI accounts & keys says where each lives in one sentence: accounts per computer, provider API keys on the host.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const originalFetch = globalThis.fetch;
let channels: any[] = [], classicChannels: Record<string, unknown> = {};
let p: AppPage, Panel: any, app: any, apply: any, nav: any, prefs: any, i18n: any;

beforeAll(async () => {
  p = page({ url: "http://127.0.0.1:19280/settings/agents", storage: { agend_lang: "en", agend_tour_done: "1", agend_prefs_synced: "1" } });
  globalThis.fetch = (async (path: string, init: any = {}) => {
    let body: any = {}, status = 200;
    if (path === "/api/settings/schema") body = { provider_secrets: false, impacts: {}, order: ["now", "instance", "fleet"] };
    else if (path === "/api/settings/fleet/raw") body = { defaults: { backend: "codex" }, instances: { worker: { backend: "codex" } }, channels: structuredClone(channels) };
    else if (path === "/api/fleet") body = { version: "2.3.5-alpha", instances: [{ name: "worker", status: "running" }] };
    else if (path === "/api/settings/classic") body = { defaults: {}, channels: structuredClone(classicChannels) };
    else if (["/api/settings/connections", "/api/profiles", "/api/settings/pending"].includes(path)) body = [];
    else if (path === "/ui/backend-login") body = { targets: [], login: null };
    else if (String(path).startsWith("/api/prefs")) body = { values: {}, rev: 1 };
    else status = 404;
    if (init.method && init.method !== "GET" && !String(path).startsWith("/api/prefs")) throw new Error(`unexpected write ${init.method} ${path}`);
    return { ok: status === 200, status, json: async () => body, text: async () => JSON.stringify(body) };
  }) as any;
  ({ SettingsPanel: Panel } = await import("/ui/js/panel-settings.js"));
  app = await import("/assets/app-store.js");
  apply = await import("/ui/js/settings-apply.js");
  nav = await import("/assets/app-nav.js");
  prefs = await import("/assets/app-prefs.js");
  i18n = await import("/assets/app-i18n.js");
  nav.startRouter(p.window);
  i18n.setLang("en", { store: false });
});
async function show(section: string, lang = "en") {
  await p.unmount();
  i18n.setLang(lang, { store: false });
  apply.resetOperation();
  app.appStore.set({ pendingChanges: [], windowsCli: false });
  p.window.history.replaceState(null, "", `/settings/${section}`);
  await p.mount(h(Panel, { route: { panel: "settings", section }, navKey: `settings:${section}|1|${lang}` }));
  await settle(8);
}
beforeEach(() => { channels = []; classicChannels = {}; (globalThis as any).confirm = undefined; });
afterEach(async () => { prefs.discardHeldPrefs?.(); await p.unmount(); (globalThis as any).confirm = undefined; });
afterAll(() => { p.restore(); globalThis.fetch = originalFetch; i18n.setLang("en", { store: false }); });

const text = (sel: string) => p.root.querySelector(sel)?.textContent.trim();
async function filter(value: string) { const input = p.root.querySelector(".s-toolbar input"); input.value = value; fire(input, "input"); await settle(4); }

describe("#3 the leave question counts what the Save bar counts", () => {
  it("two preference edits: bar and question both say 2; Cancel keeps both, Discard drops both", async () => {
    await show("look");
    prefs.savePref("theme", "dark"); prefs.savePref("card.size", "l");
    await settle(8);
    expect(prefs.heldPrefsCount()).toBe(2);
    expect(text(".s-pending strong")).toBe("2 unsaved change(s)");
    const asked: string[] = [];
    (globalThis as any).confirm = (message: string) => { asked.push(message); return false; };
    nav.navigate("/ui/fleet"); await settle(8);
    expect(asked).toEqual(["Discard 2 unsaved change(s)?"]);
    expect([prefs.heldPrefsCount(), text(".s-pending strong")]).toEqual([2, "2 unsaved change(s)"]);
    (globalThis as any).confirm = (message: string) => { asked.push(message); return true; };
    nav.navigate("/ui/fleet"); await settle(8);
    expect(asked).toEqual(["Discard 2 unsaved change(s)?", "Discard 2 unsaved change(s)?"]);
    expect(prefs.heldPrefsCount()).toBe(0);
  });
  it("zh-TW says the same number", async () => {
    await show("look", "zh-TW");
    prefs.savePref("theme", "dark"); prefs.savePref("card.size", "l");
    await settle(8);
    const asked: string[] = [];
    (globalThis as any).confirm = (message: string) => { asked.push(message); return false; };
    nav.navigate("/ui/fleet"); await settle(8);
    expect([text(".s-pending strong"), asked]).toEqual(["2 項變更未儲存", ["要捨棄 2 項未儲存的變更嗎？"]]);
  });
});

describe("#8 each filter names its list", () => {
  it("Agents filters agents", async () => {
    await show("agents");
    expect(p.root.querySelector(".s-toolbar input").getAttribute("placeholder")).toBe("Filter agents…");
  });
  it("an unmatched connection and room filter says connections and rooms, and Clear filter clears it", async () => {
    channels = [{ id: "main", type: "discord", group_id: "123", bot_token_env: "DISCORD_TOKEN" }];
    classicChannels = { room1: { name: "lobby", instanceName: "classic-lobby" } };
    await show("chat");
    expect(p.root.querySelector(".s-toolbar input").getAttribute("placeholder")).toBe("Filter connections and ClassicBot rooms…");
    await filter("absent-example");
    const empties = p.root.querySelectorAll(".s-chat-empty");
    expect(empties.map((e: any) => e.querySelector("p").textContent)).toEqual(['No connections match "absent-example".', 'No ClassicBot rooms match "absent-example".']);
    expect(p.root.textContent).not.toContain("No agents match");
    empties[0].querySelector("button").click(); await settle(4);
    expect(p.root.querySelector(".s-toolbar input").value).toBe("");
    expect(p.root.querySelectorAll(".s-chat-empty")).toHaveLength(0);
  });
  it("a Fleet with no connection offers New connection", async () => {
    await show("chat");
    const empty = p.root.querySelector(".s-chat-connections .s-chat-empty");
    expect(empty.querySelector("p").textContent).toBe("No bots configured.");
    expect(empty.querySelector("button").textContent).toContain("New connection");
  });
  it("zh-TW", async () => {
    channels = [{ id: "main", type: "discord", group_id: "123", bot_token_env: "DISCORD_TOKEN" }];
    await show("chat", "zh-TW");
    expect(p.root.querySelector(".s-toolbar input").getAttribute("placeholder")).toBe("篩選連線與 ClassicBot 房間…");
    await filter("absent-example");
    expect(p.root.querySelector(".s-chat-connections .s-chat-empty p").textContent).toBe("沒有符合「absent-example」的連線。");
    expect(p.root.querySelector(".s-chat-connections .s-chat-empty button").textContent).toBe("清除篩選");
  });
});

describe("#7 one sentence for where accounts and keys live", () => {
  const t = (lang: string, key: string) => { i18n.setLang(lang, { store: false }); const v = i18n.t(`settingsLayout.${key}`); i18n.setLang("en", { store: false }); return v; };
  it("accounts per computer, provider API keys on the host, in both locales; nothing says keys are on paired computers", () => {
    expect(t("en", "lead_accounts")).toBe("Manage AI accounts per computer. Provider API keys are stored on the AgEnD host.");
    expect(t("zh-TW", "lead_accounts")).toBe("AI 帳號依電腦管理。供應商 API 金鑰儲存在 AgEnD 主機上。");
    for (const key of ["lead_accounts", "aiHostScope", "aiAccountsHint", "apiKeysHint"]) {
      expect(t("en", key), key).not.toMatch(/keys?\b[^.]*paired computers|Credentials on the AgEnD host and paired/);
      expect(t("zh-TW", key), key).not.toMatch(/金鑰[^。]*已配對|已配對電腦上的憑證/);
    }
    expect([t("en", "apiKeysHint"), t("zh-TW", "apiKeysHint")]).toEqual(["Stored on the AgEnD host, for supported provider integrations.", "儲存在 AgEnD 主機上，供支援的供應商整合功能使用。"]);
  });
});
