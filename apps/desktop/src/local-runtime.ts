/**
 * The daemon as a process on this computer.
 *
 * It runs on AgEnD's own Node, never on Electron's: the `agend` launcher is asked which Node and which CLI entry
 * this install uses (`agend --agend-select-json`, the question AgEnD's updater asks; it starts nothing), and the
 * daemon is that Node running that entry. The process is detached, in a session of its own with its output in a
 * file, so it keeps running when the shell quits.
 *
 * Start and stop go through AgEnD's own `fleet start` and `fleet stop`. They act on the fleet whose folder
 * `AGEND_HOME` names and on no other, and they hand over to the installed service when one runs this folder.
 *
 * Secrets: the web token is read from the fleet's `web.token` and sent in a request header. It is never an argument
 * of a command, never part of a URL and never in an error this module throws.
 */
import { execFile as nodeExecFile, spawn as nodeSpawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { parse as parseYaml } from "yaml";
import { inheritedDaemonEnv, type LocalRuntimeConfig } from "./config.js";
import { RuntimeError, type CommandOutcome, type DaemonProbe, type DaemonRuntime, type StartHandle } from "./daemon-runtime.js";
import { Secret, redact } from "./secret.js";

/** AgEnD's default port, used when `fleet.yaml` names none (src/cli.ts: `fleet.health_port ?? 19280`). */
export const DEFAULT_HEALTH_PORT = 19280;
const PROBE_TIMEOUT_MS = 2500;
const SELECT_TIMEOUT_MS = 10_000;
/** `fleet stop` waits up to 10 s for the process itself; a service-managed stop can take longer. */
const STOP_TIMEOUT_MS = 120_000;
const ISSUE_TIMEOUT_MS = 5000;

export interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export interface SpawnedDaemon {
  pid: number | undefined;
  exited: Promise<{ code: number | null; signal: string | null }>;
}

/** Everything this module does to the machine. Replaced in the unit tests, so those start and read nothing real. */
export interface LocalRuntimeDeps {
  run(file: string, args: readonly string[], options: { env: Record<string, string>; timeoutMs: number }): Promise<ExecResult>;
  spawnDetached(file: string, args: readonly string[], options: { env: Record<string, string>; cwd: string; logPath: string }): SpawnedDaemon;
  readFile(path: string): string;
  exists(path: string): boolean;
  realpath(path: string): string;
  isAlive(pid: number): boolean;
  fetch: typeof fetch;
  /** The binary this process runs on. Under Electron that is Electron itself, which must never run the daemon. */
  ownExecutable: string;
}

function realRun(file: string, args: readonly string[], options: { env: Record<string, string>; timeoutMs: number }): Promise<ExecResult> {
  return new Promise(resolve => {
    nodeExecFile(file, [...args], { env: options.env, timeout: options.timeoutMs, maxBuffer: 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        const code = error === null ? 0 : typeof (error as { code?: unknown }).code === "number" ? (error as { code: number }).code : null;
        resolve({ code, stdout: String(stdout), stderr: String(stderr) });
      });
  });
}

function realSpawnDetached(file: string, args: readonly string[], options: { env: Record<string, string>; cwd: string; logPath: string }): SpawnedDaemon {
  mkdirSync(dirname(options.logPath), { recursive: true, mode: 0o700 });
  const log = openSync(options.logPath, "a", 0o600);
  try {
    const child = nodeSpawn(file, [...args], { env: options.env, cwd: options.cwd, detached: true, stdio: ["ignore", log, log], windowsHide: true });
    const exited = new Promise<{ code: number | null; signal: string | null }>(resolve => {
      child.once("error", () => resolve({ code: null, signal: null }));
      child.once("exit", (code, signal) => resolve({ code, signal }));
    });
    // The daemon is not this process's to wait for: the shell may quit while the fleet runs.
    child.unref();
    return { pid: child.pid, exited };
  } finally {
    closeSync(log);
  }
}

function realIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: the process exists and belongs to someone else. It is alive; whether it is ours is not this check's question.
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

export const realDeps: LocalRuntimeDeps = {
  run: realRun,
  spawnDetached: realSpawnDetached,
  readFile: path => readFileSync(path, "utf-8"),
  exists: existsSync,
  realpath: path => realpathSync(path),
  isAlive: realIsAlive,
  fetch: (input, init) => fetch(input, init),
  ownExecutable: process.execPath,
};

/** The port in `fleet.yaml`, or AgEnD's default when the file or the key is missing. A value that is not a port is refused. */
export function healthPortFrom(fleetYaml: string | null): number {
  if (fleetYaml === null) return DEFAULT_HEALTH_PORT;
  let doc: unknown;
  try {
    doc = parseYaml(fleetYaml);
  } catch {
    throw new RuntimeError("fleet.yaml cannot be read as YAML, so the fleet's address is unknown");
  }
  const port = typeof doc === "object" && doc !== null ? (doc as Record<string, unknown>).health_port : undefined;
  if (port === undefined || port === null) return DEFAULT_HEALTH_PORT;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new RuntimeError("fleet.yaml has a health_port that is not a port number");
  }
  return port;
}

