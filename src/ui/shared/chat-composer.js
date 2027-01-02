// Hub PR A (#3226): the chat composer's and WorkBar's drawing, shared by the fleet's chat (panel-chat.js) and the Hub's.
// Drawing only: what the words are, what Send does, whether files may be attached and what a key does are the caller's
// (props); nothing here reads a store, a route or a string table, so the Hub listener can serve it from /assets/.
//
// ComposerInput is the composer's row: Attach (when `attach` is given) with its hidden file input, the text box with its
// drawn placeholder, and Send. M-2904: Stop is not in this row — it is WorkBarView's (above): a Stop that came and went
// here took the box's width away, and a draft re-wrapped under the person's fingers whenever the agent started or stopped. The box is the IME's while it composes (Zhuyin, Pinyin, kana…): between
// compositionstart and compositionend nothing here writes it, re-renders it or grows it — each one moved the box, and iOS
// redrew the candidate bar on every keystroke — and what it holds is handed over once, at compositionend (or a blur that
// ends one that never ended). It grows with the text up to 240px, through the CSSOM (#1300: never a style attribute).
import { html, useEffect, useLayoutEffect, useRef } from "./app-html.js";
import { Icon } from "./ui-icons.js";
import { focusComposerPadding } from "./composer-focus.js";
import * as kbMove from "./keyboard-move.js";
const isKbSliding = () => !!kbMove.isKbSliding?.();
const onKbSlideEnd = (fn) => (kbMove.onKbSlideEnd ? kbMove.onKbSlideEnd(fn) : (fn(), () => {}));
import { Menu } from "./ui-menu.js";

/**
 * Grow the box with its text, up to 240px; empty, it is one line. M-3206 (the user, iPhone, beta.5: typing flickered):
 * the box was collapsed ("auto") and measured again on every key, two writes to the focused field's own style per
 * keystroke even when its height stayed — on iOS a change to the focused field redraws the keyboard's bars, and the
 * page followed them. Now a key that only adds text writes nothing unless the text no longer fits (a new line); only a
 * deletion, a replaced draft, or a box with no height of its own yet collapses and measures it.
 */
export function fitComposerHeight(el, value, before) {
  if (!el?.style) return;
  const cap = 240;
  const set = (px) => { const next = px == null ? "auto" : `${px}px`; if (el.style.height !== next) el.style.height = next; };
  if (!value) { set(null); return; }
  const grew = typeof before === "string" && value.length > before.length && el.style.height !== "";
  if (grew) {
    if (el.scrollHeight > el.clientHeight) set(Math.min(el.scrollHeight, cap));
    return;
  }
  // M-6012: a draft that is already auto-sized (single-line, never expanded to a pixel height) needs no
  // box.offsetHeight read or minHeight hold: grow immediately if it wraps, otherwise leave style untouched.
  if (el.style.height === "auto") {
    if (el.scrollHeight > el.clientHeight) set(Math.min(el.scrollHeight, cap));
    return;
  }
  // M-6009: hold the enclosing .composer-box height while collapsing el to "auto" for measurement so a sibling pinned
  // .scroller never briefly grows and clamps scrollTop downward in WebKit (which unpinned chat-thread.js on keyboard open).
  const box = el.closest?.(".composer-box"), prevMin = box?.style ? box.style.minHeight : "";
  const lockH = box?.offsetHeight;
  if (box?.style && lockH > 0) box.style.minHeight = `${lockH}px`;
  el.style.height = "auto";
  set(Math.min(el.scrollHeight, cap));
  if (box?.style) box.style.minHeight = prevMin;
}

/**
 * M-4055 (the user, iPhone: a long draft could not be scrolled — a swipe in the box moved the whole page): with the keyboard
 * up the page can be panned by iOS (the view is shorter than the page), and a drag the box cannot take — it does not
 * overflow, or it is already at its start or end in that direction — went to that pan, so the draft's earlier lines stayed
 * out of reach and the page moved instead. While the box has the focus, such a drag is cancelled; one the box can scroll is
 * left to the browser. (The box's own overscroll is contained too: app.css.)
 */
