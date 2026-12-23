/**
 * #1570: a browser that signed in before may ask the sign-in page for a fresh code, which goes privately to the person
 * whose `/dashboard` code it last redeemed. This deliberately bends `web-login.ts`'s "no outstanding code, nothing to
 * guess" rule, so the door is narrow (design baseline: #1570 issuecomment-6098782305):
 *
 * - **Only a returning device.** The cookie is set only after a sign-in whose code carried a `LoginCodeOwner` (a code
 *   `/dashboard` delivered privately). It is `<deviceId>.<HMAC>`: a 128-bit random id and a signature keyed from
 *   `web.token`. It names no chat or user; the owner lives in this registry, which keeps `sha256(deviceId)` only, so the
 *   file on disk cannot be replayed as a cookie.
 * - **Rotation and revoke.** The HMAC key and the recorded token epoch both come from `web.token`, so `agend web-token
 *   rotate` (from any process) makes every device cookie stop verifying. `/dashboard revoke` empties the registry.
 * - **Rate limits** live here too (`CodeRequestLimiter`), on a monotonic clock.
 *
 * Who receives the code, and whether they still may, is decided by the fleet (FleetManager.requestReturningCode).
 * Deliberately has no idea what an HTTP request is, beyond reading and building the cookie.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { fleetCookieName } from "./web-cookie-names.js";
import { chmodSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import type { LoginCodeOwner } from "./web-login.js";
import type { SessionSurface } from "./web-session.js";

export const DEVICE_COOKIE = "agend_device";
/** On https (and always on the public link): a `__Host-` cookie cannot be planted by a sibling site. */
export const DEVICE_COOKIE_SECURE = "__Host-agend_device";
export const DEVICE_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;
export const MAX_RETURNING_DEVICES = 16;
/** M-5444: of one browser: its newest, and two before it (an answer that never arrived, two tabs signing in at once). Older ones no browser holds any more. */
export const MAX_DEVICES_PER_LINE = 3;
/**
 * #1920 step 4b: a guest's devices are counted apart, so guests never push an admin's device out (nor the reverse) —
 * as their sessions: the least recently remembered of the account's first, then of all guests.
 */
export const MAX_GUEST_RETURNING_DEVICES = 64;
export const MAX_GUEST_RETURNING_DEVICES_PER_ACCOUNT = 4;

const ID_PATTERN = /^[0-9a-f]{32}$/;
const SIG_PATTERN = /^[0-9a-f]{64}$/;
const HASH_PATTERN = /^[0-9a-f]{64}$/;

/** What the registry knows about one returning device. No cookie value; the owner minus the live binding. */
export interface ReturningDevice {
  readonly idHash: string;
  /**
   * M-5444: which browser this is, across its sign-ins: every sign-in gives it a new device, which keeps the line of the one it replaces (its first device's
   * `idHash`; absent on that first one). See deviceLine. A choice kept for this browser hangs on it.
   */
  readonly line?: string;
  /**
   * #1920 step 4b: "guest" — a guest's device; a code it asks for is a guest code, for that account, by DM. Absent: an
   * admin's (every device before guests), whose code goes as before.
   */
  readonly tier?: "guest";
  /** A guest's has no chat (its code goes by DM): `chatId` is "". */
  readonly owner: { readonly adapterId: string; readonly userId: string; readonly chatId: string; readonly threadId?: string };
  readonly surface: SessionSurface;
  readonly label: string;
  readonly tokenEpoch: string;
  readonly created: number;
  readonly expires: number;
}

export const deviceLine = (d: { readonly idHash: string; readonly line?: string }): string => d.line ?? d.idHash;
/** The device that is this very account's own, never a guest's: one remembered for somebody else on the same browser says nothing about this person. */
export function ownDevice<D extends Pick<ReturningDevice, "tier" | "owner">>(devices: Iterable<D | null | undefined>, account: { adapterId: string; userId: string }): D | null {
  for (const d of devices) if (d && d.tier !== "guest" && d.owner.adapterId === account.adapterId && d.owner.userId === account.userId) return d;
  return null;
}

