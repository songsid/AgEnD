/** M-4250: a room's Members panel offers the owner a one-to-one with their own published agent, with no grant (#4728). */
import { afterEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { HubCore } from "../src/hub/http/core.js";
import { HubProtocolError } from "../src/hub/validation.js";
import { personKeyString } from "../src/hub/identity.js";
import { ownerServiceFixture } from "./helpers/hub-owner-service-fixture.js";
import { s3bRig } from "./helpers/hub-s3b-rig.js";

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

// Prism #4968: each owner hint is rechecked when the reply is built; a stale one drops only that agent's hint.
async function twoAgents() {
  r = await s3bRig();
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
  // While the second agent's group-policy check runs, `change` alters the agent checked first (whose permit is already held).
  const fired = { n: 0, first: -1 };
  const during = (change: (index: number) => void) => {
    const seen: number[] = [];
    r!.httpDeps.groups = {
      asker: async () => ({ source: "legacy", assertCurrent() {} }),
      check: async (target: { kind: string; id: string }) => {
        const index = ids.indexOf(target.id);
        if (target.kind === "exposure" && index >= 0 && !seen.includes(index)) {
          seen.push(index); if (seen.length === 2) { fired.n++; fired.first = seen[0]!; change(seen[0]!); }
        }
        return { source: "legacy", assertCurrent() {} };
      },
    } as never;
  };
  // The expected hints: false for the agent that was changed, true for the other.
  const expected = () => ids.map((_, n) => n !== fired.first);
  return { owner, fleets, ids, detail, asks, during, fired, expected };
}

it("drops only the earlier agent's hint when it is paused while a later agent is checked; the room still answers", async () => {
  const w = await twoAgents();
  expect(w.asks((await w.detail()).json)).toEqual([true, true]);
  w.during(n => { r!.db.prepare("UPDATE hub_exposures SET sharing_paused=1 WHERE id=?").run(w.ids[n]); });
  const reply = await w.detail();
  expect(w.fired.n).toBe(1);
  expect(reply.status).toBe(200);
  expect(w.asks(reply.json)).toEqual(w.expected());
});

it("drops the hint when the agent's Fleet is removed, read when the reply is built, while its exposure row stays published", async () => {
  const w = await twoAgents();
  w.during(n => { r!.store.mutate({ at: Date.now(), requestId: randomUUID(), actor: { kind: "local-host" }, action: "fixture.revoke", result: "completed" }, state => {
    const fleet = state.fleets.find(f => f.id === w.fleets[n]); if (fleet) fleet.status = "revoked";
  }); });
  const reply = await w.detail();
  expect(w.fired.n).toBe(1);
  expect(reply.status).toBe(200);
  expect(r!.db.prepare("SELECT state FROM hub_exposures WHERE id=?").get(w.ids[w.fired.first])).toEqual({ state: "published" });
  expect(w.asks(reply.json)).toEqual(w.expected());
  r!.httpDeps.groups = undefined as never;
  expect(w.asks((await w.detail()).json)).toEqual(w.expected());
});

it("drops the hint when the Fleet is removed after a legacy (no group policy) permit was taken; the room still answers", async () => {
  const w = await twoAgents();
  // Legacy permits recheck the exposure row only. Removing the first-checked agent's Fleet once the second permit is taken
  // leaves its row published and its permit current: only the reply's own Fleet read can drop the hint.
  const real = HubCore.prototype.groupExposure, order: string[] = [];
  vi.spyOn(HubCore.prototype, "groupExposure").mockImplementation(async function (this: HubCore, ...args: Parameters<HubCore["groupExposure"]>) {
    const permit = await real.apply(this, args); order.push(args[0]);
    if (order.length === 2) r!.store.mutate({ at: Date.now(), requestId: randomUUID(), actor: { kind: "local-host" }, action: "fixture.revoke", result: "completed" }, state => {
      const fleet = state.fleets.find(f => f.id === w.fleets[w.ids.indexOf(order[0]!)]); if (fleet) fleet.status = "revoked";
    });
    return permit;
  });
  const reply = await w.detail();
  expect(order).toHaveLength(2);
  expect(reply.status).toBe(200);
  const removed = w.ids.indexOf(order[0]!);
  expect(r!.db.prepare("SELECT state FROM hub_exposures WHERE id=?").get(w.ids[removed])).toEqual({ state: "published" });
  expect(w.asks(reply.json)).toEqual(w.ids.map((_, n) => n !== removed));
});
