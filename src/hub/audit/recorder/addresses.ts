/**
 * M-5866: the full addresses, in the recorder's process: one file for each time the switch is on. Nothing here can hold up
 * or undo the record: an address that can't be stored is counted and left out, the event stays.
 *
 * An event is on the disk before its addresses, and its addresses go before it does. A row says which event it belongs to
 * by number and time, so that after a record was put back from a backup no address ends up with somebody else's event.
 */
import Database from "better-sqlite3";
import { join } from "node:path";
import { addressFile } from "../addresses.js";
import { privateRecordFile } from "./private-file.js";
import type { AuditClass, EventAddress, FoundAddress } from "./protocol.js";

const DAY_MS = 86_400_000;
/**
 * How many a day, each kind for itself, coming in evenly; `burst` at once at most. A flood of strangers uses up what
 * strangers have, for some minutes: never what is there for attempts on a known account, or for sign-ins.
 */
export const ADDRESS_ROOM = Object.freeze({ strangers: 10_989, known: 10_989, "signed-in": 21_978, burst: 1_000 });
type Kind = "strangers" | "known" | "signed-in";
export interface StoredEvent { readonly sequence: number; readonly id: number; readonly at: number; readonly class: AuditClass; readonly known: boolean }
const kindOf = (event: StoredEvent): Kind => event.class !== "refused" ? "signed-in" : event.known ? "known" : "strangers";
/** Rows in one step of cleaning up, and how long emptying a file may take before it is deleted as it is. */
const STEP = 2_000, EMPTY_MS = 2_000;

const SCHEMA = `
  CREATE TABLE addresses (event INTEGER NOT NULL, nr INTEGER NOT NULL, at INTEGER NOT NULL, recorded_at INTEGER NOT NULL, seen TEXT, told TEXT, count INTEGER NOT NULL, why TEXT,
    PRIMARY KEY(event, nr)) WITHOUT ROWID;
  CREATE INDEX addresses_recorded ON addresses(recorded_at);
  CREATE TABLE room (kind TEXT PRIMARY KEY, left REAL NOT NULL, at INTEGER NOT NULL);
  PRAGMA user_version = 1;
`;
export class RecorderAddresses {
  private db: Database.Database | null = null;
  private gone = 0;
  /** `newest`: the highest number the record has given out: rows beyond it belong to another record. */
  constructor(private readonly home: string, readonly epoch: string, private readonly newest: () => number, private readonly now: () => number = Date.now) {}

  private open(): Database.Database {
    if (this.db) return this.db;
    privateRecordFile(this.home, addressFile(this.epoch));
    const db = new Database(join(this.home, addressFile(this.epoch)), { fileMustExist: true });
    try {
      // One connection, and no log file beside it that would keep what was deleted.
      db.pragma("busy_timeout = 1000"); db.pragma("journal_mode = DELETE"); db.pragma("synchronous = FULL"); db.pragma("cache_size = -512");
      db.pragma("secure_delete = ON");
      if (Number(db.pragma("secure_delete", { simple: true })) !== 1) throw new Error("secure_delete");
      const version = Number(db.pragma("user_version", { simple: true }));
      if (version === 0) db.transaction(() => db.exec(SCHEMA)).immediate(); else if (version !== 1) throw new Error("newer");
      db.prepare("DELETE FROM addresses WHERE event>?").run(this.newest());
    } catch (error) { db.close(); throw error; }
    return this.db = db;
  }
  private use<T>(work: (db: Database.Database) => T): T | null {
    try { return work(this.open()); } catch { this.close(); return null; }
  }
  /** How many this kind may still have now. */
  private left(db: Database.Database, kind: Kind, at: number): number {
    const row = db.prepare("SELECT left, at FROM room WHERE kind=?").get(kind) as { left: number; at: number } | undefined;
    return row ? Math.min(ADDRESS_ROOM.burst, row.left + Math.max(0, at - row.at) * ADDRESS_ROOM[kind] / DAY_MS) : ADDRESS_ROOM.burst;
  }
  /** The events are recorded. `room`: whether the disk has some for this. */
  add(events: readonly StoredEvent[], addresses: readonly EventAddress[], room: boolean): void {
    if (!addresses.length) return;
    const at = this.now(), byEvent = new Map(events.map(event => [event.sequence, event]));
    const done = this.use(db => db.transaction(() => {
      const put = db.prepare("INSERT OR IGNORE INTO addresses(event, nr, at, recorded_at, seen, told, count, why) VALUES(?,?,?,?,?,?,?,?)");
      const left = new Map<Kind, number>(), nr = new Map<number, number>(), short = new Map<number, number>();
      for (const a of addresses) {
        const event = byEvent.get(a.sequence);
        if (!event) continue;   // left out for want of room, so its addresses are too
        const kind = kindOf(event), have = left.get(kind) ?? this.left(db, kind, at), n = (nr.get(event.id) ?? 0) + 1;
        if (a.seen !== null && (!room || have < 1)) { left.set(kind, have); short.set(event.id, (short.get(event.id) ?? 0) + a.count); continue; }
        nr.set(event.id, n);
        left.set(kind, a.seen === null ? have : have - 1);
        put.run(event.id, n, event.at, at, a.seen, a.told, a.count, a.seen === null ? "more" : null);
      }
      for (const event of events) if (short.has(event.id)) put.run(event.id, 0, event.at, at, null, null, short.get(event.id)!, "limit");
      for (const [kind, some] of left) db.prepare("INSERT INTO room(kind, left, at) VALUES(?,?,?) ON CONFLICT(kind) DO UPDATE SET left=excluded.left, at=excluded.at").run(kind, some, at);
      return true;
    }).immediate());
    if (!done) this.gone += addresses.length;
  }
  /** Null when they can't be read. */
  of(events: readonly { readonly id: number; readonly at: number }[]): FoundAddress[] | null {
    return this.use(db => {
      const get = db.prepare("SELECT event AS id, seen, told, count, why FROM addresses WHERE event=? AND at=? ORDER BY nr LIMIT 6");
      return events.flatMap(event => get.all(event.id, event.at) as FoundAddress[]);
    });
  }
  /** One step: those of events up to `event`, which go next, and those stored before `recordedBefore`, whatever became of their event. True when there may be more; null when it failed, so that nobody takes that for done. */
  forget(event: number, recordedBefore: number): boolean | null {
    return this.use(db => {
      const first = db.prepare("DELETE FROM addresses WHERE (event, nr) IN (SELECT event, nr FROM addresses WHERE event<=? ORDER BY event, nr LIMIT ?)").run(event, STEP).changes;
      const old = db.prepare("DELETE FROM addresses WHERE (event, nr) IN (SELECT event, nr FROM addresses WHERE recorded_at<? ORDER BY recorded_at LIMIT ?)").run(recordedBefore, STEP).changes;
      return first === STEP || old === STEP;
    });
  }
  /** Addresses that couldn't be stored since this was last asked. */
  lost(): number { const gone = this.gone; this.gone = 0; return gone; }
  /** Turned off: the file is deleted next. Overwriting it first is as good as it gets within a moment. */
  empty(clock: () => number = () => performance.now()): void {
    const until = clock() + EMPTY_MS;
    this.use(db => { const some = db.prepare("DELETE FROM addresses WHERE (event, nr) IN (SELECT event, nr FROM addresses LIMIT ?)"); while (some.run(STEP).changes && clock() < until) { /* the next few */ } return true; });
    this.close();
  }
  close(): void { const db = this.db; this.db = null; try { db?.close(); } catch { /* nothing is held in it */ } }
}
