import { installNeedsReads } from "./needs-read.js";
// #1408: the web app's entry. One page for every route of the app (/ui, /ui/chat/<name>, /ui/fleet[/<tab>], /view,
// /view/<name>, /settings[/<section>], /ui/needs); the server says on <body> which mode this load is in and how live updates travel (app-stream.js).
//
// Public closure (#1408 §4): this file and everything it imports statically are served from /assets/ without a
// session, and so is View (panel-view.js, loaded on demand). The panels that need a session live under /ui/js/ and are
// reached only by the dynamic imports below, in "full" mode. A test walks the static imports over real HTTP and asserts
// none of them names /ui/.
// #1665 first: the host's preferences go into this browser's cache before any module below reads its key.
import { bootPrefs } from "./app-prefs.js";
import { html, render } from "./app-html.js";
import { Shell, Outlet, needsCount, handleKey, handleSearchKey, showDialog, closeDrawer, openDrawer, shellStore, retryable, setNewInstanceOpener, isMacLike } from "./app-shell.js";
import { installSwipe } from "./app-swipe.js";
import { installTextUndo } from "./text-undo.js";
import { startRouter, navStore, navigate } from "./app-nav.js";
import * as navigation from "./app-nav.js";
import { createStream } from "./app-stream.js";
import { appStore, applyStatus, applyActivity, guestPage, guestTrusted, addNotice, createNoticesSync } from "./app-store.js";
import { chatPath } from "./app-route.js";
import { startNeedsNotifier } from "./app-needs.js";
import * as install from "./app-install.js";
import { toast } from "./ui-toast.js";
import { showPromptResult } from "./prompt-words.js";
import { t } from "./app-i18n.js";
import { SessionLoading } from "./ui-states.js";
import { initTextSize, initUsageRail } from "./header-tools.js";
import { installOwnerCss } from "./owner-css.js";
import { startThemes } from "./app-themes.js";
import { warmModules } from "./module-warm.js";
import { slowLoops } from "./idle-work.js";

// M-5149: a signed-in member's page is served at `/` too (the installed app's start address): it is /ui from here on.
if (location.pathname === "/") history.replaceState(history.state, "", `/ui${location.search}${location.hash}`);
const boot = document.body.dataset;
// The chat's first read, already on its way (early-reads.js); an older shell has none.
const firstRead = globalThis.AgendFirstRead ?? null;
const workspaceLanding = location.pathname === "/ui";
const previewRequested = new URLSearchParams(location.search).get("presentation") === "preview";
const popoutRequested = new URLSearchParams(location.search).get("presentation") === "popout";
// #1523 N3: this device's text size, on the root before the first paint of any panel.
initTextSize();
initUsageRail();
slowLoops();                                   // M-5936: before anything that pulses is drawn
// "full": a signed-in page. "view-only": an anonymous reader of /view under web.view_access: open — no stream, no
// session-only panel, nothing under /ui/ is ever imported or read (#1408 §3).
const mode = boot.mode === "view-only" ? "view-only" : "full";
appStore.set({ viewOnly: mode === "view-only" });
// #1920 phase 3: a guest's page has its chats and nothing else — no panel, notifier, theme list or owner CSS a guest
// would be refused.
const guest = guestPage();
// AgEnD Hub P1 (S3b): a Hub's own workspace (the mark its listener sets). It boots Hub-only: no fleet stream, chat,
// Needs you, notices, preferences, themes or owner CSS — none of the fleet's endpoints exist at the Hub's origin, and
// who is signed in is the Hub's own session (/hub/v1/session), read by its pages.
const hubPage = mode === "full" && !guest && String(boot.hub || "").split(/\s+/).includes("hub");
// S-255: install as an app (the dashboard and the Hub, signed in; never a guest's or a reader's page).
if (mode === "full" && !guest) install.startInstall();

// A failed load can be retried (the panel's Retry): each retry asks for a fresh URL, since a browser may keep a failed
// module import cached under the first one. boot() runs once, whichever attempt succeeds.
// M-3314: and before the first try, the module's whole graph is asked for at once (module-warm.js).
const retryUrl = (path, attempt) => (attempt ? `${path}?retry=${attempt}` : (warmModules(path), path));
// View is public (it is what an anonymous reader may open), so it lives under /assets/ beside this file.
const loadView = retryable((a) => import(retryUrl("/assets/panel-view.js", a)));
const panels = new Map([["view", { load: () => loadView().then((m) => m.ViewPanel) }]]);
let onNewInstance = null;
const hubStartup = new Map();

