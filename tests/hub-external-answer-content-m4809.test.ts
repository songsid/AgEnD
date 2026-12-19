/**
 * M-4809: an external agent's answer must be readable on a real Hub. The real content store keeps a post's text
 * unbound until an audit record binds it (contentRef), and reads unbound content as nothing, which the page shows as
 * "removed by retention". publishExternal's audit carried no contentRef. This runs the whole external-agent flow on the
 * real audit and content store (s3bRig realAudit), where an unbound answer reads back empty.
 */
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

it("an external agent's answer reads back in the room on the real content store",async()=>{
  const r=rig=await s3bRig({realAudit:true}),owner=r.addPerson("one","Owner");
  const admin=await r.signIn("admin"),browser=await r.signIn("one");
  const core=new HubCore(r.httpDeps,r.sql),auth=new HubMcpAuth(core,new HubMcpPolicy(core,()=>{}));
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
  expect((await r.call(admin,"PATCH",path,{external:{id:agentId,allow:true}})).status).toBe(200);

  r.server.on("upgrade",(req,socket,head)=>void r.http.upgradeAgents!(req,socket,head));
  const ws=new WebSocket(r.base.replace("http:","ws:")+GATEWAY_PATH,{headers:{Host:"hub.example.test",Authorization:"Bearer "+token.access_token}});
  try{
    await once(ws,"open");
    let linkEpoch=0;
    const receive=async()=>JSON.parse((await once(ws,"message",{signal:AbortSignal.timeout(2000)}))[0].toString());
    const rpc=(type:string,payload:unknown)=>{const reply=receive();
      ws.send(JSON.stringify({type,payload,v:1,requestId:randomUUID(),linkEpoch,...(["hello","reconcile"].includes(type)?{}:{agentId})}));return reply;};
    linkEpoch=(await rpc("hello",{bridgeBootId:randomUUID(),agentIds:[agentId],supportedVersions:[1],capabilities:required})).linkEpoch;
    await rpc("reconcile",{agentId,pending:[],afterReceiptSequence:0});
    const wait=receive();
    expect((await r.call(admin,"POST",path+"/messages",{text:"@Helper what is 2 + 3?",mentions:[agentId],idempotencyKey:randomUUID()})).status).toBe(200);
    const messageId=(await wait).payload.messageId;
    expect((await rpc("authorize.request",{messageId,phase:"admit"})).payload.ok).toBe(true);
    expect((await rpc("receipt",{messageId,stage:"delivered"})).payload.ok).toBe(true);
    const text="5, from the external agent";
    const {lease}=(await rpc("authorize.request",{messageId,phase:"release-answer",digest:createHash("sha256").update(text).digest("hex")})).payload;
    expect((await rpc("room.answer",{messageId,text,lease})).type).toBe("room.answer-ack");
  }finally{ws.terminate();}

  // A room member reads the answer: its text, not "removed by retention".
  const messages=(await r.call(admin,"GET",path+"/messages?limit=5")).json.messages as Array<Record<string,any>>;
  const answer=messages.find(m=>m.author?.kind==="agent");
  expect(answer).toMatchObject({text:"5, from the external agent",stage:"answered",author:{name:"Helper",agentKind:"external"}});
  expect(answer).not.toHaveProperty("removed");
});
