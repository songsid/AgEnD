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
 * What a person changed and may not have saved: the page can't tell a switch that saves at once from one that waits for
 * Save, so either counts until it is gone from the page. In a form, anything done counts for the whole form: its state can
 * outlive the field (a step, a picker). A form that knows better says so: data-unsaved="true" or "false" on it.
 */
const SAYS = "[data-unsaved]", KEPT = ".composer-field";                 // a message box is page-reload.js's to keep
function changedBy(event) {
  const el = event.target;
  if (typeof el?.closest !== "function" || el.closest(KEPT) || el.closest(SAYS)) return null;
  const form = el.closest("form");
  if (event.type === "click") return form && el.closest('button[type="button"]') ? form : null;
  return form ?? (el.matches(TEXT_FIELD) ? null : el);                   // text outside a form: judged by what is in it now
}

/**
 * Whether a reload now loses nothing. A message box's text is kept across it (page-reload.js); files, a send still out, a
 * message that failed, an open dialog, text in any other field and choices not saved yet are not.
 */
function losesNothing(doc, changed) {
  const held = pageReload.unsentNow?.();
  if (!held || held.files || held.sending || doc.querySelector('dialog[open], [data-unsaved="true"]')) return false;
  for (const el of changed) if (!el.isConnected) changed.delete(el);
  if (changed.size) return false;
  return ![...doc.querySelectorAll(TEXT_FIELD)].some((f) => !f.readOnly && !f.disabled && String(f.value || "").trim() && !f.closest(KEPT) && !f.closest(SAYS));
}

/**
 * Watches for the moment this tab may reload. Hidden, it waits 30 to 90 seconds (each tab its own time): a Hub that has
 * just started isn't asked by every tab at once, and a quick look at another tab costs no reading position.
 */
export function createBuildWatch({ own = ownBuild, now = () => performance.now(), random = Math.random, doc = globalThis.document,
  isHidden = () => doc.hidden === true, isLive = () => hubBuildStore.get().live, reload } = {}) {
  let build = null, heardAt = 0, usedAt = now(), hiddenAt = isHidden() ? now() : null, timer = null, gone = null;   // gone: the build it is reloading for
  const wait = WAIT_MS + random() * SPREAD_MS;
  const waiting = () => isNewBuild(build, own);
  const used = () => { usedAt = now(); };
  const changed = new Set(), change = (event) => { const el = changedBy(event); if (el) changed.add(el); };
  function check() {
    const at = now();
    if (!isHidden()) hiddenAt = null; else hiddenAt ??= at;
    if (!waiting() || gone === build || !isLive() || at - heardAt < wait) return false;
    if (!(hiddenAt !== null && at - hiddenAt >= wait) && at - usedAt < UNUSED_MS) return false;
    if (!losesNothing(doc, changed) || !pageReload.quietReload("version", { build, idle: () => true, ...(reload ? { reload } : {}) })) return false;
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
