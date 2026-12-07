/**
 * AgEnD connectors, S-338 (docs/design/agend-connector.md §4.1 "Where things are kept", "Secret handling rules"): the
 * gateway's own secret file.
 *
 * - Its own file under the Fleet's home (`connectors/connector-secrets.json`), written with the secret store's atomic,
 *   owner-only writer. NOT the Fleet's `.env`: the Fleet loads that into its own process.env at startup, and every
 *   launch that inherits the Fleet's environment (a new tmux server included) would carry it to the CLIs. No general
 *   loader reads this file.
 * - Write-only from the outside: values go in (`save`), names come out (`saved`). Only the gateway's own start or
 *   request for that one server reads a value (`envFor`, `headersFor`, card S2), and `valuesFor` feeds removal.
 * - A web-address server's headers are bound to the origin (scheme, host, port) saved with them: a different origin
 *   gets none, and `reconcile` clears them when the address moves.
 * - No error, message or return value of this module carries a secret value.
 */
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SecretStore, type SecretStoreOptions } from "./secret-store.js";
import { connectorIdProblem, connectorOrigin, declaredSecrets, envNameProblem, headerNameProblem, type ConnectorServerConfig } from "./connector-registry.js";

export type ConnectorSecretKind = "env" | "header";
interface ServerSecrets { origin?: string; env: Record<string, string>; headers: Record<string, string> }
interface SecretFile { version: 1; servers: Record<string, ServerSecrets> }

/** Shorter values would be removed from ordinary text everywhere they are echoed (removeSecretValues). */
export const CONNECTOR_SECRET_MIN = 8;
const CONNECTOR_SECRET_MAX = 8192;
const MAX_FILE = 1024 * 1024;

export class ConnectorSecretError extends Error {
  constructor(message: string) { super(message); this.name = "ConnectorSecretError"; }
}

/** S-340: what is wrong with a secret value (Settings checks a typed one before holding it), or null. Never echoes it. */
export function connectorSecretValueProblem(value: unknown): string | null {
  if (typeof value !== "string" || value.length < CONNECTOR_SECRET_MIN || value.length > CONNECTOR_SECRET_MAX || /[\r\n\0]/.test(value) || value.trim() !== value) {
    return `a secret value must be one line of ${CONNECTOR_SECRET_MIN} to ${CONNECTOR_SECRET_MAX} characters, without surrounding spaces`;
  }
  return null;
}

export function connectorSecretsPath(dataDir: string): string { return join(dataDir, "connectors", "connector-secrets.json"); }

const own = <T>(): Record<string, T> => Object.create(null) as Record<string, T>;
const fold = (kind: ConnectorSecretKind, name: string) => kind === "header" ? name.toLowerCase() : name;

export class ConnectorSecrets {
  readonly path: string;
  private readonly store: SecretStore;

  constructor(dataDir: string, opts: SecretStoreOptions = {}) {
    this.path = connectorSecretsPath(dataDir);
    this.store = new SecretStore(this.path, new Set(), opts);
  }

  private read(): SecretFile {
    let text: string;
    try {
      const stat = lstatSync(this.path);
      if (!stat.isFile()) throw new ConnectorSecretError("connector secret file is not a regular file");
      if (stat.size > MAX_FILE) throw new ConnectorSecretError("connector secret file is too large");
      text = readFileSync(this.path, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, servers: own() };
      if (err instanceof ConnectorSecretError) throw err;
      throw new ConnectorSecretError("connector secret file could not be read");
    }
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch { throw new ConnectorSecretError("connector secret file is damaged"); }
    const servers = own<ServerSecrets>();
    const raw = (parsed as { servers?: unknown })?.servers;
    if (raw && typeof raw === "object") {
      for (const [id, entry] of Object.entries(raw as Record<string, unknown>)) {
        if (connectorIdProblem(id) || !entry || typeof entry !== "object") continue;
        const e = entry as Record<string, unknown>, env = own<string>(), headers = own<string>();
        for (const [k, v] of Object.entries((e.env ?? {}) as Record<string, unknown>)) if (typeof v === "string") env[k] = v;
        for (const [k, v] of Object.entries((e.headers ?? {}) as Record<string, unknown>)) if (typeof v === "string") headers[k] = v;
        servers[id] = { ...(typeof e.origin === "string" ? { origin: e.origin } : {}), env, headers };
      }
    }
    return { version: 1, servers };
  }

