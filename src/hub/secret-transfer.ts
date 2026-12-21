import { randomUUID } from "node:crypto";
import { z } from "zod";
import { validSecretInstance, validSecretName, validSecretValue } from "../agent-secrets.js";

const ttl = 15_000;
/** M-4540: how far a packet's issued time may sit from the Fleet's clock (the Hub lease's own allowance, identity.ts). */
export const CLOCK_SKEW_MS = 2_000;
const id = z.string().min(1).max(512).refine(s => !/[\x00-\x1f\x7f]/.test(s));
const number = z.number().int().positive();
const name = z.string().refine(validSecretName);
export const secretTarget = z.strictObject({
  issuer: id, realm: id, person: id, membership: number, fleet: id, agent: z.string().refine(validSecretInstance), generation: z.uuid(),
  exposure: id, source: z.enum(["direct", "room"]), conversation: id, ask: id.optional(),
  authorization: number, setting: number,
});
export type SecretTarget = z.infer<typeof secretTarget>;
const paste = z.string().refine(value => validSecretValue(value) && Buffer.byteLength(value) <= 16_384);
const action = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("add"), value: paste, level: z.literal("top_secret") }),
  z.strictObject({ kind: z.literal("replace"), value: paste, level: z.literal("top_secret"), confirmed: z.literal(true), revision: z.uuid() }),
  z.strictObject({ kind: z.literal("delete"), revision: z.uuid() }),
  z.strictObject({ kind: z.literal("status"), operation: z.uuid() }),
  z.strictObject({ kind: z.literal("revision") }),
]);
export const secretPacket = z.strictObject({
  link: z.uuid(), issued: number, target: secretTarget, name, action,
});
export type SecretPacket = z.infer<typeof secretPacket>;
export const secretResult = z.union([
  z.strictObject({ state: z.literal("stored"), revision: z.uuid(), level: z.literal("top_secret"), savedAt: z.number().int().nonnegative() }),
  z.strictObject({ state: z.literal("exists"), revision: z.uuid() }),
  z.strictObject({ state: z.enum(["absent", "deleted", "refused", "unknown"]) }),
]);
export type SecretResult = z.infer<typeof secretResult>;

export interface SecretLink {
  readonly generation: string;
  readonly clockOffsetMs: number;
  readonly fleet: string;
  current(): boolean;
  send(requestId: string, packet: SecretPacket): Promise<void>;
}

interface Pending {
  link: SecretLink;
  target: SecretTarget;
  until: number;
  finish(result: SecretResult): void;
}

/** One instance per Hub, shared by all links. Never put a value into a timer,
 * retry, result or audit entry. The transport is the only owner after handoff. */
export class SecretTransfers {
  #pending = new Map<string, Pending>();

  submit(link: SecretLink, target: SecretTarget, name: string, action: SecretPacket["action"],
    authorize: (target: SecretTarget) => boolean,
    bind: (operation: string, target: SecretTarget) => void,
  ): { operation: string; result: Promise<SecretResult> } | undefined {
    const started = Date.now();
    const issued = started + link.clockOffsetMs;
    const parsed = secretPacket.safeParse({ link: link.generation, issued, target, name, action });
    if (!parsed.success || !link.current() || target.fleet !== link.fleet || this.#pending.size >= 32) return;
    const t = Object.freeze(parsed.data.target);
    let count = 0;
    for (const pending of this.#pending.values()) {
      const p = pending.target;
      if (p.issuer !== t.issuer || p.realm !== t.realm || p.person !== t.person) continue;
      if (++count >= 4 || (p.agent === t.agent && p.fleet === t.fleet)) return;
    }
    if (!authorize(t)) return;
    const operation = randomUUID();
    if (action.kind === "add" || action.kind === "replace") bind(operation, t);
    if (!link.current() || !authorize(t) || Date.now() >= started + ttl) return;
    const result = this.wait(operation, link, t, started + ttl);
    try { void link.send(operation, parsed.data).catch(this.failed(operation)); }
    catch { this.failed(operation)(); }
    return { operation, result };
  }

  private failed(id: string) {
    return () => this.#pending.get(id)?.finish({ state: "unknown" });
  }

  private wait(id: string, link: SecretLink, target: SecretTarget, until: number) {
    return new Promise<SecretResult>(resolve => {
      const timer = setTimeout(this.failed(id), Math.max(0, until - Date.now()));
      timer.unref();
      this.#pending.set(id, { link, target, until, finish: result => {
        clearTimeout(timer);
        this.#pending.delete(id);
        resolve(result);
      } });
    });
  }

  acknowledge(link: SecretLink, id: string, result: unknown): void {
    const entry = this.#pending.get(id);
    if (!entry || entry.link !== link) return;
    const parsed = secretResult.safeParse(result);
    entry.finish(parsed.success && link.current() && Date.now() < entry.until ? parsed.data : { state: "unknown" });
  }

  invalidate(link: SecretLink, affected: (target: SecretTarget) => boolean = () => true): void {
    for (const p of this.#pending.values()) if (p.link === link && affected(p.target)) p.finish({ state: "unknown" });
  }
}

/** One instance per authenticated handshake. The Fleet generates this challenge.
 * Source authorization is supplied by the current synchronized link, never the packet. */
export class SecretReceiver {
  readonly generation = randomUUID();
  #seen = new Map<string, number>();
  #closed = false;
  constructor(private readonly fleet: string, private readonly started: number,
    private readonly authorized: (target: SecretTarget) => boolean, private readonly now = () => Date.now()) {}

  close(): void { this.#closed = true; this.#seen.clear(); }

  receive(id: string, input: unknown,
    apply: (packet: SecretPacket, current: () => boolean) => SecretResult,
  ): SecretResult {
    const parsed = secretPacket.safeParse(input);
    const refused = { state: "refused" } as const;
    if (!parsed.success || !z.uuid().safeParse(id).success) return refused;
    const { issued, link, target } = parsed.data;
    const now = this.now();
    for (const [key, until] of this.#seen) if (until <= now) this.#seen.delete(key);
    // M-4540 (Neon audit #5): the link's clock offset is measured once, so on a long-lived link the Hub's stamp drifts —
    // one up to CLOCK_SKEW_MS ahead of this clock is admitted, and its window still ends ttl after the earlier of the two
    // clocks. Never one from before this handshake.
    if (issued < this.started || issued > now + CLOCK_SKEW_MS || target.fleet !== this.fleet || link !== this.generation ||
        this.#seen.size >= 4096 || this.#seen.has(id)) return refused;
    const until = Math.min(issued, now) + ttl;
    const current = () => !this.#closed && this.now() < until && this.authorized(target);
    if (!current()) return refused;
    // Remembered until the packet's own stamp would expire too: a replay is refused for as long as it could be admitted.
    this.#seen.set(id, Math.max(until, issued + ttl));
    try {
      const result = secretResult.safeParse(apply(parsed.data, current));
      if (result.success) return result.data;
    } catch { /* A failed response may follow a committed write. Never serialize an exception. */ }
    return { state: "unknown" };
  }
}
