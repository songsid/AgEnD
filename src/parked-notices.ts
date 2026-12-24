import { existsSync, readFileSync } from "node:fs";
import { OrderedAtomicFileWriter, persistenceWithin } from "./atomic-write-async.js";
import type { ChannelAdapter } from "./channel/types.js";
import type { Logger } from "./logger.js";

/**
 * #2897: the lifecycle of a held CLI dialog's "needs a human" notices.
 *
 * A parked dialog is reported in the instance's topic and in General. Before
 * this, each report was a fresh post that nobody ever took back: a dialog that
 * came and went piled up identical notices in General, and one clicked hours
 * later pointed at a pane that had long moved on. Now, like the Cancel button:
 * one live message per place, edited in place on a re-report, deleted when the
 * dialog is resolved (an adapter that cannot delete gets a "✓ resolved" edit),
 * and a ledger on disk so a fleet restart cannot orphan one.
 */

/** Where a notice was posted: the instance's own topic, or General. */
export type ParkedNoticePlace = "topic" | "general";

/** A posted notice — enough to edit or delete it later, from any process. */
export interface ParkedNoticeRow {
  instanceName: string;
  place: ParkedNoticePlace;
  adapterId: string;
  chatId: string;
  threadId?: string;
  messageId: string;
  /** Failed retire attempts so far (only on a row being retired). */
  attempts?: number;
  /** Why it goes: what it reported is confirmed over (resolve's `recovered`). Not set after a restart, or when nobody said. */
  recovered?: true;
}

export interface ParkedNoticeDeps {
  /** The ledger file. */
  file: string;
  logger: Logger;
  /** Post a new notice; null when there is nowhere to post it. Throws on a send failure. */
  post(instanceName: string, place: ParkedNoticePlace, text: string): Promise<Omit<ParkedNoticeRow, "instanceName" | "place"> | null>;
  /** The adapter that posted a row (by its world id); undefined when that world is gone. */
  adapterFor(adapterId: string): Pick<ChannelAdapter, "editMessage" | "deleteMessage"> | undefined;
  /** The text a notice is edited to when its adapter cannot delete it; null: it is not edited (the delete is tried again). */
  resolvedText(row: ParkedNoticeRow): string | null;
  /** `text` as an edit of `row` sends it: place tokens rendered for its world (an edit carries no link entities). */
  render(row: ParkedNoticeRow, text: string): string;
  /** What the log calls these notices. Default "Parked-dialog". */
  label?: string;
}

export const PARKED_NOTICE_LEDGER_FILE = "parked-notices.json";
/** Between attempts to retire a notice whose delete (and resolved edit) failed. */
export const PARKED_NOTICE_RETRY_INTERVAL_MS = 5 * 60_000;
/** Attempts before a notice is given up on — counted across restarts. */
export const PARKED_NOTICE_MAX_ATTEMPTS = 4;

const keyOf = (instanceName: string, place: ParkedNoticePlace) => `${instanceName}\0${place}`;

export class ParkedNotices {
  /** The live notice per instance and place. */
  private readonly live = new Map<string, ParkedNoticeRow>();
  /** What each live notice says now (memory only: after a restart the sweep retires every row anyway). */
  private readonly shown = new WeakMap<ParkedNoticeRow, string>();
  /** Notices being retired whose last attempt failed, awaiting their retry. */
  private readonly retiring = new Set<ParkedNoticeRow>();
  private readonly retryTimers = new Map<ParkedNoticeRow, ReturnType<typeof setTimeout>>();
  /** Per place: every show/resolve runs after the previous one, so a resolve never races the post it must take back. */
  private readonly chains = new Map<string, Promise<void>>();
  private readonly label: string;
  private disposed = false;
  private readonly writes: OrderedAtomicFileWriter;
  private readonly activities = new Set<Promise<void>>();
  private disposal: Promise<void> | undefined;
  private writerRetired = false;
  private requestedRevision = 0;
  private durableRevision = 0;

  /** What the previous process left in the ledger, read before this one writes anything; the sweep retires these. */
  private readonly previous: ParkedNoticeRow[];

