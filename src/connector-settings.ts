/**
 * AgEnD connectors, S-340 (docs/design/agend-connector.md §4.1, §10.1 S3, §11 C7/C17/C24/C25): Settings → AgEnD
 * connectors, the Fleet side.
 *
 * - What changes `fleet.yaml` (a server added, changed or removed; which agents use it; the Fleet default; accepting a
 *   changed tool list) is a held Settings change like every other Fleet setting: `plan` gives the confirmation its
 *   summary and fingerprint, and the confirmed replay commits the same plan.
 * - A held change is replayed from its stored body, so no secret value ever travels in one. A typed value is held here
 *   first (`stage`), in memory, for this browser session only, for 15 minutes; the change names it by an opaque id.
 * - Bringing a server in from an AI tool's settings (C25): a value is opaque until it is marked Plain. M-4243: the
 *   preview shows, as Plain from the start, only a value that is plainly not a key (`importValueClass`: a number or
 *   switch word, a flag, a package and version, an https address of lowercase words with no query); every other value is
 *   given by name and position only, those that look like a key said so, and shown only when marked Plain. An opaque
 *   environment value or header becomes a secret; an opaque argument or query value stops the import.
 * - Test starts a saved server once and reads its tools. The first list is recorded at once; a list that differs from
 *   the recording is shown and recorded only through a held review (C15).
 * - No response, error or summary of this module carries a secret value.
 */
import { randomBytes } from "node:crypto";
import { connectorIdProblem, connectorServerProblems, declaredSecrets, envNameProblem, isLoopbackHost, isManagedHeaderName, isReservedEnvName, type ConnectorServerConfig } from "./connector-registry.js";
import { CONNECTOR_SECRET_MIN, ConnectorSecrets, connectorSecretValueProblem, type ConnectorSecretKind } from "./connector-secrets.js";
import { CONNECTOR_START_MS, openConnectorSession, type ConnectorOpen } from "./connector-gateway.js";
import { ConnectorToolsError, liveConnectorTools, readConnectorTools, recordConnectorTools, removeConnectorTools } from "./connector-tools.js";
import type { ImportedConnector } from "./connector-import.js";
import { settingsDisplay } from "./settings-change.js";
import { translatedSummary, type SettingsSummaryLine } from "./settings-summary.js";
import type { FleetConfig, RawFleetConfig } from "./types.js";

export const CONNECTOR_STAGE_TTL_MS = 15 * 60_000;
const MAX_STAGED = 256;

export class ConnectorSettingsError extends Error {
  /** `code` is what the page shows words for; `problems` name settings paths and never carry a value. */
  constructor(readonly status: number, readonly code: string, readonly problems: string[] = []) { super(code); this.name = "ConnectorSettingsError"; }
}

export interface ConnectorSettingsDeps {
  dataDir: string;
  config(): FleetConfig | null;
  raw(): RawFleetConfig;
  secrets?: ConnectorSecrets;
  open?: ConnectorOpen;
  /** The gateway's C15 state: the server is refused until its changed tools are reviewed. */
  toolsChanged?(id: string): boolean;
  /** The servers found in the AI tools' own settings (connector-import.ts), values included. Server-side only. */
  imports?(): ImportedConnector[];
  /** M-4892: warn logger for connector storage warnings (never receives secret or setting values). */
  logger?: { warn(fields: Record<string, unknown>, message: string): void };
  now?(): number;
  startMs?: number;
}

type StagedItem = { kind: "secret"; value: string } | { kind: "import"; server: ImportedConnector };
type Staged = { binding: string; expires: number } & StagedItem;

/**
 * A position of an imported server's value, as the preview names it. M-4243: `value` only for one that is plainly not a
 * key (it starts Plain); `key_like` for one that looks like a key. M-4892: `extractable_header` for an `mcp-remote --header`
 * argument whose value can be moved into an AgEnD-held secret environment variable (never carries the value itself).
 */
export interface ImportPosition {
  key: string;
  where: "env" | "header" | "arg" | "query";
  name: string;
  value?: string;
  key_like?: true;
  extractable_header?: { header: string; env_name: string };
}

/** Known key and token shapes: provider prefixes, an auth scheme, a JWT. */
const KEY_PREFIX = new RegExp([
  String.raw`^(?:sk|pk|rk)[-_][\w-]{8,}`, String.raw`^gh[pousr]_\w{20,}`, "^github_pat_", "^glpat-", "^glrt-", "^gldt-", "^xox[abprs]-", String.raw`^xoxe\.`,
  "^xapp-", String.raw`^npm_\w{20,}`, "^pypi-", String.raw`^hf_\w{20,}`, "^(?:AKIA|ASIA)[A-Z0-9]{16}", String.raw`^AIza[\w-]{20,}`, String.raw`^ya29\.`,
  "^shpat_", "^whsec_", String.raw`^SG\.[\w-]{10,}`, "^lin_api_", "^ntn_", "^secret_", "^GOCSPX-", "^figd_", "^sbp_", "^dop_v1_", "^pplx-", "^gsk_",
  "^tvly-", String.raw`^fc-[\w-]{16,}`, "^r8_", "^PMAK-", "^ATATT", String.raw`^(?:[Bb]earer|[Bb]asic|[Tt]oken)\s`, String.raw`^eyJ[\w-]+\.`,
].join("|"));
/** A long run of key characters mixing letters and digits: what a generated key looks like. */
function keyLike(value: string): boolean {
  if (KEY_PREFIX.test(value)) return true;
  return /^[\w+/=.~-]{16,}$/.test(value) && /[A-Za-z]/.test(value) && /\d/.test(value);
}
/** Fable on #4961: a value whose name (its variable, header, query name, or the flag before it) says it is secret. */
const SECRET_NAME = /key|token|secret|pass|pwd|auth|cred|session|cookie|private|signature|(?:^|[_-])(?:pin|otp|pw)(?:$|[_-])/i;
/** Short values that are settings, not secrets: a number, a switch word, a transport or log level. */
const SHORT_PLAIN = /^(?:\d{1,7}|true|false|yes|no|on|off|none|null|auto|stdio|sse|http|debug|info|warn|warning|error|trace)$/i;
/** `-y`, `--stdio`, `--read-only-mode`: a one-letter flag, or a lowercase word flag. */
const FLAG = /^(?:-[A-Za-z]|--[a-z][a-z0-9]*(?:-[a-z0-9]+)*)$/;
/** A package and its version: npm `name@1.2.3`, `@scope/name@latest`, a scoped name alone; Python `name==1.2`. */
const VERSION = String.raw`(?:\d{1,6}(?:\.\d{1,6}){0,3}(?:-[0-9a-z]+(?:\.[0-9a-z]+)*)?|latest|next|beta|alpha|canary|rc|stable|dev|experimental|insiders)`;
const PACKAGE_NAME = "[a-z0-9][a-z0-9._-]*";
const PACKAGE = new RegExp(`^(?:@${PACKAGE_NAME}/${PACKAGE_NAME}(?:@${VERSION})?|${PACKAGE_NAME}@${VERSION}|${PACKAGE_NAME}==\\d{1,6}(?:\\.\\d{1,6}){0,3})$`);
/** A package whose name parts don't look like a key (`a1b2c3d4e5f6g7h8==1` is not a package). */
function plainPackage(value: string): boolean {
  return PACKAGE.test(value) && !value.replace(/(?:@|==)[^@/]*$/, "").split("/").some(part => keyLike(part.replace(/^@/, "")));
}
/**
 * A part of an address's host or path that reads as words: lowercase pieces joined by - _ or ., none longer than 16
 * characters, and none of 8 or more mixing letters and digits (Fable on #4961: /k/a1b2c3d4e5f6 is a token, not a word).
 * v1, mcp, sse, 2025-03-26 and server-name read as words.
 */
