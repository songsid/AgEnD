// Shared text-size control and store (W2-9): lets Hub import Aa without pulling Fleet's usage-dialog.js.
import { html } from "./app-html.js";
import { t } from "./app-i18n.js";
import { createStore, useStore } from "./app-store.js";
import { Icon } from "./ui-icons.js";

export const TEXT_SIZE_KEY = "agend_text_size";
export const VIEW_FIT_KEY = "agend_view_fit";
/** #1869: set once this device's View Fit was put back (a size chosen on another page used to turn it off). */
export const VIEW_FIT_RESTORED_KEY = "agend_view_fit_1869";
const LEGACY_DENSITY_KEY = "agend_view_density";
export const TEXT_SIZES = ["s", "m", "l"];
/** View's terminal: its fitted size times this (S / M / L are View's old compact / – / comfortable). */
export const VIEW_SCALE = { s: 0.8, m: 1, l: 1.25 };

const read = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k, v) => { try { localStorage.setItem(k, v); } catch { /* this page only */ } };

/**
 * This device's choice: `agend_text_size` (+ View's Fit), else — once — from View's `agend_view_density`:
 * comfortable → L, compact → S (Fit off); fit, or nothing → M with View on Fit (View's default, as before).
 * #1869: until then any page's S / M / L also turned View's Fit off, so a Fit off from before is put back once.
 */
export function loadTextSize() {
  let size = read(TEXT_SIZE_KEY), fit = read(VIEW_FIT_KEY);
  if (!TEXT_SIZES.includes(size)) {
    const legacy = read(LEGACY_DENSITY_KEY);
    size = legacy === "comfortable" ? "l" : legacy === "compact" ? "s" : "m";
    fit = legacy === "comfortable" || legacy === "compact" ? "0" : "1";
    write(TEXT_SIZE_KEY, size); write(VIEW_FIT_KEY, fit); write(VIEW_FIT_RESTORED_KEY, "1");
  }
  if (read(VIEW_FIT_RESTORED_KEY) !== "1") {
    if (fit === "0") { fit = "1"; write(VIEW_FIT_KEY, fit); }
    write(VIEW_FIT_RESTORED_KEY, "1");
  }
  return { size, viewFit: fit !== "0" };
}

export const textSizeStore = createStore({ size: "m", viewFit: true });
function apply(st) { try { document.documentElement.dataset.textSize = st.size; } catch { /* no document */ } }
textSizeStore.subscribe(apply);
let listeningOn = null;     // the window whose storage events it follows (one page, one window)
/** A page load: this device's choice, on the root; another tab's choice follows (the storage event). */
export function initTextSize() {
  const st = loadTextSize();
  textSizeStore.set(st);
  apply(st);
  if (typeof window !== "undefined" && window !== listeningOn && typeof window.addEventListener === "function") {
    listeningOn = window;
    window.addEventListener("storage", (e) => { if (!e || e.key === TEXT_SIZE_KEY || e.key === VIEW_FIT_KEY || e.key === null) textSizeStore.set(loadTextSize()); });
  }
}
/**
 * A size chosen anywhere is the size everywhere. View's Fit is left only from View's own Aa (`view`): a size chosen on
 * another page keeps View on Fit (#1869).
 */
export function setTextSize(size, { view = false } = {}) {
  if (!TEXT_SIZES.includes(size)) return;
  write(TEXT_SIZE_KEY, size);
  if (view) write(VIEW_FIT_KEY, "0");
  textSizeStore.set((s) => ({ size, viewFit: view ? false : s.viewFit }));
}
export function setViewFit() { write(VIEW_FIT_KEY, "1"); textSizeStore.set((s) => ({ ...s, viewFit: true })); }

/**
 * Aa: S → M → L → S; on View, Fit → S → M → L → Fit. Every page's button is as wide as its widest name (Fit's
 * included): switching pages or sizes never moves the controls beside it.
 */
export function TextSizeButton({ view = false }) {
  const st = useStore(textSizeStore);
  const cur = view && st.viewFit ? "fit" : st.size;
  const order = view ? ["fit", ...TEXT_SIZES] : TEXT_SIZES;
  const next = order[(order.indexOf(cur) + 1) % order.length];
  const name = t(`app.textSize_${cur}`);
  const label = t("app.textSize", name);
  return html`<button type="button" class="btn btn-ghost btn-sm hd-text" onClick=${() => (next === "fit" ? setViewFit() : setTextSize(next, { view }))}
    title=${label} aria-label=${label}><${Icon} name="type" size=${16} /><span class="hide-narrow" aria-hidden="true"><span class="hd-text-names">${
      ["fit", ...TEXT_SIZES].map(k => html`<span key=${k} class=${k === cur ? "on" : undefined}>${t(`app.textSize_${k}`)}</span>`)}</span></span></button>`;
}
