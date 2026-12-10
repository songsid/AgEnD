import { getLocale, t } from "../locale.js";
import type { Logger } from "../logger.js";
import type { AdapterCallbackData, NonceButtonEntry } from "./spec.js";

export type PromptDecision = { actor: string; at: number };
export type PromptEnd =
  | { kind: "answered"; text: string; decision?: PromptDecision }
  | { kind: "expired"; at: number }
  | { kind: "stopped"; at: number; owner: string };

export function promptTime(at: number): string {
  return new Intl.DateTimeFormat(getLocale() === "zh-TW" ? "zh-TW" : "en", {
    year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZoneName: "short",
  }).format(at);
}

export function promptOutcome(end: PromptEnd): string {
  switch (end.kind) {
    case "expired": return t("prompt.outcome.expired", promptTime(end.at));
    case "stopped": return t("prompt.outcome.stopped", end.owner);
    case "answered": return end.decision
      ? `${end.text} ${t("prompt.outcome.answered", end.decision.actor, promptTime(end.decision.at))}`
      : end.text;
  }
}

export function endedPromptText(context: string | undefined, status: string): string {
  return !context || status === context || status.startsWith(context + "\n") ? status : context + "\n" + status;
}

type SettleOptions = {
  messageId?: string;
  editClicked?: (text: string) => Promise<void>;
  urlButtons?: Array<{ label: string; url: string }>;
  fallback?: Logger;
  respondPrivate?: AdapterCallbackData["respondPrivate"];
};

/** Use the private interaction when the message has no standalone private address. */
export async function postPromptOutcome(
  entry: NonceButtonEntry,
  status: string,
  respondPrivate?: AdapterCallbackData["respondPrivate"],
  urlButtons?: SettleOptions["urlButtons"],
): Promise<void> {
  if (respondPrivate) {
    try { await respondPrivate(status); return; }
    catch (err) { if (entry.retire) throw err; }
  }
  if (entry.retire) return;
  await entry.adapter.sendText(entry.chatId, status, { threadId: entry.threadId, ...(urlButtons ? { urlButtons } : {}) });
}

/** Edit the original message, or send just the outcome to its original audience. */
export function settlePrompt(
  entry: NonceButtonEntry,
  status: string,
  { messageId = entry.messageId, editClicked, urlButtons, fallback, respondPrivate }: SettleOptions = {},
): Promise<void> | undefined {
  const retire = editClicked ?? entry.retire;
  const edit = entry.adapter.editMessageRemoveButtons;
  if (!retire && (!messageId || !edit) && !fallback) return undefined;
  const text = endedPromptText(entry.endContext, status);
  const apply = async (): Promise<void> => {
    if (retire) { await retire(text); return; }
    if (!messageId || !edit) throw new Error("adapter cannot remove prompt buttons");
    if (urlButtons) await edit.call(entry.adapter, entry.chatId, messageId, text, entry.threadId, urlButtons);
    else await edit.call(entry.adapter, entry.chatId, messageId, text, entry.threadId);
  };
  const result = apply();
  if (!fallback) return result;
  return result.catch(async () => {
    fallback.warn({ instanceName: entry.instanceName, prefix: entry.prefix }, "Could not retire prompt buttons");
    try {
      await postPromptOutcome(entry, status, respondPrivate, urlButtons);
    } catch {
      fallback.warn({ instanceName: entry.instanceName, prefix: entry.prefix }, "Could not post a prompt's outcome");
    }
  });
}
