/** The actual asker HTTP projection, after both strict wire codecs and the normal receipt transaction. */
import {randomUUID} from "node:crypto";
import {expect,it} from "vitest";
import {s3bRig} from "./helpers/hub-s3b-rig.js";
import {encodeMemberFrame,encodeServerFrame,parseMemberFrame,parseServerFrame} from "../src/hub/protocol.js";
import {HUB_NO_REPLY_RECEIPT_CAPABILITY} from "../src/hub/receipt-reason.js";
import {sha256} from "../src/hub/identity.js";

it("M3949 the asker receives the neutral no-reply reason after a wire receipt, exactly once",async()=>{
 const r=await s3bRig();
 try{
  const owner=r.addPerson("owner","Owner");r.addPerson("asker","Asker");
  const fleetId=randomUUID(),exposureId=randomUUID(),link=r.link(fleetId,owner,1,[HUB_NO_REPLY_RECEIPT_CAPABILITY]);
  await r.http.receive(r.frame("exposure.snapshot",{revision:1,exposures:[{id:exposureId,fleetId,owner,displayName:"Synthetic",revision:1,state:"published",dataViewId:"agent",allowedTools:[],policyDigest:"b".repeat(64)}]},link) as never,link);
  const o=await r.signIn("owner"),a=await r.signIn("asker");
  const granted=await r.call(o,"POST","/hub/v1/grants",{exposureId,exposureRevision:1,login:"asker",days:7});expect(granted.status).toBe(200);
  const opened=await r.call(a,"POST","/hub/v1/rooms",{exposureId,grantId:granted.json.grant.id});expect(opened.status).toBe(200);
  const text="A synthetic question",asked=await r.call(a,"POST",`/hub/v1/rooms/${opened.json.room.id}/messages`,{text,idempotencyKey:randomUUID()});expect(asked.status).toBe(200);
  const receipt={messageId:asked.json.id,contentDigest:sha256(text),stage:"failed" as const,sequence:1,at:Date.now(),reasonCode:"finished-without-answer"};
  const frame=r.frame("receipt",receipt,link),wire=parseMemberFrame(encodeMemberFrame(frame));
  const reply=await r.http.receive(wire as never,link);expect(reply).toBeTruthy();
  expect(parseServerFrame(encodeServerFrame(reply!))).toMatchObject({type:"receipt",payload:receipt});
  await r.http.receive(wire as never,link);
  const page=await r.call(a,"GET",`/hub/v1/rooms/${opened.json.room.id}/messages`);expect(page.status).toBe(200);
  expect(page.json.entries.find((e:any)=>e.messageId===asked.json.id).receipt).toMatchObject({stage:"failed",reasonCode:"finished-without-answer"});
  expect(r.db.prepare("SELECT count(*) AS n FROM hub_receipts WHERE message_id=?").get(asked.json.id)).toEqual({n:1});
 }finally{await r.close();}
});