/** The first line of a command's output, short enough for a status line. */
function firstLine(text: string): string {
  const line = text.split("\n").map(part => part.trim()).find(part => part.length > 0) ?? "";
  return line.length > 300 ? `${line.slice(0, 300)}…` : line;
}

interface SelectedRuntime {
  node: string;
  entry: string;
}

export class LocalRuntime implements DaemonRuntime {
  readonly kind = "local" as const;
  readonly label: string;
  readonly origin: string;
  readonly startLogPath: string;
  readonly #config: LocalRuntimeConfig;
  readonly #deps: LocalRuntimeDeps;
  readonly #env: Record<string, string>;
  #selected: Promise<SelectedRuntime> | null = null;

  /**
   * `shellEnv` is the shell's own environment, used only when the configuration gives the daemon none.
   * `logDir` is a folder of the shell's own where the start command's output is kept.
   */
  constructor(config: LocalRuntimeConfig, shellEnv: Readonly<Record<string, string | undefined>>, logDir: string, deps: LocalRuntimeDeps = realDeps) {
    this.#config = config;
    this.#deps = deps;
    // AGEND_HOME is set last and always: whatever the environment said, the daemon is the fleet this shell is pointed at.
    this.#env = { ...(config.env ?? inheritedDaemonEnv(shellEnv)), AGEND_HOME: config.agendHome };
    this.label = config.agendHome;
    this.startLogPath = join(logDir, "fleet-start.log");
    const yamlPath = join(config.agendHome, "fleet.yaml");
    let yaml: string | null = null;
    if (deps.exists(yamlPath)) {
      try {
        yaml = deps.readFile(yamlPath);
      } catch {
        throw new RuntimeError("fleet.yaml cannot be read, so the fleet's address is unknown");
      }
    }
    this.origin = `http://127.0.0.1:${healthPortFrom(yaml)}`;
  }

