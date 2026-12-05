import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { HubAgentCatalogs } from "../src/hub/agent-catalog.js";
import { HubCore } from "../src/hub/http/core.js";
import { HubSharingRequests } from "../src/hub/sharing-requests.js";
import { personKeyString } from "../src/hub/identity.js";
import type { HubRequestContext, HubFleetExposure } from "../src/hub/types.js";
let rig: Awaited<ReturnType<typeof s3bRig>> | undefined;
afterEach(async () => { await rig?.close(); rig = undefined; });
async function world(ownerAdmin = false) {
  let now = 1_800_000_000_000;
  const r = rig = await s3bRig({ now: () => now });
  const owner = ownerAdmin ? r.admin : r.addPerson("owner", "Owner"), reader = r.addPerson("reader", "Reader"), fleetId = randomUUID();
  r.store.mutate({ requestId: randomUUID(), at: now, actor: { kind: "local-host" }, action: "fixture", result: "completed" }, state => {
    state.fleets.push({ id: fleetId, owner, generation: 1, credentialHash: "a".repeat(64), status: "active" });
  });
  const link = r.link(fleetId, owner, 1, ["welcome-caps-v1", "room-ask-v1", "agent-catalog-v1", "exposure-request-v1"]);
  r.http.memberConnected!(link);
  const exposureId = randomUUID();
  const exposure = (revision: number): HubFleetExposure => ({ id: exposureId, owner, fleetId, displayName: "Document helper", revision,
    state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) });
  const snapshot = async (exposures: HubFleetExposure[], revision: number) => r.http.receive(r.frame("exposure.snapshot", { revision, exposures }, link), link);
  await r.signIn("reader");
  const browser = await r.signIn(ownerAdmin ? "admin" : "owner");
  return { r, now: () => now, owner, reader, fleetId, link, exposureId, exposure, snapshot, browser };
}
it("refuses a directory-shaped app context and a replaced session before queueing", async () => {
  const w = await world(), core = new HubCore(w.r.httpDeps, w.r.sql), catalogs = new HubAgentCatalogs(core), queue = new HubSharingRequests(core, catalogs);
  const session = w.r.db.prepare("SELECT id FROM hub_sessions WHERE person=?").get(personKeyString(w.owner)) as { id: string };
  const ctx: HubRequestContext = { requestId: randomUUID(), requirePerson: async () => w.owner, requireAdmin: async () => { throw Error("unused"); }, isCurrent: () => true,
    current: async () => ({ kind: "directory", person: w.owner, sessionId: `mcp:${session.id}` }) };
  const input = { idempotencyKey: randomUUID(), fleetId: w.fleetId, catalogRevision: "a".repeat(64), share: ["Docs"], stop: [] };
  await expect(queue.request(ctx, input)).rejects.toMatchObject({ code: "denied" });
  ctx.current = async () => ({ kind: "directory", person: w.owner, sessionId: session.id });
  w.r.db.prepare("UPDATE hub_sessions SET state='ended' WHERE id=?").run(session.id);
  await expect(queue.request(ctx, input)).rejects.toMatchObject({ code: "revoked" });
  expect(w.r.db.prepare("SELECT * FROM hub_sharing_requests").all()).toEqual([]); queue.close();
});
it("does not revive a stopped list on an ordinary re-share", async () => {
  const w = await world(); await w.snapshot([w.exposure(1)], 1);
  const grant = (await w.r.fixtureGrant(w.browser, { exposureId: w.exposureId, exposureRevision: 1, login: "reader", days: 7 })).json.grant;
  await w.snapshot([], 2); await w.snapshot([w.exposure(3)], 3);
  expect(w.r.db.prepare("SELECT * FROM hub_grants WHERE state='active'").all()).toEqual([]);
  expect(w.r.db.prepare("SELECT state FROM hub_grants WHERE id=?").get(grant.id)).toEqual({ state: "revoked" });
  expect(w.r.db.prepare("SELECT exposure_id FROM hub_stopped_ask_lists").all()).toEqual([{ exposure_id: w.exposureId }]);
});

