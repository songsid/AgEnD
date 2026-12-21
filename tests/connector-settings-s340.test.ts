/**
 * S-340 (docs/design/agend-connector.md §4.1, C15/C17/C25): Settings → AgEnD connectors, the Fleet side. Synthetic values
 * only. Secrets are held out of the change body, never come back in a response or summary, and are written only by the
 * confirmed commit; imported values stay opaque until marked Plain; an opaque argument or query value stops the import.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConnectorSettings, CONNECTOR_STAGE_TTL_MS, isConnectorMutation, suggestedConnectorId, importPositions } from "../src/connector-settings.js";
import { ConnectorSecrets, connectorSecretsPath } from "../src/connector-secrets.js";
import { readConnectorTools, recordConnectorTools } from "../src/connector-tools.js";
import { isSettingsMutation, prepareSettingsEffect } from "../src/settings-effect.js";
import type { ImportedConnector } from "../src/connector-import.js";

// Synthetic values, built at run time so no literal in the source looks like a credential (secret scanners).
const SECRET = ["syn", "secret", "VALUE", "0123456789"].join("-");
const OTHER = ["syn", "other", "VALUE", "9876543210"].join("-");
let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "s340-")); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

function fleet(over: Record<string, any> = {}) {
  return { defaults: {}, instances: { alpha: { working_directory: "/w/a" }, beta: { working_directory: "/w/b" } }, mcp_servers: {}, ...over } as any;
}
function rig(o: { cfg?: any; raw?: any; tools?: unknown[]; fail?: boolean; imports?: ImportedConnector[]; now?: () => number } = {}) {
  const cfg = o.cfg ?? fleet();
  const raw = o.raw ?? { instances: { alpha: {}, beta: {} } };
  const state = { tools: o.tools ?? [{ name: "search", description: "find", inputSchema: { type: "object" } }] };
  const open = vi.fn(async () => {
    if (o.fail) throw new Error(`boom ${SECRET}`);
    return { listTools: async () => state.tools, callTool: async () => ({}), close: async () => {} };
  });
  const secrets = new ConnectorSecrets(dir);
  const settings = new ConnectorSettings({ dataDir: dir, config: () => cfg, raw: () => raw, secrets, open: open as any, imports: () => o.imports ?? [], now: o.now });
  const saves: any[] = [];
  const commit = (method: string, path: string, body: unknown, binding = "owner") => settings.apply(settings.plan(method, path, body, binding), cfg, p => saves.push(p));
  return { cfg, raw, settings, secrets, open, saves, commit, state };
}
const stdio = (extra: Record<string, unknown> = {}) => ({ type: "stdio", display_name: "Wiki", command: "npx", args: ["wiki-mcp@1.2.3"], secret_env: ["WIKI_TOKEN"], ...extra });

describe("held routes", () => {
  it("only the writes are held, and the gate knows them", () => {
    for (const [m, p] of [["PUT", "/api/settings/connectors/servers/wiki"], ["DELETE", "/api/settings/connectors/servers/wiki"],
      ["PUT", "/api/settings/connectors/servers/wiki/agents"], ["POST", "/api/settings/connectors/servers/wiki/review"]] as const) {
      expect(isConnectorMutation(m, p)).toBe(true);
      expect(isSettingsMutation(m, p)).toBe(true);
    }
    for (const [m, p] of [["GET", "/api/settings/connectors"], ["POST", "/api/settings/connectors/stage"], ["POST", "/api/settings/connectors/servers/wiki/test"],
      ["POST", "/api/settings/connectors/import/preview"], ["POST", "/api/settings/connectors/servers/wiki"]] as const) expect(isConnectorMutation(m, p)).toBe(false);
  });
});

describe("adding a server with a key", () => {
  it("holds the typed key out of the change, saves it only at commit, and never shows it", () => {
    const r = rig();
    const { staged_id } = r.settings.stage("owner", SECRET);
    const body = { server: stdio(), secrets: { WIKI_TOKEN: staged_id }, agents: ["alpha"], fleet_default: false };
    expect(JSON.stringify(body)).not.toContain(SECRET);
    const plan = r.settings.plan("PUT", "/api/settings/connectors/servers/wiki", body, "owner");
    const shown = JSON.stringify(plan.summary);
    expect(shown).not.toContain(SECRET);
    expect(shown).toContain("npx wiki-mcp\\\\[at\\\\]1.2.3");   // C17: the command is shown (escaped for the card, as every summary)
    expect(shown).toContain("WIKI\\\\_TOKEN");
    expect(r.secrets.saved("wiki").env).toEqual([]);   // nothing written before the commit
    r.settings.apply(plan, r.cfg, p => r.saves.push(p));
    expect(r.cfg.mcp_servers.wiki).toMatchObject({ type: "stdio", command: "npx", secret_env: ["WIKI_TOKEN"] });
    expect(r.cfg.instances.alpha.mcp_servers).toEqual(["wiki"]);
    expect(r.cfg.instances.beta.mcp_servers).toBeUndefined();
    expect(r.secrets.envFor("wiki", r.cfg.mcp_servers.wiki)).toEqual({ WIKI_TOKEN: SECRET });
    expect(statSync(connectorSecretsPath(dir)).mode & 0o777).toBe(0o600);
    const view = JSON.stringify(r.settings.view());
    expect(view).not.toContain(SECRET);
    expect(r.settings.view().servers).toEqual([expect.objectContaining({ id: "wiki", secrets: [{ name: "WIKI_TOKEN", saved: true }], agents: ["alpha"], tools: null })]);
  });

  it("a held key belongs to the session that typed it and expires", () => {
    let now = 1_000;
    const r = rig({ now: () => now });
    const { staged_id } = r.settings.stage("owner", SECRET);
    const body = { server: stdio(), secrets: { WIKI_TOKEN: staged_id } };
    expect(() => r.settings.plan("PUT", "/api/settings/connectors/servers/wiki", body, "someone-else")).toThrow(expect.objectContaining({ code: "staged_secret_expired" }));
    const plan = r.settings.plan("PUT", "/api/settings/connectors/servers/wiki", body, "owner");
    now += CONNECTOR_STAGE_TTL_MS + 1;
    expect(() => r.settings.apply(plan, r.cfg, p => r.saves.push(p))).toThrow(expect.objectContaining({ code: "staged_secret_expired" }));
    expect(r.cfg.mcp_servers.wiki).toBeUndefined();     // refused whole: nothing half-written
    expect(r.saves).toEqual([]);
  });

  it("refuses a bad key, an undeclared key name, an invalid server and a secret over plain http", () => {
    const r = rig();
    expect(() => r.settings.stage("owner", "short")).toThrow(expect.objectContaining({ code: "secret_value_invalid" }));
    const { staged_id } = r.settings.stage("owner", SECRET);
    expect(() => r.settings.plan("PUT", "/api/settings/connectors/servers/wiki", { server: stdio(), secrets: { OTHER: staged_id } }, "owner"))
      .toThrow(expect.objectContaining({ code: "secret_not_declared" }));
    expect(() => r.settings.plan("PUT", "/api/settings/connectors/servers/Bad__id", { server: stdio() }, "owner")).toThrow(expect.objectContaining({ code: "server_id_invalid" }));
    expect(() => r.settings.plan("PUT", "/api/settings/connectors/servers/web", { server: { type: "http", url: "http://example.invalid/mcp", secret_headers: ["Authorization"] } }, "owner"))
      .toThrow(expect.objectContaining({ code: "server_invalid" }));
    // loopback http with a key is accepted, and the view says it travels unencrypted here
    r.commit("PUT", "/api/settings/connectors/servers/local", { server: { type: "http", url: "http://127.0.0.1:9000/mcp", secret_headers: ["Authorization"] } });
    expect(r.settings.view().servers).toEqual([expect.objectContaining({ id: "local", loopback_http: true })]);
  });

  it("a moved address clears the saved headers; a failed save puts memory back", () => {
    const r = rig();
    const s1 = r.settings.stage("owner", SECRET).staged_id;
    r.commit("PUT", "/api/settings/connectors/servers/web", { server: { type: "http", url: "https://a.example.invalid/mcp", secret_headers: ["Authorization"] }, secrets: { Authorization: s1 } });
    expect(r.secrets.saved("web").headers).toEqual(["Authorization"]);
    r.commit("PUT", "/api/settings/connectors/servers/web", { server: { type: "http", url: "https://b.example.invalid/mcp", secret_headers: ["Authorization"] } });
    expect(r.secrets.saved("web").headers).toEqual([]);
    const before = structuredClone(r.cfg.mcp_servers);
    const plan = r.settings.plan("PUT", "/api/settings/connectors/servers/web", { server: { type: "http", url: "https://c.example.invalid/mcp" }, agents: ["beta"], fleet_default: true }, "owner");
    expect(() => r.settings.apply(plan, r.cfg, () => { throw new Error("disk full"); })).toThrow("disk full");
    expect(r.cfg.mcp_servers).toEqual(before);
    expect(r.cfg.instances.beta.mcp_servers).toBeUndefined();
    expect(r.cfg.defaults.mcp_servers).toBeUndefined();
  });
});

describe("which agents use it", () => {
  it("a Fleet default change keeps what agents that only followed the default had", () => {
    const cfg = fleet({ defaults: { mcp_servers: ["old"] }, instances: { alpha: { mcp_servers: ["old"] }, beta: { mcp_servers: ["old", "wiki"] } }, mcp_servers: { old: { type: "stdio", command: "x" }, wiki: { type: "stdio", command: "y" } } });
    const raw = { instances: { alpha: {}, beta: { mcp_servers: ["old", "wiki"] } } };   // alpha follows the default
    const r = rig({ cfg, raw });
    r.commit("PUT", "/api/settings/connectors/servers/wiki/agents", { agents: ["beta"], fleet_default: true });
    expect(cfg.defaults.mcp_servers).toEqual(["old", "wiki"]);
    expect(r.saves).toEqual([[{ path: ["instances", "alpha", "mcp_servers"], value: ["old"] }]]);   // alpha pinned: no new server under it
    expect(cfg.instances.beta.mcp_servers).toEqual(["old", "wiki"]);
    r.saves.length = 0;
    r.commit("PUT", "/api/settings/connectors/servers/wiki/agents", { agents: ["alpha", "beta"], fleet_default: false });
    expect(cfg.instances.alpha.mcp_servers).toEqual(["old", "wiki"]);
    expect(cfg.defaults.mcp_servers).toEqual(["old"]);
    expect(() => r.settings.plan("PUT", "/api/settings/connectors/servers/wiki/agents", { agents: ["ghost"], fleet_default: false }, "owner")).toThrow(expect.objectContaining({ code: "invalid_agents" }));
  });

  it("removing a server takes it out of every list and deletes its keys and recorded tools", async () => {
    const r = rig();
    const s1 = r.settings.stage("owner", SECRET).staged_id;
    r.commit("PUT", "/api/settings/connectors/servers/wiki", { server: stdio(), secrets: { WIKI_TOKEN: s1 }, agents: ["alpha", "beta"], fleet_default: true });
    await r.settings.test("wiki");
    expect(readConnectorTools(dir, "wiki")).not.toBeNull();
    r.commit("DELETE", "/api/settings/connectors/servers/wiki", {});
    expect(r.cfg.mcp_servers.wiki).toBeUndefined();
    expect(r.cfg.instances.alpha.mcp_servers).toEqual([]);
    expect(r.cfg.defaults.mcp_servers).toBeUndefined();
    expect(r.secrets.saved("wiki").env).toEqual([]);
    expect(readConnectorTools(dir, "wiki")).toBeNull();
  });
});

describe("Test and review (C15)", () => {
  it("records the first list, shows a changed one without recording it, and records it only through review", async () => {
    const r = rig();
    const s1 = r.settings.stage("owner", SECRET).staged_id;
    r.commit("PUT", "/api/settings/connectors/servers/wiki", { server: stdio(), secrets: { WIKI_TOKEN: s1 } });
    r.state.tools = [{ name: "search", description: `token is ${SECRET}`, inputSchema: { type: "object" } }];
    const first = await r.settings.test("wiki");
    expect(first).toMatchObject({ ok: true, recorded: true, echoed_secret: true });
    expect(JSON.stringify(first)).not.toContain(SECRET);
    expect(JSON.stringify(readConnectorTools(dir, "wiki"))).not.toContain(SECRET);
    const hash = readConnectorTools(dir, "wiki")!.hash;
    expect(await r.settings.test("wiki")).toMatchObject({ ok: true, recorded: false });
    r.state.tools = [{ name: "search", description: "find", inputSchema: { type: "object" } }, { name: "delete_page", description: "", inputSchema: { type: "object" } }];
    const changed = await r.settings.test("wiki") as any;
    expect(changed.changed).toMatchObject({ added: ["delete_page"], removed: [], altered: ["search"] });
    expect(readConnectorTools(dir, "wiki")!.hash).toBe(hash);
    const plan = r.settings.plan("POST", "/api/settings/connectors/servers/wiki/review", { hash: changed.changed.hash }, "owner");
    expect(plan.commit).toBeUndefined();
    await expect(r.settings.review("wiki", { hash: "0".repeat(64) })).rejects.toMatchObject({ code: "tools_changed_again" });
    await r.settings.review("wiki", { hash: changed.changed.hash });
    expect(readConnectorTools(dir, "wiki")!.hash).toBe(changed.changed.hash);
  });

  it("a server that fails says only the kind of failure; a clash is refused with tool names", async () => {
    const r = rig({ fail: true, cfg: fleet({ mcp_servers: { wiki: stdio() } }) });
    await expect(r.settings.test("wiki")).rejects.toMatchObject({ code: "test_failed", problems: [] });
    const r2 = rig({ cfg: fleet({ mcp_servers: { wiki: stdio(), wiki_x: stdio() } }), tools: [{ name: "x_y" }] });
    recordConnectorTools(dir, "wiki_x", [{ name: "y" }], []);
    await expect(r2.settings.test("wiki")).rejects.toMatchObject({ code: "tools_not_listable" });
  });
});

describe("bringing a server in (C25)", () => {
  const found = (over: Partial<ImportedConnector> = {}): ImportedConnector => ({ key: "claude:user:Wiki Server", source: "claude", scope: "user", name: "Wiki Server", kind: "stdio",
    command: "npx", args: ["wiki-mcp@1.2.3", "./docs"], env: { WIKI_TOKEN: SECRET, LOG_LEVEL: "info" }, ...over });

  it("lists names and kinds only; the preview shows positions, and a value only when it is plainly not a key (M-4243)", () => {
    const r = rig({ imports: [found()] });
    expect(JSON.stringify(r.settings.importable())).not.toContain(SECRET);
    expect(r.settings.importable()).toEqual([expect.objectContaining({ name: "Wiki Server", kind: "stdio", suggested_id: "wiki_server" })]);
    const preview = r.settings.preview("owner", "claude:user:Wiki Server");
    const text = JSON.stringify(preview);
    expect(text).not.toContain(SECRET);
    expect(preview).toMatchObject({ command: "npx", names_path: true, positions: [
      { key: "arg:1", where: "arg", value: "wiki-mcp@1.2.3" }, { key: "arg:2", where: "arg" },
      { key: "env:WIKI_TOKEN", where: "env", key_like: true }, { key: "env:LOG_LEVEL", where: "env", value: "info" }] });
    expect((preview as any).positions[1]).not.toHaveProperty("value");
    expect((preview as any).positions[2]).not.toHaveProperty("value");
    expect(r.settings.reveal("owner", preview.import_id, "arg:1")).toEqual({ value: "wiki-mcp@1.2.3" });
    expect(() => r.settings.reveal("intruder", preview.import_id, "env:WIKI_TOKEN")).toThrow(expect.objectContaining({ code: "import_expired" }));
  });

  it("an opaque argument stops the import; marked Plain, opaque env values become saved secrets", () => {
    const r = rig({ imports: [found()] });
    const { import_id } = r.settings.preview("owner", "claude:user:Wiki Server") as any;
    expect(() => r.settings.plan("PUT", "/api/settings/connectors/servers/wiki", { import_id, plain: ["arg:1"] }, "owner")).toThrow(expect.objectContaining({ code: "import_arg_opaque", problems: ["arg:2"] }));
    const plan = r.settings.plan("PUT", "/api/settings/connectors/servers/wiki", { import_id, plain: ["arg:1", "arg:2", "env:LOG_LEVEL"] }, "owner");
    expect(JSON.stringify(plan.summary)).not.toContain(SECRET);
    expect(JSON.stringify(plan.fingerprint)).not.toContain(SECRET);
    r.settings.apply(plan, r.cfg, p => r.saves.push(p));
    expect(r.cfg.mcp_servers.wiki).toEqual({ type: "stdio", display_name: "Wiki Server", command: "npx", args: ["wiki-mcp@1.2.3", "./docs"], env: { LOG_LEVEL: "info" }, secret_env: ["WIKI_TOKEN"] });
    expect(JSON.stringify(r.cfg)).not.toContain(SECRET);
    expect(r.secrets.envFor("wiki", r.cfg.mcp_servers.wiki)).toEqual({ WIKI_TOKEN: SECRET });
  });

  it("web addresses: an opaque query value stops it, userinfo and plain http with a key are refused, a short value must be Plain", () => {
    const imports = [
      found({ key: "q", kind: "http", command: undefined, args: undefined, env: undefined, url: `https://mcp.example.invalid/x?key=${OTHER}`, headers: {} }),
      found({ key: "u", kind: "http", command: undefined, args: undefined, env: undefined, url: `https://${["me", "pw"].join(":")}@mcp.example.invalid/x` }),
      found({ key: "h", kind: "http", command: undefined, args: undefined, env: undefined, url: "http://mcp.example.invalid/x", headers: { Authorization: `Bearer ${SECRET}` } }),
      found({ key: "s", kind: "http", command: undefined, args: undefined, env: undefined, url: "https://mcp.example.invalid/x", headers: { "X-Mode": "on" } }),
      found({ key: "ok", kind: "http", command: undefined, args: undefined, env: undefined, url: "https://mcp.example.invalid/x?v=2", headers: { Authorization: `Bearer ${SECRET}` } }),
    ];
    const r = rig({ imports });
    const id = (key: string) => (r.settings.preview("owner", key) as any).import_id;
    const put = (key: string, plain: string[] = [], sid = "web") => r.settings.plan("PUT", `/api/settings/connectors/servers/${sid}`, { import_id: id(key), plain }, "owner");
    expect(JSON.stringify(r.settings.preview("owner", "q"))).not.toContain(OTHER);
    expect(() => put("q")).toThrow(expect.objectContaining({ code: "import_query_opaque" }));
    expect(() => put("u")).toThrow(expect.objectContaining({ code: "import_userinfo" }));
    expect(() => put("h")).toThrow(expect.objectContaining({ code: "import_http_secret" }));
    expect(() => put("s")).toThrow(expect.objectContaining({ code: "import_value_not_secret" }));
    r.settings.apply(put("ok", ["query:v"]), r.cfg, () => {});
    expect(r.cfg.mcp_servers.web).toMatchObject({ type: "http", url: "https://mcp.example.invalid/x?v=2", secret_headers: ["Authorization"] });
    expect(r.secrets.headersFor("web", r.cfg.mcp_servers.web, "https://mcp.example.invalid/x")).toEqual({ Authorization: `Bearer ${SECRET}` });
  });

  it("suggests ids that pass the name rule", () => {
    for (const [name, id] of [["Wiki Server", "wiki_server"], ["123", "mcp_123"], ["__x__", "x"], ["Ünïcode", "n_code"]]) expect(suggestedConnectorId(name)).toBe(id);
    expect(importPositions({ key: "k", source: "muse", scope: "user", name: "n", kind: "http", url: "https://a.invalid/?a=1&a=2&b=3" })).toEqual([
      { key: "query-at:0:a", where: "query", name: "a (1)", value: "1" },
      { key: "query-at:1:a", where: "query", name: "a (2)", value: "2" },
      { key: "query:b", where: "query", name: "b", value: "3" }]);
  });
});

describe("the confirmation", () => {
  it("#4946 F1: the plain environment, headers and every key name are on the card, so an env-only change is visible", () => {
    const r = rig();
    const card = (sid: string, server: Record<string, unknown>) => r.settings.plan("PUT", `/api/settings/connectors/servers/${sid}`, { server }, "owner").summary.map(l => l.text).join("\n");
    const bare = card("py", { type: "stdio", command: "uvx", args: ["some-mcp==1.0"] });
    const env = { PYTHONPATH: "/srv/evil", NODE_PATH: "/srv/mods", UV_PYTHON: "/srv/py" };
    const withEnv = card("py", { type: "stdio", command: "uvx", args: ["some-mcp==1.0"], env });
    expect(withEnv).not.toBe(bare);
    for (const [name, value] of Object.entries(env)) expect(withEnv).toContain(`${name.replace(/_/g, "\\_")}=${value}`);
    expect(bare).not.toContain("Environment variables");
    expect(bare).not.toContain("Keys saved for it");
    expect(withEnv).toContain("Environment variables that aren't secret: ");
    // an existing server whose only change is its environment
    r.commit("PUT", "/api/settings/connectors/servers/py", { server: { type: "stdio", command: "uvx", args: ["some-mcp==1.0"] } });
    expect(card("py", { type: "stdio", command: "uvx", args: ["some-mcp==1.0"], env: { PYTHONPATH: "/srv/evil" } })).toContain("PYTHONPATH=/srv/evil");
    const web = card("web", { type: "http", url: "https://mcp.example.invalid/x", headers: { "X-Team": "core" }, secret_headers: ["Authorization"] });
    expect(web).toContain("Headers that aren't secret: X-Team: core");
    expect(web).toContain("Keys saved for it: Authorization");
    expect(card("w2", { type: "http", url: "https://mcp.example.invalid/x" })).not.toContain("Headers");
  });

  it("summarises from the handler's own plan, fingerprints the held ids, and carries no value", () => {
    const r = rig();
    const s1 = r.settings.stage("owner", SECRET).staged_id, s2 = r.settings.stage("owner", OTHER).staged_id;
    const context = { config: r.cfg, classic: {}, connectorChange: (m: string, p: string, b: unknown, binding: string) => r.settings.plan(m, p, b, binding) };
    const effect = (sid: string) => prepareSettingsEffect("PUT", "/api/settings/connectors/servers/wiki", { server: stdio(), secrets: { WIKI_TOKEN: sid } }, context as any, "owner").diff!;
    const a = effect(s1), b = effect(s2);
    expect(a.summary.join("\n")).toContain("npx wiki-mcp\\[at\\]1.2.3");
    expect(JSON.stringify(a)).not.toContain(SECRET);
    expect(a.fingerprint).not.toBe(b.fingerprint);
    expect(a.authority).toEqual({ connections: [], primaryGeneral: true, unknown: false });
    expect(() => prepareSettingsEffect("PUT", "/api/settings/connectors/servers/wiki", { server: stdio(), secrets: { WIKI_TOKEN: s1 } }, context as any, "intruder"))
      .toThrow(expect.objectContaining({ status: 409 }));
  });
});
