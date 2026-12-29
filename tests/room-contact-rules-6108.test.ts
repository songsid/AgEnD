import Database from "better-sqlite3";
import { afterEach, expect, it, vi } from "vitest";
import { ContactAuthStore } from "../src/contact-auth-store.js";
import { ContactAuthService, ContactHeldError } from "../src/contact-auth-service.js";
import type { ContactPerson } from "../src/contact-auth-types.js";
import { initializeHumanReceipts, createHumanReceipt, bindHumanReceipt, settleHumanReceipt } from "../src/human-delivery-receipts.js";
import { RoomContactTurns } from "../src/room-contact-turns.js";
import { RoomContactRules, ROOM_RULE_MS, type RoomAdmissionAuthority, type RoomRequest } from "../src/room-contact-rules.js";

const person = (userId: string): ContactPerson => ({ platform: "discord", adapterId: "demo", userId, label: "Same name" });
const alice = person("a"), bob = person("b"), owner = person("owner");
const generation = (name: string) => name + "-one";
const request: RoomRequest = { source: "room", sourceGeneration: "room-one", target: "worker",
  targetGeneration: "worker-one", verb: "send_to_instance", people: [alice] };
const authority: RoomAdmissionAuthority = {
  author(row) {
    const origin = JSON.parse(row.origin_json);
    return { platform: origin.platform, adapterId: origin.adapter_id, userId: origin.user_id, label: origin.username };
  },
  consumed: () => false,
  current: () => true,
  managesTarget: (_, p) => p.userId === owner.userId,
  fleetAdmin: (_, p) => p.userId === owner.userId,
};
const databases: Database.Database[] = [];
afterEach(() => { for (const db of databases.splice(0)) db.close(); });
function fixture() {
  const db = new Database(":memory:");
  databases.push(db);
  let now = 1000;
  const clock = () => now;
  const store = new ContactAuthStore(db, clock);
  const rules = new RoomContactRules(db, clock);
  initializeHumanReceipts(db);
  const turns = new RoomContactTurns(db);
  const key = { instance: request.source, generation: request.sourceGeneration, launch: "first" };
  let fence = turns.open(key);
  function turn(people: ContactPerson[] | null, tiers: ("admin" | "guest" | undefined)[] = []) {
    turns.worked(fence);
    expect(turns.confirmedIdle(fence, authority)).toBe(true);
    fence = turns.fence(key);
    if (!people) fence = turns.submit(key);
    for (const [i, p] of (people ?? []).entries()) {
      if (p.platform === "host") throw Error("native test only");
      const receipt = createHumanReceipt(db, { targetInstance: key.instance, originalBody: "Example", managerBootId: "test",
        platformTier: tiers[i], inputKind: "fleet_inbound", origin: { platform: p.platform, adapter_id: p.adapterId,
          user_id: p.userId, username: p.label, platform_message_id: String(i), ingress: "message" } });
      const row = bindHumanReceipt(db, receipt.receipt_id, key.instance, "writer", "wire", "test");
      fence = turns.submit(key, row.receipt_id);
      expect(settleHumanReceipt(db, row.receipt_id, key.instance, "writer", { receipt_id: row.receipt_id,
        verification_id: row.message_id, wire_sha256: row.wire_sha256, owner_key: "writer", tag: "unique-id-pane",
        mode: "idle_submit" }, "writer")).toBe(true);
    }
    return fence;
  }
  const admit = (people: ContactPerson[] | null, auth = authority, tiers?: ("admin" | "guest" | undefined)[]) =>
    rules.admit({ ...request, turn: turn(people, tiers) }, auth, ids => ids);
  const migrate = () => rules.migrate("room", "room-one", generation);
  const advance = (ms: number) => { now += ms; };
  return { db, clock, store, rules, admit, migrate, advance, turn };
}

it("covers a listed writer plus a verified current fleet administrator", () => {
  const { rules, admit } = fixture();
  const saved = rules.allow(request, 0, "people", owner, authority);
  expect(admit([alice, owner], authority, ["guest", "admin"])).toEqual([saved.terms[0].id]);
  expect(admit([owner, alice], authority, ["admin", "guest"])).toEqual([saved.terms[0].id]);
});

