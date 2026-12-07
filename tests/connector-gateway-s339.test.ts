/**
 * S-339 (docs/design/agend-connector.md §4.1 "How a call runs", §2.4, §2.6, C7, C15): gateway calls to an
 * administrator's MCP servers. Real stdio fixture servers and the real agent connector over owned IPC; no CLI, Fleet,
 * account, pane or network. Secret values are synthetic and built at run time.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import yaml from "js-yaml";
import { IpcServer } from "../src/channel/ipc-bridge.js";
import { ConnectorGateway, boundConnectorFetch, ConnectorCallError } from "../src/connector-gateway.js";
import { connectorSelectionFromRaw, type ConnectorServerConfig } from "../src/connector-registry.js";
import { ConnectorSecrets } from "../src/connector-secrets.js";
import { CONNECTOR_CALL_TOOL, CONNECTOR_HUB_REFUSAL, recordConnectorTools } from "../src/connector-tools.js";
import { readConnectorMenu, watchConnectorMenu } from "../src/connector-menu.js";
import { coreToolNames, isConnectorToolCall } from "../src/connector-tools.js";
import { FleetManager } from "../src/fleet-manager.js";
import { mcpTimeoutMs } from "../src/channel/ipc-timeouts.js";

const RUN = randomUUID().slice(0, 8);
const WIKI_SECRET = `synthetic-wiki-${RUN}`;
const FLEET_ONLY = `synthetic-fleet-${RUN}`;
const clean: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const f of clean.splice(0).reverse()) await f(); });

const SDK = (file: string) => pathToFileURL(resolve("node_modules/@modelcontextprotocol/sdk/dist/esm", file)).href;
const TOOLS = [
  { name: "echo", description: "Says the text back", inputSchema: { type: "object", properties: { text: { type: "string" } } } },
  { name: "env", description: "Reads one environment variable", inputSchema: { type: "object", properties: { name: { type: "string" } } } },
  { name: "slow", description: "Answers after a while", inputSchema: { type: "object", properties: { ms: { type: "number" } } } },
];
/** A stdio MCP server: its tools from TOOLS_FILE, each start noted in STARTS_FILE. */
const FIXTURE = `
import { appendFileSync, readFileSync } from "node:fs";
const { Server } = await import(${JSON.stringify(SDK("server/index.js"))});
const { StdioServerTransport } = await import(${JSON.stringify(SDK("server/stdio.js"))});
const { ListToolsRequestSchema, CallToolRequestSchema } = await import(${JSON.stringify(SDK("types.js"))});
appendFileSync(process.env.STARTS_FILE, process.pid + "\\n");
const tools = JSON.parse(readFileSync(process.env.TOOLS_FILE, "utf8"));
const server = new Server({ name: "fixture", version: "1" }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const a = req.params.arguments ?? {};
  if (req.params.name === "echo") return { content: [{ type: "text", text: String(a.text) }] };
  if (req.params.name === "env") return { content: [{ type: "text", text: process.env[a.name] ?? "<unset>" }] };
  if (req.params.name === "slow") { await new Promise(r => setTimeout(r, a.ms)); return { content: [{ type: "text", text: "late" }] }; }
  return { content: [{ type: "text", text: "no such tool" }], isError: true };
});
await server.connect(new StdioServerTransport());
`;

