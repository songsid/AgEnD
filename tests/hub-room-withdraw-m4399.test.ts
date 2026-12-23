/**
 * M-4399: the asker withdraws their own open question — group rooms (agents and the room assistant) and 1:1 chats.
 * Real HTTP + SQLite (the S3 rig). The question stays with its text; its open answers end as withdrawn, a late answer is
 * discarded, and only the asker may do it (not the agent's owner, a room manager, another member or a stranger).
 */
import { afterEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { messageContentDigest, personKeyString } from "../src/hub/identity.js";
import type { HubExposure, HubRoomAsk } from "../src/hub/types.js";
import type { IncomingMessage } from "node:http";
import { HubCore } from "../src/hub/http/core.js";
import { HubSessions } from "../src/hub/sessions.js";
import { HubGroupRooms } from "../src/hub/rooms/service.js";
import { HubRoomsService } from "../src/hub/rooms.js";
import { HubPolicyService } from "../src/hub/policy.js";

let r: Awaited<ReturnType<typeof s3bRig>> | undefined;
afterEach(async () => { await r?.close(); r = undefined; });
const caps = ["welcome-caps-v1", "room-ask-v1"];

async function group(opts: { assistant?: (input: { messageId: string }) => Promise<{ text: string }>; caps?: string[] } = {}) {
  r = await s3bRig({ realAudit: true });
  if (opts.assistant) {
    r.httpDeps.roomAssistant = { available: () => ({ enabled: true, backend: "inert", running: 0, cap: 3, state: "idle" }), ask: opts.assistant, forget() {} };
    await r.restartHttp();
  }
  const alex = r.addPerson("alex", "Alex"), bob = r.addPerson("bob", "Bob"); r.addPerson("cara", "Cara");
  const [admin, a, b, c] = await Promise.all([r.signIn("admin"), r.signIn("alex"), r.signIn("bob"), r.signIn("cara")]);
  const fleetId = randomUUID(), link = r.link(fleetId, r.admin, 1, opts.caps ?? caps);
  const e: HubExposure = { id: randomUUID(), fleetId, owner: r.admin, displayName: "Notes", revision: 1, state: "published",
    dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) };
  await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [e] }, link) as never, link);
  const made = await r.call(admin, "POST", "/hub/v1/rooms", { name: "Weekly", people: [personKeyString(alex), personKeyString(bob)], assistant: !!opts.assistant });
  expect(made.status).toBe(200); const id = made.json.room.id as string;
  expect((await r.call(admin, "POST", `/hub/v1/rooms/${id}/members`, { kind: "agent", id: e.id })).status).toBe(200);
  const messages = `/hub/v1/rooms/${id}/messages`;
  const ask = async (text = "Status?", mentions: string[] = [e.id]) => {
    const out = await r!.call(a, "POST", messages, { text, mentions, idempotencyKey: randomUUID() }); expect(out.status).toBe(200); return out.json.id as string;
  };
  const withdraw = (who: { cookie: string }, post: string) => r!.call(who as never, "POST", `${messages}/${post}/withdraw`, {});
  const read = async (post: string) => (await r!.call(a, "GET", messages)).json.messages as any[];
  return { admin, a, b, c, e, id, link, messages, ask, withdraw, read };
}
const asks = () => r!.sent.filter(s => s.frame.type === "room.ask");

