import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeMuseUsageSnapshot } from "../src/muse-usage-relay.js";
import { clearProviderRateLimitsForTests, reportProviderRateLimit } from "../src/usage/provider-alerts.js";
import { fetchAntigravityUsage, fetchClaudeUsage, fetchCodexUsage, fetchKiroUsage, setUsageProvidersForTests } from "../src/usage/providers.js";
import { getUsageSnapshot, onUsageSnapshot, refreshUsageAccount, setRunningUsageProviders, setUsageFetcherForTests } from "../src/usage/usage-api.js";
import { setUsageAttemptLogger, usageFetch, withUsageCause } from "../src/usage/vendor-attempts.js";

let home: string;
const active = new Set<string>();
const minute = 60_000;
const start = Date.UTC(2026, 2, 2);
const clock = (n: number) => vi.setSystemTime(start + minute * n);
const login = (id: string, token = id) => {
  mkdirSync(join(home, id), { recursive: true });
  writeFileSync(join(home, id, "auth.json"), JSON.stringify({ tokens: { access_token: token } }));
};
const calls: string[] = [];
let resetSeconds: number;
const ids = ["demo-active", "demo-idle"];
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "usage-cadence-"));
  vi.stubEnv("AGEND_HOME", home);
  vi.useFakeTimers({ now: start, toFake: ["Date"] });
  setUsageFetcherForTests(null);
  active.clear();
  active.add(ids[0]!);
  setRunningUsageProviders(() => active);
  calls.length = 0;
  resetSeconds = 7200;
  for (const id of ids) login(id);
  setUsageProvidersForTests([...ids.map(id => ({ id, name: id, fetch: () => fetchCodexUsage(join(home, id)) })),
    { id: "muse", name: "Muse", fetch: async () => ({ status: "ok" as const, observedAt: new Date().toISOString(), metrics: [] }) }]);
  vi.stubGlobal("fetch", async (_url: string, options: RequestInit) => {
    calls.push(new Headers(options.headers).get("authorization")!.slice(7));
    return { status: 200, ok: true, json: async () => ({
      five_hour: { utilization: 40 },
      rate_limit: { primary_window: { used_percent: 40, reset_after_seconds: resetSeconds } },
    }) };
  });
});
afterEach(() => {
  setUsageAttemptLogger(null);
  clearProviderRateLimitsForTests();
  setRunningUsageProviders(null);
  setUsageProvidersForTests(null);
  setUsageFetcherForTests(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

it("one hour of minute polls alternating config and Muse changes preserves each vendor clock", async () => {
  const notices: string[] = [];
  const stop = onUsageSnapshot(d => notices.push(...d.providers.map(p => p.id)));
  try {
    for (let i = 0; i < 60; i++) {
      clock(i);
      if (i % 2) writeMuseUsageSnapshot(join(home, "instances", "relay"), { observedAt: Date.now() });
      else writeFileSync(join(home, "fleet.yaml"), "#".repeat(i + 1));
      const data = await getUsageSnapshot();
      expect(data.providers.map(p => p.id)).toEqual([...ids, "muse"]);
      expect(data.providers[0]?.read?.completedAt).toBe(new Date(start + Math.floor(i / 5) * 5 * minute).toISOString());
    }
    expect(ids.map(id => calls.filter(c => c === id).length)).toEqual([12, 2]);
    expect(notices.filter(id => id !== "muse").sort()).toEqual([...calls].sort());
  } finally { stop(); }
});

it("does not extend the deadline after a local refresh and reads a changed login alone", async () => {
  await getUsageSnapshot();
  clock(4);
  login(ids[1]!, "replacement");
  writeFileSync(join(home, "fleet.yaml"), "# edited");
  await getUsageSnapshot();
  expect(calls.slice(2)).toEqual(["replacement"]);
  clock(5);
  await getUsageSnapshot();
  expect(calls.slice(2)).toEqual(["replacement", ids[0]]);
});

it("honors idle resets, a manual row read and a wake", async () => {
  resetSeconds = 6 * 60;
  await getUsageSnapshot();
  clock(5);
  await getUsageSnapshot();
  expect(calls.slice(2)).toEqual([ids[0]]);
  clock(6);
  await getUsageSnapshot();
  expect(calls.at(-1)).toBe(ids[1]);
  resetSeconds = 7200;
  await refreshUsageAccount(ids[1]!, () => ids, () => true);
  expect(calls.filter(id => id === ids[1])).toHaveLength(3);
  active.add(ids[1]!);
  clock(12);
  await getUsageSnapshot();
  expect(calls.filter(id => id === ids[1])).toHaveLength(4);
});

it("counts parallel HTTP attempts, including a rejected request, without request details", async () => {
  const events: unknown[] = [];
  setUsageAttemptLogger(e => events.push(e));
  vi.stubGlobal("fetch", vi.fn().mockRejectedValueOnce(new Error("private")).mockResolvedValueOnce({ status: 429 }));
  await Promise.allSettled([withUsageCause("manual", () => usageFetch("grok", "private")),
    withUsageCause("row", () => usageFetch("grok", "private"))]);
  expect(events).toEqual([
    { service: "grok", cause: "manual", status: 0, count: 1, durationMs: expect.any(Number) },
    { service: "grok", cause: "row", status: 429, count: 2, durationMs: expect.any(Number) },
  ]);
});

it("refreshes a formerly idle login on wake between batch ticks", async () => {
  await getUsageSnapshot();
  clock(5);
  await getUsageSnapshot();
  active.add(ids[1]!);
  clock(6);
  await getUsageSnapshot();
  expect(calls.slice(2)).toEqual(ids);
});

it("counts all three Antigravity calls and respects a local cap and its reset during idle backoff", async () => {
  vi.stubEnv("GEMINI_HOME", home);
  const store = join(home, "antigravity-cli");
  mkdirSync(store);
  writeFileSync(join(store, "antigravity-oauth-token"), JSON.stringify({
    token: { access_token: "fixture", expiry_date: start + 3_600_000 },
  }));
  vi.stubGlobal("fetch", async () => Response.json({ groups: [{ displayName: "Models", buckets: [
    { bucketId: "gemini-5h", remainingFraction: 0.5, resetTime: "2030-01-01T00:00:00Z" },
  ] }] }));
  const events: string[] = [];
  setUsageAttemptLogger(e => events.push(e.service + "/" + e.cause));
  setUsageProvidersForTests([{ id: "antigravity", name: "Antigravity", fetch: fetchAntigravityUsage }]);
  await getUsageSnapshot();
  expect(events).toEqual(Array(3).fill("antigravity/cold"));
  clock(1);
  reportProviderRateLimit("antigravity", "Resets in 2m");
  writeFileSync(join(home, "fleet.yaml"), "# inventory");
  const capped = (await getUsageSnapshot()).providers[0];
  expect(capped?.stale).toBeFalsy();
  expect(capped?.metrics[0]).toMatchObject({ labelI18n: { key: "usage.metric.agy_account_cap" }, used: 100, note: "binding" });
  expect(events).toHaveLength(3);
  clock(3);
  const recovered = (await getUsageSnapshot()).providers[0];
  expect(recovered?.stale).toBeFalsy();
  expect(recovered?.metrics[0]?.used).toBe(50);
  expect(events.slice(3)).toEqual(Array(3).fill("antigravity/scheduled"));
});

it("an expired Claude file cannot vouch for a fallback environment login across revisions", async () => {
  vi.stubEnv("CLAUDE_HOME", home);
  vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "fallback");
  setUsageProvidersForTests([{ id: "claude", name: "Claude", fetch: fetchClaudeUsage }]);
  writeFileSync(join(home, ".credentials.json"), JSON.stringify({
    claudeAiOauth: { accessToken: "file", expiresAt: start + 2 * minute },
  }));
  const http = vi.fn(async () => Response.json({ five_hour: { utilization: 25 } }));
  vi.stubGlobal("fetch", http);
  for (let i = 0; i < 4; i++) {
    clock(i);
    writeFileSync(join(home, "fleet.yaml"), "#".repeat(i + 1));
    await getUsageSnapshot();
    expect(http).toHaveBeenCalledTimes([1, 1, 2, 3][i]!);
  }
});

it("does not let a stamped, unexpired refresh-only file vouch for the environment token", async () => {
  vi.stubEnv("CLAUDE_HOME", home);
  // A usable, unexpired file access token would always win over the environment.
  writeFileSync(join(home, ".credentials.json"), JSON.stringify({
    claudeAiOauth: { refreshToken: "different-login", expiresAt: start + 60 * minute },
  }));
  setUsageProvidersForTests([{ id: "claude", name: "Claude", fetch: fetchClaudeUsage }]);
  for (const [index, token] of ["env-one", "env-two"].entries()) {
    clock(index);
    vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", token);
    writeFileSync(join(home, "fleet.yaml"), "#".repeat(index + 1));
    await getUsageSnapshot();
  }
  expect(calls).toEqual(["env-one", "env-two"]);
});

it("rechecks the default Claude file stamp even when expiry and token length match", async () => {
  vi.stubEnv("CLAUDE_HOME", home);
  setUsageProvidersForTests([{ id: "claude", name: "Claude", fetch: fetchClaudeUsage }]);
  for (const [index, accessToken] of ["one", "two"].entries()) {
    clock(index);
    writeFileSync(join(home, "replacement"), JSON.stringify({
      claudeAiOauth: { accessToken, expiresAt: start + 60 * minute },
    }));
    renameSync(join(home, "replacement"), join(home, ".credentials.json"));
    writeMuseUsageSnapshot(join(home, "instances", "relay"), { observedAt: Date.now() });
    await getUsageSnapshot();
  }
  expect(calls).toEqual(["one", "two"]);
});

it("reads the new Kiro login after a WAL-only change across a config revision", async () => {
  vi.stubEnv("KIRO_CLI_HOME", home);
  setUsageProvidersForTests([{ id: "kiro", name: "Kiro", fetch: fetchKiroUsage }]);
  vi.stubGlobal("fetch", async (_url: string, options: RequestInit) => {
    const token = new Headers(options.headers).get("authorization");
    calls.push(token!);
    return Response.json({ usageBreakdownList: [
      { resourceType: "CREDIT", currentUsage: token === "Bearer first" ? 10 : 70, usageLimit: 100 },
    ] });
  });
  const file = join(home, "data.sqlite3");
  const stamp = () => {
    const s = statSync(file, { bigint: true });
    return [s.dev, s.ino, s.size, s.ctimeNs, s.mtimeNs];
  };
  const usage = async () => (await getUsageSnapshot()).providers[0]?.metrics[0]?.used;
  // Keep the writer open so closing the usage reader cannot checkpoint the WAL.
  const db = new Database(file);
  try {
    db.pragma("journal_mode = WAL");
    db.pragma("wal_autocheckpoint = 0");
    db.exec("CREATE TABLE auth_kv(key TEXT PRIMARY KEY, value TEXT)");
    const save = db.prepare("INSERT OR REPLACE INTO auth_kv VALUES ('kirocli:odic:token', ?)");
    const signIn = (access_token: string) => save.run(JSON.stringify({ access_token, provider: "builder-id" }));
    signIn("first");
    const main = stamp();
    const walSize = statSync(file + "-wal").size;
    expect(await usage()).toBe(10);
    clock(1);
    writeFileSync(join(home, "fleet.yaml"), "# unrelated edit");
    expect(await usage()).toBe(10);
    expect(calls).toEqual(["Bearer first"]);

    signIn("second");
    expect(stamp()).toEqual(main);
    expect(statSync(file + "-wal").size).toBeGreaterThan(walSize);
    clock(2);
    writeFileSync(join(home, "fleet.yaml"), "# another unrelated edit");
    expect(await usage()).toBe(70);
    expect(calls).toEqual(["Bearer first", "Bearer second"]);
  } finally { db.close(); }
});
