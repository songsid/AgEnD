/**
 * M-3951 S-1: an asker's event stream projects each waiting viewer-addressed event once. Those events carry only which
 * room or message changed, and the projection reads the current state when it runs, so an identical event still waiting
 * in the stream's queue already covers a later one. Every projection re-checks the viewer's authority, so on a busy Hub
 * fewer of them means the 1:1 chat's updates arrive sooner. A change made while a projection runs is still read again.
 */
import { afterEach, expect, it, vi } from "vitest";
import { prepareRoomDispatch, sharedRoomFrame } from "../src/hub/rooms/room-frame.js";
import { randomUUID } from "node:crypto";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { HubRoomsService } from "../src/hub/rooms.js";

let r: Awaited<ReturnType<typeof s3bRig>> | undefined;
afterEach(async () => { vi.restoreAllMocks(); await r?.close(); r = undefined; });

async function world() {
  r = await s3bRig(); const owner = r.addPerson("owner", "Owner"); r.addPerson("asker", "Asker");
  const fleetId = randomUUID(), exposureId = randomUUID(), link = r.link(fleetId, owner);
  for (const feature of ["welcome-caps-v1", "room-ask-v1"]) (link.features as Set<string>).add(feature);
  const frame = (type: string, payload: object) => r!.http.receive(r!.frame(type, payload, link) as never, link);
  await frame("exposure.snapshot", { revision: 1, exposures: [{ id: exposureId, fleetId, owner, displayName: "Notes", revision: 1, state: "published", dataViewId: "v", allowedTools: [], policyDigest: "b".repeat(64) }] });
  await frame("agent.state", { exposureId, state: "idle" });
  const o = await r.signIn("owner"), a = await r.signIn("asker");
  const granted = await r.fixtureGrant(o, { exposureId, exposureRevision: 1, login: "asker", days: 7 });
  const roomId = (await r.call(a, "POST", "/hub/v1/rooms", { exposureId, grantId: granted.json.grant.id })).json.room.id as string;
  const state = (s: "idle" | "working") => frame("agent.state", { exposureId, state: s });
  return { a, roomId, state };
}
/** The asker's stream: its events as they arrive. */
async function stream(cookie: string) {
  const stop = new AbortController(), response = await fetch(`${r!.base}/hub/v1/rooms/events`, { headers: { Cookie: cookie }, signal: stop.signal });
  const reader = response.body!.getReader(), events: { type: string; data: any }[] = [];
  let buf = "";
  void (async () => { try { for (;;) { const { value, done } = await reader.read(); if (done) return; buf += new TextDecoder().decode(value);
    let i; while ((i = buf.indexOf("\n\n")) >= 0) { const block = buf.slice(0, i); buf = buf.slice(i + 2);
      const type = /^event: (.+)$/m.exec(block)?.[1], data = /^data: (.+)$/m.exec(block)?.[1]; if (type && data) events.push({ type, data: JSON.parse(data) }); } } } catch { /* stopped */ } })();
  return { events, stop: () => stop.abort() };
}
const until = async (f: () => boolean) => { for (let i = 0; i < 400 && !f(); i++) await new Promise((d) => setTimeout(d, 5)); };
/** Hold the first room projection (HubRoomsService.view) until released. */
function holdFirstView() {
  const original = HubRoomsService.prototype.view;
  let entered!: () => void, release!: () => void, held = false;
  const inside = new Promise<void>((d) => { entered = d; }), gate = new Promise<void>((d) => { release = d; });
  const spy = vi.spyOn(HubRoomsService.prototype, "view").mockImplementation(async function (this: HubRoomsService, ...args: Parameters<typeof original>) {
    if (!held) { held = true; entered(); await gate; }
    return original.apply(this, args);
  });
  return { inside, release, spy };
}

it("identical room events waiting behind a projection are projected once, and the last state is the one shown", async () => {
  const w = await world(), s = await stream(w.a.cookie);
  try {
    await new Promise((d) => setTimeout(d, 50));
    const hold = holdFirstView();
    await w.state("working");                 // its projection is held
    await hold.inside;
    for (const next of ["idle", "working", "idle", "working"] as const) await w.state(next);   // four more while it is held
    const viewsBefore = hold.spy.mock.calls.length;
    hold.release();
    await until(() => s.events.filter((e) => e.type === "room.changed").length >= 2);
    await new Promise((d) => setTimeout(d, 100));
    const rooms = s.events.filter((e) => e.type === "room.changed" && e.data.roomId === w.roomId);
    // The held one, then one for the four that waited behind it (not five).
    expect(rooms).toHaveLength(2);
    expect(hold.spy.mock.calls.length - viewsBefore).toBe(1);
    expect(rooms.at(-1)!.data.room.agent.presence).toBe("working");
  } finally { s.stop(); }
});

