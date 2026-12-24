// M-5491: how the chat that was open last looks, kept in this browser so that the next page starts with it: its agent's theme and the colours
// and sizes of its frame. Colours and numbers only, and the agent's name, which this browser keeps already (agend_last_instance). What has words
// in it (the display name, the model) is in the encrypted chat copy instead (chat-copy-keep.js). It goes when the session ends.
const KEY = "agend_first_look";
const read = () => { try { const v = JSON.parse(localStorage.getItem(KEY) || "null"); return v && v.v === 1 && typeof v.name === "string" ? v : null; } catch { return null; } };

/** `{ <name>: theme }` as GET /ui/themes said it last for the chat that was open, or {}: app-themes.js draws with it until the host's answer is there. */
export function lastThemes() {
  const v = read();
  return v && v.theme && typeof v.theme === "object" ? { [v.name]: v.theme } : {};
}

/** The colour painted behind `el`: its own, or of the nearest surface under it. */
function painted(el) {
  for (let e = el; e; e = e.parentElement) {
    const c = getComputedStyle(e).backgroundColor;
    if (c && c !== "transparent" && !/^rgba\([^)]*,\s*0\s*\)$/.test(c)) return c;
  }
  return null;
}
/** Where the frame's parts are, in px, at this window's width. */
function sizes(main, head, foot, box) {
  const [m, d, f, b] = [main, head, foot, box].map((el) => el.getBoundingClientRect()), r = Math.round;
  return { width: globalThis.innerWidth, mainL: r(m.left), headH: r(d.height), footH: r(f.height), boxH: r(b.height), boxGap: r(f.bottom - b.bottom), boxL: r(b.left - m.left), boxW: r(b.width) };
}
/** Keeps the look of the chat `view` (.p-chat) of agent `name`: `theme` as the host sent it (null: none), in `mode`. */
export function keepLook(name, view, theme, mode) {
  try {
    const head = view?.querySelector(".panel-head"), main = view?.querySelector(".chat-main"), foot = main?.querySelector(".dock"), box = foot?.querySelector(".composer-box");
    if (!head || !box) return;
    const old = read(), h = (el) => Math.round(el.getBoundingClientRect().height);
    // The label an agent chose for "working" is words, not a look.
    const { workingLabel: _words, ...look } = theme && typeof theme === "object" ? theme : {};
    const paint = { ...(old?.name === name ? old.paint : {}), [mode]: { palette: document.documentElement.getAttribute("data-palette") || "", head: painted(head), main: painted(main), box: painted(box), text: getComputedStyle(main).color } };
    const size = h(head) > 0 && !document.querySelector(".shell.kb-open") ? sizes(main, head, foot, box) : old?.name === name ? old.size : undefined;
    localStorage.setItem(KEY, JSON.stringify({ v: 1, name, theme: theme ? look : null, paint, ...(size ? { size } : {}) }));
  } catch { /* no storage: the next page starts with AgEnD's own look */ }
}
export function forgetLook() { try { localStorage.removeItem(KEY); } catch { /* nothing kept */ } }
/** Tests: the look as it is kept. */
export const keptLook = read;
