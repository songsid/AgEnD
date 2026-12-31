/** M-5865: events leave the audit record after their full days, a little at a time, and never because a clock was wrong for an hour. */
import Database from "better-sqlite3";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HubAuditNotices } from "../src/hub/audit/recorder/notices.js";
import { HubAuditPeople } from "../src/hub/audit/recorder/people.js";
import { encodeFrame, readRecorderAnswer, type AuditEvent, type RecorderBatch, type RecorderKept } from "../src/hub/audit/recorder/protocol.js";
import { RecorderSession } from "../src/hub/audit/recorder/session.js";
import { auditDay, HubAuditRecord, RECORDER_CLEANING, RECORDER_ROOM, type RecorderRoom } from "../src/hub/audit/recorder/store.js";

const undo: (() => unknown)[] = [];
afterEach(async () => { for (const step of undo.splice(0).reverse()) await step(); });
const HOUR = 3_600_000, DAY = 24 * HOUR, START = Date.UTC(2027, 0, 1);
const GEN = "00000000-0000-4000-8000-0000000000aa";
const event = (sequence: number, kind: AuditEvent["class"] = "admin"): AuditEvent => ({ sequence, at: 1, class: kind, action: "a.b", result: "completed", reason: null, actorKind: "local-host", actor: null, targetKind: null, target: null, room: null, fleet: null, operation: null, flow: null, affected: 1, last: null, network: null });
function world(at = START, options: { room?: RecorderRoom; free?: () => number } = {}) {
  mkdirSync(".artifacts", { recursive: true });
  const home = mkdtempSync(join(process.cwd(), ".artifacts/hub-cleaning-")); undo.push(() => rmSync(home, { recursive: true, force: true }));
  const path = join(home, "record.sqlite"); new Database(path).close(); chmodSync(path, 0o600);
  const clock = { now: at }, open = () => new HubAuditRecord(path, () => clock.now, { free: () => Number.MAX_SAFE_INTEGER, ...options });
  let store = open(), sequence = 0, n = 0; undo.push(() => store.close());
  const look = new Database(path); undo.push(() => look.close());
  const w = {
    clock, look, path,
    reopen: () => { store.close(); store = open(); },
    get store() { return store; },
    put: (rows = 1, kind?: AuditEvent["class"]) => {
      const from = sequence; sequence += rows;
      expect(store.accept({ t: "batch", addresses: [], n: ++n, source: "chain", generation: GEN, fresh: from === 0, from, to: sequence, mark: null, whole: null, gaps: [], events: Array.from({ length: rows }, (_, i) => event(from + i + 1, kind)) } satisfies RecorderBatch).t).toBe("ack");
    },
    keep: (days = 90): RecorderKept => { const answer = store.keep(++n, days); expect(answer.t).toBe("kept"); expect(readRecorderAnswer(answer)).toEqual(answer); return answer as RecorderKept; },
    /** An hourly round until there is nothing more to do. */
    round: (days = 90): RecorderKept & { steps: number } => { let answer = w.keep(days), steps = 1; while (answer.more) { answer = w.keep(days); steps++; } return { ...answer, steps }; },
    /** The Hub runs on: a round every twelve hours, until this time. */
    until: (at: number, days = 90): RecorderKept & { steps: number } => { while (clock.now + 12 * HOUR < at) { clock.now += 12 * HOUR; w.round(days); } clock.now = at; return w.round(days); },
    left: () => look.prepare("SELECT sequence FROM audit_events ORDER BY id").pluck().all() as number[],
  };
  return w;
}

