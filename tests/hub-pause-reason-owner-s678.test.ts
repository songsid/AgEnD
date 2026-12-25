/**
 * M-5466 step 2 (S-678), user decision 12-24: a room's members see only that an agent is paused; why goes to its owner alone.
 * And a question for an agent that can take no Hub question (it runs over ACP, say) ends at once, not after a day.
 * A real Hub over HTTP and its live stream, with the member Fleet's own room-question adapter.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { randomBytes, randomUUID } from "node:crypto";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { HubRoomAskAdapter, migrateRoomAsks, type RoomAskLink, type RoomAskOptions } from "../src/hub/member/room-ask.js";
import { personKeyString } from "../src/hub/identity.js";
import { HUB_ROOM_ANSWER_STATUS_CAPABILITY, HUB_ROOM_CANNOT_ANSWER_CAPABILITY } from "../src/hub/room-answer-status-model.js";
import { createRoomStreamAuthority, installRoomStreamTriggers, sqliteRoomStreamVersion } from "../src/hub/http/stream-authority.js";
import { HUB_DIRECTORY_SETTINGS_MIGRATION } from "../src/hub/settings-directory-decision.js";
import { HUB_WEB_ADDRESS_MIGRATION } from "../src/hub/settings-web-address-decision.js";
import { HUB_MEMBER_ADDRESS_MIGRATION } from "../src/hub/settings-member-address-decision.js";
import type { HubExposure, HubRoomAsk } from "../src/hub/types.js";

let r: Awaited<ReturnType<typeof s3bRig>> | undefined, dbs: Database.Database[] = [], abort: AbortController | undefined;
afterEach(async () => { abort?.abort(); abort = undefined; await r?.close(); r = undefined; for (const db of dbs.splice(0)) db.close(); });

const oldCaps = ["welcome-caps-v1", "room-ask-v1", HUB_ROOM_ANSWER_STATUS_CAPABILITY], caps = [...oldCaps, HUB_ROOM_CANNOT_ANSWER_CAPABILITY];

/** The Hub administrator's room "Weekly" with Alex, Sam and Olga in it, who may all add agents, and Olga's agent Notes. */
async function world(features = caps, resumable = false) {
  r = await s3bRig({ realAudit: true });
  if (resumable) {   // as a running Hub has it: a stream can be taken up again where it broke off
    for (const migration of [HUB_DIRECTORY_SETTINGS_MIGRATION, HUB_WEB_ADDRESS_MIGRATION, HUB_MEMBER_ADDRESS_MIGRATION]) migration.up(r.db);
    const authority = createRoomStreamAuthority({ dataVersion: sqliteRoomStreamVersion(r.db), now: Date.now, held: () => true, retired: () => {} });
    expect(installRoomStreamTriggers(r.db, authority)).toBe(true); r.httpDeps.roomStreamAuthority = () => authority; await r.restartHttp();
  }
  const hub = r, olga = hub.addPerson("olga", "Olga"), people = [hub.addPerson("alex", "Alex"), hub.addPerson("sam", "Sam"), olga].map(personKeyString);
  const admin = await hub.signIn("admin"), fleetId = randomUUID(), link = hub.link(fleetId, olga, 1, features);
  const notes: HubExposure = { id: randomUUID(), fleetId, owner: olga, displayName: "Notes", revision: 1, state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) };
  await hub.http.receive(hub.frame("exposure.snapshot", { revision: 1, exposures: [notes] }, link) as never, link);
  const made = await hub.call(admin, "POST", "/hub/v1/rooms", { name: "Weekly", people });
  expect(made.status, made.text).toBe(200); const room = made.json.room.id as string;
  for (const { id } of (await hub.call(admin, "GET", `/hub/v1/rooms/${room}`)).json.members.filter((m: any) => m.kind === "person" && m.role !== "manager")) expect((await hub.call(admin, "PATCH", `/hub/v1/rooms/${room}/members/${id}`, { role: "manager" })).status).toBe(200);
  expect((await hub.call(await hub.signIn("olga"), "POST", `/hub/v1/rooms/${room}/members`, { kind: "agent", id: notes.id })).status).toBe(200);
  const state = (s: string, reason?: string, note?: string) => hub.http.receive(hub.frame("agent.state", { exposureId: notes.id, state: s, ...(reason ? { reason } : {}), ...(note ? { note } : {}) }, link) as never, link);
  return { hub, link, notes, room, state };
}
async function stream(login: string, last?: string, cookie?: string) {
  const hub = r!; cookie ??= (await hub.signIn(login)).cookie; abort ??= new AbortController();
  const response = await fetch(hub.base + "/hub/v1/rooms/events?postUnread=1", { headers: { Cookie: cookie, ...(last ? { "Last-Event-ID": last } : {}) }, signal: abort.signal });
  expect(response.status).toBe(200);
  const reader = response.body!.getReader(); let wire = "";
  void (async () => { try { for (;;) { const next = await reader.read(); if (next.done) return; wire += new TextDecoder().decode(next.value); } } catch { /* closed by the test */ } })();
  /** The agent's last state this browser was sent, and everything it was sent. */
  return { cookie, wire: () => wire, last: () => { const all = [...wire.matchAll(/event: presence\.changed\r?\ndata: (.*)/g)]; return all.length ? JSON.parse(all.at(-1)![1]!) : null; },
    id: () => [...wire.matchAll(/^id: (\S+)/gm)].at(-1)?.[1] };
}