function words(part: string): boolean {
  return /^[a-z0-9]+(?:[-_.][a-z0-9]+)*$/.test(part)
    && part.split(/[-_.]/).every(piece => piece.length <= 16 && !(piece.length >= 8 && /[a-z]/.test(piece) && /\d/.test(piece)));
}

/**
 * M-4243: how the import preview treats one found value. "plain": shown and Plain from the start — a number or switch
 * word, a flag, a package and version, or an https address of lowercase words with no query, fragment or sign-in.
 * "key": looks like a key (kept hidden, said so). null: kept hidden until marked Plain. Fable on #4961: a false "plain"
 * would save a secret in clear text and show it on the confirmation card, so key shapes are checked first, and a value
 * whose `name` says it is secret (its variable, header or query name, or the flag before it) is never plain.
 */
export function importValueClass(value: string, name = ""): "plain" | "key" | null {
  if (/[\r\n\0]/.test(value)) return null;
  const flag = /^(--?[A-Za-z][\w-]*)=(.*)$/s.exec(value);
  if (flag) return importValueClass(flag[2]!, `${name} ${flag[1]}`);
  // A package's name and version can run long with digits (name==0.6.2); its narrow shape is checked first.
  if (KEY_PREFIX.test(value) || (keyLike(value) && !plainPackage(value))) return "key";
  // M-4892: NODE_TLS_REJECT_UNAUTHORIZED contains "AUTH" (UN-AUTH-ORIZED) but "0"/"1" is a boolean TLS flag, not a secret.
  if (name === "NODE_TLS_REJECT_UNAUTHORIZED" && (value === "0" || value === "1")) return "plain";
  if (SECRET_NAME.test(name)) return null;
  if (SHORT_PLAIN.test(value) || FLAG.test(value) || plainPackage(value)) return "plain";
  if (/^https:\/\//i.test(value)) {
    try {
      const u = new URL(value);
      if (u.search || u.hash || u.username || u.password) return null;
      const parts = u.pathname.split("/").filter(Boolean);
      if (parts.some(part => keyLike(decodeURIComponent(part)))) return "key";
      // The host as written: the parsed hostname is lowercased.
      const host = value.slice("https://".length).split(/[/?#]/)[0]!.replace(/:\d{1,5}$/, "");
      return host.split(".").every(words) && parts.every(words) ? "plain" : null;
    } catch { return null; }
  }
  return null;
}

export interface ConnectorPlan {
  summary: SettingsSummaryLine[];
  fingerprint: unknown;
  /**
   * Writes the change: `save` writes fleet.yaml (the pins are raw patches for agents that keep what they had). Absent
   * for a review, which reads the tools again first (`review`).
   */
  commit?(cfg: FleetConfig, save: (patches: RawPatch[]) => void): { warnings: string[] };
  /**
   * M-4291: this saves a stdio server whose run differs from the saved one — a new one, a change to anything but its
   * display name (command, arguments, environment …), or a key value typed or brought in — arbitrary code run as the
   * Fleet's account. Confirmed off the AgEnD computer, it posts the never-silent security Notice with its summary.
   */
  stdioCommand?: true;
}
type RawPatch = { path: Array<string | number>; value?: unknown; remove?: boolean };

const PATH = /^\/api\/settings\/connectors\/servers\/([^/]+)(\/agents|\/review)?$/;
const ROUTE_WITH_ID = /^\/api\/settings\/connectors\/servers\/[^/]+(\/agents|\/review|\/test)?$/;
/** M-4892: normalized route label for warn logs — never echoes raw user-typed server ids. */
export function connectorRouteLabel(method: string, path: string): string {
  const m = ROUTE_WITH_ID.exec(path);
  return `${method} ${m ? `/api/settings/connectors/servers/:id${m[1] ?? ""}` : path}`;
}
function decodeId(raw: string): string {
  try { return decodeURIComponent(raw); }
  catch { throw new ConnectorSettingsError(400, "server_id_invalid", ["id is not valid URL encoding"]); }
}
/** The held routes: what changes fleet.yaml or the recorded tools. */
export function isConnectorMutation(method: string, path: string): boolean {
  const m = PATH.exec(path);
  if (!m) return false;
  return m[2] === "/agents" ? method === "PUT" : m[2] === "/review" ? method === "POST" : method === "PUT" || method === "DELETE";
}

/** A value as one string, object keys in order: two definitions that run the same compare equal. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v) ?? "null";
}
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === "string");
const commandLine = (def: { command: string; args?: string[] }) => [def.command, ...(def.args ?? [])].map(a => /[\s"']/.test(a) ? JSON.stringify(a) : a).join(" ");

/** A server id from a name found in an AI tool's settings: what the add form starts with. */
export function suggestedConnectorId(name: string): string {
  let id = name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/_+/g, "_").replace(/^_+|_+$/g, "");
  if (!/^[a-z]/.test(id)) id = `mcp_${id}`.replace(/_+$/, "");
  return id.slice(0, 64).replace(/_+$/, "") || "mcp";
}

/** C24: an argument that names a place relative to where the server runs (a filesystem or git server, most likely). */
function namesPath(server: ImportedConnector): boolean {
  return (server.args ?? []).some(a => a === "." || a === ".." || /^(?:\.{1,2}[\\/]|[\\/~]|[A-Za-z]:[\\/])/.test(a));
}

/**
 * Query positions of an http URL. Unique parameter names keep `query:<name>`. Repeated names get one position per
 * occurrence (`query-at:<index>:<name>`) so a secret carried in a second occurrence cannot hide behind a plain first one (C25, M-4892).
 */
function queryPlaces(url: URL): Array<ImportPosition & { paramName: string }> {
  const entries = [...url.searchParams.entries()];
  const counts = new Map<string, number>();
  for (const [name] of entries) counts.set(name, (counts.get(name) ?? 0) + 1);
  const seen = new Map<string, number>();
  return entries.map(([paramName], index) => {
    const total = counts.get(paramName) ?? 1;
    if (total === 1) return { key: `query:${paramName}`, where: "query" as const, name: paramName, paramName };
    const ordinal = (seen.get(paramName) ?? 0) + 1;
    seen.set(paramName, ordinal);
    return { key: `query-at:${index}:${paramName}`, where: "query" as const, name: `${paramName} (${ordinal})`, paramName };
  });
}

/** M-4892: Option A — reserved env vars and AgEnD-managed headers skipped automatically during import. */
function skippedManagedNames(server: ImportedConnector): string[] {
  if (server.kind === "stdio") return Object.keys(server.env ?? {}).filter(isReservedEnvName);
  return Object.keys(server.headers ?? {}).filter(isManagedHeaderName);
}

const MCP_REMOTE_RUNNERS = new Set(["npx", "pnpx", "bunx", "npm", "pnpm", "yarn", "bun"]);
const MCP_REMOTE_PKG = /^mcp-remote(?:@[^\s/]+)?$/;
// Matches geelen/mcp-remote src/lib/header-command.ts:24 (`parseHeaderLine`) with a non-empty value.
const MCP_REMOTE_HEADER_LINE = /^([A-Za-z0-9_-]+):\s*(.+)$/;

/** Whether an imported stdio server invokes `mcp-remote` (which expands `${VAR}` in `--header` via substituteEnvVars). */
function isMcpRemoteCommand(server: ImportedConnector): boolean {
  if (server.kind !== "stdio" || !server.command) return false;
  const base = server.command.replace(/\\/g, "/").split("/").pop()?.toLowerCase().replace(/\.(?:cmd|exe|bat)$/, "") ?? "";
  if (base === "mcp-remote") return true;
  if (!MCP_REMOTE_RUNNERS.has(base)) return false;
  const args = server.args ?? [];
  const firstHeader = args.indexOf("--header");
  const searchEnd = firstHeader >= 0 ? firstHeader : args.length;
  for (let i = 0; i < searchEnd; i++) if (MCP_REMOTE_PKG.test(args[i]!)) return true;
  return false;
}

interface ExtractedHeaderArg { header: string; env_name: string; value: string }

/**
 * M-4892: detect `mcp-remote --header Name:Value` (and `Name: Value`) arguments carrying a secret-eligible value that
 * can be moved into an AgEnD-held env secret (`MCP_HEADER_<NAME>`) and rewritten to `Name:${MCP_HEADER_<NAME>}`.
 * Runs server-side only; values are never exposed in previews.
 */
function extractableHeaderArgs(server: ImportedConnector): Map<string, ExtractedHeaderArg> {
  const out = new Map<string, ExtractedHeaderArg>();
  if (!isMcpRemoteCommand(server)) return out;
  const usedUpper = new Set(Object.keys(server.env ?? {}).map(k => k.toUpperCase()));
  const args = server.args ?? [];
  for (let i = 0; i < args.length - 1; i++) {
    if (args[i] !== "--header") continue;
    const raw = args[i + 1]!;
    const key = `arg:${i + 2}`;
    i++; // consume the value arg so `--header --header` never double-matches
    if (/[\r\n\0]/.test(raw)) continue;
    const m = MCP_REMOTE_HEADER_LINE.exec(raw);
    if (!m) continue;
    const header = m[1]!, value = m[2]!;
    // Skip values already referencing an env variable or ineligible as an AgEnD secret.
    if (/\$\{[^}]+\}/.test(value) || connectorSecretValueProblem(value)) continue;
    const norm = header.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "VALUE";
    const base = `MCP_HEADER_${norm}`.slice(0, 120);
    let envName = base, suffix = 2;
    while (usedUpper.has(envName)) { envName = `${base.slice(0, 127 - String(suffix).length)}_${suffix}`; suffix++; }
    if (envNameProblem(envName)) continue;
    usedUpper.add(envName);
    out.set(key, { header, env_name: envName, value });
  }
  return out;
}

