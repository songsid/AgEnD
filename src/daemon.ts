import { HubReplyInputs, hubReplyRecoveryPrompt, type HubReplyRoute } from "./hub-reply-route.js";
import { SceneTurnTracker, type ScenePersonTurn } from "./scene-turns.js";
import {RequestContextPendingReplies, type PendingReplyDelivery} from "./request-context-reply-pending.js";
import {expandCompositeCall as expandReplyWaitCall} from "./channel/mcp-tools.js";
import { RequestContextHelperAdmission } from "./request-context-helper.js";
import {requestContextDigest} from "./request-context-store.js";
import type { RequestContextAdmissionPort,RequestContextContinuation } from "./request-context-admission.js";
import { RequestContextPendingWork } from "./request-context-pending-work.js";
import { requestContextProcessGroupGone, type RequestContextLaunchRetirement, type RequestContextLaunchIdle } from "./request-context-retirement.js";
import { ReplyDraft } from "./reply-draft.js";
import {assertSharingPolicyAnswer,requireRequestContextPolicy,requestContextInstructionMode,type RequestContextPolicyPort} from "./request-context-policy.js";
import { RequestContextReferenceMap } from "./request-context-fence.js";
import type { ClaudeRequestObservation } from "./claude-request-observation.js";
import { managedClaudeBinding } from "./claude-credential-launch.js";
import { HUB_REPORT_TARGET } from "./hub-report-target.js";
import { atomicWriteFileSync } from "./atomic-write.js";
import { RoomConversationGeneration, roomContextInputMarker } from "./hub-room-conversation.js";
import { checkpointGrokDelivery, type GrokDeliveryProof } from "./grok-delivery-proof.js";
import { nativePaneToolRefusal } from "./native-pane-tools.js";
import { classicGuardInventory, classicPlanDigest, invalidateClassicGuard, type ClassicRestrictedPlan, type ClassicRestrictionInput } from "./classic-cli-guard.js";
import { CLASSIC_RESTRICTED_TOOLS, type ContactGuardStatus } from "./contact-auth-types.js";
import { generalByName } from "./general-instance.js";
import { ClaudeModelObserver, normalizeClaudeModel, type ModelObservation } from "./claude-model-observation.js";
import type { SubagentSource } from "./subagent-service.js";
import { codexMetadataHomes } from "./backend/codex-metadata.js";
import { claudeMinimumError, cliVersionBelow } from "./claude-model-minimum.js";
import { quotaNoticeProblem } from "./quota-notice-config.js";
import { quotaHistoryCount, quotaAfterInput } from "./pane-quota-history.js";
import { dialogScreenText } from "./dialog-screen-text.js";
import { readActiveKiroModel } from "./backend/kiro.js";
import { dashboardAccessOf } from "./dashboard-permissions.js";
import { sendPackSources } from "./web-office-pack-read.js";
import type { RecoveryLive } from "./working-recovery.js";
import type { PaneContextSource } from "./pane-context-cache.js";
import type { WorkingStateObservation, WorkingStateReason } from "./working-state-journal.js";
import { agendVersion, planWhatsNew, readWhatsNewRecord, recordWhatsNew, type WhatsNewAudience, withWhatsNew } from "./agent-whats-new.js";
import { join, dirname, basename, resolve } from "node:path";
import { checkoutTarget, readCheckouts, releaseCandidate, reposRoot, verifyWorktree, writeCheckouts } from "./repo-worktree-guard.js";
import { mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, unlinkSync, rmSync, appendFileSync, statSync, chmodSync, renameSync } from "node:fs";
import { COMPACT_WATCH_TIMEOUT_MS, launchIdentity } from "./compact-watch.js";
import { TurnWatch } from "./dispatcher-liveness.js";
import { KIRO_COMPACT_PANE_LINES, KiroCompactPaneFollower } from "./kiro-compact-pane.js";
import { proveKiroSessionId } from "./kiro-session-proof.js";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { ensureInstanceDir } from "./private-dir.js";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { HumanReminderState, humanReceiptMarker, escapeInboundField, type HumanPresentation, type HumanReminderStamp } from "./inbound-presentation.js";
import { EventEmitter } from "node:events";
import type { InstanceConfig, RotationSnapshot, RotationSnapshotEvent } from "./types.js";
import { rotateLogIfNeededAsync, type Logger } from "./logger.js";
import { coredumpFilterLaunchPrefix } from "./coredump-filter.js";
import { observeCliOomIdentity, confirmedCliOom, consecutiveSessionOoms, describeSelfOom, type SelfOomEvidence, type CliOomIdentity, type SessionOomCount } from "./session-oom.js";
import { assertNoSessionOomStop, readSessionOomStop, writeSessionOomStop, SessionOomStoppedError, sessionOomStopHint } from "./session-oom-stop.js";
import { mcpServerState } from "./mcp-liveness.js";
import { clearPausedMarker, writePausedMarker, type PauseReason, type WakeReason } from "./pause-marker.js";
import { writeBackgroundWorkEndedMarker } from "./background-work-ended.js";
import { resolveTmuxLogicalSize, TmuxManager } from "./tmux-manager.js";
import type { ClaudePromptObservation } from "./transcript-records.js";
import { TranscriptMonitor } from "./transcript-monitor.js";
import { FollowLog } from "./workspace-follow.js";
import { createTranscriptSource, type TranscriptSource } from "./transcript-sources.js";
import { TranscriptTurnLedger, type TranscriptTurnEvent } from "./transcript-turns.js";
import { credentialProfileStoreHome, resolveCredentialProfile } from "./backend/credential-profile.js";
import { resolveToolSet, toolsFor } from "./tool-permissions.js";
import { TOOLS } from "./channel/mcp-tools.js";
import { dashboardAccessProblem, dashboardFeaturesOff, withoutFeatures } from "./dashboard-permissions.js";
import { getAgendHome } from "./paths.js";
import { legacyTmuxSocket, tmuxSocket } from "./tmux-binary.js";
import { migrateLegacyWindow, tagWindowId } from "./tmux-legacy.js";
import { scopedFleetConfigEnvironment } from "./web-experimental.js";
import { readAgentFile } from "./agent-file-read.js";
import { sendTaskWrite } from "./task-attach-client.js";
import { ASSET_UPLOAD_MAX_BYTES, receivePreview, sendAssetInParts, writePreview } from "./web-asset-parts.js";
import { LOGIN_FLOWS } from "./login-flows.js";
import { ProgressAccumulator, isSearchProgram, summarizeProgress } from "./tool-progress.js";
import { assembleSystemPrompt, resolveWorkflowText, type PromptFileContext } from "./prompt-file-ref.js";
import { isCrossInstanceVisibility } from "./cross-instance-notice.js";
import { ContextGuardian } from "./context-guardian.js";
import { IpcServer } from "./channel/ipc-bridge.js";
import { daemonBudgetMs } from "./channel/ipc-timeouts.js";
import { connectorsOnlyStatus, writeConnectorsOnlyStatus, type ConnectorsOnlyStatus } from "./agend-connectors-only.js";
import { CONNECTOR_CALL_TOOL, CONNECTOR_HUB_REFUSAL } from "./connector-tools.js";
import { MessageBus } from "./channel/message-bus.js";
import type { RequestContextLocalTurns, RequestContextRuntimeOwner, RequestContextTurnSnapshot } from "./request-context-turns.js";
import { captureRequestContextCall, type RequestContextLocalCall } from "./request-context-call.js";
import type { CliBackend, CliBackendConfig, ErrorPattern, InputBox, InputDraft, InputUnavailableTransient, InstanceState, InstanceStateSnapshot, RuntimeDialog, StartupDialog, SteerComposerMode } from "./backend/types.js";
import { shellQuote, KiroCompatibilityError, UnsupportedCliError, ResumeBlockedError } from "./backend/types.js";
import type { ChannelAdapter, InboundMessage } from "./channel/types.js";
import { getTmuxSession } from "./config.js";
import { routeToolCall } from "./channel/tool-router.js";
import { parseReplyButtons, replyButtonsFallbackText } from "./reply-buttons.js";
import { HangDetector } from "./hang-detector.js";
import { writeSecretFile } from "./secret-file.js";
import { PaneWriteLock } from "./pane-write-lock.js";
import { answerRemoteCard, type RemoteCardAction, type RemoteCardOutcome } from "./remote-card-answer.js";
import type { Pane, PaneHost, PaneObservation, PaneOutputEvent, PaneOutputEventName } from "./pane-port.js";
import { tmuxPaneHost } from "./tmux-pane-host.js";
import { buildFleetInstructions, INBOUND_HEADER_RULE } from "./instructions.js";
import { formatHumanInboundMessage, prepareDeliveryWire, steerInboundEnvelope, btwInboundEnvelope, signInRedeliveryEnvelope,
  humanBodyHash, humanOwnerObjectId, type HumanReceiptAttempt, type HumanWriteMode, type HumanPositiveTag } from "./human-delivery-receipts.js";
import type { FleetInstructionsParams } from "./instructions.js";
import {
  formatCrossInstanceInboundMessage,
  renderCrossInstanceHandoffMetadata,
  type AgentMode,
} from "./cross-instance-envelope.js";
import type { SpawnGate } from "./spawn-gate.js";
import { agendMessageInInput, bottomRowIsReady, inputAreaText, inputShowsPastedText, lastNonBlankRow, pastedTextSignature, pasteLeftInInput, strandedAgendMessageInInput } from "./pane-input-residue.js";
import type { StormWindow } from "./storm-window.js";
import type { BackendOutageView } from "./backend-outage.js";
import { TurnReplyGuard, formatReplyDropDetection, turnExpectsPersonReply, type TurnReplySnapshot, type TurnReplyTarget } from "./turn-reply-guard.js";
import { CLAUDE_CREDIT_BALANCE_LOW, CLAUDE_MODEL_USAGE_LIMIT, CLAUDE_USAGE_LIMIT_PAUSE } from "./backend/claude-transcript-errors.js";
import { t } from "./locale.js";
import { claudeResetInstant, claudeResetTime, quotaPausedLine } from "./quota-notice.js";
import { MuseUsageRelay, clearMuseUsageSnapshot } from "./muse-usage-relay.js";
import { reconcileNativePaneTarget } from "./native-pane-reconciliation.js";
import { deliveryContentDigest, type DaemonDeliveryPort, type DeliveryAttemptEvidence, type DurableSubmissionMode } from "./delivery-outbox.js";
import { consumedWatches } from "./delivery-consumed-watch.js";
import { queueResumePolicyForAttempt } from "./delivery-queue-evidence.js";
import { markerConsumed, scanTranscriptForDeliveryMarker, type TranscriptMarkerKind, type TranscriptNeedle } from "./delivery-reconciliation.js";
import { QUEUED_HANDOFF_MAX_REDELIVERIES, QueuedHandoffStore, type QueuedHandoff, type RuntimeQueuedHandoff } from "./queued-handoffs.js";
import { measureSyncWork, noteSyncWork } from "./sync-work-attribution.js";
import { TranscriptDeltaReader, type TranscriptLook } from "./transcript-delta-reader.js";
import type { NativePaneLifecycle } from "./native-pane-lifecycle.js";
import type { RuntimeTranscriptReference } from "./runtime-pane-transcript-protocol.js";
import { checkpointCodexPane } from "./codex-pane-ownership.js";
import { codexAppliedFromRollout, codexRunningVersion, codexSupportsInlineModel, codexSwitchAnswerCount, codexSwitchFromPane, readFrom } from "./backend/codex-model-switch.js";
import { CLI_RUNTIME_SWITCH, cliRunningVersion, cliSwitchAllowed, type CliSwitchBefore, type CliSwitchWant } from "./backend/cli-runtime-switch.js";
import {
  buildResumeContinuation,
  clearInFlightTurnMarker,
  consumeInFlightTurnMarker,
  decideTurnResume,
  normalizeResumeBackend,
  readResumeFingerprint,
  RESUME_BLOCKING_DELIVERY_STATES,
  writeInFlightTurnMarker,
  type InFlightTurnMarker,
  type ResumeBackend,
  type ResumeRoots,
} from "./turn-resume.js";
import type { TurnFingerprint } from "./backend/session-signals.js";
import { codexLiveRowMatches } from "./backend/codex.js";
import { codexPackageProblemMessage } from "./backend/codex-package.js";
import { claudeConfigDirFor, claudeJsonPath, claudeProfileConfigDir, claudeProjectKey, claudeSwitchDialog, claudeSwitchTargetMatches } from "./backend/claude-code.js";
import { checkClaudeMcpAtLaunch, dismissClaudeMcpMissing, type McpMissing } from "./backend/claude-mcp-carry.js";
import { MuseBackend } from "./backend/muse.js";
import { BACKEND_LABELS, InteractionObservation, INTERACTION_CONFIRM_MS, sameInteractionOwner, type InteractionEvidence } from "./interaction-observation.js";
import { unrecognisedPromptShape, type PromptShape } from "./unrecognised-prompt.js";
import { selectionCard } from "./selection-card.js";
import type { InteractionOwner, InteractionSnapshot } from "./backend/types.js";
import type { KiroLogLaunch } from "./kiro-log-gate.js";


const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Tool routing sets — module-level to avoid re-creation on every handleToolCall
/** #1629: the caller's own web theme tools, each its own typed IPC message (one tool per type, for the permission check). */
const WEB_THEME_IPC: Readonly<Record<string, string>> = Object.freeze({
  get_web_theme: "fleet_get_web_theme", set_web_theme: "fleet_set_web_theme",
  set_web_theme_asset: "fleet_set_web_theme_asset", reset_web_theme: "fleet_reset_web_theme",
  // r4 §1: how it appears — read-only; a preview's files are written here, on the agent's side.
  get_web_appearance: "fleet_get_web_appearance", preview_web_appearance: "fleet_preview_web_appearance",
  // r4-4: its own declarative widgets.
  set_web_widget: "fleet_set_web_widget", remove_web_widget: "fleet_remove_web_widget",
  // #2117: its own declarative ambient.
  set_web_ambient: "fleet_set_web_ambient", clear_web_ambient: "fleet_clear_web_ambient",
  // #2578: its own character in the Office view — the args as they are (the fleet checks them).
  office_view: "fleet_office_view", office_set: "fleet_office_set",
  // #4657: the person's own Test Room scene — the args as they are (the fleet checks them and the turn's lease).
  scene_actions: "fleet_scene_actions", scene_act: "fleet_scene_act",
  // #2692: the skin packs — check and upload read the pack here (web-office-pack-read.ts) and send its bytes in parts.
  office_pack_check: "fleet_office_pack_check", office_pack_upload: "fleet_office_pack_upload",
  office_pack_delete: "fleet_office_pack_delete", office_pack_restore: "fleet_office_pack_restore",
  office_pack_list: "fleet_office_pack_list", office_set_style: "fleet_office_set_style",
});
/** The largest picture any slot may take (a card slot's ceiling; the fleet checks the limit in force): read no more. */
const WEB_THEME_ASSET_MAX_BYTES = ASSET_UPLOAD_MAX_BYTES;
const CROSS_INSTANCE_TOOLS = new Set(["hub_policy", "hub_offer_policy", "hub_set_intro", "hub_room_status", "hub_room_list", "hub_room_post", "hub_room_history", "hub_room_members", "hub_people_search", "send_to_instance", "broadcast", "list_instances", "start_instance", "restart_instance", "create_instance", "delete_instance", "replace_instance", "request_information", "delegate_task", "report_result", "delivery_status", "describe_instance", CONNECTOR_CALL_TOOL]);
const SCHEDULE_TOOLS = new Set(["create_schedule", "list_schedules", "update_schedule", "delete_schedule"]);
const DECISION_TOOLS = new Set(["post_decision", "list_decisions", "update_decision"]);
const TASK_TOOL = "task";
// Tools whose success proves the agent performed an outbound action this turn.
// While any of these succeeded, a dead-MCP proxy reply would duplicate output.
const TURN_OUTBOUND_TOOLS = new Set([
  "reply", "react", "edit_message", "send_to_instance", "report_result",
  "request_information", "delegate_task", "broadcast",
]);
// These actions reach the human-facing channel and satisfy reply-completion:
// a deliberate reaction or edit is a valid response even without new text.
const TURN_COMPLETION_TOOLS = new Set(["reply", "react", "edit_message"]);
/**
 * #1241: how long an idle edge must persist — with no reply and no further
 * observed work — before the reply guard declares the turn a miss. A claude
 * turn can repaint idle mid-turn (long thinking, subagent delegation) while
 * the first reply is still minutes out; recovering on the first edge injects
 * a prompt the agent later answers twice. A genuine miss stays idle, so the
 * backstop is delayed by at most this window, never disabled.
 */
const REPLY_GUARD_IDLE_CONFIRM_MS = 60_000;
/**
 * #1510: how long an idle pane may be held because the transcript still shows the turn running. A turn whose end is
 * never written (the CLI killed, the rollout replaced) would otherwise be re-checked for ever; past this it stands
 * down like a turn the transcript cannot place — never a recovery.
 */
const TRANSCRIPT_RUNNING_HOLD_MAX_MS = 30 * 60_000;
/**
 * #1641: an open turn in the CLI's transcript holds the instance busy (no paste, whatever the pane shows) only while the
 * transcript is still moving: a turn whose end was missed must not pin the instance busy forever. A live turn writes
 * often; a long silent tool run shows its own busy row on the pane.
 */
export const TRANSCRIPT_OPEN_TURN_QUIET_MS = 15 * 60_000;
const REPLY_RECOVERY_PROMPT = "[system:reply-required] Your last answer to the user hasn't reached them yet. Send it once now with the reply tool: what you did, the result, and the next step (the work itself is done; keep it as it is). If the message only needed an acknowledgement, an emoji react is enough; if you already replied, carry on. Answer this only through the react or reply tool.";

/** The outbox evidence for a delivery the CLI's transcript shows taken (#758; #1201 absorbed; #1647 a raw paste's text). */
function transcriptMarkerEvidence(kind: TranscriptMarkerKind, rawPaste = false): string {
  if (rawPaste) return "transcript-turn-user-entry-raw-paste-text";
  return kind === "user" ? "transcript-marker" : kind === "absorbed" ? "transcript-marker-absorbed" : "transcript-marker-queued";
}

export const DEFAULT_STUCK_TIMEOUT_MS = 10 * 60_000;
export const DEFAULT_STATE_IDLE_DEBOUNCE_MS = 2_000;
export const DEFAULT_STATE_SAFETY_SWEEP_MS = 60_000;
/** Coalesce one cosmetic-redraw burst before comparing the visible pane. */
export const PERIODIC_REDRAW_PROBE_MS = 25;
/** M-3239: a turn's progress reaches the fleet at most this often while it runs. */
const TURN_ACTIVITY_REPORT_MS = 30_000;
/** M-3239: after the idle edge, the transcript's last lines (the final answer) are read within this. */
const TURN_END_SETTLE_MS = 5_000;
/** Board 907c7899: how often a kiro /compact's pane is read (TUI V2's "too short" shows for about ten seconds). */
const KIRO_COMPACT_PANE_POLL_MS = 1_000;
/** Do not turn a streaming Codex turn into one capture-pane per burst. */
export const STRUCTURED_IDLE_PROBE_MS = 500;
/** #2770 (ii): how often output may schedule a look for a layout that repaints while idle (CliBackend.periodicRedrawFrom). */
export const PERIODIC_LAYOUT_LOOK_MS = 5_000;
/** #2770: how often a delivery waiting for idle asks again whether it can be handed off instead. */
export const HANDOFF_RECHECK_MS = 1_000;
/** #2770: how often a wait for idle asks its stop condition (a cancel, a hand-off that became possible). */
export const WAIT_STOP_POLL_MS = 250;
/** #2770: human messages a cancel dropped are told in one notice, this long after the last of them. */
export const CANCELLED_HUMANS_NOTICE_MS = 1_000;
/** #3030: a queued hand-off's watch outlives a long turn (the record outlives the watch in any case). */
export const QUEUED_HANDOFF_WATCH_LIFETIME_MS = 12 * 60 * 60_000;
/**
 * An instance publishing more than this many execution-state edges inside the
 * window is flapping; its edges stop being logged one by one (#1116). One
 * flapping muse wrote 89,532 of the fleet's 91,000 state-change lines.
 */
export const STATE_EDGE_LOG_BURST = 10;
export const STATE_EDGE_LOG_WINDOW_MS = 60_000;
/** How long an unrecognised-but-empty composer must stay unchanged before it counts as idle (#978). */
export const UNKNOWN_LAYOUT_STABLE_MS = 10_000;
/** A foreground server/port-forward should hand control back or be acknowledged. */
export const DEFAULT_BLOCKING_PROCESS_GRACE_MS = 2 * 60_000;
const LAST_INBOUND_FILE = "last-inbound-at";

/** Minimum gap between "health check is failing" notifications for one instance. */
const HEALTH_ERROR_NOTIFY_INTERVAL_MS = 10 * 60_000;

/**
 * Whether two working directories belong to the same project, so a fleet-scoped
 * decision recorded in one reaches the other. Covers the worktree/checkout
 * layout AgEnD fleets actually use — `AgEnD`, `AgEnD-dev1`, `AgEnD-dev2`,
 * `AgEnD-reviewer`, `AgEnD-main` are one project; `GameServer` is not.
 * Nesting counts too (a subdirectory of a project belongs to it).
 */
export function sameProjectFamily(a: string, b: string): boolean {
  const norm = (p: string) => p.replace(/\/+$/, "");
  const x = norm(a), y = norm(b);
  if (x === y) return true;
  if (x.startsWith(y + "/") || y.startsWith(x + "/")) return true;
  // Strip a trailing worktree/role suffix: "AgEnD-dev2" → "agend".
  const family = (p: string) => {
    const base = p.slice(p.lastIndexOf("/") + 1).toLowerCase();
    return base.replace(/[-_](dev\d*|main|reviewer|tester|leader|sol|codex|worktree|wt\d*)$/i, "");
  };
  const fx = family(x), fy = family(y);
  return fx.length > 0 && fx === fy;
}

/**
 * Pick the decisions worth injecting into one instance's system prompt.
 *
 * `scope: "fleet"` previously bypassed the project check outright, so every
 * instance carried every other project's playbook — measured at 8 of 14 here,
 * resent on every API call. A fleet decision must now also be relevant: global
 * (no project_root), the same project, or the same project family.
 *
 * `isDispatcher` (a general) opts out of that narrowing on purpose: it routes
 * work across all projects, so cross-project rules ("X 文件操作由 Y 負責") are
 * precisely what it must know. Narrowing a general would cause misrouting.
 *
 * `scope: "team"` reaches exactly the members of that team (`teams`, this instance's), wherever they work — a
 * general included only when it is a member: a team's conventions are not routing rules.
 */
/** One active decision as the fleet hands it to a daemon (text already cut to 200 characters). */
export interface ActiveDecisionRow { title: string; content: string; scope?: string; project_root?: string; team?: string | null }

/** At most this many fleet decisions, and this many team + directory ones, in one instance's Active Decisions. */
export const ACTIVE_DECISION_CAPS = { fleet: 20, scoped: 20 } as const;

/**
 * Bound an instance's already-selected decisions (newest first, as the store orders them): fleet ones and its own team
 * and directory ones are capped apart, AFTER selection, so nobody else's rows take an instance's places.
 */
export function capActiveDecisions<T extends { scope?: string }>(selected: readonly T[]): T[] {
  let fleet = 0, scoped = 0;
  return selected.filter(d => d.scope === "fleet" ? fleet++ < ACTIVE_DECISION_CAPS.fleet : scoped++ < ACTIVE_DECISION_CAPS.scoped);
}

export function selectRelevantDecisions<T extends { scope?: string; project_root?: string; team?: string | null; title: string }>(
  all: T[],
  workDir: string,
  isDispatcher = false,
  teams: readonly string[] = [],
): T[] {
  return all.filter(d => {
    if (d.scope === "team") return !!d.team && teams.includes(d.team);
    if (d.project_root === workDir) return true;   // own project, any scope
    if (d.scope !== "fleet") return false;         // project-scoped, elsewhere
    if (!d.project_root) return true;              // truly global
    return isDispatcher || sameProjectFamily(d.project_root, workDir);
  });
}

/** Read the last real channel inbound timestamp persisted across daemon restarts. */
export function readLastInboundAt(instanceDir: string, now = Date.now()): number | null {
  try {
    const value = Number(readFileSync(join(instanceDir, LAST_INBOUND_FILE), "utf-8").trim());
    return Number.isFinite(value) && value >= 0 && value <= now ? value : null;
  } catch {
    return null;
  }
}

/** Atomically persist the last real channel inbound timestamp. */
export function writeLastInboundAt(instanceDir: string, timestamp: number): void {
  ensureInstanceDir(instanceDir);
  const target = join(instanceDir, LAST_INBOUND_FILE);
  const temp = `${target}.${process.pid}.tmp`;
  writeFileSync(temp, String(timestamp));
  renameSync(temp, target);
}

/**
 * Render the handoff/routing metadata that rides along with an inbound message
 * into the block actually pasted into the agent's pane.
 *
 * These fields were all populated by the sender (outbound-handlers builds them
 * into `ipcMeta`) and delivered over IPC, but never rendered — so the receiving
 * agent could not see them, and several documented flows could not work:
 *
 * - `report_result` requires a `correlation_id` the agent had no way to know, so
 *   the "correlation_id not recognized" warning fired on essentially every call.
 * - Delegation cancel buttons are retired by correlation id, so they never retired.
 * - `react`, `edit_message` and `reply.reply_to` need `message_id`, which the tool
 *   descriptions tell the agent to take "from the inbound block".
 * - `download_attachment` needs `attachment_file_id`.
 * - `requires_reply` was invisible, so a delegated task looked like an FYI.
 *
 * Only non-empty fields are emitted, so a plain user message gains at most a
 * message_id line.
 */
export function renderHandoffMetadata(meta: Record<string, string>): string {
  return renderCrossInstanceHandoffMetadata(meta);
}

/** Headless inactivity timer used by the daemon and unit tests. */
export class AutoPauseController {
  private pausedAt: number | null = null;

  constructor(
    private thresholdMs: number,
    private lastActivityAt = Date.now(),
  ) {}

  recordActivity(now = Date.now()): void {
    this.lastActivityAt = now;
  }

  /** Apply a new idle threshold and start a fresh countdown from this update. */
  reconfigure(thresholdMs: number, now = Date.now()): void {
    this.thresholdMs = Math.max(0, thresholdMs);
    this.lastActivityAt = now;
  }

  observe(state: InstanceState, now = Date.now()): boolean {
    if (this.pausedAt !== null || this.thresholdMs <= 0) return false;
    // Inactivity is based on the last user inbound, not on how long this daemon
    // has observed the idle pane. This preserves pause eligibility across fleet
    // restarts while still ensuring an actively working instance is never paused.
    return state === "idle" && now - this.lastActivityAt >= this.thresholdMs;
  }

  markPaused(now = Date.now()): void {
    this.pausedAt = now;
  }

  markAwake(now = Date.now()): void {
    this.pausedAt = null;
    // A deliberate wake is activity in its own right and must provide a fresh
    // window for the wake-before-deliver facade to enqueue its inbound message.
    this.lastActivityAt = now;
  }

  async wakeOnDeliver(wake: () => Promise<void>): Promise<void> {
    if (this.pausedAt === null) return;
    await wake();
    this.markAwake();
  }

  get isPaused(): boolean { return this.pausedAt !== null; }
  get lastPausedAt(): number | null { return this.pausedAt; }
}

/**
 * Headless state machine for pane-based execution state detection.
 *
 * Pane motion wins over a ready match because several backends keep their ready
 * marker in a persistent header/footer while generating. A stable ready pane is
 * idle; changing content is working; stable non-ready content eventually sticks.
 *
 * ## Why an optional busy pattern exists
 *
 * "Motion wins" degrades badly when a backend's ready marker is *always* on
 * screen. `stuck` requires `!ready`, so for such a backend the state can only ever
 * be idle or working — the stuck edge, and with it `handleStuckTransition` and the
 * hang notification, is unreachable. A frozen CLI is then reported as idle, which
 * also clears pending work: the message the user sent is quietly booked as done.
 *
 * claude-code was exactly this case (see ClaudeCodeBackend.getReadyPattern). A
 * backend that can point at a marker meaning "generating right now" supplies
 * `getBusyPattern()`, and that match vetoes ready regardless of what the ready
 * pattern says.
 */
/**
 * A shell command reduced to the part that is safe to show: the program, and a
 * subcommand when there is one.
 *
 *   curl -H "Bearer sk-ant-…" https://api.com   →  curl
 *   npm test --env=API_KEY=xxx                  →  npm test
 *   git push origin main                        →  git push
 *
 * Arguments are dropped wholesale rather than filtered, because there is no
 * reliable way to tell a secret from an ordinary argument: tokens, bearer
 * headers, connection strings and `--password=` values all look like text. The
 * progress line is posted to a chat channel and, for a public one, so is
 * anything in it — so the rule is "never the arguments", not "not the arguments
 * that look dangerous".
 *
 * A second token is kept only when it is a bare word (`push`, `test`), which is
 * what a subcommand looks like and what a flag, path, URL, assignment or quoted
 * string does not. Everything after it goes, including `git push ORIGIN MAIN`.
 */
export function shellCommandLabel(command: string): string {
  // First line only: heredocs and multi-line scripts carry the payload.
  const tokens = (command.split("\n")[0] ?? "").trim().split(/\s+/).filter(Boolean);
  // `FOO=bar cmd …` — leading assignments are env, and their values are exactly
  // the kind of thing being protected here.
  while (tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0])) tokens.shift();
  const program = tokens[0];
  if (!program) return "";

  const isBareWord = (t: string | undefined): boolean => !!t && /^[A-Za-z][A-Za-z0-9_-]*$/.test(t);
  // A search program's next word is what it searches for, not a subcommand: `grep <token>` keeps only `grep`.
  const label = isBareWord(tokens[1]) && !isSearchProgram(program) ? `${program} ${tokens[1]}` : program;
  return label.length > 40 ? `${label.slice(0, 39)}…` : label;
}

export class PaneStateMachine {
  private readonly readyPattern: RegExp;
  private readonly busyPattern: RegExp | null;
  private lastPaneHash: string | null = null;
  private lastPaneChangeAt: number;
  private lastProgressTick: number | null = null;
  private readonly progressTick: ((pane: string) => number | null) | null;
  private lastObservedAt: number;
  private stateChangedAt: number;
  private currentState: InstanceState = "idle";

  constructor(
    readyPattern: RegExp,
    private readonly stuckTimeoutMs = DEFAULT_STUCK_TIMEOUT_MS,
    now = Date.now(),
    busyPattern?: RegExp | null,
    progressTick?: ((pane: string) => number | null) | null,
  ) {
    this.progressTick = progressTick ?? null;
    // Stateful g/y regexes mutate lastIndex and can alternate true/false across
    // polls. State detection must be deterministic for identical pane content.
    this.readyPattern = new RegExp(readyPattern.source, readyPattern.flags.replace(/[gy]/g, ""));
    this.busyPattern = busyPattern
      ? new RegExp(busyPattern.source, busyPattern.flags.replace(/[gy]/g, ""))
      : null;
    this.lastPaneChangeAt = now;
    this.lastObservedAt = now;
    this.stateChangedAt = now;
  }

  /** Ready, unless the backend can positively see that it is still generating. */
  private isReady(pane: string): boolean {
    if (this.busyPattern?.test(pane)) return false;
    return this.readyPattern.test(pane);
  }

  /**
   * @param now when this observation is being evaluated — drives the idle and
   *   stuck decisions.
   * @param opts.changeAt when the content is believed to have changed, if that
   *   is earlier than `now` (the tmux output timestamp). Only the elapsed-time
   *   clock uses it; defaults to `now`.
   * @param opts.settled the caller knows no output has arrived for the debounce
   *   window, so "the content differs from the last capture" says nothing about
   *   whether the CLI is still generating — decide on the patterns instead.
   *
   *   Captures are event-driven, not periodic: the one taken 2s after output
   *   stops is compared against a capture that may be a minute old, so it
   *   *always* differs. Without this flag that difference reads as "still
   *   working" and a finished turn would not be seen as idle until the next 60s
   *   safety sweep. Output timestamps are the honest liveness signal here, and
   *   the caller has them.
   * @param opts.forceBusy the backend has positively identified a still-running
   *   foreground tool even though its TUI keeps an old ready footer visible.
   * @param opts.forceReady the backend has positively proved an idle composer
   *   the ready pattern cannot read (an unknown footer layout); the busy
   *   pattern still vetoes it.
   */
  observe(
    pane: string,
    now = Date.now(),
    opts: { settled?: boolean; changeAt?: number; forceBusy?: boolean; forceReady?: boolean } = {},
  ): InstanceStateSnapshot {
    const { settled = false, changeAt = now, forceBusy = false, forceReady = false } = opts;
    const paneHash = createHash("sha256").update(pane).digest("hex");
    const firstObservation = this.lastPaneHash === null;
    const paneChanged = this.lastPaneHash !== paneHash;
    if (paneChanged) {
      this.lastPaneHash = paneHash;
      // Never backwards: a capture taken for an old output event (the stuck-deadline probe passes the time of the LAST
      // output, minutes ago) must not erase the progress a later capture already proved (#1188).
      this.lastPaneChangeAt = Math.max(this.lastPaneChangeAt, changeAt);
    }
    // The CLI's own turn clock (Codex: the elapsed seconds of its live status row). A counter that moved since the last
    // look is proof of life whatever the rest of the screen did; one that stands still is not — a frozen pane stays
    // detectable.
    if (this.progressTick) {
      const tick = this.progressTick(pane);
      if (tick !== null && tick !== this.lastProgressTick) this.lastPaneChangeAt = Math.max(this.lastPaneChangeAt, now);
      this.lastProgressTick = tick;
    }
    this.lastObservedAt = now;

    // Some TUIs keep their ready footer visible while a foreground tool owns
    // stdin. Backends can positively identify that tool from the pane; in that
    // case the old prompt must not clear pending work or retire Cancel.
    // forceReady: the backend proved readiness itself (#978 stable unknown
    // footer); a visible busy marker still vetoes it.
    const ready = !forceBusy && (forceReady ? !this.busyPattern?.test(pane) : this.isReady(pane));
    const nextState: InstanceState = firstObservation
      ? ready ? "idle" : "working"
      : paneChanged && !settled
        ? "working"
        : ready
          ? "idle"
          : now - this.lastPaneChangeAt >= this.stuckTimeoutMs
            ? "stuck"
            : "working";

    if (nextState !== this.currentState) {
      this.currentState = nextState;
      this.stateChangedAt = now;
    }
    return this.snapshot(now);
  }

  /** Record pane motion from tmux control mode without capturing pane content. */
  recordOutput(now = Date.now()): InstanceStateSnapshot {
    this.lastPaneChangeAt = Math.max(this.lastPaneChangeAt, now);
    this.lastObservedAt = now;
    if (this.currentState !== "working") {
      this.currentState = "working";
      this.stateChangedAt = now;
    }
    return this.snapshot(now);
  }

  snapshot(now = Date.now()): InstanceStateSnapshot {
    return {
      state: this.currentState,
      unchangedForMs: Math.max(0, now - this.lastPaneChangeAt),
      observedAt: this.lastObservedAt,
      stateChangedAt: this.stateChangedAt,
    };
  }
}

/** Tracks whether an inbound arrived after the most recent confirmed idle prompt. */
export class PendingWorkTracker {
  private lastInboundAt = 0;
  private lastIdleAt: number;
  private sequence = 0;
  private lastInboundOrder = 0;
  private lastIdleOrder = 0;

  constructor(now = Date.now()) {
    this.lastIdleAt = now;
  }

  recordInbound(now = Date.now()): void {
    this.lastInboundAt = now;
    this.lastInboundOrder = ++this.sequence;
  }

  /** #1241 P2-1: when the latest delivery entered, bounding pre-arm activity. */
  lastInboundTimestamp(): number {
    return this.lastInboundAt;
  }

  recordIdle(now = Date.now()): boolean {
    // An async pane poll can finish after a newer inbound. Do not let its stale
    // observation clear work which had not arrived when the pane was captured.
    if (now < this.lastInboundAt) return false;
    this.lastIdleAt = now;
    this.lastIdleOrder = ++this.sequence;
    return true;
  }

  hasPendingWork(): boolean {
    return this.lastInboundOrder > this.lastIdleOrder;
  }
}

const NORMAL_ENTER_SETTLE_MS = 500;
/** How long to keep looking for proof after a retry Enter before failing it. */
const POST_ENTER_PROOF_WINDOW_MS = 3_000;
/** A final bounded observation before an ambiguous Codex submit can be classified. */
const CODEX_LATE_PROOF_MS = 5_000;
const POST_ENTER_PROOF_POLL_MS = 250;
/** #1647: a raw paste a pane with no transcript showed taken — its text left the input row (or the CLI's own busy marker
 * replaced it), with output after the Enter. */
const RAW_PASTE_LEFT_INPUT = "raw-paste-left-input-after-output";
/**
 * #1647/#1663 P1-2: backends whose transcript AgEnD holds for this instance alone, so a raw paste's exact text in it is
 * this paste's turn. claude-code: the path is its own statusline.json's transcript_path (written by this instance's
 * CLI). Not codex: its rollout is chosen by working directory, which another instance can share, and AgEnD holds no
 * session id to bind it — so a codex raw paste the pane could not prove stays uncertain.
 */
const RAW_TEXT_TRANSCRIPT_BACKENDS: readonly string[] = ["claude-code"];
/**
 * A readerless CLI's delivery is proven by its own transcript, which lags the pane by a flush. Only a delta that was
 * read and carried no marker for this long is held against the delivery — a late flush must not raise a false ⚠️.
 * Ten seconds is a chosen grace window: success markers arrive in about a second, and the bound keeps the failure
 * path small — the fleet lane and the shared pump budget stay held until the verdict (Phase 2c "lane held until
 * verdict", Option A #1207), so a lost paste blocks its lane for ~10 s. No flush-visibility claim is made here: a
 * flush landing after the window still settles `uncertain`, and only a final-file scan (see the PR evidence) shows
 * every recorded delivery did reach its transcript.
 */
const TRANSCRIPT_PROOF_WINDOW_MS = 10_000;
const TRANSCRIPT_PROOF_POLL_MS = 1_000;
const OUTPUT_EDGE_ONLY_EVIDENCE = "output-edge-only; submission-unverifiable";
/** Attempts to read the pre-paste pane before a delivery gives up on a baseline. */
const BASELINE_CAPTURE_ATTEMPTS = 3;
const BASELINE_CAPTURE_RETRY_MS = 150;

/**
 * What the pane proves about a paste we just pressed Enter on.
 *  - "submitted":    positive NEW evidence it left the input row (a transcript
 *                    echo, or the CLI's own queued-input marker, that the pane
 *                    did not already show before we pasted).
 *  - "stranded":     positive evidence it is STILL in the input row — the silent
 *                    failure this type exists to make unrepresentable as success.
 *                    Recovering means submitting that text, never pasting again.
 *  - "unverifiable": our text reached the pane, but this backend exposes no
 *                    input row to read, so submitted and stranded cannot be told
 *                    apart. The caller keeps that backend's prior best effort.
 *  - "unproven":     no conclusive evidence in the current pane. For Codex a
 *                    missing viewport echo is NOT proof of loss and must not
 *                    authorize a duplicate paste.
 */
type SubmitProof = "submitted" | "stranded" | "unproven" | "unverifiable";

/**
 * Evidence counts read off ONE pane snapshot. Submission is judged by what the
 * pane gained, never by what it contains: a `↳` from an earlier queued message,
 * or an older transcript entry that happens to start the same way, are both
 * already on screen before we paste and would otherwise vouch for a paste that
 * a redraw swallowed.
 */
interface PaneEvidence {
  /** A positively owned Codex composer still contains an earlier AgEnD envelope; idle does not authorize appending. */
  unsubmittedAgendInput?: true;
  /** Metadata from this pre-input picture; committed only after a successful, still-owned input submission. */
  quotaHistory?: { spawn: number; fence: number; attempt: number; tmux: Pane | null; window: string | undefined;
    counts: Array<{ key: string; count: number }>; marker: string; occurrences: number };

  /** Rows carrying the backend's queued-input marker. */
  queued: number;
  /** Occurrences of this message's identifying signature. */
  payload: number;
  /** Whether the input area ALREADY showed that signature. */
  strandedInput: boolean;
  /**
   * Pastes the input box shows collapsed (claude-code's `[Pasted text #3 +11 lines]`, #1200): the pasted text is not on
   * screen, so the signature cannot be seen in the box. One more than before our paste is our paste, still in the box.
   */
  collapsedPastes: number;
  /** Whether this snapshot had an input box/prompt region the backend could read. */
  inputReadable: boolean;
  /** #5068: the box read and held nothing at all (no text, no collapsed paste). */
  inputEmpty: boolean;
  /**
   * #5068: whether `queued` is a count the reader stands behind. false: a queue may be on screen that the reader could
   * not count (clipped or unparseable, InputBox.queueKnown false); such a count proves nothing either way.
   */
  queueKnown: boolean;
  /** #5068: the queue's last entry as the reader shows it (InputBox.lastQueuedEntry). */
  queueTail: string | null;
  /** #5068: the reader counts queue entries (it reports InputBox.queueKnown): growth must then be attributed. */
  queueCounted: boolean;
  /** The composer's interrupt mode on this snapshot (CliBackend.readSteerComposer, #1405); null when not readable. */
  steerComposer: SteerComposerMode | null;
  /** #2682: a busy composer's input reaches the CLI's own turn on this snapshot (Daemon.busyInputReachesTurn). */
  busyInputReachesTurn: boolean;
}

/**
 * How this message can be recognised on screen, and whether that mark could
 * belong to any other message. `unique` is what lets evidence be attributed to
 * THIS delivery with no baseline to compare against.
 */
interface SubmissionSignature {
  value: string;
  unique: boolean;
  /**
   * M-3098: this delivery's own `[agend-delivery-id:…]` lead marker. Positive where the backend shows it as taken
   * (CliBackend.readTakenMarkers: echoed or queued above a readable box); never evidence of a strand or of a loss.
   */
  takenMarker?: string;
  /**
   * #5068: set by a busy hand-off into a reader that counts queue entries (muse), once the box showed THIS paste before
   * the Enter: whether a queue entry is that paste. Without it a new entry in such a queue proves nothing.
   */
  queueEntryIsOurs?: (entry: string) => boolean;
  humanPositive?: (tag: HumanPositiveTag) => void;
  /**
   * The CLI's own record of this delivery (set once the durable begin has a transcript checkpoint): the transcript from
   * the checkpoint, read for this delivery's exact `[agend-delivery-id:…]` marker. A marker there is the CLI having
   * taken the message — whatever the pane shows at that moment (a box still painting the paste, an echo already
   * scrolled away by the reply). Positive only: no marker proves nothing either way.
   */
  transcript?: {
    /** Bounded, incremental looks from the attempt's checkpoint (each ≤256 KiB, ≤250 ms). */
    reader: Pick<TranscriptDeltaReader, "look">;
    /**
     * The write's fence: its spawn and launch, not stopping, and the caller's own fence. Asked after every await
     * before a hit is used — a look that returns after a stop or respawn proves nothing for the replacement.
     */
    current: () => boolean;
    validate?: () => Promise<boolean>;
    /** Set on the first hit (later looks reuse it); the write records it as its evidence. */
    provenBy?: TranscriptMarkerKind;
    onProof?: (kind: TranscriptMarkerKind) => void;
  };
}

interface KiroPendingDelivery {
  kind: "kiro-pending";
  windowId: string;
  spawnGeneration: number;
  signature: SubmissionSignature;
}

/** Occurrences of `needle` in `haystack` (plain text, no regex semantics). */
function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let n = 0;
  for (let i = haystack.indexOf(needle); i !== -1; i = haystack.indexOf(needle, i + needle.length)) n++;
  return n;
}
/** Bottom-ready re-poll cadence for Enter-dropping TUIs once the pane is quiet. */
const BOTTOM_READY_POLL_MS = 250;
/** M-2267: how often a pane left in a tmux mode is looked at again, and how long the delivery Enter waits for it to end. */
const PANE_MODE_POLL_MS = 500;
const PANE_MODE_ENTER_WAIT_MS = 10 * 60_000;
/** Why a delivery's Enter was withheld with the paste possibly in the CLI: a tmux mode past the bound, or a dialog (M-2290). */
/**
 * Why a delivery's Enter was withheld (the paste may be in the box: kept uncertain, never pasted twice). Main's M-2290
 * reasons (a tmux mode; a recognised dialog on the pane) and the alpha's native-Windows safety checks (S-35).
 */
type EnterHeldReason = "pane-in-mode" | "dialog" | "capture_failed" | "check_failed" | "output_changed";
/** Consecutive unreadable pane probes tolerated by the delivery gate before the delivery is failed (≈10s at the poll cadence). */
const DIALOG_PROBE_UNKNOWN_MAX = 40;
/** Startup dialog scan: poll cadence and wall-clock budget (keys and waits included). */
const STARTUP_DIALOG_POLL_MS = 500;
const STARTUP_DIALOG_BUDGET_MS = 30_000;
/** #1690: after AgEnD's own `/model`, how long the pane is read for claude's "Switch model?" or its result. */
export const OWN_SWITCH_WAIT_MS = 6_000;
/** #1690: after an answer to that dialog, how long it gets to go away. */
const OWN_SWITCH_SETTLE_MS = 3_000;
/** Admission and revalidation for pausing one exhausted recovery episode. */
export interface CapacityNudgePauseGuard {
  current(): boolean;
  accepts(pane: string): boolean;
  revalidate(): Promise<boolean>;
}

/** #1690: what AgEnD's own runtime switch came to — sent back to the fleet (IPC runtime_switch_result). */
export type OwnSwitchOutcome =
  | { outcome: "switched"; confirmed: boolean; shown?: string }
  | { outcome: "mismatch"; shown: string; answered: boolean }
  | { outcome: "not_confirmed"; shown?: string }
  /** M-3175: `reason` says why a codex switch was not typed (busy: never idle in time; version: not a codex known to have it). */
  | { outcome: "not_sent"; reason?: "busy" | "version" | "command"; version?: string | null };
/** M-3175: AgEnD's own codex `/model … --reasoning=…`: what it asks for (null: leave that one as the session has it). */
export interface CodexOwnSwitch { model: string | null; effort: string | null }
/** M-3180: AgEnD's own one-command switch of another CLI (CLI_RUNTIME_SWITCH[backend]): one step, model or effort. */
export interface CliOwnSwitch extends CliSwitchWant { backend: string }
/** M-3175: how long a codex switch waits for the pane to be idle before it is not typed (the fleet then restarts instead). */
const CODEX_SWITCH_IDLE_MS = 60_000;
/** M-3175: how long codex gets to record the switch (rollout) or answer it (pane) after it is typed. */
const CODEX_SWITCH_VERIFY_MS = 10_000;
/** M-3175: the scrollback read around a codex switch (codex's answer rows are counted in it) and the most of a rollout delta read. */
const CODEX_SWITCH_HISTORY_LINES = 200;
const CODEX_SWITCH_ROLLOUT_READ = 4 * 1024 * 1024;
/** M-3175: what a codex switch is verified against: the rollout's end before it (null: no rollout yet) and codex's answers on the pane. */
interface CodexSwitchBefore { rollout: { path: string; offset: number } | null; answers: number; version: string | null }
/** A blocking dialog still on screen this long after first being seen is reported for a human. */
const DIALOG_PARKED_NOTIFY_MS = 60_000;
/** #2675: a card a person can answer from the chat is posted once it has been on screen, unchanged, this long. */
const REMOTE_CARD_STABLE_MS = 1_500;
/** #1691: a prompt no table knows must sit unchanged this long (monotonic) before it holds deliveries and is reported. */
export const UNRECOGNISED_PROMPT_STABLE_MS = 60_000;
/** #1691: the rows under a prompt a backend without a composer reader shows its ready chrome in (status bar, hint). */
const COMPOSER_TAIL_ROWS = 4;
/** After a runtime dialog's keys, how long the pane gets to repaint before it is read again to see whether they took. */
const DIALOG_ANSWER_SETTLE_MS = 300;
/** Consecutive answers one runtime dialog ignored (still on screen right after the keys) before it is reported for a human. */
const DIALOG_ANSWER_IGNORED_MAX = 3;
/**
 * Once a dialog has been reported as ignoring the answer, how long the scanner waits between answers to the SAME request.
 * Not a stop: requests that merely look alike (several queued permission requests for one directory) cannot be told
 * apart from an ignored answer, and each still needs its answer — they get it, slowly — while a dialog that really
 * ignores the keys is pressed far less. A different request, the dialog going away, or a new spawn restores the
 * normal pace (and a fresh count).
 */
const DIALOG_ANSWER_BACKOFF_MS = 30_000;
/** #2844: how long a dialog AgEnD answers itself (`answeredByAgend`) stays nobody's interaction while it is on screen. */
const AGEND_ANSWER_GRACE_MS = 20_000;
/** How many "dialog painted just before the write → wait → retry" rounds a delivery tolerates. */
const LATE_DIALOG_WRITE_ROUNDS = 3;
/** How many times a delivery redoes itself when a spawn starts between its settle wait and its pane write. */
const DELIVERY_SPAWN_RACE_MAX_ROUNDS = 3;
/**
 * After relay exhaustion, how long to wait for an authoritatively idle pane
 * before giving up the immediate resume-direct (the fallback flag and the
 * notification already cover the next natural restart). Muse turns can run
 * for many minutes; polling keeps each check a fresh capture.
 */
const MUSE_DIRECT_RESUME_IDLE_BUDGET_MS = 10 * 60_000;
const MUSE_DIRECT_RESUME_IDLE_POLL_MS = 5_000;
/** Kiro can drop /quit while a turn is running; cancel it and wait for its
 * verified prompt before asking the native process to exit. Each instance is
 * bounded so a fleet update can stop all daemons in parallel. */
const KIRO_STOP_IDLE_BUDGET_MS = 15_000;
/**
 * Bound after a non-stop quit before a dead pane with no relaunch is a wedge
 * (#1030). Exceeds the wake budget (30s+) so a slow relaunch never trips it.
 */
const QUIT_RELAUNCH_WATCH_MS = 90_000;
const KIRO_STOP_QUIT_GRACE_MS = 5_000;
const KIRO_STOP_SIGTERM_GRACE_MS = 2_000;
/**
 * How recently AgEnD must have asked the CLI to stop for a pane death to be
 * attributed to AgEnD rather than to the CLI itself (#927). Covers the longest
 * quit grace plus the SIGTERM/SIGKILL fallback, and one health tick more.
 */
const STOP_ATTRIBUTION_WINDOW_MS = 90_000;
/** Lines of pane output kept with a death record: enough for a vendor error. */
const DEATH_OUTPUT_LINES = 20;

/** The last `lines` non-empty lines of a captured pane, escape codes already stripped. */
function paneTail(output: string | undefined, lines = DEATH_OUTPUT_LINES): string | undefined {
  if (!output) return undefined;
  const tail = output.split("\n").filter(line => line.trim()).slice(-lines).join("\n");
  return tail ? tail.slice(-2_000) : undefined;
}

/**
 * Startup failed because the CLI's backend is unreachable (see backend-outage.ts).
 * The session-id is deliberately KEPT; the fleet schedules a delayed retry.
 */
export class BackendUnreachableStartupError extends Error {
  constructor(readonly backend: string) {
    super(`CLI failed to start: the ${backend} backend is unreachable — session kept for a later retry`);
    this.name = "BackendUnreachableStartupError";
  }
}
/** Bounded wait (under the pane lock) for the prompt to return before retrying a dropped Enter. */
const STRANDED_RETRY_READY_WAIT_MS = 30_000;
/** A pasted Kiro message may be processing for longer than the retry window. */
const KIRO_SUBMISSION_OBSERVE_MS = 10 * 60_000;
const KIRO_SUBMISSION_POLL_MS = 1_000;
const KIRO_SUBMISSION_UNREADABLE_POLLS = 40;
/** A passive startup phase must clear within this bound before an Enter is sent. */
/**
 * How long a passive startup/resume transient may sit WITHOUT REPAINTING before
 * delivery gives up. It is a stall budget, not a total: a CLI that is still
 * painting its resume is making progress, and #826 is what happens when the two
 * are confused — codex's resume is the only declared transient in the fleet
 * (backend/codex.ts), a woken paused codex routinely takes longer than this to
 * come back, and the flat 30s cap turned that into ❌ plus a discarded message
 * on a pane that was seconds from ready.
 */
const INPUT_TRANSIENT_STALL_MS = 30_000;
/**
 * The absolute ceiling for the same wait, so a transient that repaints forever
 * (a spinner on a wedged resume) still ends in an honest failure. Bounded, as
 * every other delivery wait is — just bounded by "no progress", not by a guess
 * at how long a resume takes.
 */
const INPUT_TRANSIENT_WAIT_MS = 10 * 60_000;
const INPUT_TRANSIENT_POLL_MS = 250;
/** Max actual stranded-text recovery Enters per delivery; a busy observation spends none. */
const STRANDED_INPUT_MAX_ROUNDS = 3;
/** The Claude phrasing every backend was judged by before #1217; still the default for a backend that names none. */
const LEGACY_NO_CONVERSATION = /no conversation found|no conversation to (continue|resume)|no previous (session|conversation)/i;
/** #1217: unproven resume failures, kept across Daemon instances, keyed by session id. */
const RESUME_FAILURES_FILE = "resume-failures.json";
/** #1217: the backend that owns the stored session id. */
const SESSION_OWNER_FILE = "session-id.backend";
/** #829: most clearing rounds for a restored draft (one row each), and how long one round may take to show. */
const INPUT_RESIDUE_MAX_ROUNDS = 60;
const INPUT_RESIDUE_ROUND_WAIT_MS = 1_000;
const INPUT_RESIDUE_POLL_MS = 100;
/** #829: how many of the latest pastes can prove a draft is AgEnD's own. */
const RECENT_PASTES_KEPT = 8;

/** One delivery's answer to "did this reach a verdict?". Created per call, never shared. */
type DurableDeliveryAttempt = {
  deliveryId: string;
  attemptNo: number;
  submissionMode?: "raw_paste";
  /** Admission-owned attribution, independent of the later submission proof (#1843). */
  silentSchedule?: boolean;
  /** sha256 of the text as this daemon received it, before formatting (#856). */
  contentSha256?: string;
};
type DeliveryTranscriptCheckpoint = { backend: string; path: string; offset: number; ownedGrok?: GrokDeliveryProof; ownedCodex?: {
  identity: { dev: number; ino: number }; current(): boolean; validate(): Promise<boolean>; retire(): void;
} };
type DurableTranscriptCheckpoint =
  | (DeliveryTranscriptCheckpoint & { runtime?: never })
  | { backend: string; path?: never; offset?: never; ownedCodex?: never; runtime: RuntimeTranscriptReference };
type DeliveryVerdict = {
  pendingReply?:PendingReplyDelivery;
  reached: boolean;
  phase?: string;
  proof?: string;
  paneWriteStarted?: boolean;
  durableAttempt?: boolean;
  durableBeginCommitted?: boolean;
  durableBeginRejected?: boolean;
  /** #829: the caller's lifecycle fence went stale before anything was written. */
  fenced?: boolean;
  /** Where this attempt's transcript stood before the paste (#758), for a delivery only the output edge vouches for. */
  transcriptCheckpoint?: DurableTranscriptCheckpoint;
  /** How the attempt was written (#1201: steer and native-queue hand-offs get a late consumed watch). */
  submissionMode?: DurableSubmissionMode;
  roomInputQueued?: boolean;
  /** The submission was proven by the CLI's transcript rather than the pane: the evidence the outbox records. */
  transcriptProof?: TranscriptMarkerKind;
  /** Strict human evidence; independent of weaker legacy transport outcomes. */
  humanReceipt?: HumanReceiptAttempt;
  /**
   * #3030: the caller (pushChannelMessage) keeps a hand-off into a busy CLI's own queue on record until a turn takes it:
   * what a redelivery needs, and the record's id and redelivery count when this write IS a redelivery.
   */
  trackHandoff?: { content: string; meta: Record<string, string>; id?: string; redeliveries?: number };
  /** #3030: the record written ahead of this hand-off's paste (cleared when the write did not end as a hand-off). */
  handoff?: QueuedHandoff;
};

/**
 * Where a delivery-status reaction belongs. chatId is ALWAYS the platform
 * chat (Telegram supergroup id, Discord guild id) — never a forum topic id.
 * threadId carries the topic/thread separately so each adapter can address
 * the message its own way (Telegram ignores it, Discord reacts in the thread).
 */
type DeliveryStatus = { chatId: string; messageId: string; threadId?: string };

/** Build a status holder from channel metadata, keeping chat and thread apart. */
export function channelStatus(meta: Record<string, string>): DeliveryStatus | undefined {
  if (meta.source === "app") return undefined; // no platform post exists to react to
  const chatId = meta.chat_id;
  const messageId = meta.message_id;
  // A web chat message has no platform chat when the fleet has no channel, and still gets its reports:
  // they are the dashboard's ticks (the fleet routes them by the message id, never to a platform).
  if (!messageId || (!chatId && meta.source !== "web")) return undefined;
  // #1823: a notice from AgEnD itself (a poll's results) names its chat so the answer goes there, but its message id
  // is AgEnD's own, not a platform message: there is nothing to react to.
  if (meta.source === "agend-system") return undefined;
  if (!chatId) return { chatId: "", messageId };
  const threadId = meta.thread_id || undefined;
  return threadId ? { chatId, messageId, threadId } : { chatId, messageId };
}
const FIRST_ENTER_SETTLE_MS = 1_750;
const FIRST_DELIVERY_WINDOW_MS = 5_000;
/** After busy native-queue paste+Enter, wait before checking the pane for silent loss. */
const NATIVE_QUEUE_PASTE_VERIFY_MS = 2_000;
/** #1405: how long a steer's paste gets to show in a mode-switched composer before its one Enter (captures included). */
const STEER_PASTE_VISIBLE_MS = 2_000;
/**
 * #2676: the longest one-line paste kiro's TUI composer still shows as typed text; longer, it collapses to a
 * `N chars ▸` chip (2.34.0 tui.js: more than 10 lines or 500 characters collapse).
 */
const KIRO_COLLAPSE_CHARS = 500;

/**
 * #1405/#2676: whether a mode-switched composer in `mode` may take a busy hand-off: a steer only on "steer", an ordinary
 * message on "steer" or "queue" (kiro takes either into its tray), and "idle" — the turn over — only where `allowIdle`.
 */
function composerModeAdmits(mode: SteerComposerMode | null, allowIdle: boolean, steerOnly: boolean): boolean {
  return mode === "steer" || (!steerOnly && mode === "queue") || (allowIdle && mode === "idle");
}

/** `promise`'s value if it settles within `ms`, else undefined — the late answer is dropped, never awaited (#1405). */
async function withinMs<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  if (ms <= 0) { promise.catch(() => {}); return undefined; }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([promise, new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), ms); })]);
  } catch {
    return undefined;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
/** Enter-confirmation poll: 10 × 200ms ≈ 2s of observed silence before giving up. */
const CONFIRM_BUSY_POLLS = 10;
const CONFIRM_BUSY_POLL_MS = 200;
/**
 * Ceiling on the whole confirmation, including time re-earned after a control-mode
 * reconnect. Without it a reconnect loop could restart the poll indefinitely and
 * hold the pane write lock along with it.
 */
const CONFIRM_BUSY_MAX_WAIT_MS = 10_000;
/** How much longer a confirmation waits while the control client is blind (a drained read; its limit is 10 s). */
const CONFIRM_BUSY_BLIND_EXTRA_MS = 12_000;
/**
 * How long a delivery waits for an in-flight spawn. Comfortably past the default
 * 25s startup timeout plus dialog dismissal; past it we fall back to the old
 * behaviour rather than holding a message indefinitely.
 */
const SPAWN_SETTLE_MAX_WAIT_MS = 60_000;

/**
 * One-shot timing gate for the first paste after a CLI reaches its ready
 * prompt. A TUI that is still completing its first redraw can swallow Enter.
 *
 * Since the adaptive settle (see {@link waitForPasteSettle}) this value is the
 * *minimum* settle window for the first delivery — it prevents Enter from firing
 * before the minimum elapses even when the paste's own render goes quiet early.
 * For observed deliveries the quiet-exit path in waitForPasteSettle now checks
 * `now >= fallbackDeadline`, so 1750ms governs every first delivery regardless
 * of whether output is observed. For unobserved deliveries (no control mode,
 * native-queue handoff, mid-wait reconnect, or a paste that never visibly
 * renders) it is the flat fallback delay, same as before.
 */
export class FirstDeliveryDelay {
  private readyAt = 0;
  private pending = false;

  recordReady(now = Date.now()): void {
    this.readyAt = now;
    this.pending = true;
  }

  consume(now = Date.now()): number {
    if (!this.pending) return NORMAL_ENTER_SETTLE_MS;
    this.pending = false;
    return this.readyAt > 0 && now - this.readyAt < FIRST_DELIVERY_WINDOW_MS
      ? FIRST_ENTER_SETTLE_MS
      : NORMAL_ENTER_SETTLE_MS;
  }
}

/** Output must stay quiet this long after a paste before Enter is sent. */
const PASTE_QUIET_MS = 500;
/** Hard ceiling on the adaptive settle, measured from the paste itself. */
const PASTE_SETTLE_CAP_MS = 3_000;
const PASTE_SETTLE_POLL_MS = 100;

/** The slice of TmuxControlClient the adaptive paste settle reads. */
export interface PasteSettleObservation {
  getLastOutputAt(windowId: string): number | undefined;
  getObservationResetAt(): number;
}

export interface PasteSettleResult {
  /** Actual paste→Enter wait, measured from when the settle wait began. */
  settleMs: number;
  /** Whether the pane visibly reacted to the paste at all. */
  observedPostPasteOutput: boolean;
  /** True when the hard cap ended the wait while output was still flowing. */
  capHit: boolean;
  /** True when the fixed fallback delay governed the wait instead of quiet. */
  usedFallback: boolean;
}

/**
 * Wait until the pane has finished reacting to a paste before Enter is sent.
 *
 * A fixed post-paste delay is a bet that the TUI has consumed the paste by the
 * time it expires. The first delivery after CLI startup is where that bet loses
 * (#309): the TUI's first render is its slowest, and an Enter that lands while
 * it is still chewing on the bracketed paste is absorbed by its paste handling
 * instead of submitting. (Investigated as a tmux 3.7b regression; the 3.6b→3.7b
 * source diff shows no timing change on the paste path, so the race is ours to
 * absorb — and observing the pane beats guessing regardless of tmux version.)
 *
 * So: watch `lastOutputAt` and send Enter only once the paste's own render has
 * been quiet for {@link PASTE_QUIET_MS}. Bounded both ways —
 *
 * - never earlier than `fallbackMs` from settle start: `fallbackMs` is a
 *   **minimum** settle window, not merely a fallback. For first deliveries
 *   (fallbackMs = 1750ms) the compositor may render quickly then go quiet at
 *   ~550ms while still initialising — the minimum ensures Enter is held until
 *   1750ms regardless of observed output. This applies to every backend's first
 *   delivery after ready, not only codex/Luna Reserve. For normal deliveries
 *   (fallbackMs = 500ms ≈ PASTE_QUIET_MS) the minimum adds at most a few ms
 *   and is effectively unchanged. When the paste produces no observable output
 *   at all (`usedFallback`), the same `fallbackMs` deadline governs;
 * - never later than {@link PASTE_SETTLE_CAP_MS} after the paste (`capHit`),
 *   so a chatty pane cannot stall delivery.
 *
 * A control-mode reconnect during the wait wipes the output timeline; "quiet"
 * is then indistinguishable from "blind", so the wait degrades to the fixed
 * fallback delay rather than trusting evidence it no longer has.
 */
export async function waitForPasteSettle(
  client: PasteSettleObservation,
  windowId: string,
  pasteStartedAt: number,
  fallbackMs: number,
): Promise<PasteSettleResult> {
  const settleStart = Date.now();
  const fallbackDeadline = settleStart + fallbackMs;
  const capDeadline = pasteStartedAt + PASTE_SETTLE_CAP_MS;
  let observed = false;

  for (;;) {
    const now = Date.now();

    if (client.getObservationResetAt() > pasteStartedAt) {
      const remaining = fallbackDeadline - now;
      if (remaining > 0) await new Promise(r => setTimeout(r, remaining));
      return { settleMs: Date.now() - settleStart, observedPostPasteOutput: observed, capHit: false, usedFallback: true };
    }

    const last = client.getLastOutputAt(windowId);
    if (last != null && last > pasteStartedAt) {
      observed = true;
      // Quiet for PASTE_QUIET_MS AND the minimum settle window has elapsed.
      // The minimum (fallbackDeadline) is the key fix for Luna Reserve: the
      // TUI's first compositor render produces output quickly then goes quiet,
      // but Enter sent at the 500ms quiet point lands while the compositor is
      // still initialising and is swallowed. Holding until fallbackDeadline
      // (1750ms for first deliveries, 500ms for normal ones) eliminates the race.
      if (now - last >= PASTE_QUIET_MS && now >= fallbackDeadline) {
        return { settleMs: now - settleStart, observedPostPasteOutput: true, capHit: false, usedFallback: false };
      }
    } else if (now >= fallbackDeadline) {
      return { settleMs: now - settleStart, observedPostPasteOutput: false, capHit: false, usedFallback: true };
    }

    if (now >= capDeadline) {
      return { settleMs: now - settleStart, observedPostPasteOutput: observed, capHit: true, usedFallback: false };
    }

    // Sleep to the next decision point, at most one poll tick — so the normal
    // paths return at their exact deadlines instead of a poll-width late.
    // When output has been observed but we are still inside the minimum window,
    // sleep to the later of (last quiet deadline) and (fallback deadline) so
    // the loop does not busy-spin between quiet and minimum.
    let wake = capDeadline;
    if (last != null && last > pasteStartedAt) wake = Math.min(wake, Math.max(last + PASTE_QUIET_MS, fallbackDeadline));
    else wake = Math.min(wake, fallbackDeadline);
    await new Promise(r => setTimeout(r, Math.min(PASTE_SETTLE_POLL_MS, Math.max(1, wake - now))));
  }
}

/** Redact likely credentials and control sequences before pane text reaches logs. */
export function sanitizePaneTail(pane: string, lineCount = 5, excludeLine?: (line: string) => boolean): string[] {
  const secretAssignment = /\b(token|secret|password|passwd|api[_-]?key|authorization)\b\s*[:=]\s*\S+/gi;
  const bearer = /\bBearer\s+\S+/gi;
  const knownToken = /\b(?:sk-[A-Za-z0-9_-]+|ghp_[A-Za-z0-9]+|github_pat_[A-Za-z0-9_]+|AKIA[A-Z0-9]{16})\b/g;
  const jwt = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g;
  const opaqueSecret = /\b[A-Za-z0-9_+/=-]{32,}\b/g;

  const lines = pane
    .replace(/\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g, "")
    .split(/\r?\n/);
  while (lines.length > 0 && /^\s*$/.test(lines[lines.length - 1])) lines.pop();

  return lines
    .slice(-lineCount)
    // The proxy-reply chrome predicate sees only control-normalized lines,
    // but must run BEFORE redaction. Redaction can replace a status-footer
    // session UUID with [REDACTED], destroying its structural signature.
    .filter(line => !excludeLine?.(line))
    .map(line => line
      .replace(bearer, "Bearer [REDACTED]")
      .replace(secretAssignment, "$1=[REDACTED]")
      .replace(knownToken, "[REDACTED]")
      .replace(jwt, "[REDACTED]")
      .replace(opaqueSecret, "[REDACTED]")
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "")
      .slice(0, 200));
}

/**
 * Distill a pane capture into text worth relaying as a proxy reply.
 *
 * Used when the MCP server died and the turn ended with no reply: the agent's
 * final answer exists only on screen. Everything up to and including the last
 * line of the inbound message we pasted is cut (the reply starts after it),
 * lines with no letters or digits are dropped (borders, separators, spinners,
 * bare prompts), and UI chrome is dropped by a backend-specific per-line
 * filter when available (or a legacy single-line ready pattern). Whole-pane
 * readiness regexes cannot identify individual prompt/footer lines. Returns
 * null when what remains is trivial — a proxy message must carry an answer,
 * not chrome. Secrets are redacted by sanitizePaneTail, same as stuck diagnostics.
 */
export function extractProxyReplyText(pane: string, opts: {
  inboundMarker?: string;
  readyPattern?: RegExp | null;
  isChromeLine?: (line: string) => boolean;
  maxLines?: number;
  maxChars?: number;
} = {}): string | null {
  const lines = sanitizePaneTail(pane, opts.maxLines ?? 40, opts.isChromeLine);
  const marker = opts.inboundMarker?.trim();
  // Require a distinctive marker: a short one ("ok") would match agent text.
  if (marker && marker.length >= 8) {
    for (let i = lines.length - 1; i >= 0; i--) {
      if (lines[i].includes(marker)) { lines.splice(0, i + 1); break; }
    }
  }
  const ready = opts.readyPattern
    ? new RegExp(opts.readyPattern.source, opts.readyPattern.flags.replace(/[gy]/g, ""))
    : null;
  const kept = lines.filter(line => {
    const t = line.trim();
    if (!t) return true; // keep paragraph breaks; collapsed below
    if (!/[\p{L}\p{N}]/u.test(t)) return false;
    if (ready && ready.test(line)) return false;
    return true;
  });
  const text = kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  // Trivial = nothing an operator could read as an answer.
  const meaningful = text.replace(/[^\p{L}\p{N}]/gu, "");
  if (meaningful.length < 2) return null;
  const maxChars = opts.maxChars ?? 3000;
  // The end of the turn is the answer — when over budget, keep the tail.
  return text.length > maxChars ? text.slice(text.length - maxChars) : text;
}

export interface MalformedClaudeToolCallDetection {
  /** Stable, non-secret fingerprint used to suppress a stale pane fragment. */
  signature: string;
  /** Sanitized reply argument, or null when only a dangling closing tag survived. */
  text: string | null;
}

/**
 * Find the narrow Claude XML failure signature reported in #648.
 *
 * This intentionally runs only at the daemon's busy→idle edge (the caller
 * enforces that) and only scans output after the current inbound marker. A
 * partial tool call while Claude is still streaming is therefore never acted
 * on. The extracted argument goes through the same credential redaction as the
 * dead-MCP pane proxy before it can leave the host.
 */
export function detectMalformedClaudeToolCall(pane: string, opts: {
  inboundMarker?: string;
  maxLines?: number;
  maxChars?: number;
} = {}): MalformedClaudeToolCallDetection | null {
  let clean = pane
    .replace(/\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g, "")
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "");
  const marker = opts.inboundMarker?.trim();
  if (marker) {
    const markerAt = clean.lastIndexOf(marker);
    if (markerAt >= 0) clean = clean.slice(markerAt + marker.length);
  }
  const lines = clean.split(/\r?\n/).slice(-(opts.maxLines ?? 120));
  const tail = lines.join("\n");
  const closingTags = [...tail.matchAll(/<\/(?:parameter|invoke|function_calls)>/gi)];
  if (closingTags.length === 0) return null;

  const parameterOpen = /<parameter\b[^>]*\bname\s*=\s*["']text["'][^>]*>/gi;
  const parameterOpens = [...tail.matchAll(parameterOpen)];
  const open = parameterOpens.at(-1);
  if (!open || open.index === undefined) {
    // Base stale suppression on the XML artifact itself, not unrelated pane
    // redraws appended after it. The occurrence counts still distinguish a
    // genuinely new identical malformed call while both remain visible.
    const signature = createHash("sha256")
      .update(`0:${closingTags.length}:${closingTags.map(tag => tag[0].toLowerCase()).join(":")}`)
      .digest("hex");
    return { signature, text: null };
  }

  const contentAt = open.index + open[0].length;
  const closeAt = tail.slice(contentAt).search(/<\/parameter>/i);
  if (closeAt < 0) {
    const signature = createHash("sha256")
      .update(`${parameterOpens.length}:${closingTags.length}:${open[0]}`)
      .digest("hex");
    return { signature, text: null };
  }
  const fragment = tail.slice(contentAt, contentAt + closeAt);
  // Fingerprint only the malformed XML artifact; never put its contents in logs.
  const signature = createHash("sha256")
    .update(`${parameterOpens.length}:${closingTags.length}:${open[0]}${fragment}</parameter>`)
    .digest("hex");
  let text = sanitizePaneTail(fragment, opts.maxLines ?? 120)
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (text.replace(/[^\p{L}\p{N}]/gu, "").length < 2) return { signature, text: null };
  const maxChars = opts.maxChars ?? 12_000;
  if (text.length > maxChars) text = text.slice(0, maxChars);
  return { signature, text };
}

export type InteractivePromptKind = "sudo_password" | "password" | "confirmation" | "press_enter";

export interface InteractivePromptDetection {
  kind: InteractivePromptKind;
  prompt: string;
}

const INTERACTIVE_PROMPT_PATTERNS: ReadonlyArray<{
  kind: InteractivePromptKind;
  pattern: RegExp;
}> = [
  { kind: "sudo_password", pattern: /^\s*\[sudo\]\s+password\s+for\s+[^:\n]+:\s*$/im },
  // macOS sudo and several package installers use this exact no-echo prompt.
  // Tail-only + stability gating is what makes the otherwise-generic word safe.
  { kind: "password", pattern: /^\s*(?:Password|Passphrase):\s*$/im },
  { kind: "confirmation", pattern: /^[^\n]{0,180}(?:\([Yy]\/[Nn]\)|\[[Yy]\/[Nn]\]|\((?:yes|no)\/(?:yes|no)\))\s*:?\s*$/im },
  { kind: "confirmation", pattern: /^\s*Are you sure[^\n]{0,160}\((?:yes\/no)(?:\/\[[^\]]+\])?\)\??\s*$/im },
  { kind: "press_enter", pattern: /^\s*(?:Please\s+)?Press (?:the )?Enter(?: key)?(?: to [^\n]{0,120})?[.:…]?\s*$/im },
];

/**
 * Detect terminal prompts that require a human, but only after the pane tail is
 * unchanged and no control-mode output has arrived for the full grace period.
 * This prevents prose such as "the installer asks [Y/n]" from notifying while
 * an agent is still writing it.
 */
export class InteractivePromptDetector {
  private signature: string | null = null;
  private stableSince = 0;
  private lastOutputAt = 0;
  private notifiedSignature: string | null = null;

  constructor(private readonly stableMs = 10_000) {}

  /** Recognition is persistent; observe() separately deduplicates notifications. */
  match(pane: string): InteractivePromptDetection | null {
    const tailText = sanitizePaneTail(pane, 5).join("\n");
    for (const candidate of INTERACTIVE_PROMPT_PATTERNS) {
      const match = tailText.match(candidate.pattern);
      if (match) return { kind: candidate.kind, prompt: match[0].trim().slice(0, 200) };
    }
    return null;
  }

  observe(pane: string, now = Date.now(), outputAt = 0): InteractivePromptDetection | null {
    const tail = sanitizePaneTail(pane, 5);
    const tailText = tail.join("\n");
    const matched = this.match(pane);

    if (!matched) {
      this.reset();
      this.lastOutputAt = outputAt;
      return null;
    }

    const signature = `${matched.kind}:${tailText}`;
    const outputMoved = outputAt > this.lastOutputAt;
    if (signature !== this.signature || outputMoved) {
      this.signature = signature;
      this.stableSince = now;
      this.lastOutputAt = outputAt;
      if (signature !== this.notifiedSignature) this.notifiedSignature = null;
      return null;
    }
    this.lastOutputAt = outputAt;
    if (this.notifiedSignature === signature || now - this.stableSince < this.stableMs) return null;
    this.notifiedSignature = signature;
    return matched;
  }

  reset(): void {
    this.signature = null;
    this.stableSince = 0;
    this.notifiedSignature = null;
  }
}

export interface BlockingProcessDetection {
  activity: string;
  evidence: string;
  blockedForMs: number;
}

const BLOCKING_PROCESS_PATTERNS: ReadonlyArray<RegExp> = [
  // kubectl port-forward (including a backgrounded child whose inherited
  // stdout keeps the parent shell tool open).
  /^\s*(?:Forwarding from\s+(?:127\.0\.0\.1|localhost|\[::1\]):\d+\s+->\s+\d+|Handling connection for\s+\d+)\s*$/im,
  // Common development servers. Keep these line-shaped and require an address
  // or port so prose such as "the server is running" does not arm the detector.
  /^\s*(?:(?:INFO:\s*)?Uvicorn running on|Serving HTTP on|Listening on|Server (?:is )?(?:listening|running) (?:at|on)|Application startup complete[^\n]*(?:port|https?:\/\/))[^\n]*(?:https?:\/\/|\b(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::\]|port)\b)[^\n]*$/im,
];

/**
 * Detect a foreground shell tool which has become a long-lived server.
 *
 * Unlike the generic pane-stuck clock, this clock deliberately survives new
 * output: access logs and `Handling connection` lines are exactly why a
 * foreground server can remain blocked forever without ever looking silent.
 * Once a server marker is seen, the still-running tool identity is the stable
 * signal; the marker may scroll out of the 32-row pane.
 */
export class BlockingProcessDetector {
  private activity: string | null = null;
  private evidence: string | null = null;
  private detectedAt = 0;
  private notified = false;

  constructor(private readonly graceMs = DEFAULT_BLOCKING_PROCESS_GRACE_MS) {}

  observe(pane: string, activity: string | null, now = Date.now()): BlockingProcessDetection | null {
    const shellActivity = activity && /^(?:shell|bash|exec_command|terminal|command)(?::|$)/i.test(activity);
    if (!shellActivity) {
      this.reset();
      return null;
    }

    if (activity !== this.activity) {
      this.reset();
      this.activity = activity;
    }

    if (!this.evidence) {
      const tail = sanitizePaneTail(pane, 40).join("\n");
      for (const pattern of BLOCKING_PROCESS_PATTERNS) {
        const match = tail.match(pattern);
        if (!match) continue;
        this.evidence = match[0].trim().slice(0, 200);
        this.detectedAt = now;
        break;
      }
    }

    if (!this.evidence || this.notified || now - this.detectedAt < this.graceMs) return null;
    this.notified = true;
    return {
      activity,
      evidence: this.evidence,
      blockedForMs: now - this.detectedAt,
    };
  }

  reset(): void {
    this.activity = null;
    this.evidence = null;
    this.detectedAt = 0;
    this.notified = false;
  }
}

/** Response types the fleet sends back for tool calls the daemon forwarded. */
const FLEET_RESPONSE_TYPES = new Set([
  "fleet_schedule_response", "fleet_outbound_response", "fleet_decision_response", "fleet_task_response",
  "fleet_display_name_response", "fleet_description_response", "fleet_persona_emoji_response", "fleet_web_theme_response",
]);

/** M-3660: the Hub question a pane is answering as its own turn. `restored`: taken up again after a daemon restart. */
interface HubAnswerTurn { answerOnly?: boolean; correlationId: string; contactLimit: boolean; sawWorking: boolean; restored: boolean; failed?: boolean; startedAt?: number }
/** null: no record (no turn). "unknown": a record that cannot be read or makes no sense — a turn may be running. */
function readHubAnswerTurn(file: string): HubAnswerTurn | null | "unknown" {
  let text: string;
  try { text = readFileSync(file, "utf8"); }
  catch (err) { return (err as NodeJS.ErrnoException).code === "ENOENT" ? null : "unknown"; }
  try {
    const r = JSON.parse(text) as { correlationId?: unknown; contactLimit?: unknown; answerOnly?: unknown };
    if (!r || typeof r.correlationId !== "string" || !/^hub-[A-Za-z0-9-]+$/.test(r.correlationId)) return "unknown";
    return { correlationId: r.correlationId, contactLimit: r.contactLimit !== false, answerOnly: r.answerOnly === true, sawWorking: true, restored: true };
  } catch { return "unknown"; }
}
/**
 * M-3660: a question from the Hub (a representative or room ask) that the agent answers with report_result to agend-hub.
 * It trusts the meta: only the fleet writes fleet_inbound, and from_instance "agend-hub" is its reserved sender — an
 * agent's send_to_instance is stamped with the agent's own name.
 */
export function isHubQuestionMeta(meta: Record<string, string>): boolean {
  return meta.from_instance === HUB_REPORT_TARGET && meta.request_kind === "query" && /^hub-[A-Za-z0-9-]+$/.test(meta.correlation_id ?? "");
}

/** M-4418: the IPC routes that put input into the pane (each numbered by the Fleet for the conclusion fence's drain proof). */
export const INPUT_ROUTES = new Set(["fleet_inbound", "raw_paste", "steer", "btw", "fleet_schedule_trigger"]);
export class Daemon extends EventEmitter {
  /** #1314: fleet-directory fallbacks already reported to the topic (once per daemon, per field and path). */
  private readonly promptFileFallbackNoticed = new Set<string>();
  /** Identity of this live Daemon object; changes on object stop/restart. */
  readonly bootId = randomUUID();
  private deliveryOutbox?: DaemonDeliveryPort;
  private logger: Logger;
  private tmuxSessionName: string;
  private tmux: Pane | null = null;
  private ipcServer: IpcServer | null = null;
  private messageBus: MessageBus;
  private transcriptMonitor: TranscriptMonitor | null = null;
  private roomModelMonitor: TranscriptMonitor | null = null;
  /** #1218: the transcript this instance's monitor follows now (the Log tab reads it on demand; nothing runs for it here). */
  logTranscriptPath(): string | null { return this.transcriptMonitor?.currentPath() ?? null; }
  /** Optional read-only child lane: only a current owned tmux launch, never stopped/native/cwd discovery. */
  subagentSource(): SubagentSource | null {
    const backend = this.config.backend ?? "claude-code", path = this.logTranscriptPath();
    if (this.nativePaneLifecycle || (backend !== "claude-code" && backend !== "codex") || !path || !this.tmux || this.processStatus !== "running"
      || this.spawning || this.runtimeMonitorsFrozen) return null;
    const cwd = this.config.working_directory || process.cwd();
    const match = /([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\.jsonl$/i.exec(path);
    if (!match || (backend === "claude-code" && basename(path) !== match[1] + ".jsonl")) return null;
    return { backend, path, sessionId: match[1], cwd,
      root: backend === "claude-code" ? join(this.claudeConfigDir(), "projects", claudeProjectKey(cwd)) : join(codexMetadataHomes(this.instanceDir).sharedHome, "sessions"),
      owner: JSON.stringify(this.getInteractionSnapshot().owner) };
  }

  /** #1218 (kiro): the launch this daemon's backend last built, for the Log's reason only (kiro-log-gate.ts). */
  logLaunch(): KiroLogLaunch | null { return this.backend?.logLaunch?.() ?? null; }
  async kiroMigrationIdle(): Promise<boolean> {
    const tmux = this.tmux, owner = this.interactionOwner();
    if (!tmux || this.spawning || this.runtimeMonitorsFrozen || this.processStatus !== "running") return false;
    const pane = await tmux.capturePane(2000).catch(() => null);
    return pane !== null && tmux === this.tmux && sameInteractionOwner(owner, this.interactionOwner())
      && this.processStatus === "running" && !this.spawning && !this.runtimeMonitorsFrozen && this.paneAuthoritativelyIdle(pane);
  }
  /** One read-only migration observation. Never types into a pane or selects a picker. */
  async kiroMigrationObservation(): Promise<{ sessionId: string; model: string; transcript: string } | null> {
    const tmux = this.tmux, owner = this.interactionOwner(), backend = this.backend;
    if (!tmux || backend?.binaryName !== "kiro-cli" || this.processStatus !== "running" || this.spawning || this.runtimeMonitorsFrozen) return null;
    const pane = await tmux.capturePane(2000).catch(() => null);
    if (pane === null || tmux !== this.tmux || !sameInteractionOwner(owner, this.interactionOwner())
      || this.processStatus !== "running" || this.spawning || this.runtimeMonitorsFrozen || !this.paneAuthoritativelyIdle(pane)
      || backend.readSteerComposer?.(pane) !== "idle") return null;
    const launch = backend.transcriptLaunch?.(), path = this.logTranscriptPath();
    // Agent switching is separately disabled for saved-agent resumes; it is not an observation API.
    const model = readActiveKiroModel(pane);
    return launch?.engine === "v2" && launch.sessionId && model && path ? { sessionId: launch.sessionId, model, transcript: path } : null;
  }
  private guardian: ContextGuardian | null = null;
  private adapter: ChannelAdapter | null = null;
  private requestContextAdmission?: RequestContextAdmissionPort;
  /** Input fencing may attach to a legacy owner; it does not bind C or reinterpret an existing turn. */
  setRequestContextAdmission(port: RequestContextAdmissionPort): void {
    if (this.requestContextAdmission && this.requestContextAdmission !== port) throw Error("Request-context admission owner differs");
    this.requestContextAdmission = port;
  }
  readonly requestContextPendingWork = new RequestContextPendingWork();
  private pendingIpcRequests = new Map<string, (msg: Record<string, unknown>) => void>();
  /**
   * Daemon-global request sequence. MCP request ids are only process-local:
   * Claude can have more than one MCP child connected to the same daemon and
   * each starts at 1, so using requestId alone lets one caller steal another's
   * response.
   */
  private fleetRequestSeq = 0;
  // Track chatId/threadId from inbound messages for automatic outbound routing
  private lastChatId: string | undefined;
  private lastThreadId: string | undefined;
  private lastAdapterId: string | undefined;
  // Pending ack: react 🫡 on first transcript activity after receiving a message
  private pendingAckMessage: { chatId: string; messageId: string } | null = null;
  /** Last activity published to the fleet manager; null when nothing is running. */
  private currentActivity: string | null = null;
  // Session identity: map IPC socket → sessionName (from mcp_ready)
  private socketSessionNames = new Map<import("node:net").Socket, string>();
  /** pid each connected MCP server announced in mcp_ready (or pong); keyed like socketSessionNames. */
  private socketPids = new Map<import("node:net").Socket, number>();
  private mcpPingSeq = 0;
  private mcpPingWaiters = new Map<number, (ok: boolean) => void>();
  // Crash recovery is fleet-owned; all daemon objects share the coordinators
  // injected by FleetManager below.
  private healthCheckTimer: ReturnType<typeof setTimeout> | null = null;
  private crashCount = 0;
  private cliOomObservation: { identity: CliOomIdentity; key: string; owner: InteractionOwner; tmux: Pane } | null = null;
  private consecutiveOoms: SessionOomCount | null = null;
  private collateralOomRecovery = false;
  private unclearOomStopped = false;
  private sessionOomStopUnpersisted = false;

  private assertSessionOomAdmission(): void {
    if (this.sessionOomStopUnpersisted) throw new SessionOomStoppedError(false,
      { blocked: true, record: null, revision: null, confirmedOom: true });
    assertNoSessionOomStop(this.instanceDir);
  }

  isSessionOomStopped(): boolean {
    return this.sessionOomStopUnpersisted || readSessionOomStop(this.instanceDir).blocked;
  }

  isUnclearOomStopped(): boolean {
    return this.unclearOomStopped && this.healthCheckPaused && this.processStatus === "crashed";
  }

  private stopUnclearOom(exitCode?: number): void {
    this.unclearOomStopped = true;
    this.healthCheckPaused = true;
    this.emitSupervisionEnded(t("inst.oom_unclear_stopped"), t("inst.session_oom_remedy"), exitCode, "oom_unclear");
  }

  private oomSessionKey(): string | null {
    // Claude's per-instance statusline owns its ID. Other current getters
    // either return null or select by cwd (Muse/Grok): those are not proof
    // of this pane's session and must not trigger this destructive decision.
    if ((this.config.backend ?? "claude-code") !== "claude-code") return null;
    const session = this.backend?.getSessionId?.();
    return typeof session === "string" && session.trim() && session.length <= 512
      ? JSON.stringify([this.config.backend ?? "claude-code", session.trim()]) : null;
  }

  private lastCrashAt = 0;
  private lastSpawnAt = 0;
  private crashTimestamps: number[] = [];
  private healthCheckPaused = false;
  private lastHealthErrorNotifyAt = 0;
  /** CLI pane availability, independent from the daemon process and tri-state. */
  private processStatus: "running" | "crashed" | "stopped" = "running";
  private spawning = false;
  /**
   * Resolves when the in-flight spawn finishes; null when none is running.
   *
   * `spawning` alone can only be polled. Delivery needs to *wait*, and a boolean
   * poll would either busy-loop or race the flag being cleared.
   */
  private spawnSettled: Promise<void> | null = null;
  private resolveSpawnSettled: (() => void) | null = null;
  private spawnDepth = 0;
  /** Monotonic identity for nested beginSpawn/endSpawn lifecycles. */
  private spawnGeneration = 0;
  /**
   * Keeps passive startup-transient checks alive through the first positively
   * submitted post-spawn message.  Without this tail, a transient painted just
   * after the startup scan can still swallow that message's Enter.
   */
  private inputTransientGuardGeneration: number | null = null;
  /**
   * The spawn whose passive transients are over, independently of the
   * startup-proof tail above. A transient screen can be quoted verbatim by the
   * transcript (a cropped quote of the resume screen is byte-identical to the
   * real one), so the pane alone must not be able to hold input. AgEnD's own
   * launch state retires the check, per launch attempt: a launch that cannot show one, the real
   * transient seen and then gone, or a "transient" that never changed for
   * INPUT_TRANSIENT_STALL_MS. (The first submitted message retires the whole
   * guard, as before.)
   */
  private inputTransientRetiredAttempt: number | null = null;
  /** The launch attempt in which a passive transient was actually observed on screen. */
  private inputTransientSeenAttempt: number | null = null;
  /**
   * One per command actually launched. A spawn can launch more than once
   * (spawnClaudeWindow retries a failed resume without a new beginSpawn), and
   * each launch paints its own transient, so retirement is per attempt.
   */
  private launchAttempt = 0;
  private skipResume = false;
  /**
   * #1209: whether THIS boot was asked to skip resume by a crash-loop
   * (crash-state.json). Captured at boot before spawnClaudeWindow resets
   * skipResume — the #1209 gate reads this, never the resettable flag.
   */
  private bootSkippedResume = false;
  private recoveryCrashLoopFresh = false;
  private recoveryFreshChoice = false;
  /** The current boot found a crash-loop marker and is attempting resume rather than going fresh immediately. */
  private bootCrashLoopResume = false;
  private startupAborted = false;
  /** First time the current on-screen blocking dialog was seen (0 = none); drives the parked report. */
  private dialogParkedSince = 0;
  /** Identity of that dialog: its pattern, not its description (two tables may describe one screen differently). */
  private dialogParkedKey: string | null = null;
  /**
   * #2893: the held dialog whose heldReason was last logged. Its own state, not the parked clock's: the delivery probe
   * starts that clock too, and must not use up the one log line. Cleared with the hold, so a later hold logs again.
   */
  private heldReasonLoggedKey: string | null = null;
  private dialogParkedInteractionEpisode: number | null = null;
  private dialogParkedReported = false;
  /**
   * #2897: a "needs a human" notice is out for a dialog, and what it lives with: "parked" — the parked clock (retired when
   * that dialog leaves the pane or another replaces it); "answer" — an answer episode of a dialog the parked clock does
   * not track (a non-blocking one, whose scans pass no blocking dialog): retired when that episode ends.
   */
  private parkedNoticeOut: "parked" | "answer" | null = null;
  /** #2675: the card on screen that a person can answer from the chat — what it asks, since when, and whether it was posted. */
  private remoteCardShown: { identity: string; since: number; posted: boolean } | null = null;
  /** #2675: when (performance.now, taken before its capture) the newest read the card tracker used was started. */
  private remoteCardReadAt = -Infinity;
  /** #2675: an answer from the chat is being keyed in (one at a time). */
  private remoteCardAnswering = false;
  /**
   * #1691: the prompt at the bottom of the pane that no backend table knows — its block, since when (performance.now)
   * it has been unchanged, and whether that has lasted UNRECOGNISED_PROMPT_STABLE_MS. Updated by the runtime scan.
   */
  private unrecognisedPrompt: {
    block: string; shape: PromptShape; since: number; active: boolean; reportedElsewhere: boolean;
    /** The whole screen the minute is counted on: any motion anywhere (a spinner, a timer, a footer) restarts it. */
    screen: string;
    /** The launch the evidence belongs to: a respawn, a new launch fence or frozen monitors void it (#1695 review). */
    owner: InteractionOwner;
  } | null = null;
  /**
   * #1691: when (performance.now) the newest pane read that decided the evidence above was taken — a scan or a fresh
   * read, confirming, restarting or ending it. A read taken before it finishes late and says nothing about now: it may
   * neither clear, restart nor confirm (#1695 r4).
   */
  private unrecognisedPromptReadAt = -Infinity;
  /**
   * #1691: the catch-all for that prompt, as a hold-only runtime dialog — so the delivery hold, awaiting_input, the
   * Needs-you item and the single parked report are the existing ones. Never answered (hold-only, no keys).
   */
  private readonly unrecognisedPromptDialog: RuntimeDialog = {
    pattern: /(?!)unrecognised-prompt-1691/,
    keys: [],
    description: "a prompt AgEnD does not recognise",
    holdOnly: true,
    isActive: (pane: string) => this.unrecognisedPromptActive(pane),
    requestIdentity: () => this.unrecognisedPrompt?.block ?? null,
    // #2910 D4: a numbered prompt no table knows (Claude's Edit / Write / MCP tool permission menus among them) is put to
    // a web-only fleet's dashboard as its own options; still never answered by the scanner.
    remoteCard: (pane: string) => {
      const backend = this.config.backend ?? "claude-code";
      return selectionCard(pane, Object.hasOwn(BACKEND_LABELS, backend) ? BACKEND_LABELS[backend]! : "CLI");
    },
  };
  /**
   * #1690: AgEnD's own runtime `/model` in flight — from the moment its paste went in until its "Switch model?" dialog
   * (if any) is answered. Every delivery is held meanwhile: the dialog's default cursor is Yes, a stray Enter confirms it.
   */
  private ownSwitch: { id: string; kind: "model"; requested: string } | null = null;
  /**
   * The runtime dialog the monitor is answering, and how many of its answers in a row did nothing (the dialog was
   * still on screen right after the keys). Not the on-screen duration: a burst of FRESH prompts, each answered, has a
   * dialog on screen at every poll and ignores nothing.
   */
  private dialogAnswers: { key: string; ignored: number; reported: boolean; screen: string; lastAnswerAt: number } | null = null;
  /**
   * The last error occurrence handed to the lifecycle: what an action that needs the screen it was seen on (a
   * `nudge_continue` arming) reads back, with the spawn / monitors it was seen under.
   */
  private lastErrorEpisode: { key: string; pattern: RegExp; pane: string; spawn: number; fence: number } | null = null;
  /**
   * An armed "tell the agent to keep going" (Codex model at capacity). One per episode; the monitor owns it: every poll
   * cancels it when anything changed, and it fires at most once. The due time is on the monotonic clock.
   */
  /**
   * How many occurrences of each `nudge_continue` (or `historyUntilLiveComposer`) pattern were already on screen when this spawn first showed a live
   * composer (null until then): resumed scrollback, i.e. HISTORY. An occurrence is a new episode only beyond that — a
   * resumed session whose scrollback holds an old capacity line must not be told to "keep going" for it (#949).
   */
  private nudgeBaselines: Map<string, number> | null = null;
  private capacityNudge: {
    pane: string; pattern: RegExp; spawn: number; fence: number; epoch: number; dueAt: number;
    episode: NonNullable<Daemon["lastErrorEpisode"]>; promiseTarget: string | null;
  } | null = null;
  /** Current stdin-owning runtime dialog, independent from execution state. */
  private inputBlockedDialogKey: string | null = null;
  private readonly interactionObservation = new InteractionObservation();
  private interactionConfirmationTimer: ReturnType<typeof setTimeout> | null = null;
  private interactionOutputRevision = 0;
  private interactionObservedOutputRevision = 0;
  private interactionCaptureSerial = 0;
  private interactionDialogKey: string | null = null;
  /** Since when (monotonic) the `answeredByAgend` dialog now on screen has been withheld from the interaction state. */
  private agendAnswerGrace: { key: string; since: number } | null = null;
  private acceptedInstanceSnapshot: InstanceStateSnapshot | null = null;
  /**
   * M-4268: the safety notice owed to the agent after AgEnD answered No for it. It stays owed until it is pasted (or may have
   * been): a newer prompt or a delivered message does not settle it, as the agent would otherwise believe the person refused.
   */
  private pendingDialogNotice: {
    text: string;
    label: string;
    dialog: string;
    /** Monotonic time of the No, for the age logged when the notice waits. */
    answeredMono: number;
    /** M-4270: each reason a scan could not deliver is logged once per notice, not every 5 s. */
    loggedReasons: Set<string>;
    current: () => boolean;
  } | null = null;
  /** Generation/signature fence for safety dialogs while their screen is still visible. */
  private autoResolvedDialogKey: string | null = null;
  private autoResolvedDialogGeneration = 0;
  /** RuntimeDialog.retrySafe: the sends made to the visible dialog of that key, in this spawn (monotonic time of the last). */
  private retrySafeSends: { key: string; spawn: number; count: number; lastMono: number } | null = null;
  /** Per-launch safety phases survive startup handoff, redraws and failed/uncertain key ACKs. */
  private launchDialogClaims: { spawn: number; attempt: number; keys: Set<string> } | null = null;
  /**
   * (#1103) Proof that THIS spawn's Codex went onto Luna Reserve: AgEnD saw (and
   * answered) the usage-limit menu that codex shows when it switches itself to
   * the reserve. `count` is how many usage-limit lines the pane held at that
   * moment; only occurrences up to it are the text of the incident we already
   * handled. A later, larger count is a NEW hit (the reserve ran out too).
   * Keyed by spawn generation, so a respawn starts without any proof.
   */
  private codexReserveAck: { generation: number; count: number } | null = null;
  private backgroundSessionRecoveryAttempted = false;
  /** Whether the last spawn started a fresh session (not resumed). */
  isNewSession = false;
  // Context rotation quality tracking
  private rotationStartedAt = 0;
  private preRotationContextPct = 0;
  private hangDetector: HangDetector | null = null;
  private instanceState: InstanceState = "idle";
  private instanceStateMachine: PaneStateMachine | null = null;
  private pendingWork = new PendingWorkTracker();
  /** Fallback safety sweep used only when no shared tmux control client exists. */
  private instanceStateMonitorTimer: ReturnType<typeof setInterval> | null = null;
  private instanceStateIdleTimer: ReturnType<typeof setTimeout> | null = null;
  private instanceStateOutputProbeTimer: ReturnType<typeof setTimeout> | null = null;
  /** Consecutive structural idle captures for a noisy, periodically-redrawing
   * pane.  Two are required before a working -> idle transition. */
  private instanceStatePeriodicIdleConfirmations = 0;
  /** #2770 (ii): the latest capture showed a layout that repaints while idle (CliBackend.periodicRedrawFrom). */
  private periodicRedrawLayout = false;
  /** When output last scheduled a look for that layout (monotonic ms), so a busy pane is not captured on every chunk. */
  private periodicLayoutLookAt = -Infinity;
  /** Recent execution-state edge times, for the flap log limiter (#1116). */
  private stateEdgeTimes: number[] = [];
  private stateEdgesNotLogged = 0;
  private stateEdgeSummaryAt = 0;
  /** #978: last unrecognised-but-empty-composer capture and since when it has been unchanged. */
  private unknownLayoutPaneKey: string | null = null;
  private unknownLayoutStableSince = 0;
  private unknownLayoutWarned = false;
  private instanceStateStuckTimer: ReturnType<typeof setTimeout> | null = null;
  private instanceStateOutputListener: ((event: PaneOutputEvent) => void) | null = null;
  private instanceStateOutputEventName: PaneOutputEventName | null = null;
  private instanceStateSafetyListener: (() => void) | null = null;
  private instanceStateLastOutputAt = 0;
  private instanceStateIdleDebounceMs = DEFAULT_STATE_IDLE_DEBOUNCE_MS;
  private instanceStateStuckTimeoutMs = DEFAULT_STUCK_TIMEOUT_MS;
  private instanceStateReadyPattern: RegExp | null = null;
  /**
   * #1241 P2-2: an execution snapshot was suppressed by a blocking dialog.
   * When the block lifts, the silence since counts as a fresh interval.
   */
  private sawBlockedInput = false;
  private instanceStateBusyPattern: RegExp | null = null;
  private instanceStateMonitorActive = false;
  private sessionCheckpointWarningEmitted = false;
  private statePollInFlight = false;
  // One generation-scoped source of truth for human-turn reply completion.
  // It also supplies the older dead-MCP/malformed-call recovery paths, so those
  // paths cannot disagree about whether the turn already spoke to the channel.
  private turnReplyGuard = new TurnReplyGuard();
  /** #4657: the input the current turn answers, for a Test Room scene lease (scene-turns.ts). */
  private readonly sceneTurns = new SceneTurnTracker();
  private hubContactAdmissions?: Map<string, { body: string; admit: () => Promise<() => boolean> }>;
  registerHubContactAdmission(cid: string, body: string, admit: () => Promise<() => boolean>): void {
    const admissions = this.hubContactAdmissions ??= new Map();
    if (admissions.has(cid) || admissions.size >= 32) throw Error("Hub contact admission unavailable");
    const spawn = this.spawnGeneration, fence = this.launchFenceEpoch, epoch = this.deliveryEpoch;
    const current = () => !this.deliveryWritesStopping && !this.runtimeMonitorsFrozen && this.spawnGeneration === spawn
      && this.launchFenceEpoch === fence && this.isDeliveryEpochCurrent(epoch);
    admissions.set(cid, { body, admit: async () => {
      if (!current()) throw Error("Hub contact input is stale");
      const durable = await admit();
      return () => current() && durable();
    } });
  }
  releaseHubContactAdmission(cid: string): void { this.hubContactAdmissions?.delete(cid); }
  private _hubReplyInputs?: HubReplyInputs;
  private get hubReplyInputs():HubReplyInputs {return this._hubReplyInputs??=new HubReplyInputs(()=>JSON.stringify([this.bootId,this.spawnGeneration,this.launchFenceEpoch,this.deliveryEpoch]));}
  /** Same-process accepted Hub delivery owner only; never dispatched as a tool or metadata command. */
  registerHubReplyInput(id:string,accepted:import("./request-hub-context.js").HubRequestSnapshotV1,cid:string,body:string,questionBeginning:string):void {
    if(accepted.destination.agent!==this.name)throw Error("Hub reply destination changed");
    this.hubReplyInputs.register(id,accepted,cid,body,questionBeginning);
  }
  releaseHubReplyInput(id:string):void {this.hubReplyInputs.release(id);}
  hubReplyTarget(snapshot:RequestContextTurnSnapshot):Readonly<TurnReplyTarget>|null {return this.hubReplyInputs.targetForContext(snapshot);}
  /** Capture the exact obligation before awaiting the Hub's answer ACK. */
  captureHubReplyCompletion(cid:string,recordsAttempt=true):((outcome:import("./hub-report-target.js").HubReportOutcome)=>void)|null {
    const route=this.hubReplyInputs.routeForCid(cid);if(!route)return null;
    if(recordsAttempt)this.hubReplyInputs.attempt(route);
    const turn=this.turnReplyGuard.snapshot();
    const attempt=turn?.target.hubRoute?.binding===route.binding?this.turnReplyGuard.beginToolAttempt(recordsAttempt,recordsAttempt):null;
    return outcome=>{if(this.hubReplyInputs.current(route)){
      const confirmed=outcome.ok&&outcome.confirmed?.messageId===route.messageId&&outcome.confirmed.correlationId===route.correlationId;
      if(confirmed){this.hubReplyInputs.attempt(route);this.hubReplyInputs.confirm(route);}else if(!outcome.ok&&recordsAttempt)this.hubReplyInputs.fail(route);
      if(attempt&&(confirmed||!outcome.ok&&recordsAttempt))this.turnReplyGuard.settleToolAttempt(confirmed?{...attempt,reply:true,completionAction:true}:attempt,confirmed);
    }};
  }

  /** #1510: turn boundaries from the CLI's transcript, for a backend whose guard reads its turn end there. */
  private transcriptTurns = new TranscriptTurnLedger();
  /** #1641: when this launch's transcript monitor last read anything (a turn boundary, a tool, assistant text); performance.now(). */
  private transcriptActivityAt = 0;
  /** #1641: the launch and composer a stuck pane's idle evidence is about, and since when (performance.now()); see recoverStuck. */
  private stuckRecoveryKey: string | null = null;
  private stuckRecoverySince = 0;
  /** #1510: since when (monotonic) this generation has been held as running in the transcript. */
  private transcriptRunningSince: { generation: number; at: number } | null = null;
  /** Prevent a visible stale XML fragment from being recovered on later turns. */
  private lastMalformedToolCallSignature: string | undefined;
  private proxyReplySeq = 0;
  /**
   * #1241: an idle edge that has not yet proven the turn ended. Armed instead
   * of recovering immediately; a steady idle snapshot past confirmAt promotes
   * it to a real recovery, while a delivered reply, cancel, or newly observed
   * work dissolves it. Scoped to one guard generation. Split clock domains
   * (R3): edgeAt is wall-clock (compared only against lastBusyAt, also wall —
   * event ordering, never a deadline), while confirmAt is monotonic
   * (performance.now, same domain as the setTimeout firing the deadline), so
   * a wall jump can neither shorten nor stretch the window.
   */
  private replyGuardIdleConfirm: { generation: number; edgeAt: number; confirmAt: number } | null = null;
  /**
   * #1241 P3: the confirmation window's own wake-up. Monitor ticks may be up
   * to 60 s apart, so without this the real delay could approach two windows.
   * At the deadline a fresh, fenced capture re-observes the pane instead.
   */
  private replyGuardConfirmTimer: ReturnType<typeof setTimeout> | null = null;

  /** #1241: dissolve a pending confirmation and its deadline, if any. */
  private clearReplyGuardConfirm(): void {
    this.replyGuardIdleConfirm = null;
    if (this.replyGuardConfirmTimer) {
      clearTimeout(this.replyGuardConfirmTimer);
      this.replyGuardConfirmTimer = null;
    }
  }

  /** #1241: arm a confirmation window with its own deadline capture. */
  private armReplyGuardConfirm(generation: number): void {
    this.clearReplyGuardConfirm();
    this.replyGuardIdleConfirm = {
      generation,
      edgeAt: Date.now(),
      confirmAt: performance.now() + REPLY_GUARD_IDLE_CONFIRM_MS,
    };
    this.replyGuardConfirmTimer = setTimeout(() => {
      this.replyGuardConfirmTimer = null;
      this.fireReplyGuardConfirm();
    }, REPLY_GUARD_IDLE_CONFIRM_MS);
  }

  /**
   * #1241 P3: the window elapsed with no verdict from monitor ticks — drive
   * one fresh observation. Generation-fenced twice: a stale record returns
   * before capturing, and the resulting snapshot still flows through the
   * normal confirmed evaluation. When the capture cannot run (paused, frozen,
   * spawning), the record stays and the next monitor tick promotes instead.
   */
  private fireReplyGuardConfirm(): void {
    const pending = this.replyGuardIdleConfirm;
    if (!pending) return;
    const turn = this.turnReplyGuard.snapshot();
    if (!turn || turn.generation !== pending.generation || turn.phase !== "awaiting") {
      this.clearReplyGuardConfirm();
      return;
    }
    void this.captureAndEvaluateInstanceState("reply_guard_confirm", this.instanceStateLastOutputAt);
  }
  private autoPauseController: AutoPauseController;
  private pauseRequested = false;
  /**
   * Sticky "pause as soon as possible" (auth failure). Unlike pauseRequested —
   * which the state monitor clears whenever the pane is not idle — this survives
   * busy/stuck states, because an auth error fires mid-turn and a plain pause()
   * would silently no-op exactly when we most need to stop feeding the CLI.
   */
  private pausePending = false;
  /**
   * #1044: pause on the idle edge only if the auth error is still on screen.
   * Set when nothing could vouch for the hit — the backend has no token-free
   * auth check (muse), or it could not answer. A real expired session prints
   * its failure at the end of the turn it broke, so it is still at the bottom
   * when that turn ends; a phrase the pattern caught mid-turn has scrolled on
   * by then. Recovery cannot decide this: an expired session is back at its
   * prompt after every failed turn, which is what "recovered" means.
   */
  private pauseReconfirmAuth = false;
  /**
   * An auth failure was detected and nothing has resolved it yet.
   *
   * Separate from `pausePending` because it must outlive it: the deferred pause
   * clears `pausePending` as soon as it fires, but if that pause is refused the
   * instance is still auth-broken and must not resume raising alarms.
   */
  private authFailureUnresolved = false;
  private unavailableCodexModel: { model: string; since: number; generation: number } | null = null;

  codexModelIssue(): { model: string; since: number } | null {
    const issue = this.unavailableCodexModel;
    return issue && issue.generation === this.spawnGeneration ? { model: issue.model, since: issue.since } : null;
  }

  /** A process-local login failure cannot be repaired by a valid auth file or idle chrome. */
  private refusedClaudeSession: { generation: number; session: string; since: number } | null = null;

  claudeSessionIssue(): { since: number } | null {
    const hold = this.refusedClaudeSession;
    return hold && hold.generation === this.spawnGeneration ? { since: hold.since } : null;
  }

  /**
   * M-4293: Claude recorded that this CLI's sign-in ended (`error: "authentication_failed"`, 2.1.340: "Login reached its
   * time limit · Please run /login"): its own record, not pane text. The CLI holds its login in memory, so only a new CLI
   * (the restart after a sign-in) or an answer from the model (a /login in its own pane) ends it. While it holds,
   * deliveries wait (authFailureUnresolved), and Needs you offers Connect account even where no pause can land (General).
   */
  private claudeSignInLost: { generation: number; since: number } | null = null;

  claudeSignInLostIssue(): { since: number } | null {
    const hold = this.claudeSignInLost;
    return hold && hold.generation === this.spawnGeneration ? { since: hold.since } : null;
  }

  /**
   * M-4293: the last message AgEnD submitted to an idle Claude CLI of this spawn that no output has answered yet: what a
   * sign-in record right after it swallowed. Kept as AgEnD wrote it (never read back from the transcript).
   */
  private lastIdleSubmission: {
    generation: number; at: number; marker: string; content: string; wire: string; meta: Record<string, string>;
    /** A redelivery's own record (its id and count), and when the message first arrived. */
    redeliveryOf?: string; redeliveries: number; firstAt: number;
    /** The record a sign-in failure made of it, if one did. */
    heldAs?: string;
  } | null = null;

  /** M-4293: a redelivery after sign-in older than this is not sent again; it is marked not delivered. */
  static readonly SIGNIN_HELD_MAX_AGE_MS = 24 * 60 * 60_000;
  /** M-4293: a sign-in failure recorded this long after a submission is not that submission's. */
  static readonly SIGNIN_SWALLOW_WINDOW_MS = 5 * 60_000;
  /** M-4293: while the hold lasts, kept messages are checked this often for the 24-hour limit. */
  static readonly SIGNIN_HELD_SWEEP_MS = 10 * 60_000;
  private signInHeldSweep: ReturnType<typeof setInterval> | null = null;

  private staleAuth: { generation: number; since: number } | null = null;
  /** One login-screen auth report per spawn — the screen persists across polls. */
  private loginScreenReported = false;
  /** #2795: the auth pattern match the token-free check is still to judge; it arms nothing until confirmAuthFailure(). */
  private unverifiedAuthMatch: { key: string; at: number; gate: boolean } | null = null;
  /**
   * While the lifecycle is still starting this daemon, `pty_error` has no
   * listener and `InstanceLifecycle.daemons` has no entry — so an incident the
   * startup scan raises (sign-in screen, fatal modal) would be dropped on the
   * floor while its dedupe flag stays set forever. Held here, then re-emitted by
   * releaseStartupIncidents() once the handlers and the registry are in place.
   */
  private holdingStartupIncidents = false;
  private heldStartupIncidents: unknown[][] = [];
  /** A fatal startup screen (see StartupDialog.fatal) was already reported this run. */
  private fatalStartupReported = false;
  /**
   * The CLI is parked on a fatal startup screen and every pane write must be
   * refused. This is deliberately separate from the pause that the reported
   * pty_error triggers: the pause is applied by an async handler, and a queued
   * delivery would race it into the modal (where paste+Enter can confirm
   * "Exit and fix manually"). Set synchronously at dialog-match time; cleared
   * when a startup scan reaches a real ready prompt, or on wake().
   */
  private fatalStartupBlocked = false;
  /** #3441: one repair budget survives every automatic spawn on this daemon. */
  private modelMinimumRepairUsed = false;
  private modelMinimumFlight: Promise<void> | null = null;
  private modelMinimumBlocked = false;
  private modelMinimumUpdateNotified = false;
  private cliRepairSessionId: string | undefined;
  /** model_error seen mid-turn: notify only if it survives to the idle screen. */
  private pendingModelErrorKey: string | null = null;
  /** Optional per-instance localhost relay used to observe Muse usage events. */
  private museUsageRelay: MuseUsageRelay | null = null;
  /** Set after an in-run relay failure so subsequent Muse respawns go direct. */
  private museRelayFallback = false;
  private museRelayFallbackInFlight: Promise<void> | null = null;
  /**
   * Let the next pause() proceed from a stuck pane. Set only for the auth-deferred
   * pause — see the pausePending consumption site for why waiting for idle there
   * is waiting forever.
   */
  private pauseAllowStuck = false;
  private pauseWakeState: "active" | "pausing" | "paused" | "waking" = "active";
  private pauseWakeTransition: Promise<void> | null = null;
  /** Includes a pause's pane admission, before it publishes pausing. */
  private pauseAdmissions = new Set<Promise<void>>();
  // Model failover: override model on next spawn when rate-limited
  private modelOverride: string | undefined;
  private launchSelection?: { model?: string };
  launchedModel(): string | undefined {
    return this.launchSelection ? this.launchSelection.model : this.config.model;
  }
  private claudeModelObserver: ClaudeModelObserver | null = null;
  private modelObservationBound = false;
  modelObservation(): ModelObservation | null { return this.modelObservationBound ? this.claudeModelObserver?.snapshot() ?? null : null; }
  // Context rotation v3: ring buffers for daemon-side snapshot
  private recentUserMessages: Array<{ text: string; ts: string }> = [];
  private recentEvents: RotationSnapshotEvent[] = [];
  private recentToolActivity: string[] = [];
  private snapshotConsumed = false;
  /** Orders inbound channel messages against each other (queue-depth accounting
   *  and ⏳/👀/✅ reactions live here). It does NOT cover the other writers that
   *  reach the pane — {@link paneWriteLock} does. */
  private pasteLock: Promise<void> = Promise.resolve();
  /**
   * Fleet cancellation epoch. Queue entries retain the epoch they arrived with;
   * advancing it invalidates only work received before the cancel, never a new
   * user message which arrives immediately afterwards.
   */
  private deliveryEpoch = 0;
  /** Mutual exclusion for *every* write into the pane, whichever subsystem it
   *  comes from. See PaneWriteLock for why interleaving is destructive. */
  private readonly paneWriteLock = new PaneWriteLock();
  private deliveryWritesStopping = false;
  /** #829: the latest pastes, by spawn generation (see ownedInputDraft). */
  private recentPastes: Array<{ generation: number; text: string }> = [];
  /** #1633: the one-time "what's new for you" notice, pasted before the next real delivery; recorded once pasted. */
  private pendingWhatsNew: { notice: string; ids: string[]; version: string } | null = null;
  private pasteQueueDepth = 0;
  /** #2770: a person's messages a cancel dropped before they reached the CLI, told together (noteCancelledHuman). */
  /** #3030: people's messages a CLI never took (or that a restart left unverifiable), told once per batch. */
  private unsettledHandoffs: { "not-taken": Array<{ chatId: string; messageId: string; threadId?: string }>; unverifiable: Array<{ chatId: string; messageId: string; threadId?: string }> } = { "not-taken": [], unverifiable: [] };
  private unsettledHandoffsTimer: ReturnType<typeof setTimeout> | null = null;
  /** #3030: since when (monotonic) the CLI has been idle without a break; null while it is not. */
  private instanceIdleSinceMono: number | null = null;
  private queuedHandoffStore: QueuedHandoffStore | null = null;
  private cancelledHumans: Array<{ chatId: string; messageId: string; threadId?: string }> = [];
  private cancelledHumansTimer: ReturnType<typeof setTimeout> | null = null;
  private firstDeliveryDelay = new FirstDeliveryDelay();
  /** Orders /steer pastes against each other. Deliberately NOT pasteLock:
   *  a steer must not queue behind the normal deliveries it exists to
   *  overtake. Pane-level exclusion still comes from paneWriteLock inside
   *  deliverMessage, so a steer and a normal delivery can never interleave
   *  their PTY writes — the steer just doesn't wait for idle. */
  private steerLock: Promise<void> = Promise.resolve();
  /** Tool lines shown in the channel processing bubble for the current turn. */
  private readonly turnProgress = new ProgressAccumulator();
  private lastProgressBroadcast = "";
  private progressBroadcastTimer: ReturnType<typeof setTimeout> | null = null;
  private lastProgressBroadcastAt = 0;
  // PTY error pattern monitoring
  private errorMonitorTimer: ReturnType<typeof setInterval> | null = null;
  private quitWatchTimer: ReturnType<typeof setTimeout> | null = null;
  private quitWatchToken: object | null = null;
  private readonly interactivePromptDetector = new InteractivePromptDetector();
  private readonly blockingProcessDetector = new BlockingProcessDetector();
  /** Same 5-min gate the error monitor uses, so a dead MCP server alerts once. */
  private static readonly MCP_PING_TIMEOUT_MS = 2_000;
  private static readonly MCP_DEATH_COOLDOWN_MS = 5 * 60_000;
  private lastMcpDeathNotifiedAt = 0;
  private mcpDeathNotifiedForPid: number | null = null;
  /**
   * How long after the CLI finished starting its fleet MCP server may take to
   * show up before "it never connected" is an incident. Servers connect within
   * seconds of the prompt (kiro loads MCP after it, claude/codex around it);
   * 90s leaves room for a slow npx/node cold start on a loaded host.
   */
  private static readonly FLEET_MCP_STARTUP_GRACE_MS = 90_000;
  /** spawnGeneration in which a server for this instance was last seen serving. */
  private mcpServedGeneration = -1;
  /** spawnGeneration whose "fleet MCP never connected" incident was reported. */
  private mcpNeverConnectedReportedGeneration = -1;
  /**
   * Ceiling on how long a dead MCP server waits for an idle window before the
   * auto-restart fires anyway. A toolless instance cannot reply or report, so
   * whatever a very long turn produces is stranded until the restart happens —
   * past this point interrupting the turn costs less than staying mute.
   */
  private static readonly MCP_RESTART_MAX_WAIT_MS = 30 * 60_000;
  /**
   * How long the revival restart waits, at the point of firing, for a
   * CLI-respawned MCP server to announce itself.
   *
   * Codex <0.146 tears down and recreates ALL MCP connections on an auth/config
   * change — healthy ones included — so the daemon sees the old pid die while
   * the CLI is fine and a replacement is seconds away. Module load measured
   * ~0.36s, so 2s is roughly 5x headroom without making a genuine loss wait.
   */
  private static readonly MCP_REPLACEMENT_GRACE_MS = 2_000;
  /**
   * Sticky "restart to revive the MCP server as soon as the pane idles" — same
   * shape as pausePending, because the death is usually detected mid-turn when
   * an immediate restart would destroy in-flight work. Cleared when the server
   * turns up alive again (operator restarted, CLI reconnected) before we fire.
   */
  /** Consecutive health ticks a failed `list-windows` may defer crash recovery before it counts as "gone" (#1127). */
  private static readonly WINDOW_QUERY_FAILURE_TICKS = 2;
  private windowQueryFailureTicks = 0;
    private mcpRestartPending = false;
  private mcpRestartStaleTimer: ReturnType<typeof setTimeout> | null = null;
  private mcpRestartCooldownTimer: ReturnType<typeof setTimeout> | null = null;
  /** In-flight replacement grace; also the guard against three triggers stacking. */
  private mcpRestartGraceTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * Which trigger the in-flight grace will commit under.
   *
   * The single-timer guard would otherwise SWALLOW a stale_timeout that lands
   * during an idle-gated grace — and because the stale timer is one-shot and
   * already cleared itself, the 30-minute backstop would be gone for good on an
   * instance that never idles, which is the exact case it exists for.
   */
  private mcpRestartGraceTrigger: "already_idle" | "idle_edge" | "stale_timeout" | null = null;
  /**
   * A dead-MCP sighting held back once, pending a possible replacement.
   *
   * Deliberately NOT the same field as `mcpDeathNotifiedForPid`: deferring must
   * not consume the once-per-pid budget, or a suspicion that turns out to be a
   * real loss could never be reported at all.
   */
  private mcpDeathDeferredForPid: number | null = null;
  /** Prevent in-flight monitor callbacks from re-arming after a pause. */
  private runtimeMonitorsFrozen = false;
  /**
   * Bumped by every stop / pause / startup abort (they all freeze the monitors). A launch that has to
   * await something before it touches the pane (a backend's `prepareLaunch`) remembers the value it
   * started under and gives up if it moved: a stopped instance must not get a window, a config or a
   * token from a launch that was already in the air. A wake that STARTS after the freeze is unaffected.
   */
  private launchFenceEpoch = 0;
  private errorWaitingForRecovery = false; // true = error detected, waiting for ready pattern
  private errorDetectedAt = 0;
  private errorRecoveryDeadlineAt = 0;
  private activeErrorPatternKey: string | null = null;

  /** Whether this instance is in an abnormal error state (auto-pause is normal). */
  get isErrorState(): boolean {
    return this.errorWaitingForRecovery || (this.healthCheckPaused && !this.isPaused) || this.stormWindow?.isActive() === true;
  }
  /**
   * #2327: which of isErrorState's conditions holds, so a warning names the one actually observed. A CLI no longer
   * supervised outranks a tmux recovery, which outranks a detected error pattern — one match is enough for that last
   * one, so it proves neither a pause nor a repetition.
   */
  get errorStateCause(): "unsupervised" | "tmux_recovering" | "error_detected" | null {
    if (this.healthCheckPaused && !this.isPaused) return "unsupervised";
    if (this.stormWindow?.isActive() === true) return "tmux_recovering";
    if (this.errorWaitingForRecovery) return "error_detected";
    return null;
  }
  get isPaused(): boolean { return this.pauseWakeState !== "active"; }
  /** Current CLI process state for status surfaces and recovery commands. */
  getProcessStatus(): "running" | "crashed" | "stopped" {
    return this.processStatus;
  }
  get lastPausedAt(): number | null { return this.autoPauseController.lastPausedAt; }
  private getPauseWakeState(): typeof this.pauseWakeState { return this.pauseWakeState; }

  /**
   * Codex can show an exhausted-account notice while the user is switching to
   * a reserve account. Once the live composer and Context footer are back, the
   * notice is scrollback, not a reason to pause and send /quit.
   */
  private isCodexLivePaneSnapshot(pane: string): boolean {
    if (this.backend?.binaryName !== "codex") return false;
    try {
      if (this.backend.isDeliveryInputReadyPane?.(pane) !== true) return false;
      const busy = this.backend.getBusyPattern?.();
      if (busy) {
        busy.lastIndex = 0;
        if (busy.test(pane)) return false;
      }
      const ready = this.backend.getReadyPattern();
      ready.lastIndex = 0;
      return ready.test(pane);
    } catch {
      return false;
    }
  }

  /** The Codex "usage limit reached" pause pattern (the only one the reserve proof applies to). */
  private static isCodexUsageLimitPause(ep: ErrorPattern): boolean {
    return ep.type === "quota" && ep.action === "pause" && ep.message.startsWith("Codex usage limit reached");
  }

  private static countPatternMatches(pattern: RegExp, text: string): number {
    const flags = pattern.flags.includes("g") ? pattern.flags : pattern.flags + "g";
    return (text.match(new RegExp(pattern.source, flags)) || []).length;
  }

  /**
   * Record that the Luna Reserve menu is (or was just) on screen, for the
   * usage-limit decision in evaluateErrorPatterns. Called wherever a dialog is
   * matched, before any key is sent.
   */
  private noteCodexReserveDialog(dialog: RuntimeDialog, pane: string): void {
    if (dialog.autoResolutionKey !== "codex-usage-limit-luna-reserve" || this.backend?.binaryName !== "codex") return;
    const ep = this.backend.getErrorPatterns?.().find(candidate => Daemon.isCodexUsageLimitPause(candidate));
    const count = ep ? Daemon.countPatternMatches(ep.pattern, pane) : 0;
    this.codexReserveAck = { generation: this.spawnGeneration, count };
    this.logger.info({ backend: "codex", evidence: "reserve-menu-seen", usageLimitLines: count },
      "codex usage-limit: the Luna Reserve menu was seen — usage-limit text up to this count is stale");
  }

  /** Re-check the current pane after an async quota probe before pausing it. */
  async isCodexLivePane(): Promise<boolean> {
    if (this.backend?.binaryName !== "codex" || !this.tmux) return false;
    try {
      return this.isCodexLivePaneSnapshot(await this.tmux.capturePane());
    } catch {
      return false;
    }
  }

  /** Whether this instance is in a crash loop (3+ consecutive crashes). */
  get isCrashLoop(): boolean {
    return this.crashCount >= 3;
  }
  /** The most recent error type detected by the error monitor (e.g. "rate_limit", "auth_error"). */
  get lastErrorType(): string | null {
    return this.lastDetectedErrorType;
  }
  private lastFailoverAt = 0; // cooldown: prevent repeated failover triggers
  private static FAILOVER_COOLDOWN_MS = 5 * 60_000; // 5 minutes
  private lastErrorNotifiedAt = new Map<string, number>(); // per-pattern cooldown for all actions
  private static ERROR_COOLDOWN_MS = 5 * 60_000;
  private static ERROR_RECOVERY_TIMEOUT_MS = 5 * 60_000;

  // Count-based dedup: per error pattern, the number of occurrences already
  // accounted for. A scan counts occurrences across the WHOLE pane; count > this
  // baseline means a NEW error appeared. On recovery we absorb the current count
  // (not reset to 0) so the just-handled error doesn't re-trigger, while a later
  // new error still pushes the count higher. If occurrences scroll out of the
  // capture buffer the count drops — we lower the baseline so a re-occurrence
  // still registers as new (prevents the old hash-dedup's permanent suppression).
  private lastErrorCount = new Map<string, number>();
  // A lifecycle-provided count is a lower bound while a restarted Codex pane is
  // still booting. Its new tmux window starts empty before resume restores the
  // old transcript, so pre-ready scans must not lower this seeded baseline.
  private seededErrorCountBaselines = new Map<string, number>();
  private nativeQuotaReplayTaken = false;
  private quotaReplay: { spawn: number; fence: number; attempt: number; messages: readonly string[]; current(): boolean } | null = null;

  private paneQuotaPatterns(): ErrorPattern[] {
    if (!["codex", "grok"].includes(this.backend?.binaryName ?? "")) return [];
    const patterns = this.backend?.getErrorPatterns?.() ?? [];
    return this.backend?.binaryName === "codex" ? patterns.filter(ep => Daemon.isCodexUsageLimitPause(ep) || ep.type === "stale_auth") : patterns.filter(ep => ep.type === "quota");
  }

  private async prepareQuotaReplayHistory(reuseWindow: boolean): Promise<void> {
    this.quotaReplay = null;
    const backend = this.backend, owner = this.tmux, window = owner?.getWindowId?.();
    const spawn = this.spawnGeneration, fence = this.launchFenceEpoch, attempt = this.launchAttempt;
    const current = () => backend === this.backend && owner === this.tmux && window === owner?.getWindowId?.()
      && spawn === this.spawnGeneration && fence === this.launchFenceEpoch && attempt === this.launchAttempt;
    const replay = backend?.quotaReplayHistory?.();
    if (replay) this.quotaReplay = { ...replay, spawn, fence, attempt };
    // A Grok wake keeps its exited pane. The replacement's first ready pane is not history proof.
    if (reuseWindow && backend?.resumesPreservedQuotaHistory?.()) {
      let oldPane: string;
      try { oldPane = await owner!.capturePane(); } catch { return; }
      this.startupAdmission?.();
      if (!current()) return;
      const patterns = this.paneQuotaPatterns();
      // A quota frame can span several wrapped rows. Keep the complete rows
      // each actual match covered, rather than testing the rows independently.
      // Exact spans dedupe overlapping rules without collapsing repeated hits.
      const spans = new Map<string, string>();
      for (const ep of patterns) {
        const flags = ep.pattern.flags.includes("g") ? ep.pattern.flags : ep.pattern.flags + "g";
        for (const match of oldPane.matchAll(new RegExp(ep.pattern.source, flags))) {
          const start = oldPane.lastIndexOf("\n", match.index) + 1;
          const newline = oldPane.indexOf("\n", match.index + match[0].length);
          const end = newline < 0 ? oldPane.length : newline;
          spans.set(`${start}:${end}`, oldPane.slice(start, end));
        }
      }
      const messages = [...spans.values()];
      this.quotaReplay = { messages, current: () => true, spawn, fence, attempt };
    }
  }

  /** Before admission, this launch may absorb ONLY rows positively known before its resume. */
  private takeQuotaReplayBaseline(pane: string): void {
    // Native captures carry only a runner-frozen pre-launch proof, revalidated with this capture's owner and seq.
    const native = !this.nativeQuotaReplayTaken ? this.nativePaneLifecycle?.quotaReplayHistory?.() : null;
    if (this.nativePaneLifecycle) this.nativeQuotaReplayTaken = true;
    const history = this.quotaReplay ?? (native ? { ...native, spawn: this.spawnGeneration, fence: this.launchFenceEpoch, attempt: this.launchAttempt } : null);
    if (!history) return;
    this.quotaReplay = null;
    if (history.spawn !== this.spawnGeneration || history.fence !== this.launchFenceEpoch || history.attempt !== this.launchAttempt || !history.current()) return;
    const patterns = this.paneQuotaPatterns();
    // Grok's old quota frame can also contain a 401. That same proven frame
    // must not arm the auth gate after its quota was absorbed as history.
    if (this.backend?.binaryName === "grok") {
      patterns.push(...(this.backend.getErrorPatterns?.() ?? []).filter(ep => ep.type === "auth_error"));
    }
    for (const ep of patterns) {
      const count = Math.min(Daemon.countOccurrences(ep.pattern, pane), quotaHistoryCount(pane, ep.pattern, history.messages));
      if (!count) continue;
      const key = Daemon.errorPatternKey(ep);
      this.lastErrorCount.set(key, Math.max(this.lastErrorCount.get(key) ?? 0, count));
      this.logger.debug({ backend: this.backend?.binaryName, count, evidence: "before-resume" }, "Quota rows restored from history — not a new incident");
    }
  }

  // Submission makes captured rows history even when no monitor reported them yet. Keep this acknowledged input's
  // marker as well: a new error can replace an old row in the viewport without increasing the total match count.
  private quotaInput: { history: NonNullable<PaneEvidence["quotaHistory"]>; reported: Map<string, number> } | null = null;
  private commitPreInputQuotaHistory(evidence: PaneEvidence | null): void {
    const history = evidence?.quotaHistory;
    if (!history || history.spawn !== this.spawnGeneration || history.fence !== this.launchFenceEpoch || history.attempt !== this.launchAttempt
      || history.tmux !== this.tmux || history.window !== this.tmux?.getWindowId?.() || this.deliveryWritesStopping) return;
    for (const row of history.counts) this.lastErrorCount.set(row.key, row.count);
    this.quotaInput = history.marker && history.occurrences === 0 ? { history, reported: new Map() } : null;
  }

  private quotaOccurrencesAfterInput(pane: string, ep: ErrorPattern): { input: NonNullable<Daemon["quotaInput"]>; count: number } | null {
    if (!(this.backend?.binaryName === "codex" && (Daemon.isCodexUsageLimitPause(ep) || ep.type === "stale_auth")
      || this.backend?.binaryName === "grok" && ep.type === "quota")) return null;
    const input = this.quotaInput, history = input?.history;
    if (!input || !history || history.spawn !== this.spawnGeneration || history.fence !== this.launchFenceEpoch
      || history.attempt !== this.launchAttempt || history.tmux !== this.tmux || history.window !== this.tmux?.getWindowId?.()
      || this.deliveryWritesStopping) return null;
    const suffix = quotaAfterInput(pane, history.marker);
    return suffix === null ? null : { input, count: Daemon.countOccurrences(ep.pattern, suffix) };
  }

  private lastDetectedErrorType: string | null = null;
  /**
   * #2822: Claude's per-model usage limit (`You've reached your <model> limit.`), known only from Claude's own record of
   * the failed call in its transcript (`isApiErrorMessage`, a 429) — never from pane text, which an agent can print. It
   * names no reset time. While it holds it is told once, and the reply guard stays quiet while the transcript's newest
   * event is that error; any later assistant output (of any turn, from a person or not) ends it. The order is Claude's
   * own: a 429 is recorded within a second, often before AgEnD has armed the turn, so no AgEnD-side clock is used.
   */
  private usageLimitHold: { model: string; since: number } | null = null;
  /** Transcript events in Claude's order (prompts, output, every API error): the newest, and the latest limit error. */
  private transcriptEventSeq = 0;
  private usageLimitErrorSeq = 0;
  static readonly MODEL_USAGE_LIMIT = CLAUDE_MODEL_USAGE_LIMIT;

  /** M-3749: the MCP servers missing since a profile switch — Needs you lists them until they are back or dismissed. */
  private mcpMissingState: McpMissing | null = null;
  mcpMissing(): McpMissing | null {
    return this.mcpMissingState ? { ...this.mcpMissingState, names: [...this.mcpMissingState.names] } : null;
  }

  /** M-3749: a person dismissed the missing-MCP list (Needs you → Acknowledge). false: nothing was outstanding. */
  dismissMcpMissing(): boolean {
    dismissClaudeMcpMissing(this.instanceDir);
    if (!this.mcpMissingState) return false;
    this.mcpMissingState = null;
    this.emit("mcp_missing", { name: this.name, missing: null });
    return true;
  }

  /**
   * M-3749: at each Claude launch, the user/local-scope MCP servers it had before a credential-profile switch and does not
   * have now (outstanding until back or dismissed). Never fails a launch; names only, never an entry.
   */
  private checkClaudeMcpServers(backendConfig: CliBackendConfig): void {
    const before = this.mcpMissingState;
    this.mcpMissingState = null;
    if ((this.config.backend ?? "claude-code") === "claude-code") {
      try {
        const profileDir = claudeProfileConfigDir(backendConfig.backendOptions);
        this.mcpMissingState = checkClaudeMcpAtLaunch({ instanceDir: this.instanceDir, configDir: claudeConfigDirFor(profileDir),
          jsonPath: claudeJsonPath(profileDir), workingDirectory: this.config.working_directory });
      } catch (err) {
        this.logger.debug({ err }, "MCP server check at launch skipped");
      }
    }
    if (this.mcpMissingState) this.logger.warn({ missing: this.mcpMissingState.names }, "MCP servers from the previous credential profile are not in this one");
    if (before || this.mcpMissingState) this.emit("mcp_missing", { name: this.name, missing: this.mcpMissing() });
  }

  /** #2822: the usage-limit hold, while it lasts — Needs you lists it. */
  usageHold(): { model: string; since: number } | null {
    return this.usageLimitHold ? { ...this.usageLimitHold } : null;
  }

  /** #2834: Claude's account is out of API credits — its own record; the same pause as the pane pattern it replaces. */
  static readonly CREDIT_BALANCE_LOW = CLAUDE_CREDIT_BALANCE_LOW;
  /** #2834 (#816): Claude's usage-limit auto-continue note, as it records it (`system` / `informational`). */
  static readonly USAGE_LIMIT_PAUSE = CLAUDE_USAGE_LIMIT_PAUSE;

  /** Claude's note that its usage window opened again ("Usage limit reset · continuing automatically"). */
  static readonly USAGE_LIMIT_RESET = /^Usage limit reset\b/i;
  /** Repeats of one usage pause ("reached again" every few minutes) collapse into the first notice for this long. */
  static readonly USAGE_PAUSE_NOTICE_WINDOW_MS = 30 * 60_000;
  /** The usage-pause notice told last: when (monotonic), Claude's words for the reset, and that reset (wall clock). */
  private usagePauseNotice: { at: number; when: string; resetAt: number | null } | null = null;

  /** Coarse status for the representative quota hint; never exports model names or transcript text. */
  quotaPaused(): boolean {
    if (this.usageLimitHold) return true;
    const pause = this.usagePauseNotice;
    return !!pause && (pause.resetAt === null
      ? performance.now() - pause.at < Daemon.USAGE_PAUSE_NOTICE_WINDOW_MS
      : Date.now() < pause.resetAt);
  }

  /** #3186 review: the lifecycle's second opinion dropped the notice (usage has capacity): nothing was told. */
  clearUsagePauseNotice(): void { this.usagePauseNotice = null; }

  /**
   * #2834 (#816): Claude paused itself until its usage window opens — the same notice the screen pattern gave. `at`: when
   * Claude wrote it (its record's timestamp). One notice per pause: a reset time already past is not this pause (an old
   * note), and its repeats ("reached again") within the window — or naming the same reset, until it comes — say nothing
   * more. Claude's own "Usage limit reset" ends it.
   */
  private noteClaudeInformational(text: string, at: number | null = null): void {
    const line = text.trim();
    if (Daemon.USAGE_LIMIT_RESET.test(line)) { this.usagePauseNotice = null; return; }
    const match = Daemon.USAGE_LIMIT_PAUSE.exec(line);
    if (!match) return;
    const when = match[1]!.trim();
    const wallNow = Date.now(), now = performance.now();
    const resetAt = claudeResetInstant(when, at ?? wallNow);
    if (resetAt !== null && resetAt <= wallNow) {
      this.logger.debug({ when, writtenAt: at }, "Claude usage-limit note names a reset already past — an old note, not told");
      return;
    }
    // A pause told earlier is this one while its own reset has not come (unknown: within the window): its repeats —
    // "reached again", or a relative time drifting ("in 3h", "in 2h 55m") — within the window, or naming the same reset.
    // Once its reset has passed, a later note is a new pause even without Claude's "Usage limit reset" (#3186 review).
    const told = this.usagePauseNotice;
    const toldOpen = !!told && (told.resetAt === null || wallNow < told.resetAt);
    if (told && toldOpen && (now - told.at < Daemon.USAGE_PAUSE_NOTICE_WINDOW_MS || (told.when === when && told.resetAt !== null))) {
      this.logger.debug({ when }, "Claude usage-limit note repeats a pause already told — collapsed");
      return;
    }
    this.usagePauseNotice = { at: now, when, resetAt };
    this.emit("pty_error", { name: this.name, type: "quota", action: "notify", verifyQuota: true, skipCooldown: true, skipRecoveryWait: true,
      message: `Claude Code usage limit reached — paused; continuing automatically ${when}`,
      notice: quotaPausedLine("Claude", "usage", claudeResetTime(when)) });
  }

  /**
   * M-4293: an idle submission is about to be written: remembered until output answers it, so a sign-in failure recorded
   * right after it can hold it for the next CLI. Claude Code on a local pane only (the record is judged from its
   * transcript file); anything else forgets the previous one.
   */
  private noteIdleSubmission(backend: string, marker: string | null | undefined, wire: string,
    track: { content: string; meta: Record<string, string>; id?: string; redeliveries?: number }): void {
    if (backend !== "claude-code" || this.nativePaneLifecycle || !marker || !wire.startsWith(marker)) { this.lastIdleSubmission = null; return; }
    const at = Date.now();
    const firstAt = Number(track.meta.signin_held_at);
    this.lastIdleSubmission = {
      generation: this.spawnGeneration, at, marker, content: track.content, wire, meta: track.meta,
      ...(track.id ? { redeliveryOf: track.id } : {}), redeliveries: track.redeliveries ?? 0,
      firstAt: Number.isSafeInteger(firstAt) && firstAt > 0 && firstAt <= at ? firstAt : at,
    };
  }

  /**
   * M-4293: Claude's own record that this CLI's sign-in ended. Holds deliveries for this CLI, and keeps the message it
   * swallowed — the idle submission no output answered — as a hand-off record whose transcript checkpoint is the end of
   * the file now: the next CLI (after the sign-in) reads on from there, finds it not taken, and redelivers it once
   * (#3030's reconciliation). Never read back from the transcript: what is kept is what AgEnD wrote.
   */
  private noteClaudeSignInLost(at: number | null): void {
    if (!this.isClaudeCodeBackend() || this.nativePaneLifecycle || this.deliveryWritesStopping) return;
    const generation = this.spawnGeneration;
    if (at !== null && this.lastSpawnAt > 0 && at < this.lastSpawnAt) return;   // an older CLI's record, read on resume
    this.beginSignInHold("Claude recorded that its sign-in ended — deliveries wait until the account is connected again");
    const idle = this.lastIdleSubmission;
    // The record belongs to that submission: written from 5 s before it (clock skew) to 5 min after it.
    if (!idle || idle.generation !== generation || idle.heldAs
      || (at !== null && (at < idle.at - 5_000 || at > idle.at + Daemon.SIGNIN_SWALLOW_WINDOW_MS))) return;
    const id = this.keepForSignIn(idle, true);
    if (id) idle.heldAs = id;
  }

  /** M-4293: this CLI's hold starts (once per CLI): deliveries wait, Needs you asks to connect the account. */
  private beginSignInHold(why: string): void {
    if (!this.claudeSignInLostIssue()) {
      this.claudeSignInLost = { generation: this.spawnGeneration, since: Date.now() };
      this.logger.warn(why);
      this.emit("signin_lost", { name: this.name, lost: true });
      this.armSignInHeldSweep();
    }
    this.authFailureUnresolved = true;
  }

  /**
   * M-4296: keep-alive's read-only look found this agent's Claude sign-in ended while it sat idle (its CLI has not tried
   * the login yet, so it recorded nothing): the same hold as Claude's own record, so the next message waits instead of
   * being written into a CLI that would drop it. It ends as that one does — a new CLI (the restart after Connect
   * account) or an answer from the model. False when this is not a local Claude Code pane.
   */
  holdForEndedSignIn(): boolean {
    if (!this.isClaudeCodeBackend() || this.nativePaneLifecycle || this.deliveryWritesStopping) return false;
    this.beginSignInHold("Keep-alive found this agent's sign-in ended — deliveries wait until the account is connected again");
    return true;
  }

  /** M-4293: the first message held in this sign-in episode (its person is told once in the topic). */
  private signInHeldTold: number | null = null;

  /**
   * M-4293: keep one message for after the sign-in, as a hand-off record whose transcript checkpoint is the end of the
   * file now (the next CLI reads on from there and finds it not taken), and tell its sender. `swallowed`: the CLI took
   * it and did nothing; otherwise it was held before any write. Returns the record id, or null when none could be kept.
   */
  private keepForSignIn(message: { marker: string; content: string; wire: string; meta: Record<string, string>; redeliveryOf?: string; redeliveries: number; firstAt: number },
    swallowed: boolean): string | null {
    const path = this.transcriptMonitor?.currentPath?.() ?? null;
    if (!path) { this.logger.warn("Could not keep a message for after the sign-in: no transcript file"); return null; }
    let offset: number;
    try { offset = statSync(path).size; }
    catch (err) { this.logger.warn({ err }, "Could not keep a message for after the sign-in: transcript unreadable"); return null; }
    const { signin_held_at: _held, ...meta } = message.meta;
    const entry: QueuedHandoff = {
      id: message.redeliveryOf ?? randomUUID(), marker: message.marker, backend: "claude-code", path, offset,
      content: message.content, meta, wire: message.wire, holder: this.handoffHolder(), createdAt: message.firstAt,
      redeliveries: message.redeliveries, signInHeldAt: message.firstAt,
    };
    try {
      for (const old of this.handoffStore().put(entry)) this.logger.warn({ handoff: old.id, createdAt: old.createdAt }, "Queued hand-off record dropped: too many on record");
    } catch (err) {
      this.logger.warn({ err }, "Could not keep a message for after the sign-in");
      return null;
    }
    this.logger.warn({ handoff: entry.id, swallowed }, "Message kept for after the sign-in; it is sent again once the account is connected");
    const since = this.claudeSignInLost?.since ?? null;
    const first = since !== null && this.signInHeldTold !== since;
    if (first) this.signInHeldTold = since;
    const status = channelStatus(meta);
    this.emit("signin_held", {
      name: this.name, first, swallowed,
      ...(meta.from_instance ? { fromInstance: meta.from_instance } : {}),
      ...(meta.delivery_id ? { deliveryId: meta.delivery_id } : {}),
      ...(status ? { status } : {}),
    });
    return entry.id;
  }

  /**
   * M-4293: the model answered in this same CLI (a /login in its own pane): the sign-in works again. The hold ends, and
   * a message this CLI kept is sent again now (the next CLI would never come for it).
   */
  /**
   * M-4293: the 24-hour promise holds while nobody reconnects: what this CLI kept is checked on a timer, not only when a
   * new CLI or an answer comes. Records a gone CLI left are the next CLI's reconciliation's.
   */
  private armSignInHeldSweep(): void {
    if (this.signInHeldSweep) return;
    this.signInHeldSweep = setInterval(() => this.sweepSignInHeld(), Daemon.SIGNIN_HELD_SWEEP_MS);
    this.signInHeldSweep.unref?.();
  }

  private disarmSignInHeldSweep(): void {
    if (this.signInHeldSweep) { clearInterval(this.signInHeldSweep); this.signInHeldSweep = null; }
  }

  /** M-4293: this CLI's kept messages past 24 hours are marked not delivered (their senders told). */
  private sweepSignInHeld(): void {
    let mine: QueuedHandoff[];
    try { mine = this.handoffStore().list().filter(e => e.signInHeldAt !== undefined && e.holder === this.handoffHolder()); }
    catch (err) { this.logger.warn({ err }, "Could not read the queued hand-off records"); return; }
    for (const entry of mine) if (Date.now() - entry.signInHeldAt! > Daemon.SIGNIN_HELD_MAX_AGE_MS) this.expireSignInHeld(entry, "age");
    if (!this.claudeSignInLostIssue() && !mine.length) this.disarmSignInHeldSweep();
  }

  /**
   * M-4293: a kept message that is not sent again: its delivery (when it had one) moves to not delivered — Needs you
   * lists it and its sender is told — and the record is settled. `age`: past 24 hours; `limit`: sent again too often;
   * `unverifiable`: after the sign-in its transcript could not be read, so sending it could send it twice.
   */
  private expireSignInHeld(entry: QueuedHandoff, why: "age" | "limit" | "unverifiable"): void {
    const deliveryId = entry.meta.delivery_id;
    if (deliveryId) {
      const reason = why === "age" ? "not delivered: the AI account was signed out, and it was not connected again within 24 hours"
        : why === "limit" ? "not delivered: it was sent again after each sign-in, but the AI account was still signed out each time"
          : "not delivered: the AI account was signed out, and after it was connected again AgEnD couldn't tell whether the agent had already seen it, so it wasn't sent again to avoid a duplicate";
      try { this.deliveryOutbox?.markNotDelivered?.(deliveryId, this.name, reason); }
      catch (err) { this.logger.warn({ err, deliveryId }, "Could not mark a kept message not delivered"); }
    }
    this.settleQueuedHandoff(entry, why === "unverifiable" ? "unverifiable" : "not-taken", `signin-held-${why}`);
  }

  private endClaudeSignInLost(): void {
    if (!this.claudeSignInLostIssue()) return;
    this.claudeSignInLost = null;
    if (!this.staleAuthIssue()) this.authFailureUnresolved = false;
    this.logger.info("Claude answered again — its sign-in works; deliveries resume");
    this.emit("signin_lost", { name: this.name, lost: false });
    let mine: QueuedHandoff[];
    try { mine = this.handoffStore().list().filter(e => e.signInHeldAt !== undefined && e.holder === this.handoffHolder()); }
    catch (err) { this.logger.warn({ err }, "Could not read the queued hand-off records"); return; }
    for (const entry of mine) this.redeliverSignInHeld(entry, this.handoffHolder(), this.deliveryEpoch);
  }

  /** M-4293: one kept message, sent again with its note — or, once too old, marked not delivered. */
  private redeliverSignInHeld(entry: QueuedHandoff, holder: string, epoch: number): "redelivered" | "expired" | "skipped" {
    const firstAt = entry.signInHeldAt ?? entry.createdAt;
    if (Date.now() - firstAt > Daemon.SIGNIN_HELD_MAX_AGE_MS) { this.expireSignInHeld(entry, "age"); return "expired"; }
    if (entry.redeliveries >= QUEUED_HANDOFF_MAX_REDELIVERIES) { this.expireSignInHeld(entry, "limit"); return "expired"; }
    const next: QueuedHandoff = { ...entry, holder, redeliveries: entry.redeliveries + 1 };
    try { this.handoffStore().put(next); }
    catch (err) { this.logger.warn({ err, handoff: entry.id }, "Could not update a queued hand-off record; not redelivered now"); return "skipped"; }
    // Never a fresh receipt: the person's receipt was settled by the first write.
    const { human_receipt_id: _r, human_owner_key: _o, human_daemon_owner: _d, human_wire_sha256: _w, ...meta } = entry.meta;
    this.pushChannelMessage(entry.content, { ...meta, handoff_redelivery: entry.id,
      handoff_redeliveries: String(next.redeliveries), handoff_holder: next.holder, signin_held_at: String(firstAt) }, undefined, epoch);
    return "redelivered";
  }

  /** #2822: Claude recorded a failed API call. */
  private noteClaudeApiError(text: string, status: number | null, errorKind: string | null = null, at: number | null = null): void {
    const seq = ++this.transcriptEventSeq;
    if (errorKind === "authentication_failed") { this.noteClaudeSignInLost(at); return; }
    if (errorKind === "billing_error" || (status === 400 && Daemon.CREDIT_BALANCE_LOW.test(text))) {
      this.emit("pty_error", { name: this.name, type: "quota", action: "pause", message: "Insufficient API credits", notice: quotaPausedLine("Claude", "api_credits") });
      return;
    }
    const match = status === 429 ? Daemon.MODEL_USAGE_LIMIT.exec(text.trim()) : null;
    if (!match) return;
    this.usageLimitErrorSeq = seq;
    if (this.usageLimitHold) return;                                   // told already: one notice per hold
    const model = match[1]!.trim();
    this.usageLimitHold = { model, since: Date.now() };
    const message = t("inst.model_usage_limit", model);
    this.logger.warn({ model }, "Usage-limit hold started (reset time unknown)");
    this.emit("usage_hold", { name: this.name, held: true });
    this.emit("pty_error", { name: this.name, type: "quota", action: "notify", message, notice: t("inst.quota_model_hold", model), skipCooldown: true, skipRecoveryWait: true });
  }

  /** #2822: Claude produced output (text or a tool call): the model answers again, so a hold ends. */
  /**
   * M-4293: the model answered in the main conversation (never a sidechain, a subagent or a synthetic record): what AgEnD
   * submitted was taken up, and a sign-in that had ended works again.
   */
  private noteClaudeAnswer(): void {
    this.lastIdleSubmission = null;
    this.endClaudeSignInLost();
  }

  private noteClaudeOutput(): void {
    ++this.transcriptEventSeq;
    if (!this.usageLimitHold) return;
    this.logger.info({ model: this.usageLimitHold.model }, "Usage-limit hold cleared — Claude answered again");
    this.usageLimitHold = null;
    this.emit("usage_hold", { name: this.name, held: false });
  }

  /**
   * #2822: a prompt reached Claude (recorded in its transcript). M-4268: it leaves a pending safety notice owed — a queued
   * message Claude takes the moment the denial interrupts the turn is still no answer to that denial.
   */
  private noteClaudePrompt(_prompt?: ClaudePromptObservation): void {
    ++this.transcriptEventSeq;
  }

  /**
   * #2822: the turn ended on the limit error — the transcript's newest event of any kind. A prompt after it (a new
   * message the error is older than), output after it (the model answered) or another API error after it (a 500, a
   * different 429) means the limit error is not this turn's end.
   */
  private personTurnEndedOnUsageLimit(): boolean {
    return this.usageLimitErrorSeq > 0 && this.usageLimitErrorSeq === this.transcriptEventSeq;
  }

  private static errorPatternKey(ep: ErrorPattern): string {
    return `${ep.type}:${ep.pattern.source}`;
  }

  /** Read the occurrence baseline so a lifecycle-owned restart can carry it forward. */
  /** #2648: kiro only — what a model error on the current launch should do (see kiro-retired-model.ts). */
  kiroModelError(): import("./backend/kiro-retired-model.js").KiroModelErrorVerdict | null {
    const backend = this.backend as { onModelError?: () => import("./backend/kiro-retired-model.js").KiroModelErrorVerdict | null } | undefined;
    return typeof backend?.onModelError === "function" ? backend.onModelError() : null;
  }

  getErrorPatternOccurrenceCount(type: ErrorPattern["type"], pattern: RegExp): number {
    return this.lastErrorCount.get(`${type}:${pattern.source}`) ?? 0;
  }

  /** Seed a replacement daemon with an already-reported pattern count. */
  seedErrorPatternOccurrenceCount(type: ErrorPattern["type"], pattern: RegExp, count: number): void {
    if (!Number.isSafeInteger(count) || count <= 0) return;
    const key = `${type}:${pattern.source}`;
    this.lastErrorCount.set(key, count);
    this.seededErrorCountBaselines.set(key, count);
  }

  /** Start buffering `pty_error` until releaseStartupIncidents(); see holdingStartupIncidents. */
  holdStartupIncidents(): void {
    this.holdingStartupIncidents = true;
  }

  /** Stop buffering and deliver, in order, every `pty_error` raised while the lifecycle was starting us. */
  releaseStartupIncidents(): void {
    this.holdingStartupIncidents = false;
    const held = this.heldStartupIncidents.splice(0);
    for (const args of held) super.emit("pty_error", ...args);
  }

  override emit(event: string | symbol, ...args: unknown[]): boolean {
    if (event === "pty_error" && this.holdingStartupIncidents) {
      this.heldStartupIncidents.push(args);
      return true;
    }
    return super.emit(event, ...args);
  }

  /** Attention remains active for General/busy agents too, until a new launch takes ownership. */
  staleAuthIssue(): { since: number } | null {
    return this.staleAuth?.generation === this.spawnGeneration ? { since: this.staleAuth.since } : null;
  }

  /**
   * Undo an auth suspicion once the backend's token-free probe has said the credentials are fine. Since #2795 a pane
   * pattern match arms nothing before that probe (its pending match is just dropped); what is left to undo is a
   * login-screen report, which arms authFailureUnresolved itself. That state is not inert: it suppresses the
   * stuck/hang notification and holds MCP auto-restart. If some other pattern has armed the recovery gate, that one
   * is still live and stays.
   */
  clearSuspectedAuthFailure(): boolean {
    // M-4293: a probe that reads the credentials file cannot speak for a CLI that holds an ended login in memory.
    if (this.staleAuthIssue() || this.claudeSignInLostIssue()) return false;
    this.unverifiedAuthMatch = null;
    if (!this.authFailureUnresolved && !this.loginScreenReported) return false;
    this.authFailureUnresolved = false;
    this.loginScreenReported = false;
    if (this.lastDetectedErrorType === "auth_error") {
      this.clearErrorRecoveryGate();
      this.lastDetectedErrorType = null;
    }
    this.logger.info("Auth suspicion withdrawn — the token-free probe reports valid credentials");
    return true;
  }

  private armErrorRecoveryGate(key: string, type: string, now: number): void {
    this.errorWaitingForRecovery = true;
    this.errorDetectedAt = now;
    this.errorRecoveryDeadlineAt = now + Daemon.ERROR_RECOVERY_TIMEOUT_MS;
    this.activeErrorPatternKey = key;
    this.lastDetectedErrorType = type;
  }

  /**
   * #2795: the token-free check did not vouch for the credentials behind an auth pattern match. Only now does the
   * match become an auth failure: the state the detector used to arm at match time. Remembered for as long as it is
   * unresolved — an auth-broken CLI cannot finish the turn it is holding, so every other detector would otherwise
   * keep reporting the same dead instance. A login-screen report arms its own state and has no match to confirm.
   */
  confirmAuthFailure(): boolean {
    const match = this.unverifiedAuthMatch;
    if (!match) return false;
    this.unverifiedAuthMatch = null;
    if (match.gate) this.armErrorRecoveryGate(match.key, "auth_error", match.at);
    this.authFailureUnresolved = true;
    return true;
  }

  private clearErrorRecoveryGate(): void {
    this.errorWaitingForRecovery = false;
    this.errorDetectedAt = 0;
    this.errorRecoveryDeadlineAt = 0;
    this.activeErrorPatternKey = null;
  }

  /** Lazy default also preserves bare-prototype diagnostic/test construction. */
  private get paneHost(): PaneHost { return this.paneTransport ?? tmuxPaneHost; }
  private nativePaneLifecycle?: NativePaneLifecycle;
  private nativeFleetBridge?: { current(): boolean; send(message: Record<string, unknown>): void };
  private nativeTranscriptSource?: TranscriptSource;
  usesNativePane(): boolean { return !!this.nativePaneLifecycle; }
  /** M-4350: the agent's own process group (its tmux pane's process); null for a native pane or with no pane. */
  async processGroup(): Promise<number | null> {
    const windowId = this.nativePaneLifecycle ? null : this.tmux?.getWindowId();
    if (!windowId?.trim()) return null;
    const pid = await this.paneHost.getPanePid(this.tmuxSessionName, windowId).catch(() => null);
    return pid && Number.isSafeInteger(pid) && pid > 1 ? pid : null;
  }
  /** cc3ce4fe: the CLI version this pane's launch actually ran, as its helper recorded it (undefined: not known). */
  nativePaneCliVersion(): string | undefined { try { return this.nativePaneLifecycle?.snapshot?.()?.cliVersion; } catch { return undefined; } }
  logNativeInputRefusal(details: import("./pane-port.js").PaneInputDiagnostic): void {
    this.logger.warn({ component: "runtime-pane-host", reason: "expected_seq_changed", ...details }, "Native pane input refused before write");
  }
  logNativeToolFailure(details: import("./runtime-pane-mcp.js").PaneToolFailure): void {
    const turn = this.turnReplyGuard.snapshot();
    this.logger.warn({ ...details, currentMessageId: turn?.target.messageId ?? null,
      guardGeneration: turn?.generation ?? null, guardPhase: turn?.phase ?? null }, "Native pane tool operation failed");
  }
  nativePaneCurrent(): boolean { return this.nativePaneLifecycle?.current() ?? false; }
  nativePaneRequestContextTransportCurrent():boolean{return this.nativePaneLifecycle?.requestContextTransportCurrent?.()===true;}
  private nativeEnterHold: { key: string; since: number; spawn: number; fence: number } | null = null;
  /** Per-launch attention for a native delivery whose bounded input attempts were refused or uncertain, including non-outbox input. */
  nativeDeliveryHold(): { key: string; since: number } | null {
    const hold = this.nativeEnterHold;
    return hold && this.nativePaneLifecycle && !this.deliveryWritesStopping && hold.spawn === this.spawnGeneration && hold.fence === this.launchFenceEpoch
      ? { key: hold.key, since: hold.since } : null;
  }

  nativePaneHasExited():boolean{
    const snapshot=this.nativePaneLifecycle?.snapshot?.();return snapshot?.state==="exited"&&snapshot.instance===this.name&&this.tmux?.getWindowId()===snapshot.paneId;
  }
  /** Positive native exit evidence only, fenced to this exact launch and Daemon owner. */
  nativePaneExitCurrent(snapshot: import("./runtime-pane-protocol.js").RuntimePaneSnapshot, owner: InteractionOwner): boolean {
    const actual=this.nativePaneLifecycle?.snapshot?.();
    return !!actual && actual.state==="exited" && snapshot.state==="exited"
      && sameInteractionOwner(owner,this.interactionOwner()) && !this.runtimeMonitorsFrozen && !this.startupAborted
      && ["hostBootId","paneId","launchId","agentId","instance","sessionId","commandSequence","exitCode"].every(key=>actual[key as keyof typeof actual]===snapshot[key as keyof typeof snapshot])
      && this.tmux?.getWindowId()===snapshot.paneId;
  }

  async reconcileNativeDeliveries(outbox: import("./delivery-outbox.js").DeliveryOutbox, current: () => boolean): Promise<boolean> {
    if (!this.nativePaneLifecycle) return false;
    return reconcileNativePaneTarget(outbox, this.name, this.nativePaneLifecycle, current);
  }


  /** Same-process transport for the owned native daemon; never exposed as a runner RPC. */
  setNativeFleetBridge(bridge: { current(): boolean; send(message: Record<string, unknown>): void }): void {
    if (!this.nativePaneLifecycle || this.nativeFleetBridge?.current()) throw Error("Native Fleet bridge requires one bound pane owner");
    this.nativeFleetBridge = bridge;
  }

  /** Fleet admission and generation checks happen before this synchronous handoff. */
  acceptNativeFleetMessage(message: Record<string, unknown>): boolean {
    if (!this.nativePaneLifecycle || !this.nativeFleetBridge?.current() || this.deliveryWritesStopping || this.runtimeMonitorsFrozen) return false;
    if (typeof message.type === "string" && FLEET_RESPONSE_TYPES.has(message.type)) { this.routeFleetResponse(message); return true; }
    const bridge = this.nativeFleetBridge;
    const current = () => this.nativeFleetBridge === bridge && bridge.current() && !this.deliveryWritesStopping && !this.runtimeMonitorsFrozen;
    return this.handleFleetMessage(message, reply => { if (current()) this.broadcastFleetMessage(reply); }, current);
  }

  private broadcastFleetMessage(message: Record<string, unknown>): void {
    if (this.nativePaneLifecycle) {
      if (this.nativeFleetBridge?.current() && !this.runtimeMonitorsFrozen && !this.deliveryWritesStopping) this.nativeFleetBridge.send(message);
    } else this.ipcServer?.broadcast(message);
  }

  private fleetTransportAvailable(): boolean {
    return this.nativePaneLifecycle ? !!this.nativeFleetBridge?.current() && !this.runtimeMonitorsFrozen : !!this.ipcServer;
  }


  private classicRestriction: ClassicRestrictedPlan | undefined;
  private classicRestrictionFailed = false;
  private classicRestrictionNeedsRestart = false;
  setClassicRestriction(input: ClassicRestrictionInput): void {
    if (this.runtimeIdentity?.kind !== "classic") {
      if (input?.mode === "legacy") return; // The optional adapter also sees existing/default-kind starts.
      throw Error("Classic restriction requires a Classic room");
    }
    try {
      if (!input || !["legacy", "restricted"].includes(input.mode)) throw Error("invalid-policy");
      const next = input.mode === "restricted" ? { roomKey: this.name, policyRevision: input.policyRevision ?? 0,
        publicRead: input.roomTools.publicRead, allowedMcpTools: structuredClone(input.roomTools.allowedMcpTools),
        allowedAgendTools: [...CLASSIC_RESTRICTED_TOOLS] } : undefined;
      // A1's revision also changes for contact grants and approvers. Validate it,
      // but preserve the frozen launch when the native tool policy is unchanged.
      if (next) classicPlanDigest(next);
      const before = this.classicRestriction ? classicPlanDigest({ ...this.classicRestriction, policyRevision: 0 }) : null;
      const after = next ? classicPlanDigest({ ...next, policyRevision: 0 }) : null;
      if (before !== after) {
        invalidateClassicGuard(this.instanceDir);
        if (this.classicRestriction && !next && this.processStatus === "running") this.classicRestrictionNeedsRestart = true;
        this.classicRestriction = next;
      }
      this.classicRestrictionFailed = false;
    } catch {
      this.classicRestrictionFailed = true;
      try { invalidateClassicGuard(this.instanceDir); } catch { /* failed remains visible and refuses the next launch */ }
    }
  }
  private assertClassicRestrictionLaunch(expected: string | null): void {
    const current = this.classicRestriction ? classicPlanDigest(this.classicRestriction) : null;
    if (this.classicRestrictionFailed || current !== expected) throw Error("Restricted room policy changed while CLI launch was being prepared");
  }
  classicNativeGuard(): ContactGuardStatus {
    const backend = this.config.backend ?? this.backend?.binaryName ?? "unknown";
    if (this.classicRestrictionFailed) return classicGuardInventory({ state: "failed", backend, reason: "guard-unavailable" });
    if (!this.classicRestriction) return classicGuardInventory(this.classicRestrictionNeedsRestart
      ? { state: "restart-required", backend, reason: "stale-policy" }
      : { state: "not-covered", backend, reason: "legacy-mode" });
    if (this.nativePaneLifecycle) return classicGuardInventory({ state: "not-covered", backend, reason: "unsupported-platform" });
    const status = this.backend?.classicNativeGuard?.(this.classicRestriction)
      ?? { state: "not-covered" as const, backend, reason: "unsupported-backend" };
    return classicGuardInventory(status.state === "ready" && this.processStatus !== "running"
      ? { state: "restart-required", backend, reason: "not-running" } : status);
  }

  /** Internal local-lifecycle port only. No config, IPC or MCP setter; production stays unbound until cutover. */
  private requestContextLifecycle?: { turns: RequestContextLocalTurns; identity: () => { incarnation: string; workGeneration: string }; newWork?: (reason: "fresh") => void; replyTarget?:(snapshot:RequestContextTurnSnapshot)=>Readonly<TurnReplyTarget>|null; continuation?:(inputId:string|null,recovery?:{inputId:string;parent:RequestContextTurnSnapshot;current:()=>boolean})=>RequestContextContinuation|undefined };
  private requestContextWrite?: { snapshot: RequestContextTurnSnapshot; text: string; at: number; ledger: TranscriptTurnLedger; endAnchor: boolean; unknownEnd?: "interrupt" | "reset" | "capacity" };
  requestContextPolicy?:RequestContextPolicyPort;
  bindRequestContextPolicy(policy:RequestContextPolicyPort):void {if(this.requestContextPolicy||!this.requestContextLifecycle)throw Error("request-context policy requires its owned turn binding");this.requestContextPolicy=policy;}
  private readonly requestContextCalls = new RequestContextReferenceMap<string, RequestContextLocalCall>(call=>call.admission.coverage==="covered"?call.admission.lease.snapshot.context.ref.rootContextId:null,call=>`local-call:${call.id}`);
  private readonly requestContextQueuedWork = new RequestContextReferenceMap<string,{root:string}>(row=>row.root,(_row,id)=>`queued-recovery:${id}`);
  get requestContextQueuedWorkDrainRevision():string{return this.requestContextQueuedWork.revision;}
  requestContextQueuedWorkDrainView(rootId:string){return this.requestContextQueuedWork.view(rootId);}
  private readonly requestContextPendingReplies=new RequestContextPendingReplies();
  private readonly requestContextHumanReplies=new Map<string,{pending:PendingReplyDelivery;accepted:boolean}>();
  private requestContextInterruptedLaunch: string | undefined;
  private requestContextLaunch(): string { return JSON.stringify([this.bootId, this.spawnGeneration, this.nativePaneLifecycle?.snapshot?.()?.launchId ?? null]); }
  /** First local owned hop only. No lookup at a later Fleet receipt may retag this call. */
  private beginRequestContextCall(socket?: import("node:net").Socket): RequestContextLocalCall | undefined {
    if (!this.requestContextLifecycle) return;
    if (this.requestContextCalls.size >= 128) throw Error("Request context call admission backlog");
    const launch = this.requestContextLaunch();
    const snapshot = socket && this.socketSessionNames.get(socket) === this.name ? this.requestContextTurnSnapshot() : null;
    const reason: "interrupted-launch" | "unbound-input" = this.requestContextInterruptedLaunch === launch ? "interrupted-launch" : "unbound-input";
    const admission = snapshot && reason !== "interrupted-launch"
      ? { coverage: "covered" as const, lease: captureRequestContextCall(snapshot, captured => this.requestContextTurnCurrent(captured)) }
      : { coverage: "not-covered" as const, reason };
    const reply=this.requestContextCapturedReply(admission);
    const call: RequestContextLocalCall = Object.freeze({ id: randomUUID(), admission: Object.freeze(admission),
      get replyRoute(){return reply.route();}, waitForReplyRoute:reply.wait,
      current: () => reply.current() && !this.deliveryWritesStopping && this.requestContextLaunch() === launch
        && (admission.coverage !== "covered" || admission.lease.current()) });
    this.requestContextCalls.set(call.id, call); return call;
  }
  /** Capture the scheduling record now; waiting never looks up a newer input. */
  private requestContextCapturedReply(admission:import("./request-context-call.js").RequestContextCallAdmission){
    const snapshot=admission.coverage==="covered"?admission.lease.snapshot:null;
    let deadline=Infinity;
    let route=snapshot?this.captureRequestContextReplyRoute(snapshot):undefined;
    const pending=snapshot&&!route?this.requestContextPendingReplies.capture(snapshot):undefined;
    return {route:()=>route,current:()=>performance.now()<deadline,wait:pending?async(budgetMs:number)=>{
      deadline=Math.min(deadline,performance.now()+budgetMs);
      const confirmed=await pending.wait(budgetMs);
      if(confirmed && snapshot && performance.now()<deadline && admission.coverage==="covered" && admission.lease.current()){
        const checked=this.captureRequestContextReplyRoute(snapshot);
        if(checked && checked.generation===confirmed.generation && requestContextDigest(checked.target)===requestContextDigest(confirmed.target))route=Object.freeze({...checked,current:()=>performance.now()<deadline&&checked.current()});
      }
    }:undefined};
  }
  /** Bind the original call to a delivered target, with the original human admission rechecked at commit. */
  private captureRequestContextReplyRoute(snapshot:RequestContextTurnSnapshot):import("./turn-reply-guard.js").TurnReplyRouteLease|undefined {
    const route=this.turnReplyGuard?.captureReplyRoute(snapshot.token);if(!route)return;
    const current=()=>{
      try{return route.current()&&this.requestContextTurnCurrent(snapshot)
        &&requestContextDigest(this.requestContextLifecycle?.replyTarget?.(snapshot))===requestContextDigest(route.target);}catch{return false;}
    };
    return current()?Object.freeze({...route,current}):undefined;
  }
  /** Internal Fleet accessor, paired with the current daemon/IPC connection; returns original scope or nothing. */
  requestContextCall(callId: string): RequestContextLocalCall | null {
    const call = this.requestContextCalls.get(callId);
    return call?.current() ? call : null;
  }
  requestContextCallsRequired(): boolean { return this.requestContextLifecycle !== undefined; }
  get requestContextCallDrainRevision():string{return this.requestContextCalls.revision;}
  requestContextCallDrainView(rootId:string){return this.requestContextCalls.view(rootId);}
  requestContextTurnDrainView(rootId:string){
    const view=this.requestContextLifecycle?.turns.drainView(rootId);if(!view)return null;
    const write=this.requestContextWrite;
    return {...view,revision:this.requestContextTurnDrainRevision,references:[...view.references,
      ...(write?.unknownEnd && write.snapshot.context.ref.rootContextId===rootId
        ? [`unknown-end:${this.name}:${write.unknownEnd}`] : [])]};
  }
  get requestContextTurnDrainRevision():string{return JSON.stringify([
    this.requestContextLifecycle?.turns.drainRevision??"unavailable",
    this.requestContextWrite?.unknownEnd??null]);}

  private handleOwnedToolCall(message: Record<string, unknown>, socket: import("node:net").Socket): void {
    let call: RequestContextLocalCall | undefined;
    try { call = this.beginRequestContextCall(socket); this.handleToolCall(message, socket, undefined, call); }
    catch {
      if (call) this.requestContextCalls.delete(call.id);
      this.ipcServer?.send(socket, { requestId: message.requestId, result: null, error: "Request context call admission is unavailable" });
    }
  }
  /** New replacement only; an old launch never acquires C by reseeding its counters. */
  seedRequestContextReplacement(previous: { spawnGeneration: number; launchFenceEpoch: number }): void {
    if (this.tmux || this.ipcServer || this.nativePaneLifecycle || this.requestContextLifecycle
      || ![previous.spawnGeneration, previous.launchFenceEpoch].every(n => Number.isSafeInteger(n) && n >= 0 && n < Number.MAX_SAFE_INTEGER)) {
      throw Error("Request-context replacement must be prepared before startup");
    }
    this.spawnGeneration = previous.spawnGeneration + 1;
    this.launchFenceEpoch = previous.launchFenceEpoch + 1;
  }
  /** Read-only first-On inventory. Idle alone is never a legacy-work drain proof. */
  requestContextLaunchObservation() {
    return Object.freeze({ daemonBootId: this.bootId, spawnGeneration: this.spawnGeneration,
      launchFenceEpoch: this.launchFenceEpoch, observation: this.getWorkingStateObservation(),
      pendingCalls: this.requestContextPendingWork.count(this.name), responseWaiters: this.pendingIpcRequests.size,
      paneWriteBusy: this.paneWriteLock.isBusy, queuedInputs: this.pasteQueueDepth,
      transcriptOpen: this.transcriptTurns.openSince() !== null,
      starting: this.spawning, stopping: this.deliveryWritesStopping || this.startupAborted,
      replacementRequired: !this.requestContextLifecycle || this.requestContextInterruptedLaunch === this.requestContextLaunch() });
  }
  /** M-3965: how long the earliest open transcript turn has been quiet (no start, end or transcript activity), or null with none open. */
  requestContextUnconfirmedEndQuietMs(now = performance.now()): number | null {
    const since = this.transcriptTurns.openSince();
    return since === null ? null : now - Math.max(since, this.transcriptActivityAt);
  }
  private requestContextHelper?:RequestContextHelperAdmission;
  private requestContextStartupResources?: {
    pending:number; unknown:boolean;
    windows:Array<{session:string;window:string;pid:number}>;
    ipc:Set<IpcServer>;
    native:Array<{owner:NativePaneLifecycle;identity:string}>;
  };
  /** Candidate-only physical resource receipt, installed before startup. Used even when startup rejects.
   * No stop result, timeout, removed metadata or empty supervisor map proves retirement.
   */
  prepareRequestContextStartupRetirement():{retired():Promise<boolean>}{
    if(this.tmux||this.ipcServer||this.nativePaneLifecycle||this.requestContextStartupResources)throw Error("Request startup retirement must precede launch");
    const resources={pending:0,unknown:false,windows:[] as Array<{session:string;window:string;pid:number}>,ipc:new Set<IpcServer>(),native:[] as Array<{owner:NativePaneLifecycle;identity:string}>};
    this.requestContextStartupResources=resources;
    return Object.freeze({retired:async()=>{
      try{
        if(this.requestContextStartupResources!==resources||!this.startupAborted&&!this.deliveryWritesStopping||this.spawning
          ||resources.pending||resources.unknown||[...resources.ipc].some(ipc=>!ipc.retired()))return false;
        for(const row of resources.native){const snapshot=row.owner.snapshot?.();
          if(!snapshot||snapshot.state!=="exited"||JSON.stringify([snapshot.hostBootId,snapshot.paneId,snapshot.launchId,snapshot.agentId,snapshot.instance])!==row.identity)return false;
        }
        for(const row of resources.windows){
          const windows=await TmuxManager.listWindowsStrict(row.session);
          if(resources.pending||resources.unknown||windows.some(window=>window.id===row.window)||!requestContextProcessGroupGone(row.pid))return false;
        }
        return this.requestContextStartupResources===resources&&!resources.pending&&!resources.unknown&&[...resources.ipc].every(ipc=>ipc.retired());
      }catch{return false;}
    }});
  }
  requestContextHelperReadiness():Readonly<{version:1;generation:string;ready:boolean}>|null {
    if(!this.requestContextLifecycle)return null;
    if(this.nativePaneLifecycle){
      const snapshot=this.nativePaneLifecycle.snapshot?.();if(!snapshot)return null;
      // Output/sequence changes are observations, not a new admitting launch. Bind the actual owner tuple.
      return {version:1,generation:JSON.stringify([this.bootId,this.spawnGeneration,this.launchFenceEpoch,snapshot.hostBootId,snapshot.paneId,snapshot.launchId,snapshot.agentId]),
        ready:snapshot.state==="running"&&this.nativePaneLifecycle.requestContextTransportCurrent?.()===true};
    }
    return this.requestContextHelper?{version:1,generation:`${this.bootId}:${this.requestContextHelper.revision}`,ready:this.requestContextHelper.ready()}:null;
  }
  getRequestContextLaunchSpec():Readonly<{config:InstanceConfig;topicMode:boolean;kind:"fleet-topic"|"classic"}>{
    const kind=this.runtimeIdentity?.kind;
    if(kind!=="classic"&&kind!=="fleet-topic")throw Error("Request launch kind unavailable");
    return Object.freeze({config:this.getConfigSnapshot(),topicMode:this.topicMode,kind});
  }
  /** First-On uses a real bounded pane read, not the cached idle badge; admission must already be fenced. */
  async captureRequestContextIdle(): Promise<RequestContextLaunchIdle | null> {
    const admission = this.requestContextAdmission;
    if (!admission || admission.available()) return null;
    // Capture before waiting for the write lock: a replaced/respawned owner cannot inherit this request.
    const tmux = this.tmux, ipc = this.ipcServer, owner = JSON.stringify(this.interactionOwner());
    const daemonBootId = this.bootId, spawnGeneration = this.spawnGeneration, launchFenceEpoch = this.launchFenceEpoch, deliveryEpoch = this.deliveryEpoch;
    const pendingRevision = this.requestContextPendingWork.revision, turn = this.turnReplyGuard.snapshot();
    return this.paneWriteLock.run(async () => {
      const stable = () => {
        const observed = this.requestContextLaunchObservation(), now = this.turnReplyGuard.snapshot();
        return this.requestContextAdmission === admission && !admission.available()
          && this.tmux === tmux && this.ipcServer === ipc && JSON.stringify(this.interactionOwner()) === owner
          && this.deliveryEpoch === deliveryEpoch && this.requestContextPendingWork.revision === pendingRevision
          && observed.pendingCalls === 0 && observed.responseWaiters === 0 && observed.queuedInputs === 0
          && !observed.transcriptOpen && !observed.starting && !observed.stopping && !this.runtimeMonitorsFrozen
          && observed.observation.processStatus === "running" && observed.observation.executionState === "idle"
          && (!this.backend?.backgroundWorkRunning || observed.observation.backgroundWork !== true)
          && now?.generation === turn?.generation
          && (!now || now.cancelledByUser || now.completionDelivered);
      };
      if (!tmux || !stable()) return null;
      let pane: string;
      try { pane = await tmux.capturePane(2000); } catch { return null; }
      if (!stable() || !this.paneAuthoritativelyIdle(pane) || this.inputTransientInPane(pane)
        || this.backend?.backgroundWorkRunning && this.backend.backgroundWorkRunning(pane) !== false) return null;
      // The owning gate still checks its durable rows and producer revision. A late handler, queue, turn,
      // IPC replacement or owner change invalidates this proof even if it later looks idle again.
      return Object.freeze({ daemonBootId, spawnGeneration, launchFenceEpoch, deliveryEpoch,
        current: () => !this.paneWriteLock.isBusy && stable() });
    });
  }

  /** Capture the exact old resources BEFORE stop removes metadata; this proof never kills or signals anything. */
  async captureRequestContextRetirement(): Promise<RequestContextLaunchRetirement> {
    const tmux = this.tmux, windowId = tmux?.getWindowId(), native = this.nativePaneLifecycle, ipc = this.ipcServer;
    const spawnGeneration = this.spawnGeneration, launchFenceEpoch = this.launchFenceEpoch, daemonBootId = this.bootId;
    if (!tmux || !windowId) throw Error("Owned launch unavailable for retirement");
    const owned = () => this.bootId === daemonBootId && this.spawnGeneration === spawnGeneration
      && this.tmux === tmux && tmux.getWindowId() === windowId && this.nativePaneLifecycle === native
      && (this.ipcServer === ipc || this.ipcServer === null && ipc?.retired() === true);
    const captured = native?.snapshot?.();
    const panePid = native ? null : await this.paneHost.getPanePid(this.tmuxSessionName, windowId);
    if (!owned() || !native && (!panePid || !Number.isSafeInteger(panePid) || panePid <= 1)
      || native && (!captured || captured.instance !== this.name || captured.paneId !== windowId)) throw Error("Owned launch changed during retirement capture");
    let observedRetired=false;
    const retiredCurrent=()=>{
      if(!observedRetired||!owned()||ipc&&!ipc.retired())return false;
      if(native){const now=native.snapshot?.();return !!now&&now.state==="exited"&&(["hostBootId","paneId","launchId","agentId","instance"] as const).every(k=>now[k]===captured![k]);}
      return requestContextProcessGroupGone(panePid!);
    };
    return Object.freeze({ daemonBootId, spawnGeneration, launchFenceEpoch, windowId, panePid, retiredCurrent, retired: async () => {
      try {
        if (!owned() || ipc && !ipc.retired()) return false;
        if (native) {
          const now = native.snapshot?.();
          const gone=!!now && now.state === "exited" && (["hostBootId", "paneId", "launchId", "agentId", "instance"] as const).every(k => now[k] === captured![k]) && owned();
          if(gone)observedRetired=true;return gone;
        }
        const windows = await TmuxManager.listWindowsStrict(this.tmuxSessionName);
        const gone=owned() && (!ipc || ipc.retired()) && !windows.some(w => w.id === windowId) && requestContextProcessGroupGone(panePid!);
        if(gone)observedRetired=true;return gone;
      } catch { return false; }
    } });
  }
  setRequestContextLocalLifecycle(turns: RequestContextLocalTurns, identity: () => { incarnation: string; workGeneration: string }, newWork?: (reason: "fresh") => void, replyTarget?:(snapshot:RequestContextTurnSnapshot)=>Readonly<TurnReplyTarget>|null,continuation?:NonNullable<Daemon["requestContextLifecycle"]>["continuation"]): void {
    if (this.tmux || this.ipcServer || this.requestContextLifecycle || this.nativePaneLifecycle && !this.nativePaneLifecycle.requestContextAvailable?.()) throw Error("Request context must be bound before a supported daemon startup");
    this.requestContextCalls.installRegistration(turns.registrationGate??undefined);
    this.requestContextQueuedWork.installRegistration(turns.registrationGate??undefined);
    this.requestContextHelper=new RequestContextHelperAdmission();
    this.requestContextLifecycle = { turns, identity, newWork, replyTarget,continuation };
  }
  /** Authoritative fresh-launch boundary only; session discovery and a merely written clear command do not prove it. */
  private requestContextNewWork(reason: "fresh"): void {
    const lifecycle = this.requestContextLifecycle;
    if (!lifecycle?.newWork) return;
    const owner = this.requestContextOwner(), previous = owner ? lifecycle.turns.current(owner) : null;
    lifecycle.newWork(reason);
    if (owner && previous) lifecycle.turns.ended(previous, owner);
    this.requestContextWrite = undefined;
    this.requestContextPendingReplies.clear();
    this.requestContextHumanReplies.clear();
  }
  private requestContextOwner(): RequestContextRuntimeOwner | null {
    const lifecycle = this.requestContextLifecycle;
    return lifecycle ? { ...lifecycle.identity(), instance: this.name, daemonBootId: this.bootId,
      spawnGeneration: this.spawnGeneration, launchFenceEpoch: this.launchFenceEpoch, deliveryEpoch: this.deliveryEpoch } : null;
  }
  /** Trusted installer/resolver observation only; no turn token or authority is granted. */
  captureRequestContextOwner():Readonly<RequestContextRuntimeOwner>|null {
    const owner=this.requestContextOwner();return owner?Object.freeze(owner):null;
  }
  /**
   * #4657: the person's web message the current turn answers — still the last input to the pane, with the reply guard
   * armed on it — or null. A Test Room scene lease binds to it (test-room.ts); a later input of any kind ends it.
   */
  scenePersonTurn(): ScenePersonTurn | null {
    const g = this.turnReplyGuard.snapshot();
    return this.sceneTurns?.current(g ? { generation: g.generation, messageId: g.target.messageId, cancelledByUser: g.cancelledByUser } : null) ?? null;
  }
  requestContextTurnSnapshot(): RequestContextTurnSnapshot | null {
    const owner = this.requestContextOwner();
    return owner ? this.requestContextLifecycle!.turns.current(owner) : null;
  }
  requestContextTurnCurrent(snapshot: RequestContextTurnSnapshot): boolean {
    const owner = this.requestContextOwner();
    return !!owner && this.requestContextLifecycle!.turns.isCurrent(snapshot, owner);
  }
  private bindRequestContextWrite(inputId: string | null, text: string, queued: boolean,
    recovery?: { inputId: string; parent: RequestContextTurnSnapshot; current: () => boolean }): void {
    const owner = this.requestContextOwner(); if (!owner) return;
    // Ordinary queues are never evidence of consumption. Only a proven steer can join the EXISTING turn.
    if (queued && recovery) throw Error("request-context queued input consumption is not covered yet");
    if (recovery && !recovery.current()) throw Error("request-context recovery job is no longer current");
    const previous = this.requestContextTurnSnapshot();
    const snapshot = queued ? this.requestContextLifecycle!.turns.beforeQueuedSteer(inputId, deliveryContentDigest(text), owner)
      : recovery ? this.requestContextLifecycle!.turns.beforeRecoveryWrite(recovery.inputId, deliveryContentDigest(text), owner, recovery.parent)
      : this.requestContextLifecycle!.turns.beforeWrite(inputId, deliveryContentDigest(text), owner);
    try { this.nativePaneLifecycle?.stageRequestContext?.(snapshot, deliveryContentDigest(text), () => this.requestContextTurnCurrent(snapshot), this.requestContextInterruptedLaunch === this.requestContextLaunch()); }
    catch (error) { if (snapshot !== previous) this.requestContextLifecycle!.turns.ended(snapshot, owner); throw error; }
    if (this.requestContextWrite?.snapshot.token !== snapshot.token) {
      const id = snapshot.inputId;
      const humanId = id.startsWith("human:") ? id.slice(6) : null;
      const deliveryId = /^delivery:([^:]+):[0-9]+$/.exec(id)?.[1];
      const endAnchor = !!humanId && /^[A-Za-z0-9_-]+$/.test(humanId) && text.split("\n").some(line =>
        line.startsWith(`[hid:${humanId}]`) || line.startsWith(`[agend-human-id:${humanId}]`))
        || !!deliveryId && text.startsWith(`[agend-delivery-id:${deliveryId}]\n`)
        || /^hub-input:[a-f0-9-]{36}$/.test(id) && /^\[agend-room-input:hub-room-[a-f0-9-]{36}\]\n/.test(text)
        || /^[A-Za-z0-9:_-]+$/.test(id) && text.startsWith(`[agend-request-input:${id}]\n`);
      this.requestContextWrite = { snapshot, text, at: Date.now(), ledger: new TranscriptTurnLedger(), endAnchor };
    }
  }
  /** A reset withdraws proof; it never silently retires C or admits the next root. */
  private observeRequestContextTranscript(events: readonly TranscriptTurnEvent[]): void {
    const write=this.requestContextWrite;if(!write)return;
    for(const event of events){
      if(event.kind!=="retract")continue;
      // Ask before withdrawing the row. A foreign transcript turn cannot turn
      // this owned input into an unknown-end blocker.
      if(write.ledger.matchesInputTurn(event.turnId,write.text,write.at))write.unknownEnd=event.reason??"reset";
    }
    write.ledger.observe(events,performance.now());
    this.settleRequestContextFromTranscript();
  }
  private settleRequestContextFromTranscript(): void {
    const write = this.requestContextWrite, owner = this.requestContextOwner();
    if (!write || write.unknownEnd || !write.endAnchor || !owner || !this.requestContextLifecycle!.turns.isCurrent(write.snapshot, owner)) return;
    const verdict = write.ledger.verdict(write.text, write.at);
    if (verdict === "ended" || verdict === "aborted" || verdict === "error") {
      if (verdict !== "ended") this.requestContextInterruptedLaunch = this.requestContextLaunch();
      this.requestContextLifecycle!.turns.ended(write.snapshot, owner); this.requestContextWrite = undefined;
      this.requestContextPendingReplies.clear();
    }
  }

  /** Internal lifecycle injection, before start. Native paths and provider files stay on their runner. */
  setNativePaneLifecycle(native: NativePaneLifecycle): void {
    if (this.tmux || this.ipcServer || this.nativePaneLifecycle || this.requestContextLifecycle && !native.requestContextAvailable?.()) throw Error("Native pane adapter must be bound before daemon startup with a supported request-context producer");
    this.nativePaneLifecycle = native; this.backend = native.backend; this.paneTransport = native.host; this.controlClient = native.observation;
    if(this.requestContextStartupResources){
      const snapshot=native.snapshot?.();
      if(!snapshot)this.requestContextStartupResources.unknown=true;
      else this.requestContextStartupResources.native.push({owner:native,identity:JSON.stringify([snapshot.hostBootId,snapshot.paneId,snapshot.launchId,snapshot.agentId,snapshot.instance])});
    }
  }

  constructor(
    private name: string,
    private config: InstanceConfig,
    private instanceDir: string,
    private topicMode = false,
    private backend?: CliBackend,
    private controlClient?: PaneObservation,
    rootLogger?: Logger,
    private runtimeIdentity?: FleetInstructionsParams["runtimeIdentity"],
    private spawnGate?: SpawnGate,
    private stormWindow?: StormWindow,
    /** Fleet-level "is this CLI's backend down?" memory — see backend-outage.ts. */
    private backendOutage?: BackendOutageView,
    private paneTransport?: PaneHost,
  ) {
    super();
    // The live process owns its adopted configuration. Fleet defaults may be re-resolved in place after a save;
    // sharing that object would activate cold changes before the normal restart/apply boundary.
    this.config = structuredClone(config);
    if (!rootLogger) throw new Error("Daemon requires a shared root logger");
    this.runtimeIdentity ??= {
      kind: "fleet-topic",
      backend: config.backend ?? backend?.binaryName ?? "unknown",
      model: config.model ?? "default",
    };
    this.logger = rootLogger.child({ instance: name }, { level: config.log_level });
    if (backend instanceof MuseBackend) {
      const log = this.logger;
      backend.setPlaceholderDebug((rec) => {
        log.debug(rec, "muse empty-composer placeholder classified as empty");
      });
    }
    this.tmuxSessionName = getTmuxSession();
    this.messageBus = new MessageBus();
    this.messageBus.setLogger(this.logger);
    // General is the dispatcher — it must stay warm to route messages, so it is
    // never auto-paused regardless of auto_pause_after.
    // #3035 review: the one rule (an agent named general unticked — general_topic: false — is a worker).
    const isGeneral = config.general_topic === true || generalByName(name, config);
    const autoPauseMinutes = isGeneral ? 0 : (typeof config.auto_pause_after === "number" ? config.auto_pause_after : 0); // default: disabled
    this.autoPauseController = new AutoPauseController(
      Math.max(0, autoPauseMinutes) * 60_000,
      readLastInboundAt(instanceDir) ?? Date.now(),
    );
    // #1209: every real completion clears the in-flight marker, so a
    // finished turn can never resume after a later restart. reset() is
    // deliberately NOT hooked: stop/spawn abandon the in-memory turn while
    // the on-disk interruption must survive for the resume gate.
    this.turnReplyGuard.onComplete = completed => {
      const route=completed?.target?.hubRoute;
      if(route){this.hubReplyInputs.release(route.binding);this.endHubAnswerTurn(route.correlationId);}
      this.replyDraft.reset();
      clearInFlightTurnMarker(this.instanceDir);
      this.publishWorkingState("turn_closed");
    };
  }

  /** Register each issued HTTP credential with the same-process lifecycle owner. */
  private agentCredentialIssuer?: (token: string) => void;
  setAgentCredentialIssuer(issue: (token: string) => void): void { this.agentCredentialIssuer = issue; }

  /** FleetManager and this daemon share a process, so durable begin/ACK is a direct synchronous store call. */
  setDeliveryOutboxPort(port: DaemonDeliveryPort | undefined): void {
    this.deliveryOutbox = port;
  }

  /** The fleet's other same-backend instances' working directories, read at spawn (#984). */
  private peerWorkingDirectories: (() => string[]) | undefined;
  /** This instance's teams (fleet.yaml), read at each spawn: their team decisions join its Active Decisions. */
  private decisionTeams: (() => string[]) | undefined;
  setDecisionTeams(teams: (() => string[]) | undefined): void { this.decisionTeams = teams; }
  /** The fleet's active decisions (startup snapshot), read at each spawn; absent: the AGEND_DECISIONS env (tests). */
  private decisionSource: (() => readonly ActiveDecisionRow[]) | undefined;
  setDecisionSource(source: (() => readonly ActiveDecisionRow[]) | undefined): void { this.decisionSource = source; }

  setPeerWorkingDirectories(peers: (() => string[]) | undefined): void {
    this.peerWorkingDirectories = peers;
  }

  /** AGEND-181/197: whether the next launch asks for thinking summaries (web.log_thinking, off by default), read at each spawn. */
  private thinkingSummaries: (() => boolean) | undefined;
  setThinkingSummaries(on: (() => boolean) | undefined): void { this.thinkingSummaries = on; }

  /** #1005: read at each spawn so an edited status_emojis reaches the next instructions. */
  private statusEmojiAvoidList: (() => string[] | undefined) | undefined;
  setStatusEmojiAvoidList(list: (() => string[] | undefined) | undefined): void {
    this.statusEmojiAvoidList = list;
  }

  private credentialChangeIncarnation:{windowId:string;pid:number}|null=null;
  /** Claim an idle local Claude pane for an account change; queued input cannot race the final capture. */
  async quiesceClaudeCredential():Promise<boolean>{
    const spawn=this.spawnGeneration,fence=this.launchFenceEpoch;
    return this.paneWriteLock.run(async()=>{
      const proof=await this.claudeCredentialIdleProof(spawn,fence);if(!proof)return false;
      this.credentialChangeIncarnation=proof;this.fenceDeliveryWritesForStop();return true;
    });
  }

  /**
   * M-4315: would this agent let a credential change through now, either quieted (idle) or held (paused)? Nothing is
   * changed, so the change asks every agent before it quiets any: a busy one refuses it with every agent untouched.
   */
  async claudeCredentialReady():Promise<boolean>{
    if(this.claudeCredentialPausedNow())return true;
    const spawn=this.spawnGeneration,fence=this.launchFenceEpoch;
    return this.paneWriteLock.run(async()=>await this.claudeCredentialIdleProof(spawn,fence)!==null);
  }

  /** The idle proof both read, under the pane lock: the pane this CLI runs in, or null. Changes nothing. */
  private async claudeCredentialIdleProof(spawn:number,fence:number):Promise<{windowId:string;pid:number}|null>{
    const turn=this.turnReplyGuard.snapshot(),deliveryEpoch=this.deliveryEpoch;
    if(turn&&!turn.cancelledByUser&&!turn.completionDelivered)return null;
    if(this.backend?.binaryName!=="claude"||this.usesNativePane()||this.spawning||this.healthCheckPaused||this.deliveryWritesStopping||this.startupAborted||this.isPaused)return null;
    if(!await this.isPaneAuthoritativelyIdle())return null;
    const windowId=this.tmux?.getWindowId();if(!windowId)return null;
    let pid:number|null=null;try{pid=await this.paneHost.getPanePid(this.tmuxSessionName,windowId);}catch{return null;}
    if(pid===null||!Number.isSafeInteger(pid)||pid<=1||windowId!==this.tmux?.getWindowId())return null;
    // A tool pause can look idle. Re-read the owned logical turn after both
    // pane awaits; new input or another turn must not inherit this idle proof.
    const currentTurn=this.turnReplyGuard.snapshot();
    if((currentTurn&&!currentTurn.cancelledByUser&&!currentTurn.completionDelivered)||currentTurn?.generation!==turn?.generation||deliveryEpoch!==this.deliveryEpoch)return null;
    if(spawn!==this.spawnGeneration||fence!==this.launchFenceEpoch||this.spawning||this.healthCheckPaused||this.deliveryWritesStopping||this.startupAborted||this.isPaused)return null;
    return {windowId,pid};
  }

  /**
   * M-4315: a paused Claude agent's CLI has exited (pause waits for the pane to die), so nothing of it holds the old
   * credential and a credential change has nothing to quiet or stop. Only its wake must wait: every spawn reads the
   * credential (buildBackendConfig), so a wake held until the change ends starts on what the change left.
   */
  private claudeCredentialWakeHold:Promise<void>|null=null;
  private claudeCredentialPausedNow():boolean{
    return this.backend?.binaryName==="claude"&&!this.usesNativePane()&&this.pauseWakeState==="paused"&&!this.hasPendingPauseWake
      &&!this.spawning&&!this.startupAborted&&!this.deliveryWritesStopping&&!this.claudeCredentialWakeHold;
  }
  /** Hold a paused agent's wake for a credential change: the release, or null when it is not paused (then quiesce it). */
  holdPausedClaudeCredential():(()=>void)|null{
    if(!this.claudeCredentialPausedNow())return null;
    let release!:()=>void;const hold=new Promise<void>(resolve=>{release=resolve;});this.claudeCredentialWakeHold=hold;
    return ()=>{if(this.claudeCredentialWakeHold===hold)this.claudeCredentialWakeHold=null;release();};
  }

  /** Read-only proof for the exact pane captured above; never kill a replacement window. */
  async claudeCredentialRetired():Promise<boolean>{
    const inc=this.credentialChangeIncarnation;if(!inc)return false;
    try{
      const windows=await TmuxManager.listWindowsStrict(this.tmuxSessionName);
      if(!windows.some(window=>window.id===inc.windowId))return true;
      const pid=await this.paneHost.getPanePid(this.tmuxSessionName,inc.windowId);
      return pid!==null&&pid!==inc.pid;
    }catch{return false;}
  }

  /** Fence pane writers before lifecycle captures pre-kill reconciliation evidence. */
  fenceDeliveryWritesForStop(): void {
    if (this.deliveryWritesStopping) return;
    this.deliveryWritesStopping = true;
    this.requestContextAdmission?.changed();
    this.deliveryEpoch++;
    this.hubContactAdmissions?.clear();
    this.replyDraft.reset();
    this.requestContextLifecycle?.turns.fence();
    this.requestContextCalls.clear();
  }

  /** Bounded drain: timeout remains safe because Enter has a write-ahead fence. */
  waitForDeliveryWritesToDrain(timeoutMs: number): Promise<boolean> {
    return this.paneWriteLock.waitForIdle(timeoutMs);
  }

  private durableDeliveryAttempt(meta: Record<string, string>, content?: string): DurableDeliveryAttempt | null | false {
    const deliveryId = meta.delivery_id;
    if (!deliveryId) return null;
    const attemptNo = Number(meta.delivery_attempt);
    if (!Number.isSafeInteger(attemptNo) || attemptNo < 1) return false;
    // Hashed on arrival, before any formatting, so the outbox can compare it
    // with the digest taken at admission (#856).
    return { deliveryId, attemptNo, ...(content !== undefined ? { contentSha256: deliveryContentDigest(content) } : {}) };
  }

  private beginDurableDelivery(delivery: DurableDeliveryAttempt, evidence?: DeliveryAttemptEvidence): boolean {
    if (!this.deliveryOutbox) {
      this.emit("durable_delivery_deferred", { ...delivery, targetBootId: this.bootId, reason: "outbox port unavailable before pane write" });
      return false;
    }
    const outcome = this.deliveryOutbox.begin(delivery.deliveryId, this.bootId, delivery.attemptNo, evidence);
    // A repeated begin is idempotent at the store but must not authorize a
    // second pane write. Only the first caller that acquired the permit acts.
    return outcome === "begun";
  }

  private async durableAttemptEvidence(
    windowId: string | undefined,
    handingOffToNativeQueue: boolean,
    steer: boolean,
    rawPaste = false,
  ): Promise<DeliveryAttemptEvidence> {
    const backend = this.config.backend ?? this.backend?.binaryName ?? "unknown";
    let checkpoint = null, runtimeTranscript: RuntimeTranscriptReference | null = null;
    if (this.nativePaneLifecycle) {
      runtimeTranscript = await this.transcriptMonitor?.reconciliationRuntimeCheckpoint() ?? null;
      if (!runtimeTranscript || !this.nativePaneLifecycle.current(runtimeTranscript)) throw Error("Native transcript checkpoint is not current; no delivery was written");
    } else if (!(rawPaste && backend === "codex")) {
      // Local raw Codex uses only the bounded exact-UUID checkpoint acquired below.
      try { checkpoint = await this.transcriptMonitor?.reconciliationCheckpoint() ?? null; }
      catch (err) { this.logger.debug({ err }, "Could not checkpoint transcript before durable delivery"); }
    }
    const submissionMode: DurableSubmissionMode = rawPaste ? "raw_paste" : steer
      ? "steer"
      : handingOffToNativeQueue ? "native_queue_handoff" : "idle_submit";
    // The daemon does not synchronously probe CLI versions on the delivery
    // path. Until lifecycle supplies a version tied to this exact process,
    // queue handoffs persist an unknown resume contract and reconciliation
    // must fail closed rather than infer loss from transcript absence.
    const backendVersion: string | null = null;
    return {
      backend,
      backendVersion,
      windowId: windowId ?? this.tmux?.getWindowId() ?? null,
      transcriptPath: checkpoint?.path ?? null,
      transcriptOffset: runtimeTranscript?.cursor.offset ?? checkpoint?.offset ?? null,
      transcriptSessionId: runtimeTranscript?.cursor.sessionId ?? checkpoint?.sessionId ?? null,
      ...(runtimeTranscript ? { runtimeTranscript } : {}),
      submissionMode,
      queueResumePolicy: queueResumePolicyForAttempt(backend, backendVersion, submissionMode),
    };
  }

  private abortDurableDelivery(delivery: { deliveryId: string; attemptNo: number } | null, reason: string): void {
    if (!delivery) return;
    this.deliveryOutbox?.abort(delivery.deliveryId, this.bootId, delivery.attemptNo, reason);
  }

  private retryDurableDeliveryBeforeBegin(delivery: DurableDeliveryAttempt | null, reason: string): void {
    if (!delivery) return;
    if (this.deliveryOutbox) {
      this.deliveryOutbox.retryBeforeBegin(delivery.deliveryId, this.bootId, delivery.attemptNo, reason, 5_000);
    } else {
      this.emit("durable_delivery_deferred", { ...delivery, targetBootId: this.bootId, reason });
    }
  }

  private finishDurableDelivery(
    delivery: { deliveryId: string; attemptNo: number } | null,
    outcome: "delivered" | "failed" | "uncertain",
    evidence?: string,
    verdict?: DeliveryVerdict,
  ): void {
    if (!delivery) return;
    // Delivered or uncertain means the pane write started: the work reached
    // the CLI (or may have), so it is activity (Phase 2a). Only a failure is
    // not — a pre-write failure never gets here; it is retried before begin.
    if (outcome !== "failed") this.noteWorkActivity();
    const accepted=this.deliveryOutbox?.complete(delivery.deliveryId, this.bootId, delivery.attemptNo, outcome, evidence);
    if(verdict?.pendingReply){
      if(accepted && outcome==="delivered" && !["unverified","output-edge","unverifiable"].includes(verdict.proof??""))verdict.pendingReply.confirm();
      else verdict.pendingReply.refuse();
    }
    if (verdict && outcome !== "failed") this.startConsumedWatch(delivery, verdict, outcome);
  }

  /**
   * #1201: a steer or a native-queue hand-off was accepted into the CLI's input (or may have been) — not read. Watch
   * the transcript from this attempt's checkpoint for the moment the CLI takes it, and record that on the delivery;
   * an `uncertain` row becomes `delivered` then. An uncertain idle submission is watched the same way (M-3098). Grok
   * idle submissions use only their exact launch-UUID lease (#3810). The
   * watch belongs to this CLI: a stop, pause or respawn ends it (restart reconciliation owns the row after that).
   */
  private startConsumedWatch(delivery: { deliveryId: string; attemptNo: number }, verdict: DeliveryVerdict,
    outcome: "delivered" | "uncertain" = "delivered"): void {
    const checkpoint = verdict.transcriptCheckpoint;
    const outbox = this.deliveryOutbox;
    if (!checkpoint || !outbox?.markConsumed) return;
    if (this.nativePaneLifecycle && !checkpoint.runtime) return;
    const grok = !checkpoint.runtime && checkpoint.backend === "grok" ? checkpoint.ownedGrok : undefined;
    if (grok) { if (verdict.submissionMode !== "idle_submit") return; }
    else {
      // M-3098: an UNCERTAIN idle submission is watched too — the CLI's later marker is the same positive proof, and it
      // clears the row from Needs you. A delivered one is not: it needs no upgrade, and the fleet cap stays for real doubt.
      const lateIdle = verdict.submissionMode === "idle_submit" && outcome === "uncertain";
      if (verdict.submissionMode !== "steer" && verdict.submissionMode !== "native_queue_handoff" && !lateIdle) return;
      if (!["claude-code", "codex"].includes(checkpoint.backend)) return;
    }
    const spawn = this.spawnGeneration, fence = this.launchFenceEpoch, boot = this.bootId;
    let location: { path: string; offset: number } | { reader: ReturnType<NativePaneLifecycle["proofReader"]> };
    try { location = checkpoint.runtime ? { reader: this.nativeTranscriptReader(checkpoint.runtime, delivery.deliveryId) } : { path: checkpoint.path, offset: checkpoint.offset }; }
    catch { return; } // The owner changed; an unavailable consumed watch proves nothing.
    consumedWatches.start({
      deliveryId: delivery.deliveryId,
      attemptNo: delivery.attemptNo,
      backend: checkpoint.backend,
      ...location,
      ...(grok ? { grokSessionId: grok.sessionId, readChunk: grok.readChunk } : {}),
      current: () => !this.deliveryWritesStopping && spawn === this.spawnGeneration && fence === this.launchFenceEpoch && (grok?.current() ?? true),
      consumed: (via, evidence) => {
        try {
          const result = outbox.markConsumed!(delivery.deliveryId, boot, delivery.attemptNo, via, evidence);
          this.logger.info({ deliveryId: delivery.deliveryId, via, result }, "The CLI's transcript shows the delivery consumed");
        } catch (err) {
          this.logger.warn({ err, deliveryId: delivery.deliveryId }, "Could not record the consumed signal (the row keeps its state)");
        }
      },
      logger: this.logger,
    });
  }

  private handoffStore(): QueuedHandoffStore {
    return this.queuedHandoffStore ??= new QueuedHandoffStore(this.instanceDir);
  }

  /** #3030: the CLI that holds a queued hand-off; a record is settled only by a later one. */
  private handoffHolder(): string { return `${this.bootId}:${this.spawnGeneration}`; }

  /**
   * #3030: before the paste. A hand-off into a busy Claude Code / Codex queue gets its record — the transcript
   * checkpoint before the paste, the unique leading marker and what a redelivery needs — or, for a redelivery written
   * as an ordinary idle submission, its record moves its checkpoint here, so a crash right after this paste is still
   * judged from the transcript that will show it. A write that did not keep a record runs as before.
   */
  private async recordQueuedHandoff(
    formatted: string,
    handingOff: boolean,
    verdict: DeliveryVerdict,
    durableAttempt: DurableDeliveryAttempt | undefined,
    humanVerificationId: string | undefined,
  ): Promise<void> {
    const track = verdict.trackHandoff;
    if (!track) return;
    const backend = this.config.backend ?? this.backend?.binaryName ?? "";
    const marker = durableAttempt ? `[agend-delivery-id:${durableAttempt.deliveryId}]`
      : humanVerificationId ? verdict.humanReceipt?.marker ?? `[agend-human-id:${humanVerificationId}]` : roomContextInputMarker(track.meta);
    if (!handingOff) this.noteIdleSubmission(backend, marker, formatted, track);
    if (!handingOff && !track.id) {
      // An earlier attempt of this delivery was a hand-off; this one is an idle submission.
      if (verdict.handoff) this.dropQueuedHandoff(verdict);
      return;
    }
    if (!["claude-code", "codex"].includes(backend)) return;
    if (!marker || !formatted.startsWith(marker)) return;
    let found: { path?: string; offset?: number; runtime?: RuntimeTranscriptReference } | null = verdict.transcriptCheckpoint ?? null;
    if (!found) {
      try {
        // M-2403: a native or remote pane checkpoints its runtime transcript (no local file); a local CLI, its file.
        const runtime = this.nativePaneLifecycle ? await this.transcriptMonitor?.reconciliationRuntimeCheckpoint() ?? null : null;
        found = runtime ? { runtime } : await this.transcriptMonitor?.reconciliationCheckpoint() ?? null;
      } catch (err) { this.logger.debug({ err }, "Could not checkpoint the transcript before a queued hand-off"); }
    }
    const checkpoint = found?.runtime ? { runtime: found.runtime }
      : found && typeof found.path === "string" && typeof found.offset === "number" ? { path: found.path, offset: found.offset } : null;
    if (!checkpoint) return; // nothing could judge it later: it runs as before (✅ at the hand-off)
    const entry: QueuedHandoff = {
      id: track.id ?? randomUUID(), marker, backend, ...checkpoint,
      content: track.content, meta: track.meta, wire: formatted, holder: this.handoffHolder(), createdAt: Date.now(),
      redeliveries: track.redeliveries ?? 0,
    };
    try {
      const dropped = this.handoffStore().put(entry);
      if (handingOff) verdict.handoff = entry;
      for (const old of dropped) this.logger.warn({ handoff: old.id, createdAt: old.createdAt }, "Queued hand-off record dropped: too many on record");
    } catch (err) {
      this.logger.warn({ err }, "Could not record a queued hand-off; it runs as before (✅ at the hand-off)");
    }
  }

  /**
   * #3030: after pushChannelMessage's write. A hand-off on record whose paste went out is watched (✅ when a turn
   * takes it); one that was never written goes. A redelivery that ended as an ordinary submission is done; one that a
   * cancel dropped goes too (a cancel is the person's); one stopped before its write stays for the next CLI.
   */
  private afterTrackedWrite(meta: Record<string, string>, verdict: DeliveryVerdict, sent: boolean, deliveryEpoch: number): void {
    try {
      // M-4293: a submission that never reached the pane was swallowed by nothing — the outbox still owns it.
      const idle = this.lastIdleSubmission;
      if (idle && idle.meta === verdict.trackHandoff?.meta && !sent && !verdict.paneWriteStarted) {
        this.lastIdleSubmission = null;
        if (idle.heldAs) this.handoffStore().remove(idle.heldAs);
      }
      // A stale epoch with writes still allowed is a cancel (the person's); a stop fences writes too, and keeps records.
      const cancelled = !this.isDeliveryEpochCurrent(deliveryEpoch) && !this.deliveryWritesStopping;
      if (verdict.handoff) {
        if (sent || verdict.paneWriteStarted) this.watchQueuedHandoff(verdict.handoff);
        else if (!verdict.trackHandoff?.id || cancelled) this.dropQueuedHandoff(verdict);
        return;
      }
      if (sent && !verdict.roomInputQueued && meta.hub_room_context_generation) this.roomInputHandedOff(meta);
      const id = meta.handoff_redelivery;
      if (!id) return;
      if (sent || verdict.paneWriteStarted || cancelled) {
        this.handoffStore().remove(id);
        this.logger.info({ handoff: id, sent, proof: verdict.proof ?? null }, "Queued hand-off redelivered as an ordinary submission");
      }
    } catch (err) {
      this.logger.warn({ err }, "Could not update the queued hand-off record after its write");
    }
  }

  private redeliveryStillOurs(meta: Record<string, string>): boolean {
    const holder = this.handoffHolder();
    if (meta.handoff_holder !== holder) return false;
    try { return this.handoffStore().get(meta.handoff_redelivery)?.holder === holder; } catch { return false; }
  }

  private dropQueuedHandoff(verdict: DeliveryVerdict): void {
    const entry = verdict.handoff;
    verdict.handoff = undefined;
    if (!entry) return;
    try { this.handoffStore().remove(entry.id); } catch (err) { this.logger.warn({ err, handoff: entry.id }, "Could not remove a queued hand-off record"); }
  }

  /**
   * #3030: the hand-off's CLI is the current one: watch its transcript for the turn that takes it (✅ then), and for an
   * idle CLI that never did (reported). A stop ends the watch; the record stays for the next CLI to settle.
   */
  private watchQueuedHandoff(entry: QueuedHandoff): void {
    const spawn = this.spawnGeneration, fence = this.launchFenceEpoch, epoch = this.deliveryEpoch;
    // M-2403: a native or remote pane's record is read through its runner (the runtime reader), a local one from its file.
    let source: { path: string; offset: number } | { reader: ReturnType<Daemon["nativeTranscriptReader"]> };
    if (entry.runtime) {
      try { source = { reader: this.nativeTranscriptReader(entry.runtime, { marker: entry.marker, ...(entry.wire !== undefined ? { wire: entry.wire } : {}) }) }; }
      catch (err) { this.logger.debug({ err, handoff: entry.id }, "Queued hand-off: its pane's transcript is not readable now"); return this.settleQueuedHandoff(entry, "unverifiable", "transcript:unavailable"); }
    } else source = { path: entry.path, offset: entry.offset };
    const started = consumedWatches.start({
      deliveryId: `handoff:${entry.id}`,
      attemptNo: entry.redeliveries,
      backend: entry.backend,
      ...source,
      marker: entry.marker,
      ...(entry.wire !== undefined ? { wire: entry.wire } : {}),
      // A cancel or stop moves the epoch: the watch ends quietly (a cancel cleared the record, a stop leaves it).
      current: () => !this.deliveryWritesStopping && spawn === this.spawnGeneration && fence === this.launchFenceEpoch
        && epoch === this.deliveryEpoch,
      consumed: (via) => this.settleQueuedHandoff(entry, "taken", `transcript:${via}`),
      idleForMs: () => this.instanceIdleSinceMono === null ? null : performance.now() - this.instanceIdleSinceMono,
      notTaken: () => this.settleQueuedHandoff(entry, "not-taken", "transcript:absent-while-idle"),
      // A queued message waits for the running turn, however long that is.
      lifetimeMs: QUEUED_HANDOFF_WATCH_LIFETIME_MS,
      logger: this.logger,
    });
    if (!started) {
      // No watch (the fleet's cap): ✅ as before; the record still lets a restart judge it.
      const status = channelStatus(entry.meta);
      if (status) this.emit("message_confirmed", status);
    }
  }

  /** #3030: a record's end — taken (✅), or never taken / not judgeable (❌, told once per batch). */
  private settleQueuedHandoff(entry: QueuedHandoff, outcome: "taken" | "not-taken" | "unverifiable", proof: string): void {
    try { this.handoffStore().remove(entry.id); }
    catch (err) { this.logger.warn({ err, handoff: entry.id }, "Could not remove a settled queued hand-off record"); }
    const meta = entry.meta;
    const status = channelStatus(meta);
    if (outcome === "taken") {
      if (meta.hub_room_context_generation) this.roomInputHandedOff(meta);
      this.logger.info({ handoff: entry.id, proof, redeliveries: entry.redeliveries }, "Queued hand-off taken by the CLI");
      if (status) this.emit("message_confirmed", status);
      return;
    }
    this.logger.warn({ handoff: entry.id, outcome, proof, redeliveries: entry.redeliveries }, "Queued hand-off was not taken by the CLI");
    if (meta.from_instance) {
      this.reportCrossInstanceDeliveryFailure(meta, { reached: true, phase: "handoff-not-consumed", proof: outcome === "not-taken" ? "not-taken" : "unverifiable" });
      return;
    }
    if (!status) return;
    this.unsettledHandoffs[outcome].push({ chatId: status.chatId, messageId: status.messageId, ...(status.threadId ? { threadId: status.threadId } : {}) });
    if (this.unsettledHandoffsTimer) clearTimeout(this.unsettledHandoffsTimer);
    this.unsettledHandoffsTimer = setTimeout(() => {
      this.unsettledHandoffsTimer = null;
      for (const reason of ["not-taken", "unverifiable"] as const) {
        const messages = this.unsettledHandoffs[reason].splice(0);
        if (messages.length) this.emit("human_handoffs_unsettled", { reason, messages });
      }
    }, CANCELLED_HUMANS_NOTICE_MS);
    this.unsettledHandoffsTimer.unref?.();
  }

  /**
   * #3030: right after a CLI came up — the records left by CLIs that are gone. Their queue went with them, so each is
   * judged by its own transcript from its checkpoint: taken there (✅, nothing pasted); proven not taken (the whole
   * delta read, the marker absent or only enqueued) → redelivered once, with the same marker, through the ordinary
   * queue; anything that cannot be judged → never pasted, reported. Ownership is evidence: never pasted twice.
   */
  private async reconcileQueuedHandoffs(): Promise<void> {
    let entries: QueuedHandoff[];
    try { entries = this.handoffStore().list().filter(e => e.holder !== this.handoffHolder()); }
    catch (err) { this.logger.warn({ err }, "Could not read the queued hand-off records"); return; }
    if (!entries.length) return;
    // Captured before any await: a reconciliation that outlives its CLI can never claim the next CLI's holder.
    const holder = this.handoffHolder();
    const spawn = this.spawnGeneration, fence = this.launchFenceEpoch, epoch = this.deliveryEpoch;
    const fresh = () => spawn === this.spawnGeneration && fence === this.launchFenceEpoch && epoch === this.deliveryEpoch
      && !this.deliveryWritesStopping;
    let redelivered = 0, taken = 0, unverifiable = 0, watching = 0;
    for (const entry of entries) {
      if (entry.runtime) {
        const outcome = await this.reconcileRuntimeHandoff(entry, holder, fresh);
        if (outcome === "stale") return;
        if (outcome === "taken") taken++; else if (outcome === "unverifiable") unverifiable++; else if (outcome === "watching") watching++;
        continue;
      }
      const kind = await scanTranscriptForDeliveryMarker(entry.path, entry.offset, entry.backend, { marker: entry.marker, ...(entry.wire !== undefined ? { wire: entry.wire } : {}) });
      // This CLI is gone already, or a cancel came: the next CLI settles them (a cancel cleared them).
      if (!fresh()) return;
      // …and the record is still the one that was read (another reconciliation or a cancel did not change it meanwhile).
      let current: QueuedHandoff | undefined;
      try { current = this.handoffStore().get(entry.id); } catch { current = undefined; }
      if (!current || current.holder !== entry.holder || current.redeliveries !== entry.redeliveries) continue;
      if (markerConsumed(kind as TranscriptMarkerKind)) { taken++; this.settleQueuedHandoff(entry, "taken", `restart-transcript:${kind}`); continue; }
      // M-4293: a message a sign-in failure swallowed: its checkpoint is after that failure, so "not taken" is read from
      // there. Sent again with its note — or, once too old, marked not delivered.
      if (entry.signInHeldAt !== undefined) {
        if (kind === "unavailable") { unverifiable++; this.expireSignInHeld(entry, "unverifiable"); continue; }
        if (this.redeliverSignInHeld(entry, holder, epoch) === "redelivered") redelivered++; else unverifiable++;
        continue;
      }
      if (kind === "unavailable" || entry.redeliveries >= QUEUED_HANDOFF_MAX_REDELIVERIES) {
        unverifiable++;
        this.settleQueuedHandoff(entry, "unverifiable", kind === "unavailable" ? "restart-transcript:unavailable" : "redelivery-limit");
        continue;
      }
      // Proven not taken: the CLI that queued it is gone and its transcript, read to the end, never took it.
      const next: QueuedHandoff = { ...entry, holder, redeliveries: entry.redeliveries + 1 };
      try { this.handoffStore().put(next); }
      catch (err) { this.logger.warn({ err, handoff: entry.id }, "Could not update a queued hand-off record; not redelivered now"); continue; }
      redelivered++;
      // The person's receipt was settled by the first write: the redelivery carries its marker, not its receipt binding.
      const { human_receipt_id: _r, human_owner_key: _o, human_daemon_owner: _d, human_wire_sha256: _w, ...meta } = entry.meta;
      this.pushChannelMessage(entry.content, { ...meta, handoff_redelivery: entry.id,
        handoff_redeliveries: String(next.redeliveries), handoff_holder: next.holder }, undefined, epoch);
    }
    this.logger.info({ instance: this.name, redelivered, taken, unverifiable, watching, proof: "transcript" },
      "Queued hand-offs left by the previous CLI settled");
  }

  /**
   * M-2403: a native or remote pane's record, after this daemon came up. Its runner may have kept the CLI (and its queue)
   * across the coordinator's restart, so nothing here proves the queue is gone, and a runtime record is never
   * redelivered. Read through the runner from its checkpoint (bounded, as reconcileNativePaneTarget): taken → ✅; the
   * same launch still current with the marker not taken yet → watched again under this CLI; that launch gone, or its
   * transcript unreadable → unverifiable (reported, never pasted again).
   */
  private async reconcileRuntimeHandoff(entry: RuntimeQueuedHandoff, holder: string, fresh: () => boolean): Promise<"taken" | "watching" | "unverifiable" | "skipped" | "stale"> {
    const still = (): boolean => {
      let current: QueuedHandoff | undefined;
      try { current = this.handoffStore().get(entry.id); } catch { current = undefined; }
      return !!current && current.holder === entry.holder && current.redeliveries === entry.redeliveries;
    };
    const native = this.nativePaneLifecycle;
    let kind: TranscriptLook | null = null;
    if (native?.current(entry.runtime)) {
      let reader: ReturnType<NativePaneLifecycle["proofReader"]> | undefined;
      try {
        reader = this.nativeTranscriptReader(entry.runtime, { marker: entry.marker, ...(entry.wire !== undefined ? { wire: entry.wire } : {}) });
        for (let n = 0; n < 8; n++) {
          const before = reader.readPosition, look = await reader.look();
          if (!fresh()) return "stale";
          kind = look;
          if (markerConsumed(look as TranscriptMarkerKind) || look === "unavailable" || look === "pending" || reader.readPosition === before) break;
        }
      } catch { kind = "unavailable"; }
      finally { reader?.close?.(); }
    }
    if (!fresh()) return "stale";
    if (!still()) return "skipped";
    if (kind && markerConsumed(kind as TranscriptMarkerKind)) { this.settleQueuedHandoff(entry, "taken", `restart-transcript:${kind}`); return "taken"; }
    if (kind === null || kind === "unavailable" || !native?.current(entry.runtime)) {
      this.settleQueuedHandoff(entry, "unverifiable", "restart-transcript:unavailable");
      return "unverifiable";
    }
    // The same launch still holds it in its queue: this CLI watches it from where the read stopped.
    const next: RuntimeQueuedHandoff = { ...entry, holder };
    try { this.handoffStore().put(next); }
    catch (err) { this.logger.warn({ err, handoff: entry.id }, "Could not update a queued hand-off record"); return "skipped"; }
    this.watchQueuedHandoff(next);
    return "watching";
  }

  private finishDurableSubmission(
    delivery: { deliveryId: string; attemptNo: number } | null,
    verdict: DeliveryVerdict,
  ): void {
    // Legacy backends may accept a pane write without enough pane evidence to
    // claim submission. Keep that row inspectable instead of recording a false
    // delivered state; reconciliation can classify it in a later phase.
    if (verdict.proof === "unverified") {
      this.finishDurableDelivery(delivery, "uncertain", `${verdict.phase ?? "submission"}:unverified`, verdict);
      return;
    }
    // A steer into a busy pane of a CLI whose input row cannot be read: the paste and the one Enter went through and the
    // delivery's own unique marker is on the pane. That is "accepted into the live turn's input" — not "the model has read
    // it", and delivery_status carries delivery_mode=steer — and it is all this class of backend can ever show for a steer
    // (#1197). Labelled, so it is never mistaken for a proof that the input row was cleared.
    if (verdict.proof === "steer-marker-on-pane") {
      this.finishDurableDelivery(delivery, "delivered", "steer-accepted-marker-on-pane; input-row-unreadable", verdict);
      return;
    }
    // A steer into a mode-switched composer (kiro TUI, #1405): the box held the paste before the one Enter and read as
    // its empty placeholder after it — taken by the CLI (steered into the turn, held for its end on "queue", or a new
    // turn on "idle"). Accepted, not read; labelled with what the composer showed.
    if (verdict.proof?.startsWith("steer-composer-")) {
      this.finishDurableDelivery(delivery, "delivered", `steer-accepted; composer emptied (${verdict.proof.slice("steer-composer-".length)})`, verdict);
      return;
    }
    // #2676: an ordinary message typed into that busy composer, proven the same way: taken into the CLI's tray.
    if (verdict.proof?.startsWith("handoff-composer-")) {
      this.finishDurableDelivery(delivery, "delivered", `composer-handoff-accepted; composer emptied (${verdict.proof.slice("handoff-composer-".length)})`, verdict);
      return;
    }
    // A backend whose input row cannot be read: all that vouched for this delivery is that the pane printed something
    // after Enter, which a redraw that wiped the paste satisfies too (#758). Its transcript can say more.
    if (verdict.proof === "output-edge") {
      const checkpoint = verdict.transcriptCheckpoint;
      if (delivery && checkpoint && ["claude-code", "codex"].includes(checkpoint.backend)) {
        void this.proveDeliveryFromTranscript(delivery, checkpoint);
        return;
      }
      // No transcript to ask: nothing to hold against it and nothing to prove it with. Today's outcome, honestly labelled.
      this.finishDurableDelivery(delivery, "delivered", OUTPUT_EDGE_ONLY_EVIDENCE);
      return;
    }
    // #1647: a raw paste on a pane with no transcript (kiro), taken by the CLI as its own input row shows.
    if (verdict.proof === RAW_PASTE_LEFT_INPUT) {
      this.finishDurableDelivery(delivery, "delivered", verdict.proof, verdict);
      return;
    }
    this.finishDurableDelivery(delivery, "delivered", verdict.transcriptProof
      ? `positive submission proof; ${transcriptMarkerEvidence(verdict.transcriptProof, verdict.submissionMode === "raw_paste")}`
      : "positive submission proof", verdict);
  }

  /**
   * Finish a delivery that only the output edge vouched for, by the delivery's own marker in the CLI's transcript (#758).
   *
   *  - marker found       → delivered (`transcript-marker`; `transcript-marker-queued` when the CLI has it queued, not yet read);
   *  - delta read, no marker for the whole window → uncertain (`unverifiable-no-transcript-marker`) — the pane printed
   *    something, yet the CLI never took the message in. Never a re-paste: the message may still land;
   *  - transcript unreadable on the last look → today's outcome, labelled — there is nothing to hold against it.
   *
   * It runs after the paste lock is released, but the fleet lane and the shared pump budget stay held until the
   * verdict settles the row (Phase 2c "lane held until verdict", Option A #1207): a success settles in about a
   * second, a delivery whose marker never arrives holds them for the bounded proof window (see
   * TRANSCRIPT_PROOF_WINDOW_MS). It never finishes a row that stop has handed to reconciliation; a pause or respawn
   * only ends the wait, falling back to today's outcome.
   */
  private async proveDeliveryFromTranscript(
    delivery: { deliveryId: string; attemptNo: number },
    checkpoint: DurableTranscriptCheckpoint,
    rawPaste?: { text: string; unproven: string },
  ): Promise<void> {
    const spawn = this.spawnGeneration;
    const fence = this.launchFenceEpoch;
    let last: "no-match" | "unavailable" = "unavailable";
    const native = !!checkpoint.runtime || !!this.nativePaneLifecycle;
    let outcome: "delivered" | "uncertain" = native ? "uncertain" : "delivered";
    let evidence = native ? "runtime-transcript-unconfirmed" : OUTPUT_EDGE_ONLY_EVIDENCE;
    // #1647: a raw paste has no marker; its text is the needle, and its pane proof already failed — so without the turn
    // in the transcript it stays uncertain (with the pane's reason), never the output-edge outcome.
    const needle: TranscriptNeedle = rawPaste ? { rawText: rawPaste.text } : delivery.deliveryId;
    const bound = checkpoint.ownedCodex;
    const reader = !checkpoint.runtime && bound ? new TranscriptDeltaReader(checkpoint.path, checkpoint.offset, checkpoint.backend, needle, bound.identity, bound.retire) : null;
    let found = false;
    try {
      if (this.nativePaneLifecycle && !checkpoint.runtime) throw Error("Native proof cannot read a coordinator-local transcript path");
      const nativeReader = checkpoint.runtime ? this.nativeTranscriptReader(checkpoint.runtime, needle) : null;
      for (let polls = 0; polls <= TRANSCRIPT_PROOF_WINDOW_MS / TRANSCRIPT_PROOF_POLL_MS; polls++) {
        if (this.deliveryWritesStopping) return; // reconciliation owns the row now
        if (bound && (!bound.current() || !await bound.validate())) break;
        const look = nativeReader ? await nativeReader.look() : reader ? await reader.look()
          : await scanTranscriptForDeliveryMarker(checkpoint.path!, checkpoint.offset!, checkpoint.backend, needle);
        if (this.deliveryWritesStopping) return;
        if (spawn !== this.spawnGeneration || fence !== this.launchFenceEpoch) { last = "unavailable"; break; }
        if (bound && (!await bound.validate() || !bound.current())) break;
        if (look === "user" || look === "absorbed" || look === "queued") {
          found = true;
          outcome = "delivered";
          evidence = transcriptMarkerEvidence(look, !!rawPaste);
          break;
        }
        last = look === "pending" ? "unavailable" : look;
        if (spawn !== this.spawnGeneration || fence !== this.launchFenceEpoch) { last = "unavailable"; break; }
        await new Promise(r => setTimeout(r, TRANSCRIPT_PROOF_POLL_MS));
      }
      // Only a delta that was read on the last look and still lacks the marker is held against the delivery. A
      // pause/freeze or respawn during the final sleep must end the wait with today's labelled outcome, not
      // `uncertain`: re-check the same fixed epochs after the last await, before settling (#1207 P2).
      if (spawn !== this.spawnGeneration || fence !== this.launchFenceEpoch) last = "unavailable";
      if (last === "no-match" && !found) {
        outcome = "uncertain";
        evidence = "unverifiable-no-transcript-marker";
      }
    } catch (err) {
      this.logger.debug({ err }, "Transcript proof unavailable — preserving the conservative outcome");
    }
    if (rawPaste && !found) {
      outcome = "uncertain";
      evidence = `${rawPaste.unproven}; no-transcript-turn (${last})`;
      this.logger.warn({ deliveryId: delivery.deliveryId, cause: evidence }, "Raw paste outcome uncertain — not re-pasting");
    }
    // The settlement itself can throw (e.g. the outbox store is unhealthy), and this runs on a detached `void`
    // promise: an uncaught throw is an unhandled rejection, which the fleet restart path turns into a global fault.
    // Settle observably and leave the row for reconciliation — never a false completion, never another paste (#1207 P2).
    try {
      if (this.deliveryWritesStopping) return;
      if (bound && (!await bound.validate() || !bound.current())) {
        outcome = "uncertain";
        evidence = "raw-paste-submit-proof:codex-session-binding-lost; not re-pasted";
      }
      this.finishDurableDelivery(delivery, outcome, evidence);
    } catch (err) {
      this.logger.error({ err, deliveryId: delivery.deliveryId, attemptNo: delivery.attemptNo, outcome, evidence },
        "Durable delivery settlement failed — row left for reconciliation");
    }
  }

  private deferDurableDelivery(meta: Record<string, string>, reason: string): void {
    this.finishHumanReceipt(meta, { reached: false });
    const delivery = this.durableDeliveryAttempt(meta);
    if (delivery === null || delivery === false) return;
    this.retryDurableDeliveryBeforeBegin(delivery, reason);
  }

  /** Restart the idle clock for work that reached the CLI, and persist it like a user inbound. */
  private noteWorkActivity(now = Date.now()): void {
    this.autoPauseController.recordActivity(now);
    try {
      writeLastInboundAt(this.instanceDir, now);
    } catch (err) {
      this.logger.warn({ err: (err as Error).message }, "Failed to persist last activity timestamp");
    }
  }

  /**
   * A daemon started to wake, restart or explicitly start an instance begins
   * its idle window now (Phase 2a). Only the fleet's own boot keeps the
   * persisted last-inbound seed, so a long-idle fleet still pauses after a
   * restart; a woken instance used to inherit a week-old timestamp and pause
   * one second after it became ready.
   */
  seedActivityNow(now = Date.now()): void {
    this.autoPauseController.recordActivity(now);
  }

  /**
   * Whether this launch takes a steer into a running turn, for a backend that answers per launch (kiro's TUI vs its
   * legacy UI, #1405); undefined for every other backend, whose name decides (steer-capability.ts). The backend reads
   * what it last launched — no probe, no fork, safe on the fleet loop.
   */
  launchSupportsSteer(): boolean | undefined {
    return this.backend?.supportsSteer?.();
  }

  /**
   * Phase 2b (design §1.4): why this awake instance is not taking input, in
   * words for a notice, or null when nothing known holds it. Read from the
   * daemon's own state only; it never inspects the pane itself.
   */
  notAcceptingReason(): string | null {
    if (this.sessionOomStopUnpersisted) return t("inst.session_oom_hold");
    const oomStop = readSessionOomStop(this.instanceDir);
    if (oomStop.blocked) return sessionOomStopHint(oomStop);
    if (this.claudeSessionIssue()) return t("needs.reason.claude_session_refused");
    if (this.staleAuthIssue()) return t("inst.codex_stale_auth");
    if (this.pauseWakeState !== "active") return t("delivery.hold_state", this.pauseWakeState);
    if (this.inputBlockedDialogKey !== null) return t("delivery.hold_dialog", this.inputBlockedDialogKey);
    if (this.authFailureUnresolved) return t("delivery.hold_auth");
    if (this.instanceState === "stuck") return t("delivery.hold_stuck");
    return null;
  }

  private workLeaseCheck: (() => boolean) | null = null;
  /** Lifecycle-provided: whether the fleet holds a work lease on this instance. */
  setWorkLeaseCheck(check: (() => boolean) | undefined): void {
    this.workLeaseCheck = check ?? null;
  }
  private workLeaseActive(): boolean {
    try { return this.workLeaseCheck?.() === true; }
    catch (err) {
      this.logger.debug({ err }, "Work lease check failed; treating as no lease");
      return false;
    }
  }

  /**
   * #1206: rotate + attach the pipe-pane log feed. An attach failure warns
   * (like the wake path) instead of vanishing silently and leaving the
   * instance with no log feed. Extracted so the failure path is unit-testable
   * without driving the real lifecycle.
   */
  private async attachPipePaneLog(): Promise<void> {
    const outputLog = join(this.instanceDir, "output.log");
    await rotateLogIfNeededAsync(outputLog);
    await this.tmux!.pipeOutput(outputLog).catch(err => {
      this.logger.warn({ err }, "Failed to attach pipe-pane — instance output log will be missing");
    });
  }

  private startupAdmission: (() => void) | undefined;
  async start(admission?: () => void): Promise<void> {
    this.startupAdmission = admission;
    try { admission?.(); await this.startAdmitted(); admission?.(); }
    finally { this.startupAdmission = undefined; }
  }

  private async startAdmitted(): Promise<void> {
    this.assertSessionOomAdmission();
    this.recoveryBootWorkPending = true;
    ensureInstanceDir(this.instanceDir);
    writeFileSync(join(this.instanceDir, "daemon.pid"), String(process.pid));
    this.logger.info(`Starting ${this.name}`);

    // Recovery intent is one-shot, but only the reader may consume it. Keep
    // an unreadable marker for a later start; clear successfully read bytes
    // even when the JSON is corrupt so it cannot remain forever.
    const crashStatePath = join(this.instanceDir, "crash-state.json");
    this.bootSkippedResume = false;
    this.recoveryCrashLoopFresh = false;
    this.recoveryFreshChoice = false;
    this.bootCrashLoopResume = false;
    try {
      if (existsSync(crashStatePath)) {
        const content = readFileSync(crashStatePath, "utf-8");
        try {
          const state = JSON.parse(content);
          if (state?.resumeFailed === true) {
            // The previous start tried resume after a crash loop but the resumed
            // session died before reaching ready. Go fresh this time.
            this.skipResume = true;
            this.bootSkippedResume = true;
            this.recoveryCrashLoopFresh = true;
            this.recoveryFreshChoice = false;
            this.logger.warn("Previously resumed session died quickly after a crash loop — starting fresh");
          } else if (state?.resumeDisabled === true) {
            // Crash loop detected, but the session is not proven broken.
            // Try resume first; if it dies before reaching ready, the next
            // boot will see resumeFailed and go fresh (PR #2809).
            const isCrashLoop = (state.reason === undefined || state.reason === "crash_loop")
              && Number.isInteger(state.crashesInWindow) && state.crashesInWindow >= 3
              && Number.isFinite(state.lastCrashAt) && state.lastCrashAt > 0;
            if (isCrashLoop) {
              this.bootCrashLoopResume = true;
              this.logger.warn("Previous crash loop detected — attempting resume (will fall back to fresh if session is broken)");
            } else {
              // Explicit fresh-start request (not a crash loop); honour it.
              this.skipResume = true;
              this.bootSkippedResume = true;
              this.recoveryCrashLoopFresh = false;
              this.recoveryFreshChoice = true;
              this.logger.warn("Previous crash loop detected — starting without resume");
            }
          }
        } finally {
          try { unlinkSync(crashStatePath); } catch { /* best effort */ }
        }
      }
    } catch { /* unreadable or corrupt file — ignore */ }

    // Restore last reply target so a fleet-topic instance can reply correctly
    // BEFORE its first post-restart inbound arrives (otherwise lastChatId is empty
    // → reply tool sends to "" → Discord 404).
    try {
      const lastChatPath = join(this.instanceDir, "last-chat.json");
      if (existsSync(lastChatPath)) {
        const saved = JSON.parse(readFileSync(lastChatPath, "utf-8"));
        if (saved.chatId) {
          this.lastChatId = saved.chatId;
          this.lastThreadId = saved.threadId || undefined;
          this.lastAdapterId = saved.adapterId || undefined;
        }
      }
    } catch { /* corrupt/missing — ignore */ }

    if (!this.nativePaneLifecycle) {
    // 1. IPC server — bridge between MCP server (Claude's child) and daemon
    const sockPath = join(this.instanceDir, "channel.sock");
    this.ipcServer = new IpcServer(sockPath, this.logger);
    this.requestContextStartupResources?.ipc.add(this.ipcServer);
    if(this.requestContextHelper)this.ipcServer.setMessageAdmission((message,socket)=>{
      const admitted=this.requestContextHelper!.admit(message,socket);
      if(!admitted)this.logger.warn({instance:this.name},"old_launch_helper_refused");
      return admitted;
    });
    // Forward IPC server errors as daemon events (prevents unhandled 'error' crash).
    // Guard: only forward post-listen errors — startup errors are handled by listen() rejection.
    let ipcListening = false;
    this.ipcServer.on("error", (err: Error) => {
      if (!ipcListening) return; // startup errors handled by listen() rejection
      this.logger.error({ err, name: this.name }, "IPC server error");
      this.emit("error", err);
    });
    await this.ipcServer.listen(); this.startupAdmission?.();
    ipcListening = true;

    // Permanent IPC dispatcher: routes responses to pending requests by type+id key
    this.ipcServer.on("message", (msg: Record<string, unknown>) => this.routeFleetResponse(msg));

    // IPC message relay: when daemon wants to push a channel message to Claude,
    // it broadcasts to all IPC clients (the MCP server is one of them).
    // When MCP server sends a tool_call, daemon handles it via the messageBus.
    this.ipcServer.on("message", (msg: Record<string, unknown>, socket: import("node:net").Socket) => {
      if (msg.type === "tool_call") {
        // MCP server forwarding a Claude tool call (reply, react, edit, download)
        this.handleOwnedToolCall(msg, socket);
      } else if (msg.type === "mcp_ready") {
        this.handleMcpReady(msg, socket);
      } else if (msg.type === "pong") {
        this.handleMcpPong(msg, socket);
      } else if (msg.type === "query_sessions") {
        // Fleet manager asks for all registered session names (catches sessions
        // that sent mcp_ready before fleet manager connected).
        const sessions: string[] = [];
        for (const [s, sessionName] of this.socketSessionNames) {
          if (!s.destroyed && sessionName !== this.name) {
            // Individual mcp_ready for initial registration path
            this.ipcServer?.send(socket, { type: "mcp_ready", sessionName });
            sessions.push(sessionName);
          }
        }
        // Batch response for prune path
        this.ipcServer?.send(socket, { type: "query_sessions_response", sessions });
        this.ipcServer?.send(socket, this.hubAnswerTurnStateMessage());   // M-3660: a fresh connection learns the current turn
      } else this.handleFleetMessage(msg, reply => { this.ipcServer?.send(socket, reply); });
    });

    }

    let nativeDisposition: "reattached" | "resumed" | "fresh" | undefined;
    if (this.nativePaneLifecycle) {
      this.beginSpawn();
      try {
        const acquired = await this.nativePaneLifecycle.acquire(() => {
          this.startupAdmission?.(); if (this.startupAborted) throw Error("Native launch was superseded");
        });
        this.tmux = acquired.pane; this.nativeTranscriptSource = acquired.source; nativeDisposition = acquired.disposition;
        this.lastSpawnAt = Date.now(); this.setProcessStatus("running");
        this.bindInstanceStateOutputListener(this.tmux.getWindowId()); this.saveSessionId();
        // New/resumed native processes can still be painting their first frame. Keep deliveries behind the same
        // bounded dialog/readiness scan as local startup. An already-running reattachment may be busy: do not
        // wait for that work to finish or inject a startup key into it.
        if (acquired.disposition === "reattached") {
          // A surviving process predates this daemon's first-hop binding. Its queued helper bytes
          // cannot prove a turn, even after a later input installs a new proof on that launch.
          // Keep the one-contact approval fallback until a genuinely new process is launched.
          if (this.requestContextLifecycle) this.requestContextInterruptedLaunch = this.requestContextLaunch();
          if (this.backend?.binaryName === "codex") {
            const native = this.nativePaneLifecycle, spawn = this.spawnGeneration, fence = this.launchFenceEpoch, attempt = this.launchAttempt;
            try { const pane = await acquired.pane.capturePane(); this.startupAdmission?.();
              if (!this.startupAborted && !this.deliveryWritesStopping && this.nativePaneLifecycle === native && this.tmux === acquired.pane
                && spawn === this.spawnGeneration && fence === this.launchFenceEpoch && attempt === this.launchAttempt && native.current()) this.takeQuotaReplayBaseline(pane);
            } catch { /* An old runner or unavailable proof keeps the existing fail-closed scanner. */ }
          }
        } else {
          if (!await this.finishStartupScan(120_000)) throw Error("Native CLI exited during startup; retained session was not replaced");
          this.startupAdmission?.();
          if (this.startupAborted || this.deliveryWritesStopping || !this.nativePaneLifecycle.current()) throw Error("Native launch was superseded");
        }
        // Only a fresh owned launch has received this manager's current instruction grammar.
        // A resumed/reattached context learns it through the same proven legacy notice as local panes.
        this.startupAdmission?.();
        if (this.startupAborted || this.deliveryWritesStopping || !this.nativePaneLifecycle.current()) throw Error("Native launch was superseded");
        if (acquired.disposition === "fresh") this.installCompactInboundInstructions();
        else { this.compactInboundInstructions = false; this.inboundCompatibilityPending = true; this.resetInboundPresentation(); }
      } finally { this.endSpawn(); }
    } else {
    // 2. Tmux — ensure session, create window if not alive
    await this.paneHost.ensureSession(this.tmuxSessionName); this.startupAdmission?.();
    this.tmux = this.paneHost.bind(
      this.tmuxSessionName,
      "",
      resolveTmuxLogicalSize(this.config.terminal),
      this.controlClient,
    );

    // M-2457 §6 rule 3: a window-id 2.3 wrote names a window of the SYSTEM tmux's default server.
    // That window is proven ours, checkpointed and closed (or this instance is held) — and the id is dropped, as it
    // means nothing on AgEnD's own server — before the fresh-start below can look at it.
    await migrateLegacyWindow({ agendHome: getAgendHome(), instance: this.name, instanceDir: this.instanceDir, session: this.tmuxSessionName, legacySocket: legacyTmuxSocket(), currentSocket: tmuxSocket(),
      backendBinary: this.backend?.binaryName ?? "", checkpoint: () => this.checkpointSessionId(),
      log: (msg, data) => this.logger.info(data ?? {}, msg) });
    this.startupAdmission?.();

    await this.retireSavedTmuxWindow();

    const resumed = await this.spawnClaudeWindow(); this.startupAdmission?.();
    this.isNewSession = !resumed;
    if (!resumed) {
      await this.injectSnapshotMessage(this.startupAdmission); this.startupAdmission?.();
    } else {
      // Clean up stale snapshot file — resume restored full context, snapshot not needed
      try { unlinkSync(join(this.instanceDir, "rotation-state.json")); } catch { /* may not exist */ }
    }

    }
    if (nativeDisposition) this.isNewSession = nativeDisposition === "fresh";
    if (nativeDisposition === "fresh") this.requestContextNewWork("fresh");
    this.resetRoomConversation(nativeDisposition === "reattached");
    this.settleHubAnswerTurnAtLaunch(nativeDisposition === "reattached");

    // #1209: conditional continuation for the turn interrupted by the last
    // restart, if the gates allow. Detached; the gate
    // consumes its one-shot marker first and never throws into boot.
    const legacyResume = this.nativePaneLifecycle ? Promise.resolve("unknown") : this.maybeResumeInterruptedTurn().catch(() => "unknown");

    const recoveryOwner = JSON.stringify(this.interactionOwner());
    void Promise.allSettled([legacyResume]).then(() => {
      if (JSON.stringify(this.interactionOwner()) === recoveryOwner) { this.recoveryBootWorkPending = false; this.recoveryBootSettled = true; }
    });

    if (!this.config.lightweight) {
      // 3. Pipe-pane for prompt detection. Rotate first so a ballooned log from a
      // previous stuck splash (hundreds of MB of ANSI frames) is truncated before
      // we attach — pipe-pane uses `cat >>` on the same inode, so copytruncate
      // keeps the writer attached after size resets.
      await this.attachPipePaneLog(); this.startupAdmission?.();

      // 4. Transcript monitor. claude-code is handled inside the monitor
      // (statusline transcript); codex/kiro/opencode read their CLI's own
      // conversation store via a pluggable source. Backends with no known
      // source stay inert exactly as before.
      this.transcriptMonitor = this.buildTranscriptMonitor(this.nativeTranscriptSource ?? createTranscriptSource(
        this.config.backend ?? "claude-code",
        this.config.working_directory,
        this.credentialProfileStore(),
        () => this.backend?.transcriptLaunch?.() ?? null,
        () => this.backend?.codexTranscriptLocation?.(),
      ));
      const transcriptMonitor = this.transcriptMonitor;
      const transcriptFence = this.launchFenceEpoch;
      // Baseline in the isolate before this daemon accepts new work. A
      // stopped/replaced launch may never re-arm polling after this await.
      await transcriptMonitor.initialize(); this.startupAdmission?.();
      if (this.startupAborted || this.launchFenceEpoch !== transcriptFence || this.transcriptMonitor !== transcriptMonitor) {
        transcriptMonitor.stop();
        return;
      }

      // 5. Wire transcript events
      const ackIfPending = () => {
        if (!this.pendingAckMessage || !this.adapter) return;
        const { chatId, messageId } = this.pendingAckMessage;
        this.pendingAckMessage = null;
        this.adapter.react(chatId, messageId, "🫡")
          .catch(e => this.logger.debug({ err: (e as Error).message }, "Ack react failed"));
      };
      this.transcriptMonitor.on("tool_use", (name: string, input: unknown) => {
        this.noteClaudeOutput();
        this.logger.debug({ tool: name }, "Tool use");
        ackIfPending();
        this.recordRecentEvent({ type: "tool_use", name, preview: this.summarizeTool(name, input) });
        this.recordRecentToolActivity(this.summarizeTool(name, input));
        this.publishActivity(this.summarizeTool(name, input));
        this.recordToolProgress(name, input);
      });
      this.transcriptMonitor.on("tool_result", (name: string, _output: unknown) => {
        this.recordRecentEvent({ type: "tool_result", name });
        // The tool finished; whatever comes next has not started yet. Better to
        // show only elapsed time than to leave a stale "Bash: npm test" on screen.
        this.publishActivity(null);
      });
      this.transcriptMonitor.on("api_error", (text: string, status: number | null, at: number | null, errorKind: string | null) =>
        this.noteClaudeApiError(text, status, errorKind, at));
      this.transcriptMonitor.on("system_informational", (text: string, at: number | null) => this.noteClaudeInformational(text, at));
      this.transcriptMonitor.on("user_prompt", (prompt?: ClaudePromptObservation) => this.noteClaudePrompt(prompt));
      this.transcriptMonitor.on("model_answer", () => this.noteClaudeAnswer());
      this.transcriptMonitor.on("assistant_text", (text: string) => {
        this.noteClaudeOutput();
        this.logger.debug({ text: text.slice(0, 200) }, "Claude response");
        ackIfPending();
        this.recordRecentEvent({ type: "assistant_text", preview: text.slice(0, 100) });
      });
      this.transcriptMonitor.on("codex_package_missing_host", (root: string) => this.noteCodexPackageMissingHost(root));
      this.transcriptMonitor.startPolling();

      // HangDetector is the notification bridge to the fleet manager; pane state
      // transitions below are the sole source of hang events (see hang-detector.ts).
      // `hang_detector.enabled: false` opts out of the notification entirely.
      // NOTE: `hang_detector.timeout_minutes` is NOT read here — the stuck timeout
      // the pane monitor actually uses is resolved separately below. The two have
      // long been separate; documented rather than silently ignored.
      const hangConfig = (this.config as InstanceConfig & {
        hang_detector?: { enabled?: boolean; timeout_minutes?: number };
      }).hang_detector;
      if (hangConfig?.enabled !== false) {
        this.hangDetector = new HangDetector();
      }

      if (!this.nativePaneLifecycle) {
      // 8. Context guardian
      const statusFile = join(this.instanceDir, "statusline.json");
      this.guardian = new ContextGuardian(this.config.context_guardian ?? {}, this.logger, statusFile);
      this.guardian.startWatching();

      this.guardian.on("status_update", () => {
        this.saveSessionId();
      });
      }
      // Context rotation removed: all CLI backends have built-in auto-compact.
      // Crash recovery (health check + respawn with snapshot) is retained below.

    } else if (this.config.backend === "codex") {
      await this.startRoomModelMonitor(); this.startupAdmission?.();
    }

    // NOTE: Do NOT set process.env.AGEND_SOCKET_PATH here — it pollutes the
    // shared fleet manager process env. Each daemon overwrites it, so the last
    // one wins, causing MCP servers (especially kiro-cli which inherits process
    // env) to connect to the wrong socket. The socket path is passed via
    // per-instance MCP config files or wrapper scripts instead.

    // 10. Health check — detect crashed tmux window and respawn
    // Re-enabled: orphan window issue fixed by killing same-name windows before respawn.
    // Without this, a dead CLI window goes undetected and messages are silently lost.
    this.startPaneMonitors();
    // #3030: messages a gone CLI still had queued — judged by its transcript, redelivered once or reported.
    void this.reconcileQueuedHandoffs().catch(err => this.logger.warn({ err }, "Queued hand-off reconciliation failed"));

    this.logger.info(`${this.name} ready`);
  }

  /**
   * Detect a CRASHED MCP server and report it once.
   *
   * The MCP server writes its pid to channel.mcp.pid at startup and unlinks it on
   * a clean exit, so "file present + pid dead" specifically means it died without
   * cleaning up (crash / OOM / SIGKILL). A missing file is either "not started
   * yet" or "exited cleanly" — neither is an incident, and an orphan exit implies
   * the CLI itself died, which the crash detector already covers.
   *
   * The daemon deliberately does NOT try to respawn it: MCP is a stdio protocol
   * where the CLI spawns the server and owns its pipes, so a daemon-spawned
   * process would have no client reading it. Only the CLI can restore its own
   * tools — hence notify, and let the operator decide about restarting.
   */
/**
   * An MCP server has connected and announced itself.
   *
   * Beyond the existing session bookkeeping this is the earliest evidence that
   * tools are back — roughly 30s ahead of the next health tick, which is
   * exactly the window #663's false restarts fired in.
   */
  private handleMcpReady(msg: Record<string, unknown>, socket: import("node:net").Socket): void {
    const sessionName = msg.sessionName as string | undefined;
    if (typeof msg.pid === "number") this.socketPids.set(socket, msg.pid);
    if (sessionName) {
      this.socketSessionNames.set(socket, sessionName);
      socket.on("close", () => {
        this.socketSessionNames.delete(socket);
        this.socketPids.delete(socket);
        // Notify fleet manager so it can clean up sessionRegistry
        if (sessionName !== this.name) {
          this.broadcastFleetMessage({ type: "session_disconnected", sessionName });
        }
      });
    }
    this.logger.debug({ sessionName, pid: msg.pid }, "MCP channel server connected and ready");

    // Gated on ownership: this ipcServer also accepts EXTERNAL sessions (a
    // `claude` run in another directory registers as `external-<cwd>-<pid>`).
    // Without the gate an unrelated session could stand down a restart armed
    // for THIS instance's genuinely dead server. The liveness re-read below is
    // a second guard, but ownership is the one that is semantically right.
    if (sessionName === this.name) {
      // A server for THIS instance just connected: that is proof of life at
      // the IPC layer, whatever channel.mcp.pid says (a replacement or a
      // sub-agent's server may have left a dead pid in the slot).
      this.noteMcpProofOfLife("mcp_ready", typeof msg.pid === "number" ? msg.pid : undefined);
    }
    this.broadcastFleetMessage({ type: "mcp_ready", sessionName });
  }

    private checkMcpServerAlive(): void {
    if (this.isPaused) return;
    if (this.nativePaneLifecycle) {
      if (this.nativePaneLifecycle.mcpProof() === "alive") this.noteMcpProofOfLife("connection");
      return; // No native PID/socket guessing or restart from an unknown helper observation.
    }
    const status = mcpServerState(this.instanceDir);
    if (status.state === "alive") {
      this.mcpServedGeneration = this.spawnGeneration;
      if (this.mcpDeathNotifiedForPid != null) this.emitMcpRecovered("pid", status.pid);
      this.mcpDeathNotifiedForPid = null; // the CLI respawned it — re-arm
      this.mcpDeathDeferredForPid = null;
      this.clearMcpRestartRequest(); // tools are back — stand down a pending auto-restart
      return;
    }
    // The pid slot does not name a live process — dead, or missing. It is a
    // single last-writer slot shared by every mcp-server process of this
    // instance (a CLI-driven replacement, a sub-agent's server), so "that pid
    // is gone" is not "no server is serving", and "the last writer exited
    // cleanly and unlinked its slot" is not "nothing ever started". Ask the
    // IPC layer — the one thing every serving mcp-server must hold — before
    // deciding. Reproduced deterministically: two servers, SIGKILL the last
    // writer, the other keeps serving while the slot reads DEAD forever; or
    // the last writer exits cleanly and the slot stays MISSING, so the
    // survivor's later real death would never be seen.
    const sockets = this.liveMcpSockets();
    if (sockets.length > 0) {
      const livePid = this.socketPids.get(sockets[sockets.length - 1]);
      const stalePid = status.state === "dead" ? status.pid : undefined;
      this.logger.info({ slot: status.state, stalePid, livePid, connections: sockets.length },
        "channel.mcp.pid does not name a live process, but a live MCP connection still serves this instance — not an incident");
      this.repairMcpPidSlot(livePid, status.state === "dead" ? "stale pid slot" : "missing pid slot");
      this.pingMcpSockets(sockets);
      this.noteMcpProofOfLife("connection", livePid);
      return;
    }
    if (status.state === "unknown") {
      // Never started, or nothing left to watch. The CLI may legitimately not
      // have spawned it yet, but past the startup grace a CLI that never
      // brought up AgEnD's server is running without fleet tools.
      this.checkFleetMcpNeverConnected();
      return;
    }
    // Dead: report once per pid, and at most once per cooldown window.
    if (this.mcpDeathNotifiedForPid === status.pid) return;
    // An auth-broken CLI cannot keep an MCP server alive, and restarting it
    // only loops back to the sign-in screen — hold the auto-restart until a
    // re-login (which restarts the instance and replaces this daemon anyway).
    const authSuspected = this.authFailureUnresolved;
    const autoRestart = this.config.mcp_auto_restart !== false && !authSuspected;

    // Codex <0.146 kills and recreates its MCP connections wholesale, so the
    // FIRST sighting of a dead pid under a live Codex is more likely a swap
    // than a loss. Hold the alarm for one tick — only the alarm: the restart is
    // still armed, and the chokepoint's re-read cancels it if the replacement
    // arrives. Not generalised to other backends, where a dead MCP under a live
    // CLI is a genuine incident that silence would mask.
    //
    // Crucially this does NOT touch mcpDeathNotifiedForPid or the cooldown
    // clock: if the suspicion is wrong the incident must still be reportable.
    if (this.suspectsTransientMcpReplacement() && this.mcpDeathDeferredForPid !== status.pid) {
      this.mcpDeathDeferredForPid = status.pid;
      this.logger.warn({ pid: status.pid },
        "MCP server pid is gone under a live Codex — holding the alarm one tick for a possible replacement");
      if (autoRestart) this.armMcpRestartWhenIdle();
      return;
    }

    if (Date.now() - this.lastMcpDeathNotifiedAt < Daemon.MCP_DEATH_COOLDOWN_MS) return;
    this.mcpDeathNotifiedForPid = status.pid;
    this.mcpDeathDeferredForPid = null;
    this.lastMcpDeathNotifiedAt = Date.now();
    this.logger.error({ pid: status.pid, autoRestart, authSuspected }, "MCP server process is gone — instance has no agend tools");
    this.emit("mcp_died", { name: this.name, pid: status.pid, autoRestart, authSuspected });
    if (autoRestart) this.armMcpRestartWhenIdle();
  }

  /**
   * The CLI has been up past the startup grace and no server for this instance
   * has ever served it: AgEnD's fleet tools are missing, so the agent cannot
   * reply or reach other instances. Reported once per spawn, through the same
   * mcp_died path (auth check, notice, idle-gated revival restart under the
   * lifecycle's cooldown) as a server that died.
   *
   * This is the check that lets the CLI tolerate the user's OTHER servers
   * failing (#1111): kiro's --require-mcp-startup could not tell the fleet
   * server from a third-party one, and failed the whole launch for either.
   */
  private checkFleetMcpNeverConnected(): void {
    if (this.nativePaneLifecycle) return; // Native helper presence owns this observation.
    if (this.config.agent_mode === "cli") return; // no MCP server by design
    if (this.lastSpawnAt === 0 || this.mcpServedGeneration === this.spawnGeneration) return;
    if (this.mcpNeverConnectedReportedGeneration === this.spawnGeneration) return;
    if (Date.now() - this.lastSpawnAt < Daemon.FLEET_MCP_STARTUP_GRACE_MS) return;
    if (this.liveMcpSockets().length > 0) {
      this.mcpServedGeneration = this.spawnGeneration;
      return;
    }
    this.mcpNeverConnectedReportedGeneration = this.spawnGeneration;
    // pid 0 stands for "no server ever had a pid": a late-connecting server
    // still finds an alarm to retract (noteMcpProofOfLife / the alive branch).
    this.mcpDeathNotifiedForPid = 0;
    const authSuspected = this.authFailureUnresolved;
    const autoRestart = this.config.mcp_auto_restart !== false && !authSuspected;
    this.lastMcpDeathNotifiedAt = Date.now();
    this.logger.error({ autoRestart, authSuspected, graceMs: Daemon.FLEET_MCP_STARTUP_GRACE_MS },
      "Fleet MCP server never connected after the CLI started — instance has no agend tools");
    this.emit("mcp_died", { name: this.name, pid: 0, autoRestart, authSuspected, neverConnected: true });
    if (autoRestart) this.armMcpRestartWhenIdle();
  }

  /**
   * Whether a dead MCP pid on this backend is more likely a CLI-driven
   * replacement than a real loss. Codex only, and deliberately narrow: it is
   * the backend whose released fix (0.146) confirms it tore down healthy MCP
   * connections alongside the one it meant to restart.
   */
  private suspectsTransientMcpReplacement(): boolean {
    return (this.config.backend ?? this.backend?.binaryName) === "codex";
  }

  /**
   * Arm an automatic instance restart to revive a dead MCP server. Fires on the
   * next busy→idle edge — or immediately when the pane is already idle, which is
   * the common case for a collab/chat instance parked between messages (no edge
   * would ever come). A turn that outlives MCP_RESTART_MAX_WAIT_MS is
   * force-restarted: see that constant for why staying mute costs more.
   */
  private armMcpRestartWhenIdle(): void {
    // S-352 F9: a frozen daemon (paused, stopped, respawning) drops a revival request, as freezeRuntimeMonitors does:
    // the respawn brings a fresh MCP server. A request kept pending while frozen blocked every later arm after wake.
    if (this.mcpRestartPending || this.runtimeMonitorsFrozen) return;
    this.mcpRestartPending = true;
    this.mcpRestartStaleTimer = setTimeout(() => {
      this.mcpRestartStaleTimer = null;
      if (this.runtimeMonitorsFrozen) { this.clearMcpRestartRequest(); return; }
      if (!this.mcpRestartPending) return;
      this.fireMcpRestartRequest("stale_timeout");
    }, Daemon.MCP_RESTART_MAX_WAIT_MS);
    this.mcpRestartStaleTimer.unref?.();
    if (this.instanceState === "idle" && this.pasteQueueDepth === 0) {
      this.fireMcpRestartRequest("already_idle");
    }
  }

  /** Keep a cooldown-suppressed revival alive without bypassing the idle gate. */
  deferMcpRestart(delayMs: number): void {
    this.clearMcpRestartRequest();
    if (this.config.mcp_auto_restart === false || this.authFailureUnresolved
      || this.mcpRestartCancelledByRecovery("cooldown")) return;
    this.mcpRestartPending = true;
    this.mcpRestartCooldownTimer = setTimeout(() => {
      this.mcpRestartCooldownTimer = null;
      if (this.mcpRestartCancelledByRecovery("cooldown_expired")) return;
      this.clearMcpRestartRequest();
      if (this.config.mcp_auto_restart === false || this.authFailureUnresolved || this.mcpServerAlive().alive) return;
      this.armMcpRestartWhenIdle();
    }, Math.max(0, delayMs));
    this.mcpRestartCooldownTimer.unref?.();
  }

  /**
   * Single chokepoint for all three revival triggers (already_idle, idle_edge,
   * stale_timeout) — and therefore the one place worth re-checking reality.
   *
   * The pending flag is armed by a health tick that saw the OLD pid die, and
   * was previously fired without ever looking again. When a CLI legitimately
   * respawns its own MCP child, the replacement is already serving by the time
   * the turn ends — but the idle edge fires inside the ~30s before the next
   * health tick can stand the request down, restarting a healthy instance. One
   * external user was restarted 18 times in two days this way (#663).
   *
   * Re-reading here is safe for every backend: worst case it clears a pending
   * restart that should not have existed.
   */
  private fireMcpRestartRequest(trigger: "already_idle" | "idle_edge" | "stale_timeout"): void {
    if (this.mcpRestartCancelledByRecovery(trigger)) return;
    if (this.mcpRestartCooldownTimer) return;

    // Authoritative re-read — the CLI may have replaced the server since the
    // health tick that armed this.
    if (this.mcpServerAlive().alive) {
      this.logger.info({ trigger }, "MCP revival restart stood down — a live MCP server is already serving");
      this.clearMcpRestartRequest();
      return;
    }

    // Not back yet: give a CLI-driven replacement a bounded moment rather than
    // restarting the instance out from under it. One timer covers all three
    // triggers; a second trigger during the wait is a no-op.
    if (this.mcpRestartGraceTimer) {
      // stale_timeout outranks the idle-gated triggers: it is the backstop for
      // a turn that never ends, so it must not be lost to an in-flight grace.
      if (trigger === "stale_timeout") this.mcpRestartGraceTrigger = "stale_timeout";
      return;
    }
    this.mcpRestartGraceTrigger = trigger;
    this.mcpRestartGraceTimer = setTimeout(() => {
      this.mcpRestartGraceTimer = null;
      const committed = this.mcpRestartGraceTrigger ?? trigger;
      this.mcpRestartGraceTrigger = null;
      if (this.runtimeMonitorsFrozen) { this.clearMcpRestartRequest(); return; }   // S-352 F9
      if (!this.mcpRestartPending) return;
      if (this.mcpRestartCancelledByRecovery(committed)) return;
      if (this.mcpServerAlive().alive) {
        this.logger.info({ trigger: committed }, "MCP revival restart stood down — replacement came up during the grace window");
        this.clearMcpRestartRequest();
        return;
      }
      // Re-check the idle gate. The grace turned what used to be a synchronous
      // decision into a 2s window, and "idle edge, then a queued message lands"
      // is the NORMAL ordering for queued delivery — so without this the
      // restart tears down a turn that started during the wait. Worse than the
      // race it replaced: the #485 proxy reply only runs at turn end, so an
      // in-flight answer would be swallowed with no fallback. Only the
      // 30-minute stale timer may interrupt a live turn, by design.
      //
      // Deliberately does NOT clear pending: the MCP really is gone, so the
      // request must survive to the next idle edge (which re-enters here), and
      // the stale timer keeps running underneath as the backstop.
      if (committed !== "stale_timeout" && !(this.instanceState === "idle" && this.pasteQueueDepth === 0)) {
        this.logger.info({ trigger: committed, instanceState: this.instanceState, pasteQueueDepth: this.pasteQueueDepth },
          "MCP revival restart deferred — the pane went busy during the grace window");
        return;
      }
      // The suspicion was wrong: a real loss. Report it BEFORE asking for the
      // restart — instance-lifecycle's suppression path documents that it
      // assumes the mcp_died notification has already gone out, and this daemon
      // does not survive the restart to send it afterwards.
      this.reportDeferredMcpDeath();
      this.clearMcpRestartRequest();
      this.logger.warn({ trigger: committed }, "Requesting instance restart to revive its MCP server");
      this.emit("mcp_restart_requested", { name: this.name, trigger: committed });
    }, Daemon.MCP_REPLACEMENT_GRACE_MS);
    this.mcpRestartGraceTimer.unref?.();
  }

  /**
   * A recovery is already reshaping the CLI: crash-loop handling
   * (healthCheckPaused), a respawn in flight (spawning), or a pause
   * (isPaused / frozen monitors). Each ends in a fresh CLI — and with it a
   * fresh MCP server — or in supervision ending, where a restart on top would
   * fight the recovery. Either way the revival restart is moot.
   */
  private mcpRestartCancelledByRecovery(trigger: string): boolean {
    if (!(this.healthCheckPaused || this.spawning || this.isPaused || this.runtimeMonitorsFrozen || this.stormWindow?.isActive())) return false;
    this.logger.warn({ trigger }, "MCP revival restart cancelled — instance is already pausing/spawning/recovering");
    this.clearMcpRestartRequest();
    return true;
  }

  /**
   * Emit a dead-MCP report that was held back as a suspected replacement, once
   * it is clear no replacement is coming. Consumes the once-per-pid budget
   * here — deferring was to avoid spending it on a false alarm, not to drop
   * the incident.
   */
  private reportDeferredMcpDeath(): void {
    const pid = this.mcpDeathDeferredForPid;
    if (pid == null || this.mcpDeathNotifiedForPid === pid) return;
    if (this.mcpServerAlive().alive) {
      this.logger.info({ pid }, "Deferred MCP death not reported — a live MCP server is serving");
      this.mcpDeathDeferredForPid = null;
      return;
    }
    const authSuspected = this.authFailureUnresolved;
    const autoRestart = this.config.mcp_auto_restart !== false && !authSuspected;
    this.mcpDeathNotifiedForPid = pid;
    this.lastMcpDeathNotifiedAt = Date.now();
    this.logger.error({ pid, autoRestart, authSuspected },
      "MCP server process is gone — no replacement arrived, instance has no agend tools");
    this.emit("mcp_died", { name: this.name, pid, autoRestart, authSuspected });
  }

  /** Socket-layer answer to pingMcpSockets(); records the pid the server reports. */
  private handleMcpPong(msg: Record<string, unknown>, socket: import("node:net").Socket): void {
    const waiter = this.mcpPingWaiters.get(msg.requestId as number);
    if (waiter) { this.mcpPingWaiters.delete(msg.requestId as number); waiter(true); }
    if (typeof msg.pid === "number") this.socketPids.set(socket, msg.pid);
  }

  /** Live IPC sockets of mcp-server processes that announced THIS instance's session. */
  private liveMcpSockets(): import("node:net").Socket[] {
    const out: import("node:net").Socket[] = [];
    for (const [socket, sessionName] of this.socketSessionNames) {
      if (sessionName === this.name && !socket.destroyed) out.push(socket);
    }
    return out;
  }

  /**
   * MCP liveness with the pid slot as the first opinion and the IPC layer as
   * the authority: a live connection from a server announcing our session is
   * proof that tools are being served, whatever channel.mcp.pid says.
   */
  private mcpServerAlive(): { alive: boolean; source: "pid" | "connection" | "none"; pid?: number } {
    if (this.nativePaneLifecycle) return this.nativePaneLifecycle.mcpProof() === "alive" ? { alive: true, source: "connection" } : { alive: false, source: "none" };
    const status = mcpServerState(this.instanceDir);
    if (status.state === "alive") return { alive: true, source: "pid", pid: status.pid };
    const sockets = this.liveMcpSockets();
    if (sockets.length > 0) return { alive: true, source: "connection", pid: this.socketPids.get(sockets[sockets.length - 1]) };
    return { alive: false, source: "none", pid: status.state === "dead" ? status.pid : undefined };
  }

  /** Point the pid slot at the server that is actually serving, so pid-based readers agree with the IPC layer. */
  private repairMcpPidSlot(pid: number | undefined, reason: string): void {
    if (!pid) return;
    try {
      writeFileSync(join(this.instanceDir, "channel.mcp.pid"), String(pid));
      this.logger.info({ pid, reason }, "channel.mcp.pid repaired to the live MCP server");
    } catch (err) {
      this.logger.debug({ err }, "could not repair channel.mcp.pid");
    }
  }

  /**
   * Active, LLM-free confirmation: ask each live socket to answer a ping at
   * the socket layer. Only logged — the open connection is already the
   * decision; a missing pong means an older mcp-server build or a wedged
   * process, and a truly dead socket closes on its own and drops out of
   * liveMcpSockets() by the next tick.
   */
  private pingMcpSockets(sockets: import("node:net").Socket[]): void {
    for (const socket of sockets) {
      const requestId = ++this.mcpPingSeq;
      const timer = setTimeout(() => {
        if (!this.mcpPingWaiters.delete(requestId)) return;
        this.logger.warn({ pid: this.socketPids.get(socket) }, "connected MCP server did not answer ping within 2s (older mcp-server build, or wedged)");
      }, Daemon.MCP_PING_TIMEOUT_MS);
      timer.unref?.();
      this.mcpPingWaiters.set(requestId, () => {
        clearTimeout(timer);
        this.logger.debug({ pid: this.socketPids.get(socket) }, "MCP server answered ping");
      });
      if (!this.ipcServer?.send(socket, { type: "ping", requestId })) {
        this.mcpPingWaiters.delete(requestId);
        clearTimeout(timer);
      }
    }
  }

  /**
   * Evidence that a server for this instance is serving (mcp_ready, a tool
   * call, a live connection). Stands down any pending revival restart and,
   * if an alarm had already gone out, retracts it.
   */
  private noteMcpProofOfLife(source: "mcp_ready" | "tool_call" | "connection", pid?: number): void {
    this.mcpServedGeneration = this.spawnGeneration;
    const hadAlarm = this.mcpDeathNotifiedForPid != null;
    const hadPending = this.mcpRestartPending || this.mcpDeathDeferredForPid != null;
    if (!hadAlarm && !hadPending) return;
    if (hadPending) this.logger.info({ source, pid }, "MCP server is serving again — standing down the pending revival restart");
    if (hadAlarm) this.emitMcpRecovered(source, pid);
    this.mcpDeathNotifiedForPid = null;
    this.mcpDeathDeferredForPid = null;
    this.clearMcpRestartRequest();
    if (!this.nativePaneLifecycle && pid && mcpServerState(this.instanceDir).state !== "alive") this.repairMcpPidSlot(pid, source);
  }

  private emitMcpRecovered(source: string, pid?: number): void {
    // The retracted alarm was "never connected", not a death: say so.
    if (this.mcpDeathNotifiedForPid === 0) source = "late_connect";
    this.logger.info({ source, pid }, "MCP server recovered — retracting the earlier death report");
    this.emit("mcp_recovered", { name: this.name, source, pid });
  }

  private clearMcpRestartRequest(): void {
    this.mcpRestartPending = false;
    if (this.mcpRestartCooldownTimer) {
      clearTimeout(this.mcpRestartCooldownTimer);
      this.mcpRestartCooldownTimer = null;
    }
    if (this.mcpRestartStaleTimer) {
      clearTimeout(this.mcpRestartStaleTimer);
      this.mcpRestartStaleTimer = null;
    }
    if (this.mcpRestartGraceTimer) {
      clearTimeout(this.mcpRestartGraceTimer);
      this.mcpRestartGraceTimer = null;
    }
    this.mcpRestartGraceTrigger = null;
  }

  private startHealthCheck(): void {
    if (this.runtimeMonitorsFrozen || this.healthCheckTimer) return;
    const { max_retries, backoff, reset_after } = this.config.restart_policy;
    // Liveness monitoring remains active when automatic restart is disabled;
    // otherwise a dead pane leaves its last idle snapshot cached forever.
    const configuredInterval = this.config.restart_policy.health_check_interval_ms ?? 30_000;
    const healthCheckIntervalMs = Math.min(
      60_000,
      configuredInterval > 0 ? configuredInterval : 30_000,
    );

    const scheduleNext = () => {
      if (this.runtimeMonitorsFrozen || this.healthCheckTimer) return;
      this.healthCheckTimer = setTimeout(async () => {
        this.healthCheckTimer = null;
        if (this.runtimeMonitorsFrozen) return;
        // The whole tick is guarded: an unguarded throw in here (a tmux hiccup,
        // ENOSPC on the crash-history write) became an unhandled rejection, which
        // the CLI turned into stopAll() + exit(1) for the ENTIRE fleet, and it also
        // ended this instance's health loop because scheduleNext() sat after the
        // throwing code. Catch, log, and keep checking.
        try {
          if (this.nativePaneLifecycle) {
            if (this.healthCheckPaused) { scheduleNext(); return; }
            const native = this.nativePaneLifecycle, pane = this.tmux;
            const footprintObservedAt=this.footprintEnabled?Date.now():0,footprintOwner=this.footprintEnabled?JSON.stringify(this.interactionOwner()):null;
            const status = await pane?.getPaneStatus();
            if (this.runtimeMonitorsFrozen || native !== this.nativePaneLifecycle || pane !== this.tmux) return;
            if(this.footprintEnabled&&status?.alive&&status.pid&&footprintOwner===JSON.stringify(this.interactionOwner()))this.footprintPane={pid:status.pid,owner:footprintOwner,observedAt:footprintObservedAt,pane};
            const snapshot = native.snapshot?.();
            if (status?.alive === false && snapshot?.state === "exited") {
              this.healthCheckPaused = true;
              this.setProcessStatus(snapshot.exitCode===0?"stopped":"crashed");
              this.emit("native_pane_exited", { name: this.name, snapshot, owner: this.interactionOwner() });
            } else if (status?.alive) this.checkMcpServerAlive();
            scheduleNext(); return;
          }
          // Instance directory removed externally (e.g. `rm -rf ~/.agend/instances/<name>`).
          // Stop the loop permanently — otherwise every tick triggers a respawn, whose
          // writeRotationSnapshot fails with ENOENT and gets caught as "Failed to respawn",
          // spamming errors every ~30s forever.
          if (!measureSyncWork("daemon.healthCheck", () => existsSync(this.instanceDir))) {
            this.logger.warn({ instanceDir: this.instanceDir }, "Instance directory missing — stopping health check");
            this.healthCheckPaused = true;
            this.healthCheckTimer = null;
            this.emitSupervisionEnded("instance directory was removed from disk", "Recreate the instance, or delete it from fleet.yaml.");
            return;
          }
          if (!this.tmux || this.spawning || this.healthCheckPaused) {
            scheduleNext();
            return;
          }
          // Human-readable backend label for logs (e.g. "claude", "kiro-cli")
          const cliLabel = this.backend?.binaryName ?? "CLI";
          const healthTmux = this.tmux;
          const healthOwner = this.interactionOwner();
          const healthCurrent = () => this.tmux === healthTmux
            && sameInteractionOwner(healthOwner, this.interactionOwner())
            && !this.runtimeMonitorsFrozen && !this.healthCheckPaused && !this.spawning
            && !this.isPaused && this.pauseWakeState !== "waking";
          const discardStaleHealth = () => {
            if (healthCurrent()) return false;
            scheduleNext();
            return true;
          };

          const footprintObservedAt=this.footprintEnabled?Date.now():0;
          let paneStatus = await healthTmux.getPaneStatus();
          // Auto-pause intentionally exits the pane process. A health tick that
          // began just before pause must not classify that exit as a crash.
          if (discardStaleHealth()) return;
          if (paneStatus?.alive) {
            if(this.footprintEnabled&&footprintObservedAt>0&&paneStatus.pid)this.footprintPane={pid:paneStatus.pid,owner:JSON.stringify(healthOwner),observedAt:footprintObservedAt,pane:healthTmux};
            // A CLI shutdown also closes its MCP children. Revive tools only for
            // a positively live pane, never while its exit is being classified.
            measureSyncWork("daemon.healthCheck", () => this.checkMcpServerAlive());
            // Capture only a known primary while it lives. No extra tmux call: PID comes
            // from this same status read. Fast/unobserved deaths remain ordinary crashes.
            const key = this.oomSessionKey();
            if (this.cliOomObservation?.key !== key) this.cliOomObservation = null;
            if (paneStatus.pid && key && !this.cliOomObservation) {
              const identity = await observeCliOomIdentity(paneStatus.pid, cliLabel);
              if (discardStaleHealth()) return;
              if (identity && this.oomSessionKey() === key) {
                this.cliOomObservation = { identity, key, owner: healthOwner, tmux: healthTmux };
              }
            }
            this.windowQueryFailureTicks = 0;
            this.stormWindow?.noteWindowAlive(this.name);
            // Instance output.log is fed by tmux pipe-pane and was previously never
            // rotated (only fleet.log / daemon.log were). Cap growth every tick.
            // Fire and forget, on purpose: the size check is one stat, the copy of a
            // 10–100 MiB log runs off the event loop, and this tick must not wait for
            // it (#1161) — scheduleNext() below is not delayed by a rotation.
            if (!this.config.lightweight) {
              void measureSyncWork("daemon.healthCheck", () => rotateLogIfNeededAsync(join(this.instanceDir, "output.log")));
            }
            scheduleNext();
            return;
          }

          // A null status is ambiguous: it can be a transient `tmux list-panes`
          // failure (e.g. tmux busy during a fleet-restart storm) rather than a
          // real exit. Re-confirm once after a short delay before treating it as
          // a crash. A non-null {alive:false} is a definite dead pane (real exit)
          // and needs no recheck.
          if (paneStatus === null) {
            await new Promise(r => setTimeout(r, 1500));
            if (discardStaleHealth()) return;
            paneStatus = await healthTmux.getPaneStatus();
            if (discardStaleHealth()) return;
            if (paneStatus?.alive) {
              this.logger.debug(`[health] ${cliLabel} pane reported gone then alive on recheck — transient query failure, ignoring`);
              this.windowQueryFailureTicks = 0;
              this.stormWindow?.noteWindowAlive(this.name);
              scheduleNext();
              return;
            }
          }

          // tmux marks the PTY dead when its fd closes, before SIGCHLD can fill
          // pane_dead_status. Claude /exit (and any other CLI) can hit this gap.
          // Give the status four bounded re-probes; missing is never exit zero.
          if (paneStatus && !paneStatus.alive && paneStatus.exitCode === undefined) {
            for (let attempt = 0; attempt < 4; attempt++) {
              await new Promise(resolve => setTimeout(resolve, 250));
              if (discardStaleHealth()) return;
              const observed = await healthTmux.getPaneStatus();
              if (discardStaleHealth()) return;
              if (observed) paneStatus = observed;
              if (paneStatus.alive || paneStatus.exitCode !== undefined) break;
            }
            if (paneStatus.alive) {
              this.windowQueryFailureTicks = 0;
              this.stormWindow?.noteWindowAlive(this.name);
              scheduleNext();
              return;
            }
          }

          // paneStatus === null → window gone entirely (e.g. tmux server crash)
          // paneStatus.alive === false → pane dead, exit code available
          const exitCode = paneStatus?.exitCode;
          this.logger.debug({ exitCode }, `[health] pane exited with code: ${exitCode}`);

          // Normal exit (e.g. user Ctrl+C or /exit) — no crash, no respawn
          if (paneStatus && exitCode === 0) {
            // Status 0 is not proof of a clean exit: a codex that hits a quota
            // wall exits 0 too. Capture what it printed before the window goes.
            const output = await this.capturePaneOutput();
            if (discardStaleHealth()) return;
            this.setProcessStatus("stopped");
            this.logPaneDeath(cliLabel, exitCode, output);
            this.logger.info("CLI exited normally (code 0) — pausing health check");
            await healthTmux.killWindow();
            if (discardStaleHealth()) return;
            this.healthCheckPaused = true;
            this.emitSupervisionEnded(
              "the CLI exited normally (code 0)",
              "Nothing crashed — start it again when you need it.",
              0,
            );
            return;
          }
          // Distinguish tmux server crash from single window crash.
          // nullReason records *why* getPaneStatus returned null (for diagnosing
          // whether this was a real window loss or a transient query failure).
          let crashType: "server" | "window" = "window";
          let inWindowLossBurst = false;
          let nullReason: string | undefined;
          if (!paneStatus) {
            const serverAlive = await this.paneHost.sessionExists(this.tmuxSessionName);
            if (discardStaleHealth()) return;
            // A server may have already restarted before this daemon's health
            // tick. The new PID is the durable generation boundary: treat it as
            // a fleet storm even though `has-session` is true again.
            const serverPid = serverAlive ? await this.paneHost.getServerPid(this.tmuxSessionName) : null;
            if (discardStaleHealth()) return;
            const generationChanged = serverAlive && this.stormWindow?.observeServerAlive(serverPid) === true;
            if (generationChanged) this.emit("tmux_server_crash", this.name);
            if (!serverAlive || generationChanged || this.stormWindow?.needsRecovery(this.name)) {
              crashType = "server";
              nullReason = serverAlive ? "server_storm_window_loss" : "server_gone";
              if (!serverAlive) {
                this.logger.error(`tmux server died — all ${cliLabel} windows lost`);
                const distinct = this.stormWindow?.recordServerDead(this.name, [this.name]) ?? true;
                if (distinct) this.emit("tmux_server_crash", this.name);
              } else {
                this.stormWindow?.addAffected(this.name);
              }
              // The fleet breaker owns the delay and extends it on every new
              // server generation. Do not schedule a competing fixed timer.
              await this.stormWindow?.waitForSpawnAllowed();
              if (discardStaleHealth()) return;
            } else {
              // null but server alive: window-level disappearance. Probe whether
              // the window truly no longer exists vs a transient query glitch.
              nullReason = "no_window";
              try {
                const windows = await this.paneHost.listWindowsStrict(this.tmuxSessionName, this.controlClient);
                if (discardStaleHealth()) return;
                this.windowQueryFailureTicks = 0;
                const currentWindowId = this.tmux.getWindowId();
                if (windows.some(w => w.id === currentWindowId)) {
                  // The exact window still exists, so `list-panes` was the query
                  // that glitched. Keep the process/state intact and retry on
                  // the next health tick instead of killing a live Kiro TUI.
                  this.logger.warn(
                    { windowId: currentWindowId },
                    `${cliLabel} pane status unavailable but window is present — deferring crash recovery`,
                  );
                  scheduleNext();
                  return;
                }
                if (windows.some(w => w.name === this.name)) nullReason = "same_name_other_window";
              } catch {
                // A failed window query proves nothing: it used to read as "the
                // window is gone" and respawned a live CLI. Look again next tick,
                // and give up waiting only after WINDOW_QUERY_FAILURE_TICKS in a
                // row (tmux that cannot list windows for that long is unhealthy
                // enough that recovery is the better bet).
                if (++this.windowQueryFailureTicks <= Daemon.WINDOW_QUERY_FAILURE_TICKS) {
                  this.logger.warn({ failures: this.windowQueryFailureTicks },
                    `${cliLabel} window list unavailable — deferring crash recovery`);
                  scheduleNext();
                  return;
                }
                nullReason = "query_error";
              }
              this.windowQueryFailureTicks = 0;
              this.logger.warn({ exitCode, nullReason }, `${cliLabel} window not found (tmux server alive)`);
              // Several instances losing their windows together is ONE event on
              // the host or in tmux, not N crashes (#1127): the first ones to see
              // it respawn as usual; the one that makes it a burst opens the storm
              // window, which caps the recovery rate and folds the notices into
              // one. Later arrivals just join it.
              inWindowLossBurst = (this.stormWindow?.noteWindowLoss(this.name) ?? false)
                || (this.stormWindow?.needsRecovery(this.name) ?? false);
            }
          } else {
            this.logger.warn({ exitCode }, `${cliLabel} process exited`);
          }

          // Capture last output before killing. Best-effort even when the pane is
          // gone (paneStatus null) — gives the crash record something to diagnose
          // from instead of an empty lastOutput.
          let lastOutput: string | undefined;
          try {
            const raw = await healthTmux.capturePaneWithHistory(50);
            // Strip ANSI escape codes for readability
            const cleaned = raw.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, "");
            lastOutput = cleaned.trimEnd() || undefined;
          } catch { /* best effort — pane may already be gone */ }
          if (discardStaleHealth()) return;
          this.setProcessStatus("crashed");
          this.logPaneDeath(cliLabel, exitCode, lastOutput);

          const observed = this.cliOomObservation;
          const key = this.oomSessionKey();
          const oom = paneStatus && exitCode === 137 && observed && observed.key === key
            && observed.tmux === healthTmux && sameInteractionOwner(observed.owner, healthOwner)
            ? await confirmedCliOom(observed.identity, Date.now()) : null;
          if (discardStaleHealth()) return;
          this.cliOomObservation = null;
          const decisionKey = this.oomSessionKey();
          this.consecutiveOoms = consecutiveSessionOoms(this.consecutiveOoms, decisionKey,
            decisionKey === key && oom?.attribution === "self");
          const collateralOom = oom?.attribution === "collateral";
          if (collateralOom) this.logger.warn({ attribution: oom.attribution, pid: oom.pid }, "OOM victim without self-caused proof — preserving session; waiting for memory recovery");
          if (this.consecutiveOoms && this.consecutiveOoms.count >= 2) {
            // Stop supervision, not an idle pause: queued work must not auto-wake
            // the same session. An explicit restart is the person's retry choice.
            // No await after the final captured health owner/session check. The
            // stop is authoritative before observers can see supervision end.
            try {
              writeSessionOomStop(this.instanceDir, { owner: healthOwner, sessionKey: decisionKey!,
                configuration: this.getWorkingStateObservation().configuration, stoppedAt: Date.now(),
                count: this.consecutiveOoms.count, victim: { pid: oom!.pid, at: oom!.at }, evidence: oom!.evidence! });
            } catch {
              // Storage failure cannot revive this CLI in the current process.
              // Say explicitly that a fleet restart cannot yet rely on durability.
              this.sessionOomStopUnpersisted = true;
              this.logger.error("Could not persist session OOM stop; fix storage before restarting the fleet");
            }
            this.healthCheckPaused = true;
            try { this.appendCrashHistory({ exitCode, lastOutput, crashType, reason: "session_oom", oomEvidence: oom!.evidence! }); }
            catch (error) { this.logger.warn({ error }, "Could not append session OOM history"); }
            this.logger.error({ pid: oom!.pid, count: this.consecutiveOoms.count }, "Repeated confirmed CLI OOM — automatic resume stopped; session preserved");
            this.emitSupervisionEnded(`${t("inst.session_oom_stopped")} (${describeSelfOom(oom!.evidence!)})`, t("inst.session_oom_remedy")
              + (this.sessionOomStopUnpersisted ? ` ${t("inst.session_oom_save_failed")}` : ""), exitCode, "session_oom");
            return;
          }

          // Kill the dead window (remain-on-exit keeps it around) before respawn
          if (paneStatus) {
            await healthTmux.killWindow();
            if (discardStaleHealth()) return;
          }

          // Detect claude-code background session conflict — recover without counting as crash
          if (!oom && lastOutput && (lastOutput.includes("background agent") || lastOutput.includes("Session is currently running"))) {
            if (!this.backgroundSessionRecoveryAttempted) {
              this.backgroundSessionRecoveryAttempted = true;
              this.logger.warn("Detected lingering background agent session — starting fresh (no resume)");
              const sidFile = join(this.instanceDir, "session-id");
              try { unlinkSync(sidFile); } catch {}
              this.skipResume = true;
              await new Promise(r => setTimeout(r, 2_000));
              try {
                await this.spawnClaudeWindow();
                this.setProcessStatus("running");
                // #3030: messages a gone CLI still had queued — judged by its transcript, redelivered once or reported.
                void this.reconcileQueuedHandoffs().catch(err => this.logger.warn({ err }, "Queued hand-off reconciliation failed"));
                this.logger.info("Recovered from background session conflict");
                this.emit("crash_respawn", this.name);
              } catch (err) {
                this.logger.error({ err: (err as Error).message }, "Recovery from background session conflict failed");
              }
              // Keep the loop alive: every health-check exit must either
              // scheduleNext() or deliberately set healthCheckPaused. This one
              // did neither, so a recovered instance ran UNMONITORED (while
              // isHealthCheckEffectivelyPaused still said monitoring was on)
              // until the next pause→wake cycle or fleet restart. The next tick
              // does the right thing in both outcomes: a healthy new window
              // passes the alive check, and a failed recovery hits the dead
              // window again with backgroundSessionRecoveryAttempted set — so
              // it falls through to the normal crash handling (crash counting,
              // backoff, supervision_ended when retries are exhausted).
              scheduleNext();
              return; // Don't count as crash
            }
            // Already attempted recovery — fall through to normal crash handling
          }

          // Detect a --continue/--resume failure (no conversation to resume). The
          // session-id file persists across the crash, so a blind respawn would add
          // --continue again and crash in the same way → loop. Clear the session id
          // and skip resume so the next spawn starts fresh. (skipResume also stops
          // saveSessionId below from resurrecting the id from statusline.json.)
          if (!oom && this.paneSaysNoConversation(lastOutput)) {
            this.setSessionAside("cli_reported_no_conversation");
            this.skipResume = true;
          }

          // Append to crash history
          this.appendCrashHistory({ exitCode, lastOutput, crashType, reason: nullReason });

          // A fleet-wide server loss is one infrastructure incident, not N
          // independent CLI crash loops. StormWindow owns its escalation; do
          // not let the same three server generations permanently trip every
          // daemon's per-instance 3-in-5m breaker.
          if (crashType === "server" || inWindowLossBurst) {
            this.crashTimestamps = [];
            this.crashCount = 0;
          }

          if (max_retries <= 0) {
            this.healthCheckPaused = true;
            this.logger.warn(`${cliLabel} window died — automatic restart is disabled`);
            this.emitSupervisionEnded(
              "the CLI died and automatic restart is disabled (restart_policy.max_retries is 0)",
              "Start it manually, or raise max_retries in fleet.yaml.",
            );
            return;
          }

          // Detect rapid crash: sliding window — 3+ crashes in 5 minutes
          if (!collateralOom) this.crashTimestamps.push(Date.now());
          else this.crashTimestamps = [];
          const crashWindowMs = 5 * 60_000;
          this.crashTimestamps = this.crashTimestamps.filter(t => t > Date.now() - crashWindowMs);

          if (this.crashTimestamps.length >= 3) {
            this.healthCheckPaused = true;
            this.logger.error(
              { crashesInWindow: this.crashTimestamps.length, lastExitCode: exitCode ?? null, lastOutput: paneTail(lastOutput) ?? null },
              "3+ crashes in 5 minutes — pausing respawn",
            );
            // Unknown cause is bounded like an ordinary crash, never a
            // self-OOM verdict. Preserve the session for the person's choice.
            if (oom?.attribution === "unknown") { this.stopUnclearOom(exitCode); return; }
            // P1: Persist crash state so next process restart skips resume
            try {
              writeFileSync(join(this.instanceDir, "crash-state.json"), JSON.stringify({
                crashesInWindow: this.crashTimestamps.length,
                lastCrashAt: Date.now(),
                resumeDisabled: true,
              }));
            } catch { /* best effort */ }
            this.emit("crash_loop", this.name);
            return; // don't schedule next — paused
          }

          // Reset crash count if enough time has passed
          if (reset_after > 0 && Date.now() - this.lastCrashAt > reset_after) {
            this.crashCount = 0;
          }

          if (!collateralOom) this.crashCount++;
          this.lastCrashAt = Date.now();

          if (!collateralOom && this.crashCount > max_retries) {
            this.logger.error(
              { crashCount: this.crashCount, maxRetries: max_retries, lastExitCode: exitCode ?? null, lastOutput: paneTail(lastOutput) ?? null },
              "Max crash retries exceeded — not respawning",
            );
            this.healthCheckPaused = true;
            if (oom?.attribution === "unknown") { this.stopUnclearOom(exitCode); return; }
            this.emitSupervisionEnded(
              `it crashed ${this.crashCount} times, exceeding restart_policy.max_retries (${max_retries})`,
              "Check the logs for the cause, then restart it.",
            );
            return; // don't schedule next — given up
          }

          // Calculate backoff delay
          const delay = backoff === "exponential"
            ? Math.min(1000 * Math.pow(2, Math.max(1, this.crashCount) - 1), 60_000)
            : 1000 * Math.max(1, this.crashCount);

          this.logger.warn({ crashCount: this.crashCount, delay }, `${cliLabel} window died — respawning after backoff`);

          await new Promise(r => setTimeout(r, delay));

          try {
            await this.checkpointSessionId();
            // stop() / pause() may have landed while this tick sat in the backoff delay or in the
            // (bounded) session lookup. They only stop LATER ticks; this continuation is already
            // past that check and must not clear the process/window or respawn an instance that
            // was just stopped or paused (#1160 review).
            if (discardStaleHealth()) return;
            // Reset is synchronous for file sources, but Kiro's baseline is
            // read off-thread. Finish it before starting the replacement CLI,
            // otherwise its first work could become part of that baseline.
            if (!await this.resetTranscriptBeforeAdmission()) return;
            if (discardStaleHealth()) return;
            // Kill orphan MCP server from the crashed CLI session.
            // MCP server writes its PID to channel.mcp.pid on startup.
            try {
              const pidFile = join(this.instanceDir, "channel.mcp.pid");
              const pid = parseInt(readFileSync(pidFile, "utf-8").trim(), 10);
              process.kill(pid, "SIGTERM");
              this.logger.info({ pid }, "Killed orphan MCP server");
            } catch { /* no pid file or process already dead */ }
            // Kill any same-name windows before respawn to prevent orphans.
            // Wrapped in try-catch: if tmux server is dead, listWindows throws —
            // must not block spawnClaudeWindow (which calls ensureSession).
            try {
              const windows = await this.paneHost.listWindows(this.tmuxSessionName);
              for (const w of windows) {
                if (w.name === this.name) {
                  const tm = this.paneHost.bind(this.tmuxSessionName, w.id);
                  await tm.killWindow();
                }
              }
            } catch { /* tmux server may be dead — ensureSession in trySpawn will recover */ }
            if (discardStaleHealth()) return;
            // Write snapshot before spawn — consumed only if resume fails
            this.writeRotationSnapshot("crash");
            // Try --resume first; spawnClaudeWindow falls back to fresh session if resume fails
            this.collateralOomRecovery = collateralOom;
            let resumed: boolean;
            try { resumed = await this.spawnClaudeWindow(); }
            finally { this.collateralOomRecovery = false; }
            if (!resumed) {
              // Resume failed → fresh session → inject snapshot for context
              await this.injectSnapshotMessage();
            } else {
              // Clean up stale snapshot — resume restored full context
              try { unlinkSync(join(this.instanceDir, "rotation-state.json")); } catch { /* may not exist */ }
            }
            this.setProcessStatus("running");
            // #3030: messages a gone CLI still had queued — judged by its transcript, redelivered once or reported.
            void this.reconcileQueuedHandoffs().catch(err => this.logger.warn({ err }, "Queued hand-off reconciliation failed"));
            this.logger.info({ resumed }, `Respawned ${cliLabel} window after crash`);
            this.emit("crash_respawn", this.name);
            // Emit the per-instance audit event while the storm is still active
            // so its chat notification is suppressed into the fleet summary.
            // Also the instances that lost their window a moment BEFORE the burst
            // was recognised: they respawned as ordinary crashes but are part of
            // the incident now, and the window cannot close without them.
            if (crashType === "server" || inWindowLossBurst || this.stormWindow?.needsRecovery(this.name)) {
              this.stormWindow?.markRecovered(this.name);
            } else {
              // Not (yet) part of a storm: keep the evidence, in case the next
              // window loss makes this one a member whose recovery is already done.
              this.stormWindow?.noteWindowRecovered(this.name);
            }
          } catch (err) {
            if (this.stopOnUnsupportedCliRespawn(err)) {
              this.healthCheckTimer = null;
              return;
            }
            if (!this.handOffBackendUnreachableRespawn(err)) {
              this.logger.error({ err }, `Failed to respawn ${cliLabel} window`);
            }
          }

        } catch (err) {
          this.logger.error({ err }, "Health check tick failed — continuing");
          // Surface it to the operator, not just the log — a health check that
          // keeps throwing means this instance is no longer being supervised.
          // Throttled: the tick repeats every ~30s, so an unnotified persistent
          // fault would otherwise post twice a minute forever.
          const now = Date.now();
          if (now - this.lastHealthErrorNotifyAt > HEALTH_ERROR_NOTIFY_INTERVAL_MS) {
            this.lastHealthErrorNotifyAt = now;
            this.emit("health_check_error", {
              name: this.name,
              message: err instanceof Error ? err.message : String(err),
            });
          }
          scheduleNext();
          return;
        }
        scheduleNext();
      }, healthCheckIntervalMs);
    };

    scheduleNext();
  }

  /**
   * Publish pane-process availability separately from idle/working/stuck.
   * A dead remain-on-exit pane still contains the old ready prompt, so allowing
   * the pane monitor to capture it would re-create a false idle state.
   */
  /**
   * The CLI was replaced under a running instance by one that cannot run it as
   * configured — kiro-cli auto-updating to a release without the instance's
   * UI/engine (#1109). Every respawn would refuse the same way, so stop
   * supervising and say why instead of failing every 30 seconds.
   */
  private stopOnUnsupportedCliRespawn(err: unknown): boolean {
    if (!(err instanceof UnsupportedCliError)) return false;
    this.healthCheckPaused = true;
    if (err instanceof ResumeBlockedError) {
      this.logger.error({ reason: err.message }, "Not respawning: retained session needs store repair");
      this.emitSupervisionEnded(err.message, err.remedy, undefined, "resume_blocked");
      return true;
    }
    this.logger.error({ reason: err.message }, "Not respawning: the installed CLI cannot run this instance as configured");
    this.emitSupervisionEnded(err.message, "Install a CLI version that supports this instance's configuration, then start it again.", undefined, "cli_unsupported");
    return true;
  }

  /**
   * Announce that this instance is no longer being supervised.  /**
   * Announce that this instance is no longer being supervised.
   *
   * Four health-check exits set `healthCheckPaused = true` and returned without
   * telling anyone: a clean CLI exit, `max_retries <= 0`, crash retries exhausted,
   * and the instance directory being deleted. Only the crash-LOOP case emitted an
   * event, so a fleet could quietly contain a dead instance that still looked fine
   * on the dashboard — while messages routed to it queued or failed with a bare ❌.
   *
   * `crash_loop` already had this treatment; this is the same bridge for the other
   * four, carrying a human-readable cause and the operator's next step.
   */
  private emitSupervisionEnded(reason: string, remedy: string, exitCode?: number, cause?: "cli_unsupported" | "session_oom" | "oom_unclear" | "resume_blocked"): void {
    this.publishWorkingState("supervision_ended");
    this.emit("supervision_ended", {
      name: this.name,
      reason,
      remedy,
      ...(exitCode !== undefined ? { exitCode } : {}),
      ...(cause ? { cause } : {}),
    });
  }

  private setProcessStatus(status: "running" | "crashed" | "stopped"): void {
    if (this.processStatus === status) return;
    this.processStatus = status;
    this.publishWorkingState("process");
    if (status === "running") {
      // A successful crash respawn is a new pane generation. It is ready by
      // this point, so an error gate inherited from the dead pane must not keep
      // the new process from being monitored.
      this.clearErrorRecoveryGate();
      this.startInstanceStateMonitor();
    } else {
      this.stopInstanceStateMonitor();
      // Force the next ready capture to emit a fresh transition after respawn.
      this.instanceState = "working";
    }
    this.broadcastFleetMessage({
      type: "instance_process_state",
      instanceName: this.name,
      status,
      observedAt: Date.now(),
    });
    this.emit("instance_process_state", { name: this.name, status });
  }

  /**
   * Periodically scan PTY output for backend-defined error patterns.
   *
   * State machine to avoid false positives from stale buffer text:
   *   MONITORING → (error pattern match) → WAITING_FOR_RECOVERY → (ready pattern match) → MONITORING
   *
   * Only emits pty_error once per error occurrence. After the agent recovers
   * (ready pattern visible), it goes back to monitoring for new errors.
   */
  private startErrorMonitor(): void {
    if (this.runtimeMonitorsFrozen || this.errorMonitorTimer) return;
    const patterns = this.backend?.getErrorPatterns?.() ?? [];
    if (!this.tmux) return;
    if (!this.backend) return; // lightweight mode has no backend
    const readyPattern = this.backend.getReadyPattern();
    const busyPattern = this.backend.getBusyPattern?.() ?? null;
    // #4761: a lightweight instance (a ClassicBot room) skips the non-essential subsystems, but not its CLI's runtime
    // dialogs: without this poller a dialog AgEnD answers by itself (agy's feedback survey) was only reported as parked,
    // and the agent waited for a person. It runs the dialog part alone; the error, prompt, process, sign-in and nudge
    // detectors stay off for it, as before.
    const dialogsOnly = this.config.lightweight === true;

    this.errorMonitorTimer = setInterval(async () => {
      if (!this.tmux || this.spawning || this.deliveryWritesStopping) return;
      const pollTmux = this.tmux;
      // This poll belongs to the spawn and the monitors it started under. Every await below can outlive them (a stop,
      // a pause, a respawn); a stale poll must not touch state a newer one owns, so it checks before committing.
      const pollSpawn = this.spawnGeneration;
      const pollFence = this.launchFenceEpoch;
      const pollOwner = this.interactionOwner();
      const captureOrder = ++this.interactionCaptureSerial;
      const captureMono = performance.now();
      const stale = (): boolean => pollSpawn !== this.spawnGeneration || pollFence !== this.launchFenceEpoch
        || !sameInteractionOwner(pollOwner, this.interactionOwner()) || this.runtimeMonitorsFrozen || this.spawning
        || this.deliveryWritesStopping || this.tmux !== pollTmux;
      let scanStartedAt: number | null = null;
      const endScan = () => { if (scanStartedAt !== null) noteSyncWork("daemon.errorMonitorScan", scanStartedAt); scanStartedAt = null; };
      try {
        const alive = await pollTmux.isWindowAlive();
        if (stale()) return;
        if (!alive) return;

        const captureAt = Date.now();
        const pane = await pollTmux.capturePane();
        // The scan of this pane is synchronous until it answers a dialog (an await) or ends: attributed (#1235).
        scanStartedAt = performance.now();
        if (stale()) return;
        if (!dialogsOnly) this.trackUnrecognisedPrompt(pane, captureMono, this.instanceStateLastOutputAt > 0 && this.instanceStateLastOutputAt >= captureAt);
        // The backend's dialogs, and #1691's catch-all while an unrecognised prompt is active (decided just above).
        const dialogs = this.runtimeDialogs();
        if (this.instanceStateLastOutputAt > 0 && this.instanceStateLastOutputAt >= captureAt) {
          this.unverifyInteraction(captureMono, captureOrder);
        } else {
          if (!this.observeInteractionPane(pane, captureAt, captureMono, dialogs, captureOrder)) return;
        }
        if (!dialogsOnly) { this.takeNudgeBaselines(pane, patterns); this.tickCapacityNudge(pane); }
        const inputBlockedDialog = this.updateInputBlockedState(pane, dialogs);

        // A sign-in screen that appears AFTER the startup scan ended (first run:
        // theme → login can take longer than its budget) is the same auth
        // incident the scan reports. Structural predicate only — the loose
        // patterns are for a fresh startup pane, not a long-lived transcript.
        const loginFlow = LOGIN_FLOWS[this.config.backend ?? "claude-code"];
        if (!dialogsOnly && loginFlow?.loginScreenActive && this.reportLoginScreen(pane)) return;

        const interactivePrompt = dialogsOnly || dialogs.some(d => d.humanOnly && Daemon.dialogMatches(d, pane)) ? null : this.interactivePromptDetector.observe(
          pane,
          Date.now(),
          this.instanceStateLastOutputAt,
        );
        if (interactivePrompt) {
          this.logger.warn(interactivePrompt, "Interactive terminal prompt is waiting for human input");
          // M-2269: the prompt as it was on screen, from this capture, for the Log.
          const screen = dialogScreenText(pane);
          this.emit("interactive_prompt", { name: this.name, ...interactivePrompt, ...(screen ? { screen } : {}) });
          // A prompt is not an error and must not enter the PTY recovery gate.
          // Continue scanning real errors in this same snapshot.
        }

        // If a backend can derive activity from this exact pane, trust its
        // explicit null (tool completed) instead of falling back to a possibly
        // stale transcript activity from the previous scan.
        const paneActivity = this.backend?.getPaneActivity
          ? this.backend.getPaneActivity(pane)
          : this.currentActivity;
        const hasPendingWork = this.pendingWork.hasPendingWork();
        if (!hasPendingWork) this.blockingProcessDetector.reset();
        const blockingProcess = !dialogsOnly && hasPendingWork && !inputBlockedDialog
          ? this.blockingProcessDetector.observe(pane, paneActivity, Date.now())
          : null;
        if (blockingProcess) {
          // Reuse the hang-notification bridge: it offers explicit Restart/Wait
          // choices and, unlike pty_error, does not retire a still-useful Cancel
          // button merely because a foreground process owns stdin.
          this.logger.warn(blockingProcess, "Foreground process is blocking the agent input loop");
          this.hangDetector?.emit("hang", { unchangedForMs: blockingProcess.blockedForMs });
        }

        // Auto-dismiss runtime dialogs (e.g. Codex rate limit model switch, or
        // Claude's session-resume prompt painted after the startup scan moved
        // on). Runtime table only: startup patterns are loose on purpose and
        // must never send keys into an ordinary transcript.
        let blockingSeen: RuntimeDialog | null = null;
        let answersBackedOff = false;
        for (const dialog of dialogs) {
          if (!Daemon.dialogMatches(dialog, pane)) continue;
          this.noteCodexReserveDialog(dialog, pane);
          this.noteLiveIncidentDialog(dialog, pane);
          if (dialog.blocksDelivery || dialog.holdOnly) blockingSeen = dialog;
          if (dialog.holdOnly) {
            // Recognised, deliberately not answered; trackDialogParked reports it. Why an automatic answer passed it by
            // is logged once, when this hold begins (#2893).
            if (this.heldReasonLoggedKey !== Daemon.dialogKey(dialog)) {
              const reason = Daemon.heldReasonOf(dialog, pane);
              if (Object.keys(reason).length) {
                this.heldReasonLoggedKey = Daemon.dialogKey(dialog);
                this.logger.warn({ description: dialog.description, ...reason }, "Runtime dialog held — not auto-answering");
              }
            }
            break;
          }
          // Reported as ignoring the daemon: the SAME request (the identity the count was made on — verbatim, the
          // backend's own when it names one) is answered only once per DIALOG_ANSWER_BACKOFF_MS. Anything else — another
          // request, an unexplained difference, the dialog gone — is not held back here; the answer path below ends or
          // keeps the episode by its own rules.
          const episode = this.dialogAnswers;
          // A wall clock that moved BACKWARDS since the last answer (NTP step, VM resume) gives a negative elapsed time:
          // the backoff has expired, not "not started" — held to it, the answers would stop until the clock caught up.
          const sinceLastAnswer = episode ? Date.now() - episode.lastAnswerAt : 0;
          if (episode?.reported && episode.key === Daemon.answerKey(dialog)
            && episode.screen === Daemon.screenOf(dialog, pane)
            && sinceLastAnswer >= 0 && sinceLastAnswer < DIALOG_ANSWER_BACKOFF_MS) {
            answersBackedOff = true;
            continue;
          }
          const autoKey = dialog.autoResolutionKey;
          if (dialog.verifyAfterKeys && autoKey
            && ((this.hasAutoDialogClaim(dialog) && !this.retrySafeDue(dialog)) || this.retrySafeHeld(dialog))) {
            // A previous poll sent the safety choice but the CLI has not
            // repainted yet. Never send another Enter into the same screen
            // (a retrySafe dialog's keys may be re-sent: retrySafeDue).
            continue;
          }
          // These keys go straight into the pane. Sent while a message delivery is
          // mid-transaction, an `Escape` wipes the pasted text and an `Enter`
          // submits it half-composed — the user sees a message that vanished. Skip
          // (not queue) when the pane is busy: this poller runs every 5s, and the
          // dialog will still be on screen next tick.
          let resolved = false;
          let answered = false;
          let followUpFailure = "capture-failed";
          endScan();
          const dismissed = await this.paneWriteLock.tryRun(async () => {
            // Re-read under the lock: the first capture may have gone stale
            // while a delivery was finishing. A stale danger menu must never
            // receive a blind key sequence.
            const currentAt = Date.now();
            const currentMono = performance.now();
            const currentOrder = ++this.interactionCaptureSerial;
            const currentPane = await pollTmux.capturePane();
            // Every await below can outlive the spawn / monitors this poll started under: after each one, before
            // any state is touched or any further key is sent, `stale()` (fixed at the poll's start) is asked again.
            if (stale()) return;
            if (!Daemon.dialogMatches(dialog, currentPane)) {
              if (this.instanceStateLastOutputAt >= currentAt && this.instanceStateLastOutputAt > 0) {
                this.unverifyInteraction(currentMono, currentOrder);
                return;
              }
              if (!this.observeInteractionPane(currentPane, currentAt, currentMono, dialogs, currentOrder)) return;
              this.updateInputBlockedState(currentPane, dialogs);
              this.endDialogEpisode();                       // somebody (or the CLI) already cleared it: that screen is over
              return;
            }
            // What is being answered: the request's identity when the backend can name it (verbatim, without whatever
            // ticks around it), else the whole screen.
            const before = Daemon.screenOf(dialog, currentPane);
            // Another request since the last answer: the count and the report belong to that one. Its parked clock goes
            // too only when the backend vouches for the identity — an unrecognised difference (a timer, a spinner) is
            // not evidence that the old request was answered, and the one-minute fallback must keep running.
            if (this.dialogAnswers?.key === Daemon.answerKey(dialog) && this.dialogAnswers.screen !== before) this.endDialogEpisode(dialog.requestIdentity !== undefined);
            if (dialog.verifyAfterKeys && autoKey
              && ((this.hasAutoDialogClaim(dialog) && !this.retrySafeDue(dialog)) || this.retrySafeHeld(dialog))) return;
            if (dialog.verifyAfterKeys && autoKey) this.claimAutoDialog(dialog);
            this.noteRetrySafeSend(dialog);
            this.logger.info(Daemon.answerDetailOf(dialog, currentPane), `Auto-dismissing runtime dialog: ${dialog.description}`);
            const SPECIAL_KEYS = new Set(["Up", "Down", "Enter", "Escape", "Right", "Left"]);
            for (const [keyIndex, key] of dialog.keys.entries()) {
              if (stale()) return;
              // M-4417 (Prism #5144): a proof-bearing answer's baseline first, then the screen read and checked at the key —
              // fresh (not the earlier capture) whatever the pane lifecycle, since the read in between takes time.
              const proofKey = keyIndex === dialog.keys.length - 1 && !!dialog.answerConfirmed;
              if (proofKey) { await this.takeAnswerBaseline(dialog, pollTmux); if (stale()) return; }
              const keyScreen = this.nativePaneLifecycle || proofKey ? await pollTmux.capturePane() : currentPane;
              if (stale() || !Daemon.dialogMatches(dialog, keyScreen)) return;
              let sent = false;
              if (SPECIAL_KEYS.has(key)) {
                sent = await (this.nativePaneLifecycle ? pollTmux.sendSpecialKey(key as "Enter" | "Escape" | "Up" | "Down" | "Right" | "Left", undefined, { kind: "dialog", screen: keyScreen }) : pollTmux.sendSpecialKey(key as "Enter" | "Escape" | "Up" | "Down" | "Right" | "Left"));
              } else if (dialog.literalKeys) {
                sent = await (this.nativePaneLifecycle ? pollTmux.sendKeys(key, { kind: "dialog", screen: keyScreen }) : pollTmux.sendKeys(key)); // typed, no Enter (#2872)
              } else {
                sent = await pollTmux.pasteText(key, this.systemPasteOptions());
              }
              // M-4044: the last key was accepted: a one-time answer is spent at once — before the stale check and any
              // wait, so a freeze or a stale poll cannot leave it authorized, whatever the screen does next.
              if (sent && keyIndex === dialog.keys.length - 1) this.noteDialogAnswered(dialog);
              if (stale()) return;
              if (sent && keyIndex === dialog.keys.length - 1) {
                answered = true;
                const notice = dialog.postDismissNotice;
                // M-4268: owed whatever input arrived around the key: one notice per denial episode (a second denial
                // while one is owed replaces it; the text is the same).
                if (notice?.retryAfterDismissal) {
                  this.pendingDialogNotice = {
                    ...notice, dialog: dialog.description, answeredMono: performance.now(), loggedReasons: new Set(), current: () => !stale(),
                  };
                }
              }
              if (!sent) {
                if (dialog.verifyAfterKeys && autoKey && !dialog.oncePerLaunch) {
                  this.autoResolvedDialogGeneration = 0;
                  this.autoResolvedDialogKey = null;
                }
                this.breakAnswerStreak(dialog);
                return;
              }
              await new Promise(r => setTimeout(r, 200));
              if (stale()) return;
            }
            if (dialog.verifyAfterKeys) {
              const afterKeysAt = Date.now();
              const afterKeysMono = performance.now();
              const afterKeysOrder = ++this.interactionCaptureSerial;
              let afterKeysPane: string;
              try { afterKeysPane = await pollTmux.capturePane(); } catch {
                if (!stale()) this.unverifyInteraction(afterKeysMono, afterKeysOrder);
                return;
              }
              if (stale()) return;
              const dialogStillActive = dialog.inputBlocked
                ? dialogs.some(candidate => candidate.inputBlocked && Daemon.dialogMatches(candidate, afterKeysPane))
                : Daemon.dialogMatches(dialog, afterKeysPane);
              if (dialogStillActive) {
                followUpFailure = "dialog-still-present";
                return;
              }
              if (this.instanceStateLastOutputAt >= afterKeysAt && this.instanceStateLastOutputAt > 0) {
                this.unverifyInteraction(afterKeysMono, afterKeysOrder);
                followUpFailure = "capture-watermark";
                return;
              }
              followUpFailure = "observer-rejected";
              if (!this.observeInteractionPane(afterKeysPane, afterKeysAt, afterKeysMono, dialogs, afterKeysOrder)) return;
              this.updateInputBlockedState(afterKeysPane, dialogs);
              followUpFailure = "paste-failed";
              if (dialog.postDismissNotice?.retryAfterDismissal) {
                await this.deliverPendingDialogNotice();
                resolved = true; // The pending notice owns and logs its own delivery result.
              } else if (dialog.postDismissNotice) {
                resolved = await this.submitSystemPaste(dialog.postDismissNotice.text, dialog.postDismissNotice.label);
              } else {
                resolved = true;
              }
              if (dialog.dismissIncident) this.emitDismissIncident(dialog);
            } else if (dialog.keys.length > 0) {
              // Did the keys take? Read the pane again. The same request still there is an answer that did nothing. A request
              // the backend names as DIFFERENT (the next queued one), or no dialog at all, means it took. Without a
              // backend-named identity any difference on the screen (a ticking timer) proves nothing either way: nothing
              // is reported and the parked clock is left alone. Two requests that look exactly alike cannot be told apart.
              await new Promise(r => setTimeout(r, DIALOG_ANSWER_SETTLE_MS));
              const afterPane = await pollTmux.capturePane();
              if (stale()) return;                           // (nothing was touched since the last check: only a read)
              const stillThere = Daemon.dialogMatches(dialog, afterPane);
              const same = stillThere && Daemon.screenOf(dialog, afterPane) === before;
              this.noteDialogAnswer(dialog, same ? "ignored" : (!stillThere || dialog.requestIdentity) ? "took" : "unproven", before);
            } else {
              this.breakAnswerStreak(dialog);
            }
          });
          if (stale()) return;                                // the answer-and-look outlived its spawn / monitors: it commits nothing
          if (!dismissed) {
            this.breakAnswerStreak(dialog);
            this.logger.info({ dialog: dialog.description }, "Dialog dismissal deferred — pane write in flight");
          } else if (dialog.verifyAfterKeys && answered && !resolved) {
            this.logger.warn({ dialog: dialog.description, reason: followUpFailure }, "Safety dialog choice was sent but follow-up failed");
          }
          this.trackDialogParked(blockingSeen, pane);
          return; // Dialog handled (or deliberately deferred): skip error checks this cycle
        }
        // Reached only when no dialog was answered this poll (none on screen, a fenced one, or one waiting out its
        // backoff): unless it is the one backing off, the screen that was being answered is gone, and the next dialog is
        // a new one.
        if (!answersBackedOff && this.dialogAnswers) { this.dialogAnswers = null; this.retireParkedNotice("answer"); }
        this.trackDialogParked(blockingSeen, pane);
        this.trackRemoteCard(blockingSeen, pane, captureMono);
        if (!blockingSeen && this.pendingDialogNotice) {
          endScan();
          await this.paneWriteLock.tryRun(() => this.deliverPendingDialogNotice());
          if (stale()) return;
        }
        if (blockingSeen || dialogsOnly) return; // held dialog: skip error checks this cycle (a lightweight instance: always)

        this.evaluateErrorPatterns(pane, patterns, readyPattern, Date.now(), busyPattern);
      } catch {
        if (!stale()) this.unverifyInteraction(captureMono, captureOrder);
        // capturePane can fail if window is transitioning — ignore
      } finally {
        endScan();
      }
    }, 5_000); // Check every 5 seconds (runtime dialogs need fast response)
  }

  /** Called under the pane write lock. A possibly delivered paste spends the notice even if submission is uncertain. */
  private async deliverPendingDialogNotice(): Promise<void> {
    const notice = this.pendingDialogNotice;
    if (!notice) return;
    const retire = () => {
      if (this.pendingDialogNotice === notice) this.pendingDialogNotice = null;
    };
    if (!notice.current()) {
      retire();
      this.logger.warn({ dialog: notice.dialog, reason: "pane-replaced" }, "Safety dialog notice dropped");
      return;
    }
    const current = () => this.pendingDialogNotice === notice && notice.current();
    const ageMs = () => Math.round(performance.now() - notice.answeredMono);
    // M-4270: a busy pane fails every scan for the same reason: say it once per notice. The notice has no age bound, as
    // dropping it would leave the agent believing the person refused: a late delivery is logged with its age instead.
    const logOnce = (reason: string, fields: Record<string, unknown> = {}) => {
      // A paste that may have gone through is its own outcome: never folded into an earlier failure of the same reason.
      const key = fields.mayHavePasted ? `${reason}:may-have-pasted` : reason;
      if (notice.loggedReasons.has(key)) return;
      notice.loggedReasons.add(key);
      if (reason === "composer-not-empty") {
        this.logger.info({ dialog: notice.dialog, reason, ageMs: ageMs() }, "Safety dialog notice waiting for an empty input box");
      } else {
        this.logger.warn({ dialog: notice.dialog, reason, ageMs: ageMs(), ...fields }, "Safety dialog notice follow-up failed");
      }
    };
    try {
      if (await this.transcriptMonitor?.pollIncrement() === false) return;
    } catch {
      if (current()) logOnce("transcript-read-failed");
      return;
    }
    if (!current()) return;

    const captureAt = Date.now();
    const captureMono = performance.now();
    const order = ++this.interactionCaptureSerial;
    let reason = "capture-failed";
    let mayHavePasted = false;
    let submitted = false;
    const fresh = () => {
      if (!this.instanceStateLastOutputAt || this.instanceStateLastOutputAt < captureAt) return true;
      reason = "capture-watermark";
      return false;
    };
    const accept = (pane: string): boolean => {
      if (!fresh()) return false;
      const dialogs = this.runtimeDialogs();
      if (dialogs.some(d => (d.blocksDelivery || d.inputBlocked || d.holdOnly) && Daemon.dialogMatches(d, pane))) {
        reason = "dialog-still-present";
        return false;
      }
      reason = "observer-rejected";
      if (!this.observeInteractionPane(pane, captureAt, captureMono, dialogs, order)) return false;
      const input = this.inputRegion(pane);
      reason = "composer-unreadable";
      if (!input) return false;
      // M-4268: a draft or queued text in the box waits its turn: the notice stays owed and a later scan pastes it.
      reason = "composer-not-empty";
      if (input.text.trim() || input.collapsedPastes || input.queued) return false;
      reason = "paste-failed";
      return true;
    };
    try {
      submitted = await this.submitSystemPaste(notice.text, notice.label, { current, accept, beforePaste: fresh }, undefined, outcome => {
        mayHavePasted = outcome === "possibly-sent";
      });
    } finally {
      if (current() && !submitted) logOnce(reason, { mayHavePasted });
      if ((submitted || mayHavePasted) && notice.loggedReasons.size) {
        this.logger.info({ dialog: notice.dialog, ageMs: ageMs(), submitted }, "Safety dialog notice delivered after a wait");
      }
      if (submitted || mayHavePasted) retire();
    }
  }

  /** Evaluate one pane snapshot. Kept synchronous so state-machine edges are unit-testable. */
  private evaluateErrorPatterns(
    pane: string,
    patterns: ErrorPattern[],
    readyPattern: RegExp,
    now = Date.now(),
    busyPattern: RegExp | null = null,
  ): void {
    if (this.staleAuthIssue()) return; // Ready chrome and recovery deadlines cannot repair this process.
    // Count occurrences across the WHOLE pane (not just text after the last
    // ready prompt). One shared counter (the static below): arm requires
    // count > baseline, so a drifted clone here would silently gate nudges.
    const countMatches = (pattern: RegExp): number => Daemon.countOccurrences(pattern, pane);
    // Same veto as the state machine: a backend whose ready marker is permanently
    // on screen would otherwise "recover" on the very first tick after the error,
    // rebaselining the occurrence count while the error is still displayed — one
    // notification, a false recovery log, then silence.
    const looksReady = (): boolean => !busyPattern?.test(pane) && readyPattern.test(pane);
    const codexLivePane = this.isCodexLivePaneSnapshot(pane);
    const rebasedSeededBaselines = new Set<string>();

    // The baseline belongs to the resumed transcript, not the empty startup
    // frame from the replacement tmux window. Keep it as a floor until resume
    // presents a live composer, then rebase to the lower of the pane's actual
    // count and the seed. Any higher count already includes a new occurrence,
    // which the normal scan below must still report.
    if (codexLivePane && this.seededErrorCountBaselines.size > 0) {
      for (const [key, seed] of this.seededErrorCountBaselines) {
        const ep = patterns.find(candidate => Daemon.errorPatternKey(candidate) === key);
        if (ep) this.lastErrorCount.set(key, Math.min(countMatches(ep.pattern), seed));
        this.seededErrorCountBaselines.delete(key);
        // Do not let the generic scrolling-count path repeat this rebase if the
        // live-pane assignment above is removed or changed (#949 mutation guard).
        rebasedSeededBaselines.add(key);
      }
    }

    // #2795: an auth match the token-free check has not judged yet holds the other detectors, as the armed gate did
    // before: a real auth failure's text also matches generic patterns (kiro's "having trouble responding"). It is not
    // an error state — nobody is warned — and it is bounded like the gate.
    if (this.unverifiedAuthMatch?.gate) {
      if (now - this.unverifiedAuthMatch.at < Daemon.ERROR_RECOVERY_TIMEOUT_MS) return;
      this.unverifiedAuthMatch = null;
    }

    // State: waiting for recovery. A missing/outdated ready pattern must not
    // suppress every future error forever, so the gate has a hard deadline.
    if (this.errorWaitingForRecovery) {
      if (looksReady()) {
        const downtime = Math.round((now - this.errorDetectedAt) / 1000);
        // Re-baseline EVERY pattern, not just the one that fired. Patterns
        // legitimately overlap — kiro prints one header ("having trouble
        // responding") above the specific cause — and only the first match is
        // reported before the `break`, leaving the others at a stale baseline.
        // Rebasing just the active one meant the first scan after recovery saw
        // count > seen on the very text we already reported and fired a second,
        // contradictory notification ("Rate limit") for an incident the user had
        // just been told about. Recovery means the pane is now history, so all
        // of it is history. Deliberately NOT done at detection time: a pattern
        // skipped for cooldown must keep its count unconsumed so it can still
        // fire once that cooldown expires.
        for (const ep of patterns) {
          const seen = countMatches(ep.pattern);
          // Only patterns actually present in the pane. Storing zeros would be a
          // no-op for detection (count 0 === absent) but grows the map with an
          // entry per pattern per recovery.
          if (seen > 0) this.lastErrorCount.set(Daemon.errorPatternKey(ep), seen);
        }
        // M-4293: a ready prompt is no repair for a CLI whose sign-in ended (Claude's own record): it still holds.
        if (!this.claudeSignInLostIssue()) this.authFailureUnresolved = false;
        this.clearErrorRecoveryGate();
        this.logger.info({ downtime_s: downtime }, "PTY error recovered — agent is ready again");
        this.emit("pty_recovered", { name: this.name, downtime_s: downtime });
        return;
      }
      if (now <= this.errorRecoveryDeadlineAt) return;

      // Re-arm the active occurrence as a reminder. Without lowering its
      // baseline, clearing the gate alone would still leave count === seen and
      // could never satisfy the promised post-timeout re-notification.
      const active = patterns.find(ep => Daemon.errorPatternKey(ep) === this.activeErrorPatternKey);
      if (active) {
        const key = Daemon.errorPatternKey(active);
        const count = countMatches(active.pattern);
        if (count > 0) this.lastErrorCount.set(key, count - 1);
      }
      this.logger.warn({ errorType: this.lastDetectedErrorType }, "PTY error recovery deadline expired — resuming error scan");
      this.clearErrorRecoveryGate();
    }

    // A model_error deferred mid-turn: the turn is over (or the pane left
    // "working"), so decide now — still on screen means the CLI gave up and
    // the user must act; gone means a retry got past it and nobody needs to know.
    if (this.pendingModelErrorKey && this.instanceState !== "working") {
      const key = this.pendingModelErrorKey;
      this.pendingModelErrorKey = null;
      const ep = patterns.find(candidate => Daemon.errorPatternKey(candidate) === key);
      if (ep && ep.pattern.test(pane)) {
        this.emitErrorPattern(ep, key, pane, now);
        return;
      }
      this.logger.debug({ errorKey: key }, "Deferred model_error cleared before idle — dropped");
    }

    // State: monitoring — count-based new-error detection over the full pane.
    for (const ep of patterns) {
      const key = Daemon.errorPatternKey(ep);
      const count = countMatches(ep.pattern);
      let seen = this.lastErrorCount.get(key) ?? 0;
      const afterInput = this.quotaOccurrencesAfterInput(pane, ep);
      // Only a new echo of our acknowledged input can re-arm a same-count replacement. Old rows before that echo,
      // an ambiguous/missing marker or a superseded input owner retain the ordinary count-based decision.
      const newQuotaAfterInput = !!afterInput && afterInput.count > (afterInput.input.reported.get(key) ?? 0);
      if (newQuotaAfterInput) seen = Math.min(seen, count - 1);

      // #2282: a resumed exhausted429 row is history, not even a new
      // notification/failover incident; so is a resumed codex workspace-limit row
      // (#2844: a wake must not pause again on it). Wait for the first live
      // composer to establish its baseline; later appended occurrences remain eligible.
      if ((ep.type === "rate_limit" && ep.action === "nudge_continue") || ep.historyUntilLiveComposer) {
        const baseline = this.nudgeBaselines?.get(key);
        if ((baseline === undefined || count <= baseline) && !(ep.type === "stale_auth" && newQuotaAfterInput)) {
          if (baseline !== undefined) this.lastErrorCount.set(key, count);
          continue;
        }
      }

      // The generic Codex usage-limit line remains in scrollback after the
      // user selects Luna Reserve. What proves that is NOT a live composer —
      // codex paints one after a plain hit too, and the old live-composer guard
      // therefore swallowed every real hit (#1103) — but AgEnD having seen the
      // Luna Reserve menu in this spawn. Occurrences up to that point are the
      // incident we already handled; anything beyond is a new hit and goes on to
      // the lifecycle, whose usage probe decides (available / reserve / exhausted).
      if (Daemon.isCodexUsageLimitPause(ep)) {
        const ack = this.codexReserveAck;
        if (ack && ack.generation === this.spawnGeneration && count <= ack.count && !newQuotaAfterInput) {
          // The handled incident's lines can scroll out of the capture buffer as
          // the reserve session talks on. Lower the proof (and the occurrence
          // baseline) with them: otherwise `count <= ack.count` would keep
          // swallowing a NEW hit — the reserve running out — until it exceeded
          // the menu-time count, and it would never reach the lifecycle probe.
          if (count < ack.count) ack.count = count;
          this.lastErrorCount.set(key, count);
          this.logger.debug({ decision: "ignore", evidence: "reserve-menu-seen", count, acknowledged: ack.count },
            "codex usage-limit: stale text of the handled Luna Reserve incident");
          continue;
        }
        if (count > seen) {
          this.logger.info({ decision: "candidate", evidence: ack && ack.generation === this.spawnGeneration ? "new-hit-after-reserve" : "no-reserve-proof", count, livePane: codexLivePane },
            "codex usage-limit: new occurrence — handing to the quota probe");
        }
      }

      if (count <= seen) {
        // Occurrences scrolled out of the capture buffer → lower the baseline
        // so a future re-occurrence still counts as new (no permanent suppress).
        // A seeded Codex count stays a floor until resume reaches a live composer;
        // an empty startup frame is not evidence that its history scrolled away.
        if (count < seen && !this.seededErrorCountBaselines.has(key) && !rebasedSeededBaselines.has(key)) {
          this.lastErrorCount.set(key, count);
        }
        continue;
      }

      // count > seen → a NEW occurrence of this exact pattern appeared.
      // Leave a cooldown-suppressed count unconsumed so it can fire once the
      // cooldown expires, but continue scanning unrelated patterns this cycle.
      if (!ep.skipCooldown) {
        const lastNotified = this.lastErrorNotifiedAt.get(key) ?? 0;
        if (now - lastNotified < Daemon.ERROR_COOLDOWN_MS) {
          this.logger.debug({ errorType: ep.type }, "PTY error suppressed (cooldown active)");
          continue;
        }
      }
      if (ep.action === "failover" && now - this.lastFailoverAt < Daemon.FAILOVER_COOLDOWN_MS) {
        this.logger.debug({ errorType: ep.type }, "PTY error suppressed (failover cooldown active)");
        continue;
      }

      this.lastErrorCount.set(key, count);
      if (afterInput) afterInput.input.reported.set(key, Math.max(afterInput.input.reported.get(key) ?? 0, afterInput.count));

      // M-4093: a low-usage reminder ("less than 5% of your weekly/5h limit left") is not an error. The CLI keeps
      // working, so it arms no recovery gate, fails no Hub answer, and does not end the scan: codex prints its weekly
      // and 5h warnings together, and each is recorded once here instead of the second being rebaselined away.
      if (ep.quotaAdvisory) {
        this.emitQuotaAdvisory(ep, key, pane, now);
        continue;
      }

      // Kiro's `auto` model picks a concrete model per turn and reroutes around
      // a temporarily unavailable one on its own — telling the user to run
      // /model would ask them to fix something the CLI is already handling.
      if (ep.type === "model_error" && ep.action === "notify" && this.config.model === "auto") {
        this.logger.debug({ errorType: ep.type }, "model_error suppressed — model 'auto' reroutes on its own");
        continue;
      }
      // A mid-turn model error is often a transient the CLI retries past. Hold
      // the notification until the turn ends and notify only if the error is
      // still on the idle screen (see the deferred check above).
      if (ep.type === "model_error" && ep.action === "notify" && this.instanceState === "working") {
        this.pendingModelErrorKey = key;
        this.logger.debug({ errorType: ep.type }, "model_error deferred — instance is mid-turn, re-checking at idle");
        continue;
      }

      this.emitErrorPattern(ep, key, pane, now);
      break; // Only handle first unsuppressed new error per scan
    }
  }

  /**
   * #2872: the incident a dialog stood for, once AgEnD's own keys closed it (RuntimeDialog.dismissIncident). It skips
   * the usage check (the modal was the proof) and arms no pane gate: nothing on screen is its evidence, so nothing
   * stale can raise it again.
   */
  private emitDismissIncident(dialog: RuntimeDialog): void {
    const inc = dialog.dismissIncident!;
    this.logger.warn({ errorType: inc.type, action: inc.action, dialog: dialog.description }, `Dialog incident: ${inc.message}`);
    this.emit("pty_error", { name: this.name, type: inc.type, action: inc.action, message: inc.message, skipUsageVerify: true,
      ...(inc.notice ? { notice: inc.notice } : {}) });
  }

  /** M-4093: record one low-usage reminder. No gate, no Hub answer failure: the turn it appeared in goes on. */
  private emitQuotaAdvisory(ep: ErrorPattern, key: string, pane: string, now: number): void {
    this.lastErrorNotifiedAt.set(key, now);
    const message = this.resolveErrorMessage(pane, ep);
    this.logger.info({ errorType: ep.type, action: ep.action }, `Low-usage reminder on the pane: ${message}`);
    const { notice: noticeOf, ...rest } = ep;
    const notice = noticeOf ? this.resolveErrorNotice(pane, ep, noticeOf) : undefined;
    this.emit("pty_error", { name: this.name, ...rest, message, ...(notice ? { notice } : {}) });
  }

  /** Arm the recovery gates and emit one detected error pattern. */
  private emitErrorPattern(ep: ErrorPattern, key: string, pane: string, now: number): void {
    const minimum = !this.nativePaneLifecycle && this.backend?.binaryName === "claude" && ep.type === "outdated_cli" ? claudeMinimumError(pane) : null;
    if (minimum) {
      this.lastErrorNotifiedAt.set(key, now);
      void this.handleClaudeModelMinimum(minimum).catch(err => {
        this.logger.warn({ reason: String(err) }, "CLI launch repair failed");
      });
      return;
    }
    if (ep.type === "stale_auth") {
      this.staleAuth = { generation: this.spawnGeneration, since: now };
      this.authFailureUnresolved = true;
    }
    // #2795: auth text on the pane proves nothing about the credentials (22 of 22 such matches on the main host were
    // conversation text). It arms nothing here; it only asks the lifecycle's token-free check, and a failing check
    // arms the auth state through confirmAuthFailure().
    if (ep.type === "auth_error") this.unverifiedAuthMatch = { key, at: now, gate: !ep.skipRecoveryWait };
    // skipRecoveryWait: this error self-recovers (e.g. a timeout — Kiro is
    // back at its prompt immediately). Keep monitoring so the next occurrence
    // can fire without waiting for a possibly startup-only ready pattern.
    else if (!ep.skipRecoveryWait) this.armErrorRecoveryGate(key, ep.type, now);
    this.lastErrorNotifiedAt.set(key, now);
    if (ep.action === "failover") this.lastFailoverAt = now;
    const message = this.resolveErrorMessage(pane, ep);
    this.logger.warn({ errorType: ep.type, action: ep.action }, `PTY error detected: ${message}`);
    this.lastErrorEpisode = { key, pattern: ep.pattern, pane, spawn: this.spawnGeneration, fence: this.launchFenceEpoch };
    this.noteHubAnswerFailure();
    const { notice: noticeOf, ...rest } = ep;
    const notice = noticeOf ? this.resolveErrorNotice(pane, ep, noticeOf) : undefined;
    this.emit("pty_error", { name: this.name, ...rest, message, ...(notice ? { notice } : {}) });
  }

  /**
   * Notification text for a detected pattern. `formatMessage` patterns build it
   * from the match so the user gets the specifics (e.g. which period and what
   * percentage remains) instead of a generic "running low".
   *
   * Uses the LAST match in the pane: an older warning may still be scrolled up
   * (10% earlier, 5% now), and the newest one is the one worth reporting.
   */
  /** The pattern's short notice from its last match on the pane (no match: from none); undefined if it throws. */
  private resolveErrorNotice(pane: string, ep: ErrorPattern, noticeOf: (match: RegExpMatchArray | null) => string): string | undefined {
    try {
      const flags = ep.pattern.flags.includes("g") ? ep.pattern.flags : ep.pattern.flags + "g";
      const matches = [...pane.matchAll(new RegExp(ep.pattern.source, flags))];
      return noticeOf(matches[matches.length - 1] ?? null);
    } catch (err) {
      this.logger.debug({ err, errorType: ep.type }, "notice failed — posting the standard notification");
      return undefined;
    }
  }

  private resolveErrorMessage(pane: string, ep: ErrorPattern): string {
    if (!ep.formatMessage) return ep.message;
    try {
      const flags = ep.pattern.flags.includes("g") ? ep.pattern.flags : ep.pattern.flags + "g";
      const matches = [...pane.matchAll(new RegExp(ep.pattern.source, flags))];
      const last = matches[matches.length - 1];
      return last ? ep.formatMessage(last) : ep.message;
    } catch (err) {
      // A bad formatter must not swallow the notification entirely.
      this.logger.debug({ err, errorType: ep.type }, "formatMessage failed — using static message");
      return ep.message;
    }
  }

  /**
   * Interrupt the CLI's current generation (cancel button / `/cancel`).
   * Direct tmux key event (not a paste) so it registers as the interrupt key.
   * kiro-cli interrupts on Ctrl+C; the others (claude-code, codex, …) on Escape.
   *
   * Deliberately NOT taken through `paneWriteLock`. Cancel is the user's way out
   * of a pane that is busy or wedged — queueing it behind the very delivery chain
   * it exists to unblock would make the button useless exactly when it is needed.
   * The cost is accepted: an Escape landing between a paste and its Enter discards
   * that message, which is what the user asked for anyway.
   */
  async sendEscape(): Promise<void> { await this.sendCancelKey(); }

  /** The interrupt key itself: true only when it was confirmed sent (no pane, an unreadable native screen, or a refused
   *  write: false). `still` (Prism #5158): checked again right before the key, after every await (a guarded caller's
   *  link, turn and pane ownership); false sends nothing. */
  private async sendCancelKey(still?: () => boolean): Promise<boolean> {
    const cancelKey = this.backend?.getCancelKey() ?? "Escape";
    const tmux = this.tmux;
    if (!tmux || still?.() === false) return false;
    // M-4044: the backend may meet this key with a question that only AgEnD's own Stop should answer — told only once
    // the key is confirmed sent (a failed or withheld write never arms an answer to someone else's question).
    const noteSent = (sent: boolean) => { if (sent) try { this.backend?.noteCancelSent?.(); } catch { /* bookkeeping never blocks the Stop */ } return sent; };
    if (this.nativePaneLifecycle) {
      // A native pane's composer proof cannot see a permission dialog, so an unproved key is withheld there. The cancel
      // is the person's own interrupt, keyed on the screen read just before (as the dialog answer path is): what Esc
      // does on Linux's tmux pane, on the same screen, with the same key.
      const screen = await tmux.capturePane().catch(() => null);
      if (screen === null || still?.() === false) return false;
      return noteSent(await tmux.sendSpecialKey(cancelKey as "Enter" | "Escape" | "Up" | "Down" | "Right" | "Left" | "C-c", undefined, { kind: "dialog", screen, cancelTurn: true, ...(still ? { current: still } : {}) }) === true);
    }
    return noteSent(await tmux.sendSpecialKey(cancelKey as "Enter" | "Escape" | "Up" | "Down" | "Right" | "Left" | "C-c") === true);
  }

  /**
   * M-4399 PR2 (Prism #5158): the Hub asker withdrew the question on `correlationId`. Interrupt only while this pane's own
   * Hub answer turn is exactly that question — checked and keyed inside paneWriteLock, so no write of another delivery
   * can start between the check and the key (that write sets its own turn first). Unlike the person's Stop, nothing is
   * cleared besides the key and that turn's reply guard: queued deliveries stay queued. "stopped" only when the key was
   * confirmed sent.
   */
  async stopWithdrawnHubTurn(correlationId: string, current: () => boolean = () => true): Promise<"stopped" | "dropped" | "not-current" | "no-key"> {
    // Prism #5158 rounds 2–3: the pane as it is when the withdraw arrives. The Hub link that asked, this exact turn and this
    // launch (its tmux, window, spawn, boot and launch fence; no stop fence or frozen monitors, which end ownership
    // without changing the rest) must all still hold once the lock is ours, and again right before the key — after the
    // native path's screen read, and at the native port's own send boundary.
    const tmux = this.tmux, windowId = tmux?.getWindowId(), spawn = this.spawnGeneration, boot = this.bootId, fence = this.launchFenceEpoch;
    const still = () => current() && this.hubAnswerTurn?.correlationId === correlationId
      && this.tmux === tmux && tmux?.getWindowId() === windowId && this.spawnGeneration === spawn && this.bootId === boot
      && this.launchFenceEpoch === fence && !this.deliveryWritesStopping && !this.runtimeMonitorsFrozen;
    return await this.paneWriteLock.run(async () => {
      if (!still()) {
        // M-4399 PR3: not its turn yet, but waiting in this daemon's paste queue (handed over, not written): that delivery
        // alone is dropped before its turn begins. Checked under the pane write lock, where a write sets its turn first.
        if (current() && this.hubAnswerTurn?.correlationId !== correlationId && (this.pendingHubInputs.get(correlationId) ?? 0) > 0) {
          this.withdrawnHubInputs.add(correlationId);
          return "dropped" as const;
        }
        return "not-current" as const;
      }
      if (!(await this.sendCancelKey(still).catch(() => false))) return still() ? "no-key" as const : "not-current" as const;
      // Rule-3 runs 3–4: the withdrawn turn ended on purpose, as after the person's Stop. Its reply guard stands down, so
      // no "You have not replied to this Hub question" reminder asks the agent to answer a withdrawn question. Prism
      // (a247eea1): the stop is kept against that question, so a submission confirmed only after the key cannot arm it
      // again (markTurnStarted). Only that question's guard changes: queued deliveries stay queued, and the next
      // delivery arms a turn of its own.
      this.withdrawnHubQuestion = correlationId;
      this.standDownWithdrawnHubGuard();
      return "stopped" as const;
    });
  }

  /** The Hub question whose turn a withdraw stopped, until another delivery's turn arms; its guard never arms again. */
  private withdrawnHubQuestion: string | null = null;
  /** M-4399 PR3: Hub questions in this daemon's paste queue (by correlation id), and those of them their asker withdrew. */
  private readonly pendingHubInputs = new Map<string, number>();
  private readonly withdrawnHubInputs = new Set<string>();
  /** A queued Hub question its asker withdrew, before its turn began (a begun turn is the stop's). */
  private hubInputWithdrawn(correlationId: string | undefined): boolean {
    return !!correlationId && this.withdrawnHubInputs.has(correlationId) && this.hubAnswerTurn?.correlationId !== correlationId;
  }
  /** The armed reply guard is the withdrawn question's: it stands down as after a Stop. Another turn's guard: unchanged. */
  private standDownWithdrawnHubGuard(): void {
    const guarded = this.turnReplyGuard.snapshot();
    if (!guarded || (guarded.target.hubRoute?.correlationId ?? guarded.target.correlationId) !== this.withdrawnHubQuestion) return;
    this.turnReplyGuard.cancelByUser();
    this.clearReplyGuardConfirm();
  }

  /**
   * Drop every not-yet-started pane delivery which predates a user cancel.
   * Promise chains cannot be removed, so entries become generation-checked
   * no-ops. An entry already past its check is allowed to finish its current PTY
   * transaction; the interrupt key still cancels the CLI generation.
   */
  clearPendingDeliveries(fleetEpoch?: number): void {
    // FleetManager calls this synchronously before sendEscape. Cancel only the
    // current human turn; leave already-forwarded tool requests to settle.
    this.recoveryCancelled = true;
    this.noteHubAnswerFailure();
    this.turnReplyGuard.cancelByUser();
    this.replyDraft.reset();
    // #1241: a cancelled turn never confirms — its next edge completes it as
    // intentional. Drop a pending confirmation so it cannot promote afterwards.
    this.clearReplyGuardConfirm();
    // #1209: a cancelled turn must never resume (#1199) — drop its marker.
    // (Completion paths clear via the guard's onComplete; a cancel with no
    // later idle edge would otherwise leave the marker behind.)
    clearInFlightTurnMarker(this.instanceDir);
    // #3030: what the person cancelled is not kept for a redelivery (nor reported as not taken).
    try {
      for (const entry of this.handoffStore().list()) this.handoffStore().remove(entry.id);
    } catch (err) { this.logger.warn({ err }, "Could not clear queued hand-off records on cancel"); }
    this.deliveryEpoch = fleetEpoch === undefined
      ? this.deliveryEpoch + 1
      : Math.max(this.deliveryEpoch, fleetEpoch);
    this.hubContactAdmissions?.clear();
    this.cancelCapacityNudge("the user cancelled");
    this.publishWorkingState("cancelled");
    this.logger.info({ deliveryEpoch: this.deliveryEpoch }, "Pending delivery queue cleared by user cancel");
  }

  /** Board 907c7899: the layout a web /compact's end can be read from on this pane (kiro classic or TUI V2), or null. */
  compactPaneUi(): "legacy" | "tui" | null {
    return this.backend?.compactPaneUi?.() ?? null;
  }

  /**
   * Board 907c7899: follow a /compact written to this pane until the pane says how it ended, then say so once
   * (`compact_pane_result`). Bound to the launch it was written under: another launch, or no pane, ends the look
   * silently (the fleet's watch sees the launch change and calls it lost); the fleet's deadline is the same.
   */
  private async followCompactPane(id: string, owner: string | null, follower: KiroCompactPaneFollower): Promise<void> {
    const tmux = this.tmux;
    if (!tmux || owner === null) return;
    // Monotonic, and asked after every await: a result past the deadline is not said (the fleet's watch has timed out).
    const deadline = performance.now() + COMPACT_WATCH_TIMEOUT_MS;
    const standing = () => this.tmux === tmux && launchIdentity(this.interactionOwner()) === owner && performance.now() < deadline;
    while (standing()) {
      await new Promise<void>(resolve => { setTimeout(resolve, KIRO_COMPACT_PANE_POLL_MS).unref?.(); });
      if (!standing()) return;
      let pane: string;
      try { pane = await tmux.capturePaneWithHistory(KIRO_COMPACT_PANE_LINES); } catch { continue; }
      if (!standing()) return;
      const outcome = follower.look(pane);
      if (outcome) { if (outcome === "done") this.resetInboundPresentation(); this.broadcastFleetMessage({ type: "compact_pane_result", id, owner, outcome }); return; }
    }
  }

  /**
   * M-4119: take the fleet's delivery epoch before a person's message is bound to this daemon's owner. A daemon started
   * after a cancel or a mid-turn stop begins at 0 while the fleet's count is already higher; raising it only when the
   * message reached the pane (captureDeliveryEpoch) changed the owner between admission and write, and the message was
   * dropped as "Human delivery ownership changed" (a project agent, 12/3: the first message after each start, twice).
   */
  adoptFleetDeliveryEpoch(epoch: number): void {
    if (Number.isSafeInteger(epoch) && epoch > this.deliveryEpoch) this.deliveryEpoch = epoch;
  }

  private captureDeliveryEpoch(value: unknown): number {
    const epoch = typeof value === "number" && Number.isSafeInteger(value) && value >= 0
      ? value
      : this.deliveryEpoch;
    if (epoch > this.deliveryEpoch) this.deliveryEpoch = epoch;
    return epoch;
  }

  private isDeliveryEpochCurrent(epoch: number): boolean {
    return epoch === this.deliveryEpoch;
  }

  private queueRawPaste(
    rawText: string,
    deliveryEpoch = this.deliveryEpoch,
    confirmClear = false,
    durableAttempt?: DurableDeliveryAttempt,
    ownSwitch?: { id: string; kind: "model"; requested: string; codex?: CodexOwnSwitch; cli?: CliOwnSwitch },
    notifyWritten?: string,
    contextReset?: "clear" | "compact",
  ): void {
    const modelObserver = this.claudeModelObserver;
    const modelOwner = launchIdentity(this.interactionOwner());
    const currentModelOwner = () => modelObserver === this.claudeModelObserver && modelOwner === launchIdentity(this.interactionOwner());
    const reportSwitch = (result: OwnSwitchOutcome) => {
      if (!ownSwitch) return;
      if (currentModelOwner()) modelObserver?.ownResult(result.outcome === "switched", ownSwitch.requested);
      if (result.outcome === "switched") this.resetInboundPresentation();
      this.broadcastFleetMessage({ type: "runtime_switch_result", id: ownSwitch.id, ...result });
    };
    // Board 003648ac: the fleet follows a web /compact from just before its paste is written: the transcript's end then
    // (taken here, under this launch, before the write) and the launch it was written under ride with the notice — once.
    // The checkpoint and the launch are taken together, right before the paste (each attempt takes them again); the
    // notice carries those — never the launch at notice time, which a respawn in between would relabel.
    let told = false;
    let checkpoint: { path: string; ino: number; size: number } | null = null;
    let owner: string | null = null;
    // Board 907c7899: kiro says how a /compact ended only on its own pane; read from the pane just before this write.
    let paneFollower: KiroCompactPaneFollower | null = null;
    const tellWritten = (written: boolean) => {
      if (!notifyWritten || told) return;
      told = true;
      this.broadcastFleetMessage({ type: "raw_paste_written", id: notifyWritten, outcome: written ? "written" : "not_written",
        ...(written ? { owner, checkpoint, ...(paneFollower ? { pane: true } : {}) } : {}) });
      if (written && paneFollower) void this.followCompactPane(notifyWritten, owner, paneFollower);
    };
    const takeCheckpoint = () => {
      owner = launchIdentity(this.interactionOwner());
      const path = this.logTranscriptPath();
      checkpoint = null;
      if (!path) return;
      try { const st = statSync(path); checkpoint = { path, ino: st.ino, size: st.size }; } catch { checkpoint = null; }
    };
    if (!this.tmux || !this.isDeliveryEpochCurrent(deliveryEpoch)) {
      if (durableAttempt) this.retryDurableDeliveryBeforeBegin(durableAttempt, "raw_paste target unavailable before pane queue");
      reportSwitch({ outcome: "not_sent" });
      tellWritten(false);
      return;
    }
    this.pasteLock = this.pasteLock.then(async () => {
      if (!this.isDeliveryEpochCurrent(deliveryEpoch)) {
        reportSwitch({ outcome: "not_sent" });
        tellWritten(false);
        this.logger.info("Pending raw delivery dropped by user cancel");
        if (durableAttempt) this.retryDurableDeliveryBeforeBegin(durableAttempt, "raw_paste epoch changed while queued");
        return;
      }
      const verdict: DeliveryVerdict = { reached: false };
      let codexBefore: CodexSwitchBefore | null = null;
      let cliBefore: CliSwitchBefore | null = null;
      try {
        await this.wake();
        if (!this.isDeliveryEpochCurrent(deliveryEpoch)) {
          if (durableAttempt) this.retryDurableDeliveryBeforeBegin(durableAttempt, "raw_paste epoch changed while waking");
          reportSwitch({ outcome: "not_sent" });   // #1690: cancelled before anything was typed — said at once, nothing saved
          tellWritten(false);
          return;
        }
        // M-3175: a codex switch is typed only into an idle pane of a codex known to take it, with the rollout's end taken first.
        if (ownSwitch?.codex) {
          const gate = await this.codexSwitchGate();
          if ("blocked" in gate) {
            this.logger.info({ requested: ownSwitch.codex, reason: gate.blocked, version: gate.version }, "Codex runtime switch not typed");
            reportSwitch({ outcome: "not_sent", reason: gate.blocked, version: gate.version ?? null });
            tellWritten(false);
            return;
          }
          codexBefore = gate;
        }
        if (ownSwitch?.cli) {
          const gate = await this.cliSwitchGate(ownSwitch.cli);
          if ("blocked" in gate) {
            this.logger.info({ requested: ownSwitch.cli, reason: gate.blocked, version: gate.version }, "CLI runtime switch not typed");
            reportSwitch({ outcome: "not_sent", reason: gate.blocked, version: gate.version ?? null });
            tellWritten(false);
            return;
          }
          cliBefore = gate;
        }
        // Board 907c7899: the pane just before this attempt's paste — after its readiness wait, last capture and fence,
        // under the paste lock (no other input lands in between). Each attempt looks again.
        const lookBefore = async () => {
          const ui = this.backend?.compactPaneUi?.() ?? null;
          const before = ui ? await this.tmux?.capturePaneWithHistory(KIRO_COMPACT_PANE_LINES).catch(() => null) : null;
          paneFollower = ui && typeof before === "string" ? new KiroCompactPaneFollower(ui, before) : null;
        };
        const delivered = await this.deliverMessage(rawText, undefined, {
          deliveryEpoch,
          verdict,
          durableAttempt,
          preserveExactBytes: true,
          // #1690: our own /model holds every other delivery from its write on — before the lock is released, so a steer
          // or /btw waiting on it cannot type into the gap before claude paints "Switch model?" (default cursor: Yes).
          ...(ownSwitch || notifyWritten || contextReset ? { onPaneWritten: () => { if (contextReset) { this.resetInboundPresentation(); this.resetRoomConversation(); } if (ownSwitch) { this.ownSwitch = ownSwitch; if (currentModelOwner()) modelObserver?.ownIntent(ownSwitch.requested); } tellWritten(true); } } : {}),
          ...(notifyWritten ? { beforePaneWrite: takeCheckpoint, ...(this.backend?.compactPaneUi?.() ? { lookBeforePaneWrite: lookBefore } : {}) } : {}),
        });
        tellWritten(false);                                                // never written (once told, this says nothing)
        if (delivered) this.finishDurableSubmission(durableAttempt ?? null, verdict);
        else if (durableAttempt && verdict.paneWriteStarted) {
          const unproven = `${verdict.phase ?? "raw-paste"}:${verdict.proof ?? "unverified"}`;
          const checkpoint = verdict.transcriptCheckpoint;
          if (checkpoint && (checkpoint.ownedCodex || RAW_TEXT_TRANSCRIPT_BACKENDS.includes(checkpoint.backend))) {
            // #1647: the pane could not show it, but the CLI's transcript records the turn the paste started — later
            // than the pane window sometimes. Wait for it there (bounded), off the paste lock.
            this.logger.info({ deliveryId: durableAttempt.deliveryId, unproven },
              "Raw paste not proven on the pane — asking the CLI's transcript for the turn it started");
            void this.proveDeliveryFromTranscript(durableAttempt, checkpoint, { text: rawText, unproven });
          } else {
            this.logger.warn({ deliveryId: durableAttempt.deliveryId, cause: unproven }, "Raw paste outcome uncertain — not re-pasting");
            this.finishDurableDelivery(durableAttempt, "uncertain", unproven);
          }
        } else if (durableAttempt && verdict.durableBeginCommitted) {
          this.abortDurableDelivery(durableAttempt, `${verdict.phase ?? "raw-paste"}:${verdict.proof ?? "no-pane-write"}`);
        } else if (durableAttempt) {
          this.retryDurableDeliveryBeforeBegin(durableAttempt, `${verdict.phase ?? "raw-paste"}:${verdict.proof ?? "deferred"}`);
        }
      } catch (err) {
        if (durableAttempt && verdict.paneWriteStarted) this.finishDurableDelivery(durableAttempt, "uncertain", (err as Error).message);
        else if (durableAttempt && verdict.durableBeginCommitted) this.abortDurableDelivery(durableAttempt, (err as Error).message);
        else if (durableAttempt) this.retryDurableDeliveryBeforeBegin(durableAttempt, (err as Error).message);
        this.logger.warn({ err: (err as Error).message }, "raw_paste delivery error");
        if (ownSwitch) { if (this.ownSwitch === ownSwitch) this.ownSwitch = null; reportSwitch({ outcome: "not_confirmed" }); }
        tellWritten(false);
        return;
      }
      if (confirmClear) await this.confirmBackendClearDialog();
      if (ownSwitch) {
        if (this.ownSwitch !== ownSwitch) reportSwitch({ outcome: "not_sent" });   // its write never began
        else {
          try { reportSwitch(ownSwitch.codex ? await this.verifyCodexSwitch(ownSwitch.codex, codexBefore) : ownSwitch.cli ? await this.verifyCliSwitch(ownSwitch.cli, cliBefore) : await this.answerOwnSwitchDialog(ownSwitch)); }
          catch (err) { this.logger.warn({ err: (err as Error).message }, "Answering our own model switch failed"); reportSwitch({ outcome: "not_confirmed" }); }
          finally { this.ownSwitch = null; }
        }
      }
      this.logger.debug({ text: rawText.slice(0, 100) }, "Raw paste delivered");
    });
    this.pasteLock = this.pasteLock.catch(err => {
      this.logger.warn({ err: (err as Error).message }, "raw_paste delivery queue error");
    });
  }

  /** Keep the IPC raw route's durable mode attached to the parsed attempt. */
  private handleRawPasteIpcMessage(msg: Record<string, unknown>): void {
    this.sceneTurns?.noteInput(null);   // #4657: a raw paste is input too; it ends any scene turn
    // Paste raw text directly to CLI without [user:] wrapping.
    const deliveryMeta = {
      delivery_id: typeof msg.delivery_id === "string" ? msg.delivery_id : "",
      delivery_attempt: typeof msg.delivery_attempt === "string" ? msg.delivery_attempt : "",
    };
    const durableAttempt = this.durableDeliveryAttempt(deliveryMeta, typeof msg.content === "string" ? msg.content : undefined);
    if (durableAttempt === false) {
      this.deferDurableDelivery(deliveryMeta, "invalid raw_paste delivery attempt metadata");
      return;
    }
    const sw = msg.runtime_switch as { id?: unknown; kind?: unknown; requested?: unknown; codex?: { model?: unknown; effort?: unknown } } | undefined;
    const codexPart = (v: unknown): string | null | undefined => v === null ? null : typeof v === "string" && v ? v : undefined;
    const codex = sw?.codex && typeof sw.codex === "object" ? { model: codexPart(sw.codex.model), effort: codexPart(sw.codex.effort) } : undefined;
    // M-3180: one generic spec for the CLIs of CLI_RUNTIME_SWITCH — a known backend and one command (which may carry both model and effort).
    const rawCli = (sw as { cli?: { backend?: unknown; model?: unknown; effort?: unknown } } | undefined)?.cli;
    const cli = rawCli && typeof rawCli === "object" && typeof rawCli.backend === "string" && Object.hasOwn(CLI_RUNTIME_SWITCH, rawCli.backend)
      ? { backend: rawCli.backend, model: codexPart(rawCli.model), effort: codexPart(rawCli.effort) } : rawCli === undefined ? undefined : null;
    const cliOk = !cli || (cli.model !== undefined && cli.effort !== undefined && (cli.model !== null || cli.effort !== null)
      && CLI_RUNTIME_SWITCH[cli.backend]!.command({ model: cli.model, effort: cli.effort }) === msg.content);
    // A malformed switch must not downgrade into an ungated legacy raw paste.
    if (rawCli !== undefined && (cli === null || !cliOk || codex || !sw || typeof sw.id !== "string" || sw.kind !== "model" || typeof sw.requested !== "string")) {
      if (typeof sw?.id === "string") this.broadcastFleetMessage({ type: "runtime_switch_result", id: sw.id, outcome: "not_sent", reason: "command" });
      return;
    }
    const ownSwitch = sw && typeof sw.id === "string" && sw.kind === "model" && typeof sw.requested === "string" && cli !== null && cliOk && !(codex && cli)
      && (!codex || (codex.model !== undefined && codex.effort !== undefined && (codex.model !== null || codex.effort !== null)))
      ? { id: sw.id, kind: "model" as const, requested: sw.requested,
        ...(codex ? { codex: { model: codex.model as string | null, effort: codex.effort as string | null } } : {}),
        ...(cli ? { cli: { backend: cli.backend, model: cli.model as string | null, effort: cli.effort as string | null } } : {}) } : undefined;
    const notifyWritten = typeof msg.notify_written === "string" && /^[0-9a-f]{16}$/.test(msg.notify_written) ? msg.notify_written : undefined;
    this.queueRawPaste(
      msg.content as string,
      this.captureDeliveryEpoch(msg.delivery_epoch),
      msg.confirm_clear === true,
      durableAttempt ? { ...durableAttempt, submissionMode: "raw_paste", silentSchedule: msg.silent_schedule === true } : undefined,
      ownSwitch,
      notifyWritten,
      msg.context_reset === "clear" || msg.context_reset === "compact" ? msg.context_reset : undefined,
    );
  }

  /**
   * M-3175: before typing a codex `/model … --reasoning=…`: the pane authoritatively idle (bounded), the RUNNING codex at a
   * version that has the inline form (an older one would send the line to the model as a prompt), and what the switch is
   * verified against afterwards — the rollout's end when the session has one, and the count of codex's answers on the pane.
   */
  private async codexSwitchGate(): Promise<CodexSwitchBefore | { blocked: "busy" | "version"; version?: string | null }> {
    const tmux = this.tmux;
    if (!tmux || !await this.waitForAuthoritativePaneIdle(CODEX_SWITCH_IDLE_MS, 500) || this.tmux !== tmux) return { blocked: "busy" };
    const pid = await tmux.getPanePid?.() ?? null;
    const version = pid ? await codexRunningVersion(pid) : null;
    if (!codexSupportsInlineModel(version)) return { blocked: "version", version };
    const pane = await tmux.capturePaneWithHistory(CODEX_SWITCH_HISTORY_LINES).catch(() => "");
    let rollout: { path: string; offset: number } | null = null;
    const session = this.backend?.readRawPasteSession?.(pane);
    if (session) {
      const file = await checkpointCodexPane(session.sessionsDir, session.sessionId, this.config.working_directory || process.cwd()).catch(() => null);
      if (file) rollout = { path: file.path, offset: file.offset };
    }
    return { rollout, answers: codexSwitchAnswerCount(pane), version };
  }

  /**
   * M-3180: before typing a CLI_RUNTIME_SWITCH step: the pane authoritatively idle (bounded), the RUNNING binary at the entry's minimum
   * for this step, and what the verdict compares against — the scrollback before the command and the entry's record checkpoint.
   */
  private async cliSwitchGate(step: CliOwnSwitch): Promise<CliSwitchBefore | { blocked: "busy" | "version"; version?: string | null }> {
    const tmux = this.tmux, entry = CLI_RUNTIME_SWITCH[step.backend];
    if (!entry || !tmux || !await this.waitForAuthoritativePaneIdle(CODEX_SWITCH_IDLE_MS, 500) || this.tmux !== tmux) return { blocked: "busy" };
    const pid = await tmux.getPanePid?.() ?? null;
    const version = pid ? await cliRunningVersion(pid, { backend: step.backend, matchExe: entry.matchExe, versionFromExe: entry.versionFromExe }) : null;
    if (!cliSwitchAllowed(entry, step, version)) return { blocked: "version", version };
    const pane = await tmux.capturePaneWithHistory(CODEX_SWITCH_HISTORY_LINES).catch(() => "");
    const record = entry.checkpoint ? await entry.checkpoint(pane, this.config.working_directory || process.cwd(), pid).catch(() => undefined) : undefined;
    return { pane, ...(record !== undefined ? { record } : {}) };
  }

  /** M-3180: the entry's verdict on the scrollback after the step, against the one before it; nothing in time is not confirmed. */
  private async verifyCliSwitch(step: CliOwnSwitch, before: CliSwitchBefore | null): Promise<OwnSwitchOutcome> {
    const tmux = this.tmux, entry = CLI_RUNTIME_SWITCH[step.backend];
    if (!tmux || !before || !entry) return { outcome: "not_confirmed" };
    const deadline = performance.now() + CODEX_SWITCH_VERIFY_MS;
    while (performance.now() < deadline && this.tmux === tmux) {
      const pane = await tmux.capturePaneWithHistory(CODEX_SWITCH_HISTORY_LINES).catch(() => "");
      const verdict = await entry.verify({ model: step.model, effort: step.effort }, before, { pane });
      if (verdict?.outcome === "switched") return { outcome: "switched", confirmed: true, shown: verdict.shown };
      if (verdict?.outcome === "mismatch") return { outcome: "mismatch", shown: verdict.shown, answered: true };
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    return { outcome: "not_confirmed" };
  }

  /**
   * M-3175: what our codex switch came to. The rollout's `thread_settings_applied` written after our checkpoint is the proof
   * (codex writes it at once once the session has a rollout); a session with none yet has codex's own answer on the pane —
   * a NEW `• Model changed to … for this session only` (or `■` refusal) after the ones counted before the line was typed.
   * Anything that does not name what was asked is a mismatch; no answer in time is not confirmed. The fleet restarts on both.
   */
  private async verifyCodexSwitch(want: CodexOwnSwitch, before: CodexSwitchBefore | null): Promise<OwnSwitchOutcome> {
    const tmux = this.tmux;
    if (!tmux || !before) return { outcome: "not_confirmed" };
    const fits = (model: string, effort: string | null) => (want.model === null || model === want.model) && (want.effort === null || effort === want.effort);
    const deadline = performance.now() + CODEX_SWITCH_VERIFY_MS;
    while (performance.now() < deadline && this.tmux === tmux) {
      if (before.rollout) {
        const applied = codexAppliedFromRollout(await readFrom(before.rollout.path, before.rollout.offset, CODEX_SWITCH_ROLLOUT_READ));
        if (applied) {
          const shown = `${applied.model} ${applied.effort ?? "default"}`;
          return fits(applied.model, applied.effort) ? { outcome: "switched", confirmed: true, shown } : { outcome: "mismatch", shown, answered: true };
        }
      }
      const pane = await tmux.capturePaneWithHistory(CODEX_SWITCH_HISTORY_LINES).catch(() => "");
      if (codexSwitchAnswerCount(pane) > before.answers) {
        const answer = codexSwitchFromPane(pane);
        if (answer?.kind === "refused") return { outcome: "mismatch", shown: answer.text, answered: true };
        if (answer?.kind === "switched" && !before.rollout) {
          const shown = `${answer.model} ${answer.effort}`;
          return fits(answer.model, answer.effort) ? { outcome: "switched", confirmed: true, shown } : { outcome: "mismatch", shown, answered: true };
        }
      }
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    return { outcome: "not_confirmed" };
  }

  /**
   * #1690 (the user's choice A): after AgEnD's own `/model <name>`, claude may ask "Switch model?" (a warm cache for
   * another model). When the model it names is the one asked for, answer Yes; otherwise No (Escape — `Kept model as …`),
   * and say so. Every key goes on a freshly read, verified dialog under the pane write lock: the same target, and for
   * Enter the cursor on "1. Yes"; the cursor is walked there with Up, one verified step at a time, never a blind key.
   * Without the dialog, claude's own "Set model to …" line after the command is the result.
   */
  private async answerOwnSwitchDialog(spec: { requested: string }): Promise<OwnSwitchOutcome> {
    const tmux = this.tmux;
    if (!tmux) return { outcome: "not_confirmed" };
    const read = () => tmux.capturePane().catch(() => "");
    const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
    /** One key on a dialog re-read under the lock: still the same target, and (when given) the cursor where expected. */
    const press = (target: string, cursor: 1 | 2 | null, key: "Enter" | "Escape" | "Up") => this.paneWriteLock.run(async () => {
      if (this.tmux !== tmux) return false;
      const screen = await read();
      const now = claudeSwitchDialog(screen);
      if (!now || now.kind !== "model" || now.target !== target || (cursor !== null && now.cursor !== cursor)) return false;
      return this.nativePaneLifecycle ? tmux.sendSpecialKey(key, undefined, { kind: "dialog", screen }) : tmux.sendSpecialKey(key);
    });
    const gone = async () => {
      const until = performance.now() + OWN_SWITCH_SETTLE_MS;
      while (performance.now() < until) { if (!claudeSwitchDialog(await read())) return true; await sleep(150); }
      return false;
    };
    const deadline = performance.now() + OWN_SWITCH_WAIT_MS;
    while (performance.now() < deadline && this.tmux === tmux) {
      const pane = await read();
      const dialog = claudeSwitchDialog(pane);
      if (dialog && dialog.kind === "model") {
        const shown = dialog.target;
        if (!claudeSwitchTargetMatches(spec.requested, shown)) {
          const answered = await press(shown, null, "Escape") && await gone();
          this.logger.warn({ requested: spec.requested, shown, answered }, "claude would switch to another model than asked — answered No");
          return { outcome: "mismatch", shown, answered };
        }
        // Walk the cursor to "1. Yes" (it starts there; a human may have moved it): Up from row 2, re-read each time.
        let current = dialog;
        for (let step = 0; step < 2 && current.cursor === 2; step++) {
          if (!await press(shown, 2, "Up")) break;
          await sleep(120);
          const next = claudeSwitchDialog(await read());
          if (!next || next.target !== shown) break;
          current = next;
        }
        if (current.cursor !== 1 || !await press(shown, 1, "Enter") || !await gone()) {
          this.logger.warn({ requested: spec.requested, shown, cursor: current.cursor }, "Our own model switch dialog could not be confirmed on a verified cursor — left for a human");
          return { outcome: "not_confirmed", shown };
        }
        this.logger.info({ requested: spec.requested, shown }, "Confirmed our own model switch (claude: the next reply re-reads the history)");
        return { outcome: "switched", confirmed: true, shown };
      }
      if (Daemon.switchResultAfterCommand(pane, spec.requested)) return { outcome: "switched", confirmed: false };
      await sleep(200);
    }
    return { outcome: "not_confirmed" };
  }

  /**
   * #1690: claude's "Set model to …" line under our `/model <requested>` (no dialog was needed). Only the newest command
   * on the pane counts: an older identical `/model` with its result further up (switched away and back) must not pass
   * for this one before it has even painted — that left its dialog unanswered (live, 2.1.296).
   */
  static switchResultAfterCommand(pane: string, requested: string): boolean {
    const rows = pane.replace(/\r/g, "").split("\n");
    let last = -1;
    for (let i = rows.length - 1; i >= 0; i--) if (/^❯[ \t\u00a0]+\S/.test(rows[i]!)) { last = i; break; }
    if (last < 0 || rows[last]!.replace(/^❯[ \t\u00a0]+/, "").trimEnd() !== `/model ${requested}`) return false;
    return rows.slice(last + 1).some(row => /^\s*⎿?\s*Set model to /.test(row));
  }

  /**
   * Confirm a backend's terminal-level /clear prompt after the channel-level
   * admin confirmation has already succeeded. Poll instead of pasting `/clear\ny`
   * as one buffer: Kiro versions that clear immediately interpret that queued
   * `y` as a brand-new user message.
   */
  private async confirmBackendClearDialog(): Promise<void> {
    const dialog = this.backend?.getClearConfirmationDialog?.();
    if (!dialog || !this.tmux) return;

    const matches = (pane: string): boolean => {
      dialog.pattern.lastIndex = 0;
      return dialog.pattern.test(pane);
    };
    const deadline = Date.now() + 3_000;
    while (Date.now() <= deadline) {
      const pane = await this.tmux.capturePane().catch(() => "");
      if (matches(pane)) {
        const sent = await this.paneWriteLock.run(async () => {
          // Re-check under the write lock so a prompt that disappeared between
          // capture and lock acquisition never receives a stray literal `y`.
          const currentPane = await this.tmux!.capturePane().catch(() => "");
          if (!matches(currentPane)) return false;
          const specialKeys = new Set(["Up", "Down", "Enter", "Escape", "Right", "Left"]);
          for (const key of dialog.keys) {
            const keyScreen = this.nativePaneLifecycle ? await this.tmux!.capturePane() : currentPane;
            if (!matches(keyScreen)) return false;
            const ok = specialKeys.has(key)
              ? await (this.nativePaneLifecycle ? this.tmux!.sendSpecialKey(key as "Enter" | "Escape" | "Up" | "Down" | "Right" | "Left", undefined, { kind: "dialog", screen: keyScreen }) : this.tmux!.sendSpecialKey(key as "Enter" | "Escape" | "Up" | "Down" | "Right" | "Left"))
              : await (this.nativePaneLifecycle ? this.tmux!.sendKeys(key, { kind: "dialog", screen: keyScreen }) : this.tmux!.sendKeys(key));
            if (!ok) return false;
            await new Promise(resolve => setTimeout(resolve, 100));
          }
          return true;
        });
        if (sent) {
          this.logger.info({ dialog: dialog.description }, "Auto-confirmed backend clear dialog");
        } else {
          this.logger.warn({ dialog: dialog.description }, "Backend clear dialog disappeared or confirmation keys failed");
        }
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }

    // Recent Kiro releases may clear immediately without a second prompt. That
    // is a successful no-op here, not an error.
    this.logger.debug({ dialog: dialog.description }, "Backend clear dialog did not appear");
  }

  /**
   * The last time AgEnD itself asked the CLI to go away, and why (#927). Read
   * when a pane dies, to tell "AgEnD stopped it" from "the CLI exited on its
   * own" — a codex that exits 0 on its own and one AgEnD sent /quit look the
   * same from the pane.
   */
  private lastStopRequest: { via: string; reason: string; at: number } | null = null;

  /** Record, and log, that AgEnD is about to stop the CLI. */
  private noteStopRequest(via: string, reason: string): void {
    this.lastStopRequest = { via, reason, at: Date.now() };
    this.logger.info({ via, reason }, `AgEnD is stopping the CLI: ${via} (${reason})`);
  }

  /** Capture the pane's recent output with escape codes stripped. Never throws. */
  private async capturePaneOutput(): Promise<string | undefined> {
    try {
      const raw = await this.tmux?.capturePaneWithHistory(50);
      const cleaned = raw?.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, "");
      return cleaned?.trimEnd() || undefined;
    } catch { return undefined; }
  }

  /**
   * One record per pane death: exit status, when, who, and what the CLI printed
   * last — the line that was missing when a codex on Luna Reserve died with
   * status 0 and daemon.log said only "exited normally" (#927). Logging only;
   * the caller decides what happens next.
   */
  private logPaneDeath(cliLabel: string, exitCode: number | undefined, lastOutput: string | undefined): void {
    const request = this.lastStopRequest;
    const sinceStopMs = request ? Date.now() - request.at : null;
    const byAgend = request !== null && sinceStopMs !== null && sinceStopMs <= STOP_ATTRIBUTION_WINDOW_MS;
    const record = {
      exitCode: exitCode ?? null,
      diedAt: new Date().toISOString(),
      initiatedBy: byAgend ? "agend" : "cli",
      ...(byAgend ? { stopVia: request.via, stopReason: request.reason, sinceStopMs } : {}),
      lastOutput: paneTail(lastOutput) ?? null,
    };
    if (byAgend) {
      this.logger.info(record, `${cliLabel} exited after AgEnD stopped it (${request.via}: ${request.reason})`);
    } else {
      this.logger.warn(record, `${cliLabel} exited on its own (exit code ${exitCode ?? "unknown"}) — last output recorded`);
    }
  }

  /**
   * Send the backend-specific graceful quit command/key sequence.
   *
   * Observability (#1030): every send is logged with reason + caller, the
   * outcome is logged, and a non-stop quit arms a bounded relaunch watch —
   * sol's silent wedge (quit landed, codex exited to its resume screen, no
   * relaunch, daemon still running) was invisible precisely because none of
   * this existed.
   */
  private async sendQuitSequence(
    reason = "unspecified",
    caller = "unknown",
    opts?: { watchRelaunch?: boolean; watchMs?: number },
  ): Promise<boolean> {
    if (!this.tmux || !this.backend) return false;

    const backend = this.backend.binaryName;
    const quitCmd = this.backend.getQuitCommand();
    const quitKey = this.backend.getQuitKey?.();
    const quitVia = quitCmd ? `quit command ${quitCmd}` : quitKey ? `quit key ${quitKey}` : "no quit sequence";
    this.logger.info({ backend, quit: quitCmd ?? quitKey ?? null, reason, caller }, `Sending backend quit sequence (${reason} via ${caller})`);
    if (quitCmd || quitKey) this.noteStopRequest(quitVia, reason);
    let sent = false;
    let step = "sendKeys";
    if (quitCmd) {
      if (await this.tmux.sendKeys(quitCmd)) {
        // Delay before Enter to prevent tmux server races when instances stop in
        // parallel (same pattern as pasteText).
        await new Promise(r => setTimeout(r, 150));
        step = "enter";
        sent = await this.tmux.sendSpecialKey("Enter");
      }
    } else if (quitKey) {
      step = "quit key";
      sent = true;
      const presses = Math.max(1, Math.floor(this.backend.getQuitKeyPresses?.() ?? 1));
      for (let i = 0; i < presses; i++) {
        if (!await this.tmux.sendSpecialKey(quitKey as "Enter" | "Escape" | "Up" | "Down" | "Right" | "Left" | "C-c" | "C-q")) {
          sent = false;
          break;
        }
        if (i + 1 < presses) await new Promise(r => setTimeout(r, 250));
      }
    } else {
      this.logger.warn({ backend, reason, caller }, "Backend has no quit command or key — nothing sent");
      return false;
    }
    if (sent) {
      this.logger.info({ backend, quit: quitCmd ?? quitKey, reason, caller }, "Backend quit sequence sent");
      if (opts?.watchRelaunch) this.armQuitRelaunchWatch(reason, caller, opts.watchMs);
    } else {
      this.logger.warn({ backend, quit: quitCmd ?? quitKey, reason, caller, step }, "Backend quit sequence failed to send");
    }
    return sent;
  }

  /**
   * Codex names its own resume command on its exit screen — the wedge
   * signature. Backend-generic shell, codex-specific match (#1030 ask 4):
   * other backends' panes simply never match.
   */
  private isCodexResumeScreen(pane: string): boolean {
    return /codex\s+resume\b/i.test(pane);
  }

  private clearQuitRelaunchWatch(): void {
    if (this.quitWatchTimer) {
      clearTimeout(this.quitWatchTimer);
      this.quitWatchTimer = null;
    }
    // Invalidates any already-started checkQuitRelaunch whose pane reads are
    // still pending: it must bail on return, not warn from stale results.
    this.quitWatchToken = null;
  }

  /**
   * After a non-stop quit, warn if the backend exited but nothing relaunched
   * within the bound while this daemon still considers itself active.
   * Skipped when paused/pausing/waking/stopped or a relaunch (new spawn
   * generation) already happened — only the wedged state warns.
   */
  private armQuitRelaunchWatch(reason: string, caller: string, delayMs = QUIT_RELAUNCH_WATCH_MS): void {
    this.clearQuitRelaunchWatch();
    const generation = this.spawnGeneration;
    const quitAt = Date.now();
    const token: object = {};
    this.quitWatchToken = token;
    this.quitWatchTimer = setTimeout(() => {
      this.quitWatchTimer = null;
      void this.checkQuitRelaunch({ reason, caller, generation, quitAt, token }).catch(() => {});
    }, delayMs);
  }

  private async checkQuitRelaunch(opts: { reason: string; caller: string; generation: number; quitAt: number; token?: object }): Promise<void> {
    if (this.pauseWakeState !== "active") return;
    if (opts.generation !== this.spawnGeneration) return;
    if (!this.tmux) return;
    // TOCTOU guard: the token is captured at arm time, so a beginSpawn/stop
    // that lands while the pane reads below are pending invalidates this
    // check. Re-validate after every await before using the results.
    const token = opts.token ?? this.quitWatchToken;
    let pane: string | undefined;
    let alive = true;
    try {
      const status = await this.tmux.getPaneStatus();
      alive = !!status?.alive;
      pane = await this.tmux.capturePane().catch(() => undefined);
    } catch {
      return;
    }
    if (this.pauseWakeState !== "active") return;
    if (opts.generation !== this.spawnGeneration) return;
    if (token !== this.quitWatchToken) return;
    const resumeScreen = !!pane && this.isCodexResumeScreen(pane);
    if (alive && !resumeScreen) return;
    this.logger.warn(
      { backend: this.backend?.binaryName, reason: opts.reason, caller: opts.caller, quitAt: opts.quitAt, paneAlive: alive, resumeScreen },
      "codex-exited-without-relaunch: backend quit but no relaunch followed while this daemon is still active",
    );
  }

  /**
   * Kiro drops `/quit` while a turn is running. Stop that turn first, then use
   * the same delivery readiness gate that protects Enter from the busy pane.
   * Returning false is fail-closed: the caller skips `/quit` and enters the
   * bounded SIGTERM -> SIGKILL fallback instead of typing into an unknown pane.
   */
  private async drainBusyKiroForStop(windowId: string): Promise<boolean> {
    if (this.backend?.binaryName !== "kiro-cli") return true;
    const readiness = await this.paneReadinessForDelivery(windowId);
    if (readiness === "ready") return true;
    if (readiness !== "busy") return false;

    const cancelKey = this.backend.getCancelKey?.() ?? "Escape";
    const sent = await this.tmux?.sendSpecialKey(
      cancelKey as "Enter" | "Escape" | "Up" | "Down" | "Right" | "Left" | "C-c" | "C-q",
    );
    if (!sent) return false;
    return this.waitForPaneReadyForDelivery(windowId, KIRO_STOP_IDLE_BUDGET_MS);
  }

  /**
   * #1217: the CLI answered its quit command with a confirmation that a stray
   * key would answer for us (Claude's "Background work is running": Enter
   * picks "Exit and stop tasks"). Never choose an option: cancel the prompt
   * with Escape and let the caller stop the process itself (SIGTERM), which is
   * what the bounded grace would have come to anyway — just without waiting
   * it out. True when that prompt was on screen.
   */
  private async cancelQuitConfirmation(reason: string): Promise<boolean> {
    const backend = this.backend;
    if (!backend?.quitBlockedByDialog || !this.tmux) return false;
    let pane: string;
    try { pane = await this.tmux.capturePane(); } catch { return false; }
    if (!backend.quitBlockedByDialog(pane)) return false;
    this.logger.warn({ reason },
      "The CLI asked to confirm its exit (background work is running) — cancelling that prompt and stopping the process, not answering it");
    // #1716: the background work is about to be ended — record it where the
    // stop/restart reply and the instance topic notice can report it, so the
    // kill is never silent.
    try { writeBackgroundWorkEndedMarker(this.instanceDir, reason); } catch { /* reporting only */ }
    await this.tmux.sendSpecialKey("Escape").catch(() => false);
    return true;
  }

  async stop(options: { nativePane?: "detach" | "close"; preserveWorkspace?: boolean } = {}): Promise<void> {
    this.publishWorkingState("before_stop");
    this.logger.info("Stopping daemon instance");
    this.clearQuitRelaunchWatch();
    this.fenceDeliveryWritesForStop();
    this.requestContextHelper?.revoke();
    this.turnReplyGuard.reset();
    this.sceneTurns?.reset();
    this.clearReplyGuardConfirm();
    this.sawBlockedInput = false;
    // Invalidate any bounded pre-Enter wait from the process generation being
    // stopped. It must fail closed, not press Enter in a replacement pane.
    this.inputTransientGuardGeneration = null;
    this.freezeRuntimeMonitors();
    this.pendingIpcRequests.clear();
    if (this.museUsageRelay) {
      await this.museUsageRelay.stop().catch(() => {});
      this.museUsageRelay = null;
    } else if (this.backend?.binaryName === "muse") {
      clearMuseUsageSnapshot(this.instanceDir);
    }
    if (this.adapter) await this.adapter.stop();

    if (this.nativePaneLifecycle) {
      this.healthCheckPaused = true; this.saveSessionId();
      await this.nativePaneLifecycle.release(options.nativePane ?? "detach");
      await this.ipcServer?.close();
      try { unlinkSync(join(this.instanceDir, "daemon.pid")); } catch { /* metadata only */ }
      return;
    }

    // Notify MCP servers of graceful shutdown (prevents reconnect attempts)
    this.broadcastFleetMessage({ type: "shutdown" });

    // Quit CLI FIRST — this kills MCP server child processes cleanly.
    // IPC must stay open during quit so MCP servers receive the shutdown message.
    if (this.tmux) {
      // Paused before the (bounded) checkpoint wait, so a health tick cannot run in that gap.
      this.healthCheckPaused = true;
      await this.checkpointSessionId();
      let killed = false;
      const windowId = this.tmux.getWindowId();
      const kiroReady = windowId ? await this.drainBusyKiroForStop(windowId) : true;
      const quitSent = kiroReady && await this.sendQuitSequence("graceful stop", "stop");
      const quitGraceMs = this.backend?.binaryName === "kiro-cli"
        ? KIRO_STOP_QUIT_GRACE_MS : 3_000;
      const sigtermGraceMs = this.backend?.binaryName === "kiro-cli"
        ? KIRO_STOP_SIGTERM_GRACE_MS : 1_000;
      if (quitSent) {
        // Wait up to the backend's bounded graceful-exit window, polling every
        // 200ms. A healthy CLI
        // exits within ~1s; a longer wait just delays the force-kill fallback.
        for (let elapsed = 0; elapsed < quitGraceMs; elapsed += 200) {
          await new Promise(r => setTimeout(r, 200));
          const status = await this.tmux.getPaneStatus();
          if (!status || !status.alive) { killed = true; break; }
          if (await this.cancelQuitConfirmation("stop")) break;
        }
      }
      if (!killed) {
        this.logger.warn(
          { quitSent, quitGraceMs },
          "CLI did not exit gracefully within its bounded quit grace — falling back to SIGTERM",
        );
        await this.killProcessTree("SIGTERM", "graceful stop: the CLI outlived its quit grace");
        for (let elapsed = 0; elapsed < sigtermGraceMs; elapsed += 200) {
          await new Promise(r => setTimeout(r, 200));
          const status = await this.tmux.getPaneStatus();
          if (!status || !status.alive) { killed = true; break; }
        }
      }
      if (!killed) {
        this.logger.warn("CLI process tree survived SIGTERM — falling back to SIGKILL");
        await this.killProcessTree("SIGKILL", "graceful stop: the CLI survived SIGTERM");
        await new Promise(r => setTimeout(r, 200));
      }
      // Always kill window — remain-on-exit keeps dead panes around after CLI exits
      const stoppedWindowId = this.tmux.getWindowId();
      await this.tmux.killWindow();
      // The control client is shared across the fleet and outlives this daemon, so
      // a registration left behind here is re-resolved on every reconnect forever.
      if (stoppedWindowId) this.controlClient?.unregisterWindow(stoppedWindowId);
      const windowIdFile = join(this.instanceDir, "window-id");
      try { unlinkSync(windowIdFile); } catch (e) { this.logger.debug({ err: e }, "Failed to remove window-id file"); }
    }

    // Close IPC AFTER CLI has exited — MCP servers are already dead at this point
    await this.ipcServer?.close();

    // Clean up backend config files
    if (!options.preserveWorkspace && this.backend?.cleanup) {
      this.backend.cleanup(this.buildBackendConfig(false));
    }
    // Clean up checked-out repos
    try { rmSync(join(this.instanceDir, "repos"), { recursive: true, force: true }); } catch { /* best effort */ }

    const pidPath = join(this.instanceDir, "daemon.pid");
    try {
      unlinkSync(pidPath);
    } catch (e) {
      this.logger.debug({ err: e }, "Failed to remove PID file");
    }
  }

  /** Context refresh uses the already-bound manager; no name-based child or backend probe. */
  getPaneContextSource(): PaneContextSource | null {
    const tmux = this.tmux;
    const control = this.controlClient;
    if (!tmux || !control || this.deliveryWritesStopping) return null;
    const owner = this.interactionOwner();
    const epoch = this.deliveryEpoch;
    const isCurrent = () => {
      const now = this.interactionOwner();
      return !this.deliveryWritesStopping && this.controlClient === control && this.tmux === tmux && this.deliveryEpoch === epoch
        && now.bootId === owner.bootId && now.spawnGeneration === owner.spawnGeneration
        && now.launchAttempt === owner.launchAttempt && now.launchFenceEpoch === owner.launchFenceEpoch;
    };
    return { owner: tmux, generation: JSON.stringify([owner.bootId, owner.spawnGeneration, owner.launchAttempt, owner.launchFenceEpoch, epoch]),
      isCurrent, capture: () => isCurrent() ? tmux.capturePaneWithHistory(60, 2_000) : Promise.reject(new Error("Pane context owner retired")) };
  }

  getHangDetector(): HangDetector | null {
    return this.hangDetector;
  }

  getInstanceState(): InstanceState | "paused" {
    return this.isPaused ? "paused" : this.instanceState;
  }

  getInstanceStateSnapshot(): InstanceStateSnapshot {
    const snapshot = this.instanceStateMachine?.snapshot() ?? {
      state: this.instanceState,
      unchangedForMs: 0,
      observedAt: Date.now(),
      stateChangedAt: Date.now(),
    };
    // A machine observation rejected by the modal hold never became a control
    // state. A query must not publish that unaccepted idle as permission to act.
    if (this.inputBlockedDialogKey !== null) {
      snapshot.state = this.instanceState;
      snapshot.stateChangedAt = this.acceptedInstanceSnapshot?.stateChangedAt ?? snapshot.stateChangedAt;
    }
    return { ...snapshot, interaction: this.getInteractionSnapshot() };
  }

  private footprintEnabled=false;
  private footprintPane: {pid:number;owner:string;observedAt:number;pane:unknown}|null=null;
  setHostFootprintEnabled(enabled:boolean):void {this.footprintEnabled=enabled;if(!enabled)this.footprintPane=null;}
  hostFootprintRoot():{pid:number;owner:string;observedAt:number}|null {
    const cached=this.footprintPane;
    if(!this.footprintEnabled||!cached||cached.pane!==this.tmux||cached.owner!==JSON.stringify(this.interactionOwner())||this.isPaused||this.spawning||this.healthCheckPaused||this.runtimeMonitorsFrozen||Date.now()-cached.observedAt>120000)return null;
    return {pid:cached.pid,owner:cached.owner,observedAt:cached.observedAt};
  }
  /**
   * M-4086: the owner (launchIdentity) the current CLI launch was issued under, for every backend. The transcript monitor
   * outlives every wake and respawn, so its handlers prove "this launch, nothing stopped or fenced since" against this,
   * not against the owner taken when the monitor was built (which no later launch matches).
   */
  private issuedLaunchOwner?: string;
  /** M-4083: the launch whose credential requests may be observed, and the owner it was issued under. */
  private credentialObservationOwner?: { launchId: string; owner: string };
  /** Records the current backend launch as the observable one (after a launch command; `replace: false` only fills a gap). */
  private markCredentialObservationLaunch(replace = true): void {
    if (!replace && this.credentialObservationOwner) return;
    const launchId = this.backend?.modelObservationLaunch?.()?.id;
    this.credentialObservationOwner = typeof launchId === "string" ? { launchId, owner: launchIdentity(this.interactionOwner()) } : undefined;
  }

  private interactionOwner(): InteractionOwner {
    return { bootId: this.bootId, spawnGeneration: this.spawnGeneration,
      launchAttempt: this.launchAttempt, launchFenceEpoch: this.launchFenceEpoch };
  }

  /** Cached, pure observation read; it never captures, constructs a backend or writes stdin. */
  getInteractionSnapshot(): InteractionSnapshot {
    return this.interactionObservation.snapshot(this.interactionOwner());
  }

  private ownedWorkingSession: string | null = null;
  private recoveryBootSettled = false;
  private recoveryBootWorkPending = false;
  private recoveryLegacyCovered = false;
  private recoveryNativeWork = false;
  private recoveryContinuationId: string | null = null;
  private recoveryCancelled = false;
  private workingRecoveryInputOwner: string | null = null;

  noteLegacyRestartReminder(): void { this.recoveryLegacyCovered = true; }
  /** M-4350: inputs received over IPC and not yet in the paste queue (waiting on the wake). */
  private admittedInputs = 0;
  /** M-4350: when every received input last finished (none admitted, none queued for the pane): epoch ms. */
  private inputsSettledAt = 0;
  /** M-4350: /raw pastes waiting on the paste lock (they bypass the paste queue's count). */
  private rawPastesPending = 0;
  /**
   * M-4418: the Fleet's inputs, by the sequence it stamps on each (`inputSeq`, per daemon process): the highest number
   * through which every one has arrived here, on any of its streams. A quiet probe's answer carries it, so the Fleet can
   * tell an input still buffered on a replaced stream (a gap) from a stream that drained.
   */
  private inputSeqThrough = 0;
  private inputSeqAhead = new Set<number>();
  private noteInputSeq(seq: unknown): void {
    if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq <= this.inputSeqThrough) return;
    if (seq !== this.inputSeqThrough + 1) { if (this.inputSeqAhead.size < 10_000) this.inputSeqAhead.add(seq); return; }
    this.inputSeqThrough = seq;
    while (this.inputSeqAhead.delete(this.inputSeqThrough + 1)) this.inputSeqThrough++;
  }
  /**
   * M-4418 (Prism on #5166): inputs on the other turn-producing routes (raw_paste, steer, btw, a schedule's trigger),
   * from receipt until the chain each joined (the paste lock, the steer lock, the wake) settles — waiting there, they
   * are on their way too.
   */
  private routedInputsPending = 0;
  private holdRoutedInput(settled: Promise<unknown>): void {
    this.routedInputsPending++;
    void Promise.resolve(settled).catch(() => {}).finally(() => { this.routedInputsPending--; this.noteInputsSettled(); });
  }
  private noteInputsSettled(): void { if (this.admittedInputs === 0 && this.pasteQueueDepth === 0 && this.rawPastesPending === 0 && this.routedInputsPending === 0) this.inputsSettledAt = Date.now(); }
  /**
   * M-4350: whether any received input is still on its way into the pane (admitted, queued, or being written), and
   * when the last one finished. A sub-topic's conclusion prompt goes in only on an idle observed after that moment:
   * every earlier input was then pasted and its turn ended before the prompt's stamp.
   */
  deliveryQueueState(): { empty: boolean; settledAt: number } {
    return { empty: this.admittedInputs === 0 && this.pasteQueueDepth === 0 && this.rawPastesPending === 0 && this.routedInputsPending === 0 && !this.paneWriteLock.isBusy,
      settledAt: this.inputsSettledAt };
  }

  getWorkingRecoveryState(): RecoveryLive {
    const observation = this.getWorkingStateObservation();
    const owner = JSON.stringify(observation.owner), ownsInput = this.workingRecoveryInputOwner === owner;
    return { owner, configuration: observation.configuration,
      sessionId: this.ownedWorkingSession, idle: (ownsInput || this.instanceState === "idle") && this.pasteQueueDepth === 0,
      paused: this.isPaused, stopped: this.isSessionOomStopped(), legacyPending: !this.recoveryBootSettled,
      legacyCovered: this.recoveryLegacyCovered, nativeWork: !ownsInput && this.recoveryNativeWork,
      freshChoice: this.recoveryFreshChoice || this.isNewSession && !this.bootSkippedResume, crashLoopFresh: this.recoveryCrashLoopFresh,
      cancelled: this.recoveryCancelled, background: this.workingBackgroundObservation };
  }

  /** Observe this host General before its approved switch. No keys, process signals or provider writes. */
  async generalHostOwner(): Promise<import("./general-binding.js").GeneralHostOwner> {
    const pane = this.tmux, owner = JSON.stringify(this.interactionOwner());
    if (!this.config.general_topic || this.nativePaneLifecycle || !pane || !/^@\d+$/.test(pane.getWindowId())) throw Error("General host owner is unavailable");
    const status = await pane.getPaneStatus();
    if (!status?.alive || !status.pid || status.pid <= 1) throw Error("General host process cannot be proven");
    const checkpoint = await this.transcriptMonitor?.reconciliationCheckpoint();
    if (this.tmux !== pane || owner !== JSON.stringify(this.interactionOwner())) throw Error("General host owner changed during observation");
    const backend = this.config.backend ?? "claude-code";
    let sessionId = this.backend?.getSessionId() ?? undefined;
    if (backend === "codex" && checkpoint) sessionId = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i.exec(checkpoint.path)?.[1];
    return { kind: "tmux", windowId: pane.getWindowId(), pid: status.pid,
      ...(typeof sessionId === "string" && sessionId.length > 0 && sessionId.length <= 256 && !/[\p{Cc}\p{Cf}]/u.test(sessionId) ? { pin: { backend, sessionId } } : {}) };
  }

  /** Local system work: no user turn, channel reply target, wake or replay of an original request. */
  async deliverWorkingRecovery(content: string, delivery: { deliveryId: string; attemptNo: number }, admitted: () => boolean): Promise<void> {
    const tmux = this.tmux, owner = JSON.stringify(this.interactionOwner()), epoch = this.deliveryEpoch;
    let begun = false;
    const current = (): boolean => (begun || !this.requestContextAdmission || this.requestContextAdmission.available()) && this.tmux === tmux && owner === JSON.stringify(this.interactionOwner())
      && this.deliveryEpoch === epoch && !this.deliveryWritesStopping && !this.runtimeMonitorsFrozen
      && !this.spawning && !this.startupAborted && !this.isPaused && !this.healthCheckPaused
      && this.processStatus === "running" && this.pasteQueueDepth === 0
      && (this.workingRecoveryInputOwner === owner || this.instanceState === "idle" && !this.recoveryNativeWork)
      && this.recoveryBootSettled && !this.recoveryCancelled && !this.isSessionOomStopped() && admitted();
    const heldCurrent = () => this.tmux === tmux && owner === JSON.stringify(this.interactionOwner())
      && this.deliveryEpoch === epoch && !this.deliveryWritesStopping && !this.startupAborted && admitted();
    if (this.requestContextAdmission && !await this.requestContextAdmission.wait(heldCurrent)) return;
    try {
      await this.paneWriteLock.run(async () => {
        if (!tmux || !current()) return;
        const pane = await tmux.capturePane();
        const input = this.backend?.readInputRow?.(pane);
        if (!current() || !input || input.text !== "" || input.collapsedPastes !== 0 || input.queued
          || !this.paneAuthoritativelyIdle(pane) || this.inputTransientInPane(pane)
          || this.backend?.backgroundWorkRunning?.(pane) === true) return;
        if (this.nativePaneLifecycle ? !this.nativePaneLifecycle.current() || this.nativePaneLifecycle.mcpProof() !== "alive"
          || !!this.backend?.isDeliveryInputReadyPane && !this.backend.isDeliveryInputReadyPane(pane)
          : await tmux.getPaneInputMode?.() !== "raw") return;
        if (!current()) return;
        const evidence = await this.durableAttemptEvidence(tmux.getWindowId(), false, false);
        if (!current()) return;
        const signature = this.submissionSignature(content), baseline = this.paneEvidence(pane, signature);
        const attempt = { ...delivery, contentSha256: deliveryContentDigest(content) };
        if (!this.beginDurableDelivery(attempt, evidence)) return;
        begun = true;
        // Own PTY input immediately produces a working observation. It must not
        // cancel this same fenced write; external queue/cancel/owner guards stay.
        this.workingRecoveryInputOwner = owner;
        // Conservatively commit possible input BEFORE paste, not merely before Enter.
        // A process death at any later boundary must never replay this continuation.
        if (!this.deliveryOutbox?.markEnterStarted(delivery.deliveryId, this.bootId, delivery.attemptNo)) return;
        if (!current() || !await tmux.pasteBuffer(content, { guard: current }) || !current()) return;
        await new Promise(resolve => setTimeout(resolve, NORMAL_ENTER_SETTLE_MS));
        if (!current() || !await this.sendDeliveryEnterAfterAvailability("working-recovery", current, attempt)) return;
        const proof = await this.confirmSubmitted(signature, baseline);
        const committed = this.deliveryOutbox.complete(delivery.deliveryId, this.bootId, delivery.attemptNo,
          proof === "submitted" ? "delivered" : "uncertain", "local continuation Enter attempted once; no replay");
        if (committed && proof === "submitted" && current()) {
          this.recoveryContinuationId = delivery.deliveryId;
          this.publishWorkingState("execution");
        }
      });
    } catch { /* The durable fence below owns ambiguity; never retry a begun write. */ }
    finally {
      if (this.workingRecoveryInputOwner === owner) {
        this.workingRecoveryInputOwner = null;
        if (this.tmux === tmux && owner === JSON.stringify(this.interactionOwner())) this.recoveryNativeWork = true;
      }
      if (begun) this.deliveryOutbox?.complete(delivery.deliveryId, this.bootId, delivery.attemptNo, "uncertain", "local continuation may have reached input; not replayed");
      else this.deliveryOutbox?.retryBeforeBegin(delivery.deliveryId, this.bootId, delivery.attemptNo, "working recovery prerequisite changed before input", 5_000);
    }
  }

  private workingTurnDelivery: { generation: number; deliveryId: string | null } | null = null;
  private workingTurnRequestContext: { generation: number; snapshot: RequestContextTurnSnapshot } | null = null;
  private workingBackgroundObservation: boolean | null = null;

  /** Pure metadata read: never discovers sessions, captures a pane or reads backend files. */
  getWorkingStateObservation(): WorkingStateObservation {
    const turn = this.turnReplyGuard.snapshot();
    const backend = this.config.backend ?? this.backend?.binaryName ?? "unknown";
    const profile = resolveCredentialProfile(this.config.backend_options?.[backend]);
    return {
      owner: this.interactionOwner(), backend,
      configuration: createHash("sha256").update(JSON.stringify([backend, this.config.working_directory, profile])).digest("hex"),
      executionState: this.processStatus === "running" ? this.isPaused ? "paused" : this.instanceState : null,
      processStatus: this.getProcessStatus(), sessionId: this.ownedWorkingSession, backendTurnId: null,
      ...(this.recoveryContinuationId ? { recoveryDeliveryId: this.recoveryContinuationId } : {}),
      backgroundWork: this.workingBackgroundObservation,
      turn: turn ? { generation: turn.generation,
        deliveryId: this.workingTurnDelivery?.generation === turn.generation ? this.workingTurnDelivery.deliveryId : null,
        correlationId: turn.target.correlationId ?? null, messageId: turn.target.messageId ?? null,
        cancelled: turn.cancelledByUser, completionDelivered: turn.completionDelivered } : null,
    };
  }

  private publishWorkingState(reason: WorkingStateReason): void {
    try { this.emit("working_state", { reason, observation: this.getWorkingStateObservation() }); }
    catch { /* Journal observers cannot change daemon behavior. */ }
  }

  /** Key of the last interaction snapshot actually emitted + broadcast (#1219). */
  private lastPublishedInteractionKey: string | null = null;

  private publishInteraction(): void {
    const interaction = this.getInteractionSnapshot();
    // The runtime monitor and every state capture observe the same unchanged
    // dialog for minutes; re-emitting an identical snapshot each time is
    // needless IPC traffic. Skip only exact duplicates — any change in the
    // presentation-relevant fields publishes, so the final state is never
    // lost (clocks like ageMs are excluded on purpose: they always change).
    const key = JSON.stringify([interaction.phase, interaction.kind, interaction.reason,
      interaction.episode, interaction.stale, interaction.suspected]);
    if (key === this.lastPublishedInteractionKey) return;
    this.lastPublishedInteractionKey = key;
    // Presentation telemetry must not interrupt the execution-state/hold path.
    try {
      this.emit("instance_interaction", { name: this.name, interaction });
    } catch (err) {
      this.logger.debug({ err }, "Interaction listener failed");
    }
    try {
      this.broadcastFleetMessage({ type: "instance_interaction", instanceName: this.name, interaction });
    } catch (err) {
      this.logger.debug({ err }, "Interaction broadcast failed");
    }
  }

  private clearInteractionConfirmation(): void {
    if (this.interactionConfirmationTimer) clearTimeout(this.interactionConfirmationTimer);
    this.interactionConfirmationTimer = null;
  }

  private unverifyInteraction(monotonicAt = performance.now(), order = ++this.interactionCaptureSerial): void {
    if (!this.interactionObservation.unverify(this.interactionOwner(), monotonicAt, order)) return;
    this.clearInteractionConfirmation();
    this.publishInteraction();
  }

  private interactionEvidence(pane: string, dialogs: RuntimeDialog[]): InteractionEvidence | null {
    const login = LOGIN_FLOWS[this.config.backend ?? "claude-code"];
    let evidence: InteractionEvidence | null = null;
    if (login?.loginScreenActive?.(pane)) {
      evidence = { kind: "login", identity: pane.trim() };
    } else {
      // Bare backend regexes are not proof of a live modal. The canonical
      // isActive predicate replaces pattern.test(), preserving table order.
      const dialog = dialogs.find(d => d.isActive && (d.inputBlocked || d.blocksDelivery || d.holdOnly)
        && Daemon.dialogMatches(d, pane)
        // #1690: AgEnD's own switch dialog, being answered right now, is nobody's to answer.
        && !(this.ownSwitch && claudeSwitchDialog(pane) !== null));
      // #2844: a dialog AgEnD is answering itself is nobody's to answer — for AGEND_ANSWER_GRACE_MS of being on screen,
      // and only until its answers are reported as ignored. No evidence at all meanwhile: the catch-alls further down
      // the table match the same screen. A dialog still there after the grace (an Escape that did not take, keys that
      // could not be sent) is a person's again.
      if (dialog?.answeredByAgend) {
        const key = Daemon.answerKey(dialog);
        const now = performance.now();
        if (this.agendAnswerGrace?.key !== key) this.agendAnswerGrace = { key, since: now };
        if (now - this.agendAnswerGrace.since < AGEND_ANSWER_GRACE_MS
          && !(this.dialogAnswers?.reported && this.dialogAnswers.key === key)) return null;
      } else {
        this.agendAnswerGrace = null;
      }
      if (dialog) {
        const identity = dialog.requestIdentity?.(pane) ?? pane.replace(/\r/g, "")
          .split("\n").map(row => row.replace(/^([ \t]*)[❯›]([ \t]+)(?=\d\.|Yes\b|No\b|Resume\b)/, "$1$2").trimEnd())
          .filter(row => row.trim() !== "").join("\n");
        evidence = { kind: dialog.interactionKind ?? "dialog", dialogKey: Daemon.dialogKey(dialog), identity: `${dialog.pattern.source}\n${identity}` };
      } else {
        const weak = this.interactivePromptDetector.match(pane);
        if (weak) evidence = { kind: "suspected_terminal_input", identity: sanitizePaneTail(pane, 5).join("\n"), suspected: true };
      }
    }
    // No captured text leaves this function or the private observer identity.
    return evidence ? { ...evidence, identity: createHash("sha256").update(evidence.identity).digest("hex") } : null;
  }

  private observeInteractionPane(pane: string, observedAt: number, monotonicAt: number, dialogs = this.runtimeDialogs(), order = ++this.interactionCaptureSerial, allowConfirmation = true): boolean {
    const owner = this.interactionOwner();
    const evidence = this.interactionEvidence(pane, dialogs);
    if (!this.interactionObservation.observe(evidence, owner,
      observedAt, monotonicAt, this.interactionOutputRevision !== this.interactionObservedOutputRevision, order)) return false;
    this.interactionDialogKey = evidence?.dialogKey ?? null;
    this.interactionObservedOutputRevision = this.interactionOutputRevision;
    const interaction = this.getInteractionSnapshot();
    this.publishInteraction();
    if (interaction.phase !== "candidate" || interaction.suspected) {
      this.clearInteractionConfirmation();
      return true;
    }
    // One bounded extra read per ordinary observation. A confirmation that
    // finds a changed request waits for the existing monitor's next capture;
    // it cannot recursively create a permanent fast poll.
    if (allowConfirmation && !this.interactionConfirmationTimer) {
      this.interactionConfirmationTimer = setTimeout(() => {
        this.interactionConfirmationTimer = null;
        if (!sameInteractionOwner(owner, this.interactionOwner()) || this.runtimeMonitorsFrozen || this.spawning) return;
        void this.captureAndEvaluateInstanceState("interaction_confirmation");
      }, INTERACTION_CONFIRM_MS);
      this.interactionConfirmationTimer.unref?.();
    }
    return true;
  }

  /** Shared Fleet inputs: socket and native transports retain the same wake, epoch and raw-paste semantics. */
  private handleFleetMessage(msg: Record<string, unknown>, send: (reply: Record<string, unknown>) => void, current = () => true): boolean {
    if (msg.type === "hub_room_tools_changed") { this.ipcServer?.broadcast({type:"hub_room_tools_changed"}); return true; }
    // M-4418: every turn-producing input the Fleet numbered, at receipt — whatever its route.
    if (INPUT_ROUTES.has(msg.type as string)) this.noteInputSeq(msg.inputSeq);
    if (msg.type === "query_sessions") {
      send({ type: "query_sessions_response", sessions: [] });
      send(this.hubAnswerTurnStateMessage());   // M-3660
    } else if (msg.type === "fleet_inbound") {
      const meta = msg.meta as Record<string, string>;
      const targetSession = msg.targetSession as string | undefined;
      const deliveryEpoch = this.captureDeliveryEpoch(msg.delivery_epoch);
      // M-4350: counted from receipt (before the wake), until the paste queue holds it (released once, with no extra
      // microtask before the hand-off).
      this.admittedInputs++;
      let admitted = true;
      const released = (): void => { if (admitted) { admitted = false; this.admittedInputs--; } };
      void this.wake().then(() => {
        released();
        if (!current()) { this.noteInputsSettled(); this.deferDurableDelivery(meta, "native channel owner changed before pane submission"); return; }
        const inputId=this.requestContextLifecycle&&isHubQuestionMeta(meta)&&typeof msg.request_context_input_id==="string"?msg.request_context_input_id:undefined;
        const hubReplyId=typeof msg.hub_reply_input_id==="string"?msg.hub_reply_input_id:undefined;
        if(msg.hub_contact_input === true)this.pushChannelMessage(msg.content as string,meta,targetSession,deliveryEpoch,inputId,hubReplyId,true);
        else if(hubReplyId)this.pushChannelMessage(msg.content as string,meta,targetSession,deliveryEpoch,inputId,hubReplyId);
        else if(inputId)this.pushChannelMessage(msg.content as string,meta,targetSession,deliveryEpoch,inputId);
        else this.pushChannelMessage(msg.content as string,meta,targetSession,deliveryEpoch);
        this.noteInputsSettled();
      }).catch(err => {
        released(); this.noteInputsSettled();
        this.deferDurableDelivery(meta, `target wake failed before pane submission: ${(err as Error).message}`);
        this.logger.error({ err: (err as Error).message }, "Wake failed for inbound delivery");
      });
    } else if (msg.type === "raw_paste") {
      this.handleRawPasteIpcMessage(msg);
      this.holdRoutedInput(this.pasteLock);   // M-4418: until the paste lock it joined (its wake and write) settles
    } else if (msg.type === "config_update") {
      this.applyConfigUpdate(msg.config);
    } else if (msg.type === "steer") {
      const meta = (msg.meta ?? {}) as Record<string, string>;
      this.steerMessage(msg.content as string, meta, this.captureDeliveryEpoch(msg.delivery_epoch));
      this.holdRoutedInput(this.steerLock);   // M-4418
    } else if (msg.type === "btw") {
      const meta = (msg.meta ?? {}) as Record<string, string>;
      this.btwMessage(msg.content as string, meta, this.captureDeliveryEpoch(msg.delivery_epoch));
      this.holdRoutedInput(this.steerLock);   // M-4418
    } else if (msg.type === "fleet_schedule_trigger") {
      const payload = msg.payload as Record<string, unknown>;
      const meta = msg.meta as Record<string, string>;
      const deliveryEpoch = this.captureDeliveryEpoch(msg.delivery_epoch);
      // M-4418: on its way from receipt until it is in the paste queue (which counts it from there) or the wake failed.
      this.holdRoutedInput(this.wake(undefined, "schedule").then(() => { if (current()) this.pushChannelMessage(payload.message as string, meta, undefined, deliveryEpoch); }).catch(err => {
        this.logger.error({ err: (err as Error).message }, "Wake failed for scheduled delivery");
      }));
    } else if (msg.type === "query_instance_state") {
      void this.respondToInstanceStateQuery(msg, undefined, send);
    } else if (msg.type === "sub_topic_quiet_probe") {
      // M-4350: answered in order on this connection, so every input the Fleet wrote before it is counted, or settled.
      send({ type: "sub_topic_quiet", id: msg.id, ...this.deliveryQueueState(), inputsThrough: this.inputSeqThrough });
    } else return false;
    return true;
  }

  /**
   * Answer a FleetManager state query. Most callers only need the cached state,
   * but lifecycle decisions such as post-reply Cancel retirement need an
   * authoritative pane observation, as do delivery idle gates: after startup
   * the last transition can stay "working" even though the CLI has since
   * settled without emitting another control-mode output record.
   */
  private async respondToInstanceStateQuery(
    msg: Record<string, unknown>,
    socket: import("node:net").Socket | undefined,
    send?: (reply: Record<string, unknown>) => void,
  ): Promise<void> {
    try {
      if (msg.deliveryIdle === true) {
        await this.captureAndEvaluateInstanceState("delivery_idle_gate");
      } else if (msg.refresh === true) {
        await this.captureAndEvaluateInstanceState("state_query");
      }
      const snapshot = this.getInstanceStateSnapshot();
      const reply = {
        type: "instance_state_response",
        requestId: msg.requestId,
        instanceName: this.name,
        ...snapshot,
        state: this.isPaused ? "paused" : snapshot.state,
        processStatus: this.processStatus,
        pausedAt: this.lastPausedAt,
      };
      if (send) send(reply); else if (socket) this.ipcServer?.send(socket, reply);
    } catch (err) {
      this.logger.debug({ err: (err as Error).message }, "Instance state query failed");
    }
  }

  /** Gracefully stop the CLI while keeping its remain-on-exit tmux window. */
  /**
   * Mark the instance to pause as soon as its pane is idle. Used for auth
   * failures: pause() alone no-ops while the CLI is busy/stuck, which is the
   * usual state when the error surfaces. Cleared by a successful pause or wake.
   */
  requestPauseWhenIdle(opts: { reconfirmAuth?: boolean; reason?: PauseReason } = {}): void {
    if (this.pauseWakeState === "paused") return;
    const reconfirm = opts.reconfirmAuth === true;
    // An auth request wins over a pending non-auth one: the marker must not
    // later read as auto-wakeable when a login failure is among the causes.
    const reason = opts.reason ?? "auth";
    this.pendingPauseReason = this.pausePending && this.pendingPauseReason === "auth" ? "auth" : reason;
    // A pause already pending unconditionally stays unconditional.
    this.pauseReconfirmAuth = this.pausePending ? this.pauseReconfirmAuth && reconfirm : reconfirm;
    this.pausePending = true;
    // A conditional request is the only pause path it has (#1044): decide on
    // the current pane now instead of at the next state sweep, so a pane that
    // is already idle is not left open to a delivery in the meantime.
    if (reconfirm) void this.captureAndEvaluateInstanceState("deferred_pause");
  }

  /** The backend's own auth-error pattern, within the pane's last rows. */
  private authErrorAtPaneBottom(pane: string): boolean {
    const rows = pane.replace(/\r/g, "").split("\n").filter(r => r.trim() !== "");
    const bottom = rows.slice(-Daemon.AUTH_RECONFIRM_ROWS).join("\n");
    return (this.backend?.getErrorPatterns?.() ?? [])
      .filter(ep => ep.type === "auth_error")
      .some(ep => new RegExp(ep.pattern.source, ep.pattern.flags.replace("g", "")).test(bottom));
  }
  private static readonly AUTH_RECONFIRM_ROWS = 15;
  /** Why the deferred pause was requested; what its marker records (Phase 2a). */
  private pendingPauseReason: PauseReason = "auth";

  private nativePauseProof: (() => boolean) | null = null;
  /** Consume the exact idle proof synchronously after the lifecycle's await, before fencing and closing. */
  nativePauseStillReady(): boolean {
    const proof = this.nativePauseProof; this.nativePauseProof = null;
    if (proof?.()) return true;
    this.pauseRequested = false; return false;
  }
  /** Native lifecycle pause uses the ordinary idle/background/admission proof before closing its owned Job. */
  async nativePauseReady(admission?: CapacityNudgePauseGuard): Promise<boolean> {
    this.nativePauseProof = null;
    const native = this.nativePaneLifecycle, pane = this.tmux, owner = this.interactionOwner();
    const allowStuck = this.pauseAllowStuck; this.pauseAllowStuck = false;
    const ready = () => !!native && native === this.nativePaneLifecycle && native.current() && this.tmux === pane
      && sameInteractionOwner(owner, this.interactionOwner()) && !this.runtimeMonitorsFrozen && !this.spawning
      && this.processStatus === "running" && this.pasteQueueDepth === 0
      && (this.instanceState === "idle" || allowStuck && this.instanceState === "stuck") && (!admission || admission.current());
    if (!pane || !ready()) { this.pauseRequested = false; return false; }
    let text: string; try { text = await pane.capturePane(); } catch { this.pauseRequested = false; return false; }
    if (!ready() || admission && !admission.accepts(text) || this.backend?.isDraftIdlePane?.(text) === true || this.backend?.backgroundWorkRunning?.(text)
      || !allowStuck && !this.paneAuthoritativelyIdle(text)) { this.pauseRequested = false; return false; }
    this.nativePauseProof = ready; return true;
  }

  async pause(reason: PauseReason = "operator", admission?: CapacityNudgePauseGuard): Promise<void> {
    if (this.nativePaneLifecycle) throw Error("Native pause is owned by its Fleet lifecycle transition");
    const flight = this.pauseInner(reason, admission);
    const admissions = this.pauseAdmissions ??= new Set<Promise<void>>();
    admissions.add(flight);
    try { await flight; } finally { admissions.delete(flight); }
  }

  private async pauseInner(reason: PauseReason, admission?: CapacityNudgePauseGuard): Promise<void> {
    if (admission && !admission.current()) return;
    if (this.pauseWakeState === "paused") return;
    if (this.pauseWakeState === "pausing" || this.pauseWakeState === "waking") {
      await this.pauseWakeTransition;
      if (this.getPauseWakeState() !== "active") return;
    }
    if (this.deliveryWritesStopping || this.startupAborted || (admission && !admission.current())) return;
    // `pauseAllowStuck` is consumed here, not merely read: it authorises exactly
    // one pause from a stuck pane (the auth-deferred one) and must never leak
    // into an ordinary idle-timeout pause of a busy instance.
    const allowStuck = this.pauseAllowStuck;
    this.pauseAllowStuck = false;
    // Why this pause, for the stop record (#927): an idle pause and an
    // auth-deferred one look the same from the pane.
    const pauseReason = allowStuck ? "pause (auth-deferred, stuck pane)" : `pause (${reason})`;
    const pausableState = this.instanceState === "idle"
      || (allowStuck && this.instanceState === "stuck");
    if (!pausableState || this.pasteQueueDepth > 0) {
      this.pauseRequested = false;
      return;
    }
    // #1717: an idle pause is AgEnD-initiated and silent — it must not kill
    // the user's running background work the way an explicit stop may. Defer
    // this cycle while the backend reports background work; the next idle
    // tick retries once the task ends. A pane-capture failure proceeds (the
    // quit-menu handler below stays the backstop), never wedges unpaused.
    if ((admission || this.backend?.backgroundWorkRunning) && this.tmux) {
      const tmux = this.tmux;
      const windowId = tmux.getWindowId?.();
      const generation = this.spawnGeneration;
      let pane: string | null = null;
      try {
        pane = await tmux.capturePane();
      } catch { /* capture failed — pause as before, after revalidation */ }
      // #1730 P2-2: the await yields — the pane read is only valid for the
      // world it was taken from. Revalidate owner, phase, state and queue
      // before acting on it; anything that moved defers this cycle.
      if (this.deliveryWritesStopping || this.startupAborted
        || (admission && (!admission.current() || pane === null || !admission.accepts(pane)))
        || this.tmux !== tmux
        || this.tmux?.getWindowId?.() !== windowId
        || this.spawnGeneration !== generation
        || this.getPauseWakeState() !== "active"
        || !(this.instanceState === "idle" || (allowStuck && this.instanceState === "stuck"))
        || this.pasteQueueDepth > 0) {
        this.logger.info("Deferring auto-pause: pause preconditions changed during the pane read");
        this.pauseRequested = false;
        return;
      }
      if (pane !== null && this.backend?.backgroundWorkRunning?.(pane)) {
        this.logger.info("Deferring auto-pause: background work is still running");
        this.pauseRequested = false;
        return;
      }
    }

    this.pauseWakeState = "pausing";
    this.healthCheckPaused = true;
    this.freezeRuntimeMonitors();
    const transition = (async () => {
      try {
        await this.checkpointSessionId();
        await this.sendQuitSequence(pauseReason, "pause", { watchRelaunch: true });

        let exited = false;
        for (let i = 0; i < 15; i++) {
          await new Promise(r => setTimeout(r, 200));
          const status = await this.tmux?.getPaneStatus();
          if (status && !status.alive) { exited = true; break; }
          if (await this.cancelQuitConfirmation(pauseReason)) break;
        }
        if (!exited) {
          await this.killProcessTree("SIGTERM", `${pauseReason}: the CLI outlived its quit grace`);
          await new Promise(r => setTimeout(r, 1_000));
          const status = await this.tmux?.getPaneStatus();
          if (status?.alive) {
            await this.killProcessTree("SIGKILL", `${pauseReason}: the CLI survived SIGTERM`);
            await new Promise(r => setTimeout(r, 200));
          }
        }
        const finalStatus = await this.tmux?.getPaneStatus();
        if (!finalStatus || finalStatus.alive) {
          throw new Error("Auto-pause could not stop the CLI while preserving its tmux window");
        }

        this.pauseWakeState = "paused";
        this.autoPauseController.markPaused();
        writePausedMarker(this.instanceDir, this.lastPausedAt ?? Date.now(), reason);
        this.publishWorkingState("execution");
        this.logger.info({ reason, pausedAt: this.lastPausedAt }, "Instance paused");
        this.broadcastFleetMessage({
          type: "instance_state", instanceName: this.name, state: "paused", pausedAt: this.lastPausedAt,
        });
        this.emit("auto_paused", { name: this.name, reason, pausedAt: this.lastPausedAt });
      } catch (err) {
        this.pauseWakeState = "active";
        this.healthCheckPaused = false;
        this.pauseRequested = false;
        this.resumeRuntimeMonitors();
        throw err;
      }
    })();
    this.pauseWakeTransition = transition;
    try { await transition; } finally {
      if (this.pauseWakeTransition === transition) this.pauseWakeTransition = null;
    }
  }

  /** Whether an admitted pause or published pause/wake still owns this launch. */
  get hasPendingPauseWake(): boolean {
    return !!this.pauseAdmissions?.size
      || !!this.pauseWakeTransition && (this.pauseWakeState === "pausing" || this.pauseWakeState === "waking");
  }

  /** Settle pane admission as well as the published pause/wake transition. */
  async waitForPauseWakeTransition(): Promise<void> {
    while (this.hasPendingPauseWake) {
      await Promise.all([...this.pauseAdmissions ?? [], ...(this.pauseWakeTransition ? [this.pauseWakeTransition] : [])]);
    }
  }

  /** Respawn the CLI in the preserved window and block until its prompt is ready. */
  async wake(timeoutMs = 30_000, reason: WakeReason = "message"): Promise<void> {
    this.assertSessionOomAdmission();
    // An explicit wake (e.g. after the user re-logs in) cancels a deferred
    // auth pause — otherwise the instance would pause again the moment it idles.
    this.pausePending = false;
    this.pauseReconfirmAuth = false;
    if (!this.staleAuthIssue()) this.authFailureUnresolved = false;
    this.unverifiedAuthMatch = null;
    this.loginScreenReported = false;
    this.fatalStartupReported = false;
    this.fatalStartupBlocked = false;
    if (this.pauseWakeState === "active") return;
    if (this.pauseWakeState === "pausing") await this.pauseWakeTransition;
    if (this.getPauseWakeState() === "active") return;
    if (this.pauseWakeState === "waking") {
      await this.pauseWakeTransition;
      return;
    }
    // M-4315: a credential change holds this paused agent's wake until it ends; the spawn then reads what it left.
    if (this.claudeCredentialWakeHold) { await this.claudeCredentialWakeHold; return this.wake(timeoutMs, reason); }

    const startedAt = performance.now();
    this.pauseWakeState = "waking";
    this.beginSpawn();
    // A wake is a real resume launch: it gets at least the backend's resume
    // budget (kiro: 60s — the conversation must come back from the backend
    // before anything paints), never less than the caller's or the configured
    // startup_timeout_ms.
    const budgetMs = this.wakeBudgetMs(timeoutMs);
    // No outer race. trySpawn cannot be cancelled: racing it against a timer
    // and giving up left the daemon "paused" (monitors frozen) while the spawn
    // went on to revive the window behind its back. Every phase inside is
    // bounded on its own terms — the SpawnGate wait is deliberate storm /
    // concurrency coordination, first output + idle is `budgetMs`, the dialog
    // scan is STARTUP_DIALOG_BUDGET_MS — so the outcome is always trySpawn's
    // own verdict. A soft timer only makes a slow wake visible in the log.
    const wakeFence = this.launchFenceEpoch;
    const wakeGeneration = this.spawnGeneration;
    const isCurrent = () => !this.startupAborted && this.launchFenceEpoch === wakeFence
      && this.spawnGeneration === wakeGeneration && this.pauseWakeState === "waking";
    // The shared transition covers baseline initialization as well as spawn.
    // Every wake().then(deliver) caller must wait for the same admission edge.
    const transition = (async () => {
      try {
        await this.autoPauseController.wakeOnDeliver(async () => {
          const slow = setTimeout(() => {
            this.logger.warn({ budgetMs }, "Wake is exceeding its budget — still waiting for the spawn (it cannot be cancelled)");
          }, budgetMs + STARTUP_DIALOG_BUDGET_MS);
          slow.unref?.();
          try {
            const ready = await this.trySpawn(true, budgetMs);
            if (!ready) throw new Error(`Wake failed: the CLI did not become ready (budget ${budgetMs}ms)`);
          } finally {
            clearTimeout(slow);
          }
        });
        if (!isCurrent()) throw new Error("Wake cancelled: the launch was superseded");
        if (!await this.resetTranscriptBeforeAdmission() || !isCurrent()) {
          throw new Error("Wake cancelled: transcript initialization was superseded");
        }
        this.pauseWakeState = "active";
        this.healthCheckPaused = false;
        this.pauseRequested = false;
        // trySpawn resolved only after the new CLI reached its ready prompt.
        // Discard any recovery gate retained while monitors were frozen.
        this.clearErrorRecoveryGate();
        clearPausedMarker(this.instanceDir);
        this.resumeRuntimeMonitors();
        this.publishWorkingState("execution");
        const durationMs = Math.round(performance.now() - startedAt);
        this.logger.info({ reason, durationMs }, "Instance ready after wake");
        this.broadcastFleetMessage({
          type: "instance_state", instanceName: this.name, state: this.instanceState, pausedAt: null,
        });
        this.emit("auto_woke", { name: this.name, reason, durationMs });
      } catch (err) {
        if (isCurrent()) {
          this.pauseWakeState = "paused";
          this.healthCheckPaused = true;
        }
        this.logger.error({ err: (err as Error).message }, "Instance wake failed");
        throw err;
      } finally {
        this.endSpawn();
      }
    })();
    this.pauseWakeTransition = transition;
    try { await transition; } finally {
      if (this.pauseWakeTransition === transition) this.pauseWakeTransition = null;
    }
  }

  /** A reset baseline must settle before a launch admits new work. */
  private async resetTranscriptBeforeAdmission(): Promise<boolean> {
    this.roomModelMonitor?.resetOffset();
    const monitor = this.transcriptMonitor;
    const fence = this.launchFenceEpoch, generation = this.spawnGeneration;
    monitor?.resetOffset();
    await monitor?.initialize();
    return !this.startupAborted && this.launchFenceEpoch === fence
      && this.spawnGeneration === generation && this.transcriptMonitor === monitor;
  }

  /**
   * One line per edge, until the instance is flapping. The edges themselves are
   * still published to every observer; only the log is limited, so the next
   * flap cannot bury the fleet log the way #1116 did. The first suppressed edge
   * warns once (that is the signal worth reading), and a summary follows every
   * window while it lasts and at the first edge after it calms.
   */
  private logStateEdge(previous: InstanceState, snapshot: InstanceStateSnapshot): void {
    const now = Date.now();
    this.stateEdgeTimes.push(now);
    while (this.stateEdgeTimes.length && this.stateEdgeTimes[0] <= now - STATE_EDGE_LOG_WINDOW_MS) this.stateEdgeTimes.shift();
    const edges = this.stateEdgeTimes.length;
    const fields = { previousState: previous, state: snapshot.state, unchangedForMs: snapshot.unchangedForMs };
    if (edges <= STATE_EDGE_LOG_BURST) {
      if (this.stateEdgesNotLogged > 0) {
        this.logger.info({ notLogged: this.stateEdgesNotLogged }, "Instance execution state edges were not logged while it was flapping");
        this.stateEdgesNotLogged = 0;
      }
      // #2482: idle ↔ working is every turn (40% of daemon.log): debug. Anything involving stuck stays INFO.
      const routine = previous !== "stuck" && snapshot.state !== "stuck";
      this.logger[routine ? "debug" : "info"](fields, "Instance execution state changed");
      return;
    }
    if (this.stateEdgesNotLogged === 0) {
      this.stateEdgeSummaryAt = now;
      this.logger.warn({ edgesInWindow: edges, windowMs: STATE_EDGE_LOG_WINDOW_MS, backend: this.backend?.binaryName },
        "Instance execution state is flapping — per-edge logging suppressed; the pane is repainting without a stable idle/working reading");
    } else if (now - this.stateEdgeSummaryAt >= STATE_EDGE_LOG_WINDOW_MS) {
      this.stateEdgeSummaryAt = now;
      this.logger.warn({ notLogged: this.stateEdgesNotLogged, edgesInWindow: edges },
        "Instance execution state is still flapping");
    }
    this.stateEdgesNotLogged++;
    this.logger.debug(fields, "Instance execution state changed (flapping, not logged at info)");
  }

  private applyInstanceStateSnapshot(snapshot: InstanceStateSnapshot, pane?: string): void {
    const previous = this.instanceState;
    // A live safety menu owns stdin.  It may still contain Claude's persistent
    // `❯` ready marker, but that is not an idle turn and must not clear pending
    // work, retire Cancel, arm auto-pause, or enter the generic stuck path.
    // Keep the public execution state unchanged until the menu disappears; the
    // dedicated input_blocked event carries the reason to observers.
    if (this.inputBlockedDialogKey !== null) {
      this.logger.debug({ dialog: this.inputBlockedDialogKey }, "Suppressing execution-state edge while CLI input is blocked by a dialog");
      // #1241 P2-2: stdin-owned work is not idle evidence. A pending window
      // measured through a dialog would recover on pre-dialog idle time, so
      // the block dissolves it; the silence after the dialog clears starts a
      // fresh interval below.
      this.sawBlockedInput = true;
      this.clearReplyGuardConfirm();
      return;
    }
    // #1241 P2-2: the block just lifted. With the pane idle, evaluate like an
    // edge so a genuine miss re-accumulates a full window instead of inheriting
    // pre-dialog idle time (or never re-arming at all when the daemon froze at
    // idle). Only arming runs here: recovery-phase turns keep their lifecycle.
    const justUnblocked = this.sawBlockedInput;
    this.sawBlockedInput = false;
    if (justUnblocked && snapshot.state === "idle") {
      const unblockedTurn = this.turnReplyGuard.snapshot();
      if (unblockedTurn && unblockedTurn.phase === "awaiting") this.maybeProxyReplyOnTurnEnd(pane);
    }
    if (snapshot.state === "working" && this.recoveryBootSettled
      && this.workingRecoveryInputOwner !== JSON.stringify(this.interactionOwner())) this.recoveryNativeWork = true;
    if (snapshot.state !== "idle") this.instanceIdleSinceMono = null;
    else if (this.instanceState !== "idle" || this.instanceIdleSinceMono === null) this.instanceIdleSinceMono = performance.now();
    this.instanceState = snapshot.state;
    this.acceptedInstanceSnapshot = { ...snapshot };
    // Reuse an already-captured pane and the backend's pure parser, never capture for the journal.
    if (typeof pane === "string" && this.backend?.backgroundWorkRunning) {
      try {
        const background = this.backend.backgroundWorkRunning(pane);
        if (background !== this.workingBackgroundObservation) {
          this.workingBackgroundObservation = background;
          this.publishWorkingState("background");
        }
      } catch { /* Observational parsing cannot change accepted execution state. */ }
    }

    // OpenCode creates its session lazily on the first submitted message.
    // Waiting until stop/pause to persist that id loses resume state when the
    // fleet is SIGKILLed or the host reboots.
    // Idle observations are safe checkpoints; the 60s safety sweep also gives
    // us a bounded retry if session creation produced no visible state edge.
    // The discovery behind it is a CLI listing: it runs in the background (single-flight, at most
    // once per SESSION_CHECKPOINT_IDLE_THROTTLE_MS), never on this synchronous path (#1160).
    if (snapshot.state === "idle" && this.backend?.binaryName === "opencode") {
      this.checkpointSessionIdInBackground();
    }

    // #1241: the turn demonstrably continued — work observed after an idle
    // edge dissolves a pending guard confirmation. A later genuine end
    // re-arms it with a fresh edge.
    if (snapshot.state !== "idle") {
      this.turnReplyGuard.noteTurnActivity();
      const pending = this.replyGuardIdleConfirm;
      const turn = this.turnReplyGuard.snapshot();
      if (pending && turn && turn.generation === pending.generation && turn.phase === "awaiting") {
        this.clearReplyGuardConfirm();
        this.logger.debug({ correlationId: turn.target.correlationId, generation: turn.generation },
          "Reply guard confirmation dropped — work observed after the idle edge, the turn continued");
      }
    }

    // Only a transition back to idle completes pending work. Repeated idle
    // observations between enqueue and paste must not clear a newer inbound.
    if (snapshot.state === "idle" && previous !== "idle") {
      // Claude can return to idle without having sent the input. Publish the real pane state
      // while keeping that input pending for the operator.
      const acceptedIdle = !this.claudeSessionIssue() && this.pendingWork.recordIdle(snapshot.observedAt);
      // The turn is over. A transcript can end on a tool_use with no matching
      // tool_result (interrupted, crashed, cancelled), which would otherwise leave
      // the last tool pinned to the progress line for the rest of the session.
      this.publishActivity(null);
      this.resetToolProgress();
      // Must run before the mcpRestartPending branch below: the pane text is the
      // only copy of the answer, and the revival restart is about to clear it.
      if (acceptedIdle) this.maybeProxyReplyOnTurnEnd(pane);
    } else if (snapshot.state === "idle") {
      // #1241: steady idle between edges. A pending confirmation whose window
      // has elapsed is promoted to a real evaluation here — proven idle,
      // not the first output gap.
      this.maybeConfirmReplyGuardIdle(pane);
    }

    if (snapshot.state !== previous) {
      this.logStateEdge(previous, snapshot);
      this.publishWorkingState("execution");
      this.emit("instance_state", { name: this.name, ...snapshot });
      this.broadcastFleetMessage({ type: "instance_state", instanceName: this.name, ...snapshot,
        turnEvidence: this.turnEvidence(), turnActivityAt: this.turnWatch.activityAt });
      this.noteTurnEdge(snapshot.state);
      if (snapshot.state === "stuck" && pane && this.instanceStateReadyPattern) {
        this.handleStuckTransition(pane, snapshot, this.instanceStateReadyPattern);
      }
    }

    if (snapshot.state !== "idle") this.pauseRequested = false;
    // A pause deferred by an auth failure: retry the moment the pane settles.
    // "stuck" counts as settled here, and that is the whole point — an expired
    // session cannot complete the turn it is holding, so the pane never returns
    // to idle and waiting for idle meant waiting forever. The instance stayed
    // live, kept its warm slot, and re-raised a hang alert on every scan.
    if (this.pausePending && (snapshot.state === "idle" || snapshot.state === "stuck") && this.pasteQueueDepth === 0) {
      this.pausePending = false;
      const reconfirm = this.pauseReconfirmAuth;
      this.pauseReconfirmAuth = false;
      // An unreadable pane keeps the pause: when in doubt, stop feeding a CLI
      // that may be unable to answer (42512a46).
      if (reconfirm && pane !== undefined && !this.authErrorAtPaneBottom(pane) && !this.claudeSignInLostIssue()) {
        this.authFailureUnresolved = false;
        this.logger.warn({ state: snapshot.state },
          "Deferred auth pause dropped: the auth-error text is no longer at the bottom of the pane at the end of the turn, "
          + "and this backend has no auth check to confirm it (likely conversation text)");
        return;
      }
      this.pauseAllowStuck = snapshot.state === "stuck";
      const reason = this.pendingPauseReason;
      this.pendingPauseReason = "auth";
      this.emit("auto_pause_requested", { name: this.name, idleSince: snapshot.stateChangedAt, reason });
      return;
    }
    // A restart deferred by a dead MCP server: the turn it must not interrupt is
    // over. Skip auto-pause evaluation this tick — the restart supersedes it.
    if (this.mcpRestartPending && snapshot.state === "idle" && this.pasteQueueDepth === 0) {
      this.fireMcpRestartRequest("idle_edge");
      return;
    }
    // A work lease (Phase 2a) holds only this idle-timeout pause: a target the
    // fleet just woke for queued work, or one with a submission in flight, must
    // not be put back to sleep before that work reaches it. The auth-deferred
    // pause above and operator pauses never consult it.
    if (!this.claudeSessionIssue() && !this.pauseRequested && this.pasteQueueDepth === 0 && this.autoPauseController.observe(snapshot.state)
      && !this.workLeaseActive()) {
      this.pauseRequested = true;
      this.emit("auto_pause_requested", { name: this.name, idleSince: snapshot.stateChangedAt, reason: "idle" satisfies PauseReason });
    }
  }

  /**
   * An inbound message is in the CLI — the turn it starts owns the proxy-reply
   * evidence. Called after deliverMessage confirms the paste, not on arrival: a
   * message can arrive mid-turn and sit queued, and marking at arrival would let
   * the PREVIOUS turn's idle edge consume (and reset) the new turn's state.
   */
  private markTurnStarted(meta: Record<string, string>, deliveredText: string, deliveryEpoch = this.deliveryEpoch, queuedHandoff = false, verdict?:DeliveryVerdict, hubReply?:Readonly<HubReplyRoute>): void {
    // Cancel may have interrupted an in-flight paste before its promise settled.
    // Its late success must not re-arm the turn that the user just cancelled.
    if (!this.isDeliveryEpochCurrent(deliveryEpoch)) return;
    // #4657: every input that reaches the pane is noted, a schedule's or a peer's too: only a person's web message that
    // is still the last input can root a Test Room scene lease (no deferral into a later turn).
    this.sceneTurns?.noteInput(meta);
    // New input, including a peer/system input, cannot inherit an earlier draft.
    // If its transcript was already polled before paste confirmation, prefer a generic recovery.
    this.replyDraft.reset();
    // Channel turns started by a person. Cross-instance, schedules (silent or
    // not), and AgEnD system notices must not expect a reply to a person (#2544):
    // a proxy or recovery notice would land in the last USER topic, or flag a
    // heartbeat that was told not to report. A web message on a fleet with no
    // chat platform has no chat_id (its reply goes to the web chat through the
    // fleet's web-only sink), but it is a person waiting for an answer all the
    // same: the guard arms for it (alpha.2).
    const requestContext = this.requestContextTurnSnapshot();
    const ownedReplyTarget=hubReply&&!queuedHandoff?this.hubReplyInputs.target(hubReply):requestContext?this.requestContextLifecycle?.replyTarget?.(requestContext):null;
    const prior=this.turnReplyGuard?.snapshot();
    if(prior&&(ownedReplyTarget?.hubRoute||prior.target?.hubRoute)&&prior.target?.hubRoute?.binding!==ownedReplyTarget?.hubRoute?.binding)this.turnReplyGuard.complete(prior.generation);
    if (!turnExpectsPersonReply(meta) && !ownedReplyTarget) {
      this.logger.debug({
        source: meta.source || null,
        user: meta.user || null,
        from_instance: meta.from_instance || null,
      }, "Reply guard skipped — turn was not started by a person");
      return;
    }
    // The last non-empty line of what we pasted: everything on screen after it
    // is the agent's own output.
    const inboundMarker = deliveredText.split(/\r?\n/).map(l => l.trim()).filter(Boolean).pop();
    const deliveredAt = Date.now();
    // #1241 P2-1: carry pre-arm work evidence over the arm, bounded by this
    // delivery's ingress — output the paste produced before it confirmed.
    this.turnReplyGuard.arm({
      adapterId: meta.adapter_id || undefined,
      chatId: meta.chat_id,
      threadId: meta.thread_id || undefined,
      messageId: meta.message_id || undefined,
      correlationId: meta.correlation_id || undefined,
      ...(ownedReplyTarget??{}),
      inboundMarker,
      deliveredText,
      deliveredAt,
    }, this.pendingWork.lastInboundTimestamp(), requestContext&&ownedReplyTarget?{binding:requestContext.token,target:ownedReplyTarget}:undefined);
    if(requestContext && verdict?.pendingReply){
      const route=this.captureRequestContextReplyRoute(requestContext);
      if(route)verdict.pendingReply.arm(route);else verdict.pendingReply.refuse();
    }
    if(hubReply&&this.hubReplyInputs.attempted(hubReply)){
      const attempt=this.turnReplyGuard.beginToolAttempt(true,true);
      if(this.hubReplyInputs.answered(hubReply)||this.hubReplyInputs.failed(hubReply))this.turnReplyGuard.settleToolAttempt(attempt,this.hubReplyInputs.answered(hubReply));
    }
    // Prism (a247eea1): a withdraw that stopped this question before its submission was confirmed: its guard stands
    // down at once (no reminder for it). Another delivery's turn ends the withdraw's hold.
    if (this.withdrawnHubQuestion) {
      const t = this.turnReplyGuard.snapshot()?.target;
      if ((t?.hubRoute?.correlationId ?? t?.correlationId) === this.withdrawnHubQuestion) this.standDownWithdrawnHubGuard();
      else this.withdrawnHubQuestion = null;
    }
    const armed = this.turnReplyGuard.snapshot()!;
    this.sceneTurns?.noteArmed(armed.generation);
    if(hubReply&&this.hubReplyInputs.current(hubReply))this.broadcastFleetMessage({type:"hub_question_delivered",correlationId:hubReply.correlationId});
    this.workingTurnDelivery = { generation: armed.generation, deliveryId: meta.delivery_id || null };
    this.workingTurnRequestContext = requestContext ? { generation: armed.generation, snapshot: requestContext } : null;
    this.publishWorkingState("turn_started");
    // #1209: persist the in-flight turn with a seam checkpoint. A marker
    // that survives a restart is an interrupted turn by construction —
    // completion (via the guard's onComplete) and cancel paths delete it.
    // Synchronous by necessity: a crash between arm and write must not lose
    // the interruption. Reads are windowed/bounded (see turn-resume.ts).
    // A resumed continuation never re-arms (P3a): episode-once means a crash
    // during the continuation boots clean instead of chaining resumes.
    // #2544: a reply that settled before this arm already answered the person —
    // writing a marker would re-inject a continuation for a finished turn.
    // #3030: a message only queued in the busy CLI has not started a turn: the interrupted turn is still the running one,
    // and a queued message lost to a restart is the hand-off record's to redeliver, not a continuation's.
    if (!this.claudeSessionIssue() && !armed.target.hubRoute && !this.nativePaneLifecycle && !meta.resumedContinuationOf && !armed.completionDelivered && !queuedHandoff) {
      const resumeBackend = this.config.backend ?? this.backend?.binaryName ?? this.runtimeIdentity?.backend;
      const resumeCwd = this.config.working_directory ?? "";
      writeInFlightTurnMarker(this.instanceDir, {
        version: 1,
        deliveryId: meta.delivery_id || undefined,
        correlationId: meta.correlation_id || undefined,
        messageId: meta.message_id || undefined,
        chatId: meta.chat_id,
        threadId: meta.thread_id || undefined,
        adapterId: meta.adapter_id || undefined,
        backend: resumeBackend ?? "unknown",
        cwd: resumeCwd,
        armedAt: Date.now(),
        before: readResumeFingerprint(normalizeResumeBackend(resumeBackend), this.resumeRoots(resumeCwd)),
      });
    }
  }

  /** #1209: which seam reader serves this instance (live config preferred). */
  private resolveResumeBackend(): ResumeBackend | null {
    return normalizeResumeBackend(
      this.config.backend ?? this.backend?.binaryName ?? this.runtimeIdentity?.backend,
    );
  }

  /** #1209: whether the marker's delivery is still owned by the durable path. */
  private isMarkerDeliveryPending(marker: InFlightTurnMarker): boolean {
    const id = marker.deliveryId;
    if (!id) return false;
    try {
      const row = this.deliveryOutbox?.get?.(id);
      return !!row && (RESUME_BLOCKING_DELIVERY_STATES as readonly string[]).includes(row.state);
    } catch {
      return false;
    }
  }

  /**
   * #1209 ACP-resume-like gate: one bounded continuation for the turn that
   * was in flight when the process died. The one-shot marker is consumed
   * FIRST (episode-once: at most one continuation per interrupted turn, even
   * if the inject below throws or the process dies holding the grace wait),
   * then the pure gate in turn-resume.ts decides. A hold inside the flush
   * grace sleeps once and re-gates with a fresh read; a second hold denies
   * rather than waiting forever. Returns a short outcome for logs/tests.
   */
  private async maybeResumeInterruptedTurn(): Promise<string> {
    const marker = consumeInFlightTurnMarker(this.instanceDir);
    if (!marker) return "none";
    this.recoveryLegacyCovered = true;
    // P1 fence: capture before any await. A cancel (deliveryEpoch),
    // respawn (spawnGeneration) or stop/pause (launchFenceEpoch) during the
    // grace hold must stale this gate — the push below rechecks, and the
    // push path itself carries the then-current epoch, so a post-push
    // cancel still drops the queued paste. Fence follows the write (#1192).
    const gateEpoch = this.deliveryEpoch;
    const gateSpawn = this.spawnGeneration;
    const gateFence = this.launchFenceEpoch;
    const gateFresh = (): boolean =>
      this.deliveryEpoch === gateEpoch
      && this.spawnGeneration === gateSpawn
      && this.launchFenceEpoch === gateFence;
    const backend = this.resolveResumeBackend() ?? normalizeResumeBackend(marker.backend);
    const roots = this.resumeRoots(this.config.working_directory ?? "");
    // This boot's CLI spawn is what the daemon itself caused: pre-restart
    // writes (including pre-crash progress) are excluded, and the flush
    // grace holds the decision until post-spawn writes are observable.
    const daemonCausedMtimeMs = this.lastSpawnAt > 0 ? this.lastSpawnAt : -1;
    const gate = (after: TurnFingerprint | null, nowMs: number) => decideTurnResume({
      marker,
      before: marker.before,
      after,
      daemonCausedMtimeMs,
      nowMs,
      crashLoopBoot: this.bootSkippedResume,
      deliveryPending: this.isMarkerDeliveryPending(marker),
    });
    const readAfter = (): TurnFingerprint | null =>
      backend ? readResumeFingerprint(backend, roots) : null;
    let decision = gate(readAfter(), Date.now());
    if (decision.action === "wait") {
      const waitMs = decision.waitMs;
      await new Promise(resolve => setTimeout(resolve, waitMs));
      const recheck = gate(readAfter(), Date.now());
      decision = recheck.action === "wait"
        ? {
          action: "skip" as const,
          reason: "unobservable" as const,
          detail: "still inside the flush grace after the hold; default-deny",
        }
        : recheck;
    }
    // The hold above is the only await on this path: recheck the fence
    // after it (and before the write). Stale → skip quietly, never an
    // error notice — the cancel/stop owner already reported itself.
    if (!gateFresh()) {
      this.logger.info("Interrupted-turn continuation dropped — cancel/stop/pause/respawn during the grace hold");
      return "skipped-stale";
    }
    if (decision.action === "inject") {
      const continuation = buildResumeContinuation(marker);
      try {
        this.pushChannelMessage(continuation.text, continuation.meta);
      } catch (err) {
        this.logger.warn({ err }, "Interrupted-turn continuation failed to queue");
        return "inject-failed";
      }
      this.logger.info(
        { correlationId: marker.correlationId },
        "Injected one bounded continuation for the interrupted turn",
      );
      return "injected";
    }
    this.logger.info(
      { reason: decision.reason, detail: decision.detail },
      "Interrupted turn NOT resumed",
    );
    return `skipped-${decision.reason}`;
  }



  /**
   * Turn ended (busy→idle edge): if the MCP server is dead and none of the
   * channel tools verifiably delivered anything this turn, the agent's answer is
   * stranded on screen — relay it. The daemon's own IPC route to the fleet
   * manager does not pass through the dead MCP server. Consuming the turn state
   * here (edge-triggered, then reset) is what makes it at most once per turn.
   */
  /**
   * #1241: promote a pending idle-edge confirmation once the window has
   * elapsed. Steady idle with no reply and no work since the edge is proven
   * idle; anything else dissolves the confirmation and leaves the turn armed.
   */
  private maybeConfirmReplyGuardIdle(pane?: string): void {
    if (this.claudeSessionIssue()) return;
    const pending = this.replyGuardIdleConfirm;
    // #1377: if a successful settle already cleared the confirmation window,
    // check if completionDelivered became true — if so, complete the guard
    // on the next steady-idle tick so the guard doesn't persist indefinitely.
    // Also handle a late failure ACK (replyAttemptFailed) that arrived after
    // an idle edge with busyObserved=false: no confirm window was armed at that
    // edge (no_busy_since_arm returned early), so failure must be reported here.
    if (!pending) {
      const turn = this.turnReplyGuard.snapshot();
      if (!turn || turn.cancelledByUser || turn.phase !== "awaiting") return;
      if (turn.completionDelivered) {
        this.turnReplyGuard.complete(turn.generation);
      } else if (turn.replyAttemptFailed) {
        this.turnReplyGuard.complete(turn.generation);
        this.reportReplyDropWithoutRetry(turn, "reply_failed_or_unknown");
      }
      return;
    }
    if (this.isPaused || performance.now() < pending.confirmAt) return;
    this.maybeProxyReplyOnTurnEnd(pane, true);
  }

  private maybeProxyReplyOnTurnEnd(pane?: string, confirmed = false): void {
    const turn = this.turnReplyGuard.snapshot();
    if (!turn || this.isPaused || this.claudeSessionIssue()) return;

    if (turn.completionDelivered) {
      if (turn.phase === "recovering") {
        this.emit("reply_drop_recovered", {
          name: this.name,
          correlationId: turn.target.correlationId,
          generation: turn.generation,
        });
      }
      this.clearReplyGuardConfirm();
      this.turnReplyGuard.complete(turn.generation);
      return;
    }

    // An intentional stop is not a dropped reply. Successful in-flight replies
    // still settle above, but cancellation cannot start another model turn.
    if (turn.cancelledByUser) {
      this.clearReplyGuardConfirm();
      this.turnReplyGuard.complete(turn.generation);
      return;
    }

    // #2822: a turn whose newest transcript event is Claude's usage-limit error could not have replied — no recovery
    // turn, no drop report: the limit is told once (the notice and Needs you). Only that record counts: pane text and
    // an error from before this turn began do not.
    if (this.personTurnEndedOnUsageLimit()) {
      this.logger.info({ correlationId: turn.target.correlationId }, "Turn ended on Claude's usage-limit error — no reply recovery");
      this.clearReplyGuardConfirm();
      this.turnReplyGuard.complete(turn.generation);
      return;
    }

    // A second idle edge ends the one permitted recovery turn. Never create a
    // third turn or guess at terminal text; make the failure visible instead.
    if (turn.phase === "recovering") {
      this.clearReplyGuardConfirm();
      this.turnReplyGuard.complete(turn.generation);
      this.reportUnrecoveredReplyDrop(turn);
      return;
    }

    // Claude sometimes prints a broken XML tool call as plain text and returns
    // idle without ever invoking `reply`. This is independent of MCP liveness:
    // the model malformed the call before the server could receive it.
    if (!turn.target.hubRoute && this.isClaudeCodeBackend() && pane) {
      const malformed = detectMalformedClaudeToolCall(pane, { inboundMarker: turn.target.inboundMarker });
      if (malformed) {
        const stale = malformed.signature === this.lastMalformedToolCallSignature;
        this.lastMalformedToolCallSignature = malformed.signature;
        if (!stale) {
          this.logger.warn({ correlationId: turn.target.correlationId, extractable: malformed.text != null },
            malformed.text
              ? "Malformed Claude tool call detected — attempting to recover reply text"
              : "Malformed Claude tool call detected — reply text could not be extracted");
          if (malformed.text) {
            this.queueMalformedReplyRecovery(turn, malformed.text);
          } else if (this.replyCompletionGuardEnabled() && this.mcpServerAlive().alive) {
            this.emit("malformed_tool_call", {
              name: this.name,
              correlationId: turn.target.correlationId,
              recovered: false,
              recoveryStarted: true,
            });
            this.startReplyRecovery(turn, "malformed_call");
          } else {
            this.emit("malformed_tool_call", {
              name: this.name,
              correlationId: turn.target.correlationId,
              recovered: false,
            });
            this.turnReplyGuard.complete(turn.generation);
          }
        } else {
          this.turnReplyGuard.complete(turn.generation);
        }
        // Never let the broader dead-MCP fallback relay the XML/chrome too.
        return;
      }
    }

    // Preserve the dead-MCP proxy path and its explicit opt-in. Any verified
    // outbound action suppresses a duplicate proxy; only a delivered
    // human-facing channel action satisfies the completion guard below.
    if (!turn.target.hubRoute && !turn.outboundDelivered && this.config.mcp_proxy_reply === true
      && (this.nativePaneLifecycle ? this.nativePaneLifecycle.mcpProof() === "dead" : mcpServerState(this.instanceDir).state === "dead")) {
      this.turnReplyGuard.complete(turn.generation);
      void this.sendProxyReply(pane, turn.target);
      return;
    }

    if (!this.replyCompletionGuardEnabled() || !this.mcpServerAlive().alive) {
      this.turnReplyGuard.complete(turn.generation);
      return;
    }

    // #1241: an idle edge is not proof the turn ended. Two gates before the
    // recovery prompt goes anywhere near the CLI's input:
    // 1. work must have been observed after this generation armed — otherwise
    //    the "edge" is a pane flicker (or a stale working state) mid-turn,
    //    and the turn stays armed for its real end;
    // 2. the edge must persist: the first qualifying edge only arms a
    //    confirmation window, and recovery starts only when steady idle past
    //    the window still shows no reply and no further work.
    // Exception (#1377): a definitively failed reply (adapter returned an
    // error) is known-bad now — no need to observe busy or wait 60s.
    if (turn.replyAttemptFailed) {
      this.clearReplyGuardConfirm();
      this.turnReplyGuard.complete(turn.generation);
      this.reportReplyDropWithoutRetry(turn, "reply_failed_or_unknown");
      return;
    }
    if (!turn.busyObserved) {
      this.logger.info({
        correlationId: turn.target.correlationId,
        generation: turn.generation,
        reason: "no_busy_since_arm",
      }, "Reply guard holding — idle edge with no work observed since the turn armed, not a turn end");
      return;
    }
    if (!confirmed) {
      if (this.replyGuardIdleConfirm?.generation === turn.generation) return;
      this.armReplyGuardConfirm(turn.generation);
      this.logger.info({
        correlationId: turn.target.correlationId,
        generation: turn.generation,
        reason: "idle_edge_pending_confirm",
        confirmMs: REPLY_GUARD_IDLE_CONFIRM_MS,
      }, "Reply guard idle edge pending confirmation — holding recovery until idle persists");
      return;
    }
    if (this.replyGuardIdleConfirm && turn.lastBusyAt > this.replyGuardIdleConfirm.edgeAt) {
      this.clearReplyGuardConfirm();
      this.logger.info({ correlationId: turn.target.correlationId, generation: turn.generation },
        "Reply guard confirmation dropped — work observed after the idle edge, the turn continued");
      return;
    }
    // A stale confirmation for another generation proves nothing about this one.
    if (this.replyGuardIdleConfirm && this.replyGuardIdleConfirm.generation !== turn.generation) {
      this.clearReplyGuardConfirm();
      return;
    }
    // #1510: a backend whose turn end is read from its own transcript (codex) must show it there too: the turn that
    // took this delivery ended and nothing started since. Anything less never starts a recovery.
    if (this.backend?.turnEndFromTranscript === true) {
      let verdict = this.transcriptTurns.verdict(turn.target.deliveredText, turn.target.deliveredAt ?? 0);
      if (verdict === "running") {
        if (this.transcriptRunningSince?.generation !== turn.generation) {
          this.transcriptRunningSince = { generation: turn.generation, at: performance.now() };
        }
        if (performance.now() - this.transcriptRunningSince.at >= TRANSCRIPT_RUNNING_HOLD_MAX_MS) verdict = "unknown";
      }
      if (verdict !== "running") this.transcriptRunningSince = null;
      if (verdict === "running") {
        // Idle on screen, still working in the transcript: look again after another window.
        this.armReplyGuardConfirm(turn.generation);
        this.logger.info({ correlationId: turn.target.correlationId, generation: turn.generation, reason: "transcript_turn_running" },
          "Reply guard holding — the transcript shows the turn still running");
        return;
      }
      if (verdict !== "ended") {
        this.clearReplyGuardConfirm();
        this.turnReplyGuard.complete(turn.generation);
        this.logger.info({ correlationId: turn.target.correlationId, generation: turn.generation, reason: `transcript_${verdict}` },
          verdict === "unknown" ? "Reply guard stood down — this delivery's turn is not in the transcript followed (fail-safe)"
            : verdict === "aborted" ? "Reply guard stood down — the turn was interrupted"
            : "Reply guard stood down — the turn ended on a provider error (its own notice covers it)");
        return;
      }
    }
    this.clearReplyGuardConfirm();
    if (turn.replyAttempted) {
      // A reply was attempted but its deliver result is unknown (in-flight
      // IPC or a provider timeout). Retrying risks a duplicate; report the
      // unknown result and stop here. (#1377: moved after the confirm window
      // so an in-flight settle gets the same 60s deferral as a no-reply turn.)
      this.turnReplyGuard.complete(turn.generation);
      this.reportReplyDropWithoutRetry(turn, "reply_failed_or_unknown");
      return;
    }
    this.startReplyRecovery(turn, "no_valid_call");
  }

  private isClaudeCodeBackend(): boolean {
    return this.runtimeIdentity?.backend === "claude-code"
      || this.config.backend === "claude-code"
      || this.backend?.binaryName === "claude";
  }

  /** #3160: this agent's file steps in its current turn (the CLI's own record), for the Files & changes panel. */
  private readonly followLog = new FollowLog();
  workspaceFollow(after = 0, turn?: number, scope?: string) { return this.followLog.snapshot(after, turn, scope); }

  /**
   * This launch's transcript monitor. #1510: its turn boundaries feed the reply guard's ledger, which starts empty
   * with it — a new monitor re-baselines at the transcript's end, so nothing the old one read can be attributed.
   */
  /** M-3239: this launch's turn as its transcript tells it (dispatcher-liveness.ts). */
  private readonly turnWatch = new TurnWatch();
  private turnActivitySentAt = 0;
  private hubRoomInputEpoch=0;
  private hubRoomTranscriptActivity=0;
  private hubRoomTurnActivityStart:number|null=null;
  private readonly hubRoomTurnBoot=randomUUID();
  private hubRoomTurnSequence=0;
  private turnEndTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * M-3660: the Hub question this pane is answering as a turn of its own — from just before its write until the idle edge
   * after that turn's work (or the next write into the idle pane). The fleet keeps the agent's contact window for exactly
   * this turn: hub_question_input opens it, hub_question_turn_ended closes it.
   */
  // It is kept on disk too (hub-answer-turn.json): a daemon restarted mid-turn takes it up again, so deliveries keep
  // waiting behind it and its end is still announced; the fleet is told the current state again on every (re)connect.
  private hubAnswerTurnState: HubAnswerTurn | null | undefined;
  /** Prism #4420 P2-2: the turn record exists but cannot be read — a turn may be running; fail closed until an idle edge. */
  private hubAnswerTurnUnknown = false;
  private get hubAnswerTurn(): HubAnswerTurn | null {
    if (this.hubAnswerTurnState === undefined) {
      const file = this.hubAnswerTurnFile(), read = file ? readHubAnswerTurn(file) : null;
      this.hubAnswerTurnUnknown = read === "unknown";
      this.hubAnswerTurnState = read === "unknown" ? null : read;
    }
    return this.hubAnswerTurnState;
  }
  /** M-3660: a turn is running, or may be (an unreadable record): nothing is handed into it. */
  private hubAnswerTurnMayRun(): boolean { return this.hubAnswerTurn !== null || this.hubAnswerTurnUnknown; }
  /** The unknown is resolved (an idle edge, a write into the idle pane): no turn runs; the fleet is told "none". */
  private resolveUnknownHubAnswerTurn(): void {
    if (!this.hubAnswerTurnUnknown) return;
    this.hubAnswerTurnUnknown = false;
    const file = this.hubAnswerTurnFile();
    try { if (file) rmSync(file, { force: true }); } catch (err) { this.logger.warn({ err }, "Unreadable Hub answer turn record could not be removed"); }
    this.broadcastFleetMessage({ type: "hub_question_turn_state", correlationId: null });
  }
  private hubAnswerTurnFile(): string | null { return typeof this.instanceDir === "string" ? join(this.instanceDir, "hub-answer-turn.json") : null; }
  /** A turn's end is always kept in memory; a record that cannot be removed is read as a restored turn later (fail closed). */
  private setHubAnswerTurn(turn: HubAnswerTurn | null): void {
    this.hubAnswerTurnState = turn;
    const file = this.hubAnswerTurnFile();
    if (!file) return;
    try {
      if (turn) atomicWriteFileSync(file, JSON.stringify({ correlationId: turn.correlationId, contactLimit: turn.contactLimit, ...(turn.answerOnly ? { answerOnly: true } : {}) }), { mode: 0o600 });
      else rmSync(file, { force: true });
    } catch (err) {
      // Prism #4420 P2-2: a turn that cannot be recorded is not begun — its question is not written (the caller throws).
      if (turn) { this.hubAnswerTurnState = null; throw err; }
      this.logger.warn({ err }, "Hub answer turn end could not be saved; a restart reads it as a turn that ends at its first idle edge");
    }
  }
  /**
   * M-4279: the async subagents a Hub answer turn launched (Claude's "Async agent launched", by tool_use id). The turn may
   * end before they do — an agent hands a screenshot to a subagent and yields — and that end must not settle the question
   * as unanswered: the fleet is told `background` and keeps it answerable. The first turn end after they all finished
   * settles it (hub_question_background_ended), as do a new CLI, the next Hub question, or HUB_BACKGROUND_MAX_MS.
   * Deliveries are not held for it: the answer turn itself ends as before. In memory only (a new daemon ends it).
   */
  private hubBackground: { correlationId: string; running: Set<string>; deferred: boolean; timer: ReturnType<typeof setTimeout> | null; doneAt: number; pending?: boolean } | null = null;
  static readonly HUB_BACKGROUND_MAX_MS = 15 * 60_000;
  private noteHubBackground(phase: "started" | "ended", call: string): void {
    if (phase === "ended") {
      const bg = this.hubBackground;
      if (bg?.running.delete(call) && bg.running.size === 0) bg.doneAt = performance.now();
      return;
    }
    // A launch inside the answer turn, or in a later turn while the question still waits on earlier background work.
    const cid = this.hubAnswerTurn?.correlationId ?? (this.hubBackground?.deferred ? this.hubBackground.correlationId : undefined);
    if (!cid) return;
    if (this.hubBackground?.correlationId !== cid) {
      this.settleHubBackground("next-question");
      this.hubBackground = { correlationId: cid, running: new Set(), deferred: false, timer: null, doneAt: 0 };
    }
    this.hubBackground!.running.add(call);
  }
  /** The question's background wait is over: if its turn already ended, the fleet may now settle it as unanswered. */
  private settleHubBackground(reason: "follow-up-turn" | "launch" | "next-question" | "cap"): void {
    const bg = this.hubBackground;
    if (!bg) return;
    if (bg.timer) clearTimeout(bg.timer);
    this.hubBackground = null;
    if (!bg.deferred) return;
    this.logger.info({ correlationId: bg.correlationId, reason, stillRunning: bg.running.size }, "Hub question's background work settled");
    this.broadcastFleetMessage({ type: "hub_question_background_ended", correlationId: bg.correlationId });
  }
  private hubAnswerTurnBegins(correlationId: string | undefined, contactLimit = true, answerOnly = false): void {
    if (correlationId !== undefined && this.hubAnswerTurn?.correlationId === correlationId) return; // a retried write
    this.resolveUnknownHubAnswerTurn();   // written into the idle pane: whatever might have run is over
    this.endHubAnswerTurn();
    if (correlationId === undefined) return;
    this.settleHubBackground("next-question");   // a new Hub question supersedes the wait (not any other input)
    // Throws when the turn cannot be recorded: the question is then not written, and its delivery fails (reported).
    this.setHubAnswerTurn({ correlationId, contactLimit, answerOnly, sawWorking: false, restored: false, startedAt: Date.now() });
    this.broadcastFleetMessage({ type: "hub_question_input", correlationId, contactLimit });
  }
  /** Fresh current-source error or explicit cancel is turn evidence, but the next input still needs a proven idle pane. */
  private noteHubAnswerFailure(at?: number): void {
    const turn = this.hubAnswerTurn;
    if (at !== undefined && (!Number.isFinite(at) || turn?.startedAt === undefined || at < turn.startedAt)) return;
    if (turn) { turn.failed = true; turn.sawWorking = true; if(this.instanceState==="idle")this.noteTurnEdge("idle"); }
  }
  private endHubAnswerTurn(expectedCid?:string): void {
    const turn = this.hubAnswerTurn;
    if (!turn || expectedCid!==undefined&&turn.correlationId!==expectedCid) return;
    this.setHubAnswerTurn(null);
    // M-4279: the turn left async subagents running: the question stays answerable until they finish (see hubBackground).
    const bg = this.hubBackground, background = bg?.correlationId === turn.correlationId && (bg.running.size > 0 || bg.pending === true);
    if (bg && background) {
      bg.deferred = true;
      bg.timer ??= setTimeout(() => this.settleHubBackground("cap"), Daemon.HUB_BACKGROUND_MAX_MS);
      bg.timer.unref?.();
      this.logger.info({ correlationId: turn.correlationId, running: bg.running.size }, "Hub answer turn ended with background work running: the question stays answerable");
    } else if (bg?.correlationId === turn.correlationId) this.settleHubBackground("follow-up-turn");
    this.broadcastFleetMessage({ type: "hub_question_turn_ended", correlationId: turn.correlationId, ...(background ? { background: true } : {}) });
  }
  /**
   * Lumen #4420 R2-A: a turn taken up from the record outlives nothing but the pane it ran in. A launch that starts a new
   * CLI (every launch but a native reattach) ends it, and an unreadable record resolves to "none", at once.
   */
  private settleHubAnswerTurnAtLaunch(reattached: boolean): void {
    if (reattached) return;
    this.settleHubBackground("launch");                  // a new CLI: the old one's subagents are gone
    if (this.hubAnswerTurn?.restored) this.endHubAnswerTurn();
    this.resolveUnknownHubAnswerTurn();
  }
  /** M-3660: the current Hub answer turn, told to a fleet connection when it (re)connects (a signal may have been lost). */
  private hubAnswerTurnStateMessage(): Record<string, unknown> {
    const turn = this.hubAnswerTurn;
    if (!turn && this.hubAnswerTurnUnknown) return { type: "hub_question_turn_state", correlationId: null, unknown: true };
    return { type: "hub_question_turn_state", correlationId: turn?.correlationId ?? null, ...(turn ? { contactLimit: turn.contactLimit } : {}),
      ...(this.hubBackground?.deferred ? { background: this.hubBackground.correlationId } : {}) };
  }

  /** M-3239: Claude's and Codex's transcripts tell each tool call and answer; their pane's spinner alone is not a turn. */
  private turnEvidence(): boolean {
    const bin = this.backend?.binaryName;
    return (bin === "claude" || bin === "codex") && this.transcriptMonitor?.following() === true;
  }

  /** M-3239: progress for the board's quiet clock, at most every 30 s while a turn runs (the idle edge carries the last). */
  private reportTurnActivity(): void {
    const now = Date.now();
    if (now - this.turnActivitySentAt < TURN_ACTIVITY_REPORT_MS) return;
    this.turnActivitySentAt = now;
    this.broadcastFleetMessage({ type: "turn_activity", instanceName: this.name, at: now });
  }

  /**
   * M-3239: on the pane's idle edge, after a moment for the transcript's last lines: the turn's final text, when it
   * messaged no one — the fleet tells the dispatcher of a claimed card if that text asks a question.
   */
  private noteTurnEdge(state: string): void {
    if (state !== "idle") {
      if (this.turnEndTimer) { clearTimeout(this.turnEndTimer); this.turnEndTimer = null; }
      if (state === "working") {this.turnWatch.begin(Date.now());this.hubRoomTurnActivityStart??=this.hubRoomTranscriptActivity;{const hubTurn=this.hubAnswerTurn;if(hubTurn)hubTurn.sawWorking=true;}}
      return;
    }
    // Lumen #4420 R2-A: a turn taken up from the record ends on the first idle state, at once (no settle wait, no work proof).
    if (this.hubAnswerTurn?.restored) this.endHubAnswerTurn();
    if (this.turnEndTimer) return;
    const roomGeneration=this.roomConversationState?this.roomConversationGeneration():null,roomInputEpoch=this.hubRoomInputEpoch;
    const idleAt = performance.now();
    this.turnEndTimer = setTimeout(() => {
      this.turnEndTimer = null;                                        // a working edge before this cancels it: the turn went on
      const turn = this.turnWatch.end();
      // A Claude/Codex compaction spinner is not a completed model turn. Require fresh tool/text evidence.
      const bin=this.backend?.binaryName,needsTranscript=bin==="claude"||bin==="codex";
      const realWork=!needsTranscript||this.hubRoomTurnActivityStart!==null&&this.hubRoomTranscriptActivity>this.hubRoomTurnActivityStart;
      this.hubRoomTurnActivityStart=null;
      // M-3660: the Hub answer turn ends only on real work (a compaction spinner is not its end: realWork needs a fresh
      // working edge AND transcript activity since it, so a flicker leaves the turn running until real work then idle) —
      // or, taken up again after a daemon restart, on the first idle edge.
      const hubTurn = this.hubAnswerTurn;
      const guardedHub=this.turnReplyGuard?.snapshot()?.target?.hubRoute;
      if (hubTurn?.sawWorking && (realWork || hubTurn.restored || hubTurn.failed) && guardedHub?.correlationId!==hubTurn.correlationId) {
        // M-4279: a subagent that finished after this idle edge (inside the settle wait) starts a turn of its own next.
        const bg = this.hubBackground;
        if (bg?.correlationId === hubTurn.correlationId && bg.doneAt > idleAt) bg.pending = true;
        this.endHubAnswerTurn();
      }
      else if (!hubTurn) this.resolveUnknownHubAnswerTurn();   // an unreadable record: the pane is idle now, nothing runs
      // M-4279: a turn that really worked after the question's background work all finished (its notification came in).
      // The idle edge must come after the last notification: the yielding turn's own edge settles nothing.
      const bg = this.hubBackground;
      if (!hubTurn && realWork && bg?.deferred && bg.running.size === 0 && idleAt > bg.doneAt) this.settleHubBackground("follow-up-turn");
      if(!guardedHub&&turn&&realWork&&roomGeneration&&roomGeneration===this.roomConversationGeneration()&&roomInputEpoch===this.hubRoomInputEpoch)
        this.broadcastFleetMessage({type:"hub_room_turn_ended",generation:roomGeneration,turn:`${this.hubRoomTurnBoot}:${++this.hubRoomTurnSequence}`});
      if (!turn || turn.messaged || !turn.text.trim() || !this.turnEvidence()) return;
      this.broadcastFleetMessage({ type: "turn_ended", instanceName: this.name, startedAt: turn.startedAt, text: turn.text.slice(-4000) });
    }, TURN_END_SETTLE_MS);
    this.turnEndTimer.unref?.();
  }

  private watchCodexModel(monitor: TranscriptMonitor): void {
    let generation = this.spawnGeneration;
    monitor.on("reset", () => { generation = this.spawnGeneration; });
    monitor.on("codex_model_status", (status: "available" | "unavailable", applied?: string) => {
      if ((monitor !== this.transcriptMonitor && monitor !== this.roomModelMonitor)
          || generation !== this.spawnGeneration || this.runtimeMonitorsFrozen || this.startupAborted) return;
      if (status === "available") { this.unavailableCodexModel = null; return; }
      const model = applied ?? this.launchedModel() ?? "Codex";
      if (this.codexModelIssue()?.model !== model) {
        this.unavailableCodexModel = { model, since: Date.now(), generation };
      }
    });
    monitor.on("codex_reviewer_override", (reviewer: string) => {
      if ((monitor !== this.transcriptMonitor && monitor !== this.roomModelMonitor)
          || generation !== this.spawnGeneration || this.runtimeMonitorsFrozen || this.startupAborted) return;
      this.noteCodexReviewerOverride(reviewer);
    });
  }

  /** M-4299: once per launch, tell the person that a managed setting sends this agent's approvals to automatic review. */
  private codexReviewerNoticeEpoch: string | null = null;
  private noteCodexReviewerOverride(reviewer: string): void {
    const epoch = `${this.spawnGeneration}:${this.launchAttempt}`;
    if (this.codexReviewerNoticeEpoch === epoch) return;
    this.codexReviewerNoticeEpoch = epoch;
    this.logger.warn({ reviewer }, "Codex approvals reviewer overridden by a managed setting");
    this.emit("backend_launch_warning", { name: this.name, message: t("codex.reviewer_overridden") });
  }

  private async startRoomModelMonitor(): Promise<void> {
    const source = this.nativeTranscriptSource ?? createTranscriptSource("codex", this.config.working_directory,
      undefined, undefined, () => this.backend?.codexTranscriptLocation?.());
    const monitor = new TranscriptMonitor(this.instanceDir, this.logger, source);
    this.roomModelMonitor = monitor;
    this.watchCodexModel(monitor);
    const fence = this.launchFenceEpoch;
    await monitor.initialize();
    if (!this.startupAborted && fence === this.launchFenceEpoch && this.roomModelMonitor === monitor) monitor.startPolling();
    else monitor.stop();
  }

  private buildTranscriptMonitor(source: TranscriptSource | null): TranscriptMonitor {
    this.followLog.reset();
    this.replyDraft.reset();
    // M-4086: read live — every wake or respawn issues a new launch id, and the statusline proofs follow the current one.
    const monitor = new TranscriptMonitor(this.instanceDir, this.logger, source, () => this.backend?.modelObservationLaunch?.(), !!this.requestContextLifecycle);
    let savedModel: unknown;
    try { const path = join(this.instanceDir, "claude-model-observation.json"); if (statSync(path).size < 1_000_000) savedModel = JSON.parse(readFileSync(path, "utf-8")); } catch { /* No checkpoint. */ }
    const nativeModel = !!source && source === this.nativeTranscriptSource && !!source.modelObservationSession;
    const modelCurrent = () => !nativeModel || this.nativePaneLifecycle?.current() === true;
    const modelObserver = (!source || nativeModel) && this.isClaudeCodeBackend()
      ? new ClaudeModelObserver(this.config.model, this.backend?.modelObservationLaunch?.()?.model ?? this.runtimeIdentity?.model ?? this.config.model, savedModel) : null;
    this.claudeModelObserver = modelObserver;
    this.modelObservationBound = false;
    // The owner this monitor's first launch was issued under: the fallback when no launch went through trySpawn (native).
    const owner = this.issuedLaunchOwner ?? launchIdentity(this.interactionOwner());
    const ownsLaunch = () => (this.issuedLaunchOwner ?? owner) === launchIdentity(this.interactionOwner());
    // M-4083: the credential launch is read when a request is observed, not when this monitor is built: the monitor
    // outlives every wake and respawn, and each of those writes a new launch (new id, new managed binding). The owner
    // proof is the one taken when that launch was issued (markCredentialObservationLaunch), so a stop, pause or fence
    // since then still drops the record.
    if(!source&&this.isClaudeCodeBackend()){
      this.markCredentialObservationLaunch(false);
      monitor.credentialLaunch=()=>this.backend?.modelObservationLaunch?.();
    }
    monitor.on("claude_request",(record:ClaudeRequestObservation,launchId:string)=>{
      if(source||!this.isClaudeCodeBackend())return;
      const credentialLaunch=this.backend?.credentialObservationLaunch?.(),issued=this.credentialObservationOwner;
      if(!credentialLaunch||credentialLaunch.binding.kind==="subscription"||this.transcriptMonitor!==monitor||this.deliveryWritesStopping||this.startupAborted
        ||launchId!==credentialLaunch.launch.id||!issued||issued.launchId!==launchId||issued.owner!==launchIdentity(this.interactionOwner())
        ||record.at<credentialLaunch.launch.startedAt||!credentialLaunch.sourceCurrent())return;
      this.emit("claude_credential_request",{binding:credentialLaunch.binding,record,owner:this.interactionOwner()});
    });
    let reminderSession = modelObserver?.checkpoint().sessionId ?? null;
    const observeReminderBoundary = (sessionId: string, before: ModelObservation, after: ModelObservation) => {
      const selected = (s: ModelObservation) => normalizeClaudeModel(s.session ?? s.launch);
      const served = (s: ModelObservation) => normalizeClaudeModel(s.active?.served ?? s.lastServed ?? s.session ?? s.launch);
      const moved = (a: string | null, b: string | null) => a !== null && b !== null && a !== b;
      const changed = reminderSession !== null && reminderSession !== sessionId
        || moved(selected(before), selected(after)) || moved(served(before), served(after));
      reminderSession = sessionId;
      if (changed) this.resetInboundPresentation();
    };
    // M-4086: a record accepted from a later launch is read against that launch's model, never the first one's.
    const followLaunch = (observer: ClaudeModelObserver) => observer.relaunch(this.backend?.modelObservationLaunch?.()?.model);
    monitor.on("claude_session_refused", (session: string, since: number) => {
      if (this.transcriptMonitor !== monitor || !ownsLaunch() ||
          !this.isClaudeCodeBackend() || this.deliveryWritesStopping || this.startupAborted ||
          (source && (!modelCurrent() || source.modelObservationSession?.() !== session))) return;
      if (this.claudeSessionIssue()) return;
      this.refusedClaudeSession = { generation: this.spawnGeneration, session, since };
      this.pendingWork.recordInbound();
      this.clearReplyGuardConfirm();
      // A later launch must not inject an interrupted-turn prompt for this refused send.
      clearInFlightTurnMarker(this.instanceDir);
      this.logger.warn("Claude refused this session on the current AI account");
    });
    monitor.on("model_context", (sessionId, sessionModel) => {
      if (this.transcriptMonitor === monitor && ownsLaunch() &&
          modelCurrent() && sessionId && this.claudeSessionIssue() && this.refusedClaudeSession?.session !== sessionId) {
        this.turnReplyGuard.reset();
        this.refusedClaudeSession = null;
      }
      if (!modelObserver || this.transcriptMonitor !== monitor || !ownsLaunch() || !modelCurrent()) return;
      const before = modelObserver.snapshot();
      followLaunch(modelObserver);
      modelObserver.bindSession(sessionId, sessionModel); this.modelObservationBound = true;
      observeReminderBoundary(sessionId, before, modelObserver.snapshot());
    });
    monitor.on("model_observation", (record, sessionModel, allowInference = true) => {
      if (!modelObserver || this.transcriptMonitor !== monitor || !ownsLaunch() || !modelCurrent()) return;
      const before = modelObserver.snapshot();
      const relaunched = followLaunch(modelObserver);
      const changed = modelObserver.observe(record, sessionModel, allowInference) || relaunched; this.modelObservationBound = true;
      observeReminderBoundary(record.sessionId, before, modelObserver.snapshot());
      try {
        const path = join(this.instanceDir, "claude-model-observation.json"), temp = `${path}.tmp`;
        writeFileSync(temp, JSON.stringify(modelObserver.checkpoint()), { mode: 0o600 }); renameSync(temp, path);
      } catch { /* Observation remains visible in memory. */ }
      if (changed) this.emit("model_observation");
    });
    monitor.on("reply_draft_record", (entry: unknown) => {
      if (this.transcriptMonitor === monitor && ownsLaunch()) {
        const turn = this.turnReplyGuard?.snapshot();
        if (turn) this.replyDraft.observe(entry, turn.generation);
        else this.replyDraft.reset();
      }
    });
    for (const event of ["reset", "workspace_reset", "context_reset"] as const) monitor.on(event, () => {
      if (this.transcriptMonitor === monitor) {
        this.replyDraft.reset();
        if(event!=="workspace_reset" && this.requestContextWrite)this.requestContextWrite.unknownEnd="reset";
      }
    });
    this.transcriptTurns.reset();
    this.transcriptActivityAt = 0;
    // Monotonic: a wall-clock correction must neither end nor extend the open-turn hold (#1641 R1).
    const touch = () => { this.transcriptActivityAt = performance.now(); };
    if (this.config.backend === "codex") this.watchCodexModel(monitor);
    monitor.on("turns", (turns: TranscriptTurnEvent[]) => {
      this.transcriptTurns.observe(turns, performance.now()); touch();
      if (this.transcriptMonitor === monitor && ownsLaunch()) {
        this.observeRequestContextTranscript(turns);
      }
    });
    // #3160: the files this turn reads, edits and searches, for the Files & changes panel's Follow (a few string checks;
    // nothing is read from disk until someone asks). Claude's turn boundary is its next prompt.
    const canFollow = () => this.transcriptMonitor === monitor && this.config.runtime !== "windows"
      && (this.backend?.binaryName === "claude" || this.backend?.binaryName === "codex");
    monitor.on("workspace_follow", (event) => { if (canFollow()) this.followLog.observe(event); });
    monitor.on("workspace_reset", () => { if (this.transcriptMonitor === monitor) this.followLog.reset(); });
    // #1641 R2: a re-baselined source starts over, and so does what it said (an open turn read before is withdrawn).
    monitor.on("reset", () => { if (this.transcriptMonitor === monitor) { this.transcriptTurns.reset(); this.transcriptActivityAt = 0; this.followLog.reset(); this.resetInboundPresentation(); } });
    monitor.on("context_reset", () => {
      if (this.transcriptMonitor === monitor && ownsLaunch()) this.resetInboundPresentation();
    });
    for (const event of ["tool_use", "tool_result", "assistant_text"] as const) monitor.on(event, touch);
    monitor.on("api_error",(_text:string,_status:number|null,at:number|null)=>{if(at!==null&&this.transcriptMonitor===monitor&&ownsLaunch())this.noteHubAnswerFailure(at);});
    // M-3239: the turn as the transcript tells it — progress for the board's quiet clock, and the question a turn ends on.
    const mine = () => this.transcriptMonitor === monitor;
    monitor.on("tool_use", (name: string, input: unknown) => { if (mine()) { this.hubRoomTranscriptActivity++;this.turnWatch.tool(name, input, Date.now()); this.reportTurnActivity(); } });
    monitor.on("tool_result", () => { if (mine()) { this.hubRoomTranscriptActivity++;this.turnWatch.result(Date.now()); this.reportTurnActivity(); } });
    monitor.on("assistant_text", (text: string) => { if (mine()) { this.hubRoomTranscriptActivity++;this.turnWatch.text(text, Date.now()); this.reportTurnActivity(); } });
    monitor.on("background_task", (phase: "started" | "ended", call: string) => { if (mine()) this.noteHubBackground(phase, call); });
    return monitor;
  }

  /**
   * #1641: what the CLI's own transcript (codex's rollout) says about its turn. `open`: a turn started and has not ended,
   * and the transcript moved within TRANSCRIPT_OPEN_TURN_QUIET_MS. `closed`: every turn read since this launch's monitor
   * began has ended. `unknown`: not a transcript backend, nothing followed, or an open turn gone quiet (a missed end).
   */
  private transcriptTurnState(now = performance.now()): "open" | "closed" | "unknown" {
    if (this.backend?.turnEndFromTranscript !== true || this.transcriptMonitor?.following() !== true) return "unknown";
    // #1641 R2: an empty ledger after a baseline that could not see the current turn's start is not "closed".
    if (this.transcriptMonitor.turnStateKnown?.() !== true) return "unknown";
    const since = this.transcriptTurns.openSince();
    if (since === null) return "closed";
    return now - Math.max(since, this.transcriptActivityAt) < TRANSCRIPT_OPEN_TURN_QUIET_MS ? "open" : "unknown";
  }

  /**
   * #1641: a stuck pane that is in fact an idle CLI (a footer this build cannot read) must not stay stuck for hours with
   * every delivery parked behind it. It recovers when the backend sees its own live, EMPTY composer with no busy, queued
   * or dialog marker (isStableUnknownLayoutIdlePane) AND the transcript shows no open turn — or, with no transcript to
   * ask, that same composer held unchanged for UNKNOWN_LAYOUT_STABLE_MS (#978's rule). An open turn never recovers.
   * #1865: `hold` makes the closed-turn case wait out that window too (a `working` reading, recovered before the stuck deadline).
   */
  private recoverStuck(pane: string, snapshot: InstanceStateSnapshot, changeAt: number, turn: "open" | "closed" | "unknown", hold = false): InstanceStateSnapshot {
    const machine = this.instanceStateMachine;
    const idleComposer = this.backend?.isStableUnknownLayoutIdlePane?.(pane) === true;
    // The resume load (#1031: `Resuming session…` over the same composer) is input that is not open yet (#1641 R1).
    if (!machine || !idleComposer || turn === "open" || this.inputTransientInPane(pane)) {
      this.stuckRecoveryKey = null;
      return snapshot;
    }
    // The evidence is about this launch and this screen. Once it holds, it keeps holding — a still pane reads stuck
    // again at the next sweep (its footer is still unreadable) and must not start the window over (#1641 R1).
    const mono = performance.now();
    const key = `${this.spawnGeneration}:${this.launchAttempt}\n${pane.replace(/⋆/gu, "").replace(/[ \t]+$/gmu, "")}`;
    if (key !== this.stuckRecoveryKey) {
      this.stuckRecoveryKey = key;
      this.stuckRecoverySince = mono;
    }
    if ((turn === "unknown" || hold) && mono - this.stuckRecoverySince < UNKNOWN_LAYOUT_STABLE_MS) return snapshot;
    // A footer this build cannot read stays unreadable: the same still pane reads stuck again at every sweep and is
    // recovered again. Only the edge into idle is news.
    const fields = { evidence: turn === "closed" ? "transcript_no_open_turn" : "stable_empty_composer", unchangedForMs: snapshot.unchangedForMs };
    if (this.instanceState !== "idle") this.logger.info(fields, "Stuck instance recovered — the CLI shows its idle composer and is not running a turn (#1641)");
    else this.logger.debug(fields, "Still idle on its unreadable footer — the stuck reading was recovered again (#1641)");
    return machine.observe(pane, Date.now(), { settled: true, changeAt, forceReady: true });
  }

  private replyCompletionGuardEnabled(): boolean {
    return this.config.reply_completion_guard !== false
      && this.backend?.replyCompletionGuard === true;
  }

  private startReplyRecovery(turn: TurnReplySnapshot, reason: "no_valid_call" | "malformed_call"): void {
    // The confirmation served its purpose: recovery has its own lifecycle now
    // (a second edge ends it), so a pending window must not linger past this.
    this.clearReplyGuardConfirm();
    const current = this.turnReplyGuard.snapshot();
    if (current?.generation === turn.generation && current.cancelledByUser) {
      this.turnReplyGuard.complete(turn.generation);
      return;
    }
    if (!this.turnReplyGuard.beginRecovery(turn.generation)) return;
    this.emit("reply_drop_detected", {
      name: this.name,
      correlationId: turn.target.correlationId,
      generation: turn.generation,
      reason,
      recoveryStarted: true,
      message: formatReplyDropDetection(turn, reason),
    });
    this.queueReplyRecoveryPrompt(turn);
  }

  private reportReplyDropWithoutRetry(
    turn: TurnReplySnapshot,
    reason: "reply_failed_or_unknown",
  ): void {
    this.emit("reply_drop_detected", {
      name: this.name,
      correlationId: turn.target.correlationId,
      generation: turn.generation,
      reason,
      recoveryStarted: false,
      message: formatReplyDropDetection(turn, reason),
    });
  }

  private _replyDraft?: ReplyDraft;
  /** Also supports existing prototype-based lifecycle harnesses without constructor state. */
  private get replyDraft(): ReplyDraft { return this._replyDraft ??= new ReplyDraft(); }

  private queueReplyRecoveryPrompt(turn: TurnReplySnapshot): void {
    const deliveryEpoch = this.deliveryEpoch;
    const parent = this.workingTurnRequestContext?.generation === turn.generation ? this.workingTurnRequestContext.snapshot : null;
    const recoveryInputId = `reply-recovery:${this.bootId}:${turn.generation}:${deliveryEpoch}`;
    const registered=parent&&this.requestContextLifecycle?{root:parent.context.ref.rootContextId}:null;
    if(registered){
      if(this.requestContextQueuedWork.has(recoveryInputId))return;
      try{this.requestContextQueuedWork.set(recoveryInputId,registered);}
      catch{this.turnReplyGuard.complete(turn.generation);this.reportUnrecoveredReplyDrop(turn,"recovery_prompt_delivery_failed");return;}
    }
    this.pasteQueueDepth++;
    this.pasteLock = this.pasteLock.then(async () => {
      try {
        const current = this.currentReplyRecovery(turn.generation, deliveryEpoch);
        if (!current) return;
        if (current.completionDelivered) {
          this.turnReplyGuard.complete(turn.generation);
          this.emit("reply_drop_recovered", {
            name: this.name,
            correlationId: current.target.correlationId,
            generation: current.generation,
          });
          return;
        }
        let prompt = current.target?.hubRoute?hubReplyRecoveryPrompt(current.target.hubRoute):REPLY_RECOVERY_PROMPT;
        try { if(!current.target?.hubRoute)prompt = this.replyDraft.recoveryPrompt(current, REPLY_RECOVERY_PROMPT); }
        catch { /* Draft evidence is best-effort; keep the existing generic recovery. */ }
        const recoveryRoute = current.target?.hubRoute;
        const recoveryText = parent && this.requestContextLifecycle ? `[agend-request-input:${recoveryInputId}]\n${prompt}` : prompt;
        const delivered = await this.deliverMessage(recoveryText, undefined, {
          deliveryEpoch,
          ...(recoveryRoute ? { hubReplyRecovery: () => {
            const latest = this.currentReplyRecovery(turn.generation, deliveryEpoch);
            return !!latest && !latest.completionDelivered && latest.target?.hubRoute === recoveryRoute
              && this.hubReplyInputs.current(recoveryRoute);
          } } : {}),
          ...(parent ? { requestContextRecovery: { inputId: recoveryInputId, parent,
            current: () => !!this.currentReplyRecovery(turn.generation, deliveryEpoch) } } : {}),
        });
        const after = this.currentReplyRecovery(turn.generation, deliveryEpoch);
        if (!after) return;
        if (after.completionDelivered) { this.turnReplyGuard.complete(turn.generation); return; }
        if (!delivered) {
          this.turnReplyGuard.complete(turn.generation);
          this.reportUnrecoveredReplyDrop(turn, "recovery_prompt_delivery_failed");
        }
      } finally {
        this.pasteQueueDepth--; this.noteInputsSettled();
      }
    }).catch(err => {
      this.logger.error({ err: (err as Error).message }, "Reply-drop recovery prompt failed");
      if (!this.currentReplyRecovery(turn.generation, deliveryEpoch)) return;
      this.turnReplyGuard.complete(turn.generation);
      this.reportUnrecoveredReplyDrop(turn, "recovery_prompt_delivery_failed");
    }).finally(()=>{if(registered&&this.requestContextQueuedWork.get(recoveryInputId)===registered)this.requestContextQueuedWork.delete(recoveryInputId);});
  }

  /** Recheck after queue waits and IO; cancellation must not become a failure notice. */
  private currentReplyRecovery(generation: number, deliveryEpoch: number): TurnReplySnapshot | null {
    const current = this.turnReplyGuard.snapshot();
    if (!current || current.generation !== generation || current.phase !== "recovering") return null;
    if (current.cancelledByUser || !this.isDeliveryEpochCurrent(deliveryEpoch)) {
      this.turnReplyGuard.complete(generation);
      return null;
    }
    return current;
  }

  private queueMalformedReplyRecovery(turn: TurnReplySnapshot, text: string): void {
    // Serialize the delivery decision ahead of any new pane input. If direct
    // delivery is positively acknowledged, there is no recovery turn. If its
    // outcome is unknown, do not ask the model to duplicate it.
    const deliveryEpoch = this.deliveryEpoch;
    const delivery = this.deliverDaemonReply(
      text,
      "malformedreply",
      "Malformed tool-call recovery",
      turn.target,
    );
    this.pasteQueueDepth++;
    this.pasteLock = this.pasteLock.then(async () => {
      try {
        const delivered = await delivery;
        this.emit("malformed_tool_call", {
          name: this.name,
          correlationId: turn.target.correlationId,
          recovered: delivered,
        });
        const current = this.turnReplyGuard.snapshot();
        this.turnReplyGuard.complete(turn.generation);
        if (!delivered && current?.generation === turn.generation && !current.cancelledByUser
          && this.isDeliveryEpochCurrent(deliveryEpoch)) {
          this.reportReplyDropWithoutRetry(turn, "reply_failed_or_unknown");
        }
      } finally {
        this.pasteQueueDepth--; this.noteInputsSettled();
      }
    }).catch(err => {
      this.logger.error({ err: (err as Error).message }, "Malformed tool-call recovery attempt failed");
      const current = this.turnReplyGuard.snapshot();
      this.turnReplyGuard.complete(turn.generation);
      if (current?.generation === turn.generation && !current.cancelledByUser
        && this.isDeliveryEpochCurrent(deliveryEpoch)) {
        this.reportReplyDropWithoutRetry(turn, "reply_failed_or_unknown");
      }
    });
  }

  private reportUnrecoveredReplyDrop(
    turn: TurnReplySnapshot,
    reason = "recovery_turn_missing_reply",
  ): void {
    this.emit("reply_drop_unrecovered", {
      name: this.name,
      correlationId: turn.target.correlationId,
      generation: turn.generation,
      reason,
      message: formatReplyDropDetection(turn, reason),
    });
    // #2802: the event stays (Log tab); the person is no longer told in the topic or the web chat.
  }

  /** Relay the pane's final text to the channel, marked as a daemon proxy reply. */
  private async sendProxyReply(pane: string | undefined, target: TurnReplyTarget): Promise<void> {
    try {
      // The idle capture normally hands its pane in; fall back only when the
      // edge came from a path without one.
      if (pane === undefined) pane = await this.tmux?.capturePane();
      if (!pane) return;
      const text = extractProxyReplyText(pane, {
        inboundMarker: target.inboundMarker,
        readyPattern: this.instanceStateReadyPattern,
        isChromeLine: line => this.backend?.isProxyReplyChromeLine?.(line) ?? false,
      });
      if (!text) {
        this.logger.debug("Dead-MCP proxy reply skipped — pane tail is trivial");
        return;
      }
      let body = `⚠️ [MCP unavailable — proxy reply]\n\n${text}`;
      if (target.correlationId) body += `\n\n(correlation_id: ${target.correlationId})`;
      this.logger.warn({ correlationId: target.correlationId }, "MCP server dead and the turn sent no reply — attempting a pane-text proxy reply");
      const delivered = await this.deliverDaemonReply(body, "proxyreply", "Dead-MCP proxy reply", target);
      if (delivered) this.emit("mcp_proxy_reply", { name: this.name, correlationId: target.correlationId });
    } catch (err) {
      this.logger.error({ err: (err as Error).message }, "Dead-MCP proxy reply attempt failed");
    }
  }

  /** Context-bound reply path shared by dead-MCP and malformed-call recovery. */
  private deliverDaemonReply(
    body: string,
    requestPrefix: string,
    logLabel: string,
    target?: TurnReplyTarget,
  ): Promise<boolean> {
    // System proxy text has no originating call lease. Until its final-output generation proof is
    // installed, it cannot borrow a live turn or lastChat; proven-parent model recovery uses C instead.
    if(target?.hubRoute||this.requestContextLifecycle)return Promise.resolve(false);
    const args: Record<string, unknown> = { text: body };
    const chatId = target?.chatId ?? this.lastChatId;
    const threadId = target?.threadId ?? this.lastThreadId;
    const adapterId = target?.adapterId ?? this.lastAdapterId;
    if (chatId) {
      args.chat_id = chatId;
      if (threadId) args.thread_id = threadId;
    }
    const adapters = this.messageBus.getAllAdapters();
    if (adapters.length > 0) {
      // With one adapter there is nothing to choose and adapters[0] is exact.
      // With several, "no adapter named" is a routing failure, not a default:
      // picking the first sends one world's chat id through another world's bot.
      const adapter = adapterId
        ? this.messageBus.getAdapter(adapterId)
        : (adapters.length === 1 ? adapters[0] : undefined);
      if (!adapter) {
        this.logger.error({ adapterId, adapterCount: adapters.length },
          `${logLabel} failed — ${adapterId ? "target adapter is unavailable" : "no adapter bound to this chat context"}`);
        return Promise.resolve(false);
      }
      return new Promise(resolve => {
        let settled = false;
        const finish = (delivered: boolean, error?: string) => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          if (delivered) this.logger.info(`${logLabel} delivered`);
          else this.logger.error({ error }, `${logLabel} failed`);
          resolve(delivered);
        };
        const timeout = setTimeout(() => finish(false, "adapter reply timed out"), daemonBudgetMs("reply"));
        timeout.unref?.();
        try {
          if (!routeToolCall(adapter, "reply", args, threadId, (result, error) => finish(!error && result != null, error))) {
            finish(false, "reply route unavailable");
          }
        } catch {
          finish(false, "adapter reply threw before returning a promise");
        }
      });
    }
    if (!this.fleetTransportAvailable()) {
      this.logger.error(`${logLabel} failed — no adapter or fleet IPC route`);
      return Promise.resolve(false);
    }
    return new Promise(resolve => {
      const fleetReqId = `${requestPrefix}_${++this.proxyReplySeq}`;
      const timeout = setTimeout(() => {
        this.pendingIpcRequests.delete(fleetReqId);
        this.logger.error(`${logLabel} timed out waiting for the fleet manager`);
        resolve(false);
      }, daemonBudgetMs("reply"));
      timeout.unref?.();
      // Register before broadcast: an in-process/fast adapter can answer in the
      // same tick, and a waiter installed afterwards would miss that response.
      this.pendingIpcRequests.set(fleetReqId, (respMsg) => {
        clearTimeout(timeout);
        const delivered = !respMsg.error && respMsg.result != null;
        if (!delivered) this.logger.error({ error: respMsg.error }, `${logLabel} failed`);
        else this.logger.info(`${logLabel} delivered`);
        resolve(delivered);
      });
      try {
        this.broadcastFleetMessage({
          type: "fleet_outbound",
          tool: "reply",
          args,
          fleetRequestId: fleetReqId,
          adapterId,
        });
      } catch {
        clearTimeout(timeout);
        this.pendingIpcRequests.delete(fleetReqId);
        this.logger.error(`${logLabel} failed — fleet IPC broadcast threw`);
        resolve(false);
      }
    });
  }

  private clearInstanceStateIdleTimer(): void {
    if (this.instanceStateIdleTimer) clearTimeout(this.instanceStateIdleTimer);
    this.instanceStateIdleTimer = null;
  }

  private clearInstanceStateOutputProbeTimer(): void {
    if (this.instanceStateOutputProbeTimer) clearTimeout(this.instanceStateOutputProbeTimer);
    this.instanceStateOutputProbeTimer = null;
  }

  /**
   * Periodic status-line hooks can generate `%output` without changing a single
   * visible cell. Probe the pane once per burst: a changed capture is real work;
   * an identical ready capture remains idle and emits no state edge.
   */
  private scheduleInstanceStateOutputProbe(delayMs = PERIODIC_REDRAW_PROBE_MS): void {
    if (this.instanceStateOutputProbeTimer) return;
    this.instanceStateOutputProbeTimer = setTimeout(() => {
      this.instanceStateOutputProbeTimer = null;
      void this.captureAndEvaluateInstanceState("output_probe", this.instanceStateLastOutputAt);
    }, delayMs);
    this.instanceStateOutputProbeTimer.unref?.();
  }

  private clearInstanceStateStuckTimer(): void {
    if (this.instanceStateStuckTimer) clearTimeout(this.instanceStateStuckTimer);
    this.instanceStateStuckTimer = null;
  }

  private scheduleInstanceStateStuckDeadline(changeAt: number): void {
    // Keep one deadline timer per instance. High-volume TUIs can emit hundreds
    // of %output records per second; replacing a long timeout for every chunk
    // would trade tmux subprocess CPU for timer churn.
    if (this.instanceStateStuckTimer) return;
    const delay = Math.max(0, changeAt + this.instanceStateStuckTimeoutMs - Date.now());
    this.instanceStateStuckTimer = setTimeout(() => {
      this.instanceStateStuckTimer = null;
      const latestChangeAt = this.instanceStateLastOutputAt || changeAt;
      if (latestChangeAt + this.instanceStateStuckTimeoutMs > Date.now()) {
        this.scheduleInstanceStateStuckDeadline(latestChangeAt);
        return;
      }
      void this.captureAndEvaluateInstanceState("stuck_deadline", this.instanceStateLastOutputAt);
    }, delay);
  }

  private scheduleInstanceStateIdleCapture(): void {
    if (this.instanceStateIdleTimer) return;
    const expectedOutputAt = this.instanceStateLastOutputAt;
    const delay = Math.max(0, expectedOutputAt + this.instanceStateIdleDebounceMs - Date.now());
    this.instanceStateIdleTimer = setTimeout(() => {
      this.instanceStateIdleTimer = null;
      const latestOutputAt = this.instanceStateLastOutputAt;
      if (latestOutputAt > expectedOutputAt
        && latestOutputAt + this.instanceStateIdleDebounceMs > Date.now()) {
        this.scheduleInstanceStateIdleCapture();
        return;
      }
      void this.captureAndEvaluateInstanceState("idle_debounce", latestOutputAt);
    }, delay);
  }

  private async observeCodexPaneThread(pane: string, current: () => boolean): Promise<void> {
    const monitor = this.roomModelMonitor ?? this.transcriptMonitor;
    const pinned = monitor?.pinnedCodexThread?.();
    const tmux = this.tmux, backend = this.backend;
    if (!monitor || !pinned || !tmux || !backend?.readRawPasteSession || this.nativePaneLifecycle || this.ownSwitch) return;
    const session = backend.readRawPasteSession(pane);
    if (!session || session.sessionId === pinned) return;
    // Check copy mode and re-read this pane only for a possible switch.
    // History, a stale capture, and an unverified footer cannot move the monitor.
    if (await tmux.paneInMode?.() !== false || !current()) return;
    const confirmed = backend.readRawPasteSession(await tmux.capturePane());
    if (confirmed?.sessionId === session.sessionId && confirmed.sessionsDir === session.sessionsDir && current()
        && !this.ownSwitch && monitor === (this.roomModelMonitor ?? this.transcriptMonitor)) {
      monitor.observeCodexPaneThread(session.sessionId);
    }
  }

  private async captureAndEvaluateInstanceState(reason: string, expectedOutputAt = 0): Promise<void> {
    if (!this.instanceStateMonitorActive || this.runtimeMonitorsFrozen || !this.tmux || !this.instanceStateMachine || this.spawning) return;
    if (this.statePollInFlight) {
      if (reason === "idle_debounce") this.scheduleInstanceStateIdleCapture();
      if (reason === "output_probe") this.scheduleInstanceStateOutputProbe();
      return;
    }
    this.statePollInFlight = true;
    let evaluationStartedAt: number | null = null;
    const captureStartedAt = Date.now();
    const interactionCaptureAt = performance.now();
    const interactionCaptureOrder = ++this.interactionCaptureSerial;
    const interactionOwner = this.interactionOwner();
    const captureTmux = this.tmux;
    const captureEpoch = `${this.spawnGeneration}:${this.launchAttempt}`;
    const currentDeliveryCapture = () => this.tmux === captureTmux && captureEpoch === `${this.spawnGeneration}:${this.launchAttempt}`
      && !this.spawning && !this.runtimeMonitorsFrozen && this.instanceStateMonitorActive;
    try {
      const pane = reason === "interaction_confirmation"
        ? await captureTmux.capturePane(1_000) : await captureTmux.capturePane();
      if (!currentDeliveryCapture() || !sameInteractionOwner(interactionOwner, this.interactionOwner())) return;
      if (this.config.backend === "codex") {
        const current = () => currentDeliveryCapture() && sameInteractionOwner(interactionOwner, this.interactionOwner())
          && (!this.instanceStateLastOutputAt || this.instanceStateLastOutputAt < captureStartedAt);
        if (current()) await this.observeCodexPaneThread(pane, current);
        if (!currentDeliveryCapture()) return;
      }
      // Delivery's unknown-footer proof also awaits the TTY mode. Validate
      // output and launch freshness AFTER both awaits, before accepting it.
      const deliveryCandidate = reason === "delivery_idle_gate"
        ? await this.probeDeliveryIdleFallback(pane) : null;
      // Everything from here to the finally is synchronous: the evaluation of this pane (#1235 attribution — a sweep
      // runs it for every instance in a row).
      evaluationStartedAt = performance.now();
      // An old capture must not retire a new launch's transient guard either.
      // This check is only live here, after the probe's await: the identical
      // check before the probe was dead (no await in between, so the early
      // return above had already settled it) and is gone (#1219).
      if (reason === "delivery_idle_gate" && !currentDeliveryCapture()) {
        this.resetFooterFallback();
        return;
      }
      // A monitor/lifecycle capture can see a busy moment between fleet polls.
      // Even a stale capture of changed content disproves continuous stability;
      // invalidate it before the output-freshness check can return early.
      if (currentDeliveryCapture() && this.footerFallbackPaneKey !== null
        && pane.replace(/⋆/gu, "").replace(/[ \t]+$/gmu, "") !== this.footerFallbackPaneKey) {
        this.resetFooterFallback();
      }
      // Output received while capture-pane was in flight makes this snapshot
      // stale. Its output handler has already armed a new debounce.
      const outputMovedDuringCapture =
        (expectedOutputAt > 0 && this.instanceStateLastOutputAt > expectedOutputAt)
        || (this.instanceStateLastOutputAt > 0 && this.instanceStateLastOutputAt >= captureStartedAt);
      if (outputMovedDuringCapture) {
        this.unverifyInteraction(interactionCaptureAt, interactionCaptureOrder);
        if (reason === "delivery_idle_gate") this.resetFooterFallback();
        if (reason === "output_probe") {
          // A TUI that repaints without changing a cell (muse parks its cursor
          // ~18 times a second while idle; Codex's star field) never leaves the
          // probe a quiet moment, so roughly one probe in five is overtaken. An
          // idle instance whose stale capture still shows the structural idle
          // layout has nothing to be called working on: the rule that cosmetic
          // output must not manufacture an idle -> working edge holds here too.
          // Without this every overtaken probe published the edge, and the next
          // clean probe (one confirmation was still banked) published it back —
          // a pair every ~1.6s for as long as the repaint lasted (#1116). Real
          // work cannot hide behind this: it changes the layout, the next
          // output arms another probe, and the debounce capture still fires.
          // #1641: never while the transcript shows a turn running — that idle-looking screen is mid-turn.
          if (this.instanceState === "idle" && this.executionIdleProof()?.(pane) === true
            && this.transcriptTurnState() !== "open") return;
          // A second burst overtook the probe. Do not bless its stale capture as
          // idle: continuous output is the safer working signal, while the next
          // quiet probe/debounce can still prove that it was only repainting.
          this.applyInstanceStateSnapshot(
            this.instanceStateMachine.recordOutput(this.instanceStateLastOutputAt),
          );
          this.scheduleInstanceStateIdleCapture();
          this.scheduleInstanceStateStuckDeadline(this.instanceStateLastOutputAt);
        }
        return;
      }

      if (!currentDeliveryCapture() || !sameInteractionOwner(interactionOwner, this.interactionOwner())) return;
      if (!this.observeInteractionPane(pane, captureStartedAt, interactionCaptureAt, undefined, interactionCaptureOrder,
        reason !== "interaction_confirmation")) return;
      // #1691: an accepted capture of this launch is a fresh read for the unrecognised-prompt evidence too (#1695 r3).
      this.noteFreshPaneRead(pane, interactionCaptureAt);
      this.updateInputBlockedState(pane);

      // Advance the shared 10s timer only for a fresh capture of this launch.
      const deliveryFallback = deliveryCandidate === true
        ? this.deliveryInputReadyPane(pane) : deliveryCandidate;

      const observedChangeAt = expectedOutputAt || captureStartedAt;
      // One observation per capture. This used to call observe() twice with the
      // same pane: the second call always saw an unchanged pane, so the
      // "content moved → still working" branch could never fire and the state
      // came down to the busy/ready patterns alone. That is why a single
      // mismatched spinner frame was enough to report idle mid-turn.
      const settled = this.instanceStateLastOutputAt === 0
        || captureStartedAt - this.instanceStateLastOutputAt >= this.instanceStateIdleDebounceMs;
      const paneActivity = this.backend?.getPaneActivity?.(pane) ?? null;
      // The two times are genuinely different and both matter: the content
      // changed when tmux reported output (observedChangeAt), but idle/stuck are
      // decisions about *now*. The old double-observe expressed that by calling
      // observe twice, which silently disabled the "content moved" branch.
      if (this.backend?.periodicRedrawFrom) this.periodicRedrawLayout = this.backend.periodicRedrawFrom(pane);
      const structuredPeriodicIdle = this.executionIdleProof();
      // #1641: the transcript outranks the pane: while it shows the turn running, no reading of this pane is idle (codex
      // hides its status row while streaming, leaving the idle composer and footer in view mid-turn).
      const transcriptTurn = this.transcriptTurnState();
      const transcriptBusy = transcriptTurn === "open";
      let snapshot: InstanceStateSnapshot;
      if (deliveryFallback !== null) {
        // A missing footer cannot fall through to a broad ready match. All
        // of the same #1032 conditions must hold continuously for 10 seconds.
        snapshot = this.instanceStateMachine.observe(pane, Date.now(), {
          settled: true,
          changeAt: observedChangeAt,
          forceReady: deliveryFallback,
          forceBusy: !deliveryFallback || paneActivity !== null || transcriptBusy,
        });
      } else if (structuredPeriodicIdle && reason === "output_probe") {
        const idlePane = structuredPeriodicIdle.call(this.backend, pane);
        if (idlePane) {
          if (this.instanceState === "idle") {
            // Cosmetic output must not manufacture an idle -> working edge.
            this.instanceStatePeriodicIdleConfirmations = 2;
          } else {
            this.instanceStatePeriodicIdleConfirmations++;
          }
          if (this.instanceStatePeriodicIdleConfirmations < 2) {
            // One positive frame is intentionally not enough to bless a
            // working pane while the starfield is still repainting.
            snapshot = this.instanceStateMachine.recordOutput(observedChangeAt);
          } else {
            snapshot = this.instanceStateMachine.observe(pane, Date.now(), {
              settled: true,
              changeAt: observedChangeAt,
              forceBusy: transcriptBusy,
            });
          }
        } else {
          // A live busy marker or an unfamiliar layout outranks the broad Codex
          // ready pattern during the noisy-redraw path. Unknown is working —
          // but not forever (#978): a footer the proof does not recognise
          // would otherwise pin an idle CLI in `working` and queue every
          // delivery indefinitely. If the backend still sees its own live,
          // empty composer and the pane has not changed (cosmetic glyphs
          // aside) for UNKNOWN_LAYOUT_STABLE_MS, read it as settled and ready.
          this.instanceStatePeriodicIdleConfirmations = 0;
          const stableFallback = this.backend?.isStableUnknownLayoutIdlePane;
          const now = Date.now();
          if (stableFallback?.call(this.backend, pane)) {
            const key = pane.replace(/⋆/gu, "").replace(/[ \t]+$/gmu, "");
            if (key !== this.unknownLayoutPaneKey) {
              this.unknownLayoutPaneKey = key;
              this.unknownLayoutStableSince = now;
            }
          } else {
            this.unknownLayoutPaneKey = null;
          }
          if (this.unknownLayoutPaneKey !== null && now - this.unknownLayoutStableSince >= UNKNOWN_LAYOUT_STABLE_MS) {
            if (!this.unknownLayoutWarned) {
              this.unknownLayoutWarned = true;
              this.logger.warn({ backend: this.backend?.binaryName },
                "Unrecognised idle footer layout; falling back to a stable empty composer for readiness");
            }
            snapshot = this.instanceStateMachine.observe(pane, now, {
              settled: true,
              changeAt: observedChangeAt,
              forceReady: true,
              forceBusy: transcriptBusy,
            });
          } else {
            snapshot = this.instanceStateMachine.recordOutput(observedChangeAt);
          }
        }
      } else if (structuredPeriodicIdle && reason !== "idle_debounce" && !settled) {
        // Startup, safety, and explicit state probes must not bless a broad
        // Codex ready match when the structural layout is unknown or visibly
        // busy. The settled debounce below remains the compatibility path for
        // drafts and older layouts that simply lack the new footer.
        //
        // ONLY while output is still recent. recordOutput sets working
        // unconditionally, and the safety sweep fires for every daemon on a
        // timer — so without this guard a Codex that had gone quiet was flipped
        // to working by the next sweep and could never come back, because a
        // quiet pane produces no further output to re-evaluate it. That state
        // holds the Cancel button open, disables auto-pause, and makes the hang
        // detector report a perfectly idle instance as stuck. A settled capture
        // has no recent output to defend and falls through to the legacy
        // ready/busy reading below.
        //
        // The `settled` guard alone is not enough for the case this whole
        // branch exists to serve. While the Astra star field keeps repainting,
        // output never stops arriving, so the capture is NEVER settled — and a
        // sweep landing on an already-idle animated pane flipped it to working
        // once a minute, then back an instant later once two probes re-proved
        // it. Each flicker is a spurious pair of state edges for the fleet and
        // resets the idleSince this daemon reports when it asks to auto-pause.
        //
        // So the same rule the output_probe branch already applies holds here:
        // cosmetic output must not manufacture an idle -> working edge. A pane
        // that is STRUCTURALLY idle and already known idle stays idle.
        //
        // It must be re-read as SETTLED to do that. Falling through to the
        // ordinary reading is not equivalent: that path is given the real
        // `settled` (false, because the animation is still painting), and an
        // unsettled capture of a CHANGED pane is working by definition — so a
        // sweep landing on a frame no probe had captured yet still flipped an
        // idle pane over. Treating this capture as settled is what lets the
        // ready/busy reading decide on the frame itself.
        const idlePane = structuredPeriodicIdle.call(this.backend, pane);
        if (idlePane && this.instanceState === "idle") {
          this.instanceStatePeriodicIdleConfirmations = 2;
          snapshot = this.instanceStateMachine.observe(pane, Date.now(), {
            settled: true,
            changeAt: observedChangeAt,
            forceBusy: transcriptBusy,
          });
        } else {
          this.instanceStatePeriodicIdleConfirmations = 0;
          snapshot = this.instanceStateMachine.recordOutput(observedChangeAt);
        }
      } else {
        // Structural proof is an additional working-stage escape hatch only.
        // Settled captures retain the legacy ready/busy semantics for drafts,
        // older Codex layouts, and panes without a Context footer.
        if (structuredPeriodicIdle && settled) {
          this.instanceStatePeriodicIdleConfirmations = 0;
        }
        snapshot = this.instanceStateMachine.observe(pane, Date.now(), {
          settled,
          changeAt: observedChangeAt,
          forceBusy: paneActivity !== null || transcriptBusy,
        });
      }
      if (snapshot.state === "stuck") snapshot = this.recoverStuck(pane, snapshot, observedChangeAt, transcriptTurn);
      // #1865: a resumed codex can paint its footer without the Context item (sol after the beta.13 restart), so its
      // idle composer reads `working` for the whole stuck window. Its own rollout says no turn is open: the sweep needs
      // no deadline for that — the same composer held still for UNKNOWN_LAYOUT_STABLE_MS is enough.
      else if (snapshot.state === "working" && reason === "safety_sweep" && transcriptTurn === "closed"
        && this.backend?.binaryName === "codex") {
        snapshot = this.recoverStuck(pane, snapshot, observedChangeAt, transcriptTurn, true);
      }
      this.applyInstanceStateSnapshot(snapshot, pane);

      // Backends without a transcript feed can still say what they are doing, if
      // their TUI names it. Free-riding on a capture that already happened: no
      // extra tmux call. Cadence is the capture cadence (idle debounce + the 60s
      // safety sweep), which matches the progress ticker's own 60s interval.
      if (this.backend?.getPaneActivity) {
        this.publishActivity(snapshot.state === "idle" ? null : paneActivity);
      }

      const currentState = this.instanceState;
      if (currentState === "idle") {
        this.clearInstanceStateStuckTimer();
      } else if (currentState === "working") {
        // If control mode missed the pane change, the safety capture becomes
        // the new progress timestamp and re-arms both deadlines.
        if (!expectedOutputAt) this.instanceStateLastOutputAt = captureStartedAt;
        // The deadline follows the state machine's latest sign of life (output events, content changes and the CLI's own
        // turn clock all feed it). Keyed on the output clock alone it would be "now" again the moment a long quiet turn
        // proved alive, and re-fire in a loop.
        this.scheduleInstanceStateStuckDeadline(snapshot.observedAt - snapshot.unchangedForMs || captureStartedAt);
      }
    } catch (err) {
      if (currentDeliveryCapture() && sameInteractionOwner(interactionOwner, this.interactionOwner())) this.unverifyInteraction(interactionCaptureAt, interactionCaptureOrder);
      if (reason === "delivery_idle_gate") this.resetFooterFallback();
      this.logger.debug({ err: (err as Error).message, reason }, "Instance state capture failed");
    } finally {
      this.statePollInFlight = false;
      if (evaluationStartedAt !== null) noteSyncWork(`daemon.stateEvaluate:${reason}`, evaluationStartedAt);
    }
  }

  private handleInstancePaneOutput(event: PaneOutputEvent): void {
    if (!this.instanceStateMonitorActive || this.runtimeMonitorsFrozen) return;
    const windowId = this.tmux?.getWindowId();
    if (!windowId || event.windowId !== windowId || !this.instanceStateMachine) return;
    this.instanceStateLastOutputAt = event.at;
    this.interactionOutputRevision++;
    const canProvePeriodicIdle = !!this.periodicIdleProof();
    if (canProvePeriodicIdle || (this.backend?.hasPeriodicPaneRedraw?.() === true && this.instanceState === "idle")) {
      // Do not emit idle→working solely because agy repainted an identical
      // footer. Codex additionally uses a structural probe while working: two
      // positive prompt captures can recover from an animation stream that
      // never leaves a two-second quiet window.
      if (this.instanceState !== "idle") {
        this.applyInstanceStateSnapshot(this.instanceStateMachine.recordOutput(event.at));
        this.scheduleInstanceStateStuckDeadline(event.at);
      }
      this.scheduleInstanceStateOutputProbe(canProvePeriodicIdle ? STRUCTURED_IDLE_PROBE_MS : PERIODIC_REDRAW_PROBE_MS);
      this.scheduleInstanceStateIdleCapture();
      return;
    }
    const snapshot = this.instanceStateMachine.recordOutput(event.at);
    this.applyInstanceStateSnapshot(snapshot);
    this.scheduleInstanceStateIdleCapture();
    this.scheduleInstanceStateStuckDeadline(event.at);
    // #2770 (ii): a layout that repaints while idle (Claude's background-agent list) never leaves the quiet window the
    // idle capture waits for, so nothing would look at the pane again before the 60 s sweep. Look now and then.
    if (this.backend?.periodicRedrawFrom && performance.now() - this.periodicLayoutLookAt >= PERIODIC_LAYOUT_LOOK_MS) {
      this.periodicLayoutLookAt = performance.now();
      this.scheduleInstanceStateOutputProbe(STRUCTURED_IDLE_PROBE_MS);
    }
  }

  /**
   * The backend's structural idle proof for periodically repainting panes, when it applies to the current layout: always
   * for a backend that repaints in every layout (Codex, Muse), only while the latest capture showed such a layout for one
   * that names it (CliBackend.periodicRedrawFrom — Claude's background-agent list, #2770 (ii)).
   */
  private periodicIdleProof(): ((pane: string) => boolean) | undefined {
    const proof = this.backend?.isPeriodicRedrawIdlePane;
    if (!proof) return undefined;
    if (this.backend?.periodicRedrawFrom && !this.periodicRedrawLayout) return undefined;
    return proof;
  }

  /** Draft text can be execution-idle, but must not become empty-composer proof for delivery, pause or nudges. */
  private executionIdleProof(): ((pane: string) => boolean) | undefined {
    const empty = this.periodicIdleProof(), draft = this.backend?.isDraftIdlePane;
    if (!empty && !draft) return undefined;
    return pane => empty?.call(this.backend, pane) === true || draft?.call(this.backend, pane) === true;
  }

  private bindInstanceStateOutputListener(windowId: string): void {
    if (!this.controlClient || !this.instanceStateMonitorActive) return;
    if (!this.instanceStateOutputListener) {
      this.instanceStateOutputListener = event => this.handleInstancePaneOutput(event);
    }
    if (this.instanceStateOutputEventName) {
      this.controlClient.removeListener(this.instanceStateOutputEventName, this.instanceStateOutputListener);
    }
    this.instanceStateOutputEventName = `output:${windowId}`;
    this.controlClient.on(this.instanceStateOutputEventName, this.instanceStateOutputListener);
  }

  private startInstanceStateMonitor(): void {
    if (this.runtimeMonitorsFrozen || !this.tmux || !this.backend || this.instanceStateMonitorActive) return;
    this.periodicRedrawLayout = false;                     // a new launch's layout is not the old one's

    const rawConfig = (this.config as InstanceConfig & {
      hang_detector?: { timeout_minutes?: number; idle_debounce_ms?: number };
    }).hang_detector;
    const timeoutMinutes = rawConfig?.timeout_minutes;
    this.instanceStateStuckTimeoutMs = typeof timeoutMinutes === "number" && timeoutMinutes > 0
      ? timeoutMinutes * 60_000
      : DEFAULT_STUCK_TIMEOUT_MS;
    this.instanceStateIdleDebounceMs = typeof rawConfig?.idle_debounce_ms === "number" && rawConfig.idle_debounce_ms >= 0
      ? rawConfig.idle_debounce_ms
      : DEFAULT_STATE_IDLE_DEBOUNCE_MS;
    this.instanceStateReadyPattern = this.backend.getReadyPattern();
    this.instanceStateBusyPattern = this.backend.getBusyPattern?.() ?? null;
    this.instanceStateMachine = new PaneStateMachine(
      this.instanceStateReadyPattern,
      this.instanceStateStuckTimeoutMs,
      Date.now(),
      this.instanceStateBusyPattern,
      this.backend.getLiveProgressTick ? (pane: string) => this.backend!.getLiveProgressTick!(pane) : null,
    );
    this.instanceStateLastOutputAt = 0;
    this.instanceStatePeriodicIdleConfirmations = 0;
    this.instanceStateMonitorActive = true;

    if (this.controlClient) {
      this.instanceStateSafetyListener = () => { void this.captureAndEvaluateInstanceState("safety_sweep"); };
      this.bindInstanceStateOutputListener(this.tmux.getWindowId());
      this.controlClient.on("safety_sweep", this.instanceStateSafetyListener);
    } else {
      // Standalone/test fallback. Fleet production uses the one shared control
      // client and therefore one fleet-level safety sweep instead of N timers.
      this.instanceStateMonitorTimer = setInterval(() => {
        void this.captureAndEvaluateInstanceState("safety_sweep");
      }, DEFAULT_STATE_SAFETY_SWEEP_MS);
    }

    void this.captureAndEvaluateInstanceState("initial");
  }

  private stopInstanceStateMonitor(): void {
    this.clearInteractionConfirmation();
    this.instanceStateMonitorActive = false;
    this.instanceStatePeriodicIdleConfirmations = 0;
    this.clearInstanceStateIdleTimer();
    this.clearInstanceStateOutputProbeTimer();
    this.clearInstanceStateStuckTimer();
    if (this.instanceStateMonitorTimer) clearInterval(this.instanceStateMonitorTimer);
    this.instanceStateMonitorTimer = null;
    if (this.controlClient && this.instanceStateOutputListener && this.instanceStateOutputEventName) {
      this.controlClient.removeListener(this.instanceStateOutputEventName, this.instanceStateOutputListener);
    }
    if (this.controlClient && this.instanceStateSafetyListener) {
      this.controlClient.removeListener("safety_sweep", this.instanceStateSafetyListener);
    }
    this.instanceStateOutputListener = null;
    this.instanceStateOutputEventName = null;
    this.instanceStateSafetyListener = null;
  }

  private handleStuckTransition(pane: string, snapshot: InstanceStateSnapshot, readyPattern: RegExp): void {
    if (this.inputBlockedDialogKey !== null) {
      this.logger.debug({ dialog: this.inputBlockedDialogKey }, "Suppressing stuck notification while CLI input is blocked by a dialog");
      return;
    }
    const deterministicReadyPattern = new RegExp(readyPattern.source, readyPattern.flags.replace(/[gy]/g, ""));
    const diagnostic = {
      backend: this.backend?.binaryName ?? this.config.backend ?? "unknown",
      paneTail: sanitizePaneTail(pane),
      readyPattern: readyPattern.toString(),
      readyMatched: deterministicReadyPattern.test(pane),
      // A pane that is stuck *while* the ready marker matches means the busy
      // pattern is what held it back — worth seeing when tuning either regex.
      busyPattern: this.instanceStateBusyPattern?.toString(),
      busyMatched: this.instanceStateBusyPattern
        ? new RegExp(this.instanceStateBusyPattern.source, this.instanceStateBusyPattern.flags.replace(/[gy]/g, "")).test(pane)
        : undefined,
      unchangedForMs: snapshot.unchangedForMs,
      pendingWork: this.pendingWork.hasPendingWork(),
    };
    if (!diagnostic.pendingWork) {
      this.logger.debug(diagnostic, "Suppressing stuck notification without pending work");
      return;
    }
    // An auth-broken instance IS stuck, and stays stuck: it cannot finish the
    // turn it is holding, so pendingWork never clears and this fired on every
    // scan forever. The notification is also useless — it offers Restart/Wait
    // and asks General for help, but only the user re-logging in fixes this, and
    // they have already been told exactly that by the auth alert.
    if (this.authFailureUnresolved) {
      this.logger.debug(diagnostic, "Suppressing stuck notification — unresolved auth failure (re-login required)");
      return;
    }
    this.logger.warn(diagnostic, "Instance pane stuck with pending work");
    this.hangDetector?.emit("hang", { unchangedForMs: snapshot.unchangedForMs });
  }

  /** Stop every runtime poller/watcher while preserving IPC and daemon state. */
  private freezeRuntimeMonitors(): void {
    this.cancelCapacityNudge("the instance was stopped, paused or respawned");
    this.disarmSignInHeldSweep();   // M-4293: what it kept is the next CLI's reconciliation's
    this.runtimeMonitorsFrozen = true;
    if (this.pendingDialogNotice) this.logger.warn({ dialog: this.pendingDialogNotice.dialog, reason: "monitors-stopped" }, "Safety dialog notice dropped");
    this.pendingDialogNotice = null;
    this.launchFenceEpoch++;
    this.hubContactAdmissions?.clear();
    this.requestContextAdmission?.changed();
    this.interactionObservation.reset(this.interactionOwner());
    this.clearInteractionConfirmation();
    if (this.healthCheckTimer) { clearTimeout(this.healthCheckTimer); this.healthCheckTimer = null; }
    if (this.errorMonitorTimer) { clearInterval(this.errorMonitorTimer); this.errorMonitorTimer = null; }
    // A pause or stop tears the CLI down anyway — the respawn brings a fresh MCP
    // server, so a deferred MCP-revival restart is moot (and its timer must not
    // fire into a stopped daemon).
    this.clearMcpRestartRequest();
    this.interactivePromptDetector.reset();
    this.blockingProcessDetector.reset();
    this.stopInstanceStateMonitor();
    this.transcriptMonitor?.stop();
    this.roomModelMonitor?.stop();
    this.guardian?.stop();
  }

  /** Restore the same monitor objects after wake without adding event listeners. */
  private resumeRuntimeMonitors(): void {
    if (!this.runtimeMonitorsFrozen) return;
    this.runtimeMonitorsFrozen = false;
    this.roomModelMonitor?.startPolling();
    if (!this.config.lightweight) {
      this.transcriptMonitor?.startPolling();
      this.guardian?.startWatching();
    }
    this.startPaneMonitors();
  }

  /**
   * The pane's pollers, at launch and on wake alike: the health check, the error monitor and the instance-state monitor.
   * #4761: every instance gets all three. A lightweight instance (a ClassicBot room) once skipped the error monitor, the
   * only poller that answers runtime dialogs, so its CLI's dialogs were reported as parked and never answered; it now runs
   * that monitor for its dialogs alone (startErrorMonitor's dialogsOnly).
   */
  private startPaneMonitors(): void {
    this.startHealthCheck();
    this.startErrorMonitor();
    this.startInstanceStateMonitor();
  }

  getMessageBus(): MessageBus {
    return this.messageBus;
  }

  // ── Tool status tracking ──────────────────────────────────────

  /**
   * Tell the fleet manager what this instance is doing right now, for the live
   * progress line on the cancel button.
   *
   * Primarily cosmetic. The foreground-process detector also uses a current
   * shell activity as one of several positive signals, but never makes a state
   * decision from an arbitrary activity label alone.
   *
   * Repeats are dropped: the ticker only edits the channel message when the text
   * changes, and a stream of identical broadcasts would defeat that.
   */
  private publishActivity(activity: string | null): void {
    const next = activity && activity.trim() ? activity.trim() : null;
    if (next === this.currentActivity) return;
    this.currentActivity = next;
    this.broadcastFleetMessage({
      type: "instance_activity",
      instanceName: this.name,
      activity: next,
    });
  }

  /** Effective tool_progress level, hardened against junk config values.
   *  Off unless explicitly enabled: an update must never make bubbles start
   *  listing tool activity the operator did not ask to broadcast. */
  private toolProgressLevel(): "off" | "standard" | "verbose" {
    const raw = this.config.tool_progress;
    return raw === "standard" || raw === "verbose" ? raw : "off";
  }

  /**
   * Apply a tool-progress setting without restarting the CLI session.
   *
   * Drop the current accumulator at the boundary: verbose entries may contain
   * command previews which must not survive a downgrade to standard/off, and a
   * newly enabled level should start with a clean, internally consistent list.
   */
  updateToolProgress(level: InstanceConfig["tool_progress"]): void {
    const previous = this.toolProgressLevel();
    this.config.tool_progress = level;
    if (this.toolProgressLevel() !== previous) this.resetToolProgress();
  }

  /** Snapshot the configuration actually owned by this live daemon. */
  getConfigSnapshot(): InstanceConfig {
    return structuredClone(this.config);
  }

  /**
   * Apply the whitelisted hot configuration carried by FleetManager IPC.
   * null removes an optional value; invalid/unlisted fields are ignored rather
   * than allowing another client on the per-instance socket to mutate cold
   * process/session settings.
   */
  applyConfigUpdate(value: unknown): void {
    if (!value || typeof value !== "object" || Array.isArray(value)) return;
    const update = value as Record<string, unknown>;

    if (update.tool_progress === null || ["off", "standard", "verbose"].includes(String(update.tool_progress))) {
      this.updateToolProgress(update.tool_progress === null ? undefined : update.tool_progress as InstanceConfig["tool_progress"]);
    }
    if (typeof update.reply_triggers === "boolean") this.config.reply_triggers = update.reply_triggers;
    else if (update.reply_triggers === null) delete this.config.reply_triggers;
    if (typeof update.reply_completion_guard === "boolean") {
      this.config.reply_completion_guard = update.reply_completion_guard;
    } else if (update.reply_completion_guard === null) {
      delete this.config.reply_completion_guard;
    }
    if (update.quota_notice === null) delete this.config.quota_notice;
    else if (update.quota_notice !== undefined && !quotaNoticeProblem(update.quota_notice)) this.config.quota_notice = structuredClone(update.quota_notice) as import("./quota-notice-config.js").QuotaNoticeRule;
    if (typeof update.mcp_proxy_reply === "boolean") this.config.mcp_proxy_reply = update.mcp_proxy_reply;
    else if (update.mcp_proxy_reply === null) delete this.config.mcp_proxy_reply;
    if (typeof update.warm_cap === "number" && Number.isInteger(update.warm_cap) && update.warm_cap >= 0) this.config.warm_cap = update.warm_cap;
    else if (update.warm_cap === null) delete this.config.warm_cap;

    if (typeof update.resume_interrupted_work === "boolean") this.config.resume_interrupted_work = update.resume_interrupted_work;
    else if (update.resume_interrupted_work === null) delete this.config.resume_interrupted_work;

    const nextAutoPause = typeof update.auto_pause_after === "number"
      && Number.isFinite(update.auto_pause_after)
      && update.auto_pause_after >= 0
      ? update.auto_pause_after
      : update.auto_pause_after === null ? 0 : undefined;
    if (nextAutoPause !== undefined) {
      const previousAutoPause = typeof this.config.auto_pause_after === "number" ? this.config.auto_pause_after : 0;
      if (update.auto_pause_after === null) delete this.config.auto_pause_after;
      else this.config.auto_pause_after = nextAutoPause;
      if (nextAutoPause !== previousAutoPause) {
        const isGeneral = this.config.general_topic === true || generalByName(this.name, this.config);
        this.autoPauseController.reconfigure((isGeneral ? 0 : nextAutoPause) * 60_000);
      }
    }

    for (const key of ["display_name", "description"] as const) {
      if (typeof update[key] === "string") this.config[key] = update[key] as string;
      else if (update[key] === null) delete this.config[key];
    }
    if (Array.isArray(update.tags) && update.tags.every(tag => typeof tag === "string")) this.config.tags = [...update.tags] as string[];
    else if (update.tags === null) delete this.config.tags;
    if (isCrossInstanceVisibility(update.cross_instance_visibility)) this.config.cross_instance_visibility = update.cross_instance_visibility;
    else if (update.cross_instance_visibility === null) delete this.config.cross_instance_visibility;
    if (Number.isInteger(update.board_cards_at_once) && (update.board_cards_at_once as number) >= 1) this.config.board_cards_at_once = update.board_cards_at_once as number;
    else if (update.board_cards_at_once === null) delete this.config.board_cards_at_once;
    // The fleet reads it at each tool call; kept current here for the next spawn's tool menu.
    if (typeof update.office_access === "boolean") this.config.office_access = update.office_access;
    else if (update.office_access === null) delete this.config.office_access;
    if (typeof update.office_pack_access === "boolean") this.config.office_pack_access = update.office_pack_access;
    else if (update.office_pack_access === null) delete this.config.office_pack_access;
    if (typeof update.scene_access === "boolean") this.config.scene_access = update.scene_access;
    else if (update.scene_access === null) delete this.config.scene_access;
    if (update.dashboard && typeof update.dashboard === "object" && !dashboardAccessProblem(update.dashboard)) this.config.dashboard = update.dashboard as InstanceConfig["dashboard"];
    else if (update.dashboard === null) delete this.config.dashboard;
    if (["trace", "debug", "info", "warn", "error"].includes(String(update.log_level))) {
      const level = update.log_level as InstanceConfig["log_level"];
      if (this.config.log_level !== level) {
        this.config.log_level = level;
        this.logger.level = level;
      }
    }
  }

  /**
   * Accumulate one semantic progress line for the channel bubble and schedule
   * a coalesced broadcast. Separate from publishActivity on purpose: that one
   * is the single-line statusline detail (terse, operator-facing), this is the
   * multi-line channel list (semantic, argument-free at `standard`) — see
   * tool-progress.ts for why the two labellers must not merge.
   */
  private recordToolProgress(name: string, input: unknown): void {
    const level = this.toolProgressLevel();
    if (level === "off") return;
    if (this.turnProgress.add(summarizeProgress(name, input, level))) {
      this.scheduleProgressBroadcast();
    }
  }

  /** Coalesce progress broadcasts: at most one per 3s, trailing edge kept. */
  private scheduleProgressBroadcast(): void {
    const MIN_INTERVAL_MS = 3_000;
    const since = Date.now() - this.lastProgressBroadcastAt;
    if (since >= MIN_INTERVAL_MS) {
      this.broadcastToolProgress();
      return;
    }
    if (this.progressBroadcastTimer) return;
    this.progressBroadcastTimer = setTimeout(() => {
      this.progressBroadcastTimer = null;
      this.broadcastToolProgress();
    }, MIN_INTERVAL_MS - since);
    this.progressBroadcastTimer.unref?.();
  }

  private broadcastToolProgress(): void {
    const rendered = this.turnProgress.render();
    if (rendered === this.lastProgressBroadcast) return;
    this.lastProgressBroadcast = rendered;
    this.lastProgressBroadcastAt = Date.now();
    this.broadcastFleetMessage({
      type: "instance_progress",
      instanceName: this.name,
      progress: rendered,
    });
  }

  /** New turn (or turn over): drop the list and tell the fleet to clear it. */
  private resetToolProgress(): void {
    if (this.progressBroadcastTimer) {
      clearTimeout(this.progressBroadcastTimer);
      this.progressBroadcastTimer = null;
    }
    this.turnProgress.reset();
    if (this.lastProgressBroadcast !== "") {
      this.lastProgressBroadcast = "";
      this.lastProgressBroadcastAt = Date.now();
      this.broadcastFleetMessage({ type: "instance_progress", instanceName: this.name, progress: "" });
    }
  }

  /**
   * Options for every system-initiated paste (startup notice, session snapshot,
   * runtime-dialog keys).
   *
   * One place, so the three call sites cannot drift apart on it. Backends with a
   * native input queue do not get the retry Enter: on those, a second bare Enter
   * is not the no-op the retry assumed but a queue mutation — the same reason
   * `deliverMessage` refuses to probe for busy with one.
   */
  private systemPasteOptions(): { retryEnter: boolean } {
    return { retryEnter: this.backend?.supportsQueuedInput?.() !== true };
  }

  private summarizeTool(name: string, input: unknown): string {
    const inp = input as Record<string, unknown> | null;
    if (!inp) return name;
    if (name === "Read") return `Read ${inp.file_path ?? ""}`;
    if (name === "Edit") return `Edit ${inp.file_path ?? ""}`;
    if (name === "Write") return `Write ${inp.file_path ?? ""}`;
    // Command name only — never the arguments. See shellCommandLabel.
    if (name === "Bash") return `$ ${shellCommandLabel(String(inp.command ?? ""))}`;
    // The tool name only — never the search pattern: it can be a literal secret someone is looking for, and this label
    // reaches the channel's progress line.
    if (name === "Glob") return "Glob";
    if (name === "Grep") return "Grep";
    if (name === "Agent") return "Agent (subagent)";
    if (name.startsWith("mcp__agend__")) return ""; // skip channel tools
    return name;
  }

  /**
   * A steered message reads like a queued one plus a banner. The delivery marker (`[agend-delivery-id:…]`, when the message
   * is a durable delivery) must LEAD the persisted user message — restart reconciliation recognises a delivery only by a
   * marker at the start of the body (#1197) — so the banner goes right after it, not in front of it.
   */
  private static steerEnvelope(inbound: string): string { return steerInboundEnvelope(inbound); }

  /**
   * The one place an inbound message grows its metadata wrapper ([user:]/
   * [from:] prefix, pending reactions, handoff metadata, reply instructions).
   * Both the normal queued path (pushChannelMessage) and /steer go through
   * here — a steered message must read EXACTLY like a queued one to the
   * agent, or the two drift apart in what the agent is told about replying.
   */
  /** #1650: how this instance talks to the fleet — MCP tools, or agend-agent commands (agent_mode: cli). */
  private agentMode(): AgentMode { return this.config.agent_mode === "cli" ? "cli" : "mcp"; }

  private humanReminders = new HumanReminderState();
  private compactInboundInstructions = false;
  private inboundCompatibilityPending = false;
  private humanPreparations = new Map<string, {
    receiptId: string;
    prepare: (presentation: HumanPresentation) => { wire: string; meta: Record<string, string> };
    abandon?: () => void;
    prepared?: { wire: string; meta: Record<string, string>; stamp: HumanReminderStamp };
  }>();
  private humanReminderAttempts = new Map<string, HumanReminderStamp>();

  /** Manager-owned admission capability. Never derived from a body marker. */
  registerHumanReceiptPreparation(receiptId: string,
    prepare: (presentation: HumanPresentation) => { wire: string; meta: Record<string, string> }, abandon?: () => void): string {
    this.humanPreparations ??= new Map();
    this.humanReminderAttempts ??= new Map();
    this.humanReminders ??= new HumanReminderState();
    const token = randomUUID();
    this.humanPreparations.set(token, { receiptId, prepare, abandon });
    return token;
  }

  /** Called only when this launch has installed instructions teaching both dialects. */
  private installCompactInboundInstructions(): void {
    this.compactInboundInstructions = true;
    this.inboundCompatibilityPending = false;
    this.humanReminders.reset();
  }

  public resetInboundPresentation(): void { (this.humanReminders ??= new HumanReminderState()).reset(); }

  private prepareHumanReceiptWrite(meta: Record<string, string>, fallback: string): string {
    if (!meta.human_prepare_token) return fallback;
    const preparation = this.humanPreparations.get(meta.human_prepare_token);
    if (!preparation || preparation.receiptId !== meta.human_receipt_id) throw new Error("Human delivery preparation is unavailable");
    const stamp = preparation.prepared?.stamp ?? this.humanReminders.prepare(preparation.receiptId);
    if (!this.humanReminders.current(stamp)) throw new Error("Human delivery context changed");
    const dialect = this.compactInboundInstructions ? "compact" : "legacy";
    const prepared = preparation.prepared ?? { ...preparation.prepare({ dialect, replyHint: stamp.replyHint, escape: true,
      ...(this.inboundCompatibilityPending ? { compatibilityNotice: "[system:headers] " + INBOUND_HEADER_RULE } : {}) }), stamp };
    preparation.prepared = prepared;
    Object.assign(meta, prepared.meta);
    this.humanReminderAttempts.set(preparation.receiptId, stamp);
    return prepared.wire;
  }

  private formatInboundMessage(content: string, meta: Record<string, string>): string {
    let historicalHandoff = false;
    if (meta.handoff_redelivery) {
      const owned = this.handoffStore().list().find(row => row.id === meta.handoff_redelivery && row.holder === this.handoffHolder());
      if (owned?.wire) return owned.wire;
      // Pre-wire records retain their historical rendering only after proving the owned handoff.
      historicalHandoff = !!owned;
    }
    // Receiptless bot/system traffic has no final receipt preparation to replace this fallback.
    if (!meta.from_instance) return formatHumanInboundMessage(content, meta, this.agentMode(), { dialect: "legacy", escape: !historicalHandoff });
    let formatted = formatCrossInstanceInboundMessage(content, meta, this.agentMode());
    if (meta.reply_to_text) formatted += '\n(reply_to: "' + escapeInboundField(meta.reply_to_text) + '")';
    if (meta.delivery_id) formatted = "[agend-delivery-id:" + meta.delivery_id + "]\n" + formatted;
    return formatted;
  }

  /** Pure cached owner: no pane/process query on ingress. */
  captureHumanReceiptOwner(): string | null {
    try {
      if (this.deliveryWritesStopping || this.spawning || !this.tmux) return null;
      const o = this.interactionOwner();
      const window = this.tmux.getWindowId();
      if (!window || !o.bootId || ![o.spawnGeneration, o.launchAttempt, o.launchFenceEpoch, this.deliveryEpoch]
        .every(n => Number.isSafeInteger(n) && n >= 0)) return null;
      return JSON.stringify([o.bootId, o.spawnGeneration, o.launchAttempt, o.launchFenceEpoch,
        this.deliveryEpoch, humanOwnerObjectId(this.tmux), window]);
    } catch { return null; }
  }

  /** The same formatter/sanitizer used by the actual write; snapshot only. */
  humanReceiptWire(content: string, meta: Record<string, string>, kind: string, presentation?: HumanPresentation): string {
    let wire = kind === "raw_paste" ? content
      : !meta.from_instance && content.startsWith("/raw ") && kind === "fleet_inbound"
        ? content.slice(5) : presentation && !meta.from_instance
          ? formatHumanInboundMessage(content, meta, this.agentMode(), presentation) : this.formatInboundMessage(content, meta);
    if (presentation?.compatibilityNotice) wire = withWhatsNew(wire, presentation.compatibilityNotice);
    if (kind === "steer") wire = Daemon.steerEnvelope(wire);
    else if (kind === "btw") wire = btwInboundEnvelope(wire, meta.delivery_id);
    return prepareDeliveryWire(wire, kind === "raw_paste");
  }

  private humanReceiptAttempt(meta: Record<string, string>, wire: string): HumanReceiptAttempt | undefined {
    const id = meta.human_receipt_id;
    const daemonOwner = meta.human_daemon_owner;
    if (!id || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id) || meta.verification_id !== "hmsg-" + id
      || !daemonOwner || !meta.human_owner_key || !/^[a-f0-9]{64}$/.test(meta.human_wire_sha256 ?? "")
      || humanBodyHash(prepareDeliveryWire(wire)) !== meta.human_wire_sha256) return undefined;
    const stamp = this.humanReminderAttempts?.get(id);
    return { receiptId: id, verificationId: meta.verification_id, expectedWireHash: meta.human_wire_sha256,
      ownerKey: meta.human_owner_key, marker: humanReceiptMarker(meta.verification_id, meta.human_wire_dialect === "compact" ? "compact" : "legacy"), current: () => this.captureHumanReceiptOwner() === daemonOwner
        && (!stamp || this.humanReminders.current(stamp)) };
  }

  /**
   * #2770: a person's message a cancel dropped before it reached the CLI is told, not left as a silent "uncertain":
   * the messages dropped together go out as one `human_messages_cancelled` (the fleet marks each ❌ and says so once).
   * Agents' messages are not a person's, and a durable row (delivery_id) is retried by the outbox: neither is ❌'d. A
   * message with no chat to mark has nowhere to say it.
   */
  private noteCancelledHuman(meta: Record<string, string>): void {
    if (meta.from_instance || meta.delivery_id || !meta.chat_id || !meta.message_id) return;
    this.cancelledHumans.push({ chatId: meta.chat_id, messageId: meta.message_id, ...(meta.thread_id ? { threadId: meta.thread_id } : {}) });
    if (this.cancelledHumansTimer) clearTimeout(this.cancelledHumansTimer);
    this.cancelledHumansTimer = setTimeout(() => {
      this.cancelledHumansTimer = null;
      const messages = this.cancelledHumans.splice(0);
      if (messages.length) this.emit("human_messages_cancelled", { messages });
    }, CANCELLED_HUMANS_NOTICE_MS);
    this.cancelledHumansTimer.unref?.();
  }

  private finishHumanReceipt(meta: Record<string, string>, verdict: DeliveryVerdict): void {
    if (!meta.human_receipt_id) return;
    if (!meta.human_owner_key) {
      const preparation = meta.human_prepare_token ? this.humanPreparations?.get(meta.human_prepare_token) : undefined;
      preparation?.abandon?.();
      if (meta.human_prepare_token) this.humanPreparations?.delete(meta.human_prepare_token);
      return;
    }
    const attempt = verdict.humanReceipt;
    const proof = attempt?.current() && !["unverified", "output-edge", "unverifiable"].includes(verdict.proof ?? "")
      ? attempt.proof ?? null : null;
    try { this.emit("human_receipt_result", { receipt_id: meta.human_receipt_id, owner_key: meta.human_owner_key, proof }); }
    catch (err) { this.logger.error({ err }, "Could not publish human delivery evidence"); }
    finally {
      if (meta.human_prepare_token) this.humanPreparations.delete(meta.human_prepare_token);
      this.humanReminderAttempts.delete(meta.human_receipt_id);
      const pending=this.requestContextHumanReplies?.get(meta.human_receipt_id);
      if(pending&&!pending.accepted)pending.pending.refuse();
      this.requestContextHumanReplies?.delete(meta.human_receipt_id);
    }
  }

  /** Synchronous acknowledgement from the manager after the existing receipt owner/authority checks. */
  public noteHumanReceiptSettlement(id: string, positive: boolean): void {
    const pending=this.requestContextHumanReplies?.get(id);
    if(pending){pending.accepted=positive;if(positive)pending.pending.confirm();else pending.pending.refuse();}
    const stamp = this.humanReminderAttempts?.get(id);
    if (!stamp || !positive || !this.humanReminders.current(stamp)) return;
    this.humanReminders.settle(stamp, true);
    if (this.inboundCompatibilityPending) {
      this.compactInboundInstructions = true;
      this.inboundCompatibilityPending = false;
    }
  }

  /**
   * Whether ONE delivery reached a verdict, carried by that delivery.
   *
   * `deliverMessage` returns false for two unrelated things: a delivery that
   * cannot land (window gone, a pane that never came back, an unanswered
   * dialog) and a delivery that was never attempted (user cancel, a tmux storm,
   * shutdown). Only the first is a failure to tell the sender about; reporting
   * the second told a sending agent its message was lost while the fleet was
   * merely standing down (#826).
   *
   * It is per call and not a field on the daemon because deliveries do NOT all
   * share one lock: an ordinary delivery is serialised on `pasteLock`, a steer
   * on `steerLock`, and the two run concurrently by design. A field would let a
   * steer's verdict decide whether a queued message's sender is told its
   * delivery failed — a false ❌ carrying the wrong correlation id.
   */
  private failDelivery(
    verdict: DeliveryVerdict,
    status?: DeliveryStatus,
    phase = "unknown",
    proof = "undelivered",
  ): false {
    verdict.reached = true;
    verdict.phase = phase;
    verdict.proof = proof;
    // Durable cross-instance rows are still retryable before a pane write. Their
    // terminal state is announced by the outbox only after its retry/TTL policy
    // is exhausted; emitting ❌ here would expose a transient gate timeout.
    if (status && !verdict.durableAttempt) this.emit("message_failed", { ...status, phase, proof }); // ❌
    return false;
  }

  /** Tell the fleet when an already-accepted cross-instance pane write failed. */
  private reportCrossInstanceDeliveryFailure(meta: Record<string, string>, verdict?: DeliveryVerdict, error?: string): void {
    if (!meta.from_instance) return;
    this.broadcastFleetMessage({
      type: "cross_instance_delivery_failed",
      senderSession: meta.from_instance,
      targetInstance: this.name,
      correlationId: meta.correlation_id ?? "unknown",
      // Never use getLastPasteError as a generic fallback: it may describe an
      // earlier paste, and #910 was a post-submit proof failure, not a paste
      // rejection. Keep the sender diagnostic phase-specific and non-secret.
      error: `delivery failed: phase=${verdict?.phase ?? (error ? "exception" : "unknown")}; proof=${verdict?.proof ?? (error ? "threw" : "none")}`,
    });
  }

  /**
   * /steer: interject into the CURRENT turn instead of queueing for idle.
   *
   * Differences from pushChannelMessage, and nothing else:
   *  - serialized on steerLock, not pasteLock — it may overtake current work,
   *    but never an ordinary delivery already queued ahead of it
   *  - deliverMessage runs with { steer: true }, which takes the busy branch
   *    that pastes immediately (the codex native-queue transaction) instead of
   *    waiting for idle. Verification and silent-loss fallback are the ones
   *    that path already has: pane-capture visibility check, then one
   *    idle-gated redelivery — so on a TUI that swallows busy input the steer
   *    degrades to "next message after this turn", never silently vanishes.
   *
   * The steered text goes through formatInboundMessage so the agent sees a
   * normal inbound message, with a steering notice prepended for context.
   */
  steerMessage(content: string, meta: Record<string, string>, deliveryEpoch = this.deliveryEpoch): void {
    if (!this.isDeliveryEpochCurrent(deliveryEpoch)) {
      this.deferDurableDelivery(meta, "delivery epoch changed before steer began");
      this.noteCancelledHuman(meta);
      return;
    }
    // The fleet facade prevents a steer from overtaking an item still in its
    // idle queue. Close the second race window here: an earlier item may already
    // have reached this daemon's paste queue by the time the steer IPC arrives.
    if (this.pasteQueueDepth > 0) {
      this.logger.info("Steer queued behind an earlier pane delivery to preserve message order");
      this.pushChannelMessage(content, meta, undefined, deliveryEpoch);
      return;
    }
    this.updateLastChat(meta.chat_id, meta.thread_id, meta.adapter_id);
    this.pendingWork.recordInbound();
    this.recordRecentUserMessage(content, meta);

    const formatted = Daemon.steerEnvelope(this.formatInboundMessage(content, meta));
    const status = channelStatus(meta);
    const durableAttempt = this.durableDeliveryAttempt(meta, content);
    if (durableAttempt === false) {
      this.deferDurableDelivery(meta, "invalid durable delivery attempt metadata");
      return;
    }

    this.steerLock = this.steerLock.then(async () => {
      if (!this.isDeliveryEpochCurrent(deliveryEpoch)) {
        this.deferDurableDelivery(meta, "delivery epoch changed before steer began");
        this.noteCancelledHuman(meta);
        return;
      }
      await this.wake();
      if (!this.isDeliveryEpochCurrent(deliveryEpoch)) {
        this.deferDurableDelivery(meta, "delivery epoch changed while waking for steer");
        this.noteCancelledHuman(meta);
        return;
      }
      const verdict: DeliveryVerdict = { reached: false, humanReceipt: this.humanReceiptAttempt(meta, formatted) };
      let delivered = false;
      try {
        if (await this.deliverMessage(formatted, status, {
          steer: true,
          deliveryEpoch,
          submissionId: meta.message_id,
          ...(meta.verification_id ? { humanVerificationId: meta.verification_id, humanMeta: meta } : {}),
          verdict,
          durableAttempt: durableAttempt || undefined,
        })) {
          delivered = true;
          this.finishDurableSubmission(durableAttempt, verdict);
          this.markTurnStarted(meta, formatted, deliveryEpoch, false, verdict);
        } else if (durableAttempt && verdict.paneWriteStarted) {
          this.finishDurableDelivery(durableAttempt, "uncertain", `${verdict.phase ?? "post-submit"}:${verdict.proof ?? "unproven"}`, verdict);
        } else if (durableAttempt && verdict.durableBeginCommitted) {
          this.abortDurableDelivery(durableAttempt, `${verdict.phase ?? "delivery"}:${verdict.proof ?? "no-pane-write"}`);
        } else if (durableAttempt) {
          this.retryDurableDeliveryBeforeBegin(durableAttempt, `${verdict.phase ?? "delivery"}:${verdict.proof ?? "deferred"}`);
        } else if (verdict.reached && this.isDeliveryEpochCurrent(deliveryEpoch)) {
          // Legacy non-outbox path retains its existing failure surface.
          this.reportCrossInstanceDeliveryFailure(meta, verdict);
        }
      } catch (err) {
        // The verdict goes along: a write that started and then threw is still a hand-off the CLI may consume (#1201).
        if (durableAttempt && verdict.paneWriteStarted) this.finishDurableDelivery(durableAttempt, "uncertain", (err as Error).message, verdict);
        else if (durableAttempt && verdict.durableBeginCommitted) this.abortDurableDelivery(durableAttempt, (err as Error).message);
        else if (durableAttempt) this.retryDurableDeliveryBeforeBegin(durableAttempt, (err as Error).message);
        throw err;
      } finally {
        this.finishHumanReceipt(meta, verdict);
        if (!delivered && !verdict.paneWriteStarted && !this.isDeliveryEpochCurrent(deliveryEpoch)) this.noteCancelledHuman(meta);
      }
    }).catch(err => {
      this.deferDurableDelivery(meta, `target wake/steer failed before pane submission: ${(err as Error).message}`);
      this.logger.warn({ err: (err as Error).message }, "steer delivery error");
      if (!durableAttempt && this.isDeliveryEpochCurrent(deliveryEpoch)) {
        this.reportCrossInstanceDeliveryFailure(meta, undefined, (err as Error).message);
      }
    });
  }

  /**
   * /btw: submit a separately-labelled side question immediately while asking
   * the agent not to change the active task. Claude's native `/btw` opens a
   * branchAndResume panel whose answer never reaches the channel or transcript,
   * so channel delivery intentionally uses a normal wrapped inbound instead.
   */
  btwMessage(content: string, meta: Record<string, string>, deliveryEpoch = this.deliveryEpoch): void {
    if (!this.isDeliveryEpochCurrent(deliveryEpoch)) { this.finishHumanReceipt(meta, { reached: false }); this.noteCancelledHuman(meta); return; }
    this.updateLastChat(meta.chat_id, meta.thread_id, meta.adapter_id);
    this.pendingWork.recordInbound();
    this.recordRecentUserMessage(content, meta);

    const formatted = btwInboundEnvelope(this.formatInboundMessage(content, meta), meta.delivery_id);
    const status = channelStatus(meta);

    const durableAttempt = this.durableDeliveryAttempt(meta, content);
    if (durableAttempt === false) {
      this.deferDurableDelivery(meta, "invalid durable delivery attempt metadata");
      return;
    }

    this.steerLock = this.steerLock.then(async () => {
      if (!this.isDeliveryEpochCurrent(deliveryEpoch)) {
        this.deferDurableDelivery(meta, "delivery epoch changed before steer began");
        this.noteCancelledHuman(meta);
        return;
      }
      await this.wake();
      if (!this.isDeliveryEpochCurrent(deliveryEpoch)) {
        this.deferDurableDelivery(meta, "delivery epoch changed while waking for steer");
        this.noteCancelledHuman(meta);
        return;
      }
      const verdict: DeliveryVerdict = { reached: false, humanReceipt: this.humanReceiptAttempt(meta, formatted) };
      let delivered = false;
      try {
        if (await this.deliverMessage(formatted, status, {
          steer: true,
          deliveryEpoch,
          submissionId: meta.message_id,
          ...(meta.verification_id ? { humanVerificationId: meta.verification_id, humanMeta: meta } : {}),
          verdict,
          durableAttempt: durableAttempt || undefined,
        })) {
          delivered = true;
          this.finishDurableSubmission(durableAttempt, verdict);
          this.markTurnStarted(meta, formatted, deliveryEpoch, false, verdict);
        } else if (durableAttempt && verdict.paneWriteStarted) {
          this.finishDurableDelivery(durableAttempt, "uncertain", `${verdict.phase ?? "post-submit"}:${verdict.proof ?? "unproven"}`, verdict);
        } else if (durableAttempt && verdict.durableBeginCommitted) {
          this.abortDurableDelivery(durableAttempt, `${verdict.phase ?? "delivery"}:${verdict.proof ?? "no-pane-write"}`);
        } else if (durableAttempt) {
          this.retryDurableDeliveryBeforeBegin(durableAttempt, `${verdict.phase ?? "delivery"}:${verdict.proof ?? "deferred"}`);
        } else if (verdict.reached && this.isDeliveryEpochCurrent(deliveryEpoch)) {
          // Legacy non-outbox path retains its existing failure surface.
          this.reportCrossInstanceDeliveryFailure(meta, verdict);
        }
      } catch (err) {
        // The verdict goes along: a write that started and then threw is still a hand-off the CLI may consume (#1201).
        if (durableAttempt && verdict.paneWriteStarted) this.finishDurableDelivery(durableAttempt, "uncertain", (err as Error).message, verdict);
        else if (durableAttempt && verdict.durableBeginCommitted) this.abortDurableDelivery(durableAttempt, (err as Error).message);
        else if (durableAttempt) this.retryDurableDeliveryBeforeBegin(durableAttempt, (err as Error).message);
        throw err;
      } finally {
        this.finishHumanReceipt(meta, verdict);
        if (!delivered && !verdict.paneWriteStarted && !this.isDeliveryEpochCurrent(deliveryEpoch)) this.noteCancelledHuman(meta);
      }
    }).catch(err => {
      this.deferDurableDelivery(meta, `target wake/side-question failed before pane submission: ${(err as Error).message}`);
      this.logger.warn({ err: (err as Error).message }, "btw delivery error");
      if (!durableAttempt && this.isDeliveryEpochCurrent(deliveryEpoch)) {
        this.reportCrossInstanceDeliveryFailure(meta, undefined, (err as Error).message);
      }
    });
  }

  /**
   * Push an inbound channel message to a specific MCP session.
   * If targetSession is provided, only send to the matching socket.
   * Otherwise send to the instance's own session (this.name).
   */
  pushChannelMessage(
    content: string,
    meta: Record<string, string>,
    _targetSession?: string,
    deliveryEpoch = this.deliveryEpoch,
    requestContextInputId?:string,
    hubReplyInputId?:string,
    hubContactInput = false,
  ): void {
    const contactAdmission = hubContactInput && isHubQuestionMeta(meta) ? this.hubContactAdmissions?.get(meta.correlation_id) : undefined;
    if (contactAdmission) this.releaseHubContactAdmission(meta.correlation_id);
    if (hubContactInput && contactAdmission?.body !== content) {
      this.reportCrossInstanceDeliveryFailure(meta, { reached: true, phase: "hub-contact", proof: "unowned-input" });
      return;
    }
    const ownedHubReply=this.hubReplyInputs.capture(hubReplyInputId,content,meta);
    if(hubReplyInputId&&!ownedHubReply){this.logger.warn("Hub reply input unavailable or already submitted");return;}
    if(requestContextInputId&&!/^hub-input:[a-f0-9-]{36}$/.test(requestContextInputId))throw Error("Hub request input id is unavailable");
    if (!this.isDeliveryEpochCurrent(deliveryEpoch)) {
      this.logger.info("Pending channel delivery dropped by user cancel");
      this.deferDurableDelivery(meta, "delivery epoch changed before queue admission");
      this.noteCancelledHuman(meta);
      return;
    }
    if (!this.tmux) {
      this.logger.warn("Cannot push channel message: tmux not running");
      this.deferDurableDelivery(meta, "target tmux is unavailable");
      return;
    }
    // Remember (and persist) the reply target. Only real channel messages have a
    // non-empty chat_id; cross-instance messages have chat_id="" and must NOT
    // overwrite it (their reply would otherwise go nowhere).
    this.updateLastChat(meta.chat_id, meta.thread_id, meta.adapter_id);
    if (meta.chat_id) {
      const inboundAt = Date.now();
      this.autoPauseController.recordActivity(inboundAt);
      try {
        writeLastInboundAt(this.instanceDir, inboundAt);
      } catch (err) {
        this.logger.warn({ err: (err as Error).message }, "Failed to persist last inbound timestamp");
      }
    }
    this.pendingWork.recordInbound();
    // v3: record user messages for rotation snapshot
    this.recordRecentUserMessage(content, meta);

    // Format message with metadata prefix for the agent
    const user = meta.user || "unknown";
    const fromInstance = meta.from_instance;

    // /raw prefix: paste directly without [user:] wrapping (topic mode only, protected by allowed_users upstream)
    if (!fromInstance && content.startsWith("/raw ")) {
      this.sceneTurns?.noteInput(null);   // #4657: a raw paste is input too; it ends any scene turn (as the IPC raw route does)
      const rawText = content.slice(5);
      this.logger.info({ user }, "Raw paste from topic mode user");
      this.rawPastesPending++;   // M-4350: on its way into the pane, for the conclusion fence (deliveryQueueState)
      this.pasteLock = this.pasteLock.then(async () => {
        if (!this.isDeliveryEpochCurrent(deliveryEpoch)) return;
        await this.deliverMessage(rawText, undefined, { deliveryEpoch });
      }).catch(err => {
        this.logger.warn({ err: (err as Error).message }, "pasteLock raw delivery error");
      }).finally(() => { this.rawPastesPending--; this.noteInputsSettled(); });
      return;
    }

    // M-4293: a message a sign-in failure swallowed, sent again: it says so, with when it first arrived.
    const signInHeldAt = Number(meta.signin_held_at);
    const formatted = meta.handoff_redelivery && Number.isSafeInteger(signInHeldAt) && signInHeldAt > 0
      ? signInRedeliveryEnvelope(this.formatInboundMessage(content, meta), signInHeldAt, !meta.from_instance)
      : this.formatInboundMessage(content, meta);

    // Serialize deliveries: each message waits for the previous to complete,
    // and each waits for the CLI to be idle before pasting. Messages are never
    // dropped for age — only an explicit user Cancel invalidates queued work.
    const chatId = meta.chat_id;
    const messageId = meta.message_id;
    const wasQueued = this.pasteQueueDepth > 0;
    this.pasteQueueDepth++;
    if (this.pasteQueueDepth > 3) {
      this.logger.warn({ depth: this.pasteQueueDepth }, "Message delivery queue backing up");
    }
    if (wasQueued) {
      const queuedStatus = channelStatus(meta);
      if (queuedStatus) this.emit("message_queued", queuedStatus);
    }
    const hubInput = isHubQuestionMeta(meta) ? meta.correlation_id : undefined;
    if (hubInput) this.pendingHubInputs.set(hubInput, (this.pendingHubInputs.get(hubInput) ?? 0) + 1);
    this.pasteLock = this.pasteLock.then(async () => {
      let durable: { deliveryId: string; attemptNo: number } | null = null;
      let verdict: DeliveryVerdict = { reached: false };
      let delivered = false;
      try {
        if (!this.isDeliveryEpochCurrent(deliveryEpoch)) {
          this.logger.info("Pending channel delivery dropped by user cancel");
          this.deferDurableDelivery(meta, "delivery epoch changed while queued");
          // #3030: a cancel is the person's — a queued redelivery it dropped is not redelivered later.
          if (meta.handoff_redelivery && !this.deliveryWritesStopping) { try { this.handoffStore().remove(meta.handoff_redelivery); } catch { /* the next CLI judges it */ } }
          return;
        }
        if (this.config.pre_task_command) {
          await this.deliverMessage(this.config.pre_task_command, undefined, { deliveryEpoch });
          if (!this.isDeliveryEpochCurrent(deliveryEpoch)) return;
        }
        // #2800: with this real message, in the same paste — never a paste or turn of its own: after its delivery marker
        // (transcript proof anchors on it), before the message. A person's message with a verified receipt is pasted
        // byte for byte (its proof is the wire's hash), so the notice waits for the next delivery without one.
        const whatsNew = this.pendingWhatsNew && !meta.human_receipt_id && !meta.handoff_redelivery
          ? this.currentWhatsNew(this.pendingWhatsNew) : null;
        const body = whatsNew ? withWhatsNew(formatted, whatsNew.notice) : formatted;
        const roomMarker = roomContextInputMarker(meta);
        const unmarked = roomMarker ? `${roomMarker}\n${body}` : body;
        const pasted = requestContextInputId&&!roomMarker?`[agend-request-input:${requestContextInputId}]\n${unmarked}`:unmarked;
        const status = channelStatus(meta);
        // A fresh delivery begins a fresh turn — its bubble must not inherit
        // the previous turn's tool list.
        this.resetToolProgress();
        verdict = { reached: false, humanReceipt: this.humanReceiptAttempt(meta, formatted) };
        // #3030: a hand-off into the CLI's own queue stays on record until a turn takes it (redeliveries included).
        if (!content.startsWith("/raw ") || meta.from_instance) {
          const { handoff_redelivery: redeliveryOf, handoff_redeliveries: redeliveries, handoff_holder: _holder, ...kept } = meta;
          verdict.trackHandoff = { content, meta: kept,
            ...(redeliveryOf ? { id: redeliveryOf, redeliveries: Number(redeliveries) || 0 } : {}) };
        }
        // #3030: a redelivery is written only by the CLI it was issued for, and only while its record still says so —
        // one queued for a CLI that was replaced meanwhile is that next CLI's reconciliation's to judge again.
        if (meta.handoff_redelivery && !this.redeliveryStillOurs(meta)) {
          this.logger.info({ handoff: meta.handoff_redelivery }, "Queued hand-off redelivery dropped: its CLI was replaced before the write");
          return;
        }
        if (meta.hub_room_context_generation && meta.hub_room_context_generation!==this.roomConversationGeneration()) {
          this.reportCrossInstanceDeliveryFailure(meta,{reached:true,phase:"room-context",proof:"stale-generation"}); return;
        }
        const durableAttempt = this.durableDeliveryAttempt(meta, content);
        if (durableAttempt === false) {
          this.deferDurableDelivery(meta, "invalid durable delivery attempt metadata");
          return;
        }
        durable = durableAttempt;
        let sent: Awaited<ReturnType<Daemon["deliverMessage"]>> | false = false;
        try {
          sent = await this.deliverMessage(pasted, status, {
            deliveryEpoch,
            submissionId: meta.message_id,
            ...(requestContextInputId?{requestContextInputId}:{}),
            ...(contactAdmission ? { hubContactAdmission: contactAdmission.admit } : {}),
            ...(isHubQuestionMeta(meta) ? { hubQuestion: meta.correlation_id, hubContactLimit: meta.hub_contact_limit !== "off", hubAnswerOnly: meta.hub_sharing_policy === "answer-only" } : {}),
            ...(meta.hub_room_context_generation ? { roomContextGeneration: meta.hub_room_context_generation } : {}),
            ...(meta.verification_id ? { humanVerificationId: meta.verification_id, humanMeta: meta } : {}),
            verdict,
            durableAttempt: durableAttempt || undefined,
          });
        } finally {
          // #2800: told once — recorded as soon as it went out with this message, proven submitted or not, also when
          // a later step of the write threw; a paste that never reached the pane keeps it for the next message.
          if (whatsNew && (sent || verdict.paneWriteStarted)) this.recordWhatsNewSent(whatsNew);
        }
        this.afterTrackedWrite(meta, verdict, !!sent, deliveryEpoch);
        if (sent) {
          delivered = true;
          this.finishDurableSubmission(durable, verdict);
          this.markTurnStarted(meta, formatted, deliveryEpoch, !!verdict.handoff, verdict, ownedHubReply??undefined);
        } else if (durableAttempt && verdict.paneWriteStarted) {
          this.finishDurableDelivery(durable, "uncertain", `${verdict.phase ?? "post-submit"}:${verdict.proof ?? "unproven"}`, verdict);
        } else if (durableAttempt && verdict.durableBeginCommitted) {
          this.abortDurableDelivery(durable, `${verdict.phase ?? "delivery"}:${verdict.proof ?? "no-pane-write"}`);
        } else if (durableAttempt) {
          this.retryDurableDeliveryBeforeBegin(durableAttempt, `${verdict.phase ?? "delivery"}:${verdict.proof ?? "deferred"}`);
        } else if (meta.from_instance && verdict.reached
          && this.isDeliveryEpochCurrent(deliveryEpoch)) {
          // Only a delivery that reached a verdict is reported. A pane that is
          // not ready yet, a cancel, a storm hold or a shutdown all return
          // false without one, and telling the sender its message was lost
          // there would be the false ❌ of #826 in its other form.
          this.finishDurableDelivery(durable, "failed", `${verdict.phase ?? "delivery"}:${verdict.proof ?? "failed"}`);
          this.reportCrossInstanceDeliveryFailure(meta, verdict);
        } else if (verdict.reached) {
          this.finishDurableDelivery(durable, "failed", `${verdict.phase ?? "delivery"}:${verdict.proof ?? "failed"}`);
        } else if (verdict.paneWriteStarted) {
          this.finishDurableDelivery(durable, "uncertain", `${verdict.phase ?? "post-submit"}:${verdict.proof ?? "unproven"}`, verdict);
        } else {
          this.abortDurableDelivery(durable, "delivery did not reach pane submission");
        }
      } catch (err) {
        // The verdict goes along: a write that started and then threw is still a hand-off the CLI may consume (#1201).
        if (durable && verdict.paneWriteStarted) this.finishDurableDelivery(durable, "uncertain", (err as Error).message, verdict);
        else if (durable && verdict.durableBeginCommitted) this.abortDurableDelivery(durable, (err as Error).message);
        else if (durable) this.retryDurableDeliveryBeforeBegin(durable, (err as Error).message);
        else {
          // M-4119: a person's message that threw before any pane write is told failed (❌), never dropped without a
          // word; a cancel (epoch moved) keeps its own notice below.
          const status = meta.from_instance || verdict.paneWriteStarted || !this.isDeliveryEpochCurrent(deliveryEpoch)
            ? undefined : channelStatus(meta);
          if (status) this.emit("message_failed", { ...status, phase: "exception", proof: "threw" });
          throw err;
        }
        this.logger.warn({ err: (err as Error).message }, "Durable pane delivery deferred after exception");
      } finally {
        if(ownedHubReply&&!delivered)this.hubReplyInputs.release(ownedHubReply.binding);
        this.finishHumanReceipt(meta, verdict);
        if (!delivered && !verdict.paneWriteStarted && !this.isDeliveryEpochCurrent(deliveryEpoch)) this.noteCancelledHuman(meta);
        this.pasteQueueDepth--; this.noteInputsSettled();
        if (hubInput) {
          const left = (this.pendingHubInputs.get(hubInput) ?? 1) - 1;
          if (left > 0) this.pendingHubInputs.set(hubInput, left);
          else {
            this.pendingHubInputs.delete(hubInput);
            if (this.withdrawnHubInputs.delete(hubInput) && !delivered) this.logger.info({ correlationId: hubInput }, "Queued Hub question dropped: its asker withdrew it");
          }
        }
      }
    }).catch(err => {
      this.logger.warn({ err: (err as Error).message }, "pasteLock delivery error — chain continues");
      if (this.isDeliveryEpochCurrent(deliveryEpoch)) {
        this.reportCrossInstanceDeliveryFailure(meta, undefined, (err as Error).message);
      }
    });
    this.logger.debug({ user: meta.user, text: content.slice(0, 100) }, "Queued channel message for delivery");
  }

  /**
   * Deliver a single message and drive its status reactions:
   *   ⏳ message_queued    — CLI busy; queued locally or by the backend
   *   👀 message_delivered — pasted + Enter sent; agent now has it
   *   ✅ message_confirmed — processing observed, or native queue handoff succeeded
   *   ❌ message_failed    — tmux window gone, paste retries exhausted
   * Returns true once the message is in the CLI, false only on real delivery failure.
   *
   * Bug A (silent message loss): paste failures retry with backoff (window recovery)
   * and emit `message_failed` if all attempts fail.
   * Busy handling (UX): backends without a native input queue show ⏳ and wait for
   * idle indefinitely (a genuinely hung CLI is the hang detector's job). Backends
   * that explicitly support queued input receive one complete paste+Enter transaction
   * immediately and own the application-level queue themselves. The pasteLock remains
   * serial in both cases so separate PTY writes can never overlap.
   */
  private async deliverMessage(
    formatted: string,
    status?: DeliveryStatus,
    opts?: {
      steer?: boolean;
      deliveryEpoch?: number;
      submissionId?: string;
      /** Rechecked at every wait/write fence; old frozen context cannot enter a reset conversation. */
      roomContextGeneration?: string;
      humanVerificationId?: string;
      humanMeta?: Record<string, string>;
      verdict?: DeliveryVerdict;
      spawnRetry?: number;
      durableAttempt?: DurableDeliveryAttempt;
      preserveExactBytes?: boolean;
      /** Called under the pane write lock the moment this delivery's write has begun (#1690: our switch's hold). */
      onPaneWritten?: () => void;
      /** M-3660: this delivery is a Hub question (its correlation id): it is written only into an idle pane, as a turn of its own. */
      hubQuestion?: string;
      /** M-3660: false when the share opted out of the contact limit (the fleet's meta hub_contact_limit=off). */
      hubContactLimit?: boolean;
      hubAnswerOnly?: boolean;
      /** Server-owned registered recovery/input key only; never derived from the text or correlation. */
      requestContextInputId?: string;
      requestContextRecovery?: { inputId: string; parent: RequestContextTurnSnapshot; current: () => boolean };
      /** Internal exact-guard continuation; never supplied by inbound metadata. Keeps its existing Hub turn marker. */
      hubReplyRecovery?: () => boolean;
      /** Board 003648ac: just before each paste of this message (after every wait and fence), synchronously. */
      beforePaneWrite?: () => void;
      hubContactAdmission?: () => Promise<() => boolean>;
      /**
       * Board 907c7899: each attempt's own look at the pane, awaited after that attempt's last capture and fence (a
       * retry looks again); the fence is asked again after it, and only then is the paste written.
       */
      lookBeforePaneWrite?: () => Promise<void>;
    },
  ): Promise<boolean> {
    // The caller passes its own holder when it needs the answer; a system paste
    // that ignores the outcome gets a throwaway.
    const verdict = opts?.verdict ?? { reached: false };
    if (opts?.durableAttempt) verdict.durableAttempt = true;
    const cancelled = () => (opts?.deliveryEpoch !== undefined && !this.isDeliveryEpochCurrent(opts.deliveryEpoch))
      || (!!opts?.roomContextGeneration && opts.roomContextGeneration !== this.roomConversationGeneration())
      || (!!opts?.hubReplyRecovery && !opts.hubReplyRecovery())
      || this.hubInputWithdrawn(opts?.hubQuestion);
    if (cancelled() || this.stormWindow?.isStopped()) return false;
    const admittedReceiptId=opts?.humanMeta?.verification_id??opts?.humanVerificationId;
    const admittedInputId=opts?.requestContextInputId??(admittedReceiptId?`human:${admittedReceiptId}`:opts?.durableAttempt?`delivery:${opts.durableAttempt.deliveryId}:${opts.durableAttempt.attemptNo}`:null);
    // Captured once for this input, before waiting. An ended steer never turns into a fresh owner root.
    const continuation=this.requestContextLifecycle?.continuation?.(admittedInputId,opts?.requestContextRecovery);
    let heldOwner: string | undefined;
    const admissionCurrent = () => !cancelled() && !this.deliveryWritesStopping && !this.startupAborted
      && (heldOwner === undefined || heldOwner === JSON.stringify(this.interactionOwner()));
    const waitAdmission = async () => {
      const port = this.requestContextAdmission!;
      if (!port.available(continuation)) heldOwner ??= JSON.stringify(this.interactionOwner());
      return await port.wait(admissionCurrent,continuation) && admissionCurrent();
    };
    if (this.requestContextAdmission && !await waitAdmission()) return false;
    formatted = prepareDeliveryWire(formatted, opts?.preserveExactBytes);

    // Direct paths such as /steer, /btw, /raw and schedules do not pass the
    // FleetManager idle gate. Hold them at the final common pane-write path so
    // a tmux storm cannot force any text into a half-booted CLI.
    if (this.stormWindow?.isDeliveryHeld(this.name)) {
      this.logger.warn("Pane delivery held during tmux server recovery");
      await this.stormWindow.waitForDeliveryAllowed(this.name);
      if (cancelled() || this.stormWindow.isStopped()) return false;
    }

    // Before anything reads the window id: a spawn in progress is about to change it.
    // A false return means the cap expired with a spawn STILL running — the
    // generation captured below is in-progress evidence, not settled evidence,
    // so the critical section must still back out (see settledClean).
    if (this.spawnSettled && status) this.emit("message_queued", status);
    const settledClean = await this.waitForSpawnToSettle();
    // Everything captured below (window id, readiness verdicts) belongs to
    // this spawn generation. A spawn that starts afterwards is detected inside
    // the critical section, where this delivery backs out and redoes itself.
    const settleGeneration = this.spawnGeneration;
    const settleFence = this.launchFenceEpoch;
    if (cancelled()) return false;
    if (this.refuseBlockedDelivery(verdict, status, formatted)) return false;

    let windowId = this.getWindowId();

    const supportsQueuedInput = this.backend?.supportsQueuedInput?.() === true;
    const composerQueue = !opts?.steer && this.composerTakesBusyInput() && this.composerCanShowPaste(formatted);
    let handingOffToNativeQueue = false;

    // If the CLI is busy, either hand the complete submission to its native input
    // queue or wait for idle. Native queue support is an explicit backend capability:
    // normal Enter input has steering/interrupt semantics in several other CLIs.
    let readiness: "ready" | "busy" | "dialog" | "transient" | "unknown" = "ready";
    const gateWindowId = windowId;
    // M-3660: a Hub question is never handed into a running turn (Claude would merge it into that turn's work), and while
    // a Hub answer turn runs, nothing else is handed into it: each waits for the idle pane and becomes a turn of its own.
    const exclusiveTurn = opts?.hubQuestion !== undefined || this.hubAnswerTurnMayRun();
    // #5068: a paste the CLI would show collapsed (muse: `[Pasted Content N chars]`, a length, not an identity) is never
    // pasted into a busy box — an ordinary message or a /steer alike: nothing on screen could tell it from another paste
    // of that size, so its Enter would be withheld and the paste stranded. It waits for idle.
    const handOffEligible = !exclusiveTurn && (!this.requestContextLifecycle || opts?.steer === true) && !!(supportsQueuedInput || opts?.steer || composerQueue)
      && this.backend?.busyHandOffShowsWhole?.(formatted) !== false;
    const handOffAdmissible = async (): Promise<boolean> => (await this.probeBlockingDialog()).state === "clear"
      && await this.hasPositiveDeliveryInput(true)
      && ((!opts?.steer && !composerQueue) || (this.launchTakesSteer() && await this.steerComposerAdmits(false, opts?.steer === true)));
    // #2770: a delivery waiting for idle holds the paste queue, and every message behind it. It stops waiting at once
    // on a cancel, and as soon as the busy pane can take it the way it would have on arrival (a box that reads again, a
    // dialog gone) — rather than for the end of whatever keeps the pane moving (2026-10-27: 11 minutes).
    let handOffCheckedAt = -Infinity;
    // #5068: the wire actually written (a human receipt's prepared wire) turned out too long for a busy hand-off: this
    // delivery waits for idle from then on, and the wait never reselects the busy route.
    let handOffWireTooLong = false;
    const waitStop = async (): Promise<boolean> => {
      if (cancelled()) return true;
      if (!handOffEligible || handOffWireTooLong || !gateWindowId || performance.now() - handOffCheckedAt < HANDOFF_RECHECK_MS) return false;
      handOffCheckedAt = performance.now();
      return (await this.paneReadinessForDelivery(gateWindowId)) === "busy" && await handOffAdmissible() && !cancelled();
    };
    if (gateWindowId && this.controlClient) readiness = await this.paneReadinessForDelivery(gateWindowId);
    if (readiness !== "ready") {
      if (status) this.emit("message_queued", status);
      // Only a pane that is busy AND verifiably free of a blocking dialog may
      // be handed to the native input queue or steered — those paths paste and
      // press Enter at once. A dialog painted a moment ago is still "busy" to
      // the silence gate, so the probe is mandatory here; "dialog"/"unknown"
      // fall through to the wait.
      // #2676: an ordinary message goes into a mode-switched composer (kiro TUI) mid-turn too, on a launch whose busy
      // composer AgEnD drives, by the steer path's own gates and proof — when its box can show it is this paste.
      const canHandOff = handOffEligible && readiness === "busy" && await handOffAdmissible();
      if (canHandOff) {
        // Native queue (codex), or an explicit /steer: hand the complete
        // paste+Enter transaction to the busy CLI now. For steer this is the
        // point — the user asked to interject, and the transaction's
        // visibility check + idle-gated fallback catch TUIs that swallow
        // busy input (see steerMessage).
        handingOffToNativeQueue = true;
        this.logger.debug(
          opts?.steer ? "CLI busy — steering into the running turn"
            : composerQueue ? "CLI busy — typing message into the busy composer"
            : "CLI busy — handing message to backend-native input queue",
        );
      } else {
        this.logger.debug("CLI busy — queuing message until idle");
        const becameIdle = await this.waitForPaneReadyForDelivery(gateWindowId as string, undefined, waitStop);
        if (cancelled()) return false;
        if (becameIdle === "stopped") {
          handingOffToNativeQueue = true;
          this.logger.info("The busy CLI can take this delivery now — handing it off instead of waiting for idle (#2770)");
        } else if (!becameIdle) {
          // The pane never freed up. Report the failure instead of pasting into a
          // wedged CLI (where the text would sit unsubmitted and the next message
          // would land on top of it) — and instead of holding the queue silently.
          this.logger[verdict.durableAttempt ? "warn" : "error"](verdict.durableAttempt
            ? "Pane still busy after the idle wait — durable delivery remains retryable"
            : "Pane still busy after the idle wait — reporting delivery failure");
          return this.failDelivery(verdict, status, "readiness", "timeout-before-write");
        }
      }
    }

    // F3 (#kiro-enter-drop): an earlier delivery's Enter may have been dropped,
    // leaving that message in the input row. Pasting on top would submit both as
    // one. Submit the stranded text first (a bare Enter — a no-op on an empty
    // prompt, verified live), then wait for the prompt to come back before our
    // own paste. The wait happens OUTSIDE the pane lock like every other wait.
    if (windowId && this.controlClient && !handingOffToNativeQueue) {
      // Only a positively verified clear input row ("idle") lets the paste
      // proceed. After "submitted" (the stranded text's turn is running) or
      // "busy" (the pane changed under us, or could not be read) the prompt
      // must come back AND the check runs again — the stranded text may still
      // be there. "failed" (the Enter could not be sent) fails the delivery:
      // pasting now would submit both messages as one.
      const inputDeadline = Date.now() + 30 * 60_000;
      let submissions = 0;
      let unavailableProbes = 0;
      for (;;) {
        if (cancelled()) return false;
        if (Date.now() >= inputDeadline) {
          this.logger.error("Input row stayed unavailable until the delivery deadline");
          return this.failDelivery(verdict, status, "stranded-input", "input-not-clear-timeout");
        }
        // Only actual recovery Enters spend the submission budget. A live pane's
        // unreadable/changing composer may need time, not three synchronous probes.
        const stranded = await this.submitStrandedInputIfAny(windowId, submissions < STRANDED_INPUT_MAX_ROUNDS);
        if (cancelled()) return false;
        if (stranded === "idle") break;
        if (stranded === "exhausted") {
          this.logger.error({ submissions }, "Input row still not clear after the stranded-text recovery budget — reporting delivery failure");
          return this.failDelivery(verdict, status, "stranded-input", "retry-budget-exhausted");
        }
        if (stranded === "failed") {
          this.logger.error({ submissions }, "Could not submit the stranded text — reporting delivery failure");
          return this.failDelivery(verdict, status, "stranded-input", "enter-failed");
        }
        if (stranded === "submitted") submissions++;
        // Only the proven empty unknown-footer candidate needs the timed
        // fallback. Preserve the existing bounded refusal for other unsafe
        // input (including a stranded draft whose footer cannot be proved).
        if (stranded === "busy" && this.footerFallbackPaneKey === null && ++unavailableProbes >= STRANDED_INPUT_MAX_ROUNDS) {
          return this.failDelivery(verdict, status, "stranded-input", "input-not-clear");
        }
        const readyAgain = await this.waitForPaneReadyForDelivery(windowId, inputDeadline - Date.now());
        if (cancelled()) return false;
        if (!readyAgain) {
          this.logger.error("Pane never returned to its prompt after checking stranded input — reporting delivery failure");
          return this.failDelivery(verdict, status, "stranded-input", "prompt-timeout");
        }
        // After startup, the general idle gate can pass while the stricter input
        // proof is still collecting a stable composer. Yield before re-reading it.
        if (stranded === "busy") await new Promise(resolve => setTimeout(resolve, BOTTOM_READY_POLL_MS));
      }
    }

    // Everything above is *waiting*; everything below owns the write lock.
    // Long idle/dialog waits stay outside because the runtime dismisser may be
    // what makes progress. The one under-lock wait below is explicitly passive:
    // it clears by itself and closes a repaint race immediately before paste.
    let hubContactCurrent: (() => boolean) | undefined;
    for (let round = 0; ; round++) {
      const outcome = await this.paneWriteLock.run(async (): Promise<boolean | "dialog" | "spawn-started" | "request-context-held" | "handoff-wire-too-long" | KiroPendingDelivery> => {
        if (cancelled()) return false;
        if (this.requestContextAdmission && !this.requestContextAdmission.available(continuation) && !verdict.paneWriteStarted && !verdict.durableBeginCommitted) return "request-context-held";
        // A spawn that started after the settle wait above invalidates the
        // window id and every readiness verdict since: the pane about to be
        // written may already belong to a replacement process. The same holds
        // when the settle wait itself timed out (!settledClean) or a spawn is
        // running right now — none of those is settled evidence. Never wait
        // here (startup dismissal needs this lock) — back out and redo the
        // delivery from the top, where the settle wait runs again outside it.
        if (!settledClean || settleGeneration !== this.spawnGeneration || this.spawning) return "spawn-started";
        if (this.refuseBlockedDelivery(verdict, status, formatted)) return false;
        // The Fleet arms the in-memory restriction immediately and confirms its
        // durable write before this pane's final readiness check and first paste.
        if (opts?.hubContactAdmission && !hubContactCurrent) {
          try { hubContactCurrent = await opts.hubContactAdmission(); }
          catch { return this.failDelivery(verdict, status, "hub-contact", "persistence-unconfirmed"); }
        }
        if (hubContactCurrent && !hubContactCurrent()) return this.failDelivery(verdict, status, "hub-contact", "stale");
        // A passive startup phase may paint after the outer readiness probe.
        // It clears without input, so waiting under the pane lock cannot starve
        // a dialog dismisser and closes the final clear→paste TOCTOU window.
        if (!(await this.waitForInputTransientToClear("pre-write"))) {
          return this.failDelivery(verdict, status, "pre-write", "input-transient-timeout");
        }
        // TOCTOU: the probes above ran outside this lock, and the CLI repaints
        // whenever it likes — a resume prompt can be painted between "clear" and
        // this critical section. Re-probe here, right before the write; a
        // dialog or an unreadable pane means "not now", never "paste anyway".
        if (this.deliveryBlockingDialogs().length > 0) {
          const probe = await this.probeBlockingDialog();
          if (probe.state !== "clear") return "dialog";
        }
        if (!(await this.hasPositiveDeliveryInput(handingOffToNativeQueue))) return "dialog";
        // #1405: a launch that no longer takes a steer is not the one the gate saw — redo from the top (bounded), where
        // the gate sends it down the idle path. The composer can also have changed mode since (the user's Ctrl+S), or
        // the turn ended.
        if (handingOffToNativeQueue && (opts?.steer || composerQueue) && !this.launchTakesSteer()) return "spawn-started";
        if (handingOffToNativeQueue && (opts?.steer || composerQueue) && !(await this.steerComposerAdmits(true, opts?.steer === true))) return "dialog";
        // #829: a CLI that restores a cancelled prompt into its input box would
        // have this message pasted onto it and both submitted as one. Clear it
        // first, or do not write at all. From here every await is fenced: a
        // cancel, stop, freeze or spawn ends this attempt unwritten.
        // The CLI process is its spawn generation; a recovered window id is the
        // same process, a pause/stop/respawn is not (launchFenceEpoch moves even
        // when a failed pause resumes the monitors).
        const writeCurrent = () => !cancelled()
          && (hubContactCurrent?.() ?? true)
          && (!this.requestContextAdmission || admissionCurrent() && (this.requestContextAdmission.available(continuation) || !!verdict.paneWriteStarted || !!verdict.durableBeginCommitted))
          && !this.claudeSessionIssue() && !this.staleAuthIssue()
          && !this.deliveryWritesStopping
          && !this.runtimeMonitorsFrozen
          && !this.spawning
          && settleGeneration === this.spawnGeneration
          && settleFence === this.launchFenceEpoch;
        const stale = () => this.requestContextAdmission && !this.requestContextAdmission.available(continuation) && !verdict.paneWriteStarted && !verdict.durableBeginCommitted
          ? "request-context-held" as const : this.spawning || settleGeneration !== this.spawnGeneration ? "spawn-started" as const : false;
        const residue = await this.clearRestoredInputDraft(handingOffToNativeQueue, writeCurrent);
        if (residue === "stale") return stale();
        if (residue !== "clear") return this.failDelivery(verdict, status, "input-residue", residue);
        let newlyBound: RequestContextTurnSnapshot | null = null;
        const written = await this.writeMessageToPane(
          formatted,
          windowId,
          handingOffToNativeQueue,
          status,
          opts?.submissionId,
          verdict,
          opts?.durableAttempt,
          opts?.steer === true,
          writeCurrent,
          opts?.humanVerificationId,
          // M-3660: written into an idle pane, so whatever Hub answer turn ran is over; a Hub question begins its own.
          (wireText) => {
            if (cancelled()) throw new Error("Delivery continuation is no longer current");
            const receiptId = opts?.humanMeta?.verification_id ?? opts?.humanVerificationId;
            const inputId = opts?.requestContextInputId ?? (receiptId ? `human:${receiptId}` : opts?.durableAttempt
              ? `delivery:${opts.durableAttempt.deliveryId}:${opts.durableAttempt.attemptNo}` : null);
            const prior = this.requestContextTurnSnapshot();
            this.bindRequestContextWrite(inputId, wireText, handingOffToNativeQueue, opts?.requestContextRecovery);
            const after = this.requestContextTurnSnapshot();
            if (after && after !== prior) newlyBound = after;
            if(after && inputId && (/^human:hmsg-/.test(inputId)||/^delivery:/.test(inputId))){
              verdict.pendingReply=this.requestContextPendingReplies.stage(after,inputId,deliveryContentDigest(wireText),()=>this.requestContextTurnCurrent(after));
              const humanId=opts?.humanMeta?.human_receipt_id;
              if(humanId && verdict.pendingReply)this.requestContextHumanReplies.set(humanId,{pending:verdict.pendingReply,accepted:false});
            }
            if (!handingOffToNativeQueue && !opts?.hubReplyRecovery) this.hubAnswerTurnBegins(opts?.hubQuestion, opts?.hubContactLimit !== false, opts?.hubAnswerOnly);
            opts?.beforePaneWrite?.();
          },
          opts?.lookBeforePaneWrite,
          opts?.humanMeta,
          !!opts?.hubReplyRecovery,
        );
        if (written === false && newlyBound && this.nativePaneLifecycle?.lastInputWasNotSent?.()) {
          const owner = this.requestContextOwner();
          if (owner && this.requestContextLifecycle!.turns.ended(newlyBound, owner)) this.requestContextWrite = undefined;
        }
        // #1690: still under the lock — whatever waits on it next must already see what this write started.
        if (verdict.paneWriteStarted) opts?.onPaneWritten?.();
        // The hand-off's last capture had no box: nothing was begun or written — wait for readiness, then try again.
        if (written === "handoff-box-unread") return "dialog";
        // #5068: the prepared wire is one the CLI would collapse — nothing written: wait for idle, never the busy route.
        if (written === "handoff-wire-too-long") return written;
        // M-2267: the pane is in a tmux mode: nothing written — wait for readiness (it holds while the mode lasts), retry.
        if (written === "pane-in-mode") return "dialog";
        // A publication fence before input keeps this attempt at its producer; never turn the wait into failure.
        if (written === false && this.requestContextAdmission && !this.requestContextAdmission.available(continuation) && !verdict.paneWriteStarted && !verdict.durableBeginCommitted) return "request-context-held";
        // Fenced before its first write: not attempted — redo after a spawn, else drop without a ❌.
        return written === false && verdict.fenced ? stale() : written;
      });
      if (outcome === "handoff-wire-too-long") {
        handOffWireTooLong = true;
        handingOffToNativeQueue = false;
        this.logger.info("The delivery's final text is too long for the busy CLI's queue — waiting for idle (#5068)");
        const idle = gateWindowId ? await this.waitForPaneReadyForDelivery(gateWindowId, undefined, waitStop) : false;
        if (cancelled()) return false;
        if (idle !== true) return this.failDelivery(verdict, status, "readiness", "timeout-before-write");
        round--; continue; // nothing was written: the round is not used up
      }
      if (outcome === "request-context-held") {
        if (!this.requestContextAdmission || !await waitAdmission()) return false;
        round--; continue; // Waiting on admission consumes neither a dialog retry nor any input intent.
      }
      if (outcome === "spawn-started") {
        // The pane changed under this delivery: its queued paste must not land
        // in the replacement process's first screen. Redo the whole delivery
        // (fresh window id, fresh probes) — bounded, so spawn churn ends in an
        // honest failure rather than a message that never lands.
        const retries = (opts?.spawnRetry ?? 0) + 1;
        if (retries > DELIVERY_SPAWN_RACE_MAX_ROUNDS) {
          this.logger.error({ rounds: retries }, "A spawn kept starting before the pane write — reporting delivery failure");
          return this.failDelivery(verdict, status);
        }
        return this.deliverMessage(formatted, status, { ...opts, spawnRetry: retries });
      }
      if (typeof outcome === "object") {
        return this.observeKiroSubmission(formatted, outcome, status, verdict, cancelled);
      }
      if (outcome !== "dialog") return outcome;
      // Wait OUTSIDE the lock (holding it would starve the runtime dismisser),
      // then try the write again — bounded, so a dialog nobody answers ends in
      // an honest failure rather than a message that never lands.
      if (round + 1 >= LATE_DIALOG_WRITE_ROUNDS) {
        this.logger.error({ rounds: round + 1 }, "A dialog kept appearing before the pane write — reporting delivery failure");
        return this.failDelivery(verdict, status, "pre-write", "dialog-or-input-not-ready");
      }
      this.logger.info("Dialog or input transition appeared before the pane write — waiting for readiness");
      const clear = gateWindowId ? await this.waitForPaneReadyForDelivery(gateWindowId, undefined, waitStop) : false;
      if (cancelled()) return false;
      if (clear === "stopped") { handingOffToNativeQueue = true; continue; }
      if (!clear) {
        return this.failDelivery(verdict, status, "pre-write", "readiness-timeout");
      }
    }
  }


  /**
   * The runtime dialogs that hold delivery while on screen (`blocksDelivery`
   * or `holdOnly`). One canonical list and order, shared by the delivery gate
   * and the runtime scanner, so both observers agree on which dialog they see.
   * Startup-only patterns are deliberately excluded: several of them are loose
   * on purpose ("I trust", "Yes, continue") and would match ordinary prose.
   */
  private deliveryBlockingDialogs(): RuntimeDialog[] {
    return this.runtimeDialogs().filter(d => d.blocksDelivery || d.holdOnly);
  }

  /**
   * The backend's runtime dialogs, then #1691's catch-all for a prompt none of them knows (last: known ones win). The
   * catch-all is listed only while such a prompt is active: otherwise it could match nothing, and a backend with no
   * dialogs keeps its empty list (its delivery path skips the dialog probe, as before).
   */
  private runtimeDialogs(): RuntimeDialog[] {
    const dialogs = this.backend?.getRuntimeDialogs?.() ?? [];
    return this.unrecognisedPromptCurrent()?.active ? [...dialogs, this.unrecognisedPromptDialog] : dialogs;
  }

  /**
   * #1691: is the pane at the CLI's own idle composer? Then whatever looks like a prompt above it is transcript output
   * (an agent's numbered list, a quoted "[y/n]"), not a prompt. The backend's own reading, most specific first.
   */
  private cliComposerShowing(pane: string, shape: PromptShape): boolean {
    const backend = this.backend;
    if (!backend) return false;
    if (backend.readInputRow) return backend.readInputRow(pane) !== null;
    // muse: its live input box — null when the bottom of the screen is not its layout (#829), e.g. a selection menu.
    if (backend.inputDraft) return backend.inputDraft(pane) !== null;
    if (backend.isDeliveryInputReadyPane) return backend.isDeliveryInputReadyPane(pane);
    const bottom = backend.getBottomReadyPattern?.();
    if (bottom) { bottom.lastIndex = 0; return bottom.test(pane); }
    // No reader of its own (opencode, grok, …): its ready chrome BELOW the prompt rows — a status bar or prompt hint drawn
    // under its input box (opencode's "ctrl+p commands"), which a prompt shown in place of the input has nothing of. Not
    // the whole pane (a reply quoting "ctrl+p commands" higher up), and never the prompt's own rows: a ready pattern that
    // is just a cursor glyph would otherwise read the menu's own "❯ 1." as the CLI's prompt (#1695 r2).
    const rows = pane.replace(/\r/g, "").split("\n").map(r => r.trimEnd());
    const lastOwn = (shape.block.split("\n").at(-1) ?? "").trim();
    let end = -1;
    for (let i = rows.length - 1; i >= 0; i--) if (rows[i]!.trim() === lastOwn) { end = i; break; }
    if (end < 0) return false;
    const below = rows.slice(end + 1).filter(r => r.trim() !== "").slice(0, COMPOSER_TAIL_ROWS).join("\n");
    const ready = backend.getReadyPattern();
    ready.lastIndex = 0;
    return below !== "" && ready.test(below);
  }

  /**
   * #1691: the prompt shape this pane shows, when nothing else explains it (no known dialog, login, idle composer, and
   * the CLI is not showing its busy indicator).
   */
  private unrecognisedPromptCandidate(pane: string): PromptShape | null {
    const shape = unrecognisedPromptShape(pane);
    if (!shape) return null;
    const busy = this.backend?.getBusyPattern?.() ?? null;
    if (busy) { busy.lastIndex = 0; if (busy.test(pane)) return null; }
    if ((this.backend?.getRuntimeDialogs?.() ?? []).some(dialog => Daemon.dialogMatches(dialog, pane))) return null;
    if (LOGIN_FLOWS[this.config.backend ?? "claude-code"]?.loginScreenActive?.(pane)) return null;
    if (this.cliComposerShowing(pane, shape)) return null;
    return shape;
  }

  /**
   * #1691, from each runtime scan: the same unexplained prompt block unchanged for UNRECOGNISED_PROMPT_STABLE_MS
   * becomes active (held, awaiting_input, reported once by trackDialogParked). Any other screen ends it. A turn keeps
   * changing the pane (spinner, timer, streamed text), so its clock never completes mid-turn.
   */
  private trackUnrecognisedPrompt(pane: string, mono: number, outputMoved: boolean): void {
    if (mono < this.unrecognisedPromptReadAt) return;
    this.unrecognisedPromptReadAt = mono;
    const shape = this.unrecognisedPromptCandidate(pane);
    if (!shape) { this.unrecognisedPrompt = null; return; }
    const screen = Daemon.stableScreen(pane);
    const owner = this.interactionOwner();
    const current = this.unrecognisedPromptCurrent();
    // Restart the minute on any change: another prompt, motion anywhere on the screen, output that arrived while this
    // capture was taken, or evidence from another launch (#1695 review).
    if (!current || current.block !== shape.block || current.screen !== screen || outputMoved) {
      this.unrecognisedPrompt = { block: shape.block, shape, since: mono, active: false, reportedElsewhere: false, screen, owner };
      return;
    }
    if (!current.active && mono - current.since >= UNRECOGNISED_PROMPT_STABLE_MS) {
      current.active = true;
      // A [y/n] the interactive-prompt detector knows was already told (interactive_prompt, after 10 s): held and
      // awaiting input from here on, but not reported a second time.
      current.reportedElsewhere = shape.kind === "yes-no" && this.interactivePromptDetector.match(pane) !== null;
      this.logger.warn({ shape: shape.kind, options: shape.options, question: shape.question, unchangedForMs: Math.round(mono - current.since) },
        "CLI is waiting on a prompt AgEnD does not recognise — holding deliveries, reporting for a human (capture this pane for the per-version audit, ffb8104e)");
    }
  }

  /** #1691: the tracked evidence, if it still belongs to this launch (else it is dropped). */
  private unrecognisedPromptCurrent(): NonNullable<Daemon["unrecognisedPrompt"]> | null {
    const current = this.unrecognisedPrompt;
    if (current && (this.runtimeMonitorsFrozen || !sameInteractionOwner(current.owner, this.interactionOwner()))) {
      this.unrecognisedPrompt = null;
      return null;
    }
    return current;
  }

  /**
   * #1691: the catch-all's predicate — the tracked prompt is active and this pane still shows exactly it (any reader:
   * the scan, a probe, an interaction re-capture). Ending the evidence on a read without it is noteFreshPaneRead's.
   */
  private unrecognisedPromptActive(pane: string): boolean {
    const current = this.unrecognisedPromptCurrent();
    return !!current?.active && this.unrecognisedPromptCandidate(pane)?.block === current.block && Daemon.stableScreen(pane) === current.screen;
  }

  /**
   * #1691: a fresh pane read outside the scan (a delivery probe, an accepted state re-capture), taken at `mono`. When it
   * no longer shows exactly the tracked prompt, the evidence ends — counting or active, so a return needs a fresh minute
   * (#1695 r2). When it does, it is the newest confirmation. Either way only a read newer than the newest read that
   * decided the evidence counts: an older one, finishing late, says nothing about now (#1695 r3, r4).
   */
  private noteFreshPaneRead(pane: string, mono: number): void {
    if (mono < this.unrecognisedPromptReadAt) return;
    // Advanced even with nothing tracked: a scan whose capture is older must not start evidence this read contradicts
    // (#1695 r5).
    this.unrecognisedPromptReadAt = mono;
    const current = this.unrecognisedPromptCurrent();
    if (!current) return;
    if (this.unrecognisedPromptCandidate(pane)?.block === current.block && Daemon.stableScreen(pane) === current.screen) return;
    this.unrecognisedPrompt = null;
  }

  /** #1691: the screen as the stability clock compares it (trailing blanks are not motion). */
  private static stableScreen(pane: string): string {
    return pane.replace(/\r/g, "").split("\n").map(r => r.trimEnd()).join("\n").trimEnd();
  }

  /** Passive input-unavailable phases relevant to the current spawn only. */
  private guardedInputTransients(): InputUnavailableTransient[] {
    if (this.inputTransientGuardGeneration === null
      || this.inputTransientGuardGeneration !== this.spawnGeneration) return [];
    if (this.inputTransientRetiredAttempt === this.launchAttempt) return [];
    return this.backend?.getInputUnavailableTransients?.() ?? [];
  }

  /** Stop honouring passive transients for the current spawn. */
  private retireInputTransients(reason: string): void {
    if (this.inputTransientRetiredAttempt === this.launchAttempt) return;
    this.inputTransientRetiredAttempt = this.launchAttempt;
    this.logger.debug({ reason, generation: this.spawnGeneration, attempt: this.launchAttempt }, "Startup input transient retired for this launch");
  }

  /** Match a passive transient against the current interactive screen. */
  private inputTransientInPane(pane: string): InputUnavailableTransient | null {
    const transients = this.guardedInputTransients();
    if (transients.length === 0) return null;
    for (const transient of transients) {
      // `pattern` is only a cheap pre-filter. `isActive` is deliberately the
      // authority because users and agents routinely quote diagnostic text.
      transient.pattern.lastIndex = 0;
      if (!transient.pattern.test(pane)) continue;
      if (transient.isActive(pane)) {
        this.inputTransientSeenAttempt = this.launchAttempt;
        return transient;
      }
    }
    // The phase is over once it has been seen to end; from then on the same
    // screen is a quote. A settled-looking pane before that proves nothing:
    // codex 0.154 painted the prompt and footer first and "Resuming session…"
    // a moment later — the reason this guard outlives the startup scan.
    if (this.inputTransientSeenAttempt === this.launchAttempt) this.retireInputTransients("transient ended");
    return null;
  }

  /** Capture failure is unknown, never evidence that input is available. */
  /**
   * The budget for waiting out a passive transient, measured in progress rather
   * than in wall clock.
   *
   * `observe(pane)` answers "may I keep waiting?". The stall timer restarts
   * every time the pane text changes, so a resume that is still painting never
   * runs out; a screen that has not changed for INPUT_TRANSIENT_STALL_MS, or a
   * transient that outlives the ceiling, does. Both ends stay bounded — the
   * point of #826 was never that the wait should be unlimited, it was that a
   * flat 30s could not tell "slow" from "stuck".
   */
  private transientProgressBudget(overallDeadline: number): { observe(pane: string): boolean; stalled: boolean } {
    const ceiling = Math.min(overallDeadline, Date.now() + INPUT_TRANSIENT_WAIT_MS);
    let lastPane: string | null = null;
    let stallDeadline = 0;
    const budget = {
      stalled: false,
      observe(pane: string): boolean {
        const now = Date.now();
        if (pane !== lastPane) {
          lastPane = pane;
          stallDeadline = now + INPUT_TRANSIENT_STALL_MS;
        }
        if (now >= ceiling) return false;
        budget.stalled = now >= stallDeadline;
        return !budget.stalled;
      },
    };
    return budget;
  }

  private async probeInputTransient(): Promise<
    | { state: "active"; transient: InputUnavailableTransient; pane: string }
    | { state: "clear" }
    | { state: "unknown" }
  > {
    // A retired transient still leaves the startup guard armed: an unreadable
    // pane keeps answering "unknown", so it stalls out on the same budget
    // instead of letting a delivery poll a dark pane for ever.
    const armed = this.inputTransientGuardGeneration !== null && this.inputTransientGuardGeneration === this.spawnGeneration
      && (this.backend?.getInputUnavailableTransients?.().length ?? 0) > 0;
    if (!armed || !this.tmux) return { state: "clear" };
    try {
      const pane = await this.tmux.capturePane();
      const transient = this.inputTransientInPane(pane);
      // The pane text comes back with the verdict: a transient that is still
      // repainting is still working, and that is the only thing separating a
      // slow resume from a wedged one.
      if (transient) this.resetFooterFallback();
      return transient ? { state: "active", transient, pane } : { state: "clear" };
    } catch (err) {
      this.logger.debug({ err }, "capture-pane failed during the input-transient probe — pane state unknown");
      this.resetFooterFallback();
      return { state: "unknown" };
    }
  }

  /**
   * Wait under the pane lock for a passive transient to disappear. Unlike a
   * dialog, this state clears by itself, so the wait cannot starve a keypress
   * dismisser. Stop or a replacement spawn invalidates the captured identity.
   */
  private async waitForInputTransientToClear(phase: string, timeoutMs = INPUT_TRANSIENT_WAIT_MS): Promise<boolean> {
    const generation = this.inputTransientGuardGeneration;
    if (generation === null || generation !== this.spawnGeneration) return true;

    // Same progress rule as the outer readiness wait, for the same reason: this
    // runs under the pane write lock, so a flat cap here turned a resume that
    // repainted one second too late into a discarded message. Holding the lock
    // while the pane is still painting costs nothing — every other writer is
    // waiting on the same screen.
    const budget = this.transientProgressBudget(Date.now() + timeoutMs);
    let observedDescription: string | null = null;
    for (;;) {
      if (this.inputTransientGuardGeneration !== generation || this.spawnGeneration !== generation) {
        this.logger.warn({ phase, generation }, "Spawn changed while waiting for input availability — refusing to send Enter into the replacement pane");
        return false;
      }
      const probe = await this.probeInputTransient();
      if (this.inputTransientGuardGeneration !== generation || this.spawnGeneration !== generation) {
        this.logger.warn({ phase, generation }, "Spawn changed during the input-availability probe — refusing to send Enter into the replacement pane");
        return false;
      }
      if (probe.state === "clear") {
        // Re-arm the first-delivery delay when a transient was actually observed
        // and then cleared, but ONLY from the pre-write phase. That phase runs
        // before consume() in writeMessageToPane, so the re-arm benefits the
        // current delivery's paste settle. Enter-path callers (initial-submit,
        // retries) run after consume() — re-arming there would leave the flag
        // for the NEXT unrelated delivery, which must not be slowed.
        if (observedDescription !== null && phase === "pre-write") {
          this.firstDeliveryDelay.recordReady();
        }
        return true;
      }
      if (probe.state === "active" && observedDescription !== probe.transient.description) {
        observedDescription = probe.transient.description;
        this.logger.info({ phase, transient: probe.transient.description, generation },
          "CLI is still completing startup — waiting before sending Enter");
      }
      // "unknown" (capture-pane failed) has to consume the budget too, or an
      // unreadable pane would loop forever now that the flat deadline is gone.
      // It never "changes", so it stalls out on the same rule.
      if (!budget.observe(probe.state === "active" ? probe.pane : "\u0000unreadable")) {
        this.logger.error({
          phase, generation, transient: observedDescription,
          stalledForMs: budget.stalled ? INPUT_TRANSIENT_STALL_MS : undefined,
          ceilingMs: timeoutMs,
        }, "CLI input stayed unavailable — refusing to send Enter");
        // A screen that did not change for the whole stall window is not a
        // load in progress. This delivery still fails, but the same screen
        // (possibly a quote) must not fail every later one too.
        if (budget.stalled && observedDescription !== null) this.retireInputTransients("transient stalled");
        return false;
      }
      await new Promise(r => setTimeout(r, INPUT_TRANSIENT_POLL_MS));
    }
  }

  private static dialogKey(dialog: RuntimeDialog): string {
    return `${dialog.pattern.source}/${dialog.pattern.flags}`;
  }

  /** A dialog counts only when it is the CURRENT interactive region, if the backend can tell; else by pattern. */
  private static dialogMatches(dialog: RuntimeDialog, pane: string): boolean {
    dialog.pattern.lastIndex = 0;
    return dialog.isActive ? dialog.isActive(pane) : dialog.pattern.test(pane);
  }

  /** Refresh the separate stdin-blocked observation from one pane capture. */
  private updateInputBlockedState(pane: string, dialogs = this.runtimeDialogs()): RuntimeDialog | null {
    const active = dialogs.find(dialog => dialog.inputBlocked && Daemon.dialogMatches(dialog, pane)) ?? null;
    const nextKey = active ? Daemon.dialogKey(active) : null;
    if (nextKey !== this.inputBlockedDialogKey) {
      this.inputBlockedDialogKey = nextKey;
      this.emit("input_blocked", {
        name: this.name,
        blocked: active !== null,
        description: active?.description,
      });
    }
    if (!active && this.autoResolvedDialogGeneration === this.spawnGeneration) {
      // The old screen is gone.  A later dangerous command in the same spawn
      // must get its own one-shot answer.
      this.autoResolvedDialogKey = null;
      this.autoResolvedDialogGeneration = 0;
    }
    // A retrySafe dialog that is gone and comes back (Claude's idle cold-resume timer) is a new episode: a fresh budget.
    if (!active) this.retrySafeSends = null;
    return active;
  }

  private hasAutoDialogClaim(dialog: RuntimeDialog): boolean {
    const key = dialog.autoResolutionKey;
    if (!key) return false;
    if (dialog.oncePerLaunch) {
      const claims = this.launchDialogClaims;
      return claims !== null && claims.spawn === this.spawnGeneration && claims.attempt === this.launchAttempt
        && claims.keys.has(key);
    }
    return this.autoResolvedDialogGeneration === this.spawnGeneration && this.autoResolvedDialogKey === key;
  }

  /**
   * RuntimeDialog.retrySafe: may the claimed answer to this dialog — still on screen — be sent again now? Only for a
   * dialog that declares its keys safe to repeat, within its send budget, and once `afterMs` has passed since the last
   * send to it in this spawn.
   */
  private retrySafeDue(dialog: RuntimeDialog): boolean {
    const retry = dialog.retrySafe, key = dialog.autoResolutionKey;
    if (!retry || !key || dialog.oncePerLaunch || !dialog.verifyAfterKeys) return false;
    const sends = this.retrySafeSends;
    if (!sends || sends.key !== key || sends.spawn !== this.spawnGeneration) return false;  // no send of ours to repeat
    return sends.count < retry.max && performance.now() - sends.lastMono >= retry.afterMs;
  }

  /**
   * RuntimeDialog.retrySafe: a send to this dialog is on record in this spawn and the next one is not due (its budget
   * is spent, or `afterMs` has not passed). Holds even when the one-shot claim was released — a failed or uncertain key
   * ACK releases it — so the budget can never be bypassed (#3589 review).
   */
  private retrySafeHeld(dialog: RuntimeDialog): boolean {
    const key = dialog.autoResolutionKey, sends = this.retrySafeSends;
    if (!dialog.retrySafe || !key || !sends || sends.key !== key || sends.spawn !== this.spawnGeneration) return false;
    return !this.retrySafeDue(dialog);
  }

  /** Count one send of a retrySafe dialog's keys (the first one included). */
  private noteRetrySafeSend(dialog: RuntimeDialog): void {
    const key = dialog.autoResolutionKey;
    if (!dialog.retrySafe || !key) return;
    const sends = this.retrySafeSends;
    const same = sends !== null && sends.key === key && sends.spawn === this.spawnGeneration;
    this.retrySafeSends = { key, spawn: this.spawnGeneration, count: (same ? sends!.count : 0) + 1, lastMono: performance.now() };
  }

  private claimAutoDialog(dialog: RuntimeDialog): void {
    const key = dialog.autoResolutionKey;
    if (!key) return;
    if (dialog.oncePerLaunch) {
      if (!this.launchDialogClaims || this.launchDialogClaims.spawn !== this.spawnGeneration
        || this.launchDialogClaims.attempt !== this.launchAttempt) {
        this.launchDialogClaims = { spawn: this.spawnGeneration, attempt: this.launchAttempt, keys: new Set() };
      }
      this.launchDialogClaims.keys.add(key);
      return;
    }
    this.autoResolvedDialogGeneration = this.spawnGeneration;
    this.autoResolvedDialogKey = key;
  }

  /** Whether a runtime prompt currently owns the pane's stdin. */
  public isInputBlocked(): boolean {
    return this.inputBlockedDialogKey !== null;
  }

  /**
   * Tri-state liveness. tmux's own isWindowAlive folds every query failure
   * into `false`, so a transient tmux hiccup would read as "the CLI died" —
   * and callers that clear the session on death must not act on that.
   * getPaneStatus returns null on a failed/ambiguous query and a definite
   * `{alive:false}` for a dead pane; only the latter is evidence.
   */
  private async paneLiveness(): Promise<"alive" | "dead" | "unknown"> {
    if (!this.tmux) return "unknown";
    const tmux = this.tmux as { getPaneStatus?: () => Promise<{ alive: boolean } | null>; isWindowAlive: () => Promise<boolean> };
    if (typeof tmux.getPaneStatus === "function") {
      try {
        const status = await tmux.getPaneStatus();
        if (status === null) return "unknown";
        return status.alive ? "alive" : "dead";
      } catch { return "unknown"; }
    }
    try { return (await tmux.isWindowAlive()) ? "alive" : "dead"; } catch { return "unknown"; }
  }

  /**
   * Capture the pane and classify it. "unknown" (capture failed) is a distinct
   * outcome on purpose: the resume dialog is silent, so silence cannot vouch
   * for the pane, and treating an unreadable pane as clear is exactly the
   * fail-open that answers a dialog with its default. Callers retry unknown
   * within a bound and then fail loudly.
   */
  private async probeBlockingDialog(): Promise<{ state: "dialog"; dialog: RuntimeDialog } | { state: "clear" } | { state: "unknown" }> {
    if (!this.tmux || !this.backend) return { state: "clear" };
    // #1691: a probe is a fresh read — it may end unrecognised-prompt evidence even when no dialog is listed.
    const tracking = this.unrecognisedPrompt !== null;
    const dialogs = this.deliveryBlockingDialogs();
    // #1690: our own switch is being answered — nothing else types into the pane until it has settled.
    if (this.ownSwitch && dialogs.length > 0) return { state: "dialog", dialog: dialogs[0]! };
    if (dialogs.length === 0 && !tracking) return { state: "clear" };
    const probeMono = performance.now();
    let pane: string;
    try { pane = await this.tmux.capturePane(); } catch (err) {
      this.logger.debug({ err }, "capture-pane failed during the dialog probe — pane state unknown");
      return { state: "unknown" };
    }
    this.noteFreshPaneRead(pane, probeMono);
    for (const dialog of dialogs) {
      if (!Daemon.dialogMatches(dialog, pane)) continue;
      // Same one-shot fence as the scanners: a safety choice already sent in
      // this spawn is not what the screen is waiting on any more — the entry
      // after it (typically a hold) describes it.
      if (dialog.verifyAfterKeys && dialog.autoResolutionKey
        && this.hasAutoDialogClaim(dialog)
        && dialogs.some(other => other !== dialog && Daemon.dialogMatches(other, pane))) continue;
      this.trackDialogParked(dialog, pane);
      this.trackRemoteCard(dialog, pane, probeMono);
      return { state: "dialog", dialog };
    }
    this.trackDialogParked(null);
    this.trackRemoteCard(null, pane, probeMono);
    return { state: "clear" };
  }

  /**
   * Arm the "keep going" nudge for the error occurrence just reported (`pattern` must be the one the lifecycle was
   * handed). The nudge is sent once, `delayMs` from now on the MONOTONIC clock (a wall-clock step changes nothing),
   * and only if the failed turn still owns an empty idle composer — see {@link tickCapacityNudge}.
   * Cosmetic footer redraws are not new work. Returns false when there is nothing to arm.
   */
  armCapacityNudge(pattern: RegExp, delayMs: number): boolean {
    const episode = this.lastErrorEpisode;
    if (!episode || episode.pattern !== pattern) return false;
    if (episode.spawn !== this.spawnGeneration || episode.fence !== this.launchFenceEpoch) return false;
    if (this.isPaused || this.getProcessStatus() === "stopped") return false;
    // Only an occurrence that appeared during this spawn's live session: before the baseline exists, or not beyond it,
    // it is scrollback from a resumed session.
    const baseline = this.nudgeBaselines?.get(episode.key);
    if (baseline === undefined || Daemon.countOccurrences(pattern, episode.pane) <= baseline) return false;
    // And only when the row is the live item, not a quotation or scrollback above a newer turn. (Never a regex
    // lookahead on the counting pattern: whole-pane dedup would max at 1 and miss later hits. See #1215.)
    if (!codexLiveRowMatches(episode.pane, pattern)) return false;
    this.cancelCapacityNudge("the instance has work of its own");
    this.capacityNudge = {
      pane: episode.pane, pattern, spawn: episode.spawn, fence: episode.fence,
      epoch: this.deliveryEpoch, dueAt: performance.now() + delayMs,
      episode,
      promiseTarget: null,
    };
    this.logger.info({ delayMs }, "Model-capacity nudge armed");
    return true;
  }

  /**
   * Consume an exhausted nudge only if its failed turn still owns an empty,
   * idle pane. Unlike arming, this verifies all input/work gates before pause.
   * The returned owner survives pause's own monitor freeze (which advances the
   * launch fence), but never another spawn/launch, cancel, delivery or episode.
   */
  async prepareCapacityNudgePause(): Promise<CapacityNudgePauseGuard | null> {
    const nudge = this.capacityNudge, episode = this.lastErrorEpisode;
    const tmux = this.tmux, attempt = this.launchAttempt, boot = this.bootId;
    this.cancelCapacityNudge("retries exhausted");
    if (!nudge || !episode || nudge.episode !== episode || !tmux) return null;
    const window = tmux.getWindowId?.();
    const current = (): boolean => this.tmux === tmux && tmux.getWindowId?.() === window
      && boot === this.bootId && nudge.spawn === this.spawnGeneration && attempt === this.launchAttempt
      && episode === this.lastErrorEpisode && this.isDeliveryEpochCurrent(nudge.epoch)
      && !this.startupAborted && !this.spawning && !this.isPaused
      && this.getProcessStatus() === "running" && this.instanceState === "idle" && this.pasteQueueDepth === 0;
    const accepts = (pane: string): boolean => this.capacityNudgePaneCurrent(nudge, pane);
    const revalidate = (): Promise<boolean> => this.paneWriteLock.run(async () => {
      if (!current()) return false;
      try {
        const pane = await tmux.capturePane();
        return current() && accepts(pane);
      } catch { return false; }
    });
    // Initial admission must also respect the captured monitor fence. Later
    // revalidation deliberately tolerates only pause's own fence advancement.
    if (nudge.fence !== this.launchFenceEpoch || this.healthCheckPaused || this.runtimeMonitorsFrozen) return null;
    if (!await revalidate() || nudge.fence !== this.launchFenceEpoch || this.healthCheckPaused || this.runtimeMonitorsFrozen) return null;
    return { current, accepts, revalidate };
  }

  /** Drop an armed nudge (the user stopped / paused the instance, or the lifecycle gave up on it). */
  cancelCapacityNudge(reason: string): void {
    const nudge = this.capacityNudge;
    if (!nudge) return;
    this.capacityNudge = null;
    this.logger.info({ reason }, "Model-capacity nudge cancelled");
    this.reportCapacityNudgeCancelled(nudge, reason);
  }

  /** Only a dispatched channel promise needs a later cancellation notice. */
  markCapacityNudgePromised(target: string): void {
    if (this.capacityNudge) this.capacityNudge.promiseTarget = target;
  }

  private reportCapacityNudgeCancelled(nudge: NonNullable<Daemon["capacityNudge"]>, reason: string): void {
    const target = nudge.promiseTarget;
    if (!target) return;
    nudge.promiseTarget = null;
    this.emit("capacity_nudge_cancelled", { name: this.name, reason, target });
  }

  /**
   * A failed turn must still be the last live transcript item, with no new
   * error occurrence, draft, queue, busy status or background work. Codex's
   * own periodic-redraw idle classifier recognises its empty composer/footer;
   * never infer inactivity from byte equality or a cached idle state alone.
   */
  private capacityNudgePaneCurrent(nudge: NonNullable<Daemon["capacityNudge"]>, pane: string): boolean {
    return this.paneAuthoritativelyIdle(pane) && this.backend?.isPeriodicRedrawIdlePane?.(pane) === true
      && !this.backend?.backgroundWorkRunning?.(pane) && codexLiveRowMatches(pane, nudge.pattern)
      && Daemon.countOccurrences(nudge.pattern, pane) === Daemon.countOccurrences(nudge.pattern, nudge.pane);
  }

  /**
   * #2844: a dialog that only paints for a live incident proves the newest such error row on screen is current: its
   * baseline is held below it, so neither a first poll that sees the dialog before any live composer nor the composer
   * after it can take that row for resumed history. Older rows, of any kind, stay history.
   */
  private noteLiveIncidentDialog(dialog: RuntimeDialog, pane: string): void {
    if (!dialog.marksLiveIncident) return;
    const baselines = this.nudgeBaselines ?? new Map<string, number>();
    // Only the row nearest the dialog is the incident; every other kind on screen (an older credits row above a new
    // spend cap) stays history, so the first matching pattern cannot claim the live incident under its own name.
    const rows = (this.backend?.getErrorPatterns?.() ?? []).filter(ep => ep.historyUntilLiveComposer).map(ep => {
      const flags = ep.pattern.flags.includes("g") ? ep.pattern.flags : ep.pattern.flags + "g";
      const matches = [...pane.matchAll(new RegExp(ep.pattern.source, flags))];
      return { key: Daemon.errorPatternKey(ep), count: matches.length, last: matches.at(-1)?.index ?? -1 };
    }).filter(row => row.count > 0);
    const newest = rows.reduce<(typeof rows)[number] | null>((best, row) => !best || row.last > best.last ? row : best, null);
    for (const row of rows) {
      const floor = row === newest ? row.count - 1 : row.count;
      baselines.set(row.key, Math.min(baselines.get(row.key) ?? floor, floor));
    }
    this.nudgeBaselines = baselines;
  }

  /** The first live composer of a spawn fixes what is history (see {@link nudgeBaselines}). */
  private takeNudgeBaselines(pane: string, patterns: ErrorPattern[]): void {
    if (!this.isCodexLivePaneSnapshot(pane)) return;
    const baselines = this.nudgeBaselines ?? new Map<string, number>();
    for (const ep of patterns) {
      if (ep.action !== "nudge_continue" && !ep.historyUntilLiveComposer) continue;
      const key = Daemon.errorPatternKey(ep);
      const count = Daemon.countOccurrences(ep.pattern, pane);
      // History that has scrolled away must not hide the next real occurrence.
      baselines.set(key, Math.min(baselines.get(key) ?? count, count));
    }
    this.nudgeBaselines = baselines;
  }

  private static countOccurrences(pattern: RegExp, pane: string): number {
    const flags = pattern.flags.includes("g") ? pattern.flags : pattern.flags + "g";
    return (pane.match(new RegExp(pattern.source, flags)) || []).length;
  }

  /**
   * One monitor poll's look at an armed nudge. It is CANCELLED — never postponed — when anything about the instance
   * moved: a stop / pause / respawn (spawn generation or monitor epoch), a user cancel (delivery epoch), the pane
   * no longer belonging to the failed turn (new output, a draft, another dialog), the
   * agent working, or a message waiting for delivery. Only when it is due and still untouched is it fired — once — and
   * the injection re-verifies everything under the pane-write lock.
   */
  private tickCapacityNudge(pane: string): void {
    const nudge = this.capacityNudge;
    if (!nudge) return;
    const gone = nudge.spawn !== this.spawnGeneration || nudge.fence !== this.launchFenceEpoch ? "the instance was stopped, paused or respawned"
      : !this.isDeliveryEpochCurrent(nudge.epoch) ? "the user cancelled"
      : nudge.episode !== this.lastErrorEpisode ? "the instance has work of its own"
      : this.isPaused || this.healthCheckPaused || this.getProcessStatus() === "stopped" ? "the instance is not running"
      : this.instanceState === "working" || this.pasteQueueDepth > 0 ? "the instance has work of its own"
      : !this.capacityNudgePaneCurrent(nudge, pane) ? "the failed turn is no longer idle with an empty input"
      : null;
    if (gone) { this.cancelCapacityNudge(gone); return; }
    if (performance.now() < nudge.dueAt) return;
    this.capacityNudge = null;                                    // fired: once per episode
    void this.sendCapacityNudge(nudge).catch(err => {
      this.logger.warn({ err: (err as Error).message }, "Model-capacity nudge failed");
      this.reportCapacityNudgeCancelled(nudge, "the retry could not be submitted");
    });
  }

  private async sendCapacityNudge(nudge: NonNullable<Daemon["capacityNudge"]>): Promise<void> {
    // Everything the nudge was armed under, asked again after EVERY await that precedes a write — inside the paste
    // primitive too (its capture, its paste, its pause, its Enter, its retry): once any of it is false nothing more is
    // written. A message queued behind the lock, or the agent starting a turn, is "work of its own" like at the poll.
    const current = (): boolean => nudge.spawn === this.spawnGeneration && nudge.fence === this.launchFenceEpoch
      && nudge.episode === this.lastErrorEpisode
      && this.isDeliveryEpochCurrent(nudge.epoch) && !this.isPaused && !this.healthCheckPaused
      && !this.startupAborted && this.getProcessStatus() !== "stopped"
      && this.pasteQueueDepth === 0 && this.instanceState !== "working";
    // Exclusive with every delivery: nothing can paste a turn between the verdict below and the nudge.
    let sent = false;
    try {
      await this.paneWriteLock.run(async () => {
        if (!this.tmux) return;
        // ONE capture decides failed-turn ownership and empty/idle input.
        sent = await this.submitSystemPaste(t("inst.codex_capacity_nudge_text"), "capacity-continue", {
          current,
          accept: pane => this.capacityNudgePaneCurrent(nudge, pane),
        });
        this.logger.info({ sent }, "Model-capacity nudge attempted");
      });
    } finally {
      if (!sent) this.reportCapacityNudgeCancelled(nudge, "the retry could not be submitted");
    }
  }

  /** What identifies the request on screen: the backend's own identity when it has one, else the whole screen verbatim. */
  private static screenOf(dialog: RuntimeDialog, pane: string): string {
    return dialog.requestIdentity?.(pane) ?? pane;
  }

  private static answerKey(dialog: RuntimeDialog): string {
    return `${Daemon.dialogKey(dialog)}\0${dialog.description}`;
  }

  /**
   * The episode being counted is over: its count and its report. Its parked clock ends too (`clearParked`) only when the
   * dialog is gone or a different request is positively identified — not on a difference nobody can explain.
   */
  private endDialogEpisode(clearParked = true): void {
    this.dialogAnswers = null;
    this.retireParkedNotice("answer");
    if (clearParked) this.trackDialogParked(null);
  }

  /**
   * A poll that did not complete an answer-and-look (lock busy, keys not sent, nothing to press) breaks "in a row" for
   * this dialog; if the dialog on screen is a DIFFERENT one, the episode being counted belongs to a screen that is gone.
   */
  private breakAnswerStreak(dialog: RuntimeDialog): void {
    if (!this.dialogAnswers) return;
    if (this.dialogAnswers.key === Daemon.answerKey(dialog)) this.dialogAnswers.ignored = 0;
    else this.endDialogEpisode();
  }

  /**
   * One answer of the runtime scanner to a dialog, and whether the SAME dialog (same kind, same content) was still
   * on screen right after it.
   * An answer that took ends the episode (what shows next is a new dialog, so the parked clock restarts too);
   * DIALOG_ANSWER_IGNORED_MAX in a row that did not is reported ONCE per episode, for ANY backend's dialog —
   * not only the ones that hold deliveries — so a human is told in about a quarter of a minute instead of the
   * instance sitting there until a hang detector (and only with pending work) notices. The event carries the
   * dialog's static description and a count, never the pane: a pane can hold anything the agent printed.
   */
  private noteDialogAnswer(dialog: RuntimeDialog, outcome: "ignored" | "took" | "unproven", screen: string): void {
    const key = Daemon.answerKey(dialog);
    if (!this.dialogAnswers || this.dialogAnswers.key !== key) {
      if (this.dialogAnswers) this.retireParkedNotice("answer");   // #2897: a different screen: the reported one is over
      this.dialogAnswers = { key, ignored: 0, reported: false, screen, lastAnswerAt: 0 };
    }   // the exact screen being counted: every answer in the episode saw this same one
    const episode = this.dialogAnswers;
    if (outcome !== "ignored") {
      this.endDialogEpisode(outcome === "took");
      return;
    }
    episode.ignored++;
    episode.lastAnswerAt = Date.now();
    if (episode.ignored < DIALOG_ANSWER_IGNORED_MAX || episode.reported) return;
    episode.reported = true;
    // The time-based "parked" report would say the same thing again a minute later.
    if (this.dialogParkedKey === Daemon.dialogKey(dialog)) this.dialogParkedReported = true;
    const holdsDeliveries = dialog.blocksDelivery === true || dialog.holdOnly === true;
    this.logger.warn({ dialog: dialog.description, attempts: episode.ignored, holdsDeliveries },
      "Runtime dialog is ignoring AgEnD's answer — reporting for a human");
    // #2897: a dialog the parked clock tracks keeps its notice until it leaves the pane; any other, until this episode ends.
    this.parkedNoticeOut = this.dialogParkedSince !== 0 && this.dialogParkedKey === Daemon.dialogKey(dialog) ? "parked" : "answer";
    this.emit("dialog_answer_ignored", { name: this.name, description: dialog.description, attempts: episode.ignored, holdsDeliveries });
  }

  /**
   * #2675: a held card a person can answer from the chat (the dialog's remoteCard reader) is posted once it has stayed
   * the same card for REMOTE_CARD_STABLE_MS — `remote_card` with what it asks; the fleet posts it with its buttons. When
   * it closes or another card replaces it, `remote_card_gone` retires that post. Moving through the card (ours or the
   * person's in the pane) is the same card: its identity has no cursor. `readAt` is when the pane's capture was started
   * (performance.now): a read that started before the newest one used here finishes late and says nothing about now —
   * it may neither retire a newer card nor bring an older one back (#2677 review).
   */
  private trackRemoteCard(dialog: RuntimeDialog | null, pane: string, readAt: number): void {
    if (readAt < this.remoteCardReadAt) return;
    this.remoteCardReadAt = readAt;
    const card = dialog?.remoteCard?.(pane) ?? null;
    const shown = this.remoteCardShown;
    if (shown && shown.identity !== card?.identity) {
      this.remoteCardShown = null;
      if (shown.posted) this.emit("remote_card_gone", { name: this.name, identity: shown.identity });
    }
    if (!card) return;
    if (!this.remoteCardShown) { this.remoteCardShown = { identity: card.identity, since: performance.now(), posted: false }; return; }
    if (this.remoteCardShown.posted || performance.now() - this.remoteCardShown.since < REMOTE_CARD_STABLE_MS) return;
    this.remoteCardShown.posted = true;
    this.logger.info({ kind: card.kind }, "A card a person can answer from the chat is on screen — posting it");
    this.emit("remote_card", { name: this.name, card });
  }

  /** #2675: the card's post was used up without answering it (refused, stopped part-way): post it again once it holds still. */
  currentRemoteCardIdentity(): string | null { return this.remoteCardShown?.posted ? this.remoteCardShown.identity : null; }

  repostRemoteCard(): void {
    this.remoteCardShown = null;
  }

  /**
   * #2675: answer the card on screen from the chat, as the person chose: only while it is the card they saw
   * (`identity`), on a verified cursor, under the pane write lock (remote-card-answer.ts). Never logs the answer.
   */
  async answerRemoteCard(identity: string, action: RemoteCardAction): Promise<RemoteCardOutcome> {
    const tmux = this.tmux;
    const readers = this.runtimeDialogs().filter(dialog => dialog.remoteCard);
    if (!tmux || readers.length === 0) return { outcome: "stale" };
    if (this.remoteCardAnswering) return { outcome: "refused", reason: "another answer to this card is being keyed in" };
    this.remoteCardAnswering = true;
    let answerScreen: string | null = null;
    try {
      const outcome = await answerRemoteCard({
        locked: fn => this.paneWriteLock.run(fn),
        // An unreadable screen (a failed capture, another spawn's pane) is unknown — never "the card closed".
        read: async () => answerScreen = this.tmux === tmux ? await tmux.capturePane().catch(() => null) : null,
        key: key => this.tmux !== tmux || answerScreen === null ? Promise.resolve(false) : (key === "Space" || key === "q") ? (this.nativePaneLifecycle ? tmux.sendKeys(key === "q" ? "q" : " ", { kind: "dialog", screen: answerScreen }) : tmux.sendKeys(key === "q" ? "q" : " ")) : (this.nativePaneLifecycle ? tmux.sendSpecialKey(key, undefined, { kind: "dialog", screen: answerScreen }) : tmux.sendSpecialKey(key)),
        paste: text => this.tmux !== tmux || answerScreen === null ? Promise.resolve(false) : this.nativePaneLifecycle ? tmux.pasteBuffer(text, { proof: { kind: "dialog", screen: answerScreen } }) : tmux.pasteBuffer(text),
        sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
        now: () => performance.now(),
      }, pane => {
        for (const dialog of readers) {
          const card = dialog.remoteCard!(pane);
          if (card) return card;
        }
        return null;
      }, identity, action);
      this.logger.info({ action: action.kind, ...outcome }, "Answered a card from the chat");
      return outcome;
    } finally {
      this.remoteCardAnswering = false;
    }
  }

  /** #2893: a held dialog's own account of why no automatic answer took it (RuntimeDialog.heldReason); {} when none. */
  private static heldReasonOf(dialog: RuntimeDialog, pane: string): Record<string, unknown> {
    try { return dialog.heldReason?.(pane) ?? {}; } catch { return {}; }
  }
  /**
   * The last of a dialog's keys was accepted: its Log-tab line (RuntimeDialog.answerLog, read first), then its own
   * bookkeeping (onAnswered). Neither ever breaks the poller.
   */
  private noteDialogAnswered(dialog: RuntimeDialog): void {
    let logged: { event: string; detail: Record<string, unknown> } | null = null;
    if (dialog.answerLog) { try { logged = { event: dialog.answerLog.event, detail: dialog.answerLog.detail() }; } catch { logged = { event: dialog.answerLog.event, detail: {} }; } }
    try { dialog.onAnswered?.(); } catch { /* bookkeeping never breaks the poller */ }
    if (logged) {
      this.logger.info({ dialog: dialog.description, ...logged.detail }, `Answered a CLI dialog: ${logged.event}`);
      // M-4417 (Prism #5144): an answer with a proof is put on the Log tab and in the chat only once proved, against the
      // baseline taken on the answering pane BEFORE its final key (takeAnswerBaseline). No baseline: no proof.
      if (dialog.answerConfirmed) {
        const base = this.answerProofBaseline;
        this.answerProofBaseline = null;
        if (base && base.dialog === dialog && this.tmux === base.tmux && this.spawnGeneration === base.spawn && this.launchFenceEpoch === base.fence) this.watchAnswerConfirmed(base, logged);
        else this.answerUnconfirmed(logged);
      } else this.emit("dialog_answer_logged", { name: this.name, event: logged.event, detail: logged.detail });
    }
  }

  /** M-4417: the proof and its scrollback baseline for the answer whose final key is about to be sent (null: none). */
  private answerProofBaseline: { dialog: RuntimeDialog; proof: { count(pane: string): number; newest(pane: string): boolean }; baseline: number;
    tmux: NonNullable<Daemon["tmux"]>; spawn: number; fence: number } | null = null;

  /**
   * M-4417 (Prism #5144): right before a dialog's final key, on the pane about to get it, how many proof rows its scrollback
   * already holds — so a success row that appears the moment the key lands is new, and an old one never is. Read only.
   * Nothing is kept when the dialog has no proof or the capture fails (then the answer cannot be proved: fail closed).
   */
  private async takeAnswerBaseline(dialog: RuntimeDialog, tmux: NonNullable<Daemon["tmux"]>): Promise<void> {
    this.answerProofBaseline = null;
    if (!dialog.answerConfirmed) return;
    let proof: { count(pane: string): number; newest(pane: string): boolean } | null = null;
    try { proof = dialog.answerConfirmed() ?? null; } catch { proof = null; }
    if (!proof) return;
    const spawn = this.spawnGeneration, fence = this.launchFenceEpoch;
    let text: string | null = null;
    try { text = await tmux.capturePaneWithHistory(Daemon.ANSWER_CONFIRM_HISTORY); } catch { text = null; }
    if (text === null || this.tmux !== tmux || this.spawnGeneration !== spawn || this.launchFenceEpoch !== fence) return;
    let baseline: number;
    try { baseline = proof.count(text); } catch { return; }
    this.answerProofBaseline = { dialog, proof, baseline, tmux, spawn, fence };
  }

  private answerUnconfirmed(logged: { event: string; detail: Record<string, unknown> }): void {
    this.logger.warn({ event: logged.event }, "A CLI dialog answer was not confirmed on screen; nothing is said in the chat");
    this.emit("dialog_answer_unconfirmed", { name: this.name, event: logged.event, detail: logged.detail });
  }

  /**
   * M-4417 (Prism #5144): proof that a logged answer took effect, read only: one more proof row in the scrollback than the
   * baseline taken before its final key, AND the newest of them on screen, within ANSWER_CONFIRM_MS, on the answering
   * pane (its tmux, spawn and launch fence checked again after every capture). Proof → `dialog_answer_confirmed`; none
   * in time → `dialog_answer_unconfirmed`. A capture that fails is no proof.
   */
  private watchAnswerConfirmed(base: { proof: { count(pane: string): number; newest(pane: string): boolean }; baseline: number; tmux: NonNullable<Daemon["tmux"]>; spawn: number; fence: number },
    logged: { event: string; detail: Record<string, unknown> }): void {
    const { proof, baseline, tmux, spawn, fence } = base, until = performance.now() + Daemon.ANSWER_CONFIRM_MS;
    const ours = () => this.tmux === tmux && this.spawnGeneration === spawn && this.launchFenceEpoch === fence;
    // Fable #5144: a restart or another launch during the watch ends it with "not confirmed", so the Log still has a line.
    const check = async (): Promise<void> => {
      if (!ours()) { this.answerUnconfirmed(logged); return; }
      let screen: string | null = null, scroll: string | null = null;
      try { screen = await tmux.capturePane(); scroll = await tmux.capturePaneWithHistory(Daemon.ANSWER_CONFIRM_HISTORY); } catch { screen = null; }
      if (!ours()) { this.answerUnconfirmed(logged); return; }
      let ok = false;
      try { ok = screen !== null && scroll !== null && proof.count(scroll) > baseline && proof.newest(screen); } catch { ok = false; }
      if (ok) { this.emit("dialog_answer_confirmed", { name: this.name, event: logged.event, detail: logged.detail }); return; }
      if (performance.now() >= until) { this.answerUnconfirmed(logged); return; }
      setTimeout(() => { void check(); }, Daemon.ANSWER_CONFIRM_POLL_MS);
    };
    void check();
  }
  static ANSWER_CONFIRM_HISTORY = 2_000;
  static ANSWER_CONFIRM_MS = 20_000;
  static ANSWER_CONFIRM_POLL_MS = 500;

  /** What an answered dialog says about the answer (RuntimeDialog.answerDetail); {} when it gives none. */
  private static answerDetailOf(dialog: RuntimeDialog, pane: string): Record<string, unknown> {
    try { return dialog.answerDetail?.(pane) ?? {}; } catch { return {}; }
  }

  /**
   * Remember how long a blocking dialog has been on screen. Once it has
   * outlived DIALOG_PARKED_NOTIFY_MS — the auto-dismiss did not take, or the
   * dialog is a hold-only variant — report it ONCE so a human answers it.
   * Never presses a key: the whole point is that we do not know which option
   * is safe. Identity is the pattern, so the delivery gate and the runtime
   * scanner (same canonical list) never reset each other's clock.
   */
  /** #2897: the notice out for a dialog is out of date (its `owner` ended): the fleet takes it back. */
  private retireParkedNotice(owner: "parked" | "answer"): void {
    if (this.parkedNoticeOut !== owner) return;
    this.parkedNoticeOut = null;
    this.emit("dialog_unparked", { name: this.name });
  }

  /** `pane`: the capture the caller already holds — M-2269 keeps the dialog's text from it for the Log (no new capture). */
  private trackDialogParked(dialog: RuntimeDialog | null, pane = ""): void {
    if (!dialog) {
      if (this.dialogParkedSince !== 0) this.logger.info({ dialog: this.dialogParkedKey }, "Blocking dialog is gone from the pane");
      this.dialogParkedSince = 0;
      this.dialogParkedKey = null;
      this.heldReasonLoggedKey = null;
      this.dialogParkedInteractionEpisode = null;
      this.dialogParkedReported = false;
      // #2897: whatever it posted is out of date — the fleet takes its notices back.
      this.retireParkedNotice("parked");
      return;
    }
    const key = Daemon.dialogKey(dialog);
    const interaction = this.getInteractionSnapshot();
    const episode = this.interactionDialogKey === key ? interaction.episode : null;
    if (episode !== null && this.dialogParkedInteractionEpisode !== null && episode !== this.dialogParkedInteractionEpisode) {
      this.dialogParkedSince = 0;
    }
    if (episode !== null) this.dialogParkedInteractionEpisode = episode;
    if (this.dialogParkedSince === 0 || this.dialogParkedKey !== key) {
      // #2897: a different dialog replaced the one being tracked — that one's notices are out of date.
      if (this.dialogParkedSince !== 0) this.retireParkedNotice("parked");
      this.dialogParkedSince = Date.now();
      this.dialogParkedKey = key;
      this.dialogParkedReported = false;
      return;
    }
    // #1691: the catch-all waited its minute before it became active; it is reported on the next scan.
    const unrecognised = dialog === this.unrecognisedPromptDialog;
    if (unrecognised && this.unrecognisedPrompt?.reportedElsewhere) this.dialogParkedReported = true;
    if (!this.dialogParkedReported && Date.now() - this.dialogParkedSince >= (unrecognised ? 0 : DIALOG_PARKED_NOTIFY_MS)) {
      this.dialogParkedReported = true;
      this.parkedNoticeOut = "parked";
      this.logger.warn({ dialog: dialog.description, parkedForMs: Date.now() - this.dialogParkedSince },
        "CLI dialog is still on screen — not auto-answering, reporting for a human");
      const screen = dialogScreenText(pane);
      this.emit("dialog_parked", { name: this.name, description: dialog.description, holdOnly: dialog.holdOnly === true,
        ...(screen ? { screen } : {}),
        ...(dialog.parkedAdvice ? { advice: dialog.parkedAdvice } : {}),
        ...(episode !== null && interaction.kind ? { kind: interaction.kind, episode, backend: this.config.backend ?? "claude-code" } : {}),
        ...(unrecognised ? { unrecognised: true, question: this.unrecognisedPrompt?.shape.question ?? null } : {}) });
    }
  }

  /**
   * Bottom-anchored readiness for TUIs that drop Enter while busy (see
   * CliBackend.dropsEnterWhileBusy). Output silence is necessary but not
   * sufficient for them: Kiro paints nothing for the whole duration of a shell
   * or MCP tool call (and for each 10s backend retry), yet an Enter arriving
   * then is discarded. Reproduced deterministically: `sleep 9` tool, paste at
   * t+6s → text stranded in the prompt row, next message submitted both.
   * Other backends keep the silence-based gate byte-for-byte.
   */
  private async isPaneReadyForDelivery(windowId: string): Promise<boolean> {
    return (await this.paneReadinessForDelivery(windowId)) === "ready";
  }

  private needsStartupInputProof(): boolean {
    return !!this.backend?.isDeliveryInputReadyPane
      && this.inputTransientGuardGeneration === this.spawnGeneration;
  }

  /**
   * null preserves native readiness; false is an ineligible unknown layout.
   * true means the caller may advance the timer after checking freshness.
   * Share #1032's candidate/timer with the later paste gate, rather than
   * reporting idle after 10s only to make that gate wait another 10s (#1035).
   */
  private async probeDeliveryIdleFallback(pane: string): Promise<boolean | null> {
    const inputReady = this.backend?.isDeliveryInputReadyPane;
    const stableUnknown = this.backend?.isStableUnknownLayoutIdlePane;
    if (!inputReady || !stableUnknown || inputReady.call(this.backend, pane)) {
      this.resetFooterFallback();
      return null;
    }
    const busy = this.backend?.getBusyPattern?.();
    if (busy) busy.lastIndex = 0;
    if (!stableUnknown.call(this.backend, pane) || busy?.test(pane)
      || this.backend?.getPaneActivity?.(pane)
      || this.deliveryBlockingDialogs().some(dialog => Daemon.dialogMatches(dialog, pane))
      || this.inputTransientInPane(pane)) {
      this.resetFooterFallback();
      return false;
    }
    if (await this.tmux?.getPaneInputMode?.() !== "raw") {
      this.resetFooterFallback();
      return false;
    }
    return true;
  }

  /**
   * #1405: a steer is handed to the busy pane only if THIS launch takes one — asked of the backend again at delivery,
   * not just by the hub when it was sent: a durable steer can outlive the launch it was meant for (a restart onto a
   * legacy UI or an unverified version), and must then wait for the idle prompt like any message. Backends that do not
   * answer per launch leave it to the hub's name table.
   */
  private launchTakesSteer(): boolean {
    return this.backend?.supportsSteer?.() !== false;
  }

  /**
   * #1405: a steer into a CLI whose busy input steers or queues by a mode the user switches (kiro TUI) goes in only
   * while a fresh capture reads its composer as "steer" — or "idle" once the turn has ended (`allowIdle`, the pre-write
   * re-check). "queue" (the user's choice), text in the box, or a screen it cannot read: not now — the caller waits for
   * the idle prompt as for any message. AgEnD never switches the mode. Backends without the reader are not asked.
   * #2676: an ordinary message (`steerOnly` false) goes in on "queue" too — kiro takes it into the same tray either way,
   * held for the turn's end instead of steered into it.
   */
  private async steerComposerAdmits(allowIdle: boolean, steerOnly = true): Promise<boolean> {
    const read = this.backend?.readSteerComposer;
    if (!read) return true;
    if (!this.tmux) return false;
    let pane: string;
    try { pane = await this.tmux.capturePane(); } catch { return false; }
    return composerModeAdmits(read.call(this.backend, pane), allowIdle, steerOnly) && this.busyInputReachesTurn(pane);
  }

  /** #2682: a busy composer's typed input reaches the CLI's own turn (busyTurnTakesInput); an idle box, or no reader: yes. */
  private busyInputReachesTurn(pane: string): boolean {
    const mode = this.backend?.readSteerComposer?.(pane);
    if (mode !== "steer" && mode !== "queue") return true;
    return this.backend?.busyTurnTakesInput?.(pane) !== false;
  }

  /**
   * #2676: whether an ordinary message may be typed into this CLI's busy composer — a mode-switched one (kiro TUI) on a
   * launch whose busy composer AgEnD drives (the same evidence as a steer: KIRO_STEER_VERIFIED). The legacy UI, an
   * unlisted version and every backend without the reader answer false; claude and codex hand off by
   * supportsQueuedInput instead.
   */
  private composerTakesBusyInput(): boolean {
    return !!this.backend?.readSteerComposer && this.backend.supportsSteer?.() === true;
  }

  /**
   * #2676: whether the box can show this payload as this delivery's paste before the Enter (steerPasteIsOurs): its
   * first line, or a collapsed paste's line count. A one-line payload kiro would collapse (over 500 characters) shows only
   * a character count, which kiro's own normalisation (tabs widened) makes no proof: it waits for the idle prompt.
   * kiro measures after widening each tab to its 2-column stop, so a tab is counted as 2 here (at most what it becomes).
   */
  private composerCanShowPaste(formatted: string): boolean {
    return /[\r\n]/.test(formatted) || formatted.replace(/\t/g, "  ").length <= KIRO_COLLAPSE_CHARS;
  }

  /**
   * #1405: one look at a mode-switched composer for a steer's own proof: on the tmux of this write, inside `deadline`
   * (monotonic) — the capture is raced against the time left and a late answer dropped — and `current` asked after the
   * await. Null when unreadable, late or no longer this write's: never evidence of an empty or a full box. The pane
   * comes back with the mode, so what follows judges the same capture.
   */
  private async steerComposerWithin(tmux: Pane, deadline: number, current: () => boolean): Promise<{ mode: SteerComposerMode; pane: string } | null> {
    const read = this.backend?.readSteerComposer;
    const left = deadline - performance.now();
    if (!read || left <= 0 || !current()) return null;
    const pane = await withinMs(tmux.capturePane(Math.ceil(left)), left);
    if (pane === undefined || performance.now() > deadline || !current()) return null;
    const mode = read.call(this.backend, pane);
    return mode === null ? null : { mode, pane };
  }

  /**
   * #1405: the composer's text is THIS delivery's paste. kiro paints a multi-line paste's first line on the `›` row (live,
   * 2.27.1 and 2.28.0, TUI v2 and v3); that row must show the payload's first line COMPLETE — for a durable steer that
   * is its `[agend-delivery-id:<this attempt's id>]` marker, so a draft, someone else's paste, our paste appended to a
   * draft, or a marker cut short (wrapped, collapsed, truncated) is never taken for it: not attributable, no Enter.
   */
  private steerPasteIsOurs(pane: string, formatted: string): boolean {
    const shown = this.backend?.readSteerComposerText?.(pane);
    if (!shown) return false;
    const norm = (t: string) => t.replace(/\s+/g, " ").trim();
    const first = norm(formatted.split("\n").find(line => line.trim() !== "") ?? "");
    if (first === "") return false;
    const row = norm(shown);
    // #2676: a long paste is collapsed to a chip naming its line count (kiro TUI: more than 10 lines or 500 characters);
    // it is this paste when that count is exactly this payload's as kiro counts it. tmux pastes every LF as CR (no -r),
    // so a CRLF arrives as CR CR, and kiro turns each CR into a line break: every CR and every LF is one.
    const collapsed = this.backend?.readSteerComposerPasteLines?.(shown);
    if (collapsed != null) return collapsed > 1 && collapsed === formatted.split(/\r|\n/).length;
    // The marker line holds nothing but the marker: the row is exactly it.
    if (/^\[agend-(?:delivery|human)-id:[^\]\s]+\]$/.test(first)) return row === first;
    // #2676: a first line wider than the box is word-wrapped onto indented rows (live, 2.34.0): the row is its start, cut
    // at a word boundary.
    return row === first || row.startsWith(`${first} `) || first.startsWith(`${row} `);
  }

  /**
   * Codex can paint a prompt before the TTY enters raw mode. Both are required.
   *
   * A hand-off into a busy pane (native queue or steer) pastes and presses Enter at once, so a backend with a structural
   * box reader must see its box on a fresh capture first: a pane whose box cannot be read — a modal the dialog table
   * does not know, a frame the reader refuses, a failed capture — is not one to type into (#1169 review). Asked
   * before the hand-off is chosen and again under the pane lock, right before the write; false waits for readiness.
   */
  private async hasPositiveDeliveryInput(handOff = false): Promise<boolean> {
    if (handOff && this.backend?.readInputRow) {
      if (!this.tmux) return false;
      try {
        const box = this.backend.readInputRow(await this.tmux.capturePane());
        if (box === null) return false;
        // #5068: the one Enter would carry anything typed there into the queue with the paste (muse).
        if (this.backend.busyHandOffNeedsEmptyBox?.() && (box.text !== "" || box.collapsedPastes)) return false;
      } catch {
        return false;
      }
    }
    if (!this.needsStartupInputProof()) return true;
    const check = this.backend?.isDeliveryInputReadyPane;
    if (!check || !this.tmux) return !check;
    try {
      const inputActive = this.nativePaneLifecycle
        ? this.nativePaneLifecycle.current() && this.nativePaneLifecycle.mcpProof() === "alive"
        : await this.tmux.getPaneInputMode?.() === "raw";
      // ConPTY has no POSIX termios mode. Its closed launch plus current helper handshake is the input barrier;
      // the same strict composer detector below is still required. Never grant native unknown-layout fallback.
      if (!inputActive) { this.resetFooterFallback(); return false; }
      const pane = await this.tmux.capturePane();
      if (this.nativePaneLifecycle && (!this.nativePaneLifecycle.current() || this.nativePaneLifecycle.mcpProof() !== "alive")) return false;
      return this.deliveryInputReadyPane(pane);
    } catch {
      this.resetFooterFallback();
      return false;
    }
  }

  /** Pane text of the current footer-fallback candidate, and since when it has been unchanged. */
  private footerFallbackPaneKey: string | null = null;
  private footerFallbackStableSince = 0;
  /** The launch the candidate was seen in: a new spawn or launch attempt starts over. */
  private footerFallbackEpoch: string | null = null;

  /**
   * Forget the footer-fallback candidate. Called whenever the pane is seen
   * outside the candidate state (busy, a dialog, a transient, unreadable) and
   * on every spawn: "stable for UNKNOWN_LAYOUT_STABLE_MS" must mean this screen,
   * continuously, not time accumulated across an interruption.
   */
  private resetFooterFallback(): void {
    this.footerFallbackPaneKey = null;
    this.footerFallbackEpoch = null;
  }
  private footerFallbackWarnedGeneration: number | null = null;
  /** #2357: the launch (spawn generation and attempt) the missing code-mode host was last reported for. */
  private codexPackageNoticeEpoch: string | null = null;

  /**
   * #2357: codex recorded that a tool call could not start its code-mode host. Every tool call of a code-mode-only
   * account fails this way (AgEnD's reply too) while the pane shows only `⚠ N warnings · f2 to view`. Told once per
   * launch however often the model retries; the launch check (CodexBackend.buildCommand) may already have said so.
   */
  private noteCodexPackageMissingHost(root: string): void {
    const epoch = `${this.spawnGeneration}:${this.launchAttempt}`;
    if (this.codexPackageNoticeEpoch === epoch) return;
    this.codexPackageNoticeEpoch = epoch;
    this.logger.warn({ root }, "Codex tool call failed: code-mode host missing");
    this.emit("backend_launch_warning", { name: this.name, message: codexPackageProblemMessage(root, { file: "bin/codex-code-mode-host", reason: "missing" }) });
  }

  /**
   * The input-row proof used before a paste (#931/#947), with one fallback
   * (#1031). Codex sometimes paints an idle composer without its Context
   * status item even though tui.status_line asks for it: after four fleet
   * restarts, sol's resumed session showed only `⚠ 2 warnings · f2 to view`.
   * The proof needs a recognised footer, so the first delivery after each
   * restart waited 30 minutes, failed, and waited again, for seven hours.
   *
   * When the footer is the only thing missing, the #978 structural evidence
   * stands in for it, all of it required: the backend's own stable-unknown
   * idle check (an empty live composer; no busy row, esc-to-interrupt row,
   * queued ↳ input or known picker), no input transient such as the resume
   * load, and the same screen for UNKNOWN_LAYOUT_STABLE_MS. The raw-tty
   * requirement stays with the caller.
   */
  private deliveryInputReadyPane(pane: string): boolean {
    const check = this.backend?.isDeliveryInputReadyPane;
    if (!check) return true;
    if (check.call(this.backend, pane)) {
      this.footerFallbackPaneKey = null;
      return true;
    }
    const stableUnknown = this.backend?.isStableUnknownLayoutIdlePane;
    if (!stableUnknown?.call(this.backend, pane) || this.inputTransientInPane(pane)) {
      this.footerFallbackPaneKey = null;
      return false;
    }
    const key = pane.replace(/⋆/gu, "").replace(/[ \t]+$/gmu, "");
    const epoch = `${this.spawnGeneration}:${this.launchAttempt}`;
    const now = Date.now();
    if (key !== this.footerFallbackPaneKey || epoch !== this.footerFallbackEpoch) {
      this.footerFallbackPaneKey = key;
      this.footerFallbackEpoch = epoch;
      this.footerFallbackStableSince = now;
      return false;
    }
    if (now - this.footerFallbackStableSince < UNKNOWN_LAYOUT_STABLE_MS) return false;
    if (this.footerFallbackWarnedGeneration !== this.spawnGeneration) {
      this.footerFallbackWarnedGeneration = this.spawnGeneration;
      this.logger.warn({ backend: this.backend?.binaryName, stableForMs: now - this.footerFallbackStableSince },
        "Idle footer not recognised — delivering on the #978 fallback (stable empty composer, no busy/queued/dialog, raw tty, no transient)");
    }
    return true;
  }

  /**
   * Why a pane is not deliverable matters. "busy" may be handed to a native
   * input queue or steered (after its own dialog probe); "dialog", "transient"
   * and "unknown" must never be — a paste + Enter into a dialog answers it
   * with its default, while a startup transient swallows it and an unreadable
   * pane proves nothing. The silence gate comes first and costs no capture.
   */
  private async paneReadinessForDelivery(windowId: string): Promise<"ready" | "busy" | "dialog" | "transient" | "unknown"> {
    if (this.claudeSessionIssue() || this.staleAuthIssue()) { this.resetFooterFallback(); return "dialog"; }
    // Each early return below is the pane seen outside the footer-fallback
    // candidate state, and never reaches deliveryInputReadyPane: reset here.
    if (!this.isPaneIdleForDelivery(windowId)) { this.resetFooterFallback(); return "busy"; }
    const probe = await this.probeBlockingDialog();
    if (probe.state !== "clear") { this.resetFooterFallback(); return probe.state; }
    const transient = await this.probeInputTransient();
    if (transient.state === "active") { this.resetFooterFallback(); return "transient"; }
    if (transient.state === "unknown") { this.resetFooterFallback(); return "unknown"; }
    if (this.needsStartupInputProof()) {
      return await this.hasPositiveDeliveryInput() ? "ready" : "transient";
    }
    // #2682: a backend that can read its own idle input box (kiro's TUI) must show it before an idle paste. Anything
    // else — another program owning the pane, a frame it cannot read, a capture that fails — is not one to type into.
    if (this.backend?.idleComposerReady && this.tmux) {
      try {
        if (!this.backend.idleComposerReady(await this.tmux.capturePane())) return "busy";
      } catch (err) {
        this.logger.debug({ err }, "capture-pane failed during the composer check — treating the pane as not ready");
        return "busy";
      }
    }
    if (this.backend?.dropsEnterWhileBusy?.() !== true) return "ready";
    const prompt = this.backend.getBottomReadyPattern?.();
    if (!prompt || !this.tmux) return "ready";
    try {
      const pane = await this.tmux.capturePane();
      if (this.backend.getBusyPattern?.()?.test(pane)) return "busy";
      if (bottomRowIsReady(pane, prompt)) return "ready";
      // FAIL CLOSED on any non-blank screen without the prompt at the bottom.
      // The obvious "unknown layout → fall back to silence" shortcut re-opened
      // the bug: a long tool output scrolls the turn's own `N% !>` row out of
      // the visible pane (capture-pane -p is the viewport only), the bottom row
      // is tool output, the pane is quiet — and a paste there strands the text
      // exactly as before. The prompt row is the only evidence Kiro accepts an
      // Enter; a modal or panel is handled by the dialog dismisser, and the
      // bounded wait reports a failure rather than pasting into a screen we do
      // not understand. That includes a completely BLANK capture: a clear /
      // redraw / alternate-screen transition paints nothing for a frame, tmux
      // still accepts a paste, and "nothing visible" is not evidence the TUI is
      // idle. The next 250ms poll sees the prompt if it is coming.
      return "busy";
    } catch (err) {
      // Same rule for a capture that fails: no positive proof, no paste. The
      // poll retries; a persistently unreadable pane ends in the bounded
      // timeout's ❌ rather than in a silently stranded message.
      this.logger.debug({ err }, "capture-pane failed during the readiness check — treating the pane as not ready");
      return "busy";
    }
  }

  /**
   * Like waitForPaneIdleForDelivery, plus the bottom-anchored prompt check for
   * Enter-dropping TUIs. Polls at a coarse cadence (each poll is a capture-pane)
   * only after the pane is already quiet, so the common fast-idle delivery still
   * costs a single capture.
   *
   * #2770: with `stop`, the wait also ends ("stopped") as soon as `stop` says so — asked every WAIT_STOP_POLL_MS while
   * the pane is busy, and before every re-poll — so a cancel or a hand-off that became possible never waits out the pane.
   */
  private waitForPaneReadyForDelivery(windowId: string, timeoutMs?: number): Promise<boolean>;
  private waitForPaneReadyForDelivery(windowId: string, timeoutMs: number | undefined, stop: () => Promise<boolean>): Promise<boolean | "stopped">;
  private async waitForPaneReadyForDelivery(windowId: string, timeoutMs = 30 * 60_000, stop?: () => Promise<boolean>): Promise<boolean | "stopped"> {
    // Every backend polls: readiness now also means "no blocking dialog on
    // screen", and a dialog disappears without any output edge the silence
    // gate could see.
    const deadline = Date.now() + timeoutMs;
    const bottomGated = this.backend?.dropsEnterWhileBusy?.() === true
      || this.needsStartupInputProof();
    let unknownStreak = 0;
    let transientBudget: ReturnType<Daemon["transientProgressBudget"]> | null = null;
    for (;;) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) return false;
      const idle = stop ? await this.waitForPaneIdleForDelivery(windowId, remaining, stop)
        : await this.waitForPaneIdleForDelivery(windowId, remaining);
      if (idle !== true) return idle;
      // M-2267: a person left the pane in a tmux mode (copy-mode): its keys would go to the mode. Hold — never take the
      // pane out of it — and look again; the delivery goes once the mode ends (or this wait's own deadline).
      if (await this.paneInTmuxMode("readiness")) {
        if (stop && await stop()) return "stopped";
        await new Promise(r => setTimeout(r, BOTTOM_READY_POLL_MS));
        continue;
      }
      // The idle wait just resolved, so re-reading the silence gate would only
      // add a stale-cache race; ask the pane the remaining questions directly.
      const transient = await this.probeInputTransient();
      if (transient.state === "active") {
        unknownStreak = 0;
        transientBudget ||= this.transientProgressBudget(deadline);
        if (!transientBudget.observe(transient.pane)) {
          this.logger.error({
            transient: transient.transient.description,
            stalledForMs: transientBudget.stalled ? INPUT_TRANSIENT_STALL_MS : undefined,
            ceilingMs: INPUT_TRANSIENT_WAIT_MS,
          }, "CLI input stayed unavailable during the delivery-readiness wait");
          // Same rule as the pre-Enter wait: a screen frozen for the whole
          // stall window is not a load in progress, so it holds this delivery
          // only.
          if (transientBudget.stalled) this.retireInputTransients("transient stalled");
          return false;
        }
        if (stop && await stop()) return "stopped";
        await new Promise(r => setTimeout(r, BOTTOM_READY_POLL_MS));
        continue;
      }
      transientBudget = null;
      if (transient.state === "unknown") {
        if (++unknownStreak >= DIALOG_PROBE_UNKNOWN_MAX) {
          this.logger.error({ probes: unknownStreak }, "Pane stayed unreadable during the input-transient probe — refusing to deliver blind");
          return false;
        }
        if (stop && await stop()) return "stopped";
        await new Promise(r => setTimeout(r, BOTTOM_READY_POLL_MS));
        continue;
      }
      if (bottomGated) {
        if (await this.isPaneReadyForDelivery(windowId)) return true;
      } else {
        const probe = await this.probeBlockingDialog();
        if (probe.state === "clear") return true;
        if (probe.state === "unknown") {
          if (++unknownStreak >= DIALOG_PROBE_UNKNOWN_MAX) {
            this.logger.error({ probes: unknownStreak }, "Pane stayed unreadable during the dialog probe — refusing to deliver blind");
            return false;
          }
        } else {
          unknownStreak = 0;
        }
      }
      if (stop && await stop()) return "stopped";
      await new Promise(r => setTimeout(r, BOTTOM_READY_POLL_MS));
    }
  }

  /**
   * F3: if an AgEnD message is sitting unsubmitted in the input row (a previous
   * delivery's Enter was dropped), submit it with one bare Enter under the pane
   * lock. Only acts on a positive signature — the `[user:`/`[from:` marker every
   * pasted message carries — never on Kiro's own placeholder hints.
   *
   * Outcomes: "idle" = positively verified nothing stranded (the caller may
   * paste); "submitted" = an Enter went out for the stranded text; "busy" = the
   * pane is not at its prompt or could not be read (the caller must wait for
   * the prompt and run this check AGAIN before pasting — never assume someone
   * else submitted it); "failed" = the Enter could not be sent (the delivery
   * must fail rather than paste on top of the stranded text).
   */
  /** #829: remember what this pane generation was given, so a draft can be proven to be ours. */
  /**
   * #829: remember what was pasted, under the spawn generation it was written
   * to — fixed by the caller BEFORE its paste await, so a write that lands
   * while the CLI is replaced is never credited to the replacement.
   */
  private rememberPaste(text: string, generation: number): void {
    this.recentPastes.push({ generation, text });
    if (this.recentPastes.length > RECENT_PASTES_KEPT) this.recentPastes.splice(0, this.recentPastes.length - RECENT_PASTES_KEPT);
  }

  /**
   * #829: whether the input box shows one of this generation's own pastes —
   * exactly as the backend draws it, wrapping included (inputDraftShows). A
   * marker that looks like AgEnD's, a collapsed paste whose content cannot be
   * seen, or text that differs only in spacing proves nothing.
   */
  private ownsInputDraft(draft: InputDraft): boolean {
    const shows = this.backend?.inputDraftShows;
    if (!shows) return false;
    return this.recentPastes.some(p => p.generation === this.spawnGeneration && shows.call(this.backend, draft, p.text));
  }

  /**
   * #829: empty the CLI's input box of a draft the CLI put back there itself
   * (muse restores a cancelled prompt) before a delivery is pasted. Only for a
   * backend that can read its box and names the keys that clear it; every other
   * backend is untouched.
   *
   * Only a draft that is provably one of this pane's own pastes is cleared, one
   * line per round, and every round must leave the first or last rows of what
   * was there — anything else in the box is somebody's typing and stops the
   * clearing. `current` is the caller's fixed fence (cancel, stop, freeze,
   * pause, spawn): it is asked after every await, and a stale answer means
   * nothing more is sent. A capture that fails, a box that does not empty or a
   * draft that is not ours stops the delivery; it is never pasted onto.
   */
  private async clearRestoredInputDraft(
    handingOffToNativeQueue: boolean,
    current: () => boolean,
  ): Promise<"clear" | "stale" | "foreign-draft" | "not-cleared" | "unreadable"> {
    const backend = this.backend;
    const tmux = this.tmux;
    const keys = backend?.getClearInputKeys?.();
    if (!backend?.inputDraft || !keys?.length || handingOffToNativeQueue || !tmux) return "clear";
    // undefined: the capture itself failed. null: read, but not a layout the backend knows.
    const read = async (): Promise<InputDraft | null | undefined> => {
      let pane: string;
      try { pane = await tmux.capturePane(); } catch { return undefined; }
      return backend.inputDraft!(pane);
    };
    const first = await read();
    if (!current()) return "stale";
    if (first === undefined) {
      this.logger.warn("Could not read the input box before this delivery — not writing it");
      return "unreadable";
    }
    // A screen the backend does not recognise keeps today's behaviour; the
    // readiness checks before this one decide whether it is writable at all.
    if (first === null || first.rows.length === 0) return "clear";
    if (!this.ownsInputDraft(first)) {
      this.logger.warn({ rows: first.rows.length }, "The input box holds text AgEnD did not put there — not clearing it, and not writing this delivery onto it");
      return "foreign-draft";
    }
    const original = first.rows;
    // A round removes whole lines from one end: what is left is the original's
    // first or last rows, unchanged.
    const remainderOk = (rows: readonly string[]): boolean => rows.length <= original.length
      && (rows.every((r, k) => r === original[k]) || rows.every((r, k) => r === original[original.length - rows.length + k]));
    const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((r, k) => r === b[k]);
    const rounds = Math.min(INPUT_RESIDUE_MAX_ROUNDS, original.length + 3);
    this.logger.info({ rows: original.length }, "Clearing a restored draft from the input box before this delivery");
    // `current` is asked after every await; between one of those answers and
    // the next key there is no await.
    let rows = original;
    for (let round = 0; round < rounds; round++) {
      const before = rows;
      const sent = await tmux.sendKeySequence(keys);
      if (!current()) return "stale";
      if (!sent) return "not-cleared";
      const deadline = Date.now() + INPUT_RESIDUE_ROUND_WAIT_MS;
      let next: InputDraft | null | undefined;
      do {
        await new Promise(r => setTimeout(r, INPUT_RESIDUE_POLL_MS));
        next = await read();
        if (!current()) return "stale";
      } while (next && next.rows.length > 0 && same(next.rows, before) && Date.now() < deadline);
      if (!next) return "not-cleared";
      if (next.rows.length === 0) return "clear";
      if (!remainderOk(next.rows)) {
        this.logger.warn({ rows: next.rows.length }, "The input box changed to text AgEnD did not put there — stopped clearing, not writing this delivery");
        return "foreign-draft";
      }
      rows = next.rows;
    }
    this.logger.error({ rows: rows.length }, "The input box did not empty — not writing this delivery onto it");
    return "not-cleared";
  }

  private async submitStrandedInputIfAny(windowId: string, allowSubmit = true): Promise<"idle" | "submitted" | "busy" | "failed" | "exhausted"> {
    if (!this.tmux || !this.backend) return "idle";
    const prompt = this.backend.getBottomReadyPattern?.();
    if (!prompt) return "idle";
    const requireBottomReady = this.backend.dropsEnterWhileBusy?.() === true;
    // Pre-check outside the lock so the common case (verified clear) never
    // contends with the dialog dismisser. Only a POSITIVE "clear" skips the
    // lock; an unreadable pane is re-examined under it, not waved through.
    const pre = await this.strandedInputState(prompt, requireBottomReady);
    if (pre === "clear") return "idle";
    if (pre === "busy") return "busy";
    if (pre === "stranded") {
      this.logger.warn({ windowId }, "Unsubmitted message found in the input row — submitting it before this delivery");
    }
    return this.paneWriteLock.run(async (): Promise<"idle" | "submitted" | "busy" | "failed" | "exhausted"> => {
      // Re-check UNDER the lock right before the key goes out: between the
      // pre-check and acquiring the lock the CLI may have started generating
      // (the stranded text got submitted by someone else, or the dismisser
      // acted), or a fatal startup screen may have come up. A bare Enter is a
      // no-op at an empty prompt, but into a modal it is a confirmation.
      if (this.fatalStartupBlocked) return "busy";
      const state = await this.strandedInputState(prompt, requireBottomReady);
      if (state === "clear") return "idle";
      if (state !== "stranded") return "busy"; // busy, or unreadable: no evidence the prompt is free
      if (!allowSubmit) return "exhausted"; // a final clear check is allowed, a fourth recovery Enter is not
      const sent = await this.sendDeliveryEnter("stranded-input-submit");
      return sent ? "submitted" : "failed";
    });
  }

  /**
   * "stranded": an AgEnD message sits in the input row; "clear": no strand is
   * visible under the backend's readiness policy; "busy": generating, or (for
   * a bottom-gated backend) the prompt is not at the bottom; "unknown": the
   * pane could not be read. Only "clear" permits the next paste.
   */
  private async strandedInputState(prompt: RegExp, requireBottomReady: boolean): Promise<"stranded" | "busy" | "clear" | "unknown"> {
    let pane: string;
    try { pane = await this.tmux!.capturePane(); } catch { return "unknown"; }
    if (this.inputTransientInPane(pane)) return "busy";
    if (this.backend?.getBusyPattern?.()?.test(pane)) return "busy";
    // The timed footer fallback is valid only in a live raw TUI, even
    // after the startup guard has retired. Historical shell scrollback is not
    // evidence that a composer still owns the terminal.
    const known = this.backend?.isDeliveryInputReadyPane?.(pane);
    if (known === false && this.backend?.isStableUnknownLayoutIdlePane?.(pane)) {
      if (this.nativePaneLifecycle || await this.tmux?.getPaneInputMode?.() !== "raw") {
        this.resetFooterFallback();
        return "busy";
      }
    }
    if (!this.deliveryInputReadyPane(pane)) return "busy";
    if (strandedAgendMessageInInput(pane, prompt)) {
      // A cancelled human turn can restore its text here. Idle observation must not let a later delivery submit it.
      if (this.backend?.binaryName === "codex" && /\[user:/.test(inputAreaText(pane, prompt) ?? "")) return "busy";
      return "stranded";
    }
    // Kiro uses the bottom row; Codex's positive prompt/footer check above
    // rules out a historical transcript echo or a transition/modal screen.
    return !requireBottomReady || bottomRowIsReady(pane, prompt) ? "clear" : "busy";
  }

  /**
   * F2: for Enter-dropping TUIs, "some output after Enter" proves nothing — the
   * turn that made the pane look idle keeps producing output. Confirm the
   * SUBMISSION instead: the pasted text is gone from the input row ("absent"),
   * or the TUI's own busy marker is up. "unknown" = the pane could not be read;
   * it never counts as confirmed.
   */
  private async pasteResidue(formatted: string): Promise<"present" | "absent" | "unknown"> {
    const prompt = this.backend?.getBottomReadyPattern?.();
    if (!prompt || !this.tmux) return "absent";
    let pane: string;
    try { pane = await this.tmux.capturePane(); } catch { return "unknown"; }
    if (this.backend?.getBusyPattern?.()?.test(pane)) return "absent"; // generating = submitted
    return pasteLeftInInput(pane, prompt, formatted) ? "present" : "absent";
  }

  /**
   * Submission = the legacy idle→busy output signal AND the pasted text has
   * verifiably left the input row. The first alone is what produced false ✅s:
   * the turn that made the pane look idle keeps emitting output after our
   * (dropped) Enter — and an unreadable pane is not a verified absence either.
   */
  private async confirmSubmittedAfterEnter(windowId: string, enterAt: number, formatted: string): Promise<boolean> {
    const sawOutput = await this.confirmBusyAfterEnter(windowId, enterAt);
    const residue = await this.pasteResidue(formatted);
    if (residue === "unknown") this.logger.warn("Could not read the pane after Enter — not confirming the submission");
    return sawOutput && residue === "absent";
  }

  /**
   * #1647: whether a raw paste on a pane with no transcript (kiro) was taken: its text gone from the input row (or the
   * CLI's own busy marker shown instead — pasteResidue's rule) with output after the Enter. That is the confirmation's
   * own rule, looked at more than once: kiro repaints its composer late, so the single look right after Enter misread
   * pastes it took. A generic `working` reading is not evidence (#1663 P1-3: a repaint looks like work).
   *
   * Bounded by the budget that confirmation already has, measured from the Enter (#1663 P2-1): the busy wait plus the
   * post-Enter proof window. Every reading is asked again after its await — still this write's owner (`current`: the
   * caller's fence, no stop, the same tmux and spawn, #1663 P2-2) and still inside the budget — before it counts; a late
   * or fenced answer proves nothing. Null: not shown — the caller settles uncertain, never a second Enter.
   */
  private async rawPasteTakenOnPane(
    windowId: string, enterAt: number, enterMono: number, formatted: string, current: () => boolean,
  ): Promise<typeof RAW_PASTE_LEFT_INPUT | null> {
    const deadline = enterMono + CONFIRM_BUSY_POLLS * CONFIRM_BUSY_POLL_MS + POST_ENTER_PROOF_WINDOW_MS;
    const live = () => current() && performance.now() <= deadline;
    for (;;) {
      if (!live()) return null;
      if (this.controlClient?.hasOutputSince?.(windowId, enterAt)) {
        const residue = await this.pasteResidue(formatted);
        if (!live()) return null;
        if (residue === "absent") return RAW_PASTE_LEFT_INPUT;
      }
      await new Promise(r => setTimeout(r, POST_ENTER_PROOF_POLL_MS));
    }
  }

  /** Once Kiro returns to its prompt, its unique envelope id in history proves submission. */
  private async kiroSubmissionEvidence(
    windowId: string,
    formatted: string,
    signature: SubmissionSignature,
  ): Promise<"submitted" | "stranded" | "unknown" | "unreadable"> {
    if (!this.tmux) return "unreadable";
    let pane: string;
    try { pane = await this.tmux.capturePane(); } catch { return "unreadable"; }
    const prompt = this.backend?.getBottomReadyPattern?.();
    if (prompt && bottomRowIsReady(pane, prompt)
      && inputShowsPastedText(inputAreaText(pane, prompt) ?? "", signature.value)) return "stranded";
    if (prompt && pasteLeftInInput(pane, prompt, formatted)) return "stranded";
    // During generation the same text can still be typeahead for an older
    // turn. A history hit is safe only after this pane returns to its prompt.
    if (!signature.unique || !this.tmux.capturePaneWithHistory
      || !(await this.isPaneReadyForDelivery(windowId))) return "unknown";
    try {
      const history = await this.tmux.capturePaneWithHistory(300);
      // History includes the CURRENT input row. The earlier viewport capture
      // and readiness probe may belong to an older frame: Kiro can finish a
      // turn and expose our unsent typeahead between those reads. Judge both
      // readiness and input residue on this same, final snapshot before its
      // message id can count as a submitted transcript echo.
      if (!prompt || !bottomRowIsReady(history, prompt)) return "unknown";
      if (inputShowsPastedText(inputAreaText(history, prompt) ?? "", signature.value)
        || pasteLeftInInput(history, prompt, formatted)) return "stranded";
      if (countOccurrences(history.replace(/\s+/g, ""), signature.value) > 0) return "submitted";
    } catch { /* missing history cannot establish a verdict */ }
    return "unknown";
  }

  /** Observe the Kiro paste outside paneWriteLock; a long agent turn must not block dialog handling. */
  private async observeKiroSubmission(
    formatted: string,
    pending: KiroPendingDelivery,
    status: { chatId: string; messageId: string } | undefined,
    verdict: DeliveryVerdict,
    cancelled: () => boolean,
  ): Promise<boolean> {
    const deadline = Date.now() + KIRO_SUBMISSION_OBSERVE_MS;
    let retriedStrand = false;
    let unreadable = 0;
    const current = () => !cancelled()
      && !this.spawning
      && this.spawnGeneration === pending.spawnGeneration
      && this.getWindowId() === pending.windowId
      && this.tmux?.getWindowId() === pending.windowId;
    for (;;) {
      if (!current()) return false;
      const evidence = await this.kiroSubmissionEvidence(pending.windowId, formatted, pending.signature);
      if (!current()) return false;
      if (evidence === "submitted") {
        if (pending.signature.unique) pending.signature.humanPositive?.("unique-id-pane");
        if (status) this.emit("message_confirmed", status);
        return true;
      }
      unreadable = evidence === "unreadable" ? unreadable + 1 : 0;
      if (unreadable >= KIRO_SUBMISSION_UNREADABLE_POLLS) {
        return this.failDelivery(verdict, status, "post-submit-proof", "pane-unreadable");
      }
      if (evidence === "stranded" && await this.isPaneReadyForDelivery(pending.windowId)) {
        if (!current()) return false;
        if (retriedStrand) return this.failDelivery(verdict, status, "stranded-text-retry", "stranded");
        const retry = await this.paneWriteLock.run(async () => {
          if (!current()) return "cancelled" as const;
          const fresh = await this.kiroSubmissionEvidence(pending.windowId, formatted, pending.signature);
          if (!current()) return "cancelled" as const;
          if (fresh === "submitted") return "submitted" as const;
          if (fresh !== "stranded" || !(await this.isPaneReadyForDelivery(pending.windowId))) return "changed" as const;
          if (!current()) return "cancelled" as const;
          const sent = await this.sendDeliveryEnter("stranded-text-retry", current);
          if (!current()) return "cancelled" as const;
          return sent ? "sent" as const : "failed" as const;
        });
        if (!current()) return false;
        if (retry === "cancelled") return false;
        if (retry === "submitted") {
          if (pending.signature.unique) pending.signature.humanPositive?.("unique-id-pane");
          if (status) this.emit("message_confirmed", status);
          return true;
        }
        if (retry === "failed") return this.failDelivery(verdict, status, "stranded-text-retry", "tmux-send-keys-failed");
        if (retry === "sent") {
          retriedStrand = true;
          await new Promise(r => setTimeout(r, POST_ENTER_PROOF_WINDOW_MS));
          continue;
        }
      }
      const alive = await this.tmux?.isWindowAlive().catch(() => false);
      if (!current()) return false;
      if (!alive) return this.failDelivery(verdict, status, "post-submit-proof", "window-gone");
      if (Date.now() >= deadline) {
        // A live, busy pane and no positive strand are still ambiguous. The
        // hang detector owns hung CLI recovery; elapsed time alone is not ❌.
        this.logger.warn("Kiro submission remains unproven; keeping the delivery queued without a false failure");
        verdict.phase = "post-submit-proof";
        verdict.proof = "unproven";
        return false;
      }
      await new Promise(r => setTimeout(r, KIRO_SUBMISSION_POLL_MS));
    }
  }

  /**
   * A stale process login refuses delivery before any write; durable attempts stay retryable.
   * While the CLI is parked on a fatal startup screen (see fatalStartupBlocked),
   * no pane write may happen: paste+Enter into the corrupt-config modal would
   * confirm "Exit and fix manually" and exit the CLI. The message is failed (❌)
   * rather than held — the accompanying config_error notification tells the user
   * what to fix, and holding would only build a queue that floods the pane the
   * moment the flag clears.
   */
  private refuseBlockedDelivery(verdict: DeliveryVerdict, status?: DeliveryStatus, formatted?: string): boolean {
    // M-4293: this CLI's sign-in ended: nothing is pasted into it. A queued delivery stays queued (the outbox holds it
    // while the reason lasts, 24 h at most); a person's message is kept for after the sign-in, and the person told.
    if (this.claudeSignInLostIssue()) {
      verdict.phase = "pre-write";
      verdict.proof = "signin-lost";
      if (verdict.durableAttempt) return true;
      const track = verdict.trackHandoff;
      const marker = formatted?.match(/^\[(?:agend-(?:delivery|human)-id|hid):[^\]\r\n]+\]/)?.[0];
      const firstAt = Number(track?.meta.signin_held_at);
      if (track && formatted !== undefined && marker && !this.nativePaneLifecycle && this.keepForSignIn({
        marker, content: track.content, wire: formatted, meta: track.meta,
        ...(track.id ? { redeliveryOf: track.id } : {}), redeliveries: track.redeliveries ?? 0,
        firstAt: Number.isSafeInteger(firstAt) && firstAt > 0 ? firstAt : Date.now(),
      }, false)) {
        // A redelivery kept again is no longer "redelivered as an ordinary submission": its record stays.
        return true;
      }
      return this.failDelivery(verdict, status, "pre-write", "signin-lost"), true;
    }
    if (this.claudeSessionIssue()) {
      this.failDelivery(verdict, status, "pre-write", "claude-session-refused");
      return true;
    }
    if (this.staleAuthIssue()) {
      this.failDelivery(verdict, status, "pre-write", "stale-auth");
      return true;
    }
    if (!this.fatalStartupBlocked && !this.modelMinimumBlocked) return false;
    this.logger.error("Delivery refused — CLI startup or model-version repair is held");
    this.failDelivery(verdict, status, "fatal-startup", "blocked-before-write");
    return true;
  }

  /**
   * A raw `%output` silence check is authoritative for ordinary TUIs. It is not
   * for a backend such as agy whose status-line hook periodically redraws an
   * identical screen. In that case trust an idle pane-state snapshot only when
   * it was captured after both the latest output and the latest control-client
   * observation reset.
   */
  private isPaneIdleForDelivery(windowId: string): boolean {
    if (!this.controlClient) return true;
    if (this.controlClient.isIdle(windowId)) return true;
    if (!this.canTrustRedrawIdleState() || this.instanceState !== "idle") return false;

    const lastOutputAt = this.controlClient.getLastOutputAt(windowId);
    if (lastOutputAt === undefined || !this.instanceStateMachine) return false;
    const observedAt = this.instanceStateMachine.snapshot().observedAt;
    return observedAt >= lastOutputAt
      && observedAt >= this.controlClient.getObservationResetAt();
  }

  private waitForPaneIdleForDelivery(windowId: string, timeoutMs?: number): Promise<boolean>;
  private waitForPaneIdleForDelivery(windowId: string, timeoutMs: number | undefined, stop: () => Promise<boolean>): Promise<boolean | "stopped">;
  private waitForPaneIdleForDelivery(windowId: string, timeoutMs = 30 * 60_000, stop?: () => Promise<boolean>): Promise<boolean | "stopped"> {
    if (!this.controlClient) return Promise.resolve(true);
    if (stop) return this.waitForPaneIdleOrStop(windowId, timeoutMs, stop);
    if (!this.canTrustRedrawIdleState()) {
      return this.controlClient.waitUntilIdle(windowId, timeoutMs);
    }
    if (this.isPaneIdleForDelivery(windowId)) return Promise.resolve(true);

    return new Promise(resolve => {
      const check = setInterval(() => {
        if (!this.isPaneIdleForDelivery(windowId)) return;
        clearInterval(check);
        clearTimeout(timer);
        resolve(true);
      }, 50);
      const timer = setTimeout(() => {
        clearInterval(check);
        resolve(false);
      }, timeoutMs);
    });
  }

  /**
   * #2770: waitForPaneIdleForDelivery that also ends as soon as `stop` says so ("stopped"). The same idle readings
   * (tmux silence, or the state machine where its idle is trusted), polled here so nothing outlives a stopped wait.
   */
  private waitForPaneIdleOrStop(windowId: string, timeoutMs: number, stop: () => Promise<boolean>): Promise<boolean | "stopped"> {
    const control = this.controlClient!;
    const trusted = this.canTrustRedrawIdleState();
    if (trusted && this.isPaneIdleForDelivery(windowId)) return Promise.resolve(true);
    return new Promise(resolve => {
      let done = false, asking = false, askedAt = -Infinity;
      const finish = (outcome: boolean | "stopped") => {
        if (done) return;
        done = true;
        clearInterval(check);
        clearTimeout(timer);
        resolve(outcome);
      };
      // The same idle readings as the plain wait: tmux silence (abandoned once this wait ends), or the state machine.
      if (!trusted) {
        control.waitUntilIdle(windowId, timeoutMs, () => done).then(idle => finish(idle), () => finish(false));
      }
      const check = setInterval(() => {
        if (trusted && this.isPaneIdleForDelivery(windowId)) { finish(true); return; }
        if (asking || performance.now() - askedAt < WAIT_STOP_POLL_MS) return;
        asking = true;
        askedAt = performance.now();
        stop().then(stopNow => { asking = false; if (stopNow) finish("stopped"); },
          err => { asking = false; this.logger.debug({ err }, "Delivery wait stop check failed — still waiting"); });
      }, 50);
      const timer = setTimeout(() => finish(false), timeoutMs);
    });
  }

  /**
   * Antigravity has always opted into pane-state delivery readiness because its
   * footer redraws while idle.  Codex's structural idle proof is useful only
   * while the event-driven state monitor is actually running; without that
   * monitor there is no fresh proof to trust, so preserve the legacy
   * TmuxControlClient.waitUntilIdle fallback.  This matters during isolated
   * startup/recovery paths as well as in tests: merely having a matcher must
   * never turn a missing observer into a 30-minute polling wait.
   */
  private canTrustRedrawIdleState(): boolean {
    if (this.backend?.hasPeriodicPaneRedraw?.() === true) return true;
    return this.instanceStateMonitorActive && !!this.periodicIdleProof();
  }

  /**
   * The write half of a delivery: paste → Enter → confirm, with retries.
   *
   * Always called under {@link paneWriteLock}. Split out from `deliverMessage`
   * precisely so the lock's scope is visible at the call site rather than being
   * an invariant maintained by comments.
   */
  private async sendDeliveryEnter(
    phase: string,
    stillCurrent?: () => boolean,
    durableAttempt?: DurableDeliveryAttempt,
    onInputHeld?: (why: EnterHeldReason) => void,
    acceptsDraft?: (pane: string) => boolean,
  ): Promise<boolean> {
    if (!(await this.waitForInputTransientToClear(phase))) return false;
    return this.sendDeliveryEnterAfterAvailability(phase, stillCurrent, durableAttempt, onInputHeld, acceptsDraft);
  }

  /**
   * M-2267 (hmsg-b8a170c0): is the pane in a tmux mode (a person left it in copy-mode)? Logged once per stretch. Unknown
   * (unreadable) is not a mode: the delivery's own reads decide then, as before.
   */
  private paneModeSince = 0;
  private async paneInTmuxMode(phase: string): Promise<boolean> {
    const inMode = await this.tmux?.paneInMode?.();
    if (inMode !== true) { this.paneModeSince = 0; return false; }
    if (!this.paneModeSince) {
      this.paneModeSince = performance.now();
      this.logger.warn({ phase }, "The pane is in a tmux mode (copy-mode) — delivery waits for it to end; no key is sent to it");
    }
    return true;
  }
  /** M-2267: wait while the pane is in a tmux mode, until `deadline` (PANE_MODE_ENTER_WAIT_MS) — "clear", "stale" (fenced), "held". */
  private async waitWhilePaneInMode(phase: string, current: () => boolean, deadline = performance.now() + PANE_MODE_ENTER_WAIT_MS): Promise<"clear" | "stale" | "held"> {
    for (;;) {
      const inMode = await this.paneInTmuxMode(phase);
      if (!current()) return "stale";
      if (!inMode) return "clear";
      if (performance.now() >= deadline) return "held";
      await new Promise(r => setTimeout(r, PANE_MODE_POLL_MS));
      if (!current()) return "stale";
    }
  }

  /** Write half only: callers must finish the availability wait before any final recovery ownership proof. */
  private async sendDeliveryEnterAfterAvailability(
    phase: string,
    stillCurrent?: () => boolean,
    durableAttempt?: DurableDeliveryAttempt,
    onInputHeld?: (why: EnterHeldReason) => void,
    acceptsDraft?: (pane: string) => boolean,
  ): Promise<boolean> {
    // A recovery Enter may have waited for a transient while cancel or spawn replaced the delivery: check here, and
    // again after every wait below, at the last point before the tmux write.
    // M-2290 (#2985 review, Fable): the mode wait can last up to 10 minutes, and a respawn or relaunch reuses the same
    // tmux object and window — so the spawn generation and launch fence are part of the fence too: an Enter meant for
    // the CLI this paste went to is never sent to its successor.
    const tmux = this.tmux;
    const backend = this.backend;
    const native = !!this.nativePaneLifecycle;
    const generation = this.spawnGeneration;
    const fence = this.launchFenceEpoch;
    const windowId = native ? tmux?.getWindowId() : undefined;
    // M-2290 (#2985 review, Fable): the mode wait can last up to 10 minutes, and a respawn or relaunch reuses the same
    // tmux object and window — so the spawn generation and launch fence are part of every pane's fence: an Enter meant
    // for the CLI this paste went to is never sent to its successor. A native Windows pane keeps #2958's full fence too
    // (its launch can be replaced under the same handle).
    const current = () => this.tmux === tmux && this.spawnGeneration === generation && this.launchFenceEpoch === fence
      && !this.deliveryWritesStopping && (!stillCurrent || stillCurrent())
      && (!native || (!!windowId && !!backend && this.backend === backend && tmux!.getWindowId() === windowId));
    if (!current()) return false;
    // The pasted text may still be in the box: the caller keeps it uncertain (no false failure, no second paste).
    // S-35: say which check withheld Enter.
    const hold = (reason: EnterHeldReason) => {
      onInputHeld?.(reason);
      if (reason === "output_changed" && current() && !this.nativeDeliveryHold()) this.nativeEnterHold = {
        key: `${this.bootId}:${generation}:${fence}`, since: Date.now(), spawn: generation, fence,
      };
      if (reason === "pane-in-mode") this.logger.warn({ phase, reason }, "The pane stayed in a tmux mode; Enter withheld");
      else this.logger.warn({ ...tmux?.getLastInputDiagnostic?.(), phase, reason, retryCount: positiveRefusals }, "Native delivery Enter withheld by its safety check");
      return false;
    };
    // M-2267 (#2971): a pane in a tmux mode (a person left it in copy-mode) would take this Enter. Wait for the mode to
    // end, then look once more within the same deadline — a pane flickering back into a mode is waited out again, never
    // past the bound.
    // Native delivery follows main #2990: only this backend's recognised runtime dialog vetoes Enter.
    // The fresh capture still binds the native host output sequence; ownership and positive-ACK-only retries remain.
    const modeDeadline = performance.now() + PANE_MODE_ENTER_WAIT_MS;
    let pane: string | undefined;
    let positiveRefusals = 0, enterMarked = false, positiveRetryDeadline = Infinity, linuxDialogRead = false;
    for (;;) {
      const mode = await this.waitWhilePaneInMode(phase, current, Math.min(modeDeadline, positiveRetryDeadline));
      if (mode === "stale") return false;
      if (mode === "held") return hold("pane-in-mode");
      if (native) {
        // S-35: a native pane's capture refuses while output is still arriving ("Pane changed during capture; observe it
        // again"). Right after a turn the CLI repaints for a moment; one refused read left the message unsent for ever.
        // Read again a few times — reading types nothing — and still hold if it never settles.
        let captured: string | undefined;
        for (let attempt = 0; captured === undefined; attempt++) {
          try { captured = await tmux!.capturePane(); }
          catch {
            if (!current()) return false;
            if (attempt >= 4) return hold("capture_failed");
            await new Promise(done => setTimeout(done, 150 * (attempt + 1)));
            if (!current()) return false;
          }
        }
        const screen = captured;
        pane = screen;
        if (!current()) return false;
        try {
          if (backend?.getRuntimeDialogs?.().some(dialog => Daemon.dialogMatches(dialog, screen))) return hold("dialog");
        } catch { return hold("check_failed"); }
        if (!current()) return false;
      }
      if (await this.paneInTmuxMode(phase)) {
        if (!current()) return false;
        if (performance.now() >= modeDeadline) return hold("pane-in-mode");
        await new Promise(r => setTimeout(r, PANE_MODE_POLL_MS));
        if (!current()) return false;
        continue;
      }
      if (!current()) return false;
      // M-2290 (the simple half of the #2957 redesign, leader xmsg-1793712561468; main): on a Linux pane, a dialog the
      // backend RECOGNISES (runtimeDialogs: a permission card, the dangerous-command card, …) that painted between the
      // paste and this Enter would take the key as its answer. Read the pane once more: such a dialog withholds the
      // Enter (the caller keeps the delivery uncertain → Needs-you; the dialog scanner parks it for a person). Nothing
      // else is judged — an unknown or unreadable screen sends: #2958's composer proof (decision f57474aa) is NOT back.
      // Only a caller that can hold asks (onInputHeld); a native pane read its own screen above, every round.
      if (!native && (onInputHeld || acceptsDraft) && !linuxDialogRead) {
        linuxDialogRead = true;
        let finalPane: string | null = null;
        try { finalPane = await tmux!.capturePane(); } catch { finalPane = null; }
        if (!current()) return false;
        let dialog: string | undefined;
        try { dialog = finalPane === null ? undefined : (this.backend?.getRuntimeDialogs?.() ?? []).find(d => Daemon.dialogMatches(d, finalPane!))?.description; } catch { dialog = undefined; }
        if (dialog !== undefined) {
          onInputHeld?.("dialog");
          this.logger.warn({ phase, dialog }, "A dialog is on the pane; the delivery's Enter is withheld (it would answer it)");
          return false;
        }
        pane = finalPane ?? undefined;
      }
      if (acceptsDraft && (pane === undefined || !acceptsDraft(pane))) return hold("check_failed");
      if (positiveRefusals && performance.now() >= positiveRetryDeadline) return hold("output_changed");
      // W1: persist the "Enter may have happened" boundary before tmux receives
      // the key. A crash after this commit is never auto-replayed without a
      // positive transcript marker, even if the stale pane still shows composer.
      if (!enterMarked && durableAttempt && !this.deliveryOutbox?.markEnterStarted(
        durableAttempt.deliveryId, this.bootId, durableAttempt.attemptNo,
      )) {
        this.logger.error({ phase, deliveryId: durableAttempt.deliveryId }, "Could not commit durable Enter write-ahead fence");
        return false;
      }
      enterMarked = true;
      const sent = await (native && pane !== undefined ? tmux!.sendSpecialKey("Enter", undefined, { kind: "delivery", screen: pane, retryCount: positiveRefusals }) : tmux!.sendSpecialKey("Enter"));
      // A busy renderer can change seq after our capture. Only a positive zero-input ACK admits a NEW proof/key;
      // An Enter retry never re-pastes, retries an uncertain write, reuses stale proof or re-commits the durable boundary.
      if (!sent && native && tmux!.lastInputWasNotSent?.() === true
        && tmux!.getLastSendSpecialKeyError() === "Pane changed after observation; input was not sent"
        && current()) {
        if (!positiveRefusals) positiveRetryDeadline = Math.min(modeDeadline, performance.now() + 2000);
        if (positiveRefusals >= 4 || performance.now() >= positiveRetryDeadline) return hold("output_changed");
        positiveRefusals++;
        await new Promise(done => setTimeout(done, 100));
        if (!current()) return false;
        if (performance.now() >= positiveRetryDeadline) return hold("output_changed");
        continue;
      }
      if (!sent) {
        const details = { phase, tmuxError: this.tmux!.getLastSendSpecialKeyError() ?? "unknown tmux send-keys failure" };
        if (native) this.logger.warn({ ...tmux?.getLastInputDiagnostic?.(), ...details, retryCount: positiveRefusals }, "Native delivery Enter gave up");
        else this.logger.error(details, "tmux send-keys Enter failed during message delivery");
      }
      if (sent && native && current()) this.nativeEnterHold = null;
      return sent;
    }
  }

  /** A pre-existing native busy-paste race: retry bytes only after an exact, owned zero-input acknowledgement. */
  private async sendDeliveryPaste(text: string, stillCurrent?: () => boolean): Promise<boolean> {
    const pane = this.tmux!, native = this.nativePaneLifecycle;
    if (!native) return pane.pasteBuffer(text);
    const backend = this.backend, generation = this.spawnGeneration, fence = this.launchFenceEpoch, windowId = pane.getWindowId();
    const current = () => !!windowId && this.tmux === pane && this.nativePaneLifecycle === native && this.backend === backend
      && this.spawnGeneration === generation && this.launchFenceEpoch === fence && pane.getWindowId() === windowId
      && !this.deliveryWritesStopping && (!stillCurrent || stillCurrent());
    let retryCount = 0;
    const hold = (reason: string) => {
      if (current() && !this.nativeDeliveryHold()) this.nativeEnterHold = { key: `${this.bootId}:${generation}:${fence}`, since: Date.now(), spawn: generation, fence };
      this.logger.warn({ ...pane.getLastInputDiagnostic?.(), reason, retryCount }, "Native delivery paste held by its safety check");
      return false;
    };
    const deadline = performance.now() + 2000;
    for (let attempt = 0; attempt < 5; attempt++) {
      retryCount = attempt;
      if (!current()) return false;
      if (performance.now() >= deadline) return hold("output_changed");
      let screen: string | undefined;
      for (let read = 0; read < 5 && screen === undefined; read++) {
        try { screen = await pane.capturePane(); } catch { /* Reads do not construct an input operation. */ }
        if (!current()) return false;
        if (performance.now() >= deadline) return hold("capture_failed");
        if (screen === undefined && read < 4) await new Promise(done => setTimeout(done, 100));
      }
      if (screen === undefined) return hold("capture_failed");
      try { if (backend?.getRuntimeDialogs?.().some(dialog => Daemon.dialogMatches(dialog, screen!))) return hold("dialog"); }
      catch { return hold("check_failed"); }
      if (this.codexInputOccupied(screen)) return hold("input_occupied");
      if (!current()) return false;
      if (performance.now() >= deadline) return hold("output_changed");
      let sent: boolean;
      try { sent = await pane.pasteBuffer(text, {guard: current, proof: {kind: "composer", screen, retryCount: attempt}}); }
      catch { return hold("unconfirmed"); }
      if (sent) return true; // Exactly one successful paste ends the loop, before any Enter.
      if (!current()) return false;
      if (pane.lastInputWasNotSent?.() !== true || pane.getLastPasteError?.() !== "Pane changed after observation; input was not sent") return hold("unconfirmed");
      if (attempt >= 4 || performance.now() >= deadline) return hold("output_changed");
      await new Promise(done => setTimeout(done, 100));
    }
    return hold("output_changed");
  }

  private async writeMessageToPane(
    formatted: string,
    initialWindowId: string | undefined,
    handingOffToNativeQueue: boolean,
    status?: DeliveryStatus,
    submissionId?: string,
    // Last and defaulted so the positional callers that ignore the outcome stay
    // readable; deliverMessage, the only one that reports, always passes its own.
    verdict: DeliveryVerdict = { reached: false },
    durableAttempt?: DurableDeliveryAttempt,
    steer = false,
    // #829: the caller's fence, asked once more after the last await before the
    // first side effect. Stale means unwritten: false, with no failure verdict.
    stillCurrent?: () => boolean,
    humanVerificationId?: string,
    // Board 003648ac: called synchronously right before each paste — after the last await and fence of that attempt.
    beforePaste?: (wireText: string) => void,
    // Board 907c7899: awaited each attempt after its last capture, begin and fence; the fence is asked again after it.
    lookBeforePaste?: () => Promise<void>,
    humanMeta?: Record<string, string>,
    /** Carry this internal continuation's currentness through every Enter, including on tmux. */
    hubReplyRecovery = false,
    // "handoff-box-unread": a hand-off's last capture had no readable box — nothing begun or written (#1169).
  ): Promise<boolean | KiroPendingDelivery | "handoff-box-unread" | "pane-in-mode" | "handoff-wire-too-long"> {
    if (humanMeta?.human_prepare_token) {
      if (stillCurrent && !stillCurrent()) return false;
      formatted = this.prepareHumanReceiptWrite(humanMeta, formatted);
      // #5068: the busy gate saw the fallback text; the wire written is this one (reply hint, compatibility notice). One
      // the CLI would collapse is never pasted into the busy box: nothing begun or written — the caller waits for idle.
      if (handingOffToNativeQueue && this.backend?.busyHandOffShowsWhole?.(formatted) === false) return "handoff-wire-too-long";
      if (verdict.trackHandoff) {
        const { human_prepare_token: _token, ...kept } = humanMeta;
        Object.assign(verdict.trackHandoff.meta, kept);
        delete verdict.trackHandoff.meta.human_prepare_token;
      }
      verdict.humanReceipt = this.humanReceiptAttempt(humanMeta, formatted);
      if (!verdict.humanReceipt?.current()) return false;
      const writeOwner = stillCurrent;
      stillCurrent = () => (!writeOwner || writeOwner()) && verdict.humanReceipt!.current();
    }
    const humanDialect = humanMeta?.human_wire_dialect === "compact" ? "compact" : "legacy";
    const signature = this.submissionSignature(formatted, humanVerificationId ?? submissionId, humanVerificationId !== undefined, humanDialect);
    // M-3098: the lead marker AgEnD put on this delivery, for a CLI that shows it as taken (Grok cuts its echo before
    // the trailing message_id). Only AgEnD's own value for this attempt, and only when the text really leads with it.
    const leadMarker = durableAttempt && humanVerificationId === undefined ? `[agend-delivery-id:${durableAttempt.deliveryId}]` : null;
    if (leadMarker && formatted.startsWith(leadMarker + "\n")) signature.takenMarker = leadMarker;
    const rawPaste = durableAttempt?.submissionMode === "raw_paste";
    const humanAttempt = verdict.humanReceipt;
    verdict.roomInputQueued = handingOffToNativeQueue || steer;
    const humanMode: HumanWriteMode = rawPaste ? "raw_paste" : steer ? "steer"
      : handingOffToNativeQueue ? "native_queue_handoff" : "idle_submit";
    // Retained controls lead with the delivery marker for strict transcript/restart proof. That marker is
    // usable for a human receipt only through the outbox's exact control/receipt/owner/wire join, never text lookup.
    const controlMarker = durableAttempt ? `[agend-delivery-id:${durableAttempt.deliveryId}]` : null;
    const ownsControlReceipt = () => !!humanAttempt && !!durableAttempt && !rawPaste
      && this.deliveryOutbox?.ownsHumanControlReceipt?.(durableAttempt.deliveryId, this.bootId, durableAttempt.attemptNo,
        humanAttempt.receiptId, humanAttempt.ownerKey, humanAttempt.expectedWireHash) === true;
    const controlAlias = !!controlMarker && !!humanAttempt
      && [`${controlMarker}\n${humanAttempt.marker}\n`,
        Daemon.steerEnvelope(`${controlMarker}\n${humanAttempt.marker}\n`),
        btwInboundEnvelope(`${controlMarker}\n${humanAttempt.marker}\n`, durableAttempt!.deliveryId)].some(prefix => formatted.startsWith(prefix))
      && ownsControlReceipt();
    if (controlAlias) { signature.value = controlMarker!.slice(1, -1); signature.takenMarker = controlMarker!; }
    if (humanAttempt && signature.unique && (controlAlias || signature.value === humanReceiptMarker(humanAttempt.verificationId, humanDialect).slice(1, -1))
      && humanBodyHash(formatted) === humanAttempt.expectedWireHash) {
      signature.humanPositive = tag => {
        if (!humanAttempt.current() || (stillCurrent && !stillCurrent()) || controlAlias && !ownsControlReceipt()) return;
        humanAttempt.proof = {
          receipt_id: humanAttempt.receiptId, verification_id: humanAttempt.verificationId,
          wire_sha256: humanBodyHash(formatted), owner_key: humanAttempt.ownerKey,
          mode: humanMode, tag,
        };
      };
    }
    let windowId = initialWindowId;
    // The spawn this write belongs to: acceptance evidence is only read while it is still the current one (#1197).
    const spawnAtWrite = this.spawnGeneration;
    // #1405: a composer-proven steer is bound to this write's tmux and launch: every read, the Enter and the proof ask
    // this after each await (a respawn swaps this.tmux; a stop, pause or cancel ends the caller's fence).
    const tmuxAtWrite = this.tmux;
    // #5068: a hand-off into a reader that counts queue entries (muse) — the box must show exactly this paste, on the
    // capture before the first Enter and on the final capture of EVERY Enter this write sends (sendDeliveryEnter's
    // acceptsDraft, read after its transient and tmux-mode waits): a person who replaced it with a draft meanwhile
    // keeps the draft, never submitted by this delivery.
    const boxIsThisPaste = handingOffToNativeQueue && this.backend?.busyHandOffNeedsEmptyBox?.() && this.backend.pasteShownAs && this.backend.readInputRow
      ? (pane: string): boolean => { const box = this.backend?.readInputRow?.(pane); return !!box && this.backend!.pasteShownAs!(formatted, box.text); }
      : undefined;
    const steerCurrent = () => (!stillCurrent || stillCurrent()) && !this.deliveryWritesStopping
      && this.tmux === tmuxAtWrite && this.spawnGeneration === spawnAtWrite;
    // Alpha (S-36, Prism #2989 P2): a NATIVE pane keeps #2958's pre-paste owner fence through the initial Enter and every
    // retry Enter (a pane replaced while the paste awaits never takes this delivery's Enter). An exact Hub reply
    // recovery keeps that same caller fence on tmux too: an ACK or cancellation during paste-settle retires its Enter.
    const nativeOwner = this.nativePaneLifecycle || hubReplyRecovery ? steerCurrent : undefined;
    // #5068: an Enter that checks the box still shows this write's paste (boxIsThisPaste) also keeps this write's fence:
    // a matching paste left by an attempt that went stale or was cancelled during the Enter's waits is never submitted.
    const handOffOwner = nativeOwner ?? (boxIsThisPaste ? steerCurrent : undefined);
    // Bug A: paste with backoff. Transient failures are usually a stale window id
    // after a crash/respawn — recover by name and retry (max 3 attempts, 2s apart).
    const maxAttempts = 3;
    let beginChecked = false;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const pasteStartedAt = Date.now();
      // Read the pane BEFORE writing to it, so the submission check can require
      // evidence this paste ADDED rather than evidence that was already there.
      const pasteBaseline = await this.capturePaneEvidence(signature);
      // Every attempt, retries included: a stop or respawn during a recovery wait ends it unwritten.
      // After a durable begin, the caller's abort path owns the row; only an attempt with no begin may be redone.
      if (stillCurrent && !stillCurrent()) { verdict.fenced = !verdict.durableBeginCommitted; return false; }
      if (pasteBaseline?.unsubmittedAgendInput) return this.failDelivery(verdict, status, "input-residue", "occupied-codex-composer");
      // M-2267: the pane went into a tmux mode after the readiness wait. Nothing begun or written: the caller waits for
      // readiness (which holds while it lasts) and tries again — as for a dialog that appeared before the write.
      if (!verdict.durableBeginCommitted && await this.paneInTmuxMode("paste")) return "pane-in-mode";
      // A hand-off pastes and presses Enter into a busy pane: the box must still be readable on this, the last capture
      // before the write (#1169 review) — a modal that appeared after the under-lock check would take that Enter. Before
      // the durable begin the caller waits for readiness outside the lock and tries again; after it (a paste retry),
      // nothing was written and the attempt ends like a paste that failed.
      if (handingOffToNativeQueue && this.backend?.readInputRow && !pasteBaseline?.inputReadable) {
        if (!verdict.durableBeginCommitted) return "handoff-box-unread";
        return this.failDelivery(verdict, status, "paste", "handoff-input-unreadable");
      }
      // #5068: …and, where the Enter would take whatever is typed there into the queue too (muse), positively empty on
      // that same capture: a draft that appeared after the hand-off was chosen is the person's, never part of this
      // delivery. Not written: the caller waits for idle, where the foreign-draft guard applies.
      if (handingOffToNativeQueue && this.backend?.busyHandOffNeedsEmptyBox?.() && !pasteBaseline?.inputEmpty) {
        if (!verdict.durableBeginCommitted) return "handoff-box-unread";
        return this.failDelivery(verdict, status, "paste", "handoff-input-occupied");
      }
      // #1405: on that same last capture a mode-switched composer (kiro TUI) must still read "steer" — or "idle", the
      // turn over. "queue", text in the box or an unreadable row: not written; handled as the unread box above.
      // #2676: an ordinary message typed into it (every other hand-off there) may also find "queue".
      if (handingOffToNativeQueue && this.backend?.readSteerComposer
        && (!composerModeAdmits(pasteBaseline?.steerComposer ?? null, true, steer) || pasteBaseline?.busyInputReachesTurn === false)) {
        if (!verdict.durableBeginCommitted) return "handoff-box-unread";
        return this.failDelivery(verdict, status, "paste", steer ? "steer-composer-not-steering" : "composer-not-empty");
      }
      // …and the launch must still take a steer (see launchTakesSteer). Not written: before the durable begin the row
      // is retried, as a steer the gate will then send down the idle path (#2676: so is a message typed into the box).
      if (handingOffToNativeQueue && (steer || this.backend?.readSteerComposer) && !this.launchTakesSteer()) {
        verdict.fenced = !verdict.durableBeginCommitted;
        return false;
      }
      // Readiness, idle-gate, dialog, spawn and pane-lock waits have all ended.
      // Commit the submission fence at the last possible point before the
      // first side effect; a crash during those waits remains safely replayable.
      if (durableAttempt && !beginChecked) {
        beginChecked = true;
        const proofOwner = this.interactionOwner();
        const attemptEvidence = {
          ...await this.durableAttemptEvidence(
            windowId,
            handingOffToNativeQueue,
            steer,
            durableAttempt.submissionMode === "raw_paste",
          ),
          // #856: what arrived vs what is about to be written, taken at the
          // fence that already precedes the first pane side effect.
          pastedContentSha256: durableAttempt.contentSha256 ?? null,
          pastedBytesSha256: deliveryContentDigest(formatted),
        };
        const codexCheckpoint = !this.nativePaneLifecycle && rawPaste && attemptEvidence.backend === "codex" && windowId
          ? await this.bindCodexRawPaste(windowId, steerCurrent) : null;
        const grokCheckpoint = !this.nativePaneLifecycle && !rawPaste && attemptEvidence.backend === "grok" && attemptEvidence.submissionMode === "idle_submit"
          ? await checkpointGrokDelivery({ cwd: this.config.working_directory,
            sessionId: this.backend?.getDeliverySessionId?.() ?? null,
            current: () => steerCurrent() && sameInteractionOwner(proofOwner, this.interactionOwner()) }) : null;
        if (grokCheckpoint) {
          attemptEvidence.transcriptPath = grokCheckpoint.path;
          attemptEvidence.transcriptOffset = grokCheckpoint.offset;
          attemptEvidence.transcriptSessionId = grokCheckpoint.sessionId;
        }
        if (codexCheckpoint) {
          attemptEvidence.transcriptPath = codexCheckpoint.path;
          attemptEvidence.transcriptOffset = codexCheckpoint.offset;
          attemptEvidence.transcriptSessionId = codexCheckpoint.sessionId;
        }
        if ((stillCurrent && !stillCurrent()) || ((grokCheckpoint || (!this.nativePaneLifecycle && rawPaste && attemptEvidence.backend === "codex"))
          && (!sameInteractionOwner(proofOwner, this.interactionOwner()) || !steerCurrent()))) {
          verdict.fenced = true; return false;
        }
        if (!this.beginDurableDelivery(durableAttempt, attemptEvidence)) {
          verdict.durableBeginRejected = true;
          verdict.phase = "submission-begin";
          verdict.proof = "permit-rejected";
          return false;
        }
        verdict.durableBeginCommitted = true;
        verdict.submissionMode = attemptEvidence.submissionMode;
        if (attemptEvidence.runtimeTranscript || attemptEvidence.transcriptPath && attemptEvidence.transcriptOffset !== null) {
          verdict.transcriptCheckpoint = attemptEvidence.runtimeTranscript ? { backend: attemptEvidence.backend, runtime: attemptEvidence.runtimeTranscript } : {
            backend: attemptEvidence.backend,
            path: attemptEvidence.transcriptPath!,
            offset: attemptEvidence.transcriptOffset!,
            ...(codexCheckpoint ? { ownedCodex: codexCheckpoint.ownedCodex } : {}),
            ...(grokCheckpoint ? { ownedGrok: grokCheckpoint.ownedGrok } : {}),
          };
          // From here every proof of this write may also ask the CLI's transcript (the pane can lose the echo to the
          // reply, or still be painting the paste) — this delivery's exact marker only, or a raw paste's exact text (#1647).
          // A raw paste's text only where the transcript is this instance's alone (RAW_TEXT_TRANSCRIPT_BACKENDS).
          if (["claude-code", "codex"].includes(attemptEvidence.backend)
            && (!rawPaste || codexCheckpoint || RAW_TEXT_TRANSCRIPT_BACKENDS.includes(attemptEvidence.backend))) {
            signature.transcript = this.transcriptProofFor(verdict.transcriptCheckpoint,
              rawPaste ? { rawText: formatted } : durableAttempt.deliveryId, spawnAtWrite,
              stillCurrent, kind => { verdict.transcriptProof = kind; });
          }
        }
      }
      // #3030: a hand-off into a busy CLI's own queue is on record before its paste (write-ahead): that queue lives only
      // in the CLI process, and a stop before a turn takes it would lose it without a trace.
      if (verdict.trackHandoff && !rawPaste) {
        await this.recordQueuedHandoff(formatted, handingOffToNativeQueue, verdict, durableAttempt, humanVerificationId);
        if (stillCurrent && !stillCurrent()) {
          if (!verdict.trackHandoff.id) this.dropQueuedHandoff(verdict);
          verdict.fenced = !verdict.durableBeginCommitted;
          return false;
        }
      }
      if (lookBeforePaste) {
        await lookBeforePaste();
        // The look awaited: this attempt is still this write's — the same fence, tmux and launch — or nothing is written.
        if (!steerCurrent()) { verdict.fenced = !verdict.durableBeginCommitted; return false; }
      }
      if (rawPaste) {
        verdict.paneWriteStarted = true;
        // #1843: this write starts silent work even if its submission proof later stays uncertain.
        // Retire the preceding human guard before the first write, not after proof: its idle callback must never
        // turn a silent heartbeat into a channel reply or a reply-required recovery prompt. This may also retire a
        // genuine missed human reply still awaiting confirmation/recovery; log that tradeoff instead of notifying.
        if (durableAttempt?.silentSchedule) {
          this.clearReplyGuardConfirm();
          const previous = this.turnReplyGuard.snapshot();
          if (previous) {
            this.turnReplyGuard.complete(previous.generation);
            this.logger.info({
              correlationId: previous.target.correlationId ?? null,
              generation: previous.generation,
              phase: previous.phase,
              reason: "silent_schedule_delivery",
              deliveryId: durableAttempt.deliveryId,
            }, "Reply guard retired before silent schedule write");
          }
        }
      }
      // For raw commands the paste itself may alter the live composer. Treat a
      // failed/throwing write as uncertain rather than retrying bytes into the
      // same pane; the write-ahead Enter marker later separates safe pre-Enter
      // recovery from a possibly executed command.
      // M-2267 (#2971 review, Prism P2): EVERY paste attempt — a retry after a failed paste, a first paste whose durable
      // begin already went — asks too. Before the begin: nothing begun, the caller waits for readiness and tries again.
      // After it: this attempt waits here, keeping its durable attempt; a mode outlasting the wait fails it unwritten.
      if (!verdict.durableBeginCommitted) {
        if (await this.paneInTmuxMode("paste")) return "pane-in-mode";
      } else {
        const mode = await this.waitWhilePaneInMode("paste", () => (!stillCurrent || stillCurrent()) && !this.deliveryWritesStopping);
        if (mode === "stale") { verdict.fenced = false; return false; }
        if (mode === "held") return this.failDelivery(verdict, status, "paste", "pane-in-tmux-mode");
      }
      const pasteGeneration = this.spawnGeneration;
      beforePaste?.(formatted);
      const pasted = await this.sendDeliveryPaste(formatted, nativeOwner);
      if (!pasted && this.nativePaneLifecycle) {
        // The native write attempt is retained as uncertain, including exhausted positive refusals. Never route an
        // unknown/partial write through legacy window recovery or abort it back to an automatically replayable row.
        verdict.paneWriteStarted = true; verdict.phase = "paste"; verdict.proof = "native-paste-held";
        return false;
      }
      if (pasted) this.rememberPaste(formatted, pasteGeneration);
      if (!pasted) {
        if (rawPaste) {
          verdict.phase = "raw-paste-write";
          verdict.proof = "paste-result-unknown";
          return false;
        }
        const tmuxError = this.tmux!.getLastPasteError?.() ?? "unknown tmux paste failure";
        const recoverable = this.tmux!.isLastPasteFailureRecoverable?.() ?? true;
        this.logger[recoverable ? "warn" : "error"](
          { attempt, tmuxError, recoverable },
          recoverable
            ? "pasteBuffer failed — recovering window and backing off"
            : "pasteBuffer failed — non-retryable tmux error",
        );
        if (!recoverable) {
          // A tmux error the window cannot be recovered from: the text will
          // never reach this pane, so it is a verdict like the others.
          return this.failDelivery(verdict, status, "paste", "non-retryable-tmux-error");
        }
        windowId = (await this.recoverWindow()) ?? windowId;
        if (attempt < maxAttempts) await new Promise(r => setTimeout(r, 2000));
        continue;
      }
      // From this point a process/window transition can leave the user payload
      // in the pane even if later proof is cancelled or unreadable. Such a row
      // must be uncertain, never aborted back to replayable queued state.
      verdict.paneWriteStarted = true;

      // Settle the bracketed paste, then submit. When control mode can observe
      // the pane, wait for the paste's own render to go quiet instead of
      // trusting a fixed delay (see waitForPasteSettle). The fixed delays —
      // including the longer one-shot first-delivery value, because the TUI may
      // still be completing its final redraw even though the prompt already
      // matched — remain the fallback when output cannot be observed.
      const fallbackMs = this.firstDeliveryDelay.consume();
      if (fallbackMs > NORMAL_ENTER_SETTLE_MS) {
        this.logger.debug({ fallbackMs }, "First delivery after ready — extending fallback settle delay");
      }
      let settle: PasteSettleResult;
      if (!handingOffToNativeQueue && windowId && this.controlClient) {
        settle = await waitForPasteSettle(this.controlClient, windowId, pasteStartedAt, fallbackMs);
      } else {
        // The codex native-queue handoff keeps its long-standing fixed timing:
        // that paste lands while the CLI is busy generating, so its output never
        // goes quiet and an adaptive wait would only ever hit the cap.
        await new Promise(r => setTimeout(r, fallbackMs));
        settle = { settleMs: fallbackMs, observedPostPasteOutput: false, capHit: false, usedFallback: true };
      }
      // #1405: a steer into a mode-switched composer (kiro TUI) is proven by the box alone — before the Enter it must
      // positively hold typed text, and after it be the empty placeholder again. The empty placeholder here means the
      // paste never reached the box; an unreadable box (a failed or late capture, a dialog) proves nothing: no Enter.
      // #2676: an ordinary message typed into the busy box is proven the same way.
      const steerComposerProof = handingOffToNativeQueue && !!this.backend?.readSteerComposer && tmuxAtWrite !== null;
      let humanComposerOwned = false;
      let steerEnterDeadline = Infinity;
      if (steerComposerProof) {
        const deadline = performance.now() + STEER_PASTE_VISIBLE_MS;
        let before: { mode: SteerComposerMode; pane: string } | null = null;
        for (;;) {
          before = await this.steerComposerWithin(tmuxAtWrite!, deadline, steerCurrent);
          if (before !== null || !steerCurrent() || performance.now() >= deadline) break;
          await new Promise(r => setTimeout(r, Math.min(POST_ENTER_PROOF_POLL_MS, Math.max(0, deadline - performance.now()))));
        }
        if (!steerCurrent()) {
          // Written but not entered, and no longer this write's pane to judge: uncertain, never retried here.
          verdict.phase = "steer-paste";
          verdict.proof = "fenced-before-enter";
          return false;
        }
        // The caller's own receipt is inside the budget too: a reading whose continuation ran late is not used.
        if (performance.now() > deadline) return this.failDelivery(verdict, status, "steer-paste", "box-read-late");
        if (before?.mode !== "text") return this.failDelivery(verdict, status, "steer-paste", before === null ? "box-unread" : `box-still-${before.mode}`);
        if (!this.steerPasteIsOurs(before.pane, formatted)) return this.failDelivery(verdict, status, "steer-paste", "box-not-this-paste");
        const shown = this.backend?.readSteerComposerText?.(before.pane)?.replace(/\s+/g, " ").trim();
        humanComposerOwned = !!humanAttempt && shown === (controlAlias ? controlMarker : humanAttempt.marker ?? "[agend-human-id:" + humanAttempt.verificationId + "]");
        // …and so is the Enter: the key is sent only while the reading is still within it.
        steerEnterDeadline = deadline;
      }
      // #5068: a hand-off into a reader that counts queue entries (muse) is attributed in the box before the Enter: on a
      // capture after the paste, the box holds exactly this paste and nothing else (pasteShownAs: its whole text, never
      // a collapsed label). Otherwise no Enter: the paste is not shown to be ours. A queue entry later counts as this
      // delivery only when it is that same paste (signature.queueEntryIsOurs).
      if (boxIsThisPaste && tmuxAtWrite) {
        const backend = this.backend!, deadline = performance.now() + STEER_PASTE_VISIBLE_MS;
        let pane: string | null = null, late = false;
        for (;;) {
          try { pane = await tmuxAtWrite.capturePane(); } catch { pane = null; }
          if (!steerCurrent()) { verdict.phase = "handoff-paste"; verdict.proof = "fenced-before-enter"; return false; }
          // A read that came back after the deadline is not used, whatever it shows (#5068 review).
          if (performance.now() > deadline) { late = true; break; }
          if (pane !== null && boxIsThisPaste(pane)) break;
          if (performance.now() >= deadline) break;
          await new Promise(r => setTimeout(r, Math.min(POST_ENTER_PROOF_POLL_MS, Math.max(0, deadline - performance.now()))));
        }
        if (late || pane === null || !boxIsThisPaste(pane)) {
          return this.failDelivery(verdict, status, "handoff-paste", late ? "box-read-late" : pane === null || backend.readInputRow!(pane) === null ? "box-unread" : "box-not-this-paste");
        }
        signature.queueEntryIsOurs = entry => backend.pasteShownAs!(formatted, entry);
      }
      let enterAt = Date.now();
      const enterMono = performance.now();
      const steerEnterCurrent = () => steerCurrent() && performance.now() <= steerEnterDeadline;
      let inputHeld: EnterHeldReason | null = null;
      if (!(await this.sendDeliveryEnter("initial-submit", steerComposerProof || nativeOwner || boxIsThisPaste ? steerEnterCurrent : undefined, durableAttempt, (why) => { inputHeld = why; }, boxIsThisPaste))) {
        if (inputHeld) {
          // #2971: held in a tmux mode past the bound; M-2290: a recognised dialog on the pane. The paste may still be in
          // the CLI: keep it uncertain (Needs-you), never re-paste, never answer the dialog.
          verdict.phase = "submit-enter";
          // The merge of #2957/M-2290 (main) and the alpha's native holds: a tmux mode, a recognised dialog on a Linux pane,
          // and each native safety check say which.
          verdict.proof = inputHeld === "pane-in-mode" ? "pane-in-mode-held" : this.nativePaneLifecycle ? `native-input-${inputHeld}`
            : inputHeld === "dialog" ? "dialog-on-pane" : `input-held-${inputHeld}`;
          return false;
        }
        if ((steerComposerProof || nativeOwner) && !steerCurrent()) {
          verdict.phase = "submit-enter";
          verdict.proof = "fenced-before-enter";
          return false;
        }
        if (steerComposerProof && performance.now() > steerEnterDeadline) return this.failDelivery(verdict, status, "submit-enter", "pre-enter-deadline");
        return this.failDelivery(verdict, status, "submit-enter", "tmux-send-keys-failed");
      }
      this.commitPreInputQuotaHistory(pasteBaseline);
      // The proof's whole budget, from the Enter: every capture and dialog probe inside it, a late answer dropped.
      const steerProofDeadline = performance.now() + NATIVE_QUEUE_PASTE_VERIFY_MS + POST_ENTER_PROOF_WINDOW_MS;

      // Kiro's legacy TUI can swallow Enter while it is still processing a large
      // paste — not only during the post-ready redraw (#479): on slower hosts it
      // happens on ordinary deliveries too (v2.1.2 stable, WSL2 + tmux 3.4).
      // The busy confirmation below cannot be trusted to catch that: it accepts
      // ANY output after Enter, and the paste's own late render satisfies it, so
      // the message is confirmed ✅ while the text sits unsubmitted. Kiro has no
      // native input queue and a bare Enter is a no-op both at an empty prompt
      // and during generation (both verified live on kiro-cli 2.16.1), so the
      // defensive retry runs on EVERY delivery — which is also what the legacy
      // pasteText path has always done for queue-less backends. enterAt is
      // re-baselined to the second Enter so leftover paste-render output between
      // the two cannot be what "confirms" the submission.
      let enterRetry = false;
      // Not after a composer-proven steer: what a bare Enter does in kiro's TUI composer mid-turn is unverified, and the
      // box itself shows whether the one Enter took the text.
      if (!rawPaste && !steerComposerProof && this.backend?.requiresDeliveryEnterRetry?.() === true) {
        await new Promise(r => setTimeout(r, 1_000));
        const retryAt = Date.now();
        if (await this.sendDeliveryEnter("queue-less-defensive-retry", handOffOwner, undefined, undefined, boxIsThisPaste)) {
          enterAt = retryAt;
          enterRetry = true;
          this.logger.debug("Sent defensive Enter retry (queue-less TUI can swallow the first)");
        }
      }
      this.logger.debug({
        observedPostPasteOutput: settle.observedPostPasteOutput,
        settleMs: settle.settleMs,
        capHit: settle.capHit,
        usedFallback: settle.usedFallback,
        enterRetry,
      }, "Delivery settle telemetry");
      if (status) this.emit("message_delivered", status); // 👀

      // Busy queue-capable CLIs (codex) may accept paste without an idle→busy
      // transition. Do NOT probe for busy — a second bare Enter can mutate the
      // queue. Instead verify the paste actually landed in the pane (TUI redraw
      // can silently swallow it). Idle submissions keep the swallowed-Enter path.
      if (handingOffToNativeQueue) {
        await new Promise(r => setTimeout(r, NATIVE_QUEUE_PASTE_VERIFY_MS));
        if (steerComposerProof) {
          // #1405: the box is its empty placeholder again — "steer" (taken into the turn), "queue" (the user switched
          // mode meanwhile: held for the turn's end) or "idle" (the turn over: it started one) — with no dialog and the
          // same spawn and window. Kiro paints late, so a bounded poll on a monotonic deadline. Still not empty: the
          // Enter did not take it — uncertain, never re-pasted and never sent another Enter. Every capture and dialog
          // probe runs inside the budget set at the Enter; the deadline and this write's fence are asked again,
          // synchronously, right before it is accepted.
          const deadline = steerProofDeadline;
          for (;;) {
            const look = await this.steerComposerWithin(tmuxAtWrite!, deadline, steerCurrent);
            const after = look?.mode;
            if (after === "steer" || after === "queue" || after === "idle") {
              const probe = await withinMs(this.probeBlockingDialog(), deadline - performance.now());
              if (probe?.state === "clear" && performance.now() <= deadline && steerCurrent() && this.getWindowId() === windowId) {
                if (humanComposerOwned) signature.humanPositive?.(after === "steer" ? "composer-empty-steer"
                  : after === "queue" ? "composer-empty-queue" : "composer-empty-idle");
                verdict.phase = steer ? "steer-accepted" : "composer-accepted";
                verdict.proof = `${steer ? "steer" : "handoff"}-composer-${after}`;
                verdict.roomInputQueued = after === "queue";
                if (status) this.emit("message_confirmed", status); // ✅ taken from the box
                return true;
              }
            }
            if (performance.now() >= deadline) break;
            await new Promise(r => setTimeout(r, Math.min(POST_ENTER_PROOF_POLL_MS, Math.max(0, deadline - performance.now()))));
          }
          if (!steerCurrent()) {
            verdict.phase = "steer-proof";
            verdict.proof = "fenced";
            return false;
          }
          this.logger.warn("Steer: the composer was not shown empty after the Enter in time — outcome uncertain, not re-sent");
          verdict.phase = "steer-proof";
          verdict.proof = "composer-not-emptied";
          return false;
        }
        const proof = await this.confirmSubmitted(signature, pasteBaseline);
        if (proof === "submitted") {
          // ✅ native queue accepted — unless it is on record (#3030): then ✅ waits for the turn that takes it.
          if (status && !verdict.handoff) this.emit("message_confirmed", status);
          return true;
        }
        if (proof === "unverifiable") {
          // Our text is on the pane but cannot be shown to have left the input
          // row — either the backend exposes no input row (only /steer reaches
          // this path on such a backend) or the pre-paste pane was unreadable.
          // For Codex, this can also mean its current layout is not a trusted
          // input/queue frame. Do not turn that uncertainty into a false ✅.
          if (this.backend?.isDeliveryInputReadyPane) {
            this.logger.warn({ phase: "native-queue-proof", proof },
              "Codex native-queue outcome uncertain — not re-pasting or confirming");
            verdict.phase = "native-queue-proof";
            verdict.proof = proof;
            return false;
          }
          // A steer into a busy pane of a CLI with no input-row reader (claude-code, grok and muse before their readers): it can never be shown to
          // have left the input row, and the idle→busy edge that proves an ordinary submission cannot exist in a pane that
          // is already busy. What it CAN show, and what is enough to call the steer accepted, is its own trusted unique
          // marker on the pane after the one Enter — with the dialog, spawn and window unchanged (#1197).
          if (steer && signature.unique && !this.backend?.getBottomReadyPattern?.()
            && await this.steerMarkerAccepted(signature, pasteBaseline, spawnAtWrite, windowId)) {
            verdict.phase = "steer-accepted";
            verdict.proof = "steer-marker-on-pane";
            if (status) this.emit("message_confirmed", status); // ✅ accepted into the live turn
            return true;
          }
          // Re-pasting on a backend without structured Codex pane evidence
          // would risk duplication; retain its legacy best-effort behavior.
          this.logger.warn("Paste reached the pane but could not be verified as submitted — accepting without proof");
          verdict.phase = "best-effort-submission";
          verdict.proof = "unverified";
          if (status && !verdict.handoff) this.emit("message_confirmed", status); // ✅ (best-effort; on record: when taken, #3030)
          return true;
        }

        // raw_paste has no unique marker and is not allowed to re-paste or
        // issue another Enter after its one committed submission attempt.
        if (rawPaste) {
          verdict.phase = "raw-paste-native-queue-proof";
          verdict.proof = proof;
          return false;
        }

        // Not submitted (or not provably submitted): fall back once to the
        // normal idle-gated path, which is the only one with a full
        // confirmation ladder. "stranded" is the case that used to be a silent
        // ✅ — the text was visible, so the old check called it delivered.
        this.logger.warn({ proof }, "Native-queue paste not confirmed as submitted — retrying via idle-gated delivery");
        // #3030: what follows is an idle submission (or a failure the caller reports): no longer a queued hand-off.
        if (verdict.handoff && !verdict.trackHandoff?.id) this.dropQueuedHandoff(verdict);
        verdict.handoff = undefined;
        verdict.roomInputQueued = false;
        if (windowId && this.controlClient && !(await this.controlClient.waitUntilIdle(windowId))) {
          verdict.phase = "native-queue-idle-wait";
          verdict.proof = "idle-wait-failed";
          return false;
        }

        // Re-read before doing anything: the CLI had a whole turn to flush its
        // queue while we waited, and the right recovery differs per outcome.
        // Re-pasting a payload that is STILL in the input row appends it to
        // itself — paste-buffer writes at the cursor — and the next Enter then
        // submits the message twice over. That is the trap this fix would walk
        // into if it treated "not confirmed" as one state.
        const settled = await this.confirmSubmitted(signature, pasteBaseline);
        if (settled === "submitted") {
          this.logger.info("Native-queue message submitted itself while we waited for idle");
          if (status) this.emit("message_confirmed", status); // ✅
          return true;
        }
        if (settled === "stranded") {
          // The text is already there in full: it needs submitting, not sending
          // again. The prompt is back now, so an Enter can land.
          this.logger.warn("Message still in the input row after idle — submitting the existing text instead of pasting it again");
          const strandedAt = Date.now();
          if (!(await this.sendDeliveryEnter("native-queue-stranded-submit", handOffOwner, undefined, undefined, boxIsThisPaste))) {
            return this.failDelivery(verdict, status, "native-queue-submit", "tmux-send-keys-failed");
          }
          // The recovery Enter can be accepted before Codex paints its new
          // transcript. One immediate capture is not a failure verdict: give
          // that echo/queue a bounded chance to appear, without re-pasting.
          const afterEnter = this.structuredInputEvidence()
            ? await this.lateCodexSubmissionProof(signature, pasteBaseline, true)
            : await this.confirmSubmitted(signature, pasteBaseline);
          if (afterEnter === "submitted") {
            if (status) this.emit("message_confirmed", status); // ✅
            return true;
          }
          // Deliberately NOT "or the pane went busy". This branch runs because
          // the text was still in the input row; if the recovery Enter was
          // swallowed too, the pane is busy with something else — a late redraw,
          // another turn's output — and treating that as proof re-confirms a
          // message nobody submitted. Output is corroboration; text sitting in
          // the input row is disqualifying, and disqualifying evidence wins.
          if (this.structuredInputEvidence() && afterEnter !== "stranded") {
            this.logger.warn({ phase: "native-queue-submit", proof: afterEnter, strandedAt },
              `${this.cliLabel()} recovery Enter outcome uncertain — no hard failure or duplicate paste`);
            verdict.phase = "native-queue-submit";
            verdict.proof = afterEnter;
            return false;
          }
          this.logger.error({ afterEnter, strandedAt }, "Stranded message could not be submitted by Enter");
          return this.failDelivery(verdict, status, "native-queue-submit", afterEnter);
        }

        // A structural box reader (claude-code, #1200) is in the same position as Codex once the turn has run: the
        // message may have been taken and its echo scrolled out, the queue drained, the box empty — or the capture
        // failed. None of that proves the paste was lost, so nothing short of positive evidence is a reason to paste
        // again (#1353 review); "unverifiable" used to, and could submit the message twice.
        if (this.backend?.isDeliveryInputReadyPane || this.backend?.readInputRow) {
          // In Codex a missing viewport echo is inconclusive, not a proof of
          // loss. Another paste could run the same request twice. Leave the
          // already-pasted delivery at 👀 and let the next observation decide.
          this.logger.warn({ phase: "native-queue-proof", proof: settled },
            `${this.cliLabel()} native-queue outcome uncertain — not re-pasting`);
          verdict.phase = "native-queue-proof";
          verdict.proof = settled;
          return false;
        }

        // "unproven": nothing of ours is on screen — the paste itself was lost,
        // so pasting it again cannot duplicate anything.
        const repasted = await this.tmux!.pasteBuffer(formatted);
        if (!repasted) {
          this.logger.error({
            tmuxError: this.tmux!.getLastPasteError?.() ?? "unknown tmux paste failure",
          }, "Idle-gated redelivery paste failed after native-queue silent loss");
          return this.failDelivery(verdict, status, "native-queue-redelivery", "tmux-paste-failed");
        }
        await new Promise(r => setTimeout(r, NORMAL_ENTER_SETTLE_MS));
        const retryAt = Date.now();
        if (!(await this.sendDeliveryEnter("native-queue-idle-redelivery", handOffOwner, undefined, undefined, boxIsThisPaste))) {
          return this.failDelivery(verdict, status, "native-queue-redelivery", "tmux-send-keys-failed");
        }
        if (windowId && this.controlClient) {
          if (await this.confirmAfterEnter(windowId, retryAt, signature, pasteBaseline, "native-queue-idle-redelivery-retry")) {
            if (status) this.emit("message_confirmed", status); // ✅
            return true;
          }
        } else if (await this.confirmSubmitted(signature, pasteBaseline) === "submitted") {
          if (status) this.emit("message_confirmed", status); // ✅
          return true;
        }
        this.logger.error("Idle-gated redelivery also failed after native-queue silent loss");
        return this.failDelivery(verdict, status, "native-queue-redelivery", "not-submitted");
      }

      if (windowId && this.controlClient && this.backend?.dropsEnterWhileBusy?.() === true) {
        // F2: output after Enter is necessary but not sufficient — the paste
        // must also have LEFT the input row.
        let submitted = await this.confirmSubmittedAfterEnter(windowId, enterAt, formatted);
        if (!submitted && signature.unique) {
          submitted = await this.kiroSubmissionEvidence(windowId, formatted, signature) === "submitted";
          if (!submitted) {
            // No output edge is not proof of a lost message. Leave the pane
            // lock before waiting through a long Kiro turn, so runtime dialog
            // handling can still make progress.
            if (status) this.emit("message_queued", status);
            return { kind: "kiro-pending", windowId, spawnGeneration: this.spawnGeneration, signature };
          }
        }
        if (!submitted && rawPaste) {
          // #1647: kiro paints output at once but its composer late, so one residue look right after Enter misreads a
          // paste it took. Keep looking within the confirmation's own budget from the Enter, under this write's fence;
          // never a second Enter (a raw command must not run twice).
          const taken = await this.rawPasteTakenOnPane(windowId, enterAt, enterMono, formatted, steerCurrent);
          if (!taken) {
            verdict.phase = "raw-paste-submit-proof";
            verdict.proof = "no-positive-acceptance-proof";
            return false;
          }
          verdict.proof = taken;
          submitted = true;
        }
        if (!submitted) {
          // Legacy system pastes have no unique envelope id. Preserve their
          // existing bounded retry until they can be tied to a specific turn.
          this.logger.warn("Message not submitted after Enter — waiting for the prompt, then re-sending Enter once");
          const promptBack = await this.waitForPaneReadyForDelivery(windowId, STRANDED_RETRY_READY_WAIT_MS);
          const retryAt = Date.now();
          if (promptBack && !(await this.sendDeliveryEnter("stranded-text-retry", handOffOwner, undefined, undefined, boxIsThisPaste))) {
            return this.failDelivery(verdict, status, "stranded-text-retry", "tmux-send-keys-failed");
          }
          submitted = promptBack && await this.confirmSubmittedAfterEnter(windowId, retryAt, formatted);
        }
        if (submitted) {
          if (status) this.emit("message_confirmed", status); // ✅
        } else {
          this.logger.error("Message pasted but never submitted (text still in the input row after Enter retry)");
          return this.failDelivery(verdict, status, "stranded-text-retry", "stranded");
        }
      } else if (windowId && this.controlClient) {
        // An idle delivery used to be judged by output alone: anything the pane
        // printed after Enter counted as "submitted". Waking a paused instance
        // breaks that — the CLI's final redraw arrives right as we press Enter,
        // so a swallowed Enter is confirmed by the redraw it was lost to, and
        // the message is never in a turn (#745 left this path on the old rule).
        //
        // Where the input row can be read, it decides: text still sitting there
        // is disqualifying and no amount of output may override it. Where it
        // cannot (a backend with no prompt pattern), the output signal remains
        // exactly as before — this must not regress backends we cannot read.
        // The attempt's owner (#1514 review): a confirmation fenced because the window was replaced must not be revived
        // by the late proof below on the replacement's pane.
        const ownerTmux = this.tmux, ownerGeneration = this.spawnGeneration;
        const owned = () => this.tmux === ownerTmux && this.spawnGeneration === ownerGeneration;
        const becameBusy = await this.confirmAfterEnter(
          windowId,
          enterAt,
          signature,
          pasteBaseline,
          "idle-to-busy-retry",
          !rawPaste,
        );
        if (becameBusy) {
          if (status) this.emit("message_confirmed", status); // ✅
          // A backend whose input row cannot be read was confirmed by "the pane printed something after Enter" — which a
          // redraw that wiped the paste also satisfies (#758). The outbox must not call that a submission proof.
          // A steer keeps its pre-#758 settlement (steer-accepted / positive submission proof): routing it into the
          // transcript-proof wait would hold a steer to `uncertain` whenever the CLI files no transcript marker (#1207 P2).
          if (!rawPaste && !steer && !this.canProveSubmission()) verdict.proof = "output-edge";
        } else if (!owned()) {
          // The window this delivery was pasted into was replaced while it was being confirmed: whether its CLI took
          // the message is unknown, and the new window's pane says nothing about it. Uncertain, never ✅ or ❌.
          this.logger.warn({ phase: "post-submit-proof" }, "Window replaced during submission proof — delivery outcome uncertain");
          verdict.phase = "post-submit-proof";
          verdict.proof = "window-replaced";
          return false;
        } else {
          const proof = this.structuredInputEvidence()
            ? await this.lateCodexSubmissionProof(signature, pasteBaseline, false, owned)
            : await this.confirmSubmitted(signature, pasteBaseline, owned);
          if (proof === "submitted" && owned()) {
            if (status) this.emit("message_confirmed", status);
            return true;
          }
          if (!owned()) {
            this.logger.warn({ phase: "post-submit-proof" }, "Window replaced during submission proof — delivery outcome uncertain");
            verdict.phase = "post-submit-proof";
            verdict.proof = "window-replaced";
            return false;
          }
          if (this.structuredInputEvidence() && proof !== "stranded") {
            // This is the observed #910 race: the CLI processed the message
            // although its echo had not appeared within the proof window. A
            // missing viewport signature cannot establish non-delivery; keep
            // 👀 and never emit the sender's hard ❌ or re-paste blindly.
            this.logger.warn({ phase: "post-submit-proof", proof },
              `${this.cliLabel()} delivery outcome uncertain — no hard failure or duplicate paste`);
            verdict.phase = "post-submit-proof";
            verdict.proof = proof;
            return false;
          }
          this.logger.error({ phase: "post-submit-proof", proof }, "Message remains unsubmitted after Enter retry");
          return this.failDelivery(verdict, status, "post-submit-proof", proof);
        }
      } else {
        // No control client means a raw command has no acceptance proof. The
        // write-ahead Enter fence keeps it uncertain after this point; never
        // send a second Enter that could execute a command twice.
        if (rawPaste) {
          verdict.phase = "raw-paste-submit-proof";
          verdict.proof = "unverified";
          return true;
        }
        // No control client to observe output: fall back to the legacy double-Enter.
        await new Promise(r => setTimeout(r, 1000));
        await this.sendDeliveryEnter("unobserved-defensive-retry", handOffOwner, undefined, undefined, boxIsThisPaste);
        if (status) this.emit("message_confirmed", status); // ✅ (best-effort)
      }
      return true;
    }

    this.logger.error("Message delivery failed after retries — window not ready");
    return this.failDelivery(verdict, status, "paste", "retry-budget-exhausted");
  }

  /**
   * The single place a pasted message is judged submitted, shared by the
   * native-queue handoff, the idle-gated redelivery and the system pastes.
   *
   * It replaces three divergent weak checks, the weakest of which accepted "the
   * pasted text is visible somewhere in the pane". That one was satisfied BY
   * the failure it was meant to catch: text stranded in the input row is on
   * screen, so a message nobody submitted was confirmed ✅ with no warning
   * anywhere. Evidence is weighed in order of what it can prove, and the
   * disqualifying evidence is checked first.
   */
  /**
   * Whether this backend exposes an input row we can actually read, i.e. whether
   * confirmSubmitted can ever return a verdict stronger than a guess.
   *
   * This is a property of the BACKEND, not of one delivery's verdict. Keying the
   * output-signal fallback off the verdict instead let codex — which can be read
   * — fall back to "the pane printed something" whenever a paste left no trace,
   * which is the same false confirmation one layer down.
   */
  /**
   * The acceptance evidence for a steer whose input row cannot be read: a FRESH capture shows this delivery's trusted unique
   * marker more often than the pre-paste baseline did, no blocking dialog owns the pane, and it is still the spawn and the
   * window the paste went into. (The marker is the `message_id:` value AgEnD put in the handoff metadata — never text
   * scanned out of a body — so an older or quoted line cannot match it.)
   */
  private async steerMarkerAccepted(
    signature: SubmissionSignature,
    baseline: PaneEvidence | null,
    spawnGeneration: number,
    windowId: string | undefined,
  ): Promise<boolean> {
    if (!this.tmux) return false;
    let pane: string;
    try { pane = await this.tmux.capturePane(); } catch { return false; }
    // "More often than before the paste" needs a before: a baseline that could not be read is not a count of zero.
    if (!baseline || this.paneEvidence(pane, signature).payload <= baseline.payload) return false;
    const dialogClear = (await this.probeBlockingDialog()).state === "clear";
    // Asked last, after every await: the read evidence is only worth anything for the pane it was read from.
    return dialogClear && this.spawnGeneration === spawnGeneration && this.getWindowId() === windowId;
  }

  private canProveSubmission(): boolean {
    return this.readsInput();
  }

  /** Positive submission retires the startup transient guard for this spawn. */
  private submittedProof(): SubmitProof {
    if (this.inputTransientGuardGeneration === this.spawnGeneration) {
      this.inputTransientGuardGeneration = null;
    }
    return "submitted";
  }

  /**
   * Decide a submission after an Enter, with one bounded retry.
   *
   * Backends we can read must SHOW the text left the input row: neither a
   * strand nor a vanished paste may be upgraded to success by output, because
   * the output that would do the upgrading is usually the very redraw the Enter
   * was lost to. Backends we cannot read keep the legacy output signal — there
   * is nothing better available for them, and taking it away would fail every
   * one of their deliveries.
   *
   * One ladder, used by every post-Enter confirmation, so an escape hatch
   * cannot reappear in just one of them (it did: three copies, two of which
   * still confirmed on output alone).
   */
  private async confirmAfterEnter(
    windowId: string,
    enterAt: number,
    signature: SubmissionSignature,
    baseline: PaneEvidence | null,
    retryPhase: string,
    allowRecoveryEnter = true,
  ): Promise<boolean> {
    // The window this confirmation is about (#1490). The waits below can span a recoverWindow, which replaces
    // this.tmux with a new TmuxManager, so its identity (with the spawn generation) is the fence. A recovery Enter or
    // a proof taken after that would be about another window: the fence goes down to the write
    // (sendDeliveryEnterAfterAvailability asks it last, right before the key) and into every proof, which asks it
    // before its capture and again before judging what it read (#1514 review) — so a replacement during a capture
    // can neither confirm this delivery nor run a proof's side effects.
    const generation = this.spawnGeneration, tmux = this.tmux;
    const current = () => this.spawnGeneration === generation && this.tmux === tmux;
    const proofNow = () => this.confirmSubmitted(signature, baseline, current);
    if (!this.canProveSubmission()) {
      let busy = (await this.confirmBusyAfterEnter(windowId, enterAt)) && current();
      if (!busy) {
        if (!allowRecoveryEnter || !current()) return false;
        this.logger.warn("No idle→busy transition after Enter — re-sending Enter once");
        const retryAt = Date.now();
        if (!(await this.sendDeliveryEnter(retryPhase, current))) return false;
        busy = (await this.confirmBusyAfterEnter(windowId, retryAt)) && current();
      }
      return busy;
    }

    if (this.structuredInputEvidence()) {
      // Codex's first post-wake redraw may hide the echo for a few seconds.
      // Absence from a viewport is NOT proof the paste was lost, so only a
      // positively identified strand authorizes another Enter. Never re-paste
      // here: the CLI may already be processing the unique message_id.
      let proof: SubmitProof = "unproven";
      const firstDeadline = Date.now() + POST_ENTER_PROOF_WINDOW_MS;
      // A structural box reader (claude-code) sees its box still holding the paste for a moment after an Enter it did
      // take — Claude paints the submit late (captured live on 2.1.293: ~40 captures in a row). So for it a strand
      // proves a swallowed Enter only once it outlasts the window; an early one is polled through. Codex keeps its rule.
      const strandMustPersist = !!this.backend?.readInputRow;
      for (;;) {
        proof = await proofNow();
        if (!current()) return false;
        if (proof === "submitted") return true;
        if ((proof === "stranded" && !strandMustPersist) || Date.now() >= firstDeadline) break;
        await new Promise(r => setTimeout(r, POST_ENTER_PROOF_POLL_MS));
      }
      if (proof !== "stranded" || !allowRecoveryEnter) return false;
      // A retained post-Enter frame can still hold the paste while Codex is already
      // submitting it. Readiness may stay false for the whole new turn (#3578):
      // keep asking the same positive judge rather than waiting out its 30s cap.
      // A strand, output alone or an unreadable frame never stops this wait, and
      // only actual readiness can authorize the existing recovery Enter below.
      let waiting = true;
      const observed = { proof: proof as SubmitProof };
      let ready: boolean | "stopped";
      try {
        ready = await this.waitForPaneReadyForDelivery(windowId, STRANDED_RETRY_READY_WAIT_MS, async () => {
          if (!current()) return true;
          observed.proof = await this.confirmSubmitted(signature, baseline, () => waiting && current());
          return !current() || observed.proof === "submitted";
        });
      } finally {
        // An in-flight read can outlive the wait deadline. It must not settle a
        // receipt or retire an input guard after this observation was abandoned.
        waiting = false;
      }
      if (!current()) return false;
      if (observed.proof === "submitted") return true;
      if (ready !== true) return false;
      proof = await proofNow();
      if (!current()) return false;
      if (proof === "submitted") return true;
      if (proof !== "stranded") return false;
      if (!(await this.sendDeliveryEnter(retryPhase, current))) return false;
      const retryDeadline = Date.now() + POST_ENTER_PROOF_WINDOW_MS;
      for (;;) {
        proof = await proofNow();
        if (!current()) return false;
        if (proof === "submitted") return true;
        if (Date.now() >= retryDeadline) return false;
        await new Promise(r => setTimeout(r, POST_ENTER_PROOF_POLL_MS));
      }
    }

    if (await proofNow() === "submitted" && current()) return true;
    if (!current()) return false;

    // Retry once the prompt is back — an Enter sent into a mid-redraw TUI is
    // how we got here. Then poll briefly rather than judging on one capture:
    // the key takes a moment to be digested, and a single early look would
    // report a failure for a message that did go out.
    if (!allowRecoveryEnter) return false;
    this.logger.warn("Enter did not submit — waiting for the prompt, then re-sending once");
    if (!(await this.waitForPaneReadyForDelivery(windowId, STRANDED_RETRY_READY_WAIT_MS))) return false;
    if (!(await this.sendDeliveryEnter(retryPhase, current))) return false;
    const deadline = Date.now() + POST_ENTER_PROOF_WINDOW_MS;
    for (;;) {
      const proof = await proofNow();
      if (!current()) return false;
      if (proof === "submitted") return true;
      if (Date.now() >= deadline) return false;
      await new Promise(r => setTimeout(r, POST_ENTER_PROOF_POLL_MS));
    }
  }

  private async confirmSubmitted(
    signature: SubmissionSignature, baseline: PaneEvidence | null, owned?: () => boolean,
  ): Promise<SubmitProof> {
    // `owned`: the attempt's window fence (#1514 review), asked before the capture and again before judging it —
    // judging can retire the spawn's input guard, so a capture of a replaced window must not even be judged.
    if (!this.tmux || (owned && !owned())) return "unproven";
    let pane: string | null = null;
    try { pane = await this.tmux.capturePane(); } catch { /* the transcript may still say */ }
    if (owned && !owned()) return "unproven";
    if (signature.transcript?.validate && !await signature.transcript.validate()) return "unproven";
    if (owned && !owned()) return "unproven";
    const onPane = pane === null ? "unproven" : this.judgeSubmission(pane, signature, baseline);
    if (onPane === "submitted") return onPane;
    const t = signature.transcript;
    const found = await this.transcriptLook(signature);
    if (t?.validate && !await t.validate()) return "unproven";
    // One synchronous stretch from here: the fence is asked after the last await, and only then is the hit kept and the
    // spawn's guard retired — a stop or respawn that lands between the look and this line leaves both untouched.
    if (!found || !t?.current() || (owned && !owned())) return onPane;
    if (!t.provenBy) { t.provenBy = found; t.onProof?.(found); }
    return this.submittedProof();
  }

  /**
   * The CLI's transcript, from this attempt's checkpoint, holds this delivery's exact marker: a user entry (read), an
   * entry Claude absorbed mid-turn, or one it queued (taken into its queue). Any of them is the CLI having taken the
   * message, so it outranks the pane — including a box that still shows the paste a moment after Enter (Claude paints
   * the submit late, captured live on 2.1.293), which on its own reads as a strand. Positive only; never a downgrade.
   */
  private async transcriptLook(signature: SubmissionSignature): Promise<TranscriptMarkerKind | null> {
    const t = signature.transcript;
    if (!t || !t.current()) return null;
    if (t.provenBy) return t.provenBy;
    const found = await t.reader.look();
    // No side effect here: the caller keeps the hit and retires the guard only after its own fence check.
    return found === "user" || found === "absorbed" || found === "queued" ? found : null;
  }

  /**
   * A write's transcript proof: bounded looks from its checkpoint, fenced to the write — its spawn and launch, a stop,
   * and the caller's own fence — so a look that lands after any of them is never used (#1380 review).
   */
  private transcriptProofFor(
    checkpoint: DurableTranscriptCheckpoint,
    needle: TranscriptNeedle,
    spawnAtWrite: number,
    stillCurrent: (() => boolean) | undefined,
    onProof: (kind: TranscriptMarkerKind) => void,
  ): NonNullable<SubmissionSignature["transcript"]> {
    if (this.nativePaneLifecycle && !checkpoint.runtime) throw Error("Native proof cannot read a coordinator-local transcript path");
    const launchAtWrite = this.launchFenceEpoch;
    return {
      reader: checkpoint.runtime ? this.nativeTranscriptReader(checkpoint.runtime, needle)
        : new TranscriptDeltaReader(checkpoint.path, checkpoint.offset, checkpoint.backend, needle, checkpoint.ownedCodex?.identity, checkpoint.ownedCodex?.retire),
      current: () => !this.deliveryWritesStopping && this.spawnGeneration === spawnAtWrite
        && this.launchFenceEpoch === launchAtWrite && (stillCurrent?.() ?? true)
        && (!checkpoint.runtime || this.nativePaneLifecycle?.current(checkpoint.runtime) === true)
        && (checkpoint.ownedCodex?.current() ?? true),
      validate: checkpoint.ownedCodex?.validate,
      onProof,
    };
  }

  private nativeTranscriptReader(reference: RuntimeTranscriptReference, needle: TranscriptNeedle): ReturnType<NativePaneLifecycle["proofReader"]> {
    if (!this.nativePaneLifecycle || !this.nativePaneLifecycle.current(reference)) throw Error("Native delivery transcript owner is unavailable");
    return this.nativePaneLifecycle.proofReader(reference, needle);
  }

  /** A footer observation authorizes only this pre-write delta under this exact pane/launch. No persisted lease. */
  private async bindCodexRawPaste(windowId: string, stillCurrent: () => boolean): Promise<(DeliveryTranscriptCheckpoint & { sessionId: string }) | null> {
    const tmux = this.tmux, backend = this.backend, owner = this.interactionOwner();
    if (this.nativePaneLifecycle || !tmux || !backend?.readRawPasteSession) return null;
    let retired = false;
    const current = () => {
      if (!retired && stillCurrent() && this.tmux === tmux && this.backend === backend && tmux.getWindowId() === windowId
        && sameInteractionOwner(owner, this.interactionOwner()) && !this.deliveryWritesStopping) return true;
      retired = true;
      return false;
    };
    const observe = async () => {
      if (!current() || await tmux.paneInMode?.() === true || !current()) return null;
      const pane = await tmux.capturePane().catch(() => null);
      if (!current() || pane === null || this.ownSwitch
        || this.deliveryBlockingDialogs().some(dialog => Daemon.dialogMatches(dialog, pane))) return null;
      return backend.readRawPasteSession!(pane);
    };
    const before = await observe();
    if (!before || !current()) return null;
    const file = await checkpointCodexPane(before.sessionsDir, before.sessionId, this.config.working_directory || process.cwd());
    if (!file || !current()) return null;
    const validate = async () => {
      if (!current()) return false;
      const first = await observe();
      if (!first || first.sessionId !== before.sessionId || first.sessionsDir !== before.sessionsDir || !current()
        || !await file.validateFile() || !current()) { retired = true; return false; }
      const last = await observe();
      if (!last || last.sessionId !== before.sessionId || last.sessionsDir !== before.sessionsDir || !current()) {
        retired = true; return false;
      }
      return true;
    };
    if (!await validate()) return null;
    return { backend: "codex", path: file.path, offset: file.offset, sessionId: file.sessionId,
      ownedCodex: { identity: file.identity, current, validate, retire: () => { retired = true; } } };
  }

  /** The CLI this daemon drives, for log lines shared by every backend ("claude-code", "codex", …). */
  private cliLabel(): string {
    return this.config.backend ?? this.backend?.binaryName ?? "CLI";
  }

  /**
   * The verdict one snapshot supports — the live viewport, or (for a unique signature) the scrollback a late proof
   * reads. One judge for both, so a history read cannot vouch for what the live one refuses: an unreadable box, or our
   * text still in it (#1353 review).
   */
  private judgeSubmission(pane: string, signature: SubmissionSignature, baseline: PaneEvidence | null): SubmitProof {

    // Without a way to tell the input row from the transcript, "the text is on
    // screen" cannot distinguish submitted from stranded — that ambiguity IS
    // the bug. Such a backend gets an explicit verdict rather than a guess:
    // "unverifiable" (something of ours appeared, but not provably out of the
    // input row) or "unproven" (nothing of ours appeared, so the paste itself
    // was lost). The caller keeps that backend's existing best-effort handling
    // for the first and recovers on the second, which is what it did before —
    // the fix here is for backends that CAN be read, not a new guess for those
    // that cannot.
    if (!this.readsInput()) {
      const seen = this.paneEvidence(pane, signature);
      if (signature.unique && seen.payload > 0) return "unverifiable";
      return seen.payload > (baseline?.payload ?? Infinity) || seen.queued > (baseline?.queued ?? Infinity)
        ? "unverifiable"
        : "unproven";
    }
    const after = this.paneEvidence(pane, signature);

    // A Codex layout without its current input/footer pair may show a quoted
    // or historical `›` row. Unless its active Working banner corroborates a
    // real turn, text on that unknown screen cannot prove it left stdin.
    if (this.backend?.isDeliveryInputReadyPane
      && !this.backend.isDeliveryInputReadyPane(pane)
      && !this.backend.getBusyPattern?.()?.test(pane)) {
      return after.payload > 0 ? "unverifiable" : "unproven";
    }
    // A structural reader (claude-code) that finds no input box on this screen — a dialog in front of it, a layout it
    // does not know — cannot place our text on either side of the box: the same verdicts as a readerless backend.
    if (this.backend?.readInputRow && !after.inputReadable) {
      return after.payload > 0 ? "unverifiable" : "unproven";
    }

    // 1. Disqualifying evidence, checked FIRST and never overridden by the
    //    corroborating evidence below: our text is sitting in the input row, so
    //    it was not submitted — whatever else is on screen.
    //
    //    It must be OUR text. A unique signature settles that on its own; a
    //    body-derived one cannot, so it is only attributed to this delivery
    //    when the input row did not already show it before we pasted.
    //    Otherwise an older stranded message with the same opening would be
    //    read as ours, we would press Enter to "recover" it, and the turn IT
    //    starts would confirm a message that never reached the pane.
    //
    //    Structured evidence (Claude's box and Codex's current input/footer pair) requires both snapshots to be READ.
    //    An unreadable baseline says nothing about what the box held; treating it as empty would claim an older draft
    //    as ours and press Enter on it (#1353/#1359). Codex's native warning viewer can ignore the paste and first Enter,
    //    then reveal an older draft when the user dismisses it. Row-only backends retain their existing attribution.
    const attributable = baseline != null
      && (!this.structuredInputEvidence() || (baseline.inputReadable && after.inputReadable));
    if (after.strandedInput && (signature.unique || (attributable && baseline!.strandedInput === false))) return "stranded";
    //    A paste the CLI shows collapsed carries no signature at all. One the box did not hold before we pasted is
    //    ours, and it is still in the box — whatever echo or output is on screen (#1200).
    if (attributable && after.collapsedPastes > baseline!.collapsedPastes) return "stranded";
    //    Something sits in the box that cannot be attributed either way. Only a unique signature seen outside the box
    //    (below) can still prove this delivery; nothing else on screen may.
    const unattributedResidue = !attributable && (after.strandedInput || after.collapsedPastes > 0);

    //    M-3098: this delivery's own lead marker shown as TAKEN above the box — a Grok echo's first row, or its queue.
    //    Grok cuts an echo to three rows, so the trailing message_id never shows after Enter; the marker always does.
    //    Placed after the strand checks: text of ours still in the box (or its collapsed paste) outranks it.
    if (signature.takenMarker && after.inputReadable && this.backend?.readTakenMarkers?.(pane).includes(signature.takenMarker)) {
      signature.humanPositive?.("unique-id-pane");
      return this.submittedProof();
    }

    // 2. Positive evidence. A unique signature needs no baseline: no earlier
    //    message can carry this delivery's message_id, so finding it outside
    //    the input row is proof in itself — which also means a momentary
    //    failure to read the pane BEFORE pasting cannot turn a delivered
    //    message into a re-paste.
    if (signature.unique && after.payload > 0) {
      if (after.inputReadable) signature.humanPositive?.("unique-id-pane");
      return this.submittedProof();
    }
    if (unattributedResidue) return "unverifiable";

    // 3. Otherwise the evidence must be NEW relative to the pane as it was
    //    before we pasted: a queue marker left by an earlier message, or an
    //    older transcript entry that opens the same way, are on screen either
    //    way and would otherwise confirm a paste that never landed.
    if (baseline) {
      // A queue is new only against a box that was read before the paste (a reader backend): an unreadable baseline
      // says nothing about whether the queue was already there.
      if (after.queued > baseline.queued && (!this.backend?.readInputRow || baseline.inputReadable) && this.queueGrowthIsOurs(baseline, after, signature)) return this.submittedProof();
      if (after.payload > baseline.payload) return this.submittedProof();
      // 4. Nothing new of ours anywhere: the paste was swallowed by a redraw.
      return "unproven";
    }

    // No baseline and nothing that identifies this delivery on its own. "The
    // paste was lost" is a guess, not a finding, and acting on it re-pastes a
    // message that may well have been submitted — so say the evidence is
    // missing instead of inventing a verdict.
    this.logger.warn("Could not read the pane before pasting — this delivery cannot be verified either way");
    return "unverifiable";
  }

  /** Only positive echo/queue evidence may turn an ambiguous Codex write into ✅. */
  private async lateCodexSubmissionProof(
    signature: SubmissionSignature, baseline: PaneEvidence | null, waitThroughStranded = false, owned?: () => boolean,
  ): Promise<SubmitProof> {
    const deadline = Date.now() + CODEX_LATE_PROOF_MS;
    let proof: SubmitProof = "unproven";
    for (;;) {
      if (owned && !owned()) return "unproven";
      proof = await this.confirmSubmitted(signature, baseline, owned);
      // Ordinary idle-path proof may return a strand immediately. After a
      // native-queue recovery Enter, though, it can be the previous frame
      // still on screen; only a strand that survives the bounded repaint
      // window proves that Enter was swallowed.
      if (proof === "submitted" || (proof === "stranded" && !waitThroughStranded)) return proof;
      if (signature.unique && this.tmux?.capturePaneWithHistory) {
        try {
          // Scrollback can hold the echo the viewport lost — but it is judged exactly like the viewport: a box that
          // cannot be read, or that still holds our text, is never upgraded by an echo further up.
          const history = await this.tmux.capturePaneWithHistory(300);
          if (owned && !owned()) return "unproven";
          if (this.judgeSubmission(history, signature, baseline) === "submitted") return this.submittedProof();
        } catch { /* a failed history read proves neither delivery nor loss */ }
      }
      if (Date.now() >= deadline) return proof;
      await new Promise(r => setTimeout(r, POST_ENTER_PROOF_POLL_MS));
    }
  }

  /**
   * What the pane currently shows of a given message. Taken once before the
   * paste and once after, so confirmSubmitted can require a NEW marker or a NEW
   * echo rather than accepting whatever was already there.
   */
  private codexInputOccupied(pane: string): boolean {
    const backend = this.backend, prompt = backend?.getBottomReadyPattern?.();
    return backend?.binaryName === "codex" && backend.ownsComposerRows?.(pane) === true && !!prompt
      && strandedAgendMessageInInput(pane, prompt);
  }

  private async capturePaneEvidence(signature: SubmissionSignature): Promise<PaneEvidence | null> {
    if (!this.tmux) return null;
    const owner = this.tmux, window = owner.getWindowId?.(), spawn = this.spawnGeneration, fence = this.launchFenceEpoch, launch = this.launchAttempt;
    // Bounded re-probe: a capture that fails here costs the delivery its only
    // "before" picture, and a momentary failure should not decide anything.
    for (let attempt = 1; attempt <= BASELINE_CAPTURE_ATTEMPTS; attempt++) {
      try {
        const pane = await this.tmux!.capturePane();
        const evidence = this.paneEvidence(pane, signature);
        if (this.codexInputOccupied(pane)) evidence.unsubmittedAgendInput = true;
        if (owner === this.tmux && window === owner.getWindowId?.() && spawn === this.spawnGeneration && fence === this.launchFenceEpoch && launch === this.launchAttempt) {
          const counts = this.paneQuotaPatterns().map(ep => ({ key: Daemon.errorPatternKey(ep), count: Daemon.countOccurrences(ep.pattern, pane) }));
          if (counts.length) evidence.quotaHistory = { spawn, fence, attempt: launch, tmux: owner, window, counts, marker: signature.value, occurrences: evidence.payload };
        }
        const input = this.inputRegion(pane);
        if (input && agendMessageInInput(input.text)) {
          this.logger.warn("An unsubmitted message is already in the input row");
        }
        return evidence;
      } catch {
        if (attempt < BASELINE_CAPTURE_ATTEMPTS) await new Promise(r => setTimeout(r, BASELINE_CAPTURE_RETRY_MS));
      }
    }
    // Still unreadable: confirmSubmitted falls back to evidence that stands on
    // its own (a unique message_id) and refuses to guess without it.
    this.logger.warn("Could not read the pane before pasting — no baseline for this delivery");
    return null;
  }

  /**
   * #5068: queue growth counts as this delivery. For a reader that counts entries (muse): both counts known, exactly one
   * entry more, and that last entry is this paste as shown in the box before the Enter — never a count alone, which a
   * clipped queue later revealed whole, or another sender's entry, would also raise. Other readers: unchanged.
   */
  private queueGrowthIsOurs(baseline: PaneEvidence, after: PaneEvidence, signature: SubmissionSignature): boolean {
    if (!after.queueCounted && !baseline.queueCounted) return true;
    return baseline.queueKnown && after.queueKnown && after.queued === baseline.queued + 1
      && after.queueTail !== null && signature.queueEntryIsOurs?.(after.queueTail) === true;
  }

  private paneEvidence(pane: string, signature: SubmissionSignature): PaneEvidence {
    const input = this.inputRegion(pane);
    // A structural box reader vouches for the queue itself (InputBox.queued): a marker's words elsewhere on the pane —
    // a reply quoting it, an old block — are not a queue (#1169 review). Other backends count their marker rows.
    const marker = this.backend?.readInputRow ? null : this.backend?.getQueuedInputMarker?.();
    return {
      queued: this.backend?.readInputRow
        ? (input?.queued ? input.queuedEntries ?? 1 : 0)
        : marker ? pane.split(/\r?\n/).filter(row => marker.test(row)).length : 0,
      payload: countOccurrences(pane.replace(/\s+/g, ""), signature.value),
      strandedInput: input != null && inputShowsPastedText(input.text, signature.value),
      collapsedPastes: input?.collapsedPastes ?? 0,
      inputReadable: input != null,
      inputEmpty: input != null && input.text === "" && !input.collapsedPastes,
      queueKnown: input?.queueKnown !== false,
      queueCounted: input?.queueKnown !== undefined,
      queueTail: input?.lastQueuedEntry ?? null,
      steerComposer: this.backend?.readSteerComposer?.(pane) ?? null,
      busyInputReachesTurn: this.busyInputReachesTurn(pane),
    };
  }

  /**
   * The input box as it stands on this screen: the backend's structural reader when it has one (claude-code, #1200),
   * else the prompt-row heuristic (codex — only on a screen it vouches for — and kiro). null: no box to read here.
   */
  private inputRegion(pane: string): InputBox | null {
    if (this.backend?.readInputRow) return this.backend.readInputRow(pane);
    const prompt = this.backend?.getBottomReadyPattern?.();
    if (!prompt || (this.backend?.isDeliveryInputReadyPane && !this.backend.isDeliveryInputReadyPane(pane))) return null;
    const text = inputAreaText(pane, prompt);
    return text == null ? null : { text, collapsedPastes: 0 };
  }

  /** Whether this backend's input box can be read at all (a given screen may still have none). */
  private readsInput(): boolean {
    return !!this.backend?.readInputRow || !!this.backend?.getBottomReadyPattern?.();
  }

  /**
   * Backends whose pane evidence is structured (codex's input/footer pair, a structural box reader): there, our text
   * missing from the viewport is inconclusive — an echo can arrive late or scroll away — and never a loss to re-paste
   * over. Only text positively seen in the box (a strand) authorizes another Enter.
   */
  private structuredInputEvidence(): boolean {
    return !!this.backend?.isDeliveryInputReadyPane || !!this.backend?.readInputRow;
  }

  /**
   * What identifies THIS message on screen. The routing envelope carries a
   * message_id that no earlier transcript entry can share, so prefer it: the
   * body alone is not distinctive enough — short repeated instructions ("carry
   * on", a status ping) recur verbatim, and an older copy would vouch for a
   * paste that never landed. System pastes carry no envelope and fall back to
   * the body signature, which the baseline comparison still ties to this paste.
   */
  private submissionSignature(formatted: string, trustedId?: string, verification = false, dialect: "legacy" | "compact" = "legacy"): SubmissionSignature {
    // The id must come from the message's own metadata, never from scanning the
    // rendered text: agents and users discuss message ids in the body all the
    // time ("check message_id: abc"), and a body-scanned value would match an
    // older transcript entry quoting the same thing — then be trusted as unique
    // and confirm a paste that never landed. Only the value AgEnD itself put in
    // the handoff metadata identifies THIS delivery.
    const id = trustedId?.trim();
    if (id) return { value: verification ? humanReceiptMarker(id, dialect).slice(1, -1) : "message_id:" + id, unique: true };
    return { value: pastedTextSignature(formatted), unique: false };
  }

  /**
   * Paste + submit + confirm for the SYSTEM messages that used to go out via
   * tmux.pasteText: one Enter (two for queue-less backends) and no verification
   * at all, so a swallowed Enter left the notice sitting in the input row where
   * the next delivery submitted both as one message. Shares confirmSubmitted
   * with the delivery path — having one primitive is the point.
   *
   * Best effort by design: these notices must never fail a delivery or throw.
   * The caller already holds paneWriteLock.
   */
  /**
   * `guard` is for a paste that must not outlive the reason it was made (the continue nudge): `accept` judges the ONE
   * capture taken here — the same picture is the baseline, the expected-screen check and the idle check — and `current`
   * is asked again after every await that precedes a write, so a cancelled paste adds no further paste and no key
   * (the retries included). Without a guard it is exactly the old unconditional path.
   */
  private async submitSystemPaste(text: string, label: string, guard?: { current: () => boolean; accept: (pane: string) => boolean; beforePaste?: () => boolean }, admission?: () => void, pasteOutcome?: (outcome: "possibly-sent" | "not-sent") => void): Promise<boolean> {
    // Alpha (S-36, Prism #2989 P2): a NATIVE pane's system paste keeps the pane owner from before its first await
    // (#2958's fence, reverted on main for tmux panes) — a pane replaced while the paste awaits never takes its Enter.
    const native = !!this.nativePaneLifecycle;
    const ownerTmux = this.tmux, ownerGeneration = this.spawnGeneration, ownerFence = this.launchFenceEpoch;
    const ownerWindow = native ? ownerTmux?.getWindowId() : undefined;
    const owner = () => !native || (!!ownerTmux && !!ownerWindow && this.tmux === ownerTmux && ownerTmux.getWindowId() === ownerWindow
      && this.spawnGeneration === ownerGeneration && this.launchFenceEpoch === ownerFence && !this.deliveryWritesStopping);
    const current = guard || admission || native ? () => { admission?.(); return owner() && (guard?.current() ?? true); } : undefined;
    if (current && !current()) return false;
    if (!this.tmux) return false;
    const signature = this.submissionSignature(text);
    let baseline: PaneEvidence | null;
    if (guard) {
      let pane: string;
      try { pane = await this.tmux.capturePane(); } catch { return false; }
      if (!current!() || !guard.accept(pane)) return false;
      baseline = this.paneEvidence(pane, signature);
      if (native && this.backend?.binaryName === "codex") {
        const counts = this.paneQuotaPatterns().map(ep => ({ key: Daemon.errorPatternKey(ep), count: Daemon.countOccurrences(ep.pattern, pane) }));
        baseline.quotaHistory = { spawn: ownerGeneration, fence: ownerFence, attempt: this.launchAttempt, tmux: ownerTmux!, window: ownerWindow, counts, marker: signature.value, occurrences: baseline.payload };
      }
    } else {
      baseline = await this.capturePaneEvidence(signature);
    }
    if (current && !current()) return false;
    const pasteGeneration = this.spawnGeneration;
    const pastePane = this.tmux;
    pasteOutcome?.("possibly-sent");
    const pasted = current
      ? await pastePane.pasteBuffer(text, { guard: () => current() && (guard?.beforePaste?.() ?? true) })
      : await pastePane.pasteBuffer(text);
    if (!pasted) {
      if (pastePane.lastInputWasNotSent?.()) pasteOutcome?.("not-sent");
      this.logger.warn({ label }, "System paste failed to reach the pane");
      return false;
    }
    if (current && !current()) return false;
    this.rememberPaste(text, pasteGeneration);
    const acceptsDraft = pasteOutcome ? (pane: string) => {
      const input = this.inputRegion(pane);
      return !!input && !input.queued && !input.collapsedPastes
        && input.text.replace(/\s+/g, "") === text.replace(/\s+/g, "");
    } : undefined;
    await new Promise(r => setTimeout(r, NORMAL_ENTER_SETTLE_MS));
    if (!(await this.sendDeliveryEnter(label, current, undefined, undefined, acceptsDraft))) return false;
    this.commitPreInputQuotaHistory(baseline);

    let proof = await this.confirmSubmitted(signature, baseline);
    if (current && !current()) return false;
    // A structural box reader sees the paste in the box until the CLI digests the Enter (claude-code repaints a moment
    // later): give that a bounded window before calling it stranded or lost, as the delivery ladder does.
    if (this.backend?.readInputRow) {
      const deadline = Date.now() + POST_ENTER_PROOF_WINDOW_MS;
      while (proof !== "submitted" && Date.now() < deadline) {
        await new Promise(r => setTimeout(r, POST_ENTER_PROOF_POLL_MS));
        if (current && !current()) return false;
        proof = await this.confirmSubmitted(signature, baseline);
        if (current && !current()) return false;
      }
    }
    if (proof === "unverifiable") {
      if (this.backend?.isDeliveryInputReadyPane) {
        // A Codex screen without a structurally current input/footer pair is
        // not a successful snapshot restore. The old best-effort rule below
        // is only for backends that expose no readable input row at all.
        this.logger.warn({ label }, "Codex system paste could not be verified");
        return false;
      }
      // No input row to read: this backend gets exactly what the old pasteText
      // path gave it, including the unconditional second Enter for queue-less
      // TUIs that swallow the first. Narrowing that to one Enter on the grounds
      // that "the text is visible" would be the very inference this change
      // exists to remove — visible text is also what a strand looks like.
      if (this.systemPasteOptions().retryEnter) {
        await new Promise(r => setTimeout(r, 1_000));
        await this.sendDeliveryEnter(`${label}-defensive-retry`, current);
      }
      return true; // best effort, exactly as before — nothing here is verified
    }
    if (proof !== "submitted") {
      await new Promise(r => setTimeout(r, NORMAL_ENTER_SETTLE_MS));
      if (current && !current()) return false;
      const retryPhase = `${label}-retry`;
      if (this.structuredInputEvidence()) {
        // Both the retry delay and the Enter availability wait may outlive the
        // paste. Complete those waits BEFORE the last ownership/positive proof.
        if (!(await this.waitForInputTransientToClear(retryPhase))) return false;
        if (this.deliveryWritesStopping || (current && !current())) return false;
        proof = await this.confirmSubmitted(signature, baseline);
        if (this.deliveryWritesStopping || (current && !current())) return false;
        if (proof === "submitted") return true;
        if (proof !== "stranded") {
          this.logger.warn({ label, proof }, "System paste recovery input could not be attributed");
          return false;
        }
        // No further availability wait may invalidate this proof. The write
        // half retains the same stopping/admission fence immediately before IPC.
        if (!(await this.sendDeliveryEnterAfterAvailability(retryPhase, current, undefined, undefined, acceptsDraft))) return false;
      } else {
        // Row-only backends retain their ordinary availability wait and retry.
        if (!(await this.sendDeliveryEnter(retryPhase, current))) return false;
      }
      proof = await this.confirmSubmitted(signature, baseline);
      if (current && !current()) return false;
    }
    if (proof !== "submitted") {
      this.logger.warn({ label, proof }, "System paste may not have been submitted");
      return false;
    }
    return true;
  }

  /** A checkpoint can take time. The kill must prove the same name again after it. */
  private async retireSavedTmuxWindow(): Promise<void> {
    const windowIdFile = join(this.instanceDir, "window-id");
    if (!existsSync(windowIdFile)) return;
    const savedId = readFileSync(windowIdFile, "utf-8").trim();
    const oldWindow = new TmuxManager(this.tmuxSessionName, savedId);
    if (!await oldWindow.isWindowNamed(this.name)) return;
    this.startupAdmission?.();
    await this.checkpointSessionId();
    this.startupAdmission?.();
    const killed = await oldWindow.killWindowIfNamed(this.name);
    this.startupAdmission?.();
    if (killed) this.logger.info({ savedId }, "Killed old tmux window for fresh start");
  }

  /** Re-resolve this instance's tmux window by name (stale id after crash/respawn). */
  private async recoverWindow(): Promise<string | undefined> {
    const previousTmux = this.tmux;
    const recoveryOwner = this.interactionOwner();
    const recoveryCurrent = () => !this.runtimeMonitorsFrozen
      && sameInteractionOwner(recoveryOwner, this.interactionOwner());
    const previousWindowId = this.tmux?.getWindowId();
    try {
      const windows = await this.paneHost.listWindows(this.tmuxSessionName, this.controlClient);
      if (!recoveryCurrent() || this.tmux !== previousTmux) return undefined;
      const match = windows.find(w => w.name === this.name);
      if (!match) return undefined;
      this.tmux = this.paneHost.bind(
        this.tmuxSessionName,
        match.id,
        resolveTmuxLogicalSize(this.config.terminal),
        this.controlClient,
      );
      const recoveredTmux = this.tmux;
      this.writeWindowId(match.id);
      // The window we were talking to is gone; leaving it registered means the
      // control client re-resolves a dead id — one bounded read — on every
      // reconnect, for the life of the fleet process.
      if (previousWindowId && previousWindowId !== match.id) {
        this.controlClient?.unregisterWindow(previousWindowId);
      }
      await this.controlClient?.registerWindow(match.id);
      if (!recoveryCurrent() || this.tmux !== recoveredTmux) return undefined;
      this.bindInstanceStateOutputListener(match.id);
      this.logger.info({ windowId: match.id }, "Recovered window ID for message delivery");
      return match.id;
    } catch (retryErr) {
      this.logger.error({ err: retryErr }, "Failed to recover window for message delivery");
      return undefined;
    }
  }

  /**
   * Poll up to ~2s (200ms × 10) for the pane to emit output after `since`.
   *
   * A `false` here is not "no output" — it is read as **"the message was pasted but
   * never submitted"**, which re-sends Enter and then reports ❌ to the user. So a
   * false negative costs a possible double submit and a failure notice for a
   * message that actually arrived.
   *
   * That is exactly what a control-mode reconnect used to produce. `connect()`
   * drops every output timestamp, so `hasOutputSince` answers `false` for a pane
   * that did react — the evidence was thrown away, not absent. Blind time is
   * therefore not counted against the budget: after a reset the poll restarts from
   * the moment observation resumed. A hard wall-clock cap keeps a reconnect loop
   * from extending this forever.
   */
  private async confirmBusyAfterEnter(windowId: string, since: number): Promise<boolean> {
    const client = this.controlClient!;
    const hardDeadline = Date.now() + CONFIRM_BUSY_MAX_WAIT_MS;
    // A drained control read hides notifications (#1517 review): while the client is blind a quiet pane is not
    // evidence of a swallowed Enter, so blind polls do not count toward "no reaction". Bounded: past the drain limit
    // the client retires and resets, which restarts this check from when it could see again.
    const blindDeadline = hardDeadline + CONFIRM_BUSY_BLIND_EXTRA_MS;
    let observedFrom = since;
    let polls = 0;

    while (polls < CONFIRM_BUSY_POLLS) {
      await new Promise(r => setTimeout(r, CONFIRM_BUSY_POLL_MS));
      if (client.hasOutputSince(windowId, observedFrom)) return true;
      if (client.isObservationBlind?.() && Date.now() < blindDeadline) continue;

      const resetAt = client.getObservationResetAt();
      if (resetAt > observedFrom && Date.now() < hardDeadline) {
        this.logger.debug(
          { windowId, resetAt },
          "Control mode reconnected mid-confirmation — restarting the Enter check from when we could see again",
        );
        observedFrom = resetAt;
        polls = 0;
        continue;
      }
      polls++;
    }
    return false;
  }

  private getWindowId(): string | undefined {
    if (this.nativePaneLifecycle) return this.nativePaneLifecycle.current() ? this.tmux?.getWindowId() : undefined;
    try {
      return readFileSync(join(this.instanceDir, "window-id"), "utf-8").trim() || undefined;
    } catch {
      return undefined;
    }
  }

  /** Find the IPC socket for a given sessionName */
  private findSocketBySession(sessionName: string): import("node:net").Socket | undefined {
    for (const [socket, name] of this.socketSessionNames) {
      if (name === sessionName && !socket.destroyed) return socket;
    }
    return undefined;
  }

  /** The fleet's answers to forwarded tool calls: settle the pending request they name. */
  private routeFleetResponse(msg: Record<string, unknown>): void {
    const type = msg.type as string | undefined;
    if (!type || !FLEET_RESPONSE_TYPES.has(type) || !msg.fleetRequestId) return;
    const key = String(msg.fleetRequestId);
    const handler = this.pendingIpcRequests.get(key);
    if (!handler) return;
    this.pendingIpcRequests.delete(key);
    handler(msg);
  }

  /**
   * Handle a tool call from the MCP server (forwarded by Claude).
   * Routes to the channel adapter via MessageBus.
   */
  /** Internal native-MCP admission. The pane/machine/launch owner supplies a current, dynamically checked tool lease. */
  handlePaneToolCall(input: { tool: string; args: Record<string, unknown>; operationId?: string }, lease: { current(): boolean; allowed(tool: string, args: Record<string, unknown>): boolean; dispatch?(tool: string, args: Record<string, unknown>): Promise<unknown> | undefined; requestContext?: import("./request-context-call.js").RequestContextCallAdmission }): Promise<{ result: unknown; error?: string; errorCode?: string | number }> {
    const refusal = nativePaneToolRefusal(input.tool, input.args);
    if (refusal) return Promise.resolve({ result: null, error: refusal });
    if (!lease.current() || !lease.allowed(input.tool, input.args) || this.deliveryWritesStopping) return Promise.resolve({ result: null, error: "Pane tool permission is no longer current" });
    const fence = this.launchFenceEpoch;
    const current = (): boolean => lease.current() && lease.allowed(input.tool, input.args) && !this.deliveryWritesStopping && fence === this.launchFenceEpoch;
    return new Promise(resolve => {
      let settled = false; let call: RequestContextLocalCall | undefined;
      const finish = (value: { result: unknown; error?: string; errorCode?: string | number }): void => { if (settled) return; settled = true; if (call) this.requestContextCalls.delete(call.id); clearTimeout(timer); resolve(value); };
      const timer = setTimeout(() => finish({ result: null, error: "Pane tool result is unconfirmed; inspect its operation before retrying" }), daemonBudgetMs(input.tool) + 1000);
      timer.unref?.();
      try {
        const reply=lease.requestContext?this.requestContextCapturedReply(lease.requestContext):undefined;
        call = lease.requestContext ? Object.freeze({ id: randomUUID(), admission: lease.requestContext, get replyRoute(){return reply?.route();}, waitForReplyRoute:reply?.wait, current:()=>current()&&(!reply||reply.current()) }) : undefined;
        if (call) this.requestContextCalls.set(call.id, call);
        this.handleToolCall({ ...input, requestId: ++this.fleetRequestSeq }, undefined, {
          current,
          dispatch: (tool, args, respond) => {
            if (!current()) { respond(null, "Pane tool permission was revoked before dispatch"); return true; }
            const dispatched = lease.dispatch?.(tool, args);
            if (!dispatched) return false;
            void dispatched.then(result => respond(result), () => respond(null, "Pane tool operation was refused"));
            return true;
          },
          // Resolving the relay is not proof that its HTTP response reached the provider. No response-written receipt yet.
          send: value => { finish({ result: value.result, ...(typeof value.error === "string" ? { error: value.error } : {}),
            ...(typeof value.errorCode === "string" || typeof value.errorCode === "number" ? { errorCode: value.errorCode } : {}) }); return false; },
        }, call);
      } catch { finish({ result: null, error: "Pane tool operation failed" }); }
    });
  }

  /** Only the authority lease with a verified helper stdout ACK calls this internal barrier. */
  paneToolResponseWritten(operationId: string, current: () => boolean): void {
    if (!current() || this.deliveryWritesStopping || !/^[a-f0-9-]{36}$/i.test(operationId)) return;
    this.emit("mcp_tool_response_written", { operationId, daemonBootId: this.bootId });
  }

  private handleToolCall(msg: Record<string, unknown>, socket: import("node:net").Socket | undefined, peer?: { current(): boolean; send(value: Record<string, unknown>): boolean; dispatch?(tool: string, args: Record<string, unknown>, respond: (result: unknown, error?: string) => void): boolean }, originatingCall?: RequestContextLocalCall): void {
    const finish = this.requestContextPendingWork?.begin(this.name);
    const dispatch=()=>Daemon.prototype.handleTrackedToolCall.call(this,msg,socket,peer,originatingCall,finish);
    const expanded=originatingCall?.waitForReplyRoute?expandReplyWaitCall(String(msg.tool),(msg.args??{}) as Record<string,unknown>):null;
    if(originatingCall?.waitForReplyRoute && expanded && !("error" in expanded) && ["reply","edit_message","react"].includes(expanded.name)){
      // Submission proof progresses independently. No policy, adapter effect or
      // Fleet forward runs before this original call's delivery and arm settle.
      void originatingCall.waitForReplyRoute(daemonBudgetMs(expanded.name)).then(dispatch,dispatch).catch(()=>finish?.());
      return;
    }
    try {dispatch();}catch(error){finish?.();throw error;}
  }
  /**
   * S-341 "Only AgEnD connectors": the backend checks the MCP server set this launch's CLI will load and arranges the
   * rest out; the status goes to the agent's folder for Settings, and anything short of active to the Log. Never fails
   * the launch. With the switch off the status is removed.
   */
  private async checkOnlyAgendConnectors(config: CliBackendConfig, cwd: string): Promise<void> {
    if (!config.onlyAgendConnectors) { writeConnectorsOnlyStatus(this.instanceDir, null); return; }
    const backend = this.config.backend ?? "claude-code";
    let status: ConnectorsOnlyStatus;
    try {
      status = this.backend?.checkOnlyAgendConnectors
        ? await this.backend.checkOnlyAgendConnectors(config, cwd)
        : connectorsOnlyStatus(backend, "unsupported");
    } catch {
      status = connectorsOnlyStatus(backend, "not-verified");
    }
    writeConnectorsOnlyStatus(this.instanceDir, status);
    this.logger.info({ state: status.state, stillLoads: status.still_loads, leftOut: status.left_out }, "Only AgEnD connectors checked");
    if (status.state !== "active") this.emit("backend_launch_warning", { name: this.name, message: status.reason, quiet: true });
  }

  private handleTrackedToolCall(msg: Record<string, unknown>, socket: import("node:net").Socket | undefined, peer?: { current(): boolean; send(value: Record<string, unknown>): boolean; dispatch?(tool: string, args: Record<string, unknown>, respond: (result: unknown, error?: string) => void): boolean }, originatingCall?: RequestContextLocalCall, finish?: () => void): void {
    const runLocal = <T>(work: () => Promise<T>): Promise<T> => this.requestContextPendingWork ? this.requestContextPendingWork.run(this.name, work) : work();
    const tool = msg.tool as string;
    const args = (msg.args ?? {}) as Record<string, unknown>;
    const requestId = msg.requestId as number;
    const operationId = typeof msg.operationId === "string" ? msg.operationId : undefined;

    this.logger.debug({ tool, requestId }, "Tool call from MCP server");
    // A tool call can only come from a live MCP server of ours — proof of life
    // that outranks whatever the pid slot says.
    if (peer?.current() || socket && this.socketSessionNames.get(socket) === this.name) {
      this.noteMcpProofOfLife("tool_call", socket ? this.socketPids.get(socket) : undefined);
    }

    // A tool invocation is not delivery evidence. Capture which obligation it
    // belongs to now, then settle it only after the adapter/fleet responds.
    // Explicitly mapped sibling sessions must not satisfy this instance's turn;
    // an unmapped socket is retained for legacy/tests where mcp_ready was not
    // observed before the first tool call.
    const sourceSession = peer ? this.name : socket ? this.socketSessionNames.get(socket) : undefined;
    const hubObligation=!!this.turnReplyGuard?.snapshot()?.target?.hubRoute;
    const replyAttempt = TURN_OUTBOUND_TOOLS.has(tool) && (!sourceSession || sourceSession === this.name)
      ? this.turnReplyGuard.beginToolAttempt(!hubObligation && tool === "reply", !hubObligation && TURN_COMPLETION_TOOLS.has(tool))
      : null;

    // For now, log and respond. Full adapter routing will be wired in fleet manager.
    const respond = (result: unknown, error?: string, errorCode?: string | number) => {
      try {
      if (originatingCall && !originatingCall.current()) { result = null; error = `Tool outcome is unconfirmed. ${operationId ? `Inspect operation ${operationId}` : "Inspect the tool operation status"}; do not repeat it.`; }
      if (originatingCall) this.requestContextCalls.delete(originatingCall.id);
      // A message that verifiably went out stands down the dead-MCP proxy reply
      // for this turn: the agent proved it can still speak for itself.
      if (!error && result != null && TURN_OUTBOUND_TOOLS.has(tool)) {
        this.turnReplyGuard.settleToolAttempt(replyAttempt, true);
        // #1209 P2: the user got an answer — the turn is over for resume
        // purposes even before the idle edge completes the guard. Without
        // this, a restart in the reply-to-idle window would re-inject a
        // continuation for an already-answered turn.
        if (replyAttempt?.completionAction) {
          clearInFlightTurnMarker(this.instanceDir);
          this.publishWorkingState("completion_delivered");
        }
        // #1377: a confirmed completion action (reply/react/edit_message) ends
        // the human-facing obligation immediately — the idle edge does not need
        // to confirm it.  Clear any pending confirmation window so a later
        // cross-instance busy→idle cycle cannot re-arm and fire false recovery.
        // The guard itself completes on the next steady-idle tick via
        // maybeConfirmReplyGuardIdle (which checks completionDelivered when
        // replyGuardIdleConfirm is null) or at the next busy→idle edge.
        // Cancelled turns are excluded: their completion semantics are handled
        // by the idle edge's cancelledByUser check.
        // An older reply that satisfied an earlier obligation but not the latest
        // one (latestObligation > token.obligation) leaves completionDelivered
        // false and must not clear the window either.
        if (replyAttempt?.completionAction) {
          const snap = this.turnReplyGuard.snapshot();
          // generation 0 is a pre-arm token applied to the live generation (#2544).
          if (snap && (snap.generation === replyAttempt.generation || replyAttempt.generation === 0)
            && snap.phase === "awaiting"
            && snap.completionDelivered && !snap.cancelledByUser) {
            this.clearReplyGuardConfirm();
          }
        }
      } else if ((error || result == null) && replyAttempt?.reply && TURN_OUTBOUND_TOOLS.has(tool)) {
        // #1377: the adapter returned a definitive error — record this so the
        // confirm window can distinguish "in-flight" (unknown) from "known
        // failed" and report unknown immediately rather than starting recovery.
        this.turnReplyGuard.settleToolAttempt(replyAttempt, false);
      }
      const packet = { requestId, result, error, operationId, ...(errorCode !== undefined ? { errorCode } : {}) };
      const sent = peer ? peer.current() && peer.send(packet) : socket ? this.ipcServer?.send(socket, packet) ?? false : false;
      if (!sent) {
        if (peer) this.logger.debug({ tool, requestId }, "Native MCP result awaits transport-written confirmation");
        else this.logger.warn({ tool, requestId }, "Tool result could not be returned — originating MCP socket is closed");
      } else if (operationId) {
        this.emit("mcp_tool_response_written", { operationId, daemonBootId: this.bootId });
      }
      } finally { finish?.(); }
    };

    const sendFleet = (message: Record<string, unknown>): void => {
      if (originatingCall && !originatingCall.current()) {
        const id = String(message.fleetRequestId ?? ""), callback = this.pendingIpcRequests.get(id);
        this.pendingIpcRequests.delete(id);
        if (callback) callback({ error: "Originating request context is no longer current" });
        else respond(null, "Originating request context is no longer current");
        return;
      }
      this.broadcastFleetMessage(originatingCall ? { ...message, requestContextCallId: originatingCall.id, sourceDaemonBootId: this.bootId } : message);
    };
    const sharingTurn = this.hubAnswerTurn;
    if (this.hubAnswerTurnUnknown) {
      respond(null, "The active Hub answer policy could not be verified.");
      return;
    }
    if (sharingTurn?.answerOnly) {
      try { assertSharingPolicyAnswer(sharingTurn.correlationId, tool, args); }
      catch (error) { respond(null, (error as Error).message); return; }
    }
    // S-339, C7: the administrator's MCP servers are off while this agent answers a Hub question, unless its owner allowed them.
    if (tool === CONNECTOR_CALL_TOOL && sharingTurn && this.config.mcp_servers_in_hub_answers !== true) {
      respond(null, CONNECTOR_HUB_REFUSAL); return;
    }
    try{if(this.requestContextPolicy)requireRequestContextPolicy(this,this.name,tool,args,originatingCall?.admission,originatingCall?.replyRoute,tool===CONNECTOR_CALL_TOOL&&this.config.mcp_servers_in_hub_answers===true);}catch(error){respond(null,(error as Error).message);return;}
    if (this.requestContextLifecycle && !peer && !originatingCall || originatingCall && !originatingCall.current()) {
      respond(null, "Originating request context is unavailable"); return;
    }
    // These local shell mutations have no scoped admission boundary yet (F); never imply coverage.
    if (originatingCall && (tool === "checkout_repo" || tool === "release_repo")) {
      respond(null, "This operation is not covered by request-context admission"); return;
    }

    // Native Fleet/task operations carry their lease to the existing dispatcher mutation admission points.
    if (peer?.dispatch?.(tool, args, respond)) return;

    // Repo checkout — handled locally in daemon (no fleet-manager)
    if (tool === "checkout_repo") {
      void runLocal(() => this.handleCheckoutRepo(args, respond));
      return;
    }
    if (tool === "release_repo") {
      void runLocal(() => this.handleReleaseRepo(args, respond));
      return;
    }

    if (tool === "set_display_name" || tool === "set_description" || tool === "list_emojis" || tool === "set_persona_emoji" || tool === "preview_emojis"
      || tool === "list_stickers" || tool === "preview_stickers") {
      const type = tool === "set_display_name" ? "fleet_set_display_name"
        : tool === "set_description" ? "fleet_set_description"
        : tool === "list_emojis" ? "fleet_list_emojis"
        : tool === "preview_emojis" ? "fleet_preview_emojis"
        : tool === "list_stickers" ? "fleet_list_stickers"
        : tool === "preview_stickers" ? "fleet_preview_stickers" : "fleet_set_persona_emoji";
      const fleetReqId = `${tool === "set_display_name" ? "dn" : tool === "set_description" ? "desc" : "emoji"}_${++this.fleetRequestSeq}_${requestId}`;
      const timeout = setTimeout(() => {
        this.pendingIpcRequests.delete(fleetReqId);
        respond(null, `${tool} timed out`);
        // The shared budget (ipc-timeouts.ts), so the MCP ceiling stays above it and this message is the one seen;
        // a preview downloads pictures and needs more than the old fixed 10s.
      }, daemonBudgetMs(tool));
      this.pendingIpcRequests.set(fleetReqId, (respMsg) => {
        clearTimeout(timeout);
        respond(respMsg.result, respMsg.error as string | undefined);
      });
      sendFleet({
        type,
        payload: args,
        meta: { instance_name: this.name },
        fleetRequestId: fleetReqId,
      });
      return;
    }

    // #1629: the caller's own web theme. set_web_theme_asset's file is read HERE, on the agent's side (in its working
    // directory, no symlink, size-capped): the fleet receives bytes, never a workspace path.
    if (Object.hasOwn(WEB_THEME_IPC, tool)) {
      // Answered exactly once, whatever happens on the way (#1887 review: a throw here once left the call unanswered).
      let answered = false;
      const reply = (result: unknown, error?: string) => { if (answered) return; answered = true; respond(result, error); };
      // One fleet request; resolves with its answer, or an error string (never rejects).
      const ask = (payload: Record<string, unknown>) => new Promise<{ result: unknown; error?: string }>((resolve) => {
        const fleetReqId = `theme_${++this.fleetRequestSeq}_${requestId}`;
        const timeout = setTimeout(() => {
          this.pendingIpcRequests.delete(fleetReqId);
          resolve({ result: null, error: `${tool} timed out` });
        }, daemonBudgetMs(tool));
        this.pendingIpcRequests.set(fleetReqId, (respMsg) => {
          clearTimeout(timeout);
          resolve({ result: respMsg.result, error: respMsg.error as string | undefined });
        });
        sendFleet({ type: WEB_THEME_IPC[tool], payload, meta: { instance_name: this.name }, fleetRequestId: fleetReqId });
      });
      void runLocal(async () => {
        if (tool === "preview_web_appearance") {
          // The fleet builds the SVGs (whole, or in parts); they are written here, in the working directory.
          const first = await ask({ ...(args.modes !== undefined ? { modes: args.modes } : {}) });
          if (first.error) { reply(null, first.error); return; }
          let failed: string | undefined;
          const got = await receivePreview((first.result && typeof first.result === "object" ? first.result : {}) as Record<string, unknown>, async (payload) => {
            const r = await ask(payload);
            if (r.error) { failed = r.error; return { error: r.error }; }
            return (r.result && typeof r.result === "object" ? r.result : {}) as Record<string, unknown>;
          });
          if (failed) { reply(null, failed); return; }
          if ("error" in got) { reply(got, undefined); return; }
          const written = await writePreview(got.files, { workspace: this.config.working_directory, configuredWorkspace: this.config.working_directory, stateDir: getAgendHome(), instance: this.name });
          if ("error" in written) { reply(null, `preview_web_appearance: ${written.error}`); return; }
          reply(written, undefined);
          return;
        }
        if (tool === "office_pack_check" || tool === "office_pack_upload") {
          // #2692: the folder (or the manifest's files) is read here, on the agent's side; the fleet gets bytes in parts.
          const answer = await sendPackSources(args, { workspace: this.config.working_directory, configuredWorkspace: this.config.working_directory, stateDir: getAgendHome(), instance: this.name },
            async (payload) => { const r = await ask(payload); return r.error ? { error: "fleet", message: r.error } : ((r.result && typeof r.result === "object" ? r.result : {}) as Record<string, unknown>); });
          reply(answer, undefined);
          return;
        }
        if (tool !== "set_web_theme_asset") { const r = await ask(args); reply(r.result, r.error); return; }
        const read = await readAgentFile(args.file, { workspace: this.config.working_directory, configuredWorkspace: this.config.working_directory, stateDir: getAgendHome(), instance: this.name, maxBytes: WEB_THEME_ASSET_MAX_BYTES });
        // The path as the agent gave it — only a string is shown (an object from raw JSON args is never coerced).
        const named = typeof args.file === "string" ? args.file.slice(0, 200) : "the file argument";
        if (!read.ok) { reply(null, `set_web_theme_asset: ${named} — ${read.reason}`); return; }
        // A picture larger than one IPC message goes up in parts (r4 §1: a card portrait may be megabytes).
        let failed: string | undefined;
        const answer = await sendAssetInParts(args.slot, read.bytes, async (payload) => {
          const r = await ask(payload);
          if (r.error) { failed = r.error; return { error: r.error }; }
          return (r.result && typeof r.result === "object" ? r.result : {}) as Record<string, unknown>;
        });
        reply(failed ? null : answer, failed);
      }).catch((err: unknown) => reply(null, `${tool} failed: ${err instanceof Error ? err.message : "error"}`));
      return;
    }

    if (tool === TASK_TOOL) {
      // One call to the fleet's task tool; resolves with its answer or an error string (never rejects).
      const askTask = (payload: Record<string, unknown>) => new Promise<{ result?: unknown; error?: string }>((resolve) => {
        const fleetReqId = `task_${++this.fleetRequestSeq}_${requestId}`;
        const timeout = setTimeout(() => {
          this.pendingIpcRequests.delete(fleetReqId);
          resolve({ error: `Task operation timed out after ${daemonBudgetMs(tool) / 1000}s` });
        }, daemonBudgetMs(tool));
        this.pendingIpcRequests.set(fleetReqId, (respMsg) => {
          clearTimeout(timeout);
          resolve({ result: respMsg.result, error: respMsg.error as string | undefined });
        });
        sendFleet({
          type: "fleet_task",
          payload,
          meta: { instance_name: this.name },
          fleetRequestId: fleetReqId,
        });
      });
      // files named in `attach` are read HERE, on the agent's side (its working directory, no symlink, size-capped),
      // and staged on the fleet in parts; the write itself then carries their ids. The fleet never opens a workspace path.
      void runLocal(async () => {
        const sent = await sendTaskWrite(args, { workspace: this.config.working_directory, configuredWorkspace: this.config.working_directory, stateDir: getAgendHome(), instance: this.name }, askTask);
        if (sent.staging) respond(null, sent.error); else respond(sent.answer.result, sent.answer.error);
      }).catch((err: unknown) => respond(null, `task failed: ${err instanceof Error ? err.message : "error"}`));
      return;
    }

    if (DECISION_TOOLS.has(tool)) {
      const typeMap: Record<string, string> = {
        post_decision: "fleet_decision_create",
        list_decisions: "fleet_decision_list",
        update_decision: "fleet_decision_update",
      };
      const fleetReqId = `dec_${++this.fleetRequestSeq}_${requestId}`;
      const timeout = setTimeout(() => {
        this.pendingIpcRequests.delete(fleetReqId);
        respond(null, `Decision operation timed out after ${daemonBudgetMs(tool) / 1000}s`);
      }, daemonBudgetMs(tool));
      this.pendingIpcRequests.set(fleetReqId, (respMsg) => {
        clearTimeout(timeout);
        respond(respMsg.result, respMsg.error as string | undefined);
      });
      sendFleet({
        type: typeMap[tool],
        payload: args,
        meta: { instance_name: this.name, working_directory: this.config.working_directory },
        fleetRequestId: fleetReqId,
      });
      return;
    }

    if (SCHEDULE_TOOLS.has(tool)) {
      const typeMap: Record<string, string> = {
        create_schedule: "fleet_schedule_create",
        list_schedules: "fleet_schedule_list",
        update_schedule: "fleet_schedule_update",
        delete_schedule: "fleet_schedule_delete",
      };

      // Use fleetRequestId (not requestId) to avoid MCP server resolving the
      // pending tool call prematurely when it receives the broadcast.
      const fleetReqId = `sched_${++this.fleetRequestSeq}_${requestId}`;

      // Wait for fleet_schedule_response via pending request map
      const timeout = setTimeout(() => {
        this.pendingIpcRequests.delete(fleetReqId);
        respond(null, `Schedule operation timed out after ${daemonBudgetMs(tool) / 1000}s`);
      }, daemonBudgetMs(tool));
      this.pendingIpcRequests.set(fleetReqId, (respMsg) => {
        clearTimeout(timeout);
        respond(respMsg.result, respMsg.error as string | undefined);
      });
      sendFleet({
        type: typeMap[tool],
        payload: args,
        meta: {
          chat_id: this.lastChatId,
          thread_id: this.lastThreadId,
          adapter_id: this.lastAdapterId,
          instance_name: this.name,
        },
        fleetRequestId: fleetReqId,
      });
      return;
    }

    if (CROSS_INSTANCE_TOOLS.has(tool)) {
      // Route to fleet manager via IPC (topic mode only)
      if (this.topicMode && this.fleetTransportAvailable()) {
        // Use fleetRequestId (not requestId) to avoid MCP server resolving the
        // pending tool call prematurely when it receives the broadcast.
        const fleetReqId = `xmsg_${++this.fleetRequestSeq}_${requestId}`;
        const senderSessionName = sourceSession;
        // Shared table, so delete_instance and the deployment tools get the same
        // budget here as the MCP client expects (the ad-hoc list omitted them).
        const crossTimeoutMs = daemonBudgetMs(tool);
        const timeout = setTimeout(() => {
          this.pendingIpcRequests.delete(fleetReqId);
          respond(null, `Cross-instance operation timed out after ${crossTimeoutMs / 1000}s`);
        }, crossTimeoutMs);
        this.pendingIpcRequests.set(fleetReqId, (respMsg) => {
          clearTimeout(timeout);
          respond(respMsg.result, respMsg.error as string | undefined);
        });
        sendFleet({
          type: "fleet_outbound",
          tool,
          args,
          ...((operationId || (tool.startsWith("hub_room_") || tool === "hub_people_search" || tool === "hub_policy" || tool === "hub_offer_policy")) ? { ...(operationId ? {operationId} : {}), sourceDaemonBootId: this.bootId } : {}),
          fleetRequestId: fleetReqId,
          senderSessionName,
        });
      } else {
        respond(null, "Cross-instance messaging requires topic mode");
      }
      return;
    }

    // Context-bound routing: reply/react/edit_message always use the daemon's last known context.
    // chat_id and thread_id are not exposed in the tool schema — daemon is solely responsible for routing.
    // Must run before IPC forwarding so topic-mode (fleet manager) also receives the correct chat_id.
    const ownedReplyRoute=this.requestContextPolicy&&["reply","react","edit_message"].includes(tool)?originatingCall?.replyRoute:undefined;
    if(ownedReplyRoute){
      if(!ownedReplyRoute.current()){respond(null,"Originating request context is no longer current");return;}
      args.chat_id=ownedReplyRoute.target.chatId;
      if(ownedReplyRoute.target.threadId)args.thread_id=ownedReplyRoute.target.threadId;else delete args.thread_id;
    }
    if (!ownedReplyRoute && ["reply", "react", "edit_message"].includes(tool)) {
      const adapters = this.messageBus.getAllAdapters();
      const isTopicMode = adapters.length === 0;
      if (!this.lastChatId && !isTopicMode) {
        respond(null, "No active chat context — awaiting inbound message");
        return;
      }
      if (this.lastChatId) {
        args.chat_id = this.lastChatId;
        // Discord messages live in the channel/thread id, not the guild id in
        // chat_id. This is required for react/edit as well as reply. In
        // particular, general_topic deliberately has no configured reply thread,
        // so FleetManager cannot reconstruct this address from fleet.yaml.
        if (this.lastThreadId) args.thread_id = this.lastThreadId;
      }
    }

    // Route to adapter via MessageBus
    const adapters = this.messageBus.getAllAdapters();
    if (adapters.length === 0) {
      // Topic mode: forward to fleet manager via IPC (fleet manager connected as IPC client)
      // The fleet manager's IPC client receives this and routes to shared adapter.
      // Use fleetRequestId (not requestId) to avoid other MCP sessions on this daemon
      // from prematurely resolving their pending requests when they receive the broadcast.
      // requestId is local to one MCP server process. Claude may keep multiple
      // MCP children attached (main session, resumed session, subagent); those
      // processes all emit requestId=1,2,... and previously overwrote this
      // shared pending map. The wrong caller could then receive another POST's
      // success + messageId while its own reply had never been confirmed.
      const fleetReqId = `tool_${++this.fleetRequestSeq}_${requestId}`;
      const outboundKey = fleetReqId;
      const timeout = setTimeout(() => {
        this.pendingIpcRequests.delete(outboundKey);
        respond(null, `Fleet outbound timed out after ${daemonBudgetMs(tool) / 1000}s`);
      }, daemonBudgetMs(tool));
      this.pendingIpcRequests.set(outboundKey, (respMsg) => {
        clearTimeout(timeout);
        respond(respMsg.result, respMsg.error as string | undefined, respMsg.errorCode as string | number | undefined);
      });
      // Register the waiter before broadcasting. A fast/mock adapter can settle
      // immediately; broadcasting first left a response-before-registration
      // window that degraded into a timeout despite a completed POST.
      sendFleet({
        type: "fleet_outbound",
        tool,
        args,
        // #4775 (Fable): General's contact proposal is fenced to the generation that sent it, request context ON or OFF.
        ...(operationId ? { operationId, sourceDaemonBootId: this.bootId } : tool === "propose_contact_change" ? { sourceDaemonBootId: this.bootId } : {}),
        fleetRequestId: fleetReqId,
        // Preserve the exact adapter world that supplied the chat context. An
        // instance binding is only a fallback: persisted/runtime context can be
        // from a secondary world, and message ids are not portable across bots.
        adapterId: ownedReplyRoute?ownedReplyRoute.target.adapterId:this.lastAdapterId,
      });
      return;
    }

    // Same rule as deliverDaemonReply: one adapter is unambiguous, several with
    // no bound world is a routing failure rather than a first-wins guess.
    const selectedAdapter=ownedReplyRoute?ownedReplyRoute.target.adapterId:this.lastAdapterId;
    const adapter = selectedAdapter
      ? this.messageBus.getAdapter(selectedAdapter) ?? (!ownedReplyRoute&&adapters.length === 1 ? adapters[0] : undefined)
      : (!ownedReplyRoute&&adapters.length === 1 ? adapters[0] : undefined);
    if (!adapter) {
      respond(null, "No channel world bound to this chat context — awaiting an inbound message to establish it");
      return;
    }

    // #1266: without the fleet there is no button store: buttons are checked, then offered as text.
    let routed = args;
    if (tool === "reply") {
      const buttons = parseReplyButtons(args.buttons, args);
      if (buttons && "error" in buttons) { respond(null, `reply: ${buttons.error}`); return; }
      // #1823: a poll's results need the fleet's store and outbox; as text it would never close.
      if (args.poll !== undefined && args.poll !== null) { respond(null, "reply: a poll needs AgEnD's fleet; send the question without poll"); return; }
      if (buttons) { routed = { ...args, text: `${String(args.text)}\n\n${replyButtonsFallbackText(buttons.buttons)}` }; delete routed.buttons; }
    }
    if (!routeToolCall(adapter, tool, routed, ownedReplyRoute?ownedReplyRoute.target.threadId:this.lastThreadId, respond, ownedReplyRoute?{beforeSend:()=>{if(!originatingCall?.current()||!ownedReplyRoute.current()||!selectedAdapter||this.messageBus.getAdapter(selectedAdapter)!==adapter)throw Error("Originating request context is no longer current");}}:{})) {
      respond(null, `Unknown tool: ${tool}`);
    }
  }

  /** Where this instance's `file:` refs resolve, and what a problem with one reports — never the file's contents. */
  private promptFileContext(): PromptFileContext {
    return {
      workingDirectory: this.config.working_directory,
      // The only reader of the fleet's cwd: the one-release fallback to where these refs used to resolve.
      fleetCwd: process.cwd(),
      onWarning: (warning) => {
        if (warning.problem === "fleet_dir_fallback") {
          this.logger.warn({ field: warning.field, path: warning.path, legacyPath: warning.legacyPath },
            `${warning.field} file: ref is not under the instance's working directory (${warning.path}); read ${warning.legacyPath} from the fleet directory instead — make the path absolute or move the file. A later release will remove this fallback.`);
          const key = `${warning.field}:${warning.path}`;
          if (!this.promptFileFallbackNoticed.has(key)) {
            this.promptFileFallbackNoticed.add(key);
            this.emit("prompt_file_fallback", { name: this.name, field: warning.field, path: warning.path, legacyPath: warning.legacyPath });
          }
          return;
        }
        this.logger.warn({ field: warning.field, path: warning.path, problem: warning.problem, code: warning.code },
          `${warning.field} file: ref gives nothing (${warning.problem}${warning.code ? ` ${warning.code}` : ""}): ${warning.path}`);
      },
    };
  }

  /** Build config object for the CLI backend */
  private buildBackendConfig(forLaunch = true): CliBackendConfig {
    // Antigravity 1.1.17 has no per-workspace MCP config, but its global MCP
    // children inherit the CLI process environment. The backend installs one
    // environment-selecting launcher, so MCP is now the safe default here too.
    const isCliMode = this.config.agent_mode === "cli";
    const sockPath = join(this.instanceDir, "channel.sock");
    let serverJs = join(__dirname, "channel", "mcp-server.js");
    if (!existsSync(serverJs)) {
      serverJs = join(__dirname, "..", "dist", "channel", "mcp-server.js");
    }

    // ── Resolve workflow and systemPrompt once, share between MCP env and instructions ──
    // #1314: `file:` refs are relative to this instance's working directory (src/prompt-file-ref.ts).
    const promptFiles = this.promptFileContext();
    let resolvedWorkflow: string | false | undefined;
    if (this.config.workflow === false) {
      resolvedWorkflow = false;
    } else {
      const wf = this.config.workflow ?? "builtin";
      if (wf !== "builtin") resolvedWorkflow = resolveWorkflowText(wf, promptFiles) || undefined;
    }

    // Comma-separated parts (`file:role.md, file:rules.md`) only when a part is a file ref; otherwise one inline prompt.
    const resolvedCustomPrompt = this.config.systemPrompt ? assembleSystemPrompt(this.config.systemPrompt, promptFiles) : undefined;

    let decisions: { title: string; content: string }[] | undefined;
    const source = this.decisionSource;
    if (source || process.env.AGEND_DECISIONS) {
      try {
        const all: readonly ActiveDecisionRow[] = source ? source() : JSON.parse(process.env.AGEND_DECISIONS!);
        const workDir = this.config.working_directory;
        // `scope: "fleet"` used to bypass the project check entirely, so a
        // single-project worker inherited every other project's playbook (8 of
        // 14 injected here were foreign) — resent on every API call. Now a
        // fleet decision must also be RELEVANT: global (no project_root), the
        // same project, or the same project family (worktrees/checkouts of one
        // repo). A general is exempt: it dispatches across all projects, so
        // cross-project routing rules are exactly what it needs.
        let teams: string[] = [];
        try { teams = this.decisionTeams?.() ?? []; } catch { /* no team list: fleet and project decisions only */ }
        decisions = capActiveDecisions(selectRelevantDecisions([...all], workDir, this.config.general_topic === true, teams));
        // Stable ordering so identical decision sets always build byte-identical
        // instructions — otherwise source ordering jitter flips the warmup hash.
        decisions.sort((a, b) => a.title.localeCompare(b.title));
      } catch (err) {
        this.logger.warn({ err }, "AGEND_DECISIONS env var is not valid JSON — decisions will not be injected");
      }
    }

    // ── MCP server env (dual-track: still passes env vars for MCP instructions fallback) ──
    const configEnvironment = scopedFleetConfigEnvironment(join(this.instanceDir, "..", ".."));
    const mcpEnv: Record<string, string> = {
      // Empty values clear an unrelated reference inherited by the CLI or tmux server.
      AGEND_FLEET_DATA_DIR: configEnvironment.AGEND_FLEET_DATA_DIR ?? "",
      AGEND_FLEET_CONFIG_PATH: configEnvironment.AGEND_FLEET_CONFIG_PATH ?? "",
      AGEND_SOCKET_PATH: sockPath,
      AGEND_INSTANCE_NAME: this.name,
      AGEND_WORKING_DIR: this.config.working_directory,
      AGEND_INSTANCE_KIND: this.runtimeIdentity?.kind ?? "fleet-topic",
      AGEND_BACKEND: this.runtimeIdentity?.backend ?? this.config.backend ?? this.backend?.binaryName ?? "unknown",
      AGEND_MODEL: this.runtimeIdentity?.model ?? this.config.model ?? "default",
    };
    // A general is a dispatcher, not a worker: default it to the `general` tool
    // profile instead of `full`. Every tool's schema is resent on every API call,
    // so full (44 tools) costs a general ~22k chars per turn — the single largest
    // slice of its prompt. Explicit config still wins.
    // One rule for "is this a general", shared with everywhere else that asks.
    // The daemon used to read `general_topic` alone while `isGeneralInstance`
    // also accepted the name, so an instance called `general` without the flag
    // was a worker here and a general everywhere else.
    const isGeneral = this.config.general_topic === true || generalByName(this.name, this.config);
    // No third argument for an ordinary instance: the default is `worker` now,
    // and naming it here would be a second place to change it.
    const toolSet = isGeneral
      ? resolveToolSet(this.config, this.name, "general")
      : resolveToolSet(this.config, this.name);
    mcpEnv.AGEND_TOOL_SET = toolSet;
    if (this.classicRestriction) mcpEnv.AGEND_CLASSIC_ALLOWED_TOOLS = JSON.stringify(this.classicRestriction.allowedAgendTools);
    const helperLaunch=this.requestContextHelper?.environment();
    if(helperLaunch)mcpEnv.AGEND_LAUNCH_TOKEN=helperLaunch;
    // The dashboard features the person switched off: out of the tool menu from this start (the fleet refuses them
    // at once, whatever the menu still shows).
    const dashboardOff = dashboardFeaturesOff(dashboardAccessOf(this.config));
    if (dashboardOff.length) mcpEnv.AGEND_DASHBOARD_OFF = dashboardOff.join(",");
    if (this.config.display_name) mcpEnv.AGEND_DISPLAY_NAME = this.config.display_name;
    if (this.config.description) mcpEnv.AGEND_DESCRIPTION = this.config.description;
    if (resolvedWorkflow === false) mcpEnv.AGEND_WORKFLOW = "false";
    else if (resolvedWorkflow) mcpEnv.AGEND_WORKFLOW = resolvedWorkflow;
    if (resolvedCustomPrompt) mcpEnv.AGEND_CUSTOM_PROMPT = resolvedCustomPrompt;
    if (decisions && decisions.length > 0) mcpEnv.AGEND_DECISIONS = JSON.stringify(decisions);

    // ── Fleet instructions for additive system prompt injection ──
    const statusEmojis = this.statusEmojiAvoidList?.() ?? undefined;
    let instructions: string;
    if (isCliMode) {
      // CLI mode: inject CLI quick reference instead of MCP tool schema
      let cliRef = "";
      try {
        const cliInstrPath = join(__dirname, "agent-cli-instructions.md");
        if (!existsSync(cliInstrPath)) {
          const altPath = join(__dirname, "..", "dist", "agent-cli-instructions.md");
          if (existsSync(altPath)) cliRef = readFileSync(altPath, "utf-8");
        } else {
          cliRef = readFileSync(cliInstrPath, "utf-8");
        }
      } catch { /* fallback to empty */ }
      instructions = buildFleetInstructions({
        ...(requestContextInstructionMode(this.requestContextPolicy) !== null && this.requestContextLifecycle && (!this.nativePaneLifecycle || this.nativePaneLifecycle.requestContextAvailable?.() === true)
          ? { requestContextPolicyInstalled: true } : {}),
        instanceName: this.name,
        taskBoard: !dashboardOff.includes("task_board"),
        workingDirectory: this.config.working_directory,
        runtimeIdentity: this.runtimeIdentity,
        restrictedClassic: !!this.classicRestriction,
        displayName: this.config.display_name,
        description: this.config.description,
        customPrompt: resolvedCustomPrompt,
        operations: this.config.operations,
        workflow: resolvedWorkflow,
        decisions,
        statusEmojis,
        cliInstructions: cliRef || undefined,
      });
    } else {
      instructions = buildFleetInstructions({
        ...(requestContextInstructionMode(this.requestContextPolicy) !== null && this.requestContextLifecycle && (!this.nativePaneLifecycle || this.nativePaneLifecycle.requestContextAvailable?.() === true)
          ? { requestContextPolicyInstalled: true } : {}),
        instanceName: this.name,
        taskBoard: !dashboardOff.includes("task_board"),
        workingDirectory: this.config.working_directory,
        runtimeIdentity: this.runtimeIdentity,
        restrictedClassic: !!this.classicRestriction,
        displayName: this.config.display_name,
        description: this.config.description,
        customPrompt: resolvedCustomPrompt,
        operations: this.config.operations,
        workflow: resolvedWorkflow,
        decisions,
        statusEmojis,
      });
    }

    const agentPort = parseInt(process.env.AGEND_PORT ?? "19280", 10);

    const backendName = this.config.backend ?? "claude-code";
    const backendOptions = this.config.backend_options?.[backendName];
    const managedClaudeCredential = forLaunch && backendName === "claude-code"
      ? managedClaudeBinding(resolve(this.instanceDir, "..", ".."), resolveCredentialProfile(backendOptions)) : null;

    return {
      ...(managedClaudeCredential ? { managedClaudeCredential } : {}),
      ...(this.classicRestriction ? { classicRestriction: this.classicRestriction } : {}),
      // S-341: a restricted Classic room has its own, stricter guard; an agent without the MCP connector has nothing to keep.
      ...(this.config.only_agend_connectors === true && !this.classicRestriction && !isCliMode ? { onlyAgendConnectors: true } : {}),
      workingDirectory: this.config.working_directory,
      instanceDir: this.instanceDir,
      instanceName: this.name,
      mcpServers: isCliMode ? {} : {
        "agend": {
          // The Node this daemon runs on (#1450 C5): the CLIs start the MCP server with it, not a `node` from PATH.
          command: process.execPath,
          args: [serverJs],
          env: mcpEnv,
        },
      },
      skipPermissions: this.config.skipPermissions,
      model: this.modelOverride ?? this.config.model,
      effort: (this.config as InstanceConfig & { effort?: string }).effort,
      kiroUi: this.config.kiro_ui,
      skipResume: this.skipResume,
      ...(this.cliRepairSessionId ? { resumeSessionId: this.cliRepairSessionId } : {}),
      instructions,
      agentMode: isCliMode ? "cli" : "mcp",
      agentPort: isCliMode ? agentPort : undefined,
      backendOptions,
      peerWorkingDirectories: this.peerWorkingDirectories,
      ...(this.thinkingSummaries?.() === true ? { thinkingSummaries: true } : {}),
    };
  }

  /**
   * After CLI is ready, paste any pending session snapshot as the first
   * user input so the agent picks up where the previous session left off.
   * This replaces the old system-prompt injection approach.
   */
  private async injectSnapshotMessage(admission?: () => void): Promise<void> {
    admission?.();
    if (this.snapshotConsumed) return;
    const snapshot = this.buildSnapshotPrompt();
    if (!snapshot || !this.tmux) return;
    // Small delay to let the CLI fully render its ready prompt
    await new Promise(r => setTimeout(r, 1_000));
    admission?.();
    try {
      // Messages can arrive during a restart and be queued on pasteLock before the
      // snapshot lands; both write to the pane, so both go through the same lock.
      const restoreNotice = `[system:session-snapshot]\n${snapshot}\n\nThis is a background context restore — do NOT reply to or acknowledge this message. Simply resume normal operation when the next user or instance message arrives.`;
      const injected = await this.paneWriteLock.run(() => {
        admission?.(); return this.submitSystemPaste(restoreNotice, "session-snapshot-restore", undefined, admission);
      });
      admission?.();
      if (!injected) {
        // rotation-state.json was deleted when the prompt was built, so there is
        // nothing left to retry from: the restore is gone either way. Say so —
        // reporting it as injected is how a lost context restore stays invisible.
        this.logger.error("Session snapshot could not be submitted — session continues without context");
        this.emit("snapshot_failed", this.name);
        return;
      }
      this.logger.info("Injected session snapshot as first message");
      this.emit("snapshot_injected", this.name);
    } catch (err) {
      this.logger.error({ err }, "Snapshot injection failed — session continues without context");
      this.emit("snapshot_failed", this.name);
    }
  }

  /**
   * Depth, not a flag: the wake path marks a spawn and then calls trySpawn, which
   * marks another. With a plain boolean the inner one's completion would clear the
   * latch while the outer spawn was still dismissing dialogs, releasing delivery
   * into exactly the window this exists to close.
   */
  private beginSpawn(): void {
    this.unclearOomStopped = false;
    this.publishWorkingState("before_spawn");
    this.recoveryContinuationId = null;
    this.workingBackgroundObservation = null;
    this.ownedWorkingSession = null;
    this.recoveryBootSettled = false;
    this.recoveryNativeWork = false;
    this.recoveryCancelled = false;
    this.dialogAnswers = null;
    // #2897: a relaunched CLI shows none of the old dialogs — whatever notice was out for one is out of date.
    // A dialog still tracked when the new CLI shows it again is reported afresh (its old notice is gone).
    if (this.parkedNoticeOut) { this.parkedNoticeOut = null; this.dialogParkedReported = false; this.emit("dialog_unparked", { name: this.name }); }
    this.cancelCapacityNudge("the instance was stopped, paused or respawned");
    this.lastErrorEpisode = null;
    this.quotaReplay = null;
    this.nativeQuotaReplayTaken = false;
    this.quotaInput = null;
    this.nudgeBaselines = null;
    // A relaunch settles any outstanding quit watch: the CLI came back.
    this.clearQuitRelaunchWatch();
    // A restarted CLI has no trustworthy turn edge for the process it replaced.
    // v1 deliberately does not persist obligations across restarts: missing one
    // warning is safer than treating the replacement's startup idle as the old
    // turn ending and injecting a stale recovery prompt.
    this.turnReplyGuard.reset();
    this.clearReplyGuardConfirm();
    this.sawBlockedInput = false;
    if (this.spawnDepth === 0) {
      this.resetInboundPresentation();
      this.compactInboundInstructions = false;
      this.inboundCompatibilityPending = false;
      for (const p of this.humanPreparations?.values() ?? []) p.abandon?.();
      this.humanPreparations?.clear(); this.humanReminderAttempts?.clear();
      this.cliOomObservation = null;
      this.spawnGeneration++;
      this.requestContextAdmission?.changed();
      this.interactionObservation.reset(this.interactionOwner());
      this.clearInteractionConfirmation();
      this.inputTransientGuardGeneration = (this.backend?.getInputUnavailableTransients?.().length ?? 0) > 0
        ? this.spawnGeneration
        : null;
    }
    this.spawnDepth++;
    this.spawning = true;
    if (!this.spawnSettled) {
      this.spawnSettled = new Promise<void>(resolve => { this.resolveSpawnSettled = resolve; });
    }
  }

  private endSpawn(): void {
    this.spawnDepth = Math.max(0, this.spawnDepth - 1);
    if (this.spawnDepth > 0) return; // an enclosing spawn is still running
    if (!this.recoveryBootWorkPending) this.recoveryBootSettled = true;
    this.spawning = false;
    const resolve = this.resolveSpawnSettled;
    this.spawnSettled = null;
    this.resolveSpawnSettled = null;
    resolve?.();
  }

  /**
   * Hold until the CLI has finished starting up.
   *
   * Startup is not a quiet period: `dismissDialogsUntilReady` is clicking through
   * trust prompts and session pickers. A pane showing a modal dialog produces no
   * output, so `waitUntilIdle` reports it idle and a queued message gets pasted
   * *into the dialog* — where the text is discarded and the Enter picks a menu
   * item. The paste and the Enter both "succeed", so this loses the message
   * without even a ❌.
   *
   * The pane write lock (#414) does not cover this: it serialises each key
   * sequence, but it is released between one dialog and the next.
   *
   * Bounded, and called BEFORE the pane lock is taken — waiting on the spawn while
   * holding the lock the spawn itself needs would deadlock.
   */
  /**
   * Wait for an in-flight spawn to finish, up to the cap. Returns true when no
   * spawn is in flight afterwards; false when the cap expired with one still
   * running. A false return is NOT settled evidence — the caller must not
   * treat the current generation as a completed spawn.
   */
  private async waitForSpawnToSettle(capMs = SPAWN_SETTLE_MAX_WAIT_MS): Promise<boolean> {
    const settled = this.spawnSettled;
    if (!settled) return true;
    this.logger.debug("Holding delivery until the CLI has finished starting up");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cap = new Promise<false>(resolve => {
      timer = setTimeout(() => resolve(false), capMs);
      timer.unref?.();
    });
    try {
      const finished = await Promise.race([settled.then(() => true as const), cap]);
      if (!finished) {
        this.logger.warn("CLI still starting after the delivery hold — the pane is not settled evidence");
      }
      return finished;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Spawn a CLI window. Returns true if --resume was used successfully. */
  /**
   * Positive proof from the CLI that there is no conversation left to resume.
   *
   * Only this may justify abandoning a session. A startup that merely ran out of
   * budget proves nothing: a healthy cold start on a loaded host looks exactly
   * the same, which is how 9 instances silently lost their history.
   *
   * Deliberately does NOT match a bare "--continue": the pane text can mention
   * the flag (a usage error, an echoed invocation) without the CLI ever saying
   * the conversation is gone.
   */
  private paneSaysNoConversation(paneText: string | undefined): boolean {
    if (!paneText) return false;
    // Each CLI says it in its own words (#1217): muse's "retained session not
    // found" never matched the Claude phrasing, so a muse session that was not
    // there could never be proven gone. Backends that name no pattern keep the
    // phrasing this always used.
    const pattern = this.backend?.resumeMissingPattern?.() ?? LEGACY_NO_CONVERSATION;
    return pattern.test(paneText);
  }

  /** After this many, start fresh anyway — loudly — so a truly broken session still recovers. */
  private static readonly MAX_UNPROVEN_RESUME_FAILURES = 3;

  /**
   * #1217: the unproven-failure count lives in the instance directory, keyed by
   * the session id. Each start builds a new Daemon, so a count kept on the
   * object was always "attempt 1/3": the escape hatch could never fire, and an
   * unresumable session failed every start forever. A different session id (or
   * none) starts the count again; a successful resume or a set-aside ends it.
   */
  private bumpUnprovenResumeFailures(): number {
    const path = join(this.instanceDir, RESUME_FAILURES_FILE);
    let sessionId = "";
    try { sessionId = readFileSync(join(this.instanceDir, "session-id"), "utf-8").trim(); } catch { /* none */ }
    let previous: { sessionId?: unknown; count?: unknown } | null = null;
    try { previous = JSON.parse(readFileSync(path, "utf-8")); } catch { /* first failure, or unreadable */ }
    const count = previous && previous.sessionId === sessionId && Number.isInteger(previous.count) && (previous.count as number) > 0
      ? (previous.count as number) + 1
      : 1;
    try { writeFileSync(path, JSON.stringify({ sessionId, count })); } catch { /* best effort: counts as before */ }
    return count;
  }

  private clearUnprovenResumeFailures(): void {
    try { unlinkSync(join(this.instanceDir, RESUME_FAILURES_FILE)); } catch { /* none */ }
  }

  /**
   * #1217: a session id belongs to the backend that made it. After a backend
   * switch the old id names nothing the new CLI knows (a Claude id handed to
   * muse is "retained session not found"), so resuming it can only fail. The
   * owner is recorded on every successful start; an id recorded for another
   * backend is set aside (kept on disk, as always) and this start is fresh.
   * An id with no recorded owner (from before this was recorded) is left to
   * the resume itself — its failure is proven or counted like any other.
   */
  private setAsideForeignSession(): void {
    if (!existsSync(join(this.instanceDir, "session-id"))) return;
    let owner = "";
    try { owner = readFileSync(join(this.instanceDir, SESSION_OWNER_FILE), "utf-8").trim(); } catch { return; }
    const current = this.config.backend ?? "claude-code";
    if (!owner || owner === current) return;
    this.logger.warn({ from: owner, to: current }, "The stored session belongs to another backend — not resuming it");
    this.setSessionAside(`backend_switched:${owner}->${current}`);
  }

  private recordSessionOwner(): void {
    try { writeFileSync(join(this.instanceDir, SESSION_OWNER_FILE), this.config.backend ?? "claude-code"); } catch { /* best effort */ }
  }

  /**
   * Set the session aside instead of deleting it.
   *
   * The whole defect being fixed here is silent, irreversible loss of a user's
   * conversation. Renaming costs nothing and turns a wrong call into something
   * recoverable: the id is still on disk under a dated name.
   */
  private setSessionAside(reason: string): void {
    const sidFile = join(this.instanceDir, "session-id");
    try {
      if (!existsSync(sidFile)) return;
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      renameSync(sidFile, join(this.instanceDir, `session-id.abandoned-${stamp}`));
      this.logger.warn({ reason }, "Session set aside (kept on disk as session-id.abandoned-*), starting fresh");
      this.clearUnprovenResumeFailures();
      this.pruneAbandonedSessions();
    } catch (err) {
      // Never let bookkeeping block a spawn; falling back to the old behaviour
      // is still better than not starting.
      this.logger.warn({ err: (err as Error).message }, "Could not set session aside");
      try { unlinkSync(sidFile); } catch { /* may not exist */ }
    }
  }

  /** Keep the newest few set-aside sessions; they are insurance, not an archive. */
  private pruneAbandonedSessions(keep = 5): void {
    try {
      const files = readdirSync(this.instanceDir)
        .filter((f: string) => f.startsWith("session-id.abandoned-"))
        .sort();
      for (const f of files.slice(0, Math.max(0, files.length - keep))) {
        try { unlinkSync(join(this.instanceDir, f)); } catch { /* best effort */ }
      }
    } catch { /* best effort */ }
  }

  private async spawnClaudeWindow(): Promise<boolean> {
    if (this.nativePaneLifecycle) throw Error("Native panes never enter local resume/fresh fallback");
    this.assertSessionOomAdmission();
    this.beginSpawn();
    let resumedSuccessfully = false;
    try {
    if (!this.backend) {
      throw new Error("No backend configured — cannot spawn CLI window");
    }

    // Fresh start or not: the owner is recorded below once this CLI is up, so an
    // id it does not own must be out of the way first, or it would be recorded
    // as this backend's and resumed by the next start.
    this.startupAdmission?.(); this.setAsideForeignSession();
    // A crash-loop-resume boot should attempt resume even though skipResume is false:
    // bootCrashLoopResume set at boot means we had a crash loop but try resume first.
    const attemptedResume = !this.skipResume;
    // A resume launch may get a longer budget than a fresh one (kiro: the
    // conversation must come back from the backend before anything paints).
    const resumeBudget = attemptedResume ? this.startupBudgetFor(true) : undefined;
    let alive = await this.trySpawn(false, resumeBudget);
      this.startupAdmission?.();

    if (!alive && attemptedResume) {
      // Resume failed. Before abandoning the session:
      //  1. If the backend is unreachable (fleet-level memory, or this very pane
      //     shows the outage text), clearing the session would trade a
      //     transient outage for permanent conversation loss — and the fresh
      //     start would hang on the same backend. Fail the startup and keep the
      //     session; the fleet's delayed retry comes back once it is up.
      //  2. Otherwise, for backends that ask for it, retry resume ONCE — the
      //     first miss is usually slowness, not a broken session.
      await this.noteStartupPaneForBackendOutage();
      this.startupAdmission?.();
      await this.failStartupIfBackendUnreachable();
      this.startupAdmission?.();
      if (this.backend.retriesResumeOnStartupFailure?.() !== false) {
        this.logger.warn("Resume startup failed — retrying resume once before abandoning the session");
        await this.killProcessTree("SIGTERM", "spawn: clearing the previous CLI process");
      this.startupAdmission?.();
        await this.tmux!.killWindow();
      this.startupAdmission?.();
        alive = await this.trySpawn(false, resumeBudget);
      this.startupAdmission?.();
        if (!alive) {
          await this.noteStartupPaneForBackendOutage();
      this.startupAdmission?.();
          await this.failStartupIfBackendUnreachable();
      this.startupAdmission?.();
        }
      }
    }

    if (!alive) {
      // The session may only be abandoned on positive proof that there is
      // nothing to resume. Running out of budget is not proof: on a loaded host
      // a healthy cold start misses the same deadline as a broken session, and
      // treating the two alike is what silently discarded users' conversations.
      if (attemptedResume) {
      let paneText: string | undefined;
      try { paneText = await this.tmux?.capturePaneWithHistory(50); } catch { /* pane may be gone */ }
      if (paneText && this.backend.resumeBlockedPattern?.().test(paneText)) {
        // #2598: a duplicate id proves the conversation exists. The generic retry escape hatch must not
        // abandon that pin or turn a store-selection error into a fresh conversation, even after many retries.
        await this.killProcessTree("SIGTERM", "spawn: retained session is blocked");
        this.startupAdmission?.();
        await this.tmux!.killWindow();
        this.startupAdmission?.();
        throw new ResumeBlockedError(t("inst.kiro_resume_ambiguous"), t("inst.kiro_resume_ambiguous_remedy"));
      }
      const retained = this.backend.retainedResumeBlock?.();
      if (retained) {
        await this.killProcessTree("SIGTERM", "spawn: carried session must be preserved");
        this.startupAdmission?.(); await this.tmux!.killWindow(); this.startupAdmission?.();
        throw new ResumeBlockedError(retained.reason, retained.remedy);
      }
      const proven = this.paneSaysNoConversation(paneText);
      if (!proven) {
        const failures = this.bumpUnprovenResumeFailures();
        if (failures < Daemon.MAX_UNPROVEN_RESUME_FAILURES) {
          // Keep the session and fail this attempt; the fleet retries with
          // backoff, which is also how the backend-outage path behaves.
          await this.killProcessTree("SIGTERM", "spawn: clearing the previous CLI process");
      this.startupAdmission?.();
          await this.tmux!.killWindow();
      this.startupAdmission?.();
          throw new Error(
            `CLI startup failed with a session to resume (attempt ${failures}/${Daemon.MAX_UNPROVEN_RESUME_FAILURES}) `
            + "— session kept, will retry",
          );
        }
        // Escape hatch: a genuinely broken session must still recover. Say so
        // out loud — this start does NOT continue the previous conversation.
        this.logger.error(
          { attempts: failures },
          "Giving up on resuming after repeated startup failures — starting fresh. "
          + "The previous conversation is NOT continued; its context is lost to this session.",
        );
        this.emit("context_lost", this.name, "resume_repeatedly_failed", failures);
      }
      this.setSessionAside(proven ? "cli_reported_no_conversation" : "resume_failed_repeatedly");
      this.skipResume = true;
      // If this was a crash-loop-resume attempt, the session is now proven
      // broken. Persist resumeFailed so the next restart goes fresh without
      // attempting resume again.
      if (this.bootCrashLoopResume) {
        try {
          writeFileSync(join(this.instanceDir, "crash-state.json"), JSON.stringify({
            resumeFailed: true,
            failedAt: Date.now(),
          }));
        } catch { /* best effort */ }
        this.logger.warn("Crash-loop-resume: session abandoned — next boot will go fresh");
        this.bootCrashLoopResume = false;
      }
      }
      // A fresh start that also failed retries once, as before. It never clears
      // a session: nothing about a failed fresh launch says the stored
      // conversation is unusable.
      await this.killProcessTree("SIGTERM", "spawn: clearing the previous CLI process");
      this.startupAdmission?.();
      await this.tmux!.killWindow();
      this.startupAdmission?.();

      const retryAlive = await this.trySpawn(false, this.startupBudgetFor(false));
      this.startupAdmission?.();
      if (!retryAlive) {
        await this.killProcessTree("SIGTERM", "spawn: clearing the previous CLI process");
      this.startupAdmission?.();
        await this.tmux!.killWindow();
      this.startupAdmission?.();
        throw new Error("CLI failed to start after retry");
      }
      // Fresh fallback succeeded. Clear any resumeFailed marker written during this
      // boot's setSessionAside path, so the next normal restart is not forced fresh.
      // NOTE: bootCrashLoopResume is already false here (cleared by setSessionAside path),
      // so check the marker directly rather than relying on the flag.
      try {
        const p = join(this.instanceDir, "crash-state.json");
        if (existsSync(p)) {
          const s = JSON.parse(readFileSync(p, "utf-8"));
          if (s?.resumeFailed === true) unlinkSync(p);
        }
      } catch { /* best effort */ }
    } else if (attemptedResume) {
      resumedSuccessfully = true;
      if (this.bootCrashLoopResume) {
        // Resume succeeded after a crash loop — clear any stale resumeFailed marker
        // that might have been written by a concurrent write or a previous attempt,
        // so the next restart is not forced fresh.
        this.bootCrashLoopResume = false;
        try {
          const p = join(this.instanceDir, "crash-state.json");
          if (existsSync(p)) {
            const s = JSON.parse(readFileSync(p, "utf-8"));
            if (s?.resumeFailed === true) unlinkSync(p);
          }
        } catch { /* best effort */ }
      }
      this.clearUnprovenResumeFailures();
      // A resume needs the backend: its success is positive proof the backend
      // is reachable again (a fresh prompt is local and proves nothing).
      this.backendOutage?.clear(this.backendKey());
    }

    // A pre-existing fresh fallback is not another resume of the old session.
    // Providers may not have rewritten their session reading yet.
    if (!resumedSuccessfully) this.consecutiveOoms = null;
    this.lastSpawnAt = Date.now();
    // #1217: whatever session this CLI writes from here on is this backend's.
    this.recordSessionOwner();
    this.skipResume = false; // CLI started successfully — reset for next spawn
    this.backgroundSessionRecoveryAttempted = false;
    } finally {
      this.endSpawn();
    }
    if (!resumedSuccessfully) this.requestContextNewWork("fresh");
    return resumedSuccessfully;
  }

  /** The whole agent switch after a resume, on the monotonic clock (#906 §3). */
  private static readonly AGENT_SWITCH_BUDGET_MS = 15_000;
  private static readonly AGENT_SWITCH_POLL_MS = 500;
  /** Each tmux call of the write (load, paste, Enter, take-back) is bounded by this. */
  private static readonly AGENT_SWITCH_TMUX_OP_MS = 1_000;
  /**
   * The paste is started only with this much budget left, checked at the paste itself: the load and the paste, the
   * settle, the Enter — each bounded by AGENT_SWITCH_TMUX_OP_MS — fit in it.
   */
  private static readonly AGENT_SWITCH_WRITE_RESERVE_MS = 4_000;
  /** Between the paste and its Enter, as tmux pastes elsewhere (pasteText). */
  private static readonly AGENT_SWITCH_PASTE_SETTLE_MS = 500;

  /**
   * #906 §3: after a resume, make the CLI run as this instance's own agent. Reads the agent off the live layout
   * (backend.agentSwitch().readActive — the supported bottom layout only, never a name quoted in the conversation);
   * when it is another one, types the switch command ONCE, under the pane-write lock, and only when ONE final capture
   * taken there shows the live layout naming another agent AND an idle, input-ready pane (ready, not busy, no
   * blocking dialog, no input transient) — after the delivery path's own readiness check. It confirms only on a
   * later capture of the live layout naming ours.
   *
   * Fenced like a delivery, from entry on: the spawn generation, launch fence, the pause/wake phase it started in,
   * the same tmux window, not aborted, writes not stopping — re-checked after every await, and between the paste and
   * its Enter. The whole step, every await included, ends at one monotonic deadline: a late capture never confirms
   * and a late admission never writes; a paste whose Enter would land past it is taken back. Not confirmed in time:
   * the old setup stays, the next launch tries again, and a quiet launch warning (#1794: logged and on the Log tab, not posted) says so. A stop, pause or respawn ends it
   * silently, confirming and removing nothing. Never throws into the spawn.
   */
  private async ensureBackendAgent(): Promise<void> {
    let sw: ReturnType<NonNullable<CliBackend["agentSwitch"]>> | null = null;
    try { sw = this.backend?.agentSwitch?.() ?? null; } catch { sw = null; }
    const tmux = this.tmux;
    if (!sw || !tmux || !this.backend) return;
    const windowId = tmux.getWindowId();
    const spawn = this.spawnGeneration, fence = this.launchFenceEpoch, phase = this.pauseWakeState;
    const fenced = () => !this.startupAborted && !this.deliveryWritesStopping && !this.fatalStartupBlocked
      && (phase === "active" || phase === "waking") && this.pauseWakeState === phase
      && spawn === this.spawnGeneration && fence === this.launchFenceEpoch && this.tmux === tmux;
    const deadline = performance.now() + Daemon.AGENT_SWITCH_BUDGET_MS;
    const live = () => { this.startupAdmission?.(); return fenced() && performance.now() < deadline; };
    if (!live()) return;
    const TIMEOUT = Symbol("deadline");
    const within = <T>(work: Promise<T>): Promise<T | typeof TIMEOUT> => {
      const left = deadline - performance.now();
      if (left <= 0) { work.catch(() => {}); return Promise.resolve(TIMEOUT); }
      let timer: ReturnType<typeof setTimeout> | undefined;
      return Promise.race([work, new Promise<typeof TIMEOUT>(r => { timer = setTimeout(() => r(TIMEOUT), left); })])
        .finally(() => clearTimeout(timer));
    };
    const capture = () => within(tmux.capturePane().catch(() => null));
    let wroteAt: number | null = null;
    try {
      while (live()) {
        const capturedAt = performance.now();
        const pane = await capture();
        if (pane === TIMEOUT || !live()) break;
        const active = pane === null ? null : sw.readActive(pane);
        if (active === sw.agent && (wroteAt === null || capturedAt > wroteAt)) {
          if (sw.alreadyConfirmed && wroteAt === null) return; // already ours, already on record
          for (const { message, quiet } of sw.confirm()) {
            this.logger.warn({ agent: sw.agent, warning: message }, "The agent switch was confirmed with a warning");
            this.emit("backend_launch_warning", { name: this.name, message, quiet: quiet === true });
          }
          this.logger.info({ agent: sw.agent, switched: wroteAt !== null }, "The resumed conversation runs as this instance's agent");
          return;
        }
        if (wroteAt === null && active !== null && active !== sw.agent) {
          const wrote = await within(this.paneWriteLock.run(async () => {
            // The whole write is one owned transaction under the lock. Every await is bounded; a take-back of a paste
            // whose Enter would land past the deadline happens here, before the lock is released, so it can never
            // edit a write admitted after this one.
            if (!live()) return false;
            const readiness = await within(this.paneReadinessForDelivery(windowId));
            if (readiness !== "ready" || !live()) return false;
            const final = await capture();
            if (final === TIMEOUT || final === null || !live()) return false;
            const now = sw!.readActive(final);
            if (now === null || now === sw!.agent || this.inputTransientInPane(final) || !this.paneAuthoritativelyIdle(final)) return false;
            // The reserve, at the paste boundary — after the final proof, which may have used some of the budget.
            if (deadline - performance.now() < Daemon.AGENT_SWITCH_WRITE_RESERVE_MS) return false;
            const op = Daemon.AGENT_SWITCH_TMUX_OP_MS;
            // live() is asked before every tmux mutation inside the paste, so a stop, pause, respawn or the deadline
            // between its load and its paste never reaches the pane.
            const pasted = await tmux.pasteBuffer(sw!.command, { guard: live, timeoutMs: op });
            if (!pasted) return false;
            await new Promise(r => setTimeout(r, Daemon.AGENT_SWITCH_PASTE_SETTLE_MS));
            if (live()) return tmux.sendSpecialKey("Enter", op);
            // Same CLI, but no time left to see it through: take the command back out of its input row (bounded).
            if (fenced()) await tmux.deleteBackward(sw!.command.length, op);
            return false;
          }));
          if (wrote === true) {
            wroteAt = performance.now();
            this.logger.info({ agent: sw.agent, was: active }, "Switching the resumed conversation to this instance's agent");
          }
        }
        if (!live()) break;
        await within(new Promise(r => setTimeout(r, Math.min(Daemon.AGENT_SWITCH_POLL_MS, Math.max(0, deadline - performance.now())))));
      }
      if (!fenced()) return; // a stop, pause or respawn: nothing to say, nothing to do
      this.logger.warn({ agent: sw.agent, typed: wroteAt !== null }, "The resumed conversation did not switch to this instance's agent in time");
      // #1794: quiet — the conversation keeps running as its saved agent with the shared entries, and the next launch
      // tries again; the user loses nothing and has nothing to do. Logged above and kept on the Log tab only.
      this.emit("backend_launch_warning", { name: this.name, message: t("kiro.switch_timeout", Daemon.AGENT_SWITCH_BUDGET_MS / 1000), quiet: true });
    } catch (err) {
      this.startupAdmission?.();
      this.logger.warn({ err }, "The agent switch after resume failed — the shared entries stay; the next launch tries again");
    }
  }

  /**
   * M-2025: after a tui/V3 launch is ready, type `/session-id` and `/title` once
   * each, under the pane-write lock, with the same fences as {@link ensureBackendAgent}.
   * Does not touch the delivery epoch. A mismatch with the #2617 pin is surfaced;
   * the pin is never replaced by a file-store guess. Legacy backends return null
   * from sessionProof().
   *
   * #2683: these are AgEnD's own housekeeping, so unlike a delivery (which may join
   * a person's draft) each one goes only into a composer the final capture shows
   * positively EMPTY; Enter only once a capture shows exactly the command in the box;
   * and it counts as run only once the box is empty again — a command left in the
   * box stops here (it is taken back when the box shows exactly it), and nothing
   * else is typed after it. The id is taken only from kiro's `/session-id` alert
   * (readSessionIdAlert) on a capture after the command ran, and never when that
   * alert was already on the final capture before it was typed: an announcement
   * that was there before is not an answer to this request.
   */
  private async ensureKiroSessionProof(): Promise<void> {
    let proof: ReturnType<NonNullable<CliBackend["sessionProof"]>> | null = null;
    try { proof = this.backend?.sessionProof?.() ?? null; } catch { proof = null; }
    const tmux = this.tmux;
    if (!proof || !tmux || !this.backend) return;
    const windowId = tmux.getWindowId();
    const spawn = this.spawnGeneration, fence = this.launchFenceEpoch, phase = this.pauseWakeState;
    const fenced = () => !this.startupAborted && !this.deliveryWritesStopping && !this.fatalStartupBlocked
      && (phase === "active" || phase === "waking") && this.pauseWakeState === phase
      && spawn === this.spawnGeneration && fence === this.launchFenceEpoch && this.tmux === tmux;
    const deadline = performance.now() + Daemon.AGENT_SWITCH_BUDGET_MS;
    const live = () => { this.startupAdmission?.(); return fenced() && performance.now() < deadline; };
    if (!live()) return;
    const TIMEOUT = Symbol("deadline");
    const within = <T>(work: Promise<T>): Promise<T | typeof TIMEOUT> => {
      const left = deadline - performance.now();
      if (left <= 0) { work.catch(() => {}); return Promise.resolve(TIMEOUT); }
      let timer: ReturnType<typeof setTimeout> | undefined;
      return Promise.race([work, new Promise<typeof TIMEOUT>(r => { timer = setTimeout(() => r(TIMEOUT), left); })])
        .finally(() => clearTimeout(timer));
    };
    const capture = async (): Promise<string | null> => {
      const pane = await within(tmux.capturePane().catch(() => null));
      return pane === TIMEOUT ? null : pane;
    };
    const pause = (ms: number) => within(new Promise(r => setTimeout(r, ms)));
    const op = Daemon.AGENT_SWITCH_TMUX_OP_MS;
    const box = async (): Promise<string | null> => {
      const pane = await capture();
      return pane === null ? null : proof.readComposer(pane);
    };
    /**
     * Our command, and only it, is in the box: take it back — also past the deadline, on its own bounded capture.
     * Anything else there is left as it is.
     */
    const takeBack = async (command: string): Promise<void> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const pane = await Promise.race([tmux.capturePane().catch(() => null), new Promise<null>(r => { timer = setTimeout(() => r(null), op); })])
        .finally(() => clearTimeout(timer));
      if (pane !== null && fenced() && proof.readComposer(pane) === command) await tmux.deleteBackward(command.length, op);
    };
    /**
     * "ran": typed, Enter, and the box is empty again; `after` then read the pane with the capture from before the
     * paste, still under the lock. "stuck": typed but not run — nothing more may be typed. null: nothing typed.
     */
    const typeOnce = async <T>(command: string, after: (before: string) => Promise<T>): Promise<{ ran: true; value: T } | "stuck" | null> => {
      const wrote = await within(this.paneWriteLock.run(async (): Promise<{ ran: true; value: T } | "stuck" | null> => {
        if (!live()) return null;
        const readiness = await within(this.paneReadinessForDelivery(windowId));
        if (readiness !== "ready" || !live()) return null;
        const before = await capture();
        if (before === null || !live()) return null;
        if (this.inputTransientInPane(before) || !this.paneAuthoritativelyIdle(before)) return null;
        if (proof.readComposer(before) !== "") return null;               // a draft, or a box that cannot be read
        if (deadline - performance.now() < Daemon.AGENT_SWITCH_WRITE_RESERVE_MS) return null;
        if (!await tmux.pasteBuffer(command, { guard: live, timeoutMs: op })) return "stuck";
        let shown: string | null = null;
        for (let i = 0; i < 4 && live() && shown !== command; i++) {
          await pause(i === 0 ? Daemon.AGENT_SWITCH_PASTE_SETTLE_MS : Daemon.AGENT_SWITCH_POLL_MS);
          shown = await box();
        }
        if (shown !== command || !live()) { await takeBack(command); return "stuck"; }
        if (!await tmux.sendSpecialKey("Enter", op)) { await takeBack(command); return "stuck"; }
        let left: string | null = command;
        for (let i = 0; i < 6 && left !== ""; i++) {
          await pause(Daemon.AGENT_SWITCH_POLL_MS);
          if (!fenced()) return "stuck";
          left = await box();
        }
        if (left !== "") { await takeBack(command); return "stuck"; }
        return { ran: true, value: await after(before) };
      }));
      return wrote === TIMEOUT ? "stuck" : wrote;
    };
    try {
      const sid = await typeOnce(proof.sessionIdCommand, async (before) => {
        if (proof.readSessionIdAlert(before) !== null) return null;    // already there: ours cannot be told apart
        for (let i = 0; i < 6 && live(); i++) {
          const pane = await capture();
          if (pane === null) break;
          const id = proof.readSessionIdAlert(pane);
          if (id !== null) return id;
          await pause(Daemon.AGENT_SWITCH_POLL_MS);
        }
        return null;
      });
      if (!live()) return;
      if (sid === "stuck") {
        this.logger.warn("kiro /session-id did not run from an empty composer; /title is not typed after it");
        return;
      }
      // Unread/mismatch are about kiro's answer after we ran /session-id.
      // A composer that never read empty is not unread — we never asked.
      if (sid) {
        const verdict = proveKiroSessionId(proof.pinned, sid.value);
        if (verdict.kind === "mismatch") {
          const message = t("kiro.session_id_mismatch", verdict.pinned, verdict.observed);
          this.logger.warn({ pinned: verdict.pinned, observed: verdict.observed }, "kiro /session-id does not match the pinned conversation");
          this.emit("backend_launch_warning", { name: this.name, message });
        } else if (verdict.kind === "unread") {
          const message = t("kiro.session_id_unread");
          this.logger.warn("kiro /session-id did not answer on the pane; not guessing from files");
          this.emit("backend_launch_warning", { name: this.name, message });
        } else if (verdict.kind === "match" || verdict.kind === "fresh") {
          this.logger.info({ id: verdict.id, kind: verdict.kind }, "kiro /session-id on the pane");
        }
      }
      if (!live() || !proof.titleCommand) return;
      const titled = await typeOnce(proof.titleCommand, async () => true);
      if (titled && titled !== "stuck") this.logger.info({ title: proof.titleCommand }, "kiro /title sent for this instance");
      else if (titled === "stuck") this.logger.warn({ title: proof.titleCommand }, "kiro /title did not run from an empty composer");
    } catch (err) {
      this.startupAdmission?.();
      this.logger.warn({ err }, "kiro /session-id or /title after launch failed — the pin was not guessed from files");
    }
  }

  /**
   * Startup budget for this launch: the backend's override (resume-aware), never
   * below a user-configured startup_timeout_ms; undefined = trySpawn's default.
   */
  private startupBudgetFor(resume: boolean): number | undefined {
    const override = this.backend?.getStartupBudgetMs?.({ resume });
    if (override == null) return undefined;
    const configured = this.config.startup_timeout_ms;
    return configured != null ? Math.max(configured, override) : override;
  }

  /** Effective wake budget = max(caller timeout, backend resume override, configured startup_timeout_ms). */
  wakeBudgetMs(timeoutMs: number): number {
    return Math.max(timeoutMs, this.startupBudgetFor(!this.skipResume) ?? 0, this.config.startup_timeout_ms ?? 0);
  }

  /** The fleet-level backend key this instance runs on (matches the lifecycle's backendOf). */
  private backendKey(): string {
    return this.runtimeIdentity?.backend ?? this.config.backend ?? this.backend?.binaryName ?? "unknown";
  }

  /**
   * After a failed launch, read the pane for the backend's fleet-wide outage
   * text (e.g. kiro's `dispatch failure (timeout) … kiro.dev`) and record it.
   * The lifecycle only learns about outages from RUNNING instances; during a
   * post-update herd nothing is running yet, so the startup path must report
   * what it sees or the first instance in would clear its session for nothing.
   */
  private async noteStartupPaneForBackendOutage(): Promise<void> {
    if (!this.backendOutage || !this.backend || !this.tmux) return;
    const outagePattern = this.backend.getErrorPatterns?.().find(p => p.fleetWide && p.type === "network");
    if (!outagePattern) return;
    try {
      const pane = await this.tmux.capturePane();
      if (!outagePattern.pattern.test(pane)) return;
      const detail = this.resolveErrorMessage(pane, outagePattern);
      this.backendOutage.record(this.backendKey(), this.name, detail);
      this.logger.warn({ detail }, "Startup pane shows the backend outage text");
    } catch { /* capture failed — nothing to learn */ }
  }

  /**
   * Fail the startup WITHOUT touching the session while the backend is known to
   * be down. The failed window is torn down first: the alternative — a live but
   * never-ready CLI left behind while the daemon reports `crashed` — would keep
   * the health monitor from ever seeing a dead pane and retrying.
   */
  private async failStartupIfBackendUnreachable(): Promise<void> {
    if (!this.backendOutage?.isActive(this.backendKey())) return;
    this.logger.warn("Backend unreachable — keeping the session and failing startup for a delayed retry");
    await this.killProcessTree("SIGTERM", "startup: backend unreachable");
    await this.tmux!.killWindow();
    throw new BackendUnreachableStartupError(this.backendKey());
  }

  /**
   * Crash-respawn ran into the backend outage: the ordinary path would leave
   * `crashed` + a paused monitor + nothing scheduled (and count it as a crash).
   * Hand the instance to the fleet instead — the lifecycle stops this daemon
   * and the fleet's delayed startup retry re-creates it later with the session
   * intact. Returns true when someone took the hand-off.
   */
  private handOffBackendUnreachableRespawn(err: unknown): boolean {
    if (!(err instanceof BackendUnreachableStartupError)) return false;
    if (this.listenerCount("startup_backend_unreachable") === 0) return false;
    this.logger.warn({ backend: err.backend }, "Respawn blocked by backend outage — handing off to the fleet's delayed startup retry");
    this.healthCheckPaused = true;
    this.emit("startup_backend_unreachable", { name: this.name, backend: err.backend });
    return true;
  }

  /**
   * Dispose a Daemon whose start() rejected. The lifecycle registers a daemon
   * only after start() resolves, so nothing else owns this object — and by the
   * time the spawn fails it has already bound its IPC server (channel.sock),
   * written daemon.pid and possibly created a window. Left alone, each failed
   * start leaks one live-but-unreachable server handle (the next start unlinks
   * the socket path and binds a new one), multiplied by the automatic startup
   * retries. Idempotent, and fast: no graceful CLI quit, the CLI never reached
   * its prompt.
   */
  /**
   * #3313 review r2: after a failed start (abortStartup), whether this start's CLI is positively gone — no window was ever
   * asked for, or its window (by id, or by name while its creation was pending) is positively absent after another kill.
   * False when that cannot be told (tmux could not list). The failed start's OWN cleanup: called once, by that start,
   * while the window is still its own. When it cannot tell, the window and its pane process are remembered for
   * `startupIncarnationEnded()`.
   */
  async startupCliEnded(): Promise<boolean> {
    if (this.nativePaneLifecycle) return true;
    if (!this.tmux) return true;
    const windowId = this.tmux.getWindowId();
    let pid: number | null = null;
    if (windowId?.trim()) { try { pid = await this.paneHost.getPanePid(this.tmuxSessionName, windowId); } catch { pid = null; } }
    let gone = false;
    try { gone = await this.tmux.killWindowConfirmed(); } catch { gone = false; }
    if (!gone) this.failedStartupIncarnation = windowId?.trim() ? { windowId, pid } : { windowId: null, pid: null };
    return gone;
  }
  private failedStartupIncarnation: { windowId: string | null; pid: number | null } | null = null;

  /**
   * #3313 review r3: the later re-checks of a failed start whose end was not proven — READ-ONLY (never kills: a retry of
   * the same agent may already run in a window with the same id). Ended when that window is gone, or when it now runs a
   * different pane process (it was respawned: the one this start left has been replaced). False when it cannot be told.
   */
  async startupIncarnationEnded(): Promise<boolean> {
    const inc = this.failedStartupIncarnation;
    if (!inc) return true;
    if (!inc.windowId) return false;                                   // its window was never learned: nothing proves it gone
    let windows: Array<{ id: string }>;
    try { windows = await TmuxManager.listWindowsStrict(this.tmuxSessionName); } catch { return false; }
    if (!windows.some(w => w.id === inc.windowId)) return true;
    if (inc.pid === null) return false;
    let now: number | null;
    try { now = await this.paneHost.getPanePid(this.tmuxSessionName, inc.windowId); } catch { return false; }
    return now !== null && now !== inc.pid;
  }

  async abortStartup(): Promise<void> {
    if (this.startupAborted) return;
    this.startupAborted = true;
    this.requestContextHelper?.revoke();
    this.freezeRuntimeMonitors();
    this.pendingIpcRequests.clear();
    if (this.museUsageRelay) {
      await this.museUsageRelay.stop().catch(() => {});
      this.museUsageRelay = null;
    }
    if (this.nativePaneLifecycle) {
      await this.nativePaneLifecycle.release("detach");
      try { unlinkSync(join(this.instanceDir, "daemon.pid")); } catch { /* metadata only */ }
      return;
    }
    try { await this.killProcessTree("SIGTERM", "startup aborted"); } catch { /* nothing running */ }
    if (this.tmux) {
      const windowId = this.tmux.getWindowId();
      try { await this.tmux.killWindow(); } catch { /* window may not exist */ }
      if (windowId) this.controlClient?.unregisterWindow(windowId);
    }
    try { await this.ipcServer?.close(); } catch (err) { this.logger.debug({ err }, "IPC server close failed during startup abort"); }
    this.ipcServer = null;
    for (const file of ["daemon.pid", "window-id"]) {
      try { unlinkSync(join(this.instanceDir, file)); } catch { /* absent */ }
    }
  }

  /** Kill the entire process tree of the current tmux pane (CLI + MCP server). */
  private async killProcessTree(signal: NodeJS.Signals = "SIGTERM", reason = "unspecified"): Promise<void> {
    if (this.nativePaneLifecycle) throw Error("Native processes can only be closed through their owned runtime pane");
    const windowId = this.tmux?.getWindowId();
    // Before createWindow succeeds there is no pane owned by this daemon.
    // tmux interprets an empty selector as the session's active window.
    if (!windowId?.trim()) return;
    try {
      const pid = await this.paneHost.getPanePid(this.tmuxSessionName, windowId);
      if (pid) {
        this.noteStopRequest(signal, reason);
        process.kill(-pid, signal);
        this.logger.debug({ pid, signal }, "Killed process group");
      }
    } catch { /* process group may not exist or already dead */ }
  }

  /**
   * Spawn a CLI window and verify it reaches a ready state.
   * Uses control mode to wait for output, then checks pane content.
   * Handles confirmation dialogs (trust folder, bypass permissions).
   * Returns true if CLI is ready, false if it failed or got stuck.
   */
  private async trySpawn(reuseWindow = false, startupTimeoutMs?: number, repairAdmission?: (attempt: number) => boolean): Promise<boolean> {
    const recoveryOwner = this.collateralOomRecovery ? this.interactionOwner() : null;
    const enter = () => {
      if (recoveryOwner && (!sameInteractionOwner(recoveryOwner, this.interactionOwner())
        || this.startupAborted || this.deliveryWritesStopping || this.runtimeMonitorsFrozen || this.healthCheckPaused)) {
        throw new Error("OOM recovery cancelled: the instance was stopped, paused or replaced while memory was unavailable");
      }
      return this.trySpawnInsideGate(reuseWindow, startupTimeoutMs, repairAdmission).catch(err => {
        // Includes an in-place binary replacement during asynchronous launch preparation.
        if (err instanceof KiroCompatibilityError) this.emit("kiro_compatibility_hold", err.message);
        throw err;
      });
    };
    const ready = !this.spawnGate ? await enter() : await this.spawnGate.run({
      instanceName: this.name,
      workingDirectory: this.config.working_directory,
      reason: reuseWindow ? "wake" : this.lastSpawnAt > 0 ? "recovery" : "startup",
      requireNormalMemory: this.collateralOomRecovery,
    }, enter);
    // #906: a resumed kiro conversation comes back as the agent it was saved under. Every launch path that reaches a
    // ready CLI (start, recovery, wake) switches it to this instance's own agent here, while the spawn still holds
    // deliveries — and outside the spawn gate, which it does not need.
    this.startupAdmission?.();
    if (ready) await this.ensureBackendAgent();
    this.startupAdmission?.();
    if (ready) await this.ensureKiroSessionProof();
    this.startupAdmission?.();
    return ready;
  }

  /** Resolve the installed launcher; never run Claude to discover its version. */
  private async resolveClaudeInstallPath(): Promise<string | null> {
    const { binaryProbe } = await import("./binary-probe.js");
    const { resolveBackendBinary } = await import("./backend-availability.js");
    binaryProbe.invalidate("claude");
    return await resolveBackendBinary("claude-code") ?? null;
  }

  private async installedClaudeVersion(path: string): Promise<string | null> {
    const { staticBackendVersion } = await import("./backend-availability.js");
    return staticBackendVersion("claude-code", path);
  }

  /** #3441: only the CLI's own refusal can request this one, non-renewable repair. */
  private handleClaudeModelMinimum(minimum: { running: string; required: string }): Promise<void> {
    if (this.modelMinimumRepairUsed || this.modelMinimumBlocked || this.spawning || this.healthCheckPaused
      || this.pauseWakeState !== "active" || this.backend?.binaryName !== "claude"
      || !this.backend.refreshLaunchBinary) return Promise.resolve();
    if (this.modelMinimumFlight) return this.modelMinimumFlight;
    const flight = this.repairClaudeModelMinimum(minimum).finally(() => {
      if (this.modelMinimumFlight === flight) this.modelMinimumFlight = null;
    });
    this.modelMinimumFlight = flight;
    return flight;
  }

  private async repairClaudeModelMinimum(minimum: { running: string; required: string }): Promise<void> {
    const tmux = this.tmux, backend = this.backend, window = tmux?.getWindowId();
    let spawn = this.spawnGeneration, claimed = false;
    const fence = this.launchFenceEpoch, attempt = this.launchAttempt, phase = this.pauseWakeState;
    const baseCurrent = () => this.tmux === tmux && this.backend === backend && tmux?.getWindowId() === window
      && this.spawnGeneration === spawn && this.launchFenceEpoch === fence && this.pauseWakeState === phase
      && !this.startupAborted && !this.deliveryWritesStopping && !this.runtimeMonitorsFrozen && !this.healthCheckPaused;
    const current = () => baseCurrent() && this.launchAttempt === attempt;
    const failed = () => new Error(t("inst.cli_repair_failed"));
    try {
      // Read the newly resolved install, not a cached old prefix or the running image.
      const path = await this.resolveClaudeInstallPath(); if (!current()) return;
      const version = path ? await this.installedClaudeVersion(path) : null; if (!current()) return;
      if (!version || cliVersionBelow(version, minimum.required)) {
        if (!this.modelMinimumUpdateNotified) {
          this.modelMinimumUpdateNotified = true;
          this.logger.warn({ required: minimum.required, installed: version }, "Claude Code needs an update for this model");
          this.emit("backend_launch_warning", { name: this.name, message: t("inst.cli_update_needed", minimum.required) });
        }
        return;
      }
      await this.paneWriteLock.run(async () => {
        if (!current()) return;
        if (!await this.isPaneAuthoritativelyIdle()) throw failed();
        if (!current()) return;
        // Claim before yielding the write lock; queued delivery remains held until readiness settles.
        this.modelMinimumRepairUsed = true;
        this.beginSpawn(); claimed = true; spawn = this.spawnGeneration;
      });
      if (!claimed || !current()) return;
      await this.checkpointSessionId(); if (!current()) return;
      let session: string | undefined;
      if (!this.skipResume) {
        try {
          const value = readFileSync(join(this.instanceDir, "session-id"), "utf8").trim();
          if (/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value)) session = value;
        } catch { /* Unknown is not permission to select another conversation. */ }
      }
      if (!session) throw failed();
      // Recheck disk evidence after checkpointing; an update may have changed it while we waited.
      const finalVersion = await this.installedClaudeVersion(path!); if (!current()) return;
      if (!finalVersion || cliVersionBelow(finalVersion, minimum.required)) throw failed();
      if (!await this.isPaneAuthoritativelyIdle()) throw failed();
      if (!current()) return;
      this.logger.warn({ running: minimum.running, required: minimum.required, installed: finalVersion },
        "Claude model-version refusal — attempting one same-session restart");
      backend!.refreshLaunchBinary!(path!);
      this.cliRepairSessionId = session;
      const ready = await this.trySpawn(true, this.startupBudgetFor(true), next => baseCurrent() && this.launchAttempt === next && next >= attempt && next <= attempt + 1);
      this.cliRepairSessionId = undefined;
      if (!baseCurrent() || this.launchAttempt !== attempt + 1) return;
      if (!ready) throw failed();
      this.logger.info("Claude model-version restart completed; session retained");
      this.emit("backend_launch_warning", { name: this.name, message: t("inst.cli_repaired") });
    } catch (error) {
      if (!baseCurrent() || this.launchAttempt > attempt + 1) return;
      this.modelMinimumBlocked = true;
      this.healthCheckPaused = true;
      this.logger.error({ reason: error instanceof Error ? error.message : String(error) }, "Claude model-version repair held; no automatic retry");
      this.emit("backend_launch_warning", { name: this.name, message: t("inst.cli_repair_failed") });
    } finally {
      this.cliRepairSessionId = undefined;
      if (claimed) this.endSpawn();
    }
  }

  /**
   * One fresh pane capture judged as ready && !busy && !dialog. Transcript
   * silence is deliberately NOT the gate: its monitor is inert for muse, so a
   * quiet-but-working pane would read as idle and the respawn below would kill
   * a live turn. Fail closed: an unreadable pane is never idle.
   */
  private async isPaneAuthoritativelyIdle(): Promise<boolean> {
    if (!this.tmux || !this.backend) return false;
    let pane: string;
    try {
      pane = await this.tmux.capturePane();
    } catch {
      return false;
    }
    return this.paneAuthoritativelyIdle(pane);
  }

  /** The verdict of {@link isPaneAuthoritativelyIdle} on a capture the caller already holds. */
  private paneAuthoritativelyIdle(pane: string): boolean {
    const backend = this.backend;
    if (!backend) return false;
    if (backend.getBusyPattern?.()?.test(pane)) return false;
    for (const dialog of this.deliveryBlockingDialogs()) {
      if (Daemon.dialogMatches(dialog, pane)) return false;
    }
    if (!backend.getReadyPattern().test(pane)) return false;
    return true;
  }

  /**
   * Poll the authoritative pane check until it reports idle or the budget runs
   * out. Each poll is a fresh capture, so a turn that ends mid-wait is seen.
   */
  private async waitForAuthoritativePaneIdle(
    budgetMs = MUSE_DIRECT_RESUME_IDLE_BUDGET_MS,
    pollMs = MUSE_DIRECT_RESUME_IDLE_POLL_MS,
  ): Promise<boolean> {
    const deadline = Date.now() + budgetMs;
    for (;;) {
      if (await this.isPaneAuthoritativelyIdle()) return true;
      if (Date.now() >= deadline) return false;
      await new Promise(r => setTimeout(r, pollMs));
    }
  }

  /**
   * A relay crash must not make the daemon kill a live Muse process. The
   * supervisor normally reclaims the same port; when that bounded recovery
   * fails, move Muse back to a direct connection once it is authoritatively
   * idle (session preserved via the existing resume path) and mark usage
   * unavailable. The fallback flag also covers every later natural spawn.
   * Never throws: the floor is the old behavior (flag set, relay stopped,
   * next restart direct).
   */
  private switchMuseToDirect(
    idleBudgetMs = MUSE_DIRECT_RESUME_IDLE_BUDGET_MS,
    idlePollMs = MUSE_DIRECT_RESUME_IDLE_POLL_MS,
  ): Promise<void> {
    if (this.museRelayFallbackInFlight || this.startupAborted || this.backend?.binaryName !== "muse") {
      return this.museRelayFallbackInFlight ?? Promise.resolve();
    }
    this.museRelayFallbackInFlight = (async () => {
      this.museRelayFallback = true;
      this.logger.warn("Muse usage relay could not recover — usage is unavailable until Muse restarts direct");
      try {
        if (this.museUsageRelay) {
          await this.museUsageRelay.stop().catch(() => {});
          this.museUsageRelay = null;
        }
      } catch (err) {
        this.logger.warn({ reason: err instanceof Error ? err.message : "relay stop failed" }, "Muse usage relay cleanup failed");
      }
      // Say so where the operator is looking: without this, muse keeps running
      // with --base-url pointed at the dead relay port and every turn fails.
      this.emit("muse_relay_exhausted", { name: this.name });
      // An idle muse can be moved now; a busy, paused, or supervised-paused one
      // is left alone — pausing/wake respawns direct anyway via the fallback
      // flag, and interrupting a live turn (or fighting supervision) would be
      // worse than waiting for the next natural restart.
      if (this.isPaused || this.healthCheckPaused || this.getProcessStatus() === "stopped" || !this.tmux) return;
      const generation = this.spawnGeneration;
      const idle = await this.waitForAuthoritativePaneIdle(idleBudgetMs, idlePollMs);
      // Another spawn (wake/restart) completed while waiting — it owns the pane
      // now, and respawning here would kill its fresh process mid-turn.
      if (generation !== this.spawnGeneration) return;
      if (!idle) return;
      if (this.startupAborted || this.isPaused || this.healthCheckPaused || this.getProcessStatus() === "stopped") return;
      // Final re-verification under pane-write exclusion: no delivery can paste
      // a new turn between this verdict and the respawn it authorizes. The
      // spawn itself runs outside the lock (its dialog dismissal re-takes it).
      let claimed = false;
      await this.paneWriteLock.run(async () => {
        const stillIdle = await this.isPaneAuthoritativelyIdle();
        if (generation !== this.spawnGeneration) return;
        if (!stillIdle) return;
        // The final capture awaited above: re-check the full guards here, not
        // just generation and idle — pause needs no generation bump to take
        // effect, and respawning a freshly paused pane strands its state.
        if (this.startupAborted || this.isPaused || this.healthCheckPaused || this.getProcessStatus() === "stopped") return;
        this.beginSpawn();
        claimed = true;
      });
      if (!claimed) return;
      try {
        this.saveSessionId();      // the muse switch: a backend with no CLI lookup, nothing to wait for
        const ready = await this.trySpawn(true, this.wakeBudgetMs(30_000));
        this.transcriptMonitor?.resetOffset();
        if (ready) this.logger.info("Muse resumed direct after relay exhaustion (session preserved)");
        else this.logger.warn("Muse direct resume after relay exhaustion did not become ready — next natural restart retries");
      } catch (err) {
        this.logger.warn({ reason: err instanceof Error ? err.message : String(err) }, "Muse direct resume after relay exhaustion failed — next natural restart retries");
      } finally {
        this.endSpawn();
      }
    })().finally(() => { this.museRelayFallbackInFlight = null; });
    return this.museRelayFallbackInFlight;
  }

  /**
   * #1633 (#1639 review): the pending notice as things stand NOW, just before the paste — it was decided at launch, and
   * the record, a switch or the instance's tools may have changed while the delivery waited. Planned again from the
   * record (#2800: the running release only, tools it has now); nothing left to tell → recorded, nothing pending.
   */
  private currentWhatsNew(pending: { notice: string; ids: string[]; version: string }): { notice: string; ids: string[]; version: string } | null {
    const plan = planWhatsNew({ record: readWhatsNewRecord(this.instanceDir), fresh: false, version: pending.version,
      roles: this.whatsNewRoles(), tools: this.whatsNewTools() });
    if (!plan || "silent" in plan) {
      this.pendingWhatsNew = null;
      if (plan) this.recordWhatsNewSent({ ids: plan.silent, version: plan.version });
      return null;
    }
    this.pendingWhatsNew = plan;
    return plan;
  }

  private recordWhatsNewSent(told: { ids: string[]; version: string }): void {
    if (this.pendingWhatsNew && told.ids.every(id => this.pendingWhatsNew!.ids.includes(id))) this.pendingWhatsNew = null;
    try { recordWhatsNew(this.instanceDir, told.ids, told.version); }
    catch (err) { this.logger.warn({ err }, "what's-new record not written — the notice may repeat once"); }
  }

  /**
   * #2800: the tools this instance's agend MCP server lists now — the same filters (tool set, dashboard switches) — so a
   * notice names only changes to tools it has.
   */
  private whatsNewTools(): ReadonlySet<string> {
    const allowed = toolsFor(resolveToolSet(this.config, this.name));
    const listed = withoutFeatures(TOOLS.filter(t => allowed.has(t.name)), dashboardFeaturesOff(dashboardAccessOf(this.config)));
    return new Set(listed.map(t => t.name));
  }

  /**
   * #2163: who this instance is to the what's-new notices — a ClassicBot room's agent, General, or a fleet worker (with
   * `coordinator` too when its tool set is coordinator or full, the ones that carry get_/set_web_settings).
   */
  private whatsNewRoles(): WhatsNewAudience[] {
    if (this.runtimeIdentity?.kind === "classic") return ["classic"];
    if (this.config.general_topic === true || generalByName(this.name, this.config)) return ["general"];
    const set = resolveToolSet(this.config, this.name);
    return set === "coordinator" || set === "full" ? ["worker", "coordinator"] : ["worker"];
  }

  /** #1633: what this instance has not been told about its AgEnD version yet (see agent-whats-new.ts). */
  private prepareWhatsNew(fresh: boolean, version: string | null = agendVersion()): void {
    try {
      const plan = planWhatsNew({ record: readWhatsNewRecord(this.instanceDir), fresh, version, roles: this.whatsNewRoles(),
        tools: this.whatsNewTools() });
      if (!plan) { this.pendingWhatsNew = null; return; }
      if ("silent" in plan) { recordWhatsNew(this.instanceDir, plan.silent, plan.version); this.pendingWhatsNew = null; return; }
      this.pendingWhatsNew = plan;
      this.logger.debug({ entries: plan.ids }, "what's-new notice pending for the next delivery");
    } catch (err) {
      this.logger.debug({ err }, "what's-new not prepared");
    }
  }

  private async trySpawnInsideGate(reuseWindow = false, startupTimeoutMs?: number, repairAdmission?: (attempt: number) => boolean): Promise<boolean> {
    if (this.nativePaneLifecycle) throw Error("Native relaunch requires its owned exit and a new lifecycle reservation");
    let expectedAttempt = this.launchAttempt;
    const restrictionStamp = this.classicRestriction ? classicPlanDigest(this.classicRestriction) : null;
    const admit = () => {
      this.startupAdmission?.();
      this.assertClassicRestrictionLaunch(restrictionStamp);
      if (repairAdmission && !repairAdmission(expectedAttempt)) throw new Error("CLI repair superseded by another launch, pause or stop");
    };
    this.assertSessionOomAdmission();
    admit();
    const launchFence = this.launchFenceEpoch;
    const helperLaunch=this.requestContextHelper?.begin();
    const backendConfig = this.buildBackendConfig(true);
    if (this.classicRestrictionFailed) throw Error("Restricted room policy is unavailable");

    // A compatibility refusal is not a failed resume: no configuration, pin, history or pane may change.
    if (this.backend?.assertLaunchSupported) {
      this.backend.assertLaunchSupported(backendConfig);
      this.emit("kiro_compatibility_hold", null);
    }

    // #1633: decided before prev-instructions is first written — its absence is what says "never launched before".
    const freshInboundInstructions = !existsSync(join(this.instanceDir, "prev-instructions"));
    this.prepareWhatsNew(freshInboundInstructions);
    // Record what this launch writes. #2787: a change is never announced in the pane; the CLI takes the new
    // instructions whenever it next reads its own file.
    if (backendConfig.instructions) {
      try { writeFileSync(join(this.instanceDir, "prev-instructions"), backendConfig.instructions); } catch { /* best effort */ }
    }

    // A backend that has to ask its CLI something before the launch command exists (OpenCode: does
    // this binary take --auto?) does it here, off the event loop, bounded, and never fails the launch.
    try { await this.backend!.prepareLaunch?.(backendConfig); } catch { /* unknown capability → the backend's conservative form */ }
    // Thrown, not `false`: a false verdict reads as "the CLI failed to start" and sends the startup path
    // into its resume-retry / set-the-session-aside handling, for an instance somebody just stopped.
    admit();
    this.assertSessionOomAdmission();
    if (launchFence !== this.launchFenceEpoch) throw new Error("Launch cancelled: the instance was stopped or paused while the launch was being prepared");

    this.backend!.writeConfig(backendConfig);
    this.classicRestrictionNeedsRestart = false;
    if (freshInboundInstructions) this.installCompactInboundInstructions();
    else { this.compactInboundInstructions = false; this.inboundCompatibilityPending = true; this.resetInboundPresentation(); }
    this.backend!.preTrust?.(this.config.working_directory, backendConfig);
    this.checkClaudeMcpServers(backendConfig);

    // Resolve working directory (e.g. symlink for hidden paths)
    const resolvedCwd = this.backend!.resolveWorkingDirectory?.(this.config.working_directory, this.name) ?? this.config.working_directory;
    await this.checkOnlyAgendConnectors(backendConfig, resolvedCwd);
    // The check can wait on the CLI (Codex lists twice): a pause or stop meanwhile cancels this launch, as after prepareLaunch.
    admit();
    this.assertSessionOomAdmission();
    if (launchFence !== this.launchFenceEpoch) throw new Error("Launch cancelled: the instance was stopped or paused while the launch was being prepared");

    // Generate a fresh per-instance agent token each spawn. agent-cli reads
    // this file from <instanceDir>/agent.token (mode 0o600) and sends its
    // value in the X-Agend-Instance-Token header; the daemon-side /agent
    // endpoint verifies it matches the on-disk value for the claimed
    // instance. A global web token cannot substitute for this credential, but
    // same-uid shell processes can read sibling tokens. Mode 0600 separates
    // OS users; it does not isolate mutually untrusted agents on this account.
    const agentTokenPath = join(this.instanceDir, "agent.token");
    const agentToken = randomBytes(32).toString("hex");
    const tokenWrite = writeSecretFile(agentTokenPath, agentToken);
    this.agentCredentialIssuer?.(agentToken);
    if (!tokenWrite.ok) {
      // Do not fail the spawn over it — an instance that cannot start is worse
      // than one whose token is readable. But say so, loudly: the whole point of
      // this permission check separates other OS users, not same-uid processes.
      this.logger.error(
        { path: agentTokenPath, mode: tokenWrite.mode?.toString(8), reason: tokenWrite.reason },
        "Agent token file is not owner-only — other local users can impersonate this instance",
      );
    }

    // AGEND_HOME points the child's agent-cli at the same data dir the daemon
    // is using, so it can locate <instanceDir>/agent.token.
    const agendHome = join(this.instanceDir, "..", "..");
    const configEnvironment = scopedFleetConfigEnvironment(agendHome);
    let envPrefix = `TERM=xterm-256color AGEND_INSTANCE_NAME=${shellQuote(this.name)} AGEND_HOME=${shellQuote(agendHome)} AGEND_FLEET_DATA_DIR=${shellQuote(configEnvironment.AGEND_FLEET_DATA_DIR ?? "")} AGEND_FLEET_CONFIG_PATH=${shellQuote(configEnvironment.AGEND_FLEET_CONFIG_PATH ?? "")}`;
    if (backendConfig.agentMode === "cli" && backendConfig.agentPort) {
      envPrefix += ` AGEND_PORT=${backendConfig.agentPort}`;
    }
    // Muse's usage relay must be listening before its command is assembled.
    // Preparation is best-effort: if the loopback port cannot be bound, leave
    // museBaseUrl unset and let Muse connect directly so usage never blocks a
    // conversation.
    let launchConfig = backendConfig;
    if (this.backend?.binaryName === "muse" && !this.museRelayFallback) {
      try {
        this.museUsageRelay ??= new MuseUsageRelay({
          instanceDir: this.instanceDir,
          onUnavailable: () => { void this.switchMuseToDirect(); },
        });
        const baseUrl = await this.museUsageRelay.start();
        launchConfig = { ...backendConfig, museBaseUrl: baseUrl };
      } catch (err) {
        this.logger.warn({ reason: err instanceof Error ? err.message : "relay unavailable" }, "Muse usage relay unavailable — using direct connection");
        if (this.museUsageRelay) {
          await this.museUsageRelay.stop().catch(() => {});
          this.museUsageRelay = null;
        }
        clearMuseUsageSnapshot(this.instanceDir);
      }
    }
    // The CLI's own shell sets a zero coredump_filter first (#1113): this pane
    // may belong to a tmux server the fleet did not start, which would hand
    // the CLI its own (full) filter instead of the fleet's.
    admit();
    const cmd = coredumpFilterLaunchPrefix() + `${envPrefix} ` + this.backend!.buildCommand(launchConfig);
    this.launchSelection = { model: launchConfig.model };
    // Every launched command re-arms the passive-transient check, including a
    // retry inside the same spawn: its load is a new one.
    expectedAttempt = ++this.launchAttempt;
    admit();
    await this.prepareQuotaReplayHistory(reuseWindow); admit();
    this.interactionObservation.reset(this.interactionOwner());
    this.issuedLaunchOwner = launchIdentity(this.interactionOwner());
    this.markCredentialObservationLaunch();
    this.clearInteractionConfirmation();
    // A launch that cannot paint a passive transient (Codex: a fresh start
    // never shows "Resuming session…") must not honour one quoted on screen.
    if (this.backend!.launchMayShowInputTransient?.() === false) this.retireInputTransients("launch shows none");
    // e.g. Codex could not read its session DB and chose a fallback (#984):
    // the operator should know which conversation this launch continues.
    const launchWarning = this.backend!.consumeLaunchWarning?.() ?? null;
    if (launchWarning) {
      this.logger.warn({ warning: launchWarning }, "Backend launch fell back");
      this.emit("backend_launch_warning", { name: this.name, message: launchWarning });
    }
    // #1811: what the launch left out and why (an effort this CLI or model does not take) — the Log tab, not the chat.
    for (const note of this.backend!.consumeQuietLaunchNotes?.() ?? []) {
      this.logger.info({ note }, "Launch note");
      this.emit("backend_launch_warning", { name: this.name, message: note, quiet: true });
    }

    // Ensure tmux session exists (may have been destroyed if all windows died)
    await this.paneHost.ensureSession(this.tmuxSessionName);
    if (this.stormWindow?.observeServerAlive(await this.paneHost.getServerPid(this.tmuxSessionName))) {
      this.emit("tmux_server_crash", this.name);
    }
    admit();
    let windowId: string;
    this.assertSessionOomAdmission();
    const retirementResources=this.requestContextStartupResources;
    if(retirementResources)retirementResources.pending++;
    try {
    if (reuseWindow) {
      this.controlClient?.unregisterWindow(this.tmux!.getWindowId());
      await this.tmux!.respawnWindow(cmd, resolvedCwd, repairAdmission ? admit : undefined);
      windowId = this.tmux!.getWindowId();
    } else {
      // A crash respawn makes a brand new window. The dead one stays registered
      // unless we say so — the respawn branch above already does.
      const retired = this.tmux!.getWindowId();
      windowId = await this.tmux!.createWindow(cmd, resolvedCwd, this.name);
      if (retired && retired !== windowId) this.controlClient?.unregisterWindow(retired);
    }
    if(retirementResources){
      const pid=await this.paneHost.getPanePid(this.tmuxSessionName,windowId);
      if(!pid||!Number.isSafeInteger(pid)||pid<=1)throw Error("Request startup process identity unavailable");
      retirementResources.windows.push({session:this.tmuxSessionName,window:windowId,pid});
    }
    }catch(error){if(retirementResources)retirementResources.unknown=true;throw error;}
    finally{if(retirementResources)retirementResources.pending--;}
    admit();
    if(helperLaunch)this.requestContextHelper!.confirm(helperLaunch);
    this.writeWindowId(windowId);
    // M-4087: the previous launch's CLI is gone now (respawned with -k, or a crashed pane): its files can go.
    try { this.backend!.launchSpawned?.(); } catch (err) { this.logger.debug({ err }, "Clearing the previous launch's files failed"); }

    // Enable remain-on-exit to capture exit codes on crash
    await this.tmux!.setRemainOnExit().catch(err => {
      this.logger.warn({ err }, "Failed to set remain-on-exit — exit codes will not be captured");
    });
    if (reuseWindow && !this.config.lightweight) {
      const outputLog = join(this.instanceDir, "output.log");
      await rotateLogIfNeededAsync(outputLog);
      await this.tmux!.pipeOutput(outputLog).catch(err => {
        this.logger.warn({ err }, "Failed to restore pipe-pane after wake");
      });
    }

    // Register with control client and wait for output + idle
    await this.controlClient?.registerWindow(windowId);
    this.bindInstanceStateOutputListener(windowId);
    if (this.controlClient) {
      const total = startupTimeoutMs ?? this.config.startup_timeout_ms ?? 25_000;
      const outputTimeout = Math.round(total * 0.6);
      const idleTimeout = total - outputTimeout;
      const hasOutput = await this.controlClient.waitForOutput(windowId, outputTimeout);
      if (!hasOutput) {
        // Fallback: some TUI backends (e.g. opencode) don't trigger tmux %output events.
        // Check pane content directly for ready pattern before giving up.
        const pane = await this.tmux!.capturePane();
        if (!this.backend!.getReadyPattern().test(pane)) return false;
      } else {
        await this.controlClient.waitForIdle(windowId, idleTimeout);
      }
    } else {
      await new Promise(r => setTimeout(r, 10_000));
    }

    admit();
    // Dismiss confirmation dialogs and verify CLI reached prompt.
    // With remain-on-exit, isWindowAlive() returns true even for dead panes,
    // but a startup crash would already be caught by waitForOutput/waitForIdle above.
    return this.finishStartupScan(STARTUP_DIALOG_BUDGET_MS);
  }

  /**
   * The last leg of a spawn: confirm the pane is not positively dead, then run
   * the dialog scan. The old pre-check used tmux's isWindowAlive(), which folds
   * every query failure into `false` — so one transient tmux error right here
   * read as "the CLI died", the caller abandoned --resume and cleared the
   * session, before the tri-state scanner ever got a look. Only a POSITIVE
   * dead pane fails; an unknown liveness is the scanner's problem (bounded,
   * session-preserving).
   */
  private async finishStartupScan(budgetMs: number): Promise<boolean> {
    if ((await this.paneLiveness()) === "dead") return false;
    const ready = await this.dismissDialogsUntilReady(budgetMs);
    // A fatal startup screen returns true (the spawn is over — respawning
    // would only re-show the same screen) but is NOT ready-for-delivery:
    // fatalStartupBlocked gates every pane write in deliverMessage.
    if (ready && !this.fatalStartupBlocked) this.firstDeliveryDelay.recordReady();
    return ready;
  }

  /**
   * Report the CLI's logged-out startup screen as an auth incident. Returns true
   * when this call reported it (the scan is then over: only re-login ends the
   * state); false when the screen is absent or was already reported this spawn.
   * `loginScreenActive`, when the backend flow has one, replaces the bare
   * pattern test so a transcript that merely mentions the screen cannot trip it.
   */
  private reportLoginScreen(pane: string): boolean {
    const flow = LOGIN_FLOWS[this.config.backend ?? "claude-code"];
    const onScreen = flow?.loginScreenActive ? flow.loginScreenActive(pane) : flow?.loginScreenPattern?.test(pane) === true;
    if (!onScreen || this.loginScreenReported) return false;
    this.loginScreenReported = true;
    this.authFailureUnresolved = true;
    this.logger.warn({ backend: this.config.backend }, "CLI is waiting at its sign-in screen — reporting auth error");
    this.emit("pty_error", {
      name: this.name,
      type: "auth_error",
      action: "pause",
      message: "CLI is waiting at its sign-in screen — credentials are missing or expired",
    });
    return true;
  }

  /**
   * Poll the pane within a wall-clock budget, dismiss the confirmation dialogs
   * the backend knows, and return true once the CLI shows a ready prompt with
   * no dialog on screen for two consecutive polls.
   *
   * Polls are spaced by `pollMs` and every key sequence / render wait counts
   * against the budget: Claude paints its session-resume prompt only after
   * loading the session, i.e. AFTER the first quiet moment, and three
   * back-to-back captures used to miss it — the scan then "assumed ok", the
   * `❯` inside the dialog satisfied the ready pattern, and the instance sat on
   * the dialog with deliveries free to press Enter into it.
   *
   * Only hard evidence returns false: a dead window or "command not found".
   * A transient capture failure is logged and retried; exhausting the budget is
   * logged at WARN and returns true — false makes the caller abandon --resume
   * and clear the session, which is the loss this code exists to prevent. The
   * delivery gate keeps refusing pastes while a blocking dialog is visible.
   */
  private async dismissDialogsUntilReady(budgetMs: number, pollMs = STARTUP_DIALOG_POLL_MS): Promise<boolean> {
    // Backend-specific startup dialogs, with hardcoded fallback for backward compat
    const startupDialogs: StartupDialog[] = this.backend?.getStartupDialogs?.() ?? [
      { pattern: /[❯›]\s*\d+\.\s*No/m, keys: ["Down", "Enter"], description: "Confirmation dialog — navigate past No" },
      { pattern: /[❯›]\s*Don't trust/m, keys: ["Up", "Up", "Enter"], description: "Trust dialog — navigate to trust option" },
      { pattern: /No, exit|No, quit|Don't trust|I accept|I trust|Yes, continue|Trust folder/i, keys: ["Enter"], description: "Generic confirmation dialog" },
      { pattern: /Resume Session/i, keys: ["Escape"], description: "Resume session picker — start fresh" },
    ];

    const deadline = performance.now() + budgetMs;
    const remaining = () => deadline - performance.now();
    const sleep = async () => { if (remaining() > 0) await new Promise(r => setTimeout(r, Math.min(pollMs, Math.max(remaining(), 0)))); };
    let cleanReadyPolls = 0;
    let lastDialog: StartupDialog | null = null;
    let lastTransient: InputUnavailableTransient | null = null;
    let captureFailures = 0;
    let lastPane: string | null = null;
    let attempts = 0;
    // A safety-critical startup choice is one-shot. If the CLI has not
    // repainted after Enter, let the following hold-only entry report it
    // instead of sending a second Enter into a possibly changed screen.
    const attemptedSafetyChoices = new Set<string>();
    // The scan belongs to this launch: its tmux, spawn and launch fence. A respawn, pause or stop that replaces any of
    // them retires it — a key meant for this launch's dialog must never reach the replacement (#1435 review).
    const ownerTmux = this.tmux;
    const ownerSpawn = this.spawnGeneration;
    const ownerFence = this.launchFenceEpoch;
    const owned = () => !this.deliveryWritesStopping && this.tmux === ownerTmux
      && this.spawnGeneration === ownerSpawn && this.launchFenceEpoch === ownerFence;
    do {
      this.startupAdmission?.();
      attempts++;
      if (!owned()) {
        this.logger.info("Startup dialog scan superseded by a newer launch, pause or stop — retiring without answering");
        return true;
      }
      let pane: string;
      try {
        pane = await this.tmux!.capturePane(); this.startupAdmission?.();
        lastPane = pane;
      } catch (err) {
        this.startupAdmission?.();
        // Transient tmux trouble is not evidence about the CLI. Returning false
        // here would clear the session; retry within the budget instead.
        lastPane = null;
        captureFailures++;
        this.logger.debug({ err, captureFailures }, "capture-pane failed during the startup dialog scan — retrying");
        // Only a POSITIVE dead pane ends the scan; an unanswerable liveness
        // query is the same transient trouble and must not clear the session.
        if ((await this.paneLiveness()) === "dead") return false;
        await sleep();
        continue;
      }
      try {
        // Some TUIs expose a real-looking input row before they accept Enter.
        // This phase clears by itself: never send a key, and let its structural
        // current-screen matcher outrank the otherwise-valid ready pattern.
        const transient = this.inputTransientInPane(pane);
        if (transient) {
          cleanReadyPolls = 0;
          lastDialog = null;
          lastTransient = transient;
          await sleep();
          continue;
        }
        lastTransient = null;
        // Try each startup dialog pattern before checking ready state
        let matched = false;
        lastDialog = null;
        // A safety choice already sent whose dialog is still on screen (the CLI dropped the key, or has not repainted
        // yet): it is never read as ready below — its own menu row can carry the ready glyph (`❯`).
        let answeredStillVisible: StartupDialog | null = null;
        for (const dialog of startupDialogs) {
          if (Daemon.dialogMatches(dialog, pane)) {
            if (dialog.autoResolutionKey
              && (((attemptedSafetyChoices.has(dialog.autoResolutionKey) || this.hasAutoDialogClaim(dialog))
                && !this.retrySafeDue(dialog)) || this.retrySafeHeld(dialog))) {
              answeredStillVisible ??= dialog;
              continue;
            }
            lastDialog = dialog;
            this.noteCodexReserveDialog(dialog, pane);
            this.noteLiveIncidentDialog(dialog, pane);
            cleanReadyPolls = 0;
            // Before the parked clock below claims it: a hold seen for the first time is said once, with its reason (#2893).
            const firstSight = this.dialogParkedKey !== Daemon.dialogKey(dialog);
            // Start the parked clock for every delivery-blocking dialog, exact
            // ones included: if the auto-dismiss keeps failing here, the human
            // report should count from first sight, not from the runtime scan.
            if (!dialog.fatal && this.deliveryBlockingDialogs().some(d => Daemon.dialogKey(d) === Daemon.dialogKey(dialog))) {
              this.trackDialogParked(dialog, pane);
            }
            // A fatal startup screen cannot be dismissed by keypresses (e.g. a
            // corrupt claude.json modal offering only "exit" / "reset config").
            // It must be caught HERE and not fall through to the ready check:
            // the modal contains the `❯` selector the ready pattern matches, so
            // it would otherwise pass as ready and queued messages would be
            // typed into the modal. Report the error (pause stops delivery) and
            // stop the retry loop — like the sign-in screen case below, only a
            // human fixing the config ends this state.
            if (dialog.fatal) {
              // Block deliveries BEFORE the emit: the pty_error pause handler
              // is async, and a queued message would otherwise win the race
              // and be pasted into the modal.
              this.fatalStartupBlocked = true;
              if (!this.fatalStartupReported) {
                this.fatalStartupReported = true;
                this.logger.warn({ description: dialog.description }, "Fatal startup screen detected — reporting instead of dismissing");
                this.emit("pty_error", { name: this.name, ...dialog.fatal });
              }
              return true;
            }
            if (dialog.holdOnly) {
              // Recognised but deliberately not answered (see RuntimeDialog.holdOnly).
              if (firstSight) {
                const reason = this.heldReasonLoggedKey !== Daemon.dialogKey(dialog) ? Daemon.heldReasonOf(dialog, pane) : {};
                if (Object.keys(reason).length) this.heldReasonLoggedKey = Daemon.dialogKey(dialog);
                this.logger.warn({ description: dialog.description, ...reason }, "Startup dialog held — not auto-answering, deliveries stay blocked");
              }
              this.trackDialogParked(dialog, pane);
              matched = true;
              break;
            }
            // Restart is exactly when inbound messages pile up, and nothing gates
            // delivery on `spawning`. Take the pane lock for the key sequence so a
            // queued message cannot be pasted into a half-dismissed trust dialog.
            const sent = await this.paneWriteLock.run(async () => {
              this.startupAdmission?.();
              // The capture above may have gone stale while waiting for the
              // write lock. Trust/other safety prompts must still be the
              // CURRENT menu, with the same safe cursor, at the instant of
              // the key send. A changed pane falls through to the next scan;
              // a pane that is no longer this launch's is not read or keyed.
              if (!owned()) return false;
              let answeredPane = pane;
              if (dialog.inputBlocked) {
                const currentPane = await this.tmux!.capturePane(); this.startupAdmission?.();
                // The capture is an await too: a replacement launched during it must find no answer recorded as its own.
                if (!owned()) return false;
                if (!Daemon.dialogMatches(dialog, currentPane)) return false;
                answeredPane = currentPane;
              }
              // Said of the screen actually answered — the one re-read under the lock (#2896 review).
              this.logger.info(Daemon.answerDetailOf(dialog, answeredPane), `Dismissing startup dialog: ${dialog.description}`);
              if (dialog.autoResolutionKey) {
                attemptedSafetyChoices.add(dialog.autoResolutionKey);
                this.claimAutoDialog(dialog);
              }
              this.noteRetrySafeSend(dialog);
              for (const [keyIndex, key] of dialog.keys.entries()) {
                this.startupAdmission?.();
                // Before every key, synchronously: the lock wait, the capture and the gap after the previous key can
                // each have seen a respawn, pause or stop.
                if (!owned()) return false;
                // M-4417 (Prism #5144): as in the runtime loop — the baseline first, then a fresh screen check at the key.
                const proofKey = keyIndex === dialog.keys.length - 1 && !!dialog.answerConfirmed;
                if (proofKey) { await this.takeAnswerBaseline(dialog, this.tmux!); if (!owned()) return false; }
                const keyScreen = this.nativePaneLifecycle || proofKey ? await this.tmux!.capturePane() : answeredPane;
                if (!owned() || !Daemon.dialogMatches(dialog, keyScreen)) return false;
                if (key === "Up" || key === "Down" || key === "Enter" || key === "Escape" || key === "Right") {
                  if (!await (this.nativePaneLifecycle ? this.tmux!.sendSpecialKey(key, undefined, { kind: "dialog", screen: keyScreen }) : this.tmux!.sendSpecialKey(key))) return false;
                } else {
                  if (!await (this.nativePaneLifecycle ? this.tmux!.sendKeys(key, { kind: "dialog", screen: keyScreen }) : this.tmux!.sendKeys(key))) return false;
                }
                await new Promise(r => setTimeout(r, 200));
              }
              this.noteDialogAnswered(dialog);
              return true;
            });
            if (!sent) {
              matched = true;
              break;
            }
            // Wait for next screen to render — bounded by what is left of the budget.
            const renderWait = Math.max(0, Math.min(10_000, remaining()));
            const wid = owned() ? ownerTmux?.getWindowId?.() : undefined;
            if (this.controlClient && wid) {
              await this.controlClient.waitForIdle(wid, renderWait);
            } else {
              await new Promise(r => setTimeout(r, Math.min(3_000, renderWait)));
            }
            if ((await this.paneLiveness()) === "dead") return false;
            matched = true;
            break;
          }
        }
        if (matched) {
          if (lastDialog?.holdOnly) await sleep();
          continue;
        }
        if (answeredStillVisible) {
          // Answered, still up: wait for it to go (or, for a retrySafe one, for its next send to fall due).
          lastDialog = answeredStillVisible;
          cleanReadyPolls = 0;
          await sleep();
          continue;
        }
        if (this.dialogParkedSince !== 0 && !this.deliveryBlockingDialogs().some(d => Daemon.dialogMatches(d, pane))) this.trackDialogParked(null);

        // A sign-in screen that carries the ready pattern's own glyph (Claude's
        // `❯ 1. …` login menu) must be recognised BEFORE the ready check, or the
        // ready check swallows it and the incident is never reported (#1074).
        if (LOGIN_FLOWS[this.config.backend ?? "claude-code"]?.loginScreenBeforeReady && this.reportLoginScreen(pane)) return true;

        // CLI is ready (pattern defined by each backend). Require it on two
        // consecutive polls: the first ready frame is also the moment a late
        // dialog is about to be painted over it.
        const readyPatternMatches = this.backend!.getReadyPattern().test(pane);
        // Codex's broad prompt/footer regex is necessary for inline layouts,
        // but startup must also prove that the current composer owns the
        // footer. This matters when a usage-limit picker is being resolved:
        // its old prompt can remain in scrollback while the reserve session is
        // still transitioning. Once the live composer is back, do not keep the
        // scan parked on the old limit text.
        const codexReady = this.backend!.binaryName !== "codex"
          || this.isCodexLivePaneSnapshot(pane);
        const nativeComposerReady = !this.nativePaneLifecycle || (this.backend?.readInputRow
          ? this.backend.readInputRow(pane) !== null : this.backend?.isDeliveryInputReadyPane?.(pane) === true);
        if (readyPatternMatches && codexReady && nativeComposerReady) {
          cleanReadyPolls++;
          if (cleanReadyPolls >= 2 || remaining() <= 0) {
            // A real ready prompt (with no fatal dialog on screen — those are
            // matched above, before this check) means the fatal screen is gone,
            // e.g. the user fixed the config and the instance respawned.
            this.fatalStartupBlocked = false;
            if (owned()) this.takeQuotaReplayBaseline(pane);
            return true;
          }
          await sleep();
          continue;
        }
        cleanReadyPolls = 0;

        // A CLI parked at its own sign-in screen is an AUTH incident: no dialog
        // key can dismiss it and no ready pattern will ever appear. Report it as
        // an auth error (the lifecycle double-checks with the token-free probe)
        // instead of letting it decay into crash/hang/MCP-died noise, and stop
        // the retry loop — only re-login (see /login) ends this state.
        if (this.reportLoginScreen(pane)) return true;

        // Fatal: command not found (must match full phrase to avoid false positives
        // like Kiro's "agent X not found, using default")
        if (/command not found|: not found$/m.test(pane)) return false;
      } catch (err) {
        this.startupAdmission?.();
        // Key sends / isWindowAlive failing: same rule — log, retry within the budget.
        this.logger.warn({ err }, "startup dialog scan step failed — retrying");
        if ((await this.paneLiveness()) === "dead") return false;
      }
      await sleep();
    } while (remaining() > 0);
    // Budget exhausted. Never silently: say which way it went.
    if (lastTransient) {
      this.logger.warn({ description: lastTransient.description, attempts, budgetMs },
        "Startup scan exhausted while CLI input was still unavailable — retaining the delivery guard");
    } else if (lastDialog) {
      this.logger.warn({ description: lastDialog.description, attempts, budgetMs },
        "Startup scan exhausted with a dialog still on screen — reporting the CLI alive; deliveries stay blocked until it is answered");
    } else {
      this.logger.warn({ attempts, budgetMs, captureFailures },
        "Startup scan exhausted without a ready prompt or a known dialog — assuming ready (unknown CLI screen)");
    }
    this.startupAdmission?.();
    if (owned() && lastPane !== null && !lastDialog && !lastTransient) this.takeQuotaReplayBaseline(lastPane);
    return true;
  }

  /**
   * Update and persist the last reply target. Ignores empty chatId (cross-instance
   * messages) so it never overwrites a real channel target. Persisted to
   * last-chat.json so the reply target survives a restart (see start()).
   */
  private updateLastChat(chatId?: string, threadId?: string, adapterId?: string): void {
    if (!chatId) return;
    const chatChanged = this.lastChatId !== chatId;
    this.lastChatId = chatId;
    // An unthreaded inbound must clear a previous topic rather than leaking it
    // into the next reply target.
    this.lastThreadId = threadId || undefined;
    if (adapterId) this.lastAdapterId = adapterId;
    else if (chatChanged) {
      // A NEW chat with no adapter named alongside it: the old adapter belonged
      // to the old chat, and keeping it asserts a pairing nobody supplied. That
      // is how one platform's chat id ends up being sent through another
      // platform's bot. Unknown is recoverable (a single-adapter fleet is
      // unambiguous anyway); a confidently wrong world is not.
      this.lastAdapterId = undefined;
    }
    try {
      writeFileSync(join(this.instanceDir, "last-chat.json"),
        JSON.stringify({ chatId: this.lastChatId, threadId: this.lastThreadId, adapterId: this.lastAdapterId }));
    } catch { /* best effort */ }
  }

  /**
   * How long a stop / pause / crash respawn / wake waits for a backend's session lookup before it
   * goes on with what it has (the cache or the persisted id). A missed checkpoint is retried at the
   * next idle observation — the same as when the lookup used to fail — and a clean stop must never
   * wait on a CLI listing for its whole 15 s timeout.
   */
  static readonly SESSION_CHECKPOINT_BUDGET_MS = 5_000;
  /** Idle observations ask a backend that needs a CLI lookup at most this often. */
  static readonly SESSION_CHECKPOINT_IDLE_THROTTLE_MS = 30_000;
  private lastIdleSessionRefreshAt = Number.NEGATIVE_INFINITY;

  /**
   * Persist the session id for a lifecycle transition. A backend that answers from a file (or not at
   * all) is saved at once, exactly as before. One that must ask a CLI (`refreshSessionId`, OpenCode)
   * is awaited — bounded — first, so the checkpoint is the CURRENT session, not a stale cache. The
   * lookup is the backend's own single-flight one: an idle observation already running it is joined,
   * not repeated. Never rejects.
   */
  /** The window-id file and its socket tag: a window-id without it is 2.3's (tmux-legacy.ts). */
  private writeWindowId(windowId: string): void {
    writeFileSync(join(this.instanceDir, "window-id"), windowId);
    tagWindowId(this.instanceDir, tmuxSocket(), windowId);
  }

  private checkpointSessionId(): Promise<void> | void {
    const refresh = this.backend?.refreshSessionId;
    if (this.skipResume || !refresh) { this.saveSessionId(); return; }
    return this.refreshThenSave(refresh.call(this.backend), Daemon.SESSION_CHECKPOINT_BUDGET_MS);
  }

  private async refreshThenSave(lookup: Promise<unknown>, budgetMs: number): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const budget = new Promise<void>(resolve => { timer = setTimeout(resolve, budgetMs); timer.unref?.(); });
    try {
      await Promise.race([lookup.then(() => undefined, () => undefined), budget]);
    } finally {
      if (timer) clearTimeout(timer);
    }
    this.saveSessionId();
  }

  /** The idle-observation checkpoint: persist what is known now, look again in the background at most every 30 s. */
  private checkpointSessionIdInBackground(): void {
    this.saveSessionId();
    const refresh = this.backend?.refreshSessionId;
    if (this.skipResume || !refresh) return;
    const now = Date.now();
    if (now - this.lastIdleSessionRefreshAt < Daemon.SESSION_CHECKPOINT_IDLE_THROTTLE_MS) return;
    this.lastIdleSessionRefreshAt = now;
    void refresh.call(this.backend).then(() => this.saveSessionId(), () => {});
  }

  private roomConversationState: RoomConversationGeneration | null = null;
  roomConversationGeneration(): string | null {
    try {
      // Local non-Claude backends checkpoint their own session below; do not replace it with a Claude-only field.
      if (this.nativePaneLifecycle || (this.config.backend ?? "claude-code") === "claude-code")
        this.roomConversationState?.observeSession(this.ownedWorkingSession);
    }
    catch (err) { this.logger.warn({err}, "Room conversation checkpoint failed"); return null; }
    return this.roomConversationState?.current() ?? null;
  }
  private resetRoomConversation(reattached = false): void {
    this.roomConversationState ??= new RoomConversationGeneration(this.instanceDir);
    try { this.roomConversationState.start(reattached); }
    catch (err) { this.logger.warn({err}, "Room conversation generation is unconfirmed"); }
  }
  private roomInputHandedOff(meta: Record<string,string>): void {
    const generation=meta.hub_room_context_generation;
    if (meta.from_instance!==HUB_REPORT_TARGET || !generation || generation!==this.roomConversationGeneration()) return;
    this.hubRoomInputEpoch++;
    this.broadcastFleetMessage({type:"hub_room_input",correlationId:meta.correlation_id,generation});
  }

  private saveSessionId(): void {
    if (this.nativePaneLifecycle) {
      try { this.nativePaneLifecycle.checkpointSession(); this.ownedWorkingSession = this.backend?.getSessionId() ?? null;
        this.roomConversationState?.observeSession(this.ownedWorkingSession); }
      catch (err) { this.logger.warn({ err }, "Native conversation checkpoint is unconfirmed"); }
      return;
    }
    // When a resume failure has forced a fresh start, don't persist the stale id
    // back from statusline.json — that would re-arm --continue and re-loop.
    if (this.skipResume) return;
    try {
      const sid = this.backend?.getSessionId();
      if (!sid) return;
      this.roomConversationState?.observeSession(sid);
      if ((this.config.backend ?? "claude-code") === "claude-code" && Buffer.byteLength(sid) <= 256
        && !/[\u0000-\u001f\u007f]/.test(sid) && this.ownedWorkingSession !== sid) {
        this.ownedWorkingSession = sid;
        // Reuse this existing owned checkpoint. An idle instance may have no
        // later state edge before an OOM; its journal must not stay unknown.
        this.publishWorkingState("process");
      }
      const path = join(this.instanceDir, "session-id");
      // Idle observations happen after turns. Avoid needless writes (and mtime
      // churn) while still updating the marker when /new changes the session.
      try {
        const previous = readFileSync(path, "utf-8").trim();
        if (previous === sid) return;
        if (previous) this.resetInboundPresentation();
      } catch { /* first checkpoint */ }
      writeFileSync(path, sid);
      this.sessionCheckpointWarningEmitted = false;
      this.logger.debug("Session id checkpointed");
    } catch (err) {
      // Session discovery is best-effort and must never break the pane state
      // monitor. Existing stop/pause checkpoints get another chance later.
      if (!this.sessionCheckpointWarningEmitted) {
        this.sessionCheckpointWarningEmitted = true;
        this.logger.warn({ err: (err as Error).message }, "Session id checkpoint failed");
      }
    }
  }

  private readContextPercentage(): number {
    return this.backend?.getContextUsage() ?? 0;
  }

  /** Set a model override for next spawn (used by failover logic) */
  setModelOverride(model: string | undefined): void {
    this.modelOverride = model;
  }

  /** Get the currently active model override */
  getModelOverride(): string | undefined {
    return this.modelOverride;
  }

  /** Public wrapper for graceful restart — wait for instance to be idle. */
  waitForIdle(quietMs = 5000): Promise<void> {
    return new Promise((resolve) => {
      const monitor = this.transcriptMonitor;
      // No transcript monitor (e.g. lightweight mode) — no events to wait for.
      if (!monitor) { setTimeout(resolve, quietMs); return; }

      const events = ["tool_use", "tool_result", "assistant_text"];
      let timer: ReturnType<typeof setTimeout>;
      let settled = false;

      const done = () => {
        if (settled) return;
        settled = true;
        // Always remove from the same monitor we registered on — avoids
        // imbalance if this.transcriptMonitor is later reassigned.
        events.forEach(e => monitor.removeListener(e, reset));
        resolve();
      };
      const reset = () => {
        clearTimeout(timer);
        timer = setTimeout(done, quietMs);
      };

      timer = setTimeout(done, quietMs);
      events.forEach(e => monitor.on(e, reset));
    });
  }

  // ── Context Rotation v3: Ring buffers ─────────────────────────

  private recordRecentUserMessage(content: string, meta: Record<string, string>): void {
    // Only record real user messages, not cross-instance messages
    if (!meta.user || meta.user.startsWith("instance:")) return;
    this.recentUserMessages.push({
      text: content.slice(0, 200),
      ts: meta.ts ?? new Date().toISOString(),
    });
    if (this.recentUserMessages.length > 10) this.recentUserMessages.shift();
  }

  private recordRecentEvent(event: RotationSnapshotEvent): void {
    this.recentEvents.push(event);
    if (this.recentEvents.length > 15) this.recentEvents.shift();
  }

  private recordRecentToolActivity(summary: string): void {
    if (!summary) return;
    this.recentToolActivity.push(summary);
    if (this.recentToolActivity.length > 10) this.recentToolActivity.shift();
  }

  // ── Context Rotation v3: Snapshot writer ──────────────────────

  writeRotationSnapshot(reason: string): RotationSnapshot {
    const statusline = this.readStatuslineData();
    const snapshot: RotationSnapshot = {
      instance: this.name,
      reason,
      created_at: new Date().toISOString(),
      working_directory: this.config.working_directory,
      session_id: this.backend?.getSessionId() ?? null,
      context_pct: this.readContextPercentage(),
      recent_user_messages: [...this.recentUserMessages],
      recent_events: [...this.recentEvents],
      recent_tool_activity: [...this.recentToolActivity],
      last_statusline: statusline ? {
        model: statusline.model?.display_name,
        cost_usd: statusline.cost?.total_cost_usd,
        five_hour_pct: statusline.rate_limits?.five_hour?.used_percentage,
        seven_day_pct: statusline.rate_limits?.seven_day?.used_percentage,
      } : undefined,
    };
    const snapshotPath = join(this.instanceDir, "rotation-state.json");
    writeFileSync(snapshotPath, JSON.stringify(snapshot, null, 2));
    this.snapshotConsumed = false;
    this.logger.info({
      reason,
      context_pct: snapshot.context_pct,
      user_msg_count: snapshot.recent_user_messages?.length ?? 0,
      event_count: snapshot.recent_events?.length ?? 0,
    }, "Snapshot written");
    return snapshot;
  }

  /** #1699: the claude config dir this instance's CLI uses — its credential profile's, else exactly as before. */
  private claudeConfigDir(): string {
    return claudeConfigDirFor(claudeProfileConfigDir(this.config.backend_options?.["claude-code"]));
  }

  /** Where this instance's CLI keeps the conversation a turn resume is judged on (#1699: claude's follows the profile). */
  private resumeRoots(workingDirectory: string): ResumeRoots {
    return { instanceDir: this.instanceDir, workingDirectory, claudeConfigDir: this.claudeConfigDir() };
  }

  /**
   * The credential profile's store this instance's CLI writes to, if any.
   *
   * The conversation lives in the same file as the login, so an instance on a
   * profile keeps its transcript there too — reading the shared store would
   * follow whichever *other* agent happens to be talking, or find nothing.
   * Built with the same `getAgendHome()` the launch prefix uses, or the two
   * would disagree about where the profile is.
   */
  private credentialProfileStore(): string | undefined {
    const backendName = this.config.backend ?? "claude-code";
    let profile: string | null;
    try {
      profile = resolveCredentialProfile(this.config.backend_options?.[backendName]);
    } catch {
      // A malformed name is refused where it is written; a transcript reader
      // must not take the instance down over it.
      return undefined;
    }
    if (!profile) return undefined;
    return credentialProfileStoreHome(getAgendHome(), backendName, profile);
  }

  /** Collect ring buffer data for handover to a replacement instance. */
  collectHandoverContext(): string {
    const lines: string[] = [];
    if (this.recentUserMessages.length > 0) {
      lines.push("Recent user messages:");
      for (const msg of this.recentUserMessages) lines.push(`- ${msg.text}`);
      lines.push("");
    }
    if (this.recentEvents.length > 0) {
      lines.push("Recent activity:");
      for (const ev of this.recentEvents) {
        if (ev.type === "assistant_text") lines.push(`- Assistant: ${ev.preview}`);
        else lines.push(`- ${ev.name}${ev.preview ? `: ${ev.preview}` : ""}`);
      }
      lines.push("");
    }
    if (this.recentToolActivity.length > 0) {
      lines.push("Recent tool activity:");
      for (const t of this.recentToolActivity) lines.push(`- ${t}`);
      lines.push("");
    }
    const pct = this.readContextPercentage();
    if (pct != null) lines.push(`Context usage: ${pct}%`);
    return lines.join("\n").slice(0, 4000);
  }

  private appendCrashHistory(data: { exitCode?: number; lastOutput?: string; crashType: "server" | "window"; reason?: string; oomEvidence?: SelfOomEvidence }): void {
    try {
      const historyPath = join(this.instanceDir, "crash-history.jsonl");
      const entry = {
        timestamp: new Date().toISOString(),
        instance: this.name,
        crashType: data.crashType,
        exitCode: data.exitCode,
        reason: data.reason,
        ...(data.oomEvidence ? { oomEvidence: data.oomEvidence } : {}),
        lastOutput: data.lastOutput,
        crashCount: this.crashCount + 1,
        crashesInWindow: this.crashTimestamps.length,
      };
      appendFileSync(historyPath, JSON.stringify(entry) + "\n");

      // Rotate based on file size (cheaper than parsing every time)
      try {
        const stat = statSync(historyPath);
        if (stat.size > 512_000) {
          const content = readFileSync(historyPath, "utf-8");
          const lines = content.trim().split("\n").filter(Boolean);
          writeFileSync(historyPath, lines.slice(-50).join("\n") + "\n");
        }
      } catch { /* best effort */ }
    } catch { /* best effort */ }
  }

  private readStatuslineData(): import("./types.js").StatusLineData | null {
    try {
      const sf = join(this.instanceDir, "statusline.json");
      return JSON.parse(readFileSync(sf, "utf-8"));
    } catch {
      return null;
    }
  }

  // ── Repo Checkout ─────────────────────────────────────────

  private async handleCheckoutRepo(
    args: Record<string, unknown>,
    respond: (result: unknown, error?: string) => void,
  ): Promise<void> {
    const { execFile: execFileCb } = await import("./child-process.js");
    const { promisify } = await import("node:util");
    const execFileAsync = promisify(execFileCb);

    const rawSource = args.source as string | undefined;
    if (!rawSource) { respond(null, "checkout_repo: missing required argument 'source'"); return; }
    const expanded = rawSource.replace(/^~/, process.env.HOME || "~");

    // Resolve instance name to working_directory via IPC query
    // If source doesn't look like a path, treat it as an instance name
    if (!expanded.startsWith("/")) {
      // Broadcast to get instance info — but we don't have fleet config in daemon.
      // Instead, rely on fleet manager to resolve. For now, reject non-path sources.
      respond(null, `Source must be an absolute path or ~-prefixed path. Use describe_instance to find a repo's working_directory.`);
      return;
    }
    // Normalize to collapse any `..` segments.
    const source = resolve(expanded);

    const branch = (args.branch as string) || "HEAD";
    // Validate branch ref: git refs allow [A-Za-z0-9._/-], reject `..` to prevent
    // worktreePath escape via basename(source)-${branch.replace("/", "-")}.
    // Reject leading `-` or `+` so git cannot interpret the value as an option
    // flag (e.g. `--upload-pack=...`), which execFile cannot prevent on its own.
    if (!/^[A-Za-z0-9._/-]+$/.test(branch) || branch.includes("..") || /^[-+]/.test(branch)) {
      respond(null, `Invalid branch name: ${branch}`);
      return;
    }

    // Verify it's a git repo
    try {
      await execFileAsync("git", ["rev-parse", "--git-dir"], { cwd: source });
    } catch {
      respond(null, `Not a git repository: ${source}`);
      return;
    }

    mkdirSync(join(this.instanceDir, "repos"), { recursive: true, mode: 0o700 });
    // Only a fresh direct child of a real repos/ directory (never through a symlinked repos/, never an existing path).
    const target = checkoutTarget(this.instanceDir, source, branch);
    if (!target.ok) { respond(null, `checkout_repo: ${target.reason}`); return; }
    const worktreePath = target.path;

    try {
      // Resolve branch/ref to verify it exists. `--end-of-options` keeps git from ever reading branch as an option
      // flag (defense in depth on top of the regex above). Not `--`: rev-parse then reads branch as a path, and
      // `--verify` fails for every ref ("Needed a single revision"), which broke checkout_repo entirely.
      await execFileAsync("git", ["rev-parse", "--verify", "--end-of-options", `${branch}^{commit}`], { cwd: source });
      await execFileAsync("git", ["worktree", "add", "--detach", worktreePath, "--end-of-options", branch], { cwd: source });
      const { stdout: commitHash } = await execFileAsync("git", ["rev-parse", "--short", "HEAD"], { cwd: worktreePath });
      // Recorded so release_repo can tell this instance's checkout of this repository from anything else.
      try {
        const { stdout: common } = await execFileAsync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: worktreePath });
        const root = reposRoot(this.instanceDir);
        if (root.ok) writeCheckouts(root.path, { ...readCheckouts(root.path), [worktreePath]: common.trim() });
      } catch { /* unrecorded: release still requires a listed linked worktree */ }
      respond({ path: worktreePath, branch, source, commit: commitHash.trim() });
    } catch (err) {
      respond(null, `Failed to checkout: ${(err as Error).message}`);
    }
  }

  private async handleReleaseRepo(
    args: Record<string, unknown>,
    respond: (result: unknown, error?: string) => void,
  ): Promise<void> {
    // Containment first (real paths, strictly inside this instance's repos/), then proof it is a git worktree.
    // Nothing that fails either check is ever removed.
    const candidate = releaseCandidate(this.instanceDir, args.path);
    if (!candidate.ok) { respond(null, `Cannot release: ${candidate.reason}`); return; }
    const root = reposRoot(this.instanceDir);
    if (!root.ok) { respond(null, `Cannot release: ${root.reason}`); return; }
    const { execFile: execFileCb } = await import("./child-process.js");
    const { promisify } = await import("node:util");
    const execFileAsync = promisify(execFileCb);
    const git = async (gitArgs: string[], cwd: string) => (await execFileAsync("git", gitArgs, { cwd })).stdout;
    const worktree = await verifyWorktree(root.path, candidate.path, git);
    if (!worktree.ok) { respond(null, `Cannot release: ${worktree.reason}`); return; }
    const repoPath = candidate.path;

    try {
      await git(["--git-dir", worktree.commonDir, "worktree", "remove", "--force", repoPath], worktree.commonDir);
    } catch {
      // Fallback for a verified worktree only: remove it, then let its repository forget it.
      try { rmSync(repoPath, { recursive: true, force: true }); } catch { /* best effort */ }
      try { await git(["--git-dir", worktree.commonDir, "worktree", "prune"], worktree.commonDir); } catch { /* best effort */ }
    }
    try {
      const records = readCheckouts(root.path);
      if (repoPath in records) { delete records[repoPath]; writeCheckouts(root.path, records); }
    } catch { /* the worktree is gone; a stale record only refuses a later, different repo at this path */ }
    respond({ released: true, path: repoPath });
  }

  private buildSnapshotPrompt(): string | null {
    const snapshotPath = join(this.instanceDir, "rotation-state.json");
    try {
      if (!existsSync(snapshotPath)) return null;
      const snapshot: RotationSnapshot = JSON.parse(readFileSync(snapshotPath, "utf-8"));

      // Mark consumed in-memory to prevent re-injection on crash respawn.
      // Delete file so subsequent daemon restarts don't re-inject stale snapshot.
      this.snapshotConsumed = true;
      try { unlinkSync(snapshotPath); } catch { /* best effort */ }

      const lines: string[] = ["## Previous Session Snapshot", ""];
      lines.push(`Restart reason: ${snapshot.reason}`);
      if (snapshot.context_pct != null) lines.push(`Previous context usage: ${snapshot.context_pct}%`);
      if (snapshot.session_id) lines.push(`Previous session id: ${snapshot.session_id}`);
      lines.push(`Working directory: ${snapshot.working_directory}`);
      lines.push("");

      if (snapshot.recent_user_messages && snapshot.recent_user_messages.length > 0) {
        lines.push("Recent user messages:");
        for (const msg of snapshot.recent_user_messages) {
          lines.push(`- ${msg.text}`);
        }
        lines.push("");
      }

      if (snapshot.recent_events && snapshot.recent_events.length > 0) {
        lines.push("Recent activity:");
        for (const ev of snapshot.recent_events) {
          if (ev.type === "assistant_text") {
            lines.push(`- Assistant: ${ev.preview}`);
          } else {
            lines.push(`- ${ev.name}${ev.preview ? `: ${ev.preview}` : ""}`);
          }
        }
        lines.push("");
      }

      lines.push("Instruction:");
      lines.push("Resume work from this snapshot when relevant. Do not assume anything not stated here.");

      // Enforce 2000-char budget
      let result = lines.join("\n");
      if (result.length > 2000) {
        result = result.slice(0, 1997) + "...";
      }
      return result;
    } catch {
      return null;
    }
  }

}
