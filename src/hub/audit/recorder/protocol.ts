/**
 * M-5864 (docs/design: hub-audit, step 2a): what the Hub and its audit recorder say to each other. The recorder is a
 * process of its own with a database of its own; it never opens the Hub's. The Hub sends one batch at a time down the
 * recorder's standard input, and nothing more until that one is answered, so the pipe can never hold more than a batch.
 *
 * An event is a closed shape: codes, listed words and ids this Hub made. The recorder checks it again before it stores
 * anything, and an answer never repeats a value.
 */
import { isIP } from "node:net";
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
/**
 * M-5866, only while the Hub host's owner has it on: where an event of this batch came from. `seen`: the connection's own
 * address; `told`: what a tunnel near the Hub says. Of a refused attempt an IPv6 address is its /64. With `seen` null:
 * `count` more attempts, from further addresses.
 */
export interface EventAddress { readonly sequence: number; readonly seen: string | null; readonly told: string | null; readonly count: number }
/** At most so many addresses for one event; what is behind them is one number. */
export const EVENT_ADDRESSES = 4;
/** `why`, when no address is there: `more` than an event has room for, or the `limit` of how many are stored. */
export interface FoundAddress { readonly id: number; readonly seen: string | null; readonly told: string | null; readonly count: number; readonly why: "more" | "limit" | null }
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
  readonly addresses: readonly EventAddress[];
  readonly gaps: readonly AuditGap[];
}
export type HubToRecorder =
  | { readonly t: "open"; readonly v: number; readonly home: string; readonly file: string; readonly addresses: string | null }
  | RecorderBatch
  | { readonly t: "beat"; readonly n: number; readonly whole: number | null }
  /** How many full days events stay, and one small step of cleaning up. */
  | { readonly t: "keep"; readonly n: number; readonly days: number }
  /** Which file addresses go to from now on; null: none, and the one before is closed when this is answered. */
  | { readonly t: "addresses"; readonly n: number; readonly epoch: string | null }
  | RecorderFind;
export interface RecorderCursor { readonly source: AuditSource; readonly generation: string; readonly sequence: number; readonly mark: string | null }
/** `mismatch`: not the batch that comes next. `busy`, `full`, `storage`: not stored, try again. `invalid`: this batch can never be stored. */
export type RecorderRefusal = "mismatch" | "busy" | "full" | "storage" | "invalid";
export type RecorderToHub =
  | { readonly t: "ready"; readonly v: number; readonly cursors: readonly RecorderCursor[] }
  | { readonly t: "failed"; readonly reason: "path" | "newer" | "storage" }
  /** `out`: the classes that are left out at the moment. */
  | { readonly t: "ack"; readonly n: number; readonly out: readonly AuditClass[] }
  | RecorderKept
  | RecorderFound
  | { readonly t: "no"; readonly n: number; readonly reason: RecorderRefusal };
