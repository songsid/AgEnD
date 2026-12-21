/** Published Track U DTOs against real room HTTP/SQLite, rather than the UI response fixture. */
import { afterEach, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { FEATURES } from "./helpers/hub-owner-manage-world.js";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { personKeyString } from "../src/hub/identity.js";
let r: Awaited<ReturnType<typeof s3bRig>> | undefined;
afterEach(async () => { await r?.close(); r = undefined; });

it("wraps picker candidates in the object consumed by the shared client", async () => {
  r = await s3bRig(); const key = r.addPerson("alex", "Alex"), admin = await r.signIn("admin"); await r.signIn("alex");
  expect((await r.call(admin, "GET", "/hub/v1/rooms/candidates?kind=person&q=Al")).json).toEqual({ candidates: [{ kind: "person", id: personKeyString(key), name: "Alex", detail: "alex" }] });
});
it("returns selected creator names on GET while preserving ID-only writes", async () => {
  r = await s3bRig(); const key = r.addPerson("alex", "Alex"), admin = await r.signIn("admin"); await r.signIn("alex");
  const input = { people: [personKeyString(key)], teams: [] }, path = "/hub/v1/admin/rooms/creators";
  expect((await r.call(admin, "PUT", path, input)).json).toEqual(input);
  expect((await r.call(admin, "GET", path)).json).toEqual({ everyone: false, people: [{ id: personKeyString(key), name: "Alex" }], teams: [] });
});
it("wraps the owner's agent room projection in rooms for the shared client", async () => {
  r = await s3bRig();
  const admin = await r.signIn("admin"), fleetId = randomUUID(), link = r.link(fleetId, r.admin, 1, [...FEATURES, "room-ask-v1"]), exposure = randomUUID();
  r.store.mutate({ requestId: randomUUID(), actor: { kind: "local-host" }, action: "fixture", result: "completed", at: Date.now() }, state => {
    state.fleets.push({ id: fleetId, owner: link.owner, generation: 1, credentialHash: "a".repeat(64), status: "active" });
  });
  await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [{ id: exposure, fleetId: link.fleetId, owner: r.admin, displayName: "Notes", revision: 1, state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "a".repeat(64) }] }, link) as never, link);
  const made = await r.call(admin, "POST", "/hub/v1/rooms", { name: "Owned room", agents: [exposure] }); expect(made.status).toBe(200);
  const answer = await r.http.owner({ op: "rooms", input: { exposureId: exposure } }, link);
  expect(answer.result).toMatchObject({ ok: true, value: { rooms: [{ id: made.json.room.id, name: "Owned room", people: 1 }] } });
  // M-4225: the owner's Hub page reads the same projection.
  expect(await r.call(admin, "GET", `/hub/v1/exposures/${exposure}/rooms`)).toMatchObject({ status: 200, json: { rooms: (answer.result as any).value.rooms } });
});
it("GET /hub/v1/bootstrap matches the individual startup room and session DTOs", async () => {
  r = await s3bRig();
  const admin = await r.signIn("admin");
  const made = await r.call(admin, "POST", "/hub/v1/rooms", { name: "Bootstrap contract room", agents: [] });
  expect(made.status).toBe(200);
  const roomId = made.json.room.id as string;
  const posted = await r.call(admin, "POST", `/hub/v1/rooms/${roomId}/messages`, { text: "hello bootstrap", idempotencyKey: randomUUID(), mentions: [] });
  expect(posted.status).toBe(200);
  const msgId = (posted.json.id ?? posted.json.message?.id) as string;
  expect((await r.call(admin, "PUT", `/hub/v1/rooms/${roomId}/pins/${msgId}`)).status).toBe(200);

  const [session, prefs, rooms, detail, messages, pins, boot] = await Promise.all([
    r.call(admin, "GET", "/hub/v1/session"),
    r.call(admin, "GET", "/hub/v1/me/prefs"),
    r.call(admin, "GET", "/hub/v1/rooms?v=2&ownerRequests=1"),
    r.call(admin, "GET", `/hub/v1/rooms/${roomId}`),
    r.call(admin, "GET", `/hub/v1/rooms/${roomId}/messages?limit=50`),
    r.call(admin, "GET", `/hub/v1/rooms/${roomId}/pins`),
    r.call(admin, "GET", `/hub/v1/bootstrap?room=${roomId}&limit=50`),
  ]);
  expect(boot.status).toBe(200);
  expect(boot.json.session).toEqual(session.json);
  expect(boot.json.prefs).toEqual({ ok: true, ...prefs.json });
  expect(boot.json.rooms).toEqual({ ok: true, ...rooms.json });
  expect(boot.json.selectedRoom).toEqual({
    roomId,
    detail: { ok: true, ...detail.json },
    messages: { ok: true, ...messages.json },
    pins: { ok: true, ...pins.json },
  });
});
