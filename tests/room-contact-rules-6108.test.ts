import { roomCard } from "../src/room-contact-card.js";
import { RoomContactFlow } from "../src/room-contact-flow.js";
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
  function turn(people: ContactPerson[] | null, tiers: ("admin" | "guest" | undefined)[] = [], uncertainIndex?: number) {
    turns.worked(fence);
    expect(turns.confirmedIdle(fence, authority, () => true)).toBe(true);
    fence = turns.fence(key);
    if (!people) fence = turns.submit(key);
    for (const [i, p] of (people ?? []).entries()) {
      if (p.platform === "host") throw Error("native test only");
      const receipt = createHumanReceipt(db, { targetInstance: key.instance, originalBody: "Example", managerBootId: "test",
        platformTier: tiers[i], inputKind: "fleet_inbound", origin: { platform: p.platform, adapter_id: p.adapterId,
          user_id: p.userId, username: p.label, platform_message_id: String(i), ingress: "message" } });
      const row = bindHumanReceipt(db, receipt.receipt_id, key.instance, "writer", "wire", "test");
      fence = turns.submit(key, row.receipt_id);
      if (i === uncertainIndex) {
        expect(settleHumanReceipt(db, row.receipt_id, key.instance, "writer", null, "writer")).toBe(false);
        continue;
      }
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

function wired() {
  const f = fixture();
  const flow = new RoomContactFlow(f.db, f.store, f.clock);
  const deliver = vi.fn(() => "delivery");
  const service = new ContactAuthService({ store: f.store, restricted: () => true, hubRestricted: () => false,
    generation, adminOf: (_, p) => p.userId === owner.userId, defaultApprovers: () => [owner],
    delivered: () => false, changed: vi.fn(), admit: deliver, roomContext: () => ({ flow, generation, authority }) });
  function send(operationId: string, turn: ReturnType<typeof f.turn>) {
    return service.requireApplication({ operationId, source: "room", target: "worker", verb: "send_to_instance",
      message: "Review the timetable", correlationId: operationId, payload: {}, resultRecipient: "room" }, turn);
  }
  return { ...f, flow, service, send, deliver };
}

it("holds damaged evidence as a pending ticket even with a rule for everyone", () => {
  const f = wired();
  f.rules.allow(request, 0, "everyone", owner, authority);
  const key = f.turn([alice, owner], ["guest", "admin"]);
  f.db.exec("UPDATE human_delivery_receipts SET origin_json='{'");
  expect(() => f.send("broken", key)).toThrow(ContactHeldError);
  const [ticket] = f.store.pending();
  expect(ticket.room?.participants).toBeNull();
  expect(() => f.service.decide(ticket.id, { decision: "approve-once", revision: 1,
    roomGrant: { audience: "everyone", ruleRevision: 1 } }, owner)).toThrow("invalid-grant-origin");
  expect(f.deliver).not.toHaveBeenCalled();
});

it("uses the original people after idle, settles once and holds an unlisted writer in a later turn", () => {
  const f = wired();
  expect(() => f.send("first", f.turn([alice]))).toThrow(ContactHeldError);
  const [ticket] = f.store.pending();
  const second = f.turn([bob]);
  const decision = { decision: "approve-once", revision: 1, roomGrant: { audience: "people", ruleRevision: 0 } } as const;
  expect(() => f.service.decide(ticket.id, decision, alice)).toThrow("forbidden");
  expect(f.service.decide(ticket.id, decision, owner).state).toBe("approved");
  expect(f.rules.read(request).terms[0].audience).toEqual({ kind: "people", people: [alice] });
  expect(f.send("first", second)).toBe("delivery");
  expect(f.deliver).toHaveBeenCalledTimes(1);
  expect(() => f.send("second", second)).toThrow(ContactHeldError);
  expect(f.send("third", f.turn([alice]))).toBe("delivery");
  expect(() => f.send("fourth", f.turn([alice, bob]))).toThrow(ContactHeldError);
  expect(f.send("fifth", f.turn([owner], ["admin"]))).toBe("delivery");
});

it("rolls back a room-wide approval on failed outbox admission, then enforces the saved revision", () => {
  const f = wired();
  expect(() => f.send("hold", f.turn([alice, bob]))).toThrow(ContactHeldError);
  const [ticket] = f.store.pending();
  const decision = { decision: "approve-once", revision: 1, roomGrant: { audience: "everyone", ruleRevision: 0 } } as const;
  f.deliver.mockImplementationOnce(() => { throw Error("offline"); });
  expect(() => f.service.decide(ticket.id, decision, owner)).toThrow("offline");
  expect(f.rules.list("worker")).toEqual([]);
  expect(f.store.pending()).toHaveLength(1);
  f.service.decide(ticket.id, decision, owner);
  expect(f.send("other", f.turn([person("another")]))).toBe("delivery");
  expect(() => f.rules.withdraw(request, 0, owner, authority)).toThrow("conflict");
  f.rules.withdraw(request, 1, owner, authority);
  expect(() => f.send("revoked", f.turn([alice]))).toThrow(ContactHeldError);
});

it("holds a stale tool call for 24 hours and keeps the old half-hour deadline for legacy requests", () => {
  const f = wired();
  const stale = f.turn([owner], ["admin"]);
  f.turn([alice]);
  expect(() => f.send("stale", stale)).toThrow(ContactHeldError);
  const [ticket] = f.store.pending();
  expect(ticket.room?.participants).toBeNull();
  const legacy = f.store.hold({ ...request, operationId: "legacy", origin: ticket.origin, message: "Earlier",
    correlationId: "legacy", payload: {}, resultRecipient: "room" });
  f.advance(30 * 60_000);
  expect(f.store.pending().map(t => t.id)).toEqual([ticket.id]);
  expect(f.store.get(legacy.id)?.state).toBe("expired");
  f.advance(23.5 * 3_600_000);
  expect(f.store.pending()).toEqual([]);
});

it("shows identity and intake time, never grants from a truncated list", () => {
  const show = (people: ContactPerson[]) => roomCard({ ruleRevision: 0,
    participants: people.map(person => ({ person, receivedAt: "2026-01-02T03:04:05.000Z" })) }, "Worker", () => "dashboard");
  const small = show([alice, bob]);
  expect(small.choices.map(c => c.action)).toEqual(["approve", "people", "everyone", "decline"]);
  expect(small.detail).toContain("2026-01-02 03:04 UTC");
  expect(small.detail).toContain("discord · a");
  const large = show(Array.from({ length: 80 }, (_, i) => person(String(i))));
  expect(large.choices.map(c => c.action)).toEqual(["approve", "decline"]);
  expect(large.detail).toContain("dashboard");
});

it("uses a pinned parent rule with the child's own turn and rejects a changed parent generation", () => {
  const f = wired();
  const policyRoom = { source: "parent", sourceGeneration: generation("parent") };
  const context = f.service.host.roomContext!("room")!;
  f.service.host.roomContext = () => ({ ...context, policyRoom });
  f.rules.allow({ ...request, ...policyRoom }, 0, "people", owner, authority);
  expect(f.send("covered", f.turn([alice]))).toBe("delivery");
  expect(() => f.send("held", f.turn([bob]))).toThrow(ContactHeldError);
  const [ticket] = f.store.pending();
  expect(ticket.room?.policyRoom).toEqual(policyRoom);
  f.service.host.roomContext = () => ({ ...context, policyRoom: { ...policyRoom, sourceGeneration: "new" } });
  expect(() => f.service.decide(ticket.id, { decision: "approve-once", revision: 1,
    roomGrant: { audience: "people", ruleRevision: 1 } }, owner)).toThrow("stale-generation");
});

it("keeps the first intake time for repeated writers and freezes it with the ticket", () => {
  const f = wired();
  const key = f.turn([alice, alice, bob]);
  f.db.exec("UPDATE human_delivery_receipts SET created_at='2026-01-02T03:04:05Z'; UPDATE human_delivery_receipts SET created_at='2026-01-02T03:01:05Z' WHERE rowid=1");
  expect(() => f.send("repeat", key)).toThrow(ContactHeldError);
  f.db.exec("UPDATE human_delivery_receipts SET created_at='invalid'");
  expect(f.store.pending()[0].room?.participants).toEqual([
    { person: alice, receivedAt: "2026-01-02T03:01:05Z" }, { person: bob, receivedAt: "2026-01-02T03:04:05Z" },
  ]);
});

it("limits edits to the target administrator, a subset of people and a 30-day expiry", () => {
  const { clock, rules } = fixture();
  const entry = rules.allow({ ...request, people: [alice, bob] }, 0, "people", owner, authority);
  const term = entry.terms[0];
  const edit = (who: ContactPerson, keys: string[], ms = 60_000) =>
    rules.adjust(request, entry.revision, who, authority, term.id, new Date(clock() + ms).toISOString(), keys);
  const a = JSON.stringify([alice.platform, alice.userId]);
  expect(() => edit(alice, [a])).toThrow("forbidden");
  expect(() => edit(owner, [a, "missing"])).toThrow("invalid-grant");
  expect(() => edit(owner, [a], ROOM_RULE_MS + 1)).toThrow("invalid-grant");
  expect(edit(owner, [a]).terms[0].audience).toEqual({ kind: "people", people: [alice] });
  expect(() => edit(owner, [a])).toThrow("conflict");
});

it("a full waiting list still admits verified admins and covered writers without promoting pending retries", () => {
  const f = wired();
  for (let i = 0; i < 32; i++)
    expect(() => f.send("wait-" + i, f.turn([person("writer-" + i)]))).toThrow(ContactHeldError);
  const uncovered = f.turn([bob]);
  const waiting = f.store.pending();
  expect(waiting).toHaveLength(32);
  expect(() => f.send("overflow", uncovered)).toThrow("application-capacity");
  expect(() => f.send("unverified", f.turn([owner], ["guest"]))).toThrow("application-capacity");
  const admin = f.turn([owner], ["admin"]);
  expect(() => f.send("wait-0", admin)).toThrow(ContactHeldError);
  expect(f.send("admin", admin)).toBe("delivery");
  expect(f.send("admin", admin)).toBe("delivery");
  f.rules.allow(request, 0, "people", owner, authority);
  const covered = f.turn([alice]);
  f.deliver.mockImplementationOnce(() => { throw Error("offline"); });
  expect(() => f.send("covered", covered)).toThrow("offline");
  expect(f.store.operationTicket("room", "covered", "worker", request.verb)).toBeUndefined();
  expect(f.send("covered", covered)).toBe("delivery");
  expect(f.deliver).toHaveBeenCalledTimes(3);
  expect(f.store.pending()).toEqual(waiting);
});

it("an uncertain input holds the whole turn but does not block the next verified admin turn", () => {
  const f = wired();
  const turn = f.turn([alice, owner], ["guest", "admin"], 0);
  expect(() => f.send("uncertain", turn)).toThrow(ContactHeldError);
  expect(f.store.pending()[0].room?.participants).toBeNull();
  expect(f.send("next", f.turn([owner], ["admin"]))).toBe("delivery");
  expect(f.store.pending()).toHaveLength(1);
  expect(f.deliver).toHaveBeenCalledTimes(1);
});

it("keeps the oldest four requests per room writer, including across subtopics, without blocking other people", () => {
  const f = wired();
  const key = f.turn([bob]);
  for (let i = 0; i < 4; i++) expect(() => f.send("bob-" + i, key)).toThrow(ContactHeldError);
  const waiting = f.store.pending();
  expect(waiting).toHaveLength(4);
  expect(() => f.send("bob-0", key)).toThrow(ContactHeldError);
  expect(() => f.send("fifth", key)).toThrow("room-writer-capacity");
  expect(() => f.send("mixed", f.turn([alice, bob]))).toThrow("room-writer-capacity");
  const input = { ...request, source: "child", sourceGeneration: "child-one", target: "other", operationId: "child",
    origin: waiting[0].origin, correlationId: "child", message: "Example", payload: {}, resultRecipient: "child" };
  const child = { ...waiting[0].room!, policyRoom: { source: "room", sourceGeneration: "room-one" } };
  expect(() => f.store.hold(input, child)).toThrow("room-writer-capacity");
  expect(f.store.pending()).toEqual(waiting);
  expect(() => f.send("other", f.turn([alice]))).toThrow(ContactHeldError);
  expect(f.send("admin", f.turn([owner], ["admin"]))).toBe("delivery");
  f.rules.allow({ ...request, people: [bob] }, 0, "people", owner, authority);
  expect(f.send("now-covered", f.turn([bob]))).toBe("delivery");
  expect(f.store.pending()).toHaveLength(5);
  f.advance(24 * 3_600_000);
  expect(f.store.hold(input, child).state).toBe("pending");
});

it("bounds unverified requests separately from known writers", () => {
  const f = wired();
  const key = f.turn(null);
  for (let i = 0; i < 4; i++) expect(() => f.send("unknown-" + i, key)).toThrow(ContactHeldError);
  expect(() => f.send("unknown-full", key)).toThrow("room-writer-capacity");
  expect(() => f.send("known", f.turn([bob]))).toThrow(ContactHeldError);
  expect(f.store.pending()).toHaveLength(5);
});
