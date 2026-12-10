/** Main-loop-owned local Windows relay. Process death detaches; terminal ownership is never inferred from a PID. */
import { randomUUID } from "node:crypto";
import type { ChildProcess } from "node:child_process";
import type { NativeMachineEndpoint } from "./native-pane-manager.js";
import type { RuntimeCoordinatorEvent } from "./runtime-coordinator.js";
import { PaneStdioFramer,paneStdioInput,paneStdioOutput,PANE_STDIO_LIMIT,type PaneStdioInput } from "./runtime-pane-stdio-protocol.js";
import { validateRuntimePaneShutdown, type RuntimePaneRequest } from "./runtime-pane-protocol.js";
import { validateRequestContextCallStamp, type RequestContextCallStamp } from "./request-context-call-protocol.js";
import type { PaneMcpBody } from "./runtime-pane-mcp-protocol.js";
interface Pending {resolve(value:unknown):void;reject(error:Error):void;timer:ReturnType<typeof setTimeout>}
export interface LocalPaneOptions {
 requestContextProtocol?:1;
 scope:string;admit():void;maxAgents():number;version(provider:string):string|null;
 launch():Promise<ChildProcess>;mcp(body:PaneMcpBody,current:()=>boolean,stamp?:RequestContextCallStamp):Promise<unknown>;
 /** S-35: the relay's own stderr (bounded) — it was discarded, so a relay that exited at once left no trace. */
 diagnostic?(text:string):void;
 privacyRefused?(details:{depth:number;mask:number;sid:string}):void;
}
export class LocalPaneEndpoint implements NativeMachineEndpoint {
 private static readonly physicalRelays=new Map<string,Set<LocalPaneEndpoint>>();
 static requestContextScopeIdle(scope:string):boolean{return [...this.physicalRelays.get(scope)??[]].every(endpoint=>endpoint.requestContextPhysicallyIdle());}
 static async retireScopeForRequestContext(scope:string):Promise<void>{
  const owned=[...this.physicalRelays.get(scope)??[]];if(!this.requestContextScopeIdle(scope))throw Error("Local pane relay handlers remain in flight");
  await Promise.all(owned.map(endpoint=>endpoint.retireForRequestContext()));
  if(this.physicalRelays.get(scope)?.size)throw Error("Local pane relay owner changed during retirement");
 }
 requestContextPhysicallyIdle():boolean{return this.mcpPending===0&&this.pending.size===0;}

