/**
 * M-5961: what AgEnD itself writes into a session it has just begun, each a paste of its own: the handover (S-1599) and a
 * restored snapshot. The words they end with stand here, with the check that knows them again in a conversation file.
 */
export const HANDOVER_END = "Do NOT reply to this message: wait for the next one.";
export const SNAPSHOT_END = "This is a background context restore — do NOT reply to or acknowledge this message. Simply resume normal operation when the next user or instance message arrives.";

/**
 * Whether a prompt is one of them and nothing more. Claude keeps a paste in `<pasted_content id="…">`, closed by the same id, and
 * can put a message that came meanwhile into the same prompt: whatever follows the last words is somebody's.
 */
export function isAgendOpening(prompt: string): boolean {
  const wrapper = /^\s*<pasted_content id="([0-9a-f]{1,16})">\s*/.exec(prompt);
  let text = prompt.slice(wrapper?.[0].length ?? 0).trim();
  if (wrapper) {
    const close = new RegExp(`\\s*</pasted_content(?: id="${wrapper[1]}")?>$`).exec(text);
    if (!close) return false;
    text = text.slice(0, close.index);
  }
  return text.startsWith("[system:handover]\n") && text.endsWith(HANDOVER_END) || text.startsWith("[system:session-snapshot]\n") && text.endsWith(SNAPSHOT_END);
}
