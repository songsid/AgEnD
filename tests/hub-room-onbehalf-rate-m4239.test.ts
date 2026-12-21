/**
 * M-4239 (user 12-08): a person's message, posted on their behalf by their agent, @-mentioned five agents and the last
 * one was cut off: "<person> via <agent> is posting too often". Each routed target was spent as one of the agent's five
 * actions a minute. A post on someone's behalf now spends one action (the post); an agent's own post still spends one
 * per target (the loop guard). The room's 30 a minute stays, and bounds each target of a post on someone's behalf (Prism
 * on #4954: the Hub checks only the receipt's form); and such a post takes its turn in the person's M-4217 pace, shared
 * with their browser posts. Actual Hub HTTP/SQLite, inert authenticated Fleet links.
 */
import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { personKeyString } from "../src/hub/identity.js";
import type { HubExposure, HubRoomAsk } from "../src/hub/types.js";

let r: Awaited<ReturnType<typeof s3bRig>> | undefined;
afterEach(async () => { await r?.close(); r = undefined; });
const caps = ["welcome-caps-v1", "room-ask-v1", "room-post-v1"];
/** A room with Notes (the poster) and six more agents, Agent0…Agent5; the owner is the rig's admin. */
async function world(now: () => number) {
  r = await s3bRig({ realAudit: true, now });
  const person = r.addPerson("alex", "Alex"), alex = await r.signIn("alex"), admin = await r.signIn("admin");
  const fleetId = randomUUID(), link = r.link(fleetId, r.admin, 1, caps);
  const exposure = (displayName: string): HubExposure => ({ id: randomUUID(), fleetId, owner: r!.admin, displayName,
    revision: 1, state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) });
  const notes = exposure("Notes"), others = Array.from({ length: 6 }, (_, i) => exposure(`Agent${i}`));
  await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [notes, ...others] }, link) as never, link);
  const room = await r.call(admin, "POST", "/hub/v1/rooms", { name: "Audit", people: [personKeyString(person)] });
  expect(room.status).toBe(200); const id = room.json.room.id as string;
  for (const agent of [notes, ...others]) expect((await r.call(admin, "POST", `/hub/v1/rooms/${id}/members`, { kind: "agent", id: agent.id })).status).toBe(200);
  const owner = ((await r.call(admin, "GET", `/hub/v1/rooms/${id}`)).json.members as any[]).find((m) => m.kind === "person" && m.role === "manager").name as string;
  const post = async (text: string, receiptId?: string, from: HubExposure = notes) => ((await r!.http.receive(r!.frame("room.post", { exposureId: from.id, room: id, text, idempotencyKey: randomUUID(),
    ...(receiptId ? { onBehalfOf: { receiptId } } : {}) }, link) as never, link)) as any).payload;
  const page = async () => (await r!.call(alex, "GET", `/hub/v1/rooms/${id}/messages`)).json.messages as any[];
  /** The agents asked so far (each test makes one routed post). */
  const asked = () => new Set(r!.sent.filter((s) => s.frame.type === "room.ask").map((s) => (s.frame.payload as HubRoomAsk).exposureId));
  const mentions = async (messageId: string) => (await page()).find((m) => m.id === messageId)?.mentions as string[];
  const actions = () => (r!.db.prepare("SELECT COUNT(*) n FROM hub_room_agent_actions WHERE exposure_id=?").get(notes.id) as { n: number }).n;
  const roomActions = () => (r!.db.prepare("SELECT COUNT(*) n FROM hub_room_agent_actions WHERE room_id=?").get(id) as { n: number }).n;
  const all = others.map((o) => `@${o.displayName}`).join(" ");
  /** The owner, in the browser, @-mentioning one agent. */
  const browser = (text: string, agent: HubExposure) => r!.call(admin, "POST", `/hub/v1/rooms/${id}/messages`, { text, mentions: [agent.id], idempotencyKey: randomUUID() });
  const rateStops = async () => (await page()).filter((m) => m.system?.reason === "rate");
  return { id, notes, others, owner, admin, post, page, asked, mentions, actions, roomActions, all, browser, rateStops };
}

