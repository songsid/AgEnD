/**
 * S5b audit (S-51; docs/design/hub-composition.md §4). One hash-chained table per database (the Hub's, or a member's
 * own), written synchronously inside the caller's transaction: if the append fails, the caller's transaction aborts,
 * so nothing is accepted, disclosed or reported as changed without its record.
 *
 * - `sequence` is S5's own monotonic key; a caller's record.sequence (S1's store revision) is kept as component_sequence.
 * - Question/answer text lives in hub_audit_content, AES-256-GCM under content.key; S5 generates every ref.
 * - Reads: only the asked owner (owner_at_event) or an assigned auditor; every read appends its own record first.
 * - Retention deletes a contiguous prefix of events and old content, keeping a checkpoint so the chain still verifies.
 */
import type Database from "better-sqlite3";
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { personKeyString } from "../directory/index.js";
import { currentHubTxBuffer, hubTxBuffer, hubTxDatabase, type HubMigration } from "../db.js";
import { HUB_AUDIT_GAP_ACTION, prepareHubAuditGaps, reportHubAuditGaps } from "./removals.js";
import { HUB_PENDING_HOLD_DAYS } from "./pending.js";
import { signalHubAudit } from "./signal.js";
import type { HubAuditContent, HubAuditRecord, HubAuditSink, HubRequestContext, HubTx, PersonKey } from "../types.js";

