/**
 * M-4292: Settings → Hub host changes made over the fixed public link post the never-silent security Notice.
 *
 * The host surfaces are the owner's own prepare → commit (no held change). A prepare made over the link that types a secret
 * (a service account password, a private key) or moves an address is remembered by its reference, for that session only.
 * When the same session commits it and the commit succeeds, the Notice is posted once: it names the change as lines (the
 * field, never its value) and who made it. A prepare or commit on the AgEnD computer itself is never remembered.
 */
import { performance } from "node:perf_hooks";
import type { HubInitHostOwner } from "./init/types.js";
import { t } from "../locale.js";
import { settingsDisplay } from "../settings-change.js";

/** A summary line: a locale key and its arguments, translated when the Notice is posted. */
export interface HubLinkNoticeLine { key: string; args?: string[] }
export interface HubLinkNoticeEntry { kind: "secret" | "link"; lines: HubLinkNoticeLine[] }
interface Remembered extends HubLinkNoticeEntry { who: string; at: number }
export type HubLinkNoticeSink = (entry: HubLinkNoticeEntry, who: string) => void;

const TTL_MS = 30 * 60_000, MAX = 32;

export class HubLinkNoticeBook {
  private readonly pending = new Map<string, Remembered>();
  constructor(private readonly sink: HubLinkNoticeSink, private readonly now: () => number = () => performance.now()) {}

  /** After a successful prepare: remembered only for a change made over the link, under its session and reference. */
  prepared(owner: HubInitHostOwner, ref: unknown, entry: HubLinkNoticeEntry): void {
    if (!owner.overLink || typeof ref !== "string" || !ref || !entry.lines.length) return;
    const at = this.now();
    for (const [key, item] of this.pending) if (at - item.at > TTL_MS) this.pending.delete(key);
    while (this.pending.size >= MAX) this.pending.delete(this.pending.keys().next().value!);
    this.pending.set(`${owner.sessionId}\u0000${ref}`, { kind: entry.kind, lines: entry.lines.map(l => ({ ...l, ...(l.args ? { args: [...l.args] } : {}) })),
      who: owner.overLink.who, at });
  }

  /** After a successful commit by the same session: post its Notice once. Never throws. */
  committed(owner: HubInitHostOwner, ref: unknown): void {
    if (typeof ref !== "string") return;
    const key = `${owner.sessionId}\u0000${ref}`, item = this.pending.get(key);
    this.pending.delete(key);
    if (!item || this.now() - item.at > TTL_MS) return;   // only a prepare made over the link was remembered
    try { this.sink({ kind: item.kind, lines: item.lines }, item.who); } catch { /* a Notice never fails the change */ }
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
  return t("settings_confirm.remote_notice", who, t(`settings_confirm.remote_kind_${entry.kind}`), lines, "applied");
}

/** What a request's owner may hold: the book, when the Fleet runs one. */
export interface HubLinkNoticeDeps { hubLinkNotices?: HubLinkNoticeBook | null }
