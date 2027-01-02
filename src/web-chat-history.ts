import {requestProvenanceView,type RequestProvenanceView} from "./request-context-view.js";
import { replyPreviews, type ReplyPreviewSpec } from "./reply-preview-spec.js";
/**
 * What the web chat has said, kept so that a reload — or a dropped SSE stream — does not leave the chat empty.
 *
 * The browser used to hold the only copy (500 messages per instance, in memory): a reload showed nothing, and a
 * stream that reconnected silently lost whatever was said while it was down. Now every chat message the fleet
 * pushes over SSE is recorded here with a monotonically increasing id: `/ui/history` serves the recent messages
 * of one instance, and an EventSource that reconnects with `Last-Event-ID` is sent what it missed.
 *
 * Bounded by count AND by bytes per instance, so a chatty agent cannot grow the fleet process without limit.
 * #1565: it also survives a fleet restart — the same bounded history is kept on the local disk (web-chat-store.ts)
 * and restored at fleet start, every message with the boot and id it had. What is kept is what was said: the text,
 * who said it, and its files (served again under their ids when they still pass the ledger's checks) — never the
 * interactive state (buttons, delivery ticks), which belonged to the process that ended.
 *
 * Ids count from 1 in every fleet process, so an id alone is not an identity across a restart: each history
 * has a random `boot` generation, every message carries it, and the SSE cursor is `<boot>-<id>`. Restored messages
 * keep their boot and id, so a page that stayed open across the restart already holds them (it keeps one entry per
 * boot+id); the server knows the order of the boots it holds, and a cursor of a restored boot is sent only what came
 * after it.
 */
import { randomBytes } from "node:crypto";
import type { ContactBadge } from "./contact-auth-types.js";
function contactBadge(value: unknown): ContactBadge | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as ContactBadge;
  return typeof row.id === "string" && /^R[a-f0-9-]{36}$/.test(row.id)
    && ["pending", "approved", "delivered", "declined", "expired", "unknown"].includes(row.state)
    ? { id: row.id, state: row.state } : undefined;
}
import { webTextLinks, type TextLink } from "./topic-link.js";
import { WEB_REACTIONS_MAX, webReactionsOf } from "./web-reactions.js";
import { join } from "node:path";
import { KEPT_FILE, type ArchivedLine, type WebChatArchive } from "./web-chat-archive.js";
import { webCompactionOf, type WebCompaction } from "./compaction-divider.js";
import { UPLOAD_LIMITS } from "./web-upload.js";

/** A file shown with a message: an id the dashboard can fetch, never a path. */
export interface WebChatAttachment { id: string; kind: "photo" | "document"; name: string; size: number; mime: string; width?: number; height?: number }
/**
 * #1565: a file shown with a message from before the fleet restarted that could not be served again (missing, moved,
 * or failing one of the ledger's checks): no id — the page shows the name as unavailable, and nothing can be fetched.
 */
export interface WebChatGoneAttachment { gone: true; kind: "photo" | "document"; name: string; size: number; mime: string }

/**
 * How far a message the web user sent has got (web track C3) — the ticks under it. The same lifecycle a
 * Telegram message shows as reactions: waiting behind another message, handed to the agent, taken up by it,
 * or not delivered; and `cancelled` when a Stop dropped it while it was still waiting.
 */
export type WebDeliveryState = "queued" | "handed" | "consumed" | "processing" | "delivered" | "failed" | "cancelled" | "dropped";

/**
 * Ranks for the order a message moves through. Events can arrive late or twice (a queued after the spawn
 * settles, a retry): a tick never moves back. Only consumption proof upgrades `delivered`. A cancellation is provisional since
 * a Stop races a delivery already under way — what the agent actually got wins.
 */
// Explicit queue evidence supersedes a racing Stop or a best-effort confirmation.
// A later failed handoff can still settle as failed. Mirror in chat-render.js.
const DELIVERY_RANK: Record<WebDeliveryState, number> = { queued: 1, processing: 2, cancelled: 3, handed: 4, delivered: 4, dropped: 5, consumed: 5, failed: 5 };

/** The state after `next` arrives at a message in `prev`; `prev` itself when `next` would move it back. */
export function nextDeliveryState(prev: WebDeliveryState | undefined, next: WebDeliveryState): WebDeliveryState | undefined {
  // Own keys only: "__proto__" or "constructor" is in every object, and is no state.
  if (!Object.hasOwn(DELIVERY_RANK, next)) return prev;
  if (prev === undefined || !Object.hasOwn(DELIVERY_RANK, prev)) return next;
  if (prev === "delivered" && next === "failed") return prev;
  return DELIVERY_RANK[next] > DELIVERY_RANK[prev] ? next : prev;
}

/**
 * #3731: how a person's message that asked to interject (Ctrl+Enter, `/steer`, Send now) went: `added` into the running turn, `interrupted`
 * (the turn was cancelled and the message runs next), `sent` (a terminal agent's own steer), `unsupported` (the agent has no way
 * to interject: the message was queued), `refused` (the CLI took it and then refused it: sent again as the next message),
 * `held` / `held_unverified` (could not interject: someone else's turn runs or the CLI release is unverified, so it waits in the queue).
 */
export type WebSteerState = "added" | "interrupted" | "sent" | "unsupported" | "refused" | "held" | "held_unverified";
const STEER_STATES: ReadonlySet<string> = new Set(["added", "interrupted", "sent", "unsupported", "refused", "held", "held_unverified"]);
export const isWebSteerState = (v: unknown): v is WebSteerState => typeof v === "string" && STEER_STATES.has(v);

export type WebChatRole = "agent" | "user" | "status";
const ROLES: ReadonlySet<string> = new Set(["agent", "user", "status"]);

/** #1266: an agent reply's buttons as the page shows them (labels only — never the values). */
export interface WebChatButtons {
  id: string;
  labels: string[];
  state: "open" | "chosen" | "expired" | "closed";
  chosen?: number;
  by?: string;
  /** #1823: a poll (ReplyButtonsView's `poll`). */
  poll?: WebChatPoll;
}
export interface WebChatPoll {
  deadline: number; answered: number; multi: boolean; reveal: "close" | "live"; rev: number;
  counts?: number[]; voters?: string[][];
}
const count = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
function webChatPoll(raw: unknown, options: number): WebChatPoll | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const p = raw as Record<string, unknown>;
  if (!count(p.deadline) || !count(p.answered) || !count(p.rev) || typeof p.multi !== "boolean") return undefined;
  const counts = Array.isArray(p.counts) && p.counts.length === options && p.counts.every(count) ? p.counts as number[] : undefined;
  const voters = Array.isArray(p.voters) && p.voters.length === options && p.voters.every(v => Array.isArray(v))
    ? (p.voters as unknown[][]).map(v => v.slice(0, 200).map(n => String(n).slice(0, 80))) : undefined;
  return {
    deadline: p.deadline, answered: p.answered, multi: p.multi, reveal: p.reveal === "live" ? "live" : "close", rev: p.rev,
    ...(counts ? { counts } : {}), ...(voters ? { voters } : {}),
  };
}
function webChatButtons(raw: unknown): WebChatButtons | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const b = raw as Record<string, unknown>;
  if (typeof b.id !== "string" || !/^[0-9a-f]{32}$/.test(b.id) || !Array.isArray(b.labels)) return undefined;
  const labels = b.labels.slice(0, 10).map(l => String(l).slice(0, 80));
  const poll = webChatPoll(b.poll, labels.length);
  const state = b.state === "chosen" || b.state === "expired" || (poll && b.state === "closed") ? b.state : "open";
  return {
    id: b.id, labels, state, ...(poll ? { poll } : {}),
    ...(state === "chosen" && typeof b.chosen === "number" ? { chosen: b.chosen } : {}),
    ...(state === "chosen" && typeof b.by === "string" ? { by: b.by.slice(0, 64) } : {}),
  };
}

/**
 * M-4302 P2 (docs/design/agent-secrets.md §4.2): an agent reply's ask for a secret, as the page shows it — never a value.
 * Live only, like buttons: not written to web-chat.json (an ask belongs to the process that made it).
 */
import type { SecretFormHints } from "./secret-requests.js";
export interface WebChatSecretRequest extends SecretFormHints { id: string; name: string; for: string; replaces: boolean; state: "open" | "saved" | "expired"; where: "web" | "discord" | "telegram" }
export function webChatSecretRequest(raw: unknown): WebChatSecretRequest | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || !/^[0-9a-f]{32}$/.test(r.id) || typeof r.name !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(r.name)) return undefined;
  if (typeof r.for !== "string" || !r.for) return undefined;
  return { ...(typeof r.purpose === "string" ? { purpose: r.purpose.slice(0, 300) } : {}),
    ...(typeof r.reason === "string" ? { reason: r.reason.slice(0, 300) } : {}),
    ...(Array.isArray(r.expects) ? { expects: r.expects.filter(v => typeof v === "string" && v.length <= 64).slice(0, 12) } : {}),
    ...(r.level === "secret" || r.level === "top_secret" ? { level: r.level } : {}),
    id: r.id, name: r.name, for: r.for.slice(0, 80), replaces: r.replaces === true,
    state: r.state === "saved" || r.state === "expired" ? r.state : "open", where: r.where === "discord" || r.where === "telegram" ? r.where : "web" };
}

/** Retry ownership is assigned by the accepted server path, never by a message body. */
export interface WebChatRetry { owner: string; attempt: number; failedAt?: number; acknowledged?: true }
function retryInfo(raw: unknown): WebChatRetry | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.owner !== "string" || !r.owner || r.owner.length > 256 || /\s/.test(r.owner)
    || !Number.isSafeInteger(r.attempt) || (r.attempt as number) < 0) return null;
  const failedAt = typeof r.failedAt === "number" && Number.isFinite(r.failedAt) && r.failedAt > 0 ? r.failedAt : undefined;
  return { owner: r.owner, attempt: r.attempt as number, ...(failedAt ? { failedAt } : {}), ...(r.acknowledged === true ? { acknowledged: true as const } : {}) };
}

