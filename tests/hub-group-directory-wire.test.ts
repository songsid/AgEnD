/** Actual ldapts BER on verified loopback TLS; only the test connector redirects DC636 to an ephemeral port. */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
const f = vi.hoisted(() => ({ port: 0, requestedPorts: [] as number[] }));
vi.mock("node:tls", async original => {
  const real = await original<typeof import("node:tls")>();
  return { ...real, connect: (options: any) => { f.requestedPorts.push(options.port); return real.connect({ ...options, ...(options.host === "127.0.0.1" && options.port === 636 ? { port: f.port } : {}) }); } };
});
import Database from "better-sqlite3";
import { randomBytes } from "node:crypto";
import { directoryCertificates } from "./support/hub-directory-ca-fixture.js";
import { groupWirePeer, GROUP_A, GROUP_B, GROUP_DN, PERSON_ID } from "./support/hub-group-directory-wire.js";
import { createHubDirectory } from "../src/hub/directory/directory.js";
import { applyHubMigrations } from "../src/hub/db.js";
import { createHubAudit, HUB_AUDIT_MIGRATION } from "../src/hub/audit/index.js";
import { createHubGroupPolicyStore, groupPolicyMigration } from "../src/hub/group-policy/store.js";
import { createHubGroupResources, HUB_GROUP_RESOURCES_MIGRATION } from "../src/hub/group-policy/resources.js";
import { evaluateGroupPolicy, initialGroupPolicy } from "../src/hub/group-policy/model.js";
const who = { realm: "example", objectId: PERSON_ID };
let certs: ReturnType<typeof directoryCertificates> | undefined, peer: Awaited<ReturnType<typeof groupWirePeer>>;
const dirs: ReturnType<typeof createHubDirectory>[] = [];
function directory(caPem = certs!.ca) {
  const d = createHubDirectory({ realm: "example", profile: "ad", url: "ldaps://127.0.0.1:636", caPem, baseDn: "DC=example,DC=test", bindDn: "CN=Reader,DC=example,DC=test", timeoutMs: 500 }, { bindPassword: "Dummy-service-only" }); dirs.push(d); return d;
}
beforeAll(() => { certs = directoryCertificates(); });
afterEach(async () => { await Promise.all(dirs.splice(0).map(d => d.close())); await peer?.close(); f.requestedPorts.length = 0; });
afterAll(() => certs?.cleanup());
async function start() { peer = await groupWirePeer(certs!.leaf); f.port = peer.port; }

