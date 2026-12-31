import { creatorGrant, pinCreator } from "./instance-provenance.js";
import {RequestContextPolicyError,requireRequestContextPolicy,type RequestContextPolicyPort} from "./request-context-policy.js";
import { redactForAgent } from "./settings-redaction.js";
import { ROOM_HISTORY_AGENT_NOTE } from "./hub/room-history-model.js";
import { ProposeContactChangeArgs, ContactStateArgs, contactProposalRefusal } from "./contact-change-proposals.js";
import { compactDeliveryStatus, compactSendAck } from "./tool-receipt-output.js";
import { ContactHeldError } from "./contact-auth-service.js";
import type { RequestContextCallAdmission } from "./request-context-call.js";
import { KNOWN_BACKENDS, validateFleetConfig, type ValidationResult } from "./config-validator.js";
import { resolve as pathResolve, isAbsolute } from "node:path";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";
import type { FleetConfig, InstanceConfig } from "./types.js";
import type { ChannelAdapter } from "./channel/types.js";
import type { InstanceClient } from "./channel/ipc-bridge.js";
import type { Logger } from "./logger.js";
import type { RoutingEngine } from "./routing-engine.js";
import type { InstanceLifecycle, LifecycleCreateArgs } from "./instance-lifecycle.js";
import { WAKE_UNSUPERVISED_ERROR } from "./instance-lifecycle.js";
import { isNativePaneInstance, isWindowsInstance, WINDOWS_CONFIG_REFUSED, WINDOWS_CREATE_REFUSED, WINDOWS_TOOL_SET_REFUSED } from "./native-instance-registry.js";
import type { EventLog } from "./event-log.js";
import { deliveryContentDigest, deliveryStatusSelector, type DeliveryStatusPage, type DeliveryStatusSelector } from "./delivery-outbox.js";
import type { z } from "zod";
import { GENERAL_PAUSE_ERROR, isGeneralInstance } from "./general-instance.js";
import { resolveToolSet, toolSetGrantRefusal } from "./tool-permissions.js";
import { DEFAULT_MAX_CROSS_INSTANCE_MESSAGE_BYTES, DEFAULT_LIST_INSTANCES_OUTPUT_BUDGET, MAX_INSTANCE_LOG_LINES, getEffectiveInstanceDefaults, primaryChannel } from "./config.js";
import { t } from "./locale.js";
import type { InteractionSnapshot } from "./backend/types.js";
import { presentationState, interactionSummary } from "./interaction-observation.js";
import { truncatePreview } from "./channel/markdown-chunk.js";
import { crossInstanceVisibility, hideInternalMessageIds, senderTopicNotice, targetTopicNotice } from "./cross-instance-notice.js";
import { instanceSupportsSteer } from "./steer-capability.js";
import { assignDisplayLabels, displayInstanceName, readStatuslineModel } from "./topic-commands.js";
import { CHAT_PROFILE_LOGIN_BACKENDS, credentialProfileSignIn, credentialSwitchCarriesConversation, credentialSwitchStartsFresh, instanceCredentialProfile } from "./backend/credential-profile.js";
import type { CarryResult } from "./backend/claude-carry.js";
import { kiroEngineCandidates, kiroEngineStatus } from "./kiro-engine-status.js";
import { noPlaceMarkers, placeRef, renderPlaceRefs, stripPlaceRefs, webRoute } from "./topic-link.js";
import {
  formatCrossInstanceInboundMessage, type AgentMode,
  MAX_ASSEMBLED_CROSS_INSTANCE_MESSAGE_BYTES,
} from "./cross-instance-envelope.js";
import {
  BroadcastArgs,
  CreateInstanceArgs,
  CreateTeamArgs,
  DelegateTaskArgs,
  DeleteInstanceArgs,
  DeleteTeamArgs,
  DeployTemplateArgs,
  DescribeInstanceArgs,
  ListDeploymentsArgs,
  ListInstancesArgs,
  ListTeamsArgs,
  ReplaceInstanceArgs,
  HubSetIntroArgs, HubRoomListArgs, HubRoomHistoryArgs, HubRoomPostArgs, HubRoomMembersArgs, HubPeopleSearchArgs,
  HubOwnerNoteArgs,
  ReportResultArgs,
  DeliveryStatusArgs,
  RequestInformationArgs,
  RestartInstanceArgs,
  SendToAssistantArgs, SendToInstanceArgs,
  PauseInstanceArgs,
  WakeInstanceArgs,
  StopInstanceArgs,
  GetFleetStatusArgs,
  GetInstanceLogsArgs,
  GetEffortArgs,
  ProposeUpdateArgs,
  ClosePollArgs,
  ProposeSubTopicArgs,
  KiroEngineStatusArgs,
  MigrateKiroInstanceArgs,
  ReconcileKiroInstanceArgs,
  GetUsageArgs,
  GetCacheReportArgs,
  GetUsageReportArgs,
  GetWebSettingsArgs,
  QuickRepliesArgs,
  SetWebSettingsArgs,
  ListModelsArgs,
  GetFleetConfigArgs,
  UpdateInstanceConfigArgs,
  UpdateFleetDefaultsArgs,
  StartInstanceArgs,
  TeardownDeploymentArgs,
  UpdateTeamArgs,
  validateArgs,
} from "./outbound-schemas.js";
import type { CrossInstanceRecord } from "./search/search-docs.js";
import { HUB_REPORT_TARGET, HUB_ANSWER_UNKNOWN, parseHubReportExtras, type HubReportExtras, type HubReportOutcome } from "./hub-report-target.js";

/** M-3660: why and until when — naming the Hub question whose answer turn holds the restriction, when it is known. */
function hubContactRefusal(ctx: OutboundContext, agent: string): string {
  let question: string | null = null;
  try { question = ctx.hubContactQuestion?.(agent) ?? null; } catch { question = null; }
  return question ? t("hub.contactRefusedFor", question) : t("hub.contactRefused");
}

/** Shared context available to all outbound tool handlers. */
export interface OutboundContext {
  sendToAssistant?(instance: string, id: string, text: string, files: string[]): unknown;
  requestContextPolicy?:RequestContextPolicyPort;
  requestContextRelay?:import("./request-context-relay.js").RequestContextRelayPort;
  requestDeliveryView?(deliveryId:string):{view:import("./request-context-view.js").RequestProvenanceView;body:string}|null;
  readonly requestContextCallAdmission?:RequestContextCallAdmission;
  requestContactChange?(requester: string, raw: unknown, callerCurrent: () => boolean): Promise<{ status: string }>;
  /** M-3693: contact_state's read-only view (see contact-state-view.ts). */
  contactState?(agent?: string): unknown;
  /** M-3716: the calling agent's own held requests (delivery_status { held_requests: true }). */
  ownContactRequests?(agent: string): unknown;
  readonly dataDir: string;
  hubContactRestricted?(agent: string): boolean;
  /** M-4283 (H1): the refusal for a call a Hub answer turn may never make, policy or not; null lets it through. */
  hubTurnFloor?(agent: string, tool: string, args: Record<string, unknown>): string | null;
  /** M-3660: the Hub question whose answer turn holds the restriction (its correlation id), for the refusal's text. */
  hubContactQuestion?(agent: string): string | null;
  classicContactRestricted?(instance: string): boolean;
  prepareContactFiles?(instance: string, paths: readonly string[]): Promise<import("./contact-auth-files.js").ContactFileLease | undefined>;
  restrictedClassicRouting?(instance: string): { adapterId: string; chatId: string; threadId?: string } | undefined;
  downloadRoomAttachment?(instance: string, fileId: string): Promise<string>;
  readonly fleetConfig: FleetConfig | null;
  readonly adapter: ChannelAdapter | null;
  readonly adapters?: Map<string, ChannelAdapter>;
  readonly logger: Logger;
  readonly routing: RoutingEngine;
  readonly instanceIpcClients: Map<string, InstanceClient>;
  readonly lifecycle: InstanceLifecycle;
  readonly sessionRegistry: Map<string, string>;
  readonly eventLog: EventLog | null;
  readonly classicChannels: {
    getAll(): {
      instanceName: string;
      name: string;
      backend?: string;
      model?: string;
      displayName?: string;
      description?: string;
      channelId: string;
      adapterId?: string;
    }[];
    getChannelIdByInstance?(name: string): string | undefined;
    getBackendByInstance?(name: string, fleetDefault?: string): string;
    getModel?(channelId: string, adapterId?: string, fleetDefault?: string, fleetBackend?: string): string | undefined;
  } | null;
  lastActivityMs(name: string): number;
  /** M-3674: the last turn another agent started for `name` (a message from another instance it took up), ISO or null. */
  lastAgentTurnOf?(name: string): string | null;
  startInstance(name: string, config: InstanceConfig, topicMode: boolean, kind?: "fleet-topic" | "classic", resumePaused?: boolean): Promise<void>;
  /** #2942: a Windows create an agent asked for — held as a pending settings change for a fleet admin's General card (M-4326: General's own applies at once). */
  requestWindowsCreate?(requester: string, rawArgs: Record<string, unknown>): Promise<WindowsRequestView>;
  /** #2942: a Windows agent's settings (display_name, description, model) an agent asked to change — held the same way (M-4326: General's own applies at once, tool_set included). */
  requestWindowsConfig?(requester: string, name: string, patch: Record<string, unknown>): Promise<WindowsRequestView>;
  /** M-2297: the fleet's stop (lifecycle transition; a native pane closed, never detached). Throws when it cannot. */
  stopInstance(name: string): Promise<{ backgroundWorkEnded: boolean }>;
  stopInstanceByPerson(name: string): Promise<{ backgroundWorkEnded: boolean }>;
  /** #3715: a ClassicBot room's account (backend_options.<cli>.credential_profile), written and relaunched as Settings does. */
  switchClassicRoomProfile?(name: string, backendOptions: unknown): Promise<
    { ok: true; channel: string; backend: string; profile: string | null; changed: boolean } | { ok: false; error: string; loginCommand?: string }>;
  /** The profile an instance was launched on (a ClassicBot room: its running daemon's), null for the shared login. */
  credentialProfileOf?(name: string, backend: string): string | null;
  /** M-3943: the account an agent signs in with — a profile name, "default", "invalid", or null when its backend has none. */
  credentialProfileLabel?(name: string, backend?: string): string | null;
  restartSingleInstance(name: string, opts?: { freshStart?: boolean; explicit?: boolean; carry?: { backend: string; from: string | null; to: string | null; result?: CarryResult | null }; antigravitySwitch?: { from: string | null; to: string | null } }): Promise<void>;
  /** M-4314: an agent paused for a sign-in it no longer uses becomes an ordinary pause (its Needs you item clears). */
  liftSignInPauseAfterLoginChange?(name: string, opts?: { force?: boolean }): boolean;
  /** M-5856: rolling 1h/24h external-address usage counts on the Hub's own computer (null when no Hub is mounted). */
  hubExternalUsage?(): import("./hub/device-gate/external-usage.js").ExternalUsageReport | null;
  /** Phase 2b: an operator wake that respects the warm hard cap (FleetManager.explicitWake). */
  explicitWake?(name: string, timeoutMs?: number, retryStoppedSession?: boolean): Promise<void>;
  connectIpcToInstance(name: string): Promise<void>;
  /** FleetManager facade that wakes paused instances before delivery. */
  deliverToInstance?(
    instanceName: string,
    payload: Record<string, unknown>,
    options?: OutboundDeliveryOptions,
  ): Promise<void | boolean>;
  /** Connected, caller-scoped room operations; tool arguments never select an agent. */
  hubPolicyTool?(agent: string, operation: "read" | "offer", args: Record<string, unknown>, current: () => boolean): Promise<unknown>;
  hubSetIntro?(caller: import("./hub/member/room-post.js").RoomCaller,text:string,operationId:string):Promise<import("./hub/agent-intro-model.js").HubAgentIntroResult|import("./hub/member/room-post.js").ShareLapsed>;
  hubRoomToolsAvailable?(): boolean;
  hubRoomList?(caller: import("./hub/member/room-post.js").RoomCaller): Promise<import("./hub/member/room-post.js").RoomListResult>;
  hubRoomHistory?(caller:import("./hub/member/room-post.js").RoomCaller,room:string,options?:import("./hub/room-history-model.js").RoomHistoryOptions):Promise<import("./hub/room-history-model.js").HubRoomHistoryResult|import("./hub/member/room-post.js").ShareLapsed>;
  hubRoomMembers?(caller: import("./hub/member/room-post.js").RoomCaller, room:string,options?:import("./hub/room-members-model.js").RoomMemberOptions): Promise<import("./hub/types.js").HubRoomMembersResult|import("./hub/member/room-post.js").ShareLapsed>;
  hubPeopleSearch?(caller: import("./hub/member/room-post.js").RoomCaller, q:string): Promise<import("./hub/types.js").HubPeopleSearchResult|import("./hub/member/room-post.js").ShareLapsed>;
  hubRoomPost?(caller: import("./hub/member/room-post.js").RoomCaller, value: {room:string;text:string;operationId:string;receiptId?:string;files?:string[]}): Promise<import("./hub/member/room-post.js").RoomPostResult>;
  /** Existing one-to-one/room answer hook; null keeps ordinary routing. */
  hubReport?(input: { correlationId: string; caller: string; text: string; callerCurrent(): boolean; requestScope?:import("./request-hub-output.js").RequestHubOutputScope; extras?: HubReportExtras }): Promise<HubReportOutcome> | null;
  /** Persist a cross-instance action before its MCP call is acknowledged. */
  captureRoomTurn?(source: string): import("./room-contact-turns.js").RoomFence | undefined;
  admitDurableDelivery?(input: {
    roomTurn?: import("./room-contact-turns.js").RoomFence;
    operationId: string;
    sourceDaemonBootId?: string;
    sourceInstance: string;
    targetInstance: string;
    targetSession?: string;
    kind: string;
    correlationId: string;
    correlationExplicit?: boolean;
    payload: Record<string, unknown>;
    forwards?: readonly string[];
    requestedKind?: string;
  }): { deliveryId: string; state: string; duplicate: boolean; kind?: string };
  /** Read-only status query scoped to a server-authenticated source/target. */
  hasOpenReplyObligation?(owner: string, requester: string, correlationId: string): boolean;
  queryDurableDeliveryStatus?(callerInstance: string, selector: DeliveryStatusSelector): DeliveryStatusPage;
  /** #1335: True when the delivery_id was pruned AND the caller is the source or target. */
  wasDeliveryIdPrunedForCaller?(deliveryId: string, callerInstance: string): boolean;
  /** Current Daemon generation for authenticated HTTP/CLI ingress. */
  ownerNoteTurn?(agent: string): string | undefined;
  queueHubOwnerNote?(agent: string, boot: string, correlation: string, text: string): { queued: true; replaced: boolean } | undefined;
  getDaemonBootId?(instanceName: string): string | undefined;
  /** True for the bounded stop/spawn window of an already planned replacement. */
  isInstanceRestarting?(instanceName: string): boolean;
  /** True while an earlier idle-gated delivery still owns this target's FIFO tail. */
  hasPendingIdleGatedDelivery?(instanceName: string): boolean;
  /** The running launch's own steer capability (CliBackend.supportsSteer, #1405); undefined when it has none to give. */
  instanceLaunchSupportsSteer?(instanceName: string): boolean | undefined;
  /** The instance runs over ACP (#3731): `steer: true` interjects or interrupts its running turn instead of joining the queue behind earlier sends. */
  instanceRunsAcp?(instanceName: string): boolean;
  /** How an interruption from `meta`'s sender would go on an ACP instance (#3731 review must-fix 3: cancels only the sender's own turn). */
  acpSteerMode?(instanceName: string, meta?: Record<string, string>, admin?: boolean): "add" | "interrupt" | "idle" | "held" | "held_unverified" | undefined;
  saveFleetConfig(): void;
  queueMirrorMessage?(text: string): void;
  /** M-4293: the target's sign-in ended (Claude's own record): why its messages wait, naming the login; else null. */
  signInLostHold?(instanceName: string): string | null;
  /** #2293: a cross-instance message to index for the dashboard's search (sender → target; never forwards or paths). */
  indexCrossInstance?(record: CrossInstanceRecord): void;
  getAdapterForInstance?(name: string): ChannelAdapter | null;
  /** #1990: a message for the group that owns `instanceName`'s topic, its place tokens rendered (links). */
  renderPlacesFor?(instanceName: string, text: string, opts?: import("./channel/types.js").SendOpts): { text: string; opts?: import("./channel/types.js").SendOpts };
  getChannelConfig?(adapterId?: string): import("./types.js").ChannelConfig | undefined;
  getGroupIdForInstance?(name: string): string;
  getWorldForInstance?(name: string): { id: string; adapter: ChannelAdapter } | undefined;
  /** Post a notice into an instance's own topic (used to report failed deliveries). */
  notifyInstanceTopic?(instanceName: string, text: string): void;
  sendCancelButton?(instanceName: string, correlationId?: string): Promise<void>;
  /** Push a web UI event; a "message" is recorded in the instance's web chat history (#1565). */
  emitSseEvent?(event: string, data: unknown): void;
  clearCancelButton?(instanceName: string): void;
  clearCancelButtonByCorrelation?(correlationId: string): void;
  getInstanceInteraction?(name: string): InteractionSnapshot | null;
  getInstanceExecutionState?(name: string): "idle" | "working" | "stuck" | "paused" | null;
  /** Subscription provider IDs used by running or paused fleet/Classic instances. */
  getActiveUsageProviderIds?(): ReadonlySet<string>;
  /** #2056: Settings → Web appearance for the user (web-settings-tools.ts). */
  webSettings?: import("./web-settings-tools.js").WebSettingsTools;
  /** #2001: the cache report as last worked out (CacheService.published) — never a transcript read. */
  cacheReportPublished?(window: string): Promise<import("./cache-service.js").CacheReport>;
  /** #2122: the usage report; `only`: just that instance (an ordinary caller's own row). */
  usageReport?(params: { range: import("./usage-report.js").UsageRange; group: import("./usage-report.js").UsageGroup; only?: string }): Promise<import("./usage-report.js").UsageReport>;
  /** Effective process state used to annotate cross-instance delivery results. */
  getInstanceStatus?(name: string): "running" | "paused" | "stopped" | "crashed";
  /** #1808: whether `backend` takes this model name (the rule /backend applies too); `choices`: what it offers. */
  backendModelVerdict?(instanceName: string, backend: string, model: string, opts?: { provider: string | null }): { ok: true } | { ok: false; choices: string[] };
  /** #1808: `/effort`'s levels on a backend this instance may move to, for the model that will run there; empty: none. */
  backendEffortLevels?(instanceName: string, backend: string, model: string | null): string[];
  modelObservationForInstance?(name: string): import("./claude-model-observation.js").ModelObservation | null;
  resolveInstanceModel?(name: string): {
    model: string;
    source: "instance" | "fleet-default" | "classic" | "cli-default" | "unresolved";
    display: string;
    reason?: string;
  };
  listModelCatalog?(opts: { backend?: string; instanceName?: string }): Promise<import("./fleet-manager.js").ModelCatalog>;
}

interface OutboundDeliveryOptions {
  isCrossInstance?: boolean;
  waitForIdle?: boolean;
  idleTimeoutMs?: number;
}

/** Metadata extracted from the raw outbound message. */
export interface OutboundMeta {
  instanceName: string;
  requestId: number | undefined;
  fleetRequestId: string | undefined;
  senderSessionName: string | undefined;
  operationId?: string;
  hubCorrelation?: string;
  sourceDaemonBootId?: string;
  callerCurrent?: () => boolean;
  /** Server-owned original admission, never tool args, a human authority field or a late current-turn query. */
  requestContextAdmission?: RequestContextCallAdmission;
  /** report_result's Hub-only fields (files, buttons, poll), already validated for the agend-hub target. */
  hubExtras?: HubReportExtras;
}

type Respond = (result: unknown, error?: string) => void;
type Handler = (ctx: OutboundContext, args: Record<string, unknown>, respond: Respond, meta: OutboundMeta) => Promise<void> | void;

const HOME_DIR = homedir();

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kib = bytes / 1024;
  return `${Number.isInteger(kib) ? kib : kib.toFixed(1)} KiB`;
}

/** Hard rejects must happen while the originating MCP request can still fail. */
function rejectOversizedCrossInstanceMessage(
  ctx: OutboundContext,
  message: string,
  respond: Respond,
): boolean {
  const limit = ctx.fleetConfig?.defaults?.max_cross_instance_message_bytes
    ?? DEFAULT_MAX_CROSS_INSTANCE_MESSAGE_BYTES;
  const actual = Buffer.byteLength(message, "utf8");
  if (actual <= limit) return false;
  respond(null, t("cross_instance.message_too_large", formatByteSize(actual), formatByteSize(limit)));
  return true;
}

function rejectOversizedCrossInstanceEnvelope(
  message: string,
  meta: Record<string, string>,
  respond: Respond,
  /** #1650: the reply marker differs by the receiver's mode — its own, or the longer of the two when targets are not known yet. */
  mode: AgentMode | "either" = "mcp",
): boolean {
  const size = (m: AgentMode) => Buffer.byteLength(formatCrossInstanceInboundMessage(message, meta, m), "utf8");
  const actual = mode === "either" ? Math.max(size("mcp"), size("cli")) : size(mode);
  if (actual <= MAX_ASSEMBLED_CROSS_INSTANCE_MESSAGE_BYTES) return false;
  respond(null, t(
    "cross_instance.envelope_too_large",
    formatByteSize(actual),
    formatByteSize(MAX_ASSEMBLED_CROSS_INSTANCE_MESSAGE_BYTES),
  ));
  return true;
}

/**
 * Sanitize an error for inclusion in outbound responses sent to agents.
 * Logs the full error server-side, then returns a redacted message that
 * drops the user's home directory and truncates length. Agents get enough
 * context to react without leaking host layout.
 */
function sanitizeError(err: unknown, ctx: OutboundContext, operation: string): string {
  const e = err instanceof Error ? err : new Error(String(err));
  ctx.logger.warn({ err: e, operation }, `${operation} failed`);
  let msg = e.message || String(err);
  if (HOME_DIR) msg = msg.split(HOME_DIR).join("~");
  if (msg.length > 300) msg = msg.slice(0, 297) + "...";
  return msg;
}

/**
 * Route through FleetManager when available so paused instances are woken.
 * The fallback keeps standalone handler harnesses/backward-compatible embedders
 * working; FleetManager always supplies the facade in production.
 */