export interface WebChatMessage {
  contactTicket?: ContactBadge;
  requestProvenance?:RequestProvenanceView;
  wrap?:true;
  /** Files shown with the message (absent when none); a restored one that cannot be served again is `gone` (#1565). */
  attachments?: Array<WebChatAttachment | WebChatGoneAttachment>;
  /** #1266: an agent reply's buttons (agent messages only). */
  buttons?: WebChatButtons;
  /** M-4302 P2: an agent reply's ask for a secret (agent messages only; live only). */
  secretRequest?: WebChatSecretRequest;
  /** M-5992: the message asked for a secret. All that stays of `secretRequest` on disk: nothing can be answered with it; it only keeps the message out of a forward. */
  secretAsk?: true;
  /** Inert relative file references, delivered by the agent; read only after an admin clicks. */
  previews?: ReplyPreviewSpec[];
  /**
   * A person's click on a reply button (user messages only): the page shows the button's label as a chip instead of
   * `text` — the line the agent was given, value and all. `of`: the buttons' set id, to link to the reply (live only).
   */
  click?: WebChatClick;
  /** The fleet process generation the id belongs to. */
  boot: string;
  /** Where a web user's message has got (absent: nothing reported yet, or not the web user's). */
  delivery?: WebDeliveryState;
  /**
   * When a message that had waited (`queued`) was handed to the agent, as the fleet's clock saw it: where the thread puts it
   * (after the turn that kept it waiting, not where it was typed). Kept on disk, so the order survives a restart; absent for a message that never waited.
   */
  sentAt?: string;
  /** #3731: a message that asked to interject, and how it went (see WebSteerState). A person's messages only. */
  steer?: WebSteerState;
  /** A new attempt explicitly resets the tick on the same retained bubble. */
  retry?: WebChatRetry;
  id: number;
  instance: string;
  /** A live web delivery id, or a native runtime turn's durable history identity. */
  messageId?: string;
  /**
   * AGEND-181: the id the agent's own transcript names this row by, so the chat can attach the steps behind a reply
   * exactly: a person's message — the `message_id` in the prompt the agent was given (a web message's, or a platform
   * message's); an agent reply — the `messageId` its `reply` call returned. Unlike `messageId` it is kept on disk and
   * plays no part in deliveries, reactions or replies. Absent on rows from before it was recorded (the page then
   * falls back to matching text).
   */
  anchor?: string;
  /**
   * A Test Room conversation with one of the agent's characters (the scene's talkCharacter switch): the character's id,
   * on the person's message (checked against the scene's manifest when it was sent) and on the agent's reply in the turn
   * that message started. The dashboard keeps each character's conversation apart; absent everywhere else.
   */
  character?: string;
  /**
   * Who the server says wrote it (#1306), set by the code path that emitted it — never read from the text or the
   * sender name: `agent` (a delivered reply), `user` (a person, on any surface; the default), `status` (a daemon
   * status line on a web-only fleet). Only `agent` messages may get HTML preview cards.
   */
  role: WebChatRole;
  sender: string;
  text: string;
  ts: string;
  /** #1990: a status line's names that open another instance's chat — ranges of `text` with an in-app route. */
  links?: TextLink[];
  /**
   * #1920 §5.2: this message reached the instance's platform channel (its topic or room) — what a member of that channel
   * already saw, so a guest may see it too. Set by the code path that knows (an inbound platform message; an agent reply
   * that landed there; a web message once its channel copy was sent); absent: not shown to guests.
   */
  channel?: true;
  /**
   * M-4432: a status line that is one agent's message to another (cross-instance), not a line for the person — the chat's
   * focus mode hides it. Set where those lines are written (outbound-handlers.ts webNotice).
   */
  crossInstance?: true;
  /** M-4428 PR3: a status line that says the conversation was compacted (compaction-divider.ts) — the chat draws it as one. */
  compaction?: WebCompaction;
  /**
   * M-4428 PR3 (Prism on #5179): a compaction line told after rows that came after it — the id (its own boot's) of the
   * first of them. It is kept right before that row (in this window, its archive and every page), and the page sorts it
   * there too; its own id stays the newest (the stream's replay is by id: unchanged).
   */
  before?: number;
  /** #1920: the account that wrote it (`<connection id>:<user id>`), for a person's message — a guest sees its own. */
  from?: string;
  /**
   * #1920 (#2085 review): when it became the channel's after it was recorded (its copy was sent later) — a sequence
   * number from its boot's id counter, so a cursor handed out after that moves past it and a guest's next poll is sent
   * the row it could not see before. Kept on disk with the row (#2085 review): a page that held a cursor of that boot
   * across a restart is still sent it. #1774: likewise when it was recorded late at a reserved place (an agent's reply
   * whose files were being copied) — every replay and cursor counts it there.
   */
  seenSeq?: number;
  /**
   * #2272: the message a person's message replies to — its row (`boot`, `id`) and what the bubble quotes: who wrote it
   * and its first words, taken by the server from that row when the reply was sent (never from the page). `media`: a
   * row with files and no text. A person's messages, and (M-3491) an agent's reply whose `reply_to` names a kept row.
   */
  replyTo?: WebChatReplyRef;
  /** M-5992: the message holds one its sender forwarded: where in `text` it begins, and whose it is. */
  forward?: WebChatForward;
  /**
   * #2305: the instance's reactions to this message — its minimal reply ("OK" answered with 👍), as on the platforms.
   * Distinct emojis of the web set (web-reactions.ts), at most WEB_REACTIONS_MAX, in the order they were added.
   */
  reactions?: string[];
  /**
   * M-3272: read back from the archive (past the 500-message window): its buttons are closed. M-3281: its files are the
   * copies the archive kept (served under ids of their own), or — past the archive's size limit — no longer kept (`gone`).
   */
  archived?: true;
  /**
   * #2341 review: a status line that names task board cards (the board's daily summary) — their numbers, so the public
   * link withholds the line while one of them is hidden there (web-api.ts visibleMessages). Kept on disk with the row.
   */
  cards?: string[];
  /** M-4350 PR 2: a status line about a sub-topic (sub-topic-controller.ts), for the page's card. Kept on disk. */
  subTopic?: WebChatSubTopic;
}

/** M-4350 PR 2: what a sub-topic status line carries for the page. Only the server's own lines; validated on the way in. */
export interface WebChatSubTopic {
  kind: "started" | "closed" | "converted" | "archived_idle" | "reopened" | "proposal" | "idle_reminder";
  title: string;
  child?: string;
  /** "closed": the conclusion was written (false: the turn didn't finish). */
  concluded?: boolean;
  /** "proposal": its id. */
  proposal?: string;
  /** "closed": its worktree, when it holds uncommitted changes. */
  path?: string;
  /** "idle_reminder": the idle stretch it was for (ISO time); its buttons show only while it is the child's current one. */
  stretch?: string;
}
const SUB_TOPIC_KINDS: ReadonlySet<string> = new Set(["started", "closed", "converted", "archived_idle", "reopened", "proposal", "idle_reminder"]);
export function webChatSubTopic(v: unknown): WebChatSubTopic | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const r = v as Record<string, unknown>;
  if (typeof r.kind !== "string" || !SUB_TOPIC_KINDS.has(r.kind) || typeof r.title !== "string" || !r.title) return undefined;
  const name = (x: unknown) => typeof x === "string" && /^[A-Za-z0-9._-]{1,128}$/.test(x) ? x : undefined;
  const child = name(r.child), proposal = name(r.proposal);
  // eslint-disable-next-line no-control-regex
  const path = typeof r.path === "string" && r.path.length <= 4096 && !/[\u0000-\u001f\u007f]/.test(r.path) ? r.path : undefined;
  const stretch = typeof r.stretch === "string" && /^\d{4}-\d\d-\d\dT[\d:.]{8,15}Z$/.test(r.stretch) ? r.stretch : undefined;
  return {
    kind: r.kind as WebChatSubTopic["kind"], title: r.title.slice(0, 200),
    ...(child ? { child } : {}), ...(typeof r.concluded === "boolean" ? { concluded: r.concluded } : {}), ...(proposal ? { proposal } : {}),
    ...(path ? { path } : {}), ...(stretch ? { stretch } : {}),
  };
}

/** #2341: a status line's card numbers (M-3, S-34), each once, at most this many; anything else is dropped. */
const CARD_CODE = /^[MS]-\d{1,9}$/;
export const WEB_CHAT_CARDS_MAX = 500;
/**
 * #2341 review r2: a line that names more cards than WEB_CHAT_CARDS_MAX keeps this one marker instead — the public link
 * withholds it whole (it cannot check every card), rather than keeping a truncated list that may drop a hidden one.
 */
export const WEB_CHAT_CARDS_OVERFLOW = "*";
function webCardCodes(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  if (v.includes(WEB_CHAT_CARDS_OVERFLOW)) return [WEB_CHAT_CARDS_OVERFLOW];           // restored from disk as it was saved
  const codes = [...new Set(v.filter((c): c is string => typeof c === "string" && CARD_CODE.test(c)))];
  if (codes.length > WEB_CHAT_CARDS_MAX) return [WEB_CHAT_CARDS_OVERFLOW];               // fail closed, never truncate
  return codes.length ? codes : undefined;
}

/**
 * M-5992: a forwarded message inside a person's. `text` holds the note, a line that says whose words follow, and the words, so
 * whatever reads it reads them as somebody else's. `at`: where that line begins; `words`: where the words do. `ref`: the
 * message itself, for a link (a web forward's; never given to a guest). `gone`: its files that didn't go along; `textOnly`: because this
 * agent takes only text.
 */
export interface WebChatForward { at: number; words: number; from?: string; chat?: string; ts?: string; ref?: { instance: string; boot: string; id: number }; gone?: string[]; textOnly?: true }
/** Checked field by field against the text it is about; undefined when the positions don't fit it. */
export function webChatForward(raw: unknown, text: string): WebChatForward | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>, place = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= text.length;
  if (!place(r.at) || !place(r.words) || r.words <= r.at) return undefined;
  const name = (v: unknown) => typeof v === "string" && v.trim() ? v.replace(/\s+/g, " ").trim().slice(0, 200) : undefined;
  const from = name(r.from), chat = name(r.chat), ts = typeof r.ts === "string" && r.ts.length <= 64 && Number.isFinite(Date.parse(r.ts)) ? r.ts : undefined;
  const o = r.ref as Record<string, unknown> | undefined;
  const ref = o && typeof o === "object" && typeof o.instance === "string" && /^[^\s/\\]{1,128}$/.test(o.instance) && typeof o.boot === "string" && BOOT_RE.test(o.boot)
    && typeof o.id === "number" && Number.isSafeInteger(o.id) && o.id > 0 ? { instance: o.instance, boot: o.boot, id: o.id } : undefined;
  const gone = Array.isArray(r.gone) ? r.gone.filter((g): g is string => typeof g === "string" && !!g).slice(0, UPLOAD_LIMITS.maxFiles).map(g => g.slice(0, 255)) : [];
  return { at: r.at, words: r.words, ...(from ? { from } : {}), ...(chat ? { chat } : {}), ...(ts ? { ts } : {}), ...(ref ? { ref } : {}), ...(gone.length ? { gone } : {}), ...(gone.length && r.textOnly === true ? { textOnly: true as const } : {}) };
}

/** #2272: a reply's reference to an earlier message of the same chat (see WebChatMessage.replyTo). */
export interface WebChatReplyRef { boot: string; id: number; sender: string; text: string; media?: "photo" | "document" }
/** #2272: how much of the quoted message a reply keeps for its bubble (the agent's `reply_to` is longer). */
export const WEB_CHAT_REPLY_SNIPPET_MAX = 160;
/** #2272: the agent's `(reply_to: "…")` — at most this many characters of the quoted message. */
export const WEB_CHAT_REPLY_TEXT_MAX = 500;
const BOOT_RE = /^[0-9a-f]{1,32}$/;

/** One line: runs of whitespace (newlines too) become one space. */
const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim();
const cut = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

/** #2272: what a reply quotes from a row: its sender, its first words on one line (a click's label), its files' kind. */
export function webChatReplyRef(row: WebChatMessage): WebChatReplyRef {
  const words = oneLine(row.click?.label ?? row.text);
  const media = !words && row.attachments?.length ? (row.attachments.some(a => a.kind === "photo") ? "photo" : "document") : undefined;
  return { boot: row.boot, id: row.id, sender: row.sender.slice(0, 256), text: cut(words, WEB_CHAT_REPLY_SNIPPET_MAX), ...(media ? { media } : {}) };
}

/**
 * #2272: the quoted message as the agent gets it — `(reply_to: "…")`, like a Discord or Telegram reply: one line (a
 * newline in it could start a line that reads as another header), its double quotes made typographic so the quote
 * cannot end early, at most WEB_CHAT_REPLY_TEXT_MAX characters; a message of files only names them.
 */
export function webChatReplyText(row: WebChatMessage): string {
  const words = oneLine(row.click?.label ?? row.text);
  const files = (row.attachments ?? []).map(a => `[${a.kind === "photo" ? "photo" : "file"}: ${oneLine(a.name)}]`).join(" ");
  return cut((words || files).replace(/"/g, "\u201d"), WEB_CHAT_REPLY_TEXT_MAX);
}

/** A stored or sent reply reference, checked field by field (one that fails is dropped, never repaired). */
function webChatReplyRefOf(raw: unknown): WebChatReplyRef | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  if (typeof r.boot !== "string" || !BOOT_RE.test(r.boot) || typeof r.id !== "number" || !Number.isSafeInteger(r.id) || r.id < 1) return undefined;
  if (typeof r.sender !== "string" || typeof r.text !== "string") return undefined;
  const media = r.media === "photo" || r.media === "document" ? r.media : undefined;
  return { boot: r.boot, id: r.id, sender: r.sender.slice(0, 256), text: cut(oneLine(r.text), WEB_CHAT_REPLY_SNIPPET_MAX), ...(media ? { media } : {}) };
}

/** #1920: an account as a row names it — the connection id and the user id, one line. */
const FROM = /^[^\s:]{1,64}:[^\s:]{1,128}$/;

/**
 * #2281: where a message is on a platform — the connection it went through, its chat, its topic or thread, and its own
 * message id there: a person's message in the topic, an agent's reply that landed in it, a web message's channel copy.
 * What a later web reply to it needs to be a native reply there. Kept beside the row, never in it: no projection of a
 * row (a page, a guest, the public link, the stream) can carry one. Discord and Telegram ids are digits.
 */
export interface WebChatPost { adapterId: string; chatId: string; threadId?: string; messageId: string }
/** At most this many posts per message (a topic copy, ClassicBot rooms). */
export const WEB_CHAT_POSTS_MAX = 8;
const POST_ADAPTER = /^[^\s:]{1,64}$/;
/** Posts checked field by field; one that fails is dropped, never repaired. */
export function webChatPosts(raw: unknown): WebChatPost[] {
  if (!Array.isArray(raw)) return [];
  const out: WebChatPost[] = [];
  for (const p of raw) {
    if (out.length >= WEB_CHAT_POSTS_MAX) break;
    if (!p || typeof p !== "object") continue;
    const v = p as Record<string, unknown>;
    if (typeof v.adapterId !== "string" || !POST_ADAPTER.test(v.adapterId)) continue;
    if (typeof v.chatId !== "string" || !/^-?\d{1,32}$/.test(v.chatId) || typeof v.messageId !== "string" || !/^\d{1,32}$/.test(v.messageId)) continue;
    if (v.threadId !== undefined && (typeof v.threadId !== "string" || !/^\d{1,32}$/.test(v.threadId))) continue;
    const post: WebChatPost = { adapterId: v.adapterId, chatId: v.chatId, ...(v.threadId ? { threadId: v.threadId as string } : {}), messageId: v.messageId };
    if (!out.some(o => o.adapterId === post.adapterId && o.chatId === post.chatId && o.messageId === post.messageId)) out.push(post);
  }
  return out;
}
export function webChatFrom(adapterId: unknown, userId: unknown): string | undefined {
  if (typeof adapterId !== "string" || typeof userId !== "string") return undefined;
  const v = `${adapterId}:${userId}`;
  return FROM.test(v) ? v : undefined;
}

export interface WebChatClick { label: string; of?: string }
const CLICK_LABEL_MAX = 200;
/** A click as kept: a non-empty label (bounded), and the set id when it is one. Anything else: none. */
function webChatClick(raw: unknown): WebChatClick | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const c = raw as Record<string, unknown>;
  if (typeof c.label !== "string" || !c.label.trim()) return undefined;
  return { label: c.label.slice(0, CLICK_LABEL_MAX), ...(typeof c.of === "string" && /^[0-9a-f]{32}$/.test(c.of) ? { of: c.of } : {}) };
}

