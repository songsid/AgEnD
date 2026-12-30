/** Real role authority, sessions, SQLite and audit; directory is inert and owned. No live Hub/account. */
import {indexedPicker} from "./helpers/hub-indexed-picker.js";
import {expect,it} from "vitest";
import {randomUUID} from "node:crypto";
import {personKeyString} from "../src/hub/identity.js";
import {roleAuthorityWorld} from "./support/hub-role-authority-rig.js";
import {createHubRoleAdminControl} from "../src/hub/roles/admin-control.js";
import {createHubRoleWriter} from "../src/hub/roles/writer.js";
import type {RoleWriteEffects} from "../src/hub/roles/writer.js";
import {MANAGEMENT_PERMISSIONS} from "../src/hub/roles/model.js";
async function world(){
 const w=await roleAuthorityWorld();
 // This controller rig has no retained resources; production effects are exercised in their own mount tests.
 const effects:RoleWriteEffects={snapshot:()=>({fingerprint:"empty",ordinaryFingerprint:"empty",people:[]}),async prepare(){return{fingerprint:"empty",changed:false,impact:{},assertCurrent(){},commit(){},assertCommitted(){}};}};
 const writer=createHubRoleWriter({db:w.db,hubId:w.hubId,realm:"corp",generation:"g1",root:w.root,directory:w.directory,audit:w.audit,reads:w.pool,effects,current:w.options.current,version:w.options.version,advanceAuthorization:w.advance,refreshAuthorization(){},now:w.options.now});
 const control=createHubRoleAdminControl({db:w.db,root:w.root,directory:w.directory,reads:w.pool,management:w.authority,writer,audit:w.audit,policy:()=>w.policy,current:w.options.current,now:w.options.now});
 // The production mount injects the same management authority and role controller into the session Core.
 w.core.deps.management=w.authority;w.core.deps.roleAdmin=control;
 return {...w,writer,control};
}
it("lists the audit export permission only where there is a record to export, or a role still has it (M-5866)",async()=>{
 const w=await world();expect((await w.control.read(w.ctx.ctx)).permissions).not.toContain("audit.export");
 const on=createHubRoleAdminControl({db:w.db,root:w.root,directory:w.directory,reads:w.pool,management:w.authority,writer:w.writer,audit:w.audit,policy:()=>w.policy,current:w.options.current,now:w.options.now,auditExport:true});
 expect((await on.read(w.ctx.ctx)).permissions).toContain("audit.export");
 w.policy.roles.push({id:"exporters",name:"Exporters",kind:"custom",permissions:["audit.export"],defaultMaxFleets:0});w.save(w.policy);
 expect((await w.control.read(w.ctx.ctx)).permissions).toContain("audit.export");
});
it("presents a second admin and grants a request-owned admin proof without recursion",async()=>{
 const w=await world();expect(await w.control.presentation(w.ctx.ctx)).toEqual({admin:true,management:MANAGEMENT_PERMISSIONS.filter(p=>p!=="audit.export")});
 const view=await w.control.read(w.ctx.ctx);expect(view.policy?.assignments[0]?.subject).toEqual({kind:"person",person:w.admin});
 expect(await w.ctx.ctx.requireAdmin()).toMatchObject({kind:"directory",person:w.admin});expect(w.ctx.ctx.isCurrent?.()).toBe(true);
 w.policy.assignments=[];w.save(w.policy);expect(w.ctx.ctx.isCurrent?.()).toBe(false);
 const fresh=await w.browser(w.admin);await expect(fresh.ctx.requireAdmin()).rejects.toMatchObject({code:"denied"});
});
it("#5359 keeps delegated roles.assign search and paste inside the index without hub.admin",async()=>{
 const w=await world(),exact=await indexedPicker(w.directory);
 w.policy.roles.push({id:"assigner",name:"Assigner",kind:"custom",permissions:["roles.assign"],defaultMaxFleets:0});
 w.policy.assignments.push({id:"assigner",roleId:"assigner",subject:{kind:"person",person:w.other},scope:{kind:"hub"},maxFleets:null,startsAt:0,expiresAt:null,assignedBy:w.root,assignedAt:0});
 w.save(w.policy);
 const {ctx}=await w.browser(w.other),miss={kind:"person",q:"outside"},list={entries:["xming","outside"]};
 expect(await w.control.search(ctx,{kind:"person",q:"xming"})).toMatchObject([{login:"xming"}]);
 expect.soft(await w.control.search(ctx,miss)).toEqual([]);
 expect.soft(await w.control.resolve(ctx,list)).toMatchObject({resolved:[{match:"exact",candidates:[{login:"xming"}]},{match:"none",candidates:[]}]});
 expect(exact).not.toHaveBeenCalled();
 const admin=(await w.browser(w.admin)).ctx;
 expect(await w.control.search(admin,miss)).toMatchObject([{login:"outside",fromDirectory:true}]);
 expect(await w.control.resolve(admin,list)).toMatchObject({resolved:[{match:"exact"},{candidates:[{fromDirectory:true}]}]});
});
it("metadata audit permission is distinct from assigning or editing roles",async()=>{
 const w=await world();w.policy.roles.push({id:"auditor",name:"Auditor",kind:"custom",permissions:["audit.view"],defaultMaxFleets:0});
 w.policy.assignments.push({id:"auditor",roleId:"auditor",subject:{kind:"person",person:w.other},scope:{kind:"hub"},maxFleets:null,startsAt:0,expiresAt:null,assignedBy:w.root,assignedAt:0});w.save(w.policy);
 const auditor=await w.browser(w.other);expect(await w.control.presentation(auditor.ctx)).toEqual({admin:false,management:["audit.view"]});
 expect((await w.control.read(auditor.ctx)).policy).toBeNull();
 await expect(auditor.ctx.requireAdmin()).rejects.toMatchObject({code:"denied"});
 const id=randomUUID();let contentRef="";w.core.deps.uow.atomic(tx=>{contentRef=w.audit.content.put(tx,{answer:"PRIVATE-ANSWER-TEXT"});w.audit.appendInTransaction({id,sequence:0,at:100,requestId:randomUUID(),actor:{kind:"person",person:w.root},action:"room.answer",result:"completed",policyVersion:1,contentRef},w.db);});
 const page=await w.control.audit(auditor.ctx,{});expect(page.rows.some(row=>row.id===id)).toBe(true);expect(JSON.stringify(page)).not.toContain(contentRef);expect(JSON.stringify(page)).not.toContain("PRIVATE-ANSWER-TEXT");expect(JSON.stringify(page)).not.toContain("contentRef");
});
it("does not disclose an awaited group search after assignment revocation",async()=>{
 const w=await world();Object.assign(w.directory,{groupPolicy:"ad-direct-guid"});let entered!:()=>void,release!:()=>void;const start=new Promise<void>(r=>entered=r),held=new Promise<void>(r=>release=r);
 w.directory.searchPolicyGroups=async()=>{entered();await held;return{ok:true,groups:[{objectId:randomUUID(),cn:"Private group name",dn:"CN=Private"}],truncated:false};};
 const searching=w.control.search(w.ctx.ctx,{kind:"group",q:"Pr"});await start;w.policy.assignments=[];w.save(w.policy);release();await expect(searching).rejects.toMatchObject({code:"unavailable"});
});

