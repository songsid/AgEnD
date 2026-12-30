/**
 * #2347 §6: settings search. The registry (settings-registry.js) against what each section really draws: every field
 * with an id drawn there has an entry, and every entry's element is drawn in its section. Matching by name, config key
 * and words in both languages ("token", "語言", "port", "固定網址"). The search box: results grouped by section with
 * where they are, ↑↓ Enter Esc, "/" focuses it; a result goes to its section, focuses the field and flashes it.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";
import { fire, MiniEvent } from "./helpers/mini-dom.js";
import { buildSettingsImpactSchema } from "../src/instance-config-impact.js";

const schema = buildSettingsImpactSchema();
let p: AppPage;
const realFetch = (globalThis as any).fetch;
/** #2383 review: the message search's answer (null: an empty one), and a configuration read held until it opens. */
let searchAnswer: "404" | "throw" | null = null;
let monitoringPageAvailable=true;
let rawHold: Promise<void> | null = null;
/** The fleet's `web` as read, and the authority overview's named hostname — a named tunnel draws more fields. */
let rawWeb: Record<string, unknown> = {}, namedHost: string | null = null;
const fakeFetch = async (path: string, init: { method?: string } = {}) => {
  const method = init.method ?? "GET";
  if (path.startsWith("/ui/search")) {
    if (searchAnswer === "throw") throw new TypeError("network");
    if (searchAnswer === "404") return { ok: false, status: 404, json: async () => ({ error: "not found" }) };
  }
  if (path === "/api/settings/fleet/raw" && rawHold) { const held = rawHold; rawHold = null; await held; }
  const body = (() => {
    if (method !== "GET") return { ok: true };
    if (path === "/api/settings/schema") return { ...schema, provider_secrets: true, host_monitoring: true, host_monitoring_page: monitoringPageAvailable, host_clock: true };
    if (path === "/api/settings/fleet/raw") return { defaults: { locale: "en" }, instances: {}, channels: [{ id: "main", type: "discord", bot_token_env: "T", group_id: "1" }], web: rawWeb };
    if (path === "/api/settings/classic") return { defaults: {}, channels: { "c1": { name: "ops", instanceName: "ops-t1", channelId: "1" } } };
    if (path === "/api/settings/provider-secrets") return [{ id: "openai", display_name: "OpenAI", verifier: "available", token_present: false }];
    if (path === "/api/settings/connectors") return { servers: [], agents: [] };
    if (path === "/api/settings/connections") return [{ id: "main", token_present: true }];
    if (path === "/api/settings/hub/membership") return { enabled: false };
    if (path === "/api/settings/hub/membership?v=2") return { enabled: false, connectionCardV1: true, pairing: { state: "unpaired" } };
    if (path === "/api/settings/hub/room-history") return { ok: true, enabled: true };
    if (path === "/api/settings/web-authority") return { state: { enabled: true, loopbackOnly: false, epoch: 1 }, configured: {}, hours: { min: 1, max: 48, default: 48 }, lanHosts: [], authorized: [], ...(namedHost ? { namedHost } : {}) };
    if (path === "/api/settings/guests") return { enabled: false, chat: true, explicit: true, instances: [], connections: [], guests: [] };
    if (path === "/api/fleet") return { version: "2.4.0", instances: [] };
    // M-4267: This computer's clock (Linux).
    if (path === "/api/settings/host-clock?windows=1") return { platform: "linux", autoSync: { on: true, synchronized: true }, canSet: false, command: "sudo hwclock -s", syncing: false };
    if (path === "/ui/owner-css/state") return { active: null, pending: null, text: "", versions: [], assets: [], limits: { maxAssets: 16 } };
    // M-2738 / M-5725: an admin's page — Updates draws its "Version and update" card (updates.update).
    if (path === "/ui/update") return { admin: true, current: "2.4.0", offer: null, checked_at: null, check_failed: false, progress: null, now: Date.now() };
    if (path === "/ui/chat-copy") return { offered: true, on: true, scope: "device" };   // M-5444: where a copy is offered, the switch is drawn
    if (path.startsWith("/ui/")) return {};
    return [];
  })();
  return { ok: true, status: 200, json: async () => body };
};
let nav: any, reg: any;
beforeAll(async () => {
  p = page({ url: "http://127.0.0.1:19285/settings", storage: { agend_tour_done: "1" } }); (globalThis as any).isSecureContext = true;   // as loopback is
  (globalThis as any).fetch = fakeFetch;
  (globalThis as any).AgendPreview = { optedIn: () => false, onChange: () => () => {}, setOptIn: () => {} };
  (globalThis as any).AgendAuth = { trialSession: async () => ({ localAdmin: true }) };
  p.document.body.dataset.mode = "full";
  nav = await import("/assets/app-nav.js");
  reg = await import("/ui/js/settings-registry.js");
  // Effects (Look) are drawn with Canvas Worker effects on: every card is there to check against the registry.
  nav.startRouter(p.window);
});
afterAll(() => { p.restore(); (globalThis as any).fetch = realFetch; delete (globalThis as any).AgendPreview; delete (globalThis as any).AgendAuth; });
beforeEach(() => { monitoringPageAvailable=true;(globalThis as any).confirm = () => true; });
afterEach(async () => { await p.unmount(); });

