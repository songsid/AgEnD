/** Real private TLS/WSS and mounted member composition; synthetic directory and inert agent only. */
import {createPrivateKey,randomBytes,randomUUID} from "node:crypto";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {expect,it,vi} from "vitest";
import {hubRig,publishAgentWithSharingPolicy} from "./helpers/hub-rig.js";
import {createHubMemberFactory} from "../src/hub/compose/member.js";
import {MEMBER_COMPONENTS} from "../src/hub/runtime.js";
import {HUB_OPTIONAL_CAPABILITIES} from "../src/hub/protocol.js";
import {HUB_NO_REPLY_RECEIPT_CAPABILITY} from "../src/hub/receipt-reason.js";
import {operationDigest,sha256,signAsker,signQuestionSource} from "../src/hub/identity.js";
import type {HubMemberExposureApi} from "../src/hub/member/exposure-api.js";
import type {HubRepresentativeDelivery} from "../src/hub/representative.js";
import type {HubReceipt,HubQuestion} from "../src/hub/types.js";

it.each([true,false])("M3949 publish a second share mid-session, finish it, then deliver and answer another question (new reason offered=%s)",async offered=>{
 const r=await hubRig({serverCapabilities:[...HUB_OPTIONAL_CAPABILITIES,...(offered?[HUB_NO_REPLY_RECEIPT_CAPABILITY]:[])]});
 let service:Awaited<ReturnType<ReturnType<typeof createHubMemberFactory>>>|undefined;
 try{
  const profile=await r.pair();let api:HubMemberExposureApi|null=null;
  let ended:((agent:string,cid:string|null)=>void)|null=null,delivered:((agent:string,cid:string)=>void)|null=null,reports:any;
  const inputs:HubRepresentativeDelivery[]=[],receipts:HubReceipt[]=[],links:string[]=[],logs:string[]=[];let reconciles=0,currentEpoch=0;
  const questions=new Map<string,HubQuestion>();
  r.setReceive(async(frame,link)=>{
   currentEpoch=link.linkEpoch;
   const common={v:1 as const,requestId:frame.requestId,linkEpoch:link.linkEpoch};
   if(frame.type==="reconcile"){reconciles++;return{...common,type:"reconcile",payload:{receipts:[],nextReceiptSequence:0,more:false}};}
   if(frame.type==="exposure.snapshot")return;
   if(frame.type==="receipt"){receipts.push(frame.payload);return{...common,type:"receipt",payload:frame.payload};}
   if(frame.type==="authorize.request")return{...common,type:"authorize.result",payload:{ok:true,lease:{decisionId:randomUUID(),messageId:frame.payload.messageId,operationId:frame.payload.operationId,phase:frame.payload.phase,operationDigest:operationDigest(frame.payload),exposureRevision:1,revocationVersion:r.store.readVersion().revocationVersion,linkEpoch:link.linkEpoch,expiresAt:Date.now()+4000}}};
   if(frame.type==="answer")return{...common,type:"receipt",payload:{messageId:frame.payload.messageId,contentDigest:questions.get(frame.payload.messageId)!.identity.contentDigest,stage:"answered",sequence:1,at:Date.now()}};
  });
  const create=createHubMemberFactory({home:r.memberHome,components:MEMBER_COMPONENTS,boundHub:()=>r.identity.hubId,
   agents:()=>["first","second"].map(name=>({name,display:name})),
   representative:{agentToken:name=>sha256(name),deliver:async input=>{if(!await input.beforeInput())return false;inputs.push(input);return true;},
    attachReports:fn=>{reports=fn;},attachQuestionEnded:fn=>{ended=fn;},attachQuestionDelivered:fn=>{delivered=fn;}},
   attachExposures:value=>{api=value;},attachAttention:()=>{},pokeAttention:()=>{},linkState:state=>{links.push(state);},notice:()=>{},report:()=>{},log:(_level,label)=>{logs.push(label);}});
  service=await create({enabled:true},()=>true);await service.start();
  await vi.waitFor(()=>expect(links).toContain("online"));
  const publish=async(agent:string)=>{
   const view=publishAgentWithSharingPolicy(api!,agent);
   await vi.waitFor(()=>expect(r.received.some(f=>f.type==="exposure.snapshot"&&f.payload.exposures.some(e=>e.id===view.exposureId))).toBe(true));
   return view.exposureId!;
  };
  const first=await publish("first");
  const ask=async(exposureId:string,text:string)=>{
   const key=createPrivateKey(readFileSync(join(r.root,"hub/keys/issuer-key.pem"))),now=Date.now(),q:HubQuestion={text,identity:signAsker({v:1,issuer:r.identity.hubId,issuerKeyId:r.identity.issuerKeyId,messageId:randomUUID(),asker:r.owner,owner:r.owner,destinationFleetId:profile.fleetId,exposureId,roomId:randomUUID(),grantId:randomUUID(),grantRevision:1,exposureRevision:1,revocationVersion:r.store.readVersion().revocationVersion,contentDigest:sha256(text),issuedAt:now,expiresAt:now+120000,nonce:randomBytes(32).toString("hex")},key)};
   questions.set(q.identity.messageId,q);
   const epoch=currentEpoch;
   await r.server.send(profile.fleetId,{v:1,type:"question",requestId:randomUUID(),linkEpoch:epoch,payload:{...q,source:signQuestionSource(q.identity,"hub-web",key)}});
   await vi.waitFor(()=>expect(inputs.some(i=>i.acceptedHubRequest?.messageId===q.identity.messageId)).toBe(true));
   const input=inputs.find(i=>i.acceptedHubRequest?.messageId===q.identity.messageId)!;
   delivered!(input.agent,input.correlationId);
   await vi.waitFor(()=>expect(receipts.some(v=>v.messageId===q.identity.messageId&&v.stage==="delivered")).toBe(true));
   return input;
  };
  const q0=await ask(first,"initial answered question");
  expect(await reports({caller:q0.agent,correlationId:q0.correlationId,text:"initial answer"})).toMatchObject({ok:true});
  const second=await publish("second");
  const q1=await ask(second,"new share ends without answering");ended!(q1.agent,q1.correlationId);
  await vi.waitFor(()=>expect(receipts.some(v=>v.messageId===q1.acceptedHubRequest!.messageId&&v.stage==="failed")).toBe(true));
  expect(receipts.find(v=>v.messageId===q1.acceptedHubRequest!.messageId&&v.stage==="failed")?.reasonCode).toBe(offered?"finished-without-answer":undefined);
  const q2=await ask(first,"later question after the other share failed");
  expect(await reports({caller:q2.agent,correlationId:q2.correlationId,text:"later exact answer"})).toMatchObject({ok:true});
  await vi.waitFor(()=>expect(receipts.some(v=>v.messageId===q2.acceptedHubRequest!.messageId&&v.stage==="answered")).toBe(true));
  expect(inputs.map(i=>i.acceptedHubRequest!.messageId)).toEqual([q0,q1,q2].map(i=>i.acceptedHubRequest!.messageId));
  expect(reconciles).toBe(1);expect(links.filter(s=>s==="online")).toHaveLength(1);
  expect(logs).not.toContain("Hub receipts wait for the next handshake");
 }finally{await service?.close();await r.close();}
},10000);