it("settles pending direct and room asks on withdrawal without reopening history or accepting late answers", async () => {
  const w = await world(true); await w.snapshot([w.exposure(1)], 1);
  const grant = (await w.r.fixtureGrant(w.browser, { exposureId: w.exposureId, exposureRevision: 1, login: "reader", days: 7 })).json.grant;
  const reader = await w.r.signIn("reader");
  const direct = (await w.r.call(reader, "POST", "/hub/v1/rooms", { exposureId: w.exposureId, grantId: grant.id })).json.room.id;
  const asked = await w.r.call(reader, "POST", `/hub/v1/rooms/${direct}/messages`, { text: "A question", idempotencyKey: randomUUID() });
  expect(asked.status).toBe(200);
  const messageId = asked.json.receipt.messageId;
  const group = (await w.r.call(w.browser, "POST", "/hub/v1/rooms", { name: "Planning", people: [personKeyString(w.reader)] })).json.room.id;
  expect((await w.r.call(w.browser, "POST", `/hub/v1/rooms/${group}/members`, { kind: "agent", id: w.exposureId })).status).toBe(200);
  const roomAsked = await w.r.call(reader, "POST", `/hub/v1/rooms/${group}/messages`, { text: "A room question", mentions: [w.exposureId], idempotencyKey: randomUUID() });
  expect(roomAsked.status).toBe(200);
  await w.snapshot([], 2);
  expect(w.r.db.prepare("SELECT stage,reason_code FROM hub_messages WHERE id=?").get(messageId)).toEqual({ stage: "cancelled", reason_code: "owner-stopped-sharing" });
  expect(w.r.db.prepare("SELECT state,reason_code FROM hub_room_deliveries WHERE parent_id=?").get(roomAsked.json.id)).toEqual({ state: "retired", reason_code: "owner-stopped-sharing" });
  const posts = (await w.r.call(reader, "GET", `/hub/v1/rooms/${group}/messages`)).json.messages;
  expect(posts.find((row: { id: string }) => row.id === roomAsked.json.id).ask).toMatchObject({ blocked: 1, later: 0, working: 0, reason: "owner-stopped-sharing" });
  expect(posts.find((row: { answerTo?: string }) => row.answerTo === roomAsked.json.id)).toMatchObject({ stage: "not-answered", reasonCode: "owner-stopped-sharing", author: { owner: { name: "Hub Admin" } } });
  const metadata = await w.r.call(reader, "GET", `/hub/v1/rooms/${direct}`);
  expect(metadata.status).toBe(200); expect(metadata.json.room).toMatchObject({ state: "closed", waiting: false, closureReason: "owner-stopped-sharing" });
  expect((await w.r.call(reader, "GET", `/hub/v1/rooms/${direct}/messages`)).status).toBe(403);
  const row = w.r.db.prepare("SELECT content_digest FROM hub_messages WHERE id=?").get(messageId) as { content_digest: string };
  await w.r.http.receive(w.r.frame("receipt", { messageId, contentDigest: row.content_digest, stage: "consumed" as const, sequence: 1, at: w.now() }, w.link), w.link);
  expect(w.r.db.prepare("SELECT stage,reason_code FROM hub_messages WHERE id=?").get(messageId)).toEqual({ stage: "cancelled", reason_code: "owner-stopped-sharing" });
  const delivery = w.r.db.prepare("SELECT id FROM hub_room_deliveries WHERE parent_id=?").get(roomAsked.json.id) as { id: string };
  await w.r.http.receive(w.r.frame("room.answer", { messageId: delivery.id, roomId: group, exposureId: w.exposureId, answerId: randomUUID(), text: "A late answer" }, w.link), w.link);
  expect(JSON.stringify((await w.r.call(reader, "GET", `/hub/v1/rooms/${group}/messages`)).json)).not.toContain("A late answer");
});
