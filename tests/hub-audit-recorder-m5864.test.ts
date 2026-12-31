/** M-5864: the audit recorder: one batch at a time, one commit for events and position, nothing lost and nothing twice. */
import Database from "better-sqlite3";
import { EventEmitter } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyHubMigrations } from "../src/hub/db.js";
import { createHubAudit, HUB_AUDIT_MIGRATION } from "../src/hub/audit/index.js";
import { appendHubPendingEvent, HUB_AUDIT_PENDING_MIGRATION, purgeHubPendingEvents, type HubPendingEvent } from "../src/hub/audit/pending.js";
import { HubAuditHandover, type HandoverBatch } from "../src/hub/audit/recorder/handover.js";
import { startHubAuditRecorder } from "../src/hub/audit/recorder/index.js";
import { HubAuditPeople } from "../src/hub/audit/recorder/people.js";
import { auditCodeOf } from "../src/hub/audit/recorder/projection.js";
import { encodeFrame, FrameReader, isRecorderBatch, readRecorderAnswer, RECORDER_LIMITS, type AuditEvent, type HubToRecorder, type RecorderKept, type RecorderBatch, type RecorderToHub } from "../src/hub/audit/recorder/protocol.js";
import { RecorderSession } from "../src/hub/audit/recorder/session.js";
import { HubAuditRecord, RECORDER_SCHEMA } from "../src/hub/audit/recorder/store.js";
import { HubAuditSupervisor, spawnRecorder, type HubAuditSupervisorOptions } from "../src/hub/audit/recorder/supervisor.js";

const KEY = Buffer.alloc(32, 7), DAY = 86_400_000;
const undo: (() => unknown)[] = [];
afterEach(async () => { vi.useRealTimers(); for (const step of undo.splice(0).reverse()) await step(); });
function folder(): string {
  mkdirSync(".artifacts", { recursive: true });
  const home = mkdtempSync(join(process.cwd(), ".artifacts/hub-recorder-"));
  chmodSync(home, 0o700);
  undo.push(() => rmSync(home, { recursive: true, force: true }));
  return home;
}
const codes = () => new HubAuditPeople(new Database(":memory:"));
const person = { realm: "corp", objectId: "00000001-0000-4000-8000-000000000000" };
function hubOn(db: Database.Database) {
  applyHubMigrations(db, [HUB_AUDIT_MIGRATION, HUB_AUDIT_PENDING_MIGRATION]);
  const audit = createHubAudit({ db, contentKey: KEY, now: () => 1 });
  const chain = (over: Record<string, unknown> = {}) => db.transaction(() => { audit.appendInTransaction({ id: randomUUID(), sequence: 0, at: 1_000, requestId: randomUUID(),
    actor: { kind: "person", person }, action: "grant.created", result: "completed", policyVersion: 0, ...over } as never, db); }).immediate();
  const pending = (over: Partial<HubPendingEvent> = {}) => db.transaction(() => appendHubPendingEvent(db, { action: "session.expired", reason: "idle-limit", channel: "schedule",
    actor: { kind: "system" }, at: 1_000, targetPerson: person, ...over } as HubPendingEvent)).immediate();
  return { db, audit, chain, pending, waiting: () => db.prepare("SELECT sequence FROM hub_audit_pending ORDER BY sequence").pluck().all() as number[] };
}
function hub() { const db = new Database(":memory:"); undo.push(() => db.close()); return hubOn(db); }
function record(home = folder()) {
  const path = join(home, "record.sqlite");
  new Database(path).close(); chmodSync(path, 0o600);
  const store = new HubAuditRecord(path, () => 5_000, { free: () => Number.MAX_SAFE_INTEGER });
  undo.push(() => store.close());
  const look = new Database(path); undo.push(() => look.close());
  return { store, look, path, events: (source = "chain") => look.prepare(`SELECT e.* FROM audit_events e JOIN audit_sources s ON s.id=e.source_id WHERE s.source=? ORDER BY e.id`).all(source) as Record<string, unknown>[],
    gaps: () => look.prepare("SELECT reason, first_sequence AS first, last_sequence AS last, missing FROM audit_gaps ORDER BY id").all() };
}
const handoverOf = (h: { db: Database.Database }, now?: () => number) => new HubAuditHandover(h.db, codes(), auditCodeOf(KEY), now);
let n = 0;
const frame = ({ full: _full, ...batch }: HandoverBatch): RecorderBatch => ({ ...batch, n: ++n });
/** Hand everything over without a process, each answer believed. */
function drain(handover: HubAuditHandover, store: HubAuditRecord): number {
  let batches = 0;
  for (const source of ["pending", "chain"] as const) for (let batch = handover.next(source); batch; batch = handover.next(source)) {
    expect(store.accept(frame(batch))).toEqual({ t: "ack", n, out: [] });
    handover.delivered(batch); batches++;
  }
  return batches;
}
const event = (sequence: number, over: Partial<AuditEvent> = {}): AuditEvent => ({ sequence, at: 1, class: "admin", action: "grant.created", result: "completed", reason: null, actorKind: "local-host", actor: null,
  targetKind: null, target: null, room: null, fleet: null, operation: null, flow: null, affected: 1, last: null, network: null, ...over });
const GEN = "00000000-0000-4000-8000-0000000000aa";
const batchOf = (from: number, to: number, over: Partial<RecorderBatch> = {}): RecorderBatch => ({ t: "batch", addresses: [], n: ++n, source: "chain", generation: GEN, fresh: from === 0, from, to, mark: null,
  events: Array.from({ length: to - from }, (_, i) => event(from + i + 1)), gaps: [], whole: null, ...over });

