/**
 * S-291 (Fable, #4796 mutants G2/G5/G8/G9): an AD-group action re-checks the Hub admin permit after every directory
 * read it waits on. Here a real Hub admin starts the action, the directory read is held, the admin permit stops being
 * current meanwhile (revoked), and the read is released: the action is refused and nothing is written or shown.
 * Real HTTP/session/SQLite (the s3b rig); the admin permit is the real one, wrapped so the test can revoke it.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { FEATURES } from "./helpers/hub-owner-manage-world.js";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { personKeyString } from "../src/hub/identity.js";
import { HubCore } from "../src/hub/http/core.js";
import { HubProtocolError } from "../src/hub/validation.js";
import { createHubGroupPolicyStore, groupPolicyMigration } from "../src/hub/group-policy/store.js";
import type { PersonKey } from "../src/hub/types.js";

type Rig = Awaited<ReturnType<typeof s3bRig>>;
const rigs: Rig[] = [];
afterEach(async () => { for (const r of rigs.splice(0)) await r.close(); vi.restoreAllMocks(); });

/** The real hub.admin permit, which stops being current once `revoke()` is called. */
function revocableAdmin() {
  let revoked = false;
  const real = HubCore.prototype.management;
  vi.spyOn(HubCore.prototype, "management").mockImplementation(async function (this: HubCore, ctx, permission) {
    const permit = await real.call(this, ctx, permission);
    if (permission !== "hub.admin") return permit;
    return { ...permit, assertCurrent() { permit.assertCurrent(); if (revoked) throw new HubProtocolError("revoked"); } } as never;
  });
  return { revoke: () => { revoked = true; } };
}
/** A directory read that waits until released; `reached` settles when the action is inside it. */
function held<T>(answer: (...args: any[]) => T) {
  let release!: () => void, reached!: () => void;
  const gate = new Promise<void>(y => { release = y; }), inside = new Promise<void>(y => { reached = y; });
  return { fn: vi.fn(async (...args: any[]) => { reached(); await gate; return answer(...args); }), inside, release: () => release() };
}

describe("rooms: the admin permit is re-checked after the group read", () => {
  async function world() {
    const r = await s3bRig(); rigs.push(r);
    const bea = r.addPerson("bea", "Bea"), group = randomUUID();
    const search = held(() => ({ ok: true, groups: [{ objectId: group, cn: "Project", dn: "CN=Project,DC=test" }], truncated: false }));
    const members = held((key: unknown) => ({ ok: true, group: { key, name: "Project" }, people: [{ key: bea, login: "bea", displayName: "Bea", dn: "private", groups: [] }] }));
    r.directory.searchPolicyGroups = search.fn as never;
    r.directory.roomGroupMembers = members.fn as never;
    await r.restartHttp();
    const admin = await r.signIn("admin"), gate = revocableAdmin();
    const rooms = () => (r.db.prepare("SELECT COUNT(*) n FROM hub_group_rooms").get() as { n: number }).n;
    return { r, bea, group, admin, gate, search, members, rooms };
  }

  it("group search: revoked while the directory searches → refused, the group never shown", async () => {
    const w = await world();
    const out = w.r.call(w.admin, "GET", "/hub/v1/rooms/candidates?kind=group&q=Pr");
    await w.search.inside; w.gate.revoke(); w.search.release();
    const res = await out;
    expect(res.status).toBe(403); expect(res.text).not.toContain("Project");
  });
  it("create with a group: revoked while the group's people are read → refused, no room", async () => {
    const w = await world(), before = w.rooms();
    const out = w.r.call(w.admin, "POST", "/hub/v1/rooms", { name: "Project room", groups: [w.group] });
    await w.members.inside; w.gate.revoke(); w.members.release();
    expect((await out).status).toBe(403); expect(w.rooms()).toBe(before);
  });
  it("add a group to a room: revoked while the group's people are read → refused, nobody added", async () => {
    const w = await world();
    const id = (await w.r.call(w.admin, "POST", "/hub/v1/rooms", { name: "Mine" })).json.room.id;
    const out = w.r.call(w.admin, "POST", `/hub/v1/rooms/${id}/members`, { kind: "group", id: w.group });
    await w.members.inside; w.gate.revoke(); w.members.release();
    expect((await out).status).toBe(403);
    expect((await w.r.call(w.admin, "GET", `/hub/v1/rooms/${id}`)).json.members).toHaveLength(1);
  });
  it("control: not revoked, the same held reads go through", async () => {
    const w = await world();
    const out = w.r.call(w.admin, "POST", "/hub/v1/rooms", { name: "Project room", groups: [w.group], people: [personKeyString(w.bea)] });
    await w.members.inside; w.members.release();
    const res = await out; expect([res.status, res.json]).toEqual([200, expect.anything()]);
  });
});

