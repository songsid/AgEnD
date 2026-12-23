/**
 * Hub attachments (attachments-v1): files stored by digest, each 180 KiB segment AES-256-GCM under the Hub content key
 * (the audit content key), so serving one chunk decrypts one segment. Rows say which room and message a file belongs
 * to and in which direction it travelled. The async transfer helpers yield between batches and use caller-supplied transactions for storage.
 *
 * - A question's file starts as the asker's pending upload (one hour), then is bound to the question that names it.
 * - An answer's file arrives from the member in chunks (`attachment.put`), staged under its id until the whole file is
 *   in and its SHA-256 matches; the answer that names it binds it, re-checking name, type and size.
 * - Retention deletes rows older than `contentDays`, expired uploads and staging, then blobs no row uses.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { HUB_ATTACHMENT_CHUNK, HUB_ATTACHMENT_FILE_MAX, attachmentName } from "../protocol.js";
import { HubProtocolError } from "../validation.js";
import type { HubAttachmentRef } from "../types.js";
import { DOWNLOAD_ONLY, attachmentLimits, classifyAttachment, plainFileName, type HubAttachmentLimits } from "./limits.js";

export const UPLOAD_TTL_MS = 60 * 60 * 1000;
/** Files waiting to be used (an asker's uploads; a fleet's staged answer files) are budgeted, not only aged: per owner of
 * the wait, and in all. A full budget refuses (backpressure) before anything is stored. */
export const HUB_PENDING_BUDGET = Object.freeze({ files: 20, bytes: 100 * 1024 * 1024, totalBytes: 1024 * 1024 * 1024 });
const STAGING_TTL_MS = 60 * 60 * 1000;
const sha = (b: Buffer): string => createHash("sha256").update(b).digest("hex");

