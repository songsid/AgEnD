import { assistantLabelsForLocale } from "./web-channel-echo.js";
import { setupGuide } from "./connect/assistant-setup.js";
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
import type { IncomingMessage } from "node:http";
import {
  OWNER_APP_TOOLS,
  dispatchOwnerApp,
  type OwnerAppService,
} from "./connect/protocol.js";
import type { DeliverVia } from "./connect/service.js";
import {
  MuseDoorTokens,
  type MuseDoorTokenRecord,
} from "./muse-door-tokens.js";
import { readBoundedWebBody } from "./web-body.js";
import { z } from "zod";
import { HandoffError, START_AGENT_DESCRIPTION, startAgentSchema } from "./fleet-door-start-agent.js";

export const MUSE_DOOR_PATH = "/mcp/fleet";
export const MUSE_DOOR_PROTOCOL = "2025-06-18";
export const MUSE_DOOR_SERVER = "agend-fleet-door";
export const MUSE_DOOR_DEFAULT_AGENT = "General";
const MAX_BODY = 128 * 1024;

export interface MuseDoorRequest {
  /** Bound owner record, or null when the bearer is missing, wrong or revoked. */
  record: MuseDoorTokenRecord | null;
  /** M-4357: this request's authority, checked live before and after the call and carried into a send. */
  current?: () => boolean;
  signal?: AbortSignal;
  /** M-4349: the door's start_agent, when this Fleet offers it. Called with the call's arguments and its authority. */
  startAgent?: (args: unknown, current: () => boolean) => Promise<unknown>;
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

/** M-4349: start_agent's listing, door only (the local owner-app control never lists it). */
const START_AGENT_TOOL = (() => {
  const { $schema: _version, ...inputSchema } = z.toJSONSchema(startAgentSchema);
  return { name: "start_agent", description: START_AGENT_DESCRIPTION, inputSchema };
})();

/** tools/list for the door: the connect tools, with send_message's agent optional (defaults to General), and start_agent when offered. */
export function museDoorToolsList(opts: { startAgent?: boolean } = {}): Array<{ name: string; description: string; inputSchema: unknown }> {
  return [...OWNER_APP_TOOLS.map(t => {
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
  }), {
    name: "setup_guide", description: "Read the personal assistant setup guide.",
    inputSchema: { type: "object", properties: { language: { type: "string", enum: ["en", "zh-TW"] } }, additionalProperties: false },
  }, ...(opts.startAgent ? [START_AGENT_TOOL] : [])];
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
  /** The fleet's actual General instance name, resolved by the route. */
  defaultAgent: string = MUSE_DOOR_DEFAULT_AGENT,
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
      return { jsonrpc: "2.0", id, result: { tools: museDoorToolsList({ startAgent: !!auth.startAgent }) } };
    case "tools/call": {
      const params = (m.params ?? {}) as Record<string, unknown>;
      if (typeof params.name !== "string") return rpcError(id, -32602, "tool name is required");
      const args = (params.arguments ?? {}) as Record<string, unknown>;
      if (params.name === "setup_guide") {
        if (auth.signal?.aborted || !auth.current?.() || !service.current()) return rpcError(id, -32602, "the call failed");
        const parsed = z.strictObject({ language: z.enum(["en", "zh-TW"]).default("en") }).safeParse(args);
        if (!parsed.success) return rpcError(id, -32602, "invalid arguments");
        return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: setupGuide[parsed.data.language] }], isError: false } };
      }
      if (params.name === "start_agent" && auth.startAgent) {
        const authority = auth.current ?? (() => false);   // fails closed: start_agent needs the route's per-request check
        try {
          if (!authority()) throw new Error("This connection is no longer allowed. Create a new token in Settings › Access & security › Personal assistant.");
          const result = await auth.startAgent(args, authority);
          return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(result) }], isError: false } };
        } catch (err) {
          const message = err instanceof z.ZodError ? err.issues.map(i => i.message).join("; ")
            : err instanceof HandoffError || (err instanceof Error && /no longer allowed/.test(err.message)) ? err.message : "the call failed";
          return rpcError(id, -32602, message);
        }
      }
      const filled = params.name === "send_message" && (args.agent === undefined || args.agent === null || args.agent === "")
        ? { ...args, agent: defaultAgent }
        : args;
      try {
        const authority = auth.current ?? (() => true);
        const result = await dispatchOwnerApp(service, params.name, filled, () => authority() && service.current(), auth.signal);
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

/**
 * M-4320 (#5053): who a token is bound to. An owner account (`person:<adapter>:<user>`,
 * stable across sessions and re-checked against the chats on every call) or the creating
 * session (`session:<handle>`, which must still be live on every call).
 */
export type MuseDoorBinding =
  | { kind: "owner"; adapterId: string; userId: string }
  | { kind: "session"; handle: string };

export function parseMuseDoorBinding(personId: string): MuseDoorBinding | null {
  if (typeof personId !== "string") return null;
  if (personId.startsWith("person:")) {
    const rest = personId.slice("person:".length);
    const cut = rest.indexOf(":");
    if (cut < 1 || cut === rest.length - 1) return null;
    return { kind: "owner", adapterId: rest.slice(0, cut), userId: rest.slice(cut + 1) };
  }
  if (personId.startsWith("session:")) {
    const handle = personId.slice("session:".length);
    return handle ? { kind: "session", handle } : null;
  }
  return null;
}

/** The door's attribution, built per call: authority re-verifies the token live and the binding with it. */
export function museDoorVia(
  record: MuseDoorTokenRecord,
  tokens: MuseDoorTokens,
  bearer: string,
  bindingOk: (record: MuseDoorTokenRecord) => boolean,
): DeliverVia {
  return museDoorOrigin(record, () => tokens.verify(bearer) !== null && bindingOk(record));
}

/** A cached service can outlive either transport. Bind its attribution to the
 * token, never to a single request, ticket or socket. */
export function museDoorOrigin(record: MuseDoorTokenRecord, authorityCurrent: () => boolean): DeliverVia {
  return { user: assistantLabelsForLocale().sender, userId: `muse-door:${record.id}`, source: "muse-door", authorityCurrent };
}

/**
 * M-4357: one owner-app service per door token, kept for this Fleet process. A service holds its sends' operation_ids
 * in memory, so a retry with the operation_id a send returned has to reach the same service. Services for tokens that
 * are no longer live (revoked, or replaced by a new token) are dropped on the next door call. A new owner-app host
 * (the control restarted) starts over. The live token ids are read here, at the change, never from a caller's earlier
 * snapshot: a token that is not live gets no service (null).
 */
export class MuseDoorServices<S> {
  private readonly byToken = new Map<string, S>();
  private host: object | null = null;
  get(host: object, tokenId: string, liveTokenIds: () => ReadonlySet<string>, make: () => S): S | null {
    if (host !== this.host) { this.byToken.clear(); this.host = host; }
    const live = liveTokenIds();
    for (const id of [...this.byToken.keys()]) if (!live.has(id)) this.byToken.delete(id);
    if (!live.has(tokenId)) return null;
    let service = this.byToken.get(tokenId);
    if (!service) { service = make(); this.byToken.set(tokenId, service); }
    return service;
  }
  has(tokenId: string): boolean { return this.byToken.has(tokenId); }
  clear(): void { this.byToken.clear(); this.host = null; }
}

export interface MuseDoorLink {
  readonly named: boolean;
  isCurrent(): boolean;
}

/**
 * The call-time gate, run before the body read and again after it, before acting:
 * the bearer still verifies, over the link the named link is still the one in use,
 * and the binding still holds (an owner still an admin, a session still live).
 */
export function checkMuseDoorCall(
  tokens: MuseDoorTokens,
  bearer: string | null,
  link: MuseDoorLink | null,
  bindingOk: (record: MuseDoorTokenRecord) => boolean,
): MuseDoorTokenRecord | null {
  if (!bearer) return null;
  const record = tokens.verify(bearer);
  if (!record) return null;
  if (link && (!link.named || !link.isCurrent())) return null;
  return museDoorAuthority(tokens, record.id, bindingOk);
}

/**
 * M-4349: the door's one authority evaluator for a token id. A live call reaches it through checkMuseDoorCall (after the
 * bearer and the link); the start_agent reconcile, which has no caller, calls it directly. The token must exist and
 * not be revoked, and its binding must hold now.
 */
export function museDoorAuthority(
  tokens: MuseDoorTokens,
  tokenId: string,
  bindingOk: (record: MuseDoorTokenRecord) => boolean,
): MuseDoorTokenRecord | null {
  const record = tokens.list().find(t => t.id === tokenId);
  if (!record || record.revokedAt !== null) return null;
  return bindingOk(record) ? record : null;
}

/**
 * A binding check needs only these two fleet facts. The owner check is bound
 * to the token's own chat: an admin id on another platform keeps nothing alive.
 */
export function checkMuseDoorBinding(
  record: MuseDoorTokenRecord,
  deps: { isOwnerAdmin(userId: string, adapterId: string): boolean; isSessionLive(handle: string): boolean },
): boolean {
  const binding = parseMuseDoorBinding(record.personId);
  if (!binding) return false;
  return binding.kind === "session" ? deps.isSessionLive(binding.handle) : deps.isOwnerAdmin(binding.userId, binding.adapterId);
}

export class MuseDoorBodyError extends Error {
  constructor(readonly status: 400 | 413) { super(status === 413 ? "muse_door_too_large" : "muse_door_bad_request"); this.name = "MuseDoorBodyError"; }
}

/**
 * The door reads its own body (web-api.ts must not: its continuation scan is
 * session-based, while this door is bearer-authed — the recheck above is its
 * equivalent, run before the read and again after it).
 */
export async function readMuseDoorMessage(req: IncomingMessage): Promise<unknown> {
  let bytes: Buffer;
  try { bytes = await readBoundedWebBody(req, MAX_BODY); }
  catch { throw new MuseDoorBodyError(413); }
  try { return JSON.parse(bytes.toString("utf8")); }
  catch { throw new MuseDoorBodyError(400); }
}

export { MAX_BODY };
