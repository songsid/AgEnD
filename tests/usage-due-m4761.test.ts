import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getUsageSnapshot, onUsageSnapshot, refreshUsageAccount, setUsageFetcherForTests, setUsageWaitLogger } from "../src/usage/usage-api.js";
import { setUsageProvidersForTests } from "../src/usage/providers.js";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "usage-due-"));
  vi.stubEnv("AGEND_HOME", home);
  setUsageFetcherForTests(null);
  vi.useFakeTimers({ now: new Date("2026-12-18T06:35:22Z"), toFake: ["Date"] });
});
afterEach(() => {
  setUsageProvidersForTests(null);
  setUsageWaitLogger(null);
  setUsageFetcherForTests(null);
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});
const ok = (used: number) => ({ status: "ok" as const, metrics: [{ type: "percent" as const, label: "Weekly", used }] });

it("reads just the newly bound profile when its service wait ends, including concurrent panel and tool requests", async () => {
  const calls: string[] = [];
  const seen: string[][] = [];
  const stop = onUsageSnapshot(p => seen.push(p.providers.map(row => row.id)));
  try {
    setUsageProvidersForTests([
      { id: "claude", name: "Claude", fetch: async (_, scope) => {
        calls.push(scope?.profile ?? "default");
        return scope?.profile ? ok(7) : { ...ok(42), retryAfterSec: 60 };
      } },
      { id: "muse", name: "Muse", fetch: async () => { calls.push("muse"); return ok(3); } },
    ]);
    await getUsageSnapshot();
    writeFileSync(join(home, "fleet.yaml"), JSON.stringify({ instances: { worker: { working_directory: home,
      backend: "claude-code", backend_options: { "claude-code": { credential_profile: "new" } } } } }));
    vi.advanceTimersByTime(10_000);
    const batch = await getUsageSnapshot();
    expect(batch.providers.find(p => p.profile)?.read?.result).toBe("waiting");
    calls.length = seen.length = 0;
    vi.advanceTimersByTime(49_999);
    await getUsageSnapshot();
    expect(calls).toEqual([]);
    vi.advanceTimersByTime(1);
    const results = await Promise.all([getUsageSnapshot(), getUsageSnapshot(false, undefined, { allowStale: true }), getUsageSnapshot()]);
    for (const result of results) {
      expect(result.fetchedAt).toBe(batch.fetchedAt);
      expect(result.providers.find(p => p.profile)).toMatchObject({ read: { result: "read" }, metrics: [{ used: 7 }] });
      expect(result.providers.find(p => p.id === "muse")?.read).toEqual(batch.providers.find(p => p.id === "muse")?.read);
    }
    await getUsageSnapshot();
    expect(calls).toEqual(["default", "new"]);
    expect(seen).toEqual([["claude", "claude:new"]]);
  } finally { stop(); }
});

it("keeps distinct manual floors, ordinary batch expiry and a manual replacement of a deferred reading", async () => {
  const calls: string[] = [];
  const ids = ["demo:a", "demo:b", "demo:c", "muse"];
  setUsageProvidersForTests(ids.map(id => ({ id, name: id, fetch: async () => { calls.push(id); return ok(1); } })));
  await getUsageSnapshot();
  const press = (id: string) => refreshUsageAccount(id, () => ids, () => true);
  await press("demo:a");
  vi.advanceTimersByTime(10_000);
  await press("demo:b");
  const batch = await getUsageSnapshot(true);
  calls.length = 0;
  vi.advanceTimersByTime(20_000);
  expect((await getUsageSnapshot()).fetchedAt).toBe(batch.fetchedAt);
  expect(calls).toEqual(["demo:a"]);
  vi.advanceTimersByTime(10_000);
  await press("demo:b");
  await getUsageSnapshot();
  vi.advanceTimersByTime(30_000);
  await getUsageSnapshot();
  expect(calls).toEqual(["demo:a", "demo:b"]);
  vi.advanceTimersByTime(240_000);
  expect((await getUsageSnapshot()).fetchedAt).not.toBe(batch.fetchedAt);
  expect(calls.slice(2)).toEqual(ids);
});