function migrate(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS hub_attachment_blobs(sha256 TEXT PRIMARY KEY, size INTEGER NOT NULL, created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS hub_attachment_segments(sha256 TEXT NOT NULL, idx INTEGER NOT NULL, nonce BLOB NOT NULL, ciphertext BLOB NOT NULL, PRIMARY KEY(sha256, idx));
    CREATE TABLE IF NOT EXISTS hub_attachments(id TEXT PRIMARY KEY, sha256 TEXT NOT NULL, name TEXT NOT NULL, size INTEGER NOT NULL, mime TEXT NOT NULL,
      direction TEXT NOT NULL CHECK(direction IN ('question','answer')), state TEXT NOT NULL CHECK(state IN ('pending','staged','bound')),
      fleet_id TEXT, room_id TEXT, uploader TEXT, message_id TEXT, position INTEGER, created_at INTEGER NOT NULL, expires_at INTEGER);
    CREATE INDEX IF NOT EXISTS hub_attachments_message ON hub_attachments(message_id, direction, position);
    CREATE TABLE IF NOT EXISTS hub_attachment_staging(id TEXT NOT NULL, idx INTEGER NOT NULL, fleet_id TEXT NOT NULL, total INTEGER NOT NULL, sha256 TEXT NOT NULL,
      nonce BLOB NOT NULL, ciphertext BLOB NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(id, idx));`);
}
/** Its own component (an older build that meets it refuses to open the state, as for every Hub component). */
export const HUB_ATTACHMENTS_MIGRATION = Object.freeze({ component: "s7-attachments", version: 1, up: migrate });

interface Row { id: string; sha256: string; name: string; size: number; mime: string; direction: "question" | "answer"; state: "pending" | "staged" | "bound";
  fleet_id: string | null; room_id: string | null; uploader: string | null; message_id: string | null; position: number | null; created_at: number; expires_at: number | null }
export type HubAttachmentRow = Readonly<Row>;
export const refOf = (r: Row): HubAttachmentRef => ({ id: r.id, name: r.name, size: r.size, mime: r.mime, sha256: r.sha256 });

export interface HubAttachmentStoreOptions { contentKey: Buffer; now?: () => number; limits?: Partial<HubAttachmentLimits> | null;
  /** Tests only: a smaller pending budget. */
  budget?: Partial<{ files: number; bytes: number; totalBytes: number }> }
type Segment = { nonce: Buffer; body: Buffer };
type Prepared = { digest: string; size: number; segments: Segment[] };
type Read = <T>(work: (db: Database.Database) => T) => T;
type Transfer = { id: string; offset: number; total: number; sha256: string; data: Buffer };
const PAGE = 4;
const turn = () => new Promise<void>(resolve => setImmediate(resolve));

export class HubAttachmentStore {
  private processing = 0;
  private processingBytes = 0;
  /** Charge logical file bytes through publication. HTTP bounds
   * incoming request bodies separately. Refuse excess jobs without queueing. */
  private async process<T>(size: number, run: () => Promise<T>): Promise<T> {
    if (!Number.isSafeInteger(size) || size <= 0 || size > HUB_ATTACHMENT_FILE_MAX) throw new HubProtocolError("invalid");
    if (this.processing >= 8 || this.processingBytes + size > 64 * 1024 * 1024) throw new HubProtocolError("backpressure");
    this.processing++;
    this.processingBytes += size;
    try { return await run(); }
    finally { this.processing--; this.processingBytes -= size; }
  }

  /** The digest is part of the authenticated data, so hash before sealing.
   * Check the second pass too in case the caller changed its buffer at a yield. */
  private async prepare(bytes: Buffer, check: () => void): Promise<Prepared> {
    const hash = createHash("sha256"), verify = createHash("sha256");
    for (let at = 0; at < bytes.length; at += PAGE * HUB_ATTACHMENT_CHUNK) {
      if (at) await turn();
      check();
      hash.update(bytes.subarray(at, at + PAGE * HUB_ATTACHMENT_CHUNK));
    }
    const digest = hash.digest("hex"), segments: Segment[] = [];
    for (let at = 0, i = 0; at < bytes.length; at += HUB_ATTACHMENT_CHUNK, i++) {
      if (i && i % PAGE === 0) { await turn(); check(); }
      const part = bytes.subarray(at, at + HUB_ATTACHMENT_CHUNK);
      verify.update(part);
      segments.push(this.seal(`agend-hub-attachment-v1\n${digest}\n${i}`, part));
    }
    if (verify.digest("hex") !== digest) throw new HubProtocolError("uncertain");
    return { digest, size: bytes.length, segments };
  }

  private publish(db: Database.Database, file: Prepared) {
    const prior = db.prepare("SELECT size FROM hub_attachment_blobs WHERE sha256=?").get(file.digest) as { size: number } | undefined;
    if (prior) {
      if (prior.size !== file.size) throw new HubProtocolError("uncertain");
      return;
    }
    db.prepare("INSERT INTO hub_attachment_blobs(sha256,size,created_at) VALUES(?,?,?)").run(file.digest, file.size, this.now());
    const insert = db.prepare("INSERT INTO hub_attachment_segments(sha256,idx,nonce,ciphertext) VALUES(?,?,?,?)");
    file.segments.forEach((s, i) => insert.run(file.digest, i, s.nonce, s.body));
  }

  async upload<T>(rawName: string, bytes: Buffer, check: () => void,
    commit: (save: (db: Database.Database, roomId: string, uploader: string) => HubAttachmentRef) => T, anyType = false): Promise<T> {
    if (bytes.length > this.limits.fileBytes) throw new HubProtocolError("invalid");
    const name = this.uploadName(rawName), kind = classifyAttachment(name, bytes.subarray(0, 64), anyType);
    if ("refused" in kind) throw new HubAttachmentRefused(kind.refused);
    return this.process(bytes.length, async () => {
      const file = await this.prepare(bytes, check);
      check();
      return commit((db, roomId, uploader) => {
        this.admit(db, { uploader }, file.size);
        this.publish(db, file);
        return this.pendingFile(db, roomId, uploader, name, kind.mime, file.size, file.digest);
      });
    });
  }

  /** Fetch a few encrypted segments per read snapshot. Only the final fenced
   * caller transaction can audit and return the verified plaintext. */
  async download(row: HubAttachmentRow, read: Read, check: () => void): Promise<Buffer> {
    return this.process(row.size, async () => {
      const out = Buffer.allocUnsafe(row.size), hash = createHash("sha256");
      let at = 0;
      for (let i = 0; at < row.size; i += PAGE) {
        if (i) await turn();
        check();
        const page = read(db => db.prepare(`SELECT idx, nonce, ciphertext FROM hub_attachment_segments
          WHERE sha256=? AND idx>=? ORDER BY idx LIMIT ?`).all(row.sha256, i, PAGE) as { idx: number; nonce: Buffer; ciphertext: Buffer }[]);
        if (!page.length) throw new HubProtocolError("expired");
        for (const seg of page) {
          if (seg.idx !== at / HUB_ATTACHMENT_CHUNK) throw new HubProtocolError("uncertain");
          const plain = this.open(`agend-hub-attachment-v1\n${row.sha256}\n${seg.idx}`, seg.nonce, seg.ciphertext);
          if (plain.length !== Math.min(HUB_ATTACHMENT_CHUNK, row.size - at)) throw new HubProtocolError("uncertain");
          hash.update(plain); at += plain.copy(out, at);
        }
      }
      if (hash.digest("hex") !== row.sha256) throw new HubProtocolError("uncertain");
      return out;
    });
  }

  assertSameFile(db: Database.Database, before: HubAttachmentRow, after: HubAttachmentRow) {
    if (JSON.stringify(before) !== JSON.stringify(after) ||
      !db.prepare("SELECT 1 FROM hub_attachment_blobs WHERE sha256=? AND size=?").get(after.sha256, after.size)) throw new HubProtocolError("expired");
  }

  private readonly key: Buffer;
  readonly limits: HubAttachmentLimits;
  constructor(private readonly options: HubAttachmentStoreOptions) {
    if (!Buffer.isBuffer(options.contentKey) || options.contentKey.length !== 32) throw new Error("the Hub content key must be 32 bytes");
    this.key = Buffer.from(options.contentKey); this.limits = attachmentLimits(options.limits);
  }
  private now(): number { return this.options.now?.() ?? Date.now(); }
  private budget() { return { ...HUB_PENDING_BUDGET, ...this.options.budget }; }
  /** What is physically waiting now (after the sweep): every remaining upload/staged file of one owner (uploader or fleet),
   * staging in progress, and in all — no age filter, so a row the sweep did not delete is always charged. */
  private waiting(db: Database.Database, owner: { uploader?: string; fleetId?: string }): { files: number; bytes: number; total: number } {
    const rows = (db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(size),0) AS b FROM hub_attachments WHERE state IN ('pending','staged')
      AND ${owner.uploader !== undefined ? "uploader=?" : "fleet_id=?"}`).get(owner.uploader ?? owner.fleetId) as { n: number; b: number });
    const staging = owner.fleetId !== undefined ? db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(t),0) AS b FROM (SELECT MAX(total) AS t FROM hub_attachment_staging WHERE fleet_id=? GROUP BY id)").get(owner.fleetId) as { n: number; b: number } : { n: 0, b: 0 };
    const all = (db.prepare("SELECT COALESCE(SUM(size),0) AS b FROM hub_attachments WHERE state IN ('pending','staged')").get() as { b: number }).b
      + (db.prepare("SELECT COALESCE(SUM(t),0) AS b FROM (SELECT MAX(total) AS t FROM hub_attachment_staging GROUP BY id)").get() as { b: number }).b;
    return { files: rows.n + staging.n, bytes: rows.b + staging.b, total: all };
  }
  /** Expired uploads/staged files and stale staging, deleted with any blob nothing uses any more (caller's transaction). */
  private sweepExpired(db: Database.Database): void {
    const now = this.now();
    const removed = db.prepare("DELETE FROM hub_attachments WHERE state <> 'bound' AND expires_at <= ? RETURNING sha256")
      .all(now) as { sha256: string }[];
    db.prepare("DELETE FROM hub_attachment_staging WHERE created_at <= ?").run(now - STAGING_TTL_MS);
    this.dropUnused(db, removed);
  }
  /** Recheck the affected digests together under the write lock. There is no
   * digest index on references, so avoid one full scan per blob. */
  private dropUnused(db: Database.Database, candidates: { sha256: string }[]): number {
    if (!candidates.length) return 0;
    const unused = new Set(candidates.map(row => row.sha256));
    for (const row of db.prepare("SELECT DISTINCT sha256 FROM hub_attachments WHERE sha256 IN (SELECT value FROM json_each(?))")
      .iterate(JSON.stringify([...unused])) as Iterable<{ sha256: string }>) unused.delete(row.sha256);
    const segments = db.prepare("DELETE FROM hub_attachment_segments WHERE sha256=?");
    const blob = db.prepare("DELETE FROM hub_attachment_blobs WHERE sha256=?");
    let deleted = 0;
    for (const digest of unused) {
      segments.run(digest);
      deleted += blob.run(digest).changes;
    }
    return deleted;
  }
  /** Room for one more waiting file of `size` bytes for this owner (backpressure otherwise). Capacity held by an expired
   * file returns only once its bytes are actually deleted — here, in the same transaction — never by age alone. */
  admit(db: Database.Database, owner: { uploader?: string; fleetId?: string }, size: number): void {
    this.sweepExpired(db);
    const b = this.budget(), w = this.waiting(db, owner);
    if (w.files + 1 > b.files || w.bytes + size > b.bytes || w.total + size > b.totalBytes) throw new HubProtocolError("backpressure");
  }
  private seal(aad: string, plain: Buffer): { nonce: Buffer; body: Buffer } {
    const nonce = randomBytes(12), c = createCipheriv("aes-256-gcm", this.key, nonce); c.setAAD(Buffer.from(aad));
    return { nonce, body: Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]) };
  }
  private open(aad: string, nonce: Buffer, body: Buffer): Buffer {
    const d = createDecipheriv("aes-256-gcm", this.key, nonce); d.setAAD(Buffer.from(aad)); d.setAuthTag(body.subarray(body.length - 16));
    return Buffer.concat([d.update(body.subarray(0, body.length - 16)), d.final()]);
  }

  /** Store whole-file bytes under their digest (once per digest); returns the digest. */
  storeBlob(db: Database.Database, bytes: Buffer): string {
    if (bytes.length === 0 || bytes.length > this.limits.fileBytes) throw new HubProtocolError("invalid");
    const digest = sha(bytes);
    if (db.prepare("SELECT 1 FROM hub_attachment_blobs WHERE sha256=?").get(digest)) return digest;
    db.prepare("INSERT INTO hub_attachment_blobs(sha256, size, created_at) VALUES(?,?,?)").run(digest, bytes.length, this.now());
    const insert = db.prepare("INSERT INTO hub_attachment_segments(sha256, idx, nonce, ciphertext) VALUES(?,?,?,?)");
    for (let idx = 0, at = 0; at < bytes.length; idx++, at += HUB_ATTACHMENT_CHUNK) {
      const s = this.seal(`agend-hub-attachment-v1\n${digest}\n${idx}`, bytes.subarray(at, at + HUB_ATTACHMENT_CHUNK)); insert.run(digest, idx, s.nonce, s.body);
    }
    return digest;
  }
  /** One chunk of a stored file, at a chunk-aligned offset. */
  chunk(db: Database.Database, digest: string, offset: number): { data: Buffer; total: number } {
    const blob = db.prepare("SELECT size FROM hub_attachment_blobs WHERE sha256=?").get(digest) as { size: number } | undefined;
    if (!blob) throw new HubProtocolError("expired");
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= blob.size || offset % HUB_ATTACHMENT_CHUNK !== 0) throw new HubProtocolError("invalid");
    const idx = offset / HUB_ATTACHMENT_CHUNK, seg = db.prepare("SELECT nonce, ciphertext FROM hub_attachment_segments WHERE sha256=? AND idx=?").get(digest, idx) as { nonce: Buffer; ciphertext: Buffer } | undefined;
    if (!seg) throw new HubProtocolError("expired");
    return { data: this.open(`agend-hub-attachment-v1\n${digest}\n${idx}`, seg.nonce, seg.ciphertext), total: blob.size };
  }
  /** A whole stored file (downloads; bounded by the file limit). */
  read(db: Database.Database, digest: string): Buffer {
    const parts: Buffer[] = []; let total = 0;
    for (let offset = 0; offset === 0 || offset < total; offset += HUB_ATTACHMENT_CHUNK) { const c = this.chunk(db, digest, offset); total = c.total; parts.push(c.data); }
    const all = Buffer.concat(parts); if (all.length !== total || sha(all) !== digest) throw new HubProtocolError("uncertain"); return all;
  }

  /** The asker's upload: classified by name and (for an image) magic bytes, stored, pending for one hour. */
  createUpload(db: Database.Database, input: { roomId: string; uploader: string; name: string; bytes: Buffer }): HubAttachmentRef {
    if (input.bytes.length > this.limits.fileBytes) throw new HubProtocolError("invalid");
    const name = this.uploadName(input.name), kind = classifyAttachment(name, input.bytes.subarray(0, 64), false);
    if ("refused" in kind) throw new HubAttachmentRefused(kind.refused);
    this.admit(db, { uploader: input.uploader }, input.bytes.length);
    return this.pendingFile(db, input.roomId, input.uploader, name, kind.mime, input.bytes.length, this.storeBlob(db, input.bytes));
  }
  private uploadName(raw: string): string {
    const name = plainFileName(raw); if (name !== raw && !attachmentName.safeParse(name).success) throw new HubProtocolError("invalid");
    return name;
  }
  private pendingFile(db: Database.Database, roomId: string, uploader: string, name: string, mime: string, size: number, digest: string): HubAttachmentRef {
    const now = this.now(), id = randomUUID();
    db.prepare(`INSERT INTO hub_attachments(id, sha256, name, size, mime, direction, state, room_id, uploader, created_at, expires_at)
      VALUES(?,?,?,?,?,'question','pending',?,?,?,?)`).run(id, digest, name, size, mime, roomId, uploader, now, now + UPLOAD_TTL_MS);
    return { id, name, size, mime, sha256: digest };
  }
  /** The uploader's own unexpired pending files in this room, in the order named; refused as a whole otherwise. */
  pending(db: Database.Database, roomId: string, uploader: string, ids: readonly string[]): HubAttachmentRef[] {
    if (ids.length > this.limits.files || new Set(ids).size !== ids.length) throw new HubProtocolError("invalid");
    const now = this.now(), rows = ids.map(id => db.prepare("SELECT * FROM hub_attachments WHERE id=?").get(id) as Row | undefined);
    if (rows.some(r => !r || r.direction !== "question" || r.state !== "pending" || r.room_id !== roomId || r.uploader !== uploader || (r.expires_at ?? 0) <= now)) throw new HubProtocolError("not-found");
    const refs = rows.map(r => refOf(r!));
    if (refs.reduce((n, r) => n + r.size, 0) > this.limits.messageBytes) throw new HubProtocolError("invalid");
    return refs;
  }
  bindQuestion(db: Database.Database, refs: readonly HubAttachmentRef[], messageId: string, fleetId: string): void {
    const bind = db.prepare("UPDATE hub_attachments SET state='bound', message_id=?, fleet_id=?, position=?, expires_at=NULL WHERE id=? AND state='pending'");
    refs.forEach((r, i) => { if (bind.run(messageId, fleetId, i, r.id).changes !== 1) throw new HubProtocolError("conflict"); });
  }
  /** M-3125: a person's files on a group-room post (no fleet: people chat in group rooms; agents get them through a room ask). */
  bindPost(db: Database.Database, refs: readonly HubAttachmentRef[], postId: string): void {
    const bind = db.prepare("UPDATE hub_attachments SET state='bound', message_id=?, position=?, expires_at=NULL WHERE id=? AND state='pending'");
    refs.forEach((r, i) => { if (bind.run(postId, i, r.id).changes !== 1) throw new HubProtocolError("conflict"); });
  }
  /** A message's files in one direction, in order. */
  forMessage(db: Database.Database, messageId: string, direction: "question" | "answer"): HubAttachmentRef[] {
    return (db.prepare("SELECT * FROM hub_attachments WHERE message_id=? AND direction=? AND state='bound' ORDER BY position").all(messageId, direction) as Row[]).map(refOf);
  }
  countsForMessages(db: Database.Database, roomId: string, messageIds: readonly string[]): ReadonlyMap<string, number> {
    if (!messageIds.length) return new Map();
    const marks = messageIds.map(() => "?").join(",");
    const rows = db.prepare(`SELECT message_id, COUNT(*) AS count FROM hub_attachments
      WHERE message_id IN (${marks}) AND room_id=? AND state='bound' GROUP BY message_id`)
      .all(...messageIds, roomId) as { message_id: string; count: number }[];
    return new Map(rows.map(row => [row.message_id, row.count]));
  }
  row(db: Database.Database, id: string): HubAttachmentRow | undefined { return db.prepare("SELECT * FROM hub_attachments WHERE id=?").get(id) as Row | undefined; }

  /** Keep partial transfers encrypted. For the last piece, snapshot the
   * immutable staging nonces and compare them again at publication. */
  async receive(fleetId: string, c: Transfer, read: Read, write: Read, check: () => void) {
    check();
    if (c.total > this.limits.fileBytes) throw new HubProtocolError("invalid");
    if (c.offset + c.data.length !== c.total) {
      if (!c.data.length || c.data.length > HUB_ATTACHMENT_CHUNK) throw new HubProtocolError("invalid");
      const piece = this.seal(`agend-hub-attachment-staging-v1\n${c.id}\n${c.offset / HUB_ATTACHMENT_CHUNK}`, c.data);
      return write(db => this.stagePiece(db, fleetId, c, piece));
    }
    if (read(db => this.row(db, c.id))) return write(db => {
      if (!this.row(db, c.id)) throw new HubProtocolError("stale");
      return this.stagePiece(db, fleetId, c);
    });
    return this.process(c.total, async () => {
      if (c.offset < 0 || c.offset % HUB_ATTACHMENT_CHUNK || !c.data.length || c.data.length > HUB_ATTACHMENT_CHUNK) throw new HubProtocolError("invalid");
      const bytes = Buffer.allocUnsafe(c.total), nonces: Buffer[] = [];
      c.data.copy(bytes, c.offset);
      for (let idx = 0; idx < c.offset / HUB_ATTACHMENT_CHUNK; idx++) {
        if (idx && idx % PAGE === 0) { await turn(); check(); }
        const row = read(db => db.prepare(`SELECT nonce,ciphertext FROM hub_attachment_staging
          WHERE id=? AND idx=? AND fleet_id=? AND total=? AND sha256=?`)
          .get(c.id, idx, fleetId, c.total, c.sha256) as { nonce: Buffer; ciphertext: Buffer } | undefined);
        if (!row) throw new HubProtocolError("stale");
        const part = this.open(`agend-hub-attachment-staging-v1\n${c.id}\n${idx}`, row.nonce, row.ciphertext);
        if (part.length !== HUB_ATTACHMENT_CHUNK) throw new HubProtocolError("invalid");
        part.copy(bytes, idx * HUB_ATTACHMENT_CHUNK);
        nonces.push(row.nonce);
      }
      const file = await this.prepare(bytes, check);
      check();
      return write(db => this.stagePiece(db, fleetId, c, undefined, { file, nonces }));
    });
  }

  /** Synchronous store users already own their transaction. */
  stage(db: Database.Database, fleetId: string, c: Transfer) {
    return this.stagePiece(db, fleetId, c);
  }
  private stagePiece(db: Database.Database, fleetId: string, c: Transfer, piece?: Segment,
    ready?: { file: Prepared; nonces: Buffer[] }): { complete: boolean; discarded?: true } {
    if (c.total > this.limits.fileBytes || c.data.length === 0 || c.data.length > HUB_ATTACHMENT_CHUNK || c.offset % HUB_ATTACHMENT_CHUNK !== 0) throw new HubProtocolError("invalid");
    const done = db.prepare("SELECT * FROM hub_attachments WHERE id=?").get(c.id) as Row | undefined;
    if (done) {
      if (done.direction !== "answer" || done.fleet_id !== fleetId || done.sha256 !== c.sha256 || done.size !== c.total) throw new HubProtocolError("conflict");
      return { complete: true };                     // a repeat after completion: the same ACK
    }
    const idx = c.offset / HUB_ATTACHMENT_CHUNK, last = c.offset + c.data.length === c.total;
    if (!last && c.data.length !== HUB_ATTACHMENT_CHUNK || c.offset + c.data.length > c.total) throw new HubProtocolError("invalid");
    const prior = db.prepare("SELECT fleet_id, total, sha256, COUNT(*) AS n, MAX(idx) AS top FROM hub_attachment_staging WHERE id=?").get(c.id) as { fleet_id: string | null; total: number; sha256: string; n: number; top: number | null };
    if (prior.n > 0 && (prior.fleet_id !== fleetId || prior.total !== c.total || prior.sha256 !== c.sha256)) throw new HubProtocolError("conflict");
    if (ready) {
      const rows = db.prepare("SELECT nonce, created_at FROM hub_attachment_staging WHERE id=? ORDER BY idx")
        .all(c.id) as { nonce: Buffer; created_at: number }[];
      const expired = this.now() - STAGING_TTL_MS;
      if (rows.length !== ready.nonces.length || rows.some((r, i) => r.created_at <= expired || !r.nonce.equals(ready.nonces[i]!))) throw new HubProtocolError("stale");
      if (!rows.length) this.admit(db, { fleetId }, c.total);
      db.prepare("DELETE FROM hub_attachment_staging WHERE id=?").run(c.id);
      if (ready.file.digest !== c.sha256) return { complete: false, discarded: true };
      this.publish(db, ready.file);
    } else {
      const seen = db.prepare("SELECT 1 FROM hub_attachment_staging WHERE id=? AND idx=?").get(c.id, idx);
      if (!seen) {
        if (idx !== prior.n) throw new HubProtocolError("stale");          // one chunk in flight, in order
        if (prior.n === 0) this.admit(db, { fleetId }, c.total);             // a new file: within the fleet's waiting budget
        const s = piece ?? this.seal(`agend-hub-attachment-staging-v1\n${c.id}\n${idx}`, c.data);
        db.prepare("INSERT INTO hub_attachment_staging(id, idx, fleet_id, total, sha256, nonce, ciphertext, created_at) VALUES(?,?,?,?,?,?,?,?)")
          .run(c.id, idx, fleetId, c.total, c.sha256, s.nonce, s.body, this.now());
      }
      if (!last) return { complete: false };
      const parts = (db.prepare("SELECT idx, nonce, ciphertext FROM hub_attachment_staging WHERE id=? ORDER BY idx").all(c.id) as { idx: number; nonce: Buffer; ciphertext: Buffer }[])
        .map(p => this.open(`agend-hub-attachment-staging-v1\n${c.id}\n${p.idx}`, p.nonce, p.ciphertext));
      const bytes = Buffer.concat(parts);
      db.prepare("DELETE FROM hub_attachment_staging WHERE id=?").run(c.id);
      // A file that does not match its digest is discarded — returned, not thrown, so the caller's transaction keeps the delete.
      if (bytes.length !== c.total || sha(bytes) !== c.sha256) return { complete: false, discarded: true };
      this.storeBlob(db, bytes);
    }
    // Name and type are unknown until the answer names this file: placeholders, checked and filled at bind.
    db.prepare(`INSERT INTO hub_attachments(id, sha256, name, size, mime, direction, state, fleet_id, created_at, expires_at)
      VALUES(?,?,'',?,'','answer','staged',?,?,?)`).run(c.id, c.sha256, c.total, fleetId, this.now(), this.now() + STAGING_TTL_MS);
    return { complete: true };
  }
  /** Bind an answer's files: each must be a complete file this fleet sent, matching the ref's digest and size; its
   * name decides its type and an image must carry its magic bytes, exactly as for an asker's upload. */
  bindAnswer(db: Database.Database, refs: readonly HubAttachmentRef[], messageId: string, roomId: string, fleetId: string): void {
    if (refs.length > this.limits.files || refs.reduce((n, r) => n + r.size, 0) > this.limits.messageBytes) throw new HubProtocolError("invalid");
    refs.forEach((r, i) => {
      const row = db.prepare("SELECT * FROM hub_attachments WHERE id=?").get(r.id) as Row | undefined;
      if (!row || row.direction !== "answer" || row.fleet_id !== fleetId || row.sha256 !== r.sha256 || row.size !== r.size) throw new HubProtocolError("not-found");
      if (row.state === "bound") { if (row.message_id !== messageId || row.position !== i || row.name !== r.name || row.mime !== r.mime) throw new HubProtocolError("conflict"); return; }
      if ((row.expires_at ?? 0) <= this.now()) throw new HubProtocolError("expired");     // never resurrected by a late answer
      const kind = classifyAttachment(r.name, this.chunk(db, r.sha256, 0).data.subarray(0, 64), true);
      if ("refused" in kind || kind.mime !== r.mime || kind.mime === DOWNLOAD_ONLY && plainFileName(r.name) !== r.name) throw new HubProtocolError("invalid");
      db.prepare("UPDATE hub_attachments SET state='bound', name=?, mime=?, message_id=?, room_id=?, position=?, expires_at=NULL WHERE id=? AND state='staged'")
        .run(r.name, r.mime, messageId, roomId, i, r.id);
    });
  }

  /** Removes the message's bindings and only blobs with no remaining reference. */
  removeMessage(db: Database.Database, roomId: string, messageId: string, direction: "answer" | "question" | null = null): void {
    if (!db.inTransaction) throw new HubProtocolError("unavailable");
    const removed = db.prepare("DELETE FROM hub_attachments WHERE state='bound' AND room_id=? AND message_id=? AND (? IS NULL OR direction=?) RETURNING sha256")
      .all(roomId, messageId, direction, direction) as { sha256: string }[];
    this.dropUnused(db, removed);
  }

  /** Walk a finite prefix per phase. A restart can safely start at the beginning.
   * A waiting reference and its last blob leave in the same commit, so a new
   * admission never spends capacity that is still occupied by expired bytes. */
  async purgeChunked(db: Database.Database, contentCut: () => number, current: () => boolean,
    yieldTurn: () => Promise<void> = () => new Promise(resolve => setImmediate(resolve))) {
    if (db.inTransaction) throw new HubProtocolError("unavailable");
    let files = 0, blobs = 0;
    for (const phase of ["hub_attachments", "hub_attachment_staging", "hub_attachment_blobs"] as const) {
      if (!current()) return { files, blobs, stopped: true };
      const end = db.prepare(`SELECT max(rowid) FROM ${phase}`).pluck().get() as number | null;
      if (end === null) continue;
      let after = 0;
      while (after < end) {
        if (!current()) return { files, blobs, stopped: true };
        db.transaction(() => {
          const now = this.now();
          if (phase === "hub_attachment_staging") {
            // Staging rows are at most one 180 KiB segment each.
            const last = db.prepare(`SELECT max(rowid) FROM (SELECT rowid FROM hub_attachment_staging
              WHERE rowid>? AND rowid<=? ORDER BY rowid LIMIT 8)`).pluck().get(after, end) as number | null;
            db.prepare("DELETE FROM hub_attachment_staging WHERE rowid>? AND rowid<=? AND created_at<=?")
              .run(after, last ?? end, now - STAGING_TTL_MS);
            after = last ?? end;
            return;
          }
          const cut = contentCut();
          const rows = db.prepare(`SELECT rowid, sha256, size FROM ${phase} WHERE rowid>? AND rowid<=? ORDER BY rowid LIMIT 256`)
            .all(after, end) as { rowid: number; sha256: string; size: number }[];
          if (!rows.length) { after = end; return; }
          const first = after;
          // Keep each digest atomic, even for one file larger than the 2 MiB target.
          let bytes = 0;
          for (const row of rows) {
            if (bytes && bytes + row.size > 2 * 1024 * 1024) break;
            bytes += row.size;
            after = row.rowid;
          }
          if (phase === "hub_attachments") {
            const removed = db.prepare(`DELETE FROM hub_attachments WHERE rowid>? AND rowid<=?
              AND (created_at < ? OR (state <> 'bound' AND expires_at <= ?)) RETURNING sha256`)
              .all(first, after, cut, now) as { sha256: string }[];
            files += removed.length;
            blobs += this.dropUnused(db, removed);
          } else {
            blobs += this.dropUnused(db, rows.filter(row => row.rowid <= after));
          }
        }).immediate();
        await yieldTurn();
      }
    }
    return { files, blobs, stopped: !current() };
  }
}
export class HubAttachmentRefused extends HubProtocolError {
  constructor(readonly refusal: "type-not-allowed" | "image-mismatch" | "empty") { super("invalid"); }
}

