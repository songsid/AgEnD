import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FleetManager } from "../src/fleet-manager.js";
import { clearProviderRateLimitsForTests, getProviderRateLimit, reportProviderRateLimit } from "../src/usage/provider-alerts.js";
import { fetchAntigravityUsage, setUsageProvidersForTests } from "../src/usage/providers.js";
import { getUsageSnapshot, refreshUsageAfterSignIn, setUsageFetcherForTests, setUsageLastGoodFileForTests } from "../src/usage/usage-api.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "agy-switch-"));
  vi.stubEnv("AGEND_HOME", dir);
  vi.stubEnv("GEMINI_HOME", dir);
  setUsageFetcherForTests(null);
});
afterEach(() => {
  clearProviderRateLimitsForTests();
  setUsageProvidersForTests(null);
  setUsageFetcherForTests(null);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

const good = (used: number) => ({ status: "ok" as const, metrics: [{ label: "Weekly", used, type: "percent" as const, resetsAt: null }] });
const failed = { status: "error" as const, error: "Could not reach service", metrics: [] };
const cap = "Individual quota reached. Resets in 72h";
const id = "antigravity";

it.each([null, "work"])("a completed Settings login replaces only the capped slot %s, including during the force floor", async profile => {
  const slot = profile ? id + ":" + profile : id;
  const peer = profile ? id : id + ":peer";
  const read = vi.fn(async () => getProviderRateLimit(slot)
    ? fetchAntigravityUsage(profile ? dir : undefined, { profile: profile ?? undefined }) : good(17));
  const other = vi.fn(async () => good(23));
  setUsageProvidersForTests([{ id: slot, name: "Antigravity", fetch: read }, { id: peer, name: "Peer", fetch: other }]);
  reportProviderRateLimit(slot, cap);
  reportProviderRateLimit(peer, cap);
  const fm = new FleetManager(dir) as any;
  fm.fleetConfig = { defaults: {}, instances: {} };
  const changed = profile ? fm.profileSignIns.deps.changed : fm.browserBackendSignIns.deps.changed;
  const first = (await getUsageSnapshot(true)).providers[0]!;
  expect(first.status).toBe("ok");
  expect(first.stale).toBeFalsy();
  expect(first.metrics).toEqual([expect.objectContaining({
    label: "Account cap", labelI18n: { key: "usage.metric.agy_account_cap" }, used: 100, note: "binding",
  })]);
  expect(first.transient).not.toBe(true);
  changed({ backend: id, profile, phase: "failed" }, {}, false);
  expect(getProviderRateLimit(slot)).not.toBeNull();
  changed({ backend: id, profile, phase: "done" }, {}, false);
  for (let i = 0; i < 2; i++) {
    const rows = (await getUsageSnapshot()).providers;
    expect(rows.map(p => p.metrics[0]?.used)).toEqual([17, 23]);
  }
  expect(getProviderRateLimit(peer)).not.toBeNull();
  expect(read).toHaveBeenCalledTimes(2);
  expect(other).toHaveBeenCalledTimes(1);
  fm.browserBackendSignIns.close?.(); fm.profileSignIns.close?.();
});

it("preserves same-login fallback but never lends old meters or Retry-After to a replacement", async () => {
  mkdirSync(join(dir, "antigravity-cli"));
  writeFileSync(join(dir, "antigravity-cli", "antigravity-oauth-token"), "fixture");
  const read = vi.fn().mockResolvedValueOnce(good(92)).mockResolvedValueOnce({ ...failed, retryAfterSec: 600 }).mockResolvedValue(failed);
  setUsageProvidersForTests([{ id, name: "Antigravity", fetch: read }]);
  await getUsageSnapshot();
  expect((await getUsageSnapshot(true)).providers[0]).toMatchObject({ stale: true, metrics: [{ used: 92 }] });
  await refreshUsageAfterSignIn(undefined, null);
  expect((await getUsageSnapshot()).providers[0]).toMatchObject({ status: "error", metrics: [] });
  expect(read).toHaveBeenCalledTimes(3);
});

it("discards a successful old request that settles after the switch", async () => {
  let resolve!: (row: ReturnType<typeof good>) => void;
  const delayed = new Promise<ReturnType<typeof good>>(done => { resolve = done; });
  const read = vi.fn().mockReturnValueOnce(delayed).mockResolvedValue(failed);
  setUsageProvidersForTests([{ id, name: "Antigravity", fetch: read }]);
  const first = getUsageSnapshot();
  const switched = refreshUsageAfterSignIn(undefined, null);
  const next = getUsageSnapshot();
  resolve(good(92));
  await Promise.all([first, switched]);
  expect((await next).providers[0]).toMatchObject({ status: "error", metrics: [] });
  expect(read).toHaveBeenCalledTimes(2);
});

it("does not reuse an in-memory access token from the previous login at the same path", async () => {
  vi.stubEnv("AGY_OAUTH_CLIENT_ID", "test-client");
  vi.stubEnv("AGY_OAUTH_CLIENT_SECRET", "test-secret");
  mkdirSync(join(dir, "antigravity-cli"));
  const login = (n: number) => writeFileSync(join(dir, "antigravity-cli", "antigravity-oauth-token"),
    JSON.stringify({ token: { refresh_token: "fixture-" + n } }));
  let exchanges = 0;
  const auth = new Set<string>();
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.includes("oauth2.googleapis.com")) return Response.json({ access_token: "test-" + ++exchanges });
    auth.add(new Headers(init.headers).get("authorization")!);
    return Response.json({ groups: [{ displayName: "Gemini Models", buckets: [
      { bucketId: "gemini-5h", remainingFraction: 0.5, resetTime: "2030-01-01T00:00:00Z" },
    ] }] });
  });
  setUsageProvidersForTests([{ id, name: "Antigravity", fetch: fetchAntigravityUsage }]);
  login(1);
  await getUsageSnapshot();
  expect([...auth]).toEqual(["Bearer test-1"]);
  auth.clear();
  login(2);
  await refreshUsageAfterSignIn(undefined, null);
  expect([...auth]).toEqual(["Bearer test-2"]);
});

