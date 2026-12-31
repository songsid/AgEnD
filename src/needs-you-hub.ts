import {
  NEEDS_ACK_PREFIX,
  promptCallbackPattern,
} from "./prompts/registry.js";
/**
 * #1386: the fleet side of "Needs you". One derivation (needs-you.ts), recomputed on change, rendered to:
 * - each world's live message in its General and, optionally, its admins' DMs — only that world's items (§5.0, §5), and
 *   the fleet's own items in every world that has fleet admins (M-5657);
 * - the web, globally: SSE `needs` and a `needs` field on /ui/poll (§6).
 * Plus Acknowledge for delivery items, from a world's live message (its admins, its items) or from the web (any); and
 * for task board cards (#2246 step 3), Confirm, Send back and Answer from the live message — the two that need words
 * ask for them as a reply to a prompt the bot posts, which only the admin who clicked may answer.
 *
 * #2352: a card with a lane (the instance that handed it out, else its project's lead) is listed in that instance's own
 * channel instead — one live message per lane, the same renderer, its buttons and prompts bound to that message and
 * place. A world's General keeps everything else.
 *
 * The prompt window tracks the buttons without editing the live message. Its renderer owns every edit, including
 * retiring old generations. Each 128-bit nonce is bound to the world, chat, thread and message that showed it.
 */
import { PromptWindow } from "./prompts/window.js";
import { PromptReplyReceipts } from "./prompts/reply-receipts.js";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "./backend/kiro-engine-ledger.js";
import type { ChannelAdapter } from "./channel/types.js";
import { isMessageEditLoss } from "./channel/message-edit-errors.js";
import { neutralizeWebEchoText } from "./web-channel-echo.js";
import {
  chatVerbs, HUB_ROOM_HISTORY_ITEM, hubHoldRef, deliveryDigest, digestAge, deriveNeedsYou, formatQuotaResetTime, itemsForWorld, itemsForLane, lanesOf, quotaDigest, quotaStateHash, renderLiveMessage, renderSignature, messageLink, instanceLink,
  type BackendSignInInput, type ChatVerb, type DeliveryInput, type InstanceInput, type MissedOfflineInput, type NeedsYouItem, type PromptInput, type QuotaGroup, type TaskInput, type WorldPlace,
} from "./needs-you.js";
import { BACKEND_LABELS } from "./interaction-observation.js";
import { GroupMembership, topicUrl } from "./topic-link.js";
import { NeedsYouLiveMessage, canonicalTarget, samePlace, type LiveAcks, type LivePointer, type LiveTarget } from "./needs-you-live.js";

const ACK_RE = promptCallbackPattern(NEEDS_ACK_PREFIX, /([0-9a-f]{32}):(ack|confirm|back|answer|retry|close|policy|work)$/);
/** A Send back or Answer prompt waits this long for its reply (monotonic). */
export const TASK_REPLY_TTL_MS = 10 * 60_000;
/** Send back / Answer prompts open at once, being sent or waiting for their reply, over every card and person (#2306 review). */
export const TASK_REPLY_MAX = 32;
const BACKSTOP_MS = 10_000;
const ATTENTION_WINDOW_MS = 24 * 60 * 60_000;
/** M-4863 (#5607): a dismissed quota-account line returns on its own after this ceiling even if nothing else changed. */
export const QUOTA_ACK_CEILING_MS = 24 * 60 * 60_000;
/** awaiting_input pings (DM, browser) only once it has lasted this long; the list itself is never delayed (§6.3). */
export const AWAITING_PING_MIN_MS = 5_000;
const DM_MIN_MS = 60_000;
/** An Acknowledge button's capability lapses this long after it was minted, whether or not a renewal replaced it. */
export const ACK_TTL_MS = 15 * 60_000;

export interface NeedsYouWorld {
  id: string;
  place: WorldPlace;
  adapter: ChannelAdapter;
}

