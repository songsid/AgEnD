/** M-5866: the audit record's page: what is asked, what is said about gaps, and words for every event. */
import {afterEach,beforeAll,describe,expect,it,vi} from "vitest";
import {readdirSync,readFileSync} from "node:fs";
import {join} from "node:path";
import {page,h,settle,type AppPage} from "./helpers/app-harness.js";
import {fire} from "./helpers/mini-dom.js";
import {offences} from "./helpers/hub-vocabulary.js";
import {DENIAL_CHANNELS} from "../src/hub/audit/denials.js";
import {HUB_PENDING_EVENTS} from "../src/hub/audit/pending.js";
import {HUB_REMOVAL_ACTIONS} from "../src/hub/audit/removals.js";
import {AUDIT_GAP_REASONS} from "../src/hub/audit/recorder/protocol.js";

let ui:any,words:any,i18n:any;const pages:AppPage[]=[];
beforeAll(async()=>{const p=page();ui=await import("/ui/js/hub-audit-record.js");words=await import("/ui/js/hub-audit-words.js");i18n=await import("/assets/app-i18n.js");p.restore();});
afterEach(async()=>{for(const p of pages.splice(0)){await p.unmount();p.restore();}vi.restoreAllMocks();});
const DAY=86_400_000,T0=Date.UTC(2027,0,5),CODE="a".repeat(32);
const row=(id:number,over:any={})=>({id,at:T0+id,class:"admin",action:"grant.created",result:"completed",reason:null,actorKind:"person",actor:CODE,targetKind:null,target:null,room:null,fleet:null,operation:null,flow:null,affected:1,last:null,network:null,by:{person:"corp/a",name:"Anna"},about:null,...over});
const NOW=Date.now(),whole={running:true,since:NOW-60*DAY,completeUntil:NOW,gaps:[],moreGaps:false,waiting:0,leftOut:[]};
const answer=(rows:any[],over:any={},coverage:any={})=>({ok:true,rows,cursor:null,coverage:{...whole,...coverage},...over});
async function mount(search:any,over:any={},lang="en"){
 for(const before of pages.splice(0)){await before.unmount();before.restore();}
 const p=page({url:"http://127.0.0.1/ui/hub/admin?view=roles",storage:{agend_lang:lang}});pages.push(p);i18n.setLang(lang,{store:false});
 const client={auditRecord:vi.fn(async()=>({ok:true,on:true})),auditRecordSearch:vi.fn(search),auditRecordNotices:vi.fn(async()=>({ok:true,notices:[]})),auditRecordNoticeSeen:vi.fn(async()=>({ok:true})),roleAuditFiltersV1:true,roleAudit:vi.fn(async()=>({ok:true,rows:[],nextCursor:null})),...over};
 await p.mount(h(ui.AuditTab,{client,view:{}}));await settle(15);
 const text=()=>p.root.textContent.replace(/\s+/g," "),button=(label:string)=>[...p.root.querySelectorAll("button")].find((b:any)=>b.textContent.trim()===label) as any;
 return{p,client,text,button,click:async(label:string)=>{fire(button(label),"click");await settle(15);}};
}

