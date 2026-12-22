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
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BrowserWindow, Menu, WebContentsView, dialog, ipcMain, protocol, session, shell, type App, type IpcMainInvokeEvent } from "electron";
import type { ShellConfig } from "./config.js";
import { DaemonController, type ControllerOptions } from "./controller.js";
import { closeDashboard, openDashboard, savedSessionStatus } from "./dashboard.js";
import type { DaemonRuntime } from "./daemon-runtime.js";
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
}

export interface RunningShell {
  window: BrowserWindow;
  dashboardView: WebContentsView;
  controller: DaemonController;
  runtime: DaemonRuntime;
  status(): Status;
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

/** Call once, after `app.whenReady()`. */
export async function startShell(app: App, options: ShellOptions): Promise<RunningShell> {
  const strings = stringsFor(options.locale);
  const local = new LocalRuntime(options.config.runtime, process.env, options.logDir);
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
  const setVisible = (visible: boolean): void => {
    if (window.isDestroyed()) return;
    dashboardView.setVisible(visible);
    // The keyboard goes where the person is looking: to the dashboard while it shows, back to the bar when it does not.
    if (visible) dashboardPage.focus();
    else window.webContents.focus();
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
    await controller.start();
    return view();
  });
  ipcMain.handle("shell:stop", async event => {
    fromShellPage(event);
    // The person is asked only when Stop would do something; the controller then decides again on a fresh look.
    if (controller.snapshot.canStop && await confirmStop(window, strings)) await controller.stop();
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

  window.on("closed", () => {
    controller.end();
    dashboardGeneration += 1;
    for (const channel of ["shell:get", "shell:start", "shell:stop", "shell:retry-dashboard"]) ipcMain.removeHandler(channel);
  });
  // The fleet is not this window's: closing it ends the shell and nothing else.
  app.on("window-all-closed", () => app.quit());

  await window.loadURL(SHELL_PAGE);
  window.show();
  const first = await controller.begin();
  wantDashboard(first.state === "running");
  tellPage();

  return { window, dashboardView, controller, runtime, status };
}
