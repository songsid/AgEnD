/**
 * M-5864: the recorder's own database. Events and the position they bring a source to are one commit, and the answer goes
 * out only after it (WAL with synchronous=FULL: the commit is on the disk). So a batch that was stored but never answered
 * is recognised when it comes again, and one that was answered is there after a power cut.
 */
import Database from "better-sqlite3";
import { statfsSync } from "node:fs";
import { dirname } from "node:path";
import { AUDIT_CLASSES, RECORDER_PROTOCOL, isRecorderBatch, type AuditClass, type AuditEvent, type RecorderBatch, type RecorderCursor, type RecorderRefusal, type RecorderToHub } from "./protocol.js";

export const RECORDER_SCHEMA = 2;
const MIB = 1024 * 1024;
/**
 * Room, so that what strangers and members cause never takes what administrators' events need. `rows`: at most this many of
 * a class (about 530 bytes each). `free`: below this much free disk the class is left out. Below `keepFree` nothing is
 * written any more, because the Hub's own database is on the same disk; what waits stays in the Hub.
 */
export const RECORDER_ROOM: RecorderRoom = Object.freeze({
  rows: Object.freeze({ refused: 500_000, activity: 8_000_000, access: 2_000_000 }),
  free: Object.freeze({ refused: 2_048 * MIB, activity: 1_024 * MIB, access: 512 * MIB }),
  keepFree: 256 * MIB,
});
type Limits = Readonly<Record<"refused" | "activity" | "access", number>>;
export interface RecorderRoom { readonly rows: Limits; readonly free: Limits; readonly keepFree: number }
export class RecorderSchemaError extends Error {
  constructor() { super("the audit record was written by a newer AgEnD"); }
}
const SCHEMA = `
  CREATE TABLE audit_sources (
    id INTEGER PRIMARY KEY, source TEXT NOT NULL, generation TEXT NOT NULL, sequence INTEGER NOT NULL, mark TEXT,
    started_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(source, generation)
  );
  CREATE TABLE audit_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT, source_id INTEGER NOT NULL REFERENCES audit_sources(id), sequence INTEGER NOT NULL,
    recorded_at INTEGER NOT NULL, at INTEGER NOT NULL, class TEXT NOT NULL, action TEXT NOT NULL, result TEXT NOT NULL, reason TEXT,
    actor_kind TEXT NOT NULL, actor TEXT, target_kind TEXT, target TEXT, room TEXT, fleet TEXT, operation TEXT, flow TEXT,
    affected INTEGER NOT NULL, UNIQUE(source_id, sequence)
  );
  CREATE INDEX audit_events_recorded ON audit_events(recorded_at);
  CREATE TABLE audit_gaps (
    id INTEGER PRIMARY KEY AUTOINCREMENT, source_id INTEGER NOT NULL REFERENCES audit_sources(id), reason TEXT NOT NULL,
    first_sequence INTEGER NOT NULL, last_sequence INTEGER NOT NULL, missing INTEGER NOT NULL, recorded_at INTEGER NOT NULL
  );
  CREATE TABLE audit_beat (singleton INTEGER PRIMARY KEY CHECK(singleton = 1), at INTEGER NOT NULL);
`;
/** Version 2: summaries, room per class, and when a gap was. */
const SECOND = `
  ALTER TABLE audit_events ADD COLUMN last_at INTEGER;
  ALTER TABLE audit_events ADD COLUMN network TEXT;
  ALTER TABLE audit_gaps ADD COLUMN class TEXT;
  ALTER TABLE audit_gaps ADD COLUMN from_at INTEGER;
  ALTER TABLE audit_gaps ADD COLUMN until_at INTEGER;
  ALTER TABLE audit_gaps ADD COLUMN open INTEGER NOT NULL DEFAULT 0;
  CREATE UNIQUE INDEX audit_gaps_open ON audit_gaps(source_id, class) WHERE open = 1;
  CREATE TABLE audit_room (class TEXT PRIMARY KEY, rows INTEGER NOT NULL);
  INSERT INTO audit_room(class, rows) SELECT class, COUNT(*) FROM audit_events GROUP BY class;
`;
const freeOn = (path: string): number => { try { const disk = statfsSync(dirname(path)); return disk.bavail * disk.bsize; } catch { return Number.MAX_SAFE_INTEGER; } };
interface SourceRow { id: number; sequence: number }
const refusalOf = (error: unknown): RecorderRefusal => {
  const code = String((error as { code?: unknown } | null)?.code ?? "");
  return code.startsWith("SQLITE_BUSY") || code.startsWith("SQLITE_LOCKED") ? "busy" : code.startsWith("SQLITE_FULL") ? "full" : "storage";
};

