import { subTopicOf, subTopicToolRefusal } from "./sub-topic.js";
import {requireRequestContextPolicy} from "./request-context-policy.js";
import { isDirectHubQuestion } from "./hub-report-target.js";
import {withHubRoomReplyWarning} from "./hub-room-reply-warning.js";
import { replyPreviews } from "./reply-preview-spec.js";
/**
 * Agent CLI HTTP endpoint — handles POST /agent requests from thin CLI clients.
 * Replaces MCP tool calls with a simple JSON-in/JSON-out HTTP API.
 *
 * Request:  POST /agent { "instance": "dev", "op": "reply", "args": { "text": "hello" } }
 * Response: JSON result (same shape as MCP tool results)
 *
 * Authentication: every request must carry `X-Agend-Instance-Token`. The
 * daemon writes a fresh 32-byte token to <instanceDir>/agent.token (mode 0600)
 * on each spawn; agent-cli reads it and sends it in the header. The endpoint
 * verifies the header matches the on-disk token and its issuing policy/lifecycle generation,
 * rejecting callers that do not hold that instance's credential. Mode 0600
 * separates OS users, not same-uid processes: a shell-capable sibling can read
 * another instance's token and claim its identity. Tool profiles enforce policy
 * for the resolved identity; they are not a sandbox for mutually untrusted agents.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { CLASSIC_RESTRICTED_TOOLS } from "./contact-auth-types.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID, timingSafeEqual } from "node:crypto";
import type { OutboundContext } from "./outbound-handlers.js";
import { outboundHandlers } from "./outbound-handlers.js";
import { routeToolCall } from "./channel/tool-router.js";
import { replyDedupText } from "./reply-dedup.js";
import { parseReplyButtons, replyButtonsFallbackText } from "./reply-buttons.js";
import { readBoundedWebBody } from "./web-body.js";
import {
  EARLY_AGENT_OP_TOOLS,
  mayUseTool,
  resolveToolSet,
  toolRefusedMessage,
} from "./tool-permissions.js";
import { CANVAS_WORKER_EXPERIMENTAL_MESSAGE, isCanvasWorkerTool } from "./web-experimental.js";
import { dashboardRefusalIn } from "./dashboard-permissions.js";
import { isWebMessageId } from "./web-chat-history.js";
import type { AgentCredentials } from "./agent-credentials.js";

export interface PersistedReplyContext {
  chatId: string;
  threadId?: string;
  adapterId?: string;
}

/** Read the last real channel target persisted by the instance daemon. */
export function readPersistedReplyContext(dataDir: string, instance: string): PersistedReplyContext | null {
  // Prevent path traversal; allow Unicode (e.g. Chinese instance names)
  if (!instance || instance.includes("/") || instance.includes("\\") || instance.includes("..")) return null;
  try {
    const raw = JSON.parse(readFileSync(join(dataDir, "instances", instance, "last-chat.json"), "utf-8")) as Record<string, unknown>;
    if (typeof raw.chatId !== "string" || !raw.chatId) return null;
    return {
      chatId: raw.chatId,
      ...(typeof raw.threadId === "string" && raw.threadId ? { threadId: raw.threadId } : {}),
      ...(typeof raw.adapterId === "string" && raw.adapterId ? { adapterId: raw.adapterId } : {}),
    };
  } catch {
    return null;
  }
}

/** Op name mapping: CLI command → internal tool name */
const OP_MAP: Record<string, string> = {
  // Channel
  reply: "reply",
  react: "react",
  edit: "edit_message",
  download: "download_attachment",
  // Communication
  "hub-policy": "hub_policy",
  "hub-offer-policy": "hub_offer_policy",
  "hub-set-intro": "hub_set_intro",
  "hub-room-list": "hub_room_list",
  "hub-room-post": "hub_room_post",
  "hub-room-history":"hub_room_history",
  "hub-room-members": "hub_room_members",
  "hub-people-search": "hub_people_search",
  "send-to-assistant": "send_to_assistant",
  send: "send_to_instance",
  delegate: "delegate_task",
  "hub-owner-note": "hub_owner_note",
  report: "report_result",
  ask: "request_information",
  "delivery-status": "delivery_status",
  broadcast: "broadcast",
  // Instance management
  list: "list_instances",
  describe: "describe_instance",
  start: "start_instance",
  spawn: "create_instance",
  delete: "delete_instance",
  replace: "replace_instance",
  rename: "set_display_name",
  "set-description": "set_description",
  // Teams
  "team-create": "create_team",
  "team-delete": "delete_team",
  "team-list": "list_teams",
  "team-update": "update_team",
  // Deployments
  deploy: "deploy_template",
  teardown: "teardown_deployment",
  "deploy-list": "list_deployments",
};

