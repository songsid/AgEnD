import type { PaneContextSource } from "./pane-context-cache.js";
import type { FleetConfig, InstanceConfig } from "./types.js";
import type { ChannelAdapter, InboundMessage } from "./channel/types.js";
import type { InstanceClient } from "./channel/ipc-bridge.js";
import type { Scheduler } from "./scheduler/index.js";
import type { Logger } from "./logger.js";
import type { CostGuard } from "./cost-guard.js";
import type { ClassicChannelManager } from "./classic-channel-manager.js";
import type { ExplicitInstanceRemoval } from "./instance-removal.js";
import type { BackendCliVersionSnapshot } from "./backend/types.js";

export type RouteTarget =
  | { kind: "instance"; name: string }
  | { kind: "general"; name: string }
  | { kind: "classic"; name: string };

export interface SysInfo {
  uptime_seconds: number;
  memory_mb: { rss: number; heapUsed: number; heapTotal: number };
  instances: { name: string; status: string; ipc: boolean; costCents: number; rateLimits: { five_hour_pct: number; seven_day_pct: number } | null }[];
  fleet_cost_cents: number;
  fleet_cost_limit_cents: number;
  /** Counts for the fleet summary line (fleet + Classic combined) */
  running_count: number;
  paused_count: number;
  /**
   * Service cgroup anonymous memory in MB (null if not running under systemd/cgroup).
   * This is the entire fleet process tree: FleetManager, CLI agents, MCP servers, helpers.
   * Differs from per-instance RSS — it's the systemd "Memory" figure for the whole service.
   */
  fleet_mem_mb: number | null;
  /** System memory: used and total in GB */
  system_mem_gb: { used: number; total: number };
}

export function isProbeableRouteTarget(target: RouteTarget): boolean {
  return target.kind === "instance";
}

/**
 * Shared context interface for fleet sub-modules (topic commands).
 * FleetManager implements this and passes `this` to extracted handlers.
 */
export interface FleetContext {
  /**
   * M-4553: an id to have the daemon report the /compact's write by (raw_paste_written), when the fleet follows this agent's
   * /compact up itself (a backend whose compactions it can't see) and the caller brought none (16 hex digits, as the daemon
   * takes); null: no follow-up.
   */
  compactFollowId?(instanceName: string, backend: string): string | null;
  /** M-4553: an AgEnD /compact was sent to this agent's CLI (its backend), reported by `writtenId` when it has one. */
  onCompactSent?(instanceName: string, backend: string, writtenId: string | null): void;
  readonly adapter: ChannelAdapter | null;
  readonly adapters?: Map<string, ChannelAdapter>;
  readonly fleetConfig: FleetConfig | null;
  readonly routingTable: Map<string, RouteTarget>;
  readonly instanceIpcClients: Map<string, InstanceClient>;
  readonly scheduler: Scheduler | null;
  readonly logger: Logger;
  readonly dataDir: string;
  readonly costGuard: CostGuard | null;
  /** Classic-bot channels (defined in classicBot.yaml, not fleet.yaml instances). */
  readonly classicChannels: ClassicChannelManager | null;

