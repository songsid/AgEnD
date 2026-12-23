/**
 * M-5444 PR 2: the key of the chat copy a browser may keep (docs/design/local-chat-copy-m5444.md), and who has turned the copy off.
 *
 * - **The key** is HMAC(secret, session id): the server can make it again for every page of the same sign-in and stores nothing per sign-in. The page
 *   gets it with the page itself; a sign-in that has ended gets none, so its copy can't be read any more, wherever it still lies.
 * - **The secret** is random and its own, never derived from `web.token`: people and tools handle that one, and a leaked token would still open old
 *   copies. It belongs to one token epoch: `agend web-token rotate` (from any process) makes the next page's key a new one. So does `renew()`.
 *   A plain hash of the session id would not do either: an expired cookie can still lie in the browser's files, beside the copy.
 * - **The choice**: the copy is on until the person turns it off. That is kept here, by account and device, never on the device: the next person on the
 *   same browser would inherit it. A sign-in that names no account or no known device has it for that sign-in only.
 *
 * `web-chat-copy.json` {version: 1, secret, tokenEpoch, off: [{who, at, until?}]}, mode 0600; `who` is a hash and names nobody. No secret, a damaged one
 * or a file that can't be written is always safe: another key, so older copies are unreadable and the page starts a new one.
 */
import { createHash, createHmac, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFileSync } from "./atomic-write.js";

export const CHAT_COPY_FILE = "web-chat-copy.json";
/** People and devices that turned it off; past this the choices of single sign-ins go first (they end by themselves), then the ones longest ago. */
export const CHAT_COPY_OFF_MAX = 500;
const HEX64 = /^[0-9a-f]{64}$/;
const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");

export interface ChatCopyKey {
  /** 32 bytes, base64: the page imports it as a key that can't be read out again. */
  readonly key: string;
  /** Names this sign-in inside the copy, so that a tab of an earlier one neither writes nor deletes in it. Not a secret. */
  readonly mark: string;
}
/** Whose choice it is: an account on a device it signed in on before, else this sign-in. `until`: when it can be forgotten. */
export interface ChatCopyWho { readonly who: string; readonly until?: number }
interface Off { who: string; at: number; until?: number }

export function chatCopyWho(session: { idHash: string; absoluteExpiry: number; owner?: { adapterId: string; userId: string } },
  device: { idHash: string; tier?: string; owner: { adapterId: string; userId: string } } | null | undefined): ChatCopyWho {
  const o = session.owner;
  // The device must be this very account's: one remembered for somebody else on the same browser says nothing about this person.
  if (o && device && device.tier !== "guest" && device.owner.adapterId === o.adapterId && device.owner.userId === o.userId) {
    return { who: sha256(`agend-chat-copy-person-v1\0${o.adapterId}\0${o.userId}\0${device.idHash}`) };
  }
  return { who: sha256(`agend-chat-copy-signin-v1\0${session.idHash}`), until: session.absoluteExpiry };
}

export class ChatCopyKeys {
  private readonly path: string | null;
  private readonly now: () => number;
  private readonly warn: (message: string) => void;
  private secret: string | null = null;
  private epoch: string | null = null;
  private off: Off[] = [];

  constructor(opts: { dataDir?: string; now?: () => number; onWarn?: (message: string) => void } = {}) {
    this.path = opts.dataDir ? join(opts.dataDir, CHAT_COPY_FILE) : null;
    this.now = opts.now ?? Date.now; this.warn = opts.onWarn ?? (() => {});
    this.load();
  }

  /** The key of the sign-in whose cookie value is `sessionId`, already admitted under `tokenEpoch`. */
  keyFor(sessionId: string, tokenEpoch: string): ChatCopyKey {
    if (!this.secret || this.epoch !== tokenEpoch) { this.secret = randomBytes(32).toString("hex"); this.epoch = tokenEpoch; this.save(); }
    const mac = (label: string) => createHmac("sha256", Buffer.from(this.secret!, "hex")).update(`${label}\0${sessionId}`).digest();
    return { key: mac("agend-chat-copy-key-v1").toString("base64"), mark: mac("agend-chat-copy-mark-v1").subarray(0, 8).toString("hex") };
  }

  /** Every copy made so far becomes unreadable (the copy turned off for everyone, or every browser signed out). */
  renew(): void { if (this.secret) { this.secret = null; this.epoch = null; this.save(); } }

  isOff(w: ChatCopyWho): boolean { return this.live().some((o) => o.who === w.who); }
  /** Whether a restart will still know it. */
  setOff(w: ChatCopyWho, off: boolean): boolean {
    const rest = this.live().filter((o) => o.who !== w.who);
    this.off = off ? bounded([...rest, { who: w.who, at: this.now(), ...(w.until === undefined ? {} : { until: w.until }) }]) : rest;
    return this.save();
  }
  private live(): Off[] { const now = this.now(); return this.off.filter((o) => o.until === undefined || o.until > now); }

  private load(): void {
    if (!this.path) return;
    let raw: unknown;
    try { raw = JSON.parse(readFileSync(this.path, "utf8")); } catch { return; }
    const f = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
    if (f.version !== 1) return;
    if (typeof f.secret === "string" && HEX64.test(f.secret) && typeof f.tokenEpoch === "string" && HEX64.test(f.tokenEpoch)) { this.secret = f.secret; this.epoch = f.tokenEpoch; }
    this.off = chatCopyOffList(f.off);
  }
  private save(): boolean {
    if (!this.path) return true;
    try {
      atomicWriteFileSync(this.path, JSON.stringify({ version: 1, ...(this.secret ? { secret: this.secret, tokenEpoch: this.epoch } : {}), off: this.live() }), { mode: 0o600 });
      return true;
    } catch (err) { this.warn(`The chat copy's key file could not be saved (${(err as Error).message}); copies kept in browsers start again after a restart`); return false; }
  }
}

/** At most CHAT_COPY_OFF_MAX, oldest first: a lasting choice is never pushed out by one that ends with a sign-in. */
function bounded(list: Off[]): Off[] {
  const over = list.length - CHAT_COPY_OFF_MAX;
  if (over <= 0) return list;
  const out = new Set([...list.filter((o) => o.until !== undefined), ...list.filter((o) => o.until === undefined)].slice(0, over));
  return list.filter((o) => !out.has(o));
}
/** The well-formed entries of a file's `off` list. */
export function chatCopyOffList(v: unknown): Off[] {
  return bounded((Array.isArray(v) ? v : []).filter((o): o is Off => !!o && typeof o === "object" && HEX64.test(String((o as Off).who)) && Number.isFinite((o as Off).at)
    && ((o as Off).until === undefined || Number.isFinite((o as Off).until))).map((o) => ({ who: o.who, at: o.at, ...(o.until === undefined ? {} : { until: o.until }) })));
}

/**
 * After a restore, and in an exported archive (`current` null): the saved secret never comes back (it could open copies made before a later renewal), and nobody who had turned the copy off
 * finds it on again: both lists count. What `home` should hold, or null for no file.
 */
export function chatCopyAfterRestore(restored: string | null, current: string | null): string | null {
  const list = (text: string | null): Off[] => { try { return chatCopyOffList((JSON.parse(text ?? "") as { off?: unknown }).off); } catch { return []; } };
  const byWho = new Map([...list(restored), ...list(current)].map((o) => [o.who, o]));
  return byWho.size ? JSON.stringify({ version: 1, off: [...byWho.values()] }) : null;
}
