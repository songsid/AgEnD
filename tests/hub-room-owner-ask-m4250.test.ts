/** M-4250: a room's Members panel offers the owner a one-to-one with their own published agent, with no grant (#4728). */
import { afterEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { HubCore } from "../src/hub/http/core.js";
import { HubProtocolError } from "../src/hub/validation.js";
import { personKeyString } from "../src/hub/identity.js";
import { ownerServiceFixture } from "./helpers/hub-owner-service-fixture.js";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { groupPolicyMigration, createHubGroupPolicyStore, inspectHubGroupPolicyBinding } from "../src/hub/group-policy/store.js";
import { HUB_GROUP_RESOURCES_MIGRATION } from "../src/hub/group-policy/resources.js";
import { createHubGroupAuthorization } from "../src/hub/group-policy/authorization.js";
import type { PersonKey } from "../src/hub/types.js";

let r: Awaited<ReturnType<typeof s3bRig>> | undefined;
afterEach(async () => { await r?.close(); r = undefined; vi.restoreAllMocks(); });
async function world() {
  r = await s3bRig();
  const member = r.addPerson("member", "Member");
  const owner = await r.signIn("admin"), m = await r.signIn("member");
  const exposureId = randomUUID(), link = r.link(randomUUID(), r.admin);
  await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [{ id: exposureId, fleetId: link.fleetId, owner: r.admin,
    displayName: "ISO Flow Analyst", revision: 1, state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) }] }, link) as never, link);
  const room = await r.call(owner, "POST", "/hub/v1/rooms", { name: "Flow review", people: [personKeyString(member)], agents: [exposureId] });
  expect(room.status).toBe(200);
  const canAsk = async (browser: typeof m) => {
    const detail = await r!.call(browser, "GET", `/hub/v1/rooms/${room.json.room.id}`);
    expect(detail.status).toBe(200);
    return detail.json.members.find((x: { id: string }) => x.id === exposureId).canAsk;
  };
  return { owner, m, member, exposureId, canAsk };
}

it("offers the owner the one-to-one with no grant, and it opens the same owner chat as New chat", async () => {
  const w = await world();
  expect(await w.canAsk(w.owner)).toBe(true);
  expect(await w.canAsk(w.m)).toBe(false);
  expect(r!.db.prepare("SELECT count(*) AS n FROM hub_grants").get()).toEqual({ n: 0 });
  const catalog = await r!.call(w.owner, "GET", "/hub/v1/exposures");
  expect(catalog.json.mine[0]).toMatchObject({ id: w.exposureId, canAskAsOwner: true });
  const first = await r!.call(w.owner, "POST", "/hub/v1/rooms", { exposureId: w.exposureId });
  expect(first.status).toBe(200);
  expect((await r!.call(w.owner, "POST", "/hub/v1/rooms", { exposureId: w.exposureId })).json.room.id).toBe(first.json.room.id);
  expect(r!.db.prepare("SELECT count(*) AS n FROM hub_grants").get()).toEqual({ n: 0 });
});

it("offers no one-to-one when the owner's agent is paused, frozen or withdrawn", async () => {
  const w = await world();
  r!.db.prepare("UPDATE hub_exposures SET sharing_paused=1 WHERE id=?").run(w.exposureId);
  expect(await w.canAsk(w.owner)).toBe(false);
  r!.db.prepare("UPDATE hub_exposures SET sharing_paused=0 WHERE id=?").run(w.exposureId);
  expect(await w.canAsk(w.owner)).toBe(true);
  await r!.fixtureFreeze(w.owner, w.exposureId, 1);
  expect(await w.canAsk(w.owner)).toBe(false);
  r!.db.prepare("UPDATE hub_exposures SET state='withdrawn',frozen_through=0 WHERE id=?").run(w.exposureId);
  expect(await w.canAsk(w.owner)).toBe(false);
});