describe("90 full days", () => {
  it("an event is there on its 89th and 90th day and gone on the 91st, by the day it was stored (UTC)", () => {
    const w = world(START + 23 * HOUR + 59 * 60_000); w.keep();   // one minute before midnight
    w.put(); w.clock.now += 2 * 60_000; w.put();       // two minutes later it is another day
    const born = START;
    expect(w.until(born + 89 * DAY + 23 * HOUR).since).toBe(START + 23 * HOUR + 59 * 60_000); expect(w.left()).toEqual([1, 2]);
    w.until(born + 90 * DAY + 23 * HOUR); expect(w.left()).toEqual([1, 2]);
    expect(w.until(born + 91 * DAY).since).toBe(born + DAY); expect(w.left()).toEqual([2]);
    w.until(born + 91 * DAY + 23 * HOUR); expect(w.left()).toEqual([2]);
    w.until(born + 92 * DAY); expect(w.left()).toEqual([]);
    expect(w.look.prepare("SELECT day, events FROM audit_cleaned").all()).toEqual([{ day: auditDay(born) + 91, events: 1 }, { day: auditDay(born) + 92, events: 1 }]);
  });
  it("a shorter setting counts for later events only, a longer one for all", () => {
    const w = world(); w.keep(120); w.put();
    w.clock.now += HOUR; w.keep(100); w.put();              // still the day of the longer promise
    w.until(START + DAY + HOUR, 100); w.put();
    w.until(START + 102 * DAY, 100); expect(w.left()).toEqual([1, 2, 3]);   // the third is over, but the two before it aren't
    w.until(START + 121 * DAY, 100); expect(w.left()).toEqual([]);
    const longer = world(); longer.keep(90); longer.put(); longer.until(START + 80 * DAY, 90); longer.keep(200);
    longer.until(START + 200 * DAY, 200); expect(longer.left()).toEqual([1]); longer.until(START + 201 * DAY, 200); expect(longer.left()).toEqual([]);
  });
  it("never takes fewer days than 90 from the Hub", () => {
    mkdirSync(".artifacts", { recursive: true });
    const s = new RecorderSession(() => START), home = mkdtempSync(join(process.cwd(), ".artifacts/hub-cleaning-")); undo.push(() => { s.close(); rmSync(home, { recursive: true, force: true }); });
    expect(s.handle({ t: "open", v: 1, home, file: "hub/audit/record.sqlite", addresses: null })).toMatchObject({ t: "ready" });
    for (const days of [89, 0, 3_651, 90.5, "90", null]) expect(s.handle({ t: "keep", n: 1, days }), String(days)).toBeNull();
    expect(s.handle({ t: "keep", n: 1, days: 90 })).toMatchObject({ t: "kept", more: false, held: true, since: null, unused: 0 });
  });
});

it("what is deleted is gone from the files' bytes, too", () => {
  const w = world(); w.keep(); const code = "c0de".repeat(8), kept = "beef".repeat(8), rows = 1_200;
  const put = (from: number, to: number, actor: string) => { for (let at = from; at < to; at += 100) expect(w.store.accept({ t: "batch", addresses: [], n: 1, source: "chain", generation: GEN, fresh: at === 0, from: at, to: at + 100, mark: null, whole: null, gaps: [],
    events: Array.from({ length: 100 }, (_, i) => ({ ...event(at + i + 1), actorKind: "person" as const, actor })) }).t).toBe("ack"); };
  const holds = (text: string) => ["", "-wal"].some(end => existsSync(w.path + end) && readFileSync(w.path + end).includes(text));
  put(0, rows, code); w.until(START + 10 * DAY); put(rows, rows + 100, kept); expect(holds(code)).toBe(true);
  w.until(START + 91 * DAY); expect(w.left()).toHaveLength(100); expect(holds(code)).toBe(false); expect(holds(kept)).toBe(true);
});

describe("a longer setting from long ago", () => {
  it("counts for a day's share of the room only as long as something is there from then", () => {
    const w = world(START, { room: { ...RECORDER_ROOM, rows: { ...RECORDER_ROOM.rows, refused: 910 } } }), periods = () => w.look.prepare("SELECT from_day AS day, days FROM audit_keep ORDER BY from_day").all();
    const share = () => { const before = w.left().length; w.put(100, "refused"); return w.left().length - before; };
    w.round(181); w.put(1); expect(share()).toBe(5);   // 910 rows over 182 days
    w.clock.now += HOUR; w.round(90); w.until(START + 180 * DAY, 90); expect(periods()).toHaveLength(2); expect(share()).toBe(5);
    w.until(START + 183 * DAY, 90); expect(periods()).toEqual([{ day: 0, days: 90 }]); expect(share()).toBe(10);   // 91 days
    w.clock.now = START + 2 * DAY; w.put(1); expect(() => w.round(90)).not.toThrow();   // back to before that
  });
});

