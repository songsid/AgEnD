/** M-3126: optional ask.failed / ask.blocked / ask.reason on the room projection. */
import { afterEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { personKeyString } from "../src/hub/identity.js";
import type { HubExposure, HubRoomAsk } from "../src/hub/types.js";

let r: Awaited<ReturnType<typeof s3bRig>> | undefined;
afterEach(async () => { await r?.close(); r = undefined; });
const caps = ["welcome-caps-v1", "room-ask-v1","room-answer-status-v1"];

async function world(opts: { assistant?: boolean; second?: boolean } = {}) {
  let at = Date.now(), enabled = true;
  r = await s3bRig({ now: () => at, realAudit: true });
  r.httpDeps.roomAssistant = { available: () => ({ enabled, backend: "inert", running: 0, cap: 3, state: enabled ? "idle" : "paused" }),
    ask: async () => ({ text: "Assistant reply" }), forget() {} };
  if (opts.assistant) await r.restartHttp();
  const alex = r.addPerson("alex", "Alex"), a = await r.signIn("alex"), admin = await r.signIn("admin");
  const fleetId = randomUUID(), link = r.link(fleetId, r.admin, 1, caps);
  const exposure = (name: string): HubExposure => ({ id: randomUUID(), fleetId, owner: r!.admin, displayName: name, revision: 1, state: "published",
    dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) });
  const e = exposure("Notes"), extra = opts.second ? exposure("Planner") : undefined;
  await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: extra ? [e, extra] : [e] }, link) as never, link);
  const made = await r.call(admin, "POST", "/hub/v1/rooms", { name: "Weekly", people: [personKeyString(alex)], assistant: opts.assistant === true });
  expect(made.status).toBe(200); const id = made.json.room.id as string;
  expect((await r.call(admin, "POST", `/hub/v1/rooms/${id}/members`, { kind: "agent", id: e.id })).status).toBe(200);
  if (extra) expect((await r.call(admin, "POST", `/hub/v1/rooms/${id}/members`, { kind: "agent", id: extra.id })).status).toBe(200);
  return { admin, a, alex, fleetId, link, e, extra, id, advance: (n: number) => { at += n; }, off: () => { enabled = false; } };
}
async function send(w: Awaited<ReturnType<typeof world>>, text = "Status?", mentions = [w.e.id]) {
  const result = await r!.call(w.a, "POST", `/hub/v1/rooms/${w.id}/messages`, { text, mentions, idempotencyKey: randomUUID() });
  expect(result.status).toBe(200); return result.json;
}
const parentAsk = async (w: Awaited<ReturnType<typeof world>>, parentId: string) =>
  (await r!.call(w.a, "GET", `/hub/v1/rooms/${w.id}/messages`)).json.messages.find((m: any) => m.id === parentId).ask;
const asks = () => r!.sent.filter(s => s.frame.type === "room.ask");


