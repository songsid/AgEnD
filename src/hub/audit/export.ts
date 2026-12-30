/**
 * M-5866: the audit record as a file. One at a time in the whole Hub, made in the background through the same questions as a
 * search, and only while the person who asked may still read and export: that is checked again on every page and on every
 * piece of a download. Each step is in the Hub's audit before anything leaves. The file holds codes, never names; it is
 * private to the Hub, has no address of its own, and is gone 15 minutes after it was asked for.
 */
import { createHash, randomUUID } from "node:crypto";
import { constants, readdirSync, rmSync, statfsSync } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { personKeyString } from "../directory/index.js";
import { ensurePrivateDirectory } from "../private-files.js";
import type { HubRequestContext, PersonKey } from "../types.js";
import { HubProtocolError, validated } from "../validation.js";
import { HubAuditRecorderBusy } from "./recorder/supervisor.js";
import type { AuditFilter, AuditPlace, RecorderFound } from "./recorder/protocol.js";
import { auditAddressesShown, auditArrived, auditCoverage, auditFromOf, auditFilterOf, auditFilterWords, auditQuestion, type AuditArrived, type AuditReadPermit, type HubAuditSearchOptions } from "./search.js";

export const AUDIT_EXPORT_LIMITS = Object.freeze({ bytes: 100 * 1024 * 1024, lifeMs: 15 * 60_000, behindMs: 5 * 60_000, keepFree: 256 * 1024 * 1024, piece: 256 * 1024, watchMs: 15_000, tries: 5, tryMs: 500, each: 10, eachMs: 60 * 60_000 });
const FOLDER = "hub/audit/export", NAME = /^[0-9a-f-]{36}\.jsonl$/;

export type AuditExportStep = "requested" | "completed" | "downloaded" | "cancelled";
/** Why there is no file: words of the audit's closed list. */
export type AuditExportEnd = "manual" | "revoked" | "expired" | "addresses-changed" | "too-large" | "record-behind" | "unavailable" | "server";
export type AuditExportState =
  | { readonly state: "none" }
  | { readonly state: "running" | "ready"; readonly id: string; readonly rows: number; readonly bytes: number; readonly until: number }
  | { readonly state: "failed"; readonly id: string; readonly reason: AuditExportEnd };
/** `over`: the file is gone (deleted, its time is up, the right went): whoever still sends it stops at once. */
export interface AuditExportFile { readonly name: string; readonly bytes: number; readonly over: AbortSignal; pieces(): AsyncGenerator<Buffer> }
export interface HubAuditExportOptions extends Pick<HubAuditSearchOptions, "recorder" | "administrator"> {
  readonly home: string;
  /** Every right that is needed, checked now. */
  require(ctx: HubRequestContext): Promise<readonly AuditReadPermit[]>;
  note(ctx: HubRequestContext, person: PersonKey, step: AuditExportStep, result: "allowed" | "denied" | "completed", reason?: string): void;
  now?: () => number;
  free?: () => number;
  /** A file couldn't be deleted; it is tried again. */
  stuck?: (code: string) => void;
  remove?: (path: string) => void;
  limits?: Partial<Record<keyof typeof AUDIT_EXPORT_LIMITS, number>>;
}
interface Holder { readonly ctx: HubRequestContext; readonly person: PersonKey; readonly key: string; readonly session: string; permits: readonly AuditReadPermit[] }
interface Job extends Holder {
  readonly id: string; readonly path: string; readonly until: number; readonly over: AbortController;
  /** Made with full addresses, for a Hub administrator, while the switch had this revision: the file goes when either is over. */
  readonly addresses: number | null;
  state: "running" | "ready" | "failed"; reason: AuditExportEnd | null; rows: number; bytes: number; reading: boolean; stuck: boolean;
}
class Ended extends Error { constructor(readonly reason: AuditExportEnd) { super(reason); } }

const remove = (path: string): void => rmSync(path, { force: true });
/**
 * What an earlier Hub may have left. At every start, also while the recorder is off. How many are still there: a file that
 * can't be deleted never keeps the Hub from starting, but there is no new export next to it.
 */
export function sweepAuditExports(home: string, keep: string | null = null, removing = remove): number {
  let names: string[], left = 0;
  try { names = readdirSync(join(home, FOLDER)); } catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" ? 0 : 1; }
  for (const name of names) if (NAME.test(name) && name !== `${keep}.jsonl`) try { removing(join(home, FOLDER, name)); } catch { left++; }
  return left;
}

