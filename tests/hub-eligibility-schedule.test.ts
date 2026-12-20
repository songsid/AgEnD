import { afterEach, expect, it, vi } from "vitest";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { createHubDirectoryAdmission } from "../src/hub/directory/admission.js";
import { HubCore } from "../src/hub/http/core.js";
import { createHubEligibilityRefresh, HUB_ELIGIBILITY_REFRESH_MS, HUB_ELIGIBILITY_RETRY_MS, scheduleEligibilityRefresh } from "../src/hub/eligibility-refresh.js";

let rig: Awaited<ReturnType<typeof s3bRig>> | undefined;
afterEach(async () => { vi.useRealTimers(); await rig?.close(); rig = undefined; });

async function setup() {
  let now = Date.now();
  const r = rig = await s3bRig({ now: () => now });
  const reads = createHubDirectoryAdmission(() => true);
  const core = new HubCore({ ...r.httpDeps, directoryReads: reads }, r.sql);
  const people = [];
  for (let i = 0; i < 6; i++) {
    people.push(r.addPerson("user" + i));
    await r.signIn("user" + i);
    now++;
  }
  now += HUB_ELIGIBILITY_REFRESH_MS;
  return { r, people, reads, core, refresh: createHubEligibilityRefresh(core), advance(ms: number) { now += ms; } };
}

it("drains full turns sooner, polls slowly after a partial turn and never rearms after shutdown", async () => {
  vi.useFakeTimers();
  let finish!: (n: number) => void;
  const tick = vi.fn().mockResolvedValueOnce(4).mockResolvedValueOnce(1)
    .mockImplementation(() => new Promise<number>(resolve => { finish = resolve; }));
  const stop = scheduleEligibilityRefresh(tick);
  await vi.advanceTimersByTimeAsync(15_999);
  expect(tick).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(15_000);
  expect(tick).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(tick).toHaveBeenCalledTimes(3);
  stop(); finish(4);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(tick).toHaveBeenCalledTimes(3);
});

it("shares a full turn between overdue people and groups and retries unavailable sets only after 15 minutes", async () => {
  const { r, people, refresh, advance } = await setup();
  const groups = vi.fn(async (_who: unknown) => ({ kind: "unknown" as const }));
  Object.assign(r.directory, { groupPolicy: "ad-direct-guid", readPolicyGroups: groups });
  r.db.prepare("INSERT INTO hub_people_groups SELECT person,'','{}',last_checked_at,last_checked_at FROM hub_people").run();
  const checks = vi.spyOn(r.directory, "checkEligibility");
  expect(await refresh.tick()).toBe(4);
  expect(checks.mock.calls.map(([who]) => who)).toEqual(people.slice(0, 2));
  expect(groups).toHaveBeenCalledTimes(2);
  await refresh.tick(); await refresh.tick();
  expect(groups).toHaveBeenCalledTimes(6);
  advance(HUB_ELIGIBILITY_RETRY_MS - 1);
  expect(await refresh.tick()).toBe(0);
  advance(1);
  expect(await refresh.tick()).toBe(4);
  expect(groups).toHaveBeenCalledTimes(10);
});

it("leaves eight slots free and skips an already admitted person", async () => {
  const { r, reads, people, refresh } = await setup();
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const pending = Array.from({ length: 24 }, (_, i) => reads.withLoginRead("login" + i, () => held));
  try {
    expect(await refresh.tick()).toBe(0);
    await reads.withLoginRead("interactive", async () => true);
  } finally { release(); await Promise.all(pending); }
  const checks = vi.spyOn(r.directory, "checkEligibility");
  await reads.withDirectoryRead(people[0]!, () => refresh.tick());
  expect(checks.mock.calls.map(([who]) => who)).toEqual(people.slice(1, 5));
});

it("fills a group-only turn past an already admitted person", async () => {
  const { r, reads, people, refresh } = await setup();
  const groups = vi.fn(async (_who: unknown) => ({ kind: "unknown" as const }));
  Object.assign(r.directory, { groupPolicy: "ad-direct-guid", readPolicyGroups: groups });
  r.db.prepare("INSERT INTO hub_people_groups SELECT person,'','{}',last_checked_at,last_checked_at FROM hub_people").run();
  r.db.prepare("UPDATE hub_people SET last_checked_at=last_checked_at+?").run(HUB_ELIGIBILITY_REFRESH_MS);
  expect(await reads.withDirectoryRead(people[0]!, () => refresh.tick())).toBe(4);
  expect(groups.mock.calls.map(call => call[0])).toEqual(people.slice(1, 5));
});

it("skips overlapping ticks and a queued key refreshed by Check now", async () => {
  const { r, people, core, refresh } = await setup();
  const check = r.directory.checkEligibility.bind(r.directory);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const calls = vi.spyOn(r.directory, "checkEligibility").mockImplementationOnce(async who => { await held; return check(who); });
  const first = refresh.tick();
  expect(await refresh.tick()).toBe(0);
  await core.readEligibility(people[1]!);
  release();
  expect(await first).toBe(3);
  expect(calls.mock.calls.map(([who]) => who)).toEqual(people.slice(0, 4));
});
