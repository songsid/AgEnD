#!/usr/bin/env node
import "../node-warnings.js";
/**
 * MCP Tool Server for agend.
 *
 * Runs as a SEPARATE process (CLI's child via --mcp-config).
 * Communicates with the daemon through a Unix socket IPC connection.
 * Provides standard MCP tools (reply, send_to_instance, etc.) — no
 * CLI-specific channel protocol. Works with any MCP-compatible CLI.
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { basename, dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { agendVersion } from "../agent-whats-new.js";
import { CLASSIC_RESTRICTED_TOOLS } from "../contact-auth-types.js";
import { writeFileSync, readFileSync, unlinkSync } from "node:fs";
import { IpcClient } from "./ipc-bridge.js";
import { TOOLS, withComposites, expandCompositeCall, unknownToolArgument } from "./mcp-tools.js";
import { CANVAS_WORKER_EXPERIMENTAL_MESSAGE, isCanvasWorkerTool } from "../web-experimental.js";
import { readDashboardOff, watchDashboardOff } from "../dashboard-live.js";
import { readConnectorMenu, watchConnectorMenu, type ConnectorMenu } from "../connector-menu.js";
import { CONNECTOR_CALL_TOOL, coreToolNames, isConnectorToolCall } from "../connector-tools.js";
import { encodeOperationError, encodeOperationSuccess } from "./mcp-operation-response.js";
import { buildMcpCoreInstructions } from "../instructions.js";
import { reconnectDelayMs } from "./reconnect-backoff.js";
import { mcpTimeoutMs } from "./ipc-timeouts.js";
import { takeLaunchToken } from "./launch-token.js";
import { loadRawFleetConfig } from "../config.js";
import { getAgendHome } from "../paths.js";
import { detectLocale, setLocale } from "../locale.js";

// This CLI child has its own locale module; use the same selection as the fleet.
setLocale(detectLocale());
try {
  setLocale(detectLocale(loadRawFleetConfig(join(getAgendHome(), "fleet.yaml"))));
} catch { /* missing or malformed config: keep timezone-based selection */ }

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

// Captured once: a reconnect must never adopt a later launch. M-4232: also read from the 0600 file a backend names
// instead (Antigravity), and dropped from this process's environment so nothing the connector starts inherits it.
const LAUNCH_TOKEN=takeLaunchToken();
const SOCKET_PATH = process.env.AGEND_SOCKET_PATH ?? "";
/** The session name announced in mcp_ready; echoed in pong so the daemon can attribute the answer. */
let announcedSessionName: string | undefined;

// Per-tool ceilings come from the shared table so they stay strictly above the
// daemon's own budget for the same tool — otherwise this timer pre-empts the
// daemon's specific error message with a generic one. See ipc-timeouts.ts.

// ---------------------------------------------------------------------------
// Safety nets
// ---------------------------------------------------------------------------

// Parent death detection: primary mechanism is process.ppid polling (see main).
// On macOS, libuv/kqueue does not reliably emit stdin 'end' when the parent
// dies — the broken pipe causes a CPU spin instead. ppid polling is the only
// cross-platform reliable method. stdin listeners are kept as a fast path
// for Linux (where epoll may correctly emit EOF).

const PARENT_PID = process.ppid;

function isOrphaned(): boolean {
  return process.ppid === 1 || process.ppid !== PARENT_PID;
}

process.on("unhandledRejection", (err) => {
  process.stderr.write(`agend: unhandled rejection: ${err}\n`);
});
process.on("uncaughtException", (err) => {
  process.stderr.write(`agend: uncaught exception: ${err}\n`);
});

// ---------------------------------------------------------------------------
// IPC client with request-response
// ---------------------------------------------------------------------------

