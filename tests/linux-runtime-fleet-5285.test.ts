import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadFleetConfigSource } from "../src/config.js";
import { validateFleetConfig } from "../src/config-validator.js";
import { fleetLinuxLocation } from "../src/fleet-linux-location.js";
import { WebChatHistory } from "../src/web-chat-history.js";
import type { LinuxPairings } from "../src/linux-runtime-pairing.js";
import type { AgentRuntimeChanges } from "../src/agent-runtime-change.js";
import type { FleetConfig } from "../src/types.js";
import { normalizeSettingsInstancePatch } from "../src/settings-instance-patch.js";
import { FleetManager } from "../src/fleet-manager.js";

const machineId = randomUUID();
const target = { runtime:"linux", machine_id:machineId, native_agent_id:randomUUID(), backend:"codex",
  native_adapter:"exec", native_sandbox:"read-only", linux_location:{ account:"work", workspace:{kind:"private"} } };
const source = (row:object) => ({ instances:{ atlas:row } });
afterEach(()=>{ vi.unstubAllEnvs(); });

describe("paired Linux Fleet opt-in",()=>{
  it.each([undefined,"pairing","true","EXEC"])("refuses assignments before local allocation in mode %s", mode=>{
    vi.stubEnv("AGEND_PAIRED_LINUX",mode);
    expect(validateFleetConfig(source(target)).errors.some(e=>e.path==="instances.atlas.runtime")).toBe(true);
    expect(()=>loadFleetConfigSource(JSON.stringify(source(target)))).toThrow("Invalid paired Linux assignment");
  });
  it("round trips the exact location and never calls the local launch path",async()=>{
    vi.stubEnv("AGEND_PAIRED_LINUX","exec");
    expect(validateFleetConfig(source(target)).errors).toEqual([]);
    const fleetConfig=loadFleetConfigSource(JSON.stringify(source(target)));
    expect(fleetConfig.instances.atlas).toMatchObject({...target,model:"",working_directory:""});
    const host = Object.assign(Object.create(FleetManager.prototype),{fleetConfig,startHold:vi.fn(()=>{throw Error("local");})});
    await host.startInstance("atlas",fleetConfig.instances.atlas,true);
    await host.startInstance("atlas",{runtime:"wsl"},true);
    expect(host.startHold).not.toHaveBeenCalled();
  });
  it("keeps ordinary settings edits from redirecting a checked assignment",()=>{
    for (const patch of [{machine_id:randomUUID()},{native_sandbox:"workspace-write"},{runtime:"wsl"}])
      expect(()=>normalizeSettingsInstancePatch(target,patch)).toThrow();
    expect(normalizeSettingsInstancePatch(target,{linux_location:{account:"other"}}).linux_location).toEqual(target.linux_location);
  });
  it.each([{runtime:"wsl"},{general_topic:true},{native_adapter:"pane"},{machine_id:"bad"},
    {linux_location:{account:"work",workspace:{kind:"project",root:"project",relative:"../other"}}}])
  ("refuses an incomplete or conflicting assignment %j", patch=>{
    vi.stubEnv("AGEND_PAIRED_LINUX","exec");
    const data = source({...target,...patch});
    expect(validateFleetConfig(data).errors.length).toBeGreaterThan(0);
    expect(()=>loadFleetConfigSource(JSON.stringify(data))).toThrow();
  });
  it("checks the target before save, unwinds failed writes and fences web delivery after disable",async()=>{
    const fleet={instances:{}} as FleetConfig;
    const save=vi.fn().mockImplementationOnce(()=>{throw Error("disk");});
    const dispatch={check:vi.fn(async()=>true),canCheck:()=>true,
      start:vi.fn(async()=>({state:"unknown"}))};
    const linux={dispatch,list:()=>[{id:machineId,status:"approved",generation:3,online:true}]} as unknown as LinuxPairings;
    let enabled=true;
    const {dashboard,chat}=fleetLinuxLocation(linux,{changes:{} as AgentRuntimeChanges,
      fleet:()=>fleet,current:()=>enabled,vacant:()=>true,save,changed:vi.fn(),history:new WebChatHistory(),emit:vi.fn()});
    const create=async()=>{
      const ticket=await dashboard.run("check",{name:"atlas",revision:null,backend:"codex",machineId,generation:3,
        account:"work",permission:"read-only",workspace:{kind:"private"}},"owner",()=>true);
      await dashboard.run("save",{...ticket as object,confirmed:true},"owner",()=>true);
    };
    await expect(create()).rejects.toThrow("disk");
    expect(fleet.instances).toEqual({});
    await create();
    expect(dispatch.check).toHaveBeenCalledTimes(4);
    const config=fleet.instances.atlas;
    expect(config).toMatchObject({...target,native_agent_id:expect.any(String)});
    const requestId=randomUUID();
    const deliver=()=>chat.deliver("atlas",config,{type:"fleet_inbound",content:"test",targetSession:"atlas",
      requestId,meta:{source:"web",message_id:"linux:"+requestId+":user"}},()=>true,()=>true);
    expect(deliver()).toBe(true);
    enabled=false;
    expect(deliver()).toBe(false);
    expect(dispatch.start).toHaveBeenCalledTimes(1);
  });
});