it("withdraws my queued question in a group room: the question stays, its answer ends as withdrawn", async () => {
  const w = await group(); r!.setTransport(false);
  const post = await w.ask("Keep this text");
  const out = await w.withdraw(w.a, post);
  expect(out.status).toBe(200); expect(out.json).toEqual({ ok: true, withdrawn: 1 });
  const list = await w.read(post), question = list.find(m => m.id === post), answer = list.find(m => m.answerTo === post);
  expect(question).toMatchObject({ text: "Keep this text", ask: { total: 1, answered: 0, working: 0, later: 0, withdrawn: 1, reason: "withdrawn" } });
  expect(question.removed).toBeUndefined(); expect(question.ask.blocked).toBeUndefined(); expect(question.ask.failed).toBeUndefined();
  expect(answer).toMatchObject({ stage: "not-answered", reasonCode: "asker-withdrawn", text: "" });
  expect(r!.db.prepare("SELECT state,reason_code FROM hub_room_deliveries").get()).toEqual({ state: "retired", reason_code: "asker-withdrawn" });
  expect(r!.db.prepare("SELECT reason_code FROM hub_audit WHERE action='room.question-withdrawn'").all()).toEqual([{ reason_code: "author" }]);
  expect(question.ask.withdrawnBy).toBeUndefined();                // M-5127: the asker's own withdraw keeps its wording
  // Nothing is open any more: a second withdraw is refused, and the delivery is never sent once the transport is back.
  const again = await w.withdraw(w.a, post);
  expect(again.status).toBe(409); expect(again.json.code).toBe("not-open");
  r!.setTransport(true); await new Promise(res => setTimeout(res, 50));
  expect(asks()).toHaveLength(0);
});

it("withdraws a question the agent already has; its late answer is discarded", async () => {
  const w = await group(), post = await w.ask("Running");
  await vi.waitFor(() => expect(asks()).toHaveLength(1));
  expect(r!.db.prepare("SELECT state FROM hub_room_deliveries").get()).toEqual({ state: "sent" });
  expect((await w.withdraw(w.a, post)).status).toBe(200);
  const input = asks()[0]!.frame.payload as HubRoomAsk;
  await r!.http.receive(r!.frame("room.answer", { messageId: input.messageId, roomId: w.id, exposureId: w.e.id, answerId: randomUUID(), text: "Too late" }, w.link) as never, w.link);
  const list = await w.read(post);
  expect(JSON.stringify(list)).not.toContain("Too late");
  expect(list.find(m => m.answerTo === post)).toMatchObject({ stage: "not-answered", reasonCode: "asker-withdrawn" });
  expect(list.find(m => m.id === post).ask).toMatchObject({ withdrawn: 1, reason: "withdrawn" });
});

it("refuses another plain member and a stranger (M-5127: a manager may, below)", async () => {
  const w = await group(); r!.setTransport(false);
  const post = await w.ask();
  const bob = await w.withdraw(w.b, post), cara = await w.withdraw(w.c, post);
  expect(bob.status).toBe(403); expect(cara.status).toBe(404);
  expect(r!.db.prepare("SELECT state FROM hub_room_deliveries").get()).toEqual({ state: "queued" });
  expect(r!.db.prepare("SELECT 1 FROM hub_audit WHERE action='room.question-withdrawn'").get()).toBeUndefined();
  // Wrong verb, and an unknown message.
  expect((await r!.call(w.a, "GET", `${w.messages}/${post}/withdraw`)).status).toBe(405);
  expect((await w.withdraw(w.a, randomUUID())).status).toBe(404);
});

it("M-5127: a room manager withdraws a member's question; audited as the manager", async () => {
  const w = await group(); r!.setTransport(false);
  const post = await w.ask("Stuck");
  const out = await w.withdraw(w.admin, post);
  expect(out.status).toBe(200); expect(out.json).toEqual({ ok: true, withdrawn: 1 });
  // Recorded as withdrawn by someone other than the asker: the question says so (withdrawnBy), its answer ends as usual.
  expect(r!.db.prepare("SELECT state,reason_code FROM hub_room_deliveries").get()).toEqual({ state: "retired", reason_code: "withdrawn-by-other" });
  expect(r!.db.prepare("SELECT reason_code FROM hub_audit WHERE action='room.question-withdrawn'").all()).toEqual([{ reason_code: "manager" }]);
  const list = await w.read(post);
  expect(list.find(m => m.id === post).ask).toMatchObject({ withdrawn: 1, reason: "withdrawn", withdrawnBy: "other" });
  expect(list.find(m => m.answerTo === post)).toMatchObject({ stage: "not-answered", reasonCode: "asker-withdrawn" });
});

