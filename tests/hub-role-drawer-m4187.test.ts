// M-4187 R4 (the M-3883 design §4): one add drawer. One search finds people and AD groups together; hits are ticked across
// searches and listed below; Applies to is two radio rows; the foot says what is missing. The Review lists only what changes
// and names a group by its name. Also the carries: a removal-only confirm says what it does, "Of the people who could be checked, no
// one loses anything they can do now." above an unverified fold, comma breaks in paths, and the Fleet limit as a real field.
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
const foot=(panel:any)=>text(panel.querySelector(".hub-as-summary"));
const L={
 en:{manager:"Manager",member:"Member",title:"Assign Manager",find:"Search people and AD groups",group:"AD group",needWho:"Choose who receives the role.",needScope:"Choose the AD group this role applies to.",two:"2 selected",three:"3 selected",
  scopeHelp:"The role covers the people in one AD group.",wholeHelp:"The role covers everyone in this Hub.",adminOnly:"Only a Hub administrator can choose the whole Hub.",noTeam:"This role has no team permissions, so it applies to the whole Hub.",
  review:"Review",applies:"Applies to: ",none:"No people or AD groups match.",edit:"Change Support Team in “Manager”"},
 "zh-TW":{manager:"主管",member:"成員",title:"指派「主管」",find:"搜尋人員和 AD 群組",group:"AD 群組",needWho:"請選擇指派對象。",needScope:"請選擇這個角色適用的 AD 群組。",two:"已選取 2 項",three:"已選取 3 項",
  scopeHelp:"角色只涵蓋一個 AD 群組裡的人。",wholeHelp:"角色涵蓋這個 Hub 的所有人。",adminOnly:"只有 Hub 管理員可以選擇整個 Hub。",noTeam:"這個角色沒有團隊權限，所以適用整個 Hub。",
  review:"檢查變更",applies:"適用範圍：",none:"找不到符合的人員或 AD 群組。",edit:"變更 Support Team 在「主管」的設定"},
} as const;

