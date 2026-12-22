/**
 * M-4298: a setup-token profile's usage-only Claude sign-in — its own config dir, read only for `api/oauth/usage`,
 * automatically renewed by `claude auth status` in that dir, never beside a runner. The same-seat rule compares weekly resets
 * while both readings are fresh and both show usage. A
 * mismatch falls back to the agents' own numbers. Keep sign-in alive is on by default. Scratch AGEND_HOME; no CLI runs.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { defaultUsageTarget } from "../src/usage/default-usage-target.js";
import { managedClaudeBinding } from "../src/claude-credential-launch.js";
import { structuredSignInUsageEnvironment, structuredSignInProfileEnvironment } from "../src/structured-signin-transport.js";
import { accountUsage } from "../src/accounts-view.js";
import { agentUsage } from "../src/usage/agent-output.js";
import { getUsageSnapshot, handleUsageRequest, onUsageSnapshot, refreshUsageAccount, setUsageFetcherForTests } from "../src/usage/usage-api.js";
import { ClaudeCredentialVault } from "../src/claude-credential-vault.js";
import {
  USAGE_SIGNIN_ARGS, claudeUsageSigninDir, claudeUsageSigninRoot, disconnectUsageSignin, ensureClaudeUsageSigninDir, judgeSeat, lastSeat, keepUsageSigninsAlive,
  readUsageSigninLogin, usagePanelAction, refreshUsageSignin, rememberSeat, setUsageSigninKeepAlive, usageSigninKeepAlive, usageSigninView,
} from "../src/usage/claude-usage-signin.js";
import { loginCurrent } from "../src/usage/codex-generation.js";
import { sameUsageStore, fetchAllUsage, fetchClaudeUsage, redactManagedClaudeUsage, setUsageSigninStatusRunnerForTests, type ProviderUsage } from "../src/usage/providers.js";

const dirs: string[] = [], vaults: ClaudeCredentialVault[] = [];
afterEach(() => {
  vi.useRealTimers(); setUsageFetcherForTests(null);
  vi.unstubAllEnvs(); vi.unstubAllGlobals(); setUsageSigninStatusRunnerForTests(null);
  for (const v of vaults.splice(0)) v.close(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  rememberSeat("work", "unknown");
});
const NOW = Date.now(), H = 3_600_000, D = 24 * H;
const scratch = () => { const d = mkdtempSync(join(tmpdir(), "usage-signin-")); dirs.push(d); return d; };
/** A usage sign-in's credentials file (synthetic values only). */
function login(dir: string, o: { expiresAt?: number; endsAt?: number; blank?: boolean; access?: string } = {}) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ".credentials.json"), JSON.stringify({ claudeAiOauth: o.blank
    ? { accessToken: "", refreshToken: "", expiresAt: 0 }
    : { accessToken: o.access ?? "synthetic-access", refreshToken: "synthetic-refresh", expiresAt: o.expiresAt ?? NOW + 6 * H, refreshTokenExpiresAt: o.endsAt ?? NOW + 20 * D, subscriptionType: "team", rateLimitTier: "default_claude_max_5x" } }));
}

describe("the same-seat rule", () => {
  const r = (usedPercent: number, resetsAtMs: number | null, observedAtMs = NOW) => ({ usedPercent, resetsAtMs, observedAtMs });
  const reset = NOW + 50 * H;
  it("accepts a lagging 88% statusline against 92% for the same weekly reset", () => {
    expect(judgeSeat(r(92, reset), r(88, reset), NOW)).toBe("same");
    expect(judgeSeat(r(1, reset + 59_999), r(99, reset), NOW)).toBe("same");
  });
  it("requires fresh reset times more than three minutes apart for a different account", () => {
    expect(judgeSeat(r(59, reset), r(59, reset + 60_000), NOW)).toBe("unknown");
    expect(judgeSeat(r(59, reset + 180_000), r(59, reset), NOW)).toBe("unknown");
    expect(judgeSeat(r(59, reset + 180_001), r(59, reset), NOW)).toBe("different");
    expect(judgeSeat(r(59, reset), r(59, reset + H), NOW)).toBe("different");
  });
  it("distinguishes resets three days apart after the first hour of both cycles", () => {
    expect(judgeSeat(r(88, reset), r(92, reset + 3 * D), NOW)).toBe("different");
    const early = r(1, NOW + 7 * D - H + 1);
    expect(judgeSeat(early, r(92, reset), NOW)).toBe("unknown");
    expect(judgeSeat(r(88, reset), early, NOW)).toBe("unknown");
    expect(judgeSeat(r(1, NOW + 7 * D - H), r(92, reset), NOW)).toBe("different");
  });
  it("treats either zero or a whole weekly window as inconclusive", () => {
    expect(judgeSeat(r(0, reset), r(92, reset), NOW)).toBe("unknown");
    expect(judgeSeat(r(92, reset), r(0, reset + D), NOW)).toBe("unknown");
    const old = Date.parse("2026-12-14T22:00:00Z"), next = Date.parse("2026-12-21T22:00:00Z");
    expect(judgeSeat(r(92, old, old - 1000), r(0, next, old + 1000), old + 1000)).toBe("unknown");
    for (const skew of [-180_000, 0, 180_000]) {
      expect(judgeSeat(r(92, old, old - 1000), r(1, next + skew, old - 1000), old - 1000)).toBe("unknown");
    }
  });
  it("leaves the verdict unknown across the weekly reset boundary in either direction", () => {
    const previous = r(92, NOW - 1, NOW - 60_000), next = r(1, NOW + 3 * D);
    expect(judgeSeat(next, previous, NOW)).toBe("unknown");
    expect(judgeSeat(previous, next, NOW)).toBe("unknown");
    expect(judgeSeat(r(92, NOW), next, NOW)).toBe("unknown");
  });
  it("not judged: a stale reading, both at 0, or no reset", () => {
    expect(judgeSeat(r(59, reset), r(10, reset + H, NOW - 61 * 60_000), NOW)).toBe("unknown");
    expect(judgeSeat(r(59, reset, NOW - 61 * 60_000), r(10, reset + H), NOW)).toBe("unknown");
    expect(judgeSeat(r(0, reset), r(0, reset + 9 * H), NOW)).toBe("unknown");
    expect(judgeSeat(r(0, reset), r(0, reset), NOW)).toBe("unknown");
    expect(judgeSeat(r(59, NaN), r(59, reset), NOW)).toBe("unknown");
    expect(judgeSeat(r(59, null), r(59, reset), NOW)).toBe("unknown");
    expect(judgeSeat(null, r(59, reset), NOW)).toBe("unknown");
  });
});

