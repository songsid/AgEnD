import {requestUncertainHumanImages} from "./request-context-human.js";
import {labelHubRequest} from "./request-hub-context.js";
import {labelUnprovedRequest} from "./request-context-unproved-label.js";
import {labelOutsideRequest} from "./request-context-outside-label.js";
import {prepareRequestNativeHumanInput} from "./request-context-native-human.js";
import { RequestHumanInputStore, type RequestHumanAdmissionFacts, requestHumanInputBlockers } from "./request-context-human.js";
import type { RetainedHumanControl } from "./retained-human-control.js";
import { RequestContextWorkStore } from "./request-context-work.js";
import { RequestContextInstallationStore, readRequestContextInstallation } from "./request-context-installation.js";
import {assertRequestHubContactImage,type RequestHubTeam} from "./request-context-policy.js";
import {RequestContextReturns,requestContextDeliveryChildId,requestContextReturnBlockers,registerRequestContextReturnDispatcher,assertRequestContextReturnsCompatibility,REQUEST_CONTEXT_RETURNS_TABLE} from "./request-context-returns.js";
import type {PreparedRequestContextInput,RequestContextRuntimeOwner} from "./request-context-turns.js";
import { updateTrialRefusal, type QuiescenceGate } from "./update-quiescence.js";
import { RequestContactCards, type RequestContactCardsHost } from "./request-contact-card.js";
import { RequestContextDrain } from "./request-context-drain.js";
import { RequestContextMigrationShadow, type RequestMigrationHost } from "./request-context-migration.js";
import { RequestContactGate, type RequestContactGateHost } from "./request-contact-gate.js";
import { WorkingRecoveryStore, WORKING_RECOVERY_KIND, type RecoveryEpisode } from "./working-recovery.js";
import { initializeSeenPeople, isSeenPerson, listSeenPeople, noteSeenPerson, pruneSeenPeople, SEEN_PEOPLE_KEEP_DAYS, type SeenPerson } from "./guest-seen-people.js";
import {
  createGuestTelegramInviteRow,
  initializeGuestTelegramInvites,
  isRedeemedTelegramGuest,
  listGuestTelegramInviteRows,
  pruneGuestTelegramInvites,
  redeemedTelegramGuestInfo,
  redeemGuestTelegramInviteRow,
  revokeGuestTelegramInviteRow,
  type CreateGuestTelegramInviteResult,
  type GuestTelegramInviteView,
} from "./guest-telegram-invites.js";
import { measureSyncWork } from "./sync-work-attribution.js";
import Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { t } from "./locale.js";
import type { QueueResumePolicy } from "./delivery-queue-evidence.js";
import { RoomContactRules } from "./room-contact-rules.js";
import { RoomContactFlow } from "./room-contact-flow.js";
import { ContactAuthStore } from "./contact-auth-store.js";
import { FleetDoorOperationStore } from "./fleet-door-operations.js";
import { RequestContextStore, requestContextDigest, requestContextJson } from "./request-context-store.js";
import { RequestContextRecoveryStore } from "./request-context-recovery.js";
import { RequestOperationBindingV1Schema, type RequestContextV1, type RequestOperationBindingV1 } from "./request-context-protocol.js";
import { registerRequestContextDispatcher, assertRequestContextCompatibility, activateRequestContextBarrier, type RequestContextCompatibilityOptions, type RequestContextDispatchVersion } from "./request-context-compatibility.js";
import { validateRuntimeTranscriptReference, type RuntimeTranscriptReference } from "./runtime-pane-transcript-protocol.js";
import { WorkingStateJournal, type WorkingStateSnapshot, type WorkingStateReference } from "./working-state-journal.js";
import { steerInboundEnvelope, btwInboundEnvelope, initializeHumanReceipts, createHumanReceipt, getHumanReceipt, bindHumanReceipt, rebindUnwrittenHumanReceipt, settleHumanReceipt, queryHumanReceipt, maxWebAuthorityEpoch, deliveredMessageHours, pruneMessageHours,
  type HumanOrigin, type HumanReceiptRow, type HumanReceiptProof } from "./human-delivery-receipts.js";

export const DURABLE_DELIVERY_MAX_ATTEMPTS = 8;
export const DURABLE_DELIVERY_MAX_AGE_MS = 24 * 60 * 60_000;
export const DURABLE_DELIVERY_ABORT_BACKOFF_MS = 5_000;
export const DEFAULT_REPLY_OBLIGATION_TTL_MS = 24 * 60 * 60_000;

export interface DaemonDeliveryPort {
  clearTurnAttention?(deliveryId: string, targetBootId: string, attemptNo: number): void;
  begin(deliveryId: string, targetBootId: string, attemptNo: number, evidence?: DeliveryAttemptEvidence): "begun" | "duplicate" | "stale";
  markEnterStarted(deliveryId: string, targetBootId: string, attemptNo: number): boolean;
  abort(deliveryId: string, targetBootId: string, attemptNo: number, reason: string): boolean;
  complete(deliveryId: string, targetBootId: string, attemptNo: number, outcome: "delivered" | "failed" | "uncertain", evidence?: string): boolean;
  retryBeforeBegin(deliveryId: string, targetBootId: string, attemptNo: number, reason: string, delayMs?: number): boolean;
  /** Owned dual-marker control only: its leading delivery id names this exact bound human receipt/wire. */
  ownsHumanControlReceipt?(deliveryId: string, targetBootId: string, attemptNo: number, receiptId: string, ownerKey: string, wireSha256: string): boolean;
  /**
   * #1209: read-side query so a restarted daemon can tell whether the
   * interrupted turn's delivery is still owned by the durable path.
   * Optional — the concrete DeliveryOutbox already satisfies it via get().
   */
  get?(deliveryId: string): { state: OutboxState } | undefined;
  /** M-5325: the interruption's one receipt, written before anything but the coordinator tells the agent to go on. */
  settleInterruptedWork?(instance: string, bootId: string, reason: string): "settled" | "already" | "none";
  /** #1201: the CLI's transcript shows this attempt's delivery consumed (see DeliveryOutbox.markConsumed). */
  markConsumed?(deliveryId: string, targetBootId: string, attemptNo: number, via: ConsumedVia, evidence: string): MarkConsumedResult;
  /** M-4293: a delivered message the CLI swallowed (its sign-in had ended) and could not send again in time. */
  markNotDelivered?(deliveryId: string, targetInstance: string, reason: string, opts?: { closeObligation?: boolean }): boolean;
}

/** #1201: how the CLI took the delivery — as its own turn, or absorbed into the running turn at a tool boundary. */
export type ConsumedVia = "turn" | "mid_turn";
/**
 * `marked`: a delivered row now carries consumed_at; `upgraded`: an uncertain row is delivered (its unsent failure
 * notice cancelled); `already`: it was marked before; `ignored`: a state a transcript hit does not change (failed, a
 * newer attempt, another boot's attempt).
 */
export type MarkConsumedResult = "marked" | "upgraded" | "already" | "ignored";

export type OutboxState =
  | "queued"
  | "delivering"
  | "submission_started"
  | "reconciliation_pending"
  | "retry_wait"
  | "delivered"
  | "failed"
  | "uncertain"
  | "cancelled";

/**
 * M-4295: the states of a delivery still on its way to its target, so an agent with one is not at rest. `uncertain` is not
 * one: it is final (reconciliation ran out of evidence) and stays until it is acknowledged or pruned. Counted as on its
 * way, a weeks-old one kept an idle agent "busy" forever, and Keep connection alive and the account switch never ran.
 */
export const DELIVERY_ON_ITS_WAY_STATES: readonly OutboxState[] = Object.freeze(["queued", "retry_wait", "delivering", "submission_started", "reconciliation_pending"]);

export interface NewOutboxDelivery {
  operationId: string;
  sourceKey: string;
  sourceInstance: string;
  sourceDaemonBootId: string;
  targetInstance: string;
  targetSession?: string;
  kind: string;
  correlationId?: string;
  payload: Record<string, unknown>;
  /** Validated again at the atomic admission boundary using sourceInstance. */
  forwards?: readonly string[];
  /** Requested mode before transient predecessor/capability fallback; pins forwarded retries. */
  requestedKind?: string;
}

export interface OutboxDelivery {
  deliveryId: string;
  operationId: string;
  sourceKey: string;
  sourceInstance: string;
  sourceDaemonBootId: string;
  targetInstance: string;
  targetSession: string | null;
  targetDaemonBootId: string | null;
  kind: string;
  correlationId: string | null;
  payload: Record<string, unknown>;
  state: OutboxState;
  attemptNo: number;
  createdSeq: number;
  /** ISO admission time. */
  createdAt?: string;
  managerBootId: string | null;
  responseDeliveredAt: string | null;
  nextAttemptAt: string | null;
  lastError: string | null;
  reconciliationPending: boolean;
}

export type DeliveryStatusSelector =
  | { deliveryId: string; operationId?: never; correlationId?: never; messageId?: never; limit?: never; cursor?: never }
  | { operationId: string; deliveryId?: never; correlationId?: never; messageId?: never; limit?: number; cursor?: string }
  | { correlationId: string; deliveryId?: never; operationId?: never; messageId?: never; limit?: number; cursor?: string }
  /**
   * #856: the `message_id` a receiver sees in the envelope header. Lets an
   * agent check that a peer message it is about to act on was really
   * delivered by the fleet — a model can "see" one nobody sent.
   */
  | { messageId: string; deliveryId?: never; operationId?: never; correlationId?: never; limit?: number; cursor?: string };

/** The one mapping from validated tool/CLI arguments to a selector. */
export function deliveryStatusSelector(args: {
  delivery_id?: string; operation_id?: string; correlation_id?: string; message_id?: string; limit?: number; cursor?: string;
}): DeliveryStatusSelector {
  const page = { ...(args.limit !== undefined ? { limit: args.limit } : {}), ...(args.cursor ? { cursor: args.cursor } : {}) };
  if (args.delivery_id) return { deliveryId: args.delivery_id };
  if (args.operation_id) return { operationId: args.operation_id, ...page };
  if (args.message_id) return { messageId: args.message_id, ...page };
  return { correlationId: args.correlation_id!, ...page };
}

/** sha256 of a delivered text, as hex. The same function hashes admission and paste. */
export function deliveryContentDigest(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** The text a durable row delivers, for kinds whose payload carries one. */
function payloadContent(payload: unknown): string | null {
  const content = payload && typeof payload === "object" ? (payload as Record<string, unknown>).content : undefined;
  return typeof content === "string" ? content : null;
}

/** #926 reminders and overdue notices; never themselves the subject of a failure notice. */
export const REPLY_OBLIGATION_NOTICE_KIND = "reply_obligation_notice";
/** A fleet-level notice to an agent (e.g. General), from AgEnD itself. */
export const SYSTEM_NOTICE_KIND = "system_notice";
/**
 * How long a system notice waits for its target. Longer than ordinary
 * deliveries on purpose: it exists for a target that is down — a General the
 * same broken CLI stopped — and must still be there when that is fixed.
 * Ordinary deliveries keep DURABLE_DELIVERY_MAX_AGE_MS.
 */
export const SYSTEM_NOTICE_MAX_AGE_MS = 14 * 24 * 60 * 60_000;

/** The age limit for a row of this kind, given the limit ordinary rows get. */
function maxAgeForKind(kind: string, ordinaryMaxAgeMs: number): number {
  return kind === SYSTEM_NOTICE_KIND ? Math.max(ordinaryMaxAgeMs, SYSTEM_NOTICE_MAX_AGE_MS) : ordinaryMaxAgeMs;
}

/** Kinds that carry a peer request or its answer. Broadcasts are one-to-many and deferred (#926 §6). */
const REPLY_OBLIGATION_KINDS = ["fleet_inbound", "steer"] as const;

function payloadRequiresReply(payload: unknown): boolean {
  const meta = payload && typeof payload === "object" ? (payload as Record<string, unknown>).meta : undefined;
  return !!meta && typeof meta === "object" && (meta as Record<string, unknown>).requires_reply === "true";
}

/** S-349: every parse of a row's payload goes through here, so a test can count what one pump parses. */
let payloadParses = 0;
export function deliveryPayloadParseCount(): number { return payloadParses; }
function parsePayload(json: string): Record<string, unknown> {
  payloadParses++;
  return JSON.parse(json) as Record<string, unknown>;
}

/** Whether a row's payload asks for a reply (an unreadable payload: no). */
function rowRequiresReply(row: OutboxRow): boolean {
  try { return payloadRequiresReply(parsePayload(row.payload_json)); } catch { return false; }
}

function payloadMessageId(payload: unknown): string | null {
  const meta = payload && typeof payload === "object" ? (payload as Record<string, unknown>).meta : undefined;
  const id = meta && typeof meta === "object" ? (meta as Record<string, unknown>).message_id : undefined;
  return typeof id === "string" && id.length > 0 ? id : null;
}

/** How far one of AgEnD's own notices has got (DeliveryOutbox.noticeProgress). */
export interface NoticeProgress {
  target: string;
  state: OutboxState;
  createdAt: string;
  finishedAt: string | null;
  /** When the CLI's transcript showed the instance took it up (#1201); null until then. */
  consumedAt: string | null;
  /** M-3908: why a `failed` notice failed, as a category (noticeFailure); absent for any other state. */
  failure?: NoticeFailure;
}

/** Why one of AgEnD's own notices failed, for a person to read: the instance stayed unavailable until the notice expired, several tries did not get through, or the submission itself failed. */
export type NoticeFailure = "expired" | "attempts" | "other";

/** The category of a failed notice's recorded error (the categories safeErrorSummary reads); never the recorded text itself. */
export function noticeFailure(lastError: string | null): NoticeFailure {
  const e = (lastError ?? "").toLowerCase();
  if (e.includes("ttl expired")) return "expired";
  if (e.includes("attempt limit")) return "attempts";
  return "other";
}

export interface DeliveryStatusItem {
  request_provenance?:import("./request-context-view.js").RequestProvenanceView;
  delivery_id: string;
  operation_id: string;
  correlation_id: string | null;
  source_instance: string;
  target_instance: string;
  kind: string;
  state: OutboxState;
  attempt_no: number;
  created_at: string;
  updated_at: string;
  status_summary: string;
  error_summary: string | null;
  safe_to_retry: boolean;
  /** Fleet message ID of the delivered envelope, when it had one. */
  message_id: string | null;
  /** sha256 of the delivered text as admitted (#856). */
  content_sha256: string | null;
  /**
   * The text as admitted — only on a `message_id` query by the row's own
   * source or target: the caller already sent or received it, and verifying
   * a value (a SHA, a PR number) needs the text, not just its digest. Every
   * other query, and operator reads, stay redacted as before (#982).
   */
  content?: string | null;
  /** Recorded explicit disclosures; never inferred from the message text. */
  forwarded_by?: Array<{ source_instance: string; message_id: string; forwarded_at: string }>;
  /** Only trusted human evidence rows carry origin. Agent relays never inherit it. */
  origin?: HumanOrigin;
  wire_content_sha256?: string | null;
  delivered_at?: string | null;
  proof_kind?: HumanReceiptProof["tag"] | "owned-native-exec" | null;
  /** #1939: who authorized a human receipt — platform, web-session or none — written at admission (not delivery evidence). */
  authority?: import("./authority/web-authority.js").HumanAuthority;
  /**
   * How the message was routed, in send_to_instance's own words: `steer` (into the live turn) or `idle_queue` (as the
   * next message). The fleet decided this at admission; it is the row's kind.
   */
  delivery_mode: "steer" | "idle_queue";
  /** How input was written: a pane submission or an owned native exec; null before any. */
  submission_mode: DurableSubmissionMode | "native_exec" | null;
  /** #1201: when the CLI's transcript showed it consumed — accepted is not read; null until then (or never seen). */
  consumed_at: string | null;
  /** #1201: `turn` (taken as its own turn) or `mid_turn` (absorbed into a running turn at a tool boundary). */
  consumed_via: ConsumedVia | null;
  /** #926: the reply this request is owed, when it asked for one. */
  reply_obligation?: { state: "open" | "answered" | "expired"; opened_at: string; last_asked_at: string; nudged_at: string | null; overdue_notified_at: string | null; answered_at: string | null; expired_at?: string | null } | null;
  /**
   * #1641: while `queued` / `retry_wait`, why the target is not taking it, in words (`The CLI appears stuck.`, paused, a
   * dialog, a login failure); null when nothing known holds it (it is simply next in line). Added by the fleet, which
   * knows the target's live state; absent on other states.
   */
  waiting_reason?: string | null;
}

/**
 * #926: a peer asked with `requires_reply` and the owner has not answered it
 * through the fleet yet. Terminal text is not an answer: only a message the
 * owner sends back to the requester with the same correlation_id answers it.
 * #1694 can separately expire its automatic tracking without recording an answer.
 */
export interface ReplyObligation {
  correlationId: string;
  requesterInstance: string;
  ownerInstance: string;
  requestDeliveryId: string;
  openedAt: string;
  lastAskedAt: string;
  state: "open" | "answered" | "expired";
  nudgedAt: string | null;
  overdueNotifiedAt: string | null;
  answeredAt: string | null;
  answeredDeliveryId: string | null;
  expiredAt: string | null;
}

export interface DeliveryStatusPage {
  items: DeliveryStatusItem[];
  next_cursor: string | null;
}

export type DurableSubmissionMode = "idle_submit" | "native_queue_handoff" | "steer" | "raw_paste";

/** Checkpoint committed with begin, before any pane paste can occur. */
export interface DeliveryAttemptEvidence {
  backend: string;
  backendVersion?: string | null;
  windowId: string | null;
  transcriptPath: string | null;
  transcriptOffset: number | null;
  transcriptSessionId: string | null;
  /** Native runner identity. Its local path remains null so older readers hold rather than open a remote path. */
  runtimeTranscript?: RuntimeTranscriptReference | null;
  submissionMode: DurableSubmissionMode;
  queueResumePolicy?: QueueResumePolicy;
  /** sha256 of the text the target daemon received, before formatting (#856). */
  pastedContentSha256?: string | null;
  /** sha256 of the exact string handed to the pane write (#856). */
  pastedBytesSha256?: string | null;
}

export interface DeliveryReconciliationCandidate extends OutboxDelivery {
  attempt: {
    targetDaemonBootId: string;
    attemptNo: number;
    backend: string | null;
    backendVersion: string | null;
    windowId: string | null;
    transcriptPath: string | null;
    transcriptOffset: number | null;
    transcriptSessionId: string | null;
    runtimeTranscript?: RuntimeTranscriptReference | null;
    runtimeTranscriptInvalid?: boolean;
    submissionMode: DurableSubmissionMode | null;
    queueResumePolicy: QueueResumePolicy | null;
    enterStartedAt: string | null;
  };
}

type RuntimeAttemptScope = Pick<DeliveryAttemptEvidence, "windowId" | "transcriptPath" | "transcriptOffset" | "transcriptSessionId"> & { backend: string | null };
function runtimeAttemptReference(value: unknown, evidence: RuntimeAttemptScope): RuntimeTranscriptReference {
  const ref = validateRuntimeTranscriptReference(value);
  if (evidence.transcriptPath !== null || evidence.backend !== ref.provider || evidence.windowId !== ref.paneId
    || evidence.transcriptOffset !== ref.cursor.offset || evidence.transcriptSessionId !== ref.cursor.sessionId) throw Error("Runtime transcript evidence differs from its delivery attempt");
  return ref;
}
function readRuntimeAttemptReference(text: string | null, evidence: RuntimeAttemptScope): Pick<DeliveryReconciliationCandidate["attempt"], "runtimeTranscript" | "runtimeTranscriptInvalid"> {
  if (text == null) return {};
  try {
    if (typeof text !== "string" || Buffer.byteLength(text) > 4096) throw Error();
    return { runtimeTranscript: runtimeAttemptReference(JSON.parse(text), evidence) };
  } catch { return { runtimeTranscript: null, runtimeTranscriptInvalid: true }; }
}

/**
 * The exact statement `needsAttention` runs; exported so the plan test checks this text and no copy of it. A silent
 * schedule's raw paste is never an item (#1647): nobody can act on it, the next run goes ahead anyway, and the fleet's
 * notice to the leader (with the cause) is its whole report. Every human-originated row stays.
 *
 * M-3098 (user decision 11-14): Needs you lists only delivery problems a person must act on. AgEnD's own notices
 * (source `agend-system`: reply reminders, delivery-outcome and quota notices) and broadcasts (information sent to
 * many, nothing to answer) are left out; the agent-to-agent and human messages stay, failed or unconfirmed.
 */
// #5553: a later reverse message answers the same thread at admission (as for
// reply obligations). Read it here so old rows and replies racing complete()
// work too. Keep both lookups indexed and filter before the per-digest limit.
export const NEEDS_ATTENTION_SQL = `
  SELECT delivery_id, state, source_instance, target_instance, kind, finished_at, last_error
  FROM deliveries INDEXED BY idx_delivery_attention
  WHERE state IN ('uncertain','failed') AND acknowledged_at IS NULL AND finished_at >= ?
    AND (state = 'failed' OR (
      (turn_settled_at IS NULL OR COALESCE(last_error, '') NOT IN ('post-submit-proof:unproven','post-submit-proof:unverifiable'))
      AND NOT (kind IN ('fleet_inbound','steer') AND correlation_id IS NOT NULL AND correlation_id <> ''
        AND source_instance <> target_instance AND EXISTS (
          SELECT 1 FROM deliveries AS answer INDEXED BY idx_delivery_correlation_seq
          WHERE answer.correlation_id=deliveries.correlation_id AND answer.created_seq>deliveries.created_seq
            AND answer.created_at>=COALESCE(deliveries.submitted_at,deliveries.created_at)
            AND answer.source_instance=deliveries.target_instance AND answer.target_instance=deliveries.source_instance
            AND answer.kind IN ('fleet_inbound','steer')
        ))
    ))
    AND NOT (kind = 'raw_paste' AND source_key LIKE 'schedule:%')
    AND source_instance <> 'agend-system' AND kind <> 'broadcast'
  ORDER BY finished_at DESC LIMIT ?`;

/**
 * M-3963: an earlier unscoped uncertain delivery with no second party — an agent's own schedule or a send to itself — or
 * one of AgEnD's own operational notices is no contact between agents, so it never holds the first On of request-based
 * contact approvals. Scoped rows, schedules aimed at another agent and broadcasts still do. Used against `deliveries d`.
 * Fable #4638: only the agend-system notices listed here are AgEnD's own (a delivery outcome, working recovery, background
 * jobs a restart ended (M-5443), a Kiro or
 * MCP problem, and M-4097's Hub question held until the owner saves a sharing policy); any other agend-system row — a
 * task-board notice quoting another agent, a reply reminder, a contact outcome, poll results, human control, or a notice
 * added later — still holds the On.
 */
export const REQUEST_CONTEXT_UNCERTAIN_NO_CONTACT_SQL = "(d.source_instance=d.target_instance OR d.source_instance='agend-system' AND ("
  + ["failure-notice:", "working-recovery:", "background-ended:", "kiro-incompat:", "mcp-missing:", "hub-policy-hold:"].map(prefix => `substr(d.source_key,1,${prefix.length})='${prefix}'`).join(" OR ") + "))";

/** A silent schedule's raw paste (fleet-manager admits it as `raw_paste` under a `schedule:` source key). */
export function isSilentScheduleDelivery(row: { kind: string; sourceKey: string | null }): boolean {
  return row.kind === "raw_paste" && (row.sourceKey ?? "").startsWith("schedule:");
}

export interface NeedsAttentionDelivery {
  deliveryId: string;
  state: "uncertain" | "failed";
  sourceInstance: string;
  targetInstance: string;
  kind: string;
  finishedAt: string;
  lastError: string | null;
}

interface OutboxRow {
  delivery_id: string;
  operation_id: string;
  source_key: string;
  source_instance: string;
  source_daemon_boot_id: string;
  target_instance: string;
  target_session: string | null;
  target_daemon_boot_id: string | null;
  kind: string;
  correlation_id: string | null;
  payload_json: string;
  message_id?: string | null;
  content_sha256?: string | null;
  state: OutboxState;
  attempt_no: number;
  created_seq: number;
  manager_boot_id: string | null;
  response_delivered_at: string | null;
  next_attempt_at: string | null;
  last_error: string | null;
  reconciliation_pending: number;
  created_at: string;
}

export interface ClaimedOutboxDelivery extends OutboxDelivery {
  targetDaemonBootId: string;
}

function mapRow(row: OutboxRow): OutboxDelivery {
  const out = mapRowColumns(row);
  out.payload = parsePayload(row.payload_json);
  return out;
}
/** Every column, with `payload` in its place still to be set (an assignment keeps the key's position). */
function mapRowColumns(row: OutboxRow): OutboxDelivery {
  return {
    deliveryId: row.delivery_id,
    operationId: row.operation_id,
    sourceKey: row.source_key,
    sourceInstance: row.source_instance,
    sourceDaemonBootId: row.source_daemon_boot_id,
    targetInstance: row.target_instance,
    targetSession: row.target_session,
    targetDaemonBootId: row.target_daemon_boot_id,
    kind: row.kind,
    correlationId: row.correlation_id,
    payload: undefined as unknown as Record<string, unknown>,
    state: row.state === "submission_started" && row.reconciliation_pending === 1
      ? "reconciliation_pending"
      : row.state,
    attemptNo: row.attempt_no,
    createdSeq: row.created_seq,
    createdAt: row.created_at,
    managerBootId: row.manager_boot_id,
    responseDeliveredAt: row.response_delivered_at,
    nextAttemptAt: row.next_attempt_at,
    lastError: row.last_error,
    reconciliationPending: row.reconciliation_pending === 1,
  };
}

/**
 * S-349: mapRow with the payload parsed on first read, for list callers that mostly read the row's own columns (the
 * wake coordinator, Fleet traffic, the pump's target sets). It reads and spreads like the eager row; a payload that
 * cannot be parsed throws where it is read instead of failing the whole list.
 */
function mapRowLazyPayload(row: OutboxRow): OutboxDelivery {
  const out = mapRowColumns(row);
  let parsed: Record<string, unknown> | undefined;
  Object.defineProperty(out, "payload", {
    enumerable: true, configurable: true,
    get: () => (parsed ??= parsePayload(row.payload_json)),
    set: (value: Record<string, unknown>) => { parsed = value; },
  });
  return out;
}

function safeErrorSummary(error: string | null, state?: OutboxState): string | null {
  if (!error) return null;
  if (state === "cancelled" && error === "archived") return "archived";
  const normalized = error.toLowerCase();
  if (normalized.includes("ttl expired")) return t("delivery.error_expired");
  if (normalized.includes("attempt limit")) return t("delivery.error_attempts");
  // `<phase>-proof:<proof>` is what a pane or transcript submission proof could not establish (#1647).
  if (normalized.includes("reconcil") || normalized.includes("uncertain") || normalized.includes("restart") || normalized.includes("unverified") || normalized.includes("unverifiable")
    || /-proof:/.test(normalized)) {
    // Retry guidance comes from the recorded outcome, not a historical diagnostic.
    if (state && safeToRetry(state)) return t("delivery.error_recorded");
    return t("delivery.error_unconfirmed");
  }
  return t("delivery.error_recorded");
}

function statusSummary(state: OutboxState): string {
  return t(`delivery.status_${state}`);
}

function safeToRetry(state: OutboxState): boolean {
  return state === "queued" || state === "delivering" || state === "retry_wait" || state === "failed";
}

function hasTable(db: Database.Database, table: string): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
}

