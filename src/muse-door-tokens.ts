/**
 * M-4320 (#5053): the Fleet's Muse door — bearer tokens that bind one admin
 * (the signed-in admin session that created it) to Muse's custom connector.
 *
 * Verifier-only storage (openab-sb auth hygiene, src/auth.rs): the file holds
 * `sha256:` verifiers, never a usable token. A presented bearer is hashed once
 * and compared in constant time. A leaked config file or core dump dials nothing.
 * No error, message or return value of this module carries a token value.
 */
import { lstatSync, readFileSync } from "node:fs";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import { atomicWriteFileSync } from "./atomic-write.js";

export interface MuseDoorTokenRecord {
  /** Opaque token id (uuid). Not the token. */
  id: string;
  /** `sha256:<64 hex>` verifier of the token. */
  verifier: string;
  /** Admin-chosen label, e.g. "my Muse". */
  label: string;
  /** The admin (person id) this token is bound to at creation. */
  personId: string;
  /** Display name of that admin, frozen at creation for attribution. */
  personLabel: string;
  createdAt: string;
  revokedAt: string | null;
  /** M-4378: the last authenticated door request with this token (any method, tools/list included), at most a minute stale. */
  lastUsedAt?: string | null;
  /** #6243: the web session (its handle) that made it over the fixed public link. "Not me" on that browser, and /web revoke, revoke it. Absent: made on the AgEnD computer or its network. */
  madeBy?: string;
}

interface TokenFile { version: 1; tokens: MuseDoorTokenRecord[] }

export function museDoorTokensPath(dataDir: string): string {
  return join(dataDir, "muse-door-tokens.json");
}

const MAX_FILE = 64 * 1024;
/** What a revoke adds to a row: `"revokedAt":null` becomes a quoted ISO time (22 bytes), with margin. */
const REVOKE_GROWTH = 32;
const TOKEN_BYTES = 32;
const UUID_RE = /^[0-9a-fA-F-]{36}$/;
const SESSION_RE = /^[0-9a-f]{16}$/;
const VERIFIER_RE = /^sha256:[0-9a-f]{64}$/;
/** M-4378: a token's last use is written at most once a minute (a connector lists its tools on every turn). */
export const MUSE_DOOR_LAST_USED_WRITE_MS = 60_000;

export class MuseDoorTokenError extends Error {
  constructor(message: string) { super(message); this.name = "MuseDoorTokenError"; }
}

export function museDoorVerifierOf(token: string): string {
  return `sha256:${createHash("sha256").update(token, "utf8").digest("hex")}`;
}

/** 32 random bytes, hex-encoded (64 chars). Shown once at creation. */
export function generateMuseDoorToken(): string {
  return randomBytes(TOKEN_BYTES).toString("hex");
}

function validRecord(r: unknown): r is MuseDoorTokenRecord {
  if (!r || typeof r !== "object") return false;
  const o = r as Record<string, unknown>;
  return typeof o.id === "string" && UUID_RE.test(o.id)
    && typeof o.verifier === "string" && VERIFIER_RE.test(o.verifier)
    && typeof o.label === "string" && o.label.length >= 1 && o.label.length <= 64
    && typeof o.personId === "string" && o.personId.length >= 1 && o.personId.length <= 128
    && typeof o.personLabel === "string" && o.personLabel.length >= 1 && o.personLabel.length <= 128
    && typeof o.createdAt === "string"
    && (o.revokedAt === null || typeof o.revokedAt === "string")
    && (o.lastUsedAt === undefined || o.lastUsedAt === null || typeof o.lastUsedAt === "string")
    && (o.madeBy === undefined || typeof o.madeBy === "string" && SESSION_RE.test(o.madeBy));
}

export class MuseDoorTokens {
  readonly path: string;
  constructor(dataDir: string) { this.path = museDoorTokensPath(dataDir); }

  private read(): TokenFile {
    let text: string;
    try {
      const stat = lstatSync(this.path);
      if (!stat.isFile()) throw new MuseDoorTokenError("muse token file is not a regular file");
      if (stat.size > MAX_FILE) throw new MuseDoorTokenError("muse token file is too large");
      text = readFileSync(this.path, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, tokens: [] };
      if (err instanceof MuseDoorTokenError) throw err;
      throw new MuseDoorTokenError("muse token file could not be read");
    }
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch { throw new MuseDoorTokenError("muse token file is damaged"); }
    const raw = (parsed as { tokens?: unknown })?.tokens;
    const tokens = Array.isArray(raw) ? raw.filter(validRecord) : [];
    return { version: 1, tokens };
  }