const open = async (section: string) => {
  const { SettingsPanel } = await import("/ui/js/panel-settings.js");
  // Await the current lazy connection form so registry coverage checks its actual fields.
  if (section === "hub") { await import("/ui/js/settings-hub-connection.js"); await import("/ui/js/settings-hub-company-join.js"); }
  await p.mount(h(SettingsPanel, { route: { panel: "settings", section }, navKey: `settings:${section}|${Math.random()}` }));
  await settle(20);
  if (section === "look") for (let i = 0; i < 40 && !p.root.querySelector(".s-effects"); i++) await new Promise((r) => setTimeout(r, 25));
};
const SECTIONS = ["preferences", "look", "agents", "accounts", "connectors", "agent-defaults", "notifications", "chat", "web-dashboard", "access", "hub", "updates", "advanced"];

/** What a section draws that no entry covers, and the entries whose element it does not draw. */
async function coverage(sections: string[], skipAbsent: (e: any) => boolean = () => false) {
  const missing: string[] = [], absent: string[] = [];
  for (const section of sections) {
    await open(section);
    const body = p.root.querySelector(".p-settings .panel-body");
    const mine = reg.SETTINGS_REGISTRY.filter((e: any) => e.section === section);
    const covered = (el: any) => mine.some((e: any) => {
      const target = body.querySelector(e.target);
      if (!target) return false;
      for (let n = el; n; n = n.parentElement) if (n === target) return true;
      return false;
    });
    for (const el of body.querySelectorAll("input[id], select[id], textarea[id], fieldset[id]")) if (!covered(el)) missing.push(`${section}: #${el.id}`);
    for (const e of mine) if (!skipAbsent(e) && !body.querySelector(e.target)) absent.push(`${section}: ${e.id} (${e.target})`);
  }
  return [missing, absent];
}
/** Drawn only with a fixed hostname (a named tunnel): checked by the named-tunnel case below. */
const NAMED_ONLY = new Set(["access.public-auto-open", "access.authority-named-link"]);   // M-4051: the preview address is found without one too (its prerequisite note)
// Settings → Hub: Connect to a Hub and Hub room history are drawn only once connected/membership is on.
const MEMBER_ONLY = new Set(["hub.connect", "hub.page-sharing", "hub.room-history", "hub.account-recognition"]);