describe("why an agent is paused goes to its owner only", () => {
  it("the live stream: the owner's page gets the reason, nobody else's does, the Hub administrator's included", async () => {
    const w = await world(), who = ["olga", "alex", "sam", "admin"], pages = await Promise.all(who.map(login => stream(login)));
    await w.state("idle"); await w.state("paused", "auth");
    await vi.waitFor(() => { for (const p of pages) expect(p.last()).toMatchObject({ memberId: w.notes.id, presence: "paused" }); });
    expect(pages[0]!.last()).toMatchObject({ presenceReason: "auth" });
    for (const p of pages.slice(1)) { expect(p.wire()).not.toContain("presenceReason"); expect(p.wire()).not.toContain('"auth"'); }
    // Working again: the owner's reason goes too.
    await w.state("working");
    await vi.waitFor(() => { for (const p of pages) expect(p.last()).toMatchObject({ presence: "working" }); });
    expect(pages[0]!.last()).not.toHaveProperty("presenceReason");
  });
  it("a page that comes back after a gap is told the same way", async () => {
    const w = await world(caps, true); await w.state("idle");
    const first = await Promise.all(["olga", "alex"].map(login => stream(login)));
    await w.state("working"); await vi.waitFor(() => { for (const p of first) expect(p.last()).toMatchObject({ presence: "working" }); });
    await vi.waitFor(() => { for (const p of first) expect(p.id()).toBeTruthy(); }); const ids = first.map(p => p.id());
    abort!.abort(); abort = undefined;
    await w.state("paused", "quota");
    const [olga, alex] = await Promise.all([stream("olga", ids[0], first[0]!.cookie), stream("alex", ids[1], first[1]!.cookie)]);
    await vi.waitFor(() => { expect(olga!.last()).toMatchObject({ presence: "paused", presenceReason: "quota" }); expect(alex!.last()).toMatchObject({ presence: "paused" }); });
    expect(alex!.wire()).not.toContain("quota"); for (const p of [olga, alex]) expect(p!.wire()).toContain('{"complete":true}');
  });
  it("the room itself: read by each person", async () => {
    const w = await world(); await w.state("paused", "auth");
    for (const login of ["olga", "alex", "sam", "admin"]) {
      const answer = await w.hub.call(await w.hub.signIn(login), "GET", `/hub/v1/rooms/${w.room}`), agent = answer.json.members.find((m: any) => m.id === w.notes.id);
      expect(agent.presence).toBe("paused"); expect(agent.presenceReason).toBe(login === "olga" ? "auth" : undefined);
      if (login !== "olga") expect(answer.text).not.toContain("presenceReason");
    }
  });
  it("“needs an AgEnD update” is no pause: everyone is told, so they know to see its owner", async () => {
    const w = await world([]);
    for (const login of ["olga", "alex"]) {
      const agent = (await w.hub.call(await w.hub.signIn(login), "GET", `/hub/v1/rooms/${w.room}`)).json.members.find((m: any) => m.id === w.notes.id);
      expect(agent).toMatchObject({ presence: "offline", presenceReason: "update" });
    }
  });
  it("the member list a Fleet reads: with the reason only for the agent's owner", async () => {
    const w = await world([...caps, "room-post-v1"]), alex = w.hub.people.get("alex")!.key, link = w.hub.link(randomUUID(), alex, 1, [...caps, "room-post-v1"]);
    const desk: HubExposure = { ...w.notes, id: randomUUID(), fleetId: link.fleetId, owner: alex, displayName: "Desk" };
    await w.hub.http.receive(w.hub.frame("exposure.snapshot", { revision: 1, exposures: [desk] }, link) as never, link);
    expect((await w.hub.call(await w.hub.signIn("alex"), "POST", `/hub/v1/rooms/${w.room}/members`, { kind: "agent", id: desk.id })).status).toBe(200);
    await w.state("paused", "auth");
    const list = async (exposureId: string, by: typeof link) => (((await w.hub.http.receive(w.hub.frame("room.members", { exposureId, room: w.room }, by) as never, by)) as any).payload.members as any[]).find(m => m.id === w.notes.id);
    expect(await list(w.notes.id, w.link)).toMatchObject({ presence: "paused", presenceReason: "auth" });
    expect(await list(desk.id, link)).toMatchObject({ presence: "paused" }); expect(await list(desk.id, link)).not.toHaveProperty("presenceReason");
  });
});

