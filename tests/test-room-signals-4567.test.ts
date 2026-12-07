/**
 * #4567: the Test Room's agent signals (test-room.ts signalTraffic / signalTalk), with a real scene store. One switch
 * per scene, off by default, covers `traffic` and `heard` / `answered` together. A signal carries names and a time only
 * (never a message text or an id), reaches only a session whose room has the agents it is about, each still allowed in
 * a Test Room (a hidden agent never is), and only while that scene's switch is on.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TestRoom, TEST_ROOM_LIMITS } from "../src/test-room.js";
import { createSceneStore } from "../src/web-scenes.js";
import { PersonRemoval } from "../src/person-removal.js";

const MANIFEST = { actions: [{ id: "wave", label: "Wave" }], state: {}, interactions: [] };
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "agend-test-room-signals-")); dirs.push(dir);
  const store = createSceneStore(dir);
  const clock = { wall: 1_000_000 };
  // "ghost" exists but is hidden (cross_instance_visibility: hidden): agentAllowed is false for it, as fleet-manager says.
  const allowed = new Set(["mina", "kai", "rio"]);
  const room = new TestRoom({
    store, previewBoot: () => "boot-1", sessionLive: () => true, agentAllowed: a => allowed.has(a),
    now: () => clock.wall, mono: () => 0, setInterval: () => 0, clearInterval: () => undefined,
  });
  const alice = { person: "person:dc:alice", handle: "h-alice" }, bob = { person: "person:dc:bob", handle: "h-bob" };
  const upload = (who: { person: string }, signals?: boolean) => {
    const r = store.put(who.person, { name: "Room", html: "<p>x</p>", manifest: MANIFEST });
    if (!r.ok) throw new Error(r.error);
    if (signals !== undefined) store.setSettings(who.person, r.value.id, { signals });
    return r.value.id;
  };
  const open = (who: typeof alice, scene: string, members: unknown) => {
    const r = room.open(who, scene, "boot-1", members);
    if (!r.ok) throw new Error(r.error);
    return r.session;
  };
  const events = async (who: typeof alice, sid: string) => (await room.poll(who, sid, 0, 0))!.events;
  return { store, room, allowed, alice, bob, upload, open, events, clock };
}

describe("the switch", () => {
  it("is off for a new scene, kept across a replace, and only a boolean turns it on", () => {
    const f = setup();
    const id = f.upload(f.alice);
    expect(f.store.meta(f.alice.person, id)?.signals).toBe(false);
    expect(f.store.setSettings(f.alice.person, id, { signals: "yes" })).toMatchObject({ ok: false, error: "scene_signals" });
    expect(f.store.setSettings(f.alice.person, id, { signals: true })).toMatchObject({ ok: true, value: { signals: true, actions: false } });
    const again = f.store.put(f.alice.person, { id, name: "Room", html: "<p>y</p>", manifest: MANIFEST });
    expect(again).toMatchObject({ ok: true, value: { signals: true } });
  });
  it("off (the default): no signal reaches the scene, though its agents are in the room", async () => {
    const f = setup();
    const sid = f.open(f.alice, f.upload(f.alice), ["mina", "kai"]);
    expect(f.room.signalTalk("mina", "heard", 5)).toBe(0);
    expect(f.room.signalTraffic({ from: "mina", to: "kai", kind: "task", state: "queued", at: "2026-12-07T00:00:00.000Z" })).toBe(0);
    expect(await f.events(f.alice, sid)).toEqual([]);
  });
  it("turned off while open: signals stop at once", async () => {
    const f = setup();
    const id = f.upload(f.alice, true), sid = f.open(f.alice, id, ["mina"]);
    expect(f.room.signalTalk("mina", "heard", 1)).toBe(1);
    f.store.setSettings(f.alice.person, id, { signals: false });
    expect(f.room.signalTalk("mina", "answered", 2)).toBe(0);
    expect((await f.events(f.alice, sid)).map(e => e.type)).toEqual(["heard"]);
  });
});

describe("on: names and times only, for the room's members", () => {
  it("heard, answered and traffic arrive with exactly their fields: no text, no id", async () => {
    const f = setup();
    const sid = f.open(f.alice, f.upload(f.alice, true), ["mina", "kai"]);
    f.room.signalTalk("mina", "heard", 10);
    f.room.signalTalk("mina", "answered", 20);
    // A traffic item as fleet-traffic.ts makes it (with its opaque id and op): only who, kind, state and when go on.
    f.room.signalTraffic({ id: "abc123", op: "op1", from: "mina", to: "kai", kind: "task", state: "delivered", at: "2026-12-07T00:00:01.000Z", text: "secret" } as never);
    expect(await f.events(f.alice, sid)).toEqual([
      { type: "heard", agent: "mina", at: 10, n: 1 },
      { type: "answered", agent: "mina", at: 20, n: 2 },
      { type: "traffic", from: "mina", to: "kai", kind: "task", state: "delivered", at: Date.parse("2026-12-07T00:00:01.000Z"), n: 3 },
    ]);
  });
  it("only agents in that session's room: another agent, or traffic with one end outside the room, goes nowhere", async () => {
    const f = setup();
    const sid = f.open(f.alice, f.upload(f.alice, true), ["mina"]);
    expect(f.room.signalTalk("kai", "heard", 1)).toBe(0);                                   // allowed, but not in this room
    expect(f.room.signalTraffic({ from: "mina", to: "kai", kind: "send", state: "queued", at: 2 })).toBe(0);
    expect(await f.events(f.alice, sid)).toEqual([]);
  });
  it("a hidden agent is never a member, and an agent hidden later (no longer allowed) stops being signalled", async () => {
    const f = setup();
    const sid = f.open(f.alice, f.upload(f.alice, true), ["mina", "ghost", "kai"]);
    expect(f.room.signalTalk("ghost", "heard", 1)).toBe(0);
    expect(f.room.signalTraffic({ from: "mina", to: "ghost", kind: "send", state: "queued", at: 2 })).toBe(0);
    f.allowed.delete("kai");                                                                 // kai is made hidden / its switch goes off
    expect(f.room.signalTalk("kai", "heard", 3)).toBe(0);
    expect(f.room.signalTraffic({ from: "mina", to: "kai", kind: "send", state: "queued", at: 4 })).toBe(0);
    expect(f.room.signalTalk("mina", "heard", 5)).toBe(1);
    expect((await f.events(f.alice, sid)).map(e => e.type)).toEqual(["heard"]);
  });
  it("each viewer's own room: Bob's session hears only the agents Bob put in his room", async () => {
    const f = setup();
    const a = f.open(f.alice, f.upload(f.alice, true), ["mina"]);
    const b = f.open(f.bob, f.upload(f.bob, true), ["kai"]);
    f.room.signalTalk("mina", "heard", 1);
    f.room.signalTalk("kai", "heard", 2);
    expect((await f.events(f.alice, a)).map(e => (e as { agent?: string }).agent)).toEqual(["mina"]);
    expect((await f.events(f.bob, b)).map(e => (e as { agent?: string }).agent)).toEqual(["kai"]);
    // Bob cannot read Alice's session at all.
    expect(await f.room.poll(f.bob, a, 0, 0)).toBeNull();
  });
  it("malformed signals are dropped (a text where a kind goes, no time, the same agent at both ends)", () => {
    const f = setup();
    f.open(f.alice, f.upload(f.alice, true), ["mina", "kai"]);
    expect(f.room.signalTraffic({ from: "mina", to: "kai", kind: "Hello there", state: "queued", at: 1 })).toBe(0);
    expect(f.room.signalTraffic({ from: "mina", to: "kai", kind: "send", state: "queued", at: "not a time" })).toBe(0);
    expect(f.room.signalTraffic({ from: "mina", to: "mina", kind: "send", state: "queued", at: 1 })).toBe(0);
    expect(f.room.signalTalk("mina", "said", 1)).toBe(0);
    expect(f.room.signalTalk("mina", "heard", Number.NaN)).toBe(0);
  });
  it("a burst of signals never pushes an action's event out of the queue", async () => {
    const f = setup();
    const sid = f.open(f.alice, f.upload(f.alice, true), ["mina"]);
    f.room.resetSaved(f.alice, f.store.list(f.alice.person)[0]!.id);                       // one non-signal event first
    for (let i = 0; i < 200; i++) f.room.signalTalk("mina", "heard", i);
    const ev = await f.events(f.alice, sid);
    expect(ev[0]).toMatchObject({ type: "state.reset" });
    expect(ev.filter(e => e.type === "heard")).toHaveLength(TEST_ROOM_LIMITS.signalsQueued);
    expect(ev.at(-1)).toMatchObject({ type: "heard", at: 199 });
  });
});

describe("person removal clears the new state", () => {
  it("the person's sessions (and their rooms) end, and their scenes' switches go with the bucket", async () => {
    const f = setup();
    const id = f.upload(f.alice, true), sid = f.open(f.alice, id, ["mina"]);
    const other = f.open(f.bob, f.upload(f.bob, true), ["mina"]);
    const hooks = new PersonRemoval();
    hooks.register("test-room-sessions", p => f.room.endPerson(p));
    hooks.register("test-room-scenes", p => { f.store.purge(p); });
    hooks.removed(f.alice.person);
    expect(await f.room.poll(f.alice, sid, 0, 0)).toBeNull();
    expect(f.store.meta(f.alice.person, id)).toBeNull();
    expect(f.room.signalTalk("mina", "heard", 1)).toBe(1);                                   // Bob's only
    expect((await f.events(f.bob, other)).map(e => e.type)).toEqual(["heard"]);
  });
});
