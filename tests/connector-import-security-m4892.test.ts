/**
 * M-4892 PR-A: security, correctness, and structured warn logging for AgEnD connector imports.
 * Synthetic values only; no real accounts or host CLI configs.
 */
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { findImportableConnectors, type ConnectorImportDiagnostic, type ImportedConnector } from "../src/connector-import.js";
import { ConnectorSettings, connectorRouteLabel, importPositions } from "../src/connector-settings.js";
import { ConnectorSecrets } from "../src/connector-secrets.js";
import { SettingsConfirmationStore } from "../src/settings-confirmation.js";
import { SettingsHttpConfirmation } from "../src/settings-http-confirmation.js";
import { handleSettingsRequest } from "../src/settings-api.js";
import { WebSessionStore, csrfTokenFor, tokenEpoch } from "../src/web-session.js";

const SYN_SECRET = ["sk", "proj", "m4892SyntheticSecret0123456"].join("-");
const SYN_OTHER = ["ghp", "m4892SyntheticOther0123456789"].join("_");

const dirs: string[] = [];
const tmpDir = (prefix: string) => { const d = mkdtempSync(join(tmpdir(), prefix)); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function makeRig(imports: ImportedConnector[], warn = vi.fn()) {
  const dir = tmpDir("m4892-a-");
  const cfg: any = { defaults: {}, instances: { alpha: {} }, mcp_servers: {} };
  const raw = { instances: { alpha: {} } } as any;
  const secrets = new ConnectorSecrets(dir);
  const settings = new ConnectorSettings({ dataDir: dir, config: () => cfg, raw: () => raw, secrets, imports: () => imports, logger: { warn } });
  return { dir, cfg, raw, secrets, settings, warn };
}

describe("M-4892 PR-A: C25 duplicate query parameter leak prevention", () => {
  it("evaluates every repeated query occurrence individually and refuses to leak a secret behind a plain first value", () => {
    const server: ImportedConnector = {
      key: "claude:user:dupq", source: "claude", scope: "user", name: "dupq", kind: "http",
      url: `https://mcp.example.invalid/mcp?k=1&k=${SYN_SECRET}&mode=on`,
    };
    const { settings, cfg } = makeRig([server]);
    const preview = settings.preview("owner", server.key) as any;
    expect(JSON.stringify(preview)).not.toContain(SYN_SECRET);
    expect(preview.positions).toEqual([
      { key: "query-at:0:k", where: "query", name: "k (1)", value: "1" },
      { key: "query-at:1:k", where: "query", name: "k (2)", key_like: true },
      { key: "query:mode", where: "query", name: "mode", value: "on" },
    ]);

    const autoPlain = preview.positions.filter((p: any) => typeof p.value === "string").map((p: any) => p.key);
    expect(autoPlain).toEqual(["query-at:0:k", "query:mode"]);

    // Auto-plain alone must fail closed on the hidden second occurrence.
    expect(() => settings.plan("PUT", "/api/settings/connectors/servers/dupq", { import_id: preview.import_id, plain: autoPlain }, "owner"))
      .toThrow(expect.objectContaining({ status: 409, code: "import_query_opaque", problems: ["query-at:1:k"] }));

    // Legacy unindexed key `query:k` must NOT satisfy repeated occurrences.
    expect(() => settings.plan("PUT", "/api/settings/connectors/servers/dupq", { import_id: preview.import_id, plain: ["query:k", "query:mode"] }, "owner"))
      .toThrow(expect.objectContaining({ status: 409, code: "import_query_opaque", problems: ["query-at:0:k", "query-at:1:k"] }));

    // Reveal refuses ambiguous `query:k`, non-digit indices, and `query-at` on unique params; resolves exact occurrences via `query-at`.
    expect(() => settings.reveal("owner", preview.import_id, "query:k")).toThrow(expect.objectContaining({ status: 404, code: "position_not_found" }));
    expect(() => settings.reveal("owner", preview.import_id, "query-at: :k")).toThrow(expect.objectContaining({ status: 404, code: "position_not_found" }));
    expect(() => settings.reveal("owner", preview.import_id, "query-at:2:mode")).toThrow(expect.objectContaining({ status: 404, code: "position_not_found" }));
    expect(settings.reveal("owner", preview.import_id, "query-at:0:k")).toEqual({ value: "1" });
    expect(settings.reveal("owner", preview.import_id, "query-at:1:k")).toEqual({ value: SYN_SECRET });

    // Only explicit opt-in on every occurrence admits the server.
    const plan = settings.plan("PUT", "/api/settings/connectors/servers/dupq", {
      import_id: preview.import_id, plain: ["query-at:0:k", "query-at:1:k", "query:mode"],
    }, "owner");
    settings.apply(plan, cfg, () => {});
    expect(cfg.mcp_servers.dupq.url).toContain("k=1");
  });

  it("handles reverse order (secret first, plain second), secret-named repeated params, and colons in param names", () => {
    const rev: ImportedConnector = {
      key: "claude:user:rev", source: "claude", scope: "user", name: "rev", kind: "http",
      url: `https://mcp.example.invalid/mcp?k=${SYN_SECRET}&k=1`,
    };
    const posRev = importPositions(rev);
    expect(posRev).toEqual([
      { key: "query-at:0:k", where: "query", name: "k (1)", key_like: true },
      { key: "query-at:1:k", where: "query", name: "k (2)", value: "1" },
    ]);

    const secretNamed: ImportedConnector = {
      key: "claude:user:sn", source: "claude", scope: "user", name: "sn", kind: "http",
      url: "https://mcp.example.invalid/mcp?token=1&token=2",
    };
    // Both must stay hidden because paramName is "token" (not "token (1)").
    expect(importPositions(secretNamed)).toEqual([
      { key: "query-at:0:token", where: "query", name: "token (1)" },
      { key: "query-at:1:token", where: "query", name: "token (2)" },
    ]);

    const colonParam: ImportedConnector = {
      key: "claude:user:colon", source: "claude", scope: "user", name: "colon", kind: "http",
      url: "https://mcp.example.invalid/mcp?a%3Ab=1&a%3Ab=2",
    };
    const { settings } = makeRig([colonParam]);
    const p = settings.preview("owner", colonParam.key) as any;
    expect(p.positions).toEqual([
      { key: "query-at:0:a:b", where: "query", name: "a:b (1)", value: "1" },
      { key: "query-at:1:a:b", where: "query", name: "a:b (2)", value: "2" },
    ]);
    expect(settings.reveal("owner", p.import_id, "query-at:1:a:b")).toEqual({ value: "2" });
  });
});

describe("M-4892 PR-A: all failing positions & accurate URL refusal codes", () => {
  it("reports every opaque arg, every opaque query param, and every non-secret value instead of stopping at the first", () => {
    const stdioSrv: ImportedConnector = {
      key: "claude:user:multi", source: "claude", scope: "user", name: "multi", kind: "stdio",
      command: "npx", args: ["-y", "./one", "./two", "./three"],
      env: { LANG: "zh-TW", EMPTY: "", PADDED: ` ${SYN_SECRET} `, GOOD: SYN_SECRET },
    };
    const { settings } = makeRig([stdioSrv]);
    const p = settings.preview("owner", stdioSrv.key) as any;
    expect(() => settings.plan("PUT", "/api/settings/connectors/servers/multi", { import_id: p.import_id, plain: ["arg:1"] }, "owner"))
      .toThrow(expect.objectContaining({ status: 409, code: "import_arg_opaque", problems: ["arg:2", "arg:3", "arg:4"] }));
    expect(() => settings.plan("PUT", "/api/settings/connectors/servers/multi", { import_id: p.import_id, plain: ["arg:1", "arg:2", "arg:3", "arg:4"] }, "owner"))
      .toThrow(expect.objectContaining({ status: 409, code: "import_value_not_secret", problems: ["env:LANG", "env:EMPTY", "env:PADDED"] }));

    const httpSrv: ImportedConnector = {
      key: "claude:user:multihttp", source: "claude", scope: "user", name: "multihttp", kind: "http",
      url: "https://mcp.example.invalid/mcp?a=foo&b=bar",
      headers: { "X-A": "short", "X-B": " padded12345 " },
    };
    const r2 = makeRig([httpSrv]);
    const p2 = r2.settings.preview("owner", httpSrv.key) as any;
    expect(() => r2.settings.plan("PUT", "/api/settings/connectors/servers/mh", { import_id: p2.import_id, plain: [] }, "owner"))
      .toThrow(expect.objectContaining({ status: 409, code: "import_query_opaque", problems: ["query:a", "query:b"] }));
    expect(() => r2.settings.plan("PUT", "/api/settings/connectors/servers/mh", { import_id: p2.import_id, plain: ["query:a", "query:b"] }, "owner"))
      .toThrow(expect.objectContaining({ status: 409, code: "import_value_not_secret", problems: ["header:X-A", "header:X-B"] }));
  });

  it("does not misreport #fragment or non-http schemes with secrets as import_http_secret", () => {
    const frag: ImportedConnector = {
      key: "claude:user:frag", source: "claude", scope: "user", name: "frag", kind: "http",
      url: "https://mcp.example.invalid/mcp#section", headers: { Authorization: `Bearer ${SYN_SECRET}` },
    };
    const ws: ImportedConnector = {
      key: "claude:user:ws", source: "claude", scope: "user", name: "ws", kind: "http",
      url: "ws://mcp.example.invalid/mcp", headers: { Authorization: `Bearer ${SYN_SECRET}` },
    };
    const plainHttp: ImportedConnector = {
      key: "claude:user:plainhttp", source: "claude", scope: "user", name: "plainhttp", kind: "http",
      url: "http://mcp.example.invalid/mcp", headers: { Authorization: `Bearer ${SYN_SECRET}` },
    };
    const loopback: ImportedConnector = {
      key: "claude:user:loopback", source: "claude", scope: "user", name: "loopback", kind: "http",
      url: "http://127.0.0.1:9000/mcp", headers: { Authorization: `Bearer ${SYN_SECRET}` },
    };
    const { settings, cfg } = makeRig([frag, ws, plainHttp, loopback]);

    const pFrag = settings.preview("owner", frag.key) as any;
    expect(() => settings.plan("PUT", "/api/settings/connectors/servers/frag", { import_id: pFrag.import_id, plain: [] }, "owner"))
      .toThrow(expect.objectContaining({ status: 400, code: "server_invalid", problems: ["mcp_servers.frag.url must not have a #fragment"] }));

    const pWs = settings.preview("owner", ws.key) as any;
    expect(pWs.address).toBeNull();
    expect(() => settings.plan("PUT", "/api/settings/connectors/servers/ws", { import_id: pWs.import_id, plain: [] }, "owner"))
      .toThrow(expect.objectContaining({ status: 409, code: "import_address_unusable" }));

    const pHttp = settings.preview("owner", plainHttp.key) as any;
    expect(() => settings.plan("PUT", "/api/settings/connectors/servers/plainhttp", { import_id: pHttp.import_id, plain: [] }, "owner"))
      .toThrow(expect.objectContaining({ status: 409, code: "import_http_secret" }));

    const pLoop = settings.preview("owner", loopback.key) as any;
    const plan = settings.plan("PUT", "/api/settings/connectors/servers/loopback", { import_id: pLoop.import_id, plain: [] }, "owner");
    settings.apply(plan, cfg, () => {});
    expect(cfg.mcp_servers.loopback.secret_headers).toEqual(["Authorization"]);
  });
});

describe("M-4892 PR-A: SettingsConfirmationError preserves problems & logs refusals without leaking values", () => {
  function httpHarness(imports: ImportedConnector[]) {
    const dir = tmpDir("m4892-http-");
    const fleetConfig: any = { defaults: {}, instances: { alpha: {} }, mcp_servers: {} };
    const warns: Array<{ fields: Record<string, unknown>; msg: string }> = [];
    const logger = {
      info() {}, debug() {}, error() {},
      warn(fields: Record<string, unknown>, msg: string) { warns.push({ fields, msg }); },
    };
    const connectors = new ConnectorSettings({
      dataDir: dir, config: () => fleetConfig, raw: () => ({ instances: { alpha: {} } }) as any,
      secrets: new ConnectorSecrets(dir), imports: () => imports, logger,
    });
    const TOKEN = "t".repeat(48);
    const sessions = new WebSessionStore();
    const sess = sessions.create({ tier: "admin", surface: "local", label: "admin", tokenEpoch: tokenEpoch(TOKEN) });
    const store = new SettingsConfirmationStore({ now: () => Date.now(), audit() {} });
    const ctx: any = { webToken: TOKEN, webSessions: sessions, fleetConfig, dataDir: dir, logger, connectors: () => connectors, saveFleetConfig: () => {} };
    const gate = new SettingsHttpConfirmation(store, {
      principal: () => ({ id: sess.sessionId, label: "admin", source: "web_session", current: () => true, localAdmin: () => true }),
      baseline: async () => ({
        config: fleetConfig, classic: {}, fingerprint: "fp",
        connectorChange: (m, p, b, binding) => connectors.plan(m, p, b, binding),
      }),
      snapshot: () => ({}),
      connectorRefused: (method, path, status, code, problems) => logger.warn(
        { route: connectorRouteLabel(method, path), status, code, ...(problems?.length ? { problems } : {}) },
        "connector settings proposal refused",
      ),
    });
    const call = (method: string, path: string, body?: unknown) => new Promise<{ status: number; body: any }>((resolve) => {
      const headers: Record<string, string> = {
        host: "127.0.0.1:19280", origin: "http://127.0.0.1:19280",
        cookie: `agend_session=${sess.sessionId}`, "sec-fetch-site": "same-origin",
        "x-agend-csrf": csrfTokenFor(sess.sessionId), "content-type": "application/json",
      };
      const req = Object.assign(new EventEmitter(), { method, url: path, headers, destroy() {} });
      let status = 0;
      const res = Object.assign(new EventEmitter(), {
        headersSent: false, destroyed: false, once() {}, setHeader() {},
        writeHead(c: number) { status = c; (res as any).headersSent = true; },
        end: (t = "") => resolve({ status, body: t ? JSON.parse(String(t)) : null }),
      });
      const url = new URL(path, "http://127.0.0.1:19280");
      const next = (r: any, s: any, u: URL) => handleSettingsRequest(r, s, u, ctx);
      if (!gate.handle(req as never, res as never, url, next)) next(req, res, url);
      queueMicrotask(() => {
        if (body !== undefined) req.emit("data", Buffer.from(JSON.stringify(body)));
        req.emit("end");
      });
    });
    return { call, warns, connectors, ctx };
  }

  it("carries problems through PUT confirmation proposals and logs normalized routes without echoing raw ids or secrets", async () => {
    const srv: ImportedConnector = {
      key: "claude:user:res", source: "claude", scope: "user", name: "res", kind: "stdio",
      command: "npx", args: ["-y", "./a", "./b"], env: { "BAD-ENV": "value", LANG: "zh-TW", TOKEN: SYN_SECRET },
    };
    const h = httpHarness([srv]);
    const p = await h.call("POST", "/api/settings/connectors/import/preview", { key: srv.key });
    expect(p.status).toBe(200);

    // 1. Opaque args -> problems carried through SettingsConfirmationError
    const rArgs = await h.call("PUT", "/api/settings/connectors/servers/res", { import_id: p.body.import_id, plain: ["arg:1"] });
    expect(rArgs).toEqual({ status: 409, body: { error: "import_arg_opaque", problems: ["arg:2", "arg:3"] } });

    // 2. Short non-secret env -> problems carried
    const rShort = await h.call("PUT", "/api/settings/connectors/servers/res", { import_id: p.body.import_id, plain: ["arg:1", "arg:2", "arg:3", "env:BAD-ENV"] });
    expect(rShort).toEqual({ status: 409, body: { error: "import_value_not_secret", problems: ["env:LANG"] } });

    // 3. Invalid env name -> server_invalid with problems carried
    const rInvalid = await h.call("PUT", "/api/settings/connectors/servers/res", { import_id: p.body.import_id, plain: ["arg:1", "arg:2", "arg:3", "env:BAD-ENV", "env:LANG"] });
    expect(rInvalid).toEqual({ status: 400, body: { error: "server_invalid", problems: ["mcp_servers.res.env.BAD-ENV is not a valid environment variable name"] } });

    // 4. Accidentally pasted secret in the server id segment -> refused AND never echoed in logs
    const rBadId = await h.call("PUT", `/api/settings/connectors/servers/${encodeURIComponent(SYN_OTHER)}`, { import_id: p.body.import_id, plain: ["arg:1"] });
    expect(rBadId.status).toBe(400);
    expect(rBadId.body.error).toBe("server_id_invalid");
    expect(rBadId.body.problems?.length).toBeGreaterThan(0);

    // 5. Malformed percent encoding in server id -> 400 server_id_invalid, not 500
    const rPct = await h.call("PUT", "/api/settings/connectors/servers/%ZZ", { import_id: p.body.import_id, plain: ["arg:1"] });
    expect(rPct.status).toBe(400);
    expect(rPct.body.error).toBe("server_id_invalid");

    // 6. API-level refusals (preview 404, stage 400, unexpected 500) are logged without values or raw err.message
    expect((await h.call("POST", "/api/settings/connectors/import/preview", { key: "claude:user:missing" })).status).toBe(404);
    expect((await h.call("POST", "/api/settings/connectors/stage", { value: "tiny" })).status).toBe(400);
    vi.spyOn(h.connectors, "preview").mockImplementationOnce(() => { throw new Error(`unexpected ${SYN_SECRET}`); });
    expect((await h.call("POST", "/api/settings/connectors/import/preview", { key: srv.key })).status).toBe(500);

    expect(h.warns.length).toBeGreaterThanOrEqual(8);
    expect(h.warns.some(w => w.fields.route === "PUT /api/settings/connectors/servers/:id" && w.fields.code === "import_arg_opaque")).toBe(true);
    expect(h.warns.some(w => w.fields.route === "POST /api/settings/connectors/import/preview" && w.fields.code === "import_not_found")).toBe(true);
    expect(h.warns.some(w => w.fields.code === "connectors_failed" && w.fields.errName === "Error")).toBe(true);
    const allLogs = JSON.stringify(h.warns);
    expect(allLogs).not.toContain(SYN_SECRET);
    expect(allLogs).not.toContain(SYN_OTHER);
    expect(allLogs).not.toContain("tiny");
  });

  it("logs secrets_not_saved warning without leaking secret values when secret persistence fails", () => {
    const warn = vi.fn();
    const srv: ImportedConnector = {
      key: "claude:user:ok", source: "claude", scope: "user", name: "ok", kind: "stdio",
      command: "npx", args: ["-y"], env: { API_TOKEN: SYN_SECRET },
    };
    const { settings, cfg, secrets } = makeRig([srv], warn);
    vi.spyOn(secrets, "save").mockImplementation(() => { throw new Error(`disk ${SYN_SECRET}`); });
    const p = settings.preview("owner", srv.key) as any;
    const plan = settings.plan("PUT", "/api/settings/connectors/servers/ok", { import_id: p.import_id, plain: ["arg:1"] }, "owner");
    const res = settings.apply(plan, cfg, () => {});
    expect(res.warnings).toEqual(["secrets_not_saved"]);
    expect(warn).toHaveBeenCalledWith({ serverId: "ok", warning: "secrets_not_saved" }, "connector settings warning");
    expect(JSON.stringify(warn.mock.calls)).not.toContain(SYN_SECRET);
  });
});

describe("M-4892 PR-A: connector-import structured diagnostics never leak secrets or raw parser snippets", () => {
  it("reports malformed JSON/TOML, oversized files, broken symlinks, unsupported types and dropped non-string values without leaking values", () => {
    const home = tmpDir("m4892-diag-");
    mkdirSync(join(home, ".codex"), { recursive: true });
    mkdirSync(join(home, ".kiro", "settings"), { recursive: true });
    mkdirSync(join(home, ".config", "muse"), { recursive: true });
    // Malformed JSON containing a synthetic secret right next to the syntax error
    writeFileSync(join(home, ".claude.json"), `{ "mcpServers": { "a": { "env": { "K": "${SYN_SECRET}" } },, }`);
    // Malformed TOML containing a synthetic secret
    writeFileSync(join(home, ".codex", "config.toml"), `[mcp_servers.bad\ntoken = "${SYN_OTHER}"\n`);
    // Broken symlink for Kiro
    symlinkSync(join(home, "nonexistent.json"), join(home, ".kiro", "settings", "mcp.json"));
    // Valid Muse JSON with entry-level issues + non-string env values
    writeFileSync(join(home, ".config", "muse", "settings.json"), JSON.stringify({
      mcpServers: {
        ws_bad: { type: "websocket", url: `wss://x.invalid?k=${SYN_SECRET}` },
        no_cmd: { type: "stdio" },
        bad_args: { command: "npx", args: [123, SYN_SECRET] },
        bad_env: { command: "npx", env: ["not-a-map", SYN_SECRET] },
        bad_hdr: { type: "http", url: "https://x.invalid/mcp", headers: "not-a-map" },
        num_env: { command: "npx", args: ["-y"], env: { PORT: 8080, DEBUG: true, SECRET: SYN_SECRET } },
        num_hdr: { type: "http", url: "https://x.invalid/mcp", headers: { "X-Num": 1, Authorization: `Bearer ${SYN_SECRET}` } },
        disabled_ok: { command: "npx", disabled: true },
      },
    }));

    const diags: ConnectorImportDiagnostic[] = [];
    const found = findImportableConnectors({ home, env: {}, onDiagnostic: d => diags.push(d) });
    expect(found.map(s => s.name)).toEqual(["num_env", "num_hdr"]);
    expect(diags).toEqual(expect.arrayContaining([
      expect.objectContaining({ source: "claude", scope: "user", reason: "invalid_json" }),
      expect.objectContaining({ source: "codex", scope: "user", reason: "invalid_toml" }),
      expect.objectContaining({ source: "kiro", scope: "user", reason: "file_unreadable" }),
      expect.objectContaining({ source: "muse", scope: "user", reason: "unsupported_type", server: "ws_bad" }),
      expect.objectContaining({ source: "muse", scope: "user", reason: "missing_command_or_url", server: "no_cmd" }),
      expect.objectContaining({ source: "muse", scope: "user", reason: "invalid_args", server: "bad_args" }),
      expect.objectContaining({ source: "muse", scope: "user", reason: "invalid_env", server: "bad_env" }),
      expect.objectContaining({ source: "muse", scope: "user", reason: "invalid_headers", server: "bad_hdr" }),
      expect.objectContaining({ source: "muse", scope: "user", reason: "non_string_env_values", server: "num_env", count: 2 }),
      expect.objectContaining({ source: "muse", scope: "user", reason: "non_string_header_values", server: "num_hdr", count: 1 }),
    ]));
    // Disabled entries are intentionally skipped, not warned.
    expect(diags.some(d => d.server === "disabled_ok")).toBe(false);
    // Zero secret leakage in diagnostics.
    const serialized = JSON.stringify(diags);
    expect(serialized).not.toContain(SYN_SECRET);
    expect(serialized).not.toContain(SYN_OTHER);
  });

  it("logs file_oversized (>4 MiB) and stays quiet for missing (ENOENT) files; a throwing callback never breaks discovery", () => {
    const home = tmpDir("m4892-big-");
    writeFileSync(join(home, ".claude.json"), JSON.stringify({ pad: "a".repeat(4 * 1024 * 1024 + 128), mcpServers: { s: { command: "npx" } } }));
    const diags: ConnectorImportDiagnostic[] = [];
    const found = findImportableConnectors({ home, env: {}, onDiagnostic: d => diags.push(d) });
    expect(found).toEqual([]);
    expect(diags).toEqual([expect.objectContaining({ source: "claude", scope: "user", reason: "file_oversized" })]);
    // Missing codex/kiro/muse files produce zero diagnostics.
    expect(diags.length).toBe(1);

    // Throwing onDiagnostic never breaks discovery.
    expect(() => findImportableConnectors({ home, env: {}, onDiagnostic: () => { throw new Error("boom"); } })).not.toThrow();
  });
});
