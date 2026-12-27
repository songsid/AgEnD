/**
 * What the UI gates measure on a drawn page, as strings evaluated in the browser: a named helper inside a compiled
 * function would reach the page as an undefined __name, so none of this is a function passed to page.evaluate.
 * Used by the Hub gate (the whole document) and the Core gate (one page's own part of it, `root`).
 */

/**
 * An element in a place name: its tag, id and first two classes. The class comes from the attribute (an SVG element's
 * className is no string), and a counter at the end of an id ("toc-4") is left out: it changes with the page.
 */
const NAME = `(el) => { const id = el.id.replace(/[-_]\\d+$/, ""), cls = (el.getAttribute("class") || "").trim(); return el.tagName.toLowerCase() + (id ? "#" + id : "") + (cls ? "." + cls.split(/\\s+/).slice(0, 2).join(".") : ""); }`;

/**
 * Overflow, one height per button kind, and controls smaller than --tap, inside `root` (a selector; default: the document).
 * `scrolls`: boxes of the page that scroll sideways on purpose (a selector) — allowed only while the box itself fits the
 * window and its last part can be scrolled into view. `pans`: a surface a person drags to look around (it hides what is
 * outside it) — what lies inside it isn't judged for overflow; the surface itself must fit the window.
 */
export const pageMeasure = (root?: string, on: { scrolls?: string; pans?: string } = {}): string => `(() => {
  const root = ${root ? `document.querySelector(${JSON.stringify(root)})` : "document.body"};
  if (!root) return { missing: true };
  const vis = (el) => { const s = getComputedStyle(el), b = el.getBoundingClientRect(); return s.visibility !== "hidden" && s.display !== "none" && b.width > 0 && b.height > 0 && !el.closest("[hidden], details:not([open]) > :not(summary)"); };
  const name = ${NAME};
  const path = (el) => { const p = []; for (let e = el; e && e !== document.body && p.length < 3; e = e.parentElement) p.unshift(name(e)); return p.join(" > "); };
  const W = document.documentElement.clientWidth, over = [], scrolls = ${JSON.stringify(on.scrolls ?? null)}, pans = ${JSON.stringify(on.pans ?? null)};
  const inPan = (el) => !!pans && !!el.parentElement && !!el.parentElement.closest(pans);
  for (const el of root.querySelectorAll("*")) {
    if (!vis(el)) continue;
    const b = el.getBoundingClientRect();
    if (b.right <= W + 1 || inPan(el)) continue;
    let held = false;
    // The nearest box that doesn't show overflow decides (Fable #3424 F1): held only when it scrolls and fits the window;
    // a hidden box — even one inside a scroller — cuts the content off. An SVG always hides what is outside it: a shape that
    // lies inside its own drawing isn't cut off by that, so the drawing's place decides.
    const art = el.ownerSVGElement;
    for (let a = art && b.right <= art.getBoundingClientRect().right + 1 ? art.parentElement : el.parentElement; a && a !== document.body; a = a.parentElement) { const o = getComputedStyle(a).overflowX; if (o === "visible") continue; held = (o === "auto" || o === "scroll") && a.getBoundingClientRect().right <= W + 1; break; }
    if (!held) over.push(path(el) + " right=" + Math.round(b.right));
  }
  // A box that scrolls sideways: its content is wider than the box. Code, pre and tables may scroll on purpose.
  for (const el of root.querySelectorAll("*")) {
    const o = getComputedStyle(el).overflowX;
    if ((o !== "auto" && o !== "scroll") || el.scrollWidth <= el.clientWidth + 1 || !vis(el) || inPan(el)) continue;
    if (el.matches("pre, code, table, .codeblock, .table-wrap") || el.closest("pre, .codeblock, .table-wrap")) continue;
    if (scrolls && el.matches(scrolls)) {
      const box = el.getBoundingClientRect(), keep = el.scrollLeft;
      el.scrollTo({ left: el.scrollWidth, behavior: "instant" });
      const parts = [...el.children].filter(vis), end = parts.length ? Math.max(...parts.map((p) => p.getBoundingClientRect().right)) : box.right;
      el.scrollTo({ left: keep, behavior: "instant" });
      if (box.left >= -1 && box.right <= W + 1 && end <= box.right + 1) continue;
    }
    // S-297: Administration's tab row scrolls sideways on a phone on purpose (six tabs do not fit 390 px). Allowed only for
    // that row, and only while the row itself fits the window and, scrolled to its end, shows its last tab whole.
    if (el.matches(".hub-admin-tabs")) {
      const row = el.getBoundingClientRect(), keep = el.scrollLeft, tabs = [...el.children].filter(vis), last = tabs[tabs.length - 1];
      el.scrollTo({ left: el.scrollWidth, behavior: "instant" });
      const end = last ? last.getBoundingClientRect() : null;
      el.scrollTo({ left: keep, behavior: "instant" });
      if (row.left >= -1 && row.right <= W + 1 && end && end.left >= row.left - 1 && end.right <= row.right + 1) continue;
      over.push(path(el) + " scrolls sideways and its last tab cannot be scrolled into view (" + el.scrollWidth + " > " + el.clientWidth + ")");
      continue;
    }
    over.push(path(el) + " scrolls sideways (" + el.scrollWidth + " > " + el.clientWidth + ")");
  }
  const kinds = {};
  for (const el of root.querySelectorAll("button, a.btn")) {
    if (!vis(el)) continue;
    const cls = String(el.className || "").split(/\\s+/).filter((c) => /^(btn|icon-btn)/.test(c)).sort().join(".");
    if (!cls) continue;
    const h = Math.round(el.getBoundingClientRect().height);
    (kinds[cls] = kinds[cls] || {})[h] = path(el);
  }
  const tap = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--tap")) || 44;
  const small = {};
  for (const el of root.querySelectorAll("button, a[href], input:not([type=hidden]), select, textarea, summary, [role=button], [role=switch], [role=tab], [role=checkbox]")) {
    if (!vis(el) || el.matches(":disabled")) continue;
    let b = el.getBoundingClientRect(), m = Math.min(b.width, b.height);
    if (b.bottom <= 0) continue;   // drawn above the page until focused (the keyboard skip link): not a touch target
    if (el.matches("input[type=checkbox], input[type=radio]")) for (const l of el.labels || []) { if (!vis(l)) continue; const lb = l.getBoundingClientRect(); if (Math.min(lb.width, lb.height) > m) m = Math.min(lb.width, lb.height); }
    if (m >= tap - 0.5) continue;
    const k = path(el); small[k] = (small[k] || 0) + 1;
  }
  return { pageX: document.documentElement.scrollWidth - W, over: over.slice(0, 12), overAll: over, overCount: over.length, kinds, small, tap };
})()`;

