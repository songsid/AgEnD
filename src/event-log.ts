import { escapeInboundField } from "./inbound-presentation.js";
import { measureSyncWork } from "./sync-work-attribution.js";
import Database from "better-sqlite3";

export interface EventRow {
  id: number;
  instance_name: string;
  event_type: string;
  payload: Record<string, unknown> | null;
  created_at: string;
}

interface EventRowRaw {
  id: number;
  instance_name: string;
  event_type: string;
  payload: string | null;
  created_at: string;
}

export interface QueryOpts {
  instance?: string;
  type?: string;
  since?: string;
  limit?: number;
}

export interface ActivityRow {
  id: number;
  timestamp: string;
  event: string;
  sender: string;
  receiver: string | null;
  summary: string;
  detail: string | null;
}

function safeParseJson(s: string): Record<string, unknown> | null {
  try { return JSON.parse(s) as Record<string, unknown>; } catch { return null; }
}

export class EventLog {
  private db: Database.Database;
  private insertStmt: Database.Statement;

  /** busyTimeoutMs: how long a locked file is waited for, from the first statement on (#1490). */
  constructor(dbPath: string, opts: { busyTimeoutMs?: number } = {}) {
    // The busy timeout is applied from the first statement on (and again by the pragma below, unchanged). A lock that
    // outlasts it surfaces as SQLITE_BUSY, which openEventLog reports instead of treating as corruption (#1490).
    this.db = new Database(dbPath, { timeout: opts.busyTimeoutMs ?? 5000 });
    this.db.pragma("journal_mode = WAL");
    // The fleet writes this file while `agend events` / `agend activity` read it
    // from a separate process. Without a busy timeout, either side raises
    // SQLITE_BUSY immediately instead of waiting for the other's write to finish.
    this.db.pragma(`busy_timeout = ${Math.max(0, Math.floor(opts.busyTimeoutMs ?? 5000))}`);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        instance_name TEXT NOT NULL,
        event_type TEXT NOT NULL,
        payload TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_events_instance ON events(instance_name, created_at);
      CREATE INDEX IF NOT EXISTS idx_events_type ON events(event_type, created_at);
    `);
    this.insertStmt = this.db.prepare("INSERT INTO events (instance_name, event_type, payload) VALUES (?, ?, ?)");

    // Reaction queue (#432 rework of #408/#413). A reaction is context, not a
    // message: it no longer triggers an agent turn. It waits here until the next
    // REAL message to the same instance, rides in as one compact context line,
    // and is then marked consumed. consumed_at stays (rather than DELETE) so a
    // delivery that fails after summarising does not lose the reactions — they
    // are only marked once the message actually went out.
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS reactions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        instance_name TEXT NOT NULL,
        message_id TEXT NOT NULL,
        username TEXT NOT NULL,
        emoji TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        consumed_at TEXT,
        is_bot INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_reactions_pending ON reactions(instance_name, consumed_at);
    `);

    // Pre-#5954 rows have no reactor type. Keep them at human priority.
    const hasBotFlag = () => this.db.prepare("SELECT 1 FROM pragma_table_info('reactions') WHERE name = 'is_bot'").get();
    if (!hasBotFlag()) {
      this.db.transaction(() => {
        // Another opener may have upgraded the table while we waited for the write lock.
        if (!hasBotFlag()) this.db.exec("ALTER TABLE reactions ADD COLUMN is_bot INTEGER NOT NULL DEFAULT 0");
      }).immediate();
    }