  /** A read-only, bounded pane capture tied to the current daemon/launch. */
  getPaneContextSource?(name: string): PaneContextSource | null;
  /** The context an ACP agent reports itself (it has no screen to read), or null: not an ACP agent, or nothing reported yet. */
  reportedContext?(name: string): { context: number; tokenRatio: import("./context-percent.js").TokenContextRatio | null } | null;
  getSysInfo(): SysInfo;
  hostHealthSnapshot?():import('./host-monitoring.js').HostHealthSnapshot;
  /** Read cached CLI versions without triggering a probe. */
  getBackendCliVersionSnapshot?(): BackendCliVersionSnapshot;
  /** Refresh stale/missing CLI versions after the sysinfo reply has been sent. */
  refreshBackendCliVersions?(): void;
  getInstanceStatus(name: string): "running" | "paused" | "stopped" | "crashed";
  /** Current cancellation epoch stamped onto direct daemon IPC deliveries. */
  getDeliveryEpoch?(name: string): number;
  /** Subscription provider IDs used by running or paused fleet/Classic instances. */
  getActiveUsageProviderIds?(): ReadonlySet<string>;
  /** Effective backend IDs used by running or paused fleet/Classic instances. */
  getActiveBackendIds?(): ReadonlySet<string>;
  toggleFleetCollab(instanceName: string): boolean;
  /** Apply a model to an instance (runtime paste or persist + restart). Returns a status string. */
  applyModel(instanceName: string, model: string): Promise<string>;
  /** Interrupt an instance's current generation (cancel button / /cancel). */
  cancelInstance(instanceName: string): boolean;
  /** Explicit YAML allowlist entries are fleet administrators. Runtime-paired/open users are not. */
  isFleetAdmin(userId: string, adapterId?: string): boolean;
  /** Whether the adapter has any fleet admin at all (an empty allowlist turns the admin commands off). */
  hasFleetAdmins(adapterId?: string): boolean;
  /** Where that list is in fleet.yaml, as the "disabled" replies name it (`channel.access.allowed_users`, …). */
  adminListKey?(adapterId?: string): string;
  /** Cached shutdown admission, set synchronously by stopAll before its first await. */
  isFleetStopping(): boolean;
  /** Telegram-only General command; owns admin/route checks and completion notice. */
  runProfileCommand?(msg: InboundMessage, seconds?: string): Promise<void>;
  /**
   * #1346: the adapter that owns an instance's topic. Text commands resolve
   * permission and replies through the owner, never the adapter whose copy
   * happened to win the cross-adapter dedup race. Optional so older stubs
   * keep working (they fall back to the receiving adapter).
   */
  getInstanceAdapterId?(instanceName: string): string | undefined;
  /** #1990: a message for world `worldId`'s group with its place tokens rendered (fleet-manager.ts renderPlaces). */
  renderPlaces?(worldId: string | undefined, text: string, opts?: import("./channel/types.js").SendOpts): { text: string; opts?: import("./channel/types.js").SendOpts };
  changeInstancePauseState(name: string, action: "pause" | "wake"): Promise<"paused" | "awake" | "not_idle">;
  startInstance(name: string, config: InstanceConfig, topicMode: boolean, kind?: "fleet-topic" | "classic", resumePaused?: boolean): Promise<void>;
  /** #1716: resolves whether the stop ended background work that was running. */
  stopInstance(name: string): Promise<{ backgroundWorkEnded: boolean }>;
  connectIpcToInstance(name: string): Promise<void>;
  saveFleetConfig(): void;
  getInstanceDir(name: string): string;
  createForumTopic(topicName: string, adapterId?: string): Promise<number | string>;
  /** #3055: a topic with this id is being deleted right now (its agent was deleted); binding it waits until it is over. */
  isTopicDeletionInFlight?(topicId: number | string): boolean;
  removeInstance(name: string, authorization: ExplicitInstanceRemoval): Promise<void>;
  /** Quarantine a provider-confirmed missing topic without deleting user data. */
  quarantineMissingTopic(
    threadId: string,
    target: RouteTarget,
    evidence: { source: "provider-event" | "provider-probe"; adapterId?: string; generation?: number },
  ): void;
  getAdapterStates?(): Map<string, { status: string; retryCount: number; lastError?: string }>;
  getInstanceExecutionState?(name: string): "idle" | "working" | "stuck" | "paused" | null;
  /** Live dashboard auth/readiness; URLs must not be issued before the server listens. */
  getDashboardAccess?(): { ready: boolean; token: string | null };
  /** A fresh single-use dashboard login code (`/dashboard`); null while the panel is closed. */
  dashboardMenu?(msg: InboundMessage): Promise<void>;
  issueDashboardLogin?(recipient?: { adapterId: string; userId: string; username?: string }): { display: string; expiresAt: number; ttlMinutes: number } | null;
  /**
   * Sign every web session out and withdraw any unused login code (`/dashboard revoke`): how many sessions
   * ended, and whether that is durable (false: the session file could not be updated or removed, so a
   * restart may bring them back — the caller must say so, not report success).
   */
  revokeWebSessions?(): { count: number; durable: boolean; tokens?: string };
  /** #1920 step 4: a non-admin's `/web` while guest sign-in is on (decided synchronously), and its handling. */
  isGuestWebAsk?(adapterId: string | undefined, userId: string, arg: string): boolean;
  /** M-5956: the connection a `/web` runs under as an administrator's, or null. Only a plain `/web` follows the person. */
  webAskAdmin?(userId: string, adapterId: string, arg: string): string | null;
  guestWebCommand?(ask: { adapterId: string; userId: string; username?: string; arg: string; replyHere: (text: string) => Promise<unknown>; replyPrivately?: (text: string) => Promise<unknown> }): Promise<boolean>;
  /** Bare `/update`: the one card, in words. `/update now` is the immediate path. */
  describeUpdateOffer?(): string;
  /** M-3964: the same words after a fresh update check (bounded; the stored one if it can't finish in time). */
  describeFreshUpdateOffer?(): Promise<string>;
  /** M-3964: a fresh update check before an unpinned `/update now` (bounded). */
  refreshUpdateOffer?(opts?: { forRun?: boolean }): Promise<void>;
  /** M-3967: bare `/update`: the update card with its buttons, posted where it was typed. Null when posted; else the words to reply. */
  /** M-3967: null = the card was posted here; words = the answer; `kept` (M-4120) = the current card is already here (its message id). */
  showUpdateCard?(here: { adapter: ChannelAdapter; adapterId: string; chatId: string; threadId?: string; replaceGone?: string }): Promise<string | null | { kept: string }>;
  /** A pin refuses the immediate path. Null means it may launch. */
  refuseImmediateUpdate?(): string | null;
  /** `/update now` claimed the machine. The card shows updating; the launch is the caller's. */
  beginUpdateRun?(): void;
  /** Persist and edit one `/update` message across the fleet process restart. */
  beginUpdateProgress?(adapter: import("./channel/types.js").ChannelAdapter, chatId: string, threadId: string | undefined, messageId: string): void;
  failUpdateProgress?(message: string): void;
  /**
   * S-315: launch a chat /update's updater through the fleet — it claims the machine when free, so its updater gets a
   * launch key (Phase 2 may be chosen); otherwise unclaimed, as before. `place` is its progress message (null: none).
   */
  /** S-315: another update holds the machine (a chat /update then says so and starts nothing). */
  chatUpdateBusy?(): boolean;
  launchChatUpdate?(origin: string, place: { adapter: import("./channel/types.js").ChannelAdapter; chatId: string; threadId?: string; messageId: string } | null,
    stillAllowed: () => boolean, pin?: string): Promise<void>;
  /** M-3770 (#4480 §4.2): the pre-flight proven again at launch; the refusal in words, or null to go ahead. */
  updatePreflightGate?(origin: "press" | "unattended"): Promise<string | null>;
  /** Persist `/restart full`, wait for idle, then launch the environment-aware service restart. */
  requestFullRestart?(
    adapter: import("./channel/types.js").ChannelAdapter,
    chatId: string,
    threadId: string | undefined,
    messageId: string,
  ): Promise<boolean>;
  /** Post one random, not-yet-dismissed tip with a dismiss button. */
  promptTip?(
    generalName: string,
    adapter: import("./channel/types.js").ChannelAdapter,
    chatId: string,
    threadId?: string,
  ): Promise<"posted" | "empty" | "unavailable">;
  /** Persistently enable advanced tips without waiting for the dismissal threshold. */
  unlockAdvancedTips?(userId: string): boolean;
  /** `/login` backend chooser buttons. Caller enforces fleet-admin. Returns why it could not be posted. */
  promptLoginBackends?(chat: {
    adapter: import("./channel/types.js").ChannelAdapter;
    adapterId: string;
    chatId: string;
    threadId?: string;
  }): Promise<string | undefined>;
  /**
   * Start a remote login session for one backend; returns a status line, or
   * null when a still-valid-auth confirmation prompt was posted instead.
   */
  startLoginSession?(backend: string, chat: {
    adapter: import("./channel/types.js").ChannelAdapter;
    adapterId: string;
    chatId: string;
    threadId?: string;
    /** The requesting human — required by web mode (admin re-check, private token delivery). */
    userId?: string;
  }, opts?: { skipAuthCheck?: boolean; tokenPresent?: boolean; profile?: string }): Promise<string | null>;
  /** Abort the active login session. */
  cancelLoginSession?(): Promise<string>;
  /** Human-readable effective model for an instance (resolves inherited defaults). */
  modelDisplayForInstance?(name: string): string;
  /** M-3943: the account an agent signs in with — a profile name, "default", "invalid", or null when its backend has none. */
  credentialProfileLabel?(name: string, backend?: string): string | null;
  /** How this instance's backend takes a reasoning-effort setting, if at all. */
  effortStrategyFor?(name: string): "runtime" | "restart" | "unsupported";
  /** Configured effort for an instance: per-instance, else fleet default, else none. */
  resolveInstanceEffort?(name: string): { effort: string | null; source: "instance" | "fleet-default" | "unset" };
  /**
   * Show a model-selection inline keyboard for the given instance in a TG topic.
   * Returns a fallback text message if no model list is available (caller should send it).
   * Returns null if the menu was shown successfully.
   */
  promptModelMenu?(
    instanceName: string,
    userId: string,
    channelId: string,
    adapter: import("./channel/types.js").ChannelAdapter,
    chatId: string,
    threadId?: string,
    /** The adapter the menu is posted through: a click must come back through the same one (#754 audit). */
    adapterId?: string,
  ): Promise<string | null>;

