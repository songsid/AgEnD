import type Database from "better-sqlite3";

export interface RoomStreamProof {
  readonly person: string;
  readonly session: string;
  readonly direct?: { readonly room: string; readonly grant: string; readonly exposure: string; readonly owner: string };
  readonly rooms: ReadonlySet<string>;
  readonly deadline: number;
}

interface Stream extends Omit<RoomStreamProof, "deadline"> {
  deadline: number;
  valid: boolean;
  disconnect(): void;
}

type Scope = "all" | "person" | "session" | "room" | "direct" | "grant" | "exposure";

/**
 * Mount-local authority for room streams. SQL callbacks only invalidate in memory.
 * Socket teardown is deferred so it cannot reenter SQLite from an authority writer.
 */
export function createRoomStreamAuthority(options: {
  dataVersion(): unknown;
  now(): number;
  held(): boolean;
  retired(reason: "foreign-write" | "clock" | "owner" | "mount"): void;
}) {
  const enrolledVersion = options.dataVersion();
  if (!Number.isSafeInteger(enrolledVersion)) throw Error("Invalid SQLite data version");
  const streams = new Set<Stream>();
  const closing = new Set<Stream>();
  let closeScheduled = false;
  let epoch = Symbol();
  let retired = false;
  let lastTime = options.now();

  function scheduleClose(): void {
    if (closeScheduled || !closing.size) return;
    closeScheduled = true;
    setImmediate(() => {
      closeScheduled = false;
      const until = performance.now() + 8;
      for (let i = 0; i < 8 && (i === 0 || performance.now() < until); i++) {
        const stream = closing.values().next().value;
        if (!stream) break;
        closing.delete(stream);
        try { stream.disconnect(); } catch { /* The stream is already fenced. */ }
      }
      scheduleClose();
    });
  }

  function drop(stream: Stream): void {
    if (!stream.valid) return;
    stream.valid = false;
    streams.delete(stream);
    closing.add(stream);
    scheduleClose();
  }

  function invalidate(scope: Scope, id?: string): void {
    epoch = Symbol();
    for (const stream of streams) {
      if (scope === "all" || scope === "room" && stream.rooms.has(id!) ||
        scope === "direct" && stream.direct?.room === id ||
        scope === "grant" && stream.direct?.grant === id ||
        scope === "exposure" && stream.direct?.exposure === id ||
        scope === "person" && (stream.person === id || stream.direct?.owner === id) || scope === "session" && stream.session === id) drop(stream);
    }
  }

  function retire(reason: Parameters<typeof options.retired>[0]): void {
    if (retired) return;
    retired = true;
    invalidate("all");
    try { options.retired(reason); } catch { /* Logging cannot affect the fence. */ }
  }

  function observe(): number | null {
    if (retired) return null;
    if (!options.held()) { retire("owner"); return null; }
    const now = options.now();
    if (!Number.isFinite(now) || now < lastTime) { retire("clock"); return null; }
    lastTime = now;
    try {
      if (options.dataVersion() === enrolledVersion) return now;
    } catch { /* A failed sample retires this mount's fast path too. */ }
    retire("foreign-write");
    return null;
  }

  return {
    beginProof(): symbol | null { return observe() === null ? null : epoch; },
    enroll(start: symbol, proof: RoomStreamProof, disconnect: () => void) {
      const now = observe();
      if (now === null || start !== epoch || !Number.isFinite(proof.deadline) || now >= proof.deadline) return null;
      const stream: Stream = { ...proof, disconnect, valid: true };
      streams.add(stream);
      return {
        current() {
          if (!stream.valid) return false;
          const at = observe();
          if (at !== null && at < stream.deadline) return true;
          drop(stream);
          return false;
        },
        renew(deadline: number) {
          if (stream.valid && !stream.direct && Number.isFinite(deadline)) stream.deadline = deadline;
        },
        release() {
          stream.valid = false;
          streams.delete(stream);
          closing.delete(stream);
        },
      };
    },
    invalidate,
    close() { retire("mount"); },
  };
}

export type RoomStreamAuthority = ReturnType<typeof createRoomStreamAuthority>;

export function sqliteRoomStreamVersion(db: Database.Database): () => unknown {
  const sample = db.prepare("PRAGMA data_version").pluck();
  return () => sample.get();
}

interface AuthorityTable {
  readonly table: string;
  readonly scope: Scope;
  readonly key: string | null;
  readonly watched: readonly string[];
  readonly ignored: readonly string[];
  readonly row?: (image: "OLD" | "NEW") => string;
  readonly insert?: boolean;
  readonly compare?: (column: string) => string;
}

/**
 * Direct proofs also depend on the owner, room, grant and exposure. Invitation and notice
 * projections still authorize their own reads and do not use the room proof.
 */