describe("its folder, its login, its settings", () => {
  it("lives under credential-profiles/claude-code-usage/<profile>, never the runner's dir; bad names refused", () => {
    const home = scratch();
    expect(claudeUsageSigninDir(home, "work")).toBe(join(home, "credential-profiles", "claude-code-usage", "work"));
    expect(claudeUsageSigninDir(home, "../x")).toBeNull();
    const dir = ensureClaudeUsageSigninDir(home, "work")!;
    expect(lstatSync(dir).mode & 0o777).toBe(0o700);
    expect(existsSync(join(home, "credential-profiles", "claude-code"))).toBe(false);
  });
  it("a linked folder is refused", () => {
    const home = scratch(), elsewhere = scratch();
    mkdirSync(claudeUsageSigninRoot(home), { recursive: true });
    symlinkSync(elsewhere, join(claudeUsageSigninRoot(home), "work"));
    expect(ensureClaudeUsageSigninDir(home, "work")).toBeNull();
  });
  it("the login as dates: ok, ended (blanked by the CLI), missing", () => {
    const home = scratch(), dir = claudeUsageSigninDir(home, "work")!;
    expect(readUsageSigninLogin(dir).state).toBe("missing");
    login(dir); expect(readUsageSigninLogin(dir)).toMatchObject({ state: "ok", plan: "team" });
    login(dir, { blank: true }); expect(readUsageSigninLogin(dir).state).toBe("ended");
  });
  it("Keep sign-in alive is on by default; the switch is kept", () => {
    const home = scratch();
    expect(usageSigninKeepAlive(home, "work")).toBe(true);
    setUsageSigninKeepAlive(home, "work", false); expect(usageSigninKeepAlive(home, "work")).toBe(false);
    setUsageSigninKeepAlive(home, "work", true); expect(usageSigninKeepAlive(home, "work")).toBe(true);
  });
  it("the card's view: not connected; connected with plan and end; ends soon; ended; different account", () => {
    const home = scratch(), dir = claudeUsageSigninDir(home, "work")!;
    expect(usageSigninView(home, "work", NOW)).toEqual({ connected: false, keepAlive: true });
    login(dir);
    const v = usageSigninView(home, "work", NOW);
    expect(v).toMatchObject({ connected: true, keepAlive: true, plan: "team" });
    expect(v.canRenew).toBeUndefined();
    expect(usageSigninView(home, "work", NOW + 6 * H - 5 * 60_000).canRenew).toBe(true);
    expect(v.endsSoon).toBeUndefined(); expect(v.seat).toBeUndefined();
    login(dir, { endsAt: NOW + 2 * D }); expect(usageSigninView(home, "work", NOW).endsSoon).toBe(true);
    rememberSeat("work", "different"); expect(usageSigninView(home, "work", NOW).seat).toBe("different");
    login(dir, { blank: true }); expect(usageSigninView(home, "work", NOW)).toMatchObject({ connected: false, ended: true });
    expect(JSON.stringify(usageSigninView(home, "work", NOW))).not.toContain("synthetic");
  });
});

describe("renewal: auth status in its own dir only", () => {
  it("records refreshed when the file moves on; needs_sign_in when the CLI blanked it; one run at a time", async () => {
    const home = scratch(), dir = claudeUsageSigninDir(home, "work")!;
    login(dir, { expiresAt: NOW - 1000 });
    const seen: string[] = [];
    let release!: () => void;
    const run = vi.fn(async (d: string) => { seen.push(d); await new Promise<void>(r => { release = r; }); login(d, { expiresAt: NOW + 8 * H }); return { code: 0 }; });
    const a = refreshUsageSignin(home, "work", run), b = refreshUsageSignin(home, "work", run);
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    release();
    expect(await a).toBe("refreshed"); expect(await b).toBe("refreshed");
    expect(seen).toEqual([dir]);
    expect(usageSigninView(home, "work").lastOutcome).toBe("refreshed");
    login(dir, { expiresAt: NOW - 1000 });
    expect(await refreshUsageSignin(home, "work", async d => { login(d, { blank: true }); return { code: 0 }; })).toBe("needs_sign_in");
    expect(usageSigninView(home, "work")).toMatchObject({ connected: false, ended: true });
  });
  it.skipIf(process.platform === "darwin")("the Fleet keeper renews successive eight-hour grants before expiry", async () => {
    const { FleetManager } = await import("../src/fleet-manager.js");
    vi.useFakeTimers({ now: NOW, toFake: ["Date", "setTimeout", "clearTimeout"] });
    const home = scratch(), dir = claudeUsageSigninDir(home, "work")!;
    mkdirSync(join(home, "credential-profiles", "claude-code", "work"), { recursive: true });
    const vault = new ClaudeCredentialVault(home); vaults.push(vault);
    vault.write("work", 0, { kind: "setup-token", value: "synthetic-" + "x".repeat(48) }, { adapterId: "host", userId: "operator" });
    // Each half of eligibility matters. One grant lost its account folder,
    // the other has a folder but no longer has a managed setup-token.
    vault.write("orphan", 0, { kind: "setup-token", value: "synthetic-" + "y".repeat(48) }, { adapterId: "host", userId: "operator" });
    mkdirSync(join(home, "credential-profiles", "claude-code", "other"), { recursive: true });
    for (const profile of ["orphan", "other"]) login(claudeUsageSigninDir(home, profile)!, { expiresAt: NOW - 1000 });
    const expires = () => readUsageSigninLogin(dir).expiresAt!;
    login(dir, { expiresAt: NOW + 8 * H });
    const run = vi.fn(async (d: string) => {
      expect(d).toBe(dir);
      expect(expires() - Date.now()).toBeGreaterThan(0);
      login(d, { expiresAt: Date.now() + 8 * H });
      return { code: 0 };
    });
    const leftover = join(claudeUsageSigninRoot(home), "@default-" + randomUUID() + "-1");
    mkdirSync(leftover, { mode: 0o700 });
    const host = Object.assign(Object.create(FleetManager.prototype), {
      dataDir: home, usageSigninStatus: run, usageSigninKeeper: null, usageSigninBusy: new Set(),
    });
    (FleetManager.prototype as any).startUsageSigninKeeper.call(host);
    try {
      for (let cycle = 1; cycle <= 2; cycle++) {
        const expiry = expires();
        await vi.advanceTimersByTimeAsync(expiry - Date.now() - 6 * 60_000);
        expect(existsSync(leftover)).toBe(false);
        expect(run).toHaveBeenCalledTimes(cycle - 1);
        await vi.advanceTimersByTimeAsync(6 * 60_000);
        expect(run).toHaveBeenCalledTimes(cycle);
        expect(expires()).toBeGreaterThan(expiry + 7 * H);
      }
    } finally {
      if (host.usageSigninKeeper) clearTimeout(host.usageSigninKeeper);
    }
  }, 30_000);
  it("the keeper skips fresh, disabled and just-attempted sign-ins", async () => {
    const home = scratch();
    for (const p of ["due", "fresh", "off", "recent"]) login(claudeUsageSigninDir(home, p)!, { expiresAt: p === "fresh" ? NOW + 6 * H : NOW - 1000 });
    setUsageSigninKeepAlive(home, "off", false);
    const run = vi.fn(async (d: string) => { login(d, { expiresAt: NOW + 8 * H }); return { code: 0 }; });
    await refreshUsageSignin(home, "recent", async () => ({ code: 0 }), () => NOW - 60_000);
    login(claudeUsageSigninDir(home, "recent")!, { expiresAt: NOW - 1000 });
    run.mockClear();
    await keepUsageSigninsAlive(home, run, () => NOW);
    expect(run.mock.calls.map(c => c[0])).toEqual([claudeUsageSigninDir(home, "due")]);
  });
});

