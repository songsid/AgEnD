/**
 * What the shell's page shows about the agents' browsers, and when a browser must be turned off: words, switches and
 * rules, worked out here so that they can be tested without a window. The page shows this and decides nothing.
 */
import type { NotHeld } from "./agent-browser/home-owner.js";
import type { AgentBrowserStatus, BrowserState } from "./agent-browser/manager.js";
import type { FleetState } from "./controller.js";
import { blocksBrowser, browserFactOf, type AgentBrowserFact, type AgentBrowserSnapshot, type DaemonRuntime } from "./daemon-runtime.js";
import type { Strings } from "./strings.js";

export interface BrowserRow {
  agent: string;
  /** What the row shows for the agent: the name it was given, or its own name when it was given none. May be cut short by the page. */
  label: string;
  /** Beside a given name, and never cut short: the agent's own name, which says which agent this is. Empty when `label` is the own name. */
  ownName: string;
  state: BrowserState;
  stateText: string;
  /** What the row's one button would do, or null when there is nothing to press. */
  action: "on" | "off" | null;
  actionText: string;
  /** While the browser is on: the file to point this agent's Playwright MCP at. Empty otherwise. */
  configPath: string;
  /** Why it failed, or why this agent gets no browser; empty otherwise. */
  detail: string;
  /** Under the file's path while the browser is on: how the agent comes to use it. The second line may be empty. */
  howTo: string;
  restartNote: string;
}

export interface BrowsersView {
  /** False when the app's settings switch the agents' browsers off: the window then offers nothing for them. */
  enabled: boolean;
  /** The bar's button, and what it says while the panel is open. */
  openText: string;
  closeText: string;
  intro: string;
  /** A line under the intro: why nothing is listed, or why nothing can be turned on. Empty when all is as usual. */
  empty: string;
  configLabel: string;
  howTo: string;
  restartNote: string;
  copyText: string;
  rows: BrowserRow[];
}

/** How many looks "Cannot confirm" must last before the agents' browsers are turned off. */
export const LOST_PROOFS_BEFORE_OFF = 3;

/**
 * The agents a browser may be turned ON for right now: the fleet's own list, and only while the fleet is running,
 * which the controller says only of a fleet whose process it has proven. Before that the list is not read at all.
 */
export function listedAgents(state: FleetState, agents: () => string[]): string[] {
  return state === "running" ? agents() : [];
}

/**
 * The browsers to show. While the fleet runs: one row per agent of the fleet. While the fleet cannot be confirmed:
 * only the browsers that are still on, so that a person can turn them off; nothing can be turned on. Otherwise none.
 */
export function shownBrowsers(state: FleetState, listed: readonly AgentBrowserStatus[], known: readonly AgentBrowserStatus[]): AgentBrowserStatus[] {
  if (state === "running") return [...listed];
  if (state === "unclear") return known.filter(status => status.state === "on" || status.state === "starting" || status.state === "stopping");
  return [];
}

const NO_AGENTS: AgentBrowserSnapshot = { agents: [], facts: {}, labels: {}, unlisted: 0 };

/**
 * The fleet's agents for the browsers, from one read: read only while the fleet is running, which the controller says
 * only of a fleet whose process it has proven. A runtime that knows nothing of Windows agents has agents that are all
 * "manual".
 */
export function agentSnapshot(state: FleetState, runtime: Pick<DaemonRuntime, "agents" | "agentBrowserSnapshot">): AgentBrowserSnapshot {
  if (state !== "running") return NO_AGENTS;
  if (runtime.agentBrowserSnapshot !== undefined) return runtime.agentBrowserSnapshot();
  const agents = runtime.agents(), facts: Record<string, AgentBrowserFact> = Object.create(null) as Record<string, AgentBrowserFact>;
  for (const agent of agents) facts[agent] = "manual";
  return { agents, facts, labels: {}, unlisted: 0 };
}

/**
 * `mayOn`: whether a browser may be turned on now (`mayTurnOn`). The row offers On by the same rule the main process decides it by.
 * `facts` (S-467): how each agent's browser reaches it. An agent that gets none is shown with the reason and without
 * On; Off stays for a browser that is still on. An agent AgEnD serves by itself is told so, in place of the manual steps.
 * While the fleet runs, an agent that the given `facts` do not name gets no browser ("unknown"): nothing known is never a yes.
 * `notHere`: this app does not hold this AgEnD home's browsers. "held": another desktop app on this computer does.
 * "unknown": it could not be made sure that none does. "unsupported": this system has no way to hold a home yet
 * (macOS). Then nothing can be turned on here, and the panel says why.
 */
