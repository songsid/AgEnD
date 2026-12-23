/**
 * Where the AgEnD daemon runs, as the shell sees it.
 *
 * The shell never starts, stops or reads the daemon directly: it asks a `DaemonRuntime`. Today there is one, the
 * local runtime (`local-runtime.ts`): the daemon is a process on this computer, on AgEnD's own Node. The install-time
 * choice of M4 adds two more behind this same interface, without touching the window or the controller:
 *
 *   - WSL: the same five operations through `wsl.exe -d <distro> -- agend …`, and the token read inside the distro;
 *   - native Windows: the daemon as a Windows process.
 *
 * Everything that differs between those places is here: how to run a command, where the fleet's files are, and how
 * to reach its HTTP address. Nothing here knows about Electron.
 */
import type { Secret } from "./secret.js";

/**
 * Whether this fleet's own process is there, as far as it can be proven.
 *
 * A process id alone proves nothing: after a crash the id in a leftover file can belong to any program. "verified"
 * means all of this held at the moment of the look:
 *   - the fleet's lock is a fleet's record and names a living process of this person;
 *   - that process's command line is a fleet start;
 *   - the pid file, when there is one, names the same process;
 *   - and the process is tied to THIS fleet: it holds the listening socket on the fleet's address, or this shell
 *     started it for this folder itself, or it is the same lock record and process that was tied that way before.
 * No clock is compared anywhere: wall clocks jump (a laptop waking up), and a proof must not fail for that.
 */
export type FleetPresence =
  /** Nothing of this fleet runs: no lock and no pid file, or the process they name is gone or is some other program. */
  | { kind: "absent" }
  /**
   * A fleet-start process holds this folder's lock, but nothing ties it to this fleet yet: nothing listens on the
   * fleet's address so far (a fleet that someone else just started), or this system cannot tell who listens.
   * It is not proven, so it is neither stopped nor sent anything.
   */
  | { kind: "candidate"; pid: number; generation: string }
  | {
      kind: "verified";
      pid: number;
      /** The lock's own random value: it changes whenever a new fleet process takes the folder. */
      generation: string;
      /** The fleet has also written its `fleet.pid`, which is what `fleet stop` acts on. */
      pidFile: boolean;
    }
  /** Something holds the folder and it cannot be proven to be a fleet at all. `reason` is one sentence for the person. */
  | { kind: "unknown"; reason: string };

/** What one look at the daemon found. */
export interface DaemonProbe {
  /** Something answered HTTP on the fleet's address. Any status counts: a degraded fleet answers 503. */
  answering: boolean;
  /** `/health` said the fleet finished starting. False until then, and whenever nothing answers. */
  startupComplete: boolean;
  fleet: FleetPresence;
  /**
   * Whether the program listening on the fleet's address is the process that holds the fleet's lock: true, false, or
   * null when this system gives no way to tell. Null also when nothing answers or nothing holds the lock. The web
   * token and the session cookie are only ever sent to an address for which this is true.
   */
  listenerIsFleet: boolean | null;
}

/**
 * Whether a look proved that the program answering on the fleet's address is the fleet itself. The web token and the
 * dashboard's session cookie are sent only after a look for which this holds, taken immediately before.
 */
export function isProvenFleetListener(probe: DaemonProbe): boolean {
  return probe.answering && probe.fleet.kind === "verified" && probe.listenerIsFleet === true;
}

/** A start that was asked for. The daemon is its own process: this only reports how the command that started it ended. */
export interface StartHandle {
  /**
   * Resolves when the start command exits. With no service installed that command IS the daemon, so this resolves
   * when the fleet stops. With a service installed it hands over and exits 0 at once. So an exit means "failed" only
   * with a non-zero code before the fleet ever answered; the controller decides, from probes.
   */
  exited: Promise<{ code: number | null; signal: string | null }>;
}

export interface CommandOutcome {
  ok: boolean;
  /** One line for a person. Never a token or a code. */
  message: string;
}

export interface DaemonRuntime {
  readonly kind: "local";
  /** What the window shows so the person knows which fleet this is, e.g. the fleet's folder. */
  readonly label: string;
  /** The one origin the dashboard may be loaded from, `http://127.0.0.1:<port>`. Fixed for the life of the shell. */
  readonly origin: string;
  /** Where the output of the start command goes, for the person to read after a failed start. */
  readonly startLogPath: string;
  /**
   * Whether a lock left by a fleet that is gone can be told from a fleet that is starting. Where it cannot (no cheap
   * way to read another process's command line), a silent lock holder is shown as starting for a while and then
   * Start is offered: AgEnD's own start decides what the lock is worth.
   */
  readonly tellsLeftovers: boolean;