/** The text sizes WCAG calls large (24px, or 18.66px bold) need 3:1; all other text 4.5:1. */
export const CONTRAST_TEXT = 4.5, CONTRAST_LARGE = 3;

/**
 * Text whose contrast with what is painted behind it is too low, as drawn: every visible element in `root` with text of
 * its own, and the placeholder of an empty field. Colours go through a canvas, so any computed form counts (color-mix,
 * oklch); see-through colours and `opacity` are mixed with what is behind them. Not judged: a disabled control (WCAG
 * exempts it; disabled-contrast-m3842 holds it to 3:1), text hidden from assistive technology (decoration), and text
 * over a picture or gradient (`unknown` counts it).
 */
export const contrastMeasure = (root: string): string => `(() => {
  const root = document.querySelector(${JSON.stringify(root)});
  if (!root) return { missing: true };
  const canvas = document.createElement("canvas"); canvas.width = canvas.height = 1;
  const g = canvas.getContext("2d", { willReadFrequently: true }), seen = new Map();
  const rgba = (css) => { if (seen.has(css)) return seen.get(css); g.clearRect(0, 0, 1, 1); g.fillStyle = "rgba(0,0,0,0)"; g.fillStyle = css; g.fillRect(0, 0, 1, 1);
    const d = g.getImageData(0, 0, 1, 1).data, v = [d[0], d[1], d[2], d[3] / 255]; seen.set(css, v); return v; };
  const over = (f, b, a) => [0, 1, 2].map((i) => f[i] * a + b[i] * (1 - a));
  const lum = (c) => c.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((n, v, i) => n + v * [0.2126, 0.7152, 0.0722][i], 0);
  // What is painted behind the element's text: its own and its ancestors' backgrounds, down to the first opaque one.
  const behind = (el) => { const layers = []; let solid = [255, 255, 255];
    for (let e = el; e; e = e.parentElement) { const s = getComputedStyle(e); if (s.backgroundImage !== "none") return null; const c = rgba(s.backgroundColor); if (c[3] >= 0.999) { solid = c; break; } if (c[3] > 0) layers.push(c); }
    return layers.reverse().reduce((b, c) => over(c, b, c[3]), solid.slice(0, 3)); };
  const opacity = (el) => { let o = 1; for (let e = el; e; e = e.parentElement) o *= parseFloat(getComputedStyle(e).opacity); return o; };
  const vis = (el) => { const s = getComputedStyle(el), b = el.getBoundingClientRect(); return s.visibility !== "hidden" && s.display !== "none" && b.width > 1 && b.height > 1 && !el.closest("[hidden], [aria-hidden=true], details:not([open]) > :not(summary)"); };
  const name = ${NAME};
  const path = (el) => { const p = []; for (let e = el; e && e !== document.body && p.length < 3; e = e.parentElement) p.unshift(name(e)); return p.join(" > "); };
  const low = {}, detail = []; let judged = 0, unknown = 0;
  const judge = (el, style, text, mark) => {
    const bg = behind(el); if (!bg) { unknown++; return; }
    judged++;
    const f = rgba(style.color), px = parseFloat(style.fontSize), need = px >= 24 || (px >= 18.66 && Number(style.fontWeight) >= 700) ? ${CONTRAST_LARGE} : ${CONTRAST_TEXT};
    const l = [lum(over(f, bg, f[3] * opacity(el))), lum(bg)].sort((x, y) => y - x), ratio = (l[0] + 0.05) / (l[1] + 0.05);
    if (ratio + 0.005 >= need) return;
    const k = path(el) + mark; low[k] = (low[k] || 0) + 1;
    if (detail.length < 12) detail.push(k + " " + ratio.toFixed(2) + " < " + need + " “" + text.slice(0, 24) + "”");
  };
  for (const el of [root, ...root.querySelectorAll("*")]) {
    if (el.closest(":disabled, [aria-disabled=true], svg, option, script, style") || !vis(el)) continue;
    const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.data).join("").trim();
    if (own) judge(el, getComputedStyle(el), own, "");
    if (el.matches("input[placeholder], textarea[placeholder]") && !el.value && el.placeholder.trim()) judge(el, getComputedStyle(el, "::placeholder"), el.placeholder, "::placeholder");
  }
  return { low, detail, judged, unknown };
})()`;