it("holds when any other writer is unlisted, even alongside an administrator", () => {
  const { rules, admit } = fixture();
  rules.allow(request, 0, "people", owner, authority);
  expect(admit([alice, bob], authority, ["guest", "guest"])).toBeUndefined();
  expect(admit([alice, bob, owner], authority, ["guest", "guest", "admin"])).toBeUndefined();
});

it("never infers admin coverage from a name, a current account lookup or a different message", () => {
  const { rules, admit } = fixture();
  rules.allow(request, 0, "people", owner, authority);
  expect(admit([alice, { ...owner, label: "admin" }])).toBeUndefined();
  expect(admit([alice, owner], authority, ["guest", "guest"])).toBeUndefined();
  expect(admit([alice, owner, owner], authority, ["guest", "guest", "admin"])).toBeUndefined();
  expect(admit([alice, owner], { ...authority, fleetAdmin: () => false }, ["guest", "admin"])).toBeUndefined();
  expect(admit([owner])).toBeUndefined();
});

it("requires complete evidence and keeps the admin-only exception independent of the list", () => {
  const { rules, admit } = fixture();
  expect(admit([owner], authority, ["admin"])).toEqual([]);
  expect(admit([owner, alice], authority, ["admin", "guest"])).toBeUndefined();
  expect(() => rules.allow(request, 0, "people", alice, authority)).toThrow("forbidden");
  const saved = rules.allow(request, 0, "people", owner, authority);
  expect(admit([{ ...alice, adapterId: "another", label: "New name" }])).toEqual([saved.terms[0].id]);
  expect(admit([{ ...alice, platform: "telegram" }])).toBeUndefined();
  expect(admit([bob, alice])).toBeUndefined();
  expect(admit([alice, owner])).toBeUndefined();
  expect(admit([alice], { ...authority, managesTarget: () => false })).toBeUndefined();
  expect(admit([owner], { ...authority, current: () => false }, ["admin"])).toBeUndefined();
  expect(() => rules.allow(request, 0, "everyone", owner, authority)).toThrow("conflict");
  rules.allow(request, 1, "everyone", owner, authority);
  expect(admit([bob, alice])).toHaveLength(1);
  for (const people of [null, []]) {
    expect(admit(people)).toBeUndefined();
    expect(() => rules.allow({ ...request, people }, 2, "everyone", owner, authority)).toThrow("invalid-grant-origin");
  }
});

it("holds the entire turn on a damaged receipt even with an everyone rule and another admin", () => {
  const { db, rules, turn } = fixture();
  const entry = rules.allow(request, 0, "everyone", owner, authority);
  const attempt = { ...request, turn: turn([owner, alice], ["admin", "guest"]) };
  const deliver = vi.fn(() => "delivery");
  const receipt = db.prepare("SELECT receipt_id FROM human_delivery_receipts ORDER BY rowid DESC LIMIT 1")
    .get() as { receipt_id: string };
  for (const broken of ["{", "null", "{}", '{"platform":"discord","ingress":"message","user_id":"a"}']) {
    db.prepare("UPDATE human_delivery_receipts SET origin_json=? WHERE receipt_id=?").run(broken, receipt.receipt_id);
    expect(rules.admit(attempt, authority, deliver)).toBeUndefined();
    expect(deliver).not.toHaveBeenCalled();
    expect(rules.read(request)).toEqual(entry);
  }
});

it("keeps the whole list beyond sixteen and binds both generations, route and verb", () => {
  const { rules, admit, turn } = fixture();
  const people = Array.from({ length: 32 }, (_, i) => person(String(i)));
  const saved = rules.allow({ ...request, people: [...people, people[0]] }, 0, "people", owner, authority);
  expect(saved.terms[0].audience).toEqual({ kind: "people", people });
  expect(admit(people)).toHaveLength(1);
  expect(admit([...people, bob])).toBeUndefined();
  for (const change of [{ source: "other" }, { target: "other" }, { targetGeneration: "next" },
    { sourceGeneration: "next" }, { verb: "delegate_task" }] as Partial<RoomRequest>[]) {
    expect(rules.admit({ ...request, turn: turn(people), ...change }, authority, () => true)).toBeUndefined();
  }
});

