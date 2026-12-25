/**
 * M-5374 (the user, 12-23): on a busy host Settings and a chat's history stayed blank for seconds. Every wait says so on screen, at once and
 * under the page's own title, and never reads as "empty". Settings asks for its data in two rounds, not one request after another.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";

type Reply = { status?: number; body?: unknown; throws?: boolean };
let p: AppPage, i18n: any, app: any, chat: any, settings: any, shell: any;
/** Every request waits until the test answers it, as on a server whose main thread is frozen. */
let waiting: Array<{ path: string; reply: (r: Reply) => void }> = [], asked: string[] = [];
const fetchFake = (url: string) => new Promise<any>((resolve, reject) => {
  const path = String(url).replace("http://127.0.0.1:19280", "");
  asked.push(path);
  waiting.push({ path, reply: (r) => (r.throws ? reject(new TypeError("Failed to fetch")) : resolve({ ok: (r.status ?? 200) < 300, status: r.status ?? 200, json: async () => r.body ?? {} })) });
});
/** The server comes back: everything it was asked so far is answered. */
const thaw = async (answer: (path: string) => Reply = () => ({})) => { const now = waiting; waiting = []; for (const w of now) w.reply(answer(w.path)); await settle(15); return now.map((w) => w.path); };
const stream = { on: () => () => {} };

beforeAll(async () => {
  p = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } });
  (globalThis as any).fetch = fetchFake;
  i18n = await import("/assets/app-i18n.js"); app = await import("/assets/app-store.js"); shell = await import("/assets/app-shell.js");
  chat = await import("/ui/js/panel-chat.js"); settings = await import("/ui/js/panel-settings.js");
  chat.boot({ stream, boot: null, deps: { fetch: fetchFake } });
});
beforeEach(() => { waiting = []; asked = []; });
afterEach(async () => { await p.unmount(); i18n.setLang("en"); });
afterAll(() => { p.restore(); delete (globalThis as any).fetch; });
const q = (s: string) => p.root.querySelector(s) as any;
const text = () => p.root.textContent ?? "";
const WAIT: Record<string, string> = { en: "Loading…", "zh-TW": "載入中…" };
const agent = (name: string, more = {}) => ({ name, status: "running", state: "idle", execution_state: "idle", ...more });

describe("M-5374: a page whose code has not arrived yet", () => {
  for (const [lang, panel, title] of [["en", "settings", "Settings"], ["zh-TW", "settings", "設定"], ["en", "fleet", "Fleet"], ["zh-TW", "needs", "等你處理"]] as const)
    it(`${lang} ${panel}: its title and "${WAIT[lang]}" are there at once, then the page takes their place`, async () => {
      i18n.setLang(lang);
      let arrive!: (c: unknown) => void;
      const panels = new Map([[panel, { load: () => new Promise((r) => { arrive = r; }) }]]);
      await p.mount(h(shell.Outlet, { route: { panel }, seq: 1, panels })); await settle(5);
      expect(q(".panel-head").textContent).toContain(title);
      expect(q(".skeleton .sk-say").textContent).toBe(WAIT[lang]);
      arrive(() => h("div", { class: "the-page" }, "ready")); await settle(5);
      expect([!!q(".the-page"), !!q(".skeleton")]).toEqual([true, false]);
    });
  it("an agent's page names the agent", async () => {
    app.applyStatus({ uptime: 1, connections: 0, instances: [agent("atlas", { display_name: "Atlas" })] });
    await p.mount(h(shell.Outlet, { route: { panel: "log", instance: "atlas" }, seq: 1, panels: new Map([["log", { load: () => new Promise(() => {}) }]]) })); await settle(5);
    expect(q(".panel-head").textContent).toContain("Atlas"); expect(text()).toContain(WAIT.en);
  });
});