it.each([
  { name: "normal", transient: false, peerWait: 0, due: 300 },
  { name: "transient", transient: true, peerWait: 0, due: 30 },
  { name: "peer wait", transient: false, peerWait: 600, due: 600 },
])("drops the retired wait and keeps the original $name deadline", async ({ transient, peerWait, due }) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const start = Date.now();
    const read = vi.fn().mockResolvedValueOnce({ ...failed, retryAfterSec: 900 }).mockResolvedValue(good(17));
    const peer = vi.fn(async () => transient ? { status: "ok" as const, hint: "token refreshing", metrics: [] }
      : { ...good(23), retryAfterSec: peerWait });
    setUsageProvidersForTests([{ id, name: "Antigravity", fetch: read }, { id: "peer", name: "Peer", fetch: peer }]);
    const original = await getUsageSnapshot();
    vi.setSystemTime(start + 10_000);
    await refreshUsageAfterSignIn(undefined, null);
    vi.setSystemTime(start + due * 1000 - 1);
    const warm = await getUsageSnapshot();
    expect(warm.fetchedAt).toBe(original.fetchedAt);
    expect(warm.providers[0]?.metrics[0]?.used).toBe(17);
    expect(peer).toHaveBeenCalledTimes(1);
    vi.setSystemTime(start + due * 1000);
    await getUsageSnapshot();
    expect(peer).toHaveBeenCalledTimes(2);
  } finally { vi.useRealTimers(); }
});

it("coalesces an expired batch with the Settings listener after a switch", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const read = vi.fn().mockResolvedValueOnce(good(92)).mockResolvedValue(good(17));
    const peer = vi.fn(async () => good(23));
    setUsageProvidersForTests([{ id, name: "Antigravity", fetch: read }, { id: "peer", name: "Peer", fetch: peer }]);
    await getUsageSnapshot();
    vi.setSystemTime(Date.now() + 301_000);
    let listener: ReturnType<typeof getUsageSnapshot> | undefined;
    await refreshUsageAfterSignIn(() => { listener = getUsageSnapshot(); }, null);
    expect((await listener)?.providers[0]?.metrics[0]?.used).toBe(17);
    await getUsageSnapshot();
    expect(read).toHaveBeenCalledTimes(2);
    expect(peer).toHaveBeenCalledTimes(2);
  } finally { vi.useRealTimers(); }
});

it("shows the live binding cap after restart without overwriting or leaking stored readings", async () => {
  const store = join(dir, "antigravity-cli");
  mkdirSync(store);
  writeFileSync(join(store, "antigravity-oauth-token"), JSON.stringify({
    token: { access_token: "private-fixture", expiry_date: Date.now() + 3_600_000 },
  }));
  const api = vi.fn(async () => Response.json({ groups: [{ displayName: "Gemini Models", buckets: [
    { bucketId: "gemini-5h", remainingFraction: 0.5, resetTime: "2030-01-01T00:00:00Z" },
  ] }] }));
  vi.stubGlobal("fetch", api);
  setUsageProvidersForTests([{ id, name: "Antigravity", fetch: fetchAntigravityUsage }]);
  const file = join(dir, "usage-last-good.json");
  await setUsageLastGoodFileForTests(file);
  const first = (await getUsageSnapshot()).providers[0]!;
  expect(first.metrics[0]?.used).toBe(50);
  await setUsageLastGoodFileForTests(null);
  const disk = readFileSync(file, "utf8");
  expect(disk).not.toContain(dir);
  expect(disk).not.toContain("private-fixture");
  const { at, agyStore } = JSON.parse(disk).rows[id];
  expect(agyStore).toMatch(/^\d+(:\d+){4}$/);
  setUsageFetcherForTests(null);
  await setUsageLastGoodFileForTests(file);
  api.mockClear();
  reportProviderRateLimit(id, cap);
  const row = (await getUsageSnapshot()).providers[0]!;
  expect(row.status).toBe("ok");
  expect(row.stale).toBeFalsy();
  expect(row.metrics).toEqual([expect.objectContaining({
    label: "Account cap", labelI18n: { key: "usage.metric.agy_account_cap" }, used: 100, note: "binding",
  })]);
  expect(JSON.stringify(row)).not.toContain(agyStore);
  expect(api).not.toHaveBeenCalled();
  // Once the cap clears, the persisted real bucket reading is still intact on a transient failure.
  clearProviderRateLimitsForTests();
  api.mockRejectedValue(new Error("ECONNRESET"));
  const fallback = (await getUsageSnapshot(true)).providers[0]!;
  expect(fallback).toMatchObject({ stale: true, staleCause: "transient", cachedAt: new Date(at).toISOString(), metrics: first.metrics });
});