/**
 * M-5346: what one message takes of its chat's bound (perInstanceChars). Its files count too, by name plus this much for
 * the rest of their row (id, path, type). Uncounted, some 200 messages of 100 files grew the chat's file past what the
 * store reads back (WEB_CHAT_FILE_MAX_BYTES), and a restart skipped the whole chat.
 */
export const WEB_CHAT_FILE_WEIGHT = 200;
const weightOf = (m: Pick<WebChatMessage, "text" | "attachments">): number =>
  (m.attachments ?? []).reduce((sum, a) => sum + WEB_CHAT_FILE_WEIGHT + a.name.length, m.text.length);

export interface WebChatHistoryOptions {
  /** Messages kept per instance. */
  perInstance?: number;
  /** Text kept per instance, in characters; a file counts as its name and WEB_CHAT_FILE_WEIGHT more (weightOf). */
  perInstanceChars?: number;
  /** Most messages one SSE reconnect is sent. */
  replayMax?: number;
  /** The generation id (tests); random otherwise. */
  boot?: string;
  /** #1565: where the history is kept between fleet processes (web-chat-store.ts); none: memory only. */
  store?: WebChatPersistence | null;
  /** #1565: the file ledger, so a kept message's files are served again after a restart; none: they are not. */
  files?: WebChatFiles | null;
}

/** #1565: a message as it is kept on disk — what was said, never the interactive state; files with their paths. */
export interface StoredWebChatMessage {
  /** #3731: see WebChatMessage.steer and .sentAt. */
  steer?: WebSteerState;
  sentAt?: string;
  contactTicket?: ContactBadge;
  requestProvenance?:RequestProvenanceView;
  wrap?:true;
  previews?: ReplyPreviewSpec[];
  retry?: { info: WebChatRetry; messageId: string; delivery: WebDeliveryState };
  /** Import/reference identities only: never accepted by delivery status lookup. */
  retiredNativeIds?: string[];
  boot: string;
  id: number;
  instance: string;
  role: WebChatRole;
  sender: string;
  text: string;
  ts: string;
  /** A native runtime turn's durable identity only. Ordinary web delivery ids stay live-only. */
  messageId?: string;
  attachments?: Array<{ id?: string; path?: string; kind: "photo" | "document"; name: string; size: number; mime: string }>;
  /** AGEND-181: see WebChatMessage.anchor. */
  anchor?: string;
  /** See WebChatMessage.character. */
  character?: string;
  /** The label of a person's button click (what the page shows for it; the buttons themselves are not kept). */
  click?: { label: string };
  /** #1990: a status line's links (validated again when read back). */
  links?: TextLink[];
  /** #1920: reached the platform channel; and who wrote it (see WebChatMessage). */
  channel?: true;
  /** M-4432: one agent's message to another (see WebChatMessage). */
  crossInstance?: true;
  /** M-4428 PR3: see WebChatMessage.compaction and .before. */
  compaction?: WebCompaction;
  before?: number;
  from?: string;
  /** #1920: when, in its boot's id sequence, it became the channel's (see WebChatMessage). */
  seenSeq?: number;
  /** #2272: what a person's reply quotes (see WebChatMessage). */
  replyTo?: WebChatReplyRef;
  /** M-5992: see WebChatMessage.forward and secretAsk. */
  forward?: WebChatForward;
  secretAsk?: true;
  /** #2305: the instance's reactions (see WebChatMessage). */
  reactions?: string[];
  /** #2341: a status line's card numbers (see WebChatMessage). */
  cards?: string[];
  /** M-4350 PR 2: a sub-topic line's card (see WebChatMessage). */
  subTopic?: WebChatSubTopic;
  /** #2281: where it is on a platform (see WebChatPost) — on disk only, never in a row. */
  posts?: WebChatPost[];
}

/** #1565: what the history needs of the file ledger (web-upload.ts). */
export interface WebChatFiles {
  /** The path to keep with a file id (null: not served, or an upload no message took — never kept). */
  storablePath(id: string): string | null;
  /** Serve a kept file again under its id if it passes every check; null: it does not (shown as unavailable). */
  restore(entry: { id: string; path: string; name: string; mime: string; kind: string }, instance: string): { id: string; kind: "photo" | "document"; size: number; mime: string; width?: number; height?: number } | null;
  /** These ids are no longer shown: nothing is served under them. */
  drop(ids: string[]): void;
  /** M-3281: the file served under `id`, put at `dest` for its archived message (a hard link, or a copy); false: not kept. */
  keep?(id: string, dest: string): boolean;
  /** M-3281: an archived message's kept file served under its id (only from `keptDir`); null: no longer kept. */
  restoreKept?(entry: { id: string; path: string; name: string; mime: string; kind: string }, instance: string, keptDir: string): { id: string; kind: "photo" | "document"; size: number; mime: string; width?: number; height?: number } | null;
}

/** #1565: what the history needs of its disk store. */
export interface WebChatPersistence {
  schedule(instance: string, snapshot: () => StoredWebChatMessage[]): void;
  remove(instance: string): Promise<void>;
}

export const WEB_CHAT_TEXT_MAX = 16_000;
// /ui/send accepts 16 KiB of text. A retry must retain that complete payload.
const WEB_CHAT_RETRY_TEXT_MAX = 16_384;
/** M-5992: a note of that length and a forwarded message of the longest kind (in UTF-16 units), with the line between them. */
const WEB_CHAT_FORWARD_TEXT_MAX = WEB_CHAT_RETRY_TEXT_MAX + 2 * WEB_CHAT_TEXT_MAX + 512;

/** A native turn id is inert history identity, never a revived web delivery or interactive control. */
function nativeHistoryMessageId(value: unknown, role: WebChatRole): value is string {
  if (typeof value !== "string") return false;
  const match = /^native:[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}:(user|reply)$/.exec(value);
  return !!match && (match[1] === "user" ? role === "user" : role === "agent" || role === "status");
}

export interface NativeHistoryMessage {
  replyTo?:WebChatReplyRef;
  requestProvenance?:RequestProvenanceView;
  messageId: string;
  role: WebChatRole;
  sender: string;
  text: string;
  ts: string;
}

/**
 * The `message_id` a message from the web chat is delivered under. Unique (two sends in one millisecond used
 * to share `web-<ms>`), and never a platform id: Telegram and Discord ids are digits only.
 */