  /** Which Node and CLI entry this AgEnD install runs on, asked once from its launcher. */
  #select(): Promise<SelectedRuntime> {
    this.#selected ??= this.#askLauncher().catch(err => {
      this.#selected = null;   // a repaired install must not need a restart of the shell
      throw err;
    });
    return this.#selected;
  }

  async #askLauncher(): Promise<SelectedRuntime> {
    const result = await this.#deps.run(this.#config.agendCommand, ["--agend-select-json"], { env: this.#env, timeoutMs: SELECT_TIMEOUT_MS });
    let answer: unknown;
    try {
      answer = JSON.parse(result.stdout);
    } catch {
      throw new RuntimeError(`AgEnD was not found: ${JSON.stringify(this.#config.agendCommand)} did not answer. Is AgEnD installed?`);
    }
    const fields = typeof answer === "object" && answer !== null ? answer as Record<string, unknown> : {};
    if (typeof fields.error === "string") {
      const recovery = typeof fields.recovery === "string" ? ` To repair: ${fields.recovery}` : "";
      throw new RuntimeError(firstLine(`AgEnD cannot start: ${fields.error}.${recovery}`));
    }
    const { node, entry } = fields;
    if (result.code !== 0 || typeof node !== "string" || typeof entry !== "string" || !isAbsolute(node) || !isAbsolute(entry)) {
      throw new RuntimeError("AgEnD's launcher did not say which Node it runs on");
    }
    let nodeReal: string, ownReal: string;
    try {
      nodeReal = this.#deps.realpath(node);
      ownReal = this.#deps.realpath(this.#deps.ownExecutable);
    } catch {
      throw new RuntimeError("AgEnD's Node cannot be found on disk");
    }
    // The daemon must be its own program on AgEnD's Node. A launcher that named this shell's binary would make the
    // fleet a second copy of the desktop app.
    if (nodeReal === ownReal) throw new RuntimeError("AgEnD's launcher named this app as its Node, so the daemon was not started");
    return { node, entry };
  }

  async probe(): Promise<DaemonProbe> {
    let answering = false;
    let startupComplete = false;
    try {
      const response = await this.#deps.fetch(`${this.origin}/health`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS), redirect: "manual" });
      answering = true;
      const body = await response.json().catch(() => null) as { startupComplete?: unknown } | null;
      startupComplete = body !== null && typeof body === "object" && body.startupComplete === true;
    } catch {
      // Nothing listening, or it did not answer in time: not answering.
    }
    return { answering, startupComplete, pid: this.#livePid() };
  }

  #livePid(): number | null {
    let text: string;
    try {
      text = this.#deps.readFile(join(this.#config.agendHome, "fleet.pid")).trim();
    } catch {
      return null;
    }
    if (!/^[0-9]{1,10}$/.test(text)) return null;
    const pid = Number(text);
    return pid > 1 && this.#deps.isAlive(pid) ? pid : null;
  }

  async start(): Promise<StartHandle> {
    const { node, entry } = await this.#select();
    const cwd = this.#deps.exists(this.#config.agendHome) ? this.#config.agendHome : dirname(this.#config.agendHome);
    let child: SpawnedDaemon;
    try {
      child = this.#deps.spawnDetached(node, [entry, "fleet", "start"], { env: this.#env, cwd, logPath: this.startLogPath });
    } catch {
      throw new RuntimeError("The start command could not be run");
    }
    return { exited: child.exited };
  }

  async stop(): Promise<CommandOutcome> {
    const { node, entry } = await this.#select();
    const result = await this.#deps.run(node, [entry, "fleet", "stop"], { env: this.#env, timeoutMs: STOP_TIMEOUT_MS });
    if (result.code === 0) return { ok: true, message: "" };
    return { ok: false, message: firstLine(result.stderr) || "The stop command failed" };
  }

  async issueSigninCode(): Promise<Secret> {
    let token: Secret;
    try {
      token = new Secret(this.#deps.readFile(join(this.#config.agendHome, "web.token")).trim());
    } catch {
      throw new RuntimeError("The fleet's web token cannot be read. Is the fleet running?");
    }
    if (token.reveal().length === 0) throw new RuntimeError("The fleet's web token is empty");
    let status: number;
    let body: { code?: unknown } | null;
    try {
      const response = await this.#deps.fetch(`${this.origin}/auth/issue-code`, {
        method: "POST",
        // `url`: the code travels in a URL fragment, so it gets the ordinary five minutes (src/web-signin-link.ts).
        headers: { "X-Agend-Token": token.reveal(), "X-Agend-Code-Delivery": "url" },
        signal: AbortSignal.timeout(ISSUE_TIMEOUT_MS),
        redirect: "error",
      });
      status = response.status;
      body = await response.json().catch(() => null) as { code?: unknown } | null;
    } catch (err) {
      // The cause is named by class only. An error text from the network stack is never copied.
      throw new RuntimeError(redact(`The fleet did not answer the sign-in request (${(err as Error).name})`, [token]));
    }
    const code = body !== null && typeof body === "object" ? body.code : undefined;
    if (status !== 200 || typeof code !== "string" || !/^[A-Za-z0-9]{4}-?[A-Za-z0-9]{4}$/.test(code)) {
      throw new RuntimeError(`The fleet refused the sign-in request (HTTP ${status})`);
    }
    return new Secret(code);
  }
}
