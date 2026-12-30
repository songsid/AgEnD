/**
 * M-5866: reading the audit record. The recorder answers with codes; who may ask, what is noted about asking, and which
 * person a code is, is decided here. A page never leaves before the reading itself is in the Hub's audit, and never after
 * the right to read has gone.
 */
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { HubProtocolError, validated } from "../validation.js";
import type { HubActor, HubRequestContext, PersonKey } from "../types.js";
import { personKeyString } from "../directory/index.js";
import type { HubAuditRecorder } from "./recorder/index.js";
import { AUDIT_FILTER_WORDS } from "./recorder/projection.js";
import { AUDIT_CLASSES, RECORDER_PAGE, type AuditFilter, type AuditPlace, type FoundEvent, type FoundGap, type RecorderFound } from "./recorder/protocol.js";
import { HubAuditRecorderBusy } from "./recorder/supervisor.js";

export const AUDIT_SEARCH_LIMITS = Object.freeze({ cursorMs: 10 * 60_000, cursorsEach: 5, cursors: 256, aMinute: 30, looks: 5 });
const time = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), code = z.string().regex(/^[0-9a-f]{32}$/), id = z.string().regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
/** What to look for: the same for a search and an export. */
export const auditQuestion = z.strictObject({ from: time, to: time, class: z.enum(AUDIT_CLASSES).optional(), action: z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/).optional(), result: z.enum(["allowed", "denied", "held", "completed"]).optional(),
    person: z.string().min(3).max(513).regex(/^[^\s/\u0000-\u001f\u007f]+\/[^\s\u0000-\u001f\u007f]+$/).optional(), target: id.optional(), fleet: id.optional(), operation: code.optional() })
  .refine(ask => ask.to >= ask.from && ask.to - ask.from <= RECORDER_PAGE.days * 86_400_000);
const question = z.union([z.strictObject({ cursor: code }), auditQuestion]);
export const auditFilterOf = (ask: z.infer<typeof auditQuestion>, people: Pick<HubAuditRecorder["people"], "codeOf">): AuditFilter => ({
  from: ask.from, to: ask.to, class: ask.class ?? null, action: ask.action ?? null, result: ask.result ?? null, target: ask.target ?? null, fleet: ask.fleet ?? null, operation: ask.operation ?? null,
  // Nobody the record has ever heard of: the same work, and nothing found.
  person: ask.person === undefined ? null : people.codeOf(ask.person) ?? randomBytes(16).toString("hex"),
});
/** Which kinds of filter, never what for. From the question itself, so before anybody asked about is looked up. */
export const auditFilterWords = (asked: Readonly<Record<string, unknown>>): string => AUDIT_FILTER_WORDS.filter(word => asked[word] !== undefined && asked[word] !== null).join("-") || "all";
/** How far the record was at one moment: up to when everything had arrived, and how many events hadn't. Taken before the first look, it holds for all that is read from there. */
export type AuditArrived = Pick<AuditCoverage, "completeUntil" | "waiting">;
export function auditArrived(recorder: Pick<HubAuditRecorder, "status">, now: number): AuditArrived {
  const s = recorder.status(), waiting = Object.values(s.waiting), oldest = waiting.flatMap(w => w.oldestAt === null ? [] : [w.oldestAt]);
  return { completeUntil: oldest.length ? Math.min(...oldest) : s.running ? now : s.recordedAt, waiting: waiting.reduce((sum, w) => sum + w.rows, 0) };
}
/** How far the record is, and what is missing in the stretch asked about. */
export function auditCoverage(recorder: Pick<HubAuditRecorder, "status">, arrived: AuditArrived, found?: Pick<RecorderFound, "since" | "gaps" | "moreGaps">): AuditCoverage {
  const s = recorder.status();
  return { running: s.running, since: found ? found.since : s.since, ...arrived, gaps: found?.gaps ?? [], moreGaps: found?.moreGaps ?? false, leftOut: s.leftOut };
}

/**
 * From where, when the record has it: `hidden` for whoever isn't a Hub administrator (the user, M-5866). `more`: attempts
 * from further addresses; `dropped`: attempts whose address wasn't stored, because too many came at once.
 */
