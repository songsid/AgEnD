import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

let client: any, shell: any, router: any, i18n: any, hubPanel: any;
const mounted: AppPage[] = [];
const g = globalThis as any;
const APP_ID = "a1111111-1111-4111-8111-111111111111";
const MY_AGENTS = "/ui/hub/exposures";
const AI_APPS = MY_AGENTS + "?section=ai-apps";
const LEGACY_APPS = "/ui/hub?view=ai-apps";
const until = async (fn: () => unknown, n = 200) => { for (let i = 0; i < n && !fn(); i++) await settle(5); };
beforeAll(async () => {
  const pg = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } });
  g.fetch = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" });
  router = await import("/assets/app-nav.js"); shell = await import("/assets/app-shell.js"); i18n = await import("/assets/app-i18n.js");
  client = await import("/ui/js/hub-client.js"); hubPanel = await import("/ui/js/panel-hub.js");
  pg.restore();
});
afterEach(async () => { for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } client.setHubClient(null); i18n.setLang("en", { store: false }); });

async function hub(o: { features?: string[]; path?: string; lang?: string; narrow?: boolean; connected?: boolean } = {}) {
  for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); }   // one page at a time
  const session = { signedIn: true, displayName: "Alex", login: "alex", admin: false, csrf: "c".repeat(64), features: o.features ?? [] };
  let connected = o.connected ?? false;
  client.setHubClient(client.createHubWebClient({ fetchImpl: async (path: string, init: any = {}) => {
    const key = `${init.method || "GET"} ${path.split("?")[0]}`;
    if (key === `DELETE /hub/v1/me/ai-apps/${APP_ID}`) connected = false;
    const json = key === "GET /hub/v1/session" ? session : key === "GET /hub/v1/rooms" ? { rooms: [] } : key === "GET /hub/v1/exposures" ? { mine: [], askable: [] }
      : key === "GET /hub/v1/me/fleets" ? { fleets: [] }
      : key === "GET /hub/v1/me/ai-apps" ? { apps: connected ? [{ id: APP_ID, name: "Example AI", scopes: ["rooms:read"], connectedAt: Date.now(), lastUsedAt: Date.now() }] : [], address: "https://hub.example.com/mcp", available: true }
      : key === "GET /hub/v1/mcp/consent" ? { name: "Example consent", scopes: ["rooms:read"], redirectOrigin: "http://127.0.0.1:3060" }
      : {};
    return { ok: true, status: 200, json: async () => json, headers: { get: () => null } };
  } }));
  hubPanel.resetHubSession();
  i18n.setLang(o.lang ?? "en", { store: false });
  const pg = page({ url: `http://127.0.0.1:19280${o.path ?? "/ui/hub"}`, storage: { agend_tour_done: "1" }, matchNarrow: o.narrow });
  pg.document.body.setAttribute("data-hub", "hub"); pg.document.body.setAttribute("data-hub-name", "Team Hub");
  mounted.push(pg);
  router.startRouter(pg.window);
  await pg.mount(h(shell.Shell, { panels: new Map([["hub", { Component: hubPanel.HubPanel }]]), onNewInstance() {} }));
  await until(() => pg.root.querySelector("#sidebar .hub-side-rooms .side-new"));
  await settle(10);
  return pg;
}
const rows = (pg: AppPage) => [...pg.root.querySelectorAll("#sidebar .side-nav .side-row")].map((a: any) => ({
  label: a.querySelector(".grow")?.textContent, href: a.getAttribute("href"), active: a.classList.contains("active"), current: a.getAttribute("aria-current") }));
const named = (pg: AppPage, label: string) => rows(pg).find((r) => r.label === label);

async function loadedAppsStyle(pg: AppPage) {
  await until(() => pg.document.querySelector("link[data-hub-apps-css]"));
  const css = pg.document.querySelector("link[data-hub-apps-css]");
  expect(css).not.toBeNull();
  fire(css!, "load");
}

