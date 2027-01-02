import { countNeeds } from "./needs-read.js";
import { TopNotice } from "./top-notice.js";
import { stripText } from "./strip-text.js";
// #1408 §2/§7: the app's frame — the sidebar (a drawer on a phone), the main area with its panel, the bottom tabs on a
// phone, the connection line, toasts. Panels render their own header through <PanelHeader>, so every panel's title,
// status and ⋯ actions sit in the same place.
import { html, useEffect, useLayoutEffect, useRef, useState } from "./app-html.js";
import { Icon } from "./ui-icons.js";
import { Toasts } from "./ui-toast.js";
import { ConfirmHost, confirmDialog } from "./ui-confirm.js";
import { ColorDialogHost } from "./identity-color.js";
import { t, lang, setLang, onLang, register } from "./app-i18n.js";
import { appStore, createStore, guestBadge, guestPage, guestTrusted, useStore } from "./app-store.js";
import { navStore } from "./app-nav.js";
import { toast } from "./ui-toast.js";
import { chatPath, viewPath, settingsPath, routeKey, NEEDS_PATH, NOTICES_PATH, fleetEntryPath } from "./app-route.js";
import { SessionMenu } from "./app-session.js";
import { onPrefsChanged, savePref } from "./app-prefs.js";
import { applyPageTheme, pageNow, resolvedMode, themesStore } from "./app-themes.js";
import { ErrorState, Skeleton } from "./ui-states.js";
import { StaleTabPrompt, isStaleModuleError } from "./stale-tab.js";
import { Dialog } from "./ui-dialog.js";
import { ThemePicker, paletteName } from "./theme-picker.js";
import { InstanceNav, RosterNav, namesStore, phoneDrawerStore, setNamesPrimary, sidebarDensityStore, setSidebarDensity, compactNameStore, setCompactName } from "./instance-nav.js";
import { usageRailStore } from "./header-tools.js";
import { RightRail, sidePanelStore } from "./side-panel.js";
import { OwnerCssKeepBar } from "./owner-css.js";
import { UpdateLine } from "./app-update.js";
import { quietReload, reloadPage, showCarriedNotice } from "./page-reload.js";
import { AgentWidget, fleetBinds, sidebarWidget, sidebarWidgetStore } from "./agent-widget.js";
import { initSettingsContentWidth } from "./settings-width.js";
import { createLift, initKbMove, keepsPage, kbMoveStore, liftOf, tapsField } from "./keyboard-move.js";
import * as kbMove from "./keyboard-move.js";
const beginKbSlide = (token) => kbMove.beginKbSlide?.(token);
const endKbSlide = (token) => kbMove.endKbSlide?.(token);
import * as paneContext from "./app-ctx.js";
import {
  Outlet, SIDEBAR_W, SidebarResize as CoreSidebarResize, clampSidebarWidth, closeDialog, closeDrawer,
  handleKey, isMacLike, narrow, onPanelKey, openDrawer, retryable, searchShortcut, setSidebarWidth,
  setTitle, setTitleCount, shellStore, showDialog, sidebarWidthStore, toggleSidebar,
} from "./shell-core.js";
import * as shellCore from "./shell-core.js";
import { everyShown } from "./idle-work.js";

export {
  Outlet, SIDEBAR_W, clampSidebarWidth, closeDialog, closeDrawer,
  handleKey, isMacLike, onPanelKey, openDrawer, retryable, searchShortcut, setSidebarWidth,
  setTitle, shellStore, showDialog, sidebarWidthStore, toggleSidebar,
};

/**
 * The mounted panel's own sidebar section, in place of the instance list (View's roster: its groups, filter and order,
 * #1408 step 2). Returns the function that takes it away; take it through the panel's lease.
 */
export function setSideSection(Component) {
  const entry = { Component };
  shellStore.set({ side: entry });
  return () => { if (shellStore.get().side === entry) shellStore.set({ side: null }); };
}

// The sidebar's instance list (alpha.2, N1): one component on every page. keepActiveInView lives with it.
export { keepActiveInView } from "./instance-nav.js";

/** #1519 P7: "New agent" from anywhere (the sidebar's +, an empty chat): the app registers what opens it. */
let newInstanceOpener = null;
export function setNewInstanceOpener(fn) { newInstanceOpener = fn; }
export function requestNewInstance() { if (newInstanceOpener) newInstanceOpener(); }

/**
 * #2074: whether this page's session may make an agent — an admin's (/auth/session's tier); a guest's create is refused.
 * Asked once per page; a session that ends takes the buttons away. A display hint only: the create route decides.
 */
export const canCreateStore = createStore({ value: false });
let canCreateOf = null;                          // the AgendAuth asked (one per page)
export function useCanCreate() {
  const s = useStore(canCreateStore);
  useEffect(() => {
    const auth = typeof window !== "undefined" ? window.AgendAuth : undefined;
    if (!auth || typeof auth.canWrite !== "function" || canCreateOf === auth) return;
    canCreateOf = auth;
    canCreateStore.set({ value: false });
    Promise.resolve(auth.canWrite()).then((v) => { if (canCreateOf === auth && !auth.sessionEnded?.()) canCreateStore.set({ value: v === true }); }, () => {});
    auth.onSessionEnd?.(() => { if (canCreateOf === auth) canCreateStore.set({ value: false }); });
  }, []);
  return s.value;
}

// ── #2293: global search — an admin's. The dialog lives behind the session gate (/ui/js/search-dialog.js) and loads the
// first time it opens; the sidebar row, the header's button and the shortcuts only open it. ──
/**
 * Whether this page offers search: an admin's page. A guest's never. #2478 (the user's request): over the public link
 * too, unless the fleet keeps it off there (web.search.public_link: false — the page says data-search-link="0", the
 * server refuses it), so then no entry, no shortcut, and Ctrl+F stays the browser's.
 */
export function searchOffered(admin) {
  const body = typeof document !== "undefined" ? document.body : null;
  const offLink = !!body && body.dataset.publicLink === "1" && body.dataset.searchLink === "0";
  // #2855: a trusted guest searches too (only what it can see: the server's rule).
  return (guestPage() ? guestTrusted() : !!admin) && !offLink;
}
let searchModule = null;
let searchOpen = 0;
function SearchLoading({ onClose }) {
  return html`<${Dialog} title=${t("app.search")} onClose=${onClose} wide=${true}><${Skeleton} variant="rows" lines=${4} /></${Dialog}>`;
}
/** Open search; `preset.instance`: narrowed to that agent (Ctrl+F in its chat). */
export function openSearch(preset = {}) {
  closeDrawer();
  const mine = ++searchOpen;
  showDialog(SearchLoading, { onClose: () => { searchOpen++; closeDialog(); } });
  (searchModule ??= import("/ui/js/search-dialog.js")).then(
    (m) => { if (mine === searchOpen && shellStore.get().dialog?.Component === SearchLoading) showDialog(m.SearchDialog, { preset }); },
    () => { searchModule = null; if (mine === searchOpen && shellStore.get().dialog?.Component === SearchLoading) { closeDialog(); toast(t("app.loadFailed"), false); } });
}
/**
 * Ctrl+K (⌘K) anywhere opens search; Ctrl+F (⌘F) in an agent's chat opens it narrowed to that agent — elsewhere the
 * browser's own find stays. Not while another dialog is open (search, open already, has its input focused); a docked
 * side panel (#2585) is not one.
 */
export function handleSearchKey(e) {
  if (!searchOffered(true)) return;
  if (e.isComposing || e.altKey || e.shiftKey || !(isMacLike() ? e.metaKey : e.ctrlKey)) return;
  const key = (e.key || "").toLowerCase();
  if (key !== "k" && key !== "f") return;
  // #2585: a docked side panel is not modal — the page beside it is in use, so search is too (a result that leaves
  // the page asks first when the panel holds changes: side-panel.js).
  if (typeof document !== "undefined" && document.querySelector("dialog[open]:not(.side-panel)")) return;
  const route = navStore.get().route;
  if (key === "f" && !(route && route.panel === "chat" && route.instance)) return;
  e.preventDefault();
  openSearch(key === "f" ? { instance: route.instance } : {});
}

/** The sidebar's Search row (Ctrl+K / ⌘K). */
const searchRow = () => html`<button type="button" class="side-row side-search" onClick=${() => openSearch()} title=${t("app.searchTitle", searchShortcut())}
  aria-keyshortcuts=${isMacLike() ? "Meta+K" : "Control+K"}><${Icon} name="search" /><span class="grow">${t("app.search")}</span><kbd class="kbd-hint" aria-hidden="true">${searchShortcut()}</kbd></button>`;

// #2978 merge (stale tabs, quality rule 3): Settings' content width lives in its own module — a tab opened before an
// upgrade keeps this shell module, and a lazily loaded Settings panel that imported these names from here would fail to
// load at all. Re-exported, so the shell and its callers are unchanged.
export { SETTINGS_CONTENT_WIDTH_KEY, SETTINGS_CONTENT_WIDTHS, DEFAULT_SETTINGS_CONTENT_WIDTH, settingsContentWidthStore,
  initSettingsContentWidth, setSettingsContentWidth } from "./settings-width.js";

function SidebarResize() {
  useStore(usageRailStore);
  return html`<${CoreSidebarResize} watch=${[
    (again) => usageRailStore.subscribe(again),
    (again) => {
      let docked = !!sidePanelStore.get().panel;
      return sidePanelStore.subscribe(() => { const now = !!sidePanelStore.get().panel; if (now !== docked) { docked = now; again(); } });
    },
  ]} />`;
}

// The tab title, installed badge and navigation share the personal unread projection.
appStore.subscribe(s => setTitleCount(needsCount(s)));

// ── The parts ──

function statusLabel(i, exec, awaiting) {
  if (awaiting != null) return t("app.needsYou");
  if (i.startup_phase === "queued") return t("app.statusQueued");
  if (i.startup_phase === "starting") return t("app.statusStarting");
  if (i.status !== "running") return i.status === "crashed" ? t("app.statusCrashed") : t("app.statusStopped");
  if (exec === "working") return t("app.statusWorking");
  if (exec === "stuck") return t("app.statusStuck");
  return t("app.statusIdle");
}
export function statusClass(i, exec, awaiting) {
  if (awaiting != null) return "warn";
  if (i?.startup_phase === "starting") return "busy";
  if (i?.startup_phase === "queued") return "off";
  if (!i || i.status !== "running") return i && i.status === "crashed" ? "bad" : "off";
  return exec === "working" ? "busy" : exec === "stuck" ? "warn" : "ok";
}
export { statusLabel };

/** Sign in, and come back here afterwards (the sign-in page accepts only the app's own pages). */
export function signInHref() {
  const here = typeof location !== "undefined" ? location.pathname + location.search : "/view";
  return `/signin?next=${encodeURIComponent(here)}`;
}

// ── AgEnD Hub P1 (docs/design/hub-ui-client.md): the page's mark, set by the listener that served it ──
register("hubShell", {
  en: { brand: "AgEnD Hub", ask: "Ask", exposures: "My agents", admin: "Administration", preview: "Preview" },
  "zh-TW": { brand: "AgEnD Hub", ask: "提問", exposures: "我的 Agent", admin: "管理", preview: "預覽版" },
});
function hubMarks() {
  const tokens = String((typeof document !== "undefined" && document.body?.dataset?.hub) || "").split(/\s+/);
  return { hub: tokens.includes("hub"), member: tokens.includes("member") };
}
/**
 * The Hub workspace's sidebar — cid-hub-shell-parity (the user's approved mockup): the fleet dashboard's own, so the two
 * read as one product (style guide rule 1). The brand: "AgEnD Hub" and, when it has one, the Hub's name on a small line under it
 * (M-3190, Argon: it replaced the welcome's greeting on 對話); the rows, the conversation list and the foot come from the Hub's lazy
 * module (HubSide, HubFoot). An older Hub module without them gets its HubNav and session row, or the page links.
 */
function HubSidebar({ route }) {
  const name = String(document.body?.dataset?.hubName || "").trim();
  const tab = route && route.panel === "hub" ? route.tab : "ask";
  const row = (key, href, icon) => html`<a class=${`side-row${tab === key ? " active" : ""}`} href=${href}
    aria-current=${tab === key ? "page" : undefined} onClick=${closeDrawer}><${Icon} name=${icon} /><span class="grow">${t(`hubShell.${key}`)}</span></a>`;
  return html`<aside id="sidebar" class="sidebar" aria-label=${t("app.menu")}>
    <div class="side-head" data-trust="navigation">
      <span class="side-brand"><span class="side-brand-line"><a class="brand" href="/ui/hub" onClick=${closeDrawer}>${t("hubShell.brand")}</a><span class="tag warn hub-preview-tag">${t("hubShell.preview")}</span></span>${name ? html`<small class="side-brand-name" title=${name}>${name}</small>` : null}</span>
      <button type="button" class="icon-btn side-collapse" onClick=${toggleSidebar} aria-label=${narrow() ? t("app.closeMenu") : t("app.collapse")} title=${narrow() ? t("app.closeMenu") : t("app.collapse")} aria-controls="sidebar"><${Icon} name=${narrow() ? "close" : "sidebar"} /></button>
    </div>
    <${HubSideSlot} fallback=${html`<nav data-trust="navigation" class="side-nav" aria-label=${t("app.menu")}>${row("ask", "/ui/hub", "chat")}${row("admin", "/ui/hub/admin", "key")}</nav>`} />
    <div class="side-foot" data-trust="navigation"><${HubFootSlot} /></div>
    <${SidebarResize} />
  </aside>`;
}
/** The Hub's lazy module (panel-hub.js) for the sidebar's parts — imported where it mounts (the browser keeps one copy). */
const loadHubModule = () => import("/ui/js/panel-hub.js");
/** The rows and conversation list (HubSide); an older module's HubNav inside the nav; `fallback` until it loads, or when it has neither. */
function HubSideSlot({ fallback }) {
  const [mod, setMod] = useState(null);
  const [none, setNone] = useState(false);
  useEffect(() => { let live = true; loadHubModule().then((m) => { if (!live) return; if (m.HubSide || m.HubNav) setMod(() => m); else setNone(true); }, () => { if (live) setNone(true); }); return () => { live = false; }; }, []);
  if (mod && mod.HubSide) return html`<${mod.HubSide} onPick=${closeDrawer} />`;
  if (mod && mod.HubNav) return html`<nav data-trust="navigation" class="side-nav hub-side-nav" aria-label=${t("app.menu")}><${mod.HubNav} onPick=${closeDrawer} /></nav>`;
  return none ? fallback : null;
}
/** The foot (HubFoot: Settings and the session row); an older module's session row. */
function HubFootSlot() {
  const [mod, setMod] = useState(null);
  useEffect(() => { let live = true; loadHubModule().then((m) => { if (live && (m.HubFoot || m.HubSessionMenu)) setMod(() => m); }, () => {}); return () => { live = false; }; }, []);
  if (!mod) return null;
  return mod.HubFoot ? html`<${mod.HubFoot} />` : html`<${mod.HubSessionMenu} />`;
}
/** A member fleet's "My fleet ↔ Hub" switcher: its module loads only on a member page, and shows only once paired. */
function HubSwitcherSlot() {
  const [mod, setMod] = useState(null);
  useEffect(() => { let live = true; import("/ui/js/hub-switcher.js").then((m) => { if (live) setMod(() => m.HubSwitcher); }, () => {}); return () => { live = false; }; }, []);
  return mod ? html`<${mod} />` : null;
}

// Fleet-only lazy boundary: the Hub module graph never reaches member Settings or its private inbox.
function MemberPairingNoticesSlot() {
  const [Component, setComponent] = useState(null);
  useEffect(() => { let live = true; import("/ui/js/hub-quick-pairing.js").then(m => {
    if (live && m.MemberPairingNotices) setComponent(() => m.MemberPairingNotices);
  }, () => {}); return () => { live = false; }; }, []);
  return Component ? html`<${Component} />` : null;
}

function Sidebar({ route, onNewInstance, viewOnly }) {
  const app = useStore(appStore);
  // M-3212: 窄版 — the phone's drawer as it was before M-3211 (app.css; a desk never shows the drawer).
  const narrowDrawer = useStore(phoneDrawerStore).value === "narrow";
  const shell = useStore(shellStore);
  const canCreate = useCanCreate();
  const on = (panel) => !!route && route.panel === panel;
  // A count badge is hidden at 0; its number is also in the link's accessible name.
  const navLink = (panel, href, icon, label, count = 0, countText = "app.needsCount") => html`<a class=${`side-row${on(panel) ? " active" : ""}`} href=${href}
    aria-current=${on(panel) ? "page" : undefined} aria-label=${count ? `${label} (${t(countText, count)})` : undefined} onClick=${closeDrawer}>
    <${Icon} name=${icon} /><span class="grow">${label}</span>${count ? html`<span class="nav-count" aria-hidden="true">${count}</span>` : null}</a>`;
  // alpha.2 (M-2300): an agent's request waiting for this web-only fleet's owner counts too (only the owner's page has any).
  const needsTotal = needsCount(app);
  // View-only (an anonymous reader, #1408 §3): View and a way to sign in — nothing that needs a session is rendered.
  if (viewOnly) {
    return html`<aside id="sidebar" class="sidebar" aria-label=${t("app.menu")}>
      <div class="side-head" data-trust="navigation">
        <a class="brand" href="/view" onClick=${closeDrawer}>${t("app.brand")}</a>
        <button type="button" class="icon-btn side-collapse" onClick=${toggleSidebar} aria-label=${narrow() ? t("app.closeMenu") : t("app.collapse")} title=${narrow() ? t("app.closeMenu") : t("app.collapse")} aria-controls="sidebar"><${Icon} name="sidebar" /></button>
      </div>
      <nav data-trust="navigation" class="side-nav" aria-label=${t("app.menu")}>${navLink("view", "/view", "view", t("app.view"))}</nav>
      ${shell.side ? html`<${shell.side.Component} />` : html`<${ViewOnlyNav} route=${route} />`}
      <div class="side-foot" data-trust="navigation">
        <a class="side-row" href=${signInHref()}><${Icon} name="user" /><span>${t("app.signIn")}</span></a>
        <${PrefsPopover} />
      </div>
      <${SidebarResize} />
    </aside>`;
  }
  // #1920 phase 3: a guest's sidebar — its own agents to pick from, who it is signed in as, and its session; no fleet,
  // Needs you, View, Settings, new agent or widget (each is an admin's, and the server refuses a guest them anyway).
  if (guestPage()) {
    return html`<aside id="sidebar" class=${`sidebar fleet-side${narrowDrawer ? " drawer-narrow" : ""}`} aria-label=${t("app.menu")}>
      <div class="side-head" data-trust="navigation">
        <a class="brand" href="/ui" onClick=${closeDrawer}>${t("app.brand")}</a>
        <button type="button" class="icon-btn side-collapse" onClick=${toggleSidebar} aria-label=${narrow() ? t("app.closeMenu") : t("app.collapse")} title=${narrow() ? t("app.closeMenu") : t("app.collapse")} aria-controls="sidebar"><${Icon} name="sidebar" cls="ic-sidebar" /><${Icon} name="close" cls="ic-close" /></button>
      </div>
      ${searchOffered(false) ? html`<nav data-trust="navigation" class="side-nav" aria-label=${t("app.menu")}>${searchRow()}</nav>` : null}
      <${InstanceNav} route=${route} items=${app.instances} loaded=${app.ready !== false} exec=${app.exec} awaiting=${app.awaiting} onPick=${closeDrawer} />
      <div class="side-foot" data-trust="navigation">
        <${GuestChip} />
        <${SessionMenu} />
        <${PrefsPopover} fields=${["theme", "language"]} />
      </div>
      <${SidebarResize} />
    </aside>`;
  }
  // AgEnD Hub P1: a Hub workspace (a Hub's own listener marked the page) has the Hub's sidebar, never the fleet's.
  if (hubMarks().hub) return html`<${HubSidebar} route=${route} />`;
  // #1675: the whole fleet, from anywhere — top left, so at the top of a phone's drawer too. #2183 (the user's call): the
  // one Fleet entry ("Fleet" / "Fleet 概覽"), on the tab this device used last (the Org chart the first time); an agent's
  // View, Log and Details are its header's tabs, so the sidebar has no "Fleet" (Details) or "View" row of its own.
  const onFleet = !!route && route.panel === "fleet";
  // The cards someone answered, named this person on or handed them (docs/design/task-board.md, "Unread"; task-unread.js): a number on
  // the Fleet row, hidden at 0 and for a session that cannot write. A phone's drawer shows no counts (M-3166): the Tasks page says it there.
  const taskUnread = app.taskUnread && app.taskUnread.enabled ? app.taskUnread.total | 0 : 0;
  const overview = html`<a class=${`side-row side-overview${onFleet ? " active" : ""}`} href=${fleetEntryPath(route)}
    aria-current=${onFleet ? "page" : undefined} aria-label=${taskUnread ? `${t("app.fleetOverview")} (${taskUnread === 1 ? t("app.taskUnreadOne") : t("app.taskUnreadCount", taskUnread)})` : undefined} onClick=${closeDrawer}><${Icon} name="org" /><span class="grow">${t("app.fleetOverview")}</span>${taskUnread ? html`<span class="nav-count task-unread-count" aria-hidden="true" title=${taskUnread === 1 ? t("app.taskUnreadOne") : t("app.taskUnreadCount", taskUnread)}>${taskUnread}</span>` : null}</a>`;
  return html`<aside id="sidebar" class=${`sidebar fleet-side${narrowDrawer ? " drawer-narrow" : ""}`} aria-label=${t("app.menu")}>
    <div class="side-head" data-trust="navigation">
      <a class="brand" href="/ui" onClick=${closeDrawer}>${t("app.brand")}</a>
      <button type="button" class="icon-btn side-collapse" onClick=${toggleSidebar} aria-label=${narrow() ? t("app.closeMenu") : t("app.collapse")} title=${narrow() ? t("app.closeMenu") : t("app.collapse")} aria-controls="sidebar"><${Icon} name="sidebar" cls="ic-sidebar" /><${Icon} name="close" cls="ic-close" /></button>
    </div>
    ${/* AgEnD Hub P1: a member fleet's "My fleet ↔ Hub" (shown once paired; nothing loads when the switch is off) */ hubMarks().member ? html`<${HubSwitcherSlot} />` : null}
    <nav data-trust="navigation" class="side-nav" aria-label=${t("app.menu")}>
      ${overview}
      ${navLink("needs", NEEDS_PATH, "inbox", t("app.needsNav"), needsTotal)}
      ${/* #2910 D2: a web-only fleet (no chat connection) has Notices — what General would have said. AGEND-122: a chat fleet too, while one is unread (a confirmation from another device that nothing else could carry). */
        (app.connections === 0 || (app.notices && app.notices.unread > 0)) && app.notices && app.notices.enabled ? navLink("notices", NOTICES_PATH, "bell", t("app.noticesNav"), app.notices.unread | 0, "app.noticesCount") : null}
      ${searchOffered(canCreate) ? searchRow() : null}
      ${canCreate && onNewInstance ? html`<button type="button" class="side-row side-new" onClick=${onNewInstance}><${Icon} name="plus" /><span class="grow">${t("app.newAgent")}</span></button>` : null}
    </nav>
    ${shell.side ? html`<${shell.side.Component} />` : html`<${InstanceNav} route=${route} items=${app.instances} loaded=${app.ready !== false}
        exec=${app.exec} awaiting=${app.awaiting} onPick=${closeDrawer} onNew=${canCreate && onNewInstance ? onNewInstance : null} />`}
    <${SidebarWidget} app=${app} />
    ${/* M-4827 / M-4884: one account row — wide Settings button on the left (gear + label), then the compact status-dot account button (its menu still opens upward across the row). */ ""}
    <div class="side-foot account-row" data-trust="navigation">
      <a class=${`side-row side-settings${on("settings") ? " active" : ""}`} href=${settingsPath()}
        aria-current=${on("settings") ? "page" : undefined} onClick=${closeDrawer}><${Icon} name="settings" /><span class="grow">${t("app.settings")}</span></a>
      <${SessionMenu} status=${true} />
    </div>
    <${SidebarResize} />
  </aside>`;
}

