/**
 * M-5864: what goes to the recorder next. Reads committed rows by their number, a short query at a time, so nothing holds
 * an old state of the Hub's database open; the projection (projection.ts) decides what of a row leaves.
 *
 * A source is its numbering. The recorder says how far it has come and which row that was; when the Hub's database has
 * another row there, or none so far yet, it is not the database the recorder knew (a backup was put back). Then a new
 * generation starts from the first row that is there, and says so. Some events may be recorded twice that way, none is
 * left out.
 */
import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { AUDIT_SOURCES, RECORDER_LIMITS, isAuditEvent, type AuditEvent, type AuditGap, type AuditSource, type RecorderBatch, type RecorderCursor } from "./protocol.js";
import { CHAIN_COLUMNS, PENDING_COLUMNS, projectChainRow, projectPendingRow, type AuditCodes, type ChainRow, type DroppedField, type PendingRow } from "./projection.js";
import type { HubAuditPeople } from "./people.js";

interface Position { generation: string; sequence: number; mark: string | null; fresh: boolean; restored: boolean }
export type HandoverBatch = Omit<RecorderBatch, "n"> & { /** There may be more right behind it. */ readonly full: boolean };
const DAY_MS = 86_400_000;
/** A change that is recorded once only (`once_key`) keeps its row this long, in case the Hub sees the change again. */
const ONCE_DAYS = 30, RECLAIM_ROWS = 500;

export class HubAuditHandover {
  private readonly at = new Map<AuditSource, Position>();
  private readonly dropped = new Map<DroppedField, number>();
  private readonly chainRows: Database.Statement;
  private readonly pendingRows: Database.Statement;
  private readonly chainId: Database.Statement;
  private readonly pendingId: Database.Statement;
  private readonly pendingBefore: Database.Statement;
  private readonly chainEnd: Database.Statement;
  private readonly pendingEnd: Database.Statement;
  private readonly reclaim: Database.Statement;

  constructor(db: Database.Database, private readonly people: Pick<HubAuditPeople, "code" | "together">, private readonly codeOf: AuditCodes["of"], private readonly now: () => number = Date.now) {
    this.chainRows = db.prepare(`SELECT ${CHAIN_COLUMNS} FROM hub_audit WHERE sequence > ? ORDER BY sequence LIMIT ${RECORDER_LIMITS.rows}`);
    this.pendingRows = db.prepare(`SELECT ${PENDING_COLUMNS} FROM hub_audit_pending WHERE sequence > ? ORDER BY sequence LIMIT ${RECORDER_LIMITS.rows}`);
    this.chainId = db.prepare("SELECT id FROM hub_audit WHERE sequence = ?").pluck();
    this.pendingId = db.prepare("SELECT id FROM hub_audit_pending WHERE sequence = ?").pluck();
    this.pendingBefore = db.prepare("SELECT 1 FROM hub_audit_pending WHERE sequence < ? LIMIT 1").pluck();
    this.chainEnd = db.prepare("SELECT MAX(sequence) FROM hub_audit_head").pluck();
    this.pendingEnd = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'hub_audit_pending'").pluck();
    this.reclaim = db.prepare(`DELETE FROM hub_audit_pending WHERE sequence IN
      (SELECT sequence FROM hub_audit_pending WHERE sequence < ? AND (once_key IS NULL OR at < ?) ORDER BY sequence LIMIT ${RECLAIM_ROWS})`);
  }

