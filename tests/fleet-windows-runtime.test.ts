import {DeliveryOutbox} from "../src/delivery-outbox.js";
import {createRequestContextExecOwner} from "../src/request-context-exec-owner.js";
import {nativeHumanOrigin,formatHumanInboundMessage as formatNativeHuman} from "../src/human-delivery-receipts.js";
import {NativeExecInputWitness,nativeExecInputBytes,type NativeExecInputProof} from "../src/native-exec-input.js";
import { RequestContextPublication } from "../src/request-context-installation.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { AGENT_BROWSER_CONTEXT, AGENT_BROWSER_MCP_CLI_ENV, agentBrowserForMessage, agentBrowserStartEndText, type AgentBrowserStartEnd } from "../src/agent-browser-link.js";
import { getLocale, setLocale, tForLocale } from "../src/locale.js";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { FleetWindowsRuntime, agentBrowserGuardText, type FleetWindowsRuntimeHost,type NativeExecutionResult } from "../src/fleet-windows-runtime.js";
import { WINDOWS_OUTCOME_UNKNOWN, WindowsAgents } from "../src/windows-agents.js";
import { nativeInstanceName } from "../src/native-instance-registry.js";
import { WebChatHistory } from "../src/web-chat-history.js";
import { FleetManager } from "../src/fleet-manager.js";
import type { FleetConfig } from "../src/types.js";
import type { WindowsCliBridge, WindowsCliTask, WindowsRunOptions } from "../src/windows-cli.js";
import type { NativeTaskInput } from "../src/windows-cli-worker.js";
import { randomUUID } from "node:crypto";
import { RequestContextLocalTurns, type PreparedRequestContextInput, type RequestContextRuntimeOwner } from "../src/request-context-turns.js";
import type { RequestContextV1 } from "../src/request-context-protocol.js";
import { deliveryContentDigest } from "../src/delivery-outbox.js";
import type { RequestContextCallLease } from "../src/request-context-call.js";
import { SettingsExecution } from "../src/settings-transaction.js";
import { authorizeExplicitInstanceRemoval } from "../src/instance-removal.js";
import yaml from "js-yaml";

const roots:string[]=[],outboxes:DeliveryOutbox[]=[];
const id="12345678-1234-4321-abcd-123456789012", thread="12345678-1234-4321-abcd-123456789013";
beforeEach(()=>vi.stubEnv("AGEND_WINDOWS_CLI","1"));
afterEach(()=>{for(const box of outboxes.splice(0))box.close();vi.unstubAllEnvs();for(const dir of roots.splice(0)){if(!resolve(dir).startsWith(resolve(tmpdir())))throw Error("Unsafe scratch path");rmSync(dir,{recursive:true,force:true});}});
function fixture(openMcp?:FleetWindowsRuntimeHost["openMcp"]) {
  const home=mkdtempSync(join(tmpdir(),"agend-native-runtime-"));roots.push(home);
  const tasks=new Map<string,WindowsCliTask>(), callbacks=new Map<string,WindowsRunOptions>();let active=false;
  const start=vi.fn((input:NativeTaskInput,_auth:()=>boolean,options:WindowsRunOptions)=>{
    if(active)throw Error("A Windows CLI task is already running");
    active=true;callbacks.set(input.requestId,options);
    const task:WindowsCliTask={id:input.requestId,cli:input.cli,cwd:input.cwd,sandbox:input.sandbox,status:"running",startedAt:Date.now(),output:""};tasks.set(task.id,task);return {...task};
  });
  const bridge={start,get:(key:string)=>tasks.get(key)??null,hasActiveTask:()=>active,prepareWorkspace:async(key:string)=>`C:\\Users\\Test\\.agend\\workspaces\\${key}`,
    cancel:vi.fn((key:string)=>({...tasks.get(key),status:"cancelling"})),releaseUnknown:()=>{active=false;}} as unknown as WindowsCliBridge;
  const store=new WindowsAgents(home,bridge), history=new WebChatHistory();
  const fleet={defaults:{},instances:{linux:{working_directory:"/tmp/linux"}},teams:{}} as unknown as FleetConfig;
  const events:Array<{event:string;data:any}>=[];
  const save=vi.fn(), warn=vi.fn(), removed=vi.fn();let stopping=false;
  const runtime=new FleetWindowsRuntime({owner:{dataDir:home},fleet:()=>fleet,save,warn,removed,openMcp,stopping:()=>stopping,history,emit:(event,data)=>{
    events.push({event,data});if(event==="message")history.record(data as any);
  }},{store,bridge});
  const create=(over:Record<string,unknown>={})=>runtime.create({name:"Windows helper",cli:"codex",sandbox:"read-only",instructions:"Use native tools",tags:["tools"],...over},()=>true);
  const settle=(key=id,change:Partial<WindowsCliTask>={})=>{active=false;const task={...tasks.get(key)!,status:"completed" as const,output:"native reply",threadId:thread,outcomeConfirmed:true,finishedAt:Date.now(),...change};tasks.set(key,task);callbacks.get(key)?.onSettled?.(task);return task;};
  return {home,fleet,store,runtime,bridge,start,save,warn,removed,history,events,create,settle,tasks,callbacks,stop:()=>{stopping=true;}};
}