it("a person's post via their agent @-ing six agents reaches all six and spends one action", async () => {
  const now = Date.now(), w = await world(() => now);
  const out = await w.post(`${w.all} please check the audit list`, `hmsg-${randomUUID()}`);
  expect(out.ok).toBe(true);
  expect(new Set(await w.mentions(out.messageId))).toEqual(new Set(w.others.map((o) => o.id)));
  await vi.waitFor(() => expect(w.asked()).toEqual(new Set(w.others.map((o) => o.id))));
  expect((await w.page()).filter((m) => m.system?.reason === "rate")).toHaveLength(0);
  expect(w.actions()).toBe(1);
  expect(w.roomActions(), "the post and each target, in the room's 30").toBe(7);
});

it("an agent's own post still spends one action per target: the fifth action stops it, naming the agent", async () => {
  const now = Date.now(), w = await world(() => now);
  const out = await w.post(`${w.all} loop?`);
  expect(out.ok).toBe(true);
  expect(await w.mentions(out.messageId)).toHaveLength(4);           // the post + four targets = five actions
  await vi.waitFor(() => expect(w.asked().size).toBe(4));
  const stops = (await w.page()).filter((m) => m.system?.reason === "rate");
  expect(stops).toHaveLength(1);
  expect(stops[0].system.name).toBe("Notes");
  expect(w.actions()).toBe(5);
});

it("on someone's behalf, the agent's sixth post in a minute is refused; the notice names the person via the agent", async () => {
  let now = Date.now(); const w = await world(() => now);
  for (let i = 0; i < 5; i++) expect((await w.post(`note ${i}`, `hmsg-${randomUUID()}`)).ok).toBe(true);
  expect(await w.post("sixth", `hmsg-${randomUUID()}`)).toMatchObject({ ok: false, code: "rate-limited", retryAt: now + 60_000 });
  const stops = (await w.page()).filter((m) => m.system?.reason === "rate");
  expect(stops).toHaveLength(1);
  expect(stops[0].system.name).toBe(`${w.owner} via Notes`);
  now += 60_000; expect((await w.post("later", `hmsg-${randomUUID()}`)).ok).toBe(true);
});

it("the room's 30 a minute, spent by other agents' own posts, stops a post on someone's behalf after the thirtieth", async () => {
  const now = Date.now(), w = await world(() => now);
  for (const agent of w.others.slice(0, 5)) for (let i = 0; i < 5; i++) expect((await w.post(`update ${i}`, undefined, agent)).ok).toBe(true);
  expect(w.roomActions()).toBe(25);
  const out = await w.post(`${w.all} for the audit`, `hmsg-${randomUUID()}`);
  expect(out.ok).toBe(true);
  expect(await w.mentions(out.messageId)).toHaveLength(4);           // its post is the 26th; four targets reach 30
  expect(w.roomActions()).toBe(30);
  const stops = await w.rateStops();
  expect(stops).toHaveLength(1);
  expect(stops[0].system.name).toBe(`${w.owner} via Notes`);
  expect(w.actions(), "the agent's own five: the post only").toBe(1);
});

