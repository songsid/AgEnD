import { Cron } from "croner";
import { randomUUID } from "node:crypto";
import type { QuiescenceGate } from "../update-quiescence.js";
import { SchedulerDb } from "./db.js";
import type { Schedule, CreateScheduleParams, UpdateScheduleParams, SchedulerConfig, ScheduleRun, ScheduleRetry, ScheduleRetryDrop } from "./types.js";
import { validateTimezone } from "../config.js";

/** #1426: how a pending retry ended without running, reported for the escalation. */
export type RetryDroppedHandler = (schedule: Schedule, retry: ScheduleRetry, reason: ScheduleRetryDrop) => void;

/** #1995: where the scheduler says what happened to each tick (the fleet logger; pino's (fields, message) shape). */
export interface SchedulerLog {
  info(fields: Record<string, unknown>, message: string): void;
  warn(fields: Record<string, unknown>, message: string): void;
}
const NO_LOG: SchedulerLog = { info() {}, warn() {} };

export class Scheduler {
  /** #1426: an attempt waiting for a reset time gives the window this long to settle before it looks again. */
  static readonly RETRY_RESET_GRACE_MS = 60_000;
  /** #1426: with no reset time to wait for, the retry looks again this often. */
  static readonly RETRY_POLL_MS = 15 * 60_000;
  /** #1426: a 5h window resets within 5h; past this a retry is given up even if no next occurrence comes first. */
  static readonly RETRY_MAX_WAIT_MS = 5 * 60 * 60_000 + 15 * 60_000;
  /** Cap how far back we look for missed fires on init. Avoids dumping
   * dozens of "morning standup" pings on the user after a long outage,
   * while still recovering from short crashes/restarts. */
  private static readonly CATCHUP_WINDOW_MS = 24 * 60 * 60 * 1000;
  /** Node clamps larger setTimeout delays to 1ms. Re-arm long schedules in chunks. */
  private static readonly MAX_TIMEOUT_MS = 2_147_000_000;
  /** Admission failures leave one-shot schedules pending instead of losing their run. */
  private static readonly ONE_SHOT_FAILURE_RETRY_MS = 30_000;
  /** #1995: how often a running fleet looks for a cron occurrence that came due but never ran. */
  static readonly MISSED_TICK_CHECK_MS = 60_000;
  /**
   * #1995: how long (monotonic, measured by this process) an occurrence must have been due and not run before it counts
   * as missed. Croner's own timer re-checks at least every 30 s, so a late-but-real fire, even after a wall-clock jump,
   * wins well within this.
   */
  static readonly MISSED_TICK_GRACE_MS = 3 * 60_000;
  /**
   * #1995: an occurrence this recent (wall) may still be about to fire normally. The check's candidate is the latest
   * occurrence at least this old — a schedule every second or every minute, checked at any phase, still has one.
   */
  static readonly MISSED_TICK_SETTLE_MS = 30_000;
  /**
   * #1995: how many dealt-with occurrence ids each schedule remembers: the most recently handled, by handling order.
   * Not by wall time — one occurrence from a wrongly-set clock must not evict the real history.
   */
  private static readonly HANDLED_MAX = 1_500;

  readonly db: SchedulerDb;
  private jobs: Map<string, Cron> = new Map();
  private oneShotTimers: Map<string, ReturnType<typeof setTimeout>> = new Map();
  /** #1426: the timer of each schedule's pending retry. */
  private retryTimers: Map<string, ReturnType<typeof setTimeout>> = new Map();
  /** #1426: schedules whose in-flight run is a retry, and a regular occurrence held until that run settles. */
  private runningRetry = new Set<string>();
  private heldBehindRetry = new Map<string, string>();
  /** Set by shutdown: a callback settling afterwards must not touch the closed database. */
  private stopped = false;
  private onRetryDropped: RetryDroppedHandler;
  private onTrigger: (schedule: Schedule, runId: string, retry?: ScheduleRetry) => void | Promise<void>;
  private config: SchedulerConfig;
  private isValidInstance: (name: string) => boolean;
  /** IDs of schedules whose onTrigger is currently in flight; guards against
   * a manual trigger and a cron firing (or two cron fires) overlapping. */
  private executing = new Set<string>();
  /** S-244: while the barrier flag is up, a due occurrence is journaled and not started. Unset: today's run. */
  private quiescence: QuiescenceGate | null = null;
  setQuiescence(gate: QuiescenceGate | null): void { this.quiescence = gate; }
  /** True while some schedule is inside `runWithLock`. The barrier's idle check does not treat that as busy. */
  scheduleInRun(): boolean { return this.executing.size > 0; }
  private log: SchedulerLog;
  /**
   * #1995: the exact occurrences (run id → instant) this process has dealt with, per schedule — started a run of, or
   * skipped on purpose because the previous run was still in flight. Neither the tick nor the missed-tick check runs
   * one again. Exact ids, not a high-water mark: after the wall clock was wrong and corrected, an earlier occurrence
   * that never ran is still distinct and runs. Bounded: the HANDLED_MAX most recently handled.
   */
  private handled = new Map<string, Set<string>>();
  /**
   * #1995: when each cron schedule was armed in this process, by both clocks. Kept across reload(), which only
   * re-creates the timers: an occurrence lost to a reload at its due instant is still this registration's to run.
   * Reset when the schedule is created, edited or re-enabled; an occurrence before that is not caught up.
   */
  private armedSince = new Map<string, { wall: number; mono: number }>();
  /**
   * #1995: since when (monotonic ms) the check has seen this schedule with a due occurrence not run. Kept while any
   * stays unrun — a newer occurrence does not restart it, so a schedule every minute still reaches the grace — and
   * cleared once the latest occurrence is dealt with.
   */
  private missSeen = new Map<string, number>();
  private missTimer: ReturnType<typeof setTimeout> | null = null;
  /** #1995: when this process's scheduler started (both clocks): the earliest a repaired registration is armed from. */
  private startedAt: { wall: number; mono: number } | null = null;
  /**
   * #1995: schedules this process has seen disabled (in a reload or the check) and not yet seen enabled again. The first
   * time one is seen enabled — whichever path sees it, with or without a reload — it is armed afresh from that moment,
   * so nothing from while it was disabled is ever caught up.
   */
  private seenDisabled = new Set<string>();

