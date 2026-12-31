/** M-5866: a page of the audit record: found by codes, noted before it leaves, and only for whoever may read it right now. */
import Database from "better-sqlite3";
import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HubAuditNotices } from "../src/hub/audit/recorder/notices.js";
import { HubAuditPeople } from "../src/hub/audit/recorder/people.js";
import { projectChainRow } from "../src/hub/audit/recorder/projection.js";
import { isRecorderFind, readRecorderAnswer, type AuditEvent, type AuditFilter, type AuditPlace, type RecorderBatch, type RecorderFound } from "../src/hub/audit/recorder/protocol.js";
import { RecorderSession } from "../src/hub/audit/recorder/session.js";
import { HubAuditRecord } from "../src/hub/audit/recorder/store.js";
import { HubAuditRecorderBusy } from "../src/hub/audit/recorder/supervisor.js";
import { AUDIT_SEARCH_LIMITS, createHubAuditSearch } from "../src/hub/audit/search.js";
import { HubProtocolError } from "../src/hub/validation.js";
import { s3bRig } from "./helpers/hub-s3b-rig.js";

const OFF = { read: () => ({ on: false, revision: 1, changedAt: null, deleting: false }), whenTurned: () => () => undefined };
const undo: (() => unknown)[] = [];
afterEach(async () => { for (const step of undo.splice(0).reverse()) await step(); });
const DAY = 86_400_000, T0 = Date.UTC(2027, 0, 1);
const GEN = "00000000-0000-4000-8000-0000000000aa", id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, code = (n: number) => n.toString(16).padStart(32, "0");
const event = (sequence: number, over: Partial<AuditEvent> = {}): AuditEvent => ({ sequence, at: T0 + sequence, class: "admin", action: "grant.created", result: "completed", reason: null, actorKind: "local-host", actor: null,
  targetKind: null, target: null, room: null, fleet: null, operation: null, flow: null, affected: 1, last: null, network: null, ...over });
const filter = (over: Partial<AuditFilter> = {}): AuditFilter => ({ from: T0, to: T0 + 30 * DAY, class: null, action: null, result: null, person: null, target: null, fleet: null, operation: null, ...over });
function record(looksAt?: number) {
  mkdirSync(".artifacts", { recursive: true });
  const home = mkdtempSync(join(process.cwd(), ".artifacts/hub-search-")); undo.push(() => rmSync(home, { recursive: true, force: true }));
  const path = join(home, "record.sqlite"); new Database(path).close(); chmodSync(path, 0o600);
  const store = new HubAuditRecord(path, () => T0, { free: () => Number.MAX_SAFE_INTEGER, ...(looksAt ? { looksAt } : {}) }); undo.push(() => store.close());
  const look = new Database(path); undo.push(() => look.close());
  let n = 0, sequence = 0;
  const put = (rows: Partial<AuditEvent>[], gaps: RecorderBatch["gaps"] = []) => {
    const from = sequence; sequence += rows.length;
    expect(store.accept({ t: "batch", addresses: [], n: ++n, source: "chain", generation: GEN, fresh: from === 0, from, to: sequence, mark: null, whole: null, gaps, events: rows.map((row, i) => event(from + i + 1, row)) }).t).toBe("ack");
  };
  const find = (over: Partial<AuditFilter> = {}, high: number | null = null, after: AuditPlace | null = null): RecorderFound => {
    const ask = { t: "find" as const, n: ++n, filter: filter(over), high, after, addresses: false }; expect(isRecorderFind(ask)).toBe(true);
    const answer = store.find(ask); expect(answer.t).toBe("found"); expect(readRecorderAnswer(answer)).toEqual(answer);
    return answer as RecorderFound;
  };
  /** Every page to the end. */
  const all = (over: Partial<AuditFilter> = {}) => { const ids: number[] = []; let page = find(over), pages = 1; ids.push(...page.rows.map(r => r.id)); while (page.after) { page = find(over, page.high, page.after); pages++; ids.push(...page.rows.map(r => r.id)); } return { ids, pages }; };
  return { store, look, put, find, all };
}

