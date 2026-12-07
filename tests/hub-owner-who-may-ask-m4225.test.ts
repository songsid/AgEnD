// M-4225 (f2d263d6 amended 12-07): the owner manages who may ask a shared agent on the Hub again. The browser routes call
// the same services as owner-manage-v1, so a change made on either side is the other side's next read.
import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import { HUB_UI_MODULES } from "../src/hub/http/compose.js";
import { DAY, asGroup, groupProfile, rigs, world } from "./helpers/hub-owner-manage-world.js";

afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.close();
});

const mine = async (w: Awaited<ReturnType<typeof world>>, browser: { cookie: string; csrf: string }) =>
  (await w.r.call(browser, "GET", "/hub/v1/exposures")).json.mine as any[];

it("offers the owner's who-may-ask page and its picker, and no route that shares or stops sharing", async () => {
  const w = await world();
  const owner = await w.r.signIn("owner");
  expect(owner.body).toMatchObject({ features: expect.arrayContaining(["owner-who-may-ask-v1", "sharing-pause-v1"]) });
  expect(HUB_UI_MODULES).toContain("hub-grant-picker.js");
  for (const path of ["/ui/hub/exposures", `/ui/hub/exposures?agent=${w.e1}`, `/ui/hub/exposures?agent=${w.e1}&grant=1`]) {
    expect((await w.r.call(owner, "GET", path)).status).toBe(200);
  }
  for (const [method, path] of [["POST", `/hub/v1/exposures/${w.e1}/freeze`], ["POST", "/hub/v1/me/agent-sharing"], ["GET", "/hub/v1/me/agents"],
    ["POST", `/hub/v1/exposures/${w.e1}/intro`], ["POST", `/hub/v1/exposures/${w.e1}/quota`], ["POST", `/hub/v1/exposures/${w.e1}/room-discovery`]]) {
    expect((await w.r.call(owner, method, path, method === "GET" ? undefined : {})).status).toBe(404);
  }
});

it("allows, extends and revokes from the Hub, and the Fleet's owner-manage view reads the same grants", async () => {
  const w = await world();
  const owner = await w.r.signIn("owner");
  const allowed = await w.r.call(owner, "POST", "/hub/v1/grants", { exposureId: w.e1, exposureRevision: 1, login: "reader", days: 7 });
  expect(allowed.status).toBe(200);
  const grant = allowed.json.grant;
  expect(grant).toMatchObject({ exposureId: w.e1, expiresAt: w.now() + 7 * DAY });
  const fleetSide = await w.call(w.link, "grants", { exposureId: w.e1 });
  expect(fleetSide.grants).toEqual([expect.objectContaining({ id: grant.id, revision: grant.revision, expiresAt: grant.expiresAt })]);

  // A shorter length never shortens a grant; a longer one moves its end and its revision.
  const shorter = await w.r.call(owner, "POST", `/hub/v1/grants/${grant.id}/extend`, { revision: grant.revision, days: 1 });
  expect(shorter).toMatchObject({ status: 409, json: { code: "not-longer" } });
  const extended = await w.r.call(owner, "POST", `/hub/v1/grants/${grant.id}/extend`, { revision: grant.revision, days: 30 });
  expect(extended.status).toBe(200);
  expect(extended.json.grant).toMatchObject({ id: grant.id, revision: grant.revision + 1, expiresAt: w.now() + 30 * DAY });
  expect((await w.call(w.link, "grants", { exposureId: w.e1 })).grants).toEqual([expect.objectContaining({ id: grant.id, expiresAt: w.now() + 30 * DAY })]);
  // The old revision is stale on both sides now.
  expect((await w.r.call(owner, "POST", `/hub/v1/grants/${grant.id}/extend`, { revision: grant.revision, days: 90 })).json).toEqual({ code: "conflict" });
  expect((await w.r.call(owner, "DELETE", `/hub/v1/grants/${grant.id}?revision=${grant.revision}`)).status).toBe(409);

  // A grant made from the Fleet shows on the Hub's next read, and a Hub revoke ends it for the Fleet too.
  const fromFleet = await w.call(w.link, "grant", { exposureId: w.e1, exposureRevision: 1, subject: { kind: "person", person: w.r.people.get("second")!.key }, login: "second", days: 7 }, randomUUID());
  expect((await mine(w, owner)).find(e => e.id === w.e1).grants.map((g: any) => g.id).sort()).toEqual([grant.id, fromFleet.grantId ?? fromFleet.id].sort());
  const revoked = await w.r.call(owner, "DELETE", `/hub/v1/grants/${grant.id}?revision=${grant.revision + 1}`);
  expect(revoked).toMatchObject({ status: 200, json: { ok: true } });
  expect((await w.call(w.link, "grants", { exposureId: w.e1 })).grants.map((g: any) => g.id)).not.toContain(grant.id);
  expect(w.r.db.prepare("SELECT state FROM hub_grants WHERE id=?").get(grant.id)).toEqual({ state: "revoked" });
});

