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
 * Which process is this fleet: never decided by a process id alone. `fleet stop` signals whatever id `fleet.pid`
 * holds, and after a crash that id can belong to any program. So before Stop is offered, and again immediately
 * before the command is sent, the fleet's identity is proven: the lock is a fleet's and names a living process
 * whose command line is a fleet start, as AgEnD checks its own lock (src/fleet-lock.ts, src/update-check.ts); and
 * that process is tied to this fleet, by holding the fleet's listening socket or by being the process this shell
 * started. See `FleetPresence`. Anything short of that is not proven, and nothing is sent.
 *
 * Secrets: the web token is read from the fleet's `web.token` and sent in a request header. It is never an argument
 * of a command, never part of a URL and never in an error this module throws.
 */
import { execFile as nodeExecFile, execFileSync, spawn as nodeSpawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, readlinkSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { parse as parseYaml } from "yaml";
import { isAgentName } from "./agent-browser/browser-path.js";
import { inheritedDaemonEnv, type LocalRuntimeConfig } from "./config.js";
import { RuntimeError, isProvenFleetListener, type CommandOutcome, type DaemonProbe, type DaemonRuntime, type FleetPresence, type StartHandle } from "./daemon-runtime.js";
import { loopbackRequest, type LoopbackRequest } from "./loopback-http.js";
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
  /** Throws with `code: "ENOENT"` for a file that is not there; any other failure means "cannot tell". */
  readFile(path: string): string;
  exists(path: string): boolean;
  realpath(path: string): string;
  isAlive(pid: number): boolean;
  /** The command line of a live process, words separated by spaces; "" when it cannot be read. */
  commandLine(pid: number): string;
  /**
   * A value that is the same for as long as one process lives and different for any later process that gets the same
   * id; null when it cannot be read. Only ever compared for equality with an earlier reading: no clock is involved.
   */
  processIdentity(pid: number): string | null;
  /** Whether `pid` holds the socket listening on 127.0.0.1:`port`: true, false, or null when this system cannot tell. */
  listenerOwnedBy(pid: number, port: number): boolean | null;
  /** HTTP to the fleet on 127.0.0.1, never through a proxy (see loopback-http.ts). */
  request: LoopbackRequest;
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
  } catch {
    // Gone (ESRCH), or another user's (EPERM). A fleet runs as the person who owns its folder, so a process this
    // person may not even signal is not this fleet's: for this question it is not there.
    return false;
  }
}

/** As AgEnD reads it (src/fleet-lock.ts `readProcessCommandLine`): /proc where there is one, `ps` elsewhere. */
function realCommandLine(pid: number): string {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, "utf-8").replace(/\0/g, " ").trim();
  } catch {
    try {
      return execFileSync("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"], timeout: 1000 }).trim();
    } catch {
      return "";
    }
  }
}

/**
 * On Linux: when the process started, in clock ticks since boot (/proc/<pid>/stat, field 22), as the text the system
 * gives. A later process with the same id has another value. Elsewhere: what `ps -o lstart=` prints. It is a label
 * to compare with an earlier reading, never a time to compare with a clock.
 */
function realProcessIdentity(pid: number): string | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf-8");
    // The command name is in parentheses and may itself hold spaces or parentheses: count fields after the last ")".
    const ticks = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
    return ticks !== undefined && /^[0-9]+$/.test(ticks) ? `ticks:${ticks}` : null;
  } catch {
    try {
      const text = execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf-8", env: { ...process.env, LC_ALL: "C" }, stdio: ["ignore", "pipe", "ignore"], timeout: 2000 }).trim();
      return text === "" ? null : `lstart:${text}`;
    } catch {
      return null;
    }
  }
}

/**
 * Linux only: the listening socket's inode from /proc/net/tcp, looked for among the process's own open files.
 * Null wherever that cannot be read (another system, or a process of another user): "cannot tell", never "yes".
 */