export function guardComposerDrag(el) {
  if (!el?.addEventListener) return () => {};
  // Prism #4689: a gesture's axis is decided once it has moved SLOP px; a horizontal one (a caret or selection drag) and the
  // first jitter are the browser's. Only a vertical drag the box cannot scroll is cancelled.
  const SLOP = 6;
  let x0 = 0, y0 = 0, y = null, axis = "";
  const start = (e) => {
    if (!e.touches || e.touches.length !== 1) { y = null; return; }
    x0 = e.touches[0].clientX ?? 0; y0 = y = e.touches[0].clientY; axis = "";
  };
  const move = (e) => {
    if (y == null || !e.cancelable || !e.touches || e.touches.length !== 1 || el.ownerDocument?.activeElement !== el) return;
    const tx = e.touches[0].clientX ?? x0, ty = e.touches[0].clientY;
    if (!axis) {
      const ax = Math.abs(tx - x0), ay = Math.abs(ty - y0);
      if (Math.max(ax, ay) < SLOP) return;                         // jitter: not a drag yet
      axis = ay > ax ? "y" : "x";
    }
    if (axis !== "y") return;
    const dy = ty - y;
    y = ty;
    if (!dy) return;
    const room = el.scrollHeight - el.clientHeight;
    // dy > 0: the finger moves down — the text moves toward its start (scrollTop goes down).
    if (room <= 1 || (dy > 0 && el.scrollTop <= 0) || (dy < 0 && el.scrollTop >= room - 1)) e.preventDefault();
  };
  const end = () => { y = null; };
  el.addEventListener("touchstart", start, { passive: true });
  el.addEventListener("touchmove", move, { passive: false });
  el.addEventListener("touchend", end, { passive: true });
  el.addEventListener("touchcancel", end, { passive: true });
  return () => {
    el.removeEventListener("touchstart", start, { passive: true });
    el.removeEventListener("touchmove", move, { passive: false });
    el.removeEventListener("touchend", end, { passive: true });
    el.removeEventListener("touchcancel", end, { passive: true });
  };
}

/**
 * M-4177 (Prism on #4849): the media where the box's row changes. Its padding and text size switch at the wider touch query
 * (app.css `--composer-line`, tokens.css 16px fields), and the Fleet chat's line cap at the phone query
 * (chat-work-bar.css). A draft's height is written on the box (fitComposerHeight), so crossing one leaves that height measured
 * for the other row: the box is fitted again. Scripts ask the one phone query (M-3254): it and a coarse pointer change
 * whenever the CSS's wider touch query does (with a fine pointer the two are the same width test).
 */
export const COMPOSER_ROW_MEDIA = ["(max-width: 899px), (pointer: coarse) and (max-height: 500px) and (max-width: 1023px)", "(pointer: coarse)"];

/** A coarse pointer (a phone, a tablet): Enter makes a new line there and the box says "enter" to the keyboard. */
export const touchScreen = () => typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;

/** How long after a send its button takes no tap as Stop, in ms: longer than a double tap. */
const DOUBLE_TAP_MS = 600;

/**
 * The composer's row. `value`: the draft; `onValue(text)`: the draft changed (never while composing). `placeholder`: the
 * words drawn in the empty box (also its accessible name). `inputRef`: the caller's ref to the box (focus, undo).
 * `attach`: { title, onFiles(fileList) } or null (no Attach). `stop`: accepted from older callers and not drawn (M-2904).
 * `send`: { hidden, disabled, label, onClick } — keep it shown (disabled when there is nothing to send) so the box keeps one width. `controls` / `expanded` / `activeDescendant`: the box's palette ARIA.
 * `held`: the box is drawn in its place but takes nothing yet (read-only); `attach.disabled` holds Attach's place the same way.
 * `notYet` (M-5491): what stands beside the box looks as it will but can't be pressed; the box itself takes text (a draft).
 * `imeRef` (S-1616): the caller's ref; it gets a function that says whether an IME composes in the box now (what redraws beside the box waits).
 * `secret` (M-4302): { title, onClick } — "Send a secret", or null (none). M-4312: with it, Attach opens a small menu — attach
 *   a file (the system picker, as before; `attach.menuLabel` names it) or send a secret — instead of a second button. Paste
 *   and drop still attach at once (the caller's). Without it, Attach opens the picker directly.
 */
