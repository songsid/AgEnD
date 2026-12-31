/**
 * S-1554: agents may read Hub room history unless it is turned off (M-5890). A Fleet that was already connected to a Hub when
 * that became the default is told once, in Needs you, until an administrator puts it away for everybody.
 *
 * Whether there is something to tell is settled at the first start that knows this file, and kept: a new Fleet, or one that
 * connects later, sees the switch in Settings → Hub on its way and is never told. Nor is one whose agents could read it before.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFileSync } from "./atomic-write.js";

export const HUB_ROOM_HISTORY_NOTICE_FILE = "hub-room-history-notice.json";
export interface HubRoomHistoryNoticeInput { since: number }
/** `since`: when it was settled that there is something to tell. `seenAt`: when somebody put it away. */
interface State { due: boolean; since: number; seenAt?: number }

const time = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
function stateOf(v: unknown): State | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const s = v as Record<string, unknown>;
  return typeof s.due === "boolean" && time(s.since) ? { due: s.due, since: s.since, ...(time(s.seenAt) ? { seenAt: s.seenAt } : {}) } : null;
}
/** Nobody has set the switch, so the default decides. */
function unset(raw: unknown): boolean {
  const member = raw && typeof raw === "object" ? (raw as { hub_member?: unknown }).hub_member : undefined;
  return !!member && typeof member === "object" && (member as { room_history?: unknown }).room_history === undefined;
}

export class HubRoomHistoryNotice {
  private readonly file: string;
  /** Undefined: not settled yet. Null: the file is there but can't be read, and it may say that this was put away. */
  private state: State | null | undefined;
  constructor(dataDir: string, private readonly now: () => number = Date.now) {
    this.file = join(dataDir, HUB_ROOM_HISTORY_NOTICE_FILE);
    if (existsSync(this.file)) try { this.state = stateOf(JSON.parse(readFileSync(this.file, "utf8"))); } catch { this.state = null; }
  }
  get settled(): boolean { return this.state !== undefined; }
  /** `connected`: a saved connection to a Hub. `couldRead`: request-based contact approvals are on, so agents could read it before. */
  settle(raw: unknown, connected: boolean, couldRead: boolean): void {
    if (this.settled) return;
    const next: State = { due: connected && !couldRead && unset(raw), since: this.now() };
    this.save(next);
  }
  item(raw: unknown): HubRoomHistoryNoticeInput | null {
    return this.state?.due && this.state.seenAt === undefined && unset(raw) ? { since: this.state.since } : null;
  }
  /** Whether it was still there to put away. Throws when that can't be saved. */
  gotIt(): boolean {
    if (!this.state?.due || this.state.seenAt !== undefined) return false;
    this.save({ ...this.state, seenAt: this.now() });
    return true;
  }
  private save(next: State): void { atomicWriteFileSync(this.file, `${JSON.stringify(next)}\n`, { mode: 0o600 }); this.state = next; }
}
