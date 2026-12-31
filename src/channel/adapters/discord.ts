import { SUB_TOPIC_TITLE_MAX, SUB_TOPIC_BRIEF_MAX } from "../../sub-topic.js";
import { DiscordSubTopic } from "./discord-sub-topic.js";
import { downloadEmbedImage } from "../embed-download.js";
import {
  BACKEND_SELECT_CALLBACK_PREFIX,
  CLASSIC_START_BACKEND_SELECT_ID,
  DASHBOARD_CALLBACK_PREFIX,
  DISCORD_PROMPT_SELECT_PREFIX,
  MODEL_SELECT_CALLBACK_PREFIX,
  SECRET_ASK_BUTTON_PREFIX,
  SECRET_ASK_MODAL_PREFIX,
  promptCallbackPattern,
} from "../../prompts/registry.js";
import { nativeHumanOrigin } from "../../human-delivery-receipts.js";
import type { ForwardedMessage } from "../../forwarded-message.js";
import { EventEmitter } from "node:events";
import { CPU_PROFILE_MAX_SECONDS } from "../../cpu-profile.js";
import { slashLock } from "../../command-table.js";
import { randomBytes } from "node:crypto";
import { inboxTempName } from "../inbox-temp-name.js";
import { t } from "../../locale.js";
import { alertPreview, DISCORD_MAX_LENGTH } from "../alert-preview.js";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { createWriteStream } from "node:fs";
import { Agent as UndiciAgent } from "undici";
import {
  Client,
  GatewayIntentBits,
  Partials,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  ApplicationCommandOptionType,
  ChannelType,
  ComponentType,
  PermissionFlagsBits,
  MessageFlags,
  MessageType,
  MessageReferenceType,
  Events,
  Status,
  ActivityType,
  type TextChannel,
  type GuildBasedChannel,
  type Message,
  type MessageReaction,
  type PartialMessageReaction,
  type User,
  type PartialUser,
  type Interaction,
  type ChatInputCommandInteraction,
  type MessageCreateOptions,
} from "discord.js";
import type {
  ChannelAdapter,
  DiscordGuildMemberMatch,
  SendOpts,
  ReplyButtonsOutcome,
  SentMessage,
  Choice,
  AlertData,
  AdapterHealthSnapshot,
  TopicPresence,
  StickerInfo,
  StickerList,
  StickerPreview,
  StickerTarget,
} from "../types.js";
import { downloadStickerImage } from "../sticker-download.js";
import type { AccessManager } from "../access-manager.js";
import { MessageQueue } from "../message-queue.js";
import { splitTextFenceAware, truncatePreview } from "../markdown-chunk.js";
import { isDiscordSnowflake } from "../../provider-probe.js";
import { stripPlaceRefs } from "../../topic-link.js";
import { CROSS_INSTANCE_VISIBILITY_MODES } from "../../cross-instance-notice.js";
import { POLL_STATUS_CALLBACK, type PollRender } from "../../reply-polls.js";
import { replyButtonStatus } from "../reply-button-status.js";
import { protectDiscordClientRetirement, retireDiscordClient } from "./discord-client-retirement.js";
import { ReplyTargetGoneError, StrictReplyRefusedError } from "../message-edit-errors.js";

/**
 * #2281: Discord refused a message over its reply reference: Invalid Form Body (50035), Unknown Message (10008), or
 * "Cannot reply without permission to read message history" (160002 — a channel that denies the bot its history, where
 * a plain message still posts).
 */
function isDiscordReplyRefusal(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return code === 50035 || code === 10008 || code === 160002;
}
/**
 * M-4120: a strict reply's reference refused because its message is gone: Unknown Message (10008), or Invalid Form Body
 * (50035) naming the message reference (MESSAGE_REFERENCE_UNKNOWN_MESSAGE). Another form error is not this.
 */
function isDiscordReplyTargetGone(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return code === 10008 || code === 50035 && /message_reference|unknown message/i.test((err as Error).message ?? "");
}
/** #2897: Unknown Message (10008) or Unknown Channel (10003) — what a delete may treat as already done. */
function isDiscordGone(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return code === 10008 || code === 10003;
}
/** #2897: our own refusal of an id that is not a text channel here (another world's, a category) — "look elsewhere". */
function isDiscordNotHere(err: unknown): boolean {
  const message = String((err as { message?: unknown } | null)?.message ?? "");
  return (err as { code?: unknown } | null)?.code === undefined && /is not a text channel|Cannot send to Discord channel/.test(message);
}

/** A button prompt's text as one Discord message. */
function promptBody(alert: AlertData): { content: string; allowedMentions?: { parse: [] } } {
  const text = alert.literalText ? alert.message : stripPlaceRefs(alert.message);
  // Keep the warning visible even if the cut crosses a spoiler or a code block.
  // Break embedded fences before budgeting the two outer fences and newlines.
  if (!alert.literalText && text.length <= DISCORD_MAX_LENGTH) return { content: text };
  return {
    content: ["```", alertPreview(text.replace(/``(?=`)/g, "``\u200b"), DISCORD_MAX_LENGTH - 8, alert.clippedApproval), "```"].join("\n"),
    allowedMentions: { parse: [] },
  };
}

const GATEWAY_WATCHDOG_INTERVAL_MS = 30_000;
const GATEWAY_STALE_MIN_MS = 180_000;
const GATEWAY_RECONNECT_WAIT_MS = 30_000;
const GATEWAY_MAX_BACKOFF_MS = 5 * 60_000;

/** Curated ClassicBot backends for Discord's native slash-option dropdown. */
export const DISCORD_START_BACKEND_CHOICES = [
  { name: "Claude Code", value: "claude-code" },
  { name: "Kiro CLI", value: "kiro-cli" },
  { name: "Codex", value: "codex" },
  { name: "OpenCode", value: "opencode" },
  { name: "OpenCode 2", value: "opencode2" },
  { name: "Antigravity", value: "antigravity" },
  { name: "Grok Build", value: "grok" },
  { name: "Meta Muse Code", value: "muse" },
] as const;


export interface DiscordAdapterOptions {
  id: string;
  botToken: string;
  accessManager: AccessManager;
  inboxDir: string;
  guildId: string;
  categoryName?: string;
  generalChannelId?: string;
  registerCommands?: boolean;
  /** This fleet's label, appended to the `/login` description. */
  fleetLabel?: string;
  /** Test seams; production callers leave these unset. */
  clientFactory?: () => Client;
  now?: () => number;
  fetchImpl?: typeof fetch;
  watchdogIntervalMs?: number;
  staleThresholdMs?: number;
  reconnectBaseDelayMs?: number;
}

/** Discord's limits: 5 buttons to an action row, 5 rows to a message. */
const BUTTONS_PER_ROW = 5;
const MAX_BUTTON_ROWS = 5;

/**
 * Buttons laid out in rows of five (#1133). One row used to hold them all, and
 * Discord rejects a row of more than five, so a chooser of seven backends
 * could never be posted. More than 25 cannot be shown at all — an
 * error, never a silent truncation.
 */
export function buttonRows(choices: ReadonlyArray<{ id: string; label: string }>): ActionRowBuilder<ButtonBuilder>[] {
  if (choices.length > BUTTONS_PER_ROW * MAX_BUTTON_ROWS) {
    throw new Error(`Discord shows at most ${BUTTONS_PER_ROW * MAX_BUTTON_ROWS} buttons on one message (${choices.length} requested)`);
  }
  const rows: ActionRowBuilder<ButtonBuilder>[] = [];
  for (let i = 0; i < choices.length; i += BUTTONS_PER_ROW) {
    rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(
      choices.slice(i, i + BUTTONS_PER_ROW).map(choice => new ButtonBuilder()
        .setCustomId(choice.id)
        .setLabel(choice.label.slice(0, 80))
        .setStyle(ButtonStyle.Secondary)),
    ));
  }
  return rows;
}

/** M-4302 P2: an ask-for-a-secret's button, and its form (the ask's id follows each prefix). */

/** #1823: the deadline line under a poll's text, and how a closed poll's line is found again. */
function discordPollLine(deadline: number): string {
  return `\n\n⏳ ${t("poll.closes")} <t:${Math.ceil(deadline / 1000)}:R>`;
}
const DISCORD_POLL_LINE = /\n\n⏳ [^\n]*<t:\d+:R>$/;

/**
 * #1823: a poll's components — its options (disabled once closed, each with its count then), and a last row holding
 * one disabled status button ("N answered"; at close the closed line).
 */
export function discordPollRows(poll: PollRender): ActionRowBuilder<ButtonBuilder>[] {
  const rows: ActionRowBuilder<ButtonBuilder>[] = [];
  for (let i = 0; i < poll.options.length; i += BUTTONS_PER_ROW) {
    rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(poll.options.slice(i, i + BUTTONS_PER_ROW).map(o => new ButtonBuilder()
      .setCustomId(o.id).setLabel(o.label.length > 80 ? `${o.label.slice(0, 79)}…` : o.label)
      .setStyle(ButtonStyle.Secondary).setDisabled(poll.closed))));
  }
  rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder()
    .setCustomId(POLL_STATUS_CALLBACK).setLabel(poll.status.slice(0, 80)).setStyle(ButtonStyle.Secondary).setDisabled(true)));
  return rows;
}

/**
 * The click's acknowledgement (#1133). The click itself was acknowledged on
 * arrival (deferUpdate, inside Discord's 3 s window); a notice — why nothing
 * happened — goes to the clicker alone as an ephemeral follow-up.
 */
function privateNotice(interaction: { followUp(options: { content: string; flags: number }): Promise<unknown> }, adapterId: string): (notice?: string) => void {
  let done = false;
  return (notice?: string) => {
    if (done) return;
    done = true;
    if (!notice) return;
    // Never throws into the caller: the fleet's decision is already made.
    Promise.resolve().then(() => interaction.followUp({ content: notice, flags: MessageFlags.Ephemeral }))
      .catch(err => console.warn(`[discord:${adapterId}] could not send a private button notice (${(err as Error).message})`));
  };
}

function selectRows(choices: Choice[]): ActionRowBuilder<StringSelectMenuBuilder>[] {
  const select = new StringSelectMenuBuilder()
    .setCustomId(CLASSIC_START_BACKEND_SELECT_ID)
    .setPlaceholder("Choose a backend")
    .addOptions(choices.map(choice => ({ label: choice.label.slice(0, 100), value: choice.id.slice(0, 100) })));
  return [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select)];
}

/**
 * What a click on a component needs when its message is private. An ephemeral message cannot be fetched from its
 * channel (10008 Unknown Message), so the only way to edit it is through an interaction: the click's own (its token is
 * fresh for 15 minutes) for the clicked message, and the one that posted it for a follow-up.
 */
function privateComponentReplies(interaction: {
  message: { flags?: { has(flag: MessageFlags): boolean } | null };
  channelId: string | null;
  editReply(options: { content?: string; components: ReturnType<typeof buttonRows> | ReturnType<typeof selectRows>; allowedMentions?: { parse: [] }; message?: string }): Promise<{ id: string }>;
  followUp(options: { content: string; flags: number; allowedMentions: { parse: [] }; components: ReturnType<typeof buttonRows> }): Promise<{ id: string }>;
}, callbackData: string): {
  editSelection?: (text: string, choices?: Choice[], format?: "select" | "buttons") => Promise<string>;
  editClicked?: (text: string) => Promise<void>;
  replaceClickedButtons?: (choices: Choice[]) => Promise<void>;
  respondPrivate?: (text: string, choices?: Choice[]) => Promise<SentMessage & { retire: (text: string) => Promise<void> }>;
} {
  const edit = async (text: string, message?: string): Promise<void> => {
    await interaction.editReply({ content: truncatePreview(text, DISCORD_MAX_LENGTH), components: [], allowedMentions: { parse: [] }, ...(message ? { message } : {}) });
  };
  return {
    ...(interaction.message.flags?.has(MessageFlags.Ephemeral) ? {
      editClicked: (text: string) => edit(text),
      ...((callbackData.startsWith(MODEL_SELECT_CALLBACK_PREFIX) || callbackData.startsWith(BACKEND_SELECT_CALLBACK_PREFIX)) ? {
        editSelection: async (text: string, choices?: Choice[], format?: "select" | "buttons") => {
          const components = !choices ? [] : format === "select" ? selectRows(choices) : buttonRows(choices);
          return (await interaction.editReply({ content: truncatePreview(text, DISCORD_MAX_LENGTH), components, allowedMentions: { parse: [] } })).id;
        },
      } : {}),
      // #1610: only the buttons change — the content (a sign-in message) stays as it is.
      replaceClickedButtons: async (choices: Choice[]) => { await interaction.editReply({ components: buttonRows(choices) }); },
    } : {}),
    ...(callbackData.startsWith(DASHBOARD_CALLBACK_PREFIX) ? { respondPrivate: async (text: string, choices?: Choice[]) => {
      const sent = await interaction.followUp({ content: text, flags: MessageFlags.Ephemeral | MessageFlags.SuppressEmbeds, allowedMentions: { parse: [] }, components: choices ? buttonRows(choices) : [] });
      return { chatId: interaction.channelId ?? "", messageId: sent.id, retire: (outcome: string) => edit(outcome, sent.id) };
    } } : {}),
  };
}

/** #1231: a slash command acknowledged this late (of Discord's 3000 ms) gets a log line saying where the time went. */
const SLASH_ACK_SLOW_MS = 1_500;

/**
 * #1235 part 2: the discord.js REST connection survives idle gaps.
 * undici's default keepAliveTimeout is 4 s, so the first deferReply after any
 * pause pays a fresh TLS handshake to discord.com. 60 s keeps one socket
 * warm across typical human command gaps. Best effort, not a ceiling:
 * keepAliveTimeout is the fallback when the server sends no Keep-Alive hint;
 * a hinted idle timeout overrides it (observed: timeout=120 → effective
 * 118 s). keepAliveMaxTimeout stays at undici's default — a maximum
 * server-hinted idle timeout, not a socket-age cap — so no new pinning
 * policy is introduced here. Scoped to this adapter's own REST manager
 * only; the global dispatcher is untouched.
 */
export const DISCORD_REST_KEEP_ALIVE_MS = 60_000;

/**
 * #1235 part 2 R5 (leader decision): one process-lifetime REST dispatcher,
 * shared by every Discord adapter, never closed. Per-adapter teardown was
 * removed deliberately: in locked undici 6.24.1 no public primitive tears
 * down a mid-response-wedged socket (verified: close hangs, destroy and
 * request timeouts settle the request but leave the socket server-visible),
 * so per-adapter close/destroy accounting could never prove what Prism
 * asked. Never closing is no worse than the pre-PR baseline, where the
 * global dispatcher was likewise never closed on stop; idle sockets age
 * out by keep-alive and in-flight requests finish or time out as before.
 */
let sharedRestAgent: UndiciAgent | null = null;
function discordRestAgent(): UndiciAgent {
  if (!sharedRestAgent) {
    sharedRestAgent = new UndiciAgent({ keepAliveTimeout: DISCORD_REST_KEEP_ALIVE_MS });
  }
  return sharedRestAgent;
}

/**
 * A nonce-armed prompt button (`postNonceButtonPrompt`): `<prefix>:<32 hex>:<action>`.
 * Fleet-manager validates these against the prompt that created them.
 */
const NONCE_BUTTON_ID = /^[a-z][a-z-]*:[0-9a-f]{32}:[a-z0-9-]+$/;

