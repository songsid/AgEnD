// Dedicated lightweight Hub workspace shell (M-4849 W2-9): zero Fleet-only imports.
import { html, useEffect, useLayoutEffect, useRef, useState } from "./app-html.js";
import { lang, onLang, register, setLang, t } from "./app-i18n.js";
import { navStore } from "./app-nav.js";
import { useStore } from "./app-store.js";
import { Icon } from "./ui-icons.js";
import { Toasts } from "./ui-toast.js";
import { ConfirmHost } from "./ui-confirm.js";
import { reloadPage, showCarriedNotice } from "./page-reload.js";
import { createBuildWatch, hubBuildStore, isNewBuild, ownBuild } from "./hub-build.js";
import { initSettingsContentWidth } from "./settings-width.js";
import * as paneContext from "./app-ctx.js";
import {
  Outlet, SidebarResize, closeDialog, closeDrawer, isMacLike, narrow, openDrawer, retryable,
  searchShortcut, setTitle, shellStore, showDialog, toggleSidebar,
} from "./shell-core.js";

export {
  Outlet, closeDialog, closeDrawer, isMacLike, openDrawer, retryable,
  searchShortcut, setTitle, shellStore, showDialog, toggleSidebar,
};

/** Hub-only theme (system/light/dark) and language selector — no Fleet themes or instance-nav stores. */
export function DevicePrefs({ labels = false, fields = ["theme", "language"] } = {}) {
  const [theme, setTheme] = useState(typeof AgendTheme !== "undefined" ? AgendTheme.get() : "system");
  const [l, setL] = useState(lang());
  useEffect(() => globalThis.AgendTheme?.onChange?.((value) => setTheme(value)), []);
  useEffect(() => onLang(setL), []);
  const shows = (field) => fields.includes(field);
  return html`<div class=${`prefs${labels ? " labelled" : ""}`} data-unsaved="false">
    ${shows("theme") ? html`<label class="pref"><${Icon} name="sun" size=${16} /><span class=${labels ? "pref-label" : "sr-only"}>${t("app.theme")}</span>
      <select id=${labels ? "pref-theme" : undefined} value=${theme} aria-label=${t("app.theme")} onChange=${(e) => { const value = e.target.value; setTheme(value); if (typeof AgendTheme !== "undefined") AgendTheme.set(value); }}>
        <option value="system">${t("app.themeSystem")}</option><option value="light">${t("app.themeLight")}</option><option value="dark">${t("app.themeDark")}</option></select></label>` : null}
    ${shows("language") ? html`<label class="pref"><${Icon} name="globe" size=${16} /><span class=${labels ? "pref-label" : "sr-only"}>${t("app.language")}</span>
      <select id=${labels ? "pref-lang" : undefined} value=${l} aria-label=${t("app.language")} onChange=${(e) => { setL(e.target.value); setLang(e.target.value); }}>
        <option value="en">English</option><option value="zh-TW">中文</option></select></label>` : null}
  </div>`;
}

export function PanelHeader({ title, sub, children, headingRef, nav, notice, pageControls, pageActions, back = null }) {
  const shell = useStore(shellStore);
  const pane = paneContext.usePane?.();
  if (pane?.Header) return html`<${pane.Header} title=${title} sub=${sub} headingRef=${headingRef} nav=${nav} notice=${notice}
    pageControls=${pageControls} pageActions=${pageActions} />`;
  return html`<header data-trust="header" class=${`panel-head${shell.collapsed ? " collapsed" : ""}`}>
    ${back && narrow() ? html`<a id="sbOpen" class="icon-btn sb-open sb-back sb-up" href=${back.href} aria-label=${back.label} title=${back.label}
      ><${Icon} name="menu" cls="ic-menu" /><${Icon} name="back" cls="ic-back" /></a>`
    : html`<button type="button" id="sbOpen" class="icon-btn sb-open" onClick=${() => (narrow() ? openDrawer() : toggleSidebar())}
      aria-label=${narrow() ? t("app.openMenu") : t("app.expand")}
      title=${narrow() ? t("app.openMenu") : t("app.expand")} aria-controls="sidebar" aria-expanded=${shell.drawer ? "true" : "false"}><${Icon} name="menu" cls="ic-menu" /></button>`}
    <div class="panel-title"><h1 ref=${headingRef} tabindex="-1">${title}</h1>${sub ? html`<div class="panel-sub">${sub}</div>` : null}</div>
    ${nav || null}
    <div class="panel-actions">${children}</div>
    ${notice || null}
  </header>`;
}
PanelHeader.workspaceVersion = 1;