/** M-5866: a page of the record. At most this many events, over at most this many days. */
export const RECORDER_PAGE = Object.freeze({ rows: 50, days: 31, gaps: 20 });
/** What to look for: a stretch of time, and nothing but listed words, codes and ids. `person`: the one who did it or whom it was about. */
export interface AuditFilter {
  readonly from: number; readonly to: number;
  readonly class: AuditClass | null; readonly action: string | null; readonly result: AuditEvent["result"] | null;
  readonly person: string | null; readonly target: string | null; readonly fleet: string | null; readonly operation: string | null;
}
/** A place in the record, going back in time. */
export interface AuditPlace { readonly at: number; readonly id: number }
/** `high`: the newest event the first page saw; later ones don't move the pages. `addresses`: whoever asks may see them. */
export interface RecorderFind { readonly t: "find"; readonly n: number; readonly filter: AuditFilter; readonly high: number | null; readonly after: AuditPlace | null; readonly addresses: boolean }
export type FoundEvent = Omit<AuditEvent, "sequence"> & { readonly id: number };
/** Why some of this stretch isn't in the record, and when that was, as far as it is known. */
export interface FoundGap { readonly reason: AuditGapReason; readonly class: AuditClass | null; readonly from: number | null; readonly until: number; readonly missing: number }
/** `after`: where to go on, null at the end. With few or no rows there may still be more: only so many events are looked at in one go. */
export interface RecorderFound {
  readonly t: "found"; readonly n: number; readonly high: number; readonly rows: readonly FoundEvent[]; readonly after: AuditPlace | null;
  readonly since: number | null; readonly gaps: readonly FoundGap[]; readonly moreGaps: boolean;
  /** Only when asked for. Null: none are kept, or they can't be read now. */
  readonly addresses: readonly FoundAddress[] | null;
}
/**
 * `more`: another step is waiting. `since`: from when the record is there, null while it is empty. `unused`: a person's
 * code last used before this day (days since 1970) is in no event any more. `held`: no cleaning up until the computer's
 * clock has gone on evenly for a day. `daysLeft`: the disk is full in so many days, before old events make room for new ones;
 * null when it lasts, or when nobody can tell yet. `tight`: the classes that have used most of their room. `lost`: addresses
 * that couldn't be stored since the last answer. `stuck`: addresses that were due couldn't be deleted; the next step tries
 * again, also those of events that are gone.
 */
