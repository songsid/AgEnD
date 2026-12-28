/**
 * M-5381: how long each step of delivering a person's message took, as one log line when the delivery ends. Log only: it reads the clock, keeps the
 * times in memory and writes once at the end — no timer, no file and no database, and nothing here can throw into a delivery or change what one does.
 *
 *   Delivery steps agent=atlas cli=claude-code source=web outcome=confirmed busy=1 recorded=-12 turn=3 ready=850 pasted=870 enter=1385 sent=1386 taken=4210 confirmed=6400 pastes=1 id=3f2a9c1d
 *
 * Every number is milliseconds from the message's arrival at the agent's send queue, on the monotonic clock:
 * - recorded:  when the dashboard took the message (web only, so before 0; waking a paused agent is in it);
 * - turn:      its turn in the agent's send queue came;
 * - ready:     the agent's screen could take it, just before the (last) paste; `pastes` says how many there were;
 * - pasted, enter, sent (✓; it is shown once, so a paste done again leaves it where it was);
 * - taken:     the time the CLI wrote beside it in its own transcript (a message queued behind a turn; read from the wall clock);
 * - confirmed (✓✓): AgEnD saw it. `confirmed` minus `taken` is AgEnD noticing late, not the agent being slow.
 *
 * Never the text, who sent it, the platform's ids or a file name: `id` is random and names nothing else.
 */
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { CLI_IDS } from "./cli-registry.js";

export type DeliveryStep = "turn" | "ready" | "pasted" | "enter" | "sent" | "taken" | "confirmed";
const ORDER: readonly DeliveryStep[] = ["turn", "ready", "pasted", "enter", "sent", "taken", "confirmed"];
/** Deliveries timed at once per agent; one over the cap ends the oldest's timing (its line says `untracked`). */
export const MAX_DELIVERIES_TIMED = 200;

interface Key { chatId?: string; messageId?: string }
interface Emitter { on(event: string, fn: (data: any) => void): unknown }
interface Options { agent: string; cli: () => string; log: (line: string) => void; mono?: () => number; wall?: () => number }

/** One delivery's times. The first time of a step stands, but a paste done again moves `ready` and all after it, `sent` excepted. */
export class DeliveryTimes {
  readonly id = randomUUID().slice(0, 8);
  private readonly at = new Map<DeliveryStep, number>();
  private pastes = 0;
  private busy = false;
  constructor(readonly source: string, private readonly start: number, private readonly recorded: number | null, private readonly again: boolean, private readonly mono: () => number) {}

  mark(step: DeliveryStep, ms?: number): void {
    try {
      const at = ms ?? this.mono() - this.start;
      if (step === "ready") { this.pastes++; for (const later of ORDER.slice(1)) if (later !== "sent") this.at.delete(later); }
      if (!this.at.has(step)) this.at.set(step, at);
    } catch { /* timing is never a reason for a delivery to fail */ }
  }
  /** The paste is in: into an idle prompt, or into a busy CLI's own queue. */
  pasted(busy: boolean): void { this.busy = busy; this.mark("pasted"); }
  line(agent: string, cli: string, outcome: string): string {
    const steps = ORDER.filter((s) => this.at.has(s)).map((s) => `${s}=${Math.round(this.at.get(s)!)}`);
    return ["Delivery steps", `agent=${agent}`, `cli=${cli}`, `source=${this.source}`, `outcome=${outcome}`, `busy=${this.busy ? 1 : 0}`, ...(this.again ? ["again=1"] : []),
      ...(this.recorded === null ? [] : [`recorded=${this.recorded}`]), ...steps, `pastes=${this.pastes}`, `id=${this.id}`].join(" ");
  }
}

const keyOf = (k: Key | undefined): string | null => (k?.messageId ? `${k.chatId ?? ""}\0${k.messageId}` : null);
/** The agent's name, as every other line of the log has it: kept to one word, so the line can be read by its spaces. */
const nameOf = (v: string): string => v.replace(/\s+/g, "_").slice(0, 120);
/**
 * The words this line may hold, each of them AgEnD's own. Membership, not spelling: `private-file.txt` is spelled like a reason and is none. A word missing
 * here is written as `other`, never as it came; a test holds PHASES and PROOFS against the ones daemon.ts reports.
 */
const SOURCES = new Set(["web", "discord", "telegram", "chat"]);
const CLIS: ReadonlySet<string> = new Set([...CLI_IDS, "unknown"]);
const ENDS = new Set(["confirmed", "cancelled", "unsent", "stopped", "replaced", "untracked", "not-taken", "unverifiable"]);
export const PHASES: ReadonlySet<string> = new Set(["unknown", "delivery", "not-written", "exception", "wake-failed", "tmux-unavailable", "fatal-startup", "hub-contact", "readiness", "pre-write",
  "input-residue", "paste", "submission-begin", "handoff-paste", "steer-paste", "steer-proof", "steer-accepted", "submit-enter", "stranded-input", "stranded-text-retry", "native-queue-submit",
  "native-queue-idle-wait", "native-queue-proof", "native-queue-redelivery", "post-submit-proof", "best-effort-submission"]);
