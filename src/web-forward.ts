import { closeSync, createReadStream, createWriteStream } from "node:fs";
import { extname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { FORWARD_QUOTE_MAX, type ForwardedMessage } from "./forwarded-message.js";
import { t } from "./locale.js";
import type { WebChatForward, WebChatHistory, WebChatMessage } from "./web-chat-history.js";
import { createPartFile, storedExtension, type UploadEntry, type WebFileLedger } from "./web-upload.js";

/**
 * M-5992: a message forwarded from the web chat. The page names the message only (its chat and row); everything below is
 * read from this Fleet's own record. What the agent gets is src/forwarded-message.ts, as for a forward from Discord or
 * Telegram; this is what the chat keeps and shows.
 */
export interface ForwardSource { row: WebChatMessage; words: string; from: string; chat: string; ts: string; ref: NonNullable<WebChatForward["ref"]> }

/** The message to forward, in this window or the archive. Null: gone, or not an ordinary message (a status line, a secret request, a contact request). */
export function forwardSource(history: Pick<WebChatHistory, "find" | "around">, at: { instance: string; boot: string; id: number }, nameOf: (instance: string) => string): ForwardSource | null {
  const row = history.find(at.instance, at.boot, at.id)
    ?? history.around(at.instance, `${at.boot}-${at.id}`, 1)?.messages.find(m => m.boot === at.boot && m.id === at.id);
  if (!row || (row.role !== "user" && row.role !== "agent") || row.secretRequest || row.secretAsk || row.contactTicket) return null;
  // A forward of a forward is the first one: its words, its writer, its time.
  const was = row.forward;
  return { row, words: was ? row.text.slice(was.words) : row.click?.label ?? row.text, ref: was?.ref ?? { instance: at.instance, boot: at.boot, id: at.id },
    from: was ? was.from ?? "" : row.role === "agent" ? nameOf(at.instance) : row.sender, chat: was ? was.chat ?? "" : nameOf(at.instance), ts: was ? was.ts ?? "" : row.ts };
}

/** The words as they go on: at most what the quote shows. */
export const forwardedOf = (source: Pick<ForwardSource, "words" | "from" | "chat" | "ts">): ForwardedMessage => ({ text: source.words, ...(source.from ? { from: source.from } : {}), ...(source.chat ? { chat: source.chat } : {}),
  ...(Number.isFinite(Date.parse(source.ts)) ? { sentAt: new Date(source.ts) } : {}) });

/**
 * A message with a forward as the chat keeps it: the note, then whose words follow, then the words. Everything that reads
 * a message's text (search, pins, copies, a handover) so reads them for what they are; `forward` says where they begin.
 */
export function forwardRowText(note: string, message: ForwardedMessage): { text: string; at: number; words: number } {
  const head = note.trim() ? `${note.trimEnd()}\n\n` : "", label = message.from ? t("web.forwarded_from", message.from) : t("web.forwarded");
  const chars = [...message.text.trim()], words = chars.length > FORWARD_QUOTE_MAX ? `${chars.slice(0, FORWARD_QUOTE_MAX).join("")}…` : chars.join("");
  return words ? { text: `${head}${label}\n${words}`, at: head.length, words: head.length + label.length + 1 } : { text: head + label, at: head.length, words: head.length + label.length };
}

/** The same message for a Discord or Telegram topic: the note, and that something was forwarded; never the words (who reads there may not read here). */
export function forwardEchoText(note: string, from: string | undefined): string {
  return [...(note.trim() ? [note.trimEnd()] : []), from ? t("web.forward_echo_from", from) : t("web.forward_echo")].join("\n");
}

/**
 * Copies of the source's files in the other agent's inbox, as uploads waiting for this message. A file that is gone, or
 * too large for the limits now, is named in `gone`; the rest still go.
 */
export async function copyForwardFiles(files: WebFileLedger, source: WebChatMessage, target: string, inboxDir: string, limits: { maxFileBytes: number; maxTotalBytes: number }): Promise<{ entries: UploadEntry[]; gone: string[] }> {
  const entries: UploadEntry[] = [], gone: string[] = []; let total = 0;
  try {
    for (const file of source.attachments ?? []) {
      const opened = "id" in file ? files.open(file.id) : null;
      if (!opened || opened.file.size > limits.maxFileBytes || total + opened.file.size > limits.maxTotalBytes) { if (opened) closeSync(opened.fd); gone.push(file.name); continue; }
      let part: ReturnType<typeof createPartFile>;
      try { part = createPartFile(inboxDir); } catch (err) { closeSync(opened.fd); throw err; }   // no stream has it yet
      try { await pipeline(createReadStream("", { fd: opened.fd }), createWriteStream(part.path, { fd: part.fd })); }
      catch (err) { part.discard(); throw err; }
      total += opened.file.size;
      entries.push(files.storeUploadedFile({ instance: target, partPath: part.path, name: opened.file.name,
        type: { kind: opened.file.kind, mime: opened.file.mime, ext: extname(opened.file.realPath) || storedExtension(opened.file.name) } }));
    }
    return { entries, gone };
  } catch (err) { files.discardUnsent(entries); throw err; }
}

/** Where an agent's incoming files are kept. */
export const inboxOf = (home: string, instance: string): string => join(home, "workspaces", instance, "inbox");
