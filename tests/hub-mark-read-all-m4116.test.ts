/**
 * M-4116 (the user: a chat's red dot could only be cleared by opening it): Mark as read and Mark all as read read a room
 * without opening it — POST /hub/v1/rooms/:id/read with no `upTo` reads it through its newest message, on the same read
 * cursor an open room moves (a group room's member read_sequence; a one-to-one's read rows), so every device agrees and
 * M-4115's pending emails see it. `{ upTo }` keeps reading through that message only. Real HTTP + SQLite (the S3 rig).
 */
import { afterEach, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { messageContentDigest, personKeyString } from "../src/hub/identity.js";

let r: Awaited<ReturnType<typeof s3bRig>> | undefined;
afterEach(async () => { await r?.close(); r = undefined; });
const unread = async (who: any) => Object.fromEntries(((await r!.call(who, "GET", "/hub/v1/rooms?v=2")).json.rooms as any[]).map((x) => [x.id, x.unread]));

it("a group room: {} reads it through its newest post; {upTo} still reads only that far; nothing posted is fine", async () => {
  r = await s3bRig();
  const alex = r.addPerson("alex", "Alex"), admin = await r.signIn("admin"), a = await r.signIn("alex");
  const room = async (name: string) => (await r!.call(admin, "POST", "/hub/v1/rooms", { name, people: [personKeyString(alex)] })).json.room.id as string;
  const weekly = await room("Weekly"), quiet = await room("Quiet");
  const posts: string[] = [];
  for (let i = 0; i < 3; i++) posts.push((await r.call(admin, "POST", `/hub/v1/rooms/${weekly}/messages`, { text: `update ${i}`, mentions: [], idempotencyKey: randomUUID() })).json.id);
  expect((await unread(a))[weekly]).toBe(3);
  // through the first post only: two are left (the open room's form, unchanged)
  expect((await r.call(a, "POST", `/hub/v1/rooms/${weekly}/read`, { upTo: posts[0] })).status).toBe(200);
  expect((await unread(a))[weekly]).toBe(2);
  // Mark as read: no upTo — the whole room
  expect((await r.call(a, "POST", `/hub/v1/rooms/${weekly}/read`, {})).json).toEqual({ ok: true });
  expect((await unread(a))[weekly]).toBe(0);
  // the cursor itself (what M-4115 follows): my read_sequence is the room's newest
  const row = r.db.prepare("SELECT m.read_sequence AS read, (SELECT MAX(sequence) FROM hub_room_posts p WHERE p.room_id=m.room_id) AS newest FROM hub_room_members m WHERE m.room_id=? AND m.kind='person' AND m.subject=?").get(weekly, personKeyString(alex)) as any;
  expect(row.read).toBe(row.newest);
  // a later post is unread again: the read does not reach ahead
  await r.call(admin, "POST", `/hub/v1/rooms/${weekly}/messages`, { text: "later", mentions: [], idempotencyKey: randomUUID() });
  expect((await unread(a))[weekly]).toBe(1);
  // an older upTo never moves the cursor back
  expect((await r.call(a, "POST", `/hub/v1/rooms/${weekly}/read`, {})).status).toBe(200);
  expect((await r.call(a, "POST", `/hub/v1/rooms/${weekly}/read`, { upTo: posts[0] })).status).toBe(200);
  expect((await unread(a))[weekly]).toBe(0);
  // a room with nothing past my join is fine; another person's room is not mine to read
  expect((await r.call(a, "POST", `/hub/v1/rooms/${quiet}/read`, {})).status).toBe(200);
  const cara = await (r.addPerson("cara", "Cara"), r.signIn("cara"));
  expect((await r.call(cara, "POST", `/hub/v1/rooms/${weekly}/read`, {})).status).toBe(403);
  // a malformed upTo is still refused (null is not "absent")
  expect((await r.call(a, "POST", `/hub/v1/rooms/${weekly}/read`, { upTo: null })).status).toBe(400);
});

it("a one-to-one: {} reads every answer; {upTo: question} still leaves that question's answer unread", async () => {
  r = await s3bRig();
  r.addPerson("alex", "Alex");
  const admin = await r.signIn("admin"), a = await r.signIn("alex");
  const CAPS = ["welcome-caps-v1", "room-ask-v1", "room-post-v1", "direct-posts-v1", "agent-catalog-v1"];
  const fleetId = randomUUID(), link = r.link(fleetId, r.admin, 1, CAPS);
  const exposure = { id: randomUUID(), fleetId, owner: r.admin, displayName: "Notes", revision: 1, state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) };
  await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [exposure] }, link) as never, link);
  const grant = await r.call(admin, "POST", "/hub/v1/grants", { exposureId: exposure.id, exposureRevision: 1, login: "alex", days: 7 });
  const direct = (await r.call(a, "POST", "/hub/v1/rooms", { exposureId: exposure.id, grantId: grant.json.grant.id })).json.room.id as string;
  const ask = async (text: string, answer: string) => {
    const q = await r!.call(a, "POST", `/hub/v1/rooms/${direct}/messages`, { idempotencyKey: randomUUID(), text });
    const answerId = randomUUID(), contentDigest = messageContentDigest("answer", answer, {});
    const rel: any = await r!.http.receive(r!.frame("authorize.request", { messageId: q.json.id, operationId: randomUUID(), exposureRevision: 1, phase: "release-answer", answer: { answerId, contentDigest } }, link) as never, link);
    await r!.http.receive(r!.frame("answer", { messageId: q.json.id, answerId, text: answer, contentDigest, releaseLease: rel.payload.lease }, link) as never, link);
    return q.json.id as string;
  };
  const first = await ask("First?", "First answer."), second = await ask("Second?", "Second answer.");
  expect((await unread(a))[direct]).toBe(2);
  // the open room's form: through the second question (not its answer) reads the first answer only
  expect((await r.call(a, "POST", `/hub/v1/rooms/${direct}/read`, { upTo: second })).status).toBe(200);
  expect((await unread(a))[direct]).toBe(1);
  expect((await r.call(a, "POST", `/hub/v1/rooms/${direct}/read`, {})).json).toEqual({ ok: true });
  expect((await unread(a))[direct]).toBe(0);
  expect(r.db.prepare("SELECT COUNT(*) AS n FROM hub_direct_room_reads WHERE room_id=?").get(direct)).toEqual({ n: 2 });
  // an answer after the read is unread: the read does not reach ahead
  await ask("Third?", "Third answer.");
  expect((await unread(a))[direct]).toBe(1);
  expect(first).not.toBe(second);
});