/** The obligation a request row opened, if any; absent on databases from before #926. */
function obligationFor(db: Database.Database, correlationId: string | null, requester: string, owner: string): DeliveryStatusItem["reply_obligation"] {
  if (!correlationId || !hasTable(db, "reply_obligations")) return null;
  const expiredAt = hasColumn(db, "reply_obligations", "expired_at") ? "expired_at" : "NULL AS expired_at";
  const row = db.prepare(`
    SELECT state, opened_at, last_asked_at, nudged_at, overdue_notified_at, answered_at, ${expiredAt} FROM reply_obligations
    WHERE correlation_id=? AND requester_instance=? AND owner_instance=?
  `).get(correlationId, requester, owner) as NonNullable<DeliveryStatusItem["reply_obligation"]> | undefined;
  return row ?? null;
}

function hasColumn(db: Database.Database, table: string, column: string): boolean {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some(c => c.name === column);
}

/** The same row ACL protects results, cursor anchors and forward admission. */
function deliveryVisibility(db: Database.Database, alias: string, caller: string): { sql: string; params: string[] } {
  const grants = hasTable(db, "delivery_forward_edges");
  return {
    sql: `(${alias}.source_instance=? OR ${alias}.target_instance=?${grants
      ? ` OR EXISTS (SELECT 1 FROM delivery_forward_edges g WHERE g.reference_kind='delivery' AND g.reference_id=${alias}.delivery_id AND g.receiver_instance=?)`
      : ""})`,
    params: grants ? [caller, caller, caller] : [caller, caller],
  };
}

function forwardingEvidence(db: Database.Database, kind: string, id: string, caller: string): DeliveryStatusItem["forwarded_by"] {
  if (!hasTable(db, "delivery_forward_edges")) return undefined;
  const rows = db.prepare(`SELECT sender_instance AS source_instance, forwarding_message_id AS message_id,
    created_at AS forwarded_at FROM delivery_forward_edges
    WHERE reference_kind=? AND reference_id=? AND receiver_instance=? ORDER BY created_at DESC,forwarding_delivery_id DESC LIMIT 1`)
    .all(kind, id, caller) as NonNullable<DeliveryStatusItem["forwarded_by"]>;
  return rows.length ? rows : undefined;
}

/** Derived from the stored payload, so it is the same for pre-#856 rows. */
function rowContentEvidence(payloadJson: string, withContent: boolean): Pick<DeliveryStatusItem, "message_id" | "content_sha256" | "content"> {
  let payload: unknown = null;
  try { payload = JSON.parse(payloadJson); } catch { /* corrupt row: report no evidence */ }
  const content = payloadContent(payload);
  return {
    message_id: payloadMessageId(payload),
    content_sha256: content === null ? null : deliveryContentDigest(content),
    ...(withContent ? { content } : {}),
  };
}

function queryStatusPage(
  db: Database.Database,
  selector: DeliveryStatusSelector,
  callerInstance: string | null,
): DeliveryStatusPage {
  const human = queryHumanReceipt(db, callerInstance, selector);
  if (human) return human;
  const where: string[] = [];
  const params: (string | number)[] = [];
  // An operator may read a database written before the column existed.
  const messageIdColumn = hasColumn(db, "deliveries", "message_id")
    ? "d.message_id" : "json_extract(d.payload_json,'$.meta.message_id')";
  if (selector.deliveryId) { where.push("d.delivery_id = ?"); params.push(selector.deliveryId); }
  else if (selector.operationId) { where.push("d.operation_id = ?"); params.push(selector.operationId); }
  else if (selector.messageId) { where.push(`${messageIdColumn} = ?`); params.push(selector.messageId); }
  else { where.push("d.correlation_id = ?"); params.push(selector.correlationId!); }
  if (callerInstance !== null) {
    const acl = deliveryVisibility(db, "d", callerInstance);
    where.push(acl.sql);
    params.push(...acl.params);
  }
  if (selector.cursor) {
    const cursorScope = ["c.delivery_id = ?"];
    const cursorParams: (string | number)[] = [selector.cursor];
    if (selector.operationId) { cursorScope.push("c.operation_id = ?"); cursorParams.push(selector.operationId); }
    else if (selector.messageId) {
      cursorScope.push(`${messageIdColumn.replace(/\bd\./g, "c.")} = ?`);
      cursorParams.push(selector.messageId);
    } else { cursorScope.push("c.correlation_id = ?"); cursorParams.push(selector.correlationId!); }
    if (callerInstance !== null) {
      const acl = deliveryVisibility(db, "c", callerInstance);
      cursorScope.push(acl.sql);
      cursorParams.push(...acl.params);
    }
    where.push(`d.created_seq > (SELECT c.created_seq FROM deliveries c WHERE ${cursorScope.join(" AND ")} LIMIT 1)`);
    params.push(...cursorParams);
  }
  const limit = selector.deliveryId ? 1 : Math.max(1, Math.min(100, selector.limit ?? 20));
  // Read-only operator reads may open a database written before #1201's columns.
  const consumedColumns = hasColumn(db, "deliveries", "consumed_at")
    ? "d.consumed_at, d.consumed_via" : "NULL AS consumed_at, NULL AS consumed_via";
  const submissionMode = hasColumn(db, "delivery_attempts", "submission_mode")
    ? "(SELECT a.submission_mode FROM delivery_attempts a WHERE a.delivery_id=d.delivery_id ORDER BY a.attempt_no DESC LIMIT 1)"
    : "NULL";
  const rows = db.prepare(`
    SELECT d.delivery_id,d.operation_id,d.correlation_id,d.source_instance,d.target_instance,
      d.kind,
      CASE WHEN d.state='submission_started' AND d.reconciliation_pending=1
        THEN 'reconciliation_pending' ELSE d.state END AS state,
      d.attempt_no,d.created_at,d.updated_at,d.last_error,d.payload_json,
      ${consumedColumns}, ${submissionMode} AS submission_mode,
      ${hasColumn(db, "deliveries", "finished_at") ? "d.finished_at" : "NULL"} AS delivered_at
    FROM deliveries d
    WHERE ${where.join(" AND ")}
    ORDER BY d.created_seq
    LIMIT ?
  `).all(...params, limit + 1) as Array<{
    delivery_id: string;
    operation_id: string;
    correlation_id: string | null;
    source_instance: string;
    target_instance: string;
    kind: string;
    state: OutboxState;
    attempt_no: number;
    created_at: string;
    updated_at: string;
    last_error: string | null;
    payload_json: string;
    consumed_at: string | null;
    consumed_via: ConsumedVia | null;
    submission_mode: DurableSubmissionMode | null;
    delivered_at: string | null;
  }>;
  const hasMore = rows.length > limit;
  const visible = rows.slice(0, limit);
  return {
    items: visible.map(row => ({
      delivery_id: row.delivery_id,
      operation_id: row.operation_id,
      correlation_id: row.correlation_id,
      source_instance: row.source_instance,
      target_instance: row.target_instance,
      kind: row.kind,
      state: row.state,
      attempt_no: row.attempt_no,
      created_at: row.created_at,
      updated_at: row.updated_at,
      status_summary: statusSummary(row.state),
      error_summary: safeErrorSummary(row.last_error, row.state),
      safe_to_retry: safeToRetry(row.state),
      delivery_mode: row.kind === "steer" ? "steer" as const : "idle_queue" as const,
      submission_mode: row.submission_mode ?? null,
      delivered_at: row.state === "delivered" ? row.delivered_at : null,
      consumed_at: row.consumed_at ?? null,
      consumed_via: row.consumed_via ?? null,
      // Text only for the explicit verification query (#856), and only to the
      // row's own source/target; every other query keeps #982's redaction.
      ...rowContentEvidence(row.payload_json, callerInstance !== null && !!selector.messageId),
      ...(callerInstance !== null && selector.messageId
        ? { forwarded_by: forwardingEvidence(db, "delivery", row.delivery_id, callerInstance) } : {}),
      reply_obligation: obligationFor(db, row.correlation_id, row.source_instance, row.target_instance),
    })),
    next_cursor: hasMore ? visible.at(-1)?.delivery_id ?? null : null,
  };
}

interface ReplyObligationRow {
  correlation_id: string; requester_instance: string; owner_instance: string; request_delivery_id: string;
  opened_at: string; last_asked_at: string; state: "open" | "answered" | "expired";
  nudged_at: string | null; overdue_notified_at: string | null; answered_at: string | null; answered_delivery_id: string | null;
  expired_at: string | null;
}

function mapObligation(row: ReplyObligationRow): ReplyObligation {
  return {
    correlationId: row.correlation_id, requesterInstance: row.requester_instance, ownerInstance: row.owner_instance,
    requestDeliveryId: row.request_delivery_id, openedAt: row.opened_at, lastAskedAt: row.last_asked_at, state: row.state,
    nudgedAt: row.nudged_at, overdueNotifiedAt: row.overdue_notified_at, answeredAt: row.answered_at,
    answeredDeliveryId: row.answered_delivery_id,
    expiredAt: row.expired_at,
  };
}

/** Durable admission and fenced state transitions for the fleet delivery queue. */
export class DeliveryOutbox extends EventEmitter {
  private readonly db: Database.Database;
  private workingStateJournal?: WorkingStateJournal;
  private recoveryStore?: WorkingRecoveryStore;
  roomEntries(name: string) {
    if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='room_contact_entries_v1'").get()) return [];
    return RoomContactRules.listStored(this.db, name);
  }
  private roomFlow?: RoomContactFlow;
  get roomContacts(): RoomContactFlow { return this.roomFlow ??= new RoomContactFlow(this.db, this.contactAuthorizations); }
  private contactAuthStore?: ContactAuthStore;
  /** Shares the outbox transaction: approval cannot commit without its exact delivery. */
  get contactAuthorizations(): ContactAuthStore { return this.contactAuthStore ??= new ContactAuthStore(this.db); }
  private fleetDoorStore?: FleetDoorOperationStore;
  /** M-4349: a Fleet door start_agent operation and its first task's admission settle in one outbox transaction. */
  get fleetDoorOperations(): FleetDoorOperationStore {
    return this.fleetDoorStore ??= new FleetDoorOperationStore(this.db,
      task => ({ deliveryId: this.admit(task as unknown as NewOutboxDelivery).delivery.deliveryId }));
  }
  /** A stale contact approval may drop only work whose input submission never began. */
  cancelUnsubmittedContact(deliveryId: string, reason: string): boolean {
    const changed = this.db.transaction(() => {
      const active = this.db.prepare("SELECT 1 FROM delivery_attempts WHERE delivery_id=? AND state<>'aborted' LIMIT 1").get(deliveryId);
      if (active) return false;
      const now = new Date().toISOString();
      return this.db.prepare("UPDATE deliveries SET state='cancelled',finished_at=?,updated_at=?,last_error=?,next_attempt_at=NULL "
        + "WHERE delivery_id=? AND substr(source_key,1,8)='contact:' AND state IN ('queued','retry_wait','delivering')")
        .run(now, now, reason, deliveryId).changes === 1;
    })();
    if (changed) this.emit("state", { deliveryId, state: "cancelled" });
    return changed;
  }
  /** #4975: cancel a Hub team task whose live team rule no longer holds, before any input attempt began. Its open
   * expected return closes with it. Only request-context rows qualify; the caller decides which are stale. */
  cancelUnsubmittedRequestTask(deliveryId: string, reason: string): boolean {
    const changed = this.db.transaction(() => {
      if (this.db.prepare("SELECT 1 FROM delivery_attempts WHERE delivery_id=? AND state<>'aborted' LIMIT 1").get(deliveryId)) return false;
      const operation = this.requestContextForDelivery(deliveryId);
      if (!operation) return false;
      const now = new Date().toISOString();
      const cancelled = this.db.prepare("UPDATE deliveries SET state='cancelled',finished_at=?,updated_at=?,last_error=?,next_attempt_at=NULL "
        + "WHERE delivery_id=? AND state IN ('queued','retry_wait','delivering')").run(now, now, reason, deliveryId).changes === 1;
      if (cancelled) this.requestContextReturns.closeNonDelivery(operation.binding.rootContextId);
      return cancelled;
    })();
    if (changed) this.emit("state", { deliveryId, state: "cancelled" });
    return changed;
  }
  get workingRecovery(): WorkingRecoveryStore { return this.recoveryStore ??= new WorkingRecoveryStore(this.db); }

  /** The agent's last request came from outside its owner (the durable pointer request context keeps for a restart). */
  heldRequestContext(instance: string): boolean { return new RequestContextRecoveryStore(this.db, () => {}).pointer(instance) !== null; }

  settleInterruptedWork(instance: string, bootId: string, reason: string): "settled" | "already" | "none" {
    this.workingStateJournal ??= new WorkingStateJournal(this.db);
    return this.workingRecovery.settleElsewhere(instance, bootId, reason);
  }

  admitWorkingRecovery(episode: RecoveryEpisode, content: string, advisory = false): boolean {
    const inserted = this.workingRecovery.admit(episode, () => this.insertInternalNotice(episode.instance, `working-recovery:${episode.key}`, content, new Date(), undefined, WORKING_RECOVERY_KIND), advisory);
    if (inserted) this.emit("admitted");
    return inserted;
  }

  readonly managerBootId: string;
  /** S-244: while the barrier flag is up, claimNext journals references and claims nothing. Unset: today's claim. */
  private quiescence: QuiescenceGate | null = null;
  setQuiescence(gate: QuiescenceGate | null): void { this.quiescence = gate; }
  /** M-3770 part 3: true while an update's trial holds — every admission is refused (retry after the commit). */
  admissionsRefused(): boolean { return this.quiescence?.refusesAdmission?.() === true; }

  /** Observational extension: its failure never participates in delivery admission. */
  observeWorkingState(instance: string, snapshot: Omit<WorkingStateSnapshot, "managerBootId">) {
    const timeout = this.db.pragma("busy_timeout", { simple: true }) as number;
    try {
      // A diagnostic write cannot hold every stop behind an external SQLite writer.
      // This synchronous call cannot interleave another operation on this connection.
      this.db.pragma("busy_timeout = 0");
      this.workingStateJournal ??= new WorkingStateJournal(this.db);
      return this.workingStateJournal.observe(instance, { ...snapshot, managerBootId: this.managerBootId });
    } finally { this.db.pragma(`busy_timeout = ${timeout}`); }
  }

  getWorkingState(instance: string) {
    this.workingStateJournal ??= new WorkingStateJournal(this.db);
    return this.workingStateJournal.get(instance);
  }

  /**
   * M-3674: when `instance` last took up a message another instance sent it — send_to_instance's family (task, report,
   * query, update), a steer or a broadcast: the newest delivered one, at the turn that took it up (consumed_at), else
   * when it was delivered (finished_at); ISO, or null (none kept). The agent-started side of an agent's activity, beside
   * its last reply to a person (web chat history). The latest of those times over all its kept rows, not the newest
   * row's (Prism #4430: an older message can be taken up after any number of newer ones were delivered). Read from
   * idx_delivery_agent_turn, which holds only these rows ordered by that time per target: the walk starts at this
   * agent's newest entry and stops at the first, so a status frame neither scans nor sorts its history.
   */
  lastAgentTurn(instance: string): string | null {
    // Ordered by the indexed expression: the index is walked from its newest end and the first row is the answer.
    const row = this.db.prepare(`SELECT COALESCE(consumed_at, finished_at) AS at FROM deliveries
      WHERE target_instance=? AND state='delivered' AND kind IN ('fleet_inbound','steer','broadcast') AND source_instance<>target_instance
      ORDER BY COALESCE(consumed_at, finished_at) DESC LIMIT 1`).get(instance) as { at: string | null } | undefined;
    return row && typeof row.at === "string" && row.at ? row.at : null;
  }

  /** Bounded metadata query, distinct from the existing unbounded reminder API. */
  workingObligations(instance: string): { references: WorkingStateReference[]; total: number } {
    const total = this.db.prepare(`SELECT COALESCE(SUM((owner_instance=?) + (requester_instance=?)),0) AS n
      FROM reply_obligations WHERE state='open' AND (owner_instance=? OR requester_instance=?)`)
      .get(instance, instance, instance, instance) as { n: number };
    const rows = this.db.prepare(`SELECT 'owed' AS kind,correlation_id,requester_instance,owner_instance,request_delivery_id,opened_at
      FROM reply_obligations WHERE state='open' AND owner_instance=? UNION ALL
      SELECT 'waiting' AS kind,correlation_id,requester_instance,owner_instance,request_delivery_id,opened_at
      FROM reply_obligations WHERE state='open' AND requester_instance=? ORDER BY opened_at,correlation_id LIMIT 16`)
      .all(instance, instance) as Array<{ kind: "owed" | "waiting"; correlation_id: string; requester_instance: string; owner_instance: string; request_delivery_id: string }>;
    return { total: total.n, references: rows.map(r => ({ kind: r.kind, correlationId: r.correlation_id,
      requester: r.requester_instance, owner: r.owner_instance, deliveryId: r.request_delivery_id })) };
  }

  hasOtherPendingWork(target: string, deliveryId: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM deliveries WHERE target_instance=? AND delivery_id<>? AND kind<>? AND state IN ('queued','retry_wait','delivering','submission_started','reconciliation_pending') LIMIT 1")
      .get(target, deliveryId, WORKING_RECOVERY_KIND);
  }

  withdrawWorkingRecovery(deliveryId: string, reason: string): void {
    const changed = this.db.prepare("UPDATE deliveries SET state='cancelled',finished_at=?,updated_at=?,last_error=? WHERE delivery_id=? AND kind=? AND state IN ('queued','retry_wait','delivering')")
      .run(new Date().toISOString(), new Date().toISOString(), reason, deliveryId, WORKING_RECOVERY_KIND).changes;
    if (changed) this.emit("state", { deliveryId, state: "cancelled" });
  }

