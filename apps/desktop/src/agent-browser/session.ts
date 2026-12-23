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
import { appendFileSync, chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, normalize } from "node:path";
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
  /** S-467: `<AgEnD home>/agent-browsers`. When named, the config file is written to `<linkDir>/<agent>/` instead of beside the profile. */
  linkDir?: string;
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
  /** How long the browser gets to show its first page before On fails (`browserHasPage`). */
  firstPageMs?: number;
  /**
   * The start is no longer wanted (Off, or the app going away, while the browser is still starting). The start then
   * ends at once, takes down what it started in the usual order (asked to quit, waited for, ended), and fails.
   */
  cancel?: AbortSignal;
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

/**
 * How long a browser gets to show its first page. A first start on a slow computer, with a new profile, takes a while.
 * The app's own limit on a whole start (`START_TIMEOUT_MS`, manager.ts) is longer than this, so that a browser that
 * shows no page fails here, in its own words, and not there.
 */
export const FIRST_PAGE_MS = 45_000;

/**
 * Waits until the browser answers on its pipe and has its first page, and says how long that took; null when it did
 * not within the limit, or the pipe was lost.
 *
 * Why: a browser that was started a moment ago takes commands before it has opened its window. A client that asks
 * such a browser for a new tab can wait for it without end (Windows run 51377329520: the first message's tools never
 * answered, the next message's did). So the door is opened, and the agent's file written, only for a browser that
 * shows a page.
 *
 * It asks `Target.getTargets`, one question at a time, and reads only the answer to its own question. The door does
 * not exist yet, so no client's answer can be taken, and no answer of these questions can reach a client: the next
 * question is asked only after the last one was answered, and a question still open at the limit ends the session.
 */