/** The positions of an imported server's values, in a stable order, each with what the preview may show of it. */
export function importPositions(server: ImportedConnector): ImportPosition[] {
  const args = server.kind === "stdio" ? server.args ?? [] : [];
  const extractable = extractableHeaderArgs(server);
  return importPlaces(server).map(p => {
    const ex = extractable.get(p.key);
    if (ex) {
      const kind = importValueClass(ex.value, ex.header);
      return {
        key: p.key, where: p.where, name: p.name,
        ...(kind === "key" ? { key_like: true as const } : {}),
        extractable_header: { header: ex.header, env_name: ex.env_name },
      };
    }
    // An argument is named by the flag before it (`--token abc`); any other value by its own name.
    const before = p.where === "arg" ? args[Number(p.name) - 2] : undefined;
    const name = p.where === "arg" ? (before !== undefined && /^--?[A-Za-z][\w-]*$/.test(before) ? before : "") : p.paramName ?? p.name;
    const value = importedValue(server, p.key), kind = value === undefined ? null : importValueClass(value, name);
    const out: ImportPosition = { key: p.key, where: p.where, name: p.name };
    return kind === "plain" ? { ...out, value: value! } : kind === "key" ? { ...out, key_like: true as const } : out;
  });
}
function importPlaces(server: ImportedConnector): Array<ImportPosition & { paramName?: string }> {
  const out: Array<ImportPosition & { paramName?: string }> = [];
  if (server.kind === "stdio") {
    (server.args ?? []).forEach((_, i) => out.push({ key: `arg:${i + 1}`, where: "arg", name: String(i + 1) }));
    for (const name of Object.keys(server.env ?? {})) if (!isReservedEnvName(name)) out.push({ key: `env:${name}`, where: "env", name });
  } else {
    try {
      out.push(...queryPlaces(new URL(server.url ?? "")));
    } catch { /* an unusable address is refused below */ }
    for (const name of Object.keys(server.headers ?? {})) if (!isManagedHeaderName(name)) out.push({ key: `header:${name}`, where: "header", name });
  }
  return out;
}

