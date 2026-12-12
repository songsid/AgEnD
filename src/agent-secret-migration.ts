import { createHash } from "node:crypto";
import { z } from "zod";
import { lstatSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { AgentSecretStore } from "./agent-secret-store.js";
import { AgentSecretError, SECRETS_DIR, validSecretName, validSecretValue } from "./agent-secrets.js";
import { checkedSecretPath, readSecretBytes, secretDirectory, syncSecretDirectory, writeSecretBytes } from "./agent-secret-files.js";
import { localSecretWorkspaces, type AgentSecretEntries } from "./agent-secret-target.js";

const README = "AgEnD moved these secrets out of the workspace. Use `agend secret list` and `agend secret exec` in the agent's session. Older AgEnD versions require the secrets to be entered again.\n";

const RECEIPT_LIMIT = 1024 * 1024;
const DONE = Buffer.from("complete-v1\n");
const pending = z.strictObject({
  v: z.literal(1), recipients: z.string(),
  files: z.array(z.strictObject({ name: z.string().refine(validSecretName), identity: z.string() })),
});
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
function identity(path: string): string | null {
  const st = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  return st ? [st.dev, st.ino, st.size, st.ctimeNs].join(":") : null;
}

// Only Fleet startup (after update commit) writes receipts. Persist the original
// file set before the first copy, so retries cannot pick up later workspace files.
function originals(receipt: string, legacy: string, recipients: string) {
  const saved = readSecretBytes(receipt, RECEIPT_LIMIT);
  if (saved?.equals(DONE)) return [];
  const exists = secretDirectory(legacy, false);
  if (saved) {
    const batch = pending.parse(JSON.parse(saved.toString("utf8")));
    if (!exists || batch.recipients !== recipients) throw new AgentSecretError("folder");
    return batch.files;
  }
  const files = [];
  // Older releases wrote this exact notice only after a successful move.
  if (exists && readSecretBytes(join(legacy, ".README"), 4096)?.toString("utf8") !== README) {
    for (const name of readdirSync(legacy).filter(validSecretName)) {
      const stamp = identity(join(legacy, name));
      if (stamp) files.push({ name, identity: stamp });
    }
  }
  const bytes = files.length ? Buffer.from(JSON.stringify({ v: 1, recipients, files })) : DONE;
  if (bytes.length > RECEIPT_LIMIT) throw new AgentSecretError("folder");
  writeSecretBytes(receipt, bytes, true);
  return files;
}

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
      const receipts = join(home, "secret-migrations");
      secretDirectory(receipts, true);
      const receipt = join(receipts, digest(root));
      const recipients = digest(JSON.stringify([...agents].sort().map(name => [name, instances[name]?.agent_nonce])));
      const entries = originals(receipt, legacy, recipients);
      if (!entries.length) continue;
      for (const { name, identity: expected } of entries) {
        const path = join(legacy, name);
        try {
          const current = identity(path);
          if (current === null) continue; // Already unlinked after all copies were verified.
          if (current !== expected) throw new AgentSecretError("folder");
          const st = checkedSecretPath(path, "file");
          const data = readSecretBytes(path, 16 * 1024);
          if (!st || !data) throw new AgentSecretError("folder");
          try {
            const value = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
            if (identity(path) !== expected || !validSecretValue(value)) throw new AgentSecretError("invalid_value");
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
      if (!failed) {
        writeSecretBytes(join(legacy, ".README"), Buffer.from(README), true);
        writeSecretBytes(receipt, DONE, true);
      }
    } catch { failed = true; }
    if (failed) retained.push(agents);
    if (migrated && agents.length > 1) shared.push(agents);
  }
  return { moved, retained, shared };
}
