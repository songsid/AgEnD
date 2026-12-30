/** Durable member outbox boundary (P1: the representative adapter). No ordinary daemon or terminal API is imported here. */
import { isTestIdentity } from "./test-question-model.js";
import type Database from "better-sqlite3";
import { createCipheriv, createDecipheriv, randomBytes, randomUUID, type KeyObject } from "node:crypto";
import { z } from "zod";
import { messageContentDigest, sha256, verifyLease, verifyQuestionSource } from "./identity.js";
import { questionSourceSchema, type HubQuestionSource, type HubQuestionSourceKind } from "./question-source.js";
import { questionSchema, answerSchema, journalAnswerSchema, receiptSchema, HUB_LIMITS } from "./protocol.js";
import { buttonsDigest } from "./buttons-model.js";
import { parseStrictJson, validated, HubProtocolError, uuid, hash, epoch, person } from "./validation.js";
import type { HubMemberProfile } from "./profile.js";
import type { HubQuestion, HubReceipt, HubAnswer, HubAuthorizationLease, HubAuthorizationRequest, HubRevocation } from "./types.js";
import type { HubVersionFloor } from "./store.js";
// Retain two independently bounded frames: JSON escaping can make their combined payload larger than one frame.
const PAYLOAD_LIMIT = 2 * HUB_LIMITS.frame + 4096;
const rowSchema = z.strictObject({ messageId: uuid, contentDigest: hash, contextDigest: hash, operationId: uuid,
  payload: z.string().max(Math.ceil(PAYLOAD_LIMIT * 4 / 3) + 128), stage: z.enum(["preparing", "queued", "delivered", "consumed", "answered", "rejected", "cancelled", "failed", "uncertain"]),
  sequence: epoch, at: epoch, deliveryId: uuid.nullable(), inputIntent: uuid.nullable(), ackedSequence: epoch });
type Row = z.infer<typeof rowSchema>;
const finishedStage = ["answered", "rejected", "cancelled", "failed"];
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
// Use the same predicate for the partial indexes, admission and cleanup. Unknown states stay open.
const FINISHED = `coalesce(json_extract(value,'$.stage') IN ('${finishedStage.join("','")}')
  AND json_extract(value,'$.sequence') > 0
  AND json_extract(value,'$.ackedSequence') = json_extract(value,'$.sequence'), 0)`;
