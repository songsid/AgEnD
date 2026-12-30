/**
 * M-5924: a message sent with Reply keeps its quote, in a one-to-one chat as in a room. The Hub stores what it answers inside
 * the encrypted question, so it goes when the question does.
 * Actual Hub HTTP/SQLite with an inert member link; fixture names only.
 */
import { afterEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { page } from "./helpers/app-harness.js";
import type { IncomingMessage } from "node:http";
import { messageContentDigest, personKeyString } from "../src/hub/identity.js";
import { HubCore } from "../src/hub/http/core.js";
import { HubPolicyService } from "../src/hub/policy.js";
import { HubRoomsService } from "../src/hub/rooms.js";
import { directMessages } from "../src/hub/rooms/direct-view.js";
import { HubGroupRooms } from "../src/hub/rooms/service.js";
import { HubSessions } from "../src/hub/sessions.js";
import type { HubExposure } from "../src/hub/types.js";

type Rig = Awaited<ReturnType<typeof s3bRig>>;
let r: Rig | undefined;
afterEach(async () => { vi.restoreAllMocks(); await r?.close(); r = undefined; });

async function world(kind: "direct" | "group") {
  r = await s3bRig();
  const owner = r.addPerson("olivia", "Olivia"), alex = r.addPerson("alex", "Alex");
  const fleetId = randomUUID(), link = r.link(fleetId, owner, 1, []);
  const desk: HubExposure = { id: randomUUID(), fleetId, owner, displayName: "Desk", revision: 1, state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) };
  await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [desk] }, link) as never, link);
  const a = await r.signIn("alex");
  let room: string;
  if (kind === "direct") {
    const g = await r.fixtureGrant(await r.signIn("olivia"), { exposureId: desk.id, exposureRevision: 1, login: "alex", days: 7 });
    room = (await r.call(a, "POST", "/hub/v1/rooms", { exposureId: desk.id, grantId: g.json.grant.id })).json.room.id;
  } else room = (await r.call(await r.signIn("admin"), "POST", "/hub/v1/rooms", { name: "Weekly", people: [personKeyString(alex)] })).json.room.id;
  const send = async (text: string, replyTo?: string) => {
    const got = await r!.call(a, "POST", `/hub/v1/rooms/${room}/messages`, { idempotencyKey: randomUUID(), text, mentions: [], ...(replyTo ? { replyTo } : {}) });
    expect(got.status).toBe(200); return (got.json.message ?? got.json) as { id: string; replyTo?: string };
  };
  const read = async () => (await r!.call(a, "GET", `/hub/v1/rooms/${room}/messages`)).json.messages as { id: string; replyTo?: string }[];
  return { send, read, me: personKeyString(alex) };
}

it.each(["group", "direct"] as const)("%s: a reply keeps what it answers: in the send's answer, when read again, and as the thread draws it", async kind => {
  const w = await world(kind), first = await w.send("The first message"); await w.send("Something in between");
  const reply = await w.send("My reply", first.id), stored = (await w.read()).find(m => m.id === reply.id);
  const pg = page({ storage: { agend_tour_done: "1" } });
  try {
    const { toThreadMessages } = await import("/ui/js/hub-room-thread.js");
    const drawn = toThreadMessages(await w.read(), { meId: w.me, ids: new Map(), direct: kind === "direct" }).find((m: any) => m.roomMessage === reply.id);
    expect({ sent: reply.replyTo, stored: stored?.replyTo, quote: drawn?.replyTo?.text }).toEqual({ sent: first.id, stored: first.id, quote: "The first message" });
  } finally { pg.restore(); }
});

