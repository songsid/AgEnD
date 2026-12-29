import type { HubOwnerLease } from "./owner-lease.js";
import { ownsHubTransport } from "./owner-protocol.js";
import { readHubSqlRow } from "./read-statement.js";
/** S1's metadata repository. S5 supplies an already-private SQLite DB and audit writer. */
import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { epoch, hash, person, uuid, identifier, plain, validated, parseStrictJson, HubProtocolError } from "./validation.js";
import type { HubAuditRecord } from "./types.js";
import { auditHubRemoval, isHubRemoval } from "./audit/removals.js";
const pairing = z.strictObject({ id: uuid, owner: person, codeHash: hash.nullable(), expiresAt: epoch,
  fleetId: uuid.nullable(), claimHash: hash.nullable(), fingerprint: hash.nullable(), ownerConfirmed: z.boolean(), adminApproved: z.boolean(),
  approvedBy: person.optional(), state: z.enum(["offered", "pending", "claimed", "revoked"]),
  /** Only self-service offers carry this server-authenticated origin; never an administrator approval. */
  automatic: z.strictObject({ label: plain(120), initiatingSessionId: identifier }).optional() });
const fleet = z.strictObject({ id: uuid, owner: person, credentialHash: hash.nullable(), generation: epoch,
  status: z.enum(["active", "revoked"]), label: plain(120).optional() });
/** Active Fleets a Hub takes. The state holds at most this many rows in all, revoked ones included (addHubFleet). */
export const HUB_MAX_FLEETS = 256;
const stateSchema = z.strictObject({ v: z.literal(1), revision: epoch, revocationVersion: epoch, nextLinkEpoch: epoch,
  pairings: z.array(pairing).max(64), fleets: z.array(fleet).max(HUB_MAX_FLEETS),
  buckets: z.array(z.strictObject({ key: hash, since: epoch, attempts: epoch })).max(1024) });
export type HubTransportState = z.infer<typeof stateSchema>;
export interface HubVersionFloor {
  /** Private durable companion, not part of a restorable older DB snapshot. Missing/corrupt existing state must throw. */
  read(): number;
  /** Raise durably BEFORE DB commit. A crash between these writes deliberately freezes the old DB. */
  raise(revision: number): void;
}
export interface HubTransportStoreOptions {
  floor: HubVersionFloor;
  /** Must write into this exact DB transaction synchronously; missing/failed audit refuses the mutation. */
  appendAudit(record: HubAuditRecord, database: Database.Database): void;
}
export function migrateHubTransportStore(db: Database.Database): void {
  db.exec("CREATE TABLE IF NOT EXISTS hub_transport_state (singleton INTEGER PRIMARY KEY CHECK(singleton=1), state TEXT NOT NULL)");
  // M-5210: ids of revoked Fleets that left the state to make room. The id alone, for the Hub's lifetime: a joining Fleet
  // names its own id and starts at generation 1, while that id's shares and receipts stay in this database.
  db.exec("CREATE TABLE IF NOT EXISTS hub_retired_fleets (fleet_id TEXT PRIMARY KEY) WITHOUT ROWID");
}
// Version 2 persists the approver identity; older binaries must refuse rather than reinterpret that proof.
// Version 3 adds the retired ids; an older binary would take one of them for an unknown, unused Fleet.
export const HUB_TRANSPORT_MIGRATION = Object.freeze({ component: "s1-transport", version: 3, up: migrateHubTransportStore });
export function freeHubFleetPlaces(state: HubTransportState): number {
  return Math.max(0, HUB_MAX_FLEETS - state.fleets.filter(f => f.status === "active").length);
}
const retiredFleet = (db: Database.Database, fleetId: string): boolean =>
  readHubSqlRow(db, "SELECT 1 FROM hub_retired_fleets WHERE fleet_id=?", fleetId) !== undefined;
/**
 * The only way a Fleet enters the state, inside the caller's own mutate(). Active Fleets count against the limit; a revoked
 * row gives up its place when the state is full (the one that joined first), and its id stays refused.
 */
