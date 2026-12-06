import { afterEach, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { FEATURES } from "./helpers/hub-owner-manage-world.js";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
let rig: Awaited<ReturnType<typeof s3bRig>> | undefined;
afterEach(async () => { await rig?.close(); rig = undefined; });
async function world() {
  let now = 1000;
  const r = rig = await s3bRig({ now: () => now, realAudit:true });
  const owner = r.addPerson("owner"), other = r.addPerson("reader"), link = r.link(randomUUID(), owner, 1, FEATURES);
  const foreign = r.link(randomUUID(), other, 1, FEATURES);
  r.store.mutate({ requestId: randomUUID(), actor: { kind: "local-host" }, action: "fixture", result: "completed", at: now }, state => {
    state.fleets.push(...[link, foreign].map(peer => ({ id: peer.fleetId, owner: peer.owner, generation: 1,
      status: "active" as const, credentialHash: "a".repeat(64) })));
  });
  const e = { id: randomUUID(), fleetId: link.fleetId, owner, displayName: "Guide", revision: 1,
    state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) };
  await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [e] }, link) as never, link);
  const o = await r.signIn("owner"), a = await r.signIn("reader");
  const grant = (await r.fixtureGrant(o, {exposureId:e.id,exposureRevision:1,login:"reader",days:7})).json.grant;
  const save = async (text: unknown, revision = 1, peer = link) => (await r.http.owner({
    op: "intro", operationId: randomUUID(), input: { exposureId: e.id, revision, text },
  } as never, peer)).result;
  return { r, o, a, e, grant, foreign, save, advance: () => { now += 1000; } };
}
it("starts empty, publishes only an owner's explicit save, and preserves the exposure and grant",async()=>{
  const w=await world();
  expect((await w.r.call(w.o,"GET","/hub/v1/session")).json.features).toContain("agent-intros-v1");
  expect((await w.r.call(w.o,"GET","/hub/v1/exposures")).json.mine[0].intro).toBe("");
  expect(await w.save("I handle room questions.")).toMatchObject({ ok: true });
  const mine=(await w.r.call(w.o,"GET","/hub/v1/exposures")).json.mine[0];
  expect(mine).toMatchObject({intro:"I handle room questions.",introBy:"owner",introAt:1000,revision:1});
  const room=(await w.r.call(w.a,"POST","/hub/v1/rooms",{exposureId:w.e.id,grantId:w.grant.id})).json.room;
  expect((await w.r.call(w.a,"GET",`/hub/v1/rooms/${room.id}`)).json.room.agent.intro).toBe(mine.intro);
  expect(mine.grants[0].revision).toBe(w.grant.revision);
  expect((await w.r.call(w.a,"GET","/hub/v1/exposures")).json.askable[0].exposure.intro).toBe(mine.intro);
  expect(await w.save("forged", 1, w.foreign)).toMatchObject({ ok: false, code: "not-found" });
  expect(await w.save("stale",2)).toMatchObject({ ok: false, code: "conflict" });
  w.advance();expect(await w.save("")).toMatchObject({ ok: true });
  expect((await w.r.call(w.o,"GET","/hub/v1/exposures")).json.mine[0]).toMatchObject({intro:"",introAt:2000});
});
it("counts visible graphemes, normalises to a single plain-text line, and refuses 51",async()=>{
  const w=await world(),family="👨‍👩‍👧‍👦";
  expect(await w.save(family.repeat(50))).toMatchObject({ ok: true });
  expect(await w.save(family.repeat(51))).toMatchObject({ ok: false, code: "invalid" });
  expect(await w.save("  cafe\u0301\n\t@Guide\u001b  ")).toMatchObject({ ok: true });
  expect((await w.r.call(w.o,"GET","/hub/v1/exposures")).json.mine[0].intro).toBe("café @Guide");
  expect(await w.save({text:"bad"})).toMatchObject({ ok: false, code: "invalid" });
});
