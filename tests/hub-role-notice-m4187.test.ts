// M-4187 R6 (the M-3883 design §6–7): the first administrator's notice heads the page as a bordered note with a heading,
// one sentence and the same button, on the three top tabs; the lead sentence is gone. Also the #4886 carries: a role's name
// stays whole in People, one fixed gap between a person's scope rows, and zh "No limits yet" without a closing bracket.
import {readFileSync} from "node:fs";
import {afterEach,beforeAll,expect,it,vi} from "vitest";
import {page,h,settle,type AppPage} from "./helpers/app-harness.js";
import {fire} from "./helpers/mini-dom.js";
import {builtinRoles,ROLE_PERMISSIONS,MANAGEMENT_PERMISSIONS} from "../src/hub/roles/model.js";
const actor={realm:"corp",objectId:"00000000-0000-4000-8000-000000000000"},alex={realm:"corp",objectId:"11111111-1111-4111-8111-111111111111"};
let ui:any,words:any;const pages:AppPage[]=[];
beforeAll(async()=>{const p=page();ui=await import("/ui/js/hub-roles.js");words=await import("/assets/app-i18n.js");p.restore();});
afterEach(async()=>{for(const p of pages.splice(0)){await p.unmount();p.restore();}vi.restoreAllMocks();});
const kind=(k:string)=>builtinRoles().find(r=>r.kind===k)!.id;
function view(){
 return {policy:{realm:"corp",generation:"g1",revision:1,rolesActive:true,state:"enabled",everEnabled:true,roles:builtinRoles(),denies:[],
  assignments:[{id:"a1",roleId:kind("member"),subject:{kind:"person",person:alex},scope:{kind:"hub"},maxFleets:null,startsAt:0,expiresAt:null,assignedBy:actor,assignedAt:1}]},
  permissions:ROLE_PERMISSIONS,root:actor,actor,management:MANAGEMENT_PERMISSIONS,personLabels:[{id:`${actor.realm}/${actor.objectId}`,name:"Avery Chen"},{id:`${alex.realm}/${alex.objectId}`,name:"Alex Chen"}],rootSelfUsed:false};
}
async function mount(lang:string,tweak?:(v:any)=>void){
 const p=page({url:"http://127.0.0.1/ui/hub/admin?view=roles",storage:{agend_lang:lang}});pages.push(p);words.setLang(lang,{store:false});
 const client={roleAuditFiltersV1:true,roles:vi.fn(async()=>{const v=view();tweak?.(v);return {ok:true,view:v};}),roleAudit:vi.fn(async()=>({ok:true,rows:[],nextCursor:null})),roleNotices:vi.fn(async()=>({ok:true,notices:[]})),
  roleSearch:vi.fn(async()=>({ok:true,candidates:[]})),rolePreview:vi.fn(async()=>({ok:true,previewDigest:"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",impact:{losingActions:[],suspendedOnSave:[],held:[]}})),roleApply:vi.fn(async()=>({ok:true})),
  roleRootPreview:vi.fn(async()=>({ok:true,previewDigest:"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",policy:view().policy,impact:{losingActions:[],suspendedOnSave:[],held:[]}})),roleRootApply:vi.fn(async()=>({ok:true})),onSignedOut:()=>()=>{}};
 await p.mount(h(ui.HubRoles,{client}));await settle(15);fire(p.document.querySelector('[data-hub-roles-css="1"]')!,"load");await settle(15);return {p,client};
}
const text=(el:any)=>el.textContent.replace(/\s+/g," ").trim();
const button=(root:any,label:string)=>[...root.querySelectorAll("button")].find((b:any)=>text(b)===label) as any;
const tab=async(p:AppPage,label:string)=>{fire([...p.root.querySelectorAll('.hub-role-top [role="tab"]')].find((b:any)=>text(b)===label)!,"click");await settle(10);};
const notice=(p:AppPage)=>p.root.querySelector(".hub-roles > .hub-role-root-notice") as any;
const W={en:{title:"Give yourself chat, sharing and Fleets",
  text:"Running this Hub as its first administrator doesn't give you chat, agent sharing or Fleets of your own. The button adds all three, up to 8 Fleets, and shows what changes before anything is saved.",
  button:"Apply new defaults for myself",roles:"Roles",people:"People",audit:"Audit log",lead:"Choose what people may do in this Hub."},
 "zh-TW":{title:"為自己開啟聊天、分享和 Fleet",
  text:"以第一位管理員身分管理這個 Hub，不包含自己聊天、分享 Agent 和連接 Fleet。按下按鈕即可一次取得（最多 8 台 Fleet），儲存前會先顯示有什麼改變。",
  button:"為自己套用新的預設",roles:"角色",people:"人員",audit:"稽核紀錄",lead:"設定成員可以在這個 Hub 做什麼。"}} as const;