export const HUB_AUDIT_MIGRATION: HubMigration = Object.freeze({
  component: "s5-audit",
  version: 2,
  up(db: Database.Database) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS hub_audit (
        sequence INTEGER PRIMARY KEY,
        id TEXT NOT NULL UNIQUE,
        at INTEGER NOT NULL,
        request_id TEXT NOT NULL,
        actor TEXT NOT NULL,
        action TEXT NOT NULL,
        result TEXT NOT NULL,
        message_id TEXT, room_id TEXT, fleet_id TEXT, exposure_id TEXT,
        owner_at_event TEXT, grant_id TEXT, grant_revision INTEGER,
        policy_version INTEGER NOT NULL,
        content_ref TEXT, reason_code TEXT,
        component_sequence INTEGER,
        prev_hash TEXT NOT NULL,
        hash TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS hub_audit_at ON hub_audit(at);
      CREATE INDEX IF NOT EXISTS hub_audit_exposure ON hub_audit(exposure_id);
      CREATE INDEX IF NOT EXISTS hub_audit_owner ON hub_audit(owner_at_event);
      CREATE INDEX IF NOT EXISTS hub_audit_fleet ON hub_audit(fleet_id);
      CREATE INDEX IF NOT EXISTS hub_audit_message ON hub_audit(message_id);
      CREATE TABLE IF NOT EXISTS hub_audit_head (singleton INTEGER PRIMARY KEY CHECK(singleton = 1), sequence INTEGER NOT NULL, hash TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS hub_audit_checkpoint (sequence INTEGER PRIMARY KEY, hash TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS hub_audit_content (ref TEXT PRIMARY KEY, record_id TEXT UNIQUE, nonce BLOB NOT NULL, ciphertext BLOB NOT NULL, created_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS hub_audit_content_created ON hub_audit_content(created_at);
      CREATE TABLE IF NOT EXISTS hub_auditors (person_id TEXT PRIMARY KEY, assigned_at INTEGER NOT NULL, assigned_by TEXT NOT NULL);
    `);
    if (!(db.prepare("PRAGMA table_info(hub_audit)").all() as { name: string }[]).some(c => c.name === "code_id")) db.exec("ALTER TABLE hub_audit ADD COLUMN code_id TEXT");
  },
});

const GENESIS = "0".repeat(64);
const RESULTS = new Set(["allowed", "denied", "held", "completed"]);
const ACTION = /^[a-z][a-z0-9.-]{0,127}$/;
/** M-4301: the AgEnD computer's own actor, or the same over the fixed link with its session's label — nothing else. */
const validHostActor = (actor: { kind: "local-host"; via?: unknown; who?: unknown }): boolean => {
  const keys = Object.keys(actor).sort().join(",");
  if (keys === "kind") return true;
  return keys === "kind,via,who" && actor.via === "link" && typeof actor.who === "string"
    && actor.who.length > 0 && actor.who.length <= HUB_AUDIT_LINK_WHO_MAX && !/[\u0000-\u001f\u007f]/.test(actor.who);
};
export const HUB_AUDIT_LINK_WHO_MAX = 128;
const DAY_MS = 86_400_000;

export class HubAuditAccessError extends Error {
  constructor(message = "not allowed to read this audit") {
    super(message);
    this.name = "HubAuditAccessError";
  }
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined);
    entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

interface AuditRow {
  sequence: number;
  id: string;
  at: number;
  request_id: string;
  actor: string;
  action: string;
  result: string;
  message_id: string | null;
  room_id: string | null;
  fleet_id: string | null;
  exposure_id: string | null;
  owner_at_event: string | null;
  grant_id: string | null;
  grant_revision: number | null;
  policy_version: number;
  content_ref: string | null;
  reason_code: string | null;
  code_id: string | null;
  component_sequence: number | null;
  prev_hash: string;
  hash: string;
}

/** The fields the hash covers: everything stored except the hash itself. */
function hashedFields(row: Omit<AuditRow, "hash">): Record<string, unknown> {
  const { prev_hash: _prev, code_id, ...rest } = row;
  // Old chain rows predate code attribution. Null extension bytes must not rewrite their hash.
  return code_id == null ? rest : { ...rest, code_id };
}

function chainHash(prevHash: string, row: Omit<AuditRow, "hash">): string {
  return createHash("sha256").update(`${prevHash}\n${canonical(hashedFields(row))}`).digest("hex");
}

function parsePersonId(id: string | null): PersonKey | undefined {
  if (!id) return undefined;
  const slash = id.indexOf("/");
  return slash > 0 ? { realm: id.slice(0, slash), objectId: id.slice(slash + 1) } : undefined;
}

function toRecord(row: AuditRow): HubAuditRecord {
  const owner = parsePersonId(row.owner_at_event);
  return {
    id: row.id,
    sequence: row.sequence,
    at: row.at,
    requestId: row.request_id,
    actor: JSON.parse(row.actor) as HubAuditRecord["actor"],
    action: row.action,
    result: row.result as HubAuditRecord["result"],
    policyVersion: row.policy_version,
    ...(row.message_id ? { messageId: row.message_id } : {}),
    ...(row.room_id ? { roomId: row.room_id } : {}),
    ...(row.fleet_id ? { fleetId: row.fleet_id } : {}),
    ...(row.exposure_id ? { exposureId: row.exposure_id } : {}),
    ...(owner ? { ownerAtEvent: owner } : {}),
    ...(row.grant_id ? { grantId: row.grant_id } : {}),
    ...(row.grant_revision !== null ? { grantRevision: row.grant_revision } : {}),
    ...(row.content_ref ? { contentRef: row.content_ref } : {}),
    ...(row.reason_code ? { reasonCode: row.reason_code } : {}),
    ...(row.code_id ? { codeId: row.code_id } : {}),
  };
}

export interface HubContentPayload {
  question?: string;
  /** M-5924: the message of the same one-to-one chat this question replies to (`<id>` or `<id>:answer`). It goes with the question. */
  replyTo?: string;
  answer?: string;
  buttons?: import("../types.js").HubAnswerButtons;
  pollBallot?: import("../types.js").HubPollBallot;
}

export interface HubContentStore {
  /** Snapshot inside `tx` for sealing at append or message binding; returns the S5-generated ref to use as the record's contentRef. */
  put(tx: HubTx, payload: HubContentPayload): string;
  /** Internal message storage, not an audit disclosure. The caller appends its metadata-only event in this same transaction. */
  bindMessage(tx: HubTx, ref: string, messageId: string): void;
  /** Erase payloads for a message, while keeping the audit metadata. */
  removeMessage(tx: HubTx, messageId: string, refs: readonly string[]): void;
  removeContent(tx: HubTx, refs: readonly string[]): void;
  redactRoomContext(tx: HubTx, ref: string, question: string): void;
  /** For S3's own room projection after its audience check. undefined once retention removed it. */
  get(ref: string): HubContentPayload | undefined;
}

export interface HubRetentionWindow {
  contentDays: number;
  eventDays: number;
}

export interface HubAuditPurgeChunkOptions {
  contentBatchRows?: number;
  contentBatchBytes?: number;
  eventBatchRows?: number;
  chunkBudgetMs?: number;
  /**
   * M-5865: up to which number the audit recorder has the events. What it doesn't have yet waits `HUB_PENDING_HOLD_DAYS`
   * longer, and no longer than that. Absent: no recorder, nothing waits.
   */
  recordedTo?: () => number;
  current?: () => boolean;
  yieldTurn?: () => Promise<void>;
}

export interface HubAuditPurgeResult {
  content: number;
  events: number;
  contentChunks: number;
  eventChunks: number;
  stopped?: boolean;
}

export interface HubAuditStore extends HubAuditSink {
  /** S1's store bridge: append inside the caller's own transaction on this exact database. */
  appendInTransaction(record: HubAuditRecord, database: Database.Database): void;
  readonly content: HubContentStore;
  /** Walk the chain from the latest checkpoint; reports the first sequence whose hash does not match. */
  verifyChain(): { ok: true; checked: number } | { ok: false; sequence: number };
  /** Assign or remove a security auditor (the change is itself audited, inside the same transaction). */
  setAuditor(tx: HubTx, person: PersonKey, assigned: boolean, by: HubAuditRecord["actor"], requestId: string): void;
  /**
   * Apply retention: content older than contentDays; a contiguous prefix of events older than eventDays, stopping at
   * the first one `retained` keeps (unresolved dedup/revocation evidence).
   */
  purge(retention: HubRetentionWindow, retained?: (record: HubAuditRecord) => boolean,
    roots?: { protectedContentRefs(): readonly string[] }): { content: number; events: number };
  /**
   * W2-14 (P8a): Apply retention in bounded, yielding transactions (content phase, then event phase), rechecking
   * retention policy, live ownership and protected roots inside every commit and advancing the checkpoint atomically
   * with each deleted event prefix.
   */
  purgeChunked(
    retention: HubRetentionWindow | (() => HubRetentionWindow),
    retained?: (record: HubAuditRecord) => boolean,
    roots?: { protectedContentRefs(): readonly string[] },
    options?: HubAuditPurgeChunkOptions,
  ): Promise<HubAuditPurgeResult>;
}

export interface HubAuditOptions {
  db: Database.Database;
  /** 32 random bytes from the private content key file. */
  contentKey: Buffer;
  now?: () => number;
}

export function createHubAudit(options: HubAuditOptions): HubAuditStore {
  const { db } = options;
  if (!Buffer.isBuffer(options.contentKey) || options.contentKey.length !== 32) throw new Error("the Hub content key must be 32 bytes");
  const key = Buffer.from(options.contentKey);
  const now = options.now ?? Date.now;

  const insert = db.prepare(`INSERT INTO hub_audit (sequence, id, at, request_id, actor, action, result, message_id, room_id, fleet_id,
    exposure_id, owner_at_event, grant_id, grant_revision, policy_version, content_ref, reason_code, code_id, component_sequence, prev_hash, hash)
    VALUES (@sequence, @id, @at, @request_id, @actor, @action, @result, @message_id, @room_id, @fleet_id, @exposure_id, @owner_at_event,
    @grant_id, @grant_revision, @policy_version, @content_ref, @reason_code, @code_id, @component_sequence, @prev_hash, @hash)`);
  prepareHubAuditGaps(db);
  const selectHead = db.prepare("SELECT sequence, hash FROM hub_audit_head WHERE singleton = 1");
  const upsertHead = db.prepare("INSERT INTO hub_audit_head(singleton, sequence, hash) VALUES(1, ?, ?) ON CONFLICT(singleton) DO UPDATE SET sequence = excluded.sequence, hash = excluded.hash");
  const selectContent = db.prepare("SELECT record_id, nonce, ciphertext FROM hub_audit_content WHERE ref = ?");
  const insertContent = db.prepare("INSERT INTO hub_audit_content(ref, record_id, nonce, ciphertext, created_at) VALUES(?, ?, ?, ?, ?)");
  const deleteContentByRef = db.prepare("DELETE FROM hub_audit_content WHERE ref=?");
  const deleteMessageContent = db.prepare(`DELETE FROM hub_audit_content WHERE record_id=? OR ref IN (
        SELECT content_ref FROM hub_audit WHERE message_id=? AND content_ref IS NOT NULL
      )`);
  const selectContentRecordId = db.prepare("SELECT record_id FROM hub_audit_content WHERE ref=?");
  const updateContentBody = db.prepare("UPDATE hub_audit_content SET nonce=?,ciphertext=? WHERE ref=?");
  const selectAuditor = db.prepare("SELECT 1 FROM hub_auditors WHERE person_id = ?");
  const selectAuditById = db.prepare("SELECT * FROM hub_audit WHERE id = ?");
  const selectRootBinding = db.prepare(`SELECT c.record_id, a.content_ref FROM hub_audit_content c
    LEFT JOIN hub_audit a ON a.id = c.record_id WHERE c.ref = ?`);
  const selectExpiredContentFirst = db.prepare(`SELECT rowid, ref, created_at, length(ciphertext) AS bytes
    FROM hub_audit_content WHERE created_at < ? ORDER BY created_at ASC, rowid ASC LIMIT ?`);
  const selectExpiredContentAfter = db.prepare(`SELECT rowid, ref, created_at, length(ciphertext) AS bytes
    FROM hub_audit_content WHERE created_at < ? AND (created_at, rowid) > (?, ?) ORDER BY created_at ASC, rowid ASC LIMIT ?`);
  const deleteContentByRowid = db.prepare("DELETE FROM hub_audit_content WHERE rowid = ?");
  const selectAuditHeadLean = db.prepare("SELECT sequence, id, at, hash FROM hub_audit ORDER BY sequence ASC LIMIT ?");
  const selectAuditHeadFull = db.prepare("SELECT * FROM hub_audit ORDER BY sequence ASC LIMIT ?");
  const insertCheckpoint = db.prepare("INSERT INTO hub_audit_checkpoint(sequence, hash, at) VALUES(?, ?, ?) ON CONFLICT(sequence) DO NOTHING");
  const deleteCheckpointBySeq = db.prepare("DELETE FROM hub_audit_checkpoint WHERE sequence = ?");
  const deleteAuditUpTo = db.prepare("DELETE FROM hub_audit WHERE sequence <= ?");

  const validateRetention = (raw: unknown): HubRetentionWindow => {
    if (raw && (typeof raw === "object" || typeof raw === "function") && typeof (raw as { then?: unknown }).then === "function") {
      void Promise.resolve(raw).catch(() => {});
      throw new Error("Hub retention policy must be synchronous");
    }
    const r = raw as Partial<HubRetentionWindow> | null | undefined;
    for (const days of [r?.contentDays, r?.eventDays]) {
      if (!Number.isSafeInteger(days) || (days as number) < 1) throw new Error("Hub retention must be whole days (no default)");
    }
    return { contentDays: r!.contentDays!, eventDays: r!.eventDays! };
  };

  const resolveRoots = (roots?: { protectedContentRefs(): readonly string[] }): { protectedRefs: Set<string>; anchors: Set<string> } => {
    const anchors = new Set<string>(), protectedRefs = new Set<string>();
    if (!roots) return { protectedRefs, anchors };
    const refs: unknown = roots.protectedContentRefs();
    if (refs && typeof (refs as { then?: unknown }).then === "function") {
      void Promise.resolve(refs).catch(() => {}); throw new Error("Hub retention roots must be synchronous");
    }
    if (!Array.isArray(refs)) throw new Error("Hub retention roots must be an array");
    for (const ref of refs) {
      if (typeof ref !== "string" || !/^[a-f0-9]{32}$/.test(ref)) throw new Error("Invalid Hub retention root");
      const bound = selectRootBinding.get(ref) as { record_id: string | null; content_ref: string | null } | undefined;
      if (!bound?.record_id || bound.content_ref !== ref) throw new Error("Hub retention root has no matching audit anchor");
      protectedRefs.add(ref); anchors.add(bound.record_id);
    }
    return { protectedRefs, anchors };
  };

  const checkRetained = (retained: ((record: HubAuditRecord) => boolean) | undefined, row: AuditRow): boolean => {
    if (!retained) return false;
    const keep: unknown = retained(toRecord(row));
    if (keep && typeof (keep as { then?: unknown }).then === "function") {
      void Promise.resolve(keep).catch(() => {});
      throw new Error("Hub retention predicate must be synchronous");
    }
    return Boolean(keep);
  };

  const head = (): { sequence: number; hash: string } => {
    const row = selectHead.get() as { sequence: number; hash: string } | undefined;
    return row ?? { sequence: 0, hash: GENESIS };
  };

  /** The one write path. Caller guarantees we are inside a transaction on `db`. */
  const write = (record: HubAuditRecord, tx?: HubTx): number => {
    if (!db.inTransaction) throw new Error("Hub audit is written only inside a transaction");
    if (record.codeId !== undefined && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(record.codeId)) throw new Error("Hub audit: invalid code id");
    if (!ACTION.test(record.action ?? "")) throw new Error("Hub audit: invalid action");
    if (!RESULTS.has(record.result)) throw new Error("Hub audit: invalid result");
    if (!Number.isSafeInteger(record.at) || !Number.isSafeInteger(record.policyVersion) || record.policyVersion < 0) throw new Error("Hub audit: invalid time or policy version");
    if (!record.actor || !["person", "local-host", "member"].includes(record.actor.kind)) throw new Error("Hub audit: invalid actor");
    if (record.actor.kind === "local-host" && !validHostActor(record.actor)) throw new Error("Hub audit: invalid actor");
    const prev = head();
    const row: Omit<AuditRow, "hash"> = {
      sequence: prev.sequence + 1,
      id: typeof record.id === "string" && record.id ? record.id : randomUUID(),
      at: record.at,
      request_id: typeof record.requestId === "string" && record.requestId ? record.requestId : "-",
      actor: canonical(record.actor),
      action: record.action,
      result: record.result,
      message_id: record.messageId ?? null,
      room_id: record.roomId ?? null,
      fleet_id: record.fleetId ?? null,
      exposure_id: record.exposureId ?? null,
      owner_at_event: record.ownerAtEvent ? personKeyString(record.ownerAtEvent) : null,
      grant_id: record.grantId ?? null,
      grant_revision: record.grantRevision ?? null,
      policy_version: record.policyVersion,
      content_ref: record.contentRef ?? null,
      reason_code: record.reasonCode ?? null,
      code_id: record.codeId ?? null,
      component_sequence: Number.isSafeInteger(record.sequence) ? record.sequence : null,
      prev_hash: prev.hash,
    };
    if (record.contentRef !== undefined) seal(tx, record.contentRef, row.id);
    const hash = chainHash(prev.hash, row);
    insert.run({ ...row, hash });
    upsertHead.run(row.sequence, hash);
    signalHubAudit(db);
    if (record.action !== HUB_AUDIT_GAP_ACTION) reportHubAuditGaps(db, record.at, reasonCode => {
      write({ id: randomUUID(), sequence: 0, at: record.at, requestId: "-", actor: { kind: "local-host" }, action: HUB_AUDIT_GAP_ACTION, result: "held", policyVersion: record.policyVersion, reasonCode });
    });
    return row.sequence;
  };

  // GCM authenticated data binds a payload to its ref and, once its record exists, to that record's immutable id
  // (hub-composition.md §4): a ciphertext moved to another ref or record does not decrypt.
  const aad = (ref: string, recordId: string | null) => Buffer.from(`${ref}\n${recordId ?? ""}`);
  const encrypt = (ref: string, recordId: string | null, json: string) => {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(aad(ref, recordId));
    const body = Buffer.concat([cipher.update(json, "utf8"), cipher.final(), cipher.getAuthTag()]);
    return { nonce, body };
  };
  const decrypt = (ref: string, recordId: string | null, nonce: Buffer, body: Buffer): HubContentPayload => {
    const decipher = createDecipheriv("aes-256-gcm", key, nonce);
    decipher.setAAD(aad(ref, recordId));
    decipher.setAuthTag(body.subarray(body.length - 16));
    const plain = Buffer.concat([decipher.update(body.subarray(0, body.length - 16)), decipher.final()]).toString("utf8");
    return JSON.parse(plain) as HubContentPayload;
  };

  // The owner is chosen after put: either the audit UUID or a private message ID.
  // Snapshot JSON immediately, but seal just once with the final AAD. Each store
  // has its own buffer per live transaction, including nested savepoints.
  type Snapshot = { json: string; at: number };
  const newBatch = () => new Map<string, Snapshot>();
  const store = (ref: string, owner: string | null, value: Snapshot) => {
    const { nonce, body } = encrypt(ref, owner, value.json);
    insertContent.run(ref, owner, nonce, body, value.at);
  };
  const batch = (tx: HubTx) => hubTxBuffer(tx, newBatch, loose => {
    // Preserve the existing retention semantics for unbound, unreadable rows.
    for (const [ref, value] of loose) store(ref, null, value);
  });
  const seal = (tx: HubTx | undefined, ref: string, owner: string) => {
    // appendInTransaction has only the connection. Resolve its active savepoint,
    // never an outer transaction or content already committed to disk.
    const items = tx ? batch(tx) : currentHubTxBuffer(db, newBatch);
    const value = items?.get(ref);
    if (!items || !value) throw new Error("Hub audit: contentRef missing from this transaction or already bound to another record");
    store(ref, owner, value);
    items.delete(ref);
  };

  /** A bound content row, decrypted under its own (ref, record id); `expectedRecordId` must match when given. */
  const readBound = (ref: string, expectedRecordId?: string): HubContentPayload | undefined => {
    const row = selectContent.get(ref) as { record_id: string | null; nonce: Buffer; ciphertext: Buffer } | undefined;
    if (!row || row.record_id === null) return undefined;
    if (expectedRecordId !== undefined && row.record_id !== expectedRecordId) throw new HubAuditAccessError("this content belongs to another record");
    return decrypt(ref, row.record_id, row.nonce, row.ciphertext);
  };

  const sameDb = (tx: HubTx) => {
    if (hubTxDatabase(tx) !== db) throw new Error("Hub audit: the transaction belongs to another database");
  };

  const content: HubContentStore = {
    put(tx, payload) {
      sameDb(tx);
      const clean: HubContentPayload = {};
      if (typeof payload.question === "string") clean.question = payload.question;
      if (typeof payload.replyTo === "string") clean.replyTo = payload.replyTo;
      if (typeof payload.answer === "string") clean.answer = payload.answer;
      if (payload.buttons !== undefined) clean.buttons = payload.buttons;
      if (payload.pollBallot !== undefined) clean.pollBallot = payload.pollBallot;
      const ref = randomBytes(16).toString("hex");
      batch(tx).set(ref, { json: JSON.stringify(clean), at: now() });
      return ref;
    },
    bindMessage(tx, ref, messageId) {
      sameDb(tx);
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(messageId)) throw new Error("Hub content: invalid message binding");
      // Domain-separated from immutable audit-record UUIDs; still authenticated
      // under both the generated ref and its one immutable owner. Never serve loose rows.
      seal(tx, ref, `message:${messageId}`);
    },
    removeMessage(tx, messageId, refs) {
      sameDb(tx);
      for (const ref of new Set(refs)) if (!batch(tx).delete(ref)) deleteContentByRef.run(ref);
      deleteMessageContent.run(`message:${messageId}`, messageId);
    },
    removeContent(tx, refs) {
      sameDb(tx);
      for (const ref of new Set(refs)) if (!batch(tx).delete(ref)) deleteContentByRef.run(ref);
    },
    redactRoomContext(tx, ref, question) {
      sameDb(tx);
      const row = selectContentRecordId.get(ref) as { record_id: string | null } | undefined;
      if (!row || row.record_id === null) throw new Error("Hub content: missing room context");
      const { nonce, body } = encrypt(ref, row.record_id, JSON.stringify({ question }));
      updateContentBody.run(nonce, body, ref);
    },
    get(ref) {
      if (typeof ref !== "string" || !/^[0-9a-f]{32}$/.test(ref)) return undefined;
      return readBound(ref);
    },
  };

  /**
   * Who is asking: resolved asynchronously (fresh session; directory eligibility as the Hub keeps it, M-4143). The scope itself (auditor
   * assignment, ownership) is decided later, synchronously, in the same transaction that records the read and runs the
   * query: nothing is awaited between that check and the data leaving.
   */
  const identity = async (ctx: HubRequestContext): Promise<{ personId: string; actor: HubAuditRecord["actor"] }> => {
    const actor = await ctx.current();
    if (actor.kind !== "directory") throw new HubAuditAccessError("audit is read with a directory identity; the local host is not an auditor");
    const person = await ctx.requirePerson();
    return { personId: personKeyString(person), actor: { kind: "person", person } };
  };
  const isAuditor = (personId: string) => selectAuditor.get(personId) !== undefined;

  const recordRead = (ctx: HubRequestContext, actor: HubAuditRecord["actor"], action: string, extra: Partial<HubAuditRecord> = {}) => {
    write({ id: randomUUID(), sequence: 0, at: now(), requestId: ctx.requestId, actor, action, result: "completed", policyVersion: 0, ...extra } as HubAuditRecord);
  };

  return {
    append(tx, record) {
      sameDb(tx);
      write(record, tx);
    },

    appendInTransaction(record, database) {
      if (database !== db) throw new Error("Hub audit: another database");
      write(record);
    },

    content,

    async read(ctx, scope) {
      const who = await identity(ctx);
      return db.transaction(() => {
        const auditor = isAuditor(who.personId);
        const where: string[] = [];
        const args: unknown[] = [];
        if (!auditor) {
          where.push("owner_at_event = ?");
          args.push(who.personId);
        }
        if (scope.exposureId !== undefined) {
          where.push("exposure_id = ?");
          args.push(scope.exposureId);
        }
        if (scope.after !== undefined) {
          where.push("sequence > ?");
          args.push(scope.after);
        }
        // Recorded first, in the same transaction; a failed record fails the read.
        recordRead(ctx, who.actor, "audit.read", scope.exposureId ? { exposureId: scope.exposureId } : {});
        const rows = db.prepare(`SELECT * FROM hub_audit ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY sequence LIMIT 500`).all(...args) as AuditRow[];
        return rows.map(toRecord);
      }).immediate();
    },

    async readContent(ctx, recordId): Promise<HubAuditContent> {
      const who = await identity(ctx);
      return db.transaction(() => {
        const row = selectAuditById.get(recordId) as AuditRow | undefined;
        if (!row || (!isAuditor(who.personId) && row.owner_at_event !== who.personId)) throw new HubAuditAccessError();
        recordRead(ctx, who.actor, "audit.read-content", { ...(row.message_id ? { messageId: row.message_id } : {}) });
        const payload = row.content_ref ? readBound(row.content_ref, row.id) : undefined;
        const audience: PersonKey[] = [];
        const actor = JSON.parse(row.actor) as HubAuditRecord["actor"];
        if (actor.kind === "person") audience.push(actor.person);
        const owner = parsePersonId(row.owner_at_event);
        if (owner && !audience.some((p) => personKeyString(p) === row.owner_at_event)) audience.push(owner);
        return { recordId: row.id, ...(payload?.question !== undefined ? { question: payload.question } : {}), ...(payload?.answer !== undefined ? { answer: payload.answer } : {}),
          ...(payload?.buttons !== undefined ? { buttons: payload.buttons } : {}), ...(payload?.pollBallot !== undefined ? { pollBallot: payload.pollBallot } : {}), audience };
      }).immediate();
    },

    verifyChain() {
      const checkpoint = db.prepare("SELECT sequence, hash FROM hub_audit_checkpoint ORDER BY sequence DESC LIMIT 1").get() as { sequence: number; hash: string } | undefined;
      let prev = checkpoint?.hash ?? GENESIS;
      let expected = (checkpoint?.sequence ?? 0) + 1;
      let checked = 0;
      for (const row of db.prepare("SELECT * FROM hub_audit WHERE sequence > ? ORDER BY sequence").iterate(checkpoint?.sequence ?? 0) as IterableIterator<AuditRow>) {
        const { hash, ...rest } = row;
        if (row.sequence !== expected || row.prev_hash !== prev || chainHash(prev, rest) !== hash) return { ok: false, sequence: row.sequence };
        prev = hash;
        expected += 1;
        checked += 1;
      }
      // The head must end exactly where the rows (or the checkpoint, or genesis) end: an erased table or suffix is
      // a broken chain even when no row is left to check.
      const h = head();
      if (h.hash !== prev || h.sequence !== expected - 1) return { ok: false, sequence: h.sequence };
      return { ok: true, checked };
    },

    setAuditor(tx, person, assigned, by, requestId) {
      sameDb(tx);
      const id = personKeyString(person);
      if (assigned) db.prepare("INSERT INTO hub_auditors(person_id, assigned_at, assigned_by) VALUES(?, ?, ?) ON CONFLICT(person_id) DO NOTHING").run(id, now(), canonical(by));
      else db.prepare("DELETE FROM hub_auditors WHERE person_id = ?").run(id);
      write({ id: randomUUID(), sequence: 0, at: now(), requestId, actor: by, action: assigned ? "audit.auditor-assigned" : "audit.auditor-removed", result: "completed", policyVersion: 0, ownerAtEvent: person } as HubAuditRecord);
    },

    purge(retention, retained, roots) {
      const policy = validateRetention(retention);
      const t = now();
      return db.transaction(() => {
        const { protectedRefs, anchors } = resolveRoots(roots);
        const contentCut = t - policy.contentDays * DAY_MS;
        let removedContent: number;
        if (protectedRefs.size) {
          db.exec("CREATE TEMP TABLE IF NOT EXISTS hub_retention_protected_content(ref TEXT PRIMARY KEY)");
          db.prepare("DELETE FROM hub_retention_protected_content").run();
          const insert = db.prepare("INSERT INTO hub_retention_protected_content(ref) VALUES(?)");
          for (const ref of protectedRefs) insert.run(ref);
          removedContent = db.prepare("DELETE FROM hub_audit_content WHERE created_at < ? AND ref NOT IN (SELECT ref FROM hub_retention_protected_content)").run(contentCut).changes;
          db.prepare("DELETE FROM hub_retention_protected_content").run();
        } else removedContent = db.prepare("DELETE FROM hub_audit_content WHERE created_at < ?").run(contentCut).changes;
        const eventCut = t - policy.eventDays * DAY_MS;
        let last: { sequence: number; hash: string } | undefined;
        const iter = (retained
          ? db.prepare("SELECT * FROM hub_audit ORDER BY sequence").iterate()
          : db.prepare("SELECT sequence, id, at, hash FROM hub_audit ORDER BY sequence").iterate()) as IterableIterator<AuditRow>;
        for (const row of iter) {
          if (row.at >= eventCut || anchors.has(row.id) || checkRetained(retained, row)) break;
          last = row;
        }
        let removedEvents = 0;
        if (last) {
          // A contiguous prefix only, so the chain verifies from the checkpoint onwards.
          insertCheckpoint.run(last.sequence, last.hash, t);
          removedEvents = deleteAuditUpTo.run(last.sequence).changes;
        }
        write({ id: randomUUID(), sequence: 0, at: t, requestId: "retention", actor: { kind: "local-host" }, action: "audit.purge", result: "completed", policyVersion: 0, reasonCode: `content:${removedContent},events:${removedEvents}` } as HubAuditRecord);
        return { content: removedContent, events: removedEvents };
      }).immediate();
    },

    async purgeChunked(retention, retained, roots, options) {
      const contentBatchRows = options?.contentBatchRows ?? 128;
      const contentBatchBytes = options?.contentBatchBytes ?? 262_144;
      // M-5135: 100 rows (was 250). On a 900 MB copy with the Hub's pragmas, 390k expired events: p99 pause 9–42 ms (250: 62 ms) for
      // about the same total. The rare 100–200 ms pause left is a synchronous=FULL commit waiting on a busy disk; a smaller
      // chunk or a checkpoint between chunks did not remove it (a passive checkpoint is itself a pause of up to ~500 ms).
      const eventBatchRows = options?.eventBatchRows ?? 100;
      const chunkBudgetMs = options?.chunkBudgetMs ?? 8;
      if (!Number.isSafeInteger(contentBatchRows) || contentBatchRows < 1) throw new Error("Hub retention contentBatchRows must be a positive integer");
      if (!Number.isSafeInteger(contentBatchBytes) || contentBatchBytes < 1) throw new Error("Hub retention contentBatchBytes must be a positive integer");
      if (!Number.isSafeInteger(eventBatchRows) || eventBatchRows < 1) throw new Error("Hub retention eventBatchRows must be a positive integer");
      if (!Number.isFinite(chunkBudgetMs) || chunkBudgetMs <= 0) throw new Error("Hub retention chunkBudgetMs must be positive");
      const rawCurrent = options?.current ?? (() => true);
      const current = (): boolean => {
        const ok: unknown = rawCurrent();
        if (ok && (typeof ok === "object" || typeof ok === "function") && typeof (ok as { then?: unknown }).then === "function") {
          void Promise.resolve(ok).catch(() => {});
          throw new Error("Hub retention liveness check must be synchronous");
        }
        return Boolean(ok);
      };
      const yieldTurn = options?.yieldTurn ?? (() => new Promise<void>((resolve) => setImmediate(resolve)));
      const readPolicy = (): HubRetentionWindow => validateRetention(typeof retention === "function" ? retention() : retention);
      // Validate static policy eagerly; dynamic policy is re-read inside every commit.
      if (typeof retention !== "function") validateRetention(retention);

      let totalContent = 0, totalEvents = 0, contentChunks = 0, eventChunks = 0;

      // Phase 1: bounded content deletion using the (created_at, rowid) index order.
      let contentCursor: { createdAt: number; rowid: number } | null = null;
      type ContentRow = { rowid: number; ref: string; created_at: number; bytes: number };
      const contentStep = db.transaction(() => {
        if (!current()) return { stopped: true, deleted: 0, done: false, nextCursor: contentCursor };
        const policy = readPolicy();
        const t = now();
        const { protectedRefs } = resolveRoots(roots);
        const contentCut = t - policy.contentDays * DAY_MS;
        const rows = (contentCursor === null
          ? selectExpiredContentFirst.all(contentCut, contentBatchRows)
          : selectExpiredContentAfter.all(contentCut, contentCursor.createdAt, contentCursor.rowid, contentBatchRows)) as ContentRow[];
        const start = performance.now();
        let deleted = 0, bytes = 0, processed = 0;
        let last: ContentRow | undefined;
        for (const row of rows) {
          if (processed > 0 && (bytes >= contentBatchBytes || performance.now() - start >= chunkBudgetMs)) break;
          processed += 1;
          last = row;
          if (protectedRefs.has(row.ref)) continue;
          deleted += deleteContentByRowid.run(row.rowid).changes;
          bytes += row.bytes;
        }
        const nextCursor = last ? { createdAt: last.created_at, rowid: last.rowid } : contentCursor;
        const done = processed === rows.length && rows.length < contentBatchRows;
        return { stopped: false, deleted, done, nextCursor };
      });

      while (true) {
        if (!current()) return { content: totalContent, events: totalEvents, contentChunks, eventChunks, stopped: true };
        const step = contentStep.immediate();
        if (step.stopped) return { content: totalContent, events: totalEvents, contentChunks, eventChunks, stopped: true };
        contentCursor = step.nextCursor;
        totalContent += step.deleted;
        if (step.deleted > 0 || !step.done) contentChunks += 1;
        if (step.done) break;
        await yieldTurn();
      }

      if (totalContent > 0) await yieldTurn();

      // Phase 2: bounded contiguous-prefix event deletion with atomic checkpoint advancement.
      let runCheckpointSeq: number | null = null;
      const eventStep = db.transaction(() => {
        if (!current()) return { stopped: true, deleted: 0, done: false, checkpointSeq: null as number | null };
        const policy = readPolicy();
        const t = now();
        const { anchors } = resolveRoots(roots);
        const eventCut = t - policy.eventDays * DAY_MS;
        const recorded = options?.recordedTo?.() ?? Number.MAX_SAFE_INTEGER, heldCut = eventCut - HUB_PENDING_HOLD_DAYS * DAY_MS;
        const rows = (retained ? selectAuditHeadFull.all(eventBatchRows) : selectAuditHeadLean.all(eventBatchRows)) as AuditRow[];
        const start = performance.now();
        let last: { sequence: number; hash: string } | undefined;
        let hitStop = false, scanned = 0;
        for (const row of rows) {
          if (scanned > 0 && performance.now() - start >= chunkBudgetMs) break;
          scanned += 1;
          if (row.at >= eventCut || row.sequence > recorded && row.at >= heldCut || anchors.has(row.id) || checkRetained(retained, row)) {
            hitStop = true;
            break;
          }
          last = row;
        }
        if (!last) return { stopped: false, deleted: 0, done: true, checkpointSeq: null as number | null };
        insertCheckpoint.run(last.sequence, last.hash, t);
        if (runCheckpointSeq !== null && runCheckpointSeq < last.sequence) deleteCheckpointBySeq.run(runCheckpointSeq);
        const deleted = deleteAuditUpTo.run(last.sequence).changes;
        const done = hitStop || (scanned === rows.length && rows.length < eventBatchRows);
        return { stopped: false, deleted, done, checkpointSeq: last.sequence };
      });

      while (true) {
        if (!current()) return { content: totalContent, events: totalEvents, contentChunks, eventChunks, stopped: true };
        const step = eventStep.immediate();
        if (step.stopped) return { content: totalContent, events: totalEvents, contentChunks, eventChunks, stopped: true };
        if (step.checkpointSeq !== null) runCheckpointSeq = step.checkpointSeq;
        totalEvents += step.deleted;
        if (step.deleted > 0) eventChunks += 1;
        if (step.done) break;
        await yieldTurn();
      }

      // Phase 3: record the purge outcome once the server is still current.
      const recordStep = db.transaction(() => {
        if (!current()) return false;
        write({ id: randomUUID(), sequence: 0, at: now(), requestId: "retention", actor: { kind: "local-host" }, action: "audit.purge", result: "completed", policyVersion: 0, reasonCode: `content:${totalContent},events:${totalEvents}` } as HubAuditRecord);
        return true;
      });
      if (!current() || !recordStep.immediate()) {
        return { content: totalContent, events: totalEvents, contentChunks, eventChunks, stopped: true };
      }
      return { content: totalContent, events: totalEvents, contentChunks, eventChunks };
    },
  };
}
