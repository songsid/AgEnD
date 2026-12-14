import { z } from "zod";
import { secretTarget, type SecretTarget } from "./secret-transfer.js";

export const secretSnapshot = z.strictObject({
  serial: z.number().int().positive(),
  grants: z.array(secretTarget).max(256),
});

export type SecretSnapshot = z.infer<typeof secretSnapshot>;
export interface SecretPolicy {
  generation: string;
  version: number;
  mode: "off" | "direct" | "rooms";
  directProof: boolean;
  roomProof: boolean;
}

function key(t: SecretTarget): string {
  return JSON.stringify([t.issuer, t.realm, t.person, t.fleet, t.agent, t.source, t.conversation, t.exposure, t.ask ?? null]);
}

/** One per authenticated connection. Each message replaces the complete set of
 * active grants. A gap retires this handshake, even if a late snapshot arrives. */
export class SecretAuthority {
  #serial = 0;
  #grants = new Map<string, SecretTarget>();
  #closed = false;
  constructor(private readonly fleet: string, private readonly policy: (agent: string) => SecretPolicy | undefined,
    private readonly invalidate: () => void) {}

  close(): void {
    this.#closed = true;
    this.#grants.clear();
    this.invalidate();
  }

  sync(input: unknown): boolean {
    const parsed = secretSnapshot.safeParse(input);
    if (this.#closed) return false;
    if (!parsed.success || parsed.data.serial !== this.#serial + 1) {
      this.close();
      return false;
    }
    const next = new Map<string, SecretTarget>();
    for (const grant of parsed.data.grants) {
      const id = key(grant);
      if (grant.fleet !== this.fleet || next.has(id) || grant.authorization !== parsed.data.serial) {
        this.close();
        return false;
      }
      next.set(id, grant);
    }
    this.#serial = parsed.data.serial;
    this.#grants = next;
    // End even unaffected leases. A new request must carry the new serial.
    this.invalidate();
    return true;
  }

  current(t: SecretTarget): boolean {
    if (this.#closed || t.authorization !== this.#serial) return false;
    const grant = this.#grants.get(key(t));
    if (!grant || grant.membership !== t.membership || grant.generation !== t.generation || grant.setting !== t.setting) return false;
    const p = this.policy(t.agent);
    if (!p || p.generation !== t.generation || p.version !== t.setting || p.directProof !== true) return false;
    return t.source === "room" ? p.mode === "rooms" && p.roomProof === true : p.mode === "direct" || p.mode === "rooms";
  }
}
