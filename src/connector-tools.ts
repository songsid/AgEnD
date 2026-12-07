/**
 * AgEnD connectors, S-338 (docs/design/agend-connector.md §3, §4.1 "How a call runs"): the tool list recorded once per
 * server, with its hash, listed from disk so listing never starts a server.
 *
 * - Every secret value of the server, and any typed or imported but not yet saved, is removed before anything is
 *   written or returned; a list that held one is recorded with the value removed and marked (`echoed_secret`).
 * - Tools are listed to agents as `<id>_<tool>`. A name that breaks the listing rule, or clashes with a core tool or
 *   another server's tool, is refused when the server is recorded (saved), not at listing.
 * - Errors carry no value the server sent: they could hold an echoed secret.
 */
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFileSync } from "./atomic-write.js";
import { connectorIdProblem } from "./connector-registry.js";
import { removeSecretValues } from "./connector-secrets.js";
import { COMPOSITE_TOOLS, TOOLS } from "./channel/mcp-tools.js";

export interface RecordedConnectorTool { name: string; description: string; inputSchema: Record<string, unknown> }
export interface RecordedConnectorTools {
  version: 1;
  server: string;
  tools: RecordedConnectorTool[];
  /** sha256 of the canonical JSON of `tools` (after removal): a change since recording stops the server (§2.6, C15). */
  hash: string;
  /** The server sent one of its secret values back; it was removed. Settings says so. */
  echoed_secret: boolean;
  recorded_at: string;
}

export class ConnectorToolsError extends Error {
  constructor(message: string, readonly problems: string[] = []) { super(message); this.name = "ConnectorToolsError"; }
}

const MAX_TOOLS = 256;
const MAX_DESCRIPTION = 8192;
const MAX_SCHEMA = 64 * 1024;
const MAX_FILE = 4 * 1024 * 1024;
/** Every backend's tool-name limit (Claude, Codex, Kiro): letters, digits, _ and -; at most 64. No `__` (Grok). */
const LISTED_NAME = /^[A-Za-z0-9_-]{1,64}$/;

export function connectorToolsDir(dataDir: string): string { return join(dataDir, "connectors", "tools"); }
function toolsPath(dataDir: string, id: string): string {
  if (connectorIdProblem(id)) throw new ConnectorToolsError("server id is not valid");
  return join(connectorToolsDir(dataDir), `${id}.json`);
}

/** S-339: the connector's IPC tool for a call to a server's tool (never listed; the Fleet checks it). */
export const CONNECTOR_CALL_TOOL = "connector_call";
/** C7: what a call is told while its agent answers a Hub question and its owner has not allowed the servers there. */
export const CONNECTOR_HUB_REFUSAL = "Not available: MCP servers are off while this agent answers a Hub question. Its owner can allow them for this agent.";

/** How a server's tool is listed to an agent. */
export function connectorToolName(id: string, tool: string): string { return `${id}_${tool}`; }

/**
 * The connector's own IPC tools that it never lists (M-3183 keeps hub_room_status off the menu, and agents and tests
 * still call it). They keep their IPC path, and no server tool may take their names.
 */
export const UNLISTED_CONNECTOR_IPC_TOOLS: readonly string[] = Object.freeze(["hub_room_status"]);

/** The names no server tool may take: core tools, composites and the unlisted IPC tools. */
export function coreToolNames(): Set<string> {
  return new Set([...TOOLS.map(t => t.name), ...COMPOSITE_TOOLS.map(t => t.name), ...UNLISTED_CONNECTOR_IPC_TOOLS]);
}

/**
 * S-339: whether a called name goes to a server (connector_call). Only a name the agent's menu lists, or one under the
 * `<id>_` prefix of a server the agent uses (a CLI's cached list after a change: the Fleet refuses it), and never a
 * reserved name. Every other name keeps the connector's IPC path.
 */
export function isConnectorToolCall(name: string, menu: { tools: ReadonlyArray<{ name: string }>; ids: readonly string[] } | null, reserved: ReadonlySet<string>): boolean {
  if (!menu || reserved.has(name)) return false;
  return menu.tools.some(t => t.name === name) || menu.ids.some(id => name.startsWith(`${id}_`) && name.length > id.length + 1);
}

/**
 * The listing rule and the clash check for one server's tools against core tools and the other servers' recorded
 * tools. Problems name tools (never descriptions or schemas).
 */
export function connectorToolProblems(id: string, toolNames: readonly string[], others: Readonly<Record<string, readonly string[]>>, core: ReadonlySet<string> = coreToolNames()): string[] {
  const problems: string[] = [], listed = new Map<string, string>();
  for (const [other, names] of Object.entries(others)) {
    if (other === id) continue;
    for (const name of names) listed.set(connectorToolName(other, name), `server ${other}`);
  }
  const mine = new Set<string>();
  for (const tool of toolNames) {
    const name = connectorToolName(id, tool);
    if (!LISTED_NAME.test(name) || name.includes("__")) { problems.push(`tool ${JSON.stringify(tool.slice(0, 64))} cannot be listed as ${id}_…: names use letters, digits, _ and - (at most 64 in all, no __)`); continue; }
    if (mine.has(name)) problems.push(`tool ${tool} is listed twice`);
    else if (core.has(name)) problems.push(`tool ${tool} would be listed as ${name}, an AgEnD tool`);
    else if (listed.has(name)) problems.push(`tool ${tool} would be listed as ${name}, also a tool of ${listed.get(name)}`);
    mine.add(name);
  }
  return problems;
}