const authorityTables: readonly AuthorityTable[] = [
  { table: "hub_rooms", scope: "direct", key: "id", insert: false,
    watched: ["id", "asker", "exposure_id", "owner_at_creation", "grant_id", "state", "created_at"], ignored: [] },
  { table: "hub_grants", scope: "grant", key: "id", insert: false,
    watched: ["id", "revision", "owner", "exposure_id", "exposure_revision", "approved_by", "approved_at",
      "subject", "permissions", "starts_at", "expires_at", "state", "subject_kind", "subject_label", "include_nested"], ignored: [] },
  { table: "hub_exposures", scope: "exposure", key: "id", insert: false,
    watched: ["id", "fleet_id", "owner", "display_name", "revision", "state", "data_view_id", "allowed_tools",
      "policy_digest", "frozen_through", "sharing_paused", "sharing_epoch", "personal_agent_id", "source_kind", "answer_only"],
    ignored: ["updated_at"] },
  { table: "hub_people", scope: "person", key: "person", watched: ["person", "realm", "object_id", "status", "last_checked_at"],
    ignored: ["display_name", "login_label"], insert: false,
    compare: column => column === "last_checked_at" ? "NEW.last_checked_at < OLD.last_checked_at" : different(column) },
  { table: "hub_sessions", scope: "session", key: "id",
    watched: ["id", "person", "token_hash", "state", "created_at", "expires_at", "directory_epoch", "seen_at"],
    ignored: [], insert: false, compare: column => column === "seen_at" ? "NEW.seen_at < OLD.seen_at" : different(column) },
  { table: "hub_room_members", scope: "person", key: "subject",
    watched: ["id", "room_id", "kind", "subject", "role", "joined_sequence"],
    ignored: ["read_sequence", "owner_at_join"], row: image => `${image}.kind = 'person'` },
  { table: "hub_directory_epoch", scope: "all", key: null, watched: ["singleton", "epoch"], ignored: [] },
  { table: "hub_session_limits", scope: "all", key: null, watched: ["singleton", "absolute_minutes", "idle_minutes"], ignored: ["revision", "set_at"] },
  { table: "hub_settings_head", scope: "all", key: null, watched: ["singleton", "operation_id", "directory_epoch"], ignored: [] },
  { table: "hub_web_address_head", scope: "all", key: null, watched: ["singleton", "revision", "operation_id"], ignored: [] },
  { table: "hub_member_address_head", scope: "all", key: null, watched: ["singleton", "revision", "operation_id"], ignored: [] },
  // A queued payload may retain content that retention has since dropped.
  { table: "hub_audit_content", scope: "all", key: null, watched: ["ref", "record_id", "nonce", "ciphertext"],
    ignored: ["created_at"], insert: false,
    // The initial seal re-encrypts the same payload in its creation transaction, before it can be queued.
    compare: column => column === "ref" ? different(column) : `(OLD.record_id IS NOT NULL AND ${different(column)})` },
  { table: "hub_room_posts", scope: "room", key: "room_id", watched: ["id", "room_id", "sequence", "content_ref", "answer_to", "reply_to", "together_reply", "deleted_at", "deleted_by"],
    ignored: ["author_kind", "author_id", "author_subject", "author_name", "digest", "mentions",
      "idempotency_key", "created_at", "delivery_id", "stage"], insert: false },
];

const different = (column: string) => `OLD.${column} IS NOT NEW.${column}`;
const triggerPrefix = "agend_stream_";

/** Install against a fully migrated owner connection, and refuse fast mode on any schema or trigger drift. */
export function installRoomStreamTriggers(db: Database.Database, authority: RoomStreamAuthority): boolean {
  if (db.inTransaction || db.pragma("foreign_keys", { simple: true }) !== 1) return false;
  const definitions = new Map<string, string>();
  const callback = "agend_invalidate_room_stream";

  for (const spec of authorityTables) {
    const columns = db.pragma(`table_info(${spec.table})`) as { name: string }[];
    const classified = new Set([...spec.watched, ...spec.ignored]);
    if (columns.length !== classified.size || columns.some(c => !classified.has(c.name))) return false;
    const bump = (image: "OLD" | "NEW") =>
      `SELECT ${callback}('${spec.scope}', ${spec.key === null ? "NULL" : `${image}.${spec.key}`})` +
      (spec.row ? ` WHERE ${spec.row(image)}` : "");
    const add = (action: "insert" | "update" | "delete", statements: string[], predicate = "") => {
      const name = `${triggerPrefix}${spec.table}_${action}`;
      definitions.set(name, `CREATE TRIGGER ${name} AFTER ${action.toUpperCase()} ON main.${spec.table}${predicate} BEGIN ${statements.join("; ")}; END`);
    };
    if (spec.insert !== false) add("insert", [bump("NEW")]);
    add("delete", [bump("OLD")]);
    add("update", [bump("OLD"), bump("NEW")], ` WHEN ${spec.watched.map(spec.compare ?? different).join(" OR ")}`);
  }
  const recursive = db.pragma("recursive_triggers", { simple: true });
  let installed = false;
  try {
    db.pragma("recursive_triggers = ON");
    if (db.pragma("recursive_triggers", { simple: true }) !== 1) return false;
    db.function(callback, (scope: Scope, id: string | null) => {
      try { authority.invalidate(scope, id ?? undefined); }
      catch { authority.close(); }
    });
    installed = db.transaction(() => {
      for (const definition of definitions.values()) db.exec(definition.replace("CREATE TRIGGER", "CREATE TEMP TRIGGER"));
      const installed = db.prepare("SELECT name, sql FROM sqlite_temp_master WHERE type='trigger' AND name GLOB ?")
        .all(`${triggerPrefix}*`) as { name: string; sql: string }[];
      if (installed.length !== definitions.size || installed.some(row => row.sql !== definitions.get(row.name))) {
        throw Error("Room stream authority trigger mismatch");
      }
      return true;
    })();
    return installed;
  } catch { return false; }
  finally { if (!installed && recursive === 0) db.pragma("recursive_triggers = OFF"); }
}
