/**
 * The fleet's state as the window shows it, and the two actions a person has: Start and Stop.
 *
 * The state is never remembered from what the shell did. It is read from the daemon each time (`DaemonRuntime.probe`),
 * because the fleet outlives the shell: it may have been started in a terminal, by a service or by an earlier run of
 * this app, and stopped the same way. What the shell did only decides how an in-between reading is worded: nothing
 * answering just after Start is "starting", not "stopped".
 *
 * Start and Stop are not decided on the worded state but on what the last look proved (`canStart`, `canStop`): Start
 * needs proof that nothing of the fleet is there, Stop needs the fleet's own process proven. Doubt allows neither.
 */
import { RuntimeError, type DaemonProbe, type DaemonRuntime } from "./daemon-runtime.js";

export type FleetState =
  | "stopped" | "starting" | "running" | "stopping" | "failed"
  /** Something answers on the fleet's address and it is not this fleet's process. */
  | "foreign"
  /** Something holds the fleet's folder or address and it cannot be proven to be this fleet, or not to be. */
  | "unclear";

/** What the shell last asked for and is still waiting on. */
export type Intent = "none" | "starting" | "stopping";

export interface Snapshot {
  state: FleetState;
  /** A sentence for the person when the state alone does not say enough. Never a token or a code. */
  detail: string;
  /** Which fleet this is: the runtime's label and address. */
  label: string;
  origin: string;
  /** Whether pressing Start, or Stop, would do something right now. The buttons follow these, not the state. */
  canStart: boolean;
  canStop: boolean;
  /**
   * What the last completed look proved, apart from how the state is worded: this fleet's own process, listening and
   * ready. The worded state smooths one odd look over; a permission must not. `lostProofs` counts the completed looks
   * in a row since then that did not prove it, whatever each of them said instead.
   */
  proven: boolean;
  lostProofs: number;
}

const NO_WAY_TO_TELL = "This system gives no way to confirm which program answers on the fleet's address";
/** Shown when a lock names a living process that never answered, on a system where a leftover lock cannot be told. */
export const SILENT_LOCK = "A process holds AgEnD's lock and nothing answers. Start lets AgEnD itself decide whether a fleet is there";

/**
 * The state one look means, given what the shell is waiting for. Pure.
 *
 * `foreign` and `unclear` are the two kinds of doubt. Neither offers Start (the address or the folder is taken) nor
 * Stop (it must never be aimed at something that is not proven to be this fleet), and the dashboard is not opened,
 * so the web token is never sent there.
 */
export function deriveState(probe: DaemonProbe, intent: Intent): Exclude<FleetState, "failed"> {
  const { fleet } = probe;
  if (intent === "stopping") return probe.answering || fleet.kind !== "absent" ? "stopping" : "stopped";
  if (fleet.kind === "unknown") return "unclear";
  if (probe.answering) {
    // Whatever answers must be the process that holds the fleet's lock, or it is not this fleet answering.
    if (fleet.kind === "absent" || probe.listenerIsFleet === false) return "foreign";
    if (probe.listenerIsFleet === null) return "unclear";
    return probe.startupComplete ? "running" : "starting";
  }
  // A fleet process is there and not listening yet. Whether proven or only a candidate, it is what it looks like.
  if (fleet.kind === "verified" || fleet.kind === "candidate") return "starting";
  return intent === "starting" ? "starting" : "stopped";
}

/** Why a look is `unclear`, in one sentence. */
function doubt(probe: DaemonProbe): string {
  return probe.fleet.kind === "unknown" ? probe.fleet.reason : NO_WAY_TO_TELL;
}

export interface ControllerOptions {
  /** How often the daemon is looked at while nothing is expected to change, and while something is. */
  idleIntervalMs?: number;
  busyIntervalMs?: number;
  /** How long a fleet that was started may show no sign of life (no answer, no process) before the start is called failed. */
  startTimeoutMs?: number;
  /** How long the fleet may keep answering after a stop command that reported success. */
  stopTimeoutMs?: number;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}