const canonical = (value: unknown): string => JSON.stringify(value, (_key, item) => item && typeof item === "object" && !Array.isArray(item)
  ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : item);
export function connectorToolsHash(tools: readonly RecordedConnectorTool[]): string {
  return createHash("sha256").update(canonical(tools)).digest("hex");
}

/** The tools as a server's tools/list gave them, checked and reduced to what is recorded. Throws without values. */
function normalizeTools(raw: unknown): RecordedConnectorTool[] {
  if (!Array.isArray(raw)) throw new ConnectorToolsError("the server's tool list is not a list");
  if (raw.length > MAX_TOOLS) throw new ConnectorToolsError(`the server lists more than ${MAX_TOOLS} tools`);
  return raw.map((tool, i) => {
    if (!tool || typeof tool !== "object" || Array.isArray(tool)) throw new ConnectorToolsError(`tool ${i + 1} is not a tool`);
    const t = tool as Record<string, unknown>;
    if (typeof t.name !== "string" || !t.name) throw new ConnectorToolsError(`tool ${i + 1} has no name`);
    const description = typeof t.description === "string" ? t.description.slice(0, MAX_DESCRIPTION) : "";
    const schema = t.inputSchema && typeof t.inputSchema === "object" && !Array.isArray(t.inputSchema) ? t.inputSchema as Record<string, unknown> : { type: "object" };
    if (JSON.stringify(schema).length > MAX_SCHEMA) throw new ConnectorToolsError(`tool ${i + 1}'s input schema is too large`);
    return { name: t.name, description, inputSchema: schema };
  });
}

/** Every recorded server's tool names, read from disk. */
export function recordedConnectorToolNames(dataDir: string): Record<string, string[]> {
  const out: Record<string, string[]> = Object.create(null);
  let files: string[] = [];
  try { files = readdirSync(connectorToolsDir(dataDir)); } catch { return out; }
  for (const file of files) {
    const id = file.endsWith(".json") ? file.slice(0, -5) : "";
    if (!id || connectorIdProblem(id)) continue;
    const recorded = readConnectorTools(dataDir, id);
    if (recorded) out[id] = recorded.tools.map(t => t.name);
  }
  return out;
}

/**
 * Record server `id`'s tool list. `secrets`: the server's saved values plus any typed or imported and not yet saved.
 * Refuses (writes nothing) when a tool cannot be listed or clashes; the problems name tools only.
 */
export function recordConnectorTools(dataDir: string, id: string, rawTools: unknown, secrets: readonly string[], now = new Date()): RecordedConnectorTools {
  const path = toolsPath(dataDir, id);
  // Remove first, then cut: a value straddling the description limit would otherwise leave its first part behind.
  const { value: cleaned, removed } = removeSecretValues(rawTools, secrets);
  const tools = normalizeTools(cleaned);
  const problems = connectorToolProblems(id, tools.map(t => t.name), recordedConnectorToolNames(dataDir));
  if (problems.length) throw new ConnectorToolsError("some of this server's tools cannot be listed", problems);
  const recorded: RecordedConnectorTools = { version: 1, server: id, tools, hash: connectorToolsHash(tools), echoed_secret: removed, recorded_at: now.toISOString() };
  mkdirSync(connectorToolsDir(dataDir), { recursive: true, mode: 0o700 });
  atomicWriteFileSync(path, JSON.stringify(recorded, null, 2) + "\n", { mode: 0o600 });
  return recorded;
}

/** The recorded list, or null when none (or it is unreadable or does not match its own hash). */
export function readConnectorTools(dataDir: string, id: string): RecordedConnectorTools | null {
  const path = toolsPath(dataDir, id);
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > MAX_FILE) return null;
    const parsed = JSON.parse(readFileSync(path, "utf8")) as RecordedConnectorTools;
    if (parsed?.version !== 1 || parsed.server !== id || !Array.isArray(parsed.tools) || parsed.hash !== connectorToolsHash(parsed.tools)) return null;
    return parsed;
  } catch { return null; }
}

/** S-340: a live tool list as it would be recorded (removal applied the same way), for Test and review. Throws without values. */
export function liveConnectorTools(rawTools: unknown, secrets: readonly string[]): { tools: RecordedConnectorTool[]; hash: string; echoed_secret: boolean } {
  const { value, removed } = removeSecretValues(rawTools, secrets);
  const tools = normalizeTools(value);
  return { tools, hash: connectorToolsHash(tools), echoed_secret: removed };
}

/** Card S2: whether a server's live tool list still matches what was recorded (removal applied the same way). */
export function connectorToolsChanged(recorded: RecordedConnectorTools, rawTools: unknown, secrets: readonly string[]): boolean {
  try { return connectorToolsHash(normalizeTools(removeSecretValues(rawTools, secrets).value)) !== recorded.hash; }
  catch { return true; }
}

export function removeConnectorTools(dataDir: string, id: string): void { rmSync(toolsPath(dataDir, id), { force: true }); }
