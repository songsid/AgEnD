// M-3963: before the first On, earlier unconfirmed results showed one line and one Acknowledge per delivery (about 60
// on a long-running Fleet, many of them an agent's own schedule or AgEnD's own notices). They are now grouped by pair,
// newest first, with one Acknowledge for all; self-sends and agend-system rows no longer hold the first On.
// Real outbox, controller and Settings execution; every physical port is an inert double. Never a live Fleet start.
import {randomUUID} from "node:crypto";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterEach,expect,it,vi} from "vitest";
import {FleetManager} from "../src/fleet-manager.js";
import {RequestContextReferenceMap} from "../src/request-context-fence.js";
import {RequestContextPendingWork} from "../src/request-context-pending-work.js";
import {requestContextDigest} from "../src/request-context-store.js";
import {SettingsExecution} from "../src/settings-transaction.js";
import {acquireFleetLock,setProcessFleetLock,releaseProcessFleetLock} from "../src/fleet-lock.js";

const clean:Array<()=>void>=[];afterEach(()=>{for(const fn of clean.splice(0).reverse())fn();vi.restoreAllMocks();});
function rig(){
 const home=mkdtempSync(join(tmpdir(),"m3963-"));clean.push(()=>rmSync(home,{recursive:true,force:true}));
 setProcessFleetLock(acquireFleetLock(home));clean.push(()=>releaseProcessFleetLock());
 const m:any=Object.assign(Object.create(FleetManager.prototype),{dataDir:home,configPath:join(home,"fleet.yaml"),managerBootId:`manager-${Math.random()}`,fleetConfig:{instances:{},defaults:{}},
  lifecycle:{daemons:new Map()},requestContextPendingWork:new RequestContextPendingWork(),requestContextFleetCalls:new RequestContextReferenceMap((row:any)=>row.root,(_row:any,id:string)=>id),instanceIpcClients:new Map(),
  requestContextRetirementProofs:new Map(),requestContextRootRetired:()=>false,requestContextCutoverErrors:[],settingsRuntimeRevision:0,
  logger:{info:vi.fn(),warn:vi.fn(),error:vi.fn(),debug:vi.fn()},emitSseEvent:vi.fn(),needsYou:{poke:vi.fn()},scheduleDeliveryOutboxPump:vi.fn(),
  initializeWorkingRecovery:vi.fn(),sweepContactAuthorizationOutcomes:vi.fn(),createWakeCoordinator:()=>({start(){},kick(){}}),
  requestContextActivationLease:()=>({current:()=>true,release:vi.fn()}),postFleetSecurityNotice:vi.fn(),
  adapters:new Map(),worlds:new Map(),contactDefaultApprovers:()=>[],getDeliveryEpoch:()=>0});
 m.ensureDeliveryOutbox();clean.push(()=>{clearTimeout(m.requestContextDrainTimer);clearInterval(m.requestContextCollectionTimer);clearInterval(m.replyObligationTimer);m.deliveryOutbox?.close();});
 m.requestContextControl.ports.enableUnavailable=()=>false;
 const box=m.deliveryOutbox,db=box.db;
 /** An earlier delivery that ended uncertain at `finished`. */
 const uncertain=(source:string,target:string,finished:string,kind="fleet_inbound",sourceKey?:string)=>{
  const operationId=randomUUID(),row=box.admit({operationId,sourceKey:sourceKey??operationId,sourceInstance:source,sourceDaemonBootId:"old-boot",targetInstance:target,kind,payload:{content:"Synthetic earlier message"}}).delivery;
  db.prepare("UPDATE deliveries SET state='uncertain',finished_at=? WHERE delivery_id=?").run(finished,row.deliveryId);return row.deliveryId as string;
 };
 const actor=()=>{const execution=new SettingsExecution({current:()=>true,snapshot:()=>"stable"});clean.push(()=>execution.close());
  return {binding:"verified-owner",verified:true,person:{platform:"host"as const,adapterId:"host",userId:"operator",label:"Operator"},execution,current:()=>true};};
 const acked=(id:string)=>!!db.prepare("SELECT acknowledged_at FROM deliveries WHERE delivery_id=?").get(id).acknowledged_at;
 const groups=(view:any)=>view.blockers.filter((b:any)=>/^legacy-uncertain(?:-all|-more)?:/.test(b.id));
 return {m,box,db,uncertain,actor,acked,groups,host:m.requestContextControl};
}
const pairId=(source:string,target:string)=>`legacy-uncertain:${requestContextDigest([source,target]).slice(0,16)}:`;