  /**
   * #1806: `/backend` in a Telegram chat — its steps as inline keyboards, then one switch. `text` is the typed command
   * (its arguments are the direct form). The caller has checked the channel admin.
   */
  runBackendCommand?(
    instanceName: string,
    text: string,
    userId: string,
    channelId: string,
    adapter: import("./channel/types.js").ChannelAdapter,
    chatId: string,
    threadId?: string,
    adapterId?: string,
  ): Promise<void>;

  /** Configured effort for an instance, for display (null when unset). */
  resolveInstanceEffort?(instanceName: string): { effort: string | null; source: "instance" | "fleet-default" | "unset" };

  /** Apply a reasoning-effort level (runtime paste or persist+restart). */
  applyEffort?(instanceName: string, level: string): Promise<string>;

  /** TG inline-keyboard effort menu; same contract as promptModelMenu. */
  promptEffortMenu?(
    instanceName: string,
    userId: string,
    channelId: string,
    adapter: import("./channel/types.js").ChannelAdapter,
    chatId: string,
    threadId?: string,
    /** The adapter the menu is posted through: a click must come back through the same one (#754 audit). */
    adapterId?: string,
  ): Promise<string | null>;

  /**
   * Post a nonce-armed confirmation before the destructive `/clear` command.
   * Returns null when the buttons were posted, otherwise a user-facing error.
   */
  promptClearConfirmation?(
    instanceName: string,
    channelId: string,
    adapter: import("./channel/types.js").ChannelAdapter,
    chatId: string,
    threadId?: string,
  ): Promise<string | null>;
}