describe("a page of the record", () => {
  it("newest first by when it was, 50 at a time, each event once, also when many were at the same moment", () => {
    const r = record(); r.put(Array.from({ length: 120 }, (_, i) => ({ at: T0 + (i < 110 ? 5 : i) })));
    const { ids, pages } = r.all();
    expect(pages).toBe(3); expect(new Set(ids).size).toBe(120); expect(ids.slice(0, 11)).toEqual([120, 119, 118, 117, 116, 115, 114, 113, 112, 111, 110]);
  });
  it("later events don't move the pages of a question already asked", () => {
    const r = record(); r.put(Array.from({ length: 60 }, () => ({}))); const first = r.find();
    r.put([{ at: T0 + 3 }, { at: T0 + 999 }]);
    const second = r.find({}, first.high, first.after);
    expect([...first.rows, ...second.rows].map(e => e.id)).toEqual(Array.from({ length: 60 }, (_, i) => 60 - i)); expect(second.after).toBeNull();
  });
  it("by each filter, and by several at once", () => {
    const r = record();
    r.put([{ class: "access", action: "session.created", actorKind: "person", actor: code(1) }, { targetKind: "person", target: code(1), result: "denied" }, { actorKind: "person", actor: code(1), targetKind: "person", target: code(1) },
      { targetKind: "agent", target: id(9), fleet: id(7), operation: code(5) }, { actorKind: "member", actor: id(7) }, { at: T0 + 20 * DAY, operation: code(5) }]);
    const ids = (over: Partial<AuditFilter>) => r.find(over).rows.map(e => e.id);
    expect(ids({ person: code(1) })).toEqual([3, 2, 1]); expect(ids({ person: code(1), class: "access" })).toEqual([1]); expect(ids({ person: code(1), result: "denied" })).toEqual([2]);
    expect(ids({ action: "session.created" })).toEqual([1]); expect(ids({ target: id(9) })).toEqual([4]); expect(ids({ fleet: id(7) })).toEqual([5, 4]);
    expect(ids({ operation: code(5) })).toEqual([6, 4]); expect(ids({ operation: code(5), to: T0 + DAY })).toEqual([4]); expect(ids({ person: code(2) })).toEqual([]);
  });
  it("looks at so many events at once and says where to go on, so a rare one is still found", () => {
    const r = record(10); r.put(Array.from({ length: 35 }, (_, i) => i === 2 ? { action: "role.changed" } : {}));
    const first = r.find({ action: "role.changed" }); expect(first).toMatchObject({ rows: [], after: { id: 26 } });
    expect(r.all({ action: "role.changed" })).toEqual({ ids: [3], pages: 4 });
    const p = record(4); p.put(Array.from({ length: 12 }, (_, i) => i % 2 ? { actorKind: "person", actor: code(1) } : { targetKind: "person", target: code(1) }));
    expect(p.all({ person: code(1) }).ids).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
  });
  it("uses an index for each way of asking", () => {
    const r = record(), plan = (where: string) => (r.look.prepare(`EXPLAIN QUERY PLAN SELECT at, id FROM audit_events WHERE ${where} at BETWEEN 1 AND 2 ORDER BY at DESC, id DESC LIMIT 5`).all() as { detail: string }[]).map(x => x.detail).join("; ");
    for (const [where, index] of [["", "audit_events_at"], ["actor='a' AND", "audit_events_actor"], ["target='a' AND", "audit_events_target"], ["operation='a' AND", "audit_events_operation"]] as const) {
      expect(plan(where)).toContain(`${index} `); expect(plan(where)).not.toContain("TEMP B-TREE");
    }
  });
  it("tells what is missing in the stretch asked about, apart from what it found", () => {
    const r = record(); r.put([{ at: T0 + DAY }], [{ reason: "restored", first: 1, last: 1, missing: 4 }]);
    expect(r.find()).toMatchObject({ gaps: [{ reason: "restored", missing: 4 }], since: T0, moreGaps: false });
    expect(r.find({ from: T0 - 9 * DAY, to: T0 - 8 * DAY })).toMatchObject({ rows: [], gaps: [{ reason: "restored", from: null }] });   // from when on, nobody knows
    expect(r.find({ from: T0 + 2 * DAY })).toMatchObject({ rows: [], gaps: [] });   // nothing happened, and nothing is missing
  });
});