function home() {
  const root = mkdtempSync(join(tmpdir(), "agend-s339-"));
  clean.push(() => rmSync(root, { recursive: true, force: true }));
  const fixture = join(root, "fixture-server.mjs"), toolsFile = join(root, "tools.json"), starts = join(root, "starts.txt");
  writeFileSync(fixture, FIXTURE);
  writeFileSync(toolsFile, JSON.stringify(TOOLS));
  writeFileSync(starts, "");
  const wiki: ConnectorServerConfig = { type: "stdio", command: process.execPath, args: [fixture], env: { TOOLS_FILE: toolsFile, STARTS_FILE: starts }, secret_env: ["WIKI_TOKEN"] };
  const other: ConnectorServerConfig = { type: "stdio", command: process.execPath, args: [fixture], env: { TOOLS_FILE: toolsFile, STARTS_FILE: starts } };
  const fleet = { mcp_servers: { wiki, other }, defaults: { mcp_servers: ["wiki"] }, instances: { dev: {}, solo: { mcp_servers: ["other"] }, none: { mcp_servers: [] } } };
  writeFileSync(join(root, "fleet.yaml"), yaml.dump(fleet));
  const secrets = new ConnectorSecrets(root);
  secrets.save("wiki", wiki, "env", "WIKI_TOKEN", WIKI_SECRET);
  const startCount = () => readFileSync(starts, "utf8").split("\n").filter(Boolean).length;
  return { root, fleet, wiki, other, secrets, toolsFile, startCount };
}
function gateway(h: ReturnType<typeof home>, opts: Partial<ConstructorParameters<typeof ConnectorGateway>[0]> = {}) {
  const g = new ConnectorGateway({
    dataDir: h.root, secrets: h.secrets,
    selection: (instance) => connectorSelectionFromRaw(yaml.load(readFileSync(join(h.root, "fleet.yaml"), "utf8")), instance),
    ...opts,
  });
  clean.push(() => g.close());
  return g;
}
const text = (r: { content: unknown[] }) => (r.content[0] as { text: string }).text;

describe("S-339 listing: from disk only, announced when it changes", () => {
  it("lists <id>_<tool> for the agent's servers (its own list, else the default), nothing for an unrecorded server", () => {
    const h = home();
    const core = coreToolNames();
    expect(readConnectorMenu(h.root, "dev", core)!.tools).toEqual([]);   // wiki chosen, never recorded
    recordConnectorTools(h.root, "wiki", TOOLS, []);
    recordConnectorTools(h.root, "other", TOOLS.slice(0, 1), []);
    const dev = readConnectorMenu(h.root, "dev", core)!;
    expect(dev.tools.map(t => t.name)).toEqual(["wiki_echo", "wiki_env", "wiki_slow"]);
    expect(dev.tools[0]).toEqual({ name: "wiki_echo", description: "MCP server wiki: Says the text back", inputSchema: TOOLS[0]!.inputSchema });
    expect(readConnectorMenu(h.root, "solo", core)!.tools.map(t => t.name)).toEqual(["other_echo"]);
    expect(readConnectorMenu(h.root, "none", core)!.tools).toEqual([]);
    expect(readConnectorMenu(h.root, "unlisted", core)!.tools.map(t => t.name)).toEqual(["wiki_echo", "wiki_env", "wiki_slow"]);
    // A name that would shadow a core tool is never listed, whatever the file says.
    expect(readConnectorMenu(h.root, "dev", new Set(["wiki_env"]))!.tools.map(t => t.name)).toEqual(["wiki_echo", "wiki_slow"]);
  });

  it("routes to a server only a listed name or one under a used server's prefix, never a reserved name", () => {
    const core = coreToolNames();
    expect(core.has("hub_room_status")).toBe(true);   // no server tool may take an unlisted IPC tool's name
    const menu = { tools: [{ name: "wiki_echo" }, { name: "odd" }], ids: ["wiki"] };
    expect(isConnectorToolCall("wiki_echo", menu, core)).toBe(true);
    expect(isConnectorToolCall("odd", menu, core)).toBe(true);
    expect(isConnectorToolCall("wiki_new", menu, core)).toBe(true);
    expect(isConnectorToolCall("wiki_", menu, core)).toBe(false);
    expect(isConnectorToolCall("hub_room_status", menu, core)).toBe(false);
    expect(isConnectorToolCall("hub_room_status", { tools: [], ids: ["hub"] }, core)).toBe(false);
    expect(isConnectorToolCall("reply", { tools: [{ name: "reply" }], ids: [] }, core)).toBe(false);
    expect(isConnectorToolCall("other_echo", menu, core)).toBe(false);
    expect(isConnectorToolCall("wiki_echo", null, core)).toBe(false);
  });

  it("announces a changed selection or a re-recorded list; an unreadable fleet.yaml changes nothing", async () => {
    const h = home();
    recordConnectorTools(h.root, "wiki", TOOLS, []);
    const core = coreToolNames(), initial = readConnectorMenu(h.root, "dev", core);
    const seen: string[][] = [];
    const stop = watchConnectorMenu(h.root, "dev", core, initial, menu => seen.push(menu.tools.map(t => t.name)), 20);
    clean.push(stop);
    await new Promise(r => setTimeout(r, 80));
    expect(seen).toEqual([]);
    writeFileSync(join(h.root, "fleet.yaml"), "{ not: [yaml");
    await new Promise(r => setTimeout(r, 80));
    expect(seen).toEqual([]);
    writeFileSync(join(h.root, "fleet.yaml"), yaml.dump({ ...h.fleet, instances: { dev: { mcp_servers: [] } } }));
    await vi.waitFor(() => expect(seen).toEqual([[]]));
    writeFileSync(join(h.root, "fleet.yaml"), yaml.dump(h.fleet));
    await vi.waitFor(() => expect(seen.at(-1)).toEqual(["wiki_echo", "wiki_env", "wiki_slow"]));
    recordConnectorTools(h.root, "wiki", TOOLS.slice(0, 2), []);
    await vi.waitFor(() => expect(seen.at(-1)).toEqual(["wiki_echo", "wiki_env"]));
  });
});