it("H6 marker shows audited No answer without sealing an answer; duplicate markers and late real answers are safe",async()=>{
 const w=await world(),post=await send(w);await vi.waitFor(()=>expect(asks()).toHaveLength(1));const input=asks()[0].frame.payload as HubRoomAsk;
 const marker={messageId:input.messageId,roomId:w.id,exposureId:w.e.id,answerId:randomUUID(),text:"",notAnswered:"finished-without-answer" as const};
 const mark=()=>r!.http.receive(r!.frame("room.answer",marker,w.link) as never,w.link);expect(await mark()).toMatchObject({type:"room.answer-ack",payload:{answerId:marker.answerId}});await mark();
 expect(await parentAsk(w,post.id)).toEqual({total:1,answered:0,working:0,later:0,failed:1,reason:"finished-without-answer"});
 let messages=(await r!.call(w.a,"GET",`/hub/v1/rooms/${w.id}/messages`)).json.messages;expect(messages.find((m:any)=>m.answerTo===post.id)).toMatchObject({stage:"not-answered",text:"",reasonCode:"finished-without-answer"});
 expect(r!.db.prepare("SELECT COUNT(*) n FROM hub_audit WHERE action='room.answer-missing'").get()).toEqual({n:1});
 const real={...marker,answerId:randomUUID(),text:"Actual late answer"};delete (real as any).notAnswered;await r!.http.receive(r!.frame("room.answer",real,w.link) as never,w.link);
 await mark();messages=(await r!.call(w.a,"GET",`/hub/v1/rooms/${w.id}/messages`)).json.messages;const answer=messages.find((m:any)=>m.answerTo===post.id);expect(answer).toMatchObject({stage:"answered",text:"Actual late answer"});expect(answer.reasonCode).toBeUndefined();expect(await parentAsk(w,post.id)).toEqual({total:1,answered:1,working:0,later:0});
});
it("H6 unsupported or foreign markers never turn into empty answers",async()=>{
 const w=await world(),post=await send(w);await vi.waitFor(()=>expect(asks()).toHaveLength(1));const input=asks()[0].frame.payload as HubRoomAsk;
 const body={messageId:input.messageId,roomId:w.id,exposureId:w.e.id,answerId:randomUUID(),text:"",notAnswered:"finished-without-answer" as const};
 (w.link.features as Set<string>).delete("room-answer-status-v1");await expect(r!.http.receive(r!.frame("room.answer",body,w.link) as never,w.link)).rejects.toMatchObject({code:"incompatible"});
 const foreign=r!.link(randomUUID(),r!.admin,2,caps);await expect(r!.http.receive(r!.frame("room.answer",body,foreign) as never,foreign)).rejects.toMatchObject({code:"denied"});
 expect((await parentAsk(w,post.id)).answered).toBe(0);
});

async function answerQuestion(w: Awaited<ReturnType<typeof world>>, parent: string, text: string) {
  const { id } = r!.db.prepare("SELECT id FROM hub_room_deliveries WHERE parent_id=? AND exposure_id=?")
    .get(parent, w.e.id) as { id: string };
  await vi.waitFor(() => expect(asks().some(a => (a.frame.payload as HubRoomAsk).messageId === id)).toBe(true));
  const body = { messageId: id, roomId: w.id, exposureId: w.e.id, answerId: randomUUID(), text };
  return r!.http.receive(r!.frame("room.answer", body, w.link) as never, w.link);
}

it("#6097 closes two earlier asks on one real answer, counts one post, and accepts a separate late answer", async () => {
  const w = await world();
  const one = await send(w, "Who?"), two = await send(w, "Where?"), three = await send(w, "When?");
  const history = async () => (await r!.call(w.a, "GET", `/hub/v1/rooms/${w.id}/messages`)).json.messages;
  const dashboard = async () => (await r!.call(w.admin, "GET", "/hub/v1/admin/dashboard")).json;
  expect((await dashboard()).questions.waiting).toBe(3);
  r!.setAuditFails(true, "room.answer");
  await expect(answerQuestion(w, three.id, "Together")).rejects.toThrow();
  r!.setAuditFails(false);
  expect((await dashboard()).questions.waiting).toBe(3);
  await answerQuestion(w, three.id, "Together");
  const rows = await history(), reply = rows.find((m: any) => m.answerTo === three.id);
  expect(reply).toMatchObject({ stage: "answered", text: "Together" });
  for (const q of [one, two]) {
    expect(rows.find((m: any) => m.answerTo === q.id)).toMatchObject({ stage: "answered", answeredTogether: reply.id, text: "" });
    expect(await parentAsk(w, q.id)).toEqual({ total: 1, answered: 1, working: 0, later: 0 });
  }
  expect(await dashboard()).toMatchObject({ questions: { asked: 3, waiting: 0, answerTime: { samples: 3 }, notAnswered: { total: 0 } },
    rooms: { messages: 4, byAuthor: { agents: 1 } } });
  await answerQuestion(w, one.id, "Separate");
  const updated = (await history()).find((m: any) => m.answerTo === one.id);
  expect(updated.text).toBe("Separate");
  expect(updated.answeredTogether).toBeUndefined();
  w.advance(86_400_001);
  await history();
  expect(r!.db.prepare("SELECT count(*) n FROM hub_room_unanswered").get()).toEqual({ n: 0 });
});

