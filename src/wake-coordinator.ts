/**
 * Phase 2b (docs/design/929-durable-outbox.md §3): the one
 * owner that wakes a paused target because durable work is waiting for it.
 *
 * Before this, the only code that woke a target for a queued cross-instance
 * message ran *after* the outbox pump had claimed the row, and the pump never
 * claims a target without a live daemon — so a marker-only paused instance
 * (paused across a fleet restart) was never woken: Bug1, the attempt_0
 * deadlock. The coordinator wakes first; the pump stays the only claimer and
 * only claims targets that are awake. Nothing here writes a pane or claims a
 * row.
 *
 * Active for targets whose `delivery_worker` is `wake_only` (the default
 * since #1129) or `on`; an explicit `off` leaves every path as it was.
 */
import { t } from "./locale.js";
import type { DeliveryWorkerMode } from "./types.js";
import type { OutboxDelivery } from "./delivery-outbox.js";
import { isOpenCodeLimit, type PauseReason } from "./pause-marker.js";

/** Row kinds that never warrant waking a target. Empty: every current kind asks for action (§1.2). */
export const PASSIVE_KINDS: ReadonlySet<string> = new Set<string>();
export const isWakeEligibleKind = (kind: string): boolean => !PASSIVE_KINDS.has(kind);

export const WAKE_BACKOFF_BASE_MS = 1_000;
export const WAKE_BACKOFF_MAX_MS = 60_000;
/** Consecutive wake failures before both topics are told, once per failure episode. */
export const WAKE_FAILURE_NOTICE_AFTER = 3;
/** Pre-claim lease length (mirrors instance-lifecycle PRECLAIM_LEASE_MS). */
export const PRECLAIM_WINDOW_MS = 120_000;
export const PARK_BASE_MS = 60_000;
export const PARK_MAX_MS = 30 * 60_000;
/** Queued work on an awake target that has not been claimed for this long is reported once (§1.4). */
export const CLAIM_BLOCK_NOTICE_MS = 5 * 60_000;
/**
 * #1641: queued work on an always-on target (no wake management) that the target is not taking — stuck, a dialog, a
 * login failure — is reported once after this long. Nobody else would say: the sender sees only `queued`.
 */
export const ALWAYS_ON_BLOCK_NOTICE_MS = 30 * 60_000;
/** How far `warm_cap` may be exceeded for leased work (§1.6). */
export const DEFAULT_WARM_OVERFLOW = 2;
export const WATCHDOG_INTERVAL_MS = 30_000;

export interface WakeCoordinatorDeps {
  mode(target: string): DeliveryWorkerMode;
  /**
   * Whether the outbox can be read now. False once its database is closed
   * (fleet shutdown, a test tearing down): the coordinator then does nothing,
   * and stops itself, instead of querying a closed connection.
   */
  available(): boolean;
  /** Rows still to deliver: queued, retry_wait, delivering, submission_started (created_seq order). */
  listPending(): OutboxDelivery[];
  isPaused(target: string): boolean;
  pauseReason(target: string): PauseReason | null;
  isRestarting(target: string): boolean;
  /** The single-flight lifecycle wake, marked as the coordinator's own. */
  wake(target: string): Promise<void>;
  /** Instances counted against warm_cap right now (running, not paused, not general). */
  residentNames(): string[];
  /** warm_cap; 0 or less means unlimited. */
  warmCap(): number;
  warmOverflow(): number;
  /** When the target was last woken or started for work (the pre-claim clock). */
  wokeAt(target: string): number | undefined;
  /** Why an awake target is not accepting input (dialog, auth hold…), or null. */
  notAcceptingReason(target: string): string | null;
  notifyTarget(target: string, text: string): void;
  /**
   * Run the outbox pump. A wake changes no outbox row, so nothing else would
   * tell the pump that the target it skipped while paused can be claimed now.
   */
  kickPump(): void;
  notifySender(source: string, text: string): void;
  now(): number;
  logger: { info(obj: object, msg: string): void; warn(obj: object, msg: string): void; debug?(obj: object, msg: string): void };
}

interface TargetState {
  failures: number;
  backoffUntil: number;
  lastError: string | null;
  failureNoticeSent: boolean;
  parkedUntil: number;
  parkLevel: number;
  parkReason: string | null;
  authNoticeSent: boolean;
  claimBlockNoticeSent: boolean;
  /** #1641: the always-on block notice was sent for the current episode (cleared once the target takes work again). */
  alwaysOnBlockNoticeSent?: boolean;
}

