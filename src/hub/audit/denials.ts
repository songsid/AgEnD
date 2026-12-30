/**
 * M-5864: refused attempts by strangers, as summaries. Anybody who can reach the Hub can cause these, as many as they
 * like, so nothing here writes to the Hub's database, waits, or grows: ten seconds of attempts become one row for each
 * channel, reason, kind of network and known account, with the first and last time and how many.
 *
 * Never kept: the name somebody typed, a header, a path; an address only while the Hub host's owner has that on (M-5866,
 * addresses.ts), beside the row and never as a part of what makes one, so that it never makes more rows. An account is named only when the
 * directory itself chose it for the attempt; noting an attempt costs the same either way, so an answer's time says nothing.
 *
 * A page left open in a browser that is signed out, or that has no device pass, isn't an attempt and isn't noted.
 */
import { randomUUID } from "node:crypto";
import { personKeyString } from "../directory/index.js";
import type { PersonKey } from "../types.js";
import { attemptAddress, type AuditAddressLookup } from "./addresses.js";
import { AUDIT_NETWORKS, EVENT_ADDRESSES, type AuditNetwork } from "./recorder/protocol.js";

/** Where, and every reason there is. */
export const DENIAL_REASONS = Object.freeze({
  "sign-in": ["credentials", "limited", "busy", "other-account", "no-device"],
  "device-code": ["wrong", "ended", "limited", "unknown-name", "no-address"],
  "address": ["names", "cloudflare", "unlisted", "cross-site"],
  "web": ["cross-site", "denied", "limited"],
  "app": ["denied"],
  "join": ["denied", "limited", "invalid", "other"],
  "pairing": ["denied", "busy", "malformed"],
  "member-link": ["denied", "busy", "malformed"],
} as const);
export type DenialChannel = keyof typeof DENIAL_REASONS;
export type DenialReason<C extends DenialChannel = DenialChannel> = (typeof DENIAL_REASONS)[C][number];
export const DENIAL_CHANNELS = Object.freeze(Object.keys(DENIAL_REASONS) as DenialChannel[]);

export interface HubDenial<C extends DenialChannel = DenialChannel> {
  readonly channel: C;
  readonly reason: DenialReason<C>;
  readonly network: AuditNetwork;
  /** Only called while addresses are kept. */
  readonly address?: AuditAddressLookup;
  /** The account the directory chose. Never a name from the request. */
  readonly person?: PersonKey;
}
export type HubDenied = <C extends DenialChannel>(denial: HubDenial<C>) => void;

export interface DenialRow {
  readonly sequence: number; readonly at: number; readonly last: number; readonly count: number;
  readonly channel: DenialChannel; readonly reason: string; readonly network: AuditNetwork; readonly person: string | null;
  readonly addresses: readonly AttemptAddress[];
}
/** The first few addresses of a row, and with `seen` null how many attempts came from others. */
export interface AttemptAddress { readonly seen: string | null; readonly told: string | null; count: number }
/**
 * Rows of ten seconds. The channels where an account can be known have room for many; the others have room for every
 * reason and network there is, so a flood of one never takes another's. What finds no room is counted in one row of its
 * channel, reason `overflow`.
 */
export const DENIAL_LIMITS = Object.freeze({ bucketMs: 10_000, queue: 4_096, keys: Object.freeze({ "sign-in": 512, "device-code": 256 } as Partial<Record<DenialChannel, number>>), others: 32 });

type Count = { at: number; last: number; count: number; readonly channel: DenialChannel; readonly reason: string; readonly network: AuditNetwork; readonly person: string | null; addresses: AttemptAddress[] };
export class HubDenials {
  /** One life of these numbers: a Hub that starts again starts a new one. */
  readonly generation = randomUUID();
  private readonly open = new Map<string, Count>();
  private readonly used = new Map<DenialChannel, number>();
  private queue: DenialRow[] = [];
  private sequence = 0;
  /** The first that was left out and not told yet, and the number of the last. */
  private left: { at: number; to: number } | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private keeps = false;
  /** Everything up to here is recorded. */
  recordedTo = 0;
  constructor(private readonly ready: () => void, private readonly now: () => number = Date.now) {}