function signingKey(webToken: string): Buffer {
  return createHmac("sha256", webToken).update("agend returning device v1").digest();
}
function sign(deviceId: string, webToken: string): string {
  return createHmac("sha256", signingKey(webToken)).update(deviceId).digest("hex");
}
const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");

function isDevice(v: unknown): v is ReturningDevice {
  if (!v || typeof v !== "object") return false;
  const d = v as Record<string, unknown>, o = d.owner as Record<string, unknown> | undefined;
  return typeof d.idHash === "string" && HASH_PATTERN.test(d.idHash)
    && (d.line === undefined || (typeof d.line === "string" && HASH_PATTERN.test(d.line)))
    && (d.tier === undefined || d.tier === "guest")
    && !!o && typeof o.adapterId === "string" && typeof o.userId === "string" && typeof o.chatId === "string"
    && (o.threadId === undefined || typeof o.threadId === "string")
    && (d.surface === "local" || d.surface === "gateway")
    && typeof d.label === "string" && d.label.length <= 80
    && typeof d.tokenEpoch === "string" && HASH_PATTERN.test(d.tokenEpoch)
    && typeof d.created === "number" && Number.isFinite(d.created) && typeof d.expires === "number" && Number.isFinite(d.expires);
}

export class ReturningDevices {
  private readonly byHash = new Map<string, ReturningDevice>();
  private readonly path: string | null;
  private readonly now: () => number;
  private readonly warn: (message: string) => void;

  constructor(opts: { dataDir?: string; now?: () => number; onWarn?: (message: string) => void } = {}) {
    this.path = opts.dataDir ? join(opts.dataDir, "web-devices.json") : null;
    this.now = opts.now ?? Date.now;
    this.warn = opts.onWarn ?? (() => {});
    this.load();
  }

  get size(): number { return this.byHash.size; }

  /**
   * Record this browser as a returning device of `owner`; the returned value is the cookie, given out once. `previous`: the devices this browser proved with
   * its request (verified); the one that is the same account's is the one replaced.
   */
  remember(owner: LoginCodeOwner, input: { surface: SessionSurface; label: string; tokenEpoch: string; webToken: string; previous?: readonly ReturningDevice[] }): string {
    return this.add({ adapterId: owner.adapterId, userId: owner.userId, chatId: owner.chatId, ...(owner.threadId !== undefined ? { threadId: owner.threadId } : {}) }, input, undefined, ownDevice(input.previous ?? [], owner));
  }

  /** #1920 step 4b: a guest's returning device (its own caps); its code requests are guest codes, by DM. */
  rememberGuest(account: { adapterId: string; userId: string }, input: { surface: SessionSurface; label: string; tokenEpoch: string; webToken: string }): string {
    return this.add({ adapterId: account.adapterId, userId: account.userId, chatId: "" }, input, "guest");
  }

  private add(owner: ReturningDevice["owner"], input: { surface: SessionSurface; label: string; tokenEpoch: string; webToken: string }, tier?: "guest", replaces: ReturningDevice | null = null): string {
    const deviceId = randomBytes(16).toString("hex");
    const now = this.now();
    const device: ReturningDevice = {
      idHash: sha256(deviceId), ...(replaces ? { line: deviceLine(replaces) } : {}), ...(tier ? { tier } : {}), owner,
      surface: input.surface, label: input.label.slice(0, 80), tokenEpoch: input.tokenEpoch, created: now, expires: now + DEVICE_MAX_AGE_MS,
    };
    this.byHash.set(device.idHash, device);
    const oldestOf = (only: (d: ReturningDevice) => boolean, max: number): void => {
      for (let kind = [...this.byHash.values()].filter(only); kind.length > max; kind = [...this.byHash.values()].filter(only)) {
        this.byHash.delete(kind.reduce((a, b) => (a.created <= b.created ? a : b)).idHash);
      }
    };
    if (tier === "guest") {
      oldestOf(d => d.tier === "guest" && d.owner.adapterId === owner.adapterId && d.owner.userId === owner.userId, MAX_GUEST_RETURNING_DEVICES_PER_ACCOUNT);
      oldestOf(d => d.tier === "guest", MAX_GUEST_RETURNING_DEVICES);
    } else {
      if (replaces) oldestOf(d => d.tier !== "guest" && deviceLine(d) === deviceLine(device), MAX_DEVICES_PER_LINE);
      oldestOf(d => d.tier !== "guest", MAX_RETURNING_DEVICES);
    }
    this.persist();
    return `${deviceId}.${sign(deviceId, input.webToken)}`;
  }

