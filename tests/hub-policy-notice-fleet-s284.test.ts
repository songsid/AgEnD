// M-4097 P3 (S-284): the fleet side of a shared agent's held first Hub question — one durable notice per hold in the
// real delivery outbox (no question, no asker), withdrawn when the hold ends untaken; a ClassicBot room is never told;
// Needs you lists the hold. Real outbox; every physical port is an inert double. Never a live Fleet start.
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterEach,expect,it,vi} from "vitest";
import {FleetManager} from "../src/fleet-manager.js";
import {RequestContextReferenceMap} from "../src/request-context-fence.js";
import {RequestContextPendingWork} from "../src/request-context-pending-work.js";
import {acquireFleetLock,setProcessFleetLock,releaseProcessFleetLock} from "../src/fleet-lock.js";

const clean:Array<()=>void>=[];afterEach(()=>{for(const fn of clean.splice(0).reverse())fn();vi.restoreAllMocks();});
function rig(shared?:string){
 const home=shared??mkdtempSync(join(tmpdir(),"s284-"));if(!shared)clean.push(()=>rmSync(home,{recursive:true,force:true}));
 setProcessFleetLock(acquireFleetLock(home));clean.push(()=>releaseProcessFleetLock());
 const m:any=Object.assign(Object.create(FleetManager.prototype),{dataDir:home,configPath:join(home,"fleet.yaml"),managerBootId:`manager-${Math.random()}`,fleetConfig:{instances:{desk:{}},defaults:{}},
  lifecycle:{daemons:new Map()},requestContextPendingWork:new RequestContextPendingWork(),requestContextFleetCalls:new RequestContextReferenceMap((row:any)=>row.root,(_row:any,id:string)=>id),instanceIpcClients:new Map(),
  requestContextRetirementProofs:new Map(),requestContextRootRetired:()=>false,requestContextCutoverErrors:[],settingsRuntimeRevision:0,
  logger:{info:vi.fn(),warn:vi.fn(),error:vi.fn(),debug:vi.fn()},emitSseEvent:vi.fn(),needsYou:{poke:vi.fn()},scheduleDeliveryOutboxPump:vi.fn(),
  initializeWorkingRecovery:vi.fn(),sweepContactAuthorizationOutcomes:vi.fn(),createWakeCoordinator:()=>({start(){},kick(){}}),
  requestContextActivationLease:()=>({current:()=>true,release:vi.fn()}),postFleetSecurityNotice:vi.fn(),
  adapters:new Map(),worlds:new Map(),contactDefaultApprovers:()=>[],getDeliveryEpoch:()=>0,
  classicChannels:{getChannelIdByInstance:(n:string)=>n==="room-1"?"chan-1":undefined,getAll:()=>[]},getInstanceStatus:()=>"running"});
 m.ensureDeliveryOutbox();clean.push(()=>{m.hubPolicyAttention?.stop();clearTimeout(m.requestContextDrainTimer);clearInterval(m.requestContextCollectionTimer);clearInterval(m.replyObligationTimer);m.deliveryOutbox?.close();});
 let holds:any[]=[];
 const api={sharingPolicyHolds:()=>holds};
 const rows=()=>m.deliveryOutbox.db.prepare("SELECT target_instance target,source_key key,state,payload_json payload FROM deliveries WHERE substr(source_key,1,16)='hub-policy-hold:'").all();
 return {m,api,rows,set:(h:any[])=>{holds=h;}};
}
/** The Fleet stops: the watcher and the outbox close, the lock is let go; the home stays. */
function down(r:any){r.m.hubPolicyAttention?.stop();r.m.deliveryOutbox.close();r.m.deliveryOutbox=null;releaseProcessFleetLock();}
const hold=(o:any={})=>({agent:"desk",holdId:"h1",exposureId:"e1",consentId:"c1",since:5,expiresAt:86_400_005,count:1,...o});

it("one notice per hold in the outbox, from agend-system, naming neither question nor asker; more questions add none",()=>{
 const r=rig();r.set([hold()]);r.m.attachHubMemberExposures(r.api);
 r.set([hold({count:3})]);r.m.hubPolicyAttention.reconcile();r.m.hubPolicyAttention.reconcile();
 const rows=r.rows();expect(rows).toHaveLength(1);
 expect(rows[0]).toMatchObject({target:"desk",key:"hub-policy-hold:desk:h1",state:"queued"});
 const payload=JSON.parse(rows[0].payload);
 expect(payload.meta.user_id).toBe("agend-system");
 expect(payload.content).toMatch(/^\[Hub sharing policy\] Someone asked you a question through the AgEnD Hub/);
 expect(payload.content).toContain("hub-sharing-policy");
 expect(r.m.hubPolicyHolds()).toEqual([{agent:"desk",holdId:"h1",since:5,expiresAt:86_400_005,count:3}]);
});

it("a hold that ends before the agent took the notice cancels it; Needs you drops the item",()=>{
 const r=rig();r.set([hold()]);r.m.attachHubMemberExposures(r.api);
 r.set([]);r.m.hubPolicyAttention.reconcile();
 expect(r.rows()[0].state).toBe("cancelled");
 expect(r.m.hubPolicyHolds()).toEqual([]);
});

it("a ClassicBot room's hold is never sent to the room; Needs you lists it",()=>{
 const r=rig();r.set([hold({agent:"room-1"})]);r.m.attachHubMemberExposures(r.api);
 expect(r.rows()).toEqual([]);
 expect(r.m.hubPolicyHolds().map((h:any)=>h.agent)).toEqual(["room-1"]);
});

it("reconciling the holds pokes Needs you",()=>{
 const r=rig();r.m.attachHubMemberExposures(r.api);
 r.set([hold()]);
 const attention=r.m.hubPolicyAttentionOf();
 attention.reconcile();
 expect(r.rows()).toHaveLength(1);
 expect(r.m.needsYou.poke).toHaveBeenCalled();
});

it("a notice that could not be admitted is admitted on the next reconcile, once (Prism #4752 1)",()=>{
 const r=rig();r.set([hold()]);
 const admit=vi.spyOn(r.m.deliveryOutbox,"admitSystemNotice").mockImplementationOnce(()=>{throw Error("SQLITE_BUSY");});
 r.m.attachHubMemberExposures(r.api);
 expect(r.rows()).toEqual([]);
 r.m.hubPolicyAttention.reconcile();r.m.hubPolicyAttention.reconcile();
 expect(admit).toHaveBeenCalledTimes(2);
 expect(r.rows()).toHaveLength(1);
 expect(r.rows()[0]).toMatchObject({key:"hub-policy-hold:desk:h1",state:"queued"});
});

it("across a restart: an old hold's queued notice is withdrawn and the new hold's is admitted (Prism #4752 2)",()=>{
 const a=rig();a.set([hold()]);a.m.attachHubMemberExposures(a.api);
 expect(a.rows().map((x:any)=>x.state)).toEqual(["queued"]);
 down(a);
 const b=rig(a.m.dataDir);b.set([hold({holdId:"h2"})]);b.m.attachHubMemberExposures(b.api);
 expect(b.rows().map((x:any)=>[x.key,x.state])).toEqual([["hub-policy-hold:desk:h1","cancelled"],["hub-policy-hold:desk:h2","queued"]]);
});

it("a Hub runtime without holds cannot end anything: a queued notice stays",()=>{
 const r=rig();r.set([hold()]);r.m.attachHubMemberExposures(r.api);
 r.m.attachHubMemberExposures({});
 expect(r.rows()[0].state).toBe("queued");
 expect(r.m.hubPolicyHolds()).toHaveLength(1);
});
