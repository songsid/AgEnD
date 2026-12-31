import { createHash, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { t } from "../../locale.js";
import { join } from "node:path";
import { IpcServer } from "../../channel/ipc-bridge.js";
import { daemonBudgetMs } from "../../channel/ipc-timeouts.js";
import { formatHumanInboundMessage, humanBodyHash, humanOwnerObjectId } from "../../human-delivery-receipts.js";
import { formatCrossInstanceInboundMessage } from "../../cross-instance-envelope.js";
import { AutoPauseController, readLastInboundAt, writeLastInboundAt } from "../../auto-pause.js";
import { generalByName } from "../../general-instance.js";
import { activeSince, subTopicOf, SUB_TOPIC_IDLE_PAUSE_MS } from "../../sub-topic.js";
import { HangDetector } from "../../hang-detector.js";
import { clearPausedMarker, readPausedAt, writePausedMarker, type PauseReason } from "../../pause-marker.js";
import { turnExpectsPersonReply } from "../../turn-reply-guard.js";
import type { InteractionSnapshot, InstanceState, InstanceStateSnapshot } from "../../backend/types.js";
import type { DeliveryOutbox } from "../../delivery-outbox.js";
import type { InstanceConfig } from "../../types.js";
import type { WorkingStateObservation } from "../../working-state-journal.js";
import type { RecoveryLive } from "../../working-recovery.js";
import { AcpAuthRequiredError, AcpVersionRefusedError, type AcpAdapter } from "./acp-adapter.js";
import { AcpStepStore, type PermissionStepInfo } from "./steps.js";
import { AcpLeftoverError } from "./child-record.js";
import type { RemoteCardAction, RemoteCardOutcome } from "../../remote-card-answer.js";
import type { RemoteCardOption, RemoteQuestionCard } from "../../backend/types.js";
import { cliList, cliText, ownToolName } from "./profiles.js";
import { clampContextPercent, type TokenContextRatio } from "../../context-percent.js";
import type { LiveSteps } from "../../log-service.js";
import { maskSecrets } from "../../log-steps.js";
import { splitAcpModel } from "./model-id.js";
import type { AdapterEvent } from "../types.js";
import type { RequestContextAdmissionPort } from "../../request-context-admission.js";
import type { RequestContextLaunchIdle, RequestContextLaunchRetirement } from "../../request-context-retirement.js";
import type { RequestContextRuntimeOwner, RequestContextTurnSnapshot } from "../../request-context-turns.js";
import type { RequestContextLocalCall } from "../../request-context-call.js";

type Logger = { info(o: object, m?: string): void; warn(o: object, m?: string): void; error(o: object, m?: string): void; debug(o: object, m?: string): void };
type Socket = import("node:net").Socket;
type Msg = Record<string, unknown>;

export interface AcpRunnerOptions {
  readonly name: string;
  readonly config: InstanceConfig;
  readonly instanceDir: string;
  readonly topicMode: boolean;
  readonly backend: string;
  readonly logger: Logger;
  /** Waits before each respawn after a crash (the last repeats). */
  readonly respawnDelaysMs?: readonly number[];
  /** This many crashes within the window stop the respawning (`crash_loop`). */
  readonly crashLoop?: { readonly count: number; readonly windowMs: number };
  /** A running turn with no word from the agent this long is reported as hung. */
  readonly hangAfterMs?: number;
  readonly hangCheckEveryMs?: number;
  /** How often an interruption's cancel is asked again (default 2000 ms; tests shorten it). */
  readonly cancelRetryEveryMs?: number;
  /** How long after the session opens the instance's own MCP server may take to connect before it is reported missing (default 45 s). */
  readonly mcpGraceMs?: number;
  /** Default timeout for `wake()` (default 30 s; scaled in tests). */
  readonly wakeTimeoutMs?: number;
  readonly now?: () => number;
}

interface InboundItem {
  readonly content: string;
  readonly meta: Record<string, string>;
  readonly epoch: number;
  readonly turnId: string;
  /** Sent to the agent exactly as given, with no `[user:]` envelope (a silent schedule's text). */
  readonly raw?: boolean;
  /** An interruption (`/steer`, `steer: true`): who sent it. The turn it found running was cancelled, and the agent is told so before the message. */
  readonly interrupts?: { readonly by: string };
  /** Sent a second time (the CLI refused the first copy after taking it): its "delivered" was reported then. */
  readonly resent?: true;
  /** S-1599: the handover itself (it goes before whatever waits). */
  readonly handover?: true;
  /** How it came in (its human receipt's input kind): a `/steer` keeps `steer` whichever way it is delivered. */
  readonly kind: "fleet_inbound" | "steer" | "btw";
}

const FLEET_RESPONSE_TYPES = new Set([
  "fleet_schedule_response", "fleet_outbound_response", "fleet_decision_response", "fleet_task_response",
  "fleet_display_name_response", "fleet_description_response", "fleet_persona_emoji_response", "fleet_web_theme_response",
]);
const CROSS_INSTANCE_TOOLS = new Set(["send_to_instance", "broadcast", "list_instances", "start_instance", "restart_instance", "create_instance", "delete_instance", "replace_instance", "request_information", "delegate_task", "report_result", "delivery_status", "describe_instance"]);
const TURN_OUTBOUND_TOOLS = new Set(["reply", "react", "edit_message", "send_to_instance", "report_result", "request_information", "delegate_task", "broadcast"]);
const TYPED_TOOLS: Readonly<Record<string, { type: string; prefix: string }>> = {
  set_display_name: { type: "fleet_set_display_name", prefix: "dn" }, set_description: { type: "fleet_set_description", prefix: "desc" },
  list_emojis: { type: "fleet_list_emojis", prefix: "emoji" }, preview_emojis: { type: "fleet_preview_emojis", prefix: "emoji" },
  list_stickers: { type: "fleet_list_stickers", prefix: "emoji" }, preview_stickers: { type: "fleet_preview_stickers", prefix: "emoji" },
  set_persona_emoji: { type: "fleet_set_persona_emoji", prefix: "emoji" },
  task: { type: "fleet_task", prefix: "task" },
  post_decision: { type: "fleet_decision_create", prefix: "dec" }, list_decisions: { type: "fleet_decision_list", prefix: "dec" }, update_decision: { type: "fleet_decision_update", prefix: "dec" },
  create_schedule: { type: "fleet_schedule_create", prefix: "sched" }, list_schedules: { type: "fleet_schedule_list", prefix: "sched" },
  update_schedule: { type: "fleet_schedule_update", prefix: "sched" }, delete_schedule: { type: "fleet_schedule_delete", prefix: "sched" },
};
/** Tools that read files on the agent's side before sending (the tmux daemon does it); not available here. */
const UNSUPPORTED_TOOLS = new Set(["checkout_repo", "release_repo", "get_web_theme", "set_web_theme", "set_web_theme_asset", "reset_web_theme", "get_web_appearance", "preview_web_appearance",
  "set_web_widget", "remove_web_widget", "set_web_ambient", "clear_web_ambient", "office_view", "office_set", "office_pack_check", "office_pack_upload", "office_pack_delete",
  "office_pack_restore", "office_pack_list", "office_set_style"]);

/** AgEnD's own MCP tools that still ask a person, whatever the policy for the rest of the server: they change the fleet. */
const OWN_TOOLS_ASK: ReadonlySet<string> = new Set(["create_instance", "delete_instance", "replace_instance", "start_instance", "restart_instance", "checkout_repo", "release_repo"]);


const DEFAULT_DELAYS = [1000, 2000, 4000, 8000, 16000, 30000];
/** The turn running now, kept in the instance directory until it ends: a daemon that dies (kill -9, OOM, a reboot) leaves it behind. */
export const TURN_RECORD_FILE = "acp-turn.json";

/**
 * What `acp-turn.json` holds: AgEnD's own data about the message the running turn is for — never anything the CLI wrote. Read by the next
 * start: a turn that began and never ended had its reply lost, and the person or instance that sent it is told so, once (must-fix 1).
 */
export interface TurnRecord {
  readonly v: 1;
  readonly turnId: string;
  readonly startedAt: number;
  readonly generation: number;
  /** A person's message: where it was written (web: no chat id), to put the notice next to it. */
  readonly person?: { readonly messageId: string; readonly chatId: string; readonly threadId?: string; readonly adapterId?: string;
    /** When the fleet took the message (its own timestamp): a web chat row keeps it across a restart, where it does not keep the message id. */
    readonly ts?: string };
  /** Another instance's delivery: who sent it, and its outbox delivery when it was a durable one. */
  readonly instance?: { readonly from: string; readonly deliveryId?: string };
}

export function readTurnRecord(dir: string): TurnRecord | null {
  try {
    const file = join(dir, TURN_RECORD_FILE);
    if (!existsSync(file)) return null;
    const r = JSON.parse(readFileSync(file, "utf8")) as Partial<TurnRecord>;
    return r && r.v === 1 && typeof r.turnId === "string" && typeof r.startedAt === "number" ? r as TurnRecord : null;
  } catch { return null; }
}

/** Both CLIs start the declared MCP server while the session opens, so seconds are enough; a loaded host needs room for a Node cold start. */
const MCP_GRACE_MS = 45_000;
const PROXY_TEXT_MAX = 12_000;

/** The line put in front of an interrupting message: the agent must continue the same work, not start over. */
export function interruptedNote(by: string): string {
  return `[AgEnD: your previous turn was interrupted by ${by} before it finished. This is the same conversation: keep what you already know, treat the unfinished work as cut short (a tool call that was running may not have completed), and now handle the message below.]`;
}

/** The identity of a permission card: the request's own step id (JSON-RPC ids restart with every agent process; the step id does not repeat). */
export const permissionCardIdentity = (p: { stepId: string }): string => `acp-permission:${p.stepId}`;

/** A token count as grok's own screen writes it: `850`, `14.9K`, `256K`, `1.2M`. */
export function tokenLabel(n: number): string {
  if (n < 1000) return String(Math.round(n));
  const fmt = (v: number, unit: string): string => `${(Math.round(v * 10) / 10).toString().replace(/\.0$/, "")}${unit}`;
  return Math.round(n / 100) < 10_000 ? fmt(n / 1000, "K") : fmt(n / 1_000_000, "M");
}

/**
 * Use only the step store's safe text. The fleet measures the rendered
 * question with its surrounding chat text, just like a terminal card.
 */
export function permissionQuestion(text: { title: string; subject?: string; clipped?: boolean } | null): string {
  const title = text?.title.replace(/\s+/g, " ").trim() || "a tool";
  const subject = text?.subject?.replace(/\s+/g, " ").trim();
  const notice = text?.clipped ? "\n" + t("card.permission_incomplete") : "";
  return `Permission request: ${title}${subject && !title.includes(subject) ? ` — ${subject}` : ""}${notice}`;
}

/**
 * The fleet-facing side of an ACP instance: what `Daemon` is for a tmux instance, written once for every ACP CLI.
 * It owns the instance's IPC socket (the MCP server and the fleet talk to it), serialises inbound messages into
 * turns, tracks busy/idle/hung, respawns the agent after a crash with backoff, applies the permission policy,
 * builds the chat timeline from adapter events, and reports delivery to the outbox. The protocol itself is the
 * adapter's.
 */
/** The `messageId` a `reply`'s answer from the fleet names (`{ chatId, messageId }`), or undefined. */
function sentMessageId(result: unknown): string | undefined {
  const id = result && typeof result === "object" ? (result as { messageId?: unknown }).messageId : undefined;
  return typeof id === "string" && id ? id : undefined;
}

export class AcpRunner extends EventEmitter {
  readonly bootId = randomUUID();
  readonly steps: AcpStepStore;
  private readonly hang = new HangDetector();
  private ipc: IpcServer | null = null;
  private config: InstanceConfig;
  private readonly now: () => number;

  private outbox: DeliveryOutbox | undefined;
  private decisionSource: (() => readonly { title: string; content: string }[]) | undefined;
  private decisionTeams: (() => string[]) | undefined;
  private statusEmojis: (() => string[] | undefined) | undefined;
  private modelOverride: string | undefined;

  // lifecycle
  private started = false;
  private stopping = false;
  private pausedAt: number | null = null;
  private pauseWake: "active" | "pausing" | "paused" | "waking" = "active";
  private pauseWhenIdle = false;
  private pauseTransition: Promise<void> | null = null;
  private spawnGeneration = 0;
  private crashTimes: number[] = [];
  private respawnTimer: NodeJS.Timeout | null = null;
  private crashLoop = false;
  private errorCause: "unsupervised" | "tmux_recovering" | "error_detected" | null = null;
  private lastError: string | null = null;
  private hangTimer: NodeJS.Timeout | null = null;
  private hangEmitted = false;

  // the instance's own MCP server: connected (it announced itself on the IPC socket) since this launch?
  private mcpServed = false;
  private mcpReported = false;
  private mcpTimer: NodeJS.Timeout | null = null;
  /** The CLI starts its MCP servers with the first prompt (agy): the check waits for a turn to end instead of counting from the launch. */
  private mcpAwaitingTurn = false;
  /** The timeline step of the current never-connected report, so a late connection can take it back. */
  private mcpErrorStepId: string | null = null;

  // turns
  private chain: Promise<void> = Promise.resolve();
  private queued = 0;
  private deliveryEpoch = 0;
  private writesFenced = false;
  private busy = false;
  private stuck = false;
  private stateChangedAt: number;
  private lastActivityAt = 0;
  // idle auto-pause (`auto_pause_after`): the terminal daemon's own clock, fed by ACP's busy / idle instead of the pane
  private readonly autoPause: AutoPauseController;
  private autoPauseRequested = false;
  private workLease: (() => boolean) | null = null;
  private turn: { item: InboundItem; route: { chatId: string; threadId?: string; adapterId?: string }; startedAt: number; text: string; outbound: boolean; consumed: boolean; deliveryId: string | null; attemptNo: number; cancelled: boolean; interjected: { chatId: string; messageId: string; threadId?: string }[];
    /** A cancel was asked for before the prompt left (the agent was still being started): sent right after it. */ cancelPending: boolean;
    /** Durable deliveries added to this turn (`interject`) whose verdict waits for the turn's end: a late refusal can still take them back. */
    pendingDurable: { deliveryId: string; attemptNo: number }[];
    /** People's messages added to this turn (`interject`): their receipts wait for the turn's end, like `pendingDurable`. */
    pendingHuman: { content: string; meta: Record<string, string>; kind: InboundItem["kind"] }[];
    /** How the turn ended (its stop reason, or `error`), once it has. */ ended: string | null } | null = null;
  /** Messages waiting for their turn, in the order they will run (an interruption goes in front of the others). `queued` counts these and the one running. */
  private readonly inbox: InboundItem[] = [];
  private pumping = false;
  /** The message `runItem` has taken from the inbox and not yet started a turn for (it may be waking a paused agent). An interruption in that gap cancels the turn as it starts. */
  private startingItem: InboundItem | null = null;
  private startInterrupted = false;
  private turnSeq = 0;
  private readonly idleWaiters = new Set<() => void>();
  private lastChatId = ""; private lastThreadId: string | undefined; private lastAdapterId: string | undefined;
  private readonly cancelledHumans: { chatId: string; messageId: string; threadId?: string }[] = [];
  private cancelledHumansTimer: NodeJS.Timeout | null = null;

  // fleet requests
  private readonly pending = new Map<string, (msg: Msg) => void>();
  /** The permission cards posted in the chat (`skipPermissions: false`): card identity → the request and what each option does. */
  private readonly permissionCards = new Map<string, { stepId: string; choices: Map<number, "allow" | "deny" | "cancel"> }>();
  private fleetSeq = 0;
  private readonly sessionNames = new Map<Socket, string>();

  constructor(readonly adapter: AcpAdapter, private readonly opts: AcpRunnerOptions) {
    super();
    this.config = opts.config;
    this.now = opts.now ?? Date.now;
    this.stateChangedAt = this.now();
    // A sub-topic child counts from its own last activity (or its start / reopening), as the terminal daemon does (#5654).
    const child = subTopicOf(this.config), inbound = readLastInboundAt(opts.instanceDir);
    this.autoPause = new AutoPauseController(this.autoPauseMs(this.config), child ? activeSince(child, inbound ?? 0) || this.now() : inbound ?? this.now());
    this.steps = new AcpStepStore(opts.instanceDir, this.now, () => this.config.skipPermissions !== false);
    this.steps.onChange(() => { this.emit("steps_changed"); this.syncPermissionCards(); });
    this.restoreLastChat();
    adapter.onEvent(e => this.onAdapterEvent(e));
    adapter.onExit(info => this.onAdapterExit(info));
    adapter.onCancel?.(() => this.steps.cancelAllPermissions("cancelled"));
    const stored = readPausedAt(opts.instanceDir);
    if (stored !== null) { this.pausedAt = stored; this.autoPause.markPaused(stored); }
  }

  /**
   * The idle threshold in ms (`auto_pause_after` minutes; unset or 0: never). General is the dispatcher and is never auto-paused, as in a terminal.
   * A sub-topic child pauses after two idle hours whatever it inherited (#5654), as in a terminal.
   */
  private autoPauseMs(config: InstanceConfig): number {
    if (subTopicOf(config)) return SUB_TOPIC_IDLE_PAUSE_MS;
    const general = config.general_topic === true || generalByName(this.opts.name, config);
    const minutes = typeof config.auto_pause_after === "number" && Number.isFinite(config.auto_pause_after) ? config.auto_pause_after : 0;
    return general ? 0 : Math.max(0, minutes) * 60_000;
  }

  /** The chat timeline, for the Log's live source: this boot's own cursor space. */
  get liveSteps(): LiveSteps {
    // The page's `key` parameter is `<digits>-<digits>` (a transcript's device-inode): this boot's id, as two numbers.
    const [a, b] = [this.bootId.slice(0, 8), this.bootId.slice(9, 13) + this.bootId.slice(14, 18)].map(h => parseInt(h, 16));
    return { key: `${a}-${b}`, snapshot: (after, o) => this.steps.snapshot(after, o), subscribe: l => this.steps.onChange(l) };
  }


  private get log(): Logger { return this.opts.logger; }
  get name(): string { return this.opts.name; }

  // ───────────────────────────────────────────────────────────────── the launch surface (what the lifecycle calls)

  /** Starts the IPC socket and the agent. Throws when the agent refuses (version gate, not signed in). */
  async start(admission?: () => void): Promise<void> {
    admission?.();
    await this.openIpc();
    admission?.();
    this.reportInterruptedTurn();
    try {
      if (this.pausedAt === null) await this.launch(admission);
      else { this.pauseWake = "paused"; this.log.info({ name: this.name }, "acp: started paused; the agent starts on the next message"); }
    } catch (err) {
      await this.closeIpc();
      throw err;
    }
    // As the tmux daemon does, once it has started: the shared fleet process's pid, so `agend ls` without the fleet's API sees the instance as
    // running (a start that was refused leaves none).
    try { writeFileSync(join(this.opts.instanceDir, "daemon.pid"), String(process.pid)); } catch { /* metadata only */ }
    this.started = true;
    this.startHangTimer();
    // Given at once to an agent that runs; one that started paused gets it with the message that wakes it.
    const handover = this.pauseWake === "active" ? this.handoverItem() : null;
    if (handover) { this.queued++; this.inbox.unshift(handover); this.pump(); }
  }

  /** Drops what a start that did not finish left behind. */
  async abortStartup(): Promise<void> {
    this.stopping = true;
    this.clearTimers();
    await this.adapter.stop().catch(() => undefined);
    await this.closeIpc();
  }

  setAgentCredentialIssuer(_issue?: (token: string) => void): void { /* the agent authenticates with its own CLI credentials */ }
  setDeliveryOutboxPort(outbox: DeliveryOutbox | undefined): void { this.outbox = outbox; }
  setWorkLeaseCheck(check?: () => boolean): void { this.workLease = check ?? null; }
  seedActivityNow(): void { this.lastActivityAt = this.now(); this.autoPause.recordActivity(this.now()); }
  setDecisionTeams(teams?: () => string[]): void { this.decisionTeams = teams; }
  setDecisionSource(source?: () => readonly { title: string; content: string }[]): void { this.decisionSource = source; }
  setPeerWorkingDirectories(_peers?: () => string[]): void { /* a tmux/kiro matter */ }
  setStatusEmojiAvoidList(list?: () => string[] | undefined): void { this.statusEmojis = list; }
  /** What a (re)launch needs from the fleet, read at each start so a restart sees current decisions. */
  launchInputs(): { decisions: readonly { title: string; content: string }[] | undefined; teams: string[]; statusEmojis: string[] | undefined; config: InstanceConfig } {
    let teams: string[] = [];
    try { teams = this.decisionTeams?.() ?? []; } catch { /* no teams: fleet and project decisions only */ }
    return { decisions: this.decisionSource?.(), teams, statusEmojis: this.statusEmojis?.(), config: this.config };
  }
  holdStartupIncidents(): void { /* no startup scan raises incidents */ }
  releaseStartupIncidents(): void { /* ditto */ }
  getHangDetector(): HangDetector { return this.hang; }

  // ───────────────────────────────────────────────────────────────── InstanceRunner

  get isPaused(): boolean { return this.pauseWake !== "active"; }
  get lastPausedAt(): number | null { return this.pausedAt; }
  usageHold(): { model: string; since: number } | null { return null; }
  notAcceptingReason(): string | null { return this.pausedAt !== null ? "paused" : this.crashLoop ? "crash loop" : null; }
  get isErrorState(): boolean { return this.errorCause !== null; }
  get errorStateCause(): "unsupervised" | "tmux_recovering" | "error_detected" | null { return this.errorCause; }
  get isCrashLoop(): boolean { return this.crashLoop; }
  get lastErrorType(): string | null { return this.lastError; }
  getConfigSnapshot(): InstanceConfig { return this.config; }
  applyConfigUpdate(value: unknown): void {
    if (!value || typeof value !== "object") return;
    const update = value as Partial<InstanceConfig> & { auto_pause_after?: unknown };
    const before = this.autoPauseMs(this.config);
    this.config = { ...this.config, ...(update as Partial<InstanceConfig>) };
    // null drops the setting (as the terminal daemon reads it); a new threshold starts a fresh countdown.
    if (update.auto_pause_after === null) delete (this.config as { auto_pause_after?: number }).auto_pause_after;
    const after = this.autoPauseMs(this.config);
    if (after !== before) this.autoPause.reconfigure(after, this.now());
  }
  getInstanceState(): InstanceState | "paused" { return this.isPaused ? "paused" : this.stuck ? "stuck" : this.busy ? "working" : "idle"; }
  getProcessStatus(): "running" | "crashed" | "stopped" { return this.adapter.health().process; }
  /** ACP has no mid-turn input: `/steer` and `steer: true` are queued like any message (see `steerMessage`). */
  launchSupportsSteer(): boolean | undefined { return false; }
  get isNewSession(): boolean { return this.adapter.isNewSession; }
  logLaunch(): null { return null; }
  logTranscriptPath(): null { return null; }
  getModelOverride(): string | undefined { return this.modelOverride; }
  setModelOverride(model: string | undefined): void { this.modelOverride = model; }
  isSessionOomStopped(): boolean { return false; }
  isUnclearOomStopped(): boolean { return false; }
  collectHandoverContext(): string { return ""; }
  /**
   * The owner a person's message is bound to when the fleet admits it (#3731 review, must-fix 1): this runner object, the agent process
   * running now and the delivery epoch. A proof is given only while all three are the same; a respawn, a stop or a cancel's new epoch in
   * between leaves the receipt `uncertain`. Null (receipt `uncertain` at once) while no agent process runs or the instance is stopping.
   */
  captureHumanReceiptOwner(): string | null {
    if (this.stopping || this.writesFenced || this.adapter.health().process !== "running") return null;
    return JSON.stringify(["acp", this.bootId, this.spawnGeneration, this.deliveryEpoch, humanOwnerObjectId(this.adapter)]);
  }
  /** Exactly the text the agent is given for this message. */
  humanReceiptWire(content: string, meta: Record<string, string>, _kind: string): string { return this.format(content, receiptWireMeta(meta)); }
  /**
   * A button of a permission card posted in the chat: option `n` is what `choices` of that card says (allow once, deny,
   * cancel the turn), applied exactly as the web's buttons apply it. A request that is no longer waiting is `stale`.
   */
  async answerRemoteCard(identity: string, action: RemoteCardAction): Promise<RemoteCardOutcome> {
    const card = this.permissionCards.get(identity);
    const pending = card ? this.steps.pendingPermissions().find(p => p.stepId === card.stepId) : undefined;
    if (!card || !pending) return { outcome: "stale" };
    if (action.kind !== "option") return { outcome: "refused", reason: "a permission request is answered with its buttons" };
    const decision = card.choices.get(action.n);
    if (!decision) return { outcome: "refused", reason: `no option ${action.n}` };
    const error = this.answerPermissionByUser(pending.stepId, decision);
    return error ? { outcome: "refused", reason: error } : { outcome: "answered" };
  }
  /** The fleet could not apply an answer: the request is still waiting, so its card is posted again. */
  repostRemoteCard(): void {
    const pending = this.steps.pendingPermissions()[0];
    if (!pending) return;
    this.permissionCards.delete(permissionCardIdentity(pending));
    this.postPermissionCard(pending);
  }
  subagentSource(): null { return null; }
  seedErrorPatternOccurrenceCount(): void { /* no pane error patterns */ }
  noteLegacyRestartReminder(): void { /* no legacy continuation */ }
  async kiroMigrationIdle(): Promise<boolean> { return false; }
  async kiroMigrationObservation(): Promise<null> { return null; }
  /** Not a Codex instance: a Codex model switch never restarts it. */
  async codexSwitchRestartIdle(): Promise<null> { return null; }
  getPaneContextSource(): null { return null; }
  compactPaneUi(): null { return null; }
  confirmAuthFailure(): boolean { return false; }
  clearSuspectedAuthFailure(): boolean { return false; }

  /** A paused runner reads as `working`: a gate that waits for "idle" must not take a paused instance for a free one. */
  getInstanceStateSnapshot(): InstanceStateSnapshot {
    const at = this.now(), state = this.getInstanceState();
    return { state: state === "paused" ? "working" : state, unchangedForMs: 0, observedAt: at, stateChangedAt: at, interaction: this.getInteractionSnapshot() };
  }

  // What only the tmux runner has (a native pane, the model the CLI reports, a General host pane): an ACP runner has none of it.
  modelObservation(): null { return null; }
  quotaPaused(): boolean { return false; }
  usesNativePane(): boolean { return false; }
  nativePaneCliVersion(): undefined { return undefined; }
  nativePaneCurrent(): boolean { return false; }
  nativePaneHasExited(): boolean { return false; }
  async nativePauseReady(): Promise<boolean> { return false; }
  nativePauseStillReady(): boolean { return false; }
  nativeDeliveryHold(): null { return null; }
  async reconcileNativeDeliveries(): Promise<boolean> { return false; }
  async generalHostOwner(): Promise<never> { throw new Error("General host owner is unavailable: an ACP instance has no terminal pane"); }
  noteHumanReceiptSettlement(): void { /* no human-receipt reminders for an ACP runner */ }

  // ───────────────────────────────────────────────────────────────── request context (#3731 review, must-fix 1)
  //
  // An ACP instance is never an owned request-context launch. With request context off (the only mode this release can be in, and
  // the default) a turn here is under exactly the rules a tmux turn is under then: the same tool list, the fleet's per-instance tool
  // and contact checks, a restricted room's origin, guests' limits — all applied by the fleet whatever the runner. What a tmux runner
  // adds itself is refused here instead of skipped: a Hub question is not delivered (the fleet refuses it, `registerHubContactAdmission`
  // throws as the backstop) and a restricted Classic room does not start an ACP instance (`setClassicRestriction`). With request context
  // installed, an ACP start is refused (`setRequestContextLocalLifecycle`, `bindRequestContextPolicy`), and its first activation cannot
  // proceed while an ACP instance runs (`captureRequestContextIdle` is null). Nothing here grants anything.

  private requestContextAdmissionPort: RequestContextAdmissionPort | undefined;
  /** Kept for the same owner check the tmux runner does; an ACP runner admits nothing differently while the port is held. */
  setRequestContextAdmission(port: RequestContextAdmissionPort): void {
    if (this.requestContextAdmissionPort && this.requestContextAdmissionPort !== port) throw Error("Request-context admission owner differs");
    this.requestContextAdmissionPort = port;
  }
  /** Request context installed: an ACP instance is not started under it (its turns are not bound to a context yet). */
  setRequestContextLocalLifecycle(): never { throw new Error(`"${this.name}" runs over ACP, which does not support request context yet: it is not started while request context is installed. Set its execution mode to Terminal to run it.`); }
  bindRequestContextPolicy(): never { this.setRequestContextLocalLifecycle(); }
  /**
   * A restricted Classic room limits the agent's agend tools (the tmux runner hands the allowed list to its MCP server and checks the
   * CLI's own guard): an ACP instance has neither yet, so it is not started in one. A legacy (unrestricted) room changes nothing.
   */
  setClassicRestriction(input: { mode?: unknown }): void {
    if (input?.mode === "restricted") throw new Error(`"${this.name}" runs over ACP, which cannot apply a restricted room's tool limits yet: it is not started in a restricted room.`);
  }
  /** No call of this runner is ever covered by a request context (none is bound), exactly as a tmux runner with request context off. */
  requestContextCallsRequired(): boolean { return false; }
  requestContextCall(_callId: string): RequestContextLocalCall | null { return null; }
  requestContextTurnSnapshot(): RequestContextTurnSnapshot | null { return null; }
  requestContextTurnCurrent(_snapshot: RequestContextTurnSnapshot): boolean { return false; }
  captureRequestContextOwner(): Readonly<RequestContextRuntimeOwner> | null { return null; }
  requestContextHelperReadiness(): Readonly<{ version: 1; generation: string; ready: boolean }> | null { return null; }
  /** Never an idle proof: the first activation of request context waits (refuses) while an ACP instance runs. */
  async captureRequestContextIdle(): Promise<RequestContextLaunchIdle | null> { return null; }
  async captureRequestContextRetirement(): Promise<RequestContextLaunchRetirement> { throw Error("Owned launch unavailable for retirement"); }
  getRequestContextLaunchSpec(): never { throw Error("Request launch kind unavailable"); }
  requestContextLaunchObservation() {
    return Object.freeze({ daemonBootId: this.bootId, spawnGeneration: this.spawnGeneration, launchFenceEpoch: this.spawnGeneration,
      observation: this.getWorkingStateObservation(), pendingCalls: 0, responseWaiters: this.pending.size, paneWriteBusy: false,
      queuedInputs: this.inbox.length, transcriptOpen: this.busy, starting: this.adapter.health().process !== "running" && !this.isPaused,
      stopping: this.stopping, replacementRequired: true });
  }
  /** A Hub room's conversation generation is the tmux runner's: an ACP runner keeps none. */
  roomConversationGeneration(): string | null { return null; }
  /** Backstop: the fleet refuses a Hub question for an ACP agent before it gets here. */
  registerHubContactAdmission(_cid: string, _body: string, _admit: () => Promise<() => boolean>): never { throw new Error("Hub questions are not available for an agent that runs over ACP"); }
  /** The fleet's delivery epoch, taken before a person's message is bound to this runner (human receipts carry it). */
  adoptFleetDeliveryEpoch(epoch: number): void { if (Number.isSafeInteger(epoch) && epoch > this.deliveryEpoch) this.deliveryEpoch = epoch; }
  /** The model the session runs on, as the agent reports it (else the configured one). */
  launchedModel(): string | undefined { return this.adapter.configOption("model")?.currentValue || this.modelOverride || this.config.model; }
  /** The permission card shown in the chat now, if any. */
  currentRemoteCardIdentity(): string | null { return this.permissionCards.keys().next().value ?? null; }
  /** claude-code only. */
  async quiesceClaudeCredential(): Promise<boolean> { return false; }
  async claudeCredentialRetired(): Promise<boolean> { return false; }

  getInteractionSnapshot(): InteractionSnapshot {
    const waiting = this.steps.pendingPermissions().length > 0;
    const at = this.now();
    return {
      phase: waiting ? "waiting" : "clear", kind: waiting ? "permission" : null, reason: waiting ? "permission" : null,
      episode: null, owner: this.owner(), since: waiting ? at : null, observedAt: at, confirmedAt: waiting ? at : null,
      ageMs: waiting ? 0 : null, stale: false, suspected: false,
    };
  }

  private owner() { return { bootId: this.bootId, spawnGeneration: this.spawnGeneration, launchAttempt: this.spawnGeneration, launchFenceEpoch: this.spawnGeneration }; }

  getWorkingStateObservation(): WorkingStateObservation {
    const backend = this.opts.backend;
    const t = this.turn;
    return {
      owner: this.owner(), backend,
      configuration: createHash("sha256").update(JSON.stringify([backend, this.config.working_directory, "acp"])).digest("hex"),
      executionState: this.getProcessStatus() === "running" ? this.isPaused ? "paused" : this.stuck ? "stuck" : this.busy ? "working" : "idle" : null,
      processStatus: this.getProcessStatus(), sessionId: this.adapter.sessionId(), backendTurnId: null, backgroundWork: null,
      workOrigin: "unknown", // M-5450: not tracked here. Left out, it would read as an older version's record.
      turn: t ? { generation: this.turnSeq, deliveryId: t.deliveryId, correlationId: t.item.meta.correlation_id ?? null, messageId: t.item.meta.message_id ?? null, cancelled: t.cancelled, completionDelivered: t.outbound } : null,
    };
  }

  /** Never continues an interrupted turn: ACP has no safe way to know what a half-finished turn already did. */
  getWorkingRecoveryState(): RecoveryLive {
    const o = this.getWorkingStateObservation();
    return { owner: JSON.stringify(o.owner), configuration: o.configuration, sessionId: o.sessionId, idle: false, paused: this.isPaused, stopped: false,
      legacyPending: false, legacyCovered: true, nativeWork: false, cancelled: true, background: null };
  }
  recoveryWorkedAndIdle(): boolean { return false; }
  async deliverWorkingRecovery(_content: string, delivery: { deliveryId: string; attemptNo: number }): Promise<void> {
    this.outbox?.retryBeforeBegin(delivery.deliveryId, this.bootId, delivery.attemptNo, "acp instances do not continue interrupted work", 60_000);
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.clearTimers();
    await this.settleOnStop("stopped");
    await this.adapter.stop().catch(() => undefined);
    this.wakeIdleWaiters();
    await this.closeIpc();
    this.steps.interrupt();
    try { unlinkSync(join(this.opts.instanceDir, "daemon.pid")); } catch { /* metadata only */ }
  }

  waitForIdle(quietMs = 5000): Promise<void> {
    if (!this.busy) return Promise.resolve();
    return new Promise(resolve => {
      const done = () => { clearTimeout(t); this.idleWaiters.delete(done); resolve(); };
      const t = setTimeout(done, Math.max(quietMs, 1000)); t.unref?.();
      this.idleWaiters.add(done);
    });
  }

  requestPauseWhenIdle(opts: { reconfirmAuth?: boolean; reason?: PauseReason } = {}): void {
    if (this.pauseWake === "paused") return;
    if (!this.busy) { void this.pause(opts.reason ?? "auth"); return; }
    this.pauseWhenIdle = true;
  }

  get hasPendingPauseWake(): boolean { return this.pauseWake === "pausing" || this.pauseWake === "waking"; }
  async waitForPauseWakeTransition(): Promise<void> { await this.pauseTransition?.catch(() => undefined); }

  async pause(reason: PauseReason = "operator"): Promise<void> {
    if (this.pauseWake !== "active") return;
    if (this.busy) return; // the same rule as a pane that is not idle: not now
    this.pauseWake = "pausing";
    this.pauseTransition = (async () => {
      this.pausedAt = this.now();
      writePausedMarker(this.opts.instanceDir, this.pausedAt, reason);
      this.clearRespawn();
      this.clearMcpTimer();
      await this.adapter.stop().catch(() => undefined);
      this.pauseWake = "paused";
      this.autoPause.markPaused(this.pausedAt);
      this.emit("auto_paused", { pausedAt: this.pausedAt });
    })().finally(() => { this.pauseTransition = null; });
    await this.pauseTransition;
  }

  async wake(timeoutMs = this.opts.wakeTimeoutMs ?? 30_000): Promise<void> {
    while (true) {
      if (this.pauseWake === "active") return;
      if (this.pauseWake === "waking" && this.pauseTransition) { await this.pauseTransition; return; }
      if (this.pauseWake === "pausing" && this.pauseTransition) { await this.waitForPauseWakeTransition(); continue; }
      if (this.pauseWake !== "paused") return;
      break;
    }
    this.pauseWake = "waking";
    let timedOut = false;
    let timer: NodeJS.Timeout | null = null;
    const admission = () => {
      if (this.stopping) throw new Error("the instance is stopping");
      if (timedOut) throw new Error("wake timed out");
    };
    const transition = (async () => {
      const launchPromise = this.launch(admission);
      try {
        await Promise.race([
          launchPromise,
          new Promise<never>((_, rej) => {
            timer = setTimeout(() => { timedOut = true; rej(new Error("wake timed out")); }, timeoutMs);
            timer.unref?.();
          }),
        ]);
        if (this.stopping || timedOut) throw new Error(this.stopping ? "the instance is stopping" : "wake timed out");
      } catch (err) {
        if (timer) { clearTimeout(timer); timer = null; }
        // Retire and drain the in-flight launch completely before releasing wake ownership, so a slow session/load
        // cannot finish afterwards and leave the adapter "already started" while paused.
        await this.adapter.stop().catch(() => undefined);
        await launchPromise.catch(() => undefined);
        this.pauseWake = "paused";
        throw err;
      } finally {
        if (timer) { clearTimeout(timer); timer = null; }
      }
      clearPausedMarker(this.opts.instanceDir);
      this.pausedAt = null;
      this.pauseWake = "active";
      this.autoPauseRequested = false;
      this.autoPause.markAwake(this.now());
      this.emit("auto_woke");
    })().finally(() => { if (this.pauseTransition === transition) this.pauseTransition = null; });
    this.pauseTransition = transition;
    await transition;
  }

  fenceDeliveryWritesForStop(): void { this.writesFenced = true; }
  waitForDeliveryWritesToDrain(timeoutMs: number): Promise<boolean> {
    return Promise.race([this.chain.then(() => true), new Promise<boolean>(r => { const t = setTimeout(() => r(false), timeoutMs); t.unref?.(); })]);
  }

  /** A cancel from the person: messages that have not started are dropped (their epoch is stale), the running turn is cancelled by the caller. */
  clearPendingDeliveries(fleetEpoch?: number): void {
    this.deliveryEpoch = fleetEpoch === undefined ? this.deliveryEpoch + 1 : Math.max(this.deliveryEpoch, fleetEpoch);
    if (this.turn) this.turn.cancelled = true;
    this.log.info({ deliveryEpoch: this.deliveryEpoch }, "acp: pending deliveries cleared by cancel");
  }

  /** The cancel key for a tmux pane is a cancel request here (`cancelRunner` normally goes through the adapter). */
  async sendEscape(): Promise<void> {
    this.steps.cancelAllPermissions("cancelled");
    await this.adapter.cancel();
  }

  // ───────────────────────────────────────────────────────────────── the agent process

  private async launch(admission?: () => void): Promise<void> {
    this.spawnGeneration++;
    // A request an earlier agent process asked can no longer be answered: that process is gone, and the new one numbers its own from the start.
    this.steps.dropPermissionsOtherThan(this.spawnGeneration);
    this.stuck = false;
    try {
      await this.adapter.start({ admission });
      this.errorCause = null; this.lastError = null;
      this.touchState();
      // A stop that came in while the agent was starting has already cleared the timers: nothing is armed for an instance that is going away.
      if (!this.stopping) this.armMcpWatch();
      void this.applyConfiguredSettings(this.spawnGeneration);
    } catch (err) {
      this.noteStartFailure(err);
      throw err;
    }
  }

  private noteStartFailure(err: unknown): void {
    const message = (err as Error).message;
    this.errorCause = "error_detected";
    this.lastError = err instanceof AcpAuthRequiredError ? "auth" : err instanceof AcpVersionRefusedError ? "version" : err instanceof AcpLeftoverError ? "leftover" : "start";
    this.log.error({ name: this.name, error: message, kind: this.lastError }, "acp: the agent did not start");
    // Shown in the topic and kept in the event log by the lifecycle's launch-warning handler.
    this.emit("backend_launch_warning", { name: this.name, message });
  }

  private onAdapterExit(info: { code: number | null; signal: NodeJS.Signals | null; expected: boolean }): void {
    this.cancelHangEpisode();
    if (info.expected || this.stopping) return;
    this.log.warn({ name: this.name, ...info }, "acp: the agent process ended unexpectedly");
    void this.settleOnStop("crashed");
    this.steps.dropPermissionsOtherThan(-1);
    this.steps.error("The agent process ended unexpectedly.");
    this.setBusy(false);
    this.recordCrashAndRespawn();
  }

  /** Apply the bounded crash-loop policy to both unexpected exits and failed respawn handshakes. */
  private recordCrashAndRespawn(): void {
    if (this.stopping || this.pausedAt !== null || this.crashLoop) return;
    const at = this.now();
    const loop = this.opts.crashLoop ?? { count: 5, windowMs: 5 * 60_000 };
    this.crashTimes = [...this.crashTimes.filter(t => at - t < loop.windowMs), at];
    if (this.crashTimes.length >= loop.count) {
      this.clearRespawn();
      this.crashLoop = true;
      this.errorCause = "error_detected";
      this.emit("crash_loop");
      return;
    }
    this.scheduleRespawn(this.crashTimes.length);
  }

  private scheduleRespawn(attempt: number): void {
    if (this.stopping || this.pausedAt !== null || this.crashLoop) return;
    const delays = this.opts.respawnDelaysMs ?? DEFAULT_DELAYS;
    const wait = delays[Math.min(attempt - 1, delays.length - 1)] ?? 1000;
    this.clearRespawn();
    this.respawnTimer = setTimeout(() => {
      this.respawnTimer = null;
      if (this.stopping || this.pausedAt !== null || this.crashLoop) return;
      void this.launch().then(() => {
        this.log.info({ name: this.name }, "acp: respawned");
        this.emit("crash_respawn");
      }).catch(err => {
        // A refusal (version, sign-in) does not get better by trying again: stay down and say why.
        if (err instanceof AcpVersionRefusedError || err instanceof AcpAuthRequiredError || err instanceof AcpLeftoverError) return;
        this.recordCrashAndRespawn();
      });
    }, wait);
    this.respawnTimer.unref?.();
  }

  private clearRespawn(): void { if (this.respawnTimer) { clearTimeout(this.respawnTimer); this.respawnTimer = null; } }

  private clearMcpTimer(): void { if (this.mcpTimer) { clearTimeout(this.mcpTimer); this.mcpTimer = null; } }

  private clearTimers(): void {
    this.clearRespawn();
    if (this.hangTimer) { clearInterval(this.hangTimer); this.hangTimer = null; }
    this.clearMcpTimer();
    if (this.cancelledHumansTimer) { clearTimeout(this.cancelledHumansTimer); this.cancelledHumansTimer = null; }
  }

  // ───────────────────────────────────────────────────────────────── hang

  private startHangTimer(): void {
    const every = this.opts.hangCheckEveryMs ?? 15_000;
    this.hangTimer = setInterval(() => { this.checkHang(); this.checkAutoPause(); }, every);
    this.hangTimer.unref?.();
  }

  /** An outstanding turn with no word from the agent for `hangAfterMs` (a person has to answer a permission: not a hang). */
  checkHang(): void {
    if (!this.busy || !this.turn || this.steps.pendingPermissions().length > 0) { this.hangEmitted = false; return; }
    const limit = this.opts.hangAfterMs ?? this.hangAfterFromConfig();
    const last = Math.max(this.adapter.health().lastEventAt ?? 0, this.turn.startedAt);
    const quiet = this.now() - last;
    if (quiet < limit) { this.cancelHangEpisode(); return; }
    if (!this.stuck) { this.stuck = true; this.touchState(); }
    if (!this.hangEmitted) {
      this.hangEmitted = true;
      if ((this.config as { hang_detector?: { enabled?: boolean } }).hang_detector?.enabled !== false) this.hang.emit("hang", { unchangedForMs: quiet });
    }
  }

  /**
   * Idle auto-pause: the same rule as a terminal agent (daemon.ts), with ACP's own idle. Nothing is running or waiting, no permission
   * request waits for a person, the agent was last given work longer than `auto_pause_after` minutes ago, and no work lease holds it.
   * The fleet pauses it (the agent process is stopped; the next message wakes it and resumes its conversation).
   */
  checkAutoPause(): void {
    if (this.autoPauseRequested || this.pauseWake !== "active" || this.stopping || !this.started) return;
    if (this.busy || this.queued > 0 || this.steps.pendingPermissions().length > 0 || this.getInstanceState() !== "idle") return;
    if (!this.autoPause.observe("idle", this.now())) return;
    try { if (this.workLease?.() === true) return; } catch { return; }
    this.autoPauseRequested = true;
    this.emit("auto_pause_requested", { name: this.name, idleSince: this.stateChangedAt, reason: "idle" satisfies PauseReason });
  }

  /** Work reached the agent (a delivery, a person's message): the idle clock restarts, and survives a restart like a terminal's. */
  private noteWorkActivity(): void {
    const at = this.now();
    this.autoPause.recordActivity(at);
    try { writeLastInboundAt(this.opts.instanceDir, at); } catch (err) { this.log.warn({ error: (err as Error).message }, "acp: could not persist the last activity time"); }
  }

  private cancelHangEpisode(): void {
    this.hangEmitted = false;
    if (this.stuck) { this.stuck = false; this.touchState(); }
  }

  private hangAfterFromConfig(): number {
    const minutes = (this.config as { hang_detector?: { timeout_minutes?: number } }).hang_detector?.timeout_minutes;
    return (typeof minutes === "number" && minutes > 0 ? minutes : 10) * 60_000;
  }

  // ───────────────────────────────────────────────────────────────── the instance's own MCP server

  /** A launch starts the count again: the server is declared in `session/new`, so each new session must bring it up. */
  private armMcpWatch(): void {
    this.mcpServed = false;
    this.mcpReported = false;
    this.mcpErrorStepId = null;
    this.clearMcpTimer();
    // agy connects the server it is given at different times: for a NEW session (`session/new`) only when the first prompt arrives,
    // so an instance nobody has written to yet has not had the chance and counting from the launch would report every idle agy; for a
    // RESUMED one (`session/load`) as soon as the session is loaded. For agy the count therefore starts when a turn ends, either way:
    // after a resume the server is normally already connected by then (and its first word retracts nothing), so waiting costs nothing.
    this.mcpAwaitingTurn = this.adapter.profile.mcpConnects === "first_prompt";
    if (!this.mcpAwaitingTurn) this.startMcpTimer();
  }

  private startMcpTimer(): void {
    this.clearMcpTimer();
    const generation = this.spawnGeneration;
    const session = this.adapter.sessionId();
    this.mcpTimer = setTimeout(() => {
      this.mcpTimer = null;
      // Only for the launch that armed it, and only while that launch is the one running: an agent that was stopped, paused or
      // replaced since has nothing to report.
      if (generation !== this.spawnGeneration || this.stopping || (this.pauseWake !== "active" && this.pauseWake !== "waking")) return;
      if (this.adapter.health().process !== "running" || this.adapter.sessionId() !== session) return;
      this.checkMcpConnected();
    }, this.opts.mcpGraceMs ?? MCP_GRACE_MS);
    this.mcpTimer.unref?.();
  }

  /** A turn has ended: for a CLI that starts its server with the first prompt, the grace period starts now. */
  private mcpTurnEnded(): void {
    if (!this.mcpAwaitingTurn) return;
    this.mcpAwaitingTurn = false;
    if (!this.mcpServed && !this.mcpReported) this.startMcpTimer();
  }

  /** The server's first word on the IPC socket (`mcp_ready`, or a tool call) is the proof it is up; it also retracts an earlier report. */
  private noteMcpServing(_socket: Socket): void {
    if (this.mcpServed) return;
    this.mcpServed = true;
    this.mcpAwaitingTurn = false;
    this.clearMcpTimer();
    if (!this.mcpReported) return;
    this.mcpReported = false;
    // The error line the report put in the chat is taken back: the person saw a failure that did not happen.
    if (this.mcpErrorStepId) this.steps.retractError(this.mcpErrorStepId, "The agend MCP server connected after all: the earlier warning was a false alarm and nothing was lost.");
    this.mcpErrorStepId = null;
    if (this.lastError === "mcp") { this.errorCause = null; this.lastError = null; }
    this.log.info({ name: this.name }, "acp: the agend MCP server connected after all");
    this.emit("mcp_recovered", { name: this.name, source: "late_connect" });
  }

  /**
   * The agent is running and nothing of this instance's MCP server ever connected: no `reply`, no cross-instance tools.
   * As for a tmux instance: logged, kept in the event log, told in the topic and on the web (the shared `mcp_died` incident
   * with `neverConnected`), and shown in the chat timeline. No automatic restart: a restart of the same declaration would not
   * change what this launch did, and the agent still answers (its text is relayed as the reply).
   */
  private checkMcpConnected(): void {
    if (this.mcpServed || this.mcpReported) return;
    this.mcpReported = true;
    this.errorCause = "error_detected";
    this.lastError = "mcp";
    const grace = this.opts.mcpGraceMs ?? MCP_GRACE_MS;
    this.log.error({ name: this.name, graceMs: grace }, "acp: the agend MCP server never connected after the session opened — instance has no agend tools");
    this.mcpErrorStepId = this.steps.error("The agend MCP server never connected: this agent has no agend tools (it cannot reply through the reply tool or reach other instances). Restart the instance; if it repeats, check the CLI's own MCP messages in the Log.", { running: "keep" });
    this.emit("mcp_died", { name: this.name, pid: 0, autoRestart: false, authSuspected: false, neverConnected: true, acp: true });
  }

  /** Whether the instance's MCP server has connected since this launch (for status and tests). */
  get mcpConnected(): boolean { return this.mcpServed; }

  // ───────────────────────────────────────────────────────────────── terminal-only input

  /**
   * `raw_paste` is a tmux operation: bytes typed into a pane (`/effort`, `/model`, `/compact`, `/clear`, `/save`, `/chat load`).
   * An ACP agent has no pane, and what it gets is a prompt, so a command pasted here would be read as a question and cost a
   * whole turn. The fleet answers each of those commands itself before sending (`FleetManager.instanceRunsAcp`), so the only
   * `raw_paste` that is meant for an ACP instance is a silent schedule's text, which goes in as a prompt as it is; anything else
   * is dropped here, with a log line, as the backstop for a caller that did not ask first.
   */
  private onRawPaste(msg: Msg): void {
    const content = String(msg.content ?? msg.text ?? "");
    if (msg.silent_schedule === true && typeof msg.delivery_id === "string") {
      const meta: Record<string, string> = { delivery_id: msg.delivery_id, delivery_attempt: String(msg.delivery_attempt ?? ""), source: "schedule" };
      this.pushChannelMessage(content, meta, undefined, this.captureEpoch(msg.delivery_epoch), true);
      return;
    }
    this.log.warn({ name: this.name, preview: maskSecrets(content).slice(0, 60), type: msg.type }, "acp: terminal input was not sent — an ACP instance has no terminal; it is not a prompt");
    if (typeof msg.notify_written === "string") this.ipc?.broadcast({ type: "raw_paste_written", id: msg.notify_written, outcome: "not_written" });
  }

  /**
   * Apply the instance's configured model and effort to the session through ACP (`session/set_config_option`): the way an
   * agent that takes no launch flag for them (agy) honours fleet.yaml, and the same for one that does (grok). A value the
   * agent does not offer is reported as a launch warning, never typed anywhere.
   */
  private async applyConfiguredSettings(generation: number): Promise<void> {
    const effort = (this.config as InstanceConfig & { effort?: string }).effort;
    // The configured model may be a tmux-style id that carries its effort level (`gemini-4-hydrogen-medium`): ACP takes the
    // model and the effort apart, so it is split first. A level the id carried is used only when no effort is configured.
    const configuredModel = this.modelOverride ?? this.config.model;
    const offeredModels = this.adapter.configOption("model")?.values ?? [];
    const split = configuredModel && offeredModels.length ? splitAcpModel(configuredModel, offeredModels) : null;
    const wanted: [string, string | undefined][] = [["model", split?.model ?? configuredModel], ["thought_level", effort ?? split?.level]];
    for (const [category, value] of wanted) {
      if (!value || generation !== this.spawnGeneration) continue;
      const current = this.adapter.configOption(category)?.currentValue;
      if (current === value) continue;
      const result = await this.adapter.setConfigOption(category, value);
      if (!result.ok) {
        this.log.warn({ name: this.name, category, value, reason: result.reason, accepted: cliList(result.accepted) }, "acp: a configured setting was not applied");
        if (result.reason === "invalid" || result.reason === "failed") {
          const message = `${category === "model" ? "model" : "effort"} "${value}" was not applied: ${cliText(result.message)}${result.accepted.length ? ` (it offers: ${cliList(result.accepted)})` : ""}. It runs on its own setting.`;
          this.emit("backend_launch_warning", { name: this.name, message });
          // The log line and the topic message are not where a person looks first: the chat says it too.
          if (generation === this.spawnGeneration) this.steps.error(`The configured ${message}`, { running: "keep" });
        }
      }
    }
  }

  /**
   * Set the live session's reasoning effort or model through ACP. The caller has already persisted the value for the next start.
   * A tmux-style model id (model plus effort level) is split as at start; the level it carries is applied only when no effort is configured.
   */
  async setSessionSetting(kind: "effort" | "model", value: string): Promise<import("./acp-adapter.js").SetConfigResult> {
    if (kind === "effort") return this.adapter.setConfigOption("thought_level", value);
    const split = splitAcpModel(value, this.sessionSettingValues("model"));
    const result = await this.adapter.setConfigOption("model", split?.model ?? value);
    if (result.ok && split?.level && !(this.config as InstanceConfig & { effort?: string }).effort) await this.adapter.setConfigOption("thought_level", split.level);
    return result;
  }
  /** The values the live session offers for `effort` / `model` (empty when the agent is not running or offers none). */
  sessionSettingValues(kind: "effort" | "model"): readonly string[] { return this.adapter.configOption(kind === "effort" ? "thought_level" : "model")?.values ?? []; }

  // ───────────────────────────────────────────────────────────────── inbound messages and turns

  /** Admit one message (a person's, another instance's, a schedule's). Returns at once; the turn runs when its turn comes. */
  pushChannelMessage(content: string, meta: Record<string, string>, _targetSession?: string, deliveryEpoch = this.deliveryEpoch, raw = false, kind: "fleet_inbound" | "btw" = "fleet_inbound"): void {
    this.admit(content, meta, deliveryEpoch, { raw, kind });
  }

  /**
   * An interruption (`/steer`, or `steer: true` from another instance). Where the CLI has its own verified way to add a message to the running turn
   * (grok's `_x.ai/interject`, agy's folded second `session/prompt`) that is used: the turn is not cancelled, the message joins it at the CLI's
   * next safe point. Otherwise (or when the CLI did not take it) ACP has no mid-turn input, so the running turn is cancelled (`session/cancel`,
   * and any permission request it waits on is answered "cancelled") and when it has ended this message runs next, in the same session, with a line
   * in front saying the previous turn was cut short. That form goes ahead of the messages already queued, which keep their order behind it.
   *
   * Cancelling is never done on someone else's behalf (#3731 review, must-fix 3): the cancel form is used only when the sender started the
   * running turn (`actorKey`), or the fleet stamped the sender an admin (`actor_admin`). Otherwise the message waits in the queue like any
   * other, and says it could not interject (`held`). On a CLI release whose way of interjecting has not been verified, nothing interjects
   * or cancels: the message waits (`held_unverified`, must-fix 4).
   */
  interruptMessage(content: string, meta: Record<string, string>, deliveryEpoch = this.deliveryEpoch): void {
    this.admit(content, meta, deliveryEpoch, { kind: "steer", interrupt: { admin: false } });
  }

  /**
   * "Send now": the message with this id still waits in the queue — it is taken out and sent as an interruption, so it is not in the queue
   * a second time. Returns how it goes, or null when it is not waiting (it has started, or it is gone, or the runner is stopped): then nothing
   * is sent and nothing is queued for later replay. The fleet lets only the message's author or an admin ask (must-fix 3).
   * `held` / `held_unverified`: it could not interject, and keeps its place in the queue.
   */
  interruptQueued(messageId: string, admin = false): InterruptPlan | null {
    if (this.stopping || !this.started || this.adapter.health().process !== "running") return null;
    const at = this.inbox.findIndex(i => !i.raw && i.meta.message_id === messageId);
    if (at < 0) return null;
    const item = this.inbox[at]!;
    const plan = this.interruptPlan(item.meta, admin);
    if (plan === "held" || plan === "held_unverified") return plan;
    this.inbox.splice(at, 1);
    this.queued--;
    this.admit(item.content, item.meta, item.epoch, { kind: item.kind, interrupt: { admin } });
    return plan;
  }

  /** How an interruption sent now would be delivered (see `InterruptPlan`), by `meta`'s sender, `admin` when the fleet says an admin asks. */
  interruptMode(meta: Record<string, string> = {}, admin = false): InterruptPlan { return this.interruptPlan(meta, admin); }

  private interruptPlan(meta: Record<string, string>, admin: boolean, native = true): InterruptPlan {
    if (this.queued === 0) return "idle";
    const gate = this.adapter.interjectGate;
    if (gate === "unverified") return "held_unverified";
    const turn = this.turn;
    if (native && gate === "verified" && turn && !turn.cancelled && !this.inbox.some(i => i.interrupts) && this.adapter.canInterject) return "add";
    return this.mayCancelFor(meta, admin) ? "interrupt" : "held";
  }

  /** Whether an interruption from `meta`'s sender may cut the running turn short: the sender started it, or is an admin (stamped by the fleet). */
  private mayCancelFor(meta: Record<string, string>, admin: boolean): boolean {
    if (admin || meta.actor_admin === "1") return true;
    const running = this.turn?.item ?? this.startingItem;
    const asker = actorKey(meta);
    return !!running && !!asker && asker === actorKey(running.meta);
  }

  /**
   * The CLI took `content` into the turn that is running: it is a step of that turn, delivered, and confirmed when the turn ends as it should.
   * When the CLI does not take it (an error, a refusal, the turn ended meanwhile) the message goes the other way: cancel and a new prompt
   * (only when the sender may cancel; otherwise it waits in the queue).
   */
  private async interjectInto(turn: NonNullable<AcpRunner["turn"]>, content: string, meta: Record<string, string>, deliveryEpoch: number, admin: boolean, kind: InboundItem["kind"]): Promise<void> {
    const status = statusOf(meta);
    const receipt = { content, meta, kind };
    let taken: false | "taken" | "announced" | "folded" = false;
    let refusedLate = false;
    let record: { stepId: string; durable?: { deliveryId: string; attemptNo: number } } | null = null;
    try {
      taken = await this.adapter.interject(this.format(content, meta), error => {
        refusedLate = true;
        // The CLI took the message and then refused it: it was not delivered, and what was reported about it is taken back.
        if (status) { const at = turn.interjected.findIndex(s => s.messageId === status.messageId); if (at >= 0) turn.interjected.splice(at, 1); }
        if (record) this.steps.refuseUserMessage(record.stepId);
        { const at = turn.pendingHuman.indexOf(receipt); if (at >= 0) turn.pendingHuman.splice(at, 1); }
        const durable = record?.durable;
        if (durable) {
          const at = turn.pendingDurable.findIndex(d => d.deliveryId === durable.deliveryId);
          if (at >= 0) turn.pendingDurable.splice(at, 1);
          if (this.outbox?.abort(durable.deliveryId, this.bootId, durable.attemptNo, "the CLI refused the added prompt")) {
            this.log.warn({ name: this.name, deliveryId: durable.deliveryId, error: error.message }, "acp: the interjection was refused after being taken; the delivery goes back to the outbox");
            return;
          }
        }
        this.log.warn({ name: this.name, error: error.message }, "acp: the interjection was refused after being taken; sending the message again");
        const { delivery_id: _id, delivery_attempt: _attempt, ...plain } = meta;
        this.admit(content, durable ? plain : meta, deliveryEpoch, { kind, interrupt: { admin }, native: false, resent: true });
        if (status) this.emit("message_steered", { ...status, steer: "refused" });
      });
    } catch { taken = false; }
    if (refusedLate) return;
    if (!taken) {
      this.log.info({ name: this.name }, "acp: the CLI did not take the interjection; interrupting the turn instead (if the sender may), else it waits");
      this.admit(content, meta, deliveryEpoch, { kind, interrupt: { admin }, native: false });
      return;
    }
    const endedNormally = (taken === "announced" || taken === "folded") && turn.ended === "end_turn" && !turn.cancelled;
    if (!endedNormally && (this.turn !== turn || turn.cancelled || turn.ended !== null)) {
      this.log.warn({ name: this.name, ended: turn.ended }, "acp: the turn ended or was cancelled while the interjection was in flight; sending the message again as its own");
      this.admit(content, meta, deliveryEpoch, { kind, interrupt: { admin }, native: false });
      return;
    }
    record = { stepId: this.steps.addUserMessage(content) };
    this.noteWorkActivity();
    if (status) this.emit("message_delivered", status);
    const attempt = this.durableAttempt(meta);
    if (attempt && this.outbox && this.outbox.begin(attempt.deliveryId, this.bootId, attempt.attemptNo) === "begun") {
      this.outbox.markEnterStarted(attempt.deliveryId, this.bootId, attempt.attemptNo);
      if (endedNormally) this.outbox.complete(attempt.deliveryId, this.bootId, attempt.attemptNo, "delivered", "acp:interjected");
      else { record.durable = { deliveryId: attempt.deliveryId, attemptNo: attempt.attemptNo }; turn.pendingDurable.push(record.durable); }
    }
    if (endedNormally) { if (status) this.emit("message_confirmed", status); this.finishHumanReceipt(receipt, true); }
    else { if (status) turn.interjected.push(status); turn.pendingHuman.push(receipt); }
    this.log.info({ name: this.name }, "acp: the message was added to the running turn (the CLI's own interjection)");
  }

  /** The verdicts of the durable deliveries and human receipts added to turn `t` (`interjectInto` held them back): its end says whether they were read. */
  private settleInterjected(t: NonNullable<AcpRunner["turn"]>, outcome: "delivered" | "uncertain"): void {
    for (const d of t.pendingDurable.splice(0)) this.outbox?.complete(d.deliveryId, this.bootId, d.attemptNo, outcome, outcome === "delivered" ? "acp:interjected" : "acp:interjected-turn-not-finished");
    for (const h of t.pendingHuman.splice(0)) this.finishHumanReceipt(h, outcome === "delivered");
  }

  private admit(content: string, meta: Record<string, string>, deliveryEpoch: number, o: { raw?: boolean; kind?: InboundItem["kind"]; interrupt?: { admin: boolean }; native?: boolean; resent?: boolean }): void {
    const raw = o.raw === true, kind = o.kind ?? (o.interrupt ? "steer" : "fleet_inbound");
    if (deliveryEpoch !== this.deliveryEpoch) {
      this.log.info({ name: this.name }, "acp: pending delivery dropped by cancel");
      this.deferDurable(meta, "delivery epoch changed before queue admission");
      this.noteCancelledHuman(meta);
      this.finishHumanReceipt({ content, meta, kind }, false);
      return;
    }
    if (!this.started && !this.adapter.health().process) { this.failHuman({ content, meta, kind }, "the instance is not started"); return; }
    if (meta.chat_id) this.noteWorkActivity();
    const plan = o.interrupt && !raw ? this.interruptPlan(meta, o.interrupt.admin, o.native !== false) : "idle";
    if (plan === "add") { void this.interjectInto(this.turn!, content, meta, deliveryEpoch, o.interrupt!.admin, kind); return; }
    if (plan === "held" || plan === "held_unverified") {
      const status = statusOf(meta);
      if (status) this.emit("message_steered", { ...status, steer: plan });
      this.log.info({ name: this.name, reason: plan === "held" ? "someone else's turn" : "unverified CLI release" }, "acp: an interruption could not interject; it waits in the queue");
    }
    const interrupts = plan === "interrupt" ? { by: meta.from_instance ? `another agent (${meta.from_display || meta.from_instance})` : "the user" } : undefined;
    const item: InboundItem = { content, meta, epoch: deliveryEpoch, kind, turnId: `${this.bootId.slice(0, 8)}-${++this.turnSeq}`, ...(raw ? { raw: true } : {}), ...(interrupts ? { interrupts } : {}), ...(o.resent ? { resent: true as const } : {}) };
    this.queued++;
    if (interrupts) {
      { const status = statusOf(meta); if (status) this.emit("message_steered", { ...status, steer: "interrupted" }); }
      // In front of everything waiting, but behind an interruption that is already waiting (they keep their own order).
      const first = this.inbox.findIndex(i => !i.interrupts);
      this.inbox.splice(first < 0 ? this.inbox.length : first, 0, item);
      const turn = this.turn;
      if (turn && !turn.cancelled) {
        turn.cancelled = true;
        // Only a cancel that reaches a running prompt counts: before the prompt has left it is held and sent right after (`cancelPending`), never dropped.
        if (this.adapter.busy) this.cancelTurn(turn); else turn.cancelPending = true;
      } else if (!turn && this.startingItem) this.startInterrupted = true;
    } else {
      // One turn at a time, in the order the messages came in: a message for a busy agent waits for the running turn to end, and says so.
      if (this.queued > 1) { const status = statusOf(meta); if (status) this.emit("message_queued", status); }
      this.inbox.push(item);
    }
    this.pump();
  }

  /**
   * Cancel the running turn for an interruption, and keep asking every 2 s (up to 8 times) until it has ended: a CLI that has not yet registered the prompt
   * ignores a cancel that comes too early (measured: agy, after resuming a session with `session/load`, gated by `cancelAfterLoad`).
   * Repeating a cancel is harmless whatever the release does; the timer stops with the turn.
   */
  private cancelTurn(t: NonNullable<AcpRunner["turn"]>): void {
    void this.adapter.cancel();
    if (this.adapter.gate("cancelAfterLoad") === "absent") return;
    let tries = 0;
    const timer = setInterval(() => {
      if (this.turn !== t || t.ended !== null || this.stopping) { clearInterval(timer); return; }
      if (++tries > 8) {
        clearInterval(timer);
        this.log.warn({ name: this.name, turn: t.item.turnId, interruptedBy: this.inbox.find(i => i.interrupts)?.interrupts?.by ?? null, waitingInterruptions: this.inbox.filter(i => i.interrupts).length },
          "acp: the CLI did not stop the interrupted turn after 8 cancels (16 s); giving up asking. The turn runs to its end, and the interrupting message waits for it");
        return;
      }
      void this.adapter.cancel();
    }, this.opts.cancelRetryEveryMs ?? 2000);
    timer.unref?.();
  }

  /** The messages waiting, in the order they will run (a test seam, and what a diagnosis would ask). */
  inboxOrder(): string[] { return this.inbox.map(i => i.content); }

  /** Runs the waiting messages one after another (one turn at a time, in the inbox's order). */
  private pump(): void {
    if (this.pumping) return;
    this.pumping = true;
    this.chain = (async () => {
      try {
        while (this.inbox.length) {
          const item = this.inbox.shift()!;
          this.startingItem = item;
          try { await this.runItem(item); }
          catch (err) { this.log.error({ error: (err as Error).message }, "acp: a delivery failed"); this.failHuman(item, "the delivery failed"); }
          finally { this.queued--; this.startingItem = null; this.startInterrupted = false; }
        }
      } finally { this.pumping = false; }
    })();
  }

  /** S-1599: what this start owes the agent, because its earlier conversation did not come along (cli-switch-handover.ts). */
  private switchHandover: { readonly text: string; accept(): void; lapse?(): void; launched?(resumed: boolean): void } | null = null;
  private handoverRefusals = 0;
  setSwitchHandover(handover: { readonly text: string; accept(): void; lapse?(): void; launched?(resumed: boolean): void }): void { this.switchHandover = handover; }
  private handoverItem(): InboundItem | null {
    this.switchHandover?.launched?.(!this.isNewSession);
    return this.switchHandover && { content: this.switchHandover.text, raw: true, kind: "fleet_inbound", handover: true, epoch: this.deliveryEpoch, turnId: `${this.bootId.slice(0, 8)}-${++this.turnSeq}`,
      meta: { from_instance: "system", source: "handover", user: "system", ts: new Date(this.now()).toISOString(), chat_id: "", thread_id: "" } };
  }

  /** `/steer` and `steer: true`: an interruption (see `interruptMessage`). */
  steerMessage(content: string, meta: Record<string, string>, deliveryEpoch = this.deliveryEpoch): void { this.interruptMessage(content, meta, deliveryEpoch); }

  private async runItem(item: InboundItem): Promise<void> {
    const { meta, content } = item;
    const status = statusOf(meta);
    // Stopping (a restart, a stop, the daemon going down): a person's message that never reached the agent is told failed (❌), never left without an end.
    if (this.stopping || this.writesFenced) { this.deferDurable(meta, "the instance is stopping"); this.failHuman(item, "the instance stopped before it was sent"); return; }
    // `/raw <text>` is "type this into the CLI as it is" (tmux only, see `onRawPaste`): not a message for an agent with no terminal.
    if (!item.raw && !meta.from_instance && content.startsWith("/raw ")) {
      this.log.warn({ name: this.name }, "acp: /raw was not sent — an ACP instance has no terminal");
      if (status && !meta.delivery_id) this.emit("message_failed", status);
      this.finishHumanReceipt(item, false);
      return;
    }
    if (item.epoch !== this.deliveryEpoch) {
      this.deferDurable(meta, "delivery epoch changed while queued");
      this.noteCancelledHuman(meta);
      this.finishHumanReceipt(item, false);
      return;
    }
    // Wake a paused instance (an agent that was stopped to pause starts again, resuming its conversation).
    if (this.isPaused) {
      try { await this.wake(); } catch (err) { this.deferDurable(meta, `target wake failed: ${(err as Error).message}`); this.failHuman(item, "the agent could not be woken"); return; }
      if (this.stopping || this.writesFenced) { this.deferDurable(meta, "the instance is stopping"); this.failHuman(item, "the instance stopped before it was sent"); return; }
      if (item.epoch !== this.deliveryEpoch) { this.deferDurable(meta, "delivery epoch changed during wake"); this.noteCancelledHuman(meta); this.finishHumanReceipt(item, false); return; }
      if (this.isPaused) { this.deferDurable(meta, "the instance is paused"); this.failHuman(item, "the agent is paused"); return; }
    }
    if (this.stopping || this.writesFenced) { this.deferDurable(meta, "the instance is stopping"); this.failHuman(item, "the instance stopped before it was sent"); return; }
    if (item.epoch !== this.deliveryEpoch) { this.deferDurable(meta, "delivery epoch changed before submission"); this.noteCancelledHuman(meta); this.finishHumanReceipt(item, false); return; }
    if (this.adapter.health().process !== "running") { this.deferDurable(meta, "the agent is not running"); this.failHuman(item, "the agent is not running"); return; }

    // A new conversation that owes the agent a handover gets it first, whichever message comes before it (a waking one too).
    const handover = item.handover ? null : this.handoverItem();
    if (handover) {
      await this.runItem(handover);
      if (this.stopping || this.writesFenced) { this.deferDurable(meta, "the instance is stopping"); this.failHuman(item, "the instance stopped before it was sent"); return; }
      if (item.epoch !== this.deliveryEpoch) { this.deferDurable(meta, "delivery epoch changed before submission"); this.noteCancelledHuman(meta); this.finishHumanReceipt(item, false); return; }
      if (this.adapter.health().process !== "running") { this.deferDurable(meta, "the agent is not running"); this.failHuman(item, "the agent is not running"); return; }
      // Refused by an agent that still runs: this message would reach it with no idea of what came before. The next one tries
      // again; refused a second time, the message goes without it, as on a terminal, rather than none ever arriving.
      if (this.switchHandover && ++this.handoverRefusals < 2) { this.deferDurable(meta, "the agent did not take the handover", 30_000); this.failHuman(item, "the agent did not take the handover"); return; }
      this.startingItem = item;
    }

    const attempt = this.durableAttempt(meta);
    if (attempt === false) { this.deferDurable(meta, "invalid durable delivery attempt metadata"); return; }
    if (attempt) {
      if (!this.outbox) { this.emit("durable_delivery_deferred", { ...attempt, targetBootId: this.bootId, reason: "outbox port unavailable before submission" }); return; }
      if (this.outbox.begin(attempt.deliveryId, this.bootId, attempt.attemptNo) !== "begun") return;
    }
    this.updateLastChat(meta.chat_id, meta.thread_id, meta.adapter_id);
    const route = { chatId: this.lastChatId, ...(this.lastThreadId ? { threadId: this.lastThreadId } : {}), ...(this.lastAdapterId ? { adapterId: this.lastAdapterId } : {}) };
    const wire = item.raw ? content : this.format(content, meta);
    const t: NonNullable<AcpRunner["turn"]> = { item, route, startedAt: this.now(), text: "", outbound: false, consumed: false, deliveryId: attempt ? attempt.deliveryId : null, attemptNo: attempt ? attempt.attemptNo : 0, cancelled: false, interjected: [], cancelPending: false, pendingDurable: [], pendingHuman: [], ended: null };
    this.turn = t;
    this.startingItem = null;
    // An interruption arrived while this message was being started (a paused agent waking): this turn is cut short as soon as its prompt has left.
    if (this.startInterrupted) { this.startInterrupted = false; t.cancelled = true; t.cancelPending = true; }
    this.recordTurn(t);
    this.noteWorkActivity();
    this.steps.beginTurn(item.turnId, content, undefined, wire);
    this.setBusy(true);
    if (meta.chat_id) this.lastActivityAt = this.now();
    if (attempt) this.outbox?.markEnterStarted(attempt.deliveryId, this.bootId, attempt.attemptNo);
    let stopReason = "error";
    try {
      const sent = this.adapter.prompt(item.interrupts ? `${interruptedNote(item.interrupts.by)}\n\n${wire}` : wire);
      if (t.cancelPending) { t.cancelPending = false; this.cancelTurn(t); }
      const result = await sent;
      stopReason = result.stopReason;
      this.proveConsumed(t, "prompt-response");
    } catch (err) {
      const message = cliText((err as Error).message, 400);
      t.ended = "error";
      this.settleInterjected(t, "uncertain");
      this.log.warn({ name: this.name, error: message }, "acp: the turn failed");
      if (!t.consumed) { this.finishDurable(t, attempt ? "uncertain" : null, `acp:${message.slice(0, 120)}`); this.finishHumanReceipt(item, false); }
      else this.steps.error(message);
      if (status && !attempt && !t.cancelled) this.emit("message_failed", status);
      for (const s of t.interjected) this.emit("message_failed", s);
      this.endTurn(t, "error");
      return;
    }
    t.ended = stopReason;
    this.settleInterjected(t, stopReason === "end_turn" && !t.cancelled ? "delivered" : "uncertain");
    this.steps.apply({ kind: "turn_end", stopReason });
    // The agent answered the prompt, so it had the message: delivered, however the turn ended — a Stop (cancel) cuts the answer short, not the
    // delivery. A message never stays "processing" (must-fix 1).
    if (status) this.emit("message_confirmed", status);
    if (stopReason !== "cancelled" && !t.cancelled) for (const s of t.interjected) this.emit("message_confirmed", s);
    else for (const s of t.interjected) this.emit("message_failed", s);
    await this.maybeProxyReply(t, stopReason);
    this.endTurn(t, stopReason);
  }

  private endTurn(t: NonNullable<AcpRunner["turn"]>, _stopReason: string): void {
    if (this.turn === t) this.turn = null;
    this.clearTurnRecord(t.item.turnId);
    // A turn that ends is activity too: a long one must not be followed by an idle pause a few seconds later (`auto_pause_after` counts from here).
    this.noteWorkActivity();
    this.setBusy(false);
    this.mcpTurnEnded();
    if (this.pauseWhenIdle && this.steps.pendingPermissions().length === 0) { this.pauseWhenIdle = false; void this.pause("auth"); }
  }

  private proveConsumed(t: NonNullable<AcpRunner["turn"]>, proof: string): void {
    if (t.consumed) return;
    t.consumed = true;
    // A message the agent took begins its conversation: a handover after it would no longer be true.
    if (this.switchHandover) { if (t.item.handover) this.switchHandover.accept(); else this.switchHandover.lapse?.(); this.switchHandover = null; }
    const status = statusOf(t.item.meta);
    if (status) this.emit("message_cli_stage", { ...status, stage: "consumed" });
    if (status) this.emit("message_delivered", status);
    this.finishDurable(t, t.deliveryId ? "delivered" : null, `acp:${proof}`);
    this.finishHumanReceipt(t.item, true);
  }

  private finishDurable(t: NonNullable<AcpRunner["turn"]>, outcome: "delivered" | "uncertain" | "failed" | null, evidence: string): void {
    if (!outcome || !t.deliveryId) return;
    const id = t.deliveryId;
    t.deliveryId = null; // one verdict per attempt
    this.outbox?.complete(id, this.bootId, t.attemptNo, outcome, evidence);
  }

  /** A turn a person started that ended without the agent using a reply tool: its text is sent as the reply. */
  private async maybeProxyReply(t: NonNullable<AcpRunner["turn"]>, stopReason: string): Promise<void> {
    if (stopReason !== "end_turn" || t.outbound || t.cancelled || !turnExpectsPersonReply(t.item.meta)) return;
    const text = t.text.trim();
    if (!text) return;
    const args: Record<string, unknown> = { text: text.slice(0, PROXY_TEXT_MAX) };
    if (t.route.chatId) { args.chat_id = t.route.chatId; if (t.route.threadId) args.thread_id = t.route.threadId; }
    const ok = await this.fleetRequest("proxyreply", { type: "fleet_outbound", tool: "reply", args, adapterId: t.route.adapterId }, "reply");
    if (!ok.ok) this.log.warn({ name: this.name, error: ok.error }, "acp: the proxy reply did not go out");
    else {
      this.log.info({ name: this.name }, "acp: the agent's text was sent as the reply (it used no reply tool)");
      this.steps.addProxyReply(String(args.text), sentMessageId(ok.result));
    }
  }

  /** The latest context reading the agent reported (tokens in use, and the window when it is known). */
  private contextReading: { used: number; size: number | null } | null = null;
  private noteUsage(e: { used?: number; size?: number }): void {
    const prev = this.contextReading;
    const used = e.used ?? prev?.used;
    if (used === undefined) return;
    this.contextReading = { used, size: e.size ?? prev?.size ?? null };
  }

  /**
   * What the dashboard's context figure and `/ctx` show for this agent (an ACP agent has no screen to read it from): tokens in use over the
   * window, as a percentage (and, for grok, as the used / total pair its screen shows). Null until the agent has reported one, and for a CLI
   * that reports none; the figure never comes from a guess.
   */
  contextReport(): { context: number; tokenRatio: TokenContextRatio | null } | null {
    const r = this.contextReading;
    if (!this.adapter.capabilities.contextUsage || !r || !r.size || r.size <= 0) return null;
    const context = clampContextPercent(r.used / r.size * 100);
    if (context === null) return null;
    return { context, tokenRatio: this.opts.backend === "grok" ? { usedLabel: tokenLabel(r.used), totalLabel: tokenLabel(r.size), percentage: context } : null };
  }

  private onAdapterEvent(e: AdapterEvent): void {
    this.lastActivityAt = this.now();
    this.cancelHangEpisode();
    const t = this.turn;
    if (t) {
      if (e.kind === "message") t.text = (t.text + e.text).slice(0, PROXY_TEXT_MAX * 2);
      if (e.kind === "user" || e.kind === "thought" || e.kind === "message" || e.kind === "tool" || e.kind === "plan") this.proveConsumed(t, e.kind === "user" ? "user-message-echo" : "first-update");
    }
    if (e.kind === "permission") { this.onPermission(e); return; }
    if (e.kind === "auth_required") { this.lastError = "auth"; this.errorCause = "error_detected"; return; }
    if (e.kind === "usage") { this.noteUsage(e); return; }
    if (e.kind === "user" || e.kind === "turn_end") return;
    this.steps.apply(e);
  }

  // ───────────────────────────────────────────────────────────────── permissions

  /**
   * The permission policy. `skipPermissions` (unset = true, as for the tmux backends): every request is answered here with the
   * CLI's one-shot "allow once" — never an "always" option (it changes state the CLI keeps), and never another option when
   * there is no "allow once": that request waits for a person. The tool call it was for is marked `auto` in the timeline; no
   * permission card appears. `skipPermissions: false`: requests wait for a person in the chat, except those for this instance's
   * own `agend` tools (found only by fields the CLI sets, `ownToolName`) other than the ones that change the fleet.
   */
  /**
   * Keep the chat's permission card in step with the requests that wait: the first one is put to the people in the chat as a card (the
   * fleet posts it, admins only; a fleet with no chat connection has nowhere to post it and the dashboard's card stands), and when it was
   * answered anywhere, cancelled, or lost with the turn its card is retired and the next waiting request, if any, is put up.
   */
  private syncPermissionCards(): void {
    const pending = this.steps.pendingPermissions();
    const live = new Set(pending.map(permissionCardIdentity));
    for (const identity of [...this.permissionCards.keys()]) {
      if (live.has(identity)) continue;
      this.permissionCards.delete(identity);
      this.emit("remote_card_gone", { name: this.name, identity });
    }
    // One card at a time (the fleet keeps one post per instance): the next waiting request is put up when the one shown is gone.
    if (this.permissionCards.size === 0 && pending[0]) this.postPermissionCard(pending[0]);
  }

  private postPermissionCard(p: PermissionStepInfo): void {
    const identity = permissionCardIdentity(p);
    const choices = new Map<number, "allow" | "deny" | "cancel">();
    const options: RemoteCardOption[] = [];
    const add = (title: string, decision: "allow" | "deny" | "cancel"): void => { choices.set(options.length + 1, decision); options.push({ n: options.length + 1, title, recommended: false, description: null }); };
    const summary = this.steps.permissionText(p.stepId);
    if (summary && !summary.clipped && p.options.some(o => o.kind === "allow_once")) add("Allow once", "allow");
    add("Deny", "deny");
    add("Cancel the turn", "cancel");
    const rejects = p.options.filter(o => o.kind === "reject_once");
    const canDeny = rejects.length === 1 && p.options.filter(o => o.id === rejects[0]!.id).length === 1;
    this.permissionCards.set(identity, { stepId: p.stepId, choices });
    this.emit("remote_card", { name: this.name, card: {
      kind: "question", identity, title: "Permission", question: permissionQuestion(summary), acpCanDeny: canDeny,
      ...(summary?.clipped ? { acpOverflow: canDeny ? "deny" as const : "review" as const } : {}), page: "options", options, freeText: false,
      cursor: null, typed: null, rowWidth: 0, noSkip: true, webOnly: true, acpPermission: true,
    } satisfies RemoteQuestionCard });
  }

  private onPermission(e: Extract<AdapterEvent, { kind: "permission" }>): void {
    // Own tools are told apart only on a release whose request shape was verified (must-fix 4); on any other they ask, as every other tool does.
    const own = this.adapter.gate("ownTool") === "verified" ? ownToolName(e.tool, this.adapter.profile) : null;
    const auto = this.config.skipPermissions !== false || (own !== null && !OWN_TOOLS_ASK.has(own));
    const allow = auto ? e.options.find(o => o.kind === "allow_once") : undefined;
    if (allow && this.adapter.answerPermission(e.requestId, { optionId: allow.id })) {
      const tool = e.tool && typeof e.tool === "object" ? e.tool as Record<string, unknown> : {};
      if (typeof tool.toolCallId === "string") this.steps.noteAuto(tool.toolCallId);
      this.emit("steps_changed");
      return;
    }
    this.steps.apply(e, this.spawnGeneration);
    // Only AgEnD's own step id and the agent process's generation: nothing the CLI wrote goes into this line.
    const waiting = this.steps.pendingPermissions().at(-1);
    if (waiting) this.log.info({ name: this.name, stepId: waiting.stepId, generation: waiting.generation }, "acp: a permission request waits for a person (skipPermissions: false)");
    this.emit("steps_changed");
  }

  /**
   * A person's answer, from the web (`POST /ui/permission`) or a chat card (`answerRemoteCard`), both admin-only. `allow` / `deny` choose
   * the one-shot options only; `cancel` cancels the turn. Returns an error text, or null when it was applied.
   *
   * The request is named by the step id AgEnD gave it, never by the agent's JSON-RPC request id: those ids restart with every agent
   * process, so a stale page or a replayed POST naming an old raw id could otherwise answer a newer request that happens to have the
   * same one. The step must still wait, belong to this instance's step store, and have been asked by the agent process running now.
   */
  answerPermissionByUser(stepId: string, decision: "allow" | "deny" | "cancel"): string | null {
    const pending = this.steps.pendingPermissions().find(p => p.stepId === stepId);
    if (!pending) return "no such permission request is waiting";
    if (pending.generation !== this.spawnGeneration || this.adapter.health().process !== "running") return "the agent process that asked has ended; the request is no longer waiting";
    // A direct dashboard POST must obey the same restriction as the card.
    if (decision === "allow" && this.steps.permissionText(stepId)?.clipped !== false) return t("card.permission_incomplete");
    const requestId = pending.requestId;
    if (decision === "cancel") {
      this.steps.cancelAllPermissions("cancelled");
      void this.adapter.cancel();
      return null;
    }
    const option = pending.options.find(o => o.kind === (decision === "allow" ? "allow_once" : "reject_once"));
    if (!option || pending.options.some(o => o !== option && o.id === option.id)) {
      if (decision === "deny") {
        // Never send an ambiguous id that could also mean approval. Cancel this request instead.
        if (this.adapter.answerPermission(requestId, { cancelled: true })) { this.steps.resolvePermission(pending.stepId, "denied"); return null; }
      }
      return `the agent offered no "${decision}" option for this request`;
    }
    if (!this.adapter.answerPermission(requestId, { optionId: option.id })) return "the request is no longer waiting";
    this.steps.resolvePermission(pending.stepId, option.name);
    return null;
  }

  // ───────────────────────────────────────────────────────────────── IPC with the fleet and the MCP server

  private async openIpc(): Promise<void> {
    if (this.ipc) return;
    const ipc = new IpcServer(join(this.opts.instanceDir, "channel.sock"), this.log);
    this.ipc = ipc;
    let listening = false;
    ipc.on("error", (err: Error) => { if (listening) { this.log.error({ err, name: this.name }, "IPC server error"); this.emit("error", err); } });
    await ipc.listen();
    listening = true;
    ipc.on("message", (msg: Msg) => this.routeFleetResponse(msg));
    ipc.on("message", (msg: Msg, socket: Socket) => this.onIpc(msg, socket));
  }

  private async closeIpc(): Promise<void> {
    const ipc = this.ipc;
    this.ipc = null;
    await (ipc as unknown as { close?: () => Promise<void> } | null)?.close?.().catch(() => undefined);
  }

  private onIpc(msg: Msg, socket: Socket): void {
    switch (msg.type) {
      case "tool_call": this.noteMcpServing(socket); this.handleToolCall(msg, socket); return;
      case "mcp_ready": {
        const sessionName = msg.sessionName as string | undefined;
        if (!sessionName || sessionName === this.name) this.noteMcpServing(socket);
        if (sessionName) { this.sessionNames.set(socket, sessionName); socket.on("close", () => { this.sessionNames.delete(socket); if (sessionName !== this.name) this.ipc?.broadcast({ type: "session_disconnected", sessionName }); }); }
        this.ipc?.broadcast({ type: "mcp_ready", sessionName });
        return;
      }
      case "pong": return;
      case "query_sessions": {
        const sessions: string[] = [];
        for (const [s, n] of this.sessionNames) if (!s.destroyed && n !== this.name) { this.ipc?.send(socket, { type: "mcp_ready", sessionName: n }); sessions.push(n); }
        this.ipc?.send(socket, { type: "query_sessions_response", sessions });
        return;
      }
      case "fleet_inbound": {
        const meta = (msg.meta ?? {}) as Record<string, string>;
        const epoch = this.captureEpoch(msg.delivery_epoch);
        this.pushChannelMessage(String(msg.content ?? ""), meta, msg.targetSession as string | undefined, epoch);
        return;
      }
      case "steer": {
        const meta = (msg.meta ?? {}) as Record<string, string>;
        this.steerMessage(String(msg.content ?? msg.text ?? ""), meta, this.captureEpoch(msg.delivery_epoch));
        return;
      }
      // A side question does not interrupt: it waits its turn like any message.
      case "btw": {
        const meta = (msg.meta ?? {}) as Record<string, string>;
        this.pushChannelMessage(String(msg.content ?? msg.text ?? ""), meta, undefined, this.captureEpoch(msg.delivery_epoch), false, "btw");
        return;
      }
      case "raw_paste": this.onRawPaste(msg); return;
      case "config_update": this.applyConfigUpdate(msg.config); return;
      case "fleet_schedule_trigger": {
        const payload = (msg.payload ?? {}) as Record<string, unknown>;
        const meta = (msg.meta ?? {}) as Record<string, string>;
        const epoch = this.captureEpoch(msg.delivery_epoch);
        void this.wake().then(() => this.pushChannelMessage(String(payload.message ?? ""), meta, undefined, epoch)).catch(() => undefined);
        return;
      }
      case "query_instance_state": {
        const at = this.now();
        this.ipc?.send(socket, {
          type: "instance_state_response", requestId: msg.requestId, instanceName: this.name,
          state: this.isPaused ? "paused" : this.stuck ? "stuck" : this.busy ? "working" : "idle",
          unchangedForMs: at - Math.max(this.lastActivityAt, this.stateChangedAt), observedAt: at, stateChangedAt: this.stateChangedAt,
          interaction: this.getInteractionSnapshot(), processStatus: this.getProcessStatus(), pausedAt: this.pausedAt,
        });
        return;
      }
      default: return;
    }
  }

  private captureEpoch(value: unknown): number {
    const epoch = typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : this.deliveryEpoch;
    if (epoch > this.deliveryEpoch) this.deliveryEpoch = epoch;
    return epoch;
  }

  private routeFleetResponse(msg: Msg): void {
    const type = msg.type as string | undefined;
    if (!type || !FLEET_RESPONSE_TYPES.has(type) || !msg.fleetRequestId) return;
    const key = String(msg.fleetRequestId);
    const handler = this.pending.get(key);
    if (!handler) return;
    this.pending.delete(key);
    handler(msg);
  }

  /** One request to the fleet over the IPC broadcast; resolves with its answer or an error (never rejects). */
  private fleetRequest(prefix: string, payload: Msg, budgetTool: string): Promise<{ ok: true; result: unknown } | { ok: false; error: string }> {
    const ipc = this.ipc;
    if (!ipc) return Promise.resolve({ ok: false, error: "no fleet connection" });
    return new Promise(resolve => {
      const id = `${prefix}_${++this.fleetSeq}`;
      const timer = setTimeout(() => { this.pending.delete(id); resolve({ ok: false, error: `${budgetTool} timed out` }); }, daemonBudgetMs(budgetTool));
      timer.unref?.();
      this.pending.set(id, resp => { clearTimeout(timer); resp.error ? resolve({ ok: false, error: String(resp.error) }) : resolve({ ok: true, result: resp.result }); });
      ipc.broadcast({ ...payload, fleetRequestId: id });
    });
  }

  private handleToolCall(msg: Msg, socket: Socket): void {
    const tool = String(msg.tool ?? "");
    const args = ((msg.args ?? {}) as Record<string, unknown>);
    const requestId = msg.requestId as number;
    const operationId = typeof msg.operationId === "string" ? msg.operationId : undefined;
    const fromOwn = (this.sessionNames.get(socket) ?? this.name) === this.name;
    const respond = (result: unknown, error?: string): void => {
      if (!error && result != null && TURN_OUTBOUND_TOOLS.has(tool) && fromOwn && this.turn) this.turn.outbound = true;
      const sent = this.ipc?.send(socket, { requestId, result, error, operationId }) ?? false;
      if (sent && operationId) this.emit("mcp_tool_response_written", { operationId, daemonBootId: this.bootId });
    };
    if (UNSUPPORTED_TOOLS.has(tool)) { respond(null, `${tool} is not available on an instance that runs over ACP`); return; }
    const typed = TYPED_TOOLS[tool];
    const via = (payload: Msg, onSent?: (result: unknown) => void): void => {
      void this.fleetRequest(typed?.prefix ?? "tool", payload, tool).then(r => {
        if (r.ok && onSent) { try { onSent(r.result); } catch { /* the timeline never fails a tool call */ } }
        r.ok ? respond(r.result) : respond(null, r.error);
      });
    };
    const route = this.activeRoute();
    if (typed) {
      const meta = tool.endsWith("schedule") || tool.includes("_schedule")
        ? { chat_id: route.chatId, thread_id: route.threadId, adapter_id: route.adapterId, instance_name: this.name }
        : { instance_name: this.name, working_directory: this.config.working_directory };
      via({ type: typed.type, payload: args, meta });
      return;
    }
    if (CROSS_INSTANCE_TOOLS.has(tool)) {
      if (!this.opts.topicMode) { respond(null, "Cross-instance messaging requires topic mode"); return; }
      via({ type: "fleet_outbound", tool, args, ...(operationId ? { operationId, sourceDaemonBootId: this.bootId } : {}), senderSessionName: this.sessionNames.get(socket) });
      return;
    }
    // reply / react / edit_message and the rest of the channel tools: routed by the fleet with the active turn's chat context.
    const routed = { ...args };
    if (["reply", "react", "edit_message"].includes(tool) && route.chatId) {
      routed.chat_id = route.chatId;
      if (route.threadId) routed.thread_id = route.threadId;
    }
    // The fleet's answer to a `reply` names the message it made: the timeline's reply step is anchored to that row exactly.
    const noteSent = tool === "reply" && fromOwn && typeof routed.text === "string"
      ? (result: unknown) => { const id = sentMessageId(result); if (id) this.steps.anchorReply(routed.text as string, id); } : undefined;
    via({ type: "fleet_outbound", tool, args: routed, ...(operationId ? { operationId, sourceDaemonBootId: this.bootId } : {}), adapterId: route.adapterId }, noteSent);
  }

  private activeRoute(): { chatId: string; threadId?: string; adapterId?: string } {
    return this.turn ? this.turn.route : { chatId: this.lastChatId, threadId: this.lastThreadId, adapterId: this.lastAdapterId };
  }

  // ───────────────────────────────────────────────────────────────── a person's message: its visible end and its receipt

  private readonly settledReceipts = new Set<string>();
  /**
   * A person's message that will not reach the agent: its bubble is marked failed (❌), and its receipt is closed `uncertain`. An agent's
   * message or a durable delivery has its own verdict (the outbox), and is not marked here.
   */
  private failHuman(item: { content: string; meta: Record<string, string>; kind: InboundItem["kind"] }, why: string): void {
    const status = statusOf(item.meta);
    if (status && !item.meta.delivery_id && !item.meta.from_instance) {
      this.log.info({ name: this.name, messageId: status.messageId, why }, "acp: a person's message was not delivered");
      this.emit("message_failed", status);
    }
    this.finishHumanReceipt(item, false);
  }

  /**
   * The verdict of a person's message's receipt, given once. Positive only with the agent's own word that it has the prompt (an update of
   * the turn, or its answer to `session/prompt`), from the same runner, agent
   * process and delivery epoch the receipt was bound to, and only for exactly the text that was bound. Anything else closes it `uncertain`.
   */
  private finishHumanReceipt(item: { content: string; meta: Record<string, string>; kind: InboundItem["kind"] }, positive: boolean): void {
    const meta = item.meta, id = meta.human_receipt_id;
    if (!id || !meta.human_owner_key || this.settledReceipts.has(id)) return;
    this.settledReceipts.add(id);
    if (this.settledReceipts.size > 2000) this.settledReceipts.delete(this.settledReceipts.values().next().value as string);
    let proof: Record<string, string> | null = null;
    if (positive && meta.human_daemon_owner && meta.human_daemon_owner === this.captureHumanReceiptOwner() && /^[a-f0-9]{64}$/.test(meta.human_wire_sha256 ?? "")
      && humanBodyHash(this.humanReceiptWire(item.content, meta, item.kind)) === meta.human_wire_sha256 && meta.verification_id === `hmsg-${id}`) {
      proof = { receipt_id: id, verification_id: meta.verification_id, wire_sha256: meta.human_wire_sha256!, owner_key: meta.human_owner_key,
        mode: item.kind === "fleet_inbound" ? "idle_submit" : "steer", tag: "acp-turn" };
    }
    try { this.emit("human_receipt_result", { receipt_id: id, owner_key: meta.human_owner_key, proof }); }
    catch (err) { this.log.error({ err }, "acp: could not publish a person's delivery evidence"); }
  }

  // ───────────────────────────────────────────────────────────────── small helpers

  private format(content: string, meta: Record<string, string>): string {
    if (!meta.from_instance) return formatHumanInboundMessage(content, meta, "mcp");
    let formatted = formatCrossInstanceInboundMessage(content, meta, "mcp");
    if (meta.reply_to_text) formatted += '\n(reply_to: "' + meta.reply_to_text + '")';
    if (meta.delivery_id) formatted = "[agend-delivery-id:" + meta.delivery_id + "]\n" + formatted;
    return formatted;
  }

  private durableAttempt(meta: Record<string, string>): { deliveryId: string; attemptNo: number } | null | false {
    if (!meta.delivery_id) return null;
    const attemptNo = Number(meta.delivery_attempt);
    return Number.isSafeInteger(attemptNo) && attemptNo >= 1 ? { deliveryId: meta.delivery_id, attemptNo } : false;
  }

  private deferDurable(meta: Record<string, string>, reason: string, delayMs = 5_000): void {
    const attempt = this.durableAttempt(meta);
    if (!attempt) return;
    if (this.outbox) this.outbox.retryBeforeBegin(attempt.deliveryId, this.bootId, attempt.attemptNo, reason, delayMs);
    else this.emit("durable_delivery_deferred", { ...attempt, targetBootId: this.bootId, reason });
  }

  private noteCancelledHuman(meta: Record<string, string>): void {
    if (meta.from_instance || meta.delivery_id || !meta.chat_id || !meta.message_id) return;
    this.cancelledHumans.push({ chatId: meta.chat_id, messageId: meta.message_id, ...(meta.thread_id ? { threadId: meta.thread_id } : {}) });
    if (this.cancelledHumansTimer) clearTimeout(this.cancelledHumansTimer);
    this.cancelledHumansTimer = setTimeout(() => {
      this.cancelledHumansTimer = null;
      const messages = this.cancelledHumans.splice(0);
      if (messages.length) this.emit("human_messages_cancelled", { messages });
    }, 500);
    this.cancelledHumansTimer.unref?.();
  }

  // ───────────────────────────────────────────────────────────────── a turn the daemon did not live to finish

  /** Keep the running turn's message in the instance directory (AgEnD's own data only), so the next start can tell its sender if it never ends. */
  private recordTurn(t: NonNullable<AcpRunner["turn"]>): void {
    const meta = t.item.meta, status = statusOf(meta);
    const person = !meta.from_instance && !meta.delivery_id && status
      ? { messageId: status.messageId, chatId: status.chatId, ...(status.threadId ? { threadId: status.threadId } : {}), ...(meta.adapter_id ? { adapterId: meta.adapter_id } : {}),
          ...(typeof meta.ts === "string" && /^[\dTZ:.+-]{10,40}$/.test(meta.ts) ? { ts: meta.ts } : {}) } : undefined;
    const instance = meta.from_instance ? { from: meta.from_instance, ...(meta.delivery_id ? { deliveryId: meta.delivery_id } : {}) } : undefined;
    if (!person && !instance) return;
    const record: TurnRecord = { v: 1, turnId: t.item.turnId, startedAt: t.startedAt, generation: this.spawnGeneration, ...(person ? { person } : {}), ...(instance ? { instance } : {}) };
    try {
      const file = join(this.opts.instanceDir, TURN_RECORD_FILE);
      writeFileSync(`${file}.tmp`, JSON.stringify(record), { mode: 0o600 });
      renameSync(`${file}.tmp`, file);
    } catch (err) { this.log.warn({ name: this.name, error: (err as Error).message }, "acp: could not record the running turn (a daemon crash could not be reported for it)"); }
  }

  /** The turn ended, whichever way (its message has its own outcome then): its record goes, but only its own. */
  private clearTurnRecord(turnId: string): void {
    if (readTurnRecord(this.opts.instanceDir)?.turnId !== turnId) return;
    try { rmSync(join(this.opts.instanceDir, TURN_RECORD_FILE), { force: true }); } catch { /* best effort */ }
  }

  /**
   * At start: a turn an earlier daemon began and never ended (it was killed, ran out of memory, the host rebooted) lost its reply. Its record is
   * removed first, so it is reported once however many times the instance starts again; then the person is told in the place the message
   * was written (`human_turn_interrupted`), or the instance that sent it gets a notice from AgEnD through the outbox (idempotent by turn).
   * The texts are AgEnD's own; nothing the CLI wrote is in the record.
   */
  private reportInterruptedTurn(): void {
    const record = readTurnRecord(this.opts.instanceDir);
    try { rmSync(join(this.opts.instanceDir, TURN_RECORD_FILE), { force: true }); } catch { /* best effort */ }
    if (!record) return;
    this.log.warn({ name: this.name, turnId: record.turnId, startedAt: record.startedAt, person: !!record.person, messageTs: record.person?.ts ?? null, instance: record.instance?.from ?? null },
      "acp: a turn an earlier daemon began never ended; telling its sender that the reply may be lost");
    if (record.person) this.emitWhenHeard("human_turn_interrupted", { ...record.person, startedAt: record.startedAt });
    if (record.instance) {
      const text = t("acp.turn_interrupted_instance", this.name, new Date(record.startedAt).toISOString());
      try { this.outbox?.admitSystemNotice(record.instance.from, `acp-turn-interrupted:${this.name}:${record.turnId}`, text); }
      catch (err) { this.log.warn({ name: this.name, error: (err as Error).message }, "acp: could not tell the sending instance its message's turn was lost"); }
    }
  }

  /**
   * The lifecycle attaches its handlers only after `start()` has returned, so an event raised during the start would reach nobody: it is sent
   * as soon as someone listens (checked every 200 ms), and after a minute regardless.
   */
  private emitWhenHeard(event: string, data: object): void {
    let tries = 0;
    const send = (): void => {
      if (this.listenerCount(event) > 0 || ++tries > 300) { this.emit(event, data); return; }
      const timer = setTimeout(send, 200); timer.unref?.();
    };
    send();
  }

  /** The agent is gone or going: a turn in flight cannot finish. */
  private async settleOnStop(_why: "stopped" | "crashed"): Promise<void> {
    const t = this.turn;
    if (!t) return;
    if (!t.consumed) this.finishDurable(t, "uncertain", `acp:${_why}-before-proof`);
    this.settleInterjected(t, "uncertain");
    this.steps.interrupt();
  }

  private setBusy(busy: boolean): void {
    if (this.busy === busy) return;
    this.busy = busy;
    if (busy) this.autoPauseRequested = false;
    if (!busy) this.stuck = false;
    this.touchState();
    if (!busy) this.wakeIdleWaiters();
  }
  private touchState(): void { this.stateChangedAt = this.now(); this.publishState(); }

  /**
   * Tell the fleet a state change when it happens, as the tmux daemon does (`instance_state` over the instance socket): the
   * dashboard's status, the idle gates and "needs you" read the fleet's cache of it, which a query alone only seeds.
   */
  private publishState(): void {
    if (!this.ipc || this.isPaused) return;
    const at = this.now();
    this.ipc.broadcast({
      type: "instance_state", name: this.name, state: this.stuck ? "stuck" : this.busy ? "working" : "idle",
      unchangedForMs: 0, observedAt: at, stateChangedAt: this.stateChangedAt, interaction: this.getInteractionSnapshot(),
    });
  }
  private wakeIdleWaiters(): void { for (const w of [...this.idleWaiters]) w(); }

  private updateLastChat(chatId: string | undefined, threadId: string | undefined, adapterId: string | undefined): void {
    if (!chatId) return;
    this.lastChatId = chatId; this.lastThreadId = threadId || undefined; this.lastAdapterId = adapterId || undefined;
    try { writeFileSync(join(this.opts.instanceDir, "last-chat.json"), JSON.stringify({ chatId, threadId: threadId ?? "", adapterId: adapterId ?? "" })); } catch { /* best effort */ }
  }
  private restoreLastChat(): void {
    try {
      const file = join(this.opts.instanceDir, "last-chat.json");
      if (!existsSync(file)) return;
      const saved = JSON.parse(readFileSync(file, "utf8"));
      if (saved.chatId) { this.lastChatId = saved.chatId; this.lastThreadId = saved.threadId || undefined; this.lastAdapterId = saved.adapterId || undefined; }
    } catch { /* corrupt: ignore */ }
  }
}


/**
 * How an interruption goes: `idle` (nothing runs: sent as any message), `add` (into the running turn, the CLI's own way), `interrupt` (the
 * running turn is cancelled and this runs next), `held` (it could not interject: the running turn is someone else's, so it waits in the
 * queue), `held_unverified` (it could not interject: this CLI release's way of interjecting is not verified, so it waits in the queue).
 */
export type InterruptPlan = "idle" | "add" | "interrupt" | "held" | "held_unverified";

/** Who sent a message, as the fleet stamped it: another instance, or a person on a platform (null when it does not say). */
export function actorKey(meta: Record<string, string>): string | null {
  if (meta.from_instance) return `instance:${meta.from_instance}`;
  return meta.user_id ? `person:${meta.source ?? ""}:${meta.user_id}` : null;
}

/** The meta a person's message was bound with: what the fleet adds after binding (its owner and the bound text's hash) is not part of it. */
function receiptWireMeta(meta: Record<string, string>): Record<string, string> {
  const { human_owner_key: _o, human_daemon_owner: _d, human_wire_sha256: _w, human_prepare_token: _p, human_wire_dialect: _x, ...bound } = meta;
  return bound;
}

function statusOf(meta: Record<string, string>): { chatId: string; messageId: string; threadId?: string } | undefined {
  const chatId = meta.chat_id, messageId = meta.message_id;
  if (!messageId || (!chatId && meta.source !== "web")) return undefined;
  if (meta.source === "agend-system") return undefined;
  if (!chatId) return { chatId: "", messageId };
  return meta.thread_id ? { chatId, messageId, threadId: meta.thread_id } : { chatId, messageId };
}