it("refuses everyone but the owner, a stale revision and a request without the session's CSRF token", async () => {
  const w = await world();
  const owner = await w.r.signIn("owner"), reader = await w.r.signIn("reader");
  const grant = (await w.r.call(owner, "POST", "/hub/v1/grants", { exposureId: w.e1, exposureRevision: 1, login: "second", days: 7 })).json.grant;
  const before = w.r.db.prepare("SELECT * FROM hub_grants ORDER BY id").all();
  for (const [method, path, body] of [
    ["POST", "/hub/v1/grants", { exposureId: w.e1, exposureRevision: 1, login: "reader", days: 7 }],
    ["POST", `/hub/v1/grants/${grant.id}/extend`, { revision: grant.revision, days: 30 }],
    ["DELETE", `/hub/v1/grants/${grant.id}?revision=${grant.revision}`, undefined],
    ["GET", `/hub/v1/exposures/${w.e1}/activity`, undefined],
    ["GET", `/hub/v1/exposures/${w.e1}/rooms`, undefined],
    ["POST", `/hub/v1/exposures/${w.e1}/sharing`, { revision: 1, sharingEpoch: 0, paused: true }],
  ] as const) {
    expect(await w.r.call(reader, method, path, body)).toMatchObject({ status: 404, json: { code: "not-found" } });
  }
  expect((await w.r.call(owner, "POST", "/hub/v1/grants", { exposureId: w.e1, exposureRevision: 2, login: "reader", days: 7 })).status).toBe(409);
  const forged = { cookie: owner.cookie, csrf: "x".repeat(43) };
  expect(await w.r.call(forged, "POST", "/hub/v1/grants", { exposureId: w.e1, exposureRevision: 1, login: "reader", days: 7 })).toMatchObject({ status: 403, json: { code: "csrf" } });
  expect(await w.r.call(forged, "POST", `/hub/v1/exposures/${w.e1}/sharing`, { revision: 1, sharingEpoch: 0, paused: true })).toMatchObject({ status: 403, json: { code: "csrf" } });
  expect(await w.r.call(null, "GET", `/hub/v1/exposures/${w.e1}/activity`)).toMatchObject({ status: 401 });
  expect(w.r.db.prepare("SELECT * FROM hub_grants ORDER BY id").all()).toEqual(before);
  // Strict inputs (Prism #4922): an unknown body key or query parameter, or a repeated revision, is refused, not dropped.
  expect((await w.r.call(owner, "POST", `/hub/v1/grants/${grant.id}/extend`, { revision: grant.revision, days: 30, owner: "x" })).json).toEqual({ code: "invalid" });
  expect(await w.r.call(owner, "POST", "/hub/v1/grants", { exposureId: w.e1, exposureRevision: 1, login: "reader", days: 7, approvedBy: "x" })).toMatchObject({ status: 400, json: { code: "invalid" } });
  for (const query of [`revision=${grant.revision}&force=1`, `revision=${grant.revision}&revision=${grant.revision}`, ""]) {
    expect(await w.r.call(owner, "DELETE", `/hub/v1/grants/${grant.id}${query ? `?${query}` : ""}`), query).toMatchObject({ status: 400, json: { code: "invalid" } });
  }
  expect((await w.r.call(owner, "POST", `/hub/v1/exposures/${w.e1}/sharing?x=1`, { revision: 1, sharingEpoch: 0, paused: true })).status).toBe(400);
  expect(w.r.db.prepare("SELECT * FROM hub_grants ORDER BY id").all()).toEqual(before);
});

it("leaves a whole AD group's access to a Hub administrator", async () => {
  const w = await world();
  const owner = await w.r.signIn("owner");
  groupProfile(w);
  const grant = (await w.r.call(owner, "POST", "/hub/v1/grants", { exposureId: w.e1, exposureRevision: 1, login: "reader", days: 7 })).json.grant;
  asGroup(w, grant.id);
  expect(await w.r.call(owner, "POST", `/hub/v1/grants/${grant.id}/extend`, { revision: grant.revision, days: 30 })).toMatchObject({ status: 403, json: { code: "denied" } });
  expect(w.r.db.prepare("SELECT expires_at FROM hub_grants WHERE id=?").get(grant.id)).toEqual({ expires_at: w.now() + 7 * DAY });
  // Revoking narrows access, so the owner may still remove it.
  expect((await w.r.call(owner, "DELETE", `/hub/v1/grants/${grant.id}?revision=${grant.revision}`)).status).toBe(200);
});