export function createHubAuditExport(options: HubAuditExportOptions) {
  const now = options.now ?? Date.now, limits = { ...AUDIT_EXPORT_LIMITS, ...options.limits };
  const free = options.free ?? ((): number => { const disk = statfsSync(join(options.home, "hub")); return disk.bavail * disk.bsize; });
  const asked = new Map<string, number[]>(), refused = new Map<string, number>();
  let job: Job | null = null, closed = false;

  /** Somebody without the right who asks: noted once a minute, so that asking can't fill the audit. */
  const permitted = async (ctx: HubRequestContext): Promise<Holder> => {
    if (closed) throw new HubProtocolError("unavailable");
    let permits: readonly AuditReadPermit[];
    try { permits = await options.require(ctx); }
    catch (error) {
      if (error instanceof HubProtocolError && error.code === "denied") {
        const who = await ctx.current().catch(() => null), t = now();
        for (const [key, at] of refused) if (t < at || t - at >= 60_000) refused.delete(key);
        if (who?.kind === "directory" && !refused.has(personKeyString(who.person)) && refused.size < 1_024) { refused.set(personKeyString(who.person), t); options.note(ctx, who.person, "requested", "denied", "all"); }
      }
      throw error;
    }
    const actor = permits[0]?.actor;
    if (actor?.kind !== "directory") throw new HubProtocolError("denied");
    const holder = { ctx, person: actor.person, key: personKeyString(actor.person), session: actor.sessionId, permits };
    current(holder);
    return holder;
  };
  const current = (holder: Holder): void => {
    for (const permit of holder.permits) {
      permit.assertCurrent();
      if (permit.actor.kind !== "directory" || personKeyString(permit.actor.person) !== holder.key || permit.actor.sessionId !== holder.session) throw new HubProtocolError("denied");
    }
  };
  const pause = (ms: number, signal: AbortSignal): Promise<void> => new Promise(done => {
    if (signal.aborted) return done();
    const end = (): void => { clearTimeout(timer); signal.removeEventListener("abort", end); done(); };
    const timer = setTimeout(end, ms); timer.unref?.(); signal.addEventListener("abort", end);
  });
  /** Still the same person, signed in the same way, with every right. A permit is short; a new one is asked for when it is over. */
  const still = async (it: Job): Promise<void> => {
    for (let tries = 1; ; tries++) {
      if (it.over.signal.aborted) throw new Ended(it.reason ?? "server");
      if (now() >= it.until) throw new Ended("expired");
      if (it.addresses !== null && options.recorder.addresses.read().revision !== it.addresses) throw new Ended("addresses-changed");
      try { current(it); return; } catch { /* over, or something changed: ask again */ }
      try { it.permits = [...await options.require(it.ctx), ...(it.addresses === null ? [] : [await options.administrator(it.ctx)])]; current(it); }
      catch (error) {
        if (error instanceof HubProtocolError && (error.code === "denied" || error.code === "revoked" || error.code === "expired")) throw new Ended("revoked");
        // Signed out, or the sign-in is over.
        if (it.ctx.isCurrent?.() === false) throw new Ended("revoked");
        // The directory or the roles were busy just then.
        if (tries >= limits.tries) throw new Ended("unavailable");
        await pause(limits.tryMs, it.over.signal);
      }
    }
  };
  /** False: it is still there. Never throws; said once per file. */
  const drop = (it: Job): boolean => {
    try { (options.remove ?? remove)(it.path); return true; }
    catch (error) { if (!it.stuck) { it.stuck = true; options.stuck?.(String((error as NodeJS.ErrnoException)?.code ?? "unknown")); } return false; }
  };
  /** The end of a job without a file, or of its file. False: its file is still there. */
  const finish = (it: Job, reason: AuditExportEnd, note = true): boolean => {
    if (it.state === "failed") return true;
    const ready = it.state === "ready";
    it.state = "failed"; it.reason = reason; it.over.abort();
    const gone = drop(it);
    if (note && !(ready && reason === "expired")) try { options.note(it.ctx, it.person, "cancelled", "completed", reason); } catch { /* the Hub is going; the file is gone */ }
    return gone;
  };

  const make = async (it: Job, filter: AuditFilter, words: string, arrived: AuditArrived): Promise<void> => {
    const file = await open(it.path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
    try {
      const hash = createHash("sha256");
      const write = async (text: string, last = false): Promise<void> => {
        const bytes = Buffer.from(text);
        // Room for the last line, so that what is there always ends as it should.
        if (it.bytes + bytes.length > limits.bytes - (last ? 0 : 16 * 1024)) throw new Ended("too-large");
        await writeAll(file, bytes); it.bytes += bytes.length; hash.update(bytes);
      };
      const on = options.recorder.addresses.read().on, administrator = it.addresses !== null;
      let high: number | null = null, after: AuditPlace | null = null, found!: RecorderFound, first = true;
      do {
        await still(it);
        const far = { running: options.recorder.status().running, ...auditArrived(options.recorder, now()) };
        if (!far.running || far.waiting > 0 && far.completeUntil !== null && now() - far.completeUntil > limits.behindMs) throw new Ended("record-behind");
        if (free() < limits.keepFree + limits.bytes - it.bytes) throw new Ended("unavailable");
        for (let tries = 1; ; tries++) {
          try { found = await options.recorder.find(filter, high, after, on); break; }
          catch (error) { if (!(error instanceof HubAuditRecorderBusy) || tries >= limits.tries) throw new Ended("unavailable"); await pause(limits.tryMs, it.over.signal); await still(it); }
        }
        // Without a word about it, a file would say that there are none.
        if (options.recorder.addresses.read().on !== on) throw new Ended("addresses-changed");
        const addresses = auditAddressesShown(found, on, administrator);
        if (addresses === "unreadable") throw new Ended("unavailable");
        if (first) {
          first = false;
          await write(`${JSON.stringify({ record: "agend-hub-audit", version: 1, made: iso(now()), from: iso(filter.from), to: iso(filter.to), filters: words, since: iso(found.since), addresses })}\n`);
        }
        high = found.high; after = found.after;
        if (found.rows.length) await write(found.rows.map(row => `${JSON.stringify({ ...row, at: iso(row.at), last: iso(row.last), from: auditFromOf(found, row.id, administrator) })}\n`).join(""));
        it.rows += found.rows.length;
      } while (after);
      await still(it);
      // As far as the record was at the start: what came later isn't in the file.
      const { completeUntil, waiting, leftOut, gaps, moreGaps } = auditCoverage(options.recorder, arrived, found);
      await write(`${JSON.stringify({ end: true, rows: it.rows, completeUntil: iso(completeUntil), waiting, leftOut, gaps: gaps.map(gap => ({ ...gap, from: iso(gap.from), until: iso(gap.until) })), moreGaps, sha256: hash.copy().digest("hex") })}\n`, true);
    } finally { await file.close(); }
    await still(it);
    options.note(it.ctx, it.person, "completed", "completed", it.addresses === null ? undefined : "with-addresses");
    it.state = "ready";
  };
  const run = async (it: Job, filter: AuditFilter, words: string, arrived: AuditArrived): Promise<void> => {
    // The clock may be set back meanwhile: the file goes after this much real time as well.
    const over = setTimeout(() => finish(it, "expired"), limits.lifeMs); over.unref?.();
    try {
      await make(it, filter, words, arrived);
      // The right may go while the file waits to be fetched.
      for (;;) { await pause(Math.max(1, Math.min(limits.watchMs, it.until - now())), it.over.signal); await still(it); }
    } catch (error) { finish(it, error instanceof Ended ? error.reason : "server"); }
    finally { clearTimeout(over); }
    // It may have been made just as it ended, or not let itself be deleted: until it is gone.
    while (!drop(it) && !closed) await new Promise<void>(next => { setTimeout(next, limits.watchMs).unref?.(); });
  };
  // A file with addresses doesn't wait for the next look at the switch.
  const quiet = options.recorder.addresses.whenTurned(() => { if (job && job.addresses !== null) finish(job, "addresses-changed"); });
  const mine = (holder: Holder, id?: string): Job | null => job && job.key === holder.key && job.session === holder.session && (id === undefined || job.id === id) ? job : null;
  const show = (it: Job | null): AuditExportState => !it ? { state: "none" }
    : it.state === "failed" ? { state: "failed", id: it.id, reason: it.reason! } : { state: it.state, id: it.id, rows: it.rows, bytes: it.bytes, until: it.until };

  return {
    /** Whether to offer it; asking notes nothing. */
    async may(ctx: HubRequestContext): Promise<boolean> { try { for (const permit of await options.require(ctx)) permit.assertCurrent(); return !closed; } catch { return false; } },
    async start(ctx: HubRequestContext, input: unknown): Promise<AuditExportState> {
      const ask = validated(auditQuestion, input), holder = await permitted(ctx), t = now();
      if (closed) throw new HubProtocolError("unavailable");
      for (const [key, times] of asked) { const recent = times.filter(at => t >= at && t - at < limits.eachMs); if (recent.length) asked.set(key, recent); else asked.delete(key); }
      const times = asked.get(holder.key) ?? [];
      if (times.length >= limits.each || asked.size >= 1_024 && !times.length) throw new HubProtocolError("backpressure");
      // One in the whole Hub. Somebody's own finished one makes room for the next, unless it is being downloaded right now.
      if (job && job.state !== "failed" && !(mine(holder) && job.state === "ready" && !job.reading)) throw new HubProtocolError("conflict");
      if (sweepAuditExports(options.home, job && job.state !== "failed" ? job.id : null, options.remove) > 0) throw new HubProtocolError("unavailable");
      if (free() < limits.keepFree + limits.bytes) throw new HubProtocolError("unavailable");
      const kept = options.recorder.addresses.read(), administrator = kept.on ? await options.administrator(ctx).catch(() => null) : null;
      if (closed) throw new HubProtocolError("unavailable");
      if (job && job.state !== "failed" && !(mine(holder) && job.state === "ready" && !job.reading)) throw new HubProtocolError("conflict");   // somebody was faster
      const permits = administrator ? [...holder.permits, administrator] : holder.permits;
      current({ ...holder, permits });
      const words = auditFilterWords(ask), arrived = auditArrived(options.recorder, now()), id = randomUUID();
      options.note(ctx, holder.person, "requested", "allowed", words);
      const filter = auditFilterOf(ask, options.recorder.people);
      if (job && !finish(job, "manual")) {
        // Never a second file next to one that can't be deleted.
        options.note(ctx, holder.person, "cancelled", "completed", "unavailable");
        throw new HubProtocolError("unavailable");
      }
      asked.set(holder.key, [...times, t]);
      const it: Job = { ...holder, permits, addresses: administrator ? kept.revision : null, id, path: join(ensurePrivateDirectory(options.home, FOLDER), `${id}.jsonl`), until: t + limits.lifeMs, over: new AbortController(), state: "running", reason: null, rows: 0, bytes: 0, reading: false, stuck: false };
      job = it;
      void run(it, filter, words, arrived);
      return show(it);
    },
    async status(ctx: HubRequestContext): Promise<AuditExportState> { return show(mine(await permitted(ctx))); },
    async cancel(ctx: HubRequestContext, id: string): Promise<AuditExportState> {
      const it = mine(await permitted(ctx), id);
      if (it) finish(it, "manual");
      return { state: "none" };
    },
    /** The finished file, for the one who asked for it. Somebody else's, another sign-in's and one that is over look the same. */
    async file(ctx: HubRequestContext, id: string): Promise<AuditExportFile> {
      const holder = await permitted(ctx), it = mine(holder, id);
      if (!it || it.state !== "ready" || now() >= it.until) throw new HubProtocolError("expired");
      if (it.reading) throw new HubProtocolError("backpressure");
      it.reading = true;
      let file: FileHandle | null = null;
      try {
        file = await open(it.path, constants.O_RDONLY | constants.O_NOFOLLOW);
        const found = await file.stat();
        if (!found.isFile() || found.size !== it.bytes) throw new HubProtocolError("unavailable");
        await still(it); current(holder);
        options.note(it.ctx, it.person, "downloaded", "completed", it.addresses === null ? undefined : "with-addresses");
      } catch (error) {
        it.reading = false; await file?.close();
        throw error instanceof HubProtocolError ? error : new HubProtocolError(error instanceof Ended && error.reason !== "unavailable" ? "expired" : "unavailable");
      }
      const opened = file, over = it.over.signal;
      // Closed when it is read, when its reader stops, and at the end of the job, also while the reader waits for a slow line.
      const release = (): void => { over.removeEventListener("abort", release); it.reading = false; void opened.close().catch(() => undefined); };
      if (over.aborted) release(); else over.addEventListener("abort", release);
      return { name: `agend-hub-audit-${iso(now())!.slice(0, 10)}.jsonl`, bytes: it.bytes, over, async *pieces() {
        try {
          for (let at = 0; at < it.bytes;) {
            await still(it);
            const piece = Buffer.allocUnsafe(Math.min(limits.piece, it.bytes - at)), { bytesRead } = await opened.read(piece, 0, piece.length, at);
            if (!bytesRead) throw new Ended("server");
            at += bytesRead;
            yield piece.subarray(0, bytesRead);
          }
        } finally { release(); }
      } };
    },
    /** With the Hub: what was made goes with it. */
    close(): void { closed = true; quiet(); if (job) finish(job, "server"); job = null; },
  };
}
export type HubAuditExport = ReturnType<typeof createHubAuditExport>;
const iso = (at: number | null): string | null => at === null ? null : new Date(at).toISOString();
async function writeAll(file: FileHandle, bytes: Buffer): Promise<void> {
  for (let at = 0; at < bytes.length;) at += (await file.write(bytes, at, bytes.length - at)).bytesWritten;
}
