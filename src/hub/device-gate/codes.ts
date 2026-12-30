/**
 * M-5838 (#6110): one-time codes for registering a browser at an external address. In memory only: a restart drops them.
 *
 * Whether the typed account exists never shows. A request is accepted or refused before anything is looked up, and an
 * account that doesn't exist gets the same pending code, the same five tries and the same end as one that does.
 * Every table a visitor can fill has a fixed size (Fable). Full of waiting codes, the answer is the ordinary "try again later".
 * Full counters forget whoever used them longest ago instead, so a flood can't lock new people out for a day; what one person
 * gets by email stays limited by their own counter.
 */
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import type { PersonKey } from "../types.js";
import { personKeyString } from "../identity.js";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
export const DEVICE_CODE = Object.freeze({ lifeMs: 10 * MIN, tries: 5, pending: 2_000, keys: 20_000,
  perNameNetworkHour: 5, perNameDay: 20, perNetworkHour: 20, perPersonDay: 20 });

/** At most `limit` uses of a key in `windowMs`, for at most `max` keys. A new key takes the place of the one used longest ago. */
export class BoundedUses {
  private readonly uses = new Map<string, number[]>();
  constructor(private readonly limit: number, private readonly windowMs: number, private readonly max: number = DEVICE_CODE.keys, private readonly onFull?: () => void) {}
  get size() { return this.uses.size; }
  private live(key: string, now: number): number[] { return (this.uses.get(key) ?? []).filter(at => now - at < this.windowMs); }
  allows(key: string, now: number): boolean {
    return this.live(key, now).length < this.limit;
  }
  /** Call after `allows` in the same turn. Returns how many uses the key now has. */
  add(key: string, now: number): number {
    const at = [...this.live(key, now), now];
    this.uses.delete(key);
    // Keys are kept in the order of their last use, so the oldest are first.
    for (const [old, used] of this.uses) {
      const ended = now - used[used.length - 1]! >= this.windowMs;
      if (!ended && this.uses.size < this.max) break;
      this.uses.delete(old);
      if (!ended) this.onFull?.();
    }
    this.uses.set(key, at);
    return at.length;
  }
}

interface Pending { origin: string; until: number; tries: number; code: Buffer; login: string; person?: PersonKey; email?: string }
export interface DeviceCodeRequest { readonly origin: string; readonly login: string; readonly network: string; /** This browser's earlier ticket, which the new one replaces. */ readonly previous?: string | null }
export type DeviceCodeAnswer = { readonly ok: true; readonly ticket: string; readonly code: string } | { readonly ok: false };
export type DeviceCodeCheck = { readonly state: "ok"; readonly person: PersonKey; readonly login: string; readonly email?: string } | { readonly state: "wrong" } | { readonly state: "ended" };

const hash = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("base64url");
export const deviceTicketOk = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);

export class DeviceCodes {
  private readonly key = randomBytes(32);
  private readonly pending = new Map<string, Pending>();
  private readonly nameNetwork = new BoundedUses(DEVICE_CODE.perNameNetworkHour, HOUR, DEVICE_CODE.keys, () => this.noteFull());
  private readonly name = new BoundedUses(DEVICE_CODE.perNameDay, DAY, DEVICE_CODE.keys, () => this.noteFull());
  private readonly network = new BoundedUses(DEVICE_CODE.perNetworkHour, HOUR, DEVICE_CODE.keys, () => this.noteFull());
  private readonly person = new BoundedUses(DEVICE_CODE.perPersonDay, DAY);
  private full: number | null = null;
  constructor(private readonly now: () => number = Date.now) {}
  /** When a table was last full, for the administrator; forgotten after a day. */
  get fullAt(): number | null { return this.full !== null && this.now() - this.full < DAY ? this.full : null; }
  noteFull(): void { this.full = this.now(); }
  get size() { return this.pending.size; }

  private seal(ticket: string, code: string) { return createHmac("sha256", this.key).update(`${ticket}\n${code}`).digest(); }

  /** Accept or refuse from the typed text and the network alone. The code goes to nobody until `belongsTo` names one person. */
  request(input: DeviceCodeRequest): DeviceCodeAnswer {
    const now = this.now(), name = input.login.trim().toLowerCase();
    const keys = [[this.nameNetwork, hash(name, input.network)], [this.name, hash(name)], [this.network, hash(input.network)]] as const;
    if (deviceTicketOk(input.previous)) this.pending.delete(hash(input.previous));
    // Entries are in the order they were made and all live equally long: the ended ones are first.
    for (const [id, entry] of this.pending) { if (entry.until > now) break; this.pending.delete(id); }
    if (this.pending.size >= DEVICE_CODE.pending) { this.noteFull(); return { ok: false }; }
    if (!keys.every(([uses, key]) => uses.allows(key, now))) return { ok: false };
    for (const [uses, key] of keys) uses.add(key, now);
    const ticket = randomBytes(32).toString("base64url"), code = String(randomInt(1_000_000)).padStart(6, "0");
    this.pending.set(hash(ticket), { origin: input.origin, until: now + DEVICE_CODE.lifeMs, tries: 0, code: this.seal(ticket, code), login: input.login.trim() });
    return { ok: true, ticket, code };
  }

  /** The account the directory found. False: this person has had today's codes, so nothing may be sent. `last`: this one was the last. */
  belongsTo(ticket: string, person: PersonKey, login: string, email?: string): { ok: boolean; last: boolean } {
    const now = this.now(), key = hash(personKeyString(person)), entry = this.pending.get(hash(ticket));
    if (!entry || entry.until <= now || !this.person.allows(key, now)) return { ok: false, last: false };
    entry.person = person; entry.login = login; entry.email = email;
    return { ok: true, last: this.person.add(key, now) >= DEVICE_CODE.perPersonDay };
  }

  /** Whether this browser has a code to enter at this address. The same for an account that doesn't exist. */
  waits(ticket: unknown, origin: string): boolean {
    const entry = deviceTicketOk(ticket) ? this.pending.get(hash(ticket)) : undefined;
    return !!entry && entry.origin === origin && entry.until > this.now();
  }

  /** One try. A right code works once; the fifth wrong one ends it. An unknown account's code can't be right. */
  check(ticket: unknown, origin: string, code: unknown): DeviceCodeCheck {
    if (!deviceTicketOk(ticket)) return { state: "ended" };
    const id = hash(ticket), entry = this.pending.get(id);
    if (!entry || entry.origin !== origin || entry.until <= this.now()) { if (entry && entry.origin === origin) this.pending.delete(id); return { state: "ended" }; }
    entry.tries++;
    const right = timingSafeEqual(this.seal(ticket, typeof code === "string" ? code.replace(/\s/g, "").slice(0, 16) : ""), entry.code);
    if (right && entry.person) { this.pending.delete(id); return { state: "ok", person: entry.person, login: entry.login, ...(entry.email ? { email: entry.email } : {}) }; }
    if (entry.tries >= DEVICE_CODE.tries) { this.pending.delete(id); return { state: "ended" }; }
    return { state: "wrong" };
  }
}
