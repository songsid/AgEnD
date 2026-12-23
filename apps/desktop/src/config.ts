/**
 * Which fleet the shell is pointed at.
 *
 * With no configuration it is the person's own fleet: the folder `AGEND_HOME` names, or `~/.agend`, run by the
 * `agend` command on PATH. A JSON file named by `AGEND_DESKTOP_CONFIG` points it somewhere else; the tests use that
 * for a scratch fleet, and M4's install choice will write it.
 *
 * The file is checked strictly. A misspelt key is refused, not ignored: a shell that silently fell back to the
 * person's real fleet when its configuration was wrong would start or stop the wrong one.
 */
import { isAbsolute, join, normalize } from "node:path";

export interface LocalRuntimeConfig {
  kind: "local";
  /** The fleet's data folder (`AGEND_HOME`). Absolute. */
  agendHome: string;
  /** The `agend` launcher: a name looked up on PATH, or an absolute path. */
  agendCommand: string;
  /**
   * AgEnD's Node and its CLI entry, named outright: both or neither. With them the launcher is not asked. On
   * Windows the launcher is a `.cmd` file, which cannot be run without a shell, so there they are needed.
   */
  node?: string;
  entry?: string;
  /**
   * The whole environment of the daemon and of every `agend` command, in place of the shell's own. Without it the
   * daemon inherits the shell's environment (see `inheritedDaemonEnv`).
   */
  env?: Record<string, string>;
}

export interface AgentBrowserConfig {
  /**
   * A Chromium to use for agents' browsers when this computer has no Chrome installed. Absolute path to the binary.
   * An installed Chrome always comes first; the person's own profile is never used either way.
   */
  chromium?: string;
  /**
   * `false` switches the agents' browsers off altogether: the window offers no panel for them, and the main process
   * refuses to turn one on whoever asks. Not given: on.
   */
  enabled?: boolean;
}

export interface ShellConfig {
  /**
   * Where the app keeps everything of its own (the dashboard's session, logs, the agents' browser profiles). Not
   * given: where the system puts an app's data. It is applied before the app is ready (data-dir.cts).
   */
  dataDir?: string;
  runtime: LocalRuntimeConfig;
  agentBrowser?: AgentBrowserConfig;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export interface ConfigSources {
  env: Readonly<Record<string, string | undefined>>;
  homedir: string;
  readFile: (path: string) => string;
  /** Whether a path names an existing regular file. */
  isFile: (path: string) => boolean;
}

export const CONFIG_ENV = "AGEND_DESKTOP_CONFIG";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function onlyKeys(value: Record<string, unknown>, allowed: readonly string[], where: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new ConfigError(`${where}: unknown key ${JSON.stringify(key)}`);
  }
}

function absolutePath(value: unknown, where: string): string {
  if (typeof value !== "string" || value.length === 0 || !isAbsolute(value) || normalize(value) !== value) {
    throw new ConfigError(`${where} must be an absolute, normalised path`);
  }
  return value;
}

/** A launcher is a bare command name (looked up on PATH) or an absolute path. Never a relative path or a shell line. */
function launcher(value: unknown, where: string): string {
  if (typeof value !== "string" || value.length === 0) throw new ConfigError(`${where} must be a command name or an absolute path`);
  if (isAbsolute(value)) return absolutePath(value, where);
  if (!/^[A-Za-z0-9._-]+$/.test(value)) throw new ConfigError(`${where} must be a command name or an absolute path`);
  return value;
}

