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
 * `web-chat-copy.json` {version: 1, secret, tokenEpoch, off: [{who, at, until?}]}, mode 0600; `who` is a hash and names nobody. No file, no secret or a
 * damaged secret is always safe: another key, so older copies are unreadable and the page starts a new one. A file that is there and can't be read, or isn't
 * what AgEnD writes, is not: it may hold people's choices. Then there is no copy for anyone, and nothing is written over it, until it can be read (`ready`).
 * What a restart would read is what counts: nothing here changes until it is written, and while it can't be written there is no key at all.
 */
import { createHash, createHmac, randomBytes } from "node:crypto";
import { closeSync, fsyncSync, openSync, readFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFileSync } from "./atomic-write.js";
import { deviceLine, ownDevice, type ReturningDevice } from "./web-returning-device.js";

export const CHAT_COPY_FILE = "web-chat-copy.json";
/** Choices kept: far more than can matter at once (8 admin sign-ins, 16 remembered devices). Past it a new one is refused; none is ever pushed out. */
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
  devices: ReadonlyArray<Pick<ReturningDevice, "idHash" | "line" | "tier" | "owner"> | null>): ChatCopyWho {
  const o = session.owner, device = o ? ownDevice(devices, o) : null;
  // By the browser's line, not the device: the next sign-in here replaces the device, and the choice stays.
  if (o && device) return { who: sha256(`agend-chat-copy-person-v1\0${o.adapterId}\0${o.userId}\0${deviceLine(device)}`) };
  return { who: sha256(`agend-chat-copy-signin-v1\0${session.idHash}`), until: session.absoluteExpiry };
}

export class ChatCopyKeys {
  private readonly path: string | null;
  private readonly now: () => number;
  private readonly warn: (message: string) => void;
  private secret: string | null = null;
  private epoch: string | null = null;
  private off: Off[] = [];
  /** A renewal that is not on disk: a restart would read the old secret again. */
  private pending = false;
  private warned = false;
  /** The file is there but could not be read: what it says is unknown, so nothing is decided and nothing is written. */
  private unread = false;
  private readonly write: typeof atomicWriteFileSync;
  private readonly read: (path: string) => string;

  constructor(opts: { dataDir?: string; now?: () => number; onWarn?: (message: string) => void;
    write?: typeof atomicWriteFileSync; read?: (path: string) => string } = {}) {
    this.write = opts.write ?? atomicWriteFileSync; this.read = opts.read ?? ((path) => readFileSync(path, "utf8"));
    this.path = opts.dataDir ? join(opts.dataDir, CHAT_COPY_FILE) : null;
    this.now = opts.now ?? Date.now; this.warn = opts.onWarn ?? (() => {});
    this.load();
  }

  /** Whether people's choices are known; asked again (the file read again) for as long as they are not. Until then a page gets no key and offers no choice. */
  ready(): boolean {
    if (!this.unread) return true;
    this.load();
    if (this.unread) return false;
    if (this.pending) { this.secret = null; this.epoch = null; this.renew(); }            // renewed meanwhile: the secret just read is the old one
    return true;
  }

  /** The key of the sign-in whose cookie value is `sessionId`, already admitted under `tokenEpoch`; null while a new secret can't be saved (no copy then). */
  keyFor(sessionId: string, tokenEpoch: string): ChatCopyKey | null {
    if (!this.ready()) return null;
    if ((!this.secret || this.epoch !== tokenEpoch) && !this.save({ secret: randomBytes(32).toString("hex"), epoch: tokenEpoch, off: this.live() })) return null;
    const mac = (label: string) => createHmac("sha256", Buffer.from(this.secret!, "hex")).update(`${label}\0${sessionId}`).digest();
    return { key: mac("agend-chat-copy-key-v1").toString("base64"), mark: mac("agend-chat-copy-mark-v1").subarray(0, 8).toString("hex") };
  }