  /**
   * Reads the ledger at once: a dialog reported early in a slow boot must not overwrite the previous process's rows
   * before the sweep has read them (nor may the sweep then take this process's fresh notices for orphans).
   */
  constructor(private readonly deps: ParkedNoticeDeps) {
    this.label = deps.label ?? "Parked-dialog";
    this.writes = new OrderedAtomicFileWriter(deps.file, { mode: 0o600 });
    let rows: ParkedNoticeRow[] = [];
    try {
      if (existsSync(deps.file)) {
        const parsed: unknown = JSON.parse(readFileSync(deps.file, "utf-8"));
        // `recovered` is what the process that wrote it saw; this one has seen no recovery, and must not say there was one.
        rows = Array.isArray(parsed) ? parsed.filter(isRow).map(({ recovered: _seenBefore, ...row }) => row) : [];
      }
    } catch (err) {
      deps.logger.warn({ err }, `${this.label} notice ledger unreadable — dropping it`);
    }
    this.previous = rows;
    // Held in the retiring set until the sweep settles each one, so every write meanwhile still lists them.
    for (const row of rows) this.retiring.add(row);
  }

  /**
   * Show the notice for `instanceName` in `place`: edit the live one in place, else post one. A re-report that says
   * what the live notice already says touches nothing (an edit would only cost the Telegram link entities the post
   * carried). An edit that fails (the message was deleted by hand, or is too old to edit) posts a fresh one and
   * retires the old.
   * `again` (#5906, a reminder): a new message, so people are notified, and the one it replaces goes once it is posted.
   */
  show(instanceName: string, place: ParkedNoticePlace, text: string, again = false): Promise<void> {
    return this.serial(keyOf(instanceName, place), async () => {
      const key = keyOf(instanceName, place);
      const current = this.live.get(key);
      if (current && !again && this.shown.get(current) === text) {
        if (this.durableRevision < this.requestedRevision) await this.persist();
        return;
      }
      if (current && !again) {
        const adapter = this.deps.adapterFor(current.adapterId);
        try {
          if (!adapter) throw new Error("adapter gone");
          await adapter.editMessage(current.chatId, current.messageId, this.deps.render(current, text), current.threadId);
          this.shown.set(current, text);
        } catch (err) {
          this.deps.logger.debug({ err, instanceName, place }, `${this.label} notice edit failed — posting a fresh one`);
          this.live.delete(key);
          void this.retire(current).catch(err => this.deps.logger.warn({ err }, `${this.label} notice retirement failed`));
        }
        if (this.live.get(key) === current) {
          // A ledger failure is not a failed platform edit; retry it outside the edit fallback catch.
          if (this.durableRevision < this.requestedRevision) await this.persist();
          return;
        }
      }
      let posted: Awaited<ReturnType<ParkedNoticeDeps["post"]>>;
      try {
        posted = await this.deps.post(instanceName, place, text);
      } catch (err) {
        this.deps.logger.warn({ err, instanceName, place }, `${this.label} notice could not be posted`);
        return;
      }
      if (!posted) return;
      const row: ParkedNoticeRow = { instanceName, place, ...posted };
      this.live.set(key, row);
      this.shown.set(row, text);
      this.deps.logger.info({ instanceName, place, messageId: row.messageId, ...(again ? { reminder: true } : {}) }, "Parked-dialog notice posted");
      if (current && again) void this.retire(current).catch(err => this.deps.logger.warn({ err }, "Parked-dialog notice retirement failed"));
      await this.persist();
    });
  }

  /** The dialog is resolved (gone, answered) or the instance stopped/restarted: take its notices back. */
  resolve(instanceName: string, opts: { recovered?: boolean } = {}): Promise<void> {
    const places: ParkedNoticePlace[] = ["topic", "general"];
    return Promise.all(places.map(place => this.serial(keyOf(instanceName, place), async () => {
      const key = keyOf(instanceName, place);
      const row = this.live.get(key);
      if (!row) return;
      this.live.delete(key);
      if (opts.recovered) row.recovered = true;
      await this.retire(row);
    }))).then(() => undefined);
  }

  /** Whether `instanceName` has a live notice (in any place). */
  hasLive(instanceName: string): boolean {
    return this.live.has(keyOf(instanceName, "topic")) || this.live.has(keyOf(instanceName, "general"));
  }

  /** Positive completion of the real drain, not its timeout; safe for a later owner to replace this store. */
  retired(): boolean { return this.writerRetired; }

  /**
   * Retire every notice the previous process left — only those: nothing it posted can still be live from this
   * process's point of view (the daemons start with fresh state and re-report a dialog that is still there), while
   * whatever this process has posted meanwhile stays live. Run once adapters are up; a second call does nothing.
   */
  sweep(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    return this.track(this.sweepNow());
  }

  private async sweepNow(): Promise<void> {
    const rows = this.previous.splice(0);
    await this.persist();
    await Promise.all(rows.map(row => this.retire(row)));
  }