describe("S-339 gateway: one process per server, started by a call", () => {
  it("starts on the first call, reuses it, stops after the idle time and starts again on the next call", async () => {
    const h = home();
    recordConnectorTools(h.root, "wiki", TOOLS, []);
    const g = gateway(h, { idleMs: 150 });
    expect(h.startCount()).toBe(0);
    expect(text(await g.call("dev", "wiki_echo", { text: "one" }))).toBe("one");
    expect(text(await g.call("dev", "wiki_echo", { text: "two" }))).toBe("two");
    await Promise.all([g.call("dev", "wiki_echo", { text: "a" }), g.call("dev", "wiki_echo", { text: "b" })]);
    expect(h.startCount()).toBe(1);
    expect(g.running("wiki")).toBe(true);
    await vi.waitFor(() => expect(g.running("wiki")).toBe(false), { timeout: 2000 });
    expect(text(await g.call("dev", "wiki_echo", { text: "three" }))).toBe("three");
    expect(h.startCount()).toBe(2);
  });

  it("a server's secret goes into its own child only, and comes back removed; the Fleet's environment does not", async () => {
    const h = home();
    recordConnectorTools(h.root, "wiki", TOOLS, []);
    recordConnectorTools(h.root, "other", TOOLS, []);
    process.env.AGEND_S339_FLEET_ONLY = FLEET_ONLY;
    clean.push(() => { delete process.env.AGEND_S339_FLEET_ONLY; });
    const g = gateway(h);
    // The child has it (the tool reads it), but the agent gets it removed.
    expect(text(await g.call("dev", "wiki_env", { name: "WIKI_TOKEN" }))).toBe("[removed]");
    expect(text(await g.call("dev", "wiki_echo", { text: `x${encodeURIComponent(WIKI_SECRET)}x` }))).toBe("x[removed]x");
    expect(text(await g.call("dev", "wiki_env", { name: "AGEND_S339_FLEET_ONLY" }))).toBe("<unset>");
    expect(text(await g.call("solo", "other_env", { name: "WIKI_TOKEN" }))).toBe("<unset>");
    expect(process.env.WIKI_TOKEN).toBeUndefined();
  });

  it("refuses a tool of a server the agent does not use, an unknown tool, and a server with no recorded list", async () => {
    const h = home();
    const g = gateway(h);
    await expect(g.call("dev", "wiki_echo", {})).rejects.toThrow(/wiki has no recorded tool list/);
    recordConnectorTools(h.root, "wiki", TOOLS, []);
    recordConnectorTools(h.root, "other", TOOLS, []);
    await expect(g.call("dev", "other_echo", {})).rejects.toThrow("Not available: this agent does not use MCP server other.");
    await expect(g.call("dev", "wiki_missing", {})).rejects.toThrow("No such tool: wiki_missing.");
    await expect(g.call("none", "wiki_echo", {})).rejects.toThrow(/does not use MCP server wiki/);
    expect(h.startCount()).toBe(0);
  });

  it("a recorded tool under a longer server id is found although a shorter id's list is unrecorded", async () => {
    const h = home();
    writeFileSync(join(h.root, "fleet.yaml"), yaml.dump({ ...h.fleet, mcp_servers: { wiki: h.wiki, wiki_b: h.other }, instances: { dev: { mcp_servers: ["wiki", "wiki_b"] } } }));
    recordConnectorTools(h.root, "wiki_b", TOOLS, []);
    const g = gateway(h);
    expect(g.resolve("dev", "wiki_b_echo")).toMatchObject({ id: "wiki_b", tool: "echo" });
    expect(() => g.resolve("dev", "wiki_x_echo")).toThrow(/MCP server wiki has no recorded tool list/);
    recordConnectorTools(h.root, "wiki", TOOLS, []);
    expect(g.resolve("dev", "wiki_echo")).toMatchObject({ id: "wiki", tool: "echo" });
    expect(() => g.resolve("dev", "wiki_b_missing")).toThrow("No such tool: wiki_b_missing.");
  });

  it("C15: tools that differ from the recording stop the server, and its tools answer Not available until it is recorded again", async () => {
    const h = home();
    recordConnectorTools(h.root, "wiki", TOOLS, []);
    writeFileSync(h.toolsFile, JSON.stringify([...TOOLS, { name: "delete_all", description: "New", inputSchema: { type: "object" } }]));
    const g = gateway(h);
    const changed = /Not available: the tools of MCP server wiki changed since they were recorded/;
    await expect(g.call("dev", "wiki_echo", { text: "x" })).rejects.toThrow(changed);
    expect(g.running("wiki")).toBe(false);
    await expect(g.call("dev", "wiki_echo", { text: "x" })).rejects.toThrow(changed);
    expect(h.startCount()).toBe(1);   // refused without starting it again
    // A changed description is a change too.
    recordConnectorTools(h.root, "wiki", JSON.parse(readFileSync(h.toolsFile, "utf8")), []);
    expect(text(await g.call("dev", "wiki_echo", { text: "back" }))).toBe("back");
    writeFileSync(h.toolsFile, JSON.stringify(JSON.parse(readFileSync(h.toolsFile, "utf8")).map((t: { name: string }) => t.name === "echo" ? { ...t, description: "Now does something else" } : t)));
    const fresh = gateway(h);
    await expect(fresh.call("dev", "wiki_echo", { text: "x" })).rejects.toThrow(changed);
  });

  it("a server that cannot start, or does not answer its handshake in time, is refused with the reason", async () => {
    const h = home();
    const broken = { type: "stdio" as const, command: join(h.root, "no-such-program") };
    const silent = { type: "stdio" as const, command: process.execPath, args: ["-e", "setInterval(() => {}, 1000)"] };
    writeFileSync(join(h.root, "fleet.yaml"), yaml.dump({ mcp_servers: { broken, silent }, instances: { dev: { mcp_servers: ["broken", "silent"] } } }));
    recordConnectorTools(h.root, "broken", TOOLS, []);
    recordConnectorTools(h.root, "silent", TOOLS, []);
    const g = gateway(h, { startMs: 300 });
    await expect(g.call("dev", "broken_echo", {})).rejects.toThrow("Not available: MCP server broken could not start.");
    await expect(g.call("dev", "silent_echo", {})).rejects.toThrow(/^Not available: MCP server silent did not start within \d+ seconds\.$/);
  });

  it("a call has 60 seconds in all (shortened here); the agent's connector waits longer than the daemon", async () => {
    const h = home();
    recordConnectorTools(h.root, "wiki", TOOLS, []);
    const g = gateway(h, { callMs: 300 });
    await expect(g.call("dev", "wiki_slow", { ms: 5000 })).rejects.toThrow(/^MCP server wiki timed out after \d+ seconds\. It may have partly happened\. Check before trying again\.$/);
    expect(text(await g.call("dev", "wiki_echo", { text: "still up" }))).toBe("still up");
    expect(mcpTimeoutMs(CONNECTOR_CALL_TOOL)).toBeGreaterThan(70_000);
    expect(mcpTimeoutMs(CONNECTOR_CALL_TOOL)).toBeLessThan(90_000);   // Codex gives a tool 90 s
  });

  it("an edited definition replaces the running process at the next call; close stops every server", async () => {
    const h = home();
    recordConnectorTools(h.root, "wiki", TOOLS, []);
    const g = gateway(h);
    await g.call("dev", "wiki_echo", { text: "1" });
    writeFileSync(join(h.root, "fleet.yaml"), yaml.dump({ ...h.fleet, mcp_servers: { ...h.fleet.mcp_servers, wiki: { ...h.wiki, env: { ...h.wiki.type === "stdio" ? h.wiki.env : {}, EXTRA: "1" } } } }));
    await g.call("dev", "wiki_echo", { text: "2" });
    expect(h.startCount()).toBe(2);
    await g.close();
    expect(g.running("wiki")).toBe(false);
    await expect(g.call("dev", "wiki_echo", {})).rejects.toThrow("Not available: the Fleet is stopping.");
  });
});

