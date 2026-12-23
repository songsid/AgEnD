// #5733: the idle reminder in a sub-topic's own Discord thread: Keep open / Archive now, Fleet admins only. Its own prefix
// (never "subtopic:", which the proposal handler would answer as stale).
import type { ChannelAdapter } from "./channel/types.js";
import { admittedNativeHumanIngress } from "./human-delivery-receipts.js";
import { t } from "./locale.js";
import type { AdapterCallbackData } from "./prompts/spec.js";
import type { SubTopicController } from "./sub-topic-controller.js";
import type { SubTopicRecord } from "./sub-topic.js";

export const IDLE_REMINDER_PREFIX = "subtopicidle:";
export type ReminderMessage = NonNullable<SubTopicRecord["reminder_message"]>;
export interface ReminderRoute { adapter: ChannelAdapter; chatId: string; threadId: string }

const label = (s: string) => s.replace(/[@<>*_`~|\[\]\\]/g, "\\$&");

/** Post the reminder with its two buttons in the child's thread; returns the message it bound, or null. */
export async function sendIdleReminder(child: string, title: string, route: ReminderRoute): Promise<ReminderMessage | null> {
  const { adapter, chatId, threadId } = route;
  const sent = await adapter.sendText(chatId, t("subtopic.idle_reminder", label(title)), {
    threadId, disablePreview: true, allowedMentions: { parse: [] },
    replyButtons: [
      { id: IDLE_REMINDER_PREFIX + child + ":keep", label: t("subtopic.keep_open") },
      { id: IDLE_REMINDER_PREFIX + child + ":archive", label: t("subtopic.archive_now") },
    ],
  });
  const messageId = sent.buttonsMessageId ?? sent.messageId;
  return messageId ? { adapterId: adapter.id, chatId, threadId, messageId } : null;
}

function matches(route: ReminderRoute | null, card: ReminderMessage): route is ReminderRoute {
  return !!route && route.adapter.type === "discord" && route.adapter.id === card.adapterId
    && route.chatId === card.chatId && route.threadId === card.threadId;
}

/** Remove the buttons once answered: kept open says so; archived keeps the reminder's own text. */
export async function settleIdleReminder(title: string, card: ReminderMessage, outcome: "kept" | "archived", route: ReminderRoute | null): Promise<void> {
  if (!matches(route, card)) return;
  const text = outcome === "kept" ? t("subtopic.kept_open", label(title)) : t("subtopic.idle_reminder", label(title));
  await route.adapter.editMessageRemoveButtons?.(card.chatId, card.messageId, text, card.threadId);
}

/** Only the bound message, clicked by an admitted Fleet admin on its own adapter, in its own thread, answers it. */
export async function answerIdleReminder(ctl: SubTopicController, data: AdapterCallbackData, adapterId: string,
  adapter: ChannelAdapter | undefined, routeFor: (child: string) => ReminderRoute | null, admin: (user: string) => boolean): Promise<void> {
  const origin = data.humanOrigin, user = data.userId;
  const basis = origin && admittedNativeHumanIngress(origin);
  if (!user || !admin(user) || !origin || origin.platform !== "discord" || origin.ingress !== "action"
    || origin.adapter_id !== adapterId || origin.user_id !== user || origin.anchor_message_id !== data.messageId
    || !origin.event_id || basis?.kind !== "guild" || basis.id !== data.chatId || basis.roomId !== data.threadId) {
    data.ack?.(t("subtopic.admin_child"));
    return;
  }
  const match = /^subtopicidle:([^:]{1,128}):(keep|archive)$/.exec(data.callbackData);
  const child = match?.[1];
  const r = child ? ctl.idleReminderOf(child) : null;
  const card = r?.message;
  const route = child ? routeFor(child) : null;
  if (!match || !child || !r || !card || !adapter || data.clickedButtonPresent !== true
    || card.adapterId !== adapterId || card.chatId !== data.chatId || card.threadId !== data.threadId || card.messageId !== data.messageId
    || !matches(route, card) || route.adapter !== adapter) {
    data.ack?.(t("subtopic.idle_stale"));
    return;
  }
  if (match[2] === "keep") {
    if ("error" in ctl.setKeepOpen(child, true)) data.ack?.(t("subtopic.idle_stale"));
    return;
  }
  const closed = ctl.close(child);
  data.ack?.("error" in closed ? t("subtopic.idle_stale") : t("subtopic.archiving", label(r.title)));
}
