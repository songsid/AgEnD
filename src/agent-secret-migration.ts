import { readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { AgentSecretStore } from "./agent-secret-store.js";
import { AgentSecretError, SECRETS_DIR, validSecretName, validSecretValue } from "./agent-secrets.js";
import { checkedSecretPath, readSecretBytes, secretDirectory, syncSecretDirectory, writeSecretBytes } from "./agent-secret-files.js";
import { localSecretWorkspaces, type AgentSecretEntries } from "./agent-secret-target.js";

const README = "AgEnD moved these secrets out of the workspace. Use `agend secret list` and `agend secret exec` in the agent's session. Older AgEnD versions require the secrets to be entered again.\n";

/** Copy to every agent sharing the workspace before removing the only plaintext copy. */
export function migrateAgentSecrets(home: string, instances: AgentSecretEntries): {
  moved: Map<string, string[]>;
  retained: string[][];
  shared: string[][];
} {
  const roots = localSecretWorkspaces(instances), groups = new Map<string, string[]>();
  for (const [agent, root] of roots) {
    const group = groups.get(root) ?? [];
    group.push(agent);
    groups.set(root, group);
  }
  const moved = new Map<string, string[]>(), retained: string[][] = [], shared: string[][] = [];
  for (const [root, agents] of groups) {
    const legacy = join(root, SECRETS_DIR);
    let failed = false, migrated = false;
    try {
      if (!secretDirectory(legacy, false)) continue;
      const entries = readdirSync(legacy).filter(validSecretName);
      for (const name of entries) {
        const path = join(legacy, name);
        try {
          const st = checkedSecretPath(path, "file");
          const data = readSecretBytes(path, 16 * 1024);
          if (!st || !data) throw new AgentSecretError("folder");
          try {
            const value = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
            if (!validSecretValue(value)) throw new AgentSecretError("invalid_value");
            for (const agent of agents) new AgentSecretStore(home, agent, [...groups.keys()]).migrate(name, value);
            const same = readSecretBytes(path, 16 * 1024);
            try {
              const live = checkedSecretPath(path, "file");
              if (!same?.equals(data) || live?.ino !== st.ino || live.dev !== st.dev) throw new AgentSecretError("folder");
              unlinkSync(path);
              syncSecretDirectory(legacy);
            } finally { same?.fill(0); }
            for (const agent of agents) {
              const names = moved.get(agent) ?? [];
              names.push(name);
              moved.set(agent, names);
            }
            migrated = true;
          } finally { data.fill(0); }
        } catch { failed = true; }
      }
      if (migrated && !failed) writeSecretBytes(join(legacy, ".README"), Buffer.from(README), true);
    } catch { failed = true; }
    if (failed) retained.push(agents);
    if (migrated && agents.length > 1) shared.push(agents);
  }
  return { moved, retained, shared };
}
