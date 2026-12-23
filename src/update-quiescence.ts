/**
 * M-3770 slice 2.2 (S-244): the quiescence barrier.
 *
 * The product rules are design #4480 §3.3 step 2. Where this file meets the journal, the files and the replay rules
 * are #4494's §2.6 helpers (`writeInboxItem`, `writeDeferred`, `listHandback`, `handbackAction`, `markHandback`,
 * `handbackSourceKey`, `writeCancel`). The fleet does not write a stage. Source-cleared note #4493 is the behavior
 * this code follows where it supersedes the stage sentences in merged #4490. A Hub or room row is durable and
 * encrypted in the member journal: its producer leaves it queued, and this module never copies that text. A copy
 * is only adapter or web ingress that never became a durable row.
 *
 * Nothing in the live installer calls this. Wiring it into `launchInstalledUpdate` before slice 2.5 would hold
 * messages and then install with today's updater. The flag defaults down, so every hook is a no-op until a caller
 * binds an attempt and the second check holds.
 */
import { join } from "node:path";
import { DEFAULT_MAX_IDLE_WAIT_HOURS } from "./update-settings.js";
import {
  advance, attemptDir, defaultJournalIo, finish, handbackAction, handbackSourceKey, listHandback, markHandback,
  substep, writeCancel, writeDeferred, writeInboxItem,
  type AttemptRecord, type HandbackEntry, type InboxSource, type JournalIo, type JournalRead, type Stage,
} from "./update-journal.js";

export const DEFAULT_MAX_IDLE_WAIT_MS = DEFAULT_MAX_IDLE_WAIT_HOURS * 60 * 60 * 1000;

/** §2.6 hand-back (rev 15): a held copy is admitted to the outbox as this kind, from this source; its dispatch delivers the
 *  journaled turn as it was (a person's turn stays a person's: never stamped with a `from_instance`). */
export const UPDATE_HANDBACK_COPY_KIND = "update_handback_copy";
export const UPDATE_HANDBACK_SOURCE = "update-handback";
/**
 * The human receipt of a held turn belongs to the fleet that held it (its manager boot and owner): a replay in the
 * restarted fleet can't re-bind it. So every `human_*` meta key is dropped — by prefix, so a receipt field added later
 * can't ride along stale (Fable #4536 design A.1) — and the turn arrives as a plain, unverifiable `[user:…]`: no hid, no
 * web:v. The old receipt is marked uncertain. Returns the stripped meta and the old receipt id, if any.
 */
export function stripHumanReceipt(meta: Record<string, unknown>): { meta: Record<string, unknown>; receiptId: string | null } {
  const receiptId = typeof meta.human_receipt_id === "string" ? meta.human_receipt_id : null;
  return { meta: Object.fromEntries(Object.entries(meta).filter(([key]) => !key.startsWith("human_") && !RECEIPT_DERIVED.has(key))), receiptId };
}
/** The two receipt-derived keys outside the `human_` prefix (FleetManager.humanReceiptPayload): the hid the agent is shown
 *  (`verification_id`, an hmsg id) and the web:v tag (`web_verified`). `web_guest` is recognition only and stays. */
const RECEIPT_DERIVED = new Set(["verification_id", "web_verified"]);

/** What the card offers again after a honoured cancel or an honoured idle timeout (§3.3 step 2.4). */
export const HONOURED_CANCEL_ACTIONS = ["Update now", "Keep waiting"] as const;
/** What the card says when a cancel is consumed after the snapshot (#4491 §2.6). */
export const TOO_LATE_CANCEL = "too late to cancel: the update is past the point of no return";

const AGENT_FENCE_SKIPS = new Set(["status", "cancel", "update", "card-cancel", "admin", "stop", "restart", "start", "service-install"]);
const SERVICE_LOCK = new Set(["stop", "restart", "start", "service-install"]);
const SLASH_CONTROL = /^\/(?:status|cancel|update|stop|restart)(?:@\S+)?(?:\s|$)/i;

/** Class Self, and both versions speak the transaction. Otherwise the caller stays on Phase 1. */
export function usesQuiescenceBarrier(tx: { txClass: string; from: number; to: number; vTx: number }): boolean {
  return tx.txClass === "Self" && tx.from >= tx.vTx && tx.to >= tx.vTx;
}