  constructor(
    dbPath: string,
    onTrigger: (schedule: Schedule, runId: string, retry?: ScheduleRetry) => void | Promise<void>,
    config: SchedulerConfig,
    isValidInstance: (name: string) => boolean,
    onRetryDropped: RetryDroppedHandler = () => {},
    log: SchedulerLog = NO_LOG,
  ) {
    this.db = new SchedulerDb(dbPath);
    this.onTrigger = onTrigger;
    this.config = config;
    this.isValidInstance = isValidInstance;
    this.onRetryDropped = onRetryDropped;
    this.log = log;
  }

  init(): void {
    this.startedAt = { wall: Date.now(), mono: performance.now() };
    this.db.pruneOldRuns();
    // Catch-up first: an occurrence missed while the fleet was down supersedes the retry of an older one.
    this.runCatchUp();
    this.registerAllJobs("init");
    this.armMissedTickCheck();
  }

  /**
   * On startup, fire any schedule whose most recent expected run was missed
   * within the catch-up window. Only one catch-up fire per schedule — we
   * don't replay every missed minute of `* * * * *`. Schedules that haven't
   * been triggered yet use `created_at` as the reference point so a new
   * schedule registered while the daemon was down still gets caught up.
   */
  private runCatchUp(): void {
    const now = Date.now();
    const cutoff = now - Scheduler.CATCHUP_WINDOW_MS;
    for (const schedule of this.db.list()) {
      if (!schedule.enabled) continue;
      if (schedule.at) continue; // one-shots are registered directly below

      const refIso = schedule.last_triggered_at ?? schedule.created_at;
      // SQLite datetime('now') stores UTC without 'Z' suffix — append it for correct parsing
      const refMs = Date.parse(refIso.endsWith("Z") ? refIso : refIso + "Z");
      if (Number.isNaN(refMs)) continue;

      try {
        if (!schedule.cron) continue;
        const cron = new Cron(schedule.cron, { timezone: schedule.timezone });
        // Catch up only the first missed occurrence after the last recorded
        // run. Choosing the latest occurrence would replay stale channel work
        // after a long shutdown.
        const scheduled = cron.nextRun(new Date(refMs));
        if (!scheduled) continue;
        const scheduledMs = scheduled.getTime();
        if (scheduledMs > now) continue;     // not yet due
        if (scheduledMs < cutoff) continue;  // too old, don't spam
        if (this.executing.has(schedule.id)) continue;
        // The expected fire time stays stable if the process dies after outbox
        // commit but before last_triggered_at advances.
        this.runWithLock(schedule, scheduled.toISOString());
      } catch {
        // Bad cron expression or croner edge case — skip rather than crash init
        continue;
      }
    }
  }

  reload(): void {
    this.stopAllJobs();
    this.registerAllJobs("reload");
  }

  shutdown(): void {
    this.stopped = true;
    if (this.missTimer) { clearTimeout(this.missTimer); this.missTimer = null; }
    this.stopAllJobs();
    this.db.close();
  }

  create(params: CreateScheduleParams): Schedule {
    const tz = params.timezone ?? this.config.default_timezone;
    validateTimezone(tz, "timezone");
    this.validateTiming(params.cron, params.at, tz);

    // `__`-prefixed target names are reserved for fleet-internal use.
    if (params.target.startsWith("__")) throw new Error("Reserved target name");
    if (!this.isValidInstance(params.target)) {
      throw new Error(`Instance "${params.target}" not found in fleet config.`);
    }

    const schedule = this.db.create(params, this.config.max_schedules);
    this.registerJob(schedule, "create");
    return schedule;
  }

