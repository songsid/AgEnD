// M-4187 R5 (the M-3883 design §5): People as a table (Name, Type, Roles, Applies to) with a name filter and All / People / AD
// groups as one switch; roles are words, not tags; "(You)" follows your own name; no selection. Also the #4881 carries: the role
// page keeps its look behind the drawer's Review, the hits close when the admin leaves the search, new assignments that share
// every fact are one review card, the never-enabled banner only on a change that grants, and Review's off state in dark.
import {readFileSync} from "node:fs";
import {afterEach,beforeAll,expect,it,vi} from "vitest";
import {page,h,settle,type AppPage} from "./helpers/app-harness.js";
import {fire} from "./helpers/mini-dom.js";
import {builtinRoles,ROLE_PERMISSIONS,MANAGEMENT_PERMISSIONS} from "../src/hub/roles/model.js";
const actor={realm:"corp",objectId:"00000000-0000-4000-8000-000000000000"},alex={realm:"corp",objectId:"11111111-1111-4111-8111-111111111111"};
const jo={realm:"corp",objectId:"55555555-5555-4555-8555-555555555555"};
const team={realm:"corp",objectId:"22222222-2222-4222-8222-222222222222"},sales={realm:"corp",objectId:"33333333-3333-4333-8333-333333333333"};
const teamDn="CN=Support Team,OU=Groups,DC=corp,DC=example",salesDn="CN=Sales\\, North,OU=Groups,DC=corp,DC=example";
let ui:any,words:any;const pages:AppPage[]=[];
beforeAll(async()=>{const p=page();ui=await import("/ui/js/hub-roles.js");words=await import("/assets/app-i18n.js");p.restore();});
afterEach(async()=>{for(const p of pages.splice(0)){await p.unmount();p.restore();}vi.restoreAllMocks();});
const manager=()=>builtinRoles().find(r=>r.kind==="manager")!.id;
function view(){
 return {policy:{realm:"corp",generation:"g1",revision:1,rolesActive:true,state:"enabled",everEnabled:true,roles:builtinRoles(),denies:[],
  assignments:[{id:"a2",roleId:manager(),subject:{kind:"group",group:team,dn:teamDn},scope:{kind:"group",group:sales,dn:salesDn},maxFleets:null,startsAt:0,expiresAt:null,assignedBy:actor,assignedAt:1}]},
  permissions:ROLE_PERMISSIONS,root:actor,actor,management:MANAGEMENT_PERMISSIONS,personLabels:[{id:`${actor.realm}/${actor.objectId}`,name:"Avery Chen"}],rootSelfUsed:false};
}
const people=[{kind:"person",key:alex,name:"Alex Chen",login:"alex"},{kind:"person",key:jo,name:"Jo Lin",login:"jo"}];
const groups=[{kind:"group",key:team,name:"Support Team",dn:teamDn},{kind:"group",key:sales,name:"Sales, North",dn:salesDn}];
const found=(q:string,rows:any[])=>rows.filter(r=>r.name.toLowerCase().startsWith(q.toLowerCase()));
async function mount(lang:string,{tweak,client:extra}:{tweak?:(v:any)=>void,client?:any}={}){
 const p=page({url:"http://127.0.0.1/ui/hub/admin?view=roles",storage:{agend_lang:lang}});pages.push(p);words.setLang(lang,{store:false});
 const client={roleAuditFiltersV1:true,roles:vi.fn(async()=>{const v=view();tweak?.(v);return {ok:true,view:v};}),roleAudit:vi.fn(async()=>({ok:true,rows:[],nextCursor:null})),roleNotices:vi.fn(async()=>({ok:true,notices:[]})),
  roleSearch:vi.fn(async(kind:string,q:string)=>({ok:true,candidates:found(q,kind==="person"?people:groups)})),
  rolePreview:vi.fn(async()=>({ok:true,previewDigest:"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",impact:{losingActions:[],suspendedOnSave:[],held:[]}})),roleApply:vi.fn(async()=>({ok:true})),onSignedOut:()=>()=>{},...extra};
 await p.mount(h(ui.HubRoles,{client}));await settle(15);fire(p.document.querySelector('[data-hub-roles-css="1"]')!,"load");await settle(15);return {p,client};
}
const text=(el:any)=>el.textContent.replace(/\s+/g," ").trim();
const button=(root:any,label:string)=>[...root.querySelectorAll("button")].find((b:any)=>text(b)===label) as any;
const open=async(p:AppPage,name:string)=>{fire([...p.root.querySelectorAll(".hub-rm-table thead .hub-rm-name")].find((b:any)=>text(b)===name)!.closest("button")!,"click");await settle(10);};
const drawer=async(p:AppPage,role:string)=>{await open(p,role);fire(p.root.querySelector(".hub-role-members-bar .btn-primary")!,"click");await settle(10);return p.root.querySelector(".hub-role-panel")!;};
const search=async(panel:any,q:string,wait:RegExp|null=null)=>{const input=panel.querySelector("#hubRoleSubject")!;input.value=q;fire(input,"input");
 await vi.waitFor(()=>wait?expect(text(panel.querySelector("#hubRoleSubjectNote"))).toMatch(wait):expect([...panel.querySelectorAll(".hub-as-hit strong")].some((s:any)=>s.textContent.toLowerCase().startsWith(q.toLowerCase()))).toBe(true));await settle(5);};
