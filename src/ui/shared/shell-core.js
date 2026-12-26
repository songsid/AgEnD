// Shared chrome primitives for both Fleet (app-shell.js) and Hub (hub-shell.js) — M-4849 W2-9.
// Zero Fleet-only imports: keeps Hub cold boot free of instance-nav, usage-dialog, app-update, themes, prefs, and stream.
import { html, useEffect, useLayoutEffect, useState } from "./app-html.js";
import { lang, register, t } from "./app-i18n.js";
import { createStore, useStore } from "./app-store.js";
import { navStore } from "./app-nav.js";
import { routeKey } from "./app-route.js";
import { ErrorState, Skeleton } from "./ui-states.js";
import { StaleTabPrompt, isStaleModuleError } from "./stale-tab.js";

register("phoneNav", {
  en: { back: "Back to your agents" },
  "zh-TW": { back: "回到 Agent 清單" },
});
register("hubShell", {
  en: { brand: "AgEnD Hub", ask: "Ask", exposures: "My agents", admin: "Administration", preview: "Preview" },
  "zh-TW": { brand: "AgEnD Hub", ask: "提問", exposures: "我的 Agent", admin: "管理", preview: "預覽版" },
});

function readCollapsed() { try { return localStorage.getItem("agend_sidebar") === "hidden"; } catch { return false; } }
export const narrow = () => typeof matchMedia === "function" && matchMedia("(max-width: 899px), (pointer: coarse) and (max-height: 500px) and (max-width: 1023px)").matches;

/** Shell state shared with panels: the phone drawer, the collapsed sidebar, extensions a panel module adds. */
export const shellStore = createStore({ drawer: false, collapsed: readCollapsed(), keyboard: false, dialog: null, side: null, banner: null });

export function showDialog(Component, props = {}) { shellStore.set({ dialog: { Component, props } }); }
export function closeDialog() { shellStore.set({ dialog: null }); }

export const isMacLike = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent || "");
/** What the row and tooltips show: ⌘K on a Mac, Ctrl K elsewhere. */
export const searchShortcut = () => (isMacLike() ? "⌘K" : "Ctrl K");

/**
 * M-5645 (the user, iPhone home-screen app): a tap on ‹ leaves the focus in the text box there, and the page under the
 * drawer turns inert without a focus event, so the keyboard still counted as up until iOS reported the taller view: the
 * drawer stood at the keyboard's height for half a second, then jumped. The box is left first: the shell's keyboard fit
 * (app-shell.js, hub-shell.js) then takes the full height at once.
 */
function leaveTextBox() {
  const el = typeof document !== "undefined" ? document.activeElement : null;
  if (el && (/^(TEXTAREA|INPUT)$/i.test(el.tagName || "") || el.isContentEditable === true)) el.blur?.();
}
export function openDrawer() { if (narrow() && !shellStore.get().drawer) leaveTextBox(); shellStore.set({ drawer: true }); }
export function closeDrawer() { if (shellStore.get().drawer) shellStore.set({ drawer: false }); }
export function toggleSidebar() {
  if (narrow()) { if (shellStore.get().drawer) closeDrawer(); else openDrawer(); return; }
  const collapsed = !shellStore.get().collapsed;
  shellStore.set({ collapsed });
  try { localStorage.setItem("agend_sidebar", collapsed ? "hidden" : "shown"); } catch { /* this page only */ }
}

const panelKeys = new Set();
/** A panel's key handler while it is mounted; returns the off function (take it through the panel's lease). */
export function onPanelKey(fn) { panelKeys.add(fn); return () => panelKeys.delete(fn); }
export function handleKey(e) {
  if (e.key === "Escape" && !e.isComposing && shellStore.get().drawer) { e.preventDefault(); closeDrawer(); return; }
  const main = document.getElementById("main");
  const active = document.activeElement;
  if (active && active !== document.body && main && !main.contains(active)) return;
  for (const fn of [...panelKeys]) fn(e);
}

