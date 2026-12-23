/**
 * One agent's browser, from On to Off.
 *
 * On: a browser process with its own profile is started with `--remote-debugging-pipe`, a proxy with a fresh secret
 * is put in front of the pipe (proxy.ts), and a Playwright MCP config file that names the endpoint and the secret
 * is written for the agent, readable by its owner only. Off: the proxy closes, the browser is asked to quit and
 * then made to, and the config file is deleted. The secret lived for exactly that long.
 *
 * The secret is in three places and no others: this process's memory, the header of the agent's own connection,
 * and that one file. It is never an argument of a command, never in the environment, never in a log.
 *
 * This runs in a helper process of its own (helper.ts), not in the shell's main process: the shell listens on
 * nothing and never holds a way into any browser.
 */
import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import { appendFileSync, chmodSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { agentProfileDir, type BrowserChoice, type HostFacts } from "./browser-path.js";
import type { FilterOptions } from "./cdp-filter.js";
import { ForwardProxy } from "./forward-proxy.js";
import { CdpPipe } from "./pipe.js";
import { CdpProxy } from "./proxy.js";

/** A server name that names nothing: with it as the whole allowlist, no server gets the person's Windows sign-in. */
export const NO_AUTH_SERVER = "agend-no-integrated-auth.invalid";

export interface SessionOptions {
  agent: string;
  /** `<shell data>/agent-browsers`: each agent gets `<agent>/profile` and `<agent>/playwright-mcp.json` in it. */
  dataDir: string;
  browser: BrowserChoice;
  host: Pick<HostFacts, "platform" | "env" | "homedir">;
  /**
   * The experiment: keep the browser off `file://` and private addresses, by refusing the commands that name one
   * and by sending every request through a filtering proxy. `allowHostPorts` stay reachable (a test server).
   */
  guardPrivate?: FilterOptions;
  /** Only for the container test's control: the door passes `file://` commands on. Nothing in the app sets it. */
  unfilteredForTest?: boolean;
  /** Replaced in unit tests. */
  spawn?: (file: string, args: readonly string[], logPath: string, env: Record<string, string>) => SpawnedBrowser;
  /** How long the browser gets to quit by itself, and then to end after being told to. */
  quitGraceMs?: number;
}

export interface SpawnedBrowser {
  pid: number | undefined;
  toBrowser: Writable;
  fromBrowser: Readable;
  exited: Promise<void>;
  kill(signal: "SIGTERM" | "SIGKILL"): void;
}

/**
 * An agent's browser is usually behind the person's own windows, or minimised. Chromium slows down or stops drawing a
 * page nobody can see, and a click through the protocol waits for drawn frames. These three are what Playwright itself
 * passes to a browser it starts; they change scheduling and nothing about what a page may do.
 */
export const KEEP_DRAWING_SWITCHES: readonly string[] = ["--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding"];

/** Starts the browser with the protocol on a pipe. Exported for the container test, which starts one without the switches above. */
export function spawnBrowser(file: string, args: readonly string[], logPath: string, env: Record<string, string>): SpawnedBrowser {
  const log = openSync(logPath, "a", 0o600);
  let child: ChildProcess;
  try {
    // Descriptors 3 and 4 are the browser's side of `--remote-debugging-pipe`: it reads commands on 3, writes on 4.
    child = nodeSpawn(file, [...args], { env, stdio: ["ignore", log, log, "pipe", "pipe"], windowsHide: false });
  } finally {
    closeSync(log);
  }
  const exited = new Promise<void>(resolve => {
    child.once("exit", () => resolve());
    child.once("error", () => resolve());
  });
  return {
    pid: child.pid,
    toBrowser: child.stdio[3] as Writable,
    fromBrowser: child.stdio[4] as Readable,
    exited,
    kill: signal => { try { child.kill(signal); } catch { /* gone */ } },
  };
}

/** The name of an agent's config file, in its own folder under `<data>/agent-browsers/<agent>/`. */
export const CONFIG_FILE = "playwright-mcp.json";

/**
 * Deletes the config files a run of the app left behind when it was ended hard (its helper never got to clean up;
 * on Windows a helper is ended without a word). Their secrets are dead: the doors they opened died with the helper.
 * Called when the app starts, before any browser can be on. Returns the agents it cleaned up after.
 */
export function removeLeftoverConfigs(dataDir: string): string[] {
  let agents: string[];
  try {
    agents = readdirSync(dataDir);
  } catch {
    return [];
  }
  const cleaned: string[] = [];
  for (const agent of agents) {
    const file = join(dataDir, agent, CONFIG_FILE);
    if (!existsSync(file)) continue;
    try {
      rmSync(file, { force: true });
      cleaned.push(agent);
    } catch { /* it is replaced at this agent's next On in any case */ }
  }
  return cleaned;
}

/** The door's log of refused commands, next to the agent's config file. */
export const DOOR_LOG = "door.log";
const MAX_DOOR_LOG_LINES = 200;

/** The browser's command line. No secret is in it, and no debugging port. */
export function browserArgs(profileDir: string, forwardProxyPort: number | null): string[] {
  return [
    "--remote-debugging-pipe",
    `--user-data-dir=${profileDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    // No automatic sign-in with the person's Windows account: the allowlist is explicit and names nothing.
    `--auth-server-allowlist=${NO_AUTH_SERVER}`,
    // No system keyring: the profile is the agent's, and must not ask for the person's wallet or keychain.
    "--password-store=basic",
    ...KEEP_DRAWING_SWITCHES,
    ...(forwardProxyPort === null ? [] : [`--proxy-server=http://127.0.0.1:${forwardProxyPort}`, "--proxy-bypass-list=<-loopback>"]),
    "about:blank",
  ];
}

/** What the browser is started with: the shell's environment without what belongs to Electron or to this app. */
function browserEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined || /^ELECTRON_/.test(key) || /^AGEND_/.test(key) || key === "NODE_OPTIONS") continue;
    out[key] = value;
  }
  return out;
}