export type AuditFrom = "hidden" | { readonly list: readonly { readonly seen: string; readonly told: string | null; readonly count: number }[]; readonly more: number; readonly dropped: number };
/** `off`: none are kept. `unreadable`: they are, but can't be read now. */
export type AuditAddressesShown = "off" | "hidden" | "shown" | "unreadable";
export function auditFromOf(found: Pick<RecorderFound, "addresses">, id: number, administrator: boolean): AuditFrom | null {
  const some = (found.addresses ?? []).filter(a => a.id === id);
  if (!some.length) return null;
  // Only what is stored: a number of attempts whose address was left out is nothing they could ask an administrator for.
  if (!administrator) return some.some(a => a.seen !== null) ? "hidden" : null;
  const sum = (why: "more" | "limit") => some.reduce((n, a) => a.why === why ? n + a.count : n, 0);
  return { list: some.flatMap(({ seen, told, count }) => seen === null ? [] : [{ seen, told, count }]), more: sum("more"), dropped: sum("limit") };
}
export const auditAddressesShown = (found: Pick<RecorderFound, "addresses">, on: boolean, administrator: boolean): AuditAddressesShown =>
  !on ? "off" : found.addresses === null ? "unreadable" : administrator ? "shown" : "hidden";

/** Somebody in an event: their name when the Hub still knows it; `person` null when nobody can tell any more who it was. */
export interface AuditSomebody { readonly person: string | null; readonly name: string | null }
export interface AuditSearchRow extends Omit<FoundEvent, "actor" | "target"> { readonly actor: string | null; readonly target: string | null; readonly by: AuditSomebody | null; readonly about: AuditSomebody | null; readonly from: AuditFrom | null }
export interface AuditCoverage {
  readonly running: boolean;
  /** The record has nothing from before this. */
  readonly since: number | null;
  /** Everything up to here has arrived; null when nobody knows. For a list of several pages, as it was when the first was asked for: what came later isn't in it. */
  readonly completeUntil: number | null;
  readonly gaps: readonly FoundGap[]; readonly moreGaps: boolean;
  /** How many had not arrived, at the same moment. */
  readonly waiting: number; readonly leftOut: readonly string[];
}
export interface AuditSearchAnswer { readonly rows: readonly AuditSearchRow[]; readonly cursor: string | null; readonly coverage: AuditCoverage; readonly addresses: AuditAddressesShown }
/** Of the one who may read: `assertCurrent` throws when that has changed. */
export interface AuditReadPermit { readonly actor: HubActor; assertCurrent(): void }
export interface HubAuditSearchOptions {
  recorder: Pick<HubAuditRecorder, "find" | "status" | "people" | "addresses">;
  /** The right to read, checked now. */
  require(ctx: HubRequestContext): Promise<AuditReadPermit>;
  /** The right to see full addresses: a Hub administrator's, checked now. Rejects for everybody else. */
  administrator(ctx: HubRequestContext): Promise<AuditReadPermit>;
  /** Note it in the Hub's audit; throws when that can't be done. */
  note(ctx: HubRequestContext, person: PersonKey, result: "allowed" | "denied", filters: string): void;
  name(person: string): string | null;
  now?: () => number;
}
type Cursor = { readonly person: string; readonly session: string; readonly filter: AuditFilter; readonly high: number; readonly after: AuditPlace; readonly arrived: AuditArrived; readonly until: number };