describe("\"Allow access\": the admin permit is re-checked after the group read", () => {
  async function world() {
    const at = Date.now();
    const r = await s3bRig({ now: () => at }); rigs.push(r);
    const owner = r.admin, recipient = r.addPerson("alex", "Alex Chen");
    const group = { realm: "corp", objectId: randomUUID() }, dn = "CN=Engineering,DC=example,DC=test";
    const resolve = held(() => ({ ok: true, group: { key: group, dn } }));
    const search = held(() => ({ ok: true, groups: [{ objectId: group.objectId, cn: "Engineering", dn }], truncated: false }));
    Object.assign(r.directory, {
      groupPolicy: "ad-direct-guid",
      resolvePolicyGroup: resolve.fn,
      readPolicyGroups: vi.fn(async (key: PersonKey) => ({ kind: "complete", person: { ...key }, groups: key.objectId === recipient.objectId ? [group.objectId] : [], observedAt: at })),
      searchPolicyGroups: search.fn,
    });
    groupPolicyMigration(r.hubId, "corp", "directory-v1").up(r.db);
    const policy = createHubGroupPolicyStore({ db: r.db, hubId: r.hubId, realm: "corp", generation: "directory-v1", directory: r.directory,
      audit: { appendInTransaction() {} } as never, current: () => true, now: () => at });
    (r.httpDeps as any).grantDirectory = { policy: () => policy, binding: () => ({ kind: "ready" }) };
    await r.signIn("admin");
    const gate = revocableAdmin(), exposureId = randomUUID(), fleetId = randomUUID();
    r.store.mutate({ requestId: randomUUID(), actor: { kind: "local-host" }, action: "fixture", result: "completed", at }, state => {
      state.fleets.push({ id: fleetId, owner, generation: 1, status: "active", credentialHash: "a".repeat(64) });
    });
    const link = r.link(fleetId, owner, 1, FEATURES);
    await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [{ id: exposureId, fleetId: link.fleetId, owner,
      displayName: "Shared agent", revision: 1, state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) }] }, link) as never, link);
    const grants = () => (r.db.prepare("SELECT COUNT(*) n FROM hub_grants").get() as { n: number }).n;
    const agent = { exposureId, exposureRevision: 1 };
    const grant = async () => (await r.http.owner({ op: "grant", operationId: randomUUID(), input: {
      ...agent, days: 90, subject: { kind: "group", group, dn }, } }, link)).result;
    const find = async () => (await r.http.owner({ op: "search", input: { ...agent, kind: "group", q: "En" } }, link)).result;
    return { gate, resolve, search, grants, grant, find };
  }

  it("a group grant: revoked while the group is resolved → refused, no grant", async () => {
    const w = await world();
    const out = w.grant();
    await w.resolve.inside; w.gate.revoke(); w.resolve.release();
    expect(await out).toMatchObject({ ok: false }); expect(w.grants()).toBe(0);
  });
  it("group search: revoked while the directory searches → no groups returned", async () => {
    const w = await world();
    const out = w.find();
    await w.search.inside; w.gate.revoke(); w.search.release();
    const res = await out;
    expect(res).toMatchObject({ ok: false }); expect(JSON.stringify(res)).not.toContain("Engineering");
  });
  it("control: not revoked, the held group grant goes through", async () => {
    const w = await world();
    const out = w.grant();
    await w.resolve.inside; w.resolve.release();
    expect(await out).toMatchObject({ ok: true }); expect(w.grants()).toBe(1);
  });
});
