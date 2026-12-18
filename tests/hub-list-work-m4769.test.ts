import { afterEach, expect, it, vi } from "vitest";
import { performance } from "node:perf_hooks";
import { HubCore, listCheckpoint, withHubOperation } from "../src/hub/http/core.js";
import { resetSyncWorkAttributionForTests, slowSyncWorkSince } from "../src/sync-work-attribution.js";
import { s3bRig } from "./helpers/hub-s3b-rig.js";

afterEach(() => {
  vi.restoreAllMocks();
  resetSyncWorkAttributionForTests();
});

it("lets pending I/O run between checks when a list exhausts its slice", async () => {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const checkpoint = listCheckpoint();
  let turns = 0;
  setImmediate(() => { turns++; });
  await checkpoint();
  expect(turns).toBe(0);
  now = 20;
  await checkpoint();
  expect(turns).toBe(1);
  setImmediate(() => { turns++; });
  await checkpoint();
  expect(turns).toBe(1);
  now = 40;
  await checkpoint();
  expect(turns).toBe(2);
});

it("attributes only synchronous work across awaits and counts nested savepoints once", async () => {
  const r = await s3bRig();
  try {
    const core = new HubCore(r.httpDeps, r.sql);
    let now = 0;
    resetSyncWorkAttributionForTests();
    vi.spyOn(performance, "now").mockImplementation(() => now);
    await withHubOperation("hub.http.rooms", async () => {
      await Promise.resolve();
      now += 1000;
      core.atomic(() => core.atomic(() => { now += 55; }));
    });
    expect(() => core.atomic(() => { now += 65; throw Error("fixture"); })).toThrow("fixture");
    expect(slowSyncWorkSince(0, now)).toMatchObject([
      { caller: "hub.http.rooms", durationMs: 55 },
      { caller: "hub.atomic", durationMs: 65 },
    ]);
  } finally { vi.restoreAllMocks(); await r.close(); }
});

it("installs the pending-question index on existing Hubs without changing the schema floor", async () => {
  const r = await s3bRig();
  try {
    r.db.exec("DROP INDEX hub_direct_pending");
    await r.restartHttp();
    const plan = r.db.prepare(`EXPLAIN QUERY PLAN SELECT COUNT(*) AS n FROM hub_messages
      WHERE exposure_id=? AND id<>? AND created_at<? AND answer_id IS NULL
      AND stage IN ('queued','delivered','consumed')`).all("agent", "question", 10);
    expect(plan).toContainEqual(expect.objectContaining({ detail: expect.stringContaining("hub_direct_pending") }));
  } finally { await r.close(); }
});