export class ConnectorSettings {
  readonly secrets: ConnectorSecrets;
  private readonly staged = new Map<string, Staged>();

  constructor(private readonly deps: ConnectorSettingsDeps) {
    this.secrets = deps.secrets ?? new ConnectorSecrets(deps.dataDir);
  }

  private now(): number { return this.deps.now?.() ?? Date.now(); }
  private prune(): void {
    const now = this.now();
    for (const [id, item] of this.staged) if (item.expires <= now) this.staged.delete(id);
  }
  private hold(binding: string, item: StagedItem): { id: string; expires_at: number } {
    this.prune();
    while (this.staged.size >= MAX_STAGED) this.staged.delete(this.staged.keys().next().value!);
    const id = `cs_${randomBytes(18).toString("base64url")}`, expires = this.now() + CONNECTOR_STAGE_TTL_MS;
    this.staged.set(id, { ...item, binding, expires } as Staged);
    return { id, expires_at: expires };
  }
  private take<K extends Staged["kind"]>(binding: string, id: unknown, kind: K): Extract<Staged, { kind: K }> {
    this.prune();
    const item = typeof id === "string" ? this.staged.get(id) : undefined;
    if (!item || item.kind !== kind || item.binding !== binding) throw new ConnectorSettingsError(409, kind === "secret" ? "staged_secret_expired" : "import_expired");
    return item as Extract<Staged, { kind: K }>;
  }

  /** Hold a typed secret value for one change of this session. */
  stage(binding: string, value: unknown): { staged_id: string; expires_at: number } {
    if (connectorSecretValueProblem(value)) throw new ConnectorSettingsError(400, "secret_value_invalid");
    const held = this.hold(binding, { kind: "secret", value: value as string });
    return { staged_id: held.id, expires_at: held.expires_at };
  }

  /** What Settings shows: servers with plain settings and the names of their secrets, and each agent's servers. */
  view(): Record<string, unknown> {
    const cfg = this.deps.config();
    const servers = cfg?.mcp_servers ?? {};
    const instances = cfg?.instances ?? {};
    const fleetDefault = new Set(cfg?.defaults?.mcp_servers ?? []);
    return {
      servers: Object.entries(servers).map(([id, def]) => {
        const declared = declaredSecrets(def), saved = this.secrets.saved(id);
        const names = def.type === "stdio" ? declared.env : declared.headers;
        const have = new Set((def.type === "stdio" ? saved.env : saved.headers).map(n => def.type === "stdio" ? n : n.toLowerCase()));
        const recorded = readConnectorTools(this.deps.dataDir, id);
        return {
          id, ...def,
          secrets: names.map(name => ({ name, saved: have.has(def.type === "stdio" ? name : name.toLowerCase()) })),
          tools: recorded ? { names: recorded.tools.map(t => t.name), recorded_at: recorded.recorded_at, echoed_secret: recorded.echoed_secret } : null,
          tools_changed: this.deps.toolsChanged?.(id) === true,
          fleet_default: fleetDefault.has(id),
          agents: Object.keys(instances).filter(name => (instances[name]?.mcp_servers ?? []).includes(id)),
          loopback_http: def.type === "http" && declared.headers.length > 0 && (() => { try { const u = new URL(def.url); return u.protocol === "http:" && isLoopbackHost(u.hostname); } catch { return false; } })(),
        };
      }),
      agents: Object.entries(instances).map(([name, inst]) => ({
        name, ...(inst.display_name ? { display_name: inst.display_name } : {}), backend: inst.backend ?? cfg?.defaults?.backend ?? "claude-code",
        servers: (inst.mcp_servers ?? []).filter(id => Object.hasOwn(servers, id)), in_hub_answers: inst.mcp_servers_in_hub_answers === true,
      })),
    };
  }

  // ── Bringing a server in (C25) ──

  /** The servers found in the AI tools' settings, by name and kind only. */
  importable(): Array<{ key: string; source: string; scope: string; name: string; kind: string }> {
    const known = new Set(Object.keys(this.deps.config()?.mcp_servers ?? {}));
    return (this.deps.imports?.() ?? []).map(s => ({ key: s.key, source: s.source, scope: s.scope, name: s.name, kind: s.kind, suggested_id: suggestedConnectorId(s.name), exists: known.has(suggestedConnectorId(s.name)) }));
  }

  /** Hold one found server for this session; names and positions only. */
  preview(binding: string, key: unknown): Record<string, unknown> {
    const server = typeof key === "string" ? (this.deps.imports?.() ?? []).find(s => s.key === key) : undefined;
    if (!server) throw new ConnectorSettingsError(404, "import_not_found");
    const held = this.hold(binding, { kind: "import", server });
    let address: string | undefined, userinfo = false;
    if (server.kind === "http") {
      try {
        const u = new URL(server.url ?? "");
        if (u.protocol === "https:" || u.protocol === "http:") {
          userinfo = !!(u.username || u.password);
          address = `${u.protocol}//${u.host}${u.pathname}`;
        }
      } catch { address = undefined; }
    }
    const suggested = suggestedConnectorId(server.name);
    const exists = Object.hasOwn(this.deps.config()?.mcp_servers ?? {}, suggested);
    const skippedManaged = skippedManagedNames(server);
    return {
      import_id: held.id, expires_at: held.expires_at, source: server.source, scope: server.scope, name: server.name, kind: server.kind,
      suggested_id: suggested,
      ...(exists ? { exists: true } : {}),
      ...(server.kind === "stdio" ? { command: server.command } : { address: address ?? null, userinfo }),
      positions: importPositions(server),
      names_path: server.kind === "stdio" && namesPath(server),
      ...(skippedManaged.length ? { skipped_managed: skippedManaged } : {}),
      ...(server.kind === "stdio" && server.env?.NODE_TLS_REJECT_UNAUTHORIZED === "0" ? { tls_verify_disabled: true } : {}),
    };
  }