describe("a clock that is wrong", () => {
  it("ahead: nothing goes for a day, then two recorded days a day at most", () => {
    const w = world(); w.keep();
    for (let day = 0; day < 10; day++) { w.until(START + day * DAY + HOUR); w.put(); }
    w.clock.now += 365 * DAY;
    expect(w.round()).toMatchObject({ held: true }); expect(w.left()).toHaveLength(10);
    w.clock.now += 12 * HOUR; expect(w.round()).toMatchObject({ held: true });
    w.clock.now += 12 * HOUR; expect(w.round()).toMatchObject({ held: false }); expect(w.left()).toHaveLength(8);
    w.clock.now += HOUR; w.round(); w.reopen(); w.round(); expect(w.left()).toHaveLength(8);   // a new start isn't a new day
    w.clock.now = START + 11 * DAY; expect(w.round()).toMatchObject({ held: true });            // put right
    w.until(START + 60 * DAY); expect(w.left()).toHaveLength(8);
  });
  it("behind: what is stored then stays as long as what was stored before it", () => {
    const w = world(); w.keep(); w.until(START + 100 * DAY); w.put();
    w.clock.now = START; w.keep(); w.put();                  // back by 100 days for a while
    w.clock.now = START + 101 * DAY; expect(w.keep().held).toBe(true);
    w.until(START + 190 * DAY); expect(w.left()).toEqual([1, 2]);
    expect(w.round().unused).toBe(Math.floor(START / DAY) - 1);   // and its people's codes, too
    w.until(START + 191 * DAY); expect(w.left()).toEqual([]);
  });
  it("a recorder that was off for weeks cleans up what is over, after a day", () => {
    const w = world(); w.keep(); w.put(3);
    w.clock.now = START + 200 * DAY; w.reopen(); expect(w.round()).toMatchObject({ held: true }); expect(w.left()).toHaveLength(3);
    w.until(START + 201 * DAY + HOUR); expect(w.left()).toEqual([]);
  });
});

describe("a step", () => {
  it("is 500 rows at most, gives their room back, and goes on at the next", () => {
    const w = world(); w.keep();
    for (let i = 0; i < 10; i++) w.put(128, i % 2 ? "activity" : "admin");
    w.until(START + 90 * DAY + 23 * HOUR); w.clock.now = START + 91 * DAY;
    expect(w.keep()).toMatchObject({ more: true }); expect(w.left()).toHaveLength(1_280 - RECORDER_CLEANING.rows);
    expect(w.look.prepare("SELECT SUM(rows) FROM audit_room").pluck().get()).toBe(780);
    w.reopen(); w.put(); expect(w.round().steps).toBe(3);
    expect(w.left()).toEqual([1_281]); expect(w.look.prepare("SELECT class, rows FROM audit_room ORDER BY class").all()).toEqual([{ class: "activity", rows: 0 }, { class: "admin", rows: 1 }]);
    expect(w.store.cursors()).toMatchObject([{ sequence: 1_281 }]);
  });
  it("takes gaps and ended generations with them, but never where the Hub goes on", () => {
    const w = world(); w.keep();
    const batch = (generation: string, gaps: RecorderBatch["gaps"], at: number): RecorderBatch => ({ t: "batch", addresses: [], n: 1, source: "pending", generation, fresh: true, from: 0, to: 2, mark: null, whole: null, gaps, events: [{ ...event(2), at }] });
    w.store.accept(batch("00000000-0000-4000-8000-0000000000b1", [{ reason: "purged", first: 1, last: 1, missing: 1 }], 1)); w.store.accept(batch("00000000-0000-4000-8000-0000000000b2", [], 2));
    const rows = (table: string) => w.look.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get();
    w.until(START + 90 * DAY); expect([rows("audit_events"), rows("audit_gaps"), rows("audit_sources")]).toEqual([2, 1, 2]);
    w.until(START + 91 * DAY); expect([rows("audit_events"), rows("audit_gaps"), rows("audit_sources")]).toEqual([0, 0, 1]);
    expect(w.store.cursors()).toMatchObject([{ source: "pending", generation: "00000000-0000-4000-8000-0000000000b2", sequence: 2 }]);
  });
  it("is 500 ended generations at most, never beside something else", () => {
    const w = world(); w.keep(); w.put();
    const id = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, sources = () => w.look.prepare("SELECT COUNT(*) FROM audit_sources").pluck().get() as number;
    for (let i = 1; i <= 2; i++) expect(w.store.accept({ t: "batch", addresses: [], n: 1, source: "pending", generation: id(i), fresh: true, from: 0, to: 1, mark: null, whole: null, gaps: i === 1 ? [{ reason: "purged", first: 1, last: 1, missing: 1 }] : [], events: [{ ...event(1), at: i }] }).t).toBe("ack");
    w.look.transaction(() => { const add = w.look.prepare("INSERT INTO audit_sources(source, generation, sequence, mark, started_at, updated_at) VALUES('pending',?,1,NULL,?,?)"); for (let i = 3; i <= 1_201; i++) add.run(id(i), START, START); })();
    w.clock.now += HOUR; const taken: number[] = [], rows = () => (w.look.prepare("SELECT (SELECT COUNT(*) FROM audit_events) + (SELECT COUNT(*) FROM audit_gaps) + (SELECT COUNT(*) FROM audit_sources)").pluck().get() as number);
    w.until(START + 90 * DAY + 23 * HOUR); w.clock.now = START + 91 * DAY;
    for (let more = true; more;) { const before = rows(); more = w.keep().more; if (more) taken.push(before - rows()); }
    expect(taken.every(some => some > 0 && some <= RECORDER_CLEANING.rows), taken.join()).toBe(true); expect(sources()).toBe(2); expect(rows()).toBe(2);
  });
  it("answers in a closed shape", () => {
    const kept = { t: "kept", n: 1, out: [], more: false, since: null, unused: 0, held: false, stuck: false, daysLeft: null, tight: [], lost: 0 };
    expect(readRecorderAnswer(kept)).toEqual(kept); expect(encodeFrame(kept as RecorderKept).length).toBeGreaterThan(4);
    for (const bad of [{ since: -1 }, { unused: null }, { held: 1 }, { more: "no" }, { out: ["admin"] }, { daysLeft: -1 }, { tight: ["admin"] }, { extra: 1 }]) expect(readRecorderAnswer({ ...kept, ...bad }), JSON.stringify(bad)).toBeNull();
  });
});