export const agentEndpointOps = Object.freeze([...new Set([...Object.keys(OP_MAP), ...Object.keys(EARLY_AGENT_OP_TOOLS)])]);

/** Schedule/decision/task ops handled separately (they go through fleet-manager CRUD methods) */
type CrudHandler = (ctx: OutboundContext, instance: string, args: Record<string, unknown>) => Promise<unknown>;

export interface AgentEndpointContext extends OutboundContext {
  /** Native Windows MCP children hold per-turn capabilities, separate from disk-based Linux instance tokens. */
  nativeMcpSessions?(): { handleRequest(req: IncomingMessage, res: ServerResponse): boolean };
  readonly agentCredentials: AgentCredentials;
  readonly requestContextPendingWork?: import("./request-context-pending-work.js").RequestContextPendingWork;
  hubReact?(input: { correlationId: string; caller: string; emoji: string; callerCurrent(): boolean }): Promise<import("./hub-report-target.js").HubReportOutcome> | null;
  /** #2305: an instance's reaction to a web chat message (FleetManager.reactToWebMessage). */
  reactToWebMessage?(instance: string, messageId: string, emoji: unknown): Promise<{ ok: true; mirrored: Promise<number> } | { ok: false; error: string }>;
  /** Absolute data directory (e.g. ~/.agend). Used to locate per-instance token files. */
  readonly dataDir: string;
  /** Duplicate-reply suppression shared with the MCP path (see reply-dedup.ts). */
  hubRoomReplyWarning?(instance:string):string|undefined;
  readonly replyDeduper?: import("./reply-dedup.js").ReplyDeduper;
  /** The MCP path's `reply.stickers` pre-check (#1226): a refused sticker is the reply's error, sent nothing. */
  replyStickerProblem?(adapter: import("./channel/types.js").ChannelAdapter, args: Record<string, unknown>, threadId: string | undefined, worldId: string | undefined): Promise<string | null>;
  /** A web-only Fleet has a dashboard destination even without any prior inbound message. */
  captureWebOnlyReply?(instance: string): {
    adapter: import("./channel/types.js").ChannelAdapter;
    delivered(args: Record<string, unknown>, result: unknown): void;
  } | undefined;
  /** Capture the sending incarnation before an HTTP reply awaits its channel; only new preview replies use this hook. */
  captureReplyPreview?(instance: string, args: Record<string, unknown>): ((result: unknown) => void) | undefined;
  /** Mark an HTTP durable-operation result once its response is written. */
  markDurableResponseDelivered?(sourceInstance: string, operationId: string): void;
  handleScheduleCrudHttp(instance: string, op: string, args: Record<string, unknown>): Promise<unknown>;
  handleDecisionCrudHttp(instance: string, op: string, args: Record<string, unknown>): Promise<unknown>;
  handleTaskCrudHttp(instance: string, args: Record<string, unknown>): Promise<unknown>;
  handleSetDisplayNameHttp(instance: string, name: string): Promise<unknown>;
  handleSetDescriptionHttp(instance: string, description: string): Promise<unknown>;
  handleListEmojisHttp(instance: string, refresh: boolean, args?: Record<string, unknown>): Promise<unknown>;
  handleListStickersHttp(instance: string, args: Record<string, unknown>): Promise<unknown>;
  handlePreviewStickersHttp(instance: string, args: Record<string, unknown>): Promise<unknown>;
  handleSetPersonaEmojiHttp(instance: string, args: Record<string, unknown>): Promise<unknown>;
  handlePreviewEmojisHttp(instance: string, args: Record<string, unknown>): Promise<unknown>;
  /** #1629: the caller's own web theme (agend-agent theme …). */
  handleWebThemeHttp(instance: string, tool: string, args: Record<string, unknown>): Promise<unknown>;
}

const DURABLE_HTTP_TOOLS = new Set([
  "hub_room_post",
  "hub_set_intro",
  "send_to_assistant", "send_to_instance",
  "broadcast",
  "report_result",
  "delegate_task",
  "request_information",
]);

/**
 * Constant-time comparison of the provided header against the per-instance
 * token file. Returns true on match, false on any error (missing file, bad
 * instance name, length mismatch, wrong value).
 */