export interface NeedsYouHubContext {
  contactSuggestions?(): NeedsYouItem[];
  compatibilityUpdates?(): NeedsYouItem[];
  hostAlerts?(): NeedsYouItem[];
  dataDir: string;
  /** Wall clock, for item ages and the outbox window. */
  now(): number;
  /** Monotonic clock, for every rate limit and debounce. */
  mono(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  prompts(): PromptInput[];
  instances(): InstanceInput[];
  deliveries(sinceIso: string): DeliveryInput[];
  /** The live world owning an instance, or undefined. */
  ownerOf(instance: string): string | undefined;
  worlds(): NeedsYouWorld[];
  /**
   * M-5657: this instance has no chat of its own by design (it runs through the Windows Runtime), so its items are the
   * fleet's. Never true for one whose bot is not connected: that stays on the web, not in another bot's chat.
   */
  withoutChat?(instance: string): boolean;
  /** Where a world's fleet notices go (its General), or null. */
  noticeTarget(world: string): LiveTarget | null;
  /** #2352: an instance's own channel (its topic in its world's group, or its ClassicBot room), or null. */
  laneTarget?(instance: string): LiveTarget | null;
  /**
   * #2355 review: where a card's buttons belong NOW, read from the board (not from the last render): `{ lane }` (no lane:
   * General), or null when the card no longer waits for the person (the board answers a move by its version).
   */
  taskRoute?(code: string): { lane?: string } | null;
  /** An instance's own thread/topic id, for its link. */
  instanceTopic(instance: string): string | undefined;
  /** An instance's display name for the chat's lines (its raw name when it has none). */
  instanceName?(instance: string): string;
  isFleetAdmin(userId: string, world: string): boolean;
  fleetAdmins(world: string): string[];
  emitSse(event: string, data: unknown): void;
  /** outbox.acknowledge: true when this call acknowledged it; throws on a write error. */
  acknowledge(deliveryId: string, by: string): boolean;
  /** Missed-while-offline Telegram rows (Needs you type `missed`). */
  missedOffline?(): MissedOfflineInput[];
  /** true when this call removed the missed row. */
  acknowledgeMissed?(id: string, by: string): boolean;
  /** M-3749: dismiss an agent's missing-MCP item; false when nothing was outstanding. */
  acknowledgeMcpMissing?(instance: string): boolean;
  /** Task board cards waiting for the person (#2246 step 3); none when the board is not open. */
  tasks?(): TaskInput[];
  backendSignIns?(): BackendSignInInput[];
  signInKeepAlive?(): import("./needs-you.js").SignInKeepAliveInput[];
  configIssues?(): NonNullable<import("./needs-you.js").NeedsYouInputs["configIssues"]>;
  hubExecution?(): import("./needs-you.js").HubExecutionAttentionInput[];
  /** M-3543: shared agents whose Hub share lapsed (their backend or folder changed since they were shared). */
  hubShareLapses?(): import("./needs-you.js").HubShareLapseInput[];
  hubShareBlocks?(): import("./needs-you.js").HubShareBlockInput[];
  /** M-5838: the addresses of the Hub this computer runs. */
  hubAddresses?(): import("./hub-address-attention.js").HubAddressInput[];
  /** M-5838: "Got it" on an address that was opened from outside. */
  hubAddressGotIt?(origin: string): void;
  /** M-5856: active external-address spikes / Hub-wide email cap alerts on this Hub host. */
  hubExternalSpikes?(): import("./hub-address-attention.js").HubExternalSpikeInput[];
  /** M-5856: "Got it" on an external-address spike alert (silences for 1h). */
  hubExternalSpikeGotIt?(origin: string, kind: string): void;
  /** S-1554: agents can read Hub room history by default: told once, and put away for the whole Fleet. False: nothing left to put away. */
  hubRoomHistory?(): { since: number; detail: string } | null;
  hubRoomHistoryGotIt?(): boolean;
  /** M-4097 P3: open first-policy holds (SharingPolicyAttention.items()). */
  hubAccess?(): { id: string; since: number; url: string } | undefined;
  hubUnanswered?(): import("./needs-you.js").HubUnansweredInput[];
  hubPolicyHolds?(): import("./needs-you.js").HubPolicyHoldInput[];
  hubHolds?(): import("./needs-you.js").HubHoldInput[];
  runtimeUpdates?(): import("./needs-you.js").RuntimeUpdateAttentionInput[];
  tmuxHolds?(): import("./needs-you.js").TmuxHoldInput[];
  /** M-4350 PR 2: sub-topics whose deletion waits on a person (SubTopicController.pendingDeletions). */
  subTopicDeletes?(): import("./sub-topic-controller.js").SubTopicPendingDelete[];
  /**
   * The person's move on a card from the chat: confirm it, send it back with `text` (the reason), or answer its blocked
   * question with `text`. Checked against the version the button showed; the answer is said to the clicker.
   */
  taskAction?(action: TaskAction): { ok: boolean; message: string };
  /** M-5659: a press on one of needs-you-actions.ts's buttons, already checked (who, where, whose item): what to tell the presser. */
  itemAction?(verb: ItemVerb, itemId: string, place: { adapterId: string; chatId: string; threadId?: string; userId: string }): Promise<string>;
  /** M-5659: the list was derived again. */
  itemsChanged?(items: readonly NeedsYouItem[]): void;
  settings(): { liveMessage: boolean; dm: boolean };
  stopping(): boolean;
  t(key: string, ...args: Array<string | number>): string;
  log(level: "info" | "warn" | "debug", message: string, extra?: Record<string, unknown>): void;
}

export type TaskVerb = "confirm" | "back" | "answer";
export type ItemVerb = Exclude<ChatVerb, "ack" | TaskVerb>;
const ITEM_VERB_LABEL: Record<ItemVerb, string> = { retry: "needs.hub_retry_button", close: "needs.hub_close_button", policy: "needs.hub_policy_button", work: "needs.sub_topic_button" };
export interface TaskAction {
  verb: TaskVerb;
  code: string;
  version: number;
  /** The reason (back) or the answer (answer). */
  text?: string;
  /** The person, as the platform names them. */
  by: { platform: string; userId: string; username?: string };
}

/**
 * A Send back or Answer prompt, waiting for its reply in the place it was posted. It keeps whose card it is and the
 * world as it was (its connection, its place): the reply is taken only while they still hold (#2306 review).
 */
interface PendingReply {
  world: string;
  instance: string;
  /** #2352: the lane whose channel the prompt is in (absent: General). */
  lane?: string;
  adapter: ChannelAdapter;
  placeKey: string;
  /** Its reservation: one prompt per world, card, person and verb at a time. */
  askKey: string;
  chatId: string;
  threadId?: string;
  messageId: string;
  userId: string;
  username?: string;
  verb: "back" | "answer";
  code: string;
  version: number;
  deadline: number;
}

/** A reply to a message, as the inbound handler sees it (InboundMessage's fields). */
export interface ReplyMessage {
  adapterId: string;
  chatId: string;
  threadId?: string;
  replyTo?: string;
  messageId: string;
  userId: string;
  username?: string;
  text: string;
}

interface AckEntry {
  world: string;
  /** The renderer that minted it: revoking is per renderer, so a replaced one cannot revoke its successor's. */
  owner: symbol;
  /** Monotonic deadline: past it the capability is stale, whatever happened to renewals (#1398 review). */
  deadline: number;
  title: string;
  chatId: string;
  threadId?: string;
  messageId?: string;
  /** What the button does: Acknowledge a delivery, a person's move on a task card, or an item's own decision. */
  verb: ChatVerb;
  itemId: string;
  deliveryId?: string;
  deliveryIds?: readonly string[];
  missedId?: string;
  /** M-3749: Acknowledge dismisses this instance's missing-MCP item. */
  mcpMissing?: true;
  /** S-1554: "Got it" puts the Hub room history notice away. */
  roomHistory?: true;
  /** M-4863 (#5607): "Got it" dismisses this account's quota-paused group until state changes or ceiling passes. */
  quotaAck?: QuotaGroup;
  card?: { code: string; version: number };
  instance: string;
  /** The world the item names itself, when it has no instance to ask about (a missed message without one). */
  itemOwner?: string;
  /** #2352: the lane whose message showed it (absent: General). */
  lane?: string;
}

interface QuotaAckRecord {
  stateHash: string;
  agents: string[];
  resetsAt: number | null;
  resumeFailedAgents: string[];
  dismissedAt: number;
  by: string;
}

export interface AckCallback {
  callbackData: string;
  chatId: string;
  threadId?: string;
  messageId: string;
  userId?: string;
  username?: string;
  ack?(notice?: string): void;
}

/** What the web receives: the items without their chat coordinates or internal grouping scratch fields. */
export type WebNeedsItem = Omit<NeedsYouItem, "promptAt" | "deliveryIds" | "usageAccount" | "fleetWide">;

/** What a renderer is built for, besides its adapter: platform and group. */
function placeKey(place: WorldPlace): string {
  return `${place.type}|${place.groupId ?? ""}`;
}

/** #2352: a live message's key — its world (General, as before #2352) or `<world>#lane:<instance>` (a lane's channel). */
export function liveKey(world: string, lane: string | null): string {
  return lane ? `${world}#lane:${lane}` : world;
}
const LANE_SEP = "#lane:";

/** M-5657: the kinds of item without an instance that chats list. A kind that is not named here stays on the web. */
const FLEET_WIDE_REASONS: ReadonlySet<NeedsYouItem["reason"]> = new Set<NeedsYouItem["reason"]>([
  "config_invalid", "config_fallback", "compatibility", "backend_signin", "host_health", "tmux_hold",
  "hub_access", "hub_unavailable", "hub_member_unavailable", "hub_execution_hold", "hub_room_history",
  "task_review", "task_blocked", "task_stalled",
]);

/**
 * Whether chats list this item without an instance. Two of the named kinds have a case that stays on the web: an offer
 * to turn on host monitoring (nothing waits), and an update's own "starting agents" (it says why an open page gets no
 * answer, and is gone in a moment). A failed Runtime update has no reason of its own (`dialog`, for older pages).
 */
function chatListsFleetItem(item: NeedsYouItem): boolean {
  if (item.id === "host:monitoring-suggestion" || item.id.startsWith("tmux-hold:-:update:")) return false;
  return item.runtimeUpdate === true || FLEET_WIDE_REASONS.has(item.reason);
}

export class NeedsYouHub {
  private items: NeedsYouItem[] = [];
  private webSignature = "";
  private readonly worldSignature = new Map<string, string>();
  private readonly worldSeen = new Map<string, Set<string>>();
  /** Each world's renderer, pinned to the adapter and place it was built for (#1398 review): a replaced adapter or
   *  moved place gets a new renderer, and the old one can no longer publish. */
  private readonly live = new Map<string, { renderer: NeedsYouLiveMessage; adapter: ChannelAdapter; placeKey: string; world: string; lane: string | null }>();
  private readonly acks = new PromptWindow<AckEntry>(() => this.ctx.mono(), 512);
  private readonly replies = new PromptWindow<PendingReply>(() => this.ctx.mono());
  private readonly replyReceipts: PromptReplyReceipts;
  /** Prompts on their way: reserved before the send, released when it is posted or fails (#2306 review). */
  private readonly asking = new Set<string>();
  /**
   * #2341 review r2: replies already taken, by `<chatId>|<messageId>`, until the prompt's TTL — so another bot's copy of
   * the same message (a shared group) is dropped by the inbound handler, not handed to an agent as input.
   */
  private readonly taken = new Map<string, number>();
  private readonly dmSeen = new Map<string, Set<string>>();
  private readonly dmLastAt = new Map<string, number>();
  /** Per world: the ids waiting to be DMed, and the one timer that will send them. */
  private readonly dmPending = new Map<string, Set<string>>();
  private readonly dmTimer = new Map<string, unknown>();
  private pending: unknown = null;
  private backstop: unknown = null;
  private stopped = false;
  /** The first computation after start: what waits then is not news (a restart edits, it does not post or DM). */
  private seeded = false;
  private hubAttentionFailedSince: number | null = null;

  /** #1990: a DM links into the group only for a confirmed member. */
  private readonly membership: GroupMembership;
  /** M-4863 (#5607): persisted per-account "Got it" acknowledgements (needs-you-quota-acks.json, mode 0o600). */
  private readonly quotaAcks = new Map<string, QuotaAckRecord>();

  constructor(private readonly ctx: NeedsYouHubContext) {
    this.membership = new GroupMembership({ now: () => ctx.mono() });
    this.replyReceipts = new PromptReplyReceipts(join(ctx.dataDir, "needs-you-replies.json"), () => ctx.now());
    this.loadQuotaAcks();
  }

  start(): void {
    this.recompute();
    const tick = () => { this.backstop = this.ctx.setTimer(tick, BACKSTOP_MS); this.recompute(); };
    this.backstop = this.ctx.setTimer(tick, BACKSTOP_MS);
  }

  /** Something that may change the list happened: recompute once, soon (coalesced). */
  poke(): void {
    if (this.stopped || this.pending !== null) return;
    this.pending = this.ctx.setTimer(() => { this.pending = null; this.recompute(); }, 0);
  }

  // Keep recent rendered groups across SSE replacements so a click in flight
  // cannot pick up new arrivals. Unknown/evicted keys never select by agent.
  private readonly webGroups = new Map<string, readonly string[]>();
  private readonly webQuotaGroups = new Map<string, QuotaGroup>();

  private quotaAckPath(): string { return join(this.ctx.dataDir, "needs-you-quota-acks.json"); }

  private loadQuotaAcks(): void {
    try {
      const parsed = JSON.parse(readFileSync(this.quotaAckPath(), "utf8")) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
      for (const [accountKey, raw] of Object.entries(parsed as Record<string, unknown>)) {
        const v = raw as Partial<QuotaAckRecord>;
        if (!v || typeof v !== "object") continue;
        if (typeof v.stateHash !== "string" || !Array.isArray(v.agents) || !v.agents.every(a => typeof a === "string")) continue;
        if (v.resetsAt !== null && (typeof v.resetsAt !== "number" || !Number.isFinite(v.resetsAt))) continue;
        if (!Array.isArray(v.resumeFailedAgents) || !v.resumeFailedAgents.every(a => typeof a === "string")) continue;
        if (typeof v.dismissedAt !== "number" || !Number.isFinite(v.dismissedAt) || typeof v.by !== "string") continue;
        this.quotaAcks.set(accountKey, {
          stateHash: v.stateHash,
          agents: [...new Set(v.agents)].sort(),
          resetsAt: v.resetsAt,
          resumeFailedAgents: [...new Set(v.resumeFailedAgents)].sort(),
          dismissedAt: v.dismissedAt,
          by: v.by,
        });
      }
    } catch { /* missing or unreadable: start empty */ }
  }

