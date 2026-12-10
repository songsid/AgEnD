import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { RuntimePanePort } from "../src/runtime-pane-port.js";
import {afterEach,expect,it,vi} from 'vitest';
import {PassThrough} from 'node:stream';import {EventEmitter} from 'node:events';import {randomUUID} from 'node:crypto';
import {LocalPaneEndpoint} from '../src/local-pane-endpoint.js';import {serveLocalPaneRelay} from '../src/runtime-pane-stdio.js';import {PaneStdioFramer,paneStdioInput,paneStdioOutput,PANE_STDIO_LIMIT} from '../src/runtime-pane-stdio-protocol.js';import type {PaneLinkOptions, RuntimePaneLink} from '../src/runtime-pane-link.js';
import {FleetManager} from '../src/fleet-manager.js';
import {LocalPanePrivacyRefusal} from '../src/runtime-pane-private.js';
const stops:Array<()=>unknown>=[];afterEach(()=>{for(const f of stops.splice(0).reverse())f();vi.useRealTimers();});
async function fixture(scoped=false,hostSupport=scoped){
 const input=new PassThrough(),output=new PassThrough(),stderr=new PassThrough();const child=Object.assign(new EventEmitter(),{stdin:input,stdout:output,stderr,kill:vi.fn()}),request=vi.fn<RuntimePaneLink["request"]>(async()=>({hostBootId,panes:[]})),stop=vi.fn(async()=>{}),changed=vi.fn();let settings!:PaneLinkOptions,allowed=true,limit=4;const hostBootId=randomUUID();
 const detach=serveLocalPaneRelay(input,output,async options=>{settings=options;return{hostBootId,request,stop,connectionChanged:changed,requestContextSupported:()=>hostSupport&&options.requestContextProtocol===1} as never;});stops.push(detach);const mcp=vi.fn(async()=>({tools:[]}));
 const options={...(scoped?{requestContextProtocol:1 as const}:{}),scope:'a'.repeat(64),admit:()=>{if(!allowed)throw Error('off');},maxAgents:()=>limit,version:()=> 'Codex 0.165.0',launch:async()=>child as never,mcp};const endpoint=await LocalPaneEndpoint.open(options);stops.push(()=>{endpoint.stop();child.emit("close",0);});return{endpoint,hostBootId,settings,options,input,output,child,request,stop,changed,mcp,setAllowed:(value:boolean)=>{allowed=value;},setLimit:(value:number)=>{limit=value;}};
}
it('fragments UTF-8, coalesces frames and rejects malformed/oversized/arbitrary-command frames',()=>{
 const got:unknown[]=[],framer=new PaneStdioFramer(),epoch=randomUUID(),line=Buffer.from(JSON.stringify({label:'中文'})+'\n');for(const byte of line)framer.feed(Buffer.from([byte]),value=>got.push(value));framer.feed(Buffer.from('{}\n{}\n'),value=>got.push(value));expect(got).toEqual([{label:'中文'},{},{}]);
 expect(()=>new PaneStdioFramer().feed(Buffer.alloc(PANE_STDIO_LIMIT+1,65),()=>{})).toThrow('limit');expect(()=>new PaneStdioFramer().feed(Buffer.from([0xff]),()=>{})).toThrow();expect(()=>paneStdioInput({type:'request',epoch,id:randomUUID(),request:{action:'shell',command:'no'}})).toThrow();expect(()=>paneStdioInput({type:'init',epoch,scope:'a'.repeat(64),maxAgents:4,path:'C:\\other'})).toThrow();expect(()=>paneStdioOutput({type:'hello',epoch,hostBootId:randomUUID(),token:'never'})).toThrow();
});
it('uses the fixed installation scope and main-loop lease, routes closed RPC, and detaches without killing panes',async()=>{
 const f=await fixture();expect(f.endpoint.online()).toBe(true);expect(f.settings.directory).toContain('pane-adapter');expect(f.settings.directory).toContain('a'.repeat(16));expect(f.settings.directory).not.toContain('a'.repeat(64));expect(f.settings.machineId).toBe('a'.repeat(64));expect(f.endpoint.machineId).toBe('local');expect(f.endpoint.version('codex')).toBe('Codex 0.165.0');
 await expect(f.endpoint.call({action:'list'})).resolves.toHaveProperty('panes',[]);expect(f.request).toHaveBeenCalledExactlyOnceWith({action:'list'},expect.any(Function));f.endpoint.stop();await vi.waitFor(()=>expect(f.stop).toHaveBeenCalledOnce());expect(f.child.kill).not.toHaveBeenCalled();expect(f.endpoint.online()).toBe(false);
});
it('relays MCP in the exact connection epoch without leaking any bearer onto stdio',async()=>{
 const f=await fixture(),body={op:'pane-mcp' as const,owner:{hostBootId:randomUUID(),paneId:randomUUID(),launchId:randomUUID(),agentId:randomUUID(),instance:'native'},helperId:randomUUID(),method:'tools/list' as const,params:{}};
 expect(await f.settings.mcp!(body,()=>true)).toEqual({tools:[]});expect(f.mcp).toHaveBeenCalledWith(body,expect.any(Function));
});
it('switch-off during launcher resolution sends no init and signals nothing',async()=>{
 const input=new PassThrough(),output=new PassThrough(),child=Object.assign(new EventEmitter(),{stdin:input,stdout:output,stderr:new PassThrough(),kill:vi.fn()});let release!:(value:any)=>void,allowed=true;const bytes:string[]=[];input.on('data',value=>{bytes.push(value.toString());const frame=JSON.parse(value.toString());if(frame.type==='init')output.write(JSON.stringify({type:'hello',epoch:frame.epoch,hostBootId:randomUUID()})+'\n');});
 const pending=LocalPaneEndpoint.open({scope:'b'.repeat(64),admit:()=>{if(!allowed)throw Error('off');},maxAgents:()=>4,version:()=>null,mcp:async()=>null,launch:()=>new Promise(resolve=>{release=resolve;})});allowed=false;release(child);await expect(pending).rejects.toThrow('off');expect(bytes).toEqual([]);expect(child.kill).not.toHaveBeenCalled();
});
it('lost reply becomes unconfirmed without replay or a process signal',async()=>{
 const f=await fixture();let finish!:(value:unknown)=>void;f.request.mockImplementationOnce(()=>new Promise<unknown>(resolve=>{finish=resolve;}));const request=f.endpoint.call({action:'list'});const caught=expect(request).rejects.toThrow('retained');await Promise.resolve();f.endpoint.stop();await caught;finish({panes:[]});await Promise.resolve();expect(f.request).toHaveBeenCalledOnce();expect(f.child.kill).not.toHaveBeenCalled();
});
it('a stale frame cannot renew an attachment or dispatch work',async()=>{
 const f=await fixture();f.output.write(JSON.stringify({type:'response',epoch:randomUUID(),id:randomUUID(),ok:true,result:{}})+'\n');await Promise.resolve();expect(f.endpoint.online()).toBe(false);expect(f.request).not.toHaveBeenCalled();expect(f.child.kill).not.toHaveBeenCalled();
});
it('expired parent progress revokes the relay lease even when its own timer still runs',async()=>{
 vi.useFakeTimers();const f=await fixture();expect(f.settings.online()).toBe(true);vi.setSystemTime(Date.now()+20_000); // performance time is advanced separately by the fake timer.
 // A child timer can run while the coordinator loop does not. Remove only the parent's interval to model that gap.
 const endpoint:any=f.endpoint;clearInterval(endpoint.interval);await vi.advanceTimersByTimeAsync(20_000);expect(f.settings.online()).toBe(false);expect(f.endpoint.online()).toBe(false);expect(f.child.kill).not.toHaveBeenCalled();
});

