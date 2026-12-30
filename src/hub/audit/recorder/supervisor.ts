/**
 * M-5864: keeps the recorder's process going and hands it one batch at a time. Whatever goes wrong here stays here: the
 * Hub's own work never waits for the recorder and never fails because of it; the events wait in the Hub's database.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "../../../child-process.js";
import { fileURLToPath } from "node:url";
import { AUDIT_SOURCES, FrameReader, RECORDER_LIMITS, RECORDER_PROTOCOL, encodeFrame, readRecorderAnswer, type AuditClass, type AuditSource, type HubToRecorder, type RecorderToHub } from "./protocol.js";
import type { HandoverBatch, HubAuditHandover } from "./handover.js";

export const HUB_AUDIT_RECORD_FILE = "hub/audit/record.sqlite";
export interface RecorderTiming {
  /** From an event's commit to its batch. */
  readonly flushMs: number;
  /** Between two batches: at least this, and ten times what reading the last one took, so a long backlog leaves the Hub its time. */
  readonly pauseMs: number;
  readonly answerMs: number;
  readonly beatMs: number;
  readonly retryMs: number;
  readonly retryMaxMs: number;
  readonly closeMs: number;
}
export const RECORDER_TIMING: RecorderTiming = Object.freeze({ flushMs: RECORDER_LIMITS.flushMs, pauseMs: 50, answerMs: 15_000, beatMs: 60_000, retryMs: 1_000, retryMaxMs: 300_000, closeMs: 2_000 });

const STEADY_MS = 60_000;
export interface HubAuditRecorderStatus {
  /** The recorder runs and said where it is. */
  readonly running: boolean;
  /** What it is held up by: a code, null when nothing. */
  readonly problem: string | null;
  /** When it last had a batch on its disk. */
  readonly recordedAt: number | null;
  /** What waits in the Hub, and since when: how far the record lags. */
  readonly waiting: ReturnType<HubAuditHandover["waiting"]>;
  /** The classes the recorder leaves out for want of room. Never the administrators' events. */
  readonly leftOut: readonly AuditClass[];
  readonly dropped: Readonly<Record<string, number>>;
}

/** The recorder's process. An empty environment: it needs nothing of the Hub's, and gets nothing. */
export function spawnRecorder(): ChildProcessWithoutNullStreams {
  const source = import.meta.url.endsWith(".ts"), entry = fileURLToPath(new URL(source ? "./main.ts" : "./main.js", import.meta.url));
  return spawn(process.execPath, ["--max-old-space-size=64", ...(source ? ["--import", import.meta.resolve("tsx")] : []), entry],
    { env: {}, cwd: "/", stdio: ["pipe", "pipe", "ignore"], windowsHide: true }) as unknown as ChildProcessWithoutNullStreams;
}

export interface HubAuditSupervisorOptions {
  home: string;
  file?: string;
  handover: Pick<HubAuditHandover, "attach" | "next" | "delivered" | "droppedFields" | "waiting" | "whole">;
  log(level: "info" | "warn", message: string, meta?: Record<string, unknown>): void;
  now?: () => number;
  start?: () => ChildProcessWithoutNullStreams;
  timing?: Partial<RecorderTiming>;
}

type Sent = { readonly n: number; readonly batch: HandoverBatch | null };
export class HubAuditSupervisor {
  private readonly timing: RecorderTiming;
  private readonly now: () => number;
  private child: ChildProcessWithoutNullStreams | null = null;
  /** The process that was told to go. */
  private leaving: ChildProcessWithoutNullStreams | null = null;
  private launchedAt = 0;
  private ready = false;
  private closed = false;
  private n = 0;
  /** What the recorder has not answered yet: never more than one. */
  private sent: Sent | null = null;
  private readonly due = new Set<AuditSource>();
  /** The recorder has just started: the first thing it hears is which Hub this is. */
  private opening = false;
  private leftOut: readonly AuditClass[] = [];
  /** What the last batch was from: with both due, the other one is next, so neither can keep the other waiting. */
  private last: "chain" | "pending" = "chain";
  private failures = 0;
  /** What reading the last batch took. */
  private took = 0;
  private problem: string | null = null;
  private told: string | null = null;
  private recordedAt: number | null = null;
  private readonly timers = new Map<"flush" | "step" | "answer" | "beat" | "restart", ReturnType<typeof setTimeout>>();

