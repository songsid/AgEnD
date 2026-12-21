import { HubProtocolError } from "./validation.js";

/**
 * M-4217: one person can't take a shared agent's whole queue. A person's unanswered questions to one shared agent: the next
 * waits until one is answered, cancelled or expires (the user, 12-07).
 */
export const OPEN_QUESTIONS_PER_AGENT = 3;
/** M-4217: a person's room messages that reach agents (an @agent, or @all with agents in the room), per minute across the browser and AI apps. */
export const AGENT_MENTIONS_PER_MINUTE = 10;

/** The 4th open question. A protocol `backpressure` for callers that only know codes; the HTTP API answers `open-questions`. */
export class HubOpenQuestionsLimit extends HubProtocolError {
  readonly limit = OPEN_QUESTIONS_PER_AGENT;
  constructor() {
    super("backpressure");
    this.message = `Not asked: you already have ${OPEN_QUESTIONS_PER_AGENT} questions waiting for this agent. Ask again when one is answered.`;
  }
}

/**
 * Per person, in memory (a restart forgets a minute's count, which is fine for a pace). `admit` → null, or when the next
 * one may go; `record` counts one committed message. The person's own entry is pruned on each call, and everyone's
 * expired entries once a window.
 */
export class PersonAgentPacer {
  private readonly sent = new Map<string, number[]>();
  private sweptAt = 0;
  constructor(private readonly now: () => number, private readonly limit = AGENT_MENTIONS_PER_MINUTE, private readonly windowMs = 60_000) {}
  admit(person: string): number | null {
    const now = this.now();
    // Prism #4909: at most once a window, people whose last message is out of it are forgotten (one-off posters don't pile up).
    if (now - this.sweptAt >= this.windowMs) {
      this.sweptAt = now;
      for (const [who, list] of this.sent) if ((list[list.length - 1] ?? 0) <= now - this.windowMs) this.sent.delete(who);
    }
    const kept = (this.sent.get(person) ?? []).filter(at => at > now - this.windowMs);
    if (kept.length) this.sent.set(person, kept); else this.sent.delete(person);
    return kept.length >= this.limit ? kept[kept.length - this.limit]! + this.windowMs : null;
  }
  /** How many people are remembered (tests). */
  get size(): number { return this.sent.size; }
  record(person: string): void {
    const list = this.sent.get(person) ?? [];
    list.push(this.now()); this.sent.set(person, list);
  }
}
