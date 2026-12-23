/**
 * The shell's one window.
 *
 * It holds two pages that share nothing:
 *
 *   - the shell's own page, the bar with the fleet's state and the Start and Stop buttons. It is served from the app's
 *     own files over a private scheme, runs sandboxed, and can do four things through its preload: read the state,
 *     start, stop, and ask for the dashboard again;
 *   - the dashboard, in a view below the bar. It is the fleet's web page and is treated as any web page: sandboxed,
 *     no preload, no way to call the shell, a session of its own, and kept on the dashboard's origin.
 *
 * Closing the window quits the shell and leaves the fleet as it is. The fleet is a process of its own
 * (`local-runtime.ts`); only the Stop button, after a confirmation, stops it.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BrowserWindow, Menu, WebContentsView, clipboard, dialog, ipcMain, protocol, session, shell, utilityProcess, type App, type IpcMainInvokeEvent } from "electron";
import { chooseBrowser } from "./agent-browser/browser-path.js";
import type { FromHelper } from "./agent-browser/helper.js";
import { helperEnv } from "./agent-browser/helper-env.js";
import { AgentBrowsers, type HelperHandle } from "./agent-browser/manager.js";
import { takeBrowserHome, type NotHeld } from "./agent-browser/home-owner.js";
import { removeLeftoverConfigs } from "./agent-browser/session.js";
import { agentLabel, agentSnapshot, agentsWithBrowser, browsersToTurnOff, browsersView, mayTurnOn, shownBrowsers, type BrowsersView } from "./browsers-view.js";
import { fleetActions } from "./fleet-actions.js";
import { readChoice, setupView, writeChoice, type InstallWhere, type PcFacts, type SetupView } from "./install-choice.js";
import { inspectPc } from "./pc-facts.js";
import type { ShellConfig } from "./config.js";
import { DaemonController, type ControllerOptions } from "./controller.js";
import { closeDashboard, dashboardUserAgent, openDashboard, savedSessionStatus } from "./dashboard.js";
import type { AgentBrowserSnapshot, DaemonRuntime } from "./daemon-runtime.js";
import { guardDashboard, guardEveryContents, guardShellPage, lockDashboardSession } from "./hardening.js";
import { LocalRuntime } from "./local-runtime.js";
import { loopbackRequest } from "./loopback-http.js";
import { SHELL_SCHEME, SHELL_SCHEME_PRIVILEGES } from "./policy.cjs";
import { stringsFor, type Strings } from "./strings.js";
import { barView, type DashboardState, type Status } from "./view.js";

export type { DashboardState, Status } from "./view.js";

export const SHELL_PAGE = `${SHELL_SCHEME}://app/chrome.html`;
/**
 * Where the dashboard's cookies live: apart from the shell's own page, and one jar per fleet, named by the fleet's
 * folder and its address together. Browsers keep cookies per host name and ignore the port, so with one jar a second
 * fleet on this computer would be sent the first one's session cookie; and with a jar per port only, so would a
 * different fleet that later runs on the same port. `persist:` keeps the sign-in between runs.
 */
export function dashboardPartition(fleetLabel: string, origin: string): string {
  return `persist:agend-dashboard-${createHash("sha256").update(`${fleetLabel}\n${origin}`).digest("hex").slice(0, 24)}`;
}
/** Height of the shell's bar; the dashboard view starts below it. Matches `--bar-height` in chrome.css. */
export const BAR_HEIGHT = 56;
/**
 * Height of the row under the bar that holds the reason for a problem (`--reason-height` in chrome.css). While a
 * reason is shown the dashboard starts that much lower, so the reason is never covered and has the window's width.
 */
export const REASON_HEIGHT = 40;

const here = dirname(fileURLToPath(import.meta.url));

/** Files the private scheme serves. A fixed list: a request names one of these or gets nothing. */
const SHELL_FILES: Readonly<Record<string, string>> = {
  "/chrome.html": "text/html; charset=utf-8",
  "/chrome.css": "text/css; charset=utf-8",
  "/chrome.js": "text/javascript; charset=utf-8",
};

const SHELL_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/**
 * Must be called before the app is ready: a scheme's privileges cannot be given later. The production entry
 * (`main.cts`) does this itself, synchronously; this is for an entry that is an ES module, such as the test harness.
 */
export function registerShellScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: SHELL_SCHEME, privileges: { ...SHELL_SCHEME_PRIVILEGES } }]);
}