it("accepts the actual writer UUID preview and applies only its checked document",async()=>{
 const w=await world(),next=structuredClone(w.policy);next.rolesActive=false;
 const preview=await w.control.preview(w.ctx.ctx,next);if(!preview.ok)throw Error(preview.code);expect(preview.ok).toBe(true);
 expect(preview.previewDigest).toMatch(/^[0-9a-f-]{36}$/);
 const result=await w.control.apply(w.ctx.ctx,{policy:next,previewDigest:preview.previewDigest});expect(result).toMatchObject({ok:true,revision:2});
 expect(JSON.parse((w.db.prepare("SELECT body FROM hub_group_policy").get() as {body:string}).body).rolesActive).toBe(false);
});

it.each(["presentation","read"] as const)("%s rechecks real directory eligibility before returning role visibility",async method=>{
 const w=await world();w.eligible.mockClear();w.eligible.mockResolvedValue({eligible:false,reason:"disabled"});
 // M-4143: the Hub keeps each person's answer; with none kept (as for someone it has not checked), the read is live.
 w.core.atomic(db=>db.prepare("UPDATE hub_people SET status='unknown' WHERE person=?").run(personKeyString(w.admin)));
 await expect(w.control[method](w.ctx.ctx)).rejects.toMatchObject({code:"revoked"});expect(w.eligible).toHaveBeenCalledWith(w.admin);
});
it.each(["presentation","read"] as const)("M-4143 %s: a kept 'disabled' answer refuses role visibility without a directory read",async method=>{
 const w=await world();w.eligible.mockClear();
 w.core.atomic(db=>db.prepare("UPDATE hub_people SET status='disabled' WHERE person=?").run(personKeyString(w.admin)));
 await expect(w.control[method](w.ctx.ctx)).rejects.toMatchObject({code:"revoked"});expect(w.eligible).not.toHaveBeenCalled();
});