/** #1920 phase 3: "Guest · <name> (<platform>)" — who this guest's page is signed in as; what a guest sees, in its title. */
const PLATFORM_NAMES = { discord: "Discord", telegram: "Telegram" };
function GuestChip() {
  const { name, platform } = guestBadge();
  const where = PLATFORM_NAMES[platform] || platform;
  const label = name ? (where ? t("app.guestAsOn", name, where) : t("app.guestAs", name)) : t("app.guestChip");
  // Inside .side-foot (a marked element): no trust marker of its own (#2101 review).
  return html`<p class="guest-chip" title=${t("app.guestHint")}><${Icon} name="user" size=${14} /><span class="grow">${label}</span></p>`;
}

/** #1629 r4-4: the person's own sidebar widget (their synced preference), with the fleet's counts. */
function SidebarWidget({ app }) {
  useStore(sidebarWidgetStore);
  const widget = sidebarWidget();
  return widget ? html`<div class="side-widget" data-trust="widget"><${AgentWidget} slot="sidebar" widget=${widget} binds=${fleetBinds(app.instances, app.exec, app.awaiting)} /></div>` : null;
}

/** The anonymous View reader's list: View's roster read (no status frames without a session), the same component. */
function ViewOnlyNav({ route }) {
  return html`<${RosterNav} route=${route} viewOnly=${true} onPick=${closeDrawer} />`;
}

/**
 * This browser's theme and language (#1604: Settings → This device; for the anonymous View reader, the footer's
 * popover). The same stores as ever: AgendTheme (theme.js) and setLang (app-i18n.js) — only where they are shown moved.
 */
export function DevicePrefs({ labels = false, fields = ["theme", "language", "names"] } = {}) {
  const [theme, setTheme] = useState(typeof AgendTheme !== "undefined" ? AgendTheme.get() : "system");
  const [palette, setPalette] = useState(globalThis.AgendTheme?.getPalette?.() || ""), [coloursOpen, setColoursOpen] = useState(false);
  const [l, setL] = useState(lang());
  const names = useStore(namesStore);   // #1722
  const density = useStore(sidebarDensityStore).value;
  const compactName = useStore(compactNameStore).value ?? names.primary;
  // #1665: what is in force, as it changes — another device's choice arriving while this is open is shown at once.
  useEffect(() => globalThis.AgendTheme?.onChange?.(value => { setTheme(value); setPalette(globalThis.AgendTheme.getPalette?.() || ""); }), []);
  useEffect(() => onLang(setL), []);
  const shows = (field) => fields.includes(field);
  return html`<div class=${`prefs${labels ? " labelled" : ""}`}>
    ${shows("theme") ? html`<label class="pref"><${Icon} name="sun" size=${16} /><span class=${labels ? "pref-label" : "sr-only"}>${t("app.theme")}</span>
      <select id=${labels ? "pref-theme" : undefined} value=${theme} aria-label=${t("app.theme")} onChange=${(e) => { const value = e.target.value; if (value === "other") { e.target.value = theme; setColoursOpen(true); return; } setTheme(value); if (typeof AgendTheme !== "undefined") AgendTheme.set(value); savePref("theme", value); }}>
        <option value="system">${t("app.themeSystem")}</option><option value="light">${t("app.themeLight")}</option><option value="dark">${t("app.themeDark")}</option>
        <option value="other">${palette ? t("app.themeOtherActive", paletteName(palette)) : t("app.themeOther")}</option></select></label>` : null}
    ${coloursOpen ? html`<${ThemePicker} onClose=${() => setColoursOpen(false)} />` : null}
    ${shows("language") ? html`<label class="pref"><${Icon} name="globe" size=${16} /><span class=${labels ? "pref-label" : "sr-only"}>${t("app.language")}</span>
      <select id=${labels ? "pref-lang" : undefined} value=${l} aria-label=${t("app.language")} onChange=${(e) => { setL(e.target.value); setLang(e.target.value); savePref("lang", e.target.value); }}>
        <option value="en">English</option><option value="zh-TW">中文</option></select></label>` : null}
    ${shows("names") ? html`<label class="pref"><${Icon} name="user" size=${16} /><span class=${labels ? "pref-label" : "sr-only"}>${t("app.names")}</span>
      <select id=${labels ? "pref-names" : undefined} value=${names.primary} aria-label=${t("app.names")} onChange=${(e) => setNamesPrimary(e.target.value)}>
        <option value="nickname">${t("app.namesNickname")}</option><option value="instance">${t("app.namesInstance")}</option></select></label>` : null}
    ${shows("density") ? html`<label class="pref"><${Icon} name="sidebar" size=${16} /><span class=${labels ? "pref-label" : "sr-only"}>${t("app.sidebarDensity")}</span>
      <select id=${labels ? "pref-density" : undefined} value=${density} aria-label=${t("app.sidebarDensity")} onChange=${(e) => setSidebarDensity(e.target.value)}>
        <option value="detailed">${t("app.sidebarDetailed")}</option><option value="compact">${t("app.sidebarCompact")}</option></select></label>` : null}
    ${shows("compactName") ? html`<div class="pref"><span class=${labels ? "pref-label" : "sr-only"}>${t("app.compactName")}</span>
      <div id=${labels ? "pref-compact-name" : undefined} class="pref-name-options" role="radiogroup" aria-label=${t("app.compactName")}>
        ${["nickname", "instance"].map(value => html`<label class="check"><input type="radio" name="pref-compact-name" value=${value}
          checked=${compactName === value} onChange=${() => setCompactName(value)} /><span>${t(value === "nickname" ? "app.compactNickname" : "app.compactInstance")}</span></label>`)}
      </div></div>` : null}
  </div>`;
}

/** #1604: the anonymous View reader (and a guest, who has no Settings) gets theme and language from one compact control. */
function PrefsPopover({ fields = ["theme", "language", "names"] } = {}) {
  return html`<details class="prefs-pop">
    <summary class="icon-btn" aria-label=${t("app.devicePrefs")} title=${t("app.devicePrefs")}><${Icon} name="sun" /></summary>
    <div data-trust="popover" class="pop" role="group" aria-label=${t("app.devicePrefs")}><${DevicePrefs} labels=${true} fields=${fields} /></div>
  </details>`;
}

/**
 * The header every panel shows: ☰ (phone, or a collapsed sidebar), its title and status, then its actions. `nav`
 * (#1523 N2): an instance page's view switch — beside the title on a wide screen, a row of tabs under it on a phone.
 */
// M-3115 (phone v2): inside an agent's pages a phone has no bottom tabs; the header's first button goes back to the
// agents (the drawer) — with no count since M-3166. Kept beside its caller: a retained dictionary has no such word.
// M-3245 (the user, beta.7: 「左箭頭和漢堡選單 icon 意義不明」): one rule for a phone's top-left button. ☰ opens the agents
// (the drawer) on a page with nothing above it; ← goes back one level (an agent's pages → the agents; a Settings section →
// Settings); ✕ closes the drawer. A page with a level above passes `back` ({ href, label }) to PanelHeader.
register("phoneNav", {
  en: { back: "Back to your agents" },
  "zh-TW": { back: "回到 Agent 清單" },
});
/** What Needs you counts: its items and the agents' proposals (the tab's badge, the sidebar's). */
/** M-3381: the rooms' restricted-mode suggestions count once (one group on the page), however many rooms. */
export function needsCount(app) {
  return countNeeds(app, app.needsReads);
}

/** M-5491: the title of an agent's page before its name is known here: its room, never the raw id. */
export function NameToCome() { return html`<span class="name-to-come" aria-hidden="true"></span><span class="sr-only">${t("app.loading")}</span>`; }

/** M-5491: a chat before anything of it is here: empty, with its box where it will be, as the page's first frame has it (first-paint.css). A longer wait says so. */
export function ChatToCome({ lines = 4 }) {
  return html`<div class="chat-to-come"><div class="panel-body"><${Skeleton} lines=${lines} say=${true} /></div><div class="fp-foot" aria-hidden="true"><div class="fp-box"></div></div></div>`;
}

/** `waiting`: the page isn't known yet, so nothing is offered that its real header may not have (a phone's search icon flashed there: M-5491).
 * `held`: its page's own controls are drawn but can't be pressed yet. */
export function PanelHeader({ title, sub, children, headingRef, nav, notice, pageControls, pageActions, back = null, waiting = false, held = false }) {
  const shell = useStore(shellStore);
  const { route } = useStore(navStore);
  // M-3166 (the user, round 2): no counts or badges on the Fleet side — ← goes back to the agents without a number.
  const agent = !!openInstanceOf(route) && !guestPage();
  const admin = useCanCreate();
  const canCreate = admin && !!newInstanceOpener;
  const pane = paneContext.usePane?.();
  if (!pane && shell.popout && openInstanceOf(navStore.get().route) && shell.popoutHeader) return html`<${shell.popoutHeader} title=${title} sub=${sub} headingRef=${headingRef} nav=${nav}
    notice=${notice} pageControls=${pageControls} pageActions=${pageActions} />`;
  if (pane?.Header) return html`<${pane.Header} title=${title} sub=${sub} headingRef=${headingRef} nav=${nav} notice=${notice}
    pageControls=${pageControls} pageActions=${pageActions} />`;
  return html`<header data-trust="header" class=${`panel-head${shell.collapsed ? " collapsed" : ""}`}>
    ${back && narrow() && !agent ? html`<a id="sbOpen" class="icon-btn sb-open sb-back sb-up" href=${back.href} aria-label=${back.label} title=${back.label}
      ><${Icon} name="menu" cls="ic-menu" /><${Icon} name="back" cls="ic-back" /></a>`
    : html`<button type="button" id="sbOpen" class=${`icon-btn sb-open${agent ? " sb-back" : ""}`} onClick=${() => (narrow() ? openDrawer() : toggleSidebar())}
      aria-label=${narrow() ? agent ? t("phoneNav.back") : t("app.openMenu") : t("app.expand")}
      title=${narrow() ? agent ? t("phoneNav.back") : t("app.openMenu") : t("app.expand")} aria-controls="sidebar" aria-expanded=${shell.drawer ? "true" : "false"}><${Icon} name="menu" cls="ic-menu" />${agent
        ? html`<${Icon} name="back" cls="ic-back" />` : null}</button>`}
    ${canCreate && shell.collapsed && !waiting ? html`<button type="button" class="icon-btn sb-new" onClick=${requestNewInstance} aria-label=${t("app.newAgent")} title=${t("app.newAgent")}><${Icon} name="plus" /></button>` : null}
    ${searchOffered(admin) && !waiting ? html`<button type="button" class="icon-btn sb-search" onClick=${() => openSearch()} aria-label=${t("app.search")} title=${t("app.searchTitle", searchShortcut())}><${Icon} name="search" /></button>` : null}
    <div class="panel-title"><h1 ref=${headingRef} tabindex="-1">${title}</h1>${sub ? html`<div class="panel-sub" inert=${held}>${sub}</div>` : null}</div>
    ${nav || null}
    <div class="panel-actions" inert=${held}>${children}</div>
    ${notice || null}
  </header>`;
}
PanelHeader.workspaceVersion = 1;

/**
 * #1523 N2: the instance a page is about — Chat, View, Log (#1218) or Details of it — or null. #2183: with one open, the
 * phone's Chat tab is current and goes to its chat.
 */
export function openInstanceOf(route) {
  return route && (route.panel === "chat" || route.panel === "view" || route.panel === "log" || route.panel === "details") && route.instance ? route.instance : null;
}

function BottomTabs({ route, viewOnly }) {
  // S-356: the tabs show two counts — a status frame that leaves both alone doesn't draw them again.
  const { anyAwaiting, needs } = useStore(appStore, (s) => ({ anyAwaiting: Object.keys(s.awaiting).length, needs: needsCount(s) }));
  let last = null;
  try { last = localStorage.getItem("agend_last_instance"); } catch { /* none */ }
  const open = openInstanceOf(route);
  // #2183: Chat stands for the open agent's pages (its View, Log and Details are the tabs under its header), so it goes to that agent's chat.
  const chatHref = open ? chatPath(open) : last ? chatPath(last) : "/ui";
  const tab = (href, icon, label, active, badge, badgeLabel) => html`<a class=${`tab${active ? " active" : ""}`} href=${href} aria-current=${active ? "page" : undefined}>
    <${Icon} name=${icon} size=${20} /><span>${label}</span>${badge ? html`<span class="tab-badge" aria-label=${badgeLabel || t("app.needsYou")}>${badge}</span>` : null}</a>`;
  if (viewOnly) {
    let lastView = null;
    try { lastView = localStorage.getItem("agend_last_view"); } catch { /* none */ }
    const viewHref = route && route.panel === "view" && route.instance ? viewPath(route.instance) : viewPath(lastView);
    return html`<nav data-trust="navigation" class="tabs" aria-label=${t("app.menu")}>
      ${tab(viewHref, "view", t("app.view"), route && route.panel === "view")}
      ${tab(signInHref(), "user", t("app.signIn"), false)}
    </nav>`;
  }
  // #1920: a guest has only its chats (the drawer lists them): no tabs to switch between.
  if (guestPage()) return null;
  // #2183 (the user's call): four tabs — Chat (current on /ui and on any of an agent's pages), Needs you, Fleet (on its
  // last tab), Settings.
  return html`<nav data-trust="navigation" class="tabs" aria-label=${t("app.menu")}>
    ${tab(chatHref, "chat", t("app.chat"), !!open || (!!route && route.panel === "chat"), anyAwaiting)}
    ${tab(NEEDS_PATH, "inbox", t("app.needsTab"), route && route.panel === "needs", needs, t("app.needsCount", needs))}
    ${tab(fleetEntryPath(route), "fleet", t("app.fleet"), route && route.panel === "fleet")}
    ${tab(settingsPath(), "settings", t("app.settings"), route && route.panel === "settings")}
  </nav>`;
}

/** #2015: one of the largest processes as text: "python3 18.1 GB (dev-a)". */
export function memoryHogText(p) { return processText(p, false); }
function processText(p, compact) {
  const size = p.rssBytes >= 1024 ** 3 ? `${(p.rssBytes / 1024 ** 3).toFixed(1)} GB` : `${Math.round(p.rssBytes / 1024 ** 2)} MB`;
  const owner = p.owner === "instance" && p.instance ? p.instance
    : t(p.owner === "fleet" ? "memoryNotice.hostMemory_ownerFleet" : p.owner === "tmux" ? "memoryNotice.hostMemory_ownerTmux" : "memoryNotice.hostMemory_ownerOther");
  return compact ? `${p.name} ${size} · ${owner}` : `${p.name} ${size} (${owner})`;
}

register("memoryNotice", {
  "en": {
    hostMemory_elevated: "Host memory pressure: elevated — new agents start one at a time, at least 5 s apart",
    hostMemory_critical: "Host memory pressure: critical — new agents wait for memory to recover",
    hostMemory_top: "Largest: {0}", hostMemory_ownerFleet: "the fleet", hostMemory_ownerTmux: "tmux", hostMemory_ownerOther: "not an instance",
    elevated: "High memory use (largest: {0}). Agents start one at a time.",
    critical: "Critical memory use (largest: {0}). New starts are on hold.",
    elevatedShort: "High memory · One start at a time",
    criticalShort: "Critical memory · Starts paused",
  },
  "zh-TW": {
    hostMemory_elevated: "主機記憶體壓力偏高：新的 Agent 一次啟動一個，至少間隔 5 秒",
    hostMemory_critical: "主機記憶體壓力嚴重：新的 Agent 會等記憶體恢復再啟動",
    hostMemory_top: "最大：{0}", hostMemory_ownerFleet: "Fleet 本身", hostMemory_ownerTmux: "tmux", hostMemory_ownerOther: "不屬於任何 Agent",
    elevated: "主機記憶體偏高（最大：{0}）。這段期間 Agent 會一個一個啟動。",
    critical: "主機記憶體不足（最大：{0}）。暫停啟動新的 Agent。",
    elevatedShort: "記憶體偏高，Agent 逐一啟動",
    criticalShort: "記憶體不足，暫停啟動 Agent",
  },
});

export function MemoryNotice() {
  const { hostMemory: level, hostMemoryTop: processes } = useStore(appStore);
  if (!level) return null;
  const first = processes?.[0];
  const short = t(`memoryNotice.${level}Short`);
  const largest = first && processText(first, true);
  const mark = html`<span class=${`dot ${level === "critical" ? "bad" : "warn"}`} aria-hidden="true"></span>`;
  return html`<${TopNotice} key=${level} cls=${`host-mem ${level}`} mark=${mark}
    summary=${largest ? t(`memoryNotice.${level}`, largest) : short} narrow=${short}>
    <div>${t(`memoryNotice.hostMemory_${level}`)}</div>
    ${first ? html`<div class="host-mem-top">${t("memoryNotice.hostMemory_top", processes.map(memoryHogText).join(" · "))}</div>` : null}
  </${TopNotice}>`;
}

// The Fleet's memory pressure belongs with the other page notices, never in a chat.
export function NoticeStack({ route, viewOnly, guest, hub, banner: Banner }) {
  return html`<div class="notice-stack">
    ${viewOnly || guest || hub ? null : html`<${UpdateLine} />`}
    ${!hub && !viewOnly && !guest && route?.panel === "fleet" ? html`<${MemoryNotice} />` : null}
    <${ConnectionLine} />
    <${StartupLine} />
    ${viewOnly || guest || hub || !hubMarks().member || (route?.panel === "settings" && route.section === "hub") ? null : html`<${MemberPairingNoticesSlot} />`}
    ${viewOnly || guest || hub ? null : html`<${OperationLine} route=${route} />`}
    ${viewOnly || guest || hub ? null : html`<${RestartLine} />`}
    ${viewOnly || guest || hub || !Banner ? null : html`<${Banner} />`}
  </div>`;
}

