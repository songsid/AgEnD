/** M-5955: the Hub's fence against a wall clock that steps back: refused while behind, going on by itself once the clock is there again. */
import { describe, expect, it, vi } from "vitest";
import { createHubRoleClockFence, hubClockBehindLog } from "../src/hub/roles/clock-step.js";

describe("M-5955 the role clock fence", () => {
  it("never lets an earlier time through than one already used, and counts each step back once", () => {
    const fence = createHubRoleClockFence();
    expect([100, 100, 200].map((at) => fence.observe(at))).toEqual([true, true, true]); expect(fence.steps).toBe(0);
    expect([199, 50, 150, 199].map((at) => fence.observe(at))).toEqual([false, false, false, false]); expect(fence.steps).toBe(1);
    expect(fence.observe(200)).toBe(true); expect(fence.steps).toBe(1);
    expect([199, 300, 299].map((at) => fence.observe(at))).toEqual([false, true, false]); expect(fence.steps).toBe(3);
  });
  it("a time that is no time is refused and doesn't move the latest one", () => {
    const behind = vi.fn(), fence = createHubRoleClockFence(behind); fence.observe(100);
    expect([Number.NaN, Number.POSITIVE_INFINITY, 100.5].map((at) => fence.observe(at))).toEqual([false, false, false]);
    expect(behind).not.toHaveBeenCalled(); expect(fence.steps).toBe(1); expect(fence.observe(100)).toBe(true);
  });
  it("one line in the log for each time to reach again, in plain words, however many requests are refused", () => {
    const log = vi.fn(), fence = createHubRoleClockFence(hubClockBehindLog(log)), t = Date.UTC(2026, 11, 31, 2);
    fence.observe(t); for (const at of [t - 3_600_000, t - 3_599_000, t - 1]) fence.observe(at);
    expect(log.mock.calls).toEqual([["warn", "The Hub host's clock moved back: it says 2026-12-31T01:00:00.000Z but was already at 2026-12-31T02:00:00.000Z. Sign-ins and role checks are refused until it reaches 2026-12-31T02:00:00.000Z again, then they work by themselves. If the clock was wrong before and is right now, restarting the Hub usually ends the wait sooner.",
      { clock: "2026-12-31T01:00:00.000Z", until: "2026-12-31T02:00:00.000Z" }]]);
    fence.observe(t + 5); fence.observe(t); expect(log).toHaveBeenCalledTimes(2);
  });
});