it("the person's pace (M-4217) is one, across the browser and posts on their behalf that reach agents", async () => {
  let now = Date.now(); const w = await world(() => now);
  for (let i = 0; i < 9; i++) expect((await w.browser(`@Agent0 check ${i}`, w.others[0]!)).status).toBe(200);
  const tenth = await w.post("@Agent1 the tenth", `hmsg-${randomUUID()}`);
  expect(await w.mentions(tenth.messageId)).toEqual([w.others[1]!.id]);
  // Paced: the person's message is posted (it is theirs), and the agent it names is not asked; the notice says when.
  const eleventh = await w.post("@Agent2 the eleventh", `hmsg-${randomUUID()}`);
  expect(eleventh.ok).toBe(true);
  expect(await w.mentions(eleventh.messageId)).toEqual([]);
  const stops = await w.rateStops();
  expect(stops).toHaveLength(1);
  expect(stops[0].system.name).toBe(`${w.owner} via Notes`);
  expect((await w.post("no agent in this one", `hmsg-${randomUUID()}`)).ok, "a post that reaches no agent is not paced").toBe(true);
  const browser = await w.browser("@Agent0 and from the page", w.others[0]!);
  expect(browser.status).toBe(429);
  expect(browser.json.code).toBe("agents-paced");
  now += 60_000;
  const later = await w.post("@Agent2 next minute", `hmsg-${randomUUID()}`);
  expect(await w.mentions(later.messageId)).toEqual([w.others[2]!.id]);
});

it("Prism on #4954: a post on someone's behalf that reaches no agent (the room's 30 already spent) costs the person nothing", async () => {
  const now = Date.now(), w = await world(() => now);
  for (const agent of w.others.slice(0, 5)) for (let i = 0; i < 5; i++) expect((await w.post(`update ${i}`, undefined, agent)).ok).toBe(true);
  for (let i = 0; i < 4; i++) expect((await w.post(`own note ${i}`)).ok).toBe(true);
  expect(w.roomActions()).toBe(29);
  const out = await w.post(`${w.all} anyone?`, `hmsg-${randomUUID()}`);      // the post is the 30th: no target can go
  expect(out.ok).toBe(true);
  expect(await w.mentions(out.messageId)).toEqual([]);
  for (let i = 0; i < 10; i++) expect((await w.browser(`@Agent0 check ${i}`, w.others[0]!)).status, `browser post ${i}: the person's ten are all theirs`).toBe(200);
});


it("an agent's own posts are not in the person's pace", async () => {
  const now = Date.now(), w = await world(() => now);
  for (let i = 0; i < 2; i++) expect((await w.post(`@Agent${i} own ${i}`)).ok).toBe(true);   // two posts, two targets: its five
  for (let i = 0; i < 10; i++) expect((await w.browser(`@Agent0 check ${i}`, w.others[0]!)).status).toBe(200);
});

it("on someone's behalf, @all reaches the room's agents, never a personal agent it doesn't name, and follows the @all setting", async () => {
  const now = Date.now(), w = await world(() => now), personal = w.others[5]!;
  const fleetAgents = [w.notes, ...w.others.slice(0, 5)].map((o) => o.id);   // @all on someone's behalf includes the agent that posts it (as before)
  const pid = randomUUID();                                           // the owner's personal agent (their desktop app), in the room
  r!.db.prepare("INSERT INTO hub_personal_agents(id,owner,machine_id,cli,created_at,updated_at) VALUES(?,?,?,'codex',?,?)").run(pid, personKeyString(r!.admin), randomUUID(), now, now);
  r!.db.prepare("UPDATE hub_exposures SET source_kind='personal',fleet_id=NULL,data_view_id=NULL,allowed_tools=NULL,policy_digest=NULL,personal_agent_id=? WHERE id=?").run(pid, personal.id);
  const bare = await w.post("@All agents, please look", `hmsg-${randomUUID()}`);
  expect(bare.ok).toBe(true);
  expect(new Set(await w.mentions(bare.messageId))).toEqual(new Set(["all", ...fleetAgents]));
  await vi.waitFor(() => expect(w.asked()).toEqual(new Set(fleetAgents)));
  expect((await r!.call(w.admin, "PATCH", `/hub/v1/rooms/${w.id}`, { allMention: false })).status).toBe(200);
  // The owner manages this room, so @all stays theirs with the setting off (a member's refusal: M-3118's own test).
  expect((await w.post("@All agents again", `hmsg-${randomUUID()}`)).ok).toBe(true);
});
