import { afterEach, describe, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { randomBytes } from "node:crypto";
import { applyHubMigrations } from "../src/hub/db.js";
import { createHubAudit, HUB_AUDIT_MIGRATION } from "../src/hub/audit/index.js";
import { createHubGroupPolicyStore, groupPolicyMigration } from "../src/hub/group-policy/store.js";
import { createHubGroupResources, HUB_GROUP_RESOURCES_MIGRATION, type HubGroupResource } from "../src/hub/group-policy/resources.js";
import type { HubDirectory } from "../src/hub/directory/types.js";
import type { PolicyGroupFacts } from "../src/hub/directory/groups.js";
const owner = { realm: "example", objectId: "11111111-1111-4111-8111-111111111111" }, group = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", other = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const resource: HubGroupResource = { kind: "exposure", id: "exposure-1", revision: 3, owner };
const databases: Database.Database[] = [];
afterEach(() => databases.splice(0).forEach(db => db.close()));
function fixture() {
  const db = new Database(":memory:"); databases.push(db); db.pragma("foreign_keys=ON");
  applyHubMigrations(db, [HUB_AUDIT_MIGRATION, groupPolicyMigration("hub-1", "example", "generation-1"), HUB_GROUP_RESOURCES_MIGRATION]);
  const audit = createHubAudit({ db, contentKey: randomBytes(32), now: () => 100 });
  const read = vi.fn(async (): Promise<PolicyGroupFacts> => ({ kind: "complete", person: owner, groups: [group], observedAt: 100 }));
  const append = vi.fn((...args: Parameters<typeof audit.appendInTransaction>) => audit.appendInTransaction(...args));
  let live = true;
  const current = () => live;
  const policy = createHubGroupPolicyStore({ db, hubId: "hub-1", realm: "example", generation: "generation-1", directory: {
    realm: "example", groupPolicy: "ad-direct-guid", readPolicyGroups: read,
  } as unknown as HubDirectory, audit, current, now: () => 100 });
  const resources = createHubGroupResources({ db, policy, audit: { appendInTransaction: append }, current, now: () => 100 });
  const ctx = { requestId: "request-1", current: () => true };
  const enable = () => policy.replace({ ...policy.read(), state: "enabled", groups: [{ group: { realm: "example", objectId: group }, dn: "CN=Owners,DC=example,DC=test", allow: ["ask_agents", "publish_agents", "pair_fleet"], maxFleets: 1 }] }, owner, ctx);
  const negative = () => read.mockResolvedValueOnce({ kind: "complete", person: owner, groups: [other], observedAt: 100 });
  return { db, policy, resources, audit, append, read, ctx, enable, negative, stop: () => { live = false; } };
}
function held<T>() { let resolve!: (v: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }
const events = (db: Database.Database) => db.prepare("SELECT body FROM hub_group_resource_events ORDER BY rowid").all() as { body: string }[];

describe("group-derived resource suspension, separate from underlying consent and grants", () => {
  it("shares 32 physical eligibility slots across resource views, membership and welcome reads", async () => {
    const f = fixture(), release = held<boolean>(); let entered = 0;
    const items = Array.from({ length: 33 }, (_, i): HubGroupResource => ({ kind: "fleet", id: `manual-${i}`, revision: 1,
      owner: { realm: owner.realm, objectId: `${String(i).padStart(8, "0")}-1111-4111-8111-111111111111` } }));
    items.forEach(item => f.resources.captureManual(item, f.ctx)); f.enable();
    const directory = { async checkEligibility(key: typeof owner) { entered++; await release.promise;
      return { eligible: true as const, person: { key, login: "fake", dn: "CN=Fake,DC=example,DC=test", groups: [] } }; } };
    const view = () => createHubGroupResources({ db: f.db, policy: f.policy, audit: f.audit, current: () => true, directory, now: () => 100 });
    const work = items.slice(0, 32).map(item => view().check(item, f.ctx));
    let extraResult: unknown; const extra = view().check(items[32]!, f.ctx).then(value => { extraResult = value; });
    const checked = f.policy.check(items[32]!.owner, "ask_agents", f.ctx).catch(error => error);
    const described = f.policy.describe(items[32]!.owner, f.ctx).catch(error => error);
    try {
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(entered).toBe(32); expect(extraResult).toEqual({ outcome: "held" });
      expect(await checked).toBeInstanceOf(Error); expect(await described).toBeInstanceOf(Error); expect(f.read).not.toHaveBeenCalled();
      expect(f.db.prepare("SELECT count(*) n FROM hub_group_resources WHERE state='active' AND revision=1").get()).toEqual({ n: 33 });
    } finally { release.resolve(true); await Promise.all([...work, extra, checked, described]); }
    expect(await Promise.all(work)).toEqual(Array.from({ length: 32 }, () => ({ outcome: "allow" })));
    await expect(view().check(items[32]!, f.ctx)).resolves.toEqual({ outcome: "allow" }); expect(entered).toBe(33);
  });
  it("grandfathers only a pre-enable exact manual revision; other revisions and new manual capture refuse", async () => {
    const f = fixture(); f.resources.captureManual(resource, f.ctx); f.enable(); f.negative();
    expect(await f.resources.check(resource, f.ctx)).toEqual({ outcome: "allow" }); expect(f.read).not.toHaveBeenCalled();
    await expect(f.resources.check({ ...resource, revision: 4 }, f.ctx)).rejects.toThrow("group_policy_invalid");
    expect(() => f.resources.captureManual({ ...resource, revision: 4 }, f.ctx)).toThrow("group_policy_invalid");
    expect(f.resources.read(resource)).toMatchObject({ source: "manual", state: "active", revision: 1 });
  });
  it("grandfathering preserves membership exemption but an explicit deny suspends the exact manual revision", async () => {
    const f = fixture(); f.resources.captureManual(resource, f.ctx); f.enable();
    f.policy.replace({ ...f.policy.read(), groups: [] }, owner, f.ctx);
    expect(await f.resources.check(resource, f.ctx)).toEqual({ outcome: "allow" });
    f.policy.replace({ ...f.policy.read(), denies: [{ person: owner, deny: ["publish_agents"] }] }, owner, f.ctx);
    expect(await f.resources.check(resource, f.ctx)).toEqual({ outcome: "deny" });
    expect(f.resources.read(resource)).toMatchObject({ source: "manual", state: "suspended", revision: 2 });
    expect(await f.resources.resume(resource, owner, f.ctx)).toEqual({ outcome: "deny" });
    f.policy.replace({ ...f.policy.read(), denies: [] }, owner, f.ctx);
    expect(await f.resources.check(resource, f.ctx)).toEqual({ outcome: "resume-required" });
    expect(await f.resources.resume(resource, owner, f.ctx)).toEqual({ outcome: "allow" });
    expect(f.resources.read(resource)).toMatchObject({ source: "manual", state: "active", revision: 3 });
    expect(f.read).not.toHaveBeenCalled();
  });
  it("refuses lifecycle revision overflow before changing the record", async () => {
    const f = fixture(); f.enable(); await f.resources.register(resource, f.ctx);
    f.db.prepare("UPDATE hub_group_resources SET revision=?").run(Number.MAX_SAFE_INTEGER);
    f.negative(); await expect(f.resources.check(resource, f.ctx)).rejects.toThrow("group_policy_conflict");
    expect(f.resources.read(resource)).toMatchObject({ state: "active", revision: Number.MAX_SAFE_INTEGER });
  });
  it("cannot grandfather an asker or change the immutable resource owner", async () => {
    const f = fixture();
    expect(() => f.resources.captureManual({ ...resource, kind: "asker" }, f.ctx)).toThrow("group_policy_invalid");
    f.resources.captureManual(resource, f.ctx);
    expect(() => f.resources.read({ ...resource, owner: { ...owner, objectId: other } })).toThrow("group_policy_unavailable");
    f.enable(); await expect(f.resources.register({ ...resource, kind: "asker", owner: { ...owner, realm: "foreign" } }, f.ctx)).rejects.toThrow("group_policy_invalid");
  });
  it.each(["exposure", "fleet", "asker"] as const)("freshly checks the %s capability and audits each automatic allowance", async kind => {
    const f = fixture(); f.enable(); const r = { ...resource, kind };
    await f.resources.register(r, f.ctx); expect(await f.resources.check(r, f.ctx)).toMatchObject({ outcome: "allow" });
    expect(f.read).toHaveBeenCalledTimes(2);
    const cap = kind === "fleet" ? "pair-fleet" : kind === "exposure" ? "publish-agents" : "ask-agents";
    expect(f.db.prepare("SELECT COUNT(*) n FROM hub_audit WHERE action=?").get(`group-policy.${cap}`)).toEqual({ n: 2 });
    expect(f.audit.verifyChain()).toMatchObject({ ok: true, checked: 4 });
    expect(events(f.db).map(e => JSON.parse(e.body).payload)).toEqual([{ source: "group" }]);
  });
  it("refuses duplicate provenance, corrupt rows and stale resource owners rather than resetting them", async () => {
    const f = fixture(); f.enable(); await f.resources.register(resource, f.ctx);
    await expect(f.resources.register(resource, f.ctx)).rejects.toThrow("group_policy_conflict");
    f.db.prepare("UPDATE hub_group_resources SET body='{}'").run();
    expect(() => f.resources.read(resource)).toThrow();
  });
  it("does not register provenance without fresh group allowance or before enabling", async () => {
    const f = fixture(); await expect(f.resources.register(resource, f.ctx)).rejects.toThrow("group_policy_invalid");
    f.enable(); f.negative(); await expect(f.resources.register(resource, f.ctx)).rejects.toThrow("group_policy_unavailable");
    expect(f.resources.read(resource)).toBeNull(); expect(events(f.db)).toEqual([]);
  });
  it("denies unknown reads without state mutation; a complete negative suspends and restoration requires explicit resume", async () => {
    const f = fixture(); f.enable(); await f.resources.register(resource, f.ctx);
    const before = f.resources.read(resource), auditBefore = events(f.db).length;
    f.read.mockResolvedValueOnce({ kind: "unknown" });
    expect(await f.resources.check(resource, f.ctx)).toMatchObject({ outcome: "held" });
    expect(f.resources.read(resource)).toEqual(before); expect(events(f.db)).toHaveLength(auditBefore);
    expect(await f.resources.check(resource, f.ctx)).toMatchObject({ outcome: "allow" });
    f.negative(); expect(await f.resources.check(resource, f.ctx)).toMatchObject({ outcome: "deny" });
    expect(f.resources.read(resource)).toMatchObject({ state: "suspended", revision: 2 });
    expect(await f.resources.check(resource, f.ctx)).toMatchObject({ outcome: "resume-required" });
    expect(await f.resources.resume(resource, owner, f.ctx)).toMatchObject({ outcome: "allow" });
    expect(f.resources.read(resource)).toMatchObject({ state: "active", revision: 3 });
    expect(events(f.db).map(e => JSON.parse(e.body).payload)).toEqual([{ source: "group" }, { from: "active", to: "suspended" }, { from: "suspended", to: "active" }]);
    expect(f.audit.verifyChain()).toMatchObject({ ok: true });
  });
  it("unknown during resume never clears suspension; repeated negative causes no duplicate suspension event", async () => {
    const f = fixture(); f.enable(); await f.resources.register(resource, f.ctx); f.negative(); await f.resources.check(resource, f.ctx);
    const before = f.resources.read(resource), eventCount = events(f.db).length;
    f.negative(); await f.resources.check(resource, f.ctx);
    f.read.mockResolvedValueOnce({ kind: "unknown" });
    expect(await f.resources.resume(resource, owner, f.ctx)).toMatchObject({ outcome: "held" });
    expect(f.resources.read(resource)).toEqual(before); expect(events(f.db)).toHaveLength(eventCount);
  });
  // M-4227: switching group permissions off refuses everyone but suspends no one's record; switching back on restores
  // exactly the access people had. A suspension for this person's own reasons still needs an administrator.
  it("M-4227 switched off refuses without suspending; switched back on allows with no resume, and a manual record is untouched", async () => {
    const f = fixture(); f.resources.captureManual(resource, f.ctx); f.enable(); const fleet = { ...resource, id: "fleet-1", kind: "fleet" as const };
    await f.resources.register(fleet, f.ctx);
    f.policy.replace({ ...f.policy.read(), state: "suspended" }, owner, { ...f.ctx, requestId: "switch-off" });
    expect(await f.resources.check(fleet, { ...f.ctx, requestId: "refused" })).toMatchObject({ outcome: "deny" });
    expect(f.resources.read(fleet)).toMatchObject({ source: "group", state: "active", revision: 1 });
    expect(f.db.prepare("SELECT count(*) n FROM hub_audit WHERE action='group-resource.suspended'").get()).toEqual({ n: 0 });
    f.policy.replace({ ...f.policy.read(), state: "enabled" }, owner, { ...f.ctx, requestId: "switch-on" });
    expect(await f.resources.check(fleet, { ...f.ctx, requestId: "after" })).toMatchObject({ outcome: "allow" });
    expect(f.resources.read(resource)).toMatchObject({ source: "manual", state: "active" });
    // This library has no transport/fleet/grant mutation adapter; only its own lifecycle records exist.
    expect(f.db.prepare("SELECT name FROM sqlite_master WHERE name IN ('hub_grants','hub_transport_state')").all()).toEqual([]);
  });
  it("M-4227 a suspension for the person's own reason survives the switch-off and switch-on and still needs an administrator", async () => {
    const f = fixture(); f.enable(); await f.resources.register(resource, f.ctx);
    f.negative(); expect(await f.resources.check(resource, { ...f.ctx, requestId: "lost-group" })).toMatchObject({ outcome: "deny" });
    f.policy.replace({ ...f.policy.read(), state: "suspended" }, owner, { ...f.ctx, requestId: "switch-off" });
    f.policy.replace({ ...f.policy.read(), state: "enabled" }, owner, { ...f.ctx, requestId: "switch-on" });
    expect(f.resources.repairSwitchedOff({ ...f.ctx, requestId: "repair" })).toBe(0);
    expect(await f.resources.check(resource, { ...f.ctx, requestId: "after" })).toMatchObject({ outcome: "resume-required" });
  });
  // Before M-4227 the switch-off suspended records in the save's own request (policy saved "suspended") and in a refused
  // request (decision reason "suspended"). Those, and only those, are repaired: on upgrade, or at the person's next check.
  const preFix = async () => {
    const f = fixture(); f.enable(); const other = { ...resource, id: "exposure-2" }, asked = { ...resource, id: "exposure-3" }, own = { ...resource, id: "exposure-4" };
    for (const r of [resource, other, asked, own]) await f.resources.register(r, f.ctx);
    f.negative(); await f.resources.check(own, { ...f.ctx, requestId: "lost-group" });
    const off = { ...f.ctx, requestId: "switch-off" };
    f.db.transaction(() => { f.policy.replace({ ...f.policy.read(), state: "suspended" }, owner, off); f.resources.suspend(resource, owner, off); f.resources.suspend(other, owner, off); })();
    f.policy.replace({ ...f.policy.read(), state: "enabled" }, owner, { ...f.ctx, requestId: "switch-on" });
    f.policy.replace({ ...f.policy.read(), state: "suspended" }, owner, { ...f.ctx, requestId: "switch-off-2" });
    const refused = { ...f.ctx, requestId: "refused" };
    expect(await f.policy.check(owner, "publish_agents", refused)).toMatchObject({ outcome: "deny", reason: "suspended" });
    f.db.transaction(() => f.resources.suspend(asked, owner, refused))();
    f.policy.replace({ ...f.policy.read(), state: "enabled" }, owner, { ...f.ctx, requestId: "switch-on-2" });
    for (const r of [resource, other, asked, own]) expect(f.resources.read(r)).toMatchObject({ state: "suspended" });
    return { f, other, asked, own };
  };
  it("M-4227 upgrade repair resumes exactly the records the switch-off suspended, audited as the Hub", async () => {
    const { f, other, asked, own } = await preFix();
    expect(f.resources.repairSwitchedOff({ ...f.ctx, requestId: "repair" })).toBe(3);
    for (const r of [resource, other, asked]) expect(f.resources.read(r)).toMatchObject({ state: "active" });
    expect(f.resources.read(own)).toMatchObject({ state: "suspended" });
    const resumed = f.db.prepare("SELECT actor FROM hub_audit WHERE action='group-resource.resumed'").all() as { actor: string }[];
    expect(resumed.map(r => JSON.parse(r.actor))).toEqual([{ kind: "local-host" }, { kind: "local-host" }, { kind: "local-host" }]);
    expect(f.resources.repairSwitchedOff({ ...f.ctx, requestId: "repair-again" })).toBe(0);
    expect(await f.resources.check(resource, { ...f.ctx, requestId: "after" })).toMatchObject({ outcome: "allow" });
    expect(await f.resources.check(own, { ...f.ctx, requestId: "after-own" })).toMatchObject({ outcome: "resume-required" });
  });
  it("M-4227 a check repairs a switch-off suspension the upgrade did not reach; it never repairs one with other evidence", async () => {
    const { f, own } = await preFix();
    expect(await f.resources.check(resource, { ...f.ctx, requestId: "after", listingRead: true })).toMatchObject({ outcome: "allow" });
    expect(f.resources.read(resource)).toMatchObject({ state: "active" });
    expect(f.db.prepare(`SELECT a.action, g.id IS NOT NULL AS companion FROM hub_audit a
      LEFT JOIN hub_group_events g ON g.id=a.id WHERE a.request_id='after' ORDER BY a.sequence`).all()).toEqual([
      { action: "group-policy.publish-agents", companion: 1 },
      { action: "group-resource.resumed", companion: 0 },
    ]);
    expect(await f.resources.check(own, { ...f.ctx, requestId: "after-own" })).toMatchObject({ outcome: "resume-required" });
    // Retention removed the evidence: the record stays for an administrator rather than being guessed from its shape.
    const { f: g, other } = await preFix();
    g.db.prepare("DELETE FROM hub_group_events").run();
    expect(g.resources.repairSwitchedOff({ ...g.ctx, requestId: "repair" })).toBe(0);
    expect(await g.resources.check(other, { ...g.ctx, requestId: "after" })).toMatchObject({ outcome: "resume-required" });
  });
  it("M-4227 repair also reads a roles-model switch-off, whose policy event follows the suspension in the same request", async () => {
    const f = fixture(); f.enable(); await f.resources.register(resource, f.ctx);
    f.db.exec("CREATE TABLE hub_role_events(id TEXT PRIMARY KEY REFERENCES hub_audit(id) ON DELETE CASCADE, body TEXT NOT NULL, at INTEGER NOT NULL)");
    const off = { ...f.ctx, requestId: "role-switch-off" };
    f.db.transaction(() => {
      f.resources.suspend(resource, owner, off);
      f.audit.appendInTransaction({ id: "role-event-1", sequence: 0, at: 100, requestId: off.requestId, actor: { kind: "person", person: owner },
        action: "role.policy-changed", result: "completed", policyVersion: 3, reasonCode: "a".repeat(64) }, f.db);
      f.db.prepare("INSERT INTO hub_role_events VALUES(?,?,?)").run("role-event-1", JSON.stringify({ policy: { state: "suspended" }, impact: {} }), 100);
    })();
    expect(f.resources.repairSwitchedOff({ ...f.ctx, requestId: "repair" })).toBe(1);
    expect(f.resources.read(resource)).toMatchObject({ state: "active" });
  });
  // Fable (#4926 F1): request ids are not unique — a Fleet chooses its own frame ids. A switch-off refusal that reuses the
  // id of a suspension for the person's own reason must not lift it.
  it("a member-chosen request id reused during the switch-off must not lift a suspension for the person's own reason", async () => {
    const f = fixture(); f.enable(); await f.resources.register(resource, f.ctx);
    f.negative(); expect(await f.resources.check(resource, { ...f.ctx, requestId: "reused" })).toMatchObject({ outcome: "deny" });
    expect(f.resources.read(resource)).toMatchObject({ state: "suspended" });
    f.policy.replace({ ...f.policy.read(), state: "suspended" }, owner, { ...f.ctx, requestId: "switch-off" });
    expect(await f.resources.check(resource, { ...f.ctx, requestId: "reused" })).toMatchObject({ outcome: "deny" });
    f.policy.replace({ ...f.policy.read(), state: "enabled" }, owner, { ...f.ctx, requestId: "switch-on" });
    expect(f.resources.repairSwitchedOff({ ...f.ctx, requestId: "repair" })).toBe(0);
    expect(await f.resources.check(resource, { ...f.ctx, requestId: "after" })).toMatchObject({ outcome: "resume-required" });
  });
  it("a switch-off refusal of another person or capability under the same request id is no evidence for this record", async () => {
    const f = fixture(); f.enable(); await f.resources.register(resource, f.ctx);
    f.policy.replace({ ...f.policy.read(), state: "suspended" }, owner, { ...f.ctx, requestId: "switch-off" });
    const stranger = { realm: "example", objectId: "22222222-2222-4222-8222-222222222222" }, second = { ...resource, id: "exposure-2" };
    f.policy.replace({ ...f.policy.read(), state: "enabled" }, owner, { ...f.ctx, requestId: "switch-on" }); await f.resources.register(second, f.ctx);
    f.policy.replace({ ...f.policy.read(), state: "suspended" }, owner, { ...f.ctx, requestId: "switch-off-2" });
    // Each record's suspension is preceded, in its request, by a refusal of someone else or of another capability.
    for (const [record, who, cap, id] of [[resource, stranger, "publish_agents", "shared-1"], [second, owner, "ask_agents", "shared-2"]] as const) {
      const shared = { ...f.ctx, requestId: id };
      expect(await f.policy.check(who, cap, shared)).toMatchObject({ outcome: "deny", reason: "suspended" });
      f.db.transaction(() => f.resources.suspend(record, owner, shared))();
    }
    expect(f.resources.repairSwitchedOff({ ...f.ctx, requestId: "repair" })).toBe(0);
    for (const record of [resource, second]) expect(f.resources.read(record)).toMatchObject({ state: "suspended" });
  });
  it("reducing a positive fleet limit blocks no existing fleet lifecycle", async () => {
    const f = fixture(); f.enable();
    f.policy.replace({ ...f.policy.read(), groups: f.policy.read().groups.map(g => ({ ...g, maxFleets: 2 })) }, owner, f.ctx);
    const fleets = [1, 2].map(n => ({ ...resource, id: `fleet-${n}`, kind: "fleet" as const }));
    for (const fleet of fleets) await f.resources.register(fleet, f.ctx);
    f.policy.replace({ ...f.policy.read(), groups: f.policy.read().groups.map(g => ({ ...g, maxFleets: 1 })) }, owner, f.ctx);
    for (const fleet of fleets) {
      expect(await f.resources.check(fleet, f.ctx)).toMatchObject({ outcome: "allow", decision: { maxFleets: 1 } });
      expect(f.resources.read(fleet)).toMatchObject({ state: "active", revision: 1 });
    }
  });
  it("a foreign resume actor cannot acquire the configured administrator's authority", async () => {
    const f = fixture(); f.enable(); await f.resources.register(resource, f.ctx);
    await expect(f.resources.resume(resource, { ...owner, realm: "foreign" }, f.ctx)).rejects.toThrow("group_policy_invalid");
  });
  it("a policy change after a settled decision and one reentrantly inside audit both refuse the resource continuation", async () => {
    const f = fixture(); f.enable(); await f.resources.register(resource, f.ctx);
    const later = createHubGroupResources({ db: f.db, audit: f.audit, current: () => true, policy: {
      ...f.policy, async check(...args) {
        const decision = await f.policy.check(...args);
        f.policy.replace({ ...f.policy.read(), groups: [] }, owner, f.ctx);
        return decision;
      },
    } });
    await expect(later.check(resource, f.ctx)).rejects.toThrow("group_policy_conflict");
    f.enable(); f.negative(); const before = f.policy.read();
    f.append.mockImplementation((...args) => {
      f.audit.appendInTransaction(...args);
      f.policy.replace({ ...f.policy.read(), groups: [] }, owner, f.ctx);
    });
    await expect(f.resources.check(resource, f.ctx)).rejects.toThrow("group_policy_conflict");
    expect(f.policy.read()).toEqual(before); expect(f.resources.read(resource)).toMatchObject({ state: "active" });
  });
  it.each(["throw", "thenable", "authority-loss"])("rolls back resource registration when required audit has %s", async mode => {
    const f = fixture(); f.enable(); const before = events(f.db).length;
    f.append.mockImplementation((...args) => {
      f.audit.appendInTransaction(...args);
      if (mode === "throw") throw Error("fake disk failure");
      if (mode === "thenable") return Promise.resolve() as never;
      f.stop();
    });
    await expect(f.resources.register(resource, f.ctx)).rejects.toThrow();
    expect(f.db.prepare("SELECT * FROM hub_group_resources").all()).toEqual([]); expect(events(f.db)).toHaveLength(before);
    expect(f.audit.verifyChain()).toMatchObject({ ok: true, checked: 2 }); // policy and fresh decision only
  });
  it("withholds registration if the caller's session is revoked synchronously by the required audit", async () => {
    const f = fixture(); f.enable(); let caller = true;
    f.append.mockImplementation((...args) => { f.audit.appendInTransaction(...args); caller = false; });
    await expect(f.resources.register(resource, { ...f.ctx, current: () => caller })).rejects.toThrow("group_policy_unavailable");
    expect(f.resources.read(resource)).toBeNull(); expect(events(f.db)).toEqual([]);
  });
  it("refuses a row replaced by required audit and rolls suspension plus audit back", async () => {
    const f = fixture(); f.enable(); await f.resources.register(resource, f.ctx); const before = f.resources.read(resource), n = events(f.db).length;
    f.append.mockImplementation((...args) => { f.audit.appendInTransaction(...args); f.db.prepare("UPDATE hub_group_resources SET revision=revision+1").run(); });
    f.negative(); await expect(f.resources.check(resource, f.ctx)).rejects.toThrow("group_policy_conflict");
    expect(f.resources.read(resource)).toEqual(before); expect(events(f.db)).toHaveLength(n);
  });
  it("snapshots the resource and resume actor before awaited membership and rejects caller loss", async () => {
    const f = fixture(); f.enable(); await f.resources.register(resource, f.ctx); f.negative(); await f.resources.check(resource, f.ctx);
    const h = held<PolicyGroupFacts>(); f.read.mockReturnValueOnce(h.promise);
    const mutable = structuredClone(resource), actor = { ...owner }, pending = f.resources.resume(mutable, actor, f.ctx);
    mutable.owner.objectId = other; mutable.id = "substitute"; actor.objectId = other;
    h.resolve({ kind: "complete", person: owner, groups: [group], observedAt: 100 }); expect(await pending).toMatchObject({ outcome: "allow" });
    const last = f.db.prepare("SELECT actor FROM hub_audit WHERE action='group-resource.resumed'").get() as { actor: string };
    expect(JSON.parse(last.actor)).toEqual({ kind: "person", person: owner });
    const h2 = held<PolicyGroupFacts>(); f.read.mockReturnValueOnce(h2.promise); let current = true;
    const later = f.resources.check(resource, { ...f.ctx, current: () => current }); current = false;
    h2.resolve({ kind: "unknown" }); await expect(later).rejects.toThrow("group_policy_unavailable");
  });
  it("rejects a resource revision or policy changed while a directory check waits", async () => {
    const f = fixture(); f.enable(); await f.resources.register(resource, f.ctx);
    const h = held<PolicyGroupFacts>(); f.read.mockReturnValueOnce(h.promise); const pending = f.resources.check(resource, f.ctx);
    f.db.transaction(() => f.resources.suspend(resource, owner, f.ctx))(); h.resolve({ kind: "complete", person: owner, groups: [group], observedAt: 100 });
    await expect(pending).rejects.toThrow("group_policy_conflict");
  });
});
