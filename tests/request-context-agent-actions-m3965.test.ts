// M-3965 (Fable's call (A) on #M-3965): before the first On, an agent that isn't running, or an idle one whose last
// conversation's end stays unconfirmed, held the On with no way out shown. The gate and the relaunch roster are unchanged;
// the busy row now names the way out through the existing lifecycle actions: paused → Wake or Stop, stopped unexpectedly
// → Start or Stop, an unconfirmed end quiet past the settle plus a grace → Restart. Never offered mid-wake/start/stop.
// Real outbox, controller and Settings execution; every physical port is an inert double. Never a live Fleet start.
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterEach,describe,expect,it,vi} from "vitest";
import {FleetManager} from "../src/fleet-manager.js";
import {RequestContextReferenceMap} from "../src/request-context-fence.js";
import {RequestContextPendingWork} from "../src/request-context-pending-work.js";
import {REQUEST_CONTEXT_UNCONFIRMED_END_RESTART_MS} from "../src/request-context-control-api.js";
import {SettingsExecution} from "../src/settings-transaction.js";
import {acquireFleetLock,setProcessFleetLock,releaseProcessFleetLock} from "../src/fleet-lock.js";
import {h,page,settle} from "./helpers/app-harness.js";
import {EventEmitter} from "node:events";
import {WindowsAgents} from "../src/windows-agents.js";
import {handleWebRequest} from "../src/web-api.js";
import {WEB_CSRF_HEADER,WEB_SESSION_COOKIE} from "../src/web-auth.js";
import {WebSessionStore,csrfTokenFor,tokenEpoch} from "../src/web-session.js";

const clean:Array<()=>void>=[];afterEach(()=>{for(const fn of clean.splice(0).reverse())fn();vi.restoreAllMocks();});
type Agent={status:"running"|"paused"|"crashed"|"stopped";over?:Record<string,unknown>;observation?:Record<string,unknown>;quiet?:number|null;asleep?:boolean};
function rig(agents:Record<string,Agent>,flight:{waking?:string[];restarting?:string[];stopping?:string[]}={},rooms:string[]=[]){
 const home=mkdtempSync(join(tmpdir(),"m3965-"));clean.push(()=>rmSync(home,{recursive:true,force:true}));
 setProcessFleetLock(acquireFleetLock(home));clean.push(()=>releaseProcessFleetLock());
 const daemons=new Map<string,any>(Object.entries(agents).map(([name,a])=>[name,{
  requestContextLaunchObservation:()=>({observation:{processStatus:a.status==="running"?"running":a.status==="paused"?"stopped":a.status,executionState:"idle",...a.observation},
   pendingCalls:0,responseWaiters:0,queuedInputs:0,transcriptOpen:false,starting:false,stopping:false,...a.over}),
  requestContextUnconfirmedEndQuietMs:()=>a.quiet??null,
  getProcessStatus:()=>a.status==="paused"?(a.asleep===false?"running":"stopped"):a.status==="running"?"running":a.status}]));
 const m:any=Object.assign(Object.create(FleetManager.prototype),{dataDir:home,configPath:join(home,"fleet.yaml"),managerBootId:`manager-${Math.random()}`,
  fleetConfig:{instances:Object.fromEntries(Object.keys(agents).filter(name=>!rooms.includes(name)).map(name=>[name,{working_directory:home}])),defaults:{}},
  classicChannels:{getChannelIdByInstance:(name:string)=>rooms.includes(name)?`channel-${name}`:undefined,getAll:()=>[]},
  lifecycle:{daemons,isPaused:(name:string)=>agents[name]?.status==="paused",wakeInFlight:(name:string)=>!!flight.waking?.includes(name)},
  instanceProcessStatus:new Map(),restartsInFlight:new Map((flight.restarting??[]).map(name=>[name,Promise.resolve()])),stopsInFlight:new Map((flight.stopping??[]).map(name=>[name,Promise.resolve({backgroundWorkEnded:true})])),
  requestContextPendingWork:new RequestContextPendingWork(),requestContextFleetCalls:new RequestContextReferenceMap((row:any)=>row.root,(_row:any,id:string)=>id),instanceIpcClients:new Map(),
  requestContextRetirementProofs:new Map(),requestContextRootRetired:()=>false,requestContextCutoverErrors:[],settingsRuntimeRevision:0,
  logger:{info:vi.fn(),warn:vi.fn(),error:vi.fn(),debug:vi.fn()},emitSseEvent:vi.fn(),needsYou:{poke:vi.fn()},scheduleDeliveryOutboxPump:vi.fn(),
  initializeWorkingRecovery:vi.fn(),sweepContactAuthorizationOutcomes:vi.fn(),createWakeCoordinator:()=>({start(){},kick(){},isWaking:()=>false}),
  requestContextActivationLease:()=>({current:()=>true,release:vi.fn()}),postFleetSecurityNotice:vi.fn(),
  adapters:new Map(),worlds:new Map(),contactDefaultApprovers:()=>[],getDeliveryEpoch:()=>0});
 m.ensureDeliveryOutbox();clean.push(()=>{clearTimeout(m.requestContextDrainTimer);clearInterval(m.requestContextCollectionTimer);clearInterval(m.replyObligationTimer);m.deliveryOutbox?.close();});
 m.requestContextControl.ports.enableUnavailable=()=>false;
 const actor=()=>{const execution=new SettingsExecution({current:()=>true,snapshot:()=>"stable"});clean.push(()=>execution.close());
  return {binding:"verified-owner",verified:true,person:{platform:"host"as const,adapterId:"host",userId:"operator",label:"Operator"},execution,current:()=>true};};
 const busy=()=>m.requestContextControl.read(actor()).blockers.find((b:any)=>b.id==="busy");
 const ways=()=>Object.fromEntries((busy()?.agents??[]).map((a:any)=>[a.id,a.actions??[]]));
 return {m,actor,busy,ways};
}
const LONG=REQUEST_CONTEXT_UNCONFIRMED_END_RESTART_MS;