export interface ShellOptions {
  config: ShellConfig;
  /** A folder of the shell's own, for the start command's output. */
  logDir: string;
  locale: string;
  /** Replaced by the tests: hands an address to the system browser. */
  openExternal?: (url: string) => void;
  /** Replaced by the tests: asks the person whether to stop the fleet. */
  confirmStop?: (window: BrowserWindow, strings: Strings) => Promise<boolean>;
  /** Replaced by the tests: wraps the runtime, e.g. to count the sign-in codes that were asked for. */
  wrapRuntime?: (runtime: DaemonRuntime) => DaemonRuntime;
  controller?: ControllerOptions;
  /** A folder of the shell's own, under which each agent's browser keeps its profile. */
  dataDir: string;
  /** Replaced by the tests: asks the person before the first On for an agent. */
  confirmBrowserOn?: (window: BrowserWindow, strings: Strings, agent: string) => Promise<boolean>;
  /**
   * The first page. `required`: whether this system has the choice at all (Windows; the tests say so themselves).
   * `inspect`: what was found on this PC.
   */
  setup?: { required?: boolean; inspect?: () => Promise<PcFacts> };
}

export interface RunningShell {
  window: BrowserWindow;
  dashboardView: WebContentsView;
  controller: DaemonController;
  runtime: DaemonRuntime;
  browsers: AgentBrowsers;
  status(): Status;
}

/** Asked before the first On for an agent in this run of the shell. "Cancel" is the default. */
async function askToTurnOn(window: BrowserWindow, strings: Strings, agent: string): Promise<boolean> {
  const { response } = await dialog.showMessageBox(window, {
    type: "warning",
    // As text, whatever it holds: a name with "$&" in it is not a pattern.
    message: strings.browsers.confirmTitle.replace("{agent}", () => agent),
    detail: strings.browsers.confirmDetail,
    buttons: [strings.browsers.turnOn, strings.cancel],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  });
  return response === 0;
}

/** Electron's utility process as the manager's helper: a process of its own, with an environment picked by name. */
function startBrowserHelper(): HelperHandle {
  const child = utilityProcess.fork(join(here, "agent-browser", "helper.js"), ["--agend-agent-browser-helper"], {
    serviceName: "AgEnD agent browser",
    stdio: "ignore",
    env: helperEnv(process.env),
  });
  return {
    send: message => child.postMessage(message),
    onMessage: listener => { child.on("message", (message: unknown) => listener(message as FromHelper)); },
    onExit: listener => { child.once("exit", () => listener()); },
    kill: () => { child.kill(); },
  };
}

async function askToStop(window: BrowserWindow, strings: Strings): Promise<boolean> {
  const { response } = await dialog.showMessageBox(window, {
    type: "warning",
    message: strings.confirmStopTitle,
    detail: strings.confirmStopDetail,
    buttons: [strings.stop, strings.cancel],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  });
  return response === 0;
}

/** The variable AgEnD reads (its src/agent-browser-link.ts): the absolute path of Playwright MCP's `cli.js`. */
const AGENT_BROWSER_MCP_CLI_ENV = "AGEND_AGENT_BROWSER_MCP_CLI";
/** Playwright MCP as this app carries it, or null when it is not installed with the app. */
function playwrightMcpCli(): string | null {
  try {
    const cli = join(dirname(createRequire(import.meta.url).resolve("@playwright/mcp/package.json")), "cli.js");
    return existsSync(cli) ? cli : null;
  } catch { return null; }
}