async function deliverToInstance(
  ctx: OutboundContext,
  instanceName: string,
  payload: Record<string, unknown>,
  options?: OutboundDeliveryOptions,
): Promise<void> {
  if (ctx.deliverToInstance) {
    if (options) await ctx.deliverToInstance(instanceName, payload, options);
    else await ctx.deliverToInstance(instanceName, payload);
    return;
  }
  const ipc = ctx.instanceIpcClients.get(instanceName);
  if (!ipc) throw new Error(`Instance '${instanceName}' is not connected`);
  ipc.send(payload);
}

type TargetState = "running" | "paused" | "stopped" | "crashed";

/** Resolve state before delivery so a paused wake is visible to the sender. */
function targetState(ctx: OutboundContext, name: string): TargetState {
  const daemon = ctx.lifecycle.daemons.get(name) as {
    isCrashLoop?: boolean;
    isErrorState?: boolean;
  } | undefined;
  // A daemon can still have a live pid while its crash-loop guard has disabled
  // respawn. Surface that as crashed instead of promising a delivery that the
  // pane can never process.
  if (daemon?.isCrashLoop) return "crashed";
  if (ctx.getInstanceStatus) return ctx.getInstanceStatus(name);
  if (ctx.lifecycle.isPaused?.(name)) return "paused";
  if (daemon || ctx.instanceIpcClients.has(name)) return "running";
  return "stopped";
}

/**
 * #2327: the sender's warning about a recipient in an error state, naming only what is known. One detected error
 * pattern puts a daemon in that state, so it is "showed … and is waiting to recover" — "paused" only when the
 * recipient is actually paused, and never "repeated" (nothing counts occurrences).
 */
function recipientWarning(
  daemon: { isErrorState?: boolean; isCrashLoop?: boolean; errorStateCause?: string | null; lastErrorType?: string | null } | undefined,
  targetName: string,
  paused: boolean,
): string | undefined {
  if (!daemon?.isErrorState) return undefined;
  if (daemon.isCrashLoop) return t("delivery.target_crash", targetName);
  if (daemon.errorStateCause === "unsupervised") return t("delivery.target_unsupervised", targetName);
  if (daemon.errorStateCause === "tmux_recovering") return t("delivery.target_tmux", targetName);
  if (daemon.errorStateCause !== "error_detected") return undefined;
  const type = daemon.lastErrorType;
  const seen = t(type === "rate_limit" || type === "timeout" ? "delivery.seen_limit"
    : type === "quota" ? "delivery.seen_quota"
      : type === "auth_error" ? "delivery.seen_auth"
        : "delivery.seen_error");
  const warning = t(paused ? "delivery.target_paused_after" : "delivery.target_detected", targetName, seen);
  if (type === "stale_auth") return `${warning} ${t("inst.codex_stale_auth")}`;
  return type === "auth_error" ? `${warning} ${t("delivery.check_credentials")}` : warning;
}

/** Cross-instance delivery retries: same shape the scheduler already uses. */
const CROSS_INSTANCE_RETRY_DEFAULTS = { retries: 3, intervalMs: 30_000 } as const;
let crossInstanceRetry: { retries: number; intervalMs: number } = { ...CROSS_INSTANCE_RETRY_DEFAULTS };

/** Test seam: real retry intervals are 30s, far beyond a test's patience. */
export function setCrossInstanceRetryForTests(cfg: { retries: number; intervalMs: number } | null): void {
  crossInstanceRetry = cfg ?? { ...CROSS_INSTANCE_RETRY_DEFAULTS };
}

/**
 * Deliver a cross-instance message with retries, and make a final failure VISIBLE.
 *
 * This path used to be pure fire-and-forget: the handler answered
 * `{sent: true, queued: true}` and a later rejection went to `logger.warn` and
 * nowhere else. The sending agent believed it had delivered, the recipient never
 * got it, and no human was told — the last large hole under "instance messages
 * must not get lost". The failure window is real: `deliverWithIdleGate` throws
 * whenever the target's IPC has gone, which is exactly what happens while a target
 * is restarting or crash-looping.
 *
 * Retries reuse the scheduler's proven numbers (3 attempts, 30s apart). On final
 * failure we log at error, record it in the event log, and post to BOTH the
 * sender's and the target's topic so the agent that sent it and any watching human
 * both find out.
 */
async function deliverCrossInstanceWithRetry(
  ctx: OutboundContext,
  targetInstanceName: string,
  targetLabel: string,
  senderLabel: string,
  correlationId: string,
  payload: Record<string, unknown>,
  deliveryOptions?: OutboundDeliveryOptions,
): Promise<void> {
  const attempt = async (): Promise<Error | null> => {
    try {
      await deliverToInstance(ctx, targetInstanceName, payload, deliveryOptions);
      return null;
    } catch (err) {
      return err instanceof Error ? err : new Error(String(err));
    }
  };

  let lastError = await attempt();
  for (let i = 0; lastError && i < crossInstanceRetry.retries; i++) {
    ctx.logger.warn(
      { err: lastError.message, target: targetLabel, correlation_id: correlationId, attempt: i + 1 },
      "Cross-instance delivery failed — retrying",
    );
    await new Promise(r => setTimeout(r, crossInstanceRetry.intervalMs));
    lastError = await attempt();
  }

  if (!lastError) return;

  ctx.logger.error(
    { err: lastError.message, target: targetLabel, correlation_id: correlationId, attempts: crossInstanceRetry.retries + 1 },
    "Cross-instance delivery failed after retries — message lost",
  );
  ctx.eventLog?.insert(targetInstanceName, "cross_instance_delivery_failed", {
    from: senderLabel,
    correlation_id: correlationId,
    error: lastError.message,
  });

  const notice = t("delivery.legacy_failed", senderLabel, targetLabel, crossInstanceRetry.retries + 1, lastError.message, correlationId);
  // Both topics: the sender's agent needs to know its send did not land, and a human
  // watching the target needs to know something was addressed to it and never arrived.
  ctx.notifyInstanceTopic?.(senderLabel, notice);
  if (targetInstanceName !== senderLabel) ctx.notifyInstanceTopic?.(targetInstanceName, notice);
}

function effectiveBackendForTarget(ctx: OutboundContext, instanceName: string): string | undefined {
  const configured = ctx.fleetConfig?.instances?.[instanceName]?.backend;
  if (configured) return configured;
  const classic = ctx.classicChannels?.getAll().find(channel => channel.instanceName === instanceName);
  if (classic) {
    if (classic.backend) return classic.backend;
    return ctx.classicChannels?.getBackendByInstance?.(
      instanceName,
      ctx.fleetConfig?.defaults?.backend,
    ) ?? (ctx.fleetConfig ? ctx.fleetConfig.defaults?.backend ?? "claude-code" : undefined);
  }
  if (ctx.fleetConfig?.instances?.[instanceName]) {
    return ctx.fleetConfig.defaults?.backend ?? "claude-code";
  }
  return undefined;
}

// ── Handler implementations ─────────────────────────────────────────────

/**
 * S-405 (M-4547 P1-1): the instance hosting an external session of this name — never for a configured instance's own
 * name. A stopped instance has no IPC, and a session elsewhere that once claimed its name must not receive what is sent
 * to it (fleet-manager.ts refuses such a registration too; this holds even for one made before that check).
 */
export function externalSessionHost(ctx: Pick<OutboundContext, "fleetConfig" | "sessionRegistry">, name: string): string | undefined {
  if (Object.prototype.hasOwnProperty.call(ctx.fleetConfig?.instances ?? {}, name)) return undefined;
  return ctx.sessionRegistry.get(name);
}

const sendToInstance: Handler = async (ctx, rawArgs, respond, meta) => {
  const roomTurn = ctx.captureRoomTurn?.(meta.instanceName);
  const v = validateArgs(SendToInstanceArgs, rawArgs, "send_to_instance");
  if (!v.ok) { respond(null, v.error); return; }
  const { instance_name: targetName, message, forwards, steer, request_kind: reqKind, requires_reply, task_summary, working_directory, branch, correlation_id: parsedCorrelationId } = v.data;
  if (rejectOversizedCrossInstanceMessage(ctx, message, respond)) return;
  const senderLabel = meta.senderSessionName ?? meta.instanceName;
  const isExternalSender = meta.senderSessionName != null && meta.senderSessionName !== meta.instanceName;

  // A Hub answer: only the reserved target, a live Hub-issued correlation id, and the agent it went to (consumed once).
  // Anything else takes the ordinary route below (a real instance of that name included).
  if (targetName === HUB_REPORT_TARGET && parsedCorrelationId && !isExternalSender && ctx.hubReport) {
    // The same source-daemon fence ordinary durable admission applies (#3147 review): a report from a retired daemon
    // generation never claims a Hub correlation, and the generation is asked again before every release step.
    const bootNow = ctx.getDaemonBootId?.(meta.instanceName), bootSent = meta.sourceDaemonBootId ?? bootNow;
    if (ctx.getDaemonBootId && (!bootNow || bootSent !== bootNow)) {
      respond(null, "Source daemon generation is no longer current; outcome is unknown");
      return;
    }
    const callerCurrent = () => !ctx.getDaemonBootId || ctx.getDaemonBootId(meta.instanceName) === bootSent;
    let lease: import("./contact-auth-files.js").ContactFileLease | undefined;
    try { lease = meta.hubExtras?.files?.length ? await ctx.prepareContactFiles?.(meta.instanceName, meta.hubExtras.files) : undefined; }
    catch {
      if (ctx.fleetConfig?.instances[meta.instanceName]?.workspace_read_only) { respond(null, "read_only_unavailable"); return; }
      respond(null, "Restricted room answers may attach only files from this room's own inbox or scratch"); return;
    }
    if (meta.hubExtras?.files?.length && ctx.fleetConfig?.instances[meta.instanceName]?.workspace_read_only && !lease) {
      respond(null, "read_only_unavailable"); return;
    }
    try {
      if (!callerCurrent()) { respond(null, "Source daemon generation is no longer current; outcome is unknown"); return; }
      const extras = lease ? { ...meta.hubExtras, files: lease.paths } : meta.hubExtras;
      const claimed = ctx.hubReport({ correlationId: parsedCorrelationId, caller: meta.instanceName, text: message, callerCurrent, ...(extras ? { extras } : {}) });
      if (claimed) {
        const outcome = await claimed;
        if (outcome.ok) respond({ sent: true, target: HUB_REPORT_TARGET, correlation_id: parsedCorrelationId, message: outcome.message });
        else respond(null, outcome.message);
        return;
      }
    } finally { try { await lease?.dispose(); } catch { /* confirmed Hub delivery must not become a retryable cleanup error */ } }
  }
  // A read-only agent may only answer. Never fall through to a peer named agend-hub.
  if (ctx.fleetConfig?.instances[meta.instanceName]?.workspace_read_only) {
    let owed = false;
    if (reqKind === "report" && !isExternalSender && targetName !== HUB_REPORT_TARGET && parsedCorrelationId
        && Object.prototype.hasOwnProperty.call(ctx.fleetConfig.instances, targetName)) {
      try { owed = ctx.hasOpenReplyObligation?.(meta.instanceName, targetName, parsedCorrelationId) === true; }
      catch { /* Unavailable delivery evidence cannot authorize a peer reply. */ }
    }
    if (!owed) { respond(null, new RequestContextPolicyError("destination").message); return; }
  }
  // Only a claimed Hub answer above is exempt, never an ordinary instance merely named agend-hub.
  if (ctx.hubContactRestricted?.(meta.instanceName) && !ctx.requestContextRelay) { respond(null, hubContactRefusal(ctx, meta.instanceName)); return; }
  // Files or buttons only ever travel with a live Hub answer: never dropped silently onto an ordinary message.
  if (meta.hubExtras && Object.keys(meta.hubExtras).length) {
    respond(null, `report_result files/buttons/poll need a live Hub question: target_instance "${HUB_REPORT_TARGET}" with the correlation_id it gave you.`);
    return;
  }

  let targetIpc = ctx.instanceIpcClients.get(targetName);
  let targetSession: string = targetName;
  let targetInstanceName = targetName;

  if (!targetIpc) {
    const hostInstance = externalSessionHost(ctx, targetName);
    if (hostInstance) {
      targetIpc = ctx.instanceIpcClients.get(hostInstance);
      targetSession = targetName;
      targetInstanceName = hostInstance;
    }
  }

  const existsInConfig = targetName in (ctx.fleetConfig?.instances ?? {})
    || targetInstanceName in (ctx.fleetConfig?.instances ?? {});
  if (!existsInConfig && !targetIpc) {
    // M-3637: no real target of that name after the ordinary resolution (config, live IPC, registered session): a Hub
    // correlation id nobody claimed (used, another agent's, unknown, or no Hub connection here) gets the reason, never
    // "Instance or session not found: agend-hub". A configured or registered agend-hub keeps its ordinary route above.
    if (targetName === HUB_REPORT_TARGET && parsedCorrelationId?.startsWith("hub-") && !isExternalSender) { respond(null, HUB_ANSWER_UNKNOWN); return; }
    respond(null, `Instance or session not found: ${targetName}`);
    return;
  }

  const state = targetState(ctx, targetInstanceName);
  // Paused instances may have no live IPC while their persisted window is being
  // woken. The FleetManager facade can still start them, so let that path run.
  const canWakePersisted = state === "paused" && !!ctx.deliverToInstance;
  const plannedRestart = ctx.isInstanceRestarting?.(targetInstanceName) === true && !!ctx.admitDurableDelivery;
  const durableTargetMayReconnect = !!ctx.admitDurableDelivery
    && existsInConfig
    && (state === "running" || state === "paused" || plannedRestart);
  if (state === "crashed" && !plannedRestart) {
    respond(null, `Instance '${targetName}' is crashed (target_state=crashed). Restart it before sending.`);
    return;
  }
  if ((state === "stopped" || (!targetIpc && !canWakePersisted && !durableTargetMayReconnect)) && !plannedRestart) {
    respond(null, `Instance '${targetName}' is stopped (target_state=stopped). Use start_instance('${targetName}') to start it first.`);
    return;
  }

  // Pane steering can target only the hosting instance's own CLI. External MCP
  // sessions share that daemon but are separate conversations, so steering the
  // host pane would deliver to the wrong recipient; safely keep their ordinary
  // targetSession-aware idle queue instead.
  const isExternalSession = targetSession !== targetInstanceName;
  const targetRunsAcp = ctx.instanceRunsAcp?.(targetInstanceName) === true;
  const targetBackend = steer === true
    ? effectiveBackendForTarget(ctx, targetInstanceName)
    : undefined;
  const steerCapable = steer === true
    && !isExternalSession
    && (targetRunsAcp || (targetBackend !== undefined && instanceSupportsSteer(targetBackend, ctx.instanceLaunchSupportsSteer?.(targetInstanceName))));
  // A supplement must not jump ahead of the work it is meant to amend. The
  // facade publishes its idle-gated tail synchronously, so a send immediately
  // followed by steer observes the predecessor and joins the same FIFO queue.
  // An ACP target is the exception (#3731): its steer is an interjection, which by design runs ahead of what is queued (subject to must-fix 3).
  const queuedPredecessor = steerCapable
    && !targetRunsAcp
    && ctx.hasPendingIdleGatedDelivery?.(targetInstanceName) === true;
  const useSteer = steerCapable && !queuedPredecessor;
  // An ACP target cuts a running turn short only for the instance that started it: another instance's steer waits in the queue, and the sender is told.
  const acpPlan = useSteer && targetRunsAcp ? ctx.acpSteerMode?.(targetInstanceName, { from_instance: senderLabel }, false) : undefined;
  let steerFallbackWarning = acpPlan === "held" ? t("delivery.steer_held_acp", targetInstanceName)
    : acpPlan === "held_unverified" ? t("delivery.steer_held_unverified_acp", targetInstanceName)
    : steer === true && !useSteer
    ? isExternalSession
      ? t("delivery.steer_external")
      : queuedPredecessor
        ? t("delivery.steer_predecessor")
      : targetBackend === undefined
        ? t("delivery.steer_unknown")
        : t("delivery.steer_unsupported", targetBackend)
    : undefined;

  const correlationId = parsedCorrelationId || `cid-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const operationId = ctx.admitDurableDelivery ? meta.operationId ?? randomUUID() : meta.operationId;
  const ipcMeta: Record<string, string> = {
    chat_id: "",
    message_id: `xmsg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    user: `instance:${senderLabel}`,
    user_id: `instance:${senderLabel}`,
    ts: new Date().toISOString(),
    thread_id: "",
    from_instance: senderLabel,
    correlation_id: correlationId,
  };
  if (reqKind) ipcMeta.request_kind = reqKind;
  if (requires_reply != null) ipcMeta.requires_reply = String(requires_reply);
  if (task_summary) ipcMeta.task_summary = task_summary;
  if (working_directory) ipcMeta.working_directory = working_directory;
  if (branch) ipcMeta.branch = branch;
  if (forwards?.length) ipcMeta.forwards = JSON.stringify(forwards);
  // #77: surface the sender's display name in the recipient's [from:…] header
  // (keeps from_instance as the machine name so the reply-back target stays valid).
  const senderDisplay = ctx.fleetConfig?.instances[senderLabel]?.display_name;
  if (senderDisplay && senderDisplay !== senderLabel) ipcMeta.from_display = senderDisplay;
  if (rejectOversizedCrossInstanceEnvelope(message, ipcMeta, respond, ctx.fleetConfig?.instances[targetName]?.agent_mode === "cli" ? "cli" : "mcp")) return;

  // Fire-and-queue: hand the message to the fleet and respond immediately.
  // deliverToInstance owns waking a paused target, the idle gate and retries;
  // awaiting it here blocked this call for as long as the target stayed busy
  // (up to the idle-gate timeout), which serialized ALL cross-instance traffic
  // and surfaced as "IPC request timed out after 30000ms" on the caller.
  // Unknown/stopped targets already errored synchronously above, so anything
  // failing past this point is a delivery problem to log, not a caller error.
  // Retries and, on final failure, tells both agents' topics — see
  // deliverCrossInstanceWithRetry. It never rejects, so nothing escapes here.
  const payload = {
    type: useSteer ? "steer" : "fleet_inbound",
    targetSession,
    content: message,
    meta: ipcMeta,
  };
  let durableReceipt: { deliveryId: string; state: string; duplicate: boolean; kind?: string } | undefined;
  let effectiveUseSteer = useSteer;
  if (ctx.admitDurableDelivery) {
    try {
      durableReceipt = ctx.admitDurableDelivery({
        // MCP assigns this before ipcRequest; HTTP/CLI and legacy ingress get
        // an equivalent server-side key so non-MCP agents remain supported.
        operationId: operationId!,
        sourceDaemonBootId: meta.sourceDaemonBootId ?? ctx.getDaemonBootId?.(meta.instanceName),
        ...(roomTurn ? { roomTurn } : {}),
        sourceInstance: meta.instanceName,
        targetInstance: targetInstanceName,
        targetSession,
        kind: useSteer ? "steer" : "fleet_inbound",
        correlationId,
        correlationExplicit: !!parsedCorrelationId,
        payload,
        forwards,
        requestedKind: steer === true ? "steer" : "fleet_inbound",
      });
      if (durableReceipt.kind) effectiveUseSteer = durableReceipt.kind === "steer";
      if (durableReceipt.duplicate && durableReceipt.kind !== undefined && durableReceipt.kind !== payload.type) steerFallbackWarning = undefined;
    } catch (err) {
      if (err instanceof ContactHeldError) { respond(err.result); return; }
      if (err instanceof Error && err.message === "room-writer-capacity") { respond(null, t("contact.roomWriterLimit")); return; }
      ctx.logger.error({ err, source: meta.instanceName, target: targetInstanceName }, "Durable outbound admission failed closed");
      respond(null, t("delivery.admission_failed", sanitizeError(err, ctx, "durable delivery admission")));
      return;
    }
  } else {
    if (forwards?.length) {
      respond(null, "Forwarded message verification requires the durable delivery store");
      return;
    }
    // Standalone handler harnesses retain the legacy path; production FleetManager
    // always provides durable admission.
    void deliverCrossInstanceWithRetry(
      ctx,
      targetInstanceName,
      targetName,
      senderLabel,
      correlationId,
      payload,
      useSteer ? { isCrossInstance: true, waitForIdle: false } : undefined,
    );
  }
  // Show a cancel button on the target's topic so a watching user can interrupt
  // work started by another instance — but only for messages that actually put
  // the recipient to work (task/query). Informational report/update messages
  // don't trigger a turn the recipient would `reply` to, so a button there would
  // orphan (nothing ever clears it). (A)
  const isInformational = reqKind === "report" || reqKind === "update";
  // Tag the button with the correlation id so report_result can retire it by id
  // — the sender's self-derived name won't reliably match targetInstanceName.
  if (!isInformational) void ctx.sendCancelButton?.(targetInstanceName, correlationId);
  // A report_result means the SENDER just finished the delegated task it was
  // working on — retire that task's cancel button. report_result doesn't go
  // through the reply tool, so nothing else would clear it. Match by correlation
  // id rather than name, since the button was keyed by the target-address name
  // (targetInstanceName) which the sender's senderLabel may not equal. (B)
  if (reqKind === "report" && parsedCorrelationId) ctx.clearCancelButtonByCorrelation?.(parsedCorrelationId);

  // Cross-instance topic notifications for visibility.
  // general_topic instances are always skipped (keep General clean).
  // #1302: each topic follows its own instance's cross_instance_visibility (full / summary / hidden); the texts and
  // which kinds post where are in cross-instance-notice.ts. Delivery and the Mirror Topic below never read it.
  const requestKind = ipcMeta.request_kind;
  const groupId = primaryChannel(ctx.fleetConfig)?.group_id;
  // User-facing labels (#1301, unique across the fleet per #1305 P2-1):
  // display_name first, else a long -t<digits> suffix shortened — lengthened
  // while the label stays unique. Used by topic posts and the Mirror Topic
  // below. Agent-facing uses (headers, logs, lookups) keep the real names.
  const fleetLabels = assignDisplayLabels(Object.keys(ctx.fleetConfig?.instances ?? {}).map((name) => ({
    name,
    displayName: ctx.fleetConfig?.instances[name]?.display_name,
  })));
  // #1990 review: a display name is the agent's own text (set_display_name) — it names no place either.
  const displayLabel = (name: string) =>
    noPlaceMarkers(fleetLabels.get(name) ?? displayInstanceName(name, ctx.fleetConfig?.instances[name]?.display_name));
  const instances = ctx.fleetConfig?.instances ?? {};
  // #1990: each topic's line links the other side's topic (the target's names the sender, the sender's the target).
  // The agent's own text names no place: a marker in it is dropped.
  const requestView=durableReceipt&&ctx.requestDeliveryView?.(durableReceipt.deliveryId);
  const notice = {
    label: `${displayLabel(senderLabel)} → ${displayLabel(targetName)}`,
    message: noPlaceMarkers(requestView?.body ?? message ?? ""), requestKind,
    ...(requestView?{requestScoped:true as const}:{}),
    taskSummary: ipcMeta.task_summary === undefined ? undefined : noPlaceMarkers(ipcMeta.task_summary),
  };
  const senderPlace = placeRef({ kind: "instance", name: meta.instanceName }, displayLabel(senderLabel));
  const targetPlace = placeRef({ kind: "instance", name: targetInstanceName }, displayLabel(targetName));
  const targetInstance = instances[targetInstanceName];
  const targetIsGeneral = targetInstance?.general_topic === true;
  const targetText = targetTopicNotice(crossInstanceVisibility(ctx.fleetConfig, targetInstanceName), { ...notice, label: `${senderPlace} → ${displayLabel(targetName)}` });
  const targetShown = targetText !== null && !targetIsGeneral && !ctx.sessionRegistry.has(targetName);
  const senderInstance = instances[meta.instanceName];
  const senderIsGeneral = senderInstance?.general_topic === true;
  const senderText = senderTopicNotice(crossInstanceVisibility(ctx.fleetConfig, meta.instanceName), { ...notice, label: `${displayLabel(senderLabel)} → ${targetPlace}` });
  const senderShown = senderText !== null && !senderIsGeneral;
  const placed = (instance: string, text: string, opts: import("./channel/types.js").SendOpts) =>
    ctx.renderPlacesFor?.(instance, text, opts) ?? { text: stripPlaceRefs(text), opts };
  // #2848: whether each side's line is posted to its topic — one condition for the post and for the web line's mark.
  const targetTopicId = targetInstance?.topic_id, senderTopicId = senderInstance?.topic_id;
  const targetPosted = !!(groupId && ctx.adapter && targetShown && targetTopicId);
  const senderPosted = !!(groupId && ctx.adapter && senderShown && senderTopicId);
  if (groupId && ctx.adapter) {
    // ── Target topic notification ──
    if (targetPosted) {
      const targetAdapter = ctx.getAdapterForInstance?.(targetInstanceName) ?? ctx.adapter;
      const targetGroupId = ctx.getGroupIdForInstance?.(targetInstanceName) ?? String(groupId);
      const out = placed(targetInstanceName, targetText!, { threadId: String(targetTopicId) });
      targetAdapter!.sendText(String(targetGroupId), out.text, out.opts)
        .catch(e => ctx.logger.warn({ err: e }, "Failed to post target topic notification"));
    }

    // ── Sender topic notification ──
    if (senderPosted) {
      const senderAdapter = ctx.getAdapterForInstance?.(meta.instanceName) ?? ctx.adapter;
      const senderGroupId = ctx.getGroupIdForInstance?.(meta.instanceName) ?? String(groupId);
      const out = placed(meta.instanceName, senderText!, { threadId: String(senderTopicId) });
      senderAdapter!.sendText(senderGroupId, out.text, out.opts)
        .catch(e => ctx.logger.warn({ err: e }, "Failed to post sender topic notification"));
    }
  }
  // #1672: the same notices in each instance's web chat — a muted status line, never an agent's or a person's message.
  // Not gated on a topic or a chat platform (a web-only fleet, a topic-less instance); recorded in its history (#1565).
  // #1990: on the web each line's other side opens that instance's chat (an in-app route; only fleet instances).
  // #2848: a line that was also posted to the instance's topic is marked as the channel's (`channel`), so a guest sees
  // what the topic showed (full, or the one-line summary); one that was not (hidden, General, no topic) stays unmarked.
  const webNotice = (instance: string, text: string, posted: boolean) => {
    const out = renderPlaceRefs(text, "web", target => {
      const route = target.kind === "instance" && Object.hasOwn(instances, target.name) ? webRoute("chat", target.name) : undefined;
      return route ? { url: route } : undefined;
    });
    ctx.emitSseEvent?.("message", {
      instance, sender: displayLabel(senderLabel), role: "status", text: out.text, ts: new Date().toISOString(),
      ...(out.textLinks.length ? { links: out.textLinks } : {}),
      ...(posted ? { channel: true } : {}),
      crossInstance: true,                     // M-4432: one agent's message to another (the chat's focus mode hides it)
      ...(requestView?{requestProvenance:requestView.view}:{}),
    });
  };
  if (targetShown) webNotice(targetInstanceName, targetText!, targetPosted);
  if (senderShown) webNotice(meta.instanceName, senderText!, senderPosted);

  // #856: the same line, now carrying the envelope's message_id and a short
  // content digest, so a disputed message can be matched to its outbox row
  // and paste digests without adding a log line per delivery.
  ctx.logger.info(`✉ ${senderLabel} → ${targetName}: ${(message ?? "").slice(0, 100)} [msg=${ipcMeta.message_id} sha=${deliveryContentDigest(message ?? "").slice(0, 12)}]`);
  const taskSummary = ipcMeta.task_summary || (message ?? "").slice(0, 200);
  ctx.eventLog?.logActivity("message", senderLabel, taskSummary, targetName, ipcMeta.request_kind);
  // #2293: indexed for the dashboard's search as the outbox keeps it (a retried call the outbox admitted before: not again).
  if (!durableReceipt?.duplicate) ctx.indexCrossInstance?.({ messageId: ipcMeta.message_id, from: senderLabel, to: targetName, kind: ipcMeta.request_kind,
    correlationId: ipcMeta.correlation_id, taskSummary: ipcMeta.task_summary, content: message ?? "", ts: ipcMeta.ts });
  ctx.queueMirrorMessage?.(`${displayLabel(senderLabel)} → ${displayLabel(targetName)}: ${truncatePreview(hideInternalMessageIds(message ?? ""), 500)}`);
  const signInHold = ctx.signInLostHold?.(targetInstanceName) ?? null;
  const targetStateWarning = signInHold ? t("delivery.target_signin_lost", targetName, signInHold)
    : recipientWarning(ctx.lifecycle.daemons.get(targetInstanceName), targetName, state === "paused");
  const warnings = [steerFallbackWarning, targetStateWarning].filter((value): value is string => !!value);
  respond(compactSendAck({ sent: true, queued: true, target: targetName, target_state: state,
    ...(forwards?.length ? { forwards } : {}),
    ...(durableReceipt ? {
      durable: true,
      delivery_id: durableReceipt.deliveryId,
      delivery_state: durableReceipt.state,
      operation_id: operationId,
      duplicate: durableReceipt.duplicate,
    } : {}),
    ...(state === "paused" ? { waking: true } : {}), correlation_id: correlationId,
    ...(effectiveUseSteer ? { delivery_mode: "steer" } : {}),
    ...(steer === true && !effectiveUseSteer ? { delivery_mode: "idle_queue" } : {}),
    ...(warnings.length > 0 ? { warning: warnings.join(" ") } : {}),
  }, v.data.detail, parsedCorrelationId !== undefined));
};