it("M-5127: a question an agent asked can be withdrawn by that agent's owner, never by another plain member", async () => {
  const w = await group(); r!.setTransport(false);
  const post = await w.ask("Asked by the agent");
  // The same row as an agent's own question (src/hub/rooms/agents.ts posts it so): its author is the agent's exposure.
  r!.db.prepare("UPDATE hub_room_posts SET author_kind='agent', author_id=?, author_subject=? WHERE id=?").run(w.e.id, personKeyString(r!.admin), post);
  expect((await w.withdraw(w.a, post)).status).toBe(403);           // the person who typed nothing here is no author of it
  expect((await w.withdraw(w.b, post)).status).toBe(403);
  const out = await w.withdraw(w.admin, post);
  expect(out.status).toBe(200);
  expect(r!.db.prepare("SELECT state FROM hub_room_deliveries").get()).toEqual({ state: "retired" });
  expect(r!.db.prepare("SELECT reason_code FROM hub_audit WHERE action='room.question-withdrawn'").all()).toEqual([{ reason_code: "owner" }]);
});

it("M-5127: deleting a question the agent already has retires its delivery, tells the Fleet, and discards a late answer", async () => {
  const w = await group({ caps: [...caps, "question-withdraw-v1"] }), post = await w.ask("Delete me");
  await vi.waitFor(() => expect(asks()).toHaveLength(1));
  expect(r!.db.prepare("SELECT state FROM hub_room_deliveries").get()).toEqual({ state: "sent" });
  const before = r!.sent.length;
  expect((await r!.call(w.a, "DELETE", `${w.messages}/${post}`)).status).toBe(200);
  expect(r!.db.prepare("SELECT state FROM hub_room_deliveries").get()).toEqual({ state: "retired" });
  // Told after commit, as a withdraw is (question.withdraw, on a link that took the capability).
  const delivery = (r!.db.prepare("SELECT id FROM hub_room_deliveries").get() as { id: string }).id;
  await vi.waitFor(() => expect(r!.sent.slice(before).filter(s => s.frame.type === "question.withdraw")).toHaveLength(1));
  expect(r!.sent.slice(before).filter(s => s.frame.type === "question.withdraw").map(s => (s.frame.payload as any).messageId)).toEqual([delivery]);
  // No longer "working": its answer row reads not answered.
  expect((r!.db.prepare("SELECT stage FROM hub_room_posts WHERE answer_to=?").get(post) as { stage: string }).stage).toBe("not-answered");
  const input = asks()[0]!.frame.payload as HubRoomAsk;
  await r!.http.receive(r!.frame("room.answer", { messageId: input.messageId, roomId: w.id, exposureId: w.e.id, answerId: randomUUID(), text: "Too late" }, w.link) as never, w.link);
  expect(JSON.stringify(await w.read(post))).not.toContain("Too late");
  // Never sent again.
  const sentAsks = asks().length; await new Promise(res => setTimeout(res, 50));
  expect(asks()).toHaveLength(sentAsks);
});

it("M-5127 (Prism P2): a delete also emits the answers it ended, so an open thread drops them from its working line", async () => {
  const emitted: any[] = [];
  const spy = vi.spyOn(HubGroupRooms.prototype as any, "emit").mockImplementation(function (this: any, event: any) { emitted.push(event); });
  try {
    const w = await group(), post = await w.ask("Delete me");
    await vi.waitFor(() => expect(asks()).toHaveLength(1));
    const reply = (r!.db.prepare("SELECT id FROM hub_room_posts WHERE answer_to=?").get(post) as { id: string }).id;
    emitted.length = 0;
    expect((await r!.call(w.a, "DELETE", `${w.messages}/${post}`)).status).toBe(200);
    const updated = emitted.filter(e => e.type === "message.updated").map(e => e.data.message);
    expect(updated.find(m => m.id === post)?.removed).toBeTruthy();
    expect(updated.find(m => m.id === reply)).toMatchObject({ answerTo: post, stage: "not-answered" });
  } finally { spy.mockRestore(); }
});

it("M-5127 (Prism P3): withdraw stays a room member's act: the agent's owner who is not in the room is not found", async () => {
  const w = await group(); r!.setTransport(false);
  const post = await w.ask("Asked by an agent");
  // An agent whose owner (Cara) is not a member of this room asked it; delete's owner-only route could remove it, but a
  // withdraw acts inside the room.
  r!.db.prepare("UPDATE hub_room_posts SET author_kind='agent', author_id=?, author_subject=? WHERE id=?").run(randomUUID(), personKeyString(r!.addPerson("cara2", "Cara2")), post);
  const cara = await r!.signIn("cara2");
  expect((await w.withdraw(cara, post)).status).toBe(404);
  expect(r!.db.prepare("SELECT state FROM hub_room_deliveries").get()).toEqual({ state: "queued" });
});

