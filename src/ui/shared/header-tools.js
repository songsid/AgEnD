// #1523 N3 (§3.4, Q2 = A): the controls every page's header has, in one order on Chat, View, Details and Fleet —
//   Aa  text size, shared per device: S / M / L (View also keeps Fit, its own extra choice);
//   ◔   AI usage, unless the fleet turned it off (web.usage_panel: false — said by the page itself, no probe read).
//       #1673: on a wide screen it is a right rail beside the page (shown or hidden per device); ◔ toggles it. On a
//       narrower one, ◔ opens the dialog.
// The size is one attribute on the root (data-text-size); CSS turns it into one custom property the chat, Details and
// Fleet read (#1300: no style attribute). View's terminal multiplies its fitted size by VIEW_SCALE, as its density did.
import { html, useEffect, useLayoutEffect, useState } from "./app-html.js";
import { t } from "./app-i18n.js";
import { appStore, createStore, useStore } from "./app-store.js";
import { Icon } from "./ui-icons.js";
import { UsageBody, UsageCompactToggle, UsageDialog } from "./usage-dialog.js";
import { RailFrame } from "./side-rail.js";
import { TextSizeButton } from "./text-size.js";
export {
  TEXT_SIZE_KEY, VIEW_FIT_KEY, VIEW_FIT_RESTORED_KEY, TEXT_SIZES, VIEW_SCALE,
  loadTextSize, textSizeStore, initTextSize, setTextSize, setViewFit, TextSizeButton,
} from "./text-size.js";

const read = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k, v) => { try { localStorage.setItem(k, v); } catch { /* this page only */ } };

/** Whether the fleet serves the usage panel: the page says so (data-usage-panel); "0" only when turned off. */
export function usageOffered() {
  try { return document.body && document.body.dataset ? document.body.dataset.usagePanel !== "0" : true; } catch { return true; }
}

// #1673: the rail. Wide enough for it beside the sidebar and the page: RAIL_MEDIA (followed as it changes). Shown or
// hidden is this device's choice (agend_usage_rail; "1" = shown, "0" = hidden) — a layout choice, not synced (#1665).
// #1854 (rank 7): a device that never chose starts with it hidden — a quiet first page; ◔ shows it (and remembers).
export const RAIL_MEDIA = "(min-width: 1200px)";
export const RAIL_KEY = "agend_usage_rail";
/** The pages whose header has ◔ — the rail is theirs (Log's too: one frame on every tab of an instance). */
export const RAIL_PANELS = ["chat", "view", "log", "details", "fleet"];
export const usageRailStore = createStore({ open: false });
/** A page load: this device's choice; none made yet = hidden. */
export function initUsageRail() { usageRailStore.set({ open: read(RAIL_KEY) === "1" }); }
export function setUsageRail(open) { write(RAIL_KEY, open ? "1" : "0"); usageRailStore.set({ open: !!open }); }
const railQuery = () => { try { return typeof matchMedia === "function" ? matchMedia(RAIL_MEDIA) : null; } catch { return null; } };
/** Whether the screen is wide enough for the rail, now and as it changes. */
export function useRailWidth() {
  const [wide, setWide] = useState(() => !!railQuery()?.matches);
  useEffect(() => {
    const q = railQuery();
    if (!q) return undefined;
    const on = () => setWide(!!q.matches);
    on();
    if (typeof q.addEventListener === "function") { q.addEventListener("change", on); return () => q.removeEventListener("change", on); }
    if (typeof q.addListener === "function") { q.addListener(on); return () => q.removeListener(on); }
    return undefined;
  }, []);
  return wide;
}

/**
 * M-5465: the rail starts where the page's header ends (app.css reads --rail-top). Followed, because the header can wrap
 * to a second row, a notice can stand above it, and a page brings its own.
 */
