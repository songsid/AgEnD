import { expect, it } from "vitest";
import { RoomReplay } from "../src/hub/http/room-replay.js";
import type { RoomEvent } from "../src/hub/rooms/types.js";

function setup() {
  let now = 0;
  const log = new RoomReplay(() => now);
  const scope = { identity: "session", epoch: Symbol(), deadline: 60_000 };
  const open = (key?: string) => log.open(scope, key, () => true)!;
  const stream = open();
  const cursor = () => stream.checkpoint(log.sequence).split(" ")[1].trim();
  const id = cursor();
  return { log, scope, open, cursor, id, setTime(value: number) { now = value; } };
}

const event: RoomEvent = { type: "member.changed", roomId: "room", data: {} };

it("stores only ordered references, expiring both idle and mid-replay proofs", () => {
  const { log, open, id, setTime } = setup();
  log.record({ ...event, type: "message.added", sequence: 3, data: { message: { id: "post", text: "private" } } });
  log.record(event);
  const resume = open(id);
  expect(resume.pending?.map(e => e.type)).toEqual(["message.added", "member.changed"]);
  expect(resume.pending?.[0].data).toEqual({ roomId: "room", messageId: "post" });
  expect(resume.timely()).toBe(true);
  setTime(30_000);
  expect(resume.timely()).toBe(false);
  expect(open(id).pending).toBeUndefined();
});

it("rejects forged, foreign, restarted, expired and invalidated cursors", () => {
  const { log, scope, open, id, setTime } = setup();
  expect(open(id).pending).toEqual([]);
  expect(open(id + "x").pending).toBeUndefined();
  expect(setup().open(id).pending).toBeUndefined();
  for (const delta of [{ identity: "other" }, { epoch: Symbol() }]) {
    expect(log.open({ ...scope, ...delta }, id, () => true)?.pending).toBeUndefined();
  }
  const held = open(id);
  log.gap();
  expect(held.timely()).toBe(false);
  expect(open(id).pending).toBeUndefined();
  setTime(60_000);
  expect(open().checkpoint(log.sequence)).toBe("");
});

it.each([false, true])("falls back for count or byte overflow, including gaps before filtering (bytes %s)", bytes => {
  const { log, scope, open, id } = setup();
  const entry = bytes ? { ...event, roomId: "a".repeat(4096) } : event;
  for (let i = 0; i < (bytes ? 8 : 33); i++) log.record(entry);
  expect(open(id).pending).toBeUndefined();
  expect(log.open(scope, id, () => false)?.pending).toEqual([]);
  for (let i = 0; i < (bytes ? 64 : 256); i++) log.record(entry);
  expect(log.open(scope, id, () => false)?.pending).toBeUndefined();
});

it("bounds both tab and mount cursor histories and treats a removal as a gap", () => {
  const { cursor, id, open, log } = setup();
  for (let i = 0; i < 64; i++) cursor();
  expect(open(id).pending).toBeUndefined();
  const next = cursor();
  for (let i = 0; i < 4096; i++) open().checkpoint(0);
  expect(open(next).pending).toBeUndefined();
  const final = cursor();
  log.record({ ...event, type: "room.changed", removedPerson: "viewer" });
  expect(open(final).pending).toBeUndefined();
});
