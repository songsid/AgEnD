import { createHash } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { readSecretBytes, secretDirectory, writeSecretBytes } from "./agent-secret-files.js";
import { AgentSecretError } from "./agent-secrets.js";

// These ids come from authenticated link state, never from a submitted form or display name.
const id = z.string().min(1).max(512).refine(s => s !== "." && s !== ".." && !/[\x00-\x1f\x7f]/.test(s) && Buffer.from(s).toString() === s);
const identity = z.strictObject({
  issuer: id, realm: id, person: id, generation: z.uuid(), membership: z.number().int().positive(),
});
export type HubSecretIdentity = z.infer<typeof identity>;

function framed(parts: string[]): Buffer {
  return Buffer.concat(parts.map(part => {
    const bytes = Buffer.from(part);
    const size = Buffer.alloc(4);
    size.writeUInt32BE(bytes.length);
    return Buffer.concat([size, bytes]);
  }));
}

/** The compact path locates the record. Only the full authenticated identity can open it. */
export class HubSecretPartition {
  readonly identity: Readonly<HubSecretIdentity>;
  readonly segment: string;
  readonly reference: string;
  readonly display: string;
  constructor(input: HubSecretIdentity, readonly assertCurrent: () => void, display = "") {
    const parsed = identity.safeParse(input);
    if (!parsed.success) throw new AgentSecretError("refused");
    this.display = [...display.replace(/[^\p{L}\p{M}\p{N} .-]/gu, " ").replace(/ +/g, " ").trim()].slice(0, 48).join("");
    this.identity = Object.freeze(parsed.data);
    const { issuer, realm, person, generation } = this.identity;
    this.segment = createHash("sha256").update(framed([issuer, realm, person, generation])).digest("hex").slice(0, 32);
    this.reference = "hub/" + [realm, person].map(encodeURIComponent).join("/");
    Object.freeze(this);
  }

  aad(agent: string, name: string, membership: number): Buffer {
    const { issuer, realm, person, generation } = this.identity;
    return framed(["agend.hub-secret.v1", agent, generation, issuer, realm, person, String(membership), name]);
  }

  open(agentDir: string, create: boolean): boolean {
    this.assertCurrent();
    const hub = join(agentDir, "hub");
    if (!secretDirectory(agentDir, create) || !secretDirectory(hub, create)) return false;
    const ignore = join(hub, ".gitignore");
    if (create && !readSecretBytes(ignore, 8)) writeSecretBytes(ignore, Buffer.from("*\n"), false);
    if (readSecretBytes(ignore, 8)?.toString() !== "*\n") throw new AgentSecretError("folder");
    const dir = join(hub, this.segment);
    if (!secretDirectory(dir, create)) return false;
    const { issuer, realm, person, generation } = this.identity;
    const expected = { issuer, realm, person, generation };
    const path = join(dir, ".sender.json");
    // M-4540 (Neon audit #3): a create that died before `.sender.json` is finished by the next write (it names only this
    // identity, which the folder's name is derived from); a read finds no sender there yet.
    if (create && !readSecretBytes(path, 16384)) {
      try { writeSecretBytes(path, Buffer.from(JSON.stringify({ ...expected, display: this.display })), false); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    }
    const bytes = readSecretBytes(path, 16384);
    if (!bytes) { if (!create) return false; throw new AgentSecretError("folder"); }
    const stored = JSON.parse(bytes.toString());
    if (Object.entries(expected).some(([key, value]) => stored?.[key] !== value)) throw new AgentSecretError("folder");
    return true;
  }
}