export class HubAuditRecord {
  private readonly db: Database.Database;
  private readonly room: RecorderRoom;
  private readonly free: () => number;
  /** Up to when no refused attempt was missing, as the Hub before this start last said. */
  private readonly wholeUntil: number | null;
  /** The classes the last batch left out. */
  private out: AuditClass[] = [];
  /** `path`: an existing private file (it may be empty). */
  constructor(path: string, private readonly now: () => number = Date.now, options: { room?: RecorderRoom; free?: () => number } = {}) {
    this.room = options.room ?? RECORDER_ROOM; this.free = options.free ?? (() => freeOn(path));
    this.db = new Database(path, { fileMustExist: true });
    try {
      this.db.pragma("busy_timeout = 2000");
      this.db.pragma("auto_vacuum = INCREMENTAL");   // only takes effect before the first table
      this.db.pragma("journal_mode = WAL");
      this.db.pragma("synchronous = FULL");
      this.db.pragma("foreign_keys = ON");
      this.db.pragma("cache_size = -2048");
      this.db.transaction(() => {
        const version = Number(this.db.pragma("user_version", { simple: true }));
        if (version > RECORDER_SCHEMA) throw new RecorderSchemaError();
        if (version < 1) this.db.exec(SCHEMA);
        if (version < 2) this.db.exec(SECOND);
        if (version !== RECORDER_SCHEMA) this.db.pragma(`user_version = ${RECORDER_SCHEMA}`);
      }).immediate();
      // Without a word about it, attempts may be missing since the record began.
      this.wholeUntil = this.db.prepare("SELECT COALESCE((SELECT at FROM audit_beat), (SELECT MIN(started_at) FROM audit_sources))").pluck().get() as number | null;
    } catch (error) { this.db.close(); throw error; }
  }

  /** Each source's newest generation: where the Hub goes on. */
  cursors(): RecorderCursor[] {
    return this.db.prepare(`SELECT source, generation, sequence, mark FROM audit_sources
      WHERE id IN (SELECT MAX(id) FROM audit_sources GROUP BY source) ORDER BY source`).all() as RecorderCursor[];
  }

