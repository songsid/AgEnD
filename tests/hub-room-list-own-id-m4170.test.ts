/**
 * M-4170: a room's list row says who the viewer is in that room — a group room's (and the assistant chat's) row its own
 * `memberId` (the room read's `me.id`), a one-to-one chat's row its `asker` (the key that chat's read names as me) — so a
 * page whose room read failed still draws the viewer's own messages as theirs. Only the viewer's own: each row is built
 * from that viewer's membership, in the list and in each recipient's room.changed; no other member's id is in it.
 * Real HTTP + SQLite (the owned S3 fixture ports).
 */
import { afterEach, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { personKeyString } from "../src/hub/identity.js";

let r: Awaited<ReturnType<typeof s3bRig>> | undefined;
afterEach(async () => { await r?.close(); r = undefined; });

it("each viewer's group row and room.changed carry that viewer's own member id, the one its room read names as me, and no one else's", async () => {
  r = await s3bRig();
  const alex = r.addPerson("alex", "Alex"), bo = r.addPerson("bo", "Bo");
  const [admin, a, b] = await Promise.all([r.signIn("admin"), r.signIn("alex"), r.signIn("bo")]);
  const id = (await r.call(admin, "POST", "/hub/v1/rooms", { name: "Weekly", people: [personKeyString(alex), personKeyString(bo)] })).json.room.id as string;
  const row = async (who: typeof a) => (await r!.call(who, "GET", "/hub/v1/rooms?v=2")).json.rooms.find((x: any) => x.id === id);
  const read = async (who: typeof a) => (await r!.call(who, "GET", `/hub/v1/rooms/${id}`)).json;
  const viewers = [admin, a, b], rows = await Promise.all(viewers.map(row)), reads = await Promise.all(viewers.map(read));
  const allIds = reads[0].members.map((m: any) => m.id) as string[];
  expect(new Set(allIds).size).toBeGreaterThanOrEqual(3);
  rows.forEach((x, i) => {
    expect(x.memberId, "the row's id is this viewer's own, as its read says").toBe(reads[i].me.id);
    // No other member's id anywhere in the row.
    const text = JSON.stringify(x);
    for (const other of allIds.filter((m) => m !== reads[i].me.id)) expect(text.includes(other), `row of viewer ${i} names member ${other}`).toBe(false);
  });
  expect(new Set(rows.map((x) => x.memberId)).size, "three viewers, three ids").toBe(3);
  // A change reaches each member's stream as that member's own row.
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 5000);
  const open = async (who: typeof a) => {
    const res = await fetch(`${r!.base}/hub/v1/rooms/events`, { headers: { Cookie: who.cookie }, signal: stop.signal });
    expect(res.status).toBe(200); const reader = res.body!.getReader(); let text = "";
    return { async until(needle: string) { while (!text.includes(needle)) { const c = await reader.read(); if (c.done) throw new Error("stream ended"); text += new TextDecoder().decode(c.value); } return text; } };
  };
  try {
    const streams = [await open(admin), await open(a), await open(b)];
    expect((await r.call(admin, "PATCH", `/hub/v1/rooms/${id}`, { name: "Weekly (renamed)" })).status).toBe(200);
    const changed = (text: string) => text.split("\n\n").filter((x) => x.includes("event: room.changed") && x.includes("Weekly (renamed)"))
      .map((x) => JSON.parse(x.split("\n").find((l) => l.startsWith("data:"))!.slice(5)));
    for (const [i, s] of streams.entries()) expect(changed(await s.until("Weekly (renamed)"))[0].room.memberId).toBe(reads[i].me.id);
  } finally { clearTimeout(timer); stop.abort(); }
});

it("a one-to-one chat's row names its asker, the key its read names as me; it has no member id", async () => {
  r = await s3bRig();
  const owner = r.addPerson("owner", "Owner"), o = await r.signIn("owner"), admin = await r.signIn("admin");
  const fleetId = randomUUID(), exposureId = randomUUID(), link = r.link(fleetId, owner);
  await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [{ id: exposureId, fleetId, owner, displayName: "Notes", revision: 1, state: "published", dataViewId: "v", allowedTools: [], policyDigest: "b".repeat(64) }] }, link) as never, link);
  const granted = await r.call(o, "POST", "/hub/v1/grants", { exposureId, exposureRevision: 1, login: "admin", days: 7 });
  const id = (await r.call(admin, "POST", "/hub/v1/rooms", { exposureId, grantId: granted.json.grant.id })).json.room.id as string;
  const row = (await r.call(admin, "GET", "/hub/v1/rooms?v=2")).json.rooms.find((x: any) => x.id === id);
  const me = (await r.call(admin, "GET", `/hub/v1/rooms/${id}`)).json.me;
  expect(row).toMatchObject({ kind: "direct" });
  expect(row).not.toHaveProperty("memberId");
  // panel-hub.js ownMemberId: `${asker.realm}/${asker.objectId}` is the read's me.id.
  expect(`${row.asker.realm}/${row.asker.objectId}`).toBe(me.id);
});