export function browserHasPage(pipe: CdpPipe, limitMs: number = FIRST_PAGE_MS, pauseMs = 200, cancel?: AbortSignal): Promise<number | null> {
  const began = Date.now();
  return new Promise(resolve => {
    let id = 0, done = false, again: NodeJS.Timeout | null = null;
    const cancelled = (): void => end(null);
    const end = (value: number | null): void => {
      if (done) return;
      done = true;
      clearTimeout(limit);
      clearInterval(watch);
      cancel?.removeEventListener("abort", cancelled);
      if (again !== null) clearTimeout(again);
      pipe.onMessage = () => { /* nobody listens until the door does */ };
      resolve(value);
    };
    const limit = setTimeout(() => end(null), limitMs);
    const watch = setInterval(() => { if (pipe.closed) end(null); }, 50);
    // No longer wanted: the wait ends now, and whoever waited takes the browser down.
    if (cancel?.aborted) { end(null); return; }
    cancel?.addEventListener("abort", cancelled, { once: true });
    const ask = (): void => {
      again = null;
      if (done) return;
      if (pipe.closed) { end(null); return; }
      id += 1;
      pipe.send(JSON.stringify({ id, method: "Target.getTargets" }));
    };
    pipe.onMessage = message => {
      let answer: { id?: unknown; result?: { targetInfos?: unknown } };
      try { answer = JSON.parse(message) as typeof answer; } catch { return; }
      if (typeof answer !== "object" || answer === null || answer.id !== id) return;      // an event, or nothing of ours
      const targets = Array.isArray(answer.result?.targetInfos) ? answer.result.targetInfos as unknown[] : [];
      if (targets.some(target => typeof target === "object" && target !== null && (target as { type?: unknown }).type === "page")) end(Date.now() - began);
      else again = setTimeout(ask, pauseMs);
    };
    ask();
  });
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

/** What a session holds, as far as it got: a start that failed half-way has only some of these. */
interface Parts {
  configPath: string;
  /** The config file as this session wrote it; null when it never did. Only that very file is this session's to remove. */
  ownConfig: FileIdentity | null;
  proxy: CdpProxy | null;
  pipe: CdpPipe | null;
  browser: SpawnedBrowser;
  forward: ForwardProxy | null;
  graceMs: number;
}

/** Which file a path names: a later file under the same name is another one. */
interface FileIdentity { ino: bigint; dev: bigint; birthtimeNs: bigint }
const identityOf = (path: string): FileIdentity | null => {
  try { const stat = lstatSync(path, { bigint: true }); return stat.isFile() ? { ino: stat.ino, dev: stat.dev, birthtimeNs: stat.birthtimeNs } : null; } catch { return null; }
};

/**
 * Takes a session down, whole or half-started. Each step runs whatever became of the one before it: a config file
 * that cannot be removed must not leave the door open or the browser running, and a door that fails to close must
 * not leave the browser running. Never throws.
 */
async function shutDown(parts: Parts): Promise<void> {
  const step = async (work: () => unknown): Promise<void> => { try { await work(); } catch { /* the steps after this one still run */ } };
  // Only the file this session wrote. One that was put there by someone else (before this session could write its
  // own, or in its place afterwards) is theirs: it is neither this session's secret nor this session's to delete.
  const removeConfig = (): void => {
    const now = identityOf(parts.configPath), own = parts.ownConfig;
    if (own === null || now === null || now.ino !== own.ino || now.dev !== own.dev || now.birthtimeNs !== own.birthtimeNs) return;
    rmSync(parts.configPath, { force: true });
  };
  // The door first: from here on the secret opens nothing, whatever happens next.
  await step(removeConfig);
  await step(() => parts.proxy?.close());
  const gone = (ms: number): Promise<boolean> => Promise.race([parts.browser.exited.then(() => true), new Promise<boolean>(resolve => setTimeout(() => resolve(false), ms))]);
  await step(() => { if (parts.pipe !== null && !parts.pipe.closed) parts.pipe.send(JSON.stringify({ id: 2_000_000_001, method: "Browser.close" })); });
  let left = !await gone(parts.graceMs);
  if (left) { await step(() => parts.browser.kill("SIGTERM")); left = !await gone(parts.graceMs); }
  if (left) { await step(() => parts.browser.kill("SIGKILL")); await gone(parts.graceMs); }
  await step(() => parts.pipe?.close());
  await step(() => parts.forward?.close());
  // Once more, in case it could not be removed while the browser still ran. The door is closed by now in any case.
  await step(removeConfig);
}

/** The folder for the agents' config files in AgEnD's home: absolute and normalised, like the data folder. */
function checkedLinkDir(dir: string): string {
  if (!isAbsolute(dir) || normalize(dir) !== dir) throw new Error("the data folder must be an absolute, normalised path");
  return dir;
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
  readonly #ownConfig: FileIdentity | null;
  readonly #agentDir: string;
  #stopped: Promise<void> | null = null;
  #onEnd: () => void = () => { /* nobody listens yet */ };

  private constructor(agent: string, configPath: string, agentDir: string, ownConfig: FileIdentity | null, profileDir: string, browser: SpawnedBrowser, pipe: CdpPipe, proxy: CdpProxy, forward: ForwardProxy | null, graceMs: number) {
    this.agent = agent;
    this.configPath = configPath;
    this.#agentDir = agentDir;
    this.#ownConfig = ownConfig;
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
    // Where the config file goes. By default beside the profile. With `linkDir` (S-467) into a folder of AgEnD's own
    // home, `<linkDir>/<agent>/`, where AgEnD looks for it when a message for this agent is about to run. The
    // profile, the browser's log and the door's log stay with the app either way.
    const configDir = options.linkDir === undefined ? agentDir : join(checkedLinkDir(options.linkDir), options.agent);
    const configPath = join(configDir, CONFIG_FILE);
    if (configDir !== agentDir) { mkdirSync(configDir, { recursive: true, mode: 0o700 }); chmodSync(configDir, 0o700); }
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
    const graceMs = options.quitGraceMs ?? 5000;
    let pipe: CdpPipe | null = null, proxy: CdpProxy | null = null, ownConfig: FileIdentity | null = null, firstPageMs: number | null = null;
    // Until the session exists, a lost pipe is only noted; from then on it ends the session.
    let lostEarly = false, onPipeLost = (): void => { lostEarly = true; };
    try {
      pipe = new CdpPipe(browser.toBrowser, browser.fromBrowser);
      // No door, and no file for the agent, before the browser shows its first page.
      firstPageMs = await browserHasPage(pipe, options.firstPageMs ?? FIRST_PAGE_MS, 200, options.cancel);
      if (options.cancel?.aborted) throw new Error("The start was cancelled");
      if (firstPageMs === null) throw new Error("The browser did not show a page");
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
      proxy = await CdpProxy.listen({ pipe, onRefused, onPipeLost: () => onPipeLost(), ...(options.guardPrivate === undefined ? {} : { filter: options.guardPrivate }), ...(options.unfilteredForTest === true ? { unfilteredForTest: true } : {}) });
      // Written last, complete, and for its owner only: until it exists the agent has nothing to connect with.
      writeFileSync(configPath, `${JSON.stringify({ browser: { cdpEndpoint: proxy.endpoint, cdpHeaders: { Authorization: proxy.authorization.reveal() } } }, null, 2)}\n`, { mode: 0o600, flag: "wx" });
      ownConfig = identityOf(configPath);
      // The browser, or its pipe, went away while this was under way: there is nothing to hand out.
      if (lostEarly || pipe.closed) throw new Error("The browser could not be started");
    } catch (err) {
      // Whatever was started is taken down again: the browser is not left running without a session, nor the door open.
      await shutDown({ configPath, ownConfig, proxy, pipe, browser, forward, graceMs });
      throw err;
    }
    const session = new AgentBrowserSession(options.agent, configPath, agentDir, ownConfig, profileDir, browser, pipe, proxy, forward, graceMs);
    session.firstPageMs = firstPageMs ?? 0;
    onPipeLost = () => { void session.stop(); };
    // Lost between the look above and now.
    if (lostEarly || pipe.closed) void session.stop();
    return session;
  }

  /** How long the browser took to show its first page at On, in milliseconds. For records. */
  firstPageMs = 0;

  /** Where the door writes down what it refuses. */
  get doorLogPath(): string {
    return join(this.#agentDir, DOOR_LOG);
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
    await shutDown({ configPath: this.configPath, ownConfig: this.#ownConfig, proxy: this.#proxy, pipe: this.#pipe, browser: this.#browser, forward: this.#forward, graceMs: this.#graceMs });
    try { this.#onEnd(); } catch { /* the session is over whatever its listener does */ }
  }
}