it("a change made while its projection runs is read again (the event is forgotten when its projection starts)", async () => {
  const w = await world(), s = await stream(w.a.cookie);
  try {
    await new Promise((d) => setTimeout(d, 50));
    const hold = holdFirstView();
    await w.state("working");
    await hold.inside;                        // the first projection has started: its event is no longer waiting
    await w.state("idle");                    // so this one is queued, not dropped
    hold.release();
    await until(() => s.events.filter((e) => e.type === "room.changed").length >= 2);
    const rooms = s.events.filter((e) => e.type === "room.changed" && e.data.roomId === w.roomId);
    expect(rooms).toHaveLength(2);
    expect(rooms.at(-1)!.data.room.agent.presence).toBe("idle");
  } finally { s.stop(); }
});

it("different events are never merged: a message event and an unread event both arrive", async () => {
  const w = await world(), s = await stream(w.a.cookie);
  try {
    await new Promise((d) => setTimeout(d, 50));
    const hold = holdFirstView();
    await w.state("working"); await hold.inside;
    const asked = await r!.call(w.a, "POST", `/hub/v1/rooms/${w.roomId}/messages`, { text: "Example question", idempotencyKey: randomUUID() });
    expect(asked.status).toBe(200);
    hold.release();
    await until(() => s.events.some((e) => e.type === "message.added"));
    expect(s.events.map((e) => e.type)).toEqual(expect.arrayContaining(["room.changed", "message.added"]));
  } finally { s.stop(); }
});

it("encodes one immutable group revision and keeps each tab's capabilities and unread local", () => {
  const roomId = "room", message = { id: "m", text: "hi\n世界", nested: { stage: "queued" } };
  const source = { type: "message.added", roomId, includeUnread: true, data: { roomId, message } } as const;
  expect(prepareRoomDispatch(source, 7)).toBeUndefined();
  expect(prepareRoomDispatch({ ...source, audiencePerson: "asker" }, 60)).toBeUndefined();
  const dispatch = prepareRoomDispatch(source, 8)!;
  const { event } = dispatch;
  const first = { ...event.data, unread: 3 }, next = { ...event.data, unread: 0 };
  const expected = `event: message.added\ndata: ${JSON.stringify(first)}\n\n`;
  const split = `event: message.added\ndata: ${JSON.stringify(source.data)}\n\nevent: unread.changed\ndata: ${JSON.stringify({ roomId, unread: 0 })}\n\n`;
  const spy = vi.spyOn(JSON, "stringify");
  const count = () => spy.mock.calls.filter(([v]) => v?.message?.id === "m").length;
  expect(sharedRoomFrame(dispatch, event, first, true)).toBe(expected);
  expect(sharedRoomFrame(dispatch, event, next, false)).toBe(split);
  expect(sharedRoomFrame(dispatch, event, next, true)).toContain('"unread":0');
  expect(sharedRoomFrame(dispatch, event, { roomId, unread: 0 }, true)).toBeUndefined();
  const owner = { ...first, message: { ...message, canDeleteAsOwner: true } };
  expect(sharedRoomFrame(dispatch, event, owner, true)).toBeUndefined();
  expect(sharedRoomFrame(dispatch, event, { ...first, extra: true }, true)).toBeUndefined();
  expect(count()).toBe(1);
  message.nested.stage = "answered";
  expect(Object.isFrozen((event.data.message as typeof message).nested)).toBe(true);
  expect(sharedRoomFrame(dispatch, event, first, true)).toBe(expected);
  const later = prepareRoomDispatch(source, 60)!;
  expect(sharedRoomFrame(dispatch, later.event, first, true)).toBeUndefined();
  expect(sharedRoomFrame(later, later.event, { ...later.event.data, unread: 3 }, true)).toContain("answered");
  expect(count()).toBe(2);
});

it("does not substitute cached update bytes for a deletion during drain", () => {
  const roomId = "r", message = { id: "m", text: "visible" };
  const d = prepareRoomDispatch({ roomId, type: "message.updated", data: { roomId, message } }, 60)!;
  expect(sharedRoomFrame(d, d.event, d.event.data, false)).toContain("visible");
  const deleted = { roomId, message: { id: "m", removed: "author" } };
  expect(sharedRoomFrame(d, d.event, deleted, false)).toBeUndefined();
});
