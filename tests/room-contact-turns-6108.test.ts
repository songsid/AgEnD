import Database from "better-sqlite3";
import { afterEach, expect, it } from "vitest";
import { bindHumanReceipt, createHumanReceipt, initializeHumanReceipts, settleHumanReceipt } from "../src/human-delivery-receipts.js";
import { RoomContactTurns, type RoomEvidence } from "../src/room-contact-turns.js";

const key = { instance: "room", launch: "first", generation: "one" };
const databases: Database.Database[] = [];
afterEach(() => { for (const db of databases.splice(0)) db.close(); });
function fixture() {
  const db = new Database(":memory:");
  databases.push(db);
  initializeHumanReceipts(db);
  const ledger = new RoomContactTurns(db);
  ledger.open(key);
  const evidence: RoomEvidence = {
    author(row) {
      const origin = JSON.parse(row.origin_json);
      return { platform: origin.platform, adapterId: origin.adapter_id, userId: origin.user_id, label: "Example" };
    },
    consumed: () => false,
  };
  function input(person: string, instance = key.instance) {
    const receipt = createHumanReceipt(db, { targetInstance: instance, originalBody: "Sample", managerBootId: "boot",
      inputKind: "fleet_inbound", origin: { platform: "discord", adapter_id: "demo", user_id: person,
        username: "Example", platform_message_id: "sample", ingress: "message" } });
    const row = bindHumanReceipt(db, receipt.receipt_id, instance, "owner", "wire", "boot");
    return { id: row.receipt_id, settle(mode = "idle_submit") {
      expect(settleHumanReceipt(db, row.receipt_id, instance, "owner", { receipt_id: row.receipt_id,
        verification_id: row.message_id, wire_sha256: row.wire_sha256, owner_key: "owner", tag: "unique-id-pane", mode }, "owner")).toBe(true);
    } };
  }
  return { db, ledger, evidence, input };
}

it("counts submitted authors only, never the last speaker alone, and forgets earlier turns only at a confirmed boundary", () => {
  const { ledger, evidence, input } = fixture();
  const first = input("a");
  const a = ledger.submit(key, first.id);
  expect(ledger.people(a, evidence)).toBeNull();
  first.settle();
  const second = input("b");
  expect(ledger.people(a, evidence)?.map(p => p.userId)).toEqual(["a"]);
  expect(ledger.confirmedIdle(a, evidence)).toBe(false);
  ledger.worked(a);
  const b = ledger.submit(key, second.id);
  expect(ledger.people(a, evidence)).toBeNull();
  expect(ledger.confirmedIdle(a, evidence)).toBe(false);
  expect(ledger.people(b, evidence)).toBeNull();
  second.settle();
  expect(ledger.people(b, evidence)?.map(p => p.userId)).toEqual(["a", "b"]);
  expect(ledger.confirmedIdle(b, evidence)).toBe(false);
  ledger.worked(b);
  expect(ledger.confirmedIdle(b, evidence)).toBe(true);
  const third = input("b");
  const c = ledger.submit(key, third.id);
  third.settle();
  expect(ledger.people(b, evidence)).toBeNull();
  expect(ledger.people(c, evidence)?.map(p => p.userId)).toEqual(["b"]);
});

it("keeps a native handoff unresolved until consumption, across a new reader and a launch replacement", () => {
  const { db, ledger, evidence, input } = fixture();
  const row = input("a");
  const before = ledger.submit(key, row.id);
  row.settle("native_queue_handoff");
  ledger.worked(before);
  const resumed = new RoomContactTurns(db);
  expect(resumed.people(before, evidence)).toBeNull();
  expect(resumed.confirmedIdle(before, evidence)).toBe(false);
  const proof = { ...evidence, consumed: () => true };
  expect(resumed.people(before, proof)).toHaveLength(1);
  const next = resumed.open({ ...key, launch: "second" }, key.launch);
  expect(resumed.people(before, proof)).toBeNull();
  expect(resumed.people(next, proof)).toBeNull();
  expect(() => ledger.open(key)).toThrow("stale-launch");
  expect(resumed.worked(before)).toBe(false);
  expect(resumed.confirmedIdle(next, proof)).toBe(false);
  resumed.worked(next);
  expect(resumed.confirmedIdle(next, evidence)).toBe(false);
  expect(resumed.confirmedIdle(next, proof)).toBe(true);
});

it("refuses an unbound, foreign or unresolved author even after a known participant", () => {
  const { ledger, evidence, input } = fixture();
  const first = input("a");
  const a = ledger.submit(key, first.id);
  first.settle();
  expect(ledger.people(a, { ...evidence, author: () => undefined })).toBeNull();
  const foreign = input("b", "other");
  const b = ledger.submit(key, foreign.id);
  foreign.settle();
  expect(ledger.people(b, evidence)).toBeNull();
  expect(ledger.people(ledger.submit(key), evidence)).toBeNull();
});
