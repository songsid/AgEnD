import { readdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { AgentSecretError, validSecretName } from "./agent-secrets.js";
import { readSecretBytes, secretDirectory } from "./agent-secret-files.js";
import { agentSecretStore, type AgentSecretEntries } from "./agent-secret-target.js";
import { HubSecretPartition } from "./hub-secret-partition.js";
import { hubSecretManagement, hubSecretNotice } from "./hub-secret-store.js";

const locator = /^[a-f0-9]{32}$/;
const index = z.strictObject({
  issuer: z.string(), realm: z.string(), person: z.string(), generation: z.uuid(), display: z.string().max(96),
});

/** Local verified owner only. Resolve a locator back through the private index.
 * Authenticate the record before projecting it or accepting a deletion. A departed
 * member's generation is not a use grant and no store escapes this closure. */
export function hubSecretCleanup(home: string, instances: AgentSecretEntries, agent: string, current: () => boolean) {
  const owner = agentSecretStore(home, instances, agent);
  const check = () => { if (!current()) throw new AgentSecretError("refused"); };
  function resolve(dir: string, segment: string) {
    if (typeof segment !== "string" || !locator.test(segment)) throw new AgentSecretError("refused");
    const path = join(dir, segment);
    if (!secretDirectory(path, false)) throw new AgentSecretError("folder");
    const bytes = readSecretBytes(join(path, ".sender.json"), 16384);
    if (!bytes) throw new AgentSecretError("folder");
    const { display, ...identity } = index.parse(JSON.parse(bytes.toString()));
    // The management reader uses the membership stored in the authenticated
    // header. No use operation is exposed, even for a currently active sender.
    const scope = new HubSecretPartition({ ...identity, membership: Number.MAX_SAFE_INTEGER }, check, display);
    if (scope.segment !== segment) throw new AgentSecretError("folder");
    return { scope, path, manage: hubSecretManagement(home, instances, agent, scope) };
  }
  return {
    list() {
      check();
      return owner.ownerSettings(false, directory => {
        const root = join(directory, "hub");
        if (!secretDirectory(root, false)) return [];
        const rows = readdirSync(root).filter(segment => locator.test(segment)).flatMap(segment => {
          // An unreadable index or record is never a deletion target. Keep
          // independently authenticated records available for cleanup.
          let sender, files;
          try {
            sender = resolve(root, segment);
            files = readdirSync(sender.path);
          } catch { return []; }
          const { scope, manage } = sender;
          return files.flatMap(file => {
            if (!file.endsWith(".enc")) return [];
            const name = file.slice(0, -4);
            if (!validSecretName(name)) return [];
            let receipt;
            try { receipt = manage.metadata(name); } catch { return []; }
            if (!receipt) return [];
            const { display, reference } = hubSecretNotice(agent, scope, name);
            return [{ segment, name, display, reference, revision: receipt.revision, savedAt: new Date(receipt.savedAt).toISOString() }];
          });
        });
        check();
        return rows;
      }) ?? [];
    },
    remove(segment: string, name: string, revision: string) {
      check();
      const result = owner.ownerSettings(false, directory => {
        const root = join(directory, "hub");
        if (!secretDirectory(root, false)) throw new AgentSecretError("not_found");
        resolve(root, segment).manage.remove(name, revision);
        return true;
      });
      if (!result) throw new AgentSecretError("not_found");
    },
  };
}