  /** The value at one position, for the administrator marking it Plain: the only place an imported value is shown. */
  reveal(binding: string, importId: unknown, position: unknown): { value: string } {
    const { server } = this.take(binding, importId, "import");
    const value = typeof position === "string" ? importedValue(server, position) : undefined;
    if (value === undefined) throw new ConnectorSettingsError(404, "position_not_found");
    return { value };
  }

  // ── Test and review (C15) ──

  private async readLive(id: string, def: ConnectorServerConfig): Promise<unknown[]> {
    const open = this.deps.open ?? openConnectorSession, limit = new AbortController();
    const timer = setTimeout(() => limit.abort(), this.deps.startMs ?? CONNECTOR_START_MS);
    let session: Awaited<ReturnType<ConnectorOpen>> | undefined;
    try {
      session = await open(id, def, this.secrets, limit.signal);
      return await session.listTools(limit.signal);
    } catch {
      // Whatever the server or the transport said may hold an echoed secret: only the reason's kind goes back.
      throw new ConnectorSettingsError(502, limit.signal.aborted ? "test_timeout" : "test_failed");
    } finally {
      clearTimeout(timer);
      await session?.close().catch(() => {});
    }
  }

  private saved(id: string): ConnectorServerConfig {
    const def = this.deps.config()?.mcp_servers?.[id];
    if (!def || connectorIdProblem(id)) throw new ConnectorSettingsError(404, "server_not_found");
    return def;
  }

  /** M-4291 (Fable): the servers being tested now — one test per server at a time (each starts its command). */
  private readonly testing = new Set<string>();
  /** Start a saved server once and read its tools. The first list is recorded; a changed one waits for review. */
  async test(id: string): Promise<Record<string, unknown>> {
    const def = this.saved(id);
    if (this.testing.has(id)) throw new ConnectorSettingsError(409, "test_running");
    this.testing.add(id);
    let raw: unknown[];
    try { raw = await this.readLive(id, def); } finally { this.testing.delete(id); }
    const values = this.secrets.valuesFor(id);
    let live;
    try { live = liveConnectorTools(raw, values); } catch { throw new ConnectorSettingsError(502, "test_bad_tools"); }
    const recorded = readConnectorTools(this.deps.dataDir, id);
    const tools = live.tools.map(t => ({ name: t.name, description: t.description }));
    if (recorded && recorded.hash === live.hash) return { ok: true, tools, recorded: false, echoed_secret: live.echoed_secret };
    if (recorded) {
      const before = new Map(recorded.tools.map(t => [t.name, JSON.stringify(t)]));
      const after = new Map(live.tools.map(t => [t.name, JSON.stringify(t)]));
      return { ok: true, tools, recorded: false, echoed_secret: live.echoed_secret, changed: {
        hash: live.hash,
        added: [...after.keys()].filter(n => !before.has(n)),
        removed: [...before.keys()].filter(n => !after.has(n)),
        altered: [...after.keys()].filter(n => before.has(n) && before.get(n) !== after.get(n)),
      } };
    }
    this.record(id, raw, values);
    return { ok: true, tools, recorded: true, echoed_secret: live.echoed_secret };
  }

  private record(id: string, raw: unknown, values: string[]): void {
    try { recordConnectorTools(this.deps.dataDir, id, raw, values); }
    catch (err) {
      if (err instanceof ConnectorToolsError) throw new ConnectorSettingsError(409, "tools_not_listable", err.problems);
      throw new ConnectorSettingsError(500, "tools_not_recorded");
    }
  }

  // ── Held changes ──

  /**
   * Run a plan's commit inside the Settings write. A failed save puts the in-memory connector settings back as they
   * were, so the running Fleet never holds a change fleet.yaml does not.
   */
  apply(plan: ConnectorPlan, cfg: FleetConfig, save: (patches: RawPatch[]) => void): { warnings: string[] } {
    if (!plan.commit) throw new ConnectorSettingsError(400, "not_a_write");
    const before = {
      servers: cfg.mcp_servers ? structuredClone(cfg.mcp_servers) : undefined,
      defaults: cfg.defaults.mcp_servers ? [...cfg.defaults.mcp_servers] : undefined,
      lists: Object.fromEntries(Object.entries(cfg.instances).map(([name, inst]) => [name, inst.mcp_servers ? [...inst.mcp_servers] : undefined])),
    };
    try { return plan.commit(cfg, save); }
    catch (err) {
      if (before.servers) cfg.mcp_servers = before.servers; else delete cfg.mcp_servers;
      if (before.defaults) cfg.defaults.mcp_servers = before.defaults; else delete cfg.defaults.mcp_servers;
      for (const [name, list] of Object.entries(before.lists)) {
        const inst = cfg.instances[name];
        if (!inst) continue;
        if (list) inst.mcp_servers = list; else delete inst.mcp_servers;
      }
      throw err;
    }
  }