  /** Stop retry timers (fleet shutdown). Rows still being retired stay in the ledger for the next process. */
  dispose(): Promise<void> {
    if (this.disposal) return this.disposal;
    this.disposed = true;
    for (const timer of this.retryTimers.values()) clearTimeout(timer);
    this.retryTimers.clear();
    return this.disposal = persistenceWithin((async () => {
      await Promise.allSettled([...this.chains.values()]);
      while (this.activities.size) await Promise.allSettled([...this.activities]);
      if (this.durableRevision < this.requestedRevision) await this.persist();
      await this.writes.close();
      this.writerRetired = true;
    })(), "parked-notices").catch(err => {
      this.deps.logger.warn({ err }, `${this.label} notice shutdown is unconfirmed`);
      throw err;
    });
  }

  /** Delete the row's message; an adapter that cannot delete (or whose delete fails) gets the resolved edit instead. */
  private retire(row: ParkedNoticeRow): Promise<void> {
    return this.track(this.retireNow(row));
  }

  private track(work: Promise<void>): Promise<void> {
    this.activities.add(work);
    void work.then(() => this.activities.delete(work), () => this.activities.delete(work));
    return work;
  }

  private async retireNow(row: ParkedNoticeRow): Promise<void> {
    this.retiring.add(row);
    await this.persist();
    const adapter = this.deps.adapterFor(row.adapterId);
    let done = false;
    let lastErr: unknown = new Error("adapter gone");
    if (adapter) {
      if (adapter.deleteMessage) {
        try {
          await adapter.deleteMessage(row.chatId, row.messageId, row.threadId);
          done = true;
        } catch (err) { lastErr = err; }
      }
      const text = done ? null : this.deps.resolvedText(row);
      if (text !== null) {
        try {
          await adapter.editMessage(row.chatId, row.messageId, text, row.threadId);
          done = true;
        } catch (err) { lastErr = err; }
      }
    }
    if (done) {
      this.retiring.delete(row);
      this.deps.logger.info({ instanceName: row.instanceName, place: row.place, messageId: row.messageId }, "Parked-dialog notice taken back");
      await this.persist();
      return;
    }
    row.attempts = (row.attempts ?? 0) + 1;
    if (row.attempts >= PARKED_NOTICE_MAX_ATTEMPTS) {
      this.retiring.delete(row);
      await this.persist();
      this.deps.logger.warn({ err: lastErr, instanceName: row.instanceName, place: row.place, messageId: row.messageId },
        `${this.label} notice could not be retired after ${PARKED_NOTICE_MAX_ATTEMPTS} attempts — giving up`);
      return;
    }
    await this.persist();
    this.deps.logger.warn({ err: lastErr, instanceName: row.instanceName, place: row.place, attempt: row.attempts },
      `${this.label} notice could not be retired — will retry`);
    if (this.disposed) return;
    const timer = setTimeout(() => {
      this.retryTimers.delete(row);
      void this.retire(row).catch(err => this.deps.logger.warn({ err }, `${this.label} notice retry failed`));
    }, PARKED_NOTICE_RETRY_INTERVAL_MS);
    timer.unref?.();
    this.retryTimers.set(row, timer);
  }

  private serial(key: string, step: () => Promise<void>): Promise<void> {
    if (this.disposed) return Promise.resolve();
    const next = (this.chains.get(key) ?? Promise.resolve()).then(step, step);
    const settled = next.catch(err => { this.deps.logger.warn({ err }, `${this.label} notice step failed`); });
    this.chains.set(key, settled);
    void settled.then(() => { if (this.chains.get(key) === settled) this.chains.delete(key); });
    return next;
  }

  private async persist(): Promise<void> {
    const revision = ++this.requestedRevision;
    try {
      // Atomic: a torn ledger is dropped by the sweep, which would orphan exactly the notices it exists to retire.
      await this.writes.write(JSON.stringify([...this.live.values(), ...this.retiring]));
      this.durableRevision = revision;
    } catch (err) {
      this.deps.logger.debug({ err }, `${this.label} notice ledger write failed`);
      throw err; // Memory stays dirty; the awaiting mutation fails and the next operation/shutdown retries.
    }
  }
}

function isRow(v: unknown): v is ParkedNoticeRow {
  if (!v || typeof v !== "object") return false;
  const r = v as Record<string, unknown>;
  return typeof r.instanceName === "string" && (r.place === "topic" || r.place === "general")
    && typeof r.adapterId === "string" && typeof r.chatId === "string" && typeof r.messageId === "string"
    && (r.threadId === undefined || typeof r.threadId === "string")
    && (r.attempts === undefined || typeof r.attempts === "number");
}
