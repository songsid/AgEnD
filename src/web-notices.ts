/**
 * #2910 D2: a web-only fleet's Notices — what General would have said. A fleet with no Discord or Telegram connection
 * has no General to post fleet errors, an agent's crash or quota notice, a sign-in, a schedule that could not run or an
 * available update in; they used to be dropped with a log line. They are kept here instead (the newest NOTICES_MAX,
 * `web-notices.json` beside the fleet, 0600, written atomically), pushed to the dashboard as they come, and listed on
 * its Notices page. Which ones the person has read is one mark: the newest id they have seen.
 * Routine chat-connected notices stay in General. Hub sharing also keeps a durable web notice for restart-safe Undo.
 */
import { hubSharingNoticeSchema, type HubSharingNotice } from "./hub-sharing-notice.js";
import { readFileSync } from "node:fs";
import { atomicWriteFileSync } from "./atomic-write.js";

export const WEB_NOTICES_FILE = "web-notices.json";
/** Kept: the newest this many (the oldest go first). */
export const NOTICES_MAX = 500;
/** A notice's text is cut to this many characters (a fleet error can carry a long message). */
export const NOTICE_TEXT_MAX = 4000;

/** Where a notice came from — the page labels it, nothing else depends on it. */
export type NoticeKind = "fleet" | "instance" | "update" | "schedule" | "summary" | "task";
const KINDS: readonly string[] = ["fleet", "instance", "update", "schedule", "summary", "task"];
/** A card's number as a notice names it (M-12, S-3). */
const CARD_CODE = /^[MS]-\d{1,9}$/;

export interface WebNotice {
  readonly hubSharingChatAttempted?: boolean;
  readonly hubSharing?: HubSharingNotice;
  readonly hubUpdate?: import("./hub/member/updates.js").MemberUpdateNotice;
  /** Increasing, never reused (the next one survives a restart). */
  readonly id: number;
  /** Wall clock, ms. */
  readonly at: number;
  readonly kind: NoticeKind;
  /** The agent it is about, when it is about one (its topic would have been where it was said). */
  readonly instance?: string;
  /** A `task` notice: the card it is about (its number), which the page opens. */
  readonly card?: string;
  /** S-1502: `info` = nothing is wrong (a sign-in, a restart someone asked for): the page shows no red alert icon. */
  readonly tone?: "info";
  readonly text: string;
}

export interface WebNoticesView {
  /** Newest first. */
  items: WebNotice[];
  /** The newest id the person has seen (0: none). */
  seen: number;
  unread: number;
  /** The change number this list was read at (see WebNotices.revision). */
  rev: number;
}

function validHubUpdate(v: unknown): boolean {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const n = v as Record<string, unknown>;
  return typeof n.requestId === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(n.requestId)
    && ["hubName", "requestedBy", "version"].every(k => typeof n[k] === "string" && (n[k] as string).length <= 256)
    && ["waiting", "done", "rolled-back", "expired", "cancelled", "failed"].includes(String(n.state))
    && (n.currentVersion === undefined || typeof n.currentVersion === "string");
}
function valid(v: unknown): v is WebNotice {
  if (!v || typeof v !== "object") return false;
  const n = v as Record<string, unknown>;
  return Number.isSafeInteger(n.id) && (n.id as number) > 0 && Number.isSafeInteger(n.at) && (n.at as number) > 0
    && typeof n.kind === "string" && KINDS.includes(n.kind) && typeof n.text === "string"
    && (n.hubSharingChatAttempted === undefined || typeof n.hubSharingChatAttempted === "boolean")
    && (n.hubSharing === undefined || hubSharingNoticeSchema.safeParse(n.hubSharing).success)
    && (n.hubUpdate === undefined || validHubUpdate(n.hubUpdate))
    && (n.tone === undefined || n.tone === "info")
    && (n.instance === undefined || (typeof n.instance === "string" && n.instance.length > 0))
    && (n.card === undefined || (typeof n.card === "string" && CARD_CODE.test(n.card)));
}

export class WebNotices {
  private items: WebNotice[] = [];       // oldest first
  private next = 1;
  private seen = 0;
  /** M-5355: goes up with every notice added, reworded or taken back. It starts at the clock, so a restart never goes back even when the last write was lost. */
  private rev: number;
  private warned = false;
  // Saved with the notice, independently of read state and the 500-item history.
  private instructionLoss = new Set<string>();

