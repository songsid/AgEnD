/**
 * S5b (S-51; docs/design/hub-composition.md §3–§4): the Hub's private databases. Opening with private modes from the
 * first byte, the per-slice migration registry, the "created together" set check, the Hub-instance binding, and the
 * unit of work (HubUnitOfWork) with `hubTxDatabase` for slices that run their own statements inside it.
 * Nothing here runs on import; only composition calls it, and only while a Hub switch is on.
 */
import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, lstatSync, openSync } from "node:fs";
import { dirname, join } from "node:path";
import { ensurePrivateDirectory, privatePath } from "./private-files.js";
import type { HubTx, HubUnitOfWork } from "./types.js";

/** Composition's closed set of hold reasons (hub-composition.md §2). Each has fleet text (locale "hub.hold.<code>"). */
export const HUB_HOLD_CODES = [
  "hub-incomplete",
  "hub-unsealed",
  "hub-state-newer",
  "hub-state-mismatch",
  "hub-storage",
  "hub-directory-secret",
  "hub-member-pairing",
  "hub-provider-unavailable",
  "service-unavailable",
] as const;
export type HubHoldCode = (typeof HUB_HOLD_CODES)[number];

export class HubStateError extends Error {
  constructor(
    readonly code: HubHoldCode,
    message: string,
  ) {
    super(message);
    this.name = "HubStateError";
  }
}

/** One slice's schema step. `up` must be idempotent for its own version (CREATE … IF NOT EXISTS). */
export interface HubMigration {
  readonly component: string;
  readonly version: number;
  up(db: Database.Database): void;
}

/**
 * The files composition creates together on one side (§3), relative to the AgEnD home. Prerequisites written earlier
 * (S1's identity keys, the sealed manifest, pairing files) are never part of a set.
 */
export interface HubStateSet {
  readonly database: string;
  readonly floors: readonly string[];
  readonly keys: readonly string[];
}

export type HubSetState = "new" | "complete";

/** "new" when no member of the set exists, "complete" when all do; anything else is hub-state-mismatch. */
export function inspectStateSet(home: string, set: HubStateSet): HubSetState {
  const members = [set.database, ...set.floors, ...set.keys];
  const present = members.filter((rel) => {
    try {
      lstatSync(join(home, rel));
      return true;
    } catch {
      return false;
    }
  });
  if (present.length === 0) return "new";
  if (present.length === members.length) return "complete";
  const missing = members.filter((m) => !present.includes(m));
  throw new HubStateError("hub-state-mismatch", `Hub state is partial (missing: ${missing.join(", ")}); nothing is recreated`);
}

const COMPONENT = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** Recovery opens an already migrated database. Missing/unknown versions never trigger creation or migration. */
export function assertHubMigrationsCurrent(db: Database.Database, migrations: readonly HubMigration[]): void {
  const known = new Map<string, number>();
  for (const m of migrations) {
    if (!COMPONENT.test(m.component) || !Number.isSafeInteger(m.version) || m.version < 1 || known.has(m.component)) {
      throw new HubStateError("hub-storage", "invalid recovery migration registry");
    }
    known.set(m.component, m.version);
  }
  let rows: { component: string; version: number }[];
  try { rows = db.prepare("SELECT component, version FROM hub_schema").all() as typeof rows; }
  catch { throw new HubStateError("hub-state-mismatch", "the recovery schema registry is missing"); }
  for (const row of rows) {
    const expected = known.get(row.component);
    if (expected === undefined || row.version > expected) throw new HubStateError("hub-state-newer", "the recovery schema is newer than this build");
    if (row.version !== expected) throw new HubStateError("hub-state-mismatch", "the recovery schema is incomplete");
    known.delete(row.component);
  }
  if (known.size) throw new HubStateError("hub-state-mismatch", "the recovery schema is incomplete");
}

/**
 * Transaction callbacks are synchronous. A thenable result is refused (inside the transaction, so it rolls back), and
 * its eventual settlement is observed so a late rejection is never an unhandled rejection.
 */
function requireSynchronous<T>(result: T, what: string): T {
  if (result && (typeof result === "object" || typeof result === "function") && typeof (result as { then?: unknown }).then === "function") {
    try {
      (result as unknown as PromiseLike<unknown>).then(undefined, () => undefined);
    } catch {
      /* a hostile thenable: refused below either way */
    }
    throw new Error(`Hub ${what} must be synchronous: no awaits inside it`);
  }
  return result;
}