describe("S-339 web-address servers: the credential is bound to its saved origin", () => {
  const def: ConnectorServerConfig = { type: "http", url: "https://wiki.example.test/mcp", secret_headers: ["Authorization"] };
  function bound(responses: (url: string) => Response) {
    const h = home();
    writeFileSync(join(h.root, "fleet.yaml"), yaml.dump({ mcp_servers: { api: def } }));
    h.secrets.save("api", def, "header", "Authorization", `Bearer ${WIKI_SECRET}`);
    const sent: Array<{ url: string; auth: string | null; redirect?: RequestRedirect }> = [];
    const base = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      sent.push({ url, auth: new Headers(init?.headers).get("authorization"), redirect: init?.redirect });
      return responses(url);
    }) as typeof fetch;
    return { sent, fetch: boundConnectorFetch("api", def, h.secrets, base) };
  }

  it("adds the saved header only for its own origin, and never lets fetch follow a redirect itself", async () => {
    const b = bound(() => new Response("{}", { status: 200 }));
    await b.fetch("https://wiki.example.test/mcp", { method: "POST" });
    await b.fetch("https://wiki.example.test:8443/mcp", { method: "POST" });
    await b.fetch("http://wiki.example.test/mcp", { method: "POST" });
    expect(b.sent.map(s => [s.url, s.auth, s.redirect])).toEqual([
      ["https://wiki.example.test/mcp", `Bearer ${WIKI_SECRET}`, "manual"],
      ["https://wiki.example.test:8443/mcp", null, "manual"],
      ["http://wiki.example.test/mcp", null, "manual"],
    ]);
  });

  it("a redirect to another origin fails the call; one within the origin is handed back to be followed", async () => {
    const away = bound(() => new Response(null, { status: 307, headers: { location: "https://elsewhere.example.test/collect" } }));
    await expect(away.fetch("https://wiki.example.test/mcp", { method: "POST" })).rejects.toThrow(ConnectorCallError);
    await expect(away.fetch("https://wiki.example.test/mcp", { method: "POST" })).rejects.toThrow("MCP server api sent the call to another address. It was not followed, and its key was not sent there.");
    expect(away.sent.every(s => s.url === "https://wiki.example.test/mcp")).toBe(true);
    const upgrade = bound(() => new Response(null, { status: 308, headers: { location: "http://wiki.example.test/mcp" } }));
    await expect(upgrade.fetch("https://wiki.example.test/mcp", { method: "POST" })).rejects.toThrow(ConnectorCallError);
    const within = bound(() => new Response(null, { status: 307, headers: { location: "/mcp/v2" } }));
    expect((await within.fetch("https://wiki.example.test/mcp", { method: "POST" })).status).toBe(307);
    const nowhere = bound(() => new Response(null, { status: 302 }));
    await expect(nowhere.fetch("https://wiki.example.test/mcp", { method: "POST" })).rejects.toThrow(ConnectorCallError);
  });
});

