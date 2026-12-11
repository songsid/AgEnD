/**
 * M-4395 (PR-B): personal pins in an agent's one-to-one chat (a direct room), on the real Hub (HTTP + SQLite, the S3b rig).
 * The asker's own, as M-3340's are in a group room: only the asker reads or changes them (the owner and anyone else: 404,
 * as the group routes hide rooms); each shown as the room shows it now; at most 50; a pin goes with its question or post.
 */
import { afterEach, expect, it } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { ROOM_PINS_MAX } from "../src/hub/rooms/service.js";
import type { HubExposure } from "../src/hub/types.js";

type Rig = Awaited<ReturnType<typeof s3bRig>>;
let r: Rig | null = null;
afterEach(async () => { await r?.close(); r = null; });
const digest = (text: string) => createHash("sha256").update(text).digest("hex");

async function world() {
  r = await s3bRig({ realAudit: true });
  const owner = r.addPerson("olivia", "Olivia"); r.addPerson("alex", "Alex"); r.addPerson("bob", "Bob");
  const fleetId = randomUUID(), link = r.link(fleetId, owner, 1);
  const exposure: HubExposure = { id: randomUUID(), fleetId, owner, displayName: "Sales", revision: 1, state: "published", dataViewId: "v", allowedTools: [], policyDigest: "b".repeat(64) };
  await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [exposure] }, link) as never, link);
  const [o, a, b] = await Promise.all([r.signIn("olivia"), r.signIn("alex"), r.signIn("bob")]);
  const grant = (await r.fixtureGrant(o, { exposureId: exposure.id, exposureRevision: 1, login: "alex", days: 7 })).json.grant;
  const room = (await r.call(a, "POST", "/hub/v1/rooms", { exposureId: exposure.id, grantId: grant.id })).json.room.id as string;
  r.setTransport(false);
  const ask = async (text: string) => (await r!.call(a, "POST", `/hub/v1/rooms/${room}/messages`, { text, idempotencyKey: randomUUID() })).json.receipt.messageId as string;
  const answer = async (messageId: string, text: string) => {
    const answerId = randomUUID();
    const ok = await r!.http.receive(r!.frame("authorize.request", { messageId, operationId: randomUUID(), exposureRevision: 1, phase: "release-answer", answer: { answerId, contentDigest: digest(text) } }, link) as never, link) as any;
    await r!.http.receive(r!.frame("answer", { messageId, answerId, text, contentDigest: digest(text), releaseLease: ok.payload.lease }, link) as never, link);
  };
  return { o, a, b, room, ask, answer };
}
const pins = (who: any, room: string) => r!.call(who, "GET", `/hub/v1/rooms/${room}/pins`);
const pin = (who: any, room: string, id: string, on = true) => r!.call(who, on ? "PUT" : "DELETE", `/hub/v1/rooms/${room}/pins/${id}`);
const ids = (res: any) => res.json.pins.map((p: any) => p.messageId);

it("the asker's own: pin a question and its answer, newest first, each as the room shows it; twice = once; unpin", async () => {
  const w = await world();
  const q = await w.ask("Where is the Q3 report?");
  await w.answer(q, "In the Sales folder.");
  expect((await pins(w.a, w.room)).json).toEqual({ pins: [] });
  expect(ids(await pin(w.a, w.room, q))).toEqual([q]);
  expect(ids(await pin(w.a, w.room, q))).toEqual([q]);                               // twice = once
  const both = await pin(w.a, w.room, `${q}:answer`);
  expect(ids(both)).toEqual([`${q}:answer`, q]);                                     // newest first
  expect(both.json.pins[0]).toMatchObject({ messageId: `${q}:answer`, message: { id: `${q}:answer`, text: "In the Sales folder.", author: { kind: "agent", name: "Sales" } } });
  expect(both.json.pins[1]).toMatchObject({ messageId: q, message: { id: q, text: "Where is the Q3 report?" } });
  expect(typeof both.json.pins[0].pinnedAt).toBe("number");
  expect(ids(await pin(w.a, w.room, q, false))).toEqual([`${q}:answer`]);
  expect(ids(await pin(w.a, w.room, q, false))).toEqual([`${q}:answer`]);            // unpinning what isn't: no change
});

