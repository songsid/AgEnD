/** M-5863: the Hub's security events that wait for the recorder: closed lists, the change's own transaction, once per change. */
import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { applyHubMigrations, createHubUnitOfWork, hubTxDatabase } from "../src/hub/db.js";
import { appendHubPendingEvent, HUB_AUDIT_PENDING_MIGRATION, HUB_PENDING_CHANNELS, HUB_PENDING_EVENTS, HUB_PENDING_LIMITS, purgeHubPendingEvents, recordHubEnding, type HubPendingEvent } from "../src/hub/audit/pending.js";

const open: Database.Database[] = [];
afterEach(() => { for (const db of open.splice(0)) db.close(); });
function hub() {
  const db = new Database(":memory:"); open.push(db);
  applyHubMigrations(db, [HUB_AUDIT_PENDING_MIGRATION]);
  const uow = createHubUnitOfWork(db);
  const add = (event: HubPendingEvent) => uow.atomic(tx => appendHubPendingEvent(hubTxDatabase(tx), event));
  const rows = () => db.prepare("SELECT * FROM hub_audit_pending ORDER BY sequence").all() as Record<string, unknown>[];
  return { db, uow, add, rows };
}
const person = { realm: "corp", objectId: "00000001-0000-4000-8000-000000000000" };
const ended = (over: Partial<HubPendingEvent<"session.expired">> = {}): HubPendingEvent =>
  ({ action: "session.expired", reason: "idle-limit", channel: "schedule", actor: { kind: "system" }, at: 1_000, targetPerson: person, ...over });

describe("an event that waits for the recorder", () => {
  it("is stored with the listed fields only, under an id of its own", () => {
    const h = hub(), targetId = randomUUID();
    expect(h.add({ action: "device.ended", reason: "address-removed", channel: "host", actor: { kind: "local-host" }, at: 1_000, targetId, targetPerson: person })).toBe(true);
    const [row] = h.rows();
    expect(row).toEqual({ sequence: 1, id: expect.stringMatching(/^[0-9a-f-]{36}$/), at: 1_000, action: "device.ended", reason: "address-removed", channel: "host",
      actor_kind: "local-host", actor_id: null, target_kind: "device", target_id: targetId, target_person: "corp/00000001-0000-4000-8000-000000000000", affected: 1, once_key: null });
    expect(row!.id).not.toBe(targetId);
  });
  it("goes with its change: a rollback leaves none, and outside a transaction it is refused", () => {
    const h = hub();
    expect(() => h.uow.atomic(tx => { appendHubPendingEvent(hubTxDatabase(tx), ended()); throw new Error("the change failed"); })).toThrow("the change failed");
    expect(h.rows()).toEqual([]);
    expect(() => appendHubPendingEvent(h.db, ended())).toThrow("only inside a transaction");
  });
  it("is stored once per change, also when the change is replayed; another reason of the same change is its own event", () => {
    const h = hub(), once = randomUUID(), change = (reason: "server" | "password"): HubPendingEvent =>
      ({ action: "settings.email-changed", reason, channel: "web", actor: { kind: "person", person }, at: 5, once });
    expect([h.add(change("server")), h.add(change("server")), h.add(change("password"))]).toEqual([true, false, true]);
    expect(h.rows().map(r => r.reason)).toEqual(["server", "password"]);
  });
  it("keeps every step when a state changes more than once", () => {
    const h = hub(), change = (reason: "turned-on" | "turned-off"): HubPendingEvent => ({ action: "settings.email-changed", reason, channel: "web", actor: { kind: "person", person }, at: 5, once: randomUUID() });
    for (const r of ["turned-on", "turned-off", "turned-on"] as const) h.add(change(r));
    expect(h.rows().map(r => r.reason)).toEqual(["turned-on", "turned-off", "turned-on"]);
  });
});