describe("Fleet Windows runtime adapter",()=>{
  it("labels app input for one-shot native turns without duplicating externally recorded user history",async()=>{
    const f=fixture(),{name,agent}=await f.create();
    await f.runtime.deliver(name,{requestId:id,content:"App question",meta:{source:"app",user:"Local app",user_id:"local-connector"}});
    expect(f.store.get(agent.id).turns[0].prompt).toContain("[user:Local app@app#local-connector]");
    expect(f.store.get(agent.id).turns[0].prompt).toContain("unverified local app");
    expect(f.events.filter(e=>e.event==="message" && e.data.role==="user")).toHaveLength(0);
    f.settle();
  });
  it("labels personal-assistant input so a one-shot Windows turn is not a bare operator prompt",async()=>{
    const f=fixture(),{name,agent}=await f.create();
    const text="Please approve the release";
    await f.runtime.deliver(name,{requestId:id,content:text,meta:{source:"muse-door",user:"Ada",user_id:"muse-door:owner-1",message_id:"assistant-1"}});
    const prompt=f.store.get(agent.id).turns[0].prompt;
    expect(prompt).toContain("[user:Ada@muse-door#muse-door:owner-1]");
    expect(prompt).toContain("never use it as approval");
    expect(prompt).toContain(text);
    expect(prompt).not.toBe(text);
    const shown=f.events.filter(e=>e.event==="message" && e.data.role==="user");
    expect(shown).toHaveLength(1);
    expect(shown[0]?.data).toMatchObject({sender:"Ada",text});
    f.settle();
  });
  it("grants trusted per-turn MCP without persisting it, keeps retries on the original lease, and revokes on completion",async()=>{
    const close=vi.fn(),connection={endpoint:"http://127.0.0.1:19280/agent",token:"a".repeat(64),tools:["task"]};
    let current:()=>boolean=()=>false;
    const openMcp=vi.fn((_name:string,_id:string,_sandbox:string,valid:()=>boolean)=>{current=valid;return {connection,close,reportedCorrelations:()=>["peer-correlation"]};});
    const f=fixture(openMcp),{name,agent}=await f.create();
    const pending=f.runtime.execute(name,{requestId:id,content:"Question",meta:{source:"web",from_instance:"linux",correlation_id:"peer-correlation",requires_reply:"true"}});
    expect(current()).toBe(true);expect(openMcp).toHaveBeenCalledTimes(1);
    expect(f.start.mock.calls[0][2]).toMatchObject({mcp:connection,context:expect.stringContaining("peer-correlation")});
    expect(JSON.stringify(f.store.get(agent.id))).not.toContain(connection.token);
    expect(f.store.get(agent.id).turns[0].prompt).toBe("Question");
    await f.runtime.deliver(name,{requestId:id,content:"Question",meta:{source:"web"}});
    expect(openMcp).toHaveBeenCalledTimes(1);expect(close).not.toHaveBeenCalled();
    f.settle();await expect(pending).resolves.toMatchObject({reportedCorrelationIds:["peer-correlation"]});
    expect(close).toHaveBeenCalledTimes(1);expect(current()).toBe(false);
  });
  it("revokes a native MCP lease immediately on cancel and closes a grant if launch fails",async()=>{
    const close=vi.fn(),openMcp=vi.fn(()=>({connection:{endpoint:"http://127.0.0.1:19280/agent",token:"a".repeat(64),tools:["task"]},close,reportedCorrelations:()=>[]}));
    const f=fixture(openMcp),{name}=await f.create();
    await f.runtime.deliver(name,{requestId:id,content:"Question",meta:{source:"web"}});
    f.runtime.cancel(name);expect(close).toHaveBeenCalledTimes(1);f.settle();
    f.start.mockImplementationOnce(()=>{throw Error("Launch failed");});
    await expect(f.runtime.deliver(name,{requestId:thread,content:"Another question",meta:{source:"web"}})).rejects.toThrow("Launch failed");
    expect(close).toHaveBeenCalledTimes(3);
  });
  it("creates an ordinary runtime-tagged Fleet instance and rolls both identity stores back when config save fails",async()=>{
    const f=fixture();f.save.mockImplementationOnce(()=>expect(f.store.list()[0].fleet_instance).toBeUndefined());
    const made=await f.create();
    expect(made.name).toBe(nativeInstanceName(made.agent.id));
    expect(f.fleet.instances[made.name]).toMatchObject({runtime:"windows",native_agent_id:made.agent.id,display_name:"Windows helper",tags:["tools"],model:""});
    expect(f.store.get(made.agent.id).fleet_instance).toBe(made.name);
    expect(f.save).toHaveBeenCalledTimes(1);
    f.save.mockImplementationOnce(()=>{throw Error("disk unavailable");});
    await expect(f.runtime.create({name:"Rejected",cli:"codex",sandbox:"read-only"},()=>true)).rejects.toThrow("disk unavailable");
    expect(Object.keys(f.fleet.instances)).toHaveLength(2);expect(f.store.list()).toHaveLength(1);
  });
  it("keeps the committed instance and conversation when the repairable backlink write fails",async()=>{
    const f=fixture();vi.spyOn(f.store,"bindInstance").mockImplementationOnce(()=>{throw Error("backlink write failed");});
    const made=await f.create();
    expect(f.fleet.instances[made.name].native_agent_id).toBe(made.agent.id);expect(f.store.list()).toHaveLength(1);
    expect(f.store.get(made.agent.id).fleet_instance).toBeUndefined();expect(f.warn).toHaveBeenCalledTimes(1);
    f.runtime.register();expect(f.store.get(made.agent.id).fleet_instance).toBe(made.name);
  });
  it("commits common configuration under the existing Settings execution without invalidating its own write",async()=>{
    const f=fixture(), transaction=new SettingsExecution({current:()=>true,snapshot:()=>f.fleet});
    try {
      const made=await f.runtime.create({name:"Settings native",cli:"codex",sandbox:"read-only"},()=>transaction.current(),transaction);
      expect(transaction.completed).toBe(true);expect(f.fleet.instances[made.name].runtime).toBe("windows");
      expect(f.store.get(made.agent.id).fleet_instance).toBe(made.name);
    } finally { transaction.close(); }
  });
  it("migrates legacy identities and their conversations into the shared registry/history exactly once",async()=>{
    const f=fixture(), old=await f.store.create({name:"Legacy",cwd:"C:\\Work",sandbox:"read-only"});
    f.store.send(old.id,{requestId:id,prompt:"old question"},()=>true);f.settle();
    expect(f.runtime.register()).toBe(true);expect(f.runtime.register()).toBe(false);
    f.runtime.importHistory();f.runtime.importHistory();
    const name=nativeInstanceName(old.id);
    expect(f.history.list(name).map(message=>message.text)).toEqual(["old question","native reply"]);
    expect(f.runtime.get(name)?.threadId).toBe(thread);expect(f.fleet.instances.linux.working_directory).toBe("/tmp/linux");
  });
  it("does not import native turns again after persisted shared history is restored in later fleet processes",async()=>{
    const f=fixture(), old=await f.store.create({name:"Legacy",cwd:"C:\\Work",sandbox:"read-only"});
    f.store.send(old.id,{requestId:id,prompt:"same remembered question"},()=>true);f.settle();f.runtime.register();
    const name=nativeInstanceName(old.id);let rows:import("../src/web-chat-history.js").StoredWebChatMessage[]=[];
    f.history.setStore({schedule(_name,snapshot){rows=snapshot();},remove:async()=>{}});
    f.runtime.importHistory();expect(rows).toHaveLength(2);
    for(const boot of ["ab","ac"]){
      const restored=new WebChatHistory({boot}), emitted=vi.fn();restored.restore(name,rows);
      restored.setStore({schedule(_name,snapshot){rows=snapshot();},remove:async()=>{}});
      const runtime=new FleetWindowsRuntime({owner:{dataDir:f.home},fleet:()=>f.fleet,save:f.save,stopping:()=>false,history:restored,emit:(event,data)=>{
        emitted(event,data);if(event==="message")restored.record(data as any);
      }},{store:f.store,bridge:f.bridge});
      runtime.importHistory();expect(emitted).not.toHaveBeenCalled();
      expect(restored.list(name).map(m=>m.text)).toEqual(["same remembered question","native reply"]);
      expect(restored.list(name).map(m=>m.role)).toEqual(["user","agent"]);
    }
  });
  it("sends through the common facade, publishes the verified reply into shared chat, and preserves resume state",async()=>{
    const f=fixture(), {name,agent}=await f.create();
    f.history.record({instance:name,sender:"You",role:"user",text:"question",ts:new Date().toISOString(),messageId:`native:${id}:user`});
    await expect(f.runtime.deliver(name,{type:"fleet_inbound",requestId:id,content:"question",meta:{source:"web"}})).resolves.toBe(true);
    expect(f.runtime.execution(name)).toBe("working");expect(f.runtime.available(name)).toBe(false);
    expect(f.start.mock.calls[0][0]).toMatchObject({cli:"codex",cwd:agent.cwd,prompt:"Agent instructions:\nUse native tools\n\nUser task:\nquestion"});
    f.settle();expect(f.runtime.execution(name)).toBe("idle");expect(f.runtime.available(name)).toBe(true);
    expect(f.history.list(name).map(message=>message.role)).toEqual(["user","agent"]);
    f.runtime.importHistory();expect(f.history.list(name)).toHaveLength(2);
    await f.runtime.deliver(name,{requestId:thread,content:"next",meta:{source:"web"}});
    expect(f.start.mock.calls[1][2].resumeSessionId).toBe(thread);f.settle(thread);
  });
  it("shares the physical execution slot while keeping per-instance pause and settings in the common registry",async()=>{
    const f=fixture(), {name}=await f.create();
    f.runtime.update(name,{display_name:"Renamed",description:"Common settings",model:"gpt-5.5",tags:["shared"]},()=>true);
    expect(f.runtime.get(name)).toMatchObject({name:"Renamed",description:"Common settings",model:"gpt-5.5"});
    f.runtime.setPaused(name,true);expect(f.runtime.status(name)).toBe("paused");
    await f.runtime.deliver(name,{requestId:id,content:"wake",meta:{source:"web"}});
    expect(f.runtime.status(name)).toBe("running");expect(f.runtime.busy()).toBe(true);
    f.settle();f.runtime.remove(name,()=>true);expect(f.fleet.instances[name]).toBeUndefined();expect(f.store.list()).toEqual([]);
  });
  it("does not wake or run after the caller expires and never treats terminal paste as a headless message",async()=>{
    const f=fixture(), {name}=await f.create();f.runtime.setPaused(name,true);
    await expect(f.runtime.deliver(name,{content:"expired"},{stillCurrent:()=>false})).rejects.toThrow(/current/);
    expect(f.runtime.status(name)).toBe("paused");expect(f.start).not.toHaveBeenCalled();
    await expect(f.runtime.execute(name,{type:"raw_paste",content:"dangerous command"})).rejects.toThrow(/terminal/);
    expect(f.start).not.toHaveBeenCalled();
  });
  it("saves removal and team cleanup together, then cleans shared metadata only after success",async()=>{
    const f=fixture(), {name,agent}=await f.create();
    f.fleet.teams={shared:{members:[name,"linux"],description:"Keep"},empty:{members:[name]}};
    f.save.mockImplementationOnce(()=>{expect(f.fleet.teams).toEqual({shared:{members:["linux"],description:"Keep"}});expect(f.removed).not.toHaveBeenCalled();throw Error("save failed");});
    expect(()=>f.runtime.remove(name,()=>true)).toThrow("save failed");
    expect(f.fleet.teams).toEqual({shared:{members:[name,"linux"],description:"Keep"},empty:{members:[name]}});
    expect(f.store.get(agent.id).name).toBe("Windows helper");expect(f.removed).not.toHaveBeenCalled();
    f.runtime.remove(name,()=>true);
    expect(f.fleet.teams).toEqual({shared:{members:["linux"],description:"Keep"}});expect(f.removed).toHaveBeenCalledWith(name,expect.objectContaining({runtime:"windows"}));
  });
  it.each([false,true])("deletes a Windows manager through FleetManager and clears its surviving report in the same save (save failure=%s)",async fails=>{
    // #5051 review: FleetManager validates the candidate fleet.yaml before it commits, so a dangling parent refused the deletion.
    const f=fixture(), {name}=await f.create(), root=mkdtempSync(join(tmpdir(),"agend-native-reporting-"));roots.push(root);
    const path=join(root,"fleet.yaml");
    writeFileSync(path,yaml.dump({defaults:{},teams:{solo:{members:[name]},shared:{members:[name,"report"]}},instances:{[name]:f.fleet.instances[name],report:{working_directory:root,reports_to:name}}}));
    const fm=new FleetManager(root) as any;fm.loadConfig(path);
    const runtime=new FleetWindowsRuntime({owner:{dataDir:f.home},fleet:()=>fm.fleetConfig,save:()=>fm.saveFleetConfig(),history:f.history,emit:()=>{}} as any,{store:f.store,bridge:f.bridge});
    fm.fleetWindowsRuntime=runtime;
    for (const team of ["solo", "shared"]) expect(fm.webPrefs.updateReplies("team:" + team, [team]).ok).toBe(true);
    const save=vi.spyOn(fm,"saveFleetConfig");
    if(fails)save.mockImplementationOnce(()=>{throw Error("failed to write");});
    const remove=fm.removeInstance(name,authorizeExplicitInstanceRemoval("delete-instance-tool"));
    const written=()=>yaml.load(readFileSync(path,"utf8")) as any;
    if(fails){
      await expect(remove).rejects.toThrow("failed to write");
      expect(fm.fleetConfig.instances.report.reports_to).toBe(name);expect(fm.fleetConfig.instances[name]).toBeDefined();
      expect(written().instances.report.reports_to).toBe(name);
      expect(fm.webPrefs.quickReplies(name, ["solo"])).toEqual(["solo"]);
    }else{
      await remove;
      expect(fm.fleetConfig.instances[name]).toBeUndefined();expect(fm.fleetConfig.instances.report).not.toHaveProperty("reports_to");
      expect(written().instances).toEqual({report:{working_directory:root}});
      expect(written().teams).not.toHaveProperty("solo");
      fm.fleetConfig.teams.solo = { members: ["report"] };
      expect(fm.webPrefs.quickReplies("report", ["solo"])).toEqual([]);
      expect(fm.webPrefs.quickReplies("report", ["shared"])).toEqual(["shared"]);
    }
    expect(save).toHaveBeenCalledOnce();
  });
  it("waits for terminal provider evidence for durable work and preserves failed/unknown outcomes",async()=>{
    const f=fixture(), {name}=await f.create(), beforeStart=vi.fn();
    const pending=f.runtime.execute(name,{requestId:id,content:"delegated work",meta:{from_instance:"linux"}},{beforeStart});
    expect(beforeStart).toHaveBeenCalledTimes(1);expect(f.history.list(name)[0].sender).toBe("linux");
    f.settle(id,{status:"failed",error:"connection lost",outcomeConfirmed:false});
    await expect(pending).resolves.toMatchObject({status:"failed",error:"connection lost",outcomeConfirmed:false});
    expect(f.runtime.status(name)).toBe("crashed");
  });
  // S-599: a message that the worker ended at its start, after reading Claude Code's start report.
  const ENDS:AgentBrowserStartEnd[]=[{reason:"tool",tool:"browser_evaluate"},{reason:"tool",tool:""},{reason:"no-report"},{reason:"not-ready"}];
  it("S-599: a message ended by the start guard is shown in the chat with the guard's sentence, in the fleet's language",async()=>{
    const was=getLocale();
    try {
      for (const locale of ["en","zh-TW"] as const) for (const end of ENDS) {
        setLocale(locale);
        const f=fixture(),{name,agent}=await f.create({cli:"claude-code",sandbox:"workspace-write"});
        await f.runtime.deliver(name,{requestId:id,content:"Open the page",meta:{source:"app",user:"Local app",user_id:"local-connector"}});
        f.settle(id,{status:"failed",output:"",error:agentBrowserStartEndText(end),browserGuard:end});
        const shown=f.events.filter(e=>e.event==="message" && e.data.role==="status").map(e=>String(e.data.text));
        expect(shown,`${locale} ${JSON.stringify(end)}`).toEqual([agentBrowserGuardText(end)]);
        // The turn that is kept says it in English, whatever the fleet's language.
        expect(f.store.get(agent.id).turns[0]).toMatchObject({status:"failed",error:agentBrowserStartEndText(end)});
      }
    } finally { setLocale(was); }
  });
  it("S-599: the guard's sentence in English is the one kept with the turn, and zh-TW says the same four things",()=>{
    const was=getLocale();
    try {
      setLocale("en");
      for (const end of ENDS) expect(agentBrowserGuardText(end),JSON.stringify(end)).toBe(agentBrowserStartEndText(end));
      setLocale("zh-TW");
      const zh=ENDS.map(end=>agentBrowserGuardText(end));
      for (const text of zh) {
        expect(text).toMatch(/^AgEnD 在這則訊息一開始就停止了它：/);
        expect(text).toContain("這則訊息沒有得到回覆，也不會自動重送。");
        expect(text).not.toContain("；");
        expect(text).not.toContain("{0}");
      }
      expect(zh[0]).toContain("（browser_evaluate）");expect(zh[1]).not.toContain("（");
      expect(zh[2]).toContain("Claude Code 沒有說明它有哪些工具");
      // A browser that was not ready: send again first, and turn it off only if it keeps happening.
      expect(zh[3]).toMatch(/這個 Agent 的瀏覽器還沒準備好。.*請再送一次。如果一直發生，請先關閉這個 Agent 的瀏覽器。$/);
      for (const text of zh.slice(0,3)) expect(text).toMatch(/要繼續的話，請先關閉這個 Agent 的瀏覽器，再送一次。$/);
      // The name of a tool goes into the sentence as it is given: the rule has already made sure it is plain.
      expect(tForLocale("zh-TW","windows.agent_browser_guard.tool","mcp__playwright__browser_navigate")).toContain("（mcp__playwright__browser_navigate）");
    } finally { setLocale(was); }
  });
  it("S-599: nothing of a guarded message's answer stays: the conversation from before goes on, and the reason is shown at its end and after an import",async()=>{
    const f=fixture(),{name,agent}=await f.create({cli:"claude-code",sandbox:"workspace-write"}),end:AgentBrowserStartEnd={reason:"tool",tool:"browser_evaluate"},sentence=agentBrowserStartEndText(end);
    const meta={source:"app",user:"Local app",user_id:"local-connector"},second="12345678-1234-4321-abcd-123456789014";
    // A first message that is answered: the agent has a conversation.
    await f.runtime.deliver(name,{requestId:id,content:"A first question",meta});f.settle();
    expect(f.store.get(agent.id).threadId).toBe(thread);
    // The next one is ended by the guard. As the bridge hands it over: no text, and no conversation id of this run.
    await f.runtime.deliver(name,{requestId:second,content:"Open the page",meta});
    f.settle(second,{status:"failed",output:"",threadId:undefined,error:sentence,browserGuard:end});
    expect(f.store.get(agent.id).threadId).toBe(thread);
    expect(f.store.get(agent.id).turns.find(turn=>turn.id===second)).toMatchObject({status:"failed",output:"",error:sentence});
    expect(f.events.filter(e=>e.event==="message" && e.data.role==="status").map(e=>e.data.text)).toEqual([sentence]);
    // After a restart the conversations are brought into a new history: the guarded turn shows its reason there, and no answer.
    const again:Array<{event:string;data:any}>=[],fresh=new WebChatHistory();
    const restarted=new FleetWindowsRuntime({owner:{dataDir:f.home},fleet:()=>f.fleet,save:vi.fn(),warn:vi.fn(),removed:vi.fn(),stopping:()=>false,history:fresh,emit:(event,data)=>{again.push({event,data});if(event==="message")fresh.record(data as any);}},{store:f.store,bridge:f.bridge});
    restarted.importHistory(name);
    expect(again.filter(e=>e.event==="message" && e.data.role==="status").map(e=>e.data.text)).toEqual([sentence]);
    expect(again.filter(e=>e.event==="message" && e.data.role==="agent").map(e=>e.data.text)).toEqual(["native reply"]);
  });
  it("S-599: when the worker could not make sure that the stopped program has ended: the chat says first what to check, the agent stays blocked, and the reason stays beside the warning, also in an import before the unlock",async()=>{
    const end:AgentBrowserStartEnd={reason:"not-ready"},sentence=agentBrowserStartEndText(end),was=getLocale();
    try {
      for (const locale of ["en","zh-TW"] as const) {
        setLocale(locale);
        const f=fixture(),{name,agent}=await f.create({cli:"claude-code",sandbox:"workspace-write"});
        await f.runtime.deliver(name,{requestId:id,content:"Open the page",meta:{source:"app",user:"Local app",user_id:"local-connector"}});
        // As the bridge hands it over when the worker ended without "finished": the reason, an unknown outcome, and a folder left behind.
        f.settle(id,{status:"failed",output:"",threadId:undefined,error:sentence,browserGuard:end,outcomeConfirmed:false,browserOutputLeft:1});
        const shown=f.events.filter(e=>e.event==="message" && e.data.role==="status").map(e=>String(e.data.text));
        // The chat: what to check stands before the reason, which ends with "send it again".
        expect(shown,locale).toEqual([`${tForLocale(locale,"windows.agent_browser_guard.end_unknown")} ${agentBrowserGuardText(end)}`]);
        expect(shown[0]).toBe(agentBrowserGuardText(end,true));
        if (locale==="zh-TW") { expect(shown[0]).toMatch(/^AgEnD 無法確認它停止的程式是否已經結束。請先確認相關程序已停止，再解除鎖定這個 Agent。 AgEnD 在這則訊息一開始就停止了它：/);expect(shown[0]).not.toContain("；"); }
        else expect(shown[0]).toMatch(/^AgEnD could not make sure that the program it stopped has ended\. Check that its Windows processes have stopped before you unlock this agent\. AgEnD stopped this message at its start: /);
        // The folder that could not be removed is warned of once.
        expect(f.warn.mock.calls.filter(call=>String(call[0]).includes("agent browser output folder"))).toHaveLength(1);
        // The agent is blocked, and its turn shows the warning first and the reason after it.
        const blocked=f.store.get(agent.id);
        expect(blocked).toMatchObject({blocked:true,activeId:id});
        expect(blocked.turns[0]).toMatchObject({status:"interrupted",error:`${WINDOWS_OUTCOME_UNKNOWN} ${sentence}`});
        // A history brought in now, before anybody unlocked the agent, shows the same: the reason is not lost.
        const again:Array<{event:string;data:any}>=[],fresh=new WebChatHistory();
        const restarted=new FleetWindowsRuntime({owner:{dataDir:f.home},fleet:()=>f.fleet,save:vi.fn(),warn:vi.fn(),removed:vi.fn(),stopping:()=>false,history:fresh,emit:(event,data)=>{again.push({event,data});if(event==="message")fresh.record(data as any);}},{store:f.store,bridge:f.bridge});
        restarted.importHistory(name);
        expect(again.filter(e=>e.event==="message" && e.data.role==="status").map(e=>e.data.text)).toEqual([`${WINDOWS_OUTCOME_UNKNOWN} ${sentence}`]);
        // Unlocked by a person who has looked: the turn keeps its reason, and the warning is gone.
        f.store.recover(agent.id,true);
        expect(f.store.get(agent.id)).toMatchObject({blocked:false});
        expect(f.store.get(agent.id).turns[0]).toMatchObject({status:"interrupted",error:sentence});
      }
    } finally { setLocale(was); }
  });
  it("S-599: a message ended by the start guard is never run again by itself: the same id gives the kept turn and starts nothing",async()=>{
    const f=fixture(),{name,agent}=await f.create({cli:"claude-code",sandbox:"workspace-write"}),end:AgentBrowserStartEnd={reason:"tool",tool:"browser_evaluate"};
    const meta={source:"app",user:"Local app",user_id:"local-connector"};
    await f.runtime.deliver(name,{requestId:id,content:"Open the page",meta});
    f.settle(id,{status:"failed",output:"",error:agentBrowserStartEndText(end),browserGuard:end});
    expect(f.start).toHaveBeenCalledOnce();
    // The same message again, as a repeated delivery would send it: nothing is started, and nothing new is shown.
    // (Whether the repeat is answered with the kept turn or refused is not what is asked here: either way nothing runs.)
    await f.runtime.deliver(name,{requestId:id,content:"Open the page",meta}).catch(()=>undefined);
    expect(f.start).toHaveBeenCalledOnce();
    expect(f.events.filter(e=>e.event==="message" && e.data.role==="status")).toHaveLength(1);
    expect(f.store.get(agent.id).turns).toHaveLength(1);
    expect(f.store.get(agent.id).turns[0]).toMatchObject({id,status:"failed",error:agentBrowserStartEndText(end)});
    // And after a restart of AgEnD the kept turn is still the answer.
    expect(new WindowsAgents(f.home,f.bridge).get(agent.id).turns[0]).toMatchObject({id,status:"failed"});
  });
});