describe("room ahead", () => {
  it("says in how many days the disk is full, unless old events make room before that", () => {
    let free = 0; const w = world(START, { free: () => free, room: { ...RECORDER_ROOM, keepFree: 0, free: { refused: 0, activity: 0, access: 0 } } });
    w.put(100); expect(w.keep().daysLeft).toBeNull();               // too early to tell
    for (let day = 1; day < 10; day++) { w.until(START + day * DAY); w.put(100); }
    free = 530 * 100 * 20; w.clock.now += HOUR;
    const soon = w.round().daysLeft!; expect(soon).toBeGreaterThanOrEqual(17); expect(soon).toBeLessThanOrEqual(20);
    free = 530 * 100 * 90; expect(w.round().daysLeft).toBeNull();
  });
  it("names a kind that has used most of its rows", () => {
    const w = world(START, { room: { ...RECORDER_ROOM, rows: { ...RECORDER_ROOM.rows, activity: 100 } } });
    w.put(79, "activity"); expect(w.round().tight).toEqual([]); w.put(1, "activity"); expect(w.round().tight).toEqual(["activity"]);
  });
});

describe("what administrators are told", () => {
  it("that events stay longer than the Hub's setting, and that later ones stay for a shorter time, once each and to everybody", () => {
    const db = new Database(":memory:"), clock = { now: START }, open = () => new HubAuditNotices(db, () => clock.now); undo.push(() => db.close());
    let notices = open();
    expect([notices.setting(30), notices.setting(30)]).toEqual([90, 90]); notices = open(); expect(notices.setting(45)).toBe(90);
    expect(notices.open("corp/anna")).toEqual([{ id: 1, kind: "longer", before: 30, days: 90, at: START }]);
    expect(notices.setting(200)).toBe(200); expect(notices.setting(120)).toBe(120);
    expect(notices.open("corp/anna").map(n => [n.kind, n.before, n.days])).toEqual([["shorter", 200, 120], ["longer", 30, 90]]);
    expect([notices.seen(2, "corp/anna"), notices.seen(2, "corp/anna"), notices.seen(9, "corp/anna")]).toEqual([true, false, false]);
    expect(notices.open("corp/anna")).toHaveLength(1); expect(notices.open("corp/ben")).toHaveLength(2);
    expect(notices.setting(30)).toBe(90); expect(notices.open("corp/ben").map(n => n.kind)).toEqual(["longer", "shorter", "shorter", "longer"]);
    clock.now += 401 * DAY; notices.prune(); expect(notices.open("corp/ben")).toEqual([]); expect(db.prepare("SELECT COUNT(*) FROM audit_keep_seen").pluck().get()).toBe(0);
  });
  it("that a Hub that was there before has a record now: once, apart from the others, until each has put it away", () => {
    const db = new Database(":memory:"), clock = { now: START }, open = (updated?: boolean) => new HubAuditNotices(db, () => clock.now, updated); undo.push(() => db.close());
    let notices = open(true); const told = notices.started("corp/anna")!; expect(told, "at once, before any cleaning up").toEqual({ id: 1 });
    notices.setting(30);
    expect(notices.open("corp/anna").map(n => n.kind)).toEqual(["longer"]);          // an older page has no words for "started"
    notices = open(true); notices.setting(200); expect(notices.started("corp/anna")).toEqual(told);   // every later start: not again
    expect(notices.seen(told.id, "corp/anna")).toBe(true); expect(notices.started("corp/anna")).toBeNull(); expect(notices.started("corp/ben")).toEqual(told);
    clock.now += 500 * DAY; notices.prune(); expect(notices.started("corp/ben"), "still there for who hasn't put it away").toEqual(told); expect(notices.started("corp/anna"), "and not back for who has").toBeNull();
    const fresh = new Database(":memory:"); undo.push(() => fresh.close());
    new HubAuditNotices(fresh, () => START, false); const later = new HubAuditNotices(fresh, () => START, true); later.setting(200);   // restarted before any cleaning up
    expect(later.started("corp/anna"), "a Hub that was new with its record").toBeNull();
    const old = new Database(":memory:"); undo.push(() => old.close()); new HubAuditNotices(old, () => START).setting(200); old.exec("DROP TABLE audit_keep_first");
    expect(new HubAuditNotices(old, () => START, true).started("corp/anna"), "a Hub that had a record already").toBeNull();
  });
  it("old ones go 500 rows at a time, with who had read them", () => {
    const db = new Database(":memory:"), clock = { now: START }, notices = new HubAuditNotices(db, () => clock.now); undo.push(() => db.close()); db.pragma("foreign_keys = ON");
    notices.setting(30); for (let i = 0; i < 1_100; i++) notices.seen(1, `corp/p${i}`); clock.now += 401 * DAY;
    const rows = () => (db.prepare("SELECT (SELECT COUNT(*) FROM audit_keep_seen) + (SELECT COUNT(*) FROM audit_keep_notices)").pluck().get() as number), taken: number[] = [];
    for (let more = true; more;) { const before = rows(); more = notices.prune(); taken.push(before - rows()); }
    expect(taken).toEqual([500, 500, 101]); expect(rows()).toBe(0);
  });
  it("says nothing when the Hub's own setting is long enough", () => {
    const db = new Database(":memory:"), notices = new HubAuditNotices(db); undo.push(() => db.close());
    expect(notices.setting(180)).toBe(180); expect(notices.open("corp/anna")).toEqual([]);
  });
});

