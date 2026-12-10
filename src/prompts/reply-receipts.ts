import { readFileSync } from "node:fs";
import { z } from "zod";
import { writeFileAtomic } from "../backend/kiro-engine-ledger.js";

const address = z.string().min(1).max(128);
const receiptSchema = z.object({
  world: address,
  platform: address,
  chatId: address,
  threadId: address.optional(),
  messageId: address,
  userId: address,
  code: z.string().min(1).max(32),
  until: z.number().int().nonnegative(),
}).strict();

type Receipt = z.infer<typeof receiptSchema>;
const MAX_RECEIPTS = 512;
const RETAIN_MS = 7 * 24 * 60 * 60_000;

/** A receipt only recognizes a late reply. It can never reopen or authorize an action after restart. */
export class PromptReplyReceipts {
  private entries: Receipt[];

  constructor(private readonly path: string, private readonly now: () => number) {
    try {
      this.entries = receiptSchema.array().max(MAX_RECEIPTS).parse(JSON.parse(readFileSync(path, "utf8")));
    } catch {
      this.entries = [];
    }
  }

  remember(address: Omit<Receipt, "until">): void {
    const now = this.now();
    const receipt = receiptSchema.parse({ ...address, until: now + RETAIN_MS });
    const entries = this.entries.filter(entry => entry.until > now && !this.sameMessage(entry, receipt));
    const next = [...entries, receipt].slice(-MAX_RECEIPTS);
    // The in-memory receipt still recognizes the reply if this write fails.
    this.entries = next;
    writeFileAtomic(this.path, JSON.stringify(next) + "\n");
  }

  get(address: Pick<Receipt, "platform" | "chatId" | "threadId" | "messageId">): Receipt | undefined {
    const now = this.now();
    return this.entries.find(entry => entry.until > now && this.sameMessage(entry, address));
  }

  private sameMessage(entry: Receipt, address: Pick<Receipt, "platform" | "chatId" | "threadId" | "messageId">): boolean {
    return entry.platform === address.platform && entry.chatId === address.chatId
      && entry.threadId === address.threadId && entry.messageId === address.messageId;
  }
}
