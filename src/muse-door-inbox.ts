/**
 * #5369. A Fleet-owned notification log. Only the authenticated door supplies
 * token ids, current agent membership and trusted history rows. No transport,
 * token verifiers, reply contents or caller-supplied event payloads here.
 */
import { randomUUID } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { WebChatMessage } from "./web-chat-history.js";

export const INBOX_RETAIN = 1000;
export const INBOX_TTL = 7 * 24 * 60 * 60 * 1000;
export const INBOX_PAGE = 32;
const MAX_AGENTS = 64;
const MAX_FEEDS = 256;
const invalid = () => new Error("invalid-subscription");
const unavailable = () => new Error("inbox-unavailable");

interface Feed { token: string; epoch: string; agents: string; high: number }
export interface InboxPosition { epoch: string; after: number }
export interface ReplyNotice { seq: number; agent: string; kind: "reply" }
export type InboxPage =
  | { type: "gap"; epoch: string; oldest: number; high: number }
  | { type: "page"; epoch: string; oldest: number; high: number; events: ReplyNotice[] };

function checkId(id: string) {
  if (typeof id !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)) throw invalid();
}

function open(home: string) {
  const dir = join(home, "assistant-inbox");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const parent = lstatSync(dir);
  if (!parent.isDirectory() || parent.uid !== process.getuid?.() || (parent.mode & 0o077)) throw unavailable();
  const path = join(dir, "events.sqlite");
  try { closeSync(openSync(path, "wx", 0o600)); }
  catch (err) { if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw unavailable(); }
  const st = lstatSync(path);
  if (!st.isFile() || st.nlink !== 1 || st.uid !== parent.uid || (st.mode & 0o077)) throw unavailable();
  const sqlite = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite") | undefined;
  if (!sqlite) throw unavailable();
  const db = new sqlite.DatabaseSync(path);
  try {
    db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS feed (
        token TEXT PRIMARY KEY, epoch TEXT UNIQUE NOT NULL, agents TEXT NOT NULL,
        high INTEGER NOT NULL DEFAULT 0 CHECK(high BETWEEN 0 AND 9007199254740991)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS notice (
        token TEXT NOT NULL REFERENCES feed(token) ON DELETE CASCADE,
        seq INTEGER NOT NULL, agent TEXT NOT NULL, source TEXT NOT NULL, recorded INTEGER NOT NULL,
        PRIMARY KEY(token,seq), UNIQUE(token,source)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS expiry ON notice(token,recorded);
    `);
    return db;
  } catch (err) { db.close(); throw err; }
}

export class MuseDoorInbox {
  private readonly db: DatabaseSync;
  constructor(home: string, private readonly now: () => number = Date.now) { this.db = open(home); }
  close() { this.db.close(); }

  private transaction<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (err) {
      try { this.db.exec("ROLLBACK"); } catch { /* SQLite may already have rolled back on I/O failure. */ }
      throw err;
    }
  }

  private feed(token: string): Feed | undefined {
    checkId(token);
    return this.db.prepare("SELECT * FROM feed WHERE token=?").get(token) as unknown as Feed | undefined;
  }

  /** Reconnecting with the same selection preserves the log. Changing it starts empty. */
  select(token: string, names: readonly string[], owned: ReadonlySet<string>): InboxPosition {
    checkId(token);
    if (!Array.isArray(names) || !names.length || names.length > MAX_AGENTS || new Set(names).size !== names.length
      || names.some(name => typeof name !== "string" || !name.length || name.length > 128 || !owned.has(name))) throw invalid();
    const agents = JSON.stringify([...names].sort());
    return this.transaction(() => {
      const old = this.feed(token);
      if (old?.agents === agents) return { epoch: old.epoch, after: old.high };
      if (!old && Number(this.db.prepare("SELECT COUNT(*) AS n FROM feed").get()!.n) >= MAX_FEEDS) throw unavailable();
      const epoch = randomUUID();
      if (old) this.forget(token);
      this.db.prepare("INSERT INTO feed(token,epoch,agents) VALUES(?,?,?)").run(token, epoch, agents);
      return { epoch, after: 0 };
    });
  }

  forget(token: string) {
    checkId(token);
    this.db.prepare("DELETE FROM feed WHERE token=?").run(token);
  }

  /** Remove a whole feed on any loss of authority, including removal of one agent.
   * A later re-enrollment must not recover its previous rows. */
  prune(liveTokens: ReadonlySet<string>, owned: ReadonlySet<string>) {
    this.transaction(() => {
      for (const row of this.db.prepare("SELECT token,agents FROM feed").all()) {
        const token = String(row.token);
        if (!liveTokens.has(token) || !this.names(String(row.agents)).every(a => owned.has(a))) this.forget(token);
        else this.trim(token);
      }
    });
  }

  private names(json: string): string[] {
    const names = JSON.parse(json);
    if (!Array.isArray(names) || !names.length || names.length > MAX_AGENTS || !names.every(a => typeof a === "string")) throw unavailable();
    return names;
  }

  // Trim a prefix even if the wall clock stepped backwards. Never make a hole.
  private trim(token: string) {
    this.db.prepare(`DELETE FROM notice WHERE token=? AND seq <= max(
      (SELECT high FROM feed WHERE token=?) - ?,
      COALESCE((SELECT max(seq) FROM notice WHERE token=? AND recorded<=?),0))`)
      .run(token, token, INBOX_RETAIN, token, this.now() - INBOX_TTL);
  }

  /** Call only for local Fleet history. Publish wake hints only after this transaction returns. */
  record(sourceKind: "fleet" | "hub" | "test-room" | "cross-instance", row: WebChatMessage, owned: ReadonlySet<string>,
    queued?: (epoch: string, seq: number) => void): string[] {
    if (sourceKind !== "fleet" || row.role !== "agent" || !owned.has(row.instance) || row.crossInstance || row.from || row.character
      || row.contactTicket || row.requestProvenance || row.subTopic || row.secretRequest || row.compaction) return [];
    if (!/^[a-f0-9]{12}$/.test(row.boot) || !Number.isSafeInteger(row.id) || row.id < 1) throw invalid();
    const source = row.boot + "-" + row.id;
    const added = this.transaction(() => {
      const changed: { token: string; epoch: string; seq: number }[] = [];
      for (const feed of this.db.prepare("SELECT token,epoch,agents,high FROM feed").all()) {
        const token = String(feed.token);
        const names = this.names(String(feed.agents));
        if (!names.includes(row.instance) || !names.every(a => owned.has(a))) continue;
        const written = this.db.prepare(`INSERT INTO notice(token,seq,agent,source,recorded)
          VALUES(?,?,?,?,?) ON CONFLICT(token,source) DO NOTHING`)
          .run(token, Number(feed.high) + 1, row.instance, source, this.now());
        if (!written.changes) continue;
        this.db.prepare("UPDATE feed SET high=high+1 WHERE token=?").run(token);
        this.trim(token);
        changed.push({ token, epoch: String(feed.epoch), seq: Number(feed.high) + 1 });
      }
      return changed;
    });
    for (const item of added) queued?.(item.epoch, item.seq);
    return added.map(item => item.token);
  }

  /** No server-side read advances a cursor. Consumers resume from their own durable checkpoint. */
  replay(token: string, position: InboxPosition, owned: ReadonlySet<string>): InboxPage {
    checkId(position.epoch);
    if (!Number.isSafeInteger(position.after) || position.after < 0) throw invalid();
    return this.transaction(() => {
      const feed = this.feed(token);
      if (!feed) throw invalid();
      const names = this.names(feed.agents);
      if (!names.every(a => owned.has(a))) throw invalid();
      this.trim(token);
      const { epoch, high } = feed;
      const oldest = Number(this.db.prepare("SELECT min(seq) AS n FROM notice WHERE token=?").get(token)!.n ?? high + 1);
      if (epoch !== position.epoch || position.after < oldest - 1 || position.after > high)
        return { type: "gap", epoch, oldest, high };
      const rows = this.db.prepare("SELECT seq,agent FROM notice WHERE token=? AND seq>? ORDER BY seq LIMIT ?")
        .all(token, position.after, INBOX_PAGE);
      if (rows.length !== Math.min(high - position.after, INBOX_PAGE)) throw unavailable();
      const events = rows.map((row, i): ReplyNotice => {
        if (row.seq !== position.after + i + 1 || typeof row.agent !== "string" || !names.includes(row.agent)) throw unavailable();
        return { seq: row.seq, agent: row.agent, kind: "reply" };
      });
      return { type: "page", epoch, oldest, high, events };
    });
  }
}