describe("M-5374: Settings while the server does not answer", () => {
  const lease = { current: () => true, fetch: fetchFake };
  const schema = { impacts: {}, order: ["now", "instance", "fleet"], host_alert_defaults: { load: 1 } };
  it("draws its title, its sections and the wait before any answer", async () => {
    await p.mount(h(settings.SettingsPanel, { route: { panel: "settings", section: "agents" }, navKey: "s|1|en" })); await settle(5);
    expect(q(".panel-head").textContent).toContain("Settings"); expect(p.root.querySelectorAll(".s-nav a").length).toBeGreaterThan(8);
    expect(q("[data-settings-section] .sk-say").textContent).toBe(WAIT.en);
  });
  it("asks in two rounds: a server that freezes holds it up twice at most, not once per request", async () => {
    const done = vi.fn(), all = settings.loadAll(lease).then(done); await settle(5);
    expect([...asked].sort()).toEqual(["/api/fleet", "/api/profiles", "/api/settings/classic", "/api/settings/connections", "/api/settings/fleet/raw", "/api/settings/schema"]);
    await thaw((path) => ({ body: path.endsWith("/schema") ? schema : path.endsWith("/connections") ? [{ id: "dc" }] : path === "/api/fleet" ? { instances: [], version: "2.5.0" } : {} }));
    expect(done).not.toHaveBeenCalled();
    expect(await thaw((path) => ({ body: path.endsWith("/host-alerts") ? { on: true } : [{ id: "key" }] }))).toEqual(["/api/settings/fleet/host-alerts", "/api/settings/provider-secrets"]);
    await all;
    expect(done.mock.calls[0]![0]).toMatchObject({ connections: [{ id: "dc" }], hostAlerts: { on: true }, providerOk: true, providerSecrets: [{ id: "key" }], fleetUp: true, version: "2.5.0" });
  });
  /** Answers what is waiting for one path; everything else goes on waiting. */
  const reply = async (path: string, r: Reply) => { const w = waiting.find((x) => x.path === path)!; waiting = waiting.filter((x) => x !== w); w.reply(r); await settle(15); };
  const errorShown = () => [!!q("[data-settings-section] .error-state"), !!q("[data-settings-section] .sk-say")];
  const open = async () => { await p.mount(h(settings.SettingsPanel, { route: { panel: "settings", section: "agents" }, navKey: "s|1|en" })); await settle(5); };
  it("a config that can't be read is said at once, while another answer never comes", async () => {
    const bad = settings.loadAll(lease); await settle(5); await reply("/api/settings/fleet/raw", { status: 503 });
    expect(await bad).toEqual({ error: true }); expect(waiting.map((w) => w.path)).toContain("/api/profiles");
    waiting = []; await open(); await reply("/api/settings/fleet/raw", { status: 503 }); expect(errorShown()).toEqual([true, false]);
    await reply("/api/profiles", { throws: true }); expect(errorShown()).toEqual([true, false]);
  });
  it("a connection that drops shows the error with Retry, and Retry loads the page", async () => {
    await open(); await reply("/api/profiles", { throws: true }); expect(errorShown()).toEqual([false, true]);
    await reply("/api/settings/fleet/raw", { body: {} }); expect(errorShown()).toEqual([true, false]);
    waiting = []; q("[data-settings-section] .error-state button").click(); await settle(5);
    const answer = (path: string): Reply => ({ body: path.endsWith("/schema") ? { ...schema, host_alert_defaults: undefined, provider_secrets: false } : path === "/api/fleet" ? { instances: [], version: "2.5.0" } : {} });
    await thaw(answer); await thaw(answer); expect(errorShown()).toEqual([false, false]);
  });
  it("a connection that drops after Settings closed changes nothing", async () => {
    await open(); const late = waiting; waiting = []; await p.unmount();
    for (const w of late) w.reply({ throws: true }); await settle(15); expect(p.root.childNodes.length).toBe(0); expect(waiting).toEqual([]);
  });
  it("an agent's own Settings page: a connection that drops is an error there too, and a later failure keeps what is shown", async () => {
    const details = await import("/ui/js/agent-details-settings.js" as string), live = { ...lease, hold: () => {}, timeout: () => 0, interval: () => 0, clear: () => {}, on: () => {} }; let got: any;
    function Page() { got = details.useAgentSettings({ name: "atlas", lease: live, enabled: true, navKey: "d|1|en" }); return h("div", null); }
    await p.mount(h(Page, null)); await vi.waitFor(() => expect(waiting.map((w) => w.path)).toContain("/api/profiles"));
    await reply("/api/profiles", { throws: true }); await reply("/api/settings/fleet/raw", { body: {} }); expect(got.data).toEqual({ error: true });
    const answer = (path: string): Reply => ({ body: path.endsWith("/schema") ? { provider_secrets: false } : path === "/api/fleet" ? { instances: [], version: "2.5.0" } : {} });
    waiting = []; void got.reload(); await settle(5); await thaw(answer); await thaw(answer); expect(got.data.version).toBe("2.5.0");
    waiting = []; const again = got.reload(); await settle(5); await thaw(() => ({ throws: true })); expect(await again).toBe(false); expect(got.data.version).toBe("2.5.0");
  });
  it("asks for alerts and keys only where the schema offers them; a config that can't be read is an error", async () => {
    let got: any; const all = settings.loadAll(lease).then((r: any) => { got = r; }); await settle(5);
    await thaw((path) => ({ body: path.endsWith("/schema") ? { provider_secrets: false } : {} })); await all;
    expect([asked.length, got.providerOk, "hostAlerts" in got]).toEqual([6, false, false]);
    const bad = settings.loadAll(lease); await settle(5); await thaw((path) => (path.endsWith("/fleet/raw") ? { status: 503 } : {}));
    expect(await bad).toEqual({ error: true });
  });
});

