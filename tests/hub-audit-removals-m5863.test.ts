/**
 * M-5863: a failed audit record alone never blocks taking access away; giving it still fails closed. The audit fails for
 * real here: a trigger in the Hub's own database refuses the record's row.
 */
import Database from "better-sqlite3";
import { randomBytes, randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyHubMigrations, createHubUnitOfWork } from "../src/hub/db.js";
import { createHubAudit, HUB_AUDIT_MIGRATION } from "../src/hub/audit/index.js";
import { HUB_AUDIT_PENDING_MIGRATION } from "../src/hub/audit/pending.js";
import { auditHubRemoval, HUB_REMOVAL_ACTIONS, isHubRemoval, noteHubAuditGap, onHubAuditGap, settleHubAuditGaps, unsavedHubAuditGaps } from "../src/hub/audit/removals.js";
import type { HubAuditRecord } from "../src/hub/types.js";

const open: Database.Database[] = [];
const soon = () => new Promise(done => setImmediate(done));
afterEach(() => { for (const db of open.splice(0)) db.close(); });
function hub() {
  const db = new Database(":memory:"); open.push(db);
  applyHubMigrations(db, [HUB_AUDIT_MIGRATION, HUB_AUDIT_PENDING_MIGRATION]);
  db.exec("CREATE TABLE access(id TEXT PRIMARY KEY, state TEXT NOT NULL); INSERT INTO access VALUES('a','active'),('b','active')");
  const uow = createHubUnitOfWork(db), audit = createHubAudit({ db, contentKey: randomBytes(32) });
  const record = (action: string, at = 10): HubAuditRecord => ({ id: randomUUID(), sequence: 0, at, requestId: "r-1", actor: { kind: "local-host" }, action, result: "completed", policyVersion: 0 });
  /** Take access away as the Hub does: the change, then its record, in one transaction. */
  const remove = (id: string, action = "device.removed", at = 10) => uow.atomic(tx => {
    db.prepare("UPDATE access SET state='ended' WHERE id=?").run(id);
    const r = record(action, at);
    auditHubRemoval(db, r, () => audit.append(tx, r));
  });
  const refuse = (table: string, how: "ABORT" | "ROLLBACK" = "ABORT") => db.exec(`CREATE TRIGGER no_${table} BEFORE INSERT ON ${table} BEGIN SELECT RAISE(${how}, 'refused'); END`);
  const allow = (table: string) => db.exec(`DROP TRIGGER no_${table}`);
  return { db, uow, audit, record, remove, refuse, allow, state: (id: string) => db.prepare("SELECT state FROM access WHERE id=?").pluck().get(id),
    gaps: () => db.prepare("SELECT * FROM hub_audit_gaps ORDER BY action").all(), actions: () => db.prepare("SELECT action FROM hub_audit ORDER BY sequence").pluck().all() };
}

describe("taking access away while its record can't be written", () => {
  it("goes through, and the missing record is a gap: one row per action, first, last and count", () => {
    const h = hub(), log = vi.fn(); onHubAuditGap(h.db, log);
    h.refuse("hub_audit");
    h.remove("a", "device.removed", 20); h.remove("b", "device.removed", 30); h.remove("b", "grant.revoked", 40);
    expect([h.state("a"), h.state("b")]).toEqual(["ended", "ended"]);
    expect(h.actions()).toEqual([]);
    expect(h.gaps()).toEqual([{ action: "device.removed", first_at: 20, last_at: 30, missing: 2 }, { action: "grant.revoked", first_at: 40, last_at: 40, missing: 1 }]);
    expect(log.mock.calls).toEqual([["device.removed", "r-1"], ["device.removed", "r-1"], ["grant.revoked", "r-1"]]);
  });
  it("writes the record as before when it can, and no gap", () => {
    const h = hub(); h.remove("a");
    expect([h.state("a"), h.actions(), h.gaps()]).toEqual(["ended", ["device.removed"], []]);
  });
  it("leaves the chain of records whole: the next one follows the last that was written", () => {
    const h = hub();
    h.remove("a"); h.refuse("hub_audit"); h.remove("b"); h.allow("hub_audit"); h.remove("b", "grant.revoked");
    expect(h.actions()).toEqual(["device.removed", "grant.revoked", "audit.gap"]);
    expect(h.audit.verifyChain()).toEqual({ ok: true, checked: 3 });
  });
  it("also when the gap can't be stored: it waits in memory, and is stored once that is possible", async () => {
    const h = hub();
    h.refuse("hub_audit"); h.refuse("hub_audit_gaps");
    h.remove("a", "device.removed", 20); h.remove("b", "device.removed", 30);
    await soon();
    expect([h.state("a"), h.state("b"), h.gaps()]).toEqual(["ended", "ended", []]);
    expect([...unsavedHubAuditGaps(h.db)]).toEqual([["device.removed", { first: 20, last: 30, missing: 2 }]]);
    h.allow("hub_audit_gaps"); settleHubAuditGaps(h.db);
    expect(h.gaps()).toEqual([{ action: "device.removed", first_at: 20, last_at: 30, missing: 2 }]);
    expect(unsavedHubAuditGaps(h.db).size).toBe(0);
  });
  it("a gap from memory survives the rollback of a change that comes after it", async () => {
    const h = hub();
    h.refuse("hub_audit"); h.refuse("hub_audit_gaps"); h.remove("a", "device.removed", 20); h.allow("hub_audit"); h.allow("hub_audit_gaps");
    expect(() => h.uow.atomic(() => { h.remove("b", "grant.revoked", 30); settleHubAuditGaps(h.db); throw new Error("undone"); })).toThrow("undone");
    expect(unsavedHubAuditGaps(h.db).size).toBe(1);
    await soon();
    expect([h.gaps(), unsavedHubAuditGaps(h.db).size]).toEqual([[{ action: "device.removed", first_at: 20, last_at: 20, missing: 1 }], 0]);
  });
  it("an audit that answers later counts as a failed one", async () => {
    const h = hub();
    h.uow.atomic(() => auditHubRemoval(h.db, h.record("device.removed"), () => Promise.reject(new Error("later"))));
    expect(h.gaps()).toHaveLength(1);
  });
});

