import type { PaneObservation } from "./pane-port.js";
import type { ChildProcess } from "node:child_process";
import { spawn } from "./child-process.js";
import { EventEmitter } from "node:events";
import { StringDecoder } from "node:string_decoder";
import { randomUUID } from "node:crypto";
import type { Logger } from "./logger.js";
import { tmuxBinary, tmuxConfArgs, tmuxEnvOption, tmuxSocket } from "./tmux-binary.js";
import { measureSyncWork } from "./sync-work-attribution.js";
import { TmuxReadLane, TmuxReadError, TMUX_READ_MAX_BYTES, tmuxReadArgs, tmuxCommandToken,
  type TmuxReadQuery, type TmuxReadPort } from "./tmux-read.js";

export interface TmuxPaneOutputEvent {
  paneId: string;
  windowId?: string;
  at: number;
}

export const CONTROL_SAFETY_SWEEP_MS = 60_000;
/**
 * The sweep's listeners — one per daemon, each capturing and evaluating its pane —
 * are spread over this much of the period instead of all running in one tick (#1402): measured live, that one tick was
 * 150–860 ms of unbroken spawning under normal load and 1–2.5 s when the host was busy (#1235). Half the period, so a
 * sweep's last slot is always well before the next sweep starts.
 */
export const CONTROL_SAFETY_SWEEP_SPREAD_MS = CONTROL_SAFETY_SWEEP_MS / 2;

/**
 * Consecutive `list-panes` failures before a window's registration is dropped.
 * More than one because tmux fails transiently under load, and unregistering a
 * live window would silence the output events its daemon depends on.
 */
const RESOLVE_FAILURES_BEFORE_DROP = 3;

/**
 * How often a lost window (one that stopped resolving) is retried, at most, while a caller asks about it. Retries are
 * on demand only — nothing re-resolves a lost window on reconnect — so a dead window that nobody asks about costs
 * nothing, and a live one that comes back is picked up within this long of the next question.
 */
const LOST_WINDOW_RETRY_MS = 5_000;

interface Attachment {
  proc: ChildProcess;
  retired: boolean;
  released: boolean;
  ready: boolean;
  attachGuard: string | null;
  decoder: StringDecoder;
  pending: string;
  timer?: ReturnType<typeof setTimeout>;
}

interface ControlRead {
  owner: Attachment;
  nonce: string;
  guard: string | null;
  lines: string[];
  bytes: number;
  deadline: number;
  timer: ReturnType<typeof setTimeout>;
  resolve: (output: string) => void;
  reject: (error: unknown) => void;
  /**
   * Past its deadline (#1490): the caller has been answered (and falls back to a one-shot read), but the command is
   * still in tmux's queue, so its frame is drained here before the stream can carry another read.
   */
  abandoned?: boolean;
}

const FRAME_OVERHEAD_BYTES = 64 * 1024;
const RECONNECT_MS = 2_000;
/**
 * How long an abandoned read's frame may take to arrive before the attachment is retired (#1490). One slow read used
 * to retire the whole control client at its 2 s attempt deadline, wiping every pane's observations; a read that is
 * merely slow under load now costs only its own fallback, and only a stream that stays silent this long is retired.
 */
const CONTROL_DRAIN_MS = 10_000;

/** A window's own list of panes, one id per line: its first. A split window's whole list must never pass for one id. */
function firstPane(output: string): string | null {
  for (const line of output.split("\n")) if (/^%\d+$/.test(line.trim())) return line.trim();
  return null;
}

/**
 * Persistent tmux control mode client that monitors %output events
 * to detect per-pane idle state. One instance per tmux session.
 *
 * Usage:
 *   const ctrl = new TmuxControlClient("agend", 2000, logger);
 *   ctrl.start();
 *   await ctrl.waitForIdle("@5");  // wait until window @5 is idle
 *   tmux.pasteText(msg);
 */
