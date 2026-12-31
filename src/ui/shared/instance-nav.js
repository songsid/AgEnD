// alpha.2 (docs/design/web-unified-instance-nav.md, N1): the one instance list of the sidebar, on every page — Chat,
// View, Fleet, Settings, Needs — and for View's anonymous reader. It was two lists: the shell's (live dots, server
// order, no filter, every row to Chat) and View's roster (tag groups, drag order, a filter, rows to View). Now one:
// - live state (the status frames the app already receives; no new poll): dots, "needs you", context %, backend;
// - View's tag groups, folding and drag order, kept by this browser;
// - the filter — text plus status and CLI chips — kept by this browser and the same on every page;
// - a row opens the view you are in (View → View, everywhere else → Chat);
// - the list is never remounted on navigation, and only its own scrollTop follows the active row (#1515).
// Public (/assets/): an anonymous View reader gets the same list, fed by View's roster read instead of status frames.
import { html, useLayoutEffect, useRef, useState } from "./app-html.js";
import { register, t } from "./app-i18n.js";
import { recordEdit } from "./text-undo.js";
import { appStore, createStore, guestPage, useStore } from "./app-store.js";
import { Menu } from "./ui-menu.js";
import { chatPath, detailsPath, logPath, viewPath } from "./app-route.js";
import { navigate } from "./app-nav.js";
import { Icon } from "./ui-icons.js";
import { Skeleton } from "./ui-states.js";
import { viewStore } from "./view-roster-store.js";
import { onPrefsChanged, prefInForce, prefsWritable, savePref } from "./app-prefs.js";
import "./view-strings.js";
import "./list-row-strings.js";
import { acpText, unverifiedTitle } from "./acp-mode-shared.js";
import { themesShown, themesStore } from "./app-themes.js";
import { machineName } from "./machine-name.js";
import { contextWindowLines, nearAutocompact } from "./context-window.js";
import { effortDefault } from "./effort-shown.js";
import { identityClasses, identityOf, paintIdentity, useIdentityColors } from "./identity-color.js";
import { dateTimeText } from "./clock-text.js";
import { everyShown } from "./idle-work.js";
import { reportingTree } from "./reporting-tree.js";
import { MAX_FAVORITES, firstCharacter } from "./grapheme.js";
export { MAX_FAVORITES, firstCharacter };

// M-4827: the filter button's name, here with its only reader (never in the shared view strings a stale tab may hold).
register("navFilter", { en: { filter: "Filter", agents: "Filter agents…" }, "zh-TW": { filter: "篩選", agents: "篩選 Agent…" } });
register("reporting", {
  en: { reportsTo: "Reports to {0}" },
  "zh-TW": { reportsTo: "直屬於 {0}" },
});

// M-4350 PR 2: a sub-topic's row, nested under its parent with a branch mark — its words for a screen reader (D8).
register("subTopicNav", {
  en: { of: "Sub-topic of {0}", count: "Sub-topics · {0}", unread: "Unread", collapse: "Collapse sub-topics", expand: "Expand sub-topics" },
  "zh-TW": { of: "{0} 的子主題", count: "子主題 · {0}", unread: "未讀", collapse: "收合子主題", expand: "展開子主題" },
});
/** M-4350 PR 2: a status row that is a sub-topic (it names its parent and carries its record). */
const subTopicParent = (it) => (it && typeof it.parent === "string" && it.parent && it.sub_topic && typeof it.sub_topic === "object" ? it.parent : null);
/** M-4521 (Lumen's walk, item 2): a sub-topic's title, its name everywhere on the page; "" for any other row. The
 *  instance name stays in Agent details only. */
const subTopicTitle = (it) => (subTopicParent(it) && typeof it.sub_topic.title === "string" ? it.sub_topic.title.trim() : "");

// M-5775: keep newly localized resolver reasons beside modelText so a retained view-strings.js still resolves them.
register("modelWhy", {
  en: { restart: "saved shared default waits for next restart", unresolved: "unresolved" },
  "zh-TW": { restart: "已儲存的共用預設，下次重開後生效", unresolved: "尚未確認" },
});

/** view.* text with named values. */
function tn(key, values = {}) {
  let s = t(`view.${key}`);
  for (const [k, v] of Object.entries(values)) s = s.split(`{${k}}`).join(String(v));
  return s;
}
const stored = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const contextNow = () => globalThis.performance?.now?.() ?? Date.now();
/** A row's instance name: `name` (status frames) or `instance_name` (View's roster). */
const nameOf = (it) => (it && (it.name != null ? it.name : it.instance_name)) || "";

// ── Groups, labels, the filter ──
/** A team's group key: no tag can be it (a group name is never a control character), so a tag named like a team stays apart. */
export const TEAM_GROUP = "\u0001team:";
/**
 * #2172: an agent in a team (fleet.yaml `teams.<name>.members`; `teams` on a status or roster row, in fleet.yaml's
 * order) sits under its first team, whatever its tags say; one in no team under its first tag; a ClassicBot room under
 * "Classic"; the rest under "Other".
 */
export function groupOf(it) {
  const tags = Array.isArray(it.tags) ? it.tags : [];
  if (tags.includes("classic")) return "Classic";
  const teams = Array.isArray(it.teams) ? it.teams.filter((x) => typeof x === "string" && x) : [];
  if (teams.length) return TEAM_GROUP + teams[0];
  if (tags.length) return tags[0];
  return "Other";
}
/** "team" for a team's group, "tag" for a tag's; null for Classic, Other and Favorites. */
export function groupKind(g) {
  if (typeof g !== "string") return null;
  if (g.startsWith(TEAM_GROUP)) return "team";
  return g === "Other" || g === "Classic" || g.charCodeAt(0) < 32 ? null : "tag";
}
/** A group's heading: a team's name; the fallback group ("Other") in the page's language; a tag as it is. */
export function groupLabel(g) { return g === "Other" ? tn("groupOther") : groupKind(g) === "team" ? g.slice(TEAM_GROUP.length) : g; }
/** #2172: what a group is, said on its heading — a team's icon, or "#" before a tag — so the grouping can be read. */
export function GroupMark({ group }) {
  const kind = groupKind(group);
  if (!kind) return null;
  const what = tn(kind === "team" ? "groupTeam" : "groupTag");
  return kind === "team"
    ? html`<span class="v-group-kind team" title=${what}><${Icon} name="team" size=${13} /><span class="sr-only">${what}: </span></span>`
    : html`<span class="v-group-kind tag" title=${what} aria-hidden="true">#</span>`;
}
/**
 * #2050 / M-5775: the model as a person reads it. The server's resolver writes English for a model it has not resolved
 * yet ("default (detected when it starts)") and for a CLI's own default ("x (default)"); those are shown in the page's
 * language — including on guest status rows where `model_source` is intentionally omitted (M-4936).
 */
export function modelText(it, raw = it && it.model) {
  if (!raw || typeof raw !== "string") return raw;
  const src = it && it.model_source;
  const knownReason = (why) =>
    why === "detected when it starts" ? tn("modelWhyStart")
      : why === "this CLI does not report a default" ? tn("modelWhyCli")
      : why === "saved shared default waits for next restart" ? t("modelWhy.restart")
      : why === "unresolved" ? t("modelWhy.unresolved")
      : null;
  if (src === "unresolved" || !src) {
    const why = /^default \((.*)\)$/.exec(raw)?.[1];
    if (why !== undefined) {
      const reason = knownReason(why) ?? (src === "unresolved" ? why : null);
      if (reason) return tn("modelDefaultWhy", { reason });
    }
    if (raw === "default") return tn("modelDefault");
  }
  if (src === "cli-default" || !src) {
    if (raw === "default") return tn("modelDefault");
    const m = /^(.+) \(default\)$/.exec(raw);
    if (m) return tn("modelCliDefault", { model: m[1] });
  }
  return raw;
}
const BACKEND_LABELS = { "claude-code": "Claude Code", "kiro-cli": "Kiro CLI", codex: "Codex", grok: "Grok Build", antigravity: "Antigravity", opencode: "OpenCode", opencode2: "OpenCode 2", muse: "Muse" };
export function backendLabel(backend) { return BACKEND_LABELS[backend] || backend || "Unknown"; }
export function runtimeLabel(runtime) { return runtime === "windows" ? "Windows" : runtime === "wsl" ? "WSL / Linux" : runtime || ""; }
/** Missing capabilities preserve the existing Linux UI; native runtimes expose only implemented controls. */
export function supportsInstanceFeature(instance, feature) {
  const key = feature === "view" ? "terminal" : feature;
  if (typeof instance?.capabilities?.[key] === "boolean") return instance.capabilities[key];
  if (feature === "log" && typeof instance?.capabilities?.terminal === "boolean") return instance.capabilities.terminal;
  return instance?.runtime !== "windows" || !["terminal","view","log","details","attachments","commands","effort","send_while_busy"].includes(feature);
}
export const KNOWN_BACKENDS = new Set(Object.keys(BACKEND_LABELS));
export const STATUS_KEYS = { running: "statusRunning", paused: "statusPaused", stopped: "statusStopped", crashed: "statusCrashed" };

/** The status chips, in order: what the row's dot says, including agents queued for this boot. */
export const STATUS_FACETS = ["working", "needs", "starting", "idle", "stopped", "crashed"];
/** Which status chip a row falls under: needs you first, then crashed, not running, working (or stuck), idle. */
export function statusFacet(it, exec, awaiting) {
  if (awaiting != null) return "needs";
  if (it?.startup_phase === "queued" || it?.startup_phase === "starting") return "starting";
  if (!it || it.status === "crashed") return "crashed";
  if (it.status !== "running") return "stopped";
  return exec === "working" || exec === "stuck" ? "working" : "idle";
}

export function normalizeFilter(query) { return String(query == null ? "" : query).trim().toLowerCase(); }
/** Case-insensitive substring on name (incl. display name), model and backend. */
export function instanceMatchesFilter(it, needle, labelOf) {
  if (!needle) return true;
  // M-4521 (Prism on #5294): a sub-topic is found by the title it is shown by, as well as its id.
  const fields = [nameOf(it), it.display_name, subTopicTitle(it), it.model, it.backend, it.machine_name, it.machine_id, runtimeLabel(it.runtime), labelOf ? labelOf(it.backend) : null];
  return fields.some((value) => typeof value === "string" && value.toLowerCase().includes(needle));
}
/**
 * Visible groups in display order, and the "N / M" counts. `facets` (optional): { status: [...], cli: [...],
 * statusOf(name) } — an empty list does not filter; a non-empty one keeps the rows whose status / backend is in it.
 */