  private write(file: SecretFile): void {
    for (const [id, entry] of Object.entries(file.servers)) {
      if (!Object.keys(entry.env).length && !Object.keys(entry.headers).length) delete file.servers[id];
    }
    try { this.store.replace(JSON.stringify(file) + "\n"); }
    catch (err) { throw new ConnectorSecretError(err instanceof Error && /symlink/.test(err.message) ? "connector secret file must not be a symlink" : "connector secret file could not be written"); }
  }

  /**
   * Write one secret of server `id`. The name must be one the definition declares (secret_env / secret_headers); a
   * header binds the server's credentials to the definition's current origin, and a stale origin's headers go first.
   */
  save(id: string, def: ConnectorServerConfig, kind: ConnectorSecretKind, name: string, value: string): void {
    if (connectorIdProblem(id)) throw new ConnectorSecretError("server id is not valid");
    const declared = declaredSecrets(def)[kind === "env" ? "env" : "headers"].map(n => fold(kind, n));
    if ((kind === "env" ? envNameProblem(name) : headerNameProblem(name)) || !declared.includes(fold(kind, name))) {
      throw new ConnectorSecretError(`this server declares no secret ${kind === "env" ? "variable" : "header"} by that name`);
    }
    const problem = connectorSecretValueProblem(value);
    if (problem) throw new ConnectorSecretError(problem);
    const file = this.read();
    const entry = file.servers[id] ?? { env: own<string>(), headers: own<string>() };
    if (kind === "header") {
      if (def.type !== "http") throw new ConnectorSecretError("only a web-address server takes a secret header");
      const origin = connectorOrigin(def.url);
      if (!origin) throw new ConnectorSecretError("the server's address is not usable");
      if (entry.origin !== origin) { entry.headers = own<string>(); entry.origin = origin; }
      for (const key of Object.keys(entry.headers)) if (key.toLowerCase() === name.toLowerCase()) delete entry.headers[key];
      entry.headers[name] = value;
    } else {
      if (def.type !== "stdio") throw new ConnectorSecretError("only a command server takes a secret variable");
      entry.env[name] = value;
    }
    file.servers[id] = entry;
    this.write(file);
  }

  /** Remove one secret; false when nothing was saved under that name. */
  remove(id: string, kind: ConnectorSecretKind, name: string): boolean {
    const file = this.read(), entry = file.servers[id];
    if (!entry) return false;
    const map = kind === "env" ? entry.env : entry.headers;
    const key = Object.keys(map).find(k => fold(kind, k) === fold(kind, name));
    if (key === undefined) return false;
    delete map[key];
    this.write(file);
    return true;
  }

  /** Remove every secret of a server (it was deleted). */
  removeServer(id: string): boolean {
    const file = this.read();
    if (!file.servers[id]) return false;
    delete file.servers[id];
    this.write(file);
    return true;
  }