  list(target?: string): Schedule[] {
    return this.db.list(target);
  }

  get(id: string): Schedule | null {
    return this.db.get(id);
  }

  update(id: string, params: UpdateScheduleParams): Schedule {
    const existing = this.db.get(id);
    if (!existing) throw new Error(`Schedule "${id}" not found`);
    if (params.timezone !== undefined) {
      validateTimezone(params.timezone, "timezone");
    }
    if (params.cron !== undefined && params.at !== undefined) {
      throw new Error("cron and at are mutually exclusive");
    }
    const nextCron = params.cron !== undefined ? params.cron : params.at !== undefined ? null : existing.cron;
    const nextAt = params.at !== undefined ? params.at : params.cron !== undefined ? null : existing.at;
    this.validateTiming(nextCron, nextAt, params.timezone ?? existing.timezone);

    if (params.target !== undefined) {
      if (params.target.startsWith("__")) throw new Error("Reserved target name");
      if (!this.isValidInstance(params.target)) throw new Error(`Instance "${params.target}" not found in fleet config.`);
    }

    const updated = this.db.update(id, params);
    this.stopJob(id);
    // #1995: an edited or re-enabled schedule starts from now; nothing before the change is caught up.
    this.forget(id);
    if (updated.enabled) {
      this.registerJob(updated, "update");
    } else {
      this.markDisabled(id);
    }
    return updated;
  }

  delete(id: string): void {
    this.stopJob(id);
    this.forget(id);
    const retryTimer = this.retryTimers.get(id);
    if (retryTimer) { clearTimeout(retryTimer); this.retryTimers.delete(id); }
    this.db.delete(id);   // its pending retry goes with it (ON DELETE CASCADE)
  }

  trigger(id: string): void {
    const schedule = this.db.get(id);
    if (!schedule) throw new Error(`Schedule "${id}" not found.`);
    if (this.executing.has(id)) {
      throw new Error(`Schedule "${id}" is already running.`);
    }
    this.runWithLock(schedule);
  }

  /**
   * M-3770 §2.6 hand-back: run an occurrence the update barrier deferred, under the per-schedule lock, with its own run
   * id — unless the schedule was deleted or disabled, its target instance is gone, or it is running right now. A skip is
   * recorded in its run log. The caller journals `.started` before and `.acked` after, so a crash between them is
   * recorded as interrupted on the next walk, never run twice.
   */
  runDeferredOccurrence(scheduleId: string, runId: string, targetExists: (name: string) => boolean): "ran" | "skipped" {
    const schedule = this.db.get(scheduleId);
    if (!schedule) return "skipped";
    const skip = (why: string) => { this.db.recordRun(scheduleId, "skipped", `deferred run ${runId} not run after the update: ${why}`); return "skipped" as const; };
    if (!schedule.enabled) return skip("the schedule is disabled");
    if (!targetExists(schedule.target)) return skip(`its target ${schedule.target} no longer exists`);
    if (this.executing.has(scheduleId)) return skip("the schedule is running");
    this.runWithLock(schedule, runId);
    return "ran";
  }

  /** M-3770 §2.6: a deferred occurrence whose run had started when the update interrupted it — recorded, not run again. */
  recordInterruptedOccurrence(scheduleId: string, runId: string): void {
    if (!this.db.get(scheduleId)) return;
    this.db.recordRun(scheduleId, "interrupted", `run ${runId} was interrupted by an update and is not run again`);
  }