describe("the page",()=>{
 it("asks for the last day, and shows who did what to whom",async()=>{
  const m=await mount(async()=>answer([row(2,{about:{person:"corp/b",name:null}}),row(1,{actorKind:"local-host",actor:null,by:null,action:"hub.settings.rename"})])),[question]=m.client.auditRecordSearch.mock.calls[0]! as any;
  expect(question.to-question.from).toBe(DAY);expect(Object.keys(question)).toEqual(["from","to"]);
  expect(m.text()).toContain("Anna");expect(m.text()).toContain("Access to an agent given");expect(m.text()).toContain("Name not known");expect(m.text()).toContain("The Hub host");expect(m.text()).toContain("Hub renamed");
  expect(m.text()).toContain("and is up to date.");expect(m.text()).toContain(`time zone, ${Intl.DateTimeFormat().resolvedOptions().timeZone||"UTC"}`);expect(m.text()).not.toContain("missing");expect(m.text()).not.toMatch(/corp\/|aaaa/);
 });
 it("of a flood of refused attempts it says that only their number is known, of other events that there was no space",async()=>{
  const gap=(kind:string)=>({reason:"shed",class:kind,from:T0-DAY,until:T0,missing:5213}),m=await mount(async()=>answer([],{},{gaps:[gap("refused"),gap("activity")]}));
  expect(m.text()).toMatch(/The space for refused attempts was used up\. Only how many there were is known: [^·]* · 5,213 events/);
  expect(m.text()).toMatch(/Not recorded because there was no space \(Agents and rooms\): [^·]* · 5,213 events/);
 });
 it("says nothing matches only when nothing is missing",async()=>{
  expect((await mount(async()=>answer([]))).text()).toContain("Nothing is missing from this period");
  const gap={reason:"restored",class:null,from:null,until:T0,missing:4},m=await mount(async()=>answer([],{},{gaps:[gap]}));
  expect(m.text()).toContain("not all of this period is in the record");expect(m.text()).toContain("A backup was put back: some time before");expect(m.text()).toContain("4 events");
  const late=await mount(async()=>answer([row(1,{class:"refused",actorKind:"unknown",by:null,affected:1240,last:T0})],{},{running:false}));
  expect(late.text()).toContain("is complete until");expect(late.text()).not.toContain("up to date");expect(late.text()).toContain("1,240 times, last at");
  // With parts missing it never calls itself complete, in either language.
  for(const [lang,now,until,never] of [["en","up to date, except for the parts below","written up to","complete"],["zh-TW","目前是最新的，但缺少下列部分","但缺少下列部分","都已收齊"]] as const){
   const live=(await mount(async()=>answer([row(1)],{},{gaps:[gap]}),{},lang)).text();expect(live).toContain(now);expect(live).not.toContain(never);
   for(const over of [{running:false},{waiting:3}]){const text=(await mount(async()=>answer([row(1)],{},{gaps:[gap],...over}),{},lang)).text();expect(text).toContain(until);expect(text).not.toContain(now);expect(text).not.toContain(never);}
  }
  expect((await mount(async()=>answer([row(1)],{},{completeUntil:null}))).text()).toContain("isn't known");
  for(const coverage of [{running:false,completeUntil:null},{waiting:3}])expect((await mount(async()=>answer([],{},coverage))).text()).toContain("not all of this period");
 });
 it("nor when the record doesn't reach over the whole period, or nobody knows how far it does",async()=>{
  // A new recorder, an unknown beginning, an unknown end: for the last 24 hours.
  for(const coverage of [{since:NOW-DAY/24},{since:null},{completeUntil:null}])for(const [lang,open,sure] of [["en","not all of this period is in the record","Nothing is missing"],["zh-TW","這段期間的紀錄並不完整","這段期間的紀錄沒有缺少"]] as const){
   const text=(await mount(async()=>answer([],{},coverage),{},lang)).text();expect(text,JSON.stringify(coverage)).toContain(open);expect(text).not.toContain(sure);
  }
  const covered=(from:number,to:number,over:any={})=>ui.auditCovered({from,to},{...whole,since:T0,completeUntil:T0+9*DAY,...over});
  expect(covered(T0,T0+DAY)).toBe(true);
  // Before the record began, all of it or a part.
  expect(covered(T0-9*DAY,T0-DAY)).toBe(false);expect(covered(T0-1,T0+DAY)).toBe(false);
  // To the end of today: nothing can be missing from what is still to come, while events arrive.
  expect(covered(T0,T0+10*DAY)).toBe(true);for(const over of [{running:false},{waiting:1},{running:false,waiting:1}]){expect(covered(T0,T0+10*DAY,over)).toBe(false);expect(covered(T0,T0+9*DAY-1,over)).toBe(true);}
  // Waiting events: the first missing one is at that very moment, which a search up to it includes. Without any, it is the last moment that is there.
  for(const running of [true,false]){expect(covered(T0,T0+9*DAY,{running,waiting:1})).toBe(false);expect(covered(T0,T0+9*DAY,{running,waiting:0})).toBe(true);}
  for(const over of [{since:null},{completeUntil:null},{gaps:[{reason:"shed",class:null,from:T0,until:T0+1,missing:1}]}])expect(covered(T0,T0+DAY,over)).toBe(false);
 });
 it("tells one change that ended many from an attempt made many times",async()=>{
  const many=row(1,{class:"access",action:"session.revoked",actorKind:"system",by:null,affected:3}),again=row(2,{class:"refused",action:"refused.sign-in",actorKind:"unknown",by:null,affected:1240,last:T0});
  for(const [lang,bulk,times] of [["en","3 at once","times, last at"],["zh-TW","一次 3 個","最後一次在"]] as const){
   const one=(await mount(async()=>answer([many]),{},lang)).text();expect(one).toContain(bulk);expect(one).not.toContain(times);
   const other=(await mount(async()=>answer([again]),{},lang)).text();expect(other).toContain(times);expect(other).toContain("1,240");expect(other).not.toMatch(/at once|一次 1,240 個/);
  }
  expect((await mount(async()=>answer([row(1,{action:"session.revoked"})]))).text()).not.toMatch(/at once|last at/);
 });
 it("goes on with the mark alone, also from a page without a line",async()=>{
  let n=0;const m=await mount(async()=>[answer([],{cursor:"c1"}),answer([row(2)],{cursor:"c2"}),answer([row(1,{action:"team.created"})])][n++]);
  expect(m.text()).toContain("There are older events to look through");expect(m.text()).not.toContain("Nothing matches");
  await m.click("Keep looking");await m.click("Show older");
  expect(m.client.auditRecordSearch.mock.calls.slice(1)).toEqual([[{cursor:"c1"}],[{cursor:"c2"}]]);expect(m.p.root.querySelectorAll("tbody tr")).toHaveLength(2);expect(m.button("Show older")).toBeUndefined();
 });
 it("says when a list is too old to go on and keeps what it shows",async()=>{
  let n=0;const m=await mount(async()=>n++?{ok:false,code:"expired"}:answer([row(1)],{cursor:"c1"}));await m.click("Show older");
  expect(m.text()).toContain("too old to go on");expect(m.p.root.querySelectorAll("tbody tr")).toHaveLength(1);
 });
 it("shows everything of one action, and goes back",async()=>{
  const m=await mount(async()=>answer([row(1,{operation:CODE})]));await m.click("Show everything from this action");
  expect(m.client.auditRecordSearch.mock.calls[1]).toEqual([{from:T0+1-DAY,to:T0+1+DAY,operation:CODE}]);expect(m.text()).toContain("Showing everything from one action");
  // The choices don't count here, so they can't be made.
  const choices=()=>[...m.p.root.querySelectorAll("form select"),m.button("Search")].map((x:any)=>x.disabled);expect(choices()).toEqual([true,true,true,true,true]);
  const off=()=>m.p.root.querySelector("form")!.className.includes("hub-audit-filters-off");expect(off()).toBe(true);
  // Said right above the list it is about.
  const html=m.p.root.innerHTML;expect(html.indexOf("hub-audit-coverage")).toBeLessThan(html.indexOf("hub-audit-one"));expect(html.indexOf("hub-audit-one")).toBeLessThan(html.indexOf("<table"));
  await m.click("Show all events");expect(choices()).toEqual([false,false,false,false,false]);expect(off()).toBe(false);expect((m.client.auditRecordSearch.mock.calls[2]! as any)[0]).not.toHaveProperty("operation");
 });
 it("a failed read offers another try",async()=>{
  let n=0;const m=await mount(async()=>n++?answer([row(1)]):{ok:false});expect(m.text()).toContain("could not be read");fire(m.p.root.querySelector(".error-state button")!,"click");await settle(15);expect(m.text()).toContain("Anna");
 });
 it("tells how long events stay until it is put away",async()=>{
  const m=await mount(async()=>answer([]),{auditRecordNotices:vi.fn(async()=>({ok:true,notices:[{id:4,kind:"longer",before:30,days:90,at:1}]}))});
  expect(m.text()).toContain("keeps events for 90 days, not the 30 days");await m.click("Got it");expect(m.client.auditRecordNoticeSeen).toHaveBeenCalledWith(4);expect(m.text()).not.toContain("not the 30");
 });
 it("is the list of role changes while the recorder is off, or in an older Hub",async()=>{
  for(const over of [{auditRecord:vi.fn(async()=>({ok:true,on:false}))},{auditRecord:undefined},{auditRecord:vi.fn(async()=>({ok:false}))}]){const m=await mount(async()=>answer([]),over);expect(m.client.auditRecordSearch).not.toHaveBeenCalled();expect(m.client.roleAudit).toHaveBeenCalled();}
  const m=await mount(async()=>answer([]));await m.click("Role changes in detail");expect(m.client.roleAudit).toHaveBeenCalled();await m.click("Back to the whole audit log");expect(m.client.auditRecordSearch).toHaveBeenCalledTimes(2);
 });
});