function verifyInstanceToken(
  ctx: AgentEndpointContext,
  instance: string,
  provided: string | undefined,
): boolean {
  // A Windows identity is admitted only by its active native MCP capability. A stale token file is not a fallback.
  if (ctx.fleetConfig?.instances[instance]?.runtime === "windows") return false;
  if (!provided) return false;
  // instance name must be a safe filename component (allow Unicode, block traversal)
  if (!instance || instance.includes("/") || instance.includes("\\") || instance.includes("..")) return false;
  const tokenPath = join(ctx.dataDir, "instances", instance, "agent.token");
  let expected: string;
  try {
    expected = readFileSync(tokenPath, "utf-8").trim();
  } catch {
    return false;
  }
  if (!expected) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  try {
    return timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

/**
 * #1489: refuse a request before (or instead of) reading its body. `Connection: close` makes the server end the socket
 * once the answer is written — even for a client that asked for keep-alive and keeps uploading (Prism r1: without it a
 * keep-alive client's whole upload is read and discarded). The bytes still in flight until then are discarded, never
 * buffered (`resume()`). Real-socket proof: tests/agent-endpoint-socket-1489.test.ts.
 */
function refuseEarly(req: IncomingMessage, res: ServerResponse, status: number, error: string): void {
  res.writeHead(status, { "Connection": "close" });
  res.end(JSON.stringify({ error }));
  req.resume();
}

export function handleAgentRequest(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: AgentEndpointContext,
): void {
  if (req.method !== "POST") {
    res.writeHead(405);
    res.end(JSON.stringify({ error: "Method not allowed" }));
    return;
  }

  if (req.headers["x-agend-native-token"] !== undefined) {
    if (!ctx.nativeMcpSessions?.().handleRequest(req, res)) refuseEarly(req, res, 401, "Native MCP capability is unavailable");
    return;
  }

  // ── (1) Validate token BEFORE reading the body ──────────────────────────
  // Reading an unbounded body before authentication lets any local process
  // exhaust memory by sending a large unauthenticated request. Extract the
  // instance from the header, then verify the token before touching the body.
  //
  // Header format: "X-Agend-Instance-Token: <encodedInstance>:<token>"
  // where <encodedInstance> is encodeURIComponent(instanceName). The daemon
  // writes a fresh token (token only, no instance name) to
  // <instanceDir>/agent.token; agend-agent reads it and assembles the full
  // header as encodeURIComponent(AGEND_INSTANCE_NAME) + ":" + token.
  const rawHeader = req.headers["x-agend-instance-token"];
  const headerValue = typeof rawHeader === "string" ? rawHeader
    : Array.isArray(rawHeader) ? rawHeader[0] : undefined;

  // Fast-path rejection: header absent.
  if (!headerValue) {
    refuseEarly(req, res, 401, "Missing instance token");
    return;
  }

  // The header carries "<encodedInstance>:<token>" — split on the first colon
  // only (the token is a hex string that never contains a colon; the colon in
  // the encoded instance name would be %3A so splitting on the first literal
  // colon is unambiguous).
  const colonIdx = headerValue.indexOf(":");
  const encodedInstance = colonIdx > 0 ? headerValue.slice(0, colonIdx) : "";
  const tokenFromHeader = colonIdx > 0 ? headerValue.slice(colonIdx + 1) : headerValue;

  let instanceFromHeader: string;
  try {
    instanceFromHeader = decodeURIComponent(encodedInstance);
  } catch {
    // Malformed percent-encoding → treat as invalid token.
    refuseEarly(req, res, 401, "Invalid or missing instance token");
    return;
  }

  if (!instanceFromHeader || !verifyInstanceToken(ctx, instanceFromHeader, tokenFromHeader)) {
    refuseEarly(req, res, 401, "Invalid or missing instance token");
    return;
  }
  const credentialGeneration = ctx.agentCredentials?.capture(instanceFromHeader, tokenFromHeader!);
  if (!credentialGeneration) {
    refuseEarly(req, res, 401, "Invalid or missing instance token");
    return;
  }

  // ── (2) Read body with a size limit ─────────────────────────────────────
  // The web API uses 512 KiB for JSON requests; the agent endpoint uses the
  // same limit. Agent CLI payloads are small (instance name, op, and args
  // for a single MCP-like call) so 512 KiB is generous.
  const MAX_AGENT_BODY = 512 * 1024; // 512 KiB — same as web-api.ts:243
  // A declared length over the cap is answered before a byte is read — the client gets its 413. (A chunked body that
  // crosses the cap is cut off by the bounded reader below: a reset, never a buffer past the cap.)
  const declared = Number(req.headers["content-length"]);
  if (Number.isFinite(declared) && declared > MAX_AGENT_BODY) {
    refuseEarly(req, res, 413, "Request body too large");
    return;
  }
  void (async () => {
    let bodyBuf: Buffer;
    try {
      bodyBuf = await readBoundedWebBody(req, MAX_AGENT_BODY);
    } catch {
      res.writeHead(413);
      res.end(JSON.stringify({ error: "Request body too large" }));
      return;
    }

    try {
      const { instance, op, args = {} } = JSON.parse(bodyBuf.toString("utf8")) as {
        instance: string;
        op: string;
        args?: Record<string, unknown>;
      };

      if (!instance || !op) {
        res.writeHead(400);
        res.end(JSON.stringify({ error: "Missing instance or op" }));
        return;
      }

      // Re-verify that the body's instance matches the header's instance.
      // This prevents a valid token for instance A from being used to act
      // on instance B by putting B in the body.
      if (instance !== instanceFromHeader) {
        res.writeHead(401);
        res.end(JSON.stringify({ error: "Instance in body does not match token" }));
        return;
      }

      // No await between this check and dispatch's current permission checks. A credential is bound to its
      // issuing generation, including policy publication that precedes the daemon's next spawn.
      if (!verifyInstanceToken(ctx, instance, tokenFromHeader)
        || !ctx.agentCredentials.current(instance, tokenFromHeader!, credentialGeneration)) {
        res.writeHead(401);
        res.end(JSON.stringify({ error: "Invalid or missing instance token" }));
        return;
      }
      const result = await dispatchAgentOperation(ctx, instance, op, args, undefined, () => ctx.agentCredentials.current(instance, tokenFromHeader!, credentialGeneration));
      res.writeHead(200, { "Content-Type": "application/json" });
      const operationId = result && typeof result === "object" && !Array.isArray(result)
        ? durableResponseOperations.get(result) ?? (typeof (result as Record<string, unknown>).operation_id === "string"
          ? (result as Record<string, unknown>).operation_id as string : undefined)
        : undefined;
      res.end(JSON.stringify(result), () => {
        if (operationId) ctx.markDurableResponseDelivered?.(instance, operationId);
      });
    } catch (err) {
      // A refusal is not a malformed request: 403 says "you, specifically, may
      // not", which is what the caller has to act on.
      const status = err instanceof ToolNotPermittedError ? 403
        : err instanceof UnknownAgentOpError ? err.status
        : 400;
      res.writeHead(status);
      res.end(JSON.stringify({ error: (err as Error).message }));
    }
  })();
}

/** An op this endpoint has never heard of: the caller's mistake, answered 400. */
export class UnknownAgentOpError extends Error {
  readonly status = 400;
  constructor(message: string) {
    super(message);
    this.name = "UnknownAgentOpError";
  }
}

/** Refused by policy, not by a bad request: the endpoint answers this as 403. */
export class ToolNotPermittedError extends Error {
  readonly status = 403;
  constructor(message: string) {
    super(message);
    this.name = "ToolNotPermittedError";
  }
}

/**
 * The tool an op means, whichever way it is dispatched.
 *
 * `OP_MAP` alone would miss these: the schedule, decision, task, usage, rename and emoji
 * ops are answered before it is consulted, so a permission table built from it
 * would have had holes exactly where the early returns are.
 */
export function toolForAgentOp(op: string): string | null {
  // Own-property only: `"constructor"` is in both objects by inheritance, and
  // would otherwise resolve to a function that then gets treated as a name.
  if (Object.hasOwn(EARLY_AGENT_OP_TOOLS, op)) return EARLY_AGENT_OP_TOOLS[op]!;
  if (Object.hasOwn(OP_MAP, op)) return OP_MAP[op]!;
  return null;
}

// HTTP response completion still acknowledges the durable operation without putting it in compact JSON.
const durableResponseOperations = new WeakMap<object, string>();
const COMPACT_ACK_TOOLS = new Set(["send_to_instance", "delegate_task", "request_information", "report_result", "broadcast"]);

export async function dispatchAgentOperation(
  ctx: AgentEndpointContext, instance: string, op: string, args: Record<string, unknown>,
  trustedOperationId?: string, callerCurrent?: () => boolean,
): Promise<unknown> {
  const run = () => dispatchOwnedAgentOperation(ctx, instance, op, args, trustedOperationId, callerCurrent);
  return ctx.requestContextPendingWork ? ctx.requestContextPendingWork.run(instance, run) : run();
}

async function dispatchOwnedAgentOperation(
  ctx: AgentEndpointContext,
  instance: string,
  op: string,
  args: Record<string, unknown>,
  trustedOperationId?: string,
  callerCurrent?: () => boolean,
): Promise<unknown> {
  if (trustedOperationId !== undefined && !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(trustedOperationId)) throw Error("Invalid internal operation identity");
  // Sink 3 of 3, before any branch below: the early-returning ops are as much
  // a tool call as the mapped ones. Enforce policy for the token-resolved identity
  // here; this does not isolate hostile shell processes sharing that identity.
  const requestedTool = toolForAgentOp(op);
  if (requestedTool) {
    if (ctx.classicContactRestricted?.(instance) && !CLASSIC_RESTRICTED_TOOLS.includes(requestedTool)) {
      throw new ToolNotPermittedError("This Classic room is restricted. This tool is not in its room tool allowance.");
    }
    if (isCanvasWorkerTool(requestedTool)) {                                    // #2799: removed
      throw new ToolNotPermittedError(CANVAS_WORKER_EXPERIMENTAL_MESSAGE);
    }
    // M-5913: a sub-topic creates no agents from its shell either, whatever its tool set.
    const subTopicRefusal = subTopicToolRefusal(ctx.fleetConfig?.instances[instance], requestedTool);
    if (subTopicRefusal) throw new ToolNotPermittedError(subTopicRefusal);
    const profile = resolveToolSet(ctx.fleetConfig?.instances[instance], instance);
    if (!mayUseTool(profile, requestedTool)) {
      ctx.logger.warn(
        { sink: "agent-endpoint", instance, profile, tool: requestedTool, enforced: true },
        "tool-permissions: refused",
      );
      throw new ToolNotPermittedError(toolRefusedMessage(profile, requestedTool));
    }
    // The person's dashboard switches, on top of the profile (dashboard-permissions.ts).
    // Its own switches, else the defaults' — a ClassicBot identity included (#2391 review).
    const switchedOff = dashboardRefusalIn(ctx.fleetConfig, instance, requestedTool);
    if (switchedOff) {
      ctx.logger.warn({ sink: "agent-endpoint", instance, profile, tool: requestedTool, enforced: true, dashboard: true }, "tool-permissions: refused");
      throw new ToolNotPermittedError(switchedOff);
    }
    // M-4283 (H1): a Hub answer turn's floor, policy or not.
    const floor = ctx.hubTurnFloor?.(instance, requestedTool, args);
    if (floor) throw new ToolNotPermittedError(floor);
  }

  if(ctx.requestContextPolicy&&!ctx.requestContextCallAdmission){
    // A disk-token HTTP caller proves an instance, not a CLI turn. Never consult the latest pane context.
    if(!callerCurrent)throw Error("Request-context caller fence unavailable");
    ctx=(await import("./native-agent-admission.js")).nativeAgentAdmissionContext(ctx,{instance,current:callerCurrent,taskAllowed:()=>true,notCoveredReason:"unbound-input",operation:{tool:requestedTool??op,args}});
  }
  if(ctx.requestContextPolicy)requireRequestContextPolicy(ctx,instance,requestedTool??op,args);

  // HTTP/CLI agents do not pass through mcp-server.ts, so assign the same
  // durable-operation identity at this ingress before invoking an outbound
  // handler. Compact communication replies expose delivery IDs; the operation ID
  // remains internal for response completion and is exposed with detail.
  const operationId = requestedTool && DURABLE_HTTP_TOOLS.has(requestedTool)
    ? trustedOperationId ?? randomUUID()
    : undefined;

  // Schedule CRUD
  if (op.startsWith("schedule-")) {
    const subOp = op.replace("schedule-", "");
    return ctx.handleScheduleCrudHttp(instance, subOp, args);
  }

  // Decision CRUD
  if (op.startsWith("decision-")) {
    const subOp = op === "decision-create" ? "post" : op.replace("decision-", "");
    return ctx.handleDecisionCrudHttp(instance, subOp, args);
  }

  // Task board
  if (op === "task") {
    return ctx.handleTaskCrudHttp(instance, args);
  }

  // AI subscription usage — same snapshot and cache as /usage and the web panel.
  // Compact by default, with the legacy full response available through --detail.
  if (op === "usage") {
    const { getUsageSnapshot, formatUsageSummary } = await import("./usage/usage-api.js");
    const payload = await getUsageSnapshot(
      args.force === true || args.force === "true",
      ctx.getActiveUsageProviderIds?.(),
    );
    if (args.detail === true) return { formatted: formatUsageSummary(payload), ...payload };
    const { agentUsage } = await import("./usage/agent-output.js");
    return agentUsage(payload);
  }

  // Display name / description
  if (op === "rename") {
    return ctx.handleSetDisplayNameHttp(instance, args.name as string ?? args.display_name as string ?? "");
  }
  if (op === "set-description") {
    return ctx.handleSetDescriptionHttp(instance, args.description as string ?? "");
  }
  if (op === "emojis") {
    return ctx.handleListEmojisHttp(instance, args.refresh === true || args.refresh === "true", args);
  }
  if (op === "persona-emoji") {
    return ctx.handleSetPersonaEmojiHttp(instance, args);
  }
  // #1629: agend-agent theme get|set|clear|asset|reset — the caller's own theme only (the token's instance).
  if (op === "theme-get") return ctx.handleWebThemeHttp(instance, "get_web_theme", {});
  if (op === "theme-set" || op === "theme-clear") return ctx.handleWebThemeHttp(instance, "set_web_theme", args);
  if (op === "theme-asset") return ctx.handleWebThemeHttp(instance, "set_web_theme_asset", args);
  if (op === "theme-reset") return ctx.handleWebThemeHttp(instance, "reset_web_theme", {});
  if (op === "appearance-get") return ctx.handleWebThemeHttp(instance, "get_web_appearance", {});
  if (op === "appearance-preview") return ctx.handleWebThemeHttp(instance, "preview_web_appearance", args);
  if (op === "widget-set") return ctx.handleWebThemeHttp(instance, "set_web_widget", args);
  if (op === "widget-remove") return ctx.handleWebThemeHttp(instance, "remove_web_widget", args);
  if (op === "ambient-set") return ctx.handleWebThemeHttp(instance, "set_web_ambient", args);
  if (op === "ambient-clear") return ctx.handleWebThemeHttp(instance, "clear_web_ambient", args);
  // #2578: agend-agent office view|set — the token's instance's own character.
  if (op === "office-view") return ctx.handleWebThemeHttp(instance, "office_view", args);
  if (op === "office-set") return ctx.handleWebThemeHttp(instance, "office_set", args);
  // #4657: agend-agent scene actions|act — the person's own Test Room scene, in a turn that person started there.
  if (op === "scene-actions") return ctx.handleWebThemeHttp(instance, "scene_actions", args);
  if (op === "scene-act") return ctx.handleWebThemeHttp(instance, "scene_act", args);
  // #2692: agend-agent office packs|pack-check|pack-upload|pack-delete|pack-restore|style — the skin packs; check and
  // upload carry parts of bytes the CLI read (never a path).
  const packOps: Readonly<Record<string, string>> = { "office-packs": "office_pack_list", "office-pack-check": "office_pack_check", "office-pack-upload": "office_pack_upload",
    "office-pack-delete": "office_pack_delete", "office-pack-restore": "office_pack_restore", "office-style": "office_set_style" };
  if (Object.hasOwn(packOps, op)) return ctx.handleWebThemeHttp(instance, packOps[op]!, args);
  if (op === "emoji-preview") {
    return ctx.handlePreviewEmojisHttp(instance, args);
  }
  if (op === "stickers") {
    return ctx.handleListStickersHttp(instance, args);
  }
  if (op === "sticker-preview") {
    return ctx.handlePreviewStickersHttp(instance, args);
  }

  // Map CLI op to internal tool name
  const tool = OP_MAP[op];
  if (!tool) {
    // 200 with an error body reads as success to anything checking the status,
    // and an unknown op is the caller's mistake.
    throw new UnknownAgentOpError(`Unknown op: ${op}`);
  }

  // Channel tools (reply, react, edit, download)
  const channelTools = new Set(["reply", "react", "edit_message", "download_attachment"]);
  if (channelTools.has(tool)) {
    // #2305: a reaction to a web chat message is the web chat's own (as on the MCP path): never an adapter's.
    const reactId = tool === "react" ? (args as Record<string, unknown>).message_id : undefined;
    if (typeof reactId === "string" && isDirectHubQuestion(reactId)) {
      const boot = ctx.getDaemonBootId?.(instance);
      if (!boot) return { error: "Hub answer unavailable" };
      const outcome = await ctx.hubReact?.({ correlationId: reactId, caller: instance,
        emoji: typeof args.emoji === "string" ? args.emoji : "",
        callerCurrent: () => ctx.getDaemonBootId?.(instance) === boot && (callerCurrent?.() ?? true) });
      return outcome?.ok ? "ok" : { error: outcome?.message ?? "That message_id is not your Hub question." };
    }
    if (!ctx.classicContactRestricted?.(instance) && typeof reactId === "string" && isWebMessageId(reactId)) {
      return (async (): Promise<unknown> => {
        if (!ctx.reactToWebMessage) return { error: "react: the web chat is not available" };
        const r = await ctx.reactToWebMessage(instance, reactId, (args as Record<string, unknown>).emoji);
        return r.ok ? "ok" : { error: r.error };
      })();
    }
    return (async (): Promise<unknown> => {
      if (tool === "reply" && !replyPreviews((args as Record<string, unknown>).previews)) return { error: "reply: invalid previews" };
      const restricted = ctx.restrictedClassicRouting?.(instance);
      const boot = restricted ? ctx.getDaemonBootId?.(instance) : undefined;
      if (restricted && Array.isArray(args.previews) && args.previews.length) return { error: "File previews are not available in restricted rooms" };
      const restrictedExtras = restricted ? {
        prepareFiles: (paths: readonly string[]) => ctx.prepareContactFiles?.(instance, paths) ?? Promise.reject(Error("Restricted file broker is unavailable")),
        downloadAttachment: (id: string) => ctx.downloadRoomAttachment?.(instance, id) ?? Promise.reject(Error("Restricted attachment broker is unavailable")),
        beforeSend: () => {
          const current = ctx.restrictedClassicRouting?.(instance);
          if (!current || current.adapterId !== restricted.adapterId || current.chatId !== restricted.chatId || current.threadId !== restricted.threadId
            || ctx.getDaemonBootId?.(instance) !== boot) throw Error("Restricted room route changed before delivery");
        },
      } : ctx.fleetConfig?.instances[instance]?.workspace_read_only ? {
        prepareFiles: async (paths: readonly string[]) => {
          if (!paths.length) return;
          const lease = await ctx.prepareContactFiles?.(instance, paths);
          if (!lease) throw Error("read_only_unavailable");
          return lease;
        },
      } : {};
      // Hub input deliberately has no chat address. Only an explicit, already-authorized
      // reply can use the dashboard sink. A previous channel binding may be stale.
      const web = tool === "reply" && !restricted ? ctx.captureWebOnlyReply?.(instance) : undefined;
      if (subTopicOf(ctx.fleetConfig?.instances[instance])?.room && (!web ||
          ctx.classicContactRestricted?.(instance) && [args.files, args.previews].some(value => Array.isArray(value) && value.length))) {
        return { error: "Room sub-topics support text replies only" };
      }
      const previewDelivered = tool === "reply" && !web ? ctx.captureReplyPreview?.(instance, args) : undefined;
      const persisted = web ? null : readPersistedReplyContext(ctx.dataDir, instance);
      const configuredThreadId = ctx.fleetConfig?.instances[instance]?.topic_id != null
        ? String(ctx.fleetConfig.instances[instance].topic_id)
        : undefined;
      const configuredChatId = ctx.getGroupIdForInstance?.(instance) ?? (ctx.fleetConfig?.channel?.group_id
        ? String(ctx.fleetConfig.channel.group_id)
        : "");
      const classicChannelId = ctx.classicChannels?.getChannelIdByInstance?.(instance);
      const chatId = web ? "web" : restricted?.chatId ?? classicChannelId ?? persisted?.chatId ?? configuredChatId;
      const threadId = web ? undefined : restricted ? restricted.threadId : classicChannelId ? undefined : (persisted?.threadId ?? configuredThreadId);
      if (tool !== "download_attachment" && !chatId) {
        return { error: "No active chat context — awaiting inbound message" };
      }
      const fullArgs = { ...args, chat_id: chatId, ...(threadId ? { thread_id: threadId } : {}) };
      if (web || (restricted && !threadId)) delete (fullArgs as Record<string, unknown>).thread_id;
      const adapter = web ? web.adapter : restricted ? ctx.adapters?.get(restricted.adapterId) ?? ctx.getAdapterForInstance?.(instance)
        : (persisted?.adapterId ? ctx.adapters?.get(persisted.adapterId) : undefined) ?? ctx.getAdapterForInstance?.(instance) ?? ctx.adapter!;
      if (!adapter || restricted && adapter.id !== restricted.adapterId) return { error: "Restricted room adapter is unavailable" };

      // #1266: this path has no clickable buttons — they are checked as on the MCP path, then offered as text.
      if (tool === "reply") {
        const replyArgs = fullArgs as Record<string, unknown>;
        const buttons = parseReplyButtons(replyArgs.buttons, replyArgs);
        if (buttons && "error" in buttons) return { error: `reply: ${buttons.error}` };
        // #1823: this path cannot show a poll (its votes and results live in the fleet's reply-button store).
        if (replyArgs.poll !== undefined && replyArgs.poll !== null) return { error: "reply: a poll cannot be sent from here; send the question without poll" };
        if (buttons) { replyArgs.text = `${String(replyArgs.text)}\n\n${replyButtonsFallbackText(buttons.buttons)}`; delete replyArgs.buttons; }
      }
      // The same pre-check as the MCP path, before anything is sent: a sticker this channel cannot send
      // (another server's, an id that is not Telegram's) is the reply's error, not a reply without it.
      if (tool === "reply" && ctx.replyStickerProblem) {
        const problem = await ctx.replyStickerProblem(adapter, fullArgs, threadId, persisted?.adapterId);
        if (problem) return { error: problem };
      }

      return new Promise((resolve) => {
        // Reply dedup, same ledger as the MCP path. The HTTP variant of the race:
        // the agent's shell tool kills a slow `agend-agent reply` (the adapter send
        // is waiting out a rate limit and will succeed), the agent re-runs it, and
        // the channel shows the reply twice.
        const ticket = tool === "reply"
          ? ctx.replyDeduper?.begin(
            instance,
            replyDedupText(args as Record<string, unknown>),
            Array.isArray((args as Record<string, unknown>).files) ? (args as Record<string, unknown>).files as string[] : [],
          )
          : undefined;
        if (ticket?.duplicate) {
          ticket.subscribe((result, error) => resolve(error ? { error } : tool==="reply"?withHubRoomReplyWarning(result,()=>ctx.hubRoomReplyWarning?.(instance)):result));
          return;
        }

        const handled = routeToolCall(adapter, tool, fullArgs, threadId, (result, error) => {
          if (ticket && !ticket.duplicate) ticket.complete(result, error);
          // A successful reply retires the instance's cancel button — mirroring the
          // MCP path (handleOutboundFromInstance). HTTP agents (e.g. Antigravity,
          // which replies via POST /agent instead of an MCP tool call) never hit
          // that path, so without this their cancel button would never clear.
          if (!error && tool === "reply") {
            if (web) web.delivered(fullArgs, result);
            else { ctx.clearCancelButton?.(instance); previewDelivered?.(result); }
          }
          resolve(error ? { error } : tool==="reply"?withHubRoomReplyWarning(result,()=>ctx.hubRoomReplyWarning?.(instance)):result);
        }, restrictedExtras);
        if (!handled) {
          if (ticket && !ticket.duplicate) ticket.complete(null, "unhandled");
          resolve({ error: `Unhandled channel tool: ${tool}` });
        }
      });
    })();
  }

  // Fleet tools (outbound handlers)
  const handler = outboundHandlers.get(tool);
  if (!handler) {
    return { error: `No handler for tool: ${tool}` };
  }

  return new Promise((resolve) => {
    let settled = false;
    const respond = (result: unknown, error?: string) => {
      if (settled) return;
      settled = true;
      const response = error ? { error } : result;
      if (!operationId) {
        resolve(response);
      } else if (response && typeof response === "object" && !Array.isArray(response)) {
        const ack = response as Record<string, unknown>;
        // Only a positive acceptance is compact. An error/unknown result can follow admission
        // (for example, an activity logger throws), so the caller still needs its exact selector.
        const accepted = !error && !ack.error && ack.queued === true
          && (ack.sent === true || typeof ack.sent === "number" && ack.sent > 0);
        if (COMPACT_ACK_TOOLS.has(tool) && args.detail !== true && accepted) {
          durableResponseOperations.set(response, operationId);
          resolve(response);
        } else resolve({ ...(response as Record<string, unknown>), operation_id: operationId });
      } else {
        resolve({ result: response, operation_id: operationId });
      }
    };
    const returned = handler(ctx, args, respond, {
      instanceName: instance,
      ...(ctx.requestContextCallAdmission?{requestContextAdmission:ctx.requestContextCallAdmission}:{}),
      requestId: undefined,
      fleetRequestId: undefined,
      senderSessionName: undefined,
      ...(callerCurrent ? {callerCurrent} : {}),
      ...(tool === "hub_owner_note" ? { sourceDaemonBootId: ctx.getDaemonBootId?.(instance), hubCorrelation: ctx.ownerNoteTurn?.(instance) } : {}),
      ...(operationId ? { operationId, sourceDaemonBootId: ctx.getDaemonBootId?.(instance) } : {}),
    });
    void Promise.resolve(returned).catch(err => respond(null, (err as Error).message));
  });
}
