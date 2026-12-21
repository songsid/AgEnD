import type { ChannelAdapter } from "./channel/types.js";
import { admittedNativeHumanIngress } from "./human-delivery-receipts.js";
import { t } from "./locale.js";
import type { AdapterCallbackData } from "./prompts/spec.js";
import type { SubTopicController, SubTopicProposal } from "./sub-topic-controller.js";

export interface ProposalMessage { adapterId: string; chatId: string; threadId: string; messageId: string }
export interface ProposalRoute { adapter: ChannelAdapter; chatId: string; threadId: string }

export const PROPOSAL_PREFIX = "subtopic:";
const label = (s: string) => s.replace(/[@<>*_`~|\[\]\\]/g, "\\$&");
const header = (p: SubTopicProposal) => t("subtopic.proposes", label(p.parent), label(p.title));

function matches(route: ProposalRoute | null, card: ProposalMessage): route is ProposalRoute {
  return !!route && route.adapter.type === "discord" && route.adapter.id === card.adapterId
    && route.chatId === card.chatId && route.threadId === card.threadId;
}

export async function sendProposal(ctl: SubTopicController, p: SubTopicProposal, route: ProposalRoute): Promise<void> {
  const { adapter, chatId, threadId } = route;
  const sent = await adapter.sendText(chatId, header(p), {
    threadId, disablePreview: true, allowedMentions: { parse: [] },
    replyButtons: [
      { id: PROPOSAL_PREFIX + p.id + ":start", label: t("subtopic.start") },
      { id: PROPOSAL_PREFIX + p.id + ":decline", label: t("subtopic.decline") },
    ],
  });
  const messageId = sent.buttonsMessageId ?? sent.messageId;
  if (messageId) ctl.bindProposalMessage(p.id, { adapterId: adapter.id, chatId, threadId, messageId });
}

export async function settleProposal(p: SubTopicProposal, route: ProposalRoute | null): Promise<void> {
  const card = p.discordMessage;
  if (!card || !matches(route, card) || (p.state !== "started" && p.state !== "declined")) return;
  const text = p.state === "started" ? t("subtopic.started", label(p.title)) : header(p) + "\n" + t("subtopic.declined");
  await route.adapter.editMessageRemoveButtons?.(card.chatId, card.messageId, text, card.threadId);
}

/** The custom ID selects a proposal. Only the bound message and an admitted human on its own adapter can answer. */
export async function answerProposal(ctl: SubTopicController, data: AdapterCallbackData, adapterId: string,
  adapter: ChannelAdapter | undefined, routeFor: (parent: string) => ProposalRoute | null,
  admin: (user: string) => boolean): Promise<void> {
  const origin = data.humanOrigin, user = data.userId;
  const basis = origin && admittedNativeHumanIngress(origin);
  if (!user || !admin(user) || !origin || origin.platform !== "discord" || origin.ingress !== "action"
    || origin.adapter_id !== adapterId || origin.user_id !== user || origin.anchor_message_id !== data.messageId
    || !origin.event_id || basis?.kind !== "guild" || basis.id !== data.chatId || basis.roomId !== data.threadId) {
    data.ack?.(t("subtopic.admin"));
    return;
  }
  const match = /^subtopic:([A-Za-z0-9_-]{12}):(start|decline)$/.exec(data.callbackData);
  const p = match && ctl.proposal(match[1]!);
  const card = p && p.discordMessage;
  const current = () => {
    if (!p || !card || !adapter || !admin(user) || data.clickedButtonPresent !== true
      || card.adapterId !== adapterId || card.chatId !== data.chatId || card.threadId !== data.threadId
      || card.messageId !== data.messageId || ctl.proposal(p.id)?.discordMessage !== card) return false;
    const route = routeFor(p.parent);
    return matches(route, card) && route.adapter === adapter;
  };
  if (!match || !p || !current() || p.state !== "pending") {
    data.ack?.(t("subtopic.stale"));
    return;
  }
  const result = await ctl.answer(p.id, p.parent, match[2] === "start" ? "start" : "decline", origin.username || user, current);
  if ("error" in result) {
    data.ack?.(t(result.code === "sub_topic_cap_agent" || result.code === "sub_topic_cap_fleet" ? "subtopic.limit" : "subtopic.failed"));
  }
}
