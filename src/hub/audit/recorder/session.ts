/** M-5864: the recorder's side of the conversation, without its process: open first, then one answer per message. */
import { RecorderAddresses } from "./addresses.js";
import { privateRecordFile } from "./private-file.js";
import { RECORDER_PROTOCOL, isId, isKeepDays, isRecorderFind, isWhole, type RecorderToHub } from "./protocol.js";
import { HubAuditRecord, RecorderSchemaError } from "./store.js";

export class RecorderSession {
  private record: HubAuditRecord | null = null;
  private home = "";
  constructor(private readonly now: () => number = Date.now) {}
  /** The answer to one message, or null when the conversation is over (not our protocol, or out of turn). */
  handle(message: unknown): RecorderToHub | null {
    const m = message as { t?: unknown; v?: unknown; home?: unknown; file?: unknown; n?: unknown; days?: unknown; whole?: unknown; addresses?: unknown; epoch?: unknown } | null;
    if (!m || typeof m !== "object") return null;
    if (m.t === "open") {
      if (this.record || m.v !== RECORDER_PROTOCOL || typeof m.home !== "string" || typeof m.file !== "string" || !(m.addresses === null || isId(m.addresses))) return null;
      let path: string;
      try { path = privateRecordFile(m.home, m.file); } catch { return { t: "failed", reason: "path" }; }
      try { this.record = new HubAuditRecord(path, this.now); this.home = m.home; this.keepAddresses(m.addresses); return this.record.ready(); }
      catch (error) { return { t: "failed", reason: error instanceof RecorderSchemaError ? "newer" : "storage" }; }
    }
    if (!this.record) return null;
    if (m.t === "batch") return this.record.accept(message);
    if (m.t === "beat" && Number.isSafeInteger(m.n) && (m.n as number) > 0 && isWhole(m.whole)) return this.record.beat(m.n as number, m.whole);
    if (m.t === "keep" && Number.isSafeInteger(m.n) && (m.n as number) > 0 && isKeepDays(m.days)) return this.record.keep(m.n as number, m.days);
    if (m.t === "addresses" && Number.isSafeInteger(m.n) && (m.n as number) > 0 && (m.epoch === null || isId(m.epoch))) { this.keepAddresses(m.epoch); return { t: "ack", n: m.n as number, out: this.record.leftOut }; }
    if (isRecorderFind(message)) return this.record.find(message);
    return null;
  }
  /** Another file, or none: the one before is closed, and the Hub deletes it. */
  private keepAddresses(epoch: string | null): void {
    const record = this.record!;
    if (record.addresses?.epoch === epoch) return;
    record.addresses?.empty();
    record.addresses = epoch === null ? null : new RecorderAddresses(this.home, epoch, () => record.newest(), this.now);
  }
  close(): void { this.record?.close(); this.record = null; }
}
