/**
 * M-4395 (PR-B): personal pins in an agent's one-to-one chat (a direct room), on the real Hub (HTTP + SQLite, the S3b rig).
 * The asker's own, as M-3340's are in a group room: only the asker reads or changes them (the owner and anyone else: 404,
 * as the group routes hide rooms); each shown as the room shows it now; at most 50; a pin goes with its question or post.
 */
import { afterEach, expect, it, vi } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { ROOM_PINS_MAX } from "../src/hub/rooms/service.js";
import { HubRoomsService } from "../src/hub/rooms.js";
import type { IncomingMessage } from "node:http";
import { HubCore } from "../src/hub/http/core.js";
import { HubSessions } from "../src/hub/sessions.js";
import { HubPolicyService } from "../src/hub/policy.js";
import type { HubExposure } from "../src/hub/types.js";

type Rig = Awaited<ReturnType<typeof s3bRig>>;
let r: Rig | null = null;
afterEach(async () => { await r?.close(); r = null; });
const digest = (text: string) => createHash("sha256").update(text).digest("hex");

async function world({ realAudit = true } = {}) {
  r = await s3bRig({ realAudit });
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
  const begin = (messageId: string) => r!.http.receive(r!.frame("authorize.request", { messageId, operationId: randomUUID(), exposureRevision: 1, phase: "begin" }, link) as never, link);
  return { o, a, b, room, ask, answer, begin };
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
  // 50 live pins (each question answered, so the Hub's open-question limit never stands in the way): the 51st is refused.
  await w.answer(q, "answered");
  for (let i = 0; i < ROOM_PINS_MAX; i++) {
    const id = await w.ask(`question ${i}`);
    await w.answer(id, `answer ${i}`);
    expect((await pin(w.a, w.room, id)).status).toBe(200);
  }
  const full = await pin(w.a, w.room, q);
  expect([full.status, full.json.code]).toEqual([409, "pins-full"]);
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

it("#5153 review: an answer's id as a browser sends it (`%3Aanswer`): Pin and Unpin both work", async () => {
  const w = await world();
  const q = await w.ask("encoded?");
  await w.answer(q, "yes");
  const put = await r!.call(w.a, "PUT", `/hub/v1/rooms/${w.room}/pins/${encodeURIComponent(`${q}:answer`)}`);
  expect([put.status, ids(put)]).toEqual([200, [`${q}:answer`]]);
  const del = await r!.call(w.a, "DELETE", `/hub/v1/rooms/${w.room}/pins/${encodeURIComponent(`${q}:answer`)}`);
  expect([del.status, ids(del)]).toEqual([200, []]);
  expect((await r!.call(w.a, "PUT", `/hub/v1/rooms/${w.room}/pins/${q}%3Aquestion`)).status).toBe(400);
  expect((await r!.call(w.a, "PUT", `/hub/v1/rooms/${w.room}/pins/${q}%E0%A4%A`)).status).toBe(400);   // not decodable
});

it("#5153 review: a delete that finishes between the route's check and the write is never pinned after it", async () => {
  const w = await world();
  const q = await w.ask("about to go");
  const real = HubRoomsService.prototype.readStreamMessage;
  const spy = vi.spyOn(HubRoomsService.prototype, "readStreamMessage").mockImplementation(async function (this: HubRoomsService, ...args) {
    const shown = await real.apply(this, args);
    r!.db.prepare("UPDATE hub_messages SET deleted_at=? WHERE id=?").run(Date.now(), q);   // the asker's delete lands now
    return shown;
  });
  try {
    expect((await pin(w.a, w.room, q)).status).toBe(404);
  } finally { spy.mockRestore(); }
  expect(r!.db.prepare("SELECT COUNT(*) AS n FROM hub_direct_room_pins").get()).toEqual({ n: 0 });
});

it("#5153 review: pins whose content is past retention are not shown and hold no slot — a full cap of them still lets a new pin in", async () => {
  const w = await world({ realAudit: false });
  const q = await w.ask("kept"), gone = await w.ask("expires");
  await pin(w.a, w.room, gone);
  const ref = (r!.db.prepare("SELECT question_ref FROM hub_messages WHERE id=?").get(gone) as { question_ref: string }).question_ref;
  r!.contents.delete(ref);                                                            // retention removed its content
  expect(ids(await pins(w.a, w.room))).toEqual([]);                                   // not shown
  const person = (r!.db.prepare("SELECT asker FROM hub_rooms WHERE id=?").get(w.room) as { asker: string }).asker;
  const put = r!.db.prepare("INSERT INTO hub_direct_room_pins(room_id,person,message_id,pinned_at) VALUES(?,?,?,?)");
  for (let i = 0; i < ROOM_PINS_MAX - 1; i++) put.run(w.room, person, randomUUID(), i);   // 50 rows, none of them live
  const res = await pin(w.a, w.room, q);
  expect([res.status, ids(res)]).toEqual([200, [q]]);
  expect((r!.db.prepare("SELECT COUNT(*) AS n FROM hub_direct_room_pins WHERE room_id=? AND person=?").get(w.room, person) as { n: number }).n).toBe(1);
});

it("#5153 review: a full list is one authorization — 50 pins read with one room view, not one per pin", async () => {
  const w = await world();
  const q = await w.ask("pinned");
  await pin(w.a, w.room, q);
  const person = (r!.db.prepare("SELECT asker FROM hub_rooms WHERE id=?").get(w.room) as { asker: string }).asker;
  const put = r!.db.prepare("INSERT INTO hub_direct_room_pins(room_id,person,message_id,pinned_at) VALUES(?,?,?,?)");
  for (let i = 0; i < ROOM_PINS_MAX - 1; i++) put.run(w.room, person, randomUUID(), i);
  const views = vi.spyOn(HubRoomsService.prototype, "view"), single = vi.spyOn(HubRoomsService.prototype, "readStreamMessage");
  try {
    const list = await pins(w.a, w.room);
    expect(ids(list)).toEqual([q]);                                                   // the 49 others point at nothing: not shown
    expect(views.mock.calls.length).toBeLessThanOrEqual(2);                           // directPins' check + the one batched read
    expect(single).not.toHaveBeenCalled();
  } finally { views.mockRestore(); single.mockRestore(); }
});

it("#5153 review (Fable): an app acting for the asker gets nothing — list, pin and unpin are refused (denied)", async () => {
  const w = await world();
  const q = await w.ask("mine");
  await pin(w.a, w.room, q);
  const core = new HubCore(r!.httpDeps, r!.sql), sessions = new HubSessions(core), service = new HubRoomsService(core, new HubPolicyService(core));
  const asker = sessions.context({ headers: { cookie: w.a.cookie } } as IncomingMessage);
  const app = { ...asker, application: { id: randomUUID(), name: "Fixture app" } };
  await expect(service.directPins(app, w.room)).rejects.toMatchObject({ code: "denied" });
  await expect(service.setDirectPin(app, w.room, q, true)).rejects.toMatchObject({ code: "denied" });
  await expect(service.setDirectPin(app, w.room, q, false)).rejects.toMatchObject({ code: "denied" });
  expect(await service.directPins(asker, w.room)).toEqual([expect.objectContaining({ messageId: q })]);   // the asker's own context: as before
  expect(r!.db.prepare("SELECT COUNT(*) AS n FROM hub_direct_room_pins").get()).toEqual({ n: 1 });
});

it("#5153 review (Fable): pins.changed reaches the asker's own stream (which room only), never the agent's owner", async () => {
  const w = await world(), stop = new AbortController(), timer = setTimeout(() => stop.abort(), 5000);
  try {
    // #5153 review: each stream is read all the time (a pump), so whatever reaches it during the window is seen.
    const open = async (cookie: string) => {
      const res = await fetch(`${r!.base}/hub/v1/rooms/events`, { headers: { Cookie: cookie }, signal: stop.signal });
      const reader = res.body!.getReader(); let text = "";
      void (async () => { try { for (;;) { const c = await reader.read(); if (c.done) return; text += new TextDecoder().decode(c.value); } } catch { /* aborted */ } })();
      const until = async (needle: string) => { for (let i = 0; i < 200 && !text.includes(needle); i++) await new Promise((d) => setTimeout(d, 10)); if (!text.includes(needle)) throw new Error(`never saw ${needle}`); return text; };
      await until(": connected");
      return { until, text: () => text };
    };
    const asker = await open(w.a.cookie), owner = await open(w.o.cookie);
    const q = await w.ask("pin me");
    await pin(w.a, w.room, q);
    await pin(w.a, w.room, q, false);
    const seen = await asker.until("event: pins.changed");
    await new Promise((done) => setTimeout(done, 500));                               // an observation window for both streams
    const events = (t: string) => t.split("\n\n").filter((e) => e.startsWith("event: pins.changed"));
    expect(events(asker.text()).length).toBeGreaterThanOrEqual(1);
    for (const e of events(asker.text())) expect(JSON.parse(e.split("\ndata: ")[1]!)).toEqual({ roomId: w.room });
    expect(seen).toContain("event: pins.changed");
    expect(events(owner.text()), "the owner hears nothing of the asker's pins").toEqual([]);
  } finally { clearTimeout(timer); stop.abort(); }
});

it("#5153 review: the late answer to a question deleted while its agent was already working is shown, so it can be pinned", async () => {
  const w = await world();
  const q = await w.ask("deleted while working");
  await w.begin(q);                                                                    // the agent has started on it
  expect((await r!.call(w.a, "DELETE", `/hub/v1/rooms/${w.room}/messages/${q}`)).status).toBe(200);
  await w.answer(q, "the late answer");
  const shown = (await r!.call(w.a, "GET", `/hub/v1/rooms/${w.room}/messages`)).json.messages.find((m: any) => m.id === `${q}:answer`);
  expect(shown).toMatchObject({ text: "the late answer" });
  expect(shown.removed).toBeUndefined();
  const res = await pin(w.a, w.room, `${q}:answer`);
  expect([res.status, ids(res)]).toEqual([200, [`${q}:answer`]]);
  expect((await pin(w.a, w.room, q)).status).toBe(404);                              // the deleted question itself: not pinnable
});

it.each([true, false])("M-4458 checks the session after the room read before changing a pin (on=%s)", async on => {
  const w = await world(), q = await w.ask("Pin this?");
  if (!on) await pin(w.a, w.room, q);
  const core = new HubCore(r!.httpDeps, r!.sql);
  const service = new HubRoomsService(core, new HubPolicyService(core));
  const asker = new HubSessions(core).context({ headers: { cookie: w.a.cookie } } as IncomingMessage);
  const view = service.view.bind(service);
  let current = true;
  vi.spyOn(service, "view").mockImplementation(async (...args) => {
    const room = await view(...args);
    current = false;
    return room;
  });
  await expect(service.setDirectPin({ ...asker, isCurrent: () => current }, w.room, q, on)).rejects.toMatchObject({ code: "revoked" });
  expect(ids(await pins(w.a, w.room))).toEqual(on ? [] : [q]);
});
