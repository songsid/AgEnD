/** Real cutover/SQL/audit/transport; synthetic expiry rows, no settlement effects or runtime activation. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as protocol from "../src/hub/owner-protocol.js";
import * as identity from "../src/hub/identity.js";
import { installOwnedFacts, ownedFact, usesOwnedFacts } from "../src/hub/owned-facts.js";
import { readHubSessionEpoch } from "../src/hub/session-epoch.js";
import { hubSessionLimits } from "../src/hub/session-limits.js";
import { createHubGroupPolicyStore } from "../src/hub/group-policy/store.js";
import { createHubDirectorySettingsDecision, HUB_DIRECTORY_SETTINGS_MIGRATION } from "../src/hub/settings-directory-decision.js";
import { HUB_MEMBER_ADDRESS_MIGRATION } from "../src/hub/settings-member-address-decision.js";
import { HUB_WEB_ADDRESS_MIGRATION } from "../src/hub/settings-web-address-decision.js";
import Database from "better-sqlite3";
import { randomBytes, randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyHubMigrations, bindHubInstance } from "../src/hub/db.js";
import { createHubAudit } from "../src/hub/audit/index.js";
import { HubTransportStore } from "../src/hub/store.js";
import { createHubRoleCutover } from "../src/hub/roles/cutover.js";
import { createHubRoleAuthorizationClock } from "../src/hub/roles/clock.js";
import * as cutoverMarker from "../src/hub/roles/cutover-marker.js";
import * as cutoverClockFacts from "../src/hub/roles/cutover-clock-facts.js";
import { createHubManagementAuthority } from "../src/hub/roles/authority.js";
import { createHubCanonicalPolicyReader } from "../src/hub/roles/read.js";
import { createHubDirectoryAdmission } from "../src/hub/directory/admission.js";
import { roleCutoverLegacyPlan } from "./support/hub-role-cutover-plan.js";
const dbs: Database.Database[] = [];
afterEach(() => { vi.restoreAllMocks(); for (const db of dbs.splice(0)) db.close(); });
function fixture(file = ":memory:") {
  const db = new Database(file); dbs.push(db); db.pragma("foreign_keys=ON");
  const hubId = randomUUID(), root = { realm: "corp", objectId: randomUUID() }, migrations = roleCutoverLegacyPlan(hubId);
  let at = 100, live = true, floor = 0;
  applyHubMigrations(db, migrations); bindHubInstance(db, hubId, "new", at);
  db.prepare("UPDATE hub_group_policy SET body=json_set(body,'$.revision',7)").run();
  const audit = createHubAudit({ db, contentKey: randomBytes(32), now: () => at });
  const transport = new HubTransportStore(db, { floor: { read: () => floor, raise: value => { floor = value; } },
    appendAudit(event, tx) { audit.appendInTransaction(event, tx); } }); transport.initialize();
  expect(createHubRoleCutover({ db, hubId, root, realm: "corp", generation: "g1", migrations, transport,
    current: () => live, now: () => at, refreshAuthorization() {} }).migrate()).toMatchObject({ ok: true, changed: true });
  const options = { db, hubId, root, realm: "corp", generation: "g1", transport, current: () => live, now: () => at };
  const clock = createHubRoleAuthorizationClock(options);
  const term = (settledAt: number) => db.prepare("INSERT INTO hub_role_expiry_terms VALUES(?,?,?,?,?)")
    .run(randomUUID(), randomUUID(), settledAt, randomUUID(), settledAt);
  return { db, hubId, root, options, clock, audit, transport, term, time: (value: number) => { at = value; }, stop: () => { live = false; },
    raiseFloor: () => { floor++; } };
}
describe("S129 real authorization clock floors", () => {
  it("M3923 reuses only pure marker decoding while both transport observations stay fresh", () => {
    const w = fixture(), parse = vi.spyOn(cutoverMarker, "parseHubRoleCutoverMarker");
    const scalar = vi.spyOn(w.transport, "readVersion"), clock = createHubRoleAuthorizationClock(w.options);
    clock.assertAuthorizationTime(); clock.assertAuthorizationTime();
    expect(scalar).toHaveBeenCalledTimes(4);
    expect(parse).toHaveBeenCalledTimes(1);
  });
  it("M3923 owns one marker codec slot per clock rather than sharing a successful clock result", () => {
    const w = fixture(), parse = vi.spyOn(cutoverMarker, "parseHubRoleCutoverMarker");
    const first = createHubRoleAuthorizationClock(w.options), second = createHubRoleAuthorizationClock(w.options);
    first.assertAuthorizationTime(); first.assertAuthorizationTime(); second.assertAuthorizationTime();
    expect(parse).toHaveBeenCalledTimes(2);
  });
  it("M3923 a memo hit still independently confirms a same-length marker changed by the clock callback", () => {
    const w = fixture(); let replace = false;
    const clock = createHubRoleAuthorizationClock({ ...w.options, now() {
      if (replace) {
        replace = false;
        const raw = (w.db.prepare("SELECT body FROM hub_role_cutover").get() as { body: string }).body;
        const marker = JSON.parse(raw); marker.auditId = randomUUID(); const changed = JSON.stringify(marker);
        expect(changed.length).toBe(raw.length);
        w.db.prepare("UPDATE hub_role_cutover SET body=?").run(changed);
      }
      return 100;
    } });
    clock.assertAuthorizationTime(); replace = true;
    expect(() => clock.assertAuthorizationTime()).toThrow("unavailable");
  });
  it("M3923 a successful decode remains reusable after a malformed same-length miss", () => {
    const w = fixture(), parse = vi.spyOn(cutoverMarker, "parseHubRoleCutoverMarker");
    const clock = createHubRoleAuthorizationClock(w.options);
    const raw = (w.db.prepare("SELECT body FROM hub_role_cutover").get() as { body: string }).body;
    clock.assertAuthorizationTime();
    w.db.prepare("UPDATE hub_role_cutover SET body=?").run("[" + raw.slice(1));
    expect(() => clock.assertAuthorizationTime()).toThrow("unavailable");
    w.db.prepare("UPDATE hub_role_cutover SET body=?").run(raw);
    expect(() => clock.assertAuthorizationTime()).not.toThrow();
    expect(parse).toHaveBeenCalledTimes(2);
  });
  it("M3923 close clears the slot, the old clock refuses, and a new clock starts with a miss", () => {
    const w = fixture(), parse = vi.spyOn(cutoverMarker, "parseHubRoleCutoverMarker");
    const factory = cutoverClockFacts.createHubRoleCutoverClockFacts;
    const closes: ReturnType<typeof vi.fn>[] = [];
    vi.spyOn(cutoverClockFacts, "createHubRoleCutoverClockFacts").mockImplementation(() => {
      const facts = factory(), close = vi.fn(() => facts.close()); closes.push(close);
      return { read: facts.read, close };
    });
    const clock = createHubRoleAuthorizationClock(w.options);
    clock.assertAuthorizationTime(); clock.assertAuthorizationTime();
    expect(parse).toHaveBeenCalledTimes(1);
    clock.close(); expect(closes[0]).toHaveBeenCalledTimes(1);
    expect(() => clock.assertAuthorizationTime()).toThrow("unavailable");
    expect(parse).toHaveBeenCalledTimes(1);
    createHubRoleAuthorizationClock(w.options).assertAuthorizationTime();
    expect(parse).toHaveBeenCalledTimes(2);
  });
  it("M3878 production clock uses two fresh scalar reads, not the owning transport read", () => {
    const w = fixture(); expect(typeof w.transport.readVersion).toBe("function");
    const full = vi.spyOn(w.transport, "read"), scalar = vi.spyOn(w.transport, "readVersion");
    const clock = createHubRoleAuthorizationClock(w.options);
    expect(() => clock.assertAuthorizationTime()).not.toThrow();
    expect(full).not.toHaveBeenCalled(); expect(scalar).toHaveBeenCalledTimes(2);
  });
  it.each(["read", "readVersion"] as const)("M3878 fences replacement of the %s method even when the captured reader remains valid", method => {
    const w = fixture(), original = w.transport[method].bind(w.transport);
    Object.defineProperty(w.transport, method, { value: original, configurable: true });
    expect(() => w.clock.assertAuthorizationTime()).toThrow("unavailable");
  });
  it("M3878 confirmation re-reads the independent transport floor after the clock callback", () => {
    const w = fixture();
    const clock = createHubRoleAuthorizationClock({ ...w.options, now: () => { w.raiseFloor(); return 100; } });
    expect(() => clock.assertAuthorizationTime()).toThrow("unavailable");
    expect(() => w.transport.readVersion()).toThrow("uncertain");
  });
  it("M3878 read-only fake ports retain the original full-reader fallback", () => {
    const w = fixture(), read = vi.fn(w.transport.read.bind(w.transport));
    const clock = createHubRoleAuthorizationClock({ ...w.options, transport: { read } });
    expect(() => clock.assertAuthorizationTime()).not.toThrow(); expect(read).toHaveBeenCalledTimes(2);
  });
  it("accepts the actual cutover at its exact time without reading resource effects or rewriting SQL", () => {
    const w = fixture(), before = w.db.serialize();
    expect(() => w.clock.assertAuthorizationTime()).not.toThrow(); expect(w.db.serialize()).toEqual(before);
  });
  it("refuses a cutover-time rollback even when no expiry has ever settled, including after reopen", () => {
    const w = fixture(); w.time(99);
    expect(() => w.clock.assertAuthorizationTime()).toThrow();
    expect(() => createHubRoleAuthorizationClock(w.options).assertAuthorizationTime()).toThrow();
    w.time(100); expect(() => createHubRoleAuthorizationClock(w.options).assertAuthorizationTime()).not.toThrow();
  });
  it("retains the later expiry clock floor across audit retention and reopen", () => {
    const w = fixture(); w.term(200); w.time(200); expect(() => w.clock.assertAuthorizationTime()).not.toThrow();
    w.time(2 * 86_400_000); expect(w.audit.purge({ contentDays: 1, eventDays: 1 }).events).toBeGreaterThan(0); w.time(199);
    expect(() => createHubRoleAuthorizationClock(w.options).assertAuthorizationTime()).toThrow();
    w.time(200); expect(() => createHubRoleAuthorizationClock(w.options).assertAuthorizationTime()).not.toThrow();
  });
  it.each(["missing", "corrupt", "old-digest", "converted-digest", "foreign-hub", "foreign-root", "inventory", "transport-marker", "authorization-marker", "writer-schema", "expiry-schema"] as const)(
    "refuses %s marker/registry state without writes", mode => {
      const w = fixture();
      if (mode === "missing") w.db.exec("DELETE FROM hub_role_cutover");
      else if (mode === "corrupt") w.db.prepare("UPDATE hub_role_cutover SET body='bad'").run();
      else if (mode === "writer-schema" || mode === "expiry-schema") w.db.prepare("DELETE FROM hub_schema WHERE component=?").run(mode === "writer-schema" ? "roles-writer" : "roles-expiry");
      else {
        const m = JSON.parse((w.db.prepare("SELECT body FROM hub_role_cutover").get() as { body: string }).body);
        if (mode === "old-digest") m.oldDigest = "0".repeat(64);
        if (mode === "converted-digest") m.roleDigest = "0".repeat(64);
        if (mode === "foreign-hub") m.hubId = randomUUID();
        if (mode === "foreign-root") m.root.objectId = randomUUID();
        if (mode === "inventory") m.inventory.digest = "0".repeat(64);
        if (mode === "transport-marker") m.transportRevision++;
        if (mode === "authorization-marker") m.authorizationVersion++;
        w.db.prepare("UPDATE hub_role_cutover SET body=?").run(JSON.stringify(m));
      }
      const before = w.db.serialize(); expect(() => w.clock.assertAuthorizationTime()).toThrow(); expect(w.db.serialize()).toEqual(before);
    });
  it("keeps the historical marker after legitimate policy edits and a directory-generation rebind", () => {
    const w = fixture(), p = JSON.parse((w.db.prepare("SELECT body FROM hub_group_policy").get() as { body: string }).body);
    p.revision++; p.rolesActive = false; p.generation = "g2";
    w.db.prepare("UPDATE hub_group_policy SET body=?").run(JSON.stringify(p));
    expect(() => w.clock.assertAuthorizationTime()).toThrow();
    expect(() => createHubRoleAuthorizationClock({ ...w.options, generation: "g2" }).assertAuthorizationTime()).not.toThrow();
  });
  it.each(["floor", "version", "policy-revision", "owner", "lifetime", "close", "invalid-time"] as const)("refuses %s loss", mode => {
    const w = fixture();
    if (mode === "floor") w.raiseFloor();
    if (mode === "version") w.db.prepare("UPDATE hub_transport_state SET state=json_set(state,'$.revocationVersion',0)").run();
    if (mode === "policy-revision") w.db.prepare("UPDATE hub_group_policy SET body=json_set(body,'$.revision',1)").run();
    if (mode === "owner") w.db.prepare("UPDATE hub_instance SET hub_id=?").run(randomUUID());
    if (mode === "lifetime") w.stop();
    if (mode === "close") w.clock.close();
    if (mode === "invalid-time") w.time(NaN);
    expect(() => w.clock.assertAuthorizationTime()).toThrow();
  });
  it("refuses a substituted transport reader even if it returns the same valid state", () => {
    const w = fixture(), original = w.transport.read; w.transport.read = original.bind(w.transport);
    try { expect(() => w.clock.assertAuthorizationTime()).toThrow(); } finally { w.transport.read = original; }
  });
  it.each(["policy", "owner", "marker", "settled", "transport"] as const)("refuses %s replacement inside the clock callback", mode => {
    const w = fixture(); let changed = false;
    const clock = createHubRoleAuthorizationClock({ ...w.options, now() {
      if (!changed) {
        changed = true;
        if (mode === "policy") w.db.prepare("UPDATE hub_group_policy SET body=json_set(body,'$.rolesActive',json('false'))").run();
        if (mode === "owner") w.db.prepare("UPDATE hub_instance SET hub_id=?").run(randomUUID());
        if (mode === "marker") w.db.exec("DELETE FROM hub_role_cutover");
        if (mode === "settled") w.term(200);
        if (mode === "transport") w.db.prepare("UPDATE hub_transport_state SET state=json_set(state,'$.revocationVersion',0)").run();
      }
      return 100;
    } });
    expect(() => clock.assertAuthorizationTime()).toThrow(); expect(changed).toBe(true);
  });
  it("retires an actual issuer proof on a new persisted floor without reviving that proof when time recovers", async () => {
    const w = fixture(), reads = createHubDirectoryAdmission(() => true);
    const authority = createHubManagementAuthority({ root: w.root, policy: createHubCanonicalPolicyReader(w.options),
      directory: { realm: "corp", async checkEligibility(who) { return { eligible: true, person: { key: who, login: "root", dn: "synthetic", groups: [] } }; } },
      reads, current: w.options.current, version: () => w.transport.read().revocationVersion,
      assertAuthorizationTime: w.clock.assertAuthorizationTime, now: w.options.now, elapsedNow: () => 0 });
    const proof = await authority.requireJoinIssuer(w.root, { requestId: "real-clock", current: () => true });
    w.term(200); w.time(199); expect(() => proof.assertCurrent()).toThrow();
    w.time(200); expect(() => proof.assertCurrent()).toThrow();
    expect((await authority.requireJoinIssuer(w.root, { requestId: "fresh-clock", current: () => true })).source).toBe("roles");
    authority.close(); await reads.drain();
  });
});

describe("owned Hub authority facts", () => {
  function owned(file?: string) {
    const w = fixture(file), { db, transport, hubId } = w;
    for (const migration of [HUB_DIRECTORY_SETTINGS_MIGRATION, HUB_WEB_ADDRESS_MIGRATION, HUB_MEMBER_ADDRESS_MIGRATION]) migration.up(db);
    let held = true;
    const lease = { home: "", held: () => held, release() { held = false; } };
    vi.spyOn(protocol, "ownsHubTransport").mockReturnValue(true);
    transport.enableOwnedReads(lease);
    installOwnedFacts(db, lease);
    expect(usesOwnedFacts(db)).toBe(true);
    const decision = createHubDirectorySettingsDecision({ db, transport, hubId });
    const group = createHubGroupPolicyStore({
      ...w.options, current: () => decision.inspect().directoryEpoch === 0,
      directory: { realm: "corp" } as never, audit: w.audit,
      roles: { root: w.root, assertAuthorizationTime: w.clock.assertAuthorizationTime },
    });
    return { ...w, lease, decision, policy: () => group.authorizationPolicy!() };
  }

  it("keeps a frozen policy and hash until a local write, and checks clock bounds every time", () => {
    const w = owned();
    const initial = w.policy(), before = w.decision.inspect();
    expect(Object.isFrozen(initial.policy)).toBe(true);
    const copy = vi.spyOn(globalThis, "structuredClone");
    const hash = vi.spyOn(identity, "sha256");
    for (let i = 0; i < 10; i++) expect(w.policy()).toBe(initial);
    expect(copy).not.toHaveBeenCalled();
    expect(hash).not.toHaveBeenCalled();
    w.db.prepare("UPDATE hub_group_policy SET body=json_set(body,'$.revision',99)").run();
    expect(w.policy().policy.revision).toBe(99);
    expect(w.decision.inspect().policySha).not.toBe(before.policySha);
    w.term(101);
    expect(w.policy).toThrow();
  });

  // Each case commits exactly one table change. A second trigger must not mask a missing one.
  it.each([
    ["hub_settings_head", "UPDATE hub_settings_head SET directory_epoch=1"],
    ["hub_settings_operations", "INSERT INTO hub_settings_operations VALUES('test','{}')"],
    ["hub_directory_epoch", "UPDATE hub_directory_epoch SET epoch=1"],
    ["hub_session_limits", "UPDATE hub_session_limits SET idle_minutes=15, revision=2"],
    ["hub_web_address_head", "UPDATE hub_web_address_head SET revision=1"],
    ["hub_web_address_operations", "INSERT INTO hub_web_address_operations VALUES('test','{}')"],
    ["hub_member_address_head", "UPDATE hub_member_address_head SET revision=1"],
    ["hub_member_address_operations", "INSERT INTO hub_member_address_operations VALUES('test','{}')"],
    ["hub_group_policy", "UPDATE hub_group_policy SET body=json_set(body,'$.revision',99)"],
    ["hub_schema", "UPDATE hub_schema SET version=version+1 WHERE component='roles-cutover'"],
    ["hub_role_cutover", "UPDATE hub_role_cutover SET body='{}'"],
    ["hub_role_expiry_terms", "INSERT INTO hub_role_expiry_terms VALUES('test','term',101,'event',101)"],
    ["hub_instance", "UPDATE hub_instance SET created_at=created_at+1"],
  ])("reloads after a committed local write to %s", (table, write) => {
    const { db, decision } = owned();
    if (table === "hub_session_limits") {
      db.exec("INSERT INTO hub_session_limits VALUES(1,120,60,1,100)");
      expect(hubSessionLimits(db).idleMs).toBe(60 * 60_000);
    }
    if (table === "hub_settings_head") expect(decision.inspect().directoryEpoch).toBe(0);

    const query = db.prepare(`SELECT * FROM ${table}`);
    const read = ownedFact(db, () => query.all());
    const before = read();
    expect(read()).toBe(before);
    expect(db.transaction(() => db.prepare(write).run().changes)()).toBe(1);

    if (table === "hub_session_limits") expect(hubSessionLimits(db).idleMs).toBe(15 * 60_000);
    // A settings head ahead of the session epoch must fail the conflict fence immediately.
    if (table === "hub_settings_head") expect(() => decision.inspect()).toThrow();
    const after = read();
    expect(after).not.toEqual(before);
    expect(after).toEqual(query.all());
    expect(read()).toBe(after);
  });

  it("does not lend session limits or publish an uncommitted setting", () => {
    const { db } = owned();
    const first = hubSessionLimits(db);
    expect(readHubSessionEpoch(db)).toBe(0);
    expect(() => db.transaction(() => {
      db.exec("INSERT INTO hub_session_limits VALUES(1,60,15,1,100); UPDATE hub_directory_epoch SET epoch=1");
      expect(hubSessionLimits(db).idleMs).toBe(900000);
      expect(readHubSessionEpoch(db)).toBe(1);
      throw Error("rollback");
    })()).toThrow("rollback");
    expect(hubSessionLimits(db)).toEqual(first);
    expect(readHubSessionEpoch(db)).toBe(0);
    db.exec("UPDATE hub_directory_epoch SET epoch=2");
    expect(readHubSessionEpoch(db)).toBe(2);
  });

  it("retires cached session facts after a commit from another connection", () => {
    const dir = mkdtempSync(join(tmpdir(), "owned-facts-"));
    try {
      const file = join(dir, "hub.sqlite");
      const w = owned(file);
      expect(readHubSessionEpoch(w.db)).toBe(0);
      const other = new Database(file);
      try { other.exec("UPDATE hub_directory_epoch SET epoch=2"); }
      finally { other.close(); }
      expect(() => readHubSessionEpoch(w.db)).toThrow();
      expect(() => hubSessionLimits(w.db)).toThrow();
    } finally {
      for (const db of dbs.splice(0)) db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fences even cached session facts when ownership is lost", () => {
    const w = owned();
    w.policy();
    expect(readHubSessionEpoch(w.db)).toBe(0);
    w.lease.release();
    expect(w.policy).toThrow();
    expect(() => readHubSessionEpoch(w.db)).toThrow();
  });

  it("rechecks the marker even when a clock callback changes it", () => {
    const w = owned();
    let change = false;
    const clock = createHubRoleAuthorizationClock({ ...w.options, now() {
      if (change) w.db.prepare("UPDATE hub_role_cutover SET body=json_set(body,'$.auditId',?)").run(randomUUID());
      return 100;
    } });
    clock.assertAuthorizationTime();
    change = true;
    expect(() => clock.assertAuthorizationTime()).toThrow();
  });

  it("refuses a clock setback even on a policy hit", () => {
    const w = owned();
    w.time(200);
    w.policy();
    w.time(150);
    expect(w.policy).toThrow();
    w.time(199);
    expect(w.policy).toThrow();
    w.time(200);                     // M-5955: at the latest time used, it goes on by itself (it used to refuse until a restart)
    expect(w.policy).not.toThrow();
    w.time(300);
    expect(w.policy).not.toThrow();
  });

  it("M-5955: after a restart, a clock behind a persisted floor is refused and named, with the time it has to reach", () => {
    const w = fixture(), behind = vi.fn(), clock = createHubRoleAuthorizationClock({ ...w.options, behind });
    clock.assertAuthorizationTime(); w.term(200); w.time(150);
    expect(() => clock.assertAuthorizationTime()).toThrow("unavailable");
    expect(behind.mock.calls).toEqual([[150, 200]]);
    w.time(200); expect(() => clock.assertAuthorizationTime()).not.toThrow();
    expect(behind).toHaveBeenCalledTimes(1);
  });
});