if (hubPage) {
  const loadHub = retryable((a) => import(retryUrl("/ui/js/panel-hub.js", a)));
  panels.set("hub", { load: () => loadHub().then((m) => m.HubPanel) });
  // Resolve the Hub session before mounting the workspace, including its sidebar.
  // The same lazy import serves both startup and the signed-in panel.
  hubStartup.set("hub", { load: () => loadHub().then((m) => {
    if (typeof m.HubWorkspace !== "function") throw new SyntaxError("Hub module does not provide the HubWorkspace export");
    panels.get("hub").Component = m.HubPanel;
    return () => html`<${m.HubWorkspace}><${Shell} panels=${panels} onNewInstance=${onNewInstance} /></${m.HubWorkspace}>`;
  }) });
  appStore.set({ connection: "none" });
  if (!location.pathname.startsWith("/ui/hub")) history.replaceState(history.state, "", "/ui/hub");
} else if (mode === "full") {
  const stream = createStream({ mode, transport: boot.webTransport });
  stream.on("status", applyStatus);
  stream.on("activity", applyActivity);
  stream.on("connection", (connection) => appStore.set({ connection }));
  // #1580: when the next reconnect try is (the connection line counts down to it; monotonic, like the stream's clock).
  stream.on("retry", (r) => appStore.set({ retryAt: (typeof performance !== "undefined" ? performance.now() : Date.now()) + r.inMs }));
  // #1580: a page that leaves closes its stream and every timer (nothing half-open behind it); one restored from the
  // back-forward cache reconnects and catches up.
  window.addEventListener("pagehide", () => stream.suspend());
  window.addEventListener("pageshow", (e) => { if (e.persisted) stream.resume(); });
  // A chat that loaded late catches up on what is open now; the shell shows that while it is not done, with Retry.
  stream.on("hydration", (hydration) => appStore.set({ hydration }));
  appStore.set({ retryHydration: () => stream.catchUp() });
  appStore.set({ needsLoaded: false });
  if (!guest) {
    installNeedsReads(appStore);
    const endAppBadge = install.watchAppBadge?.(appStore, s => s.needsLoaded && !s.loadingNeedsReads ? needsCount(s) : null);
    if (endAppBadge) {
      appStore.set({ endAppBadge });
      window.AgendAuth?.onSessionEnd?.(endAppBadge);
    }
  }
  const endedPrompts = new Set();
  stream.on("needs", d => appStore.set({ needsLoaded: true,
    needs: Array.isArray(d?.items) ? d.items.filter(item => !endedPrompts.has(item.nonce)) : [],
  }));
  stream.on("prompt_resolved", d => {
    if (!d?.webPrompt || typeof d.nonce !== "string") return;
    if (!endedPrompts.has(d.nonce)) {
      endedPrompts.add(d.nonce);
      if (endedPrompts.size > 1024) endedPrompts.delete(endedPrompts.values().next().value);
      appStore.set({ needs: appStore.get().needs.filter(item => item.nonce !== d.nonce) });
    }
    showPromptResult(d, toast);
  });
  stream.on("request-context-control", (d) => appStore.set({ requestContextCutover: d }));
  // #1218: a panel's way to hear one stream event (the Log's steps_tick), unsubscribed by its lease.
  appStore.set({ streamOn: (name, fn) => stream.on(name, fn) });
  appStore.set({ connection: stream.connection() });

  // The chat's store must hear every message from the first frame, whatever panel is open: its module boots once,
  // now, for the life of the page. Fleet loads the first time it is opened.
  const loadChat = retryable((a) => import(retryUrl("/ui/js/panel-chat.js", a)).then((m) => {
    // The chat store this page booted — whichever import succeeded (a Retry loads ?retry=<n>) — is the page's one owner
    // of its prompts; Needs you finds it here and never imports the chat itself (#1463 review).
    // The first read is for a chat that listens before the stream opens. Booted later (a Retry), it reads its history anew:
    // what the stream said meanwhile reached no chat, and the stream's cursor is already past it.
    appStore.set({ chatOwner: m.boot({ stream, boot, firstRead: stream.started() ? null : firstRead }) });
    appStore.set({ sidebarChatMenu: !guestPage() && m.SidebarChatMenu?.contextVersion === 1 ? m.SidebarChatMenu : null });
    // Loaded only after the stream opened (a Retry): the frames sent on connect never reached it — catch up once.
    if (stream.started()) stream.catchUp();
    return m;
  }));
  const loadFleet = retryable((a) => import(retryUrl("/ui/js/panel-fleet.js", a)));
  const loadSettings = retryable((a) => import(retryUrl("/ui/js/panel-settings.js", a)));
  const loadNeeds = retryable((a) => import(retryUrl("/ui/js/panel-needs.js", a)));
  const loadDetails = retryable((a) => import(retryUrl("/ui/js/panel-details.js", a)));
  const loadLog = retryable((a) => import(retryUrl("/ui/js/panel-log.js", a)));
  // The stream opens once the chat listens, so the frames sent on connect (status, open prompts, ticks) reach it too.
  // If the chat cannot load (a session that just ended), the stream still opens for the sidebar.
  const chatBoot = loadChat();
  chatBoot.catch(() => {}).finally(() => stream.start(firstRead?.done));
  // The Outlet's first load of the chat is that same boot attempt, failed or not; only Retry starts another. (Otherwise
  // a boot import that failed before the Outlet first asked would be retried at once, depending on timing.)
  let chatLoads = 0;
  panels.set("chat", { load: () => (chatLoads++ === 0 ? chatBoot : loadChat()).then((m) => m.ChatPanel) });
  if (!guest) {
    const loadWindowsAgent = retryable((a) => import(retryUrl("/ui/js/panel-windows-agent.js", a)));
    panels.set("windows-agent", { load: () => loadWindowsAgent().then((m) => m.WindowsAgentPanel) });
    panels.set("fleet", { load: () => loadFleet().then((m) => m.FleetPanel) });
    panels.set("settings", { load: () => loadSettings().then((m) => m.SettingsPanel) });
    // #2347: the restart banner's Restart now, in any panel — the Settings runner (behind the session) does it.
    const loadApply = retryable((a) => import(retryUrl("/ui/js/settings-apply.js", a)));
    appStore.set({ restartRunner: (jobId) => loadApply().then((m) => m.restartPendingChanges(jobId)) });
    panels.set("needs", { load: () => loadNeeds().then((m) => m.NeedsPanel) });
    // #2910 D2: a web-only fleet's Notices (/ui/notices): read once the status says there is no chat connection (and
    // again after a reconnect: a poll page hears no `notice`), then each new one from the stream.
    const loadNotices = retryable((a) => import(retryUrl("/ui/js/panel-notices.js", a)));
    panels.set("notices", { load: () => loadNotices().then((m) => m.NoticesPanel) });
    // A list read and a live notice can cross: each is merged into what the page has (app-store.js mergeNoticeList); a
    // read that leaves the page behind what the status frame names is asked again (createNoticesSync).
    const notices = createNoticesSync({ store: appStore,
      fetchList: () => fetch("/ui/notices/list", { credentials: "same-origin", cache: "no-store" }).then((r) => (r.ok ? r.json() : null)) });
    const readNotices = () => notices.read();
    appStore.set({ readNotices });
    appStore.subscribe((s) => {
      if (s.connections === 0) notices.start();
      notices.recheck();                       // a polling page hears no `notice`: the status frame's newest id is its catch-up
    });
    stream.on("connection", (c) => { if ((c === "live" || c === "polling") && notices.started()) readNotices(); });
    stream.on("notice", (d) => {
      const cur = appStore.get().notices;
      if (!cur || !cur.enabled) { readNotices(); return; }
      const next = addNotice(cur, d && d.notice, d);
      if (next !== cur) appStore.set({ notices: next });
    });
    // #1523 N2: one instance's Details (/ui/fleet/agent/<name>).
    panels.set("details", { load: () => loadDetails().then((m) => m.DetailsPanel) });
    // #1218: one instance's Log (/ui/log/<name>).
    panels.set("log", { load: () => loadLog().then((m) => m.LogPanel) });
    // #1386 §6.3: desktop notifications for new "Needs you" items, in any panel, while this signed-in page is open.
    startNeedsNotifier({ open: (instance) => navigate(chatPath(instance)) });
    // #2233: a backend sign-in running anywhere is shown on every admin page (the module lives behind the session gate).
    import("/ui/js/backend-signin.js").then((m) => m.installSignIn(), () => {});
    // The task board's unread for this person (a card someone answered, named them on, or handed them): the sidebar's number, the
    // board's marks (docs/design/task-board.md, "Unread"). A read-only session is told there is none.
    import("/ui/js/task-unread.js").then((m) => m.installTaskUnread(), () => {});
    // alpha.2 (M-2300): an agent's Windows request waiting for a web-only fleet's owner — counted in Needs you everywhere.
    import("/ui/js/agent-proposals.js").then((m) => m.installProposals(), () => {});
  }
  // #1665: this device's first upload of its own choices (once), then another device's changes at each status frame.
  // A guest's page (#2855) uploads and saves only its own keys (prefsWritable(key)); another device's changes reach it at
  // its next load (its status frames carry no prefs_rev).
  bootPrefs();
  // #1629: agents' themes, read when the status frame's themes_rev moves (a guest's frames never carry it).
  if (!guest) startThemes();
  onNewInstance = async () => {
    closeDrawer();                                 // on a phone the dialog opens from the drawer: the drawer goes first
    let m;
    try { m = await loadFleet(); } catch { toast(t("app.loadFailed"), false); return; }
    showDialog(m.CreateInstanceDialog);
  };
  setNewInstanceOpener(onNewInstance);
  if (previewRequested) {
    Promise.all([import("/ui/js/preview-popout.js"), chatBoot]).then(([preview, chat]) => {
      return preview.installPreviewWindow({ nav: navigation, chat });
    }).catch(() => {}); // An unavailable optional module leaves the original authenticated chat.
  }
  // Optional alpha feature: an old server/CSS/module set keeps the original single-panel path and drafts.
  if (!guest && popoutRequested && boot.chatWorkspace === "1") {
    Promise.all([import("/ui/js/chat-popout.js"), chatBoot]).then(([popout, chat]) => {
      popout.installPopout({ nav: navigation, chat, scope: boot.chatLayoutScope });
    }).catch(() => {}); // old optional assets retain the full single-chat frame and the parent's draft
  }
  if (!guest && !popoutRequested && !previewRequested && boot.chatWorkspace === "1" && getComputedStyle(document.documentElement).getPropertyValue("--chat-workspace-version").trim() === "1"
    && getComputedStyle(document.documentElement).getPropertyValue("--chat-workspace-geometry-version").trim() === "1") {
    Promise.all([import("/ui/js/chat-workspace.js"), chatBoot]).then(([workspace, chat]) => {
      workspace.installWorkspaceEntry({ nav: navigation, chat, landing: workspaceLanding, scope: boot.chatLayoutScope,
        ready: async () => {
          const [details, log, view] = await Promise.all([loadDetails(), loadLog(), loadView()]);
          return workspace.verifyWorkspaceDependencies({ chat, details, log, view });
        } });
    }).catch(() => {}); // no entry on a mixed/failed optional import
  }
} else appStore.set({ connection: "none" });
// M-5444: a View-only page has no key to a chat copy (chat-copy.js DB_NAME): one left here can't be read by anyone, and goes. A full page: chat-copy-keep.js.
if (mode !== "full") { try { globalThis.indexedDB?.deleteDatabase("agend-chat-copy"); } catch { /* storage refused */ } }
if (mode !== "full") { try { localStorage.removeItem("agend_first_look"); } catch { /* storage refused */ } }   // M-5491: and how its last chat looked (first-look.js KEY)