export function filterSidebar(groupNames, instByGroup, rosterByName, query, labelOf, facets) {
  const needle = normalizeFilter(query);
  const status = new Set(facets && Array.isArray(facets.status) ? facets.status : []);
  const cli = new Set(facets && Array.isArray(facets.cli) ? facets.cli : []);
  const keep = (name) => {
    const it = rosterByName.get(name);
    if (!instanceMatchesFilter(it, needle, labelOf)) return false;
    if (status.size && !status.has(facets.statusOf ? facets.statusOf(name) : statusFacet(it))) return false;
    if (cli.size && !cli.has(it.backend || "")) return false;
    return true;
  };
  const groups = [];
  let shown = 0, total = 0;
  for (const g of groupNames) {
    const names = (instByGroup.get(g) || []).filter((name) => rosterByName.has(name));
    total += names.length;
    const visible = names.filter(keep);
    shown += visible.length;
    if (visible.length) groups.push({ group: g, names: visible });
  }
  return { groups, shown, total, active: needle.length > 0 || status.size > 0 || cli.size > 0 };
}
export function instanceTooltip(it) {
  const context = it.context_pct != null && Number.isFinite(it.context_pct) ? `${Math.round(Math.min(100, Math.max(0, it.context_pct)))}%` : tn("tooltipUnavailable");
  const status = it.startup_phase === "queued" ? t("app.statusQueued") : it.startup_phase === "starting" ? t("app.statusStarting")
    : it.status === "paused" && it.quota_paused ? tn("statusQuotaPaused") : STATUS_KEYS[it.status] ? tn(STATUS_KEYS[it.status]) : it.status || tn("statusUnknown");
  const line = (key, value) => tn(key, { value });
  const lines = [];
  const name = nameOf(it);
  if (subTopicTitle(it)) lines.push(subTopicTitle(it));
  else if (it.display_name && it.display_name !== name) lines.push(it.display_name, `(${name})`);
  else lines.push(name);
  if (it.backend) lines.push(line("tooltipBackend", backendLabel(it.backend)));
  if (it.runtime) lines.push(`Runtime: ${runtimeLabel(it.runtime)}`);
  if (it.machine_id) lines.push(line("tooltipMachine",machineName(it.machine_id,it.machine_name)));
  if (it.machine_id && it.machine_status !== "online") lines.push(tn(it.machine_status === "revoked" ? "machineRevoked" : "machineOffline"));
  if (it.cli_adapter === "acp") lines.push(acpText("tooltipMode", { value: acpText("modeAcpTooltip") }));
  const src = (s) => (s === "instance" || s === "classic" ? tn("srcConfigured") : s === "fleet-default" ? tn("srcFleetDefault") : "");
  if (it.model !== undefined || it.model_source) lines.push(line("tooltipModel", (modelText(it) || tn("tooltipUnavailable")) + src(it.model_source)));
  lines.push(line("tooltipStatus", status));
  if (it.context_pct !== undefined) lines.push(line("tooltipContext", context));
  // M-4428: the window and tokens in use, and where it last compacted on its own (or that its CLI decides).
  lines.push(...contextWindowLines(it, backendLabel(it.backend)));
  if (it.effort) lines.push(line("tooltipEffort", it.effort + src(it.effort_source)));
  else if (it.effort_observed) lines.push(line("tooltipEffort", effortDefault(it.effort_observed)));   // M-4466: none set
  if (typeof it.cost === "number" && it.cost > 0) lines.push(line("tooltipCost", `$${it.cost.toFixed(2)}`));
  if (typeof it.description === "string" && it.description.trim()) lines.push("", it.description.trim());
  return lines.join("\n");
}

// ── The order (drag), folded groups and filter: host preferences since #1665 (nav.*), cached in this browser ──
const SIDEBAR_ORDER_KEY = "agend_view_sidebar_order";   // View's key since #999: everyone's arrangement carries over
const COLLAPSED_KEY = "agend_instance_collapsed";
const FILTER_KEY = "agend_instance_filter";
const FAVORITES_KEY = "agend_favorites";   // #1664
const SORT_KEY = "agend_nav_sort";         // #2179
/**
 * A synced sidebar preference, as the JSON its reader parses: the value in force in memory (app-prefs.js — this
 * page's own change, else the host's; a full or blocked storage never brings an old one back), else this browser's copy.
 */
function inForce(prefKey, lsKey) {
  const p = prefInForce(prefKey);
  if (!p) return stored(lsKey);
  return p.value === undefined ? null : JSON.stringify(p.value);
}
function readOrder() {
  const groups = new Map(), insts = new Map();
  try {
    const rows = JSON.parse(inForce("nav.order", SIDEBAR_ORDER_KEY) || "[]");
    if (Array.isArray(rows)) for (const row of rows) {
      if (row && row.item_type === "group" && typeof row.item_name === "string") groups.set(row.item_name, Number(row.sort_index) || 0);
      else if (row && row.item_type === "instance" && typeof row.item_name === "string") insts.set(row.item_name, Number(row.sort_index) || 0);
    }
  } catch { /* ignore invalid browser-local state */ }
  return { groups, insts };
}
function readCollapsed() {
  try { const a = JSON.parse(inForce("nav.collapsed", COLLAPSED_KEY) || "[]"); return new Set(Array.isArray(a) ? a.filter((x) => typeof x === "string") : []); } catch { return new Set(); }
}
const strings = (a) => (Array.isArray(a) ? a.filter((x) => typeof x === "string") : []);
function readFilter() {
  try {
    const f = JSON.parse(inForce("nav.filter", FILTER_KEY) || "{}");
    return { q: f && typeof f.q === "string" ? f.q : "", status: strings(f && f.status).filter((s) => STATUS_FACETS.includes(s)), cli: strings(f && f.cli) };
  } catch { return { q: "", status: [], cli: [] }; }
}
/** #2179: how the list sorts — { mode: "custom" (the person's order; the default) | "recent", favs: "fixed" | "recent" }. */
function readSort() {
  try {
    const s = JSON.parse(inForce("nav.sort", SORT_KEY) || "{}");
    return { mode: s && s.mode === "recent" ? "recent" : "custom", favs: s && s.favs === "recent" ? "recent" : "fixed" };
  } catch { return { mode: "custom", favs: "fixed" }; }
}
function readFavorites() {
  try { const a = JSON.parse(inForce("nav.favorites", FAVORITES_KEY) || "[]"); return Array.isArray(a) ? [...new Set(a.filter((x) => typeof x === "string"))] : []; } catch { return []; }
}
/** Display order: this browser's saved order first, then new groups/instances by tag and name. */
export function computeOrder(roster, order) {
  const groups = new Map();
  // M-4350 PR 2: a sub-topic sits in its parent's group (nested under it there), whatever its own tags say.
  const rosterBy = new Map(roster.map((it) => [nameOf(it), it]));
  const groupFor = (it) => { const p = rosterBy.get(subTopicParent(it)); return groupOf(p && !subTopicParent(p) ? p : it); };
  for (const it of roster) { const g = groupFor(it); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(it); }
  const gidx = (g) => (order.groups.has(g) ? order.groups.get(g) : Infinity);
  const groupNames = [...groups.keys()].sort((a, b) => {
    const ia = gidx(a), ib = gidx(b);
    if (ia !== ib) return ia - ib;
    if (a === "Other") return 1;
    if (b === "Other") return -1;
    const ta = groupKind(a) === "team", tb = groupKind(b) === "team";
    if (ta !== tb) return ta ? -1 : 1;                   // #2172: teams first, then tags
    return groupLabel(a).localeCompare(groupLabel(b));
  });
  const instByGroup = new Map();
  for (const [g, items] of groups) {
    instByGroup.set(g, items.map(nameOf).sort((a, b) => {
      const ia = order.insts.has(a) ? order.insts.get(a) : Infinity, ib = order.insts.has(b) ? order.insts.get(b) : Infinity;
      return ia - ib;
    }));
  }
  return { groupNames, instByGroup };
}
function moveIn(arr, moving, target, before) {
  if (!arr) return;
  const from = arr.indexOf(moving);
  if (from === -1) return;
  arr.splice(from, 1);
  let to = arr.indexOf(target);
  if (to === -1) { arr.push(moving); return; }
  if (!before) to += 1;
  arr.splice(to, 0, moving);
}

/** The list's state for the page's life: this browser's order, folded groups and filter (each also kept in storage). */
export const navStore = createStore({ order: readOrder(), collapsed: readCollapsed(), filter: readFilter(), favorites: readFavorites(), sort: readSort() });
/** Read them again from this browser's storage — what a page load does (the store above is made that way). */
export function loadNavPrefs() {
  navStore.set({ order: readOrder(), collapsed: readCollapsed(), filter: readFilter(), favorites: readFavorites(), sort: readSort() });
  namesStore.set({ primary: readNamesPrimary() });
}
/** #2179: change how the list sorts ({ mode?, favs? }): the same on every page and device. */
export function setNavSort(patch) {
  const sort = { ...navStore.get().sort, ...patch };
  navStore.set({ sort });
  savePref("nav.sort", { mode: sort.mode, favs: sort.favs });
}
/** Change the filter ({ q?, status?, cli? }): the same on every page, and kept by this browser. */
export function setNavFilter(patch) {
  const filter = { ...navStore.get().filter, ...patch };
  navStore.set({ filter });
  savePref("nav.filter", { q: filter.q, status: filter.status, cli: filter.cli });
}
function setCollapsed(collapsed) { navStore.set({ collapsed }); savePref("nav.collapsed", [...collapsed]); }
// Another device rearranged, folded or filtered: this page's list follows (its cache is already updated).
onPrefsChanged((keys) => { if (keys.has("nav.order") || keys.has("nav.collapsed") || keys.has("nav.filter") || keys.has("nav.favorites") || keys.has("nav.sort")) loadNavPrefs(); });

// ── #1664: favorites — starred instances, pinned at the top in the order they were starred (or moved) ──
/** The favorites that are instances now (`known`: the names listed): what is shown, and the base of every change — so
 *  a deleted instance is dropped, never sent back to the host (which would refuse it). */
function liveFavorites(known) { return navStore.get().favorites.filter((n) => known.has(n)); }
function setFavorites(next) { navStore.set({ favorites: next }); savePref("nav.favorites", next); }
/** Star or unstar `name`. False: not done (the list is full). */
export function toggleFavorite(name, known) {
  const cur = liveFavorites(known);
  if (cur.includes(name)) { setFavorites(cur.filter((n) => n !== name)); return true; }
  if (cur.length >= MAX_FAVORITES || !known.has(name)) return false;
  setFavorites([...cur, name]);
  return true;
}
/** Move a favorite one place up (-1) or down (+1). */
export function moveFavorite(name, delta, known, visible) {
  const cur = liveFavorites(known);
  // A starred topic stays nested. Skip its saved slot when swapping visible parents.
  const from = cur.indexOf(name), to = visible ? cur.indexOf(visible[visible.indexOf(name) + delta]) : from + delta;
  if (from < 0 || to < 0 || to >= cur.length) return;
  [cur[from], cur[to]] = [cur[to], cur[from]];
  setFavorites(cur);
}
/** The Favorites group's key among the tag groups: no tag can be it (a group name is never a control character). */
const FAV_GROUP = "\u0000favorites";
/** #3008 G2: a web-only fleet's General (its status row says `general: true`), pinned first under its own head. */
const GENERAL_GROUP = "\u0000general";
/** #1936: the open instance, pinned on top while a filter is on. */
const PINNED_GROUP = "\u0000pinned";
function persistOrder(groupNames, instByGroup) {
  const rows = [];
  groupNames.forEach((g, i) => rows.push({ item_type: "group", item_name: g, sort_index: i, group_name: null }));
  for (const g of groupNames) (instByGroup.get(g) || []).forEach((n, j) => rows.push({ item_type: "instance", item_name: n, sort_index: j, group_name: g }));
  savePref("nav.order", rows);
  navStore.set({ order: { groups: new Map(groupNames.map((g, i) => [g, i])), insts: new Map(rows.filter((r) => r.item_type === "instance").map((r) => [r.item_name, r.sort_index])) } });
}

