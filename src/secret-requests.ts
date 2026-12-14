/**
 * M-4302 P2 (docs/design/agent-secrets.md §4.1): an agent's ask for a secret — `reply { secret_request: { name, for } }`.
 * Only the named person may answer, once, within 15 minutes; the value goes to the saver (agent-secrets.ts) and the
 * agent is told the same one line as a sent secret. Held in memory: a restart ends every open ask (the card says so on
 * its next click, and the agent may ask again).
 *
 * Limits (Fable): one open ask per (agent, person) — a second replaces nothing and is refused — and at most
 * ASKS_PER_HOUR asks per agent in any hour, so a looping or injected agent cannot fill a channel with cards.
 */
import { randomBytes } from "node:crypto";

export const SECRET_REQUEST_TTL_MS = 15 * 60_000;
export const SECRET_ASKS_PER_HOUR = 5;
const HOUR_MS = 60 * 60_000;

export interface SecretRequestPerson { adapterId: string; userId: string; name: string }
export interface SecretRequestPlace { adapterId: string; chatId: string; threadId?: string }
export type SecretRequestState = "open" | "saved" | "expired";
/** Origin of the request. All answers use the verified web form. */
export type SecretAskWhere = "web" | "discord" | "telegram";
export interface SecretFormHints {
  purpose?: string;
  expects?: string[];
  reason?: string;
  level?: "secret" | "top_secret";
}
export interface SecretRequest extends SecretFormHints {
  expectedRevision?: string;
  id: string;
  instance: string;
  name: string;
  person: SecretRequestPerson;
  place: SecretRequestPlace;
  /** The name was saved already when it was asked: the card says the answer replaces it. */
  replaces: boolean;
  created: number;
  expires: number;
  state: SecretRequestState;
  /** The card's message, once sent (the place's id for it). */
  messageId?: string;
}
/** What a page shows of an ask: never more than this. */
export interface SecretRequestView extends SecretFormHints { id: string; name: string; for: string; replaces: boolean; state: SecretRequestState }
export type SecretRequestRefusal = "pending" | "limit";
export type SecretClaimRefusal = "gone" | "not_for_you";

export interface SecretRequestsDeps {
  now?: () => number;
  /** An open ask ran out (not answered): edit its card, tell the agent. Never throws into the store. */
  onExpired(request: SecretRequest): void;
  setTimer?: (fn: () => void, ms: number) => { unref?(): void };
  clearTimer?: (t: unknown) => void;
}

export function secretRequestView(r: SecretRequest): SecretRequestView {
  return { ...(r.purpose ? { purpose: r.purpose } : {}), ...(r.reason ? { reason: r.reason } : {}),
    ...(r.expects ? { expects: r.expects } : {}), ...(r.level ? { level: r.level } : {}), id: r.id, name: r.name, for: r.person.name, replaces: r.replaces, state: r.state };
}

export class SecretRequests {
  private readonly open = new Map<string, SecretRequest>();
  private readonly timers = new Map<string, unknown>();
  private readonly answering = new Set<string>();
  private readonly asked = new Map<string, number[]>();      // instance → ask times in the last hour
  private readonly now: () => number;
  constructor(private readonly deps: SecretRequestsDeps) { this.now = deps.now ?? Date.now; }