describe("Disconnect", () => {
  it("logs out in its dir, then removes the dir and its settings; the agents' dir is untouched", async () => {
    const home = scratch(), dir = claudeUsageSigninDir(home, "work")!, runner = join(home, "credential-profiles", "claude-code", "work");
    login(dir); mkdirSync(runner, { recursive: true }); writeFileSync(join(runner, "keep"), "x");
    setUsageSigninKeepAlive(home, "work", false);
    const logout = vi.fn(async () => ({ code: 0 }));
    expect(await disconnectUsageSignin(home, "work", logout)).toBe(true);
    expect(logout).toHaveBeenCalledWith(dir);
    expect(existsSync(dir)).toBe(false); expect(readFileSync(join(runner, "keep"), "utf8")).toBe("x");
    expect(usageSigninKeepAlive(home, "work")).toBe(true);
    expect(await disconnectUsageSignin(home, "work", logout)).toBe(false);
  });
  it("a linked folder is never followed", async () => {
    const home = scratch(), elsewhere = scratch();
    writeFileSync(join(elsewhere, "precious"), "x");
    mkdirSync(claudeUsageSigninRoot(home), { recursive: true });
    symlinkSync(elsewhere, join(claudeUsageSigninRoot(home), "work"));
    expect(await disconnectUsageSignin(home, "work", async () => ({}))).toBe(false);
    expect(existsSync(join(elsewhere, "precious"))).toBe(true);
  });
  it("a linked root is never followed either (Fable on #5030)", async () => {
    const home = scratch(), elsewhere = scratch();
    mkdirSync(join(elsewhere, "work"), { recursive: true }); writeFileSync(join(elsewhere, "work", "precious"), "x");
    mkdirSync(join(home, "credential-profiles"), { recursive: true });
    symlinkSync(elsewhere, claudeUsageSigninRoot(home));
    const logout = vi.fn(async () => ({}));
    expect(await disconnectUsageSignin(home, "work", logout)).toBe(false);
    expect(logout).not.toHaveBeenCalled();
    expect(existsSync(join(elsewhere, "work", "precious"))).toBe(true);
  });
});