function HubSidebar({ route, hubModule }) {
  const name = String(document.body?.dataset?.hubName || "").trim();
  const tab = route && route.panel === "hub" ? route.tab : "ask";
  const row = (key, href, icon) => html`<a class=${`side-row${tab === key ? " active" : ""}`} href=${href}
    aria-current=${tab === key ? "page" : undefined} onClick=${closeDrawer}><${Icon} name=${icon} /><span class="grow">${t(`hubShell.${key}`)}</span></a>`;
  const mod = hubModule;
  const side = mod?.HubSide ? html`<${mod.HubSide} onPick=${closeDrawer} />`
    : mod?.HubNav ? html`<nav data-trust="navigation" class="side-nav hub-side-nav" aria-label=${t("app.menu")}><${mod.HubNav} onPick=${closeDrawer} /></nav>`
    : html`<nav data-trust="navigation" class="side-nav" aria-label=${t("app.menu")}>${row("ask", "/ui/hub", "chat")}${row("admin", "/ui/hub/admin", "key")}</nav>`;
  const foot = mod?.HubFoot ? html`<${mod.HubFoot} />` : mod?.HubSessionMenu ? html`<${mod.HubSessionMenu} />` : null;
  return html`<aside id="sidebar" class="sidebar" aria-label=${t("app.menu")}>
    <div class="side-head" data-trust="navigation">
      <span class="side-brand"><span class="side-brand-line"><a class="brand" href="/ui/hub" onClick=${closeDrawer}>${t("hubShell.brand")}</a><span class="tag warn hub-preview-tag">${t("hubShell.preview")}</span></span>${name ? html`<small class="side-brand-name" title=${name}>${name}</small>` : null}</span>
      <button type="button" class="icon-btn side-collapse" onClick=${toggleSidebar} aria-label=${narrow() ? t("app.closeMenu") : t("app.collapse")} title=${narrow() ? t("app.closeMenu") : t("app.collapse")} aria-controls="sidebar"><${Icon} name=${narrow() ? "close" : "sidebar"} /></button>
    </div>
    ${side}
    <div class="side-foot" data-trust="navigation">${foot}</div>
    <${SidebarResize} />
  </aside>`;
}

const KEYBOARD_MIN_PX = 150;
const keyboardUp = (height, tallest, typing) => !!typing && tallest - height > KEYBOARD_MIN_PX;
const NOT_TYPED = /^(button|checkbox|radio|range|color|file|submit|reset|image|hidden)$/i;
function isTextEntry(el) {
  if (!el || !el.tagName) return false;
  const tag = String(el.tagName).toUpperCase();
  if (tag === "TEXTAREA") return !el.readOnly && !el.disabled;
  if (tag === "INPUT") return !NOT_TYPED.test(el.type || "text") && !el.readOnly && !el.disabled;
  return el.isContentEditable === true;
}