  constructor(private readonly path: string, private readonly log: { warn(obj: object, msg?: string): void },
    private readonly now: () => number = Date.now) {
    this.rev = Math.max(1, Math.floor(now()));
    let raw: string;
    try { raw = readFileSync(path, "utf8"); } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") log.warn({ path }, "Web notices unreadable — starting with none");
      return;
    }
    try {
      const v = JSON.parse(raw) as { instructionLoss?: unknown; v?: unknown; next?: unknown; seen?: unknown; rev?: unknown; items?: unknown };
      if (v.v !== 1 || !Array.isArray(v.items)) throw new Error("shape");
      if (Array.isArray(v.instructionLoss)) {
        for (const name of v.instructionLoss) if (typeof name === "string") this.instructionLoss.add(name);
      }
      // Increasing ids only (a hand-edited file cannot reorder or repeat them), the newest NOTICES_MAX.
      let last = 0;
      for (const n of v.items) if (valid(n) && n.id > last) { this.items.push(Object.freeze({ ...n, text: n.text.slice(0, NOTICE_TEXT_MAX) })); last = n.id; }
      this.items = this.trim(this.items);
      if (Number.isSafeInteger(v.rev)) this.rev = Math.max(this.rev, (v.rev as number) + 1);
      this.next = Math.max(last + 1, Number.isSafeInteger(v.next) ? v.next as number : 1);
      this.seen = Number.isSafeInteger(v.seen) && (v.seen as number) >= 0 ? Math.min(v.seen as number, this.next - 1) : 0;
    } catch {
      log.warn({ path }, "Web notices unreadable — starting with none");
      this.items = []; this.next = 1; this.seen = 0;
    }
  }

  /** Keep one notice; the oldest beyond NOTICES_MAX goes. Returns it (kept in memory even when the file cannot be written). */
  add(input: { kind: NoticeKind; text: string; instance?: string; card?: string; tone?: WebNotice["tone"]; hubUpdate?: WebNotice["hubUpdate"] }): WebNotice {
    const notice: WebNotice = Object.freeze({ id: this.next++, at: this.now(), kind: input.kind, text: input.text.slice(0, NOTICE_TEXT_MAX),
      ...(input.tone ? { tone: input.tone } : {}), ...(input.instance ? { instance: input.instance } : {}), ...(input.card && CARD_CODE.test(input.card) ? { card: input.card } : {}), ...(input.hubUpdate && validHubUpdate(input.hubUpdate) ? { hubUpdate: Object.freeze({ ...input.hubUpdate }) } : {}) });
    this.items.push(notice);
    this.items = this.trim(this.items);
    this.rev++;
    this.flush();
    return notice;
  }

  /**
   * #3373 review P2: a notice that must be on disk before anything acts on it (a web-only fleet's restart trace). Kept and
   * returned only when it was written; otherwise it is not kept at all (null) — never a trace that a restart forgets.
   */
  addDurable(input: { kind: NoticeKind; text: string; instance?: string; tone?: WebNotice["tone"]; hubUpdate?: WebNotice["hubUpdate"] }): WebNotice | null {
    if (input.hubUpdate) {
      const prior = this.items.find(n => n.hubUpdate?.requestId === input.hubUpdate!.requestId && n.hubUpdate.state === input.hubUpdate!.state);
      if (prior) return prior;
    }
    const before = { items: [...this.items], next: this.next, rev: this.rev };
    const notice: WebNotice = Object.freeze({ id: this.next++, at: this.now(), kind: input.kind, text: input.text.slice(0, NOTICE_TEXT_MAX),
      ...(input.tone ? { tone: input.tone } : {}), ...(input.instance ? { instance: input.instance } : {}), ...(input.hubUpdate && validHubUpdate(input.hubUpdate) ? { hubUpdate: Object.freeze({ ...input.hubUpdate }) } : {}) });
    this.items.push(notice);
    this.items = this.trim(this.items);
    this.rev++;
    if (this.flush()) return notice;
    this.items = before.items; this.next = before.next; this.rev = before.rev;
    return null;
  }

  /** At most one private warning per agent until a scan shows recovery.
   * The episode and the message commit together. A failed write can retry. */
  instructionWarning(instance: string, lost: boolean, text: string): WebNotice | null {
    if (this.instructionLoss.has(instance) === lost) return null;
    if (!lost) {
      this.instructionLoss.delete(instance);
      if (!this.flush()) this.instructionLoss.add(instance);
      return null;
    }
    this.instructionLoss.add(instance);
    const notice = this.addDurable({ kind: "instance", instance, text });
    if (!notice) this.instructionLoss.delete(instance);
    return notice;
  }

  /** M-5355: say `text` in a kept notice instead (its id, time and read mark stay). Null: not kept any more. */
  reword(id: number, text: string): WebNotice | null {
    const old = this.items.find(n => n.id === id);
    if (!old) return null;
    const notice: WebNotice = Object.freeze({ ...old, text: text.slice(0, NOTICE_TEXT_MAX) });
    this.items = this.items.map(n => n === old ? notice : n);
    this.rev++;
    this.flush();
    return notice;
  }

  /** M-5355: take a notice back. False: it was not kept any more. */
  remove(id: number): boolean {
    const kept = this.items.filter(n => n.id !== id);
    if (kept.length === this.items.length) return false;
    this.items = kept;
    this.rev++;
    this.flush();
    return true;
  }

  /** Preserve every still-live Undo even if routine notices fill the ordinary 500-row window. */
  private trim(items: WebNotice[]): WebNotice[] {
    const newest = new Set(items.slice(-NOTICES_MAX));
    return items.filter(notice => newest.has(notice) || (notice.hubSharing?.undoUntil ?? 0) > this.now());
  }
  /** One stable notice per frozen request. Its Undo deadline and original id never move on retry. */
  upsertSharing(input: HubSharingNotice, text: string): WebNotice | null {
    const parsed = hubSharingNoticeSchema.safeParse(input);
    if (!parsed.success) return null;
    const value = structuredClone(parsed.data), old = this.items.find(notice => notice.hubSharing?.key === value.key);
    if (old && (old.hubSharing!.at !== value.at || old.hubSharing!.undoUntil !== value.undoUntil)) return null;
    if (old && old.hubSharing!.version > value.version) return old;
    if (old && JSON.stringify(old.hubSharing) === JSON.stringify(value) && old.text === text.slice(0, NOTICE_TEXT_MAX)) return old;
    if (!old && this.items.filter(notice => (notice.hubSharing?.undoUntil ?? 0) > this.now()).length >= 256) return null;
    const before = { items: this.items, next: this.next, rev: this.rev };
    const notice: WebNotice = Object.freeze({ id: old?.id ?? this.next++, at: value.at, kind: "instance", text: text.slice(0, NOTICE_TEXT_MAX), hubSharing: value, ...(old?.hubSharingChatAttempted ? { hubSharingChatAttempted: true } : {}) });
    this.items = this.trim(old ? this.items.map(row => row === old ? notice : row) : [...this.items, notice]);
    this.rev++;
    if (this.flush()) return notice;
    this.items = before.items; this.next = before.next; this.rev = before.rev;
    return null;
  }

  /** Reserve the single external-chat attempt before send. An uncertain send is never blindly repeated after restart. */
  startSharingChat(key: string): boolean {
    const old = this.items.find(row => row.hubSharing?.key === key);
    if (!old || old.hubSharingChatAttempted) return false;
    const before = this.items;
    this.items = this.items.map(row => row === old ? Object.freeze({ ...row, hubSharingChatAttempted: true }) : row);
    if (this.flush()) return true;
    this.items = before; return false;
  }

  /** The newest notice of a kind, if one is kept (e.g. not to repeat the same update notice every day). */
  latest(kind: NoticeKind): WebNotice | null {
    for (let i = this.items.length - 1; i >= 0; i--) if (this.items[i]!.kind === kind) return this.items[i]!;
    return null;
  }

  /** Everything up to `id` has been seen (never moves back, never past the newest). */
  markSeen(id: number): number {
    const newest = this.items.at(-1)?.id ?? 0;
    const to = Math.min(Math.max(0, Math.floor(id)), newest);
    if (to > this.seen) { this.seen = to; this.flush(); }
    return this.seen;
  }

  /** The newest id kept (0: none). */
  newest(): number { return this.items.at(-1)?.id ?? 0; }

  /** M-5355: the change number: a page that has a lower one has missed a notice added, reworded or taken back. */
  revision(): number { return this.rev; }

  unread(): number {
    let n = 0;
    for (let i = this.items.length - 1; i >= 0 && this.items[i]!.id > this.seen; i--) n++;
    return n;
  }

  view(): WebNoticesView {
    return { items: [...this.items].reverse(), seen: this.seen, unread: this.unread(), rev: this.rev };
  }

  private flush(): boolean {
    try {
      atomicWriteFileSync(this.path, JSON.stringify({ v: 1, next: this.next, seen: this.seen, rev: this.rev, items: this.items, ...(this.instructionLoss.size ? { instructionLoss: [...this.instructionLoss] } : {}) }) + "\n", { mode: 0o600 });
      this.warned = false;
      return true;
    } catch (err) {
      if (!this.warned) this.log.warn({ err: (err as Error).message, path: this.path }, "Web notices could not be saved; a restart forgets the newest");
      this.warned = true;
      return false;
    }
  }
}