  /** A new ask, or why not: the person has one open from this agent, or the agent asked too often this hour. */
  create(input: SecretFormHints & { expectedRevision?: string; instance: string; name: string; person: SecretRequestPerson; place: SecretRequestPlace; replaces: boolean }): SecretRequest | { refused: SecretRequestRefusal } {
    const now = this.now();
    for (const r of this.open.values()) {
      if (r.instance === input.instance && r.person.adapterId === input.person.adapterId && r.person.userId === input.person.userId) return { refused: "pending" };
    }
    const times = (this.asked.get(input.instance) ?? []).filter((t) => now - t < HOUR_MS);
    if (times.length >= SECRET_ASKS_PER_HOUR) { this.asked.set(input.instance, times); return { refused: "limit" }; }
    times.push(now); this.asked.set(input.instance, times);
    const r: SecretRequest = { ...input, person: { ...input.person }, place: { ...input.place }, id: randomBytes(16).toString("hex"),
      created: now, expires: now + SECRET_REQUEST_TTL_MS, state: "open" };
    this.open.set(r.id, r);
    const timer = (this.deps.setTimer ?? setTimeout)(() => this.expire(r.id), SECRET_REQUEST_TTL_MS);
    (timer as { unref?(): void }).unref?.();
    this.timers.set(r.id, timer);
    return r;
  }

  /** The ask was never shown (its send failed): gone, and it does not count against the hour. */
  discard(id: string): void {
    const r = this.open.get(id);
    if (!r) return;
    this.end(id);
    const times = this.asked.get(r.instance);
    if (times) { const i = times.indexOf(r.created); if (i >= 0) times.splice(i, 1); }
  }

  bind(id: string, messageId: string): void { const r = this.open.get(id); if (r) r.messageId = messageId; }
  get(id: string): SecretRequest | undefined { return this.open.get(id); }

  /** A removed instance's open forms cannot save into a future instance with the same name. */
  forgetInstance(instance: string): SecretRequest[] {
    const removed = [...this.open.values()].filter(r => r.instance === instance);
    for (const r of removed) this.end(r.id);
    this.asked.delete(instance);
    return removed;
  }

  /** Whether `actor` may answer ask `id` now: the open ask, or why not. Nothing changes (a Discord click asks this). */
  check(id: string, actor: { adapterId: string; userId: string }): SecretRequest | { refused: SecretClaimRefusal; request?: SecretRequest } {
    const r = typeof id === "string" ? this.open.get(id) : undefined;
    if (!r || r.state !== "open" || this.now() >= r.expires) return { refused: "gone" };
    if (r.person.adapterId !== actor.adapterId || r.person.userId !== actor.userId) return { refused: "not_for_you", request: r };
    return r;
  }

  /**
   * The answer begins: `check`, and the ask is held while its value is saved — a second answer meanwhile (a double
   * submit) is refused as gone. Then `settle` (saved) or `release` (the save failed: it may be answered again).
   */
  claim(id: string, actor: { adapterId: string; userId: string }): SecretRequest | { refused: SecretClaimRefusal; request?: SecretRequest } {
    const r = this.check(id, actor);
    if ("refused" in r) return r;
    if (this.answering.has(id)) return { refused: "gone" };
    this.answering.add(id);
    return r;
  }
  release(id: string): void {
    this.answering.delete(id);
    const r = this.open.get(id);
    if (r && this.now() >= r.expires) this.expire(id);      // its time ran out while the save was failing
  }

  /** The value was saved: the ask is answered (once). Returns it, or null when it was no longer open. */
  settle(id: string): SecretRequest | null {
    const r = this.open.get(id);
    if (!r || r.state !== "open") return null;
    r.state = "saved";
    this.end(id);
    return r;
  }

  private expire(id: string): void {
    const r = this.open.get(id);
    if (!r || r.state !== "open") return;
    if (this.answering.has(id)) { r.expires = Math.min(r.expires, this.now()); return; }   // settle or release decides
    r.state = "expired";
    this.end(id);
    try { this.deps.onExpired(r); } catch { /* the card stays as it was; the ask is gone either way */ }
  }

  private end(id: string): void {
    this.open.delete(id);
    this.answering.delete(id);
    const t = this.timers.get(id);
    if (t !== undefined) (this.deps.clearTimer ?? clearTimeout)(t as never);
    this.timers.delete(id);
  }

  /** Every open ask ends now (AgEnD stopping); no agent is told. */
  close(): void { for (const id of [...this.open.keys()]) this.end(id); }
}