/** Mobile virtual-keyboard viewport fitting (parity with app-shell.js Shell for Hub composers on iOS/Android). */
function useKeyboardFit(root) {
  useEffect(() => {
    const vv = typeof window !== "undefined" ? window.visualViewport : null;
    if (!vv || typeof document === "undefined") return undefined;
    let width = -1, tallest = 0, held = false, lowest = 0, upLowest = 0, composing = null, downSince = 0, downTimer = 0;
    const DOWN_HOLD_MS = 300, FOLLOW_MS = 800, STALE_MS = 700, KB_SEEN = "agend_kb_px", IME_GROW_HOLD_MS = 2000, NUDGE_PX = 12, CLOSE_MS = 320, TAP_MS = 350;
    const coarse = () => typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
    let raf = 0, followUntil = 0, fitH = 0, fitTop = 0, fitW = -1, moveSince = 0, moveTimer = 0;
    let tapAt = 0, tapTimer = 0, tapQueue = [];
    const tapHeld = () => tapQueue.length > 0 && !isTextEntry(document.activeElement);
    let turned = false, focusedAt = 0, staleTimer = 0, facing = "", learned = null, settledKb = null, pendingKb = null;
    let composedAt = -Infinity, pendH = 0, pendTop = 0, leaving = false, closingUntil = 0;
    const ios = () => typeof navigator !== "undefined" && (/iP(hone|ad|od)/.test(navigator.userAgent || "") || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));
    const standalone = () => (typeof navigator !== "undefined" && navigator.standalone === true)
      || (typeof matchMedia === "function" && matchMedia("(display-mode: standalone)").matches);
    const affected = () => ios() && standalone();
    const unzoomed = () => Math.abs((Number(vv.scale) || 1) - 1) < 0.01;
    const orientation = () => (vv.width > tallest ? "landscape" : "portrait");
    const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
    const frame = typeof requestAnimationFrame === "function" ? requestAnimationFrame : null;
    const kbLearned = () => {
      if (learned) return learned;
      try { const v = JSON.parse(localStorage.getItem(KB_SEEN) || "{}"); learned = v && typeof v === "object" ? { ...v } : {}; } catch { learned = {}; }
      return learned;
    };
    const noteKb = (key, px) => {
      const t0 = now();
      if (pendingKb && t0 - pendingKb.since >= DOWN_HOLD_MS) settledKb = { key: pendingKb.key, px: pendingKb.px };
      if (!pendingKb || pendingKb.key !== key || Math.abs(pendingKb.px - px) > NUDGE_PX) pendingKb = { key, px, since: t0 };
    };
    const retireKb = () => {
      if (pendingKb && now() - pendingKb.since >= DOWN_HOLD_MS) settledKb = { key: pendingKb.key, px: pendingKb.px };
      pendingKb = null;
    };
    const keepKb = () => {
      if (pendingKb && now() - pendingKb.since >= DOWN_HOLD_MS) settledKb = { key: pendingKb.key, px: pendingKb.px };
      const last = settledKb; settledKb = null; pendingKb = null;
      if (!last || Number(kbLearned()[last.key]) === last.px) return;
      learned[last.key] = last.px;
      try { localStorage.setItem(KB_SEEN, JSON.stringify(learned)); } catch { /* ignored */ }
    };
    const typingOn = (typing) => typing || (focusedAt > 0 && !leaving);
    const unreported = (typing) => turned && typingOn(typing) && !held && tallest > 2 * KEYBOARD_MIN_PX && focusedAt > 0 && now() - focusedAt >= STALE_MS
      && coarse() && unzoomed() && affected() && tallest - vv.height <= KEYBOARD_MIN_PX;
    const viewHeight = (typing) => {
      if (!unreported(typing)) return vv.height;
      const seen = Number(kbLearned()[orientation()]);
      const kb = seen > KEYBOARD_MIN_PX && seen < tallest * 0.75 ? seen : Math.round(tallest * (orientation() === "landscape" ? 0.6 : 0.43));
      return Math.max(tallest - kb, Math.round(tallest / 4));
    };
    // S-1616 (iPhone, 注音, the Hub's one-to-one chat): as app-shell.js (M-5944): a scroll while an IME composes makes iOS drop
    // its candidates. What it would have undone is done once the composition is over.
    let deferredFit = false;
    const isComposingNow = () => !!composing && composing.isConnected !== false && document.activeElement === composing;
    const visible = () => document.visibilityState !== "hidden";
    const unpan = (top) => { if (isComposingNow()) { if (top > 0) deferredFit = true; return; } if (top > 0 && typeof window.scrollTo === "function") { try { window.scrollTo(0, 0); } catch { /* ignored */ } } };
    const closing = (el, on) => { if (el?.setAttribute) { if (on) el.setAttribute("data-kb-closing", ""); else el.removeAttribute("data-kb-closing"); } };
    // M-5645: from leaving the field until the follow window ends, the drawer takes the shell's height too (app.css): iOS sizes
    // the page itself, and so anything fixed to it, short until the keyboard has gone. "tall": the shell is no short screen
    // then (app.css's max-height: 500px), whatever that page height says.
    const kbLeft = (el, on) => { if (el?.setAttribute) { if (on) el.setAttribute("data-kb-left", fitH > 500 ? "tall" : ""); else el.removeAttribute("data-kb-left"); } };
    const unfit = (el) => { if (el?.style) { el.style.removeProperty("height"); el.style.removeProperty("transform"); el.style.removeProperty("--view-h"); } closing(el, false); kbLeft(el, false); closingUntil = 0; deferredFit = false; };
    const fit = () => {
      const el = root.current;
      if (!el?.style || tapHeld()) return;
      const typingNow = coarse() && isTextEntry(document.activeElement);
      const on = coarse() && (shellStore.get().keyboard || typingNow || now() < followUntil) && unzoomed();
      if (!on) { unfit(el); fitH = 0; fitTop = 0; fitW = -1; moveSince = 0; return; }
      const composingNow = isComposingNow();
      const seen = Math.round(viewHeight(typingNow)), top = Math.max(0, Math.round(Number(vv.offsetTop) || 0)), w = Math.round(vv.width);
      const h = composingNow && fitH && w === fitW && seen > fitH ? fitH : seen;
      const settled = fitH && typingNow && w === fitW && now() >= followUntil;
      if (settled && !(deferredFit && !composingNow) && Math.abs(h - fitH) <= NUDGE_PX && Math.abs(top - fitTop) <= NUDGE_PX) { moveSince = 0; return; }
      if (settled && (h !== fitH || top !== fitTop) && !(fitH - h > KEYBOARD_MIN_PX) && !(top - fitTop > KEYBOARD_MIN_PX)) {
        if (!moveSince || Math.abs(h - pendH) > NUDGE_PX || Math.abs(top - pendTop) > NUDGE_PX) { moveSince = now(); pendH = h; pendTop = top; }
        const holdLeft = DOWN_HOLD_MS - (now() - moveSince);
        const growWait = h > fitH && h - fitH <= KEYBOARD_MIN_PX ? composedAt + IME_GROW_HOLD_MS - now() : 0;
        if (holdLeft > 0 || growWait > 0) {
          if (holdLeft <= 0 && Math.abs(top - fitTop) > NUDGE_PX) { fitTop = top; unpan(top); }
          const left = holdLeft > 0 ? holdLeft : growWait;
          if (!moveTimer && typeof setTimeout === "function") moveTimer = setTimeout(() => { moveTimer = 0; fit(); }, left + 20);
          return;
        }
      }
      moveSince = 0;
      if (!composingNow) deferredFit = false;
      const pending = downSince && now() - downSince < DOWN_HOLD_MS && fitH;
      const left = leaving && !typingNow && !composingNow;
      const gone = left && tallest > h;
      if (gone && !(now() < closingUntil) && tallest - fitH > KEYBOARD_MIN_PX) closingUntil = now() + CLOSE_MS;
      fitH = gone ? tallest : left ? h : pending ? fitH : h;
      fitTop = top; fitW = w;
      closing(el, now() < closingUntil);
      kbLeft(el, left);
      el.style.setProperty("height", `${fitH}px`);
      el.style.setProperty("--view-h", `${fitH}px`);
      el.style.removeProperty("transform");
      unpan(top);
    };
    const follow = () => {
      if (!frame || !coarse()) return;
      followUntil = now() + FOLLOW_MS;
      if (raf) return;
      // M-4937: keep one trailing cleanup frame if check() straddles followUntil.
      const step = () => { raf = 0; const active = now() < followUntil; check(); if (active || now() < followUntil) raf = frame(step); };
      raf = frame(step);
    };
    // M-5877: as app-shell.js: a composition iOS dropped without its end stops holding once the keyboard has gone.
    let roomSince = 0, roomTimer = 0, roomBack = false, composingAt = -Infinity, implicitComposing = false;
    const composingInput = (e) => !!e.isComposing && e.inputType !== "insertFromComposition" && /^(insertCompositionText|deleteCompositionText|deleteContentBackward|deleteContentForward)$/.test(e.inputType || "");
    const imeOpen = () => {
      roomBack = false;
      if (!composing || composing.isConnected === false || document.activeElement !== composing) { roomSince = 0; implicitComposing = false; return false; }
      // A real reading ends the stand-in (M-4054) here too: left on, it stood where the keyboard had been (Prism #6142). With no
      // reading at all the stand-in is what the shell shows, and that is no room back.
      if (Math.round(vv.width) === width && tallest - vv.height > KEYBOARD_MIN_PX) turned = false;
      if (!fitH || Math.round(vv.width) !== fitW || !(viewHeight(true) - fitH > KEYBOARD_MIN_PX)) { roomSince = 0; return true; }
      // M-5944, as app-shell.js: an IME that still sends its keys is still there, whatever the view says for a moment.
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
      composing = null; implicitComposing = false;
      const typing = coarse() && isTextEntry(document.activeElement);
      const w = Math.round(vv.width), h = vv.height;
      if (w !== width) {
        held = !roomBack && width !== -1 && typing && shellStore.get().keyboard;   // not when turned mid-composition and the keyboard is seen gone
        const face = vv.width > vv.height ? "landscape" : "portrait";
        if (facing && face !== facing && unzoomed() && !typing) turned = true;
        facing = face; width = w; tallest = 0; lowest = h;
      }
      if (!held) tallest = Math.max(tallest, window.innerHeight || 0, typing ? 0 : h);
      const reading = typing && tallest > 0 && tallest - h > KEYBOARD_MIN_PX;
      if (reading) turned = false;
      if (reading && affected() && unzoomed()) noteKb(orientation(), Math.round(tallest - h)); else retireKb();
      const shown = viewHeight(typing);
      if (held) {
        lowest = Math.min(lowest, h);
        if (!typing || h - lowest > KEYBOARD_MIN_PX) held = false;
      }
      const was = shellStore.get().keyboard;
      let up = held || keyboardUp(shown, tallest, typing || unreported(typing));
      if (!up && was && typing && h - upLowest <= KEYBOARD_MIN_PX) up = true;
      if (!up && was && typing) {
        if (!downSince) downSince = now();
        if (now() - downSince < DOWN_HOLD_MS) {
          up = true;
          if (!downTimer && typeof setTimeout === "function") downTimer = setTimeout(() => { downTimer = 0; check(); }, DOWN_HOLD_MS + 20);
        }
      } else downSince = 0;
      upLowest = up ? (was ? Math.min(upLowest, h) : h) : 0;
      if (up !== was) shellStore.set({ keyboard: up });
      fit();
    };
    const tapped = (e) => { if (coarse() && (e?.pointerType === "touch" || e?.pointerType === "pen")) tapAt = now(); };
    const flushTap = () => {
      if (tapTimer && typeof clearTimeout === "function") clearTimeout(tapTimer);
      tapTimer = 0; tapAt = 0;
      const queue = tapQueue; tapQueue = [];
      for (const run of queue) run();
    };
    const untapped = () => { tapAt = 0; if (tapQueue.length) flushTap(); };
    const clicked = () => { if (tapQueue.length && typeof setTimeout === "function") setTimeout(flushTap, 0); else tapAt = 0; };
    // M-5645: opening the drawer is that tap's click, so what the tap held is taken now, before the drawer is drawn: else its
    // first frame still went by the keyboard (a browser that moves the focus on the tap itself, before openDrawer can).
    let drawerOpen = shellStore.get().drawer;
    const offDrawer = shellStore.subscribe((s) => { const opened = s.drawer && !drawerOpen; drawerOpen = s.drawer; if (opened && tapQueue.length) flushTap(); });
    const focusTaken = (e) => {
      // M-5645: a tap can give the focus to something that is no text field right after the box lost it (WebKit: the tapped
      // button). The keyboard is still going then: the full height set a moment ago stays.
      const still = leaving && e?.type === "focusin" && !isTextEntry(e.target) && now() < followUntil;
      leaving = e?.type === "focusout" && !isTextEntry(e.relatedTarget);
      if (still) leaving = true;
      if (e?.type === "focusin" && isTextEntry(e.target)) {
        if (!(focusedAt > 0 && now() - focusedAt >= STALE_MS)) focusedAt = now();
        if (staleTimer && typeof clearTimeout === "function") clearTimeout(staleTimer);
        if (typeof setTimeout === "function") staleTimer = setTimeout(() => { staleTimer = 0; check(); }, STALE_MS + 20);
      } else if (leaving) { focusedAt = 0; turned = false; keepKb(); }
      // M-5645: leaving, the follow window opens before the fit: the full height is set now. After it, the fit still saw no
      // reason to set one, and for one frame the page's own height stood there, on iOS still a keyboard short.
      if (leaving) follow();
      check(); follow();
    };
    const focusChanged = (e) => {
      const toText = e?.type === "focusin" ? isTextEntry(e.target) : isTextEntry(e?.relatedTarget);
      if (toText) { if (tapQueue.length) flushTap(); focusTaken(e); return; }
      if (tapAt && now() - tapAt < TAP_MS && typeof setTimeout === "function") {
        tapQueue.push(() => focusTaken(e));
        if (!tapTimer) tapTimer = setTimeout(flushTap, TAP_MS);
        return;
      }
      focusTaken(e);
    };
    // S-1616 (the user, iPhone, both home-screen apps, 注音): left with a chat's message box focused (its keyboard up, or never
    // raised: a chat opened gives its box the focus) and back while the other app's keyboard was up, the app showed no
    // candidates above the keyboard, in any chat, until it was closed and opened again. The box is let go as the page is left,
    // or on the way back if that came too late; the draft stays, and iOS shows no keyboard on the way back anyway. Any
    // text field alike, but not one that saves what is typed when it loses the focus (data-saves-on-blur).
    const letGo = () => { const el = document.activeElement; if (affected() && isTextEntry(el) && !el.hasAttribute?.("data-saves-on-blur")) el.blur?.(); };
    // The first reading on the way back can still be short by the keyboard of the app that was left: measured again once that
    // has gone, as iOS may report nothing then.
    let backTimers = [];
    const stopBack = () => { if (typeof clearTimeout === "function") backTimers.forEach((h) => clearTimeout(h)); backTimers = []; };
    // S-1616: the way back to the page (the app switcher, another home-screen app), as app-shell.js (M-5152): iOS shows no
    // keyboard then, even with the box still focused, and may have ended a composition without telling. What was known of the
    // keyboard and the IME is dropped and the view measured afresh, so the next composition starts from what is on screen.
    const resync = (e) => {
      stopBack();
      if (e?.type !== "pageshow" || e.persisted) letGo();   // a first load's pageshow can come late, with someone typing already
      if (!visible()) return;
      turned = false; focusedAt = 0; held = false; downSince = 0; upLowest = 0; leaving = false; retireKb();
      composing = null; implicitComposing = false; composingAt = -Infinity; composedAt = -Infinity; moveSince = 0; roomSince = 0;
      if (staleTimer && typeof clearTimeout === "function") clearTimeout(staleTimer);
      staleTimer = 0; width = -1; facing = "";
      check();
      if (typeof setTimeout === "function") backTimers = [DOWN_HOLD_MS + 20, FOLLOW_MS + 20].map((ms) => setTimeout(check, ms));
    };
    const sized = () => check();
    // The window's focus can come with a text field focused and its keyboard really up: then measured, never reset.
    const refocused = (e) => (isTextEntry(document.activeElement) ? check() : resync(e));
    const start = (e) => { composing = (e && e.target) || document.activeElement || null; implicitComposing = false; composingAt = now(); roomSince = 0; };
    // M-5944: each key of the IME; and a composition iOS went on with, with no new compositionstart, counts from its first key.
    const beat = (e) => {
      if (e.type === "compositionupdate" || (e.type === "input" && composingInput(e))) {
        if (!composing && isTextEntry(e.target) && document.activeElement === e.target) { composing = e.target; implicitComposing = true; }
        if (composing) { composingAt = now(); roomSince = 0; }
      } else if (e.type === "input" && implicitComposing && e.target === composing) end();
    };
    const end = () => { composing = null; implicitComposing = false; composingAt = -Infinity; composedAt = now(); check(); };
    check();
    document.addEventListener("visibilitychange", resync);
    window.addEventListener("pagehide", letGo); window.addEventListener("pageshow", resync); window.addEventListener("focus", refocused); window.addEventListener("resize", sized);
    vv.addEventListener("resize", check); vv.addEventListener("scroll", fit);
    document.addEventListener("focusin", focusChanged); document.addEventListener("focusout", focusChanged);
    document.addEventListener("pointerdown", tapped, true); document.addEventListener("pointerup", tapped, true);
    document.addEventListener("pointercancel", untapped, true); document.addEventListener("keydown", untapped, true);
    document.addEventListener("click", clicked, true);
    document.addEventListener("compositionstart", start, true); document.addEventListener("compositionend", end, true);
    document.addEventListener("compositionupdate", beat, true); document.addEventListener("input", beat, true);
    return () => {
      document.removeEventListener("visibilitychange", resync);
      stopBack();
      window.removeEventListener("pagehide", letGo); window.removeEventListener("pageshow", resync); window.removeEventListener("focus", refocused); window.removeEventListener("resize", sized);
      document.removeEventListener("compositionupdate", beat, true); document.removeEventListener("input", beat, true);
      vv.removeEventListener("resize", check); vv.removeEventListener("scroll", fit);
      document.removeEventListener("focusin", focusChanged); document.removeEventListener("focusout", focusChanged);
      document.removeEventListener("pointerdown", tapped, true); document.removeEventListener("pointerup", tapped, true);
      document.removeEventListener("pointercancel", untapped, true); document.removeEventListener("keydown", untapped, true);
      document.removeEventListener("click", clicked, true);
      offDrawer();
      if (tapTimer && typeof clearTimeout === "function") clearTimeout(tapTimer);
      tapQueue = [];
      if (raf && typeof cancelAnimationFrame === "function") cancelAnimationFrame(raf);
      if (downTimer && typeof clearTimeout === "function") clearTimeout(downTimer);
      if (roomTimer && typeof clearTimeout === "function") clearTimeout(roomTimer);
      if (moveTimer && typeof clearTimeout === "function") clearTimeout(moveTimer);
      if (staleTimer && typeof clearTimeout === "function") clearTimeout(staleTimer);
      unfit(root.current);
      document.removeEventListener("compositionstart", start, true); document.removeEventListener("compositionend", end, true);
    };
  }, []);
}