it("groups earlier unconfirmed results by pair, newest first, with one Acknowledge for all; self-sends and AgEnD's own rows don't block",()=>{
 const r=rig();
 const atlas=[r.uncertain("atlas","beacon","2026-11-01T00:00:00.000Z"),r.uncertain("atlas","beacon","2026-11-20T08:30:00.000Z"),r.uncertain("atlas","beacon","2026-11-05T00:00:00.000Z")];
 const juniper=r.uncertain("juniper","beacon","2026-11-25T00:00:00.000Z");
 const scheduleOther=r.uncertain("atlas","juniper","2026-10-01T00:00:00.000Z","raw_paste","schedule:other");   // a schedule aimed at another agent: still a contact
 const broadcast=r.uncertain("atlas","delta","2026-09-30T00:00:00.000Z","broadcast");                         // agent-to-agent: still a contact
 const exempt=[r.uncertain("atlas","atlas","2026-11-27T00:00:00.000Z","raw_paste","schedule:own"),r.uncertain("beacon","beacon","2026-11-28T00:00:00.000Z"),
  r.uncertain("agend-system","beacon","2026-11-29T00:00:00.000Z","system_notice","mcp-missing:x")];
 const view=r.host.read(r.actor()),found=r.groups(view);
 expect(found.map((b:any)=>[b.labels,b.count,b.latestAt??null])).toEqual([
  [[],6,null],
  [["juniper → beacon"],1,"2026-11-25T00:00:00.000Z"],
  [["atlas → beacon"],3,"2026-11-20T08:30:00.000Z"],
  [["atlas → juniper"],1,"2026-10-01T00:00:00.000Z"],
  [["atlas → delta"],1,"2026-09-30T00:00:00.000Z"],
 ]);
 expect(found[0].id).toMatch(/^legacy-uncertain-all:[a-f0-9]{64}$/);
 expect(found[2].id.startsWith(pairId("atlas","beacon"))).toBe(true);
 expect(found.every((b:any)=>b.kind==="legacy"&&b.action==="acknowledge")).toBe(true);
 // The actual On's drained() check reads the same inventory: the exempt rows no longer hold it, the rest still do.
 const held=new Set(r.box.requestContextControlInventory().deliveries.filter((row:any)=>!row.root).map((row:any)=>row.id));
 for(const id of exempt)expect(held.has(id)).toBe(false);
 for(const id of [...atlas,juniper,scheduleOther,broadcast])expect(held.has(id)).toBe(true);
});

it("only self-sends and agend-system rows: nothing blocks and the inventory is empty",()=>{
 const r=rig();
 r.uncertain("atlas","atlas","2026-11-27T00:00:00.000Z","raw_paste","schedule:own");r.uncertain("agend-system","atlas","2026-11-27T00:00:00.000Z","delivery_outcome_notice","failure-notice:x");
 expect(r.groups(r.host.read(r.actor()))).toEqual([]);
 expect(r.box.requestContextControlInventory().deliveries).toEqual([]);
});

it("one pair: a single group and no separate 'all'",()=>{
 const r=rig();r.uncertain("atlas","beacon","2026-11-01T00:00:00.000Z");r.uncertain("atlas","beacon","2026-11-02T00:00:00.000Z");
 expect(r.groups(r.host.read(r.actor())).map((b:any)=>[b.labels,b.count])).toEqual([[["atlas → beacon"],2]]);
});

it("Acknowledge all records every member in one step; nothing is delivered, resent or touched beyond them",async()=>{
 const r=rig();
 const members=[r.uncertain("atlas","beacon","2026-11-01T00:00:00.000Z"),r.uncertain("atlas","beacon","2026-11-02T00:00:00.000Z"),r.uncertain("juniper","beacon","2026-11-03T00:00:00.000Z")];
 const own=r.uncertain("atlas","atlas","2026-11-04T00:00:00.000Z","raw_paste","schedule:own");
 const actor=r.actor(),view=r.host.read(actor),all=r.groups(view)[0];
 const resolved=await r.host.change({revision:view.revision,action:"resolve",blockerId:all.id,resolution:"acknowledge"},actor);
 expect(r.groups(resolved)).toEqual([]);
 for(const id of members){expect(r.acked(id)).toBe(true);expect(r.box.get(id).state).toBe("uncertain");}
 expect(r.acked(own)).toBe(false);                     // excluded rows are left exactly as they were
 expect(r.box.requestContextInstallation().read()).toBeNull();
});