describe("what never gets in", () => {
  const SECRET = "SECRET-typed-by-a-visitor";
  it.each([
    ["an action that isn't listed", { action: SECRET }], ["a name of Object's own", { action: "constructor" }], ["a reason that isn't listed", { reason: SECRET }],
    ["a reason of another action", { reason: "turned-on" }], ["a channel that isn't listed", { channel: SECRET }], ["an actor kind that isn't listed", { actor: { kind: SECRET } }],
    ["a target that is no id", { targetId: SECRET }], ["a change key that is no id", { once: SECRET }], ["a count of zero", { count: 0 }], ["no time", { at: Number.NaN }],
  ])("%s is refused, and the error doesn't repeat it", (_what, over) => {
    const h = hub();
    let said = "";
    try { h.add({ ...ended(), ...over } as never); } catch (error) { said = String(error); }
    expect(said).toMatch(/Hub audit: invalid /);
    expect(said).not.toContain(SECRET);
    expect(h.rows()).toEqual([]);
  });
  it("a name that nobody verified: 'unknown' carries none, whatever comes with it", () => {
    const h = hub();
    h.add(ended({ targetPerson: undefined, actor: { kind: "unknown", person, name: SECRET } as never }));
    expect(h.rows()[0]).toMatchObject({ actor_kind: "unknown", actor_id: null });
    expect(JSON.stringify(h.rows())).not.toContain(SECRET);
    expect(JSON.stringify(h.rows())).not.toContain(person.objectId);
  });
  it("a settings event has no target", () => {
    const h = hub();
    const change = { action: "settings.email-changed", reason: "server", channel: "web", actor: { kind: "person", person }, at: 1 } as const;
    expect(() => h.add({ ...change, targetId: randomUUID() })).toThrow("invalid target");
    expect(() => h.add({ ...change, targetPerson: person })).toThrow("invalid target");
    expect(() => h.add(ended({ targetId: randomUUID() })), "a session's id").toThrow("invalid target");
  });
});

describe("the room for waiting events", () => {
  const setting: HubPendingEvent = { action: "settings.email-changed", reason: "server", channel: "web", actor: { kind: "person", person }, at: 7 };
  const fill = (h: ReturnType<typeof hub>, action: string, n: number, at = 1) => h.db.prepare(`WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM c WHERE i<?)
    INSERT INTO hub_audit_pending(id, at, action, reason, channel, actor_kind, target_kind) SELECT 'f'||?||i, ?, ?, 'x', 'web', 'system', 'x' FROM c`).run(n, action, at, action);
  const gaps = (h: ReturnType<typeof hub>) => h.db.prepare("SELECT action, first_at, last_at, missing FROM hub_audit_gaps").all();
  it("full of ended accesses: the newest isn't stored but counted, nothing older goes, and a setting still has its own room", () => {
    const h = hub(); fill(h, "session.expired", HUB_PENDING_LIMITS.ended - 1);
    expect(h.add(ended())).toBe(true);
    expect(h.add(ended({ at: 2_000 }))).toBe(false); expect(h.add(ended({ at: 3_000, count: 4 }))).toBe(false);
    expect(h.db.prepare("SELECT COUNT(*) FROM hub_audit_pending").pluck().get()).toBe(HUB_PENDING_LIMITS.ended);
    expect(gaps(h)).toEqual([{ action: "session.expired", first_at: 2_000, last_at: 3_000, missing: 5 }]);
    expect(h.add(setting)).toBe(true);
  });
  it("full of settings: the change is refused, no gap, and an ended access still has its own room", () => {
    const h = hub(); fill(h, "settings.email-changed", HUB_PENDING_LIMITS.setting);
    expect(() => h.add(setting)).toThrow("unavailable"); expect(gaps(h)).toEqual([]);
    expect(h.add(ended())).toBe(true);
  });
  it("an ending never fails because of its record, not even without the table", () => {
    const db = new Database(":memory:"); open.push(db);
    expect(() => createHubUnitOfWork(db).atomic(tx => recordHubEnding(hubTxDatabase(tx), ended() as HubPendingEvent<"session.expired">))).not.toThrow();
  });
  it("old events go with the Hub's event retention, at most one day's worth in a run", () => {
    const h = hub(), day = 86_400_000;
    for (const d of [0, 0.5, 1, 1.5, 9]) fill(h, `d${d}`, 3, d * day);
    const left = () => h.db.prepare("SELECT DISTINCT at/86400000.0 FROM hub_audit_pending ORDER BY 1").pluck().all();
    expect(purgeHubPendingEvents(h.db, 30, 1_000 * day, 2)).toBe(6); expect(left()).toEqual([1, 1.5, 9]);   // the clock jumped years ahead
    expect(purgeHubPendingEvents(h.db, 30, 1_000 * day, 2)).toBe(6); expect(left()).toEqual([9]);
    expect(purgeHubPendingEvents(h.db, 30, 39 * day)).toBe(0); expect(purgeHubPendingEvents(h.db, 30, 39 * day + 1)).toBe(3);
    expect(purgeHubPendingEvents(h.db, 30, 39 * day)).toBe(0);
  });
});

it("the lists are plain codes: nothing that could hold a value", () => {
  const codes = [...HUB_PENDING_CHANNELS, ...Object.entries(HUB_PENDING_EVENTS).flatMap(([action, spec]) => [action, ...spec.reasons])];
  for (const code of codes) expect(code).toMatch(/^[a-z]+(?:[.-][a-z]+)*$/);
});
