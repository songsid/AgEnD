import { replyPreviews, replyPreviewText } from "../reply-preview-spec.js";
import { basename, resolve, sep, join } from "node:path";
import { realpathSync, existsSync, readFileSync } from "node:fs";
import yaml from "js-yaml";
import type { ChannelAdapter } from "./types.js";
import type { PollRender } from "../reply-polls.js";
import { getAgendHome } from "../paths.js";
import { validateFleetConfig, validateClassicBotConfig } from "../config-validator.js";
import { readClassicRoomNames } from "../classic-channel-manager.js";
import { loadYamlKeepingIds } from "../yaml-id-safe.js";

const STATE_DIR = resolve(getAgendHome()) + sep;
const INBOX_SEG = sep + "inbox" + sep;

/** Block files inside the state dir (except inbox/) from being sent out. */
function assertSendable(filePath: string): void {
  let resolved: string;
  try {
    resolved = realpathSync(filePath);
  } catch {
    if (!existsSync(filePath)) return; // truly missing — let adapter handle
    throw new Error(`Blocked: cannot resolve path ${filePath}`);
  }
  if (resolved.startsWith(STATE_DIR) && !resolved.includes(INBOX_SEG)) {
    throw new Error(stateFileRefusal(filePath));
  }
}

/**
 * Why a file was refused, written for the agent that has to act on it.
 *
 * The rule itself stays as strict as it is: the state dir holds fleet config
 * and credentials, and nothing under it leaves except inbox/ downloads. What
 * changed is only the answer. "refusing to send state file <path>" told an
 * agent nothing it could do, and the common case is not a secret at all but
 * an artifact it built in its own workspace, which lives under the state dir
 * too (#884). So the refusal names the way out for that case — and says, in
 * the same breath, which files it is not for.
 */
function stateFileRefusal(filePath: string): string {
  return `Blocked: refusing to send ${filePath} — it is inside the AgEnD state directory `
    + `(${STATE_DIR}), which holds fleet config and credentials, so nothing under it is sent `
    + `except inbox/ downloads. If this is something you produced (a build artifact, a `
    + `screenshot, a report), copy it out first — e.g. \`cp '${filePath}' /tmp/\` — and attach `
    + `the copy under /tmp instead. Do not do this for config, credentials, or anything else `
    + `AgEnD keeps there.`;
}

/**
 * Route a channel tool call (reply, react, edit_message, download_attachment)
 * to the adapter. Returns true if handled, false if unknown tool.
 */
