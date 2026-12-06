/**
 * M-4147 (user, hmsg-a920bf8b): only a Hub admin adds a whole AD group — to a room (create, add members, the group
 * preview and search) or as an agent's "who may ask" grant (and its group search). A member picks people or teams.
 * Existing group members and grants keep working, stay listed, and their owner can still remove them.
 * Real HTTP/session/SQLite (the s3b rig); inert directory facts, no account.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { FEATURES } from "./helpers/hub-owner-manage-world.js";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { personKeyString } from "../src/hub/identity.js";
import { HubCore } from "../src/hub/http/core.js";
import { createHubGroupPolicyStore, groupPolicyMigration } from "../src/hub/group-policy/store.js";
import type { PersonKey } from "../src/hub/types.js";

type Rig = Awaited<ReturnType<typeof s3bRig>>;
const rigs: Rig[] = [];
afterEach(async () => { for (const r of rigs.splice(0)) await r.close(); vi.restoreAllMocks(); });

describe("rooms: AD groups are a Hub admin's", () => {
  async function world() {
    const r = await s3bRig(); rigs.push(r);
    const alex = r.addPerson("alex", "Alex"), bea = r.addPerson("bea", "Bea"), group = randomUUID();
    r.directory.searchPolicyGroups = async () => ({ ok: true, groups: [{ objectId: group, cn: "Project", dn: "CN=Project,DC=test" }], truncated: false });
    r.directory.roomGroupMembers = async key => ({ ok: true, group: { key, name: "Project" }, people: [{ key: bea, login: "bea", displayName: "Bea", dn: "private", groups: [] }] });
    await r.restartHttp();
    const admin = await r.signIn("admin"), a = await r.signIn("alex"), b = await r.signIn("bea");
    // Alex may start rooms (a room creator), but is not a Hub admin.
    expect((await r.call(admin, "PUT", "/hub/v1/admin/rooms/creators", { people: [personKeyString(alex)], teams: [] })).status).toBe(200);
    const count = () => (r.db.prepare("SELECT COUNT(*) n FROM hub_group_rooms").get() as { n: number }).n;
    return { r, alex, bea, group, admin, a, b, count };
  }

  it("a member: group search, group preview and a room created with a group are refused; people and teams still work", async () => {
    const w = await world(), before = w.count();
    const search = await w.r.call(w.a, "GET", "/hub/v1/rooms/candidates?kind=group&q=Pr");
    expect(search.status).toBe(403); expect(search.json).toEqual({ code: "groups-admin-only" }); expect(search.text).not.toContain("Project");
    const preview = await w.r.call(w.a, "GET", `/hub/v1/rooms/candidates/group/${w.group}`);
    expect(preview.status).toBe(403); expect(preview.json).toEqual({ code: "groups-admin-only" });
    const made = await w.r.call(w.a, "POST", "/hub/v1/rooms", { name: "With a group", groups: [w.group], people: [personKeyString(w.bea)] });
    expect(made.status).toBe(403); expect(made.json).toEqual({ code: "groups-admin-only" });
    expect(w.count()).toBe(before);
    expect((await w.r.call(w.a, "GET", "/hub/v1/rooms/candidates?kind=person&q=Be")).status).toBe(200);
    const plain = await w.r.call(w.a, "POST", "/hub/v1/rooms", { name: "People only", people: [personKeyString(w.bea)] });
    expect(plain.status).toBe(200); expect(w.count()).toBe(before + 1);
  });

  it("a member who manages a room cannot add a group to it; a person still can", async () => {
    const w = await world(), id = (await w.r.call(w.a, "POST", "/hub/v1/rooms", { name: "Mine" })).json.room.id;
    const added = await w.r.call(w.a, "POST", `/hub/v1/rooms/${id}/members`, { kind: "group", id: w.group });
    expect(added.status).toBe(403); expect(added.json).toEqual({ code: "groups-admin-only" });
    expect((await w.r.call(w.a, "GET", `/hub/v1/rooms/${id}`)).json.members).toHaveLength(1);
    expect((await w.r.call(w.a, "POST", `/hub/v1/rooms/${id}/members`, { kind: "person", id: personKeyString(w.bea) })).status).toBe(200);
  });

  it("a Hub admin: group search, preview, create and add are unchanged; the group's people stay members a manager can remove", async () => {
    const w = await world();
    expect((await w.r.call(w.admin, "GET", "/hub/v1/rooms/candidates?kind=group&q=Pr")).json.candidates).toEqual([{ kind: "group", id: w.group, name: "Project" }]);
    expect((await w.r.call(w.admin, "GET", `/hub/v1/rooms/candidates/group/${w.group}`)).json).toEqual({ kind: "group", id: w.group, name: "Project", people: 1 });
    const made = await w.r.call(w.admin, "POST", "/hub/v1/rooms", { name: "Project room", groups: [w.group], people: [personKeyString(w.alex)] });
    expect(made.status).toBe(200);
    const id = made.json.room.id;
    // Alex manages the room the admin made; Bea came in through the group.
    const alexId = (await w.r.call(w.a, "GET", `/hub/v1/rooms/${id}`)).json.me.id as string;
    expect((await w.r.call(w.admin, "PATCH", `/hub/v1/rooms/${id}/members/${alexId}`, { role: "manager" })).status).toBe(200);
    const room = (await w.r.call(w.a, "GET", `/hub/v1/rooms/${id}`)).json;
    expect(room.members).toHaveLength(3);
    const beaId = (await w.r.call(w.b, "GET", `/hub/v1/rooms/${id}`)).json.me.id as string;
    expect((await w.r.call(w.a, "DELETE", `/hub/v1/rooms/${id}/members/${beaId}`)).status).toBe(200);   // a non-admin manager removes a group-added person
    expect((await w.r.call(w.a, "GET", `/hub/v1/rooms/${id}`)).json.members).toHaveLength(2);
    const other = (await w.r.call(w.admin, "POST", "/hub/v1/rooms", { name: "Second" })).json.room.id;
    expect((await w.r.call(w.admin, "POST", `/hub/v1/rooms/${other}/members`, { kind: "group", id: w.group })).status).toBe(200);
  });
});

describe("\"Allow access to <agent>\": an AD-group grant is a Hub admin's", () => {
  async function world() {
    const at = Date.now();
    const r = await s3bRig({ now: () => at }); rigs.push(r);
    const owner = r.addPerson("olivia"), recipient = r.addPerson("alex", "Alex Chen");
    const group = { realm: "corp", objectId: randomUUID() }, dn = "CN=Engineering,DC=example,DC=test";
    Object.assign(r.directory, {
      groupPolicy: "ad-direct-guid",
      resolvePolicyGroup: vi.fn(async (input: string) => input === dn ? { ok: true, group: { key: group, dn } } : { ok: false, reason: "not-found" }),
      readPolicyGroups: vi.fn(async (key: PersonKey) => ({ kind: "complete", person: { ...key }, groups: key.objectId === recipient.objectId ? [group.objectId] : [], observedAt: at })),
      searchPolicyGroups: vi.fn(async () => ({ ok: true, groups: [{ objectId: group.objectId, cn: "Engineering", dn }], truncated: false })),
      searchGrantPeople: vi.fn(async () => ({ ok: true, people: [{ person: recipient, login: "alex", displayName: "Alex Chen" }], truncated: false })),
      lookupForGrant: vi.fn(async (login: string) => login === "alex" ? { ok: true, person: { key: recipient, login, dn: "private", groups: [] } } : { ok: false, reason: "not-found" }),
    });
    groupPolicyMigration(r.hubId, "corp", "directory-v1").up(r.db);
    const policy = createHubGroupPolicyStore({ db: r.db, hubId: r.hubId, realm: "corp", generation: "directory-v1", directory: r.directory,
      audit: { appendInTransaction() {} } as never, current: () => true, now: () => at });
    (r.httpDeps as any).grantDirectory = { policy: () => policy, binding: () => ({ kind: "ready" }) };
    const browser = await r.signIn("olivia"), asker = await r.signIn("alex");
    const exposureId = randomUUID(), fleetId = randomUUID(), link = r.link(fleetId, owner, 1, FEATURES);
    r.store.mutate({ requestId: randomUUID(), actor: { kind: "local-host" }, action: "fixture", result: "completed", at }, state => {
      state.fleets.push({ id: fleetId, owner, generation: 1, status: "active", credentialHash: "a".repeat(64) });
    });
    await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [{ id: exposureId, fleetId: link.fleetId, owner,
      displayName: "Shared agent", revision: 1, state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) }] }, link) as never, link);
    const call = async (op: string, input: unknown, operationId?: string) =>
      (await r.http.owner({ op, input, ...(operationId ? { operationId } : {}) } as never, link)).result;
    const groupInput = { exposureId, exposureRevision: 1, days: 90, subject: { kind: "group", group, dn } };
    const groupGrant = () => call("grant", groupInput, randomUUID());
    const search = (kind: "person" | "group") => call("search", { exposureId, exposureRevision: 1, kind, q: "En" });
    const preview = () => call("grant-preview", groupInput);
    const grants = () => (r.db.prepare("SELECT COUNT(*) n FROM hub_grants").get() as { n: number }).n;
    return { r, owner, recipient, group, dn, browser, asker, exposureId, call, groupGrant, search, preview, grants };
  }

  it("an owner who is not a Hub admin: a group grant is refused and group search answers unsupported; a person grant works", async () => {
    const w = await world();
    const out = await w.groupGrant();
    expect(out).toMatchObject({ ok: false, code: "denied" }); expect(w.grants()).toBe(0);
    expect((w.r.directory as any).resolvePolicyGroup).not.toHaveBeenCalled();
    const found = await w.search("group");
    expect(found).toMatchObject({ ok: true, value: { ok: false, reason: "unsupported" } });
    expect((w.r.directory as any).searchPolicyGroups).not.toHaveBeenCalled();
    const preview = await w.preview();
    expect(preview).toMatchObject({ ok: false, code: "denied" });
    expect(JSON.stringify(preview)).not.toContain("Alex");
    expect(await w.search("person")).toMatchObject({ ok: true, value: { ok: true } });
    expect(await w.call("grant", { exposureId: w.exposureId, exposureRevision: 1, login: "alex", days: 7,
      subject: { kind: "person", person: w.recipient } }, randomUUID())).toMatchObject({ ok: true });
  });

  it("a group grant made while the owner was a Hub admin keeps applying, stays listed, and its owner can still revoke it", async () => {
    const w = await world();
    const real = HubCore.prototype.management;
    const spy = vi.spyOn(HubCore.prototype, "management").mockImplementation(async function (this: HubCore, _ctx, permission) {
      return { actor: {} as never, assertCurrent: () => {} } as never;
    });
    const made = await w.groupGrant();
    spy.mockRestore(); expect(HubCore.prototype.management).toBe(real);
    if (!made.ok || made.op !== "grant") throw Error(`group grant refused: ${JSON.stringify(made)}`);
    const grantId = made.value.grantId;
    expect(await w.groupGrant()).toMatchObject({ ok: false, code: "denied" });
    const mine = await w.call("grants", { exposureId: w.exposureId });
    expect(JSON.stringify(mine)).toContain(grantId);
    const asked = await w.r.call(w.asker, "GET", "/hub/v1/exposures");
    expect(asked.json.askable.map((x: any) => x.grant.id)).toEqual([grantId]);
    expect(await w.call("revoke", { grantId, revision: 1 }, randomUUID())).toMatchObject({ ok: true });
    expect((await w.r.call(w.asker, "GET", "/hub/v1/exposures")).json.askable).toEqual([]);
  });
});