it("refuses a question with nothing open: answered, or one that asked no agent", async () => {
  const w = await group(), post = await w.ask("Answer me");
  await vi.waitFor(() => expect(asks()).toHaveLength(1));
  const input = asks()[0]!.frame.payload as HubRoomAsk;
  await r!.http.receive(r!.frame("room.answer", { messageId: input.messageId, roomId: w.id, exposureId: w.e.id, answerId: randomUUID(), text: "Done" }, w.link) as never, w.link);
  const answered = await w.withdraw(w.a, post);
  expect(answered.status).toBe(409); expect(answered.json.code).toBe("not-open");
  const plain = await w.ask("Just chatting", []);
  expect((await w.withdraw(w.a, plain)).status).toBe(409);
  expect((await w.read(post)).find(m => m.answerTo === post)).toMatchObject({ stage: "answered", text: "Done" });
});

it("withdraws a room-assistant question it is working on; its answer is never posted", async () => {
  let finish: (v: { text: string }) => void = () => {};
  const started = vi.fn();
  const w = await group({ assistant: () => { started(); return new Promise(res => { finish = res; }); } });
  const post = await w.ask("Summarize", ["assistant"]);
  await vi.waitFor(() => expect(started).toHaveBeenCalled());
  expect((await w.withdraw(w.a, post)).status).toBe(200);
  expect(r!.db.prepare("SELECT state,reason FROM hub_room_assistant_calls").get()).toEqual({ state: "failed", reason: "withdrawn" });
  finish({ text: "Assistant summary" });
  await new Promise(res => setTimeout(res, 50));
  const list = await w.read(post);
  expect(JSON.stringify(list)).not.toContain("Assistant summary");
  expect(list.find(m => m.answerTo === post)).toMatchObject({ stage: "not-answered", reasonCode: "asker-withdrawn" });
  expect(list.find(m => m.id === post).ask).toEqual({ total: 1, answered: 0, working: 0, later: 0, withdrawn: 1, reason: "withdrawn" });
});