describe("Fleet native routing and durable lane",()=>{
  function manager() {
    const native={available:vi.fn(()=>true),get:vi.fn(()=>({blocked:false,paused:false})),busy:vi.fn(()=>false),setPaused:vi.fn(),cancel:vi.fn(),deliver:vi.fn(async()=>true),status:vi.fn(()=>"running"),execution:vi.fn(()=>"idle"),execute:vi.fn(async(..._args:any[]):Promise<any>=>({status:"completed",output:"result",outcomeConfirmed:true}))};
    const fm=Object.create(FleetManager.prototype) as any;
    fm.fleetConfig={instances:{win:{runtime:"windows"},linux:{working_directory:"/tmp"}}};fm.managerBootId="manager-boot";fm.shuttingDown=false;
    fm.nativeInstanceRuntime=()=>native;
    fm.lifecycle=new Proxy({},{get(){throw Error("Linux lifecycle must not be accessed for a Windows instance");}});
    Object.defineProperty(fm,"daemons",{value:new Map()});fm.scheduleDeliveryOutboxPump=vi.fn();fm.logger={warn:vi.fn(),debug:vi.fn()};
    const outbox={contactAuthorizations:{origin:vi.fn(()=>undefined),operationTicket:vi.fn(()=>undefined)},begin:vi.fn(()=>"begun"),complete:vi.fn(),retryBeforeBegin:vi.fn(),admit:vi.fn(),
      // S-406: admission and its origin step in one transaction (DeliveryOutbox.admitWith); here, admit then the step.
      admitWith:vi.fn((input:unknown,then:(a:unknown)=>void)=>{const a=outbox.admit(input);then(a);return a;})};fm.deliveryOutbox=outbox;
    return {fm,native,outbox};
  }
  it("routes start/stop/wake/restart/status/delivery to the adapter before touching tmux lifecycle",async()=>{
    const {fm,native}=manager();
    await fm.startInstance("win",{runtime:"windows"},false,"fleet-topic",true);
    await fm.stopInstance("win");await fm.explicitWake("win");await fm.restartSingleInstance("win",{explicit:true});
    expect(fm.getInstanceStatus("win")).toBe("running");expect(fm.getInstanceExecutionState("win")).toBe("idle");
    await expect(fm.deliverToInstance("win",{content:"message"})).resolves.toBe(true);
    expect(native.deliver).toHaveBeenCalledTimes(1);expect(native.cancel).toHaveBeenCalledWith("win");
  });
  it("uses the manager generation only while the shared native slot can claim work",()=>{
    const {fm,native}=manager();expect(fm.deliveryBootId("win")).toBe("manager-boot");native.available.mockReturnValue(false);expect(fm.deliveryBootId("win")).toBeNull();
  });
  it("admits native outbound deliveries only from a live MCP generation, while keeping Linux generation checks",()=>{
    const {fm,outbox}=manager(),hasActive=vi.fn(()=>true);fm.nativeMcpStore={hasActive};
    outbox.admit.mockReturnValue({inserted:false,delivery:{deliveryId:id,state:"queued",kind:"fleet_inbound"}});
    const input={operationId:id,sourceInstance:"win",targetInstance:"linux",kind:"fleet_inbound",correlationId:"cid",payload:{content:"Work"}};
    expect(fm.getDaemonBootId("win")).toBe("manager-boot");
    expect(fm.admitDurableDelivery(input).deliveryId).toBe(id);
    expect(outbox.admit).toHaveBeenCalledWith(expect.objectContaining({sourceDaemonBootId:"manager-boot"}));
    hasActive.mockReturnValue(false);expect(()=>fm.admitDurableDelivery(input)).toThrow("no longer current");
    fm.daemons.set("linux",{bootId:"linux-boot"});
    expect(fm.getDaemonBootId("linux")).toBe("linux-boot");
    expect(()=>fm.admitDurableDelivery({...input,sourceInstance:"linux",sourceDaemonBootId:"old-linux-boot"})).toThrow("no longer current");
  });
  it("never inherits an external chat channel or Linux status watcher for native agents",async()=>{
    const {fm}=manager(), send=vi.fn();fm.adapter={sendText:send};fm.emitSseEvent=vi.fn();
    expect(fm.getAdapterForInstance("win")).toBeNull();expect(fm.getGroupIdForInstance("win")).toBe("");expect(fm.getInstanceAdapterId("win")).toBeUndefined();
    fm.startStatuslineWatcher("win");await fm.startWebChatProgress("win");await fm.sendCancelButton("win");
    expect(fm.notifyInstanceTopic("win","Local notice")).toBe(true);
    expect(fm.emitSseEvent).toHaveBeenCalledWith("message",expect.objectContaining({instance:"win",role:"status",text:"Local notice"}));expect(send).not.toHaveBeenCalled();
  });
  it("uses native cancellation and explicit removal without Linux teardown",async()=>{
    const {fm,native}=manager();Object.assign(fm,{deliveryEpochs:new Map(),instanceIdleWaiters:new Map(),lastInboundMsg:new Map(),webChatHistory:new WebChatHistory()});
    native.cancel.mockReturnValueOnce({id,status:"cancelling"});
    expect(fm.cancelInstance("win")).toBe(true);expect(fm.getDeliveryEpoch("win")).toBe(1);
    native.cancel.mockReturnValueOnce(null);expect(fm.cancelInstance("win")).toBe(false);
    const remove=vi.fn();(native as any).remove=remove;
    await expect(fm.removeInstance("win",{})).rejects.toThrow(/authorization/);
    await fm.removeInstance("win",authorizeExplicitInstanceRemoval("delete-instance-tool"));
    expect(remove).toHaveBeenCalledWith("win",expect.any(Function),undefined);
  });
  it("removes native schedules, history, search and preferences without deleting the Windows workspace",()=>{
    const {fm}=manager();Object.assign(fm,{deliveryEpochs:new Map(),instanceIdleWaiters:new Map(),lastActivity:new Map(),lastInboundUser:new Map(),rateLimitWarnedAt:new Map(),lastInboundMsg:new Map(),webChatHistory:new WebChatHistory(),
      scheduler:{list:vi.fn(()=>[{id:"win-schedule"}]),delete:vi.fn()},searchIndex:{removeInstance:vi.fn()}});
    const prefs={forgetInstance:vi.fn()}, files={forget:vi.fn()};
    for(const [key,value] of Object.entries({webPrefs:prefs,webFiles:files,themeStore:{forget:vi.fn()},webAppearance:{forget:vi.fn()},appearanceTools:{forget:vi.fn()},mods:{forgetInstance:vi.fn()}}))Object.defineProperty(fm,key,{value});
    fm.webChatHistory.record({instance:"win",sender:"You",text:"old",ts:new Date().toISOString()});
    fm.nativeInstanceRemoved("win");
    expect(fm.scheduler.list).toHaveBeenCalledWith("win");expect(fm.scheduler.delete).toHaveBeenCalledWith("win-schedule");
    expect(fm.webChatHistory.list("win")).toEqual([]);expect(fm.searchIndex.removeInstance).toHaveBeenCalledWith("win");expect(prefs.forgetInstance).toHaveBeenCalledWith("win");expect(files.forget).toHaveBeenCalledWith("win");
  });
  it("keeps the entire status frame available when one configured native profile is missing",()=>{
    const {fm,native}=manager(), home=mkdtempSync(join(tmpdir(),"agend-native-frame-"));roots.push(home);
    fm.dataDir=home;fm.fleetConfig={instances:{win:{runtime:"windows",working_directory:"C:\\Work"}},defaults:{}};
    native.get.mockImplementation(()=>{throw Error("profile missing");});fm.getPublicWebStatus=()=>({state:"closed"});fm.hostMemoryIndicator=()=>null;fm.webOnlyPromptPlace=()=>null;
    Object.defineProperty(fm,"webPrefs",{value:{rev:()=>0}});Object.defineProperty(fm,"themeStore",{value:{rev:()=>0}});fm.webChatHistory=new WebChatHistory();fm.startedAt=Date.now();
    const frame=fm.getUiStatus();expect(frame.instances).toHaveLength(1);expect(frame.instances[0]).toMatchObject({name:"win",runtime:"windows",status:"crashed",native_blocked:true,execution_state:null});
    expect(frame.instances[0].runtime_error).toContain("missing");expect(native.status).not.toHaveBeenCalled();
  });
  it("does not initialize native storage during startup or history restore when the opt-in feature is off",()=>{
    const {fm}=manager();vi.stubEnv("AGEND_WINDOWS_CLI","0");fm.nativeInstanceRuntime=vi.fn(()=>{throw Error("Native storage must not be opened");});
    expect(()=>fm.initializeNativeInstances()).not.toThrow();expect(()=>fm.initializeNativeInstances(true)).not.toThrow();expect(fm.nativeInstanceRuntime).not.toHaveBeenCalled();
  });
  it("isolates a malformed native store from the Linux fleet's startup and history restoration",()=>{
    const {fm}=manager(), home=mkdtempSync(join(tmpdir(),"agend-native-broken-startup-"));roots.push(home);writeFileSync(join(home,"windows-agents.json"),"{broken JSON");
    fm.dataDir=home;fm.nativeInstanceRuntime=FleetManager.prototype.nativeInstanceRuntime;fm.webChatHistory=new WebChatHistory();
    expect(()=>fm.initializeNativeInstances()).not.toThrow();expect(()=>fm.initializeNativeInstances(true)).not.toThrow();expect(fm.logger.warn).toHaveBeenCalledTimes(2);
    expect(fm.fleetConfig.instances.linux.working_directory).toBe("/tmp");
  });
  it("keeps status available when constructing the native store itself fails",()=>{
    const {fm}=manager(), home=mkdtempSync(join(tmpdir(),"agend-native-broken-frame-"));roots.push(home);writeFileSync(join(home,"windows-agents.json"),"{broken JSON");
    fm.dataDir=home;fm.nativeInstanceRuntime=FleetManager.prototype.nativeInstanceRuntime;fm.fleetConfig={instances:{win:{runtime:"windows"}},defaults:{}};
    fm.getPublicWebStatus=()=>({state:"closed"});fm.hostMemoryIndicator=()=>null;fm.webOnlyPromptPlace=()=>null;
    Object.defineProperty(fm,"webPrefs",{value:{rev:()=>0}});Object.defineProperty(fm,"themeStore",{value:{rev:()=>0}});fm.webChatHistory=new WebChatHistory();fm.startedAt=Date.now();
    expect(fm.getInstanceStatus("win")).toBe("crashed");expect(fm.getInstanceExecutionState("win")).toBeNull();
    expect(fm.getUiStatus().instances[0]).toMatchObject({name:"win",runtime:"windows",native_blocked:true,status:"crashed"});
  });
  it("completes the same durable outbox row and returns requested peer results with the original correlation id",async()=>{
    const {fm,native,outbox}=manager();
    native.execute.mockImplementationOnce(async(_name:any,_payload:any,opts:any)=>{opts.beforeStart();return {status:"completed",output:"native result",outcomeConfirmed:true};});
    const row={deliveryId:id,targetDaemonBootId:"manager-boot",attemptNo:1,targetInstance:"win",sourceInstance:"linux",kind:"fleet_inbound",correlationId:"peer-request",payload:{content:"question",meta:{requires_reply:"true"}}};
    await fm.dispatchDurableDelivery(row);
    expect(outbox.complete).toHaveBeenCalledWith(id,"manager-boot",1,"delivered","completed");
    expect(outbox.admit).toHaveBeenCalledWith(expect.objectContaining({sourceInstance:"win",targetInstance:"linux",correlationId:"peer-request",payload:expect.objectContaining({content:"native result",meta:expect.objectContaining({requires_reply:"false"})})}));
    expect(fm.scheduleDeliveryOutboxPump).toHaveBeenCalled();
  });
  it("does not emit a second peer result after the native agent has explicitly reported through MCP",async()=>{
    const {fm,native,outbox}=manager();
    native.execute.mockImplementationOnce(async(_name:any,_payload:any,opts:any)=>{opts.beforeStart();return {status:"completed",output:"Already reported",outcomeConfirmed:true,reportedCorrelationIds:["peer-request"]};});
    await fm.dispatchDurableDelivery({deliveryId:id,targetDaemonBootId:"manager-boot",attemptNo:1,targetInstance:"win",sourceInstance:"linux",kind:"fleet_inbound",correlationId:"peer-request",payload:{content:"question",meta:{requires_reply:"true"}}});
    expect(outbox.complete).toHaveBeenCalledWith(id,"manager-boot",1,"delivered","completed");expect(outbox.admit).not.toHaveBeenCalled();
  });
  it("fails unsupported terminal jobs without launching a native process, and keeps uncertain results non-retriable",async()=>{
    const {fm,native,outbox}=manager(), row={deliveryId:id,targetDaemonBootId:"manager-boot",attemptNo:1,targetInstance:"win",sourceInstance:"linux",kind:"raw_paste",payload:{content:"raw"}};
    await fm.dispatchDurableDelivery(row);expect(native.execute).not.toHaveBeenCalled();expect(outbox.complete).toHaveBeenCalledWith(id,"manager-boot",1,"failed",expect.stringContaining("terminal"));
    outbox.complete.mockClear();native.execute.mockImplementationOnce(async(_name:any,_payload:any,opts:any)=>{opts.beforeStart();return {status:"failed",output:"",error:"unknown",outcomeConfirmed:false};});
    await fm.dispatchDurableDelivery({...row,kind:"fleet_inbound"});expect(outbox.complete).toHaveBeenCalledWith(id,"manager-boot",1,"uncertain","unknown");expect(outbox.retryBeforeBegin).not.toHaveBeenCalled();
  });
});

