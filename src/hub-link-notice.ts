/**
 * M-4292: Settings → Hub host changes made over the fixed public link post the never-silent security Notice.
 *
 * The host surfaces are the owner's own prepare → commit (no held change). A prepare made over the link that types a secret
 * (a service account password, a private key) or moves an address is remembered by its reference, for that session only.
 * When the same session commits it and the commit succeeds, the Notice is posted once: it names the change as lines (the
 * field, never its value) and who made it. A prepare or commit on the AgEnD computer itself is never remembered.
 *
 * Fable on #5023: nothing is ever evicted (an evicted entry was a commit with no Notice). A session over the link that
 * already holds PER_SESSION entries is refused its next prepare instead (`hasRoom`, asked before the prepare does any
 * work); an entry lives longer than any prepared reference (TTL_MS against the controls' 5-minute drafts). And the
 * commit is reported as soon as it succeeded — before the handler asks whether it may still answer.
 */
import { performance } from "node:perf_hooks";
import type { HubInitHostOwner } from "./hub/init/types.js";
import { t } from "./locale.js";
import { settingsDisplay } from "./settings-change.js";
import { settingsOutcomeText } from "./settings-confirmation.js";

/** A summary line: a locale key and its arguments, translated when the Notice is posted. */
export interface HubLinkNoticeLine { key: string; args?: string[] }
export interface HubLinkNoticeEntry { kind: "secret" | "link"; lines: HubLinkNoticeLine[] }
interface Remembered extends HubLinkNoticeEntry { who: string; session: string; at: number }
export type HubLinkNoticeSink = (entry: HubLinkNoticeEntry, who: string) => void;

const TTL_MS = 30 * 60_000, PER_SESSION = 32;

export class HubLinkNoticeBook {
  private readonly pending = new Map<string, Remembered>();
  constructor(private readonly sink: HubLinkNoticeSink, private readonly now: () => number = () => performance.now()) {}

  private purge(): void {
    const at = this.now();
    for (const [key, item] of this.pending) if (at - item.at > TTL_MS) this.pending.delete(key);
  }

  /** Before a prepare: may this owner start one? Always on the AgEnD computer; over the link, while its session has room. */
  hasRoom(owner: HubInitHostOwner): boolean {
    if (!owner.overLink) return true;
    this.purge();
    let held = 0;
    for (const item of this.pending.values()) if (item.session === owner.sessionId) held++;
    return held < PER_SESSION;
  }

  /** After a successful prepare: remembered only for a change made over the link, under its session and reference. */
  prepared(owner: HubInitHostOwner, ref: unknown, entry: HubLinkNoticeEntry): void {
    if (!owner.overLink || typeof ref !== "string" || !ref || !entry.lines.length) return;
    this.purge();
    const at = this.now();
    this.pending.set(`${owner.sessionId}\u0000${ref}`, { kind: entry.kind, lines: entry.lines.map(l => ({ ...l, ...(l.args ? { args: [...l.args] } : {}) })),
      who: owner.overLink.who, session: owner.sessionId, at });
  }

  /**
   * After a successful commit by the same session: post its Notice once. `always`, for a commit that moves an address: what
   * to post over the link when no line was remembered (its address is in the commit's own answer). Never throws.
   */
  committed(owner: HubInitHostOwner, ref: unknown, always?: HubLinkNoticeEntry): void {
    const key = typeof ref === "string" ? `${owner.sessionId}\u0000${ref}` : null, item = key === null ? undefined : this.pending.get(key);
    if (key !== null) this.pending.delete(key);
    const entry = item ?? always, who = item?.who ?? owner.overLink?.who;
    if (!entry || who === undefined) return;   // only a change made over the link has a `who`
    try { this.sink({ kind: entry.kind, lines: entry.lines }, who); } catch { /* a Notice never fails the change */ }
  }

  /** A cancelled or failed prepare: forget it. */
  forget(owner: HubInitHostOwner, ref: unknown): void {
    if (typeof ref === "string") this.pending.delete(`${owner.sessionId}\u0000${ref}`);
  }
}

/**
 * The Notice's words: the Settings remote-change Notice with its kind ("changes a secret" / "opens a public link") and one
 * line per change. An address is the admin's own text, shown as the Settings card shows a value (never as markup).
 */
export function hubLinkNoticeText(entry: HubLinkNoticeEntry, who: string): string {
  const lines = entry.lines.map(line => t(line.key, ...(line.args ?? []).map(arg => settingsDisplay(arg)))).join("\n");
  const text = t("settings_confirm.remote_notice", who, t(`settings_confirm.remote_kind_${entry.kind}`), lines, settingsOutcomeText({ state: "applied" }));
  // M-4308: no line to show (an address commit whose origin was missing) leaves no blank row where the lines go.
  return lines ? text : text.replace("\n\n", "\n");
}

/** What a request's owner may hold: the book, when the Fleet runs one. */
export interface HubLinkNoticeDeps { hubLinkNotices?: HubLinkNoticeBook | null }