/**
 * A slash command description that names its fleet: every AgEnD bot in a
 * guild registers `/login`, and the menu shows them side by side. Discord
 * caps descriptions at 100 characters.
 */
export function withFleetLabel(description: string, label: string | undefined): string {
  if (!label) return description;
  const suffix = ` · ${label}`;
  return description.length + suffix.length <= 100 ? description + suffix : `${description.slice(0, 100 - suffix.length - 1)}…${suffix}`;
}

const DISCORD_SNOWFLAKE = /^\d{5,25}$/;
const DISCORD_AVATAR_HASH = /^(?:a_)?[0-9a-f]{16,64}$/i;
const DISCORD_QUERY_FORBIDDEN = /[\s/?#\u0000-\u001f\u007f]/;
const DISCORD_AVATAR_MAX_BYTES = 64 * 1024;
const DISCORD_AVATAR_TIMEOUT_MS = 2_500;
const AVATAR_MIME_BY_EXT: Record<StickerPreview["ext"], string> = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

/**
 * #5582: classify an admin's Discord member lookup input into a snowflake ID or a guild-scoped @username query.
 * Returns null for empty, overly long, or malformed queries before touching Discord REST.
 */
export function parseDiscordLookupQuery(raw: unknown): { kind: "id"; userId: string } | { kind: "search"; query: string } | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (DISCORD_SNOWFLAKE.test(trimmed)) return { kind: "id", userId: trimmed };
  const query = trimmed.startsWith("@") ? trimmed.slice(1) : trimmed;
  if (query.length < 2 || query.length > 32 || DISCORD_QUERY_FORBIDDEN.test(query)) return null;
  return { kind: "search", query };
}

/**
 * #5582: project a raw Discord REST Guild Member payload into a safe match object. Bots and malformed payloads
 * return null. Avatar URLs are synthesized only from validated Discord IDs and hex hashes; `resolveGuildMember`
 * converts them server-side to bounded `data:` URIs so the web dashboard's `img-src 'self' data: blob:` CSP holds.
 */
export function discordGuildMemberFromRaw(guildId: string, raw: unknown): DiscordGuildMemberMatch | null {
  if (!raw || typeof raw !== "object") return null;
  const m = raw as { nick?: unknown; avatar?: unknown; user?: { id?: unknown; username?: unknown; global_name?: unknown; avatar?: unknown; bot?: unknown } };
  const u = m.user;
  if (!u || typeof u !== "object" || u.bot === true) return null;
  const userId = typeof u.id === "string" && DISCORD_SNOWFLAKE.test(u.id) ? u.id : null;
  const username = typeof u.username === "string" ? u.username.trim() : "";
  if (!userId || !username) return null;
  const nick = typeof m.nick === "string" ? m.nick.trim() : "";
  const globalName = typeof u.global_name === "string" ? u.global_name.trim() : "";
  const displayName = (nick || globalName || username).slice(0, 100);
  const guildHash = typeof m.avatar === "string" && DISCORD_AVATAR_HASH.test(m.avatar) ? m.avatar : null;
  const userHash = typeof u.avatar === "string" && DISCORD_AVATAR_HASH.test(u.avatar) ? u.avatar : null;
  const avatarUrl = guildHash && DISCORD_SNOWFLAKE.test(guildId)
    ? `https://cdn.discordapp.com/guilds/${guildId}/users/${userId}/avatars/${guildHash}.png?size=64`
    : userHash
      ? `https://cdn.discordapp.com/avatars/${userId}/${userHash}.png?size=64`
      : null;
  return { userId, username, displayName, avatarUrl };
}

/**
 * #5582: fetch a validated Discord CDN avatar server-side and encode it as a bounded `data:` URI so the browser
 * never loads external CDN URLs (`img-src 'self' data: blob:`). Returns null on any failure — never fails lookup.
 */
export async function fetchDiscordAvatarDataUrl(cdnUrl: string | null, fetchImpl?: typeof fetch): Promise<string | null> {
  if (!cdnUrl || !cdnUrl.startsWith("https://cdn.discordapp.com/")) return null;
  try {
    const preview = await downloadStickerImage(cdnUrl, {
      maxBytes: DISCORD_AVATAR_MAX_BYTES,
      timeoutMs: DISCORD_AVATAR_TIMEOUT_MS,
      fetchImpl,
    });
    const mime = AVATAR_MIME_BY_EXT[preview.ext];
    return `data:${mime};base64,${preview.bytes.toString("base64")}`;
  } catch {
    return null;
  }
}

export class DiscordAdapter extends EventEmitter implements ChannelAdapter {
  suggestReplies?: ChannelAdapter["suggestReplies"];
  readonly type = "discord";
  readonly topology = "channels" as const;
  readonly id: string;

  private client: Client;
  private readonly clientFactory: () => Client;
  private readonly now: () => number;
  private readonly fetchImpl?: typeof fetch;
  private readonly watchdogIntervalMs: number;
  private readonly staleThresholdMs: number;
  private readonly reconnectBaseDelayMs: number;
  private desiredRunning = false;
  /** #2482: edits refused since the last stop (only the first is logged). */
  private stoppedEditFailures = 0;
  private lifecycleEpoch = 0;
  private clientGeneration = 0;
  private reconnectPromise: Promise<void> | null = null;
  private watchdogTimer: ReturnType<typeof setInterval> | null = null;
  private lastWatchdogTickAt = 0;
  private generationReadyAt = 0;
  private generationNonReadySince = 0;
  /**
   * When the current generation's first connect began (0 = none in flight): its login is running, or it has logged
   * in and is still receiving its guilds — discord.js resolves login() on READY, but isReady() only once every guild
   * arrived (up to 15 s). An outbound request waits for such a generation instead of rebuilding it (#2642).
   */
  private firstConnectSince = 0;
  private readonly firstReadyWaiters = new Set<() => void>();
  private shardNonReadySince = new Map<number, number>();
  private previousHeartbeatAck = new Map<number, number>();
  private observedHeartbeatInterval = new Map<number, number>();
  private healthStatus: AdapterHealthSnapshot["status"] = "stopped";
  private lastDispatchAt: number | null = null;
  private lastReconnectAt: number | null = null;
  private lastReconnectReason: string | null = null;
  private reconnectCount = 0;
  private botToken: string;
  private accessManager: AccessManager;
  private inboxDir: string;
  private guildId: string;
  private openChannels = new Set<string>();
  private categoryName: string;
  private generalChannelId?: string;
  private registerCommands: boolean;
  private fleetLabel: string | undefined;
  private queue: MessageQueue;
  private lastChatId: string | null = null;
  private attachmentUrls = new Map<string, string>();
  /** #2551: recent messages a bot wrote (ids), so a reply to one pings its author explicitly (repliedUser). */
  private botAuthored = new Set<string>();
  private categoryIdPromise?: Promise<string>;

  constructor(opts: DiscordAdapterOptions) {
    super();
    this.id = opts.id;
    this.botToken = opts.botToken;
    this.accessManager = opts.accessManager;
    this.inboxDir = opts.inboxDir;
    this.guildId = opts.guildId;
    this.categoryName = opts.categoryName ?? "AgEnD Agents";
    this.generalChannelId = opts.generalChannelId;
    this.registerCommands = opts.registerCommands !== false;
    this.fleetLabel = opts.fleetLabel;
    this.fetchImpl = opts.fetchImpl;

    mkdirSync(this.inboxDir, { recursive: true, mode: 0o700 });

    this.clientFactory = opts.clientFactory ?? (() => this.buildClient());
    this.now = opts.now ?? Date.now;
    this.watchdogIntervalMs = opts.watchdogIntervalMs ?? GATEWAY_WATCHDOG_INTERVAL_MS;
    this.staleThresholdMs = opts.staleThresholdMs ?? GATEWAY_STALE_MIN_MS;
    this.reconnectBaseDelayMs = opts.reconnectBaseDelayMs ?? 5_000;
    this.client = this.clientFactory();

    this.queue = new MessageQueue({
      send: async (chatId, threadId, text) => {
        const channel = await this._fetchTextChannel(threadId ?? chatId);
        const msg = await channel.send(text);
        return { messageId: msg.id };
      },
      edit: async (chatId, messageId, text) => {
        const channel = await this._fetchTextChannel(chatId);
        const msg = await channel.messages.fetch(messageId);
        await msg.edit(text);
      },
      sendFile: async (chatId, threadId, filePath) => {
        const channel = await this._fetchTextChannel(threadId ?? chatId);
        const msg = await channel.send({ files: [filePath] });
        return { messageId: msg.id };
      },
    });

    this.registerClientHandlers(this.client, this.clientGeneration);
  }