/** Control commands and admin edits are not agent turns. `/stop` and `/restart` are in this set too. */
export function skipsAgentFence(kind: string): boolean {
  return AGENT_FENCE_SKIPS.has(kind);
}

/**
 * The service lock (#4491 §3.4), as a reader of the journal. An open, unknown, or manual attempt refuses
 * `start` / `stop` / `restart` / `service install` (and chat `/stop` and `/restart`). `/status`, `/cancel`,
 * `/update`, the card's cancel, and an admin edit do not take that lock. A closing attempt has already released it.
 */
export function serviceCommandRefusal(read: JournalRead, kind: string): { refused: true; id: string; stage: string } | { refused: false } {
  if (!SERVICE_LOCK.has(kind)) return { refused: false };
  if (read.state === "open" || read.state === "manual") return { refused: true, id: read.attempt.id, stage: read.attempt.stage };
  if (read.state === "unknown") return { refused: true, id: "", stage: "unknown" };
  return { refused: false };
}

/**
 * What a state-writing command does after it takes the state lease and reads `current` (#4491 §4.2).
 * Refused while `current` names an open, unknown, or manual attempt. Admitted once `current` is gone.
 */
export function stateWriteRefused(read: JournalRead): boolean {
  return read.state === "open" || read.state === "unknown" || read.state === "manual";
}

export function cardAfterHonouredCancel(): { status: "waiting"; actions: readonly ["Update now", "Keep waiting"] } {
  return { status: "waiting", actions: HONOURED_CANCEL_ACTIONS };
}

/** The card is cancellable while the attempt is still `opened` (the wait, once published) or `barrier`. */
export function cancelAllowed(stage: Stage): boolean {
  return stage === "opened" || stage === "barrier";
}

export interface BarrierAgent {
  process: string;
  /** The daemon's own process status, for the paused-and-stopped skip `hubUpdateIdle` already uses. */
  daemonProcess?: string;
  /** M-5324: paused with nothing running: its pause has settled, or it was already paused when the fleet started. */
  asleep?: boolean;
  /** A wake of it is under way, whatever `process` reads: a cold wake clears the pause marker before its daemon exists. */
  wakeInFlight?: boolean;
  execution: string;
  phase?: string;
  workerBusy?: boolean;
  workerInFlight?: boolean;
  restartInFlight?: boolean;
  stopInFlight?: boolean;
  handOffInFlight?: boolean;
  ipcConnectInFlight?: boolean;
  pendingIdleGated?: boolean;
  webEchoTail?: boolean;
  workLease?: boolean;
  /** M-4446: the daemon holds a message in its paste queue (waiting for the CLI to start, or for its prompt). */
  pasteQueued?: boolean;
}

/**
 * One synchronous look at the fleet. `pending` is every outbox row `claimNext` could claim (queued or retry_wait,
 * not in flight), in any order. `scheduleInRun` is true when a schedule is already inside `runWithLock`: that is
 * not busy, and the check does not stop it.
 */
export interface BarrierSnapshot {
  pin: boolean;
  inPause: boolean;
  startupComplete: boolean;
  shuttingDown: boolean;
  reconcileInFlight: boolean;
  anotherClaim: boolean;
  scheduleInRun: boolean;
  outboxInFlight: boolean;
  agents: BarrierAgent[];
  pending: Array<{ deliveryId: string; createdSeq: number }>;
}

export type BarrierRefusal = "pin" | "pause" | "shutdown" | "reconcile" | "claim" | "starting";

/** Pin, pause, shutdown, a reconcile, another claim, and a fleet still starting refuse the attempt. They are not "busy". */
export function barrierRefusal(snap: BarrierSnapshot): BarrierRefusal | null {
  if (snap.pin) return "pin";
  if (snap.inPause) return "pause";
  if (snap.shuttingDown) return "shutdown";
  if (snap.reconcileInFlight) return "reconcile";
  if (snap.anotherClaim) return "claim";
  if (!snap.startupComplete) return "starting";
  return null;
}