describe("M-3965: the busy row names its way out; the busy test is unchanged",()=>{
 it("paused: Wake or Stop; stopped unexpectedly: Start or Stop; a working agent: nothing (it clears by itself)",()=>{
  const r=rig({napper:{status:"paused"},fallen:{status:"crashed"},lead:{status:"running",observation:{executionState:"busy"}},idle:{status:"running"}});
  expect(r.busy().labels).toEqual(["napper","fallen","lead"]);   // the same three hold the On as before
  expect(r.ways()).toEqual({napper:["wake","stop"],fallen:["start","stop"],lead:[]});
 });
 it("nothing is offered while a wake, restart or stop is already on its way, or a paused agent's process is still up",()=>{
  const r=rig({napper:{status:"paused"},fallen:{status:"crashed"},going:{status:"crashed"},drowsy:{status:"paused",asleep:false,over:{stopping:true}},upright:{status:"paused",asleep:false}},
   {waking:["napper"],restarting:["fallen"],stopping:["going"]});
  expect(r.busy().labels).toEqual(["napper","fallen","going","drowsy","upright"]);
  expect(r.ways()).toEqual({napper:[],fallen:[],going:[],drowsy:[],upright:[]});
 });
 it("an unconfirmed end gets Restart only once it has been quiet past the settle plus the grace, and only when that is its only hold",()=>{
  expect(LONG).toBe(125_000);
  const r=rig({
   finishing:{status:"running",over:{transcriptOpen:true},quiet:LONG-1},
   stale:{status:"running",over:{transcriptOpen:true},quiet:LONG},
   queued:{status:"running",over:{transcriptOpen:true,queuedInputs:1},quiet:LONG*4},
   replying:{status:"running",observation:{executionState:"busy"},quiet:LONG*4},
  });
  expect(r.busy().agents.map((a:any)=>[a.id,a.reasons])).toEqual([["finishing",["unconfirmed-end"]],["stale",["unconfirmed-end"]],["queued",["unconfirmed-end","queued-input"]],["replying",["turn"]]]);
  expect(r.ways()).toEqual({finishing:[],stale:["restart"],queued:[],replying:[]});
 });
 it("the gate is unchanged: with a way out offered, the On still refuses and nothing is woken, started or restarted",async()=>{
  const r=rig({napper:{status:"paused"},stale:{status:"running",over:{transcriptOpen:true},quiet:LONG*2}});
  const start=vi.spyOn(r.m,"startInstance").mockResolvedValue(undefined),restart=vi.spyOn(r.m,"restartSingleInstance").mockResolvedValue(undefined);
  const before=r.m.requestContextControl.read(r.actor());
  const view=await r.m.requestContextControl.change({revision:before.revision,action:"enable"},r.actor());
  expect(view.enabled).toBe(false);
  expect(view.blockers.find((b:any)=>b.id==="busy").labels).toEqual(["napper","stale"]);
  expect(start).not.toHaveBeenCalled();expect(restart).not.toHaveBeenCalled();
 });
 it("Prism on #4642: the offer comes from the complete reasons; work on a connected computer gets no button",()=>{
  vi.spyOn(WindowsAgents,"requestContextOwnersOnDisk").mockReturnValue([{agentId:"w-stale",instance:"stale",requestId:"r1",kind:"exec"},{agentId:"w-fallen",instance:"fallen",requestId:"r2",kind:"exec"}]);
  const r=rig({stale:{status:"running",over:{transcriptOpen:true},quiet:LONG*2},fallen:{status:"crashed"},other:{status:"running",over:{transcriptOpen:true},quiet:LONG*2}});
  expect(r.busy().agents.map((a:any)=>[a.id,a.reasons])).toEqual([["stale",["unconfirmed-end","connected-computer"]],["fallen",["not-running","connected-computer"]],["other",["unconfirmed-end"]]]);
  expect(r.ways()).toEqual({stale:[],fallen:[],other:["restart"]});
 });
 it("Prism on #4642: a room only in classicBot.yaml is offered Restart, its one dashboard route; never Wake, Start or Stop",()=>{
  const r=rig({room:{status:"crashed"},sleepy:{status:"paused"},quietroom:{status:"running",over:{transcriptOpen:true},quiet:LONG*2},agent:{status:"crashed"}},{},["room","sleepy","quietroom"]);
  expect(r.ways()).toEqual({room:["restart"],sleepy:["restart"],quietroom:["restart"],agent:["start","stop"]});
  // An agent in neither file (e.g. removed while its daemon winds down) has no route at all: no button.
  delete r.m.fleetConfig.instances.agent;
  expect(r.ways()).toEqual({room:["restart"],sleepy:["restart"],quietroom:["restart"],agent:[]});
 });
 it("Prism on #4642: the route a room's Restart posts to reaches the restart (no fleet.yaml entry needed); Stop and Start would 404",async()=>{
  const call=async(path:string)=>{
   const TOKEN="r".repeat(48),webSessions=new WebSessionStore();
   const sid=webSessions.create({tier:"admin",surface:"local",label:"t",tokenEpoch:tokenEpoch(TOKEN)}).sessionId as string;
   const restartSingleInstance=vi.fn(async()=>{}),stopInstance=vi.fn(async()=>{});let status=0,body="";
   const req=Object.assign(new EventEmitter(),{method:"POST",url:path,socket:{destroy(){}},
    headers:{host:"127.0.0.1:19280",origin:"http://127.0.0.1:19280","sec-fetch-site":"same-origin",cookie:`${WEB_SESSION_COOKIE}=${sid}`,[WEB_CSRF_HEADER]:csrfTokenFor(sid)}});
   const res=Object.assign(new EventEmitter(),{headersSent:false,setHeader(){},writeHead(c:number){status=c;},end(x=""){body=String(x);},write(){return true;}});
   handleWebRequest(req as never,res as never,new URL(path,"http://127.0.0.1:19280"),{webToken:TOKEN,webSessions,fleetConfig:{instances:{},defaults:{}},restartSingleInstance,stopInstance,emitSseEvent:vi.fn(),getUiStatus:()=>({}),
    logger:{info(){},debug(){},error(){},warn(){}}} as never);
   await settle(5);return {status,body,restartSingleInstance,stopInstance};
  };
  const restart=await call("/ui/restart/room");
  expect(restart.restartSingleInstance).toHaveBeenCalledWith("room",{explicit:true});expect(restart.status).toBe(200);
  const stop=await call("/ui/stop/room");expect(stop.status).toBe(404);expect(stop.stopInstance).not.toHaveBeenCalled();
  expect((await call("/ui/start/room")).status).toBe(404);
 });
 it("a read the helper can't make offers nothing; the card still reads",()=>{
  const r=rig({napper:{status:"paused"}});r.m.lifecycle.wakeInFlight=()=>{throw Error("gone");};
  expect(r.busy().labels).toEqual(["napper"]);expect(r.ways()).toEqual({napper:[]});
 });
});

