import {
  CANCEL_CALLBACK_PREFIX,
  BACKEND_SELECT_CALLBACK_PREFIX,
  CLASSIC_BACKEND_CALLBACK_PREFIX,
  CLASSIC_MODE_CALLBACK_PREFIX,
  CONTACT_CHANGE_CALLBACK_PREFIX,
  CONTACT_TICKET_PREFIX,
  EFFORT_SELECT_CALLBACK_PREFIX,
  MODEL_SELECT_CALLBACK_PREFIX,
  REMOTE_CARD_CALLBACK_PREFIX,
  SETTINGS_CONFIRM_CALLBACK_PREFIX,
  TIP_DISMISS_CALLBACK_PREFIX,
  UPDATE_CARD_CALLBACK_PREFIX,
  UPDATE_NOW_CALLBACK_PREFIX,
  REPLY_BUTTON_PREFIX,
  RETIRED_PROMPT_PREFIXES,
  SELECTION_MENU_EXPIRY,
  WEB_MIRRORED_PROMPT_PREFIXES,
  promptCallbackPattern,
  type PromptCallbackPrefix,
  type SelectionMenuPrefix,
} from "./registry.js";
import { DISCORD_MAX_LENGTH, TELEGRAM_MAX_LENGTH } from "../channel/alert-preview.js";
import { randomBytes } from "node:crypto";
import type { ChannelAdapter, SendOpts } from "../channel/types.js";
import type { PromptOutcome } from "./durable-spec.js";
import type { PromptStore } from "./store.js";
import type { ContactPerson } from "../contact-auth-types.js";
import type { Logger } from "../logger.js";
import type { PromptInput } from "../needs-you.js";
import type { NeedsYouHub } from "../needs-you-hub.js";
import type { ReplyButtonsController } from "../reply-buttons-controller.js";
import type { SessionAuthorizationRequests } from "../web-session-authorization.js";
import type { FleetConfig } from "../types.js";
import { t } from "../locale.js";
import { REMOTE_CARD_PAGE_OPTIONS, REMOTE_CARD_TEXT_MAX, type RemoteCardChatStep } from "../remote-card-prompt.js";
import { renderPlaceRefs, stripPlaceRefs, webRoute, webTextLinks } from "../topic-link.js";
import { promptOutcome, promptTime, settlePrompt, type PromptEnd } from "./settle.js";
import type { AdapterCallbackData, NonceButtonEntry, PostNonceButtonPromptOptions, PrivateSentMessage } from "./spec.js";

import { mayPress, maySee, type PromptAudience } from "./audience.js";
import { promptReason, type PromptReason } from "./reasons.js";
import { recordWebPromptCompletion, webPromptCompletion, webPromptFrame, webPromptKind, type WebPrompt, type WebPromptCompletion, type WebPromptProgress, type WebPromptViewer } from "./web.js";

type RecentPrompt = Pick<NonceButtonEntry, "adapterId" | "chatId" | "threadId" | "messageId" | "prefix" | "requesterUserId" | "authChannelId" | "privateBody" | "allowAnyUser" | "decision"> & {
  selectionExpired?: string;
  title: string;
  end: PromptEnd["kind"] | undefined;
  at: number | undefined;
};

const NEVER_MATCHES = /(?!)/;

/** Default lifetime for long-lived nonce prompts (clear overrides this to 15s). */
const NONCE_BUTTON_TIMEOUT_MS = 15 * 60_000;
/** How long shutdown will spend retiring still-armed button prompts. */
const NONCE_RETIRE_BUDGET_MS = 5_000;