/**
 * Resolve model for an instance, with statusline fallback for claude-code.
 * Only used in full/compact tiers (summary tier doesn't need per-instance model).
 */
function resolveModelWithStatuslineFallback(
  ctx: OutboundContext,
  name: string,
  backend: string,
  configModel: string | undefined,
): string {
  const resolved = ctx.resolveInstanceModel?.(name);
  const model = resolved?.model ?? configModel ?? "default";
  // Statusline fallback only for claude-code when we got "default" (unresolved)
  if (backend === "claude-code" && model === "default") {
    const statuslineModel = readStatuslineModel(ctx.dataDir, name);
    if (statuslineModel) return statuslineModel;
  }
  return model;
}

/** Presentation only: never feeds the fleet execution-state cache or control gates. */
/**
 * M-4344: a Windows pane's status is what the web shows (getInstanceStatus: crashed while this fleet cannot see its pane),
 * never daemon-map membership alone — describe_instance said running/idle while the web said crashed.
 */
function listedStatus(ctx: OutboundContext, name: string, config: InstanceConfig | undefined): "running" | "paused" | "stopped" | "crashed" {
  const base = ctx.lifecycle.isPaused(name) ? "paused" as const : ctx.lifecycle.daemons.has(name) ? "running" as const : "stopped" as const;
  return isNativePaneInstance(config) && ctx.getInstanceStatus ? ctx.getInstanceStatus(name) : base;
}

function instancePresentation(ctx: OutboundContext, name: string) {
  const execution_state = ctx.getInstanceExecutionState?.(name) ?? null;
  const interaction = ctx.getInstanceInteraction?.(name) ?? null;
  return { instance_state: presentationState(execution_state, interaction), execution_state,
    interaction, interaction_summary: interactionSummary(interaction) };
}

const listInstances: Handler = (ctx, rawArgs, respond, meta) => {
  const v = validateArgs(ListInstancesArgs, rawArgs, "list_instances");
  if (!v.ok) { respond(null, v.error); return; }
  const senderLabel = meta.senderSessionName ?? meta.instanceName;
  const { tags: filterTags, name: filterName, backend: filterBackend, status: filterStatus, credential_profile: filterProfile } = v.data;

  // Build full instance list (fleet + classic)
  type FullInstance = {
    name: string;
    type: "instance";
    status: "running" | "paused" | "stopped" | "crashed";
    instance_state: "idle" | "working" | "stuck" | "paused" | "awaiting_input" | null;
    execution_state: "idle" | "working" | "stuck" | "paused" | null;
    interaction: InteractionSnapshot | null;
    interaction_summary: string | null;
    working_directory: string;
    topic_id: string | number | null;
    display_name: string | null;
    description: string | null;
    backend: string;
    /** M-3943: a profile name, "default" for the shared login, "invalid", or null when the backend has no profiles. */
    credential_profile: string | null;
    model: string;
    kind: "fleet-topic" | "classic";
    tags: string[];
    last_activity: string | null;
    last_agent_turn?: string | null;
  };

  let allInstances: FullInstance[] = Object.entries(ctx.fleetConfig?.instances ?? {})
    .filter(([name]) => name !== meta.instanceName && name !== senderLabel)
    .map(([name, config]) => {
      const backend = config.backend ?? "claude-code";
      const status = listedStatus(ctx, name, config);
      return {
        name,
        type: "instance" as const,
        status,
        ...instancePresentation(ctx, name),
        working_directory: config.working_directory,
        topic_id: config.topic_id ?? null,
        display_name: config.display_name ?? null,
        description: config.description ?? null,
        backend,
        credential_profile: ctx.credentialProfileLabel?.(name, backend) ?? null,
        model: "default", // placeholder, resolved later if needed
        kind: "fleet-topic" as const,
        tags: config.tags ?? [],
        last_activity: ctx.lastActivityMs(name) ? new Date(ctx.lastActivityMs(name)).toISOString() : null,
        // M-3674: beside last_activity (a person's message to it, or its own call), the last turn another agent started.
        last_agent_turn: ctx.lastAgentTurnOf?.(name) ?? null,
      };
    });

  // Append classic bot instances
  if (ctx.classicChannels) {
    const fleetNames = new Set(Object.keys(ctx.fleetConfig?.instances ?? {}));
    for (const ch of ctx.classicChannels.getAll()) {
      if (ch.instanceName === meta.instanceName || fleetNames.has(ch.instanceName)) continue;
      const backend = ctx.classicChannels.getBackendByInstance?.(
        ch.instanceName,
        ctx.fleetConfig?.defaults?.backend,
      ) ?? ch.backend ?? ctx.fleetConfig?.defaults?.backend ?? "claude-code";
      allInstances.push({
        name: ch.instanceName,
        type: "instance" as const,
        status: ctx.lifecycle.daemons.has(ch.instanceName) ? "running" as const : "stopped" as const,
        ...instancePresentation(ctx, ch.instanceName),
        working_directory: "",
        topic_id: ch.channelId as any,
        display_name: ch.displayName ?? `classic: ${ch.name}`,
        description: ch.description ?? `ClassicBot channel (${ch.name})`,
        backend,
        credential_profile: ctx.credentialProfileLabel?.(ch.instanceName, backend) ?? null,
        model: "default", // placeholder
        kind: "classic" as const,
        tags: ["classic"],
        last_activity: ctx.lastActivityMs(ch.instanceName) ? new Date(ctx.lastActivityMs(ch.instanceName)).toISOString() : null,
      });
    }
  }

  // Apply filters BEFORE measuring size (focused queries get more detail)
  if (filterTags?.length) {
    allInstances = allInstances.filter(i => i.tags.some(t => filterTags.includes(t)));
  }
  if (filterName) {
    const lowerName = filterName.toLowerCase();
    allInstances = allInstances.filter(i =>
      i.name.toLowerCase().includes(lowerName) ||
      (i.display_name?.toLowerCase().includes(lowerName) ?? false),
    );
  }
  if (filterBackend) {
    allInstances = allInstances.filter(i => i.backend === filterBackend);
  }
  if (filterStatus) {
    allInstances = allInstances.filter(i => i.status === filterStatus);
  }
  if (filterProfile) {
    allInstances = allInstances.filter(i => i.credential_profile === filterProfile);
  }

  const externalSessions = [...ctx.sessionRegistry.entries()]
    .filter(([sessName]) => sessName !== senderLabel)
    .map(([sessName, hostInstance]) => ({ name: sessName, type: "session" as const, host: hostInstance }));

  const budget = DEFAULT_LIST_INSTANCES_OUTPUT_BUDGET;

  // Helper to resolve models for full/compact tiers
  const resolveModels = (instances: FullInstance[]) => {
    for (const inst of instances) {
      const config = ctx.fleetConfig?.instances[inst.name];
      inst.model = resolveModelWithStatuslineFallback(ctx, inst.name, inst.backend, config?.model);
    }
  };

  // Tier 1: Try full output with descriptions
  resolveModels(allInstances);
  const fullOutput = { instances: allInstances, external_sessions: externalSessions };
  const fullSize = Buffer.byteLength(JSON.stringify(fullOutput), "utf8");
  if (fullSize <= budget) {
    respond(fullOutput);
    return;
  }

  // Tier 2: Compact output (no description, no working_directory, no topic_id; active interaction remains visible)
  type CompactInstance = Partial<ReturnType<typeof instancePresentation>> & {
    name: string;
    status: "running" | "paused" | "stopped" | "crashed";
    display_name?: string | null;
    backend: string;
    credential_profile: string | null;
    model: string;
    kind: "fleet-topic" | "classic";
    tags: string[];
  };
  const compactInstances: CompactInstance[] = allInstances.map(i => ({
    name: i.name,
    status: i.status,
    ...(i.display_name ? { display_name: i.display_name } : {}),
    backend: i.backend,
    credential_profile: i.credential_profile,
    model: i.model,
    kind: i.kind,
    tags: i.tags,
    ...(i.interaction?.kind ? { instance_state: i.instance_state, execution_state: i.execution_state,
      interaction: i.interaction, interaction_summary: i.interaction_summary } : {}),
  }));
  const compactOutput = {
    instances: compactInstances,
    external_sessions: externalSessions,
    _guidance: "Use describe_instance(name) for full details including description.",
  };
  const compactSize = Buffer.byteLength(JSON.stringify(compactOutput), "utf8");
  if (compactSize <= budget) {
    respond(compactOutput);
    return;
  }

  // Tier 3: Summary output (counts only, no per-instance model resolution).
  // Keyed by names people choose (a profile or tag called "constructor"), so the
  // counters have no prototype to inherit from (M-3943).
  const byBackend: Record<string, number> = Object.create(null);
  const byStatus: Record<string, number> = Object.create(null);
  const byTag: Record<string, number> = Object.create(null);
  const byProfile: Record<string, number> = Object.create(null);
  for (const inst of allInstances) {
    byBackend[inst.backend] = (byBackend[inst.backend] ?? 0) + 1;
    if (inst.credential_profile !== null) byProfile[inst.credential_profile] = (byProfile[inst.credential_profile] ?? 0) + 1;
    byStatus[inst.status] = (byStatus[inst.status] ?? 0) + 1;
    for (const tag of inst.tags) {
      byTag[tag] = (byTag[tag] ?? 0) + 1;
    }
  }
  respond({
    total: allInstances.length,
    by_backend: byBackend,
    by_status: byStatus,
    by_tag: byTag,
    by_profile: byProfile,
    external_sessions: externalSessions.length,
    _guidance: "Use list_instances({tags, backend, status, name, credential_profile}) to filter for a subset, or describe_instance(name) for a specific instance.",
  });
};

const describeInstance: Handler = (ctx, rawArgs, respond) => {
  const v = validateArgs(DescribeInstanceArgs, rawArgs, "describe_instance");
  if (!v.ok) { respond(null, v.error); return; }
  const targetName = v.data.name;
  const observation = ctx.modelObservationForInstance?.(targetName);
  const modelObservation = v.data.detail === true ? { model_observation: observation ?? null }
    : observation?.active ? { model_switch: { original: observation.active.original, served: observation.active.served,
      cause: observation.active.cause, scope: observation.active.scope } } : {};
  const config = ctx.fleetConfig?.instances[targetName];
  if (config) {
    const model = ctx.resolveInstanceModel?.(targetName);
    respond({
      name: targetName,
      ...modelObservation,
      type: "instance",
      kind: "fleet-topic",
      display_name: config.display_name ?? null,
      description: config.description ?? null,
      tags: config.tags ?? [],
      working_directory: config.working_directory,
      status: listedStatus(ctx, targetName, config),
      ...instancePresentation(ctx, targetName),
      last_paused_at: ctx.lifecycle.getLastPausedAt(targetName)
        ? new Date(ctx.lifecycle.getLastPausedAt(targetName)!).toISOString()
        : null,
      topic_id: config.topic_id ?? null,
      backend: config.backend ?? "claude-code",
      credential_profile: ctx.credentialProfileLabel?.(targetName, config.backend ?? "claude-code") ?? null,
      model: model?.model ?? config.model ?? "default",
      model_source: model?.source ?? (config.model ? "instance" : "unresolved"),
      last_activity: ctx.lastActivityMs(targetName) ? new Date(ctx.lastActivityMs(targetName)).toISOString() : null,
      last_agent_turn: ctx.lastAgentTurnOf?.(targetName) ?? null,   // M-3674
      worktree_source: config.worktree_source ?? null,
    });
    return;
  }
  // Classic instance lookup
  if (ctx.classicChannels) {
    const channelId = ctx.classicChannels.getChannelIdByInstance?.(targetName);
    if (channelId) {
      const channel = ctx.classicChannels.getAll().find(ch => ch.instanceName === targetName);
      const model = ctx.resolveInstanceModel?.(targetName);
      const classicBackend = ctx.classicChannels.getBackendByInstance?.(
        targetName,
        ctx.fleetConfig?.defaults?.backend,
      ) ?? ctx.fleetConfig?.defaults?.backend ?? "claude-code";
      respond({
        name: targetName,
        ...modelObservation,
        type: "instance",
        kind: "classic",
        description: `ClassicBot channel`,
        tags: ["classic"],
        working_directory: "",
        status: ctx.lifecycle.daemons.has(targetName) ? "running" : "stopped",
        ...instancePresentation(ctx, targetName),
        last_paused_at: null,
        topic_id: channelId,
        backend: classicBackend,
        credential_profile: ctx.credentialProfileLabel?.(targetName, classicBackend) ?? null,
        model: model?.model
          ?? ctx.classicChannels.getModel?.(channelId, channel?.adapterId, ctx.fleetConfig?.defaults?.model, ctx.fleetConfig?.defaults?.backend)
          ?? "default",
        model_source: model?.source ?? (
          ctx.classicChannels.getModel?.(channelId, channel?.adapterId, ctx.fleetConfig?.defaults?.model, ctx.fleetConfig?.defaults?.backend)
            ? "classic"
            : "unresolved"
        ),
        last_activity: ctx.lastActivityMs(targetName) ? new Date(ctx.lastActivityMs(targetName)).toISOString() : null,
        worktree_source: null,
      });
      return;
    }
  }
  const hostInstance = externalSessionHost(ctx, targetName);
  if (hostInstance) {
    respond({ name: targetName, type: "session", host: hostInstance, status: "running" });
    return;
  }
  respond(null, `Instance or session '${targetName}' not found`);
};

const startInstance: Handler = async (ctx, rawArgs, respond) => {
  const v = validateArgs(StartInstanceArgs, rawArgs, "start_instance");
  if (!v.ok) { respond(null, v.error); return; }
  const targetName = v.data.name;
  // `start_instance` is an explicit operator request, not the fleet startup
  // reconciliation path.  Treat a persisted/daemon pause as wake so the
  // marker is cleared and the next state snapshot is visible to `agend ls`.
  if (ctx.lifecycle.isPaused?.(targetName)) {
    try {
      await (ctx.explicitWake ? ctx.explicitWake(targetName, 30_000, true) : ctx.lifecycle.wake(targetName, 30_000));
      respond({ success: true, status: "started" });
    } catch (err) {
      respond(null, `Failed to wake instance '${targetName}': ${sanitizeError(err, ctx, `start_instance(${targetName})`)}`);
    }
    return;
  }
  if (ctx.lifecycle.daemons.has(targetName)) {
    // A crash-loop daemon stays in the map while its pane is dead.  Do not
    // report it as already running; restart it so its crash marker is consumed.
    const status = ctx.getInstanceStatus?.(targetName);
    if (status === "crashed" || status === "stopped") {
      try {
        await ctx.restartSingleInstance(targetName, { explicit: true });
        respond({ success: true, status: "started" });
      } catch (err) {
        respond(null, `Failed to restart instance '${targetName}': ${sanitizeError(err, ctx, `start_instance(${targetName})`)}`);
      }
      return;
    }
    respond({ success: true, status: "already_running" });
    return;
  }
  const targetConfig = ctx.fleetConfig?.instances[targetName];
  if (targetConfig) {
    try {
      await ctx.startInstance(targetName, targetConfig, true, "fleet-topic", true);
      await ctx.connectIpcToInstance(targetName);
      respond({ success: true, status: "started" });
    } catch (err) {
      respond(null, `Failed to start instance '${targetName}': ${sanitizeError(err, ctx, `start_instance(${targetName})`)}`);
    }
    return;
  }
  // Classic instance fallback — restart re-creates it
  const channelId = ctx.classicChannels?.getChannelIdByInstance?.(targetName);
  if (channelId) {
    try {
      await ctx.restartSingleInstance(targetName, { explicit: true });
      respond({ success: true, status: "started" });
    } catch (err) {
      respond(null, `Failed to start classic instance '${targetName}': ${(err as Error).message}`);
    }
    return;
  }
  respond(null, `Instance '${targetName}' not found in fleet or classic config`);
};