describe("group-policy real LDAPS listener smoke", () => {
  it("revalidates a configured group by GUID after rename and refuses a replacement at its old DN", async () => {
    await start(); const d = directory();
    peer.state.labels.set(GROUP_A, "CN=Renamed,DC=example,DC=test"); peer.state.labels.set(GROUP_B, GROUP_DN);
    expect(await d.checkPolicyGroup!({ realm: "example", objectId: GROUP_A })).toEqual({ ok: true,
      group: { key: { realm: "example", objectId: GROUP_A }, dn: "CN=Renamed,DC=example,DC=test" } });
    expect(peer.searches.map(s => s.scope)).toEqual([2, 0]);
    expect(peer.searches.every(s => s.sizeLimit === 2 && s.deref === 0)).toBe(true);
    peer.state.labels.delete(GROUP_A);
    expect(await d.checkPolicyGroup!({ realm: "example", objectId: GROUP_A })).toEqual({ ok: false, reason: "not-found" });
    expect(await d.resolvePolicyGroup!(GROUP_DN)).toMatchObject({ ok: true, group: { key: { objectId: GROUP_B } } });
  });
  it("sends the actual critical control BER and refuses the recreated old DN in the same read", async () => {
    await start(); const d = directory(), found = await d.resolvePolicyGroup!(GROUP_DN);
    expect(found).toEqual({ ok: true, group: { key: { realm: "example", objectId: GROUP_A }, dn: GROUP_DN } });
    const policy = { ...initialGroupPolicy("example", "generation-1"), state: "enabled", groups: [{ group: { realm: "example", objectId: GROUP_A }, dn: GROUP_DN, allow: ["ask_agents"], maxFleets: 1 }] };
    peer.state.beforeMembership = () => {
      peer.state.labels.set(GROUP_A, "CN=Renamed,DC=example,DC=test"); peer.state.labels.set(GROUP_B, GROUP_DN); peer.state.memberships = [GROUP_B];
    };
    const recreated = await d.readPolicyGroups!(who);
    expect(recreated).toMatchObject({ kind: "complete", groups: [GROUP_B] });
    expect(evaluateGroupPolicy(policy, who, "ask_agents", recreated)).toMatchObject({ outcome: "deny", authoritative: true });
    const last = peer.searches.at(-1); expect(last.controls).toEqual([{ oid: "1.2.840.113556.1.4.529", critical: true, hex: "3003020101" }]);
    expect(last).toMatchObject({ sizeLimit: 2, deref: 0, scope: 2 });
    expect(peer.searches).toHaveLength(3); // Resolve/recheck, then one authoritative membership response; no DN→GUID join.
    peer.state.beforeMembership = undefined; peer.state.memberships = [GROUP_A];
    expect(evaluateGroupPolicy(policy, who, "ask_agents", await d.readPolicyGroups!(who))).toMatchObject({ outcome: "allow" });
    expect(f.requestedPorts.every(p => p === 636)).toBe(true);
    expect(peer.binds.every(dn => dn === "CN=Reader,DC=example,DC=test")).toBe(true);
  });
  it.each(["plain", "missing", "ranged"] as const)("refuses %s wire results as unknown", async mode => {
    await start(); peer.state.mode = mode; expect(await directory().readPolicyGroups!(who)).toEqual({ kind: "unknown" });
    expect(peer.searches).toHaveLength(1);
  });
  it("a server refusing the extended-DN control is a lookup failure (unknown, failure lookup)", async () => {
    await start(); peer.state.mode = "unsupported"; expect(await directory().readPolicyGroups!(who)).toEqual({ kind: "unknown", failure: "lookup" });
  });
  // M-2724 (the pilot Hub on alpha.9): AD answers a subtree search at the domain root with continuation references to its
  // DNS-zone and Configuration partitions. Refusing any result with a reference made every group call fail: the group add said
  // "the directory didn't answer", and once the policy was on, every person's check was held. An entry found by its
  // forest-unique objectGUID is the whole answer; only "nothing found" with a part elsewhere stays unknown.
  it("AD continuation references beside the found entry: group add, recheck and membership all complete", async () => {
    await start(); peer.state.mode = "continuation"; const d = directory();
    expect(await d.resolvePolicyGroup!(GROUP_DN)).toEqual({ ok: true, group: { key: { realm: "example", objectId: GROUP_A }, dn: GROUP_DN } });
    expect(await d.checkPolicyGroup!({ realm: "example", objectId: GROUP_A })).toMatchObject({ ok: true, group: { key: { objectId: GROUP_A } } });
    expect(await d.readPolicyGroups!(who)).toMatchObject({ kind: "complete", groups: [GROUP_A] });
    peer.state.mode = "referral"; expect(await d.readPolicyGroups!(who)).toMatchObject({ kind: "complete", groups: [GROUP_A] });
  });
  it("references with nothing found never prove absence: unknown (failure lookup), not not-found", async () => {
    await start(); peer.state.mode = "continuation"; peer.state.labels.delete(GROUP_A);
    expect(await directory().checkPolicyGroup!({ realm: "example", objectId: GROUP_A })).toEqual({ ok: false, reason: "unknown", failure: "lookup" });
    peer.state.mode = "ok"; expect(await directory().checkPolicyGroup!({ realm: "example", objectId: GROUP_A })).toEqual({ ok: false, reason: "not-found" });
  });
  it("names the step that failed: certificate, the service account's sign-in, an unreachable server", async () => {
    await start();
    expect(await directory(certs!.unrelated.cert).resolvePolicyGroup!(GROUP_DN)).toEqual({ ok: false, reason: "unknown", failure: "certificate" });
    await peer.close(); peer = await groupWirePeer(certs!.leaf, []); f.port = peer.port;   // a peer that checks the service password
    const wrong = createHubDirectory({ realm: "example", profile: "ad", url: "ldaps://127.0.0.1:636", caPem: certs!.ca, baseDn: "DC=example,DC=test", bindDn: "CN=Reader,DC=example,DC=test", timeoutMs: 500 }, { bindPassword: "Dummy-wrong-password" }); dirs.push(wrong);
    expect(await wrong.resolvePolicyGroup!(GROUP_DN)).toEqual({ ok: false, reason: "unknown", failure: "service-sign-in" });
    expect(await directory().resolvePolicyGroup!(GROUP_DN)).toMatchObject({ ok: true });
    await peer.close();                                                                       // nothing listens on the port now
    expect(await directory().resolvePolicyGroup!(GROUP_DN)).toEqual({ ok: false, reason: "unknown", failure: "unreachable" });
    expect(await directory().readPolicyGroups!(who)).toEqual({ kind: "unknown", failure: "unreachable" });
  });
  it("last-group omission stays held without suspension; a complete other-group result suspends until explicit resume", async () => {
    await start(); const d = directory(), db = new Database(":memory:"); db.pragma("foreign_keys=ON");
    try {
      applyHubMigrations(db, [HUB_AUDIT_MIGRATION, groupPolicyMigration("hub-1", "example", "generation-1"), HUB_GROUP_RESOURCES_MIGRATION]);
      const audit = createHubAudit({ db, contentKey: randomBytes(32) });
      const policy = createHubGroupPolicyStore({ db, hubId: "hub-1", realm: "example", generation: "generation-1", directory: d, audit, current: () => true });
      const resources = createHubGroupResources({ db, policy, audit, current: () => true });
      const ctx = { requestId: "last-group-wire", current: () => true }, r = { kind: "exposure" as const, id: "exposure-1", revision: 1, owner: who };
      policy.replace({ ...policy.read(), state: "enabled", groups: [{ group: { realm: "example", objectId: GROUP_A }, dn: GROUP_DN, allow: ["publish_agents"], maxFleets: 1 }] }, who, ctx);
      await resources.register(r, ctx); const before = resources.read(r);
      for (const mode of ["missing", "ranged", "outage"] as const) {
        peer.state.mode = mode;
        expect(await resources.check(r, ctx)).toMatchObject({ outcome: "held", decision: { authoritative: false } });
        expect(resources.read(r)).toEqual(before);
      }
      peer.state.mode = "ok"; peer.state.memberships = [];
      expect(await resources.check(r, ctx)).toMatchObject({ outcome: "held" }); expect(resources.read(r)).toEqual(before);
      peer.state.memberships = Array.from({ length: 257 }, (_, n) => `${String(n).padStart(8, "0")}-1111-4111-8111-111111111111`);
      expect(await resources.check(r, ctx)).toMatchObject({ outcome: "held" }); expect(resources.read(r)).toEqual(before);
      // Last-group removal was unknown, so no suspension/resume obligation existed on rejoin.
      peer.state.memberships = [GROUP_A];
      expect(await resources.check(r, ctx)).toMatchObject({ outcome: "allow" }); expect(resources.read(r)).toEqual(before);
      peer.state.memberships = [GROUP_B];
      expect(await resources.check(r, ctx)).toMatchObject({ outcome: "deny", decision: { authoritative: true } });
      expect(resources.read(r)).toMatchObject({ state: "suspended" });
      peer.state.memberships = [GROUP_A]; expect(await resources.check(r, ctx)).toMatchObject({ outcome: "resume-required" });
      expect(await resources.resume(r, who, ctx)).toMatchObject({ outcome: "allow" });
      expect(resources.read(r)).toMatchObject({ state: "active", revision: 3 }); expect(audit.verifyChain()).toMatchObject({ ok: true });
    } finally { db.close(); }
  });
  it("rejects an unrelated CA before any service bind", async () => {
    await start(); expect(await directory(certs!.unrelated.cert).readPolicyGroups!(who)).toEqual({ kind: "unknown", failure: "certificate" }); expect(peer.binds).toEqual([]);
  });
  it("outage recovers without resume and commits the resulting decisions to real SQLite/hash-chain audit", async () => {
    await start(); const d = directory(), db = new Database(":memory:"); db.pragma("foreign_keys=ON");
    try {
      applyHubMigrations(db, [HUB_AUDIT_MIGRATION, groupPolicyMigration("hub-1", "example", "generation-1")]);
      const audit = createHubAudit({ db, contentKey: randomBytes(32) });
      const store = createHubGroupPolicyStore({ db, hubId: "hub-1", realm: "example", generation: "generation-1", directory: d, audit, current: () => true });
      const ctx = { requestId: "wire-request", current: () => true };
      store.replace({ ...store.read(), state: "enabled", groups: [{ group: { realm: "example", objectId: GROUP_A }, dn: GROUP_DN, allow: ["ask_agents"], maxFleets: 1 }] }, who, ctx);
      const initial = store.read(); expect(await store.check(who, "ask_agents", ctx)).toMatchObject({ outcome: "allow" });
      peer.state.mode = "outage"; expect(await store.check(who, "ask_agents", ctx)).toMatchObject({ outcome: "unknown", authoritative: false }); expect(store.read()).toEqual(initial);
      peer.state.mode = "ok"; expect(await store.check(who, "ask_agents", ctx)).toMatchObject({ outcome: "allow" });
      peer.state.memberships = [GROUP_B]; expect(await store.check(who, "ask_agents", ctx)).toMatchObject({ outcome: "deny", authoritative: true });
      expect(store.read()).toEqual(initial); expect(audit.verifyChain()).toMatchObject({ ok: true, checked: 5 });
    } finally { db.close(); }
  });
});