export function createHubAuditSearch(options: HubAuditSearchOptions) {
  const now = options.now ?? Date.now, cursors = new Map<string, Cursor>(), asked = new Map<string, { at: number; count: number }>(), refused = new Map<string, number>();
  const sweep = (t: number): void => {
    for (const [key, c] of cursors) if (c.until <= t) cursors.delete(key);
    for (const [key, b] of asked) if (t < b.at || t - b.at >= 60_000) asked.delete(key);
    for (const [key, at] of refused) if (t < at || t - at >= 60_000) refused.delete(key);
  };
  const keep = (cursor: Cursor): string => {
    const mine = [...cursors].filter(([, c]) => c.person === cursor.person);
    if (mine.length >= AUDIT_SEARCH_LIMITS.cursorsEach) cursors.delete(mine[0]![0]);
    if (cursors.size >= AUDIT_SEARCH_LIMITS.cursors) cursors.delete(cursors.keys().next().value!);
    const key = randomBytes(16).toString("hex");
    cursors.set(key, cursor);
    return key;
  };
  /** Somebody without the right who asks: noted once a minute, so that asking can't fill the audit. */
  const permitted = async (ctx: HubRequestContext): Promise<{ permit: AuditReadPermit; person: PersonKey; key: string; session: string }> => {
    let permit: AuditReadPermit;
    try { permit = await options.require(ctx); }
    catch (error) {
      if (error instanceof HubProtocolError && error.code === "denied") {
        const who = await ctx.current().catch(() => null), t = now();
        if (who?.kind === "directory" && !refused.has(personKeyString(who.person)) && refused.size < 1_024) { refused.set(personKeyString(who.person), t); options.note(ctx, who.person, "denied", "all"); }
      }
      throw error;
    }
    if (permit.actor.kind !== "directory") throw new HubProtocolError("denied");
    return { permit, person: permit.actor.person, key: personKeyString(permit.actor.person), session: permit.actor.sessionId };
  };
  const somebody = (kind: string | null, value: string | null): AuditSomebody | null => {
    if (kind !== "person" || value === null) return null;
    const person = options.recorder.people.personOf(value);
    return { person, name: person === null ? null : options.name(person) };
  };
  return {
    async search(ctx: HubRequestContext, input: unknown): Promise<AuditSearchAnswer> {
      const ask = validated(question, input);
      sweep(now());
      const who = await permitted(ctx), t = now();
      sweep(t);
      const mine = asked.get(who.key);
      if (mine ? mine.count >= AUDIT_SEARCH_LIMITS.aMinute : asked.size >= 1_024) throw new HubProtocolError("backpressure");
      asked.set(who.key, { at: mine?.at ?? t, count: (mine?.count ?? 0) + 1 });

      const cursor = "cursor" in ask ? cursors.get(ask.cursor) : undefined;
      // Somebody else's, another sign-in's and one that is over look the same.
      if ("cursor" in ask && (!cursor || cursor.person !== who.key || cursor.session !== who.session)) throw new HubProtocolError("expired");
      who.permit.assertCurrent();
      // Before the first look, and before the note, which is an event on its way itself.
      const arrived = cursor?.arrived ?? auditArrived(options.recorder, now());
      options.note(ctx, who.person, "allowed", auditFilterWords((cursor?.filter ?? ask) as Readonly<Record<string, unknown>>));

      let filter: AuditFilter, high: number | null = null, after: AuditPlace | null = null;
      if (cursor) ({ filter, high, after } = cursor);
      else if ("cursor" in ask) throw new HubProtocolError("expired");
      else filter = auditFilterOf(ask, options.recorder.people);

      let found!: RecorderFound;
      const rows: (FoundEvent & { readonly from: AuditFrom | null })[] = [], on = options.recorder.addresses.read().on;
      const administrator = on ? await options.administrator(ctx).catch(() => null) : null;
      const sees = (): boolean => { if (administrator?.actor.kind !== "directory" || personKeyString(administrator.actor.person) !== who.key || administrator.actor.sessionId !== who.session) return false; try { administrator.assertCurrent(); return true; } catch { return false; } };
      try {
        for (let look = 0; look < AUDIT_SEARCH_LIMITS.looks; look++) {
          found = await options.recorder.find(filter, high, after, on);
          who.permit.assertCurrent();
          high = found.high; after = found.after; rows.push(...found.rows.map(row => ({ ...row, from: auditFromOf(found, row.id, sees()) })));
          if (rows.length || !after) break;
        }
      } catch (error) { if (error instanceof HubAuditRecorderBusy) throw new HubProtocolError("unavailable"); throw error; }
      const coverage = auditCoverage(options.recorder, arrived, found);
      const answer = rows.map((row): AuditSearchRow => ({ ...row, by: somebody(row.actorKind, row.actor), about: somebody(row.targetKind, row.target) }));
      who.permit.assertCurrent();
      const still = options.recorder.addresses.read().on, addresses = auditAddressesShown(found, still, sees());
      return { addresses, rows: addresses === "shown" ? answer : answer.map(row => ({ ...row, from: still && row.from !== null ? "hidden" as const : null })), cursor: after ? keep({ person: who.key, session: who.session, filter, high: high!, after, arrived, until: now() + AUDIT_SEARCH_LIMITS.cursorMs }) : null, coverage };
    },
    coverage(): AuditCoverage { return auditCoverage(options.recorder, auditArrived(options.recorder, now())); },
  };
}
export type HubAuditSearch = ReturnType<typeof createHubAuditSearch>;