  /** The device a cookie value proves, or null: bad shape, bad signature (another token), unknown, expired, old epoch. */
  verify(value: string | undefined, webToken: string, tokenEpoch: string): ReturningDevice | null {
    if (!value) return null;
    const dot = value.indexOf(".");
    const id = value.slice(0, dot), sig = value.slice(dot + 1);
    if (dot < 0 || !ID_PATTERN.test(id) || !SIG_PATTERN.test(sig)) return null;
    const expected = Buffer.from(sign(id, webToken), "hex");
    if (!timingSafeEqual(expected, Buffer.from(sig, "hex"))) return null;
    const device = this.byHash.get(sha256(id));
    if (!device || device.tokenEpoch !== tokenEpoch || this.now() >= device.expires) return null;
    return device;
  }

  /**
   * #1920 §5.4: a guest's own `/web revoke` — that account's guest devices only; with no account (guest sign-in turned
   * off), every guest's. Never an admin's. Whether that holds after a restart.
   */
  revokeGuest(account?: { adapterId: string; userId: string }): { count: number; durable: boolean } {
    let count = 0;
    for (const d of [...this.byHash.values()]) {
      if (d.tier === "guest" && (!account || (d.owner.adapterId === account.adapterId && d.owner.userId === account.userId))) { this.byHash.delete(d.idHash); count++; }
    }
    return { count, durable: count ? this.persist() : true };
  }

  /**
   * #2095 review: this exact record is still the registry's — not revoked (by either revoke), expired or of an old token
   * since it was verified. A request that awaited (its body, a DM) asks again before it acts.
   */
  current(device: ReturningDevice, tokenEpoch: string): boolean {
    return this.byHash.get(device.idHash) === device && this.now() < device.expires && device.tokenEpoch === tokenEpoch;
  }

  /** #1920 phase 3 (Settings → Guests): how many returning devices each guest account has, by "<connection>\u0000<user>". */
  guestCounts(): Map<string, number> {
    const now = this.now(), out = new Map<string, number>();
    for (const d of this.byHash.values()) {
      if (d.tier !== "guest" || now >= d.expires) continue;
      const k = `${d.owner.adapterId}\u0000${d.owner.userId}`;
      out.set(k, (out.get(k) ?? 0) + 1);
    }
    return out;
  }

  /** `/dashboard revoke`: no browser may ask for a code any more. Whether that holds after a restart. */
  revokeAll(): { count: number; durable: boolean } {
    const count = this.byHash.size;
    this.byHash.clear();
    return { count, durable: this.persist() };
  }

  private load(): void {
    if (!this.path) return;
    let raw: unknown;
    try { raw = JSON.parse(readFileSync(this.path, "utf8")); } catch { return; }
    const devices = raw && typeof raw === "object" && Array.isArray((raw as { devices?: unknown }).devices) ? (raw as { devices: unknown[] }).devices : [];
    const now = this.now();
    for (const d of devices) if (isDevice(d) && d.expires > now) this.byHash.set(d.idHash, d);
  }

