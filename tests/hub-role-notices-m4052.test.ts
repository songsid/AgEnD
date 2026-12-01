// M-4052 (Sentinel's M-4048 #3): role notices are an administrator's read. A member's Notices page shows no role section
// (and makes no read that would be refused); an administrator whose read really fails retries inside that section.
import {afterEach,beforeAll,expect,it,vi} from "vitest";
import {page,h,settle,type AppPage} from "./helpers/app-harness.js";
import {fire} from "./helpers/mini-dom.js";
let ui:any,words:any;const pages:AppPage[]=[];
beforeAll(async()=>{const p=page();ui=await import("/ui/js/hub-role-notices.js");words=await import("/assets/app-i18n.js");p.restore();});
afterEach(async()=>{for(const p of pages.splice(0)){await p.unmount();p.restore();}vi.restoreAllMocks();});
const client=(over:any={})=>({roleSettingsV1:true,roleNotices:vi.fn(async()=>({ok:true,notices:[]})),acknowledgeRoleNotice:vi.fn(async()=>({ok:true})),...over});
const session=(admin:boolean)=>({admin,features:["role-settings-v1"]});

it("only an administrator is offered the role notices; a member, or a session without the feature, is not",()=>{
 expect(ui.roleNoticesOffered(session(true),client())).toBe(true);
 expect(ui.roleNoticesOffered(session(false),client())).toBe(false);
 expect(ui.roleNoticesOffered({features:["role-settings-v1"]},client())).toBe(false);
 expect(ui.roleNoticesOffered({admin:true,features:[]},client())).toBe(false);
 expect(ui.roleNoticesOffered(session(true),client({roleSettingsV1:false}))).toBe(false);
});

it.each(["en","zh-TW"])("an administrator's failed read retries inside the role section, and the retry reads again (%s)",async lang=>{
 const p=page({storage:{agend_lang:lang}});pages.push(p);words.setLang(lang,{store:false});
 const c=client({roleNotices:vi.fn().mockResolvedValueOnce({ok:false,status:500}).mockResolvedValue({ok:true,notices:[]})});
 await p.mount(h(ui.RoleNotices,{client:c}));await settle(20);
 const section=p.root.querySelector(`section[aria-label="${words.t("hubRole.notices")}"]`)??p.root.querySelector("section");
 expect(section.querySelector('[role="alert"]').textContent).toBe(words.t("hubRole.failed"));
 const retry=[...section.querySelectorAll("button")].find((b:any)=>b.textContent===words.t("hubRole.retry"));
 expect(retry).toBeTruthy();
 fire(retry,"click");await settle(20);
 expect(c.roleNotices).toHaveBeenCalledTimes(2);
 expect(section.querySelector('[role="alert"]')).toBeNull();
});

it("Retry while an acknowledgement is pending: the new read owns the section and the next acknowledgement works",async()=>{
 const p=page({storage:{agend_lang:"en"}});pages.push(p);words.setLang("en",{store:false});
 let release!:(v:any)=>void;const held=new Promise(r=>{release=r;});
 const rows=[{id:"n1",body:{kind:"roles-available"}},{id:"n2",body:{kind:"other"}}];
 const c=client({roleNotices:vi.fn(async()=>({ok:true,notices:rows})),
  acknowledgeRoleNotice:vi.fn().mockResolvedValueOnce({ok:false}).mockImplementationOnce(()=>held).mockResolvedValue({ok:true})});
 await p.mount(h(ui.RoleNotices,{client:c}));await settle(20);
 const acks=()=>[...p.root.querySelectorAll("article button")] as any[];
 fire(acks()[0],"click");await settle(20);                                     // fails: error + Retry, both visible
 const retry=()=>[...p.root.querySelectorAll("button")].find((b:any)=>b.textContent===words.t("hubRole.retry")) as any;
 expect(retry()).toBeTruthy();
 fire(acks()[0],"click");await settle(5);                                      // held
 fire(retry(),"click");await settle(20);                                       // the read takes over
 release({ok:true});await settle(20);
 expect(acks().every(b=>!b.disabled)).toBe(true);
 fire(acks()[0],"click");await settle(20);
 expect(c.acknowledgeRoleNotice).toHaveBeenCalledTimes(3);
 expect(acks()).toHaveLength(1);
});