it("independently expires and withdraws terms and rejects stale edits even after the last withdrawal", () => {
  const { rules, admit, advance } = fixture();
  const first = rules.allow(request, 0, "people", owner, authority);
  advance(100);
  rules.allow({ ...request, people: [bob] }, 1, "people", owner, authority);
  expect(admit([alice, bob])).toHaveLength(2);
  advance(ROOM_RULE_MS - 100);
  expect(admit([alice])).toBeUndefined();
  expect(admit([bob])).toHaveLength(1);
  rules.withdraw(request, 2, owner, authority, first.terms[0].id);
  expect(() => rules.withdraw(request, 2, owner, authority)).toThrow("conflict");
  rules.withdraw(request, 3, owner, authority);
  expect(rules.list("worker")).toEqual([]);
  expect(admit([bob])).toBeUndefined();
  expect(() => rules.allow(request, 0, "everyone", owner, authority)).toThrow("conflict");
});

it("preserves legacy limits, rolls back failed admission, leaves other sources alone and cannot resurrect a grant", () => {
  const { rules, store, migrate, advance, admit, turn } = fixture();
  const original = store.writePolicy("worker", { revision: 0, grants: [alice, bob, owner].map((person, i) => ({
    id: "", source: i === 2 ? "other" : "room", target: "worker", person, verbs: ["send_to_instance"],
    expiresAt: new Date(2000 + i * 1000).toISOString(), remainingUses: 1 + i })) }, owner, generation);
  migrate();
  migrate();
  expect(store.policy("worker").grants).toEqual([original.grants[2]]);
  expect(rules.read(request).terms).toHaveLength(2);
  const attempt = { ...request, turn: turn([alice]) };
  expect(() => rules.admit(attempt, authority, () => { throw Error("outbox"); })).toThrow("outbox");
  expect(admit([alice, bob])).toEqual(original.grants.slice(0, 2).map(g => g.id));
  expect(admit([alice])).toBeUndefined();
  expect(admit([bob])).toHaveLength(1);
  expect(admit([bob])).toBeUndefined();
  advance(100);
  rules.withdraw(request, rules.read(request).revision, owner, authority);
  migrate();
  expect(rules.read(request).terms).toEqual([]);
});

it("archives prior admin input, leaves pending tickets intact and forces the legacy reader to hold", () => {
  const { db, store, migrate, clock, rules } = fixture();
  const input = { operationId: "old", source: "room", target: "worker", verb: request.verb, message: "Question",
    correlationId: "test", resultRecipient: "room", payload: {} };
  const origin = store.inheritOrigin("room", { kind: "human", people: [owner], receiptIds: ["proof"], chain: ["room"] });
  const pending = store.hold({ ...input, sourceGeneration: "room-one", targetGeneration: "worker-one", origin });
  const admit = vi.fn(() => "delivery");
  const legacy = () => new ContactAuthService({ store: new ContactAuthStore(db, clock), generation, restricted: () => true,
    adminOf: (_, p) => p.userId === owner.userId, defaultApprovers: () => [owner], hubRestricted: () => false,
    delivered: () => false, admit, changed: vi.fn() });
  expect(legacy().needsApplication("room")).toBe(false);
  migrate();
  rules.allow(request, 0, "everyone", owner, authority);
  expect(store.get(pending.id)).toEqual(pending);
  expect(JSON.stringify(db.prepare("SELECT image FROM room_contact_history_v1 WHERE action='archive-origin'").get())).toContain("proof");
  const old = legacy();
  old.host.store.inheritOrigin("room", origin);
  expect(() => old.requireApplication({ ...input, operationId: "new" })).toThrow(ContactHeldError);
  expect(admit).not.toHaveBeenCalled();
});

it("rolls the entire conversion back on failure and never imports an obsolete generation", () => {
  const { store, rules, migrate } = fixture();
  const origin = store.inheritOrigin("room", { kind: "human", people: [owner], receiptIds: [], chain: ["room"] });
  const policy = store.writePolicy("worker", { revision: 0, grants: [{ id: "", source: "room", target: "worker",
    person: alice, verbs: ["send_to_instance"], expiresAt: new Date(3000).toISOString(), remainingUses: null }] }, owner, generation);
  expect(() => rules.migrate("room", "room-one", () => { throw Error("lookup"); })).toThrow("lookup");
  expect(store.origin("room")).toEqual(origin);
  expect(store.policy("worker")).toEqual(policy);
  rules.migrate("room", "room-one", () => "replacement");
  migrate();
  expect(rules.list("room")).toEqual([]);
});
