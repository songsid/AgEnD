/**
 * Bring in from an AI tool's settings (S-340, docs/design/agend-connector.md §4.1 "Bringing in what exists"): the MCP
 * servers a person already has in their AI CLIs' own config files, offered to AgEnD Settings by name and kind.
 *
 * Read only: no file is written or edited, and no process is started. Values (environment, headers, arguments,
 * addresses) are returned to the caller, which keeps them on the Fleet computer; nothing here logs them.
 *
 * Read: Claude Code's `.claude.json` (user scope, and every project's local scope), Codex's `config.toml`, Kiro's
 * `settings/mcp.json` (user, and each workspace given) and Muse's `settings.json`. A missing, unreadable, non-regular,
 * oversized (over 4 MiB) or malformed file contributes nothing. AgEnD's own entries are skipped.
 */
import { lstatSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { parse as parseToml } from "smol-toml";

export type ConnectorImportSource = "claude" | "codex" | "kiro" | "muse";

export interface ImportedConnector {
  /** Stable key for this candidate: `${source}:${scope}:${name}` */
  key: string;
  source: ConnectorImportSource;
  /** Where it was found, short id: claude "user" | "local:<projectPath>"; codex "user"; kiro "user" | "workspace:<cwd>"; muse "user" */
  scope: string;
  /** The server's name in that file */
  name: string;
  kind: "stdio" | "http";
  command?: string; args?: string[]; env?: Record<string, string>;   // stdio
  url?: string; headers?: Record<string, string>;                    // http
}

export type ConnectorImportDiagnosticReason =
  | "file_oversized"
  | "file_not_regular"
  | "file_unreadable"
  | "invalid_json"
  | "invalid_toml"
  | "unsupported_type"
  | "missing_command_or_url"
  | "invalid_args"
  | "invalid_env"
  | "invalid_headers"
  | "non_string_env_values"
  | "non_string_header_values"
  | "reader_failed";

/** Structured diagnostic for skipped files or entries (M-4892). Never carries file contents, secret values or URLs. */
export interface ConnectorImportDiagnostic {
  source: ConnectorImportSource;
  scope: string;
  reason: ConnectorImportDiagnosticReason;
  file?: string;
  server?: string;
  count?: number;
}

export interface ConnectorImportOptions {
  home: string;                         // homedir to use
  env: Record<string, string | undefined>; // environment to read CLAUDE_CONFIG_DIR, CODEX_HOME, KIRO_HOME, XDG_CONFIG_HOME from
  workspaces?: string[];                // agent working directories, for their Kiro workspace files (Claude local scope lists every project)
  instancesRoot?: string;               // <dataDir>/instances, to recognise AgEnD's own Kiro wrapper entries
  /** M-4892: called when a file or server entry is skipped for a reason worth logging (never carries values or raw parser errors). */
  onDiagnostic?(diag: ConnectorImportDiagnostic): void;
}

type Definition = Omit<ImportedConnector, "key" | "source" | "scope" | "name">;
type Json = Record<string, unknown>;

const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_NAME_LENGTH = 128;
const SOURCE_RANK: Record<ConnectorImportSource, number> = { claude: 0, codex: 1, kiro: 2, muse: 3 };

const isObject = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);
const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every(item => typeof item === "string");
/** A directory set in the environment, or undefined when unset or blank. */
const envDir = (v: string | undefined): string | undefined => v?.trim() || undefined;

type EmitDiagnostic = (diag: ConnectorImportDiagnostic) => void;

const safeName = (name: string): string => name.replace(/[\r\n\0]+/g, " ").slice(0, MAX_NAME_LENGTH);

/** The file's text, or null when it is absent, not a regular file (a symlink to one is followed), oversized or unreadable. */
function readText(path: string, source: ConnectorImportSource, scope: string, emit: EmitDiagnostic): string | null {
  try {
    let st = lstatSync(path);
    if (st.isSymbolicLink()) {
      try { st = statSync(path); }
      catch { emit({ source, scope, reason: "file_unreadable", file: path }); return null; }
    }
    if (!st.isFile()) { emit({ source, scope, reason: "file_not_regular", file: path }); return null; }
    if (st.size > MAX_FILE_BYTES) { emit({ source, scope, reason: "file_oversized", file: path }); return null; }
    const text = readFileSync(path, "utf8");
    return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") emit({ source, scope, reason: "file_unreadable", file: path });
    return null;
  }
}

function readJsonObject(path: string, source: ConnectorImportSource, scope: string, emit: EmitDiagnostic): Json | null {
  const text = readText(path, source, scope, emit);
  if (text === null) return null;
  try {
    const value: unknown = JSON.parse(text);
    if (!isObject(value)) { emit({ source, scope, reason: "invalid_json", file: path }); return null; }
    return value;
  } catch {
    // Never log raw JSON.parse error messages: syntax errors can quote file slices containing secrets.
    emit({ source, scope, reason: "invalid_json", file: path });
    return null;
  }
}

