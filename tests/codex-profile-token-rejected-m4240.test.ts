// M-4240 / #5381: only local token expiry warrants login instructions. A refusal to read usage
// does not establish that the login stopped working for model requests.
import { setUsageLastGoodFileForTests, onUsageSnapshot, getUsageSnapshot, rejectedUsageProviderIds, usagePayloadForKeys, setUsageFetcherForTests, usageReadsRejected } from "../src/usage/usage-api.js";
import type { ProviderUsage } from "../src/usage/providers.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { utimesSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fetchAllUsage, fetchCodexUsage, setUsageProviderDeadlineForTests, setUsageProvidersForTests } from "../src/usage/providers.js";
import { USAGE_I18N_KEYS } from "../src/usage/i18n-keys.js";
import { t } from "../src/locale.js";

const jwt = (expSeconds: number) => ["e30", Buffer.from(JSON.stringify({ exp: expSeconds })).toString("base64url"), "sig"].join(".");
const dirs: string[] = [];
const login = (exp: number) => {
  const d = mkdtempSync(join(tmpdir(), "agend-m4240-")); dirs.push(d);
  writeFileSync(join(d, "auth.json"), JSON.stringify({ tokens: { access_token: jwt(exp), account_id: "acct" } }));
  return d;
};
const original = process.env.CODEX_HOME;
const future = () => Math.floor(Date.now() / 1000) + 3600, past = () => Math.floor(Date.now() / 1000) - 3600;

beforeEach(() => { vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 401, json: async () => ({}) })); });
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  setUsageProviderDeadlineForTests(null);
  setUsageProvidersForTests(null);
  setUsageFetcherForTests(null);
  vi.unstubAllGlobals();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  if (original === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = original;
});