it("one pair's Acknowledge covers only that pair; the rest stay listed",async()=>{
 const r=rig();
 const atlas=[r.uncertain("atlas","beacon","2026-11-01T00:00:00.000Z"),r.uncertain("atlas","beacon","2026-11-02T00:00:00.000Z")];
 const juniper=r.uncertain("juniper","beacon","2026-11-03T00:00:00.000Z");
 const actor=r.actor(),view=r.host.read(actor),group=r.groups(view).find((b:any)=>b.id.startsWith(pairId("atlas","beacon")));
 const resolved=await r.host.change({revision:view.revision,action:"resolve",blockerId:group.id,resolution:"acknowledge"},actor);
 expect(atlas.map(r.acked)).toEqual([true,true]);expect(r.acked(juniper)).toBe(false);
 expect(r.groups(resolved).map((b:any)=>[b.labels,b.count])).toEqual([[["juniper → beacon"],1]]);
});

it("a group whose member changed after the view refuses, and acknowledges none of them",async()=>{
 const r=rig();
 const ids=[r.uncertain("atlas","beacon","2026-11-01T00:00:00.000Z"),r.uncertain("atlas","beacon","2026-11-02T00:00:00.000Z")];
 const actor=r.actor(),view=r.host.read(actor),group=r.groups(view)[0];
 // A new member joins the pair: the group's id (bound to its members' images) no longer matches.
 r.uncertain("atlas","beacon","2026-11-03T00:00:00.000Z");
 await expect(r.host.change({revision:view.revision,action:"resolve",blockerId:group.id,resolution:"acknowledge"},actor)).rejects.toThrow("stale");
 expect(ids.map(r.acked)).toEqual([false,false]);
 // At the store: one wrong image rolls back the whole batch.
 const images=ids.map(id=>[id,r.box.requestContextLegacyAcknowledgementImage(id)] as const);
 expect(()=>r.box.acknowledgeRequestContextLegacyDeliveries([images[0],[ids[1],"0".repeat(64)]],"verified-owner",()=>true)).toThrow("stale");
 expect(ids.map(r.acked)).toEqual([false,false]);
 expect(()=>r.box.acknowledgeRequestContextLegacyDeliveries([],"verified-owner",()=>true)).toThrow("stale");
});

it("a large backlog stays readable: one line per pair, well under the view's 128-blocker cap",()=>{
 const r=rig();
 for(let i=0;i<200;i++)r.uncertain(["atlas","juniper","delta"][i%3],"beacon",new Date(Date.UTC(2026,9,1,0,i)).toISOString());
 const found=r.groups(r.host.read(r.actor()));
 expect(found.map((b:any)=>b.count)).toEqual([200,67,67,66]);
});

it("a busy agent says what it is still doing; the busy test itself is unchanged",()=>{
 const r=rig();
 const observe=(over:Record<string,unknown>,observation:Record<string,unknown>={})=>({requestContextLaunchObservation:()=>({observation:{processStatus:"running",executionState:"idle",...observation},
  pendingCalls:0,responseWaiters:0,queuedInputs:0,transcriptOpen:false,starting:false,stopping:false,...over})});
 r.m.lifecycle.daemons=new Map<string,any>([
  ["lead",observe({},{executionState:"busy"})],
  ["stuck",observe({transcriptOpen:true})],
  ["paused",observe({},{processStatus:"stopped"})],
  ["caller",observe({pendingCalls:1,queuedInputs:2})],
  ["idle",observe({})],
 ]);
 const busy=r.host.read(r.actor()).blockers.find((b:any)=>b.id==="busy");
 expect(busy.labels).toEqual(["lead","stuck","paused","caller"]);
 expect(busy.agents.map((a:any)=>[a.id,a.reasons])).toEqual([["lead",["turn"]],["stuck",["unconfirmed-end"]],["paused",["not-running"]],["caller",["tool-calls","queued-input"]]]);
});

it("Fable #4638: a task-board notice (another agent's words under agend-system) still holds; AgEnD's own notices don't",()=>{
 const r=rig();
 const board=r.box.admitSystemNotice("beacon","task-board:card-1:comment-7","[Task board] new comment from atlas: please look");
 const own=[["failure-notice:x","delivery_outcome_notice"],["working-recovery:y","working_recovery"],["kiro-incompat:z","system_notice"],["mcp-missing:w","system_notice"],
  ["background-ended:beacon:1","system_notice"], // M-5443: names no job and no other agent
  // M-4097 P3: the held-Hub-question notice is AgEnD's own (no question, no asker), so it never holds the On.
  ["hub-policy-hold:beacon:h1","system_notice"]];
 const ids=own.map(([key])=>{r.box.admitSystemNotice("beacon",key,"AgEnD notice");return r.db.prepare("SELECT delivery_id id FROM deliveries WHERE source_key=?").get(key).id as string;});
 const boardId=r.db.prepare("SELECT delivery_id id FROM deliveries WHERE source_key=?").get("task-board:card-1:comment-7").id as string;
 expect(board).toBe(true);
 for(const id of [boardId,...ids])r.db.prepare("UPDATE deliveries SET state='uncertain',finished_at='2026-11-20T00:00:00.000Z' WHERE delivery_id=?").run(id);
 // Other agend-system notices that may carry a second party (reply reminders, contact outcomes, polls, human control) hold too.
 const other=r.uncertain("agend-system","beacon","2026-11-21T00:00:00.000Z","system_notice","contact-outcome:t1");
 const held=new Set(r.box.requestContextControlInventory().deliveries.map((row:any)=>row.id));
 expect(held.has(boardId)).toBe(true);expect(held.has(other)).toBe(true);
 for(const id of ids)expect(held.has(id)).toBe(false);
 expect(r.groups(r.host.read(r.actor())).map((b:any)=>[b.labels,b.count])).toEqual([[["agend-system → beacon"],2]]);
});