it("never withdraws an agent's reply that already finished without answering (alone, or beside a live one)", async () => {
  r = await s3bRig({ realAudit: true });
  const alex = r.addPerson("alex", "Alex"), a = await r.signIn("alex"), admin = await r.signIn("admin");
  const fleetId = randomUUID(), link = r.link(fleetId, r.admin, 1, caps);
  const exposure = (name: string): HubExposure => ({ id: randomUUID(), fleetId, owner: r!.admin, displayName: name, revision: 1, state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) });
  const e1 = exposure("Notes"), e2 = exposure("Planner");
  await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [e1, e2] }, link) as never, link);
  const made = await r.call(admin, "POST", "/hub/v1/rooms", { name: "Weekly", people: [personKeyString(alex)] }); const id = made.json.room.id as string;
  for (const e of [e1, e2]) expect((await r.call(admin, "POST", `/hub/v1/rooms/${id}/members`, { kind: "agent", id: e.id })).status).toBe(200);
  const messages = `/hub/v1/rooms/${id}/messages`;
  const ask = async (mentions: string[]) => (await r!.call(a, "POST", messages, { text: "Q", mentions, idempotencyKey: randomUUID() })).json.id as string;
  // As agents.ts room.answer-missing leaves it: the delivery still sent (a late answer may land), its reply not answered.
  const finish = (post: string, exposureId: string) => {
    r!.db.prepare("UPDATE hub_room_deliveries SET state='sent',reason_code='finished-without-answer' WHERE parent_id=? AND exposure_id=?").run(post, exposureId);
    r!.db.prepare("UPDATE hub_room_posts SET stage='not-answered' WHERE id=(SELECT reply_id FROM hub_room_deliveries WHERE parent_id=? AND exposure_id=?)").run(post, exposureId);
  };
  const alone = await ask([e1.id]); finish(alone, e1.id);
  const refused = await r.call(a, "POST", `${messages}/${alone}/withdraw`, {});
  expect(refused.status).toBe(409); expect(refused.json.code).toBe("not-open");
  const mixed = await ask([e1.id, e2.id]); finish(mixed, e1.id);
  const out = await r.call(a, "POST", `${messages}/${mixed}/withdraw`, {});
  expect(out.json).toEqual({ ok: true, withdrawn: 1 });
  expect(r.db.prepare("SELECT exposure_id,state,reason_code FROM hub_room_deliveries WHERE parent_id=? ORDER BY exposure_id=?").all(mixed, e2.id)).toEqual([
    { exposure_id: e1.id, state: "retired", reason_code: "finished-without-answer" }, { exposure_id: e2.id, state: "retired", reason_code: "asker-withdrawn" }]);
  const list = (await r.call(a, "GET", messages)).json.messages as any[];
  const replies = list.filter(m => m.answerTo === mixed);
  expect(replies.map(m => m.reasonCode).sort()).toEqual(["asker-withdrawn", "finished-without-answer"]);
  // Its progress still reads as one miss and one withdrawn (never blocked).
  expect(list.find(m => m.id === mixed).ask).toEqual({ total: 2, answered: 0, working: 0, later: 0, failed: 1, withdrawn: 1 });
  // Fable #5154: the finished agent's late answer after the withdraw is discarded, not posted.
  const d1 = r.db.prepare("SELECT id,reply_id FROM hub_room_deliveries WHERE parent_id=? AND exposure_id=?").get(mixed, e1.id) as { id: string; reply_id: string };
  const sentAsk = r.sent.filter(s => s.frame.type === "room.ask" && (s.frame.payload as any).exposureId === e1.id).at(-1);
  const messageId = (sentAsk?.frame.payload as any)?.messageId ?? d1.id;
  await r.http.receive(r.frame("room.answer", { messageId, roomId: id, exposureId: e1.id, answerId: randomUUID(), text: "Late after finishing" }, link) as never, link);
  expect(JSON.stringify((await r.call(a, "GET", messages)).json)).not.toContain("Late after finishing");
});

async function direct() {
  r = await s3bRig({ realAudit: true }); const owner = r.addPerson("owner", "Owner"); r.addPerson("alex", "Alex"); r.addPerson("other", "Other");
  const fleetId = randomUUID(), exposureId = randomUUID(), link = r.link(fleetId, owner);
  await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [{ id: exposureId, fleetId, owner, displayName: "Synthetic", revision: 1, state: "published", dataViewId: "v", allowedTools: [], policyDigest: "b".repeat(64) }] }, link) as never, link);
  const o = await r.signIn("owner"), a = await r.signIn("alex"), other = await r.signIn("other");
  const grant = await r.fixtureGrant(o, { exposureId, exposureRevision: 1, login: "alex", days: 7 });
  const opened = await r.call(a, "POST", "/hub/v1/rooms", { exposureId, grantId: grant.json.grant.id }); expect(opened.status).toBe(200);
  const roomId = opened.json.room.id as string, messages = `/hub/v1/rooms/${roomId}/messages`;
  const ask = async (text: string) => { const out = await r!.call(a, "POST", messages, { text, idempotencyKey: randomUUID() }); expect(out.status).toBe(200); return out.json.id as string; };
  const releaseAnswer = async (id: string, text: string) => {
    const answerId = randomUUID(), contentDigest = messageContentDigest("answer", text, {});
    return await r!.http.receive(r!.frame("authorize.request", { messageId: id, operationId: randomUUID(), exposureRevision: 1, phase: "release-answer", answer: { answerId, contentDigest } }, link) as never, link) as any;
  };
  const withdraw = (who: { cookie: string }, id: string) => r!.call(who as never, "POST", `${messages}/${id}/withdraw`, {});
  return { o, a, other, link, roomId, messages, ask, releaseAnswer, withdraw };
}

