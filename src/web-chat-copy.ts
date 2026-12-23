/**
 * M-5444 PR 2: the key of the chat copy a browser may keep (docs/design/local-chat-copy-m5444.md), and who has turned the copy off in this browser.
 *
 * - **The key** is HMAC(secret, session id): the server can make it again for every page of the same sign-in and stores nothing per sign-in. The page
 *   gets it with the page itself; a sign-in that has ended gets none, so its copy can't be read any more, wherever it still lies.
 * - **The secret** is random and its own, never derived from `web.token`: people and tools handle that one, and a leaked token would still open old
 *   copies. It belongs to one token epoch: `agend web-token rotate` (from any process) makes the next page's key a new one. So does `renew()`.
 *   A plain hash of the session id would not do either: an expired cookie can still lie in the browser's files, beside the copy.
 * - **The choice**: the copy is on until the person turns it off. That is a cookie of this browser, where the copy itself would be: one tag for each account
 *   that turned it off here. So the next person does not inherit it, nobody else's sign-in ends it, and there is no list on the server that could be
 *   unreadable, full, restored from before, or tied to a sign-in's records. It goes only when the person turns the copy on, or the browser's cookies go.
 *   It is per browser and address, as the copy is. Cookies don't know ports: two Fleets on one host name share it, so on in one is on in the other.
 *
 * `web-chat-copy.json` {version: 1, secret, tokenEpoch}, mode 0600. No secret, a damaged one or a file that can't be read is always safe: another key, so
 * older copies are unreadable and the page starts a new one. While a new secret can't be saved there is no key at all.
 */
import { createHash, createHmac, randomBytes } from "node:crypto";
import { closeSync, fsyncSync, openSync, readFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFileSync } from "./atomic-write.js";

export const CHAT_COPY_FILE = "web-chat-copy.json";
const HEX64 = /^[0-9a-f]{64}$/;

// ── The choice ──
/** Not named after `web.token` as the sign-in cookies are: the choice outlives a rotated token. It proves nothing and lets nobody in. */
export const CHAT_COPY_OFF_COOKIE = "agend_chat_copy_off", CHAT_COPY_OFF_COOKIE_SECURE = "__Host-agend_chat_copy_off";
/** The longest a browser keeps a cookie; begun anew with every page the person opens while it is off. */
const OFF_MAX_AGE_S = 400 * 24 * 60 * 60;
/** Accounts in one browser. */
export const CHAT_COPY_OFF_MAX = 32;
const TAGS = /^[0-9a-f]{16}(?:\.[0-9a-f]{16})*$/;
type Account = { readonly adapterId: string; readonly userId: string } | undefined;
/** Whose choice: the account, or the one operator every sign-in without an account is. */
const tagOf = (o: Account): string => createHash("sha256").update(`agend-chat-copy-off-v1\0${o ? `${o.adapterId}\0${o.userId}` : ""}`).digest("hex").slice(0, 16);

function offTags(cookieHeader: string | undefined, publicLink: boolean): { tags: Set<string>; unclear: boolean; names: string[] } {
  const tags = new Set<string>(), names: string[] = []; let unclear = false;
  for (const part of (cookieHeader ?? "").split(";")) {
    const eq = part.indexOf("="), name = part.slice(0, Math.max(0, eq)).trim(), value = part.slice(eq + 1).trim();
    // Over the public link only the `__Host-` one counts, as for the device cookie.
    if ((name !== CHAT_COPY_OFF_COOKIE_SECURE && (publicLink || name !== CHAT_COPY_OFF_COOKIE)) || !value) continue;
    names.push(name);
    if (TAGS.test(value)) for (const tag of value.split(".")) tags.add(tag); else unclear = true;
  }
  return { tags, unclear, names };
}
/** Whether this account turned the copy off in this browser. A cookie that isn't one of ours counts as off. */
export function chatCopyOff(cookieHeader: string | undefined, publicLink: boolean, account: Account): boolean {
  const { tags, unclear } = offTags(cookieHeader, publicLink); return unclear || tags.has(tagOf(account));
}
/** The cookies that say so from now on (or no longer), everybody else's choice as it was. Null: no room, and nothing changes. */
export function chatCopyOffCookies(cookieHeader: string | undefined, at: { publicLink: boolean; secure: boolean }, account: Account, off: boolean): string[] | null {
  const { tags, names } = offTags(cookieHeader, at.publicLink), tag = tagOf(account);
  if (off) tags.add(tag); else tags.delete(tag);
  if (tags.size > CHAT_COPY_OFF_MAX) return null;
  const secure = at.secure || at.publicLink, value = [...tags].join(".");
  // Also where the browser has it from before under the other name (the same address without https).
  return [...new Set([secure ? CHAT_COPY_OFF_COOKIE_SECURE : CHAT_COPY_OFF_COOKIE, ...(secure ? names : names.filter((n) => n === CHAT_COPY_OFF_COOKIE))])]
    .map((name) => [`${name}=${value}`, "Path=/", "HttpOnly", "SameSite=Strict", `Max-Age=${value ? OFF_MAX_AGE_S : 0}`, ...(secure ? ["Secure"] : [])].join("; "));
}