    // Activity log for visualization
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS activity (
        id        INTEGER PRIMARY KEY AUTOINCREMENT,
        timestamp TEXT NOT NULL DEFAULT (datetime('now')),
        event     TEXT NOT NULL,
        sender    TEXT NOT NULL,
        receiver  TEXT,
        summary   TEXT NOT NULL,
        detail    TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_activity_ts ON activity(timestamp);
    `);
  }

  insert(instance: string, type: string, payload?: Record<string, unknown>): void {
    measureSyncWork("eventLog.insert", () => this.insertStmt.run(instance, type, payload != null ? JSON.stringify(payload) : null));
  }

  query(opts: QueryOpts = {}): EventRow[] {
    return measureSyncWork("eventLog.query", () => this.querySync(opts));
  }
  private querySync(opts: QueryOpts): EventRow[] {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (opts.instance) {
      conditions.push("instance_name = ?");
      params.push(opts.instance);
    }
    if (opts.type) {
      conditions.push("event_type = ?");
      params.push(opts.type);
    }
    if (opts.since) {
      conditions.push("created_at >= ?");
      params.push(opts.since);
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const limit = opts.limit ?? 50;
    const sql = `SELECT * FROM events ${where} ORDER BY created_at DESC LIMIT ?`;
    params.push(limit);

    const rows = this.db.prepare(sql).all(...params) as EventRowRaw[];
    return rows.map((r) => ({
      ...r,
      payload: r.payload != null ? safeParseJson(r.payload) : null,
    }));
  }

  /**
   * #2499 review: the newest events of these types for one instance, in a total order — by row id (insertion order),
   * not by created_at, which is to the second: rows written in the same second never trade places at the cap.
   */
  latestOfTypes(instance: string, types: readonly string[], limit = 50): EventRow[] {
    if (!types.length) return [];
    return measureSyncWork("eventLog.latestOfTypes", () => {
      const rows = this.db.prepare(`SELECT * FROM events WHERE instance_name = ? AND event_type IN (${types.map(() => "?").join(", ")}) ORDER BY id DESC LIMIT ?`)
        .all(instance, ...types, limit) as EventRowRaw[];
      return rows.map((r) => ({ ...r, payload: r.payload != null ? safeParseJson(r.payload) : null }));
    });
  }

  // ── Activity Log ──────────────────────────────────────────────

  logActivity(event: string, sender: string, summary: string, receiver?: string, detail?: string): void {
    this.db.prepare(
      "INSERT INTO activity (event, sender, receiver, summary, detail) VALUES (?, ?, ?, ?, ?)"
    ).run(event, sender, receiver ?? null, summary, detail ?? null);
  }

  /**
   * Which tools each instance has called lately, from the activity log.
   *
   * `summary` is written as `tool(argument)`, so the name is everything up to
   * the first bracket. Only the outbound path writes these rows — the agent
   * endpoint and the typed IPC handlers do not — so this is a floor on what an
   * instance has used, never a complete account of it.
   */
  toolUseByInstance(sinceIso: string): Map<string, Map<string, number>> {
    const rows = this.db.prepare(
      "SELECT sender, summary FROM activity WHERE event = 'tool_call' AND timestamp >= ?",
    ).all(sinceIso) as Array<{ sender: string; summary: string }>;
    const out = new Map<string, Map<string, number>>();
    for (const row of rows) {
      const tool = /^([a-z_]+)/.exec(row.summary ?? "")?.[1];
      if (!tool || !row.sender) continue;
      const tools = out.get(row.sender) ?? new Map<string, number>();
      tools.set(tool, (tools.get(tool) ?? 0) + 1);
      out.set(row.sender, tools);
    }
    return out;
  }

  listActivity(opts?: { since?: string; limit?: number }): ActivityRow[] {
    let sql = "SELECT * FROM activity";
    const params: unknown[] = [];
    if (opts?.since) {
      sql += " WHERE timestamp >= ?";
      params.push(opts.since);
    }
    sql += " ORDER BY timestamp ASC";
    if (opts?.limit) { sql += " LIMIT ?"; params.push(opts.limit); }
    return this.db.prepare(sql).all(...params) as ActivityRow[];
  }

  prune(days: number): void {
    this.db
      .prepare("DELETE FROM events WHERE created_at < datetime('now', ?)")
      .run(`-${days} days`);
    this.db
      .prepare("DELETE FROM activity WHERE timestamp < datetime('now', ?)")
      .run(`-${days} days`);
    // Reactions have their own, shorter horizon: after REACTION_RETENTION_DAYS a
    // pending reaction is stale context nobody should be shown, consumed or not.
    this.db
      .prepare("DELETE FROM reactions WHERE created_at < datetime('now', ?)")
      .run(`-${EventLog.REACTION_RETENTION_DAYS} days`);
  }

  private static REACTION_RETENTION_DAYS = 7;

  static readonly REACTION_LINE_MAX = 512;

  /** Queue a reaction for the instance's next real message. */
  addReaction(instance: string, messageId: string, username: string, emoji: string, isBot = false): void {
    this.db
      .prepare("INSERT INTO reactions (instance_name, message_id, username, emoji, is_bot) VALUES (?, ?, ?, ?, ?)")
      .run(instance, messageId, username, emoji, Number(isBot));
  }

  /**
   * A withdrawn reaction is withdrawn context. Deleting the matching pending row
   * (newest first, one per removal) means an add-then-remove nets out to nothing,
   * instead of reporting a 👍 the user visibly took back. Already-consumed rows
   * are left alone — the agent has seen those; history does not un-happen.
   */
  removeReaction(instance: string, messageId: string, username: string, emoji: string): void {
    this.db
      .prepare(`DELETE FROM reactions WHERE id = (
        SELECT id FROM reactions
        WHERE instance_name = ? AND message_id = ? AND username = ? AND emoji = ? AND consumed_at IS NULL
        ORDER BY id DESC LIMIT 1
      )`)
      .run(instance, messageId, username, emoji);
  }

  /**
   * Pending reactions as compact context, grouped by the message they landed on:
   *
   *   msg 1000000000000000003: 👍×2 from user1, ❓ from user2 | msg 1000000…: 👍 from user1
   *
   * The message id is the point (#433): the agent's inbound blocks render each of
   * its own messages' ids, so carrying the id is what lets it tell WHICH of its
   * messages was reacted to. Within a message, duplicates of the same emoji from
   * the same user collapse to ×N (a re-added reaction is not new information).
   *
   * Returns null (not an empty string) when there is nothing pending, so callers
   * add zero context in the common case. `maxId` is what the caller hands back to
   * markReactionsConsumed — bounding by id keeps a reaction that arrives DURING
   * delivery pending for the next message instead of being silently eaten.
   */
  pendingReactions(instance: string): { summary: string; maxId: number } | null {
    const rows = this.db
      .prepare("SELECT id, message_id, username, emoji, is_bot FROM reactions WHERE instance_name = ? AND consumed_at IS NULL ORDER BY id")
      .all(instance) as Array<{ id: number; message_id: string; username: string; emoji: string; is_bot: number }>;
    if (rows.length === 0) return null;

    // Keep arrival order within each priority, including across a restart.
    const people = new Map<string, Map<string, number>>();
    const bots = new Map<string, Map<string, number>>();
    let remaining = 0;
    for (const row of rows) {
      const byMessage = row.is_bot ? bots : people;
      const counts = byMessage.get(row.message_id) ?? new Map<string, number>();
      const key = `${row.emoji}\u0000${row.username}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
      byMessage.set(row.message_id, counts);
      if (row.message_id !== EventLog.OFFICE_MESSAGE) remaining++;
    }