export function newWebMessageId(): string {
  return `web-${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
}

/** Whether a delivery report is about a message from the web chat rather than one on a platform. */
export function isWebMessageId(messageId: string): boolean {
  return messageId.startsWith("web-");
}

export class WebChatHistory {
  private readonly answerWaiters = new Set<(entry: WebChatMessage) => void>();

  /** One-shot notification only. Never retain a request past its deadline or pass reply data to a waiter. */
  waitForAnswer(instance: string, after: { boot: string; id: number } | undefined, ms: number, signal?: AbortSignal): Promise<"reply" | "timeout" | "busy" | "aborted"> {
    // Under pressure degrade to the ordinary non-blocking read.
    if (signal?.aborted) return Promise.resolve("aborted");
    if (this.answerWaiters.size >= 32) return Promise.resolve("busy");
    return new Promise(resolve => {
      const abort = () => finish("aborted");
      const finish = (outcome: "reply" | "timeout" | "aborted") => {
        clearTimeout(timer);
        this.answerWaiters.delete(wake);
        signal?.removeEventListener("abort", abort);
        resolve(outcome);
      };
      const wake = (entry: WebChatMessage) => {
        if (entry.instance === instance && (after?.boot !== entry.boot || this.at(entry) > after.id)) finish("reply");
      };
      const timer = setTimeout(() => finish("timeout"), ms);
      this.answerWaiters.add(wake);
      signal?.addEventListener("abort", abort, { once: true });
    });
  }

  private nextId = 1;
  /** This process's generation: ids are only unique within it. */
  readonly boot: string;
  /**
   * S-354 (S-344 F5): when each kept row's ticks (delivery, retry, buttons, reactions) last moved in this process. A
   * poll hands out `tickCursor()` and the next one sends only the ticks that moved since (`ticksSince`), so a polling
   * page's answer stays within the catch-up budget instead of every kept row's state every 5 s.
   */
  private tickSeq = 0;
  private readonly tickAt = new WeakMap<WebChatMessage, number>();
  private readonly byInstance = new Map<string, { messages: WebChatMessage[]; chars: number }>();
  private readonly perInstance: number;
  private readonly perInstanceChars: number;
  private readonly replayMax: number;
  private store: WebChatPersistence | null;
  private files: WebChatFiles | null;
  /** #1565: the boots of restored messages, by the time of their first message — older processes, in order. */
  private readonly restoredBoots = new Map<string, string>();
  /** #2281: each row's platform posts, beside it (never a field of it). Gone with the row. */
  private readonly posts = new WeakMap<WebChatMessage, WebChatPost[]>();
  private readonly retiredNativeIds = new WeakMap<WebChatMessage, string[]>();
  /** M-3272: where messages leaving the window go (web-chat-archive.ts); none: they are dropped, as before. */
  private archive: WebChatArchive | null = null;

  constructor(opts: WebChatHistoryOptions = {}) {
    this.perInstance = opts.perInstance ?? 500;
    this.perInstanceChars = opts.perInstanceChars ?? 1_000_000;
    this.replayMax = opts.replayMax ?? 500;
    this.boot = opts.boot ?? randomBytes(6).toString("hex");
    this.store = opts.store ?? null;
    this.files = opts.files ?? null;
  }

  /** #1565: keep this history on disk from now on (the fleet sets it at start, once its home is known). */
  setStore(store: WebChatPersistence | null): void { this.store = store; }

  /** #1565: the file ledger (set at fleet start, before restore()). */
  setFiles(files: WebChatFiles | null): void { this.files = files; }

  /** M-3272: archive the messages that leave the window from now on (the fleet sets it at start, beside the store). */
  setArchive(archive: WebChatArchive | null): void { this.archive = archive; }

  private persist(instance: string): void {
    if (!this.store) return;
    this.store.schedule(instance, () => (this.byInstance.get(instance)?.messages ?? []).map((m) => this.stored(m)));
  }
  updateContactTicket(instance: string, id: string, state: ContactBadge["state"]): void {
    let changed = false;
    for (const message of this.byInstance.get(instance)?.messages ?? []) if (message.contactTicket?.id === id && message.contactTicket.state !== state) {
      message.contactTicket = { id, state }; changed = true;
    }
    if (changed) this.persist(instance);
  }

  /** #1565: what was said, with no interactive state or web delivery ids; native turn identity is durable. */
  private stored(m: WebChatMessage): StoredWebChatMessage {
    const row: StoredWebChatMessage = { boot: m.boot, id: m.id, instance: m.instance, role: m.role, sender: m.sender, text: m.text, ts: m.ts, ...(m.anchor ? { anchor: m.anchor } : {}), ...(m.character ? { character: m.character } : {}), ...(m.click ? { click: { label: m.click.label } } : {}), ...(m.links ? { links: m.links } : {}),
      ...(m.channel ? { channel: true as const } : {}), ...(m.crossInstance ? { crossInstance: true as const } : {}), ...(m.compaction ? { compaction: { ...m.compaction } } : {}), ...(m.before ? { before: m.before } : {}), ...(m.from ? { from: m.from } : {}), ...(m.seenSeq !== undefined ? { seenSeq: m.seenSeq } : {}),
      ...(m.replyTo ? { replyTo: m.replyTo } : {}), ...(m.forward ? { forward: m.forward } : {}), ...(m.secretRequest || m.secretAsk ? { secretAsk: true as const } : {}), ...(m.reactions?.length ? { reactions: [...m.reactions] } : {}), ...(m.cards?.length ? { cards: [...m.cards] } : {}), ...(m.subTopic ? { subTopic: { ...m.subTopic } } : {}), ...(m.role === "agent" && m.previews?.length ? { previews: m.previews } : {}) };
    if (nativeHistoryMessageId(m.messageId, m.role)) row.messageId = m.messageId;
    const retired = this.retiredNativeIds.get(m);
    if (retired?.length) row.retiredNativeIds = [...retired];
    if (m.steer) row.steer = m.steer;
    if (m.sentAt) row.sentAt = m.sentAt;                 // M-5573: without it the thread goes back to the typed order after a restart
    if (m.contactTicket) row.contactTicket = { ...m.contactTicket };
    if(m.requestProvenance)row.requestProvenance={...m.requestProvenance};
    if(m.wrap)row.wrap=true;
    if (m.retry?.failedAt && m.messageId && m.delivery) row.retry = { info: { ...m.retry }, messageId: m.messageId, delivery: m.delivery };
    const posts = this.posts.get(m);
    if (posts?.length) row.posts = posts.map(p => ({ ...p }));
    if (m.attachments?.length) {
      row.attachments = m.attachments.map((a) => {
        const base = { kind: a.kind, name: a.name, size: a.size, mime: a.mime };
        const path = "id" in a && this.files ? this.files.storablePath(a.id) : null;
        return path && "id" in a ? { id: a.id, path, ...base } : base;
      });
    }
    return row;
  }

  /** #1565: the file ids these messages show that no message still kept for the instance shows: no longer served. */
  private dropFiles(instance: string, gone: readonly WebChatMessage[]): void {
    if (!this.files) return;
    const ids = new Set<string>();
    for (const m of gone) for (const a of m.attachments ?? []) if ("id" in a) ids.add(a.id);
    if (!ids.size) return;
    for (const m of this.byInstance.get(instance)?.messages ?? []) for (const a of m.attachments ?? []) if ("id" in a) ids.delete(a.id);
    if (ids.size) this.files.drop([...ids]);
  }

  /**
   * The order of the boots this history holds: older processes first (by their first restored message), this process
   * last. rank(boot) is its place, or -1 for a boot this history does not hold.
   */
  private bootRanks(): (boot: string) => number {
    const order = [...this.restoredBoots.entries()].sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : a[0] < b[0] ? -1 : 1)).map(([b]) => b);
    const at = new Map(order.map((b, i) => [b, i]));
    return (boot) => (boot === this.boot ? Number.MAX_SAFE_INTEGER : at.get(boot) ?? -1);
  }

  /**
   * #1565: the messages this instance had in an earlier fleet process, as stored (web-chat-store.ts) — validated
   * here, never trusted: a row that is not ours in shape is dropped; text is cut; the role is kept as stored and is
   * never made `agent` (anything else is a person's message); legacy rows restore no interactive state. A bounded owned failed-delivery descriptor is the exception: it keeps the retry attempt and attention episode.
   * Bounds as for record(). Then each kept message's files are served again under their ids, by the file ledger's
   * checks; a file that fails one — or is missing — is `gone` (its name shown as unavailable). Returns how many
   * messages it restored. Only for an instance with nothing recorded yet in this process.
   */
  restore(instance: string, rows: unknown[] | null): number {
    const steps = this.restoreSteps(instance, rows);
    let step = steps.next();
    while (!step.done) step = steps.next();
    return step.value;
  }

  /** Boot can give timers a turn between files. Publish only a complete history. */
  *restoreSteps(instance: string, rows: unknown[] | null): Generator<void, number> {
    if (!Array.isArray(rows) || this.byInstance.has(instance)) return 0;
    const seen = new Set<string>();
    const out: Array<{ message: WebChatMessage; files: RestoredFile[]; posts: WebChatPost[]; retiredNativeIds: string[] }> = [];
    for (const raw of rows) {
      const r = restoredRow(raw, instance, this.boot);
      if (!r) continue;
      const key = `${r.message.boot}:${r.message.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(r);
    }
    // The newest within the bounds, in their order. Text only: what the files take beyond it leaves with the next message,
    // into the archive. Dropped here, it would be gone (a chat kept before M-5346 may hold more files than the bound).
    let chars = 0, from = out.length;
    while (from > 0 && out.length - from < this.perInstance && chars + out[from - 1]!.message.text.length <= this.perInstanceChars) chars += out[--from]!.message.text.length;
    const kept: WebChatMessage[] = [];
    for (const r of out.slice(from)) {
      const message = yield* this.restoreFiles(r, instance);
      if (r.posts.length) this.posts.set(message, r.posts);
      if (r.retiredNativeIds.length) this.retiredNativeIds.set(message, r.retiredNativeIds);
      kept.push(message);
    }
    if (!kept.length) return 0;
    this.byInstance.set(instance, { messages: kept, chars: kept.reduce((sum, m) => sum + weightOf(m), 0) });
    for (const m of kept) {
      const first = this.restoredBoots.get(m.boot);
      if (first === undefined || m.ts < first) this.restoredBoots.set(m.boot, m.ts);
    }
    return kept.length;
  }

  /** #1565: a restored row's files served again (only the rows kept: an older one's file is never registered). */
  private *restoreFiles(r: { message: WebChatMessage; files: RestoredFile[] }, instance: string): Generator<void, WebChatMessage> {
    if (!r.files.length) return r.message;
    const seen = new Set<string>();
    const restore = (f: RestoredFile): WebChatAttachment | WebChatGoneAttachment => {
      const gone: WebChatGoneAttachment = { gone: true, kind: f.kind, name: f.name, size: f.size, mime: f.mime };
      // One id, one file: a second row naming an id again is shown as unavailable rather than served twice.
      if (!f.id || !f.path || !this.files || seen.has(f.id)) return gone;
      const served = this.files.restore({ id: f.id, path: f.path, name: f.name, mime: f.mime, kind: f.kind }, instance);
      if (!served || served.id !== f.id) return gone;
      seen.add(f.id);
      return { id: served.id, kind: served.kind, name: f.name, size: served.size, mime: served.mime, ...drawnSize(served) };
    };
    r.message.attachments = [];
    for (const file of r.files) {
      r.message.attachments.push(restore(file));
      yield;
    }
    return r.message;
  }

  /**
   * #2179: when the instance last replied to a person — its newest kept `agent` message (a reply through the reply tool,
   * shown in a channel or the web chat; a cross-instance line is never one), restored history included. Null when none
   * is kept.
   */
  lastAgentReply(instance: string, opts: { channel?: boolean } = {}): string | null {
    const slot = this.byInstance.get(instance);
    if (!slot) return null;
    // #2855 `channel`: only a reply that reached the channel — what any guest of it can see (its sidebar's "Recent").
    for (let i = slot.messages.length - 1; i >= 0; i--) {
      const m = slot.messages[i]!;
      if (m.role === "agent" && (!opts.channel || m.channel === true)) return m.ts;
    }
    return null;
  }

  /**
   * M-4428 PR3 (Prism on #5179): the id of the first of this boot's newest rows recorded after `at` (ms) — where a line
   * about something at `at`, told late, belongs. Null when the newest row is not later (it goes at the end). An earlier line
   * told late is kept before the row it names (recordEntry), and a reply recorded late at its reserved place where its
   * time puts it, so every row here sits in time order and the first not later ends the search.
   */
  firstRecordedAfter(instance: string, at: number): number | null {
    const messages = this.byInstance.get(instance)?.messages ?? [];
    let id: number | null = null;
    for (let i = messages.length - 1, n = 0; i >= 0 && n < 200; i--, n++) {
      const m = messages[i]!;
      if (m.boot !== this.boot || !(Date.parse(m.ts) > at)) break;
      id = m.id;
    }
    // A reply still waiting at its reserved place (its files being copied) is one of them, at its own time.
    for (const [place, p] of this.pendingPlaces) if (p.instance === instance && p.at > at && (id === null || place < id)) id = place;
    return id;
  }

  /** The id the next message will get minus one: the newest id handed out so far (0 when none). */
  get lastId(): number { return this.nextId - 1; }

  /** Record one message; returns it with its id. Text beyond WEB_CHAT_TEXT_MAX is cut. */
  record(msg: { instance: string; sender: string; text: string; ts: string; steer?: unknown; contactTicket?: unknown; requestProvenance?:unknown; wrap?:unknown; compaction?: unknown; before?: unknown; attachments?: WebChatAttachment[]; messageId?: string; anchor?: string; character?: unknown; role?: string; retryOwner?: unknown; buttons?: unknown; secretRequest?: unknown; previews?: unknown; click?: unknown; links?: unknown; channel?: unknown; crossInstance?: unknown; from?: unknown; replyTo?: unknown; forward?: unknown; cards?: unknown; subTopic?: unknown; posts?: unknown; reserved?: unknown }): WebChatMessage {
    return this.recordEntry(msg);
  }

  /**
   * #1774: a message's place, taken now, for one recorded later (an agent's reply whose files are still being copied):
   * `record({ …, reserved })` puts it there — after what came before the reply, before what came while it waited.
   */
  reserve(instance?: string, at = Date.now()): number {
    const id = this.nextId++;
    // M-4428 PR3 (Prism on #5179): a place held for `instance`'s message of time `at` — a compaction line about an earlier
    // time, told while it waits, stands before it (firstRecordedAfter). A few kept; one never filled is let go.
    if (instance) {
      this.pendingPlaces.set(id, { instance, at });
      for (const old of this.pendingPlaces.keys()) { if (this.pendingPlaces.size <= PENDING_PLACES_MAX) break; this.pendingPlaces.delete(old); }
    }
    return id;
  }
  private readonly pendingPlaces = new Map<number, { instance: string; at: number }>();

  private recordEntry(msg: Parameters<WebChatHistory["record"]>[0]): WebChatMessage {
    // #1774: a reserved place (this boot's, not yet used) — else the next. A late one is recorded where it was reserved,
    // and counts as seen now (seenSeq): a cursor handed out while it waited moves past it, and is still sent it.
    const reserved = typeof msg.reserved === "number" && Number.isSafeInteger(msg.reserved) && msg.reserved > 0 && msg.reserved < this.nextId
      && !this.byInstance.get(String(msg.instance))?.messages.some(m => m.boot === this.boot && m.id === msg.reserved) ? msg.reserved : null;
    const entry: WebChatMessage = {
      boot: this.boot,
      id: reserved ?? this.nextId++,
      instance: String(msg.instance),
      // Anything not one of the three — or absent — is a person's message.
      role: typeof msg.role === "string" && ROLES.has(msg.role) ? msg.role as WebChatRole : "user",
      sender: String(msg.sender),
      text: msg.forward ? String(msg.text ?? "").slice(0, WEB_CHAT_FORWARD_TEXT_MAX) : msg.retryOwner ? String(msg.text ?? "").slice(0, WEB_CHAT_RETRY_TEXT_MAX) : String(msg.text ?? "").slice(0, WEB_CHAT_TEXT_MAX),
      ts: String(msg.ts),
      ...(msg.attachments && msg.attachments.length ? { attachments: msg.attachments.slice(0, UPLOAD_LIMITS.maxFiles).map(a => ({ id: a.id, kind: a.kind, name: a.name, size: a.size, mime: a.mime, ...drawnSize(a) })) } : {}),
      ...(typeof msg.messageId === "string" && msg.messageId ? { messageId: msg.messageId.slice(0, 64) } : {}),
    };
    // AGEND-181: a web person's message is anchored by the id the agent was given for it; any row by the `anchor` given.
    const anchor = typeof msg.anchor === "string" && msg.anchor ? msg.anchor : entry.messageId;
    if (anchor && ANCHOR_ID.test(anchor)) entry.anchor = anchor.slice(0, 80);
    if ((entry.role === "user" || entry.role === "agent") && typeof msg.character === "string" && CHARACTER_ID.test(msg.character)) entry.character = msg.character;
    if (entry.role === "user" && entry.messageId && typeof msg.retryOwner === "string") {
      const retry = retryInfo({ owner: msg.retryOwner, attempt: 0 });
      if (retry) entry.retry = retry;
    }
    const buttons = msg.role === "agent" ? webChatButtons(msg.buttons) : undefined;
    if (buttons) entry.buttons = buttons;
    const ask = msg.role === "agent" ? webChatSecretRequest(msg.secretRequest) : undefined;
    if (ask) entry.secretRequest = ask;
    const previews = entry.role === "agent" ? replyPreviews(msg.previews) : null;
    const badge = contactBadge(msg.contactTicket);
    if (badge) entry.contactTicket = badge;
    const provenance=entry.role==="status"?requestProvenanceView(msg.requestProvenance):undefined;if(provenance)entry.requestProvenance=provenance;
    if(entry.role==="status"&&msg.wrap===true)entry.wrap=true;
    if (previews?.length) entry.previews = previews;
    const click = entry.role === "user" ? webChatClick(msg.click) : undefined;
    if (click) entry.click = click;
    // #1990: only a status line (the server's own text) links; never an agent's or a person's message.
    const links = entry.role === "status" ? webTextLinks(msg.links, entry.text) : undefined;
    if (links) entry.links = links;
    // #2341: only a status line (the server's own text) names board cards.
    const cards = entry.role === "status" ? webCardCodes(msg.cards) : undefined;
    if (cards) entry.cards = cards;
    // M-4350 PR 2: only a status line (the server's own text) is a sub-topic card.
    const subTopic = entry.role === "status" ? webChatSubTopic(msg.subTopic) : undefined;
    if (subTopic) entry.subTopic = subTopic;
    // #1920: only `true` marks a channel's message; only a person's message names its account.
    if (msg.channel === true) entry.channel = true;
    // M-4432: only a status line is one agent's message to another.
    if (entry.role === "status" && msg.crossInstance === true) entry.crossInstance = true;
    const compaction = entry.role === "status" ? webCompactionOf(msg.compaction) : null;
    if (compaction) entry.compaction = compaction;
    if (compaction && lineBefore(msg.before, entry.id)) entry.before = msg.before as number;
    if (entry.role === "user" && typeof msg.from === "string" && FROM.test(msg.from)) entry.from = msg.from;
    // #2272: a person's message replies to another; M-3491: so does an agent's reply (its `reply_to`, resolved by the server).
    const replyTo = entry.role === "user" || entry.role === "agent" ? webChatReplyRefOf(msg.replyTo) : undefined;
    if (replyTo) entry.replyTo = replyTo;
    const forward = entry.role === "user" ? webChatForward(msg.forward, entry.text) : undefined;
    if (forward) entry.forward = forward;
    if (entry.role === "user" && isWebSteerState(msg.steer)) entry.steer = msg.steer;
    // #2281: where it is on a platform, beside the row (the caller that sent or received it knows).
    const posts = webChatPosts(msg.posts);
    if (posts.length) this.posts.set(entry, posts);
    let slot = this.byInstance.get(entry.instance);
    if (!slot) { slot = { messages: [], chars: 0 }; this.byInstance.set(entry.instance, slot); }
    // Always seen now, even with nothing recorded meanwhile: a poll's cursor may already have counted the reserved id.
    if (reserved !== null) { entry.seenSeq = this.nextId++; this.pendingPlaces.delete(reserved); }
    // M-4428 PR3 (Prism on #5179): a compaction line told late names the row it stands before — one held here, or a place
    // reserved for this chat's reply still being prepared. Anything else is not where it happened: it goes at the end.
    if (entry.before !== undefined && !slot.messages.some(m => m.boot === this.boot && m.id === entry.before)
      && this.pendingPlaces.get(entry.before)?.instance !== entry.instance) delete entry.before;
    if (reserved !== null || entry.before !== undefined) {
      // A row recorded late (a reply at its reserved place, #1774) or told late (a compaction line) goes where the page
      // sorts it — this boot's rows by (`before` − ½, else the id), then the id (chat-render mergeMessages) — so this
      // window, its archive and every page read from them keep the page's own order.
      let at = slot.messages.length;
      while (at > 0 && slot.messages[at - 1]!.boot === this.boot && sortsAfter(slot.messages[at - 1]!, entry)) at--;
      slot.messages.splice(at, 0, entry);
    } else slot.messages.push(entry);
    slot.chars += weightOf(entry);
    const evicted: WebChatMessage[] = [];
    while (slot.messages.length > 1 && (slot.messages.length > this.perInstance || slot.chars > this.perInstanceChars)) {
      const old = slot.messages.shift()!;
      slot.chars -= weightOf(old);
      evicted.push(old);
    }
    // M-3272: archived, not dropped (before its files go: M-3281, the line keeps them — kept by the archive now).
    if (evicted.length && this.archive) this.archive.append(entry.instance, evicted.map(m => this.archived(m)));
    // #1565: a file leaves with its message — nothing is served under its id any more.
    if (evicted.length) this.dropFiles(entry.instance, evicted);
    this.persist(entry.instance);
    if (entry.role === "agent") for (const wake of this.answerWaiters) wake(entry);
    return entry;
  }

  /**
   * #1266: a reply's buttons ended (or changed): the recorded message shows it too, so a page that loads the history
   * later, or polls it (the public link), sees the same state. Returns the message it changed, if it is still kept.
   */
  /** M-4302 P2: an ask for a secret ended (saved or expired): its reply shows it. Never back to open. */
  updateSecretRequest(instance: string, raw: unknown): WebChatMessage | null {
    const next = webChatSecretRequest(raw);
    const slot = this.byInstance.get(instance);
    if (!next || !slot || next.state === "open") return null;
    for (let i = slot.messages.length - 1; i >= 0; i--) {
      const m = slot.messages[i]!;
      if (m.secretRequest?.id !== next.id) continue;
      if (m.secretRequest.state !== "open") return m;
      m.secretRequest = { ...m.secretRequest, state: next.state, ...(next.level ? { level: next.level } : {}) }; this.ticked(m); return m;
    }
    return null;
  }

  updateButtons(instance: string, raw: unknown): WebChatMessage | null {
    const next = webChatButtons(raw);
    const slot = this.byInstance.get(instance);
    if (!next || !slot) return null;
    for (let i = slot.messages.length - 1; i >= 0; i--) {
      const m = slot.messages[i]!;
      if (m.buttons?.id !== next.id) continue;
      // #1823: a poll's views can arrive out of order; the newest (by rev) stands, and closed is final.
      const had = m.buttons.poll;
      if (had && next.poll && (m.buttons.state === "closed" && next.state !== "closed" || (m.buttons.state === next.state && had.rev > next.poll.rev))) return m;
      m.buttons = next; this.ticked(m); this.persist(instance); return m;
    }
    return null;
  }

  /**
   * #1920: a web message's channel copy was sent — it is now what the channel saw. Returns the message when this changed
   * it (the caller tells the guests), null otherwise.
   */
  /**
   * #2305: the instance reacted to one of its web chat's messages (by the id it was handed). Returns the message and
   * whether this added the emoji (an emoji it already has, or a full list, changes nothing); null when the chat has
   * no such message. `emoji` is already the web set's spelling (web-reactions.ts webReactionEmoji).
   */
  addReaction(instance: string, messageId: string, emoji: string): { message: WebChatMessage; added: boolean } | null {
    const m = this.findByMessageId(instance, messageId);
    if (!m) return null;
    const list = m.reactions ?? [];
    if (list.includes(emoji) || list.length >= WEB_REACTIONS_MAX) return { message: m, added: false };
    m.reactions = [...list, emoji];
    this.ticked(m);
    this.persist(instance);
    return { message: m, added: true };
  }

  /** #2305: every kept message's reactions (what a poll sends, as it sends the ticks): its row, and the list. S-354: `since` → only those that moved after it. */
  reactionStates(since?: number | null): Array<{ instance: string; boot: string; id: number; reactions: string[] }> {
    const out: Array<{ instance: string; boot: string; id: number; reactions: string[] }> = [];
    for (const [instance, slot] of this.byInstance) for (const m of slot.messages) if (m.reactions?.length && this.moved(m, since)) out.push({ instance, boot: m.boot, id: m.id, reactions: [...m.reactions] });
    return out;
  }

  markChannel(instance: string, messageId: string): WebChatMessage | null {
    const m = this.findByMessageId(instance, messageId);
    if (!m || m.channel) return null;
    m.channel = true;
    if (m.boot === this.boot) m.seenSeq = this.nextId++;
    this.persist(instance);
    return m;
  }


  /** #1920: a kept message by the `message_id` the agent was given (a web message, a web click). */
  /** #2272: one kept message of an instance's chat by its row (`boot`, `id`), or undefined (never sent, or no longer kept). */
  find(instance: string, boot: string, id: number): WebChatMessage | undefined {
    return this.byInstance.get(instance)?.messages.find(m => m.boot === boot && m.id === id);
  }

  /** #2281: where this message is on a platform (empty when nowhere known). Never sent to a page. */
  postsOf(row: WebChatMessage): readonly WebChatPost[] {
    return this.posts.get(row) ?? [];
  }
  /** #2281: a web message's channel copies, once sent (by its message id); kept on disk with it. */
  addPosts(instance: string, messageId: string, raw: readonly WebChatPost[]): void {
    const m = this.findByMessageId(instance, messageId);
    if (!m) return;
    const posts = webChatPosts([...(this.posts.get(m) ?? []), ...raw]);
    if (!posts.length) return;
    this.posts.set(m, posts);
    this.persist(instance);
  }

  /**
   * M-3491: the kept message an agent's `reply_to` names. An agent may quote any message it was shown: by its web
   * `message_id` (a web message or click), by the id its own `reply` call returned (`anchor`), or by any platform copy's
   * id (`posts`: a Discord or Telegram message, buttons message included). Newest first; undefined when none matches.
   */
  findByReplyId(instance: string, id: string): WebChatMessage | undefined {
    if (!id) return undefined;
    const messages = this.byInstance.get(instance)?.messages ?? [];
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]!;
      if (m.messageId === id || m.anchor === id || this.retiredNativeIds.get(m)?.includes(id) || this.posts.get(m)?.some(p => p.messageId === id)) return m;
    }
    return undefined;
  }

  /** Native journal imports may recognize a superseded attempt without accepting its status reports. */
  findByNativeHistoryId(instance: string, messageId: string): WebChatMessage | undefined {
    const current = this.findByMessageId(instance, messageId);
    if (current || !nativeHistoryMessageId(messageId, "user")) return current;
    return this.byInstance.get(instance)?.messages.find(m => this.retiredNativeIds.get(m)?.includes(messageId));
  }

  findByMessageId(instance: string, messageId: string): WebChatMessage | undefined {
    const messages = this.byInstance.get(instance)?.messages ?? [];
    for (let i = messages.length - 1; i >= 0; i--) if (messages[i]!.messageId === messageId) return messages[i];
    return undefined;
  }

  /**
   * Link old native imports to their authoritative turn ids before importing anything missing. Earlier versions
   * did not keep messageId on disk, so each restart appended the same imports. A repair requires the native
   * ledger's exact role, sender, timestamp and recorded text; content alone is never enough. The expected ids
   * form a multiset: two distinct turns with identical visible fields still keep two rows. Keep the earliest
   * boot/id of each row, and leave unrelated ids or rows carrying other chat metadata alone.
   */
  reconcileNativeMessages(instance: string, expected: readonly NativeHistoryMessage[]): boolean {
    const slot = this.byInstance.get(instance);
    if (!slot) return false;
    const fingerprint = (m: Pick<NativeHistoryMessage,"role"|"sender"|"text"|"ts">): string =>
      JSON.stringify([m.role,m.sender,m.text.slice(0,WEB_CHAT_TEXT_MAX),m.ts]);
    const groups = new Map<string,NativeHistoryMessage[]>(), seen = new Set<string>();
    for (const message of expected) {
      if (!nativeHistoryMessageId(message.messageId,message.role) || seen.has(message.messageId)) continue;
      seen.add(message.messageId);
      const key = fingerprint(message), group = groups.get(key) ?? [];
      group.push(message);groups.set(key,group);
    }
    const removed = new Set<WebChatMessage>();
    let changed = false;
    for (const [key,group] of groups) {
      const ids = new Set(group.map(m => m.messageId));
      const candidates = slot.messages.filter(m => fingerprint(m) === key && (!m.messageId || ids.has(m.messageId))
        && !m.delivery && !m.attachments?.length && !m.buttons && !m.click && !m.links?.length && !m.channel && !m.from && !m.replyTo
        && !m.reactions?.length && !m.cards?.length && !m.subTopic && !this.posts.has(m));
      const kept = candidates.slice(0,group.length), assigned = new Set<string>();
      const reserved = new Set(kept.flatMap(m => m.messageId ? [m.messageId] : []));
      for (const message of kept) {
        if (message.messageId && !assigned.has(message.messageId)) { assigned.add(message.messageId); continue; }
        const id = group.find(m => !assigned.has(m.messageId) && !reserved.has(m.messageId))!.messageId;
        if (message.messageId !== id) { message.messageId=id;changed=true; }
        assigned.add(id);
      }
      for (const message of candidates.slice(group.length)) { removed.add(message);changed=true; }
    }
    if (!changed) return false;
    if (removed.size) {
      slot.messages = slot.messages.filter(m => !removed.has(m));
      slot.chars = slot.messages.reduce((chars,m) => chars+weightOf(m),0);
      this.dropFiles(instance,[...removed]);
    }
    this.persist(instance);
    return true;
  }

  /** #1920: a kept reply by its buttons' set id. */
  findByButtons(instance: string, buttonsId: string): WebChatMessage | undefined {
    const messages = this.byInstance.get(instance)?.messages ?? [];
    for (let i = messages.length - 1; i >= 0; i--) if (messages[i]!.buttons?.id === buttonsId) return messages[i];
    return undefined;
  }

  /** #1266: every kept reply whose buttons have ended — what a polling page applies (a stream page hears it live). */
  buttonStates(since?: number | null): Array<{ instance: string; buttons: WebChatButtons }> {
    const out: Array<{ instance: string; buttons: WebChatButtons }> = [];
    for (const [instance, slot] of this.byInstance) {
      // #1823: an open poll too — its count of answers changes while it is open.
      for (const m of slot.messages) if (m.buttons && (m.buttons.state !== "open" || m.buttons.poll) && this.moved(m, since)) out.push({ instance, buttons: m.buttons });
    }
    return out;
  }

  /** The instances that have a history (#2293: the search backfill). */
  instances(): string[] { return [...this.byInstance.keys()]; }

  /**
   * M-5829 (#6100): count typed messages from people (`role === "user"`, not failed, not Test Room character, not a
   * button click) in this instance's web chat history within the last `windowMs` (default 7 days), stopping at `cap`.
   * Walks the live window backwards and falls back to bounded archive pages only if the live window stays within the cutoff.
   */
  recentUserMessageCount(instance: string, windowMs = 7 * 86_400_000, cap = 10, now = Date.now()): number {
    if (!instance || cap <= 0 || windowMs <= 0) return 0;
    const cutoff = now - windowMs;
    const isTypedHuman = (role: unknown, delivery: unknown, character: unknown, click: unknown) =>
      role === "user" && delivery !== "failed" && !character && !click;
    let count = 0;
    const window = this.byInstance.get(instance)?.messages ?? [];
    let crossedCutoff = false;
    for (let i = window.length - 1; i >= 0; i--) {
      const m = window[i]!;
      const ms = Date.parse(m.ts);
      if (Number.isFinite(ms) && ms < cutoff) { crossedCutoff = true; break; }
      if (Number.isFinite(ms) && ms >= cutoff && isTypedHuman(m.role, m.delivery, m.character, m.click)) {
        count++;
        if (count >= cap) return count;
      }
    }
    if (crossedCutoff || !this.archive) return count;
    let before: string | null = null;
    for (let page = 0; page < 10 && count < cap; page++) {
      const arch = this.archive.older(instance, before, 100);
      if (!arch.lines.length) break;
      for (let i = arch.lines.length - 1; i >= 0; i--) {
        const l = arch.lines[i]!;
        const ms = typeof l.ts === "string" ? Date.parse(l.ts) : NaN;
        if (Number.isFinite(ms) && ms < cutoff) return count;
        if (Number.isFinite(ms) && ms >= cutoff && isTypedHuman(l.role, l.delivery, l.character, l.click)) {
          count++;
          if (count >= cap) return count;
        }
      }
      if (!arch.more) break;
      before = arch.lines[0]!.key;
    }
    return count;
  }

  /** The most recent `limit` messages of one instance, oldest first. */
  /**
   * M-4159: who wrote as a person in the kept window (role `user`), the newest first, each name once (as written; the
   * caller folds case). Names only: never the account (`from`), never an agent's or the daemon's rows.
   */
  personSenders(): string[] {
    const rows: Array<{ sender: string; ts: string; id: number }> = [];
    for (const slot of this.byInstance.values()) {
      for (const m of slot.messages) if (m.role === "user" && typeof m.sender === "string" && m.sender.trim()) rows.push({ sender: m.sender.trim(), ts: m.ts, id: m.id });
    }
    rows.sort((a, b) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : b.id - a.id));
    return [...new Set(rows.map(r => r.sender))];
  }

  list(instance: string, limit = this.perInstance): WebChatMessage[] {
    const slot = this.byInstance.get(instance);
    if (!slot) return [];
    const n = Math.max(0, Math.min(Math.floor(limit), this.perInstance));
    return n === 0 ? [] : slot.messages.slice(-n);
  }

  /**
   * Every message newer than `lastId`, across instances, oldest first, at most `replayMax` (the newest ones).
   * Ids are this boot's: a cursor from another boot goes through replayFor(), never straight here.
   */
  after(lastId: number): WebChatMessage[] {
    if (!Number.isFinite(lastId) || lastId < 0) return [];
    // #1565: only this boot's ids compare with `lastId`; 0 (no cursor yet) is everything retained, restored too.
    // #1774/#2085: a row recorded late, or made the channel's late, is newer than its id says (seenSeq).
    return this.collect((m) => (m.boot === this.boot ? this.at(m) > lastId : lastId === 0));
  }

  /**
   * The retained messages that pass `keep`, across instances, in boot order then in the order they were published
   * (#1774: `at` — a late row where it was seen), at most replayMax (the newest published). A replay's cursors so only
   * rise: a stream cut after any frame resumes from it without losing one. Pages show them in id order.
   */
  private collect(keep: (m: WebChatMessage) => boolean): WebChatMessage[] {
    const out: WebChatMessage[] = [];
    for (const slot of this.byInstance.values()) {
      for (const m of slot.messages) if (keep(m)) out.push(m);
    }
    const r = this.bootRanks();
    out.sort((a, b) => (r(a.boot) - r(b.boot)) || (this.at(a) - this.at(b)));
    return out.length > this.replayMax ? out.slice(-this.replayMax) : out;
  }

  /**
   * A delivery report for one of this instance's messages. Returns the message when its state changed (so the
   * caller tells the pages), null when there is no such message or the report would move it back.
   */
  /** Claim one failed attempt synchronously: two tabs cannot enqueue two resends. */
  beginResend(instance: string, boot: string, id: number, attempt: number, owner: string, messageId: string, nativeJournalIds?: ReadonlySet<string>):
    { kind: "started" | "already"; message: WebChatMessage } | { kind: "refused" } {
    const m = this.find(instance, boot, id), r = m?.retry;
    if (!m || m.role !== "user" || !r || r.owner !== owner) return { kind: "refused" };
    if (r.attempt === attempt + 1 && m.delivery !== "failed") return { kind: "already", message: m };
    if (m.delivery !== "failed" || r.attempt !== attempt || r.attempt >= Number.MAX_SAFE_INTEGER || !r.failedAt) return { kind: "refused" };
    const previousId = m.messageId, previousRetired = this.retiredNativeIds.get(m);
    // WindowsAgents keeps ten journal turns. Keep that same bounded import
    // horizon privately, including through reloads; never expose it as status authority.
    if (nativeHistoryMessageId(previousId, "user")) {
      const aliases = [...new Set([...(previousRetired ?? []), previousId])];
      this.retiredNativeIds.set(m, aliases.filter(id => !nativeJournalIds || nativeJournalIds.has(id)).slice(-10));
    }
    r.attempt++; m.messageId = messageId; m.delivery = "queued"; this.ticked(m);
    // failedAt survives queued/processing: attention clears only on confirmed delivery.
    try { this.persist(instance); } catch (error) { r.attempt--; m.messageId = previousId; m.delivery = "failed"; if (previousRetired) this.retiredNativeIds.set(m, previousRetired); else this.retiredNativeIds.delete(m); throw error; }
    return { kind: "started", message: m };
  }

  failedWebDeliveries(since: number, skipTarget?: (target: string) => boolean): Array<{ deliveryId: string; state: "failed"; source: string; target: string; kind: string; finishedAt: number }> {
    const out = [];
    for (const [instance, slot] of this.byInstance) for (const m of slot.messages) {
      if (m.retry?.failedAt && !m.retry.acknowledged && m.retry.failedAt >= since && !skipTarget?.(instance)) out.push({
        deliveryId: `web:${m.boot}:${m.id}`, state: "failed" as const, source: m.sender, target: instance,
        kind: "web", finishedAt: m.retry.failedAt,
      });
    }
    return out.sort((a, b) => b.finishedAt - a.finishedAt).slice(0, 50);
  }

  acknowledgeWebDelivery(deliveryId: string): boolean {
    const match = /^web:([0-9a-f]{1,32}):([1-9][0-9]*)$/.exec(deliveryId);
    if (!match) return false;
    for (const [instance, slot] of this.byInstance) {
      const m = slot.messages.find(row => row.boot === match[1] && row.id === Number(match[2]));
      if (!m?.retry?.failedAt || m.retry.acknowledged) continue;
      m.retry.acknowledged = true; this.ticked(m);
      try { this.persist(instance); } catch (error) { delete m.retry.acknowledged; throw error; }
      return true;
    }
    return false;
  }

  setDelivery(instance: string, messageId: string, state: WebDeliveryState): WebChatMessage | null {
    const messages = this.byInstance.get(instance)?.messages ?? [];
    let m: WebChatMessage | undefined;
    for (let i = messages.length - 1; i >= 0 && !m; i--) if (messages[i]!.messageId === messageId) m = messages[i];
    if (!m) return null;
    const next = nextDeliveryState(m.delivery, state);
    if (next === m.delivery) return null;
    // A message that waited and is now with the agent: its place in the thread is this moment.
    if (m.delivery === "queued" && !m.sentAt && (next === "processing" || next === "handed" || next === "consumed" || next === "delivered")) m.sentAt = new Date().toISOString();
    m.delivery = next; this.ticked(m);
    if (m.retry) {
      if (next === "failed") { m.retry.failedAt = Date.now(); delete m.retry.acknowledged; }
      if (next === "delivered" || next === "consumed") { delete m.retry.failedAt; delete m.retry.acknowledged; }
    }
    this.persist(instance);
    return m;
  }

  /**
   * #3731 "Send now": a message that waited was taken out of the queue and interjected now. It says how, and that it was handed over
   * this moment (`sentAt`: the thread puts it in the turn it went into). Null when there is no such message, or it was no longer waiting.
   */
  markSentNow(instance: string, messageId: string, steer: WebSteerState): WebChatMessage | null {
    const messages = this.byInstance.get(instance)?.messages ?? [];
    let m: WebChatMessage | undefined;
    for (let i = messages.length - 1; i >= 0 && !m; i--) if (messages[i]!.messageId === messageId) m = messages[i];
    if (!m || m.role !== "user" || m.delivery !== "queued") return null;
    m.steer = steer;
    if (!m.sentAt) m.sentAt = new Date().toISOString();
    this.ticked(m);
    this.persist(instance);
    return m;
  }

  /** #3731: how a message that asked to interject went. Returns the message when it changed, null when there is no such message or nothing changed. */
  setSteer(instance: string, messageId: string, steer: WebSteerState): WebChatMessage | null {
    const messages = this.byInstance.get(instance)?.messages ?? [];
    let m: WebChatMessage | undefined;
    for (let i = messages.length - 1; i >= 0 && !m; i--) if (messages[i]!.messageId === messageId) m = messages[i];
    if (!m || m.role !== "user" || m.steer === steer) return null;
    m.steer = steer;
    this.ticked(m);
    this.persist(instance);
    return m;
  }

  /**
   * A Stop on this instance: the web user's messages still waiting (nothing reported, or queued) were dropped
   * from the queue. The queue is first in, first out, so nothing older than a message that got further can
   * still be waiting: the walk goes back from the newest and stops there. Returns the messages it changed.
   */
  /**
   * Where every retained web message got — the ticks — in one list. A delivery report has no cursor of its own and
   * changes a message already sent, so a page that missed one (a dropped stream, a poll) catches up from this:
   * the stream sends it on every (re)connect and each poll carries it (#1253 review). Ticks only move forward on
   * the page, so receiving it twice changes nothing.
   */
  deliveries(since?: number | null): Array<{ instance: string; messageId: string; delivery: WebDeliveryState; sentAt?: string; steer?: WebSteerState; boot?: string; id?: number; retry?: WebChatRetry }> {
    const out: ReturnType<WebChatHistory["deliveries"]> = [];
    for (const [instance, slot] of this.byInstance) {
      for (const m of slot.messages) if (m.messageId !== undefined && m.delivery !== undefined && this.moved(m, since)) out.push({ instance, messageId: m.messageId, delivery: m.delivery, ...(m.sentAt ? { sentAt: m.sentAt } : {}), ...(m.steer ? { steer: m.steer } : {}), ...(m.retry ? { boot: m.boot, id: m.id, retry: { ...m.retry } } : {}) });
    }
    return out;
  }
  /**
   * M-4381: deliveries() as a stream (re)connect sends it, within a byte budget: the ticks that moved most recently. Every
   * retained message of every agent was in that one frame (half a megabyte on 25 busy agents, more with each one), on
   * every page load and every reconnect. A tick that moved long ago was seen long ago: the page's history read carries
   * where each message is now, and a reconnect's catch-up (/ui/poll, its own budget and `gap`) brings the rest.
   */
  recentDeliveries(bytes: number = CATCH_UP_MAX.bytes, keep?: (instance: string, m: WebChatMessage) => boolean): { deliveries: ReturnType<WebChatHistory["deliveries"]>; truncated: boolean } {
    const moved: Array<[number, ReturnType<WebChatHistory["deliveries"]>[number]]> = [];
    for (const [instance, slot] of this.byInstance) {
      // #5157 review: `keep` projects before the budget (a guest's own), so what is cut is measured on what it may see.
      for (const m of slot.messages) if (m.messageId !== undefined && m.delivery !== undefined && (!keep || keep(instance, m))) moved.push([this.tickAt.get(m) ?? 0, { instance, messageId: m.messageId, delivery: m.delivery, ...(m.retry ? { boot: m.boot, id: m.id, retry: { ...m.retry } } : {}) }]);
    }
    moved.sort((a, b) => a[0] - b[0]);
    const w = catchUpWindow(moved.map(([, d]) => d), { messages: Number.MAX_SAFE_INTEGER, bytes });
    return { deliveries: w.messages, truncated: w.truncated };
  }

  /** S-354: the poll's tick cursor, `<boot>-<count>` — what the next poll hands back as `ticks`. */
  tickCursor(): string { return `${this.boot}-${this.tickSeq}`; }
  /** S-354: the count a page's tick cursor covers; null (none, another process's, one from the future) → every tick. */
  ticksSince(cursor: string | null | undefined): number | null {
    const c = cursor ? parseLastEventId(cursor) : null;
    return c && c.boot === this.boot && c.id <= this.tickSeq ? c.id : null;
  }
  private ticked(m: WebChatMessage): void { this.tickAt.set(m, ++this.tickSeq); }
  private moved(m: WebChatMessage, since: number | null | undefined): boolean { return since == null || (this.tickAt.get(m) ?? 0) > since; }

  cancelPending(instance: string): WebChatMessage[] {
    const changed: WebChatMessage[] = [];
    const messages = this.byInstance.get(instance)?.messages ?? [];
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]!;
      if (m.messageId === undefined) continue;
      if (m.delivery !== undefined && m.delivery !== "queued") break;
      m.delivery = "cancelled"; this.ticked(m);
      changed.push(m);
    }
    if (changed.length) this.persist(instance);
    return changed.reverse();
  }

  /** Forget an instance (deleted) — and its file (#1565): a later instance of the same name starts empty. */
  forget(instance: string): void {
    const messages = this.byInstance.get(instance)?.messages ?? [];
    this.byInstance.delete(instance);
    this.dropFiles(instance, messages);
    if (this.store) void this.store.remove(instance);
    if (this.archive) void this.archive.forget(instance);           // M-3272: its archive too
  }

  /**
   * M-3272: a message leaving the window, as its archive line — the key first (the archive's scan reads it unparsed),
   * then what web-chat.json keeps of it (stored(), its platform posts aside), its buttons as they last were and closed
   * for good (an archived reply's buttons and poll are read-only), and its files — M-3281: each one still served, kept by
   * the archive now (synchronously: the window lets go of it right after), named by the archive's new id and file; one
   * not kept (none was served, the limit is 0, the copy failed) by name only, as before.
   */
  private archived(m: WebChatMessage): ArchivedLine {
    const { posts: _posts, attachments: _files, messageId: _mid, ...kept } = this.stored(m);
    const files = this.files, archive = this.archive;
    const keep = (a: WebChatAttachment | WebChatGoneAttachment) => {
      const gone = { gone: true as const, kind: a.kind, name: a.name, size: a.size, mime: a.mime };
      if (!("id" in a) || !files?.keep || !archive) return gone;
      const got = archive.keepFile(m.instance, (dest) => files.keep!(a.id, dest));
      return got ? { id: got.id, file: got.file, kind: a.kind, name: a.name, size: a.size, mime: a.mime, ...drawnSize(a) } : gone;
    };
    return {
      key: `${m.boot}-${m.id}`, ...kept,
      ...(m.attachments?.length ? { attachments: m.attachments.map(keep) } : {}),
      ...(m.buttons ? { buttons: { ...m.buttons, labels: [...m.buttons.labels], state: m.buttons.state === "open" ? "expired" as const : m.buttons.state } } : {}),
    };
  }
  /** M-3272: an archive line as the page reads a message (`archived: true`); null when it no longer checks. */
  private fromArchive(line: ArchivedLine, instance: string): WebChatMessage | null {
    const k = /^([0-9a-f]{1,32})-(\d{1,15})$/.exec(line.key);
    const role = line.role, text = line.text, sender = line.sender, ts = line.ts;
    if (!k || typeof role !== "string" || !ROLES.has(role) || typeof text !== "string" || typeof sender !== "string" || typeof ts !== "string") return null;
    const { key: _key, attachments: files, compaction: rawCompaction, before: rawBefore, forward: rawForward, secretAsk, ...rest } = line;
    const attachments = Array.isArray(files) ? files.slice(0, UPLOAD_LIMITS.maxFiles).flatMap(f => this.archivedFile(f, instance)) : [];
    const compaction = role === "status" ? webCompactionOf(rawCompaction) : null;   // M-4428 PR3: as a kept row's
    const before = compaction && lineBefore(rawBefore, Number(k[2])) ? { before: rawBefore as number } : {};
    // M-5992: a message with a forward is longer, and where its parts begin is checked against the text as it is read.
    const long = text.slice(0, WEB_CHAT_FORWARD_TEXT_MAX), forward = role === "user" ? webChatForward(rawForward, long) : undefined;
    return { ...(rest as object), ...(attachments.length ? { attachments } : {}), ...(compaction ? { compaction } : {}), ...before, ...(forward ? { forward } : {}), ...(role === "agent" && secretAsk === true ? { secretAsk: true as const } : {}),
      boot: k[1]!, id: Number(k[2]), instance, role: role as WebChatRole, sender, text: forward ? long : text.slice(0, WEB_CHAT_TEXT_MAX), ts, archived: true } as WebChatMessage;
  }
  /**
   * M-3281: an archived message's file as the page reads it — the archive's kept copy served under its id (the file ledger's
   * checks: within this instance's kept files, still a regular file), or `gone` (named only: past the size limit, or kept
   * by name only). Nothing else of the line is taken as a file: an id and a kept name of the archive's own shape only.
   */
  private archivedFile(f: unknown, instance: string): Array<WebChatAttachment | WebChatGoneAttachment> {
    if (!f || typeof f !== "object") return [];
    const a = f as Record<string, unknown>;
    const kind = a.kind === "photo" || a.kind === "document" ? a.kind : null;
    if (!kind || typeof a.name !== "string") return [];
    const name = a.name.slice(0, 255), size = typeof a.size === "number" && a.size >= 0 ? a.size : 0, mime = typeof a.mime === "string" ? a.mime : "application/octet-stream";
    const gone: WebChatGoneAttachment = { gone: true, kind, name, size, mime };
    if (typeof a.id !== "string" || !/^[0-9a-f]{32}$/.test(a.id) || typeof a.file !== "string" || !KEPT_FILE.test(a.file) || !a.file.endsWith(`-${a.id}`)) return [gone];
    const dir = this.archive?.keptDirOf(instance);
    const served = dir && this.files?.restoreKept ? this.files.restoreKept({ id: a.id, path: join(dir, ...a.file.split("/")), name, mime, kind }, instance, dir) : null;
    if (!served || served.id !== a.id) return [gone];
    return [{ id: served.id, kind: served.kind, name, size: served.size, mime: served.mime, ...drawnSize(served) }];
  }
  private keyOf(m: WebChatMessage): string { return `${m.boot}-${m.id}`; }
  /** Whether the instance has archived messages at all. */
  private archiveHasAny(instance: string): boolean { return !!this.archive && this.archive.older(instance, null, 1).lines.length > 0; }

  /**
   * M-3272: up to `limit` messages older than `before` (`<boot>-<id>`), oldest first — the window's, then (past its
   * start) the archive's. `more`: older ones remain. Null: `before` is in neither.
   */
  older(instance: string, before: string, limit: number): { messages: WebChatMessage[]; more: boolean } | null {
    const window = this.byInstance.get(instance)?.messages ?? [];
    const i = window.findIndex(m => this.keyOf(m) === before);
    if (i >= 0) {
      const fromWindow = window.slice(Math.max(0, i - limit), i);
      const need = limit - fromWindow.length;
      if (need <= 0) return { messages: fromWindow, more: i - limit > 0 || this.archiveHasAny(instance) };
      const arch = this.archive ? this.archive.older(instance, null, need) : { lines: [], more: false };
      const archived = arch.lines.map(l => this.fromArchive(l, instance)).filter((m): m is WebChatMessage => !!m);
      return { messages: [...archived, ...fromWindow], more: arch.more };
    }
    if (!this.archive) return null;
    const arch = this.archive.older(instance, before, limit);
    if (!arch.found) return null;
    return { messages: arch.lines.map(l => this.fromArchive(l, instance)).filter((m): m is WebChatMessage => !!m), more: arch.more };
  }
  /**
   * M-3272: up to `limit` messages newer than `after`, oldest first — the archive's (when `after` is archived), then the
   * window's. `more`: newer ones remain. Null: `after` is in neither.
   */
  newer(instance: string, after: string, limit: number): { messages: WebChatMessage[]; more: boolean } | null {
    const window = this.byInstance.get(instance)?.messages ?? [];
    const i = window.findIndex(m => this.keyOf(m) === after);
    if (i >= 0) return { messages: window.slice(i + 1, i + 1 + limit), more: i + 1 + limit < window.length };
    if (!this.archive) return null;
    const arch = this.archive.around(instance, after, 0, limit);
    if (!arch) return null;
    const archived = arch.lines.slice(1).map(l => this.fromArchive(l, instance)).filter((m): m is WebChatMessage => !!m);
    const need = limit - archived.length;
    const fromWindow = arch.newerMore || need <= 0 ? [] : window.slice(0, need);
    return { messages: [...archived, ...fromWindow], more: arch.newerMore || fromWindow.length < window.length };
  }
  /**
   * M-3272: the page around one message (a search or pin jump to one no longer loaded): `key` with up to half of `limit`
   * older and the rest newer, oldest first, from the archive and the window alike. Null: `key` is in neither.
   */
  around(instance: string, key: string, limit: number): { messages: WebChatMessage[]; olderMore: boolean; newerMore: boolean } | null {
    const window = this.byInstance.get(instance)?.messages ?? [];
    const half = Math.max(0, Math.floor((limit - 1) / 2)), rest = Math.max(0, limit - 1 - half);
    const i = window.findIndex(m => this.keyOf(m) === key);
    if (i >= 0) {
      const from = Math.max(0, i - half), to = Math.min(window.length, i + 1 + rest);
      const need = half - (i - from);
      const arch = need > 0 && this.archive ? this.archive.older(instance, null, need) : { lines: [], more: false };
      const archived = arch.lines.map(l => this.fromArchive(l, instance)).filter((m): m is WebChatMessage => !!m);
      return { messages: [...archived, ...window.slice(from, to)], olderMore: from > 0 || (need > 0 ? arch.more : this.archiveHasAny(instance)), newerMore: to < window.length };
    }
    if (!this.archive) return null;
    const arch = this.archive.around(instance, key, half, rest);
    if (!arch) return null;
    const archived = arch.lines.map(l => this.fromArchive(l, instance)).filter((m): m is WebChatMessage => !!m);
    const at = archived.findIndex(m => this.keyOf(m) === key), newerCount = at < 0 ? 0 : archived.length - at - 1;
    const need = rest - newerCount;
    const fromWindow = arch.newerMore || need <= 0 ? [] : window.slice(0, need);
    return { messages: [...archived, ...fromWindow], olderMore: arch.olderMore, newerMore: arch.newerMore || fromWindow.length < window.length };
  }

  /** The SSE cursor for one message: `<boot>-<n>`, n its place in its boot's sequence (id, or seenSeq once later). */
  cursorOf(m: WebChatMessage): string { return `${m.boot}-${this.at(m)}`; }
  /** #1774/#2085: where a row stands in its boot's sequence — its id, or when it was seen later (seenSeq). */
  private at(m: WebChatMessage): number { return Math.max(m.id, m.seenSeq ?? 0); }

  /**
   * The cursor a poll hands out: the newest message its answer accounts for. This process's newest id once it has
   * recorded one. Before that (#1577), the newest retained message in boot order — after a restart, the last restored
   * one: `<boot>-0` would be read back as after(0), which is everything retained, so a polling page was sent the whole
   * restored history every 5 s. Nothing retained at all: `<boot>-0`, as before.
   */
  pollCursor(): string {
    if (this.lastId > 0 || this.restoredBoots.size === 0) return `${this.boot}-${this.lastId}`;
    const rank = this.bootRanks();
    // #2085 review: a restored row made the channel's later counts at its seenSeq — else that row would be sent again.
    const at = (m: WebChatMessage) => Math.max(m.id, m.seenSeq ?? 0);
    let newest: WebChatMessage | null = null;
    for (const slot of this.byInstance.values()) {
      for (const m of slot.messages) {
        if (!newest || rank(m.boot) > rank(newest.boot) || (m.boot === newest.boot && at(m) > at(newest))) newest = m;
      }
    }
    return newest ? `${newest.boot}-${at(newest)}` : `${this.boot}-0`;
  }

  /**
   * What a reconnecting stream with this `Last-Event-ID` should be sent. A cursor of this boot replays what came
   * after it. #1565: a cursor of a restored boot (a page that stayed open across the restart) gets what came after
   * it in that boot and everything of the later boots — never a message it already has. A cursor of a boot this
   * process does not hold gets everything retained (the page keeps one entry per boot+id, so nothing doubles). No
   * cursor, or one that is not ours in shape, gets nothing.
   */
  replayFor(cursor: { boot: string; id: number } | null): WebChatMessage[] {
    if (!cursor) return [];
    if (cursor.boot === this.boot) return this.after(cursor.id);
    const rank = this.bootRanks();
    const at = rank(cursor.boot);
    if (at < 0) return this.collect(() => true);
    return this.collect((m) => { const r = rank(m.boot); return r > at || (r === at && this.at(m) > cursor.id); });
  }
}

