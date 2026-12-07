/**
 * #3226 C (the user's choice): the owner's "Recent questions" — activity through owner-manage-v1 on the real Hub
 * listener (the s3b rig). Who asked one of the owner's agents, when, and how it went; never what was asked or answered;
 * the owner only (anyone else: not-found, nothing named); the latest first; the read audited as a metadata read.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { FEATURES } from "./helpers/hub-owner-manage-world.js";
import type { HubLinkContext } from "../src/hub/server.js";
import { s3bRig } from "./helpers/hub-s3b-rig.js";

describe("the owner's recent questions (#3226 C)", () => {
  let rig: Awaited<ReturnType<typeof s3bRig>>, link: HubLinkContext, unbound: HubLinkContext;
  let olivia: Awaited<ReturnType<typeof rig.signIn>>, exposureId = "";
  const activity = async (peer: HubLinkContext, id = exposureId) =>
    (await rig.http.owner({ op: "activity", input: { exposureId: id } }, peer)).result;
  beforeAll(async () => {
    rig = await s3bRig();
    const owner = rig.addPerson("olivia", "Olivia Chen"), asker = rig.addPerson("alex", "Alex Lin");
    const fleetId = randomUUID(), otherFleet = randomUUID();
    rig.store.mutate({ requestId: randomUUID(), actor: { kind: "local-host" }, action: "fixture", result: "completed", at: Date.now() }, state => {
      state.fleets.push({ id: fleetId, owner, generation: 1, status: "active", credentialHash: "a".repeat(64) },
        { id: otherFleet, owner: asker, generation: 1, status: "active", credentialHash: "b".repeat(64) });
    });
    link = rig.link(fleetId, owner, 1, FEATURES);
    unbound = rig.link(otherFleet, asker, 1, FEATURES);
    exposureId = randomUUID();
    await rig.http.receive(rig.frame("exposure.snapshot", { revision: 1, exposures: [{ id: exposureId, fleetId, owner, displayName: "Sales numbers", revision: 1,
      state: "published" as const, dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) }] }, link), link);
    await rig.signIn("alex");
    olivia = await rig.signIn("olivia");
    const g = (await rig.fixtureGrant(olivia, { exposureId, exposureRevision: 1, login: "alex", days: 7 })).json.grant;
    const alex = await rig.signIn("alex");
    const room = (await rig.call(alex, "POST", "/hub/v1/rooms", { exposureId, grantId: g.id })).json.room.id;
    for (const text of ["What were Q3 sales?", "And Q4?"]) await rig.call(alex, "POST", `/hub/v1/rooms/${room}/messages`, { idempotencyKey: randomUUID(), text });
  });
  afterAll(async () => { await rig?.close(); });

  it("who asked, when, and the stage — the latest first; never the question's or the answer's text", async () => {
    const result = await activity(link);
    if (!result.ok || result.op !== "activity") throw Error("missing activity");
    const rows = result.value.activity;
    expect(rows.map(a => [a.askerName, a.stage, typeof a.askedAt])).toEqual([["Alex Lin", "queued", "number"], ["Alex Lin", "queued", "number"]]);
    expect(rows[0]!.askedAt).toBeGreaterThanOrEqual(rows[1]!.askedAt);
    expect(Object.keys(rows[0]!).sort()).toEqual(["askedAt", "askerName", "stage"]);
    expect(JSON.stringify(result)).not.toMatch(/Q3|Q4|sales/i);
  });
  it("refuses another Fleet and person; the owner's Hub page reads the same rows (M-4225)", async () => {
    const result = await activity(unbound);
    expect(result).toMatchObject({ ok: false, code: "not-found" });
    expect(JSON.stringify(result)).not.toContain("Alex Lin");
    expect(await activity(link, randomUUID())).toMatchObject({ ok: false, code: "not-found" });
    const fleetSide = await activity(link);
    if (!fleetSide.ok || fleetSide.op !== "activity") throw Error("missing activity");
    expect(await rig.call(olivia, "GET", `/hub/v1/exposures/${exposureId}/activity`)).toMatchObject({ status: 200, json: { activity: fleetSide.value.activity } });
    const alex = await rig.signIn("alex");
    const refused = await rig.call(alex, "GET", `/hub/v1/exposures/${exposureId}/activity`);
    expect(refused).toMatchObject({ status: 404, json: { code: "not-found" } });
    expect(JSON.stringify(refused.json)).not.toContain("Alex Lin");
  });
  it("the read is audited as a metadata read by the owner", async () => {
    const reads = rig.audits.filter((a: any) => a.action === "exposure.activity-read");
    expect(reads.length).toBeGreaterThanOrEqual(1);
    expect(reads.every((a: any) => a.exposureId === exposureId && a.actor.kind === "person")).toBe(true);
  });
});
