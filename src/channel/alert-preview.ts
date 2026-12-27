import { t } from "../locale.js";

export const DISCORD_MAX_LENGTH = 2000;
export const TELEGRAM_MAX_LENGTH = 4096;

export function chatLimit(platform: string): number {
  return platform === "discord" ? DISCORD_MAX_LENGTH : platform === "telegram" ? TELEGRAM_MAX_LENGTH : Infinity;
}

// Match the full, unshortened option. A "No," prefix alone says nothing about the action.
export function isRefusalTitle(title: string): boolean {
  return /^(?:no|no, cancel|no, deny|no, deny access|no, exit|don't trust, exit|exit|keep v2|stay on v2, remind me later|cancel|deny|decline|reject|no, reject \(type to add feedback\)|no, and tell (?:Codex|Muse Code) what to do differently \(esc\)|abort the entire command \(esc\)|否|拒絕|取消)$/i.test(title.trim());
}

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
