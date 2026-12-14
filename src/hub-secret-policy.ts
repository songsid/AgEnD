import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { readSecretBytes, writeSecretBytes } from "./agent-secret-files.js";
import { AgentSecretError } from "./agent-secrets.js";
import type { AgentSecretStore } from "./agent-secret-store.js";

const schema = z.strictObject({
  generation: z.uuid(), version: z.number().int().positive(), mode: z.enum(["off", "direct", "rooms"]),
});
export type HubReception = z.infer<typeof schema>;
export interface SecretProofs { directProof: boolean; roomProof: boolean }
const file = ".hub-reception.json";

function read(directory: string): HubReception | null {
  const data = readSecretBytes(join(directory, file), 256);
  return data ? schema.parse(JSON.parse(data.toString())) : null;
}

/** Only verified Fleet management may submit a change. Never accept capabilities
 * or generation creation from a web request, template, or agent config. */
export function hubReception(store: AgentSecretStore, proofs: () => SecretProofs) {
  return {
    current() {
      return store.ownerSettings(false, directory => read(directory));
    },
    reset() {
      return store.ownerSettings(true, directory => {
        const next: HubReception = { generation: randomUUID(), version: 1, mode: "off" };
        writeSecretBytes(join(directory, file), Buffer.from(JSON.stringify(next)), true);
        return next;
      });
    },
    update(expected: unknown, check: () => boolean) {
      const change = schema.safeParse(expected);
      if (!change.success) throw new AgentSecretError("refused");
      return store.ownerSettings(true, directory => {
        const prior = read(directory);
        const { mode, generation, version } = change.data;
        const proof = proofs();
        if (!prior || prior.version !== version || prior.generation !== generation ||
            (mode !== "off" && proof.directProof !== true) || (mode === "rooms" && proof.roomProof !== true) ||
            !check()) throw new AgentSecretError("refused");
        const next = schema.parse({ generation, mode, version: version + 1 });
        writeSecretBytes(join(directory, file), Buffer.from(JSON.stringify(next)), true);
        return next;
      });
    },
  };
}