    // Reserve the Office tail before fitting other reactions.
    const office = people.get(EventLog.OFFICE_MESSAGE);
    people.delete(EventLog.OFFICE_MESSAGE);
    let officeLine = "";
    if (office) {
      const verb: Record<string, string> = { pat: "patted your head", feed: "gave you a snack" };
      const parts: string[] = [];
      for (const [key, count] of office) {
        const [kind, username] = key.split("\u0000");
        if (!verb[kind!]) continue;
        parts.push(`${username} ${verb[kind!]}${count > 1 ? ` ×${Math.min(count, EventLog.OFFICE_TELL_CAP)}` : ""}`);
      }
      if (parts.length) {
        const line = `[Office] ${parts.join(", ")}`, chars = [...line];
        // Leave room for a count even when control characters expand on escaping.
        let end = Math.min(chars.length, EventLog.OFFICE_LINE_MAX);
        while (escapeInboundField(chars.slice(0, end).join("")).length > 2 * EventLog.OFFICE_LINE_MAX) end--;
        officeLine = end < chars.length ? chars.slice(0, end - 1).join("") + "…" : line;
      }
    }
    // Budget the escaped presentation too, but return raw fields for the
    // renderer to escape once. Count omitted rows, including collapsed repeats.
    let budget = EventLog.REACTION_LINE_MAX - "[Recent reactions: ]".length;
    if (officeLine) budget -= escapeInboundField(" | " + officeLine).length;
    let summary = "";
    for (const byMessage of [people, bots]) {
      for (const [messageId, counts] of byMessage) {
        let first = true;
        for (const [key, count] of counts) {
          const [emoji, username] = key.split("\u0000");
          const part = `${emoji}${count > 1 ? `×${count}` : ""} from ${username}`;
          const prefix = first ? `${summary ? " | " : ""}msg ${messageId}: ` : ", ";
          const cost = escapeInboundField(prefix + part).length;
          const omitted = remaining - count;
          if (cost + (omitted ? escapeInboundField(` | ${omitted} more`).length : 0) > budget) continue;
          summary += prefix + part;
          budget -= cost;
          first = false;
          remaining = omitted;
        }
      }
    }
    summary = [summary, remaining ? `${remaining} more` : "", officeLine].filter(Boolean).join(" | ");
    if (!summary) return null;
    return { summary, maxId: rows[rows.length - 1].id };
  }

  /**
   * M-3293 (#4119): a pat or a feed in the Office, for the instance's next real message — only when the person turned
   * "Tell" on for it (the page asks; never otherwise). Rides the reactions queue as message "office": never a turn,
   * never a wake. At most OFFICE_TELL_CAP pending a person and kind (more are taken and not stored: "×N" is capped
   * there), so a page tapping in a loop never grows the queue. Returns whether it was stored.
   */
  addOfficeReaction(instance: string, username: string, kind: "pat" | "feed"): boolean {
    const name = [...username.trim()].slice(0, EventLog.OFFICE_NAME_MAX).join("") || "someone";
    const n = (this.db.prepare("SELECT COUNT(*) AS n FROM reactions WHERE instance_name = ? AND message_id = ? AND username = ? AND emoji = ? AND consumed_at IS NULL")
      .get(instance, EventLog.OFFICE_MESSAGE, name, kind) as { n: number }).n;
    if (n >= EventLog.OFFICE_TELL_CAP) return false;
    this.addReaction(instance, EventLog.OFFICE_MESSAGE, name, kind);
    return true;
  }
  static readonly OFFICE_MESSAGE = "office";
  static readonly OFFICE_TELL_CAP = 20;
  static readonly OFFICE_NAME_MAX = 40;
  /** M-3293: the Office's part of the reactions line at most this long (characters; cut with "…"). */
  static readonly OFFICE_LINE_MAX = 200;

  /** Mark reactions up to `maxId` as shown. Call only after the delivery succeeded. */
  markReactionsConsumed(instance: string, maxId: number): void {
    this.db
      .prepare("UPDATE reactions SET consumed_at = datetime('now') WHERE instance_name = ? AND id <= ? AND consumed_at IS NULL")
      .run(instance, maxId);
  }

  close(): void {
    this.db.close();
  }
}