it.each(["en","zh-TW"] as const)("the first administrator's notice heads the page: a heading, one sentence, the button; no lead sentence (%s)",async lang=>{
 const {p}=await mount(lang),w=W[lang],box=notice(p);
 expect(box,"notice").toBeTruthy();
 // First thing on the page, above the tabs. (text() reads a no-break space as a space; the source pin below holds them.)
 expect(p.root.querySelector(".hub-roles")!.firstElementChild).toBe(box);
 const kids=[...p.root.querySelector(".hub-roles")!.children];expect(kids.indexOf(p.root.querySelector(".hub-roles > .hub-role-top")!)).toBeGreaterThan(0);
 expect(text(box.querySelector("h2"))).toBe(w.title);expect(box.getAttribute("aria-labelledby")).toBe(box.querySelector("h2").id);
 expect([...box.querySelectorAll("p")].map(text)).toEqual([w.text]);
 expect([...box.querySelectorAll("button")].map(text)).toEqual([w.button]);
 expect(box.classList.contains("s-info")).toBe(false);
 expect(p.root.querySelector(".hub-roles .hub-page-lead")).toBeNull();expect(text(p.root)).not.toContain(w.lead);
});

it("it shows on all three top tabs, so switching tabs never moves the tab strip",async()=>{
 const {p}=await mount("en"),w=W.en;
 for(const label of [w.people,w.audit,w.roles]){await tab(p,label);expect(notice(p),label).toBeTruthy();expect(p.root.querySelector(".hub-roles")!.firstElementChild).toBe(notice(p));}
});

it("it hides on a role's page, a person's page, the wizard and the review, and comes back after",async()=>{
 const {p,client}=await mount("en"),w=W.en;
 fire([...p.root.querySelectorAll(".hub-rm-table thead .hub-rm-name")].find((b:any)=>text(b)==="Member")!.closest("button")!,"click");await settle(10);
 expect(notice(p),"role page").toBeNull();fire(button(p.root,"‹ Roles"),"click");await settle(10);expect(notice(p)).toBeTruthy();
 await tab(p,w.people);fire([...p.root.querySelectorAll(".hub-pp-table tbody button.hub-role-row-open")].find((b:any)=>text(b)==="Alex Chen")!,"click");await settle(10);
 expect(notice(p),"person page").toBeNull();fire(button(p.root,"‹ People"),"click");await settle(10);expect(notice(p)).toBeTruthy();
 await tab(p,w.roles);fire(button(p.root,"Create new role"),"click");await settle(10);expect(notice(p),"wizard").toBeNull();
 fire(button(p.root,"Cancel"),"click");await settle(10);expect(notice(p)).toBeTruthy();
 fire(button(notice(p),w.button),"click");await settle(15);expect(client.roleRootPreview).toHaveBeenCalledTimes(1);
 expect(p.root.querySelector("[data-role-review]"),"review").toBeTruthy();expect(notice(p),"review").toBeNull();
 fire(button(p.root,"Back"),"click");await settle(10);expect(notice(p)).toBeTruthy();
});

it("it is gone once used",async()=>{
 const {p}=await mount("en",v=>{v.rootSelfUsed=true;});expect(notice(p)).toBeNull();expect(p.root.querySelector(".hub-role-top")).toBeTruthy();
});
it("it never shows to anyone but the first administrator",async()=>{
 const {p}=await mount("en",v=>{v.actor=alex;});expect(notice(p)).toBeNull();expect(p.root.querySelector(".hub-role-top")).toBeTruthy();
});

it("the limit never parts at a line end: no-break spaces bind 'up to 8 Fleets' and 「最多 8 台 Fleet」",()=>{
 const src=readFileSync("src/ui/hub-roles.js","utf8");expect(src).toContain("up\u00a0to\u00a08\u00a0Fleets");expect(src).toContain("（最多\u00a08\u00a0台\u00a0Fleet）");
});
// Prism and Lumen (#4892): with group permissions switched off, self-use stays denied, so the notice stays but its button is
// off, and a second line says why; the check is never asked for.
const PAUSED={en:"Group permissions are switched off. Switch them back on to apply these.","zh-TW":"群組權限目前已關閉。重新開啟後才能套用。"} as const;
// M-4202 (Lumen #4892, leader copy): switched off, the paragraph keeps its first sentence only; the button's promise goes.
const OFF_TEXT={en:"Running this Hub as its first administrator doesn't give you chat, agent sharing or Fleets of your own.",
 "zh-TW":"以第一位管理員身分管理這個 Hub，不包含自己聊天、分享 Agent 和連接 Fleet。"} as const;
