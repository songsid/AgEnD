import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { onUsageSnapshot, usageRefreshContext, getUsageSnapshot, refreshUsageAccount, setUsageFetcherForTests } from "../src/usage/usage-api.js";
import { type ProviderUsage, setUsageProvidersForTests } from "../src/usage/providers.js";

afterEach(() => {
  setUsageProvidersForTests(null);
  setUsageFetcherForTests(null);
  vi.useRealTimers();
});

it("identifies the cached source for diagnostics without fetching or echoing a submitted id", async () => {
  const fetch = vi.fn(async () => ({ status: "ok" as const, metrics: [], via: "usage-signin" as const }));
  setUsageProvidersForTests([
    { id: "claude:work", name: "Claude", profile: "work", fetch },
    { id: "claude:other", name: "Claude", profile: "other", fetch: async () => ({
      status: "ok", metrics: [], hintI18n: { key: "usage.hint.statusline_token_minutes" },
    }) },
  ]);
  await getUsageSnapshot();
  expect(usageRefreshContext("claude:work")).toEqual({ profile: "work", source: "token" });
  expect(usageRefreshContext("claude:other")).toEqual({ profile: "other", source: "statusline" });
  expect(usageRefreshContext("claude:submitted")).toBeNull();
  expect(fetch).toHaveBeenCalledOnce();
});

async function fixture() {
  vi.useFakeTimers({ toFake: ["Date"] });
  setUsageFetcherForTests(null);
  const rows = ["one:a", "one:b", "two:a"].map(id => ({
    id, name: id, fetch: vi.fn(async (): Promise<Omit<ProviderUsage, "id" | "name">> => ({ status: "ok", plan: "old", metrics: [] })),
  }));
  setUsageProvidersForTests(rows);
  const snapshot = await getUsageSnapshot();
  for (const row of rows) row.fetch.mockClear();
  return { rows, snapshot, press: (id: string) => refreshUsageAccount(id, () => rows.map(r => r.id), () => true) };
}

it("updates just the visible account, keeps the full snapshot clock and floors only repeated account clicks", async () => {
  const { rows, snapshot, press } = await fixture();
  vi.setSystemTime(Date.now() + 1_000);
  rows[0]!.fetch.mockResolvedValueOnce({ status: "ok", plan: "new", metrics: [] });
  await Promise.all([press("one:a"), press("one:a"), press("one:b"), press("two:a")]);
  expect(rows.map(r => r.fetch.mock.calls.length)).toEqual([1, 1, 1]);
  const result = await getUsageSnapshot();
  expect(result.fetchedAt).toBe(snapshot.fetchedAt);
  expect(result.providers.map(p => p.plan)).toEqual(["new", "old", "old"]);
  vi.setSystemTime(Date.now() + 30_000);
  await press("one:b");
  expect(rows[1]!.fetch).toHaveBeenCalledTimes(2);
});

it("honors Retry-After beyond the click floor, rejects hidden or unknown ids and revoked reads", async () => {
  const { rows, press } = await fixture();
  expect(await press("other")).toBeNull();
  expect(await refreshUsageAccount("one:a", () => [], () => true)).toBeNull();
  expect(await refreshUsageAccount("one:a", () => ["one:a"], () => false)).toBeNull();
  rows[0]!.fetch.mockResolvedValueOnce({ status: "error", error: "rate limit", hint: "retry-after:90", metrics: [] });
  await press("one:a");
  vi.setSystemTime(Date.now() + 31_000);
  await press("one:b");
  expect(rows.map(r => r.fetch.mock.calls.length)).toEqual([1, 0, 0]);
});

it("serves cached snapshots during renewal and floors the account from the actual read", async () => {
  const { rows, snapshot, press } = await fixture();
  const active = () => rows.map(r => r.id);
  let release!: () => void, entered!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  const refresh = refreshUsageAccount("one:a", active, () => true, async () => {
    entered();
    await held;
    return true;
  });
  await started;
  try {
    const cached = Promise.all([getUsageSnapshot(), getUsageSnapshot(false, undefined, { allowStale: true })]);
    expect(await Promise.race([cached, new Promise(resolve => setImmediate(() => resolve("blocked")))]))
      .toEqual([snapshot, snapshot]);
    vi.setSystemTime(Date.now() + 31_000);
    expect(await press("one:a")).toMatchObject({ inProgress: true, row: { read: { result: "busy" } } });
    await press("one:b");
    await press("two:a");
    expect(rows.map(r => r.fetch.mock.calls.length)).toEqual([0, 1, 1]);
  } finally {
    release();
    await refresh;
  }
  await press("one:b");
  expect(rows.map(r => r.fetch.mock.calls.length)).toEqual([1, 1, 1]);
});

