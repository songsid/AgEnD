import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { credentialProfileStoreHome } from "../src/backend/credential-profile.js";
import { fetchAllUsage, setUsageProvidersForTests } from "../src/usage/providers.js";
import { filterUsageProviders, formatUsageSummary, getUsageSnapshot, onUsageSnapshot, refreshUsageAccount, setUsageFetcherForTests, setUsageLastGoodFileForTests } from "../src/usage/usage-api.js";
import { agentUsage } from "../src/usage/agent-output.js";

let root: string;
const saved = process.env.AGEND_HOME;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "usage-unused-3883-")); process.env.AGEND_HOME = root; });
afterEach(() => { vi.unstubAllEnvs(); setUsageProvidersForTests(null); rmSync(root, { recursive: true, force: true }); if (saved === undefined) delete process.env.AGEND_HOME; else process.env.AGEND_HOME = saved; });
function login(backend: string, profile: string) {
  const home = credentialProfileStoreHome(root, backend, profile);
  mkdirSync(home, { recursive: true });
  if (backend === "kiro-cli") {
    const db = new Database(join(home, "data.sqlite3"));
    db.exec("CREATE TABLE auth_kv (key TEXT PRIMARY KEY, value TEXT)");
    db.prepare("INSERT INTO auth_kv VALUES (?, ?)").run("kirocli:odic:token", JSON.stringify({ access_token: "inert-test-token", expires_at: new Date(Date.now() + 3600000).toISOString(), region: "us-east-1", start_url: "https://view.awsapps.com/start" })); db.close();
  } else if (backend === "antigravity") writeFileSync(join(home, "antigravity-oauth-token"), JSON.stringify({ token: { access_token: "inert-test-token" } }));
  else writeFileSync(join(home, backend === "codex" ? "auth.json" : ".credentials.json"), JSON.stringify(backend === "codex" ? { tokens: { access_token: "inert-test-token" } } : { claudeAiOauth: { accessToken: "inert-test-token" } }));
}
const metrics = [{ label: "Weekly", type: "percent" as const, used: 100, resetsAt: "2026-12-01T00:00:00Z" }, { label: "Rate limit resets", type: "count" as const, value: 3, unit: "available" }];
describe("#3883 logged-in profiles survive their last agent moving away", () => {
  it.each([["codex", "codex"], ["kiro-cli", "kiro"], ["claude-code", "claude"], ["antigravity", "antigravity"]])("retains %s windows and reset vouchers through the shared web/chat/tool filter", async (backend, id) => {
    login(backend!, "full");
    setUsageProvidersForTests([{ id: id!, name: id!, fetch: async home => home ? { status: "ok", metrics } : { status: "no-credentials", metrics: [] } }]);
    const binding = { backend, backend_options: { [backend!]: { credential_profile: "full" } } };
    const before = await fetchAllUsage({ instances: { worker: binding } });
    expect(before.providers.find(p => p.profile === "full")?.noAgents).toBeUndefined();
    const after = filterUsageProviders(await fetchAllUsage({ instances: { worker: { backend: "grok" } } }), [], { hostLogins: true });
    expect(after.providers).toHaveLength(1);
    expect(after.providers[0]).toMatchObject({ id: `${id}:full`, profile: "full", noAgents: true, metrics });
    expect(formatUsageSummary(after)).toContain("100%");
    expect(formatUsageSummary(after)).toMatch(/no agents/i);
    const compact = agentUsage(after);
    expect(compact.providers[0]).toMatchObject({ profile: "full", status: "no agents on this profile" });
    const account = compact.providers[0]!;
    expect("windows" in account && account.windows.join(" ")).toContain("Rate limit resets 3 available");
    // Other consumers keep their explicit active-only filter (e.g. platform presence).
    if (id !== "claude") expect(filterUsageProviders(after, []).providers).toEqual([]);
  });
  it("does not grow rows for unused signed-out Codex profile directories", async () => {
    mkdirSync(credentialProfileStoreHome(root, "codex", "empty"), { recursive: true });
    setUsageProvidersForTests([{ id: "codex", name: "Codex", fetch: async home => ({ status: home ? "ok" : "no-credentials", metrics }) }]);
    expect((await fetchAllUsage({ instances: {} })).providers).toEqual([]);
  });
});

