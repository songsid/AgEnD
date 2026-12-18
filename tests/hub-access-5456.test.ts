import { it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { hubPreviewRig } from "./helpers/hub-preview-rig.js";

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