describe("directory consumers at the AD domain root", () => {
  const root = "DC=example,DC=test";
  const group = { realm: "example", objectId: GROUP_A };
  const users = Array.from({ length: 102 }, (_, index) => ({
    id: `00000000-1111-4111-8111-${String(index).padStart(12, "0")}`,
    login: `reader${index}`, mail: `reader${index}@example.test`, dn: `CN=Reader${index},OU=People,${root}`,
    password: "fixture-only", groups: index < 101 ? [GROUP_A] : [],
  }));
  async function open() {
    peer = await groupWirePeer(certs!.leaf, users);
    f.port = peer.port;
    peer.state.mode = "continuation";
    return directory();
  }

  it("finds the same immutable person for sign-in, exact selection, eligibility and grant suggestions", async () => {
    const d = await open();
    const user = users[0]!;
    const key = { realm: "example", objectId: user.id };
    expect(await d.signIn(user.login, user.password)).toMatchObject({ ok: true, person: { key } });
    expect(await d.signIn(user.mail, user.password)).toMatchObject({ ok: true, person: { key } });
    for (const lookup of [d.lookupForInitialization!, d.lookupForPairing!, d.lookupForGrant!]) {
      expect(await lookup(user.login)).toMatchObject({ ok: true, person: { key } });
    }
    expect(await d.checkEligibility(key)).toMatchObject({ eligible: true, person: { key } });
    expect(await d.searchGrantPeople!("reader101")).toMatchObject({ ok: true, people: [{ person: { realm: "example", objectId: users[101]!.id } }] });
    expect(await d.searchPolicyGroups!("Own")).toMatchObject({ ok: true, groups: [{ objectId: GROUP_A }] });
    expect(peer.searches.filter(s => s.scope === 2).every(s => s.base === root)).toBe(true);
  });

  it.each(["roster", "group index", "everyone index"] as const)("reads both BER pages of the %s", async kind => {
    const d = await open();
    const everyone = kind === "everyone index";
    const expected = users.slice(0, everyone ? 102 : 101).map(u => u.id);
    const ids = kind === "roster"
      ? await d.roomGroupMembers!(group).then(r => r.ok && r.people.map(p => p.key.objectId))
      : await d.readIndexPeople!(everyone ? { all: true } : { groups: [group] }, 200).then(r => r.ok && r.people.map(p => p.objectId));
    expect(ids).toEqual(expected);
    const pages = peer.searches.filter(s => s.controls.some((c: { oid: string }) => c.oid === "1.2.840.113556.1.4.319"));
    expect(pages.map(s => [s.base, s.scope])).toEqual([[root, 2], [root, 2]]);
  });

  it("returns complete empty membership for an existing empty group's roster and search index", async () => {
    const d = await open();
    const empty = { realm: "example", objectId: GROUP_B };
    expect(await d.roomGroupMembers!(empty)).toMatchObject({ ok: true, group: { key: empty }, people: [] });
    expect(await d.readIndexPeople!({ groups: [empty] }, 200)).toEqual({ ok: true, missingGroups: 0, people: [] });
  });
});