  /**
   * #2801: AgEnD's own notices with a key starting `prefix` that are still waiting, never begun (as #2797: an aborted
   * attempt wrote nothing), and that `stale(sourceKey, createdAt)` says are overtaken, are not delivered — `cancelled`
   * with `reason`, still readable (delivery_status, Fleet traffic). Returns the ids dropped.
   */
  withdrawWaitingNotices(prefix: string, stale: (sourceKey: string, createdAt: string) => boolean, reason: string): string[] {
    const rows = this.db.prepare(`SELECT delivery_id, source_key, created_at FROM deliveries
      WHERE kind=? AND state IN ('queued','retry_wait') AND substr(source_key,1,?)=? ORDER BY created_seq`)
      .all(SYSTEM_NOTICE_KIND, prefix.length, prefix) as Array<{ delivery_id: string; source_key: string; created_at: string }>;
    const picked = rows.filter((r) => stale(r.source_key, r.created_at));
    if (!picked.length) return [];
    const begun = this.db.prepare("SELECT 1 FROM delivery_attempts WHERE delivery_id=? AND state<>'aborted' LIMIT 1");
    const now = new Date().toISOString();
    const cancel = this.db.prepare(`UPDATE deliveries SET state='cancelled',finished_at=?,updated_at=?,last_error=?,next_attempt_at=NULL
      WHERE delivery_id=? AND state IN ('queued','retry_wait')`);
    const done = this.db.transaction(() => picked.filter((r) => !begun.get(r.delivery_id) && cancel.run(now, now, reason, r.delivery_id).changes === 1).map((r) => r.delivery_id))();
    for (const deliveryId of done) this.emit("state", { deliveryId, state: "cancelled" });
    return done;
  }

  /** #3647: the state of AgEnD's notice with this key (delivered, queued, cancelled…), or null when there is none. */
  noticeStateByKey(sourceKey: string): string | null {
    const row = this.db.prepare("SELECT state FROM deliveries WHERE source_key=?").get(sourceKey) as { state: string } | undefined;
    return row?.state ?? null;
  }

  /**
   * How far AgEnD's own notices with these keys have got (the task board's comment status, docs/design/task-board.md, "Comment
   * status"): the row's state, when it was admitted and finished, when the CLI's transcript showed it consumed (#1201: the
   * instance has read it). One read for any number of keys; a key with no row is absent. Only what a page may say of a notice —
   * never its text, and not the failure's cause (the state says it: failed, unconfirmed, or withdrawn because its card moved on).
   */
  noticeProgress(keys: readonly string[]): Map<string, NoticeProgress> {
    const out = new Map<string, NoticeProgress>();
    if (!keys.length) return out;
    const consumed = hasColumn(this.db, "deliveries", "consumed_at") ? "consumed_at" : "NULL";
    for (let i = 0; i < keys.length; i += 200) {
      const chunk = keys.slice(i, i + 200);
      const rows = this.db.prepare(`SELECT source_key, target_instance, state, reconciliation_pending, created_at, finished_at, ${consumed} AS consumed_at, last_error
        FROM deliveries WHERE kind=? AND source_key IN (${chunk.map(() => "?").join(",")})`).all(SYSTEM_NOTICE_KIND, ...chunk) as Array<{
        source_key: string; target_instance: string; state: OutboxState; reconciliation_pending: number; created_at: string; finished_at: string | null;
        consumed_at: string | null; last_error: string | null }>;
      for (const r of rows) {
        out.set(r.source_key, {
          target: r.target_instance,
          state: r.state === "submission_started" && r.reconciliation_pending === 1 ? "reconciliation_pending" : r.state,
          createdAt: r.created_at, finishedAt: r.finished_at, consumedAt: r.consumed_at,
          ...(r.state === "failed" ? { failure: noticeFailure(r.last_error) } : {}),
        });
      }
    }
    return out;
  }

  /** #3647: when `source` last sent anyone a message through the outbox (epoch ms), or null. */
  latestSentAt(source: string): number | null {
    const row = this.db.prepare("SELECT MAX(created_at) AS at FROM deliveries WHERE source_instance=?").get(source) as { at: string | null } | undefined;
    const at = row?.at ? Date.parse(row.at) : NaN;
    return Number.isFinite(at) ? at : null;
  }

  private noteWorkingReferences(instances: string[]): void {
    // The transaction has committed. Telemetry must not change its result.
    try { this.emit("working_references", [...new Set(instances)]); } catch { /* observation only */ }
  }

  private requestContextRecoveryFence?: () => boolean;
  private requestContextDispatchVersion: RequestContextDispatchVersion;
  private requestContextRelayVersion:0|1;
  private requestContextConnectionStage?: object;
  private requestContextReturnsOwner?:RequestContextReturns;

  constructor(dbPath: string, managerBootId: string = randomUUID(), compatibility: RequestContextCompatibilityOptions & {requestContextRelayVersion?:0|1; requestContextRecoveryFence?:()=>boolean} = {}) {
    super();
    this.managerBootId = managerBootId;
    this.requestContextRecoveryFence = compatibility.requestContextRecoveryFence;
    this.requestContextDispatchVersion = compatibility.requestContextDispatchVersion ?? 0;
    this.requestContextRelayVersion=compatibility.requestContextRelayVersion??0;
    mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
    this.db = new Database(dbPath);
    try {
      registerRequestContextDispatcher(this.db, this.requestContextDispatchVersion);
      assertRequestContextCompatibility(this.db, this.requestContextDispatchVersion);
      this.requireInstalledRecoveryFence();
      registerRequestContextReturnDispatcher(this.db,this.requestContextRelayVersion);
      assertRequestContextReturnsCompatibility(this.db,this.requestContextRelayVersion);
      if(hasTable(this.db,REQUEST_CONTEXT_RETURNS_TABLE))this.requestContextReturnsOwner=new RequestContextReturns(this.db,()=>this.requireRequestContextRelay());
      this.initialize(dbPath);
    }
    catch (error) {
      try { this.db.close(); } catch { /* retain the initialization error */ }
      throw error;
    }
  }

  /**
   * First-On keeps this exact connection and its cached owners. Only connection-local capabilities change here;
   * the floor and every companion schema still belong to the later outer activation transaction.
   */
  stageRequestContextConnection(fence: { current(): boolean }): { current(): boolean; drain(owner: () => string | null): RequestContextDrain; restore(): void } {
    if (!fence.current() || this.requestContextConnectionStage || readRequestContextInstallation(this.db) !== null)
      throw Error("Request-context connection preparation unavailable");
    const previous = { dispatch: this.requestContextDispatchVersion, relay: this.requestContextRelayVersion, recovery: this.requestContextRecoveryFence, returns: this.requestContextReturnsOwner };
    const token = {}, owned = () => this.requestContextConnectionStage === token;
    this.requestContextConnectionStage = token;
    this.requestContextDispatchVersion = 1; this.requestContextRelayVersion = 1;
    this.requestContextRecoveryFence = () => fence.current();
    registerRequestContextDispatcher(this.db, 1); registerRequestContextReturnDispatcher(this.db, 1);
    return Object.freeze({
      current: () => owned() && fence.current() && this.requestContextDispatchVersion === 1 && this.requestContextRelayVersion === 1,
      // Pre-start registration is memory-only. Every actual registration/write still needs the committed floor.
      drain: (owner: () => string | null) => {
        const ready = (): void => {
          if (!owned() || this.requestContextDispatchVersion !== 1 ||
              assertRequestContextCompatibility(this.db, 1) !== "active")
            throw Error("request-context dispatcher is not ready");
        };
        if (!owned() || !fence.current()) throw Error("Request-context connection preparation unavailable");
        return new RequestContextDrain(this.db, ready, owner);
      },
      restore: () => {
        // Any durable activation is a one-way boundary, even if publication or the owner subsequently failed.
        if (!owned() || !fence.current() || readRequestContextInstallation(this.db) !== null)
          throw Error("Activated or superseded connection cannot revert");
        registerRequestContextDispatcher(this.db, previous.dispatch); registerRequestContextReturnDispatcher(this.db, previous.relay);
        this.requestContextDispatchVersion = previous.dispatch; this.requestContextRelayVersion = previous.relay;
        this.requestContextRecoveryFence = previous.recovery; this.requestContextReturnsOwner = previous.returns; this.requestContextConnectionStage = undefined;
      },
    });
  }

  /** Bare barrier for fixtures; production activation commits it with installation/history in one outer transaction. */
  activateRequestContextBarrier(): void {
    activateRequestContextBarrier(this.db, this.requestContextDispatchVersion);
  }

  private initialize(dbPath: string): void {
    chmodSync(dbPath, 0o600);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("synchronous = NORMAL");
    this.db.pragma("busy_timeout = 1000");
    this.db.pragma("foreign_keys = ON");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS deliveries (
        delivery_id TEXT PRIMARY KEY,
        operation_id TEXT NOT NULL,
        source_key TEXT NOT NULL UNIQUE,
        source_instance TEXT NOT NULL,
        source_daemon_boot_id TEXT NOT NULL,
        target_instance TEXT NOT NULL,
        target_session TEXT,
        target_daemon_boot_id TEXT,
        kind TEXT NOT NULL,
        correlation_id TEXT,
        payload_json TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN (
          'queued','delivering','submission_started','retry_wait',
          'delivered','failed','uncertain','cancelled'
        )),
        attempt_no INTEGER NOT NULL DEFAULT 0,
        created_seq INTEGER NOT NULL UNIQUE,
        manager_boot_id TEXT,
        response_delivered_at TEXT,
        reconciliation_pending INTEGER NOT NULL DEFAULT 0,
        next_attempt_at TEXT,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        accepted_at TEXT NOT NULL,
        submitted_at TEXT,
        finished_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_delivery_state_seq
        ON deliveries(state, created_seq);
      CREATE INDEX IF NOT EXISTS idx_delivery_target_state_seq
        ON deliveries(target_instance, state, created_seq);
      CREATE INDEX IF NOT EXISTS idx_delivery_operation_source
        ON deliveries(source_instance, operation_id);
      CREATE INDEX IF NOT EXISTS idx_delivery_operation_seq
        ON deliveries(operation_id, created_seq);
      CREATE INDEX IF NOT EXISTS idx_delivery_correlation_seq
        ON deliveries(correlation_id, created_seq);

      CREATE TABLE IF NOT EXISTS delivery_attempts (
        delivery_id TEXT NOT NULL REFERENCES deliveries(delivery_id),
        target_daemon_boot_id TEXT NOT NULL,
        attempt_no INTEGER NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('begun','aborted','delivered','failed','uncertain')),
        begin_ack_at TEXT,
        abort_at TEXT,
        finished_at TEXT,
        evidence TEXT,
        backend TEXT,
        window_id TEXT,
        transcript_path TEXT,
        transcript_offset INTEGER,
        transcript_session_id TEXT,
        submission_mode TEXT,
        backend_version TEXT,
        queue_resume_policy TEXT,
        enter_started_at TEXT,
        PRIMARY KEY (delivery_id, target_daemon_boot_id, attempt_no)
      );