it("#6097 uses parent sequence even at identical times and isolates room, agent and asker", async () => {
  const w = await world({ second: true });
  const other = (await r!.call(w.admin, "POST", "/hub/v1/rooms", { name: "Elsewhere", people: [personKeyString(w.alex)] })).json.room.id;
  expect((await r!.call(w.admin, "POST", `/hub/v1/rooms/${other}/members`, { kind: "agent", id: w.e.id })).status).toBe(200);
  const otherRoom = await send({ ...w, id: other }, "Elsewhere?");
  const otherPerson = await send({ ...w, a: w.admin }, "Mine?");
  const both = await send(w, "Both?", [w.e.id, w.extra!.id]);
  const current = await send(w, "Now?"), later = await send(w, "Later?");
  await answerQuestion(w, current.id, "Now");
  const after = await send(w, "After?");
  expect(await parentAsk(w, both.id)).toMatchObject({ total: 2, answered: 1 });
  for (const q of [otherRoom, otherPerson, later, after, both]) {
    expect(r!.db.prepare("SELECT count(*) n FROM hub_room_deliveries WHERE parent_id=? AND state IN ('queued','sent')").get(q.id)).toEqual({ n: 1 });
  }
});

it("#6097 preserves withdrawal, timeout, refusal, missing answers and a pending sharing decision", async () => {
  const w = await world();
  const { settleDelivery } = await import("../src/hub/rooms/delivery-state.js");
  const before = [];
  for (const reason of ["asker-withdrawn", "expired", "cannot-answer", "finished-without-answer", "sharing-owner-decision"]) {
    const q = await send(w, reason);
    const { id } = r!.db.prepare("SELECT id FROM hub_room_deliveries WHERE parent_id=?").get(q.id) as { id: string };
    if (reason === "sharing-owner-decision") r!.db.prepare("UPDATE hub_room_deliveries SET reason_code=? WHERE id=?").run(reason, id);
    else settleDelivery(r!.db, id, reason === "finished-without-answer" ? { kind: "missing" } :
      { kind: reason === "expired" ? "expired" : "retired", reason });
    before.push({ id, reason });
  }
  await answerQuestion(w, (await send(w, "Latest")).id, "Only this");
  for (const { id, reason } of before) {
    expect(r!.db.prepare("SELECT reason_code,answered_at FROM hub_room_deliveries WHERE id=?").get(id))
      .toEqual({ reason_code: reason, answered_at: null });
  }
});

it("#6097 a failed handoff stays queued across a newer answer and is delivered when transport recovers", async () => {
  const w = await world(), transport = r!.httpDeps.transport()!, write = transport.send.bind(transport);
  let blocked = true, attempts = 0;
  vi.spyOn(transport, "send").mockImplementation(async (id, frame) => {
    if (blocked && frame.type === "room.ask" && (frame.payload as HubRoomAsk).text === "Unseen") {
      attempts++;
      throw new Error("not delivered");
    }
    return write(id, frame);
  });
  const earlier = await send(w, "Unseen");
  await vi.waitFor(() => expect(attempts).toBeGreaterThan(0));
  const latest = await send(w, "Seen");
  await answerQuestion(w, latest.id, "Only the second question");
  await vi.waitFor(async () => expect(await parentAsk(w, earlier.id)).toMatchObject({ later: 1, answered: 0 }));
  expect(asks().map(a => (a.frame.payload as HubRoomAsk).text)).toEqual(["Seen"]);
  blocked = false;
  await send(w, "Wake the queue");
  await answerQuestion(w, earlier.id, "Now I have it");
  expect(await parentAsk(w, earlier.id)).toMatchObject({ answered: 1, later: 0 });
});