startRouter(window);
// #1629 r4 §3: the person's owner CSS (full app only; never on Settings, in safe mode or where this device turned it off;
// never a guest's — owner CSS is an admin's).
if (!guest && !hubPage) installOwnerCss();
// /ui on its own opens the chat this browser had open last (an unknown name shows the panel's "not found").
{
  const r = navStore.get().route;
  let last = null;
  try { last = localStorage.getItem("agend_last_instance"); } catch { /* none */ }
  if (mode === "full" && r && r.panel === "chat" && !r.instance && last) navigate(chatPath(last), { replace: true });
  // M-5444: the chat this page was opened on, that one included; a page opened on anything else has none (chat-open-time.js).
  const at = navStore.get().route;
  appStore.set({ bootChat: mode === "full" && at?.panel === "chat" ? at.instance ?? null : null });
}

document.addEventListener("keydown", handleKey);
// #2293: Ctrl+K / ⌘K (and Ctrl+F in a chat) — an admin's full app, and a trusted guest's (#2855: what it can see).
if (mode === "full" && !hubPage && (!guest || guestTrusted())) document.addEventListener("keydown", handleSearchKey);
// #2342: Ctrl/⌘+Z and Ctrl+Shift+Z / Ctrl+Y / ⌘⇧Z in every text field, one history per field (the browser's is one
// for the whole page, and any script write wipes it).
installTextUndo({ mac: isMacLike() });
// #1605: on a phone (the sidebar is a drawer), swipe right in the main area to open it, left to close it — the same
// open/close as ☰ and the scrim. Nothing that owns a sideways drag (code, tables, the terminal, inputs, dialogs) and
// never the left edge (iOS: "back").
installSwipe({
  isDrawer: () => typeof matchMedia === "function" && matchMedia("(max-width: 899px), (pointer: coarse) and (max-height: 500px) and (max-width: 1023px)").matches,
  isOpen: () => shellStore.get().drawer, open: openDrawer, close: closeDrawer,
});

// Replace only the Hub's static boot placeholder in this same synchronous mount.
if (hubPage) document.getElementById("app")?.replaceChildren();
render(hubPage
  ? html`<${Outlet} route=${{ panel: "hub" }} seq=${0} panels=${hubStartup} loading=${html`<${SessionLoading} />`} />`
  : html`<${Shell} panels=${panels} onNewInstance=${onNewInstance} viewOnly=${mode === "view-only"} />`, document.getElementById("app"));
