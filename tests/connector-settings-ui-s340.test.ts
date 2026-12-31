/**
 * S-340: Settings → AgEnD connectors and the Tools & modes row, as rendered. A typed key is handed over once
 * (…/stage) and the change names it by its id; the key never shows again ("Saved · Replace"); the command shows with
 * the pinned-version hint (C17); an import shows positions until a value is marked Plain (C25).
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

// Synthetic values, built at run time so no literal in the source looks like a credential (secret scanners).
const SECRET = ["syn", "ui", "SECRET", "0123456789"].join("-");
const mounted: AppPage[] = [];
afterEach(async () => { for (const pg of mounted.splice(0)) { await pg.unmount(); pg.restore(); } });
const until = async (test: () => unknown) => { for (let i = 0; i < 120 && !test(); i++) await settle(3); };
const VIEW = { servers: [{ id: "wiki", type: "stdio", display_name: "Wiki", command: "npx", args: ["wiki-mcp@1.2.3"], secret_env: ["WIKI_TOKEN"],
  secrets: [{ name: "WIKI_TOKEN", saved: true }], tools: { names: ["search", "read"], recorded_at: "2026-12-08T00:00:00Z", echoed_secret: false },
  tools_changed: false, fleet_default: false, agents: ["alpha"], loopback_http: false }],
  agents: [{ name: "alpha", servers: ["wiki"], in_hub_answers: false }, { name: "beta", servers: [], in_hub_answers: false }] };

async function fixture(language: string, respond: (path: string, options: any) => { status?: number; body: unknown } | undefined = () => undefined) {
  const pg = page({ url: "http://127.0.0.1:19280/settings/connectors", storage: { agend_tour_done: "1" } }); mounted.push(pg);
  const calls: Array<{ path: string; options: any }> = [];
  (globalThis as any).fetch = async (path: string, options: any = {}) => {
    calls.push({ path, options });
    const r = respond(path, options) ?? { body: path === "/api/settings/connectors" ? VIEW : { ok: true } };
    return { ok: (r.status ?? 200) < 300, status: r.status ?? 200, headers: { get: () => "application/json" }, json: async () => r.body };
  };
  await import("/ui/js/settings-strings.js");
  const i18n = await import("/assets/app-i18n.js"); i18n.setLang(language, { store: false });
  const module = await import("/ui/js/settings-agend-connectors.js");
  await pg.mount(h(module.AgendConnectorsSection, {})); await until(() => pg.root.querySelector(".agend-connector"));
  return { pg, calls };
}
const button = (pg: AppPage, text: string) => Array.from(pg.root.querySelectorAll("button")).find((b: any) => b.textContent.trim() === text) as any;

describe("Settings → AgEnD connectors", () => {
  it.each(["en", "zh-TW"])("says each one is an MCP server and shows the command with the pin hint, keys by name only (%s)", async (language) => {
    const { pg } = await fixture(language);
    const text = pg.root.textContent;
    expect(text).toContain(language === "en" ? "Each connector is an MCP server." : "每個連接器都是一個 MCP 伺服器。");
    expect(text).toContain("npx wiki-mcp@1.2.3");
    expect(text).toContain(language === "en" ? "Pin a version in the command" : "建議在指令中固定版本");
    expect(text).toContain(language === "en" ? "Tools found: 2." : "找到的工具：2 個。");
    expect(text).not.toContain("agendConnectors.");
    if (language === "zh-TW") { expect(text).not.toContain("您"); expect(text).not.toContain("；"); }
  });

  it("hands a typed key over once and names it by its id in the change", async () => {
    const { pg, calls } = await fixture("en", (path) => path === "/api/settings/connectors/stage" ? { body: { ok: true, staged_id: "cs_abc", expires_at: 1 } } : undefined);
    fire(button(pg, "Change"), "click"); await until(() => pg.root.querySelector("input[type=password]"));
    const key = pg.root.querySelector("input[type=password]") as any;
    expect(key.value).toBe("");
    expect(key.getAttribute("placeholder")).toBe("Saved · Replace");
    key.value = SECRET; fire(key, "input"); await settle();
    fire(pg.root.querySelector("form")!, "submit");
    await until(() => calls.some(c => c.options.method === "PUT"));
    const stage = calls.find(c => c.path === "/api/settings/connectors/stage")!;
    expect(JSON.parse(stage.options.body)).toEqual({ value: SECRET });
    const put = calls.find(c => c.options.method === "PUT")!;
    expect(put.path).toBe("/api/settings/connectors/servers/wiki");
    expect(put.options.body).not.toContain(SECRET);
    expect(JSON.parse(put.options.body)).toMatchObject({ server: { type: "stdio", command: "npx", args: ["wiki-mcp@1.2.3"], secret_env: ["WIKI_TOKEN"] }, secrets: { WIKI_TOKEN: "cs_abc" } });
    expect((pg.root.querySelector("input[type=password]") as any)?.value ?? "").not.toBe(SECRET);
  });

  it("an import shows positions, and a value only once it is marked Plain", async () => {
    const { pg, calls } = await fixture("en", (path) => {
      if (path === "/api/settings/connectors/import") return { body: { servers: [{ key: "claude:user:wiki", source: "claude", scope: "user", name: "wiki", kind: "stdio", suggested_id: "wiki2" }] } };
      if (path === "/api/settings/connectors/import/preview") return { body: { ok: true, import_id: "cs_imp", source: "claude", kind: "stdio", command: "npx", suggested_id: "wiki2", names_path: false,
        positions: [{ key: "arg:1", where: "arg", name: "1" }, { key: "env:WIKI_TOKEN", where: "env", name: "WIKI_TOKEN" }] } };
      if (path === "/api/settings/connectors/import/reveal") return { body: { ok: true, value: "wiki-mcp@1.2.3" } };
      if (path.startsWith("/api/settings/connectors/servers/")) return { status: 409, body: { ok: false, error: "import_arg_opaque", problems: ["arg:1"] } };
      return undefined;
    });
    fire(button(pg, "Bring in from an AI tool's settings"), "click"); await until(() => button(pg, "Bring in"));
    expect(pg.root.textContent).toContain("Claude Code");
    fire(button(pg, "Bring in"), "click"); await until(() => pg.root.textContent.includes("argument 1"));
    expect(pg.root.textContent).toContain("environment variable WIKI_TOKEN");
    const importCard = () => (pg.root.querySelector(".agend-connector-import") as any).textContent as string;
    expect(importCard()).not.toContain("wiki-mcp@1.2.3");
    fire(button(pg, "Bring in"), "click");
    await until(() => pg.root.textContent.includes("command line"));
    expect(pg.root.textContent).toContain("This server's command line has a hidden value. Don't mark a key or token Plain.");
    const plain = pg.root.querySelector(".agend-connector-positions input[type=checkbox]") as any;
    plain.checked = true; fire(plain, "change"); await until(() => importCard().includes("wiki-mcp@1.2.3"));
    expect(importCard()).toContain("wiki-mcp@1.2.3");
    expect(calls.find(c => c.path === "/api/settings/connectors/import/reveal")!.options.body).toBe(JSON.stringify({ import_id: "cs_imp", position: "arg:1" }));
  });

  it("a server that changed its tools offers a review, and the accepted hash is what is sent", async () => {
    const changed = { ok: true, tools: [], recorded: false, changed: { hash: "a".repeat(64), added: ["delete_page"], removed: [], altered: [] } };
    const { pg, calls } = await fixture("en", (path) => path.endsWith("/test") ? { body: changed } : undefined);
    fire(button(pg, "Test and read its tools"), "click"); await until(() => pg.root.textContent.includes("Added: delete_page"));
    expect(pg.root.textContent).toContain("Its tools changed");
    fire(button(pg, "Accept the new tools"), "click"); await until(() => calls.some(c => c.path.endsWith("/review")));
    expect(JSON.parse(calls.find(c => c.path.endsWith("/review"))!.options.body)).toEqual({ hash: "a".repeat(64) });
  });
});

describe("the Tools & modes row", () => {
  it("lists the agent's connectors (its own, else the Fleet default's), links to the tab, and holds the C7 setting", async () => {
    const pg = page({ url: "http://127.0.0.1:19280/settings/agents", storage: { agend_tour_done: "1" } }); mounted.push(pg);
    const i18n = await import("/assets/app-i18n.js"); i18n.setLang("en", { store: false });
    const row = await import("/ui/js/agent-connectors-row.js");
    const fleet = { defaults: { mcp_servers: ["wiki"] }, mcp_servers: { wiki: { type: "stdio", display_name: "Wiki", command: "x" }, jira: { type: "stdio", command: "y" } } };
    expect(row.agentConnectorIds(fleet, {})).toEqual(["wiki"]);
    expect(row.agentConnectorIds(fleet, { mcp_servers: ["jira", "gone"] })).toEqual(["jira"]);
    const sets: unknown[] = [];
    await pg.mount(h(row.AgentConnectorsRow, { fleet, inst: {}, f: { mcp_servers_in_hub_answers: false }, set: () => (v: unknown) => sets.push(v) }));
    expect(pg.root.textContent).toContain("AgEnD connectors");
    expect(pg.root.textContent).toContain("Wiki");
    expect((pg.root.querySelector("a") as any).getAttribute("href")).toBe("/settings/connectors");
    expect(pg.root.querySelector("[data-slot=only-agend-connectors]")).not.toBeNull();
    const box = pg.root.querySelector("#ag-mcp-hub") as any;   // S-341's switch is the row's first checkbox now
    box.checked = true; fire(box, "change"); await settle();
    expect(sets).toEqual([true]);
    expect(row.ONLY_HINT()).toContain("not even one tied to its working folder");
  });
  it("puts the label on its own line and keeps the names and the link apart (M-5057)", async () => {
    const pg = page({ url: "http://127.0.0.1:19280/settings/agents", storage: { agend_tour_done: "1" } }); mounted.push(pg);
    const { AgentConnectorsRow } = await import("/ui/js/agent-connectors-row.js");
    await pg.mount(h(AgentConnectorsRow, { fleet: {}, inst: {}, f: {}, set: () => () => {} }));
    const line = pg.root.querySelector(".agent-connectors-row") as any;
    expect(Array.from(line.children).map((c: any) => c.className)).toEqual(["label", "agent-connectors-list", "link-btn"]);
    const css = readFileSync("src/ui/shared/app.css", "utf8"), rule = (selector: string) => css.split("\n").find(l => l.startsWith(`${selector} {`)) ?? "";
    expect(rule(".agent-connectors-row")).toMatch(/display: flex; flex-wrap: wrap;.* gap: var\(--s-1\) var\(--s-3\)/);
    const label = rule(".agent-connectors-row > .label"), neighbour = rule(".s-lab label, .s-lab .s-lab-text");
    expect(label).toContain("flex: 0 0 100%");
    for (const property of ["color", "font-weight"]) { const value = new RegExp(`[{;] ${property}: ([^;]+);`).exec(neighbour)?.[1]; expect(value).toBeTruthy(); expect(label).toContain(`${property}: ${value};`); }
    expect(rule(".agent-connectors-row > .link-btn")).toContain("color: var(--accent)");
  });
});

describe("Settings → AgEnD connectors over the public link (M-4291: the server decides)", () => {
  const overLink = async (language: string, answer: { status: number; body: unknown }, mark = "") => {
    const pg = page({ url: "https://link.example.invalid/settings/connectors", storage: { agend_tour_done: "1" } }); mounted.push(pg);
    const calls: string[] = [];
    (globalThis as any).fetch = async (path: string) => { calls.push(path);
      return { ok: answer.status < 300, status: answer.status, headers: { get: () => "application/json" }, json: async () => answer.body }; };
    (globalThis as any).document.body.dataset.publicLink = "1"; if (mark) (globalThis as any).document.body.dataset.fixedLink = mark;
    (await import("/assets/web-authorize.js" as string)).resetWebAuthorization();
    await import("/ui/js/settings-strings.js");
    const i18n = await import("/assets/app-i18n.js"); i18n.setLang(language, { store: false });
    const module = await import("/ui/js/settings-agend-connectors.js");
    await pg.mount(h(module.AgendConnectorsSection, {})); await settle(6);
    return { pg, calls };
  };
  const refusals = [
    ["the temporary link (404)", { status: 404, body: { error: "not found" } }, "", { en: "This can't be done over a temporary public link.", "zh-TW": "無法透過臨時公開連結操作。" }],
    ["not a verified admin on the fixed link (403 connectors_local_only)", { status: 403, body: { error: "connectors_local_only" } }, "admin", { en: "Over the fixed public link, only a verified administrator can use this.", "zh-TW": "透過固定連結時，只有已驗證的管理員能使用這項功能。" }],
  ] as const;
  for (const [what, answer, mark, words] of refusals) {
    it.each(["en", "zh-TW"] as const)(`${what}: says why in one line, with no error and no dead buttons (%s)`, async (language) => {
      const { pg, calls } = await overLink(language, answer, mark);
      const text = pg.root.textContent;
      expect(text).toContain(words[language]);
      expect(text).not.toContain(language === "en" ? "That didn't work" : "操作失敗");
      expect(pg.root.querySelectorAll("button").length).toBe(0);
      expect(pg.root.querySelector("[role=alert]")).toBeNull();
      expect(calls.filter(p => p.startsWith("/api/settings/connectors"))).toEqual(["/api/settings/connectors"]);
    });
  }
  it("a verified admin on the fixed link gets the full tab: the list, Add and Import", async () => {
    const { pg } = await overLink("en", { status: 200, body: { servers: [], agents: [] } });
    expect(pg.root.textContent).not.toContain("only on the AgEnD computer's own dashboard");
    const buttons = [...pg.root.querySelectorAll("button")].filter((b: any) => !b.disabled);
    expect(buttons.length).toBeGreaterThanOrEqual(2);
  });
  it("another refusal over the link (e.g. 403 admin_required) is an error, not the local-only line", async () => {
    const { pg } = await overLink("en", { status: 403, body: { error: "admin_required" } });
    expect(pg.root.textContent).not.toContain("only on the AgEnD computer's own dashboard");
    expect(pg.root.querySelector("[role=alert]")).not.toBeNull();
  });
});