it("honors a later service backoff and removes a deferred profile that left the inventory", async () => {
  const calls: string[] = [];
  const ids = ["codex:a", "codex:b", "codex:c", "muse"];
  let limit = false;
  const providers = ids.map(id => ({ id, name: id, fetch: async () => {
    calls.push(id);
    return limit && id === "codex:c" ? { ...ok(2), retryAfterSec: 90 } : ok(1);
  } }));
  setUsageProvidersForTests(providers);
  await getUsageSnapshot();
  for (const id of ids.slice(0, 2)) await refreshUsageAccount(id, () => ids, () => true);
  vi.advanceTimersByTime(5_000);
  limit = true;
  await getUsageSnapshot(true);
  calls.length = 0;
  setUsageProvidersForTests(providers.slice(1));
  vi.advanceTimersByTime(25_000);
  await getUsageSnapshot();
  expect(calls).toEqual([]);
  vi.advanceTimersByTime(65_000);
  const snapshot = await getUsageSnapshot();
  expect(calls).toEqual(["codex:b"]);
  expect(snapshot.providers.map(p => p.id)).toEqual(ids.slice(1));
});

it("logs only registry service and wait transitions, including a source switch during a due read", async () => {
  const log: unknown[] = [];
  setUsageWaitLogger(event => log.push(event));
  const ids = ["codex:private-one", "codex:private-two", "unsafe-service", "muse"];
  let change = false;
  let limit = true;
  setUsageProvidersForTests(ids.map(id => ({ id, name: "private", fetch: async () => {
    if (id.startsWith("codex:") && limit) return { ...ok(1), retryAfterSec: 60 };
    if (change && id === ids[0]) {
      change = false;
      writeFileSync(join(home, "fleet.yaml"), "instances: {}\n# private\n");
      return ok(99);
    }
    return ok(3);
  } })));
  const until = Date.now() + 60_000;
  await getUsageSnapshot(true);
  limit = false;
  await getUsageSnapshot(true);
  await getUsageSnapshot(true);
  expect(log).toEqual([{ service: "codex", reason: "429", until }, { service: "codex", reason: "backoff", until }]);
  vi.advanceTimersByTime(60_000);
  change = true;
  const observed: unknown[] = [];
  const stop = onUsageSnapshot(snapshot => observed.push(snapshot.providers.flatMap(row => row.metrics)));
  try {
    const snapshot = await getUsageSnapshot();
    expect(JSON.stringify([snapshot, observed])).not.toContain('"used":99');
    expect(log[2]).toEqual({ service: "codex", reason: "source-invalidated" });
    await getUsageSnapshot(true);
    await getUsageSnapshot(true);
    await getUsageSnapshot(true);
    expect(log.slice(3)).toEqual([{ service: "muse", reason: "source-invalidated" }, { service: "codex", reason: "cooldown", until: Date.now() + 30_000 }]);
    expect(JSON.stringify(log)).not.toMatch(/private|unsafe-service/);
  } finally { stop(); }
});

it("logs a configuration change before the skipped batch once per service and retries a completely deferred batch", async () => {
  const log: unknown[] = [];
  setUsageWaitLogger(event => log.push(event));
  const fetch = vi.fn(async () => ok(4));
  setUsageProvidersForTests(["codex:a", "codex:b"].map(id => ({ id, name: id, fetch })));
  await getUsageSnapshot(true);
  vi.advanceTimersByTime(10_000);
  writeFileSync(join(home, "fleet.yaml"), "instances: {}\n");
  await getUsageSnapshot();
  await getUsageSnapshot();
  expect(log).toEqual([
    { service: "codex", reason: "source-invalidated" },
    { service: "codex", reason: "cooldown", until: Date.now() + 20_000 },
  ]);
  expect(fetch).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(20_000);
  await getUsageSnapshot();
  expect(fetch).toHaveBeenCalledTimes(4);
});