export class TmuxControlClient extends EventEmitter implements TmuxReadPort, PaneObservation {
  /** A retired child still owns this slot until exit/close proves it is gone. */
  private attachment: Attachment | null = null;
  private activeRead: ControlRead | null = null;
  private reconnectAfter = 0;
  private readonly socket = tmuxSocket();
  private readonly reads: TmuxReadLane;
  private registrationSerial = 0;
  private registrationTokens = new Map<string, number>();
  private lastOutputAt = new Map<string, number>();  // wall-clock (Date.now) for hasOutputSince
  private lastOutputAtMono = new Map<string, number>(); // monotonic (mono) for isIdle // paneId → timestamp
  private paneToWindow = new Map<string, string>();  // paneId → windowId
  private registeredWindows = new Set<string>();    // windowIds we should re-resolve on reconnect
  private resolveFailures = new Map<string, number>(); // windowId → consecutive resolve failures
  /**
   * Registered windows that stopped resolving (#1490). They leave the reconnect set — a dead window's registration was
   * a permanent per-reconnect cost — but are not forgotten: their state is unknown, and unknown is not idle. A caller's
   * question retries the resolve (at most every LOST_WINDOW_RETRY_MS); success registers the window again.
   */
  private lostWindows = new Map<string, { lastTryAt: number; token: number; inFlight: boolean }>();
  /**
   * M-5337: registered windows whose last resolve gave no pane, with the timer that asks again. Only a reconnect asked
   * before: one lookup that timed out on a busy host left the window unknown, so "not idle", and every message to its
   * agent waited until the next reconnect (12-23: 13 and 17 minutes).
   */
  private resolveRetries = new Map<string, { waiting: boolean; since: number; failures: number }>();
  /** M-5388: the one timer that asks again for all of them together. */
  private resolveRetryTimer: ReturnType<typeof setTimeout> | null = null;
  /** Monotonic time a lost window resolved again: until it has been silent this long, it is not idle. */
  private recoveredAt = new Map<string, number>();
  /**
   * Monotonic time each pane's mapping was (re)established (#1490). A pane with no output observed is idle only once
   * it has been silent this long SINCE ITS OWN MAPPING, not since the reconnect reset: with many windows, or tmux slow
   * under load, the last windows are re-mapped after the reset's grace is over and would otherwise read idle at once.
   */
  private mappedAt = new Map<string, number>();
  /** Monotonic clock for retry spacing and the recovery silence (elapsed budgets, never wall time). */
  private mono = (): number => performance.now();
  private stopped = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  /** Epoch ms of the last observation reset. Everything before it is unobservable:
   *  the pane cache was dropped, so the absence of a record proves nothing. */
  private observationResetAt = -1;    // monotonic: -1 = never reset; ≥0 = reset at this mono timestamp
  private observationResetWallAt = -1; // wall-clock (Date.now) copy for getObservationResetAt() callers
  private safetySweepTimer: ReturnType<typeof setInterval> | null = null;
  /** The current sweep's pending per-listener slots. */
  private safetySweepSlots = new Set<ReturnType<typeof setTimeout>>();

  constructor(
    private sessionName: string,
    private silenceMs: number = 2000,
    private logger?: Logger,
  ) {
    super();
    this.reads = new TmuxReadLane(this.socket, {
      ready: () => Boolean(this.attachment?.ready && !this.attachment.retired),
      execute: (args, deadline) => this.executeRead(args, deadline),
      retire: () => this.cleanup(),
    });
    // One shared control client intentionally has one listener per daemon.
    this.setMaxListeners(0);
  }

  start(): void {
    if (!this.stopped && this.safetySweepTimer) return;
    this.stopped = false;
    this.reads.start();
    if (!this.safetySweepTimer) {
      this.safetySweepTimer = setInterval(() => this.runSafetySweep(), CONTROL_SAFETY_SWEEP_MS);
    }
    this.connect();
  }

  /**
   * One sweep: every daemon's listener, each in a tick of its own, spread evenly over CONTROL_SAFETY_SWEEP_SPREAD_MS
   * (#1402). A listener removed before its slot (its daemon stopped) is skipped; stop() drops slots still pending.
   */
  private runSafetySweep(): void {
    const listeners = this.listeners("safety_sweep") as Array<(event: { at: number }) => void>;
    const step = listeners.length > 0 ? CONTROL_SAFETY_SWEEP_SPREAD_MS / listeners.length : 0;
    listeners.forEach((listener, i) => {
      const slot = setTimeout(() => {
        this.safetySweepSlots.delete(slot);
        if (this.stopped || !this.listeners("safety_sweep").includes(listener)) return;
        // One daemon's capture start and pane evaluation: attributed per tick (#1235).
        measureSyncWork("tmux.safetySweep", () => listener({ at: Date.now() }));
      }, Math.floor(i * step));
      slot.unref?.();
      this.safetySweepSlots.add(slot);
    });
  }

  private clearSafetySweepSlots(): void {
    for (const slot of this.safetySweepSlots) clearTimeout(slot);
    this.safetySweepSlots.clear();
  }

