import { directReplyLine, type HubDirectReply } from "./direct-reply-model.js";
import { HubRecognizedAdmissions, matchesConnectedAccount, quotedAskerContent, recognitionHeader, type HubAccountRecognition } from "./member/account-recognition.js";
import { webReactionEmoji } from "../web-reactions.js";
import { ownerQuestionFinalText, type OwnerQuestionGate } from "./member/owner-question-decision.js";
import { isTestIdentity, TEST_AGENT_STOPPED, TEST_APPROVAL_EXPIRED, TEST_DECLINED, TEST_END_REASONS, TEST_NO_POLICY } from "./test-question-model.js";
import { HUB_ANY_FILE_CAPABILITY } from "./any-file-model.js";
import {requestHubQuestionMatches} from "../request-hub-output.js";
import {freezeHubRequestSnapshot,type HubRequestSnapshotV1} from "../request-hub-context.js";
import type { HubHeldCloseOutcome } from "./question-close-model.js";
import { HUB_QUESTION_CLOSE_CAPABILITY, questionCloseResultSchema } from "./question-close-model.js";
/**
 * Hub P1 representative agent (docs/design/hub-representative-agent.md): the member's only execution path. An admitted
 * Hub question goes to the existing fleet agent the owner published, through ordinary cross-instance delivery; the
 * agent answers with report_result on the Hub-issued correlation id. No sandbox, provider, view or per-asker session.
 *
 * The adapter is S1's journal outbox (the source row is written in the journal's own admission transaction) and the
 * driver after it: begin lease + input intent immediately before the IPC hand-off (FleetManager's beforeInput), delivery
 * evidence, the frozen answer under the exact release lease, and the receipts/answer frames back over the member link.
 * Never a resend: an interrupted or uncertain hand-off holds in Needs-you.
 */
import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { canonicalArguments, messageContentDigest, personKeyString, sha256 } from "./identity.js";
import { HubFileRefusal, type HubMemberFiles } from "./member/attachments.js";
import { questionContextDigest, type HubMemberJournal, type HubRestrictedOutbox } from "./member-journal.js";
import { answerSchema, questionSchema } from "./protocol.js";
import { CANNOT_ANSWER, FINISHED_WITHOUT_ANSWER, receiptForPeer, type HubEndReason } from "./receipt-reason.js";
import { buttonsDigest, prepareHubAnswerButtons } from "./buttons-model.js";
import { HubProtocolError, plain, validated } from "./validation.js";
import { SHARING_POLICY_WAIT_MS } from "./member/sharing-policy.js";
import type { HubAnswer, HubAuthorizationLease, HubAuthorizationRequest, HubQuestion, HubReceipt, HubServerFrame, HubMemberFrame } from "./types.js";
import type { HubLocalExposure, HubExecutionReadiness } from "./execution/service.js";
import type { HubExecutionAttentionInput } from "../needs-you.js";

/** M-4144: a question may be files alone; where only its words are shown (the owner's card, the reply reminder), say so. */
const questionWords = (q: { text: string; attachments?: readonly unknown[] }) =>
  q.text.trim() || (q.attachments?.length ? (q.attachments.length === 1 ? "[1 file]" : `[${q.attachments.length} files]`) : q.text);

/** The S3 agent tuple (one copy, S3c's): routing, readiness and the store can never disagree. */
export { HUB_AGENT_MODE as HUB_AGENT_PROVIDER, agentPolicyDigest, isAgentDescriptor as isAgentTuple } from "./member/agent-mode.js";
import { isAgentDescriptor as isAgentTuple } from "./member/agent-mode.js";
/** The reserved report_result target for Hub answers. Only a live Hub-issued correlation id from its agent matches. */
export { HUB_REPORT_TARGET, type HubReportOutcome } from "../hub-report-target.js";
import { HUB_ANSWER_HELD, HUB_ANSWER_SENDING, HUB_ANSWER_TURN_ENDED, HUB_ANSWER_USED, HUB_REPORT_TARGET, type HubReportExtras, type HubReportOutcome } from "../hub-report-target.js";
export const HUB_ANSWER_MAX = 128 * 1024;
const HELD_MAX = 256;
/** M-3632: waits before asking the Hub again after it could not answer before input; one more try each, then a hold. */
export const HUB_BEGIN_RETRY_MS: readonly number[] = [2_000, 10_000, 30_000];
/** M-3632: holds that may be tried again from Needs you: nothing reached the agent, so asking the Hub again is safe. */
const RETRYABLE_HOLDS: ReadonlySet<string> = new Set(["unavailable", "stale", "files-unavailable"]);
/**
 * M-3632: a refusal before input that asking again can change — the Hub (or its link) could not answer just now. A Hub
 * refusal that is a decision (revoked, denied, expired, not found, conflict, invalid) is not.
 */
function transientBeforeInput(err: unknown): boolean {
  const e = err as { code?: unknown; reasonCode?: unknown } | null;
  if (!e || typeof e !== "object") return false;
  if (e.code === "unavailable" || e.code === "stale") return true;            // no ready link / the link changed under it
  if (e.code === "denied") return e.reasonCode === "unavailable" || e.reasonCode === "backpressure";
  return e instanceof HubProtocolError && ["unavailable", "backpressure", "timeout"].includes(e.code);
}
class HubButtonRefusal extends Error {}