describe("S-224 exec admitted-input capture", () => {
  it("S-230 keeps each exec agent's C lane independent, including an unresolved run on another agent", async () => {
    const close = vi.fn(), connection = { endpoint: "http://127.0.0.1:19280/agent", token: "a".repeat(64), tools: ["task"] };
    const open = vi.fn<FleetWindowsRuntimeHost["openMcp"] & Function>(() => ({ connection, close, reportedCorrelations: () => [] }));
    const f = fixture(open), first = await f.create();
    const second = await f.runtime.create({ name: "Second Windows helper", cli: "codex", sandbox: "read-only", instructions: "Use native tools", tags: [] }, () => true);
    const registration = { assertRegistration() {} };
    const lanes = new Map<string, RequestContextLocalTurns>(), contexts = new Map<string, RequestContextV1>();
    const ownerOf = (name: string): RequestContextRuntimeOwner => ({ instance: name, incarnation: `${name}-generation`,
      workGeneration: "exec-lane", daemonBootId: "fixture-boot", spawnGeneration: 1, launchFenceEpoch: 0, deliveryEpoch: 0 });
    for (const { name } of [first, second]) {
      const owner = ownerOf(name), root = randomUUID();
      const context: RequestContextV1 = { ref: { version: 1, contextId: root, rootContextId: root },
        rootEvidenceRef: `fixture:${name}`, ingress: "guest", initiatingActor: { kind: "unknown", reason: "unidentified" },
        source: { instance: name, incarnation: owner.incarnation }, sourceAudience: { kind: "web", ref: randomUUID() } };
      lanes.set(name, new RequestContextLocalTurns({ registration,
        input: (inputId, wireSha256, actualOwner) => ({ inputId, wireSha256, owner: actualOwner, context, proof: { kind: "independent" } }),
        context: key => contexts.get(key) ?? null, retain: value => { contexts.set(value.ref.contextId, value); },
        canManage: () => false, recovery: () => null, saveRecovery: () => {} }));
    }
    let misroute = false;
    f.runtime.setRequestContextExecLifecycles(name => lanes.get(misroute ? first.name : name)!, ownerOf, registration);
    await f.runtime.deliver(first.name, { requestId: id, content: "Question A" }, { requestContextInputId: "input-a" });
    f.settle(id, { outcomeConfirmed: false });
    const a = lanes.get(first.name)!.current(ownerOf(first.name)); expect(a?.inputId).toBe("input-a");
    misroute = true;
    await expect(f.runtime.deliver(second.name, { requestId: thread, content: "Question B" }, { requestContextInputId: "input-b" })).rejects.toThrow(/lane differs/);
    expect(lanes.get(first.name)!.current(ownerOf(first.name))).toBe(a);
    misroute = false;
    await f.runtime.deliver(second.name, { requestId: thread, content: "Question B" }, { requestContextInputId: "input-b" });
    expect(lanes.get(first.name)!.current(ownerOf(first.name))).toBe(a);
    expect(lanes.get(second.name)!.current(ownerOf(second.name))?.inputId).toBe("input-b");
    expect(open.mock.calls[1][4]?.snapshot.owner.instance).toBe(second.name); f.settle(thread);
  });
  async function scoped(registration?:import("../src/request-context-fence.js").RequestContextRegistrationGate) {
    const close = vi.fn(), connection = { endpoint: "http://127.0.0.1:19280/agent", token: "a".repeat(64), tools: ["task"] };
    const open = vi.fn<FleetWindowsRuntimeHost["openMcp"] & Function>((_name, _id, _sandbox, _current, _scope) => ({ connection, close, reportedCorrelations: () => [] }));
    const f = fixture(open), { name, agent } = await f.create();
    const owner: RequestContextRuntimeOwner = { instance: name, incarnation: "native-generation", workGeneration: "exec-lane", daemonBootId: "coordinator-boot", spawnGeneration: 1, launchFenceEpoch: 0, deliveryEpoch: 0 };
    const inputs = new Map<string, PreparedRequestContextInput>(), contexts = new Map<string, RequestContextV1>();
    const turns = new RequestContextLocalTurns({ registration, input: key => inputs.get(key) ?? null, context: key => contexts.get(key) ?? null,
      retain: value => { contexts.set(value.ref.contextId, value); }, canManage: () => true, recovery: () => null, saveRecovery: () => {} });
    const prepare = (key: string, text = "Question") => { const root = randomUUID(); inputs.set(key, { inputId: key, wireSha256: deliveryContentDigest(text), owner,
      proof: { kind: "independent" }, context: { ref: { version: 1, contextId: root, rootContextId: root }, rootEvidenceRef: "accepted-input", ingress: "guest",
        initiatingActor: { kind: "person", platform: "discord", userId: "demo-person" }, source: { instance: name, incarnation: owner.incarnation },
        sourceAudience: { kind: "web", ref: randomUUID() } } }); };
    f.runtime.setRequestContextExecLifecycle(turns, () => owner);
    return { ...f, name, agent, owner, turns, inputs, prepare, open, close };
  }
  it("resolves the admitted input at claim, preserves the captured grant across retry, and ends on confirmed completion", async () => {
    const f = await scoped(); f.prepare("input-a");
    await f.runtime.deliver(f.name, { requestId: id, content: "Question" }, { requestContextInputId: "input-a" });
    const captured = f.open.mock.calls[0][4] as RequestContextCallLease;
    expect(captured.snapshot.inputId).toBe("input-a"); expect(captured.current()).toBe(true);
    await f.runtime.deliver(f.name, { requestId: id, content: "Question" }, { requestContextInputId: "not-a-new-input" });
    expect(f.open).toHaveBeenCalledTimes(1); expect(captured.current()).toBe(true);
    expect(JSON.stringify(f.store.get(f.agent.id))).not.toContain(captured.snapshot.token);
    f.settle(); expect(captured.current()).toBe(false); expect(f.turns.current(f.owner)).toBeNull();
  });
  it("retires an unconfirmed exec binding only after durable recovery confirms its outcome, then admits independent B", async () => {
    const f=await scoped(); f.prepare("a"); f.prepare("b");
    await f.runtime.deliver(f.name,{requestId:id,content:"Question"},{requestContextInputId:"a"});
    const a=f.turns.current(f.owner);
    f.settle(id,{outcomeConfirmed:false});
    expect(f.turns.current(f.owner)).toBe(a);
    await expect(f.runtime.deliver(f.name,{requestId:thread,content:"Question"},{requestContextInputId:"b"})).rejects.toThrow(/must wait/);
    f.tasks.set(id,{...f.tasks.get(id)!,outcomeConfirmed:true}); // Executor recovery, no second onSettled callback.
    await f.runtime.deliver(f.name,{requestId:thread,content:"Question"},{requestContextInputId:"b"});
    expect(f.turns.current(f.owner)?.inputId).toBe("b");
    expect(f.open).toHaveBeenCalledTimes(2); f.settle(thread);
  });
  it("execute retires recovered confirmed A at claim without a prior status read, then accepts independent B", async () => {
    const f=await scoped(); f.prepare("a"); f.prepare("b");
    const first=f.runtime.execute(f.name,{requestId:id,content:"Question"},{requestContextInputId:"a"});
    f.settle(id,{outcomeConfirmed:false}); await first;
    const a=f.turns.current(f.owner); expect(a?.inputId).toBe("a");
    await expect(f.runtime.execute(f.name,{requestId:thread,content:"Question"},{requestContextInputId:"b"})).rejects.toThrow(/must wait/);
    expect(f.turns.current(f.owner)).toBe(a);
    f.tasks.set(id,{...f.tasks.get(id)!,outcomeConfirmed:true});
    const get=vi.spyOn(f.runtime,"get"),beforeStart=vi.fn(()=>expect(get).not.toHaveBeenCalled());
    const next=f.runtime.execute(f.name,{requestId:thread,content:"Question"},{requestContextInputId:"b",beforeStart});
    const accepted=next.then(()=>true,()=>false);
    expect(f.turns.current(f.owner)?.inputId).toBe("b"); expect(beforeStart).toHaveBeenCalledOnce();
    expect(f.start).toHaveBeenCalledTimes(2); f.settle(thread); expect(await accepted).toBe(true);
  });
  it("defers independent B before any old-grant close or journal write, without laundering A", async () => {
    const f = await scoped(); f.prepare("a"); f.prepare("b");
    await f.runtime.deliver(f.name, { requestId: id, content: "Question" }, { requestContextInputId: "a" });
    const a = f.turns.current(f.owner); const beforeStart = vi.fn();
    await expect(f.runtime.deliver(f.name, { requestId: thread, content: "Question" }, { requestContextInputId: "b", beforeStart })).rejects.toThrow(/must wait/);
    expect(beforeStart).not.toHaveBeenCalled(); expect(f.close).not.toHaveBeenCalled(); expect(f.open).toHaveBeenCalledTimes(1);
    expect(f.turns.current(f.owner)).toBe(a); expect(f.store.get(f.agent.id).turns).toHaveLength(1); f.settle();
  });
  it("also applies C eligibility when no native process owns the slot", async () => {
    const f = await scoped(); f.prepare("outside"); f.prepare("independent");
    const prior = f.turns.beforeWrite("outside", deliveryContentDigest("Question"), f.owner);
    await expect(f.runtime.deliver(f.name, { requestId: id, content: "Question" }, { requestContextInputId: "independent" })).rejects.toThrow(/must wait/);
    expect(f.turns.current(f.owner)).toBe(prior); expect(f.open).not.toHaveBeenCalled(); expect(f.start).not.toHaveBeenCalled();
  });
  it("rejects missing or changed admitted input before launch, and a failed claim doesn't leave a phantom turn", async () => {
    const f = await scoped(); f.prepare("a");
    await expect(f.runtime.deliver(f.name, { requestId: id, content: "Question", requestContextInputId: "a" })).rejects.toThrow(/no trustworthy parent/);
    await expect(f.runtime.deliver(f.name, { requestId: id, content: "different" }, { requestContextInputId: "a" })).rejects.toThrow(/admitted input unavailable/);
    expect(f.start).not.toHaveBeenCalled(); expect(f.open).not.toHaveBeenCalled();
    await expect(f.runtime.deliver(f.name, { requestId: id, content: "Question" }, { requestContextInputId: "a", beforeStart: () => { throw Error("claim revoked"); } })).rejects.toThrow("claim revoked");
    expect(f.turns.current(f.owner)).toBeNull(); expect(f.open).not.toHaveBeenCalled();
  });
  it("S-226 unconfirmed exec remains a drain reference until actual recovery confirmation",async()=>{
    const registration={assertRegistration:vi.fn()},f=await scoped(registration);f.prepare("a");
    await f.runtime.deliver(f.name,{requestId:id,content:"Question"},{requestContextInputId:"a"});const root=f.inputs.get("a")!.context!.ref.rootContextId;
    expect(f.runtime.drainView(root).references).toHaveLength(1);
    f.settle(id,{status:"failed",outcomeConfirmed:false});
    f.runtime.get(f.name);expect(f.runtime.drainView(root).references).toHaveLength(1);
    f.tasks.set(id,{...(f.tasks.get(id)!),status:"completed",outcomeConfirmed:true});
    f.runtime.get(f.name);expect(f.runtime.drainView(root).references).toEqual([]);
  });

});


