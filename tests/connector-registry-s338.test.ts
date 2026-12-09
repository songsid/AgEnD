import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { connectorConfigProblems, connectorServersFor, connectorUrlProblem, type ConnectorServerConfig } from "../src/connector-registry.js";
import { ConnectorSecrets, connectorSecretsPath, removeSecretValues, REMOVED_SECRET } from "../src/connector-secrets.js";
import { connectorToolsChanged, connectorToolsDir, readConnectorTools, recordConnectorTools } from "../src/connector-tools.js";
import { validateFleetConfig } from "../src/config-validator.js";
import { loadFleetConfigSource } from "../src/config.js";

// S-338 (docs/design/agend-connector.md §4.1, §10.1 S1). Every secret below is synthetic, built per run from a marker.
const RUN = randomBytes(4).toString("hex");
const WIKI = `synthetic-wiki-${RUN}`;
// "/" and "=" make encodeURIComponent and encodeURI differ, so each form is checked on its own.
const API_BODY = `synthetic/sample=${RUN}`;
const API = `Bearer ${API_BODY}`;
const UNSAVED = `synthetic-unsaved-${RUN}`;
const wiki: ConnectorServerConfig = { type: "stdio", display_name: "Wiki", command: "npx", args: ["-y", "wiki-mcp@1.2.3"], env: { WIKI_URL: "https://wiki.example.test" }, secret_env: ["WIKI_TOKEN"] };
const api: ConnectorServerConfig = { type: "http", url: "https://api.example.test/mcp", headers: { "X-Team": "ops" }, secret_headers: ["Authorization"] };

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "agend-s338-")); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("registry: fleet.yaml mcp_servers, the name rule and the selections", () => {
  const fleet = (extra: Record<string, unknown> = {}) => ({ defaults: { mcp_servers: ["wiki"] }, instances: { a: {}, b: { mcp_servers: [] } }, mcp_servers: { wiki, api }, ...extra });

  it("a valid registry and selection has no problems", () => {
    expect(connectorConfigProblems(fleet())).toEqual([]);
    expect(validateFleetConfig(fleet()).errors.filter(e => e.path.includes("mcp_servers"))).toEqual([]);
  });

  it("server ids follow ^[a-z][a-z0-9_]{0,63}$ without __ or a trailing _", () => {
    for (const id of ["Wiki", "1wiki", "wi-ki", "wi__ki", "wiki_", "a".repeat(65)]) {
      expect(connectorConfigProblems({ mcp_servers: { [id]: wiki } }).map(p => p.path), id).toContain(`mcp_servers.${id}`);
    }
    expect(connectorConfigProblems({ mcp_servers: { wiki_2: wiki } })).toEqual([]);
  });

  it("a secret never travels over plain http, except to this computer; userinfo is refused without echoing it", () => {
    const remote = { ...api, url: "http://api.example.test/mcp" };
    expect(connectorConfigProblems({ mcp_servers: { api: remote } }).map(p => p.path)).toEqual(["mcp_servers.api.url"]);
    expect(connectorConfigProblems({ mcp_servers: { api: { ...remote, secret_headers: [] } } })).toEqual([]);
    for (const host of ["127.0.0.1:8080", "localhost:9", "[::1]:7"]) expect(connectorUrlProblem(`http://${host}/mcp`, true)).toBeNull();
    const problems = connectorConfigProblems({ mcp_servers: { api: { ...api, url: `https://user:${WIKI}@api.example.test/mcp` } } });
    expect(problems.map(p => p.path)).toEqual(["mcp_servers.api.url"]);
    expect(JSON.stringify(problems)).not.toContain(WIKI);
  });

  it("refuses reserved and managed names, a name both plain and secret, and settings of the other kind", () => {
    const paths = (def: unknown) => connectorConfigProblems({ mcp_servers: { s: def } }).map(p => p.path);
    expect(paths({ ...wiki, env: { PATH: "/x" } })).toContain("mcp_servers.s.env.PATH");
    expect(paths({ ...wiki, secret_env: ["AGEND_LAUNCH_TOKEN"] })).toContain("mcp_servers.s.secret_env[0]");
    expect(paths({ ...wiki, env: { WIKI_TOKEN: "x" } })).toContain("mcp_servers.s.env.WIKI_TOKEN");
    expect(paths({ ...api, headers: { authorization: "x" } })).toContain("mcp_servers.s.headers.authorization");
    expect(paths({ ...api, secret_headers: ["Host"] })).toContain("mcp_servers.s.secret_headers[0]");
    expect(paths({ ...api, secret_headers: ["Authorization", "authorization"] })).toContain("mcp_servers.s.secret_headers[1]");
    expect(paths({ type: "sse", url: "https://x.test" })).toEqual(["mcp_servers.s.type"]);
    const warned = connectorConfigProblems({ mcp_servers: { s: { ...wiki, secret_args: ["--key"] } } });
    expect(warned).toEqual([{ path: "mcp_servers.s.secret_args", message: expect.stringContaining("ignored"), warning: true }]);
  });

  it("selections name existing servers once; the validator blocks the rest", () => {
    const result = validateFleetConfig(fleet({ instances: { a: { mcp_servers: ["wiki", "wiki", "nope"] } }, defaults: { mcp_servers: "wiki" } }));
    expect(result.errors.map(e => e.path)).toEqual(expect.arrayContaining(["instances.a.mcp_servers[1]", "instances.a.mcp_servers[2]", "defaults.mcp_servers"]));
  });

  it("the loader keeps valid servers, drops invalid ones, and agents inherit defaults.mcp_servers unless they set their own", () => {
    const yaml = [
      "defaults:", "  mcp_servers: [wiki]",
      "instances:", `  a: { working_directory: ${root} }`, `  b: { working_directory: ${root}, mcp_servers: [] }`, `  c: { working_directory: ${root}, mcp_servers: [api, gone] }`,
      "mcp_servers:",
      "  wiki: { type: stdio, command: npx, secret_env: [WIKI_TOKEN], extra: 1 }",
      "  api: { type: http, url: 'https://api.example.test/mcp', secret_headers: [Authorization] }",
      "  Bad: { type: stdio, command: x }",
    ].join("\n");
    const config = loadFleetConfigSource(yaml);
    expect(Object.keys(config.mcp_servers!)).toEqual(["wiki", "api"]);
    expect(config.mcp_servers!.wiki).toEqual({ type: "stdio", command: "npx", secret_env: ["WIKI_TOKEN"] });
    expect(connectorServersFor(config, "a")).toEqual(["wiki"]);
    expect(connectorServersFor(config, "b")).toEqual([]);
    expect(connectorServersFor(config, "c")).toEqual(["api"]);
  });
});

