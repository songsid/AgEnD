import { lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute } from "node:path";
import { AgentSecretError } from "./agent-secrets.js";
import { AgentSecretStore } from "./agent-secret-store.js";

interface LocalAgentEntry {
  working_directory?: unknown;
  agent_nonce?: string;
  runtime?: unknown;
  machine_id?: unknown;
}
export type AgentSecretEntries = Readonly<Record<string, LocalAgentEntry | undefined>>;

export function localSecretAgent(instance: LocalAgentEntry | undefined): instance is LocalAgentEntry {
  return !!instance && instance.runtime !== "windows" && !instance.machine_id && process.platform !== "win32";
}

export function localSecretWorkspaces(instances: AgentSecretEntries): Map<string, string> {
  const roots = new Map<string, string>();
  for (const [name, entry] of Object.entries(instances)) {
    if (!localSecretAgent(entry) || typeof entry.working_directory !== "string") continue;
    const absolute = entry.working_directory.replace(/^~(?=$|\/)/u, process.env.HOME ?? homedir());
    if (!isAbsolute(absolute)) continue;
    try {
      const root = realpathSync(absolute);
      if (lstatSync(root).isDirectory()) roots.set(name, root);
    } catch { /* A missing or unreadable working directory has no files to move. */ }
  }
  return roots;
}

export function agentSecretStore(home: string, instances: AgentSecretEntries, name: string): AgentSecretStore {
  if (!Object.hasOwn(instances, name) || !localSecretAgent(instances[name])) throw new AgentSecretError("folder");
  return new AgentSecretStore(home, name, [...localSecretWorkspaces(instances).values()]);
}
