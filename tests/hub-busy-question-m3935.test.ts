/** Isolated real TLS/WSS + member journal; inert outbox, never a live Fleet or native CLI. */
import Database from "better-sqlite3";
import { createPrivateKey, randomBytes, randomUUID } from "node:crypto";
import { chmodSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { hubRig } from "./helpers/hub-rig.js";
import { HubMemberClient, type HubMemberLink } from "../src/hub/client.js";
import { HubMemberJournal, migrateHubMemberJournal } from "../src/hub/member-journal.js";
import { HubMemberAdmissionAdapter } from "../src/hub/admission.js";
import { HubFileVersionFloor } from "../src/hub/version-floor.js";
import { createMemberReceive } from "../src/hub/compose/member.js";
import { operationDigest, sha256, signAsker } from "../src/hub/identity.js";
import type { HubQuestion } from "../src/hub/types.js";

type Scenario={name:string;skew:number;failures:number;reason?:string;expected:"queued"|"failed"|"rejected";expiresMs?:number;clockRefusal?:"expired"|"future";cancel?:"close"|"revoke"|"replace";duplicate?:boolean;other?:boolean;dropFirst?:boolean;overflow?:"count"|"bytes"};
const scenarios:Scenario[]=[
 {name:"incoming question count stays bounded at32",skew:0,failures:0,expected:"queued",overflow:"count"},
 {name:"incoming question bytes stay bounded at1MiB",skew:0,failures:0,expected:"queued",overflow:"bytes"},
 {name:"busy second ask with Hub ahead300ms",skew:300,failures:0,expected:"queued"},
 {name:"busy second ask with Fleet ahead300ms",skew:-300,failures:0,expected:"queued"},
 {name:"transient refusal retries locally without disturbing another input",skew:0,failures:1,expected:"queued",other:true},
 {name:"exchange timeout on a current link retries only the question",skew:0,failures:0,expected:"queued",dropFirst:true},
 {name:"retry exhaustion becomes an asker-visible failed receipt",skew:0,failures:3,expected:"failed"},
 {name:"permanent revocation becomes a rejected receipt without retry",skew:0,failures:3,reason:"revoked",expected:"rejected"},
 {name:"Fleet clock ahead over5s fails only that question",skew:-6000,failures:0,expected:"failed",clockRefusal:"expired"},
 {name:"1.5s inside the new future allowance queues the question",skew:1500,failures:0,expected:"queued"},
 {name:"2.5s outside the new future allowance fails only that question",skew:2500,failures:0,expected:"failed",clockRefusal:"future"},
 {name:"question expiry stops a pending retry",skew:0,failures:3,expected:"failed",expiresMs:500},
 {name:"close cancels the question retry",skew:0,failures:3,expected:"failed",cancel:"close"},
 {name:"revocation cancels the old-version retry",skew:0,failures:3,expected:"failed",cancel:"revoke"},
 {name:"replacement cancels the old-binding retry",skew:0,failures:3,expected:"failed",cancel:"replace"},
 {name:"duplicate question frames keep exactly one outbox input",skew:200,failures:0,expected:"queued",duplicate:true},
];
it.each(scenarios)("M3935 $name", async scenario => {
  const r=await hubRig();let client:HubMemberClient|undefined,db:Database.Database|undefined;
  let block=false;let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});
  try {
    const profile=await r.pair(),exposureId=randomUUID(),otherExposureId=randomUUID(),roomId=randomUUID(),grantId=randomUUID();
    db=new Database(join(r.memberHome,"busy.sqlite"));chmodSync(join(r.memberHome,"busy.sqlite"),0o600);migrateHubMemberJournal(db);
    db.exec("CREATE TABLE inert_outbox(source TEXT PRIMARY KEY,id TEXT NOT NULL)");
    const floor=new HubFileVersionFloor(r.memberHome,"floors/busy-journal");floor.initialize();
    const journal=new HubMemberJournal(db,{hubId:r.identity.hubId,encryptionKey:randomBytes(32),floor,outbox:{
      insert(database,_q,source){const id=randomUUID();database.prepare("INSERT INTO inert_outbox VALUES(?,?)").run(source,id);return id;},
      lookup(database,_q,source){return(database.prepare("SELECT id FROM inert_outbox WHERE source=?").get(source)as{id:string}|undefined)?.id??null;}
    }});journal.initialize();
    const stage=(id:string)=>{const row=db!.prepare("SELECT value FROM hub_member_messages WHERE message_id=?").get(id)as{value:string}|undefined;return row?JSON.parse(row.value).stage:undefined;};
    let link!:HubMemberLink,hubAheadMs=0,target="";const holds:string[]=[];const questionHolds:string[]=[];
    const requests:Array<{messageId:string;operationId:string;requestId:string;phase:string}>=[],issued=new Map<string,string>(),clockLogs:Array<Record<string,unknown>>=[];
    r.setReceive(async(frame,context)=>{
      const common={v:1 as const,requestId:frame.requestId,linkEpoch:context.linkEpoch};
      if(frame.type==="reconcile")return{...common,type:"reconcile",payload:{receipts:[],nextReceiptSequence:0,more:false}};
      if(frame.type==="receipt")return{...common,type:"receipt",payload:frame.payload};
      if(frame.type!=="authorize.request")throw Error("unexpected fixture operation");
      requests.push({messageId:frame.payload.messageId,operationId:frame.payload.operationId,requestId:frame.requestId,phase:frame.payload.phase});
      if(frame.payload.messageId===target&&scenario.dropFirst&&requests.filter(x=>x.messageId===target).length===1)return;
      if(frame.payload.messageId===target&&requests.filter(x=>x.messageId===target).length<=scenario.failures)
        return{...common,type:"authorize.result",payload:{ok:false,reasonCode:scenario.reason??"unavailable"}};
      const lease={decisionId:randomUUID(),messageId:frame.payload.messageId,
        operationId:frame.payload.operationId,phase:frame.payload.phase,operationDigest:operationDigest(frame.payload),
        exposureRevision:frame.payload.exposureRevision,revocationVersion:r.store.readVersion().revocationVersion,linkEpoch:context.linkEpoch,
        expiresAt:Date.now()+hubAheadMs+5000};
      issued.set(lease.decisionId,JSON.stringify(lease));
      return{...common,type:"authorize.result",payload:{ok:true,lease}};
    });
    let admission!:HubMemberAdmissionAdapter;
    const receive=createMemberReceive({admission:{admit:q=>admission.admit(q),fence:q=>admission.fence(q),rejectAdmission:(q,stage)=>admission.rejectAdmission(q,stage)},journal,live:()=>true,log:()=>{}});
    client=new HubMemberClient({home:r.memberHome,hubId:r.identity.hubId,memberOrigin:r.memberOrigin,current:()=>true,
      now:()=>Date.now(),random:()=>0,hold:code=>holds.push(code),receive:async(frame,view)=>{if(block&&frame.type==="question")await gate;if(view.current())await receive(frame,view);},
      log:(_level,label,meta)=>{if(label==="Hub lease clock bound refused")clockLogs.push(meta??{});},
      reconcile:async current=>{link=current;await current.exchange({v:1,type:"reconcile",requestId:randomUUID(),linkEpoch:current.linkEpoch,payload:{afterReceiptSequence:0,messages:[]}},"reconcile");}
    });
    admission=new HubMemberAdmissionAdapter({journal,transport:client,binding:()=>({profile,linkEpoch:link.linkEpoch,revocationVersion:link.revocationVersion,current:()=>link.current()}),
      exposure:id=>({id,fleetId:profile.fleetId,owner:r.owner,displayName:"inert shared agent",revision:1,state:"published",dataViewId:"none",allowedTools:[],policyDigest:"a".repeat(64)}),fenceLocal:()=>{},hold:(_id,reason)=>questionHolds.push(reason)});
    await client.start();
    const question=(expiresMs=120000,text="synthetic question",agentId=exposureId):HubQuestion=>{const now=Date.now();return{text,identity:signAsker({v:1,issuer:r.identity.hubId,issuerKeyId:r.identity.issuerKeyId,
      messageId:randomUUID(),asker:r.owner,owner:r.owner,destinationFleetId:profile.fleetId,exposureId:agentId,roomId,grantId,grantRevision:1,exposureRevision:1,
      revocationVersion:link.revocationVersion,contentDigest:sha256(text),issuedAt:now,expiresAt:now+expiresMs,nonce:randomBytes(32).toString("hex")},createPrivateKey(readFileSync(join(r.root,"hub/keys/issuer-key.pem"))))};};
    const first=question(120000,"Other agent already in flight",otherExposureId);await r.server.send(profile.fleetId,{v:1,type:"question",requestId:randomUUID(),linkEpoch:link.linkEpoch,payload:first});
    await vi.waitFor(()=>expect(stage(first.identity.messageId)).toBe("queued"));
    const firstLink=link,begin={messageId:first.identity.messageId,operationId:randomUUID(),exposureRevision:1,phase:"begin" as const};
    const lease=await client.authorize(begin);journal.markInputIntent(first.identity.messageId,begin,lease,{current:()=>firstLink.current(),linkEpoch:link.linkEpoch,revocationVersion:link.revocationVersion});
    journal.recordEvidence(first.identity.messageId,"delivered");journal.recordEvidence(first.identity.messageId,"consumed");
    // A different agent has an input consumed and awaiting its inert answer.
    // Seed a first ask to this agent too, so the target below is a genuine second ask while it is busy.
    const busy=question();await r.server.send(profile.fleetId,{v:1,type:"question",requestId:randomUUID(),linkEpoch:link.linkEpoch,payload:busy});
    await vi.waitFor(()=>expect(stage(busy.identity.messageId)).toBe("queued"));
    const busyBegin={messageId:busy.identity.messageId,operationId:randomUUID(),exposureRevision:1,phase:"begin" as const};
    journal.markInputIntent(busy.identity.messageId,busyBegin,await client.authorize(busyBegin),{current:()=>firstLink.current(),linkEpoch:link.linkEpoch,revocationVersion:link.revocationVersion});
    journal.recordEvidence(busy.identity.messageId,"delivered");journal.recordEvidence(busy.identity.messageId,"consumed");
    hubAheadMs=scenario.skew;const second=question(scenario.expiresMs);target=second.identity.messageId;
    const send=async(q:HubQuestion)=>r.server.send(profile.fleetId,{v:1,type:"question",requestId:randomUUID(),linkEpoch:link.linkEpoch,payload:q});
    if(scenario.overflow){
      block=true;
      for(let i=0;i<(scenario.overflow==="count"?33:18);i++){
        try{await send(question(120000,scenario.overflow==="bytes"?"x".repeat(60000):"bounded"));}catch{break;}
      }
      await vi.waitFor(()=>expect(holds).toContain("backpressure"));
      release();
      await vi.waitFor(()=>{expect((client as any).queuedWork).toBe(0);expect((client as any).queuedWorkBytes).toBe(0);});
      expect(stage(first.identity.messageId)).toBe("consumed");return;
    }
    await send(second);
    await vi.waitFor(()=>expect(holds.length>0||questionHolds.length>0||stage(target)==="queued").toBe(true),{timeout:scenario.dropFirst?6000:1000});
    expect(holds,"a question-local issue must not take the entire Fleet offline").toEqual([]);
    if(scenario.cancel){
      if(scenario.cancel==="close")await client.close();
      else if(scenario.cancel==="replace")r.server.fenceFleet(profile.fleetId,"replaced");
      else await r.server.send(profile.fleetId,{v:1,type:"revoke",requestId:randomUUID(),linkEpoch:link.linkEpoch,payload:{revocationVersion:link.revocationVersion+1,reasonCode:"revoked",scope:{kind:"grant",grantId:randomUUID()}}});
      await new Promise(resolve=>setTimeout(resolve,1150));
      expect(requests.filter(x=>x.messageId===target)).toHaveLength(1);
      expect(((client as any).questionWork?.size??0)).toBe(0);return;
    }
    if(scenario.other){const third=question();await send(third);await vi.waitFor(()=>expect(stage(third.identity.messageId)).toBe("queued"));}
    if(scenario.duplicate)await send(second);
    await vi.waitFor(()=>expect(stage(target)).toBe(scenario.expected),{timeout:8000});
    expect(firstLink.current()).toBe(true);expect(holds).toEqual([]);
    expect(stage(first.identity.messageId)).toBe("consumed");expect(stage(busy.identity.messageId)).toBe("consumed");
    const calls=requests.filter(x=>x.messageId===target);
    if(scenario.failures||scenario.dropFirst||scenario.clockRefusal){
      expect(new Set(calls.map(x=>x.operationId)).size).toBe(1);
      expect(new Set(calls.map(x=>x.requestId)).size).toBe(calls.length);
      expect(calls.length).toBe(scenario.expected==="rejected"||scenario.expiresMs?1:scenario.expected==="failed"?3:2);
    }
    if(scenario.expected!=="queued"){
      await vi.waitFor(()=>expect(r.received.some(f=>f.type==="receipt"&&f.payload.messageId===target&&f.payload.stage===scenario.expected)).toBe(true));
      expect((db.prepare("SELECT count(*) AS n FROM inert_outbox").get()as{n:number}).n).toBe(2);
    }else{
      expect((db.prepare("SELECT count(*) AS n FROM inert_outbox").get()as{n:number}).n).toBe(scenario.other?4:3);
      // The old-Hub fixture returns its unmodified lease; all phases keep the exact issued values.
      for(const phase of ["begin","release-answer"]as const){
        const scope={messageId:target,operationId:randomUUID(),exposureRevision:1};
        const req=phase==="release-answer"?{...scope,phase,answer:{answerId:randomUUID(),contentDigest:sha256("inert answer")}}:{...scope,phase};
        const value=await client.authorize(req);
        expect(JSON.parse(issued.get(value.decisionId)!)).toEqual(value);
      }
    }
    if(scenario.clockRefusal){
      expect(clockLogs).toHaveLength(3);
      for(const log of clockLogs)expect(log).toEqual({bound:scenario.clockRefusal,expiresOffsetMs:expect.any(Number),maximumFutureMs:7000});
      hubAheadMs=0;
      const next=question();
      await send(next);
      await vi.waitFor(()=>expect(stage(next.identity.messageId)).toBe("queued"));
      expect(firstLink.current()).toBe(true);
      expect(holds).toEqual([]);
    }else{
      expect(clockLogs).toEqual([]);
    }
    await vi.waitFor(()=>expect(((client as any).questionWork?.size??0)).toBe(0));
  } finally {release();await client?.close();db?.close();await r.close();}
},10000);
