/**
 * What the shell's own page shows, worked out here from the fleet's state so that it can be tested without a page.
 * The page (ui/chrome.js) only puts these values into its elements.
 */
import { localizeReason } from "./reasons.js";
import type { FleetState, Snapshot } from "./controller.js";
import type { Strings } from "./strings.js";

export type DashboardState = "closed" | "opening" | "open" | "signin-page" | "failed";

/** Everything known about the fleet and the dashboard at one moment. No address with a code, no token. */
export interface Status extends Snapshot {
  dashboard: DashboardState;
  dashboardDetail: string;
}

export interface BarView {
  state: FleetState;
  stateText: string;
  label: string;
  /** The fleet's folder and address, for the label's tooltip. */
  labelTitle: string;
  startEnabled: boolean;
  stopEnabled: boolean;
  /** The sentence in the middle of the window, seen whenever the dashboard is not showing. */
  hint: string;
  /**
   * What went wrong, if anything. It is shown in a row of its own under the bar, which the dashboard never covers:
   * a refused Stop leaves the fleet running and the dashboard open, and the reason must still be readable.
   */
  detail: string;
  /** Offer "Try again" for the dashboard. In the bar too, for the same reason. */
  retryVisible: boolean;
}

/**
 * The sentence in the middle of the window. It must never contradict the reason's row above it: while the fleet runs,
 * "opening the dashboard" is said only while that is what is happening. Once the dashboard is showing (its own page
 * or its sign-in page) the page under it says nothing, and once it has failed the page says so.
 */
function hintFor(status: Status, strings: Strings): string {
  if (status.state !== "running") return strings.hint[status.state];
  if (status.dashboard === "failed") return strings.dashboardNotOpen;
  if (status.dashboard === "open" || status.dashboard === "signin-page") return "";
  return strings.hint.running;
}

export function barView(status: Status, strings: Strings): BarView {
  const dashboardTrouble = status.state === "running" && (status.dashboard === "failed" || status.dashboard === "signin-page");
  return {
    state: status.state,
    stateText: strings.state[status.state],
    label: status.label,
    labelTitle: `${status.label} · ${status.origin}`,
    // The buttons follow what the last look at the fleet proved, not the worded state: Stop is not offered in the
    // moment after Start when no fleet process exists yet, and neither is offered while anything is in doubt.
    startEnabled: status.canStart,
    stopEnabled: status.canStop,
    hint: hintFor(status, strings),
    // Written in English where it arose (and logged so); shown in the window's language.
    detail: localizeReason(status.detail !== "" ? status.detail : dashboardTrouble ? status.dashboardDetail : "", strings.lang),
    retryVisible: dashboardTrouble,
  };
}
