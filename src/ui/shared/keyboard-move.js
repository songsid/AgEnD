// M-5688 (the user: the page moves after the keyboard, not with it): what moves when a phone's keyboard opens, this
// browser's own choice, as a trial. A module of its own, as settings-width.js is: a tab opened before an upgrade loads it fresh.
//   push   — as ever: the shell is the visible view, so the page moves up (app-shell.js fit; docs/dev/iphone-keyboard-suite.md).
//   box    — only the input box moves: the real one (.composer-box, the sidebar's .v-filter) is lifted by a transform, so its
//            draft, files, quote, Send and IME stay what they are; the page is never resized. No page is told where the
//            keyboard is while it moves, so the box follows its measured movement (toGo, below) from the tap on, to the
//            height this phone's keyboard had last; iOS's own reading, a little later, corrects it if it must.
//   chat   — as box, and the chat goes with it, as in the native app the user showed: the messages keep their distance to the
//            box (a chat with room left under it moves only as far as it must). Other fields as box.
//   native — nothing here moves or resizes anything: the phone scrolls the field into view itself.
import { createStore } from "./app-store.js";

export const KB_MOVE_KEY = "agend_kb_move";
export const KB_MOVES = Object.freeze(["push", "box", "chat", "native"]);
function stored() {
  try { const v = globalThis.localStorage.getItem(KB_MOVE_KEY); return KB_MOVES.includes(v) ? v : "push"; } catch { return "push"; }
}
export const kbMoveStore = createStore({ mode: "push" });
/** The page itself keeps its size under the keyboard while the choice is not push; the served page's own word comes back with it. */
let served = null;
function applyMeta(mode) {
  if (typeof document === "undefined") return;
  // M-5923 PR 2: steady root attribute lets app.css pre-promote compositor layers and keep overflow: clip steady for box/chat.
  const root = document.documentElement;
  if (root?.setAttribute) {
    if (mode === "box" || mode === "chat") root.setAttribute("data-kb-move", mode);
    else root.removeAttribute?.("data-kb-move");
  }
  const meta = document.querySelector?.('meta[name="viewport"]');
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

/**
 * What is lifted for a field (choices "box" and "chat"), or null: `host` moves, `anchor`'s lower edge goes `gap` px above the
 * keyboard, `hold` keeps its height meanwhile, `thread` (the messages) and `latest` (their button) go with it. The message box and the sidebar's filter.
 */
export function liftOf(field) {
  const { mode } = kbMoveStore.get();
  if ((mode !== "box" && mode !== "chat") || !field?.closest) return null;
  const box = field.closest(".composer-box"), dock = box?.closest(".dock");
  if (dock) {
    if (mode === "chat") return { host: dock, anchor: box, gap: GAP_PX, hold: null, thread: dock.parentNode?.querySelector?.(".scroller") ?? null, latest: dock.parentNode?.querySelector?.(".jump-dock") ?? null };
    const panel = dock.closest?.(".p-chat") ?? null;
    const head = panel?.querySelector?.(".panel-head") ?? null;
    return { host: box, anchor: box, gap: GAP_PX, hold: dock, panel, head: head?.parentNode === panel ? head : null, thread: null };
  }
  const row = field.closest(".sidebar") ? field.closest(".v-filter") : null;
  return row ? { host: row, anchor: row, gap: 0, hold: null, thread: null } : null;
}
/** Whether a tap on `target` is one on `field`'s own row: the one that brings the keyboard up. */
export function tapsField(field, target) {
  const row = field?.closest?.(".dock") ?? field?.closest?.(".v-filter");
  return !!row && !!target && (row === target || row.contains?.(target) === true);
}
/** Whether the page keeps its size while `field` is typed in. */
export const keepsPage = (field) => kbMoveStore.get().mode === "native" || !!liftOf(field);

const GAP_PX = 0;                                    // M-6009: flat phone composer sits directly on the keyboard bar (0 px gap)
// How an iPhone's keyboard comes, measured frame by frame in the user's screen recordings (iOS 27, 60 frames a second; five
// openings, and the same in a native app): it starts 80 to 110 ms after the focus ring is seen, which is up to a frame after the tap, and then follows a critically
// damped spring, (1 + ωt)·e^(−ωt) of its height still to go, ω = 24 a second: off by 1 px of 380 typically, by 4 px at most.
// On close, iOS dismisses the keyboard with a smooth S-curve in ~140–180 ms (M-5923: closeWay + CLOSE_MS matches that
// instead of the steep opening spring, which dived behind the keyboard, or 350 ms, which trailed after the keyboard had gone).
// M-5923 PR 2: 60 steps (~5.8 ms/step over 350 ms, ~2.8 ms/step over 170 ms) is finer than 120 Hz ProMotion's 8.33 ms frame.
export const WAIT_MS = 110, OMEGA = 24, SPRING_MS = 350, CLOSE_MS = 170, FIX_MS = 120, WAY_STEPS = 60;
export const toGo = (ms) => { const x = OMEGA * Math.max(0, ms) / 1000; return ms >= SPRING_MS ? 0 : (1 + x) * Math.exp(-x); };
/** The box's way as the keyboard pushes it: where the keyboard's edge is, never below the box's own place. In px, evenly spaced. */
export function way(px, keyboard, up, steps = WAY_STEPS) {
  return Array.from({ length: steps + 1 }, (_, i) => { const left = toGo(i / steps * SPRING_MS), hidden = keyboard * (up ? left : 1 - left); return Math.max(0, Math.round((px - hidden) * 10) / 10); });
}
/** The box's way back down as the keyboard dismisses: smooth S-curve (smoothstep) matching iOS's dismiss, keeping chat locked to box. */
export function closeWay(px, keyboard, steps = WAY_STEPS) {
  return Array.from({ length: steps + 1 }, (_, i) => { const u = i / steps, gone = u * u * (3 - 2 * u); return Math.max(0, Math.round((px - keyboard * gone) * 10) / 10); });
}
/** Lifts one thing at a time (liftOf). A held dock keeps its height, so a draft that wraps grows the box upwards and moves nothing else. */
export function createLift({ isComposing = () => false } = {}) {
  let on = null, px = 0, chat = 0, own = 0, tall = 0, runs = [], waits = [], frame = 0, opened = 0, began = null, eye = null, seen = null, deferredRefit = false;
  const clock = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
  const still = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const unwait = () => { for (const el of waits.splice(0)) el.removeAttribute("data-kb-wait"); };
  const stop = () => { if (frame) cancelAnimationFrame(frame); frame = 0; unwait(); for (const { run } of runs.splice(0)) run.cancel?.(); };
  const drawn = (places) => places.map((y) => ({ transform: `translateY(${y ? -y : 0}px)` }));
  // M-5923 PR 2: hold the resting transform via data-kb-wait until rAF attaches the fill:"backwards" WAAPI animation and pins
  // startTime in the same frame — eliminates the 1-frame --kb-lift flash without reading stale pre-rAF document.timeline or
  // mutating startTime on an already-pending WebKit animation.
  const slide = (ways, timing, since = 0, soon = false) => {
    stop();
    if (still() || typeof requestAnimationFrame !== "function" || typeof ways[0][0].animate !== "function") return;
    const go = () => {
      // One start for all, set outright on open: started one by one, box and messages were a pixel or two apart for a frame (WebKit).
      // And one for the whole opening: worked out anew when the real height came, it was some ms off (the two clocks are read
      // at different moments) and the box jumped 25 px ahead of the keyboard.
      // M-5923: when `!since` (close / post-settle fix), never pin startTime to pre-paint document.timeline.currentTime — any
      // main-thread or layer-commit stall before frame 1 otherwise teleports the box 200–350 px on its first painted frame.
      frame = 0; unwait();
      const gone = since ? clock() - since : 0, line = document.timeline?.currentTime;
      const start = since ? (began != null ? began : typeof line === "number" ? line - gone : null) : null;
      if (since) began = start;
      for (const [el, places] of ways) {
        const mine = el.animate(drawn(places), { fill: "backwards", ...timing });
        if (start != null) mine.startTime = start; else if (since) mine.currentTime = gone;
        runs.push({ el, run: mine });
        mine.onfinish = () => {
          runs = runs.filter((r) => r.run !== mine);
          if (on && !runs.length) {
            if (isComposing()) { deferredRefit = true; return; }
            raise(on, on.view, tall - on.view); refit();
          }
        };
      }
    };
    if (soon) { for (const [el] of ways) { el.setAttribute("data-kb-wait", ""); waits.push(el); } frame = requestAnimationFrame(go); } else go();
  };
  const put = (el, name, to) => { el.setAttribute(name, ""); el.style.setProperty("--kb-lift", `${to}px`); };
  const free = () => {
    eye?.disconnect(); eye = null; seen = null; deferredRefit = false;
    on.host.removeAttribute("data-kb-lifted"); on.host.style.removeProperty("--kb-lift"); on.host.style.removeProperty("--view-h");
    if (on.hold) { on.hold.removeAttribute("data-kb-held"); on.hold.style.removeProperty("height"); }
    if (on.panel) { on.panel.removeAttribute("data-kb-head-held"); on.panel.style.removeProperty("--kb-head-h"); }
    for (const el of [on.thread, on.latest]) if (el) { el.removeAttribute("data-kb-follows"); el.style.removeProperty("--kb-lift"); }
  };
  const all = (a, c) => [[on.host, a], [on.latest, a], [on.thread, c]].filter(([el]) => el);
  const rising = () => clock() - opened < WAIT_MS + SPRING_MS;
  const rise = (soon = false) => {
    const ways = all(way(px, tall - on.view, true), way(chat, tall - on.view, true)), going = ways.map(([el]) => runs.find((r) => r.el === el)?.run.effect);
    // On its way already: the same movement goes on to the new place. Stopped and started anew, the box was up to a frame off once.
    if (!soon && !frame && going.every((e) => typeof e?.setKeyframes === "function")) { going.forEach((e, i) => e.setKeyframes(drawn(ways[i][1]))); return; }
    slide(ways, { duration: SPRING_MS, delay: WAIT_MS }, opened, soon);
  };
  // How far the messages go: the room under a short chat is used up first, so they stay below the header.
  const freeRoom = () => {
    const list = on.thread.querySelector(".thread");
    return list ? Math.max(0, on.thread.getBoundingClientRect().bottom - list.getBoundingClientRect().bottom) : 0;
  };
  const chatWant = () => Math.max(0, Math.round(px - freeRoom()));
  // The chat grows while the keyboard stays (a reply comes in, a longer draft makes the dock higher): the room is less, and the
  // newest message would be behind the box with nothing left to scroll (#6024 review, Prism). At once, as a chat at its end goes on.
  const refit = () => {
    if (!on?.thread || !px) return;
    if (isComposing()) { deferredRefit = true; return; }
    deferredRefit = false;
    watch();
    const want = chatWant(); if (want === chat) return;
    chat = want; put(on.thread, "data-kb-follows", chat);
    if (rising()) rise(!!frame);
  };
  // Both sizes, the list's and its scroller's; the list may be another one later (a kept chat handing over to the live one).
  const watch = () => {
    const list = on.thread.querySelector(".thread");
    if (typeof ResizeObserver !== "function" || (eye && list === seen)) return;
    eye?.disconnect(); eye = new ResizeObserver(refit); seen = list;
    eye.observe(on.thread); if (list) eye.observe(list);
  };
  // The anchor's own lower edge on the page, not lifted; the phone may have scrolled the page to the field meanwhile.
  const place = () => on.anchor.getBoundingClientRect().bottom + px + (globalThis.window?.scrollY || 0);
  /**
   * `view`: how much of the page, from its top, is above the keyboard; `keyboard`: the keyboard's own height. `tapped`: known
   * from the tap, before the keyboard starts; else only its reading told (it is on its way already: no wait).
   */
  const raise = (next, view, keyboard, tapped) => {
    const first = next.host !== on?.host;
    // M-5944: once lifted, never mutate --view-h/--kb-lift or start a FIX_MS WAAPI transform while an IME composes;
    // compositionend triggers check() → fit() → raise() to apply any deferred adjustment cleanly.
    if (!first && isComposing()) { deferredRefit = true; return; }
    // M-5923 PR 2: capture the opening timestamp before any layout read (a synchronous reflow in holdH after fit()
    // sets .shell height can take 10–15 ms and would shift opened late), and batch all reads before any DOM/style writes.
    const at = first ? clock() : 0;
    const holdH = first && next.hold ? next.hold.getBoundingClientRect().height : null;
    const headH = first && next.panel && next.head ? next.head.getBoundingClientRect().height : null;
    if (first) {
      stop(); if (on) free();
      on = next; px = 0; chat = 0; opened = at - (tapped ? 0 : WAIT_MS); began = null;
    }
    // Its own place: read before it is lifted, on a page of another height (the phone was turned), and again whenever it
    // stands still: read once, as Reply's focus made the phone scroll the page, it stayed under the keyboard (M-5877).
    // M-5923: if a tall-height jitter cancels a live rise and `want` still equals `px`, resume the rise instead of snapping.
    const tallChanged = Math.abs(view + keyboard - tall) > 1;
    const stopped = !first && tallChanged && (runs.length > 0 || !!frame);
    if (first || tallChanged) { stop(); tall = view + keyboard; own = place(); }
    else if (!runs.length && !frame) own = place();
    const want = Math.max(0, Math.round(own - view + on.gap));
    const room = (want !== px || deferredRefit) && on.thread ? freeRoom() : null;
    // Writes begin here: zero forced reflows after this point.
    if (holdH != null) { on.hold.style.setProperty("height", `${holdH}px`); on.hold.setAttribute("data-kb-held", ""); }
    if (headH != null && headH > 0) { on.panel.style.setProperty("--kb-head-h", `${headH}px`); on.panel.setAttribute("data-kb-head-held", ""); }
    if (on.view !== view) { on.view = view; on.host.style.setProperty("--view-h", `${view}px`); }
    if (deferredRefit) {
      deferredRefit = false;
      if (want === px && on.thread && room != null) {
        const nextChat = Math.max(0, Math.round(px - room));
        if (nextChat !== chat) { chat = nextChat; put(on.thread, "data-kb-follows", chat); if (rising()) rise(!!frame); }
      }
    }
    if (want === px) { if (stopped && rising()) rise(); if (!eye) refit(); return; }
    const from = px, chatFrom = chat, soon = first || !!frame; px = want; put(on.host, "data-kb-lifted", px);
    if (on.thread) {
      chat = Math.max(0, Math.round(px - (room ?? 0))); put(on.thread, "data-kb-follows", chat); watch();
      if (on.latest) put(on.latest, "data-kb-follows", px);
    }
    // The real height came while the box is on its way: the same way, to the right place, from where it has got to.
    if (rising()) rise(soon);
    else slide(all([from, px], [chatFrom, chat]), { duration: FIX_MS, easing: "ease-out" });
  };
  return {
    raise,
    /** M-5944: flush any thread refit deferred while an IME was composing, even when the viewport did not change. */
    flush() { if (deferredRefit && !isComposing()) refit(); },
    /** Back to its own place, with the keyboard; `now`: at once (the page is going, or came back). */
    drop(now = false) {
      if (!on) return;
      const ways = all(closeWay(px, px), closeWay(chat, px)), moved = px > 0; free(); on = null; px = 0; chat = 0;
      if (now || !moved) stop(); else slide(ways, { duration: CLOSE_MS });
    },
  };
}
