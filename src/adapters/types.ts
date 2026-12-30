import type { EventEmitter } from "node:events";
import type { Daemon } from "../daemon.js";

/**
 * Adapter interface (#3731, phase 0).
 *
 * Two layers:
 *  - `CliAdapter` is what differs by CLI protocol, one per instance. It is the only thing `selectAdapter` chooses.
 *  - `InstanceRunner` is what the rest of the fleet calls on a running instance. For `tmux` the two layers are one
 *    object's worth of behaviour: `Daemon` already is the runner (crash/backoff, idle/busy state, hang timer, delivery,
 *    pause/wake) and also owns the pane, so `TmuxAdapter` is a thin facade over it and `Daemon` satisfies
 *    `InstanceRunner` as it is.
 */

import type { CliAdapterId } from "./config.js";
export type { CliAdapterId };

/** What an adapter can do. Read by the validator, the web API and the UI instead of testing an adapter's name. */
export interface AdapterCapabilities {
  /** A message sent while a turn runs is taken into that turn. tmux: per backend (src/steer-capability.ts). */
  readonly steer: boolean;
  /** Permission requests arrive as structured requests that can be answered by id. tmux: false (dialogs are scraped). */
  readonly livePermissions: boolean;
  /** Thinking text is available while the turn runs. tmux: false (it is read from the transcript afterwards). */
  readonly liveThought: boolean;
  /** A structured source for context usage exists. */
  readonly contextUsage: boolean;
  /** A structured source for quota / rate-limit windows exists. */
  readonly quota: boolean;
  /** There is a terminal pane: attach, pane capture, raw keys and the web terminal make sense. True only for tmux. */
  readonly paneView: boolean;
}

export type PermissionDecision = { readonly optionId: string } | { readonly cancelled: true };

export interface PromptRequest {
  readonly content: string;
  readonly meta: Record<string, string>;
  /** Delivery epoch captured when the message was admitted; a stale epoch means the user cancelled it. */
  readonly deliveryEpoch?: number;
  readonly targetSession?: string;
}

export interface PromptAck {
  /** The runner took the message. Whether and when the CLI consumed it is reported by the delivery path, not here. */
  readonly accepted: true;
}

export interface AdapterStartContext {
  /** Throws when the start has been superseded; called before and after the spawn. */
  readonly admission?: () => void;
}

export interface AdapterHealth {
  readonly process: "running" | "crashed" | "stopped";
  /** Time of the last event the adapter emitted; null when it has no event stream (tmux). */
  readonly lastEventAt: number | null;
}

/** What every structured adapter translates its wire format into. `tmux` emits none (see `TmuxAdapter.events`). */
export type AdapterEvent =
  | { kind: "thought"; text: string }
  | { kind: "message"; text: string }
  /**
   * The CLI's own notice, sent as message text but not something the agent said: `malformed_call` — agy's "Your previous response
   * contained an improperly formatted function call … Retries remaining: N", which agy itself retries. `more`: the rest of a notice a
   * chunk before began.
   */
  | { kind: "notice"; code: "malformed_call"; text: string; more?: boolean }
  /** The user's own message echoed back by the CLI (also how a resumed session replays history). */
  | { kind: "user"; text: string }
  /** `title` is the CLI's display text (a shell tool's is its command line); `name` is the tool's own name, when the CLI gives one. */
  | { kind: "tool"; id: string; title: string; toolKind: string; status: "pending" | "in_progress" | "completed" | "failed"; name?: string; rawInput?: unknown; rawOutput?: unknown }
  | { kind: "plan"; entries: unknown[] }
  | { kind: "permission"; requestId: string; tool: unknown; options: { id: string; name: string; kind: string }[] }
  | { kind: "usage"; used?: number; size?: number }
  | { kind: "quota"; window?: string; resetsAt?: number }
  | { kind: "turn_end"; stopReason: string }
  | { kind: "auth_required" };

/**
 * Exactly the members other modules call on a running instance's runner (found by changing `lifecycle.daemons` to this
 * type and letting the compiler list what was missing). Signatures are taken from `Daemon`, so the two cannot drift;
 * a new caller that needs another member adds its name here.
 */
