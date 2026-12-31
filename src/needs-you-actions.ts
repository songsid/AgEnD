/**
 * M-5659: the Needs you decisions that need more than one line, taken from the chat. The list (needs-you-hub.ts) shows one
 * line per item, so its button posts a card in the same place: what is decided, in full, with the real choices on it. Held
 * Hub work asks again straight from the list, as on the web; closing it, a first Hub policy and a sub-topic's uncommitted
 * work go through a card. A sub-topic's card names a folder on this computer, a branch and files: it goes only to the
 * administrator who pressed, as a direct message, and never to the channel when that fails.
 *
 * A card is a nonce prompt (prompts/mechanism.ts): one claim, bound to its message and place, a Fleet administrator of that
 * bot. On top of that a press needs a person the platform vouches for, and decides only the item exactly as the card showed
 * it: the same hold, the same policy choices, the same worktree review. The operations behind it are the web's own and keep
 * their own checks.
 */
import type { ContactPerson } from "./contact-auth-types.js";
import { hubHoldRef, type ChatVerb, type NeedsYouItem } from "./needs-you.js";

/** "discard": the question after Discard on a "work" card (S-1552). */
export type NeedsCardKind = "close" | "policy" | "work" | "discard";
/** What a card was posted for, on its nonce entry. */
export interface NeedsActionCard { kind: NeedsCardKind; itemId: string; shown: string; literal?: true }

/** Discord takes 2,000 characters, with the code fence around a literal text. */
export const NEEDS_CARD_MAX_CHARS = 1_900;
const DAY_MS = 24 * 60 * 60_000;

export interface NeedsCardPost {
  card: NeedsActionCard;
  instance: string;
  message: string;
  choices: Array<{ action: string; label: string }>;
  timeoutMs: number;
  /** Only this person gets it, as a direct message, and only they may answer it. */
  to?: string;
}

export interface NeedsYouActionsHost {
  t(key: string, ...args: Array<string | number>): string;
  now(): number;
  /** The item as it is now (derived again), or undefined once nothing waits or that bot's chats may not show it. */
  current(itemId: string, adapterId: string): NeedsYouItem | undefined;
  instanceName(instance: string): string;
  /** Post a card; its nonce, or null when it could not be posted. */
  post(card: NeedsCardPost, place: NeedsPlace): Promise<string | null>;
  /** The card's buttons go and it says why. No-op when it was answered already. */
  retire(nonce: string, text: string): void;
  retryHub(itemId: string): string;
  closeHub(itemId: string, actor: ContactPerson): Promise<string>;
  /** Saves exactly the choice shown; the saved outcome's text, or an error code. */
  savePolicy(agent: string, choiceId: string, level: 1 | 2 | 3, actor: () => ContactPerson | null): Promise<{ code: string; text?: string }>;
  resolveWork(child: string, action: "keep" | "commit" | "discard", id: string, stillAdmitted: () => boolean): Promise<{ ok: true } | { error: string }>;
  log(message: string, extra: Record<string, unknown>): void;
}

export interface NeedsPlace { adapterId: string; chatId: string; threadId?: string; /** Who pressed. */ userId: string }

/** What a decision is about: a card made for another occurrence, other choices or another review answers nothing. */
export function decisionOf(item: NeedsYouItem): string {
  return JSON.stringify([item.id, item.since, item.hubPolicy?.choiceId ?? null, item.subTopicPending?.id ?? null]);
}

