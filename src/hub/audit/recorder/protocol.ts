/**
 * M-5864 (docs/design: hub-audit, step 2a): what the Hub and its audit recorder say to each other. The recorder is a
 * process of its own with a database of its own; it never opens the Hub's. The Hub sends one batch at a time down the
 * recorder's standard input, and nothing more until that one is answered, so the pipe can never hold more than a batch.
 *
 * An event is a closed shape: codes, listed words and ids this Hub made. The recorder checks it again before it stores
 * anything, and an answer never repeats a value.
 */
export const RECORDER_PROTOCOL = 1;
/** Fable, M-5857: a batch is at most 128 rows or 128 KiB, and waits at most a second. */
export const RECORDER_LIMITS = Object.freeze({ rows: 128, bytes: 128 * 1024, flushMs: 1_000, gaps: 8 });
/** M-5865: no event leaves the record before this many full days (UTC), whatever the Hub's own setting says. */
export const RECORDER_KEEP_DAYS = Object.freeze({ least: 90, most: 3_650 });

/** At most this many rows go in one commit, of whatever kind. */
export const RECORDER_CLEANING_ROWS = 500;

export const AUDIT_SOURCES = Object.freeze(["chain", "pending", "denials"] as const);
/** `chain`: the Hub's own hash-chained audit. `pending`: events that wait for the recorder (audit/pending.ts).
 * `denials`: summaries of refused attempts by strangers, never in the Hub's database (audit/denials.ts). */
export type AuditSource = (typeof AUDIT_SOURCES)[number];
/**
 * What is left out when room is short, the last of these first: `refused` (what strangers can cause), then `activity`,
 * then `access`. Never `admin`: that waits in the Hub until there is room.
 */
export const AUDIT_CLASSES = Object.freeze(["admin", "access", "activity", "refused"] as const);
export type AuditClass = (typeof AUDIT_CLASSES)[number];
export const AUDIT_ACTOR_KINDS = Object.freeze(["person", "member", "local-host", "system", "unknown"] as const);
export type AuditActorKind = (typeof AUDIT_ACTOR_KINDS)[number];
export const AUDIT_TARGET_KINDS = Object.freeze(["person", "agent", "grant", "device", "team", "share", "session", "settings"] as const);
export type AuditTargetKind = (typeof AUDIT_TARGET_KINDS)[number];
/** From what kind of network a refused attempt came. Never which one. */
export const AUDIT_NETWORKS = Object.freeze(["this-computer", "office", "cloudflare", "public", "unknown"] as const);
export type AuditNetwork = (typeof AUDIT_NETWORKS)[number];
const RESULTS = Object.freeze(["allowed", "denied", "held", "completed"] as const);
/**
 * Why a stretch of the record isn't there. `purged`: the Hub's own retention removed it first. `restored`: the Hub's
 * database is another one than before (a backup put back), and what it says may repeat or contradict what is recorded.
 * `unstorable`: a row that doesn't fit the closed shape. `shed`: left out for want of room. `restarted`: the Hub started
 * again, and what it had noted about refused attempts since the last sign of life is unknown.
 */
export const AUDIT_GAP_REASONS = Object.freeze(["purged", "restored", "unstorable", "shed", "restarted"] as const);
export type AuditGapReason = (typeof AUDIT_GAP_REASONS)[number];

export interface AuditEvent {
  readonly sequence: number;
  readonly at: number;
  readonly class: AuditClass;
  readonly action: string;
  readonly result: (typeof RESULTS)[number];
  readonly reason: string | null;
  readonly actorKind: AuditActorKind;
  /** A person's code or a Fleet's id. */
  readonly actor: string | null;
  readonly targetKind: AuditTargetKind | null;
  readonly target: string | null;
  readonly room: string | null;
  readonly fleet: string | null;
  /** Keyed codes: the same request, and the same message, have the same code. They open nothing. */
  readonly operation: string | null;
  readonly flow: string | null;
  readonly affected: number;
  /** For a summary: the time of its last one, and the kind of network they came from. */
  readonly last: number | null;
  readonly network: AuditNetwork | null;
}
/** `first` to `last` of a source aren't in the record: `missing` rows, 0 when nobody can tell. */
export interface AuditGap { readonly reason: AuditGapReason; readonly first: number; readonly last: number; readonly missing: number }

/**
 * `whole`: once this message is stored, no refused attempt from before this time is missing any more, although the Hub
 * keeps them in memory first. What a Hub that stops may take with it starts there. Null: nobody can say yet.
 */
