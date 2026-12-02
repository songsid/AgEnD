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

const clean:Array<()=>void>=[];afterEach(()=>{for(const fn of clean.splice(0).reverse())fn();vi.restoreAllMocks();});
type Agent={status:"running"|"paused"|"crashed"|"stopped";over?:Record<string,unknown>;observation?:Record<string,unknown>;quiet?:number|null;asleep?:boolean};
function rig(agents:Record<string,Agent>,flight:{waking?:string[];restarting?:string[];stopping?:string[]}={}){
 const home=mkdtempSync(join(tmpdir(),"m3965-"));clean.push(()=>rmSync(home,{recursive:true,force:true}));
 setProcessFleetLock(acquireFleetLock(home));clean.push(()=>releaseProcessFleetLock());
 const daemons=new Map<string,any>(Object.entries(agents).map(([name,a])=>[name,{
  requestContextLaunchObservation:()=>({observation:{processStatus:a.status==="running"?"running":a.status==="paused"?"stopped":a.status,executionState:"idle",...a.observation},
   pendingCalls:0,responseWaiters:0,queuedInputs:0,transcriptOpen:false,starting:false,stopping:false,...a.over}),
  requestContextUnconfirmedEndQuietMs:()=>a.quiet??null,
  getProcessStatus:()=>a.status==="paused"?(a.asleep===false?"running":"stopped"):a.status==="running"?"running":a.status}]));
 const m:any=Object.assign(Object.create(FleetManager.prototype),{dataDir:home,configPath:join(home,"fleet.yaml"),managerBootId:`manager-${Math.random()}`,
  fleetConfig:{instances:Object.fromEntries(Object.keys(agents).map(name=>[name,{working_directory:home}])),defaults:{}},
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
 it("a read the helper can't make offers nothing; the card still reads",()=>{
  const r=rig({napper:{status:"paused"}});r.m.lifecycle.wakeInFlight=()=>{throw Error("gone");};
  expect(r.busy().labels).toEqual(["napper"]);expect(r.ways()).toEqual({napper:[]});
 });
});

const {setLang}=await import("/assets/app-i18n.js") as any;
const {RequestContextBlocked,requestContextBlockerLines}=await import("/ui/js/request-context-control.js") as any;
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
});