export function ComposerInput({ inputRef, value, placeholder, onValue, onKeyDown, onPaste, attach = null, stop, send,
  controls, expanded = false, activeDescendant, ids = {}, tools = null, held = false, notYet = false, firstReply = null, secret = null, imeRef = null, rowKey = undefined }) {
  const own = useRef(null), input = inputRef || own, fileIn = useRef(null);
  const pickFiles = () => fileIn.current && fileIn.current.click();
  const composing = useRef(false);
  if (imeRef) imeRef.current = () => composing.current;
  // A render while composing (another part of the page changed) gives the box what it holds, so it never writes it.
  const boxValue = composing.current && input.current ? input.current.value : value;
  // Grow with the text, up to a limit. Empty, it is one line (#2478 — a long name's placeholder made the box two lines).
  const fitted = useRef(null);
  useLayoutEffect(() => {
    const el = input.current; if (!el || composing.current) return;
    fitComposerHeight(el, value, fitted.current); fitted.current = value;
  }, [value]);
  useEffect(() => guardComposerDrag(input.current), []);   // M-4055
  // M-4177: the row's metrics changed (COMPOSER_ROW_MEDIA): measure the draft again, collapsed first (a same-length draft would
  // keep its height otherwise). Never while an IME composes (M-3206: nothing is written to the box then) — the composition's end
  // fits it instead.
  const remeasure = useRef(false);
  const refit = () => { const el = input.current; if (!el) return; remeasure.current = false; fitComposerHeight(el, el.value, null); fitted.current = el.value; };
  // M-6009 / M-6012: re-measure a wrapping or multi-line draft when the phone composer switches between closed card and
  // open flat row; skip empty and truly single-line drafts (no stale inline height, no newline, no overflow).
  // While a keyboard slide is in flight, defer refit until onKbSlideEnd() so refit never mutates composer height
  // mid-slide or measures against a still-slim [data-kb-slim] / [data-kb-closing] container before close restores card metrics.
  const slideRefitOff = useRef(null);
  useEffect(() => () => { slideRefitOff.current?.(); slideRefitOff.current = null; }, []);
  const lastRowKey = useRef(rowKey);
  useLayoutEffect(() => {
    if (lastRowKey.current === rowKey) return;
    lastRowKey.current = rowKey;
    const el = input.current;
    if (!el || !el.value) return;
    if ((!el.style.height || el.style.height === "auto") && el.clientHeight > 0 && el.scrollHeight <= el.clientHeight && !el.value.includes("\n")) return;
    if (composing.current) { remeasure.current = true; return; }
    if (isKbSliding()) {
      slideRefitOff.current?.();
      slideRefitOff.current = onKbSlideEnd(() => {
        slideRefitOff.current = null;
        if (composing.current) remeasure.current = true;
        else refit();
      });
      return;
    }
    slideRefitOff.current?.();
    slideRefitOff.current = null;
    refit();
  }, [rowKey]);
  useEffect(() => {
    if (typeof matchMedia !== "function") return undefined;
    const lists = COMPOSER_ROW_MEDIA.map((q) => matchMedia(q)).filter((m) => m && typeof m.addEventListener === "function");
    const changed = () => { if (composing.current) remeasure.current = true; else refit(); };
    for (const m of lists) m.addEventListener("change", changed);
    return () => { for (const m of lists) m.removeEventListener("change", changed); };
  }, []);
  // M-5877 (iPhone, 注音: the candidates vanished while the agent worked): the focus can go for a moment with the IME still
  // composing (a screenshot, the home indicator), and the IME goes on with no new start. `cut`: a blur ended this one, and
  // from then to the next start or end each input says itself whether the IME still composes. Only a composing key does: the
  // box is the IME's again (else the next redraw wrote the older draft over its text). Any other input, the IME's own commit
  // too, still flagged as composing and perhaps with no compositionend after it, is final: what the box holds is the draft.
  const cut = useRef(false), implicit = useRef(false);
  const composingInput = (e) => !!e.isComposing && e.inputType !== "insertFromComposition" && /^(insertCompositionText|deleteCompositionText|deleteContentBackward|deleteContentForward)$/.test(e.inputType || "");
  const onInput = (e) => {
    const wasImplicit = implicit.current;
    if (cut.current || implicit.current) {
      composing.current = composingInput(e);
      if (!composing.current) implicit.current = false;
    } else if (!composing.current && composingInput(e)) {
      implicit.current = true; composing.current = true;
    }
    if (composing.current || (e.isComposing && !cut.current && !wasImplicit)) return;
    if (remeasure.current) refit();
    onValue(e.target.value);
  };
  const onCompositionStart = () => { composing.current = true; cut.current = false; implicit.current = false; };
  // The composed text is the draft now (some engines send no input after it); a blur ends one that never ended.
  // Lower-case props below: an element has no oncomposition… property, so Preact would listen for "CompositionStart".
  const onCompositionEnd = (e) => {
    const blur = e.type === "blur", open = composing.current || (cut.current && !blur);
    cut.current = blur && (composing.current || cut.current);
    implicit.current = false;
    if (!open) return;
    composing.current = false; if (remeasure.current) refit(); onValue(e.target.value);
  };
  // M-5887: a send can turn this very button into Stop (the Hub's: Withdraw) under the finger. The second tap of a double tap
  // is still the send's; a tap meant for Stop comes later.
  const sentAt = useRef(-Infinity), sendBtnRef = useRef(null), disabledSendTap = useRef(null), sendBlockedByIme = useRef(false);
  // M-6012 (Prism P2 + Lumen notes): latch on pointerdown (fires once per press for mouse/touch/pen).
  // - Never clears on pointerup/mouseup/mousedown so delayed touch clicks after pointerup + compositionend stay blocked.
  // - Clears automatically on any fresh non-composing pointerdown (including after a mouse/touch press released off the button),
  //   on cancel, or when consumed by onSendClick.
  const onSendPointerDown = () => { sendBlockedByIme.current = !send.stop && composing.current; };
  const onSendPressCancel = () => { sendBlockedByIme.current = false; };
  const onSendClick = (e) => {
    const blocked = sendBlockedByIme.current;
    sendBlockedByIme.current = false;
    if (!send.stop && (composing.current || (blocked && e?.detail !== 0))) return;
    if (!send.stop) sentAt.current = performance.now(); else if (performance.now() - sentAt.current < DOUBLE_TAP_MS) return;
    send.onClick?.(e);
  };
  // M-6012: a disabled #sendBtn (e.g. empty draft or Zhuyin text still composing) receives no mousedown of its own, so
  // iOS Safari would otherwise blur #msgIn on tap. Catch taps over the disabled Send button on .composer without wrapping it.
  const hitsDisabledSend = (e, x, y) => {
    const btn = sendBtnRef.current;
    if (!btn || !btn.disabled || btn.hidden) return false;
    if (e.target === btn || btn.contains?.(e.target)) return true;
    if (!Number.isFinite(x) || !Number.isFinite(y) || typeof btn.getBoundingClientRect !== "function") return false;
    const r = btn.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  };
  const onComposerMouseDown = (e) => {
    const el = input.current;
    if (!el || el.ownerDocument?.activeElement !== el || e.defaultPrevented || e.button > 0) return;
    if (hitsDisabledSend(e, e.clientX, e.clientY)) e.preventDefault();
  };
  const onComposerTouchStart = (e) => {
    disabledSendTap.current = null;
    const el = input.current;
    if (!el || el.ownerDocument?.activeElement !== el || !e.touches || e.touches.length !== 1) return;
    const t = e.touches[0];
    if (hitsDisabledSend(e, t.clientX, t.clientY)) disabledSendTap.current = { x: t.clientX ?? 0, y: t.clientY ?? 0 };
  };
  const onComposerTouchEnd = (e) => {
    const cur = disabledSendTap.current; disabledSendTap.current = null;
    const el = input.current;
    if (!cur || !el || el.ownerDocument?.activeElement !== el || !e.changedTouches || e.changedTouches.length !== 1) return;
    const t = e.changedTouches[0];
    if (Math.abs((t.clientX ?? 0) - cur.x) < 10 && Math.abs((t.clientY ?? 0) - cur.y) < 10 && e.cancelable !== false) e.preventDefault();
  };
  return html`<div class="composer" data-composer-focus onPointerDown=${(e) => focusComposerPadding(e, input.current)} onMouseDown=${onComposerMouseDown} onTouchStart=${onComposerTouchStart} onTouchEnd=${onComposerTouchEnd} onTouchCancel=${() => { disabledSendTap.current = null; }} onClick=${(e) => focusComposerPadding(e, input.current)}>
      ${/* A retained older Menu (no triggerId: the chat tour could not find #attachBtn) keeps the plain picker and its own 🔑. */ ""}
      ${attach && (secret || firstReply) && attach.disabled !== true && Menu.triggerIdVersion === 1
        ? html`<${Menu} cls="composer-attach" icon="attach" label=${attach.title} triggerId=${ids.attachBtn || "attachBtn"} held=${notYet} keepFocus=${true}
            items=${[{ key: "file", label: attach.menuLabel || attach.title, icon: "attach", onSelect: pickFiles },
              ...(secret ? [{ key: "secret", label: secret.title, icon: "key", onSelect: secret.onClick }] : []),
              ...(firstReply ? [{ key: "quick", label: firstReply.label, icon: "plus", onSelect: firstReply.onClick }] : [])]} />`
        : attach ? html`<button id=${ids.attachBtn || "attachBtn"} type="button" class="icon-btn" title=${attach.title} aria-label=${attach.title} disabled=${attach.disabled === true} inert=${notYet} onMouseDown=${(e) => { if (touchScreen()) e.preventDefault(); }} onClick=${pickFiles}><${Icon} name="attach" /></button>` : null}
      ${firstReply && (!attach || attach.disabled === true || Menu.triggerIdVersion !== 1) ? html`<button type="button" class="icon-btn" title=${firstReply.label} aria-label=${firstReply.label} inert=${notYet} onClick=${firstReply.onClick}>+</button>` : null}
      ${attach ? html`<input ref=${fileIn} type="file" multiple hidden
        onChange=${(e) => { attach.onFiles(e.target.files); e.target.value = ""; }} />` : null}
      ${/* An agent that takes no files: Send a secret is the row's one extra action, its own 🔑 (no menu of one). */ ""}
      ${secret && (!attach || attach.disabled === true || Menu.triggerIdVersion !== 1) ? html`<button type="button" class="icon-btn composer-secret" title=${secret.title} aria-label=${secret.title} inert=${notYet} onClick=${secret.onClick}><${Icon} name="key" /></button>` : null}
      ${/* #2478: the placeholder is drawn beside the box, one line ending in "…" — a textarea's own placeholder is clipped,
          never ellipsized, and a long name wrapped it to two lines. The box keeps the words as its accessible name. Its own
          placeholder is one space: :placeholder-shown hides the drawn one (app.css) the moment the box holds text, an
          IME's composing text included, with no change to the page. */ ""}
      <span class="composer-field" data-composer-focus><textarea id=${ids.msgIn || "msgIn"} ref=${input} rows="1" value=${boxValue} aria-label=${placeholder} readOnly=${held} aria-disabled=${held ? "true" : undefined}
        enterkeyhint=${touchScreen() ? "enter" : undefined} autocomplete="off" aria-controls=${controls} aria-expanded=${expanded ? "true" : "false"}
        aria-activedescendant=${activeDescendant} onInput=${onInput} onKeyDown=${onKeyDown} onPaste=${onPaste}
        oncompositionstart=${onCompositionStart} oncompositionend=${onCompositionEnd} onBlur=${onCompositionEnd}
        placeholder=" "></textarea><span class="composer-ph" data-composer-focus aria-hidden="true">${placeholder}</span></span>
      ${/* M-3115 (phone v2): what the row holds beside the box (the Fleet chat's context ring and model picker); none elsewhere. */ ""}
      ${tools || null}
      ${/* M-3115: `send.stop` — the button stops the reply instead (a phone's empty box while the agent works). */ ""}
      <button ref=${sendBtnRef} id=${ids.sendBtn || "sendBtn"} type="button" class=${`btn btn-primary btn-send${send.stop ? " is-stop" : ""}`} hidden=${send.hidden} disabled=${send.disabled}
        onPointerDown=${onSendPointerDown}
        onMouseDown=${(e) => { if (!send.stop && composing.current) sendBlockedByIme.current = true; e.preventDefault(); }}
        onPointerCancel=${onSendPressCancel} onTouchCancel=${onSendPressCancel}
        aria-label=${send.label} title=${send.title || send.label} onClick=${onSendClick}><${Icon} name=${send.stop ? "stop" : "send"} size=${16} /><span class="send-label">${send.label}</span></button>
    </div>`;
}