export interface RecorderBatch {
  readonly t: "batch";
  readonly n: number;
  readonly source: AuditSource;
  readonly whole: number | null;
  /** One life of a source's numbering. A restored or replaced Hub database starts a new one. */
  readonly generation: string;
  /** The first batch of a generation makes it known. */
  readonly fresh: boolean;
  /** Everything up to `from` is recorded already; this batch brings the record up to `to`. */
  readonly from: number;
  readonly to: number;
  /** Which row `to` was, to recognise the source again. */
  readonly mark: string | null;
  readonly events: readonly AuditEvent[];
  readonly gaps: readonly AuditGap[];
}
export type HubToRecorder =
  | { readonly t: "open"; readonly v: number; readonly home: string; readonly file: string }
  | RecorderBatch
  | { readonly t: "beat"; readonly n: number; readonly whole: number | null }
  /** How many full days events stay, and one small step of cleaning up. */
  | { readonly t: "keep"; readonly n: number; readonly days: number };
export interface RecorderCursor { readonly source: AuditSource; readonly generation: string; readonly sequence: number; readonly mark: string | null }
/** `mismatch`: not the batch that comes next. `busy`, `full`, `storage`: not stored, try again. `invalid`: this batch can never be stored. */
export type RecorderRefusal = "mismatch" | "busy" | "full" | "storage" | "invalid";
export type RecorderToHub =
  | { readonly t: "ready"; readonly v: number; readonly cursors: readonly RecorderCursor[] }
  | { readonly t: "failed"; readonly reason: "path" | "newer" | "storage" }
  /** `out`: the classes that are left out at the moment. */
  | { readonly t: "ack"; readonly n: number; readonly out: readonly AuditClass[] }
  | RecorderKept
  | { readonly t: "no"; readonly n: number; readonly reason: RecorderRefusal };
/**
 * `more`: another step is waiting. `since`: from when the record is there, null while it is empty. `unused`: a person's
 * code last used before this day (days since 1970) is in no event any more. `held`: no cleaning up until the computer's
 * clock has gone on evenly for a day. `daysLeft`: the disk is full in so many days, before old events make room for new ones;
 * null when it lasts, or when nobody can tell yet. `tight`: the classes that have used most of their room.
 */
export interface RecorderKept {
  readonly t: "kept"; readonly n: number; readonly out: readonly AuditClass[]; readonly more: boolean;
  readonly since: number | null; readonly unused: number; readonly held: boolean;
  readonly daysLeft: number | null; readonly tight: readonly AuditClass[];
}

const HEADER = 4;
/** Room for a batch's own fields around its events. */
const FRAME_MAX = RECORDER_LIMITS.bytes + 4_096;
export function encodeFrame(message: HubToRecorder | RecorderToHub): Buffer {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  if (body.length > FRAME_MAX) throw new Error("audit recorder: frame too large");
  const out = Buffer.allocUnsafe(HEADER + body.length);
  out.writeUInt32BE(body.length, 0);
  body.copy(out, HEADER);
  return out;
}
/** Whole messages out of a pipe's pieces. Throws on anything that isn't one of ours; the pipe is of no use after that. */
export class FrameReader {
  private held: Buffer = Buffer.alloc(0);
  push(piece: Buffer): unknown[] {
    this.held = this.held.length ? Buffer.concat([this.held, piece]) : piece;
    const out: unknown[] = [];
    let at = 0;
    while (this.held.length - at >= HEADER) {
      const size = this.held.readUInt32BE(at);
      if (size === 0 || size > FRAME_MAX) throw new Error("audit recorder: bad frame");
      if (this.held.length - at - HEADER < size) break;
      let message: unknown;
      try { message = JSON.parse(this.held.toString("utf8", at + HEADER, at + HEADER + size)); }
      catch { throw new Error("audit recorder: bad frame"); }
      out.push(message);
      at += HEADER + size;
    }
    this.held = Buffer.from(this.held.subarray(at));
    return out;
  }
}