/**
 * Sibling of `hubUpdateIdle`. The same agent loop, except `phase === "waiting"` counts as idle. A schedule already
 * inside `runWithLock` is not consulted: `scheduleInRun` does not fail this check.
 */
export function barrierIdle(snap: BarrierSnapshot): boolean {
  if (barrierRefusal(snap)) return false;
  if (snap.outboxInFlight) return false;
  for (const agent of snap.agents) {
    // A cold wake can clear the pause marker before it creates a daemon.
    if (agent.wakeInFlight) return false;
    if (agent.process === "stopped" || agent.process === "crashed") continue;
    if (agent.process === "paused" && (agent.daemonProcess === "stopped" || agent.daemonProcess === "crashed")) continue;
    if (agent.workerBusy || agent.workerInFlight) return false;
    if (agent.restartInFlight || agent.stopInFlight || agent.handOffInFlight || agent.ipcConnectInFlight) return false;
    if (agent.pendingIdleGated || agent.webEchoTail) return false;
    if (agent.workLease) return false;
    if (agent.pasteQueued) return false;
    if (agent.process === "paused" && agent.asleep) continue;
    if (agent.process !== "running") return false;
    if (agent.phase === "waiting") continue;
    if (agent.execution !== "idle") return false;
  }
  return true;
}

/**
 * M-5314: a manual update (a person's own start) never waits for agents to finish: working agents are interrupted, as a
 * restart interrupts them, and a pause window holds back only idle-waited and scheduled updates. Everything else that
 * refuses the attempt still does.
 */
export function manualRefusal(snap: BarrierSnapshot): BarrierRefusal | null {
  return barrierRefusal({ ...snap, inPause: false });
}

/**
 * M-5314: something is being handed over right now (a message to an agent, a reply to a channel, an agent's own restart or wake).
 * A manual update gives it a moment (update-idle-wait.ts waitForManualStart); the barrier itself doesn't refuse for it.
 * An agent working, or a message that waits for that agent to be idle, is not a hand-off.
 */
export function handOffUnderWay(snap: BarrierSnapshot): boolean {
  return snap.outboxInFlight || snap.agents.some(agent => {
    if (agent.wakeInFlight) return true;
    if (agent.process === "stopped" || agent.process === "crashed") return false;
    if (agent.process === "paused" && (agent.daemonProcess === "stopped" || agent.daemonProcess === "crashed")) return false;
    return !!(agent.workerInFlight || agent.restartInFlight || agent.stopInFlight || agent.handOffInFlight || agent.ipcConnectInFlight
      || agent.webEchoTail || agent.pasteQueued);
  });
}

/** A pane payload that would start or continue an agent turn. Schedule triggers and control commands are not. */
export function isAgentTurn(payload: Record<string, unknown>): boolean {
  const type = typeof payload.type === "string" ? payload.type : "";
  if (type === "fleet_schedule_trigger" || type.endsWith("_response")) return false;
  const content = typeof payload.content === "string" ? payload.content.trim() : "";
  if (SLASH_CONTROL.test(content)) return false;
  return type === "fleet_inbound" || type === "raw_paste" || type === "steer" || type === "user_message";
}

export function turnSource(payload: Record<string, unknown>): InboxSource {
  const meta = payload.meta && typeof payload.meta === "object" ? payload.meta as Record<string, unknown> : {};
  if (meta.from_display === "Hub" || meta.source === "hub") return "hub";
  if (meta.source === "web") return "web";
  return "adapter";
}

/**
 * The four commit points call this. Unarmed, every method allows the write. Armed, a claim or a turn is journaled
 * and not committed; a task claim is refused and is not a file.
 */