const restartInstance: Handler = async (ctx, rawArgs, respond) => {
  const v = validateArgs(RestartInstanceArgs, rawArgs, "restart_instance");
  if (!v.ok) { respond(null, v.error); return; }
  const targetName = v.data.name;
  // M-2266: a codex instance may be told which conversation to resume, for this restart only. Checked here, before
  // anything restarts: a bad id restarts nothing. The launch checks it again and consumes it (codex.ts).
  const resumeId = v.data.resume_session_id;
  if (resumeId !== undefined) {
    const refused = await armCodexResume(ctx, targetName, resumeId);
    if (refused) { respond(null, refused); return; }
  }
  try {
    await ctx.restartSingleInstance(targetName, { explicit: true });
    respond({ success: true, status: "restarted" });
  } catch (err) {
    // #2964 review: the one-shot is for this restart only — a restart that failed does not leave it armed.
    if (resumeId !== undefined) await disarmCodexResume(ctx, targetName);
    respond(null, `Failed to restart instance '${targetName}': ${sanitizeError(err, ctx, `restart_instance(${targetName})`)}`);
  }
};

/**
 * M-2266: validate `id` for `name` (a codex instance of this fleet: a rollout in its sessions, for its working
 * directory, started by the CLI) and write the one-shot its next launch consumes. Returns why not, or null.
 */
async function armCodexResume(ctx: OutboundContext, name: string, id: string): Promise<string | null> {
  const inst = ctx.fleetConfig?.instances?.[name];
  if (!inst) return `Instance '${name}' is not a fleet instance; resume_session_id applies to fleet instances only.`;
  if (effectiveBackendForTarget(ctx, name) !== "codex") return `resume_session_id applies to codex instances only; '${name}' is not one.`;
  const { join } = await import("node:path");
  const { existsSync, writeFileSync } = await import("node:fs");
  const { CodexBackend, CODEX_RESUME_NEXT_FILE } = await import("./backend/codex.js");
  const { checkResumeId } = await import("./backend/codex-session-lookup.js");
  const instanceDir = join(ctx.dataDir, "instances", name);
  // The sessions this instance's codex reads: its home's (normally a link to the shared ones), else the shared ones.
  const homes = [join(instanceDir, "codex-home"), CodexBackend.shortHomeFor(instanceDir), process.env.CODEX_HOME?.trim() || join(homedir(), ".codex")];
  const sessionsDir = homes.map(h => join(h, "sessions")).find(p => existsSync(p));
  if (!sessionsDir) return `No codex sessions found for '${name}'.`;
  const check = checkResumeId(sessionsDir, inst.working_directory, id);
  if (!check.ok) {
    const why = { "bad-id": "not a codex session id", "not-found": "no rollout with that id in the instance's sessions", "other-cwd": "that conversation belongs to another working directory", "not-cli": "that conversation was not started by the codex CLI" }[check.reason];
    return `Cannot resume ${id} on '${name}': ${why}. Nothing was restarted.`;
  }
  try { writeFileSync(join(instanceDir, CODEX_RESUME_NEXT_FILE), JSON.stringify({ id: check.rollout.id, at: new Date().toISOString() }), { mode: 0o600 }); }
  catch (err) { return `Cannot resume ${id} on '${name}': ${(err as Error).message}. Nothing was restarted.`; }
  return null;
}

/** M-2266: remove a one-shot armCodexResume wrote (its restart failed). */
async function disarmCodexResume(ctx: OutboundContext, name: string): Promise<void> {
  const { join } = await import("node:path");
  const { rmSync } = await import("node:fs");
  const { CODEX_RESUME_NEXT_FILE } = await import("./backend/codex.js");
  try { rmSync(join(ctx.dataDir, "instances", name, CODEX_RESUME_NEXT_FILE), { force: true }); } catch { /* already gone */ }
}

const pauseInstance: Handler = async (ctx, rawArgs, respond) => {
  const v = validateArgs(PauseInstanceArgs, rawArgs, "pause_instance");
  if (!v.ok) { respond(null, v.error); return; }
  if (isGeneralInstance(ctx.fleetConfig, v.data.name)) {
    respond(null, GENERAL_PAUSE_ERROR);
    return;
  }
  try {
    await ctx.lifecycle.pause(v.data.name);
    respond({ success: true, status: "paused" });
  } catch (err) {
    respond(null, `Failed to pause '${v.data.name}': ${(err as Error).message}`);
  }
};

const wakeInstance: Handler = async (ctx, rawArgs, respond) => {
  const v = validateArgs(WakeInstanceArgs, rawArgs, "wake_instance");
  if (!v.ok) { respond(null, v.error); return; }
  try {
    await (ctx.explicitWake ? ctx.explicitWake(v.data.name, 30_000, true) : ctx.lifecycle.wake(v.data.name));
    respond({ success: true, status: "waking" });
  } catch (err) {
    const message = (err as Error).message;
    // S-352 F8: the unsupervised refusal is a whole sentence (it also shows bare in Settings).
    respond(null, message === WAKE_UNSUPERVISED_ERROR ? `Failed to wake '${v.data.name}'. ${message}` : `Failed to wake '${v.data.name}': ${message}`);
  }
};

const stopInstance: Handler = async (ctx, rawArgs, respond) => {
  const v = validateArgs(StopInstanceArgs, rawArgs, "stop_instance");
  if (!v.ok) { respond(null, v.error); return; }
  try {
    const daemon = ctx.lifecycle.daemons.get(v.data.name);
    if (!daemon) { respond(null, `Instance '${v.data.name}' is not running`); return; }
    // M-2297: the fleet's own stop (lifecycle transition), never a bare daemon.stop(). The bare stop DETACHED a native
    // Windows pane — its CLI kept running unsupervised and kept a machine slot — and this then answered "stopped". The
    // lifecycle closes a native pane (kill confirmed → its positive exit → the slot released) and throws when that exit
    // is unconfirmed, which is answered as a failure below, never "stopped".
    await ctx.stopInstanceByPerson(v.data.name);
    respond({ success: true, status: "stopped" });
  } catch (err) {
    respond(null, `Failed to stop '${v.data.name}': ${(err as Error).message}`);
  }
};

const getFleetStatus: Handler = (ctx, rawArgs, respond) => {
  const instances = ctx.fleetConfig?.instances ?? {};
  const fleetNames = Object.keys(instances);
  const fleetRunning = fleetNames.filter(n => ctx.lifecycle.daemons.has(n) && !ctx.lifecycle.isPaused(n)).length;
  const fleetPaused = fleetNames.filter(n => ctx.lifecycle.isPaused(n)).length;
  const fleetStopped = fleetNames.length - fleetRunning - fleetPaused;

  // Classic channels — same status source as list_instances and agend ls.
  // Dedup: skip names already in the fleet (same-name fleet instance wins),
  // AND skip classic names already seen (two channels can share an instanceName).
  const fleetNameSet = new Set(fleetNames);
  const seenClassic = new Set<string>();
  const classicAll: string[] = [];
  if (ctx.classicChannels) {
    for (const ch of ctx.classicChannels.getAll()) {
      if (fleetNameSet.has(ch.instanceName)) continue;
      if (seenClassic.has(ch.instanceName)) continue;
      seenClassic.add(ch.instanceName);
      classicAll.push(ch.instanceName);
    }
  }
  const classicRunning = classicAll.filter(n => ctx.lifecycle.daemons.has(n) && !ctx.lifecycle.isPaused(n)).length;
  const classicPaused = classicAll.filter(n => ctx.lifecycle.isPaused(n)).length;
  const classicStopped = classicAll.length - classicRunning - classicPaused;

  const hubExternal = (() => {
    try {
      const r = ctx.hubExternalUsage?.();
      if (!r || r.addresses.length === 0) return null;
      return {
        generatedAt: r.generatedAt,
        capPerHour: r.capPerHour,
        codesSent1h: r.codesSent1h,
        externalSendsPaused: r.externalSendsPaused,
        pausedUntil: r.pausedUntil,
        activeSpikes: r.activeSpikes,
        addresses: r.addresses.map(({ origin, gated, last1h, last24h, activeSpikes }) => ({ origin, gated, last1h, last24h, activeSpikes })),
      };
    } catch { return null; }
  })();
  respond({
    total: fleetNames.length + classicAll.length,
    running: fleetRunning + classicRunning,
    paused: fleetPaused + classicPaused,
    stopped: fleetStopped + classicStopped,
    fleet: { total: fleetNames.length, running: fleetRunning, paused: fleetPaused, stopped: fleetStopped },
    classic: { total: classicAll.length, running: classicRunning, paused: classicPaused, stopped: classicStopped },
    ...(hubExternal ? { hubExternal } : {}),
  });
};

const kiroEngineStatusHandler: Handler = (ctx, rawArgs, respond) => {
  const v = validateArgs(KiroEngineStatusArgs, rawArgs, "kiro_engine_status");
  if (!v.ok) { respond(null, v.error); return; }
  const status = kiroEngineStatus(kiroEngineCandidates(ctx.fleetConfig, ctx.classicChannels), { name: v.data.name });
  if (v.data.name && status.instances.length === 0) {
    respond(null, `'${v.data.name}' is not a kiro-cli instance in this fleet`);
    return;
  }
  respond(status);
};

/** General proposes; only the system platform callback can confirm. */
const proposeContactChange: Handler = async (ctx, raw, respond, meta) => {
  // Prism #4436 P3: field errors get the same localized sentence and next step as every other refusal.
  const parsed = ProposeContactChangeArgs.safeParse(raw);
  if (!parsed.success) { respond(null, contactProposalRefusal(parsed.error)); return; }
  // With request context on, the dispatch's originating call decides. Off (the default) there is none: the caller is
  // current while its daemon generation is the one that sent the call, the same fence as hub_report's.
  const name = meta?.instanceName, general = !!name && ctx.fleetConfig?.instances[name]?.general_topic === true;
  const bootSent = general && !meta.callerCurrent && !ctx.requestContextPolicy ? meta.sourceDaemonBootId ?? ctx.getDaemonBootId?.(name) : undefined;
  const callerCurrent = meta?.callerCurrent ?? (bootSent && ctx.getDaemonBootId ? () => ctx.getDaemonBootId!(name!) === bootSent : undefined);
  if (!name || !general || !callerCurrent?.()) {
    respond(null, "Only a current configured General may propose a contact change"); return;
  }
  if (!ctx.requestContactChange) { respond(null, "Contact proposals are unavailable; use the web Permissions or Authorizations page"); return; }
  try { respond(await ctx.requestContactChange(name, parsed.data.change, callerCurrent)); }
  catch (error) { respond(null, contactProposalRefusal(error)); }
};

/** M-3693: General reads what contact permissions hold (read-only). */
const contactState: Handler = async (ctx, raw, respond, meta) => {
  const parsed = validateArgs(ContactStateArgs, raw, "contact_state");
  if (!parsed.ok) { respond(null, parsed.error); return; }
  if (!meta?.instanceName || ctx.fleetConfig?.instances[meta.instanceName]?.general_topic !== true) {
    respond(null, "Only this fleet's configured General may read contact permissions"); return;
  }
  if (!ctx.contactState) { respond(null, "Contact permissions are unavailable here; the admin can see them in the web dashboard's Permissions / Authorizations pages"); return; }
  try { respond(ctx.contactState(parsed.data.agent)); }
  catch (error) { respond(null, `Could not read contact permissions (${(error as Error).message}); the admin can see them in the web dashboard's Permissions / Authorizations pages`); }
};

/** #2598 B2: a fleet admin confirms the kiro classic → TUI move. */
const migrateKiroInstance: Handler = async (ctx, rawArgs, respond) => {
  const v = validateArgs(MigrateKiroInstanceArgs, rawArgs, "migrate_kiro_instance");
  if (!v.ok) { respond(null, v.error); return; }
  const fm = ctx as unknown as { requestKiroMigration?(name: string, startFresh: boolean): Promise<{ ok: true; text: string; classic_conversation: string | null } | { ok: false; error: string }> };
  if (!fm.requestKiroMigration) { respond(null, "migrate_kiro_instance is not available here"); return; }
  const result = await fm.requestKiroMigration(v.data.name, v.data.start_fresh === true);
  if (!result.ok) { respond(null, result.error); return; }
  respond({ status: "awaiting_admin_confirmation", name: v.data.name, classic_conversation: result.classic_conversation, note: result.text });
};

const reconcileKiroInstance: Handler = async (ctx, rawArgs, respond) => {
  const v = validateArgs(ReconcileKiroInstanceArgs, rawArgs, "reconcile_kiro_instance");
  if (!v.ok) { respond(null, v.error); return; }
  const fm = ctx as unknown as { requestKiroReconciliation?(name: string, keep: string, archive: string, rollback?: string): Promise<{ ok: boolean; text?: string; error?: string }> };
  if (!fm.requestKiroReconciliation) { respond(null, "reconcile_kiro_instance is not available here"); return; }
  const r = await fm.requestKiroReconciliation(v.data.name, v.data.keep_session_id, v.data.archive_session_id, v.data.rollback_receipt);
  if (!r.ok) { respond(null, r.error); return; }
  respond({ status: "awaiting_admin_confirmation", name: v.data.name, keep_session_id: v.data.keep_session_id, archive_session_id: v.data.archive_session_id, note: r.text });
};

/** #1823: close one of the caller's own polls before its deadline; its results then go out as at the deadline. */
const closePoll: Handler = async (ctx, rawArgs, respond, meta) => {
  const v = validateArgs(ClosePollArgs, rawArgs, "close_poll");
  if (!v.ok) { respond(null, v.error); return; }
  const fm = ctx as unknown as { closePollEarly?(instance: string, id: string): Promise<{ ok: true; voted: number } | { ok: false; error: string }> };
  const instance = meta?.instanceName;                                     // whose polls: the instance's (as the reply recorded)
  if (!instance || !fm.closePollEarly) { respond(null, "close_poll is not available here"); return; }
  const r = await fm.closePollEarly(instance, v.data.poll_id);
  if (r.ok) respond({ closed: true, poll_id: v.data.poll_id, voted: r.voted });
  else respond(null, `close_poll: ${r.error}`);
};

/** M-4350 PR 2: an agent proposes a sub-topic of itself — a card in its web chat; a person's Start click opens it. */
const proposeSubTopic: Handler = (ctx, rawArgs, respond, meta) => {
  const v = validateArgs(ProposeSubTopicArgs, rawArgs, "propose_sub_topic");
  if (!v.ok) { respond(null, v.error); return; }
  const fm = ctx as unknown as { subTopics?(): import("./sub-topic-controller.js").SubTopicController };
  const instance = meta?.instanceName;                                     // the caller's own, never an argument
  if (!instance || !fm.subTopics) { respond(null, "propose_sub_topic is not available here"); return; }
  const r = fm.subTopics().propose(instance, v.data);
  if ("error" in r) respond(null, `propose_sub_topic: ${r.error}`);
  else respond({ proposed: true, id: r.id, note: "A card with Start and Not now is in your web chat. Nothing starts until a person clicks Start." });
};

/** M-3694 (S-265): General proposes an AgEnD update; nothing changes until a fleet admin confirms the card. */
const proposeUpdate: Handler = async (ctx, rawArgs, respond, meta) => {
  const v = validateArgs(ProposeUpdateArgs, rawArgs, "propose_update");
  if (!v.ok) { respond(null, v.error); return; }
  const fm = ctx as unknown as { requestUpdateProposal?(requester: string, at?: number): Promise<{ ok: true; text: string } | { ok: false; error: string }> };
  if (!fm.requestUpdateProposal || !meta?.instanceName) { respond(null, "propose_update is not available here"); return; }
  const at = v.data.at === undefined ? undefined : Date.parse(v.data.at);
  if (at !== undefined && !Number.isFinite(at)) { respond(null, "Not proposed: `at` must be an ISO date and time, e.g. 2026-11-28T03:00:00+08:00."); return; }
  const r = await fm.requestUpdateProposal(meta.instanceName, at);
  if (!r.ok) { respond(null, r.error); return; }
  respond({ status: "awaiting_admin_confirmation", note: r.text });
};

const getEffort: Handler = (ctx, rawArgs, respond, meta) => {
  const v = validateArgs(GetEffortArgs, rawArgs, "get_effort");
  if (!v.ok) { respond(null, v.error); return; }
  const name = v.data.name ?? meta?.instanceName;
  if (!name) { respond(null, "No instance name available"); return; }
  const fm = ctx as unknown as {
    effortLevelsFor?(n: string): string[];
    effortStrategyFor?(n: string): "runtime" | "restart" | "unsupported";
    resolveInstanceEffort?(n: string): { effort: string | null; source: string };
    observedEffortFor?(n: string): string | null;
    backendNameForInstance?(n: string): string;
  };
  const strategy = fm.effortStrategyFor?.(name) ?? "unsupported";
  const supported = strategy !== "unsupported";
  const levels = supported ? fm.effortLevelsFor?.(name) ?? [] : [];
  const resolved = fm.resolveInstanceEffort?.(name) ?? { effort: null, source: "unset" };
  respond({
    instance: name,
    backend: fm.backendNameForInstance?.(name) ?? null,
    // null (not "") when the CLI has none, so a caller can branch on it rather
    // than parse a sentinel string.
    effort: supported ? resolved.effort : null,
    source: supported ? resolved.source : "unsupported",
    // M-4466: with none set, the level the CLI reports in use (Claude Code's statusline); null when it reports none.
    observed_effort: supported && !resolved.effort ? fm.observedEffortFor?.(name) ?? null : null,
    available_levels: levels,
    // "restart" warns the agent that changing this costs a respawn — worth
    // knowing before it changes its own effort mid-task.
    change_strategy: strategy,
  });
};

const getUsage: Handler = async (ctx, rawArgs, respond) => {
  const v = validateArgs(GetUsageArgs, rawArgs, "get_usage");
  if (!v.ok) { respond(null, v.error); return; }
  try {
    // Same snapshot/cache as the web and slash command; only agent rendering differs.
    const { getUsageSnapshot } = await import("./usage/usage-api.js");
    const { agentUsage } = await import("./usage/agent-output.js");
    respond(agentUsage(await getUsageSnapshot(v.data.force === true, ctx.getActiveUsageProviderIds?.()), v.data.detail));
  } catch (err) {
    respond(null, `Usage fetch failed: ${(err as Error).message}`);
  }
};

/**
 * #2056: Settings → Web appearance for the user — get_web_settings / set_web_settings, through the page's own stores and
 * checks (web-settings-tools.ts). Who may call them is the tool profile (General, coordinator, full), at every sink.
 */
const getWebSettings: Handler = async (ctx, rawArgs, respond) => {
  const v = validateArgs(GetWebSettingsArgs, rawArgs, "get_web_settings");
  if (!v.ok) { respond(null, v.error); return; }
  if (!ctx.webSettings) { respond(null, "get_web_settings is unavailable on this fleet"); return; }
  const r = ctx.webSettings.read(v.data.person);
  if (r.ok) respond(r); else respond(null, `get_web_settings: ${r.error}${r.detail ? ` — ${r.detail}` : ""}`);
};
const setWebSettings: Handler = async (ctx, rawArgs, respond) => {
  // #2799: the Canvas Worker changes (effect, effect_slot, mod) left the schema with their code; a call that still names
  // one (a resumed session) gets the tool's own refusal, as while the effects were off — not a schema error.
  const raw = rawArgs as { person?: unknown; change?: { what?: unknown } } | null;
  if (ctx.webSettings && ["effect", "effect_slot", "mod"].includes(raw?.change?.what as string)) { respond(ctx.webSettings.change(raw!.person, { what: raw!.change!.what })); return; }
  const v = validateArgs(SetWebSettingsArgs, rawArgs, "set_web_settings");
  if (!v.ok) { respond(null, v.error); return; }
  if (!ctx.webSettings) { respond(null, "set_web_settings is unavailable on this fleet"); return; }
  try { respond(ctx.webSettings.change(v.data.person, v.data.change)); }
  catch (err) { respond(null, `set_web_settings failed: ${(err as Error).message}`); }
};

/**
 * #2001: the prompt-cache report for an agent. From the last scan (cacheReportPublished: in-memory ledgers, reused
 * for a minute) — no transcript read and no process on the fleet loop. Who sees what: cacheReportScope.
 */
const getCacheReport: Handler = async (ctx, rawArgs, respond, meta) => {
  const v = validateArgs(GetCacheReportArgs, rawArgs, "get_cache_report");
  if (!v.ok) { respond(null, v.error); return; }
  const caller = meta?.instanceName;
  if (!caller) { respond(null, "get_cache_report: the calling instance is unknown"); return; }
  if (!ctx.cacheReportPublished) { respond(null, "get_cache_report is unavailable on this fleet"); return; }
  const { resolveToolSet, cacheReportScope } = await import("./tool-permissions.js");
  const { cacheReportForTool } = await import("./cache-report-tool.js");
  const scope = cacheReportScope(resolveToolSet(ctx.fleetConfig?.instances[caller], caller));
  try {
    const out = cacheReportForTool(await ctx.cacheReportPublished(v.data.window ?? "7d"), { scope, caller, instance: v.data.instance, top: v.data.top });
    if ("error" in out && typeof out.error === "string") respond(null, out.error); else respond(out);
  } catch (err) {
    respond(null, `get_cache_report failed: ${(err as Error).message}`);
  }
};

/**
 * #2122: the usage report for an agent — the dashboard's Fleet → Usage, from the last scan (no transcript read). Who
 * sees what: cacheReportScope (its own row, or the fleet). A shared `basis` identifies every amount as the API-equivalent
 * at list price, not money spent. detail:true preserves the full legacy tool shape.
 */
const getUsageReport: Handler = async (ctx, rawArgs, respond, meta) => {
  const v = validateArgs(GetUsageReportArgs, rawArgs, "get_usage_report");
  if (!v.ok) { respond(null, v.error); return; }
  const caller = meta?.instanceName;
  if (!caller) { respond(null, "get_usage_report: the calling instance is unknown"); return; }
  if (!ctx.usageReport) { respond(null, "get_usage_report is unavailable on this fleet"); return; }
  const { resolveToolSet, cacheReportScope } = await import("./tool-permissions.js");
  const { usageRange, usageGroup } = await import("./usage-report.js");
  const scope = cacheReportScope(resolveToolSet(ctx.fleetConfig?.instances[caller], caller));
  if (scope === "own" && v.data.instance !== undefined && v.data.instance !== caller) { respond(null, "get_usage_report: an instance reads only its own row"); return; }
  const only = scope === "own" ? caller : v.data.instance;
  try {
    const r = await ctx.usageReport({ range: usageRange(v.data.range, v.data.from, v.data.to), group: scope === "own" ? "instance" : usageGroup(v.data.group), ...(only ? { only } : {}) });
    const { agentUsageReport } = await import("./usage/agent-output.js");
    respond(agentUsageReport(r, v.data.top, v.data.detail));
  } catch (err) {
    respond(null, `get_usage_report failed: ${(err as Error).message}`);
  }
};