describe("the chain says that a record is missing", () => {
  const reports = (h: ReturnType<typeof hub>) => h.db.prepare("SELECT at, actor, result, reason_code FROM hub_audit WHERE action='audit.gap' ORDER BY sequence").all();
  it("with the next record that can be written: one per action, how many, from when to when, and only once", () => {
    const h = hub(); h.refuse("hub_audit");
    h.remove("a", "device.removed", 20); h.remove("b", "device.removed", 30); h.remove("b", "grant.revoked", 40);
    h.allow("hub_audit"); h.remove("a", "session.signed-out", 50); h.remove("a", "session.signed-out", 60);
    const line = { at: 50, actor: '{"kind":"local-host"}', result: "held" };
    expect(reports(h)).toEqual([{ ...line, reason_code: "device.removed:2:20:30" }, { ...line, reason_code: "grant.revoked:1:40:40" }]);
    expect([h.gaps(), h.audit.verifyChain()]).toEqual([[], { ok: true, checked: 4 }]);
  });
  it("the look for gaps prepares nothing per record, and starts by itself when the table comes after the audit", () => {
    const h = hub(), prepare = vi.spyOn(h.db, "prepare");
    h.uow.atomic(tx => { for (let at = 1; at <= 5; at++) h.audit.append(tx, h.record("session.signed-in", at)); });
    expect(prepare).not.toHaveBeenCalled(); prepare.mockRestore();
    const db = new Database(":memory:"); open.push(db); applyHubMigrations(db, [HUB_AUDIT_MIGRATION]);
    const uow = createHubUnitOfWork(db), audit = createHubAudit({ db, contentKey: randomBytes(32) }), signIn = (at: number) => uow.atomic(tx => audit.append(tx, h.record("session.signed-in", at)));
    signIn(1); applyHubMigrations(db, [HUB_AUDIT_MIGRATION, HUB_AUDIT_PENDING_MIGRATION]);
    uow.atomic(() => noteHubAuditGap(db, "device.removed", 2)); signIn(3);
    expect(db.prepare("SELECT reason_code FROM hub_audit WHERE action='audit.gap'").pluck().all()).toEqual(["device.removed:1:2:2"]);
  });
  it("any record brings it, not only a removal's, and a rollback leaves the gap for the next one", () => {
    const h = hub(); h.refuse("hub_audit"); h.remove("a", "device.removed", 20); h.allow("hub_audit");
    const signIn = () => h.uow.atomic(tx => h.audit.append(tx, h.record("session.signed-in", 30)));
    expect(() => h.uow.atomic(() => { signIn(); throw new Error("undone"); })).toThrow("undone");
    expect([reports(h), h.gaps().length]).toEqual([[], 1]);
    signIn();
    expect([h.actions(), h.gaps()]).toEqual([["session.signed-in", "audit.gap"], []]);
  });
  it("a report that fails doesn't undo the record that brought it, and stays a gap", () => {
    const h = hub(); h.refuse("hub_audit"); h.remove("a", "device.removed", 20); h.allow("hub_audit");
    h.db.exec("CREATE TRIGGER no_report BEFORE INSERT ON hub_audit WHEN NEW.action='audit.gap' BEGIN SELECT RAISE(ABORT, 'refused'); END");
    h.uow.atomic(tx => h.audit.append(tx, h.record("session.signed-in", 30)));
    expect([h.actions(), h.gaps().length, h.audit.verifyChain()]).toEqual([["session.signed-in"], 1, { ok: true, checked: 1 }]);
  });
  it("events that found no room are reported at most once an hour", () => {
    const h = hub(), hour = 3_600_000, next = (at: number) => h.uow.atomic(tx => h.audit.append(tx, h.record("session.signed-in", at)));
    const full = (at: number) => h.uow.atomic(() => noteHubAuditGap(h.db, "session.expired", at));
    full(100); next(200); full(300); next(100 + hour - 1); expect(reports(h)).toEqual([]);
    next(100 + hour); full(100 + hour); next(200 + hour);
    expect(reports(h).map((x: any) => x.reason_code)).toEqual(["session.expired:2:100:300"]);
  });
  it("a database without the table writes its records as before", () => {
    const db = new Database(":memory:"); open.push(db); applyHubMigrations(db, [HUB_AUDIT_MIGRATION]);
    const uow = createHubUnitOfWork(db), audit = createHubAudit({ db, contentKey: randomBytes(32) });
    uow.atomic(tx => audit.append(tx, { id: randomUUID(), sequence: 0, at: 1, requestId: "r", actor: { kind: "local-host" }, action: "session.signed-in", result: "completed", policyVersion: 0 }));
    expect(audit.verifyChain()).toEqual({ ok: true, checked: 1 });
  });
});

