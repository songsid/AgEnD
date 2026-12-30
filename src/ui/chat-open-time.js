// M-5444: how long it took until a chat's first message was on screen, reported once to this fleet's own log (src/chat-open-log.ts), so that a real
// phone's times are known before and after a change. Numbers and yes/no only: no chat, no agent, no person, no address. It waits until the chat has
// settled before it reports, and anything that goes wrong here is dropped: measuring never slows or breaks opening a chat.
import { appStore } from "/assets/app-store.js";
import { navStore } from "/assets/app-nav.js";
const REPORT_AFTER_MS = 4_000, GIVE_UP_MS = 60_000, MOST_PER_PAGE = 20;
/** The app's own idea of a phone's width (agent-sheet.js usePhone). */
const PHONE = "(max-width: 899px), (pointer: coarse) and (max-height: 500px) and (max-width: 1023px)";
let reports = 0;
/**
 * The chat chosen last and when: { name, at, load }. The one the page itself was opened on (app.js `bootChat`, the one it came back to included) counts from
 * the page's start; any other from the moment it was chosen, however long the page had been showing something else. Taken by the first list drawn for it.
 */
let chosen = null, current = null, codeAt = 0;
const chatOf = (s) => (s.route?.panel === "chat" ? s.route.instance ?? null : null);
/** This file runs once the chat's code has all arrived: that moment is `code`. */
const pageStart = () => { codeAt = performance.now(); current = chatOf(navStore.get()); chosen = current && current === appStore.get().bootChat ? { name: current, at: 0, load: true } : null; };
pageStart();
navStore.subscribe((s) => { const name = chatOf(s); if (name === current) return; current = name; chosen = name ? { name, at: performance.now(), load: false } : null; });
/** Tests only: a new page. */
export function resetChatOpenTime() { reports = 0; pageStart(); }
const NOT_TIMED = Object.freeze({ stop() {}, settled() {} });

const media = (q) => { try { return typeof matchMedia === "function" && matchMedia(q).matches; } catch { return false; } };
/** The page's own time in three parts (src/chat-open-log.ts), or nothing where the browser doesn't tell all of them; with them, what the server says it needed itself. */
export function pageParts(nav) {
  const { requestStart: asked, responseStart: began, responseEnd: ended } = nav ?? {};
  if (!(asked > 0 && began >= asked && ended >= began)) return {};
  const at = [asked, began, ended].map(Math.round);
  const own = nav.serverTiming?.find?.((x) => x.name === "agend")?.duration;
  return { connect: at[0], server: at[1] - at[0], download: at[2] - at[1], ...(own >= 0 ? { own: Math.round(own) } : {}) };
}
// Only the browser sees the response after a proxy. Zero sizes mean unavailable.
// Send a bit, never a header value or a byte count.
function pageCompression(nav) {
  const { encodedBodySize: encoded, decodedBodySize: decoded } = nav ?? {};
  if (!(encoded > 0 && decoded > 0)) return {};
  return { compressed: encoded !== decoded };
}
function report(first, load, copy, looked) {
  const nav = load ? performance.getEntriesByType?.("navigation")?.[0] : null;
  const body = { how: load ? "load" : "switch", first: Math.round(first), ...(nav && nav.responseEnd > 0 ? { page: Math.round(nav.responseEnd), ...pageParts(nav), ...pageCompression(nav) } : {}), ...(load ? { code: Math.round(codeAt) } : {}), reload: nav?.type === "reload",
    phone: media(PHONE), app: media("(display-mode: standalone)") || navigator.standalone === true, copy };
  // Why there was no copy is known only once it has been looked up, which can be after the first message: asked when this is sent.
  const send = () => { try { const miss = copy ? null : looked?.why; void fetch("/ui/chat-opened", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, ...(miss ? { miss } : {}) }), keepalive: true }).catch(() => {}); } catch { /* not measured */ } };
  setTimeout(send, REPORT_AFTER_MS);
}

/**
 * Times the chat `name`, whose message list is `list` (just put on screen, with or without messages yet; null: it was still there from before, nothing to
 * time). Returns `stop` (the chat left) and `settled` (its history has been read, or couldn't be: a chat still empty then has no first message to wait for,
 * and one that comes later is no opening). `fromCopy`: whether what is on screen is the copy this device kept, asked when the first message is there; `lookup`: the chat's last lookup of that copy ({ at, why }, chat-store.js), or null; one from before this opening says nothing about it. A page in the background at any moment until then is not timed: a browser slows those down.
 */
export function timeChatOpen(list, name, fromCopy = () => false, lookup = () => null) {
  try {
    const c = chosen?.name === name ? chosen : null; if (c) chosen = null;
    const left = c ? GIVE_UP_MS - (performance.now() - c.at) : 0;
    if (!list || left <= 0 || reports >= MOST_PER_PAGE || document.visibilityState !== "visible" || typeof MutationObserver !== "function") return NOT_TIMED;
    let done = false, watch = null, deadline = null;
    const stop = () => { done = true; clearTimeout(deadline); watch?.disconnect(); watch = null; document.removeEventListener("visibilitychange", hidden); };
    const hidden = () => { if (document.visibilityState !== "visible") stop(); };
    const look = () => {
      if (done || !list.querySelector(".msg[data-key]")) return;
      watch?.disconnect(); watch = null; const copy = fromCopy() === true, last = lookup(), own = last && last.at >= c.at ? last : null;
      // Two frames on, the message has been painted.
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (done) return;
        const first = performance.now() - c.at; stop();
        if (first <= GIVE_UP_MS) { reports++; report(first, c.load, copy, own); }
      }));
    };
    document.addEventListener("visibilitychange", hidden);
    watch = new MutationObserver(look); watch.observe(list, { childList: true, subtree: true });
    deadline = setTimeout(stop, left);
    look();
    return { stop, settled: () => { if (watch && !list.querySelector(".msg[data-key]")) stop(); } };
  } catch { return NOT_TIMED; }
}
