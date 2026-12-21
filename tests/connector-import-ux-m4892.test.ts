/**
 * M-4892 PR-B: mcp-remote --header secret extraction, NODE_TLS_REJECT_UNAUTHORIZED warning,
 * Option A auto-skipping of reserved env/managed headers, replace-existing re-import,
 * discovery (~ workspace, streamable-http), and UI refusal/confirmation UX.
 * Synthetic values only; no real accounts or host configs.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findImportableConnectors, type ImportedConnector } from "../src/connector-import.js";
import { ConnectorSettings, importValueClass } from "../src/connector-settings.js";
import { ConnectorSecrets } from "../src/connector-secrets.js";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const SYN_TOKEN = ["ol", "api", "m4892SyntheticOutlineToken012345"].join("_");
const SYN_ROTATED = ["ol", "api", "m4892SyntheticRotatedToken987654"].join("_");
const SYN_SECOND = ["sk", "proj", "m4892SyntheticSecondHeader1234"].join("-");

const dirs: string[] = [];
const tmpDir = (prefix: string) => { const d = mkdtempSync(join(tmpdir(), prefix)); dirs.push(d); return d; };
const mounted: AppPage[] = [];
afterEach(async () => {
  for (const pg of mounted.splice(0)) { await pg.unmount(); pg.restore(); }
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeRig(imports: ImportedConnector[], cfgOver: Record<string, unknown> = {}) {
  const dir = tmpDir("m4892-b-");
  const cfg: any = { defaults: {}, instances: { alpha: { working_directory: "/w/a" }, beta: { working_directory: "/w/b" } }, mcp_servers: {}, ...cfgOver };
  const raw = { instances: { alpha: {}, beta: {} } } as any;
  const secrets = new ConnectorSecrets(dir);
  const settings = new ConnectorSettings({ dataDir: dir, config: () => cfg, raw: () => raw, secrets, imports: () => imports });
  return { dir, cfg, raw, secrets, settings };
}

describe("M-4892 PR-B: discovery (~ workspace expansion & streamable-http)", () => {
  it("accepts streamable-http and streamableHttp as http and expands ~/ workspaces for Kiro", () => {
    const home = tmpDir("m4892-disc-");
    mkdirSync(join(home, "proj-tilde", ".kiro", "settings"), { recursive: true });
    writeFileSync(join(home, ".claude.json"), JSON.stringify({
      mcpServers: {
        dash: { type: "streamable-http", url: "https://dash.example.invalid/mcp" },
        camel: { type: "streamableHttp", url: "https://camel.example.invalid/mcp" },
      },
    }));
    writeFileSync(join(home, "proj-tilde", ".kiro", "settings", "mcp.json"), JSON.stringify({
      mcpServers: { local_k: { command: "npx", args: ["-y", "k-mcp@1.0.0"] } },
    }));

    const found = findImportableConnectors({ home, env: {}, workspaces: ["~/proj-tilde", "relative/ignored"] });
    expect(found).toEqual([
      expect.objectContaining({ key: "claude:user:camel", kind: "http", url: "https://camel.example.invalid/mcp" }),
      expect.objectContaining({ key: "claude:user:dash", kind: "http", url: "https://dash.example.invalid/mcp" }),
      expect.objectContaining({ key: `kiro:workspace:${join(home, "proj-tilde")}:local_k`, kind: "stdio", command: "npx" }),
    ]);
  });
});

describe("M-4892 PR-B: mcp-remote --header extraction, NODE_TLS_REJECT_UNAUTHORIZED, Option A, and replace-existing", () => {
  const outlineServer = (token: string, spaced = false): ImportedConnector => ({
    key: "claude:user:outline", source: "claude", scope: "user", name: "outline", kind: "stdio",
    command: "npx",
    args: ["-y", "mcp-remote", "https://outline.example.invalid/mcp", "--header", `Authorization:${spaced ? " " : ""}Bearer ${token}`],
    env: { NODE_TLS_REJECT_UNAUTHORIZED: "0", PATH: "/usr/local/bin:/usr/bin", AGEND_CUSTOM: "x" },
  });

  it("extracts mcp-remote --header into MCP_HEADER_AUTHORIZATION, flags NODE_TLS_REJECT_UNAUTHORIZED=0, and skips reserved env", () => {
    const srv = outlineServer(SYN_TOKEN);
    const { settings, cfg, secrets } = makeRig([srv]);
    const preview = settings.preview("owner", srv.key) as any;

    expect(JSON.stringify(preview)).not.toContain(SYN_TOKEN);
    expect(preview.tls_verify_disabled).toBe(true);
    expect(preview.skipped_managed).toEqual(["PATH", "AGEND_CUSTOM"]);
    expect(preview.positions).toEqual([
      { key: "arg:1", where: "arg", name: "1", value: "-y" },
      { key: "arg:2", where: "arg", name: "2" },
      { key: "arg:3", where: "arg", name: "3", value: "https://outline.example.invalid/mcp" },
      { key: "arg:4", where: "arg", name: "4", value: "--header" },
      { key: "arg:5", where: "arg", name: "5", key_like: true, extractable_header: { header: "Authorization", env_name: "MCP_HEADER_AUTHORIZATION" } },
      { key: "env:NODE_TLS_REJECT_UNAUTHORIZED", where: "env", name: "NODE_TLS_REJECT_UNAUTHORIZED", value: "0" },
    ]);
    // Reserved env cannot be revealed.
    expect(() => settings.reveal("owner", preview.import_id, "env:PATH")).toThrow(expect.objectContaining({ status: 404, code: "position_not_found" }));

    // Mutually exclusive: passing arg:5 in both plain and extract_header_args is refused.
    expect(() => settings.plan("PUT", "/api/settings/connectors/servers/outline", {
      import_id: preview.import_id, plain: ["arg:1", "arg:2", "arg:3", "arg:4", "arg:5", "env:NODE_TLS_REJECT_UNAUTHORIZED"], extract_header_args: ["arg:5"],
    }, "owner")).toThrow(expect.objectContaining({ status: 400, code: "invalid_plain", problems: ["arg:5"] }));

    // Non-extractable arg in extract_header_args is refused server-side.
    expect(() => settings.plan("PUT", "/api/settings/connectors/servers/outline", {
      import_id: preview.import_id, plain: ["arg:1", "arg:2", "arg:3", "arg:4"], extract_header_args: ["arg:2"],
    }, "owner")).toThrow(expect.objectContaining({ status: 400, code: "invalid_extract", problems: ["arg:2"] }));

    // Clean import: no secret in argv, fleet.yaml, or confirmation summary.
    const plan = settings.plan("PUT", "/api/settings/connectors/servers/outline", {
      import_id: preview.import_id,
      plain: ["arg:1", "arg:2", "arg:3", "arg:4", "env:NODE_TLS_REJECT_UNAUTHORIZED"],
      extract_header_args: ["arg:5"],
    }, "owner");
    const summaryText = plan.summary.map(l => l.text).join("\n");
    expect(summaryText).not.toContain(SYN_TOKEN);
    expect(summaryText).toContain("Authorization:${MCP\\_HEADER\\_AUTHORIZATION}");
    expect(summaryText).toContain("MCP\\_HEADER\\_AUTHORIZATION");
    expect(plan.stdioCommand).toBe(true);

    settings.apply(plan, cfg, () => {});
    expect(cfg.mcp_servers.outline).toEqual({
      type: "stdio",
      display_name: "outline",
      command: "npx",
      args: ["-y", "mcp-remote", "https://outline.example.invalid/mcp", "--header", "Authorization:${MCP_HEADER_AUTHORIZATION}"],
      env: { NODE_TLS_REJECT_UNAUTHORIZED: "0" },
      secret_env: ["MCP_HEADER_AUTHORIZATION"],
    });
    expect(JSON.stringify(cfg)).not.toContain(SYN_TOKEN);
    expect(secrets.envFor("outline", cfg.mcp_servers.outline)).toEqual({ MCP_HEADER_AUTHORIZATION: `Bearer ${SYN_TOKEN}` });
  });

  it("handles spaced Name: Value, multiple headers with collision suffixes, and refuses non-mcp-remote or existing ${VAR}", () => {
    const multi: ImportedConnector = {
      key: "claude:user:multi", source: "claude", scope: "user", name: "multi", kind: "stdio",
      command: "mcp-remote",
      args: [
        "https://outline.example.invalid/mcp",
        "--header", `Authorization: Bearer ${SYN_TOKEN}`,
        "--header", `Authorization:Bearer ${SYN_SECOND}`,
        "--header", "X-Already:${EXISTING_VAR}",
        "--header", "X-Short:tiny",
      ],
      env: { MCP_HEADER_AUTHORIZATION: "preset-12345678" },
    };
    const { settings } = makeRig([multi]);
    const p = settings.preview("owner", multi.key) as any;
    expect(p.positions.find((x: any) => x.key === "arg:3").extractable_header).toEqual({ header: "Authorization", env_name: "MCP_HEADER_AUTHORIZATION_2" });
    expect(p.positions.find((x: any) => x.key === "arg:5").extractable_header).toEqual({ header: "Authorization", env_name: "MCP_HEADER_AUTHORIZATION_3" });
    expect(p.positions.find((x: any) => x.key === "arg:7").extractable_header).toBeUndefined();
    expect(p.positions.find((x: any) => x.key === "arg:9").extractable_header).toBeUndefined();

    // Non-mcp-remote command must NOT offer extractable_header.
    const other: ImportedConnector = {
      key: "claude:user:other", source: "claude", scope: "user", name: "other", kind: "stdio",
      command: "npx", args: ["-y", "other-tool@1.0.0", "--header", `Authorization:Bearer ${SYN_TOKEN}`],
    };
    const r2 = makeRig([other]);
    const p2 = r2.settings.preview("owner", other.key) as any;
    expect(p2.positions.some((x: any) => x.extractable_header)).toBe(false);

    // NODE_TLS_REJECT_UNAUTHORIZED only exempts "0" and "1" (never a secret value).
    expect(importValueClass("0", "NODE_TLS_REJECT_UNAUTHORIZED")).toBe("plain");
    expect(importValueClass("1", "NODE_TLS_REJECT_UNAUTHORIZED")).toBe("plain");
    expect(importValueClass(SYN_TOKEN, "NODE_TLS_REJECT_UNAUTHORIZED")).toBe("key");
    expect(importValueClass("custom", "NODE_TLS_REJECT_UNAUTHORIZED")).toBeNull();
  });

  it("skips managed HTTP headers automatically and lists them in skipped_managed", () => {
    const httpSrv: ImportedConnector = {
      key: "claude:user:web", source: "claude", scope: "user", name: "web", kind: "http",
      url: "https://mcp.example.invalid/mcp",
      headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: `Bearer ${SYN_TOKEN}` },
    };
    const { settings, cfg, secrets } = makeRig([httpSrv]);
    const p = settings.preview("owner", httpSrv.key) as any;
    expect(p.skipped_managed).toEqual(["Accept", "Content-Type"]);
    expect(p.positions).toEqual([{ key: "header:Authorization", where: "header", name: "Authorization", key_like: true }]);
    const plan = settings.plan("PUT", "/api/settings/connectors/servers/web", { import_id: p.import_id, plain: [] }, "owner");
    settings.apply(plan, cfg, () => {});
    expect(cfg.mcp_servers.web).toEqual({ type: "http", display_name: "web", url: "https://mcp.example.invalid/mcp", secret_headers: ["Authorization"] });
    expect(secrets.headersFor("web", cfg.mcp_servers.web, "https://mcp.example.invalid/mcp")).toEqual({ Authorization: `Bearer ${SYN_TOKEN}` });
  });

  it("re-imports over an existing connector with replace_existing: true, removing plaintext argv tokens while preserving agents", () => {
    const existingCfg = {
      defaults: { mcp_servers: ["outline"] },
      instances: { alpha: { working_directory: "/w/a", mcp_servers: ["outline"] }, beta: { working_directory: "/w/b" } },
      mcp_servers: {
        outline: {
          type: "stdio", display_name: "outline", command: "npx",
          args: ["-y", "mcp-remote", "https://outline.example.invalid/mcp", "--header", `Authorization:Bearer ${SYN_TOKEN}`],
          env: { NODE_TLS_REJECT_UNAUTHORIZED: "0" },
        },
      },
    };
    const rotated = outlineServer(SYN_ROTATED, true);
    const { settings, cfg, secrets } = makeRig([rotated], existingCfg);
    const p = settings.preview("owner", rotated.key) as any;
    expect(p.exists).toBe(true);

    const body = {
      import_id: p.import_id,
      plain: ["arg:1", "arg:2", "arg:3", "arg:4", "env:NODE_TLS_REJECT_UNAUTHORIZED"],
      extract_header_args: ["arg:5"],
    };
    // Without replace_existing: true, still fails closed with 409 server_exists.
    expect(() => settings.plan("PUT", "/api/settings/connectors/servers/outline", body, "owner"))
      .toThrow(expect.objectContaining({ status: 409, code: "server_exists" }));

    // With replace_existing: true, replaces definition + rotates key + preserves agents and fleet default.
    const plan = settings.plan("PUT", "/api/settings/connectors/servers/outline", { ...body, replace_existing: true }, "owner");
    expect(plan.stdioCommand).toBe(true);
    expect(plan.summary[0]?.text).toContain("Change AgEnD connector outline");
    settings.apply(plan, cfg, () => {});
    expect(cfg.mcp_servers.outline.args).toEqual(["-y", "mcp-remote", "https://outline.example.invalid/mcp", "--header", "Authorization:${MCP_HEADER_AUTHORIZATION}"]);
    expect(JSON.stringify(cfg)).not.toContain(SYN_TOKEN);
    expect(JSON.stringify(cfg)).not.toContain(SYN_ROTATED);
    expect(secrets.envFor("outline", cfg.mcp_servers.outline)).toEqual({ MCP_HEADER_AUTHORIZATION: `Bearer ${SYN_ROTATED}` });
    expect(cfg.instances.alpha.mcp_servers).toEqual(["outline"]);
    expect(cfg.defaults.mcp_servers).toEqual(["outline"]);
  });

  it("sets stdioCommand: true when replacing an existing server with an identical run and only a rotated secret", () => {
    const existingCfg = {
      defaults: {},
      instances: { alpha: { working_directory: "/w/a", mcp_servers: ["outline"] } },
      mcp_servers: {
        outline: {
          type: "stdio", display_name: "outline", command: "npx",
          args: ["-y", "mcp-remote", "https://outline.example.invalid/mcp", "--header", "Authorization:${MCP_HEADER_AUTHORIZATION}"],
          env: { NODE_TLS_REJECT_UNAUTHORIZED: "0" },
          secret_env: ["MCP_HEADER_AUTHORIZATION"],
        },
      },
    };
    const rotated = outlineServer(SYN_ROTATED);
    const { settings } = makeRig([rotated], existingCfg);
    const p = settings.preview("owner", rotated.key) as any;
    // runOf(existing) === runOf(def); only fromImport carries the rotated secret value.
    const plan = settings.plan("PUT", "/api/settings/connectors/servers/outline", {
      import_id: p.import_id,
      plain: ["arg:1", "arg:2", "arg:3", "arg:4", "env:NODE_TLS_REJECT_UNAUTHORIZED"],
      extract_header_args: ["arg:5"],
      replace_existing: true,
    }, "owner");
    expect(plan.stdioCommand).toBe(true);
  });

  it("binds replace_existing and extract_header_args into the confirmation fingerprint", () => {
    const srv = outlineServer(SYN_TOKEN);
    const { settings } = makeRig([srv]);
    const p = settings.preview("owner", srv.key) as any;
    const baseBody = {
      import_id: p.import_id,
      plain: ["arg:1", "arg:2", "arg:3", "arg:4", "env:NODE_TLS_REJECT_UNAUTHORIZED"],
      extract_header_args: ["arg:5"],
    };
    const planNoReplace = settings.plan("PUT", "/api/settings/connectors/servers/outline", { ...baseBody, replace_existing: false }, "owner");
    const planReplace = settings.plan("PUT", "/api/settings/connectors/servers/outline", { ...baseBody, replace_existing: true }, "owner");
    expect(planNoReplace.fingerprint).not.toEqual(planReplace.fingerprint);
    expect(planNoReplace.fingerprint).toContain(false);
    expect(planReplace.fingerprint).toContain(true);

    // Distinct extract_header_args sets produce distinct fingerprints.
    const dual: ImportedConnector = {
      key: "claude:user:dual", source: "claude", scope: "user", name: "dual", kind: "stdio",
      command: "npx",
      args: [
        "-y", "mcp-remote", "https://outline.example.invalid/mcp",
        "--header", `Authorization:Bearer ${SYN_TOKEN}`,
        "--header", `X-Api-Key:${SYN_SECOND}`,
      ],
    };
    const r2 = makeRig([dual]);
    const p2 = r2.settings.preview("owner", dual.key) as any;
    const extractBoth = r2.settings.plan("PUT", "/api/settings/connectors/servers/dual", {
      import_id: p2.import_id, plain: ["arg:1", "arg:2", "arg:3", "arg:4", "arg:6"], extract_header_args: ["arg:5", "arg:7"],
    }, "owner");
    const extractOne = r2.settings.plan("PUT", "/api/settings/connectors/servers/dual", {
      import_id: p2.import_id, plain: ["arg:1", "arg:2", "arg:3", "arg:4", "arg:6", "arg:7"], extract_header_args: ["arg:5"],
    }, "owner");
    expect(extractBoth.fingerprint).not.toEqual(extractOne.fingerprint);
    expect(extractBoth.fingerprint).toContainEqual(["arg:5", "arg:7"]);
    expect(extractOne.fingerprint).toContainEqual(["arg:5"]);
  });

  it("restricts mcp-remote header extraction strictly to recognized runners/packages before --header", () => {
    const cases: Array<[string, ImportedConnector, boolean]> = [
      ["npx without mcp-remote", { key: "k1", source: "claude", scope: "user", name: "k1", kind: "stdio", command: "npx", args: ["-y", "other-tool", "--header", `X-Key:${SYN_TOKEN}`] }, false],
      ["non-runner command with mcp-remote arg", { key: "k2", source: "claude", scope: "user", name: "k2", kind: "stdio", command: "python", args: ["mcp-remote", "--header", `X-Key:${SYN_TOKEN}`] }, false],
      ["mcp-remote only after --header", { key: "k3", source: "claude", scope: "user", name: "k3", kind: "stdio", command: "npx", args: ["-y", "other-tool", "--header", `X-Key:${SYN_TOKEN}`, "mcp-remote"] }, false],
      ["pinned npx mcp-remote@0.1.38", { key: "k4", source: "claude", scope: "user", name: "k4", kind: "stdio", command: "npx", args: ["-y", "mcp-remote@0.1.38", "https://outline.example.invalid/mcp", "--header", `X-Key:${SYN_TOKEN}`] }, true],
      ["direct mcp-remote binary", { key: "k5", source: "claude", scope: "user", name: "k5", kind: "stdio", command: "/usr/local/bin/mcp-remote", args: ["https://outline.example.invalid/mcp", "--header", `X-Key:${SYN_TOKEN}`] }, true],
    ];
    for (const [label, srv, want] of cases) {
      const { settings } = makeRig([srv]);
      const p = settings.preview("owner", srv.key) as any;
      const ex = p.positions.filter((x: any) => !!x.extractable_header);
      expect(ex.length > 0, label).toBe(want);
      if (!want) {
        const headerIdx = srv.args!.indexOf("--header") + 2;
        expect(() => settings.plan("PUT", `/api/settings/connectors/servers/${srv.name}`, {
          import_id: p.import_id, plain: [], extract_header_args: [`arg:${headerIdx}`],
        }, "owner"), label).toThrow(expect.objectContaining({ status: 400, code: "invalid_extract" }));
      }
    }
  });
});

describe("M-4892 PR-B: UI import UX (EN & zh-TW)", () => {
  const until = async (test: () => unknown) => { for (let i = 0; i < 120 && !test(); i++) await settle(3); };
  const btn = (pg: AppPage, text: string) => Array.from(pg.root.querySelectorAll("button")).find((b: any) => b.textContent.trim() === text) as any;

  async function mountUi(language: string, respond: (path: string, options: any) => { status?: number; body: unknown } | undefined) {
    const pg = page({ url: "http://127.0.0.1:19280/settings/connectors", storage: { agend_tour_done: "1" } }); mounted.push(pg);
    const calls: Array<{ path: string; options: any }> = [];
    (globalThis as any).fetch = async (path: string, options: any = {}) => {
      calls.push({ path, options });
      const r = respond(path, options) ?? { body: { ok: true } };
      return { ok: (r.status ?? 200) < 300, status: r.status ?? 200, headers: { get: () => "application/json" }, json: async () => r.body };
    };
    await import("/ui/js/settings-strings.js");
    const i18n = await import("/assets/app-i18n.js"); i18n.setLang(language, { store: false });
    const module = await import("/ui/js/settings-agend-connectors.js");
    await pg.mount(h(module.AgendConnectorsSection, {}));
    await until(() => pg.root.querySelector(".agend-connectors-intro button:not([disabled])"));
    return { pg, calls };
  }

  it.each(["en", "zh-TW"])("surfaces GET /import failure instead of claiming no servers were found (%s)", async (language) => {
    const { pg } = await mountUi(language, (path) => {
      if (path === "/api/settings/connectors") return { body: { servers: [], agents: [] } };
      if (path === "/api/settings/connectors/import") return { status: 503, body: { error: "connectors_unavailable" } };
      return undefined;
    });
    fire(btn(pg, language === "en" ? "Bring in from an AI tool's settings" : "從 AI 工具的設定匯入"), "click");
    await until(() => pg.root.querySelector(".agend-connector-import .feedback.error"));
    const text = pg.root.querySelector(".agend-connector-import")!.textContent!;
    expect(text).toContain(language === "en" ? "AgEnD isn't ready to save connectors right now." : "AgEnD 目前無法儲存連接器設定。");
    expect(text).not.toContain(language === "en" ? "No MCP servers were found" : "沒有找到 MCP 伺服器");
    if (language === "zh-TW") { expect(text).not.toContain("您"); expect(text).not.toContain("；"); }
  });

  it.each(["en", "zh-TW"])("shows exists badge, TLS warning, skipped managed note, Move-to-secret default, replace-existing toggle, and localized refusal labels (%s)", async (language) => {
    let putCount = 0;
    const { pg, calls } = await mountUi(language, (path) => {
      if (path === "/api/settings/connectors") {
        return {
          body: {
            servers: [{ id: "outline", type: "stdio", display_name: "outline", command: "npx", args: [], secrets: [], tools: null, tools_changed: false, fleet_default: false, agents: ["alpha"], loopback_http: false }],
            agents: [{ name: "alpha", servers: ["outline"], in_hub_answers: false }],
          },
        };
      }
      if (path === "/api/settings/connectors/import") {
        return { body: { servers: [{ key: "claude:user:outline", source: "claude", scope: "user", name: "outline", kind: "stdio", suggested_id: "outline", exists: true }] } };
      }
      if (path === "/api/settings/connectors/import/preview") {
        return {
          body: {
            ok: true, import_id: "cs_imp", source: "claude", scope: "user", name: "outline", kind: "stdio", command: "npx", suggested_id: "outline", exists: true,
            names_path: false, tls_verify_disabled: true, skipped_managed: ["PATH"],
            positions: [
              { key: "arg:1", where: "arg", name: "1", value: "-y" },
              { key: "arg:2", where: "arg", name: "2" },
              { key: "arg:5", where: "arg", name: "5", key_like: true, extractable_header: { header: "Authorization", env_name: "MCP_HEADER_AUTHORIZATION" } },
              { key: "env:NODE_TLS_REJECT_UNAUTHORIZED", where: "env", name: "NODE_TLS_REJECT_UNAUTHORIZED", value: "0" },
            ],
          },
        };
      }
      if (path.startsWith("/api/settings/connectors/servers/")) {
        putCount++;
        if (putCount === 1) return { status: 409, body: { error: "import_arg_opaque", problems: ["arg:2"] } };
        return { status: 200, body: { ok: true } };
      }
      return undefined;
    });

    fire(btn(pg, language === "en" ? "Bring in from an AI tool's settings" : "從 AI 工具的設定匯入"), "click");
    await until(() => pg.root.querySelector(".agend-connector-found li"));
    expect(pg.root.querySelector(".agend-connector-found")!.textContent).toContain(language === "en" ? "Already in AgEnD" : "已在 AgEnD 中");

    fire(pg.root.querySelector(".agend-connector-found button") as any, "click");
    await until(() => pg.root.querySelector(".agend-connector-positions li"));
    const cardText = () => pg.root.querySelector(".agend-connector-import")!.textContent!;
    expect(cardText()).toContain("NODE_TLS_REJECT_UNAUTHORIZED");
    expect(cardText()).toContain(language === "en" ? "Skipped because AgEnD sets these itself: PATH" : "以下項目由 AgEnD 自行管理，匯入時會略過：PATH");
    expect(cardText()).toContain(language === "en"
      ? "Move Authorization to secret environment variable MCP_HEADER_AUTHORIZATION"
      : "將 Authorization 移到機密環境變數 MCP_HEADER_AUTHORIZATION");
    // Source tool and scope stay visible in the preview header.
    const sourceHead = pg.root.querySelector(".agend-connector-source")!.textContent!;
    expect(sourceHead).toContain("outline");
    expect(sourceHead).toContain("Claude Code");
    expect(sourceHead).toContain(language === "en" ? "user settings" : "使用者設定");

    // Move checkbox is checked by default, sits first, and Plain checkbox is disabled while Move is checked.
    const extractRow = pg.root.querySelector(".agend-connector-extract")!.closest("li")!;
    const boxes = [...extractRow.querySelectorAll("input[type=checkbox]")] as any[];
    expect(boxes.length).toBe(2);
    expect(boxes[0].checked).toBe(true);
    expect(boxes[1].checked).toBe(false);
    expect(boxes[1].disabled).toBe(true);

    // First submit returns 409 import_arg_opaque -> error placed inline right inside the failing arg:2 row (not below env list).
    fire(pg.root.querySelector(".agend-connector-preview .btn-primary") as any, "click");
    await until(() => pg.root.querySelector('li[data-position="arg:2"] .agend-connector-pos-error'));
    const arg2Row = pg.root.querySelector('li[data-position="arg:2"]')!;
    expect(arg2Row.className).toContain("has-error");
    expect(arg2Row.textContent).toContain(language === "en" ? "argument 2" : "第 2 個參數");
    expect(arg2Row.querySelector(".agend-connector-pos-error")!.textContent).toContain(language === "en" ? "Don't mark a key or token Plain" : "請勿把金鑰或權杖標為一般值");
    expect(pg.root.querySelector(".agend-connector-import > .feedback.error")).toBeNull();
    if (language === "zh-TW") { expect(cardText()).not.toContain("您"); expect(cardText()).not.toContain("；"); }

    // Check Replace existing and submit -> sends extract_header_args + replace_existing: true.
    const replaceBox = pg.root.querySelector(".agend-connector-replace input[type=checkbox]") as any;
    replaceBox.checked = true; fire(replaceBox, "change"); await settle();
    expect(pg.root.querySelector(".agend-connector-preview .btn-primary")!.textContent!.trim()).toBe(language === "en" ? "Replace and bring in" : "覆蓋並匯入");
    fire(pg.root.querySelector(".agend-connector-preview .btn-primary") as any, "click");
    await until(() => calls.filter(c => c.options.method === "PUT").length === 2);
    const secondPut = JSON.parse(calls.filter(c => c.options.method === "PUT")[1]!.options.body);
    expect(secondPut).toEqual({
      import_id: "cs_imp",
      plain: ["arg:1", "env:NODE_TLS_REJECT_UNAUTHORIZED"],
      extract_header_args: ["arg:5"],
      replace_existing: true,
    });
  });

  it("maps server_id_invalid, import_address_unusable, and held confirmation outcomes cleanly instead of err_failed", async () => {
    const responses: Array<{ status: number; body: any }> = [
      { status: 400, body: { error: "server_id_invalid", problems: ["id bad"] } },
      { status: 409, body: { error: "import_address_unusable" } },
      { status: 409, body: { error: "Change could not be applied (apply_rejected: import_expired)", pending_state: "failed" } },
      { status: 409, body: { error: "withdrawn", pending_state: "rejected" } },
    ];
    let idx = 0;
    const { pg } = await mountUi("zh-TW", (path) => {
      if (path === "/api/settings/connectors") return { body: { servers: [], agents: [] } };
      if (path === "/api/settings/connectors/import") return { body: { servers: [{ key: "claude:user:w", source: "claude", scope: "user", name: "w", kind: "http", suggested_id: "w" }] } };
      if (path === "/api/settings/connectors/import/preview") return { body: { ok: true, import_id: "cs_imp", source: "claude", kind: "http", address: null, userinfo: false, suggested_id: "w", positions: [] } };
      if (path.startsWith("/api/settings/connectors/servers/")) return responses[idx++];
      return undefined;
    });
    fire(btn(pg, "從 AI 工具的設定匯入"), "click");
    await until(() => pg.root.querySelector(".agend-connector-found button"));
    fire(pg.root.querySelector(".agend-connector-found button") as any, "click");
    await until(() => pg.root.querySelector(".agend-connector-preview"));
    expect(pg.root.querySelector(".agend-connector-preview")!.textContent).toContain("無法直接匯入");

    const submit = () => fire(pg.root.querySelector(".agend-connector-preview .btn-primary") as any, "click");
    const feedbackText = () => pg.root.querySelector(".agend-connector-import > .feedback.error")?.textContent ?? "";

    submit(); await until(() => feedbackText().includes("這個簡稱格式不符"));
    submit(); await until(() => feedbackText().includes("不是有效的 https:// 或 http:// 網址"));
    submit(); await until(() => feedbackText().includes("這次匯入已過期"));
    submit(); await until(() => feedbackText().includes("你已取消這次變更"));
    expect(feedbackText()).not.toContain("操作失敗");
    expect(pg.root.textContent).not.toContain("您");
    expect(pg.root.textContent).not.toContain("；");
  });
});