it("keeps a whole AD group's Extend to the GUID group profile on both paths, including a profile change during the admin check", async () => {
  const w = await world({ ownerAdmin: true });
  const owner = await w.r.signIn("owner");
  groupProfile(w);
  const grant = (await w.r.call(owner, "POST", "/hub/v1/grants", { exposureId: w.e1, exposureRevision: 1, login: "reader", days: 7 })).json.grant;
  asGroup(w, grant.id);
  const row = () => w.r.db.prepare("SELECT expires_at, revision FROM hub_grants WHERE id=?").get(grant.id);
  const before = row();
  const browser = () => w.r.call(owner, "POST", `/hub/v1/grants/${grant.id}/extend`, { revision: grant.revision, days: 30 });
  const fleet = () => w.call(w.link, "extend", { grantId: grant.id, revision: grant.revision, days: 30 }, randomUUID());
  groupProfile(w, false);
  expect(await browser()).toMatchObject({ status: 400, json: { code: "incompatible" } });
  expect(await fleet()).toEqual(expect.objectContaining({ ok: false, code: "unsupported" }));
  expect(row()).toEqual(before);
  // The profile holds for the checks before the admin check (one read on the Hub path, two over the link), then goes.
  for (const [call, held, refusal] of [[browser, 1, { status: 400, json: { code: "incompatible" } }], [fleet, 2, { ok: false, code: "unsupported" }]] as const) {
    groupProfile(w);
    let reads = 0;
    Object.defineProperty(w.r.directory, "groupPolicy", { configurable: true, get: () => (reads++ < held ? "ad-direct-guid" : undefined) });
    expect(await call()).toMatchObject(refusal);
    expect(reads).toBeGreaterThan(held);
    Object.defineProperty(w.r.directory, "groupPolicy", { configurable: true, writable: true, value: "ad-direct-guid" });
    expect(row()).toEqual(before);
  }
  // With the profile in place, a Hub administrator's Extend goes through from the Hub.
  expect(await browser()).toMatchObject({ status: 200, json: { grant: { id: grant.id, expiresAt: w.now() + 30 * DAY } } });
});

it("pauses and resumes from the Hub, keeping who may ask and their expiry dates, as the Fleet then reads", async () => {
  const w = await world();
  const owner = await w.r.signIn("owner");
  const grant = (await w.r.call(owner, "POST", "/hub/v1/grants", { exposureId: w.e1, exposureRevision: 1, login: "reader", days: 7 })).json.grant;
  const x = () => mine(w, owner).then(list => list.find(e => e.id === w.e1));
  const shown = await x();
  expect(shown).toMatchObject({ state: "published", revision: 1 });
  expect(shown).not.toHaveProperty("sharingEpoch");                    // 0 is left out; the page sends `sharingEpoch ?? 0`
  expect(await w.r.call(owner, "POST", `/hub/v1/exposures/${w.e1}/sharing`, { revision: 1, sharingEpoch: 0, paused: true })).toMatchObject({ status: 200, json: { ok: true } });
  expect(await x()).toMatchObject({ state: "paused", sharingEpoch: 1, grants: [expect.objectContaining({ id: grant.id, expiresAt: grant.expiresAt })] });
  expect((await w.call(w.link, "view", {})).exposures).toContainEqual(expect.objectContaining({ id: w.e1, state: "paused" }));
  // A second Pause from a page showing the old epoch changes nothing.
  expect((await w.r.call(owner, "POST", `/hub/v1/exposures/${w.e1}/sharing`, { revision: 1, sharingEpoch: 0, paused: true })).status).toBe(409);
  expect(await w.r.call(owner, "POST", `/hub/v1/exposures/${w.e1}/sharing`, { revision: 1, sharingEpoch: 1, paused: false })).toMatchObject({ status: 200 });
  expect(await x()).toMatchObject({ state: "published", sharingEpoch: 2, grants: [expect.objectContaining({ id: grant.id, expiresAt: grant.expiresAt })] });
  expect((await w.call(w.link, "view", {})).exposures).toContainEqual(expect.objectContaining({ id: w.e1, state: "published" }));
});

it("reads the owner's recent questions and rooms for the agent", async () => {
  const w = await world();
  const owner = await w.r.signIn("owner");
  expect(await w.r.call(owner, "GET", `/hub/v1/exposures/${w.e1}/activity`)).toMatchObject({ status: 200, json: { activity: [] } });
  expect(await w.r.call(owner, "GET", `/hub/v1/exposures/${w.e1}/rooms`)).toMatchObject({ status: 200, json: { rooms: expect.any(Array) } });
  expect((await w.r.call(owner, "GET", `/hub/v1/exposures/${w.e1}/activity?x=1`)).status).toBe(400);
});
