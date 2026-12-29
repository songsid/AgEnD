/** Own SQLite/Hub contexts and inert company directory; no live Hub, AD or external app. */
import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHubUnitOfWork, hubTxDatabase } from "../src/hub/db.js";
import { stamped } from "../src/hub/mcp/read-stamp.js";
import { HubMcpPolicy } from "../src/hub/mcp/policy.js";
import { afterEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { HubCore } from "../src/hub/http/core.js";
import { HubMcpAuth, HUB_MCP_APP_IDLE, HUB_MCP_ACCESS_TTL, HUB_MCP_SCOPES } from "../src/hub/mcp/auth.js";
import { HubSessions } from "../src/hub/sessions.js";
import { HubProtocolError } from "../src/hub/validation.js";
import { advanceHubSessionEpoch } from "../src/hub/session-epoch.js";

let rig: Awaited<ReturnType<typeof s3bRig>> | undefined;
afterEach(async () => { await rig?.close(); rig = undefined; });
const verifier = "v".repeat(43), resource = "https://hub.example.test/mcp", uri = "http://127.0.0.1:43123/callback";
const registration = {client_name:"Example AI",redirect_uris:[uri],grant_types:["authorization_code","refresh_token"],response_types:["code"],token_endpoint_auth_method:"none"};
async function world(realAudit = false) {
  let now = 1_800_000_000_000, allowed = true, revision = 1;
  rig = await s3bRig({now:()=>now,realAudit}); rig.addPerson("member","Example Person"); rig.addPerson("other","Other Person");
  const core = new HubCore(rig.httpDeps,rig.sql), sessions = new HubSessions(core);
  const browser = async (login = "member") => { const b = await rig!.signIn(login); return sessions.context({headers:{cookie:b.cookie}} as IncomingMessage); };
  const policy = {authorize:async (_person:unknown,current:()=>boolean) => {
    if(!allowed) throw new HubProtocolError("denied"); const saved = revision;
    return {assertCurrent:()=>{if(!allowed || !current() || saved !== revision) throw new HubProtocolError("denied");}};
  }};
  const auth = new HubMcpAuth(core,policy), client = auth.register(registration);
  const begin = (extra: Record<string,unknown> = {}) => auth.begin({client_id:client.client_id,redirect_uri:uri,response_type:"code",code_challenge_method:"S256",
    code_challenge:createHash("sha256").update(verifier).digest("base64url"),resource,state:"app-state",...extra});
  const approve = async (selection = [...HUB_MCP_SCOPES], ctx?: Awaited<ReturnType<typeof browser>>) => {
    const pending = begin(); const url = new URL(await auth.approve(ctx ?? await browser(),pending.request,selection)); return {code:url.searchParams.get("code")!,url}; };
  const exchange = (code: string, extra: Record<string,unknown> = {}) => auth.exchangeCode({client_id:client.client_id,code,code_verifier:verifier,redirect_uri:uri,resource,...extra});
  const connected = async () => exchange((await approve()).code);
  return {core,sessions,auth,client,browser,begin,approve,exchange,connected,policy,now:()=>now,advance:(ms:number)=>{now+=ms;},disable:()=>{allowed=false;revision++;},enable:()=>{allowed=true;revision++;}};
}
it("registers a bounded public MCP app without a secret or person supplied by the app", async () => {
  rig = await s3bRig();
  const auth = new HubMcpAuth(new HubCore(rig.httpDeps, rig.sql), { authorize: async () => ({ assertCurrent() {} }) });
  expect(auth.register({ client_name: "Example AI", redirect_uris: ["http://127.0.0.1:43123/callback"],
    grant_types: ["authorization_code","refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }))
    .toMatchObject({ client_id: expect.any(String), token_endpoint_auth_method: "none" });
});
it("validates public registration and prevents external/injected redirect schemes",async()=>{
  const w=await world();
  for(const value of ["http://example.test/callback","javascript:alert(1)","https://name:pw@example.test/callback","https://example.test/callback#fragment"])
    expect(()=>w.auth.register({...registration,redirect_uris:[value]})).toThrow();
  expect(w.auth.register({...registration,person:"chosen-by-app",client_uri:"https://app.example.test"})).not.toHaveProperty("person");
  expect(()=>w.auth.register({...registration,token_endpoint_auth_method:"client_secret_post"})).toThrow();
  expect(()=>w.auth.register({...registration,client_name:"Example\nAdmin"})).toThrow();
});
it("binds consent, code and tokens to the company person, client, resource, redirect and S256 verifier",async()=>{
  const w=await world(), ctx=await w.browser(), request=w.begin();
  expect(await w.auth.preview(ctx,request.request)).toEqual({name:"Example AI",scopes:[...HUB_MCP_SCOPES],redirectOrigin:new URL(uri).origin});
  const target=new URL(await w.auth.approve(ctx,request.request,["rooms:read"])), code=target.searchParams.get("code")!;
  expect(target.searchParams.get("state")).toBe("app-state");
  for(const extra of [{client_id:"a".repeat(43)},{redirect_uri:"http://127.0.0.1:43124/callback"},{resource:"https://other.test/mcp"},{code_verifier:"x".repeat(43)}])
    await expect(w.exchange(code,extra)).rejects.toMatchObject({error:"invalid_grant"});
  const tokens=await w.exchange(code), identity=await w.auth.authenticate(tokens.access_token);
  expect(identity.scopes).toEqual(["rooms:read"]);
  expect(await identity.context.requirePerson()).toEqual(rig!.people.get("member")!.key);
  await expect(identity.context.requireAdmin()).rejects.toMatchObject({code:"denied"});
  await expect(w.exchange(code)).rejects.toMatchObject({error:"invalid_grant"});
  await expect(w.auth.approve(ctx,request.request,["rooms:read"])).rejects.toMatchObject({error:"invalid_request"});
  const stored=JSON.stringify(rig!.db.prepare("SELECT * FROM hub_mcp_tokens").all());
  expect(stored).not.toContain(tokens.access_token); expect(stored).not.toContain(tokens.refresh_token);
});
it("never redirects to an unregistered callback and permits only the loopback port to vary",async()=>{
  const w=await world();
  for(const extra of [{redirect_uri:"https://other.test/callback"},{redirect_uri:"http://localhost:43123/callback"},{redirect_uri:uri+"/other"},{resource:"https://other.test/mcp"},{code_challenge_method:"plain"},{scope:"admin"}])
    expect(()=>w.begin(extra)).toThrow();
  expect(w.begin({redirect_uri:"http://127.0.0.1:53234/callback"}).request).toBeTruthy();
});
it("refuses an expanded consent selection, cancellation replay and expired pending requests/codes",async()=>{
  const w=await world(), ctx=await w.browser(), pending=w.begin({scope:"rooms:read"});
  await expect(w.auth.approve(ctx,pending.request,["rooms:post"])).rejects.toMatchObject({error:"invalid_scope"});
  const cancelled=new URL(w.auth.cancel(pending.request)); expect(cancelled.searchParams.get("error")).toBe("access_denied");
  await expect(w.auth.preview(ctx,pending.request)).rejects.toThrow();
  const code=(await w.approve()).code;w.advance(60_000); await expect(w.exchange(code)).rejects.toMatchObject({error:"invalid_grant"});
  const old=w.begin();w.advance(10*60_000);await expect(w.auth.preview(await w.browser(),old.request)).rejects.toThrow();
});
it("requires an enabled feature permit and a live directory browser, never local-host repair authority",async()=>{
  const w=await world(), ctx=await w.browser(), pending=w.begin();
  const off=new HubMcpAuth(w.core); await expect(off.preview(ctx,pending.request)).rejects.toMatchObject({error:"temporarily_unavailable"});
  const local={...ctx,current:async()=>({kind:"local-host" as const,sessionId:"host",directoryBinding:rig!.admin})};
  await expect(w.auth.approve(local,pending.request,["rooms:read"])).rejects.toMatchObject({error:"access_denied"});
  rig!.setEligible("member",false); await rig!.refreshPerson("member"); await expect(w.auth.approve(ctx,pending.request,["rooms:read"])).rejects.toThrow();
  expect(rig!.db.prepare("SELECT * FROM hub_mcp_apps").all()).toHaveLength(0);
});
it("rotates refresh tokens, binds them to the client/resource and only narrows consent",async()=>{
  const w=await world(), tokens=await w.connected();
  const refresh=(extra:Record<string,unknown>={})=>w.auth.refresh({client_id:w.client.client_id,refresh_token:tokens.refresh_token,resource,...extra});
  await expect(refresh({client_id:"x".repeat(43)})).rejects.toThrow(); await expect(refresh({resource:"https://other.test/mcp"})).rejects.toThrow();
  const identity=await w.auth.authenticate(tokens.access_token), narrowed=await refresh({scope:"rooms:read"});
  expect(narrowed.scope).toBe("rooms:read"); expect(identity.context.isCurrent!()).toBe(false);
  expect((await w.auth.authenticate(narrowed.access_token)).scopes).toEqual(["rooms:read"]);
  await expect(identity.context.requirePerson()).rejects.toThrow();
  expect((await w.auth.authenticate(narrowed.access_token)).scopes).toEqual(["rooms:read"]);
  await expect(refresh()).rejects.toThrow();
  await expect(w.auth.refresh({client_id:w.client.client_id,refresh_token:narrowed.refresh_token,resource,scope:"rooms:post"})).rejects.toMatchObject({error:"invalid_scope"});
});
it("disconnects an app also when that can't be recorded; connecting one still needs its record (M-5863)",async()=>{
  const w=await world(), tokens=await w.connected(), identity=await w.auth.authenticate(tokens.access_token);
  rig!.setAuditFails(true,"mcp.disconnected");
  await w.auth.disconnect(await w.browser(),identity.appId);
  await expect(w.auth.authenticate(tokens.access_token)).rejects.toThrow();
  rig!.setAuditFails(true,"mcp.connected");await expect(w.connected()).rejects.toThrow();
});
it("disconnect is owner-only and immediately fences an already-created context and both token kinds",async()=>{
  const w=await world(), tokens=await w.connected(), identity=await w.auth.authenticate(tokens.access_token);
  await expect(w.auth.disconnect(await w.browser("other"),identity.appId)).rejects.toThrow();
  expect((await w.auth.list(await w.browser()))[0]).toMatchObject({id:identity.appId,name:"Example AI"});
  await w.auth.disconnect(await w.browser(),identity.appId);
  expect(identity.context.isCurrent!()).toBe(false);await expect(identity.context.requirePerson()).rejects.toThrow();
  await expect(w.auth.authenticate(tokens.access_token)).rejects.toThrow();
  await expect(w.auth.refresh({client_id:w.client.client_id,refresh_token:tokens.refresh_token,resource})).rejects.toThrow();
  expect(await w.auth.list(await w.browser())).toEqual([]);
});
it("ends disabled or no-longer-allowed app grants on the next call and audits each end once",async()=>{
  const w=await world(), tokens=await w.connected(), identity=await w.auth.authenticate(tokens.access_token);
  rig!.setEligible("member",false); await rig!.refreshPerson("member");await expect(w.auth.authenticate(tokens.access_token)).rejects.toThrow();
  expect(identity.context.isCurrent!()).toBe(false);
  expect(rig!.audits.filter(a=>a.action==="mcp.ended")).toHaveLength(1);
  rig!.setEligible("member",true); await rig!.refreshPerson("member"); const second=await w.connected(), secondId=await w.auth.authenticate(second.access_token);
  w.disable(); expect(secondId.context.isCurrent!()).toBe(false);
  await expect(w.auth.authenticate(second.access_token)).rejects.toThrow();
  expect(rig!.audits.filter(a=>a.action==="mcp.ended")).toHaveLength(2);
});
it("uses short access expiry and the exact 30-day idle boundary for refresh",async()=>{
  const w=await world(), tokens=await w.connected();w.advance(HUB_MCP_ACCESS_TTL);
  await expect(w.auth.authenticate(tokens.access_token)).rejects.toThrow();
  w.advance(HUB_MCP_APP_IDLE-HUB_MCP_ACCESS_TTL-1);
  const next=await w.auth.refresh({client_id:w.client.client_id,refresh_token:tokens.refresh_token,resource});
  w.advance(HUB_MCP_APP_IDLE);await expect(w.auth.refresh({client_id:w.client.client_id,refresh_token:next.refresh_token,resource})).rejects.toThrow();
  expect(rig!.audits.filter(a=>a.action==="mcp.ended"&&a.reasonCode==="expired")).toHaveLength(1);
});
it("only one concurrent code exchange and refresh can consume the same credential",async()=>{
  const w=await world(), code=(await w.approve()).code;
  const results=await Promise.allSettled([w.exchange(code),w.exchange(code)]);
  expect(results.filter(r=>r.status==="fulfilled")).toHaveLength(1);
  const tokens=(results.find(r=>r.status==="fulfilled") as PromiseFulfilledResult<Awaited<ReturnType<typeof w.exchange>>>).value;
  const value={client_id:w.client.client_id,refresh_token:tokens.refresh_token,resource};
  const refreshed=await Promise.allSettled([w.auth.refresh(value),w.auth.refresh(value)]);
  expect(refreshed.filter(r=>r.status==="fulfilled")).toHaveLength(1);
});
it("refuses a disconnected grant after a held directory check and never revives it",async()=>{
  const w=await world(), tokens=await w.connected(), identity=await w.auth.authenticate(tokens.access_token), ctx=await w.browser();
  let release!:()=>void, entered!:()=>void;
  const held=new Promise<void>(r=>{release=r;}), start=new Promise<void>(r=>{entered=r;});
  rig!.forgetEligibility("member"); // M-4143: no kept answer, so the check reads the directory
  const check=rig!.directory.checkEligibility.bind(rig!.directory);
  const spy=vi.spyOn(rig!.directory,"checkEligibility").mockImplementationOnce(async p=>{entered();await held;return check(p);});
  const pending=w.auth.authenticate(tokens.access_token);await start;
  await w.auth.disconnect(ctx,identity.appId);release();
  await expect(pending).rejects.toThrow();spy.mockRestore();
  expect(rig!.db.prepare("SELECT state FROM hub_mcp_apps WHERE id=?").get(identity.appId)).toEqual({state:"ended"});
});
it("fails closed on an unavailable directory without permanently ending an eligible grant",async()=>{
  const w=await world(), tokens=await w.connected();
  rig!.forgetEligibility("member"); // M-4143: no kept answer, so the check reads the directory
  const spy=vi.spyOn(rig!.directory,"checkEligibility").mockResolvedValueOnce({eligible:false,reason:"unavailable"});
  await expect(w.auth.authenticate(tokens.access_token)).rejects.toThrow();spy.mockRestore();
  expect(rig!.audits.filter(a=>a.action==="mcp.ended")).toHaveLength(0);
  expect((await w.auth.authenticate(tokens.access_token)).name).toBe("Example AI");
});
it("records connect and consent scopes without raw credentials and makes concurrent app use independent",async()=>{
  const w=await world(), tokens=await w.connected();w.advance(1);
  const identities=await Promise.all([w.auth.authenticate(tokens.access_token),w.auth.authenticate(tokens.access_token)]);
  expect(identities.every(i=>i.context.isCurrent!())).toBe(true);
  expect(rig!.audits.filter(a=>a.action==="mcp.consented")).toMatchObject([{reasonCode:HUB_MCP_SCOPES.join(" ")}]);
  const audit=JSON.stringify(rig!.audits);expect(audit).not.toContain(tokens.access_token);expect(audit).not.toContain(tokens.refresh_token);
});
it("writes lifecycle actions through the real transactional Hub audit",async()=>{
  const w=await world(true), tokens=await w.connected(), identity=await w.auth.authenticate(tokens.access_token);
  await w.auth.disconnect(await w.browser(),identity.appId);
  const rows=rig!.db.prepare("SELECT action,reason_code,code_id FROM hub_audit WHERE action LIKE 'mcp.%' ORDER BY sequence").all();
  expect(rows).toMatchObject([{action:"mcp.connected",code_id:identity.appId},
    {action:"mcp.consented",reason_code:HUB_MCP_SCOPES.join(" ")},{action:"mcp.disconnected"}]);
});
it("fences directory epoch changes and rejects browser/member credentials as app tokens",async()=>{
  const w=await world(), tokens=await w.connected(), identity=await w.auth.authenticate(tokens.access_token), browser=await rig!.signIn("member");
  await expect(w.auth.authenticate(browser.cookie.split("=")[1]!)).rejects.toThrow();
  rig!.httpDeps.uow.atomic(tx=>advanceHubSessionEpoch(rig!.sql(tx),w.core.directoryEpoch));
  expect(identity.context.isCurrent!()).toBe(false);await expect(w.auth.authenticate(tokens.access_token)).rejects.toThrow();
});
it("does not consume an authorization code or leave a connected app on an audit failure",async()=>{
  const w=await world(), ctx=await w.browser(), pending=w.begin();
  rig!.setAuditFails(true);await expect(w.auth.approve(ctx,pending.request,["rooms:read"])).rejects.toThrow();
  expect(rig!.db.prepare("SELECT * FROM hub_mcp_apps").all()).toHaveLength(0);
  rig!.setAuditFails(false);expect(await w.auth.approve(ctx,pending.request,["rooms:read"])).toContain("code=");
});
it.each(["preview","approve","list","disconnect"] as const)("refuses an app token context at the browser-only %s boundary",async method=>{
  const w=await world(), tokens=await w.exchange((await w.approve(["rooms:read"])).code), identity=await w.auth.authenticate(tokens.access_token), pending=w.begin();
  const action=method==="preview"?()=>w.auth.preview(identity.context,pending.request):method==="approve"?()=>w.auth.approve(identity.context,pending.request,[...HUB_MCP_SCOPES])
    :method==="list"?()=>w.auth.list(identity.context):()=>w.auth.disconnect(identity.context,identity.appId);
  await expect(action()).rejects.toMatchObject({error:"access_denied"});
  expect(rig!.db.prepare("SELECT scopes,state FROM hub_mcp_apps").all()).toEqual([{scopes:JSON.stringify(["rooms:read"]),state:"active"}]);
});
it("an observed authoritative policy denial ends every app for that person before re-enable",async()=>{
  const w=await world(), a=await w.connected(), b=await w.connected();w.disable();
  await expect(w.auth.authenticate(a.access_token)).rejects.toThrow();w.enable();
  await expect(w.auth.authenticate(a.access_token)).rejects.toThrow();
  await expect(w.auth.authenticate(b.access_token)).rejects.toThrow();
  expect(rig!.db.prepare("SELECT state FROM hub_mcp_apps").all()).toEqual([{state:"ended"},{state:"ended"}]);
});
it("missing policy wiring refuses temporarily without ending any grants",async()=>{
  const w=await world(), tokens=await w.connected(), missing=new HubMcpAuth(w.core);
  await expect(missing.authenticate(tokens.access_token)).rejects.toMatchObject({error:"temporarily_unavailable"});
  expect((await w.auth.authenticate(tokens.access_token)).name).toBe("Example AI");
  expect(rig!.audits.filter(a=>a.action==="mcp.ended")).toEqual([]);
});
it("the policy disable hook ends even unused grants atomically before a later re-enable",async()=>{
  const w=await world(), a=await w.connected(), b=await w.exchange((await w.approve([...HUB_MCP_SCOPES],await w.browser("other"))).code);
  w.core.atomic(()=>w.auth.revokePolicyGrants({kind:"all"},"feature-disabled"));w.disable();w.enable();
  await expect(w.auth.authenticate(a.access_token)).rejects.toThrow();
  await expect(w.auth.authenticate(b.access_token)).rejects.toThrow();
  expect(rig!.audits.filter(a=>a.action==="mcp.ended")).toMatchObject([{reasonCode:"feature-disabled"},{reasonCode:"feature-disabled"}]);
});
it("ends every app in a policy sweep, also when the record of the second one can't be written (M-5863)",async()=>{
  const w=await world(), a=await w.connected(), b=await w.connected(), append=rig!.httpDeps.audit.append.bind(rig!.httpDeps.audit);let ends=0;
  const spy=vi.spyOn(rig!.httpDeps.audit,"append").mockImplementation((tx,event)=>{
    if(event.action==="mcp.ended"&&++ends===2)throw new Error("Owned audit failure");return append(tx,event);
  });
  w.auth.revokePolicyGrants({kind:"all"},"feature-disabled");spy.mockRestore();
  await expect(w.auth.authenticate(a.access_token)).rejects.toThrow();
  await expect(w.auth.authenticate(b.access_token)).rejects.toThrow();
  expect([ends,rig!.audits.filter(event=>event.action==="mcp.ended").length]).toEqual([2,1]);
});

it("isolates Gateway consent, code, access and refresh from MCP and ends the family on replay",async()=>{
  const w=await world(), ctx=await w.browser(), gateway=w.auth.gatewayResource;
  const scopes=["agents:answer","agents:state"];
  const args={resource:gateway,scope:scopes.join(" "),agents:JSON.stringify(["one","two"].map(ref=>({ref,name:ref,tool:"Orca"})))};
  expect(()=>w.begin(args)).toThrow();
  w.core.atomic(db=>db.exec("UPDATE hub_gateway_settings SET enabled=1"));
  expect(()=>w.begin({...args,scope:undefined})).toThrow();
  expect(()=>w.begin({...args,scope:"agents:answer rooms:read"})).toThrow();
  const {request}=w.begin(args);
  expect((await w.auth.preview(ctx,request)).agents).toHaveLength(2);
  await expect(w.auth.approve(ctx,request,scopes,["other"])).rejects.toThrow();
  const code=new URL(await w.auth.approve(ctx,request,scopes,["one"])).searchParams.get("code")!;
  await expect(w.exchange(code)).rejects.toThrow();
  const tokens=await w.exchange(code,{resource:gateway});
  expect(tokens.agents).toEqual([{ref:"one",id:expect.any(String)}]);
  await expect(w.auth.authenticate(tokens.access_token)).rejects.toThrow();
  const link=await w.auth.authenticateGateway(tokens.access_token);
  w.core.atomic(db=>db.exec("UPDATE hub_gateway_settings SET enabled=0"));
  expect(link.current()).toBe(false);
  w.core.atomic(db=>db.exec("UPDATE hub_gateway_settings SET enabled=1"));
  expect(link.current()).toBe(true);
  await expect(w.auth.linkPrincipal(link.appId)).rejects.toThrow();
  await expect(w.auth.authenticateGateway((await w.connected()).access_token)).rejects.toThrow();
  const refresh={client_id:w.client.client_id,resource:gateway,refresh_token:tokens.refresh_token};
  await expect(w.auth.refresh({...refresh,resource})).rejects.toThrow();
  const next=await w.auth.refresh(refresh);
  expect(link.current()).toBe(true);
  await expect(w.auth.refresh(refresh)).rejects.toThrow();
  expect(link.current()).toBe(false);
  await expect(w.auth.authenticateGateway(next.access_token)).rejects.toThrow();
});

it("fences the winner too if two clients race the same Gateway refresh token",async()=>{
  const w=await world(),ctx=await w.browser(),resource=w.auth.gatewayResource;
  w.core.atomic(db=>db.exec("UPDATE hub_gateway_settings SET enabled=1"));
  const scopes=["agents:answer","agents:state"];
  const {request}=w.begin({resource,scope:scopes.join(" "),agents:JSON.stringify([{ref:"a",name:"Example",tool:"Orca"}])});
  const code=new URL(await w.auth.approve(ctx,request,scopes,["a"])).searchParams.get("code")!;
  const original=await w.exchange(code,{resource});
  const rotate=()=>w.auth.refresh({client_id:w.client.client_id,resource,refresh_token:original.refresh_token});
  const results=await Promise.allSettled([rotate(),rotate()]);
  expect(results.filter(r=>r.status==="rejected")).toHaveLength(1);
  const winner=results.find(r=>r.status==="fulfilled");
  if(!winner)throw Error("no successful rotation");
  await expect(w.auth.authenticateGateway(winner.value.access_token)).rejects.toThrow();
});

it("debounces app activity for 60 seconds without extending a held bearer's lifetime", async () => {
  const w = await world(), tokens = await w.connected(), start = w.now();
  const seen = () => rig!.db.prepare("SELECT seen_at FROM hub_mcp_apps").pluck().get();
  w.advance(59_999);
  const p = await w.auth.authenticate(tokens.access_token);
  expect(seen()).toBe(start);
  await p.context.requirePerson();
  w.advance(1);
  await w.auth.authenticate(tokens.access_token);
  expect(seen()).toBe(start + 60_000);
  expect(p.context.isCurrent!()).toBe(true);
  w.advance(HUB_MCP_ACCESS_TTL - 60_000);
  expect(p.context.isCurrent!()).toBe(false);
});

it("detects revocation inside the same transaction", async () => {
  const w = await world(), tokens = await w.connected(), p = await w.auth.authenticate(tokens.access_token);
  expect(p.context.isCurrent!()).toBe(true);
  expect(() => w.core.atomic(db => {
    db.prepare("DELETE FROM hub_mcp_tokens WHERE kind='access'").run();
    expect(p.context.isCurrent!()).toBe(false);
    throw new Error("rollback");
  })).toThrow("rollback");
  expect(p.context.isCurrent!()).toBe(true);
  w.advance(HUB_MCP_ACCESS_TTL);
  expect(p.context.isCurrent!()).toBe(false);
});

it("invalidates a held bearer after a second SQLite connection commits, and never trusts nested snapshots", async () => {
  const w = await world(), tokens = await w.connected();
  const dir = mkdtempSync(join(tmpdir(), "hub-mcp-"));
  try {
    const path = join(dir, "scratch.sqlite");
    await rig!.db.backup(path);
    const db = new Database(path), other = new Database(path);
    try {
      const core = new HubCore({ ...rig!.httpDeps, uow: createHubUnitOfWork(db) }, hubTxDatabase);
      const p = await new HubMcpAuth(core, w.policy).authenticate(tokens.access_token);
      expect(p.context.isCurrent!()).toBe(true);
      const nested = core.atomic(() => stamped(core, () => true));
      expect(nested.unchanged()).toBe(false);
      other.prepare("DELETE FROM hub_mcp_tokens WHERE kind='access'").run();
      expect(p.context.isCurrent!()).toBe(false);
      await expect(p.context.requirePerson()).rejects.toThrow();
    } finally { other.close(); db.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("keeps a request bound to its live policy revision and checks expiry even when SQLite is unchanged", async () => {
  const w = await world(), tokens = await w.connected();
  rig!.db.exec("UPDATE hub_mcp_settings SET enabled=1, everyone=1");
  const auth = new HubMcpAuth(w.core, new HubMcpPolicy(w.core, () => {}));
  const first = await auth.authenticate(tokens.access_token);
  expect(first.context.isCurrent!()).toBe(true);
  rig!.db.exec("UPDATE hub_mcp_settings SET revision=revision+1");
  expect(first.context.isCurrent!()).toBe(false);
  const next = await auth.authenticate(tokens.access_token);
  w.advance(HUB_MCP_ACCESS_TTL);
  expect(next.context.isCurrent!()).toBe(false);
});

it("checks the app idle deadline on a held identity even with no intervening writes", async () => {
  const w = await world(), tokens = await w.connected();
  // Isolate the idle fence from the normally shorter access-token lifetime.
  rig!.db.prepare("UPDATE hub_mcp_tokens SET expires_at=? WHERE kind='access'").run(w.now() + HUB_MCP_APP_IDLE + 1);
  const p = await w.auth.authenticate(tokens.access_token);
  const current = () => p.context.isIdentityCurrent!(rig!.people.get("member")!.key, `mcp:${p.appId}`);
  w.advance(HUB_MCP_APP_IDLE - 1);
  expect(current()).toBe(true);
  w.advance(1);
  expect(current()).toBe(false);
});

it("refuses an app whose scopes change during the policy await, before stamping its rows", async () => {
  const w = await world(), tokens = await w.connected();
  const authorize = w.policy.authorize;
  vi.spyOn(w.policy, "authorize").mockImplementationOnce(async (...args) => {
    const permit = await authorize(...args);
    rig!.db.prepare("UPDATE hub_mcp_apps SET scopes=?").run(JSON.stringify(["rooms:read"]));
    return permit;
  });
  await expect(w.auth.authenticate(tokens.access_token)).rejects.toMatchObject({ error: "invalid_grant" });
});

function seedClients(count: number, created: number) {
  const insert = rig!.db.prepare("INSERT INTO hub_mcp_clients(id,name,redirect_uris,created_at) VALUES(?,?,?,?)");
  rig!.db.transaction(() => {
    for (let i=0; i<count; i++) insert.run(String(i).padStart(43,"0"),"Example",JSON.stringify([uri]),created);
  })();
}
const clientCount = () => (rig!.db.prepare("SELECT count(*) AS n FROM hub_mcp_clients").get() as {n:number}).n;
const hasClient = (id: string) => !!rig!.db.prepare("SELECT 1 FROM hub_mcp_clients WHERE id=?").get(id);

it("admits a connector after 1,024 unused registrations and prunes only at 30 days since last use", async () => {
  const w = await world();
  seedClients(1023,w.now());
  const spare = w.auth.register(registration);
  w.advance(HUB_MCP_APP_IDLE - 1);
  w.auth.cancel(w.begin().request);
  w.begin({client_id:spare.client_id});
  w.auth.register(registration);
  expect(clientCount()).toBe(1026);
  w.advance(1);
  w.auth.register(registration);
  expect(clientCount()).toBe(4);
  expect(hasClient(w.client.client_id)).toBe(true);
  expect(hasClient(spare.client_id)).toBe(true);
  w.advance(HUB_MCP_APP_IDLE - 1);
  w.auth.register(registration);
  expect(hasClient(w.client.client_id)).toBe(false);
  expect(hasClient(spare.client_id)).toBe(false);
});

it("at 4,096 refuses during the grace hour, then evicts only the oldest eligible client", async () => {
  const w = await world();
  w.advance(1);
  seedClients(4094,w.now());
  w.advance(1);
  const newer = w.auth.register(registration);
  w.advance(3_600_000 - 2);
  expect(()=>w.auth.register(registration)).toThrow("temporarily_unavailable");
  w.advance(1);
  const next = w.auth.register(registration);
  expect(clientCount()).toBe(4096);
  expect(hasClient(w.client.client_id)).toBe(false);
  expect(hasClient(newer.client_id)).toBe(true);
  expect(w.begin({client_id:next.client_id}).request).toBeTruthy();
  expect(()=>w.auth.register(registration)).toThrow("temporarily_unavailable");
});

it("protects a pending request under pressure and keeps the grace period after cancellation", async () => {
  const w = await world();
  seedClients(4095,w.now());
  w.advance(3_600_001);
  const pending = w.begin();
  w.auth.register(registration);
  expect(hasClient(w.client.client_id)).toBe(true);
  expect(w.auth.cancel(pending.request)).toContain("access_denied");
  w.auth.register(registration);
  expect(hasClient(w.client.client_id)).toBe(true);
});

it("keeps an old registration with a grant and no issued token, then with live tokens and after disconnect", async () => {
  const w = await world();
  w.advance(HUB_MCP_APP_IDLE + 1);
  const {code} = await w.approve();
  // Model a grant made before last-use tracking.
  rig!.db.prepare("UPDATE hub_mcp_clients SET last_used_at=NULL").run();
  w.auth.register(registration);
  const tokens = await w.exchange(code);
  w.auth.register(registration);
  expect((await w.auth.authenticate(tokens.access_token)).scopes).toContain("rooms:read");
  w.auth.revoke({client_id:w.client.client_id,token:tokens.refresh_token});
  w.advance(HUB_MCP_APP_IDLE);
  w.auth.register(registration);
  expect(hasClient(w.client.client_id)).toBe(true);
  expect(rig!.db.pragma("foreign_key_check")).toEqual([]);
});

it("counts distinct clients with live grants and pending requests at both admission points", async () => {
  const w = await world();
  await w.connected();
  seedClients(1024,w.now());
  const spare = "0".repeat(43);
  rig!.db.prepare(`INSERT INTO hub_mcp_authorizations
    (id_hash,client_id,redirect_uri,challenge,scopes,created_at,expires_at)
    SELECT id,id,'','','[]',?,? FROM hub_mcp_clients WHERE id NOT IN (?,?)`)
    .run(w.now(),w.now()+600_000,w.client.client_id,spare);
  expect(()=>w.auth.register(registration)).toThrow("temporarily_unavailable");
  expect(()=>w.begin({client_id:spare})).toThrow("temporarily_unavailable");
  expect(w.begin().request).toBeTruthy();
  w.advance(600_000);
  expect(w.auth.register(registration).client_id).toBeTruthy();
  expect(w.begin({client_id:spare}).request).toBeTruthy();
});

it("backfills the latest authorization on upgrade without changing client issue dates", async () => {
  const { HUB_MCP_AUTH_MIGRATION, HUB_MCP_CLIENT_USAGE_MIGRATION } = await import("../src/hub/mcp/auth-schema.js");
  const db = new Database(":memory:");
  try {
    HUB_MCP_AUTH_MIGRATION.up(db);
    db.exec(`INSERT INTO hub_mcp_clients VALUES('client','Example','[]',1);
      INSERT INTO hub_mcp_authorizations VALUES('first','client','','','[]',NULL,2,4),('second','client','','','[]',NULL,3,5);`);
    HUB_MCP_CLIENT_USAGE_MIGRATION.up(db);
    HUB_MCP_CLIENT_USAGE_MIGRATION.up(db);
    expect(db.prepare("SELECT created_at,last_used_at FROM hub_mcp_clients").get()).toEqual({created_at:1,last_used_at:3});
  } finally { db.close(); }
});