describe("the file",()=>{
 const ID="00000000-0000-4000-8000-00000000000e",ready={ok:true,state:"ready",id:ID,rows:1240,bytes:3_400_000,until:T0+900_000};
 const withExport=(over:any={})=>({auditRecord:vi.fn(async()=>({ok:true,on:true,export:true})),auditExport:vi.fn(async()=>({ok:true,state:"none"})),auditExportStart:vi.fn(async()=>ready),auditExportCancel:vi.fn(async()=>({ok:true,state:"none"})),auditExportUrl:(id:string)=>`/hub/v1/audit/record/export/${id}/file`,...over});
 it("warns when the stored addresses can't be read, and says nothing about them otherwise",async()=>{
  for(const [lang,text] of [["en","The stored IP addresses can't be read right now."],["zh-TW","目前無法讀取已保存的 IP 位址。"]] as const)for(const addresses of ["unreadable","shown"] as const){
   const m=await mount(async()=>answer([row(1)],{addresses}),{},lang),said=[...m.p.root.querySelectorAll(".hub-audit-warn")].filter((p:any)=>p.textContent===text) as any[];
   expect(said.length,`${addresses} ${lang}`).toBe(addresses==="unreadable"?1:0);if(said[0])expect(said[0].getAttribute("role")).toBe("status");
  }
 });
 it("says that a forwarded address is only what the sender reported, when such a row is there",async()=>{
  const from=(told:string|null)=>({list:[{seen:"10.0.0.7",told,count:1}],more:0,dropped:0});
  for(const [lang,text] of [["en","The address after “forwarding for” is what the sender reported. It isn't verified."],["zh-TW","「為 … 轉送」中的位址由對方回報，未經驗證。"]] as const)for(const [rows,told] of [[[{...row(1),from:from("203.0.113.24")},row(2)],true],[[{...row(1),from:from(null)},{...row(2),from:"hidden"},row(3)],false],[[],false]] as [any[],boolean][]){
   const m=await mount(async()=>answer(rows,{addresses:"shown"}),{},lang);expect([...m.p.root.querySelectorAll("p.note")].filter((p:any)=>p.textContent===text).length,`${lang} ${rows.length}`).toBe(told?1:0);
  }
 });
 it("says before an export that the file will have full IP addresses, only when it will",async()=>{
  for(const [addresses,told] of [["shown",true],["hidden",false],["off",false],["unreadable",false]] as const)for(const [lang,text] of [["en","with full IP addresses"],["zh-TW","和完整 IP 位址"]] as const){
   const m=await mount(async()=>answer([row(1)],{addresses}),withExport(),lang);expect(m.text().includes(text),`${addresses} ${lang}`).toBe(told);expect(m.text()).toContain(lang==="en"?"People appear as codes, not names.":"不顯示姓名");
  }
 });
 it("is offered only to whoever may export, asks what the search asked, and says when it goes",async()=>{
  vi.spyOn(Date,"now").mockReturnValue(T0);const none=await mount(async()=>answer([row(1)]),{auditExport:vi.fn()});expect(none.button("Export")).toBeUndefined();expect((none.client as any).auditExport).not.toHaveBeenCalled();
  const m=await mount(async()=>answer([row(1)]),withExport()),c=m.client as any;expect(m.text()).toContain("People appear as codes, not names.");await m.click("Export");
  expect(c.auditExportStart).toHaveBeenCalledWith(m.client.auditRecordSearch.mock.calls[0]![0]);expect(m.text()).toContain("The file is ready: 1,240 events, 3.4 MB. It will be deleted at");expect(m.text()).toMatch(/deleted at (1?\d|2[0-3]):\d\d/);
  const link=[...m.p.root.querySelectorAll("a")].find((a:any)=>a.textContent==="Download") as any;expect(link.getAttribute("href")).toBe(`/hub/v1/audit/record/export/${ID}/file`);
  await m.click("Delete the file");expect(c.auditExportCancel).toHaveBeenCalledWith(ID);expect(m.button("Export")).toBeTruthy();expect(m.text()).not.toContain("The file is ready");
 });
 it("says why there is none, and goes on with one that was asked for before",async()=>{
  for(const [out,said] of [[{ok:false,code:"conflict"},"Another export is running"],[{ok:false,code:"backpressure"},"in an hour"],[{ok:false,code:"denied"},"no longer have permission"],[{ok:false},"can't make a file right now"],[{ok:true,state:"failed",id:ID,reason:"too-large"},"more than the 100 MB"],[{ok:true,state:"failed",id:ID,reason:"record-behind"},"behind right now"]] as const){
   const m=await mount(async()=>answer([row(1)]),withExport({auditExportStart:vi.fn(async()=>out)}));await m.click("Export");expect(m.text()).toContain(said);expect(m.button("Export")).toBeTruthy();
  }
  const m=await mount(async()=>answer([row(1)]),withExport({auditExport:vi.fn(async()=>({ok:true,state:"running",id:ID,rows:3500,bytes:1,until:T0}))}),"zh-TW");expect(m.text()).toContain("正在準備檔案，目前 3,500 筆事件。");expect(m.button("停止")).toBeTruthy();
  const done=await mount(async()=>answer([row(1)]),withExport({auditExport:vi.fn(async()=>ready)}),"zh-TW");expect(done.text()).toContain("檔案已準備好：1,240 筆事件，3.4 MB。檔案會在");
  for(const [lang,joined] of [["en",". 412 events"],["zh-TW","。還有 412 筆"]] as const)expect((await mount(async()=>answer([row(1)],{},{waiting:412}),{},lang)).text()).toContain(joined);
 });
/** The page's long waits, run by hand: which one is set, and how long it is. */
 const waits=()=>{const set:{fn:()=>void;ms:number}[]=[],real=globalThis.setTimeout,clear=globalThis.clearTimeout;
  vi.spyOn(globalThis,"setTimeout").mockImplementation(((fn:any,ms=0,...rest:any[])=>{if(ms<1_500)return real(fn,ms,...rest);const wait={fn,ms};set.push(wait);return wait;}) as any);
  vi.spyOn(globalThis,"clearTimeout").mockImplementation(((wait:any)=>{const at=set.indexOf(wait);if(at>=0)set.splice(at,1);else clear(wait);}) as any);
  return{ms:()=>set.map(wait=>wait.ms),next:async()=>{expect(set).toHaveLength(1);set.shift()!.fn();await settle(15);}};};
 const running=(rows:number)=>({ok:true,state:"running",id:ID,rows,bytes:1,until:Date.now()+900_000});
 it("goes on looking after an answer that didn't come, each time a little later",async()=>{
  const answers:any[]=[running(100),{ok:false},{ok:false,code:"backpressure",status:429},{ok:false,code:"unreachable",status:0},running(700),{...ready,until:Date.now()+900_000}],timers=waits();
  const m=await mount(async()=>answer([row(1)]),withExport({auditExport:vi.fn(async()=>answers.shift())}));
  expect(timers.ms()).toEqual([2_000]);await timers.next();expect(timers.ms()).toEqual([4_000]);expect(m.text()).toContain("100 events so far");expect(m.text()).not.toContain("can't make a file");
  await timers.next();expect(timers.ms()).toEqual([8_000]);await timers.next();expect(timers.ms()).toEqual([16_000]);expect(m.text()).toContain("can't make a file right now");expect(m.button("Stop")).toBeTruthy();
  await timers.next();expect(timers.ms()).toEqual([2_000]);expect(m.text()).toContain("700 events so far");expect(m.text()).not.toContain("can't make a file");
  await timers.next();expect(m.text()).toContain("The file is ready");expect(timers.ms()[0]).toBeGreaterThan(800_000);
 });
 it("also when the first look fails; without the right or the sign-in it looks no more",async()=>{
  const first:any[]=[{ok:false},running(5)],timers=waits(),m=await mount(async()=>answer([row(1)]),withExport({auditExport:vi.fn(async()=>first.shift())}));await timers.next();expect(m.text()).toContain("5 events so far");
  for(const [out,said] of [[{ok:false,status:403,code:"denied"},"no longer have permission"],[{ok:false,status:401,code:"unauthenticated"},"can't make a file right now"]] as const){
   vi.restoreAllMocks();const again=waits(),looks:any[]=[running(5),out],n=await mount(async()=>answer([row(1)]),withExport({auditExport:vi.fn(async()=>looks.shift())}));await again.next();expect(n.text()).toContain(said);expect(again.ms()).toEqual([]);expect(n.button("Export")).toBeTruthy();
  }
 });
 it("Stop counts, whichever answer comes first: a look under way before it, or one that would start meanwhile",async()=>{
  for(const lookFirst of [true,false]){
   const timers=waits();let looked!:(out:any)=>void,stopped!:(out:any)=>void;
   const looks=vi.fn(async():Promise<any>=>running(100)),m=await mount(async()=>answer([row(1)]),withExport({auditExport:looks,auditExportCancel:vi.fn(()=>new Promise(done=>{stopped=done;}))}));
   looks.mockImplementationOnce(()=>new Promise(done=>{looked=done;}));await timers.next();expect(looks).toHaveBeenCalledTimes(2);
   await m.click("Stop");expect(m.button("Stop").disabled).toBe(true);expect(timers.ms()).toEqual([]);await m.click("Stop");expect((m.client as any).auditExportCancel).toHaveBeenCalledTimes(1);
   const answers=[async()=>{looked(running(900));await settle(15);expect(m.text()).not.toContain("900 events");},async()=>{stopped({ok:true,state:"none"});await settle(15);}];if(!lookFirst)answers.reverse();
   for(const next of answers)await next();
   expect(m.button("Export"),String(lookFirst)).toBeTruthy();expect(m.button("Stop")).toBeUndefined();expect(timers.ms()).toEqual([]);expect(looks).toHaveBeenCalledTimes(2);vi.restoreAllMocks();
  }
 });
 it("looks again after a Stop or a start whose answer didn't come",async()=>{
  const timers=waits(),looks=vi.fn(async():Promise<any>=>running(100)),m=await mount(async()=>answer([row(1)]),withExport({auditExport:looks,auditExportCancel:vi.fn(async()=>({ok:false,code:"unreachable",status:0})),auditExportStart:vi.fn(async()=>({ok:false,code:"unreachable",status:0}))}));
  await m.click("Stop");expect(m.text()).toContain("can't make a file right now");expect(timers.ms()).toEqual([4_000]);looks.mockImplementation(async()=>({ok:true,state:"none"}));await timers.next();expect(m.button("Export")).toBeTruthy();expect(m.text()).not.toContain("can't make a file");expect(timers.ms()).toEqual([]);
  await m.click("Export");looks.mockImplementation(async()=>running(7));await timers.next();expect(m.text()).toContain("7 events so far");expect(m.text()).not.toContain("can't make a file");
 });
 it("every end of an export has words",()=>{const source=readFileSync("src/ui/hub-audit-export.js","utf8");for(const reason of ["manual","revoked","expired","too-large","record-behind","unavailable","server"])expect(source.match(new RegExp(`"?${reason}"?:"`,"g")),reason).toHaveLength(2);});
});

