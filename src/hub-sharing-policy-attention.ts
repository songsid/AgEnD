/**
 * M-4097 P3 (S-284): what AgEnD does while a shared agent's first Hub question waits for a sharing policy
 * (docs/design/hub-sharing-policy-by-conversation.zh-TW.md §2, §5, §6).
 *
 * P1 holds the question and publishes a snapshot of open holds; this watcher reconciles that snapshot (on P1's
 * attention poke and on mount) and:
 * - tells the agent once per hold, through the delivery outbox, to settle a policy with its owner (the
 *   hub-sharing-policy skill). The notice never carries the question, the asker or the asker's organization: the agent
 *   is not shown the question until a policy is saved. A ClassicBot room is never told: its chat is a group, so its
 *   owner decides in Needs you.
 * - withdraws a notice not yet taken whose hold is no longer open: every reconcile against a readable snapshot sweeps the
 *   outbox, so a withdrawal that failed, or a hold that ended while the Fleet was down, is cleaned up on the next one;
 * - reminds once, in the same conversation and under the product-posted buttons, when an offer has waited 30 minutes. A
 *   reminder that certainly was not sent (its chat connection was not up) is retried a bounded number of times; a send
 *   that failed may still have landed, so it is recorded and never posted again.
 * - lists one Needs-you item per open hold, with the fallback choices when the agent cannot converse (a room, a paused
 *   or crashed agent, or P2's fallback after refused offers).
 *
 * A hold is a holdId: a new id is a new hold, the same id with another count is the same hold, and an id that is gone
 * has ended (saved, expired or withdrawn — P1's state, not ours). A snapshot that cannot be read (null, or a throw) is not
 * an empty one: nothing ends, nothing is withdrawn. A failed admission or sweep is retried by itself after a minute.
 */

/** One open hold, as P1's snapshot reports it. */
export interface PolicyHold {
  agent: string;
  holdId: string;
  /** Epoch ms the first question was held. */
  since: number;
  /** Epoch ms the hold expires (24 h). */
  expiresAt: number;
  /** Questions waiting under this hold. */
  count: number;
}

/** P2's open product-posted offer for an agent: where its buttons are. */
export interface PolicyOffer {
  nonce: string;
  /** P1's hold this offer belongs to; an offer posted outside a hold has none and is never timed. */
  holdId?: string;
  messageId: string;
  adapterId: string;
  chatId: string;
  threadId?: string;
  /** UTC epoch ms it was posted; unknown → timed from when this watcher first sees it. */
  postedAt?: number;
  /** P2 posted its generic choices instead (the agent's offers were refused). */
  fallback: boolean;
}

/** P2's generic choices for an agent's open hold, for the Needs-you item. */
export interface PolicyFallback {
  /** Bound into the buttons; P2 saves only this exact rendered selection. */
  id: string;
  holdId?: string;
  choices: Array<{ level: 1 | 2 | 3; title: string; text: string }>;
}

export interface PolicyAttentionItem {
  agent: string;
  holdId: string;
  since: number;
  expiresAt: number;
  count: number;
  /** Present when the owner should choose here, without the agent. */
  fallback?: PolicyFallback;
}

export interface PolicyAttentionDeps {
  /** P1's open holds; null when they cannot be read now (no Hub runtime mounted, or an older one). */
  holds(): PolicyHold[] | null;
  /** A ClassicBot room's share: Needs you only. */
  isRoom(agent: string): boolean;
  /**
   * M-4114: the agent's tool set has no hub_offer_policy (minimal), so it cannot settle a policy in conversation. Like a
   * room: it is never told (the notice would send it to a tool it lacks), and its owner chooses in Needs you.
   */
  cannotOffer?(agent: string): boolean;
  /** The agent cannot hold the conversation now (paused for sign-in, crashed, stopped). */
  unavailable(agent: string): boolean;
  offerFor(agent: string): PolicyOffer | null;
  fallbackFor(agent: string): PolicyFallback | null;
  /** Durable, idempotent by key (DeliveryOutbox.admitSystemNotice); throws when it could not be admitted. */
  admitNotice(agent: string, key: string, text: string): void;
  /**
   * Cancel every waiting policy notice (POLICY_NOTICE_PREFIX) whose key is not in `open` and whose delivery has not begun
   * (DeliveryOutbox.withdrawWaitingNotices); throws when the outbox cannot be read.
   */
  withdrawStale(open: ReadonlySet<string>): void;
  /**
   * Post the reminder under the offer's own message, at the offer's own destination. "unavailable": it was certainly not
   * sent (that chat's connection is not up), so it may be tried again; a throw: the send failed, perhaps after it landed.
   */
  remind(agent: string, offer: PolicyOffer, count: number): Promise<"sent" | "unavailable">;
  /** Wall clock, UTC epoch ms (an offer's postedAt is one). */
  now(): number;
  /** Offers already reminded, kept across restarts so one is never reminded twice. */
  wasReminded(nonce: string): boolean;
  markReminded(nonce: string): void;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  /** Needs you recomputes. */
  poke(): void;
  log?(message: string, err?: unknown): void;
}

