/**
 * S-366 (Fable, after S-334): a restore never brings back a channel access, a connector secret or a first-install code
 * withdrawn after the snapshot.
 *
 * After the restore is verified, `home` holds the snapshot's copies and `asideDir` the files that were current. The same
 * rule as S-334's web sign-ins, per file:
 *   access/access.json, instances/<name>/access.json  {mode?, allowed_users: [...]}
 *     allowed_users: the snapshot's users still allowed now (by their id as text); mode: see keptMode (an absent mode
 *     follows fleet.yaml, so it is never ranked loosest). A missing current file allows no one (its users were all withdrawn).
 *   connectors/connector-secrets.json  {version: 1, servers: {name: {origin?, env: {}, headers: {}}}}
 *     each snapshot value is kept only while the current file holds the same server (with the same origin), the same
 *     name and the same value: a secret removed or replaced since is gone (a replaced one is entered again).
 *   web-host-authorized  (a marker: a host session was once made; never removed)
 *     present now and not in the snapshot: carried, so Go back never offers a first-install code again.
 * Only entries are removed from the snapshot's copies; nothing newer is written into them (the marker is the one file
 * carried whole).
 *
 * Fail closed: a file that can't be read or has an unknown shape is removed from the restored home (no one allowed but
 * those in fleet.yaml; no connector secret) — never the plain snapshot copy. An unsure marker counts as present.
 * Idempotent: run again on its own output, it changes nothing, so a crash and a replay are safe.
 *
 * web.token and view.token are outside the snapshot (update-snapshot-scope EXCLUDED, "runtime"): the restore never moves
 * them, so a rotation since stays as it is.
 */
import { lstatSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFileSync } from "./atomic-write.js";

type Json = Record<string, unknown>;
class Unsure extends Error {}

const isObject = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);
const MODES = ["open", "pairing", "locked"] as const;
type Mode = typeof MODES[number];
export const CONNECTOR_SECRETS_FILE = "connectors/connector-secrets.json";
export const HOST_AUTHORIZED_FILE = "web-host-authorized";
export const MUSE_DOOR_TOKENS_FILE = "muse-door-tokens.json";
export const WEB_REMOTE_ACCESS_FILE = "web-remote-access.json";

/** The parsed body; null when missing. Throws Unsure on anything unexpected. */
function readJson(path: string, label: string): unknown {
  let text: string;
  try { text = readFileSync(path, "utf8"); } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Unsure(`${label} can't be read`);
  }
  try { return JSON.parse(text); } catch { throw new Unsure(`${label} doesn't parse`); }
}

function readAccess(path: string, label: string): { body: Json; users: string[]; mode?: Mode } | null {
  const body = readJson(path, label);
  if (body === null) return null;
  if (!isObject(body)) throw new Unsure(`${label} has an unknown shape`);
  const users = body.allowed_users ?? [];
  if (!Array.isArray(users) || users.some(u => typeof u !== "string" && typeof u !== "number")) throw new Unsure(`${label} has an unknown shape`);
  if (body.mode !== undefined && !MODES.includes(body.mode as Mode)) throw new Unsure(`${label} has an unknown mode`);
  return { body, users: users.map(String), ...(body.mode !== undefined ? { mode: body.mode as Mode } : {}) };
}

type Server = { origin?: string; env: Record<string, string>; headers: Record<string, string> };
function readSecrets(path: string): { body: Json; servers: Record<string, Server> } | null {
  const body = readJson(path, CONNECTOR_SECRETS_FILE);
  if (body === null) return null;
  const strings = (v: unknown) => isObject(v) && Object.values(v).every(x => typeof x === "string");
  if (!isObject(body) || body.version !== 1 || !isObject(body.servers)) throw new Unsure(`${CONNECTOR_SECRETS_FILE} has an unknown shape`);
  for (const s of Object.values(body.servers)) {
    if (!isObject(s) || !strings(s.env) || !strings(s.headers) || (s.origin !== undefined && typeof s.origin !== "string")) {
      throw new Unsure(`${CONNECTOR_SECRETS_FILE} has an unknown shape`);
    }
  }
  return { body, servers: body.servers as Record<string, Server> };
}

