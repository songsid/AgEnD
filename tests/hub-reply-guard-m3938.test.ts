import {randomUUID} from "node:crypto";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import pino from "pino";
import {afterEach,expect,it,vi} from "vitest";
import {Daemon} from "../src/daemon.js";
import {FleetManager} from "../src/fleet-manager.js";
import {freezeHubRequestSnapshot} from "../src/request-hub-context.js";
import {HubReplyInputs,hubReplyRecoveryPrompt} from "../src/hub-reply-route.js";
const roots:string[]=[];
afterEach(()=>{vi.useRealTimers();for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
const accepted=(kind:"direct"|"room"="direct")=>freezeHubRequestSnapshot({version:1,kind,messageId:randomUUID(),roomId:randomUUID(),exposureId:"12345678-1234-4234-8234-123456789012",actor:{kind:"person",platform:"hub",hubId:randomUUID(),id:"directory/person"},destination:{agent:"worker",exposureId:"12345678-1234-4234-8234-123456789012",incarnation:"a".repeat(64)},questionSha256:"b".repeat(64)});
function fixture(kind:"direct"|"room"="direct"){
 const root=mkdtempSync(join(tmpdir(),"m3938-guard-"));roots.push(root);
 const d:any=new Daemon("worker",{backend:"claude-code",working_directory:root,log_level:"silent",restart_policy:{max_retries:0,backoff:"linear",reset_after:0},context_guardian:{grace_period_ms:600000,max_age_hours:0}}as any,root,true,{binaryName:"claude",replyCompletionGuard:true}as any,undefined,pino({level:"silent"}));
 d.tmux={};d.deliverMessage=vi.fn(async()=>true);d.wake=vi.fn(async()=>{});d.mcpServerAlive=()=>({alive:true});d.ipcServer={broadcast:vi.fn(),send:vi.fn(()=>true)};
 const events:any[]=[];d.broadcastFleetMessage=(m:any)=>events.push(m);
 const a=accepted(kind),id=randomUUID(),cid=`hub-${kind==="room"?"room-":""}${randomUUID()}`,body="Include November in the sheet.";
 const meta={from_instance:"agend-hub",user:"instance:agend-hub",chat_id:"",message_id:`hubmsg-${cid.slice(4)}`,correlation_id:cid,request_kind:"query",requires_reply:"true"};
 const register=()=>d.registerHubReplyInput?.(id,a,cid,body,body);
 const send=async(input:any={})=>{d.handleFleetMessage({type:"fleet_inbound",content:body,meta,hub_reply_input_id:id,...input},()=>{});await Promise.resolve();await d.pasteLock;};
 return {d,a,id,cid,body,meta,register,send,events};
}
it.each(["direct","room"] as const)("M3938 accepted internal ingress arms the exact Hub obligation (%s)",async kind=>{
 const f=fixture(kind);f.register();await f.send();
 expect(f.d.turnReplyGuard.snapshot()).toMatchObject({target:{messageId:f.a.messageId,correlationId:f.cid,hubRoute:{binding:f.id,messageId:f.a.messageId}}});
});
it.each(["no-handle","invented-handle","changed-body","changed-sender"])("M3938 forged peer metadata cannot arm a Hub route: %s",async kind=>{
 const f=fixture();f.register();await f.send({...(kind==="changed-body"?{content:"Different request"}:kind==="changed-sender"?{}:{hub_reply_input_id:kind==="no-handle"?undefined:randomUUID()}),meta:{...f.meta,...(kind==="changed-sender"?{from_instance:"peer"}:{}),hub_reply_input_id:f.id}});
 expect(f.d.turnReplyGuard.snapshot()).toBeNull();
});
it("M3938 only an exact successful Hub report settles completion",async()=>{
 const f=fixture();f.register();await f.send();
 const manager:any=Object.create(FleetManager.prototype);Object.defineProperty(manager,"daemons",{value:new Map([["worker",f.d]])});manager.hubAnswerTurnKnownNone=()=>false;
 manager.hubReports=vi.fn(async()=>({ok:true,message:"Delivered to the Hub asker.",confirmed:{messageId:f.a.messageId,correlationId:f.cid}}));
 const base={caller:"worker",text:"done",callerCurrent:()=>true};
 await manager.hubReport({...base,correlationId:`hub-${randomUUID()}`});
 expect(f.d.turnReplyGuard.snapshot()?.completionDelivered).toBe(false);
 manager.hubReports=vi.fn(async()=>({ok:false,message:"Held"}));
 await manager.hubReport({...base,correlationId:f.cid});expect(f.d.turnReplyGuard.snapshot()?.completionDelivered).toBe(false);
 manager.hubReports=vi.fn(async()=>({ok:true,message:"Wrong message proof",confirmed:{messageId:randomUUID(),correlationId:f.cid}}));
 await manager.hubReport({...base,correlationId:f.cid});expect(f.d.turnReplyGuard.snapshot()?.completionDelivered).toBe(false);
 manager.hubReports=vi.fn(async()=>({ok:true,message:"Delivered to the Hub asker.",confirmed:{messageId:f.a.messageId,correlationId:f.cid}}));
 await manager.hubReport({...base,correlationId:f.cid});expect(f.d.turnReplyGuard.snapshot()?.completionDelivered).toBe(true);
});
it("M3938 a Hub ACK before submission confirmation settles that exact later arm",async()=>{
 const f=fixture();f.register();f.d.deliverMessage.mockImplementation(async()=>{f.d.captureHubReplyCompletion?.(f.cid)?.({ok:true,message:"ack",confirmed:{messageId:f.a.messageId,correlationId:f.cid}});return true;});await f.send();
 expect(f.d.turnReplyGuard.snapshot()?.completionDelivered).toBe(true);
});
it.each(["before-arm","after-arm"])("M3949 an ordinary reply begun before Hub paste confirmation cannot settle it: %s",async when=>{
 const f=fixture();f.register();let token:any;
 f.d.deliverMessage.mockImplementation(async()=>{
  token=f.d.turnReplyGuard.beginToolAttempt(true,true);
  if(when==="before-arm")f.d.turnReplyGuard.settleToolAttempt(token,true);
  return true;
 });
 await f.send();
 if(when==="after-arm")f.d.turnReplyGuard.settleToolAttempt(token,true);
 expect(f.d.turnReplyGuard.snapshot()).toMatchObject({completionDelivered:false,replyDelivered:false,replyAttempted:false});
 f.d.deliverMessage.mockImplementation(async()=>true);
 f.d.startReplyRecovery(f.d.turnReplyGuard.snapshot(),"no_valid_call");await f.d.pasteLock;
 expect(f.d.deliverMessage.mock.calls.at(-1)?.[0]).toContain(`correlation_id ${f.cid}`);
});
it("M3949 early ordinary replies leave the one timed Hub recovery and captured end intact",async()=>{
 vi.useFakeTimers();const f=fixture();f.register();
 f.d.deliverMessage.mockImplementationOnce(async()=>{
  const token=f.d.turnReplyGuard.beginToolAttempt(true,true);f.d.turnReplyGuard.settleToolAttempt(token,true);return true;
 });
 await f.send();f.d.hubAnswerTurnBegins(f.cid);f.d.turnReplyGuard.noteTurnActivity();
 f.d.captureAndEvaluateInstanceState=vi.fn(async()=>f.d.maybeConfirmReplyGuardIdle());
 const initial=f.d.deliverMessage.mock.calls.length;f.d.maybeProxyReplyOnTurnEnd();
 await vi.advanceTimersByTimeAsync(59_999);expect(f.d.deliverMessage).toHaveBeenCalledTimes(initial);
 expect(f.events.filter(m=>m.type==="hub_question_turn_ended")).toHaveLength(0);
 await vi.advanceTimersByTimeAsync(1);await f.d.pasteLock;
 expect(f.d.deliverMessage).toHaveBeenCalledTimes(initial+1);
 expect(f.d.deliverMessage.mock.calls.at(-1)?.[0]).toContain(`correlation_id ${f.cid}`);
 expect(f.d.turnReplyGuard.snapshot()?.phase).toBe("recovering");
 f.d.turnReplyGuard.noteTurnActivity();f.d.maybeProxyReplyOnTurnEnd();
 expect(f.d.turnReplyGuard.snapshot()).toBeNull();
 expect(f.events.filter(m=>m.type==="hub_question_turn_ended")).toEqual([{type:"hub_question_turn_ended",correlationId:f.cid}]);
});
it.each(["reply","react","report_result","hub_room_post","edit_message"])("M3938 ordinary %s results cannot settle the Hub obligation",async tool=>{
 const f=fixture();const routes=new HubReplyInputs(()=>"fixture-owner");routes.register(f.id,f.a,f.cid,f.body,f.body);
 f.d.turnReplyGuard.arm(routes.target(routes.capture(f.id,f.body,f.meta)!));
 const dispatched=vi.fn((_tool:string,_args:unknown,respond:(result:unknown)=>void)=>{respond({messageId:"sent"});return true;});
 f.d.handleTrackedToolCall({tool,args:tool==="report_result"?{target_instance:"peer",summary:"peer report",correlation_id:"peer"}:{text:"local answer",emoji:"👍"},requestId:1},undefined,{current:()=>true,send:()=>true,dispatch:dispatched});
 expect(dispatched).toHaveBeenCalledOnce();
 expect(f.d.turnReplyGuard.snapshot()?.completionDelivered).toBe(false);
});
it("M3938 an old Hub ACK cannot settle the next guard generation",async()=>{
 const f=fixture();f.register();await f.send();const old=f.d.captureHubReplyCompletion?.(f.cid);
 f.d.turnReplyGuard.complete(f.d.turnReplyGuard.snapshot().generation);
 const id=randomUUID(),a=accepted(),cid=`hub-${randomUUID()}`;f.d.registerHubReplyInput?.(id,a,cid,"next","next");
 await f.send({content:"next",meta:{...f.meta,correlation_id:cid,message_id:`hubmsg-${cid.slice(4)}`},hub_reply_input_id:id});old?.({ok:true,message:"old ACK",confirmed:{messageId:f.a.messageId,correlationId:f.cid}});
 expect(f.d.turnReplyGuard.snapshot()).toMatchObject({completionDelivered:false,target:{correlationId:cid}});
});
it("M3949 an outstanding Hub ACK cannot satisfy a later person turn",async()=>{
 const f=fixture();f.register();await f.send();const settle=f.d.captureHubReplyCompletion(f.cid);
 f.d.turnReplyGuard.complete(f.d.turnReplyGuard.snapshot().generation);
 f.d.turnReplyGuard.arm({chatId:"person-channel",messageId:"next-person-message"});
 settle({ok:true,message:"old Hub ACK",confirmed:{messageId:f.a.messageId,correlationId:f.cid}});
 expect(f.d.turnReplyGuard.snapshot()).toMatchObject({completionDelivered:false,replyDelivered:false,target:{messageId:"next-person-message"}});
});
it("M3938 existing recovery names the exact cid and question, never proxies raw final text",async()=>{
 const f=fixture();f.register();await f.send();f.d.startReplyRecovery(f.d.turnReplyGuard.snapshot(),"malformed_call");await f.d.pasteLock;
 const prompt=f.d.deliverMessage.mock.calls.at(-1)?.[0];expect(prompt).toContain(f.cid);expect(prompt).toContain(f.body);expect(prompt).toContain("report_result to agend-hub");
});
it("M3938 a real idle edge waits for guard recovery; final completion emits one captured end",async()=>{
 vi.useFakeTimers();const f=fixture();f.register();await f.send();f.d.hubAnswerTurnBegins(f.cid);
 f.d.noteTurnEdge("working");f.d.hubRoomTranscriptActivity++;f.d.noteTurnEdge("idle");await vi.advanceTimersByTimeAsync(5000);
 expect(f.events.filter(m=>m.type==="hub_question_turn_ended")).toHaveLength(0);
 const generation=f.d.turnReplyGuard.snapshot()?.generation;expect(f.d.turnReplyGuard.complete(generation)).toBe(true);expect(f.d.turnReplyGuard.complete(generation)).toBe(false);
 expect(f.events.filter(m=>m.type==="hub_question_turn_ended")).toEqual([{type:"hub_question_turn_ended",correlationId:f.cid}]);
});
it("M3938 route records are immutable and withdrawn on runtime replacement",()=>{
 let owner="launch1";const inputs=new HubReplyInputs(()=>owner),a=accepted(),id=randomUUID(),cid=`hub-${randomUUID()}`,meta={from_instance:"agend-hub",request_kind:"query",correlation_id:cid,message_id:`hubmsg-${cid.slice(4)}`};
 inputs.register(id,a,cid,"body","exact question");const route=inputs.capture(id,"body",meta)!;expect(Object.isFrozen(route)).toBe(true);expect(hubReplyRecoveryPrompt(route)).toContain(cid);
 owner="launch2";expect(inputs.capture(id,"body",meta)).toBeNull();expect(inputs.target(route)).toBeNull();expect(inputs.routeForCid(cid)).toBeNull();
});

it("M3938 an internal route handle is consumed once, with no duplicate pane submission",async()=>{
 const f=fixture();f.register();await f.send();const generation=f.d.turnReplyGuard.snapshot()?.generation;
 const writes=f.d.deliverMessage.mock.calls.length;await f.send();expect(f.d.deliverMessage).toHaveBeenCalledTimes(writes);expect(f.d.turnReplyGuard.snapshot()?.generation).toBe(generation);
});
it("M3938 a failed pane submission withdraws its private route",async()=>{
 const f=fixture();f.register();f.d.deliverMessage.mockResolvedValue(false);await f.send();
 expect(f.d.captureHubReplyCompletion?.(f.cid)).toBeNull();
});
it("M3938 completion cannot close a different Hub turn marker",async()=>{
 const f=fixture();f.register();await f.send();const other=`hub-${randomUUID()}`;
 f.d.setHubAnswerTurn({correlationId:other,contactLimit:true,sawWorking:true,restored:false,startedAt:Date.now()});
 f.d.turnReplyGuard.complete(f.d.turnReplyGuard.snapshot().generation);
 expect(f.d.hubAnswerTurn?.correlationId).toBe(other);expect(f.events.filter(m=>m.type==="hub_question_turn_ended")).toHaveLength(0);
});
it("M3938 Hub targets never use an owner's channel proxy",async()=>{
 const f=fixture();f.register();await f.send();const adapters=vi.fn(()=>[]);f.d.messageBus.getAllAdapters=adapters;f.d.fleetTransportAvailable=()=>false;
 expect(await f.d.deliverDaemonReply("private result","test","test",f.d.turnReplyGuard.snapshot().target)).toBe(false);expect(adapters).not.toHaveBeenCalled();
});

it("M3938 a saved but unacknowledged room report does not claim completion or trigger a duplicate attempt",async()=>{
 const f=fixture("room");f.register();await f.send();const settle=f.d.captureHubReplyCompletion(f.cid);settle({ok:true,message:"Saved; waiting for ACK"});
 expect(f.d.turnReplyGuard.snapshot()).toMatchObject({replyAttempted:true,completionDelivered:false,replyAttemptFailed:false});
});
it("M3938 a new independently delivered Hub turn retires the previous obligation instead of replacing it",async()=>{
 const f=fixture();f.register();await f.send();const generation=f.d.turnReplyGuard.snapshot().generation,old=f.d.captureHubReplyCompletion(f.cid);
 const a=accepted(),cid=`hub-${randomUUID()}`,id=randomUUID();f.d.registerHubReplyInput(id,a,cid,"next","next");await f.send({content:"next",meta:{...f.meta,correlation_id:cid,message_id:`hubmsg-${cid.slice(4)}`},hub_reply_input_id:id});
 expect(f.d.turnReplyGuard.snapshot().generation).toBeGreaterThan(generation);old({ok:true,message:"old",confirmed:{messageId:f.a.messageId,correlationId:f.cid}});expect(f.d.turnReplyGuard.snapshot().completionDelivered).toBe(false);
});
it("M3938 only a confirmed room reaction acknowledgement completes; a gesture does not",async()=>{
 const f=fixture("room");f.register();await f.send();const settle=f.d.captureHubReplyCompletion(f.cid,false);settle({ok:true,message:"Reacted"});expect(f.d.turnReplyGuard.snapshot()).toMatchObject({completionDelivered:false,replyAttempted:false});
 settle({ok:true,message:"Acknowledged",confirmed:{messageId:f.a.messageId,correlationId:f.cid}});expect(f.d.turnReplyGuard.snapshot().completionDelivered).toBe(true);
});

it("M3938 an answer confirmed during recovery delivery is not a reminder failure",async()=>{
 const f=fixture();f.register();await f.send();const failed=vi.spyOn(f.d,"reportUnrecoveredReplyDrop");
 f.d.deliverMessage.mockImplementation(async()=>{f.d.captureHubReplyCompletion(f.cid)({ok:true,message:"ack",confirmed:{messageId:f.a.messageId,correlationId:f.cid}});return false;});
 f.d.startReplyRecovery(f.d.turnReplyGuard.snapshot(),"malformed_call");await f.d.pasteLock;
 expect(failed).not.toHaveBeenCalled();expect(f.d.turnReplyGuard.snapshot()).toBeNull();
});
