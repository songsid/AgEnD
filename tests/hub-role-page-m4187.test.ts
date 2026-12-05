// M-4187 R2 (the M-3883 design): a role's page — a text link back, the name with one line of facts, Members as a table and
// Permissions as always-open lists with a fixed-width mark. Display only: nothing here writes.
import {readFileSync} from "node:fs";
import {afterEach,beforeAll,expect,it,vi} from "vitest";
import {page,h,settle,type AppPage} from "./helpers/app-harness.js";
import {fire} from "./helpers/mini-dom.js";
import {builtinRoles,ROLE_PERMISSIONS,MANAGEMENT_PERMISSIONS} from "../src/hub/roles/model.js";
const actor={realm:"corp",objectId:"00000000-0000-4000-8000-000000000000"},alex={realm:"corp",objectId:"11111111-1111-4111-8111-111111111111"};
const team={realm:"corp",objectId:"22222222-2222-4222-8222-222222222222"},sales={realm:"corp",objectId:"33333333-3333-4333-8333-333333333333"};
const teamDn="CN=Support Team,OU=Groups,DC=corp,DC=example",salesDn="CN=Sales\\, North,OU=Groups,DC=corp,DC=example";
let ui:any,words:any;const pages:AppPage[]=[];
beforeAll(async()=>{const p=page();ui=await import("/ui/js/hub-roles.js");words=await import("/assets/app-i18n.js");p.restore();});
afterEach(async()=>{for(const p of pages.splice(0)){await p.unmount();p.restore();}vi.restoreAllMocks();});
function view(){
 const roles=builtinRoles(),manager=roles.find(r=>r.kind==="manager")!,admin=roles.find(r=>r.kind==="admin")!;
 return {policy:{realm:"corp",generation:"g1",revision:1,rolesActive:true,state:"enabled",everEnabled:true,roles,denies:[],
  assignments:[
   {id:"a1",roleId:manager.id,subject:{kind:"person",person:alex},scope:{kind:"hub"},maxFleets:null,startsAt:0,expiresAt:null,assignedBy:actor,assignedAt:1},
   {id:"a2",roleId:manager.id,subject:{kind:"group",group:team,dn:teamDn},scope:{kind:"group",group:sales,dn:salesDn},maxFleets:null,startsAt:0,expiresAt:Date.UTC(2027,0,15,9,0),assignedBy:actor,assignedAt:1},
   {id:"a3",roleId:admin.id,subject:{kind:"person",person:alex},scope:{kind:"hub"},maxFleets:null,startsAt:0,expiresAt:null,assignedBy:actor,assignedAt:1}]},
  permissions:ROLE_PERMISSIONS,root:actor,actor,management:MANAGEMENT_PERMISSIONS,personLabels:[{id:`${actor.realm}/${actor.objectId}`,name:"Avery Chen"},{id:`${alex.realm}/${alex.objectId}`,name:"Alex Chen"}],rootSelfUsed:false};
}
async function mount(lang:string,tweak?:(v:any)=>void){
 const p=page({url:"http://127.0.0.1/ui/hub/admin?view=roles",storage:{agend_lang:lang}});pages.push(p);words.setLang(lang,{store:false});
 const client={roleAuditFiltersV1:true,roles:vi.fn(async()=>{const v=view();tweak?.(v);return {ok:true,view:v};}),roleAudit:vi.fn(async()=>({ok:true,rows:[],nextCursor:null})),roleSearch:vi.fn(async()=>({ok:true,candidates:[]})),roleNotices:vi.fn(async()=>({ok:true,notices:[]})),rolePreview:vi.fn(),roleApply:vi.fn(),onSignedOut:()=>()=>{}};
 await p.mount(h(ui.HubRoles,{client}));await settle(15);fire(p.document.querySelector('[data-hub-roles-css="1"]')!,"load");await settle(15);return {p,client};
}
const text=(el:any)=>el.textContent.replace(/\s+/g," ").trim();
const open=async(p:AppPage,name:string)=>{fire([...p.root.querySelectorAll(".hub-rm-table thead .hub-rm-name")].find((b:any)=>text(b)===name)!.closest("button")!,"click");await settle(10);};
const tabs=(p:AppPage)=>[...p.root.querySelectorAll('button[role="tab"]')].map(text);
const L={
 en:{manager:"Manager",admin:"Administrator",back:"‹ Roles",facts:"Built-in · Default Fleet limit 2",tabs:["Members · 2","Permissions · 5 of 11"],head:["Name","Type","Applies to","Ends"],
  person:"Person",group:"AD group",whole:"Whole Hub",noEnd:"No end date",phone:"Default Fleet limit 2",yes:"Allowed",no:"Not allowed",assign:"Assign people or AD groups"},
 "zh-TW":{manager:"主管",admin:"管理員",back:"‹ 角色",facts:"內建 · 預設 Fleet 台數上限 2",tabs:["指派對象 · 2","權限 · 5／11"],head:["名稱","類型","適用範圍","結束時間"],
  person:"人員",group:"AD 群組",whole:"整個 Hub",noEnd:"無結束日期",phone:"預設 Fleet 台數上限 2",yes:"可以",no:"不可以",assign:"指派人員或 AD 群組"},
} as const;
it.each(["en","zh-TW"] as const)("a role's page: a text link back, the name with one line of facts, the description, Members and Permissions tabs (%s)",async lang=>{
 const {p}=await mount(lang),l=L[lang];
 expect(p.root.querySelector(".hub-role-top")).toBeTruthy();await open(p,l.manager);
 const detail=p.root.querySelector(".hub-role-detail")!;
 expect(text(detail.querySelector(".hub-role-back"))).toBe(l.back);expect(detail.querySelector(".hub-role-back")!.classList.contains("btn")).toBe(false);
 expect(text(detail.querySelector("h2"))).toBe(l.manager);expect(text(detail.querySelector(".hub-role-facts"))).toBe(l.facts);
 expect(text(detail.querySelector(".hub-role-desc")).length).toBeGreaterThan(10);
 // The leader (#4863): no colon form of the limit is left, and the page's own tabs are the only tab row under the role.
 expect(text(detail)).not.toMatch(/上限[:：]|limit:/);
 expect(tabs(p)).toEqual(l.tabs);expect(p.root.querySelector(".hub-role-top")).toBeNull();
 expect(p.root.querySelector(".hub-role-detail h3")).toBeNull();
 fire(detail.querySelector(".hub-role-back")!,"click");await settle(10);
 expect(p.root.querySelector(".hub-role-top")).toBeTruthy();expect(p.root.querySelector(".hub-rm-table")).toBeTruthy();
});
it.each(["en","zh-TW"] as const)("Members is a table: Name, Type, Applies to, Ends; an AD group by its name; a name opens that assignment (%s)",async lang=>{
 const {p,client}=await mount(lang),l=L[lang];await open(p,l.manager);
 const table=p.root.querySelector(".hub-mb-table")!;expect([...table.querySelectorAll("thead th")].map(text)).toEqual(l.head);
 const rows=[...table.querySelectorAll("tbody tr")].map((tr:any)=>[...tr.children].map(text));
 expect(rows).toHaveLength(2);
 expect(rows[0]).toEqual(["Alex Chen",l.person,l.whole,l.noEnd]);
 expect(rows[1]!.slice(0,3)).toEqual(["Support Team",l.group,"Sales, North"]);expect(rows[1]![3]).toMatch(/2027/);
 // The leader (R2 captures): the end to the minute, no seconds.
 expect(rows[1]![3]).not.toMatch(/\d:\d\d:\d\d/);expect(rows[1]![3]).toMatch(/\d:\d\d/);
 expect(text(table)).not.toContain("OU=Groups");
 // Each cell carries its column's name for the phone layout.
 expect([...table.querySelector("tbody tr")!.children].map((c:any)=>c.getAttribute("data-label"))).toEqual(l.head);
 expect(text(p.root.querySelector(".hub-role-members-bar .btn-primary"))).toBe(l.assign);
 fire([...table.querySelectorAll("tbody tr")][1]!.querySelector("button.hub-mb-name")!,"click");await settle(10);
 const panel=p.root.querySelector(".hub-role-panel")!;expect(panel).toBeTruthy();expect(text(panel)).toContain("Support Team");
 // The panel names the limit with the language's own colon (the leader: 「上限：8」, not 「上限: 8」).
 expect(text(panel)).toContain(lang==="en"?"Default Fleet limit: 2":"預設 Fleet 台數上限：2");expect(text(panel)).not.toContain("上限: ");
 expect(client.rolePreview).not.toHaveBeenCalled();expect(client.roleApply).not.toHaveBeenCalled();
});
it.each(["en","zh-TW"] as const)("Administrator's members: the first administrator's fixed row first, and your own rows are not links (%s)",async lang=>{
 const {p}=await mount(lang),l=L[lang];await open(p,l.admin);
 expect(tabs(p)[0]).toBe(lang==="en"?"Members · 2":"指派對象 · 2");
 const rows=[...p.root.querySelectorAll(".hub-mb-table tbody tr")];expect(rows).toHaveLength(2);
 expect(rows[0]!.classList.contains("is-fixed")).toBe(true);expect(rows[0]!.querySelector("button")).toBeNull();
 expect(text(rows[0]!.querySelector("th"))).toContain("Avery Chen");expect(text(rows[0]!)).toContain(lang==="en"?"cannot be removed here":"不能在這裡移除");
 expect(rows[1]!.querySelector("button.hub-mb-name")).toBeTruthy();
});
it.each(["en","zh-TW"] as const)("Permissions: three groups always open, each mark says its answer and has a fixed width (%s)",async lang=>{
 const {p}=await mount(lang),l=L[lang];await open(p,l.manager);
 fire([...p.root.querySelectorAll('button[role="tab"]')][1]!,"click");await settle(10);
 expect(p.root.querySelectorAll(".hub-role-permission-head")).toHaveLength(3);expect(p.root.querySelectorAll("details.hub-role-permission-section")).toHaveLength(0);
 const marks=[...p.root.querySelectorAll(".hub-role-permission-mark")];expect(marks).toHaveLength(11);
 expect(marks.filter((m:any)=>m.getAttribute("aria-label")===l.yes)).toHaveLength(5);expect(marks.filter((m:any)=>m.getAttribute("aria-label")===l.no)).toHaveLength(6);
 expect(marks.every((m:any)=>m.classList.contains(text(m)==="✓"?"is-on":"is-off"))).toBe(true);
});
it.each(["en","zh-TW"] as const)("one name for the Fleet limit: the phone list says it as the role page and the table foot do (%s)",async lang=>{
 const {p}=await mount(lang),l=L[lang];
 const manager=[...p.root.querySelectorAll(".hub-rm-narrow > li")].find((li:any)=>text(li.querySelector("strong"))===l.manager)!;
 expect(text(manager)).toContain(l.phone);
 // A head with both people and AD groups puts each part on its own line with no separator (it widened the column past a
 // 1024 tablet, then left a "·" at the line end).
 const head=p.root.querySelector(".hub-rm-table thead th:not(.hub-rm-corner)")!,parts=[...head.querySelectorAll(".hub-rm-part")].map(text);
 expect(parts).toEqual(lang==="en"?["1 person","1 AD group"]:["1 人","1 個 AD 群組"]);expect(text(head)).not.toContain("·");expect(text(p.root.querySelector(".hub-rm-table tfoot th"))).toBe(l.phone.replace(/ 2$/,""));
});
it("the members table stacks at the shared PHONE query; the mark keeps one width",()=>{
 const css=readFileSync(new URL("../src/ui/shared/hub-roles.css",import.meta.url),"utf8");
 expect(css).toContain(".hub-role-permission-mark { flex:none; width:1.5em; text-align:center; color:var(--text-2); }");
 // A role's page starts at the top: Permissions' summary and its sub-tabs (panel-hub.js .hub-perm-top) step aside while it is open.
 expect(css).toContain(".hub-perm-top:has(+ .hub-admin-col .hub-role-detail) { display:none; }");
 expect(readFileSync(new URL("../src/ui/panel-hub.js",import.meta.url),"utf8")).toMatch(/hub-perm-top[^]*\$\{top\}<div class="col hub-owner hub-admin-col">/);
 const phone=css.indexOf("@media (max-width: 899px), (pointer: coarse) and (max-height: 500px) and (max-width: 1023px) {\n .hub-mb-table, .hub-mb-table tbody");
 expect(phone).toBeGreaterThan(0);expect(css.slice(phone)).toContain("content:attr(data-label)");
});
// Prism (#4870) P2: two AD groups that share a name (Sales North in two OUs) are told apart by their path, in the table and
// in the editor; a name nobody shares stays short.
it.each(["en","zh-TW"] as const)("same-named AD groups carry their path; unique names stay short (%s)",async lang=>{
 const {p}=await mount(lang,v=>{const manager=v.policy.roles.find((r:any)=>r.kind==="manager")!.id,other={realm:"corp",objectId:"44444444-4444-4444-8444-444444444444"};
  v.policy.assignments.push({id:"a4",roleId:manager,subject:{kind:"group",group:team,dn:teamDn},scope:{kind:"group",group:other,dn:"CN=Sales\\, North,OU=EMEA,DC=corp,DC=example"},maxFleets:null,startsAt:0,expiresAt:null,assignedBy:actor,assignedAt:1});}),l=L[lang];
 await open(p,l.manager);
 const rows=[...p.root.querySelectorAll(".hub-mb-table tbody tr")];expect(rows).toHaveLength(3);
 const scopes=rows.slice(1).map((tr:any)=>text(tr.children[2]));
 expect(scopes).toEqual(["Sales, North OU=Groups,DC=corp,DC=example","Sales, North OU=EMEA,DC=corp,DC=example"]);
 // The subject's name is unique on the page, so it stays short.
 expect(rows.slice(1).map((tr:any)=>text(tr.children[0]))).toEqual(["Support Team","Support Team"]);
 // Members counts holders: Alex and Support Team, though Support Team holds the role twice.
 expect(tabs(p)[0]).toBe(lang==="en"?"Members · 2":"指派對象 · 2");
 // The editor shows the full identity of the subject and the scope before Review.
 fire(rows[2]!.querySelector("button.hub-mb-name")!,"click");await settle(10);
 // Lumen (#4870): one form in both places, the name and under it the path without the name.
 const panel=text(p.root.querySelector(".hub-role-panel")!);expect(panel).toContain("Support Team×OU=Groups,DC=corp,DC=example");expect(panel).toContain("Sales, North OU=EMEA,DC=corp,DC=example");expect(panel).not.toContain("CN=");
});
// Prism (#4870) P3: back from a role's page, focus returns to that role's button.
it("back from a role's page focuses that role's column head",async()=>{
 const {p}=await mount("en");await open(p,"Manager");
 fire(p.root.querySelector(".hub-role-back")!,"click");await settle(10);
 const active:any=p.document.activeElement;expect(active?.classList.contains("hub-rm-role")).toBe(true);expect(active.getAttribute("data-role")).toBe(builtinRoles().find(r=>r.kind==="manager")!.id);
});
