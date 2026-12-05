import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import { HubPreviousAccess } from "../src/hub/sharing-previous-access.js";
import { HubAgentCatalogs } from "../src/hub/agent-catalog.js";
import { HubCore } from "../src/hub/http/core.js";
import { FEATURES } from "./helpers/hub-owner-manage-world.js";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import type { HubFleetExposure, HubRequestContext } from "../src/hub/types.js";
let rig: Awaited<ReturnType<typeof s3bRig>> | undefined;
afterEach(async () => { await rig?.close(); rig = undefined; });
async function world() {
  let now = 1_800_000_000_000;
  const r = rig = await s3bRig({ now: () => now }), owner = r.addPerson("owner", "Owner");
  r.addPerson("reader", "Reader"); const fleetId = randomUUID(), exposureId = randomUUID();
  r.store.mutate({ requestId: randomUUID(), at: now, actor: { kind: "local-host" }, action: "fixture", result: "completed" }, state => {
    state.fleets.push({ id: fleetId, owner, generation: 1, credentialHash: "a".repeat(64), status: "active" });
  });
  await r.signIn("reader");
  const browser = await r.signIn("owner"), other = await r.signIn("admin");
  const link = r.link(fleetId, owner, 1, [...FEATURES, "room-ask-v1"]);
  r.http.memberConnected!(link);
  const exposure = (revision: number): HubFleetExposure => ({ id: exposureId, fleetId, owner, revision, displayName: "Documents", state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) });
  const snapshot = async (rows: HubFleetExposure[], revision: number) => r.http.receive(r.frame("exposure.snapshot", { revision, exposures: rows }, link), link);
  const ownerCall = async (op: string, input: unknown, operationId?: string) =>
    (await r.http.owner({ op, input, ...(operationId ? { operationId } : {}) } as never, link)).result;
  return { r, browser, other, link, fleetId, exposureId, exposure, snapshot, ownerCall, now: () => now, setNow: (value: number) => { now = value; } };
}
it("offers a retained list but never restores it until explicitly selected; selection keeps expiry and is replay safe", async () => {
  const w = await world(); await w.snapshot([w.exposure(1)], 1);
  const granted = await w.r.fixtureGrant(w.browser, { exposureId: w.exposureId, exposureRevision: 1, login: "reader", days: 7 });
  expect(granted.status).toBe(200); const grant = granted.json.grant;
  const reader = await w.r.signIn("reader");
  const opened = await w.r.call(reader, "POST", "/hub/v1/rooms", { exposureId: w.exposureId, grantId: grant.id });
  const room = opened.json.room.id;
  await w.snapshot([], 2); await w.snapshot([w.exposure(3)], 3);
  expect(w.r.db.prepare("SELECT state FROM hub_rooms WHERE id=?").get(room)).toEqual({ state: "closed" });
  expect(w.r.db.prepare("SELECT id FROM hub_grants WHERE state='active'").all()).toEqual([]);
  const exposureId = w.exposureId;
  const preview = await w.ownerCall("previous-view", { exposureId });
  if (!preview.ok || preview.op !== "previous-view" || !preview.value.previous) throw Error("missing previous list");
  expect(preview.value.previous).toMatchObject({ count: 1, expiresAt: w.now() + 86_400_000 });
  const input = { exposureId, revision: 3, digest: preview.value.previous.digest };
  expect(await w.ownerCall("previous-use", { ...input, revision: 1 }, randomUUID())).toMatchObject({ ok: false, code: "conflict" });
  expect(await w.ownerCall("previous-use", { ...input, digest: "0".repeat(64) }, randomUUID())).toMatchObject({ ok: false, code: "conflict" });
  const operationId = randomUUID();
  const used = await w.ownerCall("previous-use", input, operationId);
  expect(used).toMatchObject({ ok: true, value: { count: 1 } });
  expect(await w.ownerCall("previous-use", input, operationId)).toEqual(used);
  const active = w.r.db.prepare("SELECT id,exposure_revision,expires_at FROM hub_grants WHERE state='active'").all() as any[];
  expect(active).toHaveLength(1); expect(active[0]).toMatchObject({ exposure_revision: 3, expires_at: grant.expiresAt }); expect(active[0].id).not.toBe(grant.id);
  expect(w.r.db.prepare("SELECT state, grant_id FROM hub_rooms WHERE id=?").get(room)).toEqual({ state: "active", grant_id: active[0].id });
  w.r.db.prepare("UPDATE hub_grants SET state='revoked',revision=revision+1 WHERE id=?").run(active[0].id);
  expect(await w.ownerCall("previous-use", input, operationId)).toEqual(used);
  expect(w.r.db.prepare("SELECT id FROM hub_grants WHERE state='active'").all()).toEqual([]);
  w.setNow(w.now() + 86_400_000);
  expect(await w.ownerCall("previous-view", { exposureId })).toMatchObject({ ok: true, value: { previous: null } });
  expect(await w.ownerCall("previous-use", input, randomUUID())).toMatchObject({ ok: false, code: "conflict" });
});

it("does not carry retained access over to a new Fleet generation", async () => {
  const w = await world();
  await w.snapshot([w.exposure(1)], 1);
  expect((await w.r.fixtureGrant(w.browser, { exposureId: w.exposureId, exposureRevision: 1, login: "reader", days: 7 })).status).toBe(200);
  await w.snapshot([], 2);
  await w.snapshot([w.exposure(3)], 3);
  expect(await w.ownerCall("previous-view", { exposureId: w.exposureId })).toMatchObject({ ok: true, value: { previous: { count: 1 } } });
  w.r.store.mutate({ requestId: randomUUID(), at: w.now(), actor: { kind: "local-host" }, action: "fixture", result: "completed" }, state => { state.fleets.find(x => x.id === w.fleetId)!.generation++; });
  expect(await w.ownerCall("previous-view", { exposureId: w.exposureId })).toMatchObject({ ok: true, value: { previous: null } });
});

it("refuses an application-shaped directory actor on every owner-only page service", async () => {
 const w = await world(), core = new HubCore(w.r.httpDeps, w.r.sql), catalogs = new HubAgentCatalogs(core), previous = new HubPreviousAccess(core, catalogs);
 const owner = w.r.store.read().fleets.find(f => f.id === w.fleetId)!.owner;
 const ctx: HubRequestContext = { requestId: randomUUID(), requirePerson: async () => owner, requireAdmin: async () => { throw Error("not used"); }, current: async () => ({ kind: "directory", person: owner, sessionId: `mcp:${randomUUID()}` }), isCurrent: () => true };
 await expect(catalogs.refresh(ctx, { fleetId: w.fleetId })).rejects.toMatchObject({ code: "denied" });
 await expect(previous.view(ctx, w.exposureId)).rejects.toMatchObject({ code: "denied" });
 await expect(previous.use(ctx, w.exposureId, { revision: 1, digest: "a".repeat(64) })).rejects.toMatchObject({ code: "denied" });
 expect(w.r.sent.filter(x => x.frame.type === "agent.catalog-refresh")).toHaveLength(0); catalogs.close();
});
