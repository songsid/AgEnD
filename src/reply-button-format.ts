/** Shared reply choice data, validation and formatting for Hub and Fleet. */
export const REPLY_BUTTONS_MAX = 10;
/** Discord's limit per label (the strictest of the three); counted in UTF-16 units, as Discord counts. */
export const REPLY_BUTTON_LABEL_MAX = 80;
export const REPLY_BUTTON_VALUE_MAX = 200;
export const REPLY_BUTTON_TTL_MS = 24 * 60 * 60 * 1000;

export interface ReplyButton { label: string; value: string }

/**
 * The reply's `buttons`, checked: null when there are none, `{ error }` when they cannot be sent as given.
 * Labels are plain text on every surface; a newline or control character is refused rather than rewritten.
 */
export function parseReplyButtons(raw: unknown, args: { text?: unknown; stickers?: unknown }): { buttons: ReplyButton[] } | { error: string } | null {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw)) return { error: "buttons must be a list of { label, value? }" };
  if (raw.length === 0) return null;
  if (raw.length > REPLY_BUTTONS_MAX) return { error: `at most ${REPLY_BUTTONS_MAX} buttons on one reply (${raw.length} given)` };
  if (typeof args.text !== "string" || !args.text.trim()) return { error: "buttons need text: they sit on the reply's message" };
  if (Array.isArray(args.stickers) && args.stickers.length) return { error: "buttons and stickers cannot go on one reply: send the stickers in another reply" };
  const out: ReplyButton[] = [];
  const seen = new Set<string>();
  for (const [i, b] of raw.entries()) {
    if (!b || typeof b !== "object" || Array.isArray(b)) return { error: `buttons[${i}] must be { label, value? }` };
    const { label, value } = b as Record<string, unknown>;
    if (typeof label !== "string" || !label.trim()) return { error: `buttons[${i}].label must be non-empty text` };
    if (label.length > REPLY_BUTTON_LABEL_MAX) return { error: `buttons[${i}].label is ${label.length} characters; at most ${REPLY_BUTTON_LABEL_MAX}` };
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(label)) return { error: `buttons[${i}].label must be one line of text` };
    if (value !== undefined && typeof value !== "string") return { error: `buttons[${i}].value must be text` };
    if (typeof value === "string" && value.length > REPLY_BUTTON_VALUE_MAX) return { error: `buttons[${i}].value is ${value.length} characters; at most ${REPLY_BUTTON_VALUE_MAX}` };
    const trimmed = label.trim();
    if (seen.has(trimmed)) return { error: `buttons[${i}].label "${trimmed}" is used twice` };
    seen.add(trimmed);
    out.push({ label: trimmed, value: typeof value === "string" && value !== "" ? value : trimmed });
  }
  return { buttons: out };
}

/** The message the agent receives for a click: an ordinary inbound line, marked as a button. */
export function replyButtonClickText(b: ReplyButton): string {
  return b.value === b.label ? `[button] ${b.label}` : `[button] ${b.label} (value: ${b.value})`;
}