  constructor(private readonly options: HubAuditSupervisorOptions) {
    this.timing = { ...RECORDER_TIMING, ...options.timing };
    this.now = options.now ?? Date.now;
  }

  start(): void { if (!this.child && !this.closed) this.launch(); }
  /** There is a new event. Cheap, and called inside somebody else's transaction: it only sets a timer. */
  wake(): void {
    if (this.closed || !this.ready || this.timers.has("flush")) return;
    this.after("flush", this.timing.flushMs, () => { this.fill(); if (!this.sent && !this.timers.has("step")) this.step(); });
  }
  status(): HubAuditRecorderStatus {
    return { running: this.ready, problem: this.problem, recordedAt: this.recordedAt, waiting: this.options.handover.waiting(), leftOut: this.leftOut, dropped: this.options.handover.droppedFields() };
  }
  /** What is on its way is either recorded or sent again after the next start. */
  async close(): Promise<void> {
    this.closed = true; this.ready = false;
    for (const name of [...this.timers.keys()]) this.stop(name);
    const child = this.child;
    if (!child || child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;
    await new Promise<void>(resolve => {
      const done = (): void => { clearTimeout(hard); clearTimeout(give); resolve(); };
      const hard = setTimeout(() => child.kill("SIGKILL"), this.timing.closeMs), give = setTimeout(done, this.timing.closeMs * 2);
      child.once("exit", done);
      child.stdin.end();
    });
  }

  private after(name: "flush" | "step" | "answer" | "beat" | "restart", ms: number, run: () => void): void {
    this.stop(name);
    const timer = setTimeout(() => { this.timers.delete(name); run(); }, ms);
    timer.unref?.();
    this.timers.set(name, timer);
  }
  private stop(name: "flush" | "step" | "answer" | "beat" | "restart"): void {
    const timer = this.timers.get(name);
    if (timer) { clearTimeout(timer); this.timers.delete(name); }
  }
  private fill(): void { for (const source of AUDIT_SOURCES) this.due.add(source); }

  private launch(): void {
    let child: ChildProcessWithoutNullStreams;
    try { child = (this.options.start ?? spawnRecorder)(); }
    catch { this.hold("start"); this.relaunch(); return; }
    this.child = child; this.launchedAt = performance.now();
    const reader = new FrameReader();
    let over = false;
    const gone = (why: string): void => {
      if (over) return;
      over = true;
      if (this.child !== child) return;
      this.child = null; this.ready = false; this.sent = null;
      for (const name of ["answer", "step", "beat", "flush"] as const) this.stop(name);
      if (this.closed) return;
      this.hold(this.problem ?? why);
      this.relaunch();
    };
    // Without a process there is no exit to wait for; with one, the next starts only after this one has gone, or two
    // would hold the same database.
    child.on("error", () => { if (child.pid === undefined) gone("start"); });
    child.on("exit", () => gone("stopped"));
    child.stdin.on("error", () => { child.kill("SIGKILL"); });
    child.stdout.on("error", () => { child.kill("SIGKILL"); });
    child.stdout.on("data", (piece: Buffer) => {
      if (over || this.closed || this.leaving === child) return;
      let messages: unknown[];
      try { messages = reader.push(piece); } catch { return this.abandon("protocol"); }
      for (const message of messages) {
        const answer = readRecorderAnswer(message);
        if (!answer) return this.abandon("protocol");
        if (this.child === child && this.leaving !== child) this.answered(answer);
      }
    });
    this.after("answer", this.timing.answerMs, () => this.abandon("no-answer"));
    this.write({ t: "open", v: RECORDER_PROTOCOL, home: this.options.home, file: this.options.file ?? HUB_AUDIT_RECORD_FILE });
  }
  /** Start again later. Longer each time, until one keeps going. */
  private relaunch(): void { this.after("restart", this.wait(), () => this.launch()); }
  private wait(): number { return Math.min(this.timing.retryMaxMs, this.timing.retryMs * 2 ** Math.min(this.failures++, 20)); }
  /** End this process; its exit starts the next one. */
  private abandon(why: string): void {
    this.hold(why);
    this.ready = false; this.leaving = this.child;   // whatever it still says counts for nothing
    this.stop("answer"); this.stop("step");
    this.child?.kill("SIGKILL");
  }

  private write(message: HubToRecorder): void { this.child?.stdin.write(encodeFrame(message)); }
  private send(batch: HandoverBatch | null): void {
    const n = ++this.n;
    this.sent = { n, batch };
    this.after("answer", this.timing.answerMs, () => this.abandon("no-answer"));
    this.stop("beat");
    if (!batch) { this.write({ t: "beat", n, whole: this.options.handover.whole() }); return; }
    const { full: _full, ...rest } = batch;
    this.write({ ...rest, n });
  }
  private answered(answer: RecorderToHub): void {
    if (answer.t === "failed") return this.abandon(answer.reason === "newer" ? "newer-record" : answer.reason);
    if (answer.t === "ready") {
      if (this.ready) return this.abandon("protocol");
      this.stop("answer");
      try { this.options.handover.attach(answer.cursors); } catch { return this.abandon("hub-storage"); }
      this.ready = true; this.opening = true;
      this.fill(); this.step();
      return;
    }
    const sent = this.sent;
    if (!this.ready || !sent || sent.n !== answer.n) return this.abandon("protocol");
    this.stop("answer");
    this.sent = null;
    if (answer.t === "no") {
      this.hold(`record-${answer.reason}`);
      // Another position than the Hub thought, or a batch it can't read: ask again where it is. The rest passes by itself.
      if (answer.reason === "mismatch" || answer.reason === "invalid") return this.abandon(`record-${answer.reason}`);
      if (sent.batch) this.due.add(sent.batch.source);
      this.after("step", this.wait(), () => this.step());
      return;
    }
    // One that works a moment and stops again is still in trouble: the pauses only start over once it has kept going.
    if (performance.now() - this.launchedAt >= STEADY_MS) this.failures = 0;
    if (sent.batch) this.recordedAt = this.now();
    this.recovered();
    this.room(answer.out);
    if (sent.batch) try { this.options.handover.delivered(sent.batch); } catch { return this.abandon("hub-storage"); }
    this.after("step", Math.max(this.timing.pauseMs, Math.min(1_000, this.took * 10)), () => this.step());
  }
  private step(): void {
    if (this.closed || !this.ready || this.sent) return;
    const began = performance.now();
    try {
      // Last what strangers cause.
      const events = this.last === "pending" ? ["chain", "pending"] as const : ["pending", "chain"] as const;
      const order: readonly AuditSource[] = this.opening ? ["denials", ...events] : [...events, "denials"];
      this.opening = false;
      for (const source of order) {
        if (!this.due.has(source)) continue;
        const batch = this.options.handover.next(source);
        if (batch) {
          this.took = performance.now() - began;
          if (source !== "denials") this.last = source;
          if (!batch.full) this.due.delete(source);   // now, not with the answer: what comes in between is due again
          this.send(batch);
          return;
        }
        this.due.delete(source);
      }
    } catch {
      this.hold("hub-storage");
      this.after("step", this.wait(), () => this.step());
      return;
    }
    this.after("beat", this.timing.beatMs, () => { if (!this.sent && this.ready) this.send(null); });
  }

  /** Told once per reason, not at every try. */
  private hold(problem: string): void {
    this.problem = problem;
    if (this.told === problem || this.closed) return;
    this.told = problem;
    this.tell("warn", "The Hub's audit recorder is held up; its events wait in the Hub's database", { reason: problem });
  }
  private room(out: readonly AuditClass[]): void {
    const before = this.leftOut.join(), after = out.join();
    this.leftOut = out;
    if (before === after) return;
    if (after) this.tell("warn", "The Hub's audit record is short of room and leaves some events out", { kinds: after });
    else this.tell("info", "The Hub's audit record has room again");
  }
  private recovered(): void {
    this.problem = null;
    if (!this.told) return;
    this.told = null;
    this.tell("info", "The Hub's audit recorder works again");
  }
  private tell(level: "info" | "warn", message: string, meta?: Record<string, unknown>): void {
    try { this.options.log(level, message, meta); } catch { /* the log can't stop the recorder */ }
  }
}