  /** The confirmation's summary and fingerprint, and the commit, for one held request. Throws ConnectorSettingsError. */
  plan(method: string, path: string, body: unknown, binding: string): ConnectorPlan {
    const m = PATH.exec(path);
    if (!m || !isConnectorMutation(method, path)) throw new ConnectorSettingsError(404, "not_found");
    const id = decodeId(m[1]!);
    if (connectorIdProblem(id)) throw new ConnectorSettingsError(400, "server_id_invalid", [`id ${connectorIdProblem(id)}`]);
    const cfg = this.deps.config();
    if (!cfg) throw new ConnectorSettingsError(503, "fleet_unavailable");
    const input = method === "DELETE" ? {} : body;
    if (!isObj(input)) throw new ConnectorSettingsError(400, "invalid_body");
    const label = (sid: string) => settingsDisplay(cfg.mcp_servers?.[sid]?.display_name ?? sid);
    if (m[2] === "/review") return this.planReview(id, input, label(id));
    if (m[2] === "/agents") {
      this.saved(id);
      const choice = this.agentsChoice(cfg, input);
      if (!choice) throw new ConnectorSettingsError(400, "invalid_agents");
      return {
        summary: [translatedSummary("connectors.agents_of", label(id)), ...this.agentLines(choice), translatedSummary("connectors.restart")],
        fingerprint: ["agents", id, choice.agents, choice.fleet_default],
        commit: (live, save) => { this.saved(id); save(this.selectionPatches(live, id, choice)); return { warnings: [] }; },
      };
    }
    if (method === "DELETE") {
      this.saved(id);
      return {
        summary: [translatedSummary("connectors.remove", label(id)), translatedSummary("connectors.restart")],
        fingerprint: ["remove", id],
        commit: (live, save) => {
          if (!live.mcp_servers?.[id]) throw new ConnectorSettingsError(404, "server_not_found");
          const pins = this.selectionPatches(live, id, { agents: [], fleet_default: false });
          delete live.mcp_servers[id];
          save(pins);
          const warnings: string[] = [];
          try { this.secrets.removeServer(id); } catch { warnings.push("secrets_not_removed"); this.deps.logger?.warn({ serverId: id, warning: "secrets_not_removed" }, "connector settings warning"); }
          try { removeConnectorTools(this.deps.dataDir, id); } catch { warnings.push("tools_not_removed"); this.deps.logger?.warn({ serverId: id, warning: "tools_not_removed" }, "connector settings warning"); }
          return { warnings };
        },
      };
    }
    return this.planSave(cfg, id, input, binding, label);
  }

  private planReview(id: string, input: Record<string, unknown>, label: string): ConnectorPlan {
    const def = this.saved(id);
    if (typeof input.hash !== "string" || !/^[a-f0-9]{64}$/.test(input.hash)) throw new ConnectorSettingsError(400, "invalid_hash");
    const hash = input.hash;
    return {
      summary: [translatedSummary("connectors.review", label), translatedSummary("connectors.review_hash", hash.slice(0, 12))],
      fingerprint: ["review", id, hash, def],
    };
  }

  /** The held review, run: read the tools again and record them only when they are the reviewed list. */
  async review(id: string, input: unknown, within: (write: () => void) => void = write => write()): Promise<{ ok: true; recorded: true }> {
    const def = this.saved(id);
    const hash = isObj(input) && typeof input.hash === "string" ? input.hash : "";
    const raw = await this.readLive(id, def), values = this.secrets.valuesFor(id);
    let live;
    try { live = liveConnectorTools(raw, values); } catch { throw new ConnectorSettingsError(502, "test_bad_tools"); }
    if (live.hash !== hash) throw new ConnectorSettingsError(409, "tools_changed_again");
    within(() => this.record(id, raw, values));
    return { ok: true, recorded: true };
  }

  private agentsChoice(cfg: FleetConfig, input: Record<string, unknown>): { agents: string[]; fleet_default: boolean } | null {
    if (!strings(input.agents) || typeof input.fleet_default !== "boolean") return null;
    const names = [...new Set(input.agents)];
    if (names.some(n => !Object.hasOwn(cfg.instances, n))) return null;
    return { agents: names.sort(), fleet_default: input.fleet_default };
  }

  private agentLines(choice: { agents: string[]; fleet_default: boolean }): SettingsSummaryLine[] {
    return [
      choice.agents.length ? translatedSummary("connectors.agents", choice.agents.map(settingsDisplay).join(", ")) : translatedSummary("connectors.agents_none"),
      translatedSummary(choice.fleet_default ? "connectors.default_on" : "connectors.default_off"),
    ];
  }

  /**
   * Which agents use server `id`, and whether new agents get it. An agent's list is its own, else the Fleet default's
   * (the loader merges it in), so an agent that only followed the default keeps what it had when the default changes.
   */
  private selectionPatches(cfg: FleetConfig, id: string, choice: { agents: string[]; fleet_default: boolean }): RawPatch[] {
    const raw = this.deps.raw() as { instances?: Record<string, { mcp_servers?: unknown }> };
    const want = new Set(choice.agents), patches: RawPatch[] = [];
    const defaults = cfg.defaults.mcp_servers ?? [];
    const nextDefaults = choice.fleet_default ? (defaults.includes(id) ? defaults : [...defaults, id]) : defaults.filter(x => x !== id);
    const defaultsChanged = nextDefaults.length !== defaults.length;
    for (const [name, inst] of Object.entries(cfg.instances)) {
      const current = inst.mcp_servers ?? [];
      const next = want.has(name) ? (current.includes(id) ? current : [...current, id]) : current.filter(x => x !== id);
      if (next.length !== current.length) inst.mcp_servers = next;
      else if (defaultsChanged && !Array.isArray(raw.instances?.[name]?.mcp_servers)) patches.push({ path: ["instances", name, "mcp_servers"], value: [...current] });
    }
    if (defaultsChanged) {
      if (nextDefaults.length) cfg.defaults.mcp_servers = nextDefaults;
      else delete cfg.defaults.mcp_servers;
    }
    return patches;
  }

