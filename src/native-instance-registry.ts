/** Runtime identity shared by Fleet, HTTP and the native Windows execution adapter. */
import type { FleetConfig, InstanceConfig } from "./types.js";
import { DEFAULT_INSTANCE_CONFIG } from "./config.js";
import { validWindowsAgentId } from "./windows-cli-worker.js";
import { isNativeProviderId } from "./windows-cli-providers.js";
import { PROFILE_CLI_NAMES, assertCredentialProfileName, isCredentialProfileCli } from "./runtime-credential-profiles.js";
import type { WindowsAgent, WindowsAgents, WindowsAgentPatch } from "./windows-agents.js";

/** M-2239 P1-1: why create_instance (and every path through handleCreate) refuses a Windows agent. */
export const WINDOWS_CREATE_REFUSED = "Windows agents can only be created by an administrator in the web dashboard (Fleet → New agent → Native Windows) or confirmed in General after an agent's create_instance request, not through a template or any other path";
/** M-2239 P1-1: why another agent's MCP call may not reconfigure or replace a Windows agent. */
export const WINDOWS_CONFIG_REFUSED = "A Windows agent's settings are changed by an administrator: in the web dashboard, or confirmed in General after an update_instance_config request (display_name, description and model only)";
/** #2942 / M-4326: a Windows agent's tool_set comes from General's own request or from a person in Settings, never another agent. */
export const WINDOWS_TOOL_SET_REFUSED = "A Windows agent's tool_set is set by General, or by a person in Settings on the host; other agents' requests cannot set it";

export type NativeInstanceConfig = InstanceConfig & { runtime:"windows"; native_agent_id:string; native_sandbox:"read-only"|"workspace-write" };
export function nativeInstanceName(agentId: string): string {
  if (!validWindowsAgentId(agentId)) throw new Error("Invalid Windows agent id");
  return `windows-${agentId.toLowerCase()}`;
}
export function isWindowsInstance(config: Partial<InstanceConfig> | null | undefined): config is InstanceConfig & {runtime:"windows"} {
  return config?.runtime === "windows";
}
export function isNativePaneInstance(config: Partial<InstanceConfig> | null | undefined): config is InstanceConfig & {runtime:"windows";native_adapter:"pane"} {
  return isWindowsInstance(config) && config.native_adapter === "pane";
}
export function isNativeExecInstance(config: Partial<InstanceConfig> | null | undefined): config is InstanceConfig & {runtime:"windows";native_adapter?:"exec"} {
  return isWindowsInstance(config) && config.native_adapter !== "pane";
}
export function nativeAgentId(config: Partial<InstanceConfig> | null | undefined): string | null {
  return isWindowsInstance(config) && validWindowsAgentId(config.native_agent_id) ? config.native_agent_id.toLowerCase() : null;
}
/**
 * The credential profile NAME a Windows agent runs under, from `backend_options[<its own CLI>].credential_profile` (Claude Code's, or — AGEND-124 — Antigravity's); undefined means "the
 * computer's own sign-in". Only a name: the Runtime on that computer owns the folder it stands for. Fail closed: a malformed name, a profile under another CLI than the agent's own, a profile for
 * a CLI that has no named accounts on a computer, or a profile on this PC's own (non-Runtime) Windows CLIs is an error, never ignored.
 */