describe("M-4080 selected groups over real LDAP BER", () => {
  const root = "DC=example,DC=test";
  const child = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const key = { realm: "example", objectId: GROUP_A };
  const users = Array.from({ length: 104 }, (_, index) => ({
    id: `00000000-2222-4222-8222-${String(index).padStart(12, "0")}`, dn: `CN=P${index},OU=People,${root}`,
    login: `pilot${index}`, password: "fixture-only", eligible: index !== 102,
    groups: index === 0 ? [GROUP_A] : index === 103 ? [GROUP_B] : [child],
  }));
  async function open() {
    peer = await groupWirePeer(certs!.leaf, users);
    f.port = peer.port;
    // Include LDAP filter metacharacters in the selected DN to exercise its actual BER encoding.
    peer.state.labels.set(GROUP_A, `CN=Unit (West)*,${root}`);
    peer.state.labels.set(child, `CN=Child,${root}`);
    peer.state.groupParents.set(child, [GROUP_A]);
    peer.state.mode = "continuation";
    return directory();
  }
  const chainReads = () => peer.searches.filter(s => JSON.stringify(s.filter).includes("1.2.840.113556.1.4.1941"));
  it("authorizes the selected ancestor only on opt-in, with the child's direct GUIDs unchanged", async () => {
    const d = await open(), person = { realm: "example", objectId: users[1]!.id };
    expect(await d.readPolicyGroups!(person)).toMatchObject({ kind: "complete", groups: [child] });
    expect(chainReads()).toHaveLength(0);
    expect(await d.readPolicyGroups!(person, [GROUP_A, GROUP_B])).toMatchObject({ kind: "complete", groups: [child], nestedGroups: [GROUP_A] });
    expect(chainReads().map(s => [s.base, s.scope, s.filter.children.at(-1).extensible])).toEqual([GROUP_A, GROUP_B].map(id => [
      users[1]!.dn, 0, { attribute: "memberOf", rule: "1.2.840.113556.1.4.1941", value: peer.state.labels.get(id) },
    ]));
    peer.state.groupParents.clear();
    expect(await d.readPolicyGroups!(person, [GROUP_A])).toMatchObject({ kind: "complete", groups: [child], nestedGroups: [] });
    expect(await d.readPolicyGroups!({ ...person, objectId: users[102]!.id }, [GROUP_A])).toMatchObject({ kind: "ineligible", reason: "disabled" });
  });
  it.each(["roster", "index"] as const)("%s expands only the selected group, follows the second page and excludes disabled people", async consumer => {
    const d = await open();
    const ids = async (nested: boolean) => {
      if (consumer === "roster") {
        const roster = await d.roomGroupMembers!(key, nested);
        return roster.ok && roster.people.map(p => p.key.objectId);
      }
      const read = await d.readIndexPeople!({ groups: [{ ...key, includeNested: nested }] }, 200);
      return read.ok && read.people.map(p => p.objectId);
    };
    expect(await ids(false)).toEqual([users[0]!.id]); expect(chainReads()).toHaveLength(0);
    expect(await ids(true)).toEqual(users.slice(0, 102).map(u => u.id));
    expect(chainReads().map(s => [s.base, s.scope])).toEqual([[root, 2], [root, 2]]);
  });
  it("refuses an otherwise positive nested observation when the person's DN changes mid-read", async () => {
    const d = await open(), user = users[1]!, person = { realm: "example", objectId: user.id };
    const oldDn = user.dn;
    let checks = 0;
    peer.state.beforeChainRead = () => {
      if (++checks === 2) user.dn = `CN=Moved,OU=People,${root}`;
    };
    try {
      expect(await d.readPolicyGroups!(person, [GROUP_A, GROUP_B])).toMatchObject({ kind: "unknown" });
      expect(checks).toBe(2);
    } finally {
      user.dn = oldDn;
    }
  });
  it("a rejected matching rule or a same-DN replacement during evaluation leaves the answer unknown", async () => {
    const d = await open(), person = { realm: "example", objectId: users[1]!.id };
    peer.state.chainFailure = 18;
    expect(await d.readPolicyGroups!(person, [GROUP_A])).toMatchObject({ kind: "unknown" });
    expect(await d.roomGroupMembers!(key, true)).toMatchObject({ ok: false, reason: "unknown" });
    expect(await d.readIndexPeople!({ groups: [{ ...key, includeNested: true }] }, 200)).toMatchObject({ ok: false, reason: "unknown" });
    peer.state.chainFailure = undefined;
    peer.state.beforeChainRead = () => {
      const old = peer.state.labels.get(GROUP_A)!;
      peer.state.labels.delete(GROUP_A); peer.state.labels.set(GROUP_B, old);
      peer.state.groupParents.set(child, [GROUP_B]);
    };
    expect(await d.readPolicyGroups!(person, [GROUP_A])).toMatchObject({ kind: "unknown" });
  });
});