// ── #1630: what stands for an instance (design: the comment on #1630) ──
// The server decides (the status frame's `avatar` / `accent`); the page only draws it. The anonymous View roster has
// neither: its rows get the first character. A picture is only ever a same-origin /ui/img/ path — never a platform's
// CDN (CSP img-src stays 'self'); one that fails to load falls back to the first character, never a broken image.
/** What a row is called: the display name when it has one, else the instance name (shown on hover and in Details). */
export function labelOf(it) {
  const sub = subTopicTitle(it);
  if (sub) return sub;
  const d = it && typeof it.display_name === "string" ? it.display_name.trim() : "";
  return d || nameOf(it);
}

// M-3129: a synced density choice; the same row links, groups and menus stay mounted.
// M-3252 (the user, 11-16): the phone's drawer and the desktop's sidebar keep their own — nav.density is the desktop
// sidebar's (the one value both had until now), nav.densityPhone the drawer's (a window under 900 px: the layout where the
// sidebar is a drawer, app-shell's narrow()). Both still follow the person between devices. The user's defaults: the
// desktop 精簡 (compact), the phone 詳細 (detailed). The split keeps a value already chosen as the desktop's; the phone
// starts at 詳細 until one is chosen there. The list's ⋯ (自訂) and Settings → This device show and change the one for the
// layout in force.
const DENSITY_KEY = "agend_nav_density", PHONE_DENSITY_KEY = "agend_nav_density_phone";
const DRAWER_MEDIA = "(max-width: 899px), (pointer: coarse) and (max-height: 500px) and (max-width: 1023px)";
const drawerLayout = () => { try { return typeof matchMedia === "function" && matchMedia(DRAWER_MEDIA).matches; } catch { return false; } };
const chosen = (v) => (v === "compact" || v === "detailed" ? v : null);
function choiceOf(key, ls) { const p = prefInForce(key); return chosen(p ? p.value : stored(ls)); }
function readSidebarDensity() {
  return drawerLayout() ? (choiceOf("nav.densityPhone", PHONE_DENSITY_KEY) ?? "detailed") : (choiceOf("nav.density", DENSITY_KEY) ?? "compact");
}
const densityNow = () => ({ value: readSidebarDensity(), layout: drawerLayout() ? "phone" : "desk" });
export const sidebarDensityStore = createStore(densityNow());
/** The layout's own value again (a window that crossed 900 px; another device's change). */
export const refreshDensity = () => { const n = densityNow(), c = sidebarDensityStore.get(); if (n.value !== c.value || n.layout !== c.layout) sidebarDensityStore.set(n); };
export function setSidebarDensity(value) {
  const density = value === "compact" ? "compact" : "detailed", phone = drawerLayout();
  savePref(phone ? "nav.densityPhone" : "nav.density", density);
  sidebarDensityStore.set({ value: density, layout: phone ? "phone" : "desk" });
}
onPrefsChanged((keys) => { if (keys.has("nav.density") || keys.has("nav.densityPhone")) refreshDensity(); });
// A window that crosses 900 px (a tablet turned, a desktop window narrowed) shows that layout's own.
try { const mq = typeof matchMedia === "function" ? matchMedia(DRAWER_MEDIA) : null; if (mq && typeof mq.addEventListener === "function") mq.addEventListener("change", refreshDensity); } catch { /* no media queries */ }

// M-3212 (the user, 11-16): the phone's drawer — 滿版, the screen's width (the default since M-3211), or 窄版, 300 px with
// the page beside it (as before). This browser's own choice (localStorage, not a synced pref: a phone and a tablet may
// want different ones); a desk never shows the drawer, so it changes nothing there. Another tab's change follows.
const PHONE_DRAWER_KEY = "agend_phone_drawer";
const readPhoneDrawer = () => (stored(PHONE_DRAWER_KEY) === "narrow" ? "narrow" : "full");
export const phoneDrawerStore = createStore({ value: readPhoneDrawer() });
export function setPhoneDrawer(value) {
  const v = value === "narrow" ? "narrow" : "full";
  phoneDrawerStore.set({ value: v });
  try { if (v === "narrow") localStorage.setItem(PHONE_DRAWER_KEY, v); else localStorage.removeItem(PHONE_DRAWER_KEY); } catch { /* storage off: this page only */ }
}
if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("storage", (e) => { if (!e || e.key === PHONE_DRAWER_KEY || e.key === null) phoneDrawerStore.set({ value: readPhoneDrawer() }); });
}

// ── #1722: both names — which one leads is a synced preference (#1665 "names.primary", default the nickname) ──
const NAMES_KEY = "agend_names_primary";
function readNamesPrimary() {
  const p = prefInForce("names.primary");
  const v = p ? p.value : stored(NAMES_KEY);
  return v === "instance" ? "instance" : "nickname";
}
/** { primary: "nickname" | "instance" } — every surface that names an instance (sidebar, chat header, Needs you) reads it. */
export const namesStore = createStore({ primary: readNamesPrimary() });
export function setNamesPrimary(value) {
  const primary = value === "instance" ? "instance" : "nickname";
  namesStore.set({ primary });
  savePref("names.primary", primary);
}
onPrefsChanged((keys) => { if (keys.has("names.primary")) namesStore.set({ primary: readNamesPrimary() }); });
// One compact-name choice for both layouts. Unset preserves the existing leading-name behavior, including native rows.
function readCompactName() {
  const p = prefInForce("nav.compactName"), value = p ? p.value : stored("agend_nav_compact_name");
  return value === "nickname" || value === "instance" ? value : null;
}
export const compactNameStore = createStore({ value: readCompactName() });
export function setCompactName(value) {
  const name = value === "instance" ? "instance" : "nickname";
  compactNameStore.set({ value: name });
  savePref("nav.compactName", name);
}
onPrefsChanged((keys) => { if (keys.has("nav.compactName")) compactNameStore.set({ value: readCompactName() }); });

// #5704: only the agent list. Other surfaces choose their own CLI marks.
function readListIcons() {
  const shown = (key, local) => {
    const pref = prefInForce(key);
    return pref ? pref.value !== false : stored(local) !== "off";
  };
  return { avatar: shown("nav.avatarCli", "agend_nav_avatar_cli"), compact: shown("nav.compactCli", "agend_nav_compact_cli") };
}
export const listIconsStore = createStore(readListIcons());
export function setListIcon(place, shown) {
  listIconsStore.set({ [place]: shown });
  savePref(place === "avatar" ? "nav.avatarCli" : "nav.compactCli", shown ? null : false);
}
onPrefsChanged((keys) => {
  if (keys.has("nav.avatarCli") || keys.has("nav.compactCli")) listIconsStore.set(readListIcons());
});
/**
 * An instance's two names as the web shows them: the one leading (`primary`) and the other (`secondary`), or "" when
 * there is no other — no nickname, or a nickname that is the instance name itself (one line).
 */
export function namesOf(it, primary = namesStore.get().primary) {
  const real = nameOf(it);
  const sub = subTopicTitle(it);
  if (sub) return { primary: sub, secondary: "" };
  const nick = it && typeof it.display_name === "string" ? it.display_name.trim() : "";
  if (!nick || nick === real) return { primary: real, secondary: "" };
  return primary === "instance" ? { primary: real, secondary: nick } : { primary: nick, secondary: real };
}