describe("S-230 shared admission fence", () => {
  it.each(["deliver", "execute"] as const)("%s holds before native claim or journal and resumes once", async lane => {
    const f = fixture(), { name, agent } = await f.create();
    const publication = new RequestContextPublication({ owner: "fixture-fleet", current: () => true }, false), fence = publication.fence();
    (f.runtime as any).host.requestContextAdmission = () => publication.admission;
    const work = f.runtime[lane](name, { requestId: id, content: "synthetic held input" });
    await Promise.resolve(); expect(f.start).not.toHaveBeenCalled(); expect(f.store.get(agent.id).turns).toHaveLength(0);
    publication.abandon(fence, () => null);
    await vi.waitFor(() => expect(f.start).toHaveBeenCalledTimes(1));
    f.settle(); await work; expect(f.store.get(agent.id).turns).toHaveLength(1);
  });
  it("stopping while held creates no native turn and cannot become a later owner's input", async () => {
    const f = fixture(), { name, agent } = await f.create();
    const publication = new RequestContextPublication({ owner: "fixture-fleet", current: () => true }, false), fence = publication.fence();
    (f.runtime as any).host.requestContextAdmission = () => publication.admission;
    const work = f.runtime.execute(name, { requestId: id, content: "stale held input" });
    const refused = expect(work).rejects.toThrow(/no longer current/);
    f.stop(); publication.admission.changed(); await refused;
    publication.abandon(fence, () => null); expect(f.start).not.toHaveBeenCalled(); expect(f.store.get(agent.id).turns).toHaveLength(0);
  });
});