it("discovers a signed-in Kiro default beside a named binding only for the admin panel", async () => {
  login("kiro-cli", "named");
  const home = join(root, "shared");
  vi.stubEnv("KIRO_CLI_HOME", home);
  setUsageProvidersForTests([{ id: "kiro", name: "Kiro", fetch: async () => ({ status: "ok", metrics }) }]);
  const config = { instances: { worker: { backend: "kiro-cli", backend_options: { "kiro-cli": { credential_profile: "named" } } } } };
  const ids = (s: Awaited<ReturnType<typeof fetchAllUsage>>) => s.providers.map(p => p.id);
  expect(ids(await fetchAllUsage(config))).toEqual(["kiro:named"]);
  mkdirSync(home);
  const db = new Database(join(home, "data.sqlite3"));
  db.exec("CREATE TABLE auth_kv (key TEXT PRIMARY KEY, value TEXT)");
  db.prepare("INSERT INTO auth_kv VALUES (?, ?)").run("kirocli:odic:token", JSON.stringify({ access_token: "synthetic" }));
  db.close();
  const snapshot = await fetchAllUsage(config, undefined, false, undefined, { includeIdleDefaults: true });
  expect(ids(filterUsageProviders(snapshot, [], { hostLogins: true, adminPanel: true }))).toEqual(["kiro", "kiro:named"]);
  expect(ids(filterUsageProviders(snapshot, [], { hostLogins: true }))).toEqual(["kiro:named"]);
  expect(ids(filterUsageProviders(snapshot))).toEqual(["kiro:named"]);

  // Warm the real shared cache from a tool. Only the local admin may act on its extra row.
  writeFileSync(join(root, "fleet.yaml"), JSON.stringify(config));
  setUsageFetcherForTests(null);
  const observed: string[][] = [];
  const stop = onUsageSnapshot(batch => observed.push(ids(batch)));
  try {
    expect(ids(await getUsageSnapshot())).toEqual(["kiro:named"]);
    expect(observed).toEqual([["kiro:named"]]);
    const active = () => ["kiro:named"];
    expect(await refreshUsageAccount("kiro", active, () => true)).toBeNull();
    expect(await refreshUsageAccount("kiro", active, () => true, undefined, true)).toMatchObject({ row: { id: "kiro" } });
    expect(ids(await getUsageSnapshot())).toEqual(["kiro:named"]);
  } finally {
    stop();
    setUsageFetcherForTests(null);
  }
});

it("omits missing credentials and a signed-out Kiro store from idle admin accounts", () => {
  const snapshot = { fetchedAt: new Date().toISOString(), providers: [
    { id: "codex", name: "Codex", status: "no-credentials" as const, metrics: [] },
    { id: "kiro", name: "Kiro", status: "ok" as const, metrics: [], hintI18n: { key: "usage.hint.kiro_signed_out" as const } },
  ] };
  expect(filterUsageProviders(snapshot, [], { hostLogins: true, adminPanel: true }).providers).toEqual([]);
});

it.each(["ordinary", "service wait", "account wait"])("rebuilds Claude inventory during an in-flight profile switch (%s)", async mode => {
  setUsageFetcherForTests(null);
  vi.useFakeTimers({ now: new Date("2026-12-18T06:35:22Z"), toFake: ["Date"] });
  try {
    const old = ["first", "second", "third"];
    for (const name of old) login("claude-code", name);
    if (mode === "account wait") mkdirSync(credentialProfileStoreHome(root, "claude-code", "new"), { recursive: true });
    const bind = (profile: string) => writeFileSync(join(root, "fleet.yaml"), JSON.stringify({
      instances: { worker: { working_directory: root, backend: "claude-code", backend_options: { "claude-code": { credential_profile: profile } } } },
    }));
    bind("first");
    let switched = false;
    const calls: string[] = [];
    setUsageProvidersForTests([
      { id: "claude", name: "Claude", fetch: async (_, scope) => {
        if (!scope?.profile || (scope.profile === "new" && scope.hostOnly)) return { status: "no-credentials", metrics: [] };
        calls.push(scope.profile);
        if (!switched) {
          switched = true;
          login("claude-code", "new");
          bind("new");
        }
        return { status: "ok", metrics: [{ type: "percent", label: "Weekly", used: scope.profile === "new" ? 7 : 42 }],
          ...(mode === "service wait" && scope.profile === "first" ? { retryAfterSec: 60 } : {}) };
      } },
      { id: "muse", name: "Muse", fetch: async () => ({ status: "ok", metrics: [] }) },
    ]);
    await getUsageSnapshot(mode === "account wait");
    vi.advanceTimersByTime(10_000);
    const rows = (await getUsageSnapshot()).providers.filter(p => p.profile);
    expect(rows.map(p => p.profile)).toEqual(["first", "new", "second", "third"]);
    for (const row of rows.filter(p => p.profile !== "new")) {
      expect(row.metrics[0]).toMatchObject({ used: 42 });
      expect(row.noAgents).toBe(true);
      if (mode !== "ordinary") expect(row.stale).toBe(true);
    }
    const added = rows.find(p => p.profile === "new")!;
    expect(added.noAgents).toBeUndefined();
    if (mode === "ordinary") expect(added.metrics[0]).toMatchObject({ used: 7 });
    else {
      expect(added).toMatchObject({ metrics: [], read: { result: "waiting" } });
      expect(added.cachedAt).toBeUndefined();
      expect(calls).toEqual(old);
      bind("first");
      vi.advanceTimersByTime(6_000);
      expect((await getUsageSnapshot()).providers.some(p => p.profile === "new")).toBe(false);
      bind("new");
      vi.advanceTimersByTime(45_000);
      expect((await getUsageSnapshot(true)).providers.find(p => p.profile === "new")?.metrics[0]).toMatchObject({ used: 7 });
    }
  } finally {
    setUsageFetcherForTests(null);
    vi.useRealTimers();
  }
});

