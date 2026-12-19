import { performance } from "node:perf_hooks";
import { afterEach, expect, it, vi } from "vitest";
import { startEventLoopWatch } from "../src/event-loop-watch.js";
import { countHubRequest, watchHubWork } from "../src/hub-stall-work.js";
import { HubCore, withHubCallback, withHubOperation } from "../src/hub/http/core.js";
import { resetSyncWorkAttributionForTests } from "../src/sync-work-attribution.js";
import { rigs, world } from "./helpers/hub-owner-manage-world.js";
import { s3bRig } from "./helpers/hub-s3b-rig.js";

afterEach(async () => {
  for (const r of rigs.splice(0)) await r.close();
  vi.restoreAllMocks();
  vi.useRealTimers();
  resetSyncWorkAttributionForTests();
});

it("counts dispatches, including refusals, independently of transactions and never records request data", async () => {
  const r = await s3bRig();
  const admin = await r.signIn("admin");
  const work = watchHubWork();
  try {
    expect((await r.call(admin, "GET", "/hub/v1/rooms?v=2")).status).toBe(200);
    expect((await r.call(admin, "GET", "/hub/v1/rooms")).status).toBe(200);
    await r.call(null, "POST", "/hub/v1/rooms", {});
    await r.call(null, "GET", "/hub/v1/rooms/private-id/messages?after=private-value");
    await r.call(null, "GET", "/hub/v1/rooms/another-id/messages");
    countHubRequest("/hub/v1/private-path", "PRIVATE", true);
    await r.http.refreshEligibility!();
    work.probe(true);
    const snapshot = work.finishWindow(true);
    expect(snapshot.hubRequests).toEqual({
      "GET rooms.v2": 1, "GET rooms.legacy": 1, "POST rooms": 1,
      "GET rooms/*/messages": 2, "OTHER other": 1,
    });
    expect(JSON.stringify(snapshot)).not.toMatch(/private|another-id/i);
    const calls = (name: string) => snapshot.hubWorkInLongestProbeGap?.find(v => v.caller === name)?.calls;
    expect(calls("hub.http.rooms")).toBeGreaterThan(3);
    expect(calls("hub.eligibility")).toBeGreaterThan(0);
  } finally { work.stop(); await r.close(); }
});

it("retains short outer calls in only the worst probe, and rolls request totals at every check", async () => {
  const r = await s3bRig();
  const core = new HubCore(r.httpDeps, r.sql);
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const warn = vi.fn();
  const histogram = { max: 0, mean: 0, percentile: () => 0, enable: () => true, disable: () => true, reset() {} };
  const w = startEventLoopWatch({ logger: { warn }, histogram, probeMs: 100, intervalMs: 30_000,
    gcObserver: () => ({ observe() {}, disconnect() {}, takeRecords: () => [] }) });
  try {
    countHubRequest("/hub/v1/session", "POST", false);
    w.check();
    expect(warn).not.toHaveBeenCalled();
    histogram.max = 1_800e6;
    countHubRequest("/hub/v1/rooms", "GET", true);
    core.atomic(() => { now += 800; });
    vi.advanceTimersByTime(100);
    await withHubOperation("hub.sse.project", async () => {
      core.atomic(() => core.atomic(() => { now += 12; }));
      await Promise.resolve();
      now += 1_620;
      withHubCallback("hub.sse.heartbeat", () => core.atomic(() => { now += 3; }));
      core.atomic(() => { now += 7; });
    });
    expect(() => core.atomic(() => { now += 1; throw Error("fixture"); })).toThrow("fixture");
    vi.advanceTimersByTime(100);
    core.atomic(() => { now += 900; });
    w.check();
    expect(warn.mock.calls[0]![0]).toMatchObject({
      hubRequests: { "GET rooms.v2": 1 }, longestProbeGap: { gapMs: 1643 },
      hubWorkInLongestProbeGap: [
        { caller: "hub.sse.project", calls: 2, durationMs: 19 },
        { caller: "hub.sse.heartbeat", calls: 1, durationMs: 3 },
        { caller: "hub.atomic", calls: 1, durationMs: 1 },
      ],
    });
    expect(warn.mock.calls[0]![0].hubRequests).toEqual({ "GET rooms.v2": 1 });
    w.check();
    expect(warn.mock.calls[1]![0].hubWorkInLongestProbeGap).toBeNull();
    expect(warn.mock.calls[1]![0].hubRequests).toEqual({});
  } finally { w.stop(); vi.useRealTimers(); vi.restoreAllMocks(); await r.close(); }
});

it("attributes member owner views without counting them as HTTP requests", async () => {
  const w = await world();
  const work = watchHubWork();
  try {
    await w.call(w.link, "view", {});
    work.probe(true);
    const snapshot = work.finishWindow(true);
    expect(snapshot.hubRequests).toEqual({});
    expect(snapshot.hubWorkInLongestProbeGap?.map(item => item.caller)).toContain("hub.owner");
  } finally { work.stop(); }
});
