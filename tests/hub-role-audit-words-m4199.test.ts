import {afterEach,beforeAll,expect,it,vi} from "vitest";
import {readFileSync} from "node:fs";
import {page,h,settle,type AppPage} from "./helpers/app-harness.js";
import {fire} from "./helpers/mini-dom.js";
import {builtinRoles,ROLE_PERMISSIONS,MANAGEMENT_PERMISSIONS} from "../src/hub/roles/model.js";
const actor={realm:"corp",objectId:"00000000-0000-4000-8000-000000000000"};
let ui:any,words:any;const pages:AppPage[]=[];
beforeAll(async()=>{const p=page();ui=await import("/ui/js/hub-roles.js");words=await import("/assets/app-i18n.js");p.restore();});
afterEach(async()=>{for(const p of pages.splice(0)){await p.unmount();p.restore();}vi.restoreAllMocks();});
const button=(root:any,text:string)=>[...root.querySelectorAll("button")].find((b:any)=>b.textContent===text);
const view=()=>({policy:{realm:"corp",generation:"g1",revision:1,rolesActive:true,state:"enabled",everEnabled:true,roles:builtinRoles(),assignments:[],denies:[]},permissions:ROLE_PERMISSIONS,root:actor,actor,management:MANAGEMENT_PERMISSIONS,personLabels:[{id:`${actor.realm}/${actor.objectId}`,name:"Avery Chen"}],rootSelfUsed:false});
async function mount(lang="en",overrides:any={}){
 const p=page({url:"http://127.0.0.1/ui/hub/admin?view=roles",storage:{agend_lang:lang}});pages.push(p);words.setLang(lang,{store:false});const ends=new Set<()=>void>();
 const client={roleAuditFiltersV1:true,roles:vi.fn(async()=>({ok:true,view:view()})),roleAudit:vi.fn(async()=>({ok:true,rows:[],nextCursor:null})),rolePreview:vi.fn(async()=>({ok:true,previewDigest:"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",impact:{losingActions:[],suspendedOnSave:[],held:[]}})),roleApply:vi.fn(async()=>({ok:true})),roleRootPreview:vi.fn(async()=>({ok:true,previewDigest:"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",impact:{}})),roleRootApply:vi.fn(async()=>({ok:true})),roleSearch:vi.fn(async()=>({ok:true,candidates:[]})),roleNotices:vi.fn(async()=>({ok:true,notices:[]})),onSignedOut:(fn:()=>void)=>{ends.add(fn);return()=>ends.delete(fn);},...overrides};
 await p.mount(h(ui.HubRoles,{client}));await settle(15);const link=p.document.querySelector('[data-hub-roles-css="1"]');expect(link).toBeTruthy();expect(p.root.querySelector("select")).toBeNull();fire(link!,"load");await settle(15);return{p,client,end:()=>{for(const fn of ends)fn();}};
}

// M-4199: the Audit log on desk. Headers, Who names and Result tags break only between words; an AD group reads as on the other
// Roles pages (its name, its path only where two groups share the name), not the raw "CN=…" DN; the CSV keeps the DN.
const DN="CN=Support Team,OU=Groups,DC=example,DC=test",DN2="CN=Support Team,OU=Contractors,DC=example,DC=test",DN3="CN=Sales,OU=Groups,DC=example,DC=test";
const row=(id:string,subject:string,scope:string|null)=>({id,at:100,actor:{id:"corp/alex",name:"陳管理員"},action:"role.assigned",result:"completed",
 details:{kind:"assignment",after:{roleName:"Manager",roleKind:"manager",subject:{kind:"group",name:subject},scope:scope?{kind:"group",name:scope}:{kind:"hub"}}}});
const audit=async(lang:string,rows:any[])=>{const {p,client}=await mount(lang,{roleAudit:vi.fn(async()=>({ok:true,rows,nextCursor:null}))});
 fire([...p.root.querySelectorAll('.hub-role-top [role="tab"]')].find((b:any)=>b.textContent.trim()===(lang==="en"?"Audit log":"稽核紀錄"))!,"click");await settle(15);return {p,client};};