export class AgentBrowserSession {
  readonly agent: string;
  /** The Playwright MCP config file for this agent, mode 0600. Its path is all the agent's MCP entry names. */
  readonly configPath: string;
  readonly profileDir: string;
  readonly port: number;
  readonly #browser: SpawnedBrowser;
  readonly #pipe: CdpPipe;
  readonly #proxy: CdpProxy;
  readonly #forward: ForwardProxy | null;
  readonly #graceMs: number;
  #stopped: Promise<void> | null = null;
  #onEnd: () => void = () => { /* nobody listens yet */ };

  private constructor(agent: string, configPath: string, profileDir: string, browser: SpawnedBrowser, pipe: CdpPipe, proxy: CdpProxy, forward: ForwardProxy | null, graceMs: number) {
    this.agent = agent;
    this.configPath = configPath;
    this.profileDir = profileDir;
    this.port = proxy.port;
    this.#browser = browser;
    this.#pipe = pipe;
    this.#proxy = proxy;
    this.#forward = forward;
    this.#graceMs = graceMs;
    // A browser that goes away by itself (the person closed its window) ends the session as Off would.
    void browser.exited.then(() => { void this.stop(); });
  }

  /** Called once, when the session has ended for any reason and nothing of it is left. */
  set onEnd(listener: () => void) {
    this.#onEnd = listener;
  }

  static async start(options: SessionOptions): Promise<AgentBrowserSession> {
    const profileDir = agentProfileDir(options.dataDir, options.agent, options.host);
    const agentDir = dirname(profileDir);
    const configPath = join(agentDir, CONFIG_FILE);
    mkdirSync(profileDir, { recursive: true, mode: 0o700 });
    for (const dir of [options.dataDir, agentDir, profileDir]) chmodSync(dir, 0o700);
    rmSync(configPath, { force: true });          // a leftover of a run that did not end cleanly: its secret is dead

    const forward = options.guardPrivate === undefined ? null : await ForwardProxy.listen({ allowHostPorts: options.guardPrivate.allowHostPorts });
    let browser: SpawnedBrowser;
    try {
      browser = (options.spawn ?? spawnBrowser)(options.browser.path, browserArgs(profileDir, forward?.port ?? null), join(agentDir, "browser.log"), browserEnv(options.host.env));
    } catch (err) {
      await forward?.close();
      throw err;
    }
    const pipe = new CdpPipe(browser.toBrowser, browser.fromBrowser);
    // What the door refuses is written down, by the command's name and the door's own sentence, never its parameters:
    // a tool that hangs because the door refused something must be explainable. New at every On, its owner's alone.
    const doorLog = join(agentDir, DOOR_LOG);
    writeFileSync(doorLog, "", { mode: 0o600 });
    let refusals = 0;
    const onRefused = (method: string, reason: string): void => {
      refusals += 1;
      if (refusals > MAX_DOOR_LOG_LINES) return;
      try {
        appendFileSync(doorLog, `refused ${method.replace(/[^A-Za-z0-9._]/g, "?").slice(0, 80)}: ${reason}\n`);
      } catch { /* a log that cannot be written must not stop the door */ }
    };
    const proxy = await CdpProxy.listen({ pipe, onRefused, ...(options.guardPrivate === undefined ? {} : { filter: options.guardPrivate }), ...(options.unfilteredForTest === true ? { unfilteredForTest: true } : {}) });
    // Written last, complete, and for its owner only: until it exists the agent has nothing to connect with.
    writeFileSync(configPath, `${JSON.stringify({ browser: { cdpEndpoint: proxy.endpoint, cdpHeaders: { Authorization: proxy.authorization.reveal() } } }, null, 2)}\n`, { mode: 0o600, flag: "wx" });
    return new AgentBrowserSession(options.agent, configPath, profileDir, browser, pipe, proxy, forward, options.quitGraceMs ?? 5000);
  }

  /** Where the door writes down what it refuses. */
  get doorLogPath(): string {
    return join(dirname(this.configPath), DOOR_LOG);
  }

  /** The most deeply nested command the door has passed on: its name and depth. */
  get deepestCommand(): { depth: number; method: string } {
    return this.#proxy.deepest;
  }

  /** The command with the most values the door has passed on: its name and the count. */
  get largestCommand(): { values: number; method: string } {
    return this.#proxy.largest;
  }

  /** Off. Safe to call more than once; resolves when the browser is gone and the secret is deleted. */
  stop(): Promise<void> {
    this.#stopped ??= this.#end();
    return this.#stopped;
  }

  async #end(): Promise<void> {
    // The door first: from here on the secret opens nothing, whatever happens next.
    rmSync(this.configPath, { force: true });
    await this.#proxy.close();
    const gone = (ms: number): Promise<boolean> => Promise.race([this.#browser.exited.then(() => true), new Promise<boolean>(resolve => setTimeout(() => resolve(false), ms))]);
    if (!this.#pipe.closed) {
      try { this.#pipe.send(JSON.stringify({ id: 2_000_000_001, method: "Browser.close" })); } catch { /* the pipe just ended */ }
    }
    if (!await gone(this.#graceMs)) {
      this.#browser.kill("SIGTERM");
      if (!await gone(this.#graceMs)) {
        this.#browser.kill("SIGKILL");
        await gone(this.#graceMs);
      }
    }
    this.#pipe.close();
    await this.#forward?.close();
    this.#onEnd();
  }
}