  private buildClient(): Client {
    return new Client({
      intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildMessageReactions,
      ],
      // Events for messages/reactions created before this process started are partial.
      partials: [Partials.Message, Partials.Reaction, Partials.User],
      // #1235 part 2: the shared process-lifetime dispatcher.
      rest: { agent: discordRestAgent() },
    });
  }

  /**
   * An id that is positively another platform's, not merely "not a snowflake".
   *
   * Discord ids are 17-20 digit snowflakes, so a NUMERIC id outside that range
   * cannot name anything here — a Telegram group id (negative) or a Telegram
   * chat/forum-topic id (short) are the two shapes seen live. Sending either
   * produces DiscordAPIError 10003 "Unknown Channel", which says nothing about
   * the real mistake: an id from another channel world reached this adapter.
   *
   * Deliberately NOT "reject everything that is not a snowflake". Only a
   * positive identification is evidence; a non-numeric id proves nothing about
   * which world it came from, and rejecting those would change this adapter's
   * contract for ids that already behave correctly today.
   */
  private static foreignWorldId(id: string): string | null {
    if (/^-\d+$/.test(id)) return "a Telegram group id (negative numbers are not Discord snowflakes)";
    if (/^\d{1,16}$/.test(id)) return "a Telegram chat or forum topic id (too short for a Discord snowflake)";
    return null;
  }

  private async _fetchTextChannel(channelId: string): Promise<TextChannel> {
    const foreign = DiscordAdapter.foreignWorldId(channelId);
    if (foreign) {
      throw new Error(
        `Cannot send to Discord channel ${JSON.stringify(channelId)}: it is ${foreign}. `
        + "A chat id from another channel world was routed to the Discord adapter.",
      );
    }
    const client = await this.readyClient();
    const channel = await client.channels.fetch(channelId);
    if (!channel?.isTextBased()) {
      throw new Error(`Channel ${channelId} is not a text channel`);
    }
    return channel as TextChannel;
  }

  private registerClientHandlers(client: Client, generation: number): void {
    protectDiscordClientRetirement(client, error => this.reportRetiredSocketError(error));
    // Client/shard errors (WebSocket hiccups, gateway resumes, etc.). discord.js
    // auto-reconnects; we just need a listener so Node's EventEmitter doesn't
    // rethrow on "error" — without one it surfaces as an uncaughtException and
    // the process-level handler tears down the whole fleet (the built-in adapter
    // shares the fleet process).
    client.on("error", (err) => {
      if (!this.isCurrentClient(client, generation)) return;
      console.warn(`[discord:${this.id}] client error: ${(err as Error)?.message ?? err}`);
      this.healthStatus = "retrying";
      this.emitHealthChanged();
    });
    client.on("shardError", (err, shardId) => {
      if (!this.isCurrentClient(client, generation)) return;
      console.warn(`[discord:${this.id}] shard ${shardId} error: ${(err as Error)?.message ?? err}`);
      this.healthStatus = "retrying";
      this.emitHealthChanged();
    });
    client.on("shardReconnecting", (shardId) => {
      if (!this.isCurrentClient(client, generation)) return;
      this.healthStatus = "retrying";
      console.warn(`[discord:${this.id}] shard ${shardId} reconnecting`);
    });
    client.on("shardResume", (shardId, replayedEvents) => {
      if (!this.isCurrentClient(client, generation)) return;
      this.healthStatus = "connected";
      this.shardNonReadySince.delete(shardId);
      console.info(`[discord:${this.id}] shard ${shardId} resumed (${replayedEvents} replayed event(s))`);
    });
    client.on("shardReady", (shardId) => {
      if (!this.isCurrentClient(client, generation)) return;
      this.healthStatus = "connected";
      this.shardNonReadySince.delete(shardId);
    });
    client.on("shardDisconnect", (event, shardId) => {
      if (!this.isCurrentClient(client, generation)) return;
      this.healthStatus = "retrying";
      // 4014: the application has not been granted an intent it asks for (Message Content) — a setting in the developer
      // portal, not a transient error; recorded so the connection's status can say what to do (#1519 P3).
      if (event.code === 4014) { this.lastReconnectReason = "Used disallowed intents (4014)"; this.emitHealthChanged(); }
      this.shardNonReadySince.set(shardId, this.now());
      console.warn(`[discord:${this.id}] shard ${shardId} disconnected (${event.code}: ${event.reason || "no reason"})`);
    });
    client.on("invalidated", () => {
      if (!this.isCurrentClient(client, generation)) return;
      console.warn(`[discord:${this.id}] gateway session invalidated; rebuilding client`);
      void this.reconnectGateway("gateway session invalidated").catch(() => {});
    });
    client.on("raw", (packet) => {
      if (!this.isCurrentClient(client, generation)) return;
      if ((packet as { t?: unknown }).t) this.lastDispatchAt = this.now();
    });
    client.once(Events.ClientReady, () => void this.handleClientReady(client, generation));

    // Reactions on the bot's messages, as inbound events (#408). Both add and remove
    // are reported so an agent can see an approval being withdrawn.
    const onReaction = async (
      reaction: MessageReaction | PartialMessageReaction,
      user: User | PartialUser,
      action: "add" | "remove",
    ): Promise<void> => {
      try {
        // Partial reaction — the message is not in cache, which is every message
        // from before this process started. Fetch before reading .message.
        if (reaction.partial) {
          try { await reaction.fetch(); } catch { return; }
        }
        if (!this.isCurrentClient(client, generation)) return;
        if (user.id === client.user?.id) return; // our own reaction
        // Other bots' reactions are DELIVERED on purpose: agents react to each
        // other's messages as signals (agent A 👍 → agent B sees it). The noise
        // this used to guard against — sibling AgEnD bots stamping the
        // delivery-status ladder — is filtered downstream by reactor and
        // configured status emoji (FleetManager.isOwnStatusReaction).
        const message = reaction.message;
        // Only reactions on OUR messages are meaningful as agent signals; a user
        // reacting to another user's message is chatter.
        if (message.author?.id && message.author.id !== client.user?.id) return;
        if (message.guildId && message.guildId !== this.guildId && !this.openChannels.has(message.channelId)) return;

        this.emitFromClient(client, generation, "reaction", {
          source: "discord",
          adapterId: this.id,
          chatId: this.guildId,
          threadId: message.channelId,
          messageId: message.id,
          userId: user.id,
          isBot: user.bot === true,
          username: ("username" in user ? user.username : null) ?? user.id,
          emoji: reaction.emoji.name ?? reaction.emoji.toString(),
          ...(reaction.emoji.id ? { emojiId: reaction.emoji.id } : {}),
          action,
          timestamp: new Date(),
        });
      } catch (err) {
        // Same containment as the other handlers: a throw here would become an
        // unhandledRejection.
        console.warn(`[discord] reaction ${action} handler error (${(err as Error).message})`);
      }
    };
    client.on("messageReactionAdd", (reaction, user) => void onReaction(reaction, user, "add"));
    client.on("messageReactionRemove", (reaction, user) => void onReaction(reaction, user, "remove"));
    // #2940: a message deleted in a channel this bot sees (its id only: the message may not be cached — Partials.Message).
    // The fleet takes a chat-log line recorded for it out again (a bot's deleted status bubble, a person's deleted line).
    const onDeleted = (id: string, channelId: string) => {
      try { this.emit("message_deleted", { messageId: id, channelId }); }
      catch (err) { console.warn(`[discord] message delete handler error (${(err as Error).message})`); }
    };
    client.on("messageDelete", (msg) => onDeleted(msg.id, msg.channelId));
    client.on("messageDeleteBulk", (msgs, channel) => { for (const id of msgs.keys()) onDeleted(id, channel.id); });

    client.on("messageCreate", async (msg: Message) => {
      try {
      if (!this.isCurrentClient(client, generation)) return;
      if (msg.author.id === client.user?.id) return; // Ignore own messages
      if (!msg.guildId) return;
      if (msg.guildId !== this.guildId) {
        if (!this.openChannels.has(msg.channelId)) return;
        // Allowed: an open classic channel in a non-primary guild.
      }

      const userId = msg.author.id;

      // Access control moved to fleet-manager to allow classic channels for all users

      const chatId = this.guildId;
      const threadId = msg.channelId;
      const messageId = msg.id;
      const username = msg.author.username;
      const humanOriginalBody = msg.content;
      // A human author on a system event (for example a thread title) is not
      // proof of authored consent. Keep ordinary routing separate from receipts.
      const humanOrigin = msg.system === false && (msg.type === MessageType.Default || msg.type === MessageType.Reply)
        ? nativeHumanOrigin("discord", this.id, userId, username, msg.author.bot, messageId, undefined, {kind:"guild",id:msg.guildId,roomId:msg.channelId}) : undefined;
      let text = msg.content;

      // Handle forwarded messages (messageSnapshots) and embeds.
      //
      // NOT gated on empty content: a forward WITH a comment used to skip this
      // block entirely, silently dropping the forwarded text and images. The
      // forwarded payload matters regardless of whether the forwarder added
      // their own words.
      const forwarded: ForwardedMessage[] = [];
      // Images that arrive as embeds rather than attachments — a forwarded
      // image is often re-materialized by Discord as an embed of type "image".
      // Only that type: "rich"/"link" (link previews) and "video"/"gifv" are
      // not images and must not be downloaded as such.
      const embedImageUrls: string[] = [];
      const collectImageEmbeds = (embeds: readonly any[] | undefined): void => {
        for (const e of embeds ?? []) {
          const type = e?.data?.type ?? e?.type;
          if (type !== "image") continue;
          const url = e?.url ?? e?.data?.url ?? e?.thumbnail?.url;
          if (typeof url === "string" && url && !embedImageUrls.includes(url)) {
            embedImageUrls.push(url);
          }
        }
      };

      const messageSnapshots = (msg as any).messageSnapshots;
      if (messageSnapshots?.size > 0) {
        // Keep this diagnostic structural only: forwarded content and signed CDN
        // URLs may be private. It is deliberately JSON so reports from differing
        // discord.js versions are directly comparable without logging payloads.
        console.debug(`[discord] forwarded payload structure: ${JSON.stringify({
          messageSnapshots: [...messageSnapshots.values()].map((value: any) => {
            const snapshot = value?.message ?? value;
            return {
              shape: value?.message ? "api-wrapper" : "discordjs-message",
              attachments: snapshot?.attachments?.size ?? snapshot?.attachments?.length ?? 0,
              embeds: snapshot?.embeds?.length ?? 0,
              embedTypes: (snapshot?.embeds ?? []).map((embed: any) => embed?.data?.type ?? embed?.type ?? null),
            };
          }),
          outerEmbeds: msg.embeds.map((embed: any) => embed?.data?.type ?? embed?.type ?? null),
        })}`);

        for (const [, value] of messageSnapshots) {
          // The Discord gateway API uses { message: APIMessageSnapshotFields },
          // but discord.js unwraps that layer while constructing Message and
          // stores MessageSnapshot values directly in messageSnapshots. Accept
          // the raw wrapper too for compatibility with hand-built integrations.
          const snapshot = value?.message ?? value, parts: string[] = [];
          if (snapshot?.content) parts.push(snapshot.content);
          if (snapshot?.embeds?.length) {
            collectImageEmbeds(snapshot.embeds);
            for (const e of snapshot.embeds) {
              if (e.title) parts.push(e.title);
              if (e.description) parts.push(e.description);
            }
          }
          // Discord says when it was written, never by whom.
          const at = Number(snapshot?.createdTimestamp ?? Date.parse(snapshot?.timestamp ?? ""));
          forwarded.push({ text: parts.join("\n"), ...(Number.isFinite(at) && at > 0 ? { sentAt: new Date(at) } : {}) });
          // Forward attachments (images, files) into the main message
          if (snapshot?.attachments?.size > 0) {
            for (const [, att] of snapshot.attachments) {
              msg.attachments.set(att.id, att);
            }
          }
        }
      }
      // Do not collect images from the outer message's embeds. Discord creates
      // those automatically for ordinary image URLs, and treating them as
      // attachments would download content the user only linked. Forwarded
      // images are collected exclusively from messageSnapshots above.

      // M-5992: what was forwarded goes beside the typed text, never into it: the Fleet shows it to the agent as a quote.
      if (!forwarded.length && !text && msg.embeds.length > 0) {
        // Rich embeds (links, bot messages, etc.)
        const parts: string[] = [];
        for (const e of msg.embeds) {
          if (e.title) parts.push(e.title);
          if (e.description) parts.push(e.description);
          if (e.fields?.length) {
            for (const f of e.fields) parts.push(`${f.name}: ${f.value}`);
          }
        }
        if (parts.length > 0) text = parts.join("\n");
      }
      const isBotMessage = msg.author.bot;

      // Collect attachments
      const attachments = msg.attachments.map((att) => ({
        kind: (att.contentType?.startsWith("image/") ? "photo"
          : att.contentType?.startsWith("video/") ? "video"
          : att.contentType?.startsWith("audio/") ? "audio"
          : "document") as "photo" | "video" | "audio" | "document",
        fileId: att.id,
        mime: att.contentType ?? undefined,
        size: att.size,
        filename: att.name ?? undefined,
      }));

      // A Discord reply carries only the referenced message id on the new
      // message. Fetch the original so image attachments are delivered with
      // the reply rather than reducing the reference to text alone. Keep this
      // limited to real attachments: ordinary URL auto-embeds must not become
      // downloads (the same policy as the outer message above).
      let replyToText: string | undefined, replyToAuthorId: string | undefined, replyToChain = false;
      // Discord specifies omitted type as Default; explicit Forward/unknown types never address.
      // https://docs.discord.com/developers/resources/message#message-reference-structure
      const replyReference = (msg.reference?.type === undefined || msg.reference.type === MessageReferenceType.Default) ? msg.reference : undefined;
      if (replyReference?.messageId) {
        try {
          const ref = await msg.fetchReference();
          // #2646: a reply to a forward — the forward's own content and embeds are empty; what it carries is in its
          // messageSnapshots (the same shapes the outer message reads above). Its text and image attachments come
          // from there. The forward itself still addresses nothing (#2577): only this explicit reply does.
          const refSnapshots = [...((ref as any).messageSnapshots?.values?.() ?? [])].map((value: any) => value?.message ?? value);
          const forwardedText = refSnapshots.flatMap((snapshot: any) => [
            snapshot?.content,
            ...(snapshot?.embeds ?? []).flatMap((e: any) => [e?.title, e?.description]),
          ]).filter((part: unknown): part is string => typeof part === "string" && part.length > 0).join("\n");
          for (const snapshot of refSnapshots) collectImageEmbeds(snapshot?.embeds);
          replyToText = ref.content || forwardedText || ref.embeds?.[0]?.description || undefined;
          // #2551: who the reply answers (a bot's reply to our bot's message is addressed to it), and whether that
          // message itself answered a bot or this sender — then this is a chain of bots answering each other, not one
          // hop. Its own reply target: the user it pinged, else read once (a reply to a deleted message: not a chain).
          replyToAuthorId = ref.author?.id || undefined;
          if (ref.reference?.messageId && (ref.reference.type === undefined || ref.reference.type === MessageReferenceType.Default)) {
            let parent = ref.mentions?.repliedUser ?? null;
            if (!parent) { try { parent = (await ref.fetchReference()).author ?? null; } catch { parent = null; } }
            replyToChain = !!parent && (parent.bot === true || parent.id === userId);
          }
          const refAttachments = [ref.attachments, ...refSnapshots.map((snapshot: any) => snapshot?.attachments)]
            .flatMap((list: any) => [...(list?.values?.() ?? [])]);
          for (const att of refAttachments) {
            if (!att.contentType?.startsWith("image/")) continue;
            if (!attachments.some(existing => existing.fileId === att.id)) {
              attachments.push({
                kind: "photo",
                fileId: att.id,
                mime: att.contentType,
                size: att.size,
                filename: att.name ?? undefined,
              });
            }
            this.attachmentUrls.set(att.id, att.url);
          }
        } catch { /* deleted message or no permission */ }
      }

      // Embed images become synthetic photo attachments so the normal download
      // path (attachment-handler → downloadAttachment → image_path) serves them
      // without knowing where the bytes came from. Their synthetic ids are
      // registered in attachmentUrls exactly like real attachment ids.
      embedImageUrls.forEach((url, i) => {
        const base = url.split("/").pop()?.split("?")[0] ?? "image";
        const ext = base.includes(".") ? base.slice(base.lastIndexOf(".") + 1).toLowerCase() : "";
        const fileId = `embed-img-${messageId}-${i}`;
        attachments.push({
          kind: "photo",
          fileId,
          mime: ext ? `image/${ext === "jpg" ? "jpeg" : ext}` : undefined,
          size: 0, // unknown — embeds carry no byte size
          filename: base,
        });
        this.attachmentUrls.set(fileId, url);
      });

      if (isBotMessage) {
        this.botAuthored.add(messageId);
        while (this.botAuthored.size > 1000) this.botAuthored.delete(this.botAuthored.values().next().value!);
      }
      // Store attachment URLs for later download
      for (const att of msg.attachments.values()) {
        this.attachmentUrls.set(att.id, att.url);
      }
      while (this.attachmentUrls.size > 1000) {
        const first = this.attachmentUrls.keys().next().value;
        if (first) this.attachmentUrls.delete(first);
        else break;
      }

      this.emitFromClient(client, generation, "message", {
        source: "discord",
        adapterId: this.id,
        chatId,
        threadId,
        messageId,
        userId,
        username,
        text,
        timestamp: msg.createdAt,
        isBotMessage,
        humanOriginalBody,
        ...(forwarded.length ? { forwarded } : {}),
        ...(humanOrigin && !msg.webhookId && !messageSnapshots?.size && !msg.reference?.type && msg.channel?.type === ChannelType.PublicThread
          ? { discordThreadText: true } : {}),
        humanOrigin,
        attachments: attachments.length > 0 ? attachments : undefined,
        replyTo: replyReference?.messageId ?? undefined,
        replyToText,
        ...(replyToAuthorId ? { replyToAuthorId } : {}),
        ...(replyToChain ? { replyToChain: true } : {}),
      });
      } catch (err) {
        // A throw here would become an unhandledRejection → process.exit(1) for
        // the whole fleet. Contain it like the interactionCreate handler does.
        console.warn(`[discord] messageCreate handler error (${(err as Error).message})`);
      }
    });

    // Handle button interactions and slash commands
    // Trust boundary: interaction responses can throw DiscordAPIError[10062] if the
    // interaction expires (>3s). Catch to prevent crashing the entire daemon.
    client.on("interactionCreate", async (interaction: Interaction) => {
      try {
        if (!this.isCurrentClient(client, generation)) {
          // A replaced client is destroyed, so this should never fire; if it
          // does, the click is not lost without a trace (#1133).
          console.info(`[discord:${this.id}] ignored an interaction on a replaced gateway client`);
          return;
        }
        if (interaction.isAutocomplete?.() && interaction.commandName === "q") {
          const choices = interaction.guildId && !interaction.user.bot
            ? this.suggestReplies?.(interaction.guildId, interaction.channelId, interaction.user.id) ?? [] : [];
          const query = interaction.options.getFocused().toLowerCase();
          await interaction.respond(choices.filter(c => c.name.toLowerCase().includes(query)));
          return;
        }
        // Buttons: acknowledge IMMEDIATELY, before any guild/channel filtering.
        // A button has a 3s ack window; any early return (unknown guild/channel)
        // or a downstream no-op (e.g. the cancel button was already cleared) would
        // otherwise leave it unacknowledged and Discord shows "interaction failed /
        // expired" right away. deferUpdate is a no-op edit, safe even if we then
        // decide not to act on it.
        // Secret buttons only point to the dashboard. Ignore fields from pre-upgrade modals.
        if (interaction.isButton() && typeof interaction.customId === "string" && interaction.customId.startsWith(SECRET_ASK_BUTTON_PREFIX)) {
          const id = interaction.customId.slice(SECRET_ASK_BUTTON_PREFIX.length);
          let answered = false;
          const heard = this.emitFromClient(client, generation, "secret_request_click", {
            id, userId: interaction.user.id,
            notice: (text: string) => {
              answered = true;
              void interaction.reply({ content: text, flags: MessageFlags.Ephemeral }).catch(() => {});
            },
          });
          if (!heard || !answered) { try { await interaction.deferUpdate(); } catch { /* expired */ } }
          return;
        }
        if (typeof interaction.isModalSubmit === "function" && interaction.isModalSubmit() && typeof interaction.customId === "string" && interaction.customId.startsWith(SECRET_ASK_MODAL_PREFIX)) {
          await interaction.reply({ content: t("secret.ask_gone"), flags: MessageFlags.Ephemeral }).catch(() => {});
          return;
        }
        if (interaction.isButton()) {
          try { await interaction.deferUpdate(); } catch { /* already acknowledged / unknown interaction */ }
          // Act on buttons from the primary guild or a known open channel, and
          // on nonce-armed prompts from anywhere (#1131): a slash command is
          // accepted from other guilds, so the prompt it posts there must be
          // clickable. Fleet-manager checks those fail-closed — nonce, chat,
          // message and fleet admin. Anything else is dropped, with a log line.
          if (interaction.guildId !== this.guildId && !this.openChannels.has(interaction.channelId ?? "")
            && !NONCE_BUTTON_ID.test(interaction.customId)
            && !promptCallbackPattern(BACKEND_SELECT_CALLBACK_PREFIX, /[0-9a-f]{12}:[01]$/).test(interaction.customId)) {
            console.info(`[discord:${this.id}] ignored a button outside the primary guild (guild ${interaction.guildId ?? "none"}, channel ${interaction.channelId ?? "none"})`);
            return;
          }
          this.emitFromClient(client, generation, "callback_query", {
            humanOrigin: nativeHumanOrigin("discord", this.id, interaction.user.id, interaction.user.username, interaction.user.bot, null,
              { anchor: interaction.message.id, event: interaction.id }, interaction.guildId?{kind:"guild",id:interaction.guildId,roomId:interaction.channelId??""}:undefined),
            callbackData: interaction.customId,
            chatId: interaction.guildId ? this.guildId : interaction.channelId,
            threadId: interaction.guildId ? interaction.channelId : undefined,
            messageId: interaction.message.id,
            clickedText: interaction.message.content,
            clickedButtonPresent: interaction.message.components?.some(row =>
              row.type === ComponentType.ActionRow && row.components.some(button =>
                button.type === ComponentType.Button && button.customId === interaction.customId)),
            userId: interaction.user.id,
            username: interaction.user.username,
            ack: privateNotice(interaction, this.id),
            ...privateComponentReplies(interaction, interaction.customId),
          });
          return;
        }

        // Select menus use the selected option value as the callback payload.
        // Acknowledge before routing for the same 3-second constraint as buttons.
        if (interaction.isStringSelectMenu()) {
          try { await interaction.deferUpdate(); } catch { /* already acknowledged / unknown interaction */ }
          // `/start` is allowed in configured secondary guilds, but its channel
          // is not in openChannels until AFTER the selection creates a Classic
          // instance. Let this one coordinator-owned menu through; fleet-manager
          // still validates its nonce, channel and initiating user. Other select
          // menus retain the normal primary/open-channel boundary.
          if (interaction.customId !== CLASSIC_START_BACKEND_SELECT_ID
            && interaction.guildId !== this.guildId
            && !this.openChannels.has(interaction.channelId ?? "")) return;
          const callbackData = interaction.values[0];
          if (!callbackData) return;
          this.emitFromClient(client, generation, "callback_query", {
            callbackData,
            chatId: interaction.guildId ? this.guildId : interaction.channelId,
            threadId: interaction.guildId ? interaction.channelId : undefined,
            messageId: interaction.message.id,
            userId: interaction.user.id,
            ack: privateNotice(interaction, this.id),
            ...privateComponentReplies(interaction, callbackData),
          });
          return;
        }

        if (interaction.guildId !== this.guildId) {
          // Slash commands are let through to fleet-manager, which decides (src/slash-authz.ts): another
          // guild's command is only honoured for a registered ClassicBot channel or `/start`, and a DM never.
          if (!interaction.isChatInputCommand() && !this.openChannels.has(interaction.channelId ?? "")) return;
        }

        if (interaction.isChatInputCommand()) {
          // #1231: acknowledge FIRST. Discord gives a slash command 3 seconds
          // from its creation to be acknowledged, and part of that is already
          // gone in delivery; nothing that can wait may run before the defer.
          // Only what decides the KIND of acknowledgement is read first.
          const receivedAt = this.now();
          // /update progress must survive the fleet process restart. A public
          // bot message can be re-fetched and edited by the new process;
          // Discord ephemeral interaction replies cannot.
          const ephemeral = interaction.commandName !== "chat" && interaction.commandName !== "q" && interaction.commandName !== "update"
            && !(interaction.commandName === "restart" && interaction.options.getString("mode") === "full");
          try {
            await interaction.deferReply(ephemeral ? { flags: MessageFlags.Ephemeral } : {});
          } catch (err) {
            this.reportSlashDeferFailure(interaction, err, receivedAt);
            return;
          }
          this.noteSlashAckTiming(interaction, receivedAt);
          const channelName = interaction.channel && "name" in interaction.channel ? (interaction.channel.name ?? "") : "";
          const username = interaction.user.username;
          if (interaction.commandName === "chat") {
            const text = interaction.options.getString("message") ?? "";
            this.emitFromClient(client, generation, "slash_command", {
              command: "chat",
              channelId: interaction.channelId,
              channelName,
              guildId: interaction.guildId ?? undefined,
              userId: interaction.user.id,
              username,
              humanOrigin: nativeHumanOrigin("discord", this.id, interaction.user.id, username, interaction.user.bot, null, { anchor: "", event: interaction.id }, interaction.guildId?{kind:"guild",id:interaction.guildId,roomId:interaction.channelId??""}:undefined),
              text,
              respond: (reply: string) => this.slashRespond(interaction, [async () => (await interaction.editReply(reply)).id]),
            });
          } else {
            // Extract options as key-value pairs for fleet-manager
            const options: Record<string, string | boolean | number> = {};
            for (const opt of interaction.options.data) {
              options[opt.name] = opt.value as string | boolean | number;
            }
            this.emitFromClient(client, generation, "slash_command", {
              command: interaction.commandName,
              ...(interaction.commandName === "subtopic" ? { guildText: interaction.channel?.type === ChannelType.GuildText } : {}),
              channelId: interaction.channelId,
              channelName,
              guildId: interaction.guildId ?? undefined,
              userId: interaction.user.id,
              username,
              humanOrigin: nativeHumanOrigin("discord", this.id, interaction.user.id, username, interaction.user.bot, null, { anchor: "", event: interaction.id }, interaction.guildId?{kind:"guild",id:interaction.guildId,roomId:interaction.channelId??""}:undefined),
              options,
              respond: (reply: string) => this.slashRespond(interaction, this._replySteps(interaction, reply)),
              dismissResponse: async () => {
                try { await interaction.deleteReply(); } catch { /* interaction may already be gone */ }
              },
              respondButtons: async (text: string, choices: Choice[]) => {
                const sent = await interaction.editReply({ content: text, components: buttonRows(choices), allowedMentions: { parse: [] } });
                return sent.id;
              },
              // The reply is ephemeral: a channel fetch cannot see it (10008), only this interaction can edit it.
              retireButtons: async (text: string) => {
                await interaction.editReply({ content: truncatePreview(text, DISCORD_MAX_LENGTH), components: [], allowedMentions: { parse: [] } });
              },
              respondChoices: async (text: string, choices: Choice[]) => {
                try {
                  const message = await interaction.editReply({ content: text, components: selectRows(choices) });
                  return message.id;
                } catch {
                  return undefined;
                }
              },
            });
          }
        }
      } catch (err) {
        console.warn(`[discord] interactionCreate error (${(err as Error).message})`);
      }
    });

    // Handle channel deletion (equivalent to topic_closed)
    client.on("guildCreate", (guild) => {
      if (!this.isCurrentClient(client, generation)) return;
      this.emitFromClient(client, generation, "new_group_detected", {
        groupId: guild.id,
        groupTitle: guild.name,
        source: "discord",
      });
    });

    client.on("channelDelete", (channel) => {
      if (!this.isCurrentClient(client, generation)) return;
      if (!("guildId" in channel)) return;
      if (channel.guildId !== this.guildId) {
        if (!this.openChannels.has(channel.id)) return;
        // Allowed: an open classic channel in a non-primary guild was deleted.
      }
      this.emitFromClient(client, generation, "topic_closed", {
        chatId: this.guildId,
        threadId: channel.id,
      });
    });
  }

  /** Mark channels as open (skip access control) — used for classic bot channels */
  setOpenChannels(channelIds: string[]): void {
    this.openChannels = new Set(channelIds);
    // console.log(`[AgEnD] setOpenChannels: ${channelIds.length} channels`, channelIds);
  }

  // ── Lifecycle ──────────────────────────────────────────────────────────

  private isCurrentClient(client: Client, generation: number): boolean {
    // lifecycleEpoch===0 preserves constructor-level handler tests; a real Client
    // cannot dispatch gateway events before start/login.
    return (this.desiredRunning || this.lifecycleEpoch === 0)
      && this.client === client
      && this.clientGeneration === generation;
  }

  private emitFromClient(client: Client, generation: number, event: string, ...args: unknown[]): boolean {
    return this.isCurrentClient(client, generation) ? this.emit(event, ...args) : false;
  }

  private emitHealthChanged(): void {
    this.emit("gateway_health", this.getHealthSnapshot());
  }

  private async loginFreshClient(reason: string, epoch: number): Promise<void> {
    const oldClient = this.client;
    // A destroyed discord.js Client cannot be logged in again. Destroy first to
    // avoid overlapping gateway sessions delivering MESSAGE_CREATE twice.
    await this.retireClient(oldClient);
    if (!this.desiredRunning || epoch !== this.lifecycleEpoch) {
      throw new Error("Discord gateway login superseded by lifecycle change");
    }

    const client = this.clientFactory();
    const generation = ++this.clientGeneration;
    this.client = client;
    this.generationReadyAt = 0;
    this.generationNonReadySince = this.now();
    this.firstConnectSince = this.now();
    this.shardNonReadySince.clear();
    this.previousHeartbeatAck.clear();
    this.observedHeartbeatInterval.clear();
    this.registerClientHandlers(client, generation);
    this.emitHealthChanged();
    try {
      await client.login(this.botToken);
      if (!this.desiredRunning || epoch !== this.lifecycleEpoch || this.client !== client) {
        throw new Error("Discord gateway login superseded by lifecycle change");
      }
      this.lastReconnectAt = this.now();
      this.lastReconnectReason = reason;
      this.healthStatus = client.isReady() ? "connected" : "starting";
      if (client.isReady()) this.endFirstConnect();
      this.emitHealthChanged();
    } catch (err) {
      if (this.client === client) this.endFirstConnect();
      await this.retireClient(client);
      throw err;
    }
  }

  /** The current generation's first connect is over (ready, failed or stopped): every waiting request re-checks. */
  private endFirstConnect(): void {
    this.firstConnectSince = 0;
    for (const wake of [...this.firstReadyWaiters]) wake();
  }

  /** A first connect is in flight and not yet past the watchdog's stale threshold (after that it is rebuilt). */
  private firstConnectInFlight(): boolean {
    return this.desiredRunning && this.firstConnectSince > 0 && this.now() - this.firstConnectSince <= this.staleThresholdMs;
  }

  private retireClient(client: Client): Promise<void> {
    return retireDiscordClient(client, error => this.reportRetiredSocketError(error));
  }

  private reportRetiredSocketError(error: Error): void {
    console.warn(`[discord:${this.id}] retired gateway socket error: ${error.message}`);
  }

  /** Rebuild just this bot's gateway Client. Calls coalesce into one generation. */
  reconnectGateway(reason: string): Promise<void> {
    if (this.reconnectPromise) return this.reconnectPromise;
    if (!this.desiredRunning) return Promise.reject(new Error("Discord adapter is stopped"));
    const epoch = this.lifecycleEpoch;
    const reconnect = (async () => {
      // Yield once so reconnectPromise is installed before destroy/login can emit
      // a synchronous gateway error and re-enter this method.
      await Promise.resolve();
      if (!this.desiredRunning || epoch !== this.lifecycleEpoch) {
        throw new Error("Discord gateway reconnect cancelled by adapter stop");
      }
      this.healthStatus = "retrying";
      this.lastReconnectReason = reason;
      this.reconnectCount++;
      this.emitHealthChanged();
      for (let attempt = 0; this.desiredRunning && epoch === this.lifecycleEpoch; attempt++) {
        if (attempt > 0) {
          const delay = Math.min(this.reconnectBaseDelayMs * 2 ** Math.min(attempt - 1, 6), GATEWAY_MAX_BACKOFF_MS);
          await new Promise<void>(resolve => {
            const timer = setTimeout(resolve, delay);
            timer.unref?.();
          });
          if (!this.desiredRunning || epoch !== this.lifecycleEpoch) break;
        }
        try {
          await this.loginFreshClient(reason, epoch);
          if (this.desiredRunning && epoch === this.lifecycleEpoch) {
            this.healthStatus = "connected";
            this.emitHealthChanged();
          }
          return;
        } catch (err) {
          if (!this.desiredRunning || epoch !== this.lifecycleEpoch) break;
          this.healthStatus = "retrying";
          console.warn(`[discord:${this.id}] gateway rebuild attempt ${attempt + 1} failed: ${(err as Error).message}`);
          this.emitHealthChanged();
        }
      }
      throw new Error("Discord gateway reconnect cancelled by adapter stop");
    })().finally(() => {
      if (this.reconnectPromise === reconnect) this.reconnectPromise = null;
    });
    this.reconnectPromise = reconnect;
    return reconnect;
  }

  subTopicChannel(): DiscordSubTopic { return new DiscordSubTopic(() => this.readyClient(), this.guildId); }

  private async readyClient(): Promise<Client> {
    // A few focused unit tests install a minimal REST-only client stand-in. Real
    // discord.js Clients always expose isReady().
    const isReady = typeof (this.client as any).isReady === "function"
      ? this.client.isReady()
      : true;
    if (isReady && !this.reconnectPromise) return this.client;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(this.firstConnectInFlight()
        ? "Discord gateway still connecting (first ready not reached)"
        : "Discord gateway reconnect timed out")), GATEWAY_RECONNECT_WAIT_MS);
      timer.unref?.();
    });
    deadline.catch(() => {});
    let wake: (() => void) | undefined;
    try {
      // #2642: a generation still on its first connect — the startup login itself, or a rebuild that has logged in
      // and is receiving its guilds — is waited for, never rebuilt. Rebuilding it destroyed the startup client mid-login
      // (start() then never settled and fleet startup stopped behind it), and each rebuild that "succeeded" before its
      // guilds arrived was rebuilt again by the next request, so the bot never became ready.
      if (this.reconnectPromise || !this.firstConnectInFlight()) {
        await Promise.race([this.reconnectPromise ?? this.reconnectGateway("outbound requested while gateway unavailable"), deadline]);
      }
      while (!this.client.isReady() && this.firstConnectInFlight()) {
        await Promise.race([new Promise<void>(resolve => { wake = resolve; this.firstReadyWaiters.add(resolve); }), deadline]);
        if (wake) this.firstReadyWaiters.delete(wake);
      }
    } finally {
      if (wake) this.firstReadyWaiters.delete(wake);
      if (timer) clearTimeout(timer);
    }
    if (!this.client.isReady()) throw new Error("Discord gateway is not ready");
    return this.client;
  }

  private startGatewayWatchdog(): void {
    if (this.watchdogTimer) clearInterval(this.watchdogTimer);
    this.lastWatchdogTickAt = this.now();
    this.watchdogTimer = setInterval(() => this.checkGatewayLiveness(), this.watchdogIntervalMs);
    this.watchdogTimer.unref?.();
  }

  private checkGatewayLiveness(): void {
    if (!this.desiredRunning || this.reconnectPromise) return;
    const now = this.now();
    const elapsed = now - this.lastWatchdogTickAt;
    this.lastWatchdogTickAt = now;
    // Host suspend / an overloaded event loop makes wall-clock ACK age jump. Give
    // discord.js a fresh heartbeat window instead of rebuilding immediately.
    if (elapsed > this.watchdogIntervalMs * 3) {
      this.generationReadyAt = now;
      this.generationNonReadySince = now;
      this.shardNonReadySince.clear();
      return;
    }

    const shards = [...this.client.ws.shards.values()] as Array<{
      id: number;
      status: number;
      lastPingTimestamp: number;
    }>;
    let staleReason: string | null = null;
    if (!this.client.isReady() && this.generationNonReadySince === 0) this.generationNonReadySince = now;
    if (this.client.isReady()) this.generationNonReadySince = 0;
    if (!this.client.isReady() && now - this.generationNonReadySince > this.staleThresholdMs) {
      staleReason = `client non-ready for ${now - this.generationNonReadySince}ms`;
    }

    for (const shard of shards) {
      const lastAck = shard.lastPingTimestamp;
      const previous = this.previousHeartbeatAck.get(shard.id);
      if (lastAck >= 0 && previous != null && lastAck > previous) {
        const interval = lastAck - previous;
        if (interval >= 5_000 && interval <= 120_000) this.observedHeartbeatInterval.set(shard.id, interval);
      }
      if (lastAck >= 0) this.previousHeartbeatAck.set(shard.id, lastAck);
      const threshold = Math.max(this.staleThresholdMs, 3 * (this.observedHeartbeatInterval.get(shard.id) ?? 0));
      if (shard.status === Status.Ready) {
        this.shardNonReadySince.delete(shard.id);
        if (lastAck === -1) {
          if (this.generationReadyAt > 0 && now - this.generationReadyAt > threshold) {
            staleReason = `shard ${shard.id} has no heartbeat ACK after startup grace`;
          }
        } else if (now - lastAck > threshold) {
          staleReason = `shard ${shard.id} heartbeat ACK stale by ${now - lastAck}ms`;
        }
      } else {
        const since = this.shardNonReadySince.get(shard.id) ?? now;
        this.shardNonReadySince.set(shard.id, since);
        if (now - since > threshold) staleReason = `shard ${shard.id} status ${shard.status} for ${now - since}ms`;
      }
    }

    if (staleReason) {
      this.healthStatus = "stale";
      this.emitHealthChanged();
      console.warn(`[discord:${this.id}] gateway watchdog detected ${staleReason}`);
      void this.reconnectGateway(`watchdog: ${staleReason}`).catch(() => {});
    } else if (this.client.isReady()
      && shards.every(shard => shard.status === Status.Ready)
      && this.healthStatus !== "connected") {
      // discord.js owns the first recovery layer (RESUME + replay). Clear a
      // transient error marker once ACK/status prove that native recovery won.
      this.healthStatus = "connected";
      this.emitHealthChanged();
    }
  }

  getHealthSnapshot(): AdapterHealthSnapshot {
    const now = this.now();
    const shards = [...this.client.ws.shards.values()].map(shard => {
      const lastAck = shard.lastPingTimestamp >= 0 ? shard.lastPingTimestamp : null;
      return {
        id: shard.id,
        status: shard.status,
        lastHeartbeatAckAt: lastAck,
        heartbeatAgeMs: lastAck == null ? null : Math.max(0, now - lastAck),
      };
    });
    const heartbeatAcks = shards
      .map(shard => shard.lastHeartbeatAckAt)
      .filter((value): value is number => value != null);
    const lastHeartbeatAckAt = heartbeatAcks.length > 0 ? Math.min(...heartbeatAcks) : null;
    return {
      id: this.id,
      type: this.type,
      status: this.healthStatus,
      generation: this.clientGeneration,
      isReady: this.client.isReady(),
      wsStatus: this.client.ws.status ?? null,
      lastHeartbeatAckAt,
      heartbeatAgeMs: lastHeartbeatAckAt == null ? null : Math.max(0, now - lastHeartbeatAckAt),
      shards,
      lastDispatchAt: this.lastDispatchAt,
      lastReconnectAt: this.lastReconnectAt,
      lastReconnectReason: this.lastReconnectReason,
      reconnectCount: this.reconnectCount,
    };
  }

  /**
   * #1231: how late a slash command was by the time it was acknowledged.
   * `createdTimestamp` is Discord's clock (the interaction's snowflake), so
   * "age" also carries clock skew; the defer's own round trip is local. Over
   * half the 3 s window is worth a line: it says whether the time went in
   * delivery (gateway, a blocked event loop) or in the acknowledgement (REST).
   */
  private noteSlashAckTiming(interaction: { commandName: string; createdTimestamp: number }, receivedAt: number): void {
    const done = this.now();
    const ageAtReceipt = receivedAt - interaction.createdTimestamp;
    const deferMs = done - receivedAt;
    // #1235 part 2: every acknowledgement reports its split at debug level,
    // so cold (fresh TLS) vs reused-connection latency can be compared even
    // when the total stays under the slow warn threshold below.
    console.debug(`[discord:${this.id}] /${interaction.commandName} acknowledged ${done - interaction.createdTimestamp}ms after it was sent `
      + `(${ageAtReceipt}ms before AgEnD saw it, ${deferMs}ms to acknowledge)`);
    if (done - interaction.createdTimestamp >= SLASH_ACK_SLOW_MS) {
      console.warn(`[discord:${this.id}] /${interaction.commandName} acknowledged ${done - interaction.createdTimestamp}ms after it was sent `
        + `(${ageAtReceipt}ms before AgEnD saw it, ${deferMs}ms to acknowledge) — Discord allows 3000ms`);
    }
  }

  /**
   * #1231: a slash command whose acknowledgement failed. It is NOT run: the
   * user was shown "did not respond" (or will be) and may well run it again,
   * so running it now could do it twice. Already acknowledged (40060) means
   * another session of this bot answered it — that one handles the command,
   * so stay silent. Otherwise say so where the user can see it: a private
   * follow-up when the acknowledgement did land after all, else a message in
   * the channel, never a silent drop.
   */
  private reportSlashDeferFailure(
    interaction: {
      commandName: string; createdTimestamp: number; user: { id: string };
      followUp(options: { content: string; flags: number }): Promise<unknown>;
      channel: unknown;
    },
    err: unknown,
    receivedAt: number,
  ): void {
    const code = (err as { code?: unknown })?.code;
    const age = this.now() - interaction.createdTimestamp;
    if (code === 40060) {
      console.info(`[discord:${this.id}] /${interaction.commandName} was acknowledged by another session of this bot — not handling it here`);
      return;
    }
    console.warn(`[discord:${this.id}] /${interaction.commandName} could not be acknowledged `
      + `(${code ?? (err as Error)?.message ?? "error"}; ${receivedAt - interaction.createdTimestamp}ms old when seen, ${age}ms when it failed) — not run`);
    const notice = t("slash.ack_failed", `<@${interaction.user.id}>`, `/${interaction.commandName}`, Math.max(0, Math.round(age / 100) / 10));
    const channel = interaction.channel as { send?: (content: string) => Promise<unknown> } | null;
    void interaction.followUp({ content: notice, flags: MessageFlags.Ephemeral })
      .catch(() => (typeof channel?.send === "function" ? channel.send(notice) : Promise.reject(new Error("no channel"))))
      .catch(e => console.warn(`[discord:${this.id}] could not tell the user /${interaction.commandName} was not run (${(e as Error).message})`));
  }

  /**
   * M-3916: the answer to an acknowledged slash command. It used to be `try { … } catch { return undefined }`, so a reply
   * Discord did not take (a network blip, a reset REST socket) left the user on "thinking…" with nothing logged.
   *
   * The answer is a list of steps (the edit of the "thinking…" message, then any follow-up chunks of a long answer). Each
   * step that fails is logged with the command, error code and channel and tried once more ON ITS OWN: a step that went
   * through is never sent again, so a long answer is never posted twice. A step failing twice stops the rest, and a
   * short neutral notice goes to the channel: it never repeats the answer (a slash reply is often private) and never
   * claims the command ran or asks for a plain rerun (some commands act before they answer: /collab toggles), so it
   * says to check first. Resolves to the first step's message id, or undefined when nothing could be shown.
   */
  private async slashRespond(
    interaction: { commandName: string; channelId: string | null; user: { id: string }; channel: unknown },
    steps: ReadonlyArray<() => Promise<string | undefined>>,
  ): Promise<string | undefined> {
    const where = `/${interaction.commandName} in channel ${interaction.channelId ?? "none"}`;
    const why = (err: unknown) => String((err as { code?: unknown })?.code ?? (err as Error)?.message ?? "error");
    let firstId: string | undefined;
    for (const [i, step] of steps.entries()) {
      const part = steps.length > 1 ? ` (part ${i + 1}/${steps.length})` : "";
      let id: string | undefined;
      try { id = await step(); } catch (first) {
        console.warn(`[discord:${this.id}] ${where}: the answer${part} was not accepted (${why(first)}) — trying once more`);
        try { id = await step(); } catch (second) {
          console.warn(`[discord:${this.id}] ${where}: the answer${part} failed again (${why(second)}) — telling the channel`);
          const channel = interaction.channel as { send?: (content: string) => Promise<unknown> } | null;
          const notice = t("slash.reply_failed", `<@${interaction.user.id}>`, `/${interaction.commandName}`);
          if (typeof channel?.send !== "function") console.warn(`[discord:${this.id}] ${where}: no channel to tell — the user saw no answer`);
          else await channel.send(notice).catch(e => console.warn(`[discord:${this.id}] ${where}: could not tell the channel either (${why(e)})`));
          return firstId;
        }
      }
      if (i === 0) firstId = id;
    }
    return firstId;
  }

  /**
   * Update the bot's profile activity without touching any channel messages.
   * Presence is deliberately best-effort: a reconnecting or not-yet-ready
   * generation has no user object to update, and the next usage refresh will
   * try again after it is ready.
   */
  setActivity(text: string): boolean {
    const client = this.client;
    const isReady = typeof client.isReady === "function" ? client.isReady() : Boolean(client.user);
    if (!isReady || !client.user || typeof client.user.setActivity !== "function") return false;
    try {
      // Watching renders consistently across Discord desktop/mobile and does
      // not require the special `state` field that Custom activities demand.
      client.user.setActivity(text, { type: ActivityType.Watching });
      return true;
    } catch {
      return false;
    }
  }

  private async handleClientReady(client: Client, generation: number): Promise<void> {
    if (!this.isCurrentClient(client, generation)) return;
    this.healthStatus = "connected";
    this.endFirstConnect();
    this.generationReadyAt = this.now();
    this.generationNonReadySince = 0;
    this.shardNonReadySince.clear();
    try {
      // Register each bot application's own menu, including siblings in the same guild.
      if (this.registerCommands) try {
        const registered = await client.application?.commands.set([
          {
            name: "start", description: slashLock("start") + t("slash.start"),
            options: [{
              name: "backend",
              description: t("slash.option.backend"),
              type: ApplicationCommandOptionType.String,
              required: true,
              choices: DISCORD_START_BACKEND_CHOICES,
            }],
          },
          { name: "stop", description: slashLock("stop") + t("slash.stop") },
          {
            name: "pause", description: slashLock("pause") + t("slash.pause"),
            options: [{ name: "instance", description: t("slash.option.instance"), type: ApplicationCommandOptionType.String, required: false }],
          },
          {
            name: "wake", description: slashLock("wake") + t("slash.wake"),
            options: [{ name: "instance", description: t("slash.option.instance"), type: ApplicationCommandOptionType.String, required: false }],
          },
          {
            name: "chat", description: slashLock("chat") + t("slash.chat"),
            options: [{ name: "message", description: t("slash.option.message"), type: 3, required: true }],
          },
          {
            name: "q", description: slashLock("q") + t("slash.q"),
            options: [{ name: "message", description: t("slash.q_message"), type: 3, required: true, autocomplete: true }],
          },
          {
            name: "subtopic", description: slashLock("subtopic") + t("slash.subtopic"),
            options: [
              { name: "title", description: t("slash.subtopic_title"), type: ApplicationCommandOptionType.String, required: true, maxLength: SUB_TOPIC_TITLE_MAX },
              { name: "brief", description: t("slash.subtopic_brief"), type: ApplicationCommandOptionType.String, required: false, maxLength: SUB_TOPIC_BRIEF_MAX },
            ],
          },
          { name: "status", description: slashLock("status") + t("slash.status") },
          { name: "sysinfo", description: slashLock("sysinfo") + t("slash.sysinfo") },
          // #1569 / #2359: /web is the primary slash; /dashboard stays listed as deprecated (same options, same row).
          {
            name: "web", description: slashLock("web") + t("slash.web"),
            options: [{
              name: "action", description: t("slash.option.dashboard_action"),
              type: ApplicationCommandOptionType.String, required: false,
              choices: [{ name: "revoke", value: "revoke" }],
            }],
          },
          {
            name: "dashboard", description: slashLock("dashboard") + t("slash.dashboard"),
            options: [{
              name: "action", description: t("slash.option.dashboard_action"),
              type: ApplicationCommandOptionType.String, required: false,
              choices: [{ name: "revoke", value: "revoke" }],
            }],
          },
          { name: "ctx", description: slashLock("ctx") + t("slash.ctx") },
          {
            name: "restart", description: slashLock("restart") + t("slash.restart"),
            options: [{
              name: "mode",
              description: t("slash.option.restart_mode"),
              type: ApplicationCommandOptionType.String,
              required: false,
              choices: [{ name: "full", value: "full" }],
            }],
          },
          {
            name: "update", description: slashLock("update") + t("slash.update"),
            options: [{
              name: "now", description: t("slash.option.update_now"),
              type: ApplicationCommandOptionType.Boolean, required: false,
            }],
          },
          { name: "profile", description: slashLock("profile") + t("slash.profile"),
            options: [{ name: "seconds", description: t("slash.option.profile_seconds"),
              type: ApplicationCommandOptionType.Integer, required: false, minValue: 1, maxValue: CPU_PROFILE_MAX_SECONDS }] },
          { name: "doctor", description: slashLock("doctor") + t("slash.doctor") },
          {
            name: "visibility", description: slashLock("visibility") + t("slash.visibility"),
            options: [{
              name: "mode", description: t("slash.option.visibility_mode"),
              type: ApplicationCommandOptionType.String, required: false,
              choices: CROSS_INSTANCE_VISIBILITY_MODES.map(mode => ({ name: mode, value: mode })),
            }],
          },
          { name: "usage", description: slashLock("usage") + t("slash.usage") },
          {
            name: "tips", description: slashLock("tips") + t("slash.tips"),
            options: [{
              name: "mode", description: t("slash.option.tips_mode"),
              type: ApplicationCommandOptionType.String, required: false,
              choices: [
                { name: "on", value: "on" },
                { name: "off", value: "off" },
                { name: "advanced on", value: "advanced on" },
              ],
            }],
          },
          {
            name: "compact", description: slashLock("compact") + t("slash.compact"),
            options: [{
              // Optional, and honoured only by backends that take it (#1145).
              name: "instructions", description: t("slash.option.compact_instructions"),
              type: ApplicationCommandOptionType.String, required: false, maxLength: 1000,
            }],
          },
          {
            name: "steer", description: slashLock("steer") + t("slash.steer"),
            options: [{
              name: "message", description: t("slash.option.steer_message"),
              type: ApplicationCommandOptionType.String, required: true,
            }],
          },
          {
            name: "btw", description: slashLock("btw") + t("slash.btw"),
            options: [{
              name: "message", description: t("slash.option.btw_message"),
              type: ApplicationCommandOptionType.String, required: true,
            }],
          },
          {
            name: "login", description: withFleetLabel(slashLock("login") + t("slash.login"), this.fleetLabel),
            options: [
              {
                name: "backend", description: t("slash.option.login_backend"),
                type: ApplicationCommandOptionType.String, required: false,
                choices: [
                  { name: "claude-code", value: "claude-code" },
                  { name: "codex", value: "codex" },
                  { name: "kiro-cli", value: "kiro-cli" },
                  { name: "grok", value: "grok" },
                  { name: "muse", value: "muse" },
                  { name: "antigravity", value: "antigravity" },
                  { name: "opencode", value: "opencode" },
                  { name: "OpenCode 2", value: "opencode2" },
                ],
              },
              // #1699 part 2: sign a credential profile in (claude-code), instead of the backend's default login.
              { name: "profile", description: t("slash.option.login_profile"), type: ApplicationCommandOptionType.String, required: false },
              { name: "cancel", description: t("slash.option.login_cancel"), type: ApplicationCommandOptionType.Boolean, required: false },
            ],
          },
          { name: "clear", description: slashLock("clear") + t("slash.clear") },
          {
            name: "model", description: slashLock("model") + t("slash.model"),
          },
          {
            // #1806: no option is required — with none, a menu of the installed CLIs opens (a static choice list
            // here would offer backends this host cannot run).
            name: "backend", description: slashLock("backend") + t("slash.backend"),
            options: [
              { name: "backend", description: t("slash.option.backend_name"), type: ApplicationCommandOptionType.String, required: false },
              { name: "model", description: t("slash.option.backend_model"), type: ApplicationCommandOptionType.String, required: false },
              { name: "effort", description: t("slash.option.backend_effort"), type: ApplicationCommandOptionType.String, required: false },
            ],
          },
          {
            name: "effort", description: slashLock("effort") + t("slash.effort"),
            options: [{
              name: "level", description: t("slash.option.effort_level"),
              type: ApplicationCommandOptionType.String, required: false,
              choices: [
                { name: "low", value: "low" }, { name: "medium", value: "medium" },
                { name: "high", value: "high" }, { name: "xhigh", value: "xhigh" },
                { name: "max", value: "max" },
              ],
            }],
          },
          { name: "collab", description: slashLock("collab") + t("slash.collab") },
          {
            name: "save", description: slashLock("save") + t("slash.save"),
            options: [
              { name: "filename", description: t("slash.option.save_filename"), type: 3, required: true },
              { name: "force", description: t("slash.option.save_force"), type: 5, required: false },
            ],
          },
          {
            name: "load", description: slashLock("load") + t("slash.load"),
            options: [{ name: "filename", description: t("slash.option.load_filename"), type: 3, required: true }],
          },
          { name: "cancel", description: slashLock("cancel") + t("slash.cancel") },
        ]);
        this.emitFromClient(client, generation, "slash_registration", { ok: true, count: registered?.size });
      } catch (err) {
        // Non-fatal, and no retry here (the next ready registers again) — but
        // never silent (#1131): Discord keeps the previous command list when a
        // registration is rejected, so a new command just never appears.
        const e = err as { code?: unknown; status?: unknown; message?: unknown };
        this.emitFromClient(client, generation, "slash_registration", {
          ok: false,
          code: e?.code,
          status: e?.status,
          message: String(e?.message ?? err),
        });
      }
      if (!this.isCurrentClient(client, generation)) return;
      this.emit("started", client.user?.username ?? "discord-bot", client.user?.id);
    } catch (err) {
      console.warn(`[discord:${this.id}] ready handler failed: ${(err as Error).message}`);
    }
  }

  async start(): Promise<void> {
    if (this.desiredRunning && this.client.isReady()) return;
    this.desiredRunning = true;
    this.stoppedEditFailures = 0;
    const epoch = ++this.lifecycleEpoch;
    this.healthStatus = "starting";
    // From here, not from the new Client: loginFreshClient first retires the old one, and a request in that gap must
    // already wait for this login rather than start a rebuild of its own (#2642).
    this.firstConnectSince = this.now();
    this.queue.start();
    try {
      await this.loginFreshClient("startup", epoch);
      this.startGatewayWatchdog();
    } catch (err) {
      if (epoch === this.lifecycleEpoch) {
        this.desiredRunning = false;
        this.healthStatus = "stopped";
        this.endFirstConnect();
      }
      throw err;
    }
  }

  async stop(): Promise<void> {
    this.desiredRunning = false;
    this.lifecycleEpoch++;
    this.healthStatus = "stopped";
    this.endFirstConnect();
    if (this.watchdogTimer) clearInterval(this.watchdogTimer);
    this.watchdogTimer = null;
    this.queue.stop();
    await this.retireClient(this.client);
  }

  // ── Text / file sending ────────────────────────────────────────────────

  /**
   * Edit a deferred slash-command reply, handling text over Discord's 2000-char
   * message limit. A large fleet's /status or /sysinfo table exceeds it, and a
   * plain editReply would throw (DiscordAPIError) — leaving the ephemeral reply
   * stuck on "thinking". Short text stays a plain message (keeps the monospace
   * table readable); long text goes into embed(s) whose description allows 4096
   * chars, with followUp embeds for anything beyond that.
   */
  private _replySteps(interaction: ChatInputCommandInteraction, reply: string): Array<() => Promise<string | undefined>> {
    const EMBED_MAX = 4096;
    if (reply.length <= DISCORD_MAX_LENGTH) {
      return [async () => (await interaction.editReply({ content: reply, components: [] })).id];
    }
    const chunks = splitTextFenceAware(reply, EMBED_MAX);
    return [
      async () => (await interaction.editReply({ content: "", embeds: [{ description: chunks[0] }], components: [] })).id,
      // M-3916: each chunk is its own step, so a retry sends only the chunk that failed.
      ...chunks.slice(1).map(chunk => async () => { await interaction.followUp({ flags: MessageFlags.Ephemeral, embeds: [{ description: chunk }] }); return undefined; }),
    ];
  }

  getBotUserId(): string | undefined { return this.client.user?.id; }

  /**
   * #1682: names for mention ids, from what discord.js already holds — the guild members (their display name), the
   * users, the roles and the channels in its caches. Never a request: an id it has not seen is simply not named.
   */
  mentionNames(query: { u: string[]; r: string[]; c: string[] }): { u: Record<string, string>; r: Record<string, string>; c: Record<string, string> } {
    const out = { u: Object.create(null) as Record<string, string>, r: Object.create(null) as Record<string, string>, c: Object.create(null) as Record<string, string> };
    const client = this.client;
    const guilds = [...(client.guilds?.cache?.values() ?? [])];
    for (const id of query.u) {
      let name: string | undefined;
      for (const g of guilds) { const m = g.members?.cache?.get(id); if (m) { name = m.displayName; break; } }
      if (!name) { const u = client.users?.cache?.get(id); if (u) name = u.globalName ?? u.username; }
      if (name) out.u[id] = name;
    }
    for (const id of query.r) for (const g of guilds) { const r = g.roles?.cache?.get(id); if (r) { out.r[id] = r.name; break; } }
    for (const id of query.c) {
      const ch = client.channels?.cache?.get(id) as { name?: unknown } | undefined;
      if (ch && typeof ch.name === "string") out.c[id] = ch.name;
    }
    return out;
  }

  /** Guest rendering never falls back to global users, other guilds or unreadable channels. */
  mentionNamesInChannel(query: { u: string[]; r: string[]; c: string[] }, channelId: string, viewerId: string): { u: Record<string, string>; r: Record<string, string>; c: Record<string, string> } {
    const out = { u: Object.create(null) as Record<string, string>, r: Object.create(null) as Record<string, string>, c: Object.create(null) as Record<string, string> };
    const room = this.client.channels.cache.get(channelId);
    if (!room || !("guild" in room) || !room.guild) return out;
    const guild = room.guild, viewer = guild.members.cache.get(viewerId);
    if (!viewer) return out;
    const readable = (ch: GuildBasedChannel): boolean => {
      if (ch.guild.id !== guild.id) return false;
      const perms = ch.permissionsFor(viewer);
      return perms?.has(PermissionFlagsBits.ViewChannel) === true && perms.has(PermissionFlagsBits.ReadMessageHistory)
        && (ch.type !== ChannelType.PrivateThread || perms.has(PermissionFlagsBits.ManageThreads) || ch.members.cache.has(viewerId));
    };
    if (!readable(room)) return out;
    for (const id of query.u) { const name = guild.members.cache.get(id)?.displayName; if (name) out.u[id] = name; }
    for (const id of query.r) { const name = guild.roles.cache.get(id)?.name; if (name) out.r[id] = name; }
    for (const id of query.c) {
      const ch = this.client.channels.cache.get(id);
      if (ch && "guild" in ch && readable(ch)) out.c[id] = ch.name;
    }
    return out;
  }

  /** #1990: whether `userId` is in the guild now (one member read; an unknown member or any error rejects). */
  async isGroupMember(groupId: string, userId: string): Promise<boolean> {
    if (!/^\d{5,25}$/.test(userId) || !groupId || groupId !== this.guildId) return false;
    const guild = await (await this.readyClient()).guilds.fetch(this.guildId);
    // force: a read from Discord, never the member cache — without the GuildMembers intent a member who left can
    // stay cached, and each ten-minute recheck would confirm them again.
    await guild.members.fetch({ user: userId, force: true });
    return true;
  }

  /**
   * #5582: look up a non-bot member strictly inside this adapter's configured guild (`this.guildId`).
   * Uses REST `GET /guilds/{id}/members/{user}` (by ID) and `GET /guilds/{id}/members/search` (by @username),
   * neither of which requires the `GUILD_MEMBERS` privileged intent (unlike `List Guild Members` or Gateway chunking).
   */
  async resolveGuildMember(rawQuery: string): Promise<DiscordGuildMemberMatch[]> {
    const parsed = parseDiscordLookupQuery(rawQuery);
    if (!parsed || !DISCORD_SNOWFLAKE.test(this.guildId)) return [];
    const rest = ((await this.readyClient()) as unknown as { rest: { get(route: string, opts?: { query?: URLSearchParams }): Promise<unknown> } }).rest;
    const inlineAvatars = async (items: DiscordGuildMemberMatch[]): Promise<DiscordGuildMemberMatch[]> => Promise.all(
      items.map(async (m) => ({ ...m, avatarUrl: await fetchDiscordAvatarDataUrl(m.avatarUrl, this.fetchImpl) })),
    );
    if (parsed.kind === "id") {
      try {
        const raw = await rest.get(`/guilds/${this.guildId}/members/${parsed.userId}`);
        const match = discordGuildMemberFromRaw(this.guildId, raw);
        return match ? inlineAvatars([match]) : [];
      } catch (err) {
        const code = (err as { code?: unknown; status?: unknown })?.code;
        const status = (err as { status?: unknown })?.status;
        if (code === 10007 || code === 10013 || status === 404) return [];
        throw err;
      }
    }
    const rawList = await rest.get(`/guilds/${this.guildId}/members/search`, {
      query: new URLSearchParams({ query: parsed.query, limit: "10" }),
    });
    if (!Array.isArray(rawList)) return [];
    const needle = parsed.query.toLowerCase();
    const matches: DiscordGuildMemberMatch[] = [];
    for (const item of rawList) {
      const m = discordGuildMemberFromRaw(this.guildId, item);
      if (m) matches.push(m);
    }
    matches.sort((a, b) => {
      const aExact = a.username.toLowerCase() === needle ? 0 : 1;
      const bExact = b.username.toLowerCase() === needle ? 0 : 1;
      return aExact - bExact;
    });
    return inlineAvatars(matches.slice(0, 10));
  }

  /**
   * #1920 §3.2: whether a user can read this room as on Discord — a member of the channel's guild (read from Discord,
   * force: never the member cache) with View Channel and Read Message History there (the web shows a room's history,
   * #2092 review). A private thread (a ClassicBot room can be one) also needs the user in it, or Manage Threads:
   * discord.js answers a thread's permissionsFor from its parent, which every guild member who sees the parent passes.
   */
  async canViewChannel(channelId: string, userId: string): Promise<boolean> {
    if (!/^\d{5,25}$/.test(userId) || !/^\d{5,25}$/.test(channelId)) return false;
    const channel = await (await this.readyClient()).channels.fetch(channelId);
    if (!channel || !("guild" in channel) || !channel.guild || typeof (channel as { permissionsFor?: unknown }).permissionsFor !== "function") return false;
    // 10007 Unknown Member / 10013 Unknown User: a definite "not in it"; anything else is no answer (rethrown).
    const notIn = (err: unknown): false => { if ([10007, 10013].includes((err as { code?: unknown }).code as number)) return false; throw err; };
    let member;
    try { member = await channel.guild.members.fetch({ user: userId, force: true }); }
    catch (err) { return notIn(err); }
    const perms = (channel as { permissionsFor(m: unknown): { has(bit: bigint): boolean } | null }).permissionsFor(member);
    if (perms?.has(PermissionFlagsBits.ViewChannel) !== true || perms.has(PermissionFlagsBits.ReadMessageHistory) !== true) return false;
    if (channel.type !== ChannelType.PrivateThread || perms.has(PermissionFlagsBits.ManageThreads)) return true;
    try { await (channel as { members: { fetch(o: { member: string; force: boolean }): Promise<unknown> } }).members.fetch({ member: userId, force: true }); return true; }
    catch (err) { return notIn(err); }
  }

  /** Private delivery: a DM to the user (fails if the user disallows DMs from this server). */
  async sendDirect(userId: string, text: string, opts?: SendOpts): Promise<SentMessage> {
    text = stripPlaceRefs(text);
    const user = await this.client.users.fetch(userId);
    const dm = await user.createDM();
    const sent = await dm.send({ content: text, ...(opts?.disablePreview ? { flags: MessageFlags.SuppressEmbeds } : {}), ...(opts?.choices ? { components: buttonRows(opts.choices) } : {}), allowedMentions: { parse: [] } });
    return { messageId: sent.id, chatId: dm.id };
  }

  async sendText(chatId: string, text: string, opts?: SendOpts): Promise<SentMessage> {
    text = stripPlaceRefs(text);
    const channelId = opts?.threadId ?? chatId;
    const channel = await this._fetchTextChannel(channelId);
    const chunkLimit = opts?.chunkLimit ?? DISCORD_MAX_LENGTH;

    // #1823: a poll's deadline as a line Discord counts down by itself, on every client.
    const chunks = splitTextFenceAware(opts?.replyPoll ? `${text}${discordPollLine(opts.replyPoll.deadline)}` : text, chunkLimit);
    if (chunks.length === 0) throw new Error("Empty text");

    // Await every platform POST before reporting success. Previously only the
    // first chunk was awaited and later chunks were fire-and-forget queue items,
    // so the reply tool could return success for a silently truncated message.
    let first: Awaited<ReturnType<typeof channel.send>> | undefined;
    let last: Awaited<ReturnType<typeof channel.send>> | undefined;
    // #1266: a reply's buttons go on the last part (built first: too many buttons is an error before anything is sent).
    const replyRows = opts?.replyPoll ? discordPollRows(opts.replyPoll) : opts?.replyButtons?.length ? buttonRows(opts.replyButtons)
      : opts?.urlButtons?.length ? [new ActionRowBuilder<ButtonBuilder>().addComponents(
        ...opts.urlButtons.map(b => new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(b.label).setURL(b.url)))] : null;
    // #2281: `replyTo` makes the first part a native reply (a Discord snowflake only). failIfNotExists: false — a reply
    // to a message deleted since is sent as a plain message by Discord itself.
    const replyTo = opts?.replyTo && /^\d{15,25}$/.test(opts.replyTo) ? opts.replyTo : undefined;
    // #2551: a reply to a bot's message pings that bot explicitly (repliedUser), with the caller's mentions or Discord's
    // defaults otherwise unchanged — a parse list given without it would leave the replied bot unpinged.
    const allowedMentions = replyTo && this.botAuthored.has(replyTo)
      ? { ...(opts?.allowedMentions ?? { parse: ["users", "roles", "everyone"] as const }), repliedUser: true }
      : opts?.allowedMentions;
    for (const [i, chunk] of chunks.entries()) {
      const components = replyRows && i === chunks.length - 1 ? { components: replyRows } : {};
      // M-4120: a strict reply (replyStrict) is refused by Discord when its message is gone, and the caller is told.
      const reply = replyTo && i === 0 ? { reply: { messageReference: replyTo, failIfNotExists: !!opts?.replyStrict } } : {};
      const payload = (withReply: boolean): string | MessageCreateOptions => opts?.disablePreview || allowedMentions || replyRows || (withReply && replyTo && i === 0)
        ? { content: chunk, ...(opts?.disablePreview ? { flags: MessageFlags.SuppressEmbeds as const } : {}), ...(allowedMentions ? { allowedMentions } : {}), ...components, ...(withReply ? reply : {}) }
        : chunk;
      let sent: Awaited<ReturnType<typeof channel.send>>;
      try { sent = await channel.send(payload(true)); } catch (err) {
        // The reference itself refused (Invalid Form Body / Unknown Message): nothing was posted, so the plain part is
        // no duplicate. Any other failure is the send's own, as before.
        if (!(i === 0 && replyTo && isDiscordReplyRefusal(err))) throw err;
        // M-4120: a strict reply is never sent without its reference: gone, or refused otherwise (Prism #4769 r2).
        if (opts?.replyStrict) throw isDiscordReplyTargetGone(err) ? new ReplyTargetGoneError(replyTo, (err as Error).message) : new StrictReplyRefusedError(replyTo, (err as Error).message);
        console.warn(`[discord] reply refused; sending without it: ${(err as Error).message}`);
        sent = await channel.send(payload(false));
      }
      first ??= sent;
      last = sent;
    }

    return {
      messageId: first!.id,
      chatId,
      threadId: opts?.threadId,
      ...(replyRows ? { buttonsMessageId: last!.id } : {}),
    };
  }

  /** #1266: this adapter puts a reply's buttons (message components) on its last message. */
  get supportsReplyButtons(): boolean { return true; }

  /** The same final label as Telegram, using Discord's disabled state. */
  async settleReplyButtons(chatId: string, messageId: string, threadId: string | undefined, labels: readonly string[], outcome: ReplyButtonsOutcome, setId?: string): Promise<void> {
    const channel = await this._fetchTextChannel(threadId ?? chatId);
    const msg = await channel.messages.fetch(messageId);
    const status = replyButtonStatus(labels, outcome, setId);
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId(status.id)
      .setLabel(status.label).setStyle(ButtonStyle.Secondary).setDisabled(true));
    await msg.edit({ components: [row] });
  }

  /** #1823: polls — the options as buttons, a disabled status button, and a deadline line Discord counts down itself. */
  get supportsPolls(): boolean { return true; }
  /** #1823: at most one poll redraw per channel every 2 s: inside Discord's 5 edits per 5 s. */
  get pollEditIntervalMs(): number { return 2_000; }

  /** #1823: redraw a poll's buttons; at close, also its deadline line, which becomes "closed". */
  async renderPoll(chatId: string, messageId: string, threadId: string | undefined, poll: PollRender): Promise<void> {
    const channel = await this._fetchTextChannel(threadId ?? chatId);
    if (!poll.closed) { await channel.messages.edit(messageId, { components: discordPollRows(poll) }); return; }
    const msg = await channel.messages.fetch(messageId);
    const content = msg.content.replace(DISCORD_POLL_LINE, "");
    await msg.edit({ components: discordPollRows(poll), ...(content !== msg.content ? { content } : {}) });
  }

  async sendAssistantFile(chatId: string, threadId: string | undefined, caption: string, data: Buffer, name: string): Promise<SentMessage> {
    const channel = await this._fetchTextChannel(threadId ?? chatId);
    const msg = await channel.send({ content: caption, allowedMentions: { parse: [] }, files: [{ attachment: data, name }] });
    return { messageId: msg.id, chatId, threadId };
  }

  async sendFile(chatId: string, filePath: string, opts?: SendOpts): Promise<SentMessage> {
    const channelId = opts?.threadId ?? chatId;
    const channel = await this._fetchTextChannel(channelId);
    const msg = await channel.send({ files: [filePath] });
    return { messageId: msg.id, chatId, threadId: opts?.threadId };
  }

  /** #1651: `opts.format` changes nothing here — Discord always renders Markdown (as sendText ignores it too). */
  async editMessage(chatId: string, messageId: string, text: string, threadId?: string, opts?: { format?: "html" | "markdown"; exactChannel?: boolean }): Promise<void> {
    // General can omit a channel, but every lookup needs a valid message ID.
    const channelId = this.checkedMessageChannel(threadId ?? chatId, messageId, opts?.exactChannel === true);
    text = stripPlaceRefs(text);
    // Prefer the exact channel (handles forum-topic threads, which a GuildText
    // scan misses). chatId is the guild id in the channels topology, so the
    // message actually lives in threadId (when set) or a specific text channel.
    try {
      const channel = await this._fetchTextChannel(channelId);
      const msg = await channel.messages.fetch(messageId);
      await msg.edit(truncatePreview(text, DISCORD_MAX_LENGTH));
      return;
    } catch (err) {
      // The room binding also limits where we may look for a message.
      if (opts?.exactChannel) throw err;
    }
    try {
      const guild = await (await this.readyClient()).guilds.fetch(this.guildId);
      const channels = guild.channels.cache.filter(
        (c) => c.type === ChannelType.GuildText,
      );
      for (const [, ch] of channels) {
        try {
          const textCh = ch as TextChannel;
          const msg = await textCh.messages.fetch(messageId);
          await msg.edit(truncatePreview(text, DISCORD_MAX_LENGTH));
          return;
        } catch {
          continue;
        }
      }
      throw new Error(`Message ${messageId} not found in any channel`);
    } catch (err) {
      // Do not turn an edit failure into a new send. A timeout can happen
      // after Discord applied the edit, and retrying as a fresh message would
      // duplicate an ordinary status/reply with no way to identify the accepted
      // copy. Still reject: callers such as terminal update progress explicitly
      // own the policy decision to prefer a possible duplicate over a permanent
      // stale X/N status.
      // #2482: after a stop every pending edit fails the same way — one line per stop, not one per edit.
      const stopped = this.desiredRunning === false;
      const firstSinceStop = !this.stoppedEditFailures;
      if (stopped) this.stoppedEditFailures = (this.stoppedEditFailures ?? 0) + 1;
      if (!stopped || firstSinceStop) {
        console.warn(
          `[discord] editMessage failed; refusing new-message fallback because delivery outcome may be unknown: ${
            err instanceof Error ? err.message : String(err)
          }${stopped ? " (the adapter is stopped; further edits until it starts again are not logged)" : ""}`,
        );
      }
      throw err;
    }
  }

  /** Edit text and clear components (Discord keeps components on a plain edit,
   * so we must pass an empty array to drop the Cancel button). */
  /** #1610: keyboard-only replacement — Discord keeps the content when only components are edited. */
  async replaceMessageButtons(chatId: string, messageId: string, choices: Choice[], threadId?: string): Promise<void> {
    const channel = await this._fetchTextChannel(threadId ?? chatId);
    const msg = await channel.messages.fetch(messageId);
    await msg.edit({ components: buttonRows(choices) });
  }

  /** Keyboard-only removal — Discord keeps the original content untouched. */
  async removeMessageButtons(chatId: string, messageId: string, threadId?: string): Promise<void> {
    const channel = await this._fetchTextChannel(threadId ?? chatId);
    const msg = await channel.messages.fetch(messageId);
    await msg.edit({ components: [] });
  }

  /**
   * M-4120: whether a message is gone: fetched fresh from its channel (or thread). Unknown Message / Unknown Channel is
   * true; found is false; anything else (no access, a network error, not a channel here) is null — not known.
   */
  async messageGone(chatId: string, messageId: string, threadId?: string): Promise<boolean | null> {
    if (!/^\d{15,25}$/.test(messageId)) return null;
    try {
      const channel = await this._fetchTextChannel(threadId ?? chatId);
      await channel.messages.fetch({ message: messageId, force: true });
      return false;
    } catch (err) {
      return isDiscordGone(err) ? true : null;
    }
  }

  async editMessageRemoveButtons(chatId: string, messageId: string, text: string, threadId?: string): Promise<void> {
    text = stripPlaceRefs(text);
    // Prefer the exact channel (handles forum-topic threads, which a GuildText
    // scan misses); fall back to scanning top-level text channels.
    let exactError: unknown;
    try {
      const channel = await this._fetchTextChannel(threadId ?? chatId);
      const msg = await channel.messages.fetch(messageId);
      await msg.edit({ content: truncatePreview(text, DISCORD_MAX_LENGTH), components: [], allowedMentions: { parse: [] } });
      return;
    } catch (err) { exactError = err; /* not in that channel — fall through to scan */ }
    try {
      const guild = await (await this.readyClient()).guilds.fetch(this.guildId);
      const channels = guild.channels.cache.filter((c) => c.type === ChannelType.GuildText);
      for (const [, ch] of channels) {
        try {
          const textCh = ch as TextChannel;
          const msg = await textCh.messages.fetch(messageId);
          await msg.edit({ content: truncatePreview(text, DISCORD_MAX_LENGTH), components: [], allowedMentions: { parse: [] } });
          return;
        } catch {
          continue;
        }
      }
    } catch { /* no guild to scan — the edit failed */ }
    // Nothing was edited: say so (#1133). The text may be the only place an
    // outcome is shown (a cancel, a resend's result), and a caller that
    // believes it landed has no reason to post it another way.
    throw exactError instanceof Error ? exactError : new Error("the message could not be edited");
  }

  async deleteMessage(chatId: string, messageId: string, threadId?: string): Promise<void> {
    // Prefer the exact channel (handles forum-topic threads, which a GuildText
    // scan misses); fall back to scanning top-level text channels.
    // #2897: resolves only on proof — deleted, or shown to be gone (Discord said Unknown Message / Unknown Channel for
    // the exact lookup, or a scan that ran to the end found it nowhere). Anything else rejects (Missing Permissions, a
    // gateway not ready, a scan that could not run), so a caller can retry or fall back.
    let gone = false;
    let failure: unknown;
    let msg: Message | undefined;
    try {
      const channel = await this._fetchTextChannel(threadId ?? chatId);
      msg = await channel.messages.fetch(messageId);
    } catch (err) {
      // Not found there — or no answer at all. A local "not a text channel" proves nothing either way: look elsewhere.
      // Unknown Channel proves the message gone only for a named thread/channel: with none, chatId may be the guild's id.
      const code = (err as { code?: unknown } | null)?.code;
      if (code === 10008 || (code === 10003 && threadId !== undefined)) gone = true;
      else if (!isDiscordNotHere(err) && code !== 10003) failure = err;
    }
    if (!msg) {
      try {
        const guild = await (await this.readyClient()).guilds.fetch(this.guildId);
        const channels = guild.channels.cache.filter((c) => c.type === ChannelType.GuildText);
        let scanComplete = true;
        for (const [, ch] of channels) {
          try {
            msg = await (ch as TextChannel).messages.fetch(messageId);
            break;
          } catch (err) {
            if (!isDiscordGone(err)) { scanComplete = false; failure ??= err; }
          }
        }
        if (!msg && scanComplete && failure === undefined) gone = true;
      } catch (err) { failure ??= err; }
    }
    if (msg) {
      try { await msg.delete(); } catch (err) { if (!isDiscordGone(err)) throw err; }
      return;
    }
    if (gone) return;
    throw failure ?? new Error(`Discord message ${messageId} could not be found or deleted`);
  }


  /**
   * A server's custom emojis, for the Settings status-emoji picker (#1005);
   * the primary server unless another is named (#1021). Enumerating needs the
   * bot token (rendering a known id does not — that is the public CDN), so
   * this stays server-side and returns only public fields.
   */
  async listGuildEmojis(guildId: string = this.guildId): Promise<Array<{ id: string; name: string; animated: boolean; available: boolean }>> {
    const raw = await ((await this.readyClient()) as any).rest.get(`/guilds/${guildId}/emojis`) as unknown;
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((e): e is { id: string; name: string; animated?: boolean; available?: boolean } =>
        !!e && typeof e.id === "string" && typeof e.name === "string")
      .map(e => ({ id: e.id, name: e.name, animated: e.animated === true, available: e.available !== false }));
  }

  /**
   * The server a channel belongs to (#1226): stickers are per server, and a bot can send only the stickers of the
   * server it posts in. In the channels topology `chatId` can be the server id itself; that is the answer then.
   */
  private async guildOfChannel(channelId: string | undefined): Promise<string> {
    if (!channelId) return this.guildId;
    const client = await this.readyClient() as any;
    try {
      const channel = await client.channels.fetch(channelId);
      const guildId = channel?.guildId ?? channel?.guild?.id;
      if (typeof guildId === "string" && guildId) return guildId;
    } catch { /* not a channel id — maybe the server's own id */ }
    if (client.guilds?.cache?.has?.(channelId)) return channelId;
    throw new Error("cannot tell which server this channel is in");
  }

  /**
   * The stickers of the server `target`'s channel is in (#1226) — the only ones this bot can send there. Discord's
   * standard sticker packs are not listed (they are hundreds, and not what an agent picks from).
   */
  async listStickers(target: StickerTarget): Promise<StickerList> {
    const guildId = await this.guildOfChannel(target.threadId ?? target.chatId);
    const client = await this.readyClient() as any;
    const raw = await client.rest.get(`/guilds/${guildId}/stickers`) as unknown;
    const name = client.guilds?.cache?.get?.(guildId)?.name;
    const formats: Record<number, StickerInfo["format"]> = { 1: "png", 2: "apng", 3: "lottie", 4: "gif" };
    const stickers = (Array.isArray(raw) ? raw : [])
      .filter((x): x is { id: string; name: string; tags?: unknown; format_type?: unknown; available?: unknown } =>
        !!x && typeof x.id === "string" && /^\d{15,25}$/.test(x.id) && typeof x.name === "string")
      .map(x => ({
        id: x.id,
        name: x.name,
        emoji_or_tags: typeof x.tags === "string" ? x.tags : "",
        format: formats[Number(x.format_type)] ?? "png",
        available: x.available !== false,
      }));
    return { scope: `server ${typeof name === "string" && name ? name : guildId}`, stickers };
  }

  /** #1630: this bot's own avatar (static, 64 px) from Discord's CDN, downloaded here; null when none is set. */
  async fetchBotAvatar(): Promise<StickerPreview | null> {
    const user = ((await this.readyClient()) as any).user;
    if (!user) throw new Error("not logged in");
    if (typeof user.avatar !== "string" || !user.avatar) return null;       // Discord's default avatar: says nothing
    return downloadStickerImage(user.displayAvatarURL({ extension: "png", size: 64, forceStatic: true }), { maxBytes: 256 * 1024 });
  }

  /**
   * #1630: this bot's colour in the server `channelId` belongs to — its highest coloured role (`displayHexColor`), read
   * from its own member (`members.me`: no GuildMembers intent needed); null for none.
   */
  async botAccentColor(channelId?: string): Promise<string | null> {
    const client = (await this.readyClient()) as any;
    const guildId = await this.guildOfChannel(channelId);
    const guild = client.guilds?.cache?.get?.(guildId) ?? await client.guilds.fetch(guildId);
    const me = guild?.members?.me ?? await guild?.members?.fetchMe?.();
    const hex = me?.displayHexColor;
    return typeof hex === "string" && hex !== "#000000" ? hex : null;
  }

  /** A still picture of a listed sticker, from Discord's media CDN; null for a Lottie sticker (no still image). */
  async fetchStickerPreview(sticker: StickerInfo): Promise<StickerPreview | null> {
    if (!/^\d{15,25}$/.test(sticker.id)) throw new Error("not a Discord sticker id");
    if (sticker.format === "lottie") return null;
    const url = sticker.format === "gif"
      ? `https://media.discordapp.net/stickers/${sticker.id}.gif`
      : `https://media.discordapp.net/stickers/${sticker.id}.png?size=160`;
    return downloadStickerImage(url);
  }

  /**
   * Stickers on one message (#1226): with the text's last chunk when there is text (Discord sends both together),
   * alone otherwise. Earlier chunks of a long text go first, as plain messages.
   */
  async sendStickers(chatId: string, stickers: string[], opts?: SendOpts & { text?: string }): Promise<SentMessage> {
    const channel = await this._fetchTextChannel(opts?.threadId ?? chatId);
    const chunks = opts?.text ? splitTextFenceAware(opts.text, DISCORD_MAX_LENGTH) : [];
    let first: { id: string } | undefined;
    // Every chunk is sent: `first ??= await send()` would skip the send once `first` is set (#1229 review).
    for (const chunk of chunks.slice(0, -1)) {
      const sent = await channel.send(chunk);
      first ??= sent;
    }
    const last = await channel.send(chunks.length
      ? { content: chunks[chunks.length - 1]!, stickers }
      : { stickers });
    first ??= last;
    return { messageId: first.id, chatId, threadId: opts?.threadId };
  }

  /**
   * The servers this bot is a member of, primary first (#1021). A bot can
   * react with a custom emoji from any server it is in, so these are where
   * the picker may draw from. From the gateway's guild cache: the Guilds
   * intent delivers every member server at ready, with no extra request.
   */
  async listMemberGuilds(): Promise<Array<{ id: string; name: string; primary: boolean }>> {
    const cache = ((await this.readyClient()) as any).guilds?.cache as Map<string, { id: string; name?: string }> | undefined;
    const others = [...(cache?.values() ?? [])]
      .filter(g => g.id !== this.guildId)
      .map(g => ({ id: g.id, name: typeof g.name === "string" ? g.name : "", primary: false }));
    const primaryName = cache?.get(this.guildId)?.name;
    return [{ id: this.guildId, name: typeof primaryName === "string" ? primaryName : "", primary: true }, ...others];
  }

  private checkedMessageChannel(channelId: string, messageId: string, requireChannel = true): string {
    if (!isDiscordSnowflake(messageId) || (requireChannel && !isDiscordSnowflake(channelId))) {
      throw new Error("Invalid Discord channel or message ID");
    }
    return channelId;
  }

  async react(chatId: string, messageId: string, emoji: string, threadId?: string): Promise<void> {
    // A Discord thread is its own channel — a message posted in a topic thread
    // lives there, not in the parent channel, so react on threadId when given.
    const channelId = this.checkedMessageChannel(threadId ?? chatId, messageId);
    const encoded = encodeURIComponent(emoji);
    try {
      // Direct REST call — single API request instead of 3 (fetchChannel → fetchMessage → react)
      await ((await this.readyClient()) as any).rest.put(
        `/channels/${channelId}/messages/${messageId}/reactions/${encoded}/@me`
      );
      return;
    } catch (directError) {
      // Reaction PUT is idempotent: retrying cannot create a duplicate. The
      // high-level discord.js path also normalizes custom emoji and refreshes
      // stale channel/message state, so it is a useful recovery path rather than
      // merely repeating the same request. Do not swallow both failures — the
      // MCP react tool must not return "ok" for a reaction nobody can see.
      try {
        const channel = await this._fetchTextChannel(channelId);
        const message = await channel.messages.fetch(messageId);
        await message.react(emoji);
        return;
      } catch (fallbackError) {
        throw new Error(
          `Discord reaction failed: ${(fallbackError as Error).message}`,
          { cause: directError },
        );
      }
    }
  }

  async unreact(chatId: string, messageId: string, emoji: string, threadId?: string): Promise<void> {
    // Same routing as react: a thread is its own channel. Only the bot's OWN
    // reaction is removed (@me) — other users' and sibling bots' stay.
    const channelId = this.checkedMessageChannel(threadId ?? chatId, messageId);
    const encoded = encodeURIComponent(emoji);
    try {
      await ((await this.readyClient()) as any).rest.delete(
        `/channels/${channelId}/messages/${messageId}/reactions/${encoded}/@me`
      );
      return;
    } catch (directError) {
      try {
        const channel = await this._fetchTextChannel(channelId);
        // force: a cached Message may predate the reaction (REST react()
        // bypasses the cache), and a stale cache miss is not removal evidence.
        const message = await channel.messages.fetch({ message: messageId, force: true });
        // resolve() is undefined when the emoji was never applied — nothing to
        // remove, which still satisfies "not there anymore".
        await message.reactions.resolve(emoji)?.users.remove();
        return;
      } catch (fallbackError) {
        throw new Error(
          `Discord reaction removal failed: ${(fallbackError as Error).message}`,
          { cause: directError },
        );
      }
    }
  }

  // ── Chat ID management ──────────────────────────────────────────────────

  getChatId(): string | null { return this.lastChatId; }
  setChatId(chatId: string): void { this.lastChatId = chatId; }

  /**
   * Verify a prospective guild/general-channel binding using the already
   * authenticated gateway client.  This is deliberately read-only: the
   * FleetManager only commits the YAML binding after this positive probe and a
   * second, fenced adapter rebuild succeeds.
   */
  async verifyBinding(groupId: string, generalChannelId?: string): Promise<import("../types.js").BindingProbe> {
    const client = await this.readyClient();
    const guild = await client.guilds.fetch(String(groupId));
    if (!guild) throw new Error("guild not found");
    if (!generalChannelId) {
      return {
        group_id: String(guild.id),
        group_name: guild.name ?? null,
        can_view: true,
        can_send: true,
      };
    }
    const channel = await guild.channels.fetch(String(generalChannelId));
    if (!channel || !channel.isTextBased()) throw new Error("target channel not found or not text-based");
    const member = guild.members.me ?? (client.user ? await guild.members.fetch(client.user.id) : null);
    const permissions = member ? channel.permissionsFor(member) : null;
    const canView = !!permissions?.has(PermissionFlagsBits.ViewChannel);
    const canSend = !!permissions?.has(PermissionFlagsBits.SendMessages);
    if (!canView || !canSend) throw new Error("bot lacks view/send permission in target channel");
    return {
      group_id: String(guild.id),
      group_name: guild.name ?? null,
      channel_id: String(channel.id),
      channel_name: "name" in channel && typeof channel.name === "string" ? channel.name : null,
      can_view: canView,
      can_send: canSend,
    };
  }

  // ── File download ──────────────────────────────────────────────────────

  async downloadAttachment(fileId: string): Promise<string> {
    const url = this.attachmentUrls.get(fileId);
    if (!url) throw new Error(`No URL for attachment: ${fileId}`);
    // M-4556: an embed image's URL is the poster's host, not Discord's CDN — bounded (public hosts only, redirects checked
    // by hand, a timeout and a byte cap, no partial file). Real attachments keep the CDN download below.
    if (fileId.startsWith("embed-img-")) {
      const localPath = join(this.inboxDir, inboxTempName(fileId, url.split("/").pop()?.split("?")[0] ?? "image"));
      await downloadEmbedImage(url, localPath);
      return localPath;
    }
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Download failed: ${response.status}`);
    // #2959: unique per download — the inbox is shared by every bot on the host.
    const filename = inboxTempName(fileId, url.split("/").pop()?.split("?")[0] ?? "file");
    const localPath = join(this.inboxDir, filename);
    const dest = createWriteStream(localPath);
    const body = response.body;
    if (!body) throw new Error("No response body");
    await pipeline(Readable.fromWeb(body as import("stream/web").ReadableStream), dest);
    return localPath;
  }

  // ── Intent-oriented methods ──────────────────────────────────────────

  async promptUser(chatId: string, text: string, choices: Choice[], opts?: SendOpts): Promise<string> {
    const channelId = opts?.threadId ?? chatId;
    const channel = await this._fetchTextChannel(channelId);

    const select = new StringSelectMenuBuilder()
      .setCustomId(`${DISCORD_PROMPT_SELECT_PREFIX}${randomBytes(6).toString("hex")}`)
      .setPlaceholder("Choose an option")
      .addOptions(choices.map(choice => ({
        label: choice.label.slice(0, 100),
        value: choice.id.slice(0, 100),
      })));
    const row = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select);

    const msg = await channel.send({ content: text, components: [row] });
    return msg.id;
  }

  async notifyAlert(chatId: string, alert: AlertData, opts?: SendOpts): Promise<SentMessage> {
    if (alert.choices && (alert.choices.length > 0 || alert.clippedApproval)) {
      const channelId = opts?.threadId ?? chatId;
      const channel = await this._fetchTextChannel(channelId);

      const msg = await channel.send({
        ...promptBody(alert),
        // The Needs you list carries names and titles people chose: it never pings anybody.
        ...(alert.type === "needs_you" ? { allowedMentions: { parse: [] } } : {}),
        components: buttonRows(alert.choices),
      });
      // The address this adapter's own callbacks report for these buttons
      // (guild + channel as thread), not the caller's spelling of it (#1131).
      // A native slash command addresses its channel as the chat; the button
      // click then arrived with chatId = guild and every nonce check rejected it.
      // Exactly the callback's value, even when no group_id is configured
      // (guildId is then "" in both places).
      return { messageId: msg.id, chatId: this.guildId, threadId: channelId };
    }
    return this.sendText(chatId, alert.message, alert.type === "needs_you" ? { ...opts, allowedMentions: { parse: [] } } : opts);
  }

  /**
   * Edit an alert's text while keeping its buttons.
   *
   * The two platforms disagree about what *omitting* the buttons means, and the
   * disagreement is exactly inverted:
   *
   *   Telegram — omitting `reply_markup` CLEARS the keyboard.
   *   Discord  — omitting `components` KEEPS whatever is already there.
   *
   * So an `editAlert` with no choices used to clear the buttons on one platform and
   * preserve them on the other, from the same call site. `components` is therefore
   * always sent, empty array included: `alert.choices` is the single description of
   * what the message should end up with, on both platforms.
   */
  async editAlert(chatId: string, messageId: string, alert: AlertData, opts?: SendOpts): Promise<void> {
    const channel = await this._fetchTextChannel(opts?.threadId ?? chatId);
    const msg = await channel.messages.fetch(messageId);
    await msg.edit({
      // A prompt's next step reads as its first post does: a cut is marked, never silent.
      ...(alert.type === "interactive_prompt" ? promptBody(alert) : { content: truncatePreview(stripPlaceRefs(alert.message), DISCORD_MAX_LENGTH) }),
      components: buttonRows(alert.choices ?? []),
      ...(alert.type === "needs_you" ? { allowedMentions: { parse: [] } } : {}),
    });
  }

  // ── Topology: create channel ────────────────────────────────────────────

  private async _resolveCategory(): Promise<string> {
    const guild = await (await this.readyClient()).guilds.fetch(this.guildId);
    await guild.channels.fetch();
    const existing = guild.channels.cache.find(
      (c: { type: ChannelType; name: string }) => c.type === ChannelType.GuildCategory && c.name === this.categoryName,
    );
    if (existing) return existing.id;
    const cat = await guild.channels.create({
      name: this.categoryName,
      type: ChannelType.GuildCategory,
    });
    return cat.id;
  }

  private async ensureCategoryId(): Promise<string> {
    if (!this.categoryIdPromise) {
      this.categoryIdPromise = this._resolveCategory().catch((err) => {
        this.categoryIdPromise = undefined;
        throw err;
      });
    }
    return this.categoryIdPromise;
  }

  async createTopic(name: string): Promise<string> {
    const guild = await (await this.readyClient()).guilds.fetch(this.guildId);
    const categoryId = await this.ensureCategoryId();

    try {
      const channel = await guild.channels.create({
        name,
        type: ChannelType.GuildText,
        parent: categoryId,
      });
      return channel.id;
    } catch (err: unknown) {
      // 10003 = Unknown Channel — category was deleted externally
      if ((err as { code?: number }).code === 10003) {
        this.categoryIdPromise = undefined;
        const freshId = await this.ensureCategoryId();
        const channel = await guild.channels.create({
          name,
          type: ChannelType.GuildText,
          parent: freshId,
        });
        return channel.id;
      }
      throw err;
    }
  }

  async deleteTopic(topicId: number | string): Promise<void> {
    // #3055 review (Prism P1): this connection's own General channel is never deleted, whether or not an agent is
    // configured as its General (a secondary connection has none).
    if (this.generalChannelId && String(topicId) === String(this.generalChannelId)) throw new Error("the General topic is never deleted");
    const channel = await (await this.readyClient()).channels.fetch(String(topicId));
    // Only delete GuildText channels created by createTopic — never categories or forums. Anything else is refused
    // out loud (delete_instance reports topic_deleted from this), never skipped as if it were done.
    if (!channel) throw new Error("Unknown Channel");
    if (!("type" in channel) || (channel as { type: ChannelType }).type !== ChannelType.GuildText || !("delete" in channel)) {
      throw new Error("not a topic channel AgEnD creates (a text channel), so it was left alone");
    }
    await (channel as { delete(): Promise<unknown> }).delete();
  }

  async probeTopicPresence(topicId: number | string): Promise<TopicPresence> {
    // Topology probes are passive. In particular, they must not call
    // readyClient(): doing so starts/waits for a reconnect, and the old boolean
    // API then converted that transport failure into "topic missing".
    const before = this.getHealthSnapshot();
    const generation = before.generation;
    if (before.status !== "connected" || !before.isReady || this.reconnectPromise) {
      return { status: "unknown", generation, reason: "adapter-not-ready" };
    }
    const client = this.client;
    try {
      const channel = await client.channels.fetch(String(topicId), { force: true });
      const after = this.getHealthSnapshot();
      if (client !== this.client
        || after.generation !== generation
        || after.status !== "connected"
        || !after.isReady
        || this.reconnectPromise) {
        return { status: "unknown", generation: after.generation, reason: "adapter-generation-changed" };
      }
      // A null/empty view is not provider proof. Only Discord's explicit
      // Unknown Channel response below is strong enough to say "missing".
      return channel == null
        ? { status: "unknown", generation, reason: "empty-channel-view" }
        : { status: "present", generation };
    } catch (err) {
      const after = this.getHealthSnapshot();
      if (client !== this.client
        || after.generation !== generation
        || after.status !== "connected"
        || !after.isReady
        || this.reconnectPromise) {
        return { status: "unknown", generation: after.generation, reason: "adapter-generation-changed" };
      }
      const code = err && typeof err === "object" ? (err as { code?: unknown }).code : undefined;
      if (code === 10003 || code === "10003") {
        return { status: "missing", generation, evidence: "discord-unknown-channel" };
      }
      return { status: "unknown", generation, reason: "provider-probe-failed" };
    }
  }
}

// ── Helpers ──────────────────────────────────────────────────────────────

export { SECRET_ASK_BUTTON_PREFIX, SECRET_ASK_MODAL_PREFIX } from "../../prompts/registry.js";
