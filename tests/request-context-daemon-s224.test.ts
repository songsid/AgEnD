import {assertRequestContextOperation} from "../src/request-context-policy.js";
import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Daemon } from "../src/daemon.js";
import { FleetManager } from "../src/fleet-manager.js";
import { RequestContextLocalTurns, type PreparedRequestContextInput } from "../src/request-context-turns.js";
import { deliveryContentDigest } from "../src/delivery-outbox.js";
const roots: string[] = [];
afterEach(() => { vi.restoreAllMocks(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const logger: any = { info() {}, error() {}, warn() {}, debug() {}, child() { return logger; } };
function rig(enabled = true, registration?:import("../src/request-context-fence.js").RequestContextRegistrationGate) {
  const root = mkdtempSync(join(tmpdir(), "agend-s224-local-")); roots.push(root);
  const dir = join(root, "instances", "worker"); mkdirSync(dir, { recursive: true });
  const daemon: any = new Daemon("worker", { working_directory: root, log_level: "silent", backend: "claude-code" } as any, dir, true, undefined, undefined, logger);
  const inputs = new Map<string, PreparedRequestContextInput>(), contexts = new Map<string, any>();
  const turns = new RequestContextLocalTurns({ registration, input: id => inputs.get(id) ?? null, context: id => contexts.get(id) ?? null,
    retain: c => { contexts.set(c.ref.contextId, c); }, canManage: () => true, recovery: () => null, saveRecovery: () => {} });
  if (enabled) daemon.setRequestContextLocalLifecycle(turns, () => ({ incarnation: "incarnation", workGeneration: "session" }));
  daemon.ipcServer = { send: vi.fn(() => true) };
  const frames: Record<string, unknown>[] = []; vi.spyOn(daemon, "broadcastFleetMessage").mockImplementation((frame: any) => { frames.push(frame); });
  vi.spyOn(daemon, "fleetTransportAvailable").mockReturnValue(true);
  const socket = {} as any; daemon.socketSessionNames.set(socket, "worker");
  const bind = (id: string, ingress: "owner" | "guest" | "hub" = "guest") => {
    const contextId = randomUUID(), text = `[agend-request-input:${id}]\nSynthetic question`;
    inputs.set(id, { inputId: id, wireSha256: deliveryContentDigest(text), owner: daemon.requestContextOwner(), proof: { kind: "independent" },
      context: { ref: { version: 1, contextId, rootContextId: contextId }, rootEvidenceRef: "accepted-fixture", ingress,
        initiatingActor: ingress==="hub"?{kind:"person",platform:"hub",hubId:"demo-hub",id:"directory/demo-person"}:{ kind: "person", platform: "discord", userId: ingress === "owner" ? "demo-admin" : "demo-person" },
        source: { instance: "worker", incarnation: "incarnation" }, sourceAudience: { kind: "web", ref: randomUUID() } } });
    daemon.bindRequestContextWrite(id, text, false); return daemon.requestContextTurnSnapshot();
  };
  const call = () => { daemon.handleOwnedToolCall({ type: "tool_call", tool: "send_to_instance", args: { instance_name: "target", message: "synthetic" }, requestId: 1 }, socket); return frames.at(-1)!; };
  const fm: any = new FleetManager(root); fm.daemons.set("worker", daemon); vi.spyOn(fm, "checkToolPermission").mockReturnValue({allowed:true}); const ipc = { send: vi.fn(() => true) }; if(registration)fm.setRequestContextDrainRegistration(registration);fm.instanceIpcClients.set("worker", ipc);if(registration)fm.observeRequestContextResponses("worker",ipc);
  const clearTimers = () => { for (const cb of daemon.pendingIpcRequests.values()) cb({ result: { sent: false } }); daemon.pendingIpcRequests.clear(); };
  return { daemon, turns, bind, frames, call, fm, ipc, socket, clearTimers };
}
it("S-230 publishes instructions only with the actual policy, owned turn and supported transport", () => {
  const f = rig();
  const before = f.daemon.buildBackendConfig(false).instructions;
  expect(before).not.toContain("## Hub request provenance");
  let published = false;
  f.daemon.bindRequestContextPolicy({ assert: assertRequestContextOperation, installed: () => published });
  expect(f.daemon.buildBackendConfig(false).instructions).toBe(before);
  published = true;
  const installedText = f.daemon.buildBackendConfig(false).instructions;
  expect(installedText.split("## Hub request provenance")).toHaveLength(2);
  expect(installedText).toContain("Hub");
  f.daemon.nativePaneLifecycle = { requestContextAvailable: () => false };
  expect(f.daemon.buildBackendConfig(false).instructions).toBe(before);
  f.daemon.nativePaneLifecycle = { requestContextAvailable: () => true };
  expect(f.daemon.buildBackendConfig(false).instructions).toBe(installedText);
  published = false;
  expect(f.daemon.buildBackendConfig(false).instructions).toBe(before);
  const off = rig(false);
  expect(() => off.daemon.bindRequestContextPolicy({ assert: assertRequestContextOperation })).toThrow(/owned turn/);
  expect(off.daemon.buildBackendConfig(false).instructions).not.toContain("## Hub request provenance");
});
it("first local hop mints only an opaque call id; delayed Fleet receipt cannot acquire B", () => {
  const f = rig(); const a = f.bind("a"), frame = f.call();
  const call = f.daemon.requestContextCall(frame.requestContextCallId); expect(call.admission.lease.snapshot).toEqual(a);
  expect(JSON.stringify(frame)).not.toContain(a.token); expect(JSON.stringify(frame)).not.toContain(a.context.ref.contextId);
  f.turns.ended(a, a.owner); f.bind("b", "owner");
  expect(f.fm.captureRequestContextIpcCall("worker", frame, f.ipc)).toBe(false);
  expect(f.fm.requestContextCallOf(frame)).toBeNull(); f.clearTimers();
});
it("a timely Fleet admission keeps original A after awaits, and never performs a late current-turn lookup", () => {
  const f = rig(); const a = f.bind("a"), frame = f.call();
  expect(f.fm.captureRequestContextIpcCall("worker", frame, f.ipc)).toBe(true);
  const captured = f.fm.requestContextCallOf(frame); expect(captured.admission.lease.snapshot.token).toBe(a.token);
  f.turns.ended(a, a.owner); f.bind("b", "owner");
  expect(captured.current()).toBe(false); expect(f.fm.requestContextCallOf(frame)).toBe(captured);
  expect(captured.admission.lease.snapshot.token).toBe(a.token); f.clearTimers();
});
it("an anchored abort does not block B input; B's contacts get an interrupted-launch operation scope", () => {
  const f = rig(); f.bind("a"); const write = f.daemon.requestContextWrite;
  write.ledger.observe([{ kind: "start", turnId: "owned" }, { kind: "user", turnId: "owned", text: write.text, at: write.at }, { kind: "end", turnId: "owned", end: "aborted" }]);
  f.daemon.settleRequestContextFromTranscript(); expect(f.daemon.requestContextTurnSnapshot()).toBeNull();
  expect(() => f.bind("b", "owner")).not.toThrow();
  const frame = f.call(); expect(f.fm.captureRequestContextIpcCall("worker", frame, f.ipc)).toBe(true);
  const captured = f.fm.requestContextCallOf(frame); expect(captured.current()).toBe(true);
  expect(captured.admission).toEqual({ coverage: "not-covered", reason: "interrupted-launch" }); f.clearTimers();
});
it("wrong daemon/connection and missing call ids refuse, while OFF retains the original IPC shape", () => {
  const f = rig(); f.bind("a"); const frame = f.call();
  expect(f.fm.captureRequestContextIpcCall("worker", frame, {})).toBe(false);
  expect(f.fm.captureRequestContextIpcCall("worker", { ...frame, sourceDaemonBootId: "other" }, f.ipc)).toBe(false);
  expect(f.fm.captureRequestContextIpcCall("worker", { ...frame, requestContextCallId: undefined }, f.ipc)).toBe(false); f.clearTimers();
  const off = rig(false), legacy = off.call(); expect(legacy.requestContextCallId).toBeUndefined(); expect(legacy.sourceDaemonBootId).toBeUndefined();
  expect(off.fm.captureRequestContextIpcCall("worker", legacy, off.ipc)).toBe(true); expect(off.fm.requestContextCallOf(legacy)).toBeNull(); off.clearTimers();
});
it("a fresh launch recovers coverage without clearing another request or an origin row", () => {
  const f = rig(); f.bind("a"); const write = f.daemon.requestContextWrite;
  write.ledger.observe([{ kind: "start", turnId: "owned" }, { kind: "user", turnId: "owned", text: write.text, at: write.at }, { kind: "end", turnId: "owned", end: "aborted" }]);
  f.daemon.settleRequestContextFromTranscript();
  f.daemon.spawnGeneration++; const fresh = f.bind("fresh", "owner"), frame = f.call();
  const captured = f.daemon.requestContextCall(frame.requestContextCallId);
  expect(captured.admission.coverage).toBe("covered"); expect(captured.admission.lease.snapshot.token).toBe(fresh.token); f.clearTimers();
});

it("an unknown or sibling helper socket never borrows this daemon's active requester", () => {
  const f = rig(); f.bind("a", "owner"); f.daemon.socketSessionNames.set(f.socket, "sibling");
  const frame = f.call(); const captured = f.daemon.requestContextCall(frame.requestContextCallId);
  expect(captured.admission).toEqual({ coverage: "not-covered", reason: "unbound-input" }); f.clearTimers();
});

it("S-224 captured local scope also loses its commit lease after role, IPC or published-daemon replacement",()=>{
 const f=rig();f.bind("a");const frame=f.call();expect(f.fm.captureRequestContextIpcCall("worker",frame,f.ipc)).toBe(true);const captured=f.fm.requestContextCallOf(frame);
 expect(captured.current()).toBe(true);f.fm.checkToolPermission.mockReturnValue({allowed:false,message:"revoked"});expect(captured.current()).toBe(false);
 f.fm.checkToolPermission.mockReturnValue({allowed:true});f.fm.instanceIpcClients.set("worker",{});expect(captured.current()).toBe(false);
 f.fm.instanceIpcClients.set("worker",f.ipc);f.fm.daemons.set("worker",{bootId:"replacement"});expect(captured.current()).toBe(false);f.clearTimers();
});

it("a retired call reports an unconfirmed outcome rather than implying that a committed effect was not done", () => {
 const f=rig(); const a=f.bind("a"); f.call();
 f.turns.ended(a,a.owner); f.bind("b","owner");
 f.clearTimers();
 expect(JSON.stringify(f.daemon.ipcServer.send.mock.calls)).toContain("outcome is unconfirmed");
 expect(JSON.stringify(f.daemon.ipcServer.send.mock.calls)).toContain("do not repeat");
});

it("the real user-cancel path flags turn cancellation while dialog keys keep their existing proof", async () => {
 const f=rig(); f.daemon.nativePaneLifecycle={};
 f.daemon.tmux={capturePane:vi.fn(async()=>"synthetic screen"),sendSpecialKey:vi.fn(async()=>true)};
 await f.daemon.sendEscape();
 expect(f.daemon.tmux.sendSpecialKey).toHaveBeenCalledWith("Escape",undefined,{kind:"dialog",screen:"synthetic screen",cancelTurn:true});
});

it("S-226 actual daemon and Fleet indexes last until their own completion, not a turn ending",()=>{
 const gate={assertRegistration:vi.fn()},f=rig(true,gate),snapshot=f.bind("a"),root=snapshot.context.ref.rootContextId,frame=f.call();
 expect(f.daemon.requestContextCallDrainView(root).references).toHaveLength(1);expect(f.fm.captureRequestContextIpcCall("worker",frame,f.ipc)).toBe(true);
 expect(f.fm.requestContextFleetDrainView(root).references).toHaveLength(1);f.turns.ended(snapshot,snapshot.owner);
 expect(f.fm.requestContextFleetDrainView(root).references).toHaveLength(1);
 (f.ipc.send as any)({type:"fleet_outbound_response",fleetRequestId:frame.fleetRequestId,result:{sent:false}});
 expect(f.fm.requestContextFleetDrainView(root).references).toEqual([]);f.clearTimers();expect(f.daemon.requestContextCallDrainView(root).references).toEqual([]);
});
it("S-226 a fenced local call is refused before dispatch and cannot enter either index",()=>{
 const gate={assertRegistration:vi.fn()},f=rig(true,gate),snapshot=f.bind("a"),root=snapshot.context.ref.rootContextId;
 gate.assertRegistration.mockImplementation(()=>{throw Error("root draining");});
 f.daemon.handleOwnedToolCall({tool:"send_to_instance",args:{instance_name:"target",message:"synthetic"},requestId:2},f.socket);
 expect(f.frames).toEqual([]);expect(f.daemon.requestContextCallDrainView(root).references).toEqual([]);expect(f.daemon.ipcServer.send).toHaveBeenCalledWith(f.socket,expect.objectContaining({error:expect.stringContaining("unavailable")}));
});
it("S-226 Fleet refuses a newly fenced captured call without dropping an already active daemon call",()=>{
 const gate={assertRegistration:vi.fn()},f=rig(true,gate),snapshot=f.bind("a"),frame=f.call();gate.assertRegistration.mockImplementation(()=>{throw Error("root draining");});
 expect(f.fm.captureRequestContextIpcCall("worker",frame,f.ipc)).toBe(false);expect(f.fm.requestContextFleetDrainView(snapshot.context.ref.rootContextId).references).toEqual([]);f.clearTimers();
});
it("R1 an uncovered local and Fleet call references no retained root",()=>{
 const gate={assertRegistration:vi.fn()},f=rig(true,gate),root=randomUUID(),frame=f.call();expect(f.daemon.requestContextCallDrainView(root)).toMatchObject({unknown:false,references:[]});
 expect(f.fm.captureRequestContextIpcCall("worker",frame,f.ipc)).toBe(true);expect(f.fm.requestContextFleetDrainView(root)).toMatchObject({unknown:false,references:[]});f.clearTimers();
});
it("R1 reconnect purges the old IPC inventory and a new daemon boot can reuse its response sequence",()=>{
 const gate={assertRegistration:vi.fn()},f=rig(true,gate),a=f.bind("a"),first=f.call();expect(f.fm.captureRequestContextIpcCall("worker",first,f.ipc)).toBe(true);
 const oldIpc=f.ipc,newIpc={send:vi.fn(()=>true)};f.fm.instanceIpcClients.set("worker",newIpc);f.fm.purgeRequestContextIpcCalls("worker",oldIpc);expect(f.fm.requestContextFleetDrainView(a.context.ref.rootContextId).references).toEqual([]);
 f.clearTimers();f.turns.fence();f.daemon.bootId="second-boot";f.daemon.fleetRequestSeq=0;const b=f.bind("b"),second=f.call();expect(second.fleetRequestId).toBe(first.fleetRequestId);
 expect(f.fm.captureRequestContextIpcCall("worker",second,newIpc)).toBe(true);(f.ipc.send as any)({type:"fleet_outbound_response",fleetRequestId:first.fleetRequestId});expect(f.fm.requestContextFleetDrainView(b.context.ref.rootContextId).references).toHaveLength(1);
 f.fm.observeRequestContextResponses("worker",newIpc);(newIpc.send as any)({type:"fleet_outbound_response",fleetRequestId:second.fleetRequestId});expect(f.fm.requestContextFleetDrainView(b.context.ref.rootContextId).references).toEqual([]);f.clearTimers();
});
it("R1 an empty response key is refused rather than inserted as an unknown Fleet reference",()=>{
 const f=rig(true,{assertRegistration:vi.fn()}),a=f.bind("a"),frame=f.call();expect(f.fm.captureRequestContextIpcCall("worker",{...frame,fleetRequestId:""},f.ipc)).toBe(false);expect(f.fm.requestContextFleetDrainView(a.context.ref.rootContextId)).toMatchObject({unknown:false,references:[]});f.clearTimers();
});
it("R1 actual IPC replacement and disconnect retire only that connection's call inventory",async()=>{
 const f=rig(true,{assertRegistration:vi.fn()}),a=f.bind("a"),frame=f.call();expect(f.fm.captureRequestContextIpcCall("worker",frame,f.ipc)).toBe(true);
 Object.assign(f.ipc,{removeAllListeners:vi.fn(),close:vi.fn(async()=>{})});vi.spyOn(f.daemon,"usesNativePane").mockReturnValue(true);f.daemon.nativePaneLifecycle={};
 await f.fm.connectIpcToInstanceInternal("worker");const current=f.fm.instanceIpcClients.get("worker");expect(current).toBeDefined();expect(current).not.toBe(f.ipc);expect(f.fm.requestContextFleetDrainView(a.context.ref.rootContextId).references).toEqual([]);
 f.clearTimers();f.turns.fence();f.daemon.bootId="restarted-boot";f.daemon.fleetRequestSeq=0;const b=f.bind("b"),next=f.call();expect(f.fm.captureRequestContextIpcCall("worker",next,current)).toBe(true);
 vi.spyOn(f.fm,"ipcReconnect").mockResolvedValue(undefined);current.emit("disconnect");expect(f.fm.requestContextFleetDrainView(b.context.ref.rootContextId).references).toEqual([]);expect(f.fm.instanceIpcClients.has("worker")).toBe(false);await current.close();f.clearTimers();
});

it("S-232 actual local tool entry refuses Hub task writes before the Fleet frame",()=>{
 const f=rig();f.bind("hub","hub");f.daemon.bindRequestContextPolicy({assert:assertRequestContextOperation});
 f.daemon.handleOwnedToolCall({type:"tool_call",tool:"task",args:{action:"create",title:"must not write"},requestId:98},f.socket);
 expect(f.frames).toHaveLength(0);expect(f.daemon.ipcServer.send).toHaveBeenCalledWith(f.socket,expect.objectContaining({requestId:98,error:expect.stringContaining("task cards")}));expect(f.daemon.requestContextCalls.size).toBe(0);f.clearTimers();
});


it("S-230 candidate instruction staging does not publish a serving policy, and a legacy replacement drops the rules", async () => {
  const { requestContextPolicyInstalled, requestContextInstalledMode } = await import("../src/request-context-policy.js");
  const candidate = rig(), port = { assert: assertRequestContextOperation, installedMode: () => null, instructionMode: () => "active" as const };
  candidate.daemon.bindRequestContextPolicy(port);
  expect(candidate.daemon.buildBackendConfig(false).instructions.split("## Hub request provenance")).toHaveLength(2);
  expect(requestContextInstalledMode(port)).toBeNull(); expect(requestContextPolicyInstalled(port)).toBe(false);
  const legacy = rig(false); expect(legacy.daemon.buildBackendConfig(false).instructions).not.toContain("## Hub request provenance");
});

it("the local first hop captures the delivered route once and never retags it after another chat arrives",()=>{
 const f=rig(),snapshot=f.bind("reply-route"),target={adapterId:"fixture",chatId:"guest-a",threadId:"thread-a",webRoute:{sessionHandle:"0123456789abcdef"}};
 let admitted=true;f.daemon.requestContextLifecycle.replyTarget=()=>admitted?target:null;
 f.daemon.requestContextPolicy={assert:assertRequestContextOperation};
 // Binding C alone is not positive input delivery and supplies no route.
 expect(f.daemon.captureRequestContextReplyRoute(snapshot)).toBeUndefined();
 f.daemon.markTurnStarted({source:"web",chat_id:"guest-a",resumedContinuationOf:"fixture"},"owned question");
 f.daemon.lastChatId="guest-b";f.daemon.lastThreadId="thread-b";f.daemon.lastAdapterId="other";
 f.daemon.handleOwnedToolCall({type:"tool_call",tool:"reply",args:{text:"answer",chat_id:"forged"},requestId:21},f.socket);
 const frame=f.frames.at(-1)!;expect(frame.args).toMatchObject({chat_id:"guest-a",thread_id:"thread-a"});expect(frame.adapterId).toBe("fixture");
 const call=f.daemon.requestContextCall(frame.requestContextCallId)!;expect(f.fm.captureRequestContextIpcCall("worker",frame,f.ipc)).toBe(true);expect(f.fm.requestContextCallOf(frame).replyRoute).toBe(call.replyRoute);expect(call.replyRoute.target).toEqual(target);expect(call.replyRoute.current()).toBe(true);
 admitted=false;expect(call.replyRoute.current()).toBe(false);admitted=true;f.daemon.turnReplyGuard.cancelByUser();expect(call.replyRoute.current()).toBe(false);
 f.clearTimers();
});
it("a pane call uses its original stamped C snapshot to acquire the delivered route",async()=>{
 const f=rig(),snapshot=f.bind("pane-reply"),target={adapterId:"fixture",chatId:"guest-a"};
 f.daemon.requestContextLifecycle.replyTarget=()=>target;f.daemon.requestContextPolicy={assert:assertRequestContextOperation};
 f.daemon.markTurnStarted({source:"web",chat_id:"guest-a",resumedContinuationOf:"fixture"},"owned question");
 const lease=(await import("../src/request-context-call.js")).captureRequestContextCall(snapshot,captured=>f.daemon.requestContextTurnCurrent(captured));
 const result=f.daemon.handlePaneToolCall({tool:"reply",args:{text:"pane answer"}},{current:()=>true,allowed:()=>true,requestContext:{coverage:"covered",lease}});
 await vi.waitFor(()=>expect(f.frames.at(-1)?.args).toMatchObject({chat_id:"guest-a"}));
 const call=f.daemon.requestContextCall(f.frames.at(-1)!.requestContextCallId)!;expect(call.replyRoute.binding).toBe(snapshot.token);
 f.clearTimers();await result;
});

it.each([false,true])("system proxy text cannot borrow a current or last-chat destination when C is bound=%s",async enabled=>{
 const f=rig(enabled);if(enabled)f.bind("unproved-proxy");const sendText=vi.fn(async()=>({chatId:"older-room",messageId:"reply"}));
 vi.spyOn(f.daemon.messageBus,"getAllAdapters").mockReturnValue([{id:"fixture",type:"telegram",sendText}]);
 vi.spyOn(f.daemon.messageBus,"getAdapter").mockReturnValue({id:"fixture",type:"telegram",sendText});
 const sent=await f.daemon.deliverDaemonReply("unproved proxy","test-proxy","test proxy",{adapterId:"fixture",chatId:"older-room"});
 expect(sent).toBe(!enabled);expect(sendText).toHaveBeenCalledTimes(enabled?0:1);
});
it("an owned threadless reply cannot inherit the last chat's thread",()=>{
 const f=rig(),snapshot=f.bind("threadless"),target={adapterId:"fixture",chatId:"guest-a"};
 f.daemon.requestContextLifecycle.replyTarget=()=>target;f.daemon.requestContextPolicy={assert:assertRequestContextOperation};
 f.daemon.markTurnStarted({source:"web",chat_id:"guest-a",resumedContinuationOf:"fixture"},"owned question");f.daemon.lastThreadId="guest-b-thread";
 f.daemon.handleOwnedToolCall({type:"tool_call",tool:"reply",args:{text:"answer"},requestId:23},f.socket);
 expect(f.frames.at(-1)!.args).not.toHaveProperty("thread_id");expect(f.daemon.requestContextCall(f.frames.at(-1)!.requestContextCallId).replyRoute.binding).toBe(snapshot.token);f.clearTimers();
});
it("the direct daemon adapter sink keeps a threadless target even when lastChat names another thread",async()=>{
 const f=rig(),snapshot=f.bind("local-threadless"),target={adapterId:"fixture",chatId:"guest-a"},sendText=vi.fn(async()=>({chatId:"guest-a",messageId:"reply-one"}));
 const adapter={id:"fixture",type:"telegram",sendText};vi.spyOn(f.daemon.messageBus,"getAllAdapters").mockReturnValue([adapter]);vi.spyOn(f.daemon.messageBus,"getAdapter").mockReturnValue(adapter);
 f.daemon.requestContextLifecycle.replyTarget=()=>target;f.daemon.requestContextPolicy={assert:assertRequestContextOperation};
 f.daemon.markTurnStarted({source:"web",chat_id:"guest-a",resumedContinuationOf:"fixture"},"owned question");f.daemon.lastChatId="guest-b";f.daemon.lastThreadId="thread-b";
 f.daemon.handleOwnedToolCall({type:"tool_call",tool:"reply",args:{text:"answer"},requestId:24},f.socket);
 await vi.waitFor(()=>expect(sendText).toHaveBeenCalled());expect(sendText.mock.calls[0]).toMatchObject(["guest-a","answer",{threadId:undefined}]);expect(f.frames).toEqual([]);expect(f.daemon.requestContextTurnCurrent(snapshot)).toBe(true);f.clearTimers();
});

it("M-3896 keeps a retracted owned turn as a named drain blocker, without accepting a late duration",()=>{
 const f=rig(),snapshot=f.bind("unknown-end"),write=f.daemon.requestContextWrite;
 f.daemon.observeRequestContextTranscript([{kind:"start",turnId:"ours"},{kind:"user",turnId:"ours",text:write.text,at:write.at}]);
 const before=f.daemon.requestContextTurnDrainRevision;
 f.daemon.observeRequestContextTranscript([{kind:"retract",turnId:"foreign",reason:"interrupt"}]);
 expect(f.daemon.requestContextTurnDrainRevision).toBe(before);
 f.daemon.observeRequestContextTranscript([{kind:"retract",turnId:"ours",reason:"interrupt"}]);
 expect(f.daemon.requestContextTurnDrainRevision).not.toBe(before);
 expect(f.daemon.requestContextTurnDrainView(snapshot.context.ref.rootContextId).references).toContain("unknown-end:worker:interrupt");
 f.daemon.observeRequestContextTranscript([{kind:"end",turnId:"ours",end:"complete"}]);
 expect(f.daemon.requestContextTurnSnapshot().token).toBe(snapshot.token);
 expect(()=>f.bind("next")).toThrow();
});

it("M-3896 a first-hop reply waits independently for its own accepted delivery and arm",async()=>{
 const f=rig(),snapshot=f.bind("human:hmsg-owned"),target={adapterId:"fixture",chatId:"original-chat",threadId:"original-thread"};
 f.daemon.requestContextLifecycle.replyTarget=()=>target;
 const pending=f.daemon.requestContextPendingReplies.stage(snapshot,snapshot.inputId,snapshot.wireSha256,()=>f.daemon.requestContextTurnCurrent(snapshot));
 f.daemon.requestContextHumanReplies.set("owned",{pending,accepted:false});
 const call=f.daemon.beginRequestContextCall(f.socket);expect(call.replyRoute).toBeUndefined();
 const dispatched:any[]=[];
 vi.spyOn(Daemon.prototype as any,"handleTrackedToolCall").mockImplementation((...args:any[])=>{dispatched.push(args[3]);args[4]?.();});
 f.daemon.handleToolCall({tool:"reply",args:{text:"answer"},requestId:8},f.socket,undefined,call);
 await Promise.resolve();expect(dispatched).toEqual([]);
 // The existing positive-write arm can happen without returning the MCP result.
 f.daemon.markTurnStarted({source:"channel",chat_id:"original-chat"},f.daemon.requestContextWrite.text,f.daemon.deliveryEpoch,false,{pendingReply:pending});
 await Promise.resolve();expect(dispatched).toEqual([]);
 f.daemon.noteHumanReceiptSettlement("owned",true);
 await vi.waitFor(()=>expect(dispatched).toHaveLength(1));
 expect(dispatched[0]).toBe(call);expect(call.replyRoute.target).toEqual(target);expect(call.replyRoute.current()).toBe(true);
 f.daemon.requestContextCalls.delete(call.id);
});
it("M-3896 full and duplicate pending scheduling never prevent the real pre-paste path",async()=>{
 const f=rig(),d=f.daemon,snapshot=f.bind("human:hmsg-main");
 // C has accepted these inputs on the same open turn. Only physical pane work
 // and readiness probes are stubbed; deliverMessage and its pre-write callback run.
 vi.spyOn(d,"bindRequestContextWrite").mockImplementation(()=>{});
 vi.spyOn(d,"getWindowId").mockReturnValue("@fixture");
 vi.spyOn(d,"waitForSpawnToSettle").mockResolvedValue(true);
 vi.spyOn(d,"refuseBlockedDelivery").mockReturnValue(false);
 vi.spyOn(d,"waitForPaneReadyForDelivery").mockResolvedValue("ready");
 vi.spyOn(d,"waitForInputTransientToClear").mockResolvedValue(true);
 vi.spyOn(d,"hasPositiveDeliveryInput").mockResolvedValue(true);
 vi.spyOn(d,"clearRestoredInputDraft").mockResolvedValue("clear");
 vi.spyOn(d,"deliveryBlockingDialogs").mockReturnValue([]);
 let pasted=0;
 vi.spyOn(d,"writeMessageToPane").mockImplementation(async(...args:any[])=>{
  args[10](String(args[0]));pasted++;return true;
 });
 const verdicts:any[]=[];
 for(let n=0;n<130;n++){
  const verdict={};verdicts.push(verdict);
  expect(await d.deliverMessage("Synthetic input",undefined,{requestContextInputId:`human:hmsg-${n}`,verdict})).toBe(true);
 }
 expect(pasted).toBe(130);expect(verdicts[127].pendingReply).toBeDefined();expect(verdicts[128].pendingReply).toBeUndefined();
 const old=verdicts[0].pendingReply,waiting=old.wait(100);
 const duplicate:any={};expect(await d.deliverMessage("Synthetic input",undefined,{requestContextInputId:"human:hmsg-0",verdict:duplicate})).toBe(true);
 expect(pasted).toBe(131);expect(duplicate.pendingReply).toBeUndefined();expect(await waiting).toBeUndefined();
 expect(d.requestContextTurnSnapshot().token).toBe(snapshot.token);d.requestContextPendingReplies.clear();
});
it("OFF: a General's propose_contact_change carries the sending daemon's boot id (Fable #4775 note), still without a call id", () => {
  const off = rig(false);
  off.daemon.handleOwnedToolCall({ type: "tool_call", tool: "propose_contact_change", args: { change: { kind: "origin-clear", target: "worker" } }, requestId: 2 }, off.socket);
  const frame: any = off.frames.at(-1);
  expect(frame).toMatchObject({ type: "fleet_outbound", tool: "propose_contact_change", sourceDaemonBootId: off.daemon.bootId });
  expect(frame.requestContextCallId).toBeUndefined();
  expect(off.fm.captureRequestContextIpcCall("worker", frame, off.ipc)).toBe(true); off.clearTimers();
});
