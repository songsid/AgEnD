/**
 * The fleet's state as the window shows it, and the two actions a person has: Start and Stop.
 *
 * The state is never remembered from what the shell did. It is read from the daemon each time (`DaemonRuntime.probe`),
 * because the fleet outlives the shell: it may have been started in a terminal, by a service or by an earlier run of
 * this app, and stopped the same way. What the shell did only decides how an in-between reading is worded: nothing
 * answering just after Start is "starting", not "stopped".
 */
import { RuntimeError, type DaemonProbe, type DaemonRuntime } from "./daemon-runtime.js";

export type FleetState = "stopped" | "starting" | "running" | "stopping" | "foreign" | "failed";

/** What the shell last asked for and is still waiting on. */
export type Intent = "none" | "starting" | "stopping";

export interface Snapshot {
  state: FleetState;
  /** A sentence for the person when the state alone does not say enough. Never a token or a code. */
  detail: string;
  /** Which fleet this is: the runtime's label and address. */
  label: string;
  origin: string;
}

/**
 * The state one probe means, given what the shell is waiting for. Pure.
 *
 * `foreign`: something answers on the fleet's address but this fleet's own `fleet.pid` names no living process. It is
 * another program, or another fleet on the same port. The shell then offers neither Start nor Stop: Start would fail
 * on the taken port, and Stop must never be aimed at something that is not this fleet.
 */
export function deriveState(probe: DaemonProbe, intent: Intent): Exclude<FleetState, "failed"> {
  if (intent === "stopping") return probe.answering || probe.pid !== null ? "stopping" : "stopped";
  if (probe.answering && probe.pid === null) return "foreign";
  if (probe.answering) return probe.startupComplete ? "running" : "starting";
  if (probe.pid !== null) return "starting";     // the process is there and not listening yet
  return intent === "starting" ? "starting" : "stopped";
}

export interface ControllerOptions {
  /** How often the daemon is looked at while nothing is expected to change, and while something is. */
  idleIntervalMs?: number;
  busyIntervalMs?: number;
  /** How long nothing may answer after Start before the start is called failed. */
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
  /** Set when a start or stop ended badly; shown until the next action or until the fleet is seen running. */
  #failure: string | null = null;
  /** The start command ended with an error before the fleet ever answered. */
  #startExitedBadly = false;
  #sawAnswerSinceStart = false;
  /** `foreign` is shown only when two looks in a row say so: a fleet that is stopping removes its pid file a moment before it stops answering. */
  #foreignStreak = 0;
  #snapshot: Snapshot;
  #timer: unknown = null;
  #running = false;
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
    this.#snapshot = { state: "stopped", detail: "", label: runtime.label, origin: runtime.origin };
  }

  get snapshot(): Snapshot {
    return this.#snapshot;
  }

  subscribe(listener: Listener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Begin looking at the daemon on a timer. Resolves after the first look. */
  async begin(): Promise<Snapshot> {
    this.#running = true;
    return this.refresh();
  }

  /** Stop looking. The daemon is not touched. */
  end(): void {
    this.#running = false;
    if (this.#timer !== null) this.#clearTimer(this.#timer);
    this.#timer = null;
  }

  /** Look at the daemon now. Concurrent calls share one look. */
  refresh(): Promise<Snapshot> {
    this.#refreshing ??= this.#look().finally(() => {
      this.#refreshing = null;
    });
    return this.#refreshing;
  }

  async #look(): Promise<Snapshot> {
    const generation = this.#generation;
    let probe: DaemonProbe;
    try {
      probe = await this.#runtime.probe();
    } catch {
      probe = { answering: false, startupComplete: false, pid: null };
    }
    // An action taken while the probe was in flight changed what this reading means: drop it, the action looks again.
    if (generation === this.#generation) this.#apply(probe);
    this.#schedule();
    return this.#snapshot;
  }

  #apply(probe: DaemonProbe): void {
    if (probe.answering) this.#sawAnswerSinceStart = true;
    let state: FleetState = deriveState(probe, this.#intent);
    let detail = "";

    if (state === "foreign") {
      this.#foreignStreak += 1;
      if (this.#foreignStreak < 2) state = this.#snapshot.state === "foreign" ? "foreign" : this.#snapshot.state;
    } else {
      this.#foreignStreak = 0;
    }

    const waited = this.#now() - this.#intentSince;
    if (this.#intent === "starting") {
      if (state === "running") {
        this.#intent = "none";
        this.#failure = null;
      } else if (!probe.answering && probe.pid === null && this.#startExitedBadly) {
        this.#intent = "none";
        this.#failure = `The fleet did not start. Its output is in ${this.#runtime.startLogPath}`;
      } else if (!this.#sawAnswerSinceStart && waited > this.#startTimeoutMs) {
        this.#intent = "none";
        this.#failure = `The fleet did not answer after it was started. Its output is in ${this.#runtime.startLogPath}`;
      }
    } else if (this.#intent === "stopping") {
      if (state === "stopped") {
        this.#intent = "none";
        this.#failure = null;
      } else if (waited > this.#stopTimeoutMs) {
        this.#intent = "none";
        this.#failure = "The fleet is still running after it was asked to stop";
      }
    }
    if (this.#intent === "none") {
      state = this.#foreignStreak >= 2 ? "foreign" : deriveState(probe, "none") === "foreign" ? this.#snapshot.state : deriveState(probe, "none");
      if (state === "running") this.#failure = null;
    }
    if (this.#failure !== null && (state === "stopped" || state === "running" || state === "starting")) {
      // A failed start leaves "stopped"; a failed stop leaves the fleet as it is. Either way the reason is shown.
      detail = this.#failure;
      if (state === "stopped") state = "failed";
    }
    this.#publish({ state, detail, label: this.#runtime.label, origin: this.#runtime.origin });
  }

  #publish(next: Snapshot): void {
    const previous = this.#snapshot;
    this.#snapshot = next;
    if (previous.state === next.state && previous.detail === next.detail) return;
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
    this.#sawAnswerSinceStart = false;
  }

  #fail(message: string): void {
    this.#generation += 1;
    this.#intent = "none";
    this.#failure = message;
  }

  /** Start the fleet. Refused, with nothing done, unless the fleet is seen stopped right now. */
  async start(): Promise<Snapshot> {
    const before = await this.refresh();
    if (before.state !== "stopped" && before.state !== "failed") return before;
    this.#setIntent("starting");
    this.#publish({ ...this.#snapshot, state: "starting", detail: "" });
    try {
      const handle = await this.#runtime.start();
      const generation = this.#generation;
      void handle.exited.then(({ code }) => {
        // Exit 0 is a hand-over to a service, or a fleet that ran and was stopped: neither is a failed start.
        if (generation === this.#generation && code !== 0) this.#startExitedBadly = true;
        void this.refresh();
      });
    } catch (err) {
      this.#fail(err instanceof RuntimeError ? err.message : "The fleet could not be started");
    }
    return this.refresh();
  }

  /**
   * Stop the fleet this shell is pointed at. Refused, with nothing done, unless that fleet is seen running or
   * starting right now: never when something else answers on its address.
   */
  async stop(): Promise<Snapshot> {
    const before = await this.refresh();
    if (before.state !== "running" && before.state !== "starting") return before;
    this.#setIntent("stopping");
    this.#publish({ ...this.#snapshot, state: "stopping", detail: "" });
    try {
      const outcome = await this.#runtime.stop();
      if (!outcome.ok) this.#fail(outcome.message);
    } catch (err) {
      this.#fail(err instanceof RuntimeError ? err.message : "The fleet could not be stopped");
    }
    return this.refresh();
  }
}