  private saveQuotaAcks(): boolean {
    const out: Record<string, QuotaAckRecord> = {};
    for (const [k, v] of this.quotaAcks) out[k] = v;
    try {
      writeFileAtomic(this.quotaAckPath(), JSON.stringify(out, null, 2) + "\n");
      return true;
    } catch (err) {
      this.ctx.log("warn", "Needs you: could not save quota acknowledgements", { err: String((err as Error)?.message ?? err) });
      return false;
    }
  }

  private isQuotaDismissed(group: QuotaGroup, nowMs: number): boolean {
    const rec = this.quotaAcks.get(group.accountKey);
    if (!rec) return false;
    // Trigger 4: 24 h ceiling.
    if (nowMs - rec.dismissedAt >= QUOTA_ACK_CEILING_MS) return false;
    // Trigger 2: known reset time passed while agents are still paused (only if dismissed before that reset).
    const effectiveReset = rec.resetsAt ?? group.resetsAt;
    if (effectiveReset !== null && nowMs >= effectiveReset && rec.dismissedAt < effectiveReset) return false;
    // Trigger 1: another agent on that account ran out of quota.
    if (group.agents.some(a => !rec.agents.includes(a))) return false;
    // Trigger 3: quota returned and an agent failed to resume.
    if (group.resumeFailedAgents.some(a => !rec.resumeFailedAgents.includes(a))) return false;
    return true;
  }

  /**
   * Once seeded, prune accounts whose agents have all resumed (so a future outage re-appears fresh),
   * and shrink partially-resumed agent sets so a resumed agent running out again triggers return.
   */
  private pruneQuotaAcks(): void {
    if (this.quotaAcks.size === 0) return;
    const activeByAccount = new Map<string, Set<string>>();
    const failedByAccount = new Map<string, Set<string>>();
    for (const item of this.items) {
      if (item.reason !== "usage_limit" || !item.usageAccount || !item.instance) continue;
      const key = item.usageAccount.key;
      let set = activeByAccount.get(key);
      if (!set) { set = new Set(); activeByAccount.set(key, set); }
      set.add(item.instance);
      if (item.usageAccount.resumeFailed) {
        let fset = failedByAccount.get(key);
        if (!fset) { fset = new Set(); failedByAccount.set(key, fset); }
        fset.add(item.instance);
      }
    }
    let changed = false;
    for (const [accountKey, rec] of [...this.quotaAcks]) {
      const active = activeByAccount.get(accountKey);
      if (!active || active.size === 0) {
        this.quotaAcks.delete(accountKey);
        changed = true;
        continue;
      }
      const nextAgents = rec.agents.filter(a => active.has(a));
      const failed = failedByAccount.get(accountKey);
      const nextFailed = rec.resumeFailedAgents.filter(a => failed?.has(a));
      if (nextAgents.length === 0) {
        this.quotaAcks.delete(accountKey);
        changed = true;
      } else if (nextAgents.length !== rec.agents.length || nextFailed.length !== rec.resumeFailedAgents.length) {
        this.quotaAcks.set(accountKey, {
          ...rec,
          agents: nextAgents,
          resumeFailedAgents: nextFailed,
          stateHash: quotaStateHash(accountKey, nextAgents, nextFailed),
        });
        changed = true;
      }
    }
    if (changed) this.saveQuotaAcks();
  }

  private quotaDigestFor(items: readonly NeedsYouItem[], nowMs: number): NeedsYouItem[] {
    return quotaDigest(items, nowMs, (group, now) => this.isQuotaDismissed(group, now));
  }

  /** The current list for the web (global, §5.0). */
  webItems(): WebNeedsItem[] {
    const digested = deliveryDigest(this.quotaDigestFor(this.items, this.ctx.now()));
    return digested.map(({ promptAt: _promptAt, deliveryIds, usageAccount: _usageAccount, fleetWide: _fleetWide, ...row }) => {
      if (row.quotaGroup) {
        this.webQuotaGroups.delete(row.id);
        this.webQuotaGroups.set(row.id, row.quotaGroup);
        if (this.webQuotaGroups.size > 256) this.webQuotaGroups.delete(this.webQuotaGroups.keys().next().value!);
      }
      if (!deliveryIds) return row;
      const id = "delivery-group:" + createHash("sha256").update(JSON.stringify([row.instance, deliveryIds])).digest("hex");
      this.webGroups.delete(id);
      this.webGroups.set(id, deliveryIds);
      if (this.webGroups.size > 256) this.webGroups.delete(this.webGroups.keys().next().value!);
      return { ...row, id };
    });
  }

  /** M-5659: an item as it is now, derived again, if this world's chats may show it: a decision never rests on the last render. */
  currentItem(id: string, world: string): NeedsYouItem | undefined {
    this.recompute();
    const item = this.stopped ? undefined : this.items.find(i => i.id === id);
    return item && this.inWorld(item, world) ? item : undefined;
  }

  recompute(): void {
    if (this.stopped) return;
    const now = this.ctx.now();
    this.replies.active();
    let deliveries: DeliveryInput[] = [];
    try {
      deliveries = this.ctx.deliveries(new Date(now - ATTENTION_WINDOW_MS).toISOString());
    } catch (err) {
      this.ctx.log("warn", "Needs you: could not read the delivery outbox", { err: String((err as Error)?.message ?? err) });
    }
    let tasks: TaskInput[] = [];
    try { tasks = this.ctx.tasks?.() ?? []; } catch (err) {
      this.ctx.log("warn", "Needs you: could not read the task board", { err: String((err as Error)?.message ?? err) });
    }
    let hubExecution: import("./needs-you.js").HubExecutionAttentionInput[] = [];
    try { hubExecution = this.ctx.hubExecution?.() ?? []; this.hubAttentionFailedSince = null; }
    catch {
      this.hubAttentionFailedSince ??= now;
      hubExecution = [{ id: "storage-unavailable", kind: "hold", agent: "", messageId: "", exposureId: "", since: this.hubAttentionFailedSince }];
    }
    let hubHolds: import("./needs-you.js").HubHoldInput[] = [];
    try { hubHolds = this.ctx.hubHolds?.() ?? []; } catch { /* the holds are also in the fleet log */ }
    this.items = deriveNeedsYou({ prompts: this.ctx.prompts(), instances: this.ctx.instances(), deliveries, tasks, backendSignIns: this.ctx.backendSignIns?.() ?? [], signInKeepAlive: (() => { try { return this.ctx.signInKeepAlive?.() ?? []; } catch { return []; } })(), configIssues: this.ctx.configIssues?.() ?? [], hubExecution, hubHolds, subTopicDeletes: (() => { try { return this.ctx.subTopicDeletes?.() ?? []; } catch { return []; } })(), hubShareLapses: (() => { try { return this.ctx.hubShareLapses?.() ?? []; } catch { return []; } })(), hubShareBlocks: (() => { try { return this.ctx.hubShareBlocks?.() ?? []; } catch { return []; } })(), hubAddresses: (() => { try { return this.ctx.hubAddresses?.() ?? []; } catch { return []; } })(), hubExternalSpikes: (() => { try { return this.ctx.hubExternalSpikes?.() ?? []; } catch { return []; } })(), hubRoomHistory: (() => { try { return this.ctx.hubRoomHistory?.() ?? null; } catch { return null; } })(), hubAccess: this.ctx.hubAccess?.(), hubUnanswered: this.ctx.hubUnanswered?.() ?? [], hubPolicyHolds: (() => { try { return this.ctx.hubPolicyHolds?.() ?? []; } catch { return []; } })(), runtimeUpdates: this.ctx.runtimeUpdates?.() ?? [], tmuxHolds: (() => { try { return this.ctx.tmuxHolds?.() ?? []; } catch { return []; } })(), missedOffline: this.ctx.missedOffline?.() ?? [], ownerOf: i => this.ctx.ownerOf(i) });
    try { this.items.push(...(this.ctx.contactSuggestions?.() ?? [])); }
    catch (error) { this.ctx.log("warn", "Could not read Classic contact suggestions", { reason: error instanceof Error ? error.message : "unavailable" }); }

    this.items.push(...(this.ctx.compatibilityUpdates?.() ?? []));
    this.items.push(...(this.ctx.hostAlerts?.() ?? []));
    for (const item of this.items) {
      const home = item.lane ?? item.instance;
      if (item.owner === undefined && this.isFleets(home) && (home !== "" || chatListsFleetItem(item))) item.fleetWide = true;
    }
    if (this.seeded) this.pruneQuotaAcks();
    this.ctx.itemsChanged?.(this.items);
    const webSig = renderSignature(this.quotaDigestFor(this.items, now), now);
    if (webSig !== this.webSignature) {
      this.webSignature = webSig;
      this.ctx.emitSse("needs", { items: this.webItems() });
    }

    const settings = this.ctx.settings();
    const worlds = this.ctx.worlds();
    const worldIds = new Set(worlds.map(w => w.id));
    for (const [key, pinned] of this.live) {
      const current = worlds.find(w => w.id === pinned.world);
      if (!settings.liveMessage || !current) {
        this.live.delete(key); this.worldSignature.delete(key); this.worldSeen.delete(key);
        void pinned.renderer.disable();
      } else if (current.adapter !== pinned.adapter || placeKey(current.place) !== pinned.placeKey) {
        // Another adapter (or place) under the same id: the old renderer stops without touching anything — its adapter
        // may be gone — and a new one picks up from the persisted pointer.
        this.live.delete(key); this.worldSignature.delete(key); this.worldSeen.delete(key);
        pinned.renderer.abandon();
      } else if (pinned.lane !== null && !this.laneUsable(pinned.lane, pinned.world)) {
        // #2352: the lane is gone from this world (its instance removed or moved, its channel gone): its message says
        // so, without buttons, and is forgotten. A lane that is merely empty stays, saying nothing waits.
        this.live.delete(key); this.worldSignature.delete(key); this.worldSeen.delete(key);
        void pinned.renderer.disable(this.ctx.t("needs.live_moved"));
      }
    }
    if (!settings.dm) for (const id of [...this.dmPending.keys()]) this.cancelDms(id);
    for (const id of [...this.dmPending.keys()]) if (!worldIds.has(id)) this.cancelDms(id);
    const seeding = !this.seeded;
    this.seeded = true;
    const saved = settings.liveMessage ? Object.keys(this.readPointers()) : [];
    for (const world of worlds) {
      const mine = this.quotaDigestFor(itemsForWorld(this.items, world.id, this.hasAdmins(world.id)), now);
      if (seeding) this.dmSeen.set(world.id, new Set(mine.map(i => i.id)));
      if (settings.liveMessage) {
        // General, every lane with cards now, and every lane whose message is still out there (from before a restart,
        // or emptied since): those render too, so a stale list never keeps its old lines.
        const lanes = new Set<string>(lanesOf(this.items, world.id));
        for (const k of saved) if (k.startsWith(world.id + LANE_SEP)) lanes.add(k.slice(world.id.length + LANE_SEP.length));
        for (const [, pinned] of this.live) if (pinned.world === world.id && pinned.lane !== null) lanes.add(pinned.lane);
        for (const lane of [null, ...[...lanes].filter(l => this.laneUsable(l, world.id))]) {
          const key = liveKey(world.id, lane);
          const listed = this.quotaDigestFor(itemsForLane(this.items, world.id, lane, this.listsFleetWide(world)), now);
          if (seeding) this.worldSeen.set(key, new Set(listed.map(i => i.id)));
          const seen = this.worldSeen.get(key) ?? new Set<string>();
          const fresh = listed.filter(i => !i.quiet && !seen.has(i.id));
          this.worldSeen.set(key, new Set(listed.map(i => i.id)));
          let pinned = this.live.get(key);
          if (!pinned) {
            pinned = { renderer: this.makeLive(world, lane), adapter: world.adapter, placeKey: placeKey(world.place), world: world.id, lane };
            this.live.set(key, pinned);
          }
          // The chat's line names an alert, not its reading: a new sample is no change of the list.
          const sig = renderSignature(listed.map(({ hostAlert: _hostAlert, ...item }) => item), now);
          if (sig !== this.worldSignature.get(key)) {
            this.worldSignature.set(key, sig);
            pinned.renderer.changed(fresh.length > 0);
          }
        }
      }
      if (settings.dm) this.queueDms(world, mine, now);
    }
  }