describe("the conversation", () => {
  it("puts messages together again however the pipe cut them, and gives up on anything else", () => {
    const bytes = Buffer.concat([encodeFrame({ t: "ack", n: 1, out: [] }), encodeFrame({ t: "no", n: 2, reason: "busy" })]);
    for (const size of [1, 3, 7, bytes.length]) {
      const reader = new FrameReader(), out: unknown[] = [];
      for (let i = 0; i < bytes.length; i += size) out.push(...reader.push(bytes.subarray(i, i + size)));
      expect(out).toEqual([{ t: "ack", n: 1, out: [] }, { t: "no", n: 2, reason: "busy" }]);
    }
    const huge = Buffer.alloc(4); huge.writeUInt32BE(RECORDER_LIMITS.bytes * 2, 0);
    expect(() => new FrameReader().push(huge)).toThrow("bad frame");
    expect(() => new FrameReader().push(Buffer.alloc(4))).toThrow("bad frame");
    expect(() => new FrameReader().push(Buffer.concat([Buffer.from([0, 0, 0, 1]), Buffer.from("{")]))).toThrow("bad frame");
  });
  it.each([
    ["a field nobody knows", { ...event(1), note: "x" }], ["a missing field", (({ room: _room, ...rest }) => rest)(event(1))], ["a typed name as actor", event(1, { actorKind: "person", actor: "corp/anna" })],
    ["text as a reason", event(1, { reason: "Please call me" })], ["a target without its kind", event(1, { target: GEN })], ["another class", event(1, { class: "secret" as never })],
    ["an actor for the host", event(1, { actor: GEN })], ["a room that is no id", event(1, { room: "Room 12" })],
  ])("refuses an event with %s", (_what, bad) => {
    expect(isRecorderBatch({ ...batchOf(0, 1), events: [event(1)] })).toBe(true);
    expect(isRecorderBatch({ ...batchOf(0, 1), events: [bad] })).toBe(false);
  });
  it("refuses more rows than a batch may have, and rows out of order", () => {
    expect(isRecorderBatch(batchOf(0, 128))).toBe(true);
    expect(isRecorderBatch(batchOf(0, 129))).toBe(false);
    expect(isRecorderBatch({ ...batchOf(0, 2), events: [event(2), event(1)] })).toBe(false);
    expect(isRecorderBatch({ ...batchOf(0, 1), events: [event(2)] })).toBe(false);
  });
  it("believes only the answers it knows", () => {
    expect(readRecorderAnswer({ t: "ready", v: 1, cursors: [] })).toBeTruthy();
    for (const bad of [{ t: "ready", v: 2, cursors: [] }, { t: "ack", n: 0, out: [] }, { t: "ack", n: 1 }, { t: "ack", n: 1, out: ["admin"] }, { t: "ack", n: 1, out: ["text"] }, { t: "no", n: 1, reason: "why not" }, null, [], "ack"]) expect(readRecorderAnswer(bad)).toBeNull();
    const cursor = { source: "chain", generation: GEN, sequence: 1, mark: null };
    expect(readRecorderAnswer({ t: "ready", v: 1, cursors: [cursor, cursor] })).toBeNull();
  });
  it("opens first and only once, and stores nothing before", () => {
    const home = folder(), session = new RecorderSession(); undo.push(() => session.close());
    expect(session.handle(batchOf(0, 1))).toBeNull();
    const open = { t: "open", v: 1, home, file: "hub/audit/record.sqlite", addresses: null };
    expect(session.handle(open)).toEqual({ t: "ready", v: 1, cursors: [] });
    expect(session.handle(open)).toBeNull();
    expect(statSync(join(home, "hub/audit/record.sqlite")).mode & 0o777).toBe(0o600);
    expect(statSync(join(home, "hub/audit")).mode & 0o777).toBe(0o700);
  });
  it("doesn't use a file others can read", () => {
    const home = folder(); mkdirSync(join(home, "hub/audit"), { recursive: true, mode: 0o700 }); chmodSync(join(home, "hub"), 0o700);
    new Database(join(home, "hub/audit/record.sqlite")).close(); chmodSync(join(home, "hub/audit/record.sqlite"), 0o644);
    expect(new RecorderSession().handle({ t: "open", v: 1, home, file: "hub/audit/record.sqlite", addresses: null })).toEqual({ t: "failed", reason: "path" });
    expect(new RecorderSession().handle({ t: "open", v: 1, home, file: "../outside.sqlite", addresses: null })).toEqual({ t: "failed", reason: "path" });
  });
});

describe("the record", () => {
  it("stores events and the position in one commit: when either fails, neither is there", () => {
    const r = record();
    expect(r.store.accept(batchOf(0, 2)).t).toBe("ack");
    r.look.exec("CREATE TRIGGER stop BEFORE UPDATE ON audit_sources BEGIN SELECT RAISE(ABORT, 'stop'); END");
    expect(r.store.accept(batchOf(2, 4))).toMatchObject({ t: "no", reason: "storage" });
    expect(r.events()).toHaveLength(2);
    expect(r.store.cursors()).toMatchObject([{ sequence: 2 }]);
    r.look.exec("DROP TRIGGER stop");
    expect(r.store.accept(batchOf(2, 4)).t).toBe("ack");
    expect(r.events().map(e => e.sequence)).toEqual([1, 2, 3, 4]);
  });
  it("answers yes to a batch it already has, without storing it again", () => {
    const r = record(), batch = batchOf(0, 3);
    expect(r.store.accept(batch).t).toBe("ack"); expect(r.store.accept(batch).t).toBe("ack");
    expect(r.events()).toHaveLength(3);
  });
  it("takes only the batch that comes next, and a new generation only as its first", () => {
    const r = record(); r.store.accept(batchOf(0, 3));
    expect(r.store.accept(batchOf(5, 6))).toMatchObject({ reason: "mismatch" });
    expect(r.store.accept(batchOf(1, 2))).toMatchObject({ reason: "mismatch" });
    expect(r.store.accept(batchOf(3, 4, { generation: randomUUID() }))).toMatchObject({ reason: "mismatch" });
    expect(r.store.accept({ ...batchOf(3, 4), events: [{ ...event(4), secret: "x" }] })).toMatchObject({ reason: "invalid" });
    expect(r.events()).toHaveLength(3);
  });
  it("says busy while something else holds the database, and full when the disk is, and goes on afterwards", () => {
    const r = record();
    r.look.exec("BEGIN IMMEDIATE");
    expect(r.store.accept(batchOf(0, 1))).toMatchObject({ reason: "busy" });
    expect(r.store.beat(9, 1)).toEqual({ t: "no", n: 9, reason: "busy" });
    r.look.exec("ROLLBACK");
    const own = (r.store as unknown as { db: Database.Database }).db;
    own.pragma(`max_page_count = ${own.pragma("page_count", { simple: true })}`);
    let from = 0, answer: RecorderToHub;
    do { answer = r.store.accept(batchOf(from, from + 128)); if (answer.t === "ack") from += 128; } while (answer.t === "ack" && from < 10_000);
    expect(answer).toMatchObject({ t: "no", reason: "full" });
    expect(r.events()).toHaveLength(from);
    own.pragma("max_page_count = 1000000");
    expect(r.store.accept(batchOf(from, from + 128)).t).toBe("ack");
  });
  it("leaves a record alone that a newer AgEnD wrote", () => {
    const r = record(); r.look.pragma(`user_version = ${RECORDER_SCHEMA + 1}`);
    expect(() => new HubAuditRecord(r.path)).toThrow("newer AgEnD");
    expect(r.look.pragma("user_version", { simple: true })).toBe(RECORDER_SCHEMA + 1);
  });
});

