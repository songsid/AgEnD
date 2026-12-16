import { afterEach, expect, it, vi } from "vitest";
import { getUsageSnapshot, refreshUsageAccount, setUsageFetcherForTests } from "../src/usage/usage-api.js";
import { setUsageProvidersForTests, type ProviderUsage } from "../src/usage/providers.js";
import { measured, projected } from "../src/usage/read-receipt.js";

const start = "2026-12-01T00:00:00.000Z";
const later = "2026-12-01T00:01:00.000Z";
const metric = { type: "percent", label: "Weekly", used: 0 } as const;
const good = { status: "ok", metrics: [metric] } as const;
const press = () => refreshUsageAccount("demo", () => ["demo"], () => true);

afterEach(() => {
  setUsageProvidersForTests(null);
  setUsageFetcherForTests(null);
  vi.useRealTimers();
});

it("times each service independently and never promotes a local reading to a service response", async () => {
  vi.useFakeTimers({ now: new Date(start) });
  const row = (id: string, delay: number, extra: Partial<ProviderUsage> = {}) => ({
    id, name: id, fetch: async () => {
      await new Promise(resolve => setTimeout(resolve, delay));
      return { ...good, metrics: [metric], ...extra };
    },
  });
  setUsageProvidersForTests([row("demo", 20), row("second", 800, { via: "usage-signin" }),
    row("muse", 30, { observedAt: start }), row("local", 10, { observedAt: start })]);
  const pending = getUsageSnapshot();
  await vi.advanceTimersByTimeAsync(800);
  const { providers } = await pending;
  const [a, b, c, d] = providers.map(p => p.read!);
  expect(a).toMatchObject({ requestedAt: start, result: "read", source: "service",
    serviceAt: "2026-12-01T00:00:00.020Z", recordedAt: "2026-12-01T00:00:00.020Z" });
  expect(b).toMatchObject({ source: "signin", serviceAt: "2026-12-01T00:00:00.800Z" });
  expect(c).toMatchObject({ source: "reply", result: "record", recordedAt: start });
  expect(d).toMatchObject({ source: "statusline", recordedAt: start });
  expect([c?.serviceAt, d?.serviceAt]).toEqual([undefined, undefined]);
  vi.setSystemTime(new Date(later));
  expect((await getUsageSnapshot()).providers).toEqual(providers);
});

it("keeps successful clocks through a failure, Retry-After, and a throttled press", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(start) });
  const fetch = vi.fn(async (): Promise<Omit<ProviderUsage, "id" | "name">> => ({ ...good, metrics: [metric] }));
  setUsageProvidersForTests([{ id: "demo", name: "demo", fetch }]);
  await getUsageSnapshot();
  vi.setSystemTime(new Date(later));
  fetch.mockResolvedValueOnce({ status: "error", metrics: [], error: "rate limited", retryAfterSec: 90 });
  const retryAt = "2026-12-01T00:02:30.000Z";
  const limited = await press();
  expect(limited?.row.read).toMatchObject({ result: "saved", reason: "rate", retryAt, serviceAt: start, recordedAt: start, requestedAt: later });
  vi.setSystemTime(Date.now() + 10_000);
  const wait = await press();
  expect(wait?.row.read).toMatchObject({ requestedAt: new Date().toISOString(), result: "waiting", retryAt, reason: "rate", recordedAt: start });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect((await getUsageSnapshot()).providers[0]?.read).toMatchObject({ result: "saved", requestedAt: later, reason: "rate" });
});

it("does not expose the service clock when the saved reading is no longer eligible", () => {
  const visible: ProviderUsage = { id: "demo", name: "demo", status: "ok", metrics: [] };
  const before = measured({ ...visible, via: "usage-signin", metrics: [metric] }, start, later);
  const after = projected(before, visible);
  expect(after.read).toEqual({ source: "none", requestedAt: start, completedAt: later, result: "empty", reason: "unavailable" });
});

it("distinguishes a local cooldown from a provider refusal and never moves a reply's time", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(later) });
  const fetch = vi.fn(async () => ({ ...good, metrics: [metric], observedAt: start }));
  setUsageProvidersForTests([{ id: "demo", name: "demo", fetch }]);
  await getUsageSnapshot();
  const first = await press();
  expect(first?.row.read).toMatchObject({ result: "unchanged", source: "statusline", recordedAt: start });
  expect(first?.row.read?.serviceAt).toBeUndefined();
  vi.setSystemTime(Date.now() + 4000);
  const blocked = await press();
  expect(blocked?.retryAfterSec).toBe(26);
  expect(blocked?.row.read).toMatchObject({ result: "waiting", reason: "cooldown", recordedAt: start, retryAt: "2026-12-01T00:01:30.000Z" });
  expect((await getUsageSnapshot(true)).providers[0]?.read).toEqual(blocked?.row.read);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("a failed first read has a request time and reason but no invented service or record time", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(start) });
  setUsageProvidersForTests([{ id: "demo", name: "demo", fetch: async () => ({
    status: "error", error: "Could not reach demo", metrics: [],
  }) }]);
  const read = (await getUsageSnapshot()).providers[0]?.read;
  expect(read).toEqual({ source: "service", result: "failed", reason: "transient", requestedAt: start, completedAt: start });
});

it("a local-only projection drops the old service wait even on the identical observation", () => {
  const row: ProviderUsage = { id: "claude", name: "Claude", ...good, metrics: [metric], observedAt: start };
  const previous = measured(row, later, later);
  previous.read.result = "waiting";
  previous.read.reason = "cooldown";
  previous.read.retryAt = later;
  const now = projected(previous, { ...row, recordOnly: true });
  expect(now.read).toEqual({ source: "statusline", result: "unchanged", requestedAt: later, completedAt: later, recordedAt: start });
});

it("every forced batch checks Muse reply files even while the direct account waits", async () => {
  vi.useFakeTimers({ now: new Date(start), toFake: ["Date"] });
  const local = vi.fn(async () => ({ ...good, metrics: [metric], observedAt: new Date().toISOString() }));
  const direct = vi.fn(async () => ({ ...good, metrics: [metric] }));
  setUsageProvidersForTests([{ id: "muse", name: "Muse", fetch: local }, { id: "demo", name: "Demo", fetch: direct }]);
  await getUsageSnapshot(true);
  vi.advanceTimersByTime(1000);
  const result = await getUsageSnapshot(true);
  expect(result.providers[0]?.read).toMatchObject({ source: "reply", result: "record", recordedAt: new Date().toISOString() });
  expect(result.providers[1]?.read?.result).toBe("waiting");
  expect(local).toHaveBeenCalledTimes(2);
  expect(direct).toHaveBeenCalledOnce();
});