  // ── Whose item it is (§5.0, M-5657) ────────────────────────────────────────────────────────────────────────

  /** An item placed here is the fleet's, not one bot's: it names no instance, or one without a chat of its own. */
  private isFleets(home: string): boolean {
    return home === "" || this.ctx.withoutChat?.(home) === true;
  }

  /** The fleet's own items are for its admins: a live world whose own list names at least one. */
  private hasAdmins(world: string): boolean {
    return this.ctx.worlds().some(w => w.id === world) && this.ctx.fleetAdmins(world).length > 0;
  }

  /** Two bots may share one room (one group, one General): the first one lists the fleet's items there, once. */
  private listsFleetWide(world: NeedsYouWorld): boolean {
    if (!this.hasAdmins(world.id)) return false;
    const target = this.ctx.noticeTarget(world.id);
    if (!target) return false;
    const first = this.ctx.worlds().find(w => {
      if (w.place.type !== world.place.type || !this.hasAdmins(w.id)) return false;
      const other = this.ctx.noticeTarget(w.id);
      return !!other && samePlace(canonicalTarget(other), canonicalTarget(target));
    });
    return first?.id === world.id;
  }

  /**
   * Whether an item is `world`'s NOW — asked of the fleet at every click, reply and DM, never taken from the last
   * derivation (#1398 review): its lane's or instance's world; the world it names itself when it has no instance; and
   * the fleet's own items in any world with fleet admins.
   */
  private inWorld(p: { instance: string; lane?: string; owner?: string }, world: string): boolean {
    const home = p.lane ?? p.instance;
    if (!home && p.owner !== undefined) return p.owner === world;
    const owner = home ? this.ctx.ownerOf(home) : undefined;
    if (owner !== undefined) return owner === world;
    return this.isFleets(home) && this.hasAdmins(world);
  }

  // ── Live messages ──────────────────────────────────────────────────────────────────────────────────────────

  private pointerPath(): string { return join(this.ctx.dataDir, "needs-you-message.json"); }

  private readPointers(): Record<string, LivePointer> {
    try {
      const parsed = JSON.parse(readFileSync(this.pointerPath(), "utf8")) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
      const out: Record<string, LivePointer> = {};
      for (const [world, p] of Object.entries(parsed as Record<string, unknown>)) {
        const v = p as Partial<LivePointer>;
        if (v && typeof v.chatId === "string" && typeof v.messageId === "string" && (v.threadId === undefined || typeof v.threadId === "string")) {
          out[world] = { chatId: v.chatId, messageId: v.messageId, ...(v.threadId !== undefined ? { threadId: v.threadId } : {}) };
        }
      }
      return out;
    } catch { return {}; }
  }

  private writePointer(world: string, pointer: LivePointer | null): void {
    const all = this.readPointers();
    if (pointer) all[world] = pointer; else delete all[world];
    try { writeFileAtomic(this.pointerPath(), JSON.stringify(all, null, 2) + "\n"); }
    catch (err) { this.ctx.log("warn", "Needs you: could not save where the live message is", { world, err: String((err as Error)?.message ?? err) }); }
  }

