import {
  CANCEL_CALLBACK_PREFIX,
  DASHBOARD_CALLBACK_PREFIX,
  REPLY_BUTTON_PREFIX,
  RETIRED_PROMPT_PREFIXES,
  WEB_MIRRORED_PROMPT_PREFIXES,
  type PromptCallbackPrefix,
} from "./registry.js";
import { randomBytes } from "node:crypto";
import type { ChannelAdapter, SendOpts } from "../channel/types.js";
import type { ContactPerson } from "../contact-auth-types.js";
import type { Logger } from "../logger.js";
import type { PromptInput } from "../needs-you.js";
import type { NeedsYouHub } from "../needs-you-hub.js";
import type { ReplyButtonsController } from "../reply-buttons-controller.js";
import type { SessionAuthorizationRequests } from "../web-session-authorization.js";
import type { FleetConfig } from "../types.js";
import { t } from "../locale.js";
import { REMOTE_CARD_TEXT_MAX } from "../remote-card-prompt.js";
import { renderPlaceRefs, stripPlaceRefs, webRoute, webTextLinks } from "../topic-link.js";
import type { AdapterCallbackData, NonceButtonEntry, PostNonceButtonPromptOptions, PrivateSentMessage } from "./spec.js";

const NEVER_MATCHES = /(?!)/;

/** Default lifetime for long-lived nonce prompts (clear overrides this to 15s). */
const NONCE_BUTTON_TIMEOUT_MS = 15 * 60_000;
/** How long shutdown will spend retiring still-armed button prompts. */
const NONCE_RETIRE_BUDGET_MS = 5_000;