/** One line of somebody else's words inside a card: no line breaks or invisible characters, nothing that ends its fence. */
const plain = (text: string): string => text.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, " ").replace(/```/g, "'''");

/** A path for one line: the start says where, the end which. Never half a character. */
const PATH_SHOWN = 600;
const shortPath = (path: string): string => {
  if (path.length <= PATH_SHOWN) return path;
  const half = Math.floor((PATH_SHOWN - 1) / 2);
  return `${path.slice(0, half).replace(/[\uD800-\uDBFF]$/, "")}…${path.slice(-half).replace(/^[\uDC00-\uDFFF]/, "")}`;
};

const slotOf = (itemId: string, userId: string | undefined): string => JSON.stringify([itemId, userId ?? null]);

export class NeedsYouActions {
  /** The open cards: one per item in its channel, one per item and person for a direct message. */
  private readonly open = new Map<string, { nonce: string; shown: string; itemId: string; adapterId: string }>();
  private readonly posting = new Set<string>();

  constructor(private readonly host: NeedsYouActionsHost) {}

  /** A press on the list. What the presser is told; the caller checked who and where. */
  async press(verb: ChatVerb, itemId: string, place: NeedsPlace): Promise<string> {
    const { host } = this;
    const item = host.current(itemId, place.adapterId);
    if (!item) return host.t("needs.action_gone");
    if (verb === "retry") return item.hubRetry ? this.retry(item.id) : host.t("needs.action_gone");
    const kind = verb === "close" ? "close" : verb === "policy" ? "policy" : verb === "work" ? "work" : null;
    const card = kind && this.cardFor(kind, item);
    if (!card) return host.t("needs.action_gone");
    const direct = kind === "work", slot = slotOf(item.id, direct ? place.userId : undefined);
    const posted = host.t(direct ? "needs.action_dm" : "needs.action_posted");
    if (this.posting.has(slot)) return posted;
    this.posting.add(slot);
    try {
      const nonce = await host.post(direct ? { ...card, to: place.userId } : card, place);
      if (!nonce) return host.t(direct ? "needs.action_dm_failed" : "needs.action_post_failed");
      const earlier = this.open.get(slot);
      this.open.set(slot, { nonce, shown: card.card.shown, itemId: item.id, adapterId: place.adapterId });
      if (earlier) host.retire(earlier.nonce, host.t("needs.action_replaced"));
      return posted;
    } finally { this.posting.delete(slot); }
  }

  /** The list was derived again: a card whose decision was made elsewhere, or is another one now, loses its buttons. */
  reconcile(items: readonly NeedsYouItem[]): void {
    if (this.open.size === 0) return;
    const now = new Map(items.map(item => [item.id, item]));
    for (const [slot, card] of this.open) {
      const item = now.get(card.itemId);
      if (item && decisionOf(item) === card.shown) continue;
      this.open.delete(slot);
      this.host.retire(card.nonce, this.host.t("needs.action_gone"));
    }
  }

  /** The nonce of a card was claimed: do what its button says. Returns the outcome the card shows. */
  async decide(card: NeedsActionCard, nonce: string, action: string, adapterId: string, actor: () => ContactPerson | null): Promise<string> {
    const { host } = this;
    for (const [slot, open] of this.open) if (open.nonce === nonce) this.open.delete(slot);
    if (card.kind === "close" && action === "cancel") return host.t("needs.hub_close_kept");
    if (card.kind === "discard" && action === "cancel") return host.t("needs.sub_topic_discard_kept");
    const item = host.current(card.itemId, adapterId), person = actor();
    if (!person) return host.t("needs.action_failed");
    if (!item || decisionOf(item) !== card.shown) return host.t("needs.action_gone");
    try {
      if (card.kind === "close") return await this.close(item, person);
      if (card.kind === "policy") return await this.policy(item, action, actor);
      // S-1552: Discard on the first card only asks; the second card's button does it.
      if (card.kind === "work" && action === "discard") return await this.askDiscard(item, adapterId, person.userId);
      if (card.kind === "discard" && action !== "discard") return host.t("needs.action_gone");
      return await this.work(item, action, () => {
        const latest = actor();
        return !!latest && latest.userId === person.userId && host.current(card.itemId, adapterId) !== undefined;
      });
    } catch (err) {
      host.log("a decision from the chat failed", { kind: card.kind, err: String((err as Error)?.message ?? err) });
      return host.t("needs.action_failed");
    }
  }

  private retry(itemId: string): string {
    const code = this.host.retryHub(itemId);
    return this.host.t(code === "queued" ? "needs.hub_retry_done" : code === "not-retryable" ? "needs.hub_retry_not" : "needs.action_gone");
  }

  private async close(item: NeedsYouItem, person: ContactPerson): Promise<string> {
    const code = await this.host.closeHub(item.id, person);
    const known = ["closed", "answered", "forbidden", "unsupported"].includes(code);
    return this.host.t(known ? `needs.hub_close_${code}` : code === "not-found" ? "needs.action_gone" : "needs.hub_close_unavailable");
  }

  private async policy(item: NeedsYouItem, action: string, actor: () => ContactPerson | null): Promise<string> {
    const level = action === "level-1" ? 1 : action === "level-2" ? 2 : action === "level-3" ? 3 : null;
    if (!level || !item.hubPolicy?.choiceId) return this.host.t("needs.action_gone");
    const { code, text } = await this.host.savePolicy(item.instance, item.hubPolicy.choiceId, level, actor);
    return text ?? this.host.t(code === "not-found" || code === "conflict" ? "needs.action_gone" : "needs.action_failed");
  }

  /** The question before a Discard: a direct message to the same person, in place of the card they pressed. */
  private async askDiscard(item: NeedsYouItem, adapterId: string, userId: string): Promise<string> {
    const { host } = this, card = this.cardFor("discard", item), slot = slotOf(item.id, userId);
    if (!card || this.posting.has(slot)) return host.t("needs.action_gone");
    this.posting.add(slot);
    try {
      const nonce = await host.post({ ...card, to: userId }, { adapterId, chatId: userId, userId });
      if (!nonce) return host.t("needs.action_dm_failed");
      this.open.set(slot, { nonce, shown: card.card.shown, itemId: item.id, adapterId });
      return host.t("needs.sub_topic_discard_next");
    } finally { this.posting.delete(slot); }
  }

  private async work(item: NeedsYouItem, action: string, stillAdmitted: () => boolean): Promise<string> {
    const { t } = this.host, pending = item.subTopicPending!;
    if (action !== "keep" && action !== "commit" && action !== "discard") return t("needs.action_gone");
    // Only what this very card offers: a cut list offers neither Commit nor Discard.
    if (!this.cardFor("work", item)?.choices.some(c => c.action === action)) return t("needs.action_gone");
    const result = await this.host.resolveWork(pending.child, action, pending.id, stillAdmitted);
    // The reason can hold a hook's output or a path: it stays in the log, never in the chat.
    if ("error" in result) {
      this.host.log("a sub-topic's uncommitted work is still waiting", { child: pending.child, action });
      return t(result.error === "private_worktree_files" ? "needs.sub_topic_private" : "needs.sub_topic_failed");
    }
    return action === "keep" ? t("needs.sub_topic_kept", shortPath(plain(pending.path)))
      : action === "commit" ? t("needs.sub_topic_committed", plain(pending.branch ?? "")) : t("needs.sub_topic_discarded");
  }

  private cardFor(kind: NeedsCardKind, item: NeedsYouItem): NeedsCardPost | null {
    const { t } = this.host;
    const base = (literal: boolean) => ({ card: { kind, itemId: item.id, shown: decisionOf(item), ...(literal ? { literal: true as const } : {}) }, instance: item.instance, timeoutMs: DAY_MS });
    const name = plain(this.host.instanceName(item.instance));
    if (kind === "close") {
      if (!item.hubClose) return null;
      return { ...base(false), message: [t("needs.hub_close_title", `${name} · ${hubHoldRef(item)}`), t("needs.hub_close_message")].join("\n"),
        choices: [{ action: "close", label: t("needs.hub_close_confirm") }, { action: "cancel", label: t("needs.action_cancel") }] };
    }
    if (kind === "policy") {
      const { choices, expiresAt, count } = item.hubPolicy ?? {};
      if (!choices?.length || !item.hubPolicy?.choiceId || !expiresAt || expiresAt <= this.host.now()) return null;
      // Saved exactly as shown: never shortened. A text that does not fit is not offered here.
      const message = [count === 1 ? t("needs.hub_policy_title_one", name) : t("needs.hub_policy_title", name, count ?? 0), ...choices.map(c => c.text)].join("\n\n");
      if (message.length > NEEDS_CARD_MAX_CHARS) return null;
      return { ...base(true), message, choices: choices.map(c => ({ action: `level-${c.level}`, label: c.title })), timeoutMs: Math.min(DAY_MS, expiresAt - this.host.now()) };
    }
    const work = item.subTopicPending;
    if (!work) return null;
    if (kind === "discard") {
      if (!this.cardFor("work", item)?.choices.some(c => c.action === "discard")) return null;
      // S-1575: a folder AgEnD couldn't check is checked again first, and only a clean one goes.
      const ask = work.unchecked ? "recheck" : "discard";
      return { ...base(true), message: [t(`needs.sub_topic_${ask}_ask`, plain(work.title).slice(0, 120)),
        t(work.unchecked ? "needs.sub_topic_recheck_note" : "needs.sub_topic_discard_gone", plain(work.path))].join("\n"),
      choices: [{ action: "discard", label: t(`needs.sub_topic_${ask}_yes`) }, { action: "cancel", label: t("needs.action_cancel") }] };
    }
    const head = (note: string, path = plain(work.path)) => [
      t("needs.sub_topic_title", plain(work.title).slice(0, 120), path),
      work.branch ? t("needs.sub_topic_branch", plain(work.branch)) : t("needs.sub_topic_no_branch"), note,
    ].join("\n");
    const files = work.files ?? [];
    const full = this.withFiles(head(work.unchecked ? t("needs.sub_topic_unchecked", plain(work.path)) : t("needs.sub_topic_discard_note")), files);
    // Nobody commits or discards what the card could not name in full, its folder or its files: then only Keep is offered.
    const path = shortPath(plain(work.path));
    const note = t(path === plain(work.path) ? "needs.sub_topic_files_cut" : "needs.sub_topic_path_cut");
    return { ...base(true), message: full.cut ? this.withFiles(head(note, path), files).text : full.text, choices: [
      { action: "keep", label: t("needs.sub_topic_keep") },
      ...(work.branch && !full.cut ? [{ action: "commit", label: t("needs.sub_topic_commit") }] : []),
      ...(full.cut ? [] : [{ action: "discard", label: t("needs.sub_topic_discard") }]),
    ] };
  }

  /** The reviewed files under the text, as many as fit; the rest is counted, never dropped in silence. */
  private withFiles(head: string, files: readonly string[]): { text: string; cut: boolean } {
    if (files.length === 0) return { text: head, cut: head.length > NEEDS_CARD_MAX_CHARS };
    let text = `${head}\n\n${this.host.t("needs.sub_topic_files", files.length)}`;
    for (const [i, file] of files.entries()) {
      const line = `\n- ${plain(file)}`, rest = `\n${this.host.t("needs.sub_topic_files_more", files.length - i)}`;
      const reserve = i < files.length - 1 ? rest.length : 0;
      if (text.length + line.length + reserve > NEEDS_CARD_MAX_CHARS) return { text: text + rest, cut: true };
      text += line;
    }
    return { text, cut: false };
  }
}