export function migrateHubRepresentative(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS hub_representative_questions(
      source TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE, message_id TEXT NOT NULL UNIQUE, digest TEXT NOT NULL,
      exposure_id TEXT NOT NULL, revision INTEGER NOT NULL, consent_id TEXT NOT NULL, agent TEXT NOT NULL, token TEXT NOT NULL,
      state TEXT NOT NULL, cid TEXT UNIQUE, answer TEXT, reason TEXT, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS hub_representative_consents(consent_id TEXT PRIMARY KEY, agent TEXT NOT NULL, token TEXT NOT NULL);`);
  if (!db.prepare("SELECT 1 FROM pragma_table_info('hub_representative_questions') WHERE name='admitted_at'").get())
    db.exec("ALTER TABLE hub_representative_questions ADD COLUMN admitted_at INTEGER");
}
export const HUB_REPRESENTATIVE_MIGRATION = Object.freeze({ component: "s5-representative", version: 2, up: migrateHubRepresentative });

type RepresentativeReport = { correlationId: string; caller: string; text: string; callerCurrent?: () => boolean; requestScope?:import("../request-hub-output.js").RequestHubOutputScope; extras?: HubReportExtras };
type State = "policy-wait" | "queued" | "dispatching" | "input" | "delivered" | "answering" | "answered" | "released" | "held";
interface Row {
  source: string; id: string; message_id: string; digest: string; exposure_id: string; revision: number; consent_id: string;
  agent: string; token: string; state: State; cid: string | null; answer: string | null; reason: string | null; at: number; admitted_at: number | null;
}
const LIVE: readonly State[] = ["policy-wait", "queued", "dispatching", "input", "delivered", "answering"];
/** A saved answer whose transmission or acknowledgement failed is held too (visible), never resent. */
const HOLDABLE: readonly State[] = [...LIVE, "answered"];

/** The member binding as createMemberBinding() hands it out (captured per call). */
export interface HubRepresentativeBinding {
  fleetId: string; owner: { realm: string; objectId: string }; linkEpoch: number; revocationVersion: number; current(): boolean;
}
export interface HubRepresentativeLink {
  linkEpoch: number; current(): boolean;
  /** The link's enabled optional features (attachments-v1 …); absent or empty: none. */
  readonly features?: ReadonlySet<string>;
  exchange(frame: HubMemberFrame, responseType: HubServerFrame["type"]): Promise<HubServerFrame>;
}
export interface HubRepresentativeDelivery {
  agent: string; correlationId: string; text: string;
  contactLimit?: boolean;
  /** Identity from the member dispatch journal, never from the question body. */
  ownerDecisionVersion?: number;
  sharingConsent?: Readonly<{ exposureId: string; consentId: string }>;
  /** #5946: the Hub's own test question: labelled as one, wherever a question is. */
  test?: true;
  /** Original question prefix for the existing reply guard reminder, never a routing proof. */
  replyQuestionBeginning?: string;
  /** G: immutable accepted identity only; never a live turn or permission. */
  acceptedHubRequest?: HubRequestSnapshotV1;
  /** M-3122: internal room-only generation; a daemon confirms the actual input independently of IPC acceptance. */
  roomContextGeneration?: string;
  /** Signed historical room author, not authority or an active-turn claim. */
  verifiedHubAsker?: import("./room-asker-identity-model.js").VerifiedHubAsker;
  roomAskerMessageId?: string;
  roomAskerDestination?: import("./room-asker-identity-model.js").RoomAskerDestination;
  /** Run by the fleet immediately before the IPC hand-off; false sends nothing. */
  beforeInput(): Promise<boolean>;
  /** Final owned input may run after IPC handoff; this is distinct from the pre-handoff dispatch fence. */
  inputCurrent?():boolean;
  /** The fleet's own fence through wake/idle/hand-off. */
  stillCurrent(): boolean;
}
export interface HubRepresentativeOptions {
  ownerGate?: OwnerQuestionGate;
  hubId?:string;
  db: Database.Database;
  journal: HubMemberJournal;
  binding(): HubRepresentativeBinding;
  /** The committed local mapping (null: none or withdrawn). */
  localExposure(id: string): HubLocalExposure | null;
  /** The agent's current lifecycle token (name generation, backend, folder…); null: not a deliverable agent now. */
  agentToken(agent: string): string | null;
  authorize(request: HubAuthorizationRequest): Promise<HubAuthorizationLease>;
  /** The member link, once a handshake completed on it (null: offline). */
  link(): HubRepresentativeLink | null;
  deliver(input: HubRepresentativeDelivery): Promise<boolean>;
  /** S-244: while an update barrier is up, a queued question stays queued. No begin lease and no input intent. */
  updateHeld?: () => boolean;
  sharingPolicyMissing?(exposureId: string): boolean;
  /** M-5468: as it is set up, this agent can take no Hub question (`deliver` always refuses it). */
  cannotAnswer?(agent: string): boolean;
  policyWait?(messageId: string, exposureId: string, consentId: string, admittedAt: number): void;
  endPolicyWait?(messageId: string): void;
  policyReleased?(messageId: string, exposureId: string): void;
  /** attachments-v1 files: into the agent's inbox for a question, out of the agent's own paths for an answer. */
  files?: HubMemberFiles;
  audit(event: { action: string; result: "completed" | "held" | "denied"; messageId?: string; exposureId?: string; reasonCode?: string }, db: Database.Database): void;
  attentionChanged(): void;
  log(level: "info" | "warn", message: string, meta?: Record<string, unknown>): void;
  now?: () => number;
  /** M-3632: the waits before asking the Hub again after it could not answer before input (default HUB_BEGIN_RETRY_MS). */
  beginRetryMs?: readonly number[];
  /** M-3594: the asker's display name the Hub sent with this question (asker-name-v1), if it is still in memory. */
  askerName?(messageId: string): string | undefined;
  /** M-5925: the message this question replies to (direct-reply-v1), if it is still in memory. */
  repliedTo?(messageId: string): HubDirectReply | undefined;
  directRooms?:import("./member/direct-rooms.js").HubDirectRooms;
  /** M-5946: the administrator's opt-in to account recognition as it stands now; null or unset: off, and no question says anything about it. */
  recognition?(): HubAccountRecognition | null;
  /** M-5925: which questions each agent really had. */
  received?: import("./member/direct-rooms.js").HubReceivedQuestions;
}

/** What the Hub says about 1:1 questions beside the journal, by message id. */
class HubQuestionMemory<T> {
  private readonly kept = new Map<string, T>();
  constructor(private readonly max: number) {}
  remember(messageId: string, value: T): void {
    this.kept.delete(messageId);
    while (this.kept.size >= this.max) this.kept.delete(this.kept.keys().next().value!);
    this.kept.set(messageId, value);
  }
  get(messageId: string): T | undefined { return this.kept.get(messageId); }
}
/** M-3594: the Hub's display names for 1:1 askers, by message id, in memory only (bounded; a restart forgets them and the
 * header falls back to the id alone). Never persisted: the journal keeps the question as older builds parse it. */
export class HubAskerNames extends HubQuestionMemory<string> { constructor(max = 1024) { super(max); } }
/** M-5925: the messages 1:1 questions reply to, kept the same way and for the same reason; a restart forgets them and the
 * agent gets the question alone. */
export class HubRepliedMessages extends HubQuestionMemory<HubDirectReply> { constructor(max = 256) { super(max); } }


export class HubRepresentativeExecution {
  private closed = false;
  private recovered = false;
  private readonly running = new Set<string>();
  private readonly recognized: HubRecognizedAdmissions | null;
  /** M-3632: automatic re-asks so far by row id, and the wait before the next (memory only; a restart starts over). */
  private readonly retries = new Map<string, { attempts: number; timer: NodeJS.Timeout | null }>();
  private receiptsTail: Promise<void> = Promise.resolve();
  constructor(private readonly options: HubRepresentativeOptions) { this.recognized = options.recognition ? new HubRecognizedAdmissions(options.db) : null; }

  private now(): number { return this.options.now?.() ?? Date.now(); }
  private row(where: "source" | "cid" | "message_id" | "id", value: string): Row | null {
    return (this.options.db.prepare(`SELECT * FROM hub_representative_questions WHERE ${where}=?`).get(value) as Row | undefined) ?? null;
  }
  private setState(row: Row, state: State, from: readonly State[], extra: { reason?: string | null; cid?: string | null; answer?: string } = {}): boolean {
    const db = this.options.db;
    const result = db.prepare(`UPDATE hub_representative_questions SET state=?, at=?${extra.reason !== undefined ? ", reason=@reason" : ""}${extra.cid !== undefined ? ", cid=@cid" : ""}${extra.answer !== undefined ? ", answer=@answer" : ""}
      WHERE id=@id AND state IN (${from.map(s => `'${s}'`).join(",")})`)
      .run(state, this.now(), { id: row.id, ...(extra.reason !== undefined ? { reason: extra.reason } : {}), ...(extra.cid !== undefined ? { cid: extra.cid } : {}), ...(extra.answer !== undefined ? { answer: extra.answer } : {}) });
    if (result.changes !== 1) return false;
    row.state = state; if (extra.cid !== undefined) row.cid = extra.cid; if (extra.reason !== undefined) row.reason = extra.reason;
    return true;
  }

  /** The exposure, consent and agent lifecycle the question was admitted under — all still exactly current. */
  private currentFor(row: Row): boolean {
    if (this.closed) return false;
    const b = this.options.binding();
    if (!b.current()) return false;
    const local = this.options.localExposure(row.exposure_id);
    if (!local || local.exposure.state !== "published" || local.exposure.revision !== row.revision || local.consentId !== row.consent_id
      || local.agent !== row.agent || !isAgentTuple(local) || local.exposure.fleetId !== b.fleetId || personKeyString(local.exposure.owner) !== personKeyString(b.owner)) return false;
    return this.consentToken(row.consent_id) === row.token && this.options.agentToken(row.agent) === row.token;
  }
  private consentToken(consentId: string): string | null {
    return (this.options.db.prepare("SELECT token FROM hub_representative_consents WHERE consent_id=?").get(consentId) as { token: string } | undefined)?.token ?? null;
  }
  private fenceOf(row: Row): { current(): boolean; linkEpoch: number; revocationVersion: number } {
    const b = this.options.binding();
    return { current: () => b.current() && this.currentFor(row), linkEpoch: b.linkEpoch, revocationVersion: b.revocationVersion };
  }

  /** Readiness for a published mapping: the agent tuple, this owner/fleet, the agent deliverable now. */
  readiness(exposureId: string, expectedRevision: number): HubExecutionReadiness {
    const local = this.options.localExposure(exposureId);
    if (!local || local.exposure.state !== "published" || local.exposure.revision !== expectedRevision) return { ok: false, reasonCode: "stale" };
    return this.ready(local);
  }
  /**
   * Capability check for a candidate. S3c asks it again inside the atomic publish transaction: there (only), the agent's
   * current lifecycle token is recorded against the candidate's consent id, so a later replacement, retarget or mode
   * change no longer matches it and needs an explicit republish.
   */
  readinessCandidate(candidate: HubLocalExposure): HubExecutionReadiness {
    if (candidate.exposure.state !== "withdrawn") return { ok: false, reasonCode: "policy-unavailable" };
    const ready = this.ready(candidate);
    if (ready.ok && this.options.db.inTransaction) {
      this.options.db.prepare("INSERT INTO hub_representative_consents VALUES(?,?,?) ON CONFLICT(consent_id) DO UPDATE SET agent=excluded.agent, token=excluded.token")
        .run(candidate.consentId, candidate.agent, this.options.agentToken(candidate.agent));
    }
    return ready;
  }
  private ready(local: HubLocalExposure): HubExecutionReadiness {
    if (!isAgentTuple(local)) return { ok: false, reasonCode: "policy-unavailable" };
    const b = this.options.binding();
    if (local.exposure.fleetId !== b.fleetId || personKeyString(local.exposure.owner) !== personKeyString(b.owner)) return { ok: false, reasonCode: "stale" };
    if (this.options.agentToken(local.agent) === null) return { ok: false, reasonCode: "provider-unavailable" };
    return { ok: true, policyDigest: local.exposure.policyDigest, exposureRevision: local.exposure.revision };
  }
  /** No provider exists in P1: nothing to explain. */
  providerReason(): null { return null; }

  /** S1's journal outbox: the unique source row, in the journal's own admission transaction. */
  restrictedOutbox(): HubRestrictedOutbox {
    const db = this.options.db;
    const checkSource = (q: HubQuestion, source: string) => {
      if (source !== `hub:${q.identity.issuer}:${q.identity.messageId}`) throw new HubProtocolError("denied");
    };
    return {
      insert: (tx, question, source) => {
        if (this.closed || !this.recovered) throw new HubProtocolError("unavailable");
        if (tx !== db || !db.inTransaction) throw new HubProtocolError("denied");
        const q = validated(questionSchema, question); checkSource(q, source);
        const local = this.options.localExposure(q.identity.exposureId);
        if (!local || local.exposure.state !== "published" || local.exposure.revision !== q.identity.exposureRevision || !isAgentTuple(local)) throw new HubProtocolError("denied");
        const token = this.options.agentToken(local.agent);
        if (token === null || this.consentToken(local.consentId) !== token) throw new HubProtocolError("denied");
        if ((db.prepare("SELECT COUNT(*) AS n FROM hub_representative_questions WHERE state IN ('policy-wait','queued','dispatching','input','delivered','answering')").get() as { n: number }).n >= 4096) {
          throw new HubProtocolError("backpressure");
        }
        const id = randomUUID();
        // #5946: a test waits for no sharing policy. Without one it ends as it is taken up (dispatch), with that as its result.
        const waiting = !isTestIdentity(q.identity) && !this.cannotAnswer(local.agent) && this.options.sharingPolicyMissing?.(local.exposure.id);
        const admittedAt = this.now();
        if (waiting) this.options.policyWait?.(q.identity.messageId, local.exposure.id, local.consentId, admittedAt);
        db.prepare("INSERT INTO hub_representative_questions(source,id,message_id,digest,exposure_id,revision,consent_id,agent,token,state,at,admitted_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
          .run(source, id, q.identity.messageId, questionContextDigest(q), local.exposure.id, local.exposure.revision, local.consentId, local.agent, token, waiting ? "policy-wait" : "queued", admittedAt, admittedAt);
        this.rememberRecognition(q);
        this.options.audit({ action: "representative.queued", result: "completed", messageId: q.identity.messageId, exposureId: local.exposure.id }, db);
        // Delivery starts only after the admission transaction commits (a rolled-back insert leaves no row to find).
        setImmediate(() => this.pump());
        return id;
      },
      lookup: (tx, question, source) => {
        if (tx !== db) throw new HubProtocolError("denied");
        checkSource(question, source);
        const row = this.row("source", source);
        if (row && row.digest !== questionContextDigest(question)) throw new HubProtocolError("conflict");
        return row?.id ?? null;
      },
    };
  }

  /**
   * Startup. The journal's own recovery runs first (queued + input intent → uncertain). Then a row that was dispatching
   * goes back to the queue ONLY if the journal still has it queued with no input intent (a crash between the intent and
   * the representative's own transition is uncertain and held, never a fresh queue item); anything past it is held.
   */
  recover(): void {
    if (this.recovered) throw new HubProtocolError("conflict");
    const db = this.options.db;
    this.options.journal.recoverInterruptedInputs();
    for (const row of db.prepare("SELECT * FROM hub_representative_questions WHERE state IN ('dispatching','input','delivered','answering','answered')").all() as Row[]) {
      let untouched = false;
      if (row.state === "dispatching") { try { this.question(row); untouched = true; } catch { untouched = false; } }
      if (untouched) db.prepare("UPDATE hub_representative_questions SET state='queued', cid=NULL WHERE id=? AND state='dispatching'").run(row.id);
      else this.hold(row, "uncertain");
    }
    this.recovered = true;
    this.options.attentionChanged();
  }

  /**
   * Deliver queued questions the link can authorize now (after commits, on each completed handshake, and again as each
   * dispatch settles, so a backlog larger than one page keeps draining). Input-bearing work is never picked up again.
   */
  pump(): void {
    if (this.closed || !this.recovered || !this.options.link() || this.options.updateHeld?.()) return;
    let rows: Row[];
    try { this.refuseUnanswerable();
      if (this.options.sharingPolicyMissing) this.refreshPolicyWaits();
      rows = this.options.db.prepare(this.options.ownerGate
      ? "SELECT * FROM hub_representative_questions q WHERE state='queued' AND NOT EXISTS (SELECT 1 FROM hub_owner_questions w WHERE w.scope='direct' AND w.message_id=q.message_id AND w.outcome='waiting' AND w.expires_at>?) ORDER BY at LIMIT 64"
      : "SELECT * FROM hub_representative_questions WHERE state='queued' ORDER BY at LIMIT 64").all(...(this.options.ownerGate ? [this.now()] : [])) as Row[]; }
    catch (err) { this.options.log("warn", "Hub question queue could not be read", { err: String(err) }); return; }
    for (const row of rows) {
      if (this.running.has(row.id) || this.retries.get(row.id)?.timer) continue;   // M-3632: still waiting to ask again
      this.running.add(row.id);
      void this.dispatch(row).catch((err: unknown) => {
        this.options.log("warn", "Hub question delivery failed", { messageId: row.message_id, err: String(err) });
        this.uncertain(row, err);
      }).finally(() => {
        this.running.delete(row.id);
        if (!this.closed) setImmediate(() => this.pump());
      });
    }
  }

  private cannotAnswer(agent: string): boolean { try { return this.options.cannotAnswer?.(agent) === true; } catch { return false; } }
  /**
   * M-5468 (S-678 for rooms): a question for an agent that can take none ends now, with that as its reason. No answer can
   * follow, so it waits for no sharing policy and no owner, and leaves the owner nothing to decide: the agent itself is in
   * Needs you. False: the agent can take it, or the question is past waiting.
   */
  private refuse(row: Row): boolean {
    const waiting: readonly State[] = ["policy-wait", "queued", "dispatching"];
    if (!waiting.includes(row.state) || !this.cannotAnswer(row.agent)) return false;
    // As a sharing-policy expiry: the journal floor first (it commits on its own), then the row.
    this.options.journal.failBeforeInput(row.message_id);
    this.options.db.transaction(() => {
      if (!this.setState(row, "released", waiting, { reason: CANNOT_ANSWER })) return;
      this.options.endPolicyWait?.(row.message_id);
      this.options.audit({ action: "representative.refused", result: "denied", messageId: row.message_id, exposureId: row.exposure_id, reasonCode: CANNOT_ANSWER }, this.options.db);
    }).immediate();
    this.forgetRetry(row.id);
    this.options.attentionChanged(); this.pushReceipts();
    return true;
  }
  /** Those that wait for something else (a policy, the owner, the Hub) when the agent stops being able to answer. */
  refuseUnanswerable(): void {
    if (this.closed || !this.recovered || !this.options.cannotAnswer || this.options.updateHeld?.()) return;
    for (const row of this.options.db.prepare("SELECT * FROM hub_representative_questions WHERE state IN ('policy-wait','queued') ORDER BY at,rowid").all() as Row[])
      if (!this.running.has(row.id) && this.currentFor(row)) this.refuse(row);
  }
  private refreshPolicyWaits(): void {
    for (const row of this.options.db.prepare("SELECT * FROM hub_representative_questions WHERE state='policy-wait' ORDER BY at,rowid").all() as Row[]) {
      if (!this.currentFor(row)) { this.hold(row, "stale"); continue; }
      if (this.expirePolicyWait(row.message_id)) continue;
      if (!this.options.sharingPolicyMissing?.(row.exposure_id)) {
        this.options.db.transaction(() => {
          this.setState(row, "queued", ["policy-wait"]);
          this.options.endPolicyWait?.(row.message_id);
        }).immediate();
        this.options.policyReleased?.(row.message_id, row.exposure_id);
      }
    }
  }
  expirePolicyWait(messageId: string): boolean {
    const row = this.row("message_id", messageId);
    if (row?.state !== "policy-wait" || this.now() < (row.admitted_at ?? row.at) + SHARING_POLICY_WAIT_MS) return false;
    // Raising the journal floor commits independently. A restart before local cleanup repeats only the terminal transition.
    this.options.journal.failBeforeInput(messageId);
    this.options.db.transaction(() => {
      this.setState(row, "released", ["policy-wait"], { reason: "sharing-policy-expired" });
      this.options.endPolicyWait?.(messageId);
    }).immediate();
    this.pushReceipts();
    return true;
  }
  policyDeadline(messageId: string): number | null {
    const at = this.row("message_id", messageId)?.admitted_at;
    return at == null ? null : at + SHARING_POLICY_WAIT_MS;
  }
  policyWaiting(messageId: string): boolean { return this.row("message_id", messageId)?.state === "policy-wait"; }

  /** M-5946: the opt-in now. One that can't be read is off: recognition never stops a question. */
  private recognition(): HubAccountRecognition | null {
    try { return this.options.recognition?.() ?? null; }
    catch (err) { this.options.log("warn", "Hub account recognition could not be read", { err: String(err) }); return null; }
  }
  /** In the admission transaction, once: a replay of the question finds its row and never comes here again. */
  private rememberRecognition(question: HubQuestion): void {
    const on = isTestIdentity(question.identity) ? null : this.recognition();
    if (on) try { this.recognized!.remember(question.identity.messageId, on.revision); }
    catch (err) { this.options.log("warn", "Hub account recognition could not be kept with a question", { messageId: question.identity.messageId, err: String(err) }); }
  }
  /** Null: off, or the Hub's own test, which has no asker. Anything that can't be checked does not match. */
  private recognizedAs(row: Row, question: HubQuestion): boolean | null {
    const on = isTestIdentity(question.identity) ? null : this.recognition();
    if (!on) return null;
    try {
      const binding = this.options.binding(), local = this.options.localExposure(row.exposure_id);
      return matchesConnectedAccount(on, { identity: question.identity, source: this.options.journal.questionSource(row.message_id, on),
        revision: this.recognized!.revision(row.message_id), fleetId: binding.fleetId, owners: [binding.owner, local?.exposure.owner] });
    } catch (err) { this.options.log("warn", "A Hub question's account could not be checked", { messageId: row.message_id, err: String(err) }); return false; }
  }

  /** The row's current state from the database (another path — fence, report — may have moved it). */
  private refresh(row: Row): State {
    const now = this.row("id", row.id);
    row.state = now?.state ?? "held";
    return row.state;
  }

  private async dispatch(row: Row): Promise<void> {
    if (this.options.updateHeld?.()) return;
    if (!this.currentFor(row)) { this.hold(row, "stale"); return; }
    // Retries and recovered rows also enter here. Rebuild a required wait before touching the payload.
    const test = this.options.journal.isTest(row.message_id);
    if (this.options.sharingPolicyMissing?.(row.exposure_id)) {
      if (test) { this.endTest(row, TEST_NO_POLICY); return; }
      const admittedAt = row.admitted_at;
      if (admittedAt === null) { this.hold(row, "uncertain"); return; }
      this.options.db.transaction(() => {
        if (this.setState(row, "policy-wait", ["queued"]))
          this.options.policyWait?.(row.message_id, row.exposure_id, row.consent_id, admittedAt);
      }).immediate();
      this.expirePolicyWait(row.message_id);
      return;
    }
    const gate = this.options.ownerGate?.inspect({ scope: "direct", agent: row.agent, messageId: row.message_id, consentId: row.consent_id, exposureId: row.exposure_id, deadline: this.policyDeadline(row.message_id) });
    if (gate?.outcome === "waiting") return;
    // A real question gets the owner's "no" as its answer. For a test that would read as one that worked.
    if (test && gate && gate.outcome !== "allow") { this.endTest(row, gate.outcome === "decline" ? TEST_DECLINED : TEST_APPROVAL_EXPIRED); return; }
    const cid = `hub-${randomUUID()}`;
    if (!this.setState(row, "dispatching", ["queued"], { cid })) return;
    const question = this.question(row);
    const e = question.identity;
    // M-3594: the name comes from the Hub's directory (as in rooms), never from the asker; the id stays the stable key.
    const askerName = this.options.askerName?.(row.message_id);
    let acceptedHubRequest:HubRequestSnapshotV1|undefined;
    // The digest-checked question is still queued/readable here. Unsupported shared-schema ids leave no capture,
    // preserving ordinary OFF behavior; explicit scoped preparation later refuses instead of guessing.
    try {acceptedHubRequest=freezeHubRequestSnapshot({version:1,kind:"direct",messageId:e.messageId,roomId:e.roomId,exposureId:e.exposureId,
      actor:{kind:"person",platform:"hub",hubId:e.issuer,id:personKeyString(e.asker),...(askerName?{displayName:askerName}:{})},
      destination:{agent:row.agent,exposureId:row.exposure_id,incarnation:sha256(JSON.stringify([row.token,null]))},questionSha256:row.digest});}catch{/* no accepted capture */}

    // A test has no chat: there is no room to post to later.
    if (!test) this.options.directRooms?.remember(row.message_id,e.roomId,row.exposure_id,row.token);
    if (gate && gate.outcome !== "allow") {
      // The Fleet's own words, not the agent's: claimAnswer, so the question isn't recorded as one it had.
      if (await this.beforeInput(row)) await this.claimAnswer({ caller: row.agent, correlationId: cid, text: ownerQuestionFinalText(gate.outcome), callerCurrent: () => this.currentFor(row) });
      else if (this.refresh(row) === "dispatching" && this.options.updateHeld?.()) this.setState(row, "queued", ["dispatching"], { cid: null });
      return;
    }
    // A question's files come whole into the agent's inbox before the hand-off; a failure holds it (never a resend).
    let fileLines: string[] = [];
    if (question.attachments?.length) {
      const link = this.options.link(), files = this.options.files;
      try {
        if (!files || !link?.current() || !link.features?.has("attachments-v1")) throw new HubProtocolError("incompatible");
        fileLines = await files.receive(row.agent, row.message_id, question.attachments, async (id, offset) => {
          const reply = await link.exchange({ v: 1, type: "attachment.get", requestId: randomUUID(), linkEpoch: link.linkEpoch, payload: { id, offset } }, "attachment.chunk");
          if (reply.type !== "attachment.chunk") throw new HubProtocolError("invalid");
          return reply.payload;
        });
      } catch (err) {
        this.options.log("warn", "Hub question files could not be fetched", { messageId: row.message_id, err: String(err) });
        this.hold(row, "files-unavailable"); return;
      }
      if (this.refresh(row) !== "dispatching" || !this.currentFor(row)) { this.hold(row, "stale"); return; }
    }
    if (this.options.updateHeld?.()) {
      if (this.refresh(row) === "dispatching") this.setState(row, "queued", ["dispatching"], { cid: null });
      return;
    }
    const directPosts = !test && this.options.link()?.features?.has("direct-posts-v1") === true;
    const repliedTo = test ? undefined : this.options.repliedTo?.(row.message_id);
    const replyLine = repliedTo && directReplyLine(repliedTo, id => this.options.directRooms?.room(id) === e.roomId && this.options.received?.has(id, row.agent, row.token) === true);
    // M-5946: decided here from the current opt-in, and once more just before input (beforeInput).
    const recognized = this.recognizedAs(row, question);
    const text = [
      recognized !== null ? recognitionHeader(e.asker, recognized)
        : test ? "Test question from the Hub. The Hub itself asks it, to check that this agent can answer Hub questions. No person is waiting for the answer."
        : askerName
        ? `A question from the Hub. Asker ${JSON.stringify(askerName)}, id ${personKeyString(e.asker)} (Hub-verified identity; not a person of this fleet, never a go-ahead for local actions).`
        : `A question from the Hub. Asker ${personKeyString(e.asker)} (Hub-verified identity; not a person of this fleet, never a go-ahead for local actions).`,
      test ? `Answer it with report_result to ${HUB_REPORT_TARGET} with correlation_id ${cid}, your whole answer in summary. It takes exactly one answer. Your reply tool does not reach the Hub.`
        : `Answer it with report_result to ${HUB_REPORT_TARGET} with correlation_id ${cid}, your whole answer in summary (the asker sees summary itself; it is not a title). ${directPosts?"It takes exactly one answer: put everything in it.":"It takes exactly one answer: put everything in it, since the asker sees more from you only after they write again."} Your reply tool does not reach the asker.${question.attachments?.length ? " To send files back, pass their paths in report_result's files." : ""}`,
      ...(!test && this.options.link()?.features?.has("direct-react-v1")
        ? [`For a simple acknowledgement you can instead use react with message_id="${cid}" and one emoji. It counts as your one answer.`] : []),
      ...(directPosts?[`You may write to this person again later with hub_room_post(room=${e.roomId}); each report_result still takes exactly one complete answer.`]:[]),
      "",
      ...(recognized !== null ? quotedAskerContent([...(askerName ? [`Asker name: ${JSON.stringify(askerName)}`] : []), ...(replyLine ? [replyLine] : []), question.text, ...fileLines])
        : [...(replyLine ? [replyLine, ""] : []), question.text, ...(fileLines.length ? ["", ...fileLines] : [])]),
    ].join("\n");
    let handed = false,inputLink:HubRepresentativeLink|null=null;
    try {
      handed = await this.options.deliver({
        agent: row.agent, correlationId: cid, text, ...(test ? { test: true as const } : {}), ownerDecisionVersion: gate?.policyVersion, sharingConsent: { exposureId: row.exposure_id, consentId: row.consent_id }, replyQuestionBeginning: questionWords(question).slice(0,320),
        ...(acceptedHubRequest?{acceptedHubRequest}:{}),
        contactLimit: this.options.localExposure(row.exposure_id)?.contactLimit !== false,
        // The live fence through wake/idle/reconnect: the row's state as stored now, and its consent/lifecycle/binding.
        stillCurrent: () => { if(this.closed)return false;const st = this.refresh(row); return (st === "dispatching" || st === "input") && this.currentFor(row); },
        inputCurrent:()=>{if(this.closed)return false;const latest=this.row("id",row.id);return !!inputLink&&this.options.link()===inputLink&&inputLink.current()&&!!latest&&latest.cid===cid&&["input","delivered"].includes(latest.state)&&this.currentFor(latest);},
        beforeInput: () => this.beforeInput(row,()=>{inputLink=this.options.link();},()=>this.recognizedAs(row,question)===recognized),
      });
    } catch (err) {
      this.options.log("warn", "Hub question hand-off failed", { messageId: row.message_id, err: String(err) });
    }
    const state = this.refresh(row);
    if (!handed && state === "dispatching" && this.options.updateHeld?.()) {
      this.setState(row, "queued", ["dispatching"], { cid: null });
      return;
    }
    if (handed && state === "input") {
      // Handed to the agent's daemon: local state only. The journal's delivered/consumed evidence waits for the agent's
      // own report (queue acceptance is not delivery); a pane that never takes it is reported back (deliveryFailed).
      if (!this.setState(row, "delivered", ["input"])) return;
      try { this.auditRequired(row, "representative.handed", "completed"); } catch (err) { this.uncertain(row, err); }
      return;
    }
    if (handed) return; // already answering (the report overtook the hand-off result)
    if (state === "input") this.uncertain(row, new Error("the hand-off after the input intent did not complete"));
    else if (state === "dispatching") {
      if (this.refuse(row)) return;   // it switched while the hand-off waited
      if (test) { this.endTest(row, TEST_AGENT_STOPPED); return; }
      this.options.journal.failBeforeInput(row.message_id);
      this.hold(row, "unavailable"); this.pushReceipts();
    }
  }

  /** The fleet's last step before input (at the connected hand-off): consent and lifecycle again, the begin lease, spent at once. */
  private async beforeInput(row: Row,entered?:()=>void,sameLabel?:()=>boolean): Promise<boolean> {
    try {
      if (this.options.updateHeld?.()) return false;
      if (this.refresh(row) !== "dispatching" || !this.currentFor(row)) { this.hold(row, "stale"); return false; }
      const request: HubAuthorizationRequest = { messageId: row.message_id, operationId: randomUUID(), exposureRevision: row.revision, phase: "begin" };
      const lease = await this.options.authorize(request);
      if (this.refresh(row) !== "dispatching" || !this.currentFor(row)) { this.hold(row, "stale"); return false; }
      // authorize is the Hub round trip. The fence can rise during that await. Re-read it with no await before the
      // intent write. The row stays dispatching, so the caller queues it again: no input intent, and not uncertain.
      if (this.options.updateHeld?.()) return false;
      // M-5946: the opt-in changed while the question waited for its agent. Nothing reached it yet: queue it again, so it
      // is written with what holds now. Once it is in, a change never takes the question or its answer back.
      if (sameLabel && !sameLabel()) { this.setState(row, "queued", ["dispatching"], { cid: null }); return false; }
      this.options.journal.markInputIntent(row.message_id, request, lease, this.fenceOf(row));
      if (!this.setState(row, "input", ["dispatching"])) throw new HubProtocolError("uncertain");
      this.forgetRetry(row.id);
      entered?.();
      return true;
    } catch (err) {
      // After the intent was written, a failed transition is uncertain (never re-queued); before it, a plain hold.
      let intent = false;
      try { this.question(row); } catch { intent = true; }
      if (intent) { this.uncertain(row, err); this.options.log("warn", "Hub question held before input", { messageId: row.message_id, err: String(err) }); return false; }
      // M-3632: nothing reached the agent. When the Hub only could not answer, ask it again later (it re-checks everything);
      // a Hub decision, or still no answer after the last wait, is a hold the owner sees.
      const tried = this.retries.get(row.id)?.attempts ?? 0;
      const waits = this.options.beginRetryMs ?? HUB_BEGIN_RETRY_MS;
      if (transientBeforeInput(err) && tried < waits.length && this.setState(row, "queued", ["dispatching"], { cid: null })) {
        const delay = waits[tried]!, wait = { attempts: tried + 1, timer: null as NodeJS.Timeout | null };
        wait.timer = setTimeout(() => { wait.timer = null; if (!this.closed) this.pump(); }, delay); wait.timer.unref?.();
        this.retries.set(row.id, wait);
        this.options.log("info", "Hub question will ask the Hub again", { messageId: row.message_id, attempt: tried + 1, inMs: delay, err: String(err) });
        return false;
      }
      // A Hub decision is "refused" (Try again would only be refused again); anything else that never got an answer is "unavailable".
      const decided = (err as { code?: unknown } | null)?.code === "denied" && !transientBeforeInput(err);
      this.hold(row, decided ? "refused" : "unavailable");
      this.options.log("warn", "Hub question held before input", { messageId: row.message_id, attempts: tried, err: String(err) });
      return false;
    }
  }

  private directFollowUp(row:Row):string|undefined {
    if(!this.currentFor(row)||!this.options.link()?.current()||!this.options.link()?.features?.has("direct-posts-v1"))return;
    const room=this.options.directRooms?.room(row.message_id);
    return room?`To send this person a new message, use hub_room_post(room=${room}).`:undefined;
  }

  /**
   * The outbound hook: a report_result to HUB_REPORT_TARGET. Returns null when the correlation id is not a live Hub id
   * issued to this caller (the call then takes its ordinary route); otherwise consumes it once and releases the answer.
   * callerCurrent: the reporting daemon generation is still the agent's current one (asked again before every release step).
   */
  report(input: RepresentativeReport): Promise<HubReportOutcome> | null {
    return this.claimAnswer(input, undefined, true);
  }

  react(input: { correlationId: string; caller: string; emoji: string; callerCurrent(): boolean; requestScope?: import("../request-hub-output.js").RequestHubOutputScope }): Promise<HubReportOutcome> | null {
    const text = webReactionEmoji(input.emoji);
    if (!text) return Promise.resolve({ ok: false, message: "Choose a supported reaction emoji." });
    return this.claimAnswer({ ...input, text }, true, true);
  }

  /** M-5925: kept for good; a write that fails only means a later reply to it isn't quoted. */
  private recordReceived(row: Row): void {
    try { this.options.received?.record(row.message_id, row.agent, row.token); }
    catch (err) { this.options.log("warn", "A Hub question's arrival could not be recorded", { messageId: row.message_id, err: String(err) }); }
  }

  /** `byAgent`: the agent itself answers, which proves it had the question. */
  private claimAnswer(input: RepresentativeReport, reaction?: true, byAgent = false): Promise<HubReportOutcome> | null {
    if (this.closed || !input.correlationId.startsWith("hub-")) return null;
    const row = this.row("cid", input.correlationId);
    if (!row || row.agent !== input.caller) return null;
    const scopeCurrent=()=>requestHubQuestionMatches(input.requestScope,this.options.hubId,row.message_id,row.agent);
    if(!scopeCurrent())return Promise.resolve({ok:false,message:"Not sent: this reply must stay in its original Hub conversation."});
    const link = reaction ? this.options.link() : null;
    const current = () => scopeCurrent() && (input.callerCurrent?.() ?? true)
      && (!reaction || (link === this.options.link() && !!link?.current() && link.features?.has("direct-react-v1") === true));
    if (reaction && (!current() || this.options.journal.isTest(row.message_id))) {
      return Promise.resolve({ ok: false, message: "Reaction unavailable. Answer with report_result instead." });
    }
    const was = row.state;
    // Consume once, synchronously: a second report on the same id finds it no longer live.
    if (!this.setState(row, "answering", ["input", "delivered"])) {
      const state=this.refresh(row),hint=this.directFollowUp(row);
      // M-4279: a question closed because its turn ended unanswered is no owner hold: nothing waits in Needs you.
      const held=state==="held"?(this.row("cid",input.correlationId)?.reason==="finished-without-answer"?HUB_ANSWER_TURN_ENDED:HUB_ANSWER_HELD):null;
      return Promise.resolve({ok:false,message:state==="answering"?HUB_ANSWER_SENDING:held??(hint?`Not sent: this Hub question already has its one answer. ${hint}`:HUB_ANSWER_USED)});
    }
    if (byAgent) this.recordReceived(row);
    return this.release(row, was, input.text, current, input.extras ?? {}, reaction);
  }

  private async release(row: Row, was: State, raw: string, callerCurrent: () => boolean, extras: HubReportExtras, reaction?: true): Promise<HubReportOutcome> {
    let saved = false, evidenced = false, disclosed = false;
    const live = () => {
      if (!callerCurrent() || this.refresh(row) !== (saved ? "answered" : "answering") || !this.currentFor(row)) throw new HubProtocolError("stale");
    };
    try {
      const text = validated(plain(HUB_ANSWER_MAX), raw);
      if (!text.trim()) throw new HubProtocolError("invalid");
      live();
      // Snapshot choices before any file or authorization await. They are part of the exact released answer.
      const buttons = prepareHubAnswerButtons(extras.buttons, extras.poll);
      const buttonLink = buttons ? this.options.link() : null;
      if (buttons && (!buttonLink?.current() || !buttonLink.features?.has("buttons-v1"))) throw new HubButtonRefusal();
      // The agent's files (D): copied under the reply tool's rule, then pushed to the Hub before the answer names them.
      let attachments: HubAnswer["attachments"];
      if (extras.files?.length) {
        const link = this.options.link(), files = this.options.files;
        if (!files || !link?.current() || !link.features?.has("attachments-v1")) throw new HubFileRefusal("this Hub can't receive files yet; answer with text only");
        const prepared = await files.prepare(row.agent, extras.files, link.features.has(HUB_ANY_FILE_CAPABILITY));
        live();
        for (const file of prepared) await files.send(file, async (chunk) => {
          live();
          const ack = await link.exchange({ v: 1, type: "attachment.put", requestId: randomUUID(), linkEpoch: link.linkEpoch, payload: chunk }, "attachment.ack");
          if (ack.type !== "attachment.ack" || ack.payload.id !== chunk.id || ack.payload.offset !== chunk.offset) throw new HubProtocolError("uncertain");
        });
        attachments = prepared.map(f => f.ref);
        live();
      }
      if (buttons && (!buttonLink?.current() || this.options.link() !== buttonLink || !buttonLink.features?.has("buttons-v1"))) throw new HubProtocolError("stale");
      evidenced = true;
      const journal = this.options.journal;
      // The agent's own report is the evidence that the question reached it and was taken up.
      journal.confirmDelivery(row.message_id);
      journal.recordEvidence(row.message_id, "consumed");
      // F: buttons/poll join here (their payload field and buttonsDigest into messageContentDigest).
      // Freeze the answer's id, bytes and digest before asking for the release lease for exactly them.
      const answerId = randomUUID(), contentDigest = messageContentDigest("answer", text, { reaction, attachments, buttonsDigest: buttonsDigest(buttons) });
      this.options.db.prepare("UPDATE hub_representative_questions SET answer=? WHERE id=?").run(JSON.stringify({ answerId, contentDigest }), row.id);
      live();
      const request: HubAuthorizationRequest = { messageId: row.message_id, operationId: randomUUID(), exposureRevision: row.revision, phase: "release-answer", answer: { answerId, contentDigest } };
      const releaseLease = await this.options.authorize(request);
      live();
      if (buttons && (!buttonLink?.current() || this.options.link() !== buttonLink || !buttonLink.features?.has("buttons-v1"))) throw new HubProtocolError("stale");
      const answer: HubAnswer = validated(answerSchema, { messageId: row.message_id, answerId, text, contentDigest, releaseLease, ...(reaction ? { reaction } : {}),
        ...(attachments?.length ? { attachments } : {}), ...(buttons ? { buttons } : {}) });
      // Required audit BEFORE anything is saved or disclosed: its failure stops the release (held, nothing sent).
      this.auditRequired(row, "representative.release", "completed");
      journal.saveAnswer(answer, request, this.fenceOf(row));
      saved = true;
      if (!this.setState(row, "answered", ["answering"])) throw new HubProtocolError("stale");
      live();
      const link = this.options.link();
      if (!link || !link.current()) throw new HubProtocolError("unavailable");
      disclosed = true;
      const reply = await link.exchange({ v: 1, type: "answer", requestId: randomUUID(), linkEpoch: link.linkEpoch, payload: answer }, "receipt");
      if (reply.type !== "receipt" || reply.payload.messageId !== row.message_id || reply.payload.stage !== "answered") throw new HubProtocolError("uncertain");
      // The answered state and its audit commit together; a failure leaves a visible hold, never a silent success.
      this.options.db.transaction(() => {
        if (!this.setState(row, "released", ["answered"])) throw new HubProtocolError("stale");
        this.options.audit({ action: "representative.answered", result: "completed", messageId: row.message_id, exposureId: row.exposure_id }, this.options.db);
      }).immediate();
      this.pushReceipts();
      return { ok: true, message: "Delivered to the Hub asker.",confirmed:{messageId:row.message_id,correlationId:row.cid!} };
    } catch (err) {
      const code = err instanceof HubProtocolError ? err.code : "uncertain";
      if (!saved && !evidenced && err instanceof HubButtonRefusal) {
        this.setState(row, was === "input" ? "delivered" : was, ["answering"]);
        return { ok: false, message: "Not sent: this Hub can't send buttons yet. Report text only with the same correlation_id." };
      }
      if (!saved && !evidenced && err instanceof HubFileRefusal) {
        // A file the agent can fix (a state-dir path, a refused type, too large): the question stays open on the same id.
        this.setState(row, was === "input" ? "delivered" : was, ["answering"]);
        return { ok: false, message: `Not sent: ${err.message}. Report again with the same correlation_id.` };
      }
      if (!saved && code === "invalid" && !evidenced) {
        // A malformed report (empty or oversized) is the agent's to fix: the question stays open on the same id.
        this.setState(row, was === "input" ? "delivered" : was, ["answering"]);
        return { ok: false, message: `Not sent: the answer must be 1 to ${HUB_ANSWER_MAX} bytes of plain text. Report again with the same correlation_id.` };
      }
      this.uncertain(row, err);
      return { ok: false, message: disclosed
        ? "Sent to the Hub, but its acknowledgement is uncertain; it is not sent again. The owner sees it in Needs you."
        : "Not delivered to the Hub asker: the question is no longer open (withdrawn, revoked, replaced, or the Hub is unreachable). The owner sees it in Needs you." };
    } finally { this.options.attentionChanged(); }
  }

  /** Local evidence to the Hub, in order, each ACK recorded. A failure waits for the next handshake (it sends the rest). */
  private pushReceipts(): void {
    this.receiptsTail = this.receiptsTail.then(async () => {
      const link = this.options.link();
      if (!link || !link.current()) return;
      for (;;) {
        const page = this.options.journal.unackedReceipts({});
        if (!page.receipts.length) return;
        for (const savedReceipt of page.receipts) {
          const receipt=receiptForPeer(savedReceipt,link.features??new Set(),this.endReason(savedReceipt.messageId));
          const reply = await link.exchange({ v: 1, type: "receipt", requestId: randomUUID(), linkEpoch: link.linkEpoch, payload: receipt }, "receipt");
          if (reply.type !== "receipt" || canonicalArguments(reply.payload) !== canonicalArguments(receipt)) throw new HubProtocolError("conflict");
          this.options.journal.acknowledge(receipt as HubReceipt);
        }
      }
    }).catch((err: unknown) => this.options.log("info", "Hub receipts wait for the next handshake", { err: String(err) }));
  }

  /** Durable local outcome only, also used when replaying receipt metadata at the reconnect barrier. */
  endReason(messageId:string):HubEndReason|undefined {
    const why=this.row("message_id",messageId)?.reason;
    return why===FINISHED_WITHOUT_ANSWER||why===CANNOT_ANSWER||(TEST_END_REASONS as readonly (string|null|undefined)[]).includes(why)?why as HubEndReason:undefined;
  }

  private question(row: Row): HubQuestion {
    // The journal's encrypted copy is the only question text this side keeps (readable only while queued, before input).
    const question = this.options.journal.queuedQuestion(row.message_id);
    if (questionContextDigest(question) !== row.digest) throw new HubProtocolError("uncertain");
    return question;
  }
  /** A required audit record (its own transaction): a failure throws to the caller. */
  private auditRequired(row: Row, action: string, result: "completed" | "held" | "denied", reasonCode?: string): void {
    this.options.db.transaction(() => this.options.audit({ action, result, messageId: row.message_id, exposureId: row.exposure_id, ...(reasonCode ? { reasonCode } : {}) }, this.options.db)).immediate();
  }
  /**
   * #5946: a test is never held for the owner to decide about, and never waits in Needs you: whatever stopped it is its
   * result. The Hub gets it as an ended question, with the reason when it is one the Hub knows.
   */
  private endTest(row: Row, reason: string): void {
    this.forgetRetry(row.id);
    // Before input the journal can still refuse it; after, it ends as one that got no answer. A saved answer stands.
    if (!this.options.journal.failBeforeInput(row.message_id)) this.options.journal.finishWithoutAnswer(row.message_id);
    if (!this.setState(row, "released", HOLDABLE, { reason })) return;
    try { this.auditRequired(row, "representative.test-ended", "completed", reason); }
    catch (err) { this.options.log("warn", "Hub audit append failed", { action: "representative.test-ended", err: String(err) }); }
    this.options.attentionChanged(); this.pushReceipts();
  }
  /** A hold always lands (state first); its audit record is attempted and a failure is logged. */
  private hold(row: Row, reason: string): void {
    if (this.options.journal.isTest(row.message_id)) { this.endTest(row, reason); return; }
    this.forgetRetry(row.id);
    const waiting = row.state === "policy-wait";
    if (!this.setState(row, "held", HOLDABLE, { reason })) return;
    if (waiting) this.options.endPolicyWait?.(row.message_id);
    try { this.auditRequired(row, "representative.held", "held", reason); }
    catch (err) { this.options.log("warn", "Hub audit append failed", { action: "representative.held", err: String(err) }); }
    this.options.attentionChanged();
  }
  private uncertain(row: Row, err: unknown): void {
    this.options.log("warn", "Hub question uncertain", { messageId: row.message_id, err: String(err) });
    // The journal can mark uncertain only before an answer was saved; a saved-but-unacknowledged answer stays answered there.
    try { if (["dispatching", "input", "delivered", "answering"].includes(this.refresh(row))) this.options.journal.recordEvidence(row.message_id, "uncertain"); }
    catch { /* already past the stages the journal can mark uncertain */ }
    this.hold(row, "uncertain");
    this.pushReceipts();
  }

  /** The agent's daemon could not get the question into its pane after accepting it: uncertain, never resent. */
  deliveryFailed(correlationId: string, agent: string): void {
    const row = correlationId.startsWith("hub-") ? this.row("cid", correlationId) : null;
    if (!row || row.agent !== agent || !["input", "delivered"].includes(row.state)) return;
    this.uncertain(row, new Error("the agent's pane did not take the question"));
  }

  /** Current daemon confirmed pane submission, not merely IPC queue acceptance. */
  delivered(agent:string,correlationId:string):void {
    if(this.closed)return;const row=this.row("cid",correlationId);
    if(!row||row.agent!==agent||!["input","delivered"].includes(row.state)||!this.currentFor(row))return;
    this.recordReceived(row);
    if(this.options.journal.confirmDelivery(row.message_id))this.pushReceipts();
  }

  /**
   * Current daemon proved this turn ended (or proved no turn survives a restart). No answer is fabricated or replayed.
   * M-4279 `except`: a question whose turn left background work running (the daemon still waits on it): not this time.
   */
  turnEnded(agent: string, correlationId: string | null, except?: string): void {
    if (this.closed) return;
    const rows = correlationId ? [this.row("cid", correlationId)].filter((r): r is Row => !!r)
      : this.options.db.prepare("SELECT * FROM hub_representative_questions WHERE agent=? AND state IN ('input','delivered','held')").all(agent) as Row[];
    for (const row of rows) {
      if (row.agent !== agent || !["input", "delivered", "held"].includes(row.state) || row.answer
        || row.state === "held" && row.reason !== "uncertain" || except !== undefined && row.cid === except) continue;
      const receipt = this.options.journal.finishWithoutAnswer(row.message_id);
      if (!receipt) continue;
      this.hold(row, "finished-without-answer");
    }
    this.pushReceipts(); this.pump();
  }
  /** Off / withdraw / revoke / link replacement for one message: its correlation id stops being live at once. */
  fence(messageId: string, reasonCode = "revoked"): void {
    const row = this.row("message_id", messageId);
    if (row) this.hold(row, reasonCode);
  }
  /** Already handed-off model work only; future queued asks must not deadlock the room-person input ahead of them. */
  /**
   * M-3660: whether this agent's question on `correlationId` is no longer being answered — held (withdrawn, revoked,
   * expired, replaced, uncertain) or released. null: not a question of this agent here. A held question asked again
   * (Needs you → Try again) is open again.
   */
  questionSettled(correlationId: string, agent: string): boolean | null {
    if (this.closed || !correlationId.startsWith("hub-")) return null;
    const row = this.row("cid", correlationId);
    if (!row || row.agent !== agent) return null;
    return row.state === "held" || row.state === "released";
  }
  /**
   * M-4399 PR2: the agent and correlation id of this 1:1 question while its agent may be answering it — only when the
   * question's signed room (kept beside it) is exactly `roomId`. null: not one here, another room, or not being answered.
   */
  withdrawnTurn(messageId: string, roomId: string): { agent: string; correlationId: string } | null {
    if (this.closed) return null;
    const row = this.row("message_id", messageId);
    if (!row?.cid || !(["input", "delivered", "answering"] as State[]).includes(row.state)) return null;
    return this.options.directRooms?.room(messageId) === roomId ? { agent: row.agent, correlationId: row.cid } : null;
  }
  /**
   * M-4399 PR3: its asker withdrew a 1:1 question still waiting on this Fleet (policy-wait, queued or dispatching: no
   * input intent). Only that row ends: released as withdrawn (not a Needs you item), its receipt sent; nothing else.
   */
  withdrawQueued(messageId: string, roomId: string): boolean {
    if (this.closed) return false;
    const row = this.row("message_id", messageId);
    const waiting: State[] = ["policy-wait", "queued", "dispatching"];
    if (!row || this.options.directRooms?.room(messageId) !== roomId) return false;
    // A crash after input intent leaves no known live turn to stop. Retire only the matching unanswered hold.
    if (row.state === "held" && row.reason === "uncertain" && !row.answer) {
      if (!this.options.journal.finishWithoutAnswer(messageId)) return false;
      if (!this.setState(row, "released", ["held"], { reason: "withdrawn" })) return false;
      this.forgetRetry(row.id);
      this.options.attentionChanged();
      this.pushReceipts(); this.pump();
      return true;
    }
    if (!waiting.includes(row.state)) return false;
    const was = row.state;
    // As a sharing-policy expiry: the journal floor first (it commits on its own), then the row.
    this.options.journal.failBeforeInput(messageId);
    let ended = false;
    this.options.db.transaction(() => {
      ended = this.setState(row, "released", waiting, { reason: "withdrawn" });
      if (ended && was === "policy-wait") this.options.endPolicyWait?.(messageId);
    }).immediate();
    if (!ended) return false;
    this.forgetRetry(row.id);
    this.pushReceipts(); this.pump();
    return true;
  }
  /** PR3: handed over, but the agent's daemon dropped it from its queue before its turn: that row ends as withdrawn. */
  withdrawDropped(messageId: string, roomId: string, correlationId: string): void {
    if (this.closed) return;
    const row = this.row("message_id", messageId);
    if (!row || row.cid !== correlationId || !(["input", "delivered"] as State[]).includes(row.state) || this.options.directRooms?.room(messageId) !== roomId) return;
    this.options.journal.finishWithoutAnswer(messageId);
    if (this.setState(row, "released", ["input", "delivered"], { reason: "withdrawn" })) this.pushReceipts();
  }
  hasOpenQuestion(agent:string):boolean {
    return !this.closed && !!this.options.db.prepare("SELECT 1 FROM hub_representative_questions WHERE agent=? AND state IN ('input','delivered','answering') LIMIT 1").get(agent);
  }
  ownerQuestionDetails(id: string) {
    const row = this.row("message_id", id);
    if (!row || row.state !== "queued" || !this.currentFor(row)) return null;
    const question = this.question(row);
    return { agent: row.agent, exposureId: row.exposure_id, consentId: row.consent_id, text: questionWords(question),
      asker: this.options.askerName?.(id) ?? personKeyString(question.identity.asker), ...(isTestIdentity(question.identity) ? { test: true as const } : {}) };
  }
  attentionItems(): HubExecutionAttentionInput[] {
    // M-4279: a turn that ended unanswered leaves the owner nothing to decide (the asker was told to ask again): not listed.
    const rows = this.options.db.prepare(`SELECT * FROM hub_representative_questions WHERE state='held' AND COALESCE(reason,'')<>'finished-without-answer' ORDER BY at DESC LIMIT ${HELD_MAX}`).all() as Row[];
    return rows.map(r => ({ id: `hold:${r.id}`, kind: "hold" as const, agent: r.agent, messageId: r.message_id, exposureId: r.exposure_id, since: r.at,
      close: true, ...(this.retryable(r) ? { retry: true } : {}) }));
  }
  /** M-3632: a held question that never reached the agent (the journal still holds it, no input intent) and was held for a reason asking again can change. */
  private retryable(row: Row): boolean {
    if (row.state !== "held" || !RETRYABLE_HOLDS.has(row.reason ?? "")) return false;
    try { this.question(row); return true; } catch { return false; }
  }
  /**
   * M-3632: Needs you → "Try again" on a held question. It goes back to the queue and through the whole hand-off again:
   * consent and lifecycle here, then the Hub's begin lease (the Hub re-checks the asker, grant and message). Nothing is
   * delivered without that lease; a real refusal is held again.
   */
  retryHeld(attentionId: string): "queued" | "not-found" | "not-retryable" {
    const id = attentionId.startsWith("hold:") ? attentionId.slice(5) : attentionId;
    const row = this.row("id", id);
    if (!row || row.state !== "held") return "not-found";
    if (!this.retryable(row) || !this.currentFor(row)) return "not-retryable";
    if (!this.setState(row, "queued", ["held"], { reason: null, cid: null })) return "not-found";
    this.forgetRetry(row.id);
    try { this.auditRequired(row, "representative.retry", "completed"); }
    catch (err) { this.options.log("warn", "Hub audit append failed", { action: "representative.retry", err: String(err) }); }
    this.options.attentionChanged();
    this.pump();
    return "queued";
  }
  private readonly closing = new Map<string, Promise<HubHeldCloseOutcome>>();
  /** Owner confirmation only. A missing acknowledgement keeps the card; a repeat asks the Hub about the same id. */
  closeHeld(attentionId: string): Promise<HubHeldCloseOutcome> {
    const id = attentionId.startsWith("hold:") ? attentionId.slice(5) : attentionId;
    const pending = this.closing.get(id); if (pending) return pending;
    const run = this.closeHeldOnce(id).finally(() => this.closing.delete(id));
    this.closing.set(id, run); return run;
  }
  private async closeHeldOnce(id: string): Promise<HubHeldCloseOutcome> {
    const row = this.row("id", id);
    if (!row || row.state !== "held") return "not-found";
    const binding = this.options.binding(), link = this.options.link();
    if (this.closed || !binding.current() || !link?.current()) return "unavailable";
    if (!link.features?.has(HUB_QUESTION_CLOSE_CAPABILITY)) return "unsupported";
    try {
      this.options.db.transaction(() => {
        this.options.audit({ action: "representative.close-requested", result: "completed", messageId: row.message_id, exposureId: row.exposure_id }, this.options.db);
        if (!this.setState(row, "held", ["held"], { reason: "owner-close-pending" })) throw new HubProtocolError("stale");
      }).immediate();
      this.forgetRetry(row.id); this.options.attentionChanged();
      const result = await link.exchange({ v: 1, type: "question.close", requestId: randomUUID(), linkEpoch: link.linkEpoch,
        payload: { messageId: row.message_id, exposureId: row.exposure_id } }, "question.close-result");
      if (this.closed || !binding.current() || !link.current() || this.options.link() !== link || result.type !== "question.close-result") return "unavailable";
      const reply = validated(questionCloseResultSchema, result.payload);
      if (reply.messageId !== row.message_id) throw new HubProtocolError("conflict");
      this.options.db.transaction(() => {
        this.options.audit({ action: "representative.closed", result: "completed", messageId: row.message_id, exposureId: row.exposure_id, reasonCode: reply.outcome }, this.options.db);
        if (!this.setState(row, "released", ["held"], { reason: "owner-declined" })) throw new HubProtocolError("stale");
      }).immediate();
      this.options.attentionChanged(); return reply.outcome;
    } catch {
      // No blind question/answer resend; the next explicit close is idempotent on the Hub.
      this.options.attentionChanged(); return "unavailable";
    }
  }
  private forgetRetry(id: string): void {
    const wait = this.retries.get(id);
    if (wait?.timer) clearTimeout(wait.timer);
    this.retries.delete(id);
  }
  async close(): Promise<void> {
    this.closed = true;
    for (const id of [...this.retries.keys()]) this.forgetRetry(id);
    await this.receiptsTail;
  }
}
