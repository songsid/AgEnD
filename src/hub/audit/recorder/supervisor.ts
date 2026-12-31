/**
 * M-5864: keeps the recorder's process going and hands it one batch at a time. Whatever goes wrong here stays here: the
 * Hub's own work never waits for the recorder and never fails because of it; the events wait in the Hub's database.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "../../../child-process.js";
import { fileURLToPath } from "node:url";
import { AUDIT_SOURCES, FrameReader, RECORDER_KEEP_DAYS, RECORDER_LIMITS, RECORDER_PROTOCOL, encodeFrame, isKeepDays, readRecorderAnswer, type AuditClass, type AuditSource, type HubToRecorder, type AuditFilter, type AuditPlace, type RecorderFound, type RecorderKept, type RecorderToHub } from "./protocol.js";
import type { HandoverBatch, HubAuditHandover } from "./handover.js";
import { HUB_AUDIT_RECORD_FILE } from "../record-files.js";

export { HUB_AUDIT_RECORD_FILE };
export interface RecorderTiming {
  /** From an event's commit to its batch. */
  readonly flushMs: number;
  /** Between two batches: at least this, and ten times what reading the last one took, so a long backlog leaves the Hub its time. */
  readonly pauseMs: number;
  readonly answerMs: number;
  readonly beatMs: number;
  /** Between two rounds of cleaning up. */
  readonly keepMs: number;
  readonly retryMs: number;
  readonly retryMaxMs: number;
  readonly closeMs: number;
}
export const RECORDER_TIMING: RecorderTiming = Object.freeze({ flushMs: RECORDER_LIMITS.flushMs, pauseMs: 50, answerMs: 15_000, beatMs: 60_000, keepMs: 3_600_000, retryMs: 1_000, retryMaxMs: 300_000, closeMs: 2_000 });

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
  /** From when the record is there: nothing before this can be claimed. Null while nobody knows. */
  readonly since: number | null;
  /** Nothing is cleaned up for a day: the Hub was off for longer than one, or the computer's clock jumped. */
  readonly cleaningHeld: boolean;
  /** The disk is full in so many days if nothing changes; null when it lasts or nobody can tell yet. */
  readonly daysLeft: number | null;
  /** The classes that have used 80 % of their room. */
  readonly tight: readonly AuditClass[];
}
/** From so many days on, the log says so. */
const WARN_DAYS = 14;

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
  /** How many full days events stay. Without it nothing is ever cleaned up. */
  days?: () => number;
  /** Person codes last used before this day are in no event any more. */
  unused?(day: number): void;
  /** M-5866: the file full addresses go to, null while they aren't kept. */
  addresses?(): string | null;
  start?: () => ChildProcessWithoutNullStreams;
  timing?: Partial<RecorderTiming>;
}

