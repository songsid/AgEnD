/** M-4250: a room's Members panel offers the owner a one-to-one with their own published agent, with no grant (#4728). */
import { afterEach, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { HubCore } from "../src/hub/http/core.js";
import { HubProtocolError } from "../src/hub/validation.js";
import { personKeyString } from "../src/hub/identity.js";
import { ownerServiceFixture } from "./helpers/hub-owner-service-fixture.js";
import { s3bRig } from "./helpers/hub-s3b-rig.js";

let r: Awaited<ReturnType<typeof s3bRig>> | undefined;
afterEach(async () => { await r?.close(); r = undefined; });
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