function useRailTop(shown) {
  useLayoutEffect(() => {
    if (!shown || typeof ResizeObserver !== "function" || typeof MutationObserver !== "function") return undefined;
    const main = document.querySelector(".shell > .main"), rail = document.querySelector('.shell > .u-rail[data-trust="usage"]');
    if (!main || !rail) return undefined;
    const child = (el, name) => (el ? [...el.children].find((c) => c.classList.contains(name)) ?? null : null);
    let head = null;
    const place = () => {
      if (head) rail.style.setProperty("--rail-top", `${head.getBoundingClientRect().bottom - main.getBoundingClientRect().top}px`);
      else rail.style.removeProperty("--rail-top");
    };
    const sizes = new ResizeObserver(place);                    // the page's height moves when something appears above it
    const parts = new MutationObserver(() => watch());
    const watch = () => {
      const panel = child(main, "panel"); head = child(panel, "panel-head");
      sizes.disconnect(); parts.disconnect();
      for (const el of [main, panel]) if (el) parts.observe(el, { childList: true });
      for (const el of [panel, head]) if (el) sizes.observe(el);
      place();
    };
    watch();
    return () => { sizes.disconnect(); parts.disconnect(); };
  }, [shown]);
}

/**
 * The rail: beside the page on a wide screen, on the pages with ◔, while this device shows it. Its reads are its own
 * lease: they go on across navigation and end when it is hidden, the screen narrows, or it goes.
 */
export function UsageRail({ route }) {
  const wide = useRailWidth();
  const { open } = useStore(usageRailStore);
  const { instances = [] } = useStore(appStore);
  const instance = instances.find(item => item.name === route?.instance);
  const shown = !!(wide && open && route && RAIL_PANELS.includes(route.panel) && usageOffered() && instance?.capabilities?.usage !== false);
  useRailTop(shown);
  if (!shown) return null;
  return html`<${RailFrame} trust="usage" label=${t("view.usage.title_plain")} title=${t("view.usage.title")} tools=${html`<${UsageCompactToggle} />`}
    closeLabel=${t("app.usageHide")} onClose=${() => setUsageRail(false)}><${UsageBody} owner="usage-rail" /></${RailFrame}>`;
}

/**
 * ◔: on a wide screen, shows or hides the rail (#1673); otherwise the usage dialog (usage-dialog.js). It belongs to the navigation that opened it (`navKey`, #1408 §4; #1563
 * review): another route, the same route again, another tab of the panel or a language switch closes it, and its
 * reads and timer end with it — the dialog's lease is that navigation's.
 */
export function UsageButton({ navKey }) {
  const [openFor, setOpenFor] = useState(null);
  const wide = useRailWidth();
  const rail = useStore(usageRailStore);
  // Widening ends a dialog opened on the narrower screen — closed for good, not hidden while wide: narrowing again
  // (after the rail was hidden, or with this device's rail hidden) never brings it back (#1679 review).
  useEffect(() => { if (wide) setOpenFor(null); }, [wide]);
  if (!usageOffered()) return null;
  const open = !wide && openFor !== null && openFor === navKey;
  const click = () => (wide ? setUsageRail(!rail.open) : setOpenFor(navKey));
  return html`<button type="button" class="btn btn-ghost btn-sm hd-usage" onClick=${click} aria-label=${t("app.usage")} title=${t("app.usage")}
      aria-pressed=${wide ? (rail.open ? "true" : "false") : undefined}>
      <${Icon} name="chart" size=${16} /><span class="hide-narrow" aria-hidden="true">${t("app.usage")}</span></button>
    ${open ? html`<${UsageDialog} key=${navKey} owner=${navKey} onClose=${() => setOpenFor(null)} />` : null}`;
}

/** The shared controls, in the one order every page uses. `navKey`: the page's navigation (the usage dialog's owner). */
export function HeaderTools({ view = false, navKey, usage = true }) {
  return html`<${TextSizeButton} view=${view} />${usage ? html`<${UsageButton} navKey=${navKey} />` : null}`;
}
/** Where a page with no control of its own after the shared ones (Log) keeps the room Chat's ⋯ takes: the same box on every tab. */
export function HeaderSlot() {
  return html`<span class="icon-btn hd-slot" aria-hidden="true"></span>`;
}