type Sent = { readonly n: number; readonly batch: HandoverBatch | null; readonly keep: boolean; readonly find?: Finding; readonly epoch?: string | null };
type Finding = { readonly filter: AuditFilter; readonly high: number | null; readonly after: AuditPlace | null; readonly addresses: boolean; done(found: RecorderFound): void; fail(error: Error): void; late?: ReturnType<typeof setTimeout> };
/** Questions that wait for the recorder: more are refused at once. */
const FINDS = 8;
export class HubAuditRecorderBusy extends Error { constructor() { super("the audit recorder can't answer now"); } }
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
  private readonly finds: Finding[] = [];
  /** The last thing sent was a question: what is due comes next, so questions never hold up events. */
  private asked = false;
  /** When to clean up next, on the clock that only goes forward. */
  private keepAt = 0;
  /** The address file this process knows of, and who waits until that is the one there should be. */
  private epoch: string | null = null;
  private waiters: (() => void)[] = [];
  /** When a round of cleaning up last came to its end, on the clock that only goes forward. */
  private keptAt = performance.now();
  private stuck = false;
  private since: number | null = null;
  private held = false;
  private daysLeft: number | null = null;
  private tight: readonly AuditClass[] = [];
  private short = "";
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
    return { running: this.ready, problem: this.problem, recordedAt: this.recordedAt, waiting: this.options.handover.waiting(), leftOut: this.leftOut, dropped: this.options.handover.droppedFields(),
      since: this.since, cleaningHeld: this.held, daysLeft: this.daysLeft, tight: this.tight };
  }
  /** Ask the record for a page. Refused at once when the recorder isn't there or has too many questions already. */
  find(filter: AuditFilter, high: number | null, after: AuditPlace | null, addresses = false): Promise<RecorderFound> {
    if (this.closed || !this.ready || this.finds.length >= FINDS) return Promise.reject(new HubAuditRecorderBusy());
    return new Promise((done, fail) => {
      const find: Finding = { filter, high, after, addresses, done, fail };
      find.late = setTimeout(() => { const at = this.finds.indexOf(find); if (at >= 0) { this.finds.splice(at, 1); fail(new HubAuditRecorderBusy()); } }, this.timing.answerMs);
      find.late.unref?.();
      this.finds.push(find);
      if (!this.sent && !this.asked) this.step();
    });
  }
  private refuse(): void {
    const all = [...this.finds.splice(0), ...(this.sent?.find ? [this.sent.find] : [])];
    for (const find of all) { clearTimeout(find.late); find.fail(new HubAuditRecorderBusy()); }
  }
  private wanted(): string | null { return this.options.addresses?.() ?? null; }
  /** Since how long addresses haven't been cleaned up: no round finished, or none could delete them. */
  uncleanedMs(): number { return performance.now() - this.keptAt; }
  /** No process holds another address file than the one there should be. One that doesn't answer is ended. */
  async settled(): Promise<void> {
    const there = (): boolean => !this.child || this.ready && this.epoch === this.wanted() && this.sent?.epoch === undefined;
    if (there()) return;
    if (this.ready && !this.sent) this.step();
    const changed = (ms: number) => new Promise<void>(resolve => { const late = setTimeout(resolve, ms); this.waiters.push(() => { clearTimeout(late); resolve(); }); });
    const until = performance.now() + this.timing.answerMs;
    while (!there() && performance.now() < until) await changed(until - performance.now());
    if (there()) return;
    this.abandon("no-answer");
    const gone = performance.now() + this.timing.closeMs * 2, child = this.child;
    while (this.child && this.child === child && performance.now() < gone) await changed(gone - performance.now());
    if (this.child && this.child === child) throw new Error("the audit recorder doesn't end");
  }
  private changed(): void { for (const waiter of this.waiters.splice(0)) waiter(); }
  /** What is on its way is either recorded or sent again after the next start. */
  async close(): Promise<void> {
    this.closed = true; this.ready = false; this.refuse();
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
      this.refuse();
      this.child = null; this.ready = false; this.sent = null;
      this.changed();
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
    // Not known: none is wanted then, and the first step asks again.
    try { this.epoch = this.wanted(); } catch { this.epoch = null; }
    this.write({ t: "open", v: RECORDER_PROTOCOL, home: this.options.home, file: this.options.file ?? HUB_AUDIT_RECORD_FILE, addresses: this.epoch });
  }
  /** Start again later. Longer each time, until one keeps going. */
  private relaunch(): void { this.after("restart", this.wait(), () => this.launch()); }
  private wait(): number { return Math.min(this.timing.retryMaxMs, this.timing.retryMs * 2 ** Math.min(this.failures++, 20)); }
  /** End this process; its exit starts the next one. */
  private abandon(why: string): void {
    this.hold(why); this.refuse();
    if (this.sent) this.sent = { n: this.sent.n, batch: this.sent.batch, keep: this.sent.keep };
    this.ready = false; this.leaving = this.child;   // whatever it still says counts for nothing
    this.stop("answer"); this.stop("step");
    this.child?.kill("SIGKILL");
  }

  private write(message: HubToRecorder): void { this.child?.stdin.write(encodeFrame(message)); }
  private send(batch: HandoverBatch | null): void {
    const n = ++this.n;
    this.sent = { n, batch, keep: false };
    this.after("answer", this.timing.answerMs, () => this.abandon("no-answer"));
    this.stop("beat");
    if (!batch) { this.write({ t: "beat", n, whole: this.options.handover.whole() }); return; }
    const { full: _full, ...rest } = batch;
    this.write({ ...rest, n });
  }
  /** One step of cleaning up, or false when it isn't time or nobody can say for how many days. */
  private clean(): boolean {
    if (!this.options.days || performance.now() < this.keepAt) return false;
    let days: number;
    try { days = Math.min(RECORDER_KEEP_DAYS.most, Math.max(RECORDER_KEEP_DAYS.least, this.options.days())); } catch { days = NaN; }
    if (!isKeepDays(days)) { this.keepAt = performance.now() + this.timing.beatMs; return false; }
    const n = ++this.n;
    this.sent = { n, batch: null, keep: true };
    this.after("answer", this.timing.answerMs, () => this.abandon("no-answer"));
    this.stop("beat");
    this.write({ t: "keep", n, days });
    return true;
  }
  private kept(answer: RecorderKept): void {
    this.keepAt = performance.now() + (answer.more ? 0 : this.timing.keepMs);
    this.since = answer.since;
    if (answer.held !== this.held) {
      this.held = answer.held;
      // A record that has just begun has nothing to clean up either; that is no news.
      if (answer.held && answer.since !== null && this.now() - answer.since > 86_400_000) this.tell("warn", "The Hub was off for more than a day, or this computer's clock jumped; its audit record deletes nothing for the next day");
    }
    if (answer.lost) this.tell("warn", "Some full addresses could not be stored in the Hub's audit record; their events are there", { count: answer.lost });
    if (answer.stuck !== this.stuck) {
      this.stuck = answer.stuck;
      if (answer.stuck) this.tell("warn", "Full addresses that are due could not be deleted from the Hub's audit record; trying again");
    }
    if (answer.more) return;
    if (!answer.stuck) this.keptAt = performance.now();
    this.daysLeft = answer.daysLeft; this.tight = answer.tight;
    const soon = answer.daysLeft !== null && answer.daysLeft <= WARN_DAYS, short = [soon ? "disk" : "", ...answer.tight].join();
    if (short !== this.short) {
      this.short = short;
      if (soon) this.tell("warn", "The disk of the Hub's audit record will soon be full", { days: answer.daysLeft });
      if (answer.tight.length) this.tell("warn", "The Hub's audit record has used most of the room for some events", { kinds: answer.tight.join() });
    }
    try { this.options.unused?.(answer.unused); } catch { /* the next round tries again */ }
  }
  private answered(answer: RecorderToHub): void {
    if (answer.t === "failed") return this.abandon(answer.reason === "newer" ? "newer-record" : answer.reason);
    if (answer.t === "ready") {
      if (this.ready) return this.abandon("protocol");
      this.stop("answer");
      try { this.options.handover.attach(answer.cursors); } catch { return this.abandon("hub-storage"); }
      this.ready = true; this.opening = true;
      this.fill(); this.step(); this.changed();
      return;
    }
    const sent = this.sent;
    if (!this.ready || !sent || sent.n !== answer.n || answer.t !== "no" && (sent.keep !== (answer.t === "kept") || !!sent.find !== (answer.t === "found"))) return this.abandon("protocol");
    this.stop("answer");
    this.sent = null;
    if (sent.find) {
      clearTimeout(sent.find.late);
      if (answer.t === "found") sent.find.done(answer); else sent.find.fail(new HubAuditRecorderBusy());
      this.after("step", this.timing.pauseMs, () => this.step());
      return;
    }
    if (answer.t === "found") return;   // checked above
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
    if (answer.t === "kept") this.kept(answer);
    if (sent.epoch !== undefined) { this.epoch = sent.epoch; this.changed(); }
    if (sent.batch) try { this.options.handover.delivered(sent.batch); } catch { return this.abandon("hub-storage"); }
    this.after("step", Math.max(this.timing.pauseMs, Math.min(1_000, this.took * 10)), () => this.step());
  }
  private step(): void {
    if (this.closed || !this.ready || this.sent) return;
    const began = performance.now();
    let epoch = this.epoch;
    try { epoch = this.wanted(); } catch { /* the next step asks again */ }
    if (epoch !== this.epoch) {
      const n = ++this.n;
      this.sent = { n, batch: null, keep: false, epoch };
      this.stop("step"); this.stop("beat");
      this.after("answer", this.timing.answerMs, () => this.abandon("no-answer"));
      this.write({ t: "addresses", n, epoch });
      return;
    }
    if (!this.asked && this.finds.length) {
      const find = this.finds.shift()!, n = ++this.n;
      this.asked = true; this.sent = { n, batch: null, keep: false, find };
      this.stop("step"); this.stop("beat");
      this.after("answer", this.timing.answerMs, () => this.abandon("no-answer"));
      this.write({ t: "find", n, filter: find.filter, high: find.high, after: find.after, addresses: find.addresses });
      return;
    }
    this.asked = false;
    // Events first; but one that never comes to an end can't put off the cleaning up for ever.
    if (began - this.keepAt > this.timing.keepMs && this.launchedAt + this.timing.keepMs < began && this.clean()) return;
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
    this.took = 0;
    if (this.finds.length) return this.step();
    if (this.clean()) return;
    this.after("beat", this.timing.beatMs, () => { if (!this.sent && this.ready && !this.clean()) this.send(null); });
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