export interface HubRestrictedOutbox {
  /**
   * Same DB transaction, unique source key. P1: the representative adapter (docs/design/hub-representative-agent.md,
   * approved), which hands the question to the owner's published agent through ordinary delivery; the isolated S4
   * context is off and uncomposed in P1.
   */
  insert(db: Database.Database, question: HubQuestion, sourceKey: string): string;
  /** Re-reads the unique source row. It must match the same question and restricted context or throw. */
  lookup(db: Database.Database, question: HubQuestion, sourceKey: string): string | null;
}
export interface HubKnownMessagesPage {
  messages: readonly { messageId: string; contentDigest: string }[];
  nextAfterMessageId: string | null;
}
export interface HubUnackedReceiptsPage {
  receipts: readonly HubReceipt[]; nextAfterSequence: number; more: boolean;
}
const pageLimit = z.number().int().min(1).max(128).default(128);
const knownPage = z.strictObject({ afterMessageId: uuid.optional(), limit: pageLimit });
const receiptsPage = z.strictObject({ afterSequence: epoch.default(0), limit: pageLimit });
export interface HubJournalOptions {
  hubId: string; encryptionKey: Buffer; floor: HubVersionFloor; outbox: HubRestrictedOutbox; now?: () => number;
  /** Now in the Hub's time (src/hub/clock.ts HubClock): a lease is judged in it. Unset: `now`. */
  hubNow?: () => number;
}
export function migrateHubMemberJournal(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS hub_member_meta(singleton INTEGER PRIMARY KEY CHECK(singleton=1), revision INTEGER NOT NULL, receipt_sequence INTEGER NOT NULL, revocation_version INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS hub_member_messages(message_id TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS hub_member_open ON hub_member_messages(message_id) WHERE NOT ${FINISHED};
    CREATE INDEX IF NOT EXISTS hub_member_finished ON hub_member_messages(json_extract(value,'$.at')) WHERE ${FINISHED};`);
  const columns = db.pragma("table_info(hub_member_meta)") as { name: string }[];
  if (!columns.some(c => c.name === "pruned_through")) db.exec("ALTER TABLE hub_member_meta ADD COLUMN pruned_through INTEGER NOT NULL DEFAULT 0");
  if (!columns.some(c => c.name === "binding")) db.exec("ALTER TABLE hub_member_meta ADD COLUMN binding TEXT");
}
export const HUB_MEMBER_JOURNAL_MIGRATION = Object.freeze({ component: "s1-member-journal", version: 3, up: migrateHubMemberJournal });
const pairingBindingSchema = z.strictObject({ fleetId: uuid, owner: person, issuerKeyId: hash });
type PairingBinding = z.infer<typeof pairingBindingSchema>;
const bindingKey = (b: PairingBinding) => JSON.stringify([b.fleetId, b.owner.realm, b.owner.objectId, b.issuerKeyId]);
/** Signature refresh may change time/nonce/revocation but cannot redirect a previously admitted question. */
export function questionContextDigest(q: HubQuestion): string {
  const e = q.identity;
  return sha256(JSON.stringify(["agend-hub-message-v1", e.issuer, e.issuerKeyId, e.messageId, e.asker.realm, e.asker.objectId,
    e.owner.realm, e.owner.objectId, e.destinationFleetId, e.exposureId, e.roomId, e.grantId, e.grantRevision, e.exposureRevision, e.contentDigest]));
}
export class HubMemberJournal {
  private failed = false;
  private nextSweep = 0;
  constructor(private readonly db: Database.Database, private readonly options: HubJournalOptions) {
    validated(uuid, options.hubId); if (options.encryptionKey.length !== 32) throw new HubProtocolError();
    // M-5945: outside the versioned schema and the encrypted row on purpose. An older build refuses a newer schema version
    // and any field it doesn't know in that row, so a rollback would lose the whole journal; this table it just ignores.
    db.exec("CREATE TABLE IF NOT EXISTS hub_member_question_sources(message_id TEXT PRIMARY KEY, statement TEXT NOT NULL)");
  }
  private now(): number { return this.options.now?.() ?? Date.now(); }
  initialize(): void {
    if (this.options.floor.read() !== 0 || this.db.prepare("SELECT 1 FROM hub_member_meta").get()) throw new HubProtocolError("conflict");
    this.db.prepare("INSERT INTO hub_member_meta(singleton,revision,receipt_sequence,revocation_version) VALUES(1,0,0,0)").run();
  }
  /** Composition only, BEFORE recovery. Never relabel a legacy journal as a newly paired Fleet. */
  bindPairing(profile: Pick<HubMemberProfile, "fleetId" | "owner" | "issuerKeyId">,
    exposures: readonly { committed: { exposure: { fleetId: string; owner: HubMemberProfile["owner"] } } | null; staged: { exposure: { fleetId: string; owner: HubMemberProfile["owner"] } } | null }[]): boolean {
    this.meta();
    const target = validated(pairingBindingSchema, { fleetId: profile.fleetId, owner: profile.owner, issuerKeyId: profile.issuerKeyId });
    const raw = (this.db.prepare("SELECT binding FROM hub_member_meta WHERE singleton=1").get() as { binding: string | null }).binding;
    if (raw !== null) return bindingKey(validated(pairingBindingSchema, parseStrictJson(raw))) === bindingKey(target);
    let observed: PairingBinding | undefined;
    const identities = new Map<string, HubQuestion["identity"]>();
    const observe = (b: PairingBinding) => { b = validated(pairingBindingSchema, b); if (observed && bindingKey(observed) !== bindingKey(b)) throw new HubProtocolError("uncertain"); observed = b; };
    // Decrypt/authenticate every row. No question or answer bytes escape this method.
    for (const r of this.db.prepare("SELECT message_id FROM hub_member_messages").all() as { message_id: string }[]) {
      const e = this.decrypt(this.row(r.message_id)!).question.identity;
      if (e.issuer !== this.options.hubId) throw new HubProtocolError("uncertain");
      observe({ fleetId: e.destinationFleetId, owner: e.owner, issuerKeyId: e.issuerKeyId });
      identities.set(e.messageId, e);
    }
    for (const row of exposures) for (const value of [row.committed, row.staged]) if (value !== null) {
      observe({ fleetId: value.exposure.fleetId, owner: value.exposure.owner, issuerKeyId: observed?.issuerKeyId ?? target.issuerKeyId });
    }
    if (!observed) {
      if (this.meta().receipt_sequence !== 0) throw new HubProtocolError("uncertain");
      // These rows cannot independently establish who owns an old state set. Never adopt orphaned work as empty.
      for (const table of ["hub_representative_questions", "hub_representative_consents", "hub_execution_queue", "hub_execution_contexts", "hub_execution_operations", "hub_execution_attention"]) {
        if (this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)
          && this.db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get()) throw new HubProtocolError("uncertain");
      }
    }
    const has = (table: string) => !!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
    if (observed && has("hub_representative_questions")) {
      for (const r of this.db.prepare("SELECT source,message_id,digest,exposure_id,revision FROM hub_representative_questions").all() as { source: string; message_id: string; digest: string; exposure_id: string; revision: number }[]) {
        const e = identities.get(r.message_id);
        // The representative binds the complete question context, not just its text/content digest.
        if (!e || r.source !== this.source(e.messageId) || r.digest !== this.row(e.messageId)!.contextDigest || r.exposure_id !== e.exposureId || r.revision !== e.exposureRevision) throw new HubProtocolError("uncertain");
      }
    }
    if (observed && has("hub_execution_queue")) {
      for (const r of this.db.prepare("SELECT source,digest FROM hub_execution_queue").all() as { source: string; digest: string }[]) {
        const e = identities.get(r.source.slice(`hub:${this.options.hubId}:`.length));
        if (!e || r.source !== this.source(e.messageId) || r.digest !== this.row(e.messageId)!.contextDigest) throw new HubProtocolError("uncertain");
      }
      // Old S4 work must still belong to an attributed source; no orphan recovery record establishes ownership.
      if (this.db.prepare("SELECT 1 FROM hub_execution_contexts c LEFT JOIN hub_execution_queue q ON q.source=c.source WHERE q.source IS NULL LIMIT 1").get()
        || this.db.prepare("SELECT 1 FROM hub_execution_operations o LEFT JOIN hub_execution_contexts c ON c.id=o.context_id WHERE c.id IS NULL LIMIT 1").get()
        || this.db.prepare("SELECT 1 FROM hub_execution_attention a LEFT JOIN hub_execution_contexts c ON c.id=a.context_id WHERE c.id IS NULL LIMIT 1").get()) throw new HubProtocolError("uncertain");
    }
    const binding = observed ?? target;
    this.change(() => { this.db.prepare("UPDATE hub_member_meta SET binding=? WHERE singleton=1").run(JSON.stringify(binding)); });
    return bindingKey(binding) === bindingKey(target);
  }
  private checkPairing(q: HubQuestion): void {
    const raw = (this.db.prepare("SELECT binding FROM hub_member_meta WHERE singleton=1").get() as { binding: string | null }).binding;
    if (raw !== null) {
      const binding = validated(pairingBindingSchema, parseStrictJson(raw)), e = q.identity;
      if (e.issuer !== this.options.hubId || bindingKey(binding) !== bindingKey({ fleetId: e.destinationFleetId, owner: e.owner, issuerKeyId: e.issuerKeyId })) throw new HubProtocolError("denied");
    }
  }
  private meta(): { revision: number; receipt_sequence: number; revocation_version: number } {
    if (this.failed) throw new HubProtocolError("uncertain");
    const m = this.db.prepare("SELECT revision,receipt_sequence,revocation_version FROM hub_member_meta WHERE singleton=1").get() as { revision: number; receipt_sequence: number; revocation_version: number } | undefined;
    if (!m || ![m.revision, m.receipt_sequence, m.revocation_version].every(n => Number.isSafeInteger(n) && n >= 0) || this.options.floor.read() !== m.revision) { this.failed = true; throw new HubProtocolError("uncertain"); } return m;
  }
  private change<T>(fn: () => T): T {
    let writing = false;
    try { return this.db.transaction(() => {
      const m = this.meta(), result = fn(); writing = true; this.options.floor.raise(m.revision + 1);
      this.db.prepare("UPDATE hub_member_meta SET revision=? WHERE singleton=1").run(m.revision + 1); return result;
    }).immediate(); } catch (error) { if (writing) this.failed = true; throw error; }
  }
  private row(messageId: string): Row | null {
    this.meta(); validated(uuid, messageId); const r = this.db.prepare("SELECT value FROM hub_member_messages WHERE message_id=?").get(messageId) as { value: string } | undefined;
    if (!r) return null;
    const row = validated(rowSchema, parseStrictJson(r.value, 1024 * 1024)); if (row.messageId !== messageId || row.ackedSequence > row.sequence || row.sequence > this.meta().receipt_sequence
      || row.stage === "preparing" && (row.sequence !== 0 || row.deliveryId !== null || row.inputIntent !== null)
      || ["delivered", "consumed", "answered"].includes(row.stage) && !row.inputIntent
      || row.stage !== "preparing" && row.sequence === 0) throw new HubProtocolError("uncertain"); return row;
  }
  private write(row: Row): void { validated(rowSchema, row); this.db.prepare("INSERT INTO hub_member_messages VALUES(?,?) ON CONFLICT(message_id) DO UPDATE SET value=excluded.value").run(row.messageId, JSON.stringify(row)); }
  private source(messageId: string): string { return `hub:${this.options.hubId}:${messageId}`; }
  private aad(row: Pick<Row, "messageId" | "contentDigest" | "contextDigest">): Buffer { return Buffer.from(JSON.stringify(["agend-hub-local-payload-v1", this.options.hubId, row.messageId, row.contentDigest, row.contextDigest])); }
  private encrypt(value: { question: HubQuestion; answer?: HubAnswer }, row: Pick<Row, "messageId" | "contentDigest" | "contextDigest">): string {
    const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", this.options.encryptionKey, iv); cipher.setAAD(this.aad(row));
    const bytes = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
    return [iv, cipher.getAuthTag(), bytes].map(b => b.toString("base64url")).join(".");
  }
  private decrypt(row: Row): { question: HubQuestion; answer?: HubAnswer } {
    try {
      const parts = row.payload.split("."); if (parts.length !== 3 || parts.some(p => !/^[A-Za-z0-9_-]+$/.test(p))) throw Error();
      const [iv, tag, bytes] = parts.map(p => Buffer.from(p, "base64url")); if (iv.length !== 12 || tag.length !== 16) throw Error();
      const cipher = createDecipheriv("aes-256-gcm", this.options.encryptionKey, iv); cipher.setAAD(this.aad(row)); cipher.setAuthTag(tag);
      const payload = validated(z.strictObject({ question: questionSchema, answer: journalAnswerSchema.optional() }), parseStrictJson(Buffer.concat([cipher.update(bytes), cipher.final()]), PAYLOAD_LIMIT));
      if (payload.question.identity.messageId !== row.messageId || payload.question.identity.contentDigest !== row.contentDigest || questionContextDigest(payload.question) !== row.contextDigest) throw Error();
      this.checkPairing(payload.question);
      return payload;
    } catch { this.failed = true; throw new HubProtocolError("uncertain"); }
  }
  // The Hub replays global receipt history. Never ask it to replay a deleted ID, or skip
  // an outstanding ACK. A single durable cursor suffices because sequences never repeat.
  replayCursor(): number {
    const meta = this.meta();
    const { pruned_through } = this.db.prepare("SELECT pruned_through FROM hub_member_meta WHERE singleton=1").get() as { pruned_through: number };
    if (!Number.isSafeInteger(pruned_through) || pruned_through < 0 || pruned_through > meta.receipt_sequence)
      throw new HubProtocolError("uncertain");
    return pruned_through;
  }

  /** Called inside change(), after pairing has been established. Never orphan another store's source. */
  private pruneFinished(): void {
    if (!this.db.prepare("SELECT 1 FROM hub_member_meta WHERE binding IS NOT NULL").get()) return;
    const cutoff = this.now() - RETENTION_MS;
    const candidates = this.db.prepare(`SELECT message_id FROM hub_member_messages WHERE ${FINISHED}
      AND json_extract(value,'$.at') <= ?`).all(cutoff) as { message_id: string }[];
    if (!candidates.length) return;
    const tables = new Set((this.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map(t => t.name));
    const execution = ["hub_execution_queue", "hub_execution_contexts"].filter(table => tables.has(table))
      .map(table => this.db.prepare(`SELECT 1 FROM ${table} WHERE source=?`));
    const representative = tables.has("hub_representative_questions") ? this.db.prepare(
      "SELECT * FROM hub_representative_questions WHERE message_id=? OR source=?") : null;
    const room = tables.has("hub_member_direct_rooms") ? this.db.prepare(
      "SELECT * FROM hub_member_direct_rooms WHERE message_id=?") : null;
    const decision = tables.has("hub_owner_questions") ? this.db.prepare(
      "SELECT * FROM hub_owner_questions WHERE scope='direct' AND message_id=?") : null;
    const { outstanding } = this.db.prepare(`SELECT min(json_extract(value,'$.sequence')) AS outstanding
      FROM hub_member_messages WHERE NOT ${FINISHED}
      AND json_extract(value,'$.sequence') > json_extract(value,'$.ackedSequence')`).get() as { outstanding: number | null };
    const cursor = this.replayCursor();
    let through = cursor;
    const remove = this.db.prepare("DELETE FROM hub_member_messages WHERE message_id=?");
    for (const { message_id: id } of candidates) {
      const source = this.source(id);
      if (execution.some(check => check.get(source))) continue;
      const row = this.row(id)!;
      if (outstanding !== null && row.sequence >= outstanding) continue;
      const { identity } = this.decrypt(row).question;
      // A released handoff and its per-question records expire together. A held handoff
      // may still be retried. Never retire partial, mismatched or independently owned evidence.
      const matches = representative?.all(id, source) as Record<string, unknown>[] | undefined;
      const rep = matches?.[0];
      const direct = room?.get(id) as Record<string, unknown> | undefined;
      const owner = decision?.get(id) as Record<string, unknown> | undefined;
      if (!rep && (direct || owner)) continue;
      if (rep) {
        if (matches?.length !== 1 || rep.state !== "released" || typeof rep.at !== "number" || rep.at > cutoff ||
            rep.source !== source || rep.message_id !== id || rep.id !== row.deliveryId || rep.digest !== row.contextDigest ||
            rep.exposure_id !== identity.exposureId || rep.revision !== identity.exposureRevision) continue;
        if (direct && (direct.room_id !== identity.roomId || direct.exposure_id !== rep.exposure_id || direct.token !== rep.token)) continue;
        if (owner && (owner.exposure_id !== rep.exposure_id || owner.consent_id !== rep.consent_id ||
            !["allow", "decline", "expired"].includes(String(owner.outcome)))) continue;
        if (owner) this.db.prepare("DELETE FROM hub_owner_questions WHERE scope='direct' AND message_id=?").run(id);
        if (direct) this.db.prepare("DELETE FROM hub_member_direct_rooms WHERE message_id=?").run(id);
        this.db.prepare("DELETE FROM hub_representative_questions WHERE message_id=?").run(id);
      }
      remove.run(id);
      through = Math.max(through, row.sequence);
    }
    if (through > cursor) this.db.prepare("UPDATE hub_member_meta SET pruned_through=? WHERE singleton=1").run(through);
  }
  prepare(question: HubQuestion): { operationId: string; receipt: HubReceipt | null } {
    const { source, ...q } = validated(questionSchema, question); if (q.identity.issuer !== this.options.hubId || q.identity.contentDigest !== messageContentDigest("question", q.text, { attachments: q.attachments })) throw new HubProtocolError("denied");
    this.checkPairing(q);
    return this.change(() => {
      const existing = this.row(q.identity.messageId);
      if (existing) {
        if (existing.contentDigest !== q.identity.contentDigest || existing.contextDigest !== questionContextDigest(q)) throw new HubProtocolError("conflict");
        // M-5945: a question sent again keeps what its first arrival proved. Another source is another question, and one that
        // first came without a statement stays without: a later link never raises it.
        const kept = this.sourceStatement(existing.messageId);
        if (source && kept && kept.source !== source.source) throw new HubProtocolError("conflict");
        this.decrypt(existing); return { operationId: existing.operationId, receipt: this.receipt(existing) };
      }
      if (this.db.prepare(`SELECT 1 FROM hub_member_messages WHERE NOT ${FINISHED} LIMIT 1 OFFSET 4095`).get()) throw new HubProtocolError("backpressure");
      // A long-lived link may not restart. Avoid rescanning old, still-referenced rows on every admission.
      const now = this.now();
      if (now >= this.nextSweep) {
        this.pruneFinished();
        this.db.prepare("DELETE FROM hub_member_question_sources WHERE message_id NOT IN (SELECT message_id FROM hub_member_messages)").run();
        this.nextSweep = now + 60 * 60 * 1000;
      }
      const row: Row = { messageId: q.identity.messageId, contentDigest: q.identity.contentDigest, contextDigest: questionContextDigest(q),
        operationId: randomUUID(), payload: "", stage: "preparing", sequence: 0, at: this.now(), deliveryId: null, inputIntent: null, ackedSequence: 0 };
      row.payload = this.encrypt({ question: q }, row); this.write(row);
      this.db.prepare("DELETE FROM hub_member_question_sources WHERE message_id=?").run(row.messageId);
      if (source) this.db.prepare("INSERT INTO hub_member_question_sources VALUES(?,?)").run(row.messageId, JSON.stringify(source));
      return { operationId: row.operationId, receipt: null };
    });
  }
  private sourceStatement(messageId: string): HubQuestionSource | undefined {
    const kept = this.db.prepare("SELECT statement FROM hub_member_question_sources WHERE message_id=?").get(messageId) as { statement: string } | undefined;
    try { return kept && validated(questionSourceSchema, parseStrictJson(kept.statement)); } catch { return undefined; }
  }
  /**
   * M-5945: how this question entered the Hub. The kept statement is checked again, against the encrypted copy of the
   * identity it was signed with, so an edited or misplaced one is unknown, as is any question that came without one.
   */
  questionSource(messageId: string, issuer: { issuerKeyId: string; issuerPublicKey: KeyObject }): HubQuestionSourceKind {
    const row = this.row(messageId); if (!row) return "unknown";
    const { identity } = this.decrypt(row).question;
    try { return identity.issuerKeyId === issuer.issuerKeyId ? verifyQuestionSource(this.sourceStatement(messageId), identity, issuer.issuerPublicKey).source : "unknown"; }
    catch { return "unknown"; }
  }
  private receipt(row: Row): HubReceipt | null {
    if (row.stage === "preparing") return null;
    return validated(receiptSchema, { messageId: row.messageId, contentDigest: row.contentDigest, stage: row.stage,
      sequence: row.sequence, at: row.at, ...(row.deliveryId ? { memberDeliveryId: row.deliveryId } : {}) });
  }
  private advance(row: Row, stage: Exclude<Row["stage"], "preparing">): HubReceipt {
    const m = this.meta(); row.stage = stage; row.at = this.now(); row.sequence = m.receipt_sequence + 1;
    this.db.prepare("UPDATE hub_member_meta SET receipt_sequence=? WHERE singleton=1").run(row.sequence); this.write(row); return this.receipt(row)!;
  }
  private authorize(row: Row, request: HubAuthorizationRequest, lease: HubAuthorizationLease, fence: { current(): boolean; linkEpoch: number; revocationVersion: number }): { question: HubQuestion; answer?: HubAnswer } {
    if (!fence.current() || request.messageId !== row.messageId || fence.revocationVersion < this.meta().revocation_version) throw new HubProtocolError("stale");
    const data = this.decrypt(row);
    if (request.exposureRevision !== data.question.identity.exposureRevision) throw new HubProtocolError("stale");
    verifyLease(lease, request, { ...fence, now: this.options.hubNow?.() ?? this.now() }); return data;
  }
  commitAdmission(question: HubQuestion, request: HubAuthorizationRequest, lease: HubAuthorizationLease, fence: { current(): boolean; linkEpoch: number; revocationVersion: number }): HubReceipt {
    return this.change(() => {
      const row = this.row(question.identity.messageId);
      if (!row || row.contextDigest !== questionContextDigest(question) || row.operationId !== request.operationId || request.phase !== "admit" || !fence.current()) throw new HubProtocolError("stale");
      this.authorize(row, request, lease, fence);
      if (row.stage !== "preparing") return this.receipt(row)!;
      const existing = this.options.outbox.lookup(this.db, question, this.source(row.messageId));
      if (existing) throw new HubProtocolError("uncertain"); // a source row without our atomic receipt is inconsistent, never re-admitted
      const deliveryId = validated(uuid, this.options.outbox.insert(this.db, question, this.source(row.messageId)));
      if (!fence.current()) throw new HubProtocolError("stale");
      row.deliveryId = deliveryId; return this.advance(row, "queued");
    });
  }
  /**
   * The admitted question for its representative hand-off (docs/design/hub-representative-agent.md): only while it is
   * queued with no input intent, i.e. before anything reached the agent. Later stages never re-read the text.
   */
  queuedQuestion(messageId: string): HubQuestion {
    const row = this.row(messageId);
    if (!row || row.stage !== "queued" || row.inputIntent) throw new HubProtocolError("uncertain");
    return this.decrypt(row).question;
  }
  /** #5946: whether this is the Hub's own test question: its signed identity says so, for as long as the row is kept. */
  isTest(messageId: string): boolean {
    const row = this.row(messageId);
    try { return !!row && isTestIdentity(this.decrypt(row).question.identity); } catch { return false; }
  }
  /** A terminal admission refusal records no input or outbox entry; existing committed evidence wins. */
  rejectAdmission(question: HubQuestion, stage: "rejected" | "failed", current: () => boolean): HubReceipt {
    return this.change(() => {
      if (!current()) throw new HubProtocolError("stale");
      const row = this.row(question.identity.messageId);
      if (!row || row.contextDigest !== questionContextDigest(question)) throw new HubProtocolError("uncertain");
      if (row.stage !== "preparing") return this.receipt(row)!;
      if (row.inputIntent || row.deliveryId) throw new HubProtocolError("uncertain");
      const receipt = this.advance(row, stage);
      if (!current()) throw new HubProtocolError("stale");
      return receipt;
    });
  }
  /** A handoff definitively refused before input: end the queued receipt without creating an input intent. */
  failBeforeInput(messageId: string): HubReceipt | null {
    return this.change(() => {
      const row = this.row(messageId);
      if (!row || row.inputIntent || row.stage !== "queued") return null;
      return this.advance(row, "failed");
    });
  }
  /** A proven ended input turn without a saved answer is terminal, never automatically delivered again. */
  finishWithoutAnswer(messageId: string): HubReceipt | null {
    return this.change(() => {
      const row = this.row(messageId);
      if (!row || !row.inputIntent || !["queued", "delivered", "consumed", "uncertain"].includes(row.stage)) return null;
      return this.advance(row, "failed");
    });
  }
  markInputIntent(messageId: string, request: HubAuthorizationRequest, lease: HubAuthorizationLease, fence: { current(): boolean; linkEpoch: number; revocationVersion: number }): void {
    this.change(() => {
      const row = this.row(messageId); if (!row || row.stage !== "queued" || row.inputIntent || request.phase !== "begin" || request.messageId !== messageId || !fence.current()) throw new HubProtocolError("uncertain");
      this.authorize(row, request, lease, fence); row.inputIntent = request.operationId; this.write(row);
    });
  }
  /** Exact pane-submission evidence. Repeated/late notifications never advance a settled row. */
  confirmDelivery(messageId:string):HubReceipt|null {
    return this.change(()=>{const row=this.row(messageId);if(!row||!row.inputIntent||row.stage!=="queued")return null;return this.advance(row,"delivered");});
  }
  recordEvidence(messageId: string, stage: "delivered" | "consumed" | "uncertain"): HubReceipt {
    return this.change(() => {
      const row = this.row(messageId);
      const allows = stage === "delivered" ? row?.stage === "queued" : stage === "consumed" ? row?.stage === "delivered" : row && ["queued", "uncertain"].includes(row.stage);
      if (!row || !row.inputIntent || !allows) throw new HubProtocolError("uncertain");
      return this.advance(row, stage);
    });
  }
  saveAnswer(answer: HubAnswer, request: HubAuthorizationRequest, fence: { current(): boolean; linkEpoch: number; revocationVersion: number }): HubReceipt {
    const a = validated(answerSchema, answer);
    return this.change(() => {
      const row = this.row(a.messageId); if (!row || !row.inputIntent || !["consumed", "uncertain", "answered"].includes(row.stage) || !fence.current()
        || request.phase !== "release-answer" || request.answer.answerId !== a.answerId || request.answer.contentDigest !== a.contentDigest || messageContentDigest("answer", a.text, { reaction: a.reaction, attachments: a.attachments, buttonsDigest: buttonsDigest(a.buttons) }) !== a.contentDigest) throw new HubProtocolError("denied");
      const data = this.authorize(row, request, a.releaseLease, fence);
      if (data.answer) {
        if (data.answer.answerId !== a.answerId || data.answer.contentDigest !== a.contentDigest) throw new HubProtocolError("conflict");
        return this.receipt(row)!;
      }
      // Only the wire needs the marker. The lease digest already distinguishes a reaction from emoji text.
      // Keep the caller's frame intact and the journal readable by a Fleet predating direct-react-v1.
      const { reaction: _wireOnly, ...stored } = a;
      data.answer = stored;
      row.payload = this.encrypt(data, row);
      return this.advance(row, "answered");
    });
  }
  recoverInterruptedInputs(): readonly HubReceipt[] {
    return this.change(() => {
      this.pruneFinished();
      const receipts: HubReceipt[] = [];
      for (const r of this.db.prepare("SELECT message_id FROM hub_member_messages").all() as { message_id: string }[]) {
        const row = this.row(r.message_id)!; this.decrypt(row);
        if (row.inputIntent && row.stage === "queued") receipts.push(this.advance(row, "uncertain"));
      } return receipts;
    });
  }
  reconcile(after: number, ids: readonly { messageId: string; contentDigest: string }[]): readonly HubReceipt[] {
    validated(epoch, after); if (ids.length > 128) throw new HubProtocolError("backpressure"); this.meta();
    const out: HubReceipt[] = [];
    for (const id of ids) {
      validated(uuid, id.messageId); validated(hash, id.contentDigest); const row = this.row(id.messageId);
      if (!row) continue; if (row.contentDigest !== id.contentDigest) throw new HubProtocolError("conflict"); this.decrypt(row);
      const receipt = this.receipt(row); if (receipt && receipt.sequence > after) out.push(receipt);
    } return out.sort((a, b) => a.sequence - b.sequence);
  }
  /** Bounded metadata only; never expose stored question/answer bytes to composition. */
  knownMessages(input: { afterMessageId?: string; limit?: number } = {}): HubKnownMessagesPage {
    const page = validated(knownPage, input); this.meta();
    const rows = this.db.prepare("SELECT message_id FROM hub_member_messages WHERE message_id>? ORDER BY message_id LIMIT ?").all(page.afterMessageId ?? "", page.limit + 1) as { message_id: string }[];
    const messages = rows.slice(0, page.limit).map(id => {
      const row = this.row(id.message_id); if (!row) throw new HubProtocolError("uncertain"); this.decrypt(row);
      return { messageId: row.messageId, contentDigest: row.contentDigest };
    });
    return { messages, nextAfterMessageId: rows.length > page.limit ? messages.at(-1)!.messageId : null };
  }
  unackedReceipts(input: { afterSequence?: number; limit?: number } = {}): HubUnackedReceiptsPage {
    const page = validated(receiptsPage, input); this.meta();
    const rows = this.db.prepare(`SELECT message_id FROM hub_member_messages
      WHERE json_extract(value,'$.stage')!='preparing' AND json_extract(value,'$.sequence')>json_extract(value,'$.ackedSequence')
      AND json_extract(value,'$.sequence')>? ORDER BY json_extract(value,'$.sequence') LIMIT ?`).all(page.afterSequence, page.limit + 1) as { message_id: string }[];
    const receipts = rows.slice(0, page.limit).map(id => {
      const row = this.row(id.message_id); if (!row) throw new HubProtocolError("uncertain"); this.decrypt(row);
      const receipt = this.receipt(row); if (!receipt || row.ackedSequence >= row.sequence || receipt.sequence <= page.afterSequence) throw new HubProtocolError("uncertain"); return receipt;
    });
    return { receipts, nextAfterSequence: receipts.at(-1)?.sequence ?? page.afterSequence, more: rows.length > page.limit };
  }
  revocationVersion(): number { return this.meta().revocation_version; }
  /** A welcome version is a durable lower bound, never a lease or a fabricated scoped revocation. */
  observeRevocationVersion(version: number): void {
    validated(epoch, version); const current = this.revocationVersion();
    if (version < current) throw new HubProtocolError("stale"); if (version === current) return;
    this.change(() => { this.db.prepare("UPDATE hub_member_meta SET revocation_version=? WHERE singleton=1").run(version); });
  }
  acknowledge(receipt: HubReceipt): void {
    const r = validated(receiptSchema, receipt), row = this.row(r.messageId);
    if (!row || row.contentDigest !== r.contentDigest || r.sequence > row.sequence) throw new HubProtocolError("conflict");
    // Older committed evidence may arrive after local evidence advanced. Ignore it, never ACK/downgrade the newer row.
    if (r.sequence < row.sequence) return;
    if (row.stage !== r.stage) throw new HubProtocolError("conflict");
    if (row.ackedSequence === r.sequence) return;
    this.change(() => { row.ackedSequence = r.sequence; this.write(row); });
  }
  fence(revocation: HubRevocation, fenceLocal: (messageId: string) => void): readonly HubReceipt[] {
    return this.change(() => {
      const m = this.meta(); if (revocation.revocationVersion < m.revocation_version) throw new HubProtocolError("stale");
      const results: HubReceipt[] = [];
      for (const r of this.db.prepare("SELECT message_id FROM hub_member_messages").all() as { message_id: string }[]) {
        const row = this.row(r.message_id)!, e = this.decrypt(row).question.identity, scope = revocation.scope;
        const matches = scope.kind === "fleet" ? scope.fleetId === e.destinationFleetId : scope.kind === "exposure" ? scope.exposureId === e.exposureId : scope.kind === "grant" ? scope.grantId === e.grantId : scope.personId === `${e.asker.realm}/${e.asker.objectId}` || scope.personId === `${e.owner.realm}/${e.owner.objectId}`;
        if (matches && !["cancelled", "rejected", "failed"].includes(row.stage)) {
          fenceLocal(row.messageId);
          // Existing positive delivery/consumption/answer evidence is never downgraded by a policy change.
          if (["delivered", "consumed", "answered"].includes(row.stage)) results.push(this.receipt(row)!);
          else results.push(this.advance(row, row.inputIntent ? "uncertain" : "cancelled"));
        }
      }
      this.db.prepare("UPDATE hub_member_meta SET revocation_version=? WHERE singleton=1").run(revocation.revocationVersion); return results;
    });
  }
}