/** #1565: a stored file, as read back (served again only if the ledger's checks pass). */
interface RestoredFile { id?: string; path?: string; kind: "photo" | "document"; name: string; size: number; mime: string }

/**
 * #1565: one stored row as a restored message (and its files, to serve again), or null when it is not ours in shape.
 * Only what was said comes back: no buttons, delivery tick or ordinary web delivery id. A strict native turn id is
 * inert history identity and survives. #2305: the instance's reactions (what was answered) survive too. Restored
 * messages keep their original boot/id rather than taking a new cursor in this process.
 * Validated owned failed-delivery descriptors also retain their retry attempt.
 */
/** An anchor id: what a transcript can name a message by (web-…, a platform's digits, a tool result's id). */
const ANCHOR_ID = /^[A-Za-z0-9._:-]{1,80}$/;
/** A Test Room character id, as a scene manifest declares one (scene-actions.ts). */
const CHARACTER_ID = /^[a-z0-9_-]{1,40}$/;

/** Within a boot, where the page shows a row: a compaction line told late right before the row it names, else by id. */
const placeOf = (m: WebChatMessage): number => m.before !== undefined ? m.before - 0.5 : m.id;
/** Whether `a` comes after `b` on the page (same boot): by place, then id (chat-render mergeMessages). */
const sortsAfter = (a: WebChatMessage, b: WebChatMessage): boolean => placeOf(a) > placeOf(b) || (placeOf(a) === placeOf(b) && a.id > b.id);
/** M-4428 PR3: places held for messages being prepared (reserve) that a compaction line may stand before. */
const PENDING_PLACES_MAX = 64;
/** M-4428 PR3: a compaction line's `before` — an earlier id of its own boot (validated wherever a row is read back). */
const lineBefore = (v: unknown, id: number): boolean => typeof v === "number" && Number.isSafeInteger(v) && v > 0 && v < id;

