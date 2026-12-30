/**
 * AgEnD connectors, S-338 (docs/design/agend-connector.md §4.1, §10.1 S1): the registry of MCP servers an administrator
 * sets up once in `fleet.yaml` (`mcp_servers.<id>`), and which agents use them (`instances.<name>.mcp_servers`,
 * `defaults.mcp_servers`).
 *
 * A definition holds the command or address, plain settings, and the NAMES of its secrets only. Secret values are
 * written through connector-secrets.ts into the gateway's own file and never appear here. Secrets travel only as an
 * environment variable of the server's own process or a header of a request to its own address: there is no field for
 * a secret command argument or query value, and an address that carries any secret must be https (loopback aside).
 *
 * Pure: no filesystem, so config-validator.ts and the Settings API can both use it.
 */

/** Runs a command (stdio). `env` is plain settings; `secret_env` names variables whose values are secret. */
export interface ConnectorStdioServer {
  type: "stdio";
  display_name?: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
  secret_env?: string[];
}
/** A web address (Streamable HTTP). `headers` is plain settings; `secret_headers` names headers whose values are secret. */
export interface ConnectorHttpServer {
  type: "http";
  display_name?: string;
  url: string;
  headers?: Record<string, string>;
  secret_headers?: string[];
}
export type ConnectorServerConfig = ConnectorStdioServer | ConnectorHttpServer;

/**
 * A server id is the prefix of its tools' names (`<id>_<tool>`): the rule the Windows panes need, and no `__`, because
 * Grok keys catalog tools as `server__tool` with exactly one `__`. A trailing `_` would make `<id>_<tool>` hold one.
 */
export const CONNECTOR_ID = /^[a-z][a-z0-9_]{0,63}$/;
export function connectorIdProblem(id: string): string | null {
  if (!CONNECTOR_ID.test(id)) return "must start with a lowercase letter and use only a-z, 0-9 and _ (at most 64)";
  if (id.includes("__") || id.endsWith("_")) return "must not contain __ or end with _";
  return null;
}

export const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
/** RFC 9110 token. */
export const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/;
/** Set by AgEnD or by the HTTP stack; a server definition never sets them. */
const MANAGED_HEADERS = new Set(["host", "content-length", "transfer-encoding", "connection", "content-type", "accept",
  "mcp-session-id", "mcp-protocol-version", "cookie", "upgrade", "te", "trailer", "keep-alive", "proxy-authorization"]);
/** The connector's own variables and the loader's: a server's environment never sets them. */
const RESERVED_ENV = new Set(["PATH", "HOME", "NODE_OPTIONS", "LD_PRELOAD", "LD_LIBRARY_PATH", "DYLD_INSERT_LIBRARIES", "BASH_ENV", "ENV"]);
export const isReservedEnvName = (name: string): boolean => RESERVED_ENV.has(name) || /^AGEND_/i.test(name);
export const isManagedHeaderName = (name: string): boolean => MANAGED_HEADERS.has(name.toLowerCase());
export function envNameProblem(name: string): string | null {
  if (!ENV_NAME.test(name)) return "is not a valid environment variable name";
  if (isReservedEnvName(name)) return "is reserved";
  return null;
}
export function headerNameProblem(name: string): string | null {
  if (!HEADER_NAME.test(name)) return "is not a valid header name";
  if (isManagedHeaderName(name)) return "is set by AgEnD";
  return null;
}
const PLAIN_VALUE = /^[^\r\n\0]*$/;
const MAX_PLAIN = 4096;

/** The loopback exception (§4.1): http is accepted for a secret only on this computer itself. */
export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return host === "localhost" || host === "::1" || /^127(?:\.\d{1,3}){3}$/.test(host);
}

/** The origin a web-address server's credentials are bound to (scheme, host, port), or null for an unusable address. */
export function connectorOrigin(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null;
  } catch { return null; }
}