export function nativeCredentialProfile(config: Partial<InstanceConfig> | null | undefined): string | undefined {
  const options = config?.backend_options;
  if (!options || typeof options !== "object") return undefined;
  const backend = config?.backend;
  const refused = (): Error => new Error(`A Windows agent can choose a credential profile for ${PROFILE_CLI_NAMES()} only, under its own CLI`);
  const other = Object.entries(options).find(([name, row]) => name !== backend && row && typeof row === "object" && (row as Record<string, unknown>).credential_profile !== undefined);
  if (other) throw refused();
  const raw = typeof backend === "string" && Object.hasOwn(options, backend) ? options[backend]?.credential_profile : undefined;
  if (raw === undefined || raw === null || raw === "") return undefined;
  const name = assertCredentialProfileName(raw);
  if (!isCredentialProfileCli(backend)) throw refused();
  if (!config?.machine_id) throw new Error("A credential profile is a sign-in kept on a paired Runtime computer; choose that computer for this agent");
  return name;
}
export function nativeInstanceConfig(agent: Omit<WindowsAgent,"turns"|"instructions"> & {instructions?:string}): NativeInstanceConfig {
  return {
    ...structuredClone(DEFAULT_INSTANCE_CONFIG), runtime:"windows",native_agent_id:agent.id,native_sandbox:agent.sandbox,
    ...(agent.machineId ? {machine_id:agent.machineId} : {}),
    working_directory:agent.cwd,display_name:agent.name,description:agent.description,backend:agent.cli,
    // Explicit empties prevent a Linux fleet's model/prompt from being inherited on config reload.
    model:agent.model || "",systemPrompt:agent.instructions || "",agent_mode:"cli",
  };
}

/** Import legacy native profiles once. Existing Fleet entries remain the source of settings. */
export function registerWindowsProfiles(fleet: FleetConfig, store: WindowsAgents, save: () => void): boolean {
  const before = { ...fleet.instances };
  let changed = false, saved = false;
  const bindings:Array<{id:string;name:string}>=[];
  try {
    const claimed = new Set(Object.values(fleet.instances).map(nativeAgentId).filter((id): id is string => id !== null));
    for (const profile of store.list()) {
      if (claimed.has(profile.id.toLowerCase())) {
        const entry=Object.entries(fleet.instances).find(([,config])=>nativeAgentId(config)===profile.id.toLowerCase());
        if(entry)bindings.push({id:profile.id,name:entry[0]});
        continue;
      }
      if(profile.fleet_instance)continue;
      const name = nativeInstanceName(profile.id);
      if (Object.hasOwn(fleet.instances,name)) throw new Error(`Cannot register Windows agent over existing instance ${name}`);
      fleet.instances[name] = nativeInstanceConfig(store.get(profile.id));
      claimed.add(profile.id.toLowerCase());changed = true;
      bindings.push({id:profile.id,name});
    }
    if (changed) { save(); saved = true; }
    for(const binding of bindings)store.bindInstance(binding.id,binding.name);
    return changed;
  } catch(error) { if(!saved)fleet.instances = before; throw error; }
}

/** Copy common instance settings into provider state before use, keeping session/history untouched. */
function windowsProfilePatch(config: InstanceConfig, store: WindowsAgents): {id:string;current:WindowsAgent;patch:WindowsAgentPatch} {
  const id = nativeAgentId(config);
  if (!id) throw new Error("Instance does not name a Windows runtime agent");
  const current = store.get(id);
  if(config.machine_id!==current.machineId)throw new Error("This conversation belongs to a different runtime machine; create a new agent to move it");
  const patch: WindowsAgentPatch = {};
  const desired: WindowsAgentPatch = {
    name:config.display_name ?? current.name,cwd:config.working_directory,
    description:config.description ?? "",instructions:config.systemPrompt ?? "",
    model:config.model ?? "",sandbox:config.native_sandbox ?? current.sandbox,
  };
  if (config.backend !== undefined) {
    if (!isNativeProviderId(config.backend)) throw new Error("Choose a supported Windows CLI");
    desired.cli = config.backend;
  }
  for (const key of Object.keys(desired) as Array<keyof WindowsAgentPatch>) {
    if ((desired[key] ?? "") !== (current[key] ?? "")) (patch as Record<string,unknown>)[key] = desired[key];
  }
  return {id,current,patch};
}
export function previewWindowsProfile(config: InstanceConfig, store: WindowsAgents): WindowsAgent {
  const {id,current,patch}=windowsProfilePatch(config,store);return Object.keys(patch).length ? store.previewUpdate(id,patch) : current;
}
export function syncWindowsProfile(config: InstanceConfig, store: WindowsAgents, authorized: () => boolean = () => true): WindowsAgent {
  const {id,current,patch}=windowsProfilePatch(config,store);return Object.keys(patch).length ? store.update(id,patch,authorized) : current;
}