it.each(["usage.hint.claude_profile_signed_out", "usage.hint.claude_profile_signed_out_chat"] as const)(
  "drops binding-only %s after the last agent moves, including on the next cache hit", async key => {
    setUsageFetcherForTests(null);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      mkdirSync(credentialProfileStoreHome(root, "claude-code", "empty"), { recursive: true });
      login("claude-code", "connected");
      const configure = (profiles: string[]) => writeFileSync(join(root, "fleet.yaml"), JSON.stringify({
        instances: Object.fromEntries(profiles.map(profile => [profile, {
          working_directory: root, backend: "claude-code", backend_options: { "claude-code": { credential_profile: profile } },
        }])),
      }));
      configure(["empty", "connected"]);
      setUsageProvidersForTests([
        { id: "claude", name: "Claude", fetch: async (_, scope) => {
          if (!scope?.profile || (scope.hostOnly && scope.profile === "empty")) return { status: "no-credentials", metrics: [] };
          if (scope.profile === "empty") return { status: "ok", hintI18n: { key }, metrics: [] };
          return { status: "ok", metrics: [{ type: "percent", label: "Weekly", used: 42 }] };
        } },
        { id: "muse", name: "Muse", fetch: async () => ({ status: "ok", metrics: [] }) },
      ]);
      const first = await getUsageSnapshot(true);
      expect(first.providers.find(p => p.profile === "empty")?.hintI18n?.key).toBe(key);
      configure(["another"]);
      vi.advanceTimersByTime(10_000);
      for (const result of [await getUsageSnapshot(), await getUsageSnapshot()]) {
        expect(result.providers.some(p => p.profile === "empty")).toBe(false);
        expect(result.providers.find(p => p.profile === "connected")).toMatchObject({
          noAgents: true, stale: true, cachedAt: first.fetchedAt, metrics: [{ used: 42 }],
        });
      }
    } finally {
      setUsageFetcherForTests(null);
      vi.useRealTimers();
    }
  },
);

it.each(["usage.hint.claude_profile_signed_out", "usage.hint.claude_profile_signed_out_chat"] as const)(
  "never revives pre-sign-out meters after %s, a Muse-only batch and rebind", async key => {
    setUsageFetcherForTests(null);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const file = join(root, "usage-last-good.json");
      await setUsageLastGoodFileForTests(file);
      const bind = (active: boolean) => writeFileSync(join(root, "fleet.yaml"), JSON.stringify({
        instances: active ? { worker: { working_directory: root, backend: "claude-code",
          backend_options: { "claude-code": { credential_profile: "work" } } } } : {},
      }));
      bind(true);
      mkdirSync(credentialProfileStoreHome(root, "claude-code", "work"), { recursive: true });
      let reads = 0;
      setUsageProvidersForTests([
        { id: "claude", name: "Claude", fetch: async (_, scope) => {
          if (!scope?.profile || scope.hostOnly) return { status: "no-credentials", metrics: [] };
          if (++reads === 1) return { status: "ok", metrics: [{ type: "percent", label: "Weekly", used: 42 }] };
          return { status: "ok", hintI18n: { key }, metrics: [] };
        } },
        { id: "muse", name: "Muse", fetch: async () => ({ status: "ok", metrics: [] }) },
      ]);
      const work = async () => (await getUsageSnapshot()).providers.find(p => p.profile === "work");
      expect((await work())?.metrics[0]).toMatchObject({ used: 42 });
      vi.advanceTimersByTime(600_000);
      expect((await getUsageSnapshot(true)).providers.find(p => p.profile === "work")).toMatchObject({ hintI18n: { key }, metrics: [] });
      await setUsageLastGoodFileForTests(null);
      expect(JSON.parse(readFileSync(file, "utf8")).rows["claude:work"]).toBeUndefined();
      bind(false);
      vi.advanceTimersByTime(6_000);
      expect((await getUsageSnapshot()).providers.map(p => p.id)).toEqual(["muse"]);
      bind(true);
      vi.advanceTimersByTime(6_000);
      for (const row of [await work(), await work()]) {
        expect(row).toMatchObject({ metrics: [], read: { result: "waiting" } });
        expect(row?.cachedAt).toBeUndefined();
      }
      expect(reads).toBe(2);
    } finally {
      await setUsageLastGoodFileForTests(null);
      setUsageFetcherForTests(null);
      vi.useRealTimers();
    }
  },
);