/**
 * The bar above the composer while the agent works (`kind`: working, stuck, stopping) or waits on something it cannot
 * see (`awaiting`, with `note`). `elapsed`: the time it has been at it, as the caller words it (it ticks the caller's way).
 * `stop` (M-2904): { disabled, title, label, onClick } — Stop, beside what it stops; null: none.
 * `noteToo` (M-5370): `note` beside the time as well (a Hub room's bar: which question the agent is at); off, only when awaiting.
 */
export function WorkBarView({ kind, label, note, noteTitle, elapsed, elapsedTitle, noteToo = false, stop = null, ids = {}, barRef = undefined }) {
  return html`<div class=${`work-bar ${kind}`} ref=${barRef} data-composer-focus><span class="pulse" data-composer-focus aria-hidden="true"></span><span class="lbl" data-composer-focus>${label}</span>
    ${kind === "awaiting" ? html`<span class="note" data-composer-focus title=${noteTitle}>${note}</span>`
      : html`<span class="elapsed" data-composer-focus title=${elapsedTitle} aria-hidden="true">${elapsed}</span>${noteToo && note ? html`<span class="note" data-composer-focus title=${noteTitle}>${note}</span>` : null}`}
    ${stop ? html`<button id=${ids.stopBtn || "stopBtn"} type="button" class="btn btn-sm btn-stop" title=${stop.title} aria-label=${stop.label}
      disabled=${stop.disabled} onClick=${stop.onClick}><${Icon} name="stop" size=${14} /><span class="stop-label">${stop.label}</span></button>` : null}</div>`;
}

// Namespace/capability checks let an old cached composer keep the legacy single-pane path.
ComposerInput.paneIds = true;
WorkBarView.paneIds = true;