function realListenerOwnedBy(pid: number, port: number): boolean | null {
  try {
    const wanted = `0100007F:${port.toString(16).toUpperCase().padStart(4, "0")}`;
    const inodes = new Set<string>();
    for (const line of readFileSync("/proc/net/tcp", "utf-8").split("\n").slice(1)) {
      const fields = line.trim().split(/\s+/);
      if (fields[1] === wanted && fields[3] === "0A" && fields[9] !== undefined) inodes.add(fields[9]);
    }
    if (inodes.size === 0) return false;       // nothing listens there on 127.0.0.1 in this network namespace
    for (const fd of readdirSync(`/proc/${pid}/fd`)) {
      let target: string;
      try { target = readlinkSync(`/proc/${pid}/fd/${fd}`); } catch { continue; }
      const socket = /^socket:\[(\d+)\]$/.exec(target);
      if (socket !== null && inodes.has(socket[1]!)) return true;
    }
    return false;
  } catch {
    return null;
  }
}

/** A fleet process's command line, by AgEnD's own rule (src/fleet-lock.ts `isFleetStartCommandLine`). */
export function isFleetStartCommandLine(commandLine: string): boolean {
  const normalized = commandLine.replace(/\0/g, " ").replace(/\s+/g, " ").trim();
  return /\b(?:agend|(?:cli|daemon-entry)\.(?:js|ts))\b.*\bfleet\s+start\b/i.test(normalized);
}