/** A one-to-one chat on the real encrypted content store, with an agent that answers and posts, and a second asker's chat. */
async function direct() {
  r = await s3bRig({ attachments: true, realAudit: true });
  const owner = r.addPerson("olivia", "Olivia"); r.addPerson("alex", "Alex"); r.addPerson("sam", "Sam");
  const fleetId = randomUUID(), link = r.link(fleetId, owner), exposureId = randomUUID();
  for (const f of ["attachments-v1", "direct-posts-v1", "welcome-caps-v1", "room-ask-v1", "room-post-v1"]) (link.features as Set<string>).add(f);
  await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [{ id: exposureId, fleetId, owner, displayName: "Desk", revision: 1, state: "published", dataViewId: "v", allowedTools: [], policyDigest: "b".repeat(64) }] }, link) as never, link);
  const o = await r.signIn("olivia"), a = await r.signIn("alex"), sam = await r.signIn("sam");
  const open = async (login: string, who: typeof a) => {
    const g = await r!.fixtureGrant(o, { exposureId, exposureRevision: 1, login, days: 7 });
    return (await r!.call(who, "POST", "/hub/v1/rooms", { exposureId, grantId: g.json.grant.id })).json.room.id as string;
  };
  const room = await open("alex", a), otherRoom = await open("sam", sam);
  const send = (text: string, extra: Record<string, unknown> = {}, who = a, to = room) => r!.call(who, "POST", `/hub/v1/rooms/${to}/messages`, { idempotencyKey: randomUUID(), text, mentions: [], ...extra });
  const ask = async (text: string, extra: Record<string, unknown> = {}) => { const got = await send(text, extra); expect(got.status).toBe(200); return got.json.id as string; };
  const answer = async (messageId: string, text: string) => {
    const answerId = randomUUID(), contentDigest = messageContentDigest("answer", text);
    const ok = await r!.http.receive(r!.frame("authorize.request", { messageId, operationId: randomUUID(), exposureRevision: 1, phase: "release-answer", answer: { answerId, contentDigest } }, link) as never, link) as any;
    await r!.http.receive(r!.frame("answer", { messageId, answerId, text, contentDigest, releaseLease: ok.payload.lease }, link) as never, link);
  };
  const post = async (text: string) => (await r!.http.receive(r!.frame("room.post", { exposureId, room, text, direct: true, idempotencyKey: randomUUID() }, link) as never, link) as any).payload.messageId as string;
  const read = async () => (await r!.call(a, "GET", `/hub/v1/rooms/${room}/messages`)).json.messages as any[];
  /** What a live event of this message carries: the stream's own read. */
  const live = async (id: string) => {
    const core = new HubCore(r!.httpDeps, r!.sql), ctx = new HubSessions(core).context({ headers: { cookie: a.cookie } } as IncomingMessage);
    const page = await new HubRoomsService(core, new HubPolicyService(core)).readStreamMessage(ctx, room, id);
    return directMessages(page.room, page.entries, "Alex").find(m => m.id === id);
  };
  return { a, sam, room, otherRoom, send, ask, answer, post, read, live };
}

it("one-to-one: a reply may answer my message, the agent's answer or its own post; a live event carries it too", async () => {
  const w = await direct(), mine = await w.ask("Which report is due first?"); await w.answer(mine, "The budget report.");
  const own = await w.post("The budget report is in.");
  for (const target of [mine, `${mine}:answer`, own]) {
    const sent = await w.send("About this one", { replyTo: target }); expect([target, sent.status, sent.json.replyTo]).toEqual([target, 200, target]);
    expect((await w.read()).find(m => m.id === sent.json.id)?.replyTo).toBe(target);
    expect((await w.live(sent.json.id))?.replyTo).toBe(target);
    await w.answer(sent.json.id, "Noted.");
  }
  // A message sent without Reply has none, and an answer still names its own question.
  const plain = await w.ask("Thanks"); const rows = await w.read();
  expect(rows.find(m => m.id === plain)).not.toHaveProperty("replyTo");
  expect(rows.find(m => m.id === `${mine}:answer`)?.replyTo).toBe(mine);
});

it("one-to-one: only a message of this chat can be answered, and a refused reply stores nothing", async () => {
  const w = await direct(), mine = await w.ask("Mine");
  const theirs = (await w.send("Theirs", {}, w.sam, w.otherRoom)).json.id as string, before = (await w.read()).length;
  // Another person's chat, an unknown message, and an answer that isn't there read the same.
  for (const target of [theirs, `${theirs}:answer`, randomUUID(), `${mine}:answer`]) {
    const got = await w.send("Reply", { replyTo: target }); expect([target, got.status, got.json.code]).toEqual([target, 404, "not-found"]);
  }
  for (const target of ["", "x", 7, null, [mine], `${mine}:answer:answer`, `${mine}:other`, `local:${mine}`]) {
    const got = await w.send("Reply", { replyTo: target }); expect([target, got.status, got.json.code]).toEqual([target, 400, "invalid"]);
  }
  expect((await w.read()).length).toBe(before);
});

