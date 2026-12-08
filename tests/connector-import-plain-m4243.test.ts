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
  it("plain: numbers and switch words, flags, packages and versions, https addresses of lowercase words", () => {
    for (const v of ["-y", "0", "8080", "true", "off", "stdio", "--stdio", "--read-only-mode", "--headless", "--port=8080", "@modelcontextprotocol/server-github",
      "@playwright/mcp@latest", "@scope/name@1.2.3", "mcp-server-fetch@1.2.3", "mcp-server-time==0.6.2", "name==1.2", "https://mcp.example.invalid/sse",
      "https://api.example.invalid/v1/mcp", "https://mcp.example.invalid/2025-03-26/server-name/sse"]) expect(importValueClass(v), v).toBe("plain");
  });
  it("key: known key shapes, long letter-and-digit runs, a flag or address carrying one", () => {
    for (const v of [GH, SK, `Bearer ${"x".repeat(4)}`, "abcd1234efgh5678ijkl", `--api-key=${SK}`, HOOK, ["eyJhbGciOi", "eyJzdWIi", "sig"].join("."),
      ["-Ab3dE5gH7jK9mN1pQ3sT5vX7"].join("")]) expect(importValueClass(v), v).toBe("key");
  });
  it("Fable on #4961: the key prefixes it listed are said to be keys", () => {
    const rest = "abcdefghijklmnopqr";
    for (const prefix of ["lin_api_", "ntn_", "secret_", "GOCSPX-", "xapp-", "xoxe.", "figd_", "sbp_", "dop_v1_", "pplx-", "gsk_", "tvly-", "fc-", "r8_", "PMAK-",
      "glrt-", "gldt-", "ATATT"]) expect(importValueClass(prefix + rest), prefix).toBe("key");
  });
  it("hidden, no claim: anything else (a word, a path, a bare name, an address with a query or sign-in, http)", () => {
    for (const v of ["production", "./docs", "/home/someone/projects", "mcp-server-fetch", "npmjs-registry", "user@example.invalid", "https://a.example.invalid/x?key=1",
      `https://${["me", "pw"].join(":")}@a.example.invalid/x`, "http://a.example.invalid/x", "two\nlines!"]) expect(importValueClass(v), v).toBeNull();
  });
  it("Fable on #4961: none of its probes is plain (each is hidden, some said to be keys)", () => {
    for (const v of ["hunter1", "--password=pass123", "--api-key=Ab3dE5g", "-Ab3dE5gH7jK9mN1pQ3sT5vX7", "user@password1", "x@1a2B3c4D5e6F7g8H9i0jKLMNOPq",
      "pw==1Secret9Key8Abc", "https://a.example.invalid/hooks/AbCdEfGhIjKlMnOp", "https://a.example.invalid/t/Ab3dE5g", "https://a.example.invalid/t/ab!cd%24ef",
      "https://a.example.invalid/t/qwertzuiopasdfghjklyxcvbnm", "https://AbCdEfGhIjKl.example.invalid/sse", "Abc12345", "a1b2c3d4e5f6g7h8==1",
      "a1b2c3d4e5f6g7h8@1.0.0", "@a1b2c3d4e5f6g7h8/x@1.0.0",
      "--password=1234567", "--api-key=true", "-AbCdEfGhIj", "--Hunter_Pass"]) expect(importValueClass(v), v).not.toBe("plain");
  });
  it("Fable on #4961 r2: an address part that reads as a token, and a PIN, OTP or PW, are hidden", () => {
    for (const v of ["https://a.example.invalid/k/a1b2c3d4e5f6", "https://a.example.invalid/hook/k3j9x2m7q1", `https://a.example.invalid/services/${"abcdefghijklmnopqrstuvwx"}`,
      "https://a1b2c3d4e5f6.example.invalid/sse", "https://a.example.invalid/x/abcdefghijklmnopq"]) expect(importValueClass(v), v).toBeNull();
    for (const [name, v] of [["PIN", "123456"], ["DB_PW", "482913"], ["OTP_CODE", "654321"], ["--pin", "1234"], ["user-pw", "true"]]) expect(importValueClass(v, name), `${name}=${v}`).toBeNull();
    expect(importValueClass("--pin=1234"), "a --pin flag's value").toBeNull();
  });

  it("Fable on #4961: a value named as secret is never plain, whatever it looks like", () => {
    for (const name of ["GITHUB_TOKEN", "API_KEY", "PASSWORD", "Authorization", "X-Session", "cookie", "--client-secret", "--pwd", "PRIVATE_DIR", "CREDENTIALS"]) {
      for (const v of ["0", "true", "-y", "@scope/name@1.2.3", "https://mcp.example.invalid/sse"]) expect(importValueClass(v, name), `${name}=${v}`).toBeNull();
    }
    expect(importValueClass("0", "DEBUG")).toBe("plain");
    expect(importValueClass("8080", "SPINNER_PORT"), "pin inside a word is not a PIN").toBe("plain");
    expect(importValueClass(SK, "API_KEY"), "a key shape still says so").toBe("key");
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

  it("Fable on #4961: an argument after a flag named as secret is hidden; one after any other flag is judged on its own", () => {
    const server: ImportedConnector = { key: "claude:user:flags", source: "claude", scope: "user", name: "flags", kind: "stdio", command: "npx",
      args: ["--token", "true", "--port", "8080", "-y", "--auth-mode", "off"], env: { API_TOKEN: "0" } };
    const { s } = settings(server);
    const preview = s.preview("owner", server.key) as any;
    expect(preview.positions.map((p: any) => [p.key, p.value ?? (p.key_like ? "key" : null)])).toEqual([
      ["arg:1", "--token"], ["arg:2", null], ["arg:3", "--port"], ["arg:4", "8080"], ["arg:5", "-y"], ["arg:6", "--auth-mode"], ["arg:7", null], ["env:API_TOKEN", null]]);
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

  it("a web server: a query value and a header named as secret are hidden; a switch word header is shown", () => {
    const web: ImportedConnector = { key: "codex:user:web", source: "codex", scope: "user", name: "web", kind: "http", url: "https://mcp.example.invalid/mcp?team=a1",
      headers: { Authorization: `Bearer ${SK}`, "X-Mode": "on" } };
    const { s } = settings(web);
    const preview = s.preview("owner", web.key) as any;
    expect(preview.positions).toEqual([
      { key: "query:team", where: "query", name: "team" },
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