it('switch cleanup keeps owned inspection/close/shutdown alive while refusing every input and MCP dispatch',async()=>{
 const f=await fixture(),paneId=randomUUID(),launchId=randomUUID();f.endpoint.beginCleanup();f.setAllowed(false);
 expect(f.endpoint.online()).toBe(true);
 await f.endpoint.call({action:'snapshot',paneId,launchId});await f.endpoint.call({action:'close',paneId,launchId,operationId:randomUUID(),sequence:1});
 await f.endpoint.call({action:'list'});
 for(const action of ['open','input','key','resize','capture','transcript'])await expect(f.endpoint.call({action} as never)).rejects.toThrow('cleanup');
 const body={op:'pane-mcp' as const,owner:{hostBootId:randomUUID(),paneId,launchId,agentId:randomUUID(),instance:'native'},helperId:randomUUID(),method:'tools/list' as const,params:{}};
 void f.settings.mcp!(body,()=>true).catch(()=>{});await new Promise(resolve=>setTimeout(resolve,20));expect(f.mcp).not.toHaveBeenCalled();
 expect(f.request.mock.calls.map(([value])=>(value as any).action)).toEqual(['snapshot','close','list']);expect(f.child.kill).not.toHaveBeenCalled();
});

it('explicit host shutdown requires cleanup ownership and a positive exact-boot reply',async()=>{
 const f=await fixture();await expect(f.endpoint.shutdownHost()).rejects.toThrow('cleanup owner');expect(f.request).not.toHaveBeenCalled();
 f.endpoint.beginCleanup();f.setAllowed(false);f.request.mockResolvedValueOnce({hostBootId:randomUUID(),shutdown:true});
 await expect(f.endpoint.shutdownHost()).rejects.toThrow('unconfirmed');expect(f.stop).not.toHaveBeenCalled();
 f.request.mockResolvedValueOnce({hostBootId:f.hostBootId,shutdown:true});await f.endpoint.shutdownHost();
 expect(f.request.mock.calls.map(([value])=>value)).toEqual([{action:'shutdown',hostBootId:f.hostBootId},{action:'shutdown',hostBootId:f.hostBootId}]);
 expect(f.child.kill).not.toHaveBeenCalled();
});
it('the actual switch-off drain waits for owned pane closes, shuts the host, then detaches the relay',async()=>{
 const f=await fixture(),fleet:any=Object.create(FleetManager.prototype),order:string[]=[];
 Object.defineProperty(fleet,"daemons",{value:new Map()});
 Object.assign(fleet,{sseClients:new Set(),localPaneRelay:f.endpoint,localPaneDrain:null,runtimeHub:null,shuttingDown:true,
  fleetConfig:{instances:{local:{runtime:'windows',native_adapter:'pane'},remote:{runtime:'windows',native_adapter:'pane',machine_id:randomUUID()}}},
  lifecycle:{cancelNativeRecovery:vi.fn(),invalidate:vi.fn()},logger:{warn:vi.fn()},emitSseEvent:vi.fn(),getUiStatus:()=>({})});
 let finished!:()=>void;fleet.stopInstance=vi.fn(async(name:string)=>{expect(name).toBe('local');await new Promise<void>(done=>{finished=done;});order.push('pane-closed');});
 f.request.mockImplementation(async request=>{expect(request).toEqual({action:'shutdown',hostBootId:f.hostBootId});order.push('host-shutdown');return{hostBootId:f.hostBootId,shutdown:true};});
 const pending=fleet.drainNativeRuntime(false);await vi.waitFor(()=>expect(fleet.stopInstance).toHaveBeenCalledOnce());expect(f.request).not.toHaveBeenCalled();
 f.setAllowed(false);finished();await pending;await vi.waitFor(()=>expect(f.stop).toHaveBeenCalledOnce());
 expect(order).toEqual(['pane-closed','host-shutdown']);expect(f.child.kill).not.toHaveBeenCalled();expect(fleet.localPaneRelay).toBeNull();
});
it('S-35 P1: with no injected open, the relay calls RuntimePaneLink.open bound to its class (its own this.attach), so a default local pane starts',async()=>{
 // RuntimePaneLink.open ends with `return this.attach(descriptor, options)`. Passed unbound as a default parameter it ran with
 // this === undefined: the relay exited 0 with no output on every real Windows host (S-35). The stand-in does exactly that tail.
 const {RuntimePaneLink:Link}=await import('../src/runtime-pane-link.js');const hostBootId=randomUUID(),request=vi.fn(async()=>({hostBootId,panes:[]})),stop=vi.fn(async()=>{});
 const attach=vi.spyOn(Link as unknown as {attach:(...a:unknown[])=>unknown},'attach').mockImplementation(async()=>({hostBootId,request,stop,connectionChanged:vi.fn()}) as never);
 let seenThis:unknown='unset';
 const open=vi.spyOn(Link,'open').mockImplementation(async function(this:unknown,options:PaneLinkOptions){seenThis=this;return (this as {attach:(d:unknown,o:PaneLinkOptions)=>Promise<RuntimePaneLink>}).attach({},options);});
 try{
  const input=new PassThrough(),output=new PassThrough(),stderr=new PassThrough();const child=Object.assign(new EventEmitter(),{stdin:input,stdout:output,stderr,kill:vi.fn()});
  stops.push(serveLocalPaneRelay(input,output));
  const endpoint=await LocalPaneEndpoint.open({scope:'b'.repeat(64),admit:()=>{},maxAgents:()=>4,version:()=>'Codex 0.165.0',launch:async()=>child as never,mcp:vi.fn(async()=>({tools:[]}))});stops.push(()=>endpoint.stop());
  expect(open).toHaveBeenCalledOnce();expect(seenThis).toBe(Link);expect(attach).toHaveBeenCalledOnce();expect(endpoint.online()).toBe(true);
  await expect(endpoint.call({action:'list'})).resolves.toHaveProperty('panes',[]);
 }finally{open.mockRestore();attach.mockRestore();}
});
it('S-35: the relay\'s stderr reaches the fleet diagnostic, bounded and with control characters removed (it was discarded)',async()=>{
 const input=new PassThrough(),output=new PassThrough(),stderr=new PassThrough();const child=Object.assign(new EventEmitter(),{stdin:input,stdout:output,stderr,kill:vi.fn()});
 const seen:string[]=[];
 const opening=LocalPaneEndpoint.open({scope:'c'.repeat(64),admit:()=>{},maxAgents:()=>4,version:()=>null,launch:async()=>child as never,mcp:vi.fn(async()=>({tools:[]})),diagnostic:text=>seen.push(text)});
 stderr.write('TypeError: Cannot read properties of undefined (reading \'attach\')\u0007\n');stderr.write('x'.repeat(10_000));output.end();
 await expect(opening).rejects.toThrow('Local pane relay startup unconfirmed');
 expect(seen.join('').startsWith("TypeError: Cannot read properties of undefined (reading 'attach') x")).toBe(true);expect(seen.join('').length).toBeLessThanOrEqual(8_192);expect(seen.join('')).not.toMatch(/[\u0000-\u001f]/);
});