export interface QuiescenceGate {
  armed(): boolean;
  /** True: do not claim. A delivery id already in the sequence is not written again. */
  holdOutboxClaim(deliveryId: string, createdSeq: number): boolean;
  /** True: the occurrence is deferred. Do not call `onTrigger`, `markHandled`, or delete the row. */
  holdSchedule(scheduleId: string, runId: string): boolean;
  /** True: do not write the claim. Nothing is journaled. */
  holdTaskClaim(): boolean;
  /** After `admitDurableDelivery` inserts a row. The row stays; this writes a reference. */
  noteAdmission(deliveryId: string, createdSeq: number): void;
  /**
   * True: an adapter or web turn was journaled as a copy and must not be sent.
   * A Hub or room payload is not a copy. The producer leaves that row queued, and the caller must not send it.
   */
  commitTurn(payload: Record<string, unknown>, target: string): boolean;
  /**
   * True (the trial's hold only, Fable part 3 (a)): nothing durable is admitted — a rollback restores the outbox from the
   * snapshot and would lose a row taken now after its sender was told "accepted". The source is answered "retry".
   */
  refusesAdmission?(): boolean;
}

/** The trial refuses a durable admission; every source turns it into its own retryable answer (HTTP: 503 + Retry-After). */
export const UPDATE_TRIAL_REFUSAL = "update-trial";
export const UPDATE_TRIAL_RETRY_SECONDS = 10;
export function updateTrialRefusal(): Error & { code: string; retryAfterMs: number } {
  return Object.assign(new Error("AgEnD is updating; try again shortly"), { code: UPDATE_TRIAL_REFUSAL, retryAfterMs: UPDATE_TRIAL_RETRY_SECONDS * 1000 });
}

/**
 * §2.3 / §2.6 (rev 15, Fable #4536): when the fleet walks the hand-back — keyed on durable facts, never on the latest
 * substep (a re-restart of the old fleet journals `start-planned`/`start-acknowledged` while the wait goes on): the
 * attempt's history in its way-back stage has `restart-old` and lacks `hand-back`, and this fleet (`own`: its handoff
 * nonce and pid) is that stage's consumed, not-dead generation. A stale or replaced old fleet never walks.
 * - `abandoning`: the `old` generation (the fleet that never stopped, or abandon's restart of it);
 * - `rolling-back` (S-261, the #5177 proof run; design §10 "on a rollback… through the existing hand-back"): the
 *   `rollback` generation — the previous version restarted after a trial that didn't prove itself takes the attempt's
 *   held inbox (the old fleet's items and the trial's) and deferred jobs back, the same way.
 */
export function handbackDue(attempt: AttemptRecord, own: { nonce: string; pid: number }): boolean {
  const gen = attempt.stage === "abandoning" ? "old" : attempt.stage === "rolling-back" ? "rollback" : null;
  if (!gen) return false;
  const steps = attempt.history.filter(h => h.stage === attempt.stage).map(h => h.substep);
  if (!steps.includes("restart-old") || steps.includes("hand-back")) return false;
  const fleets = (Array.isArray(attempt.fleets) ? attempt.fleets : []) as { gen: string; nonce: string; pid?: number; consumed?: boolean; dead?: boolean }[];
  return fleets.some(g => g.gen === gen && g.nonce === own.nonce && g.consumed === true && !g.dead && g.pid === own.pid);
}

export interface HandbackPorts {
  log(fields: { deliveryId: string; seq: number }, message: string): void;
  lookup(deliveryId: string): { state: string; target: string } | null;
  /** Claim this delivery id only. `ineligible` holds later entries for that same target. */
  claim(deliveryId: string): "claimed" | "ineligible" | "settled" | "missing";
  /** One insert under `sourceKey` for `target`. A replay returns the row the first insert created. null: the target
   *  instance no longer exists (logged and acknowledged by the walk; no row nobody can drain). */
  admitCopy(sourceKey: string, body: unknown, target: string, keepReceipt?: boolean): { deliveryId: string } | null;
  runDeferred(job: { scheduleId: string; runId: string }): void;
  recordInterrupted(job: { scheduleId: string; runId: string }): void;
}

export type WaitResult = "ready" | "timeout" | "not-idle";

export interface WaitOpts {
  maxMs: number;
  pollMs: number;
  idle: () => boolean;
  sleep: (ms: number) => Promise<void>;
  now?: () => number;
  /** One look, no sleep. */
  once?: boolean;
}

/**
 * The updater's close when the second check is busy or refused (#4493). The fleet was not stopped, so `restart-old`
 * finds it running, hand-back has no files, and `finish` clears `current`. The fleet does not call this; the updater
 * does, and only after the flag is already down.
 */
