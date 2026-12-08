/**
 * M-4239 (user 12-08): a person's message, posted on their behalf by their agent, @-mentioned five agents and the last
 * one was cut off: "<person> via <agent> is posting too often". Each routed target was spent as one of the agent's five
 * actions a minute. A post on someone's behalf now spends one action (the post); an agent's own post still spends one
 * per target (the loop guard). The room's 30 a minute stays. Actual Hub HTTP/SQLite, inert authenticated Fleet links.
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
  const post = async (text: string, receiptId?: string) => ((await r!.http.receive(r!.frame("room.post", { exposureId: notes.id, room: id, text, idempotencyKey: randomUUID(),
    ...(receiptId ? { onBehalfOf: { receiptId } } : {}) }, link) as never, link)) as any).payload;
  const page = async () => (await r!.call(alex, "GET", `/hub/v1/rooms/${id}/messages`)).json.messages as any[];
  /** The agents asked so far (each test makes one routed post). */
  const asked = () => new Set(r!.sent.filter((s) => s.frame.type === "room.ask").map((s) => (s.frame.payload as HubRoomAsk).exposureId));
  const mentions = async (messageId: string) => (await page()).find((m) => m.id === messageId)?.mentions as string[];
  const actions = () => (r!.db.prepare("SELECT COUNT(*) n FROM hub_room_agent_actions WHERE exposure_id=?").get(notes.id) as { n: number }).n;
  const all = others.map((o) => `@${o.displayName}`).join(" ");
  return { id, notes, others, owner, post, page, asked, mentions, actions, all };
}

it("a person's post via their agent @-ing six agents reaches all six and spends one action", async () => {
  const now = Date.now(), w = await world(() => now);
  const out = await w.post(`${w.all} please check the audit list`, `hmsg-${randomUUID()}`);
  expect(out.ok).toBe(true);
  expect(new Set(await w.mentions(out.messageId))).toEqual(new Set(w.others.map((o) => o.id)));
  await vi.waitFor(() => expect(w.asked()).toEqual(new Set(w.others.map((o) => o.id))));
  expect((await w.page()).filter((m) => m.system?.reason === "rate")).toHaveLength(0);
  expect(w.actions()).toBe(1);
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

it("on someone's behalf, the sixth post in a minute is refused; the notice names the person via the agent", async () => {
  let now = Date.now(); const w = await world(() => now);
  for (let i = 0; i < 5; i++) expect((await w.post(`${w.all} round ${i}`, `hmsg-${randomUUID()}`)).ok).toBe(true);
  expect(await w.post("sixth", `hmsg-${randomUUID()}`)).toMatchObject({ ok: false, code: "rate-limited", retryAt: now + 60_000 });
  const stops = (await w.page()).filter((m) => m.system?.reason === "rate");
  expect(stops).toHaveLength(1);
  expect(stops[0].system.name).toBe(`${w.owner} via Notes`);
  now += 60_000; expect((await w.post("later", `hmsg-${randomUUID()}`)).ok).toBe(true);
});

it("posts on someone's behalf still count toward the room's 30 a minute, one each", async () => {
  const now = Date.now(), w = await world(() => now);
  for (let i = 0; i < 5; i++) expect((await w.post(`${w.all} round ${i}`, `hmsg-${randomUUID()}`)).ok).toBe(true);
  expect((r!.db.prepare("SELECT COUNT(*) n FROM hub_room_agent_actions WHERE room_id=?").get(w.id) as { n: number }).n).toBe(5);
});