export class WakeCoordinator {
  private readonly states = new Map<string, TargetState>();
  /** Targets whose wake is in flight (a reservation each, counted against the hard cap). */
  private readonly reserved = new Map<string, symbol>();
  private scanTimer: ReturnType<typeof setTimeout> | null = null;
  private watchdog: ReturnType<typeof setInterval> | null = null;
  private stopped = false;

  constructor(private readonly deps: WakeCoordinatorDeps) {}

  start(): void {
    if (this.watchdog || this.stopped) return;
    this.watchdog = setInterval(() => this.scan(), WATCHDOG_INTERVAL_MS);
    this.watchdog.unref?.();
    this.kick();
  }

  stop(): void {
    this.stopped = true;
    if (this.watchdog) clearInterval(this.watchdog);
    if (this.scanTimer) clearTimeout(this.scanTimer);
    this.watchdog = null;
    this.scanTimer = null;
  }

  /** Schedule a scan soon (coalesced). Safe to call from any event. */
  kick(delayMs = 0): void {
    if (this.stopped) return;
    if (!this.deps.available()) { this.stop(); return; }
    if (this.scanTimer) {
      if (delayMs > 0) return;
      clearTimeout(this.scanTimer);
    }
    this.scanTimer = setTimeout(() => { this.scanTimer = null; this.scan(); }, Math.max(0, delayMs));
    this.scanTimer.unref?.();
  }

  private state(target: string): TargetState {
    let s = this.states.get(target);
    if (!s) {
      s = {
        failures: 0, backoffUntil: 0, lastError: null, failureNoticeSent: false,
        parkedUntil: 0, parkLevel: 0, parkReason: null, authNoticeSent: false, claimBlockNoticeSent: false,
      };
      this.states.set(target, s);
    }
    return s;
  }

  private active(target: string): boolean {
    return this.deps.mode(target) !== "off";
  }

  /**
   * The pump must not claim this target (§3.1, §1.4): it is paused, being
   * woken, or awake but not accepting input by the daemon's own account
   * (a dialog, a login failure, stuck). Called from the pump's claim
   * callback, in the same synchronous step that reads the daemon's bootId, so
   * the verdict and the claim are about the same daemon generation. A busy
   * (working) target is accepting: the manager's idle gate still waits it out.
   */
  blocksClaim(target: string): boolean {
    if (!this.active(target)) return false;
    return this.reserved.has(target) || this.deps.isPaused(target) || this.deps.notAcceptingReason(target) !== null;
  }

  isWaking(target: string): boolean {
    return this.reserved.has(target);
  }

  /** The last wake error, while the target is failing to wake (for the expiry reason). */
  wakeFailure(target: string): string | null {
    const s = this.states.get(target);
    return s && s.failures > 0 ? s.lastError : null;
  }

  isParked(target: string): boolean {
    return (this.states.get(target)?.parkedUntil ?? 0) > this.deps.now();
  }

  /**
   * A wake that did not come from here (an operator's /wake or wake_instance,
   * a user's channel message) *succeeded*. Park and backoff block only
   * automatic wakes, so such a wake always gets its one attempt (§1.6); only
   * its success lifts them. A failed attempt, or a refusal for capacity,
   * leaves the park and backoff exactly as they were. If the hold persists
   * after a successful wake, the park comes back on its next window with the
   * level kept (it is reset only by a delivery).
   */
  noteExternalWake(target: string): void {
    const s = this.states.get(target);
    if (!s) return;
    s.parkedUntil = 0;
    s.backoffUntil = 0;
    s.authNoticeSent = false;
  }

  /** A row for `target` was delivered: the hold is over, and so are the backoffs. */
  noteDelivered(target: string): void {
    const s = this.states.get(target);
    if (!s) return;
    s.failures = 0;
    s.lastError = null;
    s.failureNoticeSent = false;
    s.parkLevel = 0;
    s.parkedUntil = 0;
    s.parkReason = null;
    s.claimBlockNoticeSent = false;
    s.alwaysOnBlockNoticeSent = false;      // #1641: the target took work — the episode is over
  }

  /** Free warm slots under the hard cap, counting every target exactly once. */
  private freeSlots(): number {
    const cap = this.deps.warmCap();
    if (!Number.isInteger(cap) || cap <= 0) return Number.POSITIVE_INFINITY;
    const hard = cap + Math.max(0, this.deps.warmOverflow());
    // A reserved target is counted as reserved, never also as resident: its
    // promotion (reservation released once it is running) cannot double-count.
    const resident = this.deps.residentNames().filter(name => !this.reserved.has(name)).length;
    return hard - resident - this.reserved.size;
  }

  /** Synchronously take a slot for `target` (before any await). */
  tryReserve(target: string): symbol | null {
    if (this.reserved.has(target)) return null;
    if (this.freeSlots() <= 0) return null;
    const token = Symbol(target);
    this.reserved.set(target, token);
    return token;
  }