export const PROOFS: ReadonlySet<string> = new Set(["unknown", "undelivered", "threw", "not-written", "wake-failed", "tmux-unavailable", "blocked-before-write", "persistence-unconfirmed", "stale",
  "timeout-before-write", "claude-session-refused", "dialog-or-input-not-ready", "input-transient-timeout", "readiness-timeout", "signin-lost", "stale-auth", "occupied-codex-composer",
  "queue-record-unavailable", "queue-no-longer-ready", "handoff-input-occupied", "handoff-input-unreadable", "non-retryable-tmux-error", "pane-in-tmux-mode", "retry-budget-exhausted", "box-not-this-paste", "box-read-late", "box-unread",
  "pre-enter-deadline", "tmux-send-keys-failed", "tmux-paste-failed", "enter-failed", "input-not-clear", "input-not-clear-timeout", "prompt-timeout", "stranded", "not-submitted",
  "pane-unreadable", "window-gone", "window-replaced", "unproven", "unverifiable", "unverified", "idle-wait-failed", "fenced", "fenced-before-enter", "permit-rejected"]);
const one = (known: ReadonlySet<string>, v: unknown): string => (typeof v === "string" && known.has(v) ? v : "other");
/** `failed:<phase>:<proof>`. A message that ended before its write names both in its proof (`readiness:timeout-before-write`). */
function failure(phase: unknown, proof: unknown): string {
  const [p, ...rest] = phase === "not-written" && typeof proof === "string" && proof.includes(":") ? proof.split(":") : [phase ?? "unknown", proof ?? "unknown"];
  return `failed:${one(PHASES, p)}:${one(PROOFS, rest.length === 1 ? rest[0] : undefined)}`;
}

export class DeliveryStepLog {
  private readonly open = new Map<string, { times: DeliveryTimes; start: number }>();
  private readonly mono: () => number;
  private readonly wall: () => number;

  constructor(emitter: Emitter, private readonly o: Options) {
    this.mono = o.mono ?? (() => performance.now()); this.wall = o.wall ?? Date.now;
    const on = <T>(event: string, fn: (data: T) => void) => emitter.on(event, (data: T) => { this.quiet(() => fn(data)); });
    // ✓, ✓✓ and ❌ as the person sees them: the daemon's own reports, whichever path of the delivery made them.
    on<Key>("message_delivered", (d) => this.open.get(keyOf(d) ?? "")?.times.mark("sent"));
    on<Key>("message_confirmed", (d) => { this.open.get(keyOf(d) ?? "")?.times.mark("confirmed"); this.end(d, "confirmed"); });
    on<Key & { phase?: string; proof?: string }>("message_failed", (d) => this.end(d, failure(d.phase, d.proof)));
    on<{ messages: Key[] }>("human_messages_cancelled", (d) => { for (const m of d.messages) this.end(m, "cancelled"); });
    on<{ messages: Key[] }>("human_messages_unsent", (d) => { for (const m of d.messages) this.end(m, "unsent"); });
    on<{ reason: string; messages: Key[] }>("human_handoffs_unsettled", (d) => { for (const m of d.messages) this.end(m, one(ENDS, d.reason)); });
  }

  /** A person's message arrived at the agent's send queue. `sentAt`: when the dashboard took it (same computer, same clock). */
  begin(k: Key | undefined, from: { source?: string; sentAt?: string; again?: boolean }): DeliveryTimes | undefined {
    return this.quiet(() => {
      const key = keyOf(k);
      if (!key) return undefined;
      this.end(k, "replaced");
      while (this.open.size >= MAX_DELIVERIES_TIMED) this.finish(this.open.keys().next().value!, "untracked");
      const sent = from.source === "web" && !from.again ? Date.parse(from.sentAt ?? "") : NaN, start = this.mono();
      const times = new DeliveryTimes(one(SOURCES, from.source ?? "chat"), start, Number.isFinite(sent) ? Math.min(0, Math.round(sent - this.wall())) : null, from.again === true, this.mono);
      this.open.set(key, { times, start });
      return times;
    });
  }
  /** The CLI's transcript says it took the message at `wallMs`. */
  taken(k: Key | undefined, wallMs: number): void {
    this.quiet(() => { const e = this.open.get(keyOf(k) ?? ""); if (e && Number.isFinite(wallMs)) e.times.mark("taken", Math.max(0, this.mono() - e.start - (this.wall() - wallMs))); });
  }
  /**
   * The delivery `times` was made for left the queue. `goesOn`: it was written, or is kept for the next CLI. If not, and nothing told how it ended (a redelivery
   * that is no longer this CLI's is dropped without a word), its times end here. One already told is gone by now; a newer one of the same message goes on.
   */
  queueLeft(times: DeliveryTimes | undefined, goesOn: boolean): void {
    this.quiet(() => { if (times && !goesOn) for (const [key, e] of this.open) if (e.times === times) { this.finish(key, "unsent"); break; } });
  }
  end(k: Key | undefined, outcome: string): void { this.quiet(() => { const key = keyOf(k); if (key) this.finish(key, outcome); }); }
  /** The agent stops: what each open delivery had reached. One kept for the next CLI is timed anew there (`again=1`). */
  stop(): void { this.quiet(() => { for (const key of [...this.open.keys()]) this.finish(key, "stopped"); }); }
  get size(): number { return this.open.size; }

  private finish(key: string, outcome: string): void {
    const e = this.open.get(key);
    if (!e) return;
    this.open.delete(key);
    this.o.log(e.times.line(nameOf(this.o.agent), one(CLIS, this.o.cli()), outcome));
  }
  /** Timing is never a reason for a delivery to fail. */
  private quiet<T>(fn: () => T): T | undefined { try { return fn(); } catch { return undefined; } }
}