const tick=async(panel:any,name:string)=>{const row=[...panel.querySelectorAll(".hub-as-hit")].find((el:any)=>el.querySelector("strong")?.textContent===name);expect(row,`hit ${name}`).toBeTruthy();fire(row.querySelector("input"),"change");await settle(5);};
const L={
 en:{manager:"Manager",member:"Member",title:"Assign Manager",find:"Search people and AD groups",group:"AD group",needWho:"Choose who receives the role.",needScope:"Choose the AD group this role applies to.",two:"2 selected",three:"3 selected",
  scopeHelp:"The role covers the people in one AD group.",wholeHelp:"The role covers everyone in this Hub.",adminOnly:"Only a Hub administrator can choose the whole Hub.",noTeam:"This role has no team permissions, so it applies to the whole Hub.",
  review:"Review",applies:"Applies to: ",none:"No people or AD groups match.",edit:"Change Support Team in “Manager”"},
 "zh-TW":{manager:"主管",member:"成員",title:"指派「主管」",find:"搜尋人員和 AD 群組",group:"AD 群組",needWho:"請選擇指派對象。",needScope:"請選擇這個角色適用的 AD 群組。",two:"已選取 2 項",three:"已選取 3 項",
  scopeHelp:"角色只涵蓋一個 AD 群組裡的人。",wholeHelp:"角色涵蓋這個 Hub 的所有人。",adminOnly:"只有 Hub 管理員可以選擇整個 Hub。",noTeam:"這個角色沒有團隊權限，所以適用整個 Hub。",
  review:"檢查變更",applies:"適用範圍：",none:"找不到符合的人員或 AD 群組。",edit:"變更 Support Team 在「主管」的設定"},
} as const;
const tab=async(p:AppPage,label:string)=>{fire([...p.root.querySelectorAll('.hub-role-top [role="tab"]')].find((b:any)=>text(b)===label)!,"click");await settle(10);};
const W={en:{people:"People",head:["Name","Type","Roles","Applies to"],avery:"Avery Chen (You)",admin:"Administrator",whole:"Whole Hub",person:"Person",group:"AD group",alexRoles:"Manager, Member",teamRoles:"Manager",sales:"Sales, North",
  filter:"Filter by name",show:"Show",shows:["All","People","AD groups"],none:"No people or AD groups match."},
 "zh-TW":{people:"人員",head:["名稱","類型","角色","適用範圍"],avery:"Avery Chen（你）",admin:"管理員",whole:"整個 Hub",person:"人員",group:"AD 群組",alexRoles:"主管、成員",teamRoles:"主管",sales:"Sales, North",
  filter:"以名稱篩選",show:"顯示",shows:["全部","人員","AD 群組"],none:"找不到符合的人員或 AD 群組。"}} as const;