describe("people's codes", () => {
  it("stay while an event may have them, and are forgotten after", () => {
    const w = world(START + 5 * DAY); w.keep();
    const db = new Database(":memory:"), people = new HubAuditPeople(db, () => w.clock.now); undo.push(() => db.close());
    const anna = people.code("corp/anna"), ben = people.code("corp/ben"); w.put();
    w.until(START + 25 * DAY); expect(people.code("corp/ben")).toBe(ben); w.put();
    const forget = (at: number) => people.forget(w.until(at).unused);
    expect(forget(START + 95 * DAY)).toBe(0); expect(forget(START + 96 * DAY)).toBe(1);   // with the last event from then
    w.until(START + 115 * DAY); expect(w.left()).toEqual([2]); expect(people.code("corp/ben")).toBe(ben);
    expect(forget(START + 116 * DAY)).toBe(0); expect(db.prepare("SELECT person FROM audit_people").pluck().all()).toEqual(["corp/ben"]);
    expect(people.code("corp/anna")).not.toBe(anna);
  });
  it("a list of the first version learns when its codes were used", () => {
    const db = new Database(":memory:"); undo.push(() => db.close());
    db.exec(`CREATE TABLE audit_people (person TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, made_at INTEGER NOT NULL); INSERT INTO audit_people VALUES('corp/anna', '${"a".repeat(32)}', ${3 * DAY + 5})`);
    const people = new HubAuditPeople(db, () => 9 * DAY);
    // It may have been used again just before the update, for an event that stays for months.
    expect(people.forget(4)).toBe(0); expect(people.forget(9)).toBe(0); expect(people.code("corp/anna")).toBe("a".repeat(32)); expect(people.forget(10)).toBe(1);
  });
  it("the last ones go as well when nothing new comes in", () => {
    const w = world(START + 5 * DAY); w.keep(); const db = new Database(":memory:"), people = new HubAuditPeople(db, () => w.clock.now); undo.push(() => db.close());
    people.code("corp/anna"); w.put(); const left = (at: number) => { people.forget(w.until(at).unused); return db.prepare("SELECT COUNT(*) FROM audit_people").pluck().get(); };
    expect(left(START + 95 * DAY)).toBe(1); expect(w.left()).toEqual([1]); expect(left(START + 96 * DAY)).toBe(0); expect(w.left()).toEqual([]);
    // Used around midnight, for an event that isn't stored yet.
    people.code("corp/ben"); w.clock.now += DAY; expect(left(w.clock.now)).toBe(1); expect(left(w.clock.now + DAY)).toBe(0);
  });
  it("a clock that jumped forgets nobody", () => {
    const w = world(); w.keep(); w.put(); w.until(START + 92 * DAY); w.clock.now += 300 * DAY; expect(w.round()).toMatchObject({ held: true, unused: 0 });
  });
});
