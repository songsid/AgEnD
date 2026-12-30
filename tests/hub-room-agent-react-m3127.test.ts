/**
 * M-3127 (agents' reactions, riding on room-answer-buttons-v1): an agent's `react` on the Hub room question it was asked —
 * A. the Hub: the `room.react` frame (real HTTP + SQLite, the S3b rig): under the question, one per agent, "" takes it
 *    back, only that delivery's Fleet/owner/exposure, a result (never a broken link) for an archived room;
 * B. the Fleet member: the room adapter's react() and the prompt's line, only where the Hub takes reactions;
 * C. the Fleet manager: a react whose message_id is a room question's correlation id goes to the Hub, never to a chat.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { personKeyString } from "../src/hub/identity.js";
import { HubCore } from "../src/hub/http/core.js";
import { HubGroupRooms } from "../src/hub/rooms/service.js";
import { HubSessions } from "../src/hub/sessions.js";
import type { IncomingMessage } from "node:http";
import type { HubExposure, HubRoomAsk } from "../src/hub/types.js";
import { formatRoomAskPrompt, HubRoomAskAdapter, migrateRoomAsks, type RoomAsk, type RoomAskLink } from "../src/hub/member/room-ask.js";
import type { HubRepresentativeDelivery } from "../src/hub/representative.js";
import * as fleetManagerModule from "../src/fleet-manager.js";

let r: Awaited<ReturnType<typeof s3bRig>> | undefined;
afterEach(async () => { await r?.close(); r = undefined; vi.unstubAllEnvs(); });

describe("A. the Hub takes an agent's reaction (room.react)", () => {
  const CAPS = ["welcome-caps-v1", "room-ask-v1", "room-answer-buttons-v1"];
  async function world(caps = CAPS) {
    r = await s3bRig({ realAudit: true });
    const alex = r.addPerson("alex", "Alex"), a = await r.signIn("alex"), admin = await r.signIn("admin");
    const fleetId = randomUUID(), link = r.link(fleetId, r.admin, 1, caps);
    const e: HubExposure = { id: randomUUID(), fleetId, owner: r.admin, displayName: "Notes", revision: 1, state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) };
    await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [e] }, link) as never, link);
    const id = (await r.call(admin, "POST", "/hub/v1/rooms", { name: "Weekly", people: [personKeyString(alex)] })).json.room.id as string;
    await r.call(admin, "POST", `/hub/v1/rooms/${id}/members`, { kind: "agent", id: e.id });
    const q = (await r.call(a, "POST", `/hub/v1/rooms/${id}/messages`, { text: "Status?", mentions: [e.id], idempotencyKey: randomUUID() })).json;
    await vi.waitFor(() => expect(r!.sent.some(s => s.frame.type === "room.ask")).toBe(true));
    const ask = r.sent.filter(s => s.frame.type === "room.ask").at(-1)!.frame.payload as HubRoomAsk;
    const react = (emoji: string, over: Record<string, unknown> = {}) => r!.http.receive(r!.frame("room.react", { messageId: ask.messageId, roomId: id, exposureId: e.id, emoji, ...over }, link) as never, link);
    const question = async () => (await r!.call(a, "GET", `/hub/v1/rooms/${id}/messages`)).json.messages.find((m: any) => m.id === q.id);
    const agentMember = (await r.call(admin, "GET", `/hub/v1/rooms/${id}`)).json.members.find((m: any) => m.kind === "agent").id as string;
    const reactVia = (l: any, emoji: string) => r!.http.receive(r!.frame("room.react", { messageId: ask.messageId, roomId: id, exposureId: e.id, emoji }, l) as never, l);
    return { a, admin, e, id, q, react, reactVia, question, agentMember, fleetId, alex, link };
  }
  it("lets the owner at the time and the current owner erase agent replies in a room", async () => {
    const w = await world([...CAPS, "room-post-v1", "direct-posts-v1"]);
    const rig = r!;
    const receiver = await rig.signIn("alex");
    const input = rig.sent.find(s => s.frame.type === "room.ask")!.frame.payload as HubRoomAsk;
    const room = `/hub/v1/rooms/${w.id}`, messages = room + "/messages";
    const respond = async (ask: HubRoomAsk, text: string) => {
      const response = await rig.http.receive(rig.frame("room.answer", { messageId: ask.messageId, roomId: w.id,
        exposureId: w.e.id, answerId: randomUUID(), text, buttons: { id: randomUUID().replaceAll("-", ""), labels: ["Answer choice"] } }, w.link) as never, w.link);
      expect(response).toMatchObject({ type: "room.answer-ack" });
      return (await rig.call(receiver, "GET", messages)).json.messages.find((message: { text: string }) => message.text === text).id as string;
    };
    const signal = new AbortController(), deadline = setTimeout(() => signal.abort(), 5000);
    let first: string;
    try {
      const stream = await fetch(rig.base + "/hub/v1/rooms/events?postUnread=1", {
        headers: { Cookie: w.admin.cookie }, signal: signal.signal,
      });
      expect(stream.status).toBe(200);
      const reader = stream.body!.getReader(), decoder = new TextDecoder();
      first = await respond(input, "Former owner's answer");
      let wire = "";
      while (!wire.includes("Former owner's answer")) {
        const chunk = await reader.read();
        if (chunk.done) throw Error("Owner stream closed before the answer");
        wire += decoder.decode(chunk.value, { stream: true });
      }
      const frame = wire.split("\n").find(line => line.startsWith("data: ") && line.includes("Former owner's answer"));
      expect(JSON.parse(frame!.slice(6))).toMatchObject({ message: { id: first, canDeleteAsOwner: true } });
    } finally { clearTimeout(deadline); signal.abort(); }
    expect((await rig.call(receiver, "DELETE", `${messages}/${first}`)).status).toBe(403);
    const core = new HubCore(rig.httpDeps, rig.sql), groups = new HubGroupRooms(core);
    try {
      const owner = new HubSessions(core).context({ headers: { cookie: w.admin.cookie } } as IncomingMessage);
      await expect(groups.deleteMessage({ ...owner, application: { id: randomUUID(), name: "Fixture app" } }, w.id, first, true))
        .rejects.toMatchObject({ code: "denied" });
    } finally { await groups.close(); }
    const ownerHistory = (await rig.call(w.admin, "GET", messages)).json.messages;
    expect(ownerHistory).toContainEqual(expect.objectContaining({ id: first, canDeleteAsOwner: true }));

    const grant = await rig.fixtureGrant(w.admin, {
      exposureId: w.e.id, exposureRevision: 1, login: "alex", days: 7,
    });
    expect(grant.status).toBe(200);
    const direct = await rig.call(receiver, "POST", "/hub/v1/rooms", { exposureId: w.e.id, grantId: grant.json.grant.id });
    expect(direct.status).toBe(200);
    const directRoomId = direct.json.room.id as string;
    expect((await rig.call(receiver, "POST", `/hub/v1/rooms/${directRoomId}/messages`, {
      text: "Open the conversation", idempotencyKey: randomUUID(),
    })).status).toBe(200);
    const directPost = await rig.http.receive(rig.frame("room.post", {
      room: directRoomId, exposureId: w.e.id, direct: true, text: "Private direct message", idempotencyKey: randomUUID(),
    }, w.link) as never, w.link);
    expect(directPost).toMatchObject({ payload: { ok: true } });
    const owningList = (await rig.call(w.admin, "GET", "/hub/v1/agent-messages")).json.messages;
    expect(owningList).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: first, kind: "room-answer", roomTitle: "Weekly", preview: { kind: "text", text: "Former owner's answer" } }),
      expect.objectContaining({ kind: "post", preview: { kind: "unavailable" } }),
    ]));
    rig.addPerson("outsider", "Outsider");
    const outsider = await rig.signIn("outsider");
    const unrelatedList = await rig.call(outsider, "GET", "/hub/v1/agent-messages");
    expect(unrelatedList.status).toBe(200);
    expect(unrelatedList.json.messages).toEqual([]);

    const roomDetail = (await rig.call(w.admin, "GET", room)).json;
    const managerId = roomDetail.members.find((member: { name: string }) => member.name === "Alex").id;
    expect((await rig.call(w.admin, "PATCH", `${room}/members/${managerId}`, { role: "manager" })).status).toBe(200);
    expect((await rig.call(receiver, "DELETE", `/hub/v1/agent-messages/${first}`)).status).toBe(404);
    const secondPost = await rig.call(receiver, "POST", messages, { text: "Next?", mentions: [w.e.id], idempotencyKey: randomUUID() });
    expect(secondPost.status).toBe(200);
    let secondAsk!: HubRoomAsk;
    await vi.waitFor(() => {
      secondAsk = rig.sent.filter(s => s.frame.type === "room.ask").at(-1)!.frame.payload as HubRoomAsk;
      expect(secondAsk.messageId).not.toBe(input.messageId);
    });
    const second = await respond(secondAsk, "Successor's answer");
    const nextOwner = rig.addPerson("next-owner", "Next owner");
    const next = await rig.signIn("next-owner");
    rig.db.prepare("UPDATE hub_exposures SET owner=? WHERE id=?").run(personKeyString(nextOwner), w.e.id);
    expect((await rig.call(w.admin, "DELETE", `${messages}/${first}`)).json.removed).toBe("owner");
    const owned = await rig.call(next, "GET", "/hub/v1/agent-messages");
    expect(owned.json.messages).toContainEqual(expect.objectContaining({
      id: second, kind: "room-answer", recipient: null, preview: { kind: "unavailable" },
    }));
    expect(JSON.stringify(owned.json)).not.toMatch(/Successor's answer|Weekly|roomId|questionAt/);

    // A new owner can delete the old answer. Joining since the answer conveys the title,
    // but the existing history floor still withholds both the answer and its parent time.
    expect((await rig.call(w.admin, "POST", room + "/members", { kind: "person", id: personKeyString(nextOwner) })).status).toBe(200);
    const current = await rig.call(next, "GET", `/hub/v1/agent-messages/${second}`);
    expect(current.json.message).toMatchObject({ preview: { kind: "unavailable" }, roomTitle: "Weekly" });
    expect(current.json.message).not.toHaveProperty("questionAt");
    expect(JSON.stringify(current.json)).not.toContain("Successor's answer");
    expect((await rig.call(next, "DELETE", `/hub/v1/agent-messages/${second}`)).status).toBe(200);
    const history = (await rig.call(receiver, "GET", messages)).json.messages;
    for (const id of [first, second]) expect(history).toContainEqual(expect.objectContaining({ id, text: "", removed: "owner" }));
    expect(rig.db.prepare("SELECT count(*) n FROM hub_room_buttons").get()).toEqual({ n: 0 });
    expect(rig.db.prepare("SELECT reason_code,content_ref FROM hub_audit WHERE action='room.message-deleted'").all())
      .toEqual([{ reason_code: "owner", content_ref: null }, { reason_code: "owner", content_ref: null }]);
  });

  it("refuses a manager and an owner deleting a pending reply after its delivery was sent", async () => {
    const w = await world(), rig = r!;
    const ask = rig.sent.find(({ frame }) => frame.type === "room.ask")!.frame.payload as HubRoomAsk;
    const room = `/hub/v1/rooms/${w.id}`;
    const detail = (await rig.call(w.admin, "GET", room)).json;
    const managerId = detail.members.find((member: { name: string }) => member.name === "Alex").id;
    expect((await rig.call(w.admin, "PATCH", `${room}/members/${managerId}`, { role: "manager" })).status).toBe(200);
    expect((await rig.call(w.a, "PATCH", `${room}/members/${detail.me.id}`, { role: "member" })).status).toBe(200);

    const readDelivery = rig.db.prepare("SELECT * FROM hub_room_deliveries WHERE id=?");
    const delivery = readDelivery.get(ask.messageId) as { reply_id: string; state: string };
    expect(delivery.state).toBe("sent");
    const readReply = rig.db.prepare("SELECT * FROM hub_room_posts WHERE id=?");
    const reply = readReply.get(delivery.reply_id);
    expect(reply).toMatchObject({ stage: "working", deleted_at: null });
    expect((await rig.call(w.a, "DELETE", `${room}/messages/${delivery.reply_id}`)).status).toBe(403);
    expect((await rig.call(w.admin, "DELETE", `/hub/v1/agent-messages/${delivery.reply_id}`)).status).toBe(403);
    expect(readReply.get(delivery.reply_id)).toEqual(reply);
    expect(readDelivery.get(ask.messageId)).toEqual(delivery);
    expect(rig.db.prepare("SELECT 1 FROM hub_audit WHERE message_id=? AND action='room.message-deleted'").get(delivery.reply_id))
      .toBeUndefined();
  });

  it("shows under the question as the agent's; a later one replaces it; \"\" takes it back", async () => {
    const w = await world();
    expect(await w.react("👀")).toMatchObject({ type: "room.react-result", payload: { ok: true } });
    expect((await w.question()).reactions).toEqual([{ emoji: "👀", count: 1, members: [w.agentMember] }]);
    await w.react("✅");
    expect((await w.question()).reactions).toEqual([{ emoji: "✅", count: 1, members: [w.agentMember] }]);
    await w.react("");
    expect(await w.question()).not.toHaveProperty("reactions");
  });
  it("refuses another Fleet's exposure or room, a bad emoji; an archived room is a result, not a broken link", async () => {
    const w = await world();
    expect(await w.react("👍", { exposureId: randomUUID() })).toMatchObject({ payload: { ok: false, code: "denied" } });
    expect(await w.react("👍", { roomId: randomUUID() })).toMatchObject({ payload: { ok: false, code: "denied" } });
    expect(await w.react("abc")).toMatchObject({ payload: { ok: false, code: "invalid" } });
    await r!.call(w.admin, "PATCH", `/hub/v1/rooms/${w.id}`, { archived: true });
    expect(await w.react("👍")).toMatchObject({ payload: { ok: false, code: "archived" } });
    expect(await w.question()).not.toHaveProperty("reactions");
  });
  it("another Fleet's link, or another owner's, with the right delivery id: denied, nothing stored (Fable #3935 P2-c)", async () => {
    const w = await world();
    expect(await w.reactVia(r!.link(randomUUID(), r!.admin, 1, CAPS), "👍")).toMatchObject({ payload: { ok: false, code: "denied" } });
    expect(await w.reactVia(r!.link(w.fleetId, w.alex, 2, CAPS), "👍")).toMatchObject({ payload: { ok: false, code: "denied" } });
    expect(await w.question()).not.toHaveProperty("reactions");
  });
  it("an agent removed from the room: revoked, nothing stored (Fable #3935 P2-d)", async () => {
    const w = await world();
    expect((await r!.call(w.admin, "DELETE", `/hub/v1/rooms/${w.id}/members/${w.agentMember}`)).status).toBe(200);
    expect(await w.react("👍")).toMatchObject({ payload: { ok: false, code: "revoked" } });
    expect(await w.question()).not.toHaveProperty("reactions");
  });
  it("the 12-emoji cap holds on the agent path: a 13th new emoji is refused, one already there is fine (Fable #3935 P3)", async () => {
    const w = await world();
    for (const emoji of ["😀", "😂", "😍", "🤔", "👏", "🙏", "🔥", "✅", "❤️", "🎉", "👀", "🚀"])
      expect((await r!.call(w.a, "POST", `/hub/v1/rooms/${w.id}/messages/${w.q.id}/reactions`, { emoji, on: true })).status).toBe(200);
    expect(await w.react("🍕")).toMatchObject({ payload: { ok: false, code: "invalid" } });
    expect(await w.react("🚀")).toMatchObject({ payload: { ok: true } });
  });
  it("a link without room-answer-buttons-v1 takes none", async () => {
    const w = await world(["welcome-caps-v1", "room-ask-v1"]);
    expect(await w.react("👍")).toMatchObject({ payload: { ok: false, code: "revoked" } });
  });
  it("S254 an accepted reaction answers the exact delivery and clears missing-answer presentation without a text post", async () => {
    const w = await world([...CAPS, "room-react-ack-v1", "room-answer-status-v1"]);
    const delivery = r!.db.prepare("SELECT * FROM hub_room_deliveries").get() as any;

    // Exercise recovery from an already displayed no-answer marker without manufacturing another answer.
    r!.db.prepare("UPDATE hub_room_deliveries SET reason_code='finished-without-answer' WHERE id=?").run(delivery.id);
    r!.db.prepare("UPDATE hub_room_posts SET stage='not-answered' WHERE id=?").run(delivery.reply_id);
    const count = (r!.db.prepare("SELECT COUNT(*) n FROM hub_room_posts").get() as any).n;
    expect(await w.react("👍", {acknowledge:true})).toMatchObject({type:"room.react-result",payload:{ok:true,acknowledged:true}});
    expect((await w.question()).reactions).toEqual([{emoji:"👍",count:1,members:[w.agentMember]}]);
    expect((await w.question()).ask).toEqual({total:1,answered:1,working:0,later:0});
    expect(r!.db.prepare("SELECT state,reason_code,answer_id FROM hub_room_deliveries WHERE id=?").get(delivery.id)).toEqual({state:"answered",reason_code:"acknowledged-by-reaction",answer_id:null});
    const messages=(await r!.call(w.a,"GET",`/hub/v1/rooms/${w.id}/messages`)).json.messages;
    expect(messages.find((m:any)=>m.id===delivery.reply_id)).toMatchObject({stage:"answered",acknowledgedByReaction:true});
    expect((await r!.call(w.a, "GET", `/hub/v1/rooms/${w.id}`)).json.room).not.toHaveProperty("lastRemoved");
    expect((r!.db.prepare("SELECT COUNT(*) n FROM hub_room_posts").get() as any).n).toBe(count);
    expect(await w.react("👍", {acknowledge:true})).toMatchObject({payload:{ok:true,acknowledged:true}});
    expect((await w.question()).ask.answered).toBe(1);
    await r!.restartHttp();
    const reopened=(await r!.call(w.a,"GET",`/hub/v1/rooms/${w.id}/messages`)).json.messages;
    expect(reopened.find((m:any)=>m.id===delivery.reply_id)).toMatchObject({stage:"answered",acknowledgedByReaction:true});
  });
  it("S254 stores a real report after the Hub commits acknowledgement but its result is lost", async () => {
    const w=await world([...CAPS,"room-react-ack-v1","room-answer-status-v1"]);
    const ask=r!.sent.find(x=>x.frame.type==="room.ask")!.frame.payload as HubRoomAsk;
    const db=new Database(":memory:");migrateRoomAsks(db);const inputs:any[]=[],reminders:any[]=[],generation=randomUUID();
    const link:RoomAskLink={current:()=>true,features:new Set([...CAPS,"room-react-ack-v1","room-answer-status-v1"]),sendReact:async payload=>{expect(await w.react(payload.emoji,{acknowledge:true})).toMatchObject({payload:{acknowledged:true}});throw Error("lost result");},sendAnswer:async payload=>{const response=await r!.http.receive(r!.frame("room.answer",payload,w.link) as never,w.link);if(response?.type!=="room.answer-ack")throw Error("not acknowledged");}};
    const adapter=new HubRoomAskAdapter({db,bindingKey:"s254-lost",encryptionKey:randomBytes(32),current:()=>true,generation:()=>generation,localExposure:()=>({agent:"Notes",consentId:"owned",revision:1,token:"owned"}),deliver:async input=>{if(!await input.beforeInput())return false;inputs.push(input);return true;},remind:async input=>{reminders.push(input);return true;}});
    try{adapter.connected(link);adapter.accept(ask,link);await adapter.settled();const cid=inputs[0].correlationId;adapter.inputHandoff(cid,"Notes",generation);
      expect(await adapter.react({caller:"Notes",correlationId:cid,emoji:"👍"})).toMatchObject({ok:false});expect(adapter.questionSettled(cid,"Notes")).toBe(false);
      await adapter.turnEnded("Notes",generation,"one");expect(reminders).toHaveLength(1);
      expect(await adapter.report({caller:"Notes",correlationId:cid,text:"The substantive answer"})).toMatchObject({ok:true});
      const messages=(await r!.call(w.a,"GET",`/hub/v1/rooms/${w.id}/messages`)).json.messages;
      expect(messages.find((m:any)=>m.answerTo===w.q.id)).toMatchObject({text:"The substantive answer",stage:"answered"});expect((await w.question()).reactions[0].emoji).toBe("👍");
    }finally{adapter.close();db.close();}
  });
  it("S254 an expired reaction-completed ask never success-acks discarded follow-up text",async()=>{
    const w=await world([...CAPS,"room-react-ack-v1"]);await w.react("👍",{acknowledge:true});
    const d=r!.db.prepare("SELECT * FROM hub_room_deliveries").get() as any;r!.db.prepare("UPDATE hub_room_deliveries SET expires_at=1").run();
    const answer={messageId:d.id,roomId:w.id,exposureId:w.e.id,answerId:randomUUID(),text:"Late substantive answer"};
    expect(await r!.http.receive(r!.frame("room.answer",answer,w.link) as never,w.link)).toBeUndefined();
    expect(r!.db.prepare("SELECT state,answer_id,reason_code FROM hub_room_deliveries").get()).toEqual({state:"answered",answer_id:null,reason_code:"acknowledged-by-reaction"});
  });
  it("S254 a gesture without the new acknowledgement flag keeps the delivery owed", async () => {
    const w=await world([...CAPS,"room-react-ack-v1"]);
    expect(await w.react("👍")).toMatchObject({payload:{ok:true}});
    expect((await w.question()).ask.answered).toBe(0);
  });
  it("S254 refuses expired acknowledgements atomically without adding the reaction", async () => {
    const w=await world([...CAPS,"room-react-ack-v1"]);
    r!.db.prepare("UPDATE hub_room_deliveries SET expires_at=1").run();
    expect(await w.react("👍",{acknowledge:true})).toMatchObject({payload:{ok:false}});
    expect(await w.question()).not.toHaveProperty("reactions");
    expect((r!.db.prepare("SELECT state FROM hub_room_deliveries").get() as any).state).not.toBe("answered");
  });
});

describe("the member hello's capability list (Fable #3935 info)", () => {
  it("the legacy hello keeps16; phase3 can offer a17th — agent reactions add no capability", async () => {
    const { HUB_CAPABILITIES, HUB_OPTIONAL_CAPABILITIES, HUB_ROOM_ASK_CAPABILITY, HUB_ROOM_POST_CAPABILITY, HUB_ROOM_REACT_CAPABILITY, HUB_ROOM_BUTTONS_CAPABILITY, memberFrameSchema, encodeMemberFrame } = await import("../src/hub/protocol.js");
    const sent = [...HUB_CAPABILITIES, ...HUB_OPTIONAL_CAPABILITIES, HUB_ROOM_ASK_CAPABILITY, HUB_ROOM_POST_CAPABILITY];   // compose/member.ts at its fullest
    expect(sent).toHaveLength(16);
    expect(HUB_ROOM_REACT_CAPABILITY).toBe(HUB_ROOM_BUTTONS_CAPABILITY);
    expect(sent).not.toContain("room-react-v1");
    const hello = (capabilities: string[]) => ({ v: 1 as const, type: "hello" as const, requestId: randomUUID(), linkEpoch: 0,
      payload: { supportedVersions: [1], capabilities, memberBootId: randomUUID() } });
    expect(memberFrameSchema.safeParse(hello(sent)).success).toBe(true);
    expect(() => encodeMemberFrame(hello(sent))).not.toThrow();
    const future = hello([...sent, "one-more-v1"]);
    expect(memberFrameSchema.safeParse(future).success).toBe(true);
    expect(() => encodeMemberFrame(future)).not.toThrow(); // phase3 has a bounded legacy retry for older Hubs
  });

});

describe("B. the Fleet member's room adapter", () => {
  function member(features: string[], withSend = true) {
    const db = new Database(":memory:"); migrateRoomAsks(db);
    const ask: RoomAsk = { messageId: randomUUID(), roomId: randomUUID(), exposureId: randomUUID(), roomName: "Weekly", asker: { name: "Alex" }, text: "Status?", context: [] };
    const inputs: HubRepresentativeDelivery[] = [], reacts: any[] = [], exposure = { agent: "notes", consentId: randomUUID(), revision: 1, token: "t" };
    const link: RoomAskLink = { current: () => true, features: new Set(features), sendAnswer: vi.fn(async () => {}),
      ...(withSend ? { sendReact: vi.fn(async (x: any) => { reacts.push(x); }) } : {}) };
    const adapter = new HubRoomAskAdapter({ db, bindingKey: "k", encryptionKey: randomBytes(32), current: () => true,
      localExposure: id => id === ask.exposureId ? exposure : null,
      deliver: vi.fn(async input => { if (!input.stillCurrent() || !await input.beforeInput()) return false; inputs.push(input); return true; }) });
    adapter.connected(link); adapter.accept(ask, link);
    return { db, adapter, ask, inputs, reacts, close: () => { adapter.close(); db.close(); } };
  }
  it("sends the reaction for this agent's own room question; the prompt says how, only where the Hub takes it", async () => {
    const m = member(["welcome-caps-v1", "room-ask-v1", "room-answer-buttons-v1"]); await m.adapter.settled();
    const cid = m.inputs[0]!.correlationId;
    expect(m.inputs[0]!.text).toContain(`use react with message_id="${cid}"`);
    expect(await m.adapter.react({ correlationId: cid, caller: "notes", emoji: "👍" })).toEqual({ ok: true, message: "Reacted in the Hub room." });
    expect(m.reacts).toEqual([{ messageId: m.ask.messageId, roomId: m.ask.roomId, exposureId: m.ask.exposureId, emoji: "👍" }]);
    expect(m.adapter.react({ correlationId: cid, caller: "someone-else", emoji: "👍" })).toBeNull();
    expect(m.adapter.react({ correlationId: "hub-room-" + randomUUID(), caller: "notes", emoji: "👍" })).toBeNull();
    expect(m.adapter.react({ correlationId: "web-123", caller: "notes", emoji: "👍" })).toBeNull();
    expect(await m.adapter.react({ correlationId: cid, caller: "notes", emoji: "" })).toMatchObject({ ok: false });
    expect(await m.adapter.react({ correlationId: cid, caller: "notes", emoji: "👍", callerCurrent: () => false })).toMatchObject({ ok: false });
    m.close();
  });
  it("an older Hub: no line in the prompt, and react says to answer instead", async () => {
    const m = member(["welcome-caps-v1", "room-ask-v1"], false); await m.adapter.settled();
    const cid = m.inputs[0]!.correlationId;
    expect(m.inputs[0]!.text).not.toContain("use react");
    expect(await m.adapter.react({ correlationId: cid, caller: "notes", emoji: "👍" })).toMatchObject({ ok: false, message: expect.stringContaining("report_result") });
    m.close();
    // A link that could send but did not agree room-answer-buttons-v1: still refused, nothing sent.
    const n = member(["welcome-caps-v1", "room-ask-v1"], true); await n.adapter.settled();
    expect(await n.adapter.react({ correlationId: n.inputs[0]!.correlationId, caller: "notes", emoji: "👍" })).toMatchObject({ ok: false });
    expect(n.reacts).toEqual([]);
    n.close();
  });
  it("formatRoomAskPrompt's react line in both languages", () => {
    const ask: RoomAsk = { messageId: randomUUID(), roomId: randomUUID(), exposureId: randomUUID(), roomName: "R", asker: { name: "A" }, text: "t", context: [] };
    expect(formatRoomAskPrompt(ask, "hub-room-x", "zh-TW", { react: true })).toContain('react，message_id="hub-room-x"');
    expect(formatRoomAskPrompt(ask, "hub-room-x", "en")).not.toContain("react with");
  });
});

describe("C. the Fleet manager routes a react on a room question to the Hub", () => {
  async function fleet() {
    const home = mkdtempSync(join(tmpdir(), "agend-test-room-react-"));
    vi.stubEnv("AGEND_HOME", home);
    const fm = new (fleetManagerModule as any).FleetManager(home) as any;
    clearInterval(fm.sessionPruneTimer);
    fm.fleetConfig = { defaults: {}, instances: { dev: { working_directory: home } } };
    const answers: Array<{ result: unknown; error?: string }> = [];
    fm.instanceIpcClients.set("dev", { send: (m: any) => { answers.push({ result: m.result, error: m.error }); return true; } });
    let boot = "boot-1"; fm.getDaemonBootId = () => boot;
    const calls: any[] = [];
    fm.hubReacts = (input: any) => { calls.push({ ...input, current: input.callerCurrent() }); return input.correlationId.endsWith("0") ? null : Promise.resolve({ ok: true, message: "Reacted in the Hub room." }); };
    const react = async (args: Record<string, unknown>, extra: Record<string, unknown> = {}) => { await fm.handleOutboundFromInstance("dev", { tool: "react", args, fleetRequestId: "tool_1_1", ...extra }); return answers.at(-1)!; };
    return { fm, react, calls, setBoot: (b: string) => { boot = b; } };
  }
  const cid = (end = "1") => `hub-room-${randomUUID().slice(0, -1)}${end}`;
  it("routes a direct question to the Hub and fences invalid reactions and retired callers", async () => {
    const f = await fleet(), id = cid().replace("hub-room-", "hub-");
    const args = { message_id: id, emoji: "👍" };
    expect((await f.react(args, { sourceDaemonBootId: "old" })).error).toMatch(/no longer current/);
    expect((await f.react(args)).error).toMatch(/active Hub question/);
    f.fm.hubAnswerTurns.set("dev", cid().replace("hub-room-", "hub-"));
    expect((await f.react(args)).error).toMatch(/active Hub question/);
    f.fm.hubAnswerTurns.set("dev", id);
    expect((await f.react({ ...args, emoji: "not emoji" })).error).toBeTruthy();
    expect(f.calls).toHaveLength(0);
    expect((await f.react(args, { sourceDaemonBootId: "boot-1" })).result).toBe("ok");
    expect(f.calls).toMatchObject([{ correlationId: id, caller: "dev", emoji: "👍", current: true }]);
    f.fm.hubAnswerTurns.set("dev", null);
    expect(f.calls[0].callerCurrent()).toBe(false);
  });
  it("goes to the Hub with the caller and emoji; ok comes back", async () => {
    const f = await fleet(), id = cid();
    expect(await f.react({ message_id: id, emoji: "👍" }, { sourceDaemonBootId: "boot-1" })).toEqual({ result: "ok", error: undefined });
    expect(f.calls).toEqual([{ correlationId: id, caller: "dev", emoji: "👍", callerCurrent: expect.any(Function), current: true }]);
  });
  it("not this agent's question: refused with words; a retired daemon generation: refused, never sent", async () => {
    const f = await fleet();
    expect((await f.react({ message_id: cid("0"), emoji: "👍" })).error).toBe("That message_id is not a Hub room question you were asked.");
    const before = f.calls.length;
    expect((await f.react({ message_id: cid(), emoji: "👍" }, { sourceDaemonBootId: "boot-0" })).error).toMatch(/no longer current/);
    expect(f.calls).toHaveLength(before);
  });
  it("any other message id is not taken here (a web id still goes to the web chat)", async () => {
    const f = await fleet();
    await f.react({ message_id: "web-nope", emoji: "👍" });
    expect(f.calls).toHaveLength(0);
  });
});