describe("#2347 §6: the registry is what Settings draws", () => {
  it("every field with an id in a section has an entry, and every entry's element is drawn in its section", async () => {
    expect(await coverage(SECTIONS, (e) => NAMED_ONLY.has(e.id) || MEMBER_ONLY.has(e.id))).toEqual([[], []]);
  }, 30_000);
  it("with a fixed hostname (a named tunnel): its own fields too — Reopen after start, Also over my named link", async () => {
    rawWeb = { public_link: { hostname: "chat.example.com", tunnel_token_env: "AGEND_CLOUDFLARE_TUNNEL_TOKEN" } }; namedHost = "chat.example.com";
    try {
      expect(await coverage(["access"])).toEqual([[], []]);
      for (const id of NAMED_ONLY) expect(p.root.querySelector(reg.SETTINGS_REGISTRY.find((e: any) => e.id === id).target), id).not.toBeNull();
    } finally { rawWeb = {}; namedHost = null; }
  }, 30_000);
  it("every entry has a name in both languages, a known section, and a unique id", async () => {
    const { SETTINGS_SECTIONS } = await import("/assets/app-route.js");
    const ids = reg.SETTINGS_REGISTRY.map((e: any) => e.id);
    const bad = reg.SETTINGS_REGISTRY.filter((e: any) => !SETTINGS_SECTIONS.includes(e.section)
      || [reg.settingLabel(e, "en"), reg.settingLabel(e, "zh-TW")].some((l: string) => !l || l.startsWith("settings.") || l.startsWith("app.") || l.startsWith("chat.")));
    expect([bad.map((e: any) => e.id), ids.length === new Set(ids).size]).toEqual([[], true]);
  });
  it.each(["prefs.theme", "device.motion", "device.css-off"])("the moved %s entry opens Look and reveals its field", async (id) => {
    const entry = reg.SETTINGS_REGISTRY.find((e: any) => e.id === id);
    expect(entry.section).toBe("look");
    await open("agents");
    reg.goToSetting(entry); await settle(4);
    await open("look");
    const target: any = p.root.querySelector(entry.target);
    const field: any = target.matches("input, select, textarea, button") ? target : target.querySelector("input, select, textarea, button");
    const closedDisclosures: any[] = [];
    for (let node = field?.parentElement; node; node = node.parentElement) if (node.tagName === "DETAILS" && !node.open) closedDisclosures.push(node);
    expect([nav.navStore.get().route, !!field, p.document.activeElement === field, closedDisclosures.length])
      .toEqual([{ panel: "settings", section: "look" }, true, true, 0]);
  });
});