  /** From now on with addresses, or without. What was noted before loses them either way: they belong to a file that is gone. */
  keepAddresses(on: boolean): void {
    this.keeps = on;
    for (const count of this.open.values()) count.addresses = [];
    this.queue = this.queue.map(row => ({ ...row, addresses: [] }));
  }
  private from(count: Count, lookup: AuditAddressLookup | undefined): void {
    const address = this.keeps ? lookup?.() ?? null : null;
    if (!address) return;
    const from = attemptAddress(address), known = count.addresses.find(a => a.seen === from.seen && a.told === from.told) ?? count.addresses[EVENT_ADDRESSES];
    if (known) known.count++;
    else count.addresses.push(count.addresses.length < EVENT_ADDRESSES ? { ...from, count: 1 } : { seen: null, told: null, count: 1 });
  }
  readonly note: HubDenied = denial => {
    if (this.closed || !Object.hasOwn(DENIAL_REASONS, denial.channel) || !(DENIAL_REASONS[denial.channel] as readonly string[]).includes(denial.reason)) return;
    const person = denial.person ? personKeyString(denial.person) : null;
    this.add(denial.channel, denial.reason, AUDIT_NETWORKS.includes(denial.network) ? denial.network : "unknown", person, denial.address);
  };
  private add(channel: DenialChannel, reason: string, network: AuditNetwork, person: string | null, address?: AuditAddressLookup): void {
    const key = `${channel}\n${reason}\n${network}\n${person ?? ""}`, at = this.now(), known = this.open.get(key);
    if (known) { known.count++; known.at = Math.min(known.at, at); known.last = Math.max(known.last, at); return this.from(known, address); }
    if (reason !== "overflow") {
      const used = this.used.get(channel) ?? 0;
      if (used >= (DENIAL_LIMITS.keys[channel] ?? DENIAL_LIMITS.others)) return this.add(channel, "overflow", "unknown", null, address);
      this.used.set(channel, used + 1);
    }
    const count: Count = { at, last: at, count: 1, channel, reason, network, person, addresses: [] };
    this.open.set(key, count); this.from(count, address);
    if (!this.timer) { this.timer = setTimeout(() => { this.timer = null; this.settle(); }, DENIAL_LIMITS.bucketMs); this.timer.unref?.(); }
  }
  /**
   * The ten seconds are over. With the queue full (the recorder has been stopped for long) the newest rows are left out;
   * their numbers are used all the same, so the record shows that they are missing.
   */
  private settle(): void {
    for (const count of this.open.values()) {
      const sequence = ++this.sequence;
      if (this.queue.length < DENIAL_LIMITS.queue) this.queue.push({ sequence, ...count });
      else this.left = { at: Math.min(this.left?.at ?? count.at, count.at), to: sequence };
    }
    this.open.clear(); this.used.clear();
    this.ready();
  }
  /** The highest number given out, also to rows that were left out. */
  get settledTo(): number { return this.sequence; }
  /** With everything up to `recorded` in the record: since when some of what was noted may be missing there. Now, when nothing is. */
  wholeUntil(recorded: number): number {
    let until = Math.max(0, this.now());
    for (const count of this.open.values()) until = Math.min(until, count.at);
    for (const row of this.queue) if (row.sequence > recorded) until = Math.min(until, row.at);
    return this.left && this.left.to > recorded ? Math.min(until, this.left.at) : until;
  }
  rows(after: number, limit: number): DenialRow[] {
    const start = this.queue.findIndex(row => row.sequence > after);
    return start < 0 ? [] : this.queue.slice(start, start + limit);
  }
  recorded(to: number): void { this.recordedTo = to; if (this.left && this.left.to <= to) this.left = null; this.queue = this.queue.filter(row => row.sequence > to); }
  waiting(): { rows: number; oldestAt: number | null } { return { rows: this.queue.length, oldestAt: this.queue[0]?.at ?? null }; }
  /** What was noted since is not kept: the record shows from when to when that may be so. */
  close(): void { this.closed = true; if (this.timer) clearTimeout(this.timer); this.timer = null; this.open.clear(); }
}