/**
 * Enumerate a backend's models. Read-only and best-effort by design: the
 * catalog is an aid for picking a name, and AgEnD passes model strings through
 * to the CLI regardless, so an empty list is a reportable answer rather than an
 * error. The one real error is naming an instance that does not exist — that is
 * a mistake in the call, and silently answering with the fleet default backend
 * would hide it.
 */
const listModels: Handler = async (ctx, rawArgs, respond) => {
  const v = validateArgs(ListModelsArgs, rawArgs, "list_models");
  if (!v.ok) { respond(null, v.error); return; }
  const { backend, instance_name } = v.data;
  if (!ctx.listModelCatalog) { respond(null, "list_models is unavailable on this fleet"); return; }

  if (instance_name) {
    const known = Boolean(ctx.fleetConfig?.instances?.[instance_name])
      || (ctx.classicChannels?.getAll() ?? []).some(c => c.instanceName === instance_name);
    if (!known) { respond(null, `Instance not found: ${instance_name}`); return; }
  }
  try {
    respond(await ctx.listModelCatalog({ backend, instanceName: instance_name }));
  } catch (err) {
    respond(null, `Model listing failed: ${(err as Error).message}`);
  }
};

const getInstanceLogs: Handler = async (ctx, rawArgs, respond) => {
  const v = validateArgs(GetInstanceLogsArgs, rawArgs, "get_instance_logs");
  if (!v.ok) { respond(null, v.error); return; }
  const requestedLines = v.data.lines ?? 50;
  const lines = Math.min(requestedLines, MAX_INSTANCE_LOG_LINES);
  const capped = requestedLines > MAX_INSTANCE_LOG_LINES;
  try {
    // #1206: bounded async tail — never a whole-file sync read, so a
    // multi-MB pipe-pane log cannot block the event loop into an IPC timeout.
    const { readTailLines } = await import("./output-log-tail.js");
    const { join: joinPath } = await import("node:path");
    const instanceDir = joinPath(ctx.dataDir, "instances", v.data.name);
    const tail = await readTailLines(joinPath(instanceDir, "output.log"), lines);
    const notes: string[] = [];
    // #1582: faint text (a CLI's suggestion or placeholder) is marked, so it is never read as something typed.
    const { markFaintRuns, startsInsideFaint, FAINT_NOTE, FAINT_START_NOTE } = await import("./ansi-faint.js");
    const text = markFaintRuns(tail.text);
    if (text !== tail.text) notes.push(FAINT_NOTE);
    if (startsInsideFaint(tail.text)) notes.push(FAINT_START_NOTE);
    if (capped) notes.push(t("logs.capped_tail", MAX_INSTANCE_LOG_LINES));
    if (tail.truncated) notes.push("Showing a bounded tail of a large log; total line count unavailable.");
    if (tail.partial) notes.push("The tail holds a partial line: no line break in the scanned window.");
    respond({
      lines: text,
      total_lines: tail.totalLines,
      ...(notes.length > 0 ? { _note: notes.join(" ") } : {}),
    });
  } catch (err) {
    respond(null, `Cannot read logs for '${v.data.name}': ${(err as Error).message}`);
  }
};

/**
 * Prism #4561 R2: the Settings controls whose config key the fleet loader does not carry (Settings reads them from the
 * raw fleet.yaml; settings-registry.js names each control's key). An agent's settings read projects exactly these
 * leaves; a value that is not a scalar or a list of scalars is left out.
 */
export const RAW_SETTINGS_FIELDS: readonly string[] = [
  "hub_member.enabled", "hub_member.room_history",
  "startup.concurrency", "startup.stagger_delay_ms",
  "classic.admin_users", "classic.allowed_guilds",
  "classic_defaults.backend", "classic_defaults.reply_completion_guard", "classic_defaults.reply_triggers", "classic_defaults.tool_progress",
];   // Prism R3: Look (card.size, color/fx.show, widget.sidebar) is a web preference, not fleet.yaml — get_web_settings reads it
const scalar = (v: unknown): boolean => v === null || ["string", "number", "boolean"].includes(typeof v);
function rawSettingsFields(raw: Record<string, unknown>): Array<[string[], unknown]> {
  const out: Array<[string[], unknown]> = [];
  for (const field of RAW_SETTINGS_FIELDS) {
    const path = field.split(".");
    let v: unknown = raw;
    for (const step of path) v = v && typeof v === "object" && !Array.isArray(v) && Object.hasOwn(v, step) ? (v as Record<string, unknown>)[step] : undefined;
    if (v === undefined || !(scalar(v) || (Array.isArray(v) && v.every(scalar)))) continue;
    out.push([path, v]);
  }
  return out;
}

const getFleetConfig: Handler = (ctx, rawArgs, respond, meta) => {
  const v = validateArgs(GetFleetConfigArgs, rawArgs, "get_fleet_config");
  if (!v.ok) { respond(null, v.error); return; }
  // M-3694 (S-266): the Settings page's own read of fleet.yaml (everything but the agents, which `instance` reads),
  // credentials redacted for an agent (redactForAgent: by name and by shape). General's only: it reads what an administrator sees. Read-only.
  if (v.data.scope === "settings") {
    if (!isGeneralInstance(ctx.fleetConfig, meta?.instanceName ?? "")) { respond(null, "scope='settings' is General's; the person sees these in Settings."); return; }
    // Prism #4561 (R1, R2): what Settings reads — the resolved fleet view (/api/settings/fleet), plus the Settings
    // controls the loader does not carry, which Settings reads from the raw fleet.yaml (/api/settings/fleet/raw):
    // only those named fields (RAW_SETTINGS_FIELDS), never a whole raw block — unmodeled vendor or future data stays out.
    const { instances: _agents, ...rest } = (ctx.fleetConfig ?? {}) as Record<string, unknown>;
    let raw: Record<string, unknown> = {};
    try { raw = ((ctx as unknown as { getRawFleetConfig?(): Record<string, unknown> }).getRawFleetConfig?.() ?? {}) as Record<string, unknown>; } catch { raw = {}; }
    const view: Record<string, unknown> = { ...rest };
    for (const [field, value] of rawSettingsFields(raw)) {
      const [top, ...restPath] = field;
      if (Object.hasOwn(rest, top!)) continue;                                   // the resolved view already carries it
      let at = view;
      for (const step of [top!, ...restPath.slice(0, -1)]) {
        if (!Object.hasOwn(at, step)) Object.defineProperty(at, step, { value: {}, writable: true, enumerable: true, configurable: true });
        at = at[step] as Record<string, unknown>;
      }
      Object.defineProperty(at, restPath.at(-1)!, { value, writable: true, enumerable: true, configurable: true });
    }
    respond({ settings: redactForAgent(view), note: "Read-only. Credentials are redacted. A change: a tool that sets it, or the person in Settings (search with /)." });
    return;
  }
  if (v.data.scope === "instance") {
    if (!v.data.name) { respond(null, "name is required when scope='instance'"); return; }
    const cfg = ctx.fleetConfig?.instances[v.data.name];
    if (!cfg) { respond(null, `Instance '${v.data.name}' not found`); return; }
    // #4561 F1: credentials an agent never reads — by name, and by shape (webhooks, headers, URL userinfo and queries).
    const { agent_nonce: _agent, creator_nonce: _creator, ...visible } = cfg;
    respond({ name: v.data.name, config: redactForAgent(visible) });
  } else {
    respond({ defaults: redactForAgent(ctx.fleetConfig?.defaults ?? {}) });
  }
};

/** Issues the edit introduced, ignoring anything already wrong before it. */
function introducedErrors(before: ValidationResult, after: ValidationResult): ValidationResult["errors"] {
  const had = new Set(before.errors.map(issue => `${issue.path}\u0000${issue.message}`));
  return after.errors.filter(issue => !had.has(`${issue.path}\u0000${issue.message}`));
}

const updateInstanceConfig: Handler = async (ctx, rawArgs, respond, meta) => {
  // Check raw fields before Zod strips them. skipPermissions stays refused for
  // everyone. Changing an existing agent's tool_set stays General-only (#814).
  // create_instance and deploy_template keep the creator cap.
  if ((rawArgs as any)?.config?.skipPermissions !== undefined) {
    respond(null, "skipPermissions can only be changed by an administrator via Settings or fleet.yaml (privilege boundary, #804/#814)");
    return;
  }
  if ((rawArgs as any)?.config?.tool_set !== undefined && !isGeneralInstance(ctx.fleetConfig, meta?.instanceName ?? "")) {
    respond(null, "tool_set can only be changed by an administrator via Settings or fleet.yaml (privilege boundary, #804/#814)");
    return;
  }
  const target = (rawArgs as any)?.name, caller = meta?.instanceName ?? "";
  const instances = ctx.fleetConfig?.instances;
  const selfTarget = target === caller || (instances && typeof target === "string" &&
    Object.hasOwn(instances, target) && Object.hasOwn(instances, caller) && instances[target] === instances[caller]);
  if ((rawArgs as any)?.config?.tool_set !== undefined && selfTarget) {
    respond(null, "General cannot change its own tool_set through a tool; use Settings or fleet.yaml (privilege boundary, #804/#814)");
    return;
  }
  // M-4326: General's tool_set for a Windows agent goes on to its Windows request below (applied at once, validated there).
  // #3715 (M-2961): a ClassicBot room takes its AI account and nothing else. The raw keys decide (the schema strips
  // unknown ones), so an unsupported field is refused rather than dropped.
  if (typeof target === "string" && !(instances && Object.hasOwn(instances, target))
    && (ctx.classicChannels?.getAll() ?? []).some(channel => channel.instanceName === target)) {
    await updateClassicRoomProfile(ctx, target, (rawArgs as any)?.config, respond);
    return;
  }
  const v = validateArgs(UpdateInstanceConfigArgs, rawArgs, "update_instance_config");
  if (!v.ok) { respond(null, v.error); return; }
  // M-2239 P1-1: a Windows agent's settings belong to the administrator's dashboard, not to another agent.
  if (isWindowsInstance(ctx.fleetConfig?.instances?.[v.data.name])) {
    // #2942: only the web editor's settings (display_name, description, model), and only as a request an admin confirms
    // in General. Anything else, or a requester the fleet cannot attribute, stays refused.
    // The raw keys decide: the schema strips what it does not know (working_directory among them), so judging the parsed
    // config alone would let an unknown field through as an empty request.
    const rawConfig = ((rawArgs as any)?.config ?? {}) as Record<string, unknown>;
    const rawFields = Object.keys(rawConfig).filter(key => rawConfig[key] !== undefined);
    const editable = meta?.instanceName && isGeneralInstance(ctx.fleetConfig, meta.instanceName) ? WINDOWS_GENERAL_EDITABLE : WINDOWS_MCP_EDITABLE;
    if (rawFields.includes("tool_set") && editable === WINDOWS_MCP_EDITABLE) { respond(null, WINDOWS_TOOL_SET_REFUSED); return; }
    if (!ctx.requestWindowsConfig || !meta?.instanceName || !rawFields.length || rawFields.some(key => !editable.has(key))) { respond(null, WINDOWS_CONFIG_REFUSED); return; }
    try {
      const view = await ctx.requestWindowsConfig(meta.instanceName, v.data.name, Object.fromEntries(rawFields.map(key => [key, rawConfig[key]])));
      respond(windowsRequestAnswer(view));
    } catch (err) { respond(null, err instanceof Error ? err.message : WINDOWS_CONFIG_REFUSED); }
    return;
  }
  // M-3694 (S-263): effort, as the agent's Settings page and /effort set it (FleetManager.applyEffort: clamped to what
  // its CLI takes, saved, switched in the session or restarted). With a backend switch it rides the switch's own launch
  // check; with anything else it is its own call. Never the caller itself: a restart would end the turn asking.
  // Fable #4556: "a switch" is a backend that differs from the one the agent runs (the #1808 check below runs only
  // then); naming its current backend is no switch, so the effort rules here still apply.
  const effortTarget = ctx.fleetConfig?.instances && Object.hasOwn(ctx.fleetConfig.instances, v.data.name) ? ctx.fleetConfig.instances[v.data.name] : undefined;
  const effortBackendNow = (effortTarget as any)?.backend ?? ctx.fleetConfig?.defaults?.backend ?? "claude-code";
  const effortSwitch = v.data.config.backend !== undefined && v.data.config.backend !== effortBackendNow;
  if (v.data.config.effort !== undefined && !effortSwitch) {
    const others = Object.entries(v.data.config).filter(([key, value]) => key !== "effort" && value !== undefined && !(key === "backend" && value === effortBackendNow));
    if (others.length) { respond(null, "Set effort in its own update_instance_config call (or together with a backend switch)."); return; }
    if (selfTarget) { respond(null, "Not changed: an agent doesn't set its own effort (a restart would end this turn). The person sets it in Settings, or with /effort in its topic."); return; }
    const fm = ctx as unknown as { applyEffort?(n: string, level: string): Promise<string> };
    if (!fm.applyEffort) { respond(null, "Effort can't be set here"); return; }
    try { respond({ success: true, name: v.data.name, effort: v.data.config.effort, result: await fm.applyEffort(v.data.name, v.data.config.effort) }); }
    catch (err) { respond(null, `Failed to set effort: ${(err as Error).message}`); }
    return;
  }
  applyInstanceConfigPatch(ctx, v.data.name, v.data.config, respond);
};

/** Today's refusal (#3715 keeps it word for word for every key but a room's account). */
const CLASSIC_CONFIG_REFUSED = "This is a ClassicBot instance (managed in classicBot.yaml). Use set_display_name or set_description to configure it.";

/**
 * #3715: update_instance_config on a ClassicBot room. Only `config.backend_options.<backend>.credential_profile`; the
 * write and relaunch are the room's Settings save (switchClassicRoomProfile). The answer names the profile the room was
 * relaunched on, read back from its running daemon — not the one asked for.
 */
async function updateClassicRoomProfile(ctx: OutboundContext, name: string, rawConfig: unknown, respond: Respond): Promise<void> {
  const config = rawConfig && typeof rawConfig === "object" && !Array.isArray(rawConfig) ? rawConfig as Record<string, unknown> : {};
  const fields = Object.keys(config).filter(key => config[key] !== undefined);
  if (fields.length !== 1 || fields[0] !== "backend_options" || !ctx.switchClassicRoomProfile) { respond(null, CLASSIC_CONFIG_REFUSED); return; }
  let result: Awaited<ReturnType<NonNullable<OutboundContext["switchClassicRoomProfile"]>>>;
  try { result = await ctx.switchClassicRoomProfile(name, config.backend_options); }
  catch (err) { respond(null, `Failed to switch the room's account: ${(err as Error).message}`); return; }
  if (!result.ok) { respond(null, result.loginCommand ? `${result.error}:\n  ${result.loginCommand}` : result.error); return; }
  const running = targetState(ctx, name) === "running";
  const launched = running ? (ctx.credentialProfileOf?.(name, result.backend) ?? null) : undefined;
  respond({
    success: true,
    name,
    classic_room: result.channel,
    backend: result.backend,
    credential_profile: result.profile ?? "default",
    changed: result.changed,
    restarted: result.changed && running,
    ...(running
      ? { launched_profile: launched ?? "default", ...(launched !== result.profile ? { warning: `The room is running on "${launched ?? "default"}", not "${result.profile ?? "default"}".` } : {}) }
      : { note: `The room is ${targetState(ctx, name)}; it starts on this account next time.` }),
  });
}

/**
 * What update_instance_config merges into an instance — and, in-process only, what chat `/backend` (#1806) needs on
 * top: `null` for `model`/`effort` meaning "back to the inherited value", which no agent can send. An agent's `effort`
 * (M-3694) is a level only: alone it goes through applyEffort, with a backend switch through this write.
 */
export type InstanceConfigPatch = Omit<z.infer<typeof UpdateInstanceConfigArgs>["config"], "model" | "effort">
  & { model?: string | null; effort?: string | null };

/**
 * update_instance_config's write: one validated config write, rolled back whole on a refusal, then one relaunch when
 * the backend (fresh, #1217), a credential profile or backend_options changed. Answers through `respond` like the tool.
 */