it.each(["not json",JSON.stringify({kind:"person",person:{realm:"corp",objectId:"bad"}}),JSON.stringify({kind:"legacy",label:"PRIVATE-LEGACY-LABEL"})])("keeps an unreadable legacy audit actor from breaking the metadata page (%s)",async actor=>{
 const w=await world(),id=randomUUID();w.db.transaction(()=>w.audit.appendInTransaction({id,sequence:0,at:100,requestId:randomUUID(),actor:{kind:"person",person:w.root},action:"fixture.legacy",result:"completed",policyVersion:1},w.db)).immediate();
 // Deliberate legacy/corrupt input: it is never used as authority or a valid-chain claim.
 w.db.prepare("UPDATE hub_audit SET actor=? WHERE id=?").run(actor,id);
 const page=await w.control.audit(w.ctx.ctx,{});expect(page.rows.find(row=>row.id===id)?.actor).toEqual({id:"unknown",name:""});expect(JSON.stringify(page)).not.toContain("PRIVATE-LEGACY-LABEL");
});
it("normal retention prunes role audit-read events and preserves the audit checkpoint chain",async()=>{
 const w=await world();await w.control.audit(w.ctx.ctx,{});const old=w.db.prepare("SELECT id FROM hub_audit WHERE action='role.audit-read'").get() as {id:string};expect(old).toBeTruthy();
 w.time(2*86400000);expect(w.audit.purge({contentDays:1,eventDays:1}).events).toBeGreaterThan(0);expect(w.db.prepare("SELECT id FROM hub_audit WHERE id=?").get(old.id)).toBeUndefined();expect(w.audit.verifyChain().ok).toBe(true);
});

it("remembers searched directory labels for assignments without creating signed-in people or authority",async()=>{
 const w=await world();
 w.directory.searchGrantPeople=async()=>({ok:true,people:[{person:w.other,login:"alex",displayName:"Alex Chen"}],truncated:false});
 const rows=await w.control.search(w.ctx.ctx,{kind:"person",q:"Al"});expect(rows[0]?.name).toBe("Alex Chen");
 expect(w.db.prepare("SELECT 1 FROM hub_people WHERE person=?").get(`${w.other.realm}/${w.other.objectId}`)).toBeUndefined();
 w.policy.assignments.push({id:"display-only",roleId:"builtin:member",subject:{kind:"person",person:w.other},scope:{kind:"hub"},maxFleets:null,startsAt:0,expiresAt:null,assignedAt:0,assignedBy:w.root});w.save(w.policy);
 expect((await w.control.read(w.ctx.ctx)).personLabels).toContainEqual({id:`${w.other.realm}/${w.other.objectId}`,name:"Alex Chen"});
 expect((await w.control.presentation((await w.browser(w.other)).ctx)).management).toEqual([]);
});

