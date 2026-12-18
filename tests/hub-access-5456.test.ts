import { personKeyString } from "../src/hub/identity.js";
import { it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { hubPreviewRig } from "./helpers/hub-preview-rig.js";
import { afterEach, vi } from "vitest";
import { DAY, world, rigs, groupRoom } from "./helpers/hub-owner-manage-world.js";
import { HubCore } from "../src/hub/http/core.js";
import { HubProtocolError } from "../src/hub/validation.js";
import { deriveNeedsYou } from "../src/needs-you.js";
import { hubWelcomeCapabilities } from "../src/hub/server.js";
import { HUB_ACCESS_NOTICE_CAPABILITY, parseServerFrame } from "../src/hub/protocol.js";

const path = "/hub/v1/access-requests";
it("only an owner can turn a person request into grants, atomically", async () => {
  const rig = await hubPreviewRig();
  try {
    const { owner, asker, other, exposureId } = await rig.htmlWorld("demo");
    const key = rig.people.get("owner")!.person.key;
    const submit = (need: string) => rig.call(other, "POST", path, { owner:key, days:7, need });
    const page = () => rig.call(other,"POST","/hub/v1/person",{person:key});
    expect((await submit("x".repeat(1001))).status).toBe(400);
    expect((await submit("  ")).status).toBe(400);
    const first = await submit("check my draft");
    expect(first.status).toBe(200);
    expect((await submit("again")).status).toBe(409);
    const decision = path+"/"+first.json.id;
    expect((await rig.call(asker,"GET",path)).json.requests).toEqual([]);
    expect((await rig.call(owner,"GET",path)).json.requests).toMatchObject([{need:"check my draft",state:"pending"}]);
    const agents = [{id:exposureId,revision:1}];
    const allow = { action:"allow", agents, days:30 };
    expect((await rig.call(asker,"POST",decision,allow)).status).not.toBe(200);
    expect((await rig.call(owner,"POST",decision,{...allow,agents:[...agents,{id:randomUUID(),revision:1}]})).status).not.toBe(200);
    expect((await page()).json).toMatchObject({agents:[],accessRequest:{state:"pending"}});
    expect((await rig.call(owner,"POST",decision,allow)).status).toBe(200);
    expect((await page()).json.agents).toEqual([{id:exposureId,name:"Atlas"}]);
    expect((await rig.call(owner,"POST",decision,allow)).status).not.toBe(200);
    expect((await rig.call(other,"GET",path)).json.requests).toMatchObject([{state:"allowed",agents:["Atlas"]}]);
    const next = await submit("second need");
    expect((await rig.call(owner,"POST",path+"/"+next.json.id,{action:"decline"})).status).toBe(200);
    expect((await submit("retry")).status).toBe(409);
    expect((await page()).json.accessRequest.reason).toBe("cooldown");
  } finally { await rig.close(); }
},30000);

afterEach(async () => {
  vi.restoreAllMocks();
  for (const r of rigs.splice(0)) await r.close();
});

it("notifies only the negotiating owner's Fleet, and clears after granting two agents for the chosen duration", async () => {
  const w = await world(), r = w.r;
  const reader = await r.signIn("reader"), owner = await r.signIn("owner");
  const caps = ["welcome-caps-v1", HUB_ACCESS_NOTICE_CAPABILITY];
  expect(hubWelcomeCapabilities(caps,["welcome-caps-v1"])).not.toContain(HUB_ACCESS_NOTICE_CAPABILITY);
  r.http.memberReady!(r.link(w.fleetId,w.owner,1,caps));
  r.http.memberReady!(w.link2);
  const other = r.link(randomUUID(),r.people.get("second")!.key,1,caps);
  r.http.memberReady!(other);
  r.sent.length = 0;
  const result = await r.call(reader,"POST",path,{owner:w.owner,days:1,need:"Private content"});
  expect(result.status).toBe(200);
  const id = result.json.id;
  const frames = () => r.sent.filter(s=>s.frame.type==="access.pending");
  expect(frames()).toMatchObject([{fleetId:w.fleetId,frame:{payload:{first:{id,since:w.now()}}}}]);
  expect(JSON.stringify(frames())).not.toContain("Private content");
  expect(parseServerFrame(JSON.stringify(frames()[0].frame)).type).toBe("access.pending");
  const url = "https://hub.example.test/ui/hub?view=notices&request="+id;
  expect(deriveNeedsYou({prompts:[],instances:[],deliveries:[],ownerOf:()=>undefined,hubAccess:{id,since:w.now(),url}}))
    .toMatchObject([{type:"hub",instance:"",reason:"hub_access",hubAccessUrl:url}]);
  const approve = (revision:number) => r.call(owner,"POST",path+"/"+id,{action:"allow",days:90,
    agents:[{id:w.e1,revision:1},{id:w.e2,revision}]});
  expect((await approve(2)).status).toBe(409);
  expect(r.db.prepare("SELECT * FROM hub_grants").all()).toEqual([]);
  expect((await approve(1)).status).toBe(200);
  expect(r.db.prepare("SELECT expires_at FROM hub_grants WHERE subject_kind='person' AND state='active'").all())
    .toEqual([{expires_at:w.now()+90*DAY},{expires_at:w.now()+90*DAY}]);
  expect(frames().at(-1)).toMatchObject({fleetId:w.fleetId,frame:{payload:{first:null}}});
});

it("enforces group permission, a five-request cap, expiry, and a full day after decline", async () => {
  const w = await world(), r = w.r;
  const owners = Array.from({length:6},(_,i)=>r.addPerson("user"+i,"User "+i));
  const send = async (owner = w.owner) => r.call(await r.signIn("reader"),"POST",path,{owner,need:"x",days:7});
  vi.spyOn(HubCore.prototype,"groupAsker").mockRejectedValueOnce(new HubProtocolError("denied"));
  expect((await send()).status).toBe(403);
  expect(r.db.prepare("SELECT * FROM hub_access_requests").all()).toEqual([]);
  for (const owner of owners.slice(0,5)) expect((await send(owner)).status).toBe(200);
  expect((await send(owners[5])).status).not.toBe(200);
  w.advance(14*DAY);
  const first = await send();
  expect(first.status).toBe(200);
  const answer = await r.call(await r.signIn("owner"),"POST",path+"/"+first.json.id,{action:"decline"});
  expect(answer.status).toBe(200);
  w.advance(DAY-1); expect((await send()).status).toBe(409);
  w.advance(1); expect((await send()).status).toBe(200);
});

it("checks the requester and target before writing, including after the directory read", async () => {
  const w = await world(), r = w.r, reader = await r.signIn("reader");
  const send = (owner = w.owner, days = 7) => r.call(reader, "POST", path, { owner, need: "Review", days });
  expect((await send(w.owner, 2)).status).toBe(400);
  expect((await send(r.people.get("reader")!.key)).status).toBe(400);
  r.setEligible("owner", false);
  expect((await send()).status).toBe(404);
  r.setEligible("owner", true);
  const context = HubCore.prototype.groupContext;
  vi.spyOn(HubCore.prototype, "groupContext").mockImplementationOnce(function (this: HubCore, ctx) {
    const scope = context.call(this, ctx);
    // End this request after the directory read has acquired its own fence.
    ctx.isCurrent = () => false;
    return scope;
  });
  expect((await send()).status).not.toBe(200);
  expect(r.db.prepare("SELECT * FROM hub_access_requests").all()).toEqual([]);
});

it("restricts both decisions to the owner and checks current recipients and exposures before granting", async () => {
  const w = await world(), r = w.r;
  const reader = await r.signIn("reader"), owner = await r.signIn("owner"), third = await r.signIn("second");
  const asked = await r.call(reader, "POST", path, { owner: w.owner, need: "Check", days: 7 });
  const route = path + "/" + asked.json.id;
  for (const actor of [reader, third]) {
    expect((await r.call(actor, "POST", route, { action: "decline" })).status).toBe(404);
  }
  const allow = (days = 7) => r.call(owner, "POST", route, { action: "allow", agents: [{ id: w.e1, revision: 1 }], days });
  expect((await allow(2)).status).toBe(400);
  vi.spyOn(HubCore.prototype, "lookupGrantRecipient").mockResolvedValueOnce(r.people.get("second")!.key);
  expect((await allow()).status).toBe(409);
  vi.spyOn(HubCore.prototype, "groupExposure").mockRejectedValueOnce(new HubProtocolError("denied"));
  expect((await allow()).status).toBe(403);
  const update = r.db.prepare("UPDATE hub_exposures SET state=?,owner=? WHERE id=?");
  update.run("withdrawn", personKeyString(w.owner), w.e1);
  expect((await allow()).status).toBe(409);
  update.run("published", personKeyString(r.people.get("second")!.key), w.e1);
  expect((await allow()).status).toBe(404);
  expect(r.db.prepare("SELECT * FROM hub_grants").all()).toEqual([]);
  expect(r.db.prepare("SELECT state FROM hub_access_requests").get()).toEqual({ state: "pending" });
});

it("re-resolves the owner when room membership changes during directory lookup", async () => {
  const w = await world(), r = w.r;
  const room = groupRoom(w, "Review"), member = randomUUID();
  const reader = await r.signIn("reader");
  r.db.prepare("INSERT INTO hub_room_members(id,room_id,kind,subject,role,joined_sequence) VALUES(?,?,'person',?,'member',0)")
    .run(member, room, personKeyString(w.owner));
  const lookup = r.directory.checkEligibility.bind(r.directory);
  vi.spyOn(r.directory, "checkEligibility").mockImplementation(async key => {
    const result = await lookup(key);
    if (personKeyString(key) === personKeyString(w.owner))
      r.db.prepare("DELETE FROM hub_room_members WHERE id=?").run(member);
    return result;
  });
  const result = await r.call(reader, "POST", path, { room, member, need: "Review", days: 7 });
  expect(result.status).toBe(404);
  expect(r.db.prepare("SELECT * FROM hub_access_requests").all()).toEqual([]);
});