/** Olga's Fleet: its own adapter on the link, for an agent that can take no Hub question while `cannot` is true. */
async function fleet(features = caps, cannot = true) {
  const w = await world(features), db = new Database(":memory:"); dbs.push(db); migrateRoomAsks(db);
  const generation = randomUUID(), sent: any[] = [], inputs: any[] = [], ended: string[] = [], s = { cannot, policy: false };
  let adapter!: HubRoomAskAdapter;
  const memberLink = { current: () => w.link.alive, features: new Set(features), sendAnswer: async (payload: any) => {
    sent.push(payload); await w.hub.http.receive(w.hub.frame("room.answer", payload, w.link) as never, w.link);
    adapter.acknowledge({ messageId: payload.messageId, answerId: payload.answerId }, memberLink);
  } } as unknown as RoomAskLink;
  const options: RoomAskOptions = { db, bindingKey: "s678", encryptionKey: randomBytes(32), current: () => true, generation: () => generation, agentRunning: () => true,
    localExposure: id => id === w.notes.id ? { agent: "Notes", consentId: "consent", revision: 1, token: "owned" } : null,
    cannotAnswer: () => s.cannot, sharingPolicyMissing: () => s.policy, endPolicyWait: id => { ended.push(id); },
    deliver: async input => { if (s.cannot || !await input.beforeInput()) return false; inputs.push(input); return true; } };
  adapter = new HubRoomAskAdapter(options); adapter.connected(memberLink);
  const ask = async () => {
    const before = w.hub.sent.length, post = await w.hub.call(await w.hub.signIn("alex"), "POST", `/hub/v1/rooms/${w.room}/messages`, { text: "Status?", mentions: [w.notes.id], idempotencyKey: randomUUID() });
    expect(post.status).toBe(200);
    const frame = () => w.hub.sent.slice(before).find(f => f.frame.type === "room.ask"); await vi.waitFor(() => expect(frame()).toBeTruthy());
    const payload = frame()!.frame.payload as HubRoomAsk; adapter.accept(payload, memberLink); await adapter.settled();
    return { id: post.json.id as string, payload };
  };
  const shown = async (id: string, login = "sam") => {
    const rows = (await w.hub.call(await w.hub.signIn(login), "GET", `/hub/v1/rooms/${w.room}/messages`)).json.messages, answer = rows.find((m: any) => m.answerTo === id);
    return { ask: rows.find((m: any) => m.id === id).ask, stage: answer?.stage, reason: answer?.reasonCode };
  };
  return { ...w, adapter, memberLink, sent, inputs, ended, ask, shown, set: s };
}
const settledRow = { stage: "not-answered", reason: "cannot-answer" };