let titleBase = "", titleCount = 0;
export function drawTitle() {
  if (typeof document === "undefined") return;
  document.title = `${titleCount ? `(${titleCount}) ` : ""}${titleBase ? `${titleBase} · AgEnD` : "AgEnD"}`;
}
export function setTitle(text) { titleBase = text || ""; drawTitle(); }
export function setTitleCount(n) { if (n !== titleCount) { titleCount = n; drawTitle(); } }

// ── #1722: the sidebar's width — this device's, through the CSSOM ──
export const SIDEBAR_W = { min: 200, max: 480, def: 260, step: 16, mainMin: 480 };
const SIDEBAR_W_KEY = "agend_sidebar_w";
const win = () => (typeof window !== "undefined" ? window : null);
const viewportWidth = () => { const w = win(); return w && typeof w.innerWidth === "number" && w.innerWidth > 0 ? w.innerWidth : 1366; };
export function clampSidebarWidth(w, vw) {
  const max = Math.max(SIDEBAR_W.min, Math.min(SIDEBAR_W.max, vw - SIDEBAR_W.mainMin));
  return Math.round(Math.min(max, Math.max(SIDEBAR_W.min, w)));
}
function storedSidebarWidth() { try { const v = Number(localStorage.getItem(SIDEBAR_W_KEY)); return Number.isFinite(v) && v > 0 ? v : null; } catch { return null; } }

export const sidebarWidthStore = createStore({ width: null });
const RAIL_W = 320;
function mainBudget() {
  const vw = viewportWidth();
  if (vw < 1200 || typeof document === "undefined") return vw;
  const rail = document.querySelector(".shell > .u-rail, .shell > .side-panel");
  if (!rail) return vw;
  const w = Math.round(rail.getBoundingClientRect ? rail.getBoundingClientRect().width : 0) || RAIL_W;
  return vw - w;
}
function showSidebarWidth(w) {
  const root = document.documentElement;
  if (w == null) { root.style.removeProperty("--sidebar-w"); sidebarWidthStore.set({ width: null }); return null; }
  const v = clampSidebarWidth(w, mainBudget());
  root.style.setProperty("--sidebar-w", `${v}px`);
  sidebarWidthStore.set({ width: v });
  return v;
}
export function setSidebarWidth(w, save = false) {
  if (w == null) {
    try { localStorage.removeItem(SIDEBAR_W_KEY); } catch { /* this page only */ }
    return showSidebarWidth(null);
  }
  const v = showSidebarWidth(w);
  if (save) { try { localStorage.setItem(SIDEBAR_W_KEY, String(clampSidebarWidth(w, viewportWidth()))); } catch { /* this page only */ } }
  return v;
}
let activeDrag = null;
function applyKeptSidebarWidth() {
  if (narrow()) {
    if (activeDrag) activeDrag.end(false);
    showSidebarWidth(null);
    return;
  }
  if (activeDrag) return;
  const w = storedSidebarWidth();
  if (w != null) showSidebarWidth(w);
}
const afterPaint = (fn) => (typeof requestAnimationFrame === "function" ? requestAnimationFrame(() => fn()) : setTimeout(fn, 0));