const GETS={en:"You get: Chat with agents · Share agents · Connect Fleets (up to 8)","zh-TW":"你會取得：和 Agent 聊天 · 分享 Agent · 連接 Fleet（最多 8 台）"} as const;
it.each(["en","zh-TW"] as const)("switched off: the notice says why, and its button is off (%s)",async lang=>{
 const {p,client}=await mount(lang,v=>{v.policy.state="suspended";}),w=W[lang],box=notice(p);
 expect([...box.querySelectorAll("p")].map(text)).toEqual([OFF_TEXT[lang],PAUSED[lang]]);
 const btn=button(box,w.button);expect(btn.disabled).toBe(true);expect(btn.hasAttribute("disabled")).toBe(true);expect(btn.getAttribute("aria-describedby")).toBe(box.querySelector("[data-root-off]").id);
 fire(btn,"click");await settle(15);expect(client.roleRootPreview).not.toHaveBeenCalled();expect(p.root.querySelector("[data-role-review]")).toBeNull();
});
it("not switched off: no paused line in the notice, the button on, no paused banner in its review",async()=>{
 const {p}=await mount("en"),box=notice(p);expect(box.querySelector("[data-root-off]")).toBeNull();expect(button(box,W.en.button).getAttribute("aria-describedby")).toBeNull();
 fire(button(box,W.en.button),"click");await settle(15);expect(p.root.querySelector("[data-role-review]")).toBeTruthy();expect(p.root.querySelector("[data-self-paused]")).toBeNull();
});
it.each(["en","zh-TW"] as const)("M-4202: the first administrator's review names what the defaults give, under its line (%s)",async lang=>{
 const {p}=await mount(lang),w=W[lang];fire(button(notice(p),w.button),"click");await settle(15);
 const change=p.root.querySelector(".hub-role-root-review [data-role-review] .hub-role-change") as any;
 expect(text(change.querySelector("h3"))).toBe(w.button);expect(text(change.querySelector("[data-root-gets]"))).toBe(GETS[lang]);
});
// Prism (#4931): the defaults lift no explicit deny of the first administrator's, so the line names only what they really get.
it.each(["en","zh-TW"] as const)("M-4202: an explicit deny of the first administrator's leaves that permission out of the line (%s)",async lang=>{
 const {p}=await mount(lang,v=>{v.policy.denies=[{person:v.root,deny:["pair_fleet"]}];}),w=W[lang];
 fire(button(notice(p),w.button),"click");await settle(15);
 expect(text(p.root.querySelector("[data-root-gets]"))).toBe(lang==="en"?"You get: Chat with agents · Share agents":"你會取得：和 Agent 聊天 · 分享 Agent");
});
it("M-4202: with all three denied there is nothing to name, so no line",async()=>{
 const {p}=await mount("en",v=>{v.policy.denies=[{person:v.root,deny:["ask_agents","publish_agents","pair_fleet"]}];});
 fire(button(notice(p),W.en.button),"click");await settle(15);
 expect(p.root.querySelector("[data-role-review]")).toBeTruthy();expect(p.root.querySelector("[data-root-gets]")).toBeNull();
});
it("M-4202: another person's deny changes nothing in the line",async()=>{
 const {p}=await mount("en",v=>{v.policy.denies=[{person:alex,deny:["pair_fleet"]}];});
 fire(button(notice(p),W.en.button),"click");await settle(15);
 expect(text(p.root.querySelector("[data-root-gets]"))).toBe(GETS.en);
});
it("M-4202: 'up to 8' and 「最多 8 台」 in the review's line never part at a line end",()=>{
 const src=readFileSync("src/ui/hub-role-forms.js","utf8");expect(src).toContain("(up\u00a0to\u00a08)");expect(src).toContain("（最多\u00a08\u00a0台）");
});
it("Prism (#4892): opening the review from the notice moves focus to its heading; Back returns it to the notice's button",async()=>{
 const {p}=await mount("en");await tab(p,W.en.audit);fire(button(notice(p),W.en.button),"click");await settle(15);
 const head=p.root.querySelector(".hub-role-root-review h2") as any;expect(head,"review heading").toBeTruthy();expect(p.document.activeElement).toBe(head);
 fire(button(p.root,"Back"),"click");await settle(15);expect(p.document.activeElement).toBe(notice(p).querySelector(".btn"));
});
it.each(["en","zh-TW"] as const)("People: each role's name is its own box, so a two-word name stays whole; the words read as before (%s)",async lang=>{
 const {p}=await mount(lang,v=>{v.policy.assignments.push({id:"a2",roleId:kind("admin"),subject:{kind:"person",person:alex},scope:{kind:"hub"},maxFleets:null,startsAt:0,expiresAt:null,assignedBy:actor,assignedAt:1});});
 await tab(p,W[lang].people);
 const tr=[...p.root.querySelectorAll(".hub-pp-table tbody tr")].find((x:any)=>text(x).includes("Alex Chen")) as any,roles=tr.querySelector(".hub-pp-roles");
 const names=[...roles.querySelectorAll(".hub-pp-role")].map(text);
 expect(names).toEqual(lang==="en"?["Member","Administrator"]:["成員","管理員"]);
 expect(text(roles)).toBe(lang==="en"?"Member, Administrator":"成員、管理員");
 // The separator sits between the boxes, outside them.
 expect([...roles.childNodes].filter((n:any)=>n.nodeType===3).map((n:any)=>n.textContent)).toEqual([lang==="en"?", ":"、"]);
});

