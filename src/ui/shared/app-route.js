// #1408 §3: the app's routes on the client. The same table as the server's classifier (src/web-shell-routes.ts;
// a test runs both over one list of cases). Pure: no DOM, no history.

// #2347 §10: Config is gone from Fleet — each of its settings has one home in Settings (/ui/fleet/config leads there).
export const FLEET_TABS = ["tasks", "schedules", "teams", "org", "skills", "cache", "usage", "authorizations", "host-health"];
// #2347: two groups — "You" changes only you or this browser; "Fleet" changes AgEnD for everyone.
export const SETTINGS_GROUPS = Object.freeze([
  Object.freeze({ id: "you", sections: Object.freeze(["preferences", "look"]) }),
  Object.freeze({ id: "fleet", sections: Object.freeze(["agents", "runtimes", "accounts", "connectors", "agent-defaults", "notifications", "chat", "web-dashboard", "access", "hub", "updates", "advanced"]) }),
]);
export const SETTINGS_SECTIONS = Object.freeze(SETTINGS_GROUPS.flatMap((g) => g.sections));
/** #2347: the sections' names before the regrouping (links and bookmarks keep working) and where each one went. */
export const LEGACY_SETTINGS = Object.freeze({ device: "preferences", appearance: "look", general: "agent-defaults", bots: "chat", classic: "chat#classicbot", web: "access", "windows-cli":"runtimes", update: "updates" });
const legacySection = (name) => (Object.prototype.hasOwnProperty.call(LEGACY_SETTINGS, name) ? LEGACY_SETTINGS[name] : null);
const MAX_INSTANCE_NAME = 128;
const PATH_SEPARATOR_OR_CONTROL = /[/\\\u0000-\u001f\u007f]/;

/** Not empty, no separator, no control character, no traversal — the rule instance paths are held to. */
export function isSafeInstanceName(name) {
  return typeof name === "string" && name.length > 0 && name.length <= MAX_INSTANCE_NAME
    && !PATH_SEPARATOR_OR_CONTROL.test(name) && name !== "." && !name.includes("..");
}

/**
 * A path → the route it names: { panel: "chat" | "view" | "details" | "log", instance } | { panel: "fleet", tab } |
 * { panel: "settings", section } | null (not a page of the app: a full load). A malformed name is null too; the
 * server answers it 400.
 */
export function parseRoute(pathname) {
  if (pathname === "/ui") return { panel: "chat", instance: null };
  if (pathname === "/ui/windows-cli") return { panel: "settings", section: "runtimes" };
  const windowsAgent = /^\/ui\/windows-agents\/([a-f0-9-]{36})$/i.exec(pathname);
  if (windowsAgent) return { panel: "windows-agent", instance: windowsAgent[1] };
  if (pathname === "/ui/fleet") return { panel: "fleet", tab: "tasks" };
  if (pathname === "/ui/needs") return { panel: "needs" };
  if (pathname === NOTICES_PATH) return { panel: "notices" };              // #2910 D2: a web-only fleet's Notices
  // AgEnD Hub P1: a Hub workspace's pages (served only by a Hub's own listener; this fleet's answers not found).
  if (pathname === "/ui/hub") return { panel: "hub", tab: "ask" };
  if (pathname === "/ui/hub/exposures") return { panel: "hub", tab: "exposures" };
  if (pathname === "/ui/hub/personal-agent") return { panel: "hub", tab: "personal-retired" };
  if (pathname === "/ui/hub/admin") return { panel: "hub", tab: "admin" };
  // #1523 N2: one instance's Details (`agent` is no Fleet tab; a tab is one segment).
  let m = /^\/ui\/fleet\/agent\/([^/]+)$/.exec(pathname);
  if (m) return named("details", m[1]);
  m = /^\/ui\/fleet\/([^/]+)$/.exec(pathname);
  if (m) return FLEET_TABS.includes(m[1]) ? { panel: "fleet", tab: m[1] } : m[1] === "config" ? { panel: "settings", section: "agent-defaults" } : null;
  m = /^\/ui\/chat\/([^/]+)$/.exec(pathname);
  if (m) return named("chat", m[1]);
  // #1218: one instance's Log.
  m = /^\/ui\/log\/([^/]+)$/.exec(pathname);
  if (m) return named("log", m[1]);
  if (pathname === "/view") return { panel: "view", instance: null };
  m = /^\/view\/([^/]+)$/.exec(pathname);
  if (m) return named("view", m[1]);
  if (pathname === "/settings") return { panel: "settings", section: "agents" };
  m = /^\/settings\/([^/]+)$/.exec(pathname);
  if (m) {
    if (SETTINGS_SECTIONS.includes(m[1])) return { panel: "settings", section: m[1] };
    const moved = legacySection(m[1]);
    return moved ? { panel: "settings", section: moved.split("#")[0] } : null;
  }
  return null;
}
function named(panel, segment) {
  let name = null;
  try { name = decodeURIComponent(segment); } catch { return null; }
  return isSafeInstanceName(name) ? { panel, instance: name } : null;
}

export function chatPath(instance) { return `/ui/chat/${encodeURIComponent(instance)}`; }
export function viewPath(instance) { return instance ? `/view/${encodeURIComponent(instance)}` : "/view"; }
export function detailsPath(instance) { return `/ui/fleet/agent/${encodeURIComponent(instance)}`; }
export function logPath(instance) { return `/ui/log/${encodeURIComponent(instance)}`; }
export function fleetPath(tab) { return tab && tab !== "tasks" ? `/ui/fleet/${tab}` : "/ui/fleet"; }
/** #2183: this device's last Fleet tab (Fleet remembers it; the Org chart the first time). */
export const LAST_FLEET_TAB_KEY = "agend_last_fleet_tab";
export function lastFleetTab() {
  let tab = null;
  try { tab = localStorage.getItem(LAST_FLEET_TAB_KEY); } catch { /* storage blocked: the default */ }
  return FLEET_TABS.includes(tab) ? tab : "org";
}
/**
 * #2183: where Fleet (the sidebar's entry, the phone's tab) goes — on a Fleet tab, that tab (the route, not storage: the
 * panel stores it in an effect after this render, and a storage write re-renders nothing); anywhere else, the last one.
 */
