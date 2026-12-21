import { DEFAULT_INSTANCE_CONFIG } from "./config.js";
import { LinuxDashboard } from "./linux-runtime-dashboard.js";
import { linuxSelection, linuxAgentName } from "./linux-runtime-config.js";
import { FleetLinuxChat } from "./fleet-linux-chat.js";
import type { AgentRuntimeChanges } from "./agent-runtime-change.js";
import type { LinuxPairings } from "./linux-runtime-pairing.js";
import type { FleetConfig, InstanceConfig } from "./types.js";
import type { WebChatHistory } from "./web-chat-history.js";

interface Host {
  changes: AgentRuntimeChanges;
  fleet(): FleetConfig | null;
  current(): boolean;
  vacant(name: string): boolean;
  save(): void;
  changed(name: string): void;
  history: WebChatHistory;
  emit(event:string, data:unknown):void;
}

export function fleetLinuxLocation(linux: LinuxPairings, host: Host) {
  const available = (name: string, revision: string | null) => {
    const rows = host.fleet()?.instances;
    if (!rows || !host.current() || !linuxAgentName(name)) return false;
    if (!revision) return !Object.hasOwn(rows,name) && host.vacant(name);
    const row = rows[name];
    return !!row && !row.general_topic && !row.sub_topic && row.runtime !== "linux" &&
      host.changes.describe(name).revision === revision;
  };
  const dashboard = new LinuxDashboard(linux,{
    changes:host.changes, available,
    commit(name,source,target) {
      const rows = host.fleet()?.instances;
      if (!host.current() || !rows || rows[name] !== source || (!source && !available(name,null)))
        throw Error("Invalid paired Linux assignment");
      const { selection } = target;
      const next: InstanceConfig = {
        ...DEFAULT_INSTANCE_CONFIG, ...source, runtime:"linux", backend:target.backend, model:"", working_directory:"",
        machine_id:target.machineId, native_agent_id:selection.agentId, native_adapter:"exec",
        native_sandbox:selection.permission ?? "read-only",
        linux_location:{ account:selection.name, workspace:structuredClone(selection.workspace) },
      };
      delete next.cli_adapter;
      if (!linuxSelection(name,next)) throw Error("Invalid paired Linux assignment");
      rows[name] = next;
      try { host.save(); }
      catch (error) {
        if (source) rows[name] = source;
        else delete rows[name];
        throw error;
      }
      if (!source) host.changed(name);
    },
  });

  // Keep identity across a turn only while the same record and selection remain current.
  function snapshot(name:string, config:InstanceConfig) {
    const selection = linuxSelection(name,config);
    if (selection) return {config, machineId:config.machine_id!, selection};
  }
  const bindings = new WeakMap<InstanceConfig, ReturnType<typeof snapshot>>();
  const chat = new FleetLinuxChat({
    history:host.history, emit:host.emit, stopping:()=>!host.current(),
    binding(name) {
      const config = host.fleet()?.instances[name];
      if (!config || !host.current()) return;
      const next = snapshot(name,config), old = bindings.get(config);
      if (next && old && old.machineId === next.machineId &&
          JSON.stringify(old.selection) === JSON.stringify(next.selection)) return old;
      bindings.set(config,next);
      return next;
    },
  },linux);
  return { dashboard,chat };
}