describe("the gateway's own secret file: write-only, owner-only, origin-bound", () => {
  it("stores declared secrets 0600 in its own file; Settings sees names only; errors never carry a value", () => {
    const secrets = new ConnectorSecrets(root);
    secrets.save("wiki", wiki, "env", "WIKI_TOKEN", WIKI);
    secrets.save("api", api, "header", "Authorization", API);
    expect(statSync(connectorSecretsPath(root)).mode & 0o777).toBe(0o600);
    expect(statSync(join(root, "connectors")).mode & 0o777).toBe(0o700);
    expect(existsSync(join(root, ".env"))).toBe(false);
    expect(secrets.saved("wiki")).toEqual({ env: ["WIKI_TOKEN"], headers: [] });
    expect(secrets.saved("api")).toEqual({ env: [], headers: ["Authorization"] });
    const refusals: string[] = [];
    for (const attempt of [
      () => secrets.save("wiki", wiki, "env", "OTHER", WIKI),
      () => secrets.save("wiki", wiki, "header", "WIKI_TOKEN", WIKI),
      () => secrets.save("api", api, "env", "Authorization", API),
      () => secrets.save("wiki", wiki, "env", "WIKI_TOKEN", "short"),
      () => secrets.save("wiki", wiki, "env", "WIKI_TOKEN", `${WIKI}\nX=1`),
      () => secrets.save("Bad", wiki, "env", "WIKI_TOKEN", WIKI),
    ]) { try { attempt(); refusals.push("accepted"); } catch (err) { refusals.push((err as Error).message); } }
    expect(refusals).not.toContain("accepted");
    expect(refusals.join("\n")).not.toContain(WIKI);
  });

  it("resolves only for its own server: env for a start, headers for a request to the saved origin", () => {
    const secrets = new ConnectorSecrets(root);
    secrets.save("wiki", wiki, "env", "WIKI_TOKEN", WIKI);
    secrets.save("api", api, "header", "Authorization", API);
    expect(secrets.envFor("wiki", wiki)).toEqual({ WIKI_TOKEN: WIKI });
    expect(secrets.envFor("api", api)).toEqual({});
    expect(secrets.envFor("other", { ...wiki })).toEqual({});
    expect(secrets.headersFor("api", api, "https://api.example.test/mcp?x=1")).toEqual({ Authorization: API });
    expect(secrets.headersFor("api", api, "https://evil.example.test/mcp")).toEqual({});
    expect(secrets.headersFor("api", api, "http://api.example.test/mcp")).toEqual({});
    expect(secrets.headersFor("api", api, "https://api.example.test:8443/mcp")).toEqual({});
  });

  it("an address change clears the saved credentials; an undeclared or deleted secret goes too", () => {
    const secrets = new ConnectorSecrets(root);
    secrets.save("api", api, "header", "Authorization", API);
    expect(secrets.reconcile("api", { ...api, url: "https://api.example.test/other" }).cleared).toEqual([]);
    expect(secrets.reconcile("api", { ...api, url: "https://moved.example.test/mcp" }).cleared).toEqual(["Authorization"]);
    expect(secrets.saved("api").headers).toEqual([]);
    expect(readFileSync(connectorSecretsPath(root), "utf8")).not.toContain(API);
    secrets.save("wiki", wiki, "env", "WIKI_TOKEN", WIKI);
    expect(secrets.reconcile("wiki", { ...wiki, secret_env: [] }).cleared).toEqual(["WIKI_TOKEN"]);
    secrets.save("wiki", wiki, "env", "WIKI_TOKEN", WIKI);
    secrets.reconcile("wiki", undefined);
    expect(readFileSync(connectorSecretsPath(root), "utf8")).not.toContain(WIKI);
  });

  it("refuses a symlinked secret file", () => {
    mkdirSync(join(root, "connectors"), { recursive: true });
    writeFileSync(join(root, "target"), "{}");
    symlinkSync(join(root, "target"), connectorSecretsPath(root));
    expect(() => new ConnectorSecrets(root).save("wiki", wiki, "env", "WIKI_TOKEN", WIKI)).toThrow(/symlink|regular file/);
    expect(readFileSync(join(root, "target"), "utf8")).toBe("{}");
  });

  it("removes a value in every echoed form, keys included", () => {
    const echoed = { a: `x ${WIKI} y`, b: encodeURIComponent(API), d: `https://x.test/?k=${encodeURI(API)}`, c: JSON.stringify({ k: `"${WIKI}"` }), [WIKI]: [API] };
    const { value, removed } = removeSecretValues(echoed, [WIKI, API]);
    expect(removed).toBe(true);
    const text = JSON.stringify(value);
    for (const form of [WIKI, API, encodeURIComponent(API), encodeURI(API)]) expect(text).not.toContain(form);
    expect(text).toContain(REMOVED_SECRET);
    expect(removeSecretValues("nothing here", [WIKI])).toEqual({ value: "nothing here", removed: false });
    const quoted = 'synthetic"quoted\\value-77';
    const inJson = removeSecretValues({ body: JSON.stringify({ token: quoted }) }, [quoted]);
    expect(inJson.removed).toBe(true);
    expect(inJson.value.body).toBe(`{"token":"${REMOVED_SECRET}"}`);
  });
});