const MUSE_DOOR_MAX_FILE = 64 * 1024;
type MuseToken = Json & { id: string; verifier: string; revokedAt: string | null; lastUsedAt?: string | null };
function readMuseDoorTokens(path: string): { body: Json; tokens: MuseToken[] } | null {
  try {
    const stat = lstatSync(path);
    if (!stat.isFile()) throw new Unsure(`${MUSE_DOOR_TOKENS_FILE} is not a regular file`);
    if (stat.size > MUSE_DOOR_MAX_FILE) throw new Unsure(`${MUSE_DOOR_TOKENS_FILE} exceeds size limit`);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    if (err instanceof Unsure) throw err;
    throw new Unsure(`${MUSE_DOOR_TOKENS_FILE} can't be read`);
  }
  const body = readJson(path, MUSE_DOOR_TOKENS_FILE);
  if (body === null) return null;
  if (!isObject(body) || body.version !== 1 || !Array.isArray(body.tokens)) throw new Unsure(`${MUSE_DOOR_TOKENS_FILE} has an unknown shape`);
  for (const t of body.tokens) {
    if (!isObject(t) || typeof t.id !== "string" || !t.id || typeof t.verifier !== "string" || !t.verifier
      || (t.revokedAt !== null && typeof t.revokedAt !== "string")) {
      throw new Unsure(`${MUSE_DOOR_TOKENS_FILE} has an unknown shape`);
    }
  }
  return { body, tokens: body.tokens as MuseToken[] };
}

/** Compact JSON matching MuseDoorTokens.serialize(), reclaiming optional/oldest revoked fields to stay <= 64 KiB. */
function serializeMuseDoorTokens(body: Json, tokens: MuseToken[]): string {
  const copy = tokens.map(t => ({ ...t }));
  const encode = () => JSON.stringify({ ...body, tokens: copy }) + "\n";
  let text = encode();
  if (Buffer.byteLength(text, "utf8") <= MUSE_DOOR_MAX_FILE) return text;
  for (const t of copy) delete t.lastUsedAt;
  text = encode();
  if (Buffer.byteLength(text, "utf8") <= MUSE_DOOR_MAX_FILE) return text;
  const revoked = copy.filter(t => t.revokedAt !== null).sort((a, b) => String(a.revokedAt).localeCompare(String(b.revokedAt)));
  for (const old of revoked) {
    const idx = copy.indexOf(old);
    if (idx >= 0) copy.splice(idx, 1);
    text = encode();
    if (Buffer.byteLength(text, "utf8") <= MUSE_DOOR_MAX_FILE) return text;
  }
  throw new Unsure(`${MUSE_DOOR_TOKENS_FILE} exceeds size limit after reclaim`);
}

const SIGNIN_IDENT_MAX = 4096;
type TotpLim = { wrong: number; level: number; pausedUntil: number; at: number; told: boolean };
type TotpRetired = { who: string; secret: string; until: number };
type TotpRec = Json & { secret: string; enrolledAt: number; lastStep: number; strict?: boolean; lim?: TotpLim; klim?: TotpLim };
type RemoteAccessDoc = Json & {
  v: 1; outside: boolean; totp?: TotpRec; admins?: Record<string, TotpRec>;
  retired?: TotpRetired[]; idents?: Record<string, TotpLim>;
  handles?: string[]; wrong?: number; level?: number; pausedUntil?: number; holdUntil?: number; signin?: TotpLim;
};
const isNonNegInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const validLim = (v: unknown): v is TotpLim => isObject(v) && isNonNegInt(v.wrong) && isNonNegInt(v.level)
  && isNonNegInt(v.pausedUntil) && isNonNegInt(v.at) && typeof v.told === "boolean";
const validRetired = (v: unknown): v is TotpRetired => isObject(v) && typeof v.who === "string"
  && typeof v.secret === "string" && v.secret.length > 0 && isNonNegInt(v.until);
const validTotpRec = (v: unknown): v is TotpRec => isObject(v) && typeof v.secret === "string" && v.secret.length > 0
  && Number.isSafeInteger(v.enrolledAt) && Number.isSafeInteger(v.lastStep)
  && (v.strict === undefined || typeof v.strict === "boolean")
  && (v.lim === undefined || validLim(v.lim)) && (v.klim === undefined || validLim(v.klim));