const text=(el:any)=>el.textContent.replace(/\s+/g," ").trim();
it.each(["en","zh-TW"])("an AD group reads by its name, not its DN, in the line and its before/after (%s)",async lang=>{
 const {p}=await audit(lang,[row("a",DN,DN3)]);
 const summary=text(p.root.querySelector(".hub-role-audit-action summary"));
 expect(summary).toContain("Support Team");expect(summary).toContain("Sales");expect(summary).not.toContain("CN=");expect(summary).not.toContain("OU=");
 const values=[...p.root.querySelectorAll(".hub-role-audit-values li")].map(text);
 expect(values).toContain("Support Team");expect(values.some(v=>v.endsWith("Sales"))).toBe(true);expect(values.join(" ")).not.toContain("CN=");
});
it("two groups that share a name are told apart by their path, as on the other Roles pages; others keep the name only",async()=>{
 const {p}=await audit("en",[row("a",DN,null),row("b",DN2,DN3)]);
 const lines=[...p.root.querySelectorAll(".hub-role-audit-action summary")].map(text);
 expect(lines[0]).toContain("Support Team (OU=Groups,DC=example,DC=test)");expect(lines[1]).toContain("Support Team (OU=Contractors,DC=example,DC=test)");
 expect(lines[1]).toContain("One AD group: Sales");expect(lines[1]).not.toContain("Sales (");
});
it("a name clash with a group in today's policy also shows the path",async()=>{
 const ui2=await import("/ui/js/hub-role-audit.js");
 const v=view();(v.policy.assignments as any[]).push({id:"x",roleId:"member",subject:{kind:"group",group:{realm:"corp",objectId:"g"},dn:DN2},scope:{kind:"hub"},maxFleets:null,startsAt:0,expiresAt:null});
 const r=row("a",DN,DN3),shown=ui2.auditGroups(v,[r])(r).details.after;
 expect(shown.subject.name).toBe("Support Team (OU=Groups,DC=example,DC=test)");expect(shown.scope.name).toBe("Sales");
 expect(ui2.auditGroups(view(),[r])(r).details.after.subject.name).toBe("Support Team");
});
it("the CSV export keeps the full DN",async()=>{
 const v2=await import("/ui/js/hub-role-view.js");
 const csv=v2.auditCsv([row("a",DN,DN3)]);expect(csv).toContain("CN=Support Team,OU=Groups");expect(csv).toContain("CN=Sales,OU=Groups");
});
it("CSS: on desk the Audit log's headers, Who names and Result tags break only between words; the Permissions sources keep 「允許清單」 whole",()=>{
 const roles=readFileSync("src/ui/shared/hub-roles.css","utf8"),owner=readFileSync("src/ui/shared/hub-owner.css","utf8");
 const rule=/\.hub-roles \.hub-role-audit :is\(th,td\.hub-role-audit-who,\.tag\) \{ word-break:keep-all; overflow-wrap:break-word; \}/;
 expect(roles).toMatch(rule);
 // After the anywhere rule it replaces, and outside the phone block, so the phone cards keep their layout.
 const at=roles.search(rule),phone=roles.indexOf("@media (max-width:899px),(pointer:coarse) {");
 expect(at).toBeGreaterThan(roles.indexOf(".hub-roles :is(p,td,small,strong)"));expect(at).toBeLessThan(phone);
 expect(owner).toMatch(/\.hub-perm-sources \{[^}]*word-break: keep-all;[^}]*\}/);
});
it("phone audit cards keep their grid: who, when and result places are unchanged",()=>{
 const roles=readFileSync("src/ui/shared/hub-roles.css","utf8");
 for(const line of [".hub-role-audit tr { display:grid; grid-template-columns:minmax(0,1fr) auto;",".hub-role-audit-who { grid-column:1; grid-row:2;",".hub-role-audit-result { grid-column:2; grid-row:2/4; }"])expect(roles).toContain(line);
});
it.each([["en","An audit record is missing","Failed","Recorded a Hub action"],["zh-TW","缺少稽核紀錄","失敗","記錄 Hub 動作"]])("a missing record has its own words in the list, the filter and the CSV (M-5863, %s)",async(lang,words,result,other)=>{
 const gap={id:"g",at:100,actor:{id:"local-host",name:""},action:"audit.gap",result:"held"},unknown={...gap,id:"u",action:"some.other",result:"completed"};
 const {p}=await audit(lang,[gap,unknown]),line=p.root.querySelectorAll(".hub-role-audit tbody tr")[0] as any;
 expect(text(line)).toContain(words);expect(text(line.querySelector(".tag"))).toBe(result);expect(line.querySelector(".tag").classList.contains("ok")).toBe(false);
 expect([...p.root.querySelectorAll("option")].map(text)).toContain(words);
 const {auditExport}=await import("/ui/js/hub-role-audit.js"),lines=auditExport([gap,unknown,row("a",DN,DN3)]).split("\r\n");
 expect(lines).toHaveLength(4);expect(lines[1]).toContain(`"${words}"`);expect(lines[2]).toContain(`"${other}"`);expect(lines[3]).toContain("CN=Sales,OU=Groups");
});