export function parseShellConfig(text: string, where: string, isFile: (path: string) => boolean): ShellConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ConfigError(`${where} is not valid JSON`);
  }
  if (!isRecord(raw)) throw new ConfigError(`${where} must be a JSON object`);
  onlyKeys(raw, ["runtime", "agentBrowser", "dataDir"], where);
  const dataDir = raw.dataDir === undefined ? undefined : absolutePath(raw.dataDir, `${where}: dataDir`);
  let agentBrowser: AgentBrowserConfig | undefined;
  if (raw.agentBrowser !== undefined) {
    if (!isRecord(raw.agentBrowser)) throw new ConfigError(`${where}: "agentBrowser" must be an object`);
    onlyKeys(raw.agentBrowser, ["chromium", "enabled"], `${where}: agentBrowser`);
    if (raw.agentBrowser.enabled !== undefined && typeof raw.agentBrowser.enabled !== "boolean") throw new ConfigError(`${where}: agentBrowser.enabled must be true or false`);
    if (raw.agentBrowser.chromium === undefined) agentBrowser = {};
    else {
      const chromium = absolutePath(raw.agentBrowser.chromium, `${where}: agentBrowser.chromium`);
      // Refused here, with the reason: a wrong path must not quietly leave agents without a browser, or with another.
      if (!isFile(chromium)) throw new ConfigError(`${where}: agentBrowser.chromium names ${chromium}, which is not a file`);
      agentBrowser = { chromium };
    }
    if (raw.agentBrowser.enabled !== undefined) agentBrowser.enabled = raw.agentBrowser.enabled;
  }
  const runtime = raw.runtime;
  if (!isRecord(runtime)) throw new ConfigError(`${where}: "runtime" must be an object`);
  onlyKeys(runtime, ["kind", "agendHome", "agendCommand", "node", "entry", "env"], `${where}: runtime`);
  if (runtime.kind !== "local") throw new ConfigError(`${where}: runtime.kind must be "local" (the only place a daemon can run in this prototype)`);

  const config: LocalRuntimeConfig = {
    kind: "local",
    agendHome: absolutePath(runtime.agendHome, `${where}: runtime.agendHome`),
    agendCommand: runtime.agendCommand === undefined ? "agend" : launcher(runtime.agendCommand, `${where}: runtime.agendCommand`),
  };
  if ((runtime.node === undefined) !== (runtime.entry === undefined)) throw new ConfigError(`${where}: runtime.node and runtime.entry are given together or not at all`);
  if (runtime.node !== undefined) {
    config.node = absolutePath(runtime.node, `${where}: runtime.node`);
    config.entry = absolutePath(runtime.entry, `${where}: runtime.entry`);
  }
  if (runtime.env !== undefined) {
    if (!isRecord(runtime.env)) throw new ConfigError(`${where}: runtime.env must be an object of strings`);
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(runtime.env)) {
      // A variable's name as the systems themselves allow it: not empty, and without "=" or a NUL. Windows has names
      // that a stricter rule would refuse, `ProgramFiles(x86)` among them, and the first Windows run failed on that.
      if (key === "" || key.includes("=") || key.includes("\0") || typeof value !== "string" || value.includes("\0")) {
        throw new ConfigError(`${where}: runtime.env must be an object of strings`);
      }
      env[key] = value;
    }
    config.env = env;
  }
  return { runtime: config, ...(agentBrowser === undefined ? {} : { agentBrowser }), ...(dataDir === undefined ? {} : { dataDir }) };
}

export function loadShellConfig(sources: ConfigSources): ShellConfig {
  const file = sources.env[CONFIG_ENV];
  if (file !== undefined && file !== "") {
    const path = absolutePath(file, CONFIG_ENV);
    let text: string;
    try {
      text = sources.readFile(path);
    } catch {
      throw new ConfigError(`${CONFIG_ENV} names ${path}, which cannot be read`);
    }
    return parseShellConfig(text, path, sources.isFile);
  }
  const fromEnv = sources.env.AGEND_HOME;
  const agendHome = fromEnv !== undefined && fromEnv !== "" ? absolutePath(fromEnv, "AGEND_HOME") : join(sources.homedir, ".agend");
  return { runtime: { kind: "local", agendHome, agendCommand: "agend" } };
}

/**
 * The environment a daemon started from the shell inherits when the configuration gives none: the shell's own, as
 * `agend` would see it in a terminal, without what belongs to Electron or to this shell. `ELECTRON_RUN_AS_NODE` in
 * particular must not travel: it changes what any Electron-based program the fleet starts later would do.
 */
export function inheritedDaemonEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (/^ELECTRON_/.test(key) || /^AGEND_DESKTOP_/.test(key) || key === "CHROME_DESKTOP" || key === "ORIGINAL_XDG_CURRENT_DESKTOP") continue;
    out[key] = value;
  }
  return out;
}