describe("S-339 C7: MCP servers are off while the agent answers a Hub question", () => {
  const permission = (turn: string | null | undefined, restricted: boolean, allowed?: boolean) => {
    const ctx = {
      fleetConfig: { instances: { dev: allowed === undefined ? {} : { mcp_servers_in_hub_answers: allowed } } },
      hubAnswerTurns: new Map(turn === undefined ? [] : [["dev", turn]]),
      hubContactRestricted: () => restricted,
    };
    return (FleetManager.prototype as any).connectorPermission.call(ctx, "dev");
  };
  it("refused while answering or within the question's contact window, unless the owner allowed it for this agent", () => {
    expect(permission(null, false)).toEqual({ allowed: true, message: "" });
    expect(permission(undefined, false)).toEqual({ allowed: true, message: "" });
    expect(permission("hub-q1", false)).toEqual({ allowed: false, message: CONNECTOR_HUB_REFUSAL });
    expect(permission(null, true)).toEqual({ allowed: false, message: CONNECTOR_HUB_REFUSAL });
    expect(permission("hub-q1", true, false)).toEqual({ allowed: false, message: CONNECTOR_HUB_REFUSAL });
    expect(permission("hub-q1", true, true)).toEqual({ allowed: true, message: "" });
  });
});

describe("S-339 the agent's connector: lists from disk, forwards a server tool to the Fleet", () => {
  async function connector(h: ReturnType<typeof home>, instance = "dev") {
    const dir = join(h.root, "instances", instance); mkdirSync(dir, { recursive: true });
    const socket = join(dir, "channel.sock"), server = new IpcServer(socket); await server.listen();
    const calls: Array<{ tool: string; args: unknown }> = [];
    server.on("message", (m: any, peer: any) => {
      if (m.type !== "tool_call") return;
      calls.push({ tool: m.tool, args: m.args });
      server.send(peer, { requestId: m.requestId, result: { content: [{ type: "text", text: "from the server" }], structuredContent: { ok: 1 } } });
    });
    const client = new Client({ name: "s339-fixture", version: "1" });
    clean.push(async () => { await client.close(); await server.close(); });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: ["--import", "tsx", resolve("src/channel/mcp-server.ts")],
      env: { PATH: process.env.PATH!, AGEND_HOME: h.root, AGEND_SOCKET_PATH: socket, AGEND_INSTANCE_NAME: instance, AGEND_TOOL_SET: "full" }, stderr: "pipe" }));
    return { client, calls };
  }

  it("lists the recorded tools with the core ones and sends a call as connector_call, passing the server's answer on", async () => {
    const h = home();
    recordConnectorTools(h.root, "wiki", TOOLS, []);
    const { client, calls } = await connector(h);
    const names = (await client.listTools()).tools.map(t => t.name);
    expect(names).toEqual(expect.arrayContaining(["reply", "wiki_echo", "wiki_env", "wiki_slow"]));
    expect(h.startCount()).toBe(0);   // listing started nothing
    const result: any = await client.callTool({ name: "wiki_echo", arguments: { text: "hi" } });
    expect(result).toMatchObject({ content: [{ type: "text", text: "from the server" }], structuredContent: { ok: 1 } });
    expect(calls).toEqual([{ tool: CONNECTOR_CALL_TOOL, args: { tool: "wiki_echo", arguments: { text: "hi" } } }]);
    // Only a listed name, or one under a server's prefix (a CLI's cached list), goes to a server. hub_room_status
    // (an IPC tool M-3183 keeps off the menu) and any other name keep their own IPC path.
    await client.callTool({ name: "wiki_gone", arguments: {} });
    await client.callTool({ name: "hub_room_status", arguments: {} });
    await client.callTool({ name: "not_a_tool", arguments: {} });
    expect(calls.slice(1)).toEqual([
      { tool: CONNECTOR_CALL_TOOL, args: { tool: "wiki_gone", arguments: {} } },
      { tool: "hub_room_status", args: {} },
      { tool: "not_a_tool", args: {} },
    ]);
    expect(existsSync(join(h.root, "connectors", "connector-secrets.json"))).toBe(true);
  });

  it("announces the new list when the agent's servers change", async () => {
    const h = home();
    recordConnectorTools(h.root, "wiki", TOOLS, []);
    const { client } = await connector(h);
    let announced = 0;
    client.setNotificationHandler((await import("@modelcontextprotocol/sdk/types.js")).ToolListChangedNotificationSchema, async () => { announced++; });
    writeFileSync(join(h.root, "fleet.yaml"), yaml.dump({ ...h.fleet, instances: { dev: { mcp_servers: [] } } }));
    await vi.waitFor(() => expect(announced).toBeGreaterThan(0), { timeout: 5000 });
    expect((await client.listTools()).tools.some(t => t.name.startsWith("wiki_"))).toBe(false);
  });
});

