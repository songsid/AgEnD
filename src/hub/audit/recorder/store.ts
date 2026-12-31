/**
 * M-5864: the recorder's own database. Events and the position they bring a source to are one commit, and the answer goes
 * out only after it (WAL with synchronous=FULL: the commit is on the disk). So a batch that was stored but never answered
 * is recognised when it comes again, and one that was answered is there after a power cut.
 */
import type { RecorderAddresses, StoredEvent } from "./addresses.js";
import Database from "better-sqlite3";
import { statfsSync } from "node:fs";
import { dirname } from "node:path";
import { AUDIT_CLASSES, RECORDER_CLEANING_ROWS, RECORDER_KEEP_DAYS, RECORDER_PAGE, RECORDER_PROTOCOL, isRecorderBatch, type AuditClass, type AuditEvent, type AuditPlace, type FoundEvent, type FoundGap, type RecorderBatch, type RecorderCursor, type RecorderFind, type RecorderKept, type RecorderRefusal, type RecorderToHub } from "./protocol.js";

export const RECORDER_SCHEMA = 4;
const MIB = 1024 * 1024, HOUR_MS = 3_600_000, DAY_MS = 24 * HOUR_MS;
/** Days since 1970, UTC. */
export const auditDay = (at: number): number => Math.floor(at / DAY_MS);
/**
 * Cleaning up (M-5865). `rows`: at most this many in one commit. `days`: at most this many recorded days go in one day, so a
 * clock that is wrong takes little before somebody sees it. `evenMs`: a longer pause between two looks at the clock, or a
 * step back of more than `backMs`, may be a clock that jumped; nothing goes until it has gone on evenly for `settledMs`.
 */
export const RECORDER_CLEANING = Object.freeze({ rows: RECORDER_CLEANING_ROWS, days: 2, evenMs: 26 * HOUR_MS, backMs: 5 * 60_000, settledMs: DAY_MS });
/** An event with its places in the indexes, for when the disk will be full. Measured: 375 (M-5867); the rest is margin, so the warning comes early. */
const EVENT_BYTES = 530;
/**
 * Room, so that what strangers and members cause never takes what administrators' events need. `rows`: at most this many of
 * a class (about 375 bytes each; all three full: about 8 GB, M-5867); of `refused` a day gets an equal share of that, so that one day's flood never uses up the
 * days after it. `free`: below this much free disk the class is left out. Below `keepFree` nothing is
 * written any more, because the Hub's own database is on the same disk; what waits stays in the Hub.
 */