export function closeUnusedAttempt(home: string, attempt: AttemptRecord, io: JournalIo = defaultJournalIo): AttemptRecord {
  if (attempt.stage !== "opened" && attempt.stage !== "barrier" && attempt.stage !== "abandoning") {
    throw new Error(`attempt ${attempt.id} is ${attempt.stage}; a busy check closes opened or barrier`);
  }
  let next = attempt.stage === "abandoning" ? attempt : advance(home, attempt, "abandoning", { note: "fleet was not idle" }, io);
  next = substep(home, next, "restart-old", io);
  next = substep(home, next, "hand-back", io);
  return finish(home, next, { kind: "abandoned", reason: "fleet was not idle" }, io);
}

export class QuiescenceBarrier implements QuiescenceGate {
  private flag = false;
  /** Armed by `armTrial`: the trial fleet's hold. */
  private trial = false;
  /**
   * The copies this barrier (this process, this boot) journaled: at the commit they keep their human receipts (§10.4)
   * — every other copy (the old fleet's, or any from before a crash) is admitted stripped.
   */
  private ownCopies = new Set<number>();
  private seq = 0;
  private seen = new Set<string>();
  /** Deferred occurrences already on this attempt, so a re-offered run is not written twice. */
  private deferred = new Set<string>();
  private attempt: AttemptRecord | null = null;

  constructor(private readonly home: string, private readonly io: JournalIo = defaultJournalIo) {}

  armed(): boolean { return this.flag; }
  attemptId(): string | null { return this.attempt?.id ?? null; }

  /** The updater has published `opened`. Reloads the sequence already on disk so a retry does not renumber it. */
  bind(attempt: AttemptRecord): void {
    this.attempt = attempt;
    const entries = listHandback(this.home, attempt.id, this.io);
    this.seq = entries.reduce((max, entry) => Math.max(max, entry.seq), 0);
    this.seen.clear();
    this.deferred.clear();
    for (const entry of entries) {
      if (entry.kind === "inbox" && entry.item.kind === "reference") this.seen.add(entry.item.deliveryId);
      if (entry.kind === "deferred") this.deferred.add(`${entry.job.scheduleId}\0${entry.job.runId}`);
    }
  }

  /**
   * Fence and check again, with no await. The flag is set, the predicate runs, and only then does this return.
   * Busy or refused: the flag is cleared before any file is written. Idle: the outbox prefix is written while the
   * attempt is still `opened`, and the flag stays up. This does not advance the stage.
   * `manual` (M-5314): a person started this update, so working agents and a pause window don't refuse it.
   */
  secondCheck(snap: BarrierSnapshot, manual = false): "held" | "busy" | "refused" {
    if (!this.attempt) throw new Error("no attempt is bound");
    if (this.attempt.stage !== "opened") throw new Error(`the prefix is written at opened, not ${this.attempt.stage}`);
    if (this.flag) throw new Error("the fence is already up");
    this.flag = true;
    const refusal = manual ? manualRefusal(snap) : barrierRefusal(snap);
    if (refusal || (!manual && !barrierIdle(snap))) {
      this.flag = false;
      return refusal ? "refused" : "busy";
    }
    const rows = [...snap.pending].sort((a, b) => a.createdSeq - b.createdSeq || (a.deliveryId < b.deliveryId ? -1 : a.deliveryId > b.deliveryId ? 1 : 0));
    for (const row of rows) this.rememberReference(row.deliveryId, row.createdSeq);
    return "held";
  }

  /** The unfenced wait. The flag stays down, so a message that arrives here is delivered. */
  async waitForCandidate(opts: WaitOpts): Promise<WaitResult> {
    if (this.flag) throw new Error("the fence is already up");
    if (opts.once) return opts.idle() ? "ready" : "not-idle";
    const clock = opts.now ?? Date.now;
    const start = clock();
    for (;;) {
      if (opts.idle()) return "ready";
      const left = opts.maxMs - (clock() - start);
      if (left <= 0) return "timeout";
      await opts.sleep(Math.min(opts.pollMs, left));
    }
  }