export function applyInstanceConfigPatch(ctx: OutboundContext, name: string, patch: InstanceConfigPatch, respond: Respond): void {
  if(ctx.requestContextPolicy){const admission=ctx.requestContextCallAdmission;try{requireRequestContextPolicy(ctx,admission?.coverage==="covered"?admission.lease.snapshot.owner.instance:"","update_instance_config",{name,config:patch},admission);}catch(error){respond(null,(error as Error).message);return;}}
  const instances = ctx.fleetConfig?.instances;
  const inst = instances && Object.hasOwn(instances, name) ? instances[name] : undefined;
  if (isWindowsInstance(inst)) { respond(null, WINDOWS_CONFIG_REFUSED); return; }
  if (!inst) {
    const isClassic = (ctx.classicChannels?.getAll() ?? [])
      .some(channel => channel.instanceName === name);
    respond(null, isClassic
      ? CLASSIC_CONFIG_REFUSED
      : `Instance '${name}' not found in fleet config`);
    return;
  }
  // Read before anything is mutated: the switch is what decides whether the
  // next launch may resume, and by then `inst` already holds the new value.
  // The backend an instance runs: its own, else the fleet default (#1815 review: a Settings-created entry may omit it).
  const effectiveBackend = (): string => (inst as any).backend ?? ctx.fleetConfig?.defaults?.backend ?? "claude-code";
  const backendBefore = effectiveBackend();
  // #1808: a model and an effort name the backend they were chosen for. On a switch the new backend gets the ones
  // given — if it takes them, refused here before anything is written — or none of the instance's own (the inherited
  // value, else the CLI's default). Never the old backend's: codex launched with `--model opus` fails every turn.
  if (patch.backend !== undefined && patch.backend !== backendBefore) {
    const backendNew = patch.backend;
    // Only a backend AgEnD knows gets these checks; any other name is refused by validation below, as before (and a
    // "__proto__" or "toString" never reaches a lookup keyed by backend name).
    const known = KNOWN_BACKENDS.includes(backendNew);
    // The provider the new backend will run on (#1815 review): this patch's backend_options over the instance's, else
    // the fleet defaults' — a custom provider has its own catalog, which the account's list says nothing about.
    const options = mergeBackendOptions((inst as any).backend_options, patch.backend_options ?? {})[backendNew]
      ?? ctx.fleetConfig?.defaults?.backend_options?.[backendNew];
    const rawProvider = (options as { provider?: unknown } | undefined)?.provider;
    const provider = typeof rawProvider === "string" && rawProvider.trim() ? rawProvider.trim() : null;
    if (known && typeof patch.model === "string") {
      const verdict = ctx.backendModelVerdict?.(name, backendNew, patch.model, { provider });
      if (verdict && !verdict.ok) {
        respond(null, `Rejected: ${backendNew} does not take the model "${patch.model}". ${verdict.choices.length
          ? `Choose one of: ${verdict.choices.join(", ")}` : `No ${backendNew} model list is known yet`} — or leave model out for its default.`);
        return;
      }
    }
    if (known && typeof patch.effort === "string") {
      // The levels of the model that will run there (codex's differ per model): the one given, else the inherited one.
      const inheritedModel = (getEffectiveInstanceDefaults(ctx.fleetConfig?.defaults) as { model?: unknown }).model;
      const runs = typeof patch.model === "string" ? patch.model : typeof inheritedModel === "string" ? inheritedModel : null;
      const levels = ctx.backendEffortLevels?.(name, backendNew, runs);
      if (levels && !levels.includes(patch.effort)) {
        respond(null, levels.length
          ? `Rejected: ${backendNew} takes no effort "${patch.effort}" at launch on this host. Choose one of: ${levels.join(", ")} — or leave effort out for its default.`
          : `Rejected: ${backendNew} takes no effort at launch on this host — leave effort out.`);
        return;
      }
    }
    patch = { ...patch, model: patch.model === undefined ? null : patch.model, effort: patch.effort === undefined ? null : patch.effort };
  }
  const profileBefore = instanceCredentialProfile(inst, ctx.fleetConfig?.defaults, backendBefore);
  // Snapshot enough to undo the whole patch if validation refuses it.
  const beforeEdit = validateFleetConfig(ctx.fleetConfig as never);
  const beforeFields: Record<string, unknown> = {};
  for (const key of ["backend", "model", "effort", "auto_pause_after", "display_name", "description", "tool_set"] as const) {
    if (patch[key] !== undefined) beforeFields[key] = (inst as any)[key];
  }
  if (patch.backend !== undefined) (inst as any).backend = patch.backend;
  // null: the value this instance would have with no override of its own — what loading fleet.yaml gives it.
  const inherited = getEffectiveInstanceDefaults(ctx.fleetConfig?.defaults) as Record<string, unknown>;
  for (const key of ["model", "effort"] as const) {
    const value = patch[key];
    if (value === undefined) continue;
    if (value !== null) (inst as any)[key] = value;
    else if (inherited[key] !== undefined) (inst as any)[key] = inherited[key];
    else delete (inst as any)[key];
  }
  if (patch.auto_pause_after !== undefined) (inst as any).auto_pause_after = patch.auto_pause_after;
  if (patch.display_name !== undefined) (inst as any).display_name = patch.display_name;
  if (patch.description !== undefined) (inst as any).description = patch.description;
  if (patch.tool_set !== undefined) inst.tool_set = patch.tool_set;
  // backend_options is read when the CLI is launched, so a change to it is not
  // in effect until the instance restarts. Merged per backend namespace so
  // setting a kiro option cannot silently drop a codex one.
  const previousOptions = (inst as any).backend_options;
  let relaunchNeeded = false;
  if (patch.backend_options !== undefined) {
    const before = JSON.stringify(previousOptions ?? {});
    const merged = mergeBackendOptions(previousOptions, patch.backend_options);
    (inst as any).backend_options = merged;
    relaunchNeeded = JSON.stringify(merged) !== before;
  }

  // Validated here, not only on the Settings path: this handler writes the same
  // file, and a bad value used to be saved and then — because a changed option
  // restarts the instance — restarted into a spawn that could only fail. Only
  // errors this edit introduced count, so a fleet that was already imperfect
  // can still be edited.
  const rollback = () => {
    if (previousOptions === undefined) delete (inst as any).backend_options;
    else (inst as any).backend_options = previousOptions;
    for (const [key, value] of Object.entries(beforeFields)) {
      if (value === undefined) delete (inst as any)[key];
      else (inst as any)[key] = value;
    }
  };

  const after = validateFleetConfig(ctx.fleetConfig as never);
  const introduced = introducedErrors(beforeEdit, after);
  if (introduced.length) {
    rollback();
    respond(null, `Rejected: ${introduced.map(issue => `${issue.path}: ${issue.message}`).join("; ")}`);
    return;
  }

  const backendAfter = effectiveBackend();
  const profileAfter = instanceCredentialProfile(inst, ctx.fleetConfig?.defaults, backendAfter);
  const profileSwitched = profileAfter !== profileBefore;
  // #1217: a running CLI is the backend it was launched as. Saving a new
  // backend without a restart left the old CLI running under the new name, and
  // its session id was then handed to the new backend at the next start —
  // which can only fail (a Claude id given to muse is "session not found").
  // A switch restarts now, fresh: the other backend has no conversation here.
  const backendSwitched = backendAfter !== backendBefore;
  if (backendSwitched) relaunchNeeded = true;

  // Switching to a profile nobody has logged into does not start a signed-out
  // session — kiro-cli stops at "let's get you signed in!" and waits for a
  // keypress that is never coming, the startup budget kills it, and the daemon
  // restarts into the same prompt. Verified against kiro-cli 2.22.0 on a fresh
  // profile store. Refuse the switch while the config can still be undone, and
  // say what to run; the alternative is an agent that looks restarted and is
  // actually parked on a login screen.
  //
  // Only for a named target: going back to the shared login (profile null) is
  // the escape hatch from a bad switch and must never be the thing that is
  // blocked, and an unlogged shared store means the CLI was never set up at
  // all — a state that predates this feature.
  // #1806 review: a profile is a login of ONE backend — the same name under another backend is another store, so a
  // backend switch onto a named profile is checked too (claude-code "personal" says nothing about kiro-cli "personal").
  if ((profileSwitched || backendSwitched) && profileAfter) {
    // The same root the launcher resolves the profile under, so the store this
    // probes is the store the CLI will be pointed at.
    // M-4082: a profile with a saved setup-token or API key (not one that last failed) is signed in, as the launcher uses it.
    const login = credentialProfileSignIn(ctx.dataDir, backendAfter, profileAfter);
    if (login.state === "signed-out") {
      rollback();
      // #1699 part 2: a claude-code profile can also be signed in from chat, in the browser terminal.
      const fromChat = CHAT_PROFILE_LOGIN_BACKENDS.has(backendAfter) ? `\n  or from chat: /login ${backendAfter} ${profileAfter}` : "";
      respond(null, `Rejected: credential profile "${profileAfter}" has no ${backendAfter} login yet, and switching to it would leave the agent waiting at a sign-in prompt. Log it in first:\n  ${login.loginCommand}${fromChat}`);
      return;
    }
  }

  try {
    ctx.saveFleetConfig();
  } catch (err) {
    rollback();
    respond(null, `Failed to save config: ${(err as Error).message}`);
    return;
  }
  if (!relaunchNeeded) {
    respond({ success: true, name, applied: patch });
    return;
  }
  // Only a running instance is restarted. Switching the subscription of a
  // paused or stopped agent must not start it — restartSingleInstance is
  // stop-then-start and would — so the new credentials are read whenever it
  // next comes up on its own.
  const status = targetState(ctx, name);
  if (status !== "running") {
    // M-4314: an agent paused because its OLD login could not sign in is not waiting for that login any more. Its pause
    // becomes an ordinary one (the next message wakes it on the new login) and its Needs you item clears.
    const signInPauseLifted = status === "paused" && (profileSwitched || backendSwitched)
      && ctx.liftSignInPauseAfterLoginChange?.(name, { force: true }) === true;
    respond({
      success: true,
      name,
      applied: patch,
      restarted: false,
      note: signInPauseLifted
        ? `Instance is paused; its sign-in pause was for the previous login, so it is now an ordinary pause and the next message wakes it with the new ${backendSwitched ? "backend" : "backend_options"}.`
        : `Instance is ${status}; the new ${backendSwitched ? "backend" : "backend_options"} apply when it next starts.`,
      // M-5961: what becomes of the conversation, so that this answer is not taken for a clean switch.
      ...(profileSwitched && !backendSwitched && credentialSwitchCarriesConversation(backendAfter)
        ? { conversation_note: "The conversation is still under the previous account. AgEnD copies it to the new one right before the next start and resumes it there. If that can't be done, a new conversation begins, the agent's chat says so, and the earlier one is kept." }
        : profileSwitched && credentialSwitchStartsFresh(backendAfter) ? { conversation_note: "This CLI's conversation doesn't move with the account: the next start may begin a new one." } : {}),
      ...(signInPauseLifted ? { sign_in_pause_lifted: true } : {}),
    });
    return;
  }
  // A subscription switch is a new conversation, so take the outgoing one's
  // context while the daemon that holds it is still alive. It comes from the
  // daemon's in-memory ring buffer, not from the CLI's store — which matters
  // here, because the store the agent was talking into is the one being left
  // behind.
  // Only where the switch actually costs the conversation. Kiro keeps its
  // conversations inside the same database as the login, so a different
  // subscription is a different set of them and there is nothing to resume.
  // Codex keeps its login in one file beside conversation stores that carry no
  // account at all, so the same switch leaves the conversation exactly where it
  // was — taking a handover there would be describing a loss that did not
  // happen, and starting fresh would be causing one.
  const switchLosesConversation = profileSwitched && credentialSwitchStartsFresh(backendAfter);
  // #1753: Claude Code's conversation can go along — copied into the new profile and resumed there, between the old
  // CLI's stop and the new one's start (the restart does it, and says how it went). The handover is still taken now,
  // while the daemon that holds it is alive: it is what the new session gets if the copy cannot be made.
  const carry = profileSwitched && !backendSwitched && credentialSwitchCarriesConversation(backendAfter)
    ? { backend: backendAfter, from: profileBefore, to: profileAfter, result: null as CarryResult | null }
    : null;
  const handover = switchLosesConversation
    ? (ctx.lifecycle.daemons.get(name)?.collectHandoverContext() ?? "")
    : "";

  // Saving without restarting would report a subscription switch that has not
  // happened — the running CLI keeps the credentials it was launched with.
  // A switch that cannot take the conversation along starts fresh: the new store
  // has no conversation for this directory, so resuming can only spend the
  // resume startup budget waiting for something that is not there.
  const antigravitySwitch = profileSwitched && !backendSwitched && backendAfter === "antigravity"
    ? { from: profileBefore, to: profileAfter }
    : undefined;
  ctx.restartSingleInstance(
    name,
    carry ? { carry }
      : switchLosesConversation || backendSwitched ? { freshStart: true }
      : antigravitySwitch ? { antigravitySwitch }
      : undefined,
  ).then(
    async () => {
      const carried = carry?.result?.carried === true;
      const handoverChars = carried || carry?.result?.carried === false && carry.result.elsewhere ? 0 : await deliverProfileHandover(ctx, name, profileBefore, profileAfter, handover);
      respond({
        success: true,
        name,
        applied: patch,
        restarted: true,
        ...(backendSwitched ? { backend_switched: true, conversation_carried_over: false } : {}),
        ...(profileSwitched
          ? {
              credential_profile_switched: true,
              // Stated, not promised: whether codex will pick a thread back up
              // across accounts is the thing nobody has been able to test yet,
              // so this says where the history lives rather than what will
              // happen when the agent reaches for it.
              conversation_carried_over: carried || !switchLosesConversation,
              ...(carried
                ? carry?.result?.carried && carry.result.inPlace ? { conversation_note: "The agent went on with its conversation, which was already under this profile. Nothing was copied." }
                : { conversation_note: "The conversation was copied into the new profile and resumed there (the old profile keeps its own copy). The switch does not by itself make the prompt cache cold: within the same cache scope (organization, and workspace where the provider isolates them) an unchanged model and prompt prefix are usually reused. The next reply may rebuild it (one slower, full-price turn) when the scope, the model or the profile's settings differ, or the cache has expired." }
                : switchLosesConversation
                ? { handover_chars: handoverChars, ...(carry?.result && !carry.result.carried ? { carry_failed: carry.result.reason } : {}) }
                : { conversation_note: `${backendAfter} keeps its history outside the login, so it is shared across profiles; switching back to a profile returns to the same history.` }),
            }
          : {}),
      });
    },
    (err: unknown) => respond({
      success: true,
      name,
      applied: patch,
      restarted: false,
      warning: `Config saved, but the restart failed: ${(err as Error).message}. The new backend_options take effect on the next start.`,
    }),
  );
}

/**
 * backend_options merged per backend namespace, so setting a kiro option cannot silently drop a codex one. A merge
 * cannot express removal, so null (or "") means "drop this key" — that is how an agent goes back to the fleet's
 * default login.
 */
function mergeBackendOptions(
  previous: Record<string, Record<string, unknown>> | undefined, patch: Record<string, Record<string, unknown>>,
): Record<string, Record<string, unknown>> {
  const merged: Record<string, Record<string, unknown>> = { ...(previous ?? {}) };
  for (const [backendName, options] of Object.entries(patch)) {
    const namespace: Record<string, unknown> = { ...(merged[backendName] ?? {}), ...options };
    for (const [key, value] of Object.entries(options)) {
      if (value === null || value === "") delete namespace[key];
    }
    if (Object.keys(namespace).length) merged[backendName] = namespace;
    else delete merged[backendName];
  }
  return merged;
}

/** Long enough for the relaunched CLI to be listening; matches replace_instance. */
export const PROFILE_HANDOVER_SETTLE_MS = 3_000;

/**
 * Hand the outgoing conversation's intent to the session that replaces it.
 *
 * Kiro keeps conversations in the same database as the login, so a different
 * subscription is a different set of conversations and there is nothing to
 * continue — the agent wakes up with no memory of what it was doing. This is
 * the same `[system:handover]` path `replace_instance` uses, and it says the
 * subscription changed rather than pretending the conversation survived.
 *
 * Returns how many characters were delivered; 0 when there was nothing to say
 * or nobody to say it to. Never throws: a missed handover costs context, and
 * failing the switch over it would be worse.
 */
async function deliverProfileHandover(
  ctx: OutboundContext,
  name: string,
  from: string | null,
  to: string | null,
  context: string,
): Promise<number> {
  if (!context) return 0;
  try {
    // The CLI is launched but not yet at its prompt; the same settle the
    // replace path uses before its first delivery.
    await new Promise(r => setTimeout(r, PROFILE_HANDOVER_SETTLE_MS));
    const ipc = ctx.instanceIpcClients.get(name);
    if (!ipc) return 0;
    const describe = (profile: string | null) => profile ?? "the default login";
    ipc.send({
      type: "fleet_inbound",
      content: `[system:handover]\nYour subscription changed from ${describe(from)} to ${describe(to)}. `
        + `That is a different credential store, so this is a brand new session — the previous conversation did not carry over and cannot be resumed.\n\n`
        + `${context}\n\nPick the work up from this context. Do NOT reply to this message — wait for the next user message.`,
      meta: { from_instance: "system", source: "handover", user: "system", ts: new Date().toISOString(), chat_id: "", thread_id: "" },
    });
    return context.length;
  } catch {
    return 0;
  }
}


const updateFleetDefaults: Handler = (ctx, rawArgs, respond) => {
  const v = validateArgs(UpdateFleetDefaultsArgs, rawArgs, "update_fleet_defaults");
  if (!v.ok) { respond(null, v.error); return; }
  if (!ctx.fleetConfig) { respond(null, "No fleet config loaded"); return; }
  const defaults = ctx.fleetConfig.defaults ?? {};
  const patch = v.data.defaults;
  // #4559 (Prism): a save that fails leaves the live defaults as they were (the board reads its switch and leader there).
  const hadDefaults = ctx.fleetConfig.defaults !== undefined, defaultsBefore = structuredClone(defaults);
  // Checked before anything is touched: a refusal writes nothing, in memory either.
  if (patch.task_board_leader !== undefined && patch.task_board_leader !== null && !Object.hasOwn(ctx.fleetConfig.instances ?? {}, patch.task_board_leader)) {
    respond(null, `Not changed: '${patch.task_board_leader}' isn't one of this fleet's instances.`);
    return;
  }
  if (patch.backend !== undefined) (defaults as any).backend = patch.backend;
  if (patch.model !== undefined) (defaults as any).model = patch.model;
  if (patch.auto_pause_after !== undefined) (defaults as any).auto_pause_after = patch.auto_pause_after;
  if (patch.max_cross_instance_message_bytes !== undefined) {
    defaults.max_cross_instance_message_bytes = patch.max_cross_instance_message_bytes;
  }
  // M-3694 (S-264): the task board for every agent (defaults.dashboard.task_board: unset is on, false is off), and its
  // leader (defaults.task_board.leader: an instance of this fleet; null removes it). Both are read at each use.
  const notes: string[] = [];
  if (patch.task_board_on !== undefined) {
    const dashboard = { ...((defaults as any).dashboard ?? {}) } as Record<string, unknown>;
    if (patch.task_board_on) delete dashboard.task_board; else dashboard.task_board = false;
    if (Object.keys(dashboard).length) (defaults as any).dashboard = dashboard; else delete (defaults as any).dashboard;
    notes.push("Each agent's tool menu shows the change from its next start; the board itself follows at once.");
  }
  if (patch.task_board_leader !== undefined) {
    const board = { ...((defaults as any).task_board ?? {}) } as Record<string, unknown>;
    if (patch.task_board_leader === null) delete board.leader; else board.leader = patch.task_board_leader;
    if (Object.keys(board).length) (defaults as any).task_board = board; else delete (defaults as any).task_board;
  }
  (ctx.fleetConfig as any).defaults = defaults;
  try {
    ctx.saveFleetConfig();
    // After the save: the instance map is defaults-expanded and re-resolved from the YAML by it, so an agent still
    // off once the defaults say on is off by its own setting (before it, every agent still showed the old default).
    if (patch.task_board_on === true) {
      const ownOff = Object.entries(ctx.fleetConfig.instances ?? {}).filter(([, inst]) => (inst as { dashboard?: { task_board?: unknown } })?.dashboard?.task_board === false).map(([name]) => name);
      if (ownOff.length) notes.unshift(`These keep it off by their own setting: ${ownOff.join(", ")}.`);
    }
    respond({ success: true, applied: patch, ...(notes.length ? { notes } : {}) });
  } catch (err) {
    for (const key of Object.keys(defaults)) delete (defaults as Record<string, unknown>)[key];
    Object.assign(defaults, defaultsBefore);
    if (hadDefaults) (ctx.fleetConfig as any).defaults = defaults; else delete (ctx.fleetConfig as any).defaults;
    respond(null, `Failed to save config: ${(err as Error).message}`);
  }
};

/** Wrap send_to_instance with pre-filled metadata fields. */
function wrapAsSend<T>(
  schema: z.ZodType<T>,
  toolName: string,
  buildArgs: (args: T) => { targetName: string; body: string; kind: string; reply: boolean; summary: string },
  warnMissing?: (ctx: OutboundContext, args: T, meta: OutboundMeta) => void,
): Handler {
  return (ctx, rawArgs, respond, meta) => {
    const v = validateArgs(schema, rawArgs, toolName);
    if (!v.ok) { respond(null, v.error); return; }
    if (warnMissing) warnMissing(ctx, v.data, meta);
    const { targetName, body, kind, reply, summary } = buildArgs(v.data);
    // Forward correlation_id verbatim if the caller supplied one.
    const extra = (v.data as { correlation_id?: string }).correlation_id
      ? { correlation_id: (v.data as { correlation_id?: string }).correlation_id }
      : {};
    const newArgs = {
      ...extra,
      detail: (v.data as { detail?: boolean }).detail,
      instance_name: targetName,
      message: body,
      ...((v.data as { steer?: boolean }).steer !== undefined
        ? { steer: (v.data as { steer?: boolean }).steer }
        : {}),
      request_kind: kind,
      requires_reply: reply,
      task_summary: summary,
      ...((v.data as { forwards?: string[] }).forwards !== undefined
        ? { forwards: (v.data as { forwards?: string[] }).forwards } : {}),
    };
    // Re-dispatch through the handler map
    return sendToInstance(ctx, newArgs, respond, meta);
  };
}

const requestInformation = wrapAsSend(
  RequestInformationArgs,
  "request_information",
  ({ target_instance, question, context }) => ({
    targetName: target_instance,
    body: context ? `${question}\n\nContext: ${context}` : question,
    kind: "query", reply: true,
    summary: question.slice(0, 120),
  }),
);

const delegateTask = wrapAsSend(
  DelegateTaskArgs,
  "delegate_task",
  ({ target_instance, task, success_criteria, context }) => {
    let body = task;
    if (success_criteria) body += `\n\nSuccess criteria: ${success_criteria}`;
    if (context) body += `\n\nContext: ${context}`;
    return { targetName: target_instance, body, kind: "task", reply: true, summary: task.slice(0, 120) };
  },
);

const reportResultSend = wrapAsSend(
  ReportResultArgs,
  "report_result",
  ({ target_instance, summary, artifacts }) => {
    let body = summary;
    if (artifacts) body += `\n\nArtifacts: ${artifacts}`;
    return { targetName: target_instance, body, kind: "report", reply: false, summary: summary.slice(0, 120) };
  },
  (ctx, args, meta) => {
    if (!args.correlation_id) {
      ctx.logger.warn({ instanceName: meta.instanceName, targetName: args.target_instance }, "report_result called without correlation_id");
    }
  },
);

/** report_result: its Hub-only fields are checked for the target first (another target carrying any is refused). */
const reportResult: Handler = (ctx, rawArgs, respond, meta) => {
  const v = validateArgs(ReportResultArgs, rawArgs, "report_result");
  if (!v.ok) { respond(null, v.error); return; }
  const parsed = parseHubReportExtras(v.data.target_instance, v.data);
  if (!parsed.ok) { respond(null, parsed.message); return; }
  return reportResultSend(ctx, rawArgs, respond, Object.keys(parsed.extras).length ? { ...meta, hubExtras: parsed.extras } : meta);
};

/** #2942: the settings an agent may ask to change on a Windows agent — the web editor's, of those the MCP schema offers. */
const WINDOWS_MCP_EDITABLE = new Set(["display_name", "description", "model"]);
/** #2942 / M-4326: an agent's Windows request as it stands — `direct` when General's own authority decided it at once. */
export interface WindowsRequestView { id: string; state: string; direct?: true; agent?: string;
  outcome?: { message?: string; reason_code?: string; detail?: string } | null }
/** M-4326: General's own request may also set the agent's tool_set (its direct authority, M-2721, Windows agents included). */
const WINDOWS_GENERAL_EDITABLE = new Set([...WINDOWS_MCP_EDITABLE, "tool_set"]);
/**
 * #2942: what the agent hears about its request — held for General, or the state it already reached (a repeat).
 * M-4326: General's own request was applied at once (`direct`): its outcome, never "pending".
 */
function windowsRequestAnswer(view: WindowsRequestView): Record<string, unknown> {
  if (view.direct) {
    const outcome = view.outcome;
    return view.state === "applied"
      ? { request_id: view.id, state: "applied", ...(view.agent ? { name: view.agent } : {}), message: `Applied: ${outcome?.message ?? "done"} (General's own authority; no confirmation was needed).` }
      : { request_id: view.id, state: view.state, ...(outcome?.reason_code ? { reason: outcome.reason_code } : {}),
        message: `Not applied: ${outcome?.message ?? view.state}${outcome?.detail ? ` (${outcome.detail})` : ""}` };
  }
  return view.state === "pending"
    ? { pending_id: view.id, state: "pending", message: "pending — waiting for a fleet admin to confirm (in General; on a fleet with no chat connection, the owner in the web dashboard's Needs you). Nothing is changed until then." }
    // alpha.2 polish: the same request again (an identical request is answered by the one already decided, for about ten
    // minutes) — say what to do instead of repeating it.
    : { pending_id: view.id, state: view.state, message: view.state === "applied" || view.state === "applying"
      ? `This identical request is already ${view.state}; nothing more is needed.`
      : `This identical request was already ${view.state}. Asking the same thing again gets the same answer: change something (the name, the folder or the model) to ask again, or try again in about ten minutes.` };
}

/** Caller profile vs the profile this write would leave behind. General is uncapped. */
function toolSetGrantError(ctx: OutboundContext, caller: string, explicit: unknown, defaultsToolSet: unknown): string | null {
  const instances = ctx.fleetConfig?.instances;
  const creatorConfig = caller && instances && Object.hasOwn(instances, caller) ? instances[caller] : undefined;
  return toolSetGrantRefusal({
    caller,
    creator: caller ? resolveToolSet(creatorConfig, caller) : undefined,
    explicit,
    defaultsToolSet,
    isGeneral: !!caller && isGeneralInstance(ctx.fleetConfig, caller),
  });
}