describe("S-326: My AI apps on My agents", () => {
  it("puts My agents after Chats in the sidebar and omits a separate AI apps row", async () => {
    for (const features of [[], ["mcp-apps-v1"]]) {
      const pg = await hub({ features });
      expect(rows(pg).map(row => row.label).slice(0, 2)).toEqual(["Chats", "My agents"]);
      expect(named(pg, "My agents")).toMatchObject({ href: MY_AGENTS, active: false });
      expect(named(pg, "My AI apps")).toBeUndefined();
    }
  });

  it("replaces a legacy apps route with the My agents section in the running UI", async () => {
    for (const features of [[], ["mcp-apps-v1"]]) {
      const pg = await hub({ features, path: LEGACY_APPS });
      await until(() => pg.root.querySelector("[data-hub-owner-pointer]"));
      expect(pg.window.location.pathname + pg.window.location.search).toBe(AI_APPS);
      expect(named(pg, "My agents")).toMatchObject({ active: true, current: "page" });
      expect(!!pg.root.querySelector("#my-ai-apps")).toBe(features.length > 0);
    }
  });

  it("keeps the dedicated OAuth consent page and its request, with a gated return flow", async () => {
    const path = "/ui/hub?view=app-consent&request=owned";
    const pg = await hub({ features: ["mcp-apps-v1"], path });
    await loadedAppsStyle(pg);
    await until(() => pg.root.textContent?.includes("Example consent"));
    expect(pg.root.querySelector(".p-hub-ai-apps .card")?.textContent).toContain("Example consent");
    expect(pg.window.location.pathname + pg.window.location.search).toBe(path);
    expect(named(pg, "Chats")?.active).toBe(false);
    expect(pg.root.querySelector("#my-ai-apps")).toBeNull();
    const off = await hub({ path });
    expect(off.root.querySelector(".p-hub-ai-apps")).toBeNull();
    expect(named(off, "Chats")?.active).toBe(true);
  });

  it("nests the existing connect and list cards above Shared agents in both languages", async () => {
    for (const [lang, title, apps, connect, list, shared] of [
      ["en", "My agents", "My AI apps", "Connect your app", "Connected apps", "Shared agents"],
      ["zh-TW", "我的 Agent", "我的 AI App", "連接你的 App", "已連接的 App", "分享的 Agent"],
    ]) {
      const pg = await hub({ features: ["mcp-apps-v1"], path: AI_APPS, lang });
      await loadedAppsStyle(pg);
      await until(() => pg.root.querySelectorAll("#my-ai-apps .card h3").length === 2);
      expect(pg.root.querySelector("main h1")?.textContent).toBe(title);
      expect(pg.root.querySelector("#my-ai-apps h2")?.textContent).toBe(apps);
      expect([...pg.root.querySelectorAll("#my-ai-apps .card h3")].map(node => node.textContent)).toEqual([connect, list]);
      expect([...pg.root.querySelectorAll("[data-hub-owner-pointer] > section > h2")].slice(0, 2).map(node => node.textContent))
        .toEqual([apps, shared]);
    }
  });

  it("one click on My agents in the phone drawer opens the page and keeps Disconnect", async () => {
    const pg = await hub({ features: ["mcp-apps-v1"], narrow: true, connected: true });
    const link = pg.root.querySelector(`#sidebar .side-nav a[href="${MY_AGENTS}"]`);
    expect(link).not.toBeNull();
    fire(link, "click");
    await loadedAppsStyle(pg);
    await until(() => pg.root.querySelector("#my-ai-apps .hub-app-disconnect"));
    expect(pg.window.location.pathname).toBe(MY_AGENTS);
    expect(named(pg, "My agents")?.active).toBe(true);
    expect(pg.root.querySelector("#my-ai-apps .hub-app-entry")?.textContent).toContain("Example AI");
    fire(pg.root.querySelector("#my-ai-apps .hub-app-disconnect"), "click");
    await until(() => pg.root.textContent?.includes("No AI apps are connected."));
    expect(pg.root.querySelector("#my-ai-apps")?.textContent).toContain("No AI apps are connected.");
  });

  it("the personal-agent retirement page points to the My AI apps section", async () => {
    const pg = await hub({ features: ["mcp-apps-v1"], path: "/ui/hub/personal-agent" });
    await until(() => pg.root.textContent?.includes("Personal agents on the Hub"));
    expect(pg.root.textContent).toContain("My agents → My AI apps");
    expect(pg.root.querySelector(`main a[href="${AI_APPS}"]`)?.textContent).toBe("Open My AI apps");
  });

  it("the copied setup prompt: the AI adds the server, stops, and tells the person that app's own sign-in step (M-5977)", async () => {
    const { hubConnectorPrompt } = await import("/assets/connector-prompt.js");
    const { setupWords } = await import("/ui/js/hub-ai-apps.js");
    const url = "https://hub.example.com/mcp";
    const config = { claude: JSON.stringify({ mcpServers: { agend_hub: { type: "http", url } } }, null, 2), codex: `[mcp_servers.agend_hub]\nurl = "${url}"`,
      generic: JSON.stringify({ url, transport: "streamable-http" }, null, 2) } as Record<string, string>;
    const words = {
      en: { stop: "Once the server is added, stop and tell me", mine: /only I can do/, setting: "This setting is all it needs, and the certificate is checked as usual.", label: "Remote MCP configuration:", allow: "press Allow",
        claude: "start a new Claude Code session, type /mcp, select agend_hub, choose Authenticate", codex: "run codex mcp login agend_hub in a terminal", codexNot: "Don't run codex mcp add or codex mcp login" },
      "zh-TW": { stop: "加入伺服器後就停下來，", mine: /只有我能/, setting: "只需要這一段設定，連接時照常檢查憑證。", label: "遠端 MCP 設定：", allow: "按「允許」",
        claude: "開一個新的 Claude Code 對話，輸入 /mcp，選 agend_hub，再選 Authenticate", codex: "在終端機執行 codex mcp login agend_hub", codexNot: "不要執行 codex mcp add 或 codex mcp login" },
    } as const;
    for (const lang of ["en", "zh-TW"] as const) {
      i18n.setLang(lang, { store: false });
      const w = words[lang], of = (app: string) => hubConnectorPrompt(url, app, setupWords(app));
      for (const app of ["claude", "codex", "generic"]) {
        const [text, ...rest] = of(app).split("\n\n");
        expect(rest.join("\n\n"), `${lang} ${app}: the whole config block`).toBe(`${w.label}\n${config[app]}`);
        expect(text).toContain(w.stop); expect(text).toMatch(w.mine); expect(text).toContain(w.setting);
        expect(text, `${lang} ${app}: no text key or placeholder left`).not.toMatch(/hubApp|\{\w+\}/);
      }
      expect(of("claude")).toContain(w.claude); expect(of("claude")).toContain(w.allow);
      expect(of("codex")).toContain(w.codex); expect(of("codex")).toContain(w.codexNot); expect(of("codex")).toContain(w.allow);
    }
  });

  it("the server the steps name is the one the config adds, so a rename can't leave them apart (M-5977)", async () => {
    const { hubConnectorPrompt } = await import("/assets/connector-prompt.js");
    const { setupWords } = await import("/ui/js/hub-ai-apps.js");
    for (const lang of ["en", "zh-TW"]) {
      i18n.setLang(lang, { store: false });
      const parts = (app: string) => { const p = hubConnectorPrompt("https://hub.example.com/mcp", app, setupWords(app)), at = p.indexOf("\n\n"); return { text: p.slice(0, at), config: p.slice(p.indexOf("\n", at + 2) + 1) }; };
      const claude = parts("claude"), codex = parts("codex");
      const [claudeName, ...more] = Object.keys(JSON.parse(claude.config).mcpServers);
      const codexName = /^\[mcp_servers\.([^\]]+)\]$/m.exec(codex.config)![1]!;
      expect(more).toEqual([]);
      expect(/\/mcp\W+(?:select|選) (\w+)/.exec(claude.text)?.[1]).toBe(claudeName);
      expect([...codex.text.matchAll(/codex mcp login (\w+)(?= in a terminal|，在瀏覽器)/g)].map(m => m[1])).toEqual([codexName]);
    }
  });

  it("the config label takes its language's colon, in the Hub's prompt and the Fleet's connector prompt alike", async () => {
    const { hubConnectorPrompt, connectorPrompt } = await import("/assets/connector-prompt.js");
    const info = { local: { command: "agend", args: ["connect", "--home", "/scratch"] }, windows: null };
    const zh = (k: string) => ({ prompt: "請把 {app} 連上", config: "MCP 伺服器設定", claude: "Claude Code", codex: "Codex", generic: "其他" } as Record<string, string>)[k] ?? k;
    const en = (k: string) => ({ prompt: "Set up {app}", config: "MCP server configuration", claude: "Claude Code", codex: "Codex", generic: "Other" } as Record<string, string>)[k] ?? k;
    for (const app of ["claude", "codex"]) {
      expect(hubConnectorPrompt("https://hub.example.com/mcp", app, zh).split("\n")[2]).toBe("MCP 伺服器設定：");
      expect(hubConnectorPrompt("https://hub.example.com/mcp", app, en).split("\n")[2]).toBe("MCP server configuration:");
      expect(connectorPrompt(info, app, "local", zh).split("\n")[2]).toBe("MCP 伺服器設定：");
      expect(connectorPrompt(info, app, "local", en).split("\n")[2]).toBe("MCP server configuration:");
    }
  });

  it("the manual text shows whole: rows for every line (7 rows cut Claude Code's JSON after its first lines), and it sizes to its content", async () => {
    const { hubConnectorPrompt } = await import("/assets/connector-prompt.js");
    const { manualRows, setupWords } = await import("/ui/js/hub-ai-apps.js");
    for (const lang of ["en", "zh-TW"]) for (const app of ["claude", "codex"]) {
      i18n.setLang(lang, { store: false });
      const text = hubConnectorPrompt("https://hub.example.com/mcp", app, setupWords(app)), [prompt, ...rest] = text.split("\n");
      const wrapped = Math.ceil((prompt!.length * (lang === "en" ? 1 : 1.5)) / 60);   // M-5977: the prompt is one long line
      expect(manualRows(text), `${lang} ${app}`).toBeGreaterThanOrEqual(wrapped + rest.length + 2);
    }
    expect(manualRows("")).toBe(7);
    const css = readFileSync(join(process.cwd(), "src/ui/shared/hub-ai-apps.css"), "utf8");
    expect(css).toMatch(/\.hub-ai-apps textarea \{[^}]*field-sizing: content;/);
    expect(css, "M-4185: the config block reads as code").toMatch(/\.hub-ai-apps textarea \{[^}]*font-family: var\(--font-mono\);/);
    expect(css, "M-4185 (Lumen): 8 px round the text").toMatch(/\.hub-ai-apps textarea \{[^}]*padding: var\(--s-2\);/);
  });
});