  /**
   * Trial mode (wiring part 3; design update-wiring-m3770.md §5, §10.4): the trial fleet holds from its start, before any
   * ingress opens, with no second check — it runs no agents. It continues the attempt's ONE inbox sequence after the old
   * fleet's last file, so a commit walks the old fleet's held items first, then the trial's. Only non-durable ingress is
   * journaled (adapter and web turns, as copies; occurrences, as deferred); durable outbox rows just stay queued.
   */
  armTrial(attempt: AttemptRecord): void {
    if (attempt.stage !== "trial" && attempt.stage !== "proving") throw new Error(`a trial holds in trial or proving, not ${attempt.stage}`);
    if (this.flag) throw new Error("the fence is already up");
    this.bind(attempt);
    this.trial = true;
    this.flag = true;
  }

  /**
   * Part 4's resume after a crash in committing (§7): the restarted fleet holds as the trial did — turns copied,
   * occurrences deferred, claims held — until its commit delivers the inbox. Admissions are not refused: the commit
   * is decided, nothing rolls back.
   */
  armCommit(attempt: AttemptRecord): void {
    if (attempt.stage !== "committing") throw new Error(`a resumed commit holds in committing, not ${attempt.stage}`);
    if (this.flag) throw new Error("the fence is already up");
    this.bind(attempt);
    this.flag = true;
  }

  /** `leaveTrial` (part 4): admissions open again; the hold itself stays until the inbox is delivered. */
  endTrial(): void { this.trial = false; }

  /** Is `seq` a copy this barrier journaled (its receipt is this boot's)? */
  ownCopy(seq: number): boolean { return this.ownCopies.has(seq); }

  holdOutboxClaim(deliveryId: string, createdSeq: number): boolean {
    if (!this.flag) return false;
    if (this.trial) return true;                                     // stays queued; it was admitted before the trial
    this.rememberReference(deliveryId, createdSeq);
    return true;
  }

  holdSchedule(scheduleId: string, runId: string): boolean {
    if (!this.flag) return false;
    if (!this.attempt) throw new Error("no attempt is bound");
    const key = `${scheduleId}\0${runId}`;
    if (this.deferred.has(key)) return true;
    const seq = this.seq + 1;
    writeDeferred(this.home, this.attempt.id, seq, { scheduleId, runId }, this.io);
    this.seq = seq;
    this.deferred.add(key);
    return true;
  }

  holdTaskClaim(): boolean { return this.flag; }

  refusesAdmission(): boolean { return this.flag && this.trial; }

  noteAdmission(deliveryId: string, createdSeq: number): void {
    if (!this.flag || this.trial) return;
    this.rememberReference(deliveryId, createdSeq);
  }

  commitTurn(payload: Record<string, unknown>, target: string): boolean {
    if (!this.flag || !isAgentTurn(payload)) return false;
    // Hub and room text stays in the member journal, encrypted, and only while that row is queued.
    if (turnSource(payload) === "hub") return false;
    if (!this.attempt) throw new Error("no attempt is bound");
    const seq = this.seq + 1;
    writeInboxItem(this.home, this.attempt.id, seq, turnSource(payload), { kind: "copy", body: payload, target }, this.io);
    this.seq = seq;
    this.ownCopies.add(seq);
    return true;
  }

  /**
   * The card action `cancel`, only while the attempt is cancellable. Writing the marker does not abandon.
   * `by` is the card's display label, the same kind Phase 1 stores on `lastAnswer.by`.
   */
  requestCancel(attempt: AttemptRecord, cancel: { reason: string; by: string }): boolean {
    if (!cancelAllowed(attempt.stage)) return false;
    const path = join(attemptDir(this.home, attempt.id), "cancel");
    if (this.io.read(path) !== null) return false;
    writeCancel(this.home, attempt.id, cancel, this.io);
    return true;
  }

  /**
   * Hand-back, only while `handbackDue` (the abandon driver has restarted this fleet as the old generation and waits for
   * its acks). Reconciles each entry with durable state before doing it again, and writes `.acked` only after that
   * effect. A missing reference is logged, acknowledged, and the walk continues. An ineligible row holds later entries
   * for the same target only.
   */
  runHandback(attempt: AttemptRecord, ports: HandbackPorts, own: { nonce: string; pid: number }): { walked: boolean; acked: number } {
    if (!handbackDue(attempt, own)) return { walked: false, acked: 0 };
    return this.walk(attempt, ports, "all", () => false);
  }