it('reports a validated local host privacy refusal with identifying details only in the diagnostic',async()=>{
 const input=new PassThrough(),output=new PassThrough(),stderr=new PassThrough();
 const child=Object.assign(new EventEmitter(),{stdin:input,stdout:output,stderr,kill:vi.fn()});
 const details={depth:5,mask:65810,sid:'S-1-5-21-111-222-333-1001'};
 const open=vi.fn(async()=>{throw new LocalPanePrivacyRefusal(details);});
 stops.push(serveLocalPaneRelay(input,output,open));
 const privacyRefused=vi.fn(),mcp=vi.fn();
 const opening=LocalPaneEndpoint.open({scope:'a'.repeat(64),admit:()=>{},maxAgents:()=>4,version:()=>null,launch:async()=>child as never,mcp,privacyRefused});
 await expect(opening).rejects.toHaveProperty('message','local_pane_profile_privacy');
 expect(open).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({localStartupDiagnostics:true}));
 expect(privacyRefused).toHaveBeenCalledExactlyOnceWith(details);
 expect(mcp).not.toHaveBeenCalled();
 expect(child.kill).not.toHaveBeenCalled();
 child.emit("close",0);
 expect(()=>paneStdioOutput({type:'privacy-refused',epoch:randomUUID(),...details,path:'C:\\private'})).toThrow('Invalid local pane frame');
 expect(()=>paneStdioOutput({type:'privacy-refused',epoch:randomUUID(),...details,sid:'someone'})).toThrow('Invalid local pane privacy refusal');
});