  /** Return exactly the slot `token` holds (idempotent). */
  release(target: string, token: symbol): void {
    if (this.reserved.get(target) === token) this.reserved.delete(target);
  }

  get reservedCount(): number {
    return this.reserved.size;
  }

  /**
   * One pass over the pending queue: wake what needs waking, park what will
   * not take work. Runs from timers, so it must never throw: an exception
   * there is uncaught and takes the whole fleet process down (e.g. a scan
   * landing after the outbox's database was closed). The next kick or the
   * watchdog retries.
   */
  scan(): void {
    if (this.stopped) return;
    if (!this.deps.available()) { this.stop(); return; }
    try {
      this.scanOnce();
    } catch (err) {
      this.deps.logger.warn({ err: err instanceof Error ? err.message : String(err) }, "Wake coordinator scan failed; will retry");
    }
  }

  private scanOnce(): void {
    const now = this.deps.now();
    const byTarget = new Map<string, OutboxDelivery[]>();
    const alwaysOn = new Map<string, OutboxDelivery[]>();
    for (const row of this.deps.listPending()) {
      const into = this.active(row.targetInstance) ? byTarget : alwaysOn;
      const list = into.get(row.targetInstance) ?? [];
      list.push(row);
      into.set(row.targetInstance, list);
    }
    for (const [target, rows] of alwaysOn) this.checkAlwaysOnTarget(target, rows, now);
    // #1641: a queue that emptied ended its episode too (the scan never visits a target with nothing pending).
    for (const [target, s] of this.states) if (s.alwaysOnBlockNoticeSent && !alwaysOn.has(target)) s.alwaysOnBlockNoticeSent = false;
    // Capacity is handed out oldest-work-first.
    const ordered = [...byTarget.entries()].sort((a, b) => a[1][0]!.createdSeq - b[1][0]!.createdSeq);
    let nextDue = Number.POSITIVE_INFINITY;
    let wakeableAwake = false;
    for (const [target, rows] of ordered) {
      const waiting = rows.filter(r => r.state === "queued" || r.state === "retry_wait");
      // §1.2: the whole queue decides, not only its head.
      if (!waiting.some(r => isWakeEligibleKind(r.kind))) continue;
      const s = this.state(target);
      if (this.deps.isPaused(target)) {
        s.claimBlockNoticeSent = false;
        if (this.reserved.has(target) || this.deps.isRestarting(target)) continue;
        const reason = this.deps.pauseReason(target);
        // No reset time. Preserve the queued rows until an explicit wake.
        if (isOpenCodeLimit(reason)) continue;
        if (reason === "auth" || reason === "stale_auth") {
          if (!s.authNoticeSent) {
            s.authNoticeSent = true;
            this.deps.notifyTarget(target, t(reason === "stale_auth" ? "delivery.wake_stale_auth" : "delivery.wake_auth", target, waiting.length));
          }
          continue;
        }
        if (s.parkedUntil > now) { nextDue = Math.min(nextDue, s.parkedUntil); continue; }
        if (s.backoffUntil > now) { nextDue = Math.min(nextDue, s.backoffUntil); continue; }
        this.startWake(target, waiting);
        continue;
      }
      s.authNoticeSent = false;
      wakeableAwake = true;
      this.checkAwakeTarget(target, s, rows, waiting, now);
    }
    if (Number.isFinite(nextDue)) this.kick(Math.max(1, nextDue - now));
    // Awake targets with work still waiting: make sure the pump looks again.
    if (wakeableAwake && !this.stopped) this.deps.kickPump();
  }

  /**
   * #1641: an always-on target is never woken or parked here, but its queued work can still be stuck behind it (the pump
   * does not claim for a target that is not accepting). Once the head has waited ALWAYS_ON_BLOCK_NOTICE_MS while the
   * target gives a reason, its topic is told once; the notice re-arms when the target takes work again.
   */
  private checkAlwaysOnTarget(target: string, rows: OutboxDelivery[], now: number): void {
    const s = this.state(target);
    const waiting = rows.filter(r => r.state === "queued" || r.state === "retry_wait");
    const inFlight = rows.some(r => r.state === "delivering" || r.state === "submission_started" || r.state === "reconciliation_pending");
    const reason = waiting.length && !inFlight ? this.deps.notAcceptingReason(target) : null;
    if (!reason) {
      s.alwaysOnBlockNoticeSent = false;
      return;
    }
    const head = waiting[0]!;
    const headAge = now - (head.createdAt ? Date.parse(head.createdAt) : now);
    if (s.alwaysOnBlockNoticeSent || headAge < ALWAYS_ON_BLOCK_NOTICE_MS) return;
    s.alwaysOnBlockNoticeSent = true;
    this.deps.logger.warn({ target, waiting: waiting.length, headAgeMs: headAge, reason }, "Queued work is waiting on an always-on target that is not taking it");
    this.deps.notifyTarget(target, t("delivery.wake_waiting", target, waiting.length, Math.round(headAge / 60_000), reason));
  }