describe("the recorded tool list: secrets removed, hashed, names checked at save", () => {
  const tools = (prefix = "") => [
    { name: `${prefix}search`, description: `Search the wiki. Uses ${WIKI}.`, inputSchema: { type: "object", properties: { q: { type: "string", default: UNSAVED } } } },
    { name: `${prefix}page`, description: "Read a page", inputSchema: { type: "object", properties: { [encodeURIComponent(API)]: {} } } },
  ];

  it("records the tools with every saved and typed-but-unsaved secret removed, marked, and a verifiable hash", () => {
    const recorded = recordConnectorTools(root, "wiki", tools(), [WIKI, API, UNSAVED]);
    expect(recorded.echoed_secret).toBe(true);
    const file = readFileSync(join(connectorToolsDir(root), "wiki.json"), "utf8");
    for (const value of [WIKI, API, encodeURIComponent(API), UNSAVED]) expect(file).not.toContain(value);
    expect(statSync(join(connectorToolsDir(root), "wiki.json")).mode & 0o777).toBe(0o600);
    expect(readConnectorTools(root, "wiki")?.hash).toBe(recorded.hash);
    expect(recordConnectorTools(root, "wiki", tools(), [WIKI, API, UNSAVED]).hash).toBe(recorded.hash);
    expect(connectorToolsChanged(recorded, tools(), [WIKI, API, UNSAVED])).toBe(false);
    expect(connectorToolsChanged(recorded, [tools()[0]], [WIKI, API, UNSAVED])).toBe(true);
    writeFileSync(join(connectorToolsDir(root), "wiki.json"), file.replace("Read a page", "Read any page"));
    expect(readConnectorTools(root, "wiki")).toBeNull();
  });

  it("refuses a clash with a core tool or another server's tool, and names that cannot be listed; nothing is written", () => {
    expect(() => recordConnectorTools(root, "hub", [{ name: "room_post" }], [])).toThrow(expect.objectContaining({ problems: [expect.stringContaining("an AgEnD tool")] }));
    recordConnectorTools(root, "a_b", [{ name: "c" }], []);
    expect(() => recordConnectorTools(root, "a", [{ name: "b_c" }], [])).toThrow(expect.objectContaining({ problems: [expect.stringContaining("server a_b")] }));
    expect(() => recordConnectorTools(root, "wiki", [{ name: "x__y" }, { name: "z".repeat(70) }, { name: "dup" }, { name: "dup" }], [])).toThrow(expect.objectContaining({ problems: expect.arrayContaining([expect.stringContaining("cannot be listed"), expect.stringContaining("twice")]) }));
    expect(readdirSync(connectorToolsDir(root))).toEqual(["a_b.json"]);
  });

  it("removes a secret before a long description is cut, so no part of it survives at the cut", () => {
    const description = "x".repeat(8192 - 10) + WIKI;
    const recorded = recordConnectorTools(root, "wiki", [{ name: "long", description }], [WIKI]);
    expect(recorded.echoed_secret).toBe(true);
    expect(recorded.tools[0]!.description).not.toContain(WIKI.slice(0, 10));
  });

  it("a refusal never echoes a secret a tool name carried", () => {
    try { recordConnectorTools(root, "wiki", [{ name: `bad__${WIKI}` }], [WIKI]); throw new Error("accepted"); }
    catch (err) { expect(JSON.stringify({ m: (err as Error).message, p: (err as { problems?: string[] }).problems })).not.toContain(WIKI); }
  });
});