it("M3949 an invalid local frame is diagnosed as a protocol bug, not authorization unavailable",async()=>{
 const logs:Array<{label:string;meta:unknown}>=[];
 const r=await hubRig({clientLog:(_level,label,meta)=>{logs.push({label,meta});}});
 try{
  await r.pair();r.setReceive(async(frame,link)=>{
   const common={v:1 as const,requestId:frame.requestId,linkEpoch:link.linkEpoch};
   if(frame.type==="reconcile")return{...common,type:"reconcile",payload:{receipts:[],nextReceiptSequence:0,more:false}};
   if(frame.type==="receipt")return{...common,type:"receipt",payload:frame.payload};
  });
  const c=r.client();await c.value.start();const link=c.state.link!;
  const frame={v:1 as const,type:"receipt" as const,requestId:randomUUID(),linkEpoch:link.linkEpoch,payload:{messageId:randomUUID(),contentDigest:sha256("metadata"),stage:"failed" as const,sequence:1,at:Date.now(),reasonCode:"not-a-wire-code"}};
  await expect(link.exchange(frame,"receipt")).rejects.toMatchObject({code:"invalid"});
  expect(logs).toContainEqual({label:"Hub outbound frame schema refused",meta:{code:"invalid"}});
  const {reasonCode:_,...plain}=frame.payload;
  expect(await link.exchange({...frame,requestId:randomUUID(),payload:plain},"receipt")).toMatchObject({type:"receipt",payload:plain});
  expect(c.state.holds).toEqual([]);expect(c.state.syncs).toBe(1);
 }finally{await r.close();}
});