  /**
   * Every copy made so far becomes unreadable (the copy turned off for everyone, or every browser signed out): at once here, and for a restart. Where the file
   * can't be replaced (a full disk), the secret in it is overwritten in place, which needs no room. Neither: `renewPending`, tried again at every chance.
   */
  renew(): boolean {
    if (!this.secret && !this.pending && !this.unread) return true;
    this.secret = null; this.epoch = null;
    if (this.unread) { this.strike(); this.pending = true; return false; }                // its secret is unknown: settled once it can be read
    if (!this.save({ secret: null, epoch: null, off: this.live() })) this.pending = !this.strike();
    return !this.pending;
  }
  get renewPending(): boolean { return this.pending; }

  /** Unknown counts as off. */
  isOff(w: ChatCopyWho): boolean { return !this.ready() || this.live().some((o) => o.who === w.who); }
  /** Whether it was saved; if not (no room, no writing, no knowing), nothing has changed, for this person or anyone else. */
  setOff(w: ChatCopyWho, off: boolean): boolean {
    if (!this.ready()) return false;
    const rest = this.live().filter((o) => o.who !== w.who);
    if (off && rest.length >= CHAT_COPY_OFF_MAX) return false;
    const list = off ? [...rest, { who: w.who, at: this.now(), ...(w.until === undefined ? {} : { until: w.until }) }] : rest;
    return this.save({ secret: this.secret, epoch: this.epoch, off: list });
  }
  private live(): Off[] { const now = this.now(); return this.off.filter((o) => o.until === undefined || o.until > now); }

  private load(): void {
    if (!this.path) return;
    let f: Record<string, unknown>;
    try {
      f = JSON.parse(this.read(this.path)) as Record<string, unknown>;
      if (!f || typeof f !== "object" || f.version !== 1 || !Array.isArray(f.off)) throw new Error("it is not what AgEnD writes");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") { this.unread = false; return; }
      if (!this.unread) this.warn(`The chat copy's key file could not be read (${err instanceof SyntaxError ? "it is damaged" : (err as Error).message}); browsers keep no chat copy until it can be. Deleting ${CHAT_COPY_FILE} starts it anew, and the copy is then on again for people who had turned it off`);
      this.unread = true; return;
    }
    this.unread = false;
    if (typeof f.secret === "string" && HEX64.test(f.secret) && typeof f.tokenEpoch === "string" && HEX64.test(f.tokenEpoch)) { this.secret = f.secret; this.epoch = f.tokenEpoch; }
    this.off = chatCopyOffList(f.off);
  }
  /** Writes `next`, and only then makes it what counts here. */
  private save(next: { secret: string | null; epoch: string | null; off: Off[] }): boolean {
    if (this.path) {
      try {
        this.write(this.path, JSON.stringify({ version: 1, ...(next.secret ? { secret: next.secret, tokenEpoch: next.epoch } : {}), off: next.off }), { mode: 0o600 });
      } catch (err) {
        if (!this.warned) this.warn(`The chat copy's key file could not be saved (${(err as Error).message}); browsers keep no new chat copy until it can be`);
        this.warned = true; return false;
      }
    }
    this.secret = next.secret; this.epoch = next.epoch; this.off = next.off; this.pending = false; this.warned = false;
    return true;
  }
  /** Makes the secret in the file unusable where it stands, the rest untouched. Whether no usable one is left there. */
  private strike(): boolean {
    if (!this.path) return true;
    let fd: number | null = null;
    try {
      fd = openSync(this.path, "r+");
      const at = /"secret":"(?=[0-9a-f]{64}")/.exec(readFileSync(fd, "latin1"));
      if (at) { writeSync(fd, Buffer.alloc(64, "x"), 0, 64, at.index + at[0].length); fsyncSync(fd); }
      return true;
    } catch (err) { return (err as NodeJS.ErrnoException).code === "ENOENT"; }
    finally { if (fd !== null) try { closeSync(fd); } catch { /* closed */ } }
  }
}

/** The well-formed entries of a file's `off` list. */
export function chatCopyOffList(v: unknown): Off[] {
  return (Array.isArray(v) ? v : []).filter((o): o is Off => !!o && typeof o === "object" && HEX64.test(String((o as Off).who)) && Number.isFinite((o as Off).at)
    && ((o as Off).until === undefined || Number.isFinite((o as Off).until))).map((o) => ({ who: o.who, at: o.at, ...(o.until === undefined ? {} : { until: o.until }) }));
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