  accept(value: unknown): RecorderToHub {
    const n = (value as { n?: unknown } | null)?.n, reply = Number.isSafeInteger(n) && (n as number) > 0 ? n as number : 1;
    if (!isRecorderBatch(value)) return { t: "no", n: reply, reason: "invalid" };
    try {
      const refused = this.db.transaction(() => this.write(value)).immediate();
      return refused ? { t: "no", n: value.n, reason: refused } : { t: "ack", n: value.n, out: this.out };
    } catch (error) { return { t: "no", n: value.n, reason: refusalOf(error) }; }
  }
  private write(batch: RecorderBatch): RecorderRefusal | null {
    const at = this.now(), db = this.db, free = this.free();
    if (free < this.room.keepFree) return "full";
    let source = db.prepare("SELECT id, sequence FROM audit_sources WHERE source=? AND generation=?").get(batch.source, batch.generation) as SourceRow | undefined;
    if (!source) {
      if (!batch.fresh) return "mismatch";
      const made = db.prepare("INSERT INTO audit_sources(source, generation, sequence, mark, started_at, updated_at) VALUES(?,?,?,NULL,?,?)")
        .run(batch.source, batch.generation, batch.from, at, at);
      source = { id: Number(made.lastInsertRowid), sequence: batch.from };
      // What was being left out of an earlier generation doesn't go on: its numbers have ended.
      db.prepare("UPDATE audit_gaps SET open=0 WHERE open=1 AND source_id IN (SELECT id FROM audit_sources WHERE source=? AND id<>?)").run(batch.source, source.id);
      // A Hub that started again. What it knew only in its memory is gone, and nobody can say whether there was anything.
      if (batch.source === "denials" && this.wholeUntil !== null)
        db.prepare("INSERT INTO audit_gaps(source_id, reason, first_sequence, last_sequence, missing, recorded_at, from_at, until_at) VALUES(?,'restarted',0,0,0,?,?,?)").run(source.id, at, Math.min(this.wholeUntil, at), at);
    } else if (batch.to === source.sequence) return null;   // stored before, its answer got lost
    if (batch.from !== source.sequence) return "mismatch";
    const event = db.prepare(`INSERT INTO audit_events(source_id, sequence, recorded_at, at, class, action, result, reason, actor_kind, actor, target_kind, target, room, fleet, operation, flow, affected, last_at, network)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    const kept = this.leaveOut(source.id, batch.events, free, at);
    for (const e of kept) event.run(source.id, e.sequence, at, e.at, e.class, e.action, e.result, e.reason, e.actorKind, e.actor, e.targetKind, e.target, e.room, e.fleet, e.operation, e.flow, e.affected, e.last, e.network);
    const gap = db.prepare("INSERT INTO audit_gaps(source_id, reason, first_sequence, last_sequence, missing, recorded_at) VALUES(?,?,?,?,?,?)");
    for (const g of batch.gaps) gap.run(source.id, g.reason, g.first, g.last, g.missing, at);
    db.prepare("UPDATE audit_sources SET sequence=?, mark=?, updated_at=? WHERE id=?").run(batch.to, batch.mark, at, source.id);
    this.whole(batch.whole);
    return null;
  }

  /** The events there is room for. The others are one gap per class for as long as it lasts, with how many and from when to when. */
  private leaveOut(source: number, events: readonly AuditEvent[], free: number, at: number): readonly AuditEvent[] {
    const db = this.db, kept: AuditEvent[] = [], out: AuditClass[] = [];
    for (const kind of AUDIT_CLASSES) {
      const mine = events.filter(e => e.class === kind);
      let some = mine;
      if (kind !== "admin") {
        const rows = (db.prepare("SELECT rows FROM audit_room WHERE class=?").pluck().get(kind) as number | undefined) ?? 0;
        some = free < this.room.free[kind] ? [] : mine.slice(0, Math.max(0, this.room.rows[kind] - rows));
        if (free < this.room.free[kind] || rows + some.length >= this.room.rows[kind]) out.push(kind);
      }
      if (some.length) {
        db.prepare("INSERT INTO audit_room(class, rows) VALUES(?,?) ON CONFLICT(class) DO UPDATE SET rows=rows+excluded.rows").run(kind, some.length);
        db.prepare("UPDATE audit_gaps SET open=0 WHERE source_id=? AND class=? AND open=1").run(source, kind);
        kept.push(...some);
      }
      const lost = mine.slice(some.length);
      if (lost.length) db.prepare(`INSERT INTO audit_gaps(source_id, reason, first_sequence, last_sequence, missing, recorded_at, class, from_at, until_at, open) VALUES(?,'shed',?,?,?,?,?,?,?,1)
        ON CONFLICT(source_id, class) WHERE open = 1 DO UPDATE SET last_sequence=excluded.last_sequence, missing=missing+excluded.missing, recorded_at=excluded.recorded_at,
        from_at=min(from_at, excluded.from_at), until_at=max(until_at, excluded.until_at)`)
        .run(source, lost[0]!.sequence, lost.at(-1)!.sequence, lost.length, at, kind, Math.min(...lost.map(e => e.at)), Math.max(...lost.map(e => e.last ?? e.at)));
    }
    this.out = out;
    return kept.sort((a, b) => a.sequence - b.sequence);
  }

  private whole(until: number | null): void {
    if (until !== null) this.db.prepare("INSERT INTO audit_beat(singleton, at) VALUES(1, ?) ON CONFLICT(singleton) DO UPDATE SET at=excluded.at").run(until);
  }
  /** Nothing new, so that a later start knows until when nothing can have been missed. It leaves the last of the disk alone, too. */
  beat(n: number, whole: number | null): RecorderToHub {
    if (this.free() < this.room.keepFree) return { t: "no", n, reason: "full" };
    try {
      this.whole(whole);
      return { t: "ack", n, out: this.out };
    } catch (error) { return { t: "no", n, reason: refusalOf(error) }; }
  }
  ready(): RecorderToHub { return { t: "ready", v: RECORDER_PROTOCOL, cursors: this.cursors() }; }
  close(): void { this.db.close(); }
}