// ── The key ──
export interface ChatCopyKey {
  /** 32 bytes, base64: the page imports it as a key that can't be read out again. */
  readonly key: string;
  /** Names this sign-in inside the copy, so that a tab of an earlier one neither writes nor deletes in it. Not a secret. */
  readonly mark: string;
}

export class ChatCopyKeys {
  private readonly path: string | null;
  private readonly warn: (message: string) => void;
  private readonly write: typeof atomicWriteFileSync;
  private secret: string | null = null;
  private epoch: string | null = null;
  /** The file may still hold a secret that must not count any more, or one that was never read: a renewal has to write, whatever is known here. */
  private pending = false;
  private warned = false;

  constructor(opts: { dataDir?: string; onWarn?: (message: string) => void; write?: typeof atomicWriteFileSync; read?: (path: string) => string } = {}) {
    this.path = opts.dataDir ? join(opts.dataDir, CHAT_COPY_FILE) : null;
    this.warn = opts.onWarn ?? (() => {}); this.write = opts.write ?? atomicWriteFileSync;
    if (!this.path) return;
    try {
      const f = JSON.parse((opts.read ?? ((path) => readFileSync(path, "utf8")))(this.path)) as Record<string, unknown> | null;
      if (f?.version === 1 && typeof f.secret === "string" && HEX64.test(f.secret) && typeof f.tokenEpoch === "string" && HEX64.test(f.tokenEpoch)) { this.secret = f.secret; this.epoch = f.tokenEpoch; }
    } catch (err) { this.pending = (err as NodeJS.ErrnoException).code !== "ENOENT"; }
  }

  /** The key of the sign-in whose cookie value is `sessionId`, already admitted under `tokenEpoch`; null while a new secret can't be saved (no copy then). */
  keyFor(sessionId: string, tokenEpoch: string): ChatCopyKey | null {
    if ((!this.secret || this.epoch !== tokenEpoch) && !this.save(randomBytes(32).toString("hex"), tokenEpoch)) return null;
    const mac = (label: string) => createHmac("sha256", Buffer.from(this.secret!, "hex")).update(`${label}\0${sessionId}`).digest();
    return { key: mac("agend-chat-copy-key-v1").toString("base64"), mark: mac("agend-chat-copy-mark-v1").subarray(0, 8).toString("hex") };
  }

  /**
   * Every copy made so far becomes unreadable (the copy turned off for everyone, or every browser signed out): at once here, and for a restart. Where the file
   * can't be replaced (a full disk), the secret in it is overwritten in place, which needs no room. Neither: `renewPending`, tried again at every chance.
   */
  renew(): boolean {
    if (!this.secret && !this.pending) return true;
    this.secret = null; this.epoch = null;
    if (!this.save(null, null)) this.pending = !this.strike();
    return !this.pending;
  }
  get renewPending(): boolean { return this.pending; }

  /** Writes the secret, and only then makes it what counts here. */
  private save(secret: string | null, epoch: string | null): boolean {
    if (this.path) {
      try { this.write(this.path, JSON.stringify({ version: 1, ...(secret ? { secret, tokenEpoch: epoch } : {}) }), { mode: 0o600 }); }
      catch (err) {
        if (!this.warned) this.warn(`The chat copy's key file could not be saved (${(err as Error).message}); browsers keep no new chat copy until it can be`);
        this.warned = true; return false;
      }
    }
    this.secret = secret; this.epoch = epoch; this.pending = false; this.warned = false;
    return true;
  }
  /** Makes the secret in the file unusable where it stands. Whether no usable one is left there. */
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