  stop(): void {
    this.stopped = true;
    this.invalidateCaptures();
    this.reads.stop();
    this.clearResolveRetries();
    this.clearSafetySweepSlots();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.safetySweepTimer) {
      clearInterval(this.safetySweepTimer);
      this.safetySweepTimer = null;
    }
    this.cleanup();
  }

  isFor(session: string, socket: string | null): boolean {
    return session === this.sessionName && socket === this.socket;
  }

  // An epoch lasts at most one synchronous dispatch. Even a still-pending
  // read cannot satisfy a later turn (output notifications can lag a frame).
  private captures?: Map<string, { owner: object; result: Promise<string> }>;

  invalidateCaptures(): void { this.captures = undefined; }

  read(query: TmuxReadQuery, timeoutMs = 10_000, owner: object = this): Promise<string> {
    if (!this.isFor(query.session, tmuxSocket())) {
      return Promise.reject(new TmuxReadError("command", "tmux read scope mismatch"));
    }
    try {
      const args = tmuxReadArgs(query);
      if (query.kind !== "capture" || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
        return this.reads.read(args, timeoutMs);
      }
      if (!this.captures) {
        const epoch = this.captures = new Map();
        queueMicrotask(() => { if (this.captures === epoch) this.invalidateCaptures(); });
      }
      const epoch = this.captures;
      const key = JSON.stringify([timeoutMs, ...args]);
      const pending = epoch.get(key);
      if (pending?.owner === owner) return pending.result;
      const result = this.reads.read(args, timeoutMs);
      epoch.set(key, { owner, result });
      return result;
    }
    catch (error) { return Promise.reject(error); }
  }

  /**
   * Register a window so we can track its pane's output.
   * Call this after createWindow(). `paneId`: the pane tmux named when it created the window (M-5388): then nothing has
   * to be looked up, so no lookup can fail.
   */
  async registerWindow(windowId: string, paneId?: string): Promise<void> {
    this.lostWindows.delete(windowId);
    this.recoveredAt.delete(windowId);
    this.invalidateCaptures();
    this.clearResolveRetry(windowId);
    this.registeredWindows.add(windowId);
    this.registrationTokens.set(windowId, ++this.registrationSerial);
    if (paneId !== undefined && /^%\d+$/.test(paneId)) this.learnPane(windowId, paneId);
    else await this.resolvePanes([windowId]);
  }

  /** Unregister a window (call on killWindow) */
  unregisterWindow(windowId: string): void {
    this.invalidateCaptures();
    this.registeredWindows.delete(windowId);
    this.registrationTokens.delete(windowId);
    this.resolveFailures.delete(windowId);
    this.lostWindows.delete(windowId);
    this.recoveredAt.delete(windowId);
    this.clearResolveRetry(windowId);
    for (const [pane, win] of this.paneToWindow) {
      if (win === windowId) {
        this.paneToWindow.delete(pane);
        this.lastOutputAt.delete(pane);
        this.lastOutputAtMono.delete(pane);
        this.mappedAt.delete(pane);
        break;
      }
    }
  }

  /**
   * Resolve these windows' current pane ids and cache the mappings.
   *
   * M-5388: several windows are ONE question, whatever their number. Each used to be a read of its own in the FIFO, all
   * under the same deadline, so a slow tmux or a stalled process lost some of them and not others; one answer names them all.
   *
   * Drops a registration that has failed to resolve `RESOLVE_FAILURES_BEFORE_DROP` times in a row: callers do forget to
   * unregister (a crash respawn creates a new window id and the dead one used to stay forever). Consecutive failures
   * rather than one: tmux also fails transiently when it is busy, e.g. during a fleet-restart storm, and dropping a live
   * window's registration would silence its output events.
   *
   * M-5337: whatever the reason a window got no pane (a timeout, a transport or command failure, an empty answer), it is
   * asked for again after LOST_WINDOW_RETRY_MS while it is registered on this same attachment.
   */
  private async resolvePanes(windowIds: readonly string[]): Promise<void> {
    const asked = windowIds.filter(id => this.registeredWindows.has(id));
    if (asked.length <= 1) { if (asked.length) await this.resolveOne(asked[0]!); return; }
    const current = this.stillAsked(asked);
    let output: string;
    try { output = await this.read({ kind: "panes", session: this.sessionName }); }
    catch (error) {
      // Whatever it says, it is about the session or the connection, never that one window is gone: just ask again.
      this.scheduleResolveRetries(current(), error instanceof TmuxReadError ? error.kind : "error");
      return;
    }
    const panes = new Map<string, string>();
    for (const line of output.split("\n")) {
      const m = /^(@\d+) (%\d+)$/.exec(line.trim());
      if (m && !panes.has(m[1]!)) panes.set(m[1]!, m[2]!);     // its first pane, as firstPane() takes a window's own list
    }
    // An answer that names no window at all proves nothing about any of them.
    if (!panes.size) { this.scheduleResolveRetries(current(), "empty"); return; }
    const missing: string[] = [];
    for (const id of current()) {
      const paneId = panes.get(id);
      if (paneId) this.learnPane(id, paneId); else missing.push(id);
    }
    // Left out of a list is not proof either (Prism on #5835): only its own lookup can say that a window is gone.
    await Promise.all(missing.map(id => this.resolveOne(id)));
  }

  /** One window's own lookup: the only answer that counts towards dropping it is tmux's "no such window". */
  private async resolveOne(windowId: string): Promise<void> {
    const current = this.stillAsked([windowId]);
    try {
      const paneId = firstPane(await this.read({ kind: "pane", session: this.sessionName, window: windowId, field: "id" }));
      if (!current().length) return;
      if (paneId) { this.learnPane(windowId, paneId); return; }
      this.resolveFailures.delete(windowId);
      this.scheduleResolveRetries([windowId], "empty");
    } catch (error) {
      if (!current().length) return;
      if (error instanceof TmuxReadError && error.kind === "command") this.noteUnresolvable(windowId);
      else this.scheduleResolveRetries([windowId], error instanceof TmuxReadError ? error.kind : "error");
    }
  }

  /** Which of these are, when asked later, still registered as now, on this same attachment: only they may learn an answer. */
  private stillAsked(windowIds: readonly string[]): () => string[] {
    const owner = this.attachment, asked = windowIds.map(id => ({ id, token: this.registrationTokens.get(id) }));
    return () => this.stopped || !this.admissible(owner) ? []
      : asked.filter(w => this.registeredWindows.has(w.id) && this.registrationTokens.get(w.id) === w.token).map(w => w.id);
  }

  private learnPane(windowId: string, paneId: string): void {
    this.resolveFailures.delete(windowId);
    this.resolveRecovered(windowId, paneId);
    this.paneToWindow.set(paneId, windowId);
    // Only once observations have been reset (a connect or reconnect): before that there is nothing a mapping
    // could have been missing, and a never-connected client keeps the old optimistic answer.
    if (this.observationResetAt >= 0) this.mappedAt.set(paneId, this.mono());
    this.logger?.debug({ windowId, paneId }, "Registered window→pane mapping");
  }

  /** tmux says this window doesn't exist: asked again, and out of the reconnect set after several times in a row. */
  private noteUnresolvable(windowId: string): void {
    const failures = (this.resolveFailures.get(windowId) ?? 0) + 1;
    this.resolveFailures.set(windowId, failures);
    if (failures < RESOLVE_FAILURES_BEFORE_DROP) {
      this.logger?.debug({ windowId, failures }, "Failed to resolve pane ID for window");
      this.scheduleResolveRetries([windowId], "command");
      return;
    }
    // Out of the reconnect set, but remembered as lost: a window we cannot see is not idle (#1490). Dropping it
    // outright made isIdle answer "idle" forever, and a delivery pasted into a generating CLI.
    this.logger?.warn({ windowId, failures }, "Window has not resolved for several attempts — treating it as busy until it resolves again");
    this.unregisterWindow(windowId);
    this.lostWindows.set(windowId, { lastTryAt: this.mono(), token: 0, inFlight: false });
  }

  /** Ask again for windows that gave no pane, all of them together. A window's second failure in a row is logged once. */
  private scheduleResolveRetries(windowIds: readonly string[], reason: string): void {
    const failing: string[] = [];
    let since = this.mono();
    for (const windowId of windowIds) {
      const entry = this.resolveRetries.get(windowId) ?? { waiting: false, since: this.mono(), failures: 0 };
      this.resolveRetries.set(windowId, entry);
      entry.waiting = true;
      if (++entry.failures === 2) { failing.push(windowId); since = Math.min(since, entry.since); }
    }
    if (failing.length) {
      this.logger?.warn({ ...(failing.length === 1 ? { windowId: failing[0] } : { windows: failing.length, windowIds: failing.slice(0, 20) }), reason, unresolvedForMs: Math.round(this.mono() - since) },
        "Window's pane lookup keeps failing — its agent reads as busy, and messages to it wait, until a retry succeeds");
    }
    if (this.resolveRetryTimer || !windowIds.length) return;
    this.resolveRetryTimer = setTimeout(() => {
      this.resolveRetryTimer = null;
      if (this.stopped) return;
      const due = [...this.resolveRetries].filter(([, entry]) => entry.waiting).map(([windowId, entry]) => { entry.waiting = false; return windowId; });
      void this.resolvePanes(due);
    }, LOST_WINDOW_RETRY_MS);
    this.resolveRetryTimer.unref?.();
  }

  private resolveRecovered(windowId: string, paneId: string): void {
    const entry = this.resolveRetries.get(windowId);
    if (!entry) return;
    this.clearResolveRetry(windowId);
    if (entry.failures > 1) {
      this.logger?.info({ windowId, paneId, failures: entry.failures, unresolvedForMs: Math.round(this.mono() - entry.since) },
        "Window's pane lookup works again");
    }
  }

  private clearResolveRetry(windowId: string): void {
    this.resolveRetries.delete(windowId);
    if (this.resolveRetryTimer && ![...this.resolveRetries.values()].some(entry => entry.waiting)) {
      clearTimeout(this.resolveRetryTimer);
      this.resolveRetryTimer = null;
    }
  }

  private clearResolveRetries(): void {
    this.resolveRetries.clear();
    if (this.resolveRetryTimer) clearTimeout(this.resolveRetryTimer);
    this.resolveRetryTimer = null;
  }

  /**
   * Forget everything we knew about panes, and remember that we have forgotten.
   *
   * Kept as one method so the grace can never be skipped: clearing the maps
   * without arming it is precisely the bug this exists to prevent.
   */
  private resetPaneObservations(): void {
    this.invalidateCaptures();
    this.clearResolveRetries();   // the next connection asks for every registered window itself
    this.paneToWindow.clear();
    this.lastOutputAt.clear();
    this.lastOutputAtMono.clear();
    this.mappedAt.clear();
    // A recovered window's "silent since it came back" is an observation too: kept, it would vouch for whatever pane
    // the window re-resolves to inside the new grace (#1494 review).
    this.recoveredAt.clear();
    this.observationResetAt = this.mono();
    this.observationResetWallAt = Date.now();
  }

  /**
   * Whether a read started on `owner` may still commit what it learned: the same attachment, not retired. A retired
   * attachment stays in `this.attachment` until its child exits, and a completed frame followed by `%exit` in one
   * chunk resolves the read before the retirement is visible to identity alone (#1494 review). A read started with
   * no attachment (the fallback lane) counts while there is still none.
   */
  private admissible(owner: Attachment | null): boolean {
    return this.attachment === owner && !owner?.retired;
  }

  /**
   * True while a freshly (re)connected client has not had time to observe output.
   *
   * `connect()` drops the pane cache, so for a moment afterwards *every* pane looks
   * like it has never produced output — including panes that are mid-generation.
   * Reading that as "idle" is the dangerous direction: a delivery would skip its
   * busy branch and paste straight into a working CLI, where Enter is a steering
   * interrupt rather than a new turn.
   *
   * `silenceMs` is the right length because it is already this class's definition
   * of idle: a pane that produces nothing for that long counts as idle anyway, so
   * the grace never suppresses a state the client would otherwise have reported.
   * An actively generating pane re-registers well inside it.
   */
  private inObservationGrace(): boolean {
    return this.observationResetAt >= 0 && this.mono() < this.observationResetAt + this.silenceMs;
  }

  /**
   * When this client last lost its view of every pane (0 if it never has).
   *
   * A caller reasoning about a *window* of time — "did the pane react in the two
   * seconds after I pressed Enter?" — needs to know whether it could see for all
   * of it. A reset inside that window makes a negative answer meaningless, and
   * acting on it produces confident, wrong conclusions.
   */
  /** Returns the wall-clock time (Epoch ms, Date.now() basis) of the most recent observation reset,
   * or -1 if the client has never reset. Callers compare against Date.now()-derived timestamps. */
  getObservationResetAt(): number {
    return this.observationResetWallAt;
  }

  /**
   * True while a control read's frame is open (#1517 review). From its `%begin` to its nonce trailer every notification
   * tmux sends sits inside the frame and is observed only when it ends (with the time it is observed), so until then
   * nothing new can be seen: a pane's silence is not evidence. Usually milliseconds; a slow read that is being drained
   * can hold it open up to CONTROL_DRAIN_MS, after which the attachment is retired and observations reset.
   */
  isObservationBlind(): boolean {
    return this.activeRead !== null && this.activeRead.guard !== null;
  }

  /** Check if a window's pane has been silent for at least silenceMs */
  isIdle(windowId: string): boolean {
    // A registered window that stopped resolving: unknown, so not idle; asking retries the resolve (#1490).
    if (this.lostWindows.has(windowId)) { this.retryLostWindow(windowId); return false; }
    // While a read's frame hides notifications, no pane's silence is observed: unknown, so not idle (#1517 review).
    if (this.isObservationBlind()) return false;
    const paneId = this.windowToPaneId(windowId);
    // A registered window whose pane is not resolved yet (after a reconnect, or between failed attempts) is unknown,
    // not idle, however long the grace has run: its re-resolution can outlast the grace (#1490).
    if (!paneId && this.registeredWindows.has(windowId)) return false;
    // "Unknown" means unknown, not idle — but only while that ignorance is fresh.
    // After the grace we fall back to the old optimistic answer, because a window
    // that was never registered must not block delivery forever.
    if (!paneId) return !this.inObservationGrace();
    const lastMono = this.lastOutputAtMono.get(paneId);
    if (lastMono == null) {
      // Back from lost: nothing observed since; idle only after silenceMs of observed silence.
      const recovered = this.recoveredAt.get(windowId);
      if (recovered !== undefined) return this.mono() - recovered >= this.silenceMs;
      const mapped = this.mappedAt.get(paneId);
      if (mapped !== undefined && this.mono() - mapped < this.silenceMs) return false;
      return !this.inObservationGrace();
    }
    return this.mono() - lastMono >= this.silenceMs;
  }

  /**
   * Try a lost window again (at most every LOST_WINDOW_RETRY_MS). Success re-registers it under a fresh token; the
   * result counts only for the same lost record, the same attachment, and a client that has not stopped.
   */
  private retryLostWindow(windowId: string): void {
    const lost = this.lostWindows.get(windowId);
    // One attempt at a time per lost record: superseding a slow but healthy read every spacing meant a window whose
    // reads take longer than the spacing could never come back (#1494 review). Reads are bounded, so it settles.
    if (!lost || lost.inFlight || this.stopped) return;
    const at = this.mono();
    // The first retry also waits: the window has just failed RESOLVE_FAILURES_BEFORE_DROP times.
    if (at - lost.lastTryAt < LOST_WINDOW_RETRY_MS) return;
    lost.lastTryAt = at;
    lost.inFlight = true;
    const token = ++this.registrationSerial;
    lost.token = token;
    const owner = this.attachment;
    const current = () => !this.stopped && this.lostWindows.get(windowId) === lost && lost.token === token
      && this.admissible(owner);
    this.read({ kind: "pane", session: this.sessionName, window: windowId, field: "id" }).finally(() => {
      lost.inFlight = false;
    }).then((output) => {
      const paneId = firstPane(output);
      if (!current() || !paneId) return;
      this.lostWindows.delete(windowId);
      this.invalidateCaptures();
      this.registeredWindows.add(windowId);
      this.registrationTokens.set(windowId, token);
      this.resolveFailures.delete(windowId);
      this.paneToWindow.set(paneId, windowId);
      this.recoveredAt.set(windowId, this.mono());
      this.logger?.info({ windowId, paneId }, "Lost window resolved again — re-registered");
    }, () => { /* still lost; the next question retries */ });
  }

  /** Timestamp of the window pane's last observed output, or undefined if unknown. */
  getLastOutputAt(windowId: string): number | undefined {
    const paneId = this.windowToPaneId(windowId);
    if (!paneId) return undefined;
    return this.lastOutputAt.get(paneId);
  }

  /** True if the window's pane produced output strictly after `ts` (an idle→busy transition). */
  hasOutputSince(windowId: string, ts: number): boolean {
    const last = this.getLastOutputAt(windowId);
    return last != null && last > ts;
  }

  // PLACEHOLDER_WAIT

  /**
   * Wait until a window's pane is idle (no output for silenceMs).
   * Returns true if idle detected, false if timeout reached.
   */
  waitForIdle(windowId: string, timeoutMs = 30_000): Promise<boolean> {
    if (this.isIdle(windowId)) return Promise.resolve(true);

    return new Promise((resolve) => {
      const check = setInterval(() => {
        if (this.isIdle(windowId)) {
          clearInterval(check);
          clearTimeout(timer);
          resolve(true);
        }
      }, 200);

      const timer = setTimeout(() => {
        clearInterval(check);
        this.logger?.warn({ windowId, timeoutMs }, "waitForIdle timed out — forcing delivery");
        resolve(false);
      }, timeoutMs);
    });
  }

  /**
   * Wait until a window's pane is idle. Used by message delivery to queue behind a
   * busy CLI and deliver the moment it frees up, rather than force-pasting.
   *
   * Resolves `true` on idle, `false` if the control client stops, `abandoned`
   * signals, or `timeoutMs` elapsed first. This used to have NO timeout at all, so a wedged
   * pane held the pasteLock forever and every message behind it queued silently
   * with no ❌ and no log — the caller believed delivery was merely slow. A very
   * long default keeps the "a busy CLI is not a lost message" behaviour while
   * putting a floor under how long a wedge can absorb the queue unnoticed.
   */
  waitUntilIdle(windowId: string, timeoutMs = 30 * 60_000, abandoned?: () => boolean): Promise<boolean> {
    if (this.stopped || abandoned?.()) return Promise.resolve(false);
    if (this.isIdle(windowId)) return Promise.resolve(true);
    return new Promise((resolve) => {
      const check = setInterval(() => {
        // #2770: the caller stopped waiting (a cancel, a hand-off): end here rather than poll for up to 30 minutes.
        if (this.stopped || abandoned?.()) { clearInterval(check); clearTimeout(timer); resolve(false); return; }
        if (this.isIdle(windowId)) { clearInterval(check); clearTimeout(timer); resolve(true); }
      }, 200);
      const timer = setTimeout(() => {
        clearInterval(check);
        this.logger?.warn({ windowId, timeoutMs }, "waitUntilIdle timed out — pane appears wedged");
        resolve(false);
      }, timeoutMs);
      timer.unref?.();
    });
  }

  /**
   * Wait until a window's pane produces any output.
   * Used to verify CLI startup — if no output within timeout, CLI likely failed.
   */
  waitForOutput(windowId: string, timeoutMs = 15_000): Promise<boolean> {
    const paneId = this.windowToPaneId(windowId);
    // If already has output recorded, it's alive
    if (paneId && this.lastOutputAt.has(paneId)) return Promise.resolve(true);

    return new Promise((resolve) => {
      const check = setInterval(() => {
        const pid = this.windowToPaneId(windowId);
        if (pid && this.lastOutputAt.has(pid)) {
          clearInterval(check);
          clearTimeout(timer);
          resolve(true);
        }
      }, 300);

      const timer = setTimeout(() => {
        clearInterval(check);
        resolve(false);
      }, timeoutMs);
    });
  }

  private windowToPaneId(windowId: string): string | undefined {
    for (const [pane, win] of this.paneToWindow) {
      if (win === windowId) return pane;
    }
    return undefined;
  }

  private connect(): void {
    if (this.stopped || this.attachment) return;
    if (performance.now() < this.reconnectAfter) { this.scheduleReconnect(); return; }

    // Pane IDs are tmux-server-scoped: a server restart (or a long-enough
    // disconnect that windows churned) can leave our cached paneId →
    // windowId mapping pointing at a stale or recycled pane. Drop the
    // cache and re-resolve every registered window from the new server.
    this.resetPaneObservations();

    // This is an observation-only client with no real terminal geometry.
    // `ignore-size` prevents tmux's `window-size=latest` policy from treating
    // its synthetic dimensions as authoritative. This flag is now load-bearing,
    // not defense in depth: instance windows use `window-size latest` (see
    // TmuxManager.applyLogicalSize) so a human `tmux attach` can resize them, and
    // without `ignore-size` this client would collapse them to 80 columns.
    //
    // Do NOT add `-r` here. tmux 3.7 tightened read-only client handling so an
    // otherwise unrelated `tmux send-keys -t <pane> Enter` resolves this sole
    // attached client, rejects the key with "client is read-only", and leaves a
    // successfully pasted message sitting unsubmitted. The control process is a
    // trusted child whose stdin is owned by this FleetManager; writable control
    // mode does not grant a capability the same OS user does not already have.
    const args = ["-C", "attach", "-f", "ignore-size", "-t", this.sessionName];
    let proc: ChildProcess;
    try {
      proc = measureSyncWork("tmux.spawn", () => spawn(tmuxBinary(), [...(this.socket ? ["-L", this.socket] : []), ...tmuxConfArgs(), ...args],
        { stdio: ["pipe", "pipe", "pipe"], ...tmuxEnvOption() }));
    } catch {
      this.reconnectAfter = performance.now() + RECONNECT_MS;
      this.scheduleReconnect();
      return;
    }
    const owner: Attachment = { proc, retired: false, released: false, ready: false,
      attachGuard: null, decoder: new StringDecoder("utf8"), pending: "" };
    this.attachment = owner;
    owner.timer = setTimeout(() => this.retire(owner), 10_000);
    owner.timer.unref?.();
    proc.stdout?.on("data", (chunk: Buffer | string) => this.receive(owner, chunk));
    proc.stdout?.on("error", () => this.retire(owner));
    // Drain stderr without retaining/logging pane or protocol content.
    proc.stderr?.on("data", () => {});
    proc.stdin?.on("error", () => this.retire(owner));
    proc.once("exit", () => this.release(owner));
    proc.once("close", () => this.release(owner));
    proc.on("error", () => {
      this.retire(owner);
      if (proc.pid === undefined) this.release(owner); // confirmed no-child spawn failure
    });
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.attachment || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, Math.max(0, Math.ceil(this.reconnectAfter - performance.now())));
    this.reconnectTimer.unref?.();
  }

  private release(owner: Attachment): void {
    if (owner.released) return;
    owner.released = true;
    this.retire(owner);
    if (this.attachment !== owner) return;
    this.attachment = null;
    this.scheduleReconnect();
  }

  private retire(owner: Attachment): void {
    if (this.attachment !== owner || owner.retired) return;
    if (!this.stopped) this.logger?.info({ wasReady: owner.ready }, "tmux control connection dropped — reconnecting");
    owner.retired = true;
    owner.ready = false;
    clearTimeout(owner.timer);
    owner.pending = "";
    this.reconnectAfter = performance.now() + RECONNECT_MS;
    this.resetPaneObservations();
    const read = this.activeRead;
    if (read?.owner === owner) {
      this.activeRead = null;
      clearTimeout(read.timer);
      read.reject(new TmuxReadError("transport", "tmux control transport unavailable"));
    }
    // killed/kill success is NOT exit proof; keep attachment until release().
    if (!owner.released) {
      try { owner.proc.kill(); } catch { /* no exit proof: retain physical reservation */ }
    }
  }

  private receive(owner: Attachment, chunk: Buffer | string): void {
    if (this.attachment !== owner || owner.retired) return;
    const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    for (let offset = 0; offset < bytes.length; offset += 16 * 1024) {
      owner.pending += owner.decoder.write(bytes.subarray(offset, offset + 16 * 1024));
      let end: number;
      while ((end = owner.pending.indexOf("\n")) !== -1) {
        const line = owner.pending.slice(0, end);
        owner.pending = owner.pending.slice(end + 1);
        if (Buffer.byteLength(line) > TMUX_READ_MAX_BYTES + FRAME_OVERHEAD_BYTES) { this.retire(owner); return; }
        this.parseLine(line, owner);
        if (this.attachment !== owner || owner.retired) return;
      }
      if (Buffer.byteLength(owner.pending) > TMUX_READ_MAX_BYTES + FRAME_OVERHEAD_BYTES) { this.retire(owner); return; }
    }
  }

  private executeRead(args: string[], deadline: number): Promise<string> {
    const owner = this.attachment;
    if (!owner?.ready || owner.retired || this.activeRead) {
      return Promise.reject(new TmuxReadError("transport", "tmux control unavailable"));
    }
    return new Promise((resolve, reject) => {
      const read: ControlRead = { owner, nonce: `agend-read-${randomUUID()}`, guard: null,
        lines: [], bytes: 0, deadline, resolve, reject,
        timer: setTimeout(() => this.abandon(read), Math.max(1, Math.ceil(deadline - performance.now()))) };
      this.activeRead = read;
      try {
        const command = args.map(tmuxCommandToken).join(" ");
        const payload = `${command}\ndisplay-message -p ${tmuxCommandToken(read.nonce)}\n`;
        if (performance.now() >= deadline) {
          // Nothing was written: the stream is untouched, so the slot is simply free again.
          this.activeRead = null;
          clearTimeout(read.timer);
          reject(new TmuxReadError("transport", "tmux control read deadline expired before submission"));
          return;
        }
        owner.proc.stdin!.write(payload, error => {
          if (error) this.retire(owner);
        });
      } catch { this.retire(owner); }
    });
  }

  /**
   * A read past its deadline: answer the caller now (a transport error, so the lane falls back to a one-shot read)
   * and keep the slot until the read's own frame has been drained, or retire the attachment after CONTROL_DRAIN_MS.
   */
  private abandon(read: ControlRead): void {
    if (this.activeRead !== read || read.abandoned) return;
    read.abandoned = true;
    read.reject(new TmuxReadError("transport", "tmux control read slow; answered by a one-shot read"));
    read.timer = setTimeout(() => { if (this.activeRead === read) this.retire(read.owner); }, CONTROL_DRAIN_MS);
    read.timer.unref?.();
  }

  private parseLine(line: string, owner = this.attachment): void {
    if (owner && (owner !== this.attachment || owner.retired)) return;
    if (owner && !owner.ready) {
      if (!owner.attachGuard) {
        const begin = line.match(/^%begin (\d+ \d+ 0)$/);
        if (begin) owner.attachGuard = begin[1];
      } else if (line === `%end ${owner.attachGuard}`) {
        owner.ready = true;
        clearTimeout(owner.timer);
        this.reads.wake();
        this.logger?.info({ windows: this.registeredWindows.size }, "tmux control connection ready");
        void this.resolvePanes([...this.registeredWindows]);
      } else if (line === `%error ${owner.attachGuard}`) this.retire(owner);
      if (line.startsWith("%exit")) this.retire(owner);
      return;
    }
    const read = this.activeRead;
    if (read && read.owner === owner) {
      if (!read.guard) {
        const begin = line.match(/^%begin (\d+ \d+ 1)$/);
        if (begin) { read.guard = begin[1]; return; }
      } else {
        // Payload may contain %output or even a matching %end. Only the fresh
        // nonce's complete frame proves where the read really ended.
        read.lines.push(line);
        read.bytes += Buffer.byteLength(line) + 1;
        if (read.bytes > TMUX_READ_MAX_BYTES + FRAME_OVERHEAD_BYTES) { this.retire(read.owner); return; }
        const length = read.lines.length;
        const trailer = read.lines[length - 3]?.match(/^%begin (\d+ \d+ 1)$/);
        if (trailer && read.lines[length - 2] === read.nonce && line === `%end ${trailer[1]}`) {
          let footer = length - 4;
          while (footer >= 0 && read.lines[footer] !== `%end ${read.guard}` && read.lines[footer] !== `%error ${read.guard}`) footer--;
          if (footer < 0) { this.retire(read.owner); return; }
          const data = read.lines.slice(0, footer);
          const output = data.length ? data.join("\n") + "\n" : "";
          if (Buffer.byteLength(output) > TMUX_READ_MAX_BYTES) { this.retire(read.owner); return; }
          this.activeRead = null;
          clearTimeout(read.timer);
          // Notifications between the real footer and trailer remain visible;
          // capture body lines never become activity evidence.
          for (const notification of read.lines.slice(footer + 1, length - 3)) this.observeOutput(notification);
          if (read.abandoned || performance.now() >= read.deadline) {
            // Drained: the stream is in step again and the next read may use it. Its answer went to the fallback.
            read.reject(new TmuxReadError("transport", "tmux control read deadline expired"));
            this.reads.wake();
          } else if (read.lines[footer].startsWith("%error")) read.reject(new TmuxReadError("command", "tmux control read failed", undefined, output));
          else read.resolve(output);
        }
        return;
      }
    }
    if (line.startsWith("%exit") && owner) { this.retire(owner); return; }
    this.observeOutput(line);
  }

  private observeOutput(line: string): void {
    if (line.startsWith("%output ")) {
      const match = line.match(/^%output (%\d+) /);
      if (match) {
        const at = Date.now(); // wall-clock for hasOutputSince comparisons with enterAt
        const atMono = this.mono(); // monotonic for isIdle elapsed checks
        const paneId = match[1];
        const windowId = this.paneToWindow.get(paneId);
        this.invalidateCaptures();
        this.lastOutputAt.set(paneId, at);
        this.lastOutputAtMono.set(paneId, atMono);
        if (windowId) {
          // Scope hot-path output events by window so one active TUI does not
          // wake every daemon listener in a large fleet.
          this.emit(`output:${windowId}`, { paneId, windowId, at } satisfies TmuxPaneOutputEvent);
        }
      }
    }
  }

  private cleanup(): void {
    if (this.attachment) this.retire(this.attachment);
  }
}