  /**
   * Part 4's `deliverInbox` (§5): in committing, the new fleet admits the attempt's ONE inbox in order — the old fleet's
   * held items, then the trial's — as hand-back copies and references; deferred occurrences are `runDeferred`'s. A copy
   * keeps its receipt only when `keep(seq)` (this process journaled it in its trial); the rest are stripped (#4541).
   */
  runCommitInbox(attempt: AttemptRecord, ports: HandbackPorts, keep: (seq: number) => boolean): { walked: boolean; acked: number } {
    if (attempt.stage !== "committing") return { walked: false, acked: 0 };
    return this.walk(attempt, ports, "inbox", keep);
  }

  /** Part 4's `runDeferred`: the held occurrences, once each, after the inbox. */
  runCommitDeferred(attempt: AttemptRecord, ports: HandbackPorts): { walked: boolean; acked: number } {
    if (attempt.stage !== "committing") return { walked: false, acked: 0 };
    return this.walk(attempt, ports, "deferred", () => false);
  }

  private walk(attempt: AttemptRecord, ports: HandbackPorts, which: "all" | "inbox" | "deferred", keep: (seq: number) => boolean): { walked: boolean; acked: number } {
    const entries = listHandback(this.home, attempt.id, this.io).filter(e => which === "all" || (which === "inbox" ? e.kind === "inbox" : e.kind === "deferred"));
    const held = new Set<string>();
    let acked = 0;
    const acknowledge = (entry: HandbackEntry) => { markHandback(entry, "acked", this.io); acked += 1; };
    for (const entry of entries) {
      const action = handbackAction(entry);
      if (action === "skip") continue;
      if (entry.kind === "deferred") {
        if (action === "record-interrupted") { ports.recordInterrupted(entry.job); acknowledge(entry); continue; }
        markHandback(entry, "started", this.io);
        ports.runDeferred(entry.job);
        acknowledge(entry);
        continue;
      }
      let deliveryId = entry.item.kind === "reference" ? entry.item.deliveryId : "";
      if (action === "admit-then-claim" && entry.item.kind === "copy") {
        const admitted = ports.admitCopy(handbackSourceKey(attempt.id, entry.seq), entry.item.body, entry.item.target, keep(entry.seq));
        if (!admitted) {
          ports.log({ deliveryId: "", seq: entry.seq }, `hand-back copy's target ${entry.item.target} no longer exists; acknowledging and continuing`);
          acknowledge(entry);
          continue;
        }
        deliveryId = admitted.deliveryId;
      }
      if (!deliveryId) throw new Error(`hand-back entry ${entry.seq} has no delivery`);
      const row = ports.lookup(deliveryId);
      if (!row) {
        ports.log({ deliveryId, seq: entry.seq }, "hand-back reference has no outbox row; acknowledging and continuing");
        acknowledge(entry);
        continue;
      }
      if (held.has(row.target)) continue;
      if (row.state === "queued" || row.state === "retry_wait") {
        const result = ports.claim(deliveryId);
        if (result === "ineligible") { held.add(row.target); continue; }
        if (result === "missing") {
          ports.log({ deliveryId, seq: entry.seq }, "hand-back reference has no outbox row; acknowledging and continuing");
          acknowledge(entry);
          continue;
        }
      }
      acknowledge(entry);
    }
    return { walked: true, acked };
  }

  /** A reference, once. The journal sequence is the barrier's own counter; `createdSeq` stays the outbox's. */
  private rememberReference(deliveryId: string, createdSeq: number): void {
    if (!this.attempt) throw new Error("no attempt is bound");
    if (this.seen.has(deliveryId)) return;
    const seq = this.seq + 1;
    writeInboxItem(this.home, this.attempt.id, seq, "outbox", { kind: "reference", deliveryId, createdSeq }, this.io);
    this.seq = seq;
    this.seen.add(deliveryId);
  }
}