it("withdraws my 1:1 question while the agent works on it; the question stays, a late answer is refused", async () => {
  const w = await direct(), id = await w.ask("Already started");
  const begun = await r!.http.receive(r!.frame("authorize.request", { messageId: id, operationId: randomUUID(), exposureRevision: 1, phase: "begin" }, w.link) as never, w.link);
  expect(begun).toMatchObject({ payload: { ok: true } });
  const out = await w.withdraw(w.a, id);
  expect(out.status).toBe(200); expect(out.json).toEqual({ ok: true, withdrawn: 1 });
  expect(r!.db.prepare("SELECT stage,reason_code FROM hub_messages WHERE id=?").get(id)).toEqual({ stage: "cancelled", reason_code: "author-withdrawn" });
  expect((await w.releaseAnswer(id, "Late answer")).payload.ok).toBe(false);
  const history = (await r!.call(w.a, "GET", w.messages)).json.messages as any[];
  expect(history.find(m => m.id === id)).toMatchObject({ text: "Already started", stage: "not-answered", reasonCode: "asker-withdrawn" });
  expect(history.some(m => m.id === `${id}:answer`)).toBe(false);
  expect(r!.db.prepare("SELECT reason_code FROM hub_audit WHERE action='question.withdrawn'").all()).toEqual([{ reason_code: "author" }]);
  // A delayed member receipt acknowledges but never revives it.
  const { content_digest } = r!.db.prepare("SELECT content_digest FROM hub_messages WHERE id=?").get(id) as { content_digest: string };
  const receipt = { messageId: id, contentDigest: content_digest, stage: "consumed", sequence: 2, at: Date.now() };
  await r!.http.receive(r!.frame("receipt", receipt, w.link) as never, w.link);
  expect(r!.db.prepare("SELECT stage,reason_code FROM hub_messages WHERE id=?").get(id)).toEqual({ stage: "cancelled", reason_code: "author-withdrawn" });
  const again = await w.withdraw(w.a, id);
  expect(again.status).toBe(409); expect(again.json.code).toBe("not-open");
});

it("refuses a 1:1 withdraw by anyone but the asker, and of an answered question", async () => {
  const w = await direct(), id = await w.ask("Mine");
  expect((await w.withdraw(w.o, id)).status).toBe(404);
  expect((await w.withdraw(w.other, id)).status).toBe(404);
  expect(r!.db.prepare("SELECT stage FROM hub_messages WHERE id=?").get(id)).toEqual({ stage: "queued" });
  const auth = await w.releaseAnswer(id, "Answer");
  expect(auth.payload.ok).toBe(true);
  const answerId = randomUUID(), text = "Answer", contentDigest = messageContentDigest("answer", text, {});
  const lease = (await r!.http.receive(r!.frame("authorize.request", { messageId: id, operationId: randomUUID(), exposureRevision: 1, phase: "release-answer", answer: { answerId, contentDigest } }, w.link) as never, w.link) as any).payload.lease;
  await r!.http.receive(r!.frame("answer", { messageId: id, answerId, text, contentDigest, releaseLease: lease }, w.link) as never, w.link);
  const answered = await w.withdraw(w.a, id);
  expect(answered.status).toBe(409); expect(answered.json.code).toBe("not-open");
});

// Fable #5154: the guards the route and services state — an app, a request without its CSRF token, a session that ends
// at commit, and my own 1:1 question through another room's path — each refused with nothing changed.
const sessionCtx = (cookie: string) => new HubSessions(new HubCore(r!.httpDeps, r!.sql)).context({ headers: { cookie } } as IncomingMessage);
const app = { application: { id: randomUUID(), name: "Fixture app" } };

it("group: an app, a missing CSRF token, or a session that ends at commit withdraws nothing", async () => {
  const w = await group(); r!.setTransport(false);
  const post = await w.ask();
  const queued = () => r!.db.prepare("SELECT state,reason_code FROM hub_room_deliveries").get();
  const rooms = new HubGroupRooms(new HubCore(r!.httpDeps, r!.sql)), ctx = sessionCtx(w.a.cookie);
  try {
    await expect(rooms.withdrawQuestion({ ...ctx, ...app }, w.id, post)).rejects.toMatchObject({ code: "denied" });
    let checks = 0;
    await expect(rooms.withdrawQuestion({ ...ctx, isCurrent: () => ++checks < 3 }, w.id, post)).rejects.toMatchObject({ code: "revoked" });
  } finally { await rooms.close(); }
  const noCsrf = await r!.call({ ...w.a, csrf: "not-the-token" } as never, "POST", `${w.messages}/${post}/withdraw`, {});
  expect(noCsrf.status).toBe(403);
  expect(queued()).toEqual({ state: "queued", reason_code: null });
  expect(r!.db.prepare("SELECT 1 FROM hub_audit WHERE action='room.question-withdrawn'").get()).toBeUndefined();
  expect((await w.withdraw(w.a, post)).status).toBe(200);           // the asker herself, as a person, with the token: yes
});