it("offers no one-to-one when group policy denies the owner asking", async () => {
  const w = await world();
  r!.httpDeps.groups = { asker: async () => { throw new HubProtocolError("denied"); }, check: async () => ({ source: "legacy", assertCurrent() {} }) } as never;
  expect(await w.canAsk(w.owner)).toBe(false);
});

it("keeps non-owners on grants only: a person grant offers it, its revocation takes it away", async () => {
  const w = await world();
  const service = ownerServiceFixture(new HubCore(r!.httpDeps, r!.sql));
  const grant = await service.grant(w.owner, { exposureId: w.exposureId, exposureRevision: 1, days: 1, login: "member" });
  expect(grant.status).toBe(200);
  expect(await w.canAsk(w.m)).toBe(true);
  expect((await r!.fixtureRevokeGrant(w.owner, grant.json.grant.id, 1)).status).toBe(200);
  expect(await w.canAsk(w.m)).toBe(false);
  expect(await w.canAsk(w.owner)).toBe(true);
});

// Prism/Fable #4968: one asker permit (as the catalog's canAskAsOwner); each owner hint is rechecked when the reply is
// built, and a stale one drops only that hint, never the reply.
async function twoAgents(opts: { realAudit?: boolean } = {}) {
  r = await s3bRig(opts);
  const member = r.addPerson("member", "Member"), owner = await r.signIn("admin");
  const fleets = [randomUUID(), randomUUID()], ids: string[] = [randomUUID(), randomUUID()];
  r.store.mutate({ at: Date.now(), requestId: randomUUID(), actor: { kind: "local-host" }, action: "fixture.fleet", result: "completed" }, state => {
    for (const id of fleets) state.fleets.push({ id, owner: r!.admin, status: "active", generation: 1, credentialHash: "a".repeat(64) });
  });
  for (let n = 0; n < 2; n++) {
    const link = r.link(fleets[n]!, r.admin);
    await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [{ id: ids[n], fleetId: fleets[n], owner: r.admin,
      displayName: n ? "Second agent" : "First agent", revision: 1, state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) }] }, link) as never, link);
  }
  const room = await r.call(owner, "POST", "/hub/v1/rooms", { name: "Two agents", people: [personKeyString(member)], agents: ids });
  expect(room.status).toBe(200);
  const detail = () => r!.call(owner, "GET", `/hub/v1/rooms/${room.json.room.id}`);
  const asks = (json: any) => ids.map(id => json.members.find((x: { id: string }) => x.id === id).canAsk);
  const revokeFirstFleet = () => r!.store.mutate({ at: Date.now(), requestId: randomUUID(), actor: { kind: "local-host" }, action: "fixture.revoke", result: "completed" }, state => {
    const fleet = state.fleets.find(f => f.id === fleets[0]); if (fleet) fleet.status = "revoked";
  });
  // Group policy is on; `change` runs while the owner's asker permit is being taken (after the room was read).
  const fired = { n: 0 };
  const during = (change: () => void, stale = false) => {
    r!.httpDeps.groups = {
      asker: async () => { fired.n++; change(); return { source: "legacy", assertCurrent() { if (stale) throw new HubProtocolError("stale"); } }; },
      check: async () => ({ source: "legacy", assertCurrent() {} }),
    } as never;
  };
  return { owner, fleets, ids, detail, asks, during, fired, revokeFirstFleet };
}

it("drops only a paused agent's hint when it is paused after the room was read; the room still answers", async () => {
  const w = await twoAgents();
  expect(w.asks((await w.detail()).json)).toEqual([true, true]);
  w.during(() => { r!.db.prepare("UPDATE hub_exposures SET sharing_paused=1 WHERE id=?").run(w.ids[0]); });
  const reply = await w.detail();
  expect(w.fired.n).toBe(1);
  expect(reply.status).toBe(200);
  expect(w.asks(reply.json)).toEqual([false, true]);
});

