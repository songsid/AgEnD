import {
  SECRET_ASK_BUTTON_PREFIX,
  SECRET_CANCEL_CALLBACK_PREFIX,
  promptCallbackPattern,
} from "../../prompts/registry.js";
import { nativeHumanOrigin } from "../../human-delivery-receipts.js";
import type { ForwardedMessage } from "../../forwarded-message.js";
import { EventEmitter } from "node:events";
import { inboxTempName } from "../inbox-temp-name.js";
import { Agent as HttpAgent } from "node:http";
import { Agent as HttpsAgent } from "node:https";
import { createReadStream, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { join, extname, basename } from "node:path";
import { OrderedAtomicFileWriter, persistenceWithin } from "../../atomic-write-async.js";
import { Bot, GrammyError, HttpError, InputFile } from "grammy";
import type { Context, InlineKeyboard as InlineKeyboardType } from "grammy";
import { InlineKeyboard } from "grammy";
import { stripPlaceRefs, type TextLink } from "../../topic-link.js";
import type { ChannelAdapter, SendOpts, SentMessage, Choice, AlertData, TopicPresence, TopicProbePolicy, StickerInfo, StickerList, StickerPreview, StickerTarget, ReplyButtonsOutcome } from "../types.js";
import { downloadStickerImage } from "../sticker-download.js";
import { isTelegramParseRefusal, markdownToTelegramHtml } from "../telegram-markdown.js";
import type { AccessManager } from "../access-manager.js";
import { MessageQueue } from "../message-queue.js";
import { t } from "../../locale.js";
import { alertPreview, TELEGRAM_MAX_LENGTH } from "../alert-preview.js";
import { promptReason } from "../../prompts/reasons.js";
import { isTelegramEditNotModified, ReplyTargetGoneError, StrictReplyRefusedError } from "../message-edit-errors.js";
import { POLL_STATUS_CALLBACK, pollRemaining, type PollRender } from "../../reply-polls.js";
import { replyButtonStatus } from "../reply-button-status.js";
export { REPLY_BUTTONS_CLOSED } from "../reply-button-status.js";

const IMAGE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp"]);
const TELEGRAM_NETWORK_RETRY_MS = 250;
/** A topology probe message is harmless to resend, so it may retry where sendMessage cannot. */
export const TELEGRAM_PROBE_RETRY_MS = 1_000;
const TELEGRAM_LONG_POLL_TIMEOUT_SECONDS = 20;
const HTTP_AGENT_RESET_COOLDOWN_MS = 30_000;
const DEFINITELY_PRE_DELIVERY_CODES = new Set([
  "ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH",
]);

function isConnectTimeout(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const meta = err as { code?: unknown; syscall?: unknown; message?: unknown };
  if (meta.code !== "ETIMEDOUT") return false;
  // node-fetch v2 copies errno/code but drops syscall from its FetchError.
  // Its message preserves the original `reason: connect ETIMEDOUT ...` text.
  return meta.syscall === "connect"
    || (typeof meta.message === "string" && /reason:\s*connect ETIMEDOUT\b/i.test(meta.message));
}

/**
 * Update types this adapter subscribes to.
 *
 * `message_reaction` is NOT in Telegram's default set, so it only arrives when
 * allowed_updates is passed explicitly — and passing it freezes the set, so
 * everything the adapter handles has to be listed. Keep in sync with the
 * `bot.on(...)` handlers.
 *
 * Note: Telegram only delivers `message_reaction` when the bot is an administrator
 * in the chat. A non-admin bot simply receives nothing, with no error.
 */
export const TELEGRAM_ALLOWED_UPDATES = [
  "message",
  "edited_message",
  "callback_query",
  "message_reaction",
] as const;

/**
 * Pending Telegram updates older than this are filed as a Needs-you item
 * ("missed while AgEnD was offline") and never auto-injected into an agent.
 * Telegram itself keeps the getUpdates queue for about 24 hours.
 */
export const TELEGRAM_PENDING_LIVE_MAX_MS = 2 * 60 * 60 * 1000;

/**
 * Telegram may pick a new random `update_id` after about a week with no
 * updates (Bot API). A floor older than this is ignored so inbound is not
 * dropped forever.
 */
export const TELEGRAM_UPDATE_ID_FLOOR_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** Telegram's default getUpdates page size; a shorter page means the queue drained. */
export const TELEGRAM_GETUPDATES_LIMIT = 100;

/** Crash-safe last processed `update_id` for this adapter (inside inboxDir; prune skips it). */
export function telegramLastUpdateIdPath(inboxDir: string, adapterId: string): string {
  const safe = adapterId.replace(/[^A-Za-z0-9._-]+/g, "_") || "adapter";
  return join(inboxDir, `telegram-${safe}-last-update-id`);
}

/** An inbound Telegram update that was too old to inject; Needs you lists it. */
export interface MissedOfflineInbound {
  source: "telegram";
  adapterId: string;
  updateId: number;
  chatId: string;
  threadId?: string;
  messageId: string;
  userId: string;
  username: string;
  preview: string;
  timestamp: Date;
  chatTitle?: string;
  /** The whole message names this bot (`@username`, any case) — the live ClassicBot group trigger; the preview is cut. */
  mentionsBot?: boolean;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function telegramUpdateAgeMs(
  update: { message?: { date?: number }; callback_query?: { message?: { date?: number } } },
  now: number,
): number | null {
  const date = update.message?.date ?? update.callback_query?.message?.date;
  if (typeof date !== "number" || !Number.isFinite(date)) return null;
  return now - date * 1000;
}

/** Remove Bot API credentials from nested node-fetch errors before logging. */
export function redactTelegramSecrets(value: string, botToken = ""): string {
  let redacted = value.replace(/\/bot[^/\s]+(?=\/)/gi, "/bot[REDACTED]");
  if (botToken) redacted = redacted.split(botToken).join("[REDACTED]");
  return redacted;
}

function underlyingTelegramNetworkError(err: unknown): unknown {
  const direct = err instanceof HttpError ? err.error : err;
  if (direct instanceof Error && "cause" in direct && direct.cause != null) return direct.cause;
  return direct;
}

/** GrammY intentionally hides the token-bearing URL, but also hides errno. */
export function telegramNetworkErrorDetails(err: unknown, botToken = ""): string {
  const inner = underlyingTelegramNetworkError(err);
  if (!(inner instanceof Error)) return redactTelegramSecrets(String(inner), botToken);
  if (inner instanceof AggregateError) {
    const causes = inner.errors.map((cause: unknown) => {
      if (!(cause instanceof Error)) return String(cause);
      const meta = cause as Error & { code?: unknown; errno?: unknown; syscall?: unknown };
      return [meta.code, meta.errno, meta.syscall, cause.message]
        .filter(value => value != null && value !== "")
        .map(String)
        .join("; ");
    }).filter(Boolean);
    return redactTelegramSecrets(
      causes.length > 0 ? causes.join(" | ") : (err instanceof Error ? err.message : "AggregateError"),
      botToken,
    );
  }
  const meta = inner as Error & { code?: unknown; errno?: unknown; syscall?: unknown; type?: unknown };
  const fields = [meta.code, meta.errno, meta.syscall, meta.type]
    .filter(value => value != null && value !== "")
    .map(String);
  const message = redactTelegramSecrets(
    inner.message || (err instanceof Error ? err.message : String(err)),
    botToken,
  );
  return [...new Set([...fields, message].filter(Boolean))].join("; ") || "unknown network error";
}

function isDefinitelyPreDeliveryNetworkError(err: unknown): boolean {
  const inner = underlyingTelegramNetworkError(err) as { code?: unknown; syscall?: unknown } | null;
  if (inner instanceof AggregateError) return true;
  return (typeof inner?.code === "string" && DEFINITELY_PRE_DELIVERY_CODES.has(inner.code))
    || isConnectTimeout(inner);
}

class TelegramTransportError extends Error {
  readonly deliveryPhase: "connect" | "unknown";
  readonly code?: string;

  constructor(message: string, phase: "connect" | "unknown", source: unknown) {
    super(message);
    this.name = "TelegramTransportError";
    this.deliveryPhase = phase;
    const inner = underlyingTelegramNetworkError(source) as { code?: unknown } | null;
    if (typeof inner?.code === "string") this.code = inner.code;
  }
}

/**
 * Turn a failed topology probe into the tri-state contract.
 *
 * `missing` needs Telegram's own words (a GrammyError whose description says
 * thread not found / TOPIC_ID_INVALID). Every other error type is `unknown` no
 * matter what its text says, split by what failed so the fleet's debug log
 * can tell a flaky socket from a Telegram-side rejection:
 *  - transport-failed: the request never got a Telegram answer (HttpError, or
 *    the recovery layer's TelegramTransportError). Safe to retry for a probe.
 *  - provider-unavailable: Telegram answered 429 or 5xx.
 *  - provider-rejected: Telegram answered with any other error.
 */
export function classifyTelegramProbeError(err: unknown, botToken = ""): TopicPresence {
  if (err instanceof TelegramTransportError || err instanceof HttpError) {
    // No Telegram answer at all. Whatever the message text says, a transport
    // error can never prove the topic is gone.
    return { status: "unknown", reason: "transport-failed", detail: telegramNetworkErrorDetails(err, botToken) };
  }
  if (err instanceof GrammyError) {
    // Only Telegram's own description is destructive-grade evidence.
    if (err.description.includes("thread not found") || err.description.includes("TOPIC_ID_INVALID")) {
      return { status: "missing", evidence: "telegram-topic-not-found" };
    }
    const code = err.error_code;
    const reason = code === 429 || code >= 500 ? "provider-unavailable" : "provider-rejected";
    return { status: "unknown", reason, detail: redactTelegramSecrets(`${code} ${err.description}`, botToken) };
  }
  return { status: "unknown", reason: "provider-probe-failed", detail: redactTelegramSecrets(errorMessage(err), botToken) };
}

/**
 * A Telegram API 400/404 is an explicit server-side rejection, so the request
 * was not delivered and a compatibility fallback is safe. Network errors,
 * timeouts, and 5xx responses have an unknown delivery outcome and must never
 * trigger a second send.
 */
function isDefiniteTelegramRejection(err: unknown): boolean {
  if (!(err instanceof GrammyError)) return false;
  return err.error_code === 400 || err.error_code === 404;
}

/** Convert a threadId string to a Telegram message_thread_id number.
 * Returns undefined for null/undefined or for the General topic (id=1),
 * which must not receive message_thread_id in Telegram API calls. */
export function toThreadId(threadId: string | null | undefined): number | undefined {
  if (threadId == null || threadId === "1") return undefined;
  return Number(threadId);
}

/**
 * #1990: `SendOpts.textLinks` as Telegram `text_link` entities, for a plain-text send (no parse mode) — undefined when
 * there are none, the text is HTML/markdown, or a link does not lie inside the text.
 */
function plainTextLinks(text: string, opts?: SendOpts): Array<{ type: "text_link"; offset: number; length: number; url: string }> | undefined {
  if (!opts?.textLinks?.length || (opts.format !== undefined && opts.format !== "text")) return undefined;
  const fits = (l: TextLink) => Number.isInteger(l.offset) && Number.isInteger(l.length) && l.offset >= 0 && l.length > 0 && l.offset + l.length <= text.length && /^https:\/\/\S+$/.test(l.url);
  if (!opts.textLinks.every(fits)) return undefined;
  return opts.textLinks.map(l => ({ type: "text_link" as const, offset: l.offset, length: l.length, url: l.url }));
}

function threadOptions(threadId: string | null | undefined): { message_thread_id?: number } {
  const id = toThreadId(threadId);
  return id === undefined ? {} : { message_thread_id: id };
}

/**
 * #2281: `SendOpts.replyTo` as a native Telegram reply (`reply_parameters`), for a message's first part only. A message
 * id that is not Telegram's (digits) is no reply. `allow_sending_without_reply`: the message is still sent, unthreaded,
 * when the one it replies to has been deleted.
 */
function replyOptions(replyTo: string | undefined, strict = false): { reply_parameters?: { message_id: number; allow_sending_without_reply: boolean } } {
  // M-4120: a strict reply (SendOpts.replyStrict) is refused when its message is gone, so the caller learns it.
  return replyTo && /^\d{1,15}$/.test(replyTo) ? { reply_parameters: { message_id: Number(replyTo), allow_sending_without_reply: !strict } } : {};
}
/**
 * #2281: Telegram refused the send over the message it replies to (a 400 naming that message — "message to be replied
 * not found", REPLY_MESSAGE_ID_INVALID …): nothing was sent, so the plain send is safe. A refused reply markup (a
 * keyboard) is not one: the plain send would be refused the same way.
 */
function isReplyRefusal(err: unknown): boolean {
  return err instanceof GrammyError && err.error_code === 400 && /message to be replied|replied message|reply_message|reply_parameters|reply_to_message/i.test(err.description ?? "");
}

/** Extract plain text from Rich Message blocks (Bot API 10.1) */
/** How Telegram marks a forward: `forward_origin`, or the older fields a Bot API server before 7.0 (behind telegram_api_root) still sends. */
interface TelegramForward {
  forward_origin?: unknown; forward_date?: number; forward_from?: { first_name?: string; last_name?: string; username?: string };
  forward_sender_name?: string; forward_from_chat?: { title?: string; type?: string }; forward_signature?: string;
}
const isForward = (msg: object): boolean => (msg as TelegramForward).forward_origin != null || (msg as TelegramForward).forward_date != null;

/**
 * M-5992: a message Telegram marks as forwarded, with the words it carries. Telegram sends a forward without anything typed
 * beside it: a comment is a message of its own. Undefined: not a forward.
 */
function forwardedOf(msg: object, text: string): ForwardedMessage[] | undefined {
  if (!isForward(msg)) return undefined;
  const m = msg as TelegramForward, place = m.forward_from_chat;
  const o = (m.forward_origin ?? { type: m.forward_from ? "user" : place ? place.type === "channel" ? "channel" : "chat" : "hidden_user", date: m.forward_date,
    sender_user: m.forward_from, sender_user_name: m.forward_sender_name, sender_chat: place, chat: place, author_signature: m.forward_signature }) as { type?: string; date?: number;
    sender_user?: { first_name?: string; last_name?: string; username?: string }; sender_user_name?: string; sender_chat?: { title?: string }; chat?: { title?: string }; author_signature?: string };
  const user = o.sender_user, name = [user?.first_name, user?.last_name].filter(Boolean).join(" ");
  const from = o.type === "user" ? (name && user?.username ? `${name} (${user.username})` : name || user?.username)
    : o.type === "hidden_user" ? o.sender_user_name : o.author_signature ?? o.sender_chat?.title ?? o.chat?.title;
  const chat = o.type === "channel" ? o.chat?.title : o.type === "chat" ? o.sender_chat?.title : undefined;
  return [{ text, ...(from ? { from } : {}), ...(chat ? { chat } : {}), ...(typeof o.date === "number" && o.date > 0 ? { sentAt: new Date(o.date * 1000) } : {}) }];
}

function extractRichText(blocks: unknown[]): string {
  if (!Array.isArray(blocks)) return "";
  const parts: string[] = [];
  for (const block of blocks) {
    if (!block || typeof block !== "object") continue;
    const b = block as Record<string, unknown>;
    if ((b.type === "paragraph" || b.type === "heading") && Array.isArray(b.text)) {
      parts.push((b.text as unknown[]).map(node =>
        typeof node === "string" ? node : (node && typeof node === "object" && "text" in node) ? (node as any).text : ""
      ).join(""));
    } else if (b.type === "pre" && Array.isArray(b.text)) {
      parts.push((b.text as unknown[]).map(node =>
        typeof node === "string" ? node : (node && typeof node === "object" && "text" in node) ? (node as any).text : ""
      ).join(""));
    } else if (b.type === "table" && Array.isArray(b.cells)) {
      for (const row of b.cells as unknown[][]) {
        parts.push(Array.isArray(row) ? row.map((cell: any) => cell?.text ?? "").join(" | ") : "");
      }
    }
  }
  return parts.join("\n");
}

export interface TelegramAdapterOptions {
  id: string;
  botToken: string;
  accessManager: AccessManager;
  inboxDir: string;
  /** Override Telegram Bot API root URL (for mock server in E2E tests). */
  apiRoot?: string;
  /**
   * "on-demand" (default): no periodic existence probe; a topic is checked
   * only after a real delivery reports it missing. "periodic": opt back into
   * the fleet's 5-minute send+delete scan (channels[].options.topic_probe).
   */
  topicProbe?: TopicProbePolicy;
}

/** Telegram's own words for a forum topic that no longer exists. */
const TELEGRAM_TOPIC_GONE = /message thread not found|TOPIC_ID_INVALID/;
/** Send methods that address a forum topic and can therefore report it gone. */
const TELEGRAM_TOPIC_ADDRESSED_METHODS = new Set([
  "sendMessage", "sendPhoto", "sendDocument", "sendVideo", "sendAudio", "sendVoice",
  "sendAnimation", "sendMediaGroup", "sendSticker", "sendChatAction", "copyMessage", "forwardMessage",
]);
/** One hint per topic per window; an outage can fail many deliveries to the same dead topic. */
export const TELEGRAM_TOPIC_GONE_HINT_DEBOUNCE_MS = 60_000;

// #2490: the allowlist lives in its own dependency-free module (the start-failure chat notice reads it too).
export { validateTelegramApiRoot } from "../../telegram-api-root.js";
import { validateTelegramApiRoot } from "../../telegram-api-root.js";

/** How long a button click may wait for the fleet's answer before the spinner is cleared anyway. */
const CALLBACK_ANSWER_FALLBACK_MS = 5_000;
// Keep handling pre-upgrade starts and cancellations without arming DM capture.
export const TELEGRAM_SECRET_START = promptCallbackPattern(SECRET_ASK_BUTTON_PREFIX, /([0-9a-f]{32})$/);
export const TELEGRAM_SECRET_CANCEL = promptCallbackPattern(SECRET_CANCEL_CALLBACK_PREFIX, /([0-9a-f]{32})$/);
const TELEGRAM_SECRET_DEEP_LINK = /^\/start(?:@\w+)?\s+sr_([0-9a-f]{32})\s*$/;
// #5582: one-time guest invite deep link (`https://t.me/<bot>?start=gi_<32 hex>`). Captures any `gi_<payload>` in a
// private chat so even mistyped/truncated links are handled safely without leaking tokens or spawning ClassicBot /start.
const TELEGRAM_GUEST_INVITE_DEEP_LINK = /^\/start(?:@(\w+))?\s+gi_(\S+)\s*$/;

export class TelegramAdapter extends EventEmitter implements ChannelAdapter {
  readonly type = "telegram";
  readonly topology = "topics" as const;
  readonly id: string;

  private bot: Bot;
  private accessManager: AccessManager;
  private inboxDir: string;
  private apiRoot: string;
  private queue: MessageQueue;
  private readonly botToken: string;
  private httpAgent = new HttpAgent({ keepAlive: true, maxFreeSockets: 4, timeout: 30_000 });
  private httpsAgent = new HttpsAgent({ keepAlive: true, maxFreeSockets: 4, timeout: 30_000 });
  private httpAgentGeneration = 0;
  private lastHttpAgentResetAt = Number.NEGATIVE_INFINITY;
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;

  private readonly topicProbe: TopicProbePolicy;
  /** Topics the probe itself is addressing right now — their failures are results, not hints. */
  private readonly probingThreads = new Set<string>();
  private readonly topicGoneHintAt = new Map<string, number>();
  /** Last processed `update_id`; 0 means no floor. Telegram ids are usually monotonic. */
  private lastUpdateId = 0;
  private floorBotId: number | undefined;
  private floorRecordedAt = 0;
  /** False until a getUpdates page shorter than TELEGRAM_GETUPDATES_LIMIT (the queue drained). */
  private backlogDrained = false;
  private readonly backlogUpdateIds = new Set<number>();
  private persistFloorTimer: ReturnType<typeof setImmediate> | undefined;
  private floorWriter: OrderedAtomicFileWriter | undefined;

  constructor(opts: TelegramAdapterOptions) {
    super();
    this.id = opts.id;
    this.botToken = opts.botToken;
    this.topicProbe = opts.topicProbe ?? "on-demand";
    this.accessManager = opts.accessManager;
    this.inboxDir = opts.inboxDir;
    if (opts.apiRoot) validateTelegramApiRoot(opts.apiRoot);
    this.apiRoot = (opts.apiRoot ?? "https://api.telegram.org").replace(/\/+$/, "");

    mkdirSync(this.inboxDir, { recursive: true, mode: 0o700 });

    this.bot = new Bot(opts.botToken, {
      client: {
        ...(opts.apiRoot ? { apiRoot: opts.apiRoot } : {}),
        // grammY otherwise shares one module-global keep-alive agent across all
        // Telegram adapters. Use a replaceable per-adapter pool so one poisoned
        // socket/persona cannot stay broken until the whole fleet restarts.
        baseFetchConfig: {
          agent: ((url: URL) => url.protocol === "http:" ? this.httpAgent : this.httpsAgent) as never,
          timeout: 30_000,
        },
        timeoutSeconds: 30,
      },
    });
    this.installNetworkRecovery();
    this.installTopicGoneHints();

    // Build MessageQueue backed by this bot
    this.queue = new MessageQueue({
      send: async (chatId, threadId, text) => {
        const msg = await this.bot.api.sendMessage(Number(chatId), text, {
          ...threadOptions(threadId),
        });
        return { messageId: String(msg.message_id) };
      },
      edit: async (chatId, messageId, text) => {
        await this.editText(Number(chatId), Number(messageId), text);
      },
      sendFile: async (chatId, threadId, filePath) => {
        const ext = extname(filePath).toLowerCase();
        const filename = basename(filePath);
        if (IMAGE_EXTENSIONS.has(ext)) {
          const msg = await this.bot.api.sendPhoto(
            Number(chatId),
            new InputFile(createReadStream(filePath), filename),
            threadOptions(threadId),
          );
          return { messageId: String(msg.message_id) };
        } else {
          const msg = await this.bot.api.sendDocument(
            Number(chatId),
            new InputFile(createReadStream(filePath), filename),
            threadOptions(threadId),
          );
          return { messageId: String(msg.message_id) };
        }
      },
    });

    this.loadFloor();
    this._registerHandlers();
  }

  /**
   * Rotate grammY/node-fetch's keep-alive pool after a transport failure.
   *
   * A sendMessage failure has an unknown delivery outcome, so retrying every
   * ECONNRESET would create duplicate user messages. Retry exactly once only
   * for failures that occurred before a connection could be established; all
   * other failures reset the pool so the next call uses fresh sockets and are
   * returned with their real errno for an informed retry decision.
   */
  private installNetworkRecovery(): void {
    // A few adapter unit tests replace grammY with a minimal API mock that has
    // no transformer configuration surface. Real grammY clients always do.
    if (!this.bot.api.config?.use) return;
    this.bot.api.config.use(async (prev, method, payload, signal) => {
      // grammY.stop sends a final offset ACK, and an already-fetched batch can finish later.
      // Once fenced, neither path may confirm or admit updates for the stopping fleet.
      if (method === "getUpdates" && this.stopped) return { ok: true, result: [] } as never;
      const requestGeneration = this.httpAgentGeneration;
      try {
        const result = await prev(method, payload, signal);
        if (method === "getUpdates" && this.stopped) return { ok: true, result: [] } as never;
        this.noteGetUpdatesBacklog(method, result);
        return result;
      } catch (err) {
        if (method === "getUpdates" && this.stopped) return { ok: true, result: [] } as never;
        if (!(err instanceof HttpError)) throw err;
        const firstDetail = telegramNetworkErrorDetails(err, this.botToken);
        const reset = this.resetHttpAgent(requestGeneration);
        console.warn(
          `[telegram] ${method} transport failed; HTTP pool ${reset ? "reset" : "reset suppressed by cooldown"}: ${firstDetail}`,
        );

        if (isDefinitelyPreDeliveryNetworkError(err) && !signal?.aborted) {
          await new Promise(resolve => setTimeout(resolve, TELEGRAM_NETWORK_RETRY_MS));
          if (method === "getUpdates" && this.stopped) return { ok: true, result: [] } as never;
          const retryGeneration = this.httpAgentGeneration;
          try {
            return await prev(method, payload, signal);
          } catch (retryErr) {
            if (retryErr instanceof HttpError) {
              const retryDetail = telegramNetworkErrorDetails(retryErr, this.botToken);
              this.resetHttpAgent(retryGeneration);
              throw new TelegramTransportError(
                t("delivery.telegram_retry_failed", method, retryDetail),
                isDefinitelyPreDeliveryNetworkError(retryErr) ? "connect" : "unknown",
                retryErr,
              );
            }
            throw retryErr;
          }
        }
        const retryGuidance = /^(?:sendMessage|sendPhoto|sendDocument|sendVideo|sendAudio|sendMediaGroup)$/.test(method)
          ? t("delivery.telegram_unknown")
          : "";
        throw new TelegramTransportError(
          t("delivery.telegram_transport_failed", method, firstDetail, retryGuidance),
          "unknown",
          err,
        );
      }
    });
  }

  private resetHttpAgent(expectedGeneration: number): boolean {
    // Several requests can fail on the same poisoned pool at once. Only the
    // first rotates it; late errors from that generation must not destroy the
    // fresh pool that other requests are already using.
    if (expectedGeneration !== this.httpAgentGeneration) return false;
    const now = Date.now();
    if (now - this.lastHttpAgentResetAt < HTTP_AGENT_RESET_COOLDOWN_MS) return false;
    this.lastHttpAgentResetAt = now;
    this.httpAgentGeneration++;
    if (this.apiRoot.startsWith("http:")) {
      const old = this.httpAgent;
      this.httpAgent = new HttpAgent({ keepAlive: true, maxFreeSockets: 4, timeout: 30_000 });
      old.destroy();
    } else {
      const old = this.httpsAgent;
      this.httpsAgent = new HttpsAgent({ keepAlive: true, maxFreeSockets: 4, timeout: 30_000 });
      old.destroy();
    }
    return true;
  }

  // Legacy deep links and current fallback buttons can only ask for dashboard instructions.
  private emitSecretStart(id: string, userId: string, notice: (text: string) => void): void {
    if (!this.emit("secret_request_click", { id, userId, notice })) notice(t("secret.ask_gone"));
  }
  private takeSecretUpdate(m: { from?: { id?: number }; chat?: { id?: number; type?: string }; message_id?: number; text?: string }): boolean {
    const from = m.from?.id;
    if (from == null || m.chat?.type !== "private" || m.chat.id !== from) return false;
    const userId = String(from);
    const text = typeof m.text === "string" ? m.text : undefined;
    const start = text !== undefined ? TELEGRAM_SECRET_DEEP_LINK.exec(text) : null;
    if (start) {
      if (isForward(m)) return true;   // M-5992: a forward runs nothing; the link still goes no further (log, agent)
      this.emitSecretStart(start[1]!, userId, notice => { void this.bot.api.sendMessage(from, notice).catch(() => {}); });
      return true;
    }
    return false;
  }
  /** #5582: consume `/start gi_<token>` in a private chat before any raw-text logging or ClassicBot /start handling. */
  private takeGuestInviteUpdate(m: { from?: { id?: number; is_bot?: boolean; username?: string; first_name?: string; last_name?: string }; chat?: { id?: number; type?: string }; text?: string }): boolean {
    const from = m.from?.id;
    if (from == null || m.from?.is_bot === true || m.chat?.type !== "private" || m.chat.id !== from) return false;
    const text = typeof m.text === "string" ? m.text : undefined;
    const match = text !== undefined ? TELEGRAM_GUEST_INVITE_DEEP_LINK.exec(text) : null;
    if (!match) return false;
    const mention = match[1];
    const botUsername = this.bot.botInfo?.username;
    if (isForward(m)) return true;   // M-5992: a forwarded invite redeems nothing, whichever bot it names; its token goes no further
    if (mention && botUsername && mention.toLowerCase() !== botUsername.toLowerCase()) return false;
    const token = match[2]!;
    const userId = String(from);
    const username = typeof m.from?.username === "string" ? m.from.username : null;
    const displayName = [m.from?.first_name, m.from?.last_name].filter((s): s is string => typeof s === "string" && s.trim().length > 0).join(" ").trim() || username || userId;
    const reply = (notice: string) => { void this.bot.api.sendMessage(from, notice).catch(() => {}); };
    if (!this.emit("guest_invite_start", { token, userId, username, displayName, reply })) {
      reply(t("web.guest_invite_invalid"));
    }
    return true;
  }
  private takeSecretCallback(ctx: Context): boolean {
    const q = ctx.callbackQuery;
    const data = q?.data ?? "";
    const start = TELEGRAM_SECRET_START.exec(data), cancel = start ? null : TELEGRAM_SECRET_CANCEL.exec(data);
    if (!q || (!start && !cancel)) return false;
    const userId = String(q.from.id);
    let answered = false;
    const ack = (notice?: string) => { if (answered) return; answered = true; ctx.answerCallbackQuery(notice ? { text: notice } : undefined).catch(() => {}); };
    if (start) { this.emitSecretStart(start[1]!, userId, ack); return true; }
    ack();
    return true;
  }

  private _registerHandlers(): void {
    // Dedup, own-message skip, and the downtime age cap run before any handler.
    // Record the update_id before acting so a crash mid-batch cannot inject twice.
    this.bot.use(async (ctx, next) => {
      if (this.stopped) return; // Before the durable floor as well as handler dispatch.
      const update = ctx.update as {
        update_id?: number;
        message?: Record<string, unknown> & { from?: { id?: number; is_bot?: boolean; username?: string; first_name?: string }; chat?: { id?: number; title?: string }; date?: number; message_id?: number; message_thread_id?: number; text?: string; caption?: string };
        callback_query?: { message?: { date?: number } };
      };
      const updateId = update.update_id;
      this.discardFloorIfStale(Date.now());
      if (typeof updateId === "number") {
        if (this.lastUpdateId > 0 && updateId <= this.lastUpdateId) return;
        this.lastUpdateId = updateId;
        this.floorRecordedAt = Date.now();
        if (this.bot.botInfo?.id != null) this.floorBotId = this.bot.botInfo.id;
        this.schedulePersistFloor();
      }
      const message = update.message;
      const sender = message?.from?.id;
      if (sender != null && sender === this.bot.botInfo?.id) return;
      if (message && this.takeSecretUpdate(message)) return;
      if (message && this.takeGuestInviteUpdate(message)) return;

      // Age cap / stale callbacks apply to the downtime queue (pages until a short getUpdates).
      const isBacklog = typeof updateId === "number" && this.backlogUpdateIds.has(updateId);
      if (isBacklog) {
        if (update.callback_query) {
          // The card's date is not the click's; queued callbacks are stale by being in the backlog.
          ctx.answerCallbackQuery({ text: promptReason("queued-offline") }).catch(() => {});
          return;
        }
        const ageMs = telegramUpdateAgeMs(update, Date.now());
        if (ageMs != null && ageMs > TELEGRAM_PENDING_LIVE_MAX_MS
          && message && !this._isServiceMessage(message as unknown as NonNullable<Context["message"]>)) {
          this.emitMissedOffline(updateId ?? 0, message);
          return;
        }
      }
      return next();
    });
    // Middleware: catch Rich Message updates that grammy doesn't route to bot.on("message")
    this.bot.use(async (ctx, next) => {
      const rawMsg = (ctx.update as any)?.message;
      if (rawMsg?.rich_message && !rawMsg.text) {
        // grammy doesn't fire bot.on("message") for rich-only messages — handle manually
        const msg = rawMsg;
        const userId = msg.from?.id;
        if (!userId) return next();

        const chatId = String(msg.chat.id);
        const threadId = msg.message_thread_id != null ? String(msg.message_thread_id) : undefined;
        const messageId = String(msg.message_id);
        const username = msg.from?.username ?? msg.from?.first_name ?? String(userId);
        const words = extractRichText(msg.rich_message.blocks ?? []), forwarded = forwardedOf(msg, words), text = forwarded ? "" : words;

        this.emit("message", {
          source: "telegram",
          adapterId: this.id,
          chatId,
          threadId,
          messageId,
          userId: String(userId),
          username,
          text,
          timestamp: new Date(msg.date * 1000),
          isBotMessage: msg.from?.is_bot ?? false,
          humanOriginalBody: text,
          ...(forwarded ? { forwarded } : {}),
          humanOrigin: nativeHumanOrigin("telegram", this.id, String(userId), msg.from?.username, msg.from?.is_bot, messageId, undefined, {kind:msg.chat.type==="private"?"user":"group",id:msg.chat.type==="private"?String(userId):String(msg.chat.id),roomId:String(msg.chat.id)}),
        });
        return; // Don't call next — we handled it
      }
      return next();
    });

    this.bot.on("message", async (ctx: Context) => {
      const msg = ctx.message;
      if (!msg) return;

      const userId = msg.from?.id;
      if (userId == null) return;

      // Access control
      if (!this.accessManager.isAllowed(userId)) {
        // Allow messages from non-primary chats through for classic mode
        // (classic mode has its own access control in fleet-manager)
        const chatId = String(msg.chat.id);
        if (this.lastChatId && chatId === this.lastChatId) {
          return;
        }
        // Non-primary chat: let it through to fleet-manager for classic routing
      }

      // Skip service messages (topic rename, pin, member join/leave, etc.)
      if (this._isServiceMessage(msg)) return;

      const chatId = String(msg.chat.id);
      const threadId = msg.message_thread_id != null
        ? String(msg.message_thread_id)
        : undefined;
      const messageId = String(msg.message_id);
      const username = msg.from?.username ?? msg.from?.first_name ?? String(userId);
      let text = msg.text ?? msg.caption ?? "";
      if (!text && (msg as any).rich_message?.blocks) {
        text = extractRichText((msg as any).rich_message.blocks);
      }
      // A Telegram sticker is conversational content, not a downloadable photo.
      // Preserve its intended emoji (or a neutral marker) and keep it out of the
      // attachment pipeline so it is neither downloaded nor auto-reacted to.
      if (!text && msg.sticker) text = msg.sticker.emoji?.trim() || "[Sticker]";
      const forwarded = forwardedOf(msg, text);
      if (forwarded) text = "";   // its words are not the sender's
      // Collect attachments
      const attachments = this._extractAttachments(msg);

      const replyToText = msg.reply_to_message?.text ?? msg.reply_to_message?.caption;

      this.emit("message", {
        source: "telegram",
        adapterId: this.id,
        chatId,
        threadId,
        messageId,
        userId: String(userId),
        username,
        text,
        timestamp: new Date(msg.date * 1000),
        isBotMessage: msg.from?.is_bot ?? false,
        humanOriginalBody: text,
        ...(forwarded ? { forwarded } : {}),
        humanOrigin: nativeHumanOrigin("telegram", this.id, String(userId), msg.from?.username, msg.from?.is_bot, messageId, undefined, {kind:msg.chat.type==="private"?"user":"group",id:msg.chat.type==="private"?String(userId):String(msg.chat.id),roomId:String(msg.chat.id)}),
        attachments: attachments.length > 0 ? attachments : undefined,
        replyTo: msg.reply_to_message?.message_id != null
          ? String(msg.reply_to_message.message_id)
          : undefined,
        replyToText: replyToText || undefined,
        chatTitle: msg.chat.title || undefined,
      });
    });

    this.bot.on("callback_query:data", async (ctx: Context) => {
      if (!ctx.callbackQuery?.data) return;
      if (this.takeSecretCallback(ctx)) return;   // M-4302 P3
      // Answered once the fleet has decided (#1133), so a refused click can
      // say why in the answer itself; the fallback clears the spinner when no
      // listener does. Answering used to come first, and a failed answer (a
      // stale query after a reconnect) dropped the click unseen.
      let answered = false;
      const answer = (notice?: string) => {
        if (answered) return;
        answered = true;
        clearTimeout(fallback);
        ctx.answerCallbackQuery(notice ? { text: notice } : undefined)
          .catch(err => console.warn(`[telegram:${this.id}] could not answer a button click (${(err as Error).message})`));
      };
      const fallback = setTimeout(() => answer(), CALLBACK_ANSWER_FALLBACK_MS);
      fallback.unref?.();
      const clickedMessage = ctx.callbackQuery.message;
      const callbackData = ctx.callbackQuery.data;
      this.emit("callback_query", {
        callbackData,
        clickedText: clickedMessage && "text" in clickedMessage ? clickedMessage.text : undefined,
        clickedButtonPresent: clickedMessage?.date ? "reply_markup" in clickedMessage
          && !!clickedMessage.reply_markup?.inline_keyboard.some(row => row.some(button =>
            "callback_data" in button && button.callback_data === callbackData)) : undefined,
        chatId: String(ctx.callbackQuery.message?.chat.id ?? ""),
        threadId: ctx.callbackQuery.message?.message_thread_id != null
          ? String(ctx.callbackQuery.message.message_thread_id)
          : undefined,
        messageId: String(ctx.callbackQuery.message?.message_id ?? ""),
        userId: String(ctx.callbackQuery.from.id),
        username: ctx.callbackQuery.from.username ?? ctx.callbackQuery.from.first_name,
        humanOrigin: nativeHumanOrigin("telegram", this.id, String(ctx.callbackQuery.from.id), ctx.callbackQuery.from.username, ctx.callbackQuery.from.is_bot, null,
          { anchor: String(ctx.callbackQuery.message?.message_id ?? ""), event: ctx.callbackQuery.id }, ctx.callbackQuery.message?{kind:ctx.callbackQuery.message.chat.type==="private"?"user":"group",id:ctx.callbackQuery.message.chat.type==="private"?String(ctx.callbackQuery.from.id):String(ctx.callbackQuery.message.chat.id),roomId:String(ctx.callbackQuery.message.chat.id)}:undefined),
        ack: answer,
      });
    });

    // Handle topic closed/deleted events (for auto-unbind)
    // Reactions on the bot's own messages (#408). Bot API 7.0+, and only delivered
    // when the bot is an administrator in the chat.
    this.bot.on("message_reaction", (ctx: Context) => {
      try {
        const update = ctx.update.message_reaction;
        if (!update) return;
        const user = update.user;
        // Bot reactions pass through (agents signalling each other); the
        // delivery-status stamps are filtered downstream by exact emoji. NOTE:
        // Telegram itself rarely delivers other bots' events to a bot, so
        // bot-to-bot reactions may be platform-limited here regardless.
        if (!user) return;
        // `new_reaction` is the full current set, not a delta: an empty array means
        // the user removed their last reaction.
        const current = update.new_reaction ?? [];
        const previous = update.old_reaction ?? [];
        const emojiOf = (r: { type: string; emoji?: string; custom_emoji_id?: string }) =>
          r.type === "emoji" ? r.emoji ?? "" : r.custom_emoji_id ?? "";
        const before = new Set(previous.map(emojiOf).filter(Boolean));
        const after = new Set(current.map(emojiOf).filter(Boolean));

        const chatId = String(update.chat.id);
        const base = {
          source: "telegram",
          adapterId: this.id,
          chatId,
          threadId: undefined as string | undefined,
          messageId: String(update.message_id),
          userId: String(user.id),
          isBot: user.is_bot,
          username: user.username ?? user.first_name ?? String(user.id),
          timestamp: new Date(),
        };
        for (const emoji of after) {
          if (!before.has(emoji)) this.emit("reaction", { ...base, emoji, action: "add" });
        }
        for (const emoji of before) {
          if (!after.has(emoji)) this.emit("reaction", { ...base, emoji, action: "remove" });
        }
      } catch (err) {
        console.warn(`[telegram] message_reaction handler error (${errorMessage(err)})`);
      }
    });

    // forum_topic_closed is a CLOSE, not a deletion (Telegram gives bots no
    // deletion event at all), so it is not a topology hint. The only Telegram
    // source of "topic_closed" is a real delivery that Telegram answered with
    // "message thread not found" — see installTopicGoneHints().
  }

  private _extractAttachments(msg: NonNullable<Context["message"]>): Array<{
    kind: "photo" | "document" | "audio" | "voice" | "video";
    fileId: string;
    mime?: string;
    size?: number;
    filename?: string;
  }> {
    const result = [];

    if (msg.photo && msg.photo.length > 0) {
      const largest = msg.photo[msg.photo.length - 1];
      result.push({ kind: "photo" as const, fileId: largest.file_id, size: largest.file_size });
    }
    if (msg.document) {
      result.push({
        kind: "document" as const,
        fileId: msg.document.file_id,
        mime: msg.document.mime_type,
        size: msg.document.file_size,
        filename: msg.document.file_name,
      });
    }
    if (msg.audio) {
      result.push({
        kind: "audio" as const,
        fileId: msg.audio.file_id,
        mime: msg.audio.mime_type,
        size: msg.audio.file_size,
      });
    }
    if (msg.voice) {
      result.push({
        kind: "voice" as const,
        fileId: msg.voice.file_id,
        mime: msg.voice.mime_type,
        size: msg.voice.file_size,
      });
    }
    if (msg.video) {
      result.push({
        kind: "video" as const,
        fileId: msg.video.file_id,
        mime: msg.video.mime_type,
        size: msg.video.file_size,
      });
    }
    return result;
  }

  /** Returns true if the message is a Telegram service event with no user content. */
  private _isServiceMessage(msg: NonNullable<Context["message"]>): boolean {
    const hasText = !!(msg.text || msg.caption);
    const hasMedia = !!(msg.photo || msg.document || msg.audio || msg.voice || msg.video || msg.sticker || msg.video_note);
    if (hasText || hasMedia) return false;

    // If there's no text and no media, it's a service message
    // (e.g. new_chat_title, pinned_message, new_chat_members, left_chat_member,
    //  forum_topic_created, forum_topic_edited, etc.)
    return true;
  }

  // ── ChannelAdapter lifecycle ──────────────────────────────────────────────

  /** Expose bot for fleet manager operations (topic existence checks etc.) */
  getBot(): Bot { return this.bot; }

  /**
   * #1519 P6: polling has started (getMe answered, onStart ran) and has not failed since. start() resolves before that —
   * it only launches the polling loop — so a resolved start() is not a connected connection.
   */
  private pollingReady = false;
  /** #1519 P6: the last polling error was Telegram refusing the token (401); cleared by the next successful start. */
  private authRejected = false;
  /** #1537 review: stop() was called (and no start() since). */
  private stopped = false;
  private pollingGeneration = 0;
  private receiveStop: Promise<void> | null = null;
  private receiveDrain: Promise<void> | null = null;
  private receiveDrainComplete = false;
  connectionEvidence(): { ready: boolean; authRejected: boolean; stopped: boolean } {
    return { ready: this.pollingReady, authRejected: this.authRejected, stopped: this.stopped };
  }

  async start(): Promise<void> {
    // A reused adapter must not let the old generation's queued rename overtake its new floor.
    if (this.receiveStop) {
      if (this.receiveDrain && !this.receiveDrainComplete) throw new Error("Telegram's previous stop is still draining");
      await (this.receiveDrain ?? this.receiveStop);
      this.floorWriter = undefined;
    }
    // #1537 review: a new start borrows nothing from the last one — not ready until its own onStart, and not stopped.
    this.pollingReady = false; this.stopped = false; this.receiveStop = null;
    this.receiveDrain = null; this.receiveDrainComplete = false;
    const generation = ++this.pollingGeneration, current = () => !this.stopped && this.pollingGeneration === generation;
    this.backlogDrained = false;
    this.backlogUpdateIds.clear();
    this.queue.start();
    this._pruneInbox();
    this.cleanupTimer = setInterval(() => this._pruneInbox(), 60 * 60 * 1000);

    // Grammy's default error handler calls bot.stop() on any throw — override
    // to keep polling alive on handler errors
    this.bot.catch((err) => {
      const message = redactTelegramSecrets(errorMessage(err.error), this.botToken);
      this.emit("handler_error", new Error(message));
    });

    // 409 Conflict = another getUpdates consumer is active (official plugin zombie,
    // or second Claude Code instance). Retry with backoff, but cap attempts so a
    // permanently-stuck conflict does not loop forever.
    const MAX_409_RETRIES = 30; // ~7 min total at 15s ceiling
    const MAX_RECONNECT_RETRIES = 10; // auto-reconnect on non-409 errors
    void (async () => {
      let reconnects = 0;
      while (current()) {
        for (let attempt = 1; current() && attempt <= MAX_409_RETRIES; attempt++) {
          try {
            await this.bot.start({
              // Keep the server-side long poll comfortably below both 30s
              // client deadlines. Equal 30s deadlines race the normal empty
              // getUpdates response and would churn the HTTP pool while idle.
              timeout: TELEGRAM_LONG_POLL_TIMEOUT_SECONDS,
              // Telegram queues ~24h of updates. Dropping them on a cold start
              // discards messages sent while AgEnD was stopped. Keep them; the
              // adapter delivers recent ones and files older ones as Needs-you.
              drop_pending_updates: false,
              // Telegram's DEFAULT allowed_updates excludes message_reaction, so
              // reactions cannot arrive unless the set is listed explicitly. Passing
              // this list also FREEZES the set: any update type omitted here stops
              // arriving, silently. So it enumerates everything this adapter handles
              // — `message` (and its sub-filters) and `callback_query` — plus
              // message_reaction. A future handler for a new update type must be
              // added here too, or it will never fire.
              allowed_updates: TELEGRAM_ALLOWED_UPDATES,
              onStart: (info) => {
                if (!current()) return;
                reconnects = 0; // reset on successful start
                this.pollingReady = true; this.authRejected = false;
                this.discardFloorIfStale(Date.now(), info.id);
                this.emit("started", info.username, String(info.id));
              },
            });
            return; // bot.stop() was called — clean exit
          } catch (err) {
            if (!current()) return;
            // #1519 P6: what the connection's status reports — not polling now, and whether Telegram refused the token.
            this.pollingReady = false;
            if (err instanceof GrammyError && err.error_code === 401) this.authRejected = true;
            if (err instanceof GrammyError && err.error_code === 409) {
              if (attempt >= MAX_409_RETRIES) {
                this.emit("error", new Error(
                  `Telegram polling: 409 conflict persisted after ${MAX_409_RETRIES} attempts; giving up`,
                ));
                return;
              }
              const delay = Math.min(1000 * attempt, 15000);
              this.emit("polling_conflict", { attempt, delay });
              await new Promise(r => setTimeout(r, delay));
              continue;
            }
            if (err instanceof Error && err.message === "Aborted delay") return;
            // Auto-reconnect on transient errors (network, timeout, 5xx)
            reconnects++;
            if (reconnects > MAX_RECONNECT_RETRIES) {
              this.emit("error", new Error(`Telegram polling: gave up after ${reconnects} reconnect attempts. Last error: ${(err as Error).message}`));
              return;
            }
            console.warn(`[telegram] Polling error (reconnect ${reconnects}/${MAX_RECONNECT_RETRIES}): ${(err as Error).message}`);
            await new Promise(r => setTimeout(r, Math.min(5000 * reconnects, 30000)));
            break; // break inner loop to restart bot.start()
          }
        }
      }
    })();
  }

  stopReceiving(): Promise<void> {
    if (this.receiveStop) return this.receiveStop;
    // Set before bot.stop (and its final getUpdates ACK); do not close the outbound queue yet.
    this.pollingReady = false; this.stopped = true; this.pollingGeneration++;
    // The stopped API transformer suppresses even grammY's final getUpdates ACK. Stop polling NOW:
    // awaiting disk first would spin on synthetic empty batches while async IO is still pending.
    const pollingStopped = this.bot.stop();
    this.receiveDrainComplete = false;
    this.receiveDrain = (async () => {
      await Promise.all([pollingStopped, this.flushPersistFloor()]);
      await this.floorWriter?.close();
    })();
    void this.receiveDrain.then(() => { this.receiveDrainComplete = true; }, () => {});
    this.receiveStop = persistenceWithin(this.receiveDrain, `telegram:${this.id}`).catch(error => {
      console.warn(`[telegram:${this.id}] ${errorMessage(error)}`);
      // A timeout is not retirement. start() refuses until the real drain, retained separately, completes.
      throw error;
    });
    return this.receiveStop;
  }

  async stop(): Promise<void> {
    const receivingStopped = this.stopReceiving();
    // Invalidate queued status work before any await. Re-created adapters must
    // not inherit proof from this object's pending requests.
    this.reactionGeneration = (this.reactionGeneration ?? 0) + 1;
    this.telegramReactions?.clear();
    this.reactionOwnershipLostThroughAt = Number.NEGATIVE_INFINITY;
    this.reactionTrackingStartedAt = Date.now();
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
    this.queue.stop();
    try { await receivingStopped; }
    finally { this.httpAgent.destroy(); this.httpsAgent.destroy(); }
  }

  private lastUpdateIdFile(): string {
    return telegramLastUpdateIdPath(this.inboxDir, this.id);
  }

  private loadFloor(): void {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.lastUpdateIdFile(), "utf8"));
      if (!parsed || typeof parsed !== "object") return;
      const rec = parsed as { update_id?: unknown; bot_id?: unknown; recorded_at?: unknown };
      const id = rec.update_id;
      if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 0) return;
      this.lastUpdateId = id;
      this.floorBotId = typeof rec.bot_id === "number" && Number.isSafeInteger(rec.bot_id) ? rec.bot_id : undefined;
      this.floorRecordedAt = typeof rec.recorded_at === "number" && Number.isFinite(rec.recorded_at) ? rec.recorded_at : 0;
      this.discardFloorIfStale(Date.now());
    } catch { /* no floor yet */ }
  }

  private clearFloor(): void {
    this.lastUpdateId = 0;
    this.floorBotId = undefined;
    this.floorRecordedAt = 0;
  }

  /** Drop a floor that belongs to another bot, or that is older than a week of silence. */
  private discardFloorIfStale(now: number, botId?: number): void {
    if (this.lastUpdateId <= 0) return;
    if (this.floorRecordedAt > 0 && now - this.floorRecordedAt > TELEGRAM_UPDATE_ID_FLOOR_MAX_AGE_MS) {
      this.clearFloor();
      return;
    }
    const id = botId ?? (this.bot.isInited() ? this.bot.botInfo.id : undefined);
    if (this.floorBotId != null && id != null && this.floorBotId !== id) this.clearFloor();
  }

  private schedulePersistFloor(): void {
    if (this.stopped || this.persistFloorTimer) return;
    this.persistFloorTimer = setImmediate(() => {
      this.persistFloorTimer = undefined;
      void this.writeFloor();
    });
  }

  private async flushPersistFloor(): Promise<void> {
    if (this.persistFloorTimer) {
      clearImmediate(this.persistFloorTimer);
      this.persistFloorTimer = undefined;
    }
    await this.writeFloor();
  }

  private async writeFloor(): Promise<void> {
    try {
      const rec: { update_id: number; bot_id?: number; recorded_at?: number } = { update_id: this.lastUpdateId };
      if (this.floorBotId != null) rec.bot_id = this.floorBotId;
      if (this.floorRecordedAt > 0) rec.recorded_at = this.floorRecordedAt;
      this.floorWriter ??= new OrderedAtomicFileWriter(this.lastUpdateIdFile(), { mode: 0o600 });
      await this.floorWriter.write(`${JSON.stringify(rec)}\n`);
    } catch (err) {
      console.warn(`[telegram:${this.id}] could not persist last update_id (${errorMessage(err)})`);
    }
  }

  private noteGetUpdatesBacklog(method: string, result: unknown): void {
    if (this.stopped || method !== "getUpdates" || this.backlogDrained) return;
    if (result && typeof result === "object" && "ok" in result && (result as { ok: unknown }).ok !== true) return;
    // Transformers see the raw Bot API envelope `{ ok, result }`; callApi unwraps after.
    const updates = result && typeof result === "object" && "result" in result
      ? (result as { result: unknown }).result
      : result;
    if (!Array.isArray(updates)) return;
    const ids: number[] = [];
    for (const item of updates) {
      if (item && typeof item === "object" && typeof (item as { update_id?: unknown }).update_id === "number") {
        ids.push((item as { update_id: number }).update_id);
      }
    }
    // A new random sequence after a week of silence can land entirely below the stored floor.
    if (ids.length > 0 && this.lastUpdateId > 0 && Math.max(...ids) < this.lastUpdateId) {
      this.clearFloor();
      this.schedulePersistFloor();
    }
    for (const id of ids) this.backlogUpdateIds.add(id);
    if (updates.length < TELEGRAM_GETUPDATES_LIMIT) this.backlogDrained = true;
  }

  private emitMissedOffline(updateId: number, msg: {
    from?: { id?: number; username?: string; first_name?: string };
    chat?: { id?: number; title?: string };
    date?: number;
    message_id?: number;
    message_thread_id?: number;
    text?: string;
    caption?: string;
  }): void {
    const userId = msg.from?.id;
    if (userId == null || msg.chat?.id == null) return;
    const text = String(msg.text ?? msg.caption ?? "").replace(/\s+/g, " ").trim();
    const botUser = this.bot.botInfo?.username;
    const mentionsBot = !!botUser && !isForward(msg) && text.toLowerCase().includes(`@${botUser.toLowerCase()}`);
    const preview = text.length > 160 ? `${text.slice(0, 159)}…` : text;
    const threadId = msg.message_thread_id != null ? String(msg.message_thread_id) : undefined;
    const payload: MissedOfflineInbound = {
      source: "telegram",
      adapterId: this.id,
      updateId,
      chatId: String(msg.chat.id),
      ...(threadId !== undefined ? { threadId } : {}),
      messageId: String(msg.message_id ?? ""),
      userId: String(userId),
      username: msg.from?.username ?? msg.from?.first_name ?? String(userId),
      preview,
      timestamp: new Date((msg.date ?? 0) * 1000),
      ...(msg.chat.title ? { chatTitle: String(msg.chat.title) } : {}),
      mentionsBot,
    };
    this.emit("missed_offline", payload);
  }

  /** Delete inbox files older than 1 hour */
  private _pruneInbox(): void {
    const maxAge = 60 * 60 * 1000;
    const now = Date.now();
    try {
      for (const name of readdirSync(this.inboxDir)) {
        if (/^telegram-.+-last-update-id$/.test(name)) continue;
        const filePath = join(this.inboxDir, name);
        try {
          const mtime = statSync(filePath).mtimeMs;
          if (now - mtime > maxAge) unlinkSync(filePath);
        } catch { /* ignore per-file errors */ }
      }
    } catch { /* ignore if dir doesn't exist */ }
  }

  // ── Text / file sending ───────────────────────────────────────────────────

  private needsRichMessage(text: string): boolean {
    return /\n\|.+\|.+\|/m.test(text) || /```[\s\S]+?```/.test(text) || /^#{1,6}\s/m.test(text) || /^---$/m.test(text) || /<details/i.test(text);
  }

  getBotUserId(): string | undefined { return this.bot.isInited() ? String(this.bot.botInfo.id) : undefined; }

  /**
   * Private delivery: the user's private chat with the bot (chat id == user
   * id). Telegram rejects this until the user has messaged the bot once.
   */
  async sendDirect(userId: string, text: string, opts?: SendOpts): Promise<SentMessage> {
    text = stripPlaceRefs(text);
    const links = plainTextLinks(text, opts);
    const msg = await this.bot.api.sendMessage(Number(userId), text, {
      ...(opts?.choices ? { reply_markup: { inline_keyboard: opts.choices.map(c => [{ text: c.label, callback_data: c.id }]) } } : {}),
      ...(opts?.format === "html" ? { parse_mode: "HTML" as const } : {}),
      ...(opts?.disablePreview || links ? { link_preview_options: { is_disabled: true } } : {}),
      ...(links ? { entities: links } : {}),
    });
    return { messageId: String(msg.message_id), chatId: String(userId) };
  }

  /** #1266: this adapter puts a reply's buttons (an inline keyboard) on its last message. */
  get supportsReplyButtons(): boolean { return true; }

  topicReplies?: ChannelAdapter["topicReplies"];
  // A client may still show a keyboard from before restart. Only skip removal
  // after Telegram has accepted one for this topic since the last keyboard.
  private readonly keyboardTopics = new Map<string, { generation: number; installing: number; cleared: boolean }>();

  /** Only ordinary Fleet topic messages may carry a reply keyboard. A Telegram
   * text button sends its caption verbatim. Never translate a typed label.
   * M-5189: Telegram edits only messages with an inline keyboard or none, so one that will be edited goes without it
   * and changes nothing here: the topic's next other message carries the keyboard, or its removal. */
  private async withTopicKeyboard<T>(chatId: string, opts: Pick<SendOpts, "threadId" | "editable"> | undefined,
    send: (extra: { reply_markup?: { keyboard: { text: string }[][]; resize_keyboard: true } | { remove_keyboard: true } }) => Promise<T>): Promise<T> {
    const threadId = opts?.threadId;
    if (!threadId || opts.editable || !this.topicReplies) return send({});
    const list = this.topicReplies(chatId, threadId);
    if (!list) return send({});
    const key = chatId + ":" + threadId;
    let state = this.keyboardTopics.get(key);
    if (!state) {
      state = { generation: 0, installing: 0, cleared: false };
      this.keyboardTopics.set(key, state);
    }
    const install = list.length > 0;
    if (!install && state.cleared) return send({});
    // Invalidate before sending: the client may receive the keyboard even if
    // the transport loses the response. An overlapping removal proves nothing.
    if (install) {
      state.cleared = false;
      state.generation++;
      state.installing++;
    }
    const removalGeneration = state.installing === 0 ? state.generation : undefined;
    try {
      const result = await send({ reply_markup: install
        ? { keyboard: list.map(text => [{ text }]), resize_keyboard: true }
        : { remove_keyboard: true } });
      if (removalGeneration === state.generation) state.cleared = true;
      return result;
    } catch (error) {
      // A rejected button must not lose the reply. Never retry uncertain delivery.
      if (!(error instanceof GrammyError && error.error_code === 400 && /keyboard|button|reply markup/i.test(error.description))) throw error;
      return send({});
    } finally {
      if (install) state.installing--;
    }
  }

  async sendText(chatId: string, text: string, opts?: SendOpts): Promise<SentMessage> {
    text = stripPlaceRefs(text);
    if (opts?.replyPoll) return this.sendTextWithReplyButtons(chatId, text, opts, telegramPollKeyboard(opts.replyPoll, Date.now()));
    if (opts?.replyButtons?.length) return this.sendTextWithReplyButtons(chatId, text, opts, telegramReplyKeyboard(opts.replyButtons));
    if (opts?.urlButtons?.length) return this.sendTextWithUrlButtons(chatId, text, opts, opts.urlButtons);
    // #1990: a notice whose place names are links — one plain message carrying them as entities (no parse mode, so
    // nothing in the text needs escaping). A longer text is sent as below, without them.
    const links = plainTextLinks(text, opts);
    if (links && text.length <= (opts?.chunkLimit ?? 4096)) {
      const msg = await this.replyOrPlain(opts?.replyTo, (reply) => this.withTopicKeyboard(chatId, opts, keyboard => this.bot.api.sendMessage(Number(chatId), text, {
        ...threadOptions(opts?.threadId), entities: links, link_preview_options: { is_disabled: true }, ...reply, ...keyboard,
      })), opts?.replyStrict);
      return { messageId: String(msg.message_id), chatId, threadId: opts?.threadId };
    }
    // Try rich message for content with tables, code blocks, headings, etc.
    if (this.needsRichMessage(text)) {
      const sendRichMessage = (this.bot.api as any).raw?.sendRichMessage;
      if (typeof sendRichMessage !== "function") {
        console.warn("[telegram] sendRichMessage is unavailable; falling back to sendMessage");
      } else {
        try {
          const result: any = await this.replyOrPlain(opts?.replyTo, (reply) => this.withTopicKeyboard(chatId, opts, keyboard => sendRichMessage.call((this.bot.api as any).raw, {
            chat_id: Number(chatId),
            rich_message: { markdown: text },
            ...threadOptions(opts?.threadId),
            ...reply, ...keyboard,
          })), opts?.replyStrict);
          return { messageId: String(result.message_id), chatId, threadId: opts?.threadId };
        } catch (err) {
          if (!isDefiniteTelegramRejection(err)) {
            console.warn(
              `[telegram] sendRichMessage failed with unknown delivery outcome; refusing duplicate fallback: ${errorMessage(err)}`,
            );
            throw err;
          }
          console.warn(
            `[telegram] sendRichMessage was rejected before delivery; falling back to sendMessage: ${errorMessage(err)}`,
          );
        }
      }
    }

    return new Promise<SentMessage>((resolve, reject) => {
      // We enqueue and immediately capture the first sent messageId via a one-shot sender
      // For simplicity we use the bot API directly for the first chunk resolution,
      // and delegate subsequent chunks to the queue.
      const threadId = opts?.threadId;
      const chunkLimit = opts?.chunkLimit ?? 4096;

      // Split text manually when caller needs the SentMessage back
      const chunks: string[] = [];
      let offset = 0;
      while (offset < text.length) {
        chunks.push(text.slice(offset, offset + chunkLimit));
        offset += chunkLimit;
      }

      if (chunks.length === 0) {
        reject(new Error("Empty text"));
        return;
      }

      // Send first chunk directly to get the messageId; enqueue the rest
      this.replyOrPlain(opts?.replyTo, (reply) => this.withTopicKeyboard(chatId, opts, keyboard => this.sendFormattedChunk(chatId, chunks[0], opts?.format, {
        ...threadOptions(threadId),
        ...(opts?.disablePreview ? { link_preview_options: { is_disabled: true } } : {}),
        ...reply, ...keyboard,
      })), opts?.replyStrict)
        .then((msg) => {
          const result: SentMessage = {
            messageId: String(msg.message_id),
            chatId,
            threadId,
          };
          // Enqueue remaining chunks via the queue
          for (let i = 1; i < chunks.length; i++) {
            this.queue.enqueue(chatId, threadId, { type: "content", text: chunks[i] });
          }
          resolve(result);
        })
        .catch(reject);
    });
  }

  /**
   * One plain-path message. "html" is the caller's own HTML. "markdown" (an agent's reply, #1658) is converted
   * escape-first to Telegram HTML per chunk — Telegram's length limit counts the text after parsing, so the raw chunk
   * size still holds — and if Telegram refuses the markup, the same chunk is sent once more as plain text.
   */
  /**
   * #2281: one send as a native reply to `replyTo`, else plain. Telegram sends it unthreaded by itself when the original
   * is gone (allow_sending_without_reply); a refusal naming the reply is retried once without it — a definite 400, so
   * nothing was posted and the retry is no duplicate.
   */
  private async replyOrPlain<T>(replyTo: string | undefined, send: (reply: ReturnType<typeof replyOptions>) => Promise<T>, strict = false): Promise<T> {
    const reply = replyOptions(replyTo, strict);
    if (!reply.reply_parameters) return send({});
    try { return await send(reply); } catch (err) {
      if (!isReplyRefusal(err)) throw err;
      // M-4120: a strict reply is not sent without its message: nothing was posted, and the caller is told it is gone.
      // Only "message to be replied not found" says it is gone; another reply refusal is not sent plain either (r2).
      if (strict) throw /message to be replied not found/i.test((err as GrammyError).description ?? "") ? new ReplyTargetGoneError(replyTo!, errorMessage(err)) : new StrictReplyRefusedError(replyTo!, errorMessage(err));
      console.warn(`[telegram] reply refused; sending without it: ${errorMessage(err)}`);
      return send({});
    }
  }

  private async sendFormattedChunk(chatId: string, chunk: string, format: SendOpts["format"], extra: Parameters<Bot["api"]["sendMessage"]>[2]) {
    if (format !== "markdown") {
      return this.bot.api.sendMessage(Number(chatId), chunk, { ...extra, parse_mode: format === "html" ? "HTML" : undefined });
    }
    try {
      return await this.bot.api.sendMessage(Number(chatId), markdownToTelegramHtml(chunk), { ...extra, parse_mode: "HTML" });
    } catch (err) {
      if (!isTelegramParseRefusal(err)) throw err;
      console.warn(`[telegram] reply markup refused; sending as plain text: ${errorMessage(err)}`);
      return this.bot.api.sendMessage(Number(chatId), chunk, { ...extra, parse_mode: undefined });
    }
  }

  /**
   * #1266: a reply with buttons. Every part is sent and awaited here — not queued — so the keyboard goes on the part
   * that really is last, and the caller learns which message carries it. Plain messages, not a rich message: a
   * keyboard is a sendMessage parameter.
   */
  /** #1686: send text with URL (link) buttons on the last chunk. */
  private async sendTextWithUrlButtons(chatId: string, text: string, opts: SendOpts, urlButtons: NonNullable<SendOpts["urlButtons"]>): Promise<SentMessage> {
    const keyboard = urlButtons.map(b => [{ text: b.label, url: b.url }]);
    const chunkLimit = opts.chunkLimit ?? 4096;
    const chunks: string[] = [];
    for (let offset = 0; offset < text.length; offset += chunkLimit) chunks.push(text.slice(offset, offset + chunkLimit));
    if (!chunks.length) throw new Error("Empty text");
    for (let i = 0; i < chunks.length - 1; i++) {
      await this.replyOrPlain(i === 0 ? opts.replyTo : undefined, (reply) => this.sendFormattedChunk(chatId, chunks[i], opts.format, {
        ...threadOptions(opts.threadId),
        ...(opts.disablePreview ? { link_preview_options: { is_disabled: true } } : {}),
        ...reply,
      }));
    }
    const last = chunks[chunks.length - 1]!;
    const msg = await this.replyOrPlain(chunks.length === 1 ? opts.replyTo : undefined, (reply) => this.bot.api.sendMessage(Number(chatId), last, {
      ...threadOptions(opts.threadId),
      ...(opts.disablePreview ? { link_preview_options: { is_disabled: true } } : {}),
      reply_markup: { inline_keyboard: keyboard },
      ...reply,
    }));
    return { messageId: String(msg.message_id), chatId, threadId: opts.threadId };
  }

  private async sendTextWithReplyButtons(chatId: string, text: string, opts: SendOpts, keyboard: Array<Array<{ text: string; callback_data: string }>>): Promise<SentMessage> {
    const chunkLimit = opts.chunkLimit ?? 4096;
    const chunks: string[] = [];
    for (let offset = 0; offset < text.length; offset += chunkLimit) chunks.push(text.slice(offset, offset + chunkLimit));
    if (!chunks.length) throw new Error("Empty text");
    let first: string | undefined, last = "";
    for (const [i, chunk] of chunks.entries()) {
      const msg = await this.replyOrPlain(i === 0 ? opts.replyTo : undefined, (reply) => this.sendFormattedChunk(chatId, chunk, opts.format, {
        ...threadOptions(opts.threadId),
        ...(opts.disablePreview ? { link_preview_options: { is_disabled: true } } : {}),
        ...(i === chunks.length - 1 ? { reply_markup: { inline_keyboard: keyboard } } : {}),
        ...reply,
      }));
      first ??= String(msg.message_id);
      last = String(msg.message_id);
    }
    return { messageId: first!, chatId, threadId: opts.threadId, buttonsMessageId: last };
  }

  /** Telegram can display the final label as a button; the bound set handles a late tap. */
  async settleReplyButtons(chatId: string, messageId: string, _threadId: string | undefined, labels: readonly string[], outcome: ReplyButtonsOutcome, setId?: string): Promise<void> {
    const status = replyButtonStatus(labels, outcome, setId);
    await this.editButtons(Number(chatId), Number(messageId), {
      reply_markup: { inline_keyboard: [[{ text: status.label, callback_data: status.id }]] },
    });
  }

  /** #1823: polls — an inline keyboard of the options and one inert status row, redrawn as votes come and time passes. */
  get supportsPolls(): boolean { return true; }
  /** #1823: at most one poll redraw per chat every 3 s: under Telegram's ~20 edits a minute in a group. */
  get pollEditIntervalMs(): number { return 3_000; }
  /** #1823: …counted over the whole group: Telegram's edit limit is per chat, its forum topics share it. */
  get pollRateScope(): "chat" { return "chat"; }
  /** #1823: Telegram cannot count down by itself: the status button's time left is redrawn. */
  get pollCountdownTicks(): boolean { return true; }
  async renderPoll(chatId: string, messageId: string, _threadId: string | undefined, poll: PollRender): Promise<void> {
    await this.editButtons(Number(chatId), Number(messageId), { reply_markup: { inline_keyboard: telegramPollKeyboard(poll, Date.now()) } });
  }

  async sendAssistantFile(chatId: string, threadId: string | undefined, caption: string, data: Buffer, name: string): Promise<SentMessage> {
    const msg = await this.bot.api.sendDocument(Number(chatId), new InputFile(data, name),
      { ...threadOptions(threadId), caption });
    return { messageId: String(msg.message_id), chatId, threadId };
  }

  async sendFile(chatId: string, filePath: string, opts?: SendOpts): Promise<SentMessage> {
    const threadId = opts?.threadId;
    const ext = extname(filePath).toLowerCase();
    const filename = basename(filePath);
    let messageId: string;

    if (IMAGE_EXTENSIONS.has(ext)) {
      const msg = await this.bot.api.sendPhoto(
        Number(chatId),
        new InputFile(createReadStream(filePath), filename),
        threadOptions(threadId),
      );
      messageId = String(msg.message_id);
    } else {
      const msg = await this.bot.api.sendDocument(
        Number(chatId),
        new InputFile(createReadStream(filePath), filename),
        threadOptions(threadId),
      );
      messageId = String(msg.message_id);
    }

    return { messageId, chatId, threadId };
  }

  /** All Telegram text/keyboard edits share the typed unchanged-content no-op (#1751). */
  private async editText(...args: Parameters<Bot["api"]["editMessageText"]>): Promise<void> {
    try { await this.bot.api.editMessageText(...args); }
    catch (err) { if (!isTelegramEditNotModified(err)) throw err; }
  }

  private async editButtons(...args: Parameters<Bot["api"]["editMessageReplyMarkup"]>): Promise<void> {
    try { await this.bot.api.editMessageReplyMarkup(...args); }
    catch (err) { if (!isTelegramEditNotModified(err)) throw err; }
  }

  /** #1651: render HTML/markdown like sendMessage, retaining the parse-refusal-only plain-text fallback. */
  async editMessage(chatId: string, messageId: string, text: string, _threadId?: string, opts?: { format?: "html" | "markdown" }): Promise<void> {
    text = stripPlaceRefs(text);
    if (opts?.format === "markdown") {
      try {
        await this.editText(Number(chatId), Number(messageId), markdownToTelegramHtml(text), { parse_mode: "HTML" });
      } catch (err) {
        if (!isTelegramParseRefusal(err)) throw err;
        console.warn(`[telegram] edit markup refused; retrying as plain text: ${errorMessage(err)}`);
        await this.editText(Number(chatId), Number(messageId), text);
      }
      return;
    }
    await this.editText(Number(chatId), Number(messageId), text, ...(opts?.format === "html" ? [{ parse_mode: "HTML" as const }] : []));
  }

  /** Edit text and drop the inline keyboard (omitting reply_markup clears it). */
  async editMessageRemoveButtons(chatId: string, messageId: string, text: string, _threadId?: string, urlButtons?: Array<{ label: string; url: string }>): Promise<void> {
    text = stripPlaceRefs(text);
    await this.editText(Number(chatId), Number(messageId), text, {
      reply_markup: { inline_keyboard: urlButtons?.map(b => [{ text: b.label, url: b.url }]) ?? [] },
    });
  }

  /**
   * Keyboard-only removal — the message text stays as posted. Note Telegram
   * refuses ANY edit on messages older than 48 hours; callers needing a
   * guaranteed user-visible outcome must also send a fresh message.
   */
  /** #1610: keyboard-only replacement — the message text stays as posted (the 48 h edit limit applies). */
  async replaceMessageButtons(chatId: string, messageId: string, choices: Choice[]): Promise<void> {
    await this.editButtons(Number(chatId), Number(messageId), {
      reply_markup: { inline_keyboard: choices.map(c => [{ text: c.label, callback_data: c.id }]) },
    });
  }

  async removeMessageButtons(chatId: string, messageId: string): Promise<void> {
    await this.editButtons(Number(chatId), Number(messageId), {
      reply_markup: { inline_keyboard: [] },
    });
  }

  async deleteMessage(chatId: string, messageId: string): Promise<void> {
    await this.bot.api.deleteMessage(Number(chatId), Number(messageId));
  }

  // threadId is ignored: Telegram reactions key on the supergroup chat_id, not
  // the forum topic thread (reacting on a thread id silently fails).
  // Ownership is local to this adapter generation. A missing/evicted record or
  // an ambiguous API failure is unknown, so late delivery statuses must skip.
  // Ordinary react calls (including agent tools) own the single slot even when
  // their emoji happens to equal the previous delivery marker.
  private telegramReactions: Map<string, { emojis: string[]; owner: "status" | "other" | "unknown"; firstObservedAt: number }> | undefined;
  private reactionChains: Map<string, Promise<void>> | undefined;
  private reactionGeneration = 0;
  private reactionTrackingStartedAt = Date.now();
  private reactionOwnershipLostThroughAt = Number.NEGATIVE_INFINITY;
  private static readonly REACTION_TRACK_CAP = 1000;

  private toReactionList(emojis: string[]): { type: "emoji"; emoji: import("grammy/types").ReactionTypeEmoji["emoji"] }[] {
    return emojis.map(emoji => ({
      type: "emoji" as const,
      emoji: emoji as import("grammy/types").ReactionTypeEmoji["emoji"],
    }));
  }

  private rememberReactions(chatId: string, messageId: string, emojis: string[], owner: "status" | "other" | "unknown", receivedAt?: number): void {
    const key = `${chatId}:${messageId}`;
    this.telegramReactions ??= new Map();
    // Preserve first observation across updates. It bounds the creation time
    // of a forgotten message without keeping unbounded tombstones.
    const firstObservedAt = this.telegramReactions.get(key)?.firstObservedAt
      ?? Math.max(Date.now(), receivedAt ?? Number.NEGATIVE_INFINITY);
    this.telegramReactions.delete(key);
    this.telegramReactions.set(key, { emojis, owner, firstObservedAt });
    if (this.telegramReactions.size > TelegramAdapter.REACTION_TRACK_CAP) {
      const oldest = this.telegramReactions.keys().next();
      if (!oldest.done) {
        this.reactionOwnershipLostThroughAt = Math.max(
          this.reactionOwnershipLostThroughAt ?? Number.NEGATIVE_INFINITY,
          this.telegramReactions.get(oldest.value)!.firstObservedAt,
        );
        this.telegramReactions.delete(oldest.value);
      }
    }
  }

  private queueReaction<T>(chatId: string, messageId: string, apply: () => Promise<T>): Promise<T> {
    const key = `${chatId}:${messageId}`;
    this.reactionChains ??= new Map();
    const generation = this.reactionGeneration ?? 0;
    const run = (this.reactionChains.get(key) ?? Promise.resolve()).then(() => {
      if (generation !== (this.reactionGeneration ?? 0)) throw new Error("Reaction cancelled by adapter stop");
      return apply();
    });
    // Recover the tail without hiding failure from this call's caller.
    const tail = run.then(() => {}, () => {});
    this.reactionChains.set(key, tail);
    void tail.then(() => {
      if (this.reactionChains?.get(key) === tail) this.reactionChains.delete(key);
    });
    return run;
  }

  private async setTrackedReaction(chatId: string, messageId: string, emojis: string[], owner: "status" | "other", receivedAt?: number): Promise<void> {
    // A timeout/error can happen after Telegram has applied the request. Never
    // retain the old status-owned proof across an unacknowledged mutation.
    const generation = this.reactionGeneration ?? 0;
    this.rememberReactions(chatId, messageId, [], "unknown", receivedAt);
    await this.bot.api.setMessageReaction(Number(chatId), Number(messageId), this.toReactionList(emojis));
    if (generation === (this.reactionGeneration ?? 0)) this.rememberReactions(chatId, messageId, emojis, owner, receivedAt);
  }

  /**
   * Conditional delivery mutation, serialized with ordinary agent reactions.
   * Only a fresh inbound receipt can establish ownership of an unknown slot.
   * Telegram dates have second precision: a message from the adapter's first
   * partial second may conservatively get no marker. Old/backlogged messages
   * cannot establish ownership after adapter re-creation.
   */
  reactDeliveryStatus(chatId: string, messageId: string, emoji: string | null, receivedAt?: number): Promise<boolean> {
    return this.queueReaction(chatId, messageId, async () => {
      const current = this.telegramReactions?.get(`${chatId}:${messageId}`);
      const freshReceipt = !current && receivedAt !== undefined && Number.isFinite(receivedAt)
        && receivedAt >= (this.reactionTrackingStartedAt ??= Date.now())
        && receivedAt > (this.reactionOwnershipLostThroughAt ?? Number.NEGATIVE_INFINITY);
      if (current?.owner !== "status" && !freshReceipt) return false;
      const next = emoji == null ? [] : [emoji];
      if (current?.emojis.length === next.length && current.emojis.every((e, i) => e === next[i])) return true;
      await this.setTrackedReaction(chatId, messageId, next, "status", freshReceipt ? receivedAt : undefined);
      return true;
    });
  }

  async react(chatId: string, messageId: string, emoji: string, _threadId?: string): Promise<void> {
    await this.queueReaction(chatId, messageId, () => this.setTrackedReaction(chatId, messageId, [emoji], "other"));
  }

  async unreact(chatId: string, messageId: string, emoji: string, _threadId?: string): Promise<void> {
    await this.queueReaction(chatId, messageId, async () => {
      // An explicit ordinary removal may clear its own current emoji. Status
      // cleanup uses reactDeliveryStatus(null), which also checks ownership.
      if (!this.telegramReactions?.get(`${chatId}:${messageId}`)?.emojis.includes(emoji)) return;
      await this.setTrackedReaction(chatId, messageId, [], "other");
    });
  }

  /** Get the last known chatId (group ID for topic mode) */
  private lastChatId: string | null = null;
  getChatId(): string | null { return this.lastChatId; }
  setChatId(chatId: string): void { this.lastChatId = chatId; }

  // #1990: each group's public @username, as last read (null: it has none), and the reads in flight.
  private readonly groupUsernames = new Map<string, { value: string | null; at: number }>();
  private readonly groupUsernameReads = new Map<string, number>();
  private static readonly GROUP_USERNAME_TTL_MS = 60 * 60_000;

  /** #1990: the group's public @username as last read; a missing or stale one starts a background getChat. */
  groupUsername(groupId: string): string | undefined {
    const cached = this.groupUsernames.get(groupId);
    const now = performance.now();
    const reading = this.groupUsernameReads.get(groupId);
    // A read that has not answered in a minute no longer holds the next one back.
    if ((!cached || now - cached.at > TelegramAdapter.GROUP_USERNAME_TTL_MS) && (reading === undefined || now - reading > 60_000)) {
      const chatId = Number(groupId);
      if (Number.isSafeInteger(chatId) && groupId.startsWith("-100")) {
        this.groupUsernameReads.set(groupId, now);
        this.bot.api.getChat(chatId)
          .then(chat => {
            const name = "username" in chat && typeof chat.username === "string" ? chat.username : null;
            this.groupUsernames.set(groupId, { value: name, at: performance.now() });
          })
          .catch(() => { /* not known: links use t.me/c/, which works for members */ })
          .finally(() => { if (this.groupUsernameReads.get(groupId) === now) this.groupUsernameReads.delete(groupId); });
      }
    }
    return cached?.value ?? undefined;
  }

  /** #1990: whether `userId` is in the group now (getChatMember; an error rejects). */
  async isGroupMember(groupId: string, userId: string): Promise<boolean> {
    const chatId = Number(groupId);
    const user = Number(userId);
    if (!Number.isSafeInteger(chatId) || !Number.isSafeInteger(user) || user <= 0) return false;
    const member = await this.bot.api.getChatMember(chatId, user);
    return member.status === "creator" || member.status === "administrator" || member.status === "member"
      || (member.status === "restricted" && member.is_member === true);
  }

  /**
   * Verify a prospective Telegram group/forum binding with the current bot
   * token.  This uses getChat/getMe/getChatMember only; it never starts a
   * second getUpdates consumer and does not mutate the running adapter.
   */
  async verifyBinding(groupId: string, generalChannelId?: string): Promise<import("../types.js").BindingProbe> {
    const chatId = Number(groupId);
    if (!Number.isSafeInteger(chatId)) throw new Error("group id must be a Telegram chat id");
    const chat = await this.bot.api.getChat(chatId);
    const me = this.bot.botInfo ?? await this.bot.api.getMe();
    const member = await this.bot.api.getChatMember(chat.id, me.id);
    const canSend = member.status === "creator"
      || (member.status === "administrator" && member.can_post_messages !== false)
      || member.status === "member"
      || (member.status === "restricted" && member.can_send_messages === true);
    const canManageTopics = member.status === "creator"
      || (member.status === "administrator" && member.can_manage_topics === true);
    if (!canSend) throw new Error("bot lacks permission to send in target group");
    if (generalChannelId && chat.type !== "supergroup") {
      throw new Error("target forum/topic requires a Telegram supergroup");
    }
    if (generalChannelId && !canManageTopics) {
      throw new Error("bot lacks permission to manage Telegram forum topics");
    }
    return {
      group_id: String(chat.id),
      group_name: "title" in chat ? (chat.title ?? null) : ((chat as { username?: string }).username ?? null),
      channel_id: generalChannelId ? String(generalChannelId) : null,
      channel_name: generalChannelId ? "forum topic" : null,
      can_view: true,
      can_send: canSend,
      can_manage_topics: canManageTopics,
    };
  }

  // ── File download ─────────────────────────────────────────────────────────

  /**
   * The stickers of one sticker set (#1226). Telegram stickers are not per chat: any public set can be sent
   * anywhere, so the caller names the set. A sticker has no name of its own; it is "<set> #<n>".
   */
  async listStickers(target: StickerTarget): Promise<StickerList> {
    const set = target.set?.trim();
    if (!set) throw new Error("set is required on Telegram: a sticker set name (the <name> in t.me/addstickers/<name>)");
    const result = await this.bot.api.getStickerSet(set);
    const stickers = (result.stickers ?? []).map((st, i): StickerInfo => ({
      id: st.file_id,
      name: `${result.name} #${i + 1}`,
      emoji_or_tags: st.emoji ?? "",
      format: st.is_animated ? "tgs" : st.is_video ? "webm" : "webp",
      available: true,
      ...(st.thumbnail?.file_id ? { thumbnailId: st.thumbnail.file_id } : {}),
    }));
    return { scope: `set ${result.title || result.name}`, stickers };
  }

  /**
   * A still picture of a sticker: a static sticker is its own picture; an animated or video one has a thumbnail,
   * when Telegram made one. Downloaded here — the file URL carries the bot token, which must not leave the adapter.
   */
  /**
   * #1630: this bot's own profile photo — the smallest size at least 64 px wide — downloaded here (the file URL carries
   * the token); null when it has none.
   */
  async fetchBotAvatar(): Promise<StickerPreview | null> {
    const id = this.getBotUserId();
    if (!id) throw new Error("not started");
    const photos = await this.bot.api.getUserProfilePhotos(Number(id), { limit: 1 });
    const sizes = photos.photos[0];
    if (!sizes?.length) return null;
    const pick = [...sizes].sort((a, b) => a.width - b.width).find(p => p.width >= 64) ?? sizes[sizes.length - 1]!;
    const file = await this.bot.api.getFile(pick.file_id);
    if (!file.file_path) throw new Error("Telegram gave no file for this photo");
    const token = (this.bot as unknown as { token: string }).token;
    return downloadStickerImage(`${this.apiRoot}/file/bot${token}/${file.file_path}`, { fallbackExt: "jpg", maxBytes: 256 * 1024 });
  }

  async fetchStickerPreview(sticker: StickerInfo): Promise<StickerPreview | null> {
    const fileId = sticker.format === "webp" ? sticker.id : sticker.thumbnailId;
    if (!fileId) return null;
    const file = await this.bot.api.getFile(fileId);
    if (!file.file_path) throw new Error("Telegram gave no file for this sticker");
    const token = (this.bot as unknown as { token: string }).token;
    const ext = /\.jpe?g$/i.test(file.file_path) ? "jpg" : /\.png$/i.test(file.file_path) ? "png" : "webp";
    return downloadStickerImage(`${this.apiRoot}/file/bot${token}/${file.file_path}`, { fallbackExt: ext });
  }

  /**
   * The text first (when there is any), then one sendSticker per sticker, in order (#1226). A long text's later
   * chunks go through the queue, so the stickers wait for this chat's queue to drain; each sticker is awaited, and
   * one that Telegram refuses is an error, not a silent gap.
   */
  async sendStickers(chatId: string, stickers: string[], opts?: SendOpts & { text?: string }): Promise<SentMessage> {
    const threadId = opts?.threadId;
    let first: SentMessage | undefined;
    if (opts?.text) {
      first = await this.sendText(chatId, opts.text, opts);
      await this.queue.whenIdle(chatId, threadId);
    }
    for (const sticker of stickers) {
      const msg = await this.bot.api.sendSticker(Number(chatId), sticker, threadOptions(threadId));
      first ??= { messageId: String(msg.message_id), chatId, threadId };
    }
    if (!first) throw new Error("nothing to send");
    return first;
  }

  async downloadAttachment(fileId: string): Promise<string> {
    const file = await this.bot.api.getFile(fileId);
    const filePath = file.file_path;
    if (!filePath) {
      throw new Error(`No file_path returned for fileId: ${fileId}`);
    }

    // Construct the download URL
    const token = (this.bot as unknown as { token: string }).token;
    const url = `${this.apiRoot}/file/bot${token}/${filePath}`;

    // #2959: unique per download — the inbox is shared by every bot on the host.
    const filename = inboxTempName(fileId, filePath.split("/").pop() ?? fileId);
    const localPath = join(this.inboxDir, filename);

    // Download using fetch
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Failed to download file: ${response.status} ${response.statusText}`);
    }

    const { createWriteStream } = await import("node:fs");
    const { pipeline } = await import("node:stream/promises");
    const { Readable } = await import("node:stream");

    const dest = createWriteStream(localPath);
    const body = response.body;
    if (!body) throw new Error("No response body");

    await pipeline(Readable.fromWeb(body as import("stream/web").ReadableStream), dest);

    return localPath;
  }

  // ── Intent-oriented methods ──────────────────────────────────────────────

  async promptUser(chatId: string, text: string, choices: Choice[], opts?: SendOpts): Promise<string> {
    const keyboard = new InlineKeyboard();
    for (const choice of choices) {
      keyboard.text(choice.label, choice.id).row();
    }
    const threadId = opts?.threadId;
    const msg = await this.bot.api.sendMessage(Number(chatId), text, {
      ...threadOptions(threadId),
      reply_markup: keyboard,
    });
    return String(msg.message_id);
  }

  async notifyAlert(chatId: string, alert: AlertData, opts?: SendOpts): Promise<SentMessage> {
    const threadId = opts?.threadId;
    if (alert.choices && (alert.choices.length > 0 || alert.clippedApproval)) {
      const keyboard = buildTelegramAlertKeyboard(alert.choices, alert.type);
      const text = alert.literalText ? alert.message : stripPlaceRefs(alert.message);
      const message = alertPreview(text, TELEGRAM_MAX_LENGTH, alert.clippedApproval);
      // The original offsets may now point into the warning or a different label.
      const links = message === text ? plainTextLinks(message, opts) : undefined;
      const msg = await this.bot.api.sendMessage(Number(chatId), message, {
        ...threadOptions(threadId),
        ...(alert.choices.length ? { reply_markup: keyboard } : {}),
        ...(links ? { entities: links, link_preview_options: { is_disabled: true } } : {}),
      });
      const deliveredThreadId = toThreadId(threadId);
      return {
        messageId: String(msg.message_id),
        chatId,
        // Report the provider-visible delivery address. AgEnD's logical
        // General-topic sentinel ("1") is omitted from Telegram requests, so
        // callback_query.message has no message_thread_id for that destination.
        threadId: deliveredThreadId === undefined ? undefined : String(deliveredThreadId),
      };
    }
    return this.sendText(chatId, alert.message, opts);
  }

  /**
   * Edit an alert's text while KEEPING its inline keyboard.
   *
   * `editMessage` cannot be used for this: it omits `reply_markup`, and the Bot API
   * treats that as "clear the keyboard" — which is precisely how
   * `editMessageRemoveButtons` works. Editing a cancel-button message with it would
   * delete the cancel button.
   */
  async editAlert(chatId: string, messageId: string, alert: AlertData, opts?: SendOpts): Promise<void> {
    const keyboard = buildTelegramAlertKeyboard(alert.choices ?? [], alert.type);
    const text = stripPlaceRefs(alert.message);
    // A prompt's next step is cut as its first post is.
    const message = alert.type === "interactive_prompt" ? alertPreview(text, TELEGRAM_MAX_LENGTH, alert.clippedApproval) : text;
    const links = message === text ? plainTextLinks(message, opts) : undefined;
    await this.editText(Number(chatId), Number(messageId), message, {
      reply_markup: keyboard,
      ...(links ? { entities: links, link_preview_options: { is_disabled: true } } : {}),
    });
  }

  async createTopic(name: string): Promise<number> {
    const chatId = this.getChatId();
    if (!chatId) throw new Error("No chat ID set — cannot create topic");
    const res = await this.bot.api.createForumTopic(Number(chatId), name);
    return res.message_thread_id;
  }

  async deleteTopic(topicId: number | string): Promise<void> {
    // Telegram's General topic is the forum root, not a deletable topic. Refused, never "done": a caller reports what
    // happened (delete_instance's topic_deleted), and silence would read as a deletion.
    if (String(topicId) === "1") throw new Error("the General topic is never deleted");
    const chatId = this.getChatId();
    if (!chatId) throw new Error("the Telegram bot is not connected to its group");
    await this.bot.api.raw.deleteForumTopic({ chat_id: Number(chatId), message_thread_id: Number(topicId) });
  }

  async probeTopicPresence(topicId: number | string): Promise<TopicPresence> {
    const chatId = this.getChatId();
    if (!chatId) return { status: "unknown", reason: "adapter-not-initialized" };
    // AgEnD uses id=1 as the General-topic sentinel. Telegram rejects an
    // explicit message_thread_id=1, but the group root exists when the chat does.
    if (String(topicId) === "1") return { status: "present" };
    // The API-level recovery (installNetworkRecovery) refuses to retry a
    // sendMessage whose outcome is ambiguous, because a real message might
    // already have landed. A zero-width probe has no such cost, so a transport
    // failure gets one more attempt here before it is reported as unknown.
    let result = await this.probeTopicOnce(chatId, topicId);
    if (result.status === "unknown" && result.reason === "transport-failed") {
      await new Promise(resolve => {
        const timer = setTimeout(resolve, TELEGRAM_PROBE_RETRY_MS);
        timer.unref?.();
      });
      result = await this.probeTopicOnce(chatId, topicId);
    }
    return result;
  }

  private async probeTopicOnce(chatId: string, topicId: number | string): Promise<TopicPresence> {
    const key = String(topicId);
    this.probingThreads.add(key);
    try {
      const msg = await this.bot.api.sendMessage(Number(chatId), "\u200B", {
        message_thread_id: Number(topicId),
      });
      await this.bot.api.deleteMessage(Number(chatId), msg.message_id).catch(() => {});
      return { status: "present" };
    } catch (err: unknown) {
      return classifyTelegramProbeError(err, this.botToken);
    } finally {
      this.probingThreads.delete(key);
    }
  }

  topicProbePolicy(): TopicProbePolicy {
    return this.topicProbe;
  }

  /**
   * Passive topology detection. Every outbound call passes through this
   * transformer; when Telegram itself answers a topic-addressed send with
   * "message thread not found", that is the same evidence the probe would
   * have produced — so emit the topic_closed hint the fleet already verifies
   * (handleProviderTopicClosed → one on-demand probe → quarantine only).
   * The response is returned untouched: the delivery still fails as before.
   */
  private installTopicGoneHints(): void {
    if (!this.bot.api.config?.use) return;
    this.bot.api.config.use(async (prev, method, payload, signal) => {
      const res = await prev(method, payload, signal);
      if (!res.ok) this.noteTopicGoneResponse(method, payload as Record<string, unknown>, res.description);
      return res;
    });
  }

  private noteTopicGoneResponse(method: string, payload: Record<string, unknown>, description: string): void {
    if (!TELEGRAM_TOPIC_ADDRESSED_METHODS.has(method)) return;
    const thread = payload.message_thread_id;
    if (thread == null || thread === "" || payload.chat_id == null) return;
    const threadId = String(thread);
    if (!TELEGRAM_TOPIC_GONE.test(description)) return;
    if (this.probingThreads.has(threadId)) return;
    const now = Date.now();
    const last = this.topicGoneHintAt.get(threadId) ?? 0;
    if (now - last < TELEGRAM_TOPIC_GONE_HINT_DEBOUNCE_MS) return;
    this.topicGoneHintAt.set(threadId, now);
    this.emit("topic_closed", { chatId: String(payload.chat_id), threadId });
  }

  // ── Forum topics ───────────────────────────────────────────────────────────────

  async closeForumTopic(threadId: number | string): Promise<void> {
    const chatId = this.getChatId();
    if (!chatId) return;
    try {
      await this.bot.api.closeForumTopic(Number(chatId), Number(threadId));
    } catch {
      // Best-effort — topic may already be closed
    }
  }

  async reopenForumTopic(threadId: number | string): Promise<void> {
    const chatId = this.getChatId();
    if (!chatId) return;
    try {
      await this.bot.api.reopenForumTopic(Number(chatId), Number(threadId));
    } catch {
      // Best-effort — topic may already be open
    }
  }

  async editForumTopic(threadId: number | string, opts: { name?: string; iconCustomEmojiId?: string }): Promise<void> {
    const chatId = this.getChatId();
    if (!chatId) return;
    try {
      await this.bot.api.editForumTopic(Number(chatId), Number(threadId), {
        name: opts.name,
        icon_custom_emoji_id: opts.iconCustomEmojiId,
      });
    } catch {
      // Best-effort — icon change is cosmetic
    }
  }

  async getTopicIconStickers(): Promise<{ customEmojiId: string; emoji: string }[]> {
    const stickers = await this.bot.api.getForumTopicIconStickers();
    return stickers
      .filter((s) => s.custom_emoji_id != null)
      .map((s) => ({ customEmojiId: s.custom_emoji_id!, emoji: s.emoji ?? "" }));
  }
}

/**
 * #1823: a poll as an inline keyboard: its options (laid out as reply buttons are), then one status button — "N
 * answered · ⏳ time left" while open, the closed line after. The status button is inert (POLL_STATUS_CALLBACK).
 */
export function telegramPollKeyboard(poll: PollRender, now: number): Array<Array<{ text: string; callback_data: string }>> {
  const status = poll.closed ? poll.status : `${poll.status} · ⏳ ${pollRemaining(poll.deadline - now)}`;
  const options = poll.closed ? poll.options.map(option => ({ ...option, id: POLL_STATUS_CALLBACK })) : poll.options;
  return [...telegramReplyKeyboard(options), [{ text: status, callback_data: POLL_STATUS_CALLBACK }]];
}

/** Telegram's hard limit per inline keyboard row is 8; cap alerts at 5 (matching Discord) and wrap by display width. */
const TELEGRAM_ALERT_MAX_PER_ROW = 5;
const TELEGRAM_ALERT_ROW_BUDGET = 32;
const TELEGRAM_ALERT_BUTTON_PAD = 4;

/** Approximate monospace/display column width of a button label (CJK/emoji = 2, ASCII = 1). */
function telegramLabelWidth(label: string): number {
  let width = 0;
  for (const ch of label) {
    const cp = ch.codePointAt(0) ?? 0;
    width += cp >= 0x1100 && (
      cp <= 0x115f || cp === 0x2329 || cp === 0x232a ||
      (cp >= 0x2600 && cp <= 0x27bf) ||
      (cp >= 0x2e80 && cp <= 0xa4cf) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe10 && cp <= 0xfe6f) ||
      (cp >= 0xff00 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) ||
      cp >= 0x1f000
    ) ? 2 : 1;
  }
  return width;
}

/**
 * M-5652: lay out alert buttons into Telegram inline-keyboard rows, preserving order and labels.
 * - `login` pickers stay 2 per row (M-3360).
 * - Other alerts pack buttons greedily by display width (max 5 per row, always <= Telegram's 8/row limit).
 */
export function telegramAlertKeyboardRows(
  choices: ReadonlyArray<Choice>,
  alertType?: AlertData["type"],
): Array<Array<{ text: string; callback_data: string }>> {
  if (choices.length === 0) return [];
  if (alertType === "login") {
    const rows: Array<Array<{ text: string; callback_data: string }>> = [];
    for (let i = 0; i < choices.length; i += 2) {
      rows.push(choices.slice(i, i + 2).map((c) => ({ text: c.label, callback_data: c.id })));
    }
    return rows;
  }
  const rows: Array<Array<{ text: string; callback_data: string }>> = [];
  let row: Array<{ text: string; callback_data: string }> = [];
  let used = 0;
  for (const choice of choices) {
    const slot = telegramLabelWidth(choice.label) + TELEGRAM_ALERT_BUTTON_PAD;
    if (row.length > 0 && (row.length >= TELEGRAM_ALERT_MAX_PER_ROW || used + slot > TELEGRAM_ALERT_ROW_BUDGET)) {
      rows.push(row);
      row = [];
      used = 0;
    }
    row.push({ text: choice.label, callback_data: choice.id });
    used += slot;
  }
  if (row.length > 0) rows.push(row);
  return rows;
}

function buildTelegramAlertKeyboard(choices: ReadonlyArray<Choice>, alertType?: AlertData["type"]): InlineKeyboard {
  const keyboard = new InlineKeyboard();
  const rows = telegramAlertKeyboardRows(choices, alertType);
  for (const [index, row] of rows.entries()) {
    if (index > 0) keyboard.row();
    for (const button of row) keyboard.text(button.text, button.callback_data);
  }
  return keyboard;
}

/** Telegram's limit on callback_data. */
const TELEGRAM_CALLBACK_DATA_MAX = 64;
/**
 * #1266: a reply's buttons as an inline keyboard: short labels three to a row, otherwise one per row (a long label
 * is cut to fit a narrow button). A callback over Telegram's 64 bytes is an error, never a silently broken button.
 */
export function telegramReplyKeyboard(buttons: ReadonlyArray<{ id: string; label: string }>): Array<Array<{ text: string; callback_data: string }>> {
  for (const b of buttons) {
    if (Buffer.byteLength(b.id, "utf8") > TELEGRAM_CALLBACK_DATA_MAX) throw new Error(`callback_data over ${TELEGRAM_CALLBACK_DATA_MAX} bytes`);
  }
  const perRow = buttons.every(b => b.label.length <= 18) ? 3 : 1;
  const rows: Array<Array<{ text: string; callback_data: string }>> = [];
  for (let i = 0; i < buttons.length; i += perRow) rows.push(buttons.slice(i, i + perRow).map(b => ({ text: b.label, callback_data: b.id })));
  return rows;
}
