/**
 * M-4181 (the user, 12-05: My AI apps could not be found): its only entry was the session menu (HubSessionMenu), which the
 * shell-parity foot (HubFoot) replaced. The Hub's sidebar has its own row now — My AI apps / 我的 AI App, under My
 * agents, wherever the Hub offers AI apps (mcp-apps-v1) — active on the page and on an app's consent page, which it opens;
 * the phone's drawer is the same sidebar. My agents' empty state links to the page's own address.
 * The setup prompt says what to do, not what not to (the user, 12-05), and the copied text always carries the whole config block.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

let client: any, shell: any, router: any, i18n: any, hubPanel: any;
const mounted: AppPage[] = [];
const g = globalThis as any;
const until = async (fn: () => unknown, n = 200) => { for (let i = 0; i < n && !fn(); i++) await settle(5); };
beforeAll(async () => {
  const pg = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } });
  g.fetch = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" });
  router = await import("/assets/app-nav.js"); shell = await import("/assets/app-shell.js"); i18n = await import("/assets/app-i18n.js");
  client = await import("/ui/js/hub-client.js"); hubPanel = await import("/ui/js/panel-hub.js");
  pg.restore();
});
afterEach(async () => { for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } client.setHubClient(null); i18n.setLang("en", { store: false }); });

async function hub(o: { features?: string[]; path?: string; lang?: string; narrow?: boolean } = {}) {
  for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); }   // one page at a time
  const session = { signedIn: true, displayName: "Alex", login: "alex", admin: false, csrf: "c".repeat(64), features: o.features ?? [] };
  client.setHubClient(client.createHubWebClient({ fetchImpl: async (path: string, init: any = {}) => {
    const key = `${init.method || "GET"} ${path.split("?")[0]}`;
    const json = key === "GET /hub/v1/session" ? session : key === "GET /hub/v1/rooms" ? { rooms: [] } : key === "GET /hub/v1/exposures" ? { mine: [], askable: [] }
      : key === "GET /hub/v1/me/ai-apps" ? { apps: [], address: "https://hub.example.com/mcp", available: true } : {};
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

describe("M-4181: My AI apps has a sidebar row", () => {
  it("under My agents when the Hub offers AI apps; none when it doesn't", async () => {
    const on = await hub({ features: ["mcp-apps-v1"] });
    const labels = rows(on).map((r) => r.label);
    expect(labels.slice(0, 3)).toEqual(["Chats", "My agents", "My AI apps"]);
    expect(named(on, "My AI apps")).toMatchObject({ href: "/ui/hub?view=ai-apps", active: false });
    const off = await hub({ features: [] });
    expect(rows(off).map((r) => r.label)).not.toContain("My AI apps");
  });

  it("is the page here, on the page and on an app's consent page; Chats is not", async () => {
    for (const path of ["/ui/hub?view=ai-apps", "/ui/hub?view=app-consent"]) {
      const pg = await hub({ features: ["mcp-apps-v1"], path });
      expect([named(pg, "My AI apps"), named(pg, "Chats")?.active], path).toEqual([{ label: "My AI apps", href: "/ui/hub?view=ai-apps", active: true, current: "page" }, false]);
      await until(() => pg.root.querySelector(".p-hub-ai-apps"));
      expect(pg.root.querySelector(".p-hub-ai-apps"), path).not.toBeNull();
    }
    const home = await hub({ features: ["mcp-apps-v1"] });
    expect([named(home, "Chats")?.active, named(home, "My AI apps")?.active]).toEqual([true, false]);
  });

  it("a saved My AI apps or consent address on a Hub without AI apps shows Chats, and Chats is the row lit (Prism)", async () => {
    for (const path of ["/ui/hub?view=ai-apps", "/ui/hub?view=app-consent"]) {
      const pg = await hub({ features: [], path });
      expect(pg.root.querySelector(".p-hub-ai-apps"), path).toBeNull();
      expect(named(pg, "Chats"), path).toMatchObject({ active: true, current: "page" });
      expect(rows(pg).filter((r) => r.active).map((r) => r.label), path).toEqual(["Chats"]);
      expect(pg.document.title, path).toMatch(/^Chats\b/);
    }
    expect([hubPanel.aiAppsPage({ features: ["mcp-apps-v1"] }, "ask", "app-consent"), hubPanel.aiAppsPage({ features: [] }, "ask", "ai-apps"),
      hubPanel.aiAppsPage({ features: ["mcp-apps-v1"] }, "admin", "ai-apps"), hubPanel.aiAppsPage(null, "ask", "ai-apps")]).toEqual([true, false, false, false]);
  });

  it("the page is My AI apps; its list card says what it lists: Connected apps / 已連接的 App (the leader's copy)", async () => {
    for (const [lang, title, list] of [["en", "My AI apps", "Connected apps"], ["zh-TW", "我的 AI App", "已連接的 App"]]) {
      const pg = await hub({ features: ["mcp-apps-v1"], path: "/ui/hub?view=ai-apps", lang });
      await until(() => pg.document.querySelector("link[data-hub-apps-css]"));
      const css = pg.document.querySelector("link[data-hub-apps-css]"); if (css) fire(css, "load");   // the page's own sheet (no network here)
      await until(() => pg.root.querySelector(".p-hub-ai-apps .card h3"));
      await until(() => [...pg.root.querySelectorAll(".p-hub-ai-apps .card h3")].length >= 2);
      const heads = [...pg.root.querySelectorAll(".p-hub-ai-apps .card h3")].map((x: any) => x.textContent);
      expect(heads, lang).toContain(list);
      expect(heads, lang).not.toContain(title);
      expect(pg.document.title.startsWith(title), lang).toBe(true);
    }
  });

  it("one click opens the page", async () => {
    const pg = await hub({ features: ["mcp-apps-v1"] });
    const a = [...pg.root.querySelectorAll("#sidebar .side-nav .side-row")].find((x: any) => x.querySelector(".grow")?.textContent === "My AI apps") as any;
    fire(a, "click"); await settle(10);
    expect(pg.window.location.pathname + pg.window.location.search).toBe("/ui/hub?view=ai-apps");
    await until(() => named(pg, "My AI apps")?.active);
    expect(named(pg, "My AI apps")?.active).toBe(true);
  });

  it("zh-TW: 我的 AI App; a phone's drawer is the same sidebar", async () => {
    const zh = await hub({ features: ["mcp-apps-v1"], lang: "zh-TW" });
    expect(rows(zh).map((r) => r.label)).toContain("我的 AI App");
    const phone = await hub({ features: ["mcp-apps-v1"], narrow: true });
    expect(named(phone, "My AI apps")?.href).toBe("/ui/hub?view=ai-apps");
  });

  it("My agents' empty state links to the page's own address (there is no /ui/hub/ai-apps page)", () => {
    const src = readFileSync(join(process.cwd(), "src/ui/hub-my-agents.js"), "utf8");
    // Lumen: a line of its own under the paragraph, in the text-link look (it used to trail the sentence as if it were part of it).
    expect(src).toContain('<p>${ms("apps")}</p><p class="hub-apps-link"><a class="hub-text-link" href="/ui/hub?view=ai-apps">${ms("appsLink")}</a></p>');
    const css = readFileSync(join(process.cwd(), "src/ui/shared/hub-my-agents.css"), "utf8");
    expect(css).toContain(".hub-my-agents .hub-text-link { color: var(--accent); text-decoration: underline; text-underline-offset: 2px; }");
    expect(src).not.toContain("/ui/hub/ai-apps");
    expect(hubPanel.AI_APPS_PATH).toBe("/ui/hub?view=ai-apps");
  });

  it("the copied setup prompt: the positive copy, then the whole config block, for Claude Code and Codex, en and zh-TW", async () => {
    const { hubConnectorPrompt } = await import("/assets/connector-prompt.js");
    const { ha } = await import("/ui/js/hub-ai-apps-strings.js");
    const url = "https://hub.example.com/mcp";
    const claude = JSON.stringify({ mcpServers: { agend_hub: { type: "http", url } } }, null, 2);
    const codex = `[mcp_servers.agend_hub]\nurl = "${url}"`;
    i18n.setLang("en", { store: false });
    expect(hubConnectorPrompt(url, "claude", ha)).toBe("Connect Claude Code to my Hub: add the remote HTTP MCP server below, then sign in and approve in the browser. "
      + "This setting is all it needs, and the certificate is checked as usual.\n\nRemote MCP configuration:\n" + claude);
    expect(hubConnectorPrompt(url, "codex", ha)).toBe("Connect Codex to my Hub: add the remote HTTP MCP server below, then sign in and approve in the browser. "
      + "This setting is all it needs, and the certificate is checked as usual.\n\nRemote MCP configuration:\n" + codex);
    i18n.setLang("zh-TW", { store: false });
    expect(hubConnectorPrompt(url, "claude", ha)).toBe("請把 Claude Code 連接到我的 Hub：加入下方的遠端 HTTP MCP 伺服器，再用瀏覽器登入並按同意。只需要這一段設定，連接時照常檢查憑證。\n\n遠端 MCP 設定：\n" + claude);
    expect(hubConnectorPrompt(url, "codex", ha)).toBe("請把 Codex 連接到我的 Hub：加入下方的遠端 HTTP MCP 伺服器，再用瀏覽器登入並按同意。只需要這一段設定，連接時照常檢查憑證。\n\n遠端 MCP 設定：\n" + codex);
    expect(claude).toContain('"type": "http"');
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
    const { ha } = await import("/ui/js/hub-ai-apps-strings.js");
    const { manualRows } = await import("/ui/js/hub-ai-apps.js");
    for (const lang of ["en", "zh-TW"]) for (const app of ["claude", "codex"]) {
      i18n.setLang(lang, { store: false });
      const text = hubConnectorPrompt("https://hub.example.com/mcp", app, ha), lines = text.split("\n").length;
      expect(manualRows(text), `${lang} ${app}`).toBeGreaterThanOrEqual(lines + 2);
    }
    expect(manualRows("")).toBe(7);
    const css = readFileSync(join(process.cwd(), "src/ui/shared/hub-ai-apps.css"), "utf8");
    expect(css).toMatch(/\.hub-ai-apps textarea \{[^}]*field-sizing: content;/);
    expect(css, "M-4185: the config block reads as code").toMatch(/\.hub-ai-apps textarea \{[^}]*font-family: var\(--font-mono\);/);
    expect(css, "M-4185 (Lumen): 8 px round the text").toMatch(/\.hub-ai-apps textarea \{[^}]*padding: var\(--s-2\);/);
  });
});