function readTomlObject(path: string, source: ConnectorImportSource, scope: string, emit: EmitDiagnostic): Json | null {
  const text = readText(path, source, scope, emit);
  if (text === null) return null;
  try {
    return parseToml(text) as Json;
  } catch {
    // Never log raw TOML parser error messages: syntax errors can quote file slices containing secrets.
    emit({ source, scope, reason: "invalid_toml", file: path });
    return null;
  }
}

/** AgEnD's own entries: `agend`, `agend-…`, and `agend.…` (the names stripAgendMcpTables in codex.ts removes). */
const isAgendName = (name: string): boolean => /^agend(?:[-.]|$)/i.test(name);

/**
 * A Kiro entry that runs one of AgEnD's wrapper scripts, `<instancesRoot>/<instance>/mcp-wrapper-<server>.sh`
 * (fleetWrapperInstanceDir in kiro-agent.ts). Without instancesRoot, the file name alone decides.
 */
function isAgendWrapper(command: string, instancesRoot: string | undefined): boolean {
  if (!isAbsolute(command) || !/^mcp-wrapper-[^/]+\.sh$/.test(basename(command))) return false;
  if (!instancesRoot) return true;
  const dir = resolve(dirname(command));
  return resolve(dirname(dir)) === resolve(instancesRoot);
}

/** The string-valued entries of an environment or header map (other values are dropped); null when it is not an object. */
function stringMap(value: unknown): { map: Record<string, string>; dropped: number } | null {
  if (!isObject(value)) return null;
  const entries = Object.entries(value);
  const kept = entries.filter((entry): entry is [string, string] => typeof entry[1] === "string");
  return { map: Object.fromEntries(kept), dropped: entries.length - kept.length };
}

/**
 * One server entry as a candidate, or null when it cannot be imported: disabled, neither stdio nor http, without its
 * command or address, or with a malformed argument list or map. A malformed argument list drops the whole entry, since
 * an argument that is not a string would start a different command.
 */
function definitionOf(
  value: unknown,
  headerKey: "headers" | "http_headers",
  report: (reason: ConnectorImportDiagnosticReason, count?: number) => void,
): Definition | null {
  if (!isObject(value) || value.disabled === true || value.enabled === false) return null;
  const { type, command, url, args, env } = value;
  const kind = type === "stdio" || (type === undefined && nonEmpty(command)) ? "stdio"
    : type === "http" || type === "sse" || type === "streamable-http" || type === "streamableHttp" || (type === undefined && nonEmpty(url)) ? "http" : null;

  if (kind === "stdio") {
    if (!nonEmpty(command)) { report("missing_command_or_url"); return null; }
    const def: Definition = { kind, command };
    if (args !== undefined) {
      if (!isStringArray(args)) { report("invalid_args"); return null; }
      def.args = args;
    }
    if (env !== undefined) {
      const parsed = stringMap(env);
      if (!parsed) { report("invalid_env"); return null; }
      if (parsed.dropped > 0) report("non_string_env_values", parsed.dropped);
      def.env = parsed.map;
    }
    return def;
  }
  if (kind === "http") {
    if (!nonEmpty(url)) { report("missing_command_or_url"); return null; }
    const def: Definition = { kind, url };
    const headers = value[headerKey];
    if (headers !== undefined) {
      const parsed = stringMap(headers);
      if (!parsed) { report("invalid_headers"); return null; }
      if (parsed.dropped > 0) report("non_string_header_values", parsed.dropped);
      def.headers = parsed.map;
    }
    return def;
  }
  report(type !== undefined ? "unsupported_type" : "missing_command_or_url");
  return null;
}

/** Adds one `mcpServers`-style map (Codex's `mcp_servers`) as the candidates of one scope. */
function addServers(
  out: ImportedConnector[],
  source: ConnectorImportSource,
  scope: string,
  servers: unknown,
  headerKey: "headers" | "http_headers",
  emit: EmitDiagnostic,
  isOwn: (def: Definition) => boolean = () => false,
): void {
  if (!isObject(servers)) return;
  for (const [name, value] of Object.entries(servers)) {
    if (!nonEmpty(name) || name.length > MAX_NAME_LENGTH || isAgendName(name)) continue;
    const def = definitionOf(value, headerKey, (reason, count) =>
      emit({ source, scope, reason, server: safeName(name), ...(count !== undefined ? { count } : {}) }));
    if (!def || isOwn(def)) continue;
    out.push({ key: `${source}:${scope}:${name}`, source, scope, name, ...def });
  }
}