const member=()=>builtinRoles().find(r=>r.kind==="member")!.id;
const withAlex=(v:any)=>{v.personLabels.push({id:`${alex.realm}/${alex.objectId}`,name:"Alex Chen"});
 v.policy.assignments.push({id:"a3",roleId:member(),subject:{kind:"person",person:alex},scope:{kind:"hub"},maxFleets:null,startsAt:0,expiresAt:null,assignedBy:actor,assignedAt:1},
  {id:"a1",roleId:manager(),subject:{kind:"person",person:alex},scope:{kind:"group",group:sales,dn:salesDn},maxFleets:null,startsAt:0,expiresAt:null,assignedBy:actor,assignedAt:1});};
const table=(p:AppPage)=>p.root.querySelector(".hub-role-people .hub-pp-table") as any;
const cells=(p:AppPage)=>[...table(p).querySelectorAll("tbody tr")].map((tr:any)=>[...tr.children].map(text));
it.each(["en","zh-TW"] as const)("People is a table: Name, Type, Roles as words, Applies to by name; (You) as text; no tags, no boxes (%s)",async lang=>{
 const {p}=await mount(lang,{tweak:withAlex}),w=W[lang];await tab(p,w.people);
 expect([...table(p).querySelectorAll("thead th")].map(text)).toEqual(w.head);
 const rows=cells(p);
 expect(rows.find(r=>r[0].startsWith("Avery"))).toEqual([w.avery,w.person,w.admin,w.whole]);
 // Roles in the matrix's order (Administrator last), as words; scopes once each, by name.
 expect(rows.find(r=>r[0]==="Alex Chen")).toEqual(["Alex Chen",w.person,w.alexRoles,`${w.whole}${w.sales}`]);
 // Each scope on its own line: a group's name may hold a comma ("Sales, North"), so a comma list would blur them.
 const alexScopes=[...[...table(p).querySelectorAll("tbody tr")].find((tr:any)=>text(tr.children[0])==="Alex Chen")!.children[3].querySelectorAll(".hub-pp-scope")].map(text);expect(alexScopes).toEqual([w.whole,w.sales]);
 expect(rows.find(r=>r[0]==="Support Team")).toEqual(["Support Team",w.group,w.teamRoles,w.sales]);
 expect(text(table(p).querySelector(".hub-pp-roles"))).toBeTruthy();
 const section=p.root.querySelector(".hub-role-people")!;
 expect(section.querySelector(".tag")).toBeNull();expect(section.querySelector(".chips")).toBeNull();expect(section.querySelector("input[type=checkbox]")).toBeNull();
 expect(text(section)).not.toContain("CN=");
 // The name is the button; "(You)" follows it as text, outside the button.
 const avery=[...table(p).querySelectorAll("tbody th")].find((th:any)=>text(th).startsWith("Avery")) as any;expect(text(avery.querySelector("button"))).toBe("Avery Chen");
 // In its own span, which keeps the leading space the flex name box would drop (the R5 vision pass: "陳管理員(You)").
 expect(avery.querySelector(".hub-pp-you").textContent).toBe(lang==="en"?" (You)":"（你）");
});
it.each(["en","zh-TW"] as const)("the filter narrows by name; the switch shows All, People or AD groups; nothing matching says so (%s)",async lang=>{
 const {p}=await mount(lang,{tweak:withAlex}),w=W[lang];await tab(p,w.people);
 const box=p.root.querySelector(".hub-pp-filter") as any;expect(box.getAttribute("placeholder")).toBe(w.filter);expect(box.getAttribute("aria-label")).toBe(w.filter);
 const seg=p.root.querySelector(".hub-pp-show .s-seg")!;expect(seg.getAttribute("role")).toBe("radiogroup");expect(seg.getAttribute("aria-label")).toBe(w.show);
 expect([...seg.querySelectorAll(".s-seg-opt")].map(text)).toEqual(w.shows);expect(text(seg.querySelector(".s-seg-opt.on"))).toBe(w.shows[0]);
 const names=()=>cells(p).map(r=>r[0]);
 expect(names()).toHaveLength(3);
 box.value="  sUP ";fire(box,"input");await settle(5);expect(names()).toEqual(["Support Team"]);
 box.value="zz";fire(box,"input");await settle(5);expect(names()).toEqual([w.none]);
 box.value="";fire(box,"input");await settle(5);
 const pick=async(i:number)=>{fire(seg.querySelectorAll("input[type=radio]")[i],"change");await settle(5);};
 await pick(2);expect(names()).toEqual(["Support Team"]);expect(text(seg.querySelector(".s-seg-opt.on"))).toBe(w.shows[2]);
 await pick(1);expect(names().sort()).toEqual(["Alex Chen",w.avery]);
 await pick(0);expect(names()).toHaveLength(3);
});
it("a group shares its name with another: its path shows, in the name and in Applies to",async()=>{
 const emea={realm:"corp",objectId:"99999999-9999-4999-8999-999999999999"},emeaDn="CN=Sales\\, North,OU=EMEA,DC=corp,DC=example";
 const {p}=await mount("en",{tweak:v=>{v.policy.assignments.push({id:"a9",roleId:member(),subject:{kind:"group",group:emea,dn:emeaDn},scope:{kind:"hub"},maxFleets:null,startsAt:0,expiresAt:null,assignedBy:actor,assignedAt:1});}});
 await tab(p,"People");const rows=cells(p);
 expect(rows.find(r=>r[0].startsWith("Sales"))![0]).toBe("Sales, North OU=EMEA,DC=corp,DC=example");
 expect(rows.find(r=>r[0]==="Support Team")![3]).toBe("Sales, North OU=Groups,DC=corp,DC=example");
});
it("a name opens that person's roles; Assign still asks for the role",async()=>{
 const {p}=await mount("en",{tweak:withAlex});await tab(p,"People");
 fire(button(table(p),"Alex Chen"),"click");await settle(10);expect(text(p.root.querySelector(".hub-role-person h2"))).toBe("Alex Chen");
 fire(button(p.root,"‹ People"),"click");await settle(10);
 fire(p.root.querySelector(".hub-pp-assign")!,"click");await settle(10);expect(p.root.querySelector(".hub-role-panel select")).toBeTruthy();
});
it("nobody assigned keeps its line, without an empty table",async()=>{
 const {p}=await mount("en",{tweak:v=>{v.policy.assignments=[];}});await tab(p,"People");
 // The first administrator is always listed, so the table stays; with roleId filtering nothing it would say Nobody yet.
 expect(cells(p).map(r=>r[0])).toEqual(["Avery Chen (You)"]);
});
it("Lumen (#4881): the role page keeps its look behind the drawer's Review, and after Back",async()=>{
 const {p}=await mount("en"),panel=await drawer(p,"Manager");
 const tabs=()=>p.root.querySelector(".hub-role-top");expect(tabs()).toBeNull();
 await search(panel,"Al");await tick(panel,"Alex Chen");const scope=panel.querySelector("#hubRoleScope") as any;scope.value="Su";fire(scope,"input");
 await vi.waitFor(()=>expect(panel.querySelector(".hub-as-scope .hub-group-hits button")).toBeTruthy());fire(panel.querySelector(".hub-as-scope .hub-group-hits button")!,"click");await settle(5);
 fire(button(panel,"Review"),"click");await settle(15);expect(panel.querySelector("[data-role-review]")).toBeTruthy();
 expect(tabs()).toBeNull();expect(p.root.querySelector(".hub-role-detail h2")).toBeTruthy();
 fire(button(panel,"Back"),"click");await settle(10);expect(tabs()).toBeNull();
});
it("Lumen (#4881): the hits close when the admin presses outside the search, and come back on the field; a tick keeps them",async()=>{
 const {p}=await mount("en"),panel=await drawer(p,"Manager");await search(panel,"Al");await tick(panel,"Alex Chen");
 expect(panel.querySelector(".hub-as-hits")).toBeTruthy();
 fire(panel.querySelector(".hub-as-hit input")!,"pointerdown");await settle(5);expect(panel.querySelector(".hub-as-hits")).toBeTruthy();
 fire(panel.querySelector(".hub-as-picked")!,"pointerdown");await settle(5);expect(panel.querySelector(".hub-as-hits")).toBeNull();
 expect(text(panel.querySelector(".hub-as-picked"))).toContain("Alex Chen");
 fire(panel.querySelector("#hubRoleSubject")!,"focusin");await settle(5);expect(panel.querySelector(".hub-as-hits")).toBeTruthy();
 // A press on a hit's label moves focus to the drawer's box (.dlg-box, tabindex -1), around the search: the hits stay so the
 // click lands (the R5 rig caught this). Tab to the scope field, beside the search, closes them.
 const input=panel.querySelector("#hubRoleSubject")!;
 fire(input,"focusout",{relatedTarget:p.root.querySelector(".dlg-box")});await settle(5);expect(panel.querySelector(".hub-as-hits")).toBeTruthy();
 fire(input,"focusout",{relatedTarget:panel.querySelector("#hubRoleScope")});await settle(5);expect(panel.querySelector(".hub-as-hits")).toBeNull();
});
it.each(["en","zh-TW"] as const)("Lumen (#4881): new assignments that share every fact are one review card, the facts once (%s)",async lang=>{
 const {p}=await mount(lang),l=L[lang],panel=await drawer(p,l.manager);
 await search(panel,"Al");await tick(panel,"Alex Chen");await search(panel,"Jo");await tick(panel,"Jo Lin");
 const scope=panel.querySelector("#hubRoleScope") as any;scope.value="Su";fire(scope,"input");
 await vi.waitFor(()=>expect(panel.querySelector(".hub-as-scope .hub-group-hits button")).toBeTruthy());fire(panel.querySelector(".hub-as-scope .hub-group-hits button")!,"click");await settle(5);
 fire(button(panel,l.review),"click");await settle(15);
 const cards=[...panel.querySelectorAll("[data-role-review] .hub-role-change")] as any[];expect(cards).toHaveLength(1);expect(cards[0].hasAttribute("data-shared-facts")).toBe(true);
 expect([...cards[0].querySelectorAll("h3")].map(text)).toEqual(lang==="en"?["You are giving Manager to Alex Chen.","You are giving Manager to Jo Lin."]:["你要將「主管」指派給 Alex Chen。","你要將「主管」指派給 Jo Lin。"]);
 expect([...cards[0].querySelectorAll(".hub-role-gone-scope")].map(text)).toEqual([`${l.applies}Support Team`.replace(": ",": ")]);
});
it("one new assignment keeps its own card",async()=>{
 const {p}=await mount("en"),panel=await drawer(p,"Manager");await search(panel,"Al");await tick(panel,"Alex Chen");
 const scope=panel.querySelector("#hubRoleScope") as any;scope.value="Su";fire(scope,"input");
 await vi.waitFor(()=>expect(panel.querySelector(".hub-as-scope .hub-group-hits button")).toBeTruthy());fire(panel.querySelector(".hub-as-scope .hub-group-hits button")!,"click");await settle(5);
 fire(button(panel,"Review"),"click");await settle(15);expect(panel.querySelector("[data-shared-facts]")).toBeNull();expect(panel.querySelectorAll("[data-role-review] .hub-role-change")).toHaveLength(1);
});
const never=(v:any)=>{v.policy.state="never-enabled";withAlex(v);};
it("the leader (#4881): the never-enabled banner never shows on a removal-only confirm",async()=>{
 {const {p}=await mount("en",{tweak:never});await open(p,"Manager");const box=[...p.root.querySelectorAll(".hub-mb-table tbody input[type=checkbox]")].find((b:any)=>!b.disabled) as any;box.checked=true;fire(box,"change");await settle(10);
  fire(p.root.querySelector(".hub-role-members-bar .btn.danger")!,"click");await settle(15);
  expect(p.root.querySelector(".hub-role-page-review [data-role-review]")).toBeTruthy();expect(p.root.querySelector("[data-self-legacy]")).toBeNull();
  expect(text(p.root.querySelector(".hub-role-page-review"))).not.toContain("existing rules");}
});
it("the never-enabled banner still shows on a change that grants",async()=>{
 {const {p}=await mount("en",{tweak:never}),panel=await drawer(p,"Manager");await search(panel,"Jo");await tick(panel,"Jo Lin");
  const scope=panel.querySelector("#hubRoleScope") as any;scope.value="Su";fire(scope,"input");
  await vi.waitFor(()=>expect(panel.querySelector(".hub-as-scope .hub-group-hits button")).toBeTruthy());fire(panel.querySelector(".hub-as-scope .hub-group-hits button")!,"click");await settle(5);
  fire(button(panel,"Review"),"click");await settle(15);expect(text(panel.querySelector("[data-self-legacy]"))).toBe("Chat, sharing and Fleet permissions use the existing rules until enabled in the allowed list.");}
});
it("CSS: the People columns, the bar on a phone, touch targets, and Review's off state in the drawer's foot",()=>{
 const css=readFileSync("src/ui/shared/hub-roles.css","utf8").replace(/\/\*[\s\S]*?\*\//g,"");
 expect(css).toMatch(/\.hub-pp-table \.hub-pp-c-name \{ width:34%; \}/);expect(css).toMatch(/\.hub-pp-table \.hub-pp-c-roles \{ width:24%; \}/);expect(css).toMatch(/\.hub-pp-table \.hub-pp-c-scope \{ width:28%; \}/);
 const phone=css.slice(css.lastIndexOf("@media (max-width: 899px), (pointer: coarse) and (max-height: 500px) and (max-width: 1023px)"));expect(phone).toMatch(/\.hub-pp-filter \{ flex:1 1 100%; \}/);
 expect(css).toMatch(/@media \(pointer: coarse\) \{\s*\.hub-pp-filter, \.hub-pp-show \.s-seg-opt \{ min-height:var\(--tap\); \}/);
 expect(css).toMatch(/\.hub-as \.dlg-actions \.btn:disabled \{ color:var\(--text-3\); border-color:var\(--border-strong\); \}/);
 expect(css).not.toMatch(/\.hub-role-filter/);
 // The R5 vision pass: multi-line Roles or Applies to left the name centred beside a later line.
 expect(css).toMatch(/\.hub-pp-table :is\(th,td\) \{ vertical-align:top; \}/);
 expect(css).toMatch(/\.hub-pp-table tbody td \{ padding-top:calc\(var\(--s-2\) \+ \(var\(--tap\) - 1lh\) \/ 2\); \}/);expect(phone).toMatch(/\.hub-pp-table tbody td \{ padding-top:0; \}/);
 expect(css).toMatch(/\.hub-pp-table tbody th > \.hub-mb-name \{ display:flex; flex-wrap:wrap; align-items:center; min-height:var\(--tap\); \}/);expect(css).toMatch(/\.hub-pp-roles \{ word-break:keep-all; \}/);expect(css).toMatch(/\.hub-pp-you \{ white-space:pre; \}/);
});
