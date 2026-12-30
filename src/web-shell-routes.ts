/**
 * #1408 §3: the one classifier for the web app's navigations. Every place that has to know "is this a page of the
 * app?" asks it, and none keeps a list of its own:
 * - web-api.ts serves the app shell for exactly these paths, never as a prefix fallback;
 * - the gate's sign-in fallback answers a signed-out browser navigation with the sign-in page;
 * - the public link's manifest (public-web-gateway.ts) admits these GETs.
 *
 * Client routes take only first segments the server's data routes never use (chat, fleet), so a page and a data
 * read can never be confused (a test checks both directions). /view and /view/<name> are the View panel (step 2;
 * view-api.ts serves them, open to anyone when `web.view_access` is open). /settings and /settings/<section> are the
 * Settings panel (step 3; settings-api.ts serves them, signed in only).
 */

// #2347 §10: no Config tab — /ui/fleet/config is served as Settings → Agent defaults (the page moves the address).
// M-3339: Authorizations — contact requests from ClassicBot rooms waiting for an approver (the page's FLEET_TABS too).
export const FLEET_TABS = ["tasks", "schedules", "teams", "org", "skills", "cache", "usage", "authorizations", "host-health"] as const;
export type FleetTab = typeof FLEET_TABS[number];
// #2347: the sections in two groups (You: preferences, look; Fleet: the rest), as the page's (src/ui/shared/app-route.js).
export const SETTINGS_SECTIONS = ["preferences", "look", "agents", "runtimes", "accounts", "connectors", "agent-defaults", "notifications", "chat", "web-dashboard", "access", "hub", "updates", "advanced"] as const;
export type SettingsSection = typeof SETTINGS_SECTIONS[number];
/** #2347: the names before the regrouping, still served (the page moves to the new address); where each one went. */
export const LEGACY_SETTINGS: Readonly<Record<string, SettingsSection>> = Object.freeze({
  device: "preferences", appearance: "look", general: "agent-defaults", bots: "chat", classic: "chat", web: "access", "windows-cli": "runtimes", update: "updates",
});

export type ShellRoute =
  | { panel: "chat"; instance: string | null }
  | { panel: "fleet"; tab: FleetTab }
  | { panel: "view"; instance: string | null }
  | { panel: "settings"; section: SettingsSection }
  | { panel: "needs" }
  | { panel: "windows-agent"; instance: string }
  // #2910 D2: a web-only fleet's Notices (/ui/notices).
  | { panel: "notices" }
  // #1523 N2: Details, "the Fleet side of one instance" (/ui/fleet/agent/<name>).
  | { panel: "details"; instance: string }
  // #1218: the instance's Log (/ui/log/<name>).
  | { panel: "log"; instance: string }
  // AgEnD Hub P1 (docs/design/hub.md): the Hub's own pages — each mounted only on a Hub (web-api.ts: not found otherwise).
  | { panel: "hub"; tab: HubTab };

/** The Hub's pages: Ask (/ui/hub), My exposures (/ui/hub/exposures), Administration (/ui/hub/admin). Browser pages —
 *  slice 1's /hub/v1/* is the API. */
export type HubTab = "ask" | "exposures" | "admin";

/** What a path is: the app shell (with its route), a malformed shell path (400), or not the shell at all (null). */
export type ShellMatch = { kind: "shell"; route: ShellRoute } | { kind: "malformed" } | null;

const PATH_SEPARATOR_OR_CONTROL = /[/\\\u0000-\u001f\u007f]/;
/** Longest instance name a path may carry; real names are far shorter. */
export const MAX_INSTANCE_NAME = 128;

/**
 * The same rule instance paths are held to (access-path.ts): not empty, no separator, no control character, no
 * traversal. A name that passes may still be unknown; that is the panel's "not found" state, never an error page.
 */
export function isSafeInstanceName(name: string): boolean {
  return name.length > 0 && name.length <= MAX_INSTANCE_NAME && !PATH_SEPARATOR_OR_CONTROL.test(name)
    && name !== "." && !name.includes("..");
}

/** Decode one path segment; null when it is not valid percent-encoding. */
function decodeSegment(segment: string): string | null {
  try { return decodeURIComponent(segment); } catch { return null; }
}