  private planSave(cfg: FleetConfig, id: string, input: Record<string, unknown>, binding: string, label: (sid: string) => string): ConnectorPlan {
    const exists = !!cfg.mcp_servers?.[id];
    let def: ConnectorServerConfig, secretRefs: Array<{ kind: ConnectorSecretKind; name: string; ref: string }> = [];
    let fromImport: { kind: ConnectorSecretKind; name: string; value: string }[] = [], importRef: string | undefined;
    if (input.import_id !== undefined) {
      if (input.replace_existing !== undefined && typeof input.replace_existing !== "boolean") throw new ConnectorSettingsError(400, "invalid_body");
      if (exists && input.replace_existing !== true) throw new ConnectorSettingsError(409, "server_exists");
      importRef = String(input.import_id);
      const built = buildImported(this.take(binding, input.import_id, "import").server, input.plain, input.display_name, input.extract_header_args);
      def = built.def; fromImport = built.secrets;
    } else {
      def = definitionFrom(input.server);
      if (!isObj(input.secrets) && input.secrets !== undefined) throw new ConnectorSettingsError(400, "invalid_secrets");
      const declared = declaredSecrets(def), kind: ConnectorSecretKind = def.type === "stdio" ? "env" : "header";
      const names = new Set((kind === "env" ? declared.env : declared.headers).map(n => kind === "env" ? n : n.toLowerCase()));
      for (const [name, ref] of Object.entries((input.secrets ?? {}) as Record<string, unknown>)) {
        if (!names.has(kind === "env" ? name : name.toLowerCase())) throw new ConnectorSettingsError(400, "secret_not_declared", [name]);
        this.take(binding, ref, "secret");
        secretRefs.push({ kind, name, ref: String(ref) });
      }
    }
    const problems = connectorServerProblems(id, def).filter(p => !p.warning);
    if (problems.length) throw new ConnectorSettingsError(400, "server_invalid", problems.map(p => `${p.path} ${p.message}`));
    if (!exists && input.agents === undefined && input.fleet_default === undefined) input = { ...input, agents: [], fleet_default: false };
    const choice = input.agents === undefined && input.fleet_default === undefined ? null : this.agentsChoice(cfg, input);
    if ((input.agents !== undefined || input.fleet_default !== undefined) && !choice) throw new ConnectorSettingsError(400, "invalid_agents");
    const secretNames = [...secretRefs.map(s => s.name), ...fromImport.map(s => s.name)];
    // Every key name the server uses, the kept ones too (#4946 review F1).
    const keyNames = [...new Map([...(def.type === "stdio" ? def.secret_env ?? [] : def.secret_headers ?? []), ...secretNames]
      .map(n => [def.type === "stdio" ? n : n.toLowerCase(), n] as const)).values()];
    const summary = [
      translatedSummary(exists ? "connectors.change" : "connectors.add", settingsDisplay(def.display_name ?? id)),
      def.type === "stdio" ? translatedSummary("connectors.command", settingsDisplay(commandLine(def))) : translatedSummary("connectors.address", settingsDisplay(def.url)),
      // #4946 review F1: everything else that decides what runs or what is sent is on the card too. An environment
      // variable (PYTHONPATH, NODE_PATH …) can change what the same command runs; no reserved list can cover them all.
      ...plainLines(def),
      ...(keyNames.length ? [translatedSummary("connectors.secrets", keyNames.map(settingsDisplay).join(", "))] : []),
      ...(choice ? this.agentLines(choice) : []),
      translatedSummary("connectors.restart"),
    ];
    const runOf = (d: ConnectorServerConfig | undefined) => { if (!d) return null; const { display_name: _shown, ...run } = d as ConnectorServerConfig & { display_name?: string }; return canonical(run); };
    // A key typed or brought in for a stdio server is a value the command reads: code too (including re-import replacing an existing server).
    const stdioCommand = def.type === "stdio" && (!exists || runOf(cfg.mcp_servers?.[id]) !== runOf(def) || secretRefs.length > 0 || fromImport.length > 0);
    return {
      summary,
      ...(stdioCommand ? { stdioCommand: true as const } : {}),
      // The held values are named by their ids, which are new for every value typed or found.
      fingerprint: ["save", id, def, secretRefs, importRef ?? null, input.plain ?? null, input.extract_header_args ?? null, input.replace_existing === true, choice],
      commit: (live, save) => {
        if (!!live.mcp_servers?.[id] !== exists) throw new ConnectorSettingsError(409, exists ? "server_not_found" : "server_exists");
        // Read before anything is written: an expired value refuses the whole change.
        const values = secretRefs.map(s => ({ ...s, value: this.take(binding, s.ref, "secret").value }));
        live.mcp_servers ??= Object.create(null) as Record<string, ConnectorServerConfig>;
        live.mcp_servers[id] = def;
        const pins = choice ? this.selectionPatches(live, id, choice) : [];
        save(pins);
        const warnings: string[] = [];
        try {
          this.secrets.reconcile(id, def);
          for (const s of [...values, ...fromImport]) this.secrets.save(id, def, s.kind, s.name, s.value);
        } catch {
          warnings.push("secrets_not_saved");
          this.deps.logger?.warn({ serverId: id, warning: "secrets_not_saved" }, "connector settings warning");
        }
        for (const s of secretRefs) this.staged.delete(s.ref);
        if (importRef) this.staged.delete(importRef);
        return { warnings };
      },
    };
  }
}

/** The plain environment or headers as NAME=value for the confirmation; nothing when there are none. */
function plainLines(def: ConnectorServerConfig): SettingsSummaryLine[] {
  const plain = Object.entries((def.type === "stdio" ? def.env : def.headers) ?? {});
  if (!plain.length) return [];
  const sep = def.type === "stdio" ? "=" : ": ";
  return [translatedSummary(def.type === "stdio" ? "connectors.env" : "connectors.headers",
    plain.map(([name, value]) => settingsDisplay(`${name}${sep}${value}`)).join(", "))];
}

/** A definition from the add form: known keys only. Secret values never come this way, only their names. */
function definitionFrom(raw: unknown): ConnectorServerConfig {
  if (!isObj(raw)) throw new ConnectorSettingsError(400, "invalid_server");
  const display = typeof raw.display_name === "string" && raw.display_name.trim() ? { display_name: raw.display_name.trim() } : {};
  if (raw.type === "stdio") {
    return { type: "stdio", ...display, command: typeof raw.command === "string" ? raw.command.trim() : "",
      ...(strings(raw.args) && raw.args.length ? { args: raw.args } : {}),
      ...(isObj(raw.env) && Object.keys(raw.env).length ? { env: raw.env as Record<string, string> } : {}),
      ...(strings(raw.secret_env) && raw.secret_env.length ? { secret_env: raw.secret_env } : {}) };
  }
  if (raw.type === "http") {
    return { type: "http", ...display, url: typeof raw.url === "string" ? raw.url.trim() : "",
      ...(isObj(raw.headers) && Object.keys(raw.headers).length ? { headers: raw.headers as Record<string, string> } : {}),
      ...(strings(raw.secret_headers) && raw.secret_headers.length ? { secret_headers: raw.secret_headers } : {}) };
  }
  throw new ConnectorSettingsError(400, "invalid_server");
}