  /** Invoke onTrigger while holding the per-schedule lock. Cleans up when
   * the callback returns synchronously, throws, or settles a returned Promise. */
  private runWithLock(schedule: Schedule, runId: string = randomUUID(), retry?: ScheduleRetry): void {
    // #1426: any other run of the schedule — its next occurrence, a catch-up, a manual trigger — supersedes a pending
    // retry of an earlier occurrence: never run twice.
    if (!retry) {
      // …but the occurrence a pending retry already owns is not run again unlabelled: a one-shot timer after a restart,
      // or croner re-firing it after the wall clock was set back across it (#1433 review). The retry runs it.
      if (this.db.getRetry(schedule.id)?.run_id === runId) {
        this.log.info({ scheduleId: schedule.id, runId, reason: "owned_by_retry" }, "Schedule run not started");
        return;
      }
    }
    // S-244: the lock is held, then the flag. A hit returns before markHandled, so a one-shot row is not deleted.
    const gate = this.quiescence;
    if (gate?.armed()) {
      this.executing.add(schedule.id);
      try { gate.holdSchedule(schedule.id, runId); }
      finally { this.executing.delete(schedule.id); }
      return;
    }
    if (!retry) this.supersedeRetry(schedule, runId);
    // #1995: an occurrence instant (not a manual trigger's UUID) runs at most once per process, whoever starts it.
    if (!retry) this.markHandled(schedule.id, runId);
    this.executing.add(schedule.id);
    if (retry) this.runningRetry.add(schedule.id);
    const finish = (consumeOneShot = true) => {
      this.executing.delete(schedule.id);
      this.runningRetry.delete(schedule.id);
      // A callback settling after shutdown touches nothing: the database is closed (#1433 review).
      if (this.stopped) return;
      // #1426: a regular occurrence that came due while this retry was still running was held for it — it runs now.
      const held = this.heldBehindRetry.get(schedule.id);
      if (held !== undefined) {
        this.heldBehindRetry.delete(schedule.id);
        // The row is read in the callback itself, right before the run: a delete, disable or edit landing between this
        // finish and the callback is honoured, never run from a stale copy (#1433 review).
        queueMicrotask(() => {
          if (this.stopped || this.executing.has(schedule.id)) return;
          const current = this.db.get(schedule.id);
          if (current?.enabled) this.runWithLock(current, held);
        });
      }
      // #1426: a one-shot whose run was deferred stays until its retry has run or been given up.
      if (schedule.at && this.db.getRetry(schedule.id)) return;
      if (schedule.at) {
        // A one-shot is consumed after the delivery attempt settles, so
        // onTrigger can still record its run while the parent row exists. If
        // admission throws before its durable ACK, retain it and retry later.
        this.stopJob(schedule.id);
        if (consumeOneShot) {
          try { this.db.delete(schedule.id); } catch { /* scheduler may be shutting down */ }
        } else if (schedule.silent) {
          const pending = this.db.get(schedule.id);
          if (pending?.enabled) this.registerOneShot(pending, Scheduler.ONE_SHOT_FAILURE_RETRY_MS);
        } else {
          // Non-silent callbacks may already have posted a channel message
          // before a later bookkeeping step rejects. Re-running them could
          // duplicate that visible side effect; preserve the prior consume-on-
          // failure behavior for those schedules.
          try { this.db.delete(schedule.id); } catch { /* scheduler may be shutting down */ }
        }
      }
    };
    let result: void | Promise<void>;
    try {
      result = this.onTrigger(schedule, runId, retry);
    } catch (err) {
      this.log.warn({ scheduleId: schedule.id, runId, err: (err as Error)?.message ?? String(err) }, "Schedule run failed");
      finish(!schedule.silent);
      throw err;
    }
    if (result && typeof (result as Promise<void>).then === "function") {
      // #1995: a run that rejects used to end here without a trace — no run row and no log line.
      void (result as Promise<void>).then(() => finish(), (err: unknown) => {
        this.log.warn({ scheduleId: schedule.id, runId, err: (err as Error)?.message ?? String(err) }, "Schedule run failed");
        finish(!schedule.silent);
      });
    } else {
      finish();
    }
  }

  deleteByInstanceOrThread(instanceName: string, threadId: string | null): number {
    const affected = this.db.list().filter(
      (s) => s.target === instanceName || (threadId !== null && s.reply_thread_id === threadId),
    );
    for (const s of affected) {
      this.stopJob(s.id);
      this.forget(s.id);
    }
    return this.db.deleteByInstanceOrThread(instanceName, threadId);
  }

  recordRun(scheduleId: string, status: string, detail?: string): void {
    this.db.recordRun(scheduleId, status, detail);
  }

  getRuns(scheduleId: string, limit?: number): ScheduleRun[] {
    return this.db.getRuns(scheduleId, limit);
  }

  // ── #1426: the one retry of a rate-limit-deferred occurrence ──

  getRetry(scheduleId: string): ScheduleRetry | null {
    return this.db.getRetry(scheduleId);
  }

  /**
   * Arrange the one retry of an occurrence the rate limit deferred: due at the window's reset (plus a grace) when the
   * statusline gave one, else after RETRY_POLL_MS. It must come before its deadline — the schedule's next occurrence
   * after this one, or RETRY_MAX_WAIT_MS — or there is no retry: the deadline's kind says why.
   */
  deferForRetry(
    schedule: Schedule,
    runId: string,
    deferral: { deferredPct: number; resetsAtMs: number | null; nowMs?: number },
  ): ScheduleRetry | { dropped: ScheduleRetryDrop; retry: ScheduleRetry } {
    const nowMs = deferral.nowMs ?? Date.now();
    const next = this.nextOccurrenceAfter(schedule, runId, nowMs);
    const cap = nowMs + Scheduler.RETRY_MAX_WAIT_MS;
    const retry: ScheduleRetry = {
      schedule_id: schedule.id,
      run_id: runId,
      deferred_at_ms: nowMs,
      deferred_pct: deferral.deferredPct,
      resets_at_ms: deferral.resetsAtMs,
      due_at_ms: this.retryDueAt(deferral.resetsAtMs, nowMs),
      deadline_ms: next !== null && next < cap ? next : cap,
      deadline_kind: next !== null && next < cap ? "next_occurrence" : "cap",
    };
    if (retry.due_at_ms >= retry.deadline_ms) return { dropped: this.deadlineDrop(retry), retry };
    this.db.putRetry(retry);
    this.armRetry(retry);
    return retry;
  }