describe("Usage: a setup-token profile read through its usage sign-in", () => {
  const actor = { adapterId: "host", userId: "operator" }, value = "synthetic-" + "x".repeat(48);
  const weekReset = NOW + 50 * H;
  function rig(week = 44, profile: string | null = "work") {
    const home = scratch();
    vi.stubEnv("HOME", home); vi.stubEnv("AGEND_HOME", home); vi.stubEnv("CLAUDE_CONFIG_DIR", join(home, "claude"));
    writeFileSync(join(home, "fleet.yaml"), "defaults: {}\ninstances: {}\n");
    const vault = new ClaudeCredentialVault(home); vaults.push(vault);
    const record = vault.write(profile, 0, { kind: "setup-token", value }, actor);
    const profileHome = profile ? join(home, "credential-profiles", "claude-code", profile) : join(home, "claude");
    const dir = join(home, "instances", "agent1"); mkdirSync(dir, { recursive: true });
    const launch = randomUUID();
    writeFileSync(join(dir, `claude-credential-${randomUUID()}.json`), JSON.stringify({ binding: { home, profile, id: record.id, revision: record.revision, kind: "setup-token" },
      env: { AGEND_CLAUDE_LAUNCH_ID: launch, CLAUDE_CONFIG_DIR: profileHome }, ready: true }));
    const file = join(dir, "statusline.json");
    writeFileSync(file, JSON.stringify({ transcript_path: join(profileHome, "projects", "-work", "s.jsonl"), _agendLaunchId: launch,
      rate_limits: { five_hour: { used_percentage: 12, resets_at: Math.floor((NOW + 2 * H) / 1000) }, seven_day: { used_percentage: week, resets_at: Math.floor(weekReset / 1000) } } }));
    const at = (NOW - 5 * 60_000) / 1000; utimesSync(file, at, at);
    return { home, vault, record, usageDir: claudeUsageSigninDir(home, "work")! };
  }
  const api = (week: number, reset = weekReset) => ({
    five_hour: { utilization: 12, resets_at: new Date(NOW + 2 * H).toISOString() },
    seven_day: { utilization: week, resets_at: new Date(reset).toISOString() },
    seven_day_opus: null, seven_day_sonnet: null,
    limits: [{ kind: "weekly_all", percent: week, is_active: true }, { kind: "weekly_scoped", percent: 7, resets_at: new Date(reset).toISOString(), is_active: false, scope: { model: { display_name: "Fable" } } }],
  });
  const stubApi = (body: unknown, status = 200) => {
    const f = vi.fn(async (url: string, init: { headers: Record<string, string> }) => ({ ok: status === 200, status, headers: { get: () => null }, json: async () => body, url, init }));
    vi.stubGlobal("fetch", f); return f;
  };
  const meters = (p: { metrics: Array<{ label: string; used?: number }> }) => p.metrics.map(m => `${m.label} ${m.used}`);

  it.skipIf(process.platform === "darwin")("M-4932 rejects a usage sign-in after switching to subscription despite a current file", async () => {
    const r = rig();
    login(r.usageDir);
    stubApi(api(45));
    // Isolate source selection from the independent file-identity check.
    const row: ProviderUsage = { id: "claude:work", name: "Claude", profile: "work",
      ...await fetchClaudeUsage(undefined, { profile: "work" }), [loginCurrent]: () => true };
    expect(row.via).toBe("usage-signin");
    expect(sameUsageStore(row, NOW)).toBe(true);
    r.vault.write("work", r.record.revision, "subscription", actor);
    expect(sameUsageStore(row, NOW)).toBe(false);
  });

  it.skipIf(process.platform === "darwin")("M-4932 requires the current grant version even on a fresh named sign-in row", async () => {
    const r = rig();
    login(r.usageDir);
    stubApi(api(45));
    const row: ProviderUsage = { id: "claude:work", name: "Claude", profile: "work",
      ...await fetchClaudeUsage(undefined, { profile: "work" }) };
    expect(row.via).toBe("usage-signin");
    expect(row.stale).toBeFalsy();
    expect(sameUsageStore(row, NOW)).toBe(true);
    const replacement = scratch();
    login(replacement, { access: "replacement" });
    renameSync(join(replacement, ".credentials.json"), join(r.usageDir, ".credentials.json"));
    expect(sameUsageStore(row, NOW)).toBe(false);
  });

  describe.skipIf(process.platform === "darwin")("Default usage grant (#5642)", () => {
    function setup() {
      const r = rig(44, null);
      const target = defaultUsageTarget(r.home)!;
      const dir = structuredSignInUsageEnvironment(r.home, "claude-code", target).CLAUDE_CONFIG_DIR!;
      login(dir);
      return { ...r, target, dir };
    }

    it("retries a pre-expiry no-op on the first expired Default read and restores subscription meters (#5675)", async () => {
      vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
      const { home, target, dir } = setup();
      login(dir, { expiresAt: NOW + 30_000 });
      const run = vi.fn(async (folder: string) => {
        if (Date.now() > NOW) login(folder, { expiresAt: Date.now() + 8 * H });
        return { code: 0, loggedIn: true };
      });
      await keepUsageSigninsAlive(home, run);
      expect(usageSigninView(home, target).lastOutcome).toBe("transient");
      vi.setSystemTime(NOW + 30_001);
      setUsageSigninStatusRunnerForTests(run);
      const get = stubApi(api(44));
      const row = await fetchClaudeUsage();
      expect(run.mock.calls).toEqual([[dir], [dir]]);
      expect(get).toHaveBeenCalledOnce();
      expect(row.via).toBe("usage-signin");
      expect(meters(row)).toContain("Fable (weekly) 7");
      expect(usageSigninView(home, target)).toMatchObject({ connected: true, lastOutcome: "refreshed" });
    });

    it("starts expired Default retries at two minutes and never renews an ended grant (#5675)", async () => {
      vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
      const { home, dir } = setup();
      login(dir, { expiresAt: NOW + 180_000 });
      const run = vi.fn(async () => ({ code: 0, loggedIn: true }));
      for (const seconds of [0, 120, 180, 181, 299]) {
        vi.setSystemTime(NOW + seconds * 1000);
        await keepUsageSigninsAlive(home, run);
      }
      expect(run).toHaveBeenCalledTimes(3);
      vi.setSystemTime(NOW + 300_000);
      await keepUsageSigninsAlive(home, run);
      expect(run).toHaveBeenCalledTimes(4);
      login(dir, { expiresAt: NOW, endsAt: NOW });
      vi.setSystemTime(NOW + 2 * H);
      await keepUsageSigninsAlive(home, run);
      expect(run).toHaveBeenCalledTimes(4);
    });

    it("rejects a linked grant before reading usage", async () => {
      const { home, target, dir } = setup();
      linkSync(join(dir, ".credentials.json"), join(home, "alias"));
      expect(claudeUsageSigninDir(home, target)).toBeNull();
      const f = stubApi(api(44));
      expect((await fetchClaudeUsage()).via).toBeUndefined();
      expect(f).not.toHaveBeenCalled();
    });

    it("drops an in-flight response when the launch revision changes", async () => {
      const { vault } = setup();
      const f = stubApi(api(44));
      const respond = f.getMockImplementation()!;
      f.mockImplementationOnce(async (url, init) => {
        vault.write(null, 1, { kind: "setup-token", value: value + "next" }, actor);
        return respond(url, init);
      });
      expect((await fetchClaudeUsage()).via).toBeUndefined();
      expect(f).toHaveBeenCalledOnce();
    });

    it("isolates the login and checks the grant even on a fresh cache hit after replacement", async () => {
      const { home, vault, target, dir, record } = setup();
      expect(dir).not.toBe(claudeUsageSigninDir(home, "default"));
      expect(dir).not.toBe(process.env.CLAUDE_CONFIG_DIR);
      if (process.platform !== "win32") expect(lstatSync(dir).mode & 0o777).toBe(0o700);
      expect(() => structuredSignInProfileEnvironment(home, "claude-code", target)).toThrow();
      const f = stubApi(api(44));
      const row: ProviderUsage = { id: "claude", name: "Claude", ...await fetchClaudeUsage() };
      expect(row.via).toBe("usage-signin");
      expect(lastSeat(target)).toBe("same");
      expect(accountUsage("claude-code", row as never, NOW, true)?.groups.some(g => g.pool?.label.includes("Fable"))).toBe(true);
      expect(redactManagedClaudeUsage(row)).toBe(row);
      expect(redactManagedClaudeUsage(JSON.parse(JSON.stringify(row))).via).toBeUndefined();
      expect(f).toHaveBeenCalledTimes(1);
      expect(vault.metadata(null)).toEqual(record);
      vault.write(null, 1, { kind: "setup-token", value: value + "next" }, actor);
      expect(defaultUsageTarget(home)).not.toBe(target);
      expect(claudeUsageSigninDir(home, target)).toBeNull();
      expect(() => structuredSignInUsageEnvironment(home, "claude-code", target)).toThrow();
      expect(redactManagedClaudeUsage(row).metrics).toEqual([]);
      expect((await fetchClaudeUsage()).via).toBeUndefined();
      expect(f).toHaveBeenCalledTimes(1);
      vault.write(null, 2, null, actor);
      expect(defaultUsageTarget(home)).toBeNull();
      expect(() => managedClaudeBinding(home, null)).toThrow();
    });

    it("falls back to the agent numbers for another seat and stops reading an ended login", async () => {
      const { home, target, dir } = setup();
      const f = stubApi(api(80, weekReset + D));
      expect(meters(await fetchClaudeUsage())).toEqual(["Session 12", "Weekly 44"]);
      expect(usageSigninView(home, target).seat).toBe("different");
      login(dir, { endsAt: NOW - H });
      expect(usageSigninView(home, target).ended).toBe(true);
      expect((await fetchClaudeUsage()).via).toBeUndefined();
      expect(f).toHaveBeenCalledTimes(1);
    });

    // M-5059 (the user, 12-22): a press renews the Default grant exactly as a named profile's, through the one fixed fallback.
    it("a press renews an expired Default grant through the fallback; disconnect keeps the verified launch binding", async () => {
      const { home, target, dir, vault, record } = setup();
      vault.observeRequest(null, record.id, record.revision, "setup-token", { at: Date.now(), outcome: "success" });
      const before = vault.metadata(null);
      const binding = managedClaudeBinding(home, null);
      expect(binding?.kind).toBe("setup-token");
      login(dir, { expiresAt: NOW - H });
      expect(usageSigninView(home, target)).toMatchObject({ canRenew: true, renewalPending: true });
      expect(usagePanelAction(home, target, vault.metadata(null))).toBe("renew");
      const { renewUsageSigninNow } = await import("../src/usage/claude-usage-signin.js");
      const run = vi.fn(async () => ({ code: 0, loggedIn: true }));   // auth status answers but does not renew
      const fallback = vi.fn(async (folder: string) => { login(folder, { expiresAt: Date.now() + 8 * H }); return { code: 0 }; });
      expect(await renewUsageSigninNow(home, target, run, { current: () => true, fallback })).toBe("refreshed");
      expect(run.mock.calls).toEqual([[dir]]);
      expect(fallback.mock.calls).toEqual([[dir]]);
      expect(usageSigninView(home, target)).toMatchObject({ connected: true, lastOutcome: "refreshed" });
      expect(usageSigninView(home, target).canRenew).toBeUndefined();
      expect(vault.metadata(null)).toEqual(before);
      const logout = vi.fn(async () => {});
      expect(await disconnectUsageSignin(home, target, logout)).toBe(true);
      expect(logout).toHaveBeenCalledWith(dir);
      expect(vault.metadata(null)).toEqual(before);
      expect(managedClaudeBinding(home, null)).toEqual(binding);
    });

    // M-5059 (Prism r1): the grant's stored end passes while the awaited status check runs.
    it("a Default grant that ends during the status check refuses: needs_sign_in and no fallback (M-5059)", async () => {
      vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
      const { home, target, dir } = setup();
      login(dir, { expiresAt: NOW - H, endsAt: NOW + 60_000 });
      expect(usageSigninView(home, target).canRenew).toBe(true);
      const { renewUsageSigninNow } = await import("../src/usage/claude-usage-signin.js");
      const run = vi.fn(async () => { vi.setSystemTime(NOW + 60_001); return { code: 0, loggedIn: true }; });   // expiry unchanged
      const fallback = vi.fn(async (folder: string) => { login(folder, { expiresAt: Date.now() + 8 * H, endsAt: NOW + 60_000 }); return { code: 0 }; });
      expect(await renewUsageSigninNow(home, target, run, { current: () => true, fallback })).toBe("needs_sign_in");
      expect(run).toHaveBeenCalledOnce();
      expect(fallback).not.toHaveBeenCalled();
      expect(usageSigninView(home, target)).toMatchObject({ ended: true, lastOutcome: "needs_sign_in" });
    });

    it("a Default grant that ends during the fallback is not reported renewed (M-5059)", async () => {
      vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
      const { home, target, dir } = setup();
      login(dir, { expiresAt: NOW - H, endsAt: NOW + 60_000 });
      const { renewUsageSigninNow } = await import("../src/usage/claude-usage-signin.js");
      const run = vi.fn(async () => ({ code: 0, loggedIn: true }));
      const fallback = vi.fn(async (folder: string) => {
        login(folder, { expiresAt: Date.now() + 8 * H, endsAt: NOW + 60_000 });
        vi.setSystemTime(NOW + 60_001);
        return { code: 0 };
      });
      expect(await renewUsageSigninNow(home, target, run, { current: () => true, fallback })).toBe("needs_sign_in");
      expect(fallback).toHaveBeenCalledOnce();
    });

    it("an ended Default grant or an obsolete revision still refuses a press: no status run, no fallback (M-5059)", async () => {
      const { home, target, dir, vault } = setup();
      const { renewUsageSigninNow } = await import("../src/usage/claude-usage-signin.js");
      const run = vi.fn(async () => ({ code: 0, loggedIn: true })), fallback = vi.fn(async () => ({ code: 0 }));
      login(dir, { expiresAt: NOW - H, endsAt: NOW - 1 });
      expect(usageSigninView(home, target)).toMatchObject({ ended: true });
      expect(usageSigninView(home, target).canRenew).toBeUndefined();
      expect(usagePanelAction(home, target, vault.metadata(null))).toBe("ended");
      expect(await renewUsageSigninNow(home, target, run, { current: () => true, fallback })).toBe("needs_sign_in");
      login(dir, { expiresAt: NOW - H });
      vault.write(null, 1, { kind: "setup-token", value: value + "next" }, actor);   // a new Default revision
      expect(defaultUsageTarget(home)).not.toBe(target);
      expect(usagePanelAction(home, target, vault.metadata(null))).toBe("read");
      expect(await renewUsageSigninNow(home, target, run, { current: () => true, fallback })).toBe("needs_sign_in");
      expect(run).not.toHaveBeenCalled();
      expect(fallback).not.toHaveBeenCalled();
    });
  });

  it.skipIf(process.platform === "darwin")("get_usage keeps plan and Fable on the first read after eight hours, without changing the setup-token", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const r = rig();
    login(r.usageDir, { expiresAt: NOW + 8 * H });
    const f = stubApi(api(44));
    const run = vi.fn(async (dir: string) => {
      await Promise.resolve();
      login(dir, { access: "synthetic-renewed", expiresAt: Date.now() + 8 * H });
      return { code: 0 };
    });
    setUsageSigninStatusRunnerForTests(run);
    setUsageFetcherForTests(async () => ({
      fetchedAt: new Date().toISOString(),
      providers: [{ id: "claude:work", name: "Claude", profile: "work", ...await fetchClaudeUsage(undefined, { profile: "work" }) }],
    }));
    const read = async () => agentUsage(await getUsageSnapshot()).providers[0];
    const expected = { plan: "Team Premium (6.25x)", windows: expect.arrayContaining([expect.stringContaining("Fable (weekly) 7%")]) };
    expect(await read()).toMatchObject(expected);
    expect(run).not.toHaveBeenCalled();
    vi.setSystemTime(NOW + 8 * H + 1000);
    expect(await read()).toMatchObject(expected);
    expect(run.mock.calls).toEqual([[r.usageDir]]);
    expect(f.mock.calls.map(c => c[1].headers.Authorization)).toEqual(["Bearer synthetic-access", "Bearer synthetic-renewed"]);
    expect(r.vault.credential("work", r.record.id, r.record.revision).value.toString()).toBe(value);
  });

  it.skipIf(process.platform === "darwin")("the usage GET with the usage sign-in's token: Session, Weekly and Fable (weekly); the row survives the managed redaction", async () => {
    const r = rig(44); login(r.usageDir);
    const f = stubApi(api(45));
    const out = await fetchClaudeUsage(undefined, { profile: "work" });
    expect(meters(out)).toEqual(["Session 12", "Weekly 45", "Fable (weekly) 7"]);
    expect(out.via).toBe("usage-signin");
    expect(f).toHaveBeenCalledTimes(1);
    expect(f.mock.calls[0]![0]).toBe("https://api.anthropic.com/api/oauth/usage");
    expect(f.mock.calls[0]![1].headers.Authorization).toBe("Bearer synthetic-access");
    const row = { id: "claude:work", name: "Claude", profile: "work", ...out } as ProviderUsage;
    expect(meters(redactManagedClaudeUsage(row, NOW))).toEqual(["Session 12", "Weekly 45", "Fable (weekly) 7"]);
  });
  it.skipIf(process.platform === "darwin")("a different account (weekly resets an hour apart): the agents' own numbers, and the card says so", async () => {
    const r = rig(44); login(r.usageDir); stubApi(api(54, weekReset + H));
    const out = await fetchClaudeUsage(undefined, { profile: "work" });
    expect(meters(out)).toEqual(["Session 12", "Weekly 44"]);
    expect(out.via).toBeUndefined();
    expect(usageSigninView(r.home, "work").seat).toBe("different");
    // A row read before the verdict never leaks past the redaction either.
    const stale = { id: "claude:work", name: "Claude", profile: "work", status: "ok", via: "usage-signin", metrics: [{ label: "Weekly", used: 54, type: "percent" }] } as unknown as ProviderUsage;
    expect(meters(redactManagedClaudeUsage(stale, NOW))).toEqual(["Session 12", "Weekly 44"]);
  });
  it.skipIf(process.platform === "darwin")("replaces a previous mismatch on the next fresh matching pair without signing in again", async () => {
    const r = rig(88);
    login(r.usageDir);
    stubApi(api(92, weekReset + H));
    const read = () => fetchClaudeUsage(undefined, { profile: "work", statusChecked: true });
    expect(meters(await read())).toEqual(["Session 12", "Weekly 88"]);
    expect(lastSeat("work")).toBe("different");
    const next = stubApi(api(92));
    const recovered = await read();
    expect(next).toHaveBeenCalledOnce();
    expect(lastSeat("work")).toBe("same");
    expect(usageSigninView(r.home, "work").seat).toBeUndefined();
    expect(recovered.via).toBe("usage-signin");
    expect(meters(recovered)).toEqual(["Session 12", "Weekly 92", "Fable (weekly) 7"]);
  });
  it.skipIf(process.platform === "darwin")("refused (401): one renewal in the usage dir, no second GET, the agents' numbers", async () => {
    const r = rig(44); login(r.usageDir);
    const f = stubApi({}, 401);
    const run = vi.fn(async (d: string) => { login(d, { blank: true }); return { code: 0 }; });
    setUsageSigninStatusRunnerForTests(run);
    const out = await fetchClaudeUsage(undefined, { profile: "work" });
    expect(meters(out)).toEqual(["Session 12", "Weekly 44"]);
    expect(f).toHaveBeenCalledTimes(1);
    expect(run.mock.calls.map(c => c[0])).toEqual([r.usageDir]);
    await vi.waitFor(() => expect(usageSigninView(r.home, "work")).toMatchObject({ connected: false, ended: true }));
  });

  it.skipIf(process.platform === "darwin")("projects a new bound agent reading over saved sign-in meters on a cache hit", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const r = rig(44);
    const file = join(r.home, "instances", "agent1", "statusline.json");
    const statusline = readFileSync(file);
    rmSync(file);
    mkdirSync(join(r.home, "credential-profiles", "claude-code", "work"), { recursive: true });
    login(r.usageDir, { expiresAt: NOW + H });
    const service = stubApi(api(100));
    setUsageSigninStatusRunnerForTests(async () => ({ code: 1 }));
    setUsageFetcherForTests(() => fetchAllUsage(undefined, "claude:work"));
    const first = (await getUsageSnapshot(true)).providers[0]!;
    expect(meters(first)).toContain("Fable (weekly) 7");
    vi.setSystemTime(NOW + H);
    const saved = (await getUsageSnapshot(true)).providers[0]!;
    expect(saved.stale).toBe(true);
    expect(meters(saved)).toContain("Weekly 100");
    writeFileSync(file, statusline);
    utimesSync(file, new Date(), new Date());
    const row = (await getUsageSnapshot()).providers[0]!;
    expect(row.read?.source).toBe("statusline");
    expect(meters(row)).toEqual(["Session 12", "Weekly 44"]);
    expect(row.plan ?? null).toBeNull();
    expect(row.stale).toBeFalsy();
    expect(row.via).toBeUndefined();
    expect(service).toHaveBeenCalledOnce();
  });

  it.skipIf(process.platform === "darwin")("keeps a host-only account's last service reading while renewal is pending, only for the same grant", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const r = rig();
    rmSync(join(r.home, "instances"), { recursive: true });
    login(r.usageDir, { expiresAt: NOW + H, endsAt: NOW + 2 * H });
    const service = stubApi(api(100));
    setUsageSigninStatusRunnerForTests(async () => ({ code: 1 }));
    mkdirSync(join(r.home, "credential-profiles", "claude-code", "work"), { recursive: true });
    const id = "claude:work";
    setUsageFetcherForTests(() => fetchAllUsage(undefined, id));
    const first = (await getUsageSnapshot(true)).providers[0]!;
    expect(first.via).toBe("usage-signin");
    vi.setSystemTime(NOW + H);
    expect(usagePanelAction(r.home, "work", r.record)).toBe("renew");
    const press = await refreshUsageAccount(id, () => [], () => true, async () => "skip-status", true);
    expect(press?.row).toMatchObject({ stale: true, read: { source: "signin", result: "saved", serviceAt: first.read!.serviceAt } });
    expect(meters(press!.row)).toEqual(meters(first));
    for (const force of [true, false]) {
      const row = (await getUsageSnapshot(force)).providers[0]!;
      expect(row).toMatchObject({ noAgents: true, stale: true, via: "usage-signin", plan: first.plan,
        cachedAt: new Date(NOW).toISOString() });
      expect(meters(row)).toEqual(meters(first));
      expect(row.hintI18n?.key).not.toBe("usage.hint.claude_token_waiting");
    }
    expect(service).toHaveBeenCalledOnce();
    rememberSeat("work", "different");
    expect((await getUsageSnapshot()).providers[0]!.metrics).toEqual([]);
    rememberSeat("work", "unknown");
    vi.setSystemTime(NOW + 2 * H);
    expect((await getUsageSnapshot(true)).providers[0]!.metrics).toEqual([]);
    vi.setSystemTime(NOW + H);
    login(r.usageDir, { access: "replacement", expiresAt: NOW });
    expect((await getUsageSnapshot(true)).providers[0]!.metrics).toEqual([]);
    rmSync(join(r.usageDir, ".credentials.json"));
    expect(usagePanelAction(r.home, "work", r.record)).toBe("missing");
    expect((await getUsageSnapshot(true)).providers[0]!.metrics).toEqual([]);
  });

  it("an expired usage sign-in stays eligible for an explicit renewal even with local meters", async () => {
    const r = rig();
    login(r.usageDir, { expiresAt: NOW - 1 });
    const id = "claude:work";
    setUsageFetcherForTests(async () => ({ fetchedAt: new Date().toISOString(), providers: [
      { id, name: "Claude", profile: "work", status: "ok", metrics: [] },
    ] }));
    const row = (await getUsageSnapshot()).providers[0]!;
    expect(meters(row)).toEqual(["Session 12", "Weekly 44"]);
    expect(row.recordOnly).toBeUndefined();
    let current = true;
    const beforeRead = vi.fn(async () => {
      current = false; // Stop before any external read.
      return false;
    });
    expect(await refreshUsageAccount(id, () => [id], () => current, beforeRead)).toBeNull();
    expect(beforeRead).toHaveBeenCalledOnce();
  });

  it.each(["empty", "statusline"])("keeps the admin renewal flag after final GET redaction (%s)", async mode => {
    const r = rig();
    if (mode === "empty") rmSync(join(r.home, "instances", "agent1", "statusline.json"));
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    setUsageFetcherForTests(async () => ({ fetchedAt: new Date().toISOString(), providers: [
      { id: "claude:work", name: "Claude", profile: "work", status: "ok", metrics: [], plan: "old private plan" },
    ] }));
    const get = (admin: boolean) => new Promise<ProviderUsage & { canRenewUsageSignin?: boolean }>((resolve, reject) => {
      const res = { writeHead: vi.fn(), end: (body: string) => resolve(JSON.parse(body).providers[0]) };
      handleUsageRequest({ method: "GET" } as import("node:http").IncomingMessage,
        res as unknown as import("node:http").ServerResponse, new URL("http://localhost/api/ai-usage?keys=1"), {
          fleetConfig: null, logger: { debug: reject } as unknown as import("pino").Logger,
          accountUsageForPanel: (_req, _url, rows) => admin ? rows.map(row => ({ ...row, canRenewUsageSignin: true })) : rows,
        });
    });
    const row = await get(true);
    expect(row.plan ?? null).toBeNull();
    expect(row.hintI18n?.key).toBe(mode === "empty" ? "usage.hint.claude_token_waiting" : "usage.hint.statusline_token_minutes");
    expect(row.canRenewUsageSignin).toBe(true);
    expect(await get(false)).not.toHaveProperty("canRenewUsageSignin");
    expect((await getUsageSnapshot()).providers[0]).not.toHaveProperty("canRenewUsageSignin");
  });

  it.skipIf(process.platform === "darwin").each(["symlink", "hardlink"])("never reuses stale meters from a %s", async kind => {
    const r = rig();
    rmSync(join(r.home, "instances", "agent1", "statusline.json"));
    login(r.usageDir);
    const file = join(r.usageDir, ".credentials.json");
    if (kind === "symlink") {
      const target = scratch();
      login(target);
      rmSync(file);
      symlinkSync(join(target, ".credentials.json"), file);
    } else linkSync(file, join(r.usageDir, "alias"));
    setUsageFetcherForTests(async () => ({ fetchedAt: new Date().toISOString(), providers: [
      { id: "claude:work", name: "Claude", profile: "work", ...await fetchClaudeUsage(undefined, { profile: "work" }) },
    ] }));
    stubApi(api(44));
    expect((await getUsageSnapshot()).providers[0]?.via).toBe("usage-signin");
    const failed = stubApi({}, 503);
    const row = (await getUsageSnapshot(true)).providers[0]!;
    expect(failed).toHaveBeenCalledOnce();
    expect(row.stale).toBeFalsy();
    expect(row.metrics).toEqual([]);
  });

  it.skipIf(process.platform === "darwin").each([429, 503, 0])("keeps the same login's meters marked stale during a failed read (%i) without a statusline", async status => {
    const r = rig();
    rmSync(join(r.home, "instances", "agent1", "statusline.json"));
    login(r.usageDir);
    vi.useFakeTimers({ now: Date.now() + 1000, toFake: ["Date"] });
    setUsageFetcherForTests(async () => ({ fetchedAt: new Date().toISOString(), providers: [
      { id: "claude:work", name: "Claude", profile: "work", ...await fetchClaudeUsage(undefined, { profile: "work" }) },
    ] }));
    stubApi(api(44));
    const first = (await getUsageSnapshot()).providers[0]!;
    expect(first.via).toBe("usage-signin");
    const rejected = stubApi({}, status);
    if (!status) rejected.mockRejectedValue(new Error("offline"));
    const cached = (await getUsageSnapshot(true)).providers[0]!;
    expect(cached).toMatchObject({ stale: true, staleCause: "transient", via: "usage-signin", plan: first.plan });
    expect(meters(cached)).toContain("Fable (weekly) 7");
    expect(rejected).toHaveBeenCalledOnce();
    rememberSeat("work", "different");
    expect((await getUsageSnapshot()).providers[0]?.metrics).toEqual([]);
    rememberSeat("work", "unknown");
    rmSync(join(r.usageDir, ".credentials.json"));
    expect((await getUsageSnapshot()).providers[0]?.metrics).toEqual([]);
    login(r.usageDir, { access: "other-login" });
    expect((await getUsageSnapshot()).providers[0]?.metrics).toEqual([]);
    const observed: number[] = [];
    const stop = onUsageSnapshot(snapshot => observed.push(snapshot.providers[0]!.metrics.length));
    try {
      vi.setSystemTime(Date.now() + 301_000);
      await getUsageSnapshot(true);
      expect(observed).toEqual([0]);
    } finally { stop(); }
  });

  it.skipIf(process.platform === "darwin")("keeps the vendor cooldown even when a 429 falls back to statusline meters", async () => {
    const r = rig(44); login(r.usageDir);
    stubApi({}, 429);
    const row = await fetchClaudeUsage(undefined, { profile: "work", statusChecked: true });
    expect(meters(row)).toContain("Weekly 44");
    expect(row.retryAfterSec).toBe(60);
  });
  it.skipIf(process.platform === "darwin")("a manual renewal is not repeated by the subsequent usage read", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const r = rig(); login(r.usageDir, { expiresAt: NOW - 1 });
    const f = stubApi(api(44));
    const run = vi.fn(async (_dir: string) => ({ code: 0, loggedIn: true }));
    setUsageSigninStatusRunnerForTests(run);
    await fetchClaudeUsage(undefined, { profile: "work", statusChecked: true });
    expect(run).not.toHaveBeenCalled();
    expect(f).not.toHaveBeenCalled();
    expect(usageSigninView(r.home, "work").canRenew).toBe(true);
  });
  it.skipIf(process.platform === "darwin")("a slow keeper cannot hold the usage read past its budget or send the expired token", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date", "setTimeout", "clearTimeout"] });
    const r = rig(44); login(r.usageDir, { expiresAt: NOW - 1000 });
    const f = stubApi(api(44));
    let finish!: () => void;
    const run = vi.fn((d: string) => new Promise<{ code: number }>(done => { finish = () => { login(d, { expiresAt: Date.now() + 8 * H }); done({ code: 0 }); }; }));
    setUsageSigninStatusRunnerForTests(run);
    const keeper = keepUsageSigninsAlive(r.home, run);
    const pending = Promise.all([fetchClaudeUsage(undefined, { profile: "work" }), fetchClaudeUsage(undefined, { profile: "work" })]);
    await vi.advanceTimersByTimeAsync(4_000);
    for (const row of await pending) expect(meters(row)).toEqual(["Session 12", "Weekly 44"]);
    expect(f).not.toHaveBeenCalled();
    expect(run.mock.calls).toEqual([[r.usageDir]]);
    finish();
    await keeper;
    expect(usageSigninView(r.home, "work").lastOutcome).toBe("refreshed");
    expect(meters(await fetchClaudeUsage(undefined, { profile: "work" }))).toContain("Fable (weekly) 7");
    expect(run).toHaveBeenCalledOnce();
  });
  it.skipIf(process.platform === "darwin")("loggedIn and exit 0 without rotation leave renewal pending until a short retry succeeds", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const r = rig(); login(r.usageDir, { expiresAt: NOW - 1 });
    const f = stubApi(api(44));
    let rotate = false;
    const run = vi.fn(async (dir: string) => {
      if (rotate) login(dir, { access: "synthetic-retry", expiresAt: Date.now() + 8 * H });
      return { code: 0, loggedIn: true };
    });
    setUsageSigninStatusRunnerForTests(run);
    const read = () => fetchClaudeUsage(undefined, { profile: "work" });
    expect(meters(await read())).toEqual(["Session 12", "Weekly 44"]);
    expect(usageSigninView(r.home, "work")).toMatchObject({ connected: false, renewalPending: true, lastOutcome: "transient" });
    expect(usageSigninView(r.home, "work").ended).toBeUndefined();
    rotate = true;
    vi.setSystemTime(NOW + 30_000);
    await keepUsageSigninsAlive(r.home, run);
    await read();
    expect(f).not.toHaveBeenCalled();
    expect(run).toHaveBeenCalledOnce();
    vi.setSystemTime(NOW + 120_000);
    await keepUsageSigninsAlive(r.home, run);
    expect(run.mock.calls).toEqual([[r.usageDir], [r.usageDir]]);
    expect(usageSigninView(r.home, "work")).toMatchObject({ connected: true, lastOutcome: "refreshed" });
    expect(usageSigninView(r.home, "work").renewalPending).toBeUndefined();
    expect(meters(await read())).toContain("Fable (weekly) 7");
    expect(f.mock.calls[0]![1].headers.Authorization).toBe("Bearer synthetic-retry");
  });
  it.skipIf(process.platform === "darwin")("an unsuccessful renewal may use a still-valid token, never one at expiry", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const r = rig(); login(r.usageDir, { expiresAt: NOW + 120_000 });
    const f = stubApi(api(44));
    const run = vi.fn(async () => ({ code: 0 }));
    setUsageSigninStatusRunnerForTests(run);
    expect(meters(await fetchClaudeUsage(undefined, { profile: "work" }))).toContain("Fable (weekly) 7");
    vi.setSystemTime(NOW + 120_000);
    expect(meters(await fetchClaudeUsage(undefined, { profile: "work" }))).toEqual(["Session 12", "Weekly 44"]);
    expect(f).toHaveBeenCalledOnce();
    expect(run).toHaveBeenCalledTimes(2);
  });
  it.skipIf(process.platform === "darwin")("M-4310: a refused token (401) starts a renewal but the read never waits for it", async () => {
    const r = rig(44); login(r.usageDir);
    const f = stubApi({}, 401);
    const run = vi.fn((_dir: string) => new Promise<{ code: number }>(() => {}));
    setUsageSigninStatusRunnerForTests(run);
    const started = performance.now();
    expect(meters(await fetchClaudeUsage(undefined, { profile: "work" }))).toEqual(["Session 12", "Weekly 44"]);
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(f).toHaveBeenCalledTimes(1); expect(run.mock.calls.map(c => c[0])).toEqual([r.usageDir]);
  });
  it.skipIf(process.platform === "darwin")("M-4310: a renewal that throws never fails the read or leaves an unhandled rejection", async () => {
    const r = rig(44); login(r.usageDir, { expiresAt: NOW - 1000 });
    stubApi(api(44));
    const unhandled = vi.fn(); process.on("unhandledRejection", unhandled);
    try {
      setUsageSigninStatusRunnerForTests(async () => { throw Error("runner down"); });
      expect(meters(await fetchClaudeUsage(undefined, { profile: "work" }))).toEqual(["Session 12", "Weekly 44"]);
      await new Promise(resolve => setTimeout(resolve, 50));
      expect(unhandled).not.toHaveBeenCalled();
    } finally { process.off("unhandledRejection", unhandled); }
  });
  it("no usage sign-in: exactly today's row (the agents' statusline), no API call", async () => {
    rig(44);
    const f = vi.fn(() => { throw Error("no provider calls allowed"); }); vi.stubGlobal("fetch", f);
    expect(meters(await fetchClaudeUsage(undefined, { profile: "work" }))).toEqual(["Session 12", "Weekly 44"]);
    expect(f).not.toHaveBeenCalled();
  });
});