it.each(["root","auxiliary"] as const)("keeps %s request identity current after six seconds, but not after authority/session revocation",async who=>{
 const w=await world(),browser=who==="root"?await w.browser(w.root):w.ctx;
 await browser.ctx.requireAdmin();w.time(6000);w.elapsed(6000);
 expect(browser.ctx.isCurrent?.()).toBe(true);
 if(who==="root")w.sessions.signOut(browser.token);else{w.policy.assignments=[];w.save(w.policy);}
 expect(browser.ctx.isCurrent?.()).toBe(false);
});
it("keeps short effect permits at five seconds while separately re-proving long-operation authority",async()=>{
 const w=await world(),permit=await w.authority.require(w.ctx.ctx,"hub.admin");w.time(6000);w.elapsed(6000);
 expect(()=>permit.assertAuthority!()).not.toThrow();
 expect(()=>permit.assertCurrent()).toThrow();
});
it("re-proved long-operation authority still ends at the assignment's own expiry",async()=>{
 const w=await world();w.policy.assignments[0]!.expiresAt=1000;w.save(w.policy);
 const permit=await w.authority.require(w.ctx.ctx,"hub.admin");w.time(1000);
 expect(()=>permit.assertAuthority!()).toThrow();
});

it("keeps named historical assignment details after a later rename, and filters audit before pagination",async()=>{
 const w=await world();w.db.prepare("UPDATE hub_people SET display_name=? WHERE person=?").run("Alex Chen",`${w.admin.realm}/${w.admin.objectId}`);
 const p=structuredClone(w.policy);p.roles[1]!.name="Support leads";p.roles[1]!.description="Support colleagues";
 const preview=await w.control.preview(w.ctx.ctx,p);if(!preview.ok)throw Error(preview.code);
 expect(await w.control.apply(w.ctx.ctx,{policy:p,previewDigest:preview.previewDigest})).toMatchObject({ok:true});
 const fresh=await w.browser(w.root);
 const page=await w.control.audit(fresh.ctx,{action:"role.changed",from:100,to:100});expect(page.rows).toHaveLength(1);
 expect(page.rows[0]?.details).toMatchObject({kind:"role",before:{roleName:"Manager"},after:{roleName:"Support leads",description:"Support colleagues"}});
 expect(JSON.stringify(page)).not.toContain("builtin:manager");
 expect((await w.control.audit(fresh.ctx,{action:"role.changed",from:101})).rows).toEqual([]);
 expect((await w.control.audit(fresh.ctx,{action:"role.changed",person:`${w.other.realm}/${w.other.objectId}`})).rows).toEqual([]);
 expect((await w.control.audit(fresh.ctx,{action:"role.changed",person:`${w.admin.realm}/${w.admin.objectId}`})).rows).toHaveLength(1);
 // S-1487: several names at once, for events that read the same on the page.
 const both=(await w.control.audit(fresh.ctx,{action:"role.changed,role.audit-read"})).rows.map(row=>row.action);expect(new Set(both)).toEqual(new Set(["role.changed","role.audit-read"]));
 for(const action of ["role.changed,","role.changed,,role.audit-read","role.changed,') OR 1=1 --",Array(13).fill("role.changed").join(",")])await expect(w.control.audit(fresh.ctx,{action})).rejects.toMatchObject({code:"invalid"});
});
it("a malformed legacy actor or role event remains an unknown safe row rather than breaking audit",async()=>{
 const w=await world(),id=randomUUID();w.core.deps.uow.atomic(()=>w.audit.appendInTransaction({id,sequence:0,at:100,requestId:randomUUID(),actor:{kind:"local-host"},action:"role.changed",result:"completed",policyVersion:1},w.db));
 w.db.prepare("UPDATE hub_audit SET actor=? WHERE id=?").run("not-json",id);w.db.prepare("INSERT INTO hub_role_events VALUES(?,?,?)").run(id,'{"before":{"name":"secret raw legacy"}}',100);
 const page=await w.control.audit(w.ctx.ctx,{}),row=page.rows.find(row=>row.id===id);expect(row).toMatchObject({actor:{id:"unknown",name:""},summary:[]});expect(row?.details).toBeUndefined();expect((await w.control.audit(w.ctx.ctx,{person:"unknown"})).rows.some(row=>row.id===id)).toBe(true);expect(JSON.stringify(page)).not.toContain("secret raw legacy");
 await expect(w.control.audit(w.ctx.ctx,{from:200,to:100})).rejects.toMatchObject({code:"invalid"});
});

