import { AgentSecretError, validSecretInstance, validSecretName } from "./agent-secrets.js";
import { AgentSecretStore } from "./agent-secret-store.js";
import { localSecretAgent, localSecretWorkspaces, type AgentSecretEntries } from "./agent-secret-target.js";
import { HubSecretPartition } from "./hub-secret-partition.js";

/** Fleet-side management. The caller supplies a trusted scope with a live policy check.
 * Never give this interface to the model or return a decrypted record over the link. */
export function hubSecretManagement(home: string, instances: AgentSecretEntries, agent: string, scope: HubSecretPartition) {
  if (!(scope instanceof HubSecretPartition) || !Object.hasOwn(instances, agent) || !localSecretAgent(instances[agent])) {
    throw new AgentSecretError("refused");
  }
  const store = new AgentSecretStore(home, agent, [...localSecretWorkspaces(instances).values()], scope);
  return {
    save(name: string, value: string, operation: string, replacement?: { confirmed: true; revision: string }) {
      if (replacement !== undefined && replacement?.confirmed !== true) throw new AgentSecretError("refused");
      store.put(name, value, {
        savedBy: scope.segment, level: "top_secret", source: "hub", operation,
        ...(replacement ? { replace: true, expectedRevision: replacement.revision } : {}),
      });
      return store.hubReceipt(name, operation);
    },
    status(name: string, operation: string) {
      if (!operation) throw new AgentSecretError("refused");
      return store.hubReceipt(name, operation);
    },
    // A rejoined sender can confirm replacement or deletion without opening an old record.
    metadata(name: string) { return store.hubReceipt(name); },
    revision(name: string) { return store.hubReceipt(name)?.revision; },
    remove(name: string, revision: string) { store.delete(name, revision); },
  };
}

export function hubSecretNotice(agent: string, scope: HubSecretPartition, name: string) {
  if (!validSecretInstance(agent) || !validSecretName(name)) throw new AgentSecretError("invalid_name");
  return { agent, sender: encodeURIComponent(scope.identity.person), display: scope.display,
    reference: "agent-secrets/" + agent + "/" + scope.reference + "/" + name, level: "top_secret" as const };
}
