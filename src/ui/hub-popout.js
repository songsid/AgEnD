// M-4398 (Hub chat H5, from M-4391 G8): a Hub room or one-to-one chat in its own window, as the Fleet chat can (#3637).
// - The window is /ui/hub?room=<id>&presentation=popout: the same signed-in Hub page (its own session read, client and
//   stream), drawn with that conversation alone — no rooms list, no launcher, no second desktop notifier (panel-hub.js).
//   When the Hub session ends, the page's own HubWorkspace shows the sign-in page with nothing behind it.
// - What was typed goes with it over the exact-window handshake (/assets/popout-handshake.js): the words, the mentions
//   put in them and the message they reply to — never the session's CSRF. Each window keys the draft by its own sign-in
//   (hub-room-composer.js `room\n<login>\n<CSRF>\n<id>`). The draft leaves this window only when the new one says it has
//   it; until then, or if anything changed meanwhile, it stays here.
// A module of its own with its own words: Hub UI modules take no Fleet imports.
import { register, t } from "/assets/app-i18n.js";
import { toast } from "/assets/ui-toast.js";
import { createWindowHandoff, receiveWindowHandoff } from "/assets/popout-handshake.js";
// A namespace, not named imports (Prism on #5221, #4676): a tab holding an older cached composer still links the room page;
// the draft then stays where it is (the window opens without it) when the composer cannot move one.
import * as composer from "./hub-room-composer.js";
const canMove = () => typeof composer.hubDraft === "function" && typeof composer.clearHubDraft === "function";
const canTake = () => typeof composer.hubDraft === "function" && typeof composer.putBackHubDraft === "function";
const draftOf = (key) => (typeof composer.hubDraft === "function" ? composer.hubDraft(key) : null);

register("hubPopout", {
  en: {
    open: "Open in a new window",
    blocked: "Your browser blocked the window. Allow pop-ups for this site, then try again. Your draft is still here.",
    retained: "The new window didn't take your draft, so it's still here. Check that window before trying again.",
    busy: "A window is already opening. Finish or close it first.",
  },
  "zh-TW": {
    open: "在新視窗開啟",
    blocked: "瀏覽器封鎖了新視窗。請允許這個網站開啟彈出視窗，再試一次。草稿還在這裡。",
    retained: "新視窗沒有接收草稿，草稿還在這裡。請先查看那個視窗，再試一次。",
    busy: "正在開啟視窗，請先完成或關閉它。",
  },
});
export const hpo = (key) => t(`hubPopout.${key}`);

const ROOM_ID = /^[A-Za-z0-9-]{1,64}$/;
const MAX_TEXT = 100_000, MAX_BINDINGS = 200;
/** The window's address for a room (the page's own room parameter, `presentation=popout`). */
export const hubPopoutPath = (roomId) => `/ui/hub?room=${encodeURIComponent(roomId)}&presentation=popout`;
/** Whether this page is a room's own window. */
export function isHubPopout(loc = globalThis.location) {
  try { const q = new URL(loc.href).searchParams; return q.get("presentation") === "popout" && ROOM_ID.test(q.get("room") || ""); } catch { return false; }
}
const PROTOCOL = { channel: "agend-hub-popout-v1", payload: "draft", url: hubPopoutPath, validName: (id) => typeof id === "string" && ROOM_ID.test(id) };
/** The handshake's scope: the person signed in (both windows read the same Hub session). */
export const hubPopoutScope = (login) => (typeof login === "string" && login ? `hub:${login}` : "");

/** What of a draft goes to the window: its words, mentions and reply (never its retry key: that send stays here). */
function carried(d) {
  if (!d || typeof d.text !== "string" || !d.text.trim()) return null;
  return { text: d.text, bindings: (d.bindings || []).map((b) => ({ ...b })), reply: d.reply ?? null };
}
const sig = (d) => JSON.stringify(carried(d));
/** A received draft, as this page would have typed it: refused when it is not one. */
function valid(p) {
  if (!p || typeof p !== "object" || typeof p.text !== "string" || !p.text.trim() || p.text.length > MAX_TEXT) return null;
  if (!Array.isArray(p.bindings) || p.bindings.length > MAX_BINDINGS) return null;
  const bindings = [];
  for (const b of p.bindings) {
    if (!b || typeof b !== "object" || typeof b.id !== "string" || typeof b.name !== "string" || !Number.isInteger(b.start) || b.start < 0 || b.start > p.text.length) return null;
    bindings.push({ ...b });
  }
  const reply = p.reply === null || p.reply === undefined ? null : (typeof p.reply === "object" && !Array.isArray(p.reply) ? p.reply : undefined);
  if (reply === undefined) return null;
  return { text: p.text, bindings, reply };
}