  /**
   * The retry found the limit still in force and must look again later (reset time unknown, or a new one learnt): the
   * same retry, re-armed — unless that would reach its deadline, which ends it.
   */
  postponeRetry(retry: ScheduleRetry, resetsAtMs: number | null, nowMs = Date.now()): ScheduleRetry | { dropped: ScheduleRetryDrop; retry: ScheduleRetry } {
    const next: ScheduleRetry = { ...retry, resets_at_ms: resetsAtMs, due_at_ms: this.retryDueAt(resetsAtMs, nowMs) };
    if (next.due_at_ms >= next.deadline_ms) {
      this.endRetry(retry);
      return { dropped: this.deadlineDrop(next), retry: next };
    }
    this.db.putRetry(next);
    this.armRetry(next);
    return next;
  }

  /**
   * The retry is running now (or was given up by the caller): remove it, first — a crash after this loses the retry
   * rather than running the occurrence twice. True when this call removed it. A one-shot it kept alive is consumed.
   */
  endRetry(retry: ScheduleRetry): boolean {
    const timer = this.retryTimers.get(retry.schedule_id);
    if (timer) { clearTimeout(timer); this.retryTimers.delete(retry.schedule_id); }
    // A one-shot it kept alive is NOT consumed here: the run in progress (its finish) or the drop path does that, after
    // its own bookkeeping — a parent row deleted first fails the run record's foreign key (#1433 review).
    return this.db.deleteRetry(retry.schedule_id, retry.run_id);
  }

  private retryDueAt(resetsAtMs: number | null, nowMs: number): number {
    return resetsAtMs !== null && resetsAtMs > nowMs ? resetsAtMs + Scheduler.RETRY_RESET_GRACE_MS : nowMs + Scheduler.RETRY_POLL_MS;
  }

  private deadlineDrop(retry: ScheduleRetry): ScheduleRetryDrop {
    return retry.deadline_kind === "next_occurrence" ? "superseded" : "expired";
  }

  /** The schedule's first regular occurrence after `runId` (a cron instant), at or after now; null for a one-shot. */
  private nextOccurrenceAfter(schedule: Schedule, runId: string, nowMs: number): number | null {
    if (!schedule.cron) return null;
    try {
      const cron = new Cron(schedule.cron, { timezone: schedule.timezone });
      // From the deferred occurrence's own instant (its run id), not from now: a catch-up of 13:00 at 14:20 still has
      // 14:00 as its boundary — already past, so no retry (#1433 review). A manual trigger's id is not an instant.
      const fromMs = Date.parse(runId);
      return cron.nextRun(new Date(Number.isFinite(fromMs) ? fromMs : nowMs))?.getTime() ?? null;
    } catch {
      return null;
    }
  }

  /** Another run of the schedule is starting: a pending retry of an earlier occurrence is superseded by it. */
  private supersedeRetry(schedule: Schedule, runId: string): void {
    const pending = this.db.getRetry(schedule.id);
    if (!pending || pending.run_id === runId) return;
    if (!this.endRetry(pending)) return;
    // The run about to start keeps a one-shot's row until it settles; the bookkeeping below can still record into it.
    this.reportDropped(schedule, pending, "superseded");
  }

  private reportDropped(schedule: Schedule, retry: ScheduleRetry, reason: ScheduleRetryDrop): void {
    try { this.onRetryDropped(schedule, retry, reason); } catch { /* the drop is already persisted; a failed notice must not break the timer or the run */ }
  }

  private consumeOneShotAfterRetry(scheduleId: string): void {
    const schedule = this.db.get(scheduleId);
    if (!schedule?.at || this.executing.has(scheduleId)) return;
    this.stopJob(scheduleId);
    try { this.db.delete(scheduleId); } catch { /* scheduler may be shutting down */ }
  }

  private armRetry(retry: ScheduleRetry): void {
    const existing = this.retryTimers.get(retry.schedule_id);
    if (existing) clearTimeout(existing);
    const delay = Math.max(0, retry.due_at_ms - Date.now());
    const timer = setTimeout(() => {
      this.retryTimers.delete(retry.schedule_id);
      if (delay > Scheduler.MAX_TIMEOUT_MS) { this.armRetry(retry); return; }   // a long wait, in chunks
      this.fireRetry(retry.schedule_id, retry.run_id);
    }, Math.min(delay, Scheduler.MAX_TIMEOUT_MS));
    this.retryTimers.set(retry.schedule_id, timer);
  }