function readWebRemoteAccess(path: string): RemoteAccessDoc | null {
  const body = readJson(path, WEB_REMOTE_ACCESS_FILE);
  if (body === null) return null;
  if (!isObject(body) || body.v !== 1 || typeof body.outside !== "boolean") throw new Unsure(`${WEB_REMOTE_ACCESS_FILE} has an unknown shape`);
  if (body.totp !== undefined && !validTotpRec(body.totp)) throw new Unsure(`${WEB_REMOTE_ACCESS_FILE} has an unknown totp shape`);
  if (body.admins !== undefined) {
    if (!isObject(body.admins) || Object.values(body.admins).some(r => !validTotpRec(r))) throw new Unsure(`${WEB_REMOTE_ACCESS_FILE} has an unknown admins shape`);
  }
  if (body.retired !== undefined && (!Array.isArray(body.retired) || body.retired.some(r => !validRetired(r)))) {
    throw new Unsure(`${WEB_REMOTE_ACCESS_FILE} has an unknown retired shape`);
  }
  if (body.idents !== undefined) {
    if (!isObject(body.idents) || Object.values(body.idents).some(l => !validLim(l))) throw new Unsure(`${WEB_REMOTE_ACCESS_FILE} has an unknown idents shape`);
  }
  if (body.handles !== undefined && (!Array.isArray(body.handles) || body.handles.some(h => typeof h !== "string"))) {
    throw new Unsure(`${WEB_REMOTE_ACCESS_FILE} has an unknown handles shape`);
  }
  for (const k of ["wrong", "level", "pausedUntil", "holdUntil"] as const) {
    if (body[k] !== undefined && !isNonNegInt(body[k])) throw new Unsure(`${WEB_REMOTE_ACCESS_FILE} has an unknown ${k}`);
  }
  if (body.signin !== undefined && !validLim(body.signin)) throw new Unsure(`${WEB_REMOTE_ACCESS_FILE} has an unknown signin limiter`);
  return body as RemoteAccessDoc;
}

function stricterLim(a: TotpLim | undefined, b: TotpLim | undefined): TotpLim | undefined {
  if (!a) return b;
  if (!b) return a;
  const pick = b.pausedUntil !== a.pausedUntil ? (b.pausedUntil > a.pausedUntil ? b : a)
    : b.level !== a.level ? (b.level > a.level ? b : a)
    : b.wrong !== a.wrong ? (b.wrong > a.wrong ? b : a)
    : b.at >= a.at ? b : a;
  return { ...pick, told: a.told || b.told };
}

function keepTotpRec(r: TotpRec, c: TotpRec | undefined): TotpRec | undefined {
  if (!c || c.secret !== r.secret) return undefined;
  const lim = stricterLim(r.lim, c.lim);
  const klim = stricterLim(r.klim, c.klim);
  const out: TotpRec = { ...r, lastStep: Math.max(r.lastStep, c.lastStep) };
  if (r.strict === true || c.strict === true) out.strict = true;
  if (lim) out.lim = lim;
  if (klim) out.klim = klim;
  return out;
}

/** The marker's presence: true, false, or (anything but a clean absence) true — the closed side. */
function markerPresent(path: string): boolean {
  try { lstatSync(path); return true; } catch (err) { return (err as NodeJS.ErrnoException).code !== "ENOENT"; }
}

/**
 * Fable #5001 F1: the mode kept. An absent mode follows fleet.yaml (which may be locked), so it is never the loosest:
 * both set → the stricter; only the current set → kept only if locked; only the snapshot's set → kept only if locked
 * (a removed override is a withdrawal); neither → absent.
 */
function keptMode(restored: Mode | undefined, current: Mode | undefined): Mode | undefined {
  if (restored !== undefined && current !== undefined) return MODES.indexOf(current) > MODES.indexOf(restored) ? current : restored;
  const only = restored ?? current;
  return only === "locked" ? "locked" : undefined;
}

