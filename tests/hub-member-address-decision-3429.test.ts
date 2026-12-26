/** Real SQLite/transport/floor logic and private synthetic Hub identity; no live fleet or directory. */
import Database from "better-sqlite3";
import { randomUUID, generateKeyPairSync, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { provisionHubIdentity } from "../src/hub/tls.js";
import { HUB_MEMBER_ADDRESS_MIGRATION, HUB_MEMBER_RELOCATION_MIGRATION, createHubMemberAddressDecision, type HubMemberAddressOperation } from "../src/hub/settings-member-address-decision.js";
import { HUB_COMPANY_JOIN_MIGRATION, CompanyJoinRecords, type JoinRecord } from "../src/hub/join/store.js";
import { HubTransportStore, migrateHubTransportStore } from "../src/hub/store.js";
import { canonicalArguments, personKeyString, sha256 } from "../src/hub/identity.js";
import { clearHubReadStatements } from "../src/hub/read-statement.js";
const owned: Array<() => void> = [];
afterEach(() => { for (const stop of owned.splice(0)) stop(); });
async function rig() {
  const home = mkdtempSync(join(tmpdir(), "member-address-sql-")), identity = await provisionHubIdentity({ home, memberOrigin: "https://127.0.0.1:18443" });
  const db = new Database(":memory:"); owned.push(() => { db.close(); rmSync(home, { recursive: true, force: true }); });
  db.exec("CREATE TABLE audit(id TEXT,action TEXT)"); migrateHubTransportStore(db); HUB_COMPANY_JOIN_MIGRATION.up(db); HUB_MEMBER_ADDRESS_MIGRATION.up(db); HUB_MEMBER_RELOCATION_MIGRATION.up(db);
  let floor = 0;
  const audit = vi.fn((event: { id: string; action: string }, own: Database.Database) => { expect(own).toBe(db); own.prepare("INSERT INTO audit VALUES(?,?)").run(event.id, event.action); });
  const store = new HubTransportStore(db, { floor: { read: () => floor, raise: n => { floor = n; } }, appendAudit: audit }); store.initialize();
  const alice = { realm: "corp", objectId: randomUUID() }, bob = { realm: "corp", objectId: randomUUID() }, admin = { realm: "corp", objectId: randomUUID() };
  const a = randomUUID(), b = randomUUID(), old = randomUUID();
  store.mutate({ at: 1000, requestId: "seed", actor: { kind: "local-host" }, action: "fixture.seed", result: "completed" }, s => {
    s.fleets.push({ id: a, owner: alice, generation: 3, credentialHash: "a".repeat(64), status: "active", label: "Alice Fleet" },
      { id: b, owner: bob, generation: 5, credentialHash: "b".repeat(64), status: "active", label: "Bob Fleet" },
      { id: old, owner: bob, generation: 7, credentialHash: null, status: "revoked", label: "Already revoked" });
    for (const state of ["offered", "pending", "claimed"] as const) s.pairings.push({ id: randomUUID(), owner: alice, codeHash: state === "claimed" ? null : "c".repeat(64),
      expiresAt: 601000, fleetId: null, claimHash: state === "pending" ? "d".repeat(64) : null, fingerprint: null, ownerConfirmed: false, adminApproved: false, state });
  });
  const clock = { now: 2000 };
  const decision = createHubMemberAddressDecision({ db, home, hubId: identity.hubId, transport: store, now: () => clock.now });
  const operation = (): HubMemberAddressOperation => {
    const expected = decision.inspect();
    return { v: 1, kind: "member-address", id: randomUUID(), revision: expected.revision + 1, expected,
      before: { configSha: "1".repeat(64), manifestSha: "2".repeat(64), identitySha: expected.identitySha },
      after: { configSha: "3".repeat(64), manifestSha: "4".repeat(64), identitySha: "5".repeat(64), certificateSha: "6".repeat(64), memberSha: "7".repeat(64) },
      receiptSha: "8".repeat(64), actor: { kind: "host-owner", sessionId: "host-session", requestId: "move" }, at: 2000,
      webOrigin: "https://hub.example.test", affected: decision.affected(), administrator: admin };
  };
  return { db, home, identity, store, decision, operation, audit, alice, bob, admin, a, b, old, clock, floor: () => floor };
}
describe("#3429 same-transaction transport address decision", () => {
  it("M-4301: committed over the fixed link, the audit actor is local-host via link with the session's label; otherwise plain local-host", async () => {
    for (const link of [{ who: "Alex" }, undefined]) {
      const r = await rig(); r.audit.mockClear();
      r.decision.commit(r.operation(), () => true, undefined, link);
      const event = r.audit.mock.calls.find(c => (c[0] as { action: string }).action === "hub.member-address.changed")![0] as unknown as { actor: unknown };
      expect(event.actor).toEqual(link ? { kind: "local-host", via: "link", who: "Alex" } : { kind: "local-host" });
    }
  });
  it("M3932 prepares the operation read once while head and lookup execute fresh", async () => {
    const r = await rig(), op = r.operation(); r.decision.commit(op, () => true);
    clearHubReadStatements(r.db);
    const prepare = vi.spyOn(r.db, "prepare");
    try {
      for (let i = 0; i < 20; i++) {
        expect(r.decision.head()).toEqual({ operationId: op.id, revision: 1 });
        expect(r.decision.lookup(op.id)).toEqual(op);
      }
      expect(prepare.mock.calls.filter(([sql]) => sql === "SELECT body FROM hub_member_address_operations WHERE id=?")).toHaveLength(1);
      const other = { ...op, id: randomUUID() };
      r.db.prepare("INSERT INTO hub_member_address_operations VALUES(?,?)").run(other.id, canonicalArguments(other));
      expect(r.decision.lookup(other.id)).toEqual(other);
      r.db.prepare("UPDATE hub_member_address_operations SET body=? WHERE id=?").run(canonicalArguments({ ...op, revision: 9 }), op.id);
      expect(() => r.decision.head()).toThrow();
    } finally { prepare.mockRestore(); clearHubReadStatements(r.db); }
  });
  it("reports a joining deadline without transport changes, then succeeds when the window ends", async () => {
    const r = await rig(), pem = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" }).toString();
    const record: JoinRecord = { v: 1, binding: { hub: { hubId: r.identity.hubId, webOrigin: "https://hub.example.test", memberOrigin: "https://member.example.test", spkiSha256: "a".repeat(64), issuerPublicKey: pem },
      publicKey: pem, fleetOrigin: "http://127.0.0.1:8080", requestId: randomUUID(), operationId: randomUUID(), fleetId: randomUUID(), verifierS256: randomBytes(32).toString("base64url") },
      version: 1, label: "Join window fixture", stateHash: "b".repeat(64), stage: "acknowledged", createdAt: r.clock.now, outerDeadline: r.clock.now + 600_000, retainUntil: r.clock.now + 1_200_000,
      browserHash: null, browserOrigin: null, owner: null, sessionId: null, approvedAt: null, redeemDeadline: null, deliveryDeadline: null, issuedHash: "d".repeat(64), reason: null, delivery: null, receipt: null, invitationId: null, approvedBy: null, supersedesFleetId: null, enrolmentCodeId: null };
    const records = new CompanyJoinRecords(r.db, () => r.clock.now);
    r.db.transaction(() => records.insert(record)).immediate();
    const op = r.operation(), before = r.store.read(), floor = r.floor(); r.audit.mockClear();
    expect(() => r.decision.commit(op, () => true)).toThrowError(expect.objectContaining({ code: "joining", retryAt: record.outerDeadline }));
    expect(r.store.read()).toEqual(before); expect(r.floor()).toBe(floor); expect(r.audit).not.toHaveBeenCalled();
    r.clock.now = record.outerDeadline;
    r.decision.commit(op, () => true);
    expect(r.decision.head().revision).toBe(1);
  });
  it("revokes exactly retained active credentials and pending codes, with one version/audit and durable owner/admin/host notices", async () => {
    const r = await rig(), before = r.store.read(), op = r.operation(); r.audit.mockClear(); r.decision.commit(op, () => true);
    const after = r.store.read();
    expect(after.revision).toBe(before.revision + 1); expect(after.revocationVersion).toBe(before.revocationVersion + 1);
    expect(after.fleets).toEqual(before.fleets.map(f => f.credentialHash === null ? f : { ...f, credentialHash: null, status: "revoked", generation: f.generation + 1 }));
    expect(after.pairings).toEqual(before.pairings.map(p => p.state === "claimed" ? p : { ...p, state: "revoked", codeHash: null, claimHash: null }));
    expect(r.decision.head()).toEqual({ operationId: op.id, revision: 1 }); expect(r.decision.lookup(op.id)).toEqual(op); expect(r.audit).toHaveBeenCalledOnce();
    const alice = r.decision.notices({ kind: "person", person: r.alice }, () => true), bob = r.decision.notices({ kind: "person", person: r.bob }, () => true);
    expect(alice.rows[0]).toMatchObject({ action: "reconnect", webOrigin: op.webOrigin, fleets: [{ id: r.a, label: "Alice Fleet" }] });
    expect(bob.rows[0]!.fleets).toEqual([{ id: r.b, label: "Bob Fleet" }]);
    expect(r.decision.notices({ kind: "person", person: r.admin }, () => true).rows[0]!.fleets).toHaveLength(2);
    expect(r.decision.notices({ kind: "host" }, () => true).rows[0]!.fleets).toHaveLength(2);
    expect(r.decision.notices({ kind: "person", person: { ...r.bob, objectId: randomUUID() } }, () => true).rows).toEqual([]);
  });
  it("revoked ownership or a changed transport snapshot refuses before floor/audit/notices", async () => {
    for (const mode of ["owner", "stale", "affected"] as const) {
      const r = await rig(), op = r.operation();
      if (mode === "stale") r.store.mutate({ at: 2000, requestId: "other", actor: { kind: "local-host" }, action: "fixture.other", result: "completed" }, () => {});
      if (mode === "affected") op.affected = [];
      const before = r.store.read(), floor = r.floor(); r.audit.mockClear();
      expect(() => r.decision.commit(op, () => mode !== "owner")).toThrow();
      expect(r.store.read()).toEqual(before); expect(r.floor()).toBe(floor); expect(r.audit).not.toHaveBeenCalled(); expect(r.decision.head().revision).toBe(0);
      expect(r.db.prepare("SELECT count(*) n FROM hub_member_address_notices").get()).toEqual({ n: 0 });
    }
  });
  it("a required audit failure rolls all SQL back and deliberately leaves the raised floor uncertain", async () => {
    const r = await rig(), op = r.operation(); r.audit.mockImplementation(() => { throw Error("disk refused"); });
    expect(() => r.decision.commit(op, () => true)).toThrow("disk refused");
    expect(r.db.prepare("SELECT revision FROM hub_member_address_head").get()).toEqual({ revision: 0 });
    expect(r.db.prepare("SELECT count(*) n FROM hub_member_address_notices").get()).toEqual({ n: 0 });
    expect(() => r.decision.lookup(op.id)).toThrow("uncertain"); // Recovery must not discard an unconfirmed stage.
  });
  it.each(["proof", "credential", "recipient"])("post-audit %s mutation cannot publish a decided image", async mode => {
    const r = await rig(), op = r.operation(); let current = true;
    r.audit.mockImplementation(() => {
      if (mode === "proof") current = false;
      if (mode === "credential") { const row = r.db.prepare("SELECT state FROM hub_transport_state").get() as { state: string }; const s = JSON.parse(row.state); s.fleets[0].owner = r.admin; r.db.prepare("UPDATE hub_transport_state SET state=?").run(JSON.stringify(s)); }
      if (mode === "recipient") r.db.prepare("UPDATE hub_member_address_targets SET state='read'").run();
    });
    // mutate overwrites its own state after audit, so its final exact state still wins in the credential control.
    if (mode === "credential") { expect(() => r.decision.commit(op, () => current)).not.toThrow(); expect(r.store.read().fleets[0]!.owner).toEqual(r.alice); }
    else { expect(() => r.decision.commit(op, () => current)).toThrow(); expect(r.db.prepare("SELECT revision FROM hub_member_address_head").get()).toEqual({ revision: 0 }); }
  });
  it("exact recipient ACK is independent of the 100-row history page, with bounded older access", async () => {
    const r = await rig(), first = r.operation(); r.decision.commit(first, () => true);
    for (let revision = 2; revision <= 102; revision++) {
      const op = { ...first, id: randomUUID(), revision, expected: { ...first.expected, revision: revision - 1 } };
      r.db.prepare("INSERT INTO hub_member_address_operations VALUES(?,?)").run(op.id, canonicalArguments(op));
      r.db.prepare("INSERT INTO hub_member_address_notices VALUES(?,?,?)").run(op.id, revision, canonicalArguments(op));
      r.db.prepare("INSERT INTO hub_member_address_targets VALUES(?,'person',?,'unread')").run(op.id, personKeyString(r.alice));
    }
    const recipient = { kind: "person" as const, person: r.alice }, latest = r.decision.notices(recipient, () => true);
    expect(latest.rows).toHaveLength(100); expect(latest.rows.some(n => n.id === first.id)).toBe(false); expect(latest.before).not.toBeNull();
    expect(r.decision.notices(recipient, () => true, latest.before!).rows).toHaveLength(2);
    r.decision.acknowledge(first.id, recipient, () => true);
    expect(r.decision.notices(recipient, () => true, latest.before!).rows.at(-1)).toMatchObject({ id: first.id, state: "read" });
    expect(() => r.decision.acknowledge(first.id, { kind: "person", person: { ...r.alice, objectId: randomUUID() } }, () => true)).toThrow("denied");
    expect(() => r.decision.acknowledge(first.id, recipient, () => false)).toThrow("denied");
  });
  it("a lost/partial member component is never recreated", async () => {
    const r = await rig(); r.db.exec("DROP TABLE hub_member_address_targets"); expect(() => HUB_MEMBER_ADDRESS_MIGRATION.up(r.db)).toThrow("recovery");
  });
});

describe("#3429 B — members that followed keep their credential (the kept set)", () => {
  const TO = "https://127.0.0.1:19443", FROM = "https://127.0.0.1:18443";
  async function relocated(opts: { keptGeneration?: number; keptCredential?: string; statementDigest?: string } = {}) {
    const r = await rig();
    const sequence = r.decision.reserveRelocation({ attempt: randomUUID(), from: FROM, to: TO, spki: r.decision.inspect().spkiSha256, at: 2000 });
    const digest = "e".repeat(64);
    r.decision.recordRelocationStatements(sequence, [{ fleetId: r.a, digest: opts.statementDigest ?? digest, body: "{}" }]);
    const op = { ...r.operation(), relocation: { sequence, to: TO,
      kept: [{ id: r.a, generation: opts.keptGeneration ?? 3, credentialSha: sha256(opts.keptCredential ?? "a".repeat(64)), digest }] } };
    return { ...r, op, sequence };
  }
  it("the acked Fleet stays active with its credential; the others are revoked; notices name only the revoked", async () => {
    const r = await relocated(), before = r.store.read(), asked: number[] = [];
    r.decision.commit(r.op, () => true, advanced => { asked.push(advanced); return true; });
    expect(asked).toEqual([0, 0, 1]);                       // start, the last point before the floor, after the audit (+1 own advance)
    const after = r.store.read();
    expect(after.fleets.find(f => f.id === r.a)).toEqual(before.fleets.find(f => f.id === r.a));          // untouched
    expect(after.fleets.find(f => f.id === r.b)).toMatchObject({ status: "revoked", credentialHash: null, generation: 6 });
    expect(after.revocationVersion).toBe(before.revocationVersion + 1);
    expect(r.decision.notices({ kind: "person", person: r.alice }, () => true).rows).toEqual([]);          // kept: no notice
    expect(r.decision.notices({ kind: "person", person: r.bob }, () => true).rows[0]!.fleets).toEqual([{ id: r.b, label: "Bob Fleet" }]);
    expect(r.decision.notices({ kind: "person", person: r.admin }, () => true).rows[0]!.fleets).toEqual([{ id: r.b, label: "Bob Fleet" }]);
    expect(r.decision.lookup(r.op.id)).toEqual(r.op);                                                   // the kept set is immutable
  });
  it.each([["another generation", { keptGeneration: 4 }], ["another credential", { keptCredential: "z".repeat(64) }]] as const)(
    "a kept Fleet with %s since it was signed for: stale, nothing written", async (_n, opts) => {
    const r = await relocated(opts), before = r.store.read();
    expect(() => r.decision.commit(r.op, () => true, () => true)).toThrow(expect.objectContaining({ code: "stale" }));
    expect(r.store.read()).toEqual(before);
    expect(r.decision.head()).toEqual({ operationId: null, revision: 0 });
  });
  it("a kept Fleet that is not one of this reservation's signed rows: refused, nothing written", async () => {
    const r = await relocated({ statementDigest: "f".repeat(64) }), before = r.store.read();
    expect(() => r.decision.commit(r.op, () => true, () => true)).toThrow();
    expect(r.store.read()).toEqual(before);
  });
  it.each([["at the start", 1], ["at the last point before the version floor", 2]] as const)(
    "a kept Fleet's ack link lost %s: stale, nothing written, the store still reads", async (_n, lostAt) => {
    const r = await relocated(), before = r.store.read(); let calls = 0;
    expect(() => r.decision.commit(r.op, () => true, () => ++calls < lostAt)).toThrow(expect.objectContaining({ code: "stale" }));
    expect(r.store.read()).toEqual(before); expect(r.decision.head()).toEqual({ operationId: null, revision: 0 }); expect(r.floor()).toBe(before.revision);
  });
  it("a kept Fleet's ack link lost inside the required audit: refused (fail closed), never published as kept", async () => {
    const r = await relocated(); let lost = false;
    r.audit.mockImplementation((event: { id: string; action: string }, own: Database.Database) => { own.prepare("INSERT INTO audit VALUES(?,?)").run(event.id, event.action); lost = true; });
    expect(() => r.decision.commit(r.op, () => true, () => !lost)).toThrow("recovery");
    expect(r.db.prepare("SELECT revision,operation_id o FROM hub_member_address_head").get()).toEqual({ revision: 0, o: null });
    expect(r.db.prepare("SELECT count(*) n FROM hub_member_address_operations").get()).toEqual({ n: 0 });
  });
  it("kept Fleets without a link proof: refused before anything", async () => {
    const r = await relocated(), before = r.store.read();
    expect(() => r.decision.commit(r.op, () => true)).toThrow(expect.objectContaining({ code: "invalid" }));
    expect(r.store.read()).toEqual(before);
  });
  it("a listener-only edit (sameOrigin): every affected Fleet keeps its binding; no notice names a Fleet; a relocation with it is refused", async () => {
    const r = await rig(), before = r.store.read(), op = { ...r.operation(), sameOrigin: true as const };
    r.decision.commit(op, () => true);
    const after = r.store.read();
    for (const id of [r.a, r.b]) expect(after.fleets.find(f => f.id === id)).toEqual(before.fleets.find(f => f.id === id));
    expect(after.revocationVersion).toBe(before.revocationVersion + 1);                                 // links re-authorize on the moved listener
    expect(r.decision.notices({ kind: "person", person: r.bob }, () => true).rows).toEqual([]);
    expect(r.decision.notices({ kind: "host" }, () => true).rows[0]!.fleets).toEqual([]);
    const s = await relocated();
    expect(() => s.decision.commit({ ...s.op, sameOrigin: true }, () => true, () => true)).toThrow("recovery");
  });
  it("a reservation per attempt: an abort burns its sequence; the head does not move until the decision", async () => {
    const r = await rig(), spki = r.decision.inspect().spkiSha256;
    expect(r.decision.reserveRelocation({ attempt: "one", from: FROM, to: TO, spki, at: 1 })).toBe(1);
    expect(r.decision.head()).toEqual({ operationId: null, revision: 0 });
    expect(r.decision.reserveRelocation({ attempt: "two", from: FROM, to: "https://127.0.0.1:19555", spki, at: 2 })).toBe(2);   // after an abort
    expect(() => r.decision.reserveRelocation({ attempt: "two", from: FROM, to: TO, spki, at: 3 })).toThrow();                 // one per attempt
    expect(() => r.decision.reserveRelocation({ attempt: "three", from: FROM, to: FROM, spki, at: 3 })).toThrow();
  });
});

it("M3932 slice2 member head skips only repeated pure decode", async () => {
  const r = await rig(), op = r.operation(); r.decision.commit(op, () => true);
  const raw = (r.db.prepare("SELECT body FROM hub_member_address_operations WHERE id=?").get(op.id) as {body:string}).body;
  const parse = vi.spyOn(JSON, "parse");
  try {
    for (let i=0;i<5;i++) expect(r.decision.head()).toEqual({operationId:op.id,revision:op.revision});
    expect(parse.mock.calls.filter(([value]) => value === raw)).toHaveLength(1);
    const changed=JSON.parse(raw); changed.revision++;
    r.db.prepare("UPDATE hub_member_address_operations SET body=? WHERE id=?").run(JSON.stringify(changed),op.id);
    expect(() => r.decision.head()).toThrow();
  } finally { parse.mockRestore(); }
});
it("M3932 slice2 member close clears the scalar slot and owning lookup is isolated", async () => {
  const r=await rig(),op=r.operation(); r.decision.commit(op,()=>true); const raw=(r.db.prepare("SELECT body FROM hub_member_address_operations WHERE id=?").get(op.id) as {body:string}).body;
  const first=r.decision.head();expect(Object.isFrozen(first)).toBe(true);
  expect(() => { (first as {revision:number}).revision=999; }).toThrow();
  const owning=r.decision.lookup(op.id)!;owning.revision=999;expect(r.decision.head().revision).toBe(op.revision);
  const parse=vi.spyOn(JSON,"parse");try{r.decision.close();r.decision.head();expect(parse.mock.calls.filter(([v])=>v===raw)).toHaveLength(1);}finally{parse.mockRestore();}
});

describe("M-5639: member address notices open-only 1,024 limit and 30-day retention", () => {
  const thirtyDays = 30 * 86_400_000;

  it("allows a new member address change when 1,024 all-read notices exist (within 30 days) and keeps committed-operation proofs", async () => {
    const r = await rig();
    const seed = r.operation();
    const insertOp = r.db.prepare("INSERT INTO hub_member_address_operations VALUES(?,?)");
    const insertNotice = r.db.prepare("INSERT INTO hub_member_address_notices VALUES(?,?,?)");
    const insertTarget = r.db.prepare("INSERT INTO hub_member_address_targets VALUES(?,?,?,?)");
    const seededIds: string[] = [];
    r.db.transaction(() => {
      for (let i = 1; i <= 1024; i++) {
        const id = randomUUID();
        seededIds.push(id);
        const op = { ...seed, id, revision: i + 10, expected: { ...seed.expected, revision: i + 9 }, at: r.clock.now };
        const body = canonicalArguments(op);
        insertOp.run(id, body);
        insertNotice.run(id, op.revision, body);
        insertTarget.run(id, "host", r.identity.hubId, "read");
        insertTarget.run(id, "person", personKeyString(r.admin), "read");
      }
    }).immediate();

    const fresh = r.operation();
    r.decision.commit(fresh, () => true);
    expect(r.decision.head()).toEqual({ operationId: fresh.id, revision: 1 });
    expect(r.decision.lookup(fresh.id)).toEqual(fresh);
    expect(r.decision.lookup(seededIds[0]!)).toMatchObject({ id: seededIds[0] });
    // Recent (<30d) all-read notices remain kept alongside the new one.
    expect(r.db.prepare("SELECT count(*) n FROM hub_member_address_notices").get()).toEqual({ n: 1025 });
  });

  it("blocks at 1,024 open notices (including partial reads and targetless rows) and unblocks once every recipient reads one", async () => {
    const r = await rig();
    const seed = r.operation();
    const insertOp = r.db.prepare("INSERT INTO hub_member_address_operations VALUES(?,?)");
    const insertNotice = r.db.prepare("INSERT INTO hub_member_address_notices VALUES(?,?,?)");
    const insertTarget = r.db.prepare("INSERT INTO hub_member_address_targets VALUES(?,?,?,?)");
    let firstId = "";
    r.db.transaction(() => {
      for (let i = 1; i <= 1024; i++) {
        const id = randomUUID();
        if (i === 1) firstId = id;
        const op = { ...seed, id, revision: i + 10, expected: { ...seed.expected, revision: i + 9 }, at: r.clock.now };
        const body = canonicalArguments(op);
        insertOp.run(id, body);
        insertNotice.run(id, op.revision, body);
        // Notice #1024 intentionally has no targets (corrupt): fails closed as open too.
        if (i < 1024) {
          insertTarget.run(id, "host", r.identity.hubId, "unread");
          insertTarget.run(id, "person", personKeyString(r.alice), "unread");
        }
      }
    }).immediate();

    expect(() => r.decision.commit(r.operation(), () => true)).toThrowError(expect.objectContaining({ code: "busy" }));
    // Partial read (alice only; host still unread) still counts as open.
    r.decision.acknowledge(firstId, { kind: "person", person: r.alice }, () => true);
    expect(() => r.decision.commit(r.operation(), () => true)).toThrowError(expect.objectContaining({ code: "busy" }));
    // Once host also acknowledges, notice #1 is finished -> open count is 1,023 -> commit succeeds.
    r.decision.acknowledge(firstId, { kind: "host" }, () => true);
    const committed = r.operation();
    r.decision.commit(committed, () => true);
    expect(r.decision.head()).toEqual({ operationId: committed.id, revision: 1 });
  });

  it("prunes all-read notices strictly past 30 days while keeping partial reads, exact 30-day boundary, and committed-operation proofs", async () => {
    const r = await rig();
    const op1 = r.operation();
    r.decision.commit(op1, () => true);

    // Partial read before 30 days: alice reads, admin/bob/host stay unread.
    r.decision.acknowledge(op1.id, { kind: "person", person: r.alice }, () => true);
    r.clock.now = op1.at + thirtyDays + 1;

    // Past 30 days, still unread by admin/bob/host -> MUST NOT be pruned.
    expect(r.decision.notices({ kind: "host" }, () => true).rows).toHaveLength(1);
    r.decision.acknowledge(op1.id, { kind: "person", person: r.admin }, () => true);
    r.decision.acknowledge(op1.id, { kind: "person", person: r.bob }, () => true);
    expect(r.decision.notices({ kind: "host" }, () => true).rows).toHaveLength(1);

    // Final acknowledge succeeds -> notice + targets deleted atomically, but committed-operation proof stays intact!
    r.decision.acknowledge(op1.id, { kind: "host" }, () => true);
    expect(r.db.prepare("SELECT * FROM hub_member_address_notices WHERE id=?").all(op1.id)).toEqual([]);
    expect(r.db.prepare("SELECT * FROM hub_member_address_targets WHERE notice_id=?").all(op1.id)).toEqual([]);
    expect(r.decision.lookup(op1.id)).toEqual(op1);
    expect(r.decision.head()).toEqual({ operationId: op1.id, revision: 1 });
    expect(() => r.decision.assertOperation(op1.id)).not.toThrow();

    // Exact 30-day boundary check on a second notice: kept at 30d, pruned at 30d + 1ms.
    const op2 = { ...r.operation(), at: r.clock.now };
    r.decision.commit(op2, () => true);
    r.decision.acknowledge(op2.id, { kind: "person", person: r.admin }, () => true);
    r.decision.acknowledge(op2.id, { kind: "host" }, () => true);

    r.clock.now = op2.at + thirtyDays;
    expect(r.decision.notices({ kind: "host" }, () => true).rows).toMatchObject([{ id: op2.id, state: "read" }]);
    r.clock.now = op2.at + thirtyDays + 1;
    expect(r.decision.notices({ kind: "host" }, () => true).rows).toEqual([]);
    expect(r.db.prepare("SELECT * FROM hub_member_address_notices WHERE id=?").all(op2.id)).toEqual([]);
    expect(r.decision.lookup(op2.id)).toEqual(op2);
    expect(r.decision.head()).toEqual({ operationId: op2.id, revision: 2 });

    // Fail-closed retention: malformed JSON body, operation-proof mismatch, and missing person target are never pruned.
    const corruptJsonId = randomUUID();
    const mismatchId = randomUUID();
    const missingPersonId = randomUUID();
    const oldOp = { ...r.operation(), id: mismatchId, revision: 901, expected: { ...r.operation().expected, revision: 900 }, at: op1.at };
    const missingOp = { ...r.operation(), id: missingPersonId, revision: 902, expected: { ...r.operation().expected, revision: 901 }, at: op1.at };
    r.db.transaction(() => {
      r.db.prepare("INSERT INTO hub_member_address_notices VALUES(?,?,?)").run(corruptJsonId, 900, "{bad-json");
      r.db.prepare("INSERT INTO hub_member_address_targets VALUES(?,?,?,?)").run(corruptJsonId, "host", r.identity.hubId, "read");
      r.db.prepare("INSERT INTO hub_member_address_targets VALUES(?,?,?,?)").run(corruptJsonId, "person", personKeyString(r.admin), "read");

      r.db.prepare("INSERT INTO hub_member_address_operations VALUES(?,?)").run(mismatchId, canonicalArguments({ ...oldOp, at: r.clock.now }));
      r.db.prepare("INSERT INTO hub_member_address_notices VALUES(?,?,?)").run(mismatchId, 901, canonicalArguments(oldOp));
      r.db.prepare("INSERT INTO hub_member_address_targets VALUES(?,?,?,?)").run(mismatchId, "host", r.identity.hubId, "read");
      r.db.prepare("INSERT INTO hub_member_address_targets VALUES(?,?,?,?)").run(mismatchId, "person", personKeyString(r.admin), "read");

      r.db.prepare("INSERT INTO hub_member_address_operations VALUES(?,?)").run(missingPersonId, canonicalArguments(missingOp));
      r.db.prepare("INSERT INTO hub_member_address_notices VALUES(?,?,?)").run(missingPersonId, 902, canonicalArguments(missingOp));
      r.db.prepare("INSERT INTO hub_member_address_targets VALUES(?,?,?,?)").run(missingPersonId, "host", r.identity.hubId, "read");
    }).immediate();
    // Trigger prune via commit; none of the three corrupt/incomplete rows may be deleted or crash pruning.
    const op3 = { ...r.operation(), at: r.clock.now };
    r.decision.commit(op3, () => true);
    for (const id of [corruptJsonId, mismatchId, missingPersonId]) {
      expect(r.db.prepare("SELECT id FROM hub_member_address_notices WHERE id=?").get(id)).toEqual({ id });
    }
  });

  it("a failed audit on the final acknowledge rolls back both the read update and pruning", async () => {
    const r = await rig();
    const op = r.operation();
    r.decision.commit(op, () => true);
    r.decision.acknowledge(op.id, { kind: "person", person: r.alice }, () => true);
    r.decision.acknowledge(op.id, { kind: "person", person: r.admin }, () => true);
    r.decision.acknowledge(op.id, { kind: "person", person: r.bob }, () => true);
    r.clock.now = op.at + thirtyDays + 1;

    r.audit.mockImplementationOnce(() => { throw Error("audit failed"); });
    expect(() => r.decision.acknowledge(op.id, { kind: "host" }, () => true)).toThrow("audit failed");
    expect(r.db.prepare("SELECT id FROM hub_member_address_notices WHERE id=?").get(op.id)).toEqual({ id: op.id });
    expect(r.db.prepare("SELECT state FROM hub_member_address_targets WHERE notice_id=? AND kind='host'").get(op.id)).toEqual({ state: "unread" });
    expect(() => r.decision.notices({ kind: "host" }, () => true)).toThrow("uncertain");
  });
});
