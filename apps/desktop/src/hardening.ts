/**
 * Applies `policy.ts` to Electron: what the shell refuses to start with, where each page may go, and what a page
 * may ask for.
 *
 * Two kinds of page exist in the shell and they are guarded differently:
 *   - the shell's own page (the bar with the state and the two buttons): it goes nowhere and opens nothing;
 *   - the dashboard: its top frame stays on the dashboard's origin; a link elsewhere goes to the system browser;
 *     it opens no window of its own.
 */
import type { App, Session, WebContents } from "electron";
import { classifyUrl, findRefusedSwitches, permissionAllowed } from "./policy.js";

/** Exit code of a refused launch (sysexits' EX_USAGE: the command was used incorrectly). */
export const REFUSED_LAUNCH_EXIT_CODE = 64;

/**
 * Called first thing in the main process, before the app is ready and before any window or session exists.
 * Returns the names of the refused switches found; the caller exits when the list is not empty. The switches are
 * also taken off Chromium's command line, so nothing they ask for can begin in the moment before the exit.
 */
export function refusedLaunchSwitches(app: App, argv: readonly string[], nodeOptions: string | undefined, inspectorUrl: string | undefined): string[] {
  const found = new Set(findRefusedSwitches(argv, nodeOptions));
  if (inspectorUrl !== undefined) found.add("inspect");
  for (const name of [...found]) {
    try {
      app.commandLine.removeSwitch(name);
    } catch {
      // Not a Chromium switch (a Node one): nothing to remove.
    }
  }
  return [...found].sort();
}

/** What every page of the shell gets, whatever it is: no embedded `<webview>`, and no window unless a guard below allows one (none does). */
export function guardEveryContents(app: App): void {
  app.on("web-contents-created", (_event, contents) => {
    contents.on("will-attach-webview", event => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
  });
}

/** The shell's own page: it is loaded once and never leaves. */
export function guardShellPage(contents: WebContents): void {
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-frame-navigate", event => event.preventDefault());
  contents.on("will-redirect", event => event.preventDefault());
}

export interface DashboardGuardOptions {
  origin: string;
  /** Hands a web or mail address to the system browser. Only ever called with a URL `classifyUrl` called "external". */
  openExternal: (url: string) => void;
}

const SUBFRAME_SCHEMES: readonly string[] = ["http:", "https:", "about:", "blob:", "data:"];

/**
 * The dashboard's page. Its top frame may only be on the dashboard's origin. Frames inside it are the dashboard's
 * own business (its Content-Security-Policy names the one preview origin it embeds); they are only kept to web
 * schemes here, and a frame can never take the top frame elsewhere, because that is a top-frame navigation.
 */
export function guardDashboard(contents: WebContents, options: DashboardGuardOptions): void {
  const { origin, openExternal } = options;

  const leave = (url: string): void => {
    if (classifyUrl(url, origin) === "external") openExternal(url);
  };

  contents.setWindowOpenHandler(({ url }) => {
    const verdict = classifyUrl(url, origin);
    // A dashboard link that asks for a new tab opens in place: the shell has one dashboard.
    if (verdict === "dashboard") setImmediate(() => { void contents.loadURL(url).catch(() => { /* shown by the page */ }); });
    else leave(url);
    return { action: "deny" };
  });

  contents.on("will-frame-navigate", event => {
    if (event.isMainFrame) {
      if (classifyUrl(event.url, origin) === "dashboard") return;
      event.preventDefault();
      leave(event.url);
      return;
    }
    let scheme = "";
    try {
      scheme = new URL(event.url).protocol;
    } catch {
      // Not a URL: blocked below.
    }
    if (!SUBFRAME_SCHEMES.includes(scheme)) event.preventDefault();
  });

  // A redirect that leaves the dashboard's origin is not followed: the request is dropped, and a web address is handed on.
  contents.on("will-redirect", event => {
    if (!event.isMainFrame || classifyUrl(event.url, origin) === "dashboard") return;
    event.preventDefault();
    leave(event.url);
  });
}

/** The session the dashboard lives in: no proxy between the shell and a loopback fleet, and a short list of permissions. */
export async function lockDashboardSession(session: Session, origin: string): Promise<void> {
  session.setPermissionRequestHandler((_contents, permission, callback, details) => {
    callback(permissionAllowed(permission, details.requestingUrl, origin));
  });
  session.setPermissionCheckHandler((_contents, permission, requestingOrigin) => permissionAllowed(permission, requestingOrigin, origin));
  session.setDevicePermissionHandler(() => false);
  session.on("will-download", (event, item) => {
    const url = item.getURL();
    const fromDashboard = classifyUrl(url, origin) === "dashboard" || url.startsWith(`blob:${origin}/`);
    if (!fromDashboard) event.preventDefault();
  });
  await session.setProxy({ mode: "direct" });
}
