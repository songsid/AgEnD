/**
 * M-4810: system posts don't bind their text (the leader, 12-19), so a real Hub reads their stored content as nothing.
 * Readers word them from the event instead: an agent's room history and the members' read (which AI apps also use)
 * say "Bea joined this room.", never an empty text. Runs on the real audit and content store (s3bRig realAudit), and on
 * the default rig, whose store now enforces binding the same way.
 */
import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { personKeyString } from "../src/hub/identity.js";
import type { HubExposure } from "../src/hub/types.js";
import { systemLines } from "../src/hub/rooms/system-text.js";

let r: Awaited<ReturnType<typeof s3bRig>> | undefined;
afterEach(async () => { await r?.close(); r = undefined; });
const CAPS = ["welcome-caps-v1", "room-ask-v1", "room-post-v1", "room-history-v1"];

it.each([true, false])("an agent's room history and the members' read word system events (real audit store: %s)", async realAudit => {
  r = await s3bRig({ realAudit });
  const bea = r.addPerson("bea", "Bea"), admin = await r.signIn("admin");
  const fleetId = randomUUID(), link = r.link(fleetId, r.admin, 1, CAPS);
  const notes: HubExposure = { id: randomUUID(), fleetId, owner: r.admin, displayName: "Notes", revision: 1, state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) };
  await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [notes] }, link) as never, link);
  const id = (await r.call(admin, "POST", "/hub/v1/rooms", { name: "Weekly" })).json.room.id as string;
  expect((await r.call(admin, "POST", `/hub/v1/rooms/${id}/members`, { kind: "agent", id: notes.id })).status).toBe(200);
  expect((await r.call(admin, "POST", `/hub/v1/rooms/${id}/members`, { kind: "person", id: personKeyString(bea) })).status).toBe(200);

  // The agent's history: from its own join on, each system event with its line.
  const history = await r.http.receive(r.frame("room.history", { exposureId: notes.id, room: id }, link) as never, link);
  if (history?.type !== "room.history-result" || !history.payload.ok) throw Error("no room history");
  const system = history.payload.messages.filter(m => m.author.kind === "system");
  expect(system.map(m => m.text)).toEqual([systemLines.memberJoined("Notes"), systemLines.memberJoined("bea")]);

  // The members' read (the web words events from `system`; AI apps read text): the creation line, not "".
  const messages = (await r.call(admin, "GET", `/hub/v1/rooms/${id}/messages`)).json.messages as Array<Record<string, any>>;
  expect(messages.filter(m => m.author.kind === "system").map(m => [m.system?.kind, m.text])).toEqual([
    ["room-created", systemLines.roomCreated("Hub Admin")], ["member-joined", systemLines.memberJoined("Notes")], ["member-joined", systemLines.memberJoined("bea")],
  ]);
  expect(messages.some(m => m.removed)).toBe(false);
});

it("the default rig reads unbound text as nothing, like the real store: only an audit's contentRef (or bindMessage) binds it", async () => {
  r = await s3bRig();
  const { content, audit, uow } = r.httpDeps as any;
  const [unbound, bound] = uow.atomic((tx: never) => {
    const refs = [content.put(tx, { question: "never bound" }), content.put(tx, { question: "bound by its audit" })];
    audit.append(tx, { id: randomUUID(), sequence: 0, at: 0, policyVersion: 0, requestId: randomUUID(), actor: { kind: "local-host" },
      action: "test.bind", result: "completed", contentRef: refs[1] });
    return refs;
  });
  expect(content.get(unbound)).toBeUndefined();
  expect(content.get(bound)).toEqual({ question: "bound by its audit" });
});
