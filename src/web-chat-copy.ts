/**
 * M-5444 PR 2: the key of the chat copy a browser may keep (docs/design/local-chat-copy-m5444.md), and who has turned the copy off in this browser.
 *
 * - **The key** is HMAC(secret, session id): the server can make it again for every page of the same sign-in and stores nothing per sign-in. The page
 *   gets it with the page itself; a sign-in that has ended gets none, so its copy can't be read any more, wherever it still lies.
 * - **The secret** is random and its own, never derived from `web.token`: people and tools handle that one, and a leaked token would still open old
 *   copies. It belongs to one token epoch: `agend web-token rotate` (from any process) makes the next page's key a new one. So does `renew()`.
 *   A plain hash of the session id would not do either: an expired cookie can still lie in the browser's files, beside the copy.
 * - **The choice**: the copy is on until the person turns it off. That is a cookie of this browser, where the copy itself would be, and each account that
 *   turned it off here has its own: an answer never carries anybody else's choice, so none can bring an old one back. So the next person does not inherit it, nobody else's sign-in ends it, and there is no list on the server that could be
 *   unreadable, full, restored from before, or tied to a sign-in's records. It goes only when the person turns the copy on, or the browser's cookies go.
 *   It is per browser and address, as the copy is. Cookies don't know ports, so the tag holds the host and port the browser asked for (M-5455): two Fleets
 *   on one host name keep separate choices. A cookie from before that has the account alone in its tag: it still says off at every port of its host, until each
 *   address has its own (its next page sets it) or the person turns the copy on at one of them.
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
/** `<name>_<tag>=<day it was set>`. Not named after `web.token` as the sign-in cookies are: the choice outlives a rotated token. It proves nothing. */
export const CHAT_COPY_OFF_COOKIE = "agend_chat_copy_off", CHAT_COPY_OFF_COOKIE_SECURE = "__Host-agend_chat_copy_off";
const DAY_MS = 24 * 60 * 60 * 1000;
/** The longest a browser keeps a cookie. */
const OFF_MAX_AGE_S = 400 * 24 * 60 * 60;
/** A page sets it anew only when it is this old, so that hardly any page's answer carries it: one that arrives late could undo the person turning it on. */
export const OFF_RENEW_DAYS = 30;
type Account = { readonly adapterId: string; readonly userId: string } | undefined;
/** `host`: the request's Host header, port and all. Without one there is only the tag from before M-5455. */
type At = { publicLink: boolean; secure: boolean; host?: string };
/** Whose choice, and where: the account (or the one operator every sign-in without an account is) and the address. Without an address: the tag from before M-5455. */
const tagOf = (o: Account, host = ""): string => createHash("sha256")
  .update(`agend-chat-copy-off-v${host ? 2 : 1}\0${host ? `${host.toLowerCase()}\0` : ""}${o ? `${o.adapterId}\0${o.userId}` : ""}`).digest("hex").slice(0, 16);

/** This account's cookies with this tag in the request, by name. Over the public link only the `__Host-` one counts, as for the device cookie. */
function tagged(cookieHeader: string | undefined, publicLink: boolean, tag: string): Map<string, string> {
  const names = new Set([`${CHAT_COPY_OFF_COOKIE_SECURE}_${tag}`, ...(publicLink ? [] : [`${CHAT_COPY_OFF_COOKIE}_${tag}`])]), own = new Map<string, string>();
  for (const part of (cookieHeader ?? "").split(";")) {
    const eq = part.indexOf("="), name = part.slice(0, Math.max(0, eq)).trim();
    if (names.has(name)) own.set(name, part.slice(eq + 1).trim());
  }
  return own;
}
/** This account's cookies for this address, and all that count here: also those from before M-5455. */
function ownCookies(cookieHeader: string | undefined, publicLink: boolean, account: Account, host?: string): { here: Map<string, string>; all: Map<string, string> } {
  const here = tagged(cookieHeader, publicLink, tagOf(account, host));
  return { here, all: host ? new Map([...here, ...tagged(cookieHeader, publicLink, tagOf(account))]) : here };
}
/** Whether this account turned the copy off in this browser at this address. Whatever the cookie's value is: it is there. */
export function chatCopyOff(cookieHeader: string | undefined, publicLink: boolean, account: Account, host?: string): boolean { return ownCookies(cookieHeader, publicLink, account, host).all.size > 0; }
/**
 * The cookies that say so from now on, or no longer. Only this account's. Null: it can't be turned on from here, because the browser also sends the `__Host-`
 * one and only an https answer can delete that (http://localhost after https://localhost; a proxy that no longer says https): it would be off again at once.
 */
export function chatCopyOffCookies(cookieHeader: string | undefined, at: At, account: Account, off: boolean, now = Date.now()): string[] | null {
  // Off is said for this address alone; on also takes the one from before M-5455 away, which would say off here again.
  const secure = at.secure || at.publicLink, found = ownCookies(cookieHeader, at.publicLink, account, at.host), own = [...(off ? found.here : found.all).keys()];
  if (!off && !secure && own.some((n) => n.startsWith("__Host-"))) return null;
  // Also where the browser has it from before under the other name (the same address without https); a page without https can't set the `__Host-` one.
  return [...new Set([`${secure ? CHAT_COPY_OFF_COOKIE_SECURE : CHAT_COPY_OFF_COOKIE}_${tagOf(account, at.host)}`, ...own.filter((n) => secure || !n.startsWith("__Host-"))])]
    .map((name) => [`${name}=${off ? Math.floor(now / DAY_MS) : ""}`, "Path=/", "HttpOnly", "SameSite=Strict", `Max-Age=${off ? OFF_MAX_AGE_S : 0}`, ...(name.startsWith("__Host-") ? ["Secure"] : [])].join("; "));
}
/** What a page's answer sets while it is off: nothing, or the same choice for another 400 days when it is OFF_RENEW_DAYS old, or known only from before M-5455. */
export function chatCopyOffRenewal(cookieHeader: string | undefined, at: At, account: Account, now = Date.now()): string[] {
  const { here, all } = ownCookies(cookieHeader, at.publicLink, account, at.host), today = Math.floor(now / DAY_MS);
  const fresh = here.size > 0 && [...here.values()].every((v) => /^\d{1,6}$/.test(v) && today - Number(v) >= 0 && today - Number(v) < OFF_RENEW_DAYS);
  return all.size === 0 || fresh ? [] : chatCopyOffCookies(cookieHeader, at, account, true, now) ?? [];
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
