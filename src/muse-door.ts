/**
 * M-4320 (#5053): the Fleet's Muse door — plain MCP JSON-RPC over HTTPS,
 * authenticating one bound owner token per call, then serving the owner's own
 * connect tools (`src/connect/protocol.ts`) with the agent defaulting to
 * General. No sessions, no cookies: the bearer alone selects the bound owner.
 *
 * Shape mirrors openab-sb's northbound (plain JSON-RPC, answered initialize,
 * filtered list, relayed calls) without its computer routing: there is one
 * Fleet, and the token already names the owner.
 */
import {
  OWNER_APP_TOOLS,
  dispatchOwnerApp,
  type OwnerAppService,
} from "./connect/protocol.js";
import {
  MuseDoorTokens,
  type MuseDoorTokenRecord,
} from "./muse-door-tokens.js";

export const MUSE_DOOR_PATH = "/mcp/fleet";
export const MUSE_DOOR_PROTOCOL = "2025-06-18";
export const MUSE_DOOR_SERVER = "agend-fleet-door";
export const MUSE_DOOR_DEFAULT_AGENT = "General";
const MAX_BODY = 128 * 1024;

export interface MuseDoorRequest {
  /** Bound owner record, or null when the bearer is missing, wrong or revoked. */
  record: MuseDoorTokenRecord | null;
}

export function museDoorBearer(header: unknown): string | null {
  if (typeof header !== "string") return null;
  const value = header.trim();
  const space = value.indexOf(" ");
  if (space < 0) return null;
  if (!/^bearer$/i.test(value.slice(0, space))) return null;
  const token = value.slice(space + 1).trim();
  return /^[0-9a-f]{64}$/i.test(token) ? token : null;
}

function rpcError(id: unknown, code: number, message: string): Record<string, unknown> {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

/** tools/list for the door: the connect tools, with send_message's agent optional (defaults to General). */
export function museDoorToolsList(): Array<{ name: string; description: string; inputSchema: unknown }> {
  return OWNER_APP_TOOLS.map(t => {
    if (t.name !== "send_message") return { name: t.name, description: t.description, inputSchema: t.inputSchema };
    const schema = (t.inputSchema ?? {}) as Record<string, unknown>;
    const required = Array.isArray(schema.required)
      ? (schema.required as unknown[]).filter(r => r !== "agent")
      : [];
    return {
      name: t.name,
      description: `${t.description} Without an agent, ${MUSE_DOOR_DEFAULT_AGENT} answers.`,
      inputSchema: { ...schema, required },
    };
  });
}

/**
 * Answer one JSON-RPC message for a bound owner. Returns null for
 * notifications (nothing to send back). Thrown service errors become
 * -32602; service result objects (handoff, uncertain, answers) are content.
 */
export async function answerMuseDoor(
  service: OwnerAppService,
  auth: MuseDoorRequest,
  message: unknown,
): Promise<Record<string, unknown> | null> {
  if (!message || typeof message !== "object" || Array.isArray(message)) return rpcError(null, -32600, "expected one JSON-RPC object");
  const m = message as Record<string, unknown>;
  if (m.jsonrpc !== "2.0" || typeof m.method !== "string") {
    if (m.id === undefined && (typeof m.result !== "undefined" || typeof m.error !== "undefined")) return null;
    return rpcError((m as Record<string, unknown>).id ?? null, -32600, "expected one JSON-RPC object");
  }
  const { id, method } = m as { id: unknown; method: string };
  if (id === undefined) return null; // notification: nothing is ever asked of the caller
  if (!auth.record) return rpcError(id, -32601, "method not served");
  switch (method) {
    case "initialize": {
      const offered = (m.params as Record<string, unknown> | undefined)?.protocolVersion;
      const protocolVersion = offered === "2025-06-18" || offered === "2025-03-26" ? offered : MUSE_DOOR_PROTOCOL;
      return { jsonrpc: "2.0", id, result: { protocolVersion, capabilities: { tools: {} },
        serverInfo: { name: MUSE_DOOR_SERVER, version: "1" } } };
    }
    case "ping": return { jsonrpc: "2.0", id, result: {} };
    case "tools/list":
      return { jsonrpc: "2.0", id, result: { tools: museDoorToolsList() } };
    case "tools/call": {
      const params = (m.params ?? {}) as Record<string, unknown>;
      if (typeof params.name !== "string") return rpcError(id, -32602, "tool name is required");
      const args = (params.arguments ?? {}) as Record<string, unknown>;
      const filled = params.name === "send_message" && (args.agent === undefined || args.agent === null || args.agent === "")
        ? { ...args, agent: MUSE_DOOR_DEFAULT_AGENT }
        : args;
      try {
        const result = await dispatchOwnerApp(service, params.name, filled, () => service.current());
        return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(result) }], isError: false } };
      } catch (err) {
        return rpcError(id, -32602, err instanceof Error ? err.message : "the call failed");
      }
    }
    default: return rpcError(id, -32601, "method not served by the fleet door");
  }
}

export function verifyMuseDoorBearer(tokens: MuseDoorTokens, header: unknown): MuseDoorTokenRecord | null {
  const bearer = museDoorBearer(header);
  if (!bearer) return null;
  return tokens.verify(bearer);
}

export { MAX_BODY };
