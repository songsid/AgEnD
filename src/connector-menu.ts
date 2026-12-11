/**
 * AgEnD connectors, S-339 (docs/design/agend-connector.md §3, §4.1 "How a call runs" 1–2): the tools an agent's
 * connector lists for its MCP servers, read from fleet.yaml and the recorded tool files only. Listing never asks the
 * Fleet process or a server and never starts one. Its own module so the connector's module tree stays small.
 */
import { readFileSync } from "node:fs";
import { fleetConfigPath } from "./web-experimental.js";
import { connectorSelectionFromRaw } from "./connector-registry.js";
import { connectorToolName, readConnectorTools } from "./connector-tools.js";
import { loadYamlKeepingIds } from "./yaml-id-safe.js";

export interface ConnectorMenuTool { name: string; description: string; inputSchema: Record<string, unknown> }
export interface ConnectorMenu {
  tools: ConnectorMenuTool[];
  /** The ids of the servers the agent uses (a call under one of their prefixes goes to the Fleet). */
  ids: string[];
  /** What the list is made of (servers and recorded hashes): a different key is a changed list. */
  key: string;
}

/**
 * The connector tools `instance` lists now, or null when fleet.yaml cannot be read (the caller keeps what it had).
 * A server with no recorded list (never tested) lists nothing; a name that would shadow `reserved` is left out.
 */
export function readConnectorMenu(dataDir: string, instance: string, reserved: ReadonlySet<string>): ConnectorMenu | null {
  let raw: unknown;
  try { raw = loadYamlKeepingIds(readFileSync(fleetConfigPath(dataDir), "utf8")); } catch { return null; }
  const { ids } = connectorSelectionFromRaw(raw, instance);
  const tools: ConnectorMenuTool[] = [], parts: string[] = [], seen = new Set<string>();
  for (const id of ids) {
    const recorded = readConnectorTools(dataDir, id);
    parts.push(`${id}:${recorded?.hash ?? "-"}`);
    if (!recorded) continue;
    for (const tool of recorded.tools) {
      const name = connectorToolName(id, tool.name);
      if (reserved.has(name) || seen.has(name)) continue;
      seen.add(name);
      tools.push({
        name,
        description: tool.description ? `MCP server ${id}: ${tool.description}` : `MCP server ${id}.`,
        inputSchema: { ...tool.inputSchema, type: "object" },
      });
    }
  }
  return { tools, ids: [...ids], key: parts.join(",") };
}

/** Polls the menu; `changed` runs when its servers or recorded lists change (the connector announces the new list). */
export function watchConnectorMenu(dataDir: string, instance: string, reserved: ReadonlySet<string>, initial: ConnectorMenu | null, changed: (menu: ConnectorMenu) => void, interval = 1000): () => void {
  let previous = initial?.key ?? null;
  const timer = setInterval(() => {
    const menu = readConnectorMenu(dataDir, instance, reserved);
    if (!menu || menu.key === previous) return;
    previous = menu.key;
    changed(menu);
  }, interval);
  timer.unref();
  return () => clearInterval(timer);
}