it("own dates: whole days, at most 31 of them",()=>{
 const own=(from:string,to:string)=>ui.auditQuestion({period:"own",from,to,kind:"",result:"",person:""},T0);
 expect(own("2027-01-01","2027-01-31")).toMatchObject({from:new Date("2027-01-01T00:00:00").getTime(),to:new Date("2027-01-31T23:59:59.999").getTime()});
 for(const [from,to] of [["2027-01-01","2027-02-01"],["2027-01-02","2027-01-01"],["","2027-01-01"],["2027-01-01",""]])expect(own(from!,to!)).toBeNull();
 expect(ui.auditQuestion({period:"month",from:"",to:"",kind:"refused",result:"denied",person:"corp/a"},T0+90*DAY)).toEqual({from:T0+59*DAY,to:T0+90*DAY,class:"refused",result:"denied",person:"corp/a"});
});

describe("words",()=>{
 const NAME=/["`]([a-z][a-z-]*\.(?:[a-z][a-z.-]*|\$\{))/g,HELPER=/\b(?:audit|audited|auditRequired|auditHubRemoval|change|endOwned|note|noteHubAuditGap|record|recordHubEnding|recordRead|refusedPress)\(/g,named=new Set<string>();
 for(const name of readdirSync(join(import.meta.dirname,"..","src","hub"),{recursive:true,encoding:"utf8"}).filter(n=>n.endsWith(".ts")&&!n.includes("recorder"))){
  const text=readFileSync(join(import.meta.dirname,"..","src","hub",name),"utf8");
  for(const line of text.split("\n")){const at=line.search(/\baction\s*(?::|=(?!=)|of\b)/);if(at>=0)for(const m of line.slice(at).matchAll(NAME))named.add(m[1]!);}
  if(name.startsWith("execution"))continue;
  for(const call of text.matchAll(HELPER)){let depth=0,end=call.index+call[0].length-1;do{if(text[end]==="(")depth++;else if(text[end]===")")depth--;end++;}while(depth&&end<text.length);for(const m of text.slice(call.index,end).matchAll(NAME))named.add(m[1]!);}
 }
 it("every event the Hub records has some, in both languages, and no two the same",()=>{
  const all=[...named,...HUB_REMOVAL_ACTIONS,...Object.keys(HUB_PENDING_EVENTS),...DENIAL_CHANNELS.map(c=>`refused.${c}`)];expect(all.length).toBeGreaterThan(200);
  const missing=all.filter(a=>!Object.hasOwn(words.AUDIT_ACTIONS,a)&&!(a.endsWith("${")&&Object.hasOwn(words.AUDIT_FAMILIES,a.split(".")[0]!)));expect([...new Set(missing)]).toEqual([]);
  for(const language of [0,1]){const said=(Object.values(words.AUDIT_ACTIONS) as string[][]).map(pair=>pair[language]!);expect(said.filter((text,i)=>said.indexOf(text)!==i)).toEqual([]);}
  for(const [action,pair] of Object.entries({...words.AUDIT_ACTIONS,...words.AUDIT_FAMILIES}) as [string,string[]][]){expect(pair,action).toHaveLength(2);expect(pair[0],action).toMatch(/^[A-Z][^—;]{3,64}$/);expect(pair[1],action).toMatch(/[\u4e00-\u9fff]/);expect(pair[1],action).not.toMatch(/；|公司|代理/);}
 });
 it("uses the Hub's own words: the vocabulary gate reads dictionaries only, and these are lists",()=>{
  // The pairing code is the older way in, and keeps its name.
  const bad=(entries:[string,string[]][])=>entries.flatMap(([key,pair])=>(["en","zh-TW"] as const).flatMap((lang,i)=>offences({file:"src/ui/hub-audit-words.js",ns:"hubAudit",lang,key,text:pair[i]!}).filter(o=>!(/^(pairing\.|refused\.pairing$)/.test(key)&&/^(pair|配對)/i.test(o))).map(o=>`${key} [${lang}] "${o}": ${pair[i]}`)));
  expect(bad(Object.entries({...words.AUDIT_ACTIONS,...words.AUDIT_FAMILIES}) as [string,string[]][])).toEqual([]);
  expect(bad([["member.connected",["Fleet paired","Fleet 已連線"]]])).toHaveLength(2);
 });
 it("a name nobody has listed says so and shows nothing of it",()=>{
  i18n.setLang("en",{store:false});for(const action of ["brand-new.thing","unlisted","constructor.x","toString"])expect(words.auditWords(action)).toBe("Another event");expect(words.auditWords("settings.brand-new")).toBe("Hub settings changed");
  i18n.setLang("zh-TW",{store:false});expect(words.auditWords("team.created")).toBe("建立團隊");i18n.setLang("en",{store:false});
 });
 it("every kind of gap has some",()=>{const source=readFileSync("src/ui/hub-audit-record.js","utf8");for(const reason of AUDIT_GAP_REASONS)expect(source.match(new RegExp(`${reason}:"`,"g")),reason).toHaveLength(2);});
});