type Listener = (snapshot: Snapshot) => void;

export class DaemonController {
  readonly #runtime: DaemonRuntime;
  readonly #idleMs: number;
  readonly #busyMs: number;
  readonly #startTimeoutMs: number;
  readonly #stopTimeoutMs: number;
  readonly #now: () => number;
  readonly #setTimer: (fn: () => void, ms: number) => unknown;
  readonly #clearTimer: (timer: unknown) => void;
  readonly #listeners = new Set<Listener>();

  #intent: Intent = "none";
  #intentSince = 0;
  /** Set when a start or stop ended badly; shown until the next action, or until the fleet's state makes it outdated. */
  #failure: { action: "start" | "stop"; message: string } | null = null;
  /** The start command ended with an error. */
  #startExitedBadly = false;
  /** When the fleet last showed any sign of life (an answer, or a fleet process holding its lock), or when the current wait began. */
  #lastSignOfLife = 0;
  /**
   * Doubt (`foreign`, `unclear`) is shown only when two looks in a row say the same: a fleet that is stopping removes
   * its files a moment before it stops answering, and a lock is not written in one instant.
   */
  #doubtStreak = 0;
  #doubtKind: "foreign" | "unclear" | null = null;
  /** Looks in a row in which a running fleet's process was there but did not answer. */
  #silentStreak = 0;
  #snapshot: Snapshot;
  /** The last look that counted. Start and Stop are decided on it, not on the worded state. */
  #lastProbe: DaemonProbe | null = null;
  #proven = false;
  #lostProofs = 0;
  /** The silent lock holder that was there when Start was pressed, by its generation: seeing it again is no news of the fleet that was asked for. */
  #heldBeforeStart: string | null = null;
  #timer: unknown = null;
  #running = false;
  /** Set by `end()`: this fleet is not this shell's business any more, until `begin()`. */
  #ended = false;
  /**
   * Counts the times this fleet was let go of (`end()`). An action notes it before anything else, and gives up after
   * every wait in which it changed: what a person asked for one choice is never done for the next one, even when
   * that is the same fleet chosen again, or another fleet that was verified meanwhile.
   */
  #leaves = 0;
  #refreshing: Promise<Snapshot> | null = null;
  #generation = 0;

  constructor(runtime: DaemonRuntime, options: ControllerOptions = {}) {
    this.#runtime = runtime;
    this.#idleMs = options.idleIntervalMs ?? 3000;
    this.#busyMs = options.busyIntervalMs ?? 700;
    this.#startTimeoutMs = options.startTimeoutMs ?? 90_000;
    this.#stopTimeoutMs = options.stopTimeoutMs ?? 60_000;
    this.#now = options.now ?? (() => performance.now());
    this.#setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.#clearTimer = options.clearTimer ?? (timer => clearTimeout(timer as NodeJS.Timeout));
    this.#snapshot = { state: "stopped", detail: "", label: runtime.label, origin: runtime.origin, canStart: false, canStop: false, proven: false, lostProofs: 0 };
  }

  get snapshot(): Snapshot {
    return this.#snapshot;
  }

  /** How many looks at the fleet have been started so far. For counting how long a state has lasted, in looks. */
  get looks(): number {
    return this.#looks;
  }

