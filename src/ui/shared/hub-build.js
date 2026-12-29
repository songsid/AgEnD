// M-5831 (#6102): an open Hub tab follows a Hub update. The Hub says its build as each live stream opens (hub-client.js),
// so a tab hears of an update when it reconnects to the restarted Hub. Another build than this page's: the tab reloads by
// itself while nobody uses it and nothing would be lost, once per build; until then hub-shell.js shows the bar.
import { createStore } from "./app-store.js";
import * as pageReload from "./page-reload.js";

const BUILD = /^[0-9a-f]{12}$/;
/** The Hub's build as last heard (null: not yet), and whether the stream that said so is still open. */
export const hubBuildStore = createStore({ build: null, live: false });
export function hearHubBuild(v) {
  const s = hubBuildStore.get();
  if (typeof v === "string" && BUILD.test(v) && !(s.live && s.build === v)) hubBuildStore.set({ build: v, live: true });
}
/** The stream dropped, or this page closed it: the Hub may be down, and a reload now would end on the browser's error page. */
export function hubStreamDropped() { if (hubBuildStore.get().live) hubBuildStore.set({ live: false }); }
/** This page's build, from its scripts' own address. Null where they carry none (files changed under a running Hub). */
export const ownBuild = /\/assets\/v-([0-9a-f]{12})\/[^/?#]+(?:[?#].*)?$/.exec(import.meta.url)?.[1] ?? null;
/** Another build than this page's: an update, or an update undone. */
export const isNewBuild = (build, own = ownBuild) => !!own && !!build && build !== own;

export const UNUSED_MS = 10 * 60_000, WAIT_MS = 30_000, SPREAD_MS = 60_000, CHECK_MS = 5_000;
// What a person does. Not "scroll": a chat scrolls by itself as messages arrive (a dragged scrollbar is a pointerdown).
const USED = ["keydown", "input", "pointerdown", "wheel", "touchstart", "touchmove"];
const CHANGED = ["input", "change", "click"];
const TEXT_FIELD = 'textarea, input:not([type]), input[type="text"], input[type="search"], input[type="email"], input[type="url"], input[type="tel"], input[type="number"], input[type="password"]';

/**
 * The form or field a person changed something in that may wait for Save: the page can't tell that from a switch that saves at
 * once, and a draft can outlive its field (a wizard's next step). So it holds the tab while they are still at the address
 * where they did it, or while the field is still on the page (MARK). Not in a dialog: open, it holds the tab itself. Where
 * the page knows better it says so, for all that is inside: data-unsaved="true" or "false".
 */
const SAYS = "[data-unsaved]", KEPT = ".composer-field", MARK = "data-changed";      // a message box is page-reload.js's to keep
const NOT_KEPT = 'input[type="search"], input[type="file"]';                          // a filter; files: page-reload.js's holdFiles
function changedIn(event) {
  const el = event.target;
  if (typeof el?.closest !== "function" || el.closest(KEPT) || el.closest(SAYS) || el.closest("dialog")) return null;
  const form = el.closest("form");
  if (event.type === "click") return el.closest('button[type="button"]') ? form : null;
  return form ?? (el.matches(NOT_KEPT) ? null : el);
}

/**
 * Whether a reload now loses nothing. A message box's text is kept across it (page-reload.js); files, a send still out, a
 * message that failed, an open dialog, text in any other field and choices not saved yet are not.
 */
function losesNothing(doc) {
  const held = pageReload.unsentNow?.();
  if (!held || held.files || held.sending || doc.querySelector(`dialog[open], [data-unsaved="true"], [${MARK}]`)) return false;
  return ![...doc.querySelectorAll(TEXT_FIELD)].some((f) => !f.readOnly && !f.disabled && String(f.value || "").trim() && !f.closest(KEPT) && !f.closest(SAYS));
}

/**
 * Watches for the moment this tab may reload. Hidden, it waits 30 to 90 seconds (each tab its own time): a Hub that has
 * just started isn't asked by every tab at once, and a quick look at another tab costs no reading position.
 */
export function createBuildWatch({ own = ownBuild, now = () => performance.now(), random = Math.random, doc = globalThis.document,
  isHidden = () => doc.hidden === true, isLive = () => hubBuildStore.get().live,
  address = () => `${globalThis.location?.pathname}${globalThis.location?.search}`, reload } = {}) {
  let build = null, heardAt = 0, usedAt = now(), hiddenAt = isHidden() ? now() : null, timer = null, changedAt = null, gone = null;   // gone: the build it is reloading for
  const wait = WAIT_MS + random() * SPREAD_MS;
  const waiting = () => isNewBuild(build, own);
  const used = () => { usedAt = now(); };
  const change = (event) => { const el = changedIn(event); if (el) { changedAt = address(); el.setAttribute(MARK, ""); } };
  function check() {
    const at = now();
    if (!isHidden()) hiddenAt = null; else hiddenAt ??= at;
    if (!waiting() || gone === build || !isLive() || at - heardAt < wait) return false;
    if (!(hiddenAt !== null && at - hiddenAt >= wait) && at - usedAt < UNUSED_MS) return false;
    if (changedAt === address() || !losesNothing(doc) || !pageReload.quietReload("version", { build, idle: () => true, ...(reload ? { reload } : {}) })) return false;
    gone = build;
    return true;
  }
  const again = () => { if (check()) stopTimer(); };
  const stopTimer = () => { clearInterval(timer); timer = null; };
  for (const type of USED) doc.addEventListener(type, used, { capture: true, passive: true });
  for (const type of CHANGED) doc.addEventListener(type, change, true);
  doc.addEventListener("visibilitychange", check);
  return {
    hear(v) {
      const next = typeof v === "string" && BUILD.test(v) ? v : null;
      if (next !== build) { build = next; heardAt = now(); }
      stopTimer(); if (waiting()) timer = setInterval(again, CHECK_MS);
    },
    waiting, check,
    stop() {
      stopTimer(); doc.removeEventListener("visibilitychange", check);
      for (const type of USED) doc.removeEventListener(type, used, { capture: true });
      for (const type of CHANGED) doc.removeEventListener(type, change, true);
    },
  };
}
