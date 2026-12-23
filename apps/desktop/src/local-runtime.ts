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
import { execFile as nodeExecFile, spawn as nodeSpawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { parse as parseYaml } from "yaml";
import { isAgentName } from "./agent-browser/browser-path.js";
import { FLEET_IDENTITY_PATH, newFleetIdentityChallenge, verifyFleetIdentityProof } from "./fleet-identity-proof.js";
import { inheritedDaemonEnv, type LocalRuntimeConfig } from "./config.js";
import { agentBrowserRefusal, namesDifferOnlyInCase, type AgentBrowserRefusal } from "./agent-browser-link.js";
import { RuntimeError, isProvenFleetListener, type AgentBrowserFact, type AgentBrowserSnapshot, type CommandOutcome, type DaemonProbe, type DaemonRuntime, type FleetPresence, type StartHandle } from "./daemon-runtime.js";
import { loopbackRequest, type LoopbackRequest } from "./loopback-http.js";
import { Secret, redact } from "./secret.js";

/** AgEnD's default port, used when `fleet.yaml` names none (src/cli.ts: `fleet.health_port ?? 19280`). */
export const DEFAULT_HEALTH_PORT = 19280;
const PROBE_TIMEOUT_MS = 2500;
const SELECT_TIMEOUT_MS = 10_000;
/** `fleet stop` waits up to 10 s for the process itself; a service-managed stop can take longer. */
const STOP_TIMEOUT_MS = 120_000;
const ISSUE_TIMEOUT_MS = 5000;
/** Shown with "Cannot confirm" when what answers gives no proof: an AgEnD from before the proof, or another program. */
export const NO_PROOF_ROUTE = "What answers on this fleet's address did not prove that it is this fleet. An AgEnD older than this app cannot do that. Update AgEnD, or check which program uses this address";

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
  /**
   * Whether this system lets the shell read another process's command line cheaply. Linux does (/proc). Where it
   * does not, a lock that names a living process cannot be told from a leftover, and the controller offers Start
   * after a while and lets AgEnD's own start decide.
   */
  readsCommandLines: boolean;
  /** The command line of a live process, words separated by spaces; "" when it cannot be read. Asked only where `readsCommandLines`. */
  commandLine(pid: number): string;
  /** A new random challenge for the fleet's proof of identity. Never used twice. */
  newChallenge(): string;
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

/** From /proc, on Linux only. Used for one thing: telling a leftover lock or pid file from a fleet that is there. */
function realCommandLine(pid: number): string {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, "utf-8").replace(/\0/g, " ").trim();
  } catch {
    return "";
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
  readsCommandLines: process.platform === "linux",
  commandLine: realCommandLine,
  newChallenge: newFleetIdentityChallenge,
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

/**
 * The agents of a fleet.yaml as the browsers' panel needs them, from one reading of the text: the names a folder can
 * safely be made from, how each one's browser reaches it, what the person called it (`display_name`, when it is a line
 * of plain text), and how many agents are left out for their name.
 *
 * How a browser reaches an agent:
 *   - an agent whose name differs from another's only in capital letters gets none, whatever its kind: on Windows
 *     the two names are one folder, and one agent's "on" would be the other's
 *   - an agent that is not a Windows agent (`runtime: windows`) is "manual", as before this existed
 *   - a Windows agent gets the browser's tools from AgEnD itself, and only when it runs on this computer, once per
 *     message, with Claude Code and file access "workspace-write", in a work folder that does not touch the folder
 *     these files are kept in. The last steps are AgEnD's own rule (`agentBrowserRefusal`, the app's copy of
 *     src/agent-browser-link.ts), asked with what AgEnD asks it with: the app says "automatic" only where AgEnD
 *     would give the browser
 *   - and only when AgEnD's kept detection says that this computer's Claude Code knows `--disallowedTools`, the flag
 *     the browser's denied tools need. AgEnD attaches a browser on exactly that condition (src/windows-cli.ts), so
 *     an agent that would get none is shown without On, with what to do: "detect-again" when the detection says
 *     nothing (kept from before, missing, or not readable), "cli-too-old" when it says no
 * `home`: AgEnD's home, where the browsers' files are kept. `real`: where a path really is (replaced in tests).
 * `detection`: the text of AgEnD's kept detection (`claudeCodeDeniesTools`), or null when there is none to read.
 */
export function agentBrowserSnapshotFrom(fleetYaml: string | null, home: string, real?: (path: string) => string, detection: string | null = null): AgentBrowserSnapshot {
  const snapshot: AgentBrowserSnapshot = { agents: [], facts: Object.create(null) as Record<string, AgentBrowserFact>, labels: Object.create(null) as Record<string, string>, unlisted: 0 };
  if (fleetYaml === null) return snapshot;
  let doc: unknown;
  try { doc = parseYaml(fleetYaml); } catch { return snapshot; }
  const instances = typeof doc === "object" && doc !== null ? (doc as Record<string, unknown>).instances : undefined;
  if (typeof instances !== "object" || instances === null || Array.isArray(instances)) return snapshot;
  const names = Object.keys(instances as Record<string, unknown>), denies = claudeCodeDeniesTools(detection);
  for (const [name, value] of Object.entries(instances as Record<string, unknown>)) {
    if (!isAgentName(name)) { snapshot.unlisted += 1; continue; }
    const row = typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
    snapshot.agents.push(name);
    const label = row.display_name;
    if (typeof label === "string" && label.trim() !== "" && label.length <= 80 && !/[\u0000-\u001f\u007f]/.test(label)) snapshot.labels[name] = label.trim();
    snapshot.facts[name] = namesDifferOnlyInCase(name, names) ? "same-name"
      : row.runtime !== "windows" ? "manual"
      : typeof row.machine_id === "string" && row.machine_id !== "" ? "other-computer"
      : row.native_adapter === "pane" ? "persistent"
      : row.backend !== "claude-code" ? "other-cli"
      : row.native_sandbox !== "workspace-write" ? "read-only"
      : windowsAgentFact(agentBrowserRefusal({ home, name, agent: { cli: "claude-code", sandbox: "workspace-write", cwd: row.working_directory }, others: names }, real), denies);
  }
  return snapshot;
}

/** The name of AgEnD's kept detection of this computer's CLIs, in its home (WINDOWS_CLI_INVENTORY_FILE, src/windows-cli.ts). */
export const DETECTION_FILE = "windows-cli-inventory.json";

/**
 * What AgEnD's kept detection says about Claude Code and `--disallowedTools`: true, false, or null for "it does not
 * say". Null is every case in which the answer is not plainly there: no file, text that is not the detection's
 * shape, no row for Claude Code, a row without the value (a detection made before this was looked at). Only a plain
 * `true` lets the panel offer On; the app never reads a yes into something it could not read.
 */
export function claudeCodeDeniesTools(detection: string | null): boolean | null {
  if (detection === null) return null;
  let value: unknown;
  try { value = JSON.parse(detection); } catch { return null; }
  const clis = typeof value === "object" && value !== null ? (value as { clis?: unknown }).clis : undefined;
  if (!Array.isArray(clis)) return null;
  const row = clis.find(entry => typeof entry === "object" && entry !== null && (entry as { id?: unknown }).id === "claude-code") as { supports?: unknown } | undefined;
  const supports = typeof row?.supports === "object" && row.supports !== null ? row.supports as { denyTools?: unknown } : undefined;
  return supports?.denyTools === true ? true : supports?.denyTools === false ? false : null;
}

/**
 * AgEnD's own answer for a Windows agent of the right kind, in the panel's words. Anything unexpected is "unknown":
 * no browser. An agent the rule would give a browser gets one only when the kept detection says yes (`denies`).
 */
function windowsAgentFact(refusal: AgentBrowserRefusal | null, denies: boolean | null): AgentBrowserFact {
  if (refusal !== null) return refusal === "work-folder" || refusal === "same-name" ? refusal : "unknown";
  return denies === true ? "automatic" : denies === false ? "cli-too-old" : "detect-again";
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

/** What a person does about a fleet.yaml that cannot be used: the app reads it once, when it opens. */
export const REPAIR_AND_REOPEN = "Repair the file, then close this app and open it again";
/** A command that was not run because what asked for it is over (the person chose another fleet meanwhile). Never shown: its result is dropped. */
const NO_LONGER_WANTED = "This was no longer asked for, so nothing was done";

/** A file that is there and could not be read. A value of its own kind: a file whose text is the word "unreadable" is not this. */
const UNREADABLE: unique symbol = Symbol("unreadable");

export class LocalRuntime implements DaemonRuntime {
  readonly kind = "local" as const;
  readonly label: string;
  readonly origin: string;
  readonly startLogPath: string;
  readonly tellsLeftovers: boolean;
  readonly #config: LocalRuntimeConfig;
  readonly #deps: LocalRuntimeDeps;
  readonly #env: Record<string, string>;
  readonly #port: number;
  /** Why this fleet's address is unknown, when its fleet.yaml cannot be used and the caller asked to be told instead of stopped. */
  readonly #broken: RuntimeError | null = null;
  #selected: Promise<SelectedRuntime> | null = null;

  /**
   * `shellEnv` is the shell's own environment, used only when the configuration gives the daemon none.
   * `logDir` is a folder of the shell's own where the start command's output is kept.
   * A fleet.yaml that cannot be used stops the construction ("throw"), or, where a page must come before any fleet
   * ("report": Windows' first page), leaves a runtime that says so on every look and starts, stops and signs in nothing.
   */
  constructor(config: LocalRuntimeConfig, shellEnv: Readonly<Record<string, string | undefined>>, logDir: string, deps: LocalRuntimeDeps = realDeps, onBadFleetFile: "throw" | "report" = "throw", fromTheApp: Readonly<Record<string, string>> = {}) {
    this.#config = config;
    this.#deps = deps;
    this.tellsLeftovers = deps.readsCommandLines;
    // AGEND_HOME is set last and always: whatever the environment said, the daemon is the fleet this shell is pointed at.
    // `fromTheApp`: what this app itself tells the AgEnD it starts, whatever the settings' environment holds (S-467:
    // where Playwright MCP is, for the agents' browsers). Set after the settings, like AGEND_HOME.
    this.#env = { ...(config.env ?? inheritedDaemonEnv(shellEnv)), ...fromTheApp, AGEND_HOME: config.agendHome };
    this.label = config.agendHome;
    this.startLogPath = join(logDir, "fleet-start.log");
    const yamlPath = join(config.agendHome, "fleet.yaml");
    let port = DEFAULT_HEALTH_PORT;
    try {
      let yaml: string | null = null;
      if (deps.exists(yamlPath)) {
        try {
          yaml = deps.readFile(yamlPath);
        } catch {
          throw new RuntimeError("fleet.yaml cannot be read, so the fleet's address is unknown");
        }
      }
      port = healthPortFrom(yaml);
    } catch (err) {
      if (onBadFleetFile === "throw" || !(err instanceof RuntimeError)) throw err;
      // The file is read once, when the app opens: this runtime, its address and the dashboard's session that is
      // bound to that address are made then. So the reason says what to do: repair it, and open the app again.
      this.#broken = new RuntimeError(`${err.message}. ${REPAIR_AND_REOPEN}`);
    }
    this.#port = port;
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
    // Named in the configuration: nothing to ask. The same rule holds: never this app's own binary.
    if (this.#config.node !== undefined && this.#config.entry !== undefined) {
      const { node, entry } = this.#config;
      let same: boolean;
      try {
        same = this.#deps.realpath(node) === this.#deps.realpath(this.#deps.ownExecutable);
      } catch {
        throw new RuntimeError("AgEnD's Node cannot be found on disk");
      }
      if (same) throw new RuntimeError("The configuration names this app as AgEnD's Node, so the daemon was not started");
      if (!this.#deps.exists(entry)) throw new RuntimeError("AgEnD's entry, as the configuration names it, is not there");
      return { node, entry };
    }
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
    if (this.#broken !== null) return [];
    const yaml = this.#read("fleet.yaml");
    return yaml === null || yaml === UNREADABLE ? [] : agentNamesFrom(yaml);
  }

  agentBrowserSnapshot(): AgentBrowserSnapshot {
    const yaml = this.#broken !== null ? null : this.#read("fleet.yaml");
    // Where a folder really is, is asked as AgEnD asks it (the rule's own default), so that both give one answer.
    const detection = this.#broken !== null ? null : this.#read(DETECTION_FILE);
    return agentBrowserSnapshotFrom(yaml === UNREADABLE ? null : yaml, this.#config.agendHome, undefined, detection === UNREADABLE ? null : detection);
  }

  /**
   * One look. Who answers on the fleet's address is settled by the fleet's own proof (src/fleet-identity-proof.ts in
   * AgEnD): a fresh challenge every time, answered with an HMAC that only the holder of this folder's web token can
   * make, over the port this shell connected to and the lock record this shell read from the folder. Nothing about
   * the process is inspected for it, so it is the same on every system.
   */
  async probe(): Promise<DaemonProbe> {
    if (this.#broken !== null) return { answering: false, startupComplete: false, fleet: { kind: "unknown", reason: this.#broken.message }, listenerIsFleet: null };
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
    if (holder.kind !== "holder") return { answering, startupComplete, fleet: holder, listenerIsFleet: null };
    const { pid, generation, pidFile } = holder;
    // A fleet process holds the lock and nothing answers yet: it is starting, or it is a leftover (see `readsCommandLines`).
    if (!answering) return { answering, startupComplete, fleet: { kind: "candidate", pid, generation }, listenerIsFleet: null };
    const proof = await this.#askForProof(pid, generation);
    if (proof === "proven") return { answering, startupComplete, fleet: { kind: "verified", pid, generation, pidFile }, listenerIsFleet: true };
    // A proof that does not fit: what answers knows another token or another lock. It is not this fleet.
    if (proof === "wrong") return { answering, startupComplete, fleet: { kind: "candidate", pid, generation }, listenerIsFleet: false };
    return { answering, startupComplete, fleet: { kind: "unknown", reason: proof }, listenerIsFleet: null };
  }

  /**
   * Asks what answers on the fleet's address to prove that it is the process of this lock record. "proven", "wrong"
   * (it answered with a proof that does not fit), or one sentence on why it could not be settled.
   */
  async #askForProof(pid: number, nonce: string): Promise<"proven" | "wrong" | string> {
    const tokenText = this.#read("web.token");
    // Decided before anything is asked: a file that could not be read is not a token, and no request is made with it.
    const token = tokenText === null || tokenText === UNREADABLE ? "" : tokenText.trim();
    if (token === "") return "The fleet's web token cannot be read, so the program on its address cannot be asked who it is";
    const challenge = this.#deps.newChallenge();
    let status: number, text: string;
    try {
      // No credential travels: the challenge is random and public, and the answer is checked here.
      const response = await this.#deps.request(`${this.origin}${FLEET_IDENTITY_PATH}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ challenge }), timeoutMs: PROBE_TIMEOUT_MS,
      });
      status = response.status;
      text = response.text;
    } catch {
      return "The program on the fleet's address did not answer when asked who it is";
    }
    if (status !== 200) return NO_PROOF_ROUTE;
    const body = parseJson(text) as { proof?: unknown } | null;
    const proof = body !== null && typeof body === "object" ? body.proof : undefined;
    return verifyFleetIdentityProof(token, { port: this.#port, challenge, nonce, pid }, proof) ? "proven" : "wrong";
  }

  /** A file of the fleet's folder: its text, null when it is not there, or `UNREADABLE`, which no file's text can be. */
  #read(name: string): string | null | typeof UNREADABLE {
    try {
      return this.#deps.readFile(join(this.#config.agendHome, name));
    } catch (err) {
      return (err as NodeJS.ErrnoException | null)?.code === "ENOENT" ? null : UNREADABLE;
    }
  }

  /**
   * The fleet-start process that holds this folder's lock, if there is exactly that. It is not yet proven to be THIS
   * fleet: `probe` ties it to the fleet's address or to this shell's own start.
   */
  #lockHolder(): { kind: "absent" } | { kind: "unknown"; reason: string } | { kind: "holder"; pid: number; generation: string; pidFile: boolean } {
    const lockText = this.#read("fleet.lock");
    const pidText = this.#read("fleet.pid");
    if (lockText === UNREADABLE || pidText === UNREADABLE) return { kind: "unknown", reason: "The fleet's lock or pid file cannot be read" };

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
        const line = this.#deps.readsCommandLines ? this.#deps.commandLine(pid) : "";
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
      // The lock is a leftover of a fleet that is gone. A pid file that names some OTHER living program is not.
      return filePid === null ? { kind: "absent" } : { kind: "unknown", reason: "fleet.pid and the fleet's lock name different programs" };
    }
    // A record without a role is a fleet's (src/fleet-lock.ts): the other roles are AgEnD's updater and its setup page.
    const role = lock.role === undefined ? "fleet" : lock.role;
    if (role !== "fleet") {
      return { kind: "unknown", reason: role === "update" ? "An AgEnD update holds this fleet's folder" : "AgEnD's setup holds this fleet's folder" };
    }
    // Where command lines can be read, a program that is not a fleet start has only got the id of a fleet that is
    // gone. Where they cannot, the living process is taken for what the lock says, and the proof decides.
    const commandLine = this.#deps.readsCommandLines ? this.#deps.commandLine(pid) : null;
    if (commandLine === "") return { kind: "unknown", reason: "The program that holds the fleet's lock cannot be inspected" };
    if (commandLine !== null && !isFleetStartCommandLine(commandLine)) {
      // The id was given to another program after the fleet died (AgEnD's own rule for "proven stopped").
      return filePid !== null && filePid !== pid ? { kind: "unknown", reason: "fleet.pid and the fleet's lock name different programs" } : { kind: "absent" };
    }
    // A fleet holds the lock. Its pid file may be missing still (it is written a moment after the lock), or left by
    // an earlier fleet and naming nobody. But a pid file that names ANOTHER living program, of any kind, contradicts
    // the lock: `fleet stop` would signal that program, and nothing here can say which of the two files is right.
    if (fileAlive !== null && fileAlive !== pid) return { kind: "unknown", reason: "fleet.pid and the fleet's lock name different programs" };
    return { kind: "holder", pid, generation: nonce, pidFile: fileAlive === pid };
  }

  async start(stillWanted: () => boolean = () => true): Promise<StartHandle> {
    if (this.#broken !== null) throw this.#broken;
    const { node, entry } = await this.#select();
    const cwd = this.#deps.exists(this.#config.agendHome) ? this.#config.agendHome : dirname(this.#config.agendHome);
    // Asked here, with nothing awaited between this line and the start itself.
    if (!stillWanted()) throw new RuntimeError(NO_LONGER_WANTED);
    let child: SpawnedDaemon;
    try {
      child = this.#deps.spawnDetached(node, [entry, "fleet", "start"], { env: this.#env, cwd, logPath: this.startLogPath });
    } catch {
      throw new RuntimeError("The start command could not be run");
    }
    // Nothing is remembered about this child: it is this fleet once it proves it, like any other.
    return { exited: child.exited };
  }

  async stop(generation: string, stillWanted: () => boolean = () => true): Promise<CommandOutcome> {
    if (this.#broken !== null) return { ok: false, message: this.#broken.message };
    const { node, entry } = await this.#select();
    // Looked at again here, after the launcher was asked and as late as possible: `fleet stop` signals whatever
    // `fleet.pid` holds at the moment it runs.
    const now = (await this.probe()).fleet;
    if (now.kind !== "verified" || now.generation !== generation || !now.pidFile) {
      return { ok: false, message: "The fleet changed while it was being stopped, so nothing was sent" };
    }
    // Asked here, with nothing awaited between this line and the command.
    if (!stillWanted()) return { ok: false, message: NO_LONGER_WANTED };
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
