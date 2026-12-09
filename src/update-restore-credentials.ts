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

  // One-way: a host session made since the snapshot keeps the first-install code withdrawn.
  if (!markerPresent(join(home, HOST_AUTHORIZED_FILE)) && markerPresent(join(asideDir, HOST_AUTHORIZED_FILE))) {
    let text = `${now().toISOString()}\n`;
    try { const t = readFileSync(join(asideDir, HOST_AUTHORIZED_FILE), "utf8"); if (t.length <= 64) text = t; } catch { /* the closed side: a fresh marker */ }
    write(join(home, HOST_AUTHORIZED_FILE), text);
    result.hostAuthorizedCarried = true;
  }
  return result;
}
