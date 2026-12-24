/** Administrator-only moves of one Fleet identity. Provider sessions never cross machines or providers. */
import {runtimeConfigProblem} from "./adapters/config.js";
import { z } from "zod";
import type { InstanceConfig } from "./types.js";
import { settingsFingerprint } from "./settings-transaction.js";
import { PROFILE_CLI_NAMES, isCredentialProfileCli, validCredentialProfileName } from "./runtime-credential-profiles.js";
import { isWindowsInstance, nativeCredentialProfile } from "./native-instance-registry.js";

export const AgentRuntimeChangeInput = z.object({
  requestId:z.string().uuid(), expectedRevision:z.string().regex(/^[a-f0-9]{64}$/),
  runtime:z.enum(["wsl","windows"]), machineId:z.string().uuid().optional(),
  backend:z.enum(["claude-code","codex","opencode","opencode2","kiro-cli","antigravity","grok","muse"]),
  model:z.string().max(160).default(""), directory:z.string().max(1024).default(""),
  sandbox:z.enum(["read-only","workspace-write"]).default("read-only"),
  adapter:z.enum(["exec","pane"]).default("exec"), startNewConversation:z.literal(true),
  /** A NAME only (a Claude Code or Antigravity sign-in kept on the chosen Runtime computer). Never a path: the Runtime maps it to its own folder. */
  credentialProfile:z.string().max(64).refine(validCredentialProfileName,"Invalid credential profile name").optional(),
}).strict().superRefine((value,ctx)=>{
  if(value.credentialProfile&&(value.runtime!=="windows"||!value.machineId||!isCredentialProfileCli(value.backend)))ctx.addIssue({code:"custom",message:`A credential profile is a ${PROFILE_CLI_NAMES()} sign-in kept on a paired Runtime computer`});
  if(value.runtime==="wsl"&&(value.machineId||value.adapter!=="exec"))ctx.addIssue({code:"custom",message:"Choose the Fleet host for a WSL/Linux agent"});
  if(value.runtime==="windows"&&value.adapter==="pane"&&!['codex','claude-code'].includes(value.backend))ctx.addIssue({code:"custom",message:"Persistent Windows terminals support Codex and Claude Code"});
});
export const GENERAL_USES_LOCATION_SWITCH="General is moved from Settings → Shared agent settings → General location, not from Runtime settings";
export type AgentRuntimeTarget = z.infer<typeof AgentRuntimeChangeInput>;
export interface PreparedAgentRuntime { config:InstanceConfig; discard():void; current?():boolean }
export interface AgentRuntimeChangeHost {
  config(name:string):InstanceConfig|undefined;
  defaults():unknown;
  generation(name:string):unknown;
  epoch(name:string):number;
  backendState?(name:string,backend:string):string|undefined;
  transition<T>(name:string,run:(stop:()=>Promise<void>)=>Promise<T>):Promise<T>;
  /** Must reject busy, queued and unknown source work, including retained native owners. */
  idle(name:string):boolean;
  prepare(name:string,before:InstanceConfig,target:AgentRuntimeTarget,current:()=>boolean):Promise<PreparedAgentRuntime>;
  closed(name:string,before:InstanceConfig):Promise<boolean>;
  /** Prepare fresh-session pointers without erasing provider history; returns a rollback for an unsaved change. */
  fresh(name:string,requestId:string):()=>void;
  save(name:string,before:InstanceConfig,next:InstanceConfig):void;
  changed(name:string):void;
}
/** Acceptance hosts commit paired bindings separately. Never pass them to the production config writer. */
export interface LinuxMove {
  runtime: "linux";
  requestId: string;
  expectedRevision: string;
  machineId: string;
  backend: import("./linux-runtime-inventory.js").LinuxBackend;
  selection: import("./linux-runtime-readiness.js").LinuxSelection;
  generation: number;
}
export interface LinuxMoveAdapter {
  current(): boolean;
  check(): Promise<boolean>;
  commit(before: InstanceConfig): void;
}
export class AgentRuntimeChanges {
  private attempts=new Map<string,{id:string;digest:string;pending:boolean;result:Promise<unknown>}>();
  constructor(private readonly host:AgentRuntimeChangeHost){}
  private isGeneral(name:string,config:InstanceConfig|undefined){return config?.general_topic===true||name==="general";}
  describe(name:string){
    const config=this.host.config(name);if(!config)throw Error("Agent not found");
    const backend=config.backend||(this.host.defaults() as {backend?:string}|undefined)?.backend||"claude-code";
    return {revision:settingsFingerprint([config,this.host.defaults(),this.host.generation(name),this.host.epoch(name)]),
      runtime:String(config.runtime)==="linux"?"linux":config.runtime==="windows"?"windows":"wsl",machineId:config.machine_id,backend,backendState:this.host.backendState?.(name,backend),
      cliAdapter:config.cli_adapter==="acp"?"acp":"tmux",directory:config.working_directory,model:config.model??"",general:this.isGeneral(name,config),adapter:config.native_adapter??"exec",sandbox:config.native_sandbox??"read-only",
      credentialProfile:(()=>{try{return isWindowsInstance(config)?nativeCredentialProfile(config):undefined;}catch{return undefined;}})()};
  }
  change(name:string,raw:unknown,authorized:()=>boolean):Promise<unknown>{
    return this.transition(name,AgentRuntimeChangeInput.parse(raw),authorized);
  }
  moveToLinux(name:string,target:LinuxMove,authorized:()=>boolean,adapter:LinuxMoveAdapter){
    return this.transition(name,target,authorized,adapter);
  }
  private transition(name:string,target:AgentRuntimeTarget|LinuxMove,authorized:()=>boolean,linux?:LinuxMoveAdapter):Promise<unknown>{
    const digest=settingsFingerprint(target),old=this.attempts.get(name);
    if(!authorized())throw Error("Runtime change requires a current dashboard administrator");
    // General's location has its own journalled switch (Shared agent settings → General location, #3036): it holds deliveries,
    // confirms the old host exited and clears the Linux-only fields. This path does none of that, so it is not offered.
    if(this.host.config(name)?.runtime === "linux")throw Error("Invalid paired Linux assignment");
    if(this.isGeneral(name,this.host.config(name)))throw Error(GENERAL_USES_LOCATION_SWITCH);
    if(old?.id===target.requestId){if(old.digest!==digest)throw Error("Runtime request ID belongs to another change");return old.result;}
    if(old?.pending)throw Error("A Runtime change is already in progress for this Agent");
    if(this.describe(name).revision!==target.expectedRevision)throw Error("Agent settings changed; reopen Runtime settings before switching");
    // One synchronous claim per Agent before preparation, transition queueing or workspace allocation.
    const attempt={id:target.requestId,digest,pending:true,result:null as unknown as Promise<unknown>};
    this.attempts.set(name,attempt);
    attempt.result=Promise.resolve().then(()=>this.host.transition(name,async stop=>{
      if(this.describe(name).revision!==target.expectedRevision)throw Error("Agent settings changed while waiting to switch Runtime");
      const before=this.host.config(name)!,baseline=settingsFingerprint([this.host.defaults(),this.host.generation(name)]);let epoch=this.host.epoch(name),revoked=false,prepared:PreparedAgentRuntime|undefined;
      const current=()=>{
        if(revoked)return false;
        if(!authorized()||linux?.current()===false||this.host.config(name)!==before||this.host.epoch(name)!==epoch||settingsFingerprint([this.host.defaults(),this.host.generation(name)])!==baseline||!this.host.idle(name)||prepared?.current?.()===false)revoked=true;
        return !revoked;
      };
      if(!current())throw Error("Wait for this Agent and its queued work to finish before switching Runtime");
      let undoSession:(()=>void)|undefined,saved=false;
      try{
        if(target.runtime==="linux"){
          if(!linux || !await linux.check())throw Error("Linux target unavailable");
        }else{
          prepared=await this.host.prepare(name,before,target,current);
          if(!current())throw Error("Runtime change was revoked or the Agent became busy during preparation");
          // The same rules the config loader applies: a switch that would save a fleet.yaml that does not load again is refused, nothing is stopped or written.
          const unloadable=runtimeConfigProblem(prepared.config,(this.host.defaults() as {backend?:string}|undefined)?.backend);
          if(unloadable)throw Error(`The Runtime change would leave this Agent with a configuration that cannot be loaded (${unloadable}); nothing was changed`);
        }
        if(!current())throw Error("Runtime change lost its target before stopping");
        // stop() owns exactly one epoch advance, even for the exec adapter. Any other advance permanently revokes us.
        epoch++;await stop();
        if(!current())throw Error("Runtime change lost its source owner while stopping the old CLI");
        if(!await this.host.closed(name,before))throw Error("The old CLI exit is unconfirmed; Runtime settings were not changed");
        if(!current())throw Error("Runtime change was revoked while checking the old CLI exit");
        if(target.runtime==="wsl")undoSession=this.host.fresh(name,target.requestId);
        if(!current())throw Error("Runtime change authority expired before saving");
        if (prepared) this.host.save(name,before,prepared.config);
        else linux!.commit(before);
        saved=true;
        this.host.changed(name);
        return {ok:true,name,runtime:target.runtime,machineId:target.machineId,backend:target.backend,started:false,historyPreserved:true};
      }catch(error){
        if(!saved){undoSession?.();prepared?.discard();}
        throw error;
      }
    })).finally(()=>{attempt.pending=false;});
    return attempt.result;
  }
}
