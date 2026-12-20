/** This switch belongs to the Fleet operator. Stored assignments and requests
 * cannot turn it on. Remote Runtime's ordinary switch is also required. */
import { linuxAdapters, linuxMachineId } from "./linux-runtime-identity.js";
import type { LinuxSelection } from "./linux-runtime-readiness.js";
import type { InstanceConfig } from "./types.js";

export function linuxMode(value = process.env.AGEND_PAIRED_LINUX) {
  return value === "exec" || value === "pairing" ? value : undefined;
}

function label(value: unknown) {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/.test(value);
}

export function linuxAgentName(name:string) {
  return /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(name) && name !== "general" && !(name in Object.prototype);
}

export function linuxSelection(name: string, config: Partial<InstanceConfig>): LinuxSelection | undefined {
  const { runtime, machine_id, native_agent_id, native_sandbox, linux_location } = config;
  const backend = linuxAdapters.find(id => id === config.backend);
  if (runtime !== "linux" || !backend || !linuxMachineId(machine_id) || !linuxMachineId(native_agent_id) ||
      !linuxAgentName(name) ||
      config.general_topic || config.native_general_binding || config.sub_topic || config.cli_adapter ||
      config.native_adapter !== "exec" || (native_sandbox !== "read-only" && native_sandbox !== "workspace-write") ||
      !linux_location || !label(linux_location.account) || Object.keys(linux_location).length !== 2) return;
  const { workspace } = linux_location;
  if (workspace?.kind === "project") {
    if (Object.keys(workspace).length !== 3 || !label(workspace.root) || typeof workspace.relative !== "string" ||
        workspace.relative.length > 1024 || /[\\\x00-\x1f\x7f]/.test(workspace.relative) ||
        workspace.relative && workspace.relative.split("/").some(part => !part || part === "." || part === "..")) return;
  } else if (workspace?.kind !== "private" || Object.keys(workspace).length !== 1) return;
  return { backend, agentId:native_agent_id, name:linux_location.account, permission:native_sandbox,
    workspace: structuredClone(workspace) };
}
