/** #3226 D: the Hub's attachment store — encrypted segments by digest, ordered staging, binding checks, retention. */
import { describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { HUB_ATTACHMENTS_MIGRATION, HubAttachmentRefused, HubAttachmentStore } from "../src/hub/attachments/store.js";
import { attachmentLimits, classifyAttachment, shownFileName } from "../src/hub/attachments/limits.js";
import { HUB_ATTACHMENT_CHUNK, attachmentName } from "../src/hub/protocol.js";
import type { HubAttachmentRef } from "../src/hub/types.js";

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
function rig(start = 1_000_000) {
  const db = new Database(":memory:"); HUB_ATTACHMENTS_MIGRATION.up(db);
  let now = start; const store = new HubAttachmentStore({ contentKey: randomBytes(32), now: () => now });
  const tx = <T>(f: () => T): T => db.transaction(f).immediate();
  return { db, store, tx, at: (t: number) => { now = t; } };
}
/** A person's waiting upload in one transaction, from the same store steps as `upload` (room for it, bytes, row). */
function waiting(store: HubAttachmentStore, db: Database.Database, f: { roomId: string; uploader: string; name: string; bytes: Buffer }): HubAttachmentRef {
  store.admit(db, { uploader: f.uploader }, f.bytes.length); const digest = store.storeBlob(db, f.bytes);
  return (store as unknown as { pendingFile: (...a: unknown[]) => HubAttachmentRef }).pendingFile(db, f.roomId, f.uploader, f.name, "text/plain", f.bytes.length, digest);
}
const bytes = Buffer.concat([Buffer.from("a,b\n"), randomBytes(2 * HUB_ATTACHMENT_CHUNK)]);

describe("Hub attachment store", () => {
  it("stores once per digest, serves each chunk from its own segment, and the read is byte-exact", () => {
    const r = rig();
    const d = r.tx(() => r.store.storeBlob(r.db, bytes)); expect(r.tx(() => r.store.storeBlob(r.db, bytes))).toBe(d);
    expect((r.db.prepare("SELECT COUNT(*) AS n FROM hub_attachment_segments").get() as { n: number }).n).toBe(3);
    expect(r.tx(() => r.store.chunk(r.db, d, HUB_ATTACHMENT_CHUNK)).data.equals(bytes.subarray(HUB_ATTACHMENT_CHUNK, 2 * HUB_ATTACHMENT_CHUNK))).toBe(true);
    expect(r.tx(() => r.store.read(r.db, d)).equals(bytes)).toBe(true);
    expect(() => r.tx(() => r.store.chunk(r.db, d, 17))).toThrow();               // only chunk-aligned offsets
    // A segment moved to another index does not decrypt (its position is in the authenticated data).
    const seg = (i: number) => r.db.prepare("SELECT nonce, ciphertext FROM hub_attachment_segments WHERE sha256=? AND idx=?").get(d, i) as { nonce: Buffer; ciphertext: Buffer };
    const [a, b] = [seg(0), seg(1)], set = r.db.prepare("UPDATE hub_attachment_segments SET nonce=?, ciphertext=? WHERE sha256=? AND idx=?");
    set.run(b.nonce, b.ciphertext, d, 0); set.run(a.nonce, a.ciphertext, d, 1);
    expect(() => r.tx(() => r.store.read(r.db, d))).toThrow();
  });

  it("an answer's file is staged strictly in order, checked against its digest, and only then becomes bindable", () => {
    const r = rig(), id = randomUUID(), fleet = randomUUID(), digest = sha(bytes), total = bytes.length;
    const put = (offset: number, data = bytes.subarray(offset, offset + HUB_ATTACHMENT_CHUNK), f = fleet, s = digest) => r.tx(() => r.store.stage(r.db, f, { id, offset, total, sha256: s, data }));
    expect(() => put(HUB_ATTACHMENT_CHUNK)).toThrow();                            // out of order
    expect(put(0)).toEqual({ complete: false }); expect(put(0)).toEqual({ complete: false });   // a repeat is the same ACK
    expect(() => put(HUB_ATTACHMENT_CHUNK, undefined, randomUUID())).toThrow();    // another fleet's id
    expect(put(HUB_ATTACHMENT_CHUNK)).toEqual({ complete: false });
    expect(put(2 * HUB_ATTACHMENT_CHUNK)).toEqual({ complete: true });
    const ref = { id, name: "t.csv", size: total, mime: "text/csv", sha256: digest }, msg = randomUUID(), room = randomUUID();
    expect(() => r.tx(() => r.store.bindAnswer(r.db, [{ ...ref, mime: "image/png" }], msg, room, fleet))).toThrow();  // type by name, not by claim
    expect(() => r.tx(() => r.store.bindAnswer(r.db, [ref], msg, room, randomUUID()))).toThrow();                      // another fleet
    r.tx(() => r.store.bindAnswer(r.db, [ref], msg, room, fleet));
    expect(r.tx(() => r.store.forMessage(r.db, msg, "answer"))).toEqual([ref]);
  });

  it("a complete upload whose bytes do not match its digest is discarded", () => {
    const r = rig(), id = randomUUID(), data = Buffer.from("hello");
    expect(r.tx(() => r.store.stage(r.db, randomUUID(), { id, offset: 0, total: data.length, sha256: "0".repeat(64), data }))).toEqual({ complete: false, discarded: true });
    expect(r.db.prepare("SELECT COUNT(*) AS n FROM hub_attachment_staging").get()).toEqual({ n: 0 });
    expect(r.db.prepare("SELECT COUNT(*) AS n FROM hub_attachments").get()).toEqual({ n: 0 });
  });

  it("retention: bound files older than the cut, expired uploads and stale staging go, then blobs nothing uses", async () => {
    const r = rig(1_000_000), room = randomUUID();
    const old = r.tx(() => waiting(r.store, r.db, { roomId: room, uploader: "corp/a", name: "old.txt", bytes: Buffer.from("old") }));
    r.tx(() => r.store.bindQuestion(r.db, [old], randomUUID(), randomUUID()));
    // Uploaded after the content cut but never used: gone once its hour is up, not by the content policy.
    r.at(1_000_000 + 10);
    r.tx(() => waiting(r.store, r.db, { roomId: room, uploader: "corp/a", name: "unused.txt", bytes: Buffer.from("unused") }));
    r.at(1_000_000 + 2 * 3_600_000);
    const fresh = r.tx(() => waiting(r.store, r.db, { roomId: room, uploader: "corp/a", name: "new.txt", bytes: Buffer.from("new") }));
    // The expired upload is already gone: admitting new.txt deleted it (R2). The purge takes the old bound one.
    expect(r.db.prepare("SELECT COUNT(*) AS n FROM hub_attachments WHERE name='unused.txt'").get()).toEqual({ n: 0 });
    expect(await r.store.purgeChunked(r.db, () => 1_000_000 + 1, () => true)).toEqual({ files: 1, blobs: 1, stopped: false });
    expect((r.db.prepare("SELECT id FROM hub_attachments").all() as { id: string }[]).map(x => x.id)).toEqual([fresh.id]);
  });

  it("limits can only be lowered; types by name, images by magic bytes; any other type only where both sides take it, as a plain download (#5845)", async () => {
    expect(attachmentLimits({ fileBytes: 999 * 1024 * 1024, files: 50, messageBytes: 1 })).toEqual({ fileBytes: 20 * 1024 * 1024, files: 10, messageBytes: 1 });
    expect(attachmentLimits({ fileBytes: 1024 })).toMatchObject({ fileBytes: 1024 });
    const small = new HubAttachmentStore({ contentKey: randomBytes(32), limits: { fileBytes: 4 } }), db = new Database(":memory:"); HUB_ATTACHMENTS_MIGRATION.up(db);
    const refused = (store: HubAttachmentStore, name: string, body: string) => store.upload(name, Buffer.from(body), () => {}, () => { throw new Error("stored"); });
    await expect(refused(small, "a.txt", "12345")).rejects.toThrow("invalid");
    for (const name of ["a.svg", "a.zip", "a.exe", "a.sh", "a.yaml", "Makefile", "a.PNG.bin", "a.html.exe"]) {
      expect(classifyAttachment(name, Buffer.from("<svg/>"), false), name).toEqual({ refused: "type-not-allowed" });
      expect(classifyAttachment(name, Buffer.from("<svg/>"), true), name).toEqual({ mime: "application/octet-stream", image: false });
    }
    expect(classifyAttachment("a.zip", Buffer.alloc(0), true)).toEqual({ refused: "empty" });
    expect(classifyAttachment("a.PNG", Buffer.from("<html>"), true)).toEqual({ refused: "image-mismatch" });
    expect(classifyAttachment("a.gif", Buffer.from("GIF89a...."), true)).toEqual({ mime: "image/gif", image: true });
    expect(classifyAttachment("a.html", Buffer.from("<html>"), true)).toEqual({ mime: "text/html", image: false });
    await expect(refused(rig().store, "x.exe", "MZ")).rejects.toThrow(HubAttachmentRefused);
  });
});

describe("Prism R1 on #3247: pending budgets, discarded transfers, expiry at bind", () => {
  it("waiting files are budgeted per uploader, per fleet and in all — a full budget refuses before anything is stored", () => {
    const db = new Database(":memory:"); HUB_ATTACHMENTS_MIGRATION.up(db);
    const s = new HubAttachmentStore({ contentKey: randomBytes(32), budget: { files: 2, bytes: 10, totalBytes: 14 } }), tx = <T>(f: () => T) => db.transaction(f).immediate();
    const up = (who: string, text: string) => tx(() => waiting(s, db, { roomId: randomUUID(), uploader: who, name: "a.txt", bytes: Buffer.from(text) }));
    up("corp/a", "1234"); up("corp/a", "5678");
    expect(() => up("corp/a", "9")).toThrow(/backpressure/);                      // count
    up("corp/b", "123456");
    expect(() => up("corp/b", "12345")).toThrow(/backpressure/);                  // this uploader's bytes (6 + 5 > 10)
    expect(() => up("corp/c", "12345")).toThrow(/backpressure/);                  // all waiting bytes (14 + 5 > 14)
    expect(db.prepare("SELECT COUNT(*) AS n FROM hub_attachments").get()).toEqual({ n: 3 });
    // A fleet's answer files: the same budget, counted when a new file's first chunk arrives.
    const fleet = randomUUID();
    const s2 = new HubAttachmentStore({ contentKey: randomBytes(32), budget: { files: 2 } });
    const db2 = new Database(":memory:"); HUB_ATTACHMENTS_MIGRATION.up(db2);
    const stage2 = (n: number) => { const data = Buffer.from(`f${n}`); return db2.transaction(() => s2.stage(db2, fleet, { id: randomUUID(), offset: 0, total: data.length, sha256: sha(data), data })).immediate(); };
    stage2(1); stage2(2); expect(() => stage2(3)).toThrow(/backpressure/);
  });

  it("a complete transfer that fails its digest is discarded in the caller's committed transaction (no chunk left behind)", () => {
    const r = rig(), id = randomUUID(), fleet = randomUUID(), data = randomBytes(HUB_ATTACHMENT_CHUNK + 10), wrong = "0".repeat(64);
    r.tx(() => r.store.stage(r.db, fleet, { id, offset: 0, total: data.length, sha256: wrong, data: data.subarray(0, HUB_ATTACHMENT_CHUNK) }));
    expect(r.tx(() => r.store.stage(r.db, fleet, { id, offset: HUB_ATTACHMENT_CHUNK, total: data.length, sha256: wrong, data: data.subarray(HUB_ATTACHMENT_CHUNK) }))).toEqual({ complete: false, discarded: true });
    expect(r.db.prepare("SELECT COUNT(*) AS n FROM hub_attachment_staging").get()).toEqual({ n: 0 });
    expect(r.db.prepare("SELECT COUNT(*) AS n FROM hub_attachments").get()).toEqual({ n: 0 });
  });

  it("#5845: a download-only file under a name that reverses its text is not bound, even when a Fleet sends one", () => {
    const r = rig(), fleet = randomUUID(), room = randomUUID(), data = Buffer.from("MZ"), id = randomUUID(), digest = sha(data);
    r.tx(() => r.store.stage(r.db, fleet, { id, offset: 0, total: data.length, sha256: digest, data }));
    const ref = { id, name: "invoicegpj.exe", size: data.length, mime: "application/octet-stream", sha256: digest };
    expect(() => r.tx(() => r.store.bindAnswer(r.db, [{ ...ref, name: "invoice\u202Egpj.exe" }], randomUUID(), room, fleet))).toThrow("invalid");
    expect(() => r.tx(() => r.store.bindAnswer(r.db, [{ ...ref, mime: "text/plain" }], randomUUID(), room, fleet))).toThrow("invalid");
    r.tx(() => r.store.bindAnswer(r.db, [ref], randomUUID(), room, fleet));
  });

  it("M-5438: an older Fleet's answer under a name that reverses its text is kept, and the name is stored without those characters", () => {
    const r = rig(), fleet = randomUUID(), room = randomUUID(), msg = randomUUID(), names = ["invoice\u202Eexe.txt", "\u2067\u5831\u544A.txt", "\u202E.txt", "\u202E\u202C.txt", "plain.txt"];
    const refs = names.map((name, i) => { const id = randomUUID(), data = Buffer.from(`f${i}`), digest = sha(data);
      r.tx(() => r.store.stage(r.db, fleet, { id, offset: 0, total: data.length, sha256: digest, data }));
      return { id, name, size: data.length, mime: "text/plain", sha256: digest }; });
    const bind = (list = refs) => r.tx(() => r.store.bindAnswer(r.db, list, msg, room, fleet));
    bind();
    const stored = r.tx(() => r.store.forMessage(r.db, msg, "answer")).map(f => f.name);
    expect(stored).toEqual(["invoiceexe.txt", "\u5831\u544A.txt", "_.txt", "_.txt", "plain.txt"]);
    for (const name of stored) expect(attachmentName.safeParse(name).success, name).toBe(true);
    // The same answer again (its acknowledgement was lost) is still the same answer; another name is not.
    expect(() => bind()).not.toThrow();
    expect(() => bind(refs.map((f, i) => i ? f : { ...f, name: "other.txt" }))).toThrow("conflict");
    // One bound before the Hub was updated keeps its old row, and its repeat is accepted too.
    r.db.prepare("UPDATE hub_attachments SET name=? WHERE id=?").run(names[0], refs[0]!.id); expect(() => bind()).not.toThrow();
    // Never longer than what was sent, so a name at the limit still fits everywhere.
    const longest = `\u202E.${"a".repeat(251)}`; expect(attachmentName.safeParse(longest).success).toBe(true); expect(attachmentName.safeParse(shownFileName(longest)).success).toBe(true);
  });

  it("a staged answer file binds only before its expiry (exact boundary); an identical bound retry still answers", () => {
    const r = rig(1_000_000), id = randomUUID(), fleet = randomUUID(), data = Buffer.from("a,b\n"), digest = sha(data);
    r.tx(() => r.store.stage(r.db, fleet, { id, offset: 0, total: data.length, sha256: digest, data }));
    const expires = (r.db.prepare("SELECT expires_at FROM hub_attachments WHERE id=?").get(id) as { expires_at: number }).expires_at;
    const ref = { id, name: "t.csv", size: data.length, mime: "text/csv", sha256: digest }, msg = randomUUID(), room = randomUUID();
    r.at(expires);
    expect(() => r.tx(() => r.store.bindAnswer(r.db, [ref], msg, room, fleet))).toThrow(/expired/);
    r.at(expires - 1);
    r.tx(() => r.store.bindAnswer(r.db, [ref], msg, room, fleet));
    r.at(expires + 10);
    expect(() => r.tx(() => r.store.bindAnswer(r.db, [ref], msg, room, fleet))).not.toThrow();       // the same bind again
  });
});

describe("Prism R2 on #3247: an expired waiting file gives its budget back only once its bytes are gone", () => {
  const stored = (db: Database.Database) => (db.prepare("SELECT COALESCE(SUM(LENGTH(ciphertext)) - 16 * COUNT(*), 0) AS b FROM hub_attachment_segments").get() as { b: number }).b;
  it.each(["upload", "staged answer"] as const)("%s: six 4-byte files across expiry under a 4-byte cap, no retention run — at most 4 bytes are ever stored", (kind) => {
    const db = new Database(":memory:"); HUB_ATTACHMENTS_MIGRATION.up(db);
    let now = 1_000_000; const s = new HubAttachmentStore({ contentKey: randomBytes(32), now: () => now, budget: { totalBytes: 4 } });
    const tx = <T>(f: () => T) => db.transaction(f).immediate(), fleet = randomUUID();
    const add = (n: number) => { const data = Buffer.from(`f00${n}`);
      return kind === "upload" ? tx(() => waiting(s, db, { roomId: randomUUID(), uploader: "corp/a", name: "a.txt", bytes: data }))
        : tx(() => s.stage(db, fleet, { id: randomUUID(), offset: 0, total: data.length, sha256: sha(data), data })); };
    add(0);
    expect(() => add(1)).toThrow(/backpressure/);                                   // still waiting: no room
    for (let n = 1; n <= 5; n++) {
      now += 2 * 3_600_000;                                                          // the previous one expires
      add(n);                                                                        // admitted: the old bytes are deleted first
      expect(stored(db)).toBeLessThanOrEqual(4);
      expect(db.prepare("SELECT COUNT(*) AS n FROM hub_attachment_blobs").get()).toEqual({ n: 1 });
    }
  });
  it("a stale, never-finished staging transfer is deleted before its capacity returns", () => {
    const db = new Database(":memory:"); HUB_ATTACHMENTS_MIGRATION.up(db);
    let now = 1_000_000; const s = new HubAttachmentStore({ contentKey: randomBytes(32), now: () => now, budget: { totalBytes: HUB_ATTACHMENT_CHUNK + 10 } });
    const fleet = randomUUID(), big = randomBytes(HUB_ATTACHMENT_CHUNK + 10);
    db.transaction(() => s.stage(db, fleet, { id: randomUUID(), offset: 0, total: big.length, sha256: sha(big), data: big.subarray(0, HUB_ATTACHMENT_CHUNK) })).immediate();
    const small = Buffer.from("x");
    expect(() => db.transaction(() => s.stage(db, fleet, { id: randomUUID(), offset: 0, total: 1, sha256: sha(small), data: small })).immediate()).toThrow(/backpressure/);
    now += 2 * 3_600_000;
    db.transaction(() => s.stage(db, fleet, { id: randomUUID(), offset: 0, total: 1, sha256: sha(small), data: small })).immediate();
    expect(db.prepare("SELECT COUNT(*) AS n FROM hub_attachment_staging").get()).toEqual({ n: 0 });
  });
});

describe("Prism R3 on #3247: one clock edge between the sweep and the count", () => {
  it.each(["upload", "staged answer"] as const)("%s: the clock reads expiry-1 at the sweep and expiry at the count — the old file stays charged", (kind) => {
    const db = new Database(":memory:"); HUB_ATTACHMENTS_MIGRATION.up(db);
    let now = 1_000_000, step = 0; const s = new HubAttachmentStore({ contentKey: randomBytes(32), now: () => now + step, budget: { totalBytes: 4 } });
    const tx = <T>(f: () => T) => db.transaction(f).immediate(), fleet = randomUUID();
    const add = (n: number) => { const data = Buffer.from(`f00${n}`);
      return kind === "upload" ? tx(() => waiting(s, db, { roomId: randomUUID(), uploader: "corp/a", name: "a.txt", bytes: data }))
        : tx(() => s.stage(db, fleet, { id: randomUUID(), offset: 0, total: data.length, sha256: sha(data), data })); };
    add(0);
    const expires = (db.prepare("SELECT expires_at FROM hub_attachments").get() as { expires_at: number }).expires_at;
    // An advancing clock: every read is one millisecond later, starting just before the old file's expiry.
    now = expires - 1; let reads = 0; (s as unknown as { options: { now: () => number } }).options.now = () => now + reads++;
    expect(() => add(1)).toThrow(/backpressure/);
    expect(db.prepare("SELECT COUNT(*) AS n FROM hub_attachment_blobs").get()).toEqual({ n: 1 });
    void step;
  });
});

describe("paged attachment cleanup", () => {
  function seed() {
    const r = rig(), roomId = randomUUID();
    const upload = (body: string) => r.tx(() => waiting(r.store, r.db, { roomId, uploader: "corp/a", name: "file.txt", bytes: Buffer.from(body) }));
    const bind = (file: ReturnType<typeof upload>) => r.tx(() => r.store.bindPost(r.db, [file], randomUUID()));
    const old = upload("shared");
    bind(old);
    const orphan = r.tx(() => r.store.storeBlob(r.db, Buffer.from("orphan")));
    const size = () => r.db.prepare("SELECT COALESCE(sum(length(ciphertext)-16),0) FROM hub_attachment_segments").pluck().get();
    return { ...r, upload, bind, old, orphan, size };
  }

  it("removes the last blob and all its segments inside message deletion while preserving a shared file", () => {
    const r = rig(), roomId = randomUUID(), messageId = randomUUID();
    const upload = (body: Buffer) => waiting(r.store, r.db, { roomId, uploader: "corp/a", name: "file.txt", bytes: body });
    const shared = Buffer.from("shared");
    const { only, other } = r.tx(() => {
      const only = upload(bytes), first = upload(shared), other = upload(shared);
      r.store.bindPost(r.db, [only, first], messageId);
      r.store.bindPost(r.db, [other], randomUUID());
      return { only, other };
    });
    const counts = (digest: string) => [
      r.db.prepare("SELECT count(*) FROM hub_attachment_blobs WHERE sha256=?").pluck().get(digest),
      r.db.prepare("SELECT count(*) FROM hub_attachment_segments WHERE sha256=?").pluck().get(digest),
    ];
    expect(counts(only.sha256)).toEqual([1, 3]);
    r.tx(() => {
      r.store.removeMessage(r.db, roomId, messageId);
      expect(r.store.row(r.db, only.id)).toBeUndefined();
      expect(counts(only.sha256)).toEqual([0, 0]);
      expect(counts(other.sha256)).toEqual([1, 1]);
      expect(r.store.read(r.db, other.sha256)).toEqual(shared);
    });
  });

  it("checks retirement between staging pages and expires segments only at their one-hour boundary", async () => {
    const r = rig(), fleet = randomUUID(), liveId = randomUUID();
    const stage = (id: string) => r.tx(() => r.store.stage(r.db, fleet, {
      id, offset: 0, total: bytes.length, sha256: sha(bytes), data: bytes.subarray(0, HUB_ATTACHMENT_CHUNK),
    }));
    for (let i = 0; i < 9; i++) stage(randomUUID());
    r.at(1_000_001);
    stage(liveId);
    r.at(4_600_000);
    let live = true;
    const left = () => r.db.prepare("SELECT id FROM hub_attachment_staging ORDER BY rowid").pluck().all();
    const interrupted = await r.store.purgeChunked(r.db, () => 0, () => live, async () => { live = false; });
    expect(interrupted.stopped).toBe(true);
    expect(left()).toHaveLength(2);
    await r.store.purgeChunked(r.db, () => 0, () => true);
    expect(left()).toEqual([liveId]);
    r.at(4_600_001);
    await r.store.purgeChunked(r.db, () => 0, () => true);
    expect(left()).toEqual([]);
  });

  it("rechecks references inside deletion, including a new binding to an orphan between phases", async () => {
    const r = seed();
    r.at(1_000_002);
    const duplicate = r.upload("shared");
    let turns = 0;
    const result = await r.store.purgeChunked(r.db, () => 1_000_001, () => true, async () => {
      expect(r.db.inTransaction).toBe(false);
      if (++turns === 1) {
        r.bind(duplicate);
        r.bind(r.upload("orphan"));
      }
    });
    expect(result).toEqual({ files: 1, blobs: 0, stopped: false });
    expect(r.store.read(r.db, r.old.sha256).toString()).toBe("shared");
    expect(r.store.read(r.db, r.orphan).toString()).toBe("orphan");
    expect(r.size()).toBe(12);
  });

  it("restarts after retirement between commits and frees expired bytes before returning quota", async () => {
    const r = seed();
    r.upload("expired");
    r.at(5_000_000);
    let live = true;
    expect(await r.store.purgeChunked(r.db, () => 0, () => live, async () => { live = false; }))
      .toEqual({ files: 1, blobs: 1, stopped: true });
    expect(r.size()).toBe(12);
    const resumed = new HubAttachmentStore({ contentKey: randomBytes(32) });
    expect(await resumed.purgeChunked(r.db, () => 0, () => true)).toEqual({ files: 0, blobs: 1, stopped: false });
    expect(r.size()).toBe(6);
  });

  it("honors a longer retention period on the next page and rolls back a failed delete", async () => {
    const r = seed();
    r.tx(() => {
      const insert = r.db.prepare("INSERT INTO hub_attachments SELECT ?,sha256,name,size,mime,direction,state,fleet_id,room_id,uploader,message_id,position,created_at,expires_at FROM hub_attachments WHERE id=?");
      for (let i = 0; i < 256; i++) insert.run(String(i), r.old.id);
    });
    let cut = 1_000_001;
    expect(await r.store.purgeChunked(r.db, () => cut, () => true, async () => { cut = 0; }))
      .toEqual({ files: 256, blobs: 1, stopped: false });
    r.db.exec("CREATE TRIGGER fail BEFORE DELETE ON hub_attachment_segments BEGIN SELECT RAISE(ABORT,'simulated'); END");
    await expect(r.store.purgeChunked(r.db, () => 1_000_001, () => true)).rejects.toThrow("simulated");
    expect(r.store.row(r.db, "255")?.sha256).toBe(r.old.sha256);
    expect(r.size()).toBe(6);
  });

  it("pages stale staging and preserves a live transfer completed between turns", async () => {
    const r = rig(), fleet = randomUUID();
    const stage = (id: string, offset = 0) => r.tx(() => r.store.stage(r.db, fleet, {
      id, offset, total: bytes.length, sha256: sha(bytes), data: bytes.subarray(offset, offset + HUB_ATTACHMENT_CHUNK),
    }));
    for (let i = 0; i < 9; i++) stage(randomUUID());
    r.at(1_000_001);
    const id = randomUUID(); stage(id);
    r.at(4_600_000);
    let turns = 0;
    await r.store.purgeChunked(r.db, () => 0, () => true, async () => {
      if (++turns === 1) {
        expect(r.db.prepare("SELECT count(*) FROM hub_attachment_staging").pluck().get()).toBe(2);
        stage(id, HUB_ATTACHMENT_CHUNK);
        expect(stage(id, 2 * HUB_ATTACHMENT_CHUNK)).toEqual({ complete: true });
      }
    });
    expect(r.db.prepare("SELECT count(*) FROM hub_attachment_staging").pluck().get()).toBe(0);
    expect(r.store.read(r.db, sha(bytes))).toEqual(bytes);
  });
});

describe("yielding attachment transfers", () => {
  function transfer() {
    const r = rig(), body = Buffer.alloc(HUB_ATTACHMENT_CHUNK * 5 + 1, 65);
    const transaction = <T>(work: (db: Database.Database) => T) => r.tx(() => work(r.db));
    const upload = (check = () => {}) => r.store.upload("a.txt", body, check, save => transaction(db => save(db, "room", "u")));
    const count = () => r.db.prepare("SELECT count(*) FROM hub_attachment_blobs").pluck().get();
    return { ...r, body, transaction, upload, count };
  }

  it("seals and opens outside transactions, deduplicates concurrent publication and reads both formats", async () => {
    const r = transfer();
    const ops = r.store as unknown as { seal: (...args: unknown[]) => unknown; open: (...args: unknown[]) => unknown };
    const old = r.tx(() => waiting(r.store, r.db, { name: "old.txt", bytes, roomId: "room", uploader: "u" }));
    for (const method of ["seal", "open"] as const) {
      const original = ops[method].bind(r.store);
      ops[method] = (...args) => { expect(r.db.inTransaction).toBe(false); return original(...args); };
    }
    const [a, b] = await Promise.all([r.upload(), r.upload()]);
    expect(a.id).not.toBe(b.id);
    expect(r.count()).toBe(2);
    for (const ref of [old, a]) {
      const row = r.store.row(r.db, ref.id)!;
      const got = await r.store.download(row, r.transaction, () => {});
      expect(got.equals(ref === old ? bytes : r.body)).toBe(true);
      expect(r.store.read(r.db, ref.sha256).equals(got)).toBe(true);
    }
    r.db.prepare("UPDATE hub_attachment_segments SET ciphertext=zeroblob(length(ciphertext)) WHERE sha256=? AND idx=4").run(a.sha256);
    await expect(r.store.download(r.store.row(r.db, a.id)!, r.transaction, () => {})).rejects.toThrow();
  });

  it("stops at a yield, rejects buffer changes and rolls back a failed settlement", async () => {
    const r = transfer();
    let live = true;
    setImmediate(() => { live = false; });
    await expect(r.upload(() => { if (!live) throw Error("closed"); })).rejects.toThrow("closed");
    setImmediate(() => { r.body[0] = 66; });
    await expect(r.upload()).rejects.toThrow();
    await expect(r.store.upload("x.txt", r.body, () => {}, save => r.transaction(db => {
      save(db, "r", "u"); throw Error("settlement");
    }))).rejects.toThrow("settlement");
    expect(r.count()).toBe(0);
    expect(r.db.prepare("SELECT 1 FROM hub_attachments").get()).toBeUndefined();
    expect(r.db.prepare("SELECT 1 FROM hub_attachment_segments").get()).toBeUndefined();
  });

  it("limits simultaneous jobs, releases their slots and checks quota under the commit lock", async () => {
    const r = transfer();
    const store = new HubAttachmentStore({ contentKey: randomBytes(32), budget: { files: 1 } });
    const run = (user = "u") => store.upload("q.txt", r.body, () => {}, save => r.transaction(db => save(db, "room", user)));
    const pending = Array.from({ length: 8 }, () => run());
    await expect(run("other")).rejects.toThrow();
    expect((await Promise.allSettled(pending)).filter(x => x.status === "fulfilled")).toHaveLength(1);
    expect((await run("other")).size).toBe(r.body.length);
  });

  it.each(["expired", "disconnected", "replaced", "ok"])("rechecks an answer at publication (%s)", async mode => {
    const r = transfer(), id = randomUUID(), digest = sha(r.body);
    let live = true;
    const put = (offset: number) => r.store.receive("fleet", { id, offset, total: r.body.length, sha256: digest,
      data: r.body.subarray(offset, offset + HUB_ATTACHMENT_CHUNK) }, r.transaction, r.transaction, () => {
      if (!live) throw Error("disconnected");
    });
    const last = r.body.length - 1;
    for (let offset = 0; offset < last; offset += HUB_ATTACHMENT_CHUNK) await put(offset);
    setImmediate(() => {
      if (mode === "expired") r.at(6_000_000);
      if (mode === "disconnected") live = false;
      if (mode === "replaced") r.db.prepare("UPDATE hub_attachment_staging SET nonce=randomblob(12) WHERE id=? AND idx=0").run(id);
    });
    if (mode === "ok") {
      expect(await put(last)).toEqual({ complete: true });
      expect(await put(last)).toEqual({ complete: true });
      expect(r.store.read(r.db, digest).equals(r.body)).toBe(true);
    } else {
      await expect(put(last)).rejects.toThrow();
      expect(r.store.row(r.db, id)).toBeUndefined();
      expect(r.count()).toBe(0);
    }
  });
});