type RunnerMembers = Pick<Daemon,
  | "bootId" | "isPaused" | "lastPausedAt" | "usageHold" | "notAcceptingReason"
  | "isErrorState" | "isCrashLoop" | "errorStateCause" | "lastErrorType"
  | "getConfigSnapshot" | "applyConfigUpdate" | "getInstanceState" | "getInteractionSnapshot"
  | "getProcessStatus" | "getWorkingStateObservation" | "getWorkingRecoveryState" | "deliverWorkingRecovery" | "recoveryWorkedAndIdle"
  | "getModelOverride" | "setModelOverride" | "launchSupportsSteer" | "isNewSession" | "logLaunch" | "logTranscriptPath"
  | "stop" | "waitForIdle" | "requestPauseWhenIdle" | "pause" | "wake" | "waitForPauseWakeTransition" | "hasPendingPauseWake"
  | "fenceDeliveryWritesForStop" | "waitForDeliveryWritesToDrain" | "clearPendingDeliveries"
  | "isSessionOomStopped" | "isUnclearOomStopped" | "collectHandoverContext"
  | "captureHumanReceiptOwner" | "humanReceiptWire" | "answerRemoteCard" | "repostRemoteCard"
  | "subagentSource" | "sendEscape" | "seedErrorPatternOccurrenceCount" | "noteLegacyRestartReminder"
  | "codexSwitchRestartIdle" | "kiroMigrationIdle" | "kiroMigrationObservation" | "getPaneContextSource" | "compactPaneUi"
  | "confirmAuthFailure" | "clearSuspectedAuthFailure"
  // Windows Runtime (native pane) and later callers: a native pane is a tmux-adapter feature, so these are all `tmux`.
  | "usesNativePane" | "nativePaneCurrent" | "nativePaneHasExited" | "nativePauseReady" | "nativePauseStillReady"
  | "nativePaneCliVersion" | "nativeDeliveryHold" | "reconcileNativeDeliveries"
  | "getInstanceStateSnapshot" | "generalHostOwner" | "quotaPaused" | "modelObservation"
  | "noteHumanReceiptSettlement"
  // Request context (upstream, after 3bd802fd8). An ACP runner answers each of these the fail-closed way (acp-runner.ts): it is never an
  // owned request-context launch, so the first activation refuses while one runs, and a start with request context installed is refused.
  | "captureRequestContextIdle" | "captureRequestContextRetirement" | "getRequestContextLaunchSpec" | "setRequestContextAdmission"
  | "requestContextCall" | "requestContextLaunchObservation" | "requestContextTurnSnapshot" | "requestContextTurnCurrent"
  | "requestContextHelperReadiness" | "captureRequestContextOwner"
  // Hub rooms and questions: an ACP runner takes no Hub question (the fleet refuses it first; `registerHubContactAdmission` throws as the backstop).
  | "roomConversationGeneration" | "registerHubContactAdmission"
  // A Claude credential retirement (claude-code only): an ACP runner has none to quiesce.
  | "quiesceClaudeCredential" | "claudeCredentialRetired"
>;

/**
 * Members only the tmux runner has; every caller reaches them with `?.` (or checks first). An ACP runner implements the ones whose
 * answer matters for it (`requestContextCallsRequired`, `adoptFleetDeliveryEpoch`, `launchedModel`, `currentRemoteCardIdentity`).
 */
type OptionalRunnerMembers = Partial<Pick<Daemon,
  | "stopWithdrawnHubTurn" | "hasQueuedPaste" | "seedActivityNow"
  | "registerHumanReceiptPreparation" | "hostFootprintRoot" | "setHostFootprintEnabled" | "requestContextCallsRequired"
  | "registerHubReplyInput" | "captureHubReplyCompletion" | "adoptFleetDeliveryEpoch" | "launchedModel" | "dismissMcpMissing"
  | "connectorSignin" | "claudeSafeguardIssue" | "finishSafeguardRecovery" | "safeguardTrimIdle" | "safeguardTrimStillIdle" | "deliverSafeguardTrimNote" | "claudeSessionIssue" | "currentRemoteCardIdentity" | "staleAuthIssue" | "codexModelIssue" | "mcpMissing"
  | "usagePauseInfo" | "heldDeliveries"
  | "claudeSignInLostIssue" | "signInNeeded" | "holdForEndedSignIn" | "claudeCredentialReady" | "holdPausedClaudeCredential"
  // M-4350: the agent's own process group, ended before its worktree is removed (none: nothing to wait for).
  | "processGroup"
  // M-5324: a settled pause. Without it an idle check reads the runner's process status alone.
  | "isAsleep"
>>;

/** What the fleet holds per running instance. Events are the existing daemon events (`on`/`once`/`off`). */
export interface InstanceRunner extends RunnerMembers, OptionalRunnerMembers, EventEmitter {}

/**
 * What `InstanceLifecycle.start` calls on a runner between building it and publishing it. The tmux `Daemon` has all of
 * these; so does `AcpRunner` (most of them do nothing there). The lifecycle holds the runner as a `Daemon` for this
 * part of its start-up; the check below is what makes that safe for the second adapter.
 */
export type LaunchSurface = Pick<Daemon,
  | "start" | "abortStartup" | "setAgentCredentialIssuer" | "setDeliveryOutboxPort" | "setWorkLeaseCheck" | "seedActivityNow"
  | "setDecisionTeams" | "setDecisionSource" | "setPeerWorkingDirectories" | "setStatusEmojiAvoidList" | "getHangDetector"
>;

/** The `tmux` runner is the daemon itself, with everything it has (the lifecycle still wires its tmux-specific hooks). */
export type TmuxRunner = Daemon;

export interface CliAdapter {
  readonly id: CliAdapterId;
  readonly capabilities: AdapterCapabilities;
  /** The runner the fleet holds for this instance (`lifecycle.daemons`). */
  readonly runner: InstanceRunner;

  // lifecycle
  start(ctx: AdapterStartContext): Promise<void>;
  stop(): Promise<void>;
  health(): AdapterHealth;

  // turn control
  sendPrompt(request: PromptRequest): PromptAck;
  /** Present only when `capabilities.steer` can be true for this adapter. */
  steer?(content: string, meta: Record<string, string>, deliveryEpoch?: number): void;
  cancel(): Promise<void>;
  /** Answers a structured permission request. Returns false when this adapter has no such request to answer. */
  answerPermission(requestId: string, decision: PermissionDecision): boolean;

  // observation
  events(): AsyncIterable<AdapterEvent>;
  sessionId(): string | null;
}

/** Compile-time: the ACP runner satisfies the fleet's runner surface and the lifecycle's launch surface. */
export type AcpRunnerIsARunner = import("./acp/acp-runner.js").AcpRunner extends InstanceRunner & LaunchSurface ? true : never;
export const acpRunnerIsARunner: AcpRunnerIsARunner = true;
