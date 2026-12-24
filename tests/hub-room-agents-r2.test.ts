/** R2 production HTTP/SQLite queue with owned inert member links; never starts an agent. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { personKeyString } from "../src/hub/identity.js";
import type { HubExposure, HubRoomAsk } from "../src/hub/types.js";

let r: Awaited<ReturnType<typeof s3bRig>> | undefined;
afterEach(async () => { await r?.close(); r = undefined; });
const caps = ["welcome-caps-v1", "room-ask-v1"];
async function world() {
  let at = Date.now(); r = await s3bRig({ now: () => at, realAudit: true });
  const alex = r.addPerson("alex", "Alex"), a = await r.signIn("alex"), admin = await r.signIn("admin");
  const fleetId = randomUUID(), link = r.link(fleetId, r.admin, 1, caps);
  const e: HubExposure = { id: randomUUID(), fleetId, owner: r.admin, displayName: "Notes", revision: 1, state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) };
  await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [e] }, link) as never, link);
  const made = await r.call(admin, "POST", "/hub/v1/rooms", { name: "Weekly", people: [personKeyString(alex)] });
  expect(made.status).toBe(200); const id = made.json.room.id as string;
  const add = await r.call(admin, "POST", `/hub/v1/rooms/${id}/members`, { kind: "agent", id: e.id });
  expect(add.status).toBe(200);
  return { admin, a, alex, fleetId, link, e, id, advance: (n: number) => { at += n; } };
}
async function send(w: Awaited<ReturnType<typeof world>>, text = "Status?", mentions = [w.e.id]) {
  const result = await r!.call(w.a, "POST", `/hub/v1/rooms/${w.id}/messages`, { text, mentions, idempotencyKey: randomUUID() });
  expect(result.status).toBe(200); return result.json;
}
const asks = () => r!.sent.filter(s => s.frame.type === "room.ask");
const lastAsk = () => asks().at(-1)!.frame.payload as HubRoomAsk;
async function reconnect(w: Awaited<ReturnType<typeof world>>, epoch: number) {
  w.link.alive = false; const link = r!.link(w.fleetId, r!.admin, epoch, caps);
  await r!.http.receive(r!.frame("reconcile", { afterReceiptSequence: 0, messages: [] }, link) as never, link); return link;
}

it("adds only an owner's own published agent directly and projects portable presence", async () => {
  const w = await world(), detail = (await r!.call(w.admin, "GET", `/hub/v1/rooms/${w.id}`)).json;
  expect(detail.members.find((m: any) => m.kind === "agent")).toMatchObject({ id: w.e.id, name: "Notes", owner: { name: "Hub Admin" }, presence: "idle" });
  await r!.http.receive(r!.frame("agent.state", { exposureId: w.e.id, state: "paused", reason: "auth" }, w.link) as never, w.link);
  const held = async (who: typeof w.a) => (await r!.call(who, "GET", `/hub/v1/rooms/${w.id}`)).json.members.find((m: any) => m.id === w.e.id);
  // S-678: why it is paused is for its owner only.
  expect(await held(w.admin)).toMatchObject({ presence: "paused", presenceReason: "auth" }); expect((await held(w.admin)).presenceNote).toBeUndefined();
  expect(await held(w.a)).toMatchObject({ presence: "paused" }); expect(await held(w.a)).not.toHaveProperty("presenceReason");
  const other = await r!.call(w.admin, "POST", `/hub/v1/rooms/${w.id}/members`, { kind: "agent", id: randomUUID() }); expect(other.status).toBe(404);
});

it("projects an owner decision as progress, preserves it across a stale setup clear and then accepts the answer", async () => {
  const w = await world(), parent = await send(w);
  await vi.waitFor(() => expect(asks()).toHaveLength(1));
  const ask = lastAsk();
  const status = (waiting: boolean, reason?: "owner-decision") => r!.http.receive(r!.frame("sharing-policy.wait", {
    scope: "room", messageId: ask.messageId, exposureId: ask.exposureId, waiting, reason,
  }, w.link) as never, w.link);
  const reply = async () => (await r!.call(w.a, "GET", `/hub/v1/rooms/${w.id}/messages`)).json.messages.find((m: any) => m.answerTo === parent.id);
  await status(true);
  await status(true, "owner-decision");
  await status(false);
  expect(await reply()).toMatchObject({ reasonCode: "sharing-owner-decision", text: "" });
  await status(false, "owner-decision");
  expect(await reply()).not.toHaveProperty("reasonCode");
  await r!.http.receive(r!.frame("room.answer", { messageId: ask.messageId, exposureId: ask.exposureId, roomId: w.id,
    answerId: randomUUID(), text: "Final answer" }, w.link) as never, w.link);
  expect(await reply()).toMatchObject({ text: "Final answer" });
});

it("routes @all plus the same explicit agent once and retains exact delivery bytes on reconnect", async () => {
  const w = await world(), post = await send(w, "Status?", ["all", w.e.id]);
  await vi.waitFor(() => expect(asks()).toHaveLength(1));
  expect(post.ask).toEqual({ total: 1, answered: 0, working: 0, later: 1 });
  const input = lastAsk(); expect(input).toMatchObject({ roomId: w.id, exposureId: w.e.id, text: "Status?", asker: { name: "Alex" } });
  expect(input.messageId).not.toBe(post.id);
  await reconnect(w, 2); await vi.waitFor(() => expect(asks()).toHaveLength(2)); expect(lastAsk()).toEqual(input);
});

it("shows a waiting reason only on the reporting Fleet's pending room delivery, then projects its expiry", async () => {
  const w = await world(), parent = await send(w);
  await vi.waitFor(() => expect(asks()).toHaveLength(1));
  const body = {scope: "room", messageId: lastAsk().messageId, exposureId: w.e.id, waiting:true};
  const page = async () => (await r!.call(w.a, "GET", `/hub/v1/rooms/${w.id}/messages`)).json.messages.find((m:any) => m.answerTo === parent.id);
  const frame = (payload: typeof body) => r!.http.receive(r!.frame("sharing-policy.wait", payload, w.link) as never, w.link);
  (w.link.features as Set<string>).add("sharing-policy-wait-v1");
  await frame({...body, exposureId:randomUUID()});
  expect((await page()).reasonCode).toBeUndefined();
  await frame(body);
  expect(await page()).toMatchObject({reasonCode:"sharing-policy-wait"});
  await frame({...body, waiting:false});
  expect((await page()).reasonCode).toBe("sharing-policy-released"); // M-4353: the asker is told the policy is set
  await frame(body);
  w.advance(86_400_001);
  w.a = await r!.signIn("alex");
  await reconnect(w, 2);
  await vi.waitFor(async () => expect(await page()).toMatchObject({stage:"not-answered",reasonCode:"sharing-policy-expired"}));
});

it("M-4353: a released policy wait says so until the answer comes, and can still go to the owner", async () => {
  const w = await world(), parent = await send(w);
  await vi.waitFor(() => expect(asks()).toHaveLength(1));
  const input = lastAsk(), body = {scope: "room", messageId: input.messageId, exposureId: w.e.id, waiting:true};
  const page = async () => (await r!.call(w.a, "GET", `/hub/v1/rooms/${w.id}/messages`)).json.messages.find((m:any) => m.answerTo === parent.id);
  const frame = (payload: Record<string, unknown>) => r!.http.receive(r!.frame("sharing-policy.wait", payload, w.link) as never, w.link);
  (w.link.features as Set<string>).add("sharing-policy-wait-v1");
  await frame(body); await frame({...body, waiting:false});
  expect(await page()).toMatchObject({reasonCode:"sharing-policy-released", stage:"working"});
  await frame({...body, waiting:false}); // a repeat changes nothing
  expect((await page()).reasonCode).toBe("sharing-policy-released");
  await frame({...body, reason:"owner-decision"}); // an "ask me" policy sends it to the owner
  expect((await page()).reasonCode).toBe("sharing-owner-decision");
  await frame({...body, reason:"owner-decision", waiting:false});
  expect((await page()).reasonCode).toBeUndefined(); // the owner's go-ahead shows the plain working state, as before
  await frame(body); await frame({...body, waiting:false});
  const answer = { messageId: input.messageId, roomId: w.id, exposureId: w.e.id, answerId: randomUUID(), text: "Ready" };
  await r!.http.receive(r!.frame("room.answer", answer, w.link) as never, w.link);
  const done = (await r!.call(w.a, "GET", `/hub/v1/rooms/${w.id}/messages`)).json.messages.find((m:any) => m.answerTo === parent.id);
  expect(done).toMatchObject({text:"Ready", stage:"answered"});
  expect(done.reasonCode).toBeUndefined();
});

it("persists one exact answer and ACKs retries without duplicate room posts", async () => {
  const w = await world(), parent = await send(w); await vi.waitFor(() => expect(asks()).toHaveLength(1));
  const queued = (await r!.call(w.admin, "GET", `/hub/v1/rooms/${w.id}/messages`)).json.messages.find((m: any) => m.answerTo === parent.id);
  expect(queued.askedBy).toBe(parent.author.id);
  expect(parent.askedBy).toBeUndefined();
  const input = lastAsk(), answer = { messageId: input.messageId, roomId: w.id, exposureId: w.e.id, answerId: randomUUID(), text: "Ready" };
  const receive = () => r!.http.receive(r!.frame("room.answer", answer, w.link) as never, w.link);
  expect(await receive()).toMatchObject({ type: "room.answer-ack", payload: { messageId: input.messageId, answerId: answer.answerId } });
  expect(await receive()).toMatchObject({ type: "room.answer-ack" });
  const page = (await r!.call(w.a, "GET", `/hub/v1/rooms/${w.id}/messages`)).json.messages;
  expect(page.filter((m: any) => m.text === "Ready")).toHaveLength(1);
  expect(page.find((m: any) => m.text === "Ready")).toMatchObject({ answerTo: parent.id, askedBy: parent.author.id, stage: "answered" });
  // Another device/viewer can identify the asker from an answer-only page, without retaining the question.
  const other = (await r!.call(w.admin, "GET", `/hub/v1/rooms/${w.id}/messages?limit=1`)).json.messages;
  expect(other).toHaveLength(1); expect(other[0]).toMatchObject({ text: "Ready", askedBy: parent.author.id });
  expect(page.find((m: any) => m.id === parent.id).ask).toEqual({ total: 1, answered: 1, working: 0, later: 0 });
  await expect(r!.http.receive(r!.frame("room.answer", { ...answer, text: "Changed" }, w.link) as never, w.link)).rejects.toThrow();
});

it("projects committed message order when an answer moves past a later human message", async () => {
  const w = await world(), stop = new AbortController(), deadline = setTimeout(() => stop.abort(), 3000);
  try {
    const response = await fetch(`${r!.base}/hub/v1/rooms/events`, { headers: { Cookie: w.a.cookie }, signal: stop.signal });
    const reader = response.body!.getReader(), parent = await send(w);
    await vi.waitFor(() => expect(asks()).toHaveLength(1));
    const pending = (await r!.call(w.a, "GET", `/hub/v1/rooms/${w.id}/messages`)).json.messages.find((m: any) => m.answerTo === parent.id);
    const human = await send(w, "Human before answer", []), input = lastAsk(), text = "Answer after human";
    await r!.http.receive(r!.frame("room.answer", { messageId: input.messageId, roomId: w.id, exposureId: w.e.id, answerId: randomUUID(), text }, w.link) as never, w.link);
    let events = "";
    while (!events.includes(text) || !events.slice(events.indexOf(text)).includes("\n\n")) { const chunk = await reader.read(); if (chunk.done) throw Error("stream ended"); events += new TextDecoder().decode(chunk.value); }
    const live = events.split("\n\n").flatMap(block => block.split("\n").filter(line => line.startsWith("data: ")).map(line => JSON.parse(line.slice(6))))
      .find(event => event.message?.text === text).message;
    const history = (await r!.call(w.a, "GET", `/hub/v1/rooms/${w.id}/messages`)).json.messages;
    const answer = history.find((m: any) => m.text === text);
    expect.soft(parent.sequence).toEqual(expect.any(Number));
    expect.soft(pending.sequence).toBeGreaterThan(parent.sequence);
    expect.soft(human.sequence).toBeGreaterThan(pending.sequence);
    expect.soft(answer.sequence).toBeGreaterThan(human.sequence);
    expect.soft(live).toMatchObject({ id: pending.id, sequence: answer.sequence, stage: "answered" });
    expect(history.filter((m: any) => [parent.id, human.id, answer.id].includes(m.id)).map((m: any) => m.id)).toEqual([parent.id, human.id, answer.id]);
  } finally { clearTimeout(deadline); stop.abort(); }
});

it("attributes answers to their recorded owner in history and live events after an exposure changes owner", async () => {
  const w = await world(), stop = new AbortController(), deadline = setTimeout(() => stop.abort(), 3000);
  try {
    const response = await fetch(`${r!.base}/hub/v1/rooms/events`, { headers: { Cookie: w.a.cookie }, signal: stop.signal });
    const reader = response.body!.getReader(), parent = await send(w);
    await vi.waitFor(() => expect(asks()).toHaveLength(1));
    const input = lastAsk(), text = "Recorded owner answer";
    await r!.http.receive(r!.frame("room.answer", { messageId: input.messageId, roomId: w.id, exposureId: w.e.id, answerId: randomUUID(), text }, w.link) as never, w.link);
    let events = "";
    while (!events.includes(text) || !events.slice(events.indexOf(text)).includes("\n\n")) { const chunk = await reader.read(); if (chunk.done) throw Error("stream ended"); events += new TextDecoder().decode(chunk.value); }
    const live = events.split("\n\n").flatMap(block => block.split("\n").filter(line => line.startsWith("data: ")).map(line => JSON.parse(line.slice(6))))
      .find(event => event.message?.text === text).message;
    const expected = { answerTo: parent.id, askedBy: parent.author.id, author: { kind: "agent", name: "Notes", owner: { name: "Hub Admin" } } };
    expect.soft(live).toMatchObject(expected);
    const history = () => r!.call(w.a, "GET", `/hub/v1/rooms/${w.id}/messages`);
    expect.soft((await history()).json.messages.find((m: any) => m.text === text)).toMatchObject(expected);
    r!.db.prepare("UPDATE hub_exposures SET owner=? WHERE id=?").run(personKeyString(w.alex), w.e.id);
    await r!.restartHttp();
    expect((await history()).json.messages.find((m: any) => m.text === text)).toMatchObject(expected);
  } finally { clearTimeout(deadline); stop.abort(); }
});

it("retries a transiently refused ask on the same live link only when due, retaining one exact answer", async () => {
  const w = await world(); await send(w); await vi.waitFor(() => expect(asks()).toHaveLength(1));
  // The Fleet refused local admission without disconnecting or acknowledging the input.
  const input = lastAsk(), wake = () => r!.http.receive(r!.frame("agent.state", { exposureId: w.e.id, state: "idle" }, w.link) as never, w.link);
  w.advance(29_999); await wake();
  await new Promise(resolve => setTimeout(resolve, 20)); expect(asks()).toHaveLength(1);
  w.advance(1); await wake(); await vi.waitFor(() => expect(asks()).toHaveLength(2));
  expect(lastAsk()).toEqual(input); expect(asks()[1]!.frame.linkEpoch).toBe(w.link.linkEpoch);
  await wake(); await new Promise(resolve => setTimeout(resolve, 20)); expect(asks()).toHaveLength(2);
  const answer = { messageId: input.messageId, roomId: w.id, exposureId: w.e.id, answerId: randomUUID(), text: "Recovered once" };
  for (let n = 0; n < 2; n++) expect(await r!.http.receive(r!.frame("room.answer", answer, w.link) as never, w.link)).toMatchObject({ type: "room.answer-ack" });
  w.advance(30_000); await wake(); await new Promise(resolve => setTimeout(resolve, 20)); expect(asks()).toHaveLength(2);
  const page = (await r!.call(w.a, "GET", `/hub/v1/rooms/${w.id}/messages`)).json.messages;
  expect(page.filter((m: any) => m.text === answer.text)).toHaveLength(1);
});

it("retries from the live-link timer without another state event, then stops after consent removal", async () => {
  const w = await world(); await send(w); await vi.waitFor(() => expect(asks()).toHaveLength(1));
  const input = lastAsk(), page = (await r!.call(w.a, "GET", `/hub/v1/rooms/${w.id}/messages`)).json.messages;
  const { HubCore } = await import("../src/hub/http/core.js"), { HubRoomAgents } = await import("../src/hub/rooms/agents.js");
  const agent = new HubRoomAgents(new HubCore(r!.httpDeps, r!.sql), () => {}, post => page.find((m: any) => m.id === post.id));
  agent.noteLink(w.link); vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    agent.wake(); w.advance(30_000); await vi.advanceTimersByTimeAsync(30_000);
    expect(asks()).toHaveLength(2); expect(lastAsk()).toEqual(input);
    r!.db.prepare("DELETE FROM hub_room_members WHERE room_id=? AND kind='agent'").run(w.id);
    w.advance(30_000); await vi.advanceTimersByTimeAsync(30_000);
    expect(asks()).toHaveLength(2);
  } finally { await agent.close(); vi.useRealTimers(); }
});

it("keeps paused membership and queues until Resume, but removal retires queued consent", async () => {
  const w = await world(); r!.db.prepare("UPDATE hub_exposures SET sharing_paused=1,sharing_epoch=1 WHERE id=?").run(w.e.id);
  await send(w); await new Promise(resolve => setTimeout(resolve, 30)); expect(asks()).toHaveLength(0);
  r!.db.prepare("UPDATE hub_exposures SET sharing_paused=0,sharing_epoch=2 WHERE id=?").run(w.e.id);
  await reconnect(w, 2); await vi.waitFor(() => expect(asks()).toHaveLength(1));
  r!.setTransport(false); await send(w, "Second");
  expect((await r!.call(w.admin, "DELETE", `/hub/v1/rooms/${w.id}/members/${w.e.id}`)).status).toBe(200);
  r!.setTransport(true); await reconnect(w, 3); await new Promise(resolve => setTimeout(resolve, 30)); expect(asks()).toHaveLength(1);
  expect((await r!.call(w.a, "GET", `/hub/v1/rooms/${w.id}/messages`)).json.messages.some((m: any) => m.stage === "not-answered")).toBe(true);
});

it("expires an offline ask at 24 hours without delivery", async () => {
  const w = await world(); r!.setTransport(false); await send(w); w.advance(24 * 60 * 60_000);
  r!.setTransport(true); await reconnect(w, 2); await new Promise(resolve => setTimeout(resolve, 30)); expect(asks()).toHaveLength(0);
  const fresh = await r!.signIn("alex");
  expect((await r!.call(fresh, "GET", `/hub/v1/rooms/${w.id}/messages`)).json.messages.some((m: any) => m.stage === "not-answered")).toBe(true);
});

it("keeps the latest 30 context rows plus one older replied-to anchor, oldest first", async () => {
  const w = await world(), anchor = await send(w, "Anchor", []);
  for (let n = 0; n < 31; n++) await send(w, `Line ${n}`, []);
  const result = await r!.call(w.a, "POST", `/hub/v1/rooms/${w.id}/messages`, { text: "Reply", mentions: [w.e.id], replyTo: anchor.id, idempotencyKey: randomUUID() });
  expect(result.status).toBe(200); await vi.waitFor(() => expect(asks()).toHaveLength(1));
  expect(lastAsk().context).toHaveLength(31); expect(lastAsk().context[0]).toMatchObject({ text: "Anchor", repliedTo: true });
  expect(lastAsk().context.at(-1)?.text).toBe("Line 30");
});

it("counts a late agent answer as unread even for its owner after reading the pending question", async () => {
  const w = await world(), parent = await send(w); await vi.waitFor(() => expect(asks()).toHaveLength(1));
  await r!.call(w.admin, "POST", `/hub/v1/rooms/${w.id}/read`, { upTo: parent.id });
  const input = lastAsk(); await r!.http.receive(r!.frame("room.answer", { messageId: input.messageId, roomId: w.id, exposureId: w.e.id, answerId: randomUUID(), text: "Late" }, w.link) as never, w.link);
  expect((await r!.call(w.admin, "GET", "/hub/v1/rooms?v=2")).json.rooms[0].unread).toBe(1);
});

it("M-3260: an answer moves past a read of its waiting row; read by its own id, the room is read", async () => {
  const w = await world(); await send(w); await vi.waitFor(() => expect(asks()).toHaveLength(1));
  const messages = async () => (await r!.call(w.admin, "GET", `/hub/v1/rooms/${w.id}/messages`)).json.messages as any[];
  const waiting = (await messages()).at(-1);
  expect(waiting.stage).not.toBe("answered");
  await r!.call(w.admin, "POST", `/hub/v1/rooms/${w.id}/read`, { upTo: waiting.id });    // the open room, before the answer
  const input = lastAsk(); await r!.http.receive(r!.frame("room.answer", { messageId: input.messageId, roomId: w.id, exposureId: w.e.id, answerId: randomUUID(), text: "Late" }, w.link) as never, w.link);
  const answered = (await messages()).at(-1);
  expect([answered.id, answered.stage, answered.sequence > waiting.sequence]).toEqual([waiting.id, "answered", true]);
  expect((await r!.call(w.admin, "GET", "/hub/v1/rooms?v=2")).json.rooms[0].unread).toBe(1);
  await r!.call(w.admin, "POST", `/hub/v1/rooms/${w.id}/read`, { upTo: answered.id });   // what the open room now sends
  expect((await r!.call(w.admin, "GET", "/hub/v1/rooms?v=2")).json.rooms[0].unread).toBe(0);
});

it("keeps a person's @ reminder separate from agent routing", async () => {
  const w = await world(), detail = (await r!.call(w.admin, "GET", `/hub/v1/rooms/${w.id}`)).json;
  // M-3298 (#4132 review F1): the Hub reads who a person's @ reminds from the text; a person id the page sends is not trusted.
  const me = detail.me.id; await send(w, "@Hub Admin for you", [me]);
  expect(asks()).toHaveLength(0);
  expect((await r!.call(w.admin, "GET", "/hub/v1/rooms?v=2")).json.rooms[0]).toMatchObject({ unread: 1, mentioned: true });
});

it("makes an already-dispatched answer terminal without disclosure after consent is removed", async () => {
  const w = await world(); await send(w); await vi.waitFor(() => expect(asks()).toHaveLength(1));
  const input = lastAsk(); await r!.call(w.admin, "DELETE", `/hub/v1/rooms/${w.id}/members/${w.e.id}`);
  const answer = { messageId: input.messageId, roomId: w.id, exposureId: w.e.id, answerId: randomUUID(), text: "Retired answer" };
  expect(await r!.http.receive(r!.frame("room.answer", answer, w.link) as never, w.link)).toMatchObject({ type: "room.answer-ack" });
  expect((await r!.call(w.a, "GET", `/hub/v1/rooms/${w.id}/messages`)).text).not.toContain(answer.text);
});

it("persists dispatch intent before a fast member answer arrives during socket send", async () => {
  const w = await world(), original = r!.httpDeps.transport;
  r!.httpDeps.transport = () => ({ ...original()!, send: async (fleetId, frame) => {
    await original()!.send(fleetId, frame);
    if (frame.type === "room.ask") await r!.http.receive(r!.frame("room.answer", { messageId: frame.payload.messageId, roomId: w.id, exposureId: w.e.id, answerId: randomUUID(), text: "Fast" }, w.link) as never, w.link);
  } });
  await send(w);
  await vi.waitFor(() => expect((r!.db.prepare("SELECT state FROM hub_room_deliveries").get() as any).state).toBe("answered"));
  expect((await r!.call(w.a, "GET", `/hub/v1/rooms/${w.id}/messages`)).text).toContain("Fast");
});

it("keeps message idempotency and required-audit rollback across its per-agent queue", async () => {
  const w = await world(); r!.setTransport(false);
  const input = { text: "Once", mentions: [w.e.id], idempotencyKey: randomUUID() };
  const post = await r!.call(w.a, "POST", `/hub/v1/rooms/${w.id}/messages`, input);
  expect((await r!.call(w.a, "POST", `/hub/v1/rooms/${w.id}/messages`, input)).json.id).toBe(post.json.id);
  expect(r!.db.prepare("SELECT COUNT(*) n FROM hub_room_deliveries").get()).toEqual({ n: 1 });
  expect(JSON.stringify(r!.db.prepare("SELECT * FROM hub_room_deliveries").all())).not.toContain(input.text);
  r!.setAuditFails(true, "room.message");
  expect((await r!.call(w.a, "POST", `/hub/v1/rooms/${w.id}/messages`, { ...input, text: "Rollback", idempotencyKey: randomUUID() })).status).toBe(500);
  expect(r!.db.prepare("SELECT COUNT(*) n FROM hub_room_deliveries").get()).toEqual({ n: 1 });
});

it("does not revive a queued ask when its asker leaves and rejoins", async () => {
  const w = await world(); r!.setTransport(false); await send(w);
  const detail = (await r!.call(w.a, "GET", `/hub/v1/rooms/${w.id}`)).json;
  await r!.call(w.admin, "DELETE", `/hub/v1/rooms/${w.id}/members/${detail.me.id}`);
  await r!.call(w.admin, "POST", `/hub/v1/rooms/${w.id}/members`, { kind: "person", id: personKeyString(w.alex) });
  r!.setTransport(true); await reconnect(w, 2);
  await vi.waitFor(() => expect(r!.db.prepare("SELECT state FROM hub_room_deliveries").get()).toEqual({ state: "retired" }));
  expect(asks()).toHaveLength(0);
});

it("keeps a paused answer retained until a fresh resumed publication allows disclosure", async () => {
  const w = await world(); await send(w); await vi.waitFor(() => expect(asks()).toHaveLength(1));
  const input = lastAsk(), answer = { messageId: input.messageId, roomId: w.id, exposureId: w.e.id, answerId: randomUUID(), text: "After resume" };
  r!.db.prepare("UPDATE hub_exposures SET sharing_paused=1,sharing_epoch=1 WHERE id=?").run(w.e.id);
  expect(await r!.http.receive(r!.frame("room.answer", answer, w.link) as never, w.link)).toBeUndefined(); // held, no ACK and no broken link
  expect(r!.db.prepare("SELECT answer_id FROM hub_room_deliveries").get()).toEqual({ answer_id: null });
  r!.db.prepare("UPDATE hub_exposures SET sharing_paused=0,sharing_epoch=2 WHERE id=?").run(w.e.id);
  expect(await r!.http.receive(r!.frame("room.answer", answer, w.link) as never, w.link)).toMatchObject({ type: "room.answer-ack" });
});

it("refuses adding another owner's agent without the invitation seam", async () => {
  const w = await world(), other = r!.addPerson("owner", "Other owner"), link = r!.link(randomUUID(), other, 1, caps);
  const e = { ...w.e, id: randomUUID(), fleetId: link.fleetId, owner: other };
  await r!.http.receive(r!.frame("exposure.snapshot", { revision: 1, exposures: [e] }, link) as never, link);
  expect((await r!.call(w.admin, "POST", `/hub/v1/rooms/${w.id}/members`, { kind: "agent", id: e.id })).status).toBe(403);
  expect((await r!.call(w.admin, "GET", `/hub/v1/rooms/${w.id}`)).json.members.filter((m: any) => m.kind === "agent")).toHaveLength(1);
});

it("keeps offline retained work off the one-second query path", async () => {
  const w = await world(); r!.setTransport(false);
  // M-4217: a person's agent messages go at 10 a minute, so the 120 are spread over the rig's clock.
  for (let n = 0; n < 120; n++) { w.advance(12_001); await send(w, `Offline ${n}`); }
  const { HubCore } = await import("../src/hub/http/core.js"), { HubRoomAgents } = await import("../src/hub/rooms/agents.js");
  const core = new HubCore(r!.httpDeps, r!.sql), agent = new HubRoomAgents(core, () => {}, () => { throw new Error("no changed post"); });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); const prepare = vi.spyOn(r!.db, "prepare");
  try {
    agent.wake(); await vi.advanceTimersByTimeAsync(60_000);
    expect(prepare.mock.calls.length).toBeLessThan(20); // constant queries, independent of120 retained rows
  } finally { prepare.mockRestore(); await agent.close(); vi.useRealTimers(); }
});

it("keeps a late answer and its unread badge behind the original question's join floor", async () => {
  const w = await world(); await send(w); await vi.waitFor(() => expect(asks()).toHaveLength(1));
  const cara = r!.addPerson("cara", "Cara"), c = await r!.signIn("cara");
  await r!.call(w.admin, "POST", `/hub/v1/rooms/${w.id}/members`, { kind: "person", id: personKeyString(cara) });
  const stop = new AbortController(), deadline = setTimeout(() => stop.abort(), 5000);
  try {
    const response = await fetch(`${r!.base}/hub/v1/rooms/events`, { headers: { Cookie: c.cookie }, signal: stop.signal }), reader = response.body!.getReader();
    const input = lastAsk(); await r!.http.receive(r!.frame("room.answer", { messageId: input.messageId, roomId: w.id, exposureId: w.e.id, answerId: randomUUID(), text: "Earlier question answer" }, w.link) as never, w.link);
    await r!.call(c, "POST", `/hub/v1/rooms/${w.id}/messages`, { text: "After joining marker", mentions: [], idempotencyKey: randomUUID() });
    let events = "";
    while (!events.includes("After joining marker")) { const chunk = await reader.read(); if (chunk.done) throw new Error("stream closed"); events += new TextDecoder().decode(chunk.value); }
    expect(events).not.toContain("Earlier question answer");
  } finally { clearTimeout(deadline); stop.abort(); }
  expect((await r!.call(c, "GET", `/hub/v1/rooms/${w.id}/messages`)).text).not.toContain("Earlier question answer");
  expect((await r!.call(c, "GET", "/hub/v1/rooms?v=2")).json.rooms[0].unread).toBe(0);
  expect((await r!.call(w.a, "GET", `/hub/v1/rooms/${w.id}/messages`)).text).toContain("Earlier question answer");
});

describe("M-5127: re-sends back off and record no repeated allowed checks", () => {
  const wakeOf = (w: Awaited<ReturnType<typeof world>>) => () => r!.http.receive(r!.frame("agent.state", { exposureId: w.e.id, state: "idle" }, w.link) as never, w.link);

  it("a sent, unanswered question is sent again at 30 s, 60 s, 2 min, 4 min, 8 min — not every 30 s", async () => {
    const w = await world(); await send(w); await vi.waitFor(() => expect(asks()).toHaveLength(1));
    const wake = wakeOf(w), at: number[] = [];
    for (let t = 10; t <= 500; t += 10) {
      w.advance(10_000); const before = asks().length; await wake();
      await new Promise(resolve => setTimeout(resolve, 5));
      if (asks().length > before) at.push(t);
    }
    expect(at).toEqual([30, 60, 120, 240, 480]);
  });

  it("an unchanged re-send pushes no tab update; a rejected one puts the reply back to queued and pushes it (Prism #5753)", async () => {
    const { HubRoomAgents } = await import("../src/hub/rooms/agents.js");
    const update = vi.spyOn(HubRoomAgents.prototype as any, "update");
    try {
      const w = await world(); await send(w); await vi.waitFor(() => expect(asks()).toHaveLength(1));
      const reply = () => (r!.db.prepare("SELECT stage FROM hub_room_posts WHERE answer_to IS NOT NULL").get() as { stage: string }).stage;
      expect(reply()).toBe("working");
      update.mockClear();
      w.advance(30_000); await wakeOf(w)(); await vi.waitFor(() => expect(asks()).toHaveLength(2));   // unchanged re-send
      await new Promise(res => setTimeout(res, 20));
      expect(update).not.toHaveBeenCalled();
      r!.setSendFails(true);
      w.advance(30_000); await wakeOf(w)();                                                          // rejected re-send
      await vi.waitFor(() => expect(r!.db.prepare("SELECT state FROM hub_room_deliveries").get()).toEqual({ state: "queued" }));
      expect(reply()).toBe("queued");
      await vi.waitFor(() => expect(update).toHaveBeenCalled());
    } finally { r?.setSendFails(false); update.mockRestore(); }
  });

  it("the first send is checked as before; a re-send is checked as a repeat read (listingRead: no routine allowed rows)", async () => {
    // What listingRead leaves out, and keeps (denials, holds, a changed resource), is proved in hub-group-message-boundaries.
    const { HubCore } = await import("../src/hub/http/core.js");
    const real = HubCore.prototype.groupExposure, seen: boolean[] = [];
    const spy = vi.spyOn(HubCore.prototype, "groupExposure").mockImplementation(function (this: any, ...args: any[]) {
      seen.push(args[2]?.listingRead === true);
      return real.apply(this, args as never);
    });
    try {
      const w = await world(); await send(w); await vi.waitFor(() => expect(asks()).toHaveLength(1));
      const first = seen.splice(0);
      expect(first.length).toBeGreaterThan(0); expect(first.every(x => x === false)).toBe(true);
      w.advance(30_000); await wakeOf(w)(); await vi.waitFor(() => expect(asks()).toHaveLength(2));
      expect(seen.length).toBeGreaterThan(0); expect(seen.every(x => x === true)).toBe(true);
    } finally { spy.mockRestore(); }
  });
});