const css=readFileSync("src/ui/shared/hub-roles.css","utf8").replace(/\/\*[\s\S]*?\*\//g,"");
const owner=readFileSync("src/ui/shared/hub-owner.css","utf8");
const PHONE="@media (max-width: 899px), (pointer: coarse) and (max-height: 500px) and (max-width: 1023px) {";
it("CSS: the bordered notice, under its words on a phone; whole role names; one fixed gap between scope rows",()=>{
 expect(css).toContain(".hub-role-root-notice { position:relative; display:flex; align-items:center; gap:var(--s-4); margin:0 0 var(--s-4); padding:var(--s-3) var(--s-4); padding-inline-start:calc(var(--s-4) + 2px); border:1px solid var(--border-strong); border-radius:var(--r-md); background:var(--surface); }");
 expect(css).toContain(".hub-role-root-notice::before { content:\"\"; position:absolute; inset-inline-start:0; top:var(--s-2); bottom:var(--s-2); width:3px; background:var(--warn); pointer-events:none; }");
 expect(css).not.toMatch(/\.hub-role-root-notice[^{]*\{[^}]*border-(left|inline-start)\s*:/);
 expect(css).toContain(".hub-role-root-notice p { margin:var(--s-1) 0 0; color:var(--text-2); font-size:var(--fs-sm); text-wrap:pretty; }");
 expect(css).toContain(".hub-role-root-notice h2 { margin:0; font-size:var(--fs-md); line-height:var(--lh-md); font-weight:var(--fw-semibold); }");
 expect(css).toContain(".hub-role-root-notice > .btn { flex:none; width:auto; }");
 const phone=css.slice(css.lastIndexOf(PHONE));
 expect(css).toContain(".hub-role-root-notice > .btn:disabled { color:var(--text-3); border-color:var(--border-strong); }");
 expect(phone).toContain(" .hub-role-root-notice { flex-direction:column; align-items:stretch; gap:var(--s-3); }");
 expect(phone).toContain(" .hub-role-root-notice > .btn { width:100%; }");
 // The admin column's old rules for the notice (a paragraph beside the button, its own padding) are gone with them.
 expect(owner).not.toContain("hub-role-root-notice");
 expect(css).toContain(".hub-pp-role { display:inline-block; max-width:100%; overflow-wrap:anywhere; }");
 expect(css).toContain(".hub-pp-table tbody tr.is-more > td { padding-top:var(--s-3); }");
 expect(phone).toContain(" .hub-pp-table tbody tr.is-more { padding-top:var(--s-3); }");
 expect(css).not.toMatch(/tr\.is-more[^{]*\{ padding-top:var\(--s-2\)/);
});

it("zh: the chat ability's 'No limits yet' link ends on a word, not a full-width bracket, in both Permissions modules",()=>{
 for(const file of ["src/ui/hub-permissions-summary.js","src/ui/hub-person-permissions.js"]){
  const src=readFileSync(file,"utf8");
  expect(src,file).toContain('legacyChat: "目前沒有限制：所有可以登入的人，但仍要 Agent 擁有者允許"');expect(src,file).not.toContain("擁有者允許）");
 }
});