export function addHubFleet(state: HubTransportState, db: Database.Database, row: HubTransportState["fleets"][number]): void {
  if (!db.inTransaction) throw new HubProtocolError("unavailable");
  if (freeHubFleetPlaces(state) < 1 || state.fleets.some(f => f.id === row.id) || retiredFleet(db, row.id)) throw new HubProtocolError("backpressure");
  while (state.fleets.length >= HUB_MAX_FLEETS) {
    const [old] = state.fleets.splice(state.fleets.findIndex(f => f.status === "revoked"), 1);
    db.prepare("INSERT INTO hub_retired_fleets(fleet_id) VALUES(?)").run(old!.id);
  }
  state.fleets.push(row);
}
/** No file opening or migration on import/construction; initialization is explicit and belongs to S5. */
export class HubTransportStore {
  private failed = false;
  private decoded?: { raw: string; template: HubTransportState };
  constructor(private readonly db: Database.Database, private readonly options: HubTransportStoreOptions) {}
  private owner?: { current(): boolean; image?: HubTransportState };

  /** Called only after the package update settles. No durable schema changes.
   * Same-connection triggers invalidate even on rollback. Never publish a
   * transaction-local image (including beforePublish's temporary revision). */
  enableOwnedReads(lease: HubOwnerLease): void {
    const db = this.db;
    if (this.owner || !ownsHubTransport(db, lease)) return;
    const sample = db.prepare("PRAGMA data_version").pluck();
    const version = sample.get();
    if (!Number.isSafeInteger(version)) return;
    db.function("agend_transport_dirty", () => { if (this.owner) this.owner.image = undefined; return null; });
    db.transaction(() => {
      for (const op of ["INSERT", "DELETE", "UPDATE"]) {
        db.exec(`CREATE TEMP TRIGGER agend_transport_${op} BEFORE ${op} ON main.hub_transport_state
          BEGIN SELECT agend_transport_dirty(); END`);
      }
    })();
    this.owner = { current: () => lease.held() && sample.get() === version };
    this.checkedImage();
  }
  initialize(): void {
    if (this.db.prepare("SELECT 1 FROM hub_transport_state WHERE singleton=1").get()) throw new HubProtocolError("conflict");
    if (this.options.floor.read() !== 0) throw new HubProtocolError("uncertain");
    const initial: HubTransportState = { v: 1, revision: 0, revocationVersion: 0, nextLinkEpoch: 0, pairings: [], fleets: [], buckets: [] };
    this.db.prepare("INSERT INTO hub_transport_state(singleton,state) VALUES(1,?)").run(JSON.stringify(initial));
  }
  /** Freshly checked internal image; it never escapes to a caller or callback. */
  private checkedImage(): HubTransportState {
    if (this.failed) throw new HubProtocolError("uncertain");
    try {
      const owner = this.owner;
      if (owner && !owner.current()) throw new HubProtocolError("uncertain");
      if (owner?.image) return owner.image;
      const row = readHubSqlRow(this.db, "SELECT state FROM hub_transport_state WHERE singleton=1") as { state: string } | undefined;
      if (!row) throw new HubProtocolError("uncertain");
      // Legacy mounts and invalidated images always check both authorities.
      const known = this.decoded?.raw === row.state ? this.decoded : undefined;
      const state = known ? known.template : validated(stateSchema, parseStrictJson(row.state, 2 * 1024 * 1024));
      const floor = this.options.floor.read();
      if (!Number.isSafeInteger(floor) || floor < 0 || floor !== state.revision
        || new Set(state.pairings.map(x => x.id)).size !== state.pairings.length
        || new Set(state.fleets.map(x => x.id)).size !== state.fleets.length) throw new HubProtocolError("uncertain");
      if (!known) this.decoded = { raw: row.state, template: state };
      if (owner && !this.db.inTransaction) {
        if (!owner.current()) throw new HubProtocolError("uncertain");
        owner.image = state;
      }
      return state;
    } catch { this.failed = true; throw new HubProtocolError("uncertain"); }
  }
  read(): HubTransportState {
    try { return structuredClone(this.checkedImage()); }
    catch { this.failed = true; throw new HubProtocolError("uncertain"); }
  }
  /** Currentness-only consumers own two scalar values, never the retained transport graph. */
  readVersion(): Pick<HubTransportState, "revision" | "revocationVersion"> {
    const state = this.checkedImage();
    return { revision: state.revision, revocationVersion: state.revocationVersion };
  }
  /**
   * S-345/S-346 F6: one Fleet's binding head (status, generation) and the authorization version, as scalars. The same
   * checked image as read(), without copying the graph.
   */
  fleetHead(fleetId: string): { status: HubTransportState["fleets"][number]["status"]; generation: number; revocationVersion: number } | null {
    const state = this.checkedImage(), fleet = state.fleets.find(f => f.id === fleetId);
    return fleet ? { status: fleet.status, generation: fleet.generation, revocationVersion: state.revocationVersion } : null;
  }
  /** Fleets this Hub revoked: those still in the state, and those whose row has since given up its place. */
  revokedFleets(): { has(fleetId: string): boolean } {
    const rows = new Map(this.checkedImage().fleets.map(f => [f.id, f.status === "revoked"]));
    return { has: fleetId => rows.get(fleetId) ?? retiredFleet(this.db, fleetId) };
  }
  /** owningDb is callback-scoped, for a same-transaction participant; never stash or use it after change returns. */
  mutate<T>(event: Omit<HubAuditRecord, "id" | "sequence" | "policyVersion">, change: (state: HubTransportState, owningDb: Database.Database) => T,
    beforePublish?: () => void): T {
    let writing = false;
    try {
      const committed = this.db.transaction(() => {
        const state = this.read(), previous = JSON.stringify(state);
        // Schema parsing may reorder known keys. Fence the exact stored image, not a
        // serialization of the parsed value; valid unchanged rows need not share its order.
        const previousStored = beforePublish ? (readHubSqlRow(this.db, "SELECT state FROM hub_transport_state WHERE singleton=1") as { state: string }).state : undefined;
        const result = change(state, this.db);
        if (result && typeof (result as { then?: unknown }).then === "function") throw new HubProtocolError();
        state.revision++;
        validated(stateSchema, state);
        writing = true;
        // The independent floor advances before either transactional write. An audit/DB failure must
        // remain unconfirmed after restart, rather than silently restoring the prior authorization.
        // The audit callback may reenter before SQLite fires a trigger.
        if (this.owner) this.owner.image = undefined;
        this.options.floor.raise(state.revision);
        const record = { ...event, id: randomUUID(), sequence: state.revision, policyVersion: state.revocationVersion };
        const removal = isHubRemoval(record);
        if (removal) auditHubRemoval(this.db, record, () => this.options.appendAudit(record, this.db));
        const audited: unknown = removal ? undefined : this.options.appendAudit(record, this.db);
        if (audited && typeof (audited as { then?: unknown }).then === "function") {
          void Promise.resolve(audited).catch(() => {}); throw new HubProtocolError("uncertain");
        }
        if (beforePublish) {
          // The independent floor is already raised. Inside this uncommitted transaction only, match that revision
          // while retaining the previous authorization image so captured permits can fence the last audit.
          const readImage = () => (readHubSqlRow(this.db, "SELECT state FROM hub_transport_state WHERE singleton=1") as { state: string }).state;
          if (readImage() !== previousStored) throw new HubProtocolError("uncertain");
          const staged = JSON.stringify({ ...JSON.parse(previous), revision: state.revision });
          this.db.prepare("UPDATE hub_transport_state SET state=? WHERE singleton=1").run(staged);
          const checked: unknown = beforePublish();
          if (checked && typeof (checked as { then?: unknown }).then === "function") {
            void Promise.resolve(checked).catch(() => {}); throw new HubProtocolError("uncertain");
          }
          if (readImage() !== staged || this.options.floor.read() !== state.revision) throw new HubProtocolError("uncertain");
        }
        this.db.prepare("UPDATE hub_transport_state SET state=? WHERE singleton=1").run(JSON.stringify(state));
        return result;
      }).immediate();
      // Re-read the committed bytes, never retain the mutable callback graph.
      if (this.owner && !this.db.inTransaction) this.checkedImage();
      return committed;
    } catch (error) {
      // Validation/refusal may occur before any write. An advanced floor or failed writer freezes every future read.
      if (writing) this.failed = true;
      try { this.read(); } catch { this.failed = true; }
      throw error;
    }
  }
}