  /** A line's words: why it waits — and for a card, which card and what it asks or lacks (the chat shows no detail). */
  private lineTitle(item: NeedsYouItem, nowMs?: number): string {
    if (item.deliveryCount) return this.ctx.t("needs.delivery_group", item.deliveryCount);
    // M-4863 (#5607): one line per quota-paused account with compact agent list and reset status.
    if (item.quotaGroup) {
      const now = nowMs ?? this.ctx.now?.() ?? Date.now();
      const g = item.quotaGroup;
      const count = g.agents.length;
      const base = g.resetPassed
        ? this.ctx.t(count === 1 ? "needs.quota_account_passed_one" : "needs.quota_account_passed", g.accountLabel, count)
        : g.resetsAt !== null
          ? this.ctx.t(count === 1 ? "needs.quota_account_resets_one" : "needs.quota_account_resets", g.accountLabel, count, formatQuotaResetTime(g.resetsAt, now))
          : this.ctx.t(count === 1 ? "needs.quota_account_unknown_one" : "needs.quota_account_unknown", g.accountLabel, count);
      const sep = this.ctx.t("needs.mcp_missing_sep");
      const names = g.agents.map(a => this.ctx.instanceName?.(a) || a);
      const compact = names.length <= 3
        ? names.join(sep)
        : [...names.slice(0, 3), this.ctx.t("needs.quota_agents_more", names.length - 3)].join(sep);
      const failed = g.resumeFailedAgents.length > 0
        ? this.ctx.t("needs.quota_resume_failed", g.resumeFailedAgents.map(a => this.ctx.instanceName?.(a) || a).join(sep))
        : "";
      return [base, compact, failed].filter(Boolean).join(" · ");
    }
    // #2822: a usage-limit hold names its model in the title (the chat shows no detail line).
    if (item.reason === "claude_safeguard") return this.ctx.t("needs.reason.claude_safeguard", item.detail);
    if (item.modelSwitch) {
      const s = item.modelSwitch;
      return this.ctx.t(`needs.model_switch.${s.cause}`, s.original, s.served, this.ctx.t(`needs.model_switch.${s.scope}`));
    }
    // M-3381: a world's restricted-mode suggestions, one line: how many rooms, and where to act.
    if (item.contactSuggestionCount) return this.ctx.t("needs.contact_suggestions", item.contactSuggestionCount);
    // M-3749: names and profiles in the list's language (zh: 「：」「、」「（）」).
    if (item.mcpMissing) {
      const m = item.mcpMissing;
      return this.ctx.t("needs.mcp_missing_line", this.ctx.t("needs.reason.mcp_missing"),
        this.ctx.t("needs.mcp_missing_detail", m.names.join(this.ctx.t("needs.mcp_missing_sep")), m.from, m.to));
    }
    // M-4600 (#5372): which connectors the turn waits on, and where to connect them.
    if (item.connectorSignin) {
      const c = item.connectorSignin;
      return this.ctx.t("needs.connector_signin_line", this.ctx.t("needs.reason.connector_signin", c.connectors.join(this.ctx.t("needs.mcp_missing_sep"))),
        this.ctx.t("needs.connector_signin_step"));
    }
    if (item.subTopicPending) return this.ctx.t("needs.reason.sub_topic_uncommitted", neutralizeWebEchoText(item.subTopicPending.title.replace(/\s+/g, " ")));
    if (item.hubRetry || item.hubClose) return `${this.ctx.t("needs.hub_hold_line")} · ${hubHoldRef(item)}`;
    if (item.hubShareBlocked) return this.ctx.t("needs.deliveries_held_line", this.ctx.t("needs.reason.hub_share_blocked"), this.ctx.t(`needs.hub_share_blocked_${item.hubShareBlocked}`));
    if (item.hubAddress) return this.ctx.t("needs.reason_line", this.ctx.t("needs.reason.hub_address"), this.ctx.t(`needs.hub_address_${item.hubAddress.kind}`, item.hubAddress.origin.replace(/^https:\/\//, "")));
    if (item.hubExternalSpike) return this.ctx.t("needs.reason_line", this.ctx.t("needs.reason.hub_external_spike"), item.detail);
    if (item.hubRoomHistory) return this.ctx.t("needs.reason_line", this.ctx.t("needs.reason.hub_room_history"), item.detail);
    if (item.hubUnanswered) return this.ctx.t("needs.deliveries_held_line", this.ctx.t("needs.reason.hub_unanswered",
      item.hubUnanswered.count > 99 ? "99+" : item.hubUnanswered.count, formatQuotaResetTime(item.since, this.ctx.now())), this.ctx.t("needs.hub_unanswered_step"));
    if (item.reason === "deliveries_held" || item.reason === "unsent_text") return this.ctx.t("needs.deliveries_held_line", this.ctx.t(`needs.reason.${item.reason}`), this.ctx.t(`needs.${item.reason}_step`));
    if (item.signInChecklist) return this.ctx.t("needs.reason_line", this.ctx.t("needs.reason.backend_signin"), BACKEND_LABELS[item.signInChecklist.backend] ?? item.signInChecklist.backend);
    if (item.reason === "hub_access") return this.ctx.t("needs.hub_access_line");
    // A fleet-wide card says which one and why it waits: its title and question are people's own words, for the web.
    if (item.fleetWide && item.card) return this.ctx.t("needs.reason_line", this.ctx.t(`needs.reason.${item.reason}`), item.card.code);
    if (item.type === "host" || item.reason === "hub_unavailable" || item.reason === "hub_member_unavailable")
      return this.ctx.t("needs.reason_line", this.ctx.t(`needs.reason.${item.reason}`), item.detail);
    const reason = item.runtimeUpdate ? this.ctx.t("runtime.update.attention") : item.reason === "usage_limit"
      ? this.ctx.t("needs.reason.usage_limit", item.detail || "Claude")
      : this.ctx.t(`needs.reason.${item.kiroChoice ? "kiro_choice" : item.reason}`);
    return (item.type === "task" || item.type === "config" || item.type === "missed" || item.type === "runtime" || item.generalLocation || item.keepAlive || item.reason === "backend_missing" || item.reason === "model_unavailable") && item.detail ? `${reason}: ${item.detail}` : reason;
  }

  /** #2352: a lane can carry a list here: its instance is this world's now, and has a channel of its own. */
  private laneUsable(lane: string, world: string): boolean {
    return this.ctx.ownerOf(lane) === world && !!this.ctx.laneTarget?.(lane);
  }

  /** Where a list (General, or a lane's) is posted now, or null. */
  private listTarget(world: string, lane: string | null | undefined): LiveTarget | null {
    if (!lane) return this.ctx.noticeTarget(world);
    return this.laneUsable(lane, world) ? this.ctx.laneTarget!(lane) : null;
  }

  private makeLive(world: NeedsYouWorld, lane: string | null): NeedsYouLiveMessage {
    const ctx = this.ctx;
    const key = liveKey(world.id, lane);
    const owner = Symbol(key);
    return new NeedsYouLiveMessage({
      world: key,
      now: () => ctx.mono(),
      setTimer: (fn, ms) => ctx.setTimer(fn, ms),
      clearTimer: h => ctx.clearTimer(h),
      target: () => { const t = this.listTarget(world.id, lane); return t ? canonicalTarget(t) : null; },
      enabled: () => ctx.settings().liveMessage,
      stopping: () => ctx.stopping() || this.stopped,
      // The same world means the same adapter object and place it was built for, not just the same id.
      worldExists: () => ctx.worlds().some(w => w.id === world.id && w.adapter === world.adapter && placeKey(w.place) === placeKey(world.place)),
      content: () => {
        const now = ctx.now();
        const mine = deliveryDigest(this.quotaDigestFor(itemsForLane(this.items, world.id, lane, this.listsFleetWide(world)), now));
        const lines = mine.map(item => ({
          item, title: this.lineTitle(item, now),
          link: item.fleetWide ? undefined : item.promptAt ? messageLink(world.place, item.promptAt) : instanceLink(world.place, ctx.instanceTopic(item.instance)),
          ...(item.instance && ctx.instanceName ? { name: ctx.instanceName(item.instance) } : {}),
        }));
        const rendered = renderLiveMessage(lines, now, (k, ...a) => ctx.t(k, ...a), lane ? "needs.live_header_lane" : "needs.live_header");
        return { empty: mine.length === 0, ...rendered };
      },
      post: async (target, text, choices) => {
        const sent = await world.adapter.notifyAlert(target.chatId, { type: "needs_you", instanceName: "", message: text, choices },
          { ...(target.threadId ? { threadId: target.threadId } : {}), editable: true });   // M-5189: a list with no button to press is edited too
        return { ...canonicalTarget(target), messageId: sent.messageId };
      },
      edit: async (pointer, text, choices) => {
        if (!world.adapter.editAlert) throw new Error("adapter cannot edit an alert");
        await world.adapter.editAlert(pointer.chatId, pointer.messageId, { type: "needs_you", instanceName: "", message: text, choices },
          pointer.threadId ? { threadId: pointer.threadId } : undefined);
      },
      isEditLoss: isMessageEditLoss,
      remove: async pointer => { await world.adapter.deleteMessage?.(pointer.chatId, pointer.messageId, pointer.threadId); },
      loadPointer: () => this.readPointers()[key] ?? null,
      savePointer: pointer => this.writePointer(key, pointer),
      mintAcks: (_generation, place, items) => this.mintAcks(world.id, owner, place, items, lane),
      revokeAcks: () => this.revokeAcks(owner),
      log: (message, extra) => ctx.log("info", `Needs you: ${message}`, extra),
      text: { stopped: ctx.t("needs.live_stopped"), off: ctx.t("needs.live_off") },
    });
  }

  private mintAcks(world: string, owner: symbol, place: LiveTarget & { messageId?: string }, items: NeedsYouItem[], lane: string | null = null): LiveAcks {
    const minted: AckEntry[] = [];
    const mint = (item: NeedsYouItem, verb: AckEntry["verb"], label: string) => {
      const entry: AckEntry = {
        world, owner,
        title: (item.card?.code || item.quotaGroup?.accountLabel || (item.instance && (this.ctx.instanceName?.(item.instance) || item.instance)) || item.missedId || "").replace(/[\p{C}]/gu, " ").trim().slice(0, 80),
        deadline: this.ctx.mono() + ACK_TTL_MS, chatId: place.chatId, ...(place.threadId !== undefined ? { threadId: place.threadId } : {}),
        ...(place.messageId ? { messageId: place.messageId } : {}), verb, itemId: item.id, instance: item.instance, ...(lane ? { lane } : {}),
        ...(item.deliveryIds ? { deliveryIds: item.deliveryIds } : {}),
        ...(item.deliveryId ? { deliveryId: item.deliveryId } : {}), ...(item.missedId ? { missedId: item.missedId } : {}), ...(item.card ? { card: { ...item.card } } : {}),
        ...(!item.instance && item.owner !== undefined ? { itemOwner: item.owner } : {}),
        ...(item.reason === "mcp_missing" ? { mcpMissing: true as const } : {}),
        ...(item.hubRoomHistory ? { roomHistory: true as const } : {}),
        ...(item.quotaGroup ? { quotaAck: item.quotaGroup } : {}),
      };
      const nonce = this.acks.mint(entry);
      minted.push(entry);
      return { id: `${NEEDS_ACK_PREFIX}${nonce}:${verb}`, label };
    };
    const choices = items.flatMap(item => {
      if (item.quotaGroup) return [mint(item, "ack", this.ctx.t("needs.quota_got_it_button", item.quotaGroup.accountLabel))];
      if (item.hubRoomHistory) return [mint(item, "ack", this.ctx.t("needs.quota_got_it_button", this.ctx.t("needs.reason.hub_room_history")))];
      if (item.deliveryIds) return [mint(item, "ack", this.ctx.t("needs.ack_group", item.deliveryIds.length, item.instance))];
      if (item.deliveryId) return [mint(item, "ack", this.ctx.t("needs.ack_button", item.instance))];
      if (item.missedId) return [mint(item, "ack", this.ctx.t("needs.ack_button", item.instance || item.missedId))];
      if (item.reason === "mcp_missing") return [mint(item, "ack", this.ctx.t("needs.ack_button", item.instance))];
      const own = chatVerbs(item).filter((v): v is ItemVerb => v in ITEM_VERB_LABEL);
      const about = (item.subTopicPending?.title || this.ctx.instanceName?.(item.instance) || item.instance).slice(0, 40);
      // One agent can have several held questions: each one's buttons say which (the name is cut, the reference never).
      const which = item.hubRetry || item.hubClose ? `${about} · ${hubHoldRef(item)}` : about;
      if (own.length) return own.map(verb => mint(item, verb, this.ctx.t(ITEM_VERB_LABEL[verb], which)));
      if (item.type !== "task" || !item.card || item.reason === "task_stalled") return [];   // #3647: nothing to answer here
      if (item.fleetWide && item.reason === "task_blocked") return [];   // its question is not shown here, so neither is Answer
      const code = item.card.code;
      return item.reason === "task_review"
        ? [mint(item, "confirm", this.ctx.t("needs.task_confirm_button", code)), mint(item, "back", this.ctx.t("needs.task_back_button", code))]
        : [mint(item, "answer", this.ctx.t("needs.task_answer_button", code))];
    });
    return { choices, bind: pointer => { for (const e of minted) e.messageId = pointer.messageId; } };
  }

  private revokeAcks(owner: symbol): void {
    this.acks.closeWhere(entry => entry.owner === owner);
  }

  // ── Acknowledge ────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * A click on a live message's Acknowledge. true when it was ours (handled, whatever the answer), false otherwise.
   * Stale capabilities (an older render, a replaced message, a restart) only answer the clicker: the live message is
   * never edited from here — that would strip the current keyboard of the same message.
   */
  handleCallback(data: AckCallback, adapterId: string): boolean {
    if (!data.callbackData.startsWith(NEEDS_ACK_PREFIX)) return false;
    const m = ACK_RE.exec(data.callbackData);
    const found = m ? this.acks.get(m[1]) : undefined;
    const entry = found && found.entry.verb === m?.[2] ? found.entry : undefined;
    // An unbound post, an unknown nonce, or a stale callback from another place has no authority.
    if (!entry?.messageId) { data.ack?.(this.ctx.t("needs.ack_stale")); return true; }
    const wrongPlace = entry.world !== adapterId || !samePlace(entry, data) || data.messageId !== entry.messageId;
    if (found?.ended) {
      const title = !wrongPlace && data.userId && this.ctx.isFleetAdmin(data.userId, adapterId) ? entry.title : "";
      data.ack?.(title ? this.ctx.t("needs.ack_stale_named", title) : this.ctx.t("needs.ack_stale"));
      return true;
    }
    if (wrongPlace) { data.ack?.(this.ctx.t("buttons.wrong_place")); return true; }
    if (!data.userId || !this.ctx.isFleetAdmin(data.userId, adapterId)) { data.ack?.(this.ctx.t("buttons.admin_only")); return true; }
    // §5.0: the item must still belong to this world — for a laned card, its lane's world (#2352);
    // for an account-level quota group, filter agents to those still owned by this world at click time.
    const scopedQuotaAck = entry.quotaAck ? (() => {
      const agents = entry.quotaAck.agents.filter(agent => this.inWorld({ instance: agent }, adapterId));
      if (agents.length === 0) return null;
      const resumeFailedAgents = entry.quotaAck.resumeFailedAgents.filter(agent => this.inWorld({ instance: agent }, adapterId));
      return { ...entry.quotaAck, agents, resumeFailedAgents, stateHash: quotaStateHash(entry.quotaAck.accountKey, agents, resumeFailedAgents) };
    })() : undefined;
    const ownedByWorld = entry.quotaAck ? scopedQuotaAck !== null : this.inWorld({ instance: entry.instance, lane: entry.lane, owner: entry.itemOwner }, adapterId);
    if (!ownedByWorld) { data.ack?.(this.ctx.t("needs.ack_not_this_world")); return true; }
    // #2352: and a card must still wait where this button showed it (its lead or dispatcher changed: elsewhere now).
    // #2355 review: read now — the card's route (a lead changed) and the list's place (a lane's topic moved or went).
    if (entry.card && (!this.stillInLane(entry.card.code, entry.lane) || !this.placeStill(adapterId, entry.lane, entry.chatId, entry.threadId))) {
      data.ack?.(this.ctx.t("needs.task_moved")); return true;
    }
    const platform = this.ctx.worlds().find(w => w.id === adapterId)?.place.type ?? "chat";
    if (entry.verb === "ack") {
      const who = `${platform}:${data.userId}`;
      if (scopedQuotaAck) {
        const outcome = this.acknowledgeQuota(scopedQuotaAck, who);
        data.ack?.(outcome === "done" ? this.ctx.t("needs.quota_ack_done") : this.ctx.t(`needs.ack_${outcome}`));
        return true;
      }
      const outcome = entry.roomHistory ? this.acknowledgeRoomHistory()
        : entry.mcpMissing ? this.acknowledgeMcpMissing(entry.instance, who)
        : entry.missedId ? this.acknowledgeMissed(entry.missedId, who)
        : entry.deliveryIds ? this.acknowledgeGroup(entry.deliveryIds, who)
        : this.acknowledge(entry.deliveryId!, who);
      data.ack?.(this.ctx.t(`needs.ack_${outcome}`));
      return true;
    }
    if (entry.verb in ITEM_VERB_LABEL) {
      const answer = this.ctx.itemAction?.(entry.verb as ItemVerb, entry.itemId, { adapterId, chatId: entry.chatId, ...(entry.threadId !== undefined ? { threadId: entry.threadId } : {}), userId: data.userId })
        ?? Promise.resolve(this.ctx.t("needs.action_gone"));
      void answer.then(text => data.ack?.(text), err => {
        this.ctx.log("warn", "Needs you: an action from the chat failed", { verb: entry.verb, err: String((err as Error)?.message ?? err) });
        data.ack?.(this.ctx.t("needs.action_failed"));
      });
      return true;
    }
    const card = entry.card!;
    const by = { platform, userId: data.userId, ...(data.username ? { username: data.username } : {}) };
    if (entry.verb === "confirm") {
      const outcome = this.ctx.taskAction?.({ verb: "confirm", code: card.code, version: card.version, by }) ?? { ok: false, message: this.ctx.t("needs.task_board_closed") };
      data.ack?.(outcome.message);
      this.poke();
      return true;
    }
    // Send back and Answer take words: a prompt the clicker answers by replying to it (handleReply). One prompt per
    // world, card, person and verb at a time, reserved before the send (#2306 review): a second press while one is on
    // its way or still waits is told so, and the prompts open over everything are capped.
    const askKey = `${adapterId}|${card.code}|${data.userId}|${entry.verb}`;
    if (this.asking.has(askKey) || this.pendingFor(askKey)) { data.ack?.(this.ctx.t("needs.task_reply_already", card.code)); return true; }
    if (this.asking.size + this.livePending() >= TASK_REPLY_MAX) { data.ack?.(this.ctx.t("needs.task_reply_busy")); return true; }
    this.asking.add(askKey);
    data.ack?.(this.ctx.t("needs.task_reply_asked"));
    void this.askForReply(entry, entry.verb as "back" | "answer", by, askKey);
    return true;
  }

  /**
   * #2352: a card still routes to this lane (or, for no lane, to General) — asked of the board now (#2355 review: a
   * project's lead can change with the card's version unchanged, and the last render may not have seen it yet). One
   * that no longer waits for the person is left to the board, which answers by its version.
   */
  private stillInLane(code: string, lane: string | undefined): boolean {
    if (this.ctx.taskRoute) {
      const route = this.ctx.taskRoute(code);
      return route === null || (route.lane ?? undefined) === lane;
    }
    const now = this.items.find(i => i.type === "task" && i.card?.code === code);
    return !now || (now.lane ?? undefined) === lane;
  }

  /** #2355 review: a list's place (its lane's channel, or General) is still where this button or prompt is. */
  private placeStill(world: string, lane: string | undefined, chatId: string, threadId: string | undefined): boolean {
    const target = this.listTarget(world, lane);
    return !!target && samePlace(target, { chatId, ...(threadId !== undefined ? { threadId } : {}) });
  }

  /** A prompt for this reservation still waits for its reply. */
  private pendingFor(askKey: string): boolean {
    for (const r of this.replies.active()) if (r.askKey === askKey) return true;
    return false;
  }

  /** Prompts still waiting for their reply (lapsed ones go). */
  private livePending(): number {
    return [...this.replies.active()].length;
  }

  /**
   * The card's instance is still this world's, the world still the same connection in the same place, and its notice
   * place still where the prompt is: else a reply there is not this world's to take (#2306 review — an instance that
   * moved to another world, a replaced connection, a new notice room).
   */
  private stillHere(p: { world: string; instance: string; lane?: string; code?: string; adapter: ChannelAdapter; placeKey: string; chatId: string; threadId?: string }): boolean {
    if (!this.inWorld(p, p.world)) return false;
    const now = this.ctx.worlds().find(w => w.id === p.world);
    if (!now || now.adapter !== p.adapter || placeKey(now.place) !== p.placeKey) return false;
    // #2352: the card still waits in this lane, and the lane's (or General's) place is still where the prompt is.
    if (p.code !== undefined && !this.stillInLane(p.code, p.lane)) return false;
    return this.placeStill(p.world, p.lane, p.chatId, p.threadId);
  }

  /** Post the prompt for a Send back's reason or an answer, and wait for the clicker's reply to it. */
  private async askForReply(entry: AckEntry, verb: "back" | "answer", by: TaskAction["by"], askKey: string): Promise<void> {
    const card = entry.card!;
    try {
      const world = this.ctx.worlds().find(w => w.id === entry.world);
      if (!world || this.stopped) return;
      const target = { world: entry.world, instance: entry.instance, ...(entry.lane ? { lane: entry.lane } : {}), code: card.code,
        adapter: world.adapter, placeKey: placeKey(world.place), chatId: entry.chatId, ...(entry.threadId !== undefined ? { threadId: entry.threadId } : {}) };
      // #2355 review: and again before the prompt goes out — the card's route and the place as they are now.
      if (!this.stillHere(target)) return;
      const who = by.username ? ` (@${by.username})` : "";
      const text = this.ctx.t(verb === "back" ? "needs.task_back_prompt" : "needs.task_answer_prompt", card.code, who, Math.round(TASK_REPLY_TTL_MS / 60_000));
      const sent = await world.adapter.sendText(entry.chatId, text, entry.threadId !== undefined ? { threadId: entry.threadId } : undefined);
      const address = { ...canonicalTarget(target), messageId: sent.messageId };
      // Keep only the address and opener on disk. A post that went stale in flight still needs to refuse a reply.
      try { this.replyReceipts.remember({ ...address, world: world.id, platform: world.place.type, userId: by.userId, code: card.code }); }
      catch { this.ctx.log("warn", "Needs you: could not save the reply prompt address", { code: card.code }); }
      // While it was on its way the fleet may have stopped, or the card's instance, the connection or the room moved.
      if (this.stopped || !this.stillHere(target)) return;
      const pending: PendingReply = {
        ...target, askKey, messageId: sent.messageId,
        userId: by.userId, ...(by.username ? { username: by.username } : {}), verb, code: card.code, version: card.version,
        deadline: this.ctx.mono() + TASK_REPLY_TTL_MS,
      };
      this.replies.add(this.replyKey(world.place.type, address), pending);
    } catch (err) {
      this.ctx.log("warn", "Needs you: could not ask for a reply", { code: card.code, err: String((err as Error)?.message ?? err) });
    } finally {
      this.asking.delete(askKey);
    }
  }

  private replyKey(platform: string, place: LivePointer): string {
    return JSON.stringify([platform, place.chatId, place.threadId ?? null, place.messageId]);
  }

  /** Take one exact reply or explain that its prompt has already ended. Other messages flow on. */
  handleReply(msg: ReplyMessage): boolean {
    if (!msg.replyTo || this.wasTakenReply(msg.chatId, msg.messageId)) return false;
    // A sibling bot in a shared guild may receive the reply first. The pending prompt's own world grants authority.
    const worlds = this.ctx.worlds();
    const receiving = worlds.find(world => world.id === msg.adapterId);
    if (!receiving) return false;
    const address = { ...canonicalTarget(msg), messageId: msg.replyTo, platform: receiving.place.type };
    const key = this.replyKey(address.platform, address);
    const pending = this.replies.get(key)?.entry;
    const receipt = this.replyReceipts.get(address);
    const owner = pending ?? receipt;
    if (!owner || msg.userId !== owner.userId) return false;
    const world = worlds.find(world => world.id === owner.world && world.place.type === address.platform);
    const current = pending && this.stillHere(pending);
    if (current && !this.ctx.isFleetAdmin(msg.userId, owner.world)) return false;
    this.replies.close(key);
    if (msg.messageId) {
      this.taken.set(`${msg.chatId}|${msg.messageId}`, this.ctx.mono() + TASK_REPLY_TTL_MS);
      for (const [k, until] of this.taken) if (this.taken.size > 256 || this.ctx.mono() >= until) this.taken.delete(k); else break;
    }
    if (!pending || !current) {
      this.replyNotice(receiving.adapter, msg, this.ctx.t("needs.task_reply_ended", owner.code), owner.code);
      return true;
    }
    const text = msg.text.trim();
    const platform = world?.place.type ?? "chat";
    const outcome = text
      ? this.ctx.taskAction?.({ verb: pending.verb, code: pending.code, version: pending.version, text,
        by: { platform, userId: msg.userId, ...(msg.username ? { username: msg.username } : {}) } }) ?? { ok: false, message: this.ctx.t("needs.task_board_closed") }
      : { ok: false, message: this.ctx.t("needs.task_reply_empty", pending.code) };
    this.poke();
    if (world) this.replyNotice(world.adapter, msg, outcome.message, pending.code);
    return true;
  }

  private replyNotice(adapter: ChannelAdapter, msg: ReplyMessage, text: string, code: string): void {
    void adapter.sendText(msg.chatId, text, { ...(msg.threadId !== undefined ? { threadId: msg.threadId } : {}), replyTo: msg.messageId })
      .catch(err => this.ctx.log("warn", "Needs you: could not answer a reply", { code, err: String((err as Error)?.message ?? err) }));
  }

  /**
   * #2341 review r2: this message (another bot's copy of it) was already taken as a prompt's answer. The inbound handler
   * asks it first and drops the copy: it is neither a second answer nor an agent's input.
   */
  wasTakenReply(chatId: string, messageId: string | undefined): boolean {
    if (!messageId) return false;
    const until = this.taken.get(`${chatId}|${messageId}`);
    if (until === undefined) return false;
    if (this.ctx.mono() >= until) { this.taken.delete(`${chatId}|${messageId}`); return false; }
    return true;
  }

  /** The web's Acknowledge: any item (the web is global, §5.0). `principal` is "web:<session handle>" or "cli". */
  webAcknowledge(itemId: string, principal: string): { status: 200 | 400 | 404 | 409 | 500; message: string } {
    if (itemId.startsWith("quota-ack:")) {
      const group = this.webQuotaGroups.get(itemId);
      if (!group) return { status: 409, message: this.ctx.t("needs.ack_stale") };
      const stillActive = this.items.some(i => i.reason === "usage_limit" && i.usageAccount?.key === group.accountKey);
      if (!stillActive) return { status: 409, message: this.ctx.t("needs.ack_already") };
      const outcome = this.acknowledgeQuota(group, principal);
      return {
        status: outcome === "failed" ? 500 : 200,
        message: outcome === "done" ? this.ctx.t("needs.quota_ack_done") : this.ctx.t(`needs.ack_${outcome}`),
      };
    }
    if (itemId.startsWith("delivery-group:")) {
      const ids = this.webGroups.get(itemId);
      if (!ids) return { status: 409, message: this.ctx.t("needs.ack_stale") };
      const outcome = this.acknowledgeGroup(ids, principal);
      return { status: outcome === "failed" ? 500 : 200, message: this.ctx.t(`needs.ack_${outcome}`) };
    }
    if (itemId.startsWith("hub-address:")) {
      const address = this.items.find(i => i.id === itemId)?.hubAddress;
      if (!address) return { status: 409, message: this.ctx.t("needs.ack_already") };
      if (address.kind !== "public") return { status: 400, message: "Not an item that can be acknowledged" };
      try { this.ctx.hubAddressGotIt?.(address.origin); } catch (err) {
        this.ctx.log("warn", "Needs you: a Hub address notice could not be put away", { err: String((err as Error)?.message ?? err) });
        return { status: 500, message: this.ctx.t("needs.ack_failed") };
      }
      this.poke();
      return { status: 200, message: this.ctx.t("needs.ack_done") };
    }
    if (itemId === HUB_ROOM_HISTORY_ITEM) {
      const outcome = this.acknowledgeRoomHistory();
      return { status: outcome === "failed" ? 500 : outcome === "already" ? 409 : 200, message: this.ctx.t(`needs.ack_${outcome}`) };
    }
    if (itemId.startsWith("hub-external-spike:")) {
      const spike = this.items.find(i => i.id === itemId)?.hubExternalSpike;
      if (!spike) return { status: 409, message: this.ctx.t("needs.ack_already") };
      try { this.ctx.hubExternalSpikeGotIt?.(spike.origin, spike.kind); } catch (err) {
        this.ctx.log("warn", "Needs you: a Hub external-address spike notice could not be put away", { err: String((err as Error)?.message ?? err) });
        return { status: 500, message: this.ctx.t("needs.ack_failed") };
      }
      this.poke();
      return { status: 200, message: this.ctx.t("needs.ack_done") };
    }
    const delivery = /^delivery:([A-Za-z0-9._:-]{1,128})$/.exec(itemId);
    const missed = /^missed:([A-Za-z0-9._:-]{1,128})$/.exec(itemId);
    const mcp = itemId.startsWith("mcp-missing:") ? this.items.find(i => i.id === itemId && i.reason === "mcp_missing") : undefined;
    if (!delivery && !missed && !itemId.startsWith("mcp-missing:")) return { status: 400, message: "Not an item that can be acknowledged" };
    const listed = this.items.some(i => i.id === itemId);
    if (!listed) return { status: 409, message: this.ctx.t("needs.ack_already") };
    const outcome = mcp ? this.acknowledgeMcpMissing(mcp.instance, principal)
      : missed ? this.acknowledgeMissed(itemId, principal) : this.acknowledge(delivery![1], principal);
    return { status: outcome === "failed" ? 500 : 200, message: this.ctx.t(`needs.ack_${outcome}`) };
  }

  private acknowledgeRoomHistory(): "done" | "already" | "failed" {
    try { if (!this.ctx.hubRoomHistoryGotIt?.()) return "already"; } catch (err) {
      this.ctx.log("warn", "Needs you: the Hub room history notice could not be put away", { err: String((err as Error)?.message ?? err) });
      return "failed";
    }
    this.poke();
    return "done";
  }

  private acknowledgeQuota(group: QuotaGroup, by: string): "done" | "already" | "failed" {
    const now = this.ctx.now();
    if (this.isQuotaDismissed(group, now)) return "already";
    const prev = this.quotaAcks.get(group.accountKey);
    const prevActive = !!prev
      && now - prev.dismissedAt < QUOTA_ACK_CEILING_MS
      && !(prev.resetsAt !== null && now >= prev.resetsAt && prev.dismissedAt < prev.resetsAt);
    const agents = prevActive ? [...new Set([...prev.agents, ...group.agents])].sort() : [...group.agents].sort();
    const resumeFailedAgents = prevActive
      ? [...new Set([...prev.resumeFailedAgents, ...group.resumeFailedAgents])].sort()
      : [...group.resumeFailedAgents].sort();
    const next: QuotaAckRecord = {
      stateHash: quotaStateHash(group.accountKey, agents, resumeFailedAgents),
      agents,
      resetsAt: group.resetsAt ?? (prevActive ? prev.resetsAt : null),
      resumeFailedAgents,
      dismissedAt: now,
      by,
    };
    this.quotaAcks.set(group.accountKey, next);
    if (!this.saveQuotaAcks()) {
      if (prev) this.quotaAcks.set(group.accountKey, prev);
      else this.quotaAcks.delete(group.accountKey);
      return "failed";
    }
    this.poke();
    this.ctx.log("info", "Needs you: quota account dismissed", { account: group.accountKey, agents, by });
    return "done";
  }

  private acknowledgeGroup(ids: readonly string[], by: string): "done" | "already" | "failed" {
    let changed = false;
    for (const id of ids) {
      const result = this.acknowledge(id, by);
      if (result === "failed") return result;
      if (result === "done") changed = true;
    }
    return changed ? "done" : "already";
  }

  /** done: this call acknowledged it; already: acknowledged, delivered or gone meanwhile; failed: not recorded. */
  private acknowledge(deliveryId: string, by: string): "done" | "already" | "failed" {
    let done: boolean;
    try {
      done = this.ctx.acknowledge(deliveryId, by);
    } catch (err) {
      this.ctx.log("warn", "Needs you: could not record an acknowledgement", { deliveryId, err: String((err as Error)?.message ?? err) });
      return "failed";
    }
    this.poke();
    if (done) this.ctx.log("info", "Needs you: delivery acknowledged", { deliveryId, by });
    return done ? "done" : "already";
  }

  private acknowledgeMcpMissing(instance: string, by: string): "done" | "already" | "failed" {
    if (!this.ctx.acknowledgeMcpMissing) return "failed";
    let done: boolean;
    try {
      done = this.ctx.acknowledgeMcpMissing(instance);
    } catch (err) {
      this.ctx.log("warn", "Needs you: could not dismiss a missing-MCP item", { instance, err: String((err as Error)?.message ?? err) });
      return "failed";
    }
    this.poke();
    if (done) this.ctx.log("info", "Needs you: missing-MCP item dismissed", { instance, by });
    return done ? "done" : "already";
  }

  private acknowledgeMissed(id: string, by: string): "done" | "already" | "failed" {
    if (!this.ctx.acknowledgeMissed) return "failed";
    let done: boolean;
    try {
      done = this.ctx.acknowledgeMissed(id, by);
    } catch (err) {
      this.ctx.log("warn", "Needs you: could not record a missed-offline acknowledgement", { id, err: String((err as Error)?.message ?? err) });
      return "failed";
    }
    this.poke();
    if (done) this.ctx.log("info", "Needs you: missed inbound acknowledged", { id, by });
    return done ? "done" : "already";
  }

  // ── DMs (§5.5) ─────────────────────────────────────────────────────────────────────────────────────────────

  private queueDms(world: NeedsYouWorld, mine: NeedsYouItem[], now: number): void {
    const seen = this.dmSeen.get(world.id) ?? new Set<string>();
    const due = mine.filter(i => !i.quiet && !seen.has(i.id) && (i.type !== "awaiting_input" || now - i.since >= AWAITING_PING_MIN_MS));
    for (const i of due) seen.add(i.id);
    // Forget ids that are gone, so a recurrence (a new id anyway) is not confused with an old one.
    const listed = new Set(mine.map(i => i.id));
    for (const id of [...seen]) if (!listed.has(id)) seen.delete(id);
    this.dmSeen.set(world.id, seen);
    if (due.length === 0) return;
    const pending = this.dmPending.get(world.id) ?? new Set<string>();
    for (const i of due) pending.add(i.id);
    this.dmPending.set(world.id, pending);
    this.scheduleDms(world.id);
  }

  /** One timer per world; it sends at once when the minute since the last DM has passed. */
  private scheduleDms(worldId: string): void {
    if (this.dmTimer.has(worldId)) return;
    const last = this.dmLastAt.get(worldId) ?? -Infinity;
    const wait = Math.max(0, last + DM_MIN_MS - this.ctx.mono());
    this.dmTimer.set(worldId, this.ctx.setTimer(() => { this.dmTimer.delete(worldId); this.flushDms(worldId); }, wait));
  }

  private cancelDms(worldId: string): void {
    const timer = this.dmTimer.get(worldId);
    if (timer !== undefined) this.ctx.clearTimer(timer);
    this.dmTimer.delete(worldId);
    this.dmPending.delete(worldId);
  }

  /**
   * Send what is pending — re-resolved now (#1398 review): only items still listed AND still owned by this world, to
   * this world's admins as they are now, through its current adapter; nothing at all once DMs are off, the world is
   * gone, or the hub is stopped.
   */
  private flushDms(worldId: string): void {
    const ids = this.dmPending.get(worldId) ?? new Set<string>();
    this.dmPending.delete(worldId);
    if (this.stopped || ids.size === 0 || !this.ctx.settings().dm || this.ctx.stopping()) return;
    const world = this.ctx.worlds().find(w => w.id === worldId);
    if (!world || !world.adapter.sendDirect) return;
    // Owned by this world NOW — asked of the fleet per item, not taken from the last derivation (#1398 review r2).
    const worldOwned = () => this.quotaDigestFor(this.items.filter(i => this.inWorld(i, worldId)), this.ctx.now());
    const still = worldOwned().filter(i => ids.has(i.id));
    if (still.length === 0) return;
    this.dmLastAt.set(worldId, this.ctx.mono());
    // #1990: links only for an admin the platform confirms is in the group (a DM reader may not be); a browser URL
    // either way, since a DM is outside the guild a channel mention would resolve in.
    const asked = { adapter: world.adapter, placeKey: placeKey(world.place) };
    for (const admin of this.ctx.fleetAdmins(worldId)) {
      void this.membership.isMember(world.adapter, world.place.groupId ?? "", admin).then(member => {
        // The read took time: everything above is resolved again now (#1398 review), and the verdict counts only for
        // the same adapter and group it was asked of.
        if (this.stopped || this.ctx.stopping() || !this.ctx.settings().dm) return;
        const now = this.ctx.worlds().find(w => w.id === worldId);
        if (!now?.adapter.sendDirect || now.adapter !== asked.adapter || placeKey(now.place) !== asked.placeKey) return;
        if (!this.ctx.fleetAdmins(worldId).includes(admin)) return;
        const current = worldOwned().filter(i => ids.has(i.id));
        if (current.length === 0) return;
        // Telegram: only an admin who has started the bot can be messaged; the send fails otherwise, and that is fine.
        return now.adapter.sendDirect(admin, this.dmText(current, now.place, member));
      }).catch(err => this.ctx.log("debug", "Needs you: DM not delivered", { world: worldId, err: String((err as Error)?.message ?? err) }));
    }
  }

  /** A DM's text: its items, with links (browser URLs) only when `linked`. */
  private dmText(items: readonly NeedsYouItem[], place: WorldPlace, linked: boolean): string {
    const now = this.ctx.now();
    const rows = deliveryDigest(items);
    return [this.ctx.t("needs.dm_header", rows.length), ...rows.slice(0, 10).map(item => {
      const link = !linked || item.fleetWide ? undefined
        : item.promptAt ? messageLink(place, item.promptAt) : topicUrl(place, this.ctx.instanceTopic(item.instance));
      const prefix = item.instance ? `${item.instance} — ` : "";
      return `• ${prefix}${this.lineTitle(item, now)}${item.deliveryCount ? ` (${digestAge(item, now)})` : ""}${link ? ` · ${link}` : ""}`;
    })].join("\n");
  }

  /** Shutdown: every live message says so, without buttons; no further renders or DMs. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.pending !== null) this.ctx.clearTimer(this.pending);
    if (this.backstop !== null) this.ctx.clearTimer(this.backstop);
    for (const id of [...this.dmPending.keys(), ...this.dmTimer.keys()]) this.cancelDms(id);
    await Promise.all([...this.live.values()].map(p => p.renderer.retire()));
    this.acks.clear();
    this.replies.clear();
    this.asking.clear();
    this.taken.clear();
  }
}

export { NEEDS_ACK_PREFIX } from "./prompts/registry.js";