export function routeToolCall(
  adapter: ChannelAdapter,
  tool: string,
  args: Record<string, unknown>,
  threadId: string | undefined,
  respond: (result: unknown, error?: string) => void,
  /** #1266: a reply's buttons, prepared by the fleet (never read from the agent's arguments). */
  extra: { replyButtons?: Array<{ id: string; label: string }>; replyPoll?: PollRender;
    /** M-4302 P3: a secret ask's dashboard link button (the fleet's, like replyButtons). */
    urlButtons?: Array<{ label: string; url: string }>;
    prepareFiles?(paths: readonly string[]): Promise<import("../contact-auth-files.js").ContactFileLease | undefined>;
    /** Only an adapter send failure, never a validation or beforeSend refusal. */
    replySendFailed?(part: "message" | "file"): void;
    replyFinished?(): Promise<void>;
    downloadAttachment?(fileId: string): Promise<string>;
    /** Fleet-owned room boundary. Never read from the tool arguments. */
    exactChannel?: boolean;
    beforeSend?(): void;
  } = {},
): boolean {
  const chatId = args.chat_id as string ?? "";
  try { extra.beforeSend?.(); } catch (error) { respond(null, error instanceof Error ? error.message : "Room route changed"); return true; }

  switch (tool) {
    case "reply": {
      const previews = replyPreviews(args.previews);
      if (!previews) { respond(null, "reply: invalid previews; use relative paths and valid line ranges"); return true; }
      const text = replyPreviewText(String(args.text ?? ""), previews);
      const files = Array.isArray(args.files) ? args.files as string[] : [];
      if (files.length > 20) {
        respond(null, `reply: too many files (${files.length}); max 20 per message`);
        return true;
      }
      try {
        if (!extra.prepareFiles) for (const f of files) assertSendable(f);
      } catch (e: any) {
        respond(null, e.message);
        return true;
      }
      const replyThreadId = args.thread_id as string ?? threadId;
      // #1658: markdown reaches the adapter as markdown — Telegram converts it escape-first (its rich path is unchanged).
      const format = args.format === "markdown" ? "markdown" as const : undefined;
      // Stickers (#1226) go with the text, as the platform does it — and were checked by the fleet before this
      // call; an adapter that cannot send them says so rather than dropping them.
      const stickers = Array.isArray(args.stickers) ? (args.stickers as unknown[]).filter((x): x is string => typeof x === "string") : [];
      if (stickers.length && !adapter.sendStickers) {
        respond(null, "reply: this channel cannot send stickers");
        return true;
      }
      const sendOpts = { threadId: replyThreadId, replyTo: args.reply_to as string, format, ...(extra.replyButtons?.length ? { replyButtons: extra.replyButtons } : {}), ...(extra.replyPoll ? { replyPoll: extra.replyPoll } : {}), ...(extra.urlButtons?.length ? { urlButtons: extra.urlButtons } : {}) };
      void (async () => {
        const lease = extra.prepareFiles ? await extra.prepareFiles(files) : undefined;
        if (lease) args.files = lease.paths;
        const post = async <T>(send: () => Promise<T>, fileIndex?: number): Promise<T> => {
          extra.beforeSend?.();
          try { return await send(); }
          catch (error) {
            extra.replySendFailed?.(fileIndex === undefined ? "message" : "file");
            if (fileIndex === undefined) throw error;
            // The text and all earlier files are confirmed. Use the caller's names, never lease paths.
            const names = files.slice(fileIndex).map(path => JSON.stringify(basename(path)));
            const skipped = names.length > 1 ? ` Not attempted: ${names.slice(1).join(", ")}.` : "";
            const detail = error instanceof Error ? error.message : String(error);
            throw new Error(`Reply text delivered. File delivery failed for ${names[0]}.${skipped} Retry only missing files, do not resend the text. Details: ${detail}`);
          }
        };
        try {
        if (extra.prepareFiles) for (const f of lease?.paths ?? files) assertSendable(f);
        const sent = await post(() => stickers.length
          ? adapter.sendStickers!(chatId, stickers, { ...sendOpts, text })
          : adapter.sendText(chatId, text, sendOpts));
        // Text and attachments are separate platform messages, so `messageId`
        // — the text's — is not the one carrying the image. A caller that GETs
        // it to confirm delivery or to read the CDN url finds `attachments: []`
        // and cannot tell that from a dropped attachment. The ids already come
        // back from sendFile; they were being thrown away.
        const attachmentMessageIds: string[] = [];
        for (const [index, filePath] of (lease?.paths ?? files).entries()) {
          const file = await post(() => adapter.sendFile(chatId, filePath, { threadId: replyThreadId }), index);
          if (file?.messageId) attachmentMessageIds.push(file.messageId);
        }
        // Omitted entirely for a reply with no files, so the ordinary result
        // shape does not grow an empty array the model has to read past.
        respond(attachmentMessageIds.length ? { ...sent, attachment_message_ids: attachmentMessageIds } : sent);
        } finally {
          // A confirmed platform send never becomes a retryable error because secondary bookkeeping/cleanup failed.
          try { await extra.replyFinished?.(); } catch { /* the caller owns its bookkeeping log */ }
          try { await lease?.dispose(); } catch { /* an orphaned room snapshot is safer than a duplicate send */ }
        }
      })().catch(e => respond(null, e.message));
      return true;
    }
    case "react":
      // Pass threadId so Discord reacts in the topic thread (a message there
      // lives in the thread's own channel, not chatId). Telegram ignores it.
      adapter.react(chatId, args.message_id as string ?? "", args.emoji as string ?? "", args.thread_id as string ?? threadId)
        .then(() => respond("ok"))
        .catch(e => respond(null, e.message));
      return true;
    case "edit_message": {
      // #1651: "markdown" reaches the adapter as markdown — Telegram converts it escape-first, so a `<` or `&` in the
      // text is shown, not refused. Only pinned Discord edits need options for plain text.
      const format = args.format === "markdown" ? "markdown" as const : undefined;
      const messageId = args.message_id as string ?? "", text = args.text as string ?? "";
      const options = extra.exactChannel && adapter.type === "discord" ? { exactChannel: true, format } : format ? { format } : undefined;
      (options ? adapter.editMessage(chatId, messageId, text, threadId, options) : adapter.editMessage(chatId, messageId, text, threadId))
        .then(() => respond("ok"))
        .catch(e => respond(null, e.message));
      return true;
    }
    case "download_attachment":
      (extra.downloadAttachment ?? (id => adapter.downloadAttachment(id)))(args.file_id as string ?? "")
        .then(path => respond(path))
        .catch(e => respond(null, e.message));
      return true;
    case "validate_config": {
      // Stateless — reads the on-disk config; no adapter needed. Any instance
      // (incl. general) can call it to lint fleet.yaml + classicBot.yaml.
      const home = getAgendHome();
      const loadYaml = (p: string, fleet = false): unknown => {
        if (!existsSync(p)) return undefined;
        try { return fleet ? loadYamlKeepingIds(readFileSync(p, "utf-8")) : yaml.load(readFileSync(p, "utf-8")); }
        catch (e) { return { __parseError: (e as Error).message }; }
      };
      const fleetRaw = loadYaml(join(home, "fleet.yaml"), true);
      const classicRaw = loadYaml(join(home, "classicBot.yaml"));
      const fleet = (fleetRaw && typeof fleetRaw === "object" && "__parseError" in fleetRaw)
        ? { valid: false, errors: [{ path: "fleet.yaml", message: `YAML parse error: ${(fleetRaw as { __parseError: string }).__parseError}` }], warnings: [] }
        : validateFleetConfig(fleetRaw ?? {}, { rooms: readClassicRoomNames(home) });
      const classic = (classicRaw && typeof classicRaw === "object" && "__parseError" in classicRaw)
        ? { valid: false, errors: [{ path: "classicBot.yaml", message: `YAML parse error: ${(classicRaw as { __parseError: string }).__parseError}` }], warnings: [] }
        : validateClassicBotConfig(classicRaw);
      respond({ fleet, classic });
      return true;
    }
    default:
      return false;
  }
}