it.each(["rewrite", "Settings", "legacy"])("never restores a retired reading after %s, retaining a peer on transient failure", async mode => {
  const file = join(dir, "usage-last-good.json");
  const store = join(dir, "antigravity-cli");
  const peer = join(dir, "credential-profiles", id, "work");
  for (const path of [store, peer]) {
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "antigravity-oauth-token"), "fake-a");
  }
  const read = vi.fn().mockResolvedValueOnce(good(92)).mockResolvedValue(failed);
  const other = vi.fn().mockResolvedValueOnce(good(23)).mockResolvedValue(failed);
  setUsageProvidersForTests([{ id, name: "Antigravity", fetch: read }, { id: id + ":work", name: "Peer", fetch: other }]);
  await setUsageLastGoodFileForTests(file);
  await getUsageSnapshot();
  await setUsageLastGoodFileForTests(null);
  if (mode === "rewrite") {
    writeFileSync(join(store, "new"), "fake-b");
    renameSync(join(store, "new"), join(store, "antigravity-oauth-token"));
  } else if (mode === "Settings") {
    setUsageFetcherForTests(null);
    await setUsageLastGoodFileForTests(file);
    await refreshUsageAfterSignIn(undefined, null);
    await setUsageLastGoodFileForTests(null);
    expect(JSON.parse(readFileSync(file, "utf8")).rows[id]).toBeUndefined();
  } else {
    const data = JSON.parse(readFileSync(file, "utf8"));
    delete data.rows[id].agyStore;
    writeFileSync(file, JSON.stringify(data));
  }
  setUsageFetcherForTests(null);
  await setUsageLastGoodFileForTests(file);
  const rows = (await getUsageSnapshot()).providers;
  expect(rows[0]).toMatchObject({ status: "error", metrics: [] });
  expect(rows[1]).toMatchObject({ stale: true, staleCause: "transient", metrics: [{ used: 23 }] });
});

it("does not reuse meters without positive login identity", async () => {
  const read = vi.fn().mockResolvedValueOnce(good(92)).mockResolvedValue(failed);
  setUsageProvidersForTests([{ id, name: "Antigravity", fetch: read }]);
  await getUsageSnapshot();
  expect((await getUsageSnapshot(true)).providers[0]).toMatchObject({ status: "error", metrics: [] });
});

it.skipIf(process.platform === "win32")("retargeting a token symlink fences both the previous meters and bearer", async () => {
  vi.stubEnv("AGY_OAUTH_CLIENT_ID", "test-client");
  vi.stubEnv("AGY_OAUTH_CLIENT_SECRET", "test-secret");
  const store = join(dir, "antigravity-cli");
  mkdirSync(store);
  const link = join(store, "antigravity-oauth-token");
  const pointAt = (name: string) => {
    const target = join(dir, name);
    writeFileSync(target, JSON.stringify({ token: { refresh_token: name } }));
    rmSync(link, { force: true });
    symlinkSync(target, link);
  };
  let exchanges = 0;
  const auth = new Set<string>();
  const api = vi.fn(async (url: string, init: RequestInit) => {
    if (url.includes("oauth2.googleapis.com")) return Response.json({ access_token: "test-" + ++exchanges });
    auth.add(new Headers(init.headers).get("authorization")!);
    return Response.json({ groups: [{ displayName: "Gemini Models", buckets: [
      { bucketId: "gemini-5h", remainingFraction: 0.5, resetTime: "2030-01-01T00:00:00Z" },
    ] }] });
  });
  vi.stubGlobal("fetch", api);
  setUsageProvidersForTests([{ id, name: "Antigravity", fetch: fetchAntigravityUsage }]);
  pointAt("fixture-a");
  expect((await getUsageSnapshot()).providers[0]?.metrics[0]?.used).toBe(50);
  expect([...auth]).toEqual(["Bearer test-1"]);
  pointAt("fixture-b");
  api.mockClear();
  reportProviderRateLimit(id, cap);
  const capped = (await getUsageSnapshot(true)).providers[0];
  expect(api).not.toHaveBeenCalled();
  expect.soft(capped).toMatchObject({
    status: "ok",
    metrics: [expect.objectContaining({ label: "Account cap", labelI18n: { key: "usage.metric.agy_account_cap" }, used: 100, note: "binding" })],
  });
  expect.soft(capped?.stale).toBeFalsy();
  clearProviderRateLimitsForTests();
  auth.clear();
  await fetchAntigravityUsage();
  expect([...auth]).toEqual(["Bearer test-2"]);
});