const createInstance: Handler = async (ctx, rawArgs, respond, meta) => {
  // skipPermissions stays refused for everyone, before passthrough can reach the
  // lifecycle. tool_set may be set up to the caller's own profile.
  if ((rawArgs as any)?.skipPermissions !== undefined) {
    respond(null, "tool_set and skipPermissions can only be changed by an administrator via Settings or fleet.yaml (privilege boundary, #804/#814)");
    return;
  }
  // #2942: a Windows agent from an agent's request is only ever held as a pending change for a fleet admin's General card.
  // M-4326: except General's own, which applies at once (its tool_set included); FleetManager decides it by the caller.
  if ((rawArgs as any)?.runtime === "windows") {
    if ((rawArgs as any)?.tool_set !== undefined && !(meta?.instanceName && isGeneralInstance(ctx.fleetConfig, meta.instanceName))) { respond(null, WINDOWS_TOOL_SET_REFUSED); return; }
    // #5051 review: reporting lines are for ordinary agents' creates; a Windows request gets no default and no parent.
    const { reports_to: windowsParent, ...windowsArgs } = rawArgs as Record<string, unknown>;
    if (windowsParent !== undefined && windowsParent !== null) { respond(null, WINDOWS_REPORTS_TO_REFUSED); return; }
    if (!ctx.requestWindowsCreate || !meta?.instanceName) { respond(null, WINDOWS_CREATE_REFUSED); return; }
    try { respond(windowsRequestAnswer(await ctx.requestWindowsCreate(meta.instanceName, windowsArgs))); }
    catch (err) { respond(null, err instanceof Error ? err.message : WINDOWS_CREATE_REFUSED); }
    return;
  }
  const createCaller = meta?.instanceName ?? "";
  const createGrant = toolSetGrantError(ctx, createCaller, (rawArgs as any)?.tool_set, ctx.fleetConfig?.defaults?.tool_set);
  if (createGrant) { respond(null, createGrant); return; }
  // M-2239 P1-1: sandbox is the Windows runtime's alone; without that runtime it is refused as before.
  if ((rawArgs as any)?.sandbox !== undefined) { respond(null, WINDOWS_CREATE_REFUSED); return; }
  const v = validateArgs(CreateInstanceArgs, rawArgs, "create_instance");
  if (!v.ok) { respond(null, v.error); return; }
  // #5051: an agent's new instance reports to it unless the call names another parent or null.
  if (v.data.reports_to === undefined) v.data.reports_to = defaultReportsTo(ctx, meta?.instanceName);
  // Reject dangerous working directories
  const dir = v.data.directory;
  if (dir) {
    const resolved = dir.replace(/^~/, process.env.HOME || "/root").replace(/\/+$/, "");
    const dangerous = [".", "./", "/", process.env.HOME || "/root", "/root"];
    if (dangerous.includes(resolved) || resolved === "") {
      respond(null, `⛔ Dangerous working_directory "${dir}" — would pollute global config. Use a dedicated subdirectory.`);
      return;
    }
  }
  const callerAdapterId = meta?.instanceName ? ctx.getWorldForInstance?.(meta.instanceName)?.id : undefined;
  if (isGeneralInstance(ctx.fleetConfig, meta?.instanceName ?? "")) {
    // Out-of-band authenticated identity: raw passthrough fields cannot choose
    // the protected target. The lifecycle checks the final allocated name.
    await ctx.lifecycle.handleCreate(v.data, respond, callerAdapterId, undefined, meta.instanceName, meta.instanceName);
  } else if (meta?.instanceName) await ctx.lifecycle.handleCreate(v.data, respond, callerAdapterId, undefined, undefined, meta.instanceName);
  else await ctx.lifecycle.handleCreate(v.data, respond, callerAdapterId);
};

export const WINDOWS_REPORTS_TO_REFUSED = "reports_to is not available when creating a Windows agent. After it's created, set its reports_to in Settings › Advanced › Configuration editor.";

/**
 * #5051: the creating agent, when it is an instance of this fleet. General is the front desk, not a manager: its
 * creations stay top-level (leader 12-10). Anyone else's create has no default parent.
 */
function defaultReportsTo(ctx: Pick<OutboundContext, "fleetConfig">, caller: string | undefined): string | undefined {
  if (!caller || !Object.hasOwn(ctx.fleetConfig?.instances ?? {}, caller) || isGeneralInstance(ctx.fleetConfig, caller)) return undefined;
  return caller;
}

function manageInstanceGrant(ctx: OutboundContext, caller: string, target: string): false | "self" | "general" | (() => boolean) {
  if (caller && caller === target) return "self";
  const instances = ctx.fleetConfig?.instances;
  if (instances && Object.hasOwn(instances, caller) && instances[caller]?.general_topic === true) return "general";
  return creatorGrant(() => ctx.fleetConfig?.instances, caller, target) ?? false;
}

const deleteInstance: Handler = async (ctx, rawArgs, respond, meta) => {
  const v = validateArgs(DeleteInstanceArgs, rawArgs, "delete_instance");
  if (!v.ok) { respond(null, v.error); return; }
  const caller = meta.instanceName;
  const grant = manageInstanceGrant(ctx, caller, v.data.name);
  if (!grant) {
    respond(null, `delete_instance denied: '${caller}' may delete only itself and the agents it created (General may delete any)`);
    return;
  }
  if (typeof grant === "function") await ctx.lifecycle.handleDelete(v.data, respond, grant);
  else await ctx.lifecycle.handleDelete(v.data, respond);
};

const replaceInstance: Handler = async (ctx, rawArgs, respond, meta) => {
  const v = validateArgs(ReplaceInstanceArgs, rawArgs, "replace_instance");
  if (!v.ok) { respond(null, v.error); return; }
  const caller = meta.instanceName, target = v.data.name;
  const instances = ctx.fleetConfig?.instances;
  const entry = instances && Object.hasOwn(instances, target) ? instances[target] : undefined;
  if (isWindowsInstance(entry)) { respond(null, WINDOWS_CONFIG_REFUSED); return; }
  const grant = manageInstanceGrant(ctx, caller, target);
  if (!grant) {
    respond(null, `replace_instance denied: '${caller}' may replace only itself and the agents it created (General may replace other agents)`);
    return;
  }
  const callerEntry = instances?.[caller];
  const stillGranted = typeof grant === "function" ? grant : () =>
    ctx.fleetConfig?.instances[target] === entry && (grant === "self" ||
      (ctx.fleetConfig?.instances[caller] === callerEntry && callerEntry?.general_topic === true));
  await ctx.lifecycle.handleReplace(v.data, respond, stillGranted);
};

const broadcast: Handler = async (ctx, rawArgs, respond, meta) => {
  const roomTurn = ctx.captureRoomTurn?.(meta.instanceName);
  const v = validateArgs(BroadcastArgs, rawArgs, "broadcast");
  if (!v.ok) { respond(null, v.error); return; }
  const { message, targets, team: teamName, tags: filterTags, task_summary, request_kind, requires_reply, all } = v.data;
  if (ctx.hubContactRestricted?.(meta.instanceName)) { respond(null, hubContactRefusal(ctx, meta.instanceName)); return; }
  if (rejectOversizedCrossInstanceMessage(ctx, message, respond)) return;
  // M-4098: every running instance only on an explicit all:true; an empty list is no list.
  const scoped = !!teamName || !!targets?.length || !!filterTags?.length;
  if (!scoped && !all) { respond(null, "broadcast needs recipients: pass team, targets or tags, or all: true to reach every running instance. Nothing was sent."); return; }
  if (scoped && all) { respond(null, "broadcast: all: true cannot be combined with team, targets or tags. Nothing was sent."); return; }

  const senderLabel = meta.senderSessionName ?? meta.instanceName;
  const operationId = ctx.admitDurableDelivery ? meta.operationId ?? randomUUID() : meta.operationId;
  const senderDisplay = ctx.fleetConfig?.instances[senderLabel]?.display_name;
  // One message id for this broadcast — every target's row shares it (delivery_status by message_id finds them all) —
  // and no other broadcast's: a millisecond alone is not unique (#2295 review; the search index keys on it).
  const broadcastMessageId = `bcast-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const makeBroadcastMeta = (correlationId: string, messageId = broadcastMessageId): Record<string, string> => {
    const ipcMeta: Record<string, string> = {
      chat_id: "", message_id: messageId, user: `instance:${senderLabel}`,
      user_id: `instance:${senderLabel}`, ts: new Date().toISOString(), thread_id: "",
      from_instance: senderLabel, correlation_id: correlationId,
    };
    if (request_kind) ipcMeta.request_kind = request_kind;
    if (requires_reply != null) ipcMeta.requires_reply = String(requires_reply);
    if (task_summary) ipcMeta.task_summary = task_summary;
    if (senderDisplay && senderDisplay !== senderLabel) ipcMeta.from_display = senderDisplay;
    return ipcMeta;
  };
  // Validate once before dispatching any target. The placeholders are the
  // longest values generated below, so every real per-target envelope fits if
  // this one does. Keeping this outside the loop prevents partial broadcasts.
  if (rejectOversizedCrossInstanceEnvelope(
    message,
    makeBroadcastMeta("bcast-9999999999999-zzzzzz", "bcast-9999999999999-zzzzzz"),
    respond,
    "either",
  )) return;

  // Resolve target list: team, explicit targets, tag filter, or all running
  let targetNames: string[];
  if (teamName) {
    const teamDef = ctx.fleetConfig?.teams?.[teamName];
    if (!teamDef) { respond(null, `Team not found: ${teamName}`); return; }
    // Silently skip members that are not currently running
    targetNames = teamDef.members.filter(n => n !== meta.instanceName && n !== senderLabel && ctx.instanceIpcClients.has(n));
  } else if (targets?.length) {
    targetNames = targets;
  } else if (filterTags?.length) {
    // Filter by tags from fleet config
    targetNames = Object.entries(ctx.fleetConfig?.instances ?? {})
      .filter(([name, config]) => name !== meta.instanceName && name !== senderLabel
        && config.tags?.some((t: string) => filterTags.includes(t)))
      .map(([name]) => name);
  } else {
    targetNames = [...ctx.instanceIpcClients.keys()].filter(n => n !== meta.instanceName && n !== senderLabel);
  }

  // Fire-and-queue, same rationale as send_to_instance: a broadcast awaiting every
  // target's idle gate blocked for as long as the BUSIEST recipient. Connectivity
  // is decided synchronously (that's the real failure), delivery runs in background.
  const sentTo: string[] = [];
  const deliveryIds: string[] = [];
  const sentMeta = new Map<string, Record<string, string>>();
  const failed: string[] = [];
  const limited: string[] = [];
  const held: Array<{ target: string; authorization_id: string; authorization_state: string }> = [];
  for (const targetName of targetNames) {
    const hostInstance = ctx.instanceIpcClients.has(targetName) ? targetName : externalSessionHost(ctx, targetName);
    if (!hostInstance || !ctx.instanceIpcClients.has(hostInstance)) { failed.push(targetName); continue; }

    const correlationId = `bcast-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const ipcMeta = makeBroadcastMeta(correlationId);

    const payload = { type: "fleet_inbound", targetSession: targetName, content: message, meta: ipcMeta };
    let duplicate = false;
    if (ctx.admitDurableDelivery) {
      try {
        const receipt = ctx.admitDurableDelivery({
          operationId: operationId!,
          sourceDaemonBootId: meta.sourceDaemonBootId ?? ctx.getDaemonBootId?.(meta.instanceName),
        ...(roomTurn ? { roomTurn } : {}),
          sourceInstance: meta.instanceName,
          targetInstance: hostInstance,
          targetSession: targetName,
          kind: "broadcast",
          correlationId,
          correlationExplicit: false,
          payload,
        });
        duplicate = receipt.duplicate === true;
        deliveryIds.push(receipt.deliveryId);
      } catch (err) {
        if (err instanceof ContactHeldError) {
          held.push({ target: targetName, authorization_id: err.result.authorization_id, authorization_state: err.result.authorization_state });
          continue;
        }
        if (err instanceof Error && err.message === "room-writer-capacity") limited.push(targetName);
        else ctx.logger.error({ err, target: targetName, source: meta.instanceName }, "Durable broadcast admission failed closed");
        failed.push(targetName);
        continue;
      }
    } else {
      // Standalone handler harnesses retain the legacy path.
      void deliverCrossInstanceWithRetry(
        ctx,
        hostInstance,
        targetName,
        senderLabel,
        correlationId,
        payload,
      );
    }
    sentTo.push(targetName);
    // #2293: indexed as the outbox keeps it — a retried call the outbox admitted before keeps the first call's row.
    if (!duplicate) sentMeta.set(targetName, ipcMeta);
  }

  ctx.logger.info(`📢 ${senderLabel} broadcast to ${sentTo.length} instances: ${(message).slice(0, 80)}`);
  const summary = task_summary || message.slice(0, 200);
  for (const target of sentTo) {
    ctx.eventLog?.logActivity("message", senderLabel, summary, target);
    const sent = sentMeta.get(target);
    if (sent) ctx.indexCrossInstance?.({ messageId: sent.message_id, from: senderLabel, to: target, kind: sent.request_kind ?? "broadcast",
      correlationId: sent.correlation_id, taskSummary: task_summary, content: message, ts: sent.ts });
  }
  // Mirror Topic is user-facing: display labels, never long ids (#1301),
  // unique across the fleet (#1305 P2-1).
  const bLabels = assignDisplayLabels(Object.keys(ctx.fleetConfig?.instances ?? {}).map((name) => ({
    name,
    displayName: ctx.fleetConfig?.instances[name]?.display_name,
  })));
  const bDisplay = (name: string) =>
    bLabels.get(name) ?? displayInstanceName(name, ctx.fleetConfig?.instances[name]?.display_name);
  ctx.queueMirrorMessage?.(`📢 ${bDisplay(senderLabel)} → [${sentTo.map(bDisplay).join(", ")}]: ${truncatePreview(hideInternalMessageIds(message), 500)}`);
  const limit = limited.length ? { approval_limit: { targets: limited, message: t("contact.roomWriterLimit") } } : {};
  respond(v.data.detail ? {
    ...limit,
    sent_to: sentTo,
    failed,
    count: sentTo.length,
    recipients: targetNames.length,
    queued: true,
    ...(held.length ? { held } : {}),
    ...(operationId ? { operation_id: operationId } : {}),
    ...(ctx.admitDurableDelivery ? { durable: true, delivery_state: "queued" } : { durable: false }),
  } : { ...limit, sent: sentTo.length, queued: sentTo.length > 0, to: teamName ? `team ${teamName}` : targets?.length ? "targets" : filterTags?.length ? "tags" : "all running", recipients: targetNames.length, ...(held.length ? { held } : {}), ...(deliveryIds.length ? { delivery_ids: deliveryIds } : {}), ...(failed.length ? { failed } : {}) });
};

// ── Teams ────────────────────────────────────────────────────────────────

/**
 * #1692: the one creation of a team — create_team (agents) and POST /ui/teams (the web) both come here. Members must be
 * instances fleet.yaml defines (own keys; repeats dropped); an existing team is never overwritten (409); a name every
 * object already has (`__proto__`, `constructor`, `toString`…) is not a team name. The team and its save are one: a
 * save that throws removes it again (500).
 */
export function commitTeamCreate(
  fleetConfig: { instances: Record<string, unknown>; teams?: Record<string, { members: string[]; description?: string }> } | null,
  args: { name: string; members: string[]; description?: string },
  save: () => void,
): { ok: true; result: { created: string; members: string[] } } | { ok: false; status: 400 | 409 | 500; error: string } {
  if (!fleetConfig) return { ok: false, status: 500, error: "Fleet config not available" };
  if (args.name in Object.prototype) return { ok: false, status: 400, error: `Invalid team name: ${args.name}` };
  const invalid = args.members.filter(m => !Object.hasOwn(fleetConfig.instances, m));
  if (invalid.length) return { ok: false, status: 400, error: `Invalid instance names: ${invalid.join(", ")}` };
  if (fleetConfig.teams && Object.hasOwn(fleetConfig.teams, args.name)) return { ok: false, status: 409, error: `Team already exists: ${args.name}` };
  const createdMap = !fleetConfig.teams;
  const teams = (fleetConfig.teams ??= {});
  const members = [...new Set(args.members)];
  const description = args.description?.trim();
  teams[args.name] = { members, ...(description ? { description } : {}) };
  try {
    save();
  } catch (err) {
    delete teams[args.name];
    if (createdMap) delete fleetConfig.teams;
    return { ok: false, status: 500, error: `Saving fleet.yaml failed; no team was created: ${(err as Error)?.message ?? String(err)}` };
  }
  return { ok: true, result: { created: args.name, members } };
}

const createTeam: Handler = (ctx, rawArgs, respond) => {
  const v = validateArgs(CreateTeamArgs, rawArgs, "create_team");
  if (!v.ok) { respond(null, v.error); return; }
  const r = commitTeamCreate(ctx.fleetConfig, v.data, () => ctx.saveFleetConfig());
  if (!r.ok) { respond(null, r.error); return; }
  respond(r.result);
};

const deleteTeam: Handler = (ctx, rawArgs, respond) => {
  const v = validateArgs(DeleteTeamArgs, rawArgs, "delete_team");
  if (!v.ok) { respond(null, v.error); return; }
  const { name } = v.data;
  if (!ctx.fleetConfig?.teams?.[name]) { respond(null, `Team not found: ${name}`); return; }
  delete ctx.fleetConfig.teams[name];
  ctx.saveFleetConfig();
  ctx.webSettings?.forgetTeamReplies(name);
  respond({ deleted: name });
};

const listTeams: Handler = (ctx, rawArgs, respond) => {
  const v = validateArgs(ListTeamsArgs, rawArgs, "list_teams");
  if (!v.ok) { respond(null, v.error); return; }
  const teams = ctx.fleetConfig?.teams ?? {};
  const result = Object.entries(teams).map(([name, def]) => ({
    name,
    description: def.description ?? null,
    members: def.members.map(m => ({
      name: m,
      running: ctx.lifecycle.daemons.has(m),
    })),
  }));
  respond(result);
};

/**
 * #1689: the one update of a team — update_team (agents) and PATCH /ui/teams/<name> (the web) both come here. Own keys
 * only: a team or an instance is one fleet.yaml defines (`__proto__` and `constructor` are not); nothing changes unless
 * everything is valid. `description`: "" clears it. Renaming is not an update (the org chart and agents name teams).
 * The caller saves fleet.yaml after an ok.
 */
export function applyTeamUpdate(
  fleetConfig: { instances: Record<string, unknown>; teams?: Record<string, { members: string[]; description?: string }> } | null,
  args: { name: string; add?: string[]; remove?: string[]; description?: string },
): { ok: true; result: { name: string; members: string[]; description: string | null } } | { ok: false; status: 400 | 404 | 500; error: string } {
  if (!fleetConfig) return { ok: false, status: 500, error: "Fleet config not available" };
  const teams = fleetConfig.teams;
  if (!teams || !Object.hasOwn(teams, args.name)) return { ok: false, status: 404, error: `Team not found: ${args.name}` };
  const team = teams[args.name];
  const invalid = (args.add ?? []).filter(m => !Object.hasOwn(fleetConfig.instances, m));
  if (invalid.length) return { ok: false, status: 400, error: `Invalid instance names: ${invalid.join(", ")}` };
  let members = [...team.members];
  if (args.add?.length) members = [...new Set([...members, ...args.add])];
  if (args.remove?.length) members = members.filter(m => !args.remove!.includes(m));
  team.members = members;
  if (args.description !== undefined) {
    if (args.description.trim()) team.description = args.description.trim(); else delete team.description;
  }
  return { ok: true, result: { name: args.name, members: team.members, description: team.description ?? null } };
}

/**
 * #1689 review: the update and its save as one — a save that fails (an I/O error) puts the team back as it was, so the
 * live fleet never differs from fleet.yaml; that is a 500 (the input was fine), not a 400.
 */
export function commitTeamUpdate(
  fleetConfig: Parameters<typeof applyTeamUpdate>[0],
  args: Parameters<typeof applyTeamUpdate>[1],
  save: () => void,
): ReturnType<typeof applyTeamUpdate> {
  const teams = fleetConfig?.teams;
  const team = teams && Object.hasOwn(teams, args.name) ? teams[args.name] : null;
  const before = team ? { members: [...team.members], hadDescription: Object.hasOwn(team, "description"), description: team.description } : null;
  const r = applyTeamUpdate(fleetConfig, args);
  if (!r.ok) return r;
  try {
    save();
  } catch (err) {
    if (team && before) {
      team.members = before.members;
      if (before.hadDescription) team.description = before.description; else delete team.description;
    }
    return { ok: false, status: 500, error: `Saving fleet.yaml failed; the team is unchanged: ${(err as Error)?.message ?? String(err)}` };
  }
  return r;
}

const updateTeam: Handler = (ctx, rawArgs, respond) => {
  const v = validateArgs(UpdateTeamArgs, rawArgs, "update_team");
  if (!v.ok) { respond(null, v.error); return; }
  const r = commitTeamUpdate(ctx.fleetConfig, v.data, () => ctx.saveFleetConfig());
  if (!r.ok) { respond(null, r.error); return; }
  respond(r.result);
};

// ── Fleet Templates ────────────────────────────────────────────────────