  /**
   * An awake target with queued work: past its pre-claim window without the
   * work moving, it is parked (no automatic re-wake until the hold clears or
   * the park expires), and a long pre-claim block is reported once.
   */
  private checkAwakeTarget(target: string, s: TargetState, rows: OutboxDelivery[], waiting: OutboxDelivery[], now: number): void {
    const inFlight = rows.some(r => r.state === "delivering" || r.state === "submission_started" || r.state === "reconciliation_pending");
    if (inFlight) return;
    const head = waiting[0];
    const headCreated = head?.createdAt ? Date.parse(head.createdAt) : now;
    // Measured from whichever is later — the wake or the head row's admission —
    // so fresh work for a long-awake instance is not mistaken for a hold.
    const woke = this.deps.wokeAt(target);
    if (woke !== undefined && now - Math.max(woke, headCreated) >= PRECLAIM_WINDOW_MS && s.parkedUntil <= now) {
      const reason = this.deps.notAcceptingReason(target) ?? "queued work was not claimed within the pre-claim window";
      const span = Math.min(PARK_MAX_MS, PARK_BASE_MS * 2 ** s.parkLevel);
      s.parkLevel += 1;
      s.parkedUntil = now + span;
      s.parkReason = reason;
      this.deps.logger.warn({ target, reason, parkMs: span }, "Wake coordinator parked a target that is not taking its queued work");
    }
    const headAge = now - headCreated;
    if (!s.claimBlockNoticeSent && headAge >= CLAIM_BLOCK_NOTICE_MS) {
      const reason = this.deps.notAcceptingReason(target);
      if (reason) {
        s.claimBlockNoticeSent = true;
        this.deps.notifyTarget(target, t("delivery.wake_waiting", target, waiting.length, Math.round(headAge / 60_000), reason));
      }
    }
  }

  /**
   * Whether a wake completion must do nothing but return its slot: the
   * coordinator was stopped, or the outbox went away while the wake was in
   * flight (the coordinator stops itself then). Checked before any side
   * effect, so a late completion can never kick a pump at a closed database.
   */
  private fencedCompletion(): boolean {
    if (this.stopped) return true;
    if (!this.deps.available()) { this.stop(); return true; }
    return false;
  }

  private startWake(target: string, waiting: OutboxDelivery[]): void {
    const token = this.tryReserve(target);
    if (!token) {
      this.deps.logger.debug?.({ target, reserved: this.reserved.size }, "Wake deferred: no warm slot under the hard cap");
      return;
    }
    const s = this.state(target);
    this.deps.logger.info({ target, queued: waiting.length }, "Waking a paused target for queued durable work");
    // Completions are fenced on stop(): once stopped, a late settle only
    // returns its slot (exactly once) — no state change, notice or kick.
    this.deps.wake(target).then(() => {
      if (this.fencedCompletion()) return;
      this.deps.kickPump();
      s.failures = 0;
      s.backoffUntil = 0;
      s.lastError = null;
      s.failureNoticeSent = false;
    }, (err: unknown) => {
      if (this.fencedCompletion()) return;
      const message = err instanceof Error ? err.message : String(err);
      s.failures += 1;
      s.lastError = message;
      const delay = Math.min(WAKE_BACKOFF_MAX_MS, WAKE_BACKOFF_BASE_MS * 2 ** (s.failures - 1));
      s.backoffUntil = this.deps.now() + delay;
      this.deps.logger.warn({ target, failures: s.failures, retryInMs: delay, err: message }, "Wake for queued durable work failed; rows stay queued");
      if (s.failures >= WAKE_FAILURE_NOTICE_AFTER && !s.failureNoticeSent) {
        s.failureNoticeSent = true;
        const text = t("delivery.wake_failed", target, s.failures, waiting.length, message);
        this.deps.notifyTarget(target, text);
        for (const source of new Set(waiting.map(r => r.sourceInstance))) {
          if (source && source !== target && source !== "agend-system") this.deps.notifySender(source, text);
        }
      }
    }).catch((err: unknown) => {
      this.deps.logger.warn({ target, err: err instanceof Error ? err.message : String(err) }, "Wake coordinator completion handler failed");
    }).finally(() => {
      this.release(target, token);
      if (!this.stopped) this.kick();
    });
  }
}