  private fireRetry(scheduleId: string, runId: string): void {
    const retry = this.db.getRetry(scheduleId);
    if (!retry || retry.run_id !== runId) return;              // superseded or replaced meanwhile
    const schedule = this.db.get(scheduleId);
    if (!schedule || !schedule.enabled) { this.endRetry(retry); return; }
    if (Date.now() >= retry.deadline_ms) {
      // A deadline reached while waiting (a clock jump, a long suspend): never run at or after it.
      if (this.endRetry(retry)) {
        this.reportDropped(schedule, retry, this.deadlineDrop(retry));
        this.consumeOneShotAfterRetry(scheduleId);
      }
      return;
    }
    // The timer is monotonic, the due time wall clock: after the wall clock was set back, it is not due yet (#1433).
    if (Date.now() < retry.due_at_ms) { this.armRetry(retry); return; }
    if (this.executing.has(scheduleId)) {
      this.armRetry({ ...retry, due_at_ms: Date.now() + Scheduler.ONE_SHOT_FAILURE_RETRY_MS });
      return;
    }
    this.runWithLock(schedule, retry.run_id, retry);
  }

  private registerAllJobs(source: "init" | "reload"): void {
    for (const schedule of this.db.list()) {
      if (schedule.enabled) {
        this.registerJob(schedule, source);
      } else {
        // #1995: disabled outside this process (the CLI writes the database, then reloads): its tick history no longer
        // applies, so re-enabling it later never catches up an occurrence from while it was disabled.
        this.markDisabled(schedule.id);
      }
    }
    // #1426: pending retries survive a restart (and a reload): re-armed from what was persisted.
    for (const retry of this.db.listRetries()) this.armRetry(retry);
  }

  private registerJob(schedule: Schedule, source: "init" | "reload" | "create" | "update" | "repair"): void {
    if (schedule.at) {
      // (#1426: if its one occurrence was deferred, the pending retry owns it — runWithLock skips this timer's run.)
      this.registerOneShot(schedule);
      this.log.info({ scheduleId: schedule.id, source, at: schedule.at }, "One-shot schedule registered");
      return;
    }
    if (!schedule.cron) return;
    // Seen disabled since it was last armed: it is re-enabled now, and armed from now.
    if (this.seenDisabled.delete(schedule.id)) this.armedSince.delete(schedule.id);
    if (!this.armedSince.has(schedule.id)) this.armedSince.set(schedule.id, { wall: Date.now(), mono: performance.now() });
    const job = new Cron(schedule.cron, { timezone: schedule.timezone }, currentJob => {
      // currentRun() is callback wall-clock time, not the cron occurrence. A
      // delayed callback must still use the scheduled instant so restart
      // catch-up derives the same durable outbox key.
      const runId = this.cronRunAtOrBefore(currentJob, new Date())?.toISOString() ?? null;
      // #1995: one line per tick and one per tick that does not run, with the reason: "croner never fired" and "AgEnD
      // received the tick and dropped it" must be told apart from the log alone.
      this.log.info({ scheduleId: schedule.id, runId }, "Cron tick");
      const dropped = (reason: string) => this.log.info({ scheduleId: schedule.id, runId, reason }, "Cron tick not run");
      const current = this.db.get(schedule.id);
      if (!current) return dropped("schedule_missing");
      if (!current.enabled) return dropped("disabled");
      if (!runId) return dropped("no_occurrence");
      if (this.wasHandled(current.id, runId)) return dropped("already_ran");
      // Skip if a previous fire (or manual trigger) is still in flight —
      // avoids overlapping runs of the same schedule. A RETRY in flight is not a reason to lose this occurrence
      // (#1426): it is held and runs as soon as the retry settles (the retry stops at this occurrence, its deadline).
      if (this.executing.has(current.id)) {
        if (this.runningRetry.has(current.id)) {
          this.heldBehindRetry.set(current.id, runId);
          return dropped("held_behind_retry");
        }
        // Skipped on purpose, as before: overlapping runs are not started, and the check must not replay it later.
        this.markHandled(current.id, runId);
        return dropped("still_running");
      }
      this.runWithLock(current, runId);
    });
    this.jobs.set(schedule.id, job);
    // #1995: "registered, and when it will next fire" — so a missing tick can be told from a missing registration.
    let next: string | null = null;
    try { next = job.nextRun()?.toISOString() ?? null; } catch { /* the log line still says it was registered */ }
    this.log.info({ scheduleId: schedule.id, source, cron: schedule.cron, timezone: schedule.timezone, next }, "Cron schedule registered");
  }

  /** #1995: seen disabled: its tick history no longer applies, and its next enable is a new arming boundary. */
  private markDisabled(id: string): void {
    this.forget(id);
    this.seenDisabled.add(id);
  }

