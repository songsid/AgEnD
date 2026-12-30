// M-5936: what a page that only stands open may cost a phone's battery. A running CSS animation, even one with steps(), makes the
// browser draw frame after frame; and a timer goes on while nobody can see the page. So:
// - slowLoops(): the endless pulses and shimmers are held, and one slow timer moves them on, only while they can be seen;
// - everyShown(): a repeating timer that rests while the page is hidden, and catches up when it is shown again.
// Both sides (the dashboard and the Hub) load this file. It imports nothing.

/** How often each endless animation moves on, in ms, by its @keyframes name. A new one goes in here, or on the list of spinners in tests/idle-work-m5936.test.ts. */
export const LOOP_STEP = new Map([["pulse", 200], ["wb-pulse", 200], ["hub-pulse", 200], ["oc-work", 200], ["wb-shimmer", 200], ["tf-shimmer", 100]]);

const hiddenPage = (doc) => doc?.hidden === true;

/**
 * Holds every endless animation of LOOP_STEP as it starts, and steps it with one timer. No such animation: no timer. Where the browser
 * can't say which animations run, they run on by themselves, as before. Reduced motion needs nothing here: the styles have no animation then.
 */
export function slowLoops(doc = globalThis.document, { setTimer = setInterval, clearTimer = clearInterval, now = () => performance.now() } = {}) {
  if (typeof doc?.addEventListener !== "function" || typeof doc.getAnimations !== "function") return;
  const held = new Map();                       // animation → { from: the clock when it began, at: the time it was last put at }
  let timer = null, every = 0, clock = 0, last = 0;
  const seen = (el) => !el.closest(".act-off") && (typeof el.checkVisibility !== "function" || el.checkVisibility({ visibilityProperty: true }));
  function draw() {
    for (const [a, own] of held) {
      const el = a.effect?.target;
      if (a.playState === "idle" || !el?.isConnected) { held.delete(a); continue; }      // its element went, or looks otherwise now
      const ms = LOOP_STEP.get(a.animationName), time = Math.floor((clock - own.from) / ms) * ms;
      if (time !== own.at && seen(el)) { a.currentTime = time; own.at = time; }
    }
    arrange();
  }
  // Whole steps, counted: a timer that comes a little early or late never shows a step twice or leaves one out.
  function step() { const at = now(); clock += Math.max(1, Math.round((at - last) / every)) * every; last = at; draw(); }
  function arrange() {
    const want = hiddenPage(doc) || !held.size ? 0 : Math.min(...[...held.keys()].map((a) => LOOP_STEP.get(a.animationName)));
    if (want === every) return;
    if (timer !== null) clearTimer(timer);
    every = want; last = now(); timer = want ? setTimer(step, want) : null;
  }
  // Each begins at its own start, as it would by itself: the dots of agents that began to work at different times don't blink as one.
  function hold(list) {
    let more = false;
    for (const a of list) if (LOOP_STEP.has(a.animationName) && !held.has(a)) { a.pause(); held.set(a, { from: clock, at: null }); more = true; }
    if (more) draw();
  }
  doc.addEventListener("animationstart", (e) => { if (LOOP_STEP.has(e.animationName)) hold(e.target.getAnimations({ subtree: true })); });
  doc.addEventListener("visibilitychange", () => (hiddenPage(doc) ? arrange() : draw()));
  hold(doc.getAnimations());
}

const page = {
  interval: (fn, ms) => setInterval(fn, ms), clear: (h) => clearInterval(h),
  on(target, type, fn) { target.addEventListener(type, fn); return () => target.removeEventListener(type, fn); },
};
/**
 * Calls `fn` every `ms` while the page is shown. Hidden: no timer at all. Shown again: `fn` at once if a turn was missed.
 * `lease` (app-ctx.js): its timer, which goes with the lease. Returns stop().
 */
export function everyShown(fn, ms, lease = page) {
  const doc = globalThis.document, now = () => performance.now();
  let handle = null, last = now();
  const run = () => { last = now(); fn(); };
  const rest = () => { if (handle !== null) lease.clear(handle); handle = null; };
  const go = () => { if (handle === null) handle = lease.interval(run, ms); };
  const off = typeof doc?.addEventListener === "function" ? lease.on(doc, "visibilitychange", () => {
    if (hiddenPage(doc)) return rest();
    go(); if (now() - last >= ms) run();
  }) : () => {};
  if (!hiddenPage(doc)) go();
  return () => { off(); rest(); };
}