describe("Codex usage failures and login expiry", () => {
  it.each([401, 403])("HTTP %i gives recovery advice without expiry, only 401 requests guarded refresh", async status => {
    vi.useFakeTimers();
    const request = vi.fn().mockResolvedValue({ ok: false, status });
    vi.stubGlobal("fetch", request);
    for (const profile of [undefined, "work"]) {
      const dir = login(future());
      const path = join(dir, "auth.json");
      const before = readFileSync(path);
      process.env.CODEX_HOME = dir;
      const id = profile ? "codex:work" : "codex";
      const failure: ProviderUsage = { id, name: "Codex", ...await fetchCodexUsage(profile ? dir : undefined) };
      const key = profile ? "usage.error.codex_profile_usage_refused" : "usage.error.codex_usage_refused";
      expect(failure).toMatchObject({ status: "error", errorI18n: { key } });
      expect(failure.error).toBe(t(key));
      expect(failure.error).toContain(profile ? "send it a message" : "Run `codex`");
      expect(failure.error?.includes("Reconnect")).toBe(!!profile);
      expect(failure.error).not.toMatch(/expired|rejected/i);
      const due = status === 401;
      expect(readFileSync(path)).toEqual(before);
      let next = failure;
      setUsageFetcherForTests(async () => ({ fetchedAt: new Date().toISOString(), providers: [next] }));
      const cold = await getUsageSnapshot();
      expect(cold.providers[0]).toMatchObject(failure);
      expect(usagePayloadForKeys(cold, 3).providers[0]?.errorI18n).toBeUndefined();
      expect(usagePayloadForKeys(cold, 4).providers[0]?.errorI18n?.key).toBe(key);
      expect(rejectedUsageProviderIds(cold)).toEqual(due ? [id] : []);
      expect(usageReadsRejected(id)).toBe(due);
      vi.advanceTimersByTime(600_000);
      next = { id, name: "Codex", status: "ok", metrics: [{ type: "percent", label: "Session", used: 32 }] };
      await getUsageSnapshot();
      vi.advanceTimersByTime(600_000);
      next = failure;
      const cached = await getUsageSnapshot();
      expect(cached.providers[0]).toMatchObject({ stale: true, staleCause: "error", hint: failure.error,
        hintI18n: failure.errorI18n, metrics: [{ used: 32 }] });
      expect(usagePayloadForKeys(cached, 3).providers[0]?.hintI18n).toBeUndefined();
      expect(usagePayloadForKeys(cached, 3).providers[0]?.hint).toBe(failure.error);
      expect(usagePayloadForKeys(cached, 4).providers[0]?.hintI18n?.key).toBe(key);
      expect(rejectedUsageProviderIds(cached)).toEqual(due ? [id] : []);
      expect(usageReadsRejected(id)).toBe(due);
      vi.advanceTimersByTime(600_000);
      next = { id, name: "Codex", status: "ok", metrics: [{ type: "percent", label: "Session", used: 33 }] };
      expect(rejectedUsageProviderIds(await getUsageSnapshot())).toEqual([]);
      expect(usageReadsRejected(id)).toBe(false);
    }
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("keeps a non-Codex usage HTTP 401 classified as rejected", async () => {
    const row: ProviderUsage = {
      id: "claude", name: "Claude", status: "error", metrics: [],
      error: "Usage request failed (HTTP 401).", errorI18n: { key: "usage.error.http", args: [401] },
    };
    setUsageFetcherForTests(async () => ({ fetchedAt: new Date().toISOString(), providers: [row] }));
    expect(rejectedUsageProviderIds(await getUsageSnapshot())).toEqual([row.id]);
    expect(usageReadsRejected(row.id)).toBe(true);
  });

  it("a profile's expired access token: the same fix, and the request isn't made", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const r = await fetchCodexUsage(login(past()));
    expect(r).toMatchObject({ status: "error", errorI18n: { key: "usage.error.codex_profile_token_expired" } });
    expect(r.error).not.toContain("`codex`");
    expect(rejectedUsageProviderIds({ fetchedAt: new Date().toISOString(),
      providers: [{ id: "codex:work", name: "Codex", ...r }] })).toEqual(["codex:work"]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("the default login keeps its local expiry guidance", async () => {
    process.env.CODEX_HOME = login(past());
    const row = await fetchCodexUsage();
    expect(row).toMatchObject({ errorI18n: { key: "usage.error.codex_token_expired" } });
    expect(rejectedUsageProviderIds({ fetchedAt: new Date().toISOString(),
      providers: [{ id: "codex", name: "Codex", ...row }] })).toEqual(["codex"]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keeps expiry guidance and legacy rejected rows readable in both locales", () => {
    const view = readFileSync(join(__dirname, "..", "src", "ui", "shared", "view-strings.js"), "utf8");
    const api = readFileSync(join(__dirname, "..", "src", "usage", "usage-api.ts"), "utf8");
    for (const key of ["usage.error.codex_profile_token_rejected", "usage.error.codex_profile_token_expired"]) {
      expect(USAGE_I18N_KEYS as readonly string[]).toContain(key);
      expect(t(key)).not.toBe(key);
      expect(t(key)).toContain("Settings → Accounts");
      expect(view.split(`"${key}"`).length - 1, key).toBe(2);           // en + zh-TW
      expect(api.slice(api.indexOf("const EXPIRED_ERROR_KEYS"), api.indexOf("function isExpiredFailure"))).toContain(`"${key}"`);
    }
    // #4957 review: a message is one thing to try (a refused refresh token needs a new sign-in) — Reconnect stays offered either way.
    expect(t("usage.error.codex_profile_token_rejected")).toContain("If that doesn't help, or no agent uses it, press Reconnect");
    expect(view).toContain("如果這樣沒有用，或沒有 Agent 使用它，請到「設定 → 帳號」按「重新連接」。");
  });
});

it.each([401, 403, 200])("discards a late HTTP %i even at identical file time", async status => {
  const home = login(future()), file = join(home, "auth.json");
  const time = new Date(100000);
  utimesSync(file, time, time);
  const observer = vi.fn();
  const stop = onUsageSnapshot(observer);
  vi.stubGlobal("fetch", vi.fn(async () => {
    writeFileSync(file, JSON.stringify({ tokens: { account_id: "next", access_token: jwt(future() + 1) } }));
    utimesSync(file, time, time);
    return { status, ok: status === 200, json: async () => ({ credits: { balance: 5 } }) };
  }));
  try {
    const row = { id: "codex", name: "Codex", ...await fetchCodexUsage(home) };
    expect(row.status).toBe(status === 200 ? "ok" : "error");
    setUsageFetcherForTests(async () => ({ fetchedAt: new Date().toISOString(), providers: [row] }));
    expect((await getUsageSnapshot(true)).providers).toEqual([]);
    expect(observer.mock.calls.flatMap(([p]) => p.providers)).toEqual([]);
    expect(usageReadsRejected("codex")).toBe(false);
  } finally { stop(); }
});

it("rechecks cached expiry before a decision, without exposing a generation", async () => {
  const home = login(past());
  const row = { id: "codex", name: "Codex", ...await fetchCodexUsage(home) };
  setUsageFetcherForTests(async () => ({ fetchedAt: new Date().toISOString(), providers: [row] }));
  const snapshot = await getUsageSnapshot();
  expect(usageReadsRejected("codex")).toBe(true);
  expect(JSON.stringify(snapshot)).not.toMatch(/loginCurrent|acct|access_token|[a-f0-9]{64}/);
  writeFileSync(join(home, "auth.json"), "{}");
  expect(usageReadsRejected("codex")).toBe(false);
  expect(rejectedUsageProviderIds(snapshot)).toEqual([]);
  expect((await getUsageSnapshot()).providers).toEqual([]);
});

it("checks the generation again between observers and before using an accepted 401", async () => {
  const home = login(future());
  const row = { id: "codex", name: "Codex", ...await fetchCodexUsage(home) };
  setUsageFetcherForTests(async () => ({ fetchedAt: new Date().toISOString(), providers: [row] }));
  const seen: string[][] = [];
  const first = onUsageSnapshot(p => {
    seen.push(rejectedUsageProviderIds(p));
    writeFileSync(join(home, "auth.json"), "{}");
  });
  const second = onUsageSnapshot(p => seen.push(rejectedUsageProviderIds(p)));
  try {
    expect((await getUsageSnapshot()).providers).toEqual([]);
    expect(seen).toEqual([["codex"], []]);
    expect(usageReadsRejected("codex")).toBe(false);
  } finally { first(); second(); }
});

it("does not merge a previous login's successful plan or numbers into the next refusal", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const home = login(future());
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce({
    ok: true, status: 200, json: async () => ({ plan_type: "pro", credits: { balance: 5 } }),
  }).mockResolvedValueOnce({ ok: false, status: 401 }));
  setUsageFetcherForTests(async () => ({ fetchedAt: new Date().toISOString(),
    providers: [{ id: "codex", name: "Codex", ...await fetchCodexUsage(home) }] }));
  expect((await getUsageSnapshot()).providers[0]!.metrics.length).toBeGreaterThan(0);
  writeFileSync(join(home, "auth.json"), JSON.stringify({ tokens: { access_token: jwt(future() + 1), account_id: "other" } }));
  vi.setSystemTime(Date.now() + 600_000);
  const [row] = (await getUsageSnapshot()).providers;
  expect(row).toMatchObject({ status: "error", metrics: [] });
  expect(row?.plan).toBeUndefined();
  expect(usageReadsRejected("codex")).toBe(true);
});

it("keeps only other providers' last readings across restart, even with a legacy Codex file", async () => {
  const home = login(future());
  const file = join(home, "usage-last-good.json");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
    ok: true, status: 200, json: async () => ({ credits: { balance: 5 } }),
  }));
  const reading = await fetchCodexUsage(home);
  const good = [
    { id: "codex", name: "Codex", ...reading },
    { id: "codex:work", name: "Codex (work)", ...reading },
    { id: "kiro", name: "Kiro", status: "ok" as const, metrics: [{ type: "percent" as const, label: "Weekly", used: 42 }] },
  ];
  setUsageFetcherForTests(async () => ({ fetchedAt: new Date().toISOString(), providers: good }));
  await setUsageLastGoodFileForTests(file);
  expect((await getUsageSnapshot()).providers).toHaveLength(3);
  await setUsageLastGoodFileForTests(null); // drain the atomic write
  const saved = JSON.parse(readFileSync(file, "utf8"));
  expect(Object.keys(saved.rows)).toEqual(["kiro"]);

  // Exercise restore independently of the writer, including files from an older build.
  for (const provider of good.slice(0, 2)) saved.rows[provider.id] = { at: Date.now(), provider };
  writeFileSync(file, JSON.stringify(saved));
  setUsageFetcherForTests(async () => ({ fetchedAt: new Date().toISOString(),
    providers: good.map(({ id, name }) => ({ id, name, status: "error", error: "offline", metrics: [] })) }));
  await setUsageLastGoodFileForTests(file);
  expect((await getUsageSnapshot()).providers).toMatchObject([
    { id: "codex", status: "error", metrics: [] },
    { id: "codex:work", status: "error", metrics: [] },
    { id: "kiro", stale: true, metrics: [{ used: 42 }] },
  ]);
});