function firstPromptLine(text: string): string {
  return text.split(/\r?\n/).map(line => line.trim()).find(line => line && !/^```[\w-]*$/.test(line)) ?? "";
}

export function endedPromptText(context: string | undefined, status: string): string {
  return !context || status === context || status.startsWith(context + "\n") ? status : context + "\n" + status;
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
  abstract fleetConfig: FleetConfig | null;
  abstract logger: Logger;
  protected abstract needsYou: NeedsYouHub | null;
  abstract isFleetAdmin(userId: string, adapterId?: string): boolean;
  abstract renderPlaces(worldId: string | undefined, text: string, opts?: SendOpts): { text: string; opts?: SendOpts };
  abstract emitSseEvent(event: string, data: unknown): void;
  abstract replyButtons(): ReplyButtonsController | null;
  abstract sessionAuthorizationRequests(): SessionAuthorizationRequests;
  protected abstract lifecyclePin(name: string): () => boolean;
  protected abstract isModelAdmin(userId: string, channelId: string, adapterId?: string): boolean;
  protected abstract isHubPolicyAdmin(actor: ContactPerson): boolean;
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
  protected abstract handleOfficePackCallback(data: AdapterCallbackData, adapterId: string, adapter?: ChannelAdapter): Promise<boolean>;
  protected abstract handleDashboardCallback(data: AdapterCallbackData, adapterId: string, adapter?: ChannelAdapter): Promise<boolean>;
  protected abstract handleClassicApproval(data: AdapterCallbackData, adapterId: string, adapter?: ChannelAdapter): Promise<boolean>;
  protected abstract handleLoginConfirm(data: AdapterCallbackData, adapterId: string, adapter?: ChannelAdapter): Promise<boolean>;
  protected abstract handleLoginTokenResend(data: AdapterCallbackData, adapterId: string, adapter?: ChannelAdapter): Promise<boolean>;
  protected abstract handleClearConfirmation(data: AdapterCallbackData, adapterId: string, adapter?: ChannelAdapter): Promise<boolean>;
  protected abstract handleExitRestartPrompt(data: AdapterCallbackData, adapterId: string, adapter?: ChannelAdapter): Promise<boolean>;
  protected abstract handleInteractivePromptAssist(data: AdapterCallbackData, adapterId: string, adapter?: ChannelAdapter): Promise<boolean>;
  protected abstract handleRemoteCardClick(data: AdapterCallbackData, callbackAdapterId: string, receivingAdapter?: ChannelAdapter): Promise<boolean>;
  protected abstract handleClassicBackendSelection(data: AdapterCallbackData): Promise<boolean>;
  protected abstract handleClassicModeSelection(data: AdapterCallbackData): Promise<boolean>;
  protected abstract handleModelSelection(data: AdapterCallbackData, adapterId: string): Promise<boolean>;
  protected abstract handleEffortSelection(data: AdapterCallbackData, adapterId: string): Promise<boolean>;
  protected abstract handleBackendSelection(data: AdapterCallbackData, adapterId: string): Promise<boolean>;
  protected abstract handleHangPrompt(data: AdapterCallbackData, adapterId: string, adapter?: ChannelAdapter): Promise<boolean>;
  protected abstract handleCancelClick(instanceName: string, adapter: ChannelAdapter | null, data: AdapterCallbackData, adapterId: string): void;

  /** nonce → pending button prompt (hang restart, interactive assist, clean-exit restart). */
  protected pendingNonceButtons = new Map<string, NonceButtonEntry>();
  /**
   * M-4211: a claimed prompt whose answer is still running (adapterId, chat and message → what the clicker is told).
   * A later press on that message gets this line, and the message keeps the text its answer put there.
   */
  protected answeringNonceMessages = new Map<string, string>();
  /** A queued duplicate must not overwrite the outcome of a recently ended prompt. */
  protected endedNonceButtons?: Set<string>;
  /**
   * Clicks that came from the web dashboard (clickWebPrompt). Only that method adds to it, so nothing an
   * adapter emits — whatever fields its payload carries — can claim a dashboard click's authority.
   */
  protected readonly webPromptClicks = new WeakSet<AdapterCallbackData>();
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
    // 16 bytes = the 128-bit capability the design claims. Telegram's 64-byte
    // callback_data cap still holds, with two prefixes tied at the longest:
    // "interactive-assist:" (19) + 32 hex + ":confirm" (8) = 59, and
    // "install-select:" (15) + 32 hex + ":" + the longest backend name
    // ("claude-code"/"antigravity", 11) = 59. The longest overall is
    // "classic-approve:" (16) + 32 hex + ":allow-admin" (12) = 60, leaving 4
    // bytes. A longer prefix or action would be silently rejected by Telegram —
    // both sets are pinned by callback_data assertions in
    // install-backend-menu.test.ts and classic-approve-buttons.test.ts.
    const nonce = randomBytes(16).toString("hex");
    const entry: NonceButtonEntry = {
      nonce,
      prefix: opts.prefix,
      instanceName: opts.instanceName,
      adapterId: opts.adapterId,
      adapter: opts.adapter,
      chatId: opts.chatId,
      threadId: opts.threadId,
      expiredText: opts.expiredText,
      endContext: opts.keepBodyOnEnd ? opts.message : firstPromptLine(stripPlaceRefs(opts.message)),
      createdAt: Date.now(),
      lifecycleCurrent: this.lifecyclePin(opts.instanceName),
      ...opts.extra,
    };
    let expired = false;
    const collapse = () => this.collapseNoncePrompt(entry)?.catch(() => this.logger.debug(
      { instanceName: entry.instanceName, prefix: entry.prefix }, "Failed to expire button prompt"));
    entry.timer = setTimeout(() => {
      const pending = this.pendingNonceButtons.get(nonce);
      if (pending !== entry) return;
      this.pendingNonceButtons.delete(nonce);
      expired = true;
      this.webPromptGone(entry, entry.expiredText);
      void collapse();
    }, opts.timeoutMs ?? NONCE_BUTTON_TIMEOUT_MS);
    entry.timer.unref?.();
    this.pendingNonceButtons.set(nonce, entry);

    try {
      const choices = opts.choices.map(c => ({ id: `${opts.prefix}${nonce}:${c.action}`, label: c.label }));
      // #1990: place names link for the group the prompt is posted in; the dashboard's copy is plain (for now).
      const posted = opts.extra?.policySave ? { text: opts.message, opts: { threadId: opts.threadId } } : this.renderPlaces(opts.adapterId, opts.message, opts.threadId ? { threadId: opts.threadId } : undefined);
      const sent: PrivateSentMessage = opts.deliver ? await opts.deliver(choices) : await opts.adapter.notifyAlert(opts.chatId, {
        type: opts.alertType,
        instanceName: opts.instanceName,
        message: posted.text,
        ...(opts.extra?.policySave ? { literalText: true as const } : {}),
        choices,
      }, posted.opts);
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
      if (expired) void collapse();
      // Offered on the dashboard only once it is live on the platform (a failed post is disarmed above),
      // and only if nothing claimed or expired it meanwhile.
      if (!opts.keepBodyOnEnd && WEB_MIRRORED_PROMPT_PREFIXES.has(opts.prefix) && this.pendingNonceButtons.get(nonce) === entry) {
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
          expiresAt: Date.now() + (opts.timeoutMs ?? NONCE_BUTTON_TIMEOUT_MS),
        };
        this.emitSseEvent("prompt", { instance: entry.instanceName, nonce, ...entry.web });
      }
      return nonce;
    } catch (err) {
      this.pendingNonceButtons.delete(nonce);
      if (entry.timer) clearTimeout(entry.timer);
      throw err;
    }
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
    },
    authorize?: (userId: string, entry: NonceButtonEntry) => boolean | string,
  ): { entry: NonceButtonEntry; action: string } | "consumed" | null {
    if (!data.callbackData.startsWith(prefix)) return null;
    const match = data.callbackData.match(actionRe);
    let pending = match ? this.pendingNonceButtons.get(match[1]) : undefined;
    // The map is shared across prompt kinds. A nonce that resolves to an entry
    // of a DIFFERENT kind is not a usable capability for this handler — treat
    // it as stale rather than acting across kinds (fail closed).
    if (pending && pending.prefix !== prefix) pending = undefined;
    if (!match || !pending) {
      // M-4211: the first press is still being answered (Update now's launch takes a while): this press is told so,
      // and the message keeps what that answer showed (never the expired text over it). Optional: harnesses call this on a
      // bare object that only carries pendingNonceButtons.
      const answering = this.answeringNonceMessages?.get(nonceMessageKey(callbackAdapterId, data.chatId, data.messageId));
      if (answering !== undefined) {
        data.ack?.(answering);
        return "consumed";
      }
      // #1610 (Fable r1): the same message may already carry the prompt's NEXT step (the public link's 確定關閉 / 取消
      // on the sign-in DM, armed by the first tap). A double tap, or a late second one from an old keyboard, lands
      // here with the spent nonce — and collapsing would wipe the message's text and the live buttons. The clicker is
      // told; the message is left alone.
      // #1617: and of the same bot — two bots' DM message ids can collide; another bot's live prompt says nothing here.
      const clickedTitle = firstPromptLine(data.clickedText ?? "");
      const signIn = prefix === DASHBOARD_CALLBACK_PREFIX && /^https?:\/\//i.test(clickedTitle);
      const title = prefix === DASHBOARD_CALLBACK_PREFIX && clickedTitle
        ? t(signIn ? "dashboard.public_close" : "dashboard.title")
        : noticePreview(clickedTitle);
      data.ack?.(title ? t("buttons.stale_named", title) : t("buttons.stale_notice"));
      if ([...this.pendingNonceButtons.values()].some(e => e.prefix === prefix && e.adapterId === callbackAdapterId && e.chatId === data.chatId && e.messageId === data.messageId)) {
        return "consumed";
      }
      const adapter = receivingAdapter ?? this.adapter;
      const collapseFailed = () => this.logger.info({ prefix },
        "Could not collapse an expired prompt's buttons");
      const endedKey = match && nonceMessageKey(callbackAdapterId, data.chatId, data.messageId) + "\0" + match[1];
      if (data.clickedButtonPresent !== false && !(endedKey && this.endedNonceButtons?.has(endedKey))) {
        // The click can carry an old snapshot. It can name the card, but only
        // the authoritative expiry or decision may replace the visible text.
        if (data.replaceClickedButtons) data.replaceClickedButtons([]).catch(collapseFailed);
        else adapter?.removeMessageButtons?.(data.chatId, data.messageId, data.threadId).catch(collapseFailed);
      }
      if (staleHandling?.notice) {
        adapter?.sendText(data.chatId, staleHandling.notice, { threadId: data.threadId })
          .catch(() => { /* channel gone — nothing else to do */ });
      }
      return "consumed";
    }

    // Bind the capability to the exact message/world that created it. Telegram
    // keyboards are visible to everyone, so mutating actions require fleet admin;
    // a Tip acknowledgement only records that the shared content was read.
    // A dashboard click carries the full-fleet web session (checked by the web gate before it got here),
    // and is good only for a prompt that was offered on the dashboard.
    const fromWeb = this.webPromptClicks.has(data);
    const authorization = fromWeb
      ? pending.web !== undefined
      : data.userId
      ? authorize
        ? authorize(data.userId, pending)
        : pending.allowAnyUser
        ? true
        : pending.authChannelId
        ? this.isModelAdmin(data.userId, pending.authChannelId, callbackAdapterId)
        : this.isFleetAdmin(data.userId, callbackAdapterId)
      : false;
    const isAuthorized = authorization === true;
    const mismatchedFields: string[] = [];
    if (pending.adapterId !== callbackAdapterId) mismatchedFields.push("adapterId");
    if (data.chatId !== pending.chatId) mismatchedFields.push("chatId");
    if (pending.threadId != null && data.threadId !== pending.threadId) mismatchedFields.push("threadId");
    if (pending.messageId != null && data.messageId !== pending.messageId) mismatchedFields.push("messageId");
    if (!isAuthorized) mismatchedFields.push("authorization");
    if (pending.requesterUserId && pending.requesterUserId !== data.userId) mismatchedFields.push("requester");
    if (mismatchedFields.length > 0) {
      // Deliberately does NOT consume the nonce: the real admin can still click.
      this.logger.warn({
        instanceName: pending.instanceName,
        prefix,
        userId: data.userId,
        mismatchedFields: mismatchedFields.join(","),
      }, "Rejected unauthorized or mismatched button callback");
      data.ack?.(typeof authorization === "string" ? authorization : t(isAuthorized ? "buttons.wrong_place" : "buttons.admin_only"));
      return "consumed";
    }

    data.ack?.();
    // Claim before any await: double clicks and duplicate callback delivery
    // can never act twice for state-changing actions.
    this.pendingNonceButtons.delete(match[1]);
    this.rememberEndedNonce(pending);
    if (pending.timer) clearTimeout(pending.timer);
    if (fromWeb) this.webPromptClaims.add(data);
    // The dashboard's copy goes now; the outcome line follows from retireNonceButtons.
    this.webPromptGone(pending);
    return { entry: pending, action: match[2] };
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
    if (await this.handleClassicBackendSelection(data)) return true;
    if (await this.handleClassicModeSelection(data)) return true;
    if (await this.handleModelSelection(data, adapterId)) return true;
    if (await this.handleEffortSelection(data, adapterId)) return true;
    if (await this.handleBackendSelection(data, adapterId)) return true;
    if (await this.handleHangPrompt(data, adapterId, adapter)) return true;
    if (data.callbackData.startsWith(CANCEL_CALLBACK_PREFIX)) {
      this.handleCancelClick(data.callbackData.slice(CANCEL_CALLBACK_PREFIX.length), adapter ?? null, data, adapterId);
      return true;
    }
    return false;
  }

  /**
   * A prompt the dashboard was offered is no longer open (answered on either surface, expired, or its
   * instance stopped): every page drops its buttons, and shows `outcome` when there is one.
   */
  protected webPromptGone(entry: NonceButtonEntry, outcome?: string): void {
    if (!entry.web || !entry.nonce) return;
    this.emitSseEvent("prompt_resolved", { instance: entry.instanceName, nonce: entry.nonce, ...(outcome ? { outcome } : {}) });
  }

  protected needsYouPrompts(): PromptInput[] {
    const out: PromptInput[] = [];
    for (const [nonce, e] of this.pendingNonceButtons) {
      if (!e.web || !WEB_MIRRORED_PROMPT_PREFIXES.has(e.prefix)) continue;
      out.push({
        nonce, prefix: e.prefix, instance: e.instanceName, text: e.web.text, actions: e.web.actions,
        createdAt: e.createdAt ?? Date.now(), adapterId: e.adapterId, chatId: e.chatId,
        ...(e.threadId !== undefined ? { threadId: e.threadId } : {}), ...(e.messageId ? { messageId: e.messageId } : {}),
        ...(e.assistFor ? { assistFor: e.assistFor } : {}),
        ...(e.web.view ? { view: e.web.view } : {}),
        ...(e.remoteCard?.policyRecourse ? { policyRecourse: true as const } : {}),
      });
    }
    return out;
  }

  webPromptNeedsPolicyActor(nonce: string): boolean { return !!this.pendingNonceButtons.get(nonce)?.policySave; }

  webPromptNeedsHuman(nonce: string): boolean {
    const entry = this.pendingNonceButtons.get(nonce);
    return !!entry?.policySave || entry?.remoteCard?.humanOnly === true;
  }

  async clickWebPrompt(instance: string, nonce: string, action: string, text?: string, humanSession = false, verifiedActor?: () => ContactPerson | null): Promise<{ status: 200 | 400 | 403 | 409; error?: string; outcome?: string }> {
    if (!/^[0-9a-f]{32}$/.test(nonce) || !/^[a-z][a-z0-9-]{0,23}$/.test(action)) return { status: 400, error: "Malformed prompt answer" };
    // #2675: only an action the page shows a text box for takes text, and it must say something.
    const input = this.pendingNonceButtons.get(nonce)?.web?.actions.find(a => a.id === action)?.input === true;
    if (input !== (text !== undefined) || (input && (!text!.trim() || text!.length > REMOTE_CARD_TEXT_MAX))) return { status: 400, error: "Malformed prompt answer" };
    const entry = this.pendingNonceButtons.get(nonce);
    // Unknown is the same answer as answered or expired: the page drops the buttons either way.
    if (!entry || !entry.web) return { status: 409, error: "This prompt is no longer open" };
    if (entry.instanceName !== instance) return { status: 403, error: "This prompt belongs to another instance" };
    if (!entry.web.actions.some(a => a.id === action)) return { status: 400, error: "Not one of this prompt's answers" };
    if (entry.remoteCard?.humanOnly && !humanSession) return { status: 403, error: "This decision needs a signed-in administrator" };
    let notice: string | undefined;
    const data: AdapterCallbackData = {
      callbackData: `${entry.prefix}${nonce}:${action}`,
      // The exact place the prompt lives, so the platform-side binding checks hold as for a click there.
      chatId: entry.chatId,
      threadId: entry.threadId,
      messageId: entry.messageId ?? "",
      userId: "web-user",
      ack: n => { if (notice === undefined && n) notice = n; },
    };
    if (entry.policySave) {
      const actor = verifiedActor?.();
      if (!actor || !this.isHubPolicyAdmin(actor)) return {status:403, error:"This decision needs a verified Fleet administrator"};
      this.policyWebActors.set(data, verifiedActor!);
    }
    this.webPromptClicks.add(data);
    if (text !== undefined) this.webPromptTexts.set(data, text);
    await this.dispatchAdapterCallback(data, entry.adapterId, entry.adapter);
    if (this.webPromptClaims.has(data)) return { status: 200 };
    return { status: 409, error: notice ?? "This prompt is no longer open" };
  }

  protected async retireNonceButtons(
    pending: NonceButtonEntry,
    messageId: string,
    text: string,
    /** The click's own edit of a private prompt (AdapterCallbackData.editClicked); preferred over the prompt's. */
    editClicked?: (text: string) => Promise<void>,
    /** #1686: URL buttons to attach when editing the outcome (Telegram only; ignored when editClicked or retire is set). */
    urlButtons?: Array<{ label: string; url: string }>,
  ): Promise<void> {
    this.webPromptGone(pending, text);
    this.rememberEndedNonce(pending);
    const ended = endedPromptText(pending.endContext, text);
    try {
      const retire = editClicked ?? pending.retire;
      if (retire) { await retire(ended); return; }
      if (!pending.adapter.editMessageRemoveButtons) throw new Error("adapter cannot remove prompt buttons");
      if (urlButtons) {
        await pending.adapter.editMessageRemoveButtons(pending.chatId, messageId, ended, pending.threadId, urlButtons);
      } else {
        await pending.adapter.editMessageRemoveButtons(pending.chatId, messageId, ended, pending.threadId);
      }
    } catch {
      // The action was already atomically consumed. An edit failure must not
      // undo that or make the button actionable again — but the edit is the
      // only place some outcomes are told (cancel, later, a resend's result),
      // so the text goes out as a message instead (#1133).
      this.logger.warn({ instanceName: pending.instanceName, prefix: pending.prefix }, "Failed to retire prompt buttons; posting the outcome instead");
      // #1742: with its link button, if it had one — the outcome may be the only way to the DM.
      await pending.adapter.sendText(pending.chatId, text, { threadId: pending.threadId, ...(urlButtons ? { urlButtons } : {}) })
        .catch(sendErr => this.logger.warn({ err: sendErr, instanceName: pending.instanceName }, "Could not post a prompt's outcome"));
    }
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
    for (const entry of entries) { if (entry.timer) clearTimeout(entry.timer); this.webPromptGone(entry, entry.expiredText); }

    const collapses = entries
      .map(entry => this.collapseNoncePrompt(entry)?.catch(() => this.logger.debug(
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
      this.webPromptGone(entry, entry.expiredText);
      this.collapseNoncePrompt(entry)?.catch(() => this.logger.debug({ instanceName, prefix: entry.prefix },
        "Failed to collapse prompt during instance stop"));
    }
  }

  /** A lapsed prompt's buttons collapsed to its expired text — through its own interaction when it is private. */
  protected collapseNoncePrompt(entry: NonceButtonEntry): Promise<void> | undefined {
    this.rememberEndedNonce(entry);
    const text = endedPromptText(entry.endContext, entry.expiredText);
    if (entry.retire) return entry.retire(text);
    return entry.messageId && entry.adapter.editMessageRemoveButtons
      ? entry.adapter.editMessageRemoveButtons(entry.chatId, entry.messageId, text, entry.threadId) : undefined;
  }

  protected rememberEndedNonce(entry: NonceButtonEntry): void {
    if (!entry.nonce || !entry.messageId) return;
    const ended = this.endedNonceButtons ??= new Set<string>();
    ended.add(nonceMessageKey(entry.adapterId, entry.chatId, entry.messageId) + "\0" + entry.nonce);
    if (ended.size > 1024) ended.delete(ended.values().next().value!);
  }
}
