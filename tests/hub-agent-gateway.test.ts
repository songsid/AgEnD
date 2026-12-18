import {afterEach,expect,it} from "vitest";
import {randomUUID,createHash} from "node:crypto";
import {once} from "node:events";
import WebSocket from "ws";
import {s3bRig} from "./helpers/hub-s3b-rig.js";
import {HubCore} from "../src/hub/http/core.js";
import {HubSessions} from "../src/hub/sessions.js";
import type {IncomingMessage} from "node:http";
import {HubMcpAuth,GATEWAY_SCOPES,GATEWAY_PATH} from "../src/hub/mcp/auth.js";
import {HubMcpPolicy} from "../src/hub/mcp/policy.js";
import {personKeyString} from "../src/hub/identity.js";
import {required} from "../src/hub/gateway/frames.js";

let rig:Awaited<ReturnType<typeof s3bRig>>|undefined;
afterEach(async()=>{await rig?.close();rig=undefined;});

it("delivers only structured mentions, checks approval again at release, and accepts one inert answer",async()=>{
  const r=rig=await s3bRig(), owner=r.addPerson("one","Owner");
  const admin=await r.signIn("admin"),browser=await r.signIn("one");
  const core=new HubCore(r.httpDeps,r.sql);
  const policy=new HubMcpPolicy(core,()=>{}),auth=new HubMcpAuth(core,policy);
  const settings=await r.call(admin,"GET","/hub/v1/admin/ai-apps");
  expect((await r.call(admin,"PATCH","/hub/v1/admin/ai-apps",{...settings.json,enabled:true,gateway:true})).status).toBe(200);
  const redirect_uri="http://127.0.0.1:43123/callback",code_verifier="v".repeat(43),resource=auth.gatewayResource;
  const {client_id}=auth.register({client_name:"Example",redirect_uris:[redirect_uri]});
  const {request}=auth.begin({client_id,redirect_uri,resource,code_challenge_method:"S256",response_type:"code",
    code_challenge:createHash("sha256").update(code_verifier).digest("base64url"),scope:GATEWAY_SCOPES.join(" "),
    agents:JSON.stringify([{name:"Helper",ref:"one",tool:"Orca"}])});
  const ctx=new HubSessions(core).context({headers:{cookie:browser.cookie}} as IncomingMessage);
  const code=new URL(await auth.approve(ctx,request,GATEWAY_SCOPES,["one"])).searchParams.get("code");
  const token=await auth.exchangeCode({client_id,redirect_uri,resource,code,code_verifier});
  const agentId=(token.agents![0] as {id:string}).id;
  const room=(await r.call(admin,"POST","/hub/v1/rooms",{name:"Group",people:[personKeyString(owner)]})).json.room.id;
  const path=`/hub/v1/rooms/${room}`;
  const patch=(allow:boolean)=>({external:{id:agentId,allow}});
  const post=(text:string,mentions:string[])=>r.call(admin,"POST",path+"/messages",{text,mentions,idempotencyKey:randomUUID()});
  expect((await post("@Helper hello",[agentId])).status).toBe(400);
  expect((await r.call(browser,"PATCH",path,patch(true))).status).not.toBe(200);
  expect((await r.call(admin,"PATCH",path,patch(true))).status).toBe(200);
  expect((await post("@all hello",["all"])).status).toBe(200);
  await post("@Helper hello",[]);
  await post("untargeted",[agentId]);
  expect(r.db.prepare("SELECT id FROM hub_gateway_questions").all()).toHaveLength(0);

  r.server.on("upgrade",(req,socket,head)=>void r.http.upgradeAgents!(req,socket,head));
  const ws=new WebSocket(r.base.replace("http:","ws:")+GATEWAY_PATH,{headers:{Host:"hub.example.test",Authorization:"Bearer "+token.access_token}});
  await once(ws,"open");
  let linkEpoch=0;
  const receive=async()=>JSON.parse((await once(ws,"message",{signal:AbortSignal.timeout(2000)}))[0].toString());
  const rpc=(type:string,payload:unknown)=>{
    const reply=receive();
    ws.send(JSON.stringify({type,payload,v:1,requestId:randomUUID(),linkEpoch,...(["hello","reconcile"].includes(type)?{}:{agentId})}));
    return reply;
  };
  const welcome=await rpc("hello",{bridgeBootId:randomUUID(),agentIds:[agentId],supportedVersions:[1],capabilities:required});
  expect(welcome.payload.agents).toEqual([{agentId,accepted:true}]);linkEpoch=welcome.linkEpoch;
  expect((await rpc("reconcile",{agentId,pending:[],afterReceiptSequence:0})).type).toBe("reconcile");
  for(const revoke of [false,true]){
    const textIn=revoke?"@Helper hello":"@Helper幫我看";
    const wait=receive();
    expect((await post(textIn,[agentId])).status).toBe(200);
    const ask=await wait;
    expect(ask).toMatchObject({type:"room.ask",agentId,payload:{text:textIn,roomId:room}});
    const messageId=ask.payload.messageId;
    expect((await rpc("authorize.request",{messageId,phase:"admit"})).payload.ok).toBe(true);
    expect((await rpc("receipt",{messageId,stage:"delivered"})).payload.ok).toBe(true);
    const text="@all @Helper inert",digest=createHash("sha256").update(text).digest("hex");
    const {lease}= (await rpc("authorize.request",{messageId,phase:"release-answer",digest})).payload;
    expect(lease).toBeTruthy();
    expect((await rpc("room.answer",{messageId,text:"changed",lease})).type).toBe("error");
    if(revoke)expect((await r.call(admin,"PATCH",path,patch(false))).status).toBe(200);
    expect((await rpc("room.answer",{messageId,text,lease})).type).toBe(revoke?"error":"room.answer-ack");
    expect((await rpc("room.answer",{messageId,text,lease})).type).toBe("error");
  }
  expect(r.db.prepare("SELECT mentions FROM hub_room_posts WHERE author_id=?").all(agentId)).toEqual([{mentions:"[]"}]);
  expect(r.db.prepare("SELECT id FROM hub_gateway_questions").all()).toHaveLength(2);
  ws.terminate();
  // Both room roster wire formats must hide external rows from old receivers.
  expect((await r.call(admin,"PATCH",path,patch(true))).status).toBe(200);
  const fleetId=randomUUID(),exposureId=randomUUID();
  const link=r.link(fleetId,r.admin,1,["welcome-caps-v1","room-ask-v1","room-post-v1","room-members-v2"]);
  const exposure={id:exposureId,fleetId,owner:r.admin,displayName:"Notes",revision:1,state:"published",
    dataViewId:"agent",allowedTools:[],policyDigest:"c".repeat(64)};
  await r.http.receive(r.frame("exposure.snapshot",{revision:1,exposures:[exposure]},link) as never,link);
  expect((await r.call(admin,"POST",path+"/members",{kind:"agent",id:exposureId})).status).toBe(200);
  for(const modern of [false,true]){
    if(modern)(link.features as Set<string>).add("external-agent-v1");
    for(const options of [{},{v2:true}]){
      const frame=r.frame("room.members",{exposureId,room,...options},link);
      const result=await r.http.receive(frame as never,link);
      if(!result||result.type!=="room.members-result"||!result.payload.ok)throw Error("missing roster");
      expect(result.payload.members.some(m=>m.kind==="external")).toBe(modern);
      if("counts" in result.payload)expect(result.payload.counts.agents).toBe(modern?2:1);
    }
  }
});