/** One window opening at a time in this page (Prism on #5221): a second click while one is out is said, not raced. */
let opening = null;
/**
 * The room's menu item: open the room in its own window. With nothing typed, the window just opens; with a draft, the
 * draft goes with it and leaves this window once that one has it. `draftKey`: this window's key for the room's draft, from
 * the same render as `login`; `signedIn()`: whether that render's session is still the page's (a sign-in that changed
 * since stops the move, and the draft stays).
 */
export function openHubRoomWindow({ roomId, draftKey, login, signedIn = () => true, win = window, notify = (reason) => toast(hpo(reason), false), transport = null }) {
  if (!PROTOCOL.validName(roomId) || !signedIn()) return false;
  if (opening) { notify("busy"); return false; }
  const draft = canMove() ? carried(draftOf(draftKey)) : null;
  if (!draft) {
    let child;
    try { child = win.open(hubPopoutPath(roomId), "_blank", "popup,width=760,height=800"); } catch { /* blocked */ }
    if (!child) { notify("blocked"); return false; }
    try { child.opener = null; } catch { /* the browser may already have detached it */ }
    return true;
  }
  const scope = hubPopoutScope(login);
  if (!scope) { notify("retained"); return false; }
  // This open's own handshake, disposed (its message and pagehide listeners with it) on every way it ends: the ACK,
  // a refusal, a block, the deadline, the page hidden.
  const token = {};
  let handoff = null, ended = false;
  const end = () => {
    if (ended) return; ended = true;
    if (opening === token) opening = null;
    try { handoff?.close(); } catch { /* already closed */ }
  };
  handoff = transport || createWindowHandoff({ win, scope, protocol: PROTOCOL, notify: (reason) => { end(); notify(reason); } });
  const at = sig(draftOf(draftKey));
  const current = () => signedIn() && sig(draftOf(draftKey)) === at;
  opening = token;
  const opened = handoff.open({ name: roomId, payload: draft, current,
    complete: () => { const moved = current() && composer.clearHubDraft(draftKey) === true; end(); return moved; } });
  if (!opened) end();
  return opened;
}

/**
 * The room's own window: take the draft its opener offers, once this page knows who is signed in (`draftKey()`: this
 * window's key for the room, null until then). Refused when something is already typed here. Returns a stop function.
 */
export function receiveHubRoomDraft({ roomId, login, draftKey, current = () => true, win = window, notify = (reason) => toast(hpo(reason), false) }) {
  const scope = hubPopoutScope(login);
  if (!scope || !isHubPopout(win.location) || !canTake()) return () => {};
  // Bound to the sign-in this window said ready under (Prism on #5221): a session that changed since takes nothing — the
  // draft is the person's who typed it, never written under another sign-in's key.
  let bound = null;
  const same = () => { const key = draftKey(); return !!key && key === bound; };
  return receiveWindowHandoff({ win, name: roomId, scope, protocol: PROTOCOL, notify,
    ready: () => { const key = draftKey(); if (!key || !key.split("\n")[1] || key.split("\n")[1] !== login) return false; bound ??= key; return key === bound; },
    current: () => current() && (bound === null || same()) && isHubPopout(win.location) && new URL(win.location.href).searchParams.get("room") === roomId,
    accept: (payload) => {
      const d = valid(payload);
      if (!d || !same()) return false;
      const here = draftOf(bound);
      // Something typed here, or a reply picked here that is not the draft's: refused — the words stay with what they answer.
      if ((here?.text || "").trim() || (here?.reply && JSON.stringify(here.reply) !== JSON.stringify(d.reply))) return false;
      return composer.putBackHubDraft(bound, d);
    } });
}