  probe(): Promise<DaemonProbe>;
  /**
   * Start this fleet as a process of its own. It must outlive the shell. Throws if the command cannot be run at all.
   * `stillWanted` is asked immediately before the process is started, in the same step: finding out what to run takes
   * a moment, and a start that is no longer asked for by then (the person chose another fleet) starts nothing.
   */
  start(stillWanted?: () => boolean): Promise<StartHandle>;
  /**
   * Ask this fleet, and no other, to stop. `generation` is the one a look just verified: the fleet is looked at again
   * immediately before the command is sent, and nothing is sent unless it is still that same verified process.
   * Resolves when the stop command has finished. `stillWanted` is asked after that last look and immediately before
   * the command is sent, in the same step: a stop that is no longer asked for by then sends nothing.
   */
  stop(generation: string, stillWanted?: () => boolean): Promise<CommandOutcome>;
  /** A one-time sign-in code for the dashboard, from the running fleet. Throws a message without secrets on failure. */
  issueSigninCode(): Promise<Secret>;
  /** The names of this fleet's agents, as its configuration lists them now. Empty when it cannot be read. */
  agents(): string[];
  /**
   * S-467: the fleet's agents as the browsers' panel needs them, from ONE read of the fleet's configuration: the
   * names, how each one's browser reaches it, what the person called it, and how many are left out. One read, so that
   * a row is never offered by one state of the file and judged by another. A runtime without this has agents that
   * are all "manual": the person connects the agent's tool by hand, as before.
   */
  agentBrowserSnapshot?(): AgentBrowserSnapshot;
}

export interface AgentBrowserSnapshot {
  /** The agents' names, as `agents()` gives them. */
  agents: string[];
  /** For every one of `agents`: how its browser reaches it. An agent with no entry here gets no browser ("unknown"). */
  facts: Record<string, AgentBrowserFact>;
  /**
   * What the person called each agent (`display_name`), by agent name. A Windows agent's own name is made from an
   * id (`windows-<id>`), which tells a person nothing; the panel and the On question show this beside it.
   */
  labels: Record<string, string>;
  /** How many of the fleet's agents are left out because their name cannot safely be a folder's name. */
  unlisted: number;
}

/**
 * How an agent's browser reaches it.
 *   - "manual": not a Windows agent of AgEnD's own kind; the config file is used by hand
 *   - "automatic": AgEnD gives the agent the browser's tools by itself, from its next message
 *   - the rest: an agent that gets no browser, and why. For a Windows agent AgEnD refuses the same at each message,
 *     by the same rule (src/agent-browser-link.ts, of which the app keeps a copy).
 *     "same-name": another agent's name differs from this one's only in capital letters, and on Windows the two are
 *     one folder. "work-folder": the agent's work folder touches the folder the browsers' files are kept in, so the
 *     agent could write its own "on" file. "unknown": it could not be told, and then the answer is no.
 *     The last three are AgEnD's own reading of its kept detection (`agentBrowserDetection`, in the copied rule
 *     file), on which AgEnD attaches a browser or does not. "detect-again": nothing is said there yet, or the last
 *     check failed; the person presses Detect again. "cli-too-old": a check that worked did not find a flag the
 *     browser needs. "sign-in": this computer's Claude Code is signed out
 */
export type AgentBrowserFact = "manual" | "automatic" | BlockedBrowserFact;
export type BlockedBrowserFact = "read-only" | "persistent" | "other-cli" | "other-computer" | "same-name" | "work-folder" | "unknown" | "detect-again" | "cli-too-old" | "sign-in";
export const blocksBrowser = (fact: AgentBrowserFact): fact is BlockedBrowserFact => fact !== "manual" && fact !== "automatic";
/** The fact of one agent. An agent nothing is known of gets no browser: "unknown", never "manual". */
export const browserFactOf = (facts: Readonly<Record<string, AgentBrowserFact>>, agent: string): AgentBrowserFact => Object.hasOwn(facts, agent) ? facts[agent]! : "unknown";

/** An error whose message is safe to show and log: it is written here, never copied from a response or a URL. */
export class RuntimeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RuntimeError";
  }
}