/** Call once, after `app.whenReady()`. */
export async function startShell(app: App, options: ShellOptions): Promise<RunningShell> {
  const strings = stringsFor(options.locale);
  // Where the first page comes before any fleet (Windows), a fleet.yaml that cannot be used must not keep that page
  // from showing: the runtime then says so on every look, and the person can still choose WSL. Elsewhere it stops the start.
  const firstPageComesFirst = options.setup?.required ?? process.platform === "win32";
  // S-467: an AgEnD this app starts is told where Playwright MCP is, so that it can give an agent whose browser is on
  // the browser's tools. The program an agent's CLI runs is named here, by the app, and never by a file in a folder.
  const browserTools = options.config.agentBrowser?.enabled !== false ? playwrightMcpCli() : null;
  const local = new LocalRuntime(options.config.runtime, process.env, options.logDir, undefined, firstPageComesFirst ? "report" : "throw", browserTools === null ? {} : { [AGENT_BROWSER_MCP_CLI_ENV]: browserTools });
  const runtime = options.wrapRuntime ? options.wrapRuntime(local) : local;
  const origin = runtime.origin;
  const controller = new DaemonController(runtime, options.controller);
  const confirmStop = options.confirmStop ?? askToStop;
  const openExternal = options.openExternal ?? ((url: string) => { void shell.openExternal(url).catch(() => { /* no browser: nothing to do */ }); });

  guardEveryContents(app);
  // No menu: the default one carries reload and developer-tools shortcuts that have no place in this window.
  Menu.setApplicationMenu(null);

  protocol.handle(SHELL_SCHEME, request => {
    const url = new URL(request.url);
    const type = url.host === "app" && request.method === "GET" ? SHELL_FILES[url.pathname] : undefined;
    if (type === undefined) return new Response(null, { status: 404 });
    return new Response(readFileSync(join(here, "ui", url.pathname.slice(1))), {
      headers: { "Content-Type": type, "Content-Security-Policy": SHELL_CSP, "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" },
    });
  });

  const window = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 640,
    minHeight: 420,
    show: false,
    title: strings.title,
    webPreferences: {
      preload: join(here, "preload.cjs"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      webviewTag: false,
      devTools: false,
      spellcheck: false,
    },
  });
  guardShellPage(window.webContents);

  const dashboardSession = session.fromPartition(dashboardPartition(runtime.label, origin));
  await lockDashboardSession(dashboardSession, origin);
  dashboardSession.setUserAgent(dashboardUserAgent(dashboardSession.getUserAgent()));
  const dashboardView = new WebContentsView({
    webPreferences: {
      session: dashboardSession,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      webviewTag: false,
      devTools: false,
      spellcheck: false,
      navigateOnDragDrop: false,
    },
  });
  const dashboardPage = dashboardView.webContents;
  guardDashboard(dashboardPage, { origin, openExternal });
  dashboardView.setVisible(false);
  window.contentView.addChildView(dashboardView);

  /** Whether the reason's row is showing: the dashboard starts below it. */
  let reasonShown = false;
  const layout = (): void => {
    if (window.isDestroyed()) return;
    const [width = 0, height = 0] = window.getContentSize();
    const top = BAR_HEIGHT + (reasonShown ? REASON_HEIGHT : 0);
    dashboardView.setBounds({ x: 0, y: top, width, height: Math.max(0, height - top) });
  };
  layout();
  window.on("resize", layout);

  // ── The agents' browsers. All off when the shell starts; each On is a person's click in the shell's own page. ──
  // No browser is on when the app starts. A config file that is there was left by a run that ended hard.
  // Each agent's config file is written into AgEnD's own home, where AgEnD looks for it at each message (S-467).
  const browserLinkDir = join(options.config.runtime.agendHome, "agent-browsers");
  /** The app's settings can switch the agents' browsers off altogether (`agentBrowser.enabled: false`). */
  const browsersEnabled = options.config.agentBrowser?.enabled !== false;
  // AgEnD's home is not this app's alone: another desktop app, with another data folder, can be pointed at the same
  // home. Only the app that holds the home's agent browsers sweeps there, writes there and offers On
  // (agent-browser/home-owner.ts). An app whose browsers are switched off never asks for it, and so takes nothing
  // from an app that uses them.
  // This is the only sweep at the start. The app's own data folder is not swept: no config file is written there
  // any more, and that folder can be another app's AgEnD home, whose files in it are live.
  const browserHome = await takeBrowserHome(options.config.runtime.agendHome, browsersEnabled, removeLeftoverConfigs);
  /** Why nothing can be turned on here although browsers are switched on: another app holds this home's agent browsers, it could not be made sure that none does, or this system cannot hold a home yet. The panel says which. */
  const noBrowsersHere: "" | NotHeld = !browsersEnabled || browserHome.owned ? "" : browserHome.why ?? "unknown";
  const browsers = new AgentBrowsers({
    dataDir: join(options.dataDir, "agent-browsers"),
    linkDir: browserLinkDir,
    browser: chooseBrowser({ platform: process.platform, env: process.env, homedir: homedir(), exists: existsSync }, options.config.agentBrowser?.chromium),
    startHelper: startBrowserHelper,
  });
  const confirmBrowserOn = options.confirmBrowserOn ?? askToTurnOn;
  /**
   * The fleet's agents for the browsers: names, how each one's browser reaches it, and what the person called it.
   * One read for all three (S-467), and only while the controller says the proven fleet is running.
   */
  const fleetAgentsNow = (): AgentBrowserSnapshot => agentSnapshot(controller.snapshot.state, runtime);
  /** The agents a browser may be on for: one that gets none (read-only, a persistent terminal, another CLI or computer, a work folder that touches the browsers' files) is not among them. */
  const agentsWithBrowserNow = (): string[] => { const fleet = fleetAgentsNow(); return agentsWithBrowser(fleet.agents, fleet.facts); };
  /** Whether a browser may be turned on now: this app holds the home's browsers, and the latest look proved the chosen fleet. */
  const mayTurnOnNow = (): boolean => browserHome.owned && mayTurnOn(controller.snapshot, fleetChosen());
  const browsersNow = (): BrowsersView => {
    const state = controller.snapshot.state, fleet = fleetAgentsNow();
    // On is offered by the rule it is decided by: the latest look's own proof, of the fleet the person chose.
    return browsersView(state, shownBrowsers(state, browsers.list(fleet.agents), browsers.known()), strings, browsersEnabled, mayTurnOnNow(), fleet.facts, fleet.labels, fleet.unlisted, noBrowsersHere);
  };
  /** Whether the fleet this shell is pointed at is the one the person chose to use. Set below, with the first page. */
  let fleetChosen = (): boolean => false;
  const tellBrowsers = (): void => {
    if (!window.isDestroyed()) window.webContents.send("shell:browsers", browsersNow());
  };
  /**
   * A browser goes off at once when its fleet has stopped, when another program answers, and when its agent is no
   * longer in the fleet; and when three completed looks in a row did not prove the fleet, whatever each of them said
   * (see `browsersToTurnOff`). The count is the controller's, of what its looks proved, not of what the window shows.
   */
  const enforceBrowsers = (): void => {
    const { state, lostProofs } = controller.snapshot;
    // An agent that may no longer have a browser (its file access was changed to read-only, say) counts as one that left.
    for (const agent of browsersToTurnOff(state, agentsWithBrowserNow(), browsers.known(), lostProofs)) browsers.turnOff(agent);
  };
  browsers.subscribe(tellBrowsers);
  // The controller speaks only when the fleet's state changes. An agent can leave a running fleet without that, and
  // "Cannot confirm" is counted in looks.
  const browserWatch = setInterval(enforceBrowsers, 2000);
  browserWatch.unref();

  // ── The first page: on Windows the person chooses where AgEnD runs, before anything is started or looked at. ──
  const setupRequired = options.setup?.required ?? process.platform === "win32";
  const inspect = options.setup?.inspect ?? (() => inspectPc(options.config));
  const choiceFiles = { readFile: (path: string) => readFileSync(path, "utf-8"), writeFile: (path: string, text: string) => { mkdirSync(options.dataDir, { recursive: true }); writeFileSync(path, text, { mode: 0o600 }); } };
  let choice: InstallWhere | null = setupRequired ? readChoice(options.dataDir, choiceFiles) : "windows";
  /** The page shows until Windows is chosen (also when the app opens with WSL chosen earlier), and again when the person opens it from the bar. */
  let setupOpen = setupRequired && choice !== "windows";
  let pcFacts: PcFacts | null = null;
  const NOTHING_FOUND_YET: PcFacts = { system: "", wsl: { installed: false, distros: [] }, chrome: false, agendVersion: null, codex: false, claude: false };
  const setupNow = (): { required: boolean; open: boolean; chosen: InstallWhere | null; view: SetupView } =>
    ({ required: setupRequired, open: setupOpen, chosen: choice, view: setupView(pcFacts ?? NOTHING_FOUND_YET, choice, strings) });
  const tellSetup = (): void => {
    if (!window.isDestroyed()) window.webContents.send("shell:setup", setupNow());
  };
  fleetChosen = () => choice === "windows";
  const actions = fleetActions({
    controller, chosen: fleetChosen, confirmStop: () => confirmStop(window, strings), browsers,
    // A new On needs the latest completed look to have proven the chosen fleet (`mayTurnOn`), not a state still shown.
    mayTurnOn: () => !window.isDestroyed() && mayTurnOnNow(), agents: () => agentsWithBrowserNow(),
    // The question names the agent as the person knows it.
    confirmBrowserOn: agent => confirmBrowserOn(window, strings, agentLabel(agent, fleetAgentsNow().labels)),
  });
  /** The fleet is looked at only once the person chose Windows: then, and not before, the controller begins. */
  let looking = false;
  const lookIfChosen = async (): Promise<void> => {
    if (choice === "windows" && !looking) {
      looking = true;
      await controller.begin();
      // After the wait, by what is true now: the choice may have changed while the first look was under way.
      wantDashboard(fleetChosen() && controller.snapshot.state === "running");
      tellPage();
    } else if (choice !== "windows" && looking) {
      // WSL was chosen instead: this version only shows what it would do. The Windows fleet itself is not touched:
      // it keeps running if it was. But this app lets go of it altogether: it stops looking, forgets what it knew
      // (so neither Start nor Stop is offered or done for a fleet nobody is looking at), and turns its browsers off,
      // because nothing would notice any more if that fleet stopped or an agent left it.
      looking = false;
      actions.leave();
      wantDashboard(false);
      tellPage();
      tellBrowsers();
    }
  };

  /** While the panel is open the dashboard is hidden behind it, whatever its own state. */
  let panelOpen = false;
  let dashboardShown = false;

  let dashboard: DashboardState = "closed";
  let dashboardDetail = "";
  let dashboardGeneration = 0;
  const status = (): Status => ({ ...controller.snapshot, dashboard, dashboardDetail });
  /**
   * What the shell's page is told: words, states and two switches for its buttons. Nothing else. Working it out also
   * places the dashboard: below the reason's row when there is a reason, directly below the bar when there is none.
   */
  const view = () => {
    const current = barView(status(), strings);
    if (reasonShown !== (current.detail !== "")) {
      reasonShown = current.detail !== "";
      layout();
    }
    return current;
  };
  const tellPage = (): void => {
    if (!window.isDestroyed()) window.webContents.send("shell:status", view());
  };
  const setDashboard = (state: DashboardState, detail = ""): void => {
    dashboard = state;
    dashboardDetail = detail;
    tellPage();
  };
  const showOrHide = (): void => {
    if (window.isDestroyed()) return;
    const visible = dashboardShown && !panelOpen && !setupOpen;
    dashboardView.setVisible(visible);
    // The keyboard goes where the person is looking: to the dashboard while it shows, back to the bar when it does not.
    if (visible) dashboardPage.focus();
    else window.webContents.focus();
  };
  const setVisible = (visible: boolean): void => {
    dashboardShown = visible;
    showOrHide();
  };

  /** Is the dashboard still signed in from an earlier run? See `savedSessionStatus`: the cookie goes to the proven fleet only. */
  const sessionStatus = (): Promise<number | null> => savedSessionStatus({ runtime, cookies: () => dashboardSession.cookies.get({ url: origin }), request: loopbackRequest });

  const wantDashboard = (want: boolean): void => {
    if (want && dashboard === "closed") {
      const generation = ++dashboardGeneration;
      setDashboard("opening");
      void openDashboard({
        page: dashboardPage,
        runtime,
        sessionStatus,
        setVisible,
        cancelled: () => generation !== dashboardGeneration || window.isDestroyed(),
      }).then(outcome => {
        if (generation !== dashboardGeneration || window.isDestroyed()) return;
        if (outcome.kind === "open") {
          setDashboard("open");
          // The sign-in must survive the shell quitting a second later.
          void dashboardSession.cookies.flushStore().catch(() => { /* kept in memory for this run */ });
        } else if (outcome.kind === "signin-page") setDashboard("signin-page", strings.signinFailed);
        else if (outcome.kind === "failed") setDashboard("failed", `${strings.signinFailed} ${outcome.message}`);
      });
    } else if (!want && dashboard !== "closed") {
      dashboardGeneration += 1;
      setDashboard("closed");
      void closeDashboard(dashboardPage, setVisible);
    }
  };

  controller.subscribe(snapshot => {
    // The dashboard is opened for this fleet when it is running, and "running" is only ever said of a fleet whose
    // own process was proven and proven to be the listener (controller.ts). Each credential is still guarded by a
    // look of its own, taken immediately before it is sent.
    wantDashboard(snapshot.state === "running");
    tellPage();
    enforceBrowsers();
    tellBrowsers();
  });

  const fromShellPage = (event: IpcMainInvokeEvent): void => {
    const frame = event.senderFrame;
    const ok = !window.isDestroyed() && event.sender === window.webContents && frame !== null
      && frame === window.webContents.mainFrame && frame.url.startsWith(`${SHELL_SCHEME}://app/`);
    if (!ok) throw new Error("refused");
  };
  ipcMain.handle("shell:get", event => {
    fromShellPage(event);
    return { strings: { lang: strings.lang, title: strings.title, start: strings.start, stop: strings.stop, retry: strings.retry, closeNote: strings.closeNote }, view: view() };
  });
  ipcMain.handle("shell:start", async event => {
    fromShellPage(event);
    await actions.start();
    return view();
  });
  ipcMain.handle("shell:stop", async event => {
    fromShellPage(event);
    // The person is asked only when Stop would do something; the controller then decides again on a fresh look.
    await actions.stop();
    return view();
  });
  ipcMain.handle("shell:retry-dashboard", event => {
    fromShellPage(event);
    if (dashboard === "failed" || dashboard === "signin-page") {
      dashboardGeneration += 1;
      dashboard = "closed";
      wantDashboard(controller.snapshot.state === "running");
    }
    return view();
  });

  // The page names an agent and nothing else. Whether that agent exists, whether its fleet is proven and where its
  // file is are all decided here. The dashboard's page has no bridge at all and cannot reach these.
  ipcMain.handle("shell:browsers", event => {
    fromShellPage(event);
    return browsersNow();
  });
  ipcMain.handle("shell:browser-turn", async (event, agent: unknown, on: unknown) => {
    fromShellPage(event);
    if (typeof agent !== "string" || typeof on !== "boolean") throw new Error("refused");
    if (!on) {
      browsers.turnOff(agent);
      return browsersNow();
    }
    // Switched off in the settings: refused here, whatever the page shows or sends.
    if (!browsersEnabled) throw new Error("refused");
    await actions.turnOn(agent);
    return browsersNow();
  });
  ipcMain.handle("shell:browser-copy", (event, agent: unknown) => {
    fromShellPage(event);
    const row = typeof agent === "string" ? browsersNow().rows.find(candidate => candidate.agent === agent) : undefined;
    if (row === undefined || row.configPath === "") return false;
    clipboard.writeText(row.configPath);
    return true;
  });
  ipcMain.handle("shell:setup", event => {
    fromShellPage(event);
    return setupNow();
  });
  ipcMain.handle("shell:setup-choose", async (event, where: unknown) => {
    fromShellPage(event);
    if (!setupRequired || (where !== "windows" && where !== "wsl")) throw new Error("refused");
    choice = where;
    try { writeChoice(options.dataDir, where, choiceFiles); } catch { /* kept for this run of the app */ }
    // Windows: the page closes and the fleet is looked at. WSL: the page stays, with what it would do.
    setupOpen = where === "wsl";
    showOrHide();
    await lookIfChosen();
    return setupNow();
  });
  ipcMain.handle("shell:setup-open", (event, open: unknown) => {
    fromShellPage(event);
    // It cannot be closed before a choice was made, and not while WSL is chosen: there is nothing else to show then.
    setupOpen = setupRequired && (open === true || choice !== "windows");
    showOrHide();
    return setupNow();
  });
  ipcMain.handle("shell:panel", (event, open: unknown) => {
    fromShellPage(event);
    panelOpen = open === true && browsersEnabled;
    showOrHide();
    return browsersNow();
  });

  window.on("closed", () => {
    controller.end();
    dashboardGeneration += 1;
    clearInterval(browserWatch);
    for (const channel of ["shell:get", "shell:start", "shell:stop", "shell:retry-dashboard", "shell:browsers", "shell:browser-turn", "shell:browser-copy", "shell:panel", "shell:setup", "shell:setup-choose", "shell:setup-open"]) ipcMain.removeHandler(channel);
  });
  // The fleet is not this window's: closing it ends the shell and nothing else. The agents' browsers are the
  // shell's: they are closed first, and the shell waits a moment for that.
  app.on("window-all-closed", () => {
    browsers.turnAllOff();
    const allOff = (): boolean => browsers.known().every(status => status.state === "off" || status.state === "failed");
    if (allOff()) { app.quit(); return; }
    const giveUp = setTimeout(() => app.quit(), 8000);
    browsers.subscribe(() => {
      if (!allOff()) return;
      clearTimeout(giveUp);
      app.quit();
    });
  });

  await window.loadURL(SHELL_PAGE);
  window.show();
  if (setupRequired) void inspect().then(facts => { pcFacts = facts; tellSetup(); }, () => { /* the page shows what it has */ });
  await lookIfChosen();
  tellPage();

  return { window, dashboardView, controller, runtime, browsers, status };
}
