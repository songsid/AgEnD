// M-5444: how long it took until a chat's first message was on screen, reported once to this fleet's own log (src/chat-open-log.ts), so that a real
// phone's times are known before and after a change. Numbers and yes/no only: no chat, no agent, no person, no address. It waits until the chat has
// settled before it reports, and anything that goes wrong here is dropped: measuring never slows or breaks opening a chat.
const REPORT_AFTER_MS = 4_000, GIVE_UP_MS = 60_000, MOST_PER_PAGE = 20;
/** The app's own idea of a phone's width (agent-sheet.js usePhone). */
const PHONE = "(max-width: 899px), (pointer: coarse) and (max-height: 500px) and (max-width: 1023px)";
let reports = 0;
/** The first chat of a page that was opened on a chat counts from the page's own start; any other from when it was chosen. */
let firstOfPage = typeof location !== "undefined" && /^\/(?:ui(?:\/chat\/[^/]+)?)?$/.test(location.pathname);
/** Tests only: a new page. */
export function resetChatOpenTime(first = true) { reports = 0; firstOfPage = first; }

const media = (q) => { try { return typeof matchMedia === "function" && matchMedia(q).matches; } catch { return false; } };
function report(first, load) {
  const nav = load ? performance.getEntriesByType?.("navigation")?.[0] : null;
  const body = { how: load ? "load" : "switch", first: Math.round(first), ...(nav && nav.responseEnd > 0 ? { page: Math.round(nav.responseEnd) } : {}), reload: nav?.type === "reload",
    phone: media(PHONE), app: media("(display-mode: standalone)") || navigator.standalone === true, copy: false };
  const send = () => { try { void fetch("/ui/chat-opened", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), keepalive: true }).catch(() => {}); } catch { /* not measured */ } };
  setTimeout(send, REPORT_AFTER_MS);
}

/**
 * Times the chat whose message list is `list` (just put on screen, with or without messages yet). Returns the function that stops it (the chat left).
 * A page in the background at any moment until then is not timed: a browser slows those down.
 */
export function timeChatOpen(list) {
  try {
    const load = firstOfPage, start = load ? 0 : performance.now(); firstOfPage = false;
    if (reports >= MOST_PER_PAGE || document.visibilityState !== "visible" || typeof MutationObserver !== "function") return () => {};
    let done = false, watch = null;
    const stop = () => { done = true; watch?.disconnect(); document.removeEventListener("visibilitychange", hidden); };
    const hidden = () => { if (document.visibilityState !== "visible") stop(); };
    const look = () => {
      if (done || !list.querySelector(".msg[data-key]")) return;
      watch?.disconnect(); watch = null;
      // Two frames on, the message has been painted.
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (done) return;
        const first = performance.now() - start; stop();
        if (first <= GIVE_UP_MS) { reports++; report(first, load); }
      }));
    };
    document.addEventListener("visibilitychange", hidden);
    watch = new MutationObserver(look); watch.observe(list, { childList: true, subtree: true });
    look();
    return stop;
  } catch { return () => {}; }
}