register("hubBuild", {
  en: { updated: "The Hub has been updated. Reload to get the new version.", reload: "Reload" },
  "zh-TW": { updated: "Hub 已更新，請重新載入以使用新版。", reload: "重新載入" },
});
/** M-5831: this tab is on another build than the Hub: said until it reloads, by itself (hub-build.js) or here. */
export function HubBuildBar({ own = ownBuild }) {
  const { build } = useStore(hubBuildStore);
  const watch = useRef(null);
  useEffect(() => { const w = watch.current = createBuildWatch({ own }); return () => { w.stop(); watch.current = null; }; }, [own]);
  useEffect(() => { watch.current?.hear(build); }, [build, own]);
  if (!isNewBuild(build, own)) return null;
  return html`<div class="conn update-line hub-build-bar" data-trust="status" role="status">
    <div class="update-text"><span class="update-icon"><${Icon} name="refresh" size=${18} /></span><div class="update-words"><div class="update-title">${t("hubBuild.updated")}</div></div></div>
    <div class="update-actions"><button type="button" class="btn btn-sm btn-primary" onClick=${() => void reloadPage()}>${t("hubBuild.reload")}</button></div>
  </div>`;
}

export function HubShell({ panels, hubModule = null }) {
  const nav = useStore(navStore);
  const shell = useStore(shellStore);
  const root = useRef(null);
  useLayoutEffect(() => { initSettingsContentWidth(); }, []);
  useEffect(() => { showCarriedNotice(undefined, ownBuild); }, []);
  const [, relang] = useState(0);
  useEffect(() => onLang(() => relang(n => n + 1)), []);
  useEffect(() => { closeDrawer(); }, [nav.seq]);
  useKeyboardFit(root);
  const popout = shell.hubPopout === true;
  const cls = ["shell", popout ? "chat-popout" : "", shell.collapsed ? "sb-collapsed" : "", shell.drawer ? "sb-open" : "", shell.keyboard ? "kb-open" : ""].filter(Boolean).join(" ");
  return html`<div ref=${root} class=${cls}>
    <a data-trust="navigation" class="skip" href="#main">${t("app.skip")}</a>
    ${popout ? null : html`<${HubSidebar} route=${nav.route} hubModule=${hubModule} />`}
    <div class="scrim" onClick=${closeDrawer} aria-hidden="true"></div>
    <main id="main" class="main" tabindex="-1" inert=${shell.drawer && narrow() ? true : undefined}>
      <${HubBuildBar} />
      <${Outlet} route=${nav.route} seq=${nav.seq} panels=${panels} />
    </main>
    ${shell.dialog ? html`<${shell.dialog.Component} ...${shell.dialog.props} onClose=${closeDialog} />` : null}
    <${ConfirmHost} />
    <${Toasts} />
  </div>`;
}
HubShell.popoutVersion = 1;
