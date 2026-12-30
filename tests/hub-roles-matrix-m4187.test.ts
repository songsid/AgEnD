// M-4187 R1 (the M-3883 design): the Roles page is the comparison table itself; a phone shows a role list; one permission count.
import {readFileSync} from "node:fs";
import {afterEach,beforeAll,expect,it,vi} from "vitest";
import {page,h,settle,type AppPage} from "./helpers/app-harness.js";
import {fire} from "./helpers/mini-dom.js";
import {builtinRoles,ROLE_PERMISSIONS,MANAGEMENT_PERMISSIONS} from "../src/hub/roles/model.js";
const actor={realm:"corp",objectId:"00000000-0000-4000-8000-000000000000"},alex={realm:"corp",objectId:"11111111-1111-4111-8111-111111111111"};
let ui:any,words:any;const pages:AppPage[]=[];
beforeAll(async()=>{const p=page();ui=await import("/ui/js/hub-roles.js");words=await import("/assets/app-i18n.js");p.restore();});
afterEach(async()=>{for(const p of pages.splice(0)){await p.unmount();p.restore();}vi.restoreAllMocks();});
/** What a Hub without an audit record offers. */
const PLAIN=ROLE_PERMISSIONS.filter(p=>p!=="audit.export");let offered:readonly string[]=PLAIN;
function view(){
 const roles=builtinRoles();roles.push({id:"helpers",name:"Helpers",kind:"custom",permissions:["ask_agents","team.view"],defaultMaxFleets:1} as any);
 const manager=roles.find(r=>r.kind==="manager")!;
 return {policy:{realm:"corp",generation:"g1",revision:1,rolesActive:true,state:"enabled",everEnabled:true,roles,denies:[],
  assignments:[{id:"a1",roleId:manager.id,subject:{kind:"person",person:alex},scope:{kind:"hub"},maxFleets:null,startsAt:0,expiresAt:null,assignedBy:actor,assignedAt:1}]},
  permissions:offered,root:actor,actor,management:MANAGEMENT_PERMISSIONS,personLabels:[{id:`${actor.realm}/${actor.objectId}`,name:"Avery Chen"},{id:`${alex.realm}/${alex.objectId}`,name:"Alex Chen"}],rootSelfUsed:false};
}
async function mount(lang:string){
 const p=page({url:"http://127.0.0.1/ui/hub/admin?view=roles",storage:{agend_lang:lang}});pages.push(p);words.setLang(lang,{store:false});
 const client={roleAuditFiltersV1:true,roles:vi.fn(async()=>({ok:true,view:view()})),roleAudit:vi.fn(async()=>({ok:true,rows:[],nextCursor:null})),roleSearch:vi.fn(async()=>({ok:true,candidates:[]})),roleNotices:vi.fn(async()=>({ok:true,notices:[]})),rolePreview:vi.fn(),roleApply:vi.fn(),onSignedOut:()=>()=>{}};
 await p.mount(h(ui.HubRoles,{client}));await settle(15);fire(p.document.querySelector('[data-hub-roles-css="1"]')!,"load");await settle(15);return {p,client};
}
const text=(el:any)=>el.textContent.replace(/\s+/g," ").trim();
const L={
 en:{roles:["Manager","Member","Helpers","Administrator"],corner:"What each role can do",groups:["Using the Hub","Their team","Running the Hub"],held:"2 of 11 permissions",admin:"11 of 11 permissions",tab:"Permissions · 11 of 11",yes:"Allowed",no:"Not allowed"},
 "zh-TW":{roles:["主管","成員","Helpers","管理員"],corner:"各角色可以做什麼",groups:null,held:"2／11 項權限",admin:"11／11 項權限",tab:null,yes:"可以",no:"不可以"},
} as const;
it.each(["en","zh-TW"] as const)("the page is the comparison table: roles as columns (Administrator last), the 11 shown permissions as rows, no per-role Assign (%s)",async lang=>{
 const {p}=await mount(lang),l=L[lang],table=p.root.querySelector(".hub-rm-table")!;
 expect(table).toBeTruthy();expect(text(table.querySelector(".hub-rm-corner"))).toBe(l.corner);
 expect([...table.querySelectorAll("thead .hub-rm-name")].map(text)).toEqual(l.roles);
 // One row per shown permission (the two reserved ones never show), grouped in three.
 const rows=[...table.querySelectorAll("tbody tr:not(.hub-rm-group)")];expect(rows).toHaveLength(11);
 const groups=[...table.querySelectorAll("tbody .hub-rm-group")].map(text);expect(groups).toHaveLength(3);if(l.groups)expect(groups).toEqual(l.groups);
 // Administrator (the last column) holds every shown permission, creating rooms included (it comes with Hub administration,
 // server roles/authority.ts adminCanCreate, though the stored role never lists rooms.create); Helpers exactly its two.
 expect(rows.every((tr:any)=>tr.querySelectorAll("td")[3].className==="is-on")).toBe(true);
 expect(rows.filter((tr:any)=>tr.querySelectorAll("td")[2].className==="is-on")).toHaveLength(2);
 // Each cell says its answer to a screen reader in words, not only by a mark.
 const cell=rows[0]!.querySelectorAll("td")[3];expect(text(cell.querySelector(".sr-only"))).toBe(l.yes);expect(cell.querySelector('[aria-hidden="true"]')).toBeTruthy();
 expect(rows.some((tr:any)=>[...tr.querySelectorAll(".sr-only")].some((s:any)=>text(s)===l.no))).toBe(true);
 // Every row says what the permission does on hover, and the head shows who holds each role.
 expect(rows.every((tr:any)=>(tr.querySelector("th").getAttribute("title")||"").length>10)).toBe(true);
 // Lumen (#4863): one link per column; its type and holders are plain text inside it, the holders in regular weight.
 const heads=[...table.querySelectorAll("thead th:not(.hub-rm-corner)")];expect(heads.every((th:any)=>th.querySelectorAll("button").length===1)).toBe(true);
 expect(text(heads[0].querySelector("button"))).toMatch(lang==="en"?/^Manager Built-in 1 person$/:/^主管 內建 1 人$/);
 // The team rows carry the role page's "takes effect" tag, so their ✓ is not read as working today.
 const tagged=rows.filter((tr:any)=>tr.querySelector("th .tag")).map((tr:any)=>text(tr.querySelector("th .tag")));
 expect(tagged).toEqual(lang==="en"?["Takes effect when team views open","Takes effect when team views open"]:["團隊檢視開放後生效","團隊檢視開放後生效"]);
 expect([...p.root.querySelectorAll("button")].filter((b:any)=>/^(Assign|指派)$/.test(text(b)))).toHaveLength(0);
 expect(p.root.textContent).not.toMatch(/hubRoleMatrix\.|description_/);
});
it.each(["en","zh-TW"] as const)("a phone gets one list row per role with the same permission count the role page shows (%s)",async lang=>{
 const {p}=await mount(lang),l=L[lang],items=[...p.root.querySelectorAll(".hub-rm-narrow > li")];
 expect(items.map((li:any)=>text(li.querySelector("strong")))).toEqual(l.roles);
 expect(text(items[2])).toContain(l.held);expect(text(items[3])).toContain(l.admin);
 fire(items[3]!.querySelector("button.hub-rm-row")!,"click");await settle(10);
 const tab=[...p.root.querySelectorAll('button[role="tab"]')].map(text).find((s:string)=>/11/.test(s))!;
 expect(tab).toBeTruthy();if(l.tab)expect(tab).toBe(l.tab);else expect(tab).toContain("11／11");
});
it("the table and the list swap at the shared PHONE query, and the old list rules are gone",()=>{
 const css=readFileSync(new URL("../src/ui/shared/hub-roles.css",import.meta.url),"utf8");
 expect(css).toContain("@media (max-width: 899px), (pointer: coarse) and (max-height: 500px) and (max-width: 1023px) { .hub-rm-wide { display:none; } .hub-rm-narrow { display:block; } }");
 expect(css).toMatch(/\.hub-rm-narrow\s*\{[^}]*display:\s*none/);
 expect(css).not.toContain(".hub-role-list");
 // A 1024 touch tablet: Administration's touch rules let th wrap anywhere, which squeezed the permission names to word-pieces.
 expect(css).toContain(".hub-roles .hub-rm-table :is(.hub-rm-corner,tbody th[scope=row],tfoot th) { width:16rem; min-width:11rem; overflow-wrap:normal; word-break:normal; }");
 expect(css).toContain("text-align:center; width:9.5rem; min-width:6.5rem; }");
 expect(css).toContain(".hub-roles .hub-rm-table thead :is(th,.hub-rm-name,.hub-rm-sub) { overflow-wrap:normal; word-break:normal; }");
 expect(css).toContain(".hub-rm-table tbody th[scope=row] .tag { display:flex; width:fit-content; margin-top:var(--s-1); font-weight:normal; white-space:nowrap; }");
});
it("one permission count: the tally counts only shown permissions",()=>{
 expect(ui.permissionTally({permissions:[...ROLE_PERMISSIONS]})).toEqual({held:11,total:11});
 expect(ui.permissionTally({permissions:["ask_agents","not-shown"]})).toEqual({held:1,total:11});
});
it.each(["en","zh-TW"] as const)("Administrator reads 11 of 11 everywhere and its role page marks Create rooms, though the stored role omits it (%s)",async lang=>{
 const admin=builtinRoles().find(r=>r.kind==="admin")!;expect(admin.permissions).not.toContain("rooms.create");expect(admin.permissions).toContain("hub.admin");
 expect(ui.permissionTally(admin)).toEqual({held:11,total:11});
 const {p,client}=await mount(lang),l=L[lang];
 const items=[...p.root.querySelectorAll(".hub-rm-narrow > li")];expect(text(items.at(-1))).toContain(l.admin);
 fire([...p.root.querySelectorAll(".hub-rm-table thead .hub-rm-role")].at(-1)!,"click");await settle(10);
 const tab=[...p.root.querySelectorAll('button[role="tab"]')].find((b:any)=>text(b).startsWith(lang==="en"?"Permissions":"權限"))!;
 expect(text(tab)).toContain(lang==="en"?"11 of 11":"11／11");fire(tab,"click");await settle(10);
 const marks=[...p.root.querySelectorAll(".hub-role-permission-mark")];expect(marks).toHaveLength(11);expect(marks.every((m:any)=>text(m)==="✓")).toBe(true);
 expect(p.root.textContent).toContain(lang==="en"?"Built-in Hub administration permissions, including creating rooms.":"內建的 Hub 管理權限，包含開房間。");
 // Display only: nothing was written.
 expect(client.rolePreview).not.toHaveBeenCalled();expect(client.roleApply).not.toHaveBeenCalled();
});
it.each(["en","zh-TW"] as const)("Prism (#4863): a non-Administrator role page lists the same 11 rows its count uses (%s)",async lang=>{
 const {p}=await mount(lang);
 fire([...p.root.querySelectorAll(".hub-rm-table thead .hub-rm-role")][2]!,"click");await settle(10);
 const tab=[...p.root.querySelectorAll('button[role="tab"]')].find((b:any)=>text(b).startsWith(lang==="en"?"Permissions":"權限"))!;
 expect(text(tab)).toContain(lang==="en"?"2 of 11":"2／11");fire(tab,"click");await settle(10);
 const marks=[...p.root.querySelectorAll(".hub-role-permission-mark")].map(text);
 expect(marks).toHaveLength(11);expect(marks.filter(m=>m==="✓")).toHaveLength(2);
 // The editor's selectable set is unchanged: Hub administration is never offered to a custom role.
 expect(p.root.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);
});

