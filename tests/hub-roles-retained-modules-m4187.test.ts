// Prism (#4863): Permissions' summary loads hub-role-view.js and hub-roles-strings.js on the release, so a tab opened before an
// update can hold those two modules from the release while the lazily loaded Roles page comes from the new one. The new page
// must import only what those modules exported on the release (2.3.5-alpha). This mounts the page with hub-role-view.js cut
// down to the release's exports and the release's strings module.
import {afterEach,expect,it,vi} from "vitest";
import {page,h,settle,type AppPage} from "./helpers/app-harness.js";
import {fire} from "./helpers/mini-dom.js";
import {builtinRoles,ROLE_PERMISSIONS,MANAGEMENT_PERMISSIONS} from "../src/hub/roles/model.js";
/** hub-role-view.js's exports on release/2.3.5-alpha (git show origin/release/2.3.5-alpha:src/ui/hub-role-view.js). */
const RELEASE_ROLE_VIEW_EXPORTS=vi.hoisted(()=>["personKey","management","permissionGroups","roleName","personName","roleDescription","subjectId","subjectName","scopeName","assignedSubjects","assignmentCount","roleError","changeLines","reviewImpact","roleAuditActions","auditAction","auditResult","auditActor","auditSentence","valueLines","auditCsv"]);
const actor={realm:"corp",objectId:"00000000-0000-4000-8000-000000000000"};
const pages:AppPage[]=[];
afterEach(async()=>{for(const p of pages.splice(0)){await p.unmount();p.restore();}vi.restoreAllMocks();});
// The whole file runs against hub-role-view.js cut down to the release's exports; a name the page needs and the release
// module lacks throws on use, as the browser's module linker would refuse it.
vi.mock("../src/ui/hub-role-view.js",async(importOriginal)=>{const real:any=await importOriginal();const kept:any={};
 for(const k of RELEASE_ROLE_VIEW_EXPORTS)kept[k]=real[k];
 return new Proxy(kept,{get(t,k){if(typeof k==="string"&&!(k in t)&&k!=="then"&&!k.startsWith("__"))throw new SyntaxError(`hub-role-view.js (release) has no export ${k}`);return t[k];}});});
const text=(el:any)=>el.textContent.replace(/\s+/g," ").trim();
async function mountWith(lang:string){
 const p=page({url:"http://127.0.0.1/ui/hub/admin?view=roles",storage:{agend_lang:lang}});pages.push(p);
 const words:any=await import("/assets/app-i18n.js");words.setLang(lang,{store:false});
 const ui:any=await import("/ui/js/hub-roles.js");
 const view={policy:{realm:"corp",generation:"g1",revision:1,rolesActive:true,state:"enabled",everEnabled:true,roles:builtinRoles(),assignments:[],denies:[]},permissions:ROLE_PERMISSIONS,root:actor,actor,management:MANAGEMENT_PERMISSIONS,personLabels:[],rootSelfUsed:false};
 const client={roleAuditFiltersV1:true,roles:vi.fn(async()=>({ok:true,view})),roleAudit:vi.fn(async()=>({ok:true,rows:[],nextCursor:null})),roleSearch:vi.fn(async()=>({ok:true,candidates:[]})),roleNotices:vi.fn(async()=>({ok:true,notices:[]})),rolePreview:vi.fn(),roleApply:vi.fn(),onSignedOut:()=>()=>{}};
 const errors:unknown[]=[];vi.spyOn(console,"error").mockImplementation((...a:unknown[])=>{errors.push(a);});
 try{await p.mount(h(ui.HubRoles,{client}));await settle(15);fire(p.document.querySelector('[data-hub-roles-css="1"]')!,"load");await settle(15);}catch(e){errors.push(e);}
 return {p,errors};
}
it.each(["en","zh-TW"])("the new Roles page works with hub-role-view.js as the release exported it (%s)",async lang=>{
 const {p,errors}=await mountWith(lang);
 expect(errors).toEqual([]);
 expect(p.root.querySelectorAll(".hub-rm-table thead .hub-rm-name")).toHaveLength(3);
 const admin=[...p.root.querySelectorAll(".hub-rm-narrow > li")].at(-1)!;expect(text(admin)).toContain(lang==="en"?"11 of 11 permissions":"11／11 項權限");
 fire([...p.root.querySelectorAll(".hub-rm-table thead .hub-rm-role")].at(-1)!,"click");await settle(10);
 const tab=[...p.root.querySelectorAll('button[role="tab"]')].find((b:any)=>/11/.test(text(b)))!;fire(tab,"click");await settle(10);
 expect(p.root.querySelectorAll(".hub-role-permission-mark")).toHaveLength(11);
});
it("control: every name the page imports from hub-role-view.js was exported on the release",async()=>{
 const {readFileSync}=await import("node:fs");
 const src=readFileSync(new URL("../src/ui/hub-roles.js",import.meta.url),"utf8");
 const m=/import\s*\{([^}]*)\}\s*from\s*"\.\/hub-role-view\.js"/.exec(src)!;expect(m).toBeTruthy();
 const names=m[1]!.split(",").map(x=>x.trim()).filter(Boolean);expect(names.length).toBeGreaterThan(5);
 expect(names.filter(n=>!RELEASE_ROLE_VIEW_EXPORTS.includes(n))).toEqual([]);
});
it("the Administrator line lives in the page's own namespace, not in the strings module the summary shares",async()=>{
 const {readFileSync}=await import("node:fs");
 expect(readFileSync(new URL("../src/ui/hub-roles.js",import.meta.url),"utf8")).toContain('adminFixed:"Built-in Hub administration permissions, including creating rooms."');
 expect(readFileSync(new URL("../src/ui/hub-roles-strings.js",import.meta.url),"utf8")).not.toContain("including creating rooms");
});