it("drops the hint when the agent's Fleet is removed after the room was read, while its exposure row stays published", async () => {
  const w = await twoAgents();
  w.during(() => { w.revokeFirstFleet(); });
  const reply = await w.detail();
  expect(w.fired.n).toBe(1);
  expect(reply.status).toBe(200);
  expect(r!.db.prepare("SELECT state FROM hub_exposures WHERE id=?").get(w.ids[0])).toEqual({ state: "published" });
  expect(w.asks(reply.json)).toEqual([false, true]);
});

it("drops the hint when the Fleet is removed after a legacy (no group policy) asker permit; the room still answers", async () => {
  const w = await twoAgents();
  // The legacy permit checks nothing of the agent: only the reply's own Fleet read can drop the hint.
  const real = HubCore.prototype.groupAsker; let calls = 0;
  vi.spyOn(HubCore.prototype, "groupAsker").mockImplementation(async function (this: HubCore, ...args: Parameters<HubCore["groupAsker"]>) {
    const permit = await real.apply(this, args); calls++; w.revokeFirstFleet(); return permit;
  });
  const reply = await w.detail();
  expect(calls).toBe(1);
  expect(reply.status).toBe(200);
  expect(r!.db.prepare("SELECT state FROM hub_exposures WHERE id=?").get(w.ids[0])).toEqual({ state: "published" });
  expect(w.asks(reply.json)).toEqual([false, true]);
});

it("drops every owner hint when the asker permit is stale by the time the reply is built (policy or session changed); the room still answers", async () => {
  const w = await twoAgents();
  w.during(() => {}, true);
  const reply = await w.detail();
  expect(w.fired.n).toBe(1);
  expect(reply.status).toBe(200);
  expect(w.asks(reply.json)).toEqual([false, false]);
});

it("asserts the shared asker permit once per reply under a real enabled group policy, and follows that policy", async () => {
  const w = await twoAgents({ realAudit: true }), group = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  groupPolicyMigration(r!.hubId, "corp", "generation-1").up(r!.db); HUB_GROUP_RESOURCES_MIGRATION.up(r!.db);
  Object.assign(r!.directory, { groupPolicy: "ad-direct-guid", readPolicyGroups: async (person: PersonKey) => ({ kind: "complete", person, groups: [group], observedAt: Date.now() }) });
  const current = () => true, context = { requestId: randomUUID(), current }, now = () => Date.now();
  const policy = createHubGroupPolicyStore({ db: r!.db, hubId: r!.hubId, realm: "corp", generation: "generation-1", directory: r!.directory, audit: r!.auditStore!, current, now });
  const allow = (capabilities: string[]) => policy.replace({ ...policy.read(), state: "enabled", groups: [{ group: { realm: "corp", objectId: group },
    dn: "CN=Example,DC=example,DC=test", allow: capabilities as never, maxFleets: 2 }] }, r!.admin, context);
  allow(["ask_agents"]);
  r!.httpDeps.groups = createHubGroupAuthorization({ db: r!.db, administrator: r!.admin, policy: () => policy,
    binding: () => inspectHubGroupPolicyBinding(r!.db, r!.hubId, "corp", "generation-1"), audit: r!.auditStore!, current, now,
    version: () => r!.store.read().revocationVersion, advanceAuthorization: () => {}, refreshAuthorization: () => {} });
  const real = HubCore.prototype.groupAsker; let asserted = 0, taken = 0;
  vi.spyOn(HubCore.prototype, "groupAsker").mockImplementation(async function (this: HubCore, ...args: Parameters<HubCore["groupAsker"]>) {
    const permit = await real.apply(this, args); taken++;
    return { ...permit, assertCurrent: () => { asserted++; permit.assertCurrent(); } };
  });
  const reply = await w.detail();
  expect(reply.status).toBe(200);
  expect(w.asks(reply.json)).toEqual([true, true]);
  expect([taken, asserted]).toEqual([1, 1]);
  allow(["publish_agents"]);
  expect(w.asks((await w.detail()).json)).toEqual([false, false]);
});
