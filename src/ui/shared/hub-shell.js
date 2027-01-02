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
import * as kbMove from "./keyboard-move.js";
const beginKbSlide = (token) => kbMove.beginKbSlide?.(token);
const endKbSlide = (token) => kbMove.endKbSlide?.(token);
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
    const DOWN_HOLD_MS = 300, FOLLOW_MS = 800, STALE_MS = 700, KB_SEEN = "agend_kb_px", IME_GROW_HOLD_MS = 2000, NUDGE_PX = 12, CLOSE_MS = 200, TAP_MS = 350;
    const coarse = () => typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
    let raf = 0, followUntil = 0, fitH = 0, fitTop = 0, fitW = -1, moveSince = 0, moveTimer = 0;
    let tapAt = 0, tapOn = null, tapTimer = 0, tapQueue = [];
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
    // S-1616: as app-shell.js (M-5944): no scroll while an IME composes, which can cost iOS its candidates. What it would have
    // undone is done once the composition is over.
    let deferredFit = false;
    const isComposingNow = () => !!composing && composing.isConnected !== false && document.activeElement === composing;
    const unpan = (top) => { top = Math.max(top || 0, Math.round(Number(window.scrollY) || 0)); if (isComposingNow()) { if (top > 0) deferredFit = true; return; } if (top > 0 && typeof window.scrollTo === "function") { try { window.scrollTo(0, 0); } catch { /* ignored */ } } };
    const closeSlide = Symbol("kb-hub-close"), openSlide = Symbol("kb-hub-open");
    const CLOSE_SETTLE_MS = 16, CLOSE_MOVE_GRACE_MS = 34, CLOSE_MAX_MS = FOLLOW_MS, OPEN_MS = 600;
    let focusedChat = null, closeStart = 0, closeSettledAt = 0, openingUntil = 0, noKbField = null;
    const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    const composerChatOf = (el) => el?.closest?.(".composer-box")?.closest?.(".hub-chat") ?? null;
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
      if (root.current?.hasAttribute?.("data-kb-opening")) opening(root.current, false);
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
    const PAD_CONTROL = "button, select, a, label, summary, [contenteditable], [role='button'], [role='link'], [tabindex], .cmd-card, .pending-files, .reply-bar";
    const pressField = (target) => {
      if (isTextEntry(target)) return target;
      if (!target?.matches?.("[data-composer-focus]")) return null;
      const dock = target.closest?.(".hub-dock, .dock");
      if (!dock) return null;
      const control = target.closest?.(PAD_CONTROL);
      if (control && dock.contains?.(control)) return null;
      return dock.querySelector?.(".composer-box .composer textarea") ?? dock.querySelector?.(".composer-box textarea") ?? null;
    };
    const startPushOpening = (field) => {
      if (!coarse() || !unzoomed() || !field || field === noKbField || shellStore.get().keyboard || (leaving && closeStart > 0)) return;
      if (leaving && !closeStart) leaving = false;
      const chat = composerChatOf(field), el = root.current;
      if (!chat || !el) return;
      if (el.hasAttribute?.("data-kb-opening") && focusedChat === chat) { openingUntil = now() + OPEN_MS; return; }
      syncComposerFocus(field);
      const sc = chat.querySelector?.(".scroller");
      const prevTop = sc ? sc.scrollTop : 0;
      const wasBottom = sc && sc.scrollHeight > sc.clientHeight && sc.scrollHeight - prevTop - sc.clientHeight <= 2;
      openingUntil = now() + OPEN_MS;
      opening(el, true);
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
    const kbLeft = (el, on) => { if (el?.setAttribute) { if (on) el.setAttribute("data-kb-left", fitH > 500 ? "tall" : ""); else el.removeAttribute("data-kb-left"); } };
    const unfit = (el) => { if (el?.style) { el.style.removeProperty("height"); el.style.removeProperty("transform"); el.style.removeProperty("--view-h"); } closing(el, false); opening(el, false); kbLeft(el, false); closingUntil = 0; closeStart = 0; closeSettledAt = 0; openingUntil = 0; noKbField = null; deferredFit = false; };
    const fit = () => {
      const el = root.current;
      if (!el?.style || tapHeld()) return;
      const typingNow = coarse() && isTextEntry(document.activeElement);
      const on = coarse() && (shellStore.get().keyboard || typingNow || now() < followUntil || now() < openingUntil || now() < closingUntil) && unzoomed();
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
      if (gone && !closeStart && tallest - fitH > KEYBOARD_MIN_PX) {
        closeStart = now(); closeSettledAt = 0; closingUntil = closeStart + CLOSE_MS;
      }
      if (closeStart > 0) {
        if (reducedMotion()) { closeStart = 0; closeSettledAt = 0; closingUntil = 0; }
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
      closing(el, now() < closingUntil);
      const kbReady = shellStore.get().keyboard && (!el.classList || el.classList.contains("kb-open"));
      const wantOpening = !left && !kbReady && !!focusedChat && now() < openingUntil;
      if (!wantOpening && openingUntil > 0) {
        const revert = !shellStore.get().keyboard && !left && focusedChat;
        const sc = revert ? focusedChat.querySelector?.(".scroller") : null;
        const prevTop = sc ? sc.scrollTop : 0;
        const wasBottom = !!sc && sc.scrollHeight - prevTop - sc.clientHeight <= 2;
        openingUntil = 0;
        if (revert && isTextEntry(document.activeElement)) noKbField = document.activeElement;
        opening(el, false);
        if (revert) {
          refitSlimTextarea(focusedChat);
          if (sc) {
            const maxTop = Math.max(0, sc.scrollHeight - sc.clientHeight);
            if (wasBottom) sc.scrollTop = maxTop;
            else if (sc.scrollTop < Math.min(prevTop, maxTop)) sc.scrollTop = Math.min(prevTop, maxTop);
          }
        }
      } else opening(el, wantOpening);
      if (wantOpening && shellStore.get().keyboard && !kbReady) {
        Promise.resolve().then(() => Promise.resolve().then(() => {
          if (root.current?.hasAttribute?.("data-kb-opening") && root.current?.classList?.contains?.("kb-open")) fit();
        }));
      }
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
    let roomSince = 0, roomTimer = 0, roomBack = false, implicitComposing = false;
    const composingInput = (e) => !!e.isComposing && /^(insertCompositionText|deleteCompositionText|deleteContentBackward|deleteContentForward)$/.test(e.inputType || "");
    const imeOpen = () => {
      roomBack = false;
      if (!composing || composing.isConnected === false || document.activeElement !== composing) { roomSince = 0; implicitComposing = false; return false; }
      // A real reading ends the stand-in (M-4054) here too: left on, it stood where the keyboard had been (Prism #6142). With no
      // reading at all the stand-in is what the shell shows, and that is no room back.
      if (Math.round(vv.width) === width && tallest - vv.height > KEYBOARD_MIN_PX) turned = false;
      if (!fitH || Math.round(vv.width) !== fitW || !(viewHeight(true) - fitH > KEYBOARD_MIN_PX)) { roomSince = 0; return true; }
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
      if (up) noKbField = null;
      if (up !== was) shellStore.set({ keyboard: up });
      fit();
    };
    let taking = false, took = false;
    const tapped = (e) => {
      if (coarse() && (e?.pointerType === "touch" || e?.pointerType === "pen")) { tapAt = now(); tapOn = e.target; }
      took = false;
    };
    const flushTap = () => {
      if (tapTimer && typeof clearTimeout === "function") clearTimeout(tapTimer);
      tapTimer = 0; tapAt = 0;
      const queue = tapQueue; tapQueue = [];
      for (const run of queue) run();
    };
    const untapped = () => { tapAt = 0; if (!shellStore.get().keyboard) { clearOpening(); syncComposerFocus(document.activeElement); } if (tapQueue.length) flushTap(); };
    // M-6019 P1: match app-shell.js pressed() on Hub composer touch mousedown (focus with preventScroll + pre-rise slim).
    const pressed = (e) => {
      const field = pressField(e?.target);
      if (field && openingUntil > 0 && now() >= openingUntil && !shellStore.get().keyboard && document.activeElement === field) { noKbField = field; clearOpening(); }
      if (!coarse() || !field || field.disabled || !isTextEntry(field) || !field.closest?.(".composer-box") || field === noKbField || String(field.value ?? "").length > 0 || isComposingNow() || shellStore.get().keyboard || now() < openingUntil || !(tapAt && now() - tapAt < TAP_MS)) return;
      e.preventDefault?.(); took = true;
      const had = document.activeElement === field;
      taking = true;
      try { if (had) field.blur(); } finally { taking = false; }
      field.focus({ preventScroll: true });
      if (!had) try { const n = String(field.value ?? "").length; field.setSelectionRange?.(n, n); } catch { /* a field with no caret to set */ }
      leaving = false; startPushOpening(field);
    };
    const clicked = (e) => {
      if (took) { took = false; e?.stopPropagation?.(); }
      else if (coarse() && !shellStore.get().keyboard && tapAt && now() - tapAt < TAP_MS && isTextEntry(document.activeElement) && pressField(e?.target) === document.activeElement) {
        startPushOpening(document.activeElement);
      }
      if (tapQueue.length && typeof setTimeout === "function") setTimeout(flushTap, 0); else tapAt = 0;
    };
    // M-5645: opening the drawer is that tap's click, so what the tap held is taken now, before the drawer is drawn: else its
    // first frame still went by the keyboard (a browser that moves the focus on the tap itself, before openDrawer can).
    let drawerOpen = shellStore.get().drawer;
    const offDrawer = shellStore.subscribe((s) => { const opened = s.drawer && !drawerOpen; drawerOpen = s.drawer; if (opened) { clearComposerFocus(); if (tapQueue.length) flushTap(); } });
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
      if (noKbField && document.activeElement !== noKbField) noKbField = null;
      if (e?.type === "focusin") syncComposerFocus(e.target, leaving);
      if (leaving) follow();
      check(); follow();
      if (e?.type !== "focusin") syncComposerFocus(e?.relatedTarget || document.activeElement, leaving);
    };
    const focusChanged = (e) => {
      if (taking) return;
      const toText = e?.type === "focusin" ? isTextEntry(e.target) : isTextEntry(e?.relatedTarget);
      if (toText) {
        const tappedFocus = e.type === "focusin" && tapAt && now() - tapAt < TAP_MS && composerChatOf(e.target) && pressField(tapOn) === e.target;
        if (tapQueue.length) flushTap();
        if (tappedFocus && !shellStore.get().keyboard) { leaving = false; startPushOpening(e.target); }
        focusTaken(e); return;
      }
      if (tapAt && now() - tapAt < TAP_MS && typeof setTimeout === "function") {
        tapQueue.push(() => focusTaken(e));
        if (!tapTimer) tapTimer = setTimeout(flushTap, TAP_MS);
        return;
      }
      focusTaken(e);
    };
    const start = (e) => { composing = (e && e.target) || document.activeElement || null; implicitComposing = false; };
    // S-1616, as app-shell.js (M-5944): a composition taken for over (imeOpen: the view read tall for a moment) whose keys still
    // come goes on, with no new compositionstart; and an IME that sends its keys is no room back.
    const beat = (e) => {
      if (e.type === "compositionupdate" || (e.type === "input" && composingInput(e))) {
        if (!composing && isTextEntry(e.target) && document.activeElement === e.target) { composing = e.target; implicitComposing = true; }
        if (composing) roomSince = 0;
      } else if (e.type === "input" && implicitComposing && e.target === composing) end();
    };
    const end = () => { composing = null; implicitComposing = false; composedAt = now(); check(); };
    syncComposerFocus(document.activeElement);
    check();
    vv.addEventListener("resize", check); vv.addEventListener("scroll", fit);
    document.addEventListener("focusin", focusChanged); document.addEventListener("focusout", focusChanged);
    document.addEventListener("pointerdown", tapped, true); document.addEventListener("pointerup", tapped, true);
    document.addEventListener("pointercancel", untapped, true); document.addEventListener("keydown", untapped, true);
    document.addEventListener("mousedown", pressed, true);
    document.addEventListener("click", clicked, true);
    document.addEventListener("compositionstart", start, true); document.addEventListener("compositionend", end, true);
    document.addEventListener("compositionupdate", beat, true); document.addEventListener("input", beat, true);
    return () => {
      document.removeEventListener("compositionupdate", beat, true); document.removeEventListener("input", beat, true);
      vv.removeEventListener("resize", check); vv.removeEventListener("scroll", fit);
      document.removeEventListener("focusin", focusChanged); document.removeEventListener("focusout", focusChanged);
      document.removeEventListener("pointerdown", tapped, true); document.removeEventListener("pointerup", tapped, true);
      document.removeEventListener("pointercancel", untapped, true); document.removeEventListener("keydown", untapped, true);
      document.removeEventListener("mousedown", pressed, true);
      document.removeEventListener("click", clicked, true);
      offDrawer();
      if (tapTimer && typeof clearTimeout === "function") clearTimeout(tapTimer);
      tapQueue = [];
      if (raf && typeof cancelAnimationFrame === "function") cancelAnimationFrame(raf);
      if (downTimer && typeof clearTimeout === "function") clearTimeout(downTimer);
      if (roomTimer && typeof clearTimeout === "function") clearTimeout(roomTimer);
      if (moveTimer && typeof clearTimeout === "function") clearTimeout(moveTimer);
      if (staleTimer && typeof clearTimeout === "function") clearTimeout(staleTimer);
      unfit(root.current); clearComposerFocus(); endKbSlide(closeSlide); endKbSlide(openSlide);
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
