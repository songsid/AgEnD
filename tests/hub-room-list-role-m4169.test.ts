/**
 * M-4169: a group room's list row carries the viewer's own role (manager or member) — the page draws the room's purpose
 * card in its first frame from the row it has now. Only the viewer's own: the row is built from that viewer's membership,
 * in the list and in a room.changed projected for each recipient; nobody else's role is in it.
 * Real HTTP + SQLite (the owned S3 fixture ports).
 */
import { afterEach, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { personKeyString } from "../src/hub/identity.js";

let r: Awaited<ReturnType<typeof s3bRig>> | undefined;
afterEach(async () => { await r?.close(); r = undefined; });

it("each viewer's list row and room.changed carry that viewer's own role, and no one else's", async () => {
  r = await s3bRig();
  const alex = r.addPerson("alex", "Alex");
  const [admin, a] = await Promise.all([r.signIn("admin"), r.signIn("alex")]);
  const id = (await r.call(admin, "POST", "/hub/v1/rooms", { name: "Weekly", purpose: "Plan the week", people: [personKeyString(alex)] })).json.room.id as string;
  const row = async (who: typeof a) => (await r!.call(who, "GET", "/hub/v1/rooms?v=2")).json.rooms.find((x: any) => x.id === id);
  expect(await row(admin)).toMatchObject({ kind: "group", purpose: "Plan the week", role: "manager" });
  expect(await row(a)).toMatchObject({ kind: "group", purpose: "Plan the week", role: "member" });
  // Nothing of the other members: no list of roles, no one else's member id (M-4170: the viewer's own `memberId` only).
  for (const x of [await row(admin), await row(a)]) expect(Object.keys(x).filter((k) => /role|member/i.test(k)).sort()).toEqual(["memberId", "role"]);
  // A change reaches each member's stream as that member's own row.
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 5000);
  const open = async (who: typeof a) => {
    const res = await fetch(`${r!.base}/hub/v1/rooms/events`, { headers: { Cookie: who.cookie }, signal: stop.signal });
    expect(res.status).toBe(200); const reader = res.body!.getReader(); let text = "";
    return { async until(needle: string) { while (!text.includes(needle)) { const c = await reader.read(); if (c.done) throw new Error("stream ended"); text += new TextDecoder().decode(c.value); } return text; } };
  };
  try {
    const [sa, sm] = [await open(a), await open(admin)];
    expect((await r.call(admin, "PATCH", `/hub/v1/rooms/${id}`, { name: "Weekly (renamed)" })).status).toBe(200);
    const changed = (text: string) => text.split("\n\n").filter((b) => b.includes("event: room.changed") && b.includes("Weekly (renamed)"))
      .map((b) => JSON.parse(b.split("\n").find((l) => l.startsWith("data:"))!.slice(5)));
    expect(changed(await sa.until("Weekly (renamed)"))[0].room).toMatchObject({ name: "Weekly (renamed)", role: "member" });
    expect(changed(await sm.until("Weekly (renamed)"))[0].room).toMatchObject({ name: "Weekly (renamed)", role: "manager" });
  } finally { clearTimeout(timer); stop.abort(); }
});

it("a one-to-one chat's row has no role", async () => {
  r = await s3bRig();
  const owner = r.addPerson("owner", "Owner"), o = await r.signIn("owner"), admin = await r.signIn("admin");
  const fleetId = randomUUID(), exposureId = randomUUID(), link = r.link(fleetId, owner);
  await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [{ id: exposureId, fleetId, owner, displayName: "Notes", revision: 1, state: "published", dataViewId: "v", allowedTools: [], policyDigest: "b".repeat(64) }] }, link) as never, link);
  const granted = await r.call(o, "POST", "/hub/v1/grants", { exposureId, exposureRevision: 1, login: "admin", days: 7 });
  const id = (await r.call(admin, "POST", "/hub/v1/rooms", { exposureId, grantId: granted.json.grant.id })).json.room.id as string;
  const row = (await r.call(admin, "GET", "/hub/v1/rooms?v=2")).json.rooms.find((x: any) => x.id === id);
  expect(row).toMatchObject({ kind: "direct" });
  expect(row).not.toHaveProperty("role");
});