let ipc: IpcClient | null = null;
let ipcConnected = false;
let requestCounter = 0;
let reconnecting = false;
let reconnectAttempts = 0;
// Reconnect forever with exponential backoff instead of giving up. There used to
// be a 20 × 3s = 60s budget, but a fleet restart routinely takes longer (measured
// 142s on a fleet with ~2k tasks), and an MCP server that exits cannot be
// respawned mid-session by its client — the agent silently loses every agend tool
// until the user restarts the CLI. Idle retries cost ~nothing (one unix-socket
// connect attempt), and isOrphaned() still terminates us when our CLI goes away,
// so there is no process leak.
const pendingRequests = new Map<
  number,
  { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
>();

const DURABLE_OPERATION_TOOLS = new Set([
  "hub_room_post", "hub_set_intro",
  "send_to_assistant", "send_to_instance",
  "broadcast",
  "report_result",
  "delegate_task",
  "request_information",
]);

function setupIpcListeners(client: IpcClient): void {
  client.on("message", (msg: Record<string, unknown>) => {
    // The daemon broadcasts this on ANY stop — including the stop half of a
    // restart. Exiting here was the main way a long-lived client lost its tools
    // permanently: the daemon returned a minute later, but this process was gone
    // and the MCP client cannot respawn a server mid-session. Stay alive and let
    // the ensuing disconnect drive the backoff loop; if the fleet is stopped for
    // good, our own CLI exiting makes isOrphaned() end us.
    if (msg.type === "hub_room_tools_changed") return; // Hub availability never changes the connector catalog.
    if (msg.type === "shutdown") {
      process.stderr.write("agend: daemon shutting down — will reconnect when it returns\n");
      ipcConnected = false;
      return;
    }
    // Liveness probe from the daemon: answered at the socket layer, never via
    // the LLM. The daemon uses it to tell "this instance's tools are served"
    // from "the pid in channel.mcp.pid is gone" — those differ whenever more
    // than one mcp-server process exists for an instance (a replacement, a
    // sub-agent's server), because the pid file is a single last-writer slot.
    if (msg.type === "ping") {
      client.send({ type: "pong", requestId: msg.requestId, sessionName: announcedSessionName, pid: process.pid });
      return;
    }

    if (typeof msg.requestId === "number" && pendingRequests.has(msg.requestId)) {
      const pending = pendingRequests.get(msg.requestId)!;
      pendingRequests.delete(msg.requestId);
      clearTimeout(pending.timer);
      if (msg.error) {
        pending.reject(new Error(String(msg.error)));
      } else {
        pending.resolve(msg.result);
      }
    }
  });

  client.on("disconnect", () => {
    ipcConnected = false;
    void mcp.sendToolListChanged().catch(() => {});
    process.stderr.write("agend: IPC disconnected — will reconnect\n");
    // Reject all pending requests
    for (const [id, pending] of pendingRequests) {
      clearTimeout(pending.timer);
      pending.reject(new Error("IPC disconnected"));
      pendingRequests.delete(id);
    }
    scheduleReconnect();
  });
}

async function connectIpc(): Promise<void> {
  try {
    const client = new IpcClient(SOCKET_PATH!);
    await client.connect();
    ipc = client;
    ipcConnected = true;
    reconnecting = false;
    reconnectAttempts = 0;
    setupIpcListeners(client);
    // AGEND_INSTANCE_NAME: set by daemon via tmux env (internal sessions)
    // AGEND_SESSION_NAME: set in .mcp.json env (external sessions, optional custom name)
    // Fallback: unique name from working directory + PID (avoids collision when
    // multiple Claude Code sessions work on the same project)
    const sessionName = process.env.AGEND_INSTANCE_NAME
      ?? process.env.AGEND_SESSION_NAME
      ?? `external-${basename(process.cwd())}-${process.pid}`;
    announcedSessionName = sessionName;
    // pid lets the daemon distinguish a replacement server from the one it just
    // saw die. Safe to trust on arrival: the pid file is written before
    // connectIpc() runs, so a re-read at this point already sees this process.
    client.send({ type: "mcp_ready", sessionName, pid: process.pid, ...(LAUNCH_TOKEN ? { launchToken: LAUNCH_TOKEN } : {}) });
    void mcp.sendToolListChanged().catch(() => {});
    process.stderr.write("agend: connected to daemon IPC\n");
  } catch (err) {
    process.stderr.write(`agend: failed to connect to daemon IPC: ${err}\n`);
    ipcConnected = false;
    scheduleReconnect();
  }
}

function scheduleReconnect(): void {
  if (reconnecting) return;
  if (isOrphaned()) {
    process.stderr.write("agend: orphaned (parent died) during reconnect — exiting\n");
    process.exit(0);
  }
  reconnectAttempts++;
  reconnecting = true;
  // 1s, 2s, 4s … capped at 30s: fast for a blip, calm through a long restart.
  const delay = reconnectDelayMs(reconnectAttempts);
  process.stderr.write(`agend: reconnecting in ${delay}ms (attempt ${reconnectAttempts})...\n`);
  setTimeout(() => {
    reconnecting = false;
    connectIpc();
  }, delay);
}

function ipcRequest(
  tool: string,
  args: Record<string, unknown>,
  operationId?: string,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    if (!ipcConnected || !ipc) {
      reject(new Error("Not connected to daemon IPC (retrying connection in background)"));
      return;
    }

    const timeoutMs = mcpTimeoutMs(tool);
    const requestId = ++requestCounter;
    const timer = setTimeout(() => {
      pendingRequests.delete(requestId);
      reject(new Error(`IPC request timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    pendingRequests.set(requestId, { resolve, reject, timer });

    try {
      if (!ipc.send({ type: "tool_call", tool, args, requestId, operationId })) {
        throw new Error("IPC socket closed before the tool call was written");
      }
    } catch (err) {
      pendingRequests.delete(requestId);
      clearTimeout(timer);
      ipcConnected = false;
      const failedClient = ipc;
      ipc = null;
      void failedClient.close();
      scheduleReconnect();
      reject(new Error(`IPC send failed: ${err}`));
    }
  });
}

// ---------------------------------------------------------------------------
// MCP Server
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// MCP instructions — thin wrapper around shared buildFleetInstructions().
// Phase 1 (dual track): MCP instructions kept as fallback for backends that
// read the MCP instructions field. Content delegates to the shared module
// to avoid drift between MCP and additive system prompt paths.
// ---------------------------------------------------------------------------

/**
 * #1634: the AgEnD version this server belongs to (it was a hard-coded "0.3.0") — in serverInfo and in the
 * instructions, so an agent can tell that a tool description it loaded earlier came from an older version. A source
 * checkout has only a placeholder version and names none (#1638 review).
 */
const AGEND_VERSION: string | undefined = agendVersion() ?? undefined;

function buildMcpInstructions(): string {
  // Compact on purpose: Claude Code truncates MCP instructions around 2KB, so
  // this carries only the non-negotiable contract. The full guidance
  // (workflow, decisions, custom prompt) rides the additive system-prompt
  // path, which every backend has and nothing truncates.
  return buildMcpCoreInstructions({
    instanceName: process.env.AGEND_INSTANCE_NAME ?? "unknown",
    workingDirectory: process.env.AGEND_WORKING_DIR ?? process.cwd(),
    agendVersion: AGEND_VERSION,
    runtimeIdentity: {
      kind: process.env.AGEND_INSTANCE_KIND === "classic" ? "classic" : "fleet-topic",
      backend: process.env.AGEND_BACKEND ?? "unknown",
      model: process.env.AGEND_MODEL ?? "default",
    },
  });
}

const mcp = new Server(
  { name: "agend", version: AGEND_VERSION ?? "unknown" },
  {
    capabilities: {
      tools: { listChanged: true },
    },
    instructions: buildMcpInstructions(),
  },
);

// --- Tool definitions (see mcp-tools.ts) ---

import { resolveToolSetFromEnv, toolsFor, TOOL_PROFILES } from "../tool-permissions.js";
import { featuresOffFromEnv, withoutFeatures } from "../dashboard-permissions.js";
export { TOOLS } from "./mcp-tools.js";

const requestedToolSet = process.env.AGEND_TOOL_SET;
const resolvedToolSet = resolveToolSetFromEnv(requestedToolSet);
if (requestedToolSet && resolvedToolSet !== requestedToolSet) {
  // A misspelling used to be the shortest path to all 47 tools. Whatever a
  // mistake does, it should not widen what this instance can reach.
  process.stderr.write(
    `agend: ERROR — unknown AGEND_TOOL_SET "${requestedToolSet}", valid: ${Object.keys(TOOL_PROFILES).join(", ")}. Using "${resolvedToolSet}".\n`,
  );
}
const classicAllowedTools = (() => {
  const raw = process.env.AGEND_CLASSIC_ALLOWED_TOOLS;
  if (raw === undefined) return null;
  try {
    const names: unknown = JSON.parse(raw);
    if (Array.isArray(names) && names.every(n => typeof n === "string" && CLASSIC_RESTRICTED_TOOLS.includes(n))) return new Set<string>(names);
  } catch { /* malformed restricted configuration has an empty ceiling */ }
  return new Set<string>();
})();
const allowedTools = new Set([...toolsFor(resolvedToolSet)].filter(n => !classicAllowedTools || classicAllowedTools.has(n)));
// The IPC socket identifies the owning home even when the backend did not inherit AGEND_HOME.
const featureDataDir = SOCKET_PATH ? dirname(dirname(dirname(SOCKET_PATH))) : getAgendHome();
// The dashboard features the person switched off for this instance leave the menu too (the fleet refuses them anyway):
// as the fleet config says now — a feature switched on shows at once — else what the daemon wrote at spawn.
const spawnDashboardOff = featuresOffFromEnv(process.env.AGEND_DASHBOARD_OFF);
const menuInstance = process.env.AGEND_INSTANCE_NAME ?? "";
const dashboardOffNow = () => (menuInstance ? readDashboardOff(featureDataDir, menuInstance, spawnDashboardOff) : spawnDashboardOff);
// S-339: the recorded tools of the agent's MCP servers (connector-menu.ts), read from disk and never from a server;
// none in a restricted Classic room. An unreadable fleet.yaml keeps the list as it was.
const reservedToolNames = coreToolNames();
let connectorMenu: ConnectorMenu | null = menuInstance && !classicAllowedTools ? readConnectorMenu(featureDataDir, menuInstance, reservedToolNames) : null;
// The connector catalog is static within its configured permission ceiling. Dependency availability is checked at call time.
const currentTools = () => [...withComposites(withoutFeatures(TOOLS.filter(t => allowedTools.has(t.name)), dashboardOffNow())), ...(connectorMenu?.tools ?? [])];

/** A server tool's answer as the Fleet returns it (connector-gateway.ts): passed on as the server gave it. */
function connectorCallResult(result: unknown): { content: unknown[]; structuredContent?: unknown; isError?: boolean } {
  const r = result && typeof result === "object" ? result as Record<string, unknown> : null;
  if (r && Array.isArray(r.content)) {
    return { content: r.content, ...(r.structuredContent !== undefined ? { structuredContent: r.structuredContent } : {}), ...(r.isError === true ? { isError: true } : {}) };
  }
  return { content: [{ type: "text", text: typeof result === "string" ? result : JSON.stringify(result ?? null) }] };
}

mcp.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: currentTools() }));

// --- Tool call handler ---

mcp.setRequestHandler(CallToolRequestSchema, async (req) => {
  // M-2133: a composite (web_appearance, emoji_sticker) is its action's tool from here on — every check below sees that tool.
  const expanded = expandCompositeCall(req.params.name, req.params.arguments);
  if ("error" in expanded) return { content: [{ type: "text", text: expanded.error }], isError: true };
  if (expanded.name !== req.params.name) req.params = { ...req.params, name: expanded.name, arguments: expanded.args };
  if (classicAllowedTools && !allowedTools.has(req.params.name)) return {
    content: [{ type: "text", text: "Restricted room: this tool is not allowed." }], isError: true,
  };
  // #2793 / #2799: a removed Canvas Worker tool (a session that resumed with its old schema): said so, plainly.
  if (isCanvasWorkerTool(req.params.name)) {
    return { content: [{ type: "text", text: CANVAS_WORKER_EXPERIMENTAL_MESSAGE }], isError: true };
  }
  const args = (req.params.arguments ?? {}) as Record<string, unknown>;
  // S-339: a tool of one of the agent's MCP servers (its menu, or a server's prefix); the Fleet checks that this agent
  // still uses it. Every other name keeps the IPC path below.
  if (!classicAllowedTools && isConnectorToolCall(req.params.name, connectorMenu, reservedToolNames)) {
    try {
      return connectorCallResult(await ipcRequest(CONNECTOR_CALL_TOOL, { tool: req.params.name, arguments: args }));
    } catch (err) {
      return { content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : String(err)}` }], isError: true };
    }
  }
  const unknown = unknownToolArgument(req.params.name, args);
  if (unknown) return { content: [{ type: "text", text: unknown }], isError: true };
  // This process is the MCP caller's child and survives FleetManager/Daemon
  // IPC round-trips long enough to return the same key on timeout/error.
  const operationId = DURABLE_OPERATION_TOOLS.has(req.params.name) ? randomUUID() : undefined;

  try {
    const result = await ipcRequest(req.params.name, args, operationId);
    if (result === undefined) {
      throw new Error(`Daemon returned no result for ${req.params.name}`);
    }
    const text = operationId
      ? encodeOperationSuccess(result, operationId)
      : typeof result === "string" ? result : JSON.stringify(result);
    return { content: [{ type: "text", text }] };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // Room posts use the Hub journal, not the Fleet delivery outbox. Never direct their unknown selector to delivery_status.
    const outcome = operationId && req.params.name === "hub_room_post"
      ? JSON.stringify({ok:false,code:/Not connected to daemon IPC|IPC send failed/i.test(message) ? "unavailable" : "uncertain",operation_id:operationId,error:message})
      : operationId ? encodeOperationError(message, operationId) : `Error: ${message}`;
    return {
      content: [{ type: "text", text: outcome }],
      isError: true,
    };
  }
});

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  if (!SOCKET_PATH) {
    process.stderr.write("agend: AGEND_SOCKET_PATH environment variable is required\n");
    process.exit(1);
  }

  // Start MCP stdio transport FIRST — must be ready before the CLI sends
  // the initialize request. IPC connection can happen in parallel.
  const transport = new StdioServerTransport();
  await mcp.connect(transport);
  // CLI clients that cache tool menus can refresh without restarting the instance. Every call still checks current state.
  if (menuInstance) watchDashboardOff(featureDataDir, menuInstance, spawnDashboardOff, () => { void mcp.sendToolListChanged().catch(() => {}); });
  // S-339: a change of the agent's MCP servers, or of a server's recorded tools, is announced the same way.
  if (menuInstance && !classicAllowedTools) watchConnectorMenu(featureDataDir, menuInstance, reservedToolNames, connectorMenu, menu => { connectorMenu = menu; void mcp.sendToolListChanged().catch(() => {}); });

  // Parent death detection.
  // Primary: ppid polling — works on all platforms, immune to libuv/kqueue bugs.
  // Secondary: stdin end/close/error — may fire faster on Linux (epoll handles
  // broken pipes correctly), but fails on macOS (libuv CPU spin, no EOF emit).
  // mcp.onclose only fires on explicit transport.close(), kept for completeness.
  mcp.onclose = () => {
    process.stderr.write("agend: MCP transport closed — exiting\n");
    process.exit(0);
  };
  // The exit itself must stay: stdio EOF is irreversible, so treating it as
  // recoverable would leave an orphan behind on a real parent death. Only the
  // wording changes — a CLI that closes the child's pipe while staying alive
  // (Codex <0.146 during an MCP reset) made the old message assert something
  // false, and that claim is what sent the #663 investigation the wrong way.
  process.stdin.on("end", () => {
    process.stderr.write("agend: stdin EOF — parent exited or closed the pipe; exiting\n");
    process.exit(0);
  });
  process.stdin.on("close", () => {
    process.stderr.write("agend: stdin closed — parent exited or closed the pipe; exiting\n");
    process.exit(0);
  });
  process.stdin.on("error", () => {
    process.stderr.write("agend: stdin error (parent exited) — exiting\n");
    process.exit(0);
  });

  // Primary orphan detection: poll parent PID every 5 seconds.
  setInterval(() => {
    if (isOrphaned()) {
      process.stderr.write("agend: parent process died (ppid changed) — exiting\n");
      process.exit(0);
    }
  }, 5_000);

  // Write PID file so daemon can kill orphan MCP servers on crash respawn.
  // Derived from AGEND_SOCKET_PATH (e.g. ~/.agend/instances/foo/channel.sock).
  const pidFile = join(dirname(SOCKET_PATH), "channel.mcp.pid");
  writeFileSync(pidFile, String(process.pid));
  process.on("exit", () => {
    try {
      if (readFileSync(pidFile, "utf-8").trim() === String(process.pid)) unlinkSync(pidFile);
    } catch { /* already cleaned up */ }
  });

  // Connect to daemon IPC (will auto-reconnect on disconnect)
  await connectIpc();

  // Immediate orphan check — don't let an orphan announce itself to the daemon
  if (isOrphaned()) {
    process.stderr.write("agend: orphaned before ready — exiting\n");
    process.exit(0);
  }

  process.stderr.write("agend: MCP server running\n");
}

main().catch((err) => {
  process.stderr.write(`agend: fatal error: ${err}\n`);
  process.exit(1);
});