it.each(["en","zh-TW"] as const)("one search finds people and AD groups; ticks add up across searches; the foot says what is missing (%s)",async lang=>{
 const {p,client}=await mount(lang),l=L[lang],panel=await drawer(p,l.manager);
 expect(text(panel.querySelector(".dlg-title"))).toBe(l.title);expect(panel.querySelector("select")).toBeNull();
 expect(text(panel.querySelector("#hubRoleSubject")!.closest("label"))).toBe(l.find);
 expect(foot(panel)).toBe(l.needWho);expect(button(panel,l.review).disabled).toBe(true);
 await search(panel,"S",/2/);await new Promise(r=>setTimeout(r,400));expect(client.roleSearch).not.toHaveBeenCalled();
 await search(panel,"Su");expect(client.roleSearch.mock.calls.map((c:any)=>c[0])).toEqual(["person","group"]);
 // A group's hit: its name, "AD group", then its path (never the DN with CN=).
 const hit=[...panel.querySelectorAll(".hub-as-hit")].find((el:any)=>el.querySelector("strong").textContent==="Support Team")!;
 expect([...hit.querySelectorAll("small")].map(text)).toEqual([l.group,"OU=Groups,DC=corp,DC=example"]);expect(text(hit)).not.toContain("CN=");
 await tick(panel,"Support Team");await search(panel,"Al");await tick(panel,"Alex Chen");await search(panel,"Jo");await tick(panel,"Jo Lin");
 expect([...panel.querySelectorAll(".hub-as-picked li strong")].map(text)).toEqual(["Support Team","Alex Chen","Jo Lin"]);
 expect(text(panel.querySelector(".hub-as-count"))).toBe(l.three);
 // Manager is a team role: the group scope comes first, so the foot asks for it.
 expect(foot(panel)).toBe(l.needScope);expect(panel.querySelector(".hub-as-summary")!.classList.contains("is-missing")).toBe(true);
 // Unticking a hit and Remove in the list both take it off.
 await tick(panel,"Jo Lin");const remove=[...panel.querySelectorAll(".hub-as-picked li")].find((li:any)=>li.querySelector("strong").textContent==="Alex Chen")!.querySelector("button")!;
 expect(remove.getAttribute("aria-label")).toBe(lang==="en"?"Remove Alex Chen":"移除 Alex Chen");fire(remove,"click");await settle(5);
 expect([...panel.querySelectorAll(".hub-as-picked li strong")].map(text)).toEqual(["Support Team"]);
 // A group in the selection brings the AD groups' notes.
 expect(panel.querySelector("[data-ad-groups-note]")).toBeTruthy();
});
it.each(["en","zh-TW"] as const)("Applies to: two radio rows; the group is searched inside the first; Change sits at the row's edge (%s)",async lang=>{
 const {p,client}=await mount(lang),l=L[lang],panel=await drawer(p,l.manager);
 const radios=[...panel.querySelectorAll(".hub-as-radio")];expect(radios).toHaveLength(2);
 expect([...radios[0]!.querySelectorAll("small")].map(text)).toEqual([l.scopeHelp]);expect([...radios[1]!.querySelectorAll("small")].map(text)).toEqual([l.wholeHelp]);
 expect((radios[0]!.querySelector("input") as any).checked).toBe(true);expect((radios[1]!.querySelector("input") as any).disabled).toBe(false);
 await search(panel,"Al");await tick(panel,"Alex Chen");expect(foot(panel)).toBe(l.needScope);
 const scope=panel.querySelector(".hub-as-scope #hubRoleScope") as any;scope.value="Sa";fire(scope,"input");
 await vi.waitFor(()=>expect(panel.querySelector(".hub-as-scope .hub-group-hits button")).toBeTruthy());fire(panel.querySelector(".hub-as-scope .hub-group-hits button")!,"click");await settle(5);
 const chosen=panel.querySelector(".hub-as-scope")!;expect(text(chosen.querySelector("strong"))).toBe("Sales, North");expect(([...chosen.children].at(-1) as any).tagName).toBe("BUTTON");
 expect(foot(panel)).toBe(lang==="en"?"1 selected":"已選取 1 項");expect(button(panel,l.review).disabled).toBe(false);
 await click(panel,l.review);const proposed=client.rolePreview.mock.calls[0][0],added=proposed.assignments.at(-1);
 expect(added).toMatchObject({roleId:manager(),subject:{kind:"person",person:alex},scope:{kind:"group",group:sales,dn:salesDn},expiresAt:null,maxFleets:null});
 // The Review names the scope by its name; a new assignment lists only what was set (no "Ends: No end date → No end date").
 const review=panel.querySelector("[data-role-review]")!,change=review.querySelector(".hub-role-change")!;
 expect([...change.querySelectorAll(".hub-role-gone-scope")].map(text)).toEqual([`${l.applies.trim()} Sales, North`.replace("： ","：")]);expect(text(review)).not.toContain("CN=");
});
it("a delegated assigner sees Whole Hub disabled, with the reason in place of its help",async()=>{
 const {p}=await mount("en",{tweak:v=>{v.management=["roles.assign"];}}),panel=await drawer(p,"Manager");
 const whole=[...panel.querySelectorAll(".hub-as-radio")][1]!;expect((whole.querySelector("input") as any).disabled).toBe(true);expect(text(whole.querySelector("small"))).toBe(L.en.adminOnly);
});
it.each(["en","zh-TW"] as const)("a role with no team permissions shows Whole Hub as a fact, with its reason (%s)",async lang=>{
 const {p}=await mount(lang),l=L[lang],panel=await drawer(p,l.member);
 expect(panel.querySelector('input[type="radio"]')).toBeNull();expect(text(panel.querySelector(".hub-as-static small"))).toBe(l.noTeam);
});
it.each(["en","zh-TW"] as const)("no match says so without advice; a half at the cap says how many show (%s)",async lang=>{
 const many=Array.from({length:20},(_,n)=>({kind:"person",key:{realm:"corp",objectId:`66666666-6666-4666-8666-${String(n).padStart(12,"0")}`},name:`Person ${n}`,login:`p${n}`}));
 const {p}=await mount(lang,{client:{roleSearch:vi.fn(async(kind:string,q:string)=>({ok:true,candidates:q==="Pe"&&kind==="person"?many:[]}))}}),l=L[lang],panel=await drawer(p,l.member);
 await search(panel,"Zz",new RegExp(l.none));expect(text(panel.querySelector("#hubRoleSubjectNote"))).toBe(l.none);
 await search(panel,"Pe");expect(text(panel.querySelector("#hubRoleSubjectNote"))).toBe(lang==="en"?"Showing the first 20. Type more of the name to narrow the list.":"只顯示前 20 筆，請多輸入幾個字縮小範圍。");
});
it("a failed half says so and keeps the other half's hits; too many searches says so",async()=>{
 const {p}=await mount("en",{client:{roleSearch:vi.fn(async(kind:string,q:string)=>q==="Lim"?{ok:false,status:429,code:"backpressure"}:kind==="group"?{ok:false,status:503,code:"unavailable"}:{ok:true,candidates:found(q,people)})}}),panel=await drawer(p,"Member");
 await search(panel,"Al");expect(text(panel.querySelector("#hubRoleSubjectNote"))).toBe("AD groups could not be searched just now. Try again.");expect([...panel.querySelectorAll(".hub-as-hit strong")].map(text)).toEqual(["Alex Chen"]);
 expect(button(panel,"Search again")).toBeTruthy();
 await search(panel,"Lim",/Too many/);
});
it.each(["en","zh-TW"] as const)("opening an assignment changes that assignment only, and its Review lists only what changed (%s)",async lang=>{
 const {p,client}=await mount(lang),l=L[lang];await open(p,l.manager);fire([...p.root.querySelectorAll(".hub-mb-table tbody button.hub-mb-name")].find((b:any)=>text(b)==="Support Team")!,"click");await settle(10);
 const panel=p.root.querySelector(".hub-role-panel")!;expect(text(panel.querySelector(".dlg-title"))).toBe(l.edit);
 // The subject is fixed: no search, no paste box; the fold with the dates and the Fleet limit is open.
 expect(panel.querySelector("#hubRoleSubject")).toBeNull();expect(panel.querySelector(".hub-paste-open")).toBeNull();
 // The vision pass: with the subject fixed and nothing missing, the foot counts nothing ("1 selected" would be odd).
 expect(foot(panel)).toBe("");expect((panel.querySelector(".hub-as-more") as any).open).toBe(true);
 const ends=panel.querySelectorAll('input[type="datetime-local"]')[1] as any;ends.value="2027-03-31T18:00";fire(ends,"input");await settle(5);await click(panel,l.review);
 const proposed=client.rolePreview.mock.calls[0][0];expect(proposed.assignments).toHaveLength(1);expect(proposed.assignments[0]).toMatchObject({id:"a2",scope:{kind:"group",group:sales,dn:salesDn}});
 const facts=[...panel.querySelectorAll("[data-role-review] .hub-role-change .hub-role-gone-scope")].map(text);
 expect(facts).toHaveLength(1);expect(facts[0]).toMatch(lang==="en"?/^Ends: No end date → .*2027/:/^結束時間：無結束日期 → .*2027/);
 // The end to the minute, as the table shows it (no seconds).
 expect(facts[0]).not.toMatch(/\d:\d\d:\d\d/);
 expect(text(panel.querySelector("[data-role-review] h3"))).not.toContain("CN=");
 // The leader (#4881): a changed assignment says it changes; "giving" reads as a new grant.
 expect(text(panel.querySelector("[data-role-review] .hub-role-change h3"))).toBe(lang==="en"?"You are changing Manager for Support Team.":"你要變更 Support Team 的「主管」角色。");
});
it("the Fleet limit is a field with the role's default as its placeholder, only for a role that can connect a Fleet",async()=>{
 const {p,client}=await mount("en"),panel=await drawer(p,"Member");fire(panel.querySelector(".hub-as-more summary")!,"click");
 const limit=panel.querySelector(".hub-as-num") as any;expect(limit.getAttribute("placeholder")).toBe("1");expect(limit.getAttribute("aria-describedby")).toBe("hubRoleLimitNote");
 expect(text(panel.querySelector("#hubRoleLimitNote"))).toBe("Leave it empty to use the role's default (1).");
 limit.value="9";fire(limit,"input");await search(panel,"Al");await tick(panel,"Alex Chen");expect(foot(panel)).toBe("The Fleet limit must be a whole number from 0 to 8.");expect(button(panel,"Review").disabled).toBe(true);
 limit.value="3";fire(limit,"input");await settle(5);await click(panel,"Review");expect(client.rolePreview.mock.calls[0][0].assignments.at(-1).maxFleets).toBe(3);
 expect([...panel.querySelectorAll("[data-role-review] .hub-role-gone-scope")].map(text)).toEqual(["Applies to: Whole Hub","Fleet limit for these people: 3"]);
});
it("a role that cannot connect a Fleet has no Fleet limit field",async()=>{
 const {p}=await mount("en",{tweak:v=>{v.policy.roles.push({id:"viewers",name:"Viewers",kind:"custom",permissions:["ask_agents"],defaultMaxFleets:0});}});const panel=await drawer(p,"Viewers");expect(panel.querySelector(".hub-as-num")).toBeNull();
});
it("the end must come after the start",async()=>{
 const {p}=await mount("en"),panel=await drawer(p,"Member");await search(panel,"Al");await tick(panel,"Alex Chen");
 const [start,end]=[...panel.querySelectorAll('input[type="datetime-local"]')] as any[];start.value="2027-03-31T18:00";fire(start,"input");end.value="2027-03-01T18:00";fire(end,"input");await settle(5);
 expect(foot(panel)).toBe("The end must be after the start.");expect(button(panel,"Review").disabled).toBe(true);
});
it("a name the proposal shares with an existing group carries its path in the Review",async()=>{
 const other={realm:"corp",objectId:"77777777-7777-4777-8777-777777777777"},emeaDn="CN=Sales\\, North,OU=EMEA,DC=corp,DC=example";
 const {p}=await mount("en",{client:{roleSearch:vi.fn(async(kind:string,q:string)=>({ok:true,candidates:kind==="person"?found(q,people):[{kind:"group",key:other,name:"Sales, North",dn:emeaDn}]}))}}),panel=await drawer(p,"Manager");
 await search(panel,"Al");await tick(panel,"Alex Chen");const scope=panel.querySelector("#hubRoleScope") as any;scope.value="Sa";fire(scope,"input");
 await vi.waitFor(()=>expect(panel.querySelector(".hub-as-scope .hub-group-hits button")).toBeTruthy());fire(panel.querySelector(".hub-as-scope .hub-group-hits button")!,"click");await settle(5);await click(panel,"Review");
 const fact=panel.querySelector("[data-role-review] .hub-role-change .hub-role-gone-scope")!;expect(text(fact)).toBe("Applies to: Sales, NorthOU=EMEA,DC=corp,DC=example".replace("NorthOU","North OU"));
});
// Prism (#4881): the server skips the comparison for people it could not check (review.ts), so the line speaks only for the
// people it could check, never as a guarantee for everyone.
it.each(["en","zh-TW"] as const)("Review: \"Of the people who could be checked, no one loses anything they can do now.\" above a fold of people who could not be checked (%s)",async lang=>{
 const {p}=await mount(lang,{client:{rolePreview:vi.fn(async()=>({ok:true,previewDigest:"d",impact:{losingActions:[],suspendedOnSave:[],held:[{personId:"corp/x",name:"Kim Park"}]}}))}}),l=L[lang],panel=await drawer(p,l.member);
 await search(panel,"Al");await tick(panel,"Alex Chen");await click(panel,l.review);
 const happens=[...panel.querySelectorAll("[data-role-review] > section")].at(-1)!;
 expect(text(happens.querySelector("[data-nobody-checked]"))).toBe(lang==="en"?"Of the people who could be checked, no one loses anything they can do now.":"可以確認的人都不會失去目前能做的事。");
 expect(text(happens)).not.toMatch(/Nobody else|Nobody loses|No one loses|其他人都不會|沒有人會失去/);
 const kids=[...happens.children] as any[],at=kids.findIndex(k=>k.hasAttribute("data-nobody-checked"));expect(kids[at+1].tagName).toBe("DETAILS");
});
it("a known loss keeps its own lines and no \"Of the people who could be checked\" line",async()=>{
 const {p}=await mount("en",{client:{rolePreview:vi.fn(async()=>({ok:true,previewDigest:"d",impact:{losingActions:[{personId:"corp/y",name:"Lee",capabilities:["ask_agents"]}],suspendedOnSave:[],held:[{personId:"corp/x",name:"Kim Park"}]}}))}}),panel=await drawer(p,"Member");
 await search(panel,"Al");await tick(panel,"Alex Chen");await click(panel,"Review");expect(panel.querySelector("[data-nobody-checked]")).toBeNull();
});
it.each(["en","zh-TW"] as const)("a removal-only check confirms with what it does, in red (%s)",async lang=>{
 const {p,client}=await mount(lang,{tweak:v=>{v.personLabels.push({id:`${alex.realm}/${alex.objectId}`,name:"Alex Chen"});v.policy.assignments.push({id:"a1",roleId:manager(),subject:{kind:"person",person:alex},scope:{kind:"hub"},maxFleets:null,startsAt:0,expiresAt:null,assignedBy:actor,assignedAt:1});}}),l=L[lang];
 await open(p,l.manager);const box=[...p.root.querySelectorAll(".hub-mb-table tbody input[type=checkbox]")][0] as any;box.checked=true;fire(box,"change");await settle(10);
 fire(p.root.querySelector(".hub-role-members-bar .btn.danger")!,"click");await settle(15);
 const confirm=[...p.root.querySelectorAll(".hub-role-page-review .hub-role-actions .btn")].at(-1) as any;
 expect(text(confirm)).toBe(lang==="en"?"Remove from this role":"從這個角色移除");expect(confirm.classList.contains("danger")).toBe(true);
 // The leader (#4881): with every role counted, nobody loses anything they can do now; the line says that, never "Nobody loses
 // access" beside "You are removing Manager".
 expect(text(p.root.querySelector(".hub-role-page-review [data-no-loss]"))).toBe(lang==="en"?"No one loses anything they can do now.":"沒有人會失去目前能做的事。");
 expect(text(p.root.querySelector(".hub-role-page-review"))).not.toMatch(/Nobody loses access|沒有人會失去權限/);
 fire(confirm,"click");await settle(15);expect(client.roleApply).toHaveBeenCalledTimes(1);
});
it("from a person's roles a removal says Remove; any other page check keeps Save changes",async()=>{
 const {p}=await mount("en",{client:{roleRootPreview:vi.fn(async()=>({ok:true,previewDigest:"r",impact:{}}))},tweak:v=>{v.personLabels.push({id:`${alex.realm}/${alex.objectId}`,name:"Alex Chen"});v.policy.assignments.push({id:"a1",roleId:manager(),subject:{kind:"person",person:alex},scope:{kind:"hub"},maxFleets:null,startsAt:0,expiresAt:null,assignedBy:actor,assignedAt:1});}});
 await click(p.root,"People");await click(p.root,"Alex Chen");await click(p.root,"Remove");
 let confirm=[...p.root.querySelectorAll(".hub-role-actions .btn")].at(-1) as any;expect(text(confirm)).toBe("Remove");expect(confirm.classList.contains("danger")).toBe(true);
 await click(p.root,"Back");await click(p.root,"‹ People");await click(p.root,"Roles");await click(p.root,"Apply new defaults for myself");
 confirm=[...p.root.querySelectorAll(".hub-role-actions .btn")].at(-1) as any;expect(text(confirm)).toBe("Save changes");expect(confirm.classList.contains("btn-primary")).toBe(true);
});
it("a path may break after each comma, in the table and the Review (Lumen #4877)",async()=>{
 const emea={realm:"corp",objectId:"88888888-8888-4888-8888-888888888888"};
 const {p}=await mount("en",{tweak:v=>{v.policy.assignments.push({id:"a5",roleId:manager(),subject:{kind:"group",group:team,dn:teamDn},scope:{kind:"group",group:emea,dn:"CN=Sales\\, North,OU=EMEA,DC=corp,DC=example"},maxFleets:null,startsAt:0,expiresAt:null,assignedBy:actor,assignedAt:1});}});
 await open(p,"Manager");const path=p.root.querySelector(".hub-mb-table .hub-mb-path")!;
 expect(path.innerHTML.replace(/\s+/g,"")).toBe("OU=Groups,<wbr>DC=corp,<wbr>DC=example");expect(text(path)).toBe("OU=Groups,DC=corp,DC=example");
});
it("pathText keeps an escaped comma inside its part",async()=>{
 const forms=await import("/ui/js/hub-role-forms.js");const parts=forms.pathText("OU=Sales\\, EMEA,DC=corp").filter((x:any)=>typeof x==="string");expect(parts).toEqual(["OU=Sales\\, EMEA,","DC=corp"]);
});
it("the drawer's CSS: the foot's line on its own row on a phone, drawn boxes and radios, the limit field's width",()=>{
 const css=readFileSync("src/ui/shared/hub-roles.css","utf8");
 expect(css).toContain(".hub-mb-hit input[type=checkbox],.hub-as-hit input[type=checkbox],.hub-as-radio input[type=radio] { appearance:none;");
 expect(css).toContain(".hub-role-panel .field .hub-as-num { width:7em; min-height:var(--tap); }");
 expect(css).toContain(".hub-as-scope > .btn { flex:none; margin-inline-start:auto; }");
 const phone=css.slice(css.lastIndexOf("@media (max-width: 899px), (pointer: coarse) and (max-height: 500px) and (max-width: 1023px)"));
 expect(phone).toContain(".hub-as .dlg-actions > .hub-as-summary { flex:1 0 100%;");
 expect(css).toContain(".hub-roles > .hub-role-page-review { margin-top:var(--s-4); }");
 expect(css).toContain(".hub-as .dlg-actions { align-items:center; border-top:1px solid var(--border); }");
 expect(css).toContain(".hub-as-hit > input[type=checkbox], .hub-as-radio > input[type=radio] { font:inherit; line-height:inherit; margin-top:3px; margin-top:max(0px, calc((1lh - 18px) / 2)); }");
 expect(css).toContain(".hub-as-static > strong { font-weight:normal; }");
});
const click=async(root:any,label:string)=>{const el=button(root,label);expect(el,`button ${label}`).toBeTruthy();fire(el,"click");await settle(15);};
it.each(["en","zh-TW"] as const)("an edited assignment moved between two same-named groups shows both paths in its Review (Prism #4881) (%s)",async lang=>{
 const emea={realm:"corp",objectId:"99999999-9999-4999-8999-999999999999"},emeaDn="CN=Sales\\, North,OU=EMEA,DC=corp,DC=example";
 const {p,client}=await mount(lang,{client:{roleSearch:vi.fn(async(kind:string)=>({ok:true,candidates:kind==="group"?[{kind:"group",key:emea,name:"Sales, North",dn:emeaDn}]:[]}))}}),l=L[lang];
 await open(p,l.manager);fire([...p.root.querySelectorAll(".hub-mb-table tbody button.hub-mb-name")].find((b:any)=>text(b)==="Support Team")!,"click");await settle(10);
 const panel=p.root.querySelector(".hub-role-panel")!;await click(panel,lang==="en"?"Change":"更換");const scope=panel.querySelector("#hubRoleScope") as any;scope.value="Sa";fire(scope,"input");
 await vi.waitFor(()=>expect(panel.querySelector(".hub-as-scope .hub-group-hits button")).toBeTruthy());fire(panel.querySelector(".hub-as-scope .hub-group-hits button")!,"click");await settle(5);await click(panel,l.review);
 expect(client.rolePreview.mock.calls[0][0].assignments[0]).toMatchObject({id:"a2",scope:{kind:"group",group:emea,dn:emeaDn}});
 const facts=[...panel.querySelectorAll("[data-role-review] .hub-role-change .hub-role-gone-scope")].map(text);
 expect(facts).toEqual([`${l.applies.trim()} Sales, North OU=Groups,DC=corp,DC=example → Sales, North OU=EMEA,DC=corp,DC=example`.replace("： ","：")]);
});
it("changing only the Fleet limit keeps the stored start and end, to the millisecond, and the Review lists only the limit (Prism #4881)",async()=>{
 const start=Date.UTC(2026,10,2,3,4,5,678),end=Date.UTC(2027,0,15,9,0,30,250);
 const {p,client}=await mount("en",{tweak:v=>{Object.assign(v.policy.assignments[0],{startsAt:start,expiresAt:end});}});
 await open(p,"Manager");fire([...p.root.querySelectorAll(".hub-mb-table tbody button.hub-mb-name")].find((b:any)=>text(b)==="Support Team")!,"click");await settle(10);
 const panel=p.root.querySelector(".hub-role-panel")!,limit=panel.querySelector(".hub-as-num") as any;limit.value="4";fire(limit,"input");await settle(5);await click(panel,"Review");
 expect(client.rolePreview.mock.calls[0][0].assignments[0]).toMatchObject({id:"a2",startsAt:start,expiresAt:end,maxFleets:4});
 expect([...panel.querySelectorAll("[data-role-review] .hub-role-change .hub-role-gone-scope")].map(text)).toEqual(["Fleet limit for these people: – → 4"]);
});
it("a date field the admin changes is read from the field",async()=>{
 const end=Date.UTC(2027,0,15,9,0,30,250);
 const {p,client}=await mount("en",{tweak:v=>{v.policy.assignments[0].expiresAt=end;}});
 await open(p,"Manager");fire([...p.root.querySelectorAll(".hub-mb-table tbody button.hub-mb-name")].find((b:any)=>text(b)==="Support Team")!,"click");await settle(10);
 const panel=p.root.querySelector(".hub-role-panel")!,ends=panel.querySelectorAll('input[type="datetime-local"]')[1] as any;ends.value="2027-02-01T10:00";fire(ends,"input");await settle(5);await click(panel,"Review");
 expect(client.rolePreview.mock.calls[0][0].assignments[0].expiresAt).toBe(new Date("2027-02-01T10:00").getTime());
});