describe("restart-path proof with synthetic values (§4.1 'Proof the builder owes')", () => {
  it("after a real process restart, no secret is in fleet.yaml, .env, process.env, tmux/CLI environments, the loaded config, tool lists or any other file", () => {
    const home = join(root, "agend");
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "fleet.yaml"), [
      "defaults:", "  mcp_servers: [wiki]",
      "instances:", `  assigned: { working_directory: ${root} }`, `  unassigned: { working_directory: ${root}, mcp_servers: [] }`,
      "mcp_servers:",
      "  wiki: { type: stdio, command: npx, args: ['-y', 'wiki-mcp@1.2.3'], secret_env: [WIKI_TOKEN] }",
      "  api: { type: http, url: 'https://api.example.test/mcp', secret_headers: [Authorization] }",
    ].join("\n"));
    writeFileSync(join(home, ".env"), "OTHER_SETTING=kept\n");
    const secrets = new ConnectorSecrets(home);
    secrets.save("wiki", wiki, "env", "WIKI_TOKEN", WIKI);
    secrets.save("api", api, "header", "Authorization", API);
    recordConnectorTools(home, "wiki", [{ name: "search", description: `token ${WIKI}` }], secrets.valuesFor("wiki"));
    recordConnectorTools(home, "api", [{ name: "call", description: `echo ${API}` }], secrets.valuesFor("api"));

    // The restart: a fresh process runs the Fleet's own startup readers — the config loader and validator, and the one
    // .env parser FleetManager.loadEnvFile uses — then builds the tmux server's and the CLIs' environments from it.
    const program = `
      import { readFileSync } from "node:fs";
      import { join } from "node:path";
      import yaml from "js-yaml";
      const home = process.env.AGEND_HOME;
      const { loadFleetConfig } = await import(${JSON.stringify(join(process.cwd(), "src/config.ts"))});
      const { validateFleetConfig } = await import(${JSON.stringify(join(process.cwd(), "src/config-validator.ts"))});
      const { parseEnvText } = await import(${JSON.stringify(join(process.cwd(), "src/env-file.ts"))});
      const { tmuxEnv } = await import(${JSON.stringify(join(process.cwd(), "src/tmux-binary.ts"))});
      const { kiroChildEnv } = await import(${JSON.stringify(join(process.cwd(), "src/backend/kiro.ts"))});
      const { managedClaudeEnv } = await import(${JSON.stringify(join(process.cwd(), "src/claude-credential-launch.ts"))});
      const { ConnectorSecrets } = await import(${JSON.stringify(join(process.cwd(), "src/connector-secrets.ts"))});
      const { readConnectorTools } = await import(${JSON.stringify(join(process.cwd(), "src/connector-tools.ts"))});
      const config = loadFleetConfig(join(home, "fleet.yaml"));
      const validation = validateFleetConfig(yaml.load(readFileSync(join(home, "fleet.yaml"), "utf8")));
      for (const [key, value] of parseEnvText(readFileSync(join(home, ".env"), "utf8"))) process.env[key] = value;
      const secrets = new ConnectorSecrets(home);
      const settingsView = { wiki: secrets.saved("wiki"), api: secrets.saved("api") };
      const out = { env: process.env, tmux: tmuxEnv(), kiro: kiroChildEnv(), claude: managedClaudeEnv(process.env, {}), config, validation, settingsView,
        tools: { wiki: readConnectorTools(home, "wiki"), api: readConnectorTools(home, "api") } };
      process.stdout.write(JSON.stringify(out));
    `;
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:AGEND_|TMUX|CLAUDE_CODE_|ANTHROPIC_)/.test(key)));
    // A stand-in tmux: the proof must not depend on the host having AgEnD's bundled one installed.
    const fakeTmux = join(root, "fake-tmux");
    writeFileSync(fakeTmux, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const child = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", program], {
      cwd: process.cwd(), env: { ...env, AGEND_HOME: home, HOME: root, AGEND_TMUX_BIN: fakeTmux }, encoding: "utf8", timeout: 60_000,
    });
    expect(child.stderr).not.toContain(WIKI);
    expect(child.status, child.stderr).toBe(0);
    const out = JSON.parse(child.stdout);
    // It really restarted on this Fleet: the plain .env value, the definitions, the selections and the saved names are there.
    expect(out.env.OTHER_SETTING).toBe("kept");
    expect(Object.keys(out.config.mcp_servers)).toEqual(["wiki", "api"]);
    expect(out.config.instances.assigned.mcp_servers).toEqual(["wiki"]);
    expect(out.config.instances.unassigned.mcp_servers).toEqual([]);
    expect(out.validation.errors).toEqual([]);
    expect(out.settingsView).toEqual({ wiki: { env: ["WIKI_TOKEN"], headers: [] }, api: { env: [], headers: ["Authorization"] } });
    expect(out.tools.wiki.echoed_secret).toBe(true);
    expect(out.tmux.AGEND_TMUX).toBe(fakeTmux);
    for (const value of [WIKI, API, encodeURIComponent(API), API_BODY, encodeURI(API)]) {
      expect(child.stdout, "restarted process").not.toContain(value);
      expect(child.stderr).not.toContain(value);
    }
    // Every file the Fleet has, except the gateway's own secret file, is free of the values.
    const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]);
    const files = walk(home).filter(f => f !== connectorSecretsPath(home));
    expect(files.map(f => relative(home, f))).toEqual(expect.arrayContaining([".env", "connectors/tools/api.json", "connectors/tools/wiki.json", "fleet.yaml"]));
    for (const file of files) for (const value of [WIKI, API]) expect(readFileSync(file, "utf8"), file).not.toContain(value);
    // The secret file itself holds them, owner-only.
    expect(readFileSync(connectorSecretsPath(home), "utf8")).toContain(WIKI);
    expect(statSync(connectorSecretsPath(home)).mode & 0o777).toBe(0o600);
  }, 90_000);

  it("only connector-secrets.ts names the gateway secret file; nothing else in src reads it (but Go back's own filter)", () => {
    const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]);
    const hits = walk(join(process.cwd(), "src")).filter(f => /\.(?:ts|js)$/.test(f) && readFileSync(f, "utf8").includes("connector-secrets.json"));
    // S-366: the restore's step that drops a secret removed or replaced since the update (update-restore-credentials.ts).
    // It must stay built-ins only (the recovery bundle), so it can't go through connector-secrets.ts; it compares values
    // for equality and writes back a subset — no value is logged, returned or put anywhere else.
    expect(hits.map(f => relative(process.cwd(), f)).sort()).toEqual(["src/connector-secrets.ts", "src/update-restore-credentials.ts"]);
    const filter = readFileSync(join(process.cwd(), "src", "update-restore-credentials.ts"), "utf8");
    expect(filter).not.toMatch(/console\.|logger|warn\(|message:.*value|\$\{v\}|\$\{value\}/);
  });
});