  /** #1995: the schedule was edited, re-enabled or deleted: its in-process tick history no longer applies. */
  private forget(id: string): void {
    this.seenDisabled.delete(id);
    this.handled.delete(id);
    this.armedSince.delete(id);
    this.missSeen.delete(id);
  }

  private wasHandled(id: string, runId: string): boolean {
    return this.handled.get(id)?.has(runId) === true;
  }

  /** Record an occurrence as dealt with (a manual trigger's UUID is not one); keep the HANDLED_MAX most recent. */
  private markHandled(id: string, runId: string): void {
    if (!Number.isFinite(Date.parse(runId))) return;
    let ids = this.handled.get(id);
    if (!ids) { ids = new Set(); this.handled.set(id, ids); }
    ids.delete(runId); ids.add(runId);                     // most recently handled last
    while (ids.size > Scheduler.HANDLED_MAX) ids.delete(ids.values().next().value as string);
  }

  private armMissedTickCheck(): void {
    if (this.stopped) return;
    this.missTimer = setTimeout(() => {
      this.missTimer = null;
      try { this.checkMissedTicks(); } catch (err) {
        this.log.warn({ err: (err as Error)?.message ?? String(err) }, "Missed-tick check failed");
      }
      this.armMissedTickCheck();
    }, Scheduler.MISSED_TICK_CHECK_MS);
  }

  /**
   * #1995: a cron occurrence that came due while this process was running, and was never run, gets the same single
   * catch-up the startup does. It counts as missed only once it has been due, and not run, for MISSED_TICK_GRACE_MS of
   * this process's own (monotonic) time — so a late but real tick still runs it, once: the run id is the occurrence
   * instant, and runWithLock starts each occurrence at most once.
   */
  private checkMissedTicks(nowMono: number = performance.now()): void {
    if (this.stopped) return;
    const now = Date.now();
    for (const schedule of this.db.list()) {
      if (!schedule.enabled || !schedule.cron || schedule.at) {
        if (!schedule.enabled) this.markDisabled(schedule.id); else this.missSeen.delete(schedule.id);
        continue;
      }
      if (this.seenDisabled.delete(schedule.id)) {
        // Re-enabled outside this process and no reload has said so: armed from now, as a reload would have done.
        this.forget(schedule.id);
        this.armedSince.set(schedule.id, { wall: now, mono: nowMono });
      }
      if (!this.jobs.has(schedule.id)) {
        // #1995: enabled in the database but no job in this process (a registration that never happened, or was lost).
        // Register it now, keeping every bit of state it already has: the run ids it handled and when it was armed.
        // Only one this process never armed gets a baseline: this scheduler's real start (both clocks), moved to its
        // creation when that is later — never earlier than either, and never a monotonic instant in the future.
        if (!this.armedSince.has(schedule.id)) {
          const createdMs = Scheduler.createdMs(schedule);
          const start = this.startedAt ?? { wall: now, mono: nowMono };
          const shift = Number.isFinite(createdMs) && createdMs > start.wall ? createdMs - start.wall : 0;
          this.armedSince.set(schedule.id, { wall: start.wall + shift, mono: Math.min(nowMono, start.mono + shift) });
        }
        this.log.warn({ scheduleId: schedule.id, cron: schedule.cron, armedFrom: new Date(this.armedSince.get(schedule.id)!.wall).toISOString() }, "Cron schedule was not registered — registering");
        try { this.registerJob(schedule, "repair"); } catch (err) {
          this.log.warn({ scheduleId: schedule.id, err: (err as Error)?.message ?? String(err) }, "Cron schedule could not be registered");
          continue;
        }
      }
      const armed = this.armedSince.get(schedule.id);
      if (armed === undefined) continue;
      let latest: Date | null;
      // The candidate: the latest occurrence that has settled (not the very latest, which croner may be running now).
      try { latest = this.cronRunAtOrBefore(new Cron(schedule.cron, { timezone: schedule.timezone }), new Date(now - Scheduler.MISSED_TICK_SETTLE_MS)); } catch { continue; }
      if (!latest) continue;
      const latestMs = latest.getTime(), runId = latest.toISOString();
      // Registration, expressed in today's wall clock: if the clock was set back since, the instant it was armed
      // moves back with it (wall now minus the monotonic time since), so an occurrence that comes due after the
      // registration still counts. One from before it (startup catch-up's, or while disabled) is not this check's.
      const armedAt = Math.min(armed.wall, now - (nowMono - armed.mono));
      // The row's own creation, as written, bounds it too. Whether it was written in today's wall clock or in one from
      // before the clock was set back cannot always be told: when it reads as already past, it is taken at its word (a
      // catch-up may then be missed, never invented). One that reads as still to come was written before the clock went
      // back; the baseline above, carried by the monotonic clock, decides alone.
      const createdMs = Scheduler.createdMs(schedule);
      const beforeCreated = Number.isFinite(createdMs) && createdMs <= now && latestMs <= createdMs;
      // Every run this process starts goes through runWithLock, which records its exact run id.
      if (this.wasHandled(schedule.id, runId) || latestMs <= armedAt || beforeCreated) { this.missSeen.delete(schedule.id); continue; }
      // A run still in flight: never start an overlapping one. The occurrence stays pending and runs once it settles.
      if (this.executing.has(schedule.id)) continue;
      const since = this.missSeen.get(schedule.id);
      if (since === undefined) { this.missSeen.set(schedule.id, nowMono); continue; }
      if (nowMono - since < Scheduler.MISSED_TICK_GRACE_MS) continue;
      // One catch-up per grace: the latest settled occurrence, under its own run id. Never a replay of every one missed.
      this.missSeen.delete(schedule.id);
      this.log.warn({ scheduleId: schedule.id, runId, lastTriggeredAt: schedule.last_triggered_at }, "Missed cron tick — catching up");
      this.runWithLock(schedule, runId);
    }
  }