const deployTemplate: Handler = async (ctx, rawArgs, respond, meta) => {
  const v = validateArgs(DeployTemplateArgs, rawArgs, "deploy_template");
  if (!v.ok) { respond(null, v.error); return; }
  const { template: templateName, directory: rawDirectory, name: deploymentNameArg, branch } = v.data;
  // #5051: every deployed agent reports to the caller unless the call names another parent or null.
  const reportsTo = v.data.reports_to === undefined ? defaultReportsTo(ctx, meta?.instanceName) : v.data.reports_to;
  if (reportsTo && !Object.hasOwn(ctx.fleetConfig?.instances ?? {}, reportsTo)) { respond(null, `reports_to: unknown instance "${reportsTo}"`); return; }
  const deploymentName = deploymentNameArg || templateName;
  // Its topics are made in the caller's world and the instances bound to it, as create_instance does.
  const callerAdapterId = meta?.instanceName ? ctx.getWorldForInstance?.(meta.instanceName)?.id : undefined;
  // M-4372 (#5104 review): the caller pinned once, before any await, for every member: a caller replaced partway through
  // the deployment is credited with none of the members created after it.
  const deploymentCreator = meta?.instanceName ? pinCreator(ctx.fleetConfig?.instances, meta.instanceName) : null;

  // Reject relative paths; require absolute or ~-prefixed. Resolve and normalize (collapses `..`).
  const expanded = rawDirectory.replace(/^~/, process.env.HOME || "~");
  if (!isAbsolute(expanded)) {
    respond(null, `deploy_template: directory must be an absolute path (got: ${rawDirectory})`);
    return;
  }
  const directory = pathResolve(expanded);
  if (!ctx.fleetConfig) { respond(null, "Fleet config not available"); return; }

  const template = ctx.fleetConfig.templates?.[templateName];
  if (!template) {
    respond(null, `Template not found: "${templateName}". Available: ${Object.keys(ctx.fleetConfig.templates ?? {}).join(", ") || "(none)"}`);
    return;
  }

  // Check for existing deployment with the same name
  const existingDeployment = Object.values(ctx.fleetConfig.instances)
    .some(inst => inst.tags?.includes(`deployment:${deploymentName}`));
  if (existingDeployment) {
    respond(null, `Deployment "${deploymentName}" already exists. Use a different name or teardown first.`);
    return;
  }

  // Check team name collision early
  if (template.team) {
    ctx.fleetConfig.teams ??= {};
    if (ctx.fleetConfig.teams[deploymentName]) {
      respond(null, `Team "${deploymentName}" already exists`);
      return;
    }
  }

  const createdInstances: Array<{ name: string; role: string; model?: string; backend?: string }> = [];

  try {
    for (const [role, instanceDef] of Object.entries(template.instances)) {
      // Resolve profile: instance-level fields override profile defaults
      if (instanceDef.profile) {
        const profile = ctx.fleetConfig.profiles?.[instanceDef.profile];
        if (!profile) {
          throw new Error(`Profile "${instanceDef.profile}" not found for role "${role}". Available: ${Object.keys(ctx.fleetConfig.profiles ?? {}).join(", ") || "(none)"}`);
        }
        // Apply profile defaults only for fields not set on the instance
        if (!instanceDef.backend && profile.backend) instanceDef.backend = profile.backend;
        if (!instanceDef.model && profile.model) instanceDef.model = profile.model;
        if (!instanceDef.model_failover && profile.model_failover) instanceDef.model_failover = profile.model_failover;
        if (!instanceDef.tool_set && profile.tool_set) instanceDef.tool_set = profile.tool_set;
        if (instanceDef.lightweight == null && profile.lightweight != null) instanceDef.lightweight = profile.lightweight;
      }

      const deployCaller = meta?.instanceName ?? "";
      const deployGrant = toolSetGrantError(ctx, deployCaller, instanceDef.tool_set, ctx.fleetConfig.defaults?.tool_set);
      if (deployGrant) throw new Error(`role "${role}": ${deployGrant}`);

      const topicName = `${deploymentName}-${role}`;
      const deploymentTags = [
        `deployment:${deploymentName}`,
        `template:${templateName}`,
        `role:${role}`,
        ...(instanceDef.tags ?? []),
      ];
      const createArgs: LifecycleCreateArgs = {
        directory,
        topic_name: topicName,
        ...(instanceDef.description ? { description: instanceDef.description } : {}),
        ...(instanceDef.model ? { model: instanceDef.model } : {}),
        ...(instanceDef.backend ? { backend: instanceDef.backend } : {}),
        ...(instanceDef.model_failover ? { model_failover: instanceDef.model_failover } : {}),
        ...(instanceDef.systemPrompt ? { systemPrompt: instanceDef.systemPrompt } : {}),
        ...(instanceDef.tool_set ? { tool_set: instanceDef.tool_set } : {}),
        ...(instanceDef.skipPermissions != null ? { skipPermissions: instanceDef.skipPermissions } : {}),
        ...(instanceDef.lightweight != null ? { lightweight: instanceDef.lightweight } : {}),
        ...(instanceDef.workflow !== undefined ? { workflow: instanceDef.workflow } : {}),
        tags: deploymentTags,
        ...(reportsTo ? { reports_to: reportsTo } : {}),
        ...(branch ? { branch: `${deploymentName}-${role}`, start_point: branch } : {}),
      };

      // Create instance via handleCreate with a promise wrapper
      const result = await new Promise<{ success: boolean; name?: string; status?: string; error?: string }>((resolve) => {
        ctx.lifecycle.handleCreate(createArgs, (res, err) => {
          if (err) resolve({ success: false, error: err });
          else {
            const r = res as { name: string; status?: string };
            resolve({ success: true, name: r.name, status: r.status });
          }
        }, callerAdapterId, undefined, undefined, meta?.instanceName, meta?.instanceName, undefined, deploymentCreator);
      });

      if (!result.success) {
        throw new Error(`Failed to create instance for role "${role}": ${result.error}`);
      }

      // Detect duplicate directory collision (handleCreate returns already_exists)
      if (result.status === "already_exists") {
        throw new Error(`Instance for role "${role}" conflicts with existing instance "${result.name}" (same working directory). Use branch parameter for separate worktrees.`);
      }

      const instanceName = result.name!;
      const config = ctx.fleetConfig.instances[instanceName];

      createdInstances.push({
        name: instanceName,
        role,
        model: config.model,
        backend: config.backend,
      });
    }

    // Create team if requested
    let teamName: string | undefined;
    if (template.team) {
      teamName = deploymentName;
      ctx.fleetConfig.teams![teamName] = {
        members: createdInstances.map(i => i.name),
        description: template.description,
      };
      ctx.saveFleetConfig();
    }

    respond({
      success: true,
      deployment: deploymentName,
      template: templateName,
      instances: createdInstances,
      ...(teamName ? { team: teamName } : {}),
    });
  } catch (err) {
    // Full rollback: delete all created instances (best-effort)
    const rollbackErrors: string[] = [];
    for (const inst of createdInstances) {
      try {
        await new Promise<void>((resolve) => {
          ctx.lifecycle.handleDelete(
            { name: inst.name, delete_topic: true },
            (_res, delErr) => {
              if (delErr) rollbackErrors.push(`${inst.name}: ${delErr}`);
              resolve();
            },
          );
        });
      } catch (e) {
        rollbackErrors.push(`${inst.name}: ${sanitizeError(e, ctx, `deploy_template.rollback(${inst.name})`)}`);
      }
    }
    const rollbackNote = rollbackErrors.length
      ? ` Rollback errors (manual cleanup needed): ${rollbackErrors.join("; ")}`
      : " All created instances rolled back.";
    respond(null, `${sanitizeError(err, ctx, "deploy_template")}${rollbackNote}`);
  }
};

const teardownDeployment: Handler = async (ctx, rawArgs, respond, meta) => {
  const v = validateArgs(TeardownDeploymentArgs, rawArgs, "teardown_deployment");
  if (!v.ok) { respond(null, v.error); return; }
  const { name } = v.data;

  if (!ctx.fleetConfig) { respond(null, "Fleet config not available"); return; }

  const deploymentTag = `deployment:${name}`;
  const members = Object.entries(ctx.fleetConfig.instances).filter(([, entry]) => entry.tags?.includes(deploymentTag));
  if (members.length === 0) {
    respond(null, `No deployment found with name "${name}"`);
    return;
  }

  const caller = meta?.instanceName ?? "";
  const instances = () => ctx.fleetConfig?.instances;
  const callerEntry = Object.hasOwn(ctx.fleetConfig.instances, caller) ? ctx.fleetConfig.instances[caller] : undefined;
  const general = callerEntry?.general_topic === true;
  const callerNonce = callerEntry?.agent_nonce;
  const notDeployer = `teardown_deployment denied: only the agent that deployed "${name}", or General, can tear it down.`;
  if (!general && members.some(([, entry]) => !entry.deployed_by)) {
    respond(null, `teardown_deployment denied: AgEnD has no record of who deployed "${name}", so only General can tear it down. Nothing was deleted.`);
    return;
  }

  // deploy_template stamps deployed_by and the existing creator nonce from the same pinned caller. A tag alone, or
  // a legacy entry with just the deployer's name, cannot grant access to a deployment.
  const grants = members.map(([instanceName, entry]) => {
    const creator = general ? null : creatorGrant(instances, caller, instanceName);
    return () => {
      const live = instances();
      return live?.[instanceName] === entry && entry.tags?.includes(deploymentTag) === true &&
        (general ? live[caller] === callerEntry && callerEntry?.general_topic === true
          : entry.deployed_by === caller && creator?.() === true);
    };
  });
  if (grants.some(granted => !granted())) {
    respond(null, `${notDeployer} Nothing was deleted.`);
    return;
  }

  const team = ctx.fleetConfig.teams && Object.hasOwn(ctx.fleetConfig.teams, name) ? ctx.fleetConfig.teams[name] : undefined;
  const memberNames = new Set(members.map(([instanceName]) => instanceName));
  const ownsTeam = team && team.members.length > 0 && team.members.every(member => memberNames.has(member));
  const deleted: string[] = [];
  const errors: string[] = [];

  for (const [index, [instanceName]] of members.entries()) {
    const granted = grants[index]!;
    if (!granted()) {
      errors.push(`${instanceName}: ${notDeployer}`);
      continue;
    }
    try {
      await ctx.lifecycle.handleDelete({ name: instanceName, delete_topic: true }, (_res, err) => {
        if (err) errors.push(`${instanceName}: ${err}`);
        else deleted.push(instanceName);
      }, granted);
    } catch (e) {
      errors.push(`${instanceName}: ${sanitizeError(e, ctx, `teardown_deployment(${instanceName})`)}`);
    }
  }

  // Removing the last member can already have removed the team. A surviving member or replacement team keeps
  // its place, even if it has the same name as this deployment.
  let teamDeleted = false;
  const teams = ctx.fleetConfig?.teams;
  const currentTeam = teams && Object.hasOwn(teams, name) ? teams[name] : undefined;
  const stillDeployer = general ? instances()?.[caller] === callerEntry && callerEntry?.general_topic === true
    : !!callerNonce && instances()?.[caller]?.agent_nonce === callerNonce;
  if (ownsTeam && errors.length === 0 && deleted.length === members.length && stillDeployer &&
    members.every(([instanceName]) => !Object.hasOwn(instances() ?? {}, instanceName))) {
    if (!currentTeam) teamDeleted = true;
    else if (currentTeam === team && currentTeam.members.every(member => memberNames.has(member))) {
      delete teams![name];
      try { ctx.saveFleetConfig(); teamDeleted = true; }
      catch (err) { teams![name] = currentTeam; throw err; }
    }
  }

  respond({
    success: errors.length === 0,
    deployment: name,
    deleted,
    team_deleted: teamDeleted,
    ...(errors.length ? { errors } : {}),
  });
};

const listDeployments: Handler = (ctx, rawArgs, respond) => {
  const v = validateArgs(ListDeploymentsArgs, rawArgs, "list_deployments");
  if (!v.ok) { respond(null, v.error); return; }
  if (!ctx.fleetConfig) { respond(null, "Fleet config not available"); return; }

  // Aggregate instances by deployment tag
  const deployments = new Map<string, { template: string | null; instances: Array<{ name: string; role: string | null; running: boolean }> }>();

  for (const [name, config] of Object.entries(ctx.fleetConfig.instances)) {
    const deployTag = config.tags?.find(t => t.startsWith("deployment:"));
    if (!deployTag) continue;

    const deploymentName = deployTag.slice("deployment:".length);
    if (!deployments.has(deploymentName)) {
      const templateTag = config.tags?.find(t => t.startsWith("template:"));
      deployments.set(deploymentName, {
        template: templateTag ? templateTag.slice("template:".length) : null,
        instances: [],
      });
    }

    const roleTag = config.tags?.find(t => t.startsWith("role:"));
    deployments.get(deploymentName)!.instances.push({
      name,
      role: roleTag ? roleTag.slice("role:".length) : null,
      running: ctx.lifecycle.has(name),
    });
  }

  const result = [...deployments.entries()].map(([name, data]) => ({
    name,
    template: data.template,
    instances: data.instances,
    team: ctx.fleetConfig?.teams?.[name] ? name : null,
  }));

  respond(result);
};

const deliveryStatus: Handler = (ctx, rawArgs, respond, meta) => {
  const v = validateArgs(DeliveryStatusArgs, rawArgs, "delivery_status");
  if (!v.ok) { respond(null, v.error); return; }
  if (!ctx.queryDurableDeliveryStatus) {
    respond(null, t("delivery.unavailable"));
    return;
  }
  if (typeof meta.instanceName !== "string" || meta.instanceName.length === 0) {
    // Missing authenticated identity is never an operator query.
    respond(null, t("delivery.not_found"));
    return;
  }
  if (v.data.held_requests) {
    // M-3716: only the authenticated caller's own requests; no argument names another agent.
    try { respond(ctx.ownContactRequests?.(meta.instanceName) ?? { requests: [], note: "Contact requests are unavailable here." }); }
    catch (err) { ctx.logger.warn({ err, caller: meta.instanceName }, "Held request status failed"); respond(null, t("delivery.unavailable")); }
    return;
  }
  const selector: DeliveryStatusSelector = deliveryStatusSelector(v.data);
  try {
    // `meta.instanceName` is populated from the owning daemon socket / HTTP
    // token. Ignore any identity-like argument; the schema is strict as well.
    const page = ctx.queryDurableDeliveryStatus(meta.instanceName, selector);
    if (page.items.length === 0) {
      // #1335: distinguish "never existed" from "pruned by retention".
      // Only delivery_id lookups can use the pruned_ids index; operation_id /
      // correlation_id / message_id queries fall back to "not found".
      // Ownership-gated: only the original source or target sees "expired".
      if (v.data.delivery_id && ctx.wasDeliveryIdPrunedForCaller?.(v.data.delivery_id, meta.instanceName)) {
        respond(null, t("delivery.retention_expired"));
        return;
      }
      respond(null, t("delivery.not_found"));
      return;
    }
    respond(compactDeliveryStatus(page, v.data.detail, v.data.content_includes));
  } catch (err) {
    ctx.logger.warn({ err, caller: meta.instanceName }, "Delivery status query failed");
    respond(null, t("delivery.unavailable"));
  }
};

// ── Registry ────────────────────────────────────────────────────────────

const hubPolicyTool = (operation: "read" | "offer"): Handler => async (ctx, args, respond, meta) => {
  const boot = meta.sourceDaemonBootId ?? ctx.getDaemonBootId?.(meta.instanceName);
  const current = () => (!meta.senderSessionName || meta.senderSessionName === meta.instanceName)
    && (meta.callerCurrent?.() ?? true) && (!ctx.getDaemonBootId || !!boot && ctx.getDaemonBootId(meta.instanceName) === boot);
  if (!current() || !ctx.hubPolicyTool) { respond(null, "Hub sharing policy unavailable"); return; }
  try { respond(await ctx.hubPolicyTool(meta.instanceName, operation, args, current)); }
  catch (error) { respond(null, (error as Error).message); }
};

const hubRoom = (kind: "list"|"post"|"members"|"history"|"people"|"intro"): Handler => async (ctx, args, respond, meta) => {
  if (meta.senderSessionName && meta.senderSessionName !== meta.instanceName) { respond(null, "Hub rooms require the invoking Fleet agent"); return; }
  const parsed = kind === "intro" ? validateArgs(HubSetIntroArgs,args,"hub_set_intro") : kind === "post" ? validateArgs(HubRoomPostArgs,args,"hub_room_post")
    : kind === "history" ? validateArgs(HubRoomHistoryArgs,args,"hub_room_history")
    : kind === "members" ? validateArgs(HubRoomMembersArgs,args,"hub_room_members")
    : kind === "people" ? validateArgs(HubPeopleSearchArgs,args,"hub_people_search") : validateArgs(HubRoomListArgs,args,"hub_room_list");
  if (!parsed.ok) { respond(null, parsed.error); return; }
  const boot = meta.sourceDaemonBootId ?? ctx.getDaemonBootId?.(meta.instanceName);
  const current = () => (meta.callerCurrent?.() ?? true) && (!ctx.getDaemonBootId || !!boot && ctx.getDaemonBootId(meta.instanceName) === boot);
  if (!current()) { respond({ok:false,code:"unavailable",message:"This invoking agent is no longer current."}); return; }
  if(kind === "intro") {
    if(!meta.operationId){respond(null,"Hub introductions require an operation identity");return;}
    const result=await ctx.hubSetIntro?.({agent:meta.instanceName,current},(parsed.data as {text:string}).text,meta.operationId)??{ok:false,code:"unavailable"};
    const message=!result.ok?(result.code==="uncertain"?"Not confirmed: the introduction may already have changed. Check it on the Hub; do not resend as a new call.":result.code==="stale"?"Not confirmed: the invoking agent or Hub changed while this call was running.":result.code==="unsupported"?"This Hub doesn't support introductions yet.":result.code==="invalid"?"Not changed: an introduction is one line of at most 50 characters.":result.code==="limit"?"Not changed: this agent can change its introduction five times per UTC day.":"Not changed: this agent is not currently shared with a compatible connected Hub."):undefined;
    respond({...result,...(message?{message}:{})});return;
  }
  if (!ctx.hubRoomToolsAvailable?.()) { respond({ok:false,code:"unavailable",message:"This Fleet isn't connected to a Hub."}); return; }
  const caller = {agent:meta.instanceName,current};
  if (kind === "post") {
    if (!meta.operationId) { respond(null, "Hub room posts require an operation identity"); return; }
    const value=parsed.data as {room:string;text:string;receipt_id?:string;files?:string[]};
    const result=await ctx.hubRoomPost?.(caller, {room:value.room,text:value.text,operationId:meta.operationId,...(value.files?.length?{files:value.files}:{}),
      ...(value.receipt_id ? {receiptId:value.receipt_id} : {})}) ?? {ok:false as const,code:"unavailable"};
    const reasons:Record<string,string>={uncertain:"Not confirmed: this message may already have arrived; do not resend as a fresh call.",stale:"The sending agent or its sharing changed; check hub_room_list before trying again.",invalid:"Check the room, message and files.",conflict:"This operation or duplicate message was already used; check the chat before sending anything else.",unavailable:"No compatible connected Hub is available for this agent.",denied:"This agent is not allowed to post in that chat.",revoked:"The person's permission to ask this agent is no longer current.","not-found":"Use a current chat ID from hub_room_list."};
    respond(!result.ok&&!("message" in result)?{...result,message:reasons[result.code]??"This Hub refused the message; check hub_room_list before trying again."}:result);
  } else if(kind === "history") {const {room,...options}=parsed.data as {room:string}&import("./hub/room-history-model.js").RoomHistoryOptions;const result=await ctx.hubRoomHistory?.(caller,room,options)??{ok:false as const,code:"unavailable" as const};
    // M-4354: the agent reads the note in today's words; the wire keeps ROOM_HISTORY_NOTE so Hubs and Fleets of either version still agree.
    respond(result.ok?{...result,note:ROOM_HISTORY_AGENT_NOTE}:result);}
  else if(kind === "members") {const {room,...options}=parsed.data as {room:string}&import("./hub/room-members-model.js").RoomMemberOptions;respond(await ctx.hubRoomMembers?.(caller,room,...(Object.keys(options).length?[options]:[]))??{ok:false,code:"unavailable"});}
  else if(kind === "people") respond(await ctx.hubPeopleSearch?.(caller,(parsed.data as {q:string}).q)??{ok:false,code:"unavailable"});
  else respond(await ctx.hubRoomList?.(caller) ?? {ok:false,code:"unavailable"});
};
export const outboundHandlers = new Map<string, Handler>([
  ["hub_policy", hubPolicyTool("read")],
  ["hub_offer_policy", hubPolicyTool("offer")],
  ["hub_set_intro",hubRoom("intro")],
  ["hub_room_status", (ctx, _args, respond, meta) => { respond({available:(!meta.senderSessionName || meta.senderSessionName === meta.instanceName) && ctx.hubRoomToolsAvailable?.() === true}); }],
  ["hub_room_list", hubRoom("list")],
  ["hub_room_post", hubRoom("post")],
  ["hub_room_history",hubRoom("history")],
  ["hub_room_members", hubRoom("members")],
  ["hub_people_search", hubRoom("people")],
  ["delivery_status", deliveryStatus],
  ["send_to_assistant", (ctx, args, respond, meta) => {
    const input = SendToAssistantArgs.safeParse(args);
    if (!input.success || (!input.data.text?.trim() && !input.data.files?.length)) return respond({ status: "invalid" });
    if (!ctx.sendToAssistant || (meta.callerCurrent && !meta.callerCurrent()) ||
        (meta.sourceDaemonBootId && ctx.getDaemonBootId?.(meta.instanceName) !== meta.sourceDaemonBootId))
      return respond({ status: "unavailable" });
    try {
      respond(ctx.sendToAssistant(meta.instanceName, meta.operationId ?? randomUUID(), input.data.text ?? "", input.data.files ?? []));
    } catch { respond({ status: "refused" }); }
  }],
  ["send_to_instance", sendToInstance],
  ["broadcast", broadcast],
  ["list_instances", listInstances],
  ["request_information", requestInformation],
  ["delegate_task", delegateTask],
  ["hub_owner_note", (ctx, args, respond, meta) => {
    const parsed = HubOwnerNoteArgs.safeParse(args);
    if (!parsed.success) { respond(null, t("hubNote.invalid")); return; }
    const { instanceName, sourceDaemonBootId, hubCorrelation, senderSessionName } = meta;
    const result = sourceDaemonBootId && hubCorrelation && (!senderSessionName || senderSessionName === instanceName)
      && meta.callerCurrent?.() !== false && ctx.queueHubOwnerNote?.(instanceName, sourceDaemonBootId, hubCorrelation, parsed.data.text);
    if (result) respond(result);
    else respond(null, t("hubNote.inactive"));
  }],
  ["report_result", reportResult],
  ["describe_instance", describeInstance],
  ["start_instance", startInstance],
  ["restart_instance", restartInstance],
  ["pause_instance", pauseInstance],
  ["wake_instance", wakeInstance],
  ["stop_instance", stopInstance],
  ["get_fleet_status", getFleetStatus],
  ["get_effort", getEffort],
  ["propose_update", proposeUpdate],
  ["close_poll", closePoll],
  ["propose_sub_topic", proposeSubTopic],
  ["kiro_engine_status", kiroEngineStatusHandler],
  ["propose_contact_change", proposeContactChange],
  ["contact_state", contactState],
  ["migrate_kiro_instance", migrateKiroInstance],
  ["reconcile_kiro_instance", reconcileKiroInstance],
  ["get_usage", getUsage],
  ["get_cache_report", getCacheReport],
  ["get_usage_report", getUsageReport],
  ["get_web_settings", getWebSettings],
  ["quick_replies", (ctx, args, respond, meta) => {
    const v = validateArgs(QuickRepliesArgs, args, "quick_replies");
    if (!v.ok) return respond(null, v.error);
    if (!ctx.webSettings) return respond(null, "quick_replies: unavailable");
    const admission = meta.requestContextAdmission ?? ctx.requestContextCallAdmission;
    if (ctx.requestContextPolicy && !admission) return respond(null, "quick_replies: unknown_person");
    try { respond(ctx.webSettings.quickReplies(meta.instanceName, v.data, admission)); }
    catch { respond(null, "quick_replies: unavailable"); }
  }],
  ["set_web_settings", setWebSettings],
  ["list_models", listModels],
  ["get_instance_logs", getInstanceLogs],
  ["get_fleet_config", getFleetConfig],
  ["update_instance_config", updateInstanceConfig],
  ["update_fleet_defaults", updateFleetDefaults],
  ["create_instance", createInstance],
  ["delete_instance", deleteInstance],
  ["replace_instance", replaceInstance],
  ["create_team", createTeam],
  ["delete_team", deleteTeam],
  ["list_teams", listTeams],
  ["update_team", updateTeam],
  ["deploy_template", deployTemplate],
  ["teardown_deployment", teardownDeployment],
  ["list_deployments", listDeployments],
]);

// Canonical map ownership survives composite/wrapper arguments and applies to direct handler consumers too.
for(const [tool,handler]of outboundHandlers){outboundHandlers.set(tool,(ctx,args,respond,meta)=>{
 try{if(ctx.requestContextPolicy)requireRequestContextPolicy(ctx,meta.instanceName,tool,args,meta.requestContextAdmission);}catch(error){respond(null,(error as Error).message);return;}
 return handler(ctx,args,respond,meta);
});}