export function fleetEntryPath(route) {
  return fleetPath(route && route.panel === "fleet" ? route.tab : lastFleetTab());   // parseRoute names only FLEET_TABS
}
export function rememberFleetTab(tab) {
  if (!FLEET_TABS.includes(tab)) return;
  try { localStorage.setItem(LAST_FLEET_TAB_KEY, tab); } catch { /* this page only */ }
}
export const NEEDS_PATH = "/ui/needs";
export const NOTICES_PATH = "/ui/notices";
/** A section's address; an old name gives its new one (and the place in it: `chat#classicbot`). */
export function settingsPath(name) {
  const section = (name && legacySection(name)) || name;
  return section && section !== "agents" ? `/settings/${section}` : "/settings";
}
/**
 * #2347 §7: a section's own address, always with its name (`/settings/agents` too). On a phone `/settings` is the list of
 * sections, so going *to a section* (the nav, search, a field to fix, "Edit in Settings") uses this; `settingsPath()` is
 * Settings itself (the app's menu and tabs).
 */
export function sectionPath(name) {
  const path = settingsPath(name);
  return path === "/settings" ? "/settings/agents" : path;
}
/** #2347: an old /settings/<name> address as its new one (with the place in it), or null. */
export function legacySettingsTarget(pathname, search = "", hash = "") {
  // AGEND-288: the installer's sign-in list (`?backend_signins=`) used to open on Agents; its accounts moved to their own section.
  if ((pathname === "/settings/agents" || pathname === "/settings") && new URLSearchParams(search || "").has("backend_signins")) return "/settings/accounts" + search;
  // #2347 §10: Fleet → Config's settings live in Settings now; its project folders are in Agent defaults.
  if (pathname === "/ui/fleet/config") return "/settings/agent-defaults#project-roots";
  // M-5725: Updates moved out of Advanced into its own top-level Settings section; old deep links still land on it.
  if (pathname === "/settings/advanced" && (hash === "#settings-update" || hash === "#update")) return "/settings/updates#settings-update";
  const m = /^\/settings\/([^/]+)$/.exec(pathname || "");
  const moved = m && legacySection(m[1]);
  return moved ? settingsPath(moved) : null;
}
export function routePath(route) {
  if (!route) return "/ui";
  if (route.panel === "windows-agent") return `/ui/windows-agents/${route.instance}`;
  if (route.panel === "fleet") return fleetPath(route.tab);
  if (route.panel === "settings") return settingsPath(route.section);
  if (route.panel === "needs") return NEEDS_PATH;
  if (route.panel === "notices") return NOTICES_PATH;
  if (route.panel === "hub") return route.tab === "exposures" ? "/ui/hub/exposures" : route.tab === "personal-retired" ? "/ui/hub/personal-agent" : route.tab === "admin" ? "/ui/hub/admin" : "/ui/hub";
  if (route.panel === "view") return viewPath(route.instance);
  if (route.panel === "details") return detailsPath(route.instance);
  if (route.panel === "log") return logPath(route.instance);
  return route.instance ? chatPath(route.instance) : "/ui";
}
/**
 * #1990: a text with the in-app links the server put on it (ranges of the text: { offset, length, url }) as segments —
 * { text } or { text, href }. Only a route this table parses as an instance's chat or View becomes a link (its href
 * rebuilt here); a range out of order, out of the text, or anything else stays text. No target: the router opens it.
 */
export function textLinkSegments(text, links) {
  const s = String(text == null ? "" : text);
  const out = [];
  let at = 0;
  for (const l of Array.isArray(links) ? links.slice(0, 16) : []) {
    if (!l || !Number.isInteger(l.offset) || !Number.isInteger(l.length) || typeof l.url !== "string") continue;
    if (l.offset < at || l.length < 1 || l.offset + l.length > s.length || !/^\/[^?#\s]*$/.test(l.url)) continue;
    const route = parseRoute(l.url);
    if (!route || !route.instance || (route.panel !== "chat" && route.panel !== "view")) continue;
    if (l.offset > at) out.push({ text: s.slice(at, l.offset) });
    out.push({ text: s.slice(l.offset, l.offset + l.length), href: routePath(route) });
    at = l.offset + l.length;
  }
  if (at < s.length || !out.length) out.push({ text: s.slice(at) });
  return out;
}

/** One string per route: a change of it is a new navigation (a new lease for the panel, §4). */
export function routeKey(route) {
  if (!route) return "none";
  if (route.panel === "needs") return "needs:";
  if (route.panel === "notices") return "notices:";
  return `${route.panel}:${route.panel === "fleet" || route.panel === "hub" ? route.tab : route.panel === "settings" ? route.section : route.instance ?? ""}`;
}

/**
 * #1408 §3: an old deep link, /ui#instance=<name>, as the new path. The fragment never reaches the server, so the app
 * (and the sign-in page, for a signed-out visit) converts it. Exactly that one form; anything else is dropped.
 */
export function legacyHashTarget(pathname, hash) {
  if (pathname !== "/ui") return null;
  const m = /^#instance=([^&#]*)$/.exec(hash || "");
  if (!m) return null;
  let name;
  try { name = decodeURIComponent(m[1]); } catch { return null; }
  return isSafeInstanceName(name) ? chatPath(name) : null;
}