it("a Create rooms grant does not present Hub administration or role-management access",async()=>{
 const w=await world();w.policy.roles.push({id:"room-creator",name:"Room creator",kind:"custom",permissions:["rooms.create"],defaultMaxFleets:0});
 w.policy.assignments[0]!.roleId="room-creator";w.save(w.policy);
 expect(await w.control.presentation(w.ctx.ctx)).toEqual({admin:false,management:[]});
 await expect(w.control.read(w.ctx.ctx)).rejects.toMatchObject({code:"denied"});
 expect((await w.authority.requireRoomCreation(w.ctx.ctx)).permission).toBe("rooms.create");
});
it("M-3975: a pasted list resolves under roles.assign, remembers its candidates' labels, and is refused for someone without it",async()=>{
 const w=await world();
 (w.directory as any).resolveGrantPeople=async(entries:readonly string[])=>({ok:true,rows:entries.map(entry=>({entry,match:"exact",people:[{person:w.other,login:"alex",displayName:"Alex Chen",department:"Unit 7"}]}))});
 expect(await w.control.resolve(w.ctx.ctx,{entries:["alex"]})).toEqual({resolved:[{entry:"alex",match:"exact",candidates:[{kind:"person",key:w.other,name:"Alex Chen",login:"alex"}]}]});   // roles never show department (Fable, #4652)
 expect(w.db.prepare("SELECT display_name FROM hub_room_people WHERE person=?").get(`${w.other.realm}/${w.other.objectId}`)).toEqual({display_name:"Alex Chen"});
 expect(w.db.prepare("SELECT 1 FROM hub_people WHERE person=?").get(`${w.other.realm}/${w.other.objectId}`)).toBeUndefined();
 await expect(w.control.resolve((await w.browser(w.other)).ctx,{entries:["alex"]})).rejects.toBeTruthy();
 (w.directory as any).resolveGrantPeople=async()=>({ok:false,reason:"unsupported"});
 expect(await w.control.resolve(w.ctx.ctx,{entries:["alex"]})).toEqual({resolved:null,reason:"people-search-off"});
});

it("#5359 checks Hub admin authority for role search and paste and keeps directory labels out of membership",async()=>{
 const w=await world(),ctx=w.ctx.ctx,hit={person:w.other,login:"outside",displayName:"Outside",fromDirectory:true as const};
 let checks=0;
 const authorize=async(options?:import("../src/hub/directory/types.js").PeopleOptions)=>{
  const proof=await options?.exactAdmin?.();expect(proof).toBeTypeOf("function");proof!();checks++;
 };
 w.directory.searchGrantPeople=async(q,opts)=>{
  await authorize(opts);
  return q==="disabled"?{ok:true,people:[],accountUnavailable:true,truncated:false}:{ok:true,people:[hit],truncated:false};
 };
 w.directory.resolveGrantPeople=async(entries,opts)=>{
  await authorize(opts);
  return {ok:true,rows:entries.map(entry=>({entry,match:"exact",people:[hit]}))};
 };
 expect(await w.control.search(ctx,{kind:"person",q:"outside"})).toEqual([{kind:"person",key:w.other,name:"Outside",login:"outside",fromDirectory:true}]);
 const feedback={};
 expect(await w.control.search(ctx,{kind:"person",q:"disabled"},feedback)).toEqual([]);
 expect(feedback).toEqual({accountUnavailable:true});
 expect(await w.control.resolve(ctx,{entries:["outside"]})).toMatchObject({resolved:[{match:"exact",candidates:[{key:w.other,fromDirectory:true}]}]});
 expect(checks).toBe(3);
 expect(w.db.prepare("SELECT 1 FROM hub_people WHERE person=?").get(personKeyString(w.other))).toBeUndefined();
});

it("#5359 withholds the exact match when the administrator loses authority during lookup",async()=>{
 const w=await world();
 w.directory.searchGrantPeople=async(_q,opts)=>{
  const proof=await opts!.exactAdmin!();proof!();
  w.policy.assignments=[];w.save(w.policy);
  return {ok:true,people:[{person:w.other,login:"outside",displayName:"Outside",fromDirectory:true}],truncated:false};
 };
 await expect(w.control.search(w.ctx.ctx,{kind:"person",q:"outside"})).rejects.toMatchObject({code:"unavailable"});
 expect(w.db.prepare("SELECT 1 FROM hub_room_people WHERE person=?").get(personKeyString(w.other))).toBeUndefined();
});