const {setLang}=await import("/assets/app-i18n.js") as any;
const {RequestContextBlocked,requestContextBlockerLines,requestContextControlText}=await import("/ui/js/request-context-control.js") as any;
const {confirmStore,answerConfirm}=await import("/assets/ui-confirm.js") as any;
const busyBlocker={id:"busy",kind:"owners",ownerCause:"work",action:"inspect",labels:["Lead","Napper","Fallen","Stale"],agents:[
 {id:"lead",label:"Lead",reasons:["turn"]},{id:"napper",label:"Napper",reasons:["not-running"],actions:["wake","stop"]},
 {id:"fallen",label:"Fallen",reasons:["not-running"],actions:["start","stop"]},{id:"stale",label:"Stale",reasons:["unconfirmed-end"],actions:["restart"]}]};
const state=(canChange:boolean)=>({phase:"blocked",attempted:false,everActivated:false,canChange,blockers:[busyBlocker]});
const flush=async()=>{for(let i=0;i<20;i++)await Promise.resolve();await settle();};

describe("M-3965: the card's lines and buttons",()=>{
 it("each kind has its own line, in both languages; 'confirm you don't need it' is gone",()=>{
  setLang("en");
  expect(requestContextBlockerLines(busyBlocker)).toEqual([
   "Finish the current work for these agents first: Lead (working on a reply). Wait for them to finish, or restart an agent that stays busy.",
   "Paused: Napper. Wake it, or stop it.",
   "Stopped unexpectedly: Fallen. Start it again, or stop it.",
   "Stale: the end of its last conversation hasn't been confirmed for a while. Restarting it ends a turn that may still be running; nothing is resent."]);
  setLang("zh-TW");
  expect(requestContextBlockerLines(busyBlocker).slice(1)).toEqual(["已暫停：Napper（可喚醒，或停止）。","意外停止：Fallen（可再次啟動，或停止）。",
   "Stale：上一段對話已有一段時間無法確認是否結束。重新啟動會結束可能仍在進行的對話，不會重送任何訊息。"]);
  setLang("en");
  // Prism on #4642: a stopped ClassicBot room is offered Restart only; its line says so (wording: the leader, 12/2).
  const room={...busyBlocker,agents:[{id:"cove",label:"Cove Room",reasons:["not-running"],actions:["restart"]}]};
  expect(requestContextBlockerLines(room)).toEqual(["Cove Room (a ClassicBot room) isn't running. Restart brings it back."]);
  setLang("zh-TW");expect(requestContextBlockerLines(room)).toEqual(["Cove Room（ClassicBot 房間）沒有在執行，按「重新啟動」就會恢復。"]);
  setLang("en");
  // Prism on #4642 (round 2): not running but still holding work on a connected computer has no button (the server offers
  // none); it is named with both reasons in the shared line, never told to Start or Stop.
  // Round 3: no restart can end that work, so its line only says to wait for it and check again.
  const remote={...busyBlocker,agents:[{id:"cove",label:"Cove",reasons:["not-running","connected-computer"]}]};
  expect(requestContextBlockerLines(remote)).toEqual(["Work on a connected computer: Cove (not running). Wait for it to finish, then check again."]);
  const both={...busyBlocker,agents:[{id:"lead",label:"Lead",reasons:["turn"]},{id:"cove",label:"Cove",reasons:["connected-computer"]}]};
  expect(requestContextBlockerLines(both)).toEqual(["Finish the current work for these agents first: Lead (working on a reply). Wait for them to finish, or restart an agent that stays busy.",
   "Work on a connected computer: Cove. Wait for it to finish, then check again."]);
  setLang("zh-TW");expect(requestContextBlockerLines(remote)).toEqual(["已連接的電腦上有工作：Cove（未在執行）。等工作結束後，再確認一次。"]);
  setLang("en");
 });
 it("only someone who may change the card sees the buttons",async()=>{
  setLang("en");const p=page();
  await p.mount(h(RequestContextBlocked,{state:state(false),onCheck:()=>{},onResolve:null}));
  expect([...p.root.querySelectorAll("button")].map((b:any)=>b.textContent.trim())).toEqual(["Check again"]);
  expect(p.root.querySelectorAll(".request-context-agent-list > li").length).toBe(3);   // the lines stay; only the buttons go
  await p.unmount();
  await p.mount(h(RequestContextBlocked,{state:state(true),onCheck:()=>{},onResolve:()=>{}}));
  // The user (12/2): the visible label is the verb only; the agent's name stays on its row and in each button's accessible name.
  expect([...p.root.querySelectorAll("button")].map((b:any)=>b.textContent.trim())).toEqual(["Wake","Stop","Start","Stop","Restart","Check again"]);
  expect([...p.root.querySelectorAll(".request-context-agent-list button")].map((b:any)=>b.getAttribute("aria-label"))).toEqual(["Wake Napper","Stop Napper","Start Fallen","Stop Fallen","Restart Stale"]);
  // Each agent's buttons sit on its own row, beside its own line; the agent still replying stays in the shared line.
  expect([...p.root.querySelectorAll(".request-context-agent-list > li")].map((li:any)=>[li.querySelector("span").textContent,[...li.querySelectorAll("button")].map((b:any)=>b.textContent.trim())])).toEqual([
   ["Paused: Napper. Wake it, or stop it.",["Wake","Stop"]],["Stopped unexpectedly: Fallen. Start it again, or stop it.",["Start","Stop"]],
   ["Stale: the end of its last conversation hasn't been confirmed for a while. Restarting it ends a turn that may still be running; nothing is resent.",["Restart"]]]);
  expect([...p.root.querySelectorAll(".request-context-blocked > div > p")].map((n:any)=>n.textContent)).toEqual(["Finish the current work for these agents first: Lead (working on a reply). Wait for them to finish, or restart an agent that stays busy."]);
  await p.unmount();
 });
 it("zh-TW: the buttons say only the verb, in the UI's own words; the name stays in the accessible name",async()=>{
  setLang("zh-TW");const p=page();
  await p.mount(h(RequestContextBlocked,{state:state(true),onCheck:()=>{},onResolve:()=>{}}));
  const buttons=[...p.root.querySelectorAll(".request-context-agent-list button")] as any[];
  expect(buttons.map(b=>b.textContent.trim())).toEqual(["喚醒","停止","啟動","停止","重新啟動"]);
  expect(buttons.map(b=>b.getAttribute("aria-label"))).toEqual(["喚醒 Napper","停止 Napper","啟動 Fallen","停止 Fallen","重新啟動 Stale"]);
  await p.unmount();setLang("en");
 });
 it("Wake calls the existing wake route at once; Stop and Restart ask first, saying what they end, then call the existing route and check again",async()=>{
  setLang("en");const calls:string[]=[],asked:any[]=[];let answer=false;
  vi.stubGlobal("fetch",vi.fn(async(url:string,init:any)=>{calls.push(`${init.method} ${url}`);return {ok:true,status:200,json:async()=>({})};}));
  // The app's own dialog: record each question as it is queued, and answer it as the test says.
  const seen=confirmStore.subscribe((s:any)=>{for(const q of s.queue)if(!asked.some(a=>a.id===q.id))asked.push(q);});
  const check=vi.fn();const p=page();
  vi.stubGlobal("confirm",()=>answer);   // after page(): its DOM installs its own
  await p.mount(h(RequestContextBlocked,{state:state(true),onCheck:check,onResolve:()=>{}}));
  const press=async(label:string)=>{([...p.root.querySelectorAll("button")].find((b:any)=>b.getAttribute("aria-label")===label) as any).click();await flush();};
  await press("Wake Napper");
  expect(asked).toEqual([]);expect(calls).toEqual(["POST /api/settings/instances/napper/wake"]);expect(check).toHaveBeenCalledTimes(1);
  await press("Restart Stale");
  expect(asked.map(q=>[q.title,q.message,q.confirmLabel,q.danger])).toEqual([["Restart Stale?","A turn that may still be running is ended. Its conversation is kept, and nothing is resent.","Restart",true]]);   // the name stays in the title
  expect(calls).toHaveLength(1);expect(check).toHaveBeenCalledTimes(1);   // a No changes nothing
  answer=true;await press("Stop Fallen");
  expect(asked.at(-1).title).toBe("Stop Fallen?");
  expect(asked.at(-1).message).toBe("It stays stopped until someone starts it, and turning this on no longer waits for it.");
  expect(calls).toEqual(["POST /api/settings/instances/napper/wake","POST /ui/stop/fallen"]);expect(check).toHaveBeenCalledTimes(2);
  await press("Restart Stale");
  expect(calls.at(-1)).toBe("POST /ui/restart/stale");
  await press("Start Fallen");
  expect(calls.at(-1)).toBe("POST /ui/start/fallen");expect(asked).toHaveLength(3);   // Start asks nothing, as in Details
  await p.unmount();seen?.();vi.unstubAllGlobals();
 });
 // Prism on #4642: a confirm that outlives its offer never posts. The app's own dialog stays open (no auto-answer) while a
 // newer status arrives; the card closes it and says why, and nothing reaches the route.
 it("Prism on #4642: a newer status that withdraws Restart or Stop closes the open confirm, posts nothing, and says why",async()=>{
  setLang("en");const calls:string[]=[];
  vi.stubGlobal("fetch",vi.fn(async(url:string,init:any)=>{calls.push(`${init.method} ${url}`);return {ok:true,status:200,json:async()=>({})};}));
  const {useState}=await import("/assets/app-html.js") as any;const {Toasts}=await import("/assets/ui-toast.js") as any;
  const withAgents=(edit:(a:any)=>any)=>({...state(true),blockers:[{...busyBlocker,agents:busyBlocker.agents.map(edit)}]});
  let setS:any,setShown:any,setResolve:any;const check=vi.fn();
  const Holder=()=>{const [s,set]=useState(state(true)),[shown,show]=useState(true),[resolve,res]=useState(()=>()=>{});setS=set;setShown=show;setResolve=res;
   return h("div",null,shown?h(RequestContextBlocked,{state:s,onCheck:check,onResolve:resolve}):null,h(Toasts,null));};
  const p=page();vi.stubGlobal("confirm",undefined);   // after page(): the test answers the dialog itself
  await p.mount(h(Holder,null));
  const press=async(label:string)=>{([...p.root.querySelectorAll("button")].find((b:any)=>b.getAttribute("aria-label")===label) as any).click();await flush();};
  const queue=()=>confirmStore.get().queue.map((q:any)=>q.title);
  const toasts=()=>[...p.root.querySelectorAll(".toast")].map((n:any)=>n.textContent);
  // 1. Restart: the agent's end is confirmed meanwhile, so Restart is no longer offered.
  await press("Restart Stale");expect(queue()).toEqual(["Restart Stale?"]);
  setS(withAgents(a=>a.id==="stale"?{...a,actions:[]}:a));await flush();
  expect(queue()).toEqual([]);expect(calls).toEqual([]);expect(check).not.toHaveBeenCalled();
  expect(toasts()).toEqual(["Nothing was done: Stale's status changed, and this is no longer offered."]);
  // The reason is read whole: a detail toast wraps instead of cutting the sentence on a phone.
  expect([...p.root.querySelectorAll(".toast")].map((n:any)=>n.className)).toEqual(["toast err toast-detail"]);
  // 2. Stop: the agent leaves the list (it came back up) while its Stop is open.
  setS(state(true));await flush();
  await press("Stop Fallen");expect(queue()).toEqual(["Stop Fallen?"]);
  setS({...state(true),blockers:[{...busyBlocker,agents:busyBlocker.agents.filter((a:any)=>a.id!=="fallen")}]});await flush();
  expect(queue()).toEqual([]);expect(calls).toEqual([]);expect(toasts().at(-1)).toBe("Nothing was done: Fallen's status changed, and this is no longer offered.");
  // 3. A newer status that still offers it (a fresh object, same offer) leaves the confirm open, and Yes posts.
  setS(state(true));await flush();
  await press("Stop Napper");setS(state(true));await flush();expect(queue()).toEqual(["Stop Napper?"]);
  answerConfirm(confirmStore.get().queue[0].id,true);await flush();
  expect(calls).toEqual(["POST /ui/stop/napper"]);expect(check).toHaveBeenCalledTimes(1);
  // 4. Someone who may no longer change the card: the offer is gone for them too.
  await press("Restart Stale");setResolve(null);await flush();
  expect(queue()).toEqual([]);expect(calls).toHaveLength(1);
  // 5. The card goes away with Stop open: the confirm closes and nothing is posted.
  setResolve(()=>()=>{});await flush();
  await press("Stop Fallen");expect(queue()).toEqual(["Stop Fallen?"]);
  setShown(false);await flush();
  expect(queue()).toEqual([]);expect(calls).toHaveLength(1);
  await p.unmount();vi.unstubAllGlobals();
 });
 // Prism on #4642 (round 2), the leader: "every reason pair × verb". Every reason set of one or two, for a fleet agent and
 // a ClassicBot room in each process state, through the real server offer and the real copy (rows and text-only).
 it("matrix: the copy never advises a verb that isn't offered, every offered verb is explained, and Restart warns of what it ends",async()=>{
  setLang("en");
  const REASONS=["turn","not-running","starting","stopping","unconfirmed-end","tool-calls","queued-input","connected-computer"];
  const sets=REASONS.flatMap((x,i)=>[[x],...REASONS.slice(i+1).map(y=>[x,y])]);
  const KINDS:Record<string,Agent>={"fleet-asleep":{status:"paused"},"fleet-awake":{status:"paused",asleep:false},"fleet-crashed":{status:"crashed"},"fleet-running":{status:"running",quiet:LONG*2},
   "room-asleep":{status:"paused"},"room-crashed":{status:"crashed"},"room-running":{status:"running",quiet:LONG*2}};
  const r=rig(KINDS,{},Object.keys(KINDS).filter(k=>k.startsWith("room")));
  // Round 3 (Prism): every verb the sentence names, in either language, the generic "restart an agent that stays busy"
  // included; the reason words ("starting", 「停止中」…) are taken out first so only advice is read.
  const reasonWords=()=>REASONS.map(x=>requestContextControlText(`busy-${x}`)).sort((a:string,b:string)=>b.length-a.length);
  const advised=(raw:string)=>{const line=reasonWords().reduce((s:string,w:string)=>/^[\x00-\x7f]+$/.test(w)?s.replace(new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")}\\b`,"g")," "):s.split(w).join(" "),raw);
   const zh=/[\u4e00-\u9fff]/.test(line.replace(/X/g,""));
   const found=zh?[[/喚醒/,"wake"],[/(?<!重新)啟動/,"start"],[/停止/,"stop"],[/重新啟動/,"restart"]]:[[/\bwake\b/i,"wake"],[/\bstart\b/i,"start"],[/\bstop\b/i,"stop"],[/\brestart(ing)?\b/i,"restart"]];
   return new Set(found.filter(([re])=>(re as RegExp).test(line)).map(([,v])=>v as string));};
  const generic=(line:string)=>line.startsWith("Finish the current work")||line.startsWith("請先等這些 Agent 完成目前的工作");
  const rows:any[]=[];let cases=0,offered=0;
  for(const kind of Object.keys(KINDS))for(const why of sets){
   const actions:string[]=r.m.requestContextAgentActions(kind,r.m.lifecycle.daemons.get(kind),why,0);cases++;if(actions.length)offered++;
   const agent={id:`${kind}-${rows.length}`,label:"X",reasons:why,...(actions.length?{actions}:{})};rows.push(agent);
   const tag=`${kind} ${why.join("+")} → [${actions}]`;
   // Server: nothing during a start/stop or with work on a connected computer; a room only ever Restart; Restart on a
   // running agent only for an unconfirmed end that is its only hold.
   if(why.some(x=>["starting","stopping","connected-computer"].includes(x)))expect(actions,tag).toEqual([]);
   if(kind.startsWith("room"))expect(actions.every(x=>x==="restart"),tag).toBe(true);
   if(actions.includes("restart")&&!why.includes("not-running"))expect(why,tag).toEqual(["unconfirmed-end"]);
   // Text-only (someone who may not change the card), in both languages: never advises a verb that isn't offered. The
   // shared "finish the current work" line may point to Restart in Details, except for work no restart ends.
   for(const l of ["en","zh-TW"]){setLang(l);
    const [line]=requestContextBlockerLines({...busyBlocker,agents:[agent]});
    for(const v of advised(line))expect(v==="restart"&&generic(line)&&!why.includes("connected-computer")||actions.includes(v),`${tag}: "${line}" advises ${v}`).toBe(true);
    if(why.includes("connected-computer"))expect([...advised(line)],`${tag}: "${line}"`).toEqual([]);
   }
   setLang("en");
  }
  // Rows (the owner): each row's line explains exactly the buttons it carries.
  const p=page();
  await p.mount(h(RequestContextBlocked,{state:{...state(true),blockers:[{...busyBlocker,agents:rows}]},onCheck:()=>{},onResolve:()=>{}}));
  const shown=[...p.root.querySelectorAll(".request-context-agent-list > li")].map((li:any)=>[li.querySelector("span").textContent,
   [...li.querySelectorAll("button")].map((b:any)=>({Wake:"wake",Start:"start",Stop:"stop",Restart:"restart"} as any)[b.textContent.trim()])]);
  expect(shown).toHaveLength(offered);
  for(const [line,buttons] of shown as [string,string[]][])expect([...advised(line)].sort(),line).toEqual([...buttons].sort());
  await p.unmount();
  expect([cases,offered]).toEqual([252,expect.any(Number)]);
 });
 it("matrix: every open Stop or Restart confirm against every next status: open only for the same verb and warning",async()=>{
  setLang("en");const calls:string[]=[];
  vi.stubGlobal("fetch",vi.fn(async(url:string,init:any)=>{calls.push(`${init.method} ${url}`);return {ok:true,status:200,json:async()=>({})};}));
  const {useState}=await import("/assets/app-html.js") as any;const {Toasts}=await import("/assets/ui-toast.js") as any;
  const S:Record<string,any>={paused:{reasons:["not-running"],actions:["wake","stop"]},crashed:{reasons:["not-running"],actions:["start","stop"]},
   turn:{reasons:["unconfirmed-end"],actions:["restart"]},room:{reasons:["not-running"],actions:["restart"]},replying:{reasons:["turn"]},
   remote:{reasons:["not-running","connected-computer"]},gone:null};
  const as=(k:string)=>({...state(true),blockers:[{...busyBlocker,agents:S[k]?[{id:"x",label:"X",...S[k]}]:[{id:"y",label:"Y",reasons:["turn"]}]}]});
  let setS:any;
  const Holder=()=>{const [s,set]=useState(as("paused"));setS=set;return h("div",null,h(RequestContextBlocked,{state:s,onCheck:()=>{},onResolve:()=>{}}),h(Toasts,null));};
  const p=page();vi.stubGlobal("confirm",undefined);await p.mount(h(Holder,null));
  const toasts=()=>[...p.root.querySelectorAll(".toast")].map((n:any)=>n.textContent);
  const body=(k:string,verb:string)=>verb==="stop"?"stop":k==="room"?"room":"turn";
  const seen:string[]=[];
  for(const [before,verb] of [["paused","stop"],["crashed","stop"],["turn","restart"],["room","restart"]])for(const after of Object.keys(S)){
   setS(as(before));await flush();
   ([...p.root.querySelectorAll("button")].find((b:any)=>b.getAttribute("aria-label")===`${verb==="stop"?"Stop":"Restart"} X`) as any).click();await flush();
   expect(confirmStore.get().queue,`${before} ${verb}`).toHaveLength(1);
   const n=toasts().length;setS(as(after));await flush();
   const same=!!S[after]?.actions?.includes(verb)&&body(after,verb)===body(before,verb),open=confirmStore.get().queue.length===1;
   const said=toasts().length>n?toasts().at(-1)!.includes("so has what this does")?"changed":"withdrawn":"none";
   seen.push(`${before}:${verb}→${after}=${open?"open":said}`);
   expect([open,said],`${before} ${verb} → ${after}`).toEqual(same?[true,"none"]:[false,S[after]?.actions?.includes(verb)?"changed":"withdrawn"]);
   if(open)answerConfirm(confirmStore.get().queue[0].id,false);await flush();
  }
  expect(calls).toEqual([]);   // nothing is ever posted by a status change
  expect(seen.filter(x=>x.endsWith("=open"))).toEqual(["paused:stop→paused=open","paused:stop→crashed=open","crashed:stop→paused=open","crashed:stop→crashed=open","turn:restart→turn=open","room:restart→room=open"]);
  expect(seen.filter(x=>x.endsWith("=changed"))).toEqual(["turn:restart→room=changed","room:restart→turn=changed"]);
  await p.unmount();vi.unstubAllGlobals();
 });
 it("Prism on #4642 (round 2): a confirm is bound to the warning the owner read; a Restart that now ends a turn needs a fresh click",async()=>{
  setLang("en");const calls:string[]=[];
  vi.stubGlobal("fetch",vi.fn(async(url:string,init:any)=>{calls.push(`${init.method} ${url}`);return {ok:true,status:200,json:async()=>({})};}));
  const {useState}=await import("/assets/app-html.js") as any;const {Toasts}=await import("/assets/ui-toast.js") as any;
  const stoppedRoom={id:"cove",label:"Cove",reasons:["not-running"],actions:["restart"]},turnRoom={id:"cove",label:"Cove",reasons:["unconfirmed-end"],actions:["restart"]};
  const with_=(agent:any)=>({...state(true),blockers:[{...busyBlocker,agents:[...busyBlocker.agents,agent]}]});
  let setS:any;const check=vi.fn();
  const Holder=()=>{const [s,set]=useState(with_(stoppedRoom));setS=set;return h("div",null,h(RequestContextBlocked,{state:s,onCheck:check,onResolve:()=>{}}),h(Toasts,null));};
  const p=page();vi.stubGlobal("confirm",undefined);
  await p.mount(h(Holder,null));
  const press=async(label:string)=>{([...p.root.querySelectorAll("button")].find((b:any)=>b.getAttribute("aria-label")===label) as any).click();await flush();};
  const asked=()=>confirmStore.get().queue.map((q:any)=>q.message);
  const toasts=()=>[...p.root.querySelectorAll(".toast")].map((n:any)=>n.textContent);
  // The same meaning on a fresh status keeps the confirm open, and Yes posts.
  await press("Restart Cove");expect(asked()).toEqual(["It starts again, and its conversation is kept."]);
  setS(with_({...stoppedRoom}));await flush();expect(asked()).toEqual(["It starts again, and its conversation is kept."]);
  answerConfirm(confirmStore.get().queue[0].id,true);await flush();
  expect(calls).toEqual(["POST /ui/restart/cove"]);expect(check).toHaveBeenCalledTimes(1);
  // The room came up and its end is now unconfirmed: Restart is still offered, but it may now end a running turn.
  await press("Restart Cove");expect(asked()).toEqual(["It starts again, and its conversation is kept."]);
  setS(with_(turnRoom));await flush();
  expect(asked()).toEqual([]);expect(calls).toHaveLength(1);
  expect(toasts().at(-1)).toBe("Nothing was done: Cove's status changed, and so has what this does. Read it again before you choose.");
  // A Yes in the gap after the newer status renders but before the effect that closes the dialog runs (preact runs effects
  // after paint): the check right before the post refuses it.
  setS(with_({...stoppedRoom}));await flush();
  await press("Restart Cove");const gap=confirmStore.get().queue[0].id;
  setS(with_(turnRoom));for(let i=0;i<5;i++)await Promise.resolve();
  expect([...p.root.querySelectorAll(".request-context-agent-list > li")].at(-1).querySelector("span").textContent).toBe("Cove: the end of its last conversation hasn't been confirmed for a while. Restarting it ends a turn that may still be running; nothing is resent.");   // rendered
  expect(confirmStore.get().queue.map((q:any)=>q.id)).toEqual([gap]);   // the effect hasn't closed it yet
  answerConfirm(gap,true);await flush();
  expect(calls).toHaveLength(1);expect(toasts().at(-1)).toBe("Nothing was done: Cove's status changed, and so has what this does. Read it again before you choose.");
  // A fresh click shows the new warning.
  await press("Restart Cove");expect(asked()).toEqual(["A turn that may still be running is ended. Its conversation is kept, and nothing is resent."]);
  answerConfirm(confirmStore.get().queue[0].id,false);await flush();expect(calls).toHaveLength(1);
  await p.unmount();vi.unstubAllGlobals();
 });
});