/** The app shell's routes (#1408 §3). Only GET and HEAD are navigations. */
export function shellRoute(method: string, path: string): ShellMatch {
  if (method !== "GET" && method !== "HEAD") return null;
  if (path === "/ui") return { kind: "shell", route: { panel: "chat", instance: null } };
  if (path === "/ui/windows-cli") return { kind: "shell", route: { panel: "settings", section: "runtimes" } };
  const windowsAgent = /^\/ui\/windows-agents\/([a-f0-9-]{36})$/i.exec(path);
  if (windowsAgent) return { kind: "shell", route: { panel: "windows-agent", instance: windowsAgent[1] } };
  if (path === "/ui/fleet") return { kind: "shell", route: { panel: "fleet", tab: "tasks" } };
  // #1386 part (b): the Needs you list. A page, not a read of the list — that arrives only over SSE `needs` and
  // /ui/poll (#1374: no new read for it).
  if (path === "/ui/needs") return { kind: "shell", route: { panel: "needs" } };
  // #2910 D2: the Notices page (its list: GET /ui/notices/list, then SSE `notice`).
  if (path === "/ui/notices") return { kind: "shell", route: { panel: "notices" } };
  // AgEnD Hub P1: the Hub's pages (whether they are mounted at all is web-api.ts's: only on a Hub).
  if (path === "/ui/hub") return { kind: "shell", route: { panel: "hub", tab: "ask" } };
  if (path === "/ui/hub/exposures") return { kind: "shell", route: { panel: "hub", tab: "exposures" } };
  if (path === "/ui/hub/admin") return { kind: "shell", route: { panel: "hub", tab: "admin" } };
  // #1523 N2: one instance's Details. `agent` is not a Fleet tab, and a tab is one segment: no path means both.
  const details = /^\/ui\/fleet\/agent\/([^/]+)$/.exec(path);
  if (details) {
    const name = decodeSegment(details[1]!);
    return name !== null && isSafeInstanceName(name) ? { kind: "shell", route: { panel: "details", instance: name } } : { kind: "malformed" };
  }
  const fleet = /^\/ui\/fleet\/([^/]+)$/.exec(path);
  if (fleet) {
    if ((FLEET_TABS as readonly string[]).includes(fleet[1]!)) return { kind: "shell", route: { panel: "fleet", tab: fleet[1] as FleetTab } };
    return fleet[1] === "config" ? { kind: "shell", route: { panel: "settings", section: "agent-defaults" } } : null;
  }
  // #1218: one instance's Log.
  const log = /^\/ui\/log\/([^/]+)$/.exec(path);
  if (log) {
    const name = decodeSegment(log[1]!);
    return name !== null && isSafeInstanceName(name) ? { kind: "shell", route: { panel: "log", instance: name } } : { kind: "malformed" };
  }
  const chat = /^\/ui\/chat\/([^/]+)$/.exec(path);
  if (chat) {
    const name = decodeSegment(chat[1]!);
    return name !== null && isSafeInstanceName(name) ? { kind: "shell", route: { panel: "chat", instance: name } } : { kind: "malformed" };
  }
  if (path === "/view") return { kind: "shell", route: { panel: "view", instance: null } };
  const view = /^\/view\/([^/]+)$/.exec(path);
  if (view) {
    const name = decodeSegment(view[1]!);
    return name !== null && isSafeInstanceName(name) ? { kind: "shell", route: { panel: "view", instance: name } } : { kind: "malformed" };
  }
  if (path === "/settings") return { kind: "shell", route: { panel: "settings", section: "agents" } };
  const settings = /^\/settings\/([^/]+)$/.exec(path);
  if (settings) {
    if ((SETTINGS_SECTIONS as readonly string[]).includes(settings[1]!)) return { kind: "shell", route: { panel: "settings", section: settings[1] as SettingsSection } };
    const moved = Object.prototype.hasOwnProperty.call(LEGACY_SETTINGS, settings[1]!) ? LEGACY_SETTINGS[settings[1]!] : undefined;
    return moved ? { kind: "shell", route: { panel: "settings", section: moved } } : null;
  }
  // `/ui/chat` with nothing after it, or more than one segment: not a page (404 like any unknown path).
  return null;
}

/** The Settings panel's pages: what settings-api.ts serves (behind the session gate). */
export function isSettingsPage(path: string): boolean {
  const m = shellRoute("GET", path);
  return m !== null && m.kind === "shell" && m.route.panel === "settings";
}

/** The View panel's pages: what view-api.ts serves, and what `web.view_access: open` lets anyone read. */
export function isViewPage(path: string): boolean {
  const m = shellRoute("GET", path);
  return m !== null && (m.kind === "malformed" ? path.startsWith("/view/") : m.route.panel === "view");
}

/**
 * A browser navigation to a page of the web app: the shell's routes. The gate answers these, signed out, with the
 * sign-in page instead of a JSON 401.
 */
export function isWebPageNavigation(path: string): boolean {
  return path === "/preview" || shellRoute("GET", path) !== null;
}

/** The app's client-side paths, for links the server builds (#1386 links, the tour). */
export function chatPath(instance: string): string {
  return `/ui/chat/${encodeURIComponent(instance)}`;
}
export function viewPath(instance: string): string {
  return `/view/${encodeURIComponent(instance)}`;
}
export function logPath(instance: string): string {
  return `/ui/log/${encodeURIComponent(instance)}`;
}
export function detailsPath(instance: string): string {
  return `/ui/fleet/agent/${encodeURIComponent(instance)}`;
}
