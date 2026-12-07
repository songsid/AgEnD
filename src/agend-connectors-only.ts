/**
 * S-341: "Only AgEnD connectors" (docs/design/agend-connector.md §4.1 "Only AgEnD's MCP servers, per CLI", C23, C24).
 *
 * The per-agent switch (`instances.<name>.only_agend_connectors`) asks the agent's CLI to load AgEnD's connector and
 * none of its own MCP servers. It is all or nothing (leader, 2026-12-08): a server the CLI keeps for itself, a
 * working-directory server included (C24), is left out while the switch is on, and the launch check names it.
 *
 * The switch counts as active only when AgEnD has checked, at that launch, the server set the CLI will load. Each
 * backend reports what it found as a status, kept in the agent's own folder for Settings to show:
 * - active: checked, only AgEnD's servers load;
 * - partly: checked, and some other servers still load (named);
 * - not-verified: the CLI's server list could not be read at this launch;
 * - not-applied: the switch cannot apply to this launch (and why);
 * - unsupported: this CLI has no way to do it yet.
 */
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFileSync } from "./atomic-write.js";

export type ConnectorsOnlyState = "active" | "partly" | "not-verified" | "not-applied" | "unsupported";
/** S-341: why a launch was "not applied": Claude under a managed-mcp.json, a Kiro launch on the shared MCP file, or a Kiro resume still on its saved agent. */
export type ConnectorsOnlyCode = "managed_mcp" | "kiro_shared" | "kiro_resume";
export interface ConnectorsOnlyStatus {
  state: ConnectorsOnlyState;
  backend: string;
  /** Other MCP servers this launch still loads. */
  still_loads: string[];
  /** The CLI's own MCP servers the switch kept out of this launch. */
  left_out: string[];
  /** One plain sentence or two, for the Log (English). */
  reason: string;
  /** Which "not applied" case this is, for Settings to say it in the person's language. */
  code?: ConnectorsOnlyCode;
  checked_at: string;
}

export const CONNECTORS_ONLY_STATUS_FILE = "agend-connectors-only.json";
/** How long a launch waits for a CLI to list its servers. A check that cannot finish is "not verified", never a failed launch. */
export const CONNECTORS_ONLY_LIST_TIMEOUT_MS = 15_000;

const names = (list: readonly string[]) => list.join(", ");

export function connectorsOnlyStatus(backend: string, state: ConnectorsOnlyState, opts: { stillLoads?: string[]; leftOut?: string[]; detail?: string; code?: ConnectorsOnlyCode } = {}, now = new Date()): ConnectorsOnlyStatus {
  const stillLoads = [...new Set(opts.stillLoads ?? [])].sort();
  const leftOut = [...new Set(opts.leftOut ?? [])].sort();
  const parts: string[] = [];
  if (state === "active") parts.push("Only AgEnD connectors: checked at this launch.");
  else if (state === "partly") parts.push(`Partly: ${names(stillLoads)} still ${stillLoads.length === 1 ? "loads" : "load"}${opts.detail ? ` (${opts.detail})` : ""}.`);
  else if (state === "not-verified") parts.push(`Not verified: ${opts.detail ?? "AgEnD could not read this AI tool's server list at this launch."}`);
  else if (state === "not-applied") parts.push(`Not applied: ${opts.detail ?? "this launch cannot use it."}`);
  else parts.push("Not applied: this AI tool loads its own MCP servers too.");
  if (leftOut.length && state !== "unsupported" && state !== "not-applied") parts.push(`Left out at this launch: ${names(leftOut)}.`);
  return { state, backend, still_loads: stillLoads, left_out: leftOut, reason: parts.join(" "), ...(opts.code ? { code: opts.code } : {}), checked_at: now.toISOString() };
}

/** Kept in the agent's folder for Settings; removed when the switch is off. Never throws. */
export function writeConnectorsOnlyStatus(instanceDir: string, status: ConnectorsOnlyStatus | null): void {
  const path = join(instanceDir, CONNECTORS_ONLY_STATUS_FILE);
  try {
    if (status) atomicWriteFileSync(path, JSON.stringify(status, null, 2) + "\n");
    else rmSync(path, { force: true });
  } catch { /* Settings shows the switch as not checked */ }
}

export function readConnectorsOnlyStatus(instanceDir: string): ConnectorsOnlyStatus | null {
  try {
    const parsed = JSON.parse(readFileSync(join(instanceDir, CONNECTORS_ONLY_STATUS_FILE), "utf8")) as ConnectorsOnlyStatus;
    return parsed && typeof parsed.state === "string" && Array.isArray(parsed.still_loads) ? parsed : null;
  } catch { return null; }
}

/** S-341: what Settings shows under the switch (/api/fleet): the last launch's state, its reason and when. Null: not checked. */
export function connectorsOnlyLive(instanceDir: string): Pick<ConnectorsOnlyStatus, "state" | "still_loads" | "left_out" | "code" | "checked_at"> | null {
  const status = readConnectorsOnlyStatus(instanceDir);
  if (!status) return null;
  const names = (list: unknown) => (Array.isArray(list) ? list.filter((n): n is string => typeof n === "string").slice(0, 50) : []);
  return { state: status.state, still_loads: names(status.still_loads), left_out: names(status.left_out),
    ...(typeof status.code === "string" ? { code: status.code } : {}), checked_at: String(status.checked_at ?? "") };
}

/** The enabled server names in `codex mcp list --json` (an array of { name, enabled }); null when it is not that. */
export function codexListedServers(stdout: string): { enabled: string[]; disabled: string[] } | null {
  let parsed: unknown;
  try { parsed = JSON.parse(stdout.slice(stdout.indexOf("["))); } catch { return null; }
  if (!Array.isArray(parsed)) return null;
  const enabled: string[] = [], disabled: string[] = [];
  for (const entry of parsed) {
    if (!entry || typeof entry !== "object" || typeof (entry as { name?: unknown }).name !== "string") return null;
    ((entry as { enabled?: unknown }).enabled === false ? disabled : enabled).push((entry as { name: string }).name);
  }
  return { enabled, disabled };
}

/** The enabled server names in `muse mcp list --json` ({ servers: [{ name, enabled, source }] }); null when it is not that. */
export function museListedServers(stdout: string): { enabled: Array<{ name: string; source: string }> } | null {
  let parsed: unknown;
  try { parsed = JSON.parse(stdout.slice(stdout.indexOf("{"))); } catch { return null; }
  const servers = (parsed as { servers?: unknown })?.servers;
  if (!Array.isArray(servers)) return null;
  const enabled: Array<{ name: string; source: string }> = [];
  for (const entry of servers) {
    if (!entry || typeof entry !== "object" || typeof (entry as { name?: unknown }).name !== "string") return null;
    const e = entry as { name: string; enabled?: unknown; source?: unknown };
    if (e.enabled !== false) enabled.push({ name: e.name, source: typeof e.source === "string" ? e.source : "unknown" });
  }
  return { enabled };
}

/** A `-c` override path for one Codex server: a bare TOML key when it can be, else quoted. */
export function codexServerKey(name: string): string {
  return /^[A-Za-z0-9_-]+$/.test(name) ? `mcp_servers.${name}` : `mcp_servers.${JSON.stringify(name)}`;
}
