/**
 * M-4243 part B (user 12-08): the import preview showed every value as "argument N" until ticked Plain, and short values
 * like -y or 0 failed as keys anyway. A value plainly not a key now starts Plain with its value shown: a flag, a package
 * and version, an https address with no query, or one under 8 characters. A key-like value stays hidden and says so;
 * any other value stays hidden until marked Plain, as before.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ConnectorSettings, importValueClass } from "../src/connector-settings.js";
import type { ImportedConnector } from "../src/connector-import.js";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

// Synthetic key shapes, built at run time so no literal in the source looks like a credential (secret scanners).
const GH = ["ghp", "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789"].join("_");
const SK = ["sk", "proj", "abcdefgh12345678"].join("-");
const HOOK = ["https://hooks.example.invalid/services", "T0AB12CD3", "B0CD34EF5", "abcDEF123ghiJKL456mnoPQR"].join("/");

describe("M-4243: importValueClass", () => {
  it("plain: flags, packages and versions, https addresses with no query, values under 8 characters", () => {
    for (const v of ["-y", "0", "true", "--stdio", "--read-only-mode", "--headless", "--port=8080", "@modelcontextprotocol/server-github", "@playwright/mcp@latest",
      "mcp-server-fetch@1.2.3", "mcp-server-time==0.6.2", "https://mcp.example.invalid/sse", "./docs"]) expect(importValueClass(v), v).toBe("plain");
  });
  it("key: known key shapes, long letter-and-digit runs, a flag or address carrying one", () => {
    for (const v of [GH, SK, `Bearer ${"x".repeat(4)}`, "abcd1234efgh5678ijkl", `--api-key=${SK}`, HOOK, ["eyJhbGciOi", "eyJzdWIi", "sig"].join(".")]) expect(importValueClass(v), v).toBe("key");
  });
  it("hidden, no claim: anything else (a word, a path, a bare name, an address with a query or sign-in, http)", () => {
    for (const v of ["production", "/home/someone/projects", "mcp-server-fetch", "npmjs-registry", "user@example.invalid", "https://a.example.invalid/x?key=1",
      `https://${["me", "pw"].join(":")}@a.example.invalid/x`, "http://a.example.invalid/x", "two\nlines!"]) expect(importValueClass(v), v).toBeNull();
  });
});

describe("M-4243: the preview and bringing a server in", () => {
  let dir = "";
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
  const settings = (server: ImportedConnector) => {
    dir = mkdtempSync(join(tmpdir(), "m4243-"));
    const cfg: any = { defaults: {}, mcp_servers: {}, instances: {} }, raw = { instances: {} };
    return { cfg, s: new ConnectorSettings({ dataDir: dir, config: () => cfg, raw: () => raw, imports: () => [server] } as any) };
  };
  const github: ImportedConnector = { key: "claude:user:github", source: "claude", scope: "user", name: "github", kind: "stdio", command: "npx",
    args: ["-y", "@modelcontextprotocol/server-github"], env: { GITHUB_PERSONAL_ACCESS_TOKEN: GH, DEBUG: "0" } };

  it("a typical server: its flag, package and short value shown Plain; its token hidden and marked as a key", () => {
    const { s } = settings(github);
    const preview = s.preview("owner", github.key) as any;
    expect(preview.positions).toEqual([
      { key: "arg:1", where: "arg", name: "1", value: "-y" },
      { key: "arg:2", where: "arg", name: "2", value: "@modelcontextprotocol/server-github" },
      { key: "env:GITHUB_PERSONAL_ACCESS_TOKEN", where: "env", name: "GITHUB_PERSONAL_ACCESS_TOKEN", key_like: true },
      { key: "env:DEBUG", where: "env", name: "DEBUG", value: "0" }]);
    expect(JSON.stringify(preview)).not.toContain(GH);
  });

  it("brought in with the plain positions the page starts with: the token becomes a saved key, never a setting", () => {
    const { s, cfg } = settings(github);
    const preview = s.preview("owner", github.key) as any;
    const plain = preview.positions.filter((p: any) => typeof p.value === "string").map((p: any) => p.key);
    const plan = s.plan("PUT", "/api/settings/connectors/servers/github", { import_id: preview.import_id, plain }, "owner");
    expect(JSON.stringify(plan.summary)).not.toContain(GH);
    s.apply(plan, cfg, () => {});
    expect(cfg.mcp_servers.github).toEqual({ type: "stdio", display_name: "github", command: "npx", args: ["-y", "@modelcontextprotocol/server-github"], env: { DEBUG: "0" },
      secret_env: ["GITHUB_PERSONAL_ACCESS_TOKEN"] });
    expect(JSON.stringify(cfg)).not.toContain(GH);
  });

  it("a web server: a plain address shows no query values; a header that looks like a key is hidden", () => {
    const web: ImportedConnector = { key: "codex:user:web", source: "codex", scope: "user", name: "web", kind: "http", url: "https://mcp.example.invalid/mcp?team=a1",
      headers: { Authorization: `Bearer ${SK}`, "X-Mode": "on" } };
    const { s } = settings(web);
    const preview = s.preview("owner", web.key) as any;
    expect(preview.positions).toEqual([
      { key: "query:team", where: "query", name: "team", value: "a1" },
      { key: "header:Authorization", where: "header", name: "Authorization", key_like: true },
      { key: "header:X-Mode", where: "header", name: "X-Mode", value: "on" }]);
    expect(JSON.stringify(preview)).not.toContain(SK);
  });
});

describe("M-4243: the import preview on the page", () => {
  const mounted: AppPage[] = [];
  afterEach(async () => { for (const pg of mounted.splice(0)) { await pg.unmount(); pg.restore(); } });
  const until = async (test: () => unknown) => { for (let i = 0; i < 120 && !test(); i++) await settle(3); };

  it.each(["en", "zh-TW"])("shown values start Plain without asking for them; a key-like one says why it stays hidden (%s)", async (language) => {
    const pg = page({ url: "http://127.0.0.1:19280/settings/connectors", storage: { agend_tour_done: "1" } }); mounted.push(pg);
    const calls: Array<{ path: string; options: any }> = [];
    (globalThis as any).fetch = async (path: string, options: any = {}) => {
      calls.push({ path, options });
      const body = path === "/api/settings/connectors" ? { servers: [], agents: [] }
        : path === "/api/settings/connectors/import" ? { servers: [{ key: "claude:user:github", source: "claude", scope: "user", name: "github", kind: "stdio", suggested_id: "github" }] }
        : path === "/api/settings/connectors/import/preview" ? { ok: true, import_id: "cs_imp", source: "claude", kind: "stdio", command: "npx", suggested_id: "github", names_path: false,
          positions: [{ key: "arg:1", where: "arg", name: "1", value: "-y" }, { key: "env:TOKEN", where: "env", name: "TOKEN", key_like: true }, { key: "env:MODE", where: "env", name: "MODE" }] }
        : { ok: true };
      return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => body };
    };
    await import("/ui/js/settings-strings.js");
    const i18n = await import("/assets/app-i18n.js"); i18n.setLang(language, { store: false });
    const module = await import("/ui/js/settings-agend-connectors.js");
    await pg.mount(h(module.AgendConnectorsSection, {})); await until(() => pg.root.querySelector(".agend-connectors-intro button:not([disabled])"));
    const button = (text: string) => Array.from(pg.root.querySelectorAll("button")).find((b: any) => b.textContent.trim() === text) as any;
    fire(button(language === "en" ? "Bring in from an AI tool's settings" : "從 AI 工具的設定匯入"), "click"); await until(() => pg.root.querySelector(".agend-connector-found button"));
    fire(pg.root.querySelector(".agend-connector-found button") as any, "click"); await until(() => pg.root.querySelector(".agend-connector-positions"));
    const rows = Array.from(pg.root.querySelectorAll(".agend-connector-positions li")) as any[];
    expect(rows.map((r) => r.querySelector("input").checked)).toEqual([true, false, false]);
    expect(rows[0].querySelector("code").textContent).toBe("-y");
    expect(rows[1].textContent).toContain(language === "en" ? "Looks like a key, so it stays secret." : "看起來像金鑰，會當作秘密保存。");
    expect(rows[2].querySelector("code")).toBeNull();
    expect(calls.some((c) => c.path.endsWith("/import/reveal")), "a shown value is not asked for again").toBe(false);
    expect(pg.root.textContent).toContain(language === "en"
      ? "Values that are clearly not secret, such as flags, package names, web addresses and short values, start as Plain. Any other value stays secret until you mark it Plain. Mark it Plain only when you know it isn't secret."
      : "明顯不是秘密的值（例如 -y 這類選項、套件名稱、網址和很短的值）一開始就是一般值。其他值會先當作秘密保存，確定不是秘密時再標為一般值。");
  });
});