export function ConnectionLine() {
  const { connection, hydration, retryHydration } = useStore(appStore);
  // M-4381 PR2: a catch-up that failed for good leaves a page that can't be trusted: when idle it reloads by itself (its
  // notice says so after); otherwise the line below stays, with its Reload.
  useEffect(() => { if (hydration === "failed") quietReload("gap"); }, [hydration]);
  // A late catch-up that is not done: the chat may be missing what was open before it loaded (#1425 review).
  // M-2260: never a dead end — beside Try again, a reload reads everything current, whatever kept the catch-up from it.
  if (hydration === "retrying" || hydration === "failed") {
    return html`<${TopNotice} cls="conn" summary=${stripText(hydration)} actions=${html`${hydration === "failed" && retryHydration ? html` <button type="button" class="btn btn-sm" onClick=${() => retryHydration()}>${t("app.retry")}</button>` : null}
      ${hydration === "failed" ? html` <button type="button" class="btn btn-sm" onClick=${() => void reloadPage()}>${t("app.reloadPage")}</button>` : null}`}>${hydration === "failed" ? t("app.hydrateFailed") : t("app.hydrating")}</${TopNotice}>`;
  }
  if (connection === "reconnecting") return html`<${Reconnecting} />`;
  // #1603: polling is a working transport (the public link polls by design; a buffering proxy makes a page poll), not
  // a fault — messages still arrive, at most ~5 s late, and there is nothing to do: no strip. Live, none, and ended
  // (agend-auth's banner says that) draw nothing either; only reconnecting and a failed catch-up are shown.
  return null;
}

/** A connected fleet is still bringing up agents; this is distinct from the reconnect banner. */
export function StartupLine() {
  const { startup } = useStore(appStore);
  if (!startup) return null;
  return html`<div data-trust="status" class="conn fleet-starting" role="status">${t("app.fleetStarting", startup.ready, startup.total)}</div>`;
}
/** #1580: the fleet is not answering (a restart): said, with when the next try is — never a silent stale page. */
function Reconnecting() {
  const { retryAt } = useStore(appStore);
  useTick(true);
  const s = typeof retryAt === "number" ? Math.max(0, Math.ceil((retryAt - NOW()) / 1000)) : 0;
  return html`<${TopNotice} cls="conn reconnecting" summary=${stripText(s > 0 ? "reconnect" : "reconnecting", s)}>${s > 0 ? t("app.connReconnectingIn", s) : t("app.connReconnecting")}</${TopNotice}>`;
}

const NOW = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
function useTick(on, ms = 1000) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!on) return undefined;
    return everyShown(() => tick(n => n + 1), ms);
  }, [on, ms]);
}
const mmss = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };

/**
 * #1423: Settings writes an admin has to confirm, from whichever panel made them (settings-confirm.js publishes them to
 * appStore.pendingChanges). What it asks, how to confirm it, the countdown, Withdraw — in any panel: a card in the
 * corner, except in Settings itself, which shows the same cards in its column, right under the operation (`inline`),
 * so they never cover it (alpha.2 sweep).
 */