/** The access files the restored home holds: the fleet's and each instance's. */
function accessFiles(home: string): string[] {
  const files = ["access/access.json"];
  let names: string[] = [];
  try { names = readdirSync(join(home, "instances"), { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name); } catch { /* none */ }
  for (const n of names.sort()) files.push(`instances/${n}/access.json`);
  return files;
}

export type CredentialResult = {
  access: Record<string, { restored: number; kept: number; mode?: Mode }>;
  connectors?: { restored: number; kept: number };
  museDoorTokens?: { restored: number; kept: number };
  webRemoteAccess?: { restored: number; kept: number; outside: boolean };
  hostAuthorizedCarried?: true;
  failedClosed: string[];
};

/** Writes the filtered files into `home`. Throws only when a file can't be written or removed (the restore's retry replays it). */
export function keepWithdrawnCredentials(home: string, asideDir: string, write: (path: string, data: string) => void =
  (p, d) => atomicWriteFileSync(p, d, { mode: 0o600 }), now: () => Date = () => new Date()): CredentialResult {
  const result: CredentialResult = { access: {}, failedClosed: [] };

  for (const rel of accessFiles(home)) {
    try {
      const restored = readAccess(join(home, rel), rel);
      if (!restored) continue;                                              // nothing restored: nothing to bring back
      const current = readAccess(join(asideDir, rel), rel);                 // missing: every user was withdrawn
      const allowed = new Set(current?.users ?? []);
      const keep = (restored.body.allowed_users as Array<string | number> | undefined ?? []).filter(u => allowed.has(String(u)));
      const mode = keptMode(restored.mode, current?.mode);
      const users = restored.body.allowed_users as unknown[] | undefined;
      if (keep.length !== (users?.length ?? 0) || mode !== restored.mode) {
        const { mode: _old, ...rest } = restored.body;
        write(join(home, rel), JSON.stringify({ ...rest, ...(users !== undefined || keep.length ? { allowed_users: keep } : {}), ...(mode !== undefined ? { mode } : {}) }, null, 2));
      }
      result.access[rel] = { restored: users?.length ?? 0, kept: keep.length, ...(mode !== undefined ? { mode } : {}) };
    } catch (err) {
      if (!(err instanceof Unsure)) throw err;
      rmSync(join(home, rel), { force: true });
      result.failedClosed.push(err.message);
    }
  }

  try {
    const restored = readSecrets(join(home, CONNECTOR_SECRETS_FILE));
    if (restored) {
      const current = readSecrets(join(asideDir, CONNECTOR_SECRETS_FILE));  // missing: every secret was withdrawn
      const servers: Record<string, Server> = Object.create(null) as Record<string, Server>;
      let total = 0, kept = 0;
      for (const [name, s] of Object.entries(restored.servers)) {
        const c = current && Object.hasOwn(current.servers, name) ? current.servers[name] : undefined;
        const same = (mine: Record<string, string>, theirs: Record<string, string> | undefined) => {
          const out: Record<string, string> = Object.create(null) as Record<string, string>;
          for (const [k, v] of Object.entries(mine)) { total++; if (theirs && Object.hasOwn(theirs, k) && theirs[k] === v) { out[k] = v; kept++; } }
          return out;
        };
        const env = same(s.env, c?.env);
        const headers = same(s.headers, c && c.origin === s.origin ? c.headers : undefined);
        if (Object.keys(env).length || Object.keys(headers).length) servers[name] = { ...s, env, headers };
      }
      if (kept !== total || Object.keys(servers).length !== Object.keys(restored.servers).length) {
        write(join(home, CONNECTOR_SECRETS_FILE), JSON.stringify({ ...restored.body, servers }));
      }
      result.connectors = { restored: total, kept };
    }
  } catch (err) {
    if (!(err instanceof Unsure)) throw err;
    rmSync(join(home, CONNECTOR_SECRETS_FILE), { force: true });
    result.failedClosed.push(err.message);
  }

  // S-403 (M-4545 P1-3): a revoked or replaced Muse door bearer token never comes back unrevoked.
  try {
    const restored = readMuseDoorTokens(join(home, MUSE_DOOR_TOKENS_FILE));
    if (restored) {
      const current = readMuseDoorTokens(join(asideDir, MUSE_DOOR_TOKENS_FILE));
      const activeById = new Map<string, string>();
      const revokedById = new Map<string, { verifier: string; revokedAt: string }>();
      for (const t of current?.tokens ?? []) {
        if (t.revokedAt === null) activeById.set(t.id, t.verifier);
        else revokedById.set(t.id, { verifier: t.verifier, revokedAt: t.revokedAt });
      }
      let total = 0, kept = 0, changed = false;
      const fallbackRevokedAt = now().toISOString();
      const tokens = restored.tokens.map(t => {
        if (t.revokedAt !== null) return t;
        total++;
        if (activeById.get(t.id) === t.verifier) { kept++; return t; }
        changed = true;
        const rev = revokedById.get(t.id);
        return { ...t, revokedAt: rev && rev.verifier === t.verifier ? rev.revokedAt : fallbackRevokedAt };
      });
      if (changed) write(join(home, MUSE_DOOR_TOKENS_FILE), serializeMuseDoorTokens(restored.body, tokens));
      result.museDoorTokens = { restored: total, kept };
    }
  } catch (err) {
    if (!(err instanceof Unsure)) throw err;
    rmSync(join(home, MUSE_DOOR_TOKENS_FILE), { force: true });
    result.failedClosed.push(err.message);
  }

  // S-403 (M-4545 P1-3): removed/replaced TOTP secrets, turned-off outside links, enabled strict confirmations,
  // revoked outside session handles, and replay/lockout progress stay withdrawn/strict across Go back.
  try {
    const restored = readWebRemoteAccess(join(home, WEB_REMOTE_ACCESS_FILE));
    if (restored) {
      const current = readWebRemoteAccess(join(asideDir, WEB_REMOTE_ACCESS_FILE));
      let total = 0, kept = 0;
      const next: Record<string, unknown> = { ...restored };
      let keptTotp: TotpRec | undefined;
      if (restored.totp) {
        total++;
        keptTotp = keepTotpRec(restored.totp, current?.totp);
        if (keptTotp) { kept++; next.totp = keptTotp; }
        else delete next.totp;
      }
      if (restored.admins) {
        const admins: Record<string, TotpRec> = Object.create(null) as Record<string, TotpRec>;
        for (const [k, rec] of Object.entries(restored.admins)) {
          total++;
          const cur = current?.admins && Object.hasOwn(current.admins, k) ? current.admins[k] : undefined;
          const out = keepTotpRec(rec, cur);
          if (out) { kept++; admins[k] = out; }
        }
        if (Object.keys(admins).length) next.admins = admins;
        else delete next.admins;
      }
      const outside = restored.outside && current?.outside === true && keptTotp !== undefined;
      next.outside = outside;
      if (restored.handles !== undefined) {
        const curHandles = new Set(current?.handles ?? []);
        next.handles = outside ? restored.handles.filter(h => curHandles.has(h)) : [];
      }
      // Top-level (pausedUntil, level, wrong) is one ordered limiter tuple — pick the stricter tuple as a whole
      // rather than componentwise Math.max (so a paused current state never inherits an older wrong count).
      const rPaused = restored.pausedUntil ?? 0, cPaused = current?.pausedUntil ?? 0;
      const rLevel = restored.level ?? 0, cLevel = current?.level ?? 0;
      const rWrong = restored.wrong ?? 0, cWrong = current?.wrong ?? 0;
      const pickCurrent = cPaused !== rPaused ? cPaused > rPaused
        : cLevel !== rLevel ? cLevel > rLevel
        : cWrong > rWrong;
      if (pickCurrent) {
        next.pausedUntil = cPaused;
        next.level = cLevel;
        next.wrong = cWrong;
      }
      // Fold current.retired collision windows into holdUntil so code-only sign-in stays refused until every
      // removed/replaced app's collision window from `current` has elapsed without importing newer secrets.
      const retiredUntil = Math.max(0, ...(current?.retired ?? []).map(r => r.until));
      const holdUntil = Math.max(restored.holdUntil ?? 0, current?.holdUntil ?? 0, retiredUntil);
      if (holdUntil > 0) next.holdUntil = holdUntil;
      const signin = stricterLim(restored.signin, current?.signin);
      if (signin) next.signin = signin;
      if (restored.idents || current?.idents) {
        const merged: Array<[string, TotpLim]> = [];
        const keys = new Set([...Object.keys(restored.idents ?? {}), ...Object.keys(current?.idents ?? {})]);
        for (const k of keys) {
          const rLim = restored.idents && Object.hasOwn(restored.idents, k) ? restored.idents[k] : undefined;
          const cLim = current?.idents && Object.hasOwn(current.idents, k) ? current.idents[k] : undefined;
          const keptLim = stricterLim(rLim, cLim);
          if (keptLim) merged.push([k, keptLim]);
        }
        if (merged.length > SIGNIN_IDENT_MAX) {
          merged.sort(([, a], [, b]) => (b.pausedUntil - a.pausedUntil) || (b.level - a.level) || (b.wrong - a.wrong) || (b.at - a.at));
          merged.length = SIGNIN_IDENT_MAX;
        }
        const idents: Record<string, TotpLim> = Object.create(null) as Record<string, TotpLim>;
        for (const [k, l] of merged) idents[k] = l;
        if (merged.length) next.idents = idents;
      }
      if (JSON.stringify(next) !== JSON.stringify(restored)) {
        write(join(home, WEB_REMOTE_ACCESS_FILE), JSON.stringify(next));
      }
      result.webRemoteAccess = { restored: total, kept, outside };
    }
  } catch (err) {
    if (!(err instanceof Unsure)) throw err;
    rmSync(join(home, WEB_REMOTE_ACCESS_FILE), { force: true });
    result.failedClosed.push(err.message);
  }

  // One-way: a host session made since the snapshot keeps the first-install code withdrawn.
  if (!markerPresent(join(home, HOST_AUTHORIZED_FILE)) && markerPresent(join(asideDir, HOST_AUTHORIZED_FILE))) {
    let text = `${now().toISOString()}\n`;
    try { const t = readFileSync(join(asideDir, HOST_AUTHORIZED_FILE), "utf8"); if (t.length <= 64) text = t; } catch { /* the closed side: a fresh marker */ }
    write(join(home, HOST_AUTHORIZED_FILE), text);
    result.hostAuthorizedCarried = true;
  }
  return result;
}
