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

// M-6012 (user: "snapshot first, then slide; only animate, don't update while sliding"):
// shared slide-freeze gate so thread renders, tool-history updates, status/work-line changes,
// ResizeObserver refits and scroll re-pins pause during open (~350 ms) and close (~170 ms) slides
// and flush in one go once the slide ends.
const activeSlides = new Set();
const slideEndWaiters = new Set();
export function isKbSliding() { return activeSlides.size > 0; }
export function beginKbSlide(token) { if (token != null) activeSlides.add(token); }
export function endKbSlide(token) {
  if (token == null || !activeSlides.delete(token) || activeSlides.size > 0) return;
  for (const fn of [...slideEndWaiters]) { slideEndWaiters.delete(fn); try { fn(); } catch { /* listener error */ } }
}
export function onKbSlideEnd(fn) {
  if (typeof fn !== "function") return () => {};
  if (activeSlides.size === 0) { fn(); return () => {}; }
  slideEndWaiters.add(fn);
  return () => slideEndWaiters.delete(fn);
}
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
    const panel = dock.closest?.(".p-chat") ?? null;
    if (mode === "chat") return { host: dock, anchor: box, gap: GAP_PX, hold: null, panel, thread: dock.parentNode?.querySelector?.(".scroller") ?? null, latest: dock.parentNode?.querySelector?.(".jump-dock") ?? null };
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
// M-6019 P4: in chat mode data-kb-slim collapses the 34 px safe-area padding before the slide starts (px === keyboard),
// removing the ~12 ms dead-zone that box mode's tall dock naturally had; +12 ms keeps the composer flush with the rising keyboard.
const CHAT_LEAD_MS = 12;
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
  let on = null, px = 0, chat = 0, hostStart = 0, chatStart = 0, own = 0, tall = 0, runs = [], dropRuns = [], waits = [], frame = 0, opened = 0, began = null, eye = null, seen = null, deferredRefit = false;
  let slimmed = null, seenScH = -1, seenListH = -1, fixing = false;
  const slideToken = Symbol("kb-lift-slide");
  const clock = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
  const still = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const syncSlide = () => { if (runs.length || frame) beginKbSlide(slideToken); else endKbSlide(slideToken); };
  // M-6012 (Prism P2): sample an element's live visual lift before cancelling an in-flight close animation on rapid reopen,
  // so neither the dock nor the thread jumps back to 0 / -chatBase halfway through a close slide.
  const sampledLift = (el, entry, places, startedAt, dur = CLOSE_MS, delay = 0) => {
    if (!el) return 0;
    if (typeof getComputedStyle === "function") {
      const tr = getComputedStyle(el)?.transform || "";
      const m2 = /^matrix\(([^)]+)\)$/.exec(tr);
      if (m2) { const ty = parseFloat(m2[1].split(",")[5]); if (Number.isFinite(ty)) return Math.max(0, Math.round(-ty)); }
      const m3 = /^matrix3d\(([^)]+)\)$/.exec(tr);
      if (m3) { const ty = parseFloat(m3[1].split(",")[13]); if (Number.isFinite(ty)) return Math.max(0, Math.round(-ty)); }
      const my = /translateY\(\s*([+-]?[\d.]+)px\s*\)/.exec(tr);
      if (my) { const ty = parseFloat(my[1]); if (Number.isFinite(ty)) return Math.max(0, Math.round(-ty)); }
    }
    const pts = places ?? entry?.places;
    if (pts && pts.length) {
      const run = entry?.run ?? entry;
      const d = entry?.dur ?? dur;
      const dl = entry?.delay ?? delay;
      const rawT = typeof run?.currentTime === "number" && Number.isFinite(run.currentTime) ? run.currentTime : Math.max(0, clock() - (entry?.startedAt ?? startedAt));
      const u = Math.min(1, Math.max(0, (rawT - dl) / Math.max(1, d)));
      const idx = u * (pts.length - 1), lo = Math.floor(idx), hi = Math.min(pts.length - 1, Math.ceil(idx));
      return Math.max(0, Math.round(pts[lo] + (pts[hi] - pts[lo]) * (idx - lo)));
    }
    return 0;
  };
  // M-6012 (Prism P2): when data-kb-slim toggles (FLIP pre-slide open, clearSlim on close, or immediate/reduced-motion
  // free), hold .composer-box minHeight during the auto-collapse measurement (matching fitComposerHeight) so a sibling
  // .scroller never transiently grows and clamps an unpinned reader's scrollTop below its final valid position.
  const refitSlimField = (host) => {
    if (isComposing()) return;
    const ta = host?.querySelector?.(".composer textarea");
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
  const unwait = () => { for (const el of waits.splice(0)) { el.removeAttribute("data-kb-wait"); el.style.removeProperty("--kb-wait-y"); } };
  const clearSlim = () => {
    for (const run of dropRuns.splice(0)) run.cancel?.();
    if (!slimmed) return;
    const s = slimmed; slimmed = null;
    const sc = s.thread;
    const prevTop = sc ? sc.scrollTop : 0;
    const wasBottom = !!sc && sc.scrollHeight - prevTop - sc.clientHeight <= 2;
    s.host.removeAttribute("data-kb-dropping");
    if (s.hold) { s.hold.removeAttribute("data-kb-held"); s.hold.style.removeProperty("height"); }
    if (s.panel) {
      s.panel.removeAttribute("data-kb-slim");
      s.panel.removeAttribute("data-kb-head-held");
      s.panel.style.removeProperty("--kb-head-h");
    }
    refitSlimField(s.host);
    if (sc) {
      const maxTop = Math.max(0, sc.scrollHeight - sc.clientHeight);
      if (wasBottom) sc.scrollTop = maxTop;
      else if (sc.scrollTop < Math.min(prevTop, maxTop)) sc.scrollTop = Math.min(prevTop, maxTop);
    }
  };
  const stop = (keepSlim = false, keepSlide = false) => { if (frame) cancelAnimationFrame(frame); frame = 0; fixing = false; unwait(); for (const { run } of runs.splice(0)) run.cancel?.(); if (!keepSlim) clearSlim(); if (!keepSlide) endKbSlide(slideToken); };
  const drawn = (places) => places.map((y) => ({ transform: `translateY(${y ? -y : 0}px)` }));
  // M-5923 PR 2: hold the resting transform via data-kb-wait until rAF attaches the fill:"backwards" WAAPI animation and pins
  // startTime in the same frame — eliminates the 1-frame --kb-lift flash without reading stale pre-rAF document.timeline or
  // mutating startTime on an already-pending WebKit animation.
  const slide = (ways, timing, since = 0, soon = false, isFix = false) => {
    const canAnimate = !still() && typeof requestAnimationFrame === "function" && typeof ways[0][0].animate === "function";
    // M-6012 (Prism P2 #1): keep slideToken continuously held across retargets so queued renders never flush mid-motion.
    stop(false, canAnimate);
    if (!canAnimate) return;
    fixing = isFix;
    const closingRun = !on;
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
        const mine = el.animate(drawn(places), { fill: closingRun ? "both" : "backwards", ...timing });
        if (start != null) mine.startTime = start; else if (since) mine.currentTime = gone;
        runs.push({ el, run: mine, places, dur: timing.duration || CLOSE_MS, delay: timing.delay || 0, startedAt: since || clock() });
        if (closingRun) dropRuns.push(mine);
        mine.onfinish = () => {
          const idx = runs.findIndex((r) => r.run === mine);
          if (idx < 0) return;
          runs.splice(idx, 1);
          if (!runs.length) {
            hostStart = 0; chatStart = 0; fixing = false;
            if (!on) { clearSlim(); syncSlide(); return; }
            if (isComposing()) { deferredRefit = true; syncSlide(); return; }
            raise(on, on.view, tall - on.view); refit();
            // M-6012 (Prism P2 #1): if raise()/refit() started a FIX_MS correction slide, keep slide freeze active until it finishes.
            syncSlide();
          }
        };
      }
      syncSlide();
    };
    if (soon) for (const [el, places] of ways) if (places[0]) el.style.setProperty("--kb-wait-y", `${places[0]}px`);
    if (soon) { for (const [el] of ways) { el.setAttribute("data-kb-wait", ""); waits.push(el); } frame = requestAnimationFrame(go); } else go();
    syncSlide();
  };
  const put = (el, name, to) => { el.setAttribute(name, ""); el.style.setProperty("--kb-lift", `${to}px`); };
  const free = (keepSlim = false) => {
    eye?.disconnect(); eye = null; seen = null; seenScH = -1; seenListH = -1; deferredRefit = false;
    on.host.removeAttribute("data-kb-lifted"); on.host.style.removeProperty("--kb-lift"); on.host.style.removeProperty("--view-h");
    if (!keepSlim) {
      if (on.hold) { on.hold.removeAttribute("data-kb-held"); on.hold.style.removeProperty("height"); }
      if (on.panel) { on.panel.removeAttribute("data-kb-slim"); on.panel.removeAttribute("data-kb-head-held"); on.panel.style.removeProperty("--kb-head-h"); }
      refitSlimField(on.host);
    }
    for (const el of [on.thread, on.latest]) if (el) { el.removeAttribute("data-kb-follows"); el.style.removeProperty("--kb-lift"); }
  };
  const all = (a, c) => [[on.host, a], [on.latest, a], [on.thread, c]].filter(([el]) => el);
  const waitMs = () => WAIT_MS + (on?.thread && !on?.hold ? CHAT_LEAD_MS : 0);
  const rising = () => clock() - opened < waitMs() + SPRING_MS;
  const rise = (soon = false) => {
    const rawHost = way(px, tall - on.view, true);
    const hBase = Math.min(hostStart, px);
    const hostWay = hBase > 0 ? rawHost.map((y) => Math.max(hBase, y)) : rawHost;
    const threadWay = way(chat, tall - on.view, true);
    const base = Math.min(chatStart, chat);
    const chatWay = base > 0 ? threadWay.map((y) => Math.max(base, y)) : threadWay;
    const ways = all(hostWay, chatWay), matched = ways.map(([el]) => runs.find((r) => r.el === el));
    const going = matched.map((r) => r?.run.effect);
    // On its way already: the same movement goes on to the new place. Stopped and started anew, the box was up to a frame off once.
    if (!soon && !frame && going.every((e) => typeof e?.setKeyframes === "function")) { going.forEach((e, i) => { e.setKeyframes(drawn(ways[i][1])); matched[i].places = ways[i][1]; }); return; }
    slide(ways, { duration: SPRING_MS, delay: waitMs() }, opened, soon);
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
    // M-6012: defer ResizeObserver refits while an IME composes OR while a keyboard slide is animating; flushed on slide end.
    if (isComposing() || runs.length > 0 || frame > 0) { deferredRefit = true; return; }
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
    eye?.disconnect();
    seenScH = on.thread.clientHeight;
    seenListH = list ? list.clientHeight : 0;
    eye = new ResizeObserver(() => {
      if (!on?.thread) return;
      if (runs.length > 0 || frame > 0) { deferredRefit = true; return; }
      const curList = on.thread.querySelector(".thread");
      const scH = on.thread.clientHeight, lH = curList ? curList.clientHeight : 0;
      // M-6012: ignore the initial ResizeObserver delivery (and no-op ticks) when neither scroller nor thread changed height.
      if (scH > 0 && scH === seenScH && lH === seenListH) return;
      seenScH = scH; seenListH = lH;
      refit();
    });
    seen = list;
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
    const reuseSlim = first && slimmed && slimmed.host === next.host ? slimmed : null;
    if (first && slimmed && !reuseSlim) clearSlim();
    const holdH = first && next.hold ? (reuseSlim?.holdH ?? next.hold.getBoundingClientRect().height) : null;
    const headH = first && next.panel && next.head ? (reuseSlim?.headH ?? next.head.getBoundingClientRect().height) : null;
    const wasSliding = runs.length > 0 || frame > 0;
    // Sample live in-flight close transforms BEFORE cancelling dropRuns on rapid reopen.
    const sampleClose = (el) => {
      if (!el || !reuseSlim) return 0;
      const r = runs.find((x) => x.el === el)?.run;
      const w = reuseSlim.dropWays?.find(([node]) => node === el)?.[1];
      return sampledLift(el, r, w, reuseSlim.dropAt);
    };
    const reopenHost = reuseSlim ? sampleClose(reuseSlim.host) : 0;
    const reopenThread = reuseSlim ? sampleClose(reuseSlim.thread) : 0;
    try {
      if (first) {
        if (reuseSlim) {
          stop(true, wasSliding);
          for (const run of dropRuns.splice(0)) run.cancel?.();
          slimmed = null;
          reuseSlim.host.removeAttribute("data-kb-dropping");
        } else stop(false, wasSliding);
        if (on) free();
        on = next; on.holdH = holdH; on.headH = headH;
        px = 0; chat = 0;
        // M-6012 (Prism P2): on rapid reopen mid-close, start from sampled live transform (never below closed chatBase).
        hostStart = reopenHost;
        chatStart = reuseSlim ? Math.max(reuseSlim.chatBase || 0, reopenThread) : 0;
        on.chatBase = reuseSlim ? (reuseSlim.chatBase || 0) : 0;
        opened = at - (tapped ? 0 : waitMs()); began = null;
        // M-6012 (FLIP): snapshot message bottom, apply slim layout ONCE before measuring own/freeRoom, compensate pinned
        // scrollTop, and invert .scroller from the old visual position so messages never drop downward before sliding up.
        if (on.panel && !on.hold && !reuseSlim) {
          const sc = on.thread;
          const prevTop = sc ? sc.scrollTop : 0;
          const wasBottom = sc && sc.scrollHeight > sc.clientHeight && sc.scrollHeight - prevTop - sc.clientHeight <= 2;
          const oldBottom = sc ? (wasBottom ? sc.getBoundingClientRect().bottom : (sc.querySelector?.(".thread")?.getBoundingClientRect?.().bottom ?? sc.getBoundingClientRect().bottom)) : null;
          on.panel.setAttribute("data-kb-slim", "");
          refitSlimField(on.host);
          if (sc) {
            const maxTop = Math.max(0, sc.scrollHeight - sc.clientHeight);
            if (wasBottom) sc.scrollTop = maxTop;
            else if (sc.scrollTop < Math.min(prevTop, maxTop)) sc.scrollTop = Math.min(prevTop, maxTop);
          }
          if (sc && oldBottom != null) {
            const newBottom = wasBottom ? sc.getBoundingClientRect().bottom : (sc.querySelector?.(".thread")?.getBoundingClientRect?.().bottom ?? sc.getBoundingClientRect().bottom);
            chatStart = Math.max(0, Math.round(newBottom - oldBottom));
            on.chatBase = chatStart;
          }
        }
      }
      // Its own place: read before it is lifted, on a page of another height (the phone was turned), and again whenever it
      // stands still: read once, as Reply's focus made the phone scroll the page, it stayed under the keyboard (M-5877).
      // M-5923: if a tall-height jitter cancels a live rise and `want` still equals `px`, resume the rise instead of snapping.
      const tallChanged = Math.abs(view + keyboard - tall) > 1;
      const stopped = !first && tallChanged && (runs.length > 0 || !!frame);
      if (first || tallChanged) { stop(false, wasSliding); tall = view + keyboard; own = place(); }
      else if (!runs.length && !frame) own = place();
      const want = Math.max(0, Math.round(own - view + on.gap));
      const room = (want !== px || (deferredRefit && !runs.length && !frame)) && on.thread ? freeRoom() : null;
      // Writes begin here: zero forced reflows after this point.
      if (holdH != null) { on.hold.style.setProperty("height", `${holdH}px`); on.hold.setAttribute("data-kb-held", ""); }
      if (headH != null && headH > 0) { on.panel.style.setProperty("--kb-head-h", `${headH}px`); on.panel.setAttribute("data-kb-head-held", ""); }
      if (first && on.panel && on.hold) on.panel.setAttribute("data-kb-slim", "");
      if (on.view !== view) { on.view = view; on.host.style.setProperty("--view-h", `${view}px`); }
      if (deferredRefit && !runs.length && !frame) {
        deferredRefit = false;
        if (want === px && on.thread && room != null) {
          const nextChat = Math.max(0, Math.round(px - room));
          if (nextChat !== chat) { chat = nextChat; put(on.thread, "data-kb-follows", chat); if (rising()) rise(!!frame); }
        }
      }
      if (want === px) { if (stopped && rising()) rise(); if (!eye) refit(); return; }
      const from = px, chatFrom = chat, soon = (first && !(reuseSlim && (reopenHost > 0 || reopenThread > 0))) || !!frame; px = want; put(on.host, "data-kb-lifted", px);
      if (on.thread) {
        chat = Math.max(0, Math.round(px - (room ?? 0))); put(on.thread, "data-kb-follows", chat); watch();
        if (on.latest) put(on.latest, "data-kb-follows", px);
      }
      // The real height came while the box is on its way: the same way, to the right place, from where it has got to.
      // M-6017 (Prism S-1856 P2 #1): if an active FIX_MS correction is already running, retarget from its live sampled lift
      // (never replace its keyframes with a 0-based opening spring). Also, if a late shorter reading arrives after the spring
      // already rose past `px`, ease down cleanly from live lift over FIX_MS instead of snapping via setKeyframes.
      const startFix = (hStart, tStart) => slide(all([hStart, px], [tStart, chat]), { duration: FIX_MS, easing: "ease-out" }, 0, false, true);
      if (fixing && runs.length) {
        const curHost = sampledLift(on.host, runs.find((x) => x.el === on.host), null, 0, FIX_MS, 0);
        const curThread = on.thread ? Math.max(on.chatBase || 0, sampledLift(on.thread, runs.find((x) => x.el === on.thread), null, 0, FIX_MS, 0)) : chat;
        startFix(curHost, curThread);
      } else if (rising()) {
        const delay = waitMs();
        if (!soon && !frame && px < from && clock() - opened > delay) {
          const curHost = sampledLift(on.host, runs.find((x) => x.el === on.host), null, opened, SPRING_MS, delay);
          if (curHost > px) {
            const curThread = on.thread ? Math.max(on.chatBase || 0, sampledLift(on.thread, runs.find((x) => x.el === on.thread), null, opened, SPRING_MS, delay)) : chat;
            startFix(curHost, curThread);
            return;
          }
        }
        rise(soon);
      } else startFix(from, chatFrom);
    } finally {
      syncSlide();
    }
  };
  return {
    raise,
    /** M-5944: flush any thread refit deferred while an IME was composing, even when the viewport did not change. */
    flush() { if (deferredRefit && !isComposing()) refit(); },
    /** Back to its own place, with the keyboard; `now`: at once (the page is going, or came back). */
    drop(now = false) {
      if (!on) { if (now) stop(); return; }
      const canSlide = !now && px > 0 && !still() && typeof requestAnimationFrame === "function" && typeof on.host.animate === "function";
      const closeBase = canSlide ? Math.min(on.chatBase || 0, chat) : 0;
      const held = canSlide ? { host: on.host, hold: on.hold, panel: on.panel, thread: on.thread, holdH: on.holdH ?? null, headH: on.headH ?? null, chatBase: on.chatBase || 0, dropAt: clock(), dropWays: null } : null;
      const ways = all(closeWay(px, px), closeWay(chat, px)), moved = px > 0; free(canSlide); on = null; px = 0; chat = 0; hostStart = 0; chatStart = 0;
      // M-6012 (Prism P2 #2): land .scroller at its closed resting visual position (-closeBase) so clearSlim() has 0 px snap.
      if (closeBase > 0 && held?.thread) {
        const tw = ways.find(([el]) => el === held.thread);
        if (tw) tw[1] = tw[1].map((y) => Math.max(closeBase, y));
      }
      if (held) held.dropWays = ways;
      if (now || !moved) stop(); else slide(ways, { duration: CLOSE_MS });
      if (held && runs.length) { slimmed = held; held.host.setAttribute("data-kb-dropping", ""); }
      else if (held) { slimmed = held; clearSlim(); }
    },
  };
}
