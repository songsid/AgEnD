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
  permissions:ROLE_PERMISSIONS.filter(p=>p!=="audit.export"),root:actor,actor,management:MANAGEMENT_PERMISSIONS,personLabels:[{id:`${actor.realm}/${actor.objectId}`,name:"Avery Chen"},{id:`${alex.realm}/${alex.objectId}`,name:"Alex Chen"}],rootSelfUsed:false};
}
async function mount(lang:string,tweak?:(v:any)=>void){
 const p=page({url:"http://127.0.0.1/ui/hub/admin?view=roles",storage:{agend_lang:lang}});pages.push(p);words.setLang(lang,{store:false});
 const client={roleAuditFiltersV1:true,roles:vi.fn(async()=>{const v=view();tweak?.(v);return {ok:true,view:v};}),roleAudit:vi.fn(async()=>({ok:true,rows:[],nextCursor:null})),roleSearch:vi.fn(async()=>({ok:true,candidates:[]})),roleNotices:vi.fn(async()=>({ok:true,notices:[]})),rolePreview:vi.fn(),roleApply:vi.fn(),onSignedOut:()=>()=>{}};
 await p.mount(h(ui.HubRoles,{client}));await settle(15);fire(p.document.querySelector('[data-hub-roles-css="1"]')!,"load");await settle(15);return {p,client};
}
const text=(el:any)=>el.textContent.replace(/\s+/g," ").trim();
// R3 adds a selection column first; these are the four facts after it.
const cells=(tr:any)=>[...tr.children].filter((c:any)=>!c.classList.contains("hub-mb-check"));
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
 const table=p.root.querySelector(".hub-mb-table")!;expect(cells(table.querySelector("thead tr")).map(text)).toEqual(l.head);
 const rows=[...table.querySelectorAll("tbody tr")].map((tr:any)=>cells(tr).map(text));
 expect(rows).toHaveLength(2);
 expect(rows[0]).toEqual(["Alex Chen",l.person,l.whole,l.noEnd]);
 expect(rows[1]!.slice(0,3)).toEqual(["Support Team",l.group,"Sales, North"]);expect(rows[1]![3]).toMatch(/2027/);
 // The leader (R2 captures): the end to the minute, no seconds.
 expect(rows[1]![3]).not.toMatch(/\d:\d\d:\d\d/);expect(rows[1]![3]).toMatch(/\d:\d\d/);
 expect(text(table)).not.toContain("OU=Groups");
 // Each cell carries its column's name for the phone layout.
 expect(cells(table.querySelector("tbody tr")).map((c:any)=>c.getAttribute("data-label"))).toEqual(l.head);
 expect(text(p.root.querySelector(".hub-role-members-bar .btn-primary"))).toBe(l.assign);
 fire([...table.querySelectorAll("tbody tr")][1]!.querySelector("button.hub-mb-name")!,"click");await settle(10);
 const panel=p.root.querySelector(".hub-role-panel")!;expect(panel).toBeTruthy();expect(text(panel)).toContain("Support Team");
 // M-4187 R4 (the leader, #4877 frames): the Fleet limit is a real field: the role's default as its placeholder and in a hint under it.
 const limit=panel.querySelector(".hub-as-num")!;expect(limit.getAttribute("placeholder")).toBe("2");expect(limit.value).toBe("");
 expect(text(panel)).toContain(lang==="en"?"Leave it empty to use the role's default (2).":"留空就使用角色預設（2 台）。");expect(text(panel)).not.toContain("上限: ");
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
 const scopes=rows.slice(1).map((tr:any)=>text(cells(tr)[2]));
 expect(scopes).toEqual(["Sales, North OU=Groups,DC=corp,DC=example","Sales, North OU=EMEA,DC=corp,DC=example"]);
 // The subject's name is unique on the page, so it stays short.
 expect(rows.slice(1).map((tr:any)=>text(cells(tr)[0]))).toEqual(["Support Team","Support Team"]);
 // Members counts holders: Alex and Support Team, though Support Team holds the role twice.
 expect(tabs(p)[0]).toBe(lang==="en"?"Members · 2":"指派對象 · 2");
 // The editor shows the full identity of the subject and the scope before Review.
 fire(rows[2]!.querySelector("button.hub-mb-name")!,"click");await settle(10);
 // Lumen (#4870): one form in both places, the name and under it the path without the name.
 // M-4187 R4: the drawer lists the subject as its search does (name, "AD group", path) and the chosen scope the same way.
 const panel=text(p.root.querySelector(".hub-role-panel")!);expect(panel).toContain(`Support Team${lang==="en"?"AD group":"AD 群組"}OU=Groups,DC=corp,DC=example`);expect(panel).toContain("Sales, NorthOU=EMEA,DC=corp,DC=example");expect(panel).not.toContain("CN=");
});
// Prism (#4870) P3: back from a role's page, focus returns to that role's button.
it("back from a role's page focuses that role's column head",async()=>{
 const {p}=await mount("en");await open(p,"Manager");
 fire(p.root.querySelector(".hub-role-back")!,"click");await settle(10);
 const active:any=p.document.activeElement;expect(active?.classList.contains("hub-rm-role")).toBe(true);expect(active.getAttribute("data-role")).toBe(builtinRoles().find(r=>r.kind==="manager")!.id);
});
// M-4187 R3 (the M-3883 design §3): tick rows, then remove them from the role through the same check-then-save step.
const R3={
 en:{selected:(n:number)=>`${n} selected`,remove:"Remove from this role",clear:"Clear selection",all:"Select all",row:"Select Alex Chen, Whole Hub",group:"Select Support Team, Sales, North",nested:"This group includes nested groups. Remove it in the allowed list."},
 "zh-TW":{selected:(n:number)=>`已選取 ${n} 項`,remove:"從這個角色移除",clear:"取消選取",all:"全選",row:"選取 Alex Chen，整個 Hub",group:"選取 Support Team，Sales, North",nested:"這個群組包含子群組，請到允許清單移除。"},
} as const;
const boxes=(p:AppPage)=>[...p.root.querySelectorAll(".hub-mb-table tbody input[type=checkbox]")] as any[];
const headBox=(p:AppPage)=>p.root.querySelector(".hub-mb-table thead input[type=checkbox]") as any;
const bar=(p:AppPage)=>p.root.querySelector(".hub-role-members-bar")!;
// Preact sets indeterminate as a property in a browser; mini-dom has no such property, so it lands as an attribute.
const dash=(b:any)=>b.indeterminate===true||b.getAttribute("indeterminate")!=null;
const tick=async(el:any,on=!el.checked)=>{el.checked=on;fire(el,"change");await settle(10);};
const previewing={rolePreview:async()=>({ok:true,previewDigest:"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",impact:{losingActions:[],suspendedOnSave:[],held:[]}}),roleApply:async()=>({ok:true})};
async function mountWriting(lang:string,tweak?:(v:any)=>void){const m=await mount(lang,tweak);m.client.rolePreview.mockImplementation(previewing.rolePreview);m.client.roleApply.mockImplementation(previewing.roleApply);return m;}
it.each(["en","zh-TW"] as const)("ticking rows: the row tints, the bar swaps Add for the count and actions, the head box shows a dash (%s)",async lang=>{
 const {p}=await mount(lang),l=L[lang],r=R3[lang];await open(p,l.manager);
 expect(boxes(p)).toHaveLength(2);expect(boxes(p)[0]!.getAttribute("aria-label")).toBe(r.row);expect(boxes(p)[1]!.getAttribute("aria-label")).toBe(r.group);expect(headBox(p).getAttribute("aria-label")).toBe(r.all);
 // Select all for the phone sits in the bar, with its words visible (the header row is hidden there).
 expect(text(bar(p).querySelector(".hub-mb-all"))).toBe(r.all);expect(text(bar(p).querySelector(".btn-primary"))).toBe(l.assign);
 await tick(boxes(p)[1]);
 const rows=[...p.root.querySelectorAll(".hub-mb-table tbody tr")];expect(rows.map((tr:any)=>tr.classList.contains("is-selected"))).toEqual([false,true]);
 expect(bar(p).querySelector(".btn-primary")).toBeNull();expect(text(bar(p).querySelector(".hub-mb-count"))).toBe(r.selected(1));
 expect(text(bar(p).querySelector(".btn.danger"))).toBe(r.remove);expect(text(bar(p).querySelector(".hub-mb-clear"))).toBe(r.clear);
 expect(dash(headBox(p))).toBe(true);expect(headBox(p).checked).toBe(false);
 await tick(boxes(p)[0]);expect(text(bar(p).querySelector(".hub-mb-count"))).toBe(r.selected(2));expect(headBox(p).checked).toBe(true);expect(dash(headBox(p))).toBe(false);
 // The head box clears all; ticked again it takes every row.
 await tick(headBox(p),false);expect(boxes(p).every(b=>!b.checked)).toBe(true);expect(text(bar(p).querySelector(".btn-primary"))).toBe(l.assign);
 await tick(headBox(p),true);expect(boxes(p).every(b=>b.checked)).toBe(true);
 fire(bar(p).querySelector(".hub-mb-clear")!,"click");await settle(10);expect(p.root.querySelectorAll(".hub-mb-table tr.is-selected")).toHaveLength(0);expect(bar(p).querySelector(".btn-primary")).toBeTruthy();
});
it("Remove from this role previews the policy without the ticked rows; Back keeps the selection; saving clears it",async()=>{
 const {p,client}=await mountWriting("en");await open(p,"Manager");
 await tick(boxes(p)[0]);await tick(boxes(p)[1]);fire(bar(p).querySelector(".btn.danger")!,"click");await settle(10);
 expect(client.rolePreview).toHaveBeenCalledTimes(1);const sent=client.rolePreview.mock.calls[0]![0];
 // Only the two Manager rows leave; Alex keeps Administrator, and nothing else changes.
 expect(sent.assignments.map((a:any)=>a.id)).toEqual(["a3"]);expect(sent.roles).toHaveLength(view().policy.roles.length);
 expect(p.root.querySelector(".hub-mb-table")).toBeNull();
 // The vision pass: the review takes the page's place: no top tabs, and the class that sends Permissions' summary aside.
 expect(p.root.querySelector("section.hub-role-page-review h2")).toBeTruthy();expect(p.root.querySelector(".hub-role-top")).toBeNull();
 const back=[...p.root.querySelectorAll(".hub-role-actions button")].find((b:any)=>text(b)==="Back")!;fire(back,"click");await settle(10);
 expect(boxes(p).every(b=>b.checked)).toBe(true);expect(text(bar(p).querySelector(".hub-mb-count"))).toBe("2 selected");
 fire(bar(p).querySelector(".btn.danger")!,"click");await settle(10);
 fire([...p.root.querySelectorAll(".hub-role-actions button")].at(-1)!,"click");await settle(15);
 expect(client.roleApply).toHaveBeenCalledTimes(1);expect(client.roleApply.mock.calls[0]![0].assignments.map((a:any)=>a.id)).toEqual(["a3"]);
 expect(p.root.querySelectorAll(".hub-mb-table tr.is-selected")).toHaveLength(0);expect(p.root.querySelector(".hub-mb-count")).toBeNull();
});
it.each(["en","zh-TW"] as const)("rows nobody here can act on: your own and the first administrator's boxes are disabled, their reason under the name (%s)",async lang=>{
 const {p}=await mount(lang,v=>{const admin=v.policy.roles.find((r:any)=>r.kind==="admin")!.id;
  v.policy.assignments.push({id:"a5",roleId:admin,subject:{kind:"person",person:actor},scope:{kind:"hub"},maxFleets:null,startsAt:0,expiresAt:null,assignedBy:actor,assignedAt:1});}),l=L[lang];
 await open(p,l.admin);
 const rows=[...p.root.querySelectorAll(".hub-mb-table tbody tr")] as any[];expect(rows).toHaveLength(3);
 expect(rows.map(tr=>tr.querySelector("input[type=checkbox]").disabled)).toEqual([true,false,true]);
 expect(rows[0].querySelector("th small")).toBeTruthy();expect(rows[2].querySelector("th small")).toBeTruthy();
 // Select all takes only what can be acted on: Alex. The head box is then fully ticked, not a dash.
 await tick(headBox(p),true);expect(rows.map(tr=>tr.querySelector("input[type=checkbox]").checked)).toEqual([false,true,false]);
 expect(headBox(p).checked).toBe(true);expect(dash(headBox(p))).toBe(false);expect(text(bar(p).querySelector(".hub-mb-count"))).toBe(R3[lang].selected(1));
});
it("no selection without roles.assign",async()=>{
 const {p:ro}=await mount("en",v=>{v.management=v.management.filter((m:string)=>m!=="roles.assign");});await open(ro,"Manager");
 expect(ro.root.querySelectorAll(".hub-mb-table input")).toHaveLength(0);expect(ro.root.querySelector(".hub-mb-table.is-selectable")).toBeNull();expect(ro.root.querySelector(".hub-role-members-bar")).toBeNull();
});
it("a selection belongs to one role's page",async()=>{
 const {p}=await mount("en");await open(p,"Manager");await tick(boxes(p)[0]);
 fire(p.root.querySelector(".hub-role-back")!,"click");await settle(10);await open(p,"Administrator");
 expect(p.root.querySelectorAll(".hub-mb-table tr.is-selected")).toHaveLength(0);
 fire(p.root.querySelector(".hub-role-back")!,"click");await settle(10);await open(p,"Manager");expect(boxes(p).some(b=>b.checked)).toBe(false);
});
it("the selection's CSS: the tint, the drawn box with a dash, 44 px on touch, and on a phone Select all in the bar",()=>{
 const css=readFileSync(new URL("../src/ui/shared/hub-roles.css",import.meta.url),"utf8");
 expect(css).toContain(".hub-mb-table tbody tr.is-selected > * { background:color-mix(in srgb, var(--accent) 9%, var(--surface)); }");
 expect(css).toContain(".hub-mb-hit input:indeterminate::after");
 expect(css).toContain(".hub-mb-table th .hub-mb-allowed { align-self:flex-start; font-size:var(--fs-sm); }");
 expect(css).toContain(".hub-mb-hit input:disabled { background:var(--surface-2); border-color:var(--border); }");
 expect(css).toContain(".hub-role-gone-scope { display:flex; align-items:baseline; }");expect(css).toContain(".hub-role-gone-label { flex:none; white-space:pre; }");expect(css).toContain("@media (pointer: coarse) { .hub-mb-hit { min-width:var(--tap); min-height:var(--tap); } }");
 const phone=css.slice(css.indexOf("@media (max-width: 899px), (pointer: coarse) and (max-height: 500px) and (max-width: 1023px) {\n .hub-mb-table, .hub-mb-table tbody"));
 expect(phone).toContain(".hub-mb-table thead .hub-mb-hit { visibility:hidden; }");expect(phone).toContain(".hub-mb-all { display:block; }");
 // Two rows in both states, so the table does not move when a row is ticked.
 expect(phone).toContain(".hub-role-members-bar:has(.hub-mb-all) > :is(.btn,.hub-mb-clear) { grid-row:2; }");
 expect(css.slice(0,css.indexOf(phone))).toContain(".hub-mb-all { display:none; }");
 expect(css).toContain(".hub-perm-top:has(+ .hub-admin-col .hub-role-page-review) { display:none; }");
 // Not the Review component's own root class: the wizard and the assignment panel show a Review too, and must keep the summary.
 expect(css).not.toContain(":has(+ .hub-admin-col .hub-role-review)");
 // The vision pass: on a phone the ticked member is one tinted block, and the name keeps the box's 44 px line.
 expect(phone).toContain(".hub-mb-table tbody tr.is-selected { background:color-mix(in srgb, var(--accent) 9%, var(--surface)); }");
 expect(phone).toContain(".hub-role-members-bar .hub-mb-all { grid-area:1 / 1; padding-inline-start:calc(var(--s-4) + 1px); }");
 expect(phone).toContain(".hub-mb-table.is-selectable tbody th > .hub-mb-name { display:flex; flex-wrap:wrap; align-items:center; column-gap:var(--s-1); min-height:var(--tap); }");
 // The leader (#4870): Applies to wider, Type narrower.
 expect(css).toContain(".hub-mb-table .hub-mb-c-scope { width:28%; }");expect(css).toContain(".hub-mb-table .hub-mb-c-ends { width:20%; }");expect(css).toContain(".hub-mb-table:not(.is-selectable) .hub-mb-c-name { width:38%; }");expect(css).toContain(".hub-mb-table .hub-mb-c-type { width:14%; }");
});
// Prism (#4877) P2: an AD group carried over with nested groups belongs to the allowed list (the Roles route refuses its
// removal), so its box is disabled with the way there, and neither Select all nor the proposal takes it.
it.each(["en","zh-TW"] as const)("a nested AD group's row is the allowed list's: disabled, pointed there, never in the proposal (%s)",async lang=>{
 const nestedGroup={realm:"corp",objectId:"55555555-5555-4555-8555-555555555555"};
 const {p,client}=await mountWriting(lang,v=>{const manager=v.policy.roles.find((r:any)=>r.kind==="manager")!.id;
  v.policy.assignments.push({id:"legacy:group:5555",roleId:manager,subject:{kind:"group",group:nestedGroup,dn:"CN=Field Ops,OU=Groups,DC=corp,DC=example",includeNested:true},scope:{kind:"hub"},maxFleets:null,startsAt:0,expiresAt:null,assignedBy:actor,assignedAt:0});}),l=L[lang],r=R3[lang];
 await open(p,l.manager);
 const rows=[...p.root.querySelectorAll(".hub-mb-table tbody tr")] as any[];expect(rows).toHaveLength(3);
 expect(rows.map(tr=>tr.querySelector("input[type=checkbox]").disabled)).toEqual([false,false,true]);
 // The leader (#4877): the note, then the page's text link on its own line (not grey text inside the note).
 const note=rows[2].querySelector("th small.note")!;expect(text(note)).toBe(r.nested);expect(note.querySelector("a")).toBeNull();
 const link=rows[2].querySelector("th a.hub-role-row-open.hub-mb-allowed")!;expect(link.getAttribute("href")).toBe("/ui/hub/admin?view=allowed-list");expect(text(link)).toBe(lang==="en"?"Open the allowed list":"開啟允許清單");
 await tick(headBox(p),true);expect(rows.map(tr=>tr.querySelector("input[type=checkbox]").checked)).toEqual([true,true,false]);expect(headBox(p).checked).toBe(true);
 fire(bar(p).querySelector(".btn.danger")!,"click");await settle(10);
 expect(client.rolePreview.mock.calls[0]![0].assignments.map((a:any)=>a.id)).toEqual(["a3","legacy:group:5555"]);
});
// Prism (#4877) P2: one group holding a role in two scopes. The box names the scope it ticks, and the review says which leaves.
it.each(["en","zh-TW"] as const)("two scopes of one group: each box names its scope, and the review says which scope leaves (%s)",async lang=>{
 const other={realm:"corp",objectId:"44444444-4444-4444-8444-444444444444"},emea="CN=Sales\\, North,OU=EMEA,DC=corp,DC=example";
 const {p,client}=await mountWriting(lang,v=>{const manager=v.policy.roles.find((r:any)=>r.kind==="manager")!.id;
  v.policy.assignments.push({id:"a4",roleId:manager,subject:{kind:"group",group:team,dn:teamDn},scope:{kind:"group",group:other,dn:emea},maxFleets:null,startsAt:0,expiresAt:null,assignedBy:actor,assignedAt:1});}),l=L[lang];
 await open(p,l.manager);
 const labels=boxes(p).map(b=>b.getAttribute("aria-label"));
 expect(labels.slice(1)).toEqual(lang==="en"?["Select Support Team, Sales, North (OU=Groups,DC=corp,DC=example)","Select Support Team, Sales, North (OU=EMEA,DC=corp,DC=example)"]:["選取 Support Team，Sales, North (OU=Groups,DC=corp,DC=example)","選取 Support Team，Sales, North (OU=EMEA,DC=corp,DC=example)"]);
 await tick(boxes(p)[2]);fire(bar(p).querySelector(".btn.danger")!,"click");await settle(10);
 expect(client.rolePreview.mock.calls[0]![0].assignments.map((a:any)=>a.id)).toEqual(["a1","a2","a3"]);
 const change=p.root.querySelector(".hub-role-review .hub-role-change")!;
 // The group by its name (Lumen #4877: never the DN in the sentence that confirms a removal). Support Team is one group, so no
 // path; the two Sales North scopes share a name, so the scope carries its path, right under it (the leader #4877).
 expect(text(change.querySelector("h3"))).toBe(lang==="en"?"You are removing Manager from Support Team.":"你要移除 Support Team 的「主管」。");
 expect(change.querySelector("h3 .hub-mb-path")).toBeNull();expect(text(change)).not.toContain("CN=");
 expect(text(change.querySelector(".hub-role-gone-scope"))).toBe(lang==="en"?"Applies to: Sales, North OU=EMEA,DC=corp,DC=example":"適用範圍：Sales, North OU=EMEA,DC=corp,DC=example");
 expect(text(change.querySelector(".hub-role-gone-name .hub-mb-path"))).toBe("OU=EMEA,DC=corp,DC=example");
 // The label is its own box; the scope and its path wrap together beside it (the leader, #4877 phone frames).
 expect(text(change.querySelector(".hub-role-gone-scope > .hub-role-gone-label"))).toBe(lang==="en"?"Applies to:":"適用範圍：");
});
// The leader (#4877): a review line for names nobody shares carries no path, and the scope reads at one weight either way.
it.each(["en","zh-TW"] as const)("the review: no path where a name is unique; Whole Hub and a group scope at the same weight (%s)",async lang=>{
 const {p}=await mountWriting(lang),l=L[lang];await open(p,l.manager);
 await tick(headBox(p),true);fire(bar(p).querySelector(".btn.danger")!,"click");await settle(10);
 const changes=[...p.root.querySelectorAll(".hub-role-review .hub-role-change")] as any[];expect(changes).toHaveLength(2);
 expect(p.root.querySelectorAll(".hub-role-review .hub-mb-path")).toHaveLength(0);
 expect(changes.map(c=>text(c.querySelector(".hub-role-gone-name strong")))).toEqual(lang==="en"?["Whole Hub","Sales, North"]:["整個 Hub","Sales, North"]);
});
// Prism (#4877) P3: only a Hub administrator can open the allowed list; a delegated assigner is told whom to ask, with no link.
it.each(["en","zh-TW"] as const)("a delegated assigner's nested row says to ask a Hub administrator, with no link (%s)",async lang=>{
 const nestedGroup={realm:"corp",objectId:"55555555-5555-4555-8555-555555555555"};
 const {p}=await mount(lang,v=>{v.management=["roles.assign"];const manager=v.policy.roles.find((r:any)=>r.kind==="manager")!.id;
  v.policy.assignments.push({id:"legacy:group:5555",roleId:manager,subject:{kind:"group",group:nestedGroup,dn:"CN=Field Ops,OU=Groups,DC=corp,DC=example",includeNested:true},scope:{kind:"hub"},maxFleets:null,startsAt:0,expiresAt:null,assignedBy:actor,assignedAt:0});}),l=L[lang];
 await open(p,l.manager);
 const row=[...p.root.querySelectorAll(".hub-mb-table tbody tr")].find((tr:any)=>text(tr).includes("Field Ops")) as any;
 expect(row.querySelector("input[type=checkbox]").disabled).toBe(true);expect(row.querySelector("a")).toBeNull();
 expect(text(row.querySelector("th small.note"))).toBe(lang==="en"?"This group includes nested groups. Ask a Hub administrator to remove it in the allowed list.":"這個群組包含子群組，請 Hub 管理員到允許清單移除。");
});