function restoredRow(raw: unknown, instance: string, thisBoot: string): { message: WebChatMessage; files: RestoredFile[]; posts: WebChatPost[]; retiredNativeIds: string[] } | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.boot !== "string" || !/^[0-9a-f]{1,32}$/.test(r.boot) || r.boot === thisBoot) return null;
  if (typeof r.id !== "number" || !Number.isSafeInteger(r.id) || r.id < 1) return null;
  if (r.instance !== instance || typeof r.sender !== "string" || typeof r.text !== "string" || typeof r.ts !== "string") return null;
  // The role as stored — a person's message unless it is one of the three; never upgraded to `agent`.
  const role: WebChatRole = typeof r.role === "string" && ROLES.has(r.role) ? r.role as WebChatRole : "user";
  const message: WebChatMessage = { boot: r.boot, id: r.id, instance, role, sender: r.sender.slice(0, 256), text: r.forward ? r.text.slice(0, WEB_CHAT_FORWARD_TEXT_MAX) : r.retry ? r.text.slice(0, WEB_CHAT_RETRY_TEXT_MAX) : r.text.slice(0, WEB_CHAT_TEXT_MAX), ts: r.ts.slice(0, 64) };
  if (role === "user" && typeof r.from === "string" && FROM.test(r.from)) message.from = r.from;
  if (role === "user" && r.retry && typeof r.retry === "object") {
    const saved = r.retry as Record<string, unknown>, retry = retryInfo(saved.info);
    if (retry?.failedAt && typeof saved.messageId === "string" && (isWebMessageId(saved.messageId) || nativeHistoryMessageId(saved.messageId, role)) && saved.messageId.length <= 64
      && typeof saved.delivery === "string" && ["queued", "processing", "handed", "failed", "cancelled"].includes(saved.delivery)
      && (message.from ? retry.owner === message.from : retry.owner === "web:operator")) {
      message.retry = retry; message.messageId = saved.messageId; message.delivery = saved.delivery as WebDeliveryState;
    }
  }
  const badge = contactBadge(r.contactTicket);
  if (badge) message.contactTicket = badge;
  const provenance=role==="status"?requestProvenanceView(r.requestProvenance):undefined;if(provenance)message.requestProvenance=provenance;
  if(role==="status"&&r.wrap===true)message.wrap=true;
  const previews = role === "agent" ? replyPreviews(r.previews) : null;
  if (previews?.length) message.previews = previews;
  if (!message.retry && nativeHistoryMessageId(r.messageId,role)) message.messageId=r.messageId;
  // A click comes back as its label only (the link to its buttons belonged to the process that ended).
  const click = role === "user" ? webChatClick(r.click) : undefined;
  if (click) message.click = { label: click.label };
  const links = role === "status" ? webTextLinks(r.links, message.text) : undefined;
  if (links) message.links = links;
  const cards = role === "status" ? webCardCodes(r.cards) : undefined;
  if (cards) message.cards = cards;
  const subTopic = role === "status" ? webChatSubTopic(r.subTopic) : undefined;
  if (subTopic) message.subTopic = subTopic;
  // #1920: as recorded — a row from before these were written has neither, so a guest is never shown it.
  if (r.channel === true) message.channel = true;
  if (role === "status" && r.crossInstance === true) message.crossInstance = true;   // M-4432
  const compaction = role === "status" ? webCompactionOf(r.compaction) : null;         // M-4428 PR3
  if (compaction) message.compaction = compaction;
  if (compaction && lineBefore(r.before, r.id)) message.before = r.before as number;
  // #2085 (made the channel's late) and #1774 (recorded late): either way, where it stands in its boot's sequence.
  if (typeof r.seenSeq === "number" && Number.isSafeInteger(r.seenSeq) && r.seenSeq > r.id) message.seenSeq = r.seenSeq;
  if (typeof r.anchor === "string" && ANCHOR_ID.test(r.anchor)) message.anchor = r.anchor;
  if ((role === "user" || role === "agent") && typeof r.character === "string" && CHARACTER_ID.test(r.character)) message.character = r.character;
  const replyTo = role === "user" || role === "agent" ? webChatReplyRefOf(r.replyTo) : undefined;
  if (replyTo) message.replyTo = replyTo;
  const forward = role === "user" ? webChatForward(r.forward, message.text) : undefined;
  if (forward) message.forward = forward;
  if (role === "agent" && r.secretAsk === true) message.secretAsk = true;
  if (role === "user" && isWebSteerState(r.steer)) message.steer = r.steer;
  if (role === "user" && typeof r.sentAt === "string" && r.sentAt.length <= 64 && Number.isFinite(Date.parse(r.sentAt))) message.sentAt = r.sentAt;
  const reactions = webReactionsOf(r.reactions);
  if (reactions) message.reactions = reactions;
  const files = !Array.isArray(r.attachments) ? [] : r.attachments.slice(0, UPLOAD_LIMITS.maxFiles).flatMap((a): RestoredFile[] => {
    if (!a || typeof a !== "object" || Array.isArray(a)) return [];
    const f = a as Record<string, unknown>;
    if (typeof f.name !== "string") return [];
    return [{
      ...(typeof f.id === "string" ? { id: f.id } : {}), ...(typeof f.path === "string" ? { path: f.path } : {}),
      kind: f.kind === "photo" ? "photo" : "document", name: f.name.slice(0, 255),
      size: typeof f.size === "number" && Number.isSafeInteger(f.size) && f.size >= 0 ? f.size : 0, mime: typeof f.mime === "string" ? f.mime.slice(0, 128) : "",
    }];
  });
  const retiredNativeIds = role === "user" && Array.isArray(r.retiredNativeIds)
    ? [...new Set(r.retiredNativeIds.filter((id): id is string => nativeHistoryMessageId(id, "user")))].slice(-10) : [];
  return { message, files, posts: webChatPosts(r.posts), retiredNativeIds };
}