export const POLICY_NOTICE_PREFIX = "hub-policy-hold:";
export const POLICY_REMINDER_MS = 30 * 60_000;
/** A reminder that certainly was not sent is tried again this often, this many times in all. */
export const POLICY_REMINDER_RETRY_MS = 2 * 60_000;
export const POLICY_REMINDER_ATTEMPTS = 3;
/** A failed admission or sweep reconciles again after this long. */
export const POLICY_RETRY_MS = 60_000;

export function policyNoticeKey(agent: string, holdId: string): string {
  return `${POLICY_NOTICE_PREFIX}${agent}:${holdId}`;
}

/** What the agent is told. English, like every agend-system notice; never the question or who asked. */
export function policyNoticeText(count: number): string {
  const waiting = count > 1 ? `${count} questions are` : "A question is";
  return "[Hub sharing policy] Someone asked you a question through the AgEnD Hub. You have no Hub sharing policy yet, "
    + `so it is held on this Fleet and you are not shown it. ${waiting} waiting. `
    + "Settle a policy with your owner now: load the hub-sharing-policy skill and follow it. "
    + "If none is saved within 24 hours, the asker is told to ask again later.";
}

interface Watched {
  hold: PolicyHold;
  /** The agent's notice is durably in the outbox (or the hold is a room's, which is never told). */
  told: boolean;
  /** The offer being timed: its timer, the reminder attempts made, and whether one is being posted now. */
  offer?: { nonce: string; timer: unknown; attempts: number; posting: boolean };
}

export class SharingPolicyAttention {
  private readonly watched = new Map<string, Watched>();
  private stopped = false;
  private retry: unknown;

  constructor(private readonly deps: PolicyAttentionDeps) {}

  /** Bring the watcher in line with P1's snapshot and P2's offers. Safe to call at any time and repeatedly. */
  reconcile(): void {
    if (this.stopped) return;
    let holds: PolicyHold[] | null;
    try { holds = this.deps.holds(); } catch (err) { this.deps.log?.("Could not read Hub policy holds", err); holds = null; }
    if (!holds) return;
    const open = new Map(holds.map((h) => [h.holdId, h]));
    for (const [holdId, w] of [...this.watched]) {
      if (open.has(holdId)) continue;
      if (w.offer) this.deps.clearTimer(w.offer.timer);
      this.watched.delete(holdId);
    }
    let failed = false;
    for (const hold of holds) {
      let w = this.watched.get(hold.holdId);
      if (!w) { w = { hold, told: this.ownerChooses(hold.agent) }; this.watched.set(hold.holdId, w); }
      else w.hold = hold;
      // Once per hold: the key is the hold and the outbox admits a key once, so a retry or a restart adds nothing.
      if (!w.told) {
        try { this.deps.admitNotice(hold.agent, policyNoticeKey(hold.agent, hold.holdId), policyNoticeText(hold.count)); w.told = true; }
        catch (err) { failed = true; this.deps.log?.("Could not tell the agent about its held Hub question", err); }
      }
      this.timeOffer(w);
    }
    // A notice not taken yet whose hold is gone: ended now, earlier with a failed withdrawal, or while the Fleet was down.
    try { this.deps.withdrawStale(new Set(holds.map((h) => policyNoticeKey(h.agent, h.holdId)))); }
    catch (err) { failed = true; this.deps.log?.("Could not withdraw Hub policy notices", err); }
    if (failed) this.retryLater();
    this.deps.poke();
  }