export function browsersView(state: FleetState, shown: readonly AgentBrowserStatus[], strings: Strings, enabled = true, mayOn: boolean = state === "running", facts?: Readonly<Record<string, AgentBrowserFact>>, labels: Readonly<Record<string, string>> = {}, unlisted = 0, notHere: "" | NotHeld = ""): BrowsersView {
  const words = strings.browsers;
  // Switched off in the settings: no row, no button, whatever the fleet's state. The main process refuses On as well.
  if (!enabled) return { enabled: false, openText: words.open, closeText: words.close, intro: "", empty: "", configLabel: "", howTo: "", restartNote: "", copyText: "", rows: [] };
  const rows = shown.map((status): BrowserRow => {
    // The facts are read only while the fleet runs. In any other state nothing can be turned on anyway, and no reason is shown.
    // No facts given at all: a caller that knows nothing of Windows agents, whose agents are all "manual".
    const fact: AgentBrowserFact = state === "running" && facts !== undefined ? browserFactOf(facts, status.agent) : "manual", blocked = blocksBrowser(fact);
    /** Neither the file nor any steps: for an agent that gets no browser, and while the panel shows the fleet as anything but running. */
    const quiet = blocked || state !== "running";
    const action = status.state === "on" ? "off" : !blocked && notHere === "" && mayOn && state === "running" && (status.state === "off" || status.state === "failed") ? "on" : null;
    const names = agentNames(status.agent, labels);
    return {
      agent: status.agent,
      label: names.label,
      ownName: names.ownName,
      state: status.state,
      stateText: words.state[status.state],
      action,
      actionText: action === "off" ? words.turnOff : words.turnOn,
      // A path is shown only for a browser that is on: the file does not exist otherwise. And never for an agent
      // that gets no browser: a row can turn blocked while its browser is still on (a detection that changed, a
      // setting), and until the browser is off (Off is pressed, or the app's own watch turns it off) it would
      // otherwise show the file and the steps for setting it up by hand, right under the sentence that says this
      // agent cannot use a browser (S-599).
      // Nor while the panel shows the fleet as anything but running: the facts are not read then, so nothing is
      // known of how this agent gets its browser, and an agent that AgEnD serves by itself would be shown the
      // steps for setting it up by hand. Such a row has Off and nothing else. It goes by the state that is shown:
      // after a first check that gave no answer the panel can still show "running" for a moment, and in that
      // moment a row keeps its path (On is off already).
      configPath: status.state === "on" && !quiet ? status.configPath : "",
      detail: blocked ? words.blocked[fact] : status.state === "failed" ? status.detail : "",
      howTo: quiet ? "" : fact === "automatic" ? words.automatic : words.howTo,
      restartNote: quiet || fact === "automatic" ? "" : words.restartNote,
    };
  });
  const empty = notHere === "held" ? words.otherApp : notHere === "unknown" ? words.cannotHold : notHere === "unsupported" ? words.notOnThisSystem : state === "unclear" ? words.unconfirmed : state !== "running" ? words.notRunning : rows.length === 0 ? words.none : "";
  // `unlisted`: agents whose name cannot be a folder's name are not in the list. That is said, so that nobody looks for them in vain.
  const missing = state === "running" && unlisted > 0 ? words.unlisted.replace("{count}", () => String(unlisted)) : "";
  return { enabled: true, openText: words.open, closeText: words.close, intro: words.intro, empty: [empty, missing].filter(text => text !== "").join(" "), configLabel: words.configLabel, howTo: words.howTo, restartNote: words.restartNote, copyText: words.copy, rows };
}

/**
 * The agents whose browser must be turned off now.
 * - The fleet was not proven for `LOST_PROOFS_BEFORE_OFF` completed looks in a row: all of them. What each of those
 *   looks said instead does not matter, and neither does what the window still shows: the shown state smooths one odd
 *   look over, and looks that keep changing their reason ("cannot confirm", then "another program") would otherwise
 *   never end a browser.
 * - Fewer than that, and the fleet shows as running: those whose agent is no longer in the fleet.
 * - Fewer than that, and the fleet cannot be confirmed: none yet. One unreadable look must not take a browser away
 *   from an agent in the middle of its work.
 * - Anything else (stopped, stopping, starting, a problem, another program on the address): all of them, at once.
 */
export function browsersToTurnOff(state: FleetState, listed: readonly string[], known: readonly AgentBrowserStatus[], lostProofs: number): string[] {
  const live = known.filter(status => status.state === "on" || status.state === "starting");
  if (lostProofs >= LOST_PROOFS_BEFORE_OFF) return live.map(status => status.agent);
  if (state === "running") return live.filter(status => !listed.includes(status.agent)).map(status => status.agent);
  if (state === "unclear") return [];
  return live.map(status => status.agent);
}

/**
 * Whether a browser may be turned ON now. Unlike keeping one, this needs the latest completed look itself to have
 * proven the fleet (not a state that is still shown from an earlier look), and the fleet to be the one the person
 * chose to use.
 */
/**
 * What a person reads for an agent, in two parts: the name it was given, and the agent's own name. The given name
 * (`display_name`) can be changed, also at the agent's own request, so by itself it does not say which agent this is;
 * the agent's own name cannot be changed. A Windows agent's own name is `windows-<id>`: its first part is shown.
 * An agent that was given no name has its own name as the label, and nothing beside it.
 */
export function agentNames(agent: string, labels: Readonly<Record<string, string>>): { label: string; ownName: string } {
  if (!Object.hasOwn(labels, agent)) return { label: agent, ownName: "" };
  return { label: labels[agent]!, ownName: /^(windows-[0-9a-f]{8})-[0-9a-f-]{27}$/.exec(agent)?.[1] ?? agent };
}

/** How much of a given name the On question shows. The agent's own name beside it is always shown whole. */
export const GIVEN_NAME_SHOWN = 40;

/**
 * The two parts in one line, for the On question: "<given name> (<own name>)". A long given name is cut, so that the
 * own name, which says which agent this is, is never what falls off the end.
 */
export function agentLabel(agent: string, labels: Readonly<Record<string, string>>): string {
  const { label, ownName } = agentNames(agent, labels);
  if (ownName === "") return label;
  const given = [...label];
  return `${given.length > GIVEN_NAME_SHOWN ? `${given.slice(0, GIVEN_NAME_SHOWN).join("")}…` : label} (${ownName})`;
}

/** The agents a browser may be on for: the fleet's, without those that get none (`facts`), and none that `facts` does not name. */
export function agentsWithBrowser(listed: readonly string[], facts: Readonly<Record<string, AgentBrowserFact>>): string[] {
  return listed.filter(agent => !blocksBrowser(browserFactOf(facts, agent)));
}

export function mayTurnOn(fleet: { state: FleetState; proven: boolean }, chosen: boolean): boolean {
  return chosen && fleet.state === "running" && fleet.proven;
}