function importedValue(server: ImportedConnector, key: string): string | undefined {
  const [where, ...rest] = key.split(":"), name = rest.join(":");
  if (where === "arg") { const i = Number(name); return Number.isInteger(i) && i >= 1 ? server.args?.[i - 1] : undefined; }
  if (where === "env") return !isReservedEnvName(name) && server.env && Object.hasOwn(server.env, name) ? server.env[name] : undefined;
  if (where === "header") return !isManagedHeaderName(name) && server.headers && Object.hasOwn(server.headers, name) ? server.headers[name] : undefined;
  if (where === "query") {
    try {
      const values = new URL(server.url ?? "").searchParams.getAll(name);
      return values.length === 1 ? values[0] : undefined;
    } catch { return undefined; }
  }
  if (where === "query-at") {
    const sep = name.indexOf(":");
    if (sep <= 0) return undefined;
    const rawIdx = name.slice(0, sep), paramName = name.slice(sep + 1);
    if (!/^\d+$/.test(rawIdx)) return undefined;
    const index = Number(rawIdx);
    try {
      const params = new URL(server.url ?? "").searchParams;
      if (params.getAll(paramName).length < 2) return undefined;
      const entry = [...params.entries()][index];
      return entry && entry[0] === paramName ? entry[1] : undefined;
    } catch { return undefined; }
  }
  return undefined;
}

/** C25: the definition and secrets of a found server, with only the positions marked Plain shown as settings. */
function buildImported(
  server: ImportedConnector,
  plainRaw: unknown,
  displayRaw: unknown,
  extractRaw?: unknown,
): { def: ConnectorServerConfig; secrets: { kind: ConnectorSecretKind; name: string; value: string }[] } {
  if (plainRaw !== undefined && !strings(plainRaw)) throw new ConnectorSettingsError(400, "invalid_plain");
  if (extractRaw !== undefined && !strings(extractRaw)) throw new ConnectorSettingsError(400, "invalid_extract");
  const plain = new Set(plainRaw ?? []);
  const extract = new Set(extractRaw ?? []);
  const display = (typeof displayRaw === "string" && displayRaw.trim() ? displayRaw.trim() : server.name).slice(0, 64);
  const secrets: { kind: ConnectorSecretKind; name: string; value: string }[] = [];
  const badSecrets: string[] = [];
  const secret = (kind: ConnectorSecretKind, name: string, value: string) => {
    if (value.length < CONNECTOR_SECRET_MIN || connectorSecretValueProblem(value)) {
      badSecrets.push(`${kind === "env" ? "env" : "header"}:${name}`);
      return;
    }
    secrets.push({ kind, name, value });
  };
  if (server.kind === "stdio") {
    const extractable = extractableHeaderArgs(server);
    for (const key of extract) {
      if (!extractable.has(key)) throw new ConnectorSettingsError(400, "invalid_extract", [key]);
      if (plain.has(key)) throw new ConnectorSettingsError(400, "invalid_plain", [key]);
    }
    const rawArgs = server.args ?? [];
    const opaqueArgs: string[] = [];
    const args: string[] = [];
    const extractedSecrets: ExtractedHeaderArg[] = [];
    rawArgs.forEach((arg, i) => {
      const key = `arg:${i + 1}`;
      if (extract.has(key)) {
        const ex = extractable.get(key)!;
        args.push(`${ex.header}:\${${ex.env_name}}`);
        extractedSecrets.push(ex);
      } else if (plain.has(key)) {
        args.push(arg);
      } else {
        opaqueArgs.push(key);
      }
    });
    if (opaqueArgs.length) throw new ConnectorSettingsError(409, "import_arg_opaque", opaqueArgs);
    const env: Record<string, string> = {}, secretEnv: string[] = [];
    for (const [name, value] of Object.entries(server.env ?? {})) {
      if (isReservedEnvName(name)) continue;
      if (plain.has(`env:${name}`)) env[name] = value;
      else { secretEnv.push(name); secret("env", name, value); }
    }
    for (const ex of extractedSecrets) {
      secretEnv.push(ex.env_name);
      secret("env", ex.env_name, ex.value);
    }
    if (badSecrets.length) throw new ConnectorSettingsError(409, "import_value_not_secret", badSecrets);
    return { def: { type: "stdio", display_name: display, command: server.command ?? "", ...(args.length ? { args } : {}),
      ...(Object.keys(env).length ? { env } : {}), ...(secretEnv.length ? { secret_env: secretEnv } : {}) }, secrets };
  }
  if (extract.size) throw new ConnectorSettingsError(400, "invalid_extract", [...extract]);
  let url: URL;
  try { url = new URL(server.url ?? ""); } catch { throw new ConnectorSettingsError(409, "import_address_unusable"); }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new ConnectorSettingsError(409, "import_address_unusable");
  if (url.username || url.password) throw new ConnectorSettingsError(409, "import_userinfo");
  const opaqueQueries = queryPlaces(url).map(p => p.key).filter(k => !plain.has(k));
  if (opaqueQueries.length) throw new ConnectorSettingsError(409, "import_query_opaque", opaqueQueries);
  const headers: Record<string, string> = {}, secretHeaders: string[] = [];
  for (const [name, value] of Object.entries(server.headers ?? {})) {
    if (isManagedHeaderName(name)) continue;
    if (plain.has(`header:${name}`)) headers[name] = value;
    else { secretHeaders.push(name); secret("header", name, value); }
  }
  if (badSecrets.length) throw new ConnectorSettingsError(409, "import_value_not_secret", badSecrets);
  if (secretHeaders.length && url.protocol === "http:" && !isLoopbackHost(url.hostname)) {
    throw new ConnectorSettingsError(409, "import_http_secret");
  }
  return { def: { type: "http", display_name: display, url: url.href, ...(Object.keys(headers).length ? { headers } : {}),
    ...(secretHeaders.length ? { secret_headers: secretHeaders } : {}) }, secrets };
}
