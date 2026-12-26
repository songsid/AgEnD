import { t } from "../locale.js";

export const DISCORD_MAX_LENGTH = 2000;
export const TELEGRAM_MAX_LENGTH = 4096;

/** A button prompt must fit one message. Keep both ends because a command
 * can start with a harmless-looking prefix and end with another action. */
export function alertPreview(text: string, limit: number, approval = false): string {
  if (text.length <= limit) return text;
  const gap = "\n" + t(approval ? "alert.approval_omitted" : "alert.middle_omitted") + "\n";
  const room = limit - gap.length;
  // Budget conservatively in UTF-16 units. Move the cuts
  // inward if either would leave half of a surrogate pair in the preview.
  const start = text.slice(0, Math.ceil(room / 2)).replace(/[\uD800-\uDBFF]$/, "");
  const end = text.slice(-Math.floor(room / 2)).replace(/^[\uDC00-\uDFFF]/, "");
  return start + gap + end;
}
