import { HubSecretPartition } from "../hub-secret-partition.js";
import { hubSecretManagement } from "../hub-secret-store.js";
import { AgentSecretError } from "../agent-secrets.js";
import type { AgentSecretEntries } from "../agent-secret-target.js";
import { SecretReceiver, type SecretTarget } from "./secret-transfer.js";

/** Never returns the supplied value, a filesystem error, or another sender's metadata. */
export function receiveHubSecret(receiver: SecretReceiver, id: string, input: unknown, home: string,
  instances: AgentSecretEntries, display: (target: SecretTarget) => string) {
  return receiver.receive(id, input, ({ target, name, action }, current) => {
    const { issuer, realm, person, generation, membership } = target;
    const scope = new HubSecretPartition({ issuer, realm, person, generation, membership }, () => {
      if (!current()) throw new AgentSecretError("refused");
    }, display(target));
    const management = hubSecretManagement(home, instances, target.agent, scope);
    switch (action.kind) {
      case "revision": {
        const revision = management.revision(name);
        return revision ? { state: "exists", revision } : { state: "absent" };
      }
      case "status": {
        const row = management.status(name, action.operation);
        return row ? { ...row, state: "stored", level: "top_secret" } : { state: "absent" };
      }
      case "delete":
        management.remove(name, action.revision);
        return { state: "deleted" };
      case "add":
      case "replace": {
        try {
          const row = management.save(name, action.value, id, action.kind === "replace" ? action : undefined);
          return row ? { ...row, state: "stored", level: "top_secret" } : { state: "unknown" };
        } catch (error) {
          if (error instanceof AgentSecretError && error.code === "exists") {
            const revision = management.revision(name);
            if (revision) return { state: "exists", revision };
          }
          return { state: "unknown" };
        }
      }
    }
  });
}
