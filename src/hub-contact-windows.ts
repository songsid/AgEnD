/** Fleet-owned contact windows survive Hub disconnect/disable and Fleet restart. No question text is retained. */
import { lstatSync, readFileSync } from "node:fs";
import { OrderedAtomicFileWriter, type AsyncAtomicWriteOptions } from "./atomic-write-async.js";
export const HUB_CONTACT_WINDOW_MS = 30 * 60_000;
type Window = { agent: string; correlationId: string; expiresAt: number };
/** A reader that throws cannot lift a window: unknown is not settled. */
function settledSafe(settled: ((agent: string, correlationId: string) => boolean) | undefined, r: Window): boolean {
  try { return settled?.(r.agent, r.correlationId) === true; } catch { return false; }
}
export class HubContactWindows {
  private rows: Window[] | null = null;
  private durable: Window[] = [];
  private pending?: { image: string; saved: Promise<void> };
  private readonly writer: OrderedAtomicFileWriter;

  constructor(private readonly file: string, private readonly now: () => number = Date.now, sync?: AsyncAtomicWriteOptions["sync"]) {
    this.writer = new OrderedAtomicFileWriter(file, { mode: 0o600, sync });
  }
  private load(): Window[] {
    if (this.rows) return this.rows;
    let rows: Window[];
    try {
      const st = lstatSync(this.file);
      if (!st.isFile() || st.isSymbolicLink() || st.size > 1024 * 1024) throw Error("Invalid Hub contact windows");
      const parsed: unknown = JSON.parse(readFileSync(this.file, "utf8"));
      if (!Array.isArray(parsed) || parsed.length > 4096 || !parsed.every(r => r && typeof r.agent === "string" && typeof r.correlationId === "string" && Number.isSafeInteger(r.expiresAt))) throw Error("Invalid Hub contact windows");
      rows = parsed;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      rows = [];
    }
    this.durable = this.rows = rows;
    return rows;
  }
  private persist(rows: Window[]): Promise<void> {
    const image = JSON.stringify(rows);
    if (this.pending?.image === image) return this.pending.saved;
    this.rows = rows;
    if (!this.pending && rows.length === this.durable.length && rows.every((row, i) => row === this.durable[i])) return Promise.resolve();
    const saved = this.writer.write(image).then(() => { this.durable = rows; }).finally(() => {
      if (this.pending?.saved === saved) this.pending = undefined;
    });
    this.pending = { image, saved };
    return saved;
  }
  private find(agent: string, settled?: (agent: string, correlationId: string) => boolean): Window | undefined {
    const match = (r: Window) => r.agent === agent && r.expiresAt > this.now() && !settledSafe(settled, r);
    // Pending starts restrict immediately. Pending or failed removals do not
    // lift the previous durable restriction unless the caller has settled evidence.
    return this.load().find(match) ?? this.durable.find(match);
  }
  /**
   * M-3660: `settled` says a window's question is no longer being answered (held: withdrawn, revoked, expired, replaced
   * or uncertain; released; a room answer sent). Such a window stops restricting at once, in this and every later turn.
   * Without a reader (the Hub link detached) a window holds until it expires: the question's fate is unknown.
   */
  restricted(agent: string, settled?: (agent: string, correlationId: string) => boolean): boolean {
    try { return !!this.find(agent, settled); }
    catch { return true; } // Unreadable state cannot grant contact permission.
  }
  /**
   * M-3660: the question whose window restricts `agent` now (its correlation id), or null — the same rule as restricted().
   * Unreadable state gives null here while restricted() still refuses: the refusal then gives the general reason.
   */
  restrictingQuestion(agent: string, settled?: (agent: string, correlationId: string) => boolean): string | null {
    try { return this.find(agent, settled)?.correlationId ?? null; }
    catch { return null; }
  }
  async begin(agent: string, correlationId: string): Promise<() => boolean> {
    const now = this.now(), rows = this.load().filter(r => r.expiresAt > now);
    let row = rows.find(r => r.agent === agent && r.correlationId === correlationId);
    if (!row) {
      if (rows.length >= 4096) throw Error("Too many Hub contact windows");
      row = { agent, correlationId, expiresAt: now + HUB_CONTACT_WINDOW_MS };
      rows.push(row);
    }
    const owned = row;
    await this.persist(rows);
    return () => owned.expiresAt > this.now() && this.rows?.includes(owned) === true && this.durable.includes(owned);
  }
  /** The daemon's current turn retires its other windows. */
  async closeAgent(agent: string, except?: string): Promise<void> {
    await this.persist(this.load().filter(r => r.expiresAt > this.now() && !(r.agent === agent && r.correlationId !== except)));
  }
  async answered(agent: string, correlationId: string): Promise<void> {
    await this.persist(this.load().filter(r => r.expiresAt > this.now() && !(r.agent === agent && r.correlationId === correlationId)));
  }
  async drain(): Promise<void> {
    await Promise.all([this.writer.drain(), this.pending?.saved]);
  }
}