describe("#2347 §6: what a search finds", () => {
  const ids = (q: string) => reg.searchSettings(q).map((e: any) => e.id);
  it("finds the Connectors section first in either language and keeps both MCP defaults", () => {
    for (const query of ["MCP", "mcp server", "MCP servers", "MCP 伺服器", "connector", "連接器",
      "AgEnD connectors", "AgEnD 連接器", "Add a connector", "新增連接器"]) {
      expect(reg.searchSettings(query)[0], query).toMatchObject({ section: "connectors", target: ".agend-connectors-intro" });
    }
    expect(ids("mcp")).toEqual(["connectors.servers", "defaults.tool-set", "defaults.agent-mode"]);
    expect(ids("mcp tools")).toEqual(["defaults.tool-set"]);
  });
  it("finds Personal assistant by either label and each example", () => {
    for (const query of ["Personal assistant", "個人助理", "Muse", "Grok Bot", "Dot", "Claude Duet"]) {
      const entry = reg.searchSettings(query).find((result: any) => result.id === "muse.access");
      expect(entry, query).toMatchObject({ section: "access", target: "#museDoor" });
      expect(reg.settingLabel(entry, "en")).toBe("Personal assistant");
      expect(reg.settingLabel(entry, "zh-TW")).toBe("個人助理");
    }
  });
  it("\"token\": the Cloudflare token, a connection's bot token and the provider API keys", () => {
    expect(ids("token")).toEqual(expect.arrayContaining(["access.cloudflare-token", "chat.new-connection", "agents.provider-keys"]));
  });
  it("AGEND-288: \"帳號\" and \"account\" find the AI accounts first — before Hub's company account", () => {
    for (const q of ["帳號", "account", "accounts", "AI 帳號"]) {
      const found = ids(q);
      expect(found[0], q).toBe("accounts.ai-accounts");
      if (found.includes("hub.company-address")) expect(found.indexOf("accounts.ai-accounts"), q).toBeLessThan(found.indexOf("hub.company-address"));
    }
  });
  it.each([
    ["claude", "accounts.ai-accounts"], ["Codex", "accounts.ai-accounts"], ["connect account", "accounts.ai-accounts"], ["CLI 登入", "accounts.ai-accounts"],
    ["新增帳號", "accounts.add"], ["預設帳號", "accounts.default"], ["default account", "accounts.default"],
    ["保持連線", "accounts.keepalive"], ["keep alive", "accounts.keepalive"],
  ])("AGEND-288: \"%s\" finds %s, which opens the AI accounts section", (q, id) => {
    expect(ids(q)).toContain(id);
    expect(reg.SETTINGS_REGISTRY.find((e: any) => e.id === id).section).toBe("accounts");
  });
  it("AGEND-288: the API key words still go to the accounts section; the browser terminal, guests and Hub are still found; \"other access settings\" is gone", () => {
    expect(reg.SETTINGS_REGISTRY.find((e: any) => e.id === "agents.provider-keys").section).toBe("accounts");
    for (const q of ["api key", "API 金鑰"]) expect(ids(q), q).toContain("agents.provider-keys");
    expect(ids("瀏覽器終端機")).toContain("access.terminal");
    expect(ids("terminal")).toContain("access.terminal");
    expect(ids("訪客")[0]).toMatch(/^guests\./);
    expect(ids("hub")[0]).toMatch(/^hub\./);
    expect([ids("other access settings"), ids("其他存取設定")]).toEqual([[], []]);
    // no entry points at a removed card
    expect(reg.SETTINGS_REGISTRY.filter((e: any) => /access-related|s-access-related|ovAccounts/.test(e.target))).toEqual([]);
  });
  it("\"語言\": the dashboard's language and the bots' reply language", () => {
    expect(ids("語言")).toEqual(expect.arrayContaining(["prefs.lang", "defaults.locale"]));
  });
  it("\"port\", \"https\", \"domain\" and \"固定網址\" find the fixed address", () => {
    const want: Record<string, string[]> = { port: ["access.origin-port"], https: ["access.hostname"], domain: ["access.hostname"],
      固定網址: ["access.hostname", "access.origin-port", "access.cloudflare-token"] };
    for (const [q, found] of Object.entries(want)) expect(ids(q), q).toEqual(expect.arrayContaining(found));
  });
  it("a setting renamed to say \"the AgEnD computer\" is found by its old name and its new one, both languages (M-5922)", () => {
    const ids = (q: string) => reg.searchSettings(q).map((e: any) => e.id);
    for (const q of ["Only this computer can authorize", "只有這台電腦可以授權", "只有這台電腦", "Only the AgEnD computer can authorize", "只有 AgEnD 電腦可以授權"]) expect(ids(q), q).toContain("access.authority-loopback");
    for (const q of ["Use this PC's Windows CLIs", "使用這台電腦 Windows 上的 CLI", "這台電腦", "Use the AgEnD computer's Windows CLIs", "使用 AgEnD 電腦 Windows 上的 CLI"]) expect(ids(q), q).toContain("runtimes.windows-cli");
  });
  it("main's newer settings are found too (the sync after #2391, #2450, #2453): by name, key and words, both languages", () => {
    const ids = (q: string) => reg.searchSettings(q).map((e: any) => e.id);
    expect(ids("dashboard access")).toContain("defaults.dashboard");
    expect(ids("defaults.dashboard")).toContain("defaults.dashboard");
    expect(ids("權限")).toContain("defaults.dashboard");
    expect(ids("reopen after restart")).toContain("access.public-auto-open");
    expect(ids("web.public_link.auto_open")).toContain("access.public-auto-open");
    expect(ids("自動開啟")).toContain("access.public-auto-open");
    expect(ids("my named link")).toContain("access.authority-named-link");
    expect(ids("固定網域")).toContain("access.authority-named-link");
    expect(ids("no expiry")).toContain("access.public-ttl");
  });
  it("by config key, by its name in the other language, every word of several; nothing for nonsense", () => {
    expect([ids("web.log_tab")[0], ids("自動暫停")[0], ids("public link minutes")[0], ids("zzqx")]).toEqual(["dash.log-tab", "defaults.auto-pause", "access.public-ttl", []]);
  });
  it("a name that starts with the query comes first; a name before a synonym (\"token\": the setting called a token)", () => {
    expect([ids("theme")[0], ids("token")[0]]).toEqual(["prefs.theme", "access.cloudflare-token"]);
  });
  it("by its name in Chinese alone (no synonym says it): \"併發\" is the startup concurrency", () => {
    expect(ids("併發")).toEqual(["defaults.concurrency"]);
  });
});

