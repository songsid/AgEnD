import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { afterEach, expect, it, vi } from "vitest";
import { HubCore } from "../src/hub/http/core.js";
import { HubPolicyService } from "../src/hub/policy.js";
import { HubRoomsService } from "../src/hub/rooms.js";
import { HubSessions } from "../src/hub/sessions.js";
import { s3bRig } from "./helpers/hub-s3b-rig.js";

let rig: Awaited<ReturnType<typeof s3bRig>> | undefined;
afterEach(async () => { vi.restoreAllMocks(); await rig?.close(); rig = undefined; });

async function setup(count = 1) {
  const r = rig = await s3bRig();
  const owner = r.addPerson("owner", "Owner");
  r.addPerson("alex", "Alex");
  const fleetId = randomUUID(), link = r.link(fleetId, owner);
  const exposures = Array.from({ length: count }, (_, i) => ({
    id: randomUUID(), fleetId, owner, displayName: "Agent " + i, revision: 1, state: "published",
    dataViewId: "v", allowedTools: [], policyDigest: "b".repeat(64),
  }));
  await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures }, link) as never, link);
  const core = new HubCore(r.httpDeps, r.sql), policy = new HubPolicyService(core);
  const rooms = new HubRoomsService(core, policy), sessions = new HubSessions(core);
  const admin = await r.signIn("owner"), asker = await r.signIn("alex");
  const context = () => sessions.context({ headers: { cookie: asker.cookie } } as IncomingMessage);
  const ids: string[] = [];
  for (const exposure of exposures) {
    const grant = await r.fixtureGrant(admin, { exposureId: exposure.id, exposureRevision: 1, login: "alex", days: 7 });
    ids.push((await rooms.open(context(), exposure.id, grant.json.grant.id)).id);
  }
  const ask = (text: string, index = 0) => rooms.ask(context(), ids[index]!, randomUUID(), text);
  const sent = () => r.sent.flatMap(({ frame }) => frame.type === "question" ? [frame.payload.identity.messageId] : []);
  return { r, rooms, link, policy, ask, sent, flush: () => rooms.flush(fleetId) };
}

it.each(["send", "permission"])("drains B once when it arrives during A's %s", async phase => {
  const w = await setup();
  w.rooms.noteLink(w.link);
  const passes = vi.spyOn(w.rooms, "flush");
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  if (phase === "send") {
    release = w.r.holdSends();
    const transport = w.r.httpDeps.transport()!;
    const send = transport.send.bind(transport);
    vi.spyOn(transport, "send").mockImplementationOnce((id, frame) => { entered(); return send(id, frame); });
  } else {
    const held = new Promise<void>(resolve => { release = resolve; });
    const check = w.policy.operation.bind(w.policy);
    vi.spyOn(w.policy, "operation").mockImplementationOnce(async (...args) => { entered(); await held; return check(...args); });
  }
  const a = await w.ask("A");
  await started;
  const b = await w.ask("B");
  expect(w.sent()).toEqual([]);
  release();
  // Await the two wakes from ask itself. Never nudge the queue from the assertion.
  await Promise.all(passes.mock.results.map(result => result.value));
  expect(w.sent()).toEqual([a.messageId, b.messageId]);
});

it("drains more than one page on the first link wake", async () => {
  const w = await setup(11);
  const expected: string[] = [];
  // Three outstanding questions per agent, all on the same Fleet.
  for (let i = 0; i < 33; i++) expected.push((await w.ask(String(i), Math.floor(i / 3))).messageId);
  expect(w.sent()).toEqual([]);
  w.rooms.noteLink(w.link);
  expect(await w.flush()).toBe(true);
  expect(w.sent().sort()).toEqual(expected.sort());
});

it("returns false on refusal and retries the unsent question only once", async () => {
  const w = await setup(), a = await w.ask("A");
  w.rooms.noteLink(w.link);
  w.r.setSendFails(true);
  expect(await w.flush()).toBe(false);
  expect(w.sent()).toEqual([]);
  w.r.setSendFails(false);
  expect(await w.flush()).toBe(true);
  expect(await w.flush()).toBe(true);
  expect(w.sent()).toEqual([a.messageId]);
});

it("rechecks the link when a reconnect wakes a held send", async () => {
  const w = await setup(), a = await w.ask("A");
  w.rooms.noteLink(w.link);
  const release = w.r.holdSends();
  const transport = w.r.httpDeps.transport()!;
  const send = transport.send.bind(transport);
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  vi.spyOn(transport, "send").mockImplementationOnce((id, frame) => { entered(); return send(id, frame); });
  const first = w.flush();
  await started;
  w.link.alive = false;
  w.rooms.noteLink(w.r.link(w.link.fleetId, w.link.owner, 2));
  const second = w.flush();
  release();
  await Promise.all([first, second]);
  expect(w.sent()).toEqual([a.messageId, a.messageId]);
  expect(w.r.sent.filter(s => s.frame.type === "question").map(s => s.frame.linkEpoch)).toEqual([1, 2]);
});