export const realDeps: LocalRuntimeDeps = {
  run: realRun,
  spawnDetached: realSpawnDetached,
  readFile: path => readFileSync(path, "utf-8"),
  exists: existsSync,
  realpath: path => realpathSync(path),
  isAlive: realIsAlive,
  commandLine: realCommandLine,
  processIdentity: realProcessIdentity,
  listenerOwnedBy: realListenerOwnedBy,
  request: loopbackRequest,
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

/**
 * The agents a fleet.yaml lists under `instances`, in the file's order. Only names a folder can safely be made from
 * are returned (see `isAgentName`): the others get no browser. Nothing else of the file is read here.
 */
export function agentNamesFrom(fleetYaml: string | null): string[] {
  if (fleetYaml === null) return [];
  let doc: unknown;
  try {
    doc = parseYaml(fleetYaml);
  } catch {
    return [];
  }
  const instances = typeof doc === "object" && doc !== null ? (doc as Record<string, unknown>).instances : undefined;
  if (typeof instances !== "object" || instances === null || Array.isArray(instances)) return [];
  return Object.keys(instances).filter(isAgentName);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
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
  readonly #port: number;
  /** The daemon this shell started and that is still its child: proof, by itself, that the process is this fleet's. */
  #startedPid: number | null = null;
  /**
   * The lock record and process last tied to this fleet. On a later look they stay tied only if it is the same lock
   * record AND the same process, told by its identity and not by its id: an id is reused, an identity is not.
   */
  #tied: { pid: number; generation: string; identity: string } | null = null;
  /**
   * Lock records known to be leftovers: their process was seen gone, ended as this shell's child, or was seen to be
   * another process under the same id. Such a record is never verified again, whatever holds the fleet's address or
   * has that id now: a living fleet writes a lock of its own, with a new nonce, and only that can be tied afresh.
   */
  readonly #over = new Set<string>();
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
    this.#port = healthPortFrom(yaml);
    // Through URL, so the text is exactly what every page of this fleet reports as its origin: port 80 has none.
    this.origin = new URL(`http://127.0.0.1:${this.#port}`).origin;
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

  agents(): string[] {
    const yaml = this.#read("fleet.yaml");
    return yaml === null || yaml === "unreadable" ? [] : agentNamesFrom(yaml);
  }

  async probe(): Promise<DaemonProbe> {
    let answering = false;
    let startupComplete = false;
    try {
      const response = await this.#deps.request(`${this.origin}/health`, { timeoutMs: PROBE_TIMEOUT_MS });
      answering = true;
      const body = parseJson(response.text) as { startupComplete?: unknown } | null;
      startupComplete = body !== null && typeof body === "object" && body.startupComplete === true;
    } catch {
      // Nothing listening, or it did not answer in time: not answering.
    }
    const holder = this.#lockHolder();
    if (holder.kind !== "holder") {
      this.#tied = null;
      return { answering, startupComplete, fleet: holder, listenerIsFleet: null };
    }
    const { pid, generation, pidFile } = holder;
    const listenerIsFleet = answering ? this.#deps.listenerOwnedBy(pid, this.#port) : null;
    const identity = this.#deps.processIdentity(pid);
    // The same record with another process behind it: the record outlived its fleet.
    if (this.#tied !== null && this.#tied.generation === generation && (this.#tied.pid !== pid || (identity !== null && this.#tied.identity !== identity))) {
      this.#over.add(generation);
    }
    if (this.#over.has(generation)) {
      // Not even holding the fleet's listening socket makes this process the fleet of that record: another fleet,
      // given the old id and the old port, would pass that test.
      this.#tied = null;
      return { answering, startupComplete, fleet: { kind: "unknown", reason: "The fleet's lock was left by a fleet that has ended, and another program now has its process id" }, listenerIsFleet };
    }
    const remembered = this.#tied !== null && identity !== null && this.#tied.pid === pid && this.#tied.generation === generation && this.#tied.identity === identity;
    const tied = listenerIsFleet === true || this.#startedPid === pid || remembered;
    // Without a readable identity nothing is remembered: the next look must prove the tie afresh.
    this.#tied = tied && identity !== null ? { pid, generation, identity } : null;
    const fleet: FleetPresence = tied ? { kind: "verified", pid, generation, pidFile } : { kind: "candidate", pid, generation };
    return { answering, startupComplete, fleet, listenerIsFleet };
  }

  /** A file of the fleet's folder: its text, null when it is not there, or "unreadable". */
  #read(name: string): string | null | "unreadable" {
    try {
      return this.#deps.readFile(join(this.#config.agendHome, name));
    } catch (err) {
      return (err as NodeJS.ErrnoException | null)?.code === "ENOENT" ? null : "unreadable";
    }
  }

  /**
   * The fleet-start process that holds this folder's lock, if there is exactly that. It is not yet proven to be THIS
   * fleet: `probe` ties it to the fleet's address or to this shell's own start.
   */
  #lockHolder(): { kind: "absent" } | { kind: "unknown"; reason: string } | { kind: "holder"; pid: number; generation: string; pidFile: boolean } {
    const lockText = this.#read("fleet.lock");
    const pidText = this.#read("fleet.pid");
    if (lockText === "unreadable" || pidText === "unreadable") return { kind: "unknown", reason: "The fleet's lock or pid file cannot be read" };

    // The pid file's process, if it names a living one.
    // Counted only if that process could be a fleet. A living program with a readable command line that is not a
    // fleet start got the id after the fleet died (AgEnD's own rule for "proven stopped", src/update-check.ts):
    // the file is a leftover then, and Start must not be held up by it.
    let filePid: number | null = null;
    /** The living process the pid file names, whatever it is. */
    let fileAlive: number | null = null;
    if (pidText !== null) {
      const text = pidText.trim();
      const pid = /^[1-9][0-9]{0,9}$/.test(text) ? Number(text) : null;
      if (pid !== null && pid > 1 && this.#deps.isAlive(pid)) {
        fileAlive = pid;
        const line = this.#deps.commandLine(pid);
        if (line === "" || isFleetStartCommandLine(line)) filePid = pid;
      }
    }
    if (lockText === null) {
      // A fleet takes its lock before it writes its pid file. A pid file alone is a leftover, unless its process lives:
      // then something is there, and without a lock nothing says it is this fleet.
      return filePid === null ? { kind: "absent" } : { kind: "unknown", reason: "fleet.pid names a running program that may be a fleet, but the fleet's lock is missing" };
    }

    let lock: { pid?: unknown; nonce?: unknown; role?: unknown };
    try {
      const parsed: unknown = JSON.parse(lockText);
      if (typeof parsed !== "object" || parsed === null) throw new Error("not an object");
      lock = parsed;
    } catch {
      return { kind: "unknown", reason: "The fleet's lock file is not a lock this app understands" };
    }
    const { pid, nonce } = lock;
    if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 1 || typeof nonce !== "string" || nonce === "") {
      return { kind: "unknown", reason: "The fleet's lock file is not a lock this app understands" };
    }
    if (!this.#deps.isAlive(pid)) {
      this.#over.add(nonce);
      // The lock is a leftover of a fleet that is gone. A pid file that names some OTHER living program is not.
      return filePid === null ? { kind: "absent" } : { kind: "unknown", reason: "fleet.pid and the fleet's lock name different programs" };
    }
    // A record without a role is a fleet's (src/fleet-lock.ts): the other roles are AgEnD's updater and its setup page.
    const role = lock.role === undefined ? "fleet" : lock.role;
    if (role !== "fleet") {
      return { kind: "unknown", reason: role === "update" ? "An AgEnD update holds this fleet's folder" : "AgEnD's setup holds this fleet's folder" };
    }
    const commandLine = this.#deps.commandLine(pid);
    if (commandLine === "") return { kind: "unknown", reason: "The program that holds the fleet's lock cannot be inspected" };
    if (!isFleetStartCommandLine(commandLine)) {
      this.#over.add(nonce);
      // The id was given to another program after the fleet died (AgEnD's own rule for "proven stopped").
      return filePid !== null && filePid !== pid ? { kind: "unknown", reason: "fleet.pid and the fleet's lock name different programs" } : { kind: "absent" };
    }
    // A fleet holds the lock. Its pid file may be missing still (it is written a moment after the lock), or left by
    // an earlier fleet and naming nobody. But a pid file that names ANOTHER living program, of any kind, contradicts
    // the lock: `fleet stop` would signal that program, and nothing here can say which of the two files is right.
    if (fileAlive !== null && fileAlive !== pid) return { kind: "unknown", reason: "fleet.pid and the fleet's lock name different programs" };
    return { kind: "holder", pid, generation: nonce, pidFile: fileAlive === pid };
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
    // While it is this shell's own child, its id cannot have gone to another program: the system keeps the id until
    // the exit is collected, and the exit is what clears this.
    const started = child.pid ?? null;
    this.#startedPid = started;
    void child.exited.then(() => {
      if (this.#startedPid === started) this.#startedPid = null;
      // What was known about that process ended with it, whatever its files still say.
      if (this.#tied !== null && this.#tied.pid === started) {
        this.#over.add(this.#tied.generation);
        this.#tied = null;
      }
      // And a lock that names it now is its own record, left behind.
      try {
        const left = this.#lockHolder();
        if (left.kind === "holder" && left.pid === started) this.#over.add(left.generation);
      } catch {
        // Nothing to add: the next look reads the files itself.
      }
    });
    return { exited: child.exited };
  }

  async stop(generation: string): Promise<CommandOutcome> {
    const { node, entry } = await this.#select();
    // Looked at again here, after the launcher was asked and as late as possible: `fleet stop` signals whatever
    // `fleet.pid` holds at the moment it runs.
    const now = (await this.probe()).fleet;
    if (now.kind !== "verified" || now.generation !== generation || !now.pidFile) {
      return { ok: false, message: "The fleet changed while it was being stopped, so nothing was sent" };
    }
    const result = await this.#deps.run(node, [entry, "fleet", "stop"], { env: this.#env, timeoutMs: STOP_TIMEOUT_MS });
    if (result.code === 0) return { ok: true, message: "" };
    return { ok: false, message: firstLine(result.stderr) || "The stop command failed" };
  }

  async issueSigninCode(): Promise<Secret> {
    // The token goes only to the fleet itself: its process proven, and that process proven to be the listener.
    if (!isProvenFleetListener(await this.probe())) {
      throw new RuntimeError("The program answering on the fleet's address could not be confirmed to be this fleet, so no sign-in was asked for");
    }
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
      const response = await this.#deps.request(`${this.origin}/auth/issue-code`, {
        method: "POST",
        // `url`: the code travels in a URL fragment, so it gets the ordinary five minutes (src/web-signin-link.ts).
        headers: { "X-Agend-Token": token.reveal(), "X-Agend-Code-Delivery": "url" },
        timeoutMs: ISSUE_TIMEOUT_MS,
      });
      status = response.status;
      body = parseJson(response.text) as { code?: unknown } | null;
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
