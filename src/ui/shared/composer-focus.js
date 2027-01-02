import { kbMoveStore } from "./keyboard-move.js";

// Padding is part of the input surface, not a selectable document text node.
// Leave controls and the textarea itself to the browser (selection, IME, menus).
export function focusComposerPadding(event, field) {
  if (!field || field.disabled || event.defaultPrevented || event.isPrimary === false || event.button > 0) return;
  // A touch drag must keep scrolling. Only its eventual click focuses; a pan has none.
  if (event.type === "pointerdown" && event.pointerType && event.pointerType !== "mouse") return;
  const control = event.target?.closest?.("textarea, input, button, select, a, label, summary, [contenteditable], [role='button'], [role='link'], [tabindex], .cmd-card, .pending-files, .reply-bar");
  // The shell's focusable main ancestor is outside this strip, not a control in it.
  if (control && (!event.currentTarget || event.currentTarget.contains(control))) return;
  // Eligibility belongs to this exact painted background, never to its descendants. Popups may be
  // inside the strip without being native controls or having any ARIA role; leave all of them alone.
  if (!event.target?.matches?.("[data-composer-focus]")) return;
  event.preventDefault();
  // M-5944: never clear selection or re-focus while this field is already focused (cancels active iOS IME composition).
  if (field.ownerDocument?.activeElement === field) return;
  field.ownerDocument?.getSelection?.()?.removeAllRanges();
  // M-5923 / M-6019 P1: don't let iOS pan the page on a padding tap in box, chat, or push modes (only native keeps browser pan).
  field.focus(kbMoveStore.get().mode !== "native" ? { preventScroll: true } : undefined);
}

// This listener belongs to the reserved dock strip, never the message list.
export function focusComposerStrip(event) {
  focusComposerPadding(event, event.currentTarget?.querySelector(".composer-box .composer textarea"));
}

// M-6012 (user 01-02 + Cairn §3): on a phone with the keyboard open, a single stationary tap on blank thread space
// (scroller/thread background, gutters, gaps between bubbles, empty-state background) keeps the active composer focused.
// Tapping any message bubble (.msg, including timestamps, quote chips, nested SVGs) or interactive control behaves as before.
const NON_BLANK_THREAD = ".msg, .msg-menu, .react-pick, .jump-dock, .focus-dock, .kept-line, .chat-card, .aw-host, .hub-banner, a, button, input, select, textarea, label, summary, details, img, video, audio, iframe, [role='button'], [role='link'], [role='menuitem'], [role='option'], [contenteditable]";
const TAP_MOVE_PX = 10, TAP_MAX_MS = 400;
const coarsePointer = () => typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
const clock = () => (typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now());

function hasTextSelection(doc) {
  const sel = doc?.getSelection?.();
  return !!(sel && !sel.isCollapsed && String(sel).trim());
}

function activeThreadComposer(scroller) {
  const doc = scroller?.ownerDocument;
  const panel = scroller?.closest?.(".p-chat, .hub-chat");
  if (!doc || !panel) return null;
  const field = panel.querySelector?.(".composer-box .composer textarea");
  if (!field || field.disabled || field.readOnly || doc.activeElement !== field) return null;
  const sh = panel.closest?.(".shell");
  const kbUp = !!(sh && (sh.classList?.contains("kb-open") || sh.hasAttribute?.("data-kb-still")))
    || panel.hasAttribute?.("data-kb-slim")
    || !!panel.querySelector?.(".dock[data-kb-lifted]");
  return kbUp ? field : null;
}

export function isBlankThreadTarget(scroller, target) {
  if (!scroller || !target) return false;
  const el = target.nodeType === 1 ? target : target.parentElement;
  if (!el || !scroller.contains?.(el)) return false;
  return !el.closest?.(NON_BLANK_THREAD);
}

/** Keep phone keyboard focus on a single stationary tap in blank space of the active thread; bubble taps still dismiss. */
export function installBlankThreadTap(scroller) {
  if (!scroller?.addEventListener) return () => {};
  const doc = scroller.ownerDocument;
  let tap = null;
  const onTouchStart = (e) => {
    tap = null;
    if (!e.touches || e.touches.length !== 1 || !coarsePointer() || hasTextSelection(doc)) return;
    if (!activeThreadComposer(scroller) || !isBlankThreadTarget(scroller, e.target)) return;
    const t = e.touches[0];
    tap = { x: t.clientX ?? 0, y: t.clientY ?? 0, at: clock(), target: e.target };
  };
  const onTouchMove = (e) => {
    if (!tap) return;
    if (!e.touches || e.touches.length !== 1) { tap = null; return; }
    const t = e.touches[0];
    if (Math.abs((t.clientX ?? 0) - tap.x) >= TAP_MOVE_PX || Math.abs((t.clientY ?? 0) - tap.y) >= TAP_MOVE_PX) tap = null;
  };
  const onTouchCancel = () => { tap = null; };
  const onTouchEnd = (e) => {
    const cur = tap; tap = null;
    if (!cur || !e.changedTouches || e.changedTouches.length !== 1 || clock() - cur.at >= TAP_MAX_MS) return;
    const t = e.changedTouches[0];
    if (Math.abs((t.clientX ?? 0) - cur.x) >= TAP_MOVE_PX || Math.abs((t.clientY ?? 0) - cur.y) >= TAP_MOVE_PX) return;
    if (hasTextSelection(doc) || !activeThreadComposer(scroller) || !isBlankThreadTarget(scroller, cur.target)) return;
    if (e.cancelable !== false) e.preventDefault();
  };
  const onMouseDown = (e) => {
    if (e.defaultPrevented || e.button > 0 || !coarsePointer() || hasTextSelection(doc)) return;
    if (!activeThreadComposer(scroller) || !isBlankThreadTarget(scroller, e.target)) return;
    e.preventDefault();
  };
  scroller.addEventListener("touchstart", onTouchStart, { passive: true });
  scroller.addEventListener("touchmove", onTouchMove, { passive: true });
  scroller.addEventListener("touchcancel", onTouchCancel, { passive: true });
  scroller.addEventListener("touchend", onTouchEnd, { passive: false });
  scroller.addEventListener("mousedown", onMouseDown);
  return () => {
    tap = null;
    scroller.removeEventListener("touchstart", onTouchStart, { passive: true });
    scroller.removeEventListener("touchmove", onTouchMove, { passive: true });
    scroller.removeEventListener("touchcancel", onTouchCancel, { passive: true });
    scroller.removeEventListener("touchend", onTouchEnd, { passive: false });
    scroller.removeEventListener("mousedown", onMouseDown);
  };
}