function firstPromptLine(text: string): string {
  return text.split(/\r?\n/).map(line => line.trim()).find(line => line && !/^```[\w-]*$/.test(line)) ?? "";
}

/** The prefix of a button's callback data, for logs (never the nonce). */
function callbackPrefix(callbackData: string): string {
  const colon = callbackData.indexOf(":");
  return colon === -1 ? "(none)" : callbackData.slice(0, colon + 1);
}

/** M-4211: one platform message, as answeringNonceMessages keys it. */
export const nonceMessageKey = (adapterId: string, chatId: string, messageId: string): string => `${adapterId}\0${chatId}\0${messageId}`;
/** M-3302: what a delivery log line says of a notice — its first line, places as plain text, at most 100 characters. */
export function noticePreview(text: string): string {
  const first = stripPlaceRefs(text).split("\n").find(l => l.trim() !== "")?.trim() ?? "";
  return first.length > 100 ? `${first.slice(0, 99)}…` : first;
}

/** Shared prompt state and transport mechanics. The Fleet owns the decisions behind each callback. */
export abstract class PromptMechanism {
  abstract adapter: ChannelAdapter | null;
  abstract readonly adapters: Map<string, ChannelAdapter>;
  abstract fleetConfig: FleetConfig | null;
  abstract logger: Logger;
  protected abstract needsYou: NeedsYouHub | null;
  abstract isFleetAdmin(userId: string, adapterId?: string): boolean;
  abstract fleetAdminGate(userId: string, adapterId?: string): "ok" | "disabled" | "denied";
  abstract renderPlaces(worldId: string | undefined, text: string, opts?: SendOpts): { text: string; opts?: SendOpts };
  abstract emitSseEvent(event: string, data: unknown): void;
  abstract replyButtons(): ReplyButtonsController | null;
  abstract sessionAuthorizationRequests(): SessionAuthorizationRequests;
  protected abstract lifecyclePin(name: string): () => boolean;
  protected abstract isModelAdmin(userId: string, channelId: string, adapterId?: string): boolean;
  protected abstract selectionAdapter(adapterId: string): ChannelAdapter | undefined;
  protected abstract isHubPolicyAdmin(actor: ContactPerson): boolean;
  protected abstract mayAnswerRemoteCard(userId: string, entry: NonceButtonEntry): boolean;
  protected abstract handleTipDismiss(data: AdapterCallbackData, adapterId: string, adapter?: ChannelAdapter): Promise<boolean>;
  protected abstract handleTipUnlock(data: AdapterCallbackData, adapterId: string, adapter?: ChannelAdapter): Promise<boolean>;
  protected abstract handleLoginBackendSelect(data: AdapterCallbackData, adapterId: string, adapter?: ChannelAdapter): Promise<boolean>;
  protected abstract handleHubPolicyCallback(data: AdapterCallbackData, adapterId: string, adapter?: ChannelAdapter): Promise<boolean>;
  protected abstract handleContactChangeCallback(data: AdapterCallbackData, adapterId: string, adapter?: ChannelAdapter): Promise<boolean>;
  protected abstract handleContactTicketCallback(data: AdapterCallbackData, adapterId: string, adapter?: ChannelAdapter): Promise<boolean>;
  protected abstract handleSettingsChangeCallback(data: AdapterCallbackData, adapterId: string, adapter?: ChannelAdapter): Promise<boolean>;
  protected abstract handleKiroMigrateCallback(data: AdapterCallbackData, adapterId: string, adapter?: ChannelAdapter): Promise<boolean>;
  protected abstract handleHubFleetUpdateCallback(data: AdapterCallbackData, adapterId: string, adapter?: ChannelAdapter): Promise<boolean>;
  protected abstract handleHubUpdateCallback(data: AdapterCallbackData, adapterId: string, adapter?: ChannelAdapter): Promise<boolean>;
  protected abstract handleUpdateCardCallback(data: AdapterCallbackData, adapterId: string, adapter?: ChannelAdapter): Promise<boolean>;
  protected abstract handleUpdateNowCallback(data: AdapterCallbackData, adapterId: string, adapter?: ChannelAdapter): Promise<boolean>;
  protected abstract handleUpdateAskCallback(data: AdapterCallbackData, adapterId: string, adapter?: ChannelAdapter): Promise<boolean>;
  protected abstract handleKiroReconcileCallback(data: AdapterCallbackData, adapterId: string, adapter?: ChannelAdapter): Promise<boolean>;
  protected abstract handleNeedsCardCallback(data: AdapterCallbackData, adapterId: string, adapter?: ChannelAdapter): Promise<boolean>;
  protected abstract handleOfficePackCallback(data: AdapterCallbackData, adapterId: string, adapter?: ChannelAdapter): Promise<boolean>;
  protected abstract handleDashboardCallback(data: AdapterCallbackData, adapterId: string, adapter?: ChannelAdapter): Promise<boolean>;
  protected abstract handleClassicApproval(data: AdapterCallbackData, adapterId: string, adapter?: ChannelAdapter): Promise<boolean>;
  protected abstract handleLoginConfirm(data: AdapterCallbackData, adapterId: string, adapter?: ChannelAdapter): Promise<boolean>;
  protected abstract handleLoginTokenResend(data: AdapterCallbackData, adapterId: string, adapter?: ChannelAdapter): Promise<boolean>;
  protected abstract handleClearConfirmation(data: AdapterCallbackData, adapterId: string, adapter?: ChannelAdapter): Promise<boolean>;
  protected abstract handleExitRestartPrompt(data: AdapterCallbackData, adapterId: string, adapter?: ChannelAdapter): Promise<boolean>;
  protected abstract handleInteractivePromptAssist(data: AdapterCallbackData, adapterId: string, adapter?: ChannelAdapter): Promise<boolean>;
  protected abstract handleRemoteCardClick(data: AdapterCallbackData, callbackAdapterId: string, receivingAdapter?: ChannelAdapter): Promise<boolean>;
  protected abstract handleHangPrompt(data: AdapterCallbackData, adapterId: string, adapter?: ChannelAdapter): Promise<boolean>;
  protected abstract handleCancelClick(instanceName: string, adapter: ChannelAdapter | null, data: AdapterCallbackData, adapterId: string): void;

  /** nonce → pending button prompt (hang restart, interactive assist, clean-exit restart). */
  protected durablePromptStore?: PromptStore;
  protected readonly durablePromptEdits = new Set<string>();
  protected pendingNonceButtons = new Map<string, NonceButtonEntry>();
  /**
   * M-4211: a claimed update prompt whose launch is still running. An
   * authorized repeat press gets the busy reason without changing the card.
   */
  protected answeringNonceMessages = new Set<string>();
  /** A queued duplicate must not overwrite the outcome of a recently ended prompt. */
  protected endedNonceButtons?: Map<string, RecentPrompt>;
  /**
   * Clicks that came from the web dashboard (clickWebPrompt). Only that method adds to it, so nothing an
   * adapter emits — whatever fields its payload carries — can claim a dashboard click's authority.
   */
  protected readonly webPromptClicks = new WeakSet<AdapterCallbackData>();
  private readonly webPromptViewers = new WeakMap<AdapterCallbackData, () => WebPromptViewer | undefined>();
  /** #2675: a dashboard click's typed answer, for the click it came with. */
  protected readonly webPromptTexts = new WeakMap<AdapterCallbackData, string>();
  /** The web clicks consumeNonceCallback actually claimed (the others were refused or lost a race). */
  protected readonly webPromptClaims = new WeakSet<AdapterCallbackData>();
  protected readonly policyWebActors = new WeakMap<AdapterCallbackData, () => ContactPerson | null>();

  /** postNonceButtonPromptOrThrow, logging a failure and returning null instead. */
  protected async postNonceButtonPrompt(opts: PostNonceButtonPromptOptions): Promise<string | null> {
    try {
      return await this.postNonceButtonPromptOrThrow(opts);
    } catch (err) {
      this.logger.warn({ err, instanceName: opts.instanceName, prefix: opts.prefix },
        "Failed to send button prompt");
      return null;
    }
  }

  /**
   * Post a nonce-armed button prompt; throws (with the nonce disarmed) when it
   * cannot be posted, so a caller that told the user "buttons posted" can
   * tell them the truth instead (#1133).
   */
  protected async postNonceButtonPromptOrThrow(opts: PostNonceButtonPromptOptions): Promise<string> {
    // The 16-byte nonce uses 32 hex characters on the wire, leaving 32 bytes
    // of Telegram's callback budget for the prefix, action and separators.
    const nonce = randomBytes(16).toString("hex");
    const createdAt = Date.now();
    const lifetime = opts.timeoutMs ?? NONCE_BUTTON_TIMEOUT_MS;
    const entry: NonceButtonEntry = {
      nonce,
      prefix: opts.prefix,
      instanceName: opts.instanceName,
      adapterId: opts.adapterId,
      adapter: opts.adapter,
      chatId: opts.chatId,
      threadId: opts.threadId,
      expiredText: opts.expiredText,
      endContext: opts.keepBodyOnEnd || opts.prefix === TIP_DISMISS_CALLBACK_PREFIX
        ? opts.message : firstPromptLine(stripPlaceRefs(opts.message)),
      privateBody: opts.keepBodyOnEnd,
      lifecycleCurrent: this.lifecyclePin(opts.instanceName),
      ...opts.extra,
      createdAt,
      deadline: createdAt + lifetime,
      durableKind: opts.durable?.kind,
      selection: opts.selection,
      ...(opts.chat ? { chat: { ...opts.chat, step: { page: 1 }, shownAt: performance.now() } } : {}),
    };
    entry.timer = setTimeout(() => this.expireNoncePrompt(nonce, entry), lifetime);
    entry.timer.unref?.();
    this.pendingNonceButtons.set(nonce, entry);

    try {
      const chat = opts.chat?.view({ page: 1 }) ?? opts;
      // #1990: place names link for the group the prompt is posted in; the dashboard's copy is plain (for now).
      const literal = !!opts.extra?.policySave || opts.extra?.needsAction?.literal === true;
      const posted = literal ? { text: opts.message, opts: { threadId: opts.threadId } } : this.renderPlaces(opts.adapterId, chat.message, opts.threadId ? { threadId: opts.threadId } : undefined);
      // Bind the chat restriction before posting. A callback can name a hidden action using the same nonce.
      const choices = this.offeredInChat(entry, posted.text, chat.choices).map(c => ({ id: `${opts.prefix}${nonce}:${c.action}`, label: c.label }));
      const posting: Promise<PrivateSentMessage> = opts.deliver ? opts.deliver(choices) : opts.adapter.notifyAlert(opts.chatId, {
        type: opts.alertType,
        instanceName: opts.instanceName,
        message: posted.text,
        ...(literal ? { literalText: true as const } : {}),
        ...(entry.chatActions ? { clippedApproval: true as const } : {}),
        choices,
      }, posted.opts);
      if (entry.selection) entry.selectionPost = posting;
      const sent = await posting;
      // Bind the nonce to the provider's canonical delivery address, not the
      // logical routing input. Telegram, for example, represents General as
      // AgEnD topic "1" on input but omits message_thread_id on the wire and in
      // callback queries. Exact callback matching below remains fail-closed.
      entry.chatId = sent.chatId;
      // Preserve compatibility with adapters that predate SentMessage.threadId
      // and omit the optional property altogether. An explicit undefined is a
      // canonical flat/root delivery context (notably Telegram General).
      if (Object.prototype.hasOwnProperty.call(sent, "threadId")) {
        entry.threadId = sent.threadId;
      }
      entry.messageId = sent.messageId;
      if (sent.retire) entry.retire = sent.retire;
      if (opts.durable) {
        const platform = entry.adapter.type;
        if (!this.durablePromptStore || !entry.messageId || entry.retire || (platform !== "telegram" && platform !== "discord")) {
          throw new Error("The prompt cannot be saved at this place");
        }
        this.durablePromptStore.create({
          ...opts.durable,
          id: nonce,
          deadline: entry.deadline!,
          place: { platform, adapterId: entry.adapterId, chatId: entry.chatId, threadId: entry.threadId, messageId: entry.messageId },
        });
      }

      if (entry.end?.kind === "expired") this.editExpiredPrompt(entry);
      else if (this.promptOverdue(entry)) this.expireNoncePrompt(nonce, entry);
      // Offered on the dashboard only once it is live on the platform (a failed post is disarmed above),
      // and only if nothing claimed or expired it meanwhile.
      const webKind = webPromptKind(opts.prefix);
      if (!opts.keepBodyOnEnd && (webKind === "answer" || (webKind === "settings" && entry.settingsWebAnswer))
          && this.pendingNonceButtons.get(nonce) === entry) {
        // #1990: on the dashboard an instance's name opens its terminal View (where the prompt is answered by hand).
        const web = opts.extra?.policySave ? { text: opts.message, textLinks: [] } : renderPlaceRefs(opts.message, "web", target => {
          const route = target.kind === "instance" && Object.hasOwn(this.fleetConfig?.instances ?? {}, target.name) ? webRoute("view", target.name) : undefined;
          return route ? { url: route } : undefined;
        });
        const links = webTextLinks(web.textLinks, web.text);
        entry.web = {
          text: web.text,
          ...(links ? { links } : {}),
          ...(opts.view ? { view: opts.view } : {}),
          actions: [...opts.choices.map(c => ({ id: c.action, label: c.webLabel ?? c.label, ...(c.hint ? { hint: c.hint } : {}), ...(c.role ? { role: c.role } : {}), ...(c.confirmation ? { confirmation: c.confirmation } : {}) })), ...(opts.webInput ? [{ id: opts.webInput.action, label: opts.webInput.label, input: true as const }] : [])],
          expiresAt: entry.deadline!,
        };
        this.emitSseEvent("prompt", webPromptFrame(entry, webKind === "settings" ? { nonce } : { instance: entry.instanceName, nonce, ...entry.web }));
      } else if (webKind === "settings" && this.pendingNonceButtons.get(nonce) === entry) {
        this.emitSseEvent("prompt", webPromptFrame(entry, { nonce }));
      }
      return nonce;
    } catch (err) {
      this.pendingNonceButtons.delete(nonce);
      if (entry.timer) clearTimeout(entry.timer);
      if (opts.durable && entry.messageId) {
        void entry.adapter.removeMessageButtons?.(entry.chatId, entry.messageId, entry.threadId).catch(() => {});
      }
      throw err;
    }
  }

  protected rearmDurablePrompt(entry: NonceButtonEntry, remainingMs: number): void {
    if (!entry.nonce || !entry.durableKind) throw new Error("Cannot re-arm an unbound prompt");
    const id = entry.nonce;
    entry.timer = setTimeout(() => this.expireNoncePrompt(id, entry), remainingMs);
    entry.timer.unref?.();
    this.pendingNonceButtons.set(id, entry);
    const kind = webPromptKind(entry.prefix);
    if (kind === "settings" || (kind === "answer" && entry.web)) {
      this.emitSseEvent("prompt", webPromptFrame(entry, { nonce: id }));
    }
  }

  protected promptOverdue(entry: NonceButtonEntry): boolean {
    return entry.deadline !== undefined && Date.now() >= entry.deadline;
  }

  private expireNoncePrompt(nonce: string, entry: NonceButtonEntry): void {
    if (this.pendingNonceButtons.get(nonce) !== entry) return;
    this.pendingNonceButtons.delete(nonce);
    if (entry.timer) clearTimeout(entry.timer);
    this.editExpiredPrompt(entry);
  }

  private editExpiredPrompt(entry: NonceButtonEntry): void {
    void this.collapseNoncePrompt(entry)?.catch(() => this.logger.debug(
      { instanceName: entry.instanceName, prefix: entry.prefix }, "Failed to expire button prompt"));
  }

  /**
   * Validate a nonce-armed callback and claim it exactly once.
   *
   * Returns:
   *  - null       — the callback is not for this prefix; try the next handler
   *  - "consumed" — for this prefix but stale/denied/malformed; stop dispatch
   *  - the entry+action — the click is authorized and claimed before any await
   *
   * A stale click (expired nonce, or a pre-upgrade button whose payload no
   * longer parses) collapses the clicked message so the dead button stops
   * inviting clicks — the same courtesy the cancel button extends.
   */
  protected consumeNonceCallback(
    prefix: PromptCallbackPrefix,
    actionRe: RegExp,
    data: AdapterCallbackData,
    callbackAdapterId: string,
    receivingAdapter?: ChannelAdapter,
    staleHandling?: {
      /** Always-delivered follow-up. Edits can fail silently — Telegram refuses
       * ANY edit on messages older than 48h, exactly the age of a restart-orphaned
       * button — so a fresh message is the only guaranteed feedback. */
      notice?: string;
      durableKind?: string;
      selectionExpired?: string;
    },
    authorize?: (userId: string, entry: NonceButtonEntry, action: string) => boolean | string,
    /** M-5654: an authorized press on a live prompt that answers nothing yet. True leaves the prompt open and its nonce unclaimed. */
    hold?: (entry: NonceButtonEntry, action: string) => boolean,
  ): { entry: NonceButtonEntry; action: string } | "consumed" | null {
    if (!data.callbackData.startsWith(prefix)) return null;
    const match = data.callbackData.match(actionRe);
    let pending = match ? this.pendingNonceButtons.get(match[1]) : undefined;
    // The map is shared across prompt kinds. A nonce that resolves to an entry
    // of a DIFFERENT kind is not a usable capability for this handler — treat
    // it as stale rather than acting across kinds (fail closed).
    if (pending && pending.prefix !== prefix) pending = undefined;
    if (!match || !pending) {
      const key = nonceMessageKey(callbackAdapterId, data.chatId, data.messageId);
      const endedKey = match && key + "\0" + match[1];
      const recent = endedKey ? this.endedNonceButtons?.get(endedKey) : undefined;
      if (match && staleHandling?.durableKind && this.durablePromptStore) {
        try {
          const row = this.durablePromptStore.get(match[1]);
          if (row?.kind === staleHandling.durableKind) {
            const exact = row.place.platform === receivingAdapter?.type && row.place.adapterId === callbackAdapterId
              && row.place.chatId === data.chatId && row.place.threadId === data.threadId && row.place.messageId === data.messageId;
            const authorized = exact && !!data.userId && this.isFleetAdmin(data.userId, callbackAdapterId);
            const busy = authorized && (this.answeringNonceMessages.has(key) || this.durablePromptStore.latestClaim(row.id)?.unsettled);
            data.ack?.(busy ? promptReason("busy")
              : authorized && recent?.prefix === prefix ? this.endedPressReason(recent, data, callbackAdapterId, key) : promptReason("unknown"));
            // A durable card's own settlement is the only path that edits it.
            return "consumed";
          }
        } catch {
          data.ack?.(promptReason("unknown"));
          return "consumed";
        }
      }
      // The same message may already carry the next step. Only its live
      // nonce can replace those controls.
      if ([...this.pendingNonceButtons.values()].some(e => e.prefix === prefix && e.messageId === data.messageId && this.promptPlaceMatches(e, data, callbackAdapterId))) {
        data.ack?.(staleHandling?.selectionExpired && recent?.prefix === prefix
          ? this.endedPressReason(recent, data, callbackAdapterId, key) : promptReason("unknown"));
        return "consumed";
      }
      data.ack?.(!recent && staleHandling?.selectionExpired
        ? staleHandling.selectionExpired : this.endedPressReason(recent?.prefix === prefix ? recent : undefined, data, callbackAdapterId, key));
      const adapter = receivingAdapter ?? this.adapter;
      const collapseFailed = () => this.logger.info({ prefix },
        "Could not collapse an expired prompt's buttons");
      if (data.clickedButtonPresent !== false && !(endedKey && this.endedNonceButtons?.has(endedKey))) {
        // The click can carry an old snapshot. It can name the card, but only
        // the authoritative expiry or decision may replace the visible text.
        if (data.replaceClickedButtons) data.replaceClickedButtons([]).catch(collapseFailed);
        else adapter?.removeMessageButtons?.(data.chatId, data.messageId, data.threadId).catch(collapseFailed);
      }
      if (!recent && staleHandling?.notice) {
        adapter?.sendText(data.chatId, staleHandling.notice, { threadId: data.threadId })
          .catch(() => { /* channel gone — nothing else to do */ });
      }
      return "consumed";
    }

    const fromWeb = this.webPromptClicks.has(data);
    if (!fromWeb && pending.chatActions && !pending.chatActions.has(match[2])) {
      data.ack?.(promptReason("unknown"));
      return "consumed";
    }
    const readViewer = fromWeb ? this.webPromptViewers?.get(data) : undefined;
    let webActorLabel: string | undefined;
    if (readViewer) {
      const viewer = readViewer();
      if (!viewer || this.projectWebPrompt(pending, viewer)?.kind !== "answer") {
        data.ack?.(promptReason("unknown"));
        return "consumed";
      }
      webActorLabel = viewer.actor?.label;
    }
    const matchesPlace = this.promptPlaceMatches(pending, data, callbackAdapterId);
    if (pending.selection) {
      // A selection can arrive before its post resolves. An unbound menu is never actionable.
      if (!pending.messageId) { data.ack?.(staleHandling?.selectionExpired); return "consumed"; }
      if (!matchesPlace || pending.threadId !== data.threadId) { data.ack?.(promptReason("menu-place")); return "consumed"; }
      if (!data.userId || pending.requesterUserId !== data.userId) { data.ack?.(promptReason("menu-opener")); return "consumed"; }
    }
    const audience = this.promptAudience(pending, pending.adapterId, pending.remoteCard?.requiresAdmin);
    const addressee: PromptAudience | undefined = pending.requesterUserId
      ? { rule: "addressee", userId: pending.requesterUserId } : undefined;
    const visible = fromWeb ? pending.web !== undefined
      : pending.privateBody ? !!pending.messageId && matchesPlace && !!addressee && maySee(addressee, data.userId, "same-as-press", false)
      : pending.adapterId === callbackAdapterId && (maySee(audience, data.userId, "posted-message", matchesPlace)
        || ((!addressee || mayPress(addressee, data.userId)) && audience.rule !== "authority-admin" && audience.rule !== "allowed-users"
          && maySee(audience, data.userId, "same-as-press", false)));
    if (!visible) {
      data.ack?.(promptReason("unknown"));
      return "consumed";
    }
    if (!matchesPlace) {
      this.logger.warn({ prefix, userId: data.userId }, "Rejected a button callback in a different place");
      data.ack?.(promptReason("wrong-place"));
      return "consumed";
    }

    // Keep the owner's stricter authorization and rechecks on the original path.
    if (addressee && !mayPress(addressee, data.userId)) {
      data.ack?.(promptReason("addressee"));
      return "consumed";
    }
    const allowed = fromWeb || (!!data.userId && (authorize ? authorize(data.userId, pending, match[2]) : mayPress(audience, data.userId)));
    if (allowed !== true) {
      this.logger.warn({ prefix, userId: data.userId }, "Rejected an unauthorized button callback");
      data.ack?.(typeof allowed === "string" ? allowed : promptReason(audience.rule));
      return "consumed";
    }

    if (this.promptOverdue(pending)) {
      this.expireNoncePrompt(match[1], pending);
      const title = this.endedPromptTitle(pending);
      data.ack?.(staleHandling?.selectionExpired ?? (title ? promptReason("ended-expired", title, promptTime(pending.deadline!)) : promptReason("unknown")));
      return "consumed";
    }

    if (!fromWeb && hold?.(pending, match[2])) return "consumed";

    if (pending.durableKind) {
      const platform = pending.adapter.type;
      if (fromWeb || !data.userId || (platform !== "telegram" && platform !== "discord")) {
        data.ack?.(promptReason("unknown"));
        return "consumed";
      }
      try {
        const row = this.durablePromptStore?.get(match[1]);
        if (!row || row.kind !== pending.durableKind || row.place.platform !== platform
            || row.place.adapterId !== callbackAdapterId || row.place.chatId !== data.chatId
            || row.place.threadId !== data.threadId || row.place.messageId !== data.messageId) {
          data.ack?.(promptReason("unknown"));
          return "consumed";
        }
        const result = this.durablePromptStore?.claim(match[1], match[2], { platform, userId: data.userId }, Date.now());
        if (!result?.ok) {
          data.ack?.(promptReason(result?.reason === "busy" ? "busy" : "unknown"));
          return "consumed";
        }
        pending.durableClaim = result.claim;
        this.answeringNonceMessages.add(nonceMessageKey(callbackAdapterId, data.chatId, data.messageId));
      } catch {
        this.logger.warn({ prefix }, "Could not record a prompt claim");
        data.ack?.(promptReason("unknown"));
        return "consumed";
      }
    }

    if (!pending.selection) data.ack?.();
    // Claim before any await: double clicks and duplicate callback delivery
    // can never act twice for state-changing actions.
    this.pendingNonceButtons.delete(match[1]);
    this.recordPromptDecision(pending, fromWeb
      ? (pending.settingsWebAnswer ? webActorLabel : this.policyWebActors.get(data)?.()?.label ?? data.username ?? webActorLabel)
      : data.username || data.userId);
    this.rememberEndedNonce(pending);
    if (pending.timer) clearTimeout(pending.timer);
    if (fromWeb) this.webPromptClaims.add(data);
    // The dashboard's copy goes now; the outcome line follows from retireNonceButtons.
    this.webPromptGone(pending);
    return { entry: pending, action: match[2] };
  }

  /**
   * The choices chat may offer beside `text`, on the first post and on every later step. An approval that does not fit
   * one message keeps only its refusals (and the way back to them, over every page) in chat, from then on: the rest is
   * the dashboard's.
   */
  private offeredInChat<C extends { action: string }>(entry: NonceButtonEntry, text: string, choices: readonly C[]): C[] {
    const card = entry.remoteCard;
    const limit = entry.adapter.type === "discord" ? DISCORD_MAX_LENGTH
      : entry.adapter.type === "telegram" ? TELEGRAM_MAX_LENGTH : Infinity;
    if (card?.approval && !entry.chatActions && stripPlaceRefs(text).length > limit) {
      // Use whole option titles, never a clipped label or the option position.
      const refusal = /^(?:no|cancel|deny|decline|reject|cancel the turn|no, reject \(type to add feedback\)|no, and tell (?:Codex|Muse Code) what to do differently \(esc\)|abort the entire command \(esc\)|否|拒絕|取消)$/i;
      const pages = Math.ceil(card.options.length / REMOTE_CARD_PAGE_OPTIONS);
      entry.chatActions = new Set(["options", ...Array.from({ length: pages > 1 ? pages : 0 }, (_, i) => `page-${i + 1}`), ...card.options.filter(o => refusal.test(o.title.trim())).flatMap(o => [`opt-${o.n}`, `yes-${o.n}`])]);
    }
    const allowed = entry.chatActions;
    return allowed ? choices.filter(c => allowed.has(c.action)) : [...choices];
  }

  /**
   * M-5654: show another step of a prompt's chat message (its confirm step, a page of its answers). Nothing is answered
   * and the prompt stays open. When the step could not be shown, the presser is told and the old step stands, so a
   * confirm press is never taken for words the person may not have seen.
   */
  protected async showChatStep(entry: NonceButtonEntry, step: RemoteCardChatStep, data: AdapterCallbackData): Promise<void> {
    const chat = entry.chat;
    if (!chat || chat.moving) return;
    chat.moving = true;
    try {
      if (!entry.adapter.editAlert || !entry.messageId) throw new Error("adapter cannot edit an alert");
      const view = chat.view(step);
      const shown = this.renderPlaces(entry.adapterId, view.message, entry.threadId ? { threadId: entry.threadId } : undefined);
      const choices = this.offeredInChat(entry, shown.text, view.choices).map(c => ({ id: `${entry.prefix}${entry.nonce}:${c.action}`, label: c.label }));
      await entry.adapter.editAlert(entry.chatId, entry.messageId, {
        type: "interactive_prompt", instanceName: entry.instanceName, message: shown.text,
        choices,
        ...(entry.chatActions ? { clippedApproval: true as const } : {}),
      }, shown.opts);
      chat.step = step;
      chat.shownAt = performance.now();
    } catch (err) {
      this.logger.warn({ err: (err as Error)?.message, instanceName: entry.instanceName, prefix: entry.prefix }, "Could not show a prompt's next step");
      data.ack?.(t("card.step_failed"));
    } finally {
      chat.moving = false;
    }
    // The prompt ended meanwhile (answered on the dashboard, expired, gone from the screen): this edit may have landed
    // over its outcome, so the outcome goes on again.
    if (entry.end) await settlePrompt(entry, promptOutcome(entry.end))?.catch(() => this.logger.debug(
      { instanceName: entry.instanceName, prefix: entry.prefix }, "Failed to put a prompt's outcome back"));
  }

  protected recordPromptDecision(entry: NonceButtonEntry, name?: string): void {
    const actor = name?.replace(/[\p{Cc}\p{Cf}<>@*_~`|]/gu, "").trim().slice(0, 80);
    entry.decision = { actor: actor || t("card.someone_on_dashboard"), at: Date.now() };
  }

  private promptAudience(entry: Pick<RecentPrompt, "prefix" | "authChannelId" | "allowAnyUser">, adapterId: string, requiresAdmin = false): PromptAudience {
    if (entry.allowAnyUser) return { rule: "anyone" };
    if (entry.authChannelId) return { rule: "model-admin", current: userId => this.isModelAdmin(userId, entry.authChannelId!, adapterId) };
    const current = (userId: string) => this.isFleetAdmin(userId, adapterId);
    if (entry.prefix === UPDATE_CARD_CALLBACK_PREFIX || entry.prefix === UPDATE_NOW_CALLBACK_PREFIX) {
      return { rule: "fleet-admin", current: userId => this.fleetAdminGate(userId, adapterId) === "ok" };
    }
    if (entry.prefix === SETTINGS_CONFIRM_CALLBACK_PREFIX || entry.prefix === CONTACT_CHANGE_CALLBACK_PREFIX || entry.prefix === CONTACT_TICKET_PREFIX) {
      return { rule: "authority-admin", current };
    }
    if (entry.prefix === REMOTE_CARD_CALLBACK_PREFIX && !requiresAdmin) return { rule: "allowed-users", current };
    return { rule: "fleet-admin", current };
  }

  private promptPlaceMatches(entry: Pick<RecentPrompt, "adapterId" | "chatId" | "threadId" | "messageId">, data: AdapterCallbackData, adapterId: string): boolean {
    return entry.adapterId === adapterId && entry.chatId === data.chatId
      && (entry.threadId == null || entry.threadId === data.threadId)
      && (entry.messageId == null || entry.messageId === data.messageId);
  }

  private endedPressReason(recent: RecentPrompt | undefined, data: AdapterCallbackData, adapterId: string, messageKey: string): string {
    // An old client snapshot is not evidence that the person can be told a title or decision.
    if (!recent || !this.promptPlaceMatches(recent, data, adapterId)
        || (recent.selectionExpired !== undefined && recent.threadId !== data.threadId)
        || (recent.requesterUserId && recent.requesterUserId !== data.userId)) return promptReason("unknown");
    const audience = this.promptAudience(recent, adapterId);
    // These owners decide against the live request. Its private plan or
    // routing data is not retained with an ended card.
    if (audience.rule === "authority-admin" || audience.rule === "allowed-users"
        || !maySee(audience, data.userId, "same-as-press", false)) return promptReason("unknown");
    if (this.answeringNonceMessages?.has(messageKey)) return promptReason("busy");
    if (recent.selectionExpired && recent.end !== "answered") return recent.selectionExpired;
    if (recent.end === "expired" && recent.title && recent.at !== undefined) return promptReason("ended-expired", recent.title, promptTime(recent.at));
    if ((recent.end === "answered" || recent.selectionExpired) && recent.decision) return promptReason("ended-answered", recent.decision.actor);
    return promptReason("unknown");
  }

  /**
   * One button click from an adapter (#1133). Every click is acknowledged
   * once the fleet has decided — Telegram keeps a spinner until it is, and a
   * refused click acknowledges with a notice of its own (consumeNonceCallback) —
   * and a click nothing acts on is logged rather than vanishing.
   */
  protected async receiveAdapterCallback(
    data: AdapterCallbackData,
    adapterId: string,
    adapter: ChannelAdapter | undefined,
    isCurrentAdapter: () => boolean,
  ): Promise<void> {
    try {
      if (!isCurrentAdapter()) {
        this.logger.info({ adapterId, prefix: callbackPrefix(data.callbackData) },
          "Button click from a replaced adapter ignored");
        return;
      }
      if (!await this.dispatchAdapterCallback(data, adapterId, adapter)) {
        this.logger.info({ adapterId, prefix: callbackPrefix(data.callbackData) },
          "Button click not handled by the fleet (adapter-level prompt or unknown button)");
      }
    } finally {
      data.ack?.();
    }
  }

  /**
   * A button from a prompt kind that no longer exists (#1131: `/install-cli`'s
   * picker and its "sign in now?" prompt; #1139: the relay login's provider picker). Still on screen after an upgrade;
   * a click gets the expired-prompt treatment — a private notice, the buttons
   * collapsed — instead of nothing.
   */
  protected handleRetiredPromptButton(data: AdapterCallbackData, adapterId: string, adapter: ChannelAdapter | undefined): boolean {
    for (const prefix of RETIRED_PROMPT_PREFIXES) {
      if (this.consumeNonceCallback(prefix, NEVER_MATCHES, data, adapterId, adapter) !== null) return true;
    }
    return false;
  }

  /** Routes a click to the handler that owns its prefix; false when none does. */
  protected async dispatchAdapterCallback(
    data: AdapterCallbackData,
    adapterId: string,
    adapter: ChannelAdapter | undefined,
  ): Promise<boolean> {
    if (await this.sessionAuthorizationRequests().handleCallback(data, adapterId)) return true;   // #1939 S2b
    if (data.callbackData.startsWith(REPLY_BUTTON_PREFIX)) {                       // #1266
      const buttons = this.replyButtons();
      if (!buttons) { data.ack?.(t("reply_buttons.closed")); return true; }
      return buttons.handleCallback(data, adapterId);
    }
    if (this.needsYou?.handleCallback(data, adapterId)) return true;
    if (await this.handleNeedsCardCallback(data, adapterId, adapter)) return true;   // M-5659
    if (await this.handleTipDismiss(data, adapterId, adapter)) return true;
    if (await this.handleTipUnlock(data, adapterId, adapter)) return true;
    if (await this.handleLoginBackendSelect(data, adapterId, adapter)) return true;
    if (await this.handleHubPolicyCallback(data, adapterId, adapter)) return true;
    if (await this.handleContactChangeCallback(data, adapterId, adapter)) return true;
    if (await this.handleContactTicketCallback(data, adapterId, adapter)) return true;
    if (await this.handleSettingsChangeCallback(data, adapterId, adapter)) return true;
    if (await this.handleKiroMigrateCallback(data, adapterId, adapter)) return true;
    if (await this.handleHubFleetUpdateCallback(data, adapterId, adapter)) return true;
    if (await this.handleHubUpdateCallback(data, adapterId, adapter)) return true;
    if (await this.handleUpdateCardCallback(data, adapterId, adapter)) return true;   // M-3770 1.5
    if (await this.handleUpdateNowCallback(data, adapterId, adapter)) return true;    // M-3967
    if (await this.handleUpdateAskCallback(data, adapterId, adapter)) return true;    // M-3694 S-265
    if (await this.handleKiroReconcileCallback(data, adapterId, adapter)) return true;
    if (await this.handleOfficePackCallback(data, adapterId, adapter)) return true;
    if (await this.handleDashboardCallback(data, adapterId, adapter)) return true;
    if (await this.handleClassicApproval(data, adapterId, adapter)) return true;
    if (this.handleRetiredPromptButton(data, adapterId, adapter)) return true;
    if (await this.handleLoginConfirm(data, adapterId, adapter)) return true;
    if (await this.handleLoginTokenResend(data, adapterId, adapter)) return true;
    if (await this.handleClearConfirmation(data, adapterId, adapter)) return true;
    if (await this.handleExitRestartPrompt(data, adapterId, adapter)) return true;
    if (await this.handleInteractivePromptAssist(data, adapterId, adapter)) return true;
    if (await this.handleRemoteCardClick(data, adapterId, adapter)) return true;
    if (await this.handleClassicBackendSelection(data, adapterId, adapter)) return true;
    if (await this.handleClassicModeSelection(data, adapterId, adapter)) return true;
    if (await this.handleModelSelection(data, adapterId, adapter)) return true;
    if (await this.handleEffortSelection(data, adapterId, adapter)) return true;
    if (await this.handleBackendSelection(data, adapterId, adapter)) return true;
    if (await this.handleHangPrompt(data, adapterId, adapter)) return true;
    if (data.callbackData.startsWith(CANCEL_CALLBACK_PREFIX)) {
      this.handleCancelClick(data.callbackData.slice(CANCEL_CALLBACK_PREFIX.length), adapter ?? null, data, adapterId);
      return true;
    }
    return false;
  }

  protected handleModelSelection(data: AdapterCallbackData, adapterId: string, adapter?: ChannelAdapter): Promise<boolean> {
    return this.handleSelectionMenu(MODEL_SELECT_CALLBACK_PREFIX, data, adapterId, adapter);
  }

  protected handleEffortSelection(data: AdapterCallbackData, adapterId: string, adapter?: ChannelAdapter): Promise<boolean> {
    return this.handleSelectionMenu(EFFORT_SELECT_CALLBACK_PREFIX, data, adapterId, adapter);
  }

  protected handleBackendSelection(data: AdapterCallbackData, adapterId: string, adapter?: ChannelAdapter): Promise<boolean> {
    return this.handleSelectionMenu(BACKEND_SELECT_CALLBACK_PREFIX, data, adapterId, adapter);
  }

  protected handleClassicBackendSelection(data: AdapterCallbackData, adapterId = this.adapter?.id ?? "", adapter?: ChannelAdapter): Promise<boolean> {
    return this.handleSelectionMenu(CLASSIC_BACKEND_CALLBACK_PREFIX, data, adapterId, adapter);
  }

  protected handleClassicModeSelection(data: AdapterCallbackData, adapterId = this.adapter?.id ?? "", adapter?: ChannelAdapter): Promise<boolean> {
    return this.handleSelectionMenu(CLASSIC_MODE_CALLBACK_PREFIX, data, adapterId, adapter);
  }

  private async handleSelectionMenu(prefix: SelectionMenuPrefix, data: AdapterCallbackData, adapterId: string, adapter = this.selectionAdapter(adapterId)): Promise<boolean> {
    if (!data.callbackData.startsWith(prefix)) return false;
    // Discord ephemeral menus bind to the channel snowflake, also unique in secondary guilds.
    const click = adapter?.type === "discord" ? { ...data, chatId: data.threadId ?? data.chatId, threadId: undefined }
      : adapter?.type === "telegram" && data.threadId === "1" ? { ...data, threadId: undefined } : data;
    const pattern = promptCallbackPattern(prefix, /([0-9a-f]{32}):([a-zA-Z0-9_.-]+)$/);
    const nonce = pattern.exec(click.callbackData)?.[1];
    const posting = nonce ? this.pendingNonceButtons.get(nonce) : undefined;
    if (posting?.prefix === prefix && !posting.messageId && posting.adapterId === adapterId
      && posting.requesterUserId === click.userId) await posting.selectionPost?.catch(() => {});
    const result = this.consumeNonceCallback(prefix, pattern, click, adapterId, adapter,
      { selectionExpired: t(SELECTION_MENU_EXPIRY[prefix]) }, (userId, entry, actionId) => {
        const selection = entry.selection;
        const action = selection?.actions.get(actionId);
        return !selection || action === undefined ? promptReason("menu-option") : selection.authorize(userId, action);
      });
    if (result === null) return false;
    if (result !== "consumed") {
      const selection = result.entry.selection!;
      await selection.apply(selection.actions.get(result.action)!, result.entry, click);
    }
    return true;
  }

  /**
   * A prompt the dashboard was offered is no longer open (answered on either surface, expired, or its
   * instance stopped): every page drops its buttons, and shows `outcome` when there is one.
   */
  protected webPromptGone(entry: NonceButtonEntry, outcome?: string, progress?: WebPromptProgress): void {
    if ((!entry.web && webPromptKind(entry.prefix) !== "settings") || !entry.nonce) return;
    if (progress && progress !== "pending") recordWebPromptCompletion(entry, progress);
    this.emitSseEvent("prompt_resolved", webPromptFrame(entry, { instance: entry.instanceName, nonce: entry.nonce, ...(outcome ? { outcome } : {}) }, progress ?? (outcome === undefined ? "pending" : undefined)));
  }

  protected needsYouPrompts(): PromptInput[] {
    const out: PromptInput[] = [];
    for (const [nonce, e] of this.pendingNonceButtons) {
      if (!e.web || !WEB_MIRRORED_PROMPT_PREFIXES.has(e.prefix) || this.promptOverdue(e)) continue;
      out.push({
        nonce, prefix: e.prefix, instance: e.instanceName, text: e.web.text, actions: e.web.actions,
        createdAt: e.createdAt ?? Date.now(), adapterId: e.adapterId, chatId: e.chatId,
        ...(e.threadId !== undefined ? { threadId: e.threadId } : {}), ...(e.messageId ? { messageId: e.messageId } : {}),
        ...(e.assistFor ? { assistFor: e.assistFor } : {}),
        ...(e.web.view ? { view: e.web.view } : {}),
        ...(e.remoteCard?.policyRecourse ? { policyRecourse: true as const } : {}),
        ...(e.remoteCard?.acpPermission ? { acpPermission: true as const } : {}),
      });
    }
    return out;
  }

  projectWebPrompt(entry: NonceButtonEntry, viewer: WebPromptViewer, ending = false): WebPrompt | undefined {
    const kind = webPromptKind(entry.prefix);
    const actor = viewer.actor;
    const nonce = entry.nonce;
    if (!kind || !nonce || entry.privateBody || (!ending && this.promptOverdue(entry))) return undefined;
    // The same adapter ID can be re-used after its account or channel changes.
    if (entry.adapterId !== "web" && this.adapters.get(entry.adapterId) !== entry.adapter) return undefined;
    if (kind === "settings") {
      const platform = entry.adapter.type;
      if (entry.settingsWebAnswer) {
        if (!entry.messageId || (platform !== "discord" && platform !== "telegram") || entry.deadline === undefined
            || entry.confirmationCurrent?.() !== true) return undefined;
        if (entry.web && actor?.platform === platform && this.adapters.get(actor.adapterId)?.type === platform
            && entry.confirmationAdmin?.(actor.userId) === true) {
          return { kind: "answer", instance: entry.instanceName, nonce, since: entry.createdAt ?? 0, ...entry.web };
        }
        return { kind: "status", status: "settings", platform, instance: entry.instanceName, nonce, expiresAt: entry.deadline, since: entry.createdAt ?? 0 };
      }
      if (!entry.messageId || !actor || actor.adapterId !== entry.adapterId || actor.platform !== platform || !entry.confirmationAdmin?.(actor.userId)
          || (platform !== "discord" && platform !== "telegram") || entry.deadline === undefined) return undefined;
      return { kind: "status", status: "settings", platform, instance: entry.instanceName, nonce, expiresAt: entry.deadline, since: entry.createdAt ?? 0 };
    }
    if (!entry.web) return undefined;
    if (entry.remoteCard?.dashboardAudience && !entry.remoteCard.dashboardAudience(actor)) return undefined;
    if (entry.policySave || entry.remoteCard?.humanOnly || entry.adapterId !== "web") {
      if (!actor) return undefined;
      if (entry.policySave) {
        if (!this.isHubPolicyAdmin(actor)) return undefined;
      } else if (entry.adapterId !== "web") {
        const audience = this.promptAudience(entry, entry.adapterId, entry.remoteCard?.requiresAdmin);
        if (actor.adapterId !== entry.adapterId || actor.platform !== entry.adapter.type
            || (entry.requesterUserId && entry.requesterUserId !== actor.userId)) return undefined;
        if (entry.remoteCard ? !this.mayAnswerRemoteCard(actor.userId, entry)
          : !maySee(audience, actor.userId, "same-as-press", false)) return undefined;
      }
    }
    return { kind: "answer", instance: entry.instanceName, nonce, since: entry.createdAt ?? 0, ...entry.web };
  }

  projectWebPrompts(viewer: WebPromptViewer): WebPrompt[] {
    const result: WebPrompt[] = [];
    for (const entry of this.pendingNonceButtons.values()) {
      const prompt = this.projectWebPrompt(entry, viewer);
      if (prompt) result.push(prompt);
    }
    return result;
  }

  private visibleWebPrompt(instance: string, nonce: string): NonceButtonEntry | undefined {
    const entry = this.pendingNonceButtons.get(nonce);
    if (entry?.web && entry.instanceName === instance && !this.promptOverdue(entry)) return entry;
    return undefined;
  }

  webPromptNeedsPolicyActor(instance: string, nonce: string): boolean {
    return !!this.visibleWebPrompt(instance, nonce)?.policySave;
  }

  webPromptNeedsHuman(instance: string, nonce: string): boolean {
    const entry = this.visibleWebPrompt(instance, nonce);
    return !!entry?.policySave || entry?.remoteCard?.humanOnly === true;
  }

  protected verifiedPromptActor(data: AdapterCallbackData): ContactPerson | null {
    return this.webPromptViewers.get(data)?.()?.actor ?? null;
  }

  async clickWebPrompt(instance: string, nonce: string, action: string, text?: string, humanSession = false, verifiedActor?: () => ContactPerson | null, displayName?: string, readViewer?: () => WebPromptViewer | undefined): Promise<{ status: 200 | 400 | 403 | 409; error?: string; reason?: PromptReason; completion?: WebPromptCompletion }> {
    if (!/^[0-9a-f]{32}$/.test(nonce) || !/^[a-z][a-z0-9-]{0,23}$/.test(action)) return { status: 400, error: promptReason("invalid-answer"), reason: "invalid-answer" };
    const entry = this.visibleWebPrompt(instance, nonce);
    if (!entry?.web) return { status: 409, error: promptReason("unknown"), reason: "unknown" };
    if (entry.settingsWebAnswer || entry.remoteCard?.dashboardAudience) {
      const read = readViewer, viewer = read?.();
      if (!viewer?.actor || this.projectWebPrompt(entry, viewer)?.kind !== "answer") {
        return { status: 409, error: promptReason("unknown"), reason: "unknown" };
      }
      const { platform, adapterId, userId } = viewer.actor;
      readViewer = () => {
        const live = read?.(), actor = live?.actor;
        return actor?.platform === platform && actor.adapterId === adapterId && actor.userId === userId ? live : undefined;
      };
    }
    if (entry.remoteCard?.humanOnly && !humanSession) return { status: 403, error: promptReason("verified-admin"), reason: "verified-admin" };
    const choice = entry.web.actions.find(a => a.id === action);
    if (!choice) return { status: 400, error: promptReason("invalid-answer"), reason: "invalid-answer" };
    // Only an action the page shows a text box for accepts a typed answer.
    const input = choice.input === true;
    if (input !== (text !== undefined) || (input && (!text!.trim() || text!.length > REMOTE_CARD_TEXT_MAX))) return { status: 400, error: promptReason("invalid-answer"), reason: "invalid-answer" };
    let notice: string | undefined;
    const data: AdapterCallbackData = {
      callbackData: `${entry.prefix}${nonce}:${action}`,
      // The exact place the prompt lives, so the platform-side binding checks hold as for a click there.
      chatId: entry.chatId,
      threadId: entry.threadId,
      messageId: entry.messageId ?? "",
      userId: "web-user",
      username: displayName,
      ack: n => { if (notice === undefined && n) notice = n; },
    };
    if (entry.policySave) {
      const actor = verifiedActor?.();
      if (!actor || !this.isHubPolicyAdmin(actor)) return {status:403, error:promptReason("verified-admin"), reason:"verified-admin"};
      this.policyWebActors.set(data, verifiedActor!);
    }
    this.webPromptClicks.add(data);
    if (readViewer) this.webPromptViewers.set(data, readViewer);
    if (text !== undefined) this.webPromptTexts.set(data, text);
    await this.dispatchAdapterCallback(data, entry.adapterId, entry.adapter);
    const completion = webPromptCompletion(entry);
    const viewer = completion && readViewer?.();
    const visibleCompletion = viewer && this.projectWebPrompt(entry, viewer, true)?.kind === "answer" ? { completion } : {};
    if (this.webPromptClaims.has(data)) return { status: 200, ...visibleCompletion };
    return { status: 409, error: notice ?? promptReason("unknown"), reason: "unknown", ...visibleCompletion };
  }

  /** The owner declares and proves an outcome before any visible settlement. */
  protected recordDurablePromptOutcome(entry: NonceButtonEntry, outcome: Omit<PromptOutcome, "time">): boolean {
    if (!entry.durableKind) return true;
    if (!entry.durableClaim || !entry.nonce) return false;
    const at = Date.now();
    if (!this.durablePromptStore?.record(entry.nonce, entry.durableClaim.executionKey, { ...outcome, time: at })) return false;
    const key = nonceMessageKey(entry.adapterId, entry.chatId, entry.messageId ?? "");
    if (outcome.state === "open") {
      this.answeringNonceMessages.delete(key);
      entry.durableClaim = undefined;
      entry.decision = undefined;
      this.endedNonceButtons?.delete(key + "\0" + entry.nonce);
      this.rearmDurablePrompt(entry, Math.max(0, (entry.deadline ?? at) - at));
    }
    return true;
  }

  protected async retireNonceButtons(
    pending: NonceButtonEntry,
    messageId: string,
    outcome: string | { text: string; web: WebPromptProgress; includeChatDecision?: false },
    /** The click's own edit of a private prompt (AdapterCallbackData.editClicked); preferred over the prompt's. */
    editClicked?: (text: string) => Promise<void>,
    /** #1686: URL buttons to attach when editing the outcome (Telegram only; ignored when editClicked or retire is set). */
    urlButtons?: Array<{ label: string; url: string }>,
    respondPrivate?: AdapterCallbackData["respondPrivate"],
  ): Promise<void> {
    const text = typeof outcome === "string" ? outcome : outcome.text;
    const decision = typeof outcome === "string" || outcome.includeChatDecision !== false ? pending.decision : undefined;
    await this.settle(pending, { kind: "answered", text, decision },
      { messageId, editClicked, urlButtons, fallback: this.logger, respondPrivate }, typeof outcome === "string" ? "answered" : outcome.web);
  }

  protected async updateSettledPrompt(entry: NonceButtonEntry, messageId: string, text: string, progress: WebPromptProgress = "answered"): Promise<void> {
    await this.settle(entry, { kind: "answered", text, decision: entry.decision }, {
      messageId,
      editClicked: status => entry.adapter.editMessage(entry.chatId, messageId, status, entry.threadId),
    }, progress);
  }

  protected settleSelectionMenu(entry: NonceButtonEntry, text: string, edit: (text: string) => Promise<void>): Promise<void> | undefined {
    return this.settle(entry, { kind: "answered", text }, { editClicked: edit });
  }

  /**
   * Collapse every still-armed button prompt, for a fleet that is going away.
   *
   * The map is in memory; the buttons are in the chat for up to 24 hours. A
   * restart therefore leaves them looking live — pressing one takes the stale
   * branch, which acknowledges the click and drops the dismissal without
   * saying so. Retiring them here means the user meets a spent prompt instead
   * of a live-looking dead one.
   *
   * Best effort and bounded. Each collapse is a platform call, a day of tips
   * can be many of them, and shutdown still has instances to stop. Whatever
   * has not finished by the deadline is abandoned — that is exactly today's
   * behaviour, so the budget can only leave things no worse than before.
   */
  protected async retirePendingNoncePrompts(budgetMs = NONCE_RETIRE_BUDGET_MS): Promise<void> {
    const entries = [...this.pendingNonceButtons.values()];
    this.pendingNonceButtons.clear();
    for (const entry of entries) if (entry.timer) clearTimeout(entry.timer);

    const collapses = entries
      .filter(entry => !entry.durableKind)
      .map(entry => this.collapseNoncePrompt(entry, "AgEnD")?.catch(() => this.logger.debug(
        { instanceName: entry.instanceName, prefix: entry.prefix },
        "Failed to retire button prompt during shutdown",
      )))
      .filter(collapse => collapse !== undefined);
    if (!collapses.length) return;

    await Promise.race([
      Promise.allSettled(collapses),
      new Promise<void>(resolve => {
        const timer = setTimeout(resolve, budgetMs);
        timer.unref?.();
      }),
    ]);
  }

  clearNoncePromptsForInstance(instanceName: string): void {
    for (const [nonce, entry] of this.pendingNonceButtons) {
      if (entry.instanceName !== instanceName) continue;
      this.pendingNonceButtons.delete(nonce);
      if (entry.timer) clearTimeout(entry.timer);
      this.collapseNoncePrompt(entry, instanceName)?.catch(() => this.logger.debug({ instanceName, prefix: entry.prefix },
        "Failed to collapse prompt during instance stop"));
    }
  }

  /** A lapsed prompt's buttons collapsed to its expired text — through its own interaction when it is private. */
  protected collapseNoncePrompt(entry: NonceButtonEntry, stoppedOwner?: string): Promise<void> | undefined {
    const at = Date.now();
    const end = entry.end ?? (stoppedOwner
      ? { kind: "stopped", at, owner: stoppedOwner }
      : { kind: "expired", at: entry.deadline ?? at });
    return this.settle(entry, end);
  }

  private settle(entry: NonceButtonEntry, end: PromptEnd, options?: Parameters<typeof settlePrompt>[2], progress?: WebPromptProgress): Promise<void> | undefined {
    const first = !entry.end;
    entry.end = end;
    this.rememberEndedNonce(entry);
    const id = entry.nonce;
    const store = entry.durableKind && id ? this.durablePromptStore : undefined;
    let claimed = false;
    if (store && id) {
      try {
        if (end.kind === "answered") {
          const row = store.get(id);
          if (!row || row.state === "open") return;
        } else {
          claimed = store.latestClaim(id) !== null;
          if (!store.endOpen(id, end.kind === "expired" ? "expired" : "ended-restart", end.at)) return;
        }
      } catch {
        this.logger.warn({ prefix: entry.prefix }, "Could not record prompt settlement");
        return;
      }
    }
    const status = entry.selection && end.kind !== "answered" ? entry.expiredText
      : claimed && end.kind === "expired"
      ? t("prompt.outcome.expired_after_press", promptTime(end.at))
      : claimed && end.kind === "stopped" ? t("prompt.outcome.restarted_after_press") : promptOutcome(end);
    if (first || end.kind === "answered") this.webPromptGone(entry, status, progress);
    if (!store || !id) return settlePrompt(entry.selection ? { ...entry, endContext: undefined } : entry, status, options);
    // A failed edit leaves the durable settlement pending. Do not announce it elsewhere.
    if (this.durablePromptEdits.has(id)) return;
    const pending = settlePrompt(entry, status, { ...options, fallback: undefined });
    if (!pending) return;
    this.durablePromptEdits.add(id);
    return pending.then(() => {
      if (this.durablePromptStore === store) store.markSettled(id, Date.now());
    }).finally(() => this.durablePromptEdits.delete(id));
  }

  private endedPromptTitle(entry: NonceButtonEntry): string {
    return entry.privateBody ? t("dashboard.public_close") : noticePreview(firstPromptLine(entry.endContext ?? ""));
  }

  protected rememberEndedNonce(entry: NonceButtonEntry): void {
    if (!entry.nonce || !entry.messageId) return;
    const ended = this.endedNonceButtons ??= new Map<string, RecentPrompt>();
    const { adapterId, chatId, threadId, messageId, nonce, prefix, requesterUserId, authChannelId, privateBody, allowAnyUser, decision, end } = entry;
    // Only retain an actor, time and short title. Private sign-in bodies and
    // feature outcomes remain on the original message or with their owner.
    const title = this.endedPromptTitle(entry);
    ended.set(nonceMessageKey(adapterId, chatId, messageId!) + "\0" + nonce, {
      adapterId, chatId, threadId, messageId, prefix, requesterUserId, authChannelId, privateBody, allowAnyUser, decision,
      selectionExpired: entry.selection ? entry.expiredText : undefined,
      title, end: end?.kind, at: end && end.kind !== "answered" ? end.at : decision?.at,
    });
    if (ended.size > 1024) ended.delete(ended.keys().next().value!);
  }
}
