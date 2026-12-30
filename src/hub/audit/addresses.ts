/**
 * M-5866: full IP addresses for the audit record, off unless the Hub host's owner turns it on. The Hub's side: which
 * address an attempt or a sign-in came from, the switch, and deleting.
 *
 * Every time it is turned on starts a file of its own (recorder/addresses.ts), so turning it off deletes a file. Until then
 * an address is only in memory. It is never in the Hub's audit, its database, its log, an error or a notice.
 *
 * The switch is in the same file as the people's codes: the Hub's main database would refuse to open in an older AgEnD
 * with a table that one doesn't know.
 */
import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { lstatSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { canonicalIp, isPublicAddress, networkOf } from "../device-gate/address.js";
import { isId } from "./recorder/protocol.js";
import { auditNetworkOf } from "./network.js";
import type { AuditNetwork } from "./recorder/protocol.js";

/** `seen`: where the connection came from. `told`: what a tunnel near the Hub says; whoever can reach the Hub from the office can claim that. */
export interface AuditAddress { readonly seen: string; readonly told: string | null }
type Request = { readonly headers: Readonly<Record<string, unknown>>; readonly socket?: { readonly remoteAddress?: string } };

export function auditAddressOf(req: Request): AuditAddress | null {
  const seen = canonicalIp(req.socket?.remoteAddress);
  if (seen === null) return null;
  const header = req.headers["cf-connecting-ip"];
  return { seen, told: !isPublicAddress(seen) && typeof header === "string" ? canonicalIp(header) : null };
}
/** Of a refused attempt an IPv6 address counts as its /64: whoever has one has all of it. */
export const attemptAddress = (from: AuditAddress): AuditAddress => ({ seen: networkOf(from.seen), told: from.told === null ? null : networkOf(from.told) });
/** Looked up only while addresses are kept: until then nobody gets to see one, not even inside the Hub. */
export type AuditAddressLookup = () => AuditAddress | null;
/** What a refused attempt is noted with. */
export const auditSourceOf = (req: Request): { network: AuditNetwork; address: AuditAddressLookup } => ({ network: auditNetworkOf(req), address: () => auditAddressOf(req) });

const FOLDER = "hub/audit";
const NAME = /^addresses-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.sqlite(?:-journal|-wal|-shm)?$/;
export const addressFile = (epoch: string): string => {
  if (!isId(epoch)) throw new Error("Hub audit: not an address file");
  return `${FOLDER}/addresses-${epoch}.sqlite`;
};
/** Delete every address file but `keep`'s. Whether none is left. Only plain files with exactly such a name. */
export function sweepAuditAddresses(home: string, keep: string | null): boolean {
  let names: string[];
  try { names = readdirSync(join(home, FOLDER)); }
  catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT"; }
  let clean = true;
  for (const name of names) {
    const epoch = NAME.exec(name)?.[1];
    if (!epoch || epoch === keep) continue;
    const path = join(home, FOLDER, name);
    try { if (lstatSync(path).isFile()) unlinkSync(path); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") clean = false; }
  }
  return clean;
}

export interface HubAuditAddressesView {
  readonly on: boolean;
  readonly revision: number;
  /** When it was last turned on or off; null when never. */
  readonly changedAt: number | null;
  /** Off, but a file is still there: deleting it is tried again. */
  readonly deleting: boolean;
}
/** For the Hub host's own Settings. Whoever turns it has checked that it is the Hub host's owner. */
export interface HubAuditAddressesControl {
  read(): HubAuditAddressesView;
  /**
   * Off counts as soon as it is saved, and what is stored is deleted before this answers, or on the next round. Rejects
   * "conflict" when somebody else turned it meanwhile, "unavailable" when the audit can't take the note. `apply` runs the
   * change itself, at once; what it throws leaves everything as it was. `by`: whoever does it over the public link.
   */
  turn(on: boolean, revision: number, by: { readonly who: string } | null, apply?: (change: () => void) => void): Promise<HubAuditAddressesView>;
}
type State = { epoch: string | null; revision: number; changed_at: number | null; unnoted: string | null };
/** Who signed in from where, until the recorder has the event. The oldest go first. */
const SIGN_INS = 4_096;

/** The switch, and what waits in memory. */
export class HubAuditAddresses {
  private readonly signIns = new Map<string, AuditAddress>();
  private current!: State;
  constructor(private readonly db: Database.Database, private readonly now: () => number = Date.now) {
    db.exec(`CREATE TABLE IF NOT EXISTS audit_addresses (singleton INTEGER PRIMARY KEY CHECK(singleton = 1), epoch TEXT, revision INTEGER NOT NULL, changed_at INTEGER, unnoted TEXT);
      INSERT OR IGNORE INTO audit_addresses(singleton, revision) VALUES(1, 1);`);
    this.load();
  }
  private load(): void { this.current = this.db.prepare("SELECT epoch, revision, changed_at, unnoted FROM audit_addresses").get() as State; }
  /** The file in use, null while it is off. */
  get epoch(): string | null { return isId(this.current.epoch) ? this.current.epoch : null; }
  /** Since when this file has been in use. */
  get since(): number | null { return this.epoch === null ? null : this.current.changed_at; }
  view(): Omit<HubAuditAddressesView, "deleting"> { return { on: this.epoch !== null, revision: this.current.revision, changedAt: this.current.changed_at }; }
  /**
   * `unnoted`: who turned it off, kept until the audit has it. Off counts at once and can't wait for the audit; on is only
   * set once the audit has it.
   */
  set(on: boolean, unnoted: string | null = null): void {
    this.db.prepare("UPDATE audit_addresses SET epoch=?, revision=revision+1, changed_at=?, unnoted=?").run(on ? randomUUID() : null, this.now(), unnoted);
    this.load(); this.signIns.clear();
  }
  /** Still on, with a new file: the one before goes. */
  renew(): void { this.db.prepare("UPDATE audit_addresses SET epoch=?, changed_at=?").run(randomUUID(), this.now()); this.load(); this.signIns.clear(); }
  /** Turned off, and the audit doesn't have it yet: who did it, and when. */
  unnoted(): { actor: string; at: number } | null { const s = this.current; return s.unnoted === null ? null : { actor: s.unnoted, at: s.changed_at ?? this.now() }; }
  noted(): void { this.db.prepare("UPDATE audit_addresses SET unnoted=NULL").run(); this.load(); }

  signedIn(request: string, lookup: AuditAddressLookup): void {
    const from = this.epoch === null ? null : lookup();
    if (!from) return;
    if (this.signIns.size >= SIGN_INS) this.signIns.delete(this.signIns.keys().next().value!);
    this.signIns.set(request, from);
  }
  signIn(request: string): AuditAddress | null { return this.signIns.get(request) ?? null; }
  recorded(requests: readonly string[]): void { for (const request of requests) this.signIns.delete(request); }
}
