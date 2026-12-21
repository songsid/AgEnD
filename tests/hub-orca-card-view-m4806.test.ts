// M-4806 (#5496): the person's AI-apps read says whether My AI apps shows the external-agent card: externalAgents is
// true only while the administrator allows external agents (the gateway switch) and this person may connect apps.
import {afterEach,expect,it} from "vitest";
import {s3bRig} from "./helpers/hub-s3b-rig.js";

let rig:Awaited<ReturnType<typeof s3bRig>>|undefined;
afterEach(async()=>{await rig?.close();rig=undefined;});

it("externalAgents follows the admin's switch and the person's app permission",async()=>{
  const r=rig=await s3bRig();r.addPerson("one","Owner");r.addPerson("two","Other");
  const admin=await r.signIn("admin"),one=await r.signIn("one"),two=await r.signIn("two");
  const view=async(who:typeof one)=>{const out=await r.call(who,"GET","/hub/v1/me/ai-apps");expect(out.status).toBe(200);return {available:out.json.available,externalAgents:out.json.externalAgents,address:out.json.address};};
  const set=async(patch:Record<string,unknown>)=>{const now=(await r.call(admin,"GET","/hub/v1/admin/ai-apps")).json;
    const out=await r.call(admin,"PATCH","/hub/v1/admin/ai-apps",{...now,...patch});expect(out.status).toBe(200);};
  await set({enabled:true,everyone:true});
  const off=await view(one);
  expect([off.available,off.externalAgents]).toEqual([true,false]);
  expect(off.address).toMatch(/^https?:\/\/[^/]+\/mcp$/);
  await set({gateway:true});
  expect(await view(one)).toMatchObject({available:true,externalAgents:true});
  // Apps narrowed to nobody (a selected audience with no one in it): no permission, so no card, whatever the switch.
  await set({everyone:false,subjects:[]});
  expect(await view(two)).toMatchObject({available:false,externalAgents:false});
  await set({everyone:true,gateway:false});
  expect(await view(one)).toMatchObject({available:true,externalAgents:false});
});