describe("the hand-over", () => {
  it("records every committed row once, in batches of at most 128, and leaves the chain as it is", () => {
    const h = hub(), r = record(), handover = handoverOf(h);
    for (let i = 0; i < 300; i++) h.chain();
    for (let i = 0; i < 5; i++) h.pending();
    expect(() => h.db.transaction(() => { h.pending(); throw new Error("undone"); })()).toThrow("undone");
    handover.attach([]);
    expect(drain(handover, r.store)).toBe(4);
    expect(r.events().map(e => e.sequence)).toEqual(Array.from({ length: 300 }, (_, i) => i + 1));
    expect(r.events("pending")).toHaveLength(5);
    expect(r.gaps()).toEqual([]);
    expect(h.db.prepare("SELECT COUNT(*) FROM hub_audit").pluck().get()).toBe(300);
    h.chain(); expect(drain(handover, r.store)).toBe(1);
    expect(r.events()).toHaveLength(301);
  });
  it("lets a waiting row go only after the answer, and keeps the last one to recognise the database by", () => {
    const h = hub(), r = record(), handover = handoverOf(h);
    for (let i = 0; i < 3; i++) h.pending();
    handover.attach([]);
    const batch = handover.next("pending")!;
    r.store.accept(frame(batch));
    expect(h.waiting()).toEqual([1, 2, 3]);
    expect(handover.next("pending")).toEqual(batch);
    handover.delivered(batch);
    expect(h.waiting()).toEqual([3]);
    expect(handover.next("pending")).toBeNull();
    expect(() => handover.delivered(batch)).toThrow("another batch");
  });
  it("finds its place again when the answer got lost with the Hub", () => {
    const h = hub(), r = record(), before = handoverOf(h);
    for (let i = 0; i < 3; i++) { h.pending(); h.chain(); }
    before.attach([]);
    r.store.accept(frame(before.next("pending")!)); r.store.accept(frame(before.next("chain")!));   // stored, never answered
    const after = handoverOf(h); after.attach(r.store.cursors());
    expect(h.waiting()).toEqual([3]);   // gone at once, not with the next event
    expect(after.next("pending")).toBeNull(); expect(after.next("chain")).toBeNull();
    h.pending(); drain(after, r.store);
    expect(r.events("pending").map(e => e.sequence)).toEqual([1, 2, 3, 4]);
    expect(h.waiting()).toEqual([4]); expect(r.gaps()).toEqual([]);
  });
  it("sees that a backup of the Hub was put back: behind the record, or past it again with other rows", () => {
    const dir = folder(), path = join(dir, "hub.sqlite"), h = hubOn(new Database(path)), r = record();
    for (let i = 0; i < 4; i++) { h.chain(); h.pending(); }
    const copy = h.db.serialize();
    for (let i = 0; i < 6; i++) { h.chain(); h.pending(); }
    const first = handoverOf(h); first.attach([]); drain(first, r.store); h.db.close();
    const known = r.store.cursors().map(cursor => cursor.generation);
    for (const more of [0, 9]) {
      const back = hubOn(new Database(copy)); undo.push(() => back.db.close());
      for (let i = 0; i < more; i++) { back.chain(); back.pending(); }
      const again = handoverOf(back); again.attach(r.store.cursors());
      const batch = again.next("chain")!;
      expect(batch).toMatchObject({ fresh: true, from: 0, to: 4 + more, gaps: [{ reason: "restored", first: 1, last: 1, missing: 0 }] });
      expect(known).not.toContain(batch.generation);
      expect(again.next("pending")).toMatchObject({ fresh: true, to: 4 + more });
    }
  });
  it("doesn't store an event again that it has from before a backup was put back, every time; what is new or different it does (S-1539)", () => {
    const people = codes(), to = (h: { db: Database.Database }, who = people) => new HubAuditHandover(h.db, who, auditCodeOf(KEY)), r = record(); let clock = 1_000;
    const add = (h: ReturnType<typeof hubOn>, times: number) => { for (let i = 0; i < times; i++) { h.chain({ at: ++clock }); h.pending({ at: ++clock }); } };
    const old = hub(); add(old, 4); const copy = old.db.serialize(); add(old, 6);
    const first = to(old); first.attach([]); drain(first, r.store);
    const put = (more: number, who = people, mark?: null) => { const h = hubOn(new Database(copy)); undo.push(() => h.db.close()); add(h, more); const again = to(h, who); again.attach(r.store.cursors().map(cursor => mark === null ? { ...cursor, mark } : cursor)); drain(again, r.store); };
    const seen = (source: string) => r.events(source).map(e => e.sequence), rows = () => r.look.prepare("SELECT SUM(rows) FROM audit_room").pluck().get();
    const ten = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    put(3); for (const source of ["chain", "pending"]) expect(seen(source), source).toEqual([...ten, 5, 6, 7]);
    // Once more: 5 to 7 are other events again, and 1 to 4 are only in the first of the three.
    put(9); for (const source of ["chain", "pending"]) expect(seen(source), source).toEqual([...ten, 5, 6, 7, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
    expect(new Set(r.events("chain").map(e => e.at)).size).toBe(22); expect(rows(), "what counts against the room").toBe(44);
    put(0); expect(seen("chain")).toHaveLength(22); expect(r.gaps()).toEqual(Array(6).fill({ reason: "restored", first: 1, last: 1, missing: 0 }));
    // It goes on from there as always.
    expect(r.store.cursors()).toMatchObject([{ source: "chain", sequence: 4 }, { source: "pending", sequence: 4 }]);
    put(0, codes(), null); expect(seen("chain"), "the same rows, about other people: nobody can say that they are the same").toHaveLength(26);
  });
  it("goes on where an older copy of the record ends, and says what is no longer there", () => {
    const h = hub(), r = record(), handover = handoverOf(h);
    handover.attach([]); h.pending(); h.pending(); drain(handover, r.store);
    const old = r.store.cursors();
    for (let i = 0; i < 4; i++) h.pending();
    drain(handover, r.store);
    const again = handoverOf(h); again.attach(old);
    expect(again.next("pending")).toMatchObject({ fresh: false, from: 2, to: 6, gaps: [{ reason: "purged", first: 3, last: 5, missing: 3 }] });
  });
  it("cleans up after a lost answer only when it recognises the row, and keeps the changes that are recorded once", () => {
    const h = hub(), r = record(), before = handoverOf(h), once = randomUUID();
    h.pending({ action: "settings.email-changed", reason: "server", channel: "web", actor: { kind: "person", person }, targetPerson: undefined, once, at: 1_000 });
    h.pending(); h.pending();
    before.attach([]); r.store.accept(frame(before.next("pending")!));
    const reused = hubOn(new Database(":memory:")); undo.push(() => reused.db.close());
    for (let i = 0; i < 5; i++) reused.pending();   // a backup put back: numbers up to 5 given out again, and 3 is gone already
    reused.db.exec("DELETE FROM hub_audit_pending WHERE sequence = 3");
    const other = handoverOf(reused); other.attach(r.store.cursors());
    expect(other.next("pending")).toMatchObject({ fresh: true, from: 0, to: 5, events: [{ sequence: 1 }, { sequence: 2 }, { sequence: 4 }, { sequence: 5 }] });
    expect(reused.waiting()).toEqual([1, 2, 4, 5]);
    const day = () => 1_000 + DAY, gone = hubOn(new Database(h.db.serialize())); undo.push(() => gone.db.close());
    handoverOf(h, day).attach(r.store.cursors());
    expect(h.waiting()).toEqual([1, 3]);
    gone.db.exec("DELETE FROM hub_audit_pending WHERE sequence = 3");   // the row to recognise is gone
    handoverOf(gone, day).attach(r.store.cursors());
    expect(gone.waiting()).toEqual([1, 2]);
  });
  it.each([["no mark", null], ["another row's mark", "f".repeat(32)]])("records rows again rather than skip and delete them when their number is known but they are not: %s", (_what, mark) => {
    const old = hub(), h = hub(), r = record(), before = handoverOf(old), after = handoverOf(h);
    for (let i = 0; i < 3; i++) old.pending();
    before.attach([]); r.store.accept(frame(before.next("pending")!));
    for (let i = 0; i < 3; i++) h.pending();   // a backup put back: 1 to 3 are other events now
    after.attach(r.store.cursors().map(cursor => ({ ...cursor, mark })));
    expect(h.waiting()).toEqual([1, 2, 3]);
    h.pending();
    const batch = after.next("pending")!;
    expect(batch).toMatchObject({ fresh: true, from: 0, to: 4, events: [{ sequence: 1 }, { sequence: 2 }, { sequence: 3 }, { sequence: 4 }], gaps: [{ reason: "restored" }] });
    expect(r.store.accept(frame(batch)).t).toBe("ack"); after.delivered(batch);
    expect(h.waiting()).toEqual([4]);
    expect(r.events("pending").map(e => e.sequence)).toEqual([1, 2, 3, 1, 2, 3, 4]);
  });
  it("says what the Hub's retention took before the recorder came", () => {
    const h = hub(), handover = handoverOf(h);
    for (let i = 0; i < 5; i++) h.chain();
    h.db.exec("DELETE FROM hub_audit WHERE sequence <= 3");
    handover.attach([]);
    expect(handover.next("chain")).toMatchObject({ events: [{ sequence: 4 }, { sequence: 5 }], gaps: [{ reason: "purged", first: 1, last: 3, missing: 3 }] });
  });
  it("doesn't take the same change, seen twice, for a missing event, and still knows it after it is recorded", () => {
    const h = hub(), r = record(), handover = handoverOf(h, () => 1_000 + DAY), once = randomUUID();
    const change = { action: "settings.email-changed", reason: "server", channel: "web", actor: { kind: "person", person }, targetPerson: undefined, once } as const;
    handover.attach([]);
    expect([h.pending(change), h.pending(change), h.pending()]).toEqual([true, false, true]);
    drain(handover, r.store);
    expect(r.gaps()).toEqual([]); expect(r.events("pending").map(e => e.sequence)).toEqual([1, 2]);
    expect(h.pending(change)).toBe(false);
    const later = handoverOf(h, () => 1_000 + 31 * DAY); later.attach(r.store.cursors()); h.pending(); drain(later, r.store);
    expect(h.waiting()).toEqual([3]);
  });
  it("cuts a batch before 128 KiB, and never stops at a row it can't store", () => {
    const h = hub(), r = record(), handover = handoverOf(h);
    for (let i = 0; i < 200; i++) h.chain({ action: `grant.${"x".repeat(50)}`, exposureId: randomUUID(), roomId: randomUUID(), fleetId: randomUUID(), messageId: randomUUID(), ownerAtEvent: person });
    h.db.exec("UPDATE hub_audit SET sequence = 0 - sequence WHERE sequence = 7; UPDATE hub_audit SET at = 1.5 WHERE sequence = 9");
    handover.attach([]);
    const batch = handover.next("chain")!;
    expect(Buffer.byteLength(JSON.stringify(batch.events))).toBeLessThanOrEqual(RECORDER_LIMITS.bytes);
    expect(batch.gaps).toEqual([{ reason: "purged", first: 7, last: 7, missing: 1 }, { reason: "unstorable", first: 9, last: 9, missing: 1 }]);
    drain(handover, r.store);
    expect(r.events()).toHaveLength(198);
  });
  it("hands nothing over when a person's code can't be stored", () => {
    const h = hub(), people = codes(), handover = new HubAuditHandover(h.db, people, auditCodeOf(KEY));
    h.chain(); handover.attach([]);
    const own = (people as unknown as { db: Database.Database }).db;
    own.exec("CREATE TRIGGER stop BEFORE INSERT ON audit_people BEGIN SELECT RAISE(ABORT, 'stop'); END");
    expect(() => handover.next("chain")).toThrow("stop");
    own.exec("DROP TRIGGER stop");
    const actor = handover.next("chain")!.events[0]!.actor;
    expect(own.prepare("SELECT person, code FROM audit_people").all()).toEqual([{ person: `corp/${person.objectId}`, code: actor }]);
  });
});

describe("the Hub's own retention", () => {
  it("keeps what the recorder doesn't have yet 30 days longer, and no more than that", () => {
    const h = hub();
    for (let i = 0; i < 4; i++) h.pending({ at: 0 });
    expect(purgeHubPendingEvents(h.db, 90, 100 * DAY, 500, 2)).toBe(2);
    expect(h.waiting()).toEqual([3, 4]);
    expect(purgeHubPendingEvents(h.db, 90, 119 * DAY, 500, 2)).toBe(0);
    expect(purgeHubPendingEvents(h.db, 90, 121 * DAY, 500, 2)).toBe(2);
  });
  it("is what it was without a recorder", () => {
    const h = hub(); h.pending({ at: 0 });
    expect(purgeHubPendingEvents(h.db, 90, 91 * DAY)).toBe(1);
  });
});

/** A recorder that is only pipes: what the Hub sent, and what a test lets it answer. */
class FakeChild extends EventEmitter {
  pid = 1; exitCode: number | null = null; signalCode: string | null = null;
  readonly stdout = new PassThrough(); readonly got: HubToRecorder[] = [];
  private readonly reader = new FrameReader();
  readonly stdin = new Writable({ write: (piece: Buffer, _e, done) => { for (const m of this.reader.push(piece)) { this.got.push(m as HubToRecorder); this.onMessage?.(m as HubToRecorder); } done(); }, final: done => { done(); this.leave(0); } });
  onMessage?: (message: HubToRecorder) => void;
  readonly kill = vi.fn((_signal?: string) => { this.leave(null); return true; });
  leave(code: number | null) { if (this.exitCode !== null || this.signalCode !== null) return; this.exitCode = code; if (code === null) this.signalCode = "SIGKILL"; this.emit("exit"); }
  say(message: RecorderToHub) { this.stdout.write(encodeFrame(message)); }
}
function supervised(answers: (child: FakeChild, message: HubToRecorder) => void, over: Partial<HubAuditSupervisorOptions> = {}) {
  const children: FakeChild[] = [], log = vi.fn(), h = hub(), handover = handoverOf(h);
  const supervisor = new HubAuditSupervisor({ home: "/nowhere", handover, log, start: () => { const child = new FakeChild(); child.onMessage = m => answers(child, m); children.push(child); return child as never; }, ...over });
  undo.push(() => supervisor.close());
  return { h, handover, supervisor, children, log, sent: () => children.flatMap(c => c.got) };
}
const good = (child: FakeChild, m: HubToRecorder): void => child.say(m.t === "open" ? { t: "ready", v: 1, cursors: [] } : { t: "ack", n: (m as { n: number }).n, out: [] });
const batches = (list: HubToRecorder[]) => list.filter((m): m is RecorderBatch => m.t === "batch");

describe("the recorder's process, supervised", () => {
  it("gets one batch at a time and nothing more until it answers", async () => {
    vi.useFakeTimers();
    const s = supervised((c, m) => { if (m.t === "open") good(c, m); });
    for (let i = 0; i < 400; i++) s.h.chain();
    s.supervisor.start(); await vi.advanceTimersByTimeAsync(10_000);
    expect(batches(s.sent())).toHaveLength(1);
    s.children[0]!.onMessage = m => good(s.children[0]!, m);
    s.children[0]!.say({ t: "ack", n: batches(s.sent())[0]!.n, out: [] });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(batches(s.sent()).map(b => b.events.length)).toEqual([128, 128, 128, 16]);
  });
  it("sends an event within a second of its commit, also one that comes while a batch is on its way", async () => {
    vi.useFakeTimers();
    let hold: (() => void) | null = null;
    const s = supervised((c, m) => { if (m.t === "batch" && m.to === 1) hold = () => good(c, m); else good(c, m); });
    s.supervisor.start(); await vi.advanceTimersByTimeAsync(10);
    s.h.chain(); s.supervisor.wake(); await vi.advanceTimersByTimeAsync(999);
    expect(batches(s.sent())).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(batches(s.sent())).toHaveLength(1);
    s.h.chain(); s.supervisor.wake(); await vi.advanceTimersByTimeAsync(1_500);
    expect(batches(s.sent())).toHaveLength(1);
    hold!(); await vi.advanceTimersByTimeAsync(1_000);
    expect(batches(s.sent()).map(b => b.to)).toEqual([1, 2]);
  });
  it("takes turns when both sources have something, so a steady stream of one never keeps the other waiting", async () => {
    vi.useFakeTimers();
    const s = supervised((c, m) => { if (m.t === "batch") setTimeout(() => good(c, m), 1_500); else good(c, m); });   // slower than the flush
    s.supervisor.start(); await vi.advanceTimersByTimeAsync(10);
    for (let i = 0; i < 300; i++) s.h.chain();
    for (let i = 0; i < 40; i++) { s.h.pending(); s.supervisor.wake(); await vi.advanceTimersByTimeAsync(500); }
    const sources = batches(s.sent()).map(b => b.source);
    expect(sources.slice(0, 6)).toEqual(["pending", "chain", "pending", "chain", "pending", "chain"]);
    expect(s.handover.recordedTo("chain")).toBe(300);
  });
  it("does nothing while nothing happens, but for a sign of life a minute", async () => {
    vi.useFakeTimers();
    const s = supervised(good); s.supervisor.start(); await vi.advanceTimersByTimeAsync(10);
    const next = vi.spyOn(s.handover, "next");
    await vi.advanceTimersByTimeAsync(179_000);
    expect(s.sent().filter(m => m.t === "beat")).toHaveLength(2);
    expect(next).not.toHaveBeenCalled();
  });
  it("tries a batch again that found the record busy or the disk full, ever more slowly, and tells the log once", async () => {
    vi.useFakeTimers();
    let full = true;
    const s = supervised((c, m) => { if (m.t === "batch" && full) c.say({ t: "no", n: m.n, reason: "full" }); else good(c, m); });
    s.h.pending(); s.supervisor.start(); await vi.advanceTimersByTimeAsync(60_000);
    const tries = batches(s.sent()).length;
    expect(tries).toBeGreaterThan(3); expect(tries).toBeLessThan(9);
    expect(s.h.waiting()).toEqual([1]);
    expect(s.supervisor.status()).toMatchObject({ running: true, problem: "record-full", recordedAt: null });
    expect(s.log.mock.calls).toEqual([["warn", expect.any(String), { reason: "record-full" }]]);
    full = false; await vi.advanceTimersByTimeAsync(120_000);
    expect(s.supervisor.status()).toMatchObject({ problem: null, recordedAt: expect.any(Number) });
    expect(s.log).toHaveBeenCalledTimes(2); expect(s.children).toHaveLength(1);
  });
  it("ends a recorder that says nothing or nonsense, and starts the next only after it has gone", async () => {
    vi.useFakeTimers();
    const s = supervised(() => undefined);
    s.supervisor.start();
    const first = s.children[0]!; first.kill.mockImplementation(() => true);
    await vi.advanceTimersByTimeAsync(400_000);
    expect(first.kill).toHaveBeenCalledWith("SIGKILL"); expect(s.children).toHaveLength(1);
    first.leave(null); await vi.advanceTimersByTimeAsync(400_000);
    expect(s.children.length).toBeGreaterThan(1);
    const second = s.children.at(-1)!; second.stdout.write(Buffer.from("not a frame at all"));
    await vi.advanceTimersByTimeAsync(1);
    expect(second.kill).toHaveBeenCalled();
  });
  it("believes nothing more from a recorder it has given up, and waits longer for one that keeps stopping", async () => {
    vi.useFakeTimers();
    const s = supervised((c, m) => { if (m.t !== "open") return; c.stdout.write(Buffer.concat([encodeFrame({ t: "ack", n: 7, out: [] }), encodeFrame({ t: "ready", v: 1, cursors: [] })])); });
    s.supervisor.start(); s.children[0]!.kill.mockImplementation(() => true);
    await vi.advanceTimersByTimeAsync(100);
    expect(s.supervisor.status()).toMatchObject({ running: false, problem: "protocol" });
    const f = supervised((c, m) => { good(c, m); if (m.t === "batch") setTimeout(() => c.leave(1), 1); });
    for (let i = 0; i < 2_000; i++) f.h.chain();
    f.supervisor.start(); await vi.advanceTimersByTimeAsync(120_000);
    expect(f.children.length).toBeGreaterThan(4); expect(f.children.length).toBeLessThan(10);
  });
  it("asks again where the recorder is when it says it is elsewhere", async () => {
    vi.useFakeTimers();
    let first = true;
    const s = supervised((c, m) => { if (m.t === "batch" && first) { first = false; c.say({ t: "no", n: m.n, reason: "mismatch" }); } else good(c, m); });
    s.h.chain(); s.supervisor.start(); await vi.advanceTimersByTimeAsync(10_000);
    expect(s.children).toHaveLength(2); expect(s.handover.recordedTo("chain")).toBe(1);
  });
  it("never fails or holds up the change that wakes it, and starts nothing after it was closed", async () => {
    vi.useFakeTimers();
    const s = supervised(good, { start: () => { throw new Error("no process"); } });
    s.supervisor.start(); s.supervisor.wake();
    expect(s.supervisor.status()).toMatchObject({ running: false, problem: "start" });
    await s.supervisor.close(); s.supervisor.start(); s.supervisor.wake();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("cleaning up (M-5865)", () => {
  const kept = (over: Partial<RecorderKept> = {}) => (c: FakeChild, m: HubToRecorder): void => m.t === "keep" ? c.say({ t: "kept", n: m.n, out: [], more: false, since: 5, unused: 7, held: false, stuck: false, daysLeft: null, tight: [], lost: 0, ...over }) : good(c, m);
  const keeps = (s: ReturnType<typeof supervised>) => s.sent().filter(m => m.t === "keep");
  it("comes after the events, goes on while there is more, and then once an hour", async () => {
    vi.useFakeTimers();
    let steps = 0; const unused = vi.fn();
    const s = supervised((c, m) => { if (m.t === "keep") steps++; kept({ more: steps < 3 })(c, m); }, { days: () => 30, unused });
    for (let i = 0; i < 300; i++) s.h.chain();
    s.supervisor.start(); await vi.advanceTimersByTimeAsync(10_000);
    expect(s.sent().map(m => m.t)).toEqual(["open", "batch", "batch", "batch", "keep", "keep", "keep"]);
    expect(keeps(s).map(m => (m as { days: number }).days)).toEqual([90, 90, 90]);   // the Hub's own 30 days are for the Hub's own rows
    expect(unused.mock.calls).toEqual([[7]]); expect(s.supervisor.status()).toMatchObject({ since: 5, cleaningHeld: false, running: true });
    await vi.advanceTimersByTimeAsync(3_500_000); expect(keeps(s)).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(200_000); expect(keeps(s)).toHaveLength(4);
  });
  it("asks for the longer time when the Hub's setting is longer, and for nothing while nobody can say", async () => {
    vi.useFakeTimers();
    let days = (): number => { throw new Error("not yet"); };
    const s = supervised(kept(), { days: () => days() });
    s.supervisor.start(); await vi.advanceTimersByTimeAsync(30_000); expect(keeps(s)).toEqual([]);
    days = () => 400; await vi.advanceTimersByTimeAsync(120_000); expect(keeps(s)).toMatchObject([{ days: 400 }]);
    const none = supervised(kept()); none.supervisor.start(); await vi.advanceTimersByTimeAsync(7_300_000); expect(keeps(none)).toEqual([]);
  });
  it("says once that a clock may have jumped", async () => {
    vi.useFakeTimers();
    const s = supervised(kept({ held: true }), { days: () => 90, now: () => 10 * DAY });
    s.supervisor.start(); await vi.advanceTimersByTimeAsync(3 * 3_600_000);
    expect(s.log.mock.calls.filter(([level, message]) => level === "warn" && /clock jumped/.test(message))).toHaveLength(1);
    expect(s.supervisor.status().cleaningHeld).toBe(true);
  });
  it("a round that could not delete addresses doesn't count as cleaned up: said once, and the time goes on until one could (#6201 review)", async () => {
    vi.useFakeTimers();
    let stuck = false; const s = supervised((c, m) => kept({ stuck })(c, m), { days: () => 90 }), hours = 3_600_000;
    s.supervisor.start(); await vi.advanceTimersByTimeAsync(30 * hours); expect(s.supervisor.uncleanedMs()).toBeLessThan(1.1 * hours);
    stuck = true; await vi.advanceTimersByTimeAsync(30 * hours); expect(s.supervisor.uncleanedMs()).toBeGreaterThan(29 * hours);
    expect(s.log.mock.calls.filter(([level, message]) => level === "warn" && /could not be deleted/.test(message))).toHaveLength(1);
    stuck = false; await vi.advanceTimersByTimeAsync(2 * hours); expect(s.supervisor.uncleanedMs()).toBeLessThan(1.1 * hours);
  });
  it("warns once before the disk is full, and about each kind that is short of room", async () => {
    vi.useFakeTimers();
    let answer: Partial<RecorderKept> = { daysLeft: 30 };
    const s = supervised((c, m) => kept(answer)(c, m), { days: () => 90 }), warned = () => s.log.mock.calls.filter(([level]) => level === "warn").map(([, message, meta]) => [message.includes("disk") ? "disk" : "room", meta]);
    s.supervisor.start(); await vi.advanceTimersByTimeAsync(2 * 3_700_000); expect(warned()).toEqual([]);
    answer = { daysLeft: 14 }; await vi.advanceTimersByTimeAsync(3_700_000); answer = { daysLeft: 13 }; await vi.advanceTimersByTimeAsync(3_700_000);
    expect(warned()).toEqual([["disk", { days: 14 }]]); expect(s.supervisor.status()).toMatchObject({ daysLeft: 13, tight: [] });
    answer = { tight: ["activity"] }; await vi.advanceTimersByTimeAsync(3_700_000); expect(warned().slice(1)).toEqual([["room", { kinds: "activity" }]]);
  });
  it("takes no answer to something else for an answer", async () => {
    vi.useFakeTimers();
    const s = supervised(good, { days: () => 90 });   // "ack" to a "keep"
    s.supervisor.start(); await vi.advanceTimersByTimeAsync(100);
    expect(s.supervisor.status()).toMatchObject({ problem: "protocol" });
  });
});

describe("questions about the record (M-5866)", () => {
  const FILTER = { from: 0, to: 9, class: null, action: null, result: null, person: null, target: null, fleet: null, operation: null };
  const answer = (c: FakeChild, m: HubToRecorder): void => m.t === "find" ? c.say({ t: "found", n: m.n, high: 3, rows: [], after: null, since: 5, gaps: [], moreGaps: false, addresses: null }) : good(c, m);
  const busy = { message: "the audit recorder can't answer now" };
  it("go in between the batches, so neither waits for all of the other", async () => {
    vi.useFakeTimers();
    const s = supervised(answer); for (let i = 0; i < 400; i++) s.h.chain();
    s.supervisor.start(); await vi.advanceTimersByTimeAsync(0);
    const asked = [1, 2, 3].map(high => s.supervisor.find(FILTER, high, null)); await vi.advanceTimersByTimeAsync(10_000);
    expect(await Promise.all(asked)).toMatchObject([{ high: 3 }, { high: 3 }, { high: 3 }]);
    expect(s.sent().map(m => m.t).slice(0, 8)).toEqual(["open", "batch", "find", "batch", "find", "batch", "find", "batch"]);
    const later = s.supervisor.find(FILTER, null, null); await vi.advanceTimersByTimeAsync(10); expect(await later).toMatchObject({ since: 5 });   // with nothing else to do: at once
  });
  it("are refused when there is no recorder, when it is full, when it stops, and when the Hub does", async () => {
    vi.useFakeTimers();
    const s = supervised((c, m) => { if (m.t !== "find") good(c, m); }); await expect(s.supervisor.find(FILTER, null, null)).rejects.toMatchObject(busy);
    s.supervisor.start(); await vi.advanceTimersByTimeAsync(100);
    const waiting = Array.from({ length: 9 }, () => s.supervisor.find(FILTER, null, null).then(() => "found", () => "refused"));
    await expect(s.supervisor.find(FILTER, null, null)).rejects.toMatchObject(busy);
    s.children[0]!.leave(1); expect(await Promise.all(waiting)).toEqual(Array(9).fill("refused"));
    await vi.advanceTimersByTimeAsync(60_000);
    const last = s.supervisor.find(FILTER, null, null).then(() => "found", () => "refused"); const closing = s.supervisor.close(); await vi.advanceTimersByTimeAsync(20_000); await closing; expect(await last).toBe("refused");
  });
  it("without an answer end that recorder, and lose no event", async () => {
    vi.useFakeTimers();
    let silent = true; const s = supervised((c, m) => { if (m.t !== "find" || !silent) answer(c, m); });
    s.supervisor.start(); await vi.advanceTimersByTimeAsync(100);
    const asked = s.supervisor.find(FILTER, null, null).then(() => "found", () => "refused"); s.h.chain(); s.supervisor.wake();
    await vi.advanceTimersByTimeAsync(120_000); expect(await asked).toBe("refused"); expect(s.children.length).toBeGreaterThan(1);
    expect(batches(s.sent()).at(-1)).toMatchObject({ to: 1 }); silent = false;
    const again = s.supervisor.find(FILTER, null, null); await vi.advanceTimersByTimeAsync(1_000); expect(await again).toMatchObject({ high: 3 });
  });
  it("take no answer to something else", async () => {
    vi.useFakeTimers();
    const s = supervised(good); s.supervisor.start(); await vi.advanceTimersByTimeAsync(100);
    const asked = s.supervisor.find(FILTER, null, null).then(() => "found", () => "refused"); await vi.advanceTimersByTimeAsync(10);
    expect(await asked).toBe("refused"); expect(s.supervisor.status()).toMatchObject({ problem: "protocol" });
  });
});

describe.skipIf(process.platform === "win32")("the real process", () => {
  const until = async (check: () => boolean, what: string) => { const end = Date.now() + 60_000; while (!check()) { if (Date.now() > end) throw new Error(`never: ${what}`); await new Promise(r => setTimeout(r, 20)); } };
  it("records each event exactly once although it is killed again and again", { timeout: 120_000 }, async () => {
    const home = folder(), db = new Database(join(home, "hub.sqlite")); db.pragma("journal_mode = WAL"); undo.push(() => db.close());
    const h = hubOn(db), kills: ReturnType<typeof spawnRecorder>[] = [];
    const recorder = startHubAuditRecorder({ home, db, contentKey: KEY, log: () => {}, timing: { flushMs: 20, pauseMs: 1, retryMs: 20, retryMaxMs: 50 },
      start: () => { const child = spawnRecorder(); kills.push(child); return child; } })!;
    undo.push(() => recorder.close());
    const recorded = () => recorder.recordedTo("chain") + recorder.recordedTo("pending");
    let written = 0;
    for (let round = 0; round < 5; round++) {
      await until(() => recorder.status().running, "running");
      const before = recorded(), end = Date.now() + 60_000;
      for (let i = 0; i < 400; i++) { h.chain(); h.pending(); written++; }
      // Every other time, the last one too, right after the first batch: how fast the computer is doesn't matter then, most
      // of the rows are still to come. The others at some moment, which may be in the middle of a commit.
      const early = round % 2 === 0;
      if (early) while (recorded() === before) { if (Date.now() > end) throw new Error("never: a batch"); await new Promise(r => setImmediate(r)); }
      else await new Promise(r => setTimeout(r, 15 + round * 25));
      kills.at(-1)!.kill("SIGKILL");
      await until(() => !recorder.status().running, "gone");
      if (early) expect(recorded()).toBeLessThan(2 * written);
    }
    await until(() => recorder.recordedTo("chain") === written && recorder.recordedTo("pending") === written, "everything recorded");
    expect(kills.length).toBeGreaterThanOrEqual(6);
    expect(h.waiting()).toEqual([written]);
    await recorder.close();
    expect(kills.at(-1)!.exitCode).toBe(0);
    const look = new Database(join(home, "hub/audit/record.sqlite"), { readonly: true });
    try {
      for (const source of ["chain", "pending"]) expect(look.prepare(`SELECT COUNT(*) AS rows, COUNT(DISTINCT e.sequence) AS different, MAX(e.sequence) AS last FROM audit_events e JOIN audit_sources s ON s.id=e.source_id WHERE s.source=?`).get(source))
        .toEqual({ rows: written, different: written, last: written });
      expect(look.prepare("SELECT COUNT(*) FROM audit_gaps").pluck().get()).toBe(0);
      expect(look.prepare("SELECT DISTINCT actor FROM audit_events WHERE actor IS NOT NULL").pluck().all()).toEqual([expect.stringMatching(/^[0-9a-f]{32}$/)]);
    } finally { look.close(); }
  });
  it("ends when the Hub's end of the pipe does", { timeout: 60_000 }, async () => {
    const child = spawnRecorder(), left = new Promise<number | null>(resolve => child.once("exit", code => resolve(code)));
    child.stdin.write(encodeFrame({ t: "open", v: 1, home: folder(), file: "hub/audit/record.sqlite", addresses: null }));
    await new Promise(resolve => child.stdout.once("data", resolve));
    // It gets nothing of the Hub's environment, and no path or key in its arguments. The tests' own process guard adds three.
    const guard = ["NODE_OPTIONS", "AGEND_TEST_GUARD_LOG", "AGEND_TEST_EXECUTABLE_FIXTURES"];
    if (process.platform === "linux") expect(readFileSync(`/proc/${child.pid}/environ`, "utf8").split("\0").map(pair => pair.split("=")[0]!).filter(name => name && !guard.includes(name))).toEqual([]);
    expect(child.spawnargs.slice(1).filter(arg => !arg.startsWith("--") && !/tsx|[\\/]main\.[jt]s$/.test(arg))).toEqual([]);
    child.kill("SIGTERM");   // a stop of the whole service: it stays until the Hub is done with it
    await new Promise(r => setTimeout(r, 100)); expect(child.exitCode).toBeNull();
    child.stdin.end(); expect(await left).toBe(0);
  });
  it("leaves the Hub without a recorder when its folder isn't private", () => {
    const home = folder(), h = hub(), log = vi.fn(); mkdirSync(join(home, "hub")); chmodSync(join(home, "hub"), 0o755);
    expect(startHubAuditRecorder({ home, db: h.db, contentKey: KEY, log })).toBeNull();
    expect(log).toHaveBeenCalledOnce(); expect(existsSync(join(home, "hub/audit/record.sqlite"))).toBe(false);
    h.chain();
  });
});