export const RECORDER_ROOM: RecorderRoom = Object.freeze({
  rows: Object.freeze({ refused: 2_000_000, activity: 16_000_000, access: 4_000_000 }),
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
/**
 * Version 3: how long events stay. `audit_keep`: the days that count for what is recorded from a day on; a shorter setting
 * only counts for later days, a longer one for all. `audit_clean`: the clock as last seen, and what goes today.
 */
const THIRD = `
  CREATE TABLE audit_keep (from_day INTEGER PRIMARY KEY, days INTEGER NOT NULL);
  CREATE TABLE audit_clean (singleton INTEGER PRIMARY KEY CHECK(singleton = 1), seen_at INTEGER NOT NULL, even_from INTEGER NOT NULL,
    run_day INTEGER NOT NULL, until_day INTEGER, gone_day INTEGER);
  CREATE TABLE audit_cleaned (day INTEGER PRIMARY KEY, events INTEGER NOT NULL, gaps INTEGER NOT NULL, gone_day INTEGER NOT NULL);
  ALTER TABLE audit_room ADD COLUMN day INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE audit_room ADD COLUMN day_rows INTEGER NOT NULL DEFAULT 0;
`;
/** Version 4: finding events by when they were, who, about whom, and what belongs together. */
const FOURTH = `
  CREATE INDEX audit_events_at ON audit_events(at);
  CREATE INDEX audit_events_actor ON audit_events(actor, at) WHERE actor IS NOT NULL;
  CREATE INDEX audit_events_target ON audit_events(target, at) WHERE target IS NOT NULL;
  CREATE INDEX audit_events_operation ON audit_events(operation, at) WHERE operation IS NOT NULL;
`;
/** One question looks at so many events at most, so new ones never wait long for it. */
export const RECORDER_LOOKS_AT = 10_000;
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
  /** Something was deleted, maybe by the process before this one, and its bytes may still be there. */
  private traces = true;
  /** The classes the last batch left out. */
  private out: AuditClass[] = [];
  /** M-5866: where the full addresses go, null while they aren't kept. */
  addresses: RecorderAddresses | null = null;
  private stored: StoredEvent[] = [];
  /** `path`: an existing private file (it may be empty). */
  constructor(path: string, private readonly now: () => number = Date.now, private readonly options: { room?: RecorderRoom; free?: () => number; looksAt?: number } = {}) {
    this.room = options.room ?? RECORDER_ROOM; this.free = options.free ?? (() => freeOn(path));
    this.db = new Database(path, { fileMustExist: true });
    try {
      this.db.pragma("busy_timeout = 2000");
      this.db.pragma("auto_vacuum = INCREMENTAL");   // only takes effect before the first table
      this.db.pragma("journal_mode = WAL");
      this.db.pragma("synchronous = FULL");
      this.db.pragma("foreign_keys = ON");
      this.db.pragma("cache_size = -2048");
      this.db.pragma("secure_delete = ON");   // what is deleted is overwritten, too
      this.db.transaction(() => {
        const version = Number(this.db.pragma("user_version", { simple: true }));
        if (version > RECORDER_SCHEMA) throw new RecorderSchemaError();
        if (version < 1) this.db.exec(SCHEMA);
        if (version < 2) this.db.exec(SECOND);
        if (version < 3) this.db.exec(THIRD);
        if (version < 4) this.db.exec(FOURTH);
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
      if (refused) return { t: "no", n: value.n, reason: refused };
      // After its event, never with it: an address is worth less than the event.
      if (value.addresses.length) this.addresses?.add(this.stored, value.addresses, this.free() >= this.room.free.refused);
      return { t: "ack", n: value.n, out: this.out };
    } catch (error) { return { t: "no", n: value.n, reason: refusalOf(error) }; }
  }
  private write(batch: RecorderBatch): RecorderRefusal | null {
    const at = this.now(), db = this.db, free = this.free();
    this.stored = [];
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
    const kept = this.leaveOut(source.id, this.unknown(source.id, batch), free, at);
    for (const e of kept) { const row = event.run(source.id, e.sequence, at, e.at, e.class, e.action, e.result, e.reason, e.actorKind, e.actor, e.targetKind, e.target, e.room, e.fleet, e.operation, e.flow, e.affected, e.last, e.network); this.stored.push({ sequence: e.sequence, id: Number(row.lastInsertRowid), at: e.at, class: e.class, known: e.target !== null }); }
    const gap = db.prepare("INSERT INTO audit_gaps(source_id, reason, first_sequence, last_sequence, missing, recorded_at) VALUES(?,?,?,?,?,?)");
    for (const g of batch.gaps) gap.run(source.id, g.reason, g.first, g.last, g.missing, at);
    db.prepare("UPDATE audit_sources SET sequence=?, mark=?, updated_at=? WHERE id=?").run(batch.to, batch.mark, at, source.id);
    this.whole(batch.whole);
    return null;
  }

  /**
   * S-1539: after AgEnD went back to an earlier version, the Hub's database is an older one and its numbering starts over here.
   * Its rows from before the update are in an earlier generation already: the same number, and the same in every field. Those
   * aren't stored again. Whatever differs is another event.
   */
  private unknown(source: number, batch: RecorderBatch): readonly AuditEvent[] {
    if (batch.source === "denials") return batch.events;   // each start of the Hub counts these anew
    const known = this.db.prepare("SELECT MAX(sequence) FROM audit_sources WHERE source=? AND id<>?").pluck().get(batch.source, source) as number | null;
    if (known === null || known <= batch.from) return batch.events;
    const same = this.db.prepare(`SELECT 1 FROM audit_events WHERE source_id IN (SELECT id FROM audit_sources WHERE source=? AND id<>?) AND sequence=?
      AND at=? AND class=? AND action=? AND result=? AND reason IS ? AND actor_kind=? AND actor IS ? AND target_kind IS ? AND target IS ? AND room IS ? AND fleet IS ?
      AND operation IS ? AND flow IS ? AND affected=? AND last_at IS ? AND network IS ? LIMIT 1`).pluck();
    return batch.events.filter(e => same.get(batch.source, source, e.sequence, e.at, e.class, e.action, e.result, e.reason, e.actorKind, e.actor, e.targetKind, e.target, e.room, e.fleet,
      e.operation, e.flow, e.affected, e.last, e.network) === undefined);
  }

  /** The events there is room for. The others are one gap per class for as long as it lasts, with how many and from when to when. */
  private leaveOut(source: number, events: readonly AuditEvent[], free: number, at: number): readonly AuditEvent[] {
    const db = this.db, kept: AuditEvent[] = [], out: AuditClass[] = [];
    for (const kind of AUDIT_CLASSES) {
      const mine = events.filter(e => e.class === kind);
      let some = mine;
      if (kind !== "admin") {
        const used = db.prepare("SELECT rows, day, day_rows AS today FROM audit_room WHERE class=?").get(kind) as { rows: number; day: number; today: number } | undefined;
        const share = kind === "refused" ? Math.floor(this.room.rows.refused / (this.longest() + 1)) - (used?.day === auditDay(at) ? used.today : 0) : Infinity;
        const left = free < this.room.free[kind] ? 0 : Math.max(0, Math.min(this.room.rows[kind] - (used?.rows ?? 0), share));
        some = mine.slice(0, left);
        if (left <= some.length) out.push(kind);
      }
      if (some.length) {
        db.prepare(`INSERT INTO audit_room(class, rows, day, day_rows) VALUES(?,?,?,?) ON CONFLICT(class) DO UPDATE SET rows=rows+excluded.rows,
          day_rows=excluded.day_rows + CASE WHEN day=excluded.day THEN day_rows ELSE 0 END, day=excluded.day`).run(kind, some.length, auditDay(at), some.length);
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
  /**
   * One step of cleaning up. Events go in the order they were stored, so one that was stored while the clock was behind
   * waits for those before it, and one from a clock that was ahead holds back what came after it: in doubt they stay longer.
   */
  keep(n: number, days: number): RecorderToHub {
    try {
      const done = this.db.transaction(() => this.clean(days)).immediate();
      if (done.more) this.traces = true;
      else if (this.traces) this.flush();
      return { t: "kept", n, ...done, out: this.out, lost: this.addresses?.lost() ?? 0 };
    }
    catch (error) { return { t: "no", n, reason: refusalOf(error) }; }
  }
  /** A page of events, newest first, and what is missing from the stretch asked about. Reads only. */
  find(ask: RecorderFind): RecorderToHub {
    try {
      return this.db.transaction((): RecorderToHub => {
        const db = this.db, f = ask.filter, looks = this.options.looksAt ?? RECORDER_LOOKS_AT;
        const newest = (db.prepare("SELECT MAX(id) FROM audit_events").pluck().get() as number | null) ?? 0, high = Math.min(ask.high ?? newest, newest);
        const after: AuditPlace = ask.after ?? { at: Number.MAX_SAFE_INTEGER, id: Number.MAX_SAFE_INTEGER };
        const bind = { ...f, high, afterAt: after.at, afterId: after.id, looks };
        const stretch = "at BETWEEN @from AND @to AND id<=@high AND (at, id) < (@afterAt, @afterId) ORDER BY at DESC, id DESC LIMIT @looks";
        const by = (where: string) => `SELECT at, id FROM (SELECT at, id FROM audit_events WHERE ${where}${stretch})`;
        const looked = f.operation !== null ? by("operation=@operation AND ") : f.target !== null ? by("target=@target AND ")
          : f.person !== null ? `${by("actor=@person AND ")} UNION ${by("target=@person AND ")} ORDER BY at DESC, id DESC LIMIT @looks` : by("");
        const only = [f.class !== null && "e.class=@class", f.action !== null && "e.action=@action", f.result !== null && "e.result=@result", f.person !== null && "@person IN (e.actor, e.target)",
          f.target !== null && "e.target=@target", f.fleet !== null && "(e.fleet=@fleet OR e.actor_kind='member' AND e.actor=@fleet)"].filter(Boolean).join(" AND ");
        const found = db.prepare(`WITH looked AS MATERIALIZED (${looked}) SELECT e.id, e.at, e.class, e.action, e.result, e.reason, e.actor_kind AS actorKind, e.actor, e.target_kind AS targetKind, e.target, e.room, e.fleet,
          e.operation, e.flow, e.affected, e.last_at AS last, e.network FROM looked JOIN audit_events e ON e.id=looked.id ${only ? `WHERE ${only}` : ""} ORDER BY looked.at DESC, looked.id DESC LIMIT ${RECORDER_PAGE.rows + 1}`).all(bind) as FoundEvent[];
        const rows = found.slice(0, RECORDER_PAGE.rows), last = rows.at(-1);
        const stopped = found.length > rows.length ? { at: last!.at, id: last!.id }
          : (db.prepare(`WITH looked AS MATERIALIZED (${looked}) SELECT at, id FROM looked ORDER BY at DESC, id DESC LIMIT 1 OFFSET @looks - 1`).get(bind) as AuditPlace | undefined) ?? null;
        // When it isn't known from when on something is missing, it may be from any time before.
        const gaps = db.prepare(`SELECT reason, class, from_at AS "from", COALESCE(until_at, recorded_at) AS until, missing FROM audit_gaps
          WHERE COALESCE(until_at, recorded_at)>=@from AND COALESCE(from_at, 0)<=@to ORDER BY id DESC LIMIT ${RECORDER_PAGE.gaps + 1}`).all({ from: f.from, to: f.to }) as FoundGap[];
        return { t: "found", n: ask.n, high, rows, after: stopped, since: this.since(), gaps: gaps.slice(0, RECORDER_PAGE.gaps), moreGaps: gaps.length > RECORDER_PAGE.gaps,
          addresses: ask.addresses ? this.addresses?.of(rows) ?? null : null };
      })();
    } catch (error) { return { t: "no", n: ask.n, reason: refusalOf(error) }; }
  }
  /** From when the record is there: the day after the last one that was cleaned up, or its beginning. */
  private since(): number | null {
    const gone = this.db.prepare("SELECT gone_day FROM audit_clean").pluck().get() as number | null | undefined;
    return gone === null || gone === undefined ? this.db.prepare("SELECT MIN(started_at) FROM audit_sources").pluck().get() as number | null : (gone + 1) * DAY_MS;
  }
  /** What was deleted is still in the log beside the file, and maybe in the file, until this has got through; the next round tries again. */
  private flush(): void {
    const [answer] = this.db.pragma("wal_checkpoint(TRUNCATE)") as { busy: number }[];
    this.traces = answer?.busy !== 0;
  }
  /** The most days any of the events stays. */
  private longest(): number { return (this.db.prepare("SELECT MAX(days) FROM audit_keep").pluck().get() as number | null) ?? RECORDER_KEEP_DAYS.least; }
  /** Whether the disk lasts until as many events leave as come in, going by the last week. */
  private outlook(now: number, days: number, start: number | null): { daysLeft: number | null; tight: AuditClass[] } {
    const rows = this.db.prepare("SELECT class, rows FROM audit_room").all() as { class: AuditClass; rows: number }[];
    const tight = rows.filter(r => r.class !== "admin" && r.class !== "refused" && r.rows >= this.room.rows[r.class] * 0.8).map(r => r.class);   // `refused` can't: it has a share a day
    const age = start === null ? 0 : (now - start) / DAY_MS, over = Math.min(7, age);
    if (over < 1) return { daysLeft: null, tight };
    const aDay = (this.db.prepare("SELECT COUNT(*) FROM audit_events WHERE recorded_at>=?").pluck().get(now - over * DAY_MS) as number) / over;
    const space = Math.max(0, this.free() - this.room.keepFree) / EVENT_BYTES, coming = aDay * (days + 1) - rows.reduce((sum, r) => sum + r.rows, 0);
    return { daysLeft: coming <= space ? null : Math.floor(space / aDay), tight };
  }
  /**
   * Periods that nothing in the record is from any more, and nothing will be: a longer one from long ago would go on making
   * a day's share of the room smaller. The first that is left counts for everything before it, whatever the clock says then.
   */
  private retire(today: number): void {
    const db = this.db, oldest = db.prepare("SELECT MIN(at) FROM (SELECT MIN(recorded_at) AS at FROM audit_events UNION ALL SELECT MIN(recorded_at) FROM audit_gaps)").pluck().get() as number | null;
    const gone = db.prepare(`DELETE FROM audit_keep WHERE from_day IN (SELECT from_day FROM audit_keep WHERE from_day < (SELECT MAX(from_day) FROM audit_keep WHERE from_day<=?) ORDER BY from_day LIMIT ?)`)
      .run(oldest === null ? today : Math.min(today, auditDay(oldest)), RECORDER_CLEANING.rows).changes;
    if (gone) db.prepare("UPDATE audit_keep SET from_day=0 WHERE from_day=(SELECT MIN(from_day) FROM audit_keep)").run();
  }
  /** One step for the addresses of events up to `next`, which go now, or else of those that are gone; and for any that is older than an event can be. */
  private forgetAddresses(today: number, next: number | null): boolean | null {
    if (!this.addresses) return false;
    const oldest = next === null ? this.db.prepare("SELECT MIN(id) FROM audit_events").pluck().get() as number | null : null;
    return this.addresses.forget(next ?? (oldest === null ? this.newest() : oldest - 1), (today - this.longest()) * DAY_MS);
  }
  private clean(days: number): Omit<RecorderKept, "t" | "n" | "out" | "lost"> {
    const db = this.db, now = this.now(), today = auditDay(now);
    const latest = db.prepare("SELECT from_day AS day, days FROM audit_keep ORDER BY from_day DESC LIMIT 1").get() as { day: number; days: number } | undefined;
    if (!latest) db.prepare("INSERT INTO audit_keep(from_day, days) VALUES(0, ?)").run(days);
    else if (days < latest.days) db.prepare("INSERT INTO audit_keep(from_day, days) VALUES(?, ?) ON CONFLICT(from_day) DO UPDATE SET days=excluded.days").run(Math.max(today, latest.day) + 1, days);
    else db.prepare("UPDATE audit_keep SET days=? WHERE days<?").run(days, days);

    type State = { seen: number; even: number; run: number; until: number | null; gone: number | null };
    const state = db.prepare("SELECT seen_at AS seen, even_from AS even, run_day AS run, until_day AS until, gone_day AS gone FROM audit_clean").get() as State | undefined
      ?? { seen: now, even: now, run: today, until: null, gone: null };
    if (now - state.seen > RECORDER_CLEANING.evenMs || state.seen - now > RECORDER_CLEANING.backMs) state.even = now;
    state.seen = now;
    const held = now - state.even < RECORDER_CLEANING.settledMs;
    // A run belongs to a day. After a clock that was ahead there is none until tomorrow.
    if (state.run > today) { state.run = today; state.until = null; }
    else if (!held && state.run < today) {
      const first = db.prepare("SELECT MIN(at) FROM (SELECT * FROM (SELECT recorded_at AS at FROM audit_events ORDER BY id LIMIT 1) UNION ALL SELECT * FROM (SELECT recorded_at FROM audit_gaps WHERE open=0 ORDER BY id LIMIT 1))").pluck().get() as number | null;
      state.run = today; state.until = first === null ? null : auditDay(first) + RECORDER_CLEANING.days - 1;
    }
    let more = false, stuck = false;
    if (!held && state.until !== null) {
      const segments = db.prepare("SELECT from_day AS day, days FROM audit_keep ORDER BY from_day DESC").all() as { day: number; days: number }[];
      const until = state.until, over = (at: number): boolean => { const day = auditDay(at); return day <= until && day + segments.find(s => s.day <= day)!.days < today; };
      const old = (rows: { id: number; at: number; class: string }[]) => { const end = rows.findIndex(row => !over(row.at)); return end < 0 ? rows : rows.slice(0, end); };
      const events = old(db.prepare("SELECT id, recorded_at AS at, class FROM audit_events ORDER BY id LIMIT ?").all(RECORDER_CLEANING.rows) as { id: number; at: number; class: string }[]);
      const gaps = events.length ? [] : old(db.prepare("SELECT id, recorded_at AS at, reason AS class FROM audit_gaps WHERE open=0 ORDER BY id LIMIT ?").all(RECORDER_CLEANING.rows) as { id: number; at: number; class: string }[]);
      // Addresses go first. When that fails the events go all the same: how long they stay doesn't depend on another file.
      const waits = this.forgetAddresses(today, events.at(-1)?.id ?? null);
      stuck = waits === null;
      if (waits) events.length = gaps.length = 0;
      if (events.length) {
        db.prepare("DELETE FROM audit_events WHERE id<=?").run(events.at(-1)!.id);
        for (const kind of new Set(events.map(e => e.class))) db.prepare("UPDATE audit_room SET rows=max(0, rows-?) WHERE class=?").run(events.filter(e => e.class === kind).length, kind);
        state.gone = Math.max(state.gone ?? 0, ...events.map(e => auditDay(e.at)));
      } else if (gaps.length) db.prepare("DELETE FROM audit_gaps WHERE open=0 AND id<=?").run(gaps.at(-1)!.id);
      if (events.length || gaps.length) db.prepare(`INSERT INTO audit_cleaned(day, events, gaps, gone_day) VALUES(?,?,?,?) ON CONFLICT(day) DO UPDATE SET events=events+excluded.events, gaps=gaps+excluded.gaps, gone_day=excluded.gone_day`)
        .run(today, events.length, gaps.length, state.gone ?? 0);
      // Then a look at the gaps, and at what is behind them, too.
      more = waits === true || events.length > 0 || gaps.length > 0;
    } else if (!held) {
      // No events to clean up, but addresses may be left from a time when they couldn't be deleted.
      const waits = this.forgetAddresses(today, null);
      stuck = waits === null; more = waits === true;
    }
    if (!held && !more) {
      more = db.prepare(`DELETE FROM audit_sources WHERE id IN (SELECT id FROM audit_sources WHERE id NOT IN (SELECT MAX(id) FROM audit_sources GROUP BY source)
        AND NOT EXISTS (SELECT 1 FROM audit_events e WHERE e.source_id=audit_sources.id) AND NOT EXISTS (SELECT 1 FROM audit_gaps g WHERE g.source_id=audit_sources.id) LIMIT ?)`).run(RECORDER_CLEANING.rows).changes > 0;
    }
    if (!held && !more) this.retire(today);
    db.prepare(`INSERT INTO audit_clean(singleton, seen_at, even_from, run_day, until_day, gone_day) VALUES(1,?,?,?,?,?)
      ON CONFLICT(singleton) DO UPDATE SET seen_at=excluded.seen_at, even_from=excluded.even_from, run_day=excluded.run_day, until_day=excluded.until_day, gone_day=excluded.gone_day`)
      .run(state.seen, state.even, state.run, state.until, state.gone);
    const start = db.prepare("SELECT MIN(started_at) FROM audit_sources").pluck().get() as number | null, oldest = db.prepare("SELECT MIN(recorded_at) FROM audit_events").pluck().get() as number | null;
    // No event has a code that was last used before the oldest one was stored, nor before today with none left. The day a
    // code was used and the day its event was stored can be two, around midnight.
    return { more, held, stuck, ...(more ? { daysLeft: null, tight: [] } : this.outlook(now, days, start)), since: this.since(), unused: held || more ? 0 : Math.max(0, (oldest === null ? today : Math.min(today, auditDay(oldest))) - 1) };
  }
  /** The highest number an event has had. */
  newest(): number { return (this.db.prepare("SELECT seq FROM sqlite_sequence WHERE name='audit_events'").pluck().get() as number | undefined) ?? 0; }
  get leftOut(): readonly AuditClass[] { return this.out; }
  ready(): RecorderToHub { return { t: "ready", v: RECORDER_PROTOCOL, cursors: this.cursors() }; }
  close(): void { this.addresses?.close(); this.db.close(); }
}