describe("M-5374: a chat's first history read while the server does not answer", () => {
  const row = (instance: string, id: number, body: string) => ({ instance, boot: "b0", id, role: "agent", sender: instance, text: body, ts: "2026-12-23T03:00:00.000Z" });
  const history = (messages: unknown[]) => (path: string): Reply => ({ body: path.startsWith("/ui/history?") ? { messages } : {} });
  const open = async (name: string) => {
    app.applyStatus({ uptime: 1, connections: 0, instances: [agent(name)] });
    await p.mount(h(chat.ChatPanel, { route: { panel: "chat", instance: name }, navKey: `chat:${name}|1|${i18n.lang()}` })); await settle(10);
  };
  for (const [lang, name, empty] of [["en", "slow", "Type a task below."], ["zh-TW", "slow-zh", "在下方輸入"]] as const)
    it(`${lang}: says "${WAIT[lang]}", never that the chat is empty; the messages take its place`, async () => {
      i18n.setLang(lang); await open(name);
      expect(chat.store.historyState(name)).toBe("first");
      expect(q(".p-chat .sk-say").textContent).toBe(WAIT[lang]); expect(q(".p-chat .empty")).toBeNull(); expect(text()).not.toContain(empty);
      await thaw(history([row(name, 1, "hello from before")]));
      expect([q(".p-chat .sk-say"), chat.store.historyState(name), text().includes("hello from before")]).toEqual([null, "", true]);
    });
  for (const lang of ["en", "zh-TW"])
    it(`${lang}: before the first agent status is in, the chat says "${WAIT[lang]}" under a header that is still to come, never the raw id (M-5491)`, async () => {
      i18n.setLang(lang); const ready = app.appStore.get().ready; app.appStore.set({ ready: false });
      try {
        await p.mount(h(chat.ChatPanel, { route: { panel: "chat", instance: "early" }, navKey: `chat:early|1|${lang}` })); await settle(10);
        expect(q(".panel-head").textContent).not.toContain("early"); expect(q(".panel-head .name-to-come")).not.toBeNull(); expect(q(".p-chat .sk-say").textContent).toBe(WAIT[lang]);
      } finally { await p.unmount(); app.appStore.set({ ready }); }
    });
  it("a chat that is really empty says so only once the answer is in", async () => {
    await open("blank"); expect(q(".p-chat .empty")).toBeNull();
    await thaw(history([])); expect(q(".p-chat .empty")).not.toBeNull(); expect(q(".p-chat .sk-say")).toBeNull();
  });
  it("a message that comes live meanwhile is shown, with no bars over it", async () => {
    await open("live"); chat.store.ingest(row("live", 9, "just now")); await settle(10);
    expect([text().includes("just now"), q(".p-chat .sk-say")]).toEqual([true, null]);
    await thaw(history([row("live", 8, "earlier"), row("live", 9, "just now")])); expect(text()).toContain("earlier");
  });
  it("a first read that fails still says so (M-5223)", async () => {
    await open("broken"); await thaw((path) => (path.startsWith("/ui/history?") ? { throws: true } : {}));
    expect([chat.store.historyState("broken"), !!q(".p-chat .error-state"), q(".p-chat .sk-say")]).toEqual(["failed", true, null]);
  });
});
