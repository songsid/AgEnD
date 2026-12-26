// M-5491: how the chat that was open last looks, kept in this browser so that the next page starts with it: its agent's theme and the colours
// and sizes of its frame, and the agent's name, which this browser keeps already (agend_last_instance). No words an agent or a person wrote: of the
// theme only the fields named in LOOK are kept, each with a value of its own kind (a colour, a number, one of a few words, a picture's id). What has
// words in it (the display name, the model) is in the encrypted chat copy instead (chat-copy-keep.js). 
// It is kept only where this page may keep a chat copy, and goes whenever that goes (keepsLook, from chat-copy-keep.js): never for a guest, at a
// temporary link's address, or for a person who has turned the copy off.
const KEY = "agend_first_look";
const read = () => { try { const v = JSON.parse(localStorage.getItem(KEY) || "null"); return v && v.v === 1 && typeof v.name === "string" ? v : null; } catch { return null; } };

const COLOR = /^#[0-9a-f]{6}$/, ASSET = /^[0-9a-f]{32}$/;
const COLORS = ["bg", "surface", "text", "text2", "accent", "userBubble", "agentBubble"], MODES = ["light", "dark"];
const isColor = (v) => typeof v === "string" && COLOR.test(v), within = (v, from, to) => typeof v === "number" && v >= from && v <= to;
/** The fields of `o` that `rules` names and whose value passes its rule; undefined when none does. */
function only(o, rules) {
  const out = {};
  if (o && typeof o === "object") for (const [k, ok] of Object.entries(rules)) {
    const v = Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined, kept = typeof ok === "function" ? (ok(v) ? v : undefined) : only(v, ok);
    if (kept !== undefined) out[k] = kept;
  }
  return Object.keys(out).length ? out : undefined;
}
const each = (keys, rule) => Object.fromEntries(keys.map((k) => [k, rule]));
/** A theme's look, and nothing else of it: not its working label, nor its identity card's motto and bio, nor a field that doesn't exist yet (Fable, #5917). */
const LOOK = {
  colors: each(MODES, each(COLORS, isColor)), accent: isColor, font: (v) => ["inter", "system", "mono"].includes(v),
  bubble: { radius: (v) => Number.isInteger(v) && within(v, 0, 24), border: (v) => ["none", "thin", "accent"].includes(v) },
  background: { image: (v) => typeof v === "string" && ASSET.test(v), fit: (v) => ["cover", "contain"].includes(v), opacity: (v) => within(v, 0.05, 1) },
  page: { on: (v) => typeof v === "boolean", sidebar: each(MODES, isColor) },
};
const look = (theme) => only(theme, LOOK) ?? null;

/** `{ <name>: theme }` as GET /ui/themes said it last for the chat that was open, or {}: app-themes.js draws with it until the host's answer is there. */
export function lastThemes() {
  const v = read();
  const theme = v && look(v.theme);
  return theme ? { [v.name]: theme } : {};
}

/** The colour painted behind `el`: its own, or of the nearest surface under it. */
function painted(el) {
  for (let e = el; e; e = e.parentElement) {
    const c = getComputedStyle(e).backgroundColor;
    if (c && c !== "transparent" && !/^rgba\([^)]*,\s*0\s*\)$/.test(c)) return c;
  }
  return null;
}
let kept = false;
/** Whether this page keeps a look, as it keeps a chat copy. No: one that is here goes. */
export function keepsLook(on) { kept = on === true; if (!kept) forgetLook(); }
/** Where the frame's parts are, in px, at this window's width. */
function sizes(main, head, foot, box) {
  const [m, d, f, b] = [main, head, foot, box].map((el) => el.getBoundingClientRect()), r = Math.round;
  return { width: globalThis.innerWidth, mainL: r(m.left), headH: r(d.height), footH: r(f.height), boxH: r(b.height), boxGap: r(f.bottom - b.bottom), boxL: r(b.left - m.left), boxW: r(b.width) };
}
/** Keeps the look of the chat `view` (.p-chat) of agent `name`: `theme` as the host sent it (null: none), in `mode`. */
export function keepLook(name, view, theme, mode) {
  if (!kept) return;
  try {
    const head = view?.querySelector(".panel-head"), main = view?.querySelector(".chat-main"), foot = main?.querySelector(".dock"), box = foot?.querySelector(".composer-box");
    if (!head || !box) return;
    const old = read(), h = (el) => Math.round(el.getBoundingClientRect().height);
    const paint = { ...(old?.name === name ? old.paint : {}), [mode]: { palette: document.documentElement.getAttribute("data-palette") || "", head: painted(head), main: painted(main), box: painted(box), text: getComputedStyle(main).color } };
    const size = h(head) > 0 && !document.querySelector(".shell.kb-open") && !document.querySelector(".shell[data-kb-still]") ? sizes(main, head, foot, box) : old?.name === name ? old.size : undefined;
    localStorage.setItem(KEY, JSON.stringify({ v: 1, name, theme: look(theme), paint, ...(size ? { size } : {}) }));
  } catch { /* no storage: the next page starts with AgEnD's own look */ }
}
export function forgetLook() { try { localStorage.removeItem(KEY); } catch { /* nothing kept */ } }
/** Tests: the look as it is kept. */
export const keptLook = read;