/** #1722: the CLI on the avatar's corner — a letter, so it reads without colour (its name is in the row's text too). */
const CLI_MONOGRAM = { "claude-code": "C", codex: "X", "kiro-cli": "K", grok: "G", antigravity: "A", opencode: "O", opencode2: "O2", muse: "M" };
// The authenticated chat supplies the product artwork. Public viewers and older shells
// retain the same letter badges without importing any session-only modules.
function CliMark({ backend, size = 16 }) {
  const Mark = appStore.get().cliProductMark;
  return Mark && KNOWN_BACKENDS.has(backend) ? html`<${Mark} id=${backend} size=${size} />` : CLI_MONOGRAM[backend] || "·";
}
// One path segment under /ui/img/<kind>/ — no further slash or backslash, and not a dot segment ("." / ".." or their
// %2e spellings, which a browser resolves too): the picture can only ever be one of those routes (#1642 review).
const sameOrigin = (src) => typeof src === "string"
  && (/^\/ui\/img\/(bot|avatar|emoji)\/(?!(?:\.|%2[eE]){1,2}(?:\?|$))[^/\\?#\s]+(\?v=[0-9A-Za-z%._-]*)?$/.test(src)
    // #1629: a theme's picture — one name segment, then its 32-hex content id.
    || /^\/ui\/img\/theme\/(?!(?:\.|%2[eE]){1,2}\/)[^/\\?#\s]+\/[0-9a-f]{32}$/.test(src));
/**
 * The avatar to draw: the server's, if it is one the page may load; else the first character. #1629: the agent's theme
 * picture first, while this viewer shows agents' themes (fx.show, not safe mode).
 */
export function avatarOf(it) {
  const th = it && themesShown() ? it.theme_avatar : null;
  if (th && th.kind === "image" && sameOrigin(th.src)) return { kind: "image", src: th.src };
  const a = it && it.avatar;
  if (a && a.kind === "image" && sameOrigin(a.src)) return { kind: "image", src: a.src };
  if (a && a.kind === "emoji" && sameOrigin(a.src)) return { kind: "emoji", src: a.src, alt: typeof a.alt === "string" ? a.alt : "" };
  if (a && a.kind === "emoji" && typeof a.text === "string" && a.text.trim()) return { kind: "emoji", text: a.text.trim() };
  // #1722: the initial is the leading name's ("Names"), not the server's (which is always the nickname's).
  return { kind: "initial", text: firstCharacter(namesOf(it).primary) || (a && a.kind === "initial" && typeof a.text === "string" ? a.text : "") };
}
/** The status dot on the avatar: needs you, crashed, paused, stopped, looks stuck, working, idle — colour AND a label. */
export function dotState(it, exec, awaiting) {
  if (it?.status === "paused" && it.quota_paused) return "quota";
  if (awaiting != null) return "needs";
  if (it?.startup_phase === "queued") return "queued";
  if (it?.startup_phase === "starting") return "starting";
  if (!it || it.status === "crashed") return "crashed";
  if (it.status === "paused") return "paused";
  if (it.status !== "running") return "stopped";
  return exec === "stuck" ? "stuck" : exec === "working" ? "working" : "idle";
}
const DOT = {
  quota: ["warn", () => tn("statusQuotaPaused")],
  queued: ["off", () => t("app.statusQueued")], starting: ["busy", () => t("app.statusStarting")],
  needs: ["warn", () => t("app.needsYou")], crashed: ["bad", () => t("app.statusCrashed")], paused: ["off hollow", () => t("app.statusPaused")],
  stopped: ["off", () => t("app.statusStopped")], stuck: ["warn", () => t("app.statusStuck")], working: ["busy", () => t("app.statusWorking")],
  idle: ["ok", () => t("app.statusIdle")],
};
export function dotLabel(state) { return (DOT[state] || DOT.stopped)[1](); }

/**
 * An instance's avatar with its status dot. #1958: its ring is the identity colour, painted by the row it sits in
 * (identity-color.js: `.idc.id-ring`), for every face.
 */
export function InstanceAvatar({ it, state, cli = false }) {
  useStore(themesStore);                                    // #1629: redraw when the viewer turns agents' themes on or off
  const a = avatarOf(it);
  const [broken, setBroken] = useState("");
  const src = a.kind !== "initial" && a.src && broken !== a.src ? a.src : "";
  const text = a.kind === "emoji" && a.text ? a.text : a.kind === "initial" ? a.text : firstCharacter(namesOf(it).primary);
  const [cls] = DOT[state] || DOT.stopped;
  const label = dotLabel(state);
  return html`<span class=${`av${a.kind === "emoji" ? " av-emoji" : ""}`}>
    ${src ? html`<img src=${src} alt="" decoding="async" onError=${() => setBroken(src)} />` : html`<span class="av-text" aria-hidden="true">${text}</span>`}
    <span class=${`av-dot dot ${cls}`} role="img" aria-label=${label} title=${label}></span>${cli && it && it.backend
      ? html`<span class="av-cli" aria-hidden="true" title=${backendLabel(it.backend)}><${CliMark} backend=${it.backend} size=${12} /></span>` : null}</span>`;
}

function InstanceStatusDot({ state }) {
  const [cls] = DOT[state] || DOT.stopped;
  const label = dotLabel(state);
  return html`<span class=${`inst-status dot ${cls}`} role="img" aria-label=${label} title=${label}></span>`;
}

// ── The list ──

const statusText = (facet) => (facet === "needs" ? t("app.needsYou") : facet === "starting" ? t("app.statusStarting") : facet === "working" ? t("app.statusWorking") : facet === "idle" ? t("app.statusIdle")
  : facet === "crashed" ? t("app.statusCrashed") : t("app.statusStopped"));

// ── #2179: when each instance last replied to a person (the status frame's last_reply) ──
/** A reply this recent (minutes) is highlighted; the highlight fades to nothing over this time. */
export const REPLY_FRESH_MIN = 10;
/** Minutes since the instance last replied to a person, or null (none kept, or no time on this row). */
export function replyAge(it, now = Date.now()) {
  const at = it && typeof it.last_reply === "string" ? Date.parse(it.last_reply) : NaN;
  return Number.isFinite(at) ? Math.max(0, (now - at) / 60000) : null;
}
/** "just now", "2 min ago", "3 h ago", "yesterday", "4 d ago" — in the page's language. */
/** M-4428: a compact (or phone) row's context share after its time (「11 小時前 99%」); none for a Windows agent or no share. */
const ctxText = (it) => (it && it.runtime !== "windows" && Number.isFinite(it.context_pct) ? `${Math.round(Math.min(100, Math.max(0, it.context_pct)))}%` : "");
/** M-4428: the time without its "ago" word, for a narrow row (the % is never the one cut). */
const shortWhen = (text) => String(text || "").replace(/\s*ago$/, "").replace(/前$/, "");
export function replyText(mins) {
  if (mins < 1) return tn("replyJustNow");
  if (mins < 60) return tn("replyMinutes", { n: Math.floor(mins) });
  if (mins < 1440) return tn("replyHours", { n: Math.floor(mins / 60) });
  if (mins < 2880) return tn("replyYesterday");
  return tn("replyDays", { n: Math.floor(mins / 1440) });
}
/**
 * M-3674: minutes since another agent last started a turn for the instance (a message it took up from another
 * instance: the status frame's last_agent_turn), or null. Its last reply to a person (replyAge) counts only turns a
 * person started, so an agent kept busy by others looked idle ("33 天").
 */
export function agentTurnAge(it, now = Date.now()) {
  const at = it && typeof it.last_agent_turn === "string" ? Date.parse(it.last_agent_turn) : NaN;
  return Number.isFinite(at) ? Math.max(0, (now - at) / 60000) : null;
}
/**
 * The row's time (M-3707, the user 11-25: one time again, not M-3674's 人/Agent pair): the most recent response, to a
 * person (last_reply) or to another agent (last_agent_turn), unlabelled, as a reply's time always read ("2 min ago");
 * null for neither. `person`: the time shown is the reply to a person. The title says which kind each was, the newer
 * first, each with its full time. Only a reply to a person highlights the row or moves it in "Recent" (replyAge, below):
 * a turn another agent started updates the time silently.
 */
export function activityText(it, replyMins, agentMins) {
  if (replyMins == null && agentMins == null) return null;
  const at = (k) => dateTimeText(Date.parse(it[k]));
  const agentNewer = agentMins != null && (replyMins == null || agentMins < replyMins);
  const lines = [replyMins != null ? tn("whenPersonTitle", { time: at("last_reply") }) : null, agentMins != null ? tn("whenAgentTitle", { time: at("last_agent_turn") }) : null]
    .filter(Boolean);
  if (agentNewer) lines.reverse();
  return { text: replyText(agentNewer ? agentMins : replyMins), title: lines.join("\n"), person: !agentNewer };
}
/** How strong the highlight is: 1 just after a reply, down to 0 at REPLY_FRESH_MIN minutes. */
export function replyFade(mins) { return mins == null || mins >= REPLY_FRESH_MIN ? 0 : 1 - mins / REPLY_FRESH_MIN; }
/**
 * M-4452 (the user 12-12): the time + % column as wide as the widest row's own time and %, not the 8.6em kept for the
 * longest possible ("yesterday 100%"): the column sits right before the ★ (the name takes the rest), and every row's time
 * still starts at the same x. Measured from what each row shows (its children, left-aligned, so the column's own width
 * never feeds back), set on the list as --inst-meta-w; until measured, or with nothing to measure, the CSS keeps 8.6em.
 */
export function sizeMetaColumn(listEl) {
  if (!listEl || !listEl.querySelectorAll || !listEl.style || typeof listEl.style.setProperty !== "function") return;
  let widest = 0;
  for (const meta of listEl.querySelectorAll(".inst-meta")) {
    const shown = [...meta.children].filter(k => typeof k.getClientRects === "function" && k.getClientRects().length > 0);
    if (!shown.length) continue;
    const first = shown[0].getBoundingClientRect(), last = shown[shown.length - 1].getBoundingClientRect();
    widest = Math.max(widest, last.right - first.left);
  }
  const value = widest > 0 ? `${Math.ceil(widest)}px` : "";
  const now = typeof listEl.style.getPropertyValue === "function" ? listEl.style.getPropertyValue("--inst-meta-w") : null;
  if (now === value) return;
  if (value) listEl.style.setProperty("--inst-meta-w", value); else listEl.style.removeProperty("--inst-meta-w");
}
/** The highlight's strength on the row, through the CSSOM (style-src has no 'unsafe-inline'). */
function paintReply(el, fade) {
  if (!el) return;
  if (fade > 0) el.style.setProperty("--reply-a", fade.toFixed(3)); else el.style.removeProperty("--reply-a");
}
/** Most recent reply first; rows with none keep their order after them (a stable sort). */
function byRecentReply(age) {
  return (a, b) => {
    const x = age(a), y = age(b);
    if (x == null || y == null) return x == null ? (y == null ? 0 : 1) : -1;
    return x - y;
  };
}
/** The group that holds every non-favorite row in "recent" mode: no tag or team can be it, and it is never saved. */
const RECENT_GROUP = "\u0000recent";

/**
 * M-4827 (the user's plan A): ONE filter button beside the field — its badge is how many filters are set — and one menu
 * with every group (狀態, CLI) and Clear. On a phone the menu is a bottom sheet (app.css), on a desk a card that opens
 * upward from the filter row, as wide as its content. Native checkboxes: Tab moves, Space toggles without closing.
 * A restored sidebar never opens it or steals focus.
 */
function FilterMenu({ groups, flip, reset }) {
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  const count = groups.reduce((n, g) => n + g.selected.length, 0);
  useLayoutEffect(() => {
    if (!open) return undefined;
    const root = box.current, doc = root && root.ownerDocument;
    if (!doc) return undefined;
    const button = root.querySelector(".nav-filter-btn");
    const close = (refocus) => { setOpen(false); if (refocus) button?.focus({ preventScroll: true }); };
    const away = (e) => { if (!root.contains(e.target)) close(false); };   // a tap or a Tab out of it
    const esc = (e) => { if (e.key !== "Escape" || e.isComposing) return; e.preventDefault(); e.stopPropagation(); close(true); };   // the drawer stays
    root.querySelector(".nav-filter-menu input")?.focus({ preventScroll: true });
    doc.addEventListener("pointerdown", away, true);
    doc.addEventListener("focusin", away, true);
    doc.addEventListener("keydown", esc, true);
    return () => { doc.removeEventListener("pointerdown", away, true); doc.removeEventListener("focusin", away, true); doc.removeEventListener("keydown", esc, true); };
  }, [open]);
  const name = t("navFilter.filter");
  return html`<div class="nav-filter" ref=${box}>
    <button type="button" class=${`icon-btn nav-filter-btn${count ? " on" : ""}`} aria-haspopup="dialog" aria-expanded=${open ? "true" : "false"}
      aria-label=${count ? `${name} · ${tn("facetSelected", { n: count })}` : name} title=${name} onClick=${() => setOpen(current => !current)}>
      <${Icon} name="sliders" />${count ? html`<span class="nav-filter-n" aria-hidden="true">${count}</span>` : null}</button>
    ${open ? html`<div class="nav-sheet-scrim" aria-hidden="true" onClick=${() => setOpen(false)}></div>
      <div class="nav-filter-menu nav-sheet" role="dialog" aria-label=${name}>
      ${groups.map(g => html`<fieldset key=${g.id} class="nav-filter-group"><legend>${g.label}</legend>
        ${g.values.map(value => html`<label key=${value} class="nav-chip"><input type="checkbox" checked=${g.selected.includes(value)}
          onChange=${() => flip(g.id, value)} />${g.id === "cli" && appStore.get().cliProductMark ? html`<span class="inst-cli" aria-hidden="true"><${CliMark} backend=${value} /></span>` : null}<span>${g.text(value)}</span></label>`)}</fieldset>`)}
      ${/* Clear goes once nothing is set: focus moves to the menu's first box, never left on the page (audit P3). */
        count ? html`<button type="button" class="btn btn-sm nav-filter-reset" onClick=${() => {
          reset(); box.current?.querySelector(".nav-filter-menu input")?.focus({ preventScroll: true }); }}>${tn("filterFacetsReset")}</button>` : null}
    </div>` : null}
  </div>`;
}

/** #2179: the sort button and its menu — how the list sorts, said on the button. */
function SortMenu({ sort, phone = false }) {
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  const popup = useRef(null);
  useLayoutEffect(() => {
    if (!open || !popup.current || !window.innerHeight) return undefined;
    const fit = () => {
      const menu = popup.current;
      if (!menu) return;
      // M-4827: on a phone it is a bottom sheet (fixed, sized by app.css): no height from the list section's bottom.
      if (menu.ownerDocument.defaultView?.getComputedStyle?.(menu).position === "fixed") { menu.style.removeProperty("max-height"); return; }
      const clip = menu.closest(".side-section")?.getBoundingClientRect();
      const bottom = Math.min(window.innerHeight, clip?.bottom ?? window.innerHeight);
      menu.style.maxHeight = `${Math.max(0, bottom - menu.getBoundingClientRect().top - 8)}px`;
    };
    fit(); window.addEventListener("resize", fit); window.addEventListener("scroll", fit, true);
    return () => { window.removeEventListener("resize", fit); window.removeEventListener("scroll", fit, true); };
  }, [open]);
  useLayoutEffect(() => {
    if (!open) return undefined;
    const doc = box.current && box.current.ownerDocument;
    if (!doc) return undefined;
    const away = (e) => { if (box.current && !box.current.contains(e.target)) setOpen(false); };
    // M-4827: the drawer stays (the shell's Escape would close it too), as the filter menu's does.
    const esc = (e) => {
      if (e.key !== "Escape" || e.isComposing) return;
      e.preventDefault(); e.stopPropagation(); setOpen(false);
      box.current?.querySelector(".nav-sort-btn")?.focus({ preventScroll: true });   // back to its button, as the filter menu's does (agy)
    };
    doc.addEventListener("pointerdown", away, true);
    doc.addEventListener("keydown", esc, true);
    return () => { doc.removeEventListener("pointerdown", away, true); doc.removeEventListener("keydown", esc, true); };
  }, [open]);
  const recent = sort.mode === "recent";
  // M-3164: the list's density, the same synced choice as Settings (nav.density, M-3129): either place changes it at once, for both.
  // M-3252: the one for the layout in force (the drawer's on a phone, the sidebar's on a desktop).
  const density = useStore(sidebarDensityStore).value;
  const leadingName = useStore(namesStore).primary;
  const compactName = useStore(compactNameStore).value ?? leadingName;
  const drawer = useStore(phoneDrawerStore).value;   // M-3212
  const drawerRadio = (value, label) => html`<label class="nav-sort-opt"><input type="radio" name="nav-sort-drawer" value=${value}
      checked=${drawer === value} onChange=${() => setPhoneDrawer(value)} /><span>${label}</span></label>`;
  const densityRadio = (value, label) => html`<label class="nav-sort-opt"><input type="radio" name="nav-sort-density" value=${value}
      checked=${density === value} onChange=${() => setSidebarDensity(value)} /><span>${label}</span></label>`;
  const radio = (group, value, label, hint) => html`<label class="nav-sort-opt"><input type="radio" name=${`nav-sort-${group}`} value=${value}
      checked=${sort[group] === value} onChange=${() => setNavSort({ [group]: value })} /><span>${label}${hint ? html`<span class="nav-sort-hint">${hint}</span>` : null}</span></label>`;
  // M-3212: `phone` — the same menu from an icon beside the phone drawer's filter (its list header, with the chip, is hidden there).
  return html`<div class=${`nav-sort${phone ? " nav-sort-phone" : ""}`} ref=${box}>
    ${phone ? html`<button type="button" class=${`icon-btn nav-sort-btn${recent ? " on" : ""}`} aria-haspopup="dialog" aria-expanded=${open ? "true" : "false"}
      aria-label=${`${tn("sortTitle")}: ${tn(recent ? "sortRecent" : "sortCustom")}`} title=${tn("sortTitle")} onClick=${() => setOpen(!open)}><${Icon} name="sort" /></button>`
    : html`<button type="button" class=${`chip-btn nav-sort-btn${recent ? " on" : ""}`} aria-haspopup="dialog" aria-expanded=${open ? "true" : "false"}
      title=${tn("sortTitle")} onClick=${() => setOpen(!open)}><${Icon} name="sort" size=${12} /><span>${tn(recent ? "sortRecent" : "sortCustom")}</span></button>`}
    ${open && phone ? html`<div class="nav-sheet-scrim" aria-hidden="true" onClick=${() => setOpen(false)}></div>` : null}
    ${open ? html`<div ref=${popup} class=${`nav-sort-menu${phone ? " nav-sheet" : ""}`} role="dialog" aria-label=${tn("sortTitle")}>
      <fieldset><legend>${tn("sortTitle")}</legend>
        ${radio("mode", "custom", tn("sortCustom"), tn("sortCustomHint"))}
        ${radio("mode", "recent", tn("sortRecent"), tn("sortRecentHint"))}</fieldset>
      <fieldset><legend>${tn("sortFavs")}</legend>
        ${radio("favs", "fixed", tn("sortFavsFixed"), "")}
        ${radio("favs", "recent", tn("sortFavsRecent"), "")}</fieldset>
      <fieldset><legend>${tn("sortDisplay")}</legend>
        ${densityRadio("detailed", tn("sortDisplayDetailed"))}
        ${densityRadio("compact", tn("sortDisplayCompact"))}
        <fieldset class="nav-sort-sub"><legend>${t("app.compactName")}</legend>
          ${["nickname", "instance"].map(value => html`<label class="nav-sort-opt"><input type="radio" name="nav-sort-compact-name" value=${value}
            checked=${compactName === value} onChange=${() => setCompactName(value)} /><span>${t(value === "nickname" ? "app.compactNickname" : "app.compactInstance")}</span></label>`)}</fieldset>
        ${/* M-3212: a phone's only (app.css hides it from 900 px): the drawer's width, this browser's own. */ ""}
        <fieldset class="nav-sort-sub nav-sort-drawer"><legend>${tn("sortPhoneDrawer")}</legend>
          ${drawerRadio("full", tn("sortPhoneDrawerFull"))}
          ${drawerRadio("narrow", tn("sortPhoneDrawerNarrow"))}</fieldset></fieldset>
    </div>` : null}
  </div>`;
}

/**
 * The sidebar's instance list. `route`: the page's (which instance is open, and which view a row opens). `items`: the
 * rows (status frames' instances, or View's roster for an anonymous reader); `loaded` false shows a skeleton.
 * `exec` / `awaiting`: live state by name (empty for the anonymous reader). `onPick`: a row was clicked (the drawer
 * closes).
 */
/** M-4428 (Prism on #5167): an id part with no separator inside it — the text's UTF-8 bytes in hex (never "-"). */
const idHex = (v) => [...new TextEncoder().encode(String(v ?? ""))].map((b) => b.toString(16).padStart(2, "0")).join("");
let navListSeq = 0;
// #5495: only roots participate in sorting and dragging. A partial roster may
// omit a parent. Keep that accessible row reachable.
function topicFamilies(items, byName) {
  const children = new Map(), parentOf = new Map();
  const roots = items.filter(it => {
    const parent = subTopicParent(it);
    if (!parent) return true;
    if (it.sub_topic.state === "archived") return false;
    if (!byName.has(parent) || subTopicParent(byName.get(parent))) return true;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(nameOf(it));
    parentOf.set(nameOf(it), parent);
    return false;
  });
  return { roots, children, parentOf };
}

/**
 * The list as the sidebar shows it unfiltered: its groups, top to bottom, and the agents in each. The sidebar draws from it,
 * and a chooser that keeps the sidebar's order (chat-forward.js) reads it once.
 */
export function sidebarGroups(items, nav, { viewOnly = false, now = Date.now() } = {}) {
  const byName = new Map(items.map((it) => [nameOf(it), it]));
  const { roots, children, parentOf } = topicFamilies(items, byName);
  const { groupNames, instByGroup } = computeOrder(roots, nav.order);
  // #1664: the favorites that are instances now, as a group of their own on top; the other groups keep the rest, in
  // their order. Changing them: a signed-in page that may write preferences (not the public link, not the anonymous
  // reader — they still see the list).
  // #3008 G2: the General, when the server marks one (a web-only fleet), comes first — out of every other group.
  const general = roots.find((it) => it && it.general === true);
  const generalName = general ? nameOf(general) : null;
  const favSet = new Set(nav.favorites.filter((n) => byName.has(n) && n !== generalName));
  const favs = [...favSet].filter(n => !parentOf.has(n) && byName.get(n).sub_topic?.state !== "archived");
  // #2179: "recent" mode: the favorites keep their order or are sorted too, and every other row is one list, the last
  // reply first. "custom" (the default) is the person's own order — a reply never moves a row.
  // The anonymous View reader (viewOnly) has no reply times (/api/profiles carries none) and no way to change the sort:
  // its list is always Custom, whatever this browser kept from a signed-in page (#2181 review).
  const recent = !viewOnly && nav.sort.mode === "recent", favsSorted = recent && nav.sort.favs === "recent";
  let shownGroups, shownInsts;
  if (recent) {
    const sortRecent = byRecentReply((n) => replyAge(byName.get(n), now));
    const rest = groupNames.flatMap((g) => instByGroup.get(g) || []).filter((n) => !favSet.has(n) && n !== generalName).sort(sortRecent);
    shownGroups = [...(favs.length ? [FAV_GROUP] : []), ...(rest.length ? [RECENT_GROUP] : [])];
    shownInsts = new Map([[FAV_GROUP, favsSorted ? [...favs].sort(sortRecent) : favs], [RECENT_GROUP, rest]]);
  } else {
    shownGroups = favs.length ? [FAV_GROUP, ...groupNames] : groupNames;
    shownInsts = new Map([...instByGroup].map(([g, names]) => [g, names.filter((n) => !favSet.has(n) && n !== generalName)]));
    if (favs.length) shownInsts.set(FAV_GROUP, favs);
  }
  if (generalName) { shownGroups = [GENERAL_GROUP, ...shownGroups]; shownInsts.set(GENERAL_GROUP, [generalName]); }
  return { byName, roots, children, parentOf, groupNames, instByGroup, favs, favSet, favsSorted, recent, shownGroups, shownInsts };
}
/** A group's agents in the order its rows are drawn: who reports to whom, nested (not in the groups AgEnD makes itself). */
const treeOf = (g, names, byName, flat) => g === FAV_GROUP || g === GENERAL_GROUP || g === RECENT_GROUP ? names.map((item) => ({ item, depth: 0 }))
  : reportingTree(names, (name) => name, (name) => subTopicParent(byName.get(name)) ?? (flat ? undefined : byName.get(name)?.reports_to)).ordered;
/** The whole list as it stands now, every group open: [{ group, label, rows: [{ it, depth }] }]. For a signed-in page. */
export function sidebarSnapshot(items, nav = navStore.get()) {
  const { byName, children, shownGroups, shownInsts } = sidebarGroups(items, nav);
  return shownGroups.map((group) => ({ group,
    label: group === FAV_GROUP ? tn("favorites") : group === GENERAL_GROUP ? tn("generalGroup") : group === RECENT_GROUP ? tn("recentOthers") : groupLabel(group),
    rows: treeOf(group, shownInsts.get(group) || [], byName, guestPage()).flatMap(({ item, depth }) =>
      [{ it: byName.get(item), depth }, ...(children.get(item) || []).map((n) => ({ it: byName.get(n), depth: depth + 1 }))]) })).filter((g) => g.rows.length);
}

// Browser-local only. A forced expansion never overwrites the person's choice.
function useTopicState(open) {
  const key = "agend_closed_topics";
  const [closed, setClosed] = useState(() => {
    try { return new Set(strings(JSON.parse(stored(key) || "[]"))); } catch { return new Set(); }
  });
  const seen = useRef(new Map());
  const name = open && nameOf(open), reply = open?.last_reply;
  useLayoutEffect(() => {
    if (!name || !reply) return;
    seen.current.set(name, reply);
    try { localStorage.setItem("agend_topic_seen:" + name, reply); } catch { /* private browser */ }
  }, [name, reply]);
  return {
    closed,
    toggle(n) {
      const next = new Set(closed);
      if (!next.delete(n)) next.add(n);
      setClosed(next);
      try { localStorage.setItem(key, JSON.stringify([...next])); } catch { /* private browser */ }
    },
    unread(it) {
      const n = nameOf(it);
      const last = stored("agend_topic_seen:" + n) || seen.current.get(n);
      return Date.parse(it.last_reply) > (Date.parse(last) || 0);
    },
  };
}

export function InstanceNav({ route, items, loaded = true, exec = {}, awaiting = {}, viewOnly = false, onPick, onNew = null }) {
  // This list's own prefix for its rows' description ids (two lists on one page never share one).
  const listId = useRef(0);
  if (!listId.current) listId.current = ++navListSeq;
  const nav = useStore(navStore);
  const app = useStore(appStore), workspace = app.chatWorkspace;
  const [context, setContext] = useState(null);
  const hold = useRef(null), heldClick = useRef(null), contextId = useRef(0);
  const cancelHold = () => { if (hold.current) clearTimeout(hold.current.timer); hold.current = null; };
  useLayoutEffect(() => {
    const scroll = () => cancelHold();
    window.addEventListener("scroll", scroll, true);
    return () => { cancelHold(); window.removeEventListener("scroll", scroll, true); };
  }, []);
  useLayoutEffect(() => { cancelHold(); setContext(null); }, [route?.panel, route?.instance, viewOnly]);
  const contextAllowed = () => !viewOnly && !guestPage() && typeof app.sidebarChatMenu === "function";
  const openContext = (name, event) => {
    if (!contextAllowed()) return false;
    event.preventDefault(); event.stopPropagation(); cancelHold();
    const row = event.currentTarget.closest?.("[data-agent-row]") || event.currentTarget;
    const anchor = row.querySelector("a.inst");
    if (!anchor) return false;
    anchor.focus({ preventScroll: true });
    setContext({name, anchor, id: ++contextId.current}); return true;
  };
  const contextEvents = name => ({
    onContextMenu: event => openContext(name, event),
    onKeyDown: event => { if (event.key === "Escape" && event.target.closest?.("dialog[open]")) { event.stopPropagation(); return; } if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) openContext(name, event); },
    onPointerDown: event => {
      cancelHold();
      if (!contextAllowed() || event.pointerType !== "touch" || (event.button != null && event.button !== 0) || event.target.closest?.("button")) return;
      const currentTarget = event.currentTarget, x = event.clientX, y = event.clientY;
      hold.current = {name, x, y, pointerId:event.pointerId, timer:setTimeout(() => {
        hold.current = null;
        if (!currentTarget.isConnected || !contextAllowed()) return;
        heldClick.current = {name, pointerId:event.pointerId, until:contextNow()+1000};
        openContext(name, {currentTarget, preventDefault(){}, stopPropagation(){}});
      }, 500)};
    },
    onPointerMove: event => { const h = hold.current; if (h && (Math.abs(event.clientX-h.x)>8 || Math.abs(event.clientY-h.y)>8)) cancelHold(); },
    onPointerUp: cancelHold, onPointerCancel: cancelHold, onDragStart: cancelHold,
    onClickCapture: event => { if (heldClick.current?.name === name && contextNow() < heldClick.current.until && (!event.target.closest?.("[role=menu],dialog") || event.pointerId === heldClick.current.pointerId)) { heldClick.current=null; event.preventDefault(); event.stopPropagation(); } },
  });
  const styledMenus = typeof getComputedStyle === "function" && getComputedStyle(document.documentElement).getPropertyValue?.("--agent-menu-version")?.trim() === "1";
  const names = useStore(namesStore);   // #1722: which name leads
  const density = useStore(sidebarDensityStore);
  const compact = density.value === "compact";
  const icons = useStore(listIconsStore);
  const compactName = useStore(compactNameStore).value;
  useIdentityColors();                  // #1958: repaint when the host's colour settings or the themes switch change
  const filterRef = useRef(null);
  const list = useRef(null);
  const drag = useRef(null);
  const focusRow = useRef(null);
  useLayoutEffect(() => {
    if (!focusRow.current) return;
    const row = [...(list.current?.querySelectorAll("[data-agent-row]") || [])].find(el => el.getAttribute("data-agent-row") === focusRow.current);
    focusRow.current = null;
    // Starring moves a row into another group. Return keyboard focus to its new slot, or Edit if its group is folded.
    (row?.querySelector(".inst-row-menu > button") || list.current?.querySelector(".fav-edit"))?.focus({ preventScroll: true });
  }, [nav.favorites]);
  // #2179: the reply times and their highlight move on by themselves — the list is drawn again every 30 s.
  const [, setTick] = useState(0);
  useLayoutEffect(() => everyShown(() => setTick((n) => n + 1), 30000), []);
  // #1664: "☆ Edit" — the stars on every row (on a phone the only way to them) and ↑ ↓ on the favorites — only on the
  // full list, as drag: in a filtered one the row above may not be the one above in the list (#1677 review).
  const [editing, setEditing] = useState(false);
  // Where a row goes: the view the page is in (#1523 §3.1). View → View; Details → Details; everywhere else, a Fleet tab
  // included (#1917: the user's call, replacing Q4 = A), → Chat. The anonymous reader only ever has View.
  const panelPath = viewOnly || (route && route.panel === "view") ? viewPath
    : route && route.panel === "log" ? logPath                                  // #1218: Log → Log
    : route && route.panel === "details" ? detailsPath : chatPath;
  const active = route && (route.panel === "chat" || route.panel === "view" || route.panel === "log" || route.panel === "details") ? route.instance : null;
  // A selected row returns to Chat; a different row keeps the current view. Real hrefs give Enter the same action.
  const rowPath = (name) => !viewOnly && name === active ? chatPath(name)
    : byName.get(name)?.runtime === "windows" && ["view", "log", "details"].includes(route?.panel) ? chatPath(name) : panelPath(name);
  const own = (map, name) => Object.prototype.hasOwnProperty.call(map, name);
  const byName = new Map(items.map((it) => [nameOf(it), it]));
  const facetOf = (name) => statusFacet(byName.get(name), own(exec, name) ? exec[name] : null, own(awaiting, name) ? awaiting[name] : null);
  const { roots, children, parentOf, groupNames, instByGroup, favs, favSet, favsSorted, recent, shownGroups, shownInsts } = sidebarGroups(items, nav, { viewOnly });
  const topics = useTopicState(route?.panel === "chat" && parentOf.has(active) ? byName.get(active) : null);
  const known = new Set(byName.keys());
  const canStar = !viewOnly && prefsWritable("nav.favorites");
  const canConfigure = !viewOnly && !guestPage();      // Details needs a session: not the anonymous reader, not a guest
  // #1920: a guest's list is not reordered (the order is the host's). #2855: it stars, sorts and filters as its own
  // preferences (kept on the host under its account), with reply times that only count replies its channel showed.
  const guest = guestPage();
  // #2179: when each row last replied (a guest's: replies its channel showed).
  const now = Date.now(), ageOf = (n) => (viewOnly ? null : replyAge(byName.get(n), now));
  const f = nav.filter;
  const activeStatus = guest ? f.status.filter((s) => s !== "needs") : f.status;
  // Filter individual rows for accurate counts, then restore the parents of matches.
  // Pin the current family once, even if the selected child didn't match.
  const families = new Map([...shownInsts].map(([g, names]) => [g, names.flatMap(n => [n, ...(children.get(n) || [])])]));
  const shown = filterSidebar(shownGroups, families, byName, f.q, backendLabel, { status: activeStatus, cli: f.cli, statusOf: facetOf });
  const matches = new Set(shown.groups.flatMap(x => x.names));
  const selectedParent = parentOf.get(active);
  const pinned = shown.active && active && byName.has(active) && byName.get(active).sub_topic?.state !== "archived"
    ? selectedParent || active : null;
  const listed = shown.groups.map(({ group, names }) => ({
    group, names: [...new Set(names.map(n => parentOf.get(n) || n))].filter(n => n !== pinned),
  })).filter(x => x.names.length);
  useLayoutEffect(() => { keepActiveInView(list.current); }, [active, items.length, loaded, shown.active]);
  // M-4452: the time + % column fits the rows drawn — after every draw (a time ticks, a row comes or goes) and when the
  // list's width changes (a narrow row shows the short time).
  const updateEdge = el => {
    if (el) el.toggleAttribute("data-more-below", el.clientHeight > 0 && el.scrollHeight - el.clientHeight - el.scrollTop > 1);
  };
  const measure = el => { sizeMetaColumn(el); updateEdge(el); };
  useLayoutEffect(() => { measure(list.current); });
  useLayoutEffect(() => {
    const el = list.current;
    if (!el || typeof ResizeObserver !== "function") return undefined;
    const ro = new ResizeObserver(() => measure(el));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const backends = [...new Set(items.map((it) => it.backend).filter((b) => typeof b === "string" && b))].sort((a, b) => backendLabel(a).localeCompare(backendLabel(b)));
  const toggle = (g) => { const c = new Set(navStore.get().collapsed); if (c.has(g)) c.delete(g); else c.add(g); setCollapsed(c); };
  // From the store, not this render's copy: two clicks before the next render must both count.
  const flip = (key, value) => { const cur = new Set(navStore.get().filter[key]); if (cur.has(value)) cur.delete(value); else cur.add(value); setNavFilter({ [key]: [...cur] }); };
  // Drag to reorder: only the full list (a filtered subset would be ambiguous), groups among groups, instances within
  // their group.
  const dragProps = (item, allowOrder = true) => {
    const reorder = allowOrder && !shown.active && !guest && !recent; // #2179: not while sorted by reply
    const dock = item.type === "instance" && !guest && workspace?.dragStart;
    if (!reorder && !dock) return {};
    return {
    draggable: true,
    onDragStart: (e) => {
      const docking = dock && workspace.dragStart(item.name, e);
      if (!reorder && !docking) { e.preventDefault(); return; }
      drag.current = reorder ? item : null; e.currentTarget.classList.add("dragging");
      try { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", item.name); } catch { /* Firefox needs data */ }
    },
    onDragEnd: (e) => { workspace?.dragEnd?.(); e.currentTarget.classList.remove("dragging"); drag.current = null; },
    onDragOver: (e) => {
      if (!reorder) return;
      const d = drag.current;
      if (!d || d.type !== item.type || d.name === item.name || (item.type === "instance" && d.group !== item.group)) return;
      e.preventDefault();
      const r = e.currentTarget.getBoundingClientRect();
      const before = e.clientY < r.top + r.height / 2;
      e.currentTarget.classList.toggle("drop-before", before);
      e.currentTarget.classList.toggle("drop-after", !before);
    },
    onDragLeave: (e) => e.currentTarget.classList.remove("drop-before", "drop-after"),
    onDrop: (e) => {
      if (!reorder) return;
      e.preventDefault();
      const before = e.currentTarget.classList.contains("drop-before");
      e.currentTarget.classList.remove("drop-before", "drop-after");
      const d = drag.current;
      if (!d || d.type !== item.type) return;
      const names = [...groupNames], insts = new Map([...instByGroup].map(([g, n]) => [g, [...n]]));
      if (item.type === "group") moveIn(names, d.name, item.name, before);
      else if (d.group === item.group) moveIn(insts.get(item.group), d.name, item.name, before);
      else return;
      persistOrder(names, insts);
    },
    };
  };
  const statusFacets = guest ? STATUS_FACETS.filter((s) => s !== "needs") : STATUS_FACETS;
  // M-4827: the filter menu's groups — 狀態 (not on a read-only view) and CLI (with more than one backend, or one picked).
  const filterGroups = [
    ...(viewOnly ? [] : [{ id: "status", values: statusFacets, label: tn("filterStatus"), text: statusText, selected: activeStatus }]),
    ...(backends.length > 1 || f.cli.length ? [{ id: "cli", values: backends, label: tn("filterCli"), text: backendLabel, selected: f.cli }] : []),
  ];
  const row = (name, g, i, count, depth, topicControl = null) => {
    const it = byName.get(name);
    const manager = !guest && !viewOnly ? byName.get(it.reports_to) : null;
    const subOf = subTopicParent(it);
    const reporting = subOf ? t("subTopicNav.of", byName.has(subOf) ? namesOf(byName.get(subOf)).primary : subOf)
      : manager ? t("reporting.reportsTo", namesOf(manager).primary) : "";
    // #1722: both names, the preferred one first; one line when there is no other.
    const preferred = namesOf(it, compact && compactName ? compactName : names.primary);
    const label = compact && compactName ? preferred.primary : it.runtime === "windows" ? it.display_name || preferred.primary : preferred.primary;
    // Only squeeze the prefix. Keep the actual ID intact for copying, titles and assistive text.
    const splitId = compact && density.layout === "desk" && label === name && /^[A-Za-z0-9._-]{8,}$/.test(name);
    const secondary = it.runtime === "windows" ? backendLabel(it.backend) : preferred.secondary;
    const facet = facetOf(name);
    const waiting = own(awaiting, name) ? awaiting[name] : null;
    const on = name === active;
    const fav = g === FAV_GROUP && !subOf, starred = favSet.has(name);
    // #1958: its identity colour — the ring, a left bar and/or the name, as resolved; painted through the CSSOM.
    const id = identityOf(it, { sidebar: true });
    const full = !starred && favSet.size >= MAX_FAVORITES;
    // #2179 (B5, the user's pick): the % (and the ★ beside the row) on the name's line; the time of the last reply at the
    // end of the second line, highlighted for REPLY_FRESH_MIN minutes, fading by itself (a reply under a minute pulses once).
    const mins = ageOf(name), fade = replyFade(mins);
    // M-3674/M-3707: the time is the newer of that reply and the last turn another agent started (a busy agent no longer
    // reads "33 天前"); the highlight and "Recent" stay the reply's.
    const amins = viewOnly ? null : agentTurnAge(byName.get(name), now), act = activityText(byName.get(name) || {}, mins, amins);
    // Detailed rows share one layout: name and context above the secondary label and time.
    const when = act ? html`<span class=${`inst-when${fade > 0 && act.person ? " fresh" : ""}`} title=${act.title}>${act.text}</span>` : null;
    const share = compact ? ctxText(it) : "";
    const two = !!secondary || !!act || !!share;
    // Prism on #5167: a compact row's link is named by its names alone (aria-label); its time and share are its
    // description — one time, and the share in the tooltip's own words (「上下文：99%」); M-4884: "No info" when neither.
    const desc = compact ? ([act?.text, share ? tn("tooltipContext", { value: share }) : null].filter(Boolean).join(" · ") || t("agentRow.noInfo")) : "";
    // Each part encoded so no two rows can meet (group "a-b" with agent "c" is never group "a" with agent "b-c").
    const descId = desc ? `inst-desc-${listId.current}--${idHex(g)}--${idHex(name)}` : undefined;
    const menuItems = [
      canStar ? { key: "favorite", label: t(`agentRow.${starred ? "remove" : "add"}`), icon: "star", disabled: full,
        iconClass: starred ? "menu-starred" : undefined,
        title: full ? tn("favFull", { max: MAX_FAVORITES }) : undefined,
        onSelect: () => { focusRow.current = name; toggleFavorite(name, known); } } : null,
      workspace && !viewOnly && route?.instance ? { key: "beside", label: workspace.label(name), icon: "sidebar", onSelect: () => workspace.open(name) } : null,
      canConfigure && supportsInstanceFeature(it, "details") ? { key: "settings", label: t("app.details"), icon: "settings", onSelect: () => {
        if (workspace && route?.instance) workspace.settings(name);
        else { navigate(`${detailsPath(name)}?cat=basic`); onPick?.(); }
      } } : null,
      topicControl ? { key: "topics", label: t(topicControl.folded ? "subTopicNav.expand" : "subTopicNav.collapse"), icon: "chevron",
        iconClass: topicControl.folded ? "caret folded" : "caret", disabled: topicControl.forced,
        onSelect: () => { topicControl.toggle(); } } : null,
      ...(fav && editing && canStar ? [
        { key: "up", label: tn("favUp", { name: label }), icon: "up", disabled: shown.active || favsSorted || i === 0,
          title: shown.active ? tn("favFiltered") : favsSorted ? tn("favSorted") : tn("favUp", { name: label }),
          onSelect: () => { if (!shown.active && !favsSorted) { focusRow.current = name; moveFavorite(name, -1, known, favs); } } },
        { key: "down", label: tn("favDown", { name: label }), icon: "down", disabled: shown.active || favsSorted || i === count - 1,
          title: shown.active ? tn("favFiltered") : favsSorted ? tn("favSorted") : tn("favDown", { name: label }),
          onSelect: () => { if (!shown.active && !favsSorted) { focusRow.current = name; moveFavorite(name, 1, known, favs); } } },
      ] : []),
    ].filter(Boolean);
    const favorite = menuItems.find(item => item.key === "favorite");
    const contextFavorite = favorite ? { ...favorite, label: t(`agentRow.${starred ? "contextRemove" : "contextAdd"}`),
      onSelect: () => { setContext(null); favorite.onSelect(); } } : null;
    const topicItem = menuItems.find(item => item.key === "topics");
    const contextTopics = topicItem ? { ...topicItem, onSelect: () => { setContext(null); topicItem.onSelect(); } } : null;
    const hasUnread = !viewOnly && ((!!subOf && !on && topics.unread(it)) || !!topicControl?.unread);
    const nameContent = splitId ? html`<span class="inst-id-start">${name.slice(0, -4)}</span><span class="inst-id-end">${name.slice(-4)}</span>` : label;
    return html`<li key=${name} data-agent-row=${name} data-reporting-depth=${depth ? Math.min(depth, 4) : undefined} class=${`v-li${!compact && two ? " two-line" : ""}${subOf ? " is-subtopic" : ""}`} ...${contextEvents(name)}><a class=${`inst v-inst${on ? " active" : ""}${starred ? " inst-favorite" : ""}${fade > 0 ? " replied" : ""}${mins != null && mins < 1 ? " just" : ""} ${identityClasses(id)}`}
        ref=${(el) => { paintIdentity(el, id); paintReply(el, fade); }} href=${rowPath(name)} title=${[instanceTooltip(it), reporting].filter(Boolean).join("\n")}
        aria-label=${compact ? [...new Set([label, subOf ? "" : name, labelOf(it), hasUnread ? t("subTopicNav.unread") : "", it.backend && backendLabel(it.backend), reporting].filter(Boolean))].join(" · ") : undefined} aria-describedby=${descId}
        aria-current=${on ? "page" : undefined} onClick=${onPick} ...${dragProps({ type: "instance", name, group: g }, !fav && !subOf)}>
      ${compact ? html`<${InstanceStatusDot} state=${dotState(it, own(exec, name) ? exec[name] : null, waiting)} />`
        : html`<${InstanceAvatar} it=${it} state=${dotState(it, own(exec, name) ? exec[name] : null, waiting)} cli=${icons.avatar} />`}
      <span class="inst-text"><span class="inst-line">${subOf ? html`<span class="inst-branch" aria-hidden="true">↳</span>` : null}<span class=${`inst-name${hasUnread ? " has-unread" : ""}`} title=${label}>${hasUnread ? html`<span class="inst-name-text">${nameContent}</span><span class="inst-unread" aria-hidden="true"></span>` : nameContent}</span>
          ${it.cli_adapter === "acp" ? (() => {
            const unverified = unverifiedTitle(it);
            return unverified
              ? html`<span class="mode-badge unverified" title=${unverified}>${acpText("badgeUnverified")}</span>`
              : html`<span class="mode-badge" title=${acpText("badgeTitle")}>${acpText("badge")}</span>`;
          })() : null}
          ${compact && icons.compact && it.backend ? html`<span class="inst-cli" title=${backendLabel(it.backend)} aria-hidden="true"><${CliMark} backend=${it.backend} /></span>` : null}
          ${!compact ? html`<span class=${`v-meta${it.runtime !== "windows" && nearAutocompact(it) ? " near" : ""}`}>${it.runtime === "windows" ? "Windows" : it.context_pct != null ? `${Math.round(it.context_pct)}%` : ""}</span>` : null}</span>
        ${compact ? html`<span class="inst-line inst-line2"><span class="inst-meta">
          ${act || share ? html`${when}${act ? html`<span class=${`inst-when inst-when-short${fade > 0 && act.person ? " fresh" : ""}`} title=${act.title}>${shortWhen(act.text)}</span>` : null}${share ? html`<span class=${`inst-ctx${nearAutocompact(it) ? " near" : ""}`}>${share}</span>` : null}`
            : html`<span class="inst-meta-empty">${t("agentRow.noInfo")}</span>`}</span></span>`
          : two ? html`<span class="inst-line inst-line2"><span class="inst-alt" title=${secondary || undefined}>${secondary || ""}</span>${when}</span>` : null}
        ${!compact && it.machine_id ? html`<span class=${`inst-machine${it.machine_status !== "online" ? " offline" : ""}`} title=${tn("tooltipMachine",{value:machineName(it.machine_id,it.machine_name)})}><span class="inst-machine-name">${machineName(it.machine_id,it.machine_name)}</span>${it.machine_status !== "online" ? html`<span class="inst-machine-status">${tn(it.machine_status === "revoked" ? "machineRevoked" : "machineOffline")}</span>` : null}</span>` : null}
        ${!compact && facet === "needs" ? html`<span class="inst-sub"><span class="badge-await" title=${waiting || t("app.approxNote")}>${t("app.needsYou")}</span></span>` : null}
        ${reporting && !depth && !recent && !compact ? html`<span class="inst-manager" title=${reporting}>${reporting}</span>` : null}
        ${reporting && depth ? html`<span class="sr-only">${reporting}</span>` : null}
        ${!compact && hasUnread ? html`<span class="sr-only">${t("subTopicNav.unread")}</span>` : null}
        ${descId ? html`<span class="sr-only" id=${descId}>${desc}</span>` : null}
        ${it.backend ? html`<span class="sr-only">${tn("tooltipBackend", { value: backendLabel(it.backend) })}</span>` : null}</span>
    </a>${menuItems.length ? html`<${Menu} cls=${`inst-workspace inst-row-menu agent-menu${starred ? " is-favorite" : ""}`} fit=${true} topLayer=${true}
      ownerKey=${name} label=${t("agentRow.actions", label)} items=${menuItems}
      trigger=${styledMenus ? html`<span class="inst-menu-star" aria-hidden="true">${starred ? html`<${Icon} name="star" size=${14} />` : null}</span><span class="inst-menu-more" aria-hidden="true"><${Icon} name="more" size=${16} /></span>` : undefined} />`
      : starred ? html`<span class="inst-favorite-mark" aria-hidden="true"><${Icon} name="star" size=${14} /></span>` : null}
      ${contextAllowed() && context?.name === name ? html`<${app.sidebarChatMenu} key=${context.id} inst=${it} context=${context} favorite=${contextFavorite} topics=${contextTopics} onClose=${() => setContext(null)} />` : null}</li>`;
  };
  const activityAge = n => Math.min(ageOf(n) ?? Infinity, agentTurnAge(byName.get(n), now) ?? Infinity);
  const family = (name, g, i, count, depth = 0) => {
    const all = children.get(name);
    if (!all) return row(name, g, i, count, depth);
    const visible = all.filter(n => matches.has(n) || n === active);
    const forced = shown.active || selectedParent === name;
    const folded = !forced && topics.closed.has(name);
    // M-4927 (Art variant C): no inline toggle in the row; collapse/expand lives in the parent's ⋯ menu.
    const foldedUnread = folded && !viewOnly && all.some(n => topics.unread(byName.get(n)));
    const topicControl = visible.length ? { folded, forced, unread: foldedUnread, count: visible.length, toggle: () => topics.toggle(name) } : null;
    return [row(name, g, i, count, depth, topicControl), ...(folded ? [] :
      visible.sort(byRecentReply(activityAge)).map(n => row(n, g, i, count, depth + 1)))];
  };
  // The list scrolls; the filter under it stays in view (#999), so it sits outside the scrolling section.
  return html`<div class=${`view-roster inst-nav${compact ? " compact" : ""}${editing && canStar ? " fav-editing" : ""}`}>
    <div data-trust="navigation" class="side-section" id="instanceList" ref=${list} onScroll=${e => updateEdge(e.currentTarget)}>
    <div class="inst-head"><h2 class="side-label">${tn("instancesLabel")}</h2>
      ${canStar && items.length ? html`<${SortMenu} sort=${nav.sort} />`
        : recent ? html`<span class="chip-btn nav-sort-btn on nav-sort-static"><${Icon} name="sort" size=${12} /><span>${tn("sortRecent")}</span></span>` : null}
      ${canStar && items.length ? html`<button type="button" class="chip-btn fav-edit" aria-pressed=${editing ? "true" : "false"} onClick=${() => setEditing(!editing)}>
        ${editing ? tn("favDone") : html`<${Icon} name="star" size=${12} />${tn("favEdit")}`}</button>` : null}</div>
    ${!loaded ? html`<${Skeleton} lines=${4} />` : !items.length ? html`<p class="side-empty">${t("app.noInstances")}</p>` : null}
    ${pinned ? html`<div key=${PINNED_GROUP} class="v-group v-pinned" role="group" aria-label=${tn("pinnedLabel")}>
      <div class="v-group-head pinned-head"><span class="grow">${tn("pinnedCurrent")}</span></div>
      <ul class="inst-list">${family(pinned, PINNED_GROUP, 0, 1)}</ul></div>` : null}
    ${listed.map(({ group: g, names }) => {
      // #2179: in "recent" mode every other row is one list — open, not dragged, not saved as a group.
      if (g === RECENT_GROUP) return html`<div key=${g} class="v-group v-recent" role="group" aria-label=${tn("recentOthers")}>
        <div class="v-group-head recent-head"><${Icon} name="clock" size=${14} /><span class="grow">${tn("recentOthers")}</span><span class="count">${names.length}</span></div>
        <ul class="inst-list">${names.map((name, i) => family(name, g, i, names.length))}</ul></div>`;
      // #3008 G2: the General — always open, first, not dragged or starred into another place.
      if (g === GENERAL_GROUP) return html`<div key=${g} class="v-group v-general" role="group" aria-label=${tn("generalGroup")}>
        <div class="v-group-head general-head"><span class="grow">${tn("generalGroup")}</span></div>
        <ul class="inst-list">${names.map((name, i) => family(name, g, i, names.length))}</ul></div>`;
      // #1664: Favorites — always open, not dragged (↑ ↓ in Edit), named in the page's language.
      if (g === FAV_GROUP) return html`<div key=${g} class="v-group v-fav" role="group" aria-label=${tn("favorites")}>
        <div class="v-group-head fav-head"><${Icon} name="star" size=${14} cls="fav-mark" /><span class="grow">${tn("favorites")}</span><span class="count">${names.length}</span></div>
        <ul class="inst-list">${names.map((name, i) => family(name, g, i, names.length))}</ul></div>`;
      const omitGroupHead = guest && listed.length === 1 && g === "Other";
      const forceGroup = omitGroupHead || names.some(n => children.has(n) && (shown.active || selectedParent === n));
      const folded = nav.collapsed.has(g) && !forceGroup;
      const tree = folded ? [] : treeOf(g, names, byName, guest || viewOnly);
      return html`<div key=${g} class="v-group">
        ${omitGroupHead ? null : html`<button type="button" class="v-group-head" aria-expanded=${folded ? "false" : "true"} disabled=${forceGroup} onClick=${() => toggle(g)}
          title=${tn(folded ? "expandGroup" : "collapseGroup", { group: groupLabel(g) })} ...${dragProps({ type: "group", name: g })}>
          <${Icon} name="chevron" size=${14} cls=${folded ? "caret folded" : "caret"} /><${GroupMark} group=${g} /><span class="grow">${groupLabel(g)}</span><span class="count">${names.length}</span></button>`}
        ${folded ? null : html`<ul class="inst-list">${tree.map(({ item, depth }, i) => family(item, g, i, tree.length, depth))}</ul>`}
      </div>`;
    })}
    ${loaded && shown.active && !shown.groups.length ? html`<p class="side-empty">${tn("filterNone")}</p>` : null}
    </div>
    ${html`<div class="v-filter">
      <label class="v-filter-box"><${Icon} name="search" size=${14} /><span class="sr-only">${tn("filterPh")}</span>
        ${/* M-4827 (Art): while the count shows, the short placeholder (篩選) — the long one was cut beside it on a phone. The
          field's name stays the full sentence (the label above), and so does its tooltip: in the sidebar's normal width it was cut
          in English even without the count (M-5592). */ ""}
        <input ref=${filterRef} id="filterInput" type="text" autocomplete="off" spellcheck=${false} title=${tn("filterPh")}
          placeholder=${t(shown.active ? "navFilter.filter" : "navFilter.agents")} value=${f.q}
          onInput=${(e) => setNavFilter({ q: e.target.value })}
          onKeyDown=${(e) => { if (e.key === "Escape" && f.q) { e.preventDefault(); e.stopPropagation(); recordEdit(e.target); setNavFilter({ q: "" }); } }} />
        ${f.q ? html`<button type="button" class="icon-btn v-filter-clear" aria-label=${tn("filterClear")} title=${tn("filterClear")}
          onClick=${() => { recordEdit(filterRef.current); setNavFilter({ q: "" }); filterRef.current && filterRef.current.focus(); }}><${Icon} name="close" size=${14} /></button>` : null}
        ${/* M-4827: how many agents the filter leaves, only while it filters, at the field's right end. */
          shown.active ? html`<span class="note nav-shown" aria-live="polite">${shown.shown} / ${shown.total}<span class="nav-shown-word"> ${tn("filterShown")}</span></span>` : null}
      </label>
      ${filterGroups.length ? html`<${FilterMenu} groups=${filterGroups} flip=${flip} reset=${() => setNavFilter({ status: [], cli: [] })} />` : null}
      ${/* M-3212: 自訂 on a phone — beside the filter (app.css shows it in the phone drawer only). */ canStar && items.length ? html`<${SortMenu} sort=${nav.sort} phone=${true} />` : null}
      ${/* M-3217 (the user, beta.6, a Fleet in a Hub): + on a phone is in the filter's own row (app.css shows it in the phone
          drawer only). It was placed at a fixed height under the brand, so the Hub switch's row put it on top of the switch. */
        onNew ? html`<button type="button" class="icon-btn v-filter-new" aria-label=${t("app.newAgent")} title=${t("app.newAgent")} onClick=${onNew}><${Icon} name="plus" /></button>` : null}
    </div>`}
  </div>`;
}

/**
 * Keep a sidebar list's current item in view by scrolling that list only (alpha.2): never scrollIntoView, which would
 * also scroll every scrollable ancestor, the page included. A list the reader scrolled stays where it is otherwise.
 */
export function keepActiveInView(container) {
  const a = container && container.querySelector('[aria-current="page"]');
  if (!a) return;
  const c = container.getBoundingClientRect(), r = a.getBoundingClientRect();
  if (r.top < c.top) container.scrollTop -= c.top - r.top;
  else if (r.bottom > c.bottom) container.scrollTop += r.bottom - c.bottom;
}

/** The list fed by View's roster read (/api/profiles): the anonymous View reader's, who has no status frames. */
export function RosterNav({ route, viewOnly = false, onPick }) {
  const v = useStore(viewStore);
  return html`<${InstanceNav} route=${route || { panel: "view", instance: v.current }} items=${v.roster} loaded=${v.loaded} viewOnly=${viewOnly} onPick=${onPick} />`;
}
