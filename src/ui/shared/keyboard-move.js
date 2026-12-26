// M-5688 (the user: the page moves after the keyboard, not with it): what moves when a phone's keyboard opens, this
// browser's own choice, as a trial. A module of its own, as settings-width.js is: a tab opened before an upgrade loads it fresh.
//   push   — as ever: the shell is the visible view, so the page moves up (app-shell.js fit; docs/dev/iphone-keyboard-suite.md).
//   box    — only the input box moves: the real one (.composer-box, the sidebar's .v-filter) is lifted by a transform, so its
//            draft, files, quote, Send and IME stay what they are; the page is never resized. No page is told where the
//            keyboard is while it moves, so the box starts with the focus, on a curve like iOS's, to the height this phone's
//            keyboard had last; the real reading, which iOS gives once the keyboard has come, corrects it if it must.
//   native — nothing here moves or resizes anything: the phone scrolls the field into view itself.
import { createStore } from "./app-store.js";

export const KB_MOVE_KEY = "agend_kb_move";
export const KB_MOVES = Object.freeze(["push", "box", "native"]);
function stored() {
  try { const v = globalThis.localStorage.getItem(KB_MOVE_KEY); return KB_MOVES.includes(v) ? v : "push"; } catch { return "push"; }
}
export const kbMoveStore = createStore({ mode: "push" });
/** The page itself keeps its size under the keyboard while the choice is not push; the served page's own word comes back with it. */
let served = null;
function applyMeta(mode) {
  const meta = typeof document !== "undefined" ? document.querySelector?.('meta[name="viewport"]') : null;
  if (!meta) return;
  served ??= meta.getAttribute("content") || "";
  const want = mode === "push" ? served : /interactive-widget=/.test(served) ? served.replace(/interactive-widget=[\w-]+/, "interactive-widget=resizes-visual") : `${served}, interactive-widget=resizes-visual`;
  if (meta.getAttribute("content") !== want) meta.setAttribute("content", want);
}
/** A page load takes this browser's choice; unreadable or unknown: as ever. */
export function initKbMove() { const mode = stored(); applyMeta(mode); kbMoveStore.set({ mode }); }
/** At once, also when storage is refused (then for this page only). */
export function setKbMove(mode) {
  if (!KB_MOVES.includes(mode)) return;
  try { if (mode === "push") globalThis.localStorage.removeItem(KB_MOVE_KEY); else globalThis.localStorage.setItem(KB_MOVE_KEY, mode); } catch { /* this page only */ }
  applyMeta(mode); kbMoveStore.set({ mode });
}

/** The box a field is lifted with (choice "box"): the chat's message box, or the sidebar's filter row. Null: no such field. */
export function liftHost(field) {
  if (!field?.closest) return null;
  const box = field.closest(".composer-box");
  return box ? (box.closest(".dock") ? box : null) : field.closest(".sidebar") ? field.closest(".v-filter") : null;
}
/** Whether the page keeps its size while `field` is typed in. */
export const keepsPage = (field) => { const { mode } = kbMoveStore.get(); return mode === "native" || (mode === "box" && !!liftHost(field)); };

const GAP_PX = 8;                                    // between the message box and the keyboard; the filter row has its own padding
export const MOVE_MS = 280, FIX_MS = 120, CURVE = "cubic-bezier(0.32, 0.72, 0, 1)";   // app.css's own keyboard curve (data-kb-closing)
/** Lifts one box at a time. Its height is locked in the dock, so a draft that wraps grows the box upwards and moves nothing else. */
export function createLift() {
  let host = null, dock = null, px = 0, own = 0, run = null, frame = 0;
  const still = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const stop = () => { if (frame) cancelAnimationFrame(frame); frame = 0; run?.cancel?.(); run = null; };
  // The style has the end place at once, the way there is drawn from the next frame on: iOS looks where the field is as it
  // takes the focus, and a field that will be in view needs no scroll of the page.
  const slide = (el, from, to, ms) => {
    stop();
    if (from === to || still() || typeof el.animate !== "function" || typeof requestAnimationFrame !== "function") return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const mine = el.animate([{ transform: `translateY(${-from}px)` }, { transform: `translateY(${-to}px)` }], { duration: ms, easing: CURVE });
      run = mine; mine.onfinish = () => { if (run === mine) run = null; };
    });
  };
  const free = () => { host.removeAttribute("data-kb-lifted"); host.style.removeProperty("--kb-lift"); host.style.removeProperty("--view-h"); if (dock) { dock.removeAttribute("data-kb-held"); dock.style.removeProperty("height"); } };
  return {
    host: () => host,
    /** `view`: how much of the page, from its top, is above the keyboard. */
    raise(next, view) {
      const first = next !== host;
      if (first) {
        if (host) { stop(); free(); }
        stop(); host = next; dock = next.closest(".dock"); px = 0;
        if (dock) { dock.style.setProperty("height", `${dock.getBoundingClientRect().height}px`); dock.setAttribute("data-kb-held", ""); }
        host.setAttribute("data-kb-lifted", "");
      }
      if (!run && !frame) own = host.getBoundingClientRect().bottom + px;     // its own place, read while nothing is moving
      const want = Math.max(0, Math.round(own - view + (dock ? GAP_PX : 0)));
      host.style.setProperty("--view-h", `${view}px`);                         // its menus and its longest draft keep to what is seen
      if (want === px) return;
      const from = px; px = want;
      host.style.setProperty("--kb-lift", `${px}px`);
      slide(host, from, px, first ? MOVE_MS : FIX_MS);
    },
    /** Back to its own place, with the keyboard; `now`: at once (the page is going, or came back). */
    drop(now = false) {
      if (!host) return;
      const el = host, from = px; free(); host = null; dock = null; px = 0;
      if (now) stop(); else slide(el, from, 0, MOVE_MS);
    },
  };
}