it("Fable #4638: a schedule A makes for B lands as A → B (still holds); a non-silent one makes no outbox row at all",async()=>{
 const r=rig(),recordRun=vi.fn();r.m.scheduler={recordRun,endRetry:()=>true};r.m.statuslineWatcher={getRateLimits:()=>null};
 r.m.getInstanceAdapterId=()=>undefined;r.m.scheduleChatWorldMismatch=()=>null;r.m.fleetConfig.defaults.scheduler={retry_count:1,retry_interval_ms:1};
 const deliverToInstance=vi.fn(async()=>true);r.m.deliverToInstance=deliverToInstance;r.m.sendCancelButton=vi.fn();
 const schedule=(silent:boolean)=>({id:`s-${silent}`,cron:"0 9 * * *",at:null,message:"/status",source:"atlas",target:"beacon",reply_chat_id:"chat",reply_thread_id:null,
  label:"check",enabled:true,timezone:"UTC",silent,created_at:"2026-11-01T00:00:00.000Z",last_triggered_at:null,last_status:null});
 await r.m.handleScheduleTrigger(schedule(true),"2026-11-20T09:00:00.000Z");
 const row=r.db.prepare("SELECT delivery_id id,source_instance source,target_instance target,source_key key FROM deliveries WHERE kind='raw_paste'").get();
 expect(row).toMatchObject({source:"atlas",target:"beacon"});expect(row.key.startsWith("schedule:")).toBe(true);
 r.db.prepare("UPDATE deliveries SET state='uncertain',finished_at='2026-11-20T09:00:01.000Z' WHERE delivery_id=?").run(row.id);
 expect(r.box.requestContextControlInventory().deliveries.map((d:any)=>d.id)).toContain(row.id);
 const before=r.db.prepare("SELECT count(*) n FROM deliveries").get().n;
 await r.m.handleScheduleTrigger(schedule(false),"2026-11-20T09:00:00.000Z");
 expect(deliverToInstance).toHaveBeenCalledWith("beacon",expect.objectContaining({type:"fleet_schedule_trigger"}),expect.anything());
 expect(r.db.prepare("SELECT count(*) n FROM deliveries").get().n).toBe(before);
});

it("Prism #4638: more than 32 pairs: 32 are listed, the rest is one counted 'more pairs' row with its own Acknowledge, and each step lists the next",async()=>{
 const r=rig(),names=Array.from({length:40},(_,i)=>`agent-${String(i).padStart(2,"0")}`);
 names.forEach((name,i)=>r.uncertain(name,"beacon",new Date(Date.UTC(2026,10,1,0,i)).toISOString()));
 const actor=r.actor(),view=r.host.read(actor),found=r.groups(view);
 const all=found[0],pairs=found.filter((b:any)=>/^legacy-uncertain:/.test(b.id)),more=found.at(-1);
 expect(all).toMatchObject({count:40,pairs:40});expect(all.id.startsWith("legacy-uncertain-all:")).toBe(true);
 expect(pairs).toHaveLength(32);expect(pairs[0].labels).toEqual(["agent-39 → beacon"]);          // newest first
 expect(more).toMatchObject({labels:[],count:8,pairs:8});expect(more.id.startsWith("legacy-uncertain-more:")).toBe(true);
 expect(view.blockers.length).toBeLessThanOrEqual(128);
 // Acknowledging the "more" row covers exactly its 8 (the oldest pairs); the 32 listed stay.
 const after=await r.host.change({revision:view.revision,action:"resolve",blockerId:more.id,resolution:"acknowledge"},actor);
 const left=r.groups(after);expect(left[0]).toMatchObject({count:32,pairs:32});expect(left.filter((b:any)=>/^legacy-uncertain-more:/.test(b.id))).toEqual([]);
 const acked=r.db.prepare("SELECT source_instance s FROM deliveries WHERE acknowledged_at IS NOT NULL ORDER BY s").all().map((row:any)=>row.s);
 expect(acked).toEqual(names.slice(0,8));
});