describe("what the recorder takes for a question", () => {
  const ask = (over: Record<string, unknown> = {}, f: Record<string, unknown> = {}) => ({ t: "find", n: 1, filter: { ...filter(), ...f }, high: null, after: null, addresses: false, ...over });
  it("a closed shape, at most 31 days, and no text", () => {
    expect(isRecorderFind(ask())).toBe(true);
    for (const bad of [ask({ extra: 1 }), ask({ high: -1 }), ask({ after: { at: 1 } }), ask({}, { to: T0 + 32 * DAY }), ask({}, { to: T0 - 1 }), ask({}, { person: "corp/anna" }), ask({}, { action: "x' OR 1=1" }), ask({}, { target: "%" }), ask({}, { class: "all" }), ask({}, { text: "a" })])
      expect(isRecorderFind(bad), JSON.stringify(bad)).toBe(false);
    const s = new RecorderSession(() => T0); expect(s.handle(ask())).toBeNull(); s.close();   // before it is opened
  });
  it("an answer with anything else in it is no answer", () => {
    const r = record(); r.put([{}]); const good = r.find();
    for (const bad of [{ ...good, extra: 1 }, { ...good, rows: [{ ...good.rows[0], text: "x" }] }, { ...good, rows: [{ ...good.rows[0], id: 0 }] }, { ...good, rows: [event(1)] }, { ...good, rows: Array(51).fill(good.rows[0]) }, { ...good, gaps: [{ reason: "because" }] }])
      expect(readRecorderAnswer(bad)).toBeNull();
  });
});

const anna = { realm: "corp", objectId: id(1) }, bob = { realm: "corp", objectId: id(2) };
function service() {
  const r = record(), people = new HubAuditPeople(new Database(":memory:")); undo.push(() => people.close());
  const w = { now: T0, may: true, session: "s1", person: anna, order: [] as string[], notes: [] as unknown[][], finding: null as null | (() => void), busy: false, noteFails: false, waiting: {} as Record<string, { rows: number; oldestAt: number | null }>, running: true };
  let n = 0;
  const search = createHubAuditSearch({
    now: () => w.now, name: person => person === `corp/${id(1)}` ? "Anna" : null,
    recorder: { people: { personOf: c => people.personOf(c), codeOf: p => { w.order.push("codeOf"); return people.codeOf(p); } }, addresses: OFF as never, status: () => ({ running: w.running, problem: null, recordedAt: 7, waiting: w.waiting, leftOut: [], dropped: {}, since: null, cleaningHeld: false, daysLeft: null, tight: [] }) as never,
      find: async (f, high, after) => { w.order.push("find"); w.finding?.(); if (w.busy) throw new HubAuditRecorderBusy(); return r.store.find({ t: "find", n: ++n, filter: f, high, after, addresses: false }) as RecorderFound; } },
    administrator: async () => { throw new HubProtocolError("denied"); },
    require: async () => { if (!w.may) throw new HubProtocolError("denied"); return { actor: { kind: "directory", person: w.person, sessionId: w.session }, assertCurrent: () => { if (!w.may) throw new HubProtocolError("revoked"); } }; },
    note: (_ctx, person, result, filters) => { if (w.noteFails) throw new HubProtocolError("unavailable"); w.order.push("note"); w.notes.push([person.objectId, result, filters]); },
  });
  const ctx = { requestId: "r", current: async () => ({ kind: "directory", person: w.person, sessionId: w.session }) } as never;
  return { ...r, w, people, ask: (body: unknown) => search.search(ctx, body), stretch: { from: T0, to: T0 + DAY } };
}

