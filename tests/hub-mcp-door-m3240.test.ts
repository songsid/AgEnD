import { afterEach, expect, it, vi } from "vitest";
import {createHash,randomUUID} from "node:crypto";
import {Client} from "@modelcontextprotocol/sdk/client/index.js";
import {StreamableHTTPClientTransport} from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {personKeyString} from "../src/hub/identity.js";
import type {HubExposure} from "../src/hub/types.js";
import {HUB_MCP_SCOPES} from "../src/hub/mcp/auth.js";
import {HubGroupRooms} from "../src/hub/rooms/service.js";
import {HubRoomsService} from "../src/hub/rooms.js";
import { s3bRig } from "./helpers/hub-s3b-rig.js";

let rig:Awaited<ReturnType<typeof s3bRig>>|undefined;
const clients:Client[]=[];
afterEach(async()=>{vi.restoreAllMocks();for(const client of clients.splice(0))await client.close();await rig?.close();rig=undefined;});
const resource="https://hub.example.test/mcp",redirect="http://127.0.0.1:43123/callback",verifier="v".repeat(43);
async function world(enabled=true,attachments=false,realAudit=false) {
  let now=Date.now();rig=await s3bRig({now:()=>now,attachments,realAudit});const member=rig.addPerson("member","Example Person"),other=rig.addPerson("other","Other Person");
  const admin=await rig.signIn("admin"),browser=await rig.signIn("member"),outsider=await rig.signIn("other");
  const made=await rig.call(admin,"POST","/hub/v1/rooms",{name:"Project",people:[personKeyString(member)]});expect(made.status).toBe(200);const roomId=made.json.room.id as string;
  const settings=async (value:Record<string,unknown>)=>{const current=await rig!.call(admin,"GET","/hub/v1/admin/ai-apps");return rig!.call(admin,"PATCH","/hub/v1/admin/ai-apps",{...current.json,...value});};
  if(enabled)expect((await settings({enabled:true})).status).toBe(200);
  const form=async (path:string,value:Record<string,string>)=>fetch(rig!.base+path,{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams(value)});
  const registered=async()=>{const r=await rig!.call(null,"POST","/mcp/oauth/register",{client_name:"Example AI",redirect_uris:[redirect],token_endpoint_auth_method:"none"});expect(r.status).toBe(201);return r.json.client_id as string;};
  const pending=async(clientId:string)=>{
    const query=new URLSearchParams({client_id:clientId,redirect_uri:redirect,response_type:"code",resource,state:"app-state",code_challenge_method:"S256",code_challenge:createHash("sha256").update(verifier).digest("base64url")});
    const r=await fetch(rig!.base+"/mcp/oauth/authorize?"+query,{redirect:"manual"});expect(r.status).toBe(302);
    return new URL(r.headers.get("location")!,rig!.base).searchParams.get("request")!;
  };
  const app=async(scopes:readonly string[]=HUB_MCP_SCOPES,who=browser)=>{
    const clientId=await registered(),request=await pending(clientId),consent=await rig!.call(who,"POST","/hub/v1/mcp/consent",{request,scopes});expect(consent.status).toBe(200);
    const callback=new URL(consent.json.location),token=await form("/mcp/oauth/token",{grant_type:"authorization_code",client_id:clientId,code:callback.searchParams.get("code")!,code_verifier:verifier,redirect_uri:redirect,resource});
    expect(token.status).toBe(200);const credentials=await token.json() as {access_token:string;refresh_token:string};
    const client=new Client({name:"Owned connector rig",version:"1"});clients.push(client);
    await client.connect(new StreamableHTTPClientTransport(new URL(rig!.base+"/mcp"),{requestInit:{headers:{Authorization:`Bearer ${credentials.access_token}`}}}));
    const call=async(name:string,args:Record<string,unknown>={})=>{const result=await client.callTool({name,arguments:args});return JSON.parse((result.content as {type:string;text:string}[])[0]!.text);};
    return {client,clientId,request,credentials,call};
  };
  const exposure=async()=>{const fleetId=randomUUID(),link=rig!.link(fleetId,rig!.admin,1,["welcome-caps-v1","room-ask-v1"]);
    const e:HubExposure={id:randomUUID(),fleetId,owner:rig!.admin,displayName:"Project helper",revision:1,state:"published",dataViewId:"agent",allowedTools:[],policyDigest:"b".repeat(64)};
    await rig!.http.receive(rig!.frame("exposure.snapshot",{revision:1,exposures:[e]},link) as never,link);
    expect((await rig!.call(admin,"POST",`/hub/v1/rooms/${roomId}/members`,{kind:"agent",id:e.id})).status).toBe(200);
    const grant=await rig!.fixtureGrant(admin, {exposureId:e.id,exposureRevision:1,login:"member",days:7});expect(grant.status).toBe(200);return {e,link,grant:grant.json.grant};};
  return {admin,browser,outsider,member,other,roomId,settings,registered,pending,form,app,exposure,advance:(ms:number)=>{now+=ms;},now:()=>now};
}
it("lists and asks the signed-in owner's published agent without a grant", async () => {
  const w = await world();
  const link = rig!.link(randomUUID(), w.member);
  const exposure: HubExposure = { id: randomUUID(), fleetId: link.fleetId, owner: w.member,
    displayName: "Owner's helper", revision: 1, state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) };
  await rig!.http.receive(rig!.frame("exposure.snapshot", { revision: 1, exposures: [exposure] }, link) as never, link);
  const owner = await w.app(["agents:ask"]), outsider = await w.app(["agents:ask"], w.outsider);
  expect((await outsider.call("hub_agent_list")).data.agents).toEqual([]);
  expect(await outsider.call("hub_ask", { agent: exposure.id, text: "Hello" })).toMatchObject({ok:false, code:"denied"});
  const listed = (await owner.call("hub_agent_list")).data.agents;
  expect(listed).toMatchObject([{ id: exposure.id, name: exposure.displayName }]);
  expect(listed[0]).not.toHaveProperty("expiresAt");
  expect(await owner.call("hub_ask", { agent: exposure.id, text: "Hello" })).toMatchObject({ok:true, status:"still-working"});
  expect(rig!.db.prepare("SELECT grant_id FROM hub_rooms WHERE exposure_id=?").all(exposure.id)).toEqual([{grant_id:null}]);
  // M-5945: the app asks with the same person's account, and the question says it was the app.
  expect(rig!.db.prepare("SELECT asker,owner,entry FROM hub_messages").all()).toEqual([{asker:personKeyString(w.member),owner:personKeyString(w.member),entry:"ai-app"}]);
  expect(rig!.db.prepare("SELECT COUNT(*) AS n FROM hub_grants").get()).toEqual({n:0});
  const grant = await rig!.fixtureGrant(w.browser, {exposureId:exposure.id, exposureRevision:1, login:"member", days:7});
  expect(grant.status).toBe(200);
  expect((await owner.call("hub_agent_list")).data.agents).toMatchObject([{ id: exposure.id, expiresAt: grant.json.grant.expiresAt }]);
  await rig!.fixtureFreeze(w.browser, exposure.id, 1);
  expect((await owner.call("hub_agent_list")).data.agents).toEqual([]);
  expect(await owner.call("hub_ask", { agent: exposure.id, text: "Hello again" })).toMatchObject({ok:false, code:"denied"});
});
it("advertises direct Hub OAuth resource discovery without installing a local connector",async()=>{
  rig=await s3bRig();
  const response=await fetch(rig.base+"/.well-known/oauth-protected-resource/mcp");
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({resource:"https://hub.example.test/mcp",authorization_servers:["https://hub.example.test"]});
});
it("requires a bearer app credential, never a Hub browser cookie, at the remote MCP door",async()=>{
  const w=await world();
  const r=await fetch(rig!.base+"/mcp",{method:"POST",headers:{Cookie:w.browser.cookie,"Content-Type":"application/json"},body:"{}"});
  expect(r.status).toBe(401);expect(r.headers.get("www-authenticate")).toContain("oauth-protected-resource/mcp");
});
it("keeps the eight person tools static and excludes administration and Fleet tools",async()=>{
  const w=await world(),a=await w.app(),list=await a.client.listTools();
  expect(list.tools.map(t=>t.name).sort()).toEqual(["hub_room_list","hub_room_members","hub_room_read","hub_room_post","hub_agent_list","hub_ask","hub_ask_result","hub_people_search","hub_file_read","hub_file_upload","hub_file_upload_begin","hub_room_handoff"].sort());
  expect(await a.call("hub_room_list")).toMatchObject({data:{rooms:[{id:w.roomId,name:"Project",aiApps:true}]}});
  expect(await a.call("create_instance",{name:"not-allowed"})).toMatchObject({ok:false,code:"denied"});
});
it("default-off feature denies consent and only a browser administrator can enable it",async()=>{
  const w=await world(false),id=await w.registered(),request=await w.pending(id);
  expect((await rig!.call(w.browser,"GET","/hub/v1/mcp/consent?request="+request)).status).toBe(403);
  expect((await rig!.call(w.browser,"PATCH","/hub/v1/admin/ai-apps",{revision:1,enabled:true,everyone:true,subjects:[]})).status).toBe(403);
  expect((await w.settings({enabled:true})).status).toBe(200);
});
it("separates consent browser/CSRF authority from a read-only app token",async()=>{
  const w=await world(),a=await w.app(["rooms:read"]),request=await w.pending(a.clientId);
  const bearer={Authorization:`Bearer ${a.credentials.access_token}`};
  expect((await rig!.call(null,"POST","/hub/v1/mcp/consent",{request,scopes:HUB_MCP_SCOPES},bearer)).status).toBe(403);
  expect((await rig!.call(w.browser,"POST","/hub/v1/mcp/consent",{request,scopes:HUB_MCP_SCOPES},{"X-AgEnD-Hub-CSRF":"x"})).status).toBe(403);
  expect(await a.call("hub_room_post",{room:w.roomId,text:"No scope"})).toMatchObject({ok:false,code:"denied"});
  expect((await rig!.call(null,"GET","/hub/v1/me/ai-apps",undefined,bearer)).status).toBe(403);
});
it("posts once as the company person via the app and replays an exact operation without spending a second budget",async()=>{
  const w=await world(),a=await w.app(),operationId=randomUUID(),input={room:w.roomId,text:"The test is ready.",operationId};
  const first=await a.call("hub_room_post",input);expect(first).toMatchObject({ok:true,operationId,roomId:w.roomId});
  expect(await a.call("hub_room_post",input)).toEqual(first);
  const page=await rig!.call(w.browser,"GET",`/hub/v1/rooms/${w.roomId}/messages`),messages=page.json.messages.filter((m:{text:string})=>m.text===input.text);
  expect(messages).toHaveLength(1);expect(messages[0].author).toMatchObject({kind:"person",name:"Example Person",via:{kind:"app",name:"Example AI"}});
  expect(rig!.db.prepare("SELECT used FROM hub_mcp_budgets WHERE kind='post'").get()).toEqual({used:1});
  expect(await a.call("hub_room_post",{...input,text:"Changed"})).toMatchObject({ok:false,code:"conflict"});
});
it("refuses guesses outside the person's rooms and all/assistant or attachment requests",async()=>{
  const w=await world(),a=await w.app();
  const privateRoom=await rig!.call(w.admin,"POST","/hub/v1/rooms",{name:"Private",people:[]});
  expect(await a.call("hub_room_read",{room:privateRoom.json.room.id})).toMatchObject({ok:false,code:"not-found"});
  expect(await a.call("hub_room_post",{room:w.roomId,text:"@all please answer"})).toMatchObject({ok:false,code:"all-refused"});
  expect(await a.call("hub_room_post",{room:w.roomId,text:"No",mentions:["assistant"]})).toMatchObject({ok:false,code:"invalid"});
  // M-4254: files are the person's own pending uploads in this room (this Hub stores no files at all).
  expect(await a.call("hub_room_post",{room:w.roomId,text:"No",files:[randomUUID()]})).toMatchObject({ok:false,code:"incompatible"});
});
it("shows a disabled room but refuses its app reads/posts while the browser remains usable",async()=>{
  const w=await world(),a=await w.app();
  expect((await rig!.call(w.browser,"PATCH",`/hub/v1/rooms/${w.roomId}/ai-apps`,{enabled:false})).status).toBe(403);
  expect((await rig!.call(w.admin,"PATCH",`/hub/v1/rooms/${w.roomId}/ai-apps`,{enabled:false})).status).toBe(200);
  expect(await a.call("hub_room_list")).toMatchObject({data:{rooms:[{id:w.roomId,aiApps:false}]}});
  expect(await a.call("hub_room_read",{room:w.roomId})).toMatchObject({ok:false,code:"room-apps-off"});
  expect(await a.call("hub_room_post",{room:w.roomId,text:"No"})).toMatchObject({ok:false,code:"room-apps-off"});
  expect((await rig!.call(w.browser,"POST",`/hub/v1/rooms/${w.roomId}/messages`,{text:"A browser still works",idempotencyKey:randomUUID()})).status).toBe(200);
});
it("applies the five-post person ceiling across separate app grants",async()=>{
  const w=await world(),a=await w.app(),b=await w.app();
  for(let i=0;i<5;i++)expect(await(i%2?a:b).call("hub_room_post",{room:w.roomId,text:`Post ${i}`})).toMatchObject({ok:true});
  expect(await a.call("hub_room_post",{room:w.roomId,text:"Over limit"})).toMatchObject({ok:false,code:"backpressure"});
  expect(rig!.db.prepare("SELECT COUNT(*) AS n FROM hub_mcp_room_posts").get()).toEqual({n:5});
  for(let i=0;i<3;i++)await a.call("hub_room_post",{room:w.roomId,text:"Still over the limit"});
  const page=await rig!.call(w.browser,"GET",`/hub/v1/rooms/${w.roomId}/messages`);
  expect(page.json.messages.filter((m:{system?:{kind:string}})=>m.system?.kind==="app-rate-limited")).toHaveLength(1);
});
it("retains actual person attribution when an app mentions a room agent",async()=>{
  const w=await world(),{e}=await w.exposure(),a=await w.app();
  expect(await a.call("hub_room_post",{room:w.roomId,text:"Status?",mentions:[e.id]})).toMatchObject({ok:true});
  await vi.waitFor(()=>expect(rig!.sent.filter(s=>s.frame.type==="room.ask")).toHaveLength(1));
  const frame=rig!.sent.find(s=>s.frame.type==="room.ask")!.frame;
  expect(frame.payload).toMatchObject({asker:{name:"Example Person via Example AI"},text:"Status?",exposureId:e.id});
});
it("M-4217: the 4th open question to one agent says why and sends nothing; no retry time (an answer frees it)",async()=>{
  const w=await world(),{e}=await w.exposure(),a=await w.app();
  for(let i=0;i<3;i++)expect(await a.call("hub_ask",{agent:e.id,text:`Question ${i}`})).toMatchObject({ok:true});
  const over=await a.call("hub_ask",{agent:e.id,text:"Question 3"});
  expect(over).toMatchObject({ok:false,code:"backpressure",message:"Not asked: you already have 3 questions waiting for this agent. Ask again when one is answered."});
  expect(over).not.toHaveProperty("retryAt");expect(over.next).toMatch(/Nothing was sent/);
  expect(rig!.db.prepare("SELECT COUNT(*) AS n FROM hub_messages WHERE exposure_id=?").get(e.id)).toEqual({n:3});
  // Prism #4909: a known refusal is no reservation: polling it says not-found (never still-working), the hour's budget is not
  // spent, and the identical operation goes once a slot frees.
  const operationId=randomUUID(),refused=await a.call("hub_ask",{agent:e.id,text:"Later",operationId});
  expect(refused).toMatchObject({ok:false,code:"backpressure"});
  expect(await a.call("hub_ask_result",{id:operationId})).toMatchObject({ok:false,code:"not-found"});
  expect((rig!.db.prepare("SELECT SUM(used) AS n FROM hub_mcp_budgets WHERE kind='ask'").get() as {n:number}).n).toBe(3);
  rig!.db.prepare("UPDATE hub_messages SET stage='cancelled' WHERE id=(SELECT id FROM hub_messages WHERE exposure_id=? ORDER BY created_at LIMIT 1)").run(e.id);
  expect(await a.call("hub_ask",{agent:e.id,text:"Later",operationId})).toMatchObject({ok:true,status:"still-working"});
  expect(await a.call("hub_ask",{agent:e.id,text:"Later",operationId})).toMatchObject({ok:true});        // an exact resend of the accepted one
  expect(rig!.db.prepare("SELECT COUNT(*) AS n FROM hub_messages WHERE exposure_id=?").get(e.id)).toEqual({n:4});
});
it("Prism #4909: two identical app asks at once: the capped one can't retire the other's reservation; the accepted one stays pollable and is charged once",async()=>{
  const w=await world(),{e}=await w.exposure(),a=await w.app();
  for(let i=0;i<3;i++)expect(await a.call("hub_ask",{agent:e.id,text:`Question ${i}`})).toMatchObject({ok:true});
  const real=HubRoomsService.prototype.ask;let calls=0,releaseSecond!:()=>void;const firstSettled=new Promise<void>(r=>{releaseSecond=r;});
  vi.spyOn(HubRoomsService.prototype,"ask").mockImplementation(async function(this:HubRoomsService,...args:Parameters<HubRoomsService["ask"]>){
    if(++calls===1){await new Promise(r=>setTimeout(r,100));const out=real.apply(this,args);out.catch(()=>{}).finally(()=>releaseSecond());return out;}
    // The second identical call: only after the first was refused, and after a slot frees.
    await firstSettled;await new Promise(r=>setTimeout(r,20));
    rig!.db.prepare("UPDATE hub_messages SET stage='cancelled' WHERE id=(SELECT id FROM hub_messages WHERE exposure_id=? AND stage<>'cancelled' ORDER BY created_at LIMIT 1)").run(e.id);
    return real.apply(this,args);
  });
  // The same app on a second connection (one session's calls may be handled one after another).
  const other=new Client({name:"Owned connector rig 2",version:"1"});clients.push(other);
  await other.connect(new StreamableHTTPClientTransport(new URL(rig!.base+"/mcp"),{requestInit:{headers:{Authorization:`Bearer ${a.credentials.access_token}`}}}));
  const call2=async(name:string,args:Record<string,unknown>)=>JSON.parse(((await other.callTool({name,arguments:args})).content as {type:string;text:string}[])[0]!.text);
  const operationId=randomUUID(),input={agent:e.id,text:"Same",operationId};
  const [first,second]=await Promise.all([a.call("hub_ask",input),new Promise(r=>setTimeout(r,20)).then(()=>call2("hub_ask",input))]);
  expect(first).toMatchObject({ok:false,code:"backpressure"});
  expect(second).toMatchObject({ok:true,status:"still-working"});
  expect(await a.call("hub_ask_result",{id:operationId})).toMatchObject({ok:true,status:"still-working"});
  expect(rig!.db.prepare("SELECT message_id FROM hub_mcp_calls WHERE operation_id=?").get(operationId)).toEqual({message_id:expect.any(String)});
  expect((rig!.db.prepare("SELECT SUM(used) AS n FROM hub_mcp_budgets WHERE kind='ask'").get() as {n:number}).n).toBe(4);
});
it("M-4217: an app's post to agents shares the person's agent pace with their own page posts",async()=>{
  const w=await world(),{e}=await w.exposure(),a=await w.app();
  for(let i=0;i<10;i++)expect((await rig!.call(w.browser,"POST",`/hub/v1/rooms/${w.roomId}/messages`,{text:`@Project helper ${i}`,mentions:[e.id],idempotencyKey:randomUUID()})).status).toBe(200);
  expect(await a.call("hub_room_post",{room:w.roomId,text:"Status?",mentions:[e.id]})).toMatchObject({ok:false,code:"agents-paced",retryAt:expect.any(Number),message:expect.stringContaining("10 a minute")});
  expect(await a.call("hub_room_post",{room:w.roomId,text:"No agents here"})).toMatchObject({ok:true});
});
it("uses only current grants for direct asks and keeps ask-result IDs private to the app",async()=>{
  const w=await world(),{e,grant}=await w.exposure(),a=await w.app(),b=await w.app();
  expect(await a.call("hub_agent_list")).toMatchObject({data:{agents:[{id:e.id}]}});
  const operationId=randomUUID(),asked=await a.call("hub_ask",{agent:e.id,text:"Question",operationId});
  expect(asked).toMatchObject({ok:true,id:operationId,status:"still-working"});
  expect(await a.call("hub_ask",{agent:e.id,text:"Question",operationId})).toEqual(asked);
  expect(rig!.db.prepare("SELECT COUNT(*) AS n FROM hub_messages").get()).toEqual({n:1});
  const direct=rig!.db.prepare("SELECT room_id FROM hub_mcp_calls WHERE operation_id=?").get(operationId) as {room_id:string};
  const page=await rig!.call(w.browser,"GET",`/hub/v1/rooms/${direct.room_id}/messages`);
  expect(page.json.messages[0].author).toMatchObject({kind:"person",name:"Example Person",via:{kind:"app",name:"Example AI"}});
  expect(await b.call("hub_ask_result",{id:operationId})).toMatchObject({ok:false,code:"not-found"});
  expect((await rig!.fixtureRevokeGrant(w.admin, grant.id, grant.revision)).status).toBe(200);
  expect(await a.call("hub_ask_result",{id:operationId})).toMatchObject({ok:false,code:"revoked"});
});
it("ends unused tokens on a real feature disable/re-enable transaction",async()=>{
  const w=await world(),a=await w.app(),b=await w.app();
  expect((await w.settings({enabled:false})).status).toBe(200);expect((await w.settings({enabled:true})).status).toBe(200);
  for(const app of[a,b]){const r=await fetch(rig!.base+"/mcp",{method:"POST",headers:{Authorization:`Bearer ${app.credentials.access_token}`,"Content-Type":"application/json"},body:"{}"});expect(r.status).toBe(401);}
});
it("ends unused grants when an allowed-list edit removes and then re-adds their person",async()=>{
  const w=await world(),subjects=[{kind:"person",id:personKeyString(w.member),name:"Example Person"},{kind:"person",id:personKeyString(w.other),name:"Other Person"}];
  expect((await w.settings({everyone:false,subjects})).status).toBe(200);
  const a=await w.app(),b=await w.app();
  expect((await w.settings({everyone:false,subjects:[{kind:"person",id:personKeyString(w.other),name:"Other Person"}]})).status).toBe(200);
  expect((await w.settings({subjects})).status).toBe(200);
  for(const app of[a,b]){const r=await fetch(rig!.base+"/mcp",{method:"POST",headers:{Authorization:`Bearer ${app.credentials.access_token}`,"Content-Type":"application/json"},body:"{}"});expect(r.status).toBe(401);}
});
it("keeps a current app token through subject additions, label edits and everyone-on widening",async()=>{
  const w=await world(),member={kind:"person",id:personKeyString(w.member),name:"Example Person"},other={kind:"person",id:personKeyString(w.other),name:"Other Person"};
  expect((await w.settings({everyone:false,subjects:[member]})).status).toBe(200);const a=await w.app();
  const live=async()=>{const r=await fetch(rig!.base+"/mcp",{method:"POST",headers:{Authorization:`Bearer ${a.credentials.access_token}`,"Content-Type":"application/json",Accept:"application/json, text/event-stream"},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/list"})});expect(r.status).toBe(200);expect((await r.json() as {result:{tools:unknown[]}}).result.tools).toHaveLength(12);};
  expect((await w.settings({subjects:[member,other]})).status).toBe(200);await live();
  expect((await w.settings({subjects:[other,{...member,name:"Updated display label"}]})).status).toBe(200);await live();
  expect((await w.settings({everyone:true,subjects:[]})).status).toBe(200);await live();
  expect(rig!.db.prepare("SELECT state FROM hub_mcp_apps").all()).toEqual([{state:"active"}]);
});
it("ends an unused token when everyone-on is narrowed to selected subjects",async()=>{
  const w=await world(),a=await w.app();
  expect((await w.settings({everyone:false,subjects:[{kind:"person",id:personKeyString(w.member),name:"Example Person"}]})).status).toBe(200);
  const r=await fetch(rig!.base+"/mcp",{method:"POST",headers:{Authorization:`Bearer ${a.credentials.access_token}`,"Content-Type":"application/json"},body:"{}"});expect(r.status).toBe(401);
});
it("keeps the Hub assistant out of app lists and prevents the read tool from creating its conversation",async()=>{
  const w=await world();
  rig!.httpDeps.roomAssistant={available:()=>({enabled:true,backend:"owned-stub",running:0,cap:3,state:"idle"}),ask:async()=>{throw new Error("No model call allowed");},forget(){}};
  await rig!.restartHttp();const a=await w.app();await a.call("hub_room_list");
  expect(rig!.db.prepare("SELECT id FROM hub_group_rooms WHERE assistant_for=?").get(personKeyString(w.member))).toBeUndefined();
  const browser=await rig!.call(w.browser,"GET","/hub/v1/rooms?v=2"),assistant=browser.json.rooms.find((r:{assistant?:boolean})=>r.assistant);
  expect(assistant).toBeDefined();const list=await a.call("hub_room_list");
  expect(list.data.rooms.some((r:{id:string})=>r.id===assistant.id)).toBe(false);
  expect(await a.call("hub_room_read",{room:assistant.id})).toMatchObject({ok:false,code:"not-found"});
});
it("uses live Team and person subjects in the app allowed list without exposing a roster",async()=>{
  const w=await world(),teamId=randomUUID();let member=true,revision=1;
  const snapshot=()=>({id:teamId,revision,name:"Project",department:null,lead:personKeyString(rig!.admin),leads:[personKeyString(rig!.admin)],members:[personKeyString(rig!.admin),...(member?[personKeyString(w.member)]:[])]});
  rig!.httpDeps.roomTeams={read:(_db,id)=>id===teamId?snapshot():null,expand:()=>({teams:[{id:teamId,revision}],people:snapshot().members,missing:[]}),
    isMember:(_db,id,person)=>id===teamId?{revision,member:snapshot().members.includes(person)}:null};
  expect((await w.settings({everyone:false,subjects:[{kind:"team",id:teamId,name:"Project"}]})).status).toBe(200);
  const a=await w.app();expect(await a.call("hub_room_list")).toMatchObject({data:{rooms:[{id:w.roomId}]}});
  member=false;revision++;
  const denied=await fetch(rig!.base+"/mcp",{method:"POST",headers:{Authorization:`Bearer ${a.credentials.access_token}`,"Content-Type":"application/json"},body:"{}"});expect(denied.status).toBe(401);
  expect(rig!.db.prepare("SELECT state FROM hub_mcp_apps").all()).toEqual([{state:"ended"}]);
  expect((await w.settings({subjects:[{kind:"person",id:personKeyString(w.member),name:"Example Person"}]})).status).toBe(200);
  expect(await(await w.app()).call("hub_room_list")).toMatchObject({data:{rooms:[{id:w.roomId}]}});
});
it("unions current AD group membership and ends the person's apps after a complete negative",async()=>{
  const w=await world(),groupId=randomUUID();let joined=true;
  Object.defineProperty(rig!.directory,"groupPolicy",{value:"ad-direct-guid",configurable:true});
  rig!.directory.checkPolicyGroup=async key=>({ok:true,group:{key,dn:"CN=Example,DC=example,DC=test"}});
  rig!.directory.readPolicyGroups=async person=>({kind:"complete",person,groups:joined?[groupId]:[],observedAt:w.now()});
  expect((await w.settings({everyone:false,subjects:[{kind:"group",id:groupId,name:"Example"}]})).status).toBe(200);
  const a=await w.app();expect(await a.call("hub_room_list")).toMatchObject({data:{rooms:[{id:w.roomId}]}});joined=false;
  // M-4150 B: the membership change reaches the Hub at its refresh or an admin's check: the kept group facts go.
  rig!.db.prepare("DELETE FROM hub_people_groups").run();
  const r=await fetch(rig!.base+"/mcp",{method:"POST",headers:{Authorization:`Bearer ${a.credentials.access_token}`,"Content-Type":"application/json"},body:"{}"});expect(r.status).toBe(401);
});
it("M-4150 B: an app's AD group rule reads the person's kept group facts: one directory read for many calls",async()=>{
  const w=await world(),groupId=randomUUID();let reads=0;
  Object.defineProperty(rig!.directory,"groupPolicy",{value:"ad-direct-guid",configurable:true});
  rig!.directory.checkPolicyGroup=async key=>({ok:true,group:{key,dn:"CN=Example,DC=example,DC=test"}});
  rig!.directory.readPolicyGroups=async person=>{reads++;return {kind:"complete",person,groups:[groupId],observedAt:w.now()};};
  expect((await w.settings({everyone:false,subjects:[{kind:"group",id:groupId,name:"Example"}]})).status).toBe(200);
  const a=await w.app();
  for(let i=0;i<3;i++)expect(await a.call("hub_room_list")).toMatchObject({data:{rooms:[{id:w.roomId}]}});
  expect(reads).toBe(1);
});
it("bounds people search to display/sign-in names and thirty reads per person per minute",async()=>{
  const w=await world();let reads=0;
  rig!.directory.searchGrantPeople=async()=>{reads++;return {ok:true,truncated:false,people:[{person:w.other,login:"other",displayName:"Other Person"}]};};
  const a=await w.app();const first=await a.call("hub_people_search",{q:"Other"});
  expect(first.data).toEqual({people:[{id:personKeyString(w.other),name:"Other Person",login:"other"}],truncated:false});
  for(let i=1;i<30;i++)await a.call("hub_people_search",{q:"Other"});
  expect(await a.call("hub_people_search",{q:"Other"})).toMatchObject({ok:false,code:"backpressure",retryAt:expect.any(Number)});expect(reads).toBe(30);
});
it("caps new direct asks at thirty an hour without charging an exact duplicate",async()=>{
  const w=await world(),{e}=await w.exposure(),a=await w.app(),operationId=randomUUID();
  const first={agent:e.id,text:"Question 0",operationId};expect(await a.call("hub_ask",first)).toMatchObject({ok:true});
  expect(await a.call("hub_ask",first)).toMatchObject({ok:true});
  // M-4217: earlier questions are settled as they go, so the 3-open cap per agent never stands in for the hourly one.
  const settle=()=>rig!.db.prepare("UPDATE hub_messages SET stage='cancelled'").run();
  for(let i=1;i<30;i++){settle();expect(await a.call("hub_ask",{agent:e.id,text:`Question ${i}`})).toMatchObject({ok:true});}
  settle();expect(await a.call("hub_ask",{agent:e.id,text:"Over limit"})).toMatchObject({ok:false,code:"backpressure",message:"Not asked: 30 questions an hour is the limit."});
  expect(rig!.db.prepare("SELECT COUNT(*) AS n FROM hub_messages").get()).toEqual({n:30});
});
it("returns the actual leased answer to this app without another browser question's text",async()=>{
  const w=await world(),{e,link}=await w.exposure(),a=await w.app();
  await rig!.http.receive(rig!.frame("reconcile",{afterReceiptSequence:0,messages:[]},link) as never,link);
  const asked=await a.call("hub_ask",{agent:e.id,text:"Status?"});expect(asked).toMatchObject({ok:true,status:"still-working"});
  await vi.waitFor(()=>expect(rig!.sent.some(s=>s.frame.type==="question")).toBe(true));
  const question=rig!.sent.find(s=>s.frame.type==="question")!.frame.payload as {identity:{messageId:string}},messageId=question.identity.messageId;
  const answerId=randomUUID(),text="Owned fixture agent answer",digest=createHash("sha256").update(text).digest("hex");
  const released=await rig!.http.receive(rig!.frame("authorize.request",{messageId,operationId:randomUUID(),exposureRevision:1,phase:"release-answer",answer:{answerId,contentDigest:digest}},link) as never,link);
  expect(released?.payload).toMatchObject({ok:true});
  await rig!.http.receive(rig!.frame("answer",{messageId,answerId,text,contentDigest:digest,releaseLease:(released!.payload as {lease:unknown}).lease},link) as never,link);
  const row=rig!.db.prepare("SELECT room_id FROM hub_mcp_calls WHERE operation_id=?").get(asked.id) as {room_id:string};
  expect((await rig!.call(w.browser,"POST",`/hub/v1/rooms/${row.room_id}/messages`,{text:"A different browser question",idempotencyKey:randomUUID()})).status).toBe(200);
  const result=await a.call("hub_ask_result",{id:asked.id});expect(result).toMatchObject({ok:true,status:"answered",answer:text});
  expect(JSON.stringify(result)).not.toContain("different browser question");
});
it("keeps app posts and question handoff readable with the real encrypted store without audit content pointers",async()=>{
 const w=await world(true,false,true),{e,link}=await w.exposure(),a=await w.app();
 const post=await a.call("hub_room_post",{room:w.roomId,text:"Visible app post"});expect(post.ok).toBe(true);
 const page=await rig!.call(w.browser,"GET",`/hub/v1/rooms/${w.roomId}/messages`);
 expect(page.json.messages.find((m:{id:string})=>m.id===post.messageId)?.text).toBe("Visible app post");
 await rig!.http.receive(rig!.frame("reconcile",{afterReceiptSequence:0,messages:[]},link) as never,link);
 const asked=await a.call("hub_ask",{agent:e.id,text:"Real encrypted question"});expect(asked.status).toBe("still-working");
 await vi.waitFor(()=>expect(rig!.sent.some(s=>s.frame.type==="question")).toBe(true));
 const question=rig!.sent.find(s=>s.frame.type==="question")!.frame.payload as {text:string;identity:{messageId:string}};
 expect(question.text).toBe("Real encrypted question");
 const messageId=question.identity.messageId,answerId=randomUUID(),text="Real encrypted answer",digest=createHash("sha256").update(text).digest("hex");
 const released=await rig!.http.receive(rig!.frame("authorize.request",{messageId,operationId:randomUUID(),exposureRevision:1,phase:"release-answer",answer:{answerId,contentDigest:digest}},link) as never,link);expect(released?.payload).toMatchObject({ok:true});
 await rig!.http.receive(rig!.frame("answer",{messageId,answerId,text,contentDigest:digest,releaseLease:(released!.payload as {lease:unknown}).lease},link) as never,link);
 expect(await a.call("hub_ask_result",{id:asked.id})).toMatchObject({status:"answered",answer:text});
 expect(rig!.db.prepare("SELECT content_ref FROM hub_audit WHERE message_id=? AND action='room.message'").get(post.messageId)).toEqual({content_ref:null});
 expect(rig!.db.prepare("SELECT content_ref FROM hub_audit WHERE message_id=? AND action='question.accepted'").get(messageId)).toEqual({content_ref:null});
 expect(rig!.db.prepare("SELECT record_id FROM hub_audit_content WHERE ref=(SELECT question_ref FROM hub_messages WHERE id=?)").get(messageId)).toEqual({record_id:`message:${messageId}`});
});
it("refuses app writes when the content binding provider is missing without affecting browser posts",async()=>{
 const w=await world(true,false,true),{e}=await w.exposure(),a=await w.app();rig!.httpDeps.content.bindMessage=undefined;
 const before=(rig!.db.prepare("SELECT count(*) AS n FROM hub_audit_content").get() as {n:number}).n;
 expect(await a.call("hub_room_post",{room:w.roomId,text:"Missing provider"})).toMatchObject({ok:false,code:"unavailable"});
 expect(await a.call("hub_ask",{agent:e.id,text:"Missing provider"})).toMatchObject({ok:false,code:"unavailable"});
 expect(rig!.db.prepare("SELECT count(*) AS n FROM hub_messages").get()).toEqual({n:0});
 expect((rig!.db.prepare("SELECT count(*) AS n FROM hub_audit_content").get() as {n:number}).n).toBe(before);
 expect((await rig!.call(w.browser,"POST",`/hub/v1/rooms/${w.roomId}/messages`,{text:"Browser works",idempotencyKey:randomUUID()})).status).toBe(200);
});
it("preserves the original post and person budget when an exact request is retried after a mount restart",async()=>{
  const w=await world(),a=await w.app(),input={room:w.roomId,text:"A retained post",operationId:randomUUID()},first=await a.call("hub_room_post",input);
  await rig!.restartHttp();expect(await a.call("hub_room_post",input)).toEqual(first);
  expect(rig!.db.prepare("SELECT used FROM hub_mcp_budgets WHERE kind='post'").get()).toEqual({used:1});
  expect(rig!.db.prepare("SELECT COUNT(*) AS n FROM hub_mcp_room_posts").get()).toEqual({n:1});
});
it("keeps pre-join history behind the existing audience floor",async()=>{
  const w=await world(),a=await w.app();
  const old=await rig!.call(w.admin,"POST","/hub/v1/rooms",{name:"Later join",people:[]}),roomId=old.json.room.id;
  expect((await rig!.call(w.admin,"POST",`/hub/v1/rooms/${roomId}/messages`,{text:"Before joining",idempotencyKey:randomUUID()})).status).toBe(200);
  expect((await rig!.call(w.admin,"POST",`/hub/v1/rooms/${roomId}/members`,{kind:"person",id:personKeyString(w.member)})).status).toBe(200);
  expect((await rig!.call(w.admin,"POST",`/hub/v1/rooms/${roomId}/messages`,{text:"After joining",idempotencyKey:randomUUID()})).status).toBe(200);
  const result=await a.call("hub_room_read",{room:roomId});expect(result.data.messages.some((m:{text:string})=>m.text==="After joining")).toBe(true);
  expect(JSON.stringify(result)).not.toContain("Before joining");
});
it("returns at most fifty recent messages and reports no extra new page after a recent since anchor",async()=>{
  const w=await world(),a=await w.app();
  for(let i=0;i<55;i++)expect((await rig!.call(w.admin,"POST",`/hub/v1/rooms/${w.roomId}/messages`,{text:`Message ${i}`,idempotencyKey:randomUUID()})).status).toBe(200);
  const recent=await a.call("hub_room_read",{room:w.roomId});expect(recent.data.messages).toHaveLength(50);expect(recent.data.more).toBe(true);
  const last=recent.data.messages.at(-3),delta=await a.call("hub_room_read",{room:w.roomId,since:last.id});
  expect(delta.data.messages).toHaveLength(2);expect(delta.data.more).toBe(false);
  expect(await a.call("hub_room_read",{room:w.roomId,limit:51})).toMatchObject({ok:false,code:"invalid"});
});
it("projects attached files as names without file handles, URLs or contents",async()=>{
  // M-4254: for an app without files:read (every app connected before it existed).
  const w=await world(true,true),a=await w.app(["rooms:read","rooms:post","agents:ask"]);
  const uploaded=await fetch(rig!.base+`/hub/v1/rooms/${w.roomId}/files`,{method:"POST",body:"private file content",headers:{Origin:"https://hub.example.test",Cookie:w.browser.cookie,"X-AgEnD-Hub-CSRF":w.browser.csrf,"X-File-Name":"notes.txt"}});
  expect(uploaded.status).toBe(200);const file=(await uploaded.json() as {file:{id:string}}).file;
  const posted=await rig!.call(w.browser,"POST",`/hub/v1/rooms/${w.roomId}/messages`,{text:"Attached notes",files:[file.id],idempotencyKey:randomUUID()});expect(posted.status).toBe(200);
  const page=await a.call("hub_room_read",{room:w.roomId}),message=page.data.messages.find((m:{id:string})=>m.id===posted.json.id);
  expect(message.files).toEqual([{name:"notes.txt"}]);expect(JSON.stringify(page)).not.toContain(file.id);expect(JSON.stringify(page)).not.toContain("private file content");
});
it("recovers exact post and ask operations whose accepted result was lost without repeating delivery or quota",async()=>{
  const w=await world(),{e}=await w.exposure(),a=await w.app();
  const post=HubGroupRooms.prototype.post,ask=HubRoomsService.prototype.ask;
  vi.spyOn(HubGroupRooms.prototype,"post").mockImplementationOnce(async function(this:HubGroupRooms,...args){await post.apply(this,args);throw new Error("Owned lost result");});
  const input={room:w.roomId,text:"A possibly committed post",operationId:randomUUID()};
  expect(await a.call("hub_room_post",input)).toMatchObject({ok:false,operationId:input.operationId});
  expect(await a.call("hub_room_post",input)).toMatchObject({ok:true});
  vi.spyOn(HubRoomsService.prototype,"ask").mockImplementationOnce(async function(this:HubRoomsService,...args){await ask.apply(this,args);throw new Error("Owned lost result");});
  const question={agent:e.id,text:"A possibly committed ask",operationId:randomUUID()};
  expect(await a.call("hub_ask",question)).toMatchObject({ok:false,operationId:question.operationId});
  expect(await a.call("hub_ask",question)).toMatchObject({ok:true,id:question.operationId,status:"still-working"});
  expect(rig!.db.prepare("SELECT COUNT(*) AS n FROM hub_mcp_room_posts").get()).toEqual({n:1});
  expect(rig!.db.prepare("SELECT COUNT(*) AS n FROM hub_messages").get()).toEqual({n:1});
  expect(rig!.db.prepare("SELECT kind,used FROM hub_mcp_budgets ORDER BY kind").all()).toEqual([{kind:"ask",used:1},{kind:"post",used:1}]);
});
it("rejects duplicate OAuth form/query fields before issuing a code or consuming it",async()=>{
  const w=await world(),id=await w.registered();
  const query=new URLSearchParams({client_id:id,redirect_uri:redirect,response_type:"code",resource,code_challenge_method:"S256",code_challenge:createHash("sha256").update(verifier).digest("base64url")});query.append("client_id",id);
  expect((await fetch(rig!.base+"/mcp/oauth/authorize?"+query,{redirect:"manual"})).status).toBe(400);
  const token=await fetch(rig!.base+"/mcp/oauth/token",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:"grant_type=authorization_code&grant_type=refresh_token"});
  expect(token.status).toBe(400);expect(rig!.db.prepare("SELECT COUNT(*) AS n FROM hub_mcp_apps").get()).toEqual({n:0});
});

// M-4215: hub_room_read's optional wait (long-poll) for AI apps.
const post=(w:Awaited<ReturnType<typeof world>>,text:string,roomId=w.roomId)=>rig!.call(w.admin,"POST",`/hub/v1/rooms/${roomId}/messages`,{text,idempotencyKey:randomUUID()});
/** Resolves once `n` waiting reads have subscribed (spies on the real subscribe; the caps are in memory). */
const subscribed=()=>{
  const spy=vi.isMockFunction(HubGroupRooms.prototype.subscribe)?HubGroupRooms.prototype.subscribe:vi.spyOn(HubGroupRooms.prototype,"subscribe");
  const base=vi.mocked(spy).mock.calls.length;
  return (n:number)=>vi.waitFor(()=>expect(vi.mocked(spy).mock.calls.length-base).toBeGreaterThanOrEqual(n),{timeout:10_000,interval:20});};
const anchor=async(w:Awaited<ReturnType<typeof world>>,a:Awaited<ReturnType<Awaited<ReturnType<typeof world>>["app"]>>)=>{
  expect((await post(w,"Anchor")).status).toBe(200);return (await a.call("hub_room_read",{room:w.roomId})).data.messages.at(-1).id as string;};
it("M-4215: a waiting read returns as soon as a new visible message arrives, and empty at its timeout",async()=>{
  const w=await world(),a=await w.app(),since=await anchor(w,a);
  const started=performance.now(),waiting=a.call("hub_room_read",{room:w.roomId,since,wait:10});
  await new Promise(r=>setTimeout(r,300));
  // A post in another of the person's rooms does not end this wait.
  const other=await rig!.call(w.admin,"POST","/hub/v1/rooms",{name:"Elsewhere",people:[personKeyString(w.member)]});expect(other.status).toBe(200);
  expect((await post(w,"Not this room",other.json.room.id)).status).toBe(200);
  await new Promise(r=>setTimeout(r,300));
  expect((await post(w,"New while waiting")).status).toBe(200);
  const result=await waiting;
  expect(result.data.messages.map((m:{text:string})=>m.text)).toEqual(["New while waiting"]);
  expect(performance.now()-started).toBeLessThan(5_000);
  const timed=performance.now(),empty=await a.call("hub_room_read",{room:w.roomId,since:result.data.messages[0].id,wait:1});
  expect(empty.data).toMatchObject({messages:[],more:false});
  expect(performance.now()-timed).toBeGreaterThanOrEqual(900);
  // Something already newer than since returns at once.
  expect((await a.call("hub_room_read",{room:w.roomId,since,wait:20})).data.messages).toHaveLength(1);
  expect(await a.call("hub_room_read",{room:w.roomId,wait:5})).toMatchObject({ok:false,code:"invalid"});
  expect(await a.call("hub_room_read",{room:w.roomId,since,wait:21})).toMatchObject({ok:false,code:"invalid"});
},20_000);
it.each(["disconnect","room-apps-off"])("M-4215: %s ends an open wait at once",async how=>{
  const w=await world(),a=await w.app(),since=await anchor(w,a);
  const waiting=a.call("hub_room_read",{room:w.roomId,since,wait:15});
  await new Promise(r=>setTimeout(r,300));
  const appId=(rig!.db.prepare("SELECT id FROM hub_mcp_apps").get() as {id:string}).id;
  const ended=performance.now();
  expect((how==="disconnect"?await rig!.call(w.browser,"DELETE",`/hub/v1/me/ai-apps/${appId}`)
    :await rig!.call(w.admin,"PATCH",`/hub/v1/rooms/${w.roomId}/ai-apps`,{enabled:false})).status).toBe(200);
  expect(await waiting).toMatchObject({ok:false,code:"revoked"});
  expect(performance.now()-ended).toBeLessThan(2_000);
},20_000);
it("M-4215: caps open waits at two per person across apps",async()=>{
  const w=await world(),a=await w.app(),b=await w.app(),since=await anchor(w,a),waiting=subscribed();
  const open=[a.call("hub_room_read",{room:w.roomId,since,wait:15}),b.call("hub_room_read",{room:w.roomId,since,wait:15})];
  await waiting(2);
  expect(await b.call("hub_room_read",{room:w.roomId,since,wait:15})).toMatchObject({ok:false,code:"backpressure",retryAt:expect.any(Number)});
  // Reads without wait stay available; the open waits end on the next post.
  expect((await a.call("hub_room_read",{room:w.roomId,since})).data.messages).toEqual([]);
  expect((await post(w,"Release")).status).toBe(200);
  for(const r of await Promise.all(open))expect(r.data.messages).toHaveLength(1);
  expect((await a.call("hub_room_read",{room:w.roomId,since,wait:1})).data.messages).toHaveLength(1);
  // Refusals never release a slot: after three refused waits, two still open and the third is still refused.
  const next=(await a.call("hub_room_read",{room:w.roomId})).data.messages.at(-1).id as string,again=subscribed();
  const held=[a.call("hub_room_read",{room:w.roomId,since:next,wait:15}),b.call("hub_room_read",{room:w.roomId,since:next,wait:15})];
  await again(2);
  for(let i=0;i<3;i++)expect(await b.call("hub_room_read",{room:w.roomId,since:next,wait:15})).toMatchObject({ok:false,code:"backpressure"});
  expect((await post(w,"Release again")).status).toBe(200);
  for(const r of await Promise.all(held))expect(r.data.messages).toHaveLength(1);
  const last=(await a.call("hub_room_read",{room:w.roomId})).data.messages.at(-1).id as string,third=subscribed();
  const reopened=[a.call("hub_room_read",{room:w.roomId,since:last,wait:15}),b.call("hub_room_read",{room:w.roomId,since:last,wait:15})];
  await third(2);
  expect(await a.call("hub_room_read",{room:w.roomId,since:last,wait:15})).toMatchObject({ok:false,code:"backpressure"});
  expect((await post(w,"Release last")).status).toBe(200);
  for(const r of await Promise.all(reopened))expect(r.data.messages).toHaveLength(1);
},30_000);
it("M-4215: caps open waits at sixteen per Hub",async()=>{
  const w=await world(),first=await w.app(),apps:Awaited<ReturnType<typeof w.app>>[]=[],open:Promise<any>[]=[];
  for(let i=0;i<8;i++){
    const key=rig!.addPerson(`waiter${i}`,`Waiter ${i}`),who=await rig!.signIn(`waiter${i}`);
    expect((await rig!.call(w.admin,"POST",`/hub/v1/rooms/${w.roomId}/members`,{kind:"person",id:personKeyString(key)})).status).toBe(200);
    apps.push(await w.app(undefined,who));
  }
  const since=await anchor(w,first),waiting=subscribed();
  for(const app of apps)open.push(app.call("hub_room_read",{room:w.roomId,since,wait:15}),app.call("hub_room_read",{room:w.roomId,since,wait:15}));
  await waiting(16);
  expect(await first.call("hub_room_read",{room:w.roomId,since,wait:15})).toMatchObject({ok:false,code:"backpressure"});
  expect((await post(w,"Release all")).status).toBe(200);
  for(const r of await Promise.all(open))expect(r.data.messages).toHaveLength(1);
},30_000);
it("M-4215: a post committed while the first read is still running is returned at once, not at the timeout",async()=>{
  const w=await world(),a=await w.app(),since=await anchor(w,a),original=HubGroupRooms.prototype.messages;let raced=false;
  // The post lands after the first read took its page but before the wait subscribes (Fable's probe on #4908).
  vi.spyOn(HubGroupRooms.prototype,"messages").mockImplementation(async function(this:HubGroupRooms,...args:Parameters<HubGroupRooms["messages"]>){
    const page=await original.apply(this,args);
    if(!raced){raced=true;expect((await post(w,"Raced")).status).toBe(200);}
    return page;
  });
  const started=performance.now(),result=await a.call("hub_room_read",{room:w.roomId,since,wait:4});
  expect(result.data.messages.map((m:{text:string})=>m.text)).toEqual(["Raced"]);
  expect(performance.now()-started).toBeLessThan(2_000);
},20_000);

it("S-376: a human-only notice neither wakes a waiting app nor takes a slot in its room history", async () => {
  const w = await world(), { e, link } = await w.exposure(), a = await w.app(), since = await anchor(w, a);
  const reads = vi.spyOn(HubGroupRooms.prototype, "messages");
  const ready = subscribed();
  const wait = a.call("hub_room_read", { room: w.roomId, since, wait: 10 });
  await ready(1);
  // Initial page and since check, then the same pair after subscribing.
  await vi.waitFor(() => expect(reads.mock.calls.length).toBe(4));
  const rooms = reads.mock.contexts[0]!;
  if (!(rooms instanceof HubGroupRooms)) throw Error("Missing room service");
  const target = { issuer: randomUUID(), realm: w.member.realm, person: w.member.objectId, membership: 1,
    fleet: link.fleetId, agent: "atlas", generation: randomUUID(), exposure: e.id, source: "room" as const,
    conversation: w.roomId, authorization: 1, setting: 1 };
  const operation = randomUUID();
  rooms.bindSecret(operation, target);
  rooms.confirmSecret(operation, target, { state: "stored", level: "top_secret", revision: randomUUID(), savedAt: w.now() }, () => true);
  await new Promise<void>(resolve => setImmediate(resolve));
  const count = reads.mock.calls.length;
  const human = await rig!.call(w.browser, "GET", "/hub/v1/rooms/" + w.roomId + "/messages");
  const notice = human.json.messages.at(-1);
  const latest = await a.call("hub_room_read", { room: w.roomId, limit: 1 });
  await post(w, "After notice");
  const result = await wait;
  expect(notice.system.kind).toBe("secret-sent");
  expect.soft(count).toBe(4);
  expect.soft(latest.data.messages.map((m: { id: string }) => m.id)).toEqual([since]);
  expect(result.data.messages.map((m: { text: string }) => m.text)).toEqual(["After notice"]);
  for (const cursor of ["since", "before"]) {
    expect((await a.call("hub_room_read", { room: w.roomId, [cursor]: notice.id })).ok).toBe(false);
  }
});

const receiptWindow=30*24*60*60_000;
function seedOperations(count:number,settled:boolean,at:number) {
  rig!.db.prepare(`WITH RECURSIVE ids(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM ids WHERE n<?)
    INSERT INTO hub_mcp_calls(app_id,operation_id,kind,digest,room_id,message_id,created_at)
    SELECT app_id,'seed-'||n,kind,digest,room_id,CASE WHEN ? THEN message_id END,?
    FROM ids CROSS JOIN hub_mcp_calls WHERE operation_id=?`).run(count,Number(settled),at,
      (rig!.db.prepare("SELECT operation_id FROM hub_mcp_calls LIMIT 1").get() as {operation_id:string}).operation_id);
}

it("admits new work beside 4096 receipts, preserves exact retries through day 30 and prunes only older receipts",async()=>{
  const w=await world(),a=await w.app(),db=rig!.db;
  const input={room:w.roomId,text:"First post",operationId:randomUUID()};
  const first=await a.call("hub_room_post",input);
  expect(first).toMatchObject({ok:true});
  const boundary=w.now()-receiptWindow;
  db.prepare("UPDATE hub_mcp_calls SET created_at=?").run(boundary);
  seedOperations(4095,true,w.now());
  expect(await a.call("hub_room_post",{room:w.roomId,text:"New post"})).toMatchObject({ok:true});
  expect(await a.call("hub_room_post",input)).toEqual(first);
  expect(await a.call("hub_room_post",{...input,text:"Changed"})).toMatchObject({ok:false,code:"conflict"});
  expect(db.prepare("SELECT used FROM hub_mcp_budgets WHERE kind='post'").get()).toEqual({used:2});
  expect(db.prepare("SELECT count(*) AS n FROM hub_mcp_calls").get()).toEqual({n:4097});
  w.advance(1);
  expect(await a.call("hub_room_post",{room:w.roomId,text:"Next post"})).toMatchObject({ok:true});
  expect(db.prepare("SELECT 1 FROM hub_mcp_calls WHERE operation_id=?").get(input.operationId)).toBeUndefined();
  expect(db.prepare("SELECT count(*) AS n FROM hub_mcp_calls").get()).toEqual({n:4097});
});

it("keeps old reservations, permits a retry at capacity and dates the receipt from settlement",async()=>{
  const w=await world(),a=await w.app(),db=rig!.db;
  const input={room:w.roomId,text:"Reserved post",operationId:randomUUID()};
  const first=await a.call("hub_room_post",input);
  expect(first).toMatchObject({ok:true});
  // Model an uncertain outcome after the room committed but before the ledger recorded its receipt.
  const old=w.now()-receiptWindow-1;
  db.prepare("UPDATE hub_mcp_calls SET created_at=?,message_id=NULL").run(old);
  seedOperations(4095,false,old);
  const next={room:w.roomId,text:"Next post",operationId:randomUUID()};
  expect(await a.call("hub_room_post",next)).toMatchObject({ok:false,code:"backpressure"});
  expect(await a.call("hub_room_post",input)).toEqual(first);
  expect(await a.call("hub_room_post",next)).toMatchObject({ok:true});
  expect(db.prepare("SELECT count(*) AS n FROM hub_mcp_calls WHERE message_id IS NULL AND created_at=?").get(old)).toEqual({n:4095});
  expect(db.prepare("SELECT created_at FROM hub_mcp_calls WHERE operation_id=?").get(input.operationId)).toEqual({created_at:w.now()});
  expect(db.prepare("SELECT used FROM hub_mcp_budgets WHERE kind='post'").get()).toEqual({used:2});
});