// Exercise only the coordinator factory and bridge, with no Fleet constructor,
// dashboard server, process launch, service or real target.
it.each([undefined,"pairing","exec"])("requires both gates and binds dispatch only in exec mode (%s)", mode=>{
  const home = mkdtempSync(join(tmpdir(),"linux-factory-"));
  const fleetConfig = loadFleetConfigSource("instances: {}");
  const host = Object.assign(Object.create(FleetManager.prototype), {
    dataDir:home, configPath:join(home,"fleet.yaml"), fleetConfig, readPendingOwnerNotices:()=>[],
    webChatHistory:new WebChatHistory(), agentRuntimeChanges:()=>({}),
  }) as FleetManager;
  vi.stubEnv("AGEND_PAIRED_LINUX",mode);
  vi.stubEnv("AGEND_REMOTE_RUNTIME","0");
  expect(()=>host.runtimeCoordinator()).toThrow();
  vi.stubEnv("AGEND_REMOTE_RUNTIME","1");
  const hub=host.runtimeCoordinator();
  try {
    expect(!!hub.linux).toBe(!!mode);
    expect(!!host.linuxDashboard).toBe(mode==="exec");
    expect(!!hub.linux?.dispatch).toBe(mode==="exec");
    if (mode !== "exec") return;
    const dispatch=hub.linux!.dispatch!;
    const frames: Record<string,any>[]=[];
    const session=dispatch.attach(machineId,{generation:2,readiness:true,current:()=>true,
      send:json=>frames.push(JSON.parse(json)),
      inventory:()=>({accounts:[{backend:"codex",name:"work",writable:false,status:"ready"}],roots:[]})});
    session.receive({v:1,machineId,generation:2,type:"turn.ready"});
    vi.spyOn(hub.linux!,"list").mockReturnValue([{id:machineId,status:"approved",generation:2,
      name:"fixture",online:true,platform:"linux",environment:"native"}]);
    const config=loadFleetConfigSource(JSON.stringify(source(target))).instances.atlas;
    fleetConfig.instances.atlas=config;
    const requestId=randomUUID();
    const chat=(host as unknown as {fleetLinuxChat:import("../src/fleet-linux-chat.js").FleetLinuxChat}).fleetLinuxChat;
    const deliver=()=>chat.deliver("atlas",config,{type:"fleet_inbound",content:"fixture",targetSession:"atlas",
      requestId,meta:{source:"web",message_id:"linux:"+requestId+":user"}},()=>true,()=>true);
    expect(deliver()).toBe(true);
    expect(frames.map(f=>f.type)).toEqual(["turn.sync","turn.start"]);
    expect(frames[1].input).not.toHaveProperty("model");
    expect(frames[1].input.selection).toMatchObject({name:"work",permission:"read-only",agentId:target.native_agent_id});
    session.detach();
    expect(dispatch.busy(target.native_agent_id)).toBe(true);
    vi.stubEnv("AGEND_REMOTE_RUNTIME","0");
    expect(deliver()).toBe(false);
    expect(host.linuxDashboard).toBeUndefined();
  } finally {
    hub.close();
    rmSync(home,{recursive:true,force:true});
  }
});