/**
 * Claude Code: `<CLAUDE_CONFIG_DIR or home>/.claude.json`. User scope is the top-level `mcpServers`; local scope is
 * `projects[<path>].mcpServers` for every project entry.
 */
function readClaude(opts: ConnectorImportOptions, out: ImportedConnector[], emit: EmitDiagnostic): void {
  try {
    const configDir = envDir(opts.env.CLAUDE_CONFIG_DIR);
    const cfg = readJsonObject(configDir ? join(configDir, ".claude.json") : join(opts.home, ".claude.json"), "claude", "user", emit);
    if (!cfg) return;
    addServers(out, "claude", "user", cfg.mcpServers, "headers", emit);
    if (!isObject(cfg.projects)) return;
    for (const [path, project] of Object.entries(cfg.projects)) {
      if (nonEmpty(path) && isObject(project)) addServers(out, "claude", `local:${path}`, project.mcpServers, "headers", emit);
    }
  } catch { emit({ source: "claude", scope: "user", reason: "reader_failed" }); }
}

/** Codex: `<CODEX_HOME or home/.codex>/config.toml`, its `[mcp_servers.<name>]` tables. `bearer_token_env_var` names a variable, not a value, and is not read. */
function readCodex(opts: ConnectorImportOptions, out: ImportedConnector[], emit: EmitDiagnostic): void {
  try {
    const codexHome = envDir(opts.env.CODEX_HOME) ?? join(opts.home, ".codex");
    const cfg = readTomlObject(join(codexHome, "config.toml"), "codex", "user", emit);
    addServers(out, "codex", "user", cfg?.mcp_servers, "http_headers", emit);
  } catch { emit({ source: "codex", scope: "user", reason: "reader_failed" }); }
}

/** Kiro: `<KIRO_HOME or home/.kiro>/settings/mcp.json`, and `<workspace>/.kiro/settings/mcp.json` for each absolute workspace. */
function readKiro(opts: ConnectorImportOptions, out: ImportedConnector[], emit: EmitDiagnostic): void {
  try {
    const kiroDirs: [scope: string, dir: string][] = [["user", envDir(opts.env.KIRO_HOME) ?? join(opts.home, ".kiro")]];
    const seen = new Set<string>();
    for (const workspace of opts.workspaces ?? []) {
      if (typeof workspace !== "string" || !nonEmpty(workspace)) continue;
      const expanded = workspace === "~" ? opts.home : workspace.startsWith("~/") ? join(opts.home, workspace.slice(2)) : workspace;
      if (!isAbsolute(expanded)) continue;
      const cwd = resolve(expanded);
      if (seen.has(cwd)) continue;
      seen.add(cwd);
      kiroDirs.push([`workspace:${cwd}`, join(cwd, ".kiro")]);
    }
    const isOwn = (def: Definition) => def.command !== undefined && isAgendWrapper(def.command, opts.instancesRoot);
    for (const [scope, dir] of kiroDirs) {
      const cfg = readJsonObject(join(dir, "settings", "mcp.json"), "kiro", scope, emit);
      addServers(out, "kiro", scope, cfg?.mcpServers, "headers", emit, isOwn);
    }
  } catch { emit({ source: "kiro", scope: "user", reason: "reader_failed" }); }
}

/** Muse: `<XDG_CONFIG_HOME or home/.config>/muse/settings.json`. */
function readMuse(opts: ConnectorImportOptions, out: ImportedConnector[], emit: EmitDiagnostic): void {
  try {
    const configHome = envDir(opts.env.XDG_CONFIG_HOME) ?? join(opts.home, ".config");
    const cfg = readJsonObject(join(configHome, "muse", "settings.json"), "muse", "user", emit);
    addServers(out, "muse", "user", cfg?.mcpServers, "headers", emit);
  } catch { emit({ source: "muse", scope: "user", reason: "reader_failed" }); }
}

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const scopeRank = (scope: string): number => (scope === "user" ? 0 : 1);

/** Source, then scope (user first), then name. */
function compareCandidates(a: ImportedConnector, b: ImportedConnector): number {
  return SOURCE_RANK[a.source] - SOURCE_RANK[b.source]
    || scopeRank(a.scope) - scopeRank(b.scope)
    || compareText(a.scope, b.scope)
    || compareText(a.name, b.name);
}

/** Every MCP server definition in the listed CLI files, in a fixed order. Never throws; never writes. */
export function findImportableConnectors(opts: ConnectorImportOptions): ImportedConnector[] {
  const out: ImportedConnector[] = [];
  const emit: EmitDiagnostic = diag => { try { opts.onDiagnostic?.(diag); } catch { /* diagnostic logging never breaks discovery */ } };
  for (const read of [readClaude, readCodex, readKiro, readMuse]) {
    read(opts, out, emit);
  }
  return out.sort(compareCandidates);
}