async function delayedBatch(answer: () => ReturnType<typeof ok> | { status: "error"; error: string; metrics: []; retryAfterSec: number }) {
  const calls: string[] = [];
  const ids = ["claude:a", "claude:b", "codex", "muse"];
  let start!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  let delay = false;
  setUsageProvidersForTests(ids.map(id => ({ id, name: id, fetch: async () => {
    calls.push(id);
    if (id === "claude:a" && delay) {
      delay = false;
      start();
      await held;
      return answer();
    }
    return ok(1);
  } })));
  await getUsageSnapshot();
  await refreshUsageAccount("claude:a", () => ids, () => true);
  writeFileSync(join(home, "fleet.yaml"), "instances: {}\n");
  vi.advanceTimersByTime(10_000);
  const batch = await getUsageSnapshot();
  expect(batch.providers[0]?.read?.result).toBe("waiting");
  calls.length = 0;
  delay = true;
  return { calls, started, release, batch, ids };
}

it.each(["error", "statusline", "capped"] as const)("keeps only the service wait from a discarded %s response", async mode => {
  const retryAfterSec = mode === "capped" ? 86_400 : 60;
  const { calls, started, release } = await delayedBatch(() => mode === "error"
    ? { status: "error", error: "rate limited", metrics: [], retryAfterSec }
    : { ...ok(99), observedAt: new Date().toISOString(), retryAfterSec });
  const log: unknown[] = [];
  setUsageWaitLogger(event => log.push(event));
  const seen: string[][] = [];
  const stop = onUsageSnapshot(p => seen.push(p.providers.map(row => row.id)));
  try {
    vi.advanceTimersByTime(20_000);
    const request = getUsageSnapshot();
    await started;
    writeFileSync(join(home, "fleet.yaml"), "instances: {}\n# changed during the read\n");
    const wait = Math.min(retryAfterSec, 900) * 1000;
    release();
    const result = await request;
    expect(calls).toEqual(["claude:a", "codex", "muse"]);
    expect(seen).toEqual([["codex", "muse"]]);
    expect(result.providers[0]).toMatchObject({ stale: true, metrics: [{ used: 1 }] });
    expect(log.filter(event => (event as { service: string }).service === "claude")).toEqual([
      { service: "claude", reason: "source-invalidated" },
      { service: "claude", reason: "429", until: Date.now() + wait },
      { service: "claude", reason: "backoff", until: Date.now() + wait },
    ]);
    vi.advanceTimersByTime(wait - 1);
    await getUsageSnapshot();
    expect(calls).toHaveLength(3);
    vi.advanceTimersByTime(1);
    await getUsageSnapshot();
    expect(calls.filter(id => id.startsWith("claude:"))).toEqual(["claude:a", "claude:a", "claude:b"]);
  } finally { stop(); }
});

it("shares one due read across TTL expiry and leaves the next ordinary request to renew the batch", async () => {
  const { calls, started, release, batch, ids } = await delayedBatch(() => ok(9));
  const seen: string[][] = [];
  const stop = onUsageSnapshot(p => seen.push(p.providers.map(row => row.id)));
  try {
    vi.advanceTimersByTime(299_999);
    const first = getUsageSnapshot();
    await started;
    const concurrent = getUsageSnapshot(false, undefined, { allowStale: true });
    vi.advanceTimersByTime(1000);
    release();
    for (const result of await Promise.all([first, concurrent])) {
      expect(result.fetchedAt).toBe(batch.fetchedAt);
      expect(result.providers[0]?.metrics[0]).toMatchObject({ used: 9 });
    }
    expect(calls).toEqual(["claude:a"]);
    expect(seen).toEqual([["claude:a"]]);
    expect((await getUsageSnapshot()).fetchedAt).not.toBe(batch.fetchedAt);
    expect(calls).toEqual(["claude:a", ...ids]);
    expect(seen).toEqual([["claude:a"], ids]);
  } finally { stop(); }
});
