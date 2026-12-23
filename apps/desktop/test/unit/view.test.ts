import assert from "node:assert/strict";
import { test } from "node:test";
import { stringsFor } from "../../src/strings.js";
import { barView, type Status } from "../../src/view.js";

const en = stringsFor("en");
const status = (over: Partial<Status>): Status => ({
  state: "stopped", detail: "", label: "/scratch/ag", origin: "http://127.0.0.1:29411", canStart: false, canStop: false, proven: false, lostProofs: 0,
  dashboard: "closed", dashboardDetail: "", ...over,
});

test("the buttons follow what was proven, not the worded state", () => {
  // Right after Start: "starting", and nothing of the fleet exists yet that Stop could act on.
  const justStarted = barView(status({ state: "starting" }), en);
  assert.deepEqual([justStarted.startEnabled, justStarted.stopEnabled], [false, false]);
  const starting = barView(status({ state: "starting", canStop: true }), en);
  assert.deepEqual([starting.startEnabled, starting.stopEnabled], [false, true]);
  const stopped = barView(status({ state: "stopped", canStart: true }), en);
  assert.deepEqual([stopped.startEnabled, stopped.stopEnabled], [true, false]);
  for (const state of ["foreign", "unclear"] as const) {
    const doubt = barView(status({ state }), en);
    assert.deepEqual([doubt.startEnabled, doubt.stopEnabled], [false, false], state);
    assert.ok(doubt.stateText.length > 0 && doubt.hint.length > 0);
  }
});

test("a refused Stop is explained in the bar while the dashboard stays open", () => {
  const refused = barView(status({ state: "running", canStop: true, detail: "Refusing to stop the fleet from an agent session", dashboard: "open" }), en);
  assert.equal(refused.detail, "Refusing to stop the fleet from an agent session");
  assert.equal(refused.retryVisible, false);
  assert.equal(refused.stopEnabled, true);
});

test("a dashboard that did not open, or opened on its sign-in page, says so in the bar and offers to try again", () => {
  for (const dashboard of ["failed", "signin-page"] as const) {
    const view = barView(status({ state: "running", canStop: true, dashboard, dashboardDetail: "The dashboard could not be opened signed in." }), en);
    assert.equal(view.detail, "The dashboard could not be opened signed in.", dashboard);
    assert.equal(view.retryVisible, true, dashboard);
  }
  // The fleet's own trouble comes first when there is both.
  const both = barView(status({ state: "running", detail: "The fleet is still running after it was asked to stop", dashboard: "failed", dashboardDetail: "x" }), en);
  assert.equal(both.detail, "The fleet is still running after it was asked to stop");
  assert.equal(both.retryVisible, true);
});

test("no leftover of the dashboard is shown once the fleet is not running, and nothing when all is well", () => {
  for (const state of ["stopped", "starting", "stopping", "failed", "foreign", "unclear"] as const) {
    const view = barView(status({ state, dashboard: "failed", dashboardDetail: "old trouble" }), en);
    assert.deepEqual([view.detail, view.retryVisible], ["", false], state);
  }
  const fine = barView(status({ state: "running", canStop: true, dashboard: "open" }), en);
  assert.deepEqual([fine.detail, fine.retryVisible, fine.stateText], ["", false, "Running"]);
  assert.equal(fine.labelTitle, "/scratch/ag · http://127.0.0.1:29411");
});

test("the page under the bar never says \"opening\" once the dashboard has opened or has failed", () => {
  const running = (dashboard: Status["dashboard"]): ReturnType<typeof barView> => barView(status({ state: "running", canStop: true, dashboard, dashboardDetail: dashboard === "failed" || dashboard === "signin-page" ? en.signinFailed : "" }), en);
  // What the leader saw in the narrow-window screenshot of run 6: a failed dashboard under "Opening the dashboard…".
  assert.equal(running("failed").hint, "The dashboard is not open.");
  assert.equal(running("failed").detail, en.signinFailed);
  // Still on its way: the only time "opening" is true.
  assert.equal(running("closed").hint, en.hint.running);
  assert.equal(running("opening").hint, en.hint.running);
  // Showing, as the dashboard or as its sign-in page: the page under it has nothing to add.
  assert.equal(running("open").hint, "");
  assert.equal(running("signin-page").hint, "");
});

test("in every state, the page and the reason's row tell one story", () => {
  const states = ["stopped", "starting", "running", "stopping", "failed", "foreign", "unclear"] as const;
  const dashboards = ["closed", "opening", "open", "signin-page", "failed"] as const;
  let checked = 0;
  for (const language of ["en", "zh-TW"]) {
    const strings = stringsFor(language);
    for (const state of states) {
      for (const dashboard of dashboards) {
        for (const detail of ["", "The fleet is still running after it was asked to stop"]) {
          const view = barView(status({ state, dashboard, detail, dashboardDetail: dashboard === "failed" || dashboard === "signin-page" ? strings.signinFailed : "" }), strings);
          const what = `${language} ${state} ${dashboard} ${detail ? "with a reason" : ""}`;
          // "Opening the dashboard" is said only while the fleet runs and the dashboard is still on its way.
          if (view.hint === strings.hint.running) assert.ok(state === "running" && (dashboard === "closed" || dashboard === "opening"), what);
          // A failed dashboard is never described as opening, and is always named in the row.
          if (state === "running" && dashboard === "failed") {
            assert.equal(view.hint, strings.dashboardNotOpen, what);
            assert.ok(view.detail.length > 0 && view.retryVisible, what);
          }
          // Outside "running" the dashboard is not this page's subject at all.
          if (state !== "running") assert.ok(view.hint === strings.hint[state] && !view.retryVisible, what);
          assert.equal(view.stateText, strings.state[state], what);
          checked += 1;
        }
      }
    }
  }
  assert.equal(checked, 2 * 7 * 5 * 2);
});