// #3511: the immutable diff stays in the Fleet's locale; this known line is display-only in the page's locale.
// Own dictionary also works when app-i18n.js was cached before the Hub connection flow shipped.
register("pendingHub", {
  en: { connect: "Connect this Fleet to Hub {0} using your organization account. Agent sharing stays separate." },
  "zh-TW": { connect: "以組織帳號將這個 Fleet 連接到 Hub {0}。分享 Agent 需另外選擇。" },
});
// Optional presentation only. Own namespace works with a retained app-i18n.js; no new import is required.
register("pendingSummary", {
  en: {
    "host_cli.install_confirm": "Install {0} on the AgEnD computer",
    "host_clock.sync": "Set the AgEnD computer's clock now: {0}",
    "host_cli.update": "Update {0} on the AgEnD computer to {1}, the release AgEnD has audited (the registry's update command, run unattended). Only this CLI changes, using AgEnD's own command.",
    "host_cli.update_latest": "Update {0} on the AgEnD computer to the LATEST release (not audited by AgEnD): the registry's update command for this CLI, run unattended; the CLI's own updater picks the release. Only this CLI changes, using AgEnD's own command.",
    "host_cli.codex_switch": "Switch this Fleet to standalone Codex {0}. New Codex sessions will use it. The npm copy stays until you remove it separately.",
    "host_cli.codex_npm_remove": "Remove the npm copy of Codex from the AgEnD computer. The Fleet will keep using standalone Codex.",
    "host_cli.native_switch": "Switch Claude Code on the AgEnD computer from its npm install to Claude's native install: run claude.ai/install.sh for {0}, the release AgEnD has audited (unattended). The npm copy stays until you remove it in a separate step.",
    "host_cli.npm_remove": "Remove the npm copy of Claude Code from the AgEnD computer (npm -g uninstall @anthropic-ai/claude-code, in that copy's own npm prefix). Only after `claude` already runs from the native install.",
    "runtime_cli.install": "Install {0} {1} on the paired Windows computer {2}: the version AgEnD pins, checked on that computer (its pinned hashes, the registry's signatures, the publisher's signature). Only this CLI is installed; nothing the page sent is run. That computer's owner's own switch still has to allow it.",
    "runtime_cli.update_latest": "If {0} is already on the paired Windows computer {1}, this updates it to the vendor's LATEST release (not audited by AgEnD): the Runtime downloads the release the vendor's own manifest names and checks its checksum and the publisher's signature on that computer before switching to it.",
    "hub.browserCertificate.replace": "Replace the Hub browser certificate. The member transport identity stays the same.",
    "hub.browserCertificate.fingerprint": "SHA-256 fingerprint: {0}",
    "hub.browserCertificate.expires": "Expires: {0}",
    "hub.browserCertificate.selfSigned": "This certificate is self-signed. Browsers will warn unless you trust it separately.",
    "hub.retention.content": "Hub question and answer content: keep {0} days",
    "hub.retention.events": "Hub event records: keep {0} days",
    "hub.auditAddresses.on": "Store full IP addresses in the Hub's audit log. Every Hub administrator can see them.",
    "hub.auditAddresses.off": "Stop storing full IP addresses in the Hub's audit log and delete the stored ones. The events stay.",
    "hub.retention.purge": "Shorter periods can permanently remove older records at the next daily cleanup.",
    "hub.run.start": "Start this fleet's Hub. People can sign in to it again and chats with shared agents resume.",
    "hub.run.stop": "Stop this fleet's Hub and pause chats with shared agents. Valid sign-ins can resume when it runs again. Nothing is deleted.",
    "hub.preview.on": "Serve HTML previews on this Hub at port {0}.",
    "hub.preview.off": "Stop serving HTML previews on this Hub.",
    "hub.membership.enable": "Enable this fleet's Hub membership. Connecting and sharing an agent are separate choices.",
    "hub.membership.disable": "Disable this fleet's Hub membership. New Hub work and answer disclosure stop; existing agent conversations remain.",
    "hub.companyJoin.confirm": "Connect this Fleet to Hub {0} using your organization account. Agent sharing stays separate.",
    "hub.companyJoin.repair": "Replace the saved identity of Hub {0} using the new organization link. This does not connect a Fleet.",
    "general_location.confirm_host": "Run General on the AgEnD computer again? The Windows process must stop first. Its conversation is kept. General resumes the conversation saved on the AgEnD computer, or starts one if there is none.",
    "general_location.confirm_windows": "Run General on {0}? Its current process must stop first. The chat stays here. The conversation on the AgEnD computer is kept; Windows uses its own conversation. Waiting input stops at the switch: resend failed input if it still matters, and check uncertain input before resending it.",
    "general_location.history": "Conversations on the AgEnD computer and on Windows stay separate. Switching does not copy or merge their history.",
    "hub.exposure.summary.share": "Share \"{0}\" with the Hub",
    "hub.exposure.summary.contactLimited": "While answering a Hub question, this agent may not contact other agents",
    "hub.exposure.summary.contactAllowed": "While answering a Hub question, this agent may contact other agents",
    "hub.exposure.summary.classicRoom": "Share the agent of the ClassicBot room \"{0}\" with the Hub. People you allow on the Hub can ask it. Their questions and its answers are not posted in the room. It may use what people said in the room when it answers them. What it learns from Hub questions may also come up in the room.",
    "hub.exposure.summary.context": "Hub questions go to this agent's own conversation, with its folder and Settings tools",
    "hub.exposure.summary.revision": "Revision: {0}",
    "hub.owner.summary.grant": "Allow {0} to ask \"{1}\" for {2}\u00a0days",
    "hub.owner.summary.grantGroupNested": "Allow the group {0} in {1} (including nested groups) to ask \"{2}\" for {3}\u00a0days",
    "hub.owner.summary.grantGroupDirect": "Allow the group {0} in {1} (direct members only) to ask \"{2}\" for {3}\u00a0days",
    "hub.owner.summary.grantGroupNestedDn": "Allow the group {0} ({1}) in {2} (including nested groups) to ask \"{3}\" for {4}\u00a0days",
    "hub.owner.summary.grantGroupDirectDn": "Allow the group {0} ({1}) in {2} (direct members only) to ask \"{3}\" for {4}\u00a0days",
    "hub.owner.summary.grantTeam": "Allow the team \"{0}\" to ask \"{1}\" for {2}\u00a0days",
    "hub.owner.summary.extend": "Extend access to \"{1}\" for {0}, so it ends {2}\u00a0days from now",
    "hub.owner.summary.grantPerson": "Allow {0} ({1}) to ask \"{2}\" for {3}\u00a0days",
    "hub.owner.summary.extendPerson": "Extend access to \"{2}\" for {0} ({1}), so it ends {3}\u00a0days from now",
    "hub.owner.summary.resume": "Resume sharing \"{0}\"",
    "hub.owner.summary.findable": "Let rooms find \"{0}\"",
    "hub.owner.summary.previous": "Add back the people who could ask \"{0}\" before sharing stopped",
    "hub.owner.summary.madeAs": "These changes are made as this Fleet's Hub owner.",
    "connectors.add": "Add AgEnD connector {0}",
    "connectors.change": "Change AgEnD connector {0}",
    "connectors.remove": "Remove AgEnD connector {0}. Its saved keys and recorded tools are deleted.",
    "connectors.command": "It runs this command on the AgEnD computer: {0}",
    "connectors.address": "Its web address: {0}",
    "connectors.env": "Environment variables that aren't secret: {0}",
    "connectors.headers": "Headers that aren't secret: {0}",
    "connectors.secrets": "Keys saved for it: {0}",
    "connectors.agents_of": "Choose which agents use AgEnD connector {0}",
    "connectors.agents": "Agents that use it: {0}",
    "connectors.agents_none": "Agents that use it: none yet",
    "connectors.default_on": "New agents get it",
    "connectors.default_off": "New agents start without it",
    "connectors.review": "Accept the changed tools of AgEnD connector {0}",
    "connectors.review_hash": "Tool list fingerprint: {0}",
    "connectors.restart": "Applies when each agent restarts.",
    "hub.pairing.summary.connect": "Connect this fleet to the Hub at {0}",
    "hub.pairing.summary.approval": "It asks the Hub's owner and administrator to approve it",
    "hub.pairing.summary.confirm": "Confirm the pairing fingerprint for {0}",
    "hub.pairing.summary.disconnect": "Remove this fleet's connection to the Hub at {0} ({1}, connection {2})",
    "hub.pairing.summary.withdraw": "Every agent shared there is withdrawn; the Hub's administrator revokes the fleet there",
    "settings_confirm.summary.default": "default", "settings_confirm.summary.absent": "absent", "settings_confirm.summary.fingerprint": "fingerprint",
    "settings_confirm.summary.text_chars": "{0} characters", "settings_confirm.summary.text_none": "not set",
    "settings_confirm.summary.in_effect": "{0} (in effect)", "settings_confirm.summary.inherit": " — {0} agent(s) inherit it: {1}", "settings_confirm.summary.more": " +{0} more",
    "settings_confirm.summary.deleted": "deleted", "settings_confirm.summary.deleted_discarding": "deleted, discarding uncommitted worktree changes", "settings_confirm.summary.add": "add", "settings_confirm.summary.remove": "remove", "settings_confirm.summary.order": "order",
    "settings_confirm.summary.removed": "field removed (inherit/omitted policy)", "settings_confirm.summary.connections": "ordered connections / primary",
    "settings_confirm.summary.connection": "connection", "settings_confirm.summary.confirmed": "confirmed operation",
    "settings_confirm.summary.role.classicAdmin": "Classic admin (C)", "settings_confirm.summary.role.fleetAdmin": "fleet admin (F)",
    "settings_confirm.summary.role.user": "user", "settings_confirm.summary.role.group": "group", "settings_confirm.summary.role.guild": "guild",
  },
  "zh-TW": {
    "host_cli.install_confirm": "在 AgEnD 電腦上安裝 {0}",
    "host_clock.sync": "立即校正 AgEnD 電腦的時鐘：{0}",
    "host_cli.update": "在 AgEnD 電腦上把 {0} 更新到 {1}（AgEnD 稽核過的版本），使用登錄表裡的更新指令（無人值守執行）。只會更新這個 CLI，使用 AgEnD 自己的指令。",
    "host_cli.update_latest": "在 AgEnD 電腦上把 {0} 更新到「最新版」（未經 AgEnD 稽核）：使用登錄表裡這個 CLI 的更新指令（無人值守執行），版本由 CLI 自己的更新器決定。只會更新這個 CLI，使用 AgEnD 自己的指令。",
    "host_cli.codex_switch": "讓這個 Fleet 改用獨立版 Codex {0}。新的 Codex 工作階段會使用它。npm 那份會保留，直到你另外移除。",
    "host_cli.codex_npm_remove": "從 AgEnD 電腦移除 npm 安裝的 Codex。Fleet 會繼續使用獨立版 Codex。",
    "host_cli.native_switch": "把 AgEnD 電腦上的 Claude Code 從 npm 安裝改成 Claude 的原生安裝：以 claude.ai/install.sh 安裝 {0}（AgEnD 稽核過的版本，無人值守執行）。npm 那份會留著，等你另外移除。",
    "host_cli.npm_remove": "從 AgEnD 電腦移除 npm 安裝的 Claude Code（在那份所在的 npm 目錄執行 npm -g uninstall @anthropic-ai/claude-code）。只有在 `claude` 已經改用原生安裝時才會執行。",
    "runtime_cli.install": "在已配對的 Windows 電腦 {2} 上安裝 {0} {1}：AgEnD 固定的版本，並在那台電腦上檢查（固定的雜湊、registry 簽章、發行者簽章）。只會安裝這個 CLI；頁面送來的內容不會被執行。仍需要那台電腦主人自己的開關允許。",
    "runtime_cli.update_latest": "如果已配對的 Windows 電腦 {1} 上已經有 {0}，這會把它更新到廠商的「最新版」（未經 AgEnD 稽核）：Runtime 會下載廠商自己的資訊清單指定的版本，並在那台電腦上檢查它的雜湊與發行者簽章，才會切換過去。",
    "hub.browserCertificate.replace": "更換 Hub 瀏覽器憑證；成員傳輸身分保持不變。",
    "hub.browserCertificate.fingerprint": "SHA-256 指紋：{0}",
    "hub.browserCertificate.expires": "到期時間：{0}",
    "hub.browserCertificate.selfSigned": "這是自簽憑證。除非另外設定信任，否則瀏覽器會顯示警告。",
    "hub.retention.content": "Hub 提問與回答內容：保留 {0} 天",
    "hub.retention.events": "Hub 事件紀錄：保留 {0} 天",
    "hub.auditAddresses.on": "在 Hub 的稽核紀錄中保存完整 IP 位址。所有 Hub 管理員都看得到。",
    "hub.auditAddresses.off": "停止在 Hub 的稽核紀錄中保存完整 IP 位址，並刪除已保存的位址。事件會留著。",
    "hub.retention.purge": "縮短保留天數後，下次每日清理可能永久刪除較早的紀錄。",
    "hub.run.start": "啟動這個 Fleet 的 Hub。大家可以再次登入，與分享的 Agent 的對話會恢復。",
    "hub.run.stop": "停止這個 Fleet 的 Hub，暫停與分享的 Agent 的對話。再次執行後，仍有效的登入狀態可以恢復。不會刪除任何資料。",
    "hub.preview.on": "在這個 Hub 的連接埠 {0} 提供 HTML 預覽。",
    "hub.preview.off": "停止在這個 Hub 提供 HTML 預覽。",
    "hub.membership.enable": "啟用這個 Fleet 的 Hub 成員功能。連接與分享 Agent 需另外選擇。",
    "hub.membership.disable": "停用這個 Fleet 的 Hub 成員功能。停止新的 Hub 工作與回答傳送；既有 Agent 對話會保留。",
    "hub.companyJoin.confirm": "以組織帳號將這個 Fleet 連接到 Hub {0}。分享 Agent 需另外選擇。",
    "hub.companyJoin.repair": "使用新的組織連結，更換 Hub {0} 已儲存的身分。這項操作不會連接 Fleet。",
    "general_location.confirm_host": "要讓 General 回到 AgEnD 電腦執行嗎？必須先停止 Windows 程序，其對話會保留。General 會繼續 AgEnD 電腦上儲存的對話。若沒有既有對話，才開啟新對話。",
    "general_location.confirm_windows": "要讓 General 在 {0} 執行嗎？必須先停止目前的程序。聊天位置不變。AgEnD 電腦上的對話會保留，Windows 使用自己的對話。切換時等待中的輸入會停止：失敗且仍需要的請再送一次。結果不明的請先確認，再決定是否重送。",
    "general_location.history": "AgEnD 電腦與 Windows 各自保留對話，切換時不會複製或合併對話紀錄。",
    "hub.exposure.summary.share": "將「{0}」分享給 Hub",
    "hub.exposure.summary.contactLimited": "回答 Hub 提問時，這個 Agent 不能聯絡其他 Agent",
    "hub.exposure.summary.contactAllowed": "回答 Hub 提問時，這個 Agent 可以聯絡其他 Agent",
    "hub.exposure.summary.classicRoom": "將 ClassicBot 房間「{0}」的 Agent 分享給 Hub。你在 Hub 允許的人可以問它。他們的提問和它的回答不會貼到房間裡。它回答時，可能用到房間裡的人說過的內容。它從 Hub 提問中得知的內容，也可能在房間裡提到。",
    "hub.exposure.summary.context": "Hub 提問會送到這個 Agent 自己的對話，使用其資料夾與設定的工具",
    "hub.exposure.summary.revision": "修訂版本：{0}",
    "hub.owner.summary.grant": "允許 {0} 向「{1}」提問，為期 {2}\u00a0天",
    "hub.owner.summary.grantGroupNested": "允許 {1} 的群組 {0}（含巢狀群組）向「{2}」提問，為期 {3}\u00a0天",
    "hub.owner.summary.grantGroupDirect": "允許 {1} 的群組 {0}（僅直接成員）向「{2}」提問，為期 {3}\u00a0天",
    "hub.owner.summary.grantGroupNestedDn": "允許 {2} 的群組 {0}（{1}）（含巢狀群組）向「{3}」提問，為期 {4}\u00a0天",
    "hub.owner.summary.grantGroupDirectDn": "允許 {2} 的群組 {0}（{1}）（僅直接成員）向「{3}」提問，為期 {4}\u00a0天",
    "hub.owner.summary.grantTeam": "允許團隊「{0}」向「{1}」提問，為期 {2}\u00a0天",
    "hub.owner.summary.extend": "延長 {0} 向「{1}」提問的權限，到 {2}\u00a0天後結束",
    "hub.owner.summary.grantPerson": "允許 {0}（{1}）向「{2}」提問，為期 {3}\u00a0天",
    "hub.owner.summary.extendPerson": "延長 {0}（{1}）向「{2}」提問的權限，到 {3}\u00a0天後結束",
    "hub.owner.summary.resume": "繼續分享「{0}」",
    "hub.owner.summary.findable": "讓房間可以找到「{0}」",
    "hub.owner.summary.previous": "把停止分享前可以向「{0}」提問的人加回來",
    "hub.owner.summary.madeAs": "這些變更會以這個 Fleet 的 Hub 擁有者身分進行。",
    "connectors.add": "新增 AgEnD 連接器 {0}",
    "connectors.change": "變更 AgEnD 連接器 {0}",
    "connectors.remove": "移除 AgEnD 連接器 {0}。它已儲存的金鑰與記錄的工具會一併刪除。",
    "connectors.command": "它會在 AgEnD 電腦上執行這個指令：{0}",
    "connectors.address": "它的網址：{0}",
    "connectors.env": "不是秘密的環境變數：{0}",
    "connectors.headers": "不是秘密的標頭：{0}",
    "connectors.secrets": "為它儲存的金鑰：{0}",
    "connectors.agents_of": "選擇使用 AgEnD 連接器 {0} 的 Agent",
    "connectors.agents": "使用的 Agent：{0}",
    "connectors.agents_none": "使用的 Agent：尚未選擇",
    "connectors.default_on": "新的 Agent 也會使用",
    "connectors.default_off": "新的 Agent 預設不使用",
    "connectors.review": "接受 AgEnD 連接器 {0} 變動後的工具",
    "connectors.review_hash": "工具清單指紋：{0}",
    "connectors.restart": "各 Agent 重新啟動後生效。",
    "hub.pairing.summary.connect": "將這個 Fleet 連接到 {0} 的 Hub",
    "hub.pairing.summary.approval": "需要 Hub 的擁有者與管理員核准",
    "hub.pairing.summary.confirm": "確認 {0} 的配對指紋",
    "hub.pairing.summary.disconnect": "移除這個 Fleet 與 {0} 的 Hub 連接（{1}，連接 {2}）",
    "hub.pairing.summary.withdraw": "撤下所有分享到該 Hub 的 Agent；由 Hub 管理員在該處撤銷這個 Fleet",
    "settings_confirm.summary.default": "預設", "settings_confirm.summary.absent": "未設定", "settings_confirm.summary.fingerprint": "指紋",
    "settings_confirm.summary.text_chars": "{0} 字", "settings_confirm.summary.text_none": "未設定",
    "settings_confirm.summary.in_effect": "{0}（實際生效）", "settings_confirm.summary.inherit": " — {0} 個 Agent 繼承此設定：{1}", "settings_confirm.summary.more": " 等另外 {0} 個",
    "settings_confirm.summary.deleted": "已刪除", "settings_confirm.summary.deleted_discarding": "已刪除，並捨棄 worktree 裡未提交的變更", "settings_confirm.summary.add": "新增", "settings_confirm.summary.remove": "移除", "settings_confirm.summary.order": "順序",
    "settings_confirm.summary.removed": "已移除欄位（繼承／未指定的政策）", "settings_confirm.summary.connections": "連接順序／主要連接",
    "settings_confirm.summary.connection": "連接", "settings_confirm.summary.confirmed": "需確認的操作",
    "settings_confirm.summary.role.classicAdmin": "Classic 管理員（C）", "settings_confirm.summary.role.fleetAdmin": "Fleet 管理員（F）",
    "settings_confirm.summary.role.user": "使用者", "settings_confirm.summary.role.group": "群組", "settings_confirm.summary.role.guild": "伺服器",
  },
});
const pendingSummaryArguments = Object.fromEntries([
  ["host_cli.install_confirm", "s"],
  ["host_clock.sync", "s"],
  ["host_cli.update", "ss"],
  ["host_cli.update_latest", "s"],
  ["host_cli.codex_switch", "s"],
  ["host_cli.codex_npm_remove", ""],
  ["host_cli.native_switch", "s"],
  ["host_cli.npm_remove", ""],
  ["runtime_cli.install", "sss"],
  ["runtime_cli.update_latest", "ss"],
  ["hub.browserCertificate.replace", ""],
  ["hub.browserCertificate.fingerprint", "s"],
  ["hub.browserCertificate.expires", "s"],
  ["hub.browserCertificate.selfSigned", ""],
  ["hub.retention.content", "n"],
  ["hub.retention.events", "n"],
  ["hub.retention.purge", ""],
  ["hub.auditAddresses.on", ""],
  ["hub.auditAddresses.off", ""],
  ["hub.run.start", ""],
  ["hub.run.stop", ""],
  ["hub.preview.on", "s"],
  ["hub.preview.off", ""],
  ["hub.membership.enable", ""],
  ["hub.membership.disable", ""],
  ["hub.companyJoin.confirm", "s"],
  ["hub.companyJoin.repair", "s"],
  ["general_location.confirm_host", ""],
  ["general_location.confirm_windows", "s"],
  ["general_location.history", ""],
  ["hub.exposure.summary.share", "s"],
  ["hub.exposure.summary.classicRoom", "s"],
  ["hub.exposure.summary.contactLimited", ""],
  ["hub.exposure.summary.contactAllowed", ""],
  ["hub.exposure.summary.context", ""],
  ["hub.exposure.summary.revision", "n"],
  ["hub.owner.summary.grant", "ssn"],
  ["hub.owner.summary.grantGroupNested", "sssn"],
  ["hub.owner.summary.grantGroupDirect", "sssn"],
  ["hub.owner.summary.grantGroupNestedDn", "ssssn"],
  ["hub.owner.summary.grantGroupDirectDn", "ssssn"],
  ["hub.owner.summary.grantTeam", "ssn"],
  ["hub.owner.summary.extend", "ssn"],
  ["hub.owner.summary.grantPerson", "sssn"],
  ["hub.owner.summary.extendPerson", "sssn"],
  ["hub.owner.summary.resume", "s"],
  ["hub.owner.summary.findable", "s"],
  ["hub.owner.summary.previous", "s"],
  ["hub.owner.summary.madeAs", ""],
  ["connectors.add", "s"],
  ["connectors.change", "s"],
  ["connectors.remove", "s"],
  ["connectors.command", "s"],
  ["connectors.address", "s"],
  ["connectors.env", "s"],
  ["connectors.headers", "s"],
  ["connectors.secrets", "s"],
  ["connectors.agents_of", "s"],
  ["connectors.agents", "s"],
  ["connectors.agents_none", ""],
  ["connectors.default_on", ""],
  ["connectors.default_off", ""],
  ["connectors.review", "s"],
  ["connectors.review_hash", "s"],
  ["connectors.restart", ""],
  ["hub.pairing.summary.connect", "s"],
  ["hub.pairing.summary.approval", ""],
  ["hub.pairing.summary.confirm", "s"],
  ["hub.pairing.summary.disconnect", "sss"],
  ["hub.pairing.summary.withdraw", ""],
  ...["default", "absent", "fingerprint", "deleted", "add", "remove", "order", "removed", "connections", "connection", "confirmed", "role.classicAdmin", "role.fleetAdmin", "role.user", "role.group", "role.guild", "text_none"].map(key => [`settings_confirm.summary.${key}`, ""]),
  ["settings_confirm.summary.text_chars", "n"],
  ["settings_confirm.summary.in_effect", "s"], ["settings_confirm.summary.inherit", "ns"], ["settings_confirm.summary.more", "n"],
]);
function legacyPendingSummaryLine(line) {
  const known = /^(?:Connect this Fleet to Hub (.+) using your (?:organization|company) account\. Agent sharing stays separate\.|以(?:組織|公司)帳號將這個 Fleet 連接到 Hub (.+)。分享 Agent 需另外選擇。)$/.exec(line);   // M-4040: the old wording too (an older server)
  return known ? t("pendingHub.connect", known[1] ?? known[2]) : line;
}
/** S-333 (Prism #4898 P3): the argument of these keys that is a group's DN — the only text the card gives DN break points. */
const PENDING_SUMMARY_DN_ARG = { "hub.owner.summary.grantGroupNestedDn": 1, "hub.owner.summary.grantGroupDirectDn": 1 };
/** `dns`, when given, collects each DN argument and marks its place in the line (\u0000index\u0000) for pendingSummaryNodes. */
function pendingSummaryLine(line, descriptor, dns) {
  if (typeof line !== "string") return line;
  if (descriptor != null) {
    if (descriptor.v !== 1 || descriptor.fallback !== line || !Array.isArray(descriptor.parts) || !descriptor.parts.length || descriptor.parts.length > 64) return legacyPendingSummaryLine(line);
    let units = 0;
    const rendered = [];
    for (const part of descriptor.parts) {
      if (typeof part === "string") { units += part.length; rendered.push(part); }
      else {
        if (!part || typeof part.key !== "string" || !Object.prototype.hasOwnProperty.call(pendingSummaryArguments, part.key) || !Array.isArray(part.args)) return legacyPendingSummaryLine(line);
        const shape = pendingSummaryArguments[part.key];
        if (part.args.length !== shape.length || !part.args.every((arg, i) => shape[i] === "s" ? typeof arg === "string" : typeof arg === "number" && Number.isFinite(arg))) return legacyPendingSummaryLine(line);
        units += part.args.reduce((sum, arg) => sum + String(arg).length, 0);
        const dnAt = dns && Object.prototype.hasOwnProperty.call(PENDING_SUMMARY_DN_ARG, part.key) ? PENDING_SUMMARY_DN_ARG[part.key] : -1;
        const args = dnAt < 0 ? part.args : part.args.map((arg, i) => i === dnAt ? `\u0000${dns.push(arg) - 1}\u0000` : arg);
        rendered.push(t(`pendingSummary.${part.key}`, ...args));
      }
      if (units > 8192) return legacyPendingSummaryLine(line);
    }
    return rendered.join("");
  }
  return legacyPendingSummaryLine(line);
}
const unescapeSummary = text => text.replace(/\\([\\`*_~[\]()<>|])/g, "$1");
/**
 * S-333 (Prism #4898 P3): a group's DN with a break opportunity (<wbr>) after each comma that ends an RDN — not one
 * escaped (`\,`, read in escape pairs so `\\,` still ends one) — so a long DN wraps there, not inside a word. The DN
 * stays its raw text (Prism #4898 r2): the card's markdown unescape would turn `\\,` into what reads as `\,`.
 */
function dnBreaks(dn) {
  const out = [];
  let from = 0;
  for (let i = 0; i < dn.length; i++) {
    if (dn[i] === "\\") { i++; continue; }
    if (dn[i] === "," && /^[A-Za-z][A-Za-z0-9-]*=/.test(dn.slice(i + 1))) { out.push(dn.slice(from, i + 1), html`<wbr />`); from = i + 1; }
  }
  out.push(dn.slice(from));
  return out;
}
/** A summary line for the card: its text, with break points only inside the DN arguments (presentation only; chat's text is unchanged). */
function pendingSummaryNodes(line, descriptor) {
  const dns = [], text = String(pendingSummaryLine(line, descriptor, dns));
  if (!dns.length) return unescapeSummary(text);
  return text.split(/\u0000(\d+)\u0000/).map((piece, i) => i % 2 === 0 ? unescapeSummary(piece) : Number(piece) < dns.length ? dnBreaks(dns[Number(piece)]) : piece);
}
/** Presentation only: the server's canonical On summary identifies this irreversible consequence. */
function pendingRequestContextEnable(p) {
  if (p.section !== "access" || !Array.isArray(p.summary) || !Array.isArray(p.summary_i18n) || p.summary.length !== p.summary_i18n.length) return false;
  const keys = p.summary_i18n.flatMap((line, index) => line?.v === 1 && line.fallback === p.summary[index] && Array.isArray(line.parts)
    ? line.parts.filter(part => part && typeof part === "object" && Array.isArray(part.args) && part.args.length === 0).map(part => part.key) : []);
  return keys.includes("requestContextControl.enableTitle") && keys.includes("requestContextControl.floorBefore");
}
// What these changes disclose is read before anybody confirms, not behind "Change details".
const SHOWN_AT_ONCE = new Set(["hub.exposure.summary.classicRoom", "hub.auditAddresses.on", "hub.auditAddresses.off"]);
export function PendingChanges({ inline = false } = {}) {
  const { pendingChanges } = useStore(appStore);
  const list = pendingChanges || [];
  useTick(list.some(p => p.state === "pending"));
  // #2168: inline (Settings' own column), a request that has just started waiting is brought into view — on a phone the
  // person applied far down the list, and the card that says where to confirm it sat above the screen. Once per request.
  const box = useRef(null), shown = useRef(new Set());
  useEffect(() => {
    if (!inline || !box.current) return;
    for (const p of list) {
      if (p.state !== "pending" || shown.current.has(p.id)) continue;
      shown.current.add(p.id);
      const card = box.current.querySelector(`[data-pending="${p.id}"]`);
      const still = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (card && typeof card.scrollIntoView === "function") card.scrollIntoView({ block: "nearest", behavior: still ? "auto" : "smooth" });
    }
  });
  if (!list.length) return null;
  return html`<div data-trust="confirmation" ref=${box} class=${`pending-stack${inline ? " inline" : ""}`} role="region" aria-label=${t("app.pendingTitle")}>${list.map(p => html`<section key=${p.id} data-pending=${p.id} class=${`pending-card ${p.state}`} role="status">
    <div class="pending-head"><${Icon} name=${p.state === "applied" ? "check" : p.state === "pending" || p.state === "applying" ? "clock" : "alert"} size=${16} />
      <strong>${t(`app.pending_${p.state}`)}</strong>
      ${p.state === "pending" ? html`<span class="pending-left">${t("app.pendingLeft", mmss(p.deadline - NOW()))}</span>` : null}
      ${p.dismiss ? html`<button type="button" class="icon-btn" aria-label=${t("app.close")} title=${t("app.close")} onClick=${p.dismiss}><${Icon} name="close" size=${14} /></button>` : null}</div>
    ${p.label ? html`<div class="pending-label">${p.label}</div>` : null}
    ${p.outcomeNote ? html`<p class="note">${p.outcomeNote()}</p>` : null}
    ${pendingRequestContextEnable(p) ? html`<p class="notice warn">${t("pendingHost.requestContextFloor")}</p>` : null}
    ${Array.isArray(p.summary) && p.summary.length ? html`<details class="pending-details" open=${Array.isArray(p.summary_i18n)&&p.summary_i18n.some(line=>line?.v===1&&Array.isArray(line.parts)&&line.parts.some(part=>part&&typeof part==="object"&&SHOWN_AT_ONCE.has(part.key)))}><summary>${t("pendingHost.details")}</summary><ul class="pending-summary">${p.summary.map((line, i) => html`<li key=${i}>${pendingSummaryNodes(line, Array.isArray(p.summary_i18n) && p.summary_i18n.length === p.summary.length ? p.summary_i18n[i] : null)}</li>`)}</ul></details>` : null}
    ${p.state === "pending" ? html`<${PendingHow} p=${p} />` : null}
    ${(p.state === "applying" || p.state === "applied") && p.confirmation && p.confirmation.kind === "web" ? html`<p class="note">${t("app.pendingWeb")}</p>` : null}
    ${p.state !== "pending" && p.state !== "applying" && p.state !== "applied" ? html`<${PendingEnded} p=${p} />` : null}
    ${p.withdraw ? html`<div class="pending-actions"><button type="button" class="btn btn-sm" onClick=${p.withdraw}>${t("app.withdraw")}</button></div>` : null}
  </section>`)}</div>`;
}

const ENDED_WHY = ["withdrawn", "rejected", "expired", "not_found", "settings_changed", "request_no_longer_current", "fleet_stopped"];
/**
 * AGEND-118: a change that did not go through says why — withdrawn, turned down, ran out, settings moved on — in the page's
 * language (the server's own sentence only for a reason this page does not know), and offers to send it again when the page
 * still has the request and sending it as it was is safe (p.retry: settings-confirm.js says which reasons; never for a
 * change that touches a secret).
 */
function PendingEnded({ p }) {
  const [failed, setFailed] = useState(""), [busy, setBusy] = useState(false);
  const o = p.outcome || {};
  const why = ENDED_WHY.includes(o.reason_code) ? t(`pendingEnded.why_${o.reason_code}`) : o.message;
  // Not sure it was sent (no answer, or one that could not be read): the same press again asks about the same request.
  const again = async () => { setBusy(true); setFailed(""); const r = await p.retry(); if (!r || !r.ok) { setFailed(r && r.uncertain ? "resendUnsure" : "resendFailed"); setBusy(false); } };
  // M-5847: what the server said when it could not apply it, without its own prefix.
  const said = o.reason_code === "apply_failed" && typeof o.detail === "string" ? o.detail.replace(/^apply_rejected(: )?/, "") : "";
  return html`${why ? html`<p class="note pending-ended">${why}</p>` : null}
    ${said ? html`<p class="note pending-reason">${t("pendingEnded.reason", said)}</p>` : null}
    ${failed ? html`<p class="note" role="alert">${t(`pendingEnded.${failed}`)}</p>` : null}
    ${p.retry ? html`<div class="pending-actions"><button type="button" class="btn btn-sm btn-primary" disabled=${busy} onClick=${again}>${t("pendingEnded.resend")}</button></div>` : null}`;
}

/** #2868: where the confirm card was posted: "Discord", or "Discord (team-b)" for a connection with an id of its own. */
function whereText(where) {
  const names = (Array.isArray(where) ? where : []).map((w) => `${PLATFORM_NAMES[w.platform] || w.platform}${w.connection && w.connection !== w.platform ? ` (${w.connection})` : ""}`);
  return names.length ? [...new Set(names)].join(" / ") : "Discord / Telegram";
}
/**
 * #2868: how a pending change is confirmed, in the order a person can act on it. First where: the General card (naming
 * the platform it was posted on), or the host's command when no General could take it. Then, when this browser could
 * confirm it itself (the server's read says so: AGEND-122's rule), "Apply now", or the admin's own authenticator code.
 * The host's command otherwise sits folded under "Advanced" (never on a page that is not the AgEnD computer's own).
 */
// alpha.6 feedback #2c (the user's decision hmsg-77256f66): a change no General could take says WHY, in plain words, and what
// would let it through — never "type this command on the host". The host's command stays folded under Advanced, a last resort.
register("pendingHost", {
  en: {
    requestContextFloor: "Once on, AgEnD can't go back to an older version.",
    no_chat: "This fleet has no chat app connected, so there is no General to send the confirm card to.",
    no_chat_do: "To confirm from Discord or Telegram instead, connect one in Settings → Chat & connections.",
    cross_platform: "This change affects chat apps on more than one platform, so no single General can confirm it.",
    cross_platform_do: "Make the change for one platform at a time.",
    no_general: "No agent is the General in a connected chat app, so there is nowhere to send the confirm card.",
    no_general_do: "Make an agent the General in Settings → Agents, then make the change again.",
    chat_disconnected: "General's chat app is not connected right now, so the confirm card could not be sent.",
    chat_disconnected_do: "Check the connection in Settings → Chat & connections, then make the change again.",
    no_topic: "General has no topic in its chat yet, so the confirm card had nowhere to go.",
    no_topic_do: "Send General a message in its chat once, then make the change again.",
    post_failed: "The confirm card could not be posted in General.",
    post_failed_do: "Check General's chat connection in Settings → Chat & connections, then make the change again.",
    unknown: "No General could take the confirm card for this change.",
    go: "Open",
    details: "Change details",
    codeLead: "Enter the 6-digit code from your authenticator app to confirm this change.",
    codeLabel: "Authenticator code", codeGo: "Confirm",
    codeWrong: "That code is not right. Use the current code in your authenticator app.",
    codePaused: "Too many wrong codes. Try again in {0} minutes.",
    codeNotHere: "This page can no longer confirm it with a code.",
    codeUnavailable: "The code could not be checked. Try again.",
    codeChanged: "This change is no longer the one shown here. Reload the page and check it again.",
    // AGEND-118: the one next step this device can take, by state; the other ways are folded under "Other ways to confirm".
    applyLead: "Press Apply now to confirm this change from this browser.", applyRefused: "This browser can't apply it here now. Use one of the other ways to confirm.",
    cantHere: "This device can't confirm this change yet.",
    setupLead: "You asked for your authenticator code to confirm changes from other devices, but your authenticator app is gone. Set it up again on the AgEnD computer (Settings → Access & security), or turn that switch off there.",
    onHost: "A change that opens a public link can't be confirmed over a link. Confirm it from a direct connection, or in the browser on the AgEnD computer.",
    hostOnly: "Only the AgEnD computer can confirm changes here: “Only the AgEnD computer can authorize” is turned on. Confirm it in the browser on that computer.",
    more: "Other ways to confirm",
    moreHost: "On the AgEnD computer, open AgEnD in its own browser and press Apply now on this card.",
  },
  "zh-TW": {
    requestContextFloor: "開啟後就不能再降回舊版 AgEnD。",
    no_chat: "這個 Fleet 沒有連接聊天平台，所以沒有 General 可以接收確認卡。",
    no_chat_do: "若要改從 Discord 或 Telegram 確認，請到「設定 → 聊天與連線」連接其中一個。",
    cross_platform: "這項變更涉及多個聊天平台，沒有單一的 General 可以確認。",
    cross_platform_do: "請一次只變更一個平台。",
    no_general: "已連接的聊天平台中沒有任何 Agent 是 General，所以確認卡無處可送。",
    no_general_do: "請到「設定 → Agent」把一個 Agent 設為 General，再重新做一次這項變更。",
    chat_disconnected: "General 的聊天平台目前沒有連線，確認卡無法送出。",
    chat_disconnected_do: "請到「設定 → 聊天與連線」檢查連線，再重新做一次這項變更。",
    no_topic: "General 在聊天平台上還沒有主題，確認卡無處可送。",
    no_topic_do: "請先在 General 的聊天中傳一則訊息，再重新做一次這項變更。",
    post_failed: "確認卡無法傳到 General。",
    post_failed_do: "請到「設定 → 聊天與連線」檢查 General 的連線，再重新做一次這項變更。",
    unknown: "這項變更沒有 General 可以接收確認卡。",
    go: "前往",
    details: "變更明細",
    codeLead: "輸入驗證器 App 的 6 位數驗證碼，就能確認這項變更。",
    codeLabel: "6 位數驗證碼（驗證器 App）", codeGo: "確認",
    codeWrong: "驗證碼不正確，請使用驗證器 App 目前顯示的 6 位數驗證碼。",
    codePaused: "錯誤次數太多，請 {0} 分鐘後再試。",
    codeNotHere: "這個頁面已無法用驗證碼確認這項變更。",
    codeUnavailable: "無法檢查驗證碼，請再試一次。",
    codeChanged: "這項變更已不是這裡顯示的內容，請重新整理頁面再確認一次。",
    applyLead: "按「立即套用」，就能在這個瀏覽器確認這項變更。", applyRefused: "這個瀏覽器現在無法直接套用，請改用其他確認方式。",
    cantHere: "你目前在這台裝置還無法直接確認這項變更。",
    setupLead: "你開啟了「從其他裝置確認變更時要我的驗證碼」，但你的驗證器 App 已經不見了。請到 AgEnD 電腦，在「設定 → 存取與安全」重新設定，或在那裡關閉這個開關。",
    onHost: "會開放公開連結的變更無法透過連結確認。請改用直接連線，或在 AgEnD 電腦的瀏覽器中確認。",
    hostOnly: "目前只有 AgEnD 電腦能確認變更（已開啟「只有 AgEnD 電腦可以授權」）。請到那台電腦的瀏覽器確認。",
    more: "其他確認方式",
    moreHost: "到 AgEnD 電腦，用它自己的瀏覽器開啟 AgEnD，在這張卡上按「立即套用」。",
  },
});
/**
 * AGEND-118: the words of a change that did not go through, registered here with the component that reads them — a page
 * that kept an earlier app-i18n.js (a tab left open across an upgrade) must not print raw keys.
 */
register("pendingEnded", {
  en: {
    why_withdrawn: "You withdrew this change, so nothing was changed.",
    why_rejected: "An admin turned it down, so nothing was changed.",
    why_expired: "It was not completed within 5 minutes. Check what the settings are now.",
    why_not_found: "AgEnD no longer has this request (it timed out or was cleared). Check what the settings are now.",
    why_settings_changed: "Settings changed after you asked for this, so it was not applied. Review them and make the change again in Settings.",
    why_request_no_longer_current: "The sign-in that asked for it ended, or the fleet changed, so it was not applied. Make the change again in Settings.",
    why_fleet_stopped: "AgEnD stopped before it could be applied. Make the change again in Settings.",
    reason: "Reason: {0}",
    resend: "Send again",
    resendFailed: "It could not be sent again. Make the change again in Settings.",
    resendUnsure: "We could not tell whether it was sent. Press Send again to find out; it will not be sent twice.",
  },
  "zh-TW": {
    why_withdrawn: "你已撤回這項變更，沒有任何設定被修改。",
    why_rejected: "管理員拒絕了這項變更，沒有任何設定被修改。",
    why_expired: "5 分鐘內沒有完成，請確認設定目前的內容。",
    why_not_found: "AgEnD 已經沒有這項請求（已逾時或已清除），請確認設定目前的內容。",
    why_settings_changed: "你送出之後設定又被修改了，所以沒有套用。請檢查設定後，到設定重新做一次這項變更。",
    why_request_no_longer_current: "送出這項變更的登入已結束，或 Fleet 有變動，所以沒有套用。請到設定重新做一次這項變更。",
    why_fleet_stopped: "AgEnD 在套用前停止了。請到設定重新做一次這項變更。",
    reason: "原因：{0}",
    resend: "重新送出",
    resendFailed: "無法重新送出，請到設定重新做一次這項變更。",
    resendUnsure: "無法確定是否已經送出。再按一次「重新送出」就能查明，不會送出兩次。",
  },
});
const PENDING_HOST_REASONS = ["no_chat", "cross_platform", "no_general", "chat_disconnected", "no_topic", "post_failed"];
const PENDING_HOST_GO = { no_chat: "chat", no_general: "agents", chat_disconnected: "chat", post_failed: "chat" };
/**
 * alpha.6 feedback #2c (the user's decision hmsg-468cc290): on a web-only fleet's own page, a local admin who is not the host
 * operator confirms a pending change with the owner's authenticator code. The server decides who may (p.confirmWithCode, from
 * the view's `totp`) and checks the code; this only asks for it and says the answer.
 */
function PendingCode({ p }) {
  const [code, setCode] = useState(""), [busy, setBusy] = useState(false), [msg, setMsg] = useState("");
  const go = async (e) => {
    e.preventDefault();
    if (busy || !/^\d{6}$/.test(code.replace(/\s+/g, ""))) return;
    setBusy(true); setMsg("");
    const r = await p.confirmWithCode(code);
    setBusy(false); setCode("");
    if (r && r.ok) return;
    const why = r && r.error;
    setMsg(why === "wrong" ? t("pendingHost.codeWrong") : why === "paused" ? t("pendingHost.codePaused", Math.max(1, Math.ceil((r.retryAfterMs || 60000) / 60000)))
      : why === "not_here" ? t("pendingHost.codeNotHere") : why === "changed" ? t("pendingHost.codeChanged") : t("pendingHost.codeUnavailable"));
  };
  return html`<form class="pending-self pending-code" onSubmit=${go}>
    <span class="note">${t("pendingHost.codeLead")}</span>
    <label class="field-row"><span class="sr-only">${t("pendingHost.codeLabel")}</span>
      <input class="pending-code-input" inputmode="numeric" autocomplete="one-time-code" maxlength="7" placeholder="000000" aria-label=${t("pendingHost.codeLabel")}
        value=${code} disabled=${busy} onInput=${(e) => setCode(e.target.value)} />
      <button type="submit" class="btn btn-sm btn-primary" disabled=${busy || !/^\d{6}$/.test(code.replace(/\s+/g, ""))}>${t("pendingHost.codeGo")}</button></label>
  </form>${msg ? html`<p class="note" role="alert">${msg}</p>` : null}`;
}
/**
 * AGEND-118: how this page can confirm the change, as ONE next step by state (the server's read decides which; nothing here
 * grants anything): the authenticator's code field when this page may use it, Apply now when the browser may confirm it,
 * set up the authenticator when that would let it, or — over a link / when nothing is open to this page — where it has to be
 * done. The ways that are not the step sit folded: "Other ways to confirm" (the reason no General got a card, and what to do
 * on the AgEnD computer) and, as before this change, "Advanced: confirm on the host" with the bare command. The card never
 * tells the person to run it (style guide rule 9), and has no Copy for it.
 */
function PendingHow({ p }) {
  const [refused, setRefused] = useState(false);
  const c = p.confirmation || {}, cmd = `agend settings confirm ${p.id}`;
  const cli = c.kind === "host_cli";
  const why = cli && PENDING_HOST_REASONS.includes(c.reason) ? c.reason : null;
  const go = why && Object.hasOwn(PENDING_HOST_GO, why) ? PENDING_HOST_GO[why] : null;
  const apply = async () => { setRefused(false); const r = await p.applyNow(); if (!r || !r.ok) setRefused(true); };
  // AGEND-122: a page that is not the AgEnD computer's own browser never shows the host command.
  const advanced = p.remote ? null : html`<details class="pending-host"><summary>${t("app.pendingAdvanced")}</summary><code>${cmd}</code></details>`;
  const goLink = go ? html` <a class="btn btn-sm" href=${settingsPath(go)}>${t("pendingHost.go")}</a>` : null;
  const whyDo = (why || cli) ? html`<p class="note pending-why">${t(`pendingHost.${why || "unknown"}`)}${why ? html` ${t(`pendingHost.${why}_do`)}${goLink}` : null}</p>` : null;
  // The change is waiting for a General's card (or it is still being sent): that card is the step.
  const mode = p.applyNow ? "apply" : p.confirmWithCode ? "code" : p.totpNotSetUp ? "setup" : p.onHost ? "link" : p.hostOnly ? "hostOnly" : "none";
  if (!cli && (mode === "none" || mode === "apply")) {
    const lead = c.kind === "posting" ? t("app.pendingPosting") : t("app.pendingChatWhere", whereText(c.where));
    return html`${!p.applyNow ? html`<p class="note">${lead}</p>` : null}
      ${p.applyNow ? html`<div class="pending-self"><span class="note">${t("app.pendingSelf")}</span>
        <button type="button" class="btn btn-sm btn-primary" onClick=${apply}>${t("app.pendingApplyNow")}</button></div>` : null}
      ${refused && !p.applyNow ? html`<p class="note" role="status">${t("app.pendingApplyRefused")}</p>` : null}
      ${advanced}`;
  }
  const next = mode === "apply" ? html`<div class="pending-self"><span class="note">${t("pendingHost.applyLead")}</span>
      <button type="button" class="btn btn-sm btn-primary" onClick=${apply}>${t("app.pendingApplyNow")}</button></div>`
    : mode === "code" ? html`<${PendingCode} p=${p} />`
    : mode === "setup" ? html`<p class="note pending-cant">${t("pendingHost.cantHere")}</p>
      <p class="note pending-code-setup">${t("pendingHost.setupLead")}</p>`
    : mode === "link" ? html`<p class="note pending-on-host">${t("pendingHost.onHost")}</p>`
    : mode === "hostOnly" ? html`<p class="note pending-host-only">${t("pendingHost.hostOnly")}</p>`
    : html`${refused ? html`<p class="note" role="status">${t("pendingHost.applyRefused")}</p>` : null}${whyDo}`;
  // What is not the step: shown folded only where there is something to say besides the command.
  const others = mode === "setup" || mode === "link";
  return html`${next}
    ${others ? html`<details class="pending-host pending-others"><summary>${t("pendingHost.more")}</summary><div class="pending-more">
      ${whyDo}
      ${mode === "setup" ? html`<p class="note">${t("pendingHost.moreHost")}</p>` : null}</div></details>` : null}
    ${advanced}`;
}

/**
 * Settings' Apply, followed from another panel: one line, and the way back to it (§5: progress shows in any panel).
 * M-4437 (the user 12-12): a finished operation's line no longer stays for good. A clean "applied" leaves by itself after a
 * few seconds; one that needs a look (failed, partly applied, a restart, an outcome not known) stays until closed with
 * its ×. Prism on #5169: the line is only hidden (that run of the operation, below) — the operation itself stays, so
 * Settings still has every edit it did not run; and a late timer for an earlier run hides nothing newer.
 */
const OP_DONE_MS = 6000;
/**
 * Prism on #5169: what is hidden is a run of an operation, not the operation — its id with the state it finished in. A
 * restart of the same operation (Settings' Restart now reuses it) is another run: its progress and its new result show.
 */
// Each time an operation goes busy again (a restart of it), a new run: counted per operation as the shell sees it.
const opRuns = new Map(), opWasBusy = new Map();
const opBusy = (op) => !!op && (op.phase === "writing" || op.phase === "posting" || op.phase === "watching" || op.restart === "busy");
function noteOpRun(op) {
  if (!op) return;
  const busy = opBusy(op);
  if (busy && !opWasBusy.get(op.id)) opRuns.set(op.id, (opRuns.get(op.id) || 0) + 1);
  opWasBusy.set(op.id, busy);
}
const opRun = (op) => (op ? [opRuns.get(op.id) || 0, op.phase, op.restart, op.lostJob ? 1 : 0, op.job ? op.job.id : "", op.job ? op.job.status : "",
  ...(op.job && op.job.targets ? op.job.targets.map((r) => r.status) : [])].join("|") : "");
const hideOpLine = (id, run) => {
  const cur = appStore.get().settingsOp;
  if (!cur || cur.id !== id || opRun(cur) !== run) return;          // a late timer of an earlier run changes nothing
  appStore.set({ opLineHidden: { ...(appStore.get().opLineHidden || {}), [id]: run } });
};
function OperationLine({ route }) {
  const { settingsOp: op, opLineHidden } = useStore(appStore);
  noteOpRun(op);
  const run = opRun(op);
  const shown = !!op && !(route && route.panel === "settings") && !(opLineHidden && opLineHidden[op.id] === run);
  const restart = !!(op && op.job && op.job.targets && op.job.targets.some(r => r.status === "restart-required"));
  // A failed job counts even when no row says so (a job-level failure).
  const failedRows = !!(op && op.job && ((op.job.targets && op.job.targets.some(r => r.status === "failed")) || op.job.status === "failed"));
  // A step's note (a token kept for the next start, a change waiting for a restart) is something to read, not to hide.
  const noted = !!(op && op.steps.some(s => s.note || (Array.isArray(s.notes) && s.notes.length)));
  // Still going: its writes, its job, or a restart it asked for (as operationActive() counts it).
  const busy = opBusy(op);
  // Done, but not known how: the job was lost, or the watch ended while it still said it was running.
  const unknown = !!op && !busy && op.phase === "done" && (op.lostJob === true || (!!op.job && op.job.status === "running"));
  const clean = !!op && !busy && !unknown && op.phase === "done" && !restart && !failedRows && !noted && !(op.leftover && op.leftover.length)
    && (!op.job || op.job.status === "done");
  const lineRef = useRef(null);
  useEffect(() => {
    if (!shown || !clean) return undefined;
    const id = op.id, thisRun = run;
    let off = null;
    const timer = setTimeout(() => {
      // Not from under a person's focus (its link or ×): it leaves once focus does.
      const el = lineRef.current, doc = el && el.ownerDocument;
      if (el && doc && el.contains(doc.activeElement)) {
        const leave = (e) => { if (!el.contains(e.relatedTarget)) { el.removeEventListener("focusout", leave); hideOpLine(id, thisRun); } };
        el.addEventListener("focusout", leave); off = () => el.removeEventListener("focusout", leave);
        return;
      }
      hideOpLine(id, thisRun);
    }, OP_DONE_MS);
    return () => { clearTimeout(timer); off?.(); };
  }, [shown, clean, op && op.id, run]);
  if (!shown) return null;
  const waiting = op.steps.some(s => s.status === "waiting");
  const done = op.steps.filter(s => s.status === "done").length;
  const text = op.phase === "writing" ? (waiting ? t("app.opWaiting") : t("app.opWriting", done, op.steps.length))
    : op.phase === "posting" || op.phase === "watching" ? t("app.opApplying")
    : op.phase === "failed" ? t("app.opFailed") : unknown ? t("settings.applyLostJob")
    : restart ? t("app.opRestart") : failedRows ? t("app.opPartial") : t("app.opDone");
  const key = op.phase === "writing" && waiting ? "op-waiting"
    : op.phase !== "done" ? null : unknown ? "op-lost" : failedRows ? "op-partial" : restart ? "op-restart" : null;
  const actions = html`<a class="btn btn-sm" href=${settingsPath()}>${t("app.openSettings")}</a>
    ${busy ? null : html`<button type="button" class="icon-btn op-close" aria-label=${t("app.close")} title=${t("app.close")}
      onClick=${() => hideOpLine(op.id, run)}><${Icon} name="close" size=${14} /></button>`}`;
  const cls = `conn op-line${busy ? "" : op.phase === "failed" || unknown || restart || failedRows ? " bad" : " ok"}`;
  if (key) return html`<${TopNotice} cls=${cls} summary=${stripText(key)} actions=${actions}>${text}
    ${failedRows && restart ? html`<span>${t("app.opPartial")}</span>` : null}</${TopNotice}>`;
  return html`<div data-trust="status" ref=${lineRef} class=${cls} role="status"><span>${text}</span> ${actions}</div>`;
}

/**
 * #2347: saved changes that wait for an AgEnD restart, as the server says (GET /api/settings/restart-pending), into
 * appStore.restartPending ({ keys, jobId } or null). A failed read keeps what was known.
 */
export async function refreshRestartPending() {
  let body;
  try {
    const r = await fetch("/api/settings/restart-pending");
    if (!r.ok) return;
    body = await r.json();
  } catch { return; }
  const keys = body && Array.isArray(body.keys) ? body.keys.filter((k) => typeof k === "string") : [];
  appStore.set({ restartPending: body && body.pending === true
    ? { keys, jobId: typeof body.job_id === "string" && body.job_id ? body.job_id : null } : null });
}

/**
 * #2347: the app-wide line for saved changes that wait for an AgEnD restart — in every panel, until AgEnD restarts.
 * Restart now asks first and is never automatic (the leader's default: a Save that restarted on its own once took 33
 * agents down at once). Asked again whenever a Save or a restart settles. Left to the Save in hand while it runs or offers
 * its own restart (Settings' card, or the line above in another panel). Over a temporary public link it says so and
 * offers nothing. S-92 (#3326 D1): Restart now whenever the page can restart — with no Settings job behind it (a hand
 * edit) too: the server makes the job (`restartRunner(null)`). The muted hint (#3363's words: chat fleets send /restart in
 * General, web-only fleets are told to restart AgEnD, no command) is for a page that cannot restart.
 */
function RestartLine() {
  const { restartPending: pending, settingsOp: op, restartRunner, connections } = useStore(appStore);
  const [later, setLater] = useState(null);
  const [busy, setBusy] = useState(false);
  const settled = !op || (!["writing", "posting", "watching"].includes(op.phase) && op.restart !== "busy");
  useEffect(() => { if (settled) refreshRestartPending(); }, [op ? `${op.id}:${op.phase}:${op.restart}` : "none"]);
  if (!pending || !settled) return null;
  if (op && op.job && op.job.targets && op.job.targets.some((r) => r.target === "fleet" && r.status === "restart-required")) return null;
  const seen = `${pending.jobId}|${pending.keys.join(",")}`;
  if (later === seen) return null;
  const canRestart = typeof restartRunner === "function";
  // connections === 0 is web-only; null is unknown — do not name General.
  const hint = !canRestart ? t(connections > 0 ? "app.restartOnHostChat" : "app.restartOnHost") : null;
  const restart = async () => {
    // S-92: on a fleet with no chat connection the restart is announced in the dashboard's Notices, not a chat channel.
    const message = t(connections === 0 ? "app.restartConfirmWebOnly" : "app.restartConfirm");
    if (!(await confirmDialog({ title: t("app.restartNow"), message, confirmLabel: t("app.restartNow"), danger: true }))) return;
    setBusy(true);
    let res;
    try { res = await restartRunner(pending.jobId); } catch { res = { ok: false }; }
    setBusy(false);
    if (res && !res.ok && !res.stale && !res.busy) {
      toast(t("app.restartRefused", (res.body && res.body.error) || t("app.failed")), false);
      // #2378 review: a refusal may mean it is done already (restarted from another tab or the host): ask again.
      refreshRestartPending();
    }
  };
  return html`<${TopNotice} cls="conn restart-line lbar" summary=${stripText(canRestart ? "restart-admin" : connections > 0 ? "restart-chat" : "restart-host", Math.max(1, pending.keys.length))} actions=${html`${canRestart ? html`<button type="button" class="btn btn-sm btn-primary" disabled=${busy} onClick=${restart}>${t("app.restartNow")}</button>` : null}
    <button type="button" class="btn btn-sm" onClick=${() => setLater(seen)}>${t("app.restartLater")}</button>`}><span>${t("app.restartWaiting", Math.max(1, pending.keys.length))}</span>
    ${pending.keys.length ? html`<span class="muted restart-keys">${pending.keys.join(", ")}</span>` : null}
    ${hint ? html`<span class="muted">${hint}</span>` : null}</${TopNotice}>`;
}

// retryable and Outlet live in shell-core.js and are re-exported above.

/**
 * M-5374: a page whose module is still on its way, as the Outlet shows it: its own title in the usual header, and the wait in words. After an
 * update Settings alone is over 200 files, which a busy host can take many seconds to serve; four pale bars with no title read as a blank page.
 */
const PANEL_TITLES = { settings: "app.settings", fleet: "app.fleet", needs: "app.needsNav", notices: "app.noticesNav", chat: "app.chat" };
function PanelLoading({ route }) {
  const { instances } = useStore(appStore, (s) => ({ instances: s.instances }));
  const name = openInstanceOf(route), it = name ? (instances || []).find((i) => i.name === name) : null;
  const waiting = !!name && !it;
  const title = waiting ? html`<${NameToCome} />` : name ? it.display_name || name : t(Object.hasOwn(PANEL_TITLES, route.panel) ? PANEL_TITLES[route.panel] : "app.loading");
  if (waiting && route.panel === "chat") return html`<div class="panel p-chat p-loading"><${PanelHeader} title=${title} waiting=${true} /><${ChatToCome} /></div>`;
  return html`<div class="panel p-loading"><${PanelHeader} title=${title} waiting=${waiting} /><div class="panel-body"><${Skeleton} lines=${4} say=${true} /></div></div>`;
}
shellCore.setPanelLoading?.(PanelLoading);   // by feature: a tab open across an update may still hold the shell-core.js from before

/**
 * #2196: the open agent's colours on the whole page (its theme's page section, or a person's choice), drawn on the
 * shell in the same render that opens it — no fetch (the themes are on the page already), no flash, colours only, so
 * no layout moves. Redrawn when the themes, the person's choices, the viewer's switch or the light/dark mode move.
 */
function usePageTheme(ref, route) {
  useStore(themesStore);
  const [, bump] = useState(0);
  useEffect(() => onPrefsChanged((changed) => { if (changed.has("theme.pageByInstance") || changed.has("fx.show")) bump((n) => n + 1); }), []);
  useEffect(() => {
    const T = globalThis.AgendTheme;
    const off = T && typeof T.onChange === "function" ? T.onChange(() => bump((n) => n + 1)) : null;
    let mq = null;
    try { mq = globalThis.matchMedia ? globalThis.matchMedia("(prefers-color-scheme: light)") : null; } catch { mq = null; }
    const onMq = () => bump((n) => n + 1);
    if (mq && typeof mq.addEventListener === "function") mq.addEventListener("change", onMq);
    return () => { if (typeof off === "function") off(); if (mq && typeof mq.removeEventListener === "function") mq.removeEventListener("change", onMq); };
  }, []);
  const mode = resolvedMode();
  const p = pageNow(mode, route);
  const key = p ? `${mode}|${JSON.stringify(p)}` : "";
  useLayoutEffect(() => { applyPageTheme(ref.current, p, mode); }, [key]);
  // #2199: the agent open now, as body[data-agent] — for a person's own custom CSS to follow (body[data-agent="x"]
  // { --bg-sidebar: … }); set and cleared in the same render as the page colours, whatever the themes switch says.
  const agent = openInstanceOf(route);
  useLayoutEffect(() => {
    const body = typeof document !== "undefined" ? document.body : null;
    if (!body || !body.dataset) return;
    if (agent) body.dataset.agent = agent; else delete body.dataset.agent;
  }, [agent]);
}

/** #2478: how far short of its tallest the view must be, with a text field focused, to be a keyboard (not a browser bar). */
export const KEYBOARD_MIN_PX = 150;
/** #2478: the on-screen keyboard is up — something is being typed into, and the view is well short of its tallest. */
export function keyboardUp(height, tallest, typing) { return !!typing && tallest - height > KEYBOARD_MIN_PX; }
const NOT_TYPED = /^(button|checkbox|radio|range|color|file|submit|reset|image|hidden)$/i;
/** #2478: an element the keyboard types into — a textarea, a text-like input, or an editable region. */
export function isTextEntry(el) {
  if (!el || !el.tagName) return false;
  const tag = String(el.tagName).toUpperCase();
  if (tag === "TEXTAREA") return !el.readOnly && !el.disabled;
  if (tag === "INPUT") return !NOT_TYPED.test(el.type || "text") && !el.readOnly && !el.disabled;
  return el.isContentEditable === true;
}

export function Shell({ panels, onNewInstance, viewOnly = false }) {
  const nav = useStore(navStore);
  const shell = useStore(shellStore);
  const root = useRef(null);
  useLayoutEffect(() => { initSettingsContentWidth(); initKbMove(); }, []);
  // M-4381 PR2: a quiet reload says why, once, as the new page shows.
  useEffect(() => { showCarriedNotice(); }, []);
  usePageTheme(root, nav.route);
  const [, relang] = useState(0);
  // A language switch re-renders everything and gives the panel a new lease (its key includes the language).
  useEffect(() => onLang(() => relang(n => n + 1)), []);
  useEffect(() => { closeDrawer(); }, [nav.seq]);
  // ── Typing on a phone: the invariants (M-3265 — each of these broke at least once; every change here keeps all of them) ──
  //  1. A keystroke moves nothing: a view reading that comes and goes with a key (the suggestion or candidate bar, a pan,
  //     one full-height reading) changes neither the shell's height or place nor kb-open (#4011, #4026 M-3206).
  //  2. A reading that holds DOWN_HOLD_MS (300 ms) — that reading itself, not the first one that differed — is followed; a
  //     change of NUDGE_PX or less is no move while typing (M-3265: 注音 nudges the view on every key while candidates show).
  //     The keyboard coming up (a keyboard shorter) and a turn (a new width) are followed at once (#4026).
  //  3. Mid-composition the box is never under the keyboard or its candidate bar: a view that got shorter is followed (#4057
  //     M-3244); the shell grows back only after compositionend, or once a keyboard's height has come back and holds
  //     (M-5877: iOS can drop a composition without its end).
  //  4. With an IME, a character is not a move: growing back by a bar's height after a composition waits IME_GROW_HOLD_MS
  //     (2 s), so the next character's bar comes first; when typing stops it goes back once (M-3265).
  //  5. With the keyboard up the shell is the view itself (no band between the box and the keyboard: M-3111), and the
  //     composer's box writes its height only when its line count changes (#4026).
  // Pinned per keystroke by tests/web-typing-steady-m3265.test.ts and tests/web-keyboard-fit-3111.test.ts, and in the real app
  // (WebKit) by smoke-phone-kb-steady, smoke-phone-ime-keyboard-m3244 and smoke-phone-typing-steady-m3265.
  // M-3357: every past keyboard case, each with the fix undone as a revert that must turn its tests red, is
  // scripts/ci/keyboard-suite.mjs (CI's keyboard-suite job; docs/dev/iphone-keyboard-suite.md) — a fix here adds its case.
  // The bottom tabs (and the line under the composer) give their room to the keyboard on a phone (#2478).
  useEffect(() => {
    const vv = typeof window !== "undefined" ? window.visualViewport : null;
    if (!vv || typeof document === "undefined") return undefined;
    // The tallest the view has been at this width: what it is with no keyboard. innerHeight is no measure on its own —
    // it shrinks with the keyboard on iOS Safari and, under interactive-widget=resizes-content, on Android — so
    // innerHeight − height stayed near 0 and the strips stayed between the composer and the keyboard.
    // Only a touch screen (a coarse pointer) has an on-screen keyboard: a narrow desk window made shorter is not one.
    // Turned with the keyboard up and the field still focused, the new width has no height without it yet: the keyboard
    // stays up until the field is left, or the view grows from its lowest by more than a keyboard (put away).
    // Once up, the keyboard stays up while the field keeps focus: an IME's candidate bar (or the predictive row) coming and
    // going moves the view by tens of px on every keystroke, and must never take the tabs out and back. Only leaving the
    // field, or the view growing from its lowest by more than a keyboard (put away), takes it down. While an IME composes
    // the keyboard's state does not change (the shell's height still follows a view that got shorter: M-3244, in fit);
    // what the view says then is applied at compositionend — or as soon as the field it composes
    // in has lost focus or left the page (a composition can end without its compositionend: #2517 review).
    let width = -1, tallest = 0, held = false, lowest = 0, upLowest = 0, composing = null, downSince = 0, downTimer = 0;
    // beta.4 (the user, iPhone): a keystroke can move the view (the predictive or candidate bar, the caret panned into view)
    // so that one reading says "no keyboard" while the field still has focus. Taken at its word, the keyboard came down and
    // went up again on every key, and the page re-aligned each time. While the field keeps focus, "down" now has to hold
    // for DOWN_HOLD_MS (judged again then); leaving the field still takes it down at once.
    const DOWN_HOLD_MS = 300;
    const coarse = () => typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
    // M-3111 (iPhone, alpha.4): with the keyboard up, and while it rises or falls, the shell is the visible view itself —
    // its height and where the browser has panned it, set on the shell itself only then (its stylesheet height otherwise:
    // no transform the rest of the time, so nothing fixed inside it moves; a browser without dvh is untouched). The page's own height
    // (100dvh) is not that view then: iOS (under this page's interactive-widget=resizes-content) sized it a toolbar short of
    // the keyboard, so the page's background showed between the composer and the keyboard, and on the way down it stayed
    // short until the keyboard had gone, then snapped. Pinch-zoomed, the view is not the screen: nothing is set then.
    // The keyboard rises and falls over a few hundred ms, and the view's resize comes when it has settled (iOS): for that
    // long after a field gains or loses focus the shell follows the view every frame — both ways — instead of jumping.
    const FOLLOW_MS = 800;
    // M-3206 (the user, iPhone, beta.5): with "down" on hold, typing still flickered. While typing, iOS reports the view a
    // little differently from key to key (the suggestion bar, a few px of pan) and the shell followed each reading — its
    // height and its place — so the box (and what is above it) moved on every key and back. Once the keyboard has settled
    // (past the follow window, the field still focused, the same width), the shell's height and place change only when a
    // new reading has held for DOWN_HOLD_MS; one that comes and goes with a keystroke moves nothing. The keyboard coming up
    // (the view a keyboard shorter) and a turn (a new width) are followed at once.
    let raf = 0, followUntil = 0, fitH = 0, fitTop = 0, fitW = -1, moveSince = 0, moveTimer = 0;
    // #4894: a touch tap's focus change, held until its click (focusChanged below). While one is held, no path (a resize,
    // a pan, a follow frame) lays the shell out for the focus the tap moved: they would read the new activeElement and
    // move the control before the click (Prism #4895). A focused text field is fitted at once regardless.
    let tapAt = 0, tapTimer = 0, tapQueue = [];
    const tapHeld = () => tapQueue.length > 0 && !isTextEntry(document.activeElement);
    // M-4054 (the user's iPhone recording, home-screen app, 注音): turned to landscape and back, the next keyboard covered the
    // composer for as long as it was up — while the header stayed put. iOS neither panned the page nor shrank the visual
    // viewport: in a home-screen app WebKit's view goes stale after a turn (WebKit bugs 218983 and 259902), and the shell,
    // which is the view's height while typing, stayed the whole screen. Safari tabs are not affected. So in a home-screen
    // app, after a turn, a text field focused for STALE_MS on a touch screen with the view still at its tallest is taken as
    // the keyboard iOS did not report: the shell is the tallest view less the keyboard this phone last showed in this
    // orientation (kept on this device), or an estimate before one was seen. The first real keyboard reading ends it.
    // Prism #4689: only where it is seen (an iOS home-screen app), only after a real turn between portrait and landscape at
    // normal zoom (not a window resized in the same orientation, not a zoom), and only for the first time a field is typed in
    // after it: leaving that field ends it, whatever came of it (WebKit 218983: one keyboard after the turn heals the view).
    // Never while a keyboard is held through the turn (its view is real) or before the new width has a tallest view.
    const STALE_MS = 700, KB_SEEN = "agend_kb_px";
    let turned = false, focusedAt = 0, staleTimer = 0, facing = "", learned = null, settledKb = null, pendingKb = null;
    const ios = () => typeof navigator !== "undefined" && (/iP(hone|ad|od)/.test(navigator.userAgent || "") || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));
    const standalone = () => (typeof navigator !== "undefined" && navigator.standalone === true)
      || (typeof matchMedia === "function" && matchMedia("(display-mode: standalone)").matches);
    const affected = () => ios() && standalone();
    const unzoomed = () => Math.abs((Number(vv.scale) || 1) - 1) < 0.01;
    // M-5152: a hidden page (the app switcher, another app) has no keyboard, whatever the focus says.
    const visible = () => typeof document === "undefined" || document.visibilityState !== "hidden";
    const orientation = () => (vv.width > tallest ? "landscape" : "portrait");
    // The keyboards this device reported, per orientation: read from storage once, kept in memory; the latest settled reading
    // of an episode is written once, when its field is left (never on the typing path, never the largest ever seen).
    const kbLearned = () => {
      if (learned) return learned;
      try { const v = JSON.parse(localStorage.getItem(KB_SEEN) || "{}"); learned = v && typeof v === "object" ? { ...v } : {}; } catch { learned = {}; }
      return learned;
    };
    // Prism #4689: a keyboard is learned only once its reading has held DOWN_HOLD_MS at normal zoom — a closing keyboard's
    // reading just before the field is left (the view half grown) is never kept.
    const noteKb = (key, px) => {
      const t = now();
      if (pendingKb && t - pendingKb.since >= DOWN_HOLD_MS) settledKb = { key: pendingKb.key, px: pendingKb.px };
      if (!pendingKb || pendingKb.key !== key || Math.abs(pendingKb.px - px) > NUDGE_PX) pendingKb = { key, px, since: t };
    };
    // A pending reading that stops being a keyboard (the view grew back, or a zoom) is retired: kept only if it had already
    // held, never left to age into a settled one after it is gone (Prism #4689, third review).
    const retireKb = () => {
      if (pendingKb && now() - pendingKb.since >= DOWN_HOLD_MS) settledKb = { key: pendingKb.key, px: pendingKb.px };
      pendingKb = null;
    };
    const keepKb = () => {
      if (pendingKb && now() - pendingKb.since >= DOWN_HOLD_MS) settledKb = { key: pendingKb.key, px: pendingKb.px };
      const last = settledKb; settledKb = null; pendingKb = null;
      if (!last || Number(kbLearned()[last.key]) === last.px) return;
      learned[last.key] = last.px;
      try { localStorage.setItem(KB_SEEN, JSON.stringify(learned)); } catch { /* storage refused: kept in memory */ }
    };
    // Still typing, for the stand-in: a field has the focus, or the focus is passing from one text field to another (its
    // focusout came, its focusin not yet) — the keyboard stays up then (Prism #4689).
    const typingOn = (typing) => typing || (focusedAt > 0 && !leaving);
    const unreported = (typing) => turned && typingOn(typing) && !held && tallest > 2 * KEYBOARD_MIN_PX && focusedAt > 0 && now() - focusedAt >= STALE_MS
      && coarse() && unzoomed() && affected() && tallest - vv.height <= KEYBOARD_MIN_PX && visible();
    /** The keyboard this phone last showed in this orientation, or an estimate before one was seen. */
    const KB_OPEN_SEEN = "agend_kb_open_px";
    const seenHere = {};                                               // M-5688: read on this page, also in a Safari tab (not kept)
    const seenOpen = {};                                               // M-6017: settled pre-IME opening height per orientation
    let openLearned = null, settledOpenKb = null, pendingOpenKb = null, composedInEpisode = false;
    const kbOpenLearned = () => {
      if (openLearned) return openLearned;
      try { const v = JSON.parse(localStorage.getItem(KB_OPEN_SEEN) || "{}"); openLearned = v && typeof v === "object" ? { ...v } : {}; } catch { openLearned = {}; }
      return openLearned;
    };
    // M-6017 (Prism S-1856 P2 #2): learn the opening keyboard height only after it settles for DOWN_HOLD_MS before any IME
    // composition in the episode — mid-rise readings (e.g. 170 of 356 px) and mid-close readings are never remembered.
    const promoteOpenKb = () => {
      if (pendingOpenKb && now() - pendingOpenKb.since >= DOWN_HOLD_MS) settledOpenKb = { key: pendingOpenKb.key, px: pendingOpenKb.px };
    };
    const noteOpenKb = (key, px) => {
      promoteOpenKb();
      if (!pendingOpenKb || pendingOpenKb.key !== key || Math.abs(pendingOpenKb.px - px) > NUDGE_PX) pendingOpenKb = { key, px, since: now() };
    };
    const retireOpenKb = () => { promoteOpenKb(); pendingOpenKb = null; };
    const keepOpenKb = () => {
      if (!composedInEpisode) promoteOpenKb();
      const last = settledOpenKb; settledOpenKb = null; pendingOpenKb = null; composedInEpisode = false;
      if (!last || !(last.px > KEYBOARD_MIN_PX)) return;
      seenOpen[last.key] = last.px;
      if (Number(kbOpenLearned()[last.key]) === last.px) return;
      if (!affected() && kbMoveStore.get().mode === "push") return;
      openLearned[last.key] = last.px;
      try { localStorage.setItem(KB_OPEN_SEEN, JSON.stringify(openLearned)); } catch { /* storage refused: kept in memory */ }
    };
    const kbGuess = () => {
      const seen = Number(seenHere[orientation()] ?? kbLearned()[orientation()]);
      return seen > KEYBOARD_MIN_PX && seen < tallest * 0.75 ? seen : Math.round(tallest * (orientation() === "landscape" ? 0.6 : 0.43));
    };
    // M-6017 (Prism S-1856 / dfea0ecd): for chat/box pre-rise guess, use only settled pre-IME opening height (never raw
    // seenHere / kbLearned, which a quick compositionend could populate with an IME-expanded height), or cap portrait fallback at 364 px.
    const kbOpenGuess = () => {
      const ori = orientation();
      const seen = Number(seenOpen[ori] ?? kbOpenLearned()[ori]);
      if (seen > KEYBOARD_MIN_PX && seen < tallest * 0.75) return seen;
      return ori === "landscape" ? Math.round(tallest * 0.6) : Math.min(364, Math.round(tallest * 0.43));
    };
    /** The view's height, or — the keyboard up but unreported (M-4054) — the tallest view less the keyboard. */
    const viewHeight = (typing) => {
      if (!unreported(typing)) return vv.height;
      return Math.max(tallest - kbGuess(), Math.round(tallest / 4));
    };
    // M-3265 (the user, iPhone, beta.9: typing flickers again): with M-3244 the shell follows an IME's candidate bar (the view
    // a bar shorter) mid-composition, and once the composition ended the bar went and the shell grew back after the 300 ms
    // hold — so with 注音 every character moved the box twice: up for its bar, down after it was chosen. After a composition,
    // the view growing back by no more than a bar waits IME_GROW_HOLD_MS from compositionend: the next character's
    // composition (its bar again) comes first and nothing moves; when typing stops, the box goes back down once.
    const IME_GROW_HOLD_MS = 2000;
    // M-3265 (the same report, the user's detail: "each new 注音 key flickers while candidates are showing"): each key changes
    // the candidate row, and the view with it, by a few px. #4026's hold counted from the first reading that differed, so once
    // that was 300 ms old every later reading was taken at once — a move per key. Now a reading must itself hold (a reading
    // more than NUDGE_PX away starts the hold again), and while typing a change of NUDGE_PX or less is no move at all.
    const NUDGE_PX = 12;
    let composedAt = -Infinity, pendH = 0, pendTop = 0;
    const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
    const frame = typeof requestAnimationFrame === "function" ? requestAnimationFrame : null;
    // M-3327 (the user's iPhone recording, beta.11): the shell no longer chases the browser's pan with translateY(offsetTop).
    // iOS animates its pan (to show the box) and takes it back once the shell is the view's height; the transform followed
    // the readings, not the pan on screen, so the header dropped to mid-screen over a black band, the box was pushed under
    // the keyboard (which panned again: a runaway), then everything snapped back. The shell stays at the top, the view's
    // height, and a pan is undone (scrollTo 0) — the box is in view without one.
    let deferredFit = false;
    const isComposingNow = () => !!composing && composing.isConnected !== false && document.activeElement === composing;
    const unpan = (top) => {
      const y = Math.max(top || 0, Math.round(Number(window.scrollY) || 0));
      if (isComposingNow()) { if (y > 0) deferredFit = true; return; }
      if (y > 0 && typeof window.scrollTo === "function") { try { window.scrollTo(0, 0); } catch { /* not scrollable */ } }
    };
    // M-3327 / M-6019 P2: the keyboard going away (the field left for something that is not a text field): iOS reports the
    // taller view once the keyboard has gone, so leaving the field sets full height at once, easing down (data-kb-closing:
    // app.css 0.18s matching iOS's ~170 ms dismiss) while holding slim chrome until visualViewport hits closed baseline + 1 frame.
    const CLOSE_MS = 200, CLOSE_SETTLE_MS = 16, CLOSE_MOVE_GRACE_MS = 34, CLOSE_MAX_MS = FOLLOW_MS, OPEN_MS = 600;
    const closeSlide = Symbol("kb-push-close"), openSlide = Symbol("kb-push-open");
    let leaving = false, closingUntil = 0, closeStart = 0, closeSettledAt = 0, openingUntil = 0, focusedChat = null, noKbField = null;
    const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    const composerChatOf = (el) => el?.closest?.(".composer-box")?.closest?.(".p-chat, .hub-chat") ?? null;
    const refitSlimTextarea = (chat) => {
      if (isComposingNow()) return;
      const ta = chat?.querySelector?.(".composer-box .composer textarea");
      if (!ta?.style || !ta.value) return;
      if ((!ta.style.height || ta.style.height === "auto") && ta.clientHeight > 0 && ta.scrollHeight <= ta.clientHeight && !ta.value.includes("\n")) return;
      if (ta.scrollHeight <= 0 && ta.clientHeight <= 0) return;
      const box = ta.closest?.(".composer-box"), prevMin = box?.style ? box.style.minHeight : "";
      const lockH = box?.offsetHeight;
      if (box?.style && lockH > 0) box.style.minHeight = `${lockH}px`;
      ta.style.height = "auto";
      const h = Math.min(ta.scrollHeight, 240);
      if (h > 0) ta.style.height = `${h}px`;
      if (box?.style) box.style.minHeight = prevMin;
    };
    const opening = (el, on) => {
      if (el?.setAttribute) { if (on) el.setAttribute("data-kb-opening", ""); else el.removeAttribute("data-kb-opening"); }
      if (on && !reducedMotion()) beginKbSlide(openSlide);
      else endKbSlide(openSlide);
    };
    const clearOpening = () => {
      openingUntil = 0;
      if (appliedOpening || root.current?.hasAttribute?.("data-kb-opening")) { opening(root.current, false); appliedOpening = false; }
    };
    const clearComposerFocus = () => {
      clearOpening();
      noKbField = null;
      if (!focusedChat) return;
      const chat = focusedChat; focusedChat = null;
      const sc = chat.querySelector?.(".scroller");
      const prevTop = sc ? sc.scrollTop : 0;
      const wasBottom = !!sc && sc.scrollHeight - prevTop - sc.clientHeight <= 2;
      chat.classList.remove("kb-composer-focus");
      refitSlimTextarea(chat);
      if (sc) {
        const maxTop = Math.max(0, sc.scrollHeight - sc.clientHeight);
        if (wasBottom) sc.scrollTop = maxTop;
        else if (sc.scrollTop < Math.min(prevTop, maxTop)) sc.scrollTop = Math.min(prevTop, maxTop);
      }
    };
    const syncComposerFocus = (target, holdOnClosing = false) => {
      const next = composerChatOf(target);
      if (next) {
        if (focusedChat && focusedChat !== next) focusedChat.classList.remove("kb-composer-focus");
        focusedChat = next;
        next.classList.add("kb-composer-focus");
        return;
      }
      if (!focusedChat) return;
      if (focusedChat.isConnected === false) { clearComposerFocus(); return; }
      if (holdOnClosing && !reducedMotion() && now() < closingUntil && !isTextEntry(target)) return;
      clearComposerFocus();
    };
    const closing = (el, on) => {
      if (el?.setAttribute) { if (on) el.setAttribute("data-kb-closing", ""); else el.removeAttribute("data-kb-closing"); }
      if (on && !reducedMotion()) beginKbSlide(closeSlide);
      else {
        if (focusedChat && !composerChatOf(document.activeElement)) clearComposerFocus();
        endKbSlide(closeSlide);
      }
    };
    const startPushOpening = (field) => {
      if (!coarse() || !unzoomed() || !field || field === noKbField || keepsPage(field) || shellStore.get().keyboard || (leaving && closeStart > 0)) return;
      if (leaving && !closeStart) leaving = false;
      const chat = composerChatOf(field), el = root.current;
      if (!chat || !el) return;
      if (appliedOpening && focusedChat === chat) { openingUntil = now() + OPEN_MS; return; }
      syncComposerFocus(field);
      const sc = chat.querySelector?.(".scroller");
      const prevTop = sc ? sc.scrollTop : 0;
      const wasBottom = sc && sc.scrollHeight > sc.clientHeight && sc.scrollHeight - prevTop - sc.clientHeight <= 2;
      openingUntil = now() + OPEN_MS;
      opening(el, true); appliedOpening = true;
      refitSlimTextarea(chat);
      if (sc) {
        const maxTop = Math.max(0, sc.scrollHeight - sc.clientHeight);
        if (wasBottom) sc.scrollTop = maxTop;
        else if (sc.scrollTop < Math.min(prevTop, maxTop)) sc.scrollTop = Math.min(prevTop, maxTop);
      }
      follow();
    };
    // M-5645: from leaving the field until the follow window ends, the drawer takes the shell's height too (app.css): iOS sizes
    // the page itself, and so anything fixed to it, short until the keyboard has gone. "tall": the shell is no short screen
    // then (app.css's max-height: 500px), whatever that page height says.
    // M-5688: "still": while a field is typed in, the page keeps its whole size (this browser's choice: keyboard-move.js); what
    // the fit works out below is then only where the keyboard is, for the lifted box.
    // `coming`: a tap on the field brings the keyboard, until then. The focus alone says nothing: a chat focuses its box as it
    // opens, and a phone shows no keyboard for that; and a tap on a box that has the focus already sends no focus event.
    let still = false, coming = 0, tapOn = null, panLast = 0, panTimer = 0; const lift = createLift({ isComposing: isComposingNow });
    let appliedEl = null, appliedH = -1, appliedLeft = null, appliedClosing = false, appliedOpening = false, appliedStill = false;
    const resetApplied = () => { appliedEl = null; appliedH = -1; appliedLeft = null; appliedClosing = false; appliedOpening = false; appliedStill = false; };
    // M-5923: on a touch tap outside the field, focusout can fire before iOS begins moving the keyboard down. Align lift.drop()
    // to the first real dismiss signal (visualViewport resize/scroll movement, or tap release/click) instead of a fixed delay.
    let dropWait = false, dropOnUp = false, dropBaseH = 0, dropBaseTop = 0, dropTimer = 0, dropped = false, tapDown = false;
    const clearDropWait = () => { if (dropTimer && typeof clearTimeout === "function") clearTimeout(dropTimer); dropTimer = 0; dropWait = false; dropOnUp = false; };
    const releaseDrop = () => { if (!dropWait) return; clearDropWait(); dropped = true; lift.drop(); };
    const armDrop = (vh, top) => {
      if (dropWait) return;
      dropWait = true; dropOnUp = tapDown; dropBaseH = vh; dropBaseTop = top;
      if (typeof setTimeout === "function") dropTimer = setTimeout(releaseDrop, TAP_MS);
    };
    const PAN_SETTLE_MS = 120;
    const clearPan = () => { if (panTimer && typeof clearTimeout === "function") clearTimeout(panTimer); panTimer = 0; panLast = 0; };
    // M-5923: in box/chat modes, calling window.scrollTo(0, 0) while iOS is mid-pan collides with UIKit's pan animation and
    // drops the header to mid-screen over a black void. Wait until the pan stops changing and the keyboard reading has landed.
    const settlePan = (top, ready) => {
      const pan = Math.max(top, Math.round(Number(window.scrollY) || 0));
      if (isComposingNow()) { clearPan(); if (pan > 0) deferredFit = true; return; }
      if (pan <= 0) { clearPan(); return; }
      if (!ready || pan !== panLast) {
        panLast = pan;
        if (panTimer && typeof clearTimeout === "function") clearTimeout(panTimer);
        if (typeof setTimeout === "function") panTimer = setTimeout(() => {
          panTimer = 0;
          if (isComposingNow()) { panLast = 0; deferredFit = true; return; }
          const cur = Math.max(Math.round(Number(vv.offsetTop) || 0), Math.round(Number(window.scrollY) || 0));
          const nowReady = !isTextEntry(document.activeElement) || tallest - Math.round(viewHeight(true)) > KEYBOARD_MIN_PX;
          if (cur > 0 && cur === panLast && nowReady) { panLast = 0; unpan(cur); check(); }
          else if (cur > 0) fit();
        }, PAN_SETTLE_MS);
        return;
      }
      if (!panTimer) { panLast = 0; unpan(pan); }
    };
    const kbLeft = (el, on) => { if (el?.setAttribute) { if (on) el.setAttribute("data-kb-left", fitH > 500 ? "tall" : ""); else el.removeAttribute("data-kb-left"); } };
    const unfit = (el) => { if (el?.style) { el.style.removeProperty("height"); el.style.removeProperty("transform"); el.style.removeProperty("--view-h"); } closing(el, false); opening(el, false); kbLeft(el, false); el?.removeAttribute?.("data-kb-still"); resetApplied(); clearPan(); clearDropWait(); dropped = false; deferredFit = false; lift.drop(true); still = false; closingUntil = 0; closeStart = 0; closeSettledAt = 0; openingUntil = 0; noKbField = null; };
    // M-5152 (the user, iPhone home-screen app: a keyboard-height blank under the composer with no keyboard, seen in the
    // app switcher; not reproducible): what the fit saw when it set a gap with no text field focused, or found one on the
    // way back — numbers and states only, never text. console.debug, and the last KB_DIAG_MAX in localStorage
    // (agend_kb_diag) for Safari's Web Inspector. At most one line per KB_DIAG_MS for the same reason.
    const KB_DIAG = "agend_kb_diag", KB_DIAG_MAX = 20, KB_DIAG_MS = 2000;
    let diagAt = -Infinity, diagWhy = "";
    const kbDiag = (why) => {
      const t = now();
      if (why === diagWhy && t - diagAt < KB_DIAG_MS) return;
      diagAt = t; diagWhy = why;
      const el = root.current, line = { at: new Date().toISOString(), why, shellH: el?.style?.height || "", fitH, tallest,
        viewH: Math.round(vv.height), viewW: Math.round(vv.width), innerH: typeof window !== "undefined" ? window.innerHeight : 0,
        keyboard: !!shellStore.get().keyboard, field: isTextEntry(document.activeElement), turned, held, leaving,
        focusedMs: focusedAt > 0 ? Math.round(t - focusedAt) : -1, follow: t < followUntil, visible: visible(), scale: Number(vv.scale) || 1 };
      try { console.debug("[agend kb]", line); } catch { /* no console */ }
      try {
        const kept = JSON.parse(localStorage.getItem(KB_DIAG) || "[]");
        const list = Array.isArray(kept) ? kept : [];
        list.push(line);
        localStorage.setItem(KB_DIAG, JSON.stringify(list.slice(-KB_DIAG_MAX)));
      } catch { /* storage refused: the console line is enough */ }
    };
    const fit = () => {
      const el = root.current;
      if (!el?.style || tapHeld()) return;
      // While typing (a text field focused on a touch screen) the shell keeps being the view, whatever the keyboard state
      // says for the moment: a reading that dips must not hand the height back to the stylesheet for one frame.
      const typingNow = coarse() && isTextEntry(document.activeElement);
      const on = coarse() && (shellStore.get().keyboard || typingNow || now() < followUntil || now() < openingUntil || now() < closingUntil) && Math.abs((Number(vv.scale) || 1) - 1) < 0.01;
      if (!on) {
        if (still) unpan(Math.max(Number(vv.offsetTop) || 0, Number(window.scrollY) || 0));   // the phone's own scroll, if it stayed
        unfit(el); fitH = 0; fitTop = 0; fitW = -1; moveSince = 0; return;
      }
      // M-3244 (the user, iPhone, Zhuyin): while an IME composes, the keyboard's state waits for compositionend (check) — the
      // shell's height does not. The keyboard coming up, or its candidate bar, mid-composition made the view shorter while the
      // shell kept the height it had (the whole screen, or the view before the bar), and the box sat under the keyboard for
      // the whole composition. Composing, the shell follows a view that got shorter; it grows back only once the IME is done.
      const composingNow = !!composing && composing.isConnected !== false && document.activeElement === composing;
      if (typingNow) still = keepsPage(document.activeElement);
      const up = typingNow ? liftOf(document.activeElement) : null;
      // M-5688 / M-6017: no reading yet, the keyboard on its way: the box goes to the base opening height (no IME overshoot).
      let seen = Math.round(viewHeight(typingNow));
      if (up && now() < coming && tallest - seen <= KEYBOARD_MIN_PX) seen = Math.max(tallest - kbOpenGuess(), Math.round(tallest / 4));
      const top = Math.max(0, Math.round(Number(vv.offsetTop) || 0)), w = Math.round(vv.width);
      const h = composingNow && fitH && w === fitW && seen > fitH ? fitH : seen;
      const settled = fitH && typingNow && w === fitW && now() >= followUntil;
      if (settled && !(deferredFit && !composingNow) && Math.abs(h - fitH) <= NUDGE_PX && Math.abs(top - fitTop) <= NUDGE_PX) { moveSince = 0; return; }   // a nudge
      // M-3327: a pan of a keyboard's height is the keyboard coming up (a tap on a box that already had the focus: no focus
      // event, so no follow window), never a key's nudge — undone at once, like the keyboard's own height.
      if (settled && (h !== fitH || top !== fitTop) && !(fitH - h > KEYBOARD_MIN_PX) && !(top - fitTop > KEYBOARD_MIN_PX)) {
        if (!moveSince || Math.abs(h - pendH) > NUDGE_PX || Math.abs(top - pendTop) > NUDGE_PX) { moveSince = now(); pendH = h; pendTop = top; }
        const held = DOWN_HOLD_MS - (now() - moveSince);
        const growWait = h > fitH && h - fitH <= KEYBOARD_MIN_PX ? composedAt + IME_GROW_HOLD_MS - now() : 0;
        if (held > 0 || growWait > 0) {                                // not held yet: the shell stays as it is
          // Held, but a grow after a composition still waits: the place (a pan) is followed now, the height later.
          if (held <= 0 && Math.abs(top - fitTop) > NUDGE_PX) { fitTop = top; unpan(top); }
          const left = held > 0 ? held : growWait;
          if (!moveTimer && typeof setTimeout === "function") moveTimer = setTimeout(() => { moveTimer = 0; fit(); }, left + 20);
          return;
        }
      }
      moveSince = 0;
      if (!composingNow) deferredFit = false;
      // A reading that says "down" while the field keeps focus is on hold (below): until it holds, the shell keeps the height
      // it had, so the box does not drop under a keyboard that is still there.
      const pending = downSince && now() - downSince < DOWN_HOLD_MS && fitH;
      // Leaving the field: the full height at once (not the view, which is still the keyboard's for a while).
      // Leaving the field: the full height whatever the view says. Eased only while the view still says keyboard (iOS's
      // reading comes once it has gone: then the keyboard is still on screen, sliding away over the shell); a view already
      // grown (its reading came first) means the keyboard has gone — at once.
      const left = leaving && !typingNow && !composingNow;
      const gone = left && tallest > h;
      // M-6017: push-mode close holds slim chrome until BOTH the 320 ms height ease AND the visual viewport have settled back
      // to full height (+100 ms settle tail for iOS's trailing keyboard frames), capped at CLOSE_MAX_MS so it can never wedge.
      if (gone && !still && !closeStart && tallest - fitH > KEYBOARD_MIN_PX) {
        closeStart = now(); closeSettledAt = 0; closingUntil = closeStart + CLOSE_MS;
      }
      if (closeStart > 0) {
        if (still || reducedMotion()) { closeStart = 0; closeSettledAt = 0; closingUntil = 0; }
        else if (!left) { closeStart = 0; closeSettledAt = 0; }
        else if (tallest - h <= NUDGE_PX) {
          if (!closeSettledAt) closeSettledAt = now();
          closingUntil = Math.min(closeStart + CLOSE_MAX_MS, Math.max(closeStart + CLOSE_MS, closeSettledAt + CLOSE_SETTLE_MS));
        } else {
          closeSettledAt = 0;
          closingUntil = Math.max(closingUntil, Math.min(closeStart + CLOSE_MAX_MS, now() + CLOSE_MOVE_GRACE_MS));
        }
        if (now() >= closingUntil) { closeStart = 0; closeSettledAt = 0; closingUntil = 0; }
        else if (followUntil < closingUntil + 20) followUntil = closingUntil + 20;
      }
      fitH = gone ? tallest : left ? h : pending ? fitH : h;
      fitTop = top; fitW = w;
      // M-5923 PR 2: memoize shell DOM/style writes so the 800 ms follow() rAF loop never dirties style on unchanged frames.
      const sameEl = appliedEl === el;
      const wantClosing = now() < closingUntil;
      if (!sameEl || appliedClosing !== wantClosing) { closing(el, wantClosing); appliedClosing = wantClosing; }
      const kbReady = shellStore.get().keyboard && (!el.classList || el.classList.contains("kb-open"));
      const wantOpening = !still && !left && !kbReady && !!focusedChat && now() < openingUntil;
      if (!wantOpening && openingUntil > 0) {
        const revert = !shellStore.get().keyboard && !left && focusedChat;
        const sc = revert ? focusedChat.querySelector?.(".scroller") : null;
        const prevTop = sc ? sc.scrollTop : 0;
        const wasBottom = !!sc && sc.scrollHeight - prevTop - sc.clientHeight <= 2;
        openingUntil = 0;
        if (revert && isTextEntry(document.activeElement)) noKbField = document.activeElement;
        if (!sameEl || appliedOpening) { opening(el, false); appliedOpening = false; }
        if (revert) {
          refitSlimTextarea(focusedChat);
          if (sc) {
            const maxTop = Math.max(0, sc.scrollHeight - sc.clientHeight);
            if (wasBottom) sc.scrollTop = maxTop;
            else if (sc.scrollTop < Math.min(prevTop, maxTop)) sc.scrollTop = Math.min(prevTop, maxTop);
          }
        }
      } else if (!sameEl || appliedOpening !== wantOpening) { opening(el, wantOpening); appliedOpening = wantOpening; }
      if (wantOpening && shellStore.get().keyboard && !kbReady) {
        Promise.resolve().then(() => Promise.resolve().then(() => {
          if (appliedOpening && root.current?.classList?.contains?.("kb-open")) fit();
        }));
      }
      // M-5688: the page may be short all the same (iOS), so what data-kb-left says for the sidebar holds there too.
      const wantLeft = still ? (tallest > 500 ? "tall" : "") : left ? (fitH > 500 ? "tall" : "") : null;
      if (!sameEl || appliedLeft !== wantLeft) {
        if (still) el.setAttribute?.("data-kb-left", wantLeft);
        else kbLeft(el, left);
        appliedLeft = wantLeft;
      }
      // M-5152: a keyboard's gap with no text field focused should never be: noted (numbers only) for a later diagnosis.
      if (!typingNow && !composingNow && tallest - fitH > KEYBOARD_MIN_PX) kbDiag("gap-without-field");
      const shellH = still ? tallest : fitH;
      if (!sameEl || appliedH !== shellH) {
        el.style.setProperty("height", `${shellH}px`);
        el.style.setProperty("--view-h", `${shellH}px`);   // M-4055: the composer's box keeps to this view (app.css)
        appliedH = shellH;
      }
      if (!sameEl || el.style.transform) el.style.removeProperty("transform");
      const covered = typingNow && tallest - fitH > KEYBOARD_MIN_PX;       // a keyboard is there, or on its way
      const wantStill = still && covered;
      if (!sameEl || appliedStill !== wantStill) {
        if (wantStill) el.setAttribute?.("data-kb-still", ""); else el.removeAttribute?.("data-kb-still");
        appliedStill = wantStill;
      }
      appliedEl = el;
      if (up && covered) { if (composingNow) deferredFit = true; dropped = false; clearDropWait(); lift.raise(up, fitH, tallest - fitH, now() < coming); }
      else if (dropWait) {
        const vh = Math.round(viewHeight(false));
        if (!left || tallest - vh <= KEYBOARD_MIN_PX || vh > dropBaseH + NUDGE_PX || top !== dropBaseTop) releaseDrop();
      } else if (still && left && !dropped && tapAt && now() - tapAt < TAP_MS && tallest - Math.round(viewHeight(false)) > KEYBOARD_MIN_PX) {
        armDrop(Math.round(viewHeight(false)), top);
      } else if (!composingNow) {
        dropped = true; lift.drop();
      }
      if (!still) unpan(top);
      else if (kbMoveStore.get().mode !== "native") settlePan(top, !typingNow || tallest - Math.round(viewHeight(typingNow)) > KEYBOARD_MIN_PX);
    };
    const follow = () => {
      if (!frame || !coarse()) return;
      followUntil = now() + FOLLOW_MS;
      if (raf) return;
      // M-4937: sample whether the window was still open BEFORE check() so a frame that straddles followUntil
      // (fit() sees now() < followUntil, then step() sees now() >= followUntil) still schedules one cleanup frame.
      const step = () => { raf = 0; const active = now() < followUntil; check(); if (active || now() < followUntil) raf = frame(step); };
      raf = frame(step);
    };
    // M-5877 (iPhone, 注音): iOS can drop a composition with no compositionend, the field still focused; the shell then waited
    // for ever, blank where the keyboard was. A keyboard's worth of room back, held DOWN_HOLD_MS, is the keyboard gone.
    let roomSince = 0, roomTimer = 0, roomBack = false, composingAt = -Infinity, implicitComposing = false;
    const composingInput = (e) => !!e.isComposing && e.inputType !== "insertFromComposition" && /^(insertCompositionText|deleteCompositionText|deleteContentBackward|deleteContentForward)$/.test(e.inputType || "");
    const imeOpen = () => {
      roomBack = false;
      if (!composing || composing.isConnected === false || document.activeElement !== composing) { roomSince = 0; implicitComposing = false; return false; }
      // A real reading ends the stand-in (M-4054) here too: left on, it stood where the keyboard had been (Prism #6142). With no
      // reading at all the stand-in is what the shell shows, and that is no room back.
      if (Math.round(vv.width) === width && tallest - vv.height > KEYBOARD_MIN_PX) turned = false;
      if (!fitH || Math.round(vv.width) !== fitW || !(viewHeight(true) - fitH > KEYBOARD_MIN_PX)) { roomSince = 0; return true; }
      // M-5944: active composition updates/inputs keep imeOpen alive across transient viewport glitches,
      // while still scheduling a recheck for the grace deadline so a dismissed keyboard with no further events never sticks.
      const grace = composingAt + DOWN_HOLD_MS - now();
      if (grace > 0) {
        roomSince = 0;
        if (!roomTimer && typeof setTimeout === "function") roomTimer = setTimeout(() => { roomTimer = 0; check(); }, grace + 20);
        return true;
      }
      if (!roomSince) roomSince = now();
      if (now() - roomSince >= DOWN_HOLD_MS) { roomSince = 0; roomBack = true; upLowest = fitH; return false; }
      if (!roomTimer && typeof setTimeout === "function") roomTimer = setTimeout(() => { roomTimer = 0; check(); }, DOWN_HOLD_MS + 20);
      return true;
    };
    const check = () => {
      if (tapHeld()) return;
      if (imeOpen()) { fit(); return; }
      composing = null;
      const typing = coarse() && isTextEntry(document.activeElement);
      const w = Math.round(vv.width), h = vv.height;
      if (w !== width) {                                              // turned, or a new width: measured again
        held = !roomBack && width !== -1 && typing && shellStore.get().keyboard;   // not when turned mid-composition and the keyboard is seen gone
        // M-4054: a turn is a change between portrait and landscape at normal zoom (not the first measure, not a resize).
        const face = vv.width > vv.height ? "landscape" : "portrait";
        if (facing && face !== facing && unzoomed() && !typing) turned = true;
        facing = face; width = w; tallest = 0; lowest = h;
      }
      if (!held) tallest = Math.max(tallest, window.innerHeight || 0, typing ? 0 : h);   // the view itself only when not typing
      // M-4054: a real keyboard reading ends the stand-in; on the affected platform it is remembered for this orientation.
      const reading = typing && tallest > 0 && tallest - h > KEYBOARD_MIN_PX;
      if (reading) turned = false;
      if (reading && unzoomed()) {
        const measured = Math.round(tallest - h);
        if (kbMoveStore.get().mode !== "push") seenHere[orientation()] = measured;
        if (!composing && !composedInEpisode) noteOpenKb(orientation(), measured);
      } else retireOpenKb();
      if (reading && affected() && unzoomed()) noteKb(orientation(), Math.round(tallest - h)); else retireKb();
      const shown = viewHeight(typing);                                // what the person sees: h, or the stand-in (M-4054)
      if (held) {
        lowest = Math.min(lowest, h);
        if (!typing || h - lowest > KEYBOARD_MIN_PX) held = false;    // left the field, or the keyboard was put away
      }
      const was = shellStore.get().keyboard;
      // The stand-in stays up while the focus passes from one text field to another (typingOn: Prism #4689).
      let up = held || keyboardUp(shown, tallest, typing || unreported(typing));
      if (!up && was && typing && h - upLowest <= KEYBOARD_MIN_PX) up = true;          // a bar's height, not the keyboard
      if (!up && was && typing) {                                                      // still in the field: "down" must hold
        if (!downSince) downSince = now();
        if (now() - downSince < DOWN_HOLD_MS) {
          up = true;
          if (!downTimer && typeof setTimeout === "function") downTimer = setTimeout(() => { downTimer = 0; check(); }, DOWN_HOLD_MS + 20);
        }
      } else downSince = 0;
      upLowest = up ? (was ? Math.min(upLowest, h) : h) : 0;
      // M-5688: with the page kept as it is, kb-open is not drawn: what it hides or pads would move the page.
      const kept = up && typing && keepsPage(document.activeElement);
      if (up) noKbField = null;
      if (up !== was || kept !== !!shellStore.get().kbStill) shellStore.set({ keyboard: up, kbStill: kept });
      fit();
    };
    // #4894 (a phone's first tap on a tab, right after typing in a search, did nothing): a tap moves the focus at its
    // mousedown, and the shell refitted there (the keyboard going down, the follow window) moved the control under the
    // finger before its mouseup, so the click landed on the parent. A focus change that a touch-screen tap makes is taken
    // after that tap's click (or TAP_MS at most, if no click comes); one with no tap (a key, a script) at once, as before.
    // The focus reaching a text field (its keyboard coming up, or staying up from field to field) is never held: what was
    // held is taken first, then it, at once.
    // Only a touch (or pen) pointer arms it: a mouse on a touch-capable device doesn't. A cancelled touch (a scroll took it)
    // or a key ends it, so a keyboard's focus that follows is taken at once (Prism #4895).
    const TAP_MS = 350;
    const PAD_CONTROL = "button, select, a, label, summary, [contenteditable], [role='button'], [role='link'], [tabindex], .cmd-card, .pending-files, .reply-bar";
    const pressField = (target) => {
      if (isTextEntry(target)) return target;
      if (!target?.matches?.("[data-composer-focus]")) return null;
      const dock = target.closest?.(".dock");
      if (!dock) return null;
      const control = target.closest?.(PAD_CONTROL);
      if (control && dock.contains?.(control)) return null;
      return dock.querySelector?.(".composer-box .composer textarea") ?? dock.querySelector?.(".composer-box textarea") ?? null;
    };
    const tapped = (e) => {
      if (e?.type === "pointerup") { tapDown = false; if (dropOnUp) { tapAt = 0; releaseDrop(); return; } }
      else if (e?.type === "pointerdown") tapDown = true;
      if (coarse() && (e?.pointerType === "touch" || e?.pointerType === "pen")) { tapAt = now(); tapOn = e.target; }
      took = false;
    };
    const untapped = () => { tapDown = false; tapAt = 0; if (!shellStore.get().keyboard) { clearOpening(); syncComposerFocus(document.activeElement); } releaseDrop(); if (tapQueue.length) flushTap(); };
    const flushTap = () => {
      if (tapTimer && typeof clearTimeout === "function") clearTimeout(tapTimer);
      tapTimer = 0; tapAt = 0;
      const queue = tapQueue; tapQueue = [];
      for (const run of queue) run();
    };
    // M-5688 / M-6017: the tap's click on a box that has the focus and no keyboard: its keyboard comes, with no focus event to say so.
    const wake = (e) => {
      const field = document.activeElement;
      if (!coarse() || shellStore.get().keyboard || !isTextEntry(field) || !tapsField(field, e?.target)) return;
      if (liftOf(field)) {
        if (now() < coming) return;
        coming = now() + FOLLOW_MS; follow(); check();
      } else if (!keepsPage(field) && tapAt && now() - tapAt < TAP_MS) {
        startPushOpening(field);
      }
    };
    const clicked = (e) => { if (took) { took = false; e?.stopPropagation?.(); } else wake(e); if (tapQueue.length && typeof setTimeout === "function") setTimeout(flushTap, 0); else { tapAt = 0; releaseDrop(); } };
    // M-5645: opening the drawer is that tap's click, so what the tap held is taken now, before the drawer is drawn: else its
    // first frame still went by the keyboard (a browser that moves the focus on the tap itself, before openDrawer can).
    let drawerOpen = shellStore.get().drawer;
    const offDrawer = shellStore.subscribe((s) => { const opened = s.drawer && !drawerOpen; drawerOpen = s.drawer; if (opened) { clearComposerFocus(); if (tapQueue.length) flushTap(); } });
    // M-5688: the tap that brings the keyboard to a field that will be lifted. Left to the browser, the press focuses the field,
    // the box moves from under the finger, and the caret is then set where the finger is: outside the box, so typing went
    // nowhere (WebKit). And iOS scrolls the page to where the field was. So the press is taken here: the same focus, asked for
    // without a scroll, the caret where the draft had it. A field that has the focus already (the app focuses a chat's box) is
    // focused anew, which is not leaving it.
    // Its click then lands on what is behind the box, where a helper clears the selection and focuses the box again
    // (composer-focus.js): no caret either. That click has done its work here and goes no further.
    let taking = false, took = false;
    const pressed = (e) => {
      const field = pressField(e?.target);
      const lift = field ? liftOf(field) : null;
      // M-6019 P1: also intercept touch mousedown on push-mode chat composers (after pointerdown/pointerup so taps still
      // land) with focus({ preventScroll: true }) + startPushOpening — eliminates iOS focus-pan header drop & cold-focus lag.
      const pushComposer = !lift && !!field && !keepsPage(field) && !!field.closest?.(".composer-box");
      if (pushComposer && openingUntil > 0 && now() >= openingUntil && !shellStore.get().keyboard && document.activeElement === field) { noKbField = field; clearOpening(); }
      if (!coarse() || !field || field.disabled || !isTextEntry(field) || (!lift && !pushComposer) || (pushComposer && (field === noKbField || String(field.value ?? "").length > 0)) || isComposingNow() || shellStore.get().keyboard || (lift ? now() < coming : now() < openingUntil) || !(tapAt && now() - tapAt < TAP_MS)) return;
      e.preventDefault?.(); took = true;
      const had = document.activeElement === field;
      taking = true;
      try { if (had) field.blur(); } finally { taking = false; }
      field.focus({ preventScroll: true });
      if (!had) try { const n = String(field.value ?? "").length; field.setSelectionRange?.(n, n); } catch { /* a field with no caret to set */ }
      if (pushComposer) { leaving = false; startPushOpening(field); }
    };
    // M-5923: in box/chat modes, tapping non-interactive space (e.g. a chat message or background) moves no button under the
    // finger, so waiting for tapQueue delays keyboard dismissal by 2–3 frames; interactive controls inside a lifted/following
    // container (Send, message actions, jump-dock) still wait for their click (#4894).
    const CLICK_CONTROL = "button, a, input, select, textarea, label, summary, [role='button'], [role='link'], [role='option'], [role='menuitem'], [role='tab']";
    const holdsTap = (field) => {
      const lifted = liftOf(field);
      if (!lifted) return true;
      // M-5944: composer padding ([data-composer-focus]) inside the dock stays in tapQueue so a grazed padding tap never drops lift before click refocuses.
      const hit = tapOn?.closest?.(CLICK_CONTROL) || (tapOn?.matches?.("[data-composer-focus]") ? tapOn : null);
      if (!hit) return false;
      return [lifted.host, lifted.hold, lifted.thread, lifted.latest].some((el) => el && (el === hit || el.contains?.(hit) === true));
    };
    // M-3327: a focusout whose focus goes to another text field is not the keyboard going away (it stays up).
    const focusChanged = (e) => {
      if (taking) return;
      const toText = e?.type === "focusin" ? isTextEntry(e.target) : isTextEntry(e?.relatedTarget);
      if (toText) {
        const tappedFocus = e.type === "focusin" && tapAt && now() - tapAt < TAP_MS && tapsField(e.target, tapOn);
        if (tapQueue.length) flushTap();
        if (tappedFocus) {
          coming = now() + FOLLOW_MS;
          if (!keepsPage(e.target) && !shellStore.get().keyboard) { leaving = false; startPushOpening(e.target); }
        }
        focusTaken(e); return;
      }
      const hold = e?.type === "focusout" ? holdsTap(e.target) : tapQueue.length > 0 || holdsTap(e?.relatedTarget);
      if (hold && tapAt && now() - tapAt < TAP_MS && typeof setTimeout === "function") {
        tapQueue.push(() => focusTaken(e));
        if (!tapTimer) tapTimer = setTimeout(flushTap, TAP_MS);
        return;
      }
      focusTaken(e);
    };
    const focusTaken = (e) => {
      // M-5645: a tap can give the focus to something that is no text field right after the box lost it (WebKit: the tapped
      // button). The keyboard is still going then: the full height set a moment ago stays.
      const still = leaving && e?.type === "focusin" && !isTextEntry(e.target) && now() < followUntil;
      leaving = e?.type === "focusout" && !isTextEntry(e.relatedTarget);
      if (still) leaving = true;
      // M-4054: when a text field took the focus — judged again STALE_MS later, as no reading of the view may come.
      if (e?.type === "focusin" && isTextEntry(e.target)) {
        // From one text field to another with the stand-in already up: it stays (the keyboard never went down).
        if (!(focusedAt > 0 && now() - focusedAt >= STALE_MS)) focusedAt = now();
        if (staleTimer && typeof clearTimeout === "function") clearTimeout(staleTimer);
        if (typeof setTimeout === "function") staleTimer = setTimeout(() => { staleTimer = 0; check(); }, STALE_MS + 20);
      } else if (leaving) { coming = 0; focusedAt = 0; turned = false; keepKb(); keepOpenKb(); }   // the episode after the turn is over
      // M-5688: a field takes the focus where the page stays: the window opens first here too, so the box is lifted now, before
      // iOS looks for it.
      if (!leaving && e?.type === "focusin" && isTextEntry(e.target) && keepsPage(e.target)) follow();
      // M-5645: leaving, the follow window opens before the fit: the full height is set now. After it, the fit still saw no
      // reason to set one, and for one frame the page's own height stood there, on iOS still a keyboard short.
      if (noKbField && document.activeElement !== noKbField) noKbField = null;
      if (e?.type === "focusin") syncComposerFocus(e.target, leaving);
      if (leaving) follow();
      check(); follow();
      if (e?.type !== "focusin") syncComposerFocus(e?.relatedTarget || document.activeElement, leaving);
    };
    // M-5152: coming back (the app switcher, another app, a restored page) iOS shows no keyboard, even with a text field
    // still focused, and the view may report nothing new. Every keyboard state from before is dropped and the view measured
    // afresh: a stand-in (M-4054) ends, a held or pending "down" ends, a composition still open ends (its compositionend
    // may never come), and this width's tallest is read again — so a
    // keyboard's gap left from before cannot stay. A window resize is measured like the view's own.
    const resync = (e) => {
      if (!visible()) return;
      const el = root.current, shellH = parseFloat(el?.style?.height || "");
      if (shellH > 0 && tallest - shellH > KEYBOARD_MIN_PX && !isTextEntry(document.activeElement)) kbDiag(`back-with-gap:${e?.type || "?"}`);
      coming = 0; turned = false; focusedAt = 0; held = false; downSince = 0; upLowest = 0; leaving = false; retireKb(); retireOpenKb(); settledOpenKb = null; composedInEpisode = false; clearOpening(); noKbField = null;
      clearDropWait(); dropped = false;
      // An IME composition iOS ended while away (no compositionend reached the page) holds nothing either (Prism #5749).
      composing = null; implicitComposing = false; composingAt = -Infinity; composedAt = -Infinity; moveSince = 0;
      if (staleTimer && typeof clearTimeout === "function") clearTimeout(staleTimer);
      staleTimer = 0; width = -1; facing = "";
      lift.drop(true);
      syncComposerFocus(document.activeElement);
      check();
    };
    // S-1622: a first load has a pageshow too, and it can come late, with someone typing already: measured, nothing dropped.
    const shown = (e) => (e.persisted ? resync(e) : check());
    const sized = () => check();
    // The window's focus can come with a text field focused and its keyboard really up: then measured, never reset.
    const refocused = (e) => (isTextEntry(document.activeElement) ? check() : resync(e));
    const start = (e) => { if (!composedInEpisode) retireOpenKb(); composing = (e && e.target) || document.activeElement || null; implicitComposing = false; composedInEpisode = true; composingAt = now(); roomSince = 0; };
    const beat = (e) => {
      if (e.type === "compositionupdate" || (e.type === "input" && composingInput(e))) {
        if (!composing && isTextEntry(e.target) && document.activeElement === e.target) { if (!composedInEpisode) retireOpenKb(); composing = e.target; implicitComposing = true; composedInEpisode = true; }
        if (composing) { composingAt = now(); roomSince = 0; }
      } else if (e.type === "input" && implicitComposing && e.target === composing) {
        implicitComposing = false; composing = null; composingAt = -Infinity; composedAt = now(); lift.flush(); check();
      }
    };
    const end = () => { composing = null; implicitComposing = false; composingAt = -Infinity; composedAt = now(); lift.flush(); check(); };
    syncComposerFocus(document.activeElement);
    check();
    vv.addEventListener("resize", check);
    vv.addEventListener("scroll", fit);
    document.addEventListener("visibilitychange", resync);
    window.addEventListener("pageshow", shown);
    window.addEventListener("focus", refocused);
    window.addEventListener("resize", sized);
    document.addEventListener("focusin", focusChanged);
    document.addEventListener("focusout", focusChanged);
    document.addEventListener("pointerdown", tapped, true);
    document.addEventListener("pointerup", tapped, true);
    document.addEventListener("pointercancel", untapped, true);
    document.addEventListener("keydown", untapped, true);
    document.addEventListener("mousedown", pressed, true);
    document.addEventListener("click", clicked, true);
    document.addEventListener("compositionstart", start, true);
    document.addEventListener("compositionupdate", beat, true);
    document.addEventListener("input", beat, true);
    document.addEventListener("compositionend", end, true);
    return () => {
      vv.removeEventListener("resize", check); vv.removeEventListener("scroll", fit); document.removeEventListener("focusin", focusChanged); document.removeEventListener("focusout", focusChanged);
      document.removeEventListener("visibilitychange", resync); window.removeEventListener("pageshow", shown);
      window.removeEventListener("focus", refocused); window.removeEventListener("resize", sized);
      document.removeEventListener("pointerdown", tapped, true); document.removeEventListener("pointerup", tapped, true); document.removeEventListener("click", clicked, true); document.removeEventListener("mousedown", pressed, true);
      document.removeEventListener("pointercancel", untapped, true); document.removeEventListener("keydown", untapped, true);
      offDrawer();
      clearDropWait();
      if (tapTimer && typeof clearTimeout === "function") clearTimeout(tapTimer);
      tapQueue = [];
      if (raf && typeof cancelAnimationFrame === "function") cancelAnimationFrame(raf);
      if (downTimer && typeof clearTimeout === "function") clearTimeout(downTimer);
      if (roomTimer && typeof clearTimeout === "function") clearTimeout(roomTimer);
      if (moveTimer && typeof clearTimeout === "function") clearTimeout(moveTimer);
      if (staleTimer && typeof clearTimeout === "function") clearTimeout(staleTimer);
      clearPan();
      unfit(root.current); lift.drop(true); clearComposerFocus(); endKbSlide(closeSlide); endKbSlide(openSlide);
      document.removeEventListener("compositionstart", start, true); document.removeEventListener("compositionupdate", beat, true); document.removeEventListener("input", beat, true); document.removeEventListener("compositionend", end, true);
    };
  }, []);
  const guest = guestPage();             // #1920: a guest's page — no operations, pending changes or owner CSS (#2855: usage, yes)
  // AgEnD Hub P1 (S3b): a Hub workspace has none of the fleet's lines, rails, tabs or bars (their endpoints are the fleet's).
  const hub = hubMarks().hub;
  // M-4398: a Hub room's own window (hub-popout.js) is drawn as the Fleet chat's is — no list beside its one conversation.
  const popout = hub ? shell.hubPopout === true : shell.popout === true && !!openInstanceOf(nav.route);
  // M-3115: an agent's own pages (its chat, View, Log, Details) — a phone shows them without the bottom tabs.
  const inAgent = !!openInstanceOf(nav.route);
  const cls = ["shell", popout ? "chat-popout" : "", shell.collapsed ? "sb-collapsed" : "", shell.drawer ? "sb-open" : "", shell.keyboard && !shell.kbStill ? "kb-open" : "", guest ? "guest" : "", inAgent ? "in-agent" : ""].filter(Boolean).join(" ");
  return html`<div ref=${root} class=${cls}>
    <a data-trust="navigation" class="skip" href="#main">${t("app.skip")}</a>
    ${popout ? null : html`<${Sidebar} route=${nav.route} onNewInstance=${onNewInstance} viewOnly=${viewOnly} />`}
    <div class="scrim" onClick=${closeDrawer} aria-hidden="true"></div>
    <main id="main" class="main" tabindex="-1" inert=${shell.drawer && narrow() ? true : undefined}>
      <${NoticeStack} route=${nav.route} viewOnly=${viewOnly} guest=${guest} hub=${hub} banner=${shell.banner} />
      ${shell.workspaceHost ? html`<${shell.workspaceHost} nav=${nav} panels=${panels} />` : html`<${Outlet} route=${nav.route} seq=${nav.seq} panels=${panels} />`}
    </main>
    ${hub || popout ? null : html`<${RightRail} route=${nav.route} />`}
    ${hub || popout ? null : html`<${BottomTabs} route=${nav.route} viewOnly=${viewOnly} />`}
    ${shell.dialog ? html`<${shell.dialog.Component} ...${shell.dialog.props} onClose=${closeDialog} />` : null}
    ${viewOnly || guest || hub || (nav.route && nav.route.panel === "settings") ? null : html`<${PendingChanges} />`}
    <${ConfirmHost} />
    <${ColorDialogHost} />
    ${viewOnly || guest || hub ? null : html`<${OwnerCssKeepBar} />`}
    <${Toasts} />
  </div>`;
}

// Optional presentation handshake: retained shells keep their ordinary single-chat frame.
Shell.popoutVersion = 1;
