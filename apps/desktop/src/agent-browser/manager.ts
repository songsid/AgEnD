/**
 * The shell's side of the agent browsers: which agent's browser is on, and turning one on or off.
 *
 * Off is where everything starts: no browser exists until a person turns one on for one agent. Each On starts a
 * helper process of its own (helper.ts), which starts that agent's browser and holds its door. The shell keeps only
 * what it shows: the state, and the path of the config file the agent's Playwright MCP is pointed at. It never holds
 * a secret, a pipe or a listening socket.
 */
import type { BrowserChoice } from "./browser-path.js";
import { isAgentName } from "./browser-path.js";
import type { FilterOptions } from "./cdp-filter.js";
import type { FromHelper, ToHelper } from "./helper.js";
import { FIRST_PAGE_MS } from "./session.js";

export type BrowserState = "off" | "starting" | "on" | "stopping" | "failed";

export interface AgentBrowserStatus {
  agent: string;
  state: BrowserState;
  /** Where the agent's Playwright MCP config is while the browser is on; empty otherwise. */
  configPath: string;
  /** Why it failed, in this app's words; empty otherwise. */
  detail: string;
}

/** A started helper process, as the manager sees it. Electron's utility process in the shell, a Node child in tests. */
export interface HelperHandle {
  send(message: ToHelper): void;
  onMessage(listener: (message: FromHelper) => void): void;
  /** Called once when the process is gone, however it ended. */
  onExit(listener: () => void): void;
  kill(): void;
}

export interface ManagerOptions {
  /** `<shell data>/agent-browsers`. */
  dataDir: string;
  /** S-467: `<AgEnD home>/agent-browsers`, where each agent's config file is written so that AgEnD finds it. Not named: beside the profile, as before. */
  linkDir?: string;
  /** The browser to start, or null when this computer has none: then nothing can be turned on, and the reason is shown. */
  browser: BrowserChoice | null;
  startHelper: () => HelperHandle;
  guardPrivate?: FilterOptions;
  /** How long a helper gets to report "started", and to end after "stop". */
  startTimeoutMs?: number;
  stopTimeoutMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}

interface Entry {
  status: AgentBrowserStatus;
  helper: HelperHandle | null;
  timer: unknown;
}

/**
 * How long a whole start may take before the app gives up on it and ends the helper: the wait for the browser's
 * first page (`FIRST_PAGE_MS`) and time around it for the helper to start and the door to open. Longer than that
 * wait on purpose: a browser that shows no page must fail by the session's own limit, which takes the browser down
 * in order and says what happened.
 */
export const START_TIMEOUT_MS = FIRST_PAGE_MS + 15_000;

export const NO_BROWSER = "No Chrome was found on this computer, and no Chromium is configured";

export class AgentBrowsers {
  readonly #options: ManagerOptions;
  readonly #entries = new Map<string, Entry>();
  readonly #listeners = new Set<() => void>();
  readonly #setTimer: (fn: () => void, ms: number) => unknown;
  readonly #clearTimer: (timer: unknown) => void;

  constructor(options: ManagerOptions) {
    this.#options = options;
    this.#setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.#clearTimer = options.clearTimer ?? (timer => clearTimeout(timer as NodeJS.Timeout));
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Every browser this shell has turned on at some point, whatever its state now. */
  known(): AgentBrowserStatus[] {
    return [...this.#entries.values()].map(entry => entry.status);
  }

  /** The state of each named agent's browser. An agent that was never turned on is off. */
  list(agents: readonly string[]): AgentBrowserStatus[] {
    return agents.filter(isAgentName).map(agent => this.#entries.get(agent)?.status ?? { agent, state: "off", configPath: "", detail: "" });
  }

  #set(agent: string, entry: Entry, state: BrowserState, detail = "", configPath = ""): void {
    entry.status = { agent, state, detail, configPath };
    for (const listener of this.#listeners) {
      try { listener(); } catch { /* one listener must not silence the rest */ }
    }
  }

  #clearTimerOf(entry: Entry): void {
    if (entry.timer !== null) this.#clearTimer(entry.timer);
    entry.timer = null;
  }

  /** On, for one agent. Does nothing unless that agent's browser is off or failed. */
  turnOn(agent: string): void {
    if (!isAgentName(agent)) return;
    const existing = this.#entries.get(agent);
    if (existing !== undefined && existing.status.state !== "off" && existing.status.state !== "failed") return;
    const entry: Entry = { status: { agent, state: "off", configPath: "", detail: "" }, helper: null, timer: null };
    this.#entries.set(agent, entry);
    const browser = this.#options.browser;
    if (browser === null) {
      this.#set(agent, entry, "failed", NO_BROWSER);
      return;
    }
    let helper: HelperHandle;
    try {
      helper = this.#options.startHelper();
    } catch {
      this.#set(agent, entry, "failed", "The browser's helper process could not be started");
      return;
    }
    entry.helper = helper;
    this.#set(agent, entry, "starting");
    helper.onMessage(message => {
      if (this.#entries.get(agent) !== entry || message.agent !== agent) return;
      if (message.type === "started" && entry.status.state === "starting") {
        this.#clearTimerOf(entry);
        this.#set(agent, entry, "on", "", message.configPath);
      } else if (message.type === "failed") {
        this.#clearTimerOf(entry);
        this.#set(agent, entry, "failed", message.message);
      }
    });
    helper.onExit(() => {
      if (this.#entries.get(agent) !== entry) return;
      this.#clearTimerOf(entry);
      entry.helper = null;
      // Gone after "failed" keeps the reason. Gone while starting, without a word, is a failure too. Otherwise: off.
      if (entry.status.state === "failed") return;
      if (entry.status.state === "starting") this.#set(agent, entry, "failed", "The browser could not be started");
      else this.#set(agent, entry, "off");
    });
    entry.timer = this.#setTimer(() => {
      entry.timer = null;
      if (entry.status.state !== "starting") return;
      this.#set(agent, entry, "failed", "The browser did not start in time");
      helper.kill();
    }, this.#options.startTimeoutMs ?? START_TIMEOUT_MS);
    helper.send({ type: "start", agent, dataDir: this.#options.dataDir, ...(this.#options.linkDir === undefined ? {} : { linkDir: this.#options.linkDir }), browser, ...(this.#options.guardPrivate === undefined ? {} : { guardPrivate: this.#options.guardPrivate }) });
  }

  /** Off, for one agent: its browser closes, its door closes, its secret is deleted. */
  turnOff(agent: string): void {
    const entry = this.#entries.get(agent);
    if (entry === undefined || entry.helper === null || (entry.status.state !== "on" && entry.status.state !== "starting")) return;
    const helper = entry.helper;
    this.#clearTimerOf(entry);
    this.#set(agent, entry, "stopping");
    helper.send({ type: "stop" });
    // A helper that does not end by itself is ended: Off must be Off.
    entry.timer = this.#setTimer(() => {
      entry.timer = null;
      helper.kill();
    }, this.#options.stopTimeoutMs ?? 15_000);
  }

  /** Off for every agent: called when the shell quits. Agent browsers never outlive the shell. */
  turnAllOff(): void {
    for (const agent of this.#entries.keys()) this.turnOff(agent);
  }
}