describe("#2347 §6: the search box", () => {
  const box = () => p.root.querySelector("#settingsSearch") as any;
  const key = (el: any, k: string) => { const e = new MiniEvent("keydown", { bubbles: true, cancelable: true }); (e as any).key = k; el.dispatchEvent(e); };
  it("Enter on MCP opens AgEnD connectors", async () => {
    await open("agents");
    box().value = "MCP"; fire(box(), "input"); await settle(4);
    expect(p.root.querySelector(".s-find-item.on .s-find-label")?.textContent).toBe("AgEnD connectors");
    key(box(), "Enter"); await settle(4);
    expect(nav.navStore.get().route).toEqual({ panel: "settings", section: "connectors" });
    await open("connectors");
    expect(p.root.querySelector(".agend-connectors-intro.s-flash")).toBeTruthy();
  });
  it("results grouped by section with where they are and the config key; ↑↓ moves; Enter goes there — the field focused and flashed", async () => {
    await open("agents");
    box().value = "unused hours"; fire(box(), "input"); await settle(4);
    const heads = p.root.querySelectorAll(".s-find-head").map((x: any) => x.textContent);
    const first = p.root.querySelector(".s-find-item.on");
    expect([heads, first.querySelector(".s-find-label").textContent, first.querySelector(".s-find-key").textContent, !!first.querySelector("mark")])
      .toEqual([["Fleet › Access & security"], "Sign out after unused for, hours (1–720)", "web.session.local.idle_hours", true]);
    key(box(), "Enter"); await settle(4);
    await open("access");
    const field = p.root.querySelector("#webSessionIdle");
    let row = field; while (row && !/\bfield\b/.test(row.getAttribute?.("class") || "")) row = row.parentElement;
    expect([nav.navStore.get().route, p.document.activeElement === field, /s-flash/.test(row.getAttribute("class"))])
      .toEqual([{ panel: "settings", section: "access" }, true, true]);
  });
  it("nothing found says so; Esc clears; \"/\" anywhere in Settings focuses the box", async () => {
    await open("look");
    box().value = "zzqx"; fire(box(), "input"); await settle(4);
    const none = p.root.querySelector(".s-find-none")?.textContent;
    key(box(), "Escape"); await settle(4);
    const cleared = [box().value, !!p.root.querySelector(".s-find-results")];
    box().blur?.();
    key(p.document.body, "/"); await settle(2);
    expect([none, cleared, p.document.activeElement === box()]).toEqual(["No setting matches.", ["", false], true]);
  });
});

describe("#2347 §6: the best match first", () => {
  it("\"token\": the group of the best match (Access & security: the Cloudflare token) comes first, and Enter goes there", async () => {
    await open("agents");
    const box: any = p.root.querySelector("#settingsSearch");
    box.value = "token"; fire(box, "input"); await settle(4);
    const heads = p.root.querySelectorAll(".s-find-head").map((x: any) => x.textContent);
    const e = new MiniEvent("keydown", { bubbles: true, cancelable: true }); (e as any).key = "Enter"; box.dispatchEvent(e); await settle(4);
    expect([heads[0], nav.navStore.get().route.section]).toEqual(["Fleet › Access & security", "access"]);
  });
});