  private serialize(file: TokenFile): string { return JSON.stringify(file) + "\n"; }
  private bytes(file: TokenFile): number { return Buffer.byteLength(this.serialize(file), "utf8"); }
  /**
   * M-4378 (#5111 review): read() refuses a file over MAX_FILE, and then no token reads (verify, list, revoke). A new token
   * and an optional last-use time are written only if the file still fits with room left to revoke every live token
   * (REVOKE_GROWTH each), so they never use up the room a revoke needs.
   */
  private fits(file: TokenFile): boolean {
    return this.bytes(file) + file.tokens.filter(t => t.revokedAt === null).length * REVOKE_GROWTH <= MAX_FILE;
  }
  /**
   * A revoke always takes effect and leaves the file readable. On a file already too near the cap (written before the
   * headroom existed), room is reclaimed first from optional last-use times, then from the oldest revoked rows (inert).
   */
  private reclaim(file: TokenFile): void {
    if (this.bytes(file) <= MAX_FILE) return;
    for (const t of file.tokens) delete t.lastUsedAt;
    const revoked = file.tokens.filter(t => t.revokedAt !== null).sort((a, b) => String(a.revokedAt).localeCompare(String(b.revokedAt)));
    for (const old of revoked) {
      if (this.bytes(file) <= MAX_FILE) return;
      file.tokens.splice(file.tokens.indexOf(old), 1);
    }
  }

  private write(file: TokenFile): void {
    try { atomicWriteFileSync(this.path, this.serialize(file), { mode: 0o600 }); }
    catch { throw new MuseDoorTokenError("muse token file could not be written"); }
  }

  list(): MuseDoorTokenRecord[] { return this.read().tokens; }

  /** Create a token bound to an admin. Returns the record plus the one-time secret. `madeBy`: the session that asks, over the fixed link. */
  create(label: string, personId: string, personLabel: string, madeBy?: string): { record: MuseDoorTokenRecord; secret: string } {
    if (typeof label !== "string" || label.length < 1 || label.length > 64) throw new MuseDoorTokenError("token label is not valid");
    if (typeof personId !== "string" || personId.length < 1 || personId.length > 128) throw new MuseDoorTokenError("token owner is not valid");
    if (typeof personLabel !== "string" || personLabel.length < 1 || personLabel.length > 128) throw new MuseDoorTokenError("token owner name is not valid");
    if (madeBy !== undefined && !SESSION_RE.test(madeBy)) throw new MuseDoorTokenError("token session is not valid");
    const file = this.read();
    // Revoked tokens do not count: without this, 16 creations lock the feature for good.
    if (file.tokens.filter(t => t.revokedAt === null).length >= 16) throw new MuseDoorTokenError("too many muse tokens");
    const secret = generateMuseDoorToken();
    const record: MuseDoorTokenRecord = {
      id: randomUUID(), verifier: museDoorVerifierOf(secret), label,
      personId, personLabel, createdAt: new Date().toISOString(), revokedAt: null, ...(madeBy ? { madeBy } : {}),
    };
    file.tokens.push(record);
    if (!this.fits(file)) throw new MuseDoorTokenError("muse token file is too large");
    this.write(file);
    return { record, secret };
  }

  revoke(id: string): boolean {
    const file = this.read();
    const found = file.tokens.find(t => t.id === id && t.revokedAt === null);
    if (!found) return false;
    found.revokedAt = new Date().toISOString();
    this.reclaim(file);
    this.write(file);
    return true;
  }

  /** #6243: revoke every live token made over the fixed link — by this session, or by any (no handle) — in one write. Returns them. */
  revokeMadeBy(handle?: string): MuseDoorTokenRecord[] {
    const file = this.read();
    const ended = file.tokens.filter(t => t.revokedAt === null && t.madeBy !== undefined && (handle === undefined || t.madeBy === handle));
    if (!ended.length) return [];
    const at = new Date().toISOString();
    for (const t of ended) t.revokedAt = at;
    this.reclaim(file);
    this.write(file);
    return ended;
  }

  /**
   * M-4378: record that a live token was just used. Throttled: written only when the stored time is a minute old or more
   * (or later than now: a clock set back). Returns whether it wrote.
   */
  markUsed(id: string, nowMs: number = Date.now()): boolean {
    const file = this.read();
    const found = file.tokens.find(t => t.id === id && t.revokedAt === null);
    if (!found) return false;
    const last = found.lastUsedAt ? Date.parse(found.lastUsedAt) : NaN;
    if (Number.isFinite(last) && nowMs >= last && nowMs - last < MUSE_DOOR_LAST_USED_WRITE_MS) return false;
    found.lastUsedAt = new Date(nowMs).toISOString();
    if (!this.fits(file)) return false;                             // optional: skipped near the size cap (revoke headroom)
    this.write(file);
    return true;
  }

  /** A live (unrevoked) record for a presented bearer, or null. The secret itself never leaves. */
  verify(secret: string): MuseDoorTokenRecord | null {
    if (typeof secret !== "string" || secret.length !== TOKEN_BYTES * 2) return null;
    let presented: Buffer;
    try { presented = Buffer.from(museDoorVerifierOf(secret), "utf8"); } catch { return null; }
    for (const t of this.read().tokens) {
      if (t.revokedAt !== null) continue;
      const expected = Buffer.from(t.verifier, "utf8");
      if (expected.length === presented.length && timingSafeEqual(expected, presented)) return t;
    }
    return null;
  }
}

function randomUUID(): string {
  const b = randomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