  /** One Needs-you entry per open hold. */
  items(): PolicyAttentionItem[] {
    return [...this.watched.values()].map(({ hold }) => {
      const item: PolicyAttentionItem = { agent: hold.agent, holdId: hold.holdId, since: hold.since, expiresAt: hold.expiresAt, count: hold.count };
      const offer = this.offerOf(hold);
      const direct = this.ownerChooses(hold.agent) || this.deps.unavailable(hold.agent) || offer?.fallback === true;
      if (direct) {
        let fallback: PolicyFallback | null = null;
        try { fallback = this.deps.fallbackFor(hold.agent); } catch { fallback = null; }
        if (fallback && fallback.choices.length && fallback.holdId === hold.holdId) item.fallback = fallback;
      }
      return item;
    });
  }

  stop(): void {
    this.stopped = true;
    if (this.retry !== undefined) this.deps.clearTimer(this.retry);
    for (const w of this.watched.values()) if (w.offer) this.deps.clearTimer(w.offer.timer);
    this.watched.clear();
  }

  private retryLater(): void {
    if (this.retry !== undefined || this.stopped) return;
    this.retry = this.deps.setTimer(() => { this.retry = undefined; this.reconcile(); }, POLICY_RETRY_MS);
  }

  /** Only the owner can settle it, in Needs you: a room's share, or an agent without hub_offer_policy. */
  private ownerChooses(agent: string): boolean {
    if (this.deps.isRoom(agent)) return true;
    try { return this.deps.cannotOffer?.(agent) === true; } catch { return false; }
  }

  /** The agent's open offer, if it belongs to this hold. */
  private offerOf(hold: PolicyHold): PolicyOffer | null {
    let offer: PolicyOffer | null = null;
    try { offer = this.deps.offerFor(hold.agent); } catch { offer = null; }
    return offer && offer.holdId === hold.holdId ? offer : null;
  }

  /** A new offer (or a re-offer) starts the 30 minutes again, counted from when it was posted; one reminder per offer. */
  private timeOffer(w: Watched): void {
    const offer = this.offerOf(w.hold);
    if (!offer || this.deps.wasReminded(offer.nonce)) {
      if (w.offer) { this.deps.clearTimer(w.offer.timer); w.offer = undefined; }
      return;
    }
    if (w.offer?.nonce === offer.nonce) return;
    if (w.offer) this.deps.clearTimer(w.offer.timer);
    const nonce = offer.nonce, holdId = w.hold.holdId;
    const left = offer.postedAt === undefined ? POLICY_REMINDER_MS
      : Math.max(0, Math.min(POLICY_REMINDER_MS, offer.postedAt + POLICY_REMINDER_MS - this.deps.now()));
    const timer = this.deps.setTimer(() => this.fireReminder(holdId, nonce), left);
    w.offer = { nonce, timer, attempts: 0, posting: false };
  }

  private fireReminder(holdId: string, nonce: string): void {
    const w = this.watched.get(holdId);
    const timed = w?.offer;
    if (this.stopped || !w || !timed || timed.nonce !== nonce || timed.posting || this.deps.wasReminded(nonce)) return;
    const offer = this.offerOf(w.hold);
    // Only the offer that waited 30 minutes, still open, still the same buttons.
    if (!offer || offer.nonce !== nonce) return;
    timed.posting = true;
    timed.attempts += 1;
    // Only "unavailable" is certain non-delivery. A failed send may have landed with its answer lost: posting again could
    // remind twice, so it counts as the one reminder.
    const settle = (outcome: "sent" | "unavailable" | "failed", err?: unknown) => {
      timed.posting = false;
      if (outcome !== "unavailable") {
        if (outcome === "failed") this.deps.log?.("The Hub policy reminder may not have been posted; it is not sent again", err);
        this.deps.markReminded(nonce);
        return;
      }
      this.deps.log?.("Could not post the Hub policy reminder", Error("its chat connection is not up"));
      if (this.stopped || this.watched.get(holdId) !== w || w.offer !== timed) return; // a re-offer or the hold's end took over
      if (timed.attempts >= POLICY_REMINDER_ATTEMPTS) { this.deps.markReminded(nonce); return; }
      timed.timer = this.deps.setTimer(() => this.fireReminder(holdId, nonce), POLICY_REMINDER_RETRY_MS);
    };
    let posted: Promise<"sent" | "unavailable">;
    try { posted = this.deps.remind(w.hold.agent, offer, w.hold.count); } catch (err) { settle("failed", err); return; }
    posted.then((r) => settle(r === "sent" ? "sent" : "unavailable"), (err: unknown) => settle("failed", err));
  }
}