  subscribe(listener: Listener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Begin looking at the daemon on a timer. Resolves after the first look. */
  async begin(): Promise<Snapshot> {
    this.#ended = false;
    this.#running = true;
    return this.refresh();
  }

  /**
   * Stop looking. The daemon is not touched, and nothing of it is this shell's business any more: a look under way is
   * dropped, a start's exit is not heard, what was known is forgotten, and neither Start nor Stop is offered or done
   * until `begin()` looks again.
   */
  end(): void {
    this.#running = false;
    this.#ended = true;
    this.#leaves += 1;
    if (this.#timer !== null) this.#clearTimer(this.#timer);
    this.#timer = null;
    this.#generation += 1;
    // A look under way is dropped, and it is not handed to whoever looks next: `begin()` right after this takes a look of its own.
    this.#refreshing = null;
    this.#intent = "none";
    this.#failure = null;
    this.#startExitedBadly = false;
    this.#lastProbe = null;
    this.#proven = false;
    this.#lostProofs = 0;
    this.#heldBeforeStart = null;
    this.#doubtStreak = 0;
    this.#doubtKind = null;
    this.#silentStreak = 0;
    this.#silentHolderSince = null;
    this.#silentTooLong = false;
    this.#publish("stopped", "");
  }

  /** Look at the daemon now. Concurrent calls share one look. After `end()` nothing is looked at. */
  refresh(): Promise<Snapshot> {
    if (this.#ended) return Promise.resolve(this.#snapshot);
    if (this.#refreshing === null) {
      const look: Promise<Snapshot> = this.#look().finally(() => {
        // Only its own place is cleared: a look that `end()` dropped must not take a later look's place away.
        if (this.#refreshing === look) this.#refreshing = null;
      });
      this.#refreshing = look;
    }
    return this.#refreshing;
  }

  #looks = 0;
  /** Since when a lock holder has been silent with nothing asked of it; and whether that has lasted the start's allowance. */
  #silentHolderSince: number | null = null;
  #silentTooLong = false;

  async #look(): Promise<Snapshot> {
    this.#looks += 1;
    const generation = this.#generation;
    let probe: DaemonProbe;
    try {
      probe = await this.#runtime.probe();
    } catch {
      // A look that could not be taken proves nothing, in either direction.
      probe = { answering: false, startupComplete: false, fleet: { kind: "unknown", reason: "The fleet could not be looked at" }, listenerIsFleet: null };
    }
    // An action taken while the probe was in flight changed what this reading means: drop it, the action looks again.
    if (generation === this.#generation) this.#apply(probe);
    this.#schedule();
    return this.#snapshot;
  }

  #apply(probe: DaemonProbe): void {
    this.#lastProbe = probe;
    const now = this.#now();
    /** A fleet process holds the folder's lock, proven to be this fleet or not yet. */
    const present = probe.fleet.kind === "verified" || probe.fleet.kind === "candidate";
    // The silent holder that was there before Start, unchanged: it says nothing about the fleet that was asked for,
    // so it neither counts as a sign of life nor hides a start command that ended with an error.
    const sameOldHolder = this.#heldBeforeStart !== null && !probe.answering && probe.fleet.kind === "candidate" && probe.fleet.generation === this.#heldBeforeStart;
    if (probe.answering || (present && !sameOldHolder)) this.#lastSignOfLife = now;
    const waited = now - this.#intentSince;

    // First, is what the shell was waiting for over?
    if (this.#intent === "starting") {
      if (deriveState(probe, "starting") === "running") {
        this.#intent = "none";
      } else if (this.#startExitedBadly && (!present || sameOldHolder)) {
        this.#settle("start", `The fleet did not start. Its output is in ${this.#runtime.startLogPath}`);
      } else if (now - this.#lastSignOfLife > this.#startTimeoutMs) {
        // Nothing of the fleet for the whole allowance: not at all, or not any more. A fleet that is slow to finish
        // starting keeps answering, so it is never timed out here.
        this.#settle("start", `The fleet did not answer after it was started. Its output is in ${this.#runtime.startLogPath}`);
      }
    } else if (this.#intent === "stopping") {
      if (deriveState(probe, "stopping") === "stopped") {
        this.#intent = "none";
      } else if (waited > this.#stopTimeoutMs) {
        this.#settle("stop", "The fleet is still running after it was asked to stop");
      }
    }

    // A lock holder that stays silent, where a leftover lock cannot be told from a fleet that is starting: it is shown
    // as starting for the start's allowance, and after that Start is offered. AgEnD's own start refuses when a
    // live fleet holds the lock, so offering it decides nothing here.
    // A Start that changed nothing about that holder does not begin its allowance anew.
    const silentHolder = !probe.answering && probe.fleet.kind === "candidate" && (this.#intent === "none" || sameOldHolder);
    if (!silentHolder) this.#silentHolderSince = null;
    else this.#silentHolderSince ??= now;
    this.#silentTooLong = !this.#runtime.tellsLeftovers && this.#silentHolderSince !== null && now - this.#silentHolderSince >= this.#startTimeoutMs;

    // What this look proves, apart from how it will be worded below.
    this.#proven = this.#intent !== "stopping" && deriveState(probe, "none") === "running";
    this.#lostProofs = this.#proven ? 0 : this.#lostProofs + 1;

    // Then, what this look means.
    let state: FleetState = deriveState(probe, this.#intent);
    let detail = "";
    if (this.#silentTooLong && this.#intent === "none" && state === "starting") {
      state = "stopped";
      // After a start that failed against this holder, the failure is what explains the screen.
      detail = this.#failure?.message ?? SILENT_LOCK;
    }
    if (state === "foreign" || state === "unclear") {
      this.#doubtStreak = this.#doubtKind === state ? this.#doubtStreak + 1 : 1;
      this.#doubtKind = state;
      if (this.#doubtStreak < 2) state = this.#snapshot.state;
      else if (state === "unclear") detail = doubt(probe);
    } else {
      this.#doubtStreak = 0;
      this.#doubtKind = null;
    }

    // A running fleet whose process is there but which did not answer one look is busy, not starting again: the
    // dashboard is not taken away for that. Three silent looks in a row are believed.
    if (this.#intent === "none" && state === "starting" && this.#snapshot.state === "running" && present && !probe.answering) {
      this.#silentStreak += 1;
      if (this.#silentStreak < 3) state = "running";
    } else {
      this.#silentStreak = 0;
    }

    // A reason is shown for as long as it explains what is on screen: a failed start until the fleet is up after
    // all, a failed stop until the fleet is down after all.
    if (this.#failure !== null) {
      const outdated = this.#failure.action === "start" ? state === "running" || state === "starting" : state === "stopped";
      if (outdated) this.#failure = null;
    }
    if (this.#failure !== null && detail === "") detail = this.#failure.message;
    if (this.#failure !== null && state === "stopped") state = "failed";
    this.#publish(state, detail);
  }

  #settle(action: "start" | "stop", message: string): void {
    this.#intent = "none";
    this.#failure = { action, message };
  }

  /** Start needs proof that nothing is there: no answer on the address, and nothing of the fleet in its folder. */
  #startAllowed(): boolean {
    const probe = this.#lastProbe;
    return this.#intent === "none" && probe !== null && !probe.answering && (probe.fleet.kind === "absent" || (probe.fleet.kind === "candidate" && this.#silentTooLong));
  }

  /**
   * Stop needs this fleet's own process proven, and its pid file written: that file is what `fleet stop` acts on.
   * Something answering on the fleet's address is not enough, neither is a process id, and neither is a fleet
   * process that merely holds the lock (a candidate).
   */
  #stopGeneration(): string | null {
    const fleet = this.#lastProbe?.fleet;
    return this.#intent !== "stopping" && fleet !== undefined && fleet.kind === "verified" && fleet.pidFile ? fleet.generation : null;
  }

  #publish(state: FleetState, detail: string): void {
    const previous = this.#snapshot;
    const next: Snapshot = {
      state, detail, label: this.#runtime.label, origin: this.#runtime.origin,
      canStart: this.#startAllowed(), canStop: this.#stopGeneration() !== null, proven: this.#proven, lostProofs: this.#lostProofs,
    };
    this.#snapshot = next;
    // A change in what was proven is news as well: the panel's On follows it while the worded state stays the same.
    if (previous.state === next.state && previous.detail === next.detail && previous.canStart === next.canStart && previous.canStop === next.canStop && previous.proven === next.proven) return;
    for (const listener of this.#listeners) {
      try {
        listener(next);
      } catch {
        // One listener must not keep the others from the news.
      }
    }
  }

  #schedule(): void {
    if (!this.#running) return;
    if (this.#timer !== null) this.#clearTimer(this.#timer);
    const busy = this.#intent !== "none" || this.#snapshot.state === "starting" || this.#snapshot.state === "stopping";
    this.#timer = this.#setTimer(() => {
      this.#timer = null;
      void this.refresh();
    }, busy ? this.#busyMs : this.#idleMs);
  }

  #setIntent(intent: Intent): void {
    this.#generation += 1;
    this.#intent = intent;
    this.#intentSince = this.#now();
    this.#failure = null;
    this.#startExitedBadly = false;
    this.#heldBeforeStart = null;
    this.#lastSignOfLife = this.#intentSince;
  }

  #fail(action: "start" | "stop", message: string): void {
    this.#generation += 1;
    this.#settle(action, message);
  }

  /** Start the fleet. Refused, with nothing done, unless a look right now proves that nothing is there. */
  async start(): Promise<Snapshot> {
    // Noted first, before any wait: the look below can take long, and the fleet may be left and chosen again in it.
    const leaves = this.#leaves;
    const before = await this.refresh();
    if (leaves !== this.#leaves) return this.#snapshot;
    if (!this.#startAllowed()) return before;
    const held = this.#lastProbe?.fleet;
    this.#setIntent("starting");
    this.#heldBeforeStart = held?.kind === "candidate" ? held.generation : null;
    // Noted before anything is awaited: whatever comes back from this start counts only while it is still this start
    // that is wanted. `end()` and every later action change the number.
    const generation = this.#generation;
    this.#publish("starting", "");
    try {
      const handle = await this.#runtime.start(() => generation === this.#generation);
      if (generation !== this.#generation) return this.#snapshot;
      void handle.exited.then(({ code }) => {
        // Exit 0 is a hand-over to a service, or a fleet that ran and was stopped: neither is a failed start.
        if (generation === this.#generation && code !== 0) this.#startExitedBadly = true;
        void this.refresh();
      });
    } catch (err) {
      // A start that failed after the person left this fleet, or after a later action began, says nothing about now.
      if (generation !== this.#generation) return this.#snapshot;
      this.#fail("start", err instanceof RuntimeError ? err.message : "The fleet could not be started");
    }
    return this.refresh();
  }

  /**
   * Stop the fleet this shell is pointed at. Refused, with nothing done, unless a look right now proves that fleet's
   * own process. The runtime proves it once more, for the same process, immediately before it sends the command.
   */
  async stop(): Promise<Snapshot> {
    // Noted first, before any wait. A Stop that was asked for one choice must not read the fleet of the next one
    // from the look below and stop that, without anyone having been asked about it.
    const leaves = this.#leaves;
    const before = await this.refresh();
    if (leaves !== this.#leaves) return this.#snapshot;
    const generation = this.#stopGeneration();
    if (generation === null) return before;
    this.#setIntent("stopping");
    const asked = this.#generation;
    this.#publish("stopping", "");
    try {
      // The runtime looks once more and asks this immediately before it sends the command: a stop that is no longer
      // wanted by then (the person chose another fleet while it was under way) sends nothing.
      const outcome = await this.#runtime.stop(generation, () => asked === this.#generation);
      if (asked !== this.#generation) return this.#snapshot;
      if (!outcome.ok) this.#fail("stop", outcome.message);
    } catch (err) {
      if (asked !== this.#generation) return this.#snapshot;
      this.#fail("stop", err instanceof RuntimeError ? err.message : "The fleet could not be stopped");
    }
    return this.refresh();
  }
}