  /** The recorder has just started and says where it is. */
  attach(cursors: readonly RecorderCursor[]): void {
    this.at.clear();
    for (const source of AUDIT_SOURCES) {
      const cursor = cursors.find(known => known.source === source);
      if (!cursor) { this.at.set(source, { generation: randomUUID(), sequence: 0, mark: null, fresh: true, restored: false }); continue; }
      const end = ((source === "chain" ? this.chainEnd : this.pendingEnd).get() as number | null | undefined) ?? 0;
      const id = (source === "chain" ? this.chainId : this.pendingId).get(cursor.sequence) as string | undefined;
      // The row itself may be gone by now (retention): its number is what is left to compare then. In the pending table that
      // row is the one kept to recognise the database by. Gone, with rows before it still there, the numbers may have been
      // given out again after a backup was put back: then those rows count as new, or they would go without being recorded.
      const unsure = source === "pending" && id === undefined && this.pendingBefore.get(cursor.sequence) !== undefined;
      // A row that is there has to be the one the recorder means. Without a mark nobody can tell, so that counts as new too.
      const recognised = id !== undefined && cursor.mark !== null && this.codeOf("mark", id) === cursor.mark;
      const same = cursor.sequence <= end && !unsure && (id === undefined || recognised);
      this.at.set(source, same ? { generation: cursor.generation, sequence: cursor.sequence, mark: cursor.mark, fresh: false, restored: false }
        : { generation: randomUUID(), sequence: 0, mark: null, fresh: true, restored: true });
      // The answer to the last batch may have been lost with the process that waited for it. Only with the row recognised:
      // without it nobody can say that these rows are the recorded ones.
      if (source === "pending" && same && recognised) this.release(cursor.sequence);
    }
  }

  /** The next batch of a source, or null when the recorder has everything. Asking again before `delivered` gives the same rows. */
  next(source: AuditSource): HandoverBatch | null {
    const from = this.at.get(source);
    if (!from) throw new Error("Hub audit: the recorder has not said where it is");
    const rows = (source === "chain" ? this.chainRows : this.pendingRows).all(from.sequence) as (ChainRow | PendingRow)[];
    if (!rows.length) return null;
    return this.people.together(() => {
      const events: AuditEvent[] = [], gaps: AuditGap[] = [], codes: AuditCodes = { person: id => this.people.code(id), of: this.codeOf };
      if (from.restored) gaps.push({ reason: "restored", first: 1, last: 1, missing: 0 });
      let to = from.sequence, mark = from.mark, bytes = 0, full = rows.length === RECORDER_LIMITS.rows;
      for (const row of rows) {
        const lost: DroppedField[] = [], hole = row.sequence > to + 1, drop = (field: DroppedField): void => { lost.push(field); };
        const event = source === "chain" ? projectChainRow(row as ChainRow, codes, drop) : projectPendingRow(row as PendingRow, codes, drop);
        const stored = isAuditEvent(event), size = stored ? JSON.stringify(event).length + 1 : 0;   // codes and ids: one byte a character
        if (bytes + size > RECORDER_LIMITS.bytes || gaps.length + Number(hole) + Number(!stored) > RECORDER_LIMITS.gaps) { full = true; break; }
        if (hole) gaps.push({ reason: "purged", first: to + 1, last: row.sequence - 1, missing: row.sequence - to - 1 });
        if (stored) events.push(event); else gaps.push({ reason: "unstorable", first: row.sequence, last: row.sequence, missing: 1 });
        for (const field of lost) this.dropped.set(field, (this.dropped.get(field) ?? 0) + 1);
        bytes += size; to = row.sequence; mark = this.codeOf("mark", row.id);
      }
      return { t: "batch", source, generation: from.generation, fresh: from.fresh, from: from.sequence, to, mark, events, gaps, full };
    });
  }

  /**
   * The recorder has this batch on its disk. Only now what waited here may go, except its last row: that one shows after a
   * restart that it is still the same database.
   */
  delivered(batch: Pick<RecorderBatch, "source" | "generation" | "from" | "to" | "mark">): void {
    const from = this.at.get(batch.source);
    if (!from || from.generation !== batch.generation || from.sequence !== batch.from) throw new Error("Hub audit: an answer for another batch");
    this.at.set(batch.source, { generation: batch.generation, sequence: batch.to, mark: batch.mark, fresh: false, restored: false });
    if (batch.source === "pending") this.release(batch.to);
  }
  private release(recordedTo: number): void {
    const before = this.now() - ONCE_DAYS * DAY_MS;
    while (this.reclaim.run(recordedTo, before).changes === RECLAIM_ROWS) { /* the next few */ }
  }
  /** How far a source is recorded; undefined while nobody knows. */
  recordedTo(source: AuditSource): number | undefined { return this.at.get(source)?.sequence; }
  /** Fields that were left out because no list has them. A number per field, never the value. */
  droppedFields(): Readonly<Record<string, number>> { return Object.fromEntries(this.dropped); }
}