 readonly machineId="local";private readonly attachment=randomUUID();private child:ChildProcess|undefined;private connected=false;private stopped=false;private mcpPending=0;private cleanupOnly=false;private lastLease=0;private leaseEpoch=0;
 private pending=new Map<string,Pending>();private listeners=new Set<(event:RuntimeCoordinatorEvent)=>void>();private interval:ReturnType<typeof setInterval>|undefined;
 private hostBootId:string|undefined;private requestContextProtocol=false;
 private resolveRelayClosed!:()=>void;
 private readonly relayClosed=new Promise<void>(resolve=>{this.resolveRelayClosed=resolve;});
 private constructor(private options:LocalPaneOptions){}
 async retireForRequestContext():Promise<void>{
  if(!this.requestContextPhysicallyIdle())throw Error("Local pane relay handlers remain in flight");
  this.stop();await this.relayClosed;
  if(this.mcpPending||this.pending.size)throw Error("Local pane relay retirement is unconfirmed");
 }
 static async open(options:LocalPaneOptions):Promise<LocalPaneEndpoint>{
  const endpoint=new LocalPaneEndpoint(options);options.admit();const child=await options.launch();endpoint.child=child;
  const relays=this.physicalRelays.get(options.scope)??new Set<LocalPaneEndpoint>();relays.add(endpoint);this.physicalRelays.set(options.scope,relays);
  child.once("close",()=>{relays.delete(endpoint);if(this.physicalRelays.get(options.scope)===relays&&!relays.size)this.physicalRelays.delete(options.scope);endpoint.resolveRelayClosed();});
  try{options.admit();await endpoint.attach(child);options.admit();return endpoint;}catch(error){endpoint.stop();throw error;}
 }
 online():boolean{if(this.stopped||!this.connected||performance.now()-this.lastLease>=15_000)return false;if(this.cleanupOnly)return true;try{this.options.admit();return true;}catch{return false;}}
 /** Irreversible transport drain: only exact snapshot/close RPC remains; no new helper work or input. */
 beginCleanup():void{this.cleanupOnly=true;}
 /** M-4344: the attachment and its lease epoch — work that began before a lapsed lease never counts as current after it. */
 epoch():string|null{return this.online()?`${this.attachment}:${this.leaseEpoch}`:null;}
 /** Read-only negotiation from this attachment. Cleanup ownership can never count as serving readiness. */
 requestContextReadiness(){
  if(this.cleanupOnly||!this.online())return null;
  return Object.freeze({id:this.machineId,generation:`${this.attachment}:${this.leaseEpoch}`,connected:true as const,requestContextVersion:this.requestContextProtocol?1:0});
 }
 version(provider:string):string|null{return this.options.version(provider);}
 subscribe(listener:(event:RuntimeCoordinatorEvent)=>void):()=>void{this.listeners.add(listener);return()=>this.listeners.delete(listener);}
 private send(value:PaneStdioInput):void{
  if(this.stopped||!this.child?.stdin?.writable)throw Error("Local pane relay is disconnected");const frame=JSON.stringify(paneStdioInput(value))+"\n";
  if(Buffer.byteLength(frame)>PANE_STDIO_LIMIT+1||this.child.stdin.writableLength+Buffer.byteLength(frame)>PANE_STDIO_LIMIT*2)throw Error("Local pane relay backpressure");this.child.stdin.write(frame);
 }
 private attach(child:ChildProcess):Promise<void>{
  return new Promise((resolve,reject)=>{
   if(!child.stdin||!child.stdout){reject(Error("Local pane relay streams are unavailable"));return;}
   const framer=new PaneStdioFramer();let ready=false;const timer=setTimeout(()=>{reject(Error("Local pane relay startup unconfirmed"));this.stop();},125_000);timer.unref();
   const lost=()=>{clearTimeout(timer);if(!ready)reject(Error("Local pane relay startup unconfirmed"));this.stop();};child.once("error",lost);child.once("exit",lost);child.stdout?.once("end",lost);child.stdout?.once("close",lost);child.stdin?.on("error",lost);
   let told=0;child.stderr?.setEncoding?.("utf8");child.stderr?.on("data",(part:string|Buffer)=>{if(told>=8_192||!this.options.diagnostic)return;const text=String(part).replace(/[\p{Cc}\p{Cf}]+/gu," ").trim().slice(0,8_192-told);told+=text.length;if(text)try{this.options.diagnostic(text);}catch{/* a diagnostic never affects the relay */}});
   child.stdout?.on("data",(bytes:Buffer)=>{try{framer.feed(bytes,raw=>{
    const value=paneStdioOutput(raw);if(value.epoch!==this.attachment)throw Error("Local pane relay epoch differs");
    if(!ready&&value.type==="privacy-refused"){
     clearTimeout(timer);
     try{this.options.privacyRefused?.({depth:value.depth,mask:value.mask,sid:value.sid});}catch{/* logging never affects the refusal */}
     reject(Error("local_pane_profile_privacy"));this.stop();return;
    }
    if(!ready){if(value.type!=="hello")throw Error("Local pane relay not ready");if(value.requestContextProtocol!==undefined&&this.options.requestContextProtocol!==1)throw Error("Originating-call protocol not negotiated");this.requestContextProtocol=value.requestContextProtocol===1;this.hostBootId=value.hostBootId;ready=true;clearTimeout(timer);this.connected=true;this.lastLease=performance.now();this.lease();this.interval=setInterval(()=>this.lease(),5000);this.interval.unref();resolve();return;}
    if(value.type==="hello"||value.type==="privacy-refused")throw Error("Unexpected local pane startup frame");
    if(value.type==="output"){for(const listener of this.listeners)listener({type:"pane",machineId:"local",pane:value.snapshot});return;}
    if(value.type==="response"){const row=this.pending.get(value.id);if(!row)return;this.pending.delete(value.id);clearTimeout(row.timer);if(value.ok)row.resolve(value.result);else row.reject(Error("Local pane operation unconfirmed; inspect its owned receipt"));return;}
    if(value.requestContext!==undefined&&!this.requestContextProtocol||this.requestContextProtocol&&value.requestContext===undefined)throw Error("Originating-call protocol not negotiated or stamp missing");
    const stamp=value.requestContext?validateRequestContextCallStamp(value.requestContext):undefined;
    if(this.cleanupOnly){this.send({type:"mcp.result",epoch:this.attachment,id:value.id,ok:false});return;}
    if(this.mcpPending>=32)throw Error("Local pane MCP backlog");this.mcpPending++;const leaseEpoch=this.leaseEpoch,current=()=>!this.cleanupOnly&&this.online()&&this.leaseEpoch===leaseEpoch;
    void (stamp?this.options.mcp(value.body,current,stamp):this.options.mcp(value.body,current)).then(result=>{if(current())this.send({type:"mcp.result",epoch:this.attachment,id:value.id,ok:true,result});},()=>{if(current())this.send({type:"mcp.result",epoch:this.attachment,id:value.id,ok:false});}).catch(()=>this.stop()).finally(()=>{this.mcpPending--;});
   });}catch{lost();}});
   try{this.send({type:"init",scope:this.options.scope,epoch:this.attachment,maxAgents:this.options.maxAgents(),...(this.options.requestContextProtocol===1?{requestContextProtocol:1 as const}:{})});}catch(error){clearTimeout(timer);reject(error);this.stop();}
  });
 }
 /**
  * The main loop's lease, every 5 s. M-4344: a tick that finds it lapsed (the fleet's main thread was blocked — an 18 s
  * filesystem stall did this) used to stop the relay for good, leaving a live Windows pane "exit-unconfirmed" until a
  * person stopped its process by hand. The host side is built to come back: it went offline at the lapse and fenced
  * every request then in flight (runtime-pane-stdio's leaseGeneration), and a new lease turns it on again. So a relay
  * still attached renews: a new lease epoch (what began before the lapse is no longer current here either), one event
  * while it is lapsed (observation resets its fences, as on any reconnect) and one once it is renewed. A switch turned
  * off, a lost child or a closed stdin still stop it.
  */
 private lease():void{
  if(this.stopped)return;
  const lapsed=!this.online();
  if(lapsed){
   let allowed=true;try{this.options.admit();}catch{allowed=false;}
   if(!allowed||!this.connected||!this.child||this.child.exitCode!=null||this.child.signalCode!=null||!this.child.stdin?.writable){this.stop();return;}
   this.leaseEpoch++;this.emitMachine();
  }
  // A renewal first retires the lapsed remote lease: the relay's own 15 s expiry may not have run yet (its timer was as
  // late as ours), and an offline lease is what moves its request fence, so nothing begun before the lapse turns current.
  if(lapsed)try{this.send({type:"lease",epoch:this.attachment,online:false,maxAgents:this.options.maxAgents()});}catch{this.stop();return;}
  this.lastLease=performance.now();try{this.send({type:"lease",epoch:this.attachment,online:this.online(),maxAgents:this.options.maxAgents()});}catch{this.stop();return;}
  if(lapsed)this.emitMachine();
 }
 private emitMachine():void{for(const listener of [...this.listeners]){try{listener({type:"machine",machineId:"local"});}catch{/* a listener never breaks the lease */}}}
 call(request:RuntimePaneRequest):Promise<unknown>{
  if(request.action==="input"&&request.requestContext&&!this.requestContextProtocol)return Promise.reject(Error("Originating-call protocol not negotiated"));
  if(this.cleanupOnly&&!["snapshot","close","list","shutdown"].includes(request.action))return Promise.reject(Error("Local pane relay only permits owned cleanup"));
  if(!this.online()||this.pending.size>=64)return Promise.reject(Error("Local pane relay unavailable or busy"));
  return new Promise((resolve,reject)=>{const id=randomUUID(),timer=setTimeout(()=>{this.pending.delete(id);reject(Error("Local pane result unconfirmed; input was not replayed"));},125_000);timer.unref();this.pending.set(id,{resolve,reject,timer});try{this.send({type:"request",epoch:this.attachment,id,request});}catch(error){clearTimeout(timer);this.pending.delete(id);reject(error);}});
 }
 /** Explicit switch-off only. The host independently refuses while any launch or outcome remains unconfirmed. */
 async shutdownHost():Promise<void>{
  if(!this.cleanupOnly||!this.hostBootId)throw Error("Local pane host shutdown lacks a cleanup owner");
  validateRuntimePaneShutdown(await this.call({action:"shutdown",hostBootId:this.hostBootId}),this.hostBootId);
 }
 /** Only close stdio; never signal a Windows process or close a terminal here. */
 stop():void{if(this.stopped)return;this.stopped=true;this.connected=false;clearInterval(this.interval);this.child?.stdin?.end();this.child?.stdout?.destroy();this.child?.stderr?.destroy();for(const row of this.pending.values()){clearTimeout(row.timer);row.reject(Error("Local pane relay detached; process state is retained"));}this.pending.clear();for(const listener of this.listeners)listener({type:"machine",machineId:"local"});this.listeners.clear();}
}