describe("#2382 review: a field to fix elsewhere is named and reached from the bar", () => {
  it("an invalid public-link minutes in Access & security: in Agent defaults the bar says where, and goes there (the field focused)", async () => {
    await open("access");
    const ttl: any = p.root.querySelector("#publicWebTtl");
    ttl.value = "999"; fire(ttl, "input"); await settle(6);
    const here = p.root.querySelector(".s-pending .s-fix")?.textContent;
    await open("agent-defaults");
    const fix: any = p.root.querySelector(".s-pending button.s-fix");
    const there = fix?.textContent;
    fix.click(); await settle(4);
    await open("access");
    expect([here, there, nav.navStore.get().route.section, p.document.activeElement === p.root.querySelector("#publicWebTtl")])
      .toEqual(["Fix 1 field(s) to save", "Fix 1 field(s) in Access & security to save", "access", true]);
    p.root.querySelectorAll(".s-pending button").find((b: any) => b.textContent === "Discard").click(); await settle(6);
  });
});

describe("#2383 review: a setting asked for is reached however long the configuration takes", () => {
  for (const ms of [2400, 50]) {
    it(`the configuration read answers after ${ms} ms: the field is still focused and flashed`, async () => {
      await p.unmount();
      let release!: () => void;
      rawHold = new Promise<void>((r) => { release = r; });
      reg.goToSetting(reg.SETTINGS_REGISTRY.find((e: any) => e.id === "access.hostname"));
      const { SettingsPanel } = await import("/ui/js/panel-settings.js");
      await p.mount(h(SettingsPanel, { route: nav.navStore.get().route, navKey: `settings:access|held${ms}` }));
      await new Promise((r) => setTimeout(r, ms)); release(); await settle(20);
      const field = p.root.querySelector("#publicWebHostname");
      expect([!!field, p.document.activeElement === field]).toEqual([true, true]);
    });
  }
  it("a navigation made since, with no setting to find, cancels the one asked for", async () => {
    await p.unmount();
    let release!: () => void;
    rawHold = new Promise<void>((r) => { release = r; });
    reg.goToSetting(reg.SETTINGS_REGISTRY.find((e: any) => e.id === "access.hostname"));
    const { SettingsPanel } = await import("/ui/js/panel-settings.js");
    await p.mount(h(SettingsPanel, { route: { panel: "settings", section: "access" }, navKey: "settings:access|first" }));
    nav.navigate("/settings/access");                                  // the person went on (no search result)
    await p.mount(h(SettingsPanel, { route: { panel: "settings", section: "access" }, navKey: "settings:access|second" }));
    release(); await settle(20);
    expect(p.document.activeElement === p.root.querySelector("#publicWebHostname")).toBe(false);
  });
});