export const isCode = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{32}$/.test(value);
export const isId = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
const isAction = (value: unknown): value is string => typeof value === "string" && /^[a-z][a-z0-9.-]{0,63}$/.test(value);
const isReason = (value: unknown): value is string => typeof value === "string" && /^[a-z][a-z0-9-]{0,63}$/.test(value);
const isCount = (value: unknown, least: number): value is number => Number.isSafeInteger(value) && (value as number) >= least;
const among = (list: readonly string[], value: unknown): boolean => typeof value === "string" && list.includes(value);
const nullOr = (value: unknown, test: (value: unknown) => boolean): boolean => value === null || test(value);
/** Exactly these fields, no more and no fewer. */
const shape = (value: unknown, fields: readonly string[]): value is Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return keys.length === fields.length && fields.every(field => Object.hasOwn(value, field));
};
const EVENT = ["sequence", "at", "class", "action", "result", "reason", "actorKind", "actor", "targetKind", "target", "room", "fleet", "operation", "flow", "affected", "last", "network"];
export function isAuditEvent(value: unknown): value is AuditEvent {
  return shape(value, EVENT) && isCount(value.sequence, 1) && isCount(value.at, 0) && among(AUDIT_CLASSES, value.class) && isAction(value.action)
    && among(RESULTS, value.result) && nullOr(value.reason, isReason) && among(AUDIT_ACTOR_KINDS, value.actorKind)
    && (value.actorKind === "person" ? isCode(value.actor) : value.actorKind === "member" ? nullOr(value.actor, isId) : value.actor === null)
    && (value.target === null || value.targetKind !== null) && nullOr(value.targetKind, kind => among(AUDIT_TARGET_KINDS, kind))
    && nullOr(value.target, value.targetKind === "person" ? isCode : isId)
    && nullOr(value.room, isId) && nullOr(value.fleet, isId) && nullOr(value.operation, isCode) && nullOr(value.flow, isCode) && isCount(value.affected, 1)
    && nullOr(value.last, last => isCount(last, value.at as number)) && nullOr(value.network, network => among(AUDIT_NETWORKS, network));
}
const isGap = (value: unknown): value is AuditGap => shape(value, ["reason", "first", "last", "missing"]) && among(AUDIT_GAP_REASONS, value.reason)
  && isCount(value.first, 1) && isCount(value.last, value.first as number) && isCount(value.missing, 0);
export const isWhole = (value: unknown): value is number | null => value === null || isCount(value, 0);
export function isRecorderBatch(value: unknown): value is RecorderBatch {
  if (!shape(value, ["t", "n", "source", "generation", "fresh", "from", "to", "mark", "events", "gaps", "whole"])) return false;
  const { from, to, events, gaps } = value;
  if (value.t !== "batch" || !isCount(value.n, 1) || !among(AUDIT_SOURCES, value.source) || !isId(value.generation) || typeof value.fresh !== "boolean"
    || !isCount(from, 0) || !isCount(to, value.fresh ? from : from + 1) || !nullOr(value.mark, isCode) || !isWhole(value.whole)
    || !Array.isArray(events) || events.length > RECORDER_LIMITS.rows || !events.every(isAuditEvent) || !Array.isArray(gaps) || gaps.length > RECORDER_LIMITS.gaps || !gaps.every(isGap)) return false;
  let last = from;
  for (const event of events) { if (event.sequence <= last || event.sequence > to) return false; last = event.sequence; }
  return true;
}
const isCursor = (value: unknown): value is RecorderCursor => shape(value, ["source", "generation", "sequence", "mark"]) && among(AUDIT_SOURCES, value.source)
  && isId(value.generation) && isCount(value.sequence, 0) && nullOr(value.mark, isCode);
const isOut = (value: unknown): boolean => Array.isArray(value) && value.length < AUDIT_CLASSES.length && value.every(kind => kind !== "admin" && among(AUDIT_CLASSES, kind));
export const isKeepDays = (value: unknown): value is number => isCount(value, RECORDER_KEEP_DAYS.least) && value <= RECORDER_KEEP_DAYS.most;
/** The recorder's answer, or null: the Hub believes nothing else. */
export function readRecorderAnswer(value: unknown): RecorderToHub | null {
  if (shape(value, ["t", "v", "cursors"]) && value.t === "ready" && value.v === RECORDER_PROTOCOL && Array.isArray(value.cursors)
    && value.cursors.length <= AUDIT_SOURCES.length && value.cursors.every(isCursor) && new Set(value.cursors.map(cursor => (cursor as RecorderCursor).source)).size === value.cursors.length) return value as unknown as RecorderToHub;
  if (shape(value, ["t", "reason"]) && value.t === "failed" && among(["path", "newer", "storage"], value.reason)) return value as unknown as RecorderToHub;
  if (shape(value, ["t", "n", "out"]) && value.t === "ack" && isCount(value.n, 1) && isOut(value.out)) return value as unknown as RecorderToHub;
  if (shape(value, ["t", "n", "out", "more", "since", "unused", "held", "daysLeft", "tight"]) && value.t === "kept" && isCount(value.n, 1) && isOut(value.out) && typeof value.more === "boolean"
    && nullOr(value.since, since => isCount(since, 0)) && isCount(value.unused, 0) && typeof value.held === "boolean"
    && nullOr(value.daysLeft, days => isCount(days, 0)) && isOut(value.tight)) return value as unknown as RecorderToHub;
  if (shape(value, ["t", "n", "reason"]) && value.t === "no" && isCount(value.n, 1) && among(["mismatch", "busy", "full", "storage", "invalid"], value.reason)) return value as unknown as RecorderToHub;
  return null;
}