/** A photo's drawn size as the page gets it (both positive integers), or nothing. Measured from the file, never kept. */
function drawnSize(a: { width?: unknown; height?: unknown }): { width?: number; height?: number } {
  const ok = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 1 && v <= 65535;
  return ok(a.width) && ok(a.height) ? { width: a.width, height: a.height } : {};
}

/** `Last-Event-ID` as `<boot>-<id>`, or null when absent or not that shape. */
/**
 * M-2260 (the user, hmsg-16c13410): a page left open for half a day caught up by reading every message it missed in ONE
 * /ui/poll answer — up to replayMax across every agent, megabytes of replies — which a slow link (WSL's relay, a tunnel)
 * could not bring within the page's poll limit; the answer was dropped and asked for again from the same cursor, so the
 * chat stayed where it was ("Loading what is open now…") while F5 showed the newest at once. A catch-up now carries
 * only the newest messages within this budget (at least one), and says when it left older ones out (`truncated`): the
 * page then reads its chats' newest history as a reload would. A quiet page's empty cursor (#1577's "fresh" read: all
 * that is retained) is bounded the same way.
 */
export const CATCH_UP_MAX = { messages: 100, bytes: 128 * 1024 } as const;
export function catchUpWindow<T>(messages: readonly T[], max: { messages: number; bytes: number } = CATCH_UP_MAX): { messages: T[]; truncated: boolean } {
  let bytes = 0, from = messages.length;
  while (from > 0 && messages.length - from < max.messages) {
    const size = Buffer.byteLength(JSON.stringify(messages[from - 1]));
    if (from < messages.length && bytes + size > max.bytes) break;
    bytes += size; from--;
  }
  return from === 0 ? { messages: [...messages], truncated: false } : { messages: messages.slice(from), truncated: true };
}

/**
 * S-354 (S-344 F5): a poll's ticks within the same budget as its messages — the newest of each list, a third of the bytes
 * each (at least one entry). `truncated` when older ones were left out: the page then reads its chats' newest history,
 * which carries their current state, as a reload would.
 */
export function tickWindow<T extends Record<string, readonly unknown[]>>(ticks: T, bytes: number = CATCH_UP_MAX.bytes): { ticks: T; truncated: boolean } {
  const keys = Object.keys(ticks), share = Math.floor(bytes / Math.max(1, keys.length));
  let truncated = false;
  const out: Record<string, unknown[]> = {};
  for (const key of keys) { const w = catchUpWindow(ticks[key]!, { messages: Number.MAX_SAFE_INTEGER, bytes: share }); out[key] = w.messages; truncated ||= w.truncated; }
  return { ticks: out as unknown as T, truncated };
}

export function parseLastEventId(header: string | string[] | undefined): { boot: string; id: number } | null {
  const raw = (Array.isArray(header) ? header[0] : header)?.trim();
  const m = raw === undefined ? null : /^([0-9a-f]{1,32})-(\d{1,15})$/.exec(raw);
  return m ? { boot: m[1]!, id: Number(m[2]) } : null;
}
