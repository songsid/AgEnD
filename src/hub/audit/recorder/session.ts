/** M-5864: the recorder's side of the conversation, without its process: open first, then one answer per message. */
import { closeSync, openSync } from "node:fs";
import { dirname, join } from "node:path";
import { ensurePrivateDirectory, privatePath } from "../../private-files.js";
import { RECORDER_PROTOCOL, isKeepDays, isRecorderFind, isWhole, type RecorderToHub } from "./protocol.js";
import { HubAuditRecord, RecorderSchemaError } from "./store.js";

/** The record's file, owner-only from its first byte, in a private folder of the Hub's. */
export function privateRecordFile(home: string, file: string): string {
  ensurePrivateDirectory(home, dirname(file).replaceAll("\\", "/"));
  try { closeSync(openSync(join(home, file), "wx", 0o600)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  return privatePath(home, file);
}

export class RecorderSession {
  private record: HubAuditRecord | null = null;
  constructor(private readonly now: () => number = Date.now) {}
  /** The answer to one message, or null when the conversation is over (not our protocol, or out of turn). */
  handle(message: unknown): RecorderToHub | null {
    const m = message as { t?: unknown; v?: unknown; home?: unknown; file?: unknown; n?: unknown; days?: unknown; whole?: unknown } | null;
    if (!m || typeof m !== "object") return null;
    if (m.t === "open") {
      if (this.record || m.v !== RECORDER_PROTOCOL || typeof m.home !== "string" || typeof m.file !== "string") return null;
      let path: string;
      try { path = privateRecordFile(m.home, m.file); } catch { return { t: "failed", reason: "path" }; }
      try { this.record = new HubAuditRecord(path, this.now); return this.record.ready(); }
      catch (error) { return { t: "failed", reason: error instanceof RecorderSchemaError ? "newer" : "storage" }; }
    }
    if (!this.record) return null;
    if (m.t === "batch") return this.record.accept(message);
    if (m.t === "beat" && Number.isSafeInteger(m.n) && (m.n as number) > 0 && isWhole(m.whole)) return this.record.beat(m.n as number, m.whole);
    if (m.t === "keep" && Number.isSafeInteger(m.n) && (m.n as number) > 0 && isKeepDays(m.days)) return this.record.keep(m.n as number, m.days);
    if (isRecorderFind(message)) return this.record.find(message);
    return null;
  }
  close(): void { this.record?.close(); this.record = null; }
}