it('host loss invalidates the shared local relay so another agent can discover a host without replay',async()=>{
 const f=await fixture();expect(f.endpoint.online()).toBe(true);
 f.settings.disconnected!();await vi.waitFor(()=>expect(f.endpoint.online()).toBe(false));
 await expect(f.endpoint.call({action:'list'})).rejects.toThrow('unavailable');
 expect(f.request).not.toHaveBeenCalled();expect(f.child.kill).not.toHaveBeenCalled();
});

it("local Windows relay preserves optional quota metadata and an old or invalid response grants no exemption", async () => {
 const f=await fixture(),dir=mkdtempSync(join(tmpdir(),"agend-local-quota-")),id=randomUUID();
 const launch={paneId:randomUUID(),launchId:randomUUID(),agentId:randomUUID(),instance:"quota-fixture",cli:"codex" as const,cwd:"C:\\fixture",sandbox:"read-only" as const,columns:80,rows:24,sessionId:id};
 const snapshot={paneId:launch.paneId,agentId:launch.agentId,instance:launch.instance,sessionId:id,columns:80,rows:24,hostBootId:f.hostBootId,launchId:launch.launchId,state:"running",seq:1,outputAt:1,commandSequence:0};
 let quotaHistory:unknown=["You've hit your usage limit. Old."];
 f.request.mockImplementation(async(request:any)=>request.action==='open'?{...snapshot,reattached:false}:{snapshot,text:"owned",...(quotaHistory===undefined?{}:{quotaHistory})});
 try{
  const port=new RuntimePanePort(f.endpoint,join(dir,"pane.json"),launch);await port.open();await port.capturePane();const proof=port.quotaReplayHistory();
  expect(proof?.messages).toEqual(quotaHistory);expect(proof?.current()).toBe(true);
  for(const value of [undefined,["unrelated text"],Array(33).fill("You've hit your usage limit."),["You've hit your usage limit."+"x".repeat(17*1024)]]){
   quotaHistory=value;await port.capturePane();expect(port.quotaReplayHistory()).toBeNull();expect(proof?.current()).toBe(false);
  }
  expect(f.request.mock.calls.every(([request])=>['open','capture'].includes((request as {action:string}).action))).toBe(true);
 }finally{f.endpoint.stop();rmSync(dir,{recursive:true,force:true});}
});