      CREATE TABLE IF NOT EXISTS outcome_notices (
        source_instance TEXT NOT NULL,
        source_daemon_boot_id TEXT NOT NULL,
        operation_id TEXT NOT NULL,
        target_instance TEXT NOT NULL,
        notice_delivery_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (source_instance, source_daemon_boot_id, operation_id, target_instance)
      );
      CREATE TABLE IF NOT EXISTS reply_obligations (
        correlation_id TEXT NOT NULL,
        requester_instance TEXT NOT NULL,
        owner_instance TEXT NOT NULL,
        request_delivery_id TEXT NOT NULL,
        opened_at TEXT NOT NULL,
        last_asked_at TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('open','answered','expired')),
        nudged_at TEXT,
        overdue_notified_at TEXT,
        answered_at TEXT,
        answered_delivery_id TEXT,
        expired_at TEXT,
        PRIMARY KEY (correlation_id, requester_instance, owner_instance)
      );
      CREATE INDEX IF NOT EXISTS idx_reply_obligation_owner_state ON reply_obligations(owner_instance, state);
      -- #2802: no longer written (the per-boot restart reminder is gone); kept so existing databases keep their schema.
      CREATE TABLE IF NOT EXISTS reply_restart_markers (
        owner_instance TEXT NOT NULL,
        restart_id TEXT NOT NULL,
        reminded_at TEXT NOT NULL,
        PRIMARY KEY (owner_instance, restart_id)
      );
      CREATE TABLE IF NOT EXISTS failure_notices (
        parent_delivery_id TEXT PRIMARY KEY,
        notice_delivery_id TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL
      );
      -- Retain a grant while its reference exists, even if its forwarding
      -- notification is pruned. No message body or inferred authority here.
      CREATE TABLE IF NOT EXISTS delivery_forward_edges (
        reference_kind TEXT NOT NULL CHECK (reference_kind IN ('delivery','human')),
        reference_id TEXT NOT NULL,
        sender_instance TEXT NOT NULL,
        receiver_instance TEXT NOT NULL,
        forwarding_delivery_id TEXT NOT NULL,
        forwarding_message_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (reference_kind,reference_id,receiver_instance,forwarding_delivery_id)
      );
      -- Independent of recipient/session/effective mode and notification retention.
      -- A pruned admitted row cannot authorize a retry to create new grants.
      CREATE TABLE IF NOT EXISTS delivery_forward_proposals (
        source_instance TEXT NOT NULL,
        operation_id TEXT NOT NULL,
        proposal_sha256 TEXT NOT NULL,
        delivery_id TEXT NOT NULL,
        PRIMARY KEY (source_instance,operation_id)
      );
      CREATE INDEX IF NOT EXISTS idx_delivery_forward_admission ON delivery_forward_edges(forwarding_delivery_id);
      CREATE INDEX IF NOT EXISTS idx_delivery_forward_latest ON delivery_forward_edges
        (reference_kind,reference_id,receiver_instance,created_at DESC,forwarding_delivery_id DESC);
    `);
    this.migrateReplyObligationExpiry();
    initializeHumanReceipts(this.db);
    initializeSeenPeople(this.db);                                  // #2348: Settings → Guests' people (after the receipts: its backfill reads them)
    initializeGuestTelegramInvites(this.db);                        // #5582: Settings → Guests' one-time Telegram start-link invites
    // Additive migration: existing Phase 1 databases keep their row identities,
    // foreign keys, and WAL while gaining reconciliation evidence columns.
    this.ensureColumn("deliveries", "reconciliation_pending", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("delivery_attempts", "backend", "TEXT");
    this.ensureColumn("delivery_attempts", "window_id", "TEXT");
    this.ensureColumn("delivery_attempts", "transcript_path", "TEXT");
    this.ensureColumn("delivery_attempts", "transcript_offset", "INTEGER");
    this.ensureColumn("delivery_attempts", "transcript_session_id", "TEXT");
    this.ensureColumn("delivery_attempts", "runtime_transcript_json", "TEXT");
    this.ensureColumn("delivery_attempts", "submission_mode", "TEXT");
    this.ensureColumn("delivery_attempts", "backend_version", "TEXT");
    this.ensureColumn("delivery_attempts", "queue_resume_policy", "TEXT");
    this.ensureColumn("delivery_attempts", "enter_started_at", "TEXT");
    // #856: a receiver can look a message up by the ID in its envelope, and
    // admission vs pane-write digests tell transport rewrites apart from a
    // receiver acting on a message nobody sent.
    this.ensureColumn("deliveries", "message_id", "TEXT");
    this.ensureColumn("deliveries", "content_sha256", "TEXT");
    // #1201: the CLI's transcript showed the delivery consumed (when, and as its own turn or mid-turn).
    this.ensureColumn("deliveries", "consumed_at", "TEXT");
    // M-3674: an agent's latest agent-started turn — its delivered messages from another instance, by the time they were
    // taken up (else delivered). A partial expression index, so lastAgentTurn reads the newest entry first whatever the
    // rows' admission order (Prism #4430: a late-consumed old message can be the newest activity).
    this.db.exec(`CREATE INDEX IF NOT EXISTS idx_delivery_agent_turn ON deliveries (target_instance, (COALESCE(consumed_at, finished_at)))
      WHERE state='delivered' AND kind IN ('fleet_inbound','steer','broadcast') AND source_instance<>target_instance`);
    this.ensureColumn("deliveries", "consumed_via", "TEXT");
    this.ensureColumn("delivery_attempts", "pasted_content_sha256", "TEXT");
    this.ensureColumn("delivery_attempts", "pasted_bytes_sha256", "TEXT");
    this.ensureColumn("delivery_attempts", "content_digest_mismatch", "INTEGER NOT NULL DEFAULT 0");
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_delivery_message_id ON deliveries(message_id)");
    this.backfillMessageEvidence();
    this.db.pragma("user_version = 4");
    // #1335: watermark for retention. pruned_ids records the delivery_ids that
    // were pruned so delivery_status can distinguish "expired" (pruned) from
    // "Delivery not found" (never existed). Ownership columns enforce that only
    // the source or target of a delivery can learn it was pruned (#1340 P2 🔒).
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS pruned_ids (
        delivery_id     TEXT PRIMARY KEY,
        source_instance TEXT NOT NULL DEFAULT '',
        target_instance TEXT NOT NULL DEFAULT '',
        pruned_at       TEXT NOT NULL
      )
    `);
    // Additive migration: existing pruned_ids tables (from beta/alpha installs)
    // gain the ownership columns with a safe default; old tombstones with ''
    // will not match any caller and safely return "not found" (conservative).
    this.ensureColumn("pruned_ids", "source_instance", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("pruned_ids", "target_instance", "TEXT NOT NULL DEFAULT ''");
    // #1386: an operator acknowledged an uncertain/failed delivery ("Needs you"). The partial index is what
    // bounds needsAttention()'s scan to the recent, unacknowledged rows — required there with INDEXED BY.
    this.ensureColumn("deliveries", "acknowledged_at", "TEXT");
    this.ensureColumn("deliveries", "acknowledged_by", "TEXT");
    // #5553: separate from operator acknowledgement, consumption and request-context authority.
    this.ensureColumn("deliveries", "turn_settled_at", "TEXT");
    this.db.exec(`CREATE INDEX IF NOT EXISTS idx_delivery_attention ON deliveries(finished_at)
      WHERE state IN ('uncertain','failed') AND acknowledged_at IS NULL`);
    // S-349, additive: expireStale filters waiting rows by created_at; the pump finds each target's lane from the index
    // alone (state, target, seq covers its GROUP BY), so neither reads a row of the waiting queue.
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_delivery_state_created ON deliveries(state, created_at)");
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_delivery_state_target_seq ON deliveries(state, target_instance, created_seq)");
    // S-794, additive: latestSentAt, asked every 30 s for each quiet assignee. Without it every message that agent ever sent is read from the
    // table: 46 ms for 15,000 of them, and 3.8 s when the file isn't in memory, with the whole process waiting.
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_delivery_source_created ON deliveries(source_instance, created_at)");
    this.db.pragma("user_version = 5");
  }

  /** SQLite cannot widen a CHECK with ADD COLUMN; preserve all old rows in one transaction. */
  private migrateReplyObligationExpiry(): void {
    const schema = this.db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='reply_obligations'")
      .get() as { sql: string };
    if (!schema.sql.includes("'expired'")) {
      this.db.transaction(() => {
        this.db.exec(`CREATE TABLE reply_obligations_v1694 (
          correlation_id TEXT NOT NULL, requester_instance TEXT NOT NULL, owner_instance TEXT NOT NULL,
          request_delivery_id TEXT NOT NULL, opened_at TEXT NOT NULL, last_asked_at TEXT NOT NULL,
          state TEXT NOT NULL CHECK (state IN ('open','answered','expired')),
          nudged_at TEXT, overdue_notified_at TEXT, answered_at TEXT, answered_delivery_id TEXT, expired_at TEXT,
          PRIMARY KEY (correlation_id, requester_instance, owner_instance)
        );
        INSERT INTO reply_obligations_v1694 SELECT correlation_id,requester_instance,owner_instance,
          request_delivery_id,opened_at,last_asked_at,state,nudged_at,overdue_notified_at,
          answered_at,answered_delivery_id,NULL FROM reply_obligations;`);
        this.db.exec("DROP TABLE reply_obligations");
        this.db.exec("ALTER TABLE reply_obligations_v1694 RENAME TO reply_obligations");
        this.db.exec("CREATE INDEX idx_reply_obligation_owner_state ON reply_obligations(owner_instance,state)");
      })();
    }
    this.ensureColumn("reply_obligations", "expired_at", "TEXT");
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_reply_obligation_state_asked ON reply_obligations(state,last_asked_at)");
  }

  /**
   * #926: a delivered `requires_reply` request opens (or, asked again,
   * re-opens) the owner's obligation. Runs inside the delivered transition.
   * An answer admitted before the request finished its submission proof —
   * an owner can reply while the daemon is still confirming — counts.
   */
  private openReplyObligation(request: OutboxRow, now: string): void {
    if (!(REPLY_OBLIGATION_KINDS as readonly string[]).includes(request.kind) || !request.correlation_id) return;
    let payload: unknown = null;
    try { payload = JSON.parse(request.payload_json); } catch { return; }
    if (!payloadRequiresReply(payload)) return;
    const earlyAnswer = this.db.prepare(`
      SELECT delivery_id FROM deliveries
      WHERE correlation_id=? AND source_instance=? AND target_instance=? AND created_seq > ?
        AND kind IN (${REPLY_OBLIGATION_KINDS.map(() => "?").join(",")})
      ORDER BY created_seq LIMIT 1
    `).get(request.correlation_id, request.target_instance, request.source_instance, request.created_seq, ...REPLY_OBLIGATION_KINDS) as { delivery_id: string } | undefined;
    this.db.prepare(`
      INSERT INTO reply_obligations(correlation_id, requester_instance, owner_instance, request_delivery_id,
        opened_at, last_asked_at, state, answered_at, answered_delivery_id)
      VALUES (@cid, @requester, @owner, @request, @now, @now, @state, @answeredAt, @answeredId)
      ON CONFLICT(correlation_id, requester_instance, owner_instance) DO UPDATE SET
        request_delivery_id=excluded.request_delivery_id, last_asked_at=excluded.last_asked_at,
        state=excluded.state, nudged_at=NULL, overdue_notified_at=NULL,
        answered_at=excluded.answered_at, answered_delivery_id=excluded.answered_delivery_id, expired_at=NULL
    `).run({
      cid: request.correlation_id, requester: request.source_instance, owner: request.target_instance,
      request: request.delivery_id, now,
      state: earlyAnswer ? "answered" : "open",
      answeredAt: earlyAnswer ? now : null, answeredId: earlyAnswer?.delivery_id ?? null,
    });
  }

  /** The owner's message back to the requester on the same correlation_id answers it — at admission. */
  private answerReplyObligation(answer: OutboxRow, now: string): void {
    if (!(REPLY_OBLIGATION_KINDS as readonly string[]).includes(answer.kind) || !answer.correlation_id) return;
    this.db.prepare(`
      UPDATE reply_obligations SET state='answered', answered_at=?, answered_delivery_id=?
      WHERE correlation_id=? AND owner_instance=? AND requester_instance=? AND state='open'
    `).run(now, answer.delivery_id, answer.correlation_id, answer.source_instance, answer.target_instance);
  }

  /**
   * #926 safety net 1: remind an owner that has not answered, once per ask, after the grace (a reply seconds after the
   * ask is normal). Marked in the same transaction as the notice. #2802: the only reply reminder — the per-boot restart
   * batch is gone (an owner idle after a restart gets this one, per ask, unless it was already reminded), and so are the
   * requester's overdue and expiry notices.
   */
  remindReplyObligations(ownerInstance: string, opts: { now?: Date; graceMs: number }): number {
    const now = opts.now ?? new Date();
    const nowIso = now.toISOString();
    const graceCutoff = new Date(now.getTime() - opts.graceMs).toISOString();
    const inserted = this.db.transaction(() => {
      const due = this.db.prepare("SELECT * FROM reply_obligations WHERE owner_instance=? AND state='open' AND nudged_at IS NULL AND last_asked_at <= ?")
        .all(ownerInstance, graceCutoff) as ReplyObligationRow[];
      let count = 0;
      for (const row of due) {
        const content = t("delivery.reply_turn_ended", row.requester_instance, row.correlation_id, row.last_asked_at);
        const key = `reply-pending:turn-ended:${row.correlation_id}:${row.requester_instance}:${row.owner_instance}:${row.last_asked_at}`;
        if (this.insertReplyObligationNotice(row.owner_instance, row.correlation_id, key, content, nowIso)) count++;
        this.db.prepare(`
          UPDATE reply_obligations SET nudged_at=? WHERE correlation_id=? AND requester_instance=? AND owner_instance=? AND state='open'
        `).run(nowIso, row.correlation_id, row.requester_instance, row.owner_instance);
      }
      return count;
    })();
    if (inserted > 0) this.emit("admitted");
    return inserted;
  }

  /** Expiry is terminal for this ask; a later delivered re-ask can reopen the same tuple. #2802: logged, no notice. */
  expireReplyObligations(opts: { now?: Date; ttlMs?: number } = {}): ReplyObligation[] {
    const now = opts.now ?? new Date();
    const ttl = opts.ttlMs !== undefined && Number.isFinite(opts.ttlMs) && opts.ttlMs > 0 ? opts.ttlMs : DEFAULT_REPLY_OBLIGATION_TTL_MS;
    const cutoff = new Date(Math.max(-8.64e15, now.getTime() - ttl)).toISOString();
    const nowIso = now.toISOString();
    const expired = this.db.transaction(() => {
      const due = this.db.prepare("SELECT * FROM reply_obligations WHERE state='open' AND last_asked_at<=? ORDER BY last_asked_at")
        .all(cutoff) as ReplyObligationRow[];
      for (const row of due) {
        this.db.prepare(`UPDATE reply_obligations SET state='expired',expired_at=?
          WHERE correlation_id=? AND requester_instance=? AND owner_instance=? AND state='open'`)
          .run(nowIso, row.correlation_id, row.requester_instance, row.owner_instance);
        row.state = "expired"; row.expired_at = nowIso;
      }
      return due.map(mapObligation);
    })();
    if (expired.length) {
      this.noteWorkingReferences(expired.flatMap(row => [row.ownerInstance, row.requesterInstance]));
    }
    return expired;
  }

  /** A system notice as a durable row, like #929's outcome notices; the key makes it idempotent. */
  private insertReplyObligationNotice(target: string, correlationId: string | null, sourceKey: string, content: string, now: string): boolean {
    const noticeId = randomUUID();
    const payload = {
      type: "fleet_inbound",
      content,
      meta: {
        user: "AgEnD delivery outbox", user_id: "agend-system", message_id: `reply-obligation-${noticeId}`,
        chat_id: "", thread_id: "", source: "delivery-outbox",
      },
    };
    return this.db.prepare(`
      INSERT OR IGNORE INTO deliveries (
        delivery_id,operation_id,source_key,source_instance,source_daemon_boot_id,
        target_instance,target_session,target_daemon_boot_id,kind,correlation_id,payload_json,message_id,content_sha256,state,
        attempt_no,created_seq,manager_boot_id,created_at,updated_at,accepted_at
      ) VALUES (?,?,?,'agend-system',?,?,NULL,NULL,?,?,?,?,?,'queued',0,
        (SELECT COALESCE(MAX(created_seq),0)+1 FROM deliveries),NULL,?,?,?)
    `).run(
      noticeId, `notice:${sourceKey}`, sourceKey, this.managerBootId, target, REPLY_OBLIGATION_NOTICE_KIND, correlationId,
      JSON.stringify(payload), payload.meta.message_id, deliveryContentDigest(content), now, now, now,
    ).changes === 1;
  }

  /**
   * A notice from AgEnD itself to one instance, held until it is delivered —
   * so it still arrives when the target is down right now (a General that the
   * same broken CLI stopped). `sourceKey` makes it idempotent: the same key is
   * admitted once. Returns whether it was newly admitted.
   *
   * `place` (#1823) addresses it to a chat: the notice is about something there (a poll's results), so the instance's
   * answer goes there too. Without it the notice belongs to no chat.
   */
  admitSystemNotice(target: string, sourceKey: string, content: string, now: Date = new Date(),
    place?: { chatId: string; threadId?: string; adapterId?: string }): boolean {
    const existed = this.db.prepare("SELECT 1 FROM deliveries WHERE source_key=?").get(sourceKey);
    this.insertInternalNotice(target, sourceKey, content, now, place, SYSTEM_NOTICE_KIND);
    // INSERT OR IGNORE returns its durable id even for a duplicate.
    const inserted = !existed;
    if (inserted) this.emit("admitted");
    return inserted;
  }

  private insertInternalNotice(target: string, sourceKey: string, content: string, now: Date,
    place: { chatId: string; threadId?: string; adapterId?: string } | undefined, kind: string): string {
    const existing = this.db.prepare("SELECT delivery_id FROM deliveries WHERE source_key=?").get(sourceKey) as { delivery_id: string } | undefined;
    if (existing) return existing.delivery_id;
    const noticeId = randomUUID();
    const nowIso = now.toISOString();
    const payload = {
      type: kind === WORKING_RECOVERY_KIND ? WORKING_RECOVERY_KIND : "fleet_inbound",
      content,
      meta: {
        user: "AgEnD", user_id: "agend-system", message_id: `system-notice-${noticeId}`,
        chat_id: place?.chatId ?? "", thread_id: place?.threadId ?? "", source: "agend-system",
        ...(place?.adapterId ? { adapter_id: place.adapterId } : {}),
      },
    };
    this.db.prepare(`
      INSERT OR IGNORE INTO deliveries (
        delivery_id,operation_id,source_key,source_instance,source_daemon_boot_id,
        target_instance,target_session,target_daemon_boot_id,kind,correlation_id,payload_json,message_id,content_sha256,state,
        attempt_no,created_seq,manager_boot_id,created_at,updated_at,accepted_at
      ) VALUES (?,?,?,'agend-system',?,?,NULL,NULL,?,?,?,?,?,'queued',0,
        (SELECT COALESCE(MAX(created_seq),0)+1 FROM deliveries),NULL,?,?,?)
    `).run(
      noticeId, `notice:${sourceKey}`, sourceKey, this.managerBootId, target, kind, `notice:${sourceKey}`,
      JSON.stringify(payload), payload.meta.message_id, deliveryContentDigest(content), nowIso, nowIso, nowIso,
    );
    return noticeId;
  }

  /** The owner's open obligations, oldest first (#926). */
  openReplyObligations(ownerInstance: string): ReplyObligation[] {
    const rows = this.db.prepare(`
      SELECT * FROM reply_obligations WHERE owner_instance=? AND state='open' ORDER BY opened_at, correlation_id
    `).all(ownerInstance) as ReplyObligationRow[];
    return rows.map(mapObligation);
  }

  /** Liveness needs both delivered reply obligations and admitted requests still waiting to reach their target. */
  requestLivenessWaits(): Array<{ sender: string; target: string; deliveredAt: number | null }> {
    const hasReturns = hasTable(this.db, REQUEST_CONTEXT_RETURNS_TABLE);
    const legacyOnly = hasReturns
      ? `AND NOT EXISTS (SELECT 1 FROM ${REQUEST_CONTEXT_RETURNS_TABLE} r WHERE r.request_delivery_id=d.delivery_id)` : "";
    const kinds = REPLY_OBLIGATION_KINDS.map(() => "?").join(",");
    const pending = DELIVERY_ON_ITS_WAY_STATES.map(() => "?").join(",");
    const rows = this.db.prepare(`
      SELECT sender,target,MIN(delivered_at) AS delivered_at FROM (
        SELECT o.requester_instance AS sender,o.owner_instance AS target,o.last_asked_at AS delivered_at
        FROM reply_obligations o JOIN deliveries d ON d.delivery_id=o.request_delivery_id
        WHERE o.state='open' ${legacyOnly}
        UNION ALL
        SELECT d.source_instance,d.target_instance,NULL
        FROM deliveries d WHERE d.state IN (${pending}) AND d.kind IN (${kinds})
          AND d.correlation_id IS NOT NULL AND json_extract(d.payload_json,'$.meta.requires_reply')='true'
          ${legacyOnly}
          AND NOT EXISTS (
            SELECT 1 FROM deliveries a WHERE a.correlation_id=d.correlation_id AND a.created_seq>d.created_seq
              AND a.source_instance=d.target_instance AND a.target_instance=d.source_instance AND a.kind IN (${kinds})
          )
        ${hasReturns ? `UNION ALL
        SELECT d.source_instance,d.target_instance,
          CASE WHEN d.state='delivered' THEN d.finished_at END
        FROM ${REQUEST_CONTEXT_RETURNS_TABLE} r JOIN deliveries d ON d.delivery_id=r.request_delivery_id
        WHERE r.state='open' AND r.requester_instance=d.source_instance AND r.responder_instance=d.target_instance
          AND (d.state='delivered' OR d.state IN (${pending}))
          AND json_extract(d.payload_json,'$.meta.requires_reply')='true'` : ""}
      ) WHERE sender<>target GROUP BY sender,target
    `).all(...DELIVERY_ON_ITS_WAY_STATES, ...REPLY_OBLIGATION_KINDS, ...REPLY_OBLIGATION_KINDS,
      ...(hasReturns ? DELIVERY_ON_ITS_WAY_STATES : [])) as Array<{ sender: string; target: string; delivered_at: string | null }>;
    return rows.map(({ sender, target, delivered_at }) => ({
      sender, target, deliveredAt: delivered_at ? Date.parse(delivered_at) || null : null,
    }));
  }

  getReplyObligation(correlationId: string, requesterInstance: string, ownerInstance: string): ReplyObligation | undefined {
    const row = this.db.prepare(`
      SELECT * FROM reply_obligations WHERE correlation_id=? AND requester_instance=? AND owner_instance=?
    `).get(correlationId, requesterInstance, ownerInstance) as ReplyObligationRow | undefined;
    return row ? mapObligation(row) : undefined;
  }

  /** Rows admitted before #856 get the same message_id / digest a new row would. */
  private backfillMessageEvidence(): void {
    const rows = this.db.prepare(`
      SELECT delivery_id, payload_json FROM deliveries WHERE message_id IS NULL AND content_sha256 IS NULL
    `).all() as Array<{ delivery_id: string; payload_json: string }>;
    if (rows.length === 0) return;
    const update = this.db.prepare("UPDATE deliveries SET message_id=?, content_sha256=? WHERE delivery_id=?");
    this.db.transaction(() => {
      for (const row of rows) {
        let payload: unknown = null;
        try { payload = JSON.parse(row.payload_json); } catch { continue; }
        const content = payloadContent(payload);
        update.run(payloadMessageId(payload), content === null ? null : deliveryContentDigest(content), row.delivery_id);
      }
    })();
  }

  private ensureColumn(table: string, column: string, definition: string): void {
    const columns = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (columns.some(item => item.name === column)) return;
    this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }

  /** Internal same-card service; no production host installs it before L. */
  requestContactCards(host:RequestContactCardsHost,gate?:RequestContactGate):RequestContactCards {
    return new RequestContactCards(this.db,this.contactAuthorizations,()=>gate??this.requestContactGate(host),host);
  }

  /** Scratch/cutover assembly only; a certificate is process-bound and never persisted as authority. */
  /** Stable Fleet identity while its exclusive coordinator lease is current; never a boot id. */
  requestContextDrain(owner: () => string | null): RequestContextDrain {
    const ready = (): void => { if(this.requestContextDispatchVersion!==1||assertRequestContextCompatibility(this.db,1)!=="active")throw Error("request-context dispatcher is not ready"); };
    ready();return new RequestContextDrain(this.db,ready,owner);
  }

  /** New cutover metadata is validated before initialization/recovery, never silently opened as legacy. */
  private requireInstalledRecoveryFence(): void {
    if (!hasTable(this.db,"request_context_installation_v1") && !hasTable(this.db,"request_context_activations_v1")) return;
    readRequestContextInstallation(this.db);
    if (this.requestContextRecoveryFence?.() !== true) throw Error("Request-context recovery needs its owned admission fence");
  }

  /** L owns activation and drain intent on this same connection; constructing it installs no schema. */
  requestContextInstallation(): RequestContextInstallationStore { return new RequestContextInstallationStore(this.db); }

  requestContextUncertainHumanImages(root:string){return requestUncertainHumanImages(this.db,root);}
  /** Exact owned stop only. No receipt is marked delivered and no uncertain effect is discarded. */
  resolveRequestContextStoppedWork(root:string,epoch:string,confirmed:Readonly<{ownerBinding:string;blockerSha256:string;receipts:import("./request-context-resolution.js").RequestContextResolution["receipts"];pointers:ReadonlyArray<import("./request-context-turns.js").RequestContextRecoveryPointer>}>,
    drain:import("./request-context-drain.js").RequestContextDrain,retired:()=>boolean,current:()=>boolean):void {
    this.db.transaction(()=>{
      const check=()=>{if(!current()||!retired())throw Error("Stopped work owner changed");};check();
      const selected=new Set(confirmed.receipts.map(row=>`human-input:hmsg-${row.receiptId}`));
      const clearable=()=>{check();return drain.inspect(root,epoch).blockers.every(value=>value==="recovery-pointer"||selected.has(value));};
      for(const pointer of confirmed.pointers){
        const context=this.requestContext(pointer.contextId);if(context?.ref.rootContextId!==root)throw Error("Stopped work pointer changed");
        this.requestContextRecovery.clear(pointer,clearable);
      }
      drain.recordStoppedWork(root,epoch,confirmed,retired,current);
      check();
    })();
  }
  /** Bounded read-only controller inventory. These rows are evidence, never input/approval authority. */
  requestContextControlInventory(roots?:ReadonlySet<string>){
    const has=(name:string)=>hasTable(this.db,name),limit=10001;
    const scoped=has("request_context_operations_v1");new RequestContextStore(this.db).context("00000000-0000-4000-8000-000000000000");
    const deliveries=this.db.prepare(`SELECT d.delivery_id id,d.source_instance source,d.target_instance target,d.state,d.finished_at finished,${scoped?"o.context_id":"NULL"} root
      FROM deliveries d ${scoped?"LEFT JOIN request_context_operations_v1 o ON o.delivery_id=d.delivery_id":""}
      WHERE d.state IN ('queued','delivering','submission_started','retry_wait','uncertain') AND (d.state<>'uncertain' OR ${scoped?"o.delivery_id IS NOT NULL":"0"} OR (d.acknowledged_at IS NULL AND NOT ${REQUEST_CONTEXT_UNCERTAIN_NO_CONTACT_SQL})) ORDER BY d.created_seq LIMIT ?`).all(limit)as Array<{id:string;source:string;target:string;state:string;finished:string|null;root:string|null}>;
    const recoveries:Array<{instance:string;pointer:import("./request-context-turns.js").RequestContextRecoveryPointer;root:string}>=[];
    if(has("request_context_recovery_v1"))for(const row of this.db.prepare("SELECT instance FROM request_context_recovery_v1 ORDER BY instance LIMIT ?").all(limit)as Array<{instance:string}>){
      const pointer=this.requestContextRecovery.pointer(row.instance);if(!pointer)throw Error("Recovery inventory changed");
      const context=this.requestContext(pointer.contextId);if(!context)throw Error("Recovery context unavailable");
      recoveries.push({instance:row.instance,pointer,root:context.ref.rootContextId});
    }
    const returns:Array<import("./request-context-returns.js").RequestContextReturnRecord>=[];
    if(has(REQUEST_CONTEXT_RETURNS_TABLE))for(const row of this.db.prepare(`SELECT request_delivery_id id FROM ${REQUEST_CONTEXT_RETURNS_TABLE} WHERE state='open' ORDER BY request_delivery_id LIMIT ?`).all(limit)as Array<{id:string}>){
      const value=this.requestContextReturns.get(row.id);if(!value)throw Error("Return inventory changed");returns.push(value);
    }
    const tickets:Array<{id:string;source:string;target:string;root:string|null;revision:number}>=[];
    if(has("contact_auth_tickets")){
      const companion=has("request_context_contacts_v1");
      const rows=this.db.prepare(`SELECT t.id,t.ticket_json,${companion?"c.root_id":"NULL"} root FROM contact_auth_tickets t ${companion?"LEFT JOIN request_context_contacts_v1 c ON c.ticket_id=t.id":""} WHERE json_extract(t.ticket_json,'$.state')='pending' ORDER BY t.id LIMIT ?`).all(limit)as Array<{id:string;ticket_json:string;root:string|null}>;
      if(rows.length>=limit)throw Error("Controller ticket inventory incomplete");
      for(const row of rows){const ticket=JSON.parse(row.ticket_json);if(ticket.id!==row.id||typeof ticket.source!=="string"||typeof ticket.target!=="string"||row.root&&!Number.isSafeInteger(ticket.revision)||!Number.isFinite(Date.parse(ticket.expiresAt)))throw Error("Controller ticket unavailable");
        if(ticket.state==="pending"&&Date.parse(ticket.expiresAt)>Date.now())tickets.push({id:row.id,source:ticket.source,target:ticket.target,revision:ticket.revision??0,root:row.root});}
    }
    if(deliveries.length>=limit||recoveries.length>=limit||returns.length>=limit)throw Error("Controller inventory incomplete");
    for(const row of deliveries)if(row.root){const operation=this.requestContextForDelivery(row.id);if(!operation)throw Error("Delivery inventory companion unavailable");row.root=operation.binding.rootContextId;}
    return {deliveries:deliveries.filter(row=>!roots||row.root&&roots.has(row.root)),recoveries:recoveries.filter(row=>!roots||roots.has(row.root)),returns:returns.filter(row=>!roots||roots.has(row.rootContextId)),tickets:tickets.filter(row=>!roots||row.root&&roots.has(row.root))};
  }

  /** Server-owned outcome for an exact retained request. It preserves scope and has no receipt or approval. */
  admitRequestContextOutcome(contextId:string,key:string,text:string,current:()=>boolean):string {
    return this.db.transaction(()=>{
      if(current()!==true)throw Error("owner-required");const context=this.requestContext(contextId);
      if(!context)throw Error("Outcome request unavailable");
      const operationId=`request-outcome:${key}`,meta:Record<string,string>={source:"agend-system",user:"AgEnD",user_id:"agend-system",requires_reply:"false"};
      let content=text;
      if(context.initiatingActor.kind==="unknown")content=labelUnprovedRequest(context,content,meta);
      else if(context.ingress==="hub")content=labelHubRequest(context,content,meta).content;
      else if(["guest","restricted-room","free-room"].includes(context.ingress))content=labelOutsideRequest(context,content,meta);
      const input:NewOutboxDelivery={operationId,sourceKey:operationId,sourceInstance:context.source.instance,sourceDaemonBootId:this.managerBootId,
        targetInstance:context.source.instance,targetSession:context.source.instance,kind:"fleet_inbound",payload:{type:"fleet_inbound",content,meta}};
      const notice=this.admitWithRequestContext(input,context,{version:1,operationId,contextId:context.ref.contextId,rootContextId:context.ref.rootContextId,
        source:context.source,target:context.source,verb:"send_to_instance",payloadSha256:requestContextDigest(input.payload)}).delivery;
      if(current()!==true)throw Error("owner-required");return notice.deliveryId;
    })();
  }
  /** The owner's exact return closure and its once-only scoped outcome commit together. */
  closeRequestContextReturn(id:string,imageSha256:string,text:string,current:()=>boolean):string {
    return this.db.transaction(()=>{
      const row=this.requestContextReturns.get(id);
      if(!row||requestContextDigest(row)!==imageSha256||row.state!=="open"||current()!==true)throw Error("stale");
      const context=this.requestContext(row.requesterContextId);
      if(!context||requestContextDigest(context.source)!==requestContextDigest(row.requester))throw Error("Return requester unavailable");
      const notice=this.admitRequestContextOutcome(context.ref.contextId,`return-closed:${id}`,text,current);
      this.requestContextReturns.close(id,"work-closed",value=>current()===true&&requestContextDigest(value)===imageSha256);
      this.db.prepare("UPDATE reply_obligations SET state='expired',expired_at=? WHERE request_delivery_id=? AND state='open'").run(new Date().toISOString(),id);
      if(current()!==true)throw Error("owner-required");return notice;
    })();
  }

  /** Withdraw only a confirmed, still-unconsumed delivery. Uncertain/submission-started effects need reconciliation. */
  withdrawRequestContextDelivery(id:string,imageSha256:string,current:()=>boolean):void {
    this.db.transaction(()=>{const row=this.get(id);if(!row||requestContextDigest(row)!==imageSha256||!["queued","retry_wait"].includes(row.state)||current()!==true)throw Error("stale");
      if(this.db.prepare("UPDATE deliveries SET state='cancelled',finished_at=?,updated_at=?,last_error='withdrawn by owner' WHERE delivery_id=? AND state IN ('queued','retry_wait')").run(new Date().toISOString(),new Date().toISOString(),id).changes!==1)throw Error("stale");
      if(current()!==true)throw Error("owner-required");const operation=this.requestContextForDelivery(id);if(operation)this.requestContextReturns.closeNonDelivery(operation.binding.rootContextId);
    })();
  }

  /** Read-only shadow is safe before activation; never initializes contact/context artifacts. */
  requestContextMigrationShadow(host: RequestMigrationHost): RequestContextMigrationShadow {
    return new RequestContextMigrationShadow(this.db, host);
  }

  /** Dormant central gate; no production caller until the controlled cutover. */
  requestContactGate(host: RequestContactGateHost): RequestContactGate {
    const ready = (): void => {
      if (this.requestContextDispatchVersion !== 1 || assertRequestContextCompatibility(this.db, 1) !== "active") throw Error("request-context dispatcher is not ready");
    };
    ready();
    return new RequestContactGate(this.db, this.contactAuthorizations, { ready,
      admit: (input, context, binding) => this.admitWithRequestContext(input, context, binding, host.hubTeam),
      retire: (root, proof) => this.retireRequestContextRoot(root, proof) }, host);
  }

  /** H owner assembly only. The ordinary E factory keeps the pre-H hold semantics. */
  requestHubContactGate(host:RequestContactGateHost):RequestContactGate {
    this.requireRequestContextRelay();return this.requestContactGate({...host,hubRelayAllowed:(context,binding,delivery)=>assertRequestHubContactImage(context,binding,delivery,host.hubTeam)&&(host.hubRelayAllowed?.(context,binding,delivery)??true)});
  }

  /** Internal future-dispatch port only; no production ingress calls this before slice L. */
  admitWithRequestContext(input: NewOutboxDelivery, context: RequestContextV1, bindingInput: RequestOperationBindingV1, hubTeam?: RequestHubTeam): { delivery: OutboxDelivery; inserted: boolean } {
    if (this.requestContextDispatchVersion !== 1 || assertRequestContextCompatibility(this.db, 1) !== "active") {
      throw Error("request-context dispatcher is not ready");
    }
    const admitted = this.db.transaction(() => {
      const store = new RequestContextStore(this.db), binding = RequestOperationBindingV1Schema.parse(bindingInput);
      const stored = store.recordContext(context);
      if(this.requestContextRelayVersion===1)assertRequestHubContactImage(stored,binding,input,hubTeam);
      if (binding.operationId !== input.operationId || binding.source.instance !== input.sourceInstance
        || binding.target.instance !== input.targetInstance || binding.contextId !== stored.ref.contextId
        || binding.rootContextId !== stored.ref.rootContextId || binding.source.instance !== stored.source.instance
        || binding.source.incarnation !== stored.source.incarnation || binding.payloadSha256 !== requestContextDigest(input.payload)) {
        throw Error("request-context operation binding conflict");
      }
      const admissionSha256 = requestContextDigest({ ...input, targetSession: input.targetSession ?? null,
        correlationId: input.correlationId ?? null, forwards: input.forwards ?? [], requestedKind: input.requestedKind ?? input.kind });
      const prior = store.operation(input.sourceInstance, input.operationId);
      if (prior) {
        if (prior.sourceKey !== input.sourceKey || prior.admissionSha256 !== admissionSha256
          || requestContextJson(prior.binding) !== requestContextJson(binding)) throw Error("request-context operation conflict");
        const delivery = this.get(prior.deliveryId);
        if (!delivery || requestContextDigest(delivery.payload) !== binding.payloadSha256) throw Error("request-context delivery unavailable");
        if(this.requestContextRelayVersion===1)this.requestContextReturns.admitted(prior,stored,false);
        return { delivery, inserted: false };
      }
      if (this.db.prepare("SELECT 1 FROM deliveries WHERE source_key=? OR (source_instance=? AND operation_id=?) LIMIT 1")
        .get(input.sourceKey, input.sourceInstance, input.operationId)) throw Error("request-context cannot adopt legacy operation");
      const admitted = this.admitInternal(input, true);
      if (requestContextDigest(admitted.delivery.payload) !== binding.payloadSha256) throw Error("request-context admitted payload changed");
      store.recordOperation({ binding, sourceKey: input.sourceKey, deliveryId: admitted.delivery.deliveryId, admissionSha256 });
      if(this.requestContextRelayVersion===1)this.requestContextReturns.admitted(store.operation(input.sourceInstance,input.operationId)!,stored,admitted.inserted);
      return admitted;
    })();
    if (admitted.inserted) {
      this.noteWorkingReferences([input.sourceInstance, input.targetInstance]);
      this.emit("request_context_admitted");
    }
    return admitted;
  }

  private requireRequestContextRelay():void {
    if(this.requestContextRelayVersion!==1||this.requestContextDispatchVersion!==1||assertRequestContextCompatibility(this.db,1)!=="active")throw Error("request-context relay dispatcher is not ready");
  }
  /** One dormant B-owned return manager, initialized only behind the active barrier and explicit H capability. */
  get requestContextReturns():RequestContextReturns {this.requireRequestContextRelay();return this.requestContextReturnsOwner??=new RequestContextReturns(this.db,()=>this.requireRequestContextRelay());}
  prepareRequestContextDeliveryInput(deliveryId:string,attemptNo:number,owner:RequestContextRuntimeOwner,wireSha256:string,currentConsumption:()=>boolean):PreparedRequestContextInput {
    this.requireRequestContextRelay();if(!currentConsumption())throw Error("request-context delivery attempt is no longer current");if(!/^[a-f0-9]{64}$/.test(wireSha256)||!Number.isSafeInteger(attemptNo)||attemptNo<1)throw Error("request-context delivery attempt unavailable");
    return this.db.transaction(()=>{
      const store=new RequestContextStore(this.db),operation=store.forDelivery(deliveryId),delivery=this.get(deliveryId);
      if(!operation||!delivery||operation.binding.target.instance!==owner.instance||operation.binding.target.incarnation!==owner.incarnation||delivery.targetSession&&delivery.targetSession!==owner.instance)throw Error("request-context delivery target unavailable");
      const returned=this.requestContextReturns.parentForResponse(deliveryId),parent=store.context(returned?.requesterContextId??operation.binding.contextId);
      if(!parent||parent.ref.rootContextId!==operation.binding.rootContextId)throw Error("request-context delivery parent unavailable");
      const context:RequestContextV1={...parent,ref:{version:1,contextId:requestContextDeliveryChildId(deliveryId,operation.binding.target),rootContextId:parent.ref.rootContextId,parentContextId:parent.ref.contextId},source:{instance:owner.instance,incarnation:owner.incarnation}};
      const retained=store.recordContext(context),sender={kind:"peer"as const,...operation.binding.source};
      if(!currentConsumption())throw Error("request-context delivery attempt is no longer current");
      return {inputId:`delivery:${deliveryId}:${attemptNo}`,wireSha256,owner:structuredClone(owner),context:retained,
        proof:returned?{kind:"expected-return"as const,parentContextId:parent.ref.contextId,expectedSender:{kind:"peer"as const,...returned.responder},actualSender:sender}:{kind:"admitted-delivery"as const,parentContextId:parent.ref.contextId,deliveryId,sender}};
    })();
  }

  /** Internal dormant local-turn persistence; the record alone grants no turn or authority. */
  get requestContextRecovery(): RequestContextRecoveryStore {
    return new RequestContextRecoveryStore(this.db, () => {
      if (this.requestContextDispatchVersion !== 1 || assertRequestContextCompatibility(this.db, 1) !== "active") throw Error("request-context dispatcher is not ready");
    });
  }

  /** Per-conversation generation, accessed only by the owned lifecycle installer. */
  get requestContextWork(): RequestContextWorkStore {
    return new RequestContextWorkStore(this.db, () => {
      if (this.requestContextDispatchVersion !== 1 || assertRequestContextCompatibility(this.db, 1) !== "active") throw Error("request-context dispatcher is not ready");
    });
  }

  /** Accepted ingress is separate from receipt authority and is absent while the flow is not installed. */
  get requestContextHumans():RequestHumanInputStore {
    return new RequestHumanInputStore(this.db,()=>{
      if(this.requestContextDispatchVersion!==1||assertRequestContextCompatibility(this.db,1)!=="active")throw Error("request-context dispatcher is not ready");
    });
  }
  createHumanReceiptWithRequestContext(input:Parameters<DeliveryOutbox["createHumanReceipt"]>[0],facts:RequestHumanAdmissionFacts){
    return this.db.transaction(()=>{
      const receipt=this.createHumanReceipt(input),captured=this.requestContextHumans.record(receipt.receipt_id,facts);
      return {receipt,...captured};
    })();
  }

  requestContextForDelivery(deliveryId: string) { return new RequestContextStore(this.db).forDelivery(deliveryId); }
  requestContext(id: string): RequestContextV1 | null { return new RequestContextStore(this.db).context(id); }
  requestContextOperation(source: string, operationId: string) { return new RequestContextStore(this.db).operation(source, operationId); }

  /** Commit admission before returning success. Duplicate source keys return their original row. */
  admit(input: NewOutboxDelivery): { delivery: OutboxDelivery; inserted: boolean } {
    const admitted = this.admitInternal(input, false);
    // Observation only. An outer decision transaction may still roll back; invalidating preparation is conservative.
    if (admitted.inserted) this.emit("request_context_admitted");
    return admitted;
  }

  /**
   * S-406 (Fable #5307): admit, and in the same SQLite transaction `then` — what this admission brings with it (the target's
   * inherited contact origin, whose store shares this database). Both or neither: a `then` that throws rolls the admission
   * back, so a delivery never goes out without it; a refused admission runs no `then`. Otherwise exactly admit().
   */
  admitWith(input: NewOutboxDelivery, then: (admitted: { delivery: OutboxDelivery; inserted: boolean }) => void): { delivery: OutboxDelivery; inserted: boolean } {
    // A legacy admission (scoped false): it keeps admit()'s guard against reusing a request-context operation's identity
    // (s222), and its working-reference notes (Fable #5307).
    const admitted = this.db.transaction(() => { const a = this.admitInternal(input, false); then(a); return a; })();
    if (admitted.inserted) this.emit("request_context_admitted");
    return admitted;
  }

  private admitInternal(input: NewOutboxDelivery, scoped: boolean): { delivery: OutboxDelivery; inserted: boolean } {
    // M-3770 part 3 (Fable (a)): the update's trial admits nothing durable; the source retries after the commit.
    if (this.admissionsRefused()) throw updateTrialRefusal();
    const now = new Date().toISOString();
    const deliveryId = randomUUID();
    const insert = this.db.prepare(`
      INSERT OR IGNORE INTO deliveries (
        delivery_id, operation_id, source_key, source_instance, source_daemon_boot_id,
        target_instance, target_session, kind, correlation_id, payload_json, message_id, content_sha256, state,
        attempt_no, created_seq, manager_boot_id, created_at, updated_at, accepted_at
      ) VALUES (
        @delivery_id, @operation_id, @source_key, @source_instance, @source_daemon_boot_id,
        @target_instance, @target_session, @kind, @correlation_id, @payload_json, @message_id, @content_sha256, 'queued',
        0, (SELECT COALESCE(MAX(created_seq), 0) + 1 FROM deliveries), NULL,
        @created_at, @updated_at, @accepted_at
      )
    `);
    const select = this.db.prepare("SELECT * FROM deliveries WHERE source_key = ?");
    const transaction = this.db.transaction(() => {
      if (!scoped) new RequestContextStore(this.db).assertLegacyAdmission(input.sourceInstance, input.operationId, input.sourceKey);
      const previous = select.get(input.sourceKey) as OutboxRow | undefined;
      const forwards = input.forwards ?? [];
      if (forwards.length > 16 || new Set(forwards).size !== forwards.length
        || forwards.some(id => typeof id !== "string" || id.length === 0 || id.length > 256 || /[\s\u0000-\u001f\u007f]/.test(id))) {
        throw new Error("Forwarded message verification is unavailable");
      }
      const pinned = this.db.prepare("SELECT proposal_sha256,delivery_id FROM delivery_forward_proposals WHERE source_instance=? AND operation_id=?")
        .get(input.sourceInstance, input.operationId) as { proposal_sha256: string; delivery_id: string } | undefined;
      const meta = input.payload.meta as Record<string, unknown> | undefined;
      const proposalHash = deliveryContentDigest(JSON.stringify({
        target: input.targetInstance, session: input.targetSession ?? null,
        requestedKind: input.requestedKind ?? input.kind, content: payloadContent(input.payload), forwards: [...forwards].sort(),
        // Volatile envelope IDs/timestamps and generated correlations are not proposal input.
        requestKind: meta?.request_kind ?? null, requiresReply: meta?.requires_reply ?? null,
        taskSummary: meta?.task_summary ?? null, workingDirectory: meta?.working_directory ?? null, branch: meta?.branch ?? null,
      }));
      if (pinned) {
        if (pinned.proposal_sha256 !== proposalHash) throw new Error("Duplicate operation cannot change its forwarded request");
        const admitted = this.db.prepare("SELECT * FROM deliveries WHERE delivery_id=?").get(pinned.delivery_id) as OutboxRow | undefined;
        if (!admitted) throw new Error("Previously admitted forwarded operation is unavailable");
        return { delivery: mapRow(admitted), inserted: false }; // Reuse the original effective mode, never recompute it.
      }
      if (forwards.length && this.db.prepare("SELECT 1 FROM deliveries WHERE source_instance=? AND operation_id=? LIMIT 1")
        .get(input.sourceInstance, input.operationId)) {
        throw new Error("Duplicate operation cannot change its forwarded request");
      }
      if (previous) {
        const previousPayload = JSON.parse(previous.payload_json);
        const oldForwards = (typeof previousPayload.meta?.forwards === "string"
          ? JSON.parse(previousPayload.meta.forwards) as string[] : []).sort();
        if ((forwards.length || oldForwards.length)
          && (JSON.stringify([...forwards].sort()) !== JSON.stringify(oldForwards)
            || previous.source_instance !== input.sourceInstance || previous.target_instance !== input.targetInstance
            || previous.target_session !== (input.targetSession ?? null) || previous.kind !== input.kind
            || payloadContent(previousPayload) !== payloadContent(input.payload))) {
          throw new Error("Duplicate operation cannot change its forwarded request");
        }
        return { delivery: mapRow(previous), inserted: false };
      }
      // Validate all references before inserting any delivery or edge. The
      // authenticated sender can explicitly disclose a grant it already owns.
      const acl = deliveryVisibility(this.db, "d", input.sourceInstance);
      const pendingForward = "Forwarded message verification is pending delivery confirmation; check delivery_status and retry this forward after it is delivered. Do not resend the original message.";
      const uncertainForward = "Forwarded message verification is unavailable: that receipt was never confirmed as delivered (state uncertain), so it cannot be forwarded. Check it with delivery_status, and forward a receipt that shows delivered.";
      const references = forwards.map(messageId => {
        if (messageId.startsWith("hmsg-")) {
          const page = queryHumanReceipt(this.db, input.sourceInstance, { messageId });
          // Classify only after row-scoped visibility: hidden and missing receipts
          // must remain indistinguishable, and pending never grants an edge.
          if (page?.items.length === 1 && page.items[0].state === "queued") throw new Error(pendingForward);
          // M-4442: one the sender can already read as uncertain (delivery_status) says so and what to do, never a bare refusal.
          if (page?.items.length === 1 && page.items[0].state === "uncertain") throw new Error(uncertainForward);
          if (!page || page.items.length !== 1 || page.items[0].state !== "delivered") {
            throw new Error("Forwarded message verification is unavailable");
          }
          return { kind: "human", id: page.items[0].delivery_id, messageId };
        }
        const rows = this.db.prepare(`SELECT d.delivery_id,d.state FROM deliveries d
          WHERE d.message_id=? AND ${acl.sql} LIMIT 2`).all(messageId, ...acl.params) as Array<{ delivery_id: string; state: string }>;
        if (rows.length === 1 && ["queued", "delivering", "submission_started", "retry_wait"].includes(rows[0].state)) throw new Error(pendingForward);
        if (rows.length !== 1 || rows[0].state !== "delivered") throw new Error("Forwarded message verification is unavailable");
        return { kind: "delivery", id: rows[0].delivery_id, messageId };
      });
      // The typed admission list is authoritative; callers need not mirror it
      // in display metadata, and retries recover its canonical stored set.
      const payload = { ...input.payload };
      if (forwards.length || (payload.meta && typeof payload.meta === "object" && Object.hasOwn(payload.meta, "forwards"))) {
        const meta = { ...(payload.meta as Record<string, unknown> ?? {}) };
        delete meta.forwards;
        if (forwards.length) meta.forwards = JSON.stringify(forwards);
        payload.meta = meta;
      }
      const result = insert.run({
        delivery_id: deliveryId,
        operation_id: input.operationId,
        source_key: input.sourceKey,
        source_instance: input.sourceInstance,
        source_daemon_boot_id: input.sourceDaemonBootId,
        target_instance: input.targetInstance,
        target_session: input.targetSession ?? null,
        kind: input.kind,
        correlation_id: input.correlationId ?? null,
        payload_json: JSON.stringify(payload),
        message_id: payloadMessageId(input.payload),
        content_sha256: (content => content === null ? null : deliveryContentDigest(content))(payloadContent(input.payload)),
        created_at: now,
        updated_at: now,
        accepted_at: now,
      });
      const row = select.get(input.sourceKey) as OutboxRow | undefined;
      if (!row) throw new Error("outbox admission committed without a readable row");
      const forwardingMessageId = row.message_id;
      if (references.length && !forwardingMessageId) throw new Error("Forwarded message verification is unavailable");
      const edge = this.db.prepare(`INSERT INTO delivery_forward_edges
        (reference_kind,reference_id,sender_instance,receiver_instance,forwarding_delivery_id,forwarding_message_id,created_at)
        VALUES (?,?,?,?,?,?,?)`);
      for (const reference of references) edge.run(reference.kind, reference.id, input.sourceInstance, input.targetInstance,
        row.delivery_id, forwardingMessageId, now);
      if (references.length) this.db.prepare(`INSERT INTO delivery_forward_proposals
        (source_instance,operation_id,proposal_sha256,delivery_id) VALUES (?,?,?,?)`)
        .run(input.sourceInstance, input.operationId, proposalHash, row.delivery_id);
      if (result.changes === 1) this.answerReplyObligation(row, now);
      return { delivery: mapRow(row), inserted: result.changes === 1 };
    });
    const admitted = transaction();
    if (admitted.inserted && !scoped) this.noteWorkingReferences([input.sourceInstance, input.targetInstance]);
    return admitted;
  }

  get(deliveryId: string): OutboxDelivery | undefined {
    const row = this.db.prepare("SELECT * FROM deliveries WHERE delivery_id = ?").get(deliveryId) as OutboxRow | undefined;
    return row ? mapRow(row) : undefined;
  }

  createHumanReceipt(input: { targetInstance: string; originalBody: string; origin: HumanOrigin; inputKind: string; managerBootId: string; platformTier?: "admin" | "guest" }): HumanReceiptRow {
    const row = createHumanReceipt(this.db, input);
    // #2348: a platform sender (never the web, never a bot: nativeHumanOrigin) is someone an admin may grant guest access.
    const o = input.origin;
    if ((o.platform === "discord" || o.platform === "telegram") && o.adapter_id && o.user_id) {
      try { noteSeenPerson(this.db, { adapterId: o.adapter_id, userId: o.user_id, username: o.username, instance: input.targetInstance, at: row.created_at }); }
      catch { /* the receipt is the evidence; the picker's list may miss one sender */ }
    }
    return row;
  }

  /** #2348: the people seen in chat, for Settings → Guests (admin only), and whether one was. */
  seenPeople(limit?: number): SeenPerson[] { return listSeenPeople(this.db, limit); }
  isSeenPerson(adapterId: string, userId: string): boolean { return isSeenPerson(this.db, adapterId, userId); }
  /** #5582: one-time Telegram guest invites (only sha256(token) persisted; raw token returned once on creation). */
  createGuestTelegramInvite(input: { adapterId: string; label?: string | null; createdBy: string; now?: number; ttlMs?: number }): CreateGuestTelegramInviteResult {
    return createGuestTelegramInviteRow(this.db, input);
  }
  redeemGuestTelegramInvite(input: { adapterId: string; rawToken: string; userId: string; username: string | null; displayName: string; now?: number }): GuestTelegramInviteView | null {
    return redeemGuestTelegramInviteRow(this.db, input);
  }
  revokeGuestTelegramInvite(id: string, now?: number): boolean { return revokeGuestTelegramInviteRow(this.db, id, now); }
  listGuestTelegramInvites(now?: number, limit?: number): GuestTelegramInviteView[] { return listGuestTelegramInviteRows(this.db, now, limit); }
  isRedeemedTelegramGuest(adapterId: string, userId: string): boolean { return isRedeemedTelegramGuest(this.db, adapterId, userId); }
  redeemedTelegramGuestInfo(adapterId: string, userId: string): { username: string | null; displayName: string } | null {
    return redeemedTelegramGuestInfo(this.db, adapterId, userId);
  }
  /** #1939 §10: the highest epoch a stored receipt carries (authority-state.ts must not be behind it). */
  maxWebAuthorityEpoch(): number { return maxWebAuthorityEpoch(this.db); }
  /** #2122: delivered messages per instance and UTC hour in [from, to). */
  deliveredMessageHours(from: number, to: number): Array<{ instance: string; hour: number; count: number }> { return deliveredMessageHours(this.db, from, to); }

  markHumanReceiptUncertain(id: string, target: string): void {
    this.db.prepare("UPDATE human_delivery_receipts SET state='uncertain',updated_at=? WHERE receipt_id=? AND target_instance=? AND state='queued'")
      .run(new Date().toISOString(), id, target);
  }
  getHumanReceipt(id: string): HumanReceiptRow | undefined { return getHumanReceipt(this.db, id); }
  bindHumanReceipt(id: string, target: string, ownerKey: string, wire: string, managerBootId: string): HumanReceiptRow {
    return bindHumanReceipt(this.db, id, target, ownerKey, wire, managerBootId);
  }
  /** M-5142: a kept, never-written message's receipt moves to the next CLI's write (human-delivery-receipts.ts). */
  rebindUnwrittenHumanReceipt(id: string, target: string, ownerKey: string, wire: string, managerBootId: string): HumanReceiptRow {
    return rebindUnwrittenHumanReceipt(this.db, id, target, ownerKey, wire, managerBootId);
  }
  /** Composed exec owner only. The pane IPC settlement can never settle this run owner. */
  prepareRequestContextNativeHumanInput(input:Parameters<typeof prepareRequestNativeHumanInput>[2]){
    const ready=()=>{if(this.requestContextDispatchVersion!==1||assertRequestContextCompatibility(this.db,1)!=="active")throw Error("request-context dispatcher is not ready");};
    ready();if(input.managerBootId!==this.managerBootId)throw Error("Native human input manager changed");
    return prepareRequestNativeHumanInput(this.db,ready,input);
  }
  /** Read-only alias proof; neither body text nor a peer's copied hmsg can acquire human receipt authority. */
  ownsHumanControlReceipt(deliveryId: string, targetBootId: string, attemptNo: number, receiptId: string, ownerKey: string, wireSha256: string): boolean {
    return this.db.transaction(() => {
      const delivery = this.get(deliveryId), receipt = getHumanReceipt(this.db, receiptId);
      const meta = delivery?.payload.meta as Record<string, unknown> | undefined;
      return !!delivery && !!receipt && ["delivering", "submission_started", "uncertain", "delivered"].includes(delivery.state)
        && !delivery.reconciliationPending && delivery.managerBootId === this.managerBootId
        && delivery.targetDaemonBootId === targetBootId && delivery.attemptNo === attemptNo
        && delivery.kind === "human_control" && delivery.sourceInstance === "agend-system"
        && delivery.sourceKey === `human-control:${receiptId}` && delivery.operationId === delivery.sourceKey
        && meta?.human_receipt_id === receiptId && meta.verification_id === receipt.message_id
        && receipt.message_id === `hmsg-${receiptId}` && receipt.target_instance === delivery.targetInstance
        && receipt.input_kind === delivery.payload.type && receipt.manager_boot_id === this.managerBootId
        && receipt.state !== "delivered" && receipt.owner_key === ownerKey && receipt.wire_body !== null && receipt.wire_sha256 === wireSha256
        && (["hid", "agend-human-id"] as const).some(prefix => {
          const pair = `[agend-delivery-id:${deliveryId}]\n[${prefix}:${receipt.message_id}]\n`;
          const expected = receipt.input_kind === "steer" ? steerInboundEnvelope(pair)
            : receipt.input_kind === "btw" ? btwInboundEnvelope(pair, deliveryId) : pair;
          return receipt.wire_body!.startsWith(expected);
        })
        && deliveryContentDigest(receipt.wire_body) === wireSha256 && deliveryContentDigest(receipt.original_body) === receipt.original_sha256;
    })();
  }

  /** Transfer only an untouched receipt for this exact never-begun retained control, then bind atomically. */
  bindRetainedHumanControlReceipt(control: RetainedHumanControl, id: string, target: string, ownerKey: string,
    wire: string, managerBootId: string, current: () => boolean): HumanReceiptRow {
    return this.db.transaction(() => {
      const checkDelivery = () => {
        const delivery = this.get(control.deliveryId), meta = delivery?.payload.meta as Record<string, unknown> | undefined;
        if (current() !== true || managerBootId !== this.managerBootId || !delivery || delivery.state !== "delivering"
          || delivery.managerBootId !== managerBootId || delivery.targetInstance !== target
          || delivery.targetSession && delivery.targetSession !== target || delivery.targetDaemonBootId !== control.targetDaemonBootId
          || delivery.attemptNo !== control.attemptNo || delivery.reconciliationPending || delivery.responseDeliveredAt !== null
          || delivery.kind !== "human_control" || delivery.sourceInstance !== "agend-system"
          || delivery.sourceKey !== `human-control:${id}` || delivery.operationId !== delivery.sourceKey
          || meta?.human_receipt_id !== id || meta.verification_id !== `hmsg-${id}`
          || requestContextDigest(delivery.payload) !== control.payloadSha256) throw Error("Human delivery ownership changed");
        return delivery;
      };
      const delivery = checkDelivery(), receipt = getHumanReceipt(this.db, id);
      if (!receipt || receipt.target_instance !== target || receipt.message_id !== `hmsg-${id}`
        || receipt.input_kind !== delivery.payload.type || receipt.state === "delivered"
        || deliveryContentDigest(receipt.original_body) !== receipt.original_sha256) throw Error("Human verification binding changed");
      if (receipt.manager_boot_id !== managerBootId) {
        // Begin precedes the FIRST paste; absence of Enter alone is never evidence of no input.
        if (typeof delivery.payload.content !== "string" || delivery.payload.content.startsWith("/raw ")
          || receipt.owner_key !== null || receipt.wire_body !== null || receipt.wire_sha256 !== null
          || receipt.proof_tag !== null || receipt.proof_mode !== null || receipt.delivered_at !== null
          || this.db.prepare("SELECT 1 FROM delivery_attempts WHERE delivery_id=? LIMIT 1").get(delivery.deliveryId))
          throw Object.assign(Error("Human verification owner is unavailable"), { code: "retained-human-reconciliation" });
        if (this.db.prepare("UPDATE human_delivery_receipts SET manager_boot_id=?,updated_at=? WHERE receipt_id=? AND manager_boot_id=? AND owner_key IS NULL AND wire_body IS NULL AND wire_sha256 IS NULL AND state!='delivered'")
          .run(managerBootId, new Date().toISOString(), id, receipt.manager_boot_id).changes !== 1) throw Error("Human delivery ownership changed");
      }
      const bound = bindHumanReceipt(this.db, id, target, ownerKey, wire, managerBootId);
      checkDelivery(); return bound;
    })();
  }

  settleHumanReceipt(id: string, target: string, ownerKey: string, proof: unknown, currentOwnerKey: string | null): boolean {
    return settleHumanReceipt(this.db, id, target, ownerKey, proof, currentOwnerKey);
  }

  getByOperation(sourceInstance: string, operationId: string): OutboxDelivery[] {
    const rows = this.db.prepare(`
      SELECT * FROM deliveries WHERE source_instance = ? AND operation_id = ? ORDER BY created_seq
    `).all(sourceInstance, operationId) as OutboxRow[];
    return rows.map(mapRow);
  }

  /**
   * Query only rows owned by the authenticated instance as source or target.
   * This method accepts caller identity separately from user arguments so a
   * caller cannot widen its own visibility with a forged source name.
   */
  queryStatusForInstance(callerInstance: string, selector: DeliveryStatusSelector): DeliveryStatusPage {
    return queryStatusPage(this.db, selector, callerInstance);
  }

  /** Open the existing outbox without migrations or writes for the operator CLI. */
  static queryStatusReadOnly(dbPath: string, selector: DeliveryStatusSelector): DeliveryStatusPage {
    const db = new Database(dbPath, { readonly: true, fileMustExist: true });
    try {
      db.pragma("busy_timeout = 1000");
      db.pragma("query_only = ON");
      return queryStatusPage(db, selector, null);
    } finally {
      db.close();
    }
  }

  /** Archive ends the whole target lane, including a claim racing the archive.
   * A begun attempt may have written input. Cancel further work without claiming it never wrote. */
  cancelArchivedTarget(target: string): void {
    const now = new Date().toISOString();
    const ids = this.db.transaction(() => {
      const rows = this.db.prepare(`
        UPDATE deliveries SET state='cancelled', last_error='archived', finished_at=?, updated_at=?,
          next_attempt_at=NULL, reconciliation_pending=0
        WHERE target_instance=? AND state IN ('queued','retry_wait','delivering','submission_started')
        RETURNING delivery_id`).all(now, now, target) as { delivery_id: string }[];
      const finish = this.db.prepare(`UPDATE delivery_attempts SET state='uncertain',finished_at=?,evidence='archived'
        WHERE delivery_id=? AND state='begun'`);
      for (const { delivery_id } of rows) {
        finish.run(now, delivery_id);
        const operation = this.requestContextForDelivery(delivery_id);
        if (operation && this.requestContextRelayVersion === 1) this.requestContextReturns.closeNonDelivery(operation.binding.rootContextId);
      }
      return rows;
    })();
    for (const { delivery_id } of ids) this.emit("state", { deliveryId: delivery_id, state: "cancelled" });
  }

  listPending(): OutboxDelivery[] {
    return measureSyncWork("outbox.listPending", () => this.listPendingSync());
  }
  private listPendingSync(): OutboxDelivery[] {
    const rows = this.db.prepare(`
      SELECT * FROM deliveries
      WHERE state IN ('queued','delivering','submission_started','retry_wait')
      ORDER BY created_seq
    `).all() as OutboxRow[];
    // S-349: its callers mostly read the rows' own columns; a payload is parsed only when one is read.
    return rows.map(mapRowLazyPayload);
  }

  /** S-349: the targets listPending() would name, from the index alone (the pump runs this on every pass). */
  pendingTargets(): Set<string> {
    const rows = this.db.prepare(`
      SELECT DISTINCT target_instance FROM deliveries
      WHERE state IN ('queued','delivering','submission_started','retry_wait')
    `).all() as Array<{ target_instance: string }>;
    return new Set(rows.map(row => row.target_instance));
  }

  /** The first uninterrupted turn after one idle Enter can settle before complete().
   * Only an ambiguous post-submit result may use this signal in Needs you. */
  clearTurnAttention(deliveryId: string, targetBootId: string, attemptNo: number): void {
    this.db.prepare(`
      UPDATE deliveries SET turn_settled_at=?
      WHERE delivery_id=? AND target_daemon_boot_id=? AND attempt_no=?
        AND state IN ('submission_started','uncertain') AND turn_settled_at IS NULL
        AND kind='fleet_inbound'
    `).run(new Date().toISOString(), deliveryId, targetBootId, attemptNo);
  }

  /**
   * #1386: the deliveries an operator should look at — `uncertain` or `failed`, not acknowledged, finished at or
   * after `sinceIso` — newest first, at most `limit`. Acknowledged rows are excluded before the cap, and the scan
   * is held to that time range by requiring the partial index: without `INDEXED BY`, SQLite picks
   * idx_delivery_state_seq and sorts every uncertain/failed row however old (uncertain rows are never pruned).
   * A database the migration never reached fails here, loudly, instead of scanning.
   */
  needsAttention(sinceIso: string, limit = 50, skipTarget?: (target: string) => boolean): NeedsAttentionDelivery[] {
    // Skip archived lanes before the cap so their failures cannot crowd out active targets.
    if (limit === 0) return [];
    const rows = this.db.prepare(NEEDS_ATTENTION_SQL).iterate(sinceIso, skipTarget ? -1 : limit) as Iterable<{
      delivery_id: string; state: "uncertain" | "failed"; source_instance: string; target_instance: string;
      kind: string; finished_at: string; last_error: string | null;
    }>;
    const visible: NeedsAttentionDelivery[] = [];
    for (const r of rows) {
      if (skipTarget?.(r.target_instance)) continue;
      visible.push({ deliveryId: r.delivery_id, state: r.state, sourceInstance: r.source_instance, targetInstance: r.target_instance,
        kind: r.kind, finishedAt: r.finished_at, lastError: r.last_error });
      if (visible.length === limit) break;
    }
    return visible;
  }

  /**
   * #1386: record that `by` looked at this delivery. One statement, so it is atomic: true only when this call
   * acknowledged it — false when it was already acknowledged, is no longer uncertain/failed (delivered by later
   * proof), or does not exist. A write error throws; nothing is remembered as acknowledged elsewhere.
   */
  acknowledge(deliveryId: string, by: string, atIso: string = new Date().toISOString()): boolean {
    const result = this.db.prepare(`
      UPDATE deliveries SET acknowledged_at=?, acknowledged_by=?
      WHERE delivery_id=? AND state IN ('uncertain','failed') AND acknowledged_at IS NULL
    `).run(atIso, by, deliveryId);
    return result.changes === 1;
  }

  /** Same existing acknowledgement, with an exact legacy image for Settings/retirement CAS. */
  private requestContextLegacyAcknowledgementRow(id:string):Record<string,unknown> {
    const row=this.db.prepare("SELECT * FROM deliveries WHERE delivery_id=?").get(id) as Record<string,unknown>|undefined;
    if(!row||!["uncertain","failed"].includes(String(row.state))||this.requestContextForDelivery(id))throw Error("stale");
    return row;
  }
  requestContextLegacyAcknowledgementImage(id:string):string {return requestContextDigest(this.requestContextLegacyAcknowledgementRow(id));}
  acknowledgeRequestContextLegacyDelivery(id:string,imageSha256:string,by:string,current:()=>boolean):boolean {
    return this.db.transaction(()=>{
      if(!current()||!by||by.length>512)throw Error("owner-required");
      const row=this.requestContextLegacyAcknowledgementRow(id);if(requestContextDigest(row)!==imageSha256)throw Error("stale");
      if(row.acknowledged_at!==null)return false;
      const at=new Date().toISOString();if(!this.acknowledge(id,by,at))throw Error("stale");
      if(!current()||requestContextDigest(this.requestContextLegacyAcknowledgementRow(id))!==requestContextDigest({...row,acknowledged_at:at,acknowledged_by:by}))throw Error("stale");
      return true;
    })();
  }

  /** M-3963: a group of exact images acknowledged in one transaction; any changed or settled row refuses them all. */
  acknowledgeRequestContextLegacyDeliveries(rows:ReadonlyArray<readonly [id:string,imageSha256:string]>,by:string,current:()=>boolean):number {
    return this.db.transaction(()=>{
      if(!rows.length)throw Error("stale");
      let acknowledged=0;for(const [id,image] of rows)if(this.acknowledgeRequestContextLegacyDelivery(id,image,by,current))acknowledged++;
      if(acknowledged!==rows.length)throw Error("stale");return acknowledged;
    })();
  }

  /** Rows addressed to `target` in any of `states` (indexed: target_instance, state). */
  countForTarget(target: string, states: readonly OutboxState[]): number {
    if (states.length === 0) return 0;
    const row = this.db.prepare(`
      SELECT COUNT(*) AS n FROM deliveries
      WHERE target_instance=? AND state IN (${states.map(() => "?").join(",")})
    `).get(target, ...states) as { n: number };
    return row.n;
  }

  nextRetryAt(): string | null {
    const row = this.db.prepare(`
      SELECT MIN(next_attempt_at) AS next_attempt_at FROM deliveries
      WHERE state='retry_wait' AND next_attempt_at IS NOT NULL
    `).get() as { next_attempt_at: string | null };
    return row.next_attempt_at;
  }

  /** Claim the earliest eligible target row; one caller owns each target lane. */
  claimNext(
    managerBootId: string,
    targetBootIdFor: (target: string) => string | null,
    blockedTargets: ReadonlySet<string>,
    eligible?: (delivery: OutboxDelivery) => boolean,
  ): ClaimedOutboxDelivery | undefined {
    return measureSyncWork("outbox.claimNext", () => this.claimNextSync(managerBootId, targetBootIdFor, blockedTargets, eligible));
  }
  private claimNextSync(managerBootId: string, targetBootIdFor: (target: string) => string | null, blockedTargets: ReadonlySet<string>, eligible?: (delivery: OutboxDelivery) => boolean): ClaimedOutboxDelivery | undefined {
    const gate = this.quiescence;
    if (gate?.armed()) {
      const held = this.db.prepare(`SELECT delivery_id, created_seq FROM deliveries WHERE state IN ('queued','retry_wait') ORDER BY created_seq`).all() as Array<{ delivery_id: string; created_seq: number }>;
      for (const row of held) gate.holdOutboxClaim(row.delivery_id, row.created_seq);
      return undefined;
    }
    const now = new Date().toISOString();
    // S-349: only each target lane's head is read (and only a head is ever parsed): the oldest waiting row per target,
    // through idx_delivery_target_state_seq, one row per state. A head that a newer tick of its own schedule replaces (#2815) is
    // cancelled first and the lane's next row becomes its head, so lanes are ordered by the heads that remain — the
    // order the whole-queue scan gave. A non-head row of an overtaken thread waits until it reaches the head.
    const lanes = this.db.prepare(`
      SELECT DISTINCT target_instance FROM deliveries INDEXED BY idx_delivery_state_target_seq
      WHERE state IN ('queued','retry_wait')
    `).all() as Array<{ target_instance: string }>;
    const headIn = this.db.prepare(`
      SELECT * FROM deliveries INDEXED BY idx_delivery_target_state_seq WHERE target_instance=? AND state=? ORDER BY created_seq LIMIT 1
    `);
    const headOf = (target: string): OutboxRow | undefined => {
      const queued = headIn.get(target, "queued") as OutboxRow | undefined;
      const waiting = headIn.get(target, "retry_wait") as OutboxRow | undefined;
      return !queued ? waiting : !waiting ? queued : queued.created_seq < waiting.created_seq ? queued : waiting;
    };
    const rows: OutboxRow[] = [];
    for (const { target_instance: target } of lanes) {
      let head = headOf(target);
      while (head && this.supersedeHead(head, now)) head = headOf(target);
      if (head) rows.push(head);
    }
    rows.sort((a, b) => a.created_seq - b.created_seq);
    // The oldest pending row owns its target lane even while it is in retry
    // backoff or the target is temporarily unavailable. Later rows must not
    // pass it merely because they happen to be eligible first.
    const reconciliationTargets = new Set((this.db.prepare(`
      SELECT DISTINCT target_instance FROM deliveries
      WHERE state='submission_started' AND reconciliation_pending=1
    `).all() as Array<{ target_instance: string }>).map(item => item.target_instance));
    const visitedTargets = new Set<string>();
    for (const row of rows) {
      if (visitedTargets.has(row.target_instance)) continue;
      visitedTargets.add(row.target_instance);
      if (blockedTargets.has(row.target_instance) || eligible && !eligible(mapRow(row))) continue;
      // A recovered submission owns only its target lane while its evidence is
      // classified; independent targets can keep dispatching.
      if (reconciliationTargets.has(row.target_instance)) continue;
      if (row.state === "retry_wait" && row.next_attempt_at && row.next_attempt_at > now) continue;
      const targetBootId = targetBootIdFor(row.target_instance);
      if (!targetBootId) continue;
      const claimedAt = new Date().toISOString();
      const result = this.db.prepare(`
        UPDATE deliveries
        SET state='delivering', target_daemon_boot_id=?, manager_boot_id=?,
            attempt_no=attempt_no+1, updated_at=?, last_error=NULL,next_attempt_at=NULL
        WHERE delivery_id=? AND state IN ('queued','retry_wait')
      `).run(targetBootId, managerBootId, claimedAt, row.delivery_id);
      if (result.changes !== 1) continue;
      const claimed = this.get(row.delivery_id);
      if (claimed) return { ...claimed, targetDaemonBootId: targetBootId };
    }
    return undefined;
  }

  /**
   * Hand-back claims one referenced row and no other (M-3770 §2.6). The update is conditional, so a second claim
   * does not land. A retry still inside its backoff is `ineligible` and is left queued.
   */
  claimExact(deliveryId: string, managerBootId: string, targetBootId: string, now = new Date().toISOString()): "claimed" | "ineligible" | "missing" | "settled" {
    const row = this.get(deliveryId);
    if (!row) return "missing";
    if (row.state !== "queued" && row.state !== "retry_wait") return "settled";
    if (row.state === "retry_wait" && row.nextAttemptAt && row.nextAttemptAt > now) return "ineligible";
    const result = this.db.prepare(`
      UPDATE deliveries
      SET state='delivering', target_daemon_boot_id=?, manager_boot_id=?,
          attempt_no=attempt_no+1, updated_at=?, last_error=NULL, next_attempt_at=NULL
      WHERE delivery_id=? AND state IN ('queued','retry_wait')
    `).run(targetBootId, managerBootId, now, deliveryId);
    return result.changes === 1 ? "claimed" : "settled";
  }

  /**
   * #2815: a silent schedule's ticks are one thread per schedule. Each tick is a `raw_paste` with its own correlation id
   * (`schedule:<id>:<run>`), so ticks queued while the target was stuck were all pasted back to back once it was free;
   * a newer tick of the same schedule replaces the older ones that never began (a row with any attempt other than an
   * aborted one keeps its place). The dropped row is `cancelled`, its reason naming the newer delivery, and stays readable.
   *
   * M-4561 (user decision 12-15): agents' messages (fleet_inbound, steer) are never replaced here. A newer message from
   * the same sender to the same target on the same correlation_id queues behind the older one and both are delivered,
   * in order — #2785 (b) used to cancel the older one, which also made the steer "queued behind it" notice untrue.
   */
  private supersedeHead(row: OutboxRow, now: string): boolean {
    const scheduleOf = (item: OutboxRow) => item.kind === "raw_paste" && item.correlation_id
      ? /^schedule:([^:]+):/.exec(item.correlation_id)?.[1] : undefined;
    const keyOf = (item: OutboxRow) => {
      const schedule = scheduleOf(item);
      return schedule ? `schedule\u0000${item.source_instance}\u0000${item.target_instance}\u0000${schedule}` : null;
    };
    const key = keyOf(row);
    if (!key) return false;
    // S-349: the newest waiting row of this one schedule (a thread lives in one target lane), read through the
    // correlation index: one schedule's `schedule:<id>:` range.
    const schedule = scheduleOf(row)!;
    const thread = this.db.prepare(`SELECT * FROM deliveries WHERE correlation_id>=? AND correlation_id<? AND target_instance=? AND state IN ('queued','retry_wait')
          ORDER BY created_seq DESC`).all(`schedule:${schedule}:`, `schedule:${schedule};`, row.target_instance) as OutboxRow[];
    const members = thread.filter(item => keyOf(item) === key);
    const newest = members[0];
    if (!newest || newest.delivery_id === row.delivery_id) return false;
    // The whole thread is settled in one pass, as the whole-queue scan did: a long overtaken thread (a stuck schedule's
    // ticks) is read once, not once per head.
    const begun = this.db.prepare("SELECT 1 FROM delivery_attempts WHERE delivery_id=? AND state<>'aborted' LIMIT 1");
    const cancel = this.db.prepare(`UPDATE deliveries SET state='cancelled',finished_at=?,updated_at=?,last_error=?,next_attempt_at=NULL
      WHERE delivery_id=? AND state IN ('queued','retry_wait')`);
    const newestRequiresReply = rowRequiresReply(newest);
    const done = this.db.transaction(() => {
      const out: string[] = [];
      for (const item of members.slice(1).reverse()) {   // oldest first, as before
        if (begun.get(item.delivery_id)) continue;
        if (!newestRequiresReply && rowRequiresReply(item)) continue;
        if (cancel.run(now, now, `superseded by ${newest.delivery_id}`, item.delivery_id).changes === 1) out.push(item.delivery_id);
      }
      return out;
    })();
    for (const deliveryId of done) this.emit("state", { deliveryId, state: "cancelled" });
    return done.includes(row.delivery_id);
  }

  /** Idempotent begin permit, committed immediately before the pane side effect. */
  begin(deliveryId: string, targetBootId: string, attemptNo: number, evidence?: DeliveryAttemptEvidence): "begun" | "duplicate" | "stale" {
    const now = new Date().toISOString();
    const runtimeTranscript = evidence?.runtimeTranscript == null ? null : JSON.stringify(runtimeAttemptReference(evidence.runtimeTranscript, evidence));
    const transaction = this.db.transaction((): { outcome: "begun" | "duplicate" | "stale"; failed: boolean; mismatch?: boolean } => {
      const row = this.db.prepare("SELECT * FROM deliveries WHERE delivery_id=?").get(deliveryId) as OutboxRow | undefined;
      if (!row || row.target_daemon_boot_id !== targetBootId || row.attempt_no !== attemptNo) {
        return { outcome: "stale", failed: false };
      }
      const existing = this.db.prepare(`
        SELECT state FROM delivery_attempts
        WHERE delivery_id=? AND target_daemon_boot_id=? AND attempt_no=?
      `).get(deliveryId, targetBootId, attemptNo) as { state: string } | undefined;
      if (existing) return { outcome: existing.state === "begun" ? "duplicate" : "stale", failed: false };
      if (row.state !== "delivering") return { outcome: "stale", failed: false };
      const started = this.db.prepare(`
        SELECT COUNT(*) AS count FROM delivery_attempts WHERE delivery_id=?
      `).get(deliveryId) as { count: number };
      // Only a digest on BOTH sides can disagree: a pre-#856 row or a caller
      // that could not hash is "unknown", never a mismatch.
      const mismatch = !!row.content_sha256 && !!evidence?.pastedContentSha256
        && row.content_sha256 !== evidence.pastedContentSha256;
      if (started.count >= DURABLE_DELIVERY_MAX_ATTEMPTS) {
        const update = this.db.prepare(`
          UPDATE deliveries SET state='failed',updated_at=?,finished_at=?,last_error='delivery submission attempt limit reached'
          WHERE delivery_id=? AND target_daemon_boot_id=? AND attempt_no=? AND state='delivering'
        `).run(now, now, deliveryId, targetBootId, attemptNo);
        if (update.changes !== 1) return { outcome: "stale", failed: false };
        this.insertFailureNotice(row, "failed", "delivery submission attempt limit reached", now);
        return { outcome: "stale", failed: true };
      }
      this.db.prepare(`
        INSERT INTO delivery_attempts(
          delivery_id,target_daemon_boot_id,attempt_no,state,begin_ack_at,
          backend,window_id,transcript_path,transcript_offset,transcript_session_id,submission_mode,
          backend_version,queue_resume_policy,pasted_content_sha256,pasted_bytes_sha256,content_digest_mismatch,runtime_transcript_json
        ) VALUES (?,?,?,'begun',?,?,?,?,?,?,?,?,?,?,?,?,?)
      `).run(
        deliveryId, targetBootId, attemptNo, now,
        evidence?.backend ?? null,
        evidence?.windowId ?? null,
        evidence?.transcriptPath ?? null,
        evidence?.transcriptOffset ?? null,
        evidence?.transcriptSessionId ?? null,
        evidence?.submissionMode ?? null,
        evidence?.backendVersion ?? null,
        evidence?.queueResumePolicy ?? null,
        evidence?.pastedContentSha256 ?? null,
        evidence?.pastedBytesSha256 ?? null,
        mismatch ? 1 : 0,
        runtimeTranscript,
      );
      this.db.prepare(`
        UPDATE deliveries SET state='submission_started', turn_settled_at=NULL, submitted_at=?, updated_at=?
        WHERE delivery_id=? AND state='delivering'
      `).run(now, now, deliveryId);
      return { outcome: "begun", failed: false, mismatch };
    });
    const result = transaction();
    if (result.mismatch) {
      this.emit("content_digest_mismatch", { deliveryId, targetBootId, attemptNo, targetInstance: this.get(deliveryId)?.targetInstance });
    }
    if (result.outcome === "begun") this.emit("state", { deliveryId, state: "submission_started" });
    else if (result.failed) this.emit("state", { deliveryId, state: "failed" });
    return result.outcome;
  }

  /** Write-ahead fence: commit before tmux is allowed to receive Enter. */
  markEnterStarted(deliveryId: string, targetBootId: string, attemptNo: number): boolean {
    const now = new Date().toISOString();
    const changed = this.db.prepare(`
      UPDATE delivery_attempts SET enter_started_at=COALESCE(enter_started_at,?)
      WHERE delivery_id=? AND target_daemon_boot_id=? AND attempt_no=? AND state='begun'
        AND EXISTS (
          SELECT 1 FROM deliveries WHERE delivery_id=? AND target_daemon_boot_id=?
            AND attempt_no=? AND state='submission_started'
        )
    `).run(now, deliveryId, targetBootId, attemptNo, deliveryId, targetBootId, attemptNo).changes;
    return changed === 1;
  }

  /** Safe only when the caller can prove no pane write occurred for this attempt. */
  abort(deliveryId: string, targetBootId: string, attemptNo: number, reason: string): boolean {
    const now = new Date().toISOString();
    const transaction = this.db.transaction(() => {
      const attempt = this.db.prepare(`
        SELECT state FROM delivery_attempts
        WHERE delivery_id=? AND target_daemon_boot_id=? AND attempt_no=?
      `).get(deliveryId, targetBootId, attemptNo) as { state: string } | undefined;
      if (attempt?.state === "aborted") return true;
      if (attempt?.state !== "begun") return false;
      const delivery = this.db.prepare(`
        SELECT state,target_daemon_boot_id,attempt_no FROM deliveries WHERE delivery_id=?
      `).get(deliveryId) as { state: string; target_daemon_boot_id: string | null; attempt_no: number } | undefined;
      if (delivery?.state !== "submission_started"
        || delivery.target_daemon_boot_id !== targetBootId
        || delivery.attempt_no !== attemptNo) return false;
      const updateAttempt = this.db.prepare(`
        UPDATE delivery_attempts SET state='aborted',abort_at=?,evidence=?
        WHERE delivery_id=? AND target_daemon_boot_id=? AND attempt_no=? AND state='begun'
      `).run(now, reason.slice(0, 300), deliveryId, targetBootId, attemptNo);
      if (updateAttempt.changes !== 1) return false;
      const updateDelivery = this.db.prepare(`
        UPDATE deliveries SET state='retry_wait',reconciliation_pending=0,updated_at=?,last_error=?,next_attempt_at=?
        WHERE delivery_id=? AND state='submission_started' AND target_daemon_boot_id=? AND attempt_no=?
      `).run(
        now,
        reason.slice(0, 300),
        new Date(Date.now() + DURABLE_DELIVERY_ABORT_BACKOFF_MS).toISOString(),
        deliveryId,
        targetBootId,
        attemptNo,
      );
      if (updateDelivery.changes !== 1) throw new Error("outbox abort lost its delivery fence");
      return true;
    });
    const changed = transaction();
    if (changed) this.emit("state", { deliveryId, state: "retry_wait" });
    return changed;
  }

  complete(
    deliveryId: string,
    targetBootId: string,
    attemptNo: number,
    outcome: "delivered" | "failed" | "uncertain",
    evidence?: string,
  ): boolean {
    const now = new Date().toISOString();
    const transaction = this.db.transaction(() => {
      const parent = this.db.prepare("SELECT * FROM deliveries WHERE delivery_id=?").get(deliveryId) as OutboxRow | undefined;
      const result = this.db.prepare(`
        UPDATE deliveries SET state=?,reconciliation_pending=0,updated_at=?,finished_at=?,last_error=?
        WHERE delivery_id=? AND target_daemon_boot_id=? AND attempt_no=? AND state='submission_started'
      `).run(outcome, now, now, outcome === "delivered" ? null : (evidence ?? outcome).slice(0, 300), deliveryId, targetBootId, attemptNo);
      if (result.changes !== 1) {
        const existing = this.db.prepare("SELECT state FROM deliveries WHERE delivery_id=?").get(deliveryId) as { state: string } | undefined;
        return { changed: false, accepted: existing?.state === outcome };
      }
      this.db.prepare(`
        UPDATE delivery_attempts SET state=?,finished_at=?,evidence=?
        WHERE delivery_id=? AND target_daemon_boot_id=? AND attempt_no=? AND state='begun'
      `).run(outcome, now, evidence?.slice(0, 300) ?? null, deliveryId, targetBootId, attemptNo);
      if (parent && (outcome === "failed" || outcome === "uncertain")) {
        this.insertFailureNotice(parent, outcome, evidence ?? outcome, now);
      }
      if (parent && outcome === "delivered") this.openReplyObligation(parent, now);
      return { changed: true, accepted: true };
    });
    const result = transaction();
    if (result.changed) this.emit("state", { deliveryId, state: outcome });
    return result.accepted;
  }

  /**
   * #1201: the CLI's own transcript shows this attempt's delivery consumed — its exact `[agend-delivery-id:<id>]`
   * marker in a user entry or a queued-command prompt, read by the late watcher. Positive evidence only: nothing calls
   * this on a miss, so it can never downgrade a row.
   *
   * - `delivered` → stays delivered, gains consumed_at/consumed_via (no state event: nothing about it changed).
   * - `uncertain` → `delivered`: last_error cleared, the attempt marked delivered, the reply obligation it never opened
   *   opened, and its failure notice cancelled — but only while that notice is still unsent (queued / retry_wait). One
   *   the pump already took is left alone: the protocol tells the sender to check delivery_status after an uncertain
   *   outcome, which now says delivered.
   * - anything else (failed, an attempt that is not this one) → `ignored`.
   *
   * Fenced like complete(): the row must still be on this boot's attempt.
   */
  /**
   * M-4293: this instance's CLI took the delivery but its sign-in had ended, so nothing was done with it, and it could
   * not be sent again within the age limit: delivered → failed, with the sender's notice. Only this target's own
   * delivered row moves; any other state (already failed, cancelled, another target) is left as it is.
   */
  markNotDelivered(deliveryId: string, targetInstance: string, reason: string, opts: { closeObligation?: boolean } = {}): boolean {
    const now = new Date().toISOString();
    const text = reason.slice(0, 300);
    const changed = this.db.transaction((): boolean => {
      const row = this.db.prepare("SELECT * FROM deliveries WHERE delivery_id=?").get(deliveryId) as OutboxRow | undefined;
      if (!row || row.target_instance !== targetInstance || row.state !== "delivered") return false;
      const moved = this.db.prepare(`
        UPDATE deliveries SET state='failed',updated_at=?,finished_at=?,last_error=?
        WHERE delivery_id=? AND target_instance=? AND state='delivered'
      `).run(now, now, text, deliveryId, targetInstance);
      if (moved.changes !== 1) return false;
      this.insertFailureNotice(row, "failed", text, now);
      // S-406 (M-4547 P2-2): a final "not delivered" ends this ask's open reply obligation in the same transaction, so no
      // reminder follows for a message the owner never got. A later delivered re-ask reopens the tuple as before.
      if (opts.closeObligation) this.db.prepare("UPDATE reply_obligations SET state='expired',expired_at=? WHERE request_delivery_id=? AND state='open'")
        .run(now, deliveryId);
      return true;
    })();
    if (changed) this.emit("state", { deliveryId, state: "failed" });
    return changed;
  }

  markConsumed(deliveryId: string, targetBootId: string, attemptNo: number, via: ConsumedVia, evidence: string): MarkConsumedResult {
    const now = new Date().toISOString();
    const transaction = this.db.transaction((): { result: MarkConsumedResult; cancelledNotice: string | null } => {
      const row = this.db.prepare("SELECT * FROM deliveries WHERE delivery_id=?").get(deliveryId) as (OutboxRow & { consumed_at?: string | null }) | undefined;
      if (!row || row.target_daemon_boot_id !== targetBootId || row.attempt_no !== attemptNo) return { result: "ignored", cancelledNotice: null };
      if (row.consumed_at) return { result: "already", cancelledNotice: null };
      if (row.state === "delivered") {
        const marked = this.db.prepare(`
          UPDATE deliveries SET consumed_at=?,consumed_via=?,updated_at=?
          WHERE delivery_id=? AND state='delivered' AND consumed_at IS NULL AND target_daemon_boot_id=? AND attempt_no=?
        `).run(now, via, now, deliveryId, targetBootId, attemptNo);
        return { result: marked.changes === 1 ? "marked" : "ignored", cancelledNotice: null };
      }
      if (row.state !== "uncertain") return { result: "ignored", cancelledNotice: null };
      const upgraded = this.db.prepare(`
        UPDATE deliveries SET state='delivered',last_error=NULL,consumed_at=?,consumed_via=?,updated_at=?
        WHERE delivery_id=? AND state='uncertain' AND target_daemon_boot_id=? AND attempt_no=?
      `).run(now, via, now, deliveryId, targetBootId, attemptNo);
      if (upgraded.changes !== 1) return { result: "ignored", cancelledNotice: null };
      this.db.prepare(`
        UPDATE delivery_attempts SET state='delivered',evidence=substr(COALESCE(evidence || '; ', '') || ?, 1, 300)
        WHERE delivery_id=? AND target_daemon_boot_id=? AND attempt_no=? AND state='uncertain'
      `).run(evidence, deliveryId, targetBootId, attemptNo);
      this.openReplyObligation(row, now);
      // Withdraw the notice only while nobody has taken it: a conditional UPDATE on its pending state, so it is never
      // both sent and cancelled — whichever of the pump's claim and this lands first wins, in one statement each.
      const notice = this.db.prepare("SELECT notice_delivery_id FROM failure_notices WHERE parent_delivery_id=?").get(deliveryId) as { notice_delivery_id: string } | undefined;
      let cancelledNotice: string | null = null;
      if (notice) {
        const cancelled = this.db.prepare(`
          UPDATE deliveries SET state='cancelled',updated_at=?,finished_at=?,last_error=?
          WHERE delivery_id=? AND state IN ('queued','retry_wait')
        `).run(now, now, "withdrawn: the parent delivery was proven consumed", notice.notice_delivery_id);
        if (cancelled.changes === 1) cancelledNotice = notice.notice_delivery_id;
      }
      return { result: "upgraded", cancelledNotice };
    });
    const { result, cancelledNotice } = transaction();
    // #1918: the ordinary consumed mark changes no state, so it has an event of its own (the org canvas fades the line).
    if (result === "marked") this.emit("consumed", { deliveryId });
    if (result === "upgraded") {
      this.emit("state", { deliveryId, state: "delivered" });
      if (cancelledNotice) this.emit("state", { deliveryId: cancelledNotice, state: "cancelled" });
      // #1918 review (P3): the upgrade from uncertain writes consumed_at too: it is a consumed mark, after its state.
      this.emit("consumed", { deliveryId });
    }
    return result;
  }

  /** Transient pre-submit failure: state is retryable and the same row keeps its FIFO position. */
  retryBeforeBegin(deliveryId: string, targetBootId: string, attemptNo: number, reason: string, delayMs = 30_000): boolean {
    const now = new Date().toISOString();
    const next = new Date(Date.now() + Math.max(0, delayMs)).toISOString();
    const transaction = this.db.transaction(() => {
      const row = this.db.prepare("SELECT * FROM deliveries WHERE delivery_id=?").get(deliveryId) as OutboxRow | undefined;
      if (!row || row.target_daemon_boot_id !== targetBootId || row.attempt_no !== attemptNo || row.state !== "delivering") {
        return undefined;
      }
      const ageMs = Date.now() - Date.parse(row.created_at);
      // Readiness and idle deferrals occur before begin and do not consume the
      // submission-attempt budget. The age limit remains the visible bound for
      // work that never reaches a pane-side-effect attempt.
      // A local continuation held before any input remains deferred across a crash
      // loop or a persistent draft. Ordinary deliveries retain their existing TTL.
      const exhausted = row.kind !== WORKING_RECOVERY_KIND && ageMs >= maxAgeForKind(row.kind, DURABLE_DELIVERY_MAX_AGE_MS);
      const outcome = exhausted ? "failed" : "retry_wait";
      const update = this.db.prepare(`
        UPDATE deliveries SET state=?,updated_at=?,finished_at=?,last_error=?,next_attempt_at=?
        WHERE delivery_id=? AND target_daemon_boot_id=? AND attempt_no=? AND state='delivering'
      `).run(outcome, now, exhausted ? now : null, reason.slice(0, 300), exhausted ? null : next,
        deliveryId, targetBootId, attemptNo);
      if (update.changes !== 1) return undefined;
      if (exhausted) this.insertFailureNotice(row, "failed", `${reason}; delivery age limit reached`, now);
      return outcome;
    });
    const outcome = transaction();
    if (outcome) this.emit("state", { deliveryId, state: outcome });
    return outcome !== undefined;
  }

  failBeforeBegin(deliveryId: string, reason: string): boolean {
    const now = new Date().toISOString();
    const transaction = this.db.transaction(() => {
      const row = this.db.prepare("SELECT * FROM deliveries WHERE delivery_id=?").get(deliveryId) as OutboxRow | undefined;
      if (!row) return false;
      const changed = this.db.prepare(`
        UPDATE deliveries SET state='failed',updated_at=?,finished_at=?,last_error=?,next_attempt_at=NULL
        WHERE delivery_id=? AND state IN ('queued','delivering','retry_wait')
      `).run(now, now, reason.slice(0, 300), deliveryId).changes === 1;
      if (changed) this.insertFailureNotice(row, "failed", reason, now);
      return changed;
    });
    const changed = transaction();
    if (changed) this.emit("state", { deliveryId, state: "failed" });
    return changed;
  }

  /** Bound both unavailable rows and unresolved reconciliation without stealing a live lease. */
  expireStale(
    nowMs = Date.now(),
    maxAgeMs = DURABLE_DELIVERY_MAX_AGE_MS,
    /** Phase 2b: a target-specific reason (e.g. "target could not be woken: …") for its expired rows. */
    reasonFor?: (target: string) => string | undefined,
  ): number {
    const cutoff = new Date(nowMs - maxAgeMs).toISOString();
    const now = new Date(nowMs).toISOString();
    const transaction = this.db.transaction(() => {
      const stale = this.db.prepare(`
        SELECT * FROM deliveries
        WHERE state IN ('queued','retry_wait') AND created_at<=?
        ORDER BY created_seq
      `).all(cutoff) as OutboxRow[];
      const update = this.db.prepare(`
        UPDATE deliveries SET state='failed',updated_at=?,finished_at=?,last_error=?,next_attempt_at=NULL
        WHERE delivery_id=? AND state IN ('queued','retry_wait')
      `);
      let changed = 0;
      let uncertain = 0;
      for (const row of stale) {
        if (row.kind === WORKING_RECOVERY_KIND) continue;
        // A kind with a longer life is only stale once that has passed too.
        if (Date.parse(row.created_at) > nowMs - maxAgeForKind(row.kind, maxAgeMs)) continue;
        const specific = reasonFor?.(row.target_instance);
        const reason = specific
          ? `delivery TTL expired: ${specific}`.slice(0, 300)
          : "delivery TTL expired before target became available";
        if (update.run(now, now, reason, row.delivery_id).changes !== 1) continue;
        this.insertFailureNotice(row, "failed", reason, now);
        changed++;
      }
      const unresolved = this.db.prepare(`
        SELECT * FROM deliveries
        WHERE state='submission_started' AND reconciliation_pending=1 AND created_at<=?
        ORDER BY created_seq
      `).all(cutoff) as OutboxRow[];
      const markUncertain = this.db.prepare(`
        UPDATE deliveries SET state='uncertain',reconciliation_pending=0,updated_at=?,finished_at=?,
          last_error='reconciliation TTL expired without sufficient evidence'
        WHERE delivery_id=? AND state='submission_started' AND reconciliation_pending=1
      `);
      for (const row of unresolved) {
        if (markUncertain.run(now, now, row.delivery_id).changes !== 1) continue;
        this.db.prepare(`
          UPDATE delivery_attempts SET state='uncertain',finished_at=?,evidence='reconciliation TTL expired without sufficient evidence'
          WHERE delivery_id=? AND target_daemon_boot_id=? AND attempt_no=? AND state='begun'
        `).run(now, row.delivery_id, row.target_daemon_boot_id, row.attempt_no);
        this.insertFailureNotice(row, "uncertain", "reconciliation TTL expired without sufficient evidence", now);
        changed++;
        uncertain++;
      }
      return { changed, uncertain };
    });
    const result = transaction();
    if (result.changed) this.emit("expired", { count: result.changed, uncertain: result.uncertain });
    return result.changed;
  }

  /** Next queued/retry expiry for bounded maintenance scheduling. */
  nextExpiryAt(): string | null {
    const oldest = (systemNotices: boolean) => (this.db.prepare(`
      SELECT MIN(created_at) AS created_at FROM deliveries
      WHERE (state IN ('queued','retry_wait') AND kind<>? AND (kind=?) = ?) OR (? = 0 AND state='submission_started' AND reconciliation_pending=1)
    `).get(WORKING_RECOVERY_KIND, SYSTEM_NOTICE_KIND, systemNotices ? 1 : 0, systemNotices ? 1 : 0) as { created_at: string | null }).created_at;
    const expiries = [
      [oldest(false), DURABLE_DELIVERY_MAX_AGE_MS],
      [oldest(true), maxAgeForKind(SYSTEM_NOTICE_KIND, DURABLE_DELIVERY_MAX_AGE_MS)],
    ].filter((e): e is [string, number] => e[0] !== null).map(([at, age]) => Date.parse(at) + age);
    return expiries.length ? new Date(Math.min(...expiries)).toISOString() : null;
  }

  markResponseDelivered(sourceInstance: string, operationId: string): number {
    const now = new Date().toISOString();
    return this.db.prepare(`
      UPDATE deliveries SET response_delivered_at=?,updated_at=?
      WHERE source_instance=? AND operation_id=? AND response_delivered_at IS NULL
    `).run(now, now, sourceInstance, operationId).changes;
  }

  /** Old process leases are recoverable; an old submission attempt needs evidence reconciliation. */
  recoverForBoot(managerBootId: string): { queued: number; reconciliationPending: number } {
    const now = new Date().toISOString();
    const transaction = this.db.transaction(() => {
      this.requireInstalledRecoveryFence();
      this.db.prepare("UPDATE human_delivery_receipts SET state='uncertain',updated_at=? WHERE state='queued' AND manager_boot_id<>?")
        .run(now, managerBootId);
      const queued = this.db.prepare(`
        UPDATE deliveries SET state='queued',manager_boot_id=NULL,target_daemon_boot_id=NULL,next_attempt_at=NULL,updated_at=?
        WHERE manager_boot_id IS NOT NULL AND manager_boot_id<>? AND state IN ('delivering','retry_wait')
      `).run(now, managerBootId).changes;
      // Keep the submission fence and target lane while bounded pane/transcript
      // evidence is captured. Never replay an in-flight row blindly.
      const reconciliationPending = this.db.prepare(`
        UPDATE deliveries SET reconciliation_pending=1,updated_at=?,last_error='process restarted during submission; reconciliation required'
        WHERE manager_boot_id IS NOT NULL AND manager_boot_id<>? AND state='submission_started'
      `).run(now, managerBootId).changes;
      this.requireInstalledRecoveryFence();
      return { queued, reconciliationPending };
    });
    return transaction();
  }

  recoverTargetGeneration(targetInstance: string, currentTargetBootId: string): { queued: number; reconciliationPending: number } {
    const now = new Date().toISOString();
    const transaction = this.db.transaction(() => {
      const queued = this.db.prepare(`
        UPDATE deliveries SET state='queued',manager_boot_id=NULL,target_daemon_boot_id=NULL,next_attempt_at=NULL,updated_at=?
        WHERE target_instance=? AND target_daemon_boot_id IS NOT NULL AND target_daemon_boot_id<>?
          AND state IN ('delivering','retry_wait')
      `).run(now, targetInstance, currentTargetBootId).changes;
      const reconciliationPending = this.db.prepare(`
        UPDATE deliveries SET reconciliation_pending=1,updated_at=?,last_error='target daemon generation changed during submission; reconciliation required'
        WHERE target_instance=? AND target_daemon_boot_id IS NOT NULL AND target_daemon_boot_id<>?
          AND state='submission_started'
      `).run(now, targetInstance, currentTargetBootId).changes;
      return { queued, reconciliationPending };
    });
    const result = transaction();
    if (result.queued + result.reconciliationPending > 0) this.emit("generation_recovered", { targetInstance, ...result });
    return result;
  }

  /** Fence in-flight writes before an in-process target stop begins. */
  markTargetReconciliationPending(targetInstance: string, targetBootId: string): number {
    const now = new Date().toISOString();
    return this.db.prepare(`
      UPDATE deliveries SET reconciliation_pending=1,updated_at=?,last_error='target daemon stopping; reconciliation required'
      WHERE target_instance=? AND target_daemon_boot_id=? AND state='submission_started'
    `).run(now, targetInstance, targetBootId).changes;
  }

  getReconciliationCandidates(targetInstance: string): DeliveryReconciliationCandidate[] {
    const rows = this.db.prepare(`
      SELECT d.*, a.target_daemon_boot_id AS attempt_target_boot_id,
        a.attempt_no AS attempt_attempt_no, a.backend AS attempt_backend,
        a.window_id AS attempt_window_id, a.transcript_path AS attempt_transcript_path,
        a.transcript_offset AS attempt_transcript_offset,
        a.transcript_session_id AS attempt_transcript_session_id,
        a.runtime_transcript_json AS attempt_runtime_transcript_json,
        a.submission_mode AS attempt_submission_mode, a.backend_version AS attempt_backend_version,
        a.queue_resume_policy AS attempt_queue_resume_policy,
        a.enter_started_at AS attempt_enter_started_at
      FROM deliveries d JOIN delivery_attempts a ON a.delivery_id=d.delivery_id
        AND a.attempt_no=d.attempt_no AND a.target_daemon_boot_id=d.target_daemon_boot_id
      WHERE d.target_instance=? AND d.state='submission_started' AND d.reconciliation_pending=1
      ORDER BY d.created_seq
    `).all(targetInstance) as Array<OutboxRow & {
      attempt_target_boot_id: string; attempt_attempt_no: number; attempt_backend: string | null;
      attempt_window_id: string | null; attempt_transcript_path: string | null;
      attempt_transcript_offset: number | null; attempt_transcript_session_id: string | null;
      attempt_runtime_transcript_json: string | null;
      attempt_submission_mode: DurableSubmissionMode | null; attempt_backend_version: string | null;
      attempt_queue_resume_policy: QueueResumePolicy | null; attempt_enter_started_at: string | null;
    }>;
    return rows.map(row => ({
      ...mapRow(row),
      attempt: {
        targetDaemonBootId: row.attempt_target_boot_id,
        attemptNo: row.attempt_attempt_no,
        backend: row.attempt_backend,
        backendVersion: row.attempt_backend_version,
        windowId: row.attempt_window_id,
        // Even a corrupt native reference must not be interpreted as coordinator-local filesystem evidence.
        transcriptPath: row.attempt_runtime_transcript_json == null ? row.attempt_transcript_path : null,
        transcriptOffset: row.attempt_transcript_offset,
        transcriptSessionId: row.attempt_transcript_session_id,
        ...readRuntimeAttemptReference(row.attempt_runtime_transcript_json, {
          backend: row.attempt_backend, windowId: row.attempt_window_id, transcriptPath: row.attempt_transcript_path,
          transcriptOffset: row.attempt_transcript_offset, transcriptSessionId: row.attempt_transcript_session_id,
        }),
        submissionMode: row.attempt_submission_mode,
        queueResumePolicy: row.attempt_queue_resume_policy,
        enterStartedAt: row.attempt_enter_started_at,
      },
    }));
  }

  /** Atomically settle one old attempt using only its boot/attempt fence. */
  reconcileAttempt(
    deliveryId: string,
    targetBootId: string,
    attemptNo: number,
    outcome: "delivered" | "retry_wait" | "uncertain",
    evidence: string,
  ): boolean {
    const now = new Date().toISOString();
    const transaction = this.db.transaction(() => {
      const parent = this.db.prepare("SELECT * FROM deliveries WHERE delivery_id=?").get(deliveryId) as OutboxRow | undefined;
      if (!parent || parent.state !== "submission_started" || parent.target_daemon_boot_id !== targetBootId
        || parent.attempt_no !== attemptNo || parent.reconciliation_pending !== 1) return false;
      const terminal = outcome !== "retry_wait";
      const changed = this.db.prepare(`
        UPDATE deliveries SET state=?,reconciliation_pending=0,manager_boot_id=?,
          target_daemon_boot_id=?,updated_at=?,finished_at=?,last_error=?,next_attempt_at=?
        WHERE delivery_id=? AND state='submission_started' AND reconciliation_pending=1
          AND target_daemon_boot_id=? AND attempt_no=?
      `).run(
        outcome,
        outcome === "retry_wait" ? null : parent.manager_boot_id,
        outcome === "retry_wait" ? null : targetBootId,
        now,
        terminal ? now : null,
        outcome === "delivered" ? null : evidence.slice(0, 300),
        outcome === "retry_wait" ? new Date(Date.now() + DURABLE_DELIVERY_ABORT_BACKOFF_MS).toISOString() : null,
        deliveryId, targetBootId, attemptNo,
      ).changes;
      if (changed !== 1) return false;
      const attemptState = outcome === "retry_wait" ? "aborted" : outcome;
      this.db.prepare(`
        UPDATE delivery_attempts SET state=?,abort_at=?,finished_at=?,evidence=?
        WHERE delivery_id=? AND target_daemon_boot_id=? AND attempt_no=? AND state='begun'
      `).run(attemptState, outcome === "retry_wait" ? now : null, terminal ? now : null,
        evidence.slice(0, 300), deliveryId, targetBootId, attemptNo);
      if (outcome === "uncertain") this.insertFailureNotice(parent, "uncertain", evidence, now);
      if (outcome === "delivered") this.openReplyObligation(parent, now);
      return true;
    });
    const changed = transaction();
    if (changed) this.emit("state", { deliveryId, state: outcome });
    return changed;
  }

  close(): void {
    this.db.close();
  }

  /** False once the database connection is closed: callers on timers check it before reading. */
  get isOpen(): boolean {
    return this.db.open;
  }

  /**
   * #1335: Prune terminal deliveries (delivered/failed) older than `days`.
   * `uncertain` and all non-terminal states are NEVER pruned.
   * Deliveries with still-open reply obligations are skipped — pruning the
   * parent while its obligation is open would orphan it, preventing the normal
   * close path from collecting the answered row on the next prune.
   * Deletes in chunks of 500 rows; yields between chunks via `setImmediate`
   * so the event loop stays live. Durations use `performance.now`.
   * Records (delivery_id, source_instance, target_instance) in `pruned_ids` so
   * `delivery_status` can return "expired" for a pruned row — but only to the
   * original source or target (ownership check, #1340 P2 🔒).
   */
  private pruneDeliveryRows(rows: Array<{ delivery_id: string; source_instance: string; target_instance: string }>, now: string): void {
    const ids = rows.map(row => row.delivery_id); if (!ids.length) return;
    const placeholders = ids.map(() => "?").join(",");
        // Record (delivery_id, source, target) so delivery_status can return
        // "expired" to the row's own source/target (ownership-gated).
        const insertPruned = this.db.prepare(
          "INSERT OR IGNORE INTO pruned_ids(delivery_id, source_instance, target_instance, pruned_at) VALUES (?, ?, ?, ?)",
        );
        for (const row of rows) insertPruned.run(row.delivery_id, row.source_instance, row.target_instance, now);

        // Delete child rows first.
        this.db.prepare(`DELETE FROM delivery_attempts WHERE delivery_id IN (${placeholders})`).run(...ids);
        // Only closed reply_obligations (answered/expired): open ones were excluded above.
        if (hasTable(this.db, "reply_obligations")) {
          this.db.prepare(`
            DELETE FROM reply_obligations
            WHERE request_delivery_id IN (${placeholders}) AND state IN ('answered','expired')
          `).run(...ids);
        }
        this.db.prepare(`DELETE FROM outcome_notices WHERE notice_delivery_id IN (${placeholders})`).run(...ids);
        this.db.prepare(`DELETE FROM failure_notices WHERE parent_delivery_id IN (${placeholders}) OR notice_delivery_id IN (${placeholders})`).run(...ids, ...ids);
        this.db.prepare(`DELETE FROM delivery_forward_edges WHERE reference_kind='delivery' AND reference_id IN (${placeholders})`).run(...ids);
        this.db.prepare(`DELETE FROM deliveries WHERE delivery_id IN (${placeholders})`).run(...ids);
  }

  /** Bounded collection candidates only; F's current proof and E's transaction decide retirement. */
  requestContextRetirementCandidates():Array<{root:string;epoch:string|null}> {
    if(!hasTable(this.db,"request_context_operations_v1"))return [];
    const cutoff=new Date(Date.now()-30*24*60*60_000).toISOString(),fenced=hasTable(this.db,"request_context_drain_v1");
    return this.db.prepare(`SELECT json_extract(c.context_json,'$.ref.rootContextId') root,${fenced?"f.epoch":"NULL"} epoch
      FROM request_contexts_v1 c JOIN request_context_operations_v1 o ON o.context_id=c.context_id JOIN deliveries d ON d.delivery_id=o.delivery_id
      ${fenced?"LEFT JOIN request_context_drain_v1 f ON f.root_id=json_extract(c.context_json,'$.ref.rootContextId')":""}
      GROUP BY root HAVING COUNT(*)>0 AND MAX(CASE WHEN d.state NOT IN ('delivered','failed','cancelled') OR julianday(COALESCE(d.finished_at,d.updated_at)) IS NULL OR COALESCE(d.finished_at,d.updated_at)>=? THEN 1 ELSE 0 END)=0
      ORDER BY MAX(COALESCE(d.finished_at,d.updated_at)),root LIMIT 64`).all(cutoff)as Array<{root:string;epoch:string|null}>;
  }

  /** Dormant lifecycle port: only drained, terminal roots older than 30 days may retire atomically. */
  private retireRequestContextRoot(root: string, retired: () => boolean): number {
    if (this.requestContextDispatchVersion !== 1 || assertRequestContextCompatibility(this.db, 1) !== "active") throw Error("request-context dispatcher is not ready");
    return this.db.transaction(() => {
      const store = new RequestContextStore(this.db), context = store.context(root);
      if (!context || context.ref.rootContextId !== root || context.ref.parentContextId || !retired()) throw Error("request-context root is not drained");
      const ids = (this.db.prepare("SELECT context_id FROM request_contexts_v1 WHERE json_extract(context_json,'$.ref.rootContextId')=?").all(root) as Array<{context_id:string}>).map(row=>row.context_id);
      const slots = "SELECT context_id FROM request_contexts_v1 WHERE json_extract(context_json,'$.ref.rootContextId')=?", cutoff = new Date(Date.now()-30*24*60*60_000).toISOString();
      const rows = this.db.prepare(`SELECT d.delivery_id,d.source_instance,d.target_instance,d.state,COALESCE(d.finished_at,d.updated_at) AS at
        FROM deliveries d JOIN request_context_operations_v1 o ON o.delivery_id=d.delivery_id WHERE o.context_id IN (${slots})`).all(root) as Array<{delivery_id:string;source_instance:string;target_instance:string;state:string;at:string}>;
      if (rows.some(row=>!["delivered","failed","cancelled"].includes(row.state)||!Number.isFinite(Date.parse(row.at))||Date.parse(row.at)>=Date.parse(cutoff))) throw Error("request-context root retention not elapsed");
      if (this.db.prepare(`SELECT 1 FROM reply_obligations WHERE state='open' AND request_delivery_id IN (SELECT delivery_id FROM request_context_operations_v1 WHERE context_id IN (${slots})) LIMIT 1`).get(root)) throw Error("request-context root has open reply");
      if(requestHumanInputBlockers(this.db,root).length)throw Error("request-context root has accepted human input");
      if (hasTable(this.db,"request_context_recovery_v1") && this.db.prepare(`SELECT 1 FROM request_context_recovery_v1 WHERE json_extract(pointer_json,'$.contextId') IN (${slots}) LIMIT 1`).get(root)) throw Error("request-context root has recovery reference");
      if (hasTable(this.db,"request_context_contacts_v1")) {
        const tickets = this.db.prepare("SELECT t.id,t.ticket_json FROM contact_auth_tickets t JOIN request_context_contacts_v1 c ON c.ticket_id=t.id WHERE c.root_id=?").all(root) as Array<{id:string;ticket_json:string}>;
        const resolved=tickets.map(row=>this.contactAuthorizations.get(row.id));
        if (resolved.some(t=>{if(!t)return true;const at=Date.parse(t.decidedAt??t.expiresAt??t.createdAt);return !['approved','delivered','declined','expired'].includes(t.state)||!Number.isFinite(at)||at>=Date.parse(cutoff);})) throw Error("request-context root has retained ticket");
        for (const ticket of tickets) {
          this.db.prepare("DELETE FROM contact_auth_outcome_notices WHERE ticket_id=?").run(ticket.id);
          this.db.prepare("DELETE FROM contact_auth_approval_notices WHERE ticket_id=?").run(ticket.id);
        }
        this.db.prepare("DELETE FROM request_context_contacts_v1 WHERE root_id=?").run(root);
        for (const ticket of tickets) this.db.prepare("DELETE FROM contact_auth_tickets WHERE id=?").run(ticket.id);
      }
      if(hasTable(this.db,"request_context_human_inputs_v1"))this.db.prepare("DELETE FROM request_context_human_inputs_v1 WHERE root_id=? OR json_extract(image_json,'$.steer.rootContextId')=?").run(root,root);
      if(hasTable(this.db,REQUEST_CONTEXT_RETURNS_TABLE)){
        this.requestContextReturns.closeNonDelivery(root);
        if(requestContextReturnBlockers(this.db,root).length)throw Error("request-context root has expected return");
        this.db.prepare(`DELETE FROM ${REQUEST_CONTEXT_RETURNS_TABLE} WHERE root_context_id=?`).run(root);
      }
      this.db.prepare(`DELETE FROM request_context_operations_v1 WHERE context_id IN (${slots})`).run(root);
      this.pruneDeliveryRows(rows,new Date().toISOString());
      // Single-parent contexts are deleted leaves first; no dependent recovery/ledger/work may remain.
      for (let left=ids.length;left>0;) {
        const changed=this.db.prepare(`DELETE FROM request_contexts_v1 WHERE context_id IN (${slots}) AND context_id NOT IN (SELECT parent_id FROM request_contexts_v1 WHERE parent_id IS NOT NULL)`).run(root).changes;
        if (!changed) throw Error("request-context root has external descendant"); left-=changed;
      }
      if (!retired()) throw Error("request-context root retirement changed");
      return rows.length;
    })();
  }

  async prune(days: number): Promise<{ pruned: number; durationMs: number }> {
    const { performance } = await import("node:perf_hooks");
    const t0 = performance.now();
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60_000).toISOString();
    const now = new Date().toISOString();
    // Prunable states: only terminal rows the retry logic will never revisit.
    // `cancelled`: a failure notice withdrawn because its parent was proven delivered (#1201) — terminal too.
    const PRUNABLE = "('delivered','failed','cancelled')";
    const CHUNK = 500;
    let total = 0;

    for (;;) {
      if (!this.db.open) break;
      // Fetch one chunk of prunable rows, skipping any that still have an open
      // reply obligation. A delivered request can have an open obligation if the
      // target has not yet replied (transport completion ≠ reply).
      const rows = this.db.prepare(`
        SELECT delivery_id, source_instance, target_instance
        FROM deliveries
        WHERE state IN ${PRUNABLE}
          AND COALESCE(finished_at, updated_at) < ?
          ${hasTable(this.db, "request_context_operations_v1") ? "AND delivery_id NOT IN (SELECT delivery_id FROM request_context_operations_v1)" : ""}
          AND (
            NOT EXISTS (SELECT 1 FROM reply_obligations WHERE request_delivery_id = delivery_id AND state = 'open')
          )
        ORDER BY created_seq
        LIMIT ${CHUNK}
      `).all(cutoff) as Array<{ delivery_id: string; source_instance: string; target_instance: string }>;

      if (rows.length === 0) break;

      this.db.transaction(() => {
        this.pruneDeliveryRows(rows, now);
      })();

      total += rows.length;
      if (rows.length < CHUNK) break;
      // Yield between chunks so the event loop can turn.
      await new Promise<void>(resolve => setImmediate(resolve));
    }

    // #2122: delivered-message counts are kept as long as the usage rollup (400 days), whatever `days` is.
    pruneMessageHours(this.db, Date.now() - 400 * 24 * 60 * 60_000);
    // #2348: the people seen in chat, the same 400 days since last seen.
    try { pruneSeenPeople(this.db, new Date(Date.now() - SEEN_PEOPLE_KEEP_DAYS * 24 * 60 * 60_000).toISOString()); } catch { /* next pass */ }
    try { pruneGuestTelegramInvites(this.db); } catch { /* next pass */ }
    // Human rows are evidence only: retention never schedules or retries them.
    for (;;) {
      if (!this.db.open) break;
      const protectedHuman=hasTable(this.db,"request_context_human_inputs_v1")?" AND NOT (state!='delivered' AND receipt_id IN (SELECT receipt_id FROM request_context_human_inputs_v1))":"";
      const rows = this.db.prepare("SELECT receipt_id FROM human_delivery_receipts WHERE updated_at<?"+protectedHuman+" LIMIT 500").all(cutoff) as Array<{ receipt_id: string }>;
      if (!rows.length) break;
      this.db.transaction(() => {
        for (const row of rows) {
          this.db.prepare("DELETE FROM delivery_forward_edges WHERE reference_kind='human' AND reference_id=?").run(row.receipt_id);
          this.db.prepare("DELETE FROM human_delivery_receipts WHERE receipt_id=?").run(row.receipt_id);
        }
      })();
      total += rows.length;
      if (rows.length < CHUNK) break;
      await new Promise<void>(resolve => setImmediate(resolve));
    }

    // Self-prune pruned_ids after 2× the retention window — chunked (Fix 4).
    if (this.db.open) {
      const oldCutoff = new Date(Date.now() - 2 * days * 24 * 60 * 60_000).toISOString();
      for (;;) {
        const r = this.db.prepare(`
          DELETE FROM pruned_ids WHERE delivery_id IN (
            SELECT delivery_id FROM pruned_ids WHERE pruned_at < ? LIMIT ${CHUNK}
          )
        `).run(oldCutoff);
        if (r.changes < CHUNK) break;
        await new Promise<void>(resolve => setImmediate(resolve));
      }
    }

    return { pruned: total, durationMs: performance.now() - t0 };
  }

  /**
   * #1335: True if this delivery_id was pruned by retention AND the caller is
   * the original source or target of that delivery (ownership gated, #1340 P2 🔒).
   * Returns false for a never-admitted id so "not found" stays accurate.
   */
  wasDeliveryIdPrunedForCaller(deliveryId: string, callerInstance: string): boolean {
    if (!this.db.open) return false;
    const row = this.db.prepare(
      "SELECT 1 FROM pruned_ids WHERE delivery_id = ? AND (source_instance = ? OR target_instance = ?)",
    ).get(deliveryId, callerInstance, callerInstance) as unknown;
    return row != null;
  }

  /** Must be called inside the same SQLite transaction as the terminal transition. */
  private insertFailureNotice(parent: OutboxRow, outcome: "failed" | "uncertain", reason: string, now: string): void {
    // post_restart_outcome_notice: no longer written (#2802), but a row from before may still be queued.
    if (parent.kind === "delivery_outcome_notice" || parent.kind === "post_restart_outcome_notice"
      || parent.kind === REPLY_OBLIGATION_NOTICE_KIND || parent.kind === SYSTEM_NOTICE_KIND || parent.kind === WORKING_RECOVERY_KIND
      // M-3770 §2.6: a held turn replayed after an abandon (update-quiescence's UPDATE_HANDBACK_COPY_KIND) has no sending
      // agent — its source isn't an instance — so a notice would be a row nobody drains. The person sees it in Needs you.
      || parent.kind === "update_handback_copy") return;
    // A self-scheduled silent heartbeat has no other sender to inform. Keep
    // its terminal state/evidence and fleet log without creating a new turn.
    if (parent.source_instance === parent.target_instance
      && isSilentScheduleDelivery({ kind: parent.kind, sourceKey: parent.source_key })) return;
    const noticeId = randomUUID();
    const operationId = `notice:${parent.operation_id}:${parent.delivery_id}`;
    // Keep raw phase/proof in last_error and attempt evidence; render a safe summary here.
    const payload = {
      type: "fleet_inbound",
      content: t(`delivery.outcome_${outcome}`, parent.target_instance, safeErrorSummary(reason, outcome) ?? "", parent.operation_id, parent.delivery_id),
      meta: {
        user: "AgEnD delivery outbox",
        user_id: "agend-system",
        message_id: `delivery-outcome-${parent.delivery_id}`,
        chat_id: "",
        thread_id: "",
        source: "delivery-outbox",
      },
    };
    const reserved = this.db.prepare(`
      INSERT OR IGNORE INTO failure_notices(parent_delivery_id,notice_delivery_id,created_at) VALUES (?,?,?)
    `).run(parent.delivery_id, noticeId, now);
    if (reserved.changes !== 1) return;
    this.db.prepare(`
      INSERT INTO deliveries (
        delivery_id,operation_id,source_key,source_instance,source_daemon_boot_id,
        target_instance,target_session,target_daemon_boot_id,kind,correlation_id,payload_json,state,
        attempt_no,created_seq,manager_boot_id,created_at,updated_at,accepted_at
      ) VALUES (?,?,?,?,?,?,NULL,NULL,'delivery_outcome_notice',?,?,'queued',0,
        (SELECT COALESCE(MAX(created_seq),0)+1 FROM deliveries),NULL,?,?,?)
    `).run(
      noticeId,
      operationId,
      `failure-notice:${parent.delivery_id}`,
      "agend-system",
      this.managerBootId,
      parent.source_instance,
      parent.correlation_id,
      JSON.stringify(payload),
      now,
      now,
      now,
    );
  }
}