describe("what it doesn't hide", () => {
  it("a failure of the removal itself still undoes everything, the gap too", () => {
    const h = hub(); h.refuse("hub_audit");
    expect(() => h.uow.atomic(() => { h.remove("a"); throw new Error("the removal failed"); })).toThrow("the removal failed");
    expect([h.state("a"), h.gaps()]).toEqual(["active", []]);
  });
  it("when SQLite undoes the whole transaction, the removal reports it", () => {
    const h = hub(); h.refuse("hub_audit", "ROLLBACK");
    expect(() => h.remove("a")).toThrow("refused");
    expect([h.state("a"), h.gaps()]).toEqual(["active", []]);
  });
  it("a log that throws doesn't undo the removal", () => {
    const h = hub(); onHubAuditGap(h.db, () => { throw new Error("no log"); }); h.refuse("hub_audit");
    h.remove("a");
    expect(h.state("a")).toBe("ended");
  });
});

describe("which records may be missing", () => {
  const is = (action: string, reasonCode?: string, over: Partial<HubAuditRecord> = {}) => isHubRemoval({ action, result: "completed", ...(reasonCode ? { reasonCode } : {}), ...over });
  it("the listed actions, as they are", () => {
    expect([...HUB_REMOVAL_ACTIONS].sort()).toEqual(["device.removed", "enrolment-code.revoked", "exposure.frozen", "exposure.paused", "exposure.sharing-authorization-changed", "exposure.withdrawn",
      "grant.revoked", "mcp.disconnected", "mcp.ended", "member.left", "member.owner-revoked", "member.revoked", "pairing.owner-cancelled", "pairing.permission-removed", "pairing.quick-stopped",
      "person.directory-checked", "person.eligibility-changed", "personal.disconnect", "preview-share.stopped", "session.signed-out"]);
  });
  it.each(["grant.created", "grant.extended", "exposure.resumed", "device.registered", "session.signed-in", "member.connected", "pairing.approved", "enrolment-code.created", "mcp.connected",
    "preview-share.created", "role.assigned", "role.unassigned", "role.changed", "retention.changed", "audit.read", "constructor", "toString"])("never %s", action => {
    expect(is(action)).toBe(false);
  });
  it("one name for both directions: only the direction that takes away", () => {
    expect([is("person.eligibility-changed", "active-to-disabled:p"), is("person.eligibility-changed", "disabled-to-active:p"), is("person.eligibility-changed")]).toEqual([true, false, false]);
    expect([is("person.directory-checked", "not-eligible:p"), is("person.directory-checked", "eligible:p")]).toEqual([true, false]);
    expect([is("exposure.sharing-authorization-changed", "paused"), is("exposure.sharing-authorization-changed", "resumed"), is("exposure.sharing-authorization-changed")]).toEqual([true, false, false]);
  });
  it("a refused attempt is no removal, and neither is a record that carries content", () => {
    for (const result of ["denied", "held"] as const) expect(is("pairing.owner-cancelled", undefined, { result })).toBe(false);
    for (const result of ["allowed", "completed"] as const) expect(is("member.revoked", undefined, { result })).toBe(true);
    expect(is("device.removed", undefined, { contentRef: "x" })).toBe(false);
  });
});