it("a Hub with an audit record lists exporting it on its own: no built-in role has it, and Select all leaves it out",async()=>{
 offered=ROLE_PERMISSIONS;
 try{
  const {p}=await mount("en"),rows=[...p.root.querySelectorAll(".hub-rm-table tbody tr:not(.hub-rm-group)")],row=rows.find((tr:any)=>text(tr.querySelector("th"))==="Export audit log")! as any;
  expect(rows).toHaveLength(12);expect([...row.querySelectorAll("td")].every((td:any)=>td.className==="is-off")).toBe(true);expect(row.querySelector("th").getAttribute("title")).toContain("Only Hub administrators can give");
  expect(ui.permissionTally(builtinRoles()[0],{permissions:ROLE_PERMISSIONS})).toEqual({held:11,total:12});
  const forms=await import("/ui/js/hub-role-forms.js" as string),picked=vi.fn();await p.unmount();p.restore();pages.length=0;const q=page();pages.push(q);words.setLang("en",{store:false});
  await q.mount(h(forms.PermissionSections,{permissions:[],onChange:picked,exporting:true}));await settle(5);
  expect(text(q.root)).toContain("Export audit log");for(const b of [...q.root.querySelectorAll("button")].filter((b:any)=>/Select all/.test(text(b))))fire(b as any,"click");
  const given=picked.mock.calls.flatMap(call=>call[0]);expect(given).toContain("audit.view");expect(given).not.toContain("audit.export");
 }finally{offered=PLAIN;}
});