  /** When the row was created, as its wall clock wrote it (an older row may lack the zone suffix: UTC). */
  private static createdMs(schedule: Schedule): number {
    const at = schedule.created_at;
    return Date.parse(at.endsWith("Z") || /[+-]\d{2}:\d{2}$/.test(at) ? at : at + "Z");
  }

  /** Return the latest actual cron occurrence at or before the observation. */
  private cronRunAtOrBefore(cron: Cron, observedAt: Date): Date | null {
    // Croner enumerates previous runs strictly before its reference and drops
    // milliseconds. Advance to the following whole second so an occurrence in
    // the observed second remains eligible, while never selecting a future
    // occurrence for seconds-based schedules.
    const exclusiveBoundary = Math.floor(observedAt.getTime() / 1_000) * 1_000 + 1_000;
    return cron.previousRuns(1, new Date(exclusiveBoundary))[0] ?? null;
  }

  private stopJob(id: string): void {
    const job = this.jobs.get(id);
    if (job) {
      job.stop();
      this.jobs.delete(id);
    }
    const timer = this.oneShotTimers.get(id);
    if (timer) {
      clearTimeout(timer);
      this.oneShotTimers.delete(id);
    }
  }

  private stopAllJobs(): void {
    for (const [, job] of this.jobs) {
      job.stop();
    }
    this.jobs.clear();
    for (const timer of this.oneShotTimers.values()) clearTimeout(timer);
    this.oneShotTimers.clear();
    for (const timer of this.retryTimers.values()) clearTimeout(timer);
    this.retryTimers.clear();
  }

  private registerOneShot(schedule: Schedule, retryDelayMs = 0): void {
    const atMs = this.parseAt(schedule.at!);
    const arm = () => {
      const current = this.db.get(schedule.id);
      if (!current || !current.enabled || !current.at) {
        this.oneShotTimers.delete(schedule.id);
        return;
      }
      const remaining = Math.max(atMs - Date.now(), retryDelayMs);
      if (remaining > Scheduler.MAX_TIMEOUT_MS) {
        const timer = setTimeout(arm, Scheduler.MAX_TIMEOUT_MS);
        this.oneShotTimers.set(schedule.id, timer);
        return;
      }
      const timer = setTimeout(() => {
        this.oneShotTimers.delete(schedule.id);
        const due = this.db.get(schedule.id);
        if (!due || !due.enabled || !due.at || this.executing.has(due.id)) return;
        this.runWithLock(due, new Date(atMs).toISOString());
      }, Math.max(0, remaining));
      this.oneShotTimers.set(schedule.id, timer);
    };
    arm();
  }

  private validateTiming(cron: string | null | undefined, at: string | null | undefined, timezone: string): void {
    const hasCron = typeof cron === "string" && cron.trim().length > 0;
    const hasAt = typeof at === "string" && at.trim().length > 0;
    if (hasCron === hasAt) {
      throw new Error("Exactly one of cron or at is required");
    }
    if (hasCron) {
      try {
        new Cron(cron!, { timezone });
      } catch (err) {
        throw new Error(`Invalid cron expression: ${(err as Error).message}`);
      }
      return;
    }
    this.parseAt(at!);
  }

  private parseAt(at: string): number {
    // Require an explicit UTC offset (or Z) so a fleet restart on a host with a
    // different local timezone cannot silently move the scheduled instant.
    if (!/T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(at)) {
      throw new Error("Invalid at datetime: use ISO-8601 with timezone offset");
    }
    const timestamp = Date.parse(at);
    if (!Number.isFinite(timestamp)) {
      throw new Error("Invalid at datetime: use ISO-8601 with timezone offset");
    }
    return timestamp;
  }
}