/**
 * Open (or, with `create`, first create) a private SQLite database at `rel` under `home`. The file is created 0600
 * before SQLite touches it; its directory is a private, owned, non-symlink chain (S1's privatePath). WAL/SHM files are
 * checked to be private after the journal mode is set.
 */
export function openHubDatabase(home: string, rel: string, options: { create: boolean; incrementalVacuum?: boolean }): Database.Database {
  let db: Database.Database | undefined;
  try {
    ensurePrivateDirectory(home, dirname(rel).replaceAll("\\", "/"));
    const path = join(home, rel);
    if (options.create) {
      closeSync(openSync(path, "wx", 0o600));
    } else if (!existsSync(path)) {
      throw new HubStateError("hub-state-mismatch", "the Hub database is missing");
    }
    privatePath(home, rel);
    db = new Database(path, { fileMustExist: true });
    // M-5135: a new database whose purged rows can be given back to the disk (reclaimFreePages). Only settable before the
    // first table; an existing one keeps its mode (turning it on later is a full VACUUM).
    if (options.create && options.incrementalVacuum) db.pragma("auto_vacuum = INCREMENTAL");
    db.pragma("journal_mode = WAL");
    db.pragma("foreign_keys = ON");
    db.pragma("busy_timeout = 5000");
    db.pragma("secure_delete = ON");
    db.pragma("synchronous = FULL");
    db.pragma("cache_size = -65536");
    db.pragma("temp_store = MEMORY");
    db.pragma("mmap_size = 268435456");
    for (const suffix of ["-wal", "-shm"]) {
      if (existsSync(path + suffix)) privatePath(home, rel + suffix);
    }
    return db;
  } catch (err) {
    db?.close();
    if (err instanceof HubStateError) throw err;
    throw new HubStateError("hub-storage", `the Hub database could not be opened privately: ${(err as Error).message}`);
  }
}

/**
 * M-5135: give a database's free pages (left by the retention purge) back to the disk, a few at a time. Only a database
 * created with auto_vacuum INCREMENTAL can; any other answers 0 at once. Each step is a short write (8 pages: ≤25 ms on a
 * 900 MB copy with the Hub's pragmas), then the event loop gets a turn; it stops as soon as `current()` is false.
 */
export async function reclaimFreePages(db: Database.Database, current: () => boolean,
  options: { pagesPerStep?: number; yieldTurn?: () => Promise<void> } = {}): Promise<number> {
  const step = options.pagesPerStep ?? 8;
  if (!Number.isSafeInteger(step) || step < 1) throw new Error("pagesPerStep must be a positive integer");
  const yieldTurn = options.yieldTurn ?? (() => new Promise<void>((resolve) => setImmediate(resolve)));
  if (!current() || db.pragma("auto_vacuum", { simple: true }) !== 2) return 0;
  let reclaimed = 0;
  for (;;) {
    if (!current() || db.inTransaction) return reclaimed;
    const free = Number(db.pragma("freelist_count", { simple: true }));
    if (free <= 0) return reclaimed;
    db.pragma(`incremental_vacuum(${step})`);
    reclaimed += free - Number(db.pragma("freelist_count", { simple: true }));
    await yieldTurn();
  }
}

/**
 * Apply every slice's migrations in one immediate transaction. A component stored with a higher version than this
 * build knows, or a component this build does not know at all, means a newer build wrote the database: refuse.
 */
export function applyHubMigrations(db: Database.Database, migrations: readonly HubMigration[]): void {
  const seen = new Set<string>();
  for (const m of migrations) {
    if (!COMPONENT.test(m.component) || !Number.isSafeInteger(m.version) || m.version < 1 || typeof m.up !== "function") {
      throw new HubStateError("hub-storage", `invalid Hub migration ${String(m.component)}`);
    }
    if (seen.has(m.component)) throw new HubStateError("hub-storage", `duplicate Hub migration ${m.component}`);
    seen.add(m.component);
  }
  db.transaction(() => {
    db.exec("CREATE TABLE IF NOT EXISTS hub_schema (component TEXT PRIMARY KEY, version INTEGER NOT NULL)");
    const stored = new Map(
      (db.prepare("SELECT component, version FROM hub_schema").all() as { component: string; version: number }[]).map((r) => [r.component, r.version]),
    );
    for (const [component, version] of stored) {
      if (!seen.has(component)) throw new HubStateError("hub-state-newer", `the Hub database has "${component}" (v${version}), which this version does not know`);
    }
    for (const m of migrations) {
      const current = stored.get(m.component);
      if (current !== undefined && current > m.version) {
        throw new HubStateError("hub-state-newer", `the Hub database has ${m.component} v${current}; this version knows v${m.version}`);
      }
      if (current === m.version) continue;
      requireSynchronous(m.up(db) as unknown, `migration ${m.component}`);
      db.prepare("INSERT INTO hub_schema(component, version) VALUES(?, ?) ON CONFLICT(component) DO UPDATE SET version = excluded.version").run(m.component, m.version);
    }
  }).immediate();
}