function gate() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}

it("waits for a full round started during renewal before rechecking the snapshot", async () => {
  const { rows } = await fixture();
  const renewal = gate(), round = gate(), fetching = gate();
  const refresh = refreshUsageAccount("one:a", () => ["one:a"], () => true, async () => {
    await renewal.wait;
    return true;
  });
  vi.setSystemTime(Date.now() + 31_000);
  rows[1]!.fetch.mockImplementationOnce(async () => {
    fetching.release();
    await round.wait;
    return { status: "ok", plan: "full", metrics: [] };
  });
  const full = getUsageSnapshot(true);
  await fetching.wait;
  renewal.release();
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(rows[0]!.fetch).toHaveBeenCalledOnce();
  } finally {
    round.release();
    await full;
  }
  expect(await refresh).toBeNull(); // The full round replaced the original snapshot.
});

it("a forced snapshot waits for the row and reads every other eligible account", async () => {
  const { rows, press } = await fixture();
  const reading = gate(), provider = gate();
  rows[0]!.fetch.mockImplementationOnce(async () => {
    reading.release();
    await provider.wait;
    return { status: "ok", plan: "updated", metrics: [] };
  });
  const refresh = press("one:a");
  await reading.wait;
  const full = getUsageSnapshot(true);
  provider.release();
  await refresh;
  expect((await full).providers[0]?.plan).toBe("updated");
  expect(rows.map(row => row.fetch.mock.calls.length)).toEqual([1, 1, 1]);
});

it.each(["revoked", "hidden", "vendor cooldown", "force floor"])(
  "rechecks %s after renewal and a concurrent full round", async mode => {
    const { rows } = await fixture();
    let live = true, shown = true;
    const result = await refreshUsageAccount("one:a", () => shown ? ["one:a"] : [], () => live, async (_row, current) => {
      vi.setSystemTime(Date.now() + 301_000);
      if (mode === "vendor cooldown") {
        rows[1]!.fetch.mockResolvedValueOnce({ status: "error", error: "rate limit", hint: "retry-after:90", metrics: [] });
      }
      await getUsageSnapshot(mode === "force floor");
      live = mode !== "revoked";
      shown = mode !== "hidden";
      expect(current()).toBe(live && shown);
      return "renewed" as const;
    });
    if (live && shown) expect(result?.row.plan).toBe("old");
    else expect(result).toBeNull();
    expect(rows[0]!.fetch).toHaveBeenCalledOnce(); // Full round only.
  },
);