  /**
   * Write the registry; whether a restart now sees what memory sees. A failed write after a revoke must not leave the
   * old file to bring revoked devices back: then the file is removed (every browser loses its button — the safe side).
   */
  private persist(): boolean {
    if (!this.path) return true;
    const temp = `${this.path}.tmp-${process.pid}-${randomBytes(6).toString("hex")}`;
    try {
      mkdirSync(join(this.path, ".."), { recursive: true, mode: 0o700 });
      writeFileSync(temp, JSON.stringify({ version: 1, devices: [...this.byHash.values()] }), { encoding: "utf8", mode: 0o600, flag: "wx" });
      renameSync(temp, this.path);
      try { chmodSync(this.path, 0o600); } catch { /* best effort */ }
      return true;
    } catch (err) {
      try { unlinkSync(temp); } catch { /* never created */ }
      try { unlinkSync(this.path); return true; } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return true;
        this.warn(`Returning-device registry could not be saved or removed (${(err as Error).message}); a restart may bring revoked devices back until the web token is rotated`);
        return false;
      }
    }
  }
}

/** The device cookie a request presents: the `__Host-` one first; the plain one only off the public link. */
export function readDeviceCookie(cookieHeader: string | undefined, publicLink: boolean, webToken?: string | null): string | undefined {
  return readDeviceCookies(cookieHeader, publicLink, webToken)[0];
}

/** Candidates are NOT credentials until the fleet validates its own signature and registry. */
export function readDeviceCookies(cookieHeader: string | undefined, publicLink: boolean, webToken?: string | null): string[] {
  const jar = new Map<string, string>();
  for (const part of (cookieHeader ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq < 1) continue;
    jar.set(part.slice(0, eq).trim(), part.slice(eq + 1).trim());
  }
  const names = [fleetCookieName(DEVICE_COOKIE_SECURE, webToken), ...(!publicLink ? [fleetCookieName(DEVICE_COOKIE, webToken)] : []),
    DEVICE_COOKIE_SECURE, ...(!publicLink ? [DEVICE_COOKIE] : [])];
  return names.map(name => jar.get(name)).filter((value, i, all): value is string => !!value && all.indexOf(value) === i);
}

export function buildDeviceCookie(value: string, secure: boolean, webToken?: string | null, maxAgeSeconds = DEVICE_MAX_AGE_MS / 1000): string {
  return [`${fleetCookieName(secure ? DEVICE_COOKIE_SECURE : DEVICE_COOKIE, webToken)}=${value}`, "Path=/", "HttpOnly", "SameSite=Strict",
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`, ...(secure ? ["Secure"] : [])].join("; ");
}

/** Per device: one request a minute and five an hour. For the whole fleet: one every 20 s and twenty an hour. */
export const CODE_REQUEST_LIMITS = { deviceGapMs: 60_000, devicePerHour: 5, globalGapMs: 20_000, globalPerHour: 20 } as const;
const HOUR_MS = 60 * 60 * 1000;

/** Rate limits for code requests, on a monotonic clock (a wall-clock jump neither opens nor closes them). */
export class CodeRequestLimiter {
  private readonly byDevice = new Map<string, number[]>();
  private global: number[] = [];
  constructor(private readonly now: () => number = () => performance.now(), private readonly limits = CODE_REQUEST_LIMITS) {}

  /** Admit one request for `deviceKey` now, or say how long until one would be admitted. */
  admit(deviceKey: string): { ok: true } | { ok: false; retryAfterMs: number } {
    const now = this.now();
    const recent = (this.byDevice.get(deviceKey) ?? []).filter(t => now - t < HOUR_MS);
    this.global = this.global.filter(t => now - t < HOUR_MS);
    const waits: number[] = [];
    const last = recent.at(-1), lastGlobal = this.global.at(-1);
    if (last !== undefined && now - last < this.limits.deviceGapMs) waits.push(this.limits.deviceGapMs - (now - last));
    if (recent.length >= this.limits.devicePerHour) waits.push(HOUR_MS - (now - recent[0]!));
    if (lastGlobal !== undefined && now - lastGlobal < this.limits.globalGapMs) waits.push(this.limits.globalGapMs - (now - lastGlobal));
    if (this.global.length >= this.limits.globalPerHour) waits.push(HOUR_MS - (now - this.global[0]!));
    if (waits.length) { this.byDevice.set(deviceKey, recent); return { ok: false, retryAfterMs: Math.max(...waits) }; }
    recent.push(now); this.global.push(now);
    this.byDevice.set(deviceKey, recent);
    return { ok: true };
  }
}