/** The database's Hub (or member's Hub) id: written once at creation, compared on every open. */
export const HUB_INSTANCE_MIGRATION: HubMigration = Object.freeze({
  component: "s5-instance",
  version: 1,
  up(db: Database.Database) {
    db.exec("CREATE TABLE IF NOT EXISTS hub_instance (singleton INTEGER PRIMARY KEY CHECK(singleton = 1), hub_id TEXT NOT NULL, created_at INTEGER NOT NULL)");
  },
});

export function bindHubInstance(db: Database.Database, hubId: string, mode: HubSetState, now: number): void {
  const row = db.prepare("SELECT hub_id FROM hub_instance WHERE singleton = 1").get() as { hub_id: string } | undefined;
  if (mode === "new") {
    if (row) throw new HubStateError("hub-state-mismatch", "a new Hub database already has an owner");
    db.prepare("INSERT INTO hub_instance(singleton, hub_id, created_at) VALUES(1, ?, ?)").run(hubId, now);
    return;
  }
  if (!row) throw new HubStateError("hub-state-mismatch", "the Hub database does not say which Hub it belongs to");
  if (row.hub_id !== hubId) throw new HubStateError("hub-state-mismatch", "the Hub database belongs to another Hub");
}

/** Live transactions: a token maps to its database only while its `atomic` callback runs. */
const liveTx = new WeakMap<HubTx, Database.Database>();

/**
 * The database behind a live transaction, for a slice's own statements (S3's repositories). Throws once the
 * transaction has committed or rolled back, so a leaked handle cannot write outside a transaction.
 */
export function hubTxDatabase(tx: HubTx): Database.Database {
  const db = liveTx.get(tx);
  if (!db || !db.inTransaction) throw new Error("Hub transaction is not active");
  return db;
}

// Lazy, savepoint-local state. Even if a caller keeps the opaque token, its data is
// released on either exit. Flushes run inside the same transaction and may abort it.
type TxBuffer = { data: unknown; flush: () => void };
const pending = new WeakMap<HubTx, Map<object, TxBuffer>>();
const currentTx = new WeakMap<Database.Database, HubTx>();

/** Database-only bridges can see an existing buffer only in the innermost unit of work. */
export function currentHubTxBuffer<T>(db: Database.Database, init: () => T): T | undefined {
  const tx = currentTx.get(db);
  if (!tx || !db.inTransaction) return undefined;
  return pending.get(tx)?.get(init)?.data as T | undefined;
}

export function hubTxBuffer<T>(tx: HubTx, init: () => T, flush: (data: T) => void): T {
  if (currentTx.get(hubTxDatabase(tx)) !== tx) throw new Error("Hub transaction is not the current savepoint");
  let buffers = pending.get(tx);
  if (!buffers) pending.set(tx, buffers = new Map());
  const existing = buffers.get(init);
  if (existing) return existing.data as T;
  const data = init();
  buffers.set(init, { data, flush: () => flush(data) });
  return data;
}

/** HubUnitOfWork over one database: immediate transactions; nested calls are savepoints; async work is refused. */
export function createHubUnitOfWork(db: Database.Database): HubUnitOfWork {
  return {
    atomic<T>(work: (tx: HubTx) => T, mode?: "deferred"): T {
      const run = db.transaction(() => {
        const tx: HubTx = Object.freeze({ id: randomUUID() });
        const parent = currentTx.get(db);
        currentTx.set(db, tx);
        liveTx.set(tx, db);
        try {
          const result = requireSynchronous(work(tx), "transaction (atomic)");
          const buffers = pending.get(tx);
          if (buffers) for (const buffer of buffers.values()) requireSynchronous(buffer.flush(), "transaction flush");
          return result;
        } finally {
          if (parent) currentTx.set(db, parent);
          else currentTx.delete(db);
          pending.delete(tx);
          liveTx.delete(tx);
        }
      });
      return db.inTransaction ? run() : mode === "deferred" ? run.deferred() : run.immediate();
    },
  };
}