describe("who reads", () => {
  it("is noted before anything is looked up, by which kinds of filter and never what for", async () => {
    const s = service(); s.put([{}]);
    await s.ask({ ...s.stretch, person: `corp/${id(2)}`, action: "grant.created" }); await s.ask(s.stretch);
    expect(s.w.order).toEqual(["note", "codeOf", "find", "note", "find"]); expect(s.w.notes).toEqual([[id(1), "allowed", "action-person"], [id(1), "allowed", "all"]]);
    s.w.noteFails = true; s.w.order = []; for (const body of [s.stretch, { ...s.stretch, person: `corp/${id(1)}` }]) await expect(s.ask(body)).rejects.toMatchObject({ code: "unavailable" }); expect(s.w.order).toEqual([]);
  });
  it("without the right: refused, and noted once a minute", async () => {
    const s = service(); s.w.may = false;
    for (let i = 0; i < 5; i++) await expect(s.ask(s.stretch)).rejects.toMatchObject({ code: "denied" });
    expect(s.w.notes).toEqual([[id(1), "denied", "all"]]); s.w.now += 59_999; await expect(s.ask(s.stretch)).rejects.toThrow(); expect(s.w.notes).toHaveLength(1);
    // Also when nobody with the right has asked in between.
    s.w.now += 1; for (let i = 0; i < 2; i++) await expect(s.ask(s.stretch)).rejects.toMatchObject({ code: "denied" }); expect(s.w.notes).toHaveLength(2); s.w.now += 60_000;
    s.w.may = true; await s.ask(s.stretch); s.w.may = false; await expect(s.ask(s.stretch)).rejects.toThrow(); expect(s.w.notes.filter(note => note[1] === "denied")).toHaveLength(3);
  });
  it("gets nothing when the right goes while the record is looking", async () => {
    const s = service(); s.put([{}]); s.w.finding = () => { s.w.may = false; };
    await expect(s.ask(s.stretch)).rejects.toMatchObject({ code: "revoked" });
  });
  it("sees names the Hub still knows, and that some are no longer known", async () => {
    const s = service(); s.put([{ actorKind: "person", actor: s.people.code(`corp/${id(1)}`), targetKind: "person", target: s.people.code(`corp/${id(2)}`) }, { actorKind: "person", actor: code(99) }]);
    const { rows } = await s.ask(s.stretch);
    expect(rows.map(row => [row.by, row.about])).toEqual([[{ person: null, name: null }, null], [{ person: `corp/${id(1)}`, name: "Anna" }, { person: `corp/${id(2)}`, name: null }]]);
    expect((await s.ask({ ...s.stretch, person: `corp/${id(1)}` })).rows).toHaveLength(1); expect((await s.ask({ ...s.stretch, person: "corp/nobody" })).rows).toEqual([]);
    expect(s.people.codeOf("corp/nobody")).toBeNull();   // asking about somebody gives them no code
  });
  it("asks for at most 31 days and 30 times a minute, and is told when the recorder can't answer", async () => {
    const s = service();
    for (const bad of [{}, { from: T0, to: T0 - 1 }, { from: T0, to: T0 + 32 * DAY }, { ...s.stretch, text: "x" }, { ...s.stretch, cursor: code(1) }]) await expect(s.ask(bad)).rejects.toMatchObject({ code: "invalid" });
    s.w.busy = true; await expect(s.ask(s.stretch)).rejects.toMatchObject({ code: "unavailable" }); s.w.busy = false;
    for (let i = 1; i < AUDIT_SEARCH_LIMITS.aMinute; i++) await s.ask(s.stretch);
    await expect(s.ask(s.stretch)).rejects.toMatchObject({ code: "backpressure" }); s.w.now += 60_000; await s.ask(s.stretch);
  });
});

