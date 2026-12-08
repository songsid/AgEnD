/** #4972: in a Hub answer turn, a shared agent may hand a task to its own Fleet team; nothing else changes. */
import {randomUUID} from "node:crypto";
import {mkdtempSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {afterEach,expect,it,vi} from "vitest";
import {DeliveryOutbox} from "../src/delivery-outbox.js";
import {makeRequestContextRelay} from "../src/request-context-relay.js";
import {assertRequestContextOperation,assertRequestHubContactImage,REQUEST_CONTEXT_POLICY_COPY} from "../src/request-context-policy.js";
import {captureRequestContextCall} from "../src/request-context-call.js";
import {requestContextDigest} from "../src/request-context-store.js";
import {FleetManager} from "../src/fleet-manager.js";
import type {RequestContextV1} from "../src/request-context-protocol.js";
import type {RequestContextRuntimeOwner} from "../src/request-context-turns.js";

const clean:Array<()=>void>=[];afterEach(()=>{for(const f of clean.splice(0).reverse())f();});
const owner=(instance:string):RequestContextRuntimeOwner=>({instance,incarnation:"v1",workGeneration:"w",daemonBootId:`boot-${instance}`,spawnGeneration:1,launchFenceEpoch:0,deliveryEpoch:0});
/** Live fleet.yaml teams: the leader's team has "dev"; "outsider" is on another team; "loner" on none. */
function fixture(){
 const dir=mkdtempSync(join(tmpdir(),"hub-team-4972-"));clean.push(()=>rmSync(dir,{recursive:true,force:true}));
 const box=new DeliveryOutbox(join(dir,"outbox.db"),"fixture",{requestContextDispatchVersion:1,requestContextRelayVersion:1});clean.push(()=>box.close());box.activateRequestContextBarrier();
 const teams:Record<string,{members:string[]}>={core:{members:["leader","dev"]},other:{members:["outsider"]}};
 const fleet=Object.create(FleetManager.prototype) as FleetManager;(fleet as any).fleetConfig={teams};
 (fleet as any).deliveryOutbox=box;const hubTeam=fleet.requestHubTeam();
 const rootId=randomUUID(),context:RequestContextV1={ref:{version:1,contextId:rootId,rootContextId:rootId},rootEvidenceRef:"fixture",ingress:"hub",initiatingActor:{kind:"person",platform:"hub",hubId:randomUUID(),id:"directory/demo-person",displayName:"Demo person"},source:{instance:"leader",incarnation:"v1"},sourceAudience:{kind:"hub",ref:randomUUID()}};
 const host={current:()=>true,incarnation:()=>"v1",person:()=>null,adminOf:()=>false,canDecide:()=>true,canManage:()=>true,rootRetired:()=>true,accepted:vi.fn(),hubTeam};
 const relay=makeRequestContextRelay(box,host);
 const admissionFor=(ctx:RequestContextV1,instance:string)=>({coverage:"covered"as const,lease:captureRequestContextCall({token:randomUUID(),inputId:"input",context:ctx,wireSha256:requestContextDigest("wire"),owner:owner(instance)},()=>true)});
 const leader=admissionFor(context,"leader");
 const call=(tool:string,args:Record<string,unknown>,admission=leader,instance="leader")=>assertRequestContextOperation({instance,tool,args,admission,hubTeam});
 const image=(source:string,target:string,meta:Record<string,string>,correlationId=randomUUID())=>({operationId:randomUUID(),sourceInstance:source,sourceDaemonBootId:`boot-${source}`,targetInstance:target,targetSession:target,kind:"fleet_inbound",correlationId,payload:{type:"fleet_inbound",content:"Synthetic task",meta:{from_instance:source,...meta}},requestedKind:"fleet_inbound"});
 return {box,relay,host,teams,fleet,hubTeam,context,leader,admissionFor,call,image};
}

it("allows delegate_task and a task-kind send to a teammate, carrying the Hub context as a relay", () => {
 const f=fixture();
 expect(f.call("delegate_task",{target_instance:"dev",task:"Check the flow"})).toMatchObject({kind:"relay",tool:"delegate_task",context:f.context});
 expect(f.call("send_to_instance",{instance_name:"dev",message:"Check",request_kind:"task"})).toMatchObject({kind:"relay",context:f.context});
 // Ordinary questions to anyone are unchanged.
 expect(f.call("send_to_instance",{instance_name:"outsider",message:"Hi",request_kind:"query"}).kind).toBe("relay");
});

it.each([["outsider","another team"],["loner","no team"],["agend-hub","the Hub"],["leader","itself"]])("refuses a task to %s (%s) with the team text", target => {
 const f=fixture();
 expect(()=>f.call("delegate_task",{target_instance:target,task:"x"})).toThrow(REQUEST_CONTEXT_POLICY_COPY.en.team);
 expect(()=>f.call("send_to_instance",{instance_name:target,message:"x",request_kind:"task"})).toThrow(REQUEST_CONTEXT_POLICY_COPY.en.team);
});

it("refuses with the team text when the Fleet gives no team answer, and when the leader is on no team", () => {
 const f=fixture();
 expect(()=>assertRequestContextOperation({instance:"leader",tool:"delegate_task",args:{target_instance:"dev",task:"x"},admission:f.leader})).toThrow(REQUEST_CONTEXT_POLICY_COPY.en.team);
 f.teams.core!.members=["dev"];
 expect(()=>f.call("delegate_task",{target_instance:"dev",task:"x"})).toThrow(REQUEST_CONTEXT_POLICY_COPY.en.team);
 expect(REQUEST_CONTEXT_POLICY_COPY["zh-TW"].team).toBe("沒有變更：處理 Hub 請求時，只有被分享的 Agent 能交派任務，而且只能交給它自己的團隊。");
});

it("reads team membership at call time: a removed teammate is refused at once, at the call and at the gate", () => {
 const f=fixture(),out=f.relay.admit(f.image("leader","dev",{requires_reply:"true",request_kind:"task"}),{instance:"leader",tool:"delegate_task",args:{target_instance:"dev",task:"x"},admission:f.leader},()=>true);
 const stored={...f.box.requestContextForDelivery(out.deliveryId)!,context:f.context},row=f.box.get(out.deliveryId)!;
 expect(stored.binding.verb).toBe("delegate_task");
 expect(assertRequestHubContactImage(stored.context,stored.binding,row as never,f.hubTeam)).toBe(true);
 f.teams.core!.members=["leader"];
 expect(()=>f.call("delegate_task",{target_instance:"dev",task:"x"})).toThrow(REQUEST_CONTEXT_POLICY_COPY.en.team);
 expect(()=>assertRequestHubContactImage(stored.context,stored.binding,row as never,f.hubTeam)).toThrow(REQUEST_CONTEXT_POLICY_COPY.en.team);
 expect(()=>f.relay.admit(f.image("leader","dev",{requires_reply:"true",request_kind:"task"}),{instance:"leader",tool:"delegate_task",args:{target_instance:"dev",task:"x"},admission:f.leader},()=>true)).toThrow(REQUEST_CONTEXT_POLICY_COPY.en.team);
 // The outbox's own admission recheck uses the gate host's team answer too, and refuses without one.
 const again={...f.image("leader","dev",{requires_reply:"true",request_kind:"task"}),operationId:stored.binding.operationId};
 expect(()=>f.box.admitWithRequestContext(again as never,f.context,stored.binding,f.hubTeam)).toThrow(REQUEST_CONTEXT_POLICY_COPY.en.team);
 expect(()=>f.box.admitWithRequestContext(again as never,f.context,stored.binding)).toThrow(REQUEST_CONTEXT_POLICY_COPY.en.team);
});

it("keeps forwards and steering refused for a teammate task", () => {
 const f=fixture();
 expect(()=>f.call("delegate_task",{target_instance:"dev",task:"x",forwards:["old-owner-receipt"]})).toThrow(REQUEST_CONTEXT_POLICY_COPY.en.forwards);
 expect(()=>f.call("send_to_instance",{instance_name:"dev",message:"x",request_kind:"task",steer:true})).toThrow(REQUEST_CONTEXT_POLICY_COPY.en.steer);
});

it("the teammate's turn inherits the Hub context and its limits, and its reply returns to the shared agent, not to the Hub", () => {
 const f=fixture(),selector=randomUUID();
 const out=f.relay.admit(f.image("leader","dev",{requires_reply:"true",request_kind:"task",correlation_id:selector},selector),{instance:"leader",tool:"delegate_task",args:{target_instance:"dev",task:"x"},admission:f.leader},()=>true);
 expect(f.box.get(out.deliveryId)!.payload.content).toContain("not owner authority");
 expect(f.box.requestContextReturns.get(out.deliveryId)).toMatchObject({state:"open",requester:{instance:"leader"},responder:{instance:"dev"}});
 // The teammate's own turn, as the outbox builds it from the delivery.
 const received=f.box.prepareRequestContextDeliveryInput(out.deliveryId,1,owner("dev"),requestContextDigest("wire"),()=>true);
 const child=received.context!;expect(child).toMatchObject({ingress:"hub",initiatingActor:f.context.initiatingActor,sourceAudience:f.context.sourceAudience,source:{instance:"dev"}});
 const dev=f.admissionFor(child,"dev"),as=(tool:string,args:Record<string,unknown>={})=>f.call(tool,args,dev,"dev");
 expect(()=>as("task",{action:"create",title:"x"})).toThrow(REQUEST_CONTEXT_POLICY_COPY.en.tasks);
 expect(()=>as("create_schedule")).toThrow(REQUEST_CONTEXT_POLICY_COPY.en.schedules);
 expect(()=>as("create_instance")).toThrow(REQUEST_CONTEXT_POLICY_COPY.en.agents);
 expect(()=>as("create_team")).toThrow(REQUEST_CONTEXT_POLICY_COPY.en.teams);
 expect(()=>as("post_decision")).toThrow(REQUEST_CONTEXT_POLICY_COPY.en.decisions);
 expect(()=>as("broadcast")).toThrow(REQUEST_CONTEXT_POLICY_COPY.en.broadcast);
 expect(()=>as("send_to_instance",{instance_name:"leader",forwards:["old-owner-receipt"]})).toThrow(REQUEST_CONTEXT_POLICY_COPY.en.forwards);
 expect(()=>as("delegate_task",{target_instance:"outsider",task:"x"})).toThrow(REQUEST_CONTEXT_POLICY_COPY.en.team);
 // #4975 review: the teammate passes no task on, even to its own other team, nor back to the shared agent; it reports.
 f.teams.other!.members=["outsider","dev"];
 expect(()=>as("delegate_task",{target_instance:"outsider",task:"x"})).toThrow(REQUEST_CONTEXT_POLICY_COPY.en.team);
 expect(()=>as("send_to_instance",{instance_name:"outsider",message:"x",request_kind:"task"})).toThrow(REQUEST_CONTEXT_POLICY_COPY.en.team);
 expect(()=>as("delegate_task",{target_instance:"leader",task:"x"})).toThrow(REQUEST_CONTEXT_POLICY_COPY.en.team);
 f.teams.core!.members.push("rev");expect(()=>as("delegate_task",{target_instance:"rev",task:"x"})).toThrow(REQUEST_CONTEXT_POLICY_COPY.en.team);
 expect(()=>f.relay.admit(f.image("dev","outsider",{requires_reply:"true",request_kind:"task"}),{instance:"dev",tool:"delegate_task",args:{target_instance:"outsider",task:"x"},admission:dev},()=>true)).toThrow(REQUEST_CONTEXT_POLICY_COPY.en.team);
 expect(as("send_to_instance",{instance_name:"outsider",message:"x",request_kind:"query"}).kind).toBe("relay");
 // Its answer to the Hub is never a relay; the Hub's own binding (representative.report) answers only the asked agent.
 expect(()=>f.relay.admit(f.image("dev","agend-hub",{correlation_id:"hub-x"}),{instance:"dev",tool:"report_result",args:{target_instance:"agend-hub"},admission:dev},()=>true)).toThrow();
 // Its report to the shared agent closes the return and comes back in the shared agent's own context.
 const reply=f.relay.admit(f.image("dev","leader",{correlation_id:selector},selector),{instance:"dev",tool:"report_result",args:{target_instance:"leader"},admission:dev},()=>true);
 expect(f.box.requestContextReturns.get(out.deliveryId)).toMatchObject({state:"answered",responseDeliveryId:reply.deliveryId});
 const back=f.box.prepareRequestContextDeliveryInput(reply.deliveryId,1,owner("leader"),requestContextDigest("wire"),()=>true);
 expect(back.context?.ref.parentContextId).toBe(f.context.ref.contextId);expect(back.context?.source.instance).toBe("leader");
 // The shared agent's turn after the report is a child context, and it can still hand off to its team.
 const again=f.admissionFor(back.context!,"leader");
 expect(f.call("delegate_task",{target_instance:"dev",task:"y"},again)).toMatchObject({kind:"relay",context:back.context});
 expect(()=>f.call("delegate_task",{target_instance:"outsider",task:"y"},again)).toThrow(REQUEST_CONTEXT_POLICY_COPY.en.team);
 expect(f.relay.admit(f.image("leader","dev",{requires_reply:"true",request_kind:"task"}),{instance:"leader",tool:"delegate_task",args:{target_instance:"dev",task:"y"},admission:again},()=>true).deliveryId).toBeTruthy();
});

it("a task queued before the teammate left the team is not delivered: both paths' pre-input check refuses, and the row is cancelled with its return", async () => {
 const f=fixture(),fm=new FleetManager(mkdtempSync(join(tmpdir(),"hub-team-4972-fm-")));
 fm.deliveryOutbox=f.box;(fm as any).fleetConfig={teams:f.teams,instances:{dev:{}}};(fm as any).requestContextRelay=f.relay;
 const queued=f.relay.admit(f.image("leader","dev",{requires_reply:"true",request_kind:"task"}),{instance:"leader",tool:"delegate_task",args:{target_instance:"dev",task:"x"},admission:f.leader},()=>true);
 const current=(id:string)=>(fm as any).contactDeliveryCurrent(f.box.get(id)!) as boolean;
 expect(current(queued.deliveryId)).toBe(true);
 // An ordinary (non-task) Hub relay is untouched by the team fence.
 const query=f.relay.admit(f.image("leader","outsider",{request_kind:"query"}),{instance:"leader",tool:"send_to_instance",args:{instance_name:"outsider"},admission:f.leader},()=>true);
 f.teams.core!.members=["leader"];
 expect(current(queued.deliveryId)).toBe(false);expect(current(query.deliveryId)).toBe(true);
 const claimed=f.box.claimNext("fixture",()=>"boot-dev",new Set(["outsider"]))!;expect(claimed.deliveryId).toBe(queued.deliveryId);
 const deliver=vi.spyOn(fm,"deliverToInstance").mockImplementation(async (_t,_p,options)=>options?.stillCurrent?.()!==false);
 await (fm as any).dispatchDurableDelivery(claimed);
 expect(deliver).toHaveBeenCalledTimes(1);
 expect(f.box.get(queued.deliveryId)).toMatchObject({state:"cancelled",lastError:"The target left the shared agent's team before input"});
 expect(f.box.requestContextReturns.get(queued.deliveryId)?.state).not.toBe("open");
 // The Windows path runs the same check in beforeStart, and cancels the same way.
 f.teams.core!.members=["leader","dev"];
 const second=f.relay.admit(f.image("leader","dev",{requires_reply:"true",request_kind:"task"}),{instance:"leader",tool:"delegate_task",args:{target_instance:"dev",task:"y"},admission:f.leader},()=>true);
 f.teams.core!.members=["leader"];
 const claimed2=f.box.claimNext("fixture",()=>"boot-dev",new Set(["outsider"]))!;expect(claimed2.deliveryId).toBe(second.deliveryId);
 const execute=vi.fn(async (_t:string,_p:unknown,o:{beforeStart():void})=>{o.beforeStart();return {status:"completed"};});
 (fm as any).nativeInstanceRuntime=()=>({execute});
 await (fm as any).dispatchNativeDurableDelivery(claimed2);
 expect(execute).toHaveBeenCalledTimes(1);
 expect(f.box.get(second.deliveryId)).toMatchObject({state:"cancelled",lastError:"The target left the shared agent's team before input"});
});
