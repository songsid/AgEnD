import Database from "better-sqlite3";
import { lstatSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { LocalQueuedHandoff } from "./queued-handoffs.js";
import type { TranscriptLook } from "./transcript-delta-reader.js";

export const openCodeSession = /^ses_[A-Za-z0-9]{26}$/;
const databasePath = () => join(process.env.XDG_DATA_HOME?.trim() || join(homedir(), ".local", "share"), "opencode", "opencode.db");

// OpenCode 2 appends each user message separately, even when the model sees
// multiple messages in one request. An inbox row is never proof of receipt.
export function openCodeCheckpoint(sessionId: string) {
  if (!openCodeSession.test(sessionId)) return null;
  const path = databasePath();
  let db: Database.Database | undefined;
  try {
    const st = lstatSync(path);
    const { dev, ino } = st;
    if (!st.isFile()) return null;
    db = new Database(path, { readonly: true, fileMustExist: true, timeout: 0 });
    const row = db.prepare("SELECT seq FROM session_message WHERE session_id=? ORDER BY seq DESC LIMIT 1")
      .get(sessionId) as { seq: number } | undefined;
    const now = lstatSync(path);
    if (!row || !Number.isSafeInteger(row.seq) || row.seq < 0 || now.dev !== dev || now.ino !== ino) return null;
    return { path, offset: row.seq, queueSource: { sessionId, dev, ino } };
  } catch { return null; } finally { db?.close(); }
}

export function openCodeReader(entry: LocalQueuedHandoff) {
  const { path, wire, marker, queueSource: source } = entry;
  let position = entry.offset;
  const sameFile = () => {
    if (!source || path !== databasePath()) return false;
    const st = lstatSync(path);
    return st.isFile() && st.dev === source.dev && st.ino === source.ino;
  };
  return {
    get readPosition() { return position; },
    async look(mode?: "peek"): Promise<TranscriptLook> {
      let db: Database.Database | undefined;
      try {
        if (!source || !openCodeSession.test(source.sessionId) || !marker || !wire?.startsWith(marker + "\n") || !sameFile()) return "unavailable";
        db = new Database(path, { readonly: true, fileMustExist: true, timeout: 0 });
        const rows = db.prepare(`SELECT seq, CASE WHEN type='user' THEN json_extract(data,'$.text') END AS text
          FROM session_message WHERE session_id=? AND seq>? ORDER BY seq LIMIT 128`)
          .all(source.sessionId, position) as { seq: number; text: unknown }[];
        if (!sameFile()) return "unavailable";
        for (const row of rows) {
          if (row.text === wire) return "user";
          if (!mode) position = row.seq;
        }
        return "no-match";
      } catch (err) {
        return (err as { code?: string }).code === "SQLITE_BUSY" ? "pending" : "unavailable";
      } finally { db?.close(); }
    },
  };
}