it.each(["cold", "cached", "switched"])("preserves the request's login on an outer deadline (%s)", async mode => {
  const home = login(future());
  vi.stubEnv("AGEND_HOME", home);
  vi.stubEnv("CODEX_HOME", home);
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  setUsageProvidersForTests([{ id: "codex", name: "Codex", fetch: fetchCodexUsage }]);
  setUsageProviderDeadlineForTests(100);
  setUsageFetcherForTests(() => fetchAllUsage({ defaults: {}, instances: {} } as never, "codex"));
  if (mode === "cached") {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true, status: 200, json: async () => ({ credits: { balance: 5 } }),
    }));
    expect((await getUsageSnapshot()).providers[0]?.metrics.length).toBeGreaterThan(0);
    vi.setSystemTime(Date.now() + 600_000);
  }
  let started!: () => void;
  const inFlight = new Promise<void>(resolve => { started = resolve; });
  vi.stubGlobal("fetch", () => { started(); return new Promise(() => {}); });
  const pending = getUsageSnapshot();
  await inFlight;
  if (mode === "switched") writeFileSync(join(home, "auth.json"), "{}");
  await vi.advanceTimersByTimeAsync(101);
  const { providers } = await pending;
  if (mode === "switched") expect(providers).toEqual([]);
  else if (mode === "cached") expect(providers).toMatchObject([{ stale: true, metrics: [{ value: 5 }] }]);
  else expect(providers).toMatchObject([{ status: "error", errorI18n: { key: "usage.error.unreachable" } }]);
});