it("S-224 retains the stamp through negotiated stdio and refuses an older host",async()=>{
 const f=await fixture(true),stamp={version:1 as const,coverage:"covered" as const,proof:"d".repeat(64)};
 const body={op:"pane-mcp" as const,owner:{hostBootId:f.hostBootId,paneId:randomUUID(),launchId:randomUUID(),agentId:randomUUID(),instance:"native"},helperId:randomUUID(),method:"tools/list" as const,params:{}};
 await f.settings.mcp!(body,()=>true,stamp);expect(f.mcp).toHaveBeenCalledWith(body,expect.any(Function),stamp);
 expect(f.endpoint.requestContextReadiness()).toMatchObject({id:"local",connected:true,requestContextVersion:1});
 f.setAllowed(false);expect(f.endpoint.requestContextReadiness()).toBeNull();f.setAllowed(true);
 const old=await fixture(true,false);expect(old.endpoint.requestContextReadiness()?.requestContextVersion).toBe(0);
 await expect(old.endpoint.call({action:"input",paneId:randomUUID(),launchId:randomUUID(),operationId:randomUUID(),sequence:1,expectedSeq:0,kind:"paste",text:"do not write",requestContext:stamp})).rejects.toThrow(/not negotiated/);
 expect(old.request).not.toHaveBeenCalled();
 f.endpoint.beginCleanup();expect(f.endpoint.requestContextReadiness()).toBeNull();
});

it("S-230 waits for the relay child's observed close, rather than treating detach as physical retirement",async()=>{
 const f=await fixture();let closed=false;const retirement=f.endpoint.retireForRequestContext().then(()=>closed=true);
 await Promise.resolve();expect(closed).toBe(false);expect(f.endpoint.online()).toBe(false);expect(f.child.kill).not.toHaveBeenCalled();
 f.child.emit("close",0);await retirement;expect(closed).toBe(true);await expect(f.endpoint.call({action:"list"})).rejects.toThrow(/unavailable/);
});