describe("who is offered a usage sign-in (Fable on #5030)", () => {
  it("only a profile whose saved credential is a setup-token: never a subscription, an API key, no credential or no profile", async () => {
    const { FleetManager } = await import("../src/fleet-manager.js");
    const home = scratch(), vault = new ClaudeCredentialVault(home); vaults.push(vault);
    const actor = { adapterId: "host", userId: "operator" }, value = "synthetic-" + "x".repeat(48);
    vault.write("token", 0, { kind: "setup-token", value }, actor);
    vault.write("key", 0, { kind: "api-key", value: "sk-ant-api03-" + "x".repeat(40) }, actor);
    vault.write("sub", 0, "subscription", actor);
    const offered = (p: string | null) => (FleetManager.prototype as any).usageSigninOffered.call({ dataDir: home }, p);
    const darwin = process.platform === "darwin";
    expect([offered("token"), offered("key"), offered("sub"), offered("none"), offered(null)]).toEqual([!darwin, false, false, false, false]);
  });
});

describe("pinned: automatic usage checks never prompt a model", () => {
  const src = (p: string) => readFileSync(join(__dirname, "..", "src", p), "utf8");
  const all = (dir = join(__dirname, "..", "src"), out: string[] = []): string[] => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) all(p, out); else if (/\.(ts|js)$/.test(e.name)) out.push(p);
    }
    return out;
  };
  it("only these modules name the usage sign-in's dir helpers; its folder name is in one file", () => {
    const users = all().filter(p => /claudeUsageSigninDir|ensureClaudeUsageSigninDir|claudeUsageSigninEnv|claudeUsageSigninRoot/.test(readFileSync(p, "utf8")))
      .map(p => p.slice(p.indexOf("src/"))).sort();
    // M-4464: the code-paste sign-in runs `claude auth login` in the dir (structured-signin-transport.ts, as login-controller's window did) and FleetManager's
    // probe of it is `claude auth status` there (checkClaudeSubscription): the same two commands, through the same helpers.
    expect(users).toEqual(["src/fleet-manager.ts", "src/login-controller.ts", "src/structured-signin-transport.ts", "src/usage/claude-usage-signin.ts", "src/usage/providers.ts"]);
    const named = all().filter(p => readFileSync(p, "utf8").includes("claude-code-usage")).map(p => p.slice(p.indexOf("src/")));
    expect(named).toEqual(["src/usage/claude-usage-signin.ts"]);
    expect(src("claude-credential-launch.ts")).not.toContain("claude-usage-signin");
  });
  it("only manual renewal can use the fixed fallback", () => {
    expect(USAGE_SIGNIN_ARGS).toEqual({ status: ["auth", "status", "--json"], logout: ["auth", "logout"] });
    const ka = src("signin-keepalive.ts");
    const logout = ka.slice(ka.indexOf("async claudeLogout("), ka.indexOf("async claudeFallback("));
    expect(logout).toContain("[...USAGE_SIGNIN_ARGS.logout]");
    expect(logout).not.toMatch(/"-p"|--model/);
    const fm = src("fleet-manager.ts");
    // The one fallback call site must be inside the manual renewal method.
    const usageRunners = [...fm.matchAll(/keepAliveRunners\.(\w+)/g)].map(m => m[1]).sort();
    expect(usageRunners).toEqual(["claudeFallback", "claudeLogout", "claudeStatus"]);
    expect(fm.slice(fm.indexOf("async renewUsageSignin("), fm.indexOf("async disconnectUsageSignin("))).toContain("keepAliveRunners.claudeFallback(dir, dir,");
    const providers = src("usage/providers.ts");
    const reader = providers.slice(providers.indexOf("async function usageSigninUsage("), providers.indexOf("export async function fetchClaudeUsage("));
    expect(reader).toContain("claudeApiUsage(");
    expect(reader).not.toMatch(/execFile|spawn|claudeFallback/);
    const status = providers.slice(providers.indexOf("const readUsageSigninStatus"), providers.indexOf("function usageSigninReadable"));
    expect(status).toContain("let usageSigninStatus: UsageSigninStatusRunner = readUsageSigninStatus;");
    expect([...status.matchAll(/realRunners\.(\w+)/g)].map(m => m[1])).toEqual(["claudeStatus"]);
    // Inside a usage read it is bounded like any single fetch (#720), never the keep-alive's longer wait.
    expect(status).toContain("AbortSignal.timeout(LONGEST_SINGLE_FETCH_MS)");
    const login = src("login-controller.ts");
    expect([...login.matchAll(/claudeUsageSigninEnv\(/g)]).toHaveLength(1);
  });
});