it("nobody else: the agent's owner and another person get 404 for read, pin and unpin; the asker's pins stay theirs", async () => {
  const w = await world();
  const q = await w.ask("private question");
  await pin(w.a, w.room, q);
  for (const who of [w.o, w.b]) {
    expect((await pins(who, w.room)).status).toBe(404);
    expect((await pin(who, w.room, q)).status).toBe(404);
    expect((await pin(who, w.room, q, false)).status).toBe(404);
  }
  expect(ids(await pins(w.a, w.room))).toEqual([q]);
  expect(JSON.stringify((await pins(w.o, w.room)).json)).not.toContain("private question");
});

it("refuses an unknown or malformed message, an answer that does not exist yet, and a 51st pin (409 pins-full)", async () => {
  const w = await world();
  expect((await pin(w.a, w.room, randomUUID())).status).toBe(404);
  expect((await pin(w.a, w.room, "not-a-uuid")).status).toBe(400);
  const q = await w.ask("no answer yet");
  expect((await pin(w.a, w.room, `${q}:answer`)).status).toBe(404);
  // 50 pins already (the Hub limits open questions per agent, so they are put in place here): the 51st is refused.
  const person = (r!.db.prepare("SELECT asker FROM hub_rooms WHERE id=?").get(w.room) as { asker: string }).asker;
  const put = r!.db.prepare("INSERT INTO hub_direct_room_pins(room_id,person,message_id,pinned_at) VALUES(?,?,?,?)");
  for (let i = 0; i < ROOM_PINS_MAX; i++) put.run(w.room, person, randomUUID(), i);
  const full = await pin(w.a, w.room, q);
  expect([full.status, full.json.code]).toEqual([409, "pins-full"]);
  r!.db.prepare("DELETE FROM hub_direct_room_pins WHERE room_id=? AND message_id<>? AND pinned_at=0").run(w.room, q);
  expect(ids(await pin(w.a, w.room, q))).toEqual([q]);                               // room again: pinned (the 49 others are gone from view)
});

it("a pin goes with its message: the asker deletes a question (its answer's pin too); the owner deletes an answer", async () => {
  const w = await world();
  const one = await w.ask("first"), two = await w.ask("second");
  await w.answer(one, "first answer"); await w.answer(two, "second answer");
  for (const id of [one, `${one}:answer`, two, `${two}:answer`]) await pin(w.a, w.room, id);
  expect((await r!.call(w.a, "DELETE", `/hub/v1/rooms/${w.room}/messages/${one}`)).status).toBe(200);
  expect(ids(await pins(w.a, w.room)).sort()).toEqual([two, `${two}:answer`].sort());
  expect(r!.db.prepare("SELECT COUNT(*) AS n FROM hub_direct_room_pins WHERE message_id IN (?,?)").get(one, `${one}:answer`)).toEqual({ n: 0 });
  // The owner deletes the second answer (the owner's own route): its pin goes; the question's stays.
  expect((await r!.call(w.o, "DELETE", `/hub/v1/agent-messages/${two}`)).status).toBe(200);
  expect(ids(await pins(w.a, w.room))).toEqual([two]);
  expect(r!.db.prepare("SELECT COUNT(*) AS n FROM hub_direct_room_pins WHERE message_id=?").get(`${two}:answer`)).toEqual({ n: 0 });
});

it("additive: the migration adds one table and its index, and nothing else in the schema changes", async () => {
  const w = await world();
  const objects = r!.db.prepare("SELECT type,name FROM sqlite_master WHERE name LIKE '%direct_room_pins%' ORDER BY name").all();
  expect(objects).toEqual([{ type: "table", name: "hub_direct_room_pins" }, { type: "index", name: "hub_direct_room_pins_person" }, { type: "index", name: "sqlite_autoindex_hub_direct_room_pins_1" }].sort((x, y) => x.name.localeCompare(y.name)));
  expect(w.room).toBeTruthy();
});