describe("the next page", () => {
  it("is for the same person in the same sign-in, for ten minutes, and is noted too", async () => {
    const s = service(); s.put(Array.from({ length: 70 }, () => ({})));
    const { cursor, rows } = await s.ask({ ...s.stretch, class: "admin" }); expect(rows).toHaveLength(50); expect(cursor).toMatch(/^[0-9a-f]{32}$/);
    s.w.person = bob; await expect(s.ask({ cursor })).rejects.toMatchObject({ code: "expired" });
    s.w.person = anna; s.w.session = "s2"; await expect(s.ask({ cursor })).rejects.toMatchObject({ code: "expired" });
    s.w.session = "s1"; const next = await s.ask({ cursor }); expect(next.rows).toHaveLength(20); expect(next.cursor).toBeNull();
    expect(s.w.notes).toEqual([[id(1), "allowed", "class"], [id(1), "allowed", "class"]]);
    s.w.may = false; await expect(s.ask({ cursor })).rejects.toMatchObject({ code: "denied" }); s.w.may = true;
    s.w.now += AUDIT_SEARCH_LIMITS.cursorMs; await expect(s.ask({ cursor })).rejects.toMatchObject({ code: "expired" });
  });
  it("says how far the record was at the first page: what arrives in between isn't in the list", async () => {
    const s = service(); s.put(Array.from({ length: 120 }, () => ({})));
    s.w.waiting = { pending: { rows: 3, oldestAt: T0 + 5_000 } }; s.w.now = T0 + 60_000;
    // The last three arrive while the first page is looked up.
    s.w.finding = () => { s.w.finding = null; s.w.waiting = {}; s.w.now += 1_000; };
    const one = await s.ask(s.stretch); expect(one.coverage).toMatchObject({ completeUntil: T0 + 5_000, waiting: 3 });
    s.w.now += 60_000; s.put([{}, {}, {}]);
    const two = await s.ask({ cursor: one.cursor }), three = await s.ask({ cursor: two.cursor });
    for (const page of [two, three]) expect(page.coverage).toMatchObject({ completeUntil: T0 + 5_000, waiting: 3 });
    expect([...one.rows, ...two.rows, ...three.rows]).toHaveLength(120);
    // A new question sees them, and says so.
    const again = await s.ask(s.stretch); expect(again.coverage).toMatchObject({ completeUntil: s.w.now, waiting: 0 }); expect(again.rows[0]!.id).toBeGreaterThan(one.rows[0]!.id);
  });
  it("of the oldest question goes when somebody keeps more than five", async () => {
    const s = service(); s.put(Array.from({ length: 60 }, () => ({})));
    const cursors: string[] = []; for (let i = 0; i < 6; i++) cursors.push((await s.ask(s.stretch)).cursor!);
    await expect(s.ask({ cursor: cursors[0] })).rejects.toMatchObject({ code: "expired" }); expect((await s.ask({ cursor: cursors[1] })).rows).toHaveLength(10);
  });
});

it("a reading is in the record with the kinds of filter, and nothing else can stand there", () => {
  const row = (reason_code: string) => ({ sequence: 1, id: id(3), at: T0, request_id: "-", actor: JSON.stringify({ kind: "local-host" }), action: "audit.search", result: "allowed", message_id: null, room_id: null, fleet_id: null, exposure_id: null, owner_at_event: null, grant_id: null, reason_code });
  const codes = { person: () => code(1), of: () => code(2) };
  expect(projectChainRow(row("action-person"), codes, () => {}).reason).toBe("action-person"); expect(projectChainRow(row("all"), codes, () => {}).reason).toBe("all");
  for (const text of ["anna", "person-anna", "person:corp/anna"]) { const drop = vi.fn(); expect(projectChainRow(row(text), codes, drop).reason).toBeNull(); expect(drop).toHaveBeenCalledWith("reason"); }
});