export interface RecorderKept {
  readonly t: "kept"; readonly n: number; readonly out: readonly AuditClass[]; readonly more: boolean;
  readonly since: number | null; readonly unused: number; readonly held: boolean; readonly stuck: boolean;
  readonly daysLeft: number | null; readonly tight: readonly AuditClass[]; readonly lost: number;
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
const isNetwork = (value: unknown): value is string => typeof value === "string" && value.length <= 45 && (isIP(value) !== 0 && !value.includes("%") || /^[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){3}::\/64$/.test(value));
const isAddressPair = (seen: unknown, told: unknown): boolean => seen === null ? told === null : isNetwork(seen) && nullOr(told, isNetwork);
const isEventAddress = (value: unknown): value is EventAddress => shape(value, ["sequence", "seen", "told", "count"]) && isCount(value.sequence, 1) && isAddressPair(value.seen, value.told) && isCount(value.count, 1);
const isFoundAddress = (value: unknown): value is FoundAddress => shape(value, ["id", "seen", "told", "count", "why"]) && isCount(value.id, 1) && isAddressPair(value.seen, value.told) && isCount(value.count, 1)
  && (value.seen === null ? among(["more", "limit"], value.why) : value.why === null);
const isPlace = (value: unknown): value is AuditPlace => shape(value, ["at", "id"]) && isCount(value.at, 0) && isCount(value.id, 1);
export function isAuditFilter(value: unknown): value is AuditFilter {
  return shape(value, ["from", "to", "class", "action", "result", "person", "target", "fleet", "operation"]) && isCount(value.from, 0) && isCount(value.to, value.from)
    && value.to - value.from <= RECORDER_PAGE.days * 86_400_000 && nullOr(value.class, kind => among(AUDIT_CLASSES, kind)) && nullOr(value.action, isAction)
    && nullOr(value.result, result => among(RESULTS, result)) && nullOr(value.person, isCode) && nullOr(value.target, isId) && nullOr(value.fleet, isId) && nullOr(value.operation, isCode);
}
export const isRecorderFind = (value: unknown): value is RecorderFind => shape(value, ["t", "n", "filter", "high", "after", "addresses"]) && value.t === "find" && typeof value.addresses === "boolean" && isCount(value.n, 1)
  && isAuditFilter(value.filter) && nullOr(value.high, high => isCount(high, 0)) && nullOr(value.after, isPlace);
/** The same closed shape as an event that comes in, with the record's own number instead of the source's. */
const isFoundEvent = (value: unknown): value is FoundEvent => {
  if (!value || typeof value !== "object" || !Object.hasOwn(value, "id") || Object.hasOwn(value, "sequence")) return false;
  const { id, ...rest } = value as Record<string, unknown>;
  return isAuditEvent({ sequence: id, ...rest });
};
const isFoundGap = (value: unknown): value is FoundGap => shape(value, ["reason", "class", "from", "until", "missing"]) && among(AUDIT_GAP_REASONS, value.reason)
  && nullOr(value.class, kind => among(AUDIT_CLASSES, kind)) && nullOr(value.from, from => isCount(from, 0)) && isCount(value.until, 0) && isCount(value.missing, 0);
const isGap = (value: unknown): value is AuditGap => shape(value, ["reason", "first", "last", "missing"]) && among(AUDIT_GAP_REASONS, value.reason)
  && isCount(value.first, 1) && isCount(value.last, value.first as number) && isCount(value.missing, 0);
export const isWhole = (value: unknown): value is number | null => value === null || isCount(value, 0);
export function isRecorderBatch(value: unknown): value is RecorderBatch {
  if (!shape(value, ["t", "n", "source", "generation", "fresh", "from", "to", "mark", "events", "addresses", "gaps", "whole"])) return false;
  const { from, to, events, addresses, gaps } = value;
  if (value.t !== "batch" || !isCount(value.n, 1) || !among(AUDIT_SOURCES, value.source) || !isId(value.generation) || typeof value.fresh !== "boolean"
    || !isCount(from, 0) || !isCount(to, value.fresh ? from : from + 1) || !nullOr(value.mark, isCode) || !isWhole(value.whole)
    || !Array.isArray(events) || events.length > RECORDER_LIMITS.rows || !events.every(isAuditEvent) || !Array.isArray(gaps) || gaps.length > RECORDER_LIMITS.gaps || !gaps.every(isGap)) return false;
  let last = from;
  for (const event of events) { if (event.sequence <= last || event.sequence > to) return false; last = event.sequence; }
  if (!Array.isArray(addresses) || addresses.length > RECORDER_LIMITS.rows * (EVENT_ADDRESSES + 1) || !addresses.every(isEventAddress)) return false;
  const of = new Map<number, number>();
  for (const { sequence } of addresses) { const some = (of.get(sequence) ?? 0) + 1; if (some > EVENT_ADDRESSES + 1 || !events.some(event => event.sequence === sequence)) return false; of.set(sequence, some); }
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
  if (shape(value, ["t", "n", "out", "more", "since", "unused", "held", "stuck", "daysLeft", "tight", "lost"]) && value.t === "kept" && typeof value.stuck === "boolean" && isCount(value.n, 1) && isOut(value.out) && typeof value.more === "boolean"
    && nullOr(value.since, since => isCount(since, 0)) && isCount(value.unused, 0) && typeof value.held === "boolean"
    && nullOr(value.daysLeft, days => isCount(days, 0)) && isOut(value.tight) && isCount(value.lost, 0)) return value as unknown as RecorderToHub;
  if (shape(value, ["t", "n", "high", "rows", "after", "since", "gaps", "moreGaps", "addresses"]) && value.t === "found" && isCount(value.n, 1) && isCount(value.high, 0) && nullOr(value.after, isPlace)
    && Array.isArray(value.rows) && value.rows.length <= RECORDER_PAGE.rows && value.rows.every(isFoundEvent) && nullOr(value.since, since => isCount(since, 0))
    && Array.isArray(value.gaps) && value.gaps.length <= RECORDER_PAGE.gaps && value.gaps.every(isFoundGap) && typeof value.moreGaps === "boolean"
    && nullOr(value.addresses, some => Array.isArray(some) && some.length <= RECORDER_PAGE.rows * (EVENT_ADDRESSES + 2) && some.every(isFoundAddress))) return value as unknown as RecorderToHub;
  if (shape(value, ["t", "n", "reason"]) && value.t === "no" && isCount(value.n, 1) && among(["mismatch", "busy", "full", "storage", "invalid"], value.reason)) return value as unknown as RecorderToHub;
  return null;
}