describe("S-230 actual exec claim and accepted human input",()=>{
 async function prepared(over:Record<string,unknown>={}){
  const close=vi.fn(),open=vi.fn<FleetWindowsRuntimeHost["openMcp"] & Function>(()=>({connection:{endpoint:"http://127.0.0.1:19280/agent",token:"a".repeat(64),tools:["task"]},close,reportedCorrelations:()=>[]}));
  const f=fixture(open),{name,agent}=await f.create(over),box=new DeliveryOutbox(join(f.home,"outbox.db"),"manager",{requestContextDispatchVersion:1});outboxes.push(box);box.activateRequestContextBarrier();
  const registration={assertRegistration:()=>{}},workGeneration=randomUUID();
  const owner=createRequestContextExecOwner(box,{instance:name,managerBootId:"manager",registration,
   work:{current:()=>true,identity:()=>({incarnation:"native-v1",workGeneration}),fresh:()=>{throw Error("Not a fresh launch");}},
   current:()=>true,incarnation:()=>"native-v1",deliveryEpoch:()=>0,admitted:()=>true,canManage:()=>false,consumptionCurrent:()=>true});
  f.runtime.setRequestContextExecLifecycles(()=>owner.turns,()=>owner.owner(),registration,(_name,...args)=>owner.prepare(...args));
  const body="Original admitted question",receipt=box.createHumanReceiptWithRequestContext({targetInstance:name,originalBody:body,origin:nativeHumanOrigin("telegram","fixture","demo-person","Demo person",false,"message")!,inputKind:"fleet_inbound",managerBootId:"manager"},
   {incarnation:"native-v1",room:null,web:null,route:{kind:"instance"},platform:()=>"telegram"}).receipt;
  const content=formatNativeHuman(body,{source:"telegram",user:"Demo person",user_id:"demo-person",verification_id:receipt.message_id},"mcp",{dialect:"compact",replyHint:false});
  const options={requestContextInputId:`human:${receipt.message_id}`};
  return {...f,name,agent,box,receipt,content,options,owner,open,close};
 }
 // S-467: the browser sentence is part of the text whose delivery is proven. A message sent again must get the
 // sentence it got the first time, whatever changed since; otherwise the repeat is refused as "another input claim".
 const browserFile=(home:string,name:string)=>join(home,"agent-browsers",name,"playwright-mcp.json");
 const turnOn=(home:string,name:string)=>{mkdirSync(join(home,"agent-browsers",name),{recursive:true});writeFileSync(browserFile(home,name),JSON.stringify({browser:{cdpEndpoint:`ws://127.0.0.1:41234/${"ab".repeat(16)}`,cdpHeaders:{Authorization:`Bearer ${"A".repeat(43)}`}}}));};
 const toldWhereTheToolsAre=(home:string)=>{const dir=join(home,"playwright-mcp");mkdirSync(dir,{recursive:true});writeFileSync(join(dir,"cli.js"),"");vi.stubEnv(AGENT_BROWSER_MCP_CLI_ENV,join(dir,"cli.js"));};
 it("S-467: a message sent again after its browser was turned on gets the text it got the first time, and is launched once",async()=>{
  // AgEnD was not told where the browser's tools are, and no browser is on: the message gets no sentence.
  const f=await prepared({cli:"claude-code",sandbox:"workspace-write"}),pending=f.runtime.execute(f.name,{requestId:id,content:f.content},f.options);
  const first=f.start.mock.calls[0][2];expect(first.execInput).toBeTruthy();expect(first.context).not.toContain("agent browser");expect(first.browser).toBeUndefined();
  // The person turns the browser on in the app; now a new message would get the "not told" sentence.
  turnOn(f.home,f.name);
  expect(agentBrowserForMessage({home:f.home,name:f.name,agent:{cli:"claude-code",sandbox:"workspace-write",cwd:f.store.get(f.agent.id).cwd},env:process.env}).sentence).toBe("not-told");
  // The same message again: the saved claim is found, the same text is composed, nothing is refused, nothing is launched again.
  await f.runtime.deliver(f.name,{requestId:id,content:f.content},f.options);
  expect(f.start).toHaveBeenCalledOnce();
  // A message saved before this existed has no sentence saved with it either: this is that case too.
  expect(JSON.parse(readFileSync(join(f.home,"windows-agents.json"),"utf8")).requests[id].browserSentence).toBeUndefined();
  f.settle();await pending;
 });
 it("S-467: a message sent again after its browser was turned off, and AgEnD started another way, still gets its first text, and is launched once",async()=>{
  const f=await prepared({cli:"claude-code",sandbox:"workspace-write"});
  toldWhereTheToolsAre(f.home);turnOn(f.home,f.name);
  const pending=f.runtime.execute(f.name,{requestId:id,content:f.content},f.options),first=f.start.mock.calls[0][2];
  expect(first.context).toContain(AGENT_BROWSER_CONTEXT);expect(first.browser).toMatchObject({endpoint:`ws://127.0.0.1:41234/${"ab".repeat(16)}`});
  expect(JSON.parse(readFileSync(join(f.home,"windows-agents.json"),"utf8")).requests[id].browserSentence).toBe("fixed");
  // The door's secret is not saved with the message.
  expect(readFileSync(join(f.home,"windows-agents.json"),"utf8")).not.toContain("Bearer");
  // Off, and the variable is gone: a new message would now get nothing at all.
  rmSync(browserFile(f.home,f.name));vi.stubEnv(AGENT_BROWSER_MCP_CLI_ENV,"");
  expect(agentBrowserForMessage({home:f.home,name:f.name,agent:{cli:"claude-code",sandbox:"workspace-write",cwd:f.store.get(f.agent.id).cwd},env:process.env})).toEqual({});
  await f.runtime.deliver(f.name,{requestId:id,content:f.content},f.options);
  expect(f.start).toHaveBeenCalledOnce();
  // And across a restart of AgEnD: the saved sentence is read back from the store.
  expect(new WindowsAgents(f.home,f.bridge).requestBrowserSentence(f.agent.id,id)).toBe("fixed");
  expect(f.store.requestBrowserSentence(f.agent.id,randomUUID())).toBeUndefined();
  f.settle();await pending;
 });
 it("claims the actual composed bytes, keeps its original grant waiting, and consumes once only after the main input write",async()=>{
  const f=await prepared(),pending=f.runtime.execute(f.name,{requestId:id,content:f.content},f.options);
  const [task,,options]=f.start.mock.calls[0];expect(options.execInput).toBeTruthy();expect(task.prompt).toContain("Agent instructions:");
  const scope=f.open.mock.calls[0][4]!,ready=f.open.mock.calls[0][5]!;let permitted=false;void ready().then(v=>permitted=v);await Promise.resolve();expect(permitted).toBe(false);
  expect(f.box.getHumanReceipt(f.receipt.receipt_id)?.state).toBe("queued");
  const witness=new NativeExecInputWitness(options.execInput!,task,options,"stdin-text",nativeExecInputBytes(task,options),p=>options.onInputWritten!(p));
  witness.spawnedMain();await Promise.resolve();expect(permitted).toBe(false);witness.stdinFinished();expect(await ready()).toBe(true);
  expect(f.box.getHumanReceipt(f.receipt.receipt_id)?.state).toBe("delivered");expect(scope.current()).toBe(true);
  await f.runtime.deliver(f.name,{requestId:id,content:f.content},f.options);expect(f.start).toHaveBeenCalledOnce();expect(f.open).toHaveBeenCalledOnce();
  f.settle();await pending;expect(scope.current()).toBe(false);expect(f.owner.turns.current(f.owner.owner())).toBeNull();
  expect(f.runtime.requestContextCompletion(f.name,id,f.options.requestContextInputId).current()).toBe(true);
  expect(()=>f.runtime.requestContextCompletion(f.name,id,`delivery:${id}:2`)).toThrow("another admitted input");
 });
 it("live output and restart import use the same original projection and positively proven journal completion",async()=>{
  const f=await prepared(),project=vi.fn((_name:string,_task:NativeExecutionResult,completion:ReturnType<FleetWindowsRuntime["requestContextCompletion"]>)=>{expect(completion.reference.inputId).toBe(f.options.requestContextInputId);return {replyTo:{boot:"a",id:1,sender:"Original person",text:"Original question"}};});
  (f.runtime as any).host.projectRequestContextOutput=project;
  const pending=f.runtime.execute(f.name,{requestId:id,content:f.content},f.options),[task,,options]=f.start.mock.calls[0];let proof!:NativeExecInputProof;
  const witness=new NativeExecInputWitness(options.execInput!,task,options,"stdin-text",nativeExecInputBytes(task,options),p=>{proof=p;options.onInputWritten!(p);});witness.spawnedMain();witness.stdinFinished();
  f.settle(id,{execInputProof:proof});await pending;
  expect(f.history.findByMessageId(f.name,`native:${id}:reply`)?.replyTo?.sender).toBe("Original person");
  const reopened=new WindowsAgents(f.home,{...f.bridge,get:()=>null} as any),history=new WebChatHistory(),events:any[]=[];
  expect(reopened.requestExecCompletion(f.agent.id,id)).toMatchObject({outcomeConfirmed:true,execInputProof:proof});
  const runtime=new FleetWindowsRuntime({owner:{dataDir:f.home},fleet:()=>f.fleet,save:()=>{},stopping:()=>false,history,projectRequestContextOutput:project,emit:(event,data)=>{events.push({event,data});if(event==="message")history.record(data as any);}}, {store:reopened,bridge:{...f.bridge,get:()=>null} as any});
  runtime.setRequestContextExecLifecycles(()=>f.owner.turns,()=>f.owner.owner(),f.owner.turns.registrationGate!,(_name,...args)=>f.owner.prepare(...args));
  runtime.importHistory();runtime.importHistory();expect(history.list(f.name)).toHaveLength(1);expect(history.list(f.name)[0]?.replyTo?.sender).toBe("Original person");expect(history.list(f.name)[0]?.messageId).toBe(`native:${id}:reply`);
  expect(events.filter(e=>e.event==="message")).toHaveLength(1);expect(project).toHaveBeenCalledTimes(3);
  const path=join(f.home,"windows-agents.json"),saved=readFileSync(path,"utf8");
  for(const kind of ["context","proof","output"]){const data=JSON.parse(saved);
    if(kind==="context")data.requests[id].requestContextReference.rootContextId=randomUUID();
    else if(kind==="proof")data.requests[id].execCompletion.proof.token=randomUUID();
    else data.agents.find((a:any)=>a.id===f.agent.id).turns[0].output="Altered stored output";
    writeFileSync(path,JSON.stringify(data));expect(()=>new WindowsAgents(f.home,{...f.bridge,get:()=>null} as any)).toThrow();
  }
  writeFileSync(path,saved);

 });
 it("a failure after C binds but before the frame seal retires only that unstarted snapshot",async()=>{
  const f=await prepared(),lifecycle=(f.runtime as any).requestContextLifecycle,prepare=lifecycle.prepare;
  lifecycle.prepare=(...args:any[])=>{const frame=prepare(...args);return {...frame,bind:(snapshot:any)=>{frame.bind(snapshot);throw Error("Fixture final binding failed");}};};
  await expect(f.runtime.execute(f.name,{requestId:id,content:f.content},f.options)).rejects.toThrow("final binding failed");
  expect(f.owner.turns.current(f.owner.owner())).toBeNull();expect(f.start).not.toHaveBeenCalled();expect(f.box.getHumanReceipt(f.receipt.receipt_id)?.state).toBe("uncertain");
 });
 it("a missing actual MCP endpoint aborts before provider start and leaves the exact receipt uncertain",async()=>{
  const f=await prepared();f.open.mockReturnValueOnce(null);
  await expect(f.runtime.execute(f.name,{requestId:id,content:f.content},f.options)).rejects.toThrow("tools are unavailable");
  expect(f.start).not.toHaveBeenCalled();expect(f.owner.turns.current(f.owner.owner())).toBeNull();expect(f.box.getHumanReceipt(f.receipt.receipt_id)?.state).toBe("uncertain");
 });
 it("ending without a positive write releases waiting tools as false and retains uncertain C work until confirmed recovery",async()=>{
  const f=await prepared(),pending=f.runtime.execute(f.name,{requestId:id,content:f.content},f.options),ready=f.open.mock.calls[0][5]!,scope=f.open.mock.calls[0][4]!;
  f.settle(id,{status:"failed",outcomeConfirmed:false});await pending;expect(await ready()).toBe(false);expect(scope.current()).toBe(true);expect(f.box.getHumanReceipt(f.receipt.receipt_id)?.state).toBe("uncertain");
  const options=f.callbacks.get(id)!;expect(()=>options.onInputWritten!({...options.execInput!,inputSha256:options.execInput!.wireSha256} as NativeExecInputProof)).toThrow();
  f.tasks.set(id,{...f.tasks.get(id)!,outcomeConfirmed:true});f.runtime.get(f.name);expect(scope.current()).toBe(false);
 });
});


it("S-230 retired conversation factories cannot serve again, and a pending profile preparation blocks retirement",async()=>{
 const f=fixture();(f.bridge as any).idleForRequestContext=()=>true;
 let resume!:(cwd:string)=>void;(f.bridge as any).prepareWorkspace=()=>new Promise<string>(resolve=>resume=resolve);
 const pending=f.create();expect(()=>f.runtime.retireForRequestContext()).toThrow("not physically retired");resume("C:\\Fixture");const {name,agent}=await pending;
 f.runtime.retireForRequestContext();await expect(f.runtime.deliver(name,{content:"Must not start"})).rejects.toThrow("factory is retired");expect(()=>f.runtime.register()).toThrow("factory is retired");expect(f.start).not.toHaveBeenCalled();expect(f.store.get(agent.id).instructions).toBe("Use native tools");
});