/** What is wrong with an address. Never echoes the address: it may carry a credential (userinfo). */
export function connectorUrlProblem(url: string, hasSecrets: boolean): string | null {
  let u: URL;
  try { u = new URL(url); } catch { return "must be a full web address"; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return "must start with https://";
  if (u.username || u.password) return "must not carry a user or password; put the credential in a secret header";
  if (u.hash) return "must not have a #fragment";
  if (u.protocol === "http:" && hasSecrets && !isLoopbackHost(u.hostname)) return "must use https:// when the server has a secret (http:// only on the AgEnD computer)";
  return null;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const KNOWN = { stdio: new Set(["type", "display_name", "command", "args", "env", "secret_env"]), http: new Set(["type", "display_name", "url", "headers", "secret_headers"]) };

export interface ConnectorProblem { path: string; message: string; warning?: boolean }

function namesProblems(value: unknown, path: string, check: (name: string) => string | null, fold: (n: string) => string): ConnectorProblem[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return [{ path, message: "must be a list of names" }];
  const out: ConnectorProblem[] = [], seen = new Set<string>();
  value.forEach((name, i) => {
    if (typeof name !== "string") { out.push({ path: `${path}[${i}]`, message: "must be a name" }); return; }
    const problem = check(name);
    if (problem) out.push({ path: `${path}[${i}]`, message: problem });
    if (seen.has(fold(name))) out.push({ path: `${path}[${i}]`, message: "is listed twice" });
    seen.add(fold(name));
  });
  return out;
}
function plainMapProblems(value: unknown, path: string, check: (name: string) => string | null): ConnectorProblem[] {
  if (value === undefined) return [];
  if (!isObj(value)) return [{ path, message: "must be a mapping of names to values" }];
  const out: ConnectorProblem[] = [];
  for (const [name, v] of Object.entries(value)) {
    const problem = check(name);
    if (problem) out.push({ path: `${path}.${name}`, message: problem });
    if (typeof v !== "string" || !PLAIN_VALUE.test(v) || v.length > MAX_PLAIN) out.push({ path: `${path}.${name}`, message: "must be a single-line text value" });
  }
  return out;
}

/** Problems with one server definition. Messages never contain a value from the definition. */
export function connectorServerProblems(id: string, def: unknown, base = `mcp_servers.${id}`): ConnectorProblem[] {
  const out: ConnectorProblem[] = [];
  const idProblem = connectorIdProblem(id);
  if (idProblem) out.push({ path: base, message: `server id ${idProblem}` });
  if (!isObj(def)) return [...out, { path: base, message: "must be a mapping with type stdio or http" }];
  if (def.type !== "stdio" && def.type !== "http") return [...out, { path: `${base}.type`, message: "must be stdio or http" }];
  for (const key of Object.keys(def)) if (!KNOWN[def.type].has(key)) out.push({ path: `${base}.${key}`, message: `is not a ${def.type} server setting — ignored`, warning: true });
  if (def.display_name !== undefined && (typeof def.display_name !== "string" || !def.display_name.trim() || def.display_name.length > 64 || !PLAIN_VALUE.test(def.display_name))) out.push({ path: `${base}.display_name`, message: "must be one line of at most 64 characters" });
  if (def.type === "stdio") {
    if (typeof def.command !== "string" || !def.command.trim() || !PLAIN_VALUE.test(def.command)) out.push({ path: `${base}.command`, message: "must be a command" });
    if (def.args !== undefined && (!Array.isArray(def.args) || !def.args.every(a => typeof a === "string" && PLAIN_VALUE.test(a) && a.length <= MAX_PLAIN))) out.push({ path: `${base}.args`, message: "must be a list of single-line arguments" });
    out.push(...plainMapProblems(def.env, `${base}.env`, envNameProblem));
    out.push(...namesProblems(def.secret_env, `${base}.secret_env`, envNameProblem, n => n));
    if (isObj(def.env) && Array.isArray(def.secret_env)) for (const name of def.secret_env) if (typeof name === "string" && Object.hasOwn(def.env, name)) out.push({ path: `${base}.env.${name}`, message: "is also a secret: keep it in one place" });
  } else {
    const secrets = Array.isArray(def.secret_headers) && def.secret_headers.length > 0;
    if (typeof def.url !== "string") out.push({ path: `${base}.url`, message: "must be a web address" });
    else { const problem = connectorUrlProblem(def.url, secrets); if (problem) out.push({ path: `${base}.url`, message: problem }); }
    out.push(...plainMapProblems(def.headers, `${base}.headers`, headerNameProblem));
    out.push(...namesProblems(def.secret_headers, `${base}.secret_headers`, headerNameProblem, n => n.toLowerCase()));
    if (isObj(def.headers) && Array.isArray(def.secret_headers)) {
      const secret = new Set(def.secret_headers.filter((n): n is string => typeof n === "string").map(n => n.toLowerCase()));
      for (const name of Object.keys(def.headers)) if (secret.has(name.toLowerCase())) out.push({ path: `${base}.headers.${name}`, message: "is also a secret: keep it in one place" });
    }
  }
  return out;
}

function selectionProblems(value: unknown, path: string, ids: ReadonlySet<string>): ConnectorProblem[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return [{ path, message: "must be a list of server ids from mcp_servers" }];
  const out: ConnectorProblem[] = [], seen = new Set<string>();
  value.forEach((id, i) => {
    if (typeof id !== "string" || !ids.has(id)) out.push({ path: `${path}[${i}]`, message: "names no server in mcp_servers" });
    else if (seen.has(id)) out.push({ path: `${path}[${i}]`, message: "is listed twice" });
    if (typeof id === "string") seen.add(id);
  });
  return out;
}

/** Everything `validateFleetConfig` reports for connectors: the registry and every agent's and the default's selection. */
export function connectorConfigProblems(config: unknown): ConnectorProblem[] {
  if (!isObj(config)) return [];
  const out: ConnectorProblem[] = [];
  const servers = config.mcp_servers;
  let ids = new Set<string>();
  if (servers !== undefined) {
    if (!isObj(servers)) out.push({ path: "mcp_servers", message: "must be a mapping of server ids to servers" });
    else {
      for (const [id, def] of Object.entries(servers)) out.push(...connectorServerProblems(id, def));
      ids = new Set(Object.keys(servers));
    }
  }
  if (isObj(config.defaults)) {
    out.push(...selectionProblems(config.defaults.mcp_servers, "defaults.mcp_servers", ids));
    if (config.defaults.only_agend_connectors !== undefined && typeof config.defaults.only_agend_connectors !== "boolean") {
      out.push({ path: "defaults.only_agend_connectors", message: "must be true or false" });
    }
  }
  if (isObj(config.instances)) {
    for (const [name, inst] of Object.entries(config.instances)) {
      if (!isObj(inst)) continue;
      out.push(...selectionProblems(inst.mcp_servers, `instances.${name}.mcp_servers`, ids));
      // S-341: "Only AgEnD connectors".
      if (inst.only_agend_connectors !== undefined && typeof inst.only_agend_connectors !== "boolean") {
        out.push({ path: `instances.${name}.only_agend_connectors`, message: "must be true or false" });
      }
      // S-339 (C7): off unless exactly true.
      if (inst.mcp_servers_in_hub_answers !== undefined && typeof inst.mcp_servers_in_hub_answers !== "boolean") {
        out.push({ path: `instances.${name}.mcp_servers_in_hub_answers`, message: "must be true or false" });
      }
    }
  }
  return out;
}

/** The loader's view: the definitions that validate (the validator reports the rest), normalized to their known keys. */
export function connectorServersFromRaw(raw: unknown): Record<string, ConnectorServerConfig> | undefined {
  if (!isObj(raw)) return undefined;
  const out: Record<string, ConnectorServerConfig> = Object.create(null);
  for (const [id, def] of Object.entries(raw)) {
    if (connectorServerProblems(id, def).some(p => !p.warning) || !isObj(def)) continue;
    const known = KNOWN[def.type as "stdio" | "http"];
    out[id] = Object.fromEntries(Object.entries(def).filter(([key]) => known.has(key))) as unknown as ConnectorServerConfig;
  }
  return out;
}

/** The ids an agent uses: its own list, else the fleet default's (the loader merges `defaults` in), only ids that exist. */
export function connectorServersFor(config: { mcp_servers?: Record<string, ConnectorServerConfig>; instances?: Record<string, { mcp_servers?: string[] }> }, instance: string): string[] {
  const chosen = config.instances?.[instance]?.mcp_servers ?? [];
  const servers = config.mcp_servers ?? {};
  return [...new Set(chosen)].filter(id => Object.hasOwn(servers, id));
}

/**
 * S-339: the servers `instance` uses, from fleet.yaml as parsed and not yet loaded (the agent's connector reads the file
 * itself, as it reads the dashboard switches): its own list, else `defaults.mcp_servers`, only ids defined and valid.
 */
export function connectorSelectionFromRaw(raw: unknown, instance: string): { servers: Record<string, ConnectorServerConfig>; ids: string[] } {
  const config = isObj(raw) ? raw : {};
  const servers = connectorServersFromRaw(config.mcp_servers) ?? Object.create(null) as Record<string, ConnectorServerConfig>;
  const own = isObj(config.instances) && Object.hasOwn(config.instances, instance) && isObj(config.instances[instance]) ? config.instances[instance].mcp_servers : undefined;
  const fallback = isObj(config.defaults) ? config.defaults.mcp_servers : undefined;
  const chosen = Array.isArray(own) ? own : Array.isArray(fallback) ? fallback : [];
  const ids = [...new Set(chosen.filter((id): id is string => typeof id === "string"))].filter(id => Object.hasOwn(servers, id));
  return { servers, ids };
}

/** The secret names a definition declares, by where each travels. */
export function declaredSecrets(def: ConnectorServerConfig): { env: string[]; headers: string[] } {
  return def.type === "stdio" ? { env: [...(def.secret_env ?? [])], headers: [] } : { env: [], headers: [...(def.secret_headers ?? [])] };
}