it("1:1: an app, a missing CSRF token, a session that ends at commit, or another room's path withdraws nothing", async () => {
  const w = await direct(), id = await w.ask("Mine");
  const stage = () => r!.db.prepare("SELECT stage,reason_code FROM hub_messages WHERE id=?").get(id);
  const service = new HubRoomsService(new HubCore(r!.httpDeps, r!.sql), new HubPolicyService(new HubCore(r!.httpDeps, r!.sql))), ctx = sessionCtx(w.a.cookie);
  await expect(service.withdrawOwnQuestion({ ...ctx, ...app }, w.roomId, id)).rejects.toMatchObject({ code: "denied" });
  let checks = 0;
  await expect(service.withdrawOwnQuestion({ ...ctx, isCurrent: () => ++checks < 2 }, w.roomId, id)).rejects.toMatchObject({ code: "revoked" });
  const noCsrf = await r!.call({ ...w.a, csrf: "not-the-token" } as never, "POST", `${w.messages}/${id}/withdraw`, {});
  expect(noCsrf.status).toBe(403);
  const elsewhere = await r!.call(w.a, "POST", `/hub/v1/rooms/${randomUUID()}/messages/${id}/withdraw`, {});
  expect(elsewhere.status).toBe(404);
  expect(stage()).toEqual({ stage: "queued", reason_code: null });
  expect(r!.db.prepare("SELECT 1 FROM hub_audit WHERE action='question.withdrawn'").get()).toBeUndefined();
  expect((await w.withdraw(w.a, id)).status).toBe(200);
});

it("M-4460 a withdrawn uncertain 1:1 stays withdrawn across restart, late release and foreign receipts", async () => {
  const w = await direct(), id = await w.ask("Keep my words");
  const { content_digest } = r!.db.prepare("SELECT content_digest FROM hub_messages WHERE id=?").get(id) as { content_digest: string };
  const receipt = (stage: string, sequence: number, link = w.link) => r!.http.receive(r!.frame("receipt",
    { messageId: id, contentDigest: content_digest, stage, sequence, at: Date.now() }, link) as never, link);
  await receipt("uncertain", 1);
  await r!.restartHttp();
  const foreign = r!.link(randomUUID(), r!.admin);
  await expect(receipt("consumed", 2, foreign)).rejects.toMatchObject({ code: "not-found" });
  expect((await w.withdraw(w.other, id)).status).toBe(404);
  const answerId = randomUUID(), text = "Late", contentDigest = messageContentDigest("answer", text, {});
  const auth = await r!.http.receive(r!.frame("authorize.request", { messageId: id, operationId: randomUUID(), exposureRevision: 1,
    phase: "release-answer", answer: { answerId, contentDigest } }, w.link) as never, w.link) as any;
  expect(auth.payload.ok).toBe(true);
  expect((await w.withdraw(w.a, id)).status).toBe(200);
  await expect(r!.http.receive(r!.frame("answer", { messageId: id, answerId, text, contentDigest, releaseLease: auth.payload.lease }, w.link) as never, w.link)).rejects.toThrow();
  await r!.restartHttp();
  await receipt("consumed", 2);
  await receipt("uncertain", 3);
  expect((await w.releaseAnswer(id, text)).payload.ok).toBe(false);
  expect((await w.withdraw(w.a, id)).status).toBe(409);
  const rows = (await r!.call(w.a, "GET", w.messages)).json.messages;
  expect(rows).toMatchObject([{ id, text: "Keep my words", receiptStage: "cancelled", reasonCode: "asker-withdrawn" }]);
});