describe("over the web", () => {
  const PATH = "/hub/v1/audit/record";
  async function web(on = true, updated = false) {
    const s = service(), notices = new HubAuditNotices(new Database(":memory:"), () => T0, updated), recorder = { people: s.people, addresses: OFF, notices, status: () => ({ running: true, problem: null, recordedAt: 7, waiting: {}, leftOut: [], dropped: {}, since: T0, cleaningHeld: false, daysLeft: null, tight: [] }),
      find: async (f: AuditFilter, high: number | null, after: AuditPlace | null) => s.store.find({ t: "find", n: 1, filter: f, high, after, addresses: false }) };
    const r = await s3bRig({}); undo.push(() => r.close());
    if (on) { r.httpDeps.auditRecord = { recorder } as never; await r.restartHttp(); }
    r.addPerson("member", "Member");
    return { ...s, r, notices, admin: await r.signIn("admin"), member: await r.signIn("member") };
  }
  it("answers whoever may view the audit log and nobody else, and notes both", async () => {
    const w = await web(); w.put([{}]);
    const found = await w.r.call(w.admin, "POST", `${PATH}/search`, w.stretch); expect(found.status).toBe(200); expect(found.json.rows).toHaveLength(1);
    expect((await w.r.call(w.member, "POST", `${PATH}/search`, w.stretch)).status).toBe(403); expect((await w.r.call(null, "POST", `${PATH}/search`, w.stretch)).status).toBe(401);
    expect(w.r.audits.filter((x: any) => x.action === "audit.search").map((x: any) => [x.result, x.reasonCode])).toEqual([["allowed", "all"], ["denied", "all"]]);
    expect((await w.r.call(w.admin, "GET", PATH)).json).toMatchObject({ on: true, coverage: { running: true, since: T0 } }); expect((await w.r.call(w.member, "GET", PATH)).status).toBe(403);
  });
  it("tells each administrator how long events stay, until that one puts it away", async () => {
    const w = await web(); w.notices.setting(30);
    const list = async () => (await w.r.call(w.admin, "GET", `${PATH}/notices`)).json.notices as { id: number }[], [notice] = await list();
    expect(notice).toMatchObject({ kind: "longer", before: 30, days: 90 });
    for (const [who, status] of [[w.member, 403], [null, 401]] as const) { expect((await w.r.call(who, "GET", `${PATH}/notices`)).status).toBe(status); expect((await w.r.call(who, "POST", `${PATH}/notices/${notice!.id}/seen`, {})).status).toBe(status); }
    expect(await list()).toHaveLength(1); expect((await w.r.call(w.admin, "POST", `${PATH}/notices/${notice!.id}/seen`, {})).status).toBe(200); expect(await list()).toEqual([]);
  });
  it("tells each administrator once that the Hub has a record now, and nobody else", async () => {
    const w = await web(true, true); w.notices.setting(200);
    const told = async () => (await w.r.call(w.admin, "GET", `${PATH}/notices`)).json, first = await told();
    expect(first).toEqual({ notices: [], started: { id: expect.any(Number) } });
    for (const [who, status] of [[w.member, 403], [null, 401]] as const) { const r = await w.r.call(who, "GET", `${PATH}/notices`); expect(r.status).toBe(status); expect(JSON.stringify(r.json)).not.toContain("started"); }
    expect((await w.r.call(w.admin, "POST", `${PATH}/notices/${first.started.id}/seen`, {})).status).toBe(200); expect(await told()).toEqual({ notices: [] });
  });
  it("takes no filter in the address, and only the methods it knows", async () => {
    const w = await web();
    expect((await w.r.call(w.admin, "POST", `${PATH}/search?person=corp/anna`, w.stretch)).status).toBe(400); expect((await w.r.call(w.admin, "GET", `${PATH}/search`)).status).toBe(405); expect((await w.r.call(w.admin, "GET", `${PATH}?x=1`)).status).toBe(400);
  });
  it("says when the recorder is off", async () => {
    const w = await web(false);
    expect((await w.r.call(w.admin, "GET", PATH)).json).toEqual({ on: false, coverage: null, export: false }); expect((await w.r.call(w.admin, "POST", `${PATH}/search`, w.stretch)).status).toBe(503);
    expect((await w.r.call(w.admin, "GET", `${PATH}/notices`)).json).toEqual({ notices: [] });
    // But only to whoever may read the record.
    for (const what of ["search", "export"]) for (const [who, status] of [[w.member, 403], [null, 401]] as const) expect((await w.r.call(who, "POST", `${PATH}/${what}`, w.stretch)).status).toBe(status);
  });
});