/**
 * Keyboard focus, in three steps: focusStart() remembers how every control in `root` looks and puts the start of the Tab
 * order at the top of `root`; after each real Tab press focusStep() says where focus is and whether it can be seen; and
 * focusEnd() cleans up. Seen: the focused control, something drawn in it (an SVG node's ring is on its shape) or a box
 * around it (up to three levels: a field draws its ring on its frame) has an outline, or another border, background,
 * shadow, stroke, fill, text colour or underline than it had without focus. What moves by itself, an endless animation,
 * proves nothing. A control that wasn't there at the start (a card a focus opened) has no earlier look: only its own
 * outline counts, whatever changed around it.
 */
const LOOK = `(el) => [getComputedStyle(el), getComputedStyle(el, "::before"), getComputedStyle(el, "::after")].map((s) => [s.outlineStyle === "none" || !parseFloat(s.outlineWidth) ? "" : s.outlineStyle + s.outlineWidth + s.outlineColor,
  s.borderTopColor, s.borderTopWidth, s.borderBottomColor, s.borderLeftColor, s.backgroundColor, s.boxShadow, s.color, s.textDecorationLine, s.opacity, s.stroke, s.strokeWidth, s.fill].join("|")).join("‖")`;
export const focusStart = (root: string): string => `(() => {
  const root = document.querySelector(${JSON.stringify(root)});
  if (!root) return false;
  if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  document.getAnimations().forEach((a) => { try { a.finish(); } catch { /* an endless one */ } });
  const look = ${LOOK}, w = window.__uiGateFocus = { look, before: new Map(), done: new Set() };
  for (const el of [root, ...root.querySelectorAll("*")]) w.before.set(el, look(el));
  const start = document.createElement("span"); start.id = "ui-gate-focus-start"; start.tabIndex = -1; root.prepend(start); start.focus({ preventScroll: true });
  return document.activeElement === start;
})()`;
export const focusStep = (root: string): string => `(() => {
  document.getElementById("ui-gate-focus-start")?.remove();
  const root = document.querySelector(${JSON.stringify(root)}), el = document.activeElement, w = window.__uiGateFocus;
  if (!root || !el || el === document.body || !root.contains(el)) return { out: true };
  if (w.done.has(el)) return { out: true };
  w.done.add(el);
  document.getAnimations().forEach((a) => { try { a.finish(); } catch { /* an endless one */ } });
  const name = ${NAME};
  const p = []; for (let e = el; e && e !== document.body && p.length < 3; e = e.parentElement) p.unshift(name(e));
  const moves = (e) => (e.getAnimations ? e.getAnimations({ subtree: true }) : []).some((a) => a.effect && a.effect.target === e);
  const changed = (e) => w.before.has(e) && !moves(e) && w.before.get(e) !== w.look(e);
  const outlined = () => { const s = getComputedStyle(el); return s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0; };
  let seen = false;
  if (!w.before.has(el) || moves(el)) seen = outlined();
  else {
    seen = changed(el) || [...el.querySelectorAll("*")].some(changed);
    for (let e = el, n = 0; !seen && e !== root && n < 3; n++) { e = e.parentElement; seen = changed(e); }
  }
  return { out: false, path: p.join(" > "), seen };
})()`;
export const focusEnd = `(() => { document.getElementById("ui-gate-focus-start")?.remove(); delete window.__uiGateFocus; document.activeElement?.blur?.(); })()`;
