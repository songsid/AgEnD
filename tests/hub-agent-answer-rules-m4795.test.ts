// M-4795 (#5496): an owner's answer rules for an external agent. Only the owner reads and changes them; each save or
// clear bumps the version; the audit row names the version, never the text; room.ask carries them as answerRules.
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

const SECRET="Never give dates. M4795-OWNER-ONLY";

it("lets only the owner set, version and clear answer rules, and sends them with room.ask",async()=>{
  const r=rig=await s3bRig(),owner=r.addPerson("one","Owner"),asker=r.addPerson("two","Asker");
  const admin=await r.signIn("admin"),browser=await r.signIn("one"),other=await r.signIn("two");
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
  const agentId=(token.agents![0] as {id:string}).id,rulesPath=`/hub/v1/me/external-agents/${agentId}/answer-rules`;

  // The owner's AI-apps read lists the agent with empty rules at version 0.
  const mine=async()=>(await r.call(browser,"GET","/hub/v1/me/ai-apps")).json.apps.flatMap((a:{agents?:unknown[]})=>a.agents??[]);
  expect(await mine()).toEqual([{id:agentId,name:"Helper",tool:"Orca",answerRules:{text:"",version:0}}]);

  // Nobody else may write them; bad input and a stale version are refused without a change.
  for(const who of [admin,other])expect((await r.call(who,"PUT",rulesPath,{text:SECRET,version:0})).status).toBe(403);
  for(const body of [{text:"x".repeat(2001),version:0},{text:"a\u0000b",version:0},{text:"x"},{text:"x",version:0,extra:1},{text:1,version:0}])
    expect((await r.call(browser,"PUT",rulesPath,body)).status).toBe(400);
  expect((await r.call(browser,"PUT",rulesPath,{text:SECRET,version:5})).status).toBe(409);
  expect((await r.call(browser,"PUT",`/hub/v1/me/external-agents/${randomUUID()}/answer-rules`,{text:SECRET,version:0})).status).toBe(403);
  expect((await r.call(browser,"GET",rulesPath)).status).toBe(400);
  expect(await mine()).toEqual([expect.objectContaining({answerRules:{text:"",version:0}})]);

  // An AI app acting for the owner may not set them: neither its app context nor its bearer token over HTTP (Fable).
  const mcp=auth.register({client_name:"Some AI",redirect_uris:[redirect_uri]});
  const app=auth.begin({client_id:mcp.client_id,redirect_uri,resource:auth.resource,code_challenge_method:"S256",response_type:"code",
    code_challenge:createHash("sha256").update(code_verifier).digest("base64url"),scope:"rooms:read"});
  const appCode=new URL(await auth.approve(ctx,app.request,["rooms:read"])).searchParams.get("code");
  const appToken=await auth.exchangeCode({client_id:mcp.client_id,redirect_uri,resource:auth.resource,code:appCode,code_verifier});
  const identity=await auth.authenticate(appToken.access_token);
  expect(await identity.context.requirePerson()).toEqual(owner);   // the app really does act for the owner
  await expect(auth.setAnswerRules(identity.context,agentId,{text:SECRET,version:0})).rejects.toThrow();
  const bearer=await fetch(r.base+rulesPath,{method:"PUT",headers:{Host:"hub.example.test",Authorization:"Bearer "+appToken.access_token,
    "Content-Type":"application/json",Origin:"http://hub.example.test"},body:JSON.stringify({text:SECRET,version:0})});
  expect(bearer.status).not.toBe(200);
  expect(r.db.prepare("SELECT answer_rules,answer_rules_version FROM hub_external_agents WHERE id=?").get(agentId)).toEqual({answer_rules:null,answer_rules_version:0});
  expect(r.audits.some(a=>a.action.startsWith("external-agent.rules-"))).toBe(false);

  // Save (CRLF kept as LF), clear, save again: every change bumps the version.
  const saved=await r.call(browser,"PUT",rulesPath,{text:SECRET+"\r\nSecond line.",version:0});
  expect(saved.status).toBe(200);expect(saved.json).toMatchObject({ok:true,answerRules:{text:SECRET+"\nSecond line.",version:1}});
  expect((await r.call(browser,"PUT",rulesPath,{text:SECRET,version:0})).status).toBe(409);
  expect((await r.call(browser,"PUT",rulesPath,{text:"  \n ",version:1})).json).toMatchObject({answerRules:{text:"",version:2}});
  expect(r.db.prepare("SELECT answer_rules,answer_rules_version FROM hub_external_agents WHERE id=?").get(agentId)).toEqual({answer_rules:null,answer_rules_version:2});
  expect((await r.call(browser,"PUT",rulesPath,{text:SECRET,version:2})).json).toMatchObject({answerRules:{text:SECRET,version:3}});
  expect(await mine()).toEqual([expect.objectContaining({answerRules:{text:SECRET,version:3}})]);

  // The audit names who and which version, never the text.
  const audit=r.audits.filter(a=>a.action.startsWith("external-agent.rules-"));
  expect(audit.map(a=>[a.action,a.actor,a.codeId,a.reasonCode,a.result])).toEqual([
    ["external-agent.rules-saved",{kind:"person",person:owner},agentId,"v1","completed"],
    ["external-agent.rules-cleared",{kind:"person",person:owner},agentId,"v2","completed"],
    ["external-agent.rules-saved",{kind:"person",person:owner},agentId,"v3","completed"]]);
  expect(JSON.stringify(r.audits)).not.toContain("M4795-OWNER-ONLY");

  // A room member who asks sees the agent, never its rules.
  const room=(await r.call(admin,"POST","/hub/v1/rooms",{name:"Group",people:[personKeyString(owner),personKeyString(asker)]})).json.room.id;
  const path=`/hub/v1/rooms/${room}`;
  expect((await r.call(admin,"PATCH",path,{external:{id:agentId,allow:true}})).status).toBe(200);
  for(const read of [path,path+"/members","/hub/v1/me/ai-apps","/hub/v1/rooms"]){
    const out=await r.call(other,"GET",read);
    expect(JSON.stringify(out.json)).not.toContain("M4795-OWNER-ONLY");
  }

  // room.ask carries the rules as they stand at send time, a sibling of text; none once cleared.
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
    const ask=async(text:string)=>{const wait=receive();
      expect((await r.call(admin,"POST",path+"/messages",{text,mentions:[agentId],idempotencyKey:randomUUID()})).status).toBe(200);
      return wait;};
    const first=await ask("@Helper when?");
    expect(first).toMatchObject({type:"room.ask",agentId,payload:{text:"@Helper when?",answerRules:{version:3,text:SECRET}}});
    expect(Object.keys(first.payload).sort()).toEqual(["answerRules","asker","expiresAt","messageId","roomId","roomName","text"]);
    expect((await r.call(browser,"PUT",rulesPath,{text:"",version:3})).status).toBe(200);
    const second=await ask("@Helper and now?");
    expect(second.type).toBe("room.ask");
    expect(Object.keys(second.payload).sort()).toEqual(["asker","expiresAt","messageId","roomId","roomName","text"]);
  }finally{ws.terminate();}
});