  /**
   * After a definition changes (or is deleted: `def` undefined): drop what it no longer declares, and every header when
   * its address moved to another origin (§4.1: "Changing the address clears the saved credentials").
   */
  reconcile(id: string, def: ConnectorServerConfig | undefined): { cleared: string[] } {
    const file = this.read(), entry = file.servers[id];
    if (!entry) return { cleared: [] };
    if (!def) { this.removeServer(id); return { cleared: [...Object.keys(entry.env), ...Object.keys(entry.headers)] }; }
    const declared = declaredSecrets(def), cleared: string[] = [];
    const envNames = new Set(declared.env), headerNames = new Set(declared.headers.map(n => n.toLowerCase()));
    const origin = def.type === "http" ? connectorOrigin(def.url) : null;
    for (const key of Object.keys(entry.env)) if (!envNames.has(key)) { delete entry.env[key]; cleared.push(key); }
    for (const key of Object.keys(entry.headers)) {
      if (!headerNames.has(key.toLowerCase()) || origin === null || entry.origin !== origin) { delete entry.headers[key]; cleared.push(key); }
    }
    if (!Object.keys(entry.headers).length) delete entry.origin;
    if (cleared.length) this.write(file);
    return { cleared };
  }

  /** The names saved for a server: what Settings shows ("Saved · Replace"). Never a value. */
  saved(id: string): { env: string[]; headers: string[] } {
    const entry = this.read().servers[id];
    return { env: Object.keys(entry?.env ?? {}), headers: Object.keys(entry?.headers ?? {}) };
  }

  /** Card S2: the secret variables for starting this one server's process, and nothing else. */
  envFor(id: string, def: ConnectorServerConfig): Record<string, string> {
    if (def.type !== "stdio") return {};
    const entry = this.read().servers[id], out: Record<string, string> = {};
    for (const name of def.secret_env ?? []) if (entry && Object.hasOwn(entry.env, name)) out[name] = entry.env[name]!;
    return out;
  }

  /** Card S2: the secret headers for one request to `requestUrl`; none when its origin is not the one they were saved for. */
  headersFor(id: string, def: ConnectorServerConfig, requestUrl: string): Record<string, string> {
    if (def.type !== "http") return {};
    const entry = this.read().servers[id], origin = connectorOrigin(requestUrl);
    if (!entry?.origin || origin === null || entry.origin !== origin || connectorOrigin(def.url) !== origin) return {};
    const declared = new Set((def.secret_headers ?? []).map(n => n.toLowerCase())), out: Record<string, string> = {};
    for (const [name, value] of Object.entries(entry.headers)) if (declared.has(name.toLowerCase())) out[name] = value;
    return out;
  }

  /** Every saved value of a server, for removeSecretValues. Gateway-internal. */
  valuesFor(id: string): string[] {
    const entry = this.read().servers[id];
    return entry ? [...Object.values(entry.env), ...Object.values(entry.headers)] : [];
  }
}

/** What replaces a removed secret value. */
export const REMOVED_SECRET = "[removed]";

/** The forms a value can be echoed in: as written, URL-encoded (both ways), and escaped inside a JSON string. */
function secretForms(values: readonly string[]): string[] {
  const forms = new Set<string>();
  for (const value of values) {
    if (typeof value !== "string" || value.length < CONNECTOR_SECRET_MIN) continue;
    forms.add(value);
    forms.add(encodeURIComponent(value));
    forms.add(encodeURI(value));
    forms.add(JSON.stringify(value).slice(1, -1));
  }
  return [...forms].sort((a, b) => b.length - a.length);
}

/**
 * §4.1 "What a server sends back": remove every given secret value from a string or a JSON-shaped value (strings and
 * object keys, deeply). `values` are the server's saved ones plus any typed or imported in a form and not yet saved.
 */
export function removeSecretValues<T>(value: T, values: readonly string[]): { value: T; removed: boolean } {
  const forms = secretForms(values);
  if (!forms.length) return { value, removed: false };
  let removed = false;
  const text = (s: string): string => {
    let out = s;
    for (const form of forms) if (out.includes(form)) { out = out.split(form).join(REMOVED_SECRET); removed = true; }
    return out;
  };
  const walk = (v: unknown, depth: number): unknown => {
    if (depth > 64) return null;
    if (typeof v === "string") return text(v);
    if (Array.isArray(v)) return v.map(item => walk(item, depth + 1));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, item]) => [text(k), walk(item, depth + 1)]));
    return v;
  };
  const result = walk(value, 0) as T;
  return { value: result, removed };
}