it("does not carry a renewal across a change of fleet configuration", async () => {
  const home = mkdtempSync(join(tmpdir(), "usage-owner-"));
  vi.stubEnv("AGEND_HOME", home);
  try {
    const { rows } = await fixture();
    const result = await refreshUsageAccount("one:a", () => ["one:a"], () => true, async (_row, current) => {
      writeFileSync(join(home, "fleet.yaml"), "instances: {}\n");
      vi.setSystemTime(Date.now() + 301_000);
      await getUsageSnapshot();
      expect(current()).toBe(false);
      return "renewed" as const;
    });
    expect(result).toBeNull();
    expect(rows[0]!.fetch).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

it("reports an account cooldown and honors service-wide Retry-After without changing the cached provider", async () => {
  const { rows, press } = await fixture();
  expect(await press("one:a")).toEqual({ row: expect.objectContaining({ id: "one:a" }) });
  vi.setSystemTime(Date.now() + 12_250);
  expect(await press("one:a")).toMatchObject({ retryAfterSec: 18 });
  expect(rows[1]!.fetch).not.toHaveBeenCalled();
  expect((await getUsageSnapshot()).providers[1]).not.toHaveProperty("retryAfterSec");
  vi.setSystemTime(Date.now() + 17_750);
  rows[1]!.fetch.mockResolvedValueOnce({ status: "error", error: "rate limited", retryAfterSec: 90, metrics: [] });
  expect(await press("one:b")).toMatchObject({ retryAfterSec: 90 });
  vi.setSystemTime(Date.now() + 31_000);
  expect(await press("one:a")).toMatchObject({ retryAfterSec: 59 });
  expect(rows[0]!.fetch).toHaveBeenCalledOnce();
});

it.each(["direct", "new", "old", "equal", "future", "missing"] as const)("reports freshness for %s observations", async mode => {
  const { rows, press } = await fixture();
  const at = Date.now();
  rows[0]!.fetch.mockImplementationOnce(async () => {
    vi.setSystemTime(at + 100);
    const offset = { direct: 0, new: 50, old: -600_000, equal: 0, future: 200, missing: 0 }[mode];
    return { status: "ok", plan: "old", metrics: mode === "missing" ? [] : [{ type: "percent", label: "Weekly", used: 42 }],
      ...(mode === "direct" || mode === "missing" ? {} : { observedAt: new Date(at + offset).toISOString() }) };
  });
  expect(!!(await press("one:a"))?.updated).toBe(mode === "direct" || mode === "new");
});

it("keeps another vendor's Retry-After out of the pressed account's read and feedback", async () => {
  const { rows, press } = await fixture();
  rows[2]!.fetch.mockResolvedValueOnce({ status: "error", error: "rate limited", retryAfterSec: 90, metrics: [] });
  expect(await press("two:a")).toMatchObject({ retryAfterSec: 90 });

  rows[0]!.fetch.mockResolvedValueOnce({ status: "ok", plan: "new", metrics: [] });
  const result = await press("one:a");
  expect(rows[0]!.fetch).toHaveBeenCalledOnce();
  expect(result?.row.plan).toBe("new");
  expect(result?.retryAfterSec).toBeUndefined();
});

it("does not report last-known usage-sign-in meters as updated after a 503", async () => {
  const { rows, press } = await fixture();
  const provider = rows[0]!;
  const metrics = [{ type: "percent" as const, label: "Weekly", used: 42 }];
  provider.fetch.mockResolvedValueOnce({ status: "ok", via: "usage-signin", metrics });
  expect((await press("one:a"))?.row.metrics).toEqual(metrics);

  vi.setSystemTime(Date.now() + 31_000);
  provider.fetch.mockImplementationOnce(async () => {
    // Completion is later than the press, but the direct reading has no observedAt.
    vi.setSystemTime(Date.now() + 100);
    return { status: "error", via: "usage-signin", error: "HTTP 503", metrics: [] };
  });
  const result = await press("one:a");
  expect(provider.fetch).toHaveBeenCalledTimes(2);
  expect(result?.row).toMatchObject({ status: "ok", via: "usage-signin", stale: true, staleCause: "transient", metrics });
  expect(result?.row.observedAt).toBeUndefined();
  expect(result?.updated).toBeUndefined();
});

it("bounds a burst across N accounts to one read per distinct account in each 30-second interval", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const ids = Array.from({ length: 8 }, (_, i) => "demo:" + i);
  const rows = ids.map(id => ({ id, name: id, fetch: vi.fn(async () => ({ status: "ok" as const, metrics: [] })) }));
  setUsageProvidersForTests(rows);
  await getUsageSnapshot();
  for (const row of rows) row.fetch.mockClear();
  const burst = () => Promise.all(Array.from({ length: 5 }, () =>
    ids.map(id => refreshUsageAccount(id, () => ids, () => true))).flat());
  await burst();
  vi.setSystemTime(Date.now() + 29_999);
  await Promise.all([burst(), getUsageSnapshot(true)]);
  expect(rows.map(r => r.fetch.mock.calls.length)).toEqual(ids.map(() => 1));
  vi.setSystemTime(Date.now() + 1);
  await Promise.all([getUsageSnapshot(true), burst()]);
  expect(rows.map(r => r.fetch.mock.calls.length)).toEqual(ids.map(() => 2));
});

it("a blocked batch row keeps its original observation, eligible services refresh, and only the blocked row retries at its deadline", async () => {
  const { rows, press } = await fixture();
  rows[0]!.fetch.mockResolvedValueOnce({ status: "error", error: "rate limited", retryAfterSec: 90, metrics: [] });
  await press("one:a");
  vi.setSystemTime(Date.now() + 75_000);
  const batch = await getUsageSnapshot(true);
  expect(batch.providers.map(p => p.read?.reason)).toEqual(["rate", "rate", "unavailable"]);
  expect(rows.map(r => r.fetch.mock.calls.length)).toEqual([1, 0, 1]);
  vi.setSystemTime(Date.now() + 15_000);
  const next = await getUsageSnapshot(true);
  expect(next.providers[2]?.read?.reason).toBe("cooldown");
  expect(rows.map(r => r.fetch.mock.calls.length)).toEqual([2, 1, 1]);
});

it("a partial batch sends observers only attempted rows and a fully deferred batch sends nothing", async () => {
  const { rows, press } = await fixture();
  await press("one:a");
  vi.advanceTimersByTime(15_000);
  const observations: string[][] = [];
  const stop = onUsageSnapshot(snapshot => observations.push(snapshot.providers.map(row => row.id)));
  try {
    const batch = await getUsageSnapshot(true);
    expect(batch.providers.map(row => row.id)).toEqual(["one:a", "one:b", "two:a"]);
    expect(observations).toEqual([["one:b", "two:a"]]);
    vi.advanceTimersByTime(1000);
    await getUsageSnapshot(true);
    expect(observations).toHaveLength(1);
    vi.advanceTimersByTime(14_000);
    // A batch that skipped this account cannot extend its manual deadline.
    expect((await press("one:a"))?.retryAfterSec).toBeUndefined();
    expect((await press("one:b"))?.retryAfterSec).toBe(15);
    expect(rows.map(r => r.fetch.mock.calls.length)).toEqual([2, 1, 1]);
  } finally {
    stop();
  }
});

it("checks local Muse records repeatedly without a service wait or a sign-in action", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const fetch = vi.fn(async () => ({ status: "ok" as const, metrics: [{ type: "percent" as const, label: "Weekly", used: 10 }],
    observedAt: new Date(Date.now() - 5000).toISOString() }));
  setUsageProvidersForTests([{ id: "muse", name: "Muse", fetch }]);
  await getUsageSnapshot(true);
  const action = vi.fn(async () => false);
  for (let n = 0; n < 2; n++) {
    vi.advanceTimersByTime(100);
    const answer = await refreshUsageAccount("muse", () => ["muse"], () => true, action);
    expect(answer?.row.read).toMatchObject({ source: "reply", result: "unchanged" });
    expect(answer?.retryAfterSec).toBeUndefined();
  }
  expect(action).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledTimes(3);
});

it("a new relay record cannot drop a cooling account from the next batch", async () => {
  const home = mkdtempSync(join(tmpdir(), "usage-reply-"));
  vi.stubEnv("AGEND_HOME", home);
  try {
    const { writeMuseUsageSnapshot } = await import("../src/muse-usage-relay.js");
    const read = vi.fn(async () => ({ status: "ok" as const, metrics: [{ type: "percent" as const, label: "Weekly", used: 21 }] }));
    setUsageProvidersForTests([{ id: "codex", name: "Codex", fetch: read },
      { id: "muse", name: "Muse", fetch: async () => ({ status: "ok", observedAt: new Date().toISOString(), metrics: [] }) }]);
    await getUsageSnapshot(true);
    writeMuseUsageSnapshot(join(home, "instances", "demo"), { observedAt: Date.now() });
    const result = await getUsageSnapshot(true);
    expect(result.providers.map(p => p.id)).toEqual(["codex", "muse"]);
    expect(result.providers[0]?.read?.result).toBe("waiting");
    expect(read).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

it("keeps all twelve cooling readings beside Muse across a fleet rewrite, then refreshes normally", async () => {
  const home = mkdtempSync(join(tmpdir(), "usage-partial-"));
  setUsageFetcherForTests(null);
  vi.stubEnv("AGEND_HOME", home);
  vi.useFakeTimers({ now: new Date("2026-12-18T06:10:02Z"), toFake: ["Date"] });
  const observations: string[][] = [];
  const stop = onUsageSnapshot(snapshot => observations.push(snapshot.providers.map(row => row.id)));
  try {
    const read = vi.fn(async () => ({ status: "ok" as const, metrics: [{ type: "percent" as const, label: "Weekly", used: 21 }] }));
    const accounts = Array.from({ length: 12 }, (_, i) => ({ id: "demo:" + i, name: "Account " + i, fetch: read }));
    const muse = { id: "muse", name: "Muse", fetch: async () => ({ status: "ok" as const, metrics: [], observedAt: new Date().toISOString() }) };
    const switchProfile = (profile: string) => writeFileSync(join(home, "fleet.yaml"), JSON.stringify({
      instances: { other: { backend: "codex", backend_options: { codex: { credential_profile: profile } } } },
    }));
    switchProfile("work");
    setUsageProvidersForTests([...accounts, muse]);
    const first = await getUsageSnapshot(true);
    expect(first.providers).toHaveLength(13);
    switchProfile("personal");
    vi.setSystemTime(new Date("2026-12-18T06:10:24Z"));
    const second = await getUsageSnapshot();
    expect(second.providers.map(p => p.id)).toEqual(first.providers.map(p => p.id));
    for (const row of second.providers.slice(0, 12)) {
      expect(row).toMatchObject({ stale: true, cachedAt: first.fetchedAt, metrics: [{ used: 21 }], read: { serviceAt: first.fetchedAt } });
    }
    expect((await getUsageSnapshot()).providers[0]?.stale).toBe(true);
    expect(observations[1]).toEqual(["muse"]);
    expect(read).toHaveBeenCalledTimes(12);
    vi.setSystemTime(new Date("2026-12-18T06:11:17Z"));
    const recovered = await getUsageSnapshot(true);
    expect(recovered.providers).toHaveLength(13);
    expect(recovered.providers.some(p => p.stale)).toBe(false);
    expect(read).toHaveBeenCalledTimes(24);
  } finally {
    stop();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

it("uses current membership and visibility for deferred rows and retains failed readings without reviving removed accounts", async () => {
  setUsageFetcherForTests(null);
  vi.useFakeTimers({ toFake: ["Date"] });
  const read = vi.fn(async () => ({ status: "ok" as const, metrics: [{ type: "percent" as const, label: "Weekly", used: 32 }] }));
  const shared = { id: "kiro", name: "Kiro", fetch: read };
  const gone = { id: "gone", name: "Gone", fetch: read };
  const remaining = { id: "demo", name: "Demo", fetch: read };
  const muse = { id: "muse", name: "Muse", fetch: read };
  setUsageProvidersForTests([shared, gone, remaining, muse]);
  const first = await getUsageSnapshot(true);
  expect(first.providers).toHaveLength(4);
  vi.advanceTimersByTime(10_000);
  const failed = { ...muse, fetch: async () => { throw new Error("service unavailable"); } };
  setUsageProvidersForTests([{ ...shared, defaultLogin: true }, remaining, failed]);
  const partial = await getUsageSnapshot(true);
  expect(partial.providers.map(p => p.id)).toEqual(["demo", "muse"]);
  for (const p of partial.providers) expect(p).toMatchObject({ stale: true, cachedAt: first.fetchedAt, metrics: [{ used: 32 }] });
  expect(read).toHaveBeenCalledTimes(4);
  expect((await getUsageSnapshot()).providers.map(p => p.id)).toEqual(["demo", "muse"]);
  vi.advanceTimersByTime(20_000);
  setUsageProvidersForTests([{ ...remaining, fetch: async () => ({ status: "no-credentials" as const, metrics: [] }) }, muse]);
  expect((await getUsageSnapshot(true)).providers.map(p => p.id)).toEqual(["muse"]);
});

it.each([401, 403, 200])("drops a single-row response after rotation (HTTP %i)", async status => {
  const home = mkdtempSync(join(tmpdir(), "usage-rotation-"));
  const file = join(home, "auth.json");
  const { fetchCodexUsage } = await import("../src/usage/providers.js");
  const change = (v: string) => writeFileSync(file, JSON.stringify({ tokens: { access_token: v } }));
  const request = vi.fn(async () => {
    if (request.mock.calls.length > 1) change("second");
    const code = request.mock.calls.length === 1 ? 200 : status;
    return { ok: code === 200, status: code, json: async () => ({ credits: { balance: 10 } }) };
  });
  vi.stubGlobal("fetch", request);
  try {
    change("first");
    setUsageFetcherForTests(null);
    setUsageProvidersForTests([{ id: "codex", name: "Codex", fetch: () => fetchCodexUsage(home) }]);
    expect((await getUsageSnapshot()).providers).toHaveLength(1);
    expect(await refreshUsageAccount("codex", () => ["codex"], () => true)).toBeNull();
    expect(request).toHaveBeenCalledTimes(2);
    expect((await getUsageSnapshot()).providers).toEqual([]);
  } finally { vi.unstubAllGlobals(); rmSync(home, { recursive: true, force: true }); }
});
