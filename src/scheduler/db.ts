import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import type { Schedule, ScheduleRetry, ScheduleRun, CreateScheduleParams, UpdateScheduleParams, Decision, CreateDecisionParams, UpdateDecisionParams, Task, TaskCompact, ListTasksOpts, CreateTaskParams, UpdateTaskParams } from "./types.js";
import { cardCode, TaskBoard, type Actor } from "./task-board.js";
import { LivenessLedger } from "./task-liveness.js";
import { TaskFileStore } from "./task-files.js";

/**
 * The project_root a team decision is stored under (#3421 review): never a working directory — a NUL is in no path —
 * and not empty, so versions without team scope, which match project_root against their own directory, never show it.
 */
export const TEAM_ROW_ROOT = "\u0000team";

export type AdvancedTipUnlockResult = "unlocked" | "already-unlocked";

export class SchedulerDb {
  private db: Database.Database;
  /** The task board on the `tasks` table: its rules, comments and history (task-board.ts). */
  readonly board: TaskBoard;
  /** #3647: the dispatcher-liveness episodes (whose assignee stopped, who was told). */
  readonly liveness: LivenessLedger;
  readonly requestLiveness: LivenessLedger;

  constructor(dbPath: string) {
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    // Wait for a concurrent writer instead of failing the call outright: the CLI
    // and the fleet both open this file.
    this.db.pragma("busy_timeout = 5000");
    this.db.pragma("foreign_keys = ON");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schedules (
        id              TEXT PRIMARY KEY,
        cron            TEXT,
        at              TEXT,
        message         TEXT NOT NULL,
        source          TEXT NOT NULL,
        target          TEXT NOT NULL,
        reply_chat_id   TEXT NOT NULL,
        reply_thread_id TEXT,
        reply_adapter_id TEXT,
        label           TEXT,
        enabled         INTEGER DEFAULT 1,
        timezone        TEXT DEFAULT 'Asia/Taipei',
        created_at      TEXT NOT NULL,
        last_triggered_at TEXT,
        last_status     TEXT
      );
      CREATE TABLE IF NOT EXISTS schedule_runs (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        schedule_id TEXT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
        triggered_at TEXT NOT NULL DEFAULT (datetime('now')),
        status      TEXT NOT NULL,
        detail      TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_schedule_runs_schedule_id ON schedule_runs(schedule_id);
      CREATE TABLE IF NOT EXISTS decisions (
        id            TEXT PRIMARY KEY,
        project_root  TEXT NOT NULL,
        scope         TEXT NOT NULL DEFAULT 'project',
        team          TEXT,
        title         TEXT NOT NULL,
        content       TEXT NOT NULL,
        tags          TEXT,
        status        TEXT NOT NULL DEFAULT 'active',
        superseded_by TEXT,
        created_by    TEXT NOT NULL,
        created_at    TEXT NOT NULL,
        expires_at    TEXT,
        updated_at    TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_decisions_project ON decisions(project_root);
      CREATE INDEX IF NOT EXISTS idx_decisions_status ON decisions(status);
      CREATE TABLE IF NOT EXISTS tips_dismissed (
        user_id      TEXT NOT NULL,
        tip_id       TEXT NOT NULL,
        dismissed_at TEXT NOT NULL,
        PRIMARY KEY (user_id, tip_id)
      );
      CREATE INDEX IF NOT EXISTS idx_tips_dismissed_tip_id ON tips_dismissed(tip_id);
      CREATE TABLE IF NOT EXISTS tips_advanced_unlocked (
        fleet_scope TEXT PRIMARY KEY,
        unlocked_at TEXT NOT NULL,
        unlocked_by TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS tips_advanced_unlock_receipts (
        execution_key TEXT PRIMARY KEY,
        result TEXT NOT NULL CHECK(result IN ('unlocked', 'already-unlocked'))
      );
      CREATE TABLE IF NOT EXISTS tips_feedback (
        tip_id       TEXT NOT NULL,
        user_id      TEXT NOT NULL,
        feedback_type TEXT NOT NULL,
        timestamp    TEXT NOT NULL,
        PRIMARY KEY (tip_id, user_id, feedback_type)
      );
      CREATE INDEX IF NOT EXISTS idx_tips_feedback_type_tip
        ON tips_feedback(feedback_type, tip_id);
    `);

    this.migrateScheduleTimingColumns();

    // Migration: add silent column to existing schedules tables
    {
      const scheduleCols = this.db.prepare("PRAGMA table_info(schedules)").all() as { name: string }[];
      if (scheduleCols.length > 0 && !scheduleCols.some(c => c.name === "silent")) {
        this.db.exec("ALTER TABLE schedules ADD COLUMN silent INTEGER DEFAULT 0");
      }
    }

    // Migration: preserve the adapter/world that owned a schedule's reply chat.
    // Existing rows intentionally remain NULL and use the legacy resolver.
    {
      const scheduleCols = this.db.prepare("PRAGMA table_info(schedules)").all() as { name: string }[];
      if (scheduleCols.length > 0 && !scheduleCols.some(c => c.name === "reply_adapter_id")) {
        this.db.exec("ALTER TABLE schedules ADD COLUMN reply_adapter_id TEXT");
      }
    }

    // #1426: the pending retry of a rate-limit-deferred occurrence, at most one per schedule. Created after the
    // schedules migrations above (the timing migration rebuilds that table).
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schedule_retries (
        schedule_id    TEXT PRIMARY KEY REFERENCES schedules(id) ON DELETE CASCADE,
        run_id         TEXT NOT NULL,
        deferred_at_ms INTEGER NOT NULL,
        deferred_pct   REAL NOT NULL,
        resets_at_ms   INTEGER,
        due_at_ms      INTEGER NOT NULL,
        deadline_ms    INTEGER NOT NULL,
        deadline_kind  TEXT NOT NULL
      );
    `);

    // Migration: add scope column to existing decisions tables that lack it
    const cols = this.db.prepare("PRAGMA table_info(decisions)").all() as { name: string }[];
    if (cols.length > 0 && !cols.some(c => c.name === "scope")) {
      this.db.exec("ALTER TABLE decisions ADD COLUMN scope TEXT NOT NULL DEFAULT 'project'");
    }
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_decisions_scope ON decisions(scope)");
    // Migration: team-scoped decisions. A team row is stored under TEAM_ROW_ROOT, a project_root no working directory
    // can equal (a NUL is in no path, and it is not empty), so older versions never show it: their list reads project
    // rows of their exact directory or fleet rows, and their Active Decisions selector takes any scope only for
    // project_root === its working directory, then only fleet rows — a rollback hides team decisions rather than
    // handing them to a non-member (#3421 review). Read back, a team row's project_root is "".
    const decisionCols = this.db.prepare("PRAGMA table_info(decisions)").all() as { name: string }[];
    if (decisionCols.length > 0 && !decisionCols.some(c => c.name === "team")) {
      this.db.exec("ALTER TABLE decisions ADD COLUMN team TEXT");
    }

    // Tasks table
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS tasks (
        id          TEXT PRIMARY KEY,
        title       TEXT NOT NULL,
        description TEXT,
        status      TEXT NOT NULL DEFAULT 'open',
        priority    TEXT NOT NULL DEFAULT 'normal',
        assignee    TEXT,
        created_by  TEXT NOT NULL,
        depends_on  TEXT,
        result      TEXT,
        created_at  TEXT NOT NULL,
        updated_at  TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
      CREATE INDEX IF NOT EXISTS idx_tasks_assignee ON tasks(assignee);
    `);
    this.board = new TaskBoard(this.db);
    this.liveness = new LivenessLedger(this.db);
    this.requestLiveness = new LivenessLedger(this.db, "request");
    this.board.migrate();
    // files on cards live beside the database (`task-files/`); a database with no place on disk takes none.
    if (dbPath && dbPath !== ":memory:") this.board.setFiles(new TaskFileStore(join(dirname(dbPath), "task-files")));
    // #2293: each committed board write, as the tasks it touched (the search index keeps a doc per task).
    this.board.onChange(({ ids }) => {
      if (!this.onTaskChange) return;
      for (const id of ids) {
        const card = this.board.findCard(id);
        const task = card ? this.getTask(card.uuid) : null;
        if (task) this.changed(task);
      }
    });
  }

  /**
   * v2.1 migration: legacy databases have `cron TEXT NOT NULL`, which cannot
   * represent one-shot schedules. SQLite cannot drop a NOT NULL constraint in
   * place, so rebuild only the parent table while foreign-key enforcement is
   * temporarily disabled. `schedule_runs` keeps referencing the final
   * `schedules` table and all existing rows are preserved.
   */
  private migrateScheduleTimingColumns(): void {
    const columns = this.db.prepare("PRAGMA table_info(schedules)").all() as Array<{
      name: string;
      notnull: number;
    }>;
    const cron = columns.find(column => column.name === "cron");
    const hasAt = columns.some(column => column.name === "at");
    const hasReplyAdapterId = columns.some(column => column.name === "reply_adapter_id");

    if (cron?.notnull !== 1) {
      if (!hasAt) this.db.exec("ALTER TABLE schedules ADD COLUMN at TEXT");
      return;
    }

    this.db.pragma("foreign_keys = OFF");
    try {
      this.db.transaction(() => {
        this.db.exec(`
          DROP TABLE IF EXISTS schedules_timing_migration;
          CREATE TABLE schedules_timing_migration (
            id                TEXT PRIMARY KEY,
            cron              TEXT,
            at                TEXT,
            message           TEXT NOT NULL,
            source            TEXT NOT NULL,
            target            TEXT NOT NULL,
            reply_chat_id     TEXT NOT NULL,
            reply_thread_id   TEXT,
            reply_adapter_id  TEXT,
            label             TEXT,
            enabled           INTEGER DEFAULT 1,
            timezone          TEXT DEFAULT 'Asia/Taipei',
            created_at        TEXT NOT NULL,
            last_triggered_at TEXT,
            last_status       TEXT
          );
          INSERT INTO schedules_timing_migration
            (id, cron, at, message, source, target, reply_chat_id, reply_thread_id, reply_adapter_id,
             label, enabled, timezone, created_at, last_triggered_at, last_status)
          SELECT
            id, cron, ${hasAt ? "at" : "NULL"}, message, source, target, reply_chat_id,
            reply_thread_id, ${hasReplyAdapterId ? "reply_adapter_id" : "NULL"}, label, enabled, timezone, created_at,
            last_triggered_at, last_status
          FROM schedules;
          DROP TABLE schedules;
          ALTER TABLE schedules_timing_migration RENAME TO schedules;
        `);
      })();
    } finally {
      this.db.pragma("foreign_keys = ON");
    }
  }

  private rowToSchedule(row: Record<string, unknown>): Schedule {
    return {
      id: row.id as string,
      cron: row.cron as string | null,
      at: row.at as string | null,
      message: row.message as string,
      source: row.source as string,
      target: row.target as string,
      reply_chat_id: row.reply_chat_id as string,
      reply_thread_id: row.reply_thread_id as string | null,
      reply_adapter_id: row.reply_adapter_id as string | null,
      label: row.label as string | null,
      enabled: row.enabled === 1,
      timezone: row.timezone as string,
      silent: row.silent === 1,
      created_at: row.created_at as string,
      last_triggered_at: row.last_triggered_at as string | null,
      last_status: row.last_status as string | null,
    };
  }

  create(params: CreateScheduleParams, maxSchedules = 100): Schedule {
    const count = this.db.prepare("SELECT COUNT(*) as c FROM schedules").get() as { c: number };
    if (count.c >= maxSchedules) {
      throw new Error(`Schedule limit reached (${maxSchedules}). Delete existing schedules first.`);
    }

    const id = randomUUID();
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO schedules (id, cron, at, message, source, target, reply_chat_id, reply_thread_id, reply_adapter_id, label, timezone, silent, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, params.cron ?? null, params.at ?? null, params.message, params.source, params.target, params.reply_chat_id, params.reply_thread_id, params.reply_adapter_id ?? null, params.label ?? null, params.timezone ?? "Asia/Taipei", params.silent ? 1 : 0, now);

    return this.get(id)!;
  }

  get(id: string): Schedule | null {
    const row = this.db.prepare("SELECT * FROM schedules WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return row ? this.rowToSchedule(row) : null;
  }

  list(target?: string): Schedule[] {
    const rows = target
      ? this.db.prepare("SELECT * FROM schedules WHERE target = ? ORDER BY created_at").all(target) as Record<string, unknown>[]
      : this.db.prepare("SELECT * FROM schedules ORDER BY created_at").all() as Record<string, unknown>[];
    return rows.map((r) => this.rowToSchedule(r));
  }

  update(id: string, params: UpdateScheduleParams): Schedule {
    // Wrap SELECT-modify-UPDATE-SELECT in a transaction so concurrent updates
    // can't interleave (the second writer would otherwise clobber the first
    // based on a stale read).
    return this.db.transaction((): Schedule => {
      const existing = this.get(id);
      if (!existing) throw new Error(`Schedule "${id}" not found`);

      const sets: string[] = [];
      const values: unknown[] = [];

      if (params.cron !== undefined) {
        sets.push("cron = ?", "at = NULL");
        values.push(params.cron);
      }
      if (params.at !== undefined) {
        sets.push("at = ?", "cron = NULL");
        values.push(params.at);
      }
      if (params.message !== undefined) { sets.push("message = ?"); values.push(params.message); }
      if (params.target !== undefined) { sets.push("target = ?"); values.push(params.target); }
      if (params.label !== undefined) { sets.push("label = ?"); values.push(params.label); }
      if (params.timezone !== undefined) { sets.push("timezone = ?"); values.push(params.timezone); }
      if (params.enabled !== undefined) { sets.push("enabled = ?"); values.push(params.enabled ? 1 : 0); }

      if (sets.length > 0) {
        values.push(id);
        this.db.prepare(`UPDATE schedules SET ${sets.join(", ")} WHERE id = ?`).run(...values);
      }

      return this.get(id) ?? existing;
    })();
  }

  delete(id: string): void {
    this.db.prepare("DELETE FROM schedules WHERE id = ?").run(id);
  }

  deleteByInstanceOrThread(instanceName: string, threadId: string | null): number {
    const result = this.db.prepare("DELETE FROM schedules WHERE target = ? OR reply_thread_id = ?").run(instanceName, threadId);
    return result.changes;
  }

  recordRun(scheduleId: string, status: string, detail?: string): void {
    // Both writes must be atomic: a crash between the INSERT and the UPDATE
    // would leave a run record without an updated last_triggered_at / last_status.
    this.db.transaction(() => {
      this.db.prepare("INSERT INTO schedule_runs (schedule_id, status, detail) VALUES (?, ?, ?)").run(scheduleId, status, detail ?? null);
      this.db.prepare("UPDATE schedules SET last_triggered_at = datetime('now'), last_status = ? WHERE id = ?").run(status, scheduleId);
    })();
  }

  /** #1426: record (or replace) a schedule's pending retry. */
  putRetry(retry: ScheduleRetry): void {
    this.db.prepare(`
      INSERT INTO schedule_retries (schedule_id, run_id, deferred_at_ms, deferred_pct, resets_at_ms, due_at_ms, deadline_ms, deadline_kind)
      VALUES (@schedule_id, @run_id, @deferred_at_ms, @deferred_pct, @resets_at_ms, @due_at_ms, @deadline_ms, @deadline_kind)
      ON CONFLICT(schedule_id) DO UPDATE SET run_id = excluded.run_id, deferred_at_ms = excluded.deferred_at_ms,
        deferred_pct = excluded.deferred_pct, resets_at_ms = excluded.resets_at_ms, due_at_ms = excluded.due_at_ms,
        deadline_ms = excluded.deadline_ms, deadline_kind = excluded.deadline_kind
    `).run(retry);
  }

  getRetry(scheduleId: string): ScheduleRetry | null {
    const row = this.db.prepare("SELECT * FROM schedule_retries WHERE schedule_id = ?").get(scheduleId) as ScheduleRetry | undefined;
    return row ?? null;
  }

  listRetries(): ScheduleRetry[] {
    return this.db.prepare("SELECT * FROM schedule_retries ORDER BY due_at_ms").all() as ScheduleRetry[];
  }

  /** Remove a pending retry; true when this call removed it (the caller owns what follows), false when none was there. */
  deleteRetry(scheduleId: string, runId?: string): boolean {
    const result = runId === undefined
      ? this.db.prepare("DELETE FROM schedule_retries WHERE schedule_id = ?").run(scheduleId)
      : this.db.prepare("DELETE FROM schedule_retries WHERE schedule_id = ? AND run_id = ?").run(scheduleId, runId);
    return result.changes > 0;
  }

  getRuns(scheduleId: string, limit = 50): ScheduleRun[] {
    return this.db.prepare("SELECT * FROM schedule_runs WHERE schedule_id = ? ORDER BY triggered_at DESC, id DESC LIMIT ?").all(scheduleId, limit) as ScheduleRun[];
  }

  pruneOldRuns(days = 30): void {
    this.db.prepare("DELETE FROM schedule_runs WHERE triggered_at < datetime('now', '-' || ? || ' days')").run(days);
  }

  /**
   * #1335: Prune done/cancelled tasks older than `days`. Open, claimed,
   * blocked and review tasks are never pruned regardless of age.
   * The task board keeps the person's record: a card in a live project, a
   * main task with sub tasks and a sub task are not pruned — except in an
   * archived project, where a finished main task whose sub tasks are all
   * finished and as old goes with them (the whole family at once).
   * Cancelled tasks that a live task depends on are kept: pruning a
   * cancelled dep would silently un-block a task whose prerequisite was
   * explicitly cancelled (claimTask treats a missing dep as satisfied).
   * A pruned task's comments and history go with it, and so does history a
   * release without the board left behind when it pruned on its own terms.
   * Each chunk of 500 is one immediate transaction — its pick and its delete
   * — with a setImmediate yield between chunks (#1340 P4).
   */
  async pruneOldTasks(days = 30): Promise<number> {
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60_000).toISOString();
    const CHUNK = 500;
    const liveDeps = `SELECT DISTINCT je.value FROM tasks AS live CROSS JOIN json_each(live.depends_on) AS je
      WHERE live.status NOT IN ('done', 'cancelled') AND live.depends_on IS NOT NULL AND live.depends_on != '[]'`;
    // Tasks with no project and no sub tasks (the tool's own among them), and sub tasks whose main task a release
    // without the board pruned.
    const loose = this.db.prepare(`
      SELECT id FROM tasks
      WHERE status IN ('done', 'cancelled') AND updated_at < ?
        AND ((project_id IS NULL AND parent_id IS NULL) OR (parent_id IS NOT NULL AND parent_id NOT IN (SELECT id FROM tasks)))
        AND id NOT IN (SELECT parent_id FROM tasks WHERE parent_id IS NOT NULL)
        AND id NOT IN (${liveDeps})
      ORDER BY updated_at LIMIT ?`);
    // Families with no project or in an archived one: a finished main task, its sub tasks finished and as old, none a
    // live dependency. An active project keeps its record.
    const families = this.db.prepare(`
      SELECT m.id FROM tasks m
      WHERE m.kind = 'main' AND m.status IN ('done', 'cancelled') AND m.updated_at < ?
        AND (m.project_id IS NULL OR m.project_id IN (SELECT id FROM task_projects WHERE archived = 1))
        AND m.id NOT IN (${liveDeps})
        AND NOT EXISTS (SELECT 1 FROM tasks k WHERE k.parent_id = m.id
          AND (k.status NOT IN ('done', 'cancelled') OR k.updated_at >= ? OR k.id IN (${liveDeps})))
      ORDER BY m.updated_at LIMIT ?`);
    const children = this.db.prepare("SELECT id FROM tasks WHERE parent_id = ?");
    // The cards pruned: their files leave the disk once the rows are gone (a failed delete is swept later).
    const gone = new Set<string>();
    const remove = (ids: string[]) => {
      const marks = ids.map(() => "?").join(",");
      this.db.prepare(`DELETE FROM tasks WHERE id IN (${marks})`).run(...ids);
      // Reactions hang from the comments (no task id of their own): go first, while the entries still say which are the cards'.
      this.db.prepare(`DELETE FROM task_entry_reactions WHERE entry_id IN (SELECT id FROM task_entries WHERE task_id IN (${marks}))`).run(...ids);
      this.db.prepare(`DELETE FROM task_entries WHERE task_id IN (${marks})`).run(...ids);
      this.db.prepare(`DELETE FROM task_events WHERE task_id IN (${marks})`).run(...ids);
      this.db.prepare(`DELETE FROM task_watchers WHERE task_id IN (${marks})`).run(...ids);
      this.db.prepare(`DELETE FROM task_attachments WHERE task_id IN (${marks})`).run(...ids);
      this.db.prepare(`DELETE FROM task_card_reads WHERE task_id IN (${marks})`).run(...ids);
      this.db.prepare(`DELETE FROM task_handoffs WHERE task_id IN (${marks})`).run(...ids);
      for (const id of ids) gone.add(id);
    };
    let total = 0;
    for (const family of [false, true]) {
      for (;;) {
        const picked = this.db.transaction(() => {
          const rows = (family ? families.all(cutoff, cutoff, CHUNK) : loose.all(cutoff, CHUNK)) as Array<{ id: string }>;
          if (!rows.length) return { rows: 0, deleted: 0 };
          const ids = family ? rows.flatMap((r) => [r.id, ...(children.all(r.id) as Array<{ id: string }>).map((k) => k.id)]) : rows.map((r) => r.id);
          remove(ids);
          return { rows: rows.length, deleted: ids.length };
        }).immediate();
        total += picked.deleted;
        if (picked.rows < CHUNK) break;
        await new Promise<void>(resolve => setImmediate(resolve));
      }
    }
    this.db.transaction(() => {
      // Reactions of entries about to go — and of those a release without them left behind when it pruned the card.
      this.db.exec("DELETE FROM task_entry_reactions WHERE entry_id IN (SELECT id FROM task_entries WHERE task_id NOT IN (SELECT id FROM tasks))");
      this.db.exec("DELETE FROM task_entry_reactions WHERE entry_id NOT IN (SELECT id FROM task_entries)");
      this.db.exec("DELETE FROM task_entries WHERE task_id NOT IN (SELECT id FROM tasks)");
      this.db.exec("DELETE FROM task_events WHERE task_id NOT IN (SELECT id FROM tasks)");
      this.db.exec("DELETE FROM task_watchers WHERE task_id NOT IN (SELECT id FROM tasks)");
      this.db.exec("DELETE FROM task_card_reads WHERE task_id NOT IN (SELECT id FROM tasks)");
      this.db.exec("DELETE FROM task_handoffs WHERE task_id NOT IN (SELECT id FROM tasks)");
      // Files left behind by a release that pruned without knowing them (it deletes the card, not its files).
      for (const r of this.db.prepare("SELECT DISTINCT task_id FROM task_attachments WHERE task_id NOT IN (SELECT id FROM tasks)").all() as Array<{ task_id: string }>) gone.add(r.task_id);
      this.db.exec("DELETE FROM task_attachments WHERE task_id NOT IN (SELECT id FROM tasks)");
    }).immediate();
    const files = this.board.files();
    if (files) {
      for (const id of gone) files.removeCard(id);
      // Anything on disk the table does not hold: a folder of a card that is gone, a file whose write never committed.
      const held = this.db.prepare("SELECT id FROM task_attachments WHERE task_id = ?");
      files.sweepOrphans((uuid) => {
        if (!this.db.prepare("SELECT 1 FROM tasks WHERE id = ?").get(uuid)) return null;
        return new Set((held.all(uuid) as Array<{ id: string }>).map((r) => r.id));
      });
    }
    return total;
  }

  // ── Tips ───────────────────────────────────────────────────

  dismissTip(userId: string, tipId: string): void {
    this.db.prepare(`
      INSERT INTO tips_dismissed (user_id, tip_id, dismissed_at)
      VALUES (?, ?, ?)
      ON CONFLICT(user_id, tip_id) DO UPDATE SET dismissed_at = excluded.dismissed_at
    `).run(userId, tipId, new Date().toISOString());
  }

  /** Tips are shared General-topic messages: one acknowledgement retires them fleet-wide. */
  listDismissedTipIds(): Set<string> {
    const rows = this.db.prepare("SELECT DISTINCT tip_id FROM tips_dismissed").all() as Array<{ tip_id: string }>;
    return new Set(rows.map(row => row.tip_id));
  }

  isAdvancedTipsUnlocked(): boolean {
    return this.db.prepare(
      "SELECT 1 FROM tips_advanced_unlocked WHERE fleet_scope = 'fleet' LIMIT 1",
    ).get() !== undefined;
  }

  unlockAdvancedTips(userId: string, executionKey?: string): AdvancedTipUnlockResult {
    return this.db.transaction((): AdvancedTipUnlockResult => {
      const recorded = executionKey ? this.advancedTipUnlockResult(executionKey) : null;
      if (recorded) return recorded;

      const applied = this.db.prepare(`
        INSERT INTO tips_advanced_unlocked (fleet_scope, unlocked_at, unlocked_by)
        VALUES ('fleet', ?, ?)
        ON CONFLICT(fleet_scope) DO NOTHING
      `).run(new Date().toISOString(), userId).changes === 1;
      const result = applied ? "unlocked" : "already-unlocked";
      if (executionKey) this.db.prepare("INSERT INTO tips_advanced_unlock_receipts (execution_key, result) VALUES (?, ?)")
        .run(executionKey, result);
      return result;
    }).immediate();
  }

  /** A receipt covers a no-op as well as an unlock, in the same transaction as the effect. */
  advancedTipUnlockResult(executionKey: string): AdvancedTipUnlockResult | null {
    const receipt = this.db.prepare("SELECT result FROM tips_advanced_unlock_receipts WHERE execution_key = ?")
      .get(executionKey) as { result: AdvancedTipUnlockResult } | undefined;
    return receipt?.result ?? null;
  }

  recordTipFeedback(userId: string, tipId: string, feedbackType: "confused"): void {
    this.db.prepare(`
      INSERT INTO tips_feedback (tip_id, user_id, feedback_type, timestamp)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(tip_id, user_id, feedback_type)
      DO UPDATE SET timestamp = excluded.timestamp
    `).run(tipId, userId, feedbackType, new Date().toISOString());
  }

  listTipFeedback(): Array<{
    tip_id: string;
    user_id: string;
    feedback_type: string;
    timestamp: string;
  }> {
    return this.db.prepare(`
      SELECT tip_id, user_id, feedback_type, timestamp
      FROM tips_feedback
      ORDER BY timestamp ASC
    `).all() as Array<{
      tip_id: string;
      user_id: string;
      feedback_type: string;
      timestamp: string;
    }>;
  }

  // ── Decisions ───────────────────────────────────────────────

  private rowToDecision(row: Record<string, unknown>): Decision {
    return {
      id: row.id as string,
      project_root: row.scope === "team" ? "" : row.project_root as string,
      scope: (row.scope as Decision["scope"]) ?? "project",
      team: (row.team as string | null | undefined) ?? null,
      title: row.title as string,
      content: row.content as string,
      tags: row.tags ? JSON.parse(row.tags as string) : [],
      status: row.status as Decision["status"],
      superseded_by: row.superseded_by as string | null,
      created_by: row.created_by as string,
      created_at: row.created_at as string,
      expires_at: row.expires_at as string | null,
      updated_at: row.updated_at as string,
    };
  }

  createDecision(params: CreateDecisionParams): Decision {
    const id = randomUUID();
    const now = new Date().toISOString();
    const ttl = params.ttl_days ?? 0; // default: permanent
    const expiresAt = ttl > 0 ? new Date(Date.now() + ttl * 86_400_000).toISOString() : null;

    const scope = params.scope ?? "project";
    const team = scope === "team" ? params.team?.trim() : undefined;
    if (scope === "team" && !team) throw new Error("A team decision needs its team");
    // A team decision belongs to no directory; TEAM_ROW_ROOT keeps it invisible to versions without team scope.
    const projectRoot = scope === "team" ? TEAM_ROW_ROOT : params.project_root;
    // One transaction: a predecessor that is not there, not visible to this project, or no longer active — or an update
    // that changes no row — throws, and the new decision is not inserted either (never a new one beside an old one
    // still standing, never an old one marked superseded by nothing).
    this.db.transaction(() => {
      const old = params.supersedes ? this.getDecision(params.supersedes) : null;
      if (params.supersedes) {
        const visible = old && (old.scope === "fleet"
          || (old.scope === "team" ? !!old.team && (params.poster_teams ?? []).includes(old.team) : old.project_root === params.project_root));
        if (!old || !visible) throw new Error(`Decision "${params.supersedes}" not found`);
        if (old.status !== "active") throw new Error(`Decision "${params.supersedes}" is ${old.status}, not active: only an active decision can be superseded`);
      }
      this.db.prepare(`
        INSERT INTO decisions (id, project_root, scope, team, title, content, tags, created_by, created_at, expires_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, projectRoot, scope, team ?? null, params.title, params.content, params.tags?.length ? JSON.stringify(params.tags) : null, params.created_by, now, expiresAt, now);
      if (params.supersedes && this.supersedeDecision(params.supersedes, id) !== 1) {
        throw new Error(`Decision "${params.supersedes}" could not be superseded`);
      }
    })();

    return this.getDecision(id)!;
  }

  getDecision(id: string): Decision | null {
    const row = this.db.prepare("SELECT * FROM decisions WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return row ? this.rowToDecision(row) : null;
  }

  /**
   * Fleet decisions, this exact directory's project decisions, and the decisions of `teams` (the caller's teams, read
   * from fleet.yaml at call time: joining or leaving a team changes what is listed without reposting anything).
   */
  listDecisions(projectRoot: string, opts?: { includeArchived?: boolean; tags?: string[]; teams?: string[] }): Decision[] {
    const teams = [...new Set(opts?.teams ?? [])];
    const teamClause = teams.length ? ` OR (scope = 'team' AND team IN (${teams.map(() => "?").join(",")}))` : "";
    let sql = `SELECT * FROM decisions WHERE ((project_root = ? AND scope = 'project') OR scope = 'fleet'${teamClause})`;
    const values: unknown[] = [projectRoot, ...teams];

    if (!opts?.includeArchived) {
      sql += " AND status = 'active'";
    }

    // Fleet decisions first, then team, then project, newest first within each group
    sql += " ORDER BY CASE scope WHEN 'fleet' THEN 0 WHEN 'team' THEN 1 ELSE 2 END, created_at DESC";
    let rows = this.db.prepare(sql).all(...values) as Record<string, unknown>[];

    if (opts?.tags?.length) {
      rows = rows.filter(r => {
        const tags = r.tags ? JSON.parse(r.tags as string) as string[] : [];
        return opts.tags!.some(t => tags.includes(t));
      });
    }

    return rows.map(r => this.rowToDecision(r));
  }

  /** Return all active decisions regardless of project_root (for env var injection). */
  listAllActiveDecisions(): Decision[] {
    const rows = this.db.prepare(
      "SELECT * FROM decisions WHERE status = 'active' ORDER BY CASE scope WHEN 'fleet' THEN 0 WHEN 'team' THEN 1 ELSE 2 END, created_at DESC"
    ).all() as Record<string, unknown>[];
    return rows.map(r => this.rowToDecision(r));
  }

  updateDecision(id: string, params: UpdateDecisionParams): Decision {
    const existing = this.getDecision(id);
    if (!existing) throw new Error(`Decision "${id}" not found`);

    const sets: string[] = ["updated_at = ?"];
    const values: unknown[] = [new Date().toISOString()];

    if (params.content !== undefined) { sets.push("content = ?"); values.push(params.content); }
    if (params.tags !== undefined) { sets.push("tags = ?"); values.push(JSON.stringify(params.tags)); }
    if (params.ttl_days !== undefined) {
      const expiresAt = params.ttl_days > 0 ? new Date(Date.now() + params.ttl_days * 86_400_000).toISOString() : null;
      sets.push("expires_at = ?"); values.push(expiresAt);
    }

    values.push(id);
    this.db.prepare(`UPDATE decisions SET ${sets.join(", ")} WHERE id = ?`).run(...values);
    return this.getDecision(id)!;
  }

  archiveDecision(id: string): void {
    this.db.prepare("UPDATE decisions SET status = 'archived', updated_at = ? WHERE id = ?").run(new Date().toISOString(), id);
  }

  /** Mark an active decision superseded by `newId`: the number of rows changed (0 when it is not there or not active). */
  supersedeDecision(oldId: string, newId: string): number {
    return this.db.prepare("UPDATE decisions SET status = 'superseded', superseded_by = ?, updated_at = ? WHERE id = ? AND status = 'active'")
      .run(newId, new Date().toISOString(), oldId).changes;
  }

  pruneExpiredDecisions(): number {
    const result = this.db.prepare("UPDATE decisions SET status = 'archived', updated_at = ? WHERE status = 'active' AND expires_at IS NOT NULL AND expires_at < ?")
      .run(new Date().toISOString(), new Date().toISOString());
    return result.changes;
  }

  // ── Tasks ──────────────────────────────────────────────────

  private rowToTask(row: Record<string, unknown>): Task {
    return {
      id: row.id as string,
      code: (row.code as string | null) ?? null,
      title: row.title as string,
      description: row.description as string | null,
      status: row.status as Task["status"],
      priority: row.priority as Task["priority"],
      assignee: row.assignee as string | null,
      created_by: row.created_by as string,
      depends_on: row.depends_on ? JSON.parse(row.depends_on as string) : [],
      result: row.result as string | null,
      created_at: row.created_at as string,
      updated_at: row.updated_at as string,
    };
  }

  /**
   * #2293: told of every task a committed board write touched (created, changed, claimed, done — the task tool's and
   * the board's own), after the write; see the constructor.
   */
  onTaskChange: ((task: Task) => void) | null = null;
  private changed(task: Task): Task {
    try { this.onTaskChange?.(task); } catch { /* a listener never fails the write */ }
    return task;
  }

  /**
   * The `task` tool's create, through the board (task-board.ts legacyCreate): the row it has always made, plus a card
   * number and a place on the board. `by` says who opened it when it is not the instance named in `created_by`.
   */
  createTask(params: CreateTaskParams, by: Actor = { kind: "instance", name: params.created_by }): Task {
    const card = this.board.legacyCreate(by, params);
    return this.getTask(card.uuid)!;
  }

  getTask(id: string): Task | null {
    const row = this.db.prepare("SELECT * FROM tasks WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return row ? this.rowToTask(row) : null;
  }

  /** #1336: project a full Task down to the compact list row. */
  private toCompact(t: Task): TaskCompact {
    return {
      id: t.id,
      code: t.code,
      title: t.title,
      status: t.status,
      assignee: t.assignee,
      priority: t.priority,
      updated_at: t.updated_at,
    };
  }

  /**
   * #1336: Resolve a task by an 8-hex (or longer) id prefix, or by its card
   * number (M-3). A full 36-char UUID is matched exactly first. Throws on
   * ambiguous or not-found so the caller surfaces a clear error instead of
   * silently acting on the wrong row.
   */
  getTaskByPrefix(prefix: string): Task {
    const p = (prefix ?? "").trim();
    if (!p) throw new Error("Task id is required");
    // The task board's card number (M-3), as the dashboard shows it.
    const code = cardCode(p);
    if (code) {
      const card = this.board.findCard(code);
      if (!card) throw new Error(`Task "${code}" not found`);
      return this.getTask(card.uuid)!;
    }
    // Exact match wins — avoids an "ambiguous" error when one id is a prefix
    // of another and the caller passed the full id.
    const exact = this.getTask(p);
    if (exact) return exact;
    if (!/^[0-9a-f]{8,}$/i.test(p)) {
      throw new Error(`Task "${p}" not found`);
    }
    const rows = this.db.prepare(
      "SELECT * FROM tasks WHERE id LIKE ? || '%' LIMIT 2",
    ).all(p.toLowerCase()) as Record<string, unknown>[];
    if (rows.length === 0) throw new Error(`Task "${p}" not found`);
    if (rows.length > 1) throw new Error(`Task id prefix "${p}" is ambiguous — matches multiple tasks; use the full id`);
    return this.rowToTask(rows[0]);
  }

  /**
   * #1336: list tasks. Returns compact rows by default; pass `verbose: true`
   * for full {@link Task} rows. `status` accepts a single value or an array
   * (OR-matched). No implicit live-only filtering happens here — the caller
   * decides the default status set.
   */
  listTasks(opts?: ListTasksOpts & { verbose: true }): Task[];
  listTasks(opts?: ListTasksOpts): TaskCompact[];
  listTasks(opts?: ListTasksOpts): Task[] | TaskCompact[] {
    let sql = "SELECT * FROM tasks WHERE 1=1";
    const values: unknown[] = [];
    if (opts?.assignee) { sql += " AND assignee = ?"; values.push(opts.assignee); }
    const statuses = this.normalizeStatuses(opts?.status);
    if (statuses.length > 0) {
      sql += ` AND status IN (${statuses.map(() => "?").join(",")})`;
      values.push(...statuses);
    }
    sql += " ORDER BY CASE priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, created_at";
    const tasks = (this.db.prepare(sql).all(...values) as Record<string, unknown>[]).map(r => this.rowToTask(r));
    return opts?.verbose ? tasks : tasks.map(t => this.toCompact(t));
  }

  /** Normalize a status filter (string | string[] | undefined) to a deduped non-empty array. */
  private normalizeStatuses(status: ListTasksOpts["status"]): string[] {
    if (status === undefined || status === null) return [];
    const arr = Array.isArray(status) ? status : [status];
    return [...new Set(arr.map(s => String(s).trim()).filter(s => s.length > 0))];
  }

  /** `by`: who changes it — the instance whose `task` tool it is, the signed-in person, or a script. */
  updateTask(id: string, params: UpdateTaskParams, by: Actor): Task {
    const existing = this.getTask(id);
    if (!existing) throw new Error(`Task "${id}" not found`);
    this.board.legacyUpdate(by, id, params);
    return this.getTask(id)!;
  }

  claimTask(id: string, assignee: string, by: Actor): Task {
    this.board.legacyClaim(by, id, assignee);
    return this.getTask(id)!;
  }

  /**
   * #1336: completing straight from `open` (not just `claimed`) is allowed — a worker that finishes without a separate
   * claim step can still mark it done. Terminal/blocked states are rejected. A card that needs the person's
   * confirmation goes to `review` instead when an instance completes it (task-board.ts legacyComplete).
   */
  completeTask(id: string, result: string | undefined, by: Actor): Task {
    const task = this.getTask(id);
    if (!task) throw new Error(`Task "${id}" not found`);
    this.board.legacyComplete(by, id, result);
    return this.getTask(id)!;
  }

  close(): void {
    this.db.close();
  }
}