it("one-to-one: a retry is the same message only with the same reply", async () => {
  const w = await direct(), one = await w.ask("One"), two = await w.ask("Two"), idempotencyKey = randomUUID();
  const first = await w.send("Reply", { idempotencyKey, replyTo: one }); expect(first.status).toBe(200);
  const again = await w.send("Reply", { idempotencyKey, replyTo: one }); expect([again.status, again.json.id]).toEqual([200, first.json.id]);
  for (const other of [{ replyTo: two }, {}]) expect((await w.send("Reply", { idempotencyKey, ...other })).status).toBe(409);
  expect((await w.read()).filter(m => m.text === "Reply")).toHaveLength(1);
});

it.each(["deleted", "past retention"] as const)("one-to-one: once a reply is %s, a retry that names a reply is refused, with no event: nothing is left to check it against", async how => {
  const w = await direct(), mine = await w.ask("Original"), key = randomUUID(), plainKey = randomUUID();
  const theirs = (await w.send("Theirs", {}, w.sam, w.otherRoom)).json.id as string;
  const reply = await w.ask("Reply", { idempotencyKey: key, replyTo: mine }), plain = await w.ask("Plain", { idempotencyKey: plainKey });
  if (how === "deleted") for (const id of [reply, plain]) expect((await r!.call(w.a, "DELETE", `/hub/v1/rooms/${w.room}/messages/${id}`)).status).toBe(200);
  else vi.spyOn(r!.httpDeps.content, "get").mockReturnValue(undefined);
  const publish = vi.spyOn(HubGroupRooms.prototype, "publish");
  for (const [idempotencyKey, text] of [[key, "Reply"], [plainKey, "Plain"]] as const) for (const replyTo of [theirs, mine, randomUUID()]) {
    const got = await w.send(text, { idempotencyKey, replyTo });
    expect([text, got.status, got.json.code, got.text.includes(replyTo)]).toEqual([text, 409, "conflict", false]);
  }
  expect(publish).not.toHaveBeenCalled();
  // The same retry without a reply is still the same message, and names none.
  const again = await w.send("Plain", { idempotencyKey: plainKey }); expect([again.status, again.json.id, again.json.replyTo]).toEqual([200, plain, undefined]);
});

it("one-to-one: the reply is not readable in the database, goes with a deleted message, and outlives the one it answers", async () => {
  const w = await direct(), mine = await w.ask("Original"); await w.answer(mine, "Answer");
  const reply = await w.ask("Reply", { replyTo: mine }); await w.answer(reply, "Fine");
  expect(JSON.stringify(r!.db.prepare("SELECT * FROM hub_messages WHERE id=?").get(reply)).split(mine)).toHaveLength(1);
  expect((await r!.call(w.a, "DELETE", `/hub/v1/rooms/${w.room}/messages/${mine}`)).status).toBe(200);
  const rows = await w.read(); expect(rows.find(m => m.id === reply)?.replyTo).toBe(mine); expect(rows.find(m => m.id === mine)?.removed).toBe("author");
  expect((await r!.call(w.a, "DELETE", `/hub/v1/rooms/${w.room}/messages/${reply}`)).status).toBe(200);
  expect((await w.read()).find(m => m.id === reply)).not.toHaveProperty("replyTo");
});

it("one-to-one: the Fleet's question is the same as before, so a Fleet of any version takes it", async () => {
  const w = await direct(), mine = await w.ask("Original"); await w.ask("Reply", { replyTo: mine });
  await expect.poll(() => r!.sent.filter(s => s.frame.type === "question").length).toBe(2);
  const [plain, reply] = r!.sent.filter(s => s.frame.type === "question").map(s => Object.keys(s.frame.payload as object).sort());
  expect(reply).toEqual(plain);
});