describe("#2347 §6: Ctrl K has a Settings group", () => {
  for (const answer of ["404", "throw"] as const) {
    it(`#2383 review: the message search failing (${answer === "404" ? "search off: 404" : "a dropped connection"}) leaves the settings shown, and Enter opens one`, async () => {
      searchAnswer = answer;
      try {
        const m = await import("/ui/js/search-dialog.js");
        await p.mount(h(m.SearchDialog, { preset: {}, onClose: () => {} }));
        const input: any = p.root.querySelector(".search-input");
        input.value = "cloudflare"; fire(input, "input");
        await new Promise((r) => setTimeout(r, 400)); await settle(6);
        const shown = [!!p.root.querySelector(".search-settings .search-row"), !!p.root.querySelector(".search-status.bad")];
        const e = new MiniEvent("keydown", { bubbles: true, cancelable: true }); (e as any).key = "Enter"; input.dispatchEvent(e); await settle(4);
        expect([shown, nav.navStore.get().route]).toEqual([[true, true], { panel: "settings", section: "access" }]);
      } finally { searchAnswer = null; }
    });
  }
  it("Ctrl K opens Connectors from the first MCP setting", async () => {
    const m = await import("/ui/js/search-dialog.js");
    await p.mount(h(m.SearchDialog, { preset: { q: "MCP" }, onClose() {} }));
    await settle(12);
    p.root.querySelector(".search-settings .search-row").click(); await settle(4);
    expect(nav.navStore.get().route).toEqual({ panel: "settings", section: "connectors" });
    expect(reg.takePendingSetting()).toBe(".agend-connectors-intro");
  });
  it("the settings come first, from the registry; opening one goes to it", async () => {
    const m = await import("/ui/js/search-dialog.js");
    let closed = 0;
    await p.mount(h(m.SearchDialog, { preset: {}, onClose: () => { closed++; } }));
    const input: any = p.root.querySelector(".search-input");
    input.value = "cloudflare"; fire(input, "input"); await settle(4);
    const group = p.root.querySelector(".search-settings");
    expect([group?.querySelector(".search-group-head span").textContent, group?.querySelectorAll(".search-row").length > 0,
      group?.querySelector(".search-who").textContent]).toEqual(["Settings", true, "Settings › Access & security"]);
    group.querySelector(".search-row").click(); await settle(4);
    expect([closed, nav.navStore.get().route]).toEqual([1, { panel: "settings", section: "access" }]);
  });
});

 describe('host monitoring has one visibility rule in both searches',()=>{
  for(const surface of ['Settings','Ctrl K'])it.each([false,true])('%s: '+surface+' follows the actual page capability',async enabled=>{
   monitoringPageAvailable=enabled;
   if(surface==='Settings'){
    await open('look');const input:any=p.root.querySelector('#settingsSearch');input.value='monitoring';fire(input,'input');await settle(12);
    expect([...p.root.querySelectorAll('.s-find-label')].some((n:any)=>n.textContent==='Host monitoring')).toBe(enabled);
   }else{
    const m=await import('/ui/js/search-dialog.js');await p.mount(h(m.SearchDialog,{preset:{q:'monitoring'},onClose(){}}));await settle(12);
    expect(p.root.querySelector('.search-settings')?.textContent.includes('Host monitoring')??false).toBe(enabled);
   }
   const schema={host_monitoring:true,host_monitoring_page:enabled};expect(reg.searchSettings('monitoring',schema).some((e:any)=>e.id==='host.monitoring')).toBe(enabled);
  });
 });

describe("M-4051: Preview address from search lands on Public & sharing, with or without a fixed hostname", () => {
  const box = () => p.root.querySelector("#settingsSearch") as any;
  const tab = (id: string) => (p.root.querySelector(`[data-settings-tabs=access][data-settings-tab=${id}]`) as any).hidden;
  const go = async (how: "click" | "Enter") => {
    await open("agents");
    box().value = "web.public_link.preview_hostname"; fire(box(), "input"); await settle(4);
    const first = p.root.querySelector(".s-find-item.on") as any;
    expect(first.querySelector(".s-find-label").textContent).toBe("Preview address");
    if (how === "click") fire(first, "click");
    else { const e = new MiniEvent("keydown", { bubbles: true, cancelable: true }); (e as any).key = "Enter"; box().dispatchEvent(e); }
    await settle(4);
    await open("access");
  };
  it.each(["click", "Enter"] as const)("without a fixed hostname (%s): Public & sharing opens and its prerequisite note takes focus", async (how) => {
    await go(how);
    const note = p.root.querySelector("#publicPreviewNeedsFixed") as any;
    expect([nav.navStore.get().route.section, tab("overview"), tab("sharing"), !!note, p.document.activeElement === note, /s-flash/.test(note.closest(".card").getAttribute("class"))])
      .toEqual(["access", true, false, true, true, true]);
  });
  it.each(["click", "Enter"] as const)("with a fixed hostname (%s): the editable field takes focus", async (how) => {
    rawWeb = { public_link: { hostname: "chat.example.com", tunnel_token_env: "AGEND_CLOUDFLARE_TUNNEL_TOKEN" } }; namedHost = "chat.example.com";
    try {
      await go(how);
      const field = p.root.querySelector("#publicWebPreviewHostname") as any;
      expect([tab("overview"), tab("sharing"), !!field, p.document.activeElement === field, !!p.root.querySelector("#publicPreviewNeedsFixed")])
        .toEqual([true, false, true, true, false]);
    } finally { rawWeb = {}; namedHost = null; }
  });
});