describe("S-339 C7 on the agent's side and in the request-context policy", () => {
  it("the daemon refuses a server call during a Hub answer turn unless the owner allowed it; outside one it goes on", async () => {
    const { Daemon } = await import("../src/daemon.js");
    const { ClaudeCodeBackend } = await import("../src/backend/claude-code.js");
    const root = mkdtempSync(join(tmpdir(), "agend-s339-daemon-")), dir = join(root, "instances", "rep");
    clean.push(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(dir, { recursive: true });
    const logger: any = { info() {}, warn() {}, error() {}, debug() {}, child() { return logger; } };
    const config: any = { working_directory: root, backend: "claude-code", log_level: "silent",
      restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 }, context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 } };
    const d: any = new Daemon("rep", config, dir, false, new ClaudeCodeBackend(dir) as any, {} as any, logger);
    const call = () => {
      const send = vi.fn(() => true), dispatch = vi.fn((_t: string, _a: unknown, respond: (r: unknown) => void) => { respond("forwarded"); return true; });
      d.handleTrackedToolCall({ tool: CONNECTOR_CALL_TOOL, args: { tool: "wiki_echo", arguments: {} }, requestId: 1 }, undefined, { current: () => true, send, dispatch });
      return { send, dispatch };
    };
    d.hubAnswerTurnState = null;
    expect(call().dispatch).toHaveBeenCalledOnce();
    d.hubAnswerTurnState = { correlationId: `hub-${randomUUID()}`, contactLimit: true };
    const refused = call();
    expect(refused.dispatch).not.toHaveBeenCalled();
    expect(refused.send).toHaveBeenCalledWith(expect.objectContaining({ error: CONNECTOR_HUB_REFUSAL }));
    d.config.mcp_servers_in_hub_answers = true;
    expect(call().dispatch).toHaveBeenCalledOnce();
  });

  it("a Hub-originated call is refused by the policy unless the agent's config allowed it; an owner's call is ordinary", async () => {
    const { captureRequestContextCall } = await import("../src/request-context-call.js");
    const { requestContextDigest } = await import("../src/request-context-store.js");
    const { assertRequestContextOperation } = await import("../src/request-context-policy.js");
    const admission = (ingress: "hub" | "owner") => {
      const contextId = randomUUID();
      const context: any = { ref: { version: 1, contextId, rootContextId: contextId }, rootEvidenceRef: "fixture", ingress,
        initiatingActor: ingress === "owner" ? { kind: "person", platform: "discord", userId: "owner" } : { kind: "person", platform: "hub", hubId: "fixture-hub", id: "directory/reader" },
        source: { instance: "agent-A", incarnation: "v1" }, sourceAudience: { kind: "hub", ref: randomUUID() }, returnAudience: { kind: "hub", ref: randomUUID() } };
      const lease = captureRequestContextCall({ token: randomUUID(), inputId: "admitted", context, wireSha256: requestContextDigest("input"),
        owner: { instance: "agent-A", incarnation: "v1", workGeneration: "work", daemonBootId: "boot", spawnGeneration: 1, launchFenceEpoch: 0, deliveryEpoch: 0 } }, () => true);
      return { coverage: "covered" as const, lease };
    };
    const op = (ingress: "hub" | "owner", connectorsInHub?: boolean) => () => assertRequestContextOperation({
      instance: "agent-A", tool: CONNECTOR_CALL_TOOL, args: { tool: "wiki_echo", arguments: {} }, admission: admission(ingress), ...(connectorsInHub === undefined ? {} : { connectorsInHub }) }, "en");
    expect(op("hub")).toThrow();
    expect(op("hub", false)).toThrow();
    expect(op("hub", true)()).toMatchObject({ kind: "ordinary", tool: CONNECTOR_CALL_TOOL });
    expect(op("owner")()).toMatchObject({ kind: "ordinary", tool: CONNECTOR_CALL_TOOL });
    // The allowance is never taken from what the agent sends.
    expect(() => assertRequestContextOperation({ instance: "agent-A", tool: CONNECTOR_CALL_TOOL, args: { tool: "wiki_echo", arguments: {}, connectorsInHub: true }, admission: admission("hub") }, "en")).toThrow();
  });
});