/** The separator on the sidebar's right edge: drag, ← → (16 px), Home / End, Enter or a double-click resets. */
export function SidebarResize({ watch = [] } = {}) {
  const { width } = useStore(sidebarWidthStore);
  useLayoutEffect(() => {
    applyKeptSidebarWidth();
    const again = () => afterPaint(applyKeptSidebarWidth);
    const offs = [navStore.subscribe(again), ...watch.map((sub) => sub(again))];
    const w = win();
    if (w && typeof w.addEventListener === "function") w.addEventListener("resize", applyKeptSidebarWidth);
    return () => {
      for (const off of offs) if (typeof off === "function") off();
      if (w && typeof w.removeEventListener === "function") w.removeEventListener("resize", applyKeptSidebarWidth);
      if (activeDrag) activeDrag.end(false);
    };
  }, []);
  const now = width ?? SIDEBAR_W.def;
  const onKey = (e) => {
    const cur = sidebarWidthStore.get().width ?? SIDEBAR_W.def;
    if (e.key === "ArrowRight") setSidebarWidth(cur + SIDEBAR_W.step, true);
    else if (e.key === "ArrowLeft") setSidebarWidth(cur - SIDEBAR_W.step, true);
    else if (e.key === "Home") setSidebarWidth(SIDEBAR_W.min, true);
    else if (e.key === "End") setSidebarWidth(SIDEBAR_W.max, true);
    else if (e.key === "Enter") setSidebarWidth(null);
    else return;
    e.preventDefault();
  };
  const onDown = (e) => {
    if (e.button !== 0 || activeDrag || narrow()) return;
    e.preventDefault();
    const handle = e.currentTarget, pointerId = e.pointerId;
    const before = sidebarWidthStore.get().width;
    let chosen = null;
    const left = handle.parentElement ? handle.parentElement.getBoundingClientRect().left : 0;
    const mine = {};
    const own = (ev) => activeDrag === mine && (ev.pointerId === undefined || ev.pointerId === pointerId);
    const move = (ev) => { if (own(ev)) { chosen = ev.clientX - left; showSidebarWidth(chosen); } };
    const up = (ev) => { if (own(ev)) mine.end(true); };
    const cancel = (ev) => { if (own(ev)) mine.end(false); };
    mine.end = (commit) => {
      if (activeDrag !== mine) return;
      activeDrag = null;
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", cancel);
      handle.removeEventListener("lostpointercapture", cancel);
      handle.classList.remove("dragging");
      document.body.classList.remove("side-resizing");
      try { handle.releasePointerCapture(pointerId); } catch { /* not held */ }
      if (commit && chosen != null) setSidebarWidth(chosen, true);
      else showSidebarWidth(before);
    };
    activeDrag = mine;
    try { handle.setPointerCapture(pointerId); } catch { /* the move still works while over the handle */ }
    handle.classList.add("dragging");
    document.body.classList.add("side-resizing");
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", cancel);
    handle.addEventListener("lostpointercapture", cancel);
  };
  return html`<div data-trust="navigation" class="side-resize" role="separator" aria-orientation="vertical" tabindex="0" aria-controls="sidebar"
    aria-label=${t("app.resizeSidebar")} title=${t("app.resizeSidebarHint")} aria-valuemin=${String(SIDEBAR_W.min)}
    aria-valuemax=${String(clampSidebarWidth(Infinity, mainBudget()))} aria-valuenow=${String(now)}
    onKeyDown=${onKey} onPointerDown=${onDown} ondblclick=${() => setSidebarWidth(null)}></div>`;
}

export function retryable(load) {
  let pending = null, attempt = 0;
  return () => (pending ??= load(attempt++).catch((err) => { pending = null; throw err; }));
}

/** M-5374: what every Outlet shows while a panel's module is on its way (the app shell's: the panel's own title, and the wait in words). */
let panelLoading = null;
export function setPanelLoading(Component) { panelLoading = Component; }

/** Shows the panel for the route, loading its module the first time; Retry is a real new attempt. */
export function Outlet({ route, seq, panels, loading = null }) {
  const [attempt, setAttempt] = useState(0);
  const [, force] = useState(0);
  const entry = route ? panels.get(route.panel) : null;
  useEffect(() => {
    if (!entry || entry.Component) return;
    let current = true;
    if (!entry.loading) {
      entry.error = null;
      entry.loading = entry.load().then(C => { entry.Component = C; entry.error = null; }, err => { entry.error = err; }).finally(() => { entry.loading = null; });
      force(n => n + 1);
    }
    entry.loading.then(() => { if (current) force(n => n + 1); });
    return () => { current = false; };
  }, [entry, seq, attempt]);
  if (!route) return html`<div class="panel"><${ErrorState} message=${t("app.loadFailed")} /></div>`;
  if (entry && entry.error && !entry.loading) return html`<div class="panel">${isStaleModuleError(entry.error) ? html`<${StaleTabPrompt} />`
    : html`<${ErrorState} onRetry=${() => setAttempt(n => n + 1)} />`}</div>`;
  if (!entry || !entry.Component) return loading ?? (panelLoading ? html`<${panelLoading} route=${route} />` : html`<div class="panel"><${Skeleton} lines=${4} say=${true} /></div>`);
  const C = entry.Component;
  return html`<${C} route=${route} navKey=${`${routeKey(route)}|${seq}|${lang()}`} />`;
}