describe("a question for an agent that can take no Hub question", () => {
  it("ends at once, for everyone in the room, and only once", async () => {
    const f = await fleet(), { id, payload } = await f.ask();
    await vi.waitFor(async () => expect(await f.shown(id)).toMatchObject(settledRow));
    expect(await f.shown(id, "alex")).toMatchObject({ ...settledRow, ask: { total: 1, working: 0, later: 0, reason: "cannot-answer" } });
    expect(f.inputs).toEqual([]); expect(f.sent).toHaveLength(1); expect(f.sent[0]).toMatchObject({ notAnswered: "cannot-answer", text: "" });
    // The Hub sends it again after a reconnect: nothing new, also once the agent could take questions.
    f.adapter.accept(payload, f.memberLink); f.set.cannot = false; f.adapter.accept(payload, f.memberLink); await f.adapter.settled(); await f.adapter.flush();
    expect(f.sent).toHaveLength(1); expect(f.inputs).toEqual([]);
    expect((await f.ask()) && f.inputs).toHaveLength(1);   // a new question then is an ordinary one
  });
  it("never waits for a sharing policy first", async () => {
    const f = await fleet(); f.set.policy = true;
    const { id } = await f.ask(); await vi.waitFor(async () => expect(await f.shown(id)).toMatchObject(settledRow));
    expect(f.inputs).toEqual([]);
  });
  it("one that waits for its owner's policy ends without being sent again (M-5468)", async () => {
    const f = await fleet(caps, false); f.set.policy = true; const { id } = await f.ask(); f.adapter.refuseUnanswerable(); expect(f.sent).toEqual([]);
    f.set.cannot = true; f.adapter.refuseUnanswerable(); await vi.waitFor(async () => expect(await f.shown(id)).toMatchObject(settledRow));
    f.adapter.refuseUnanswerable(); await f.adapter.flush(); expect(f.sent).toHaveLength(1); expect(f.inputs).toEqual([]); expect(f.ended).toHaveLength(1);
  });
  it("one already waiting when the agent is set up that way ends too", async () => {
    const f = await fleet(caps, false); f.set.policy = true;
    const { id, payload } = await f.ask(); expect(f.sent).toEqual([]);
    f.set.cannot = true; f.adapter.accept(payload, f.memberLink); await f.adapter.settled();
    await vi.waitFor(async () => expect(await f.shown(id)).toMatchObject(settledRow)); expect(f.ended).toEqual([payload.messageId]);
  });
  it("an older Hub is told in the words it knows", async () => {
    const f = await fleet(oldCaps), { id } = await f.ask();
    await vi.waitFor(async () => expect(await f.shown(id)).toMatchObject({ stage: "not-answered", reason: "finished-without-answer" }));
    expect(f.sent[0]).toMatchObject({ notAnswered: "finished-without-answer" });
  });
  it("the Hub refuses the new end from a link that never agreed to it", async () => {
    const f = await fleet(oldCaps, false), { id, payload } = await f.ask();
    await expect(f.hub.http.receive(f.hub.frame("room.answer", { messageId: payload.messageId, roomId: f.room, exposureId: f.notes.id, answerId: randomUUID(), text: "", notAnswered: "cannot-answer" }, f.link) as never, f.link)).rejects.toMatchObject({ code: "incompatible" });
    expect(await f.shown(id)).toMatchObject({ stage: "working" });
  });
  it("an agent that can take questions, busy or not, keeps its question", async () => {
    const f = await fleet(caps, false), { id } = await f.ask();
    expect(f.inputs).toHaveLength(1); expect(f.sent).toEqual([]); expect(await f.shown(id)).toMatchObject({ stage: "working" });
  });
});
