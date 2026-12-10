import { t } from "../locale.js";
import { REPLY_BUTTON_PREFIX } from "../prompts/registry.js";
import type { Choice, ReplyButtonsOutcome } from "./types.js";

export const REPLY_BUTTONS_CLOSED = `${REPLY_BUTTON_PREFIX}closed`;

/** Both chat adapters show the same final label, within Telegram's shorter display limit. */
export function replyButtonStatus(labels: readonly string[], outcome: ReplyButtonsOutcome, setId?: string): Choice {
  const label = "expired" in outcome ? t("reply_buttons.expired")
    : t("reply_buttons.chosen", labels[outcome.chosenIndex] ?? "?", outcome.by);
  const id = setId ? `${REPLY_BUTTONS_CLOSED}:${setId}` : REPLY_BUTTONS_CLOSED;
  if (label.length <= 64) return { id, label };
  const prefix = label.slice(0, 63).replace(/[\uD800-\uDBFF]$/, "");
  return { id, label: `${prefix}…` };
}
