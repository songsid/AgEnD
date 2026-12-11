import { GrammyError } from "grammy";
import { DiscordAPIError } from "discord.js";

/** Telegram's explicit unchanged-content refusal confirms the requested edit is already present. */
export function isTelegramEditNotModified(err: unknown): boolean {
  return err instanceof GrammyError && err.error_code === 400
    && typeof err.description === "string"
    && /^Bad Request: message is not modified(?::|$)/.test(err.description);
}

/** A provider confirmed that the message or its destination is gone. */
export function isMessageEditTargetGone(err: unknown): boolean {
  if (err instanceof GrammyError) {
    return err.error_code === 400 && typeof err.description === "string"
      && /^Bad Request: (?:message to edit not found|chat not found|message thread not found|TOPIC_ID_INVALID)(?:$|[.:])/.test(err.description);
  }
  return err instanceof DiscordAPIError && err.status === 404 && (err.code === 10003 || err.code === 10008);
}

/** Provider evidence that an existing message/destination or its edit permission is unavailable.
 * Network uncertainty, invalid content, rate limits and server errors never authorize a replacement post. */
export function isMessageEditLoss(err: unknown): boolean {
  if (isMessageEditTargetGone(err)) return true;
  if (err instanceof GrammyError) {
    if (typeof err.description !== "string") return false;
    if (err.error_code === 403 && err.description.startsWith("Forbidden:")) return true;
    return err.error_code === 400 && /^Bad Request: not enough rights to (?:edit|send) (?:text )?messages(?:$|[.:])/.test(err.description);
  }
  return err instanceof DiscordAPIError
    && err.status === 403 && (err.code === 50001 || err.code === 50013);
}

/**
 * M-4120 (Prism #4769 r2): a strict reply (`SendOpts.replyStrict`) was refused over its reply reference (no history
 * access, a form error): nothing was sent, and it is not sent without the reply. A network error stays itself.
 */
export class StrictReplyRefusedError extends Error {
  readonly replyTo: string;
  constructor(replyTo: string, detail: string, what = "refused") {
    super(`reply to ${replyTo} ${what}: ${detail}`);
    this.name = "StrictReplyRefusedError";
    this.replyTo = replyTo;
  }
}
/**
 * M-4120: a strict reply was refused because the message it replies to is gone (deleted on the platform). Nothing was
 * sent. Only a definite refusal naming the missing message is this.
 */
export class ReplyTargetGoneError extends StrictReplyRefusedError {
  constructor(replyTo: string, detail: string) {
    super(replyTo, detail, "is gone");
    this.name = "ReplyTargetGoneError";
  }
}
