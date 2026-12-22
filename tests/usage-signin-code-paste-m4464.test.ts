import { ClaudeCredentialVault } from "../src/claude-credential-vault.js";
import { defaultUsageTarget } from "../src/usage/default-usage-target.js";
/**
 * M-4464: a setup-token profile's usage-only Claude sign-in (M-4298) uses the same controls as adding an account — open Claude's page, paste the code back —
 * not the web-terminal window (a one-time access code, a temporary public link). It still signs in only the usage folder; the profile's own folder (and the
 * setup-token its agents use) is not touched.
 *  - the transport: a usage launch carries the usage folder's variable, never the profile's;
 *  - `ProfileSignIns`: the usage sign-in is its own target (its own probe, run and answer), Claude Code only, and only where it is offered;
 *  - the route: `?backend=claude-code&profile=<name>&usage=1`, exactly;
 *  - the dialog: openUsageSignIn opens the code-paste dialog on that endpoint, with no terminal fallback.
 * Fixtures only; every CLI/native effect is a stub.
 */
import { createServer, request, type Server } from "node:http";
import { existsSync, linkSync, readFileSync, renameSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
// Fable: FleetManager's transport factory is recorded (and still real), so a test can rebuild what it made on a stub terminal and read the launch.
vi.mock("../src/structured-signin-transport.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/structured-signin-transport.js")>();
  return { ...real, createStructuredSignInTransport: vi.fn(real.createStructuredSignInTransport) };
});
import { ProfileSignIns, type ProfileSignInDeps } from "../src/profile-signins.js";
import { LoginWindowLock } from "../src/login-window-lock.js";
import { createStructuredSignInTransport, structuredSignInUsageEnvironment } from "../src/structured-signin-transport.js";
import { usageSigninView, claudeUsageSigninDir, keepUsageSigninsAlive, refreshUsageSignin, rememberSeat } from "../src/usage/claude-usage-signin.js";
import { handleWebRequest, type WebApiContext } from "../src/web-api.js";
import { WebSessionStore, csrfTokenFor, tokenEpoch } from "../src/web-session.js";
import type { TerminalBackend } from "../src/web-terminal.js";
import { getUsageSnapshot, handleUsageRequest, setUsageFetcherForTests } from "../src/usage/usage-api.js";
import { type ProviderUsage, setUsageProvidersForTests } from "../src/usage/providers.js";
import { FleetManager } from "../src/fleet-manager.js";
import { t } from "../src/locale.js";
import { realRunners as keepAliveRunners } from "../src/signin-keepalive.js";
import { page, settle, h as hh, type AppPage } from "./helpers/app-harness.js";

const dirs: string[] = [];
const temp = () => { const dir = mkdtempSync(join(tmpdir(), "agend-usage-signin-")); dirs.push(dir); return dir; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks(); });
const profileHome = (dataDir: string, name: string) => resolve(dataDir, "credential-profiles", "claude-code", name);
const addAccount = (dataDir: string, name: string) => { mkdirSync(profileHome(dataDir, name), { recursive: true, mode: 0o700 }); return profileHome(dataDir, name); };
const URL_OK = "https://claude.com/cai/oauth/authorize?state=test";
const PANE = `Browser didn't open? Use the url below to sign in\n${URL_OK}\nPaste code here if prompted >\n`;

describe("the transport: a usage sign-in goes to the usage folder only", () => {
  function nativeRig(dataDir: string, usage: boolean) {
    const native: TerminalBackend = { start: vi.fn(async () => {}), sendInput: vi.fn(async () => {}), resize: vi.fn(async () => {}), capture: vi.fn(async () => "pane"),
      paneStatus: vi.fn(async () => ({ alive: true })), kill: vi.fn(async () => {}) };
    const env = { HOME: temp(), PATH: "/stub/bin", CLAUDE_CONFIG_DIR: "/host/default-claude-home" };
    return { native, transport: createStructuredSignInTransport({ native, env, backend: "claude-code", dataDir, usage }) };
  }
  const launched = (r: ReturnType<typeof nativeRig>) => vi.mocked(r.native.start).mock.calls[0]![0].command;

  it("the environment is the usage folder (made private) and nothing else; the profile's own folder is left exactly as it was", () => {
    const dir = temp(); const own = addAccount(dir, "Han2");
    const usage = claudeUsageSigninDir(dir, "Han2")!;
    expect(structuredSignInUsageEnvironment(dir, "claude-code", "Han2")).toEqual({ CLAUDE_CONFIG_DIR: usage });
    expect(statSync(usage).mode & 0o777).toBe(0o700);
    expect(readdirSync(own), "the profile's folder is not prepared (no links, no seeded settings)").toEqual([]);
  });
  it("refuses a name that is not an account, a bad name and another CLI, and makes no usage folder", () => {
    const dir = temp();
    expect(() => structuredSignInUsageEnvironment(dir, "claude-code", "Han2")).toThrow("signin_profile_unknown");
    expect(() => structuredSignInUsageEnvironment(dir, "claude-code", "../x")).toThrow("signin_profile_invalid");
    addAccount(dir, "Han2");
    expect(() => structuredSignInUsageEnvironment(dir, "antigravity", "Han2")).toThrow("signin_profile_unsupported");
    expect(existsSync(join(dir, "credential-profiles", "claude-code-usage"))).toBe(false);
  });
  it("the launch carries the usage folder's variable once, never the profile's or the host's; a launch without usage still carries the profile's", async () => {
    const dir = temp(); addAccount(dir, "Han2");
    const u = nativeRig(dir, true);
    await u.transport.start({ argv: ["claude", "auth", "login"], profile: "Han2" }, new AbortController().signal);
    expect(launched(u)).toContain(`'CLAUDE_CONFIG_DIR=${claudeUsageSigninDir(dir, "Han2")}'`);
    expect(launched(u).match(/CLAUDE_CONFIG_DIR=/g)).toHaveLength(1);
    expect(launched(u)).not.toContain(`CLAUDE_CONFIG_DIR=${profileHome(dir, "Han2")}'`);
    expect(launched(u)).not.toContain("/host/default-claude-home");
    await u.transport.close();
    const own = nativeRig(dir, false);
    await own.transport.start({ argv: ["claude", "auth", "login"], profile: "Han2" }, new AbortController().signal);
    expect(launched(own)).toContain(`'CLAUDE_CONFIG_DIR=${profileHome(dir, "Han2")}'`);
    await own.transport.close();
  });
  it("Sign in again's logout runs in the usage folder too (one environment for the whole command)", async () => {
    const dir = temp(); addAccount(dir, "Han2");
    const u = nativeRig(dir, true);
    await u.transport.start({ argv: ["claude", "auth", "login"], profile: "Han2", logoutArgv: ["claude", "auth", "logout"] }, new AbortController().signal);
    expect(launched(u)).toMatch(/^exec env -i .*CLAUDE_CONFIG_DIR=[^ ]*claude-code-usage[^ ]* sh -c .*logout.*&&.*login/);
    await u.transport.close();
  });
});

function rig(extra: Partial<ProfileSignInDeps> = {}) {
  vi.useFakeTimers();
  const owner = {};
  const lock = new LoginWindowLock();
  const state = { pane: PANE, auth: "invalid" as "valid" | "invalid" | "unknown", alive: true };
  const transport = { start: vi.fn(async (..._a: unknown[]) => {}), capture: vi.fn(async () => state.pane), status: vi.fn(async () => ({ alive: state.alive })), write: vi.fn(async (..._a: unknown[]) => {}), close: vi.fn(async () => {}) };
  const checkAuth = vi.fn(async (_b: string, _p: string, _u: boolean) => state.auth);
  const known = vi.fn((_b: string, _p: string, _u: boolean) => "exists" as const);
  const add = vi.fn(() => true);
  const transportFor = vi.fn((_target: unknown) => transport);
  const events: any[] = [];
  const c = new ProfileSignIns({ lock, current: who => who === owner, installed: async () => true, known, add, checkAuth, transport: transportFor, changed: e => events.push(e), ...extra });
  return { c, owner, lock, state, transport, checkAuth, known, add, transportFor, events };
}
const USAGE = { backend: "claude-code", profile: "Han2", usage: true as const };
const OWN = { backend: "claude-code", profile: "Han2" };

describe("ProfileSignIns: the usage sign-in is its own target", () => {
  it("probes the usage login, starts a run built for the usage folder, and answers with its target", async () => {
    const h = rig();
    const read = await h.c.refresh(h.owner, USAGE);
    expect(read.target).toEqual(USAGE);
    expect(h.checkAuth).toHaveBeenCalledWith("claude-code", "Han2", true);
    expect(h.known).toHaveBeenCalledWith("claude-code", "Han2", true);
    const started = await h.c.begin(h.owner, USAGE);
    expect(h.transportFor).toHaveBeenCalledWith(USAGE);
    expect(h.transport.start.mock.calls[0]![0]).toEqual({ argv: ["claude", "auth", "login"], profile: "Han2" });
    await vi.advanceTimersByTimeAsync(1500);
    expect(h.c.snapshot(h.owner, USAGE).login).toMatchObject({ phase: "code", url: URL_OK });
    expect(started.target).toEqual(USAGE);
    expect(h.events.every(e => e.usage === true)).toBe(true);
    await h.c.cancel(h.owner, USAGE);
  });
  it("the profile's own sign-in does not see, join or answer the usage run (and the other way round)", async () => {
    const h = rig();
    await h.c.begin(h.owner, USAGE);
    await vi.advanceTimersByTimeAsync(1500);
    expect(h.c.snapshot(h.owner, OWN).login, "the account's own card shows no run").toBeNull();
    const id = h.c.snapshot(h.owner, USAGE).login!.id;
    await expect(h.c.input(h.owner, OWN, id, 0, { kind: "code", value: "x" })).rejects.toThrow("signin_session_expired");
    await expect(h.c.begin(h.owner, OWN), "one sign-in at a time on the host; not a join").rejects.toThrow("signin_busy");
    await h.c.cancel(h.owner, OWN);
    expect(h.c.snapshot(h.owner, USAGE).login!.phase, "cancelling the account's own sign-in leaves the usage run").toBe("code");
    await h.c.cancel(h.owner, USAGE);
  });
  it("Claude Code only, `usage` exactly true, and refused where the usage sign-in is not offered; a configured name is never added by it", async () => {
    const h = rig({ known: () => "configured" });
    for (const bad of [{ backend: "antigravity", profile: "Han2", usage: true }, { backend: "claude-code", profile: "Han2", usage: 1 }, { backend: "claude-code", profile: "Han2", usage: false }])
      expect(() => h.c.snapshot(h.owner, bad as never), JSON.stringify(bad)).toThrow("invalid_signin_target");
    const r = rig({ allowed: (_b, _p, usage) => !usage });
    await expect(r.c.begin(r.owner, USAGE)).rejects.toThrow("signin_profile_unknown");
    expect(r.transport.start).not.toHaveBeenCalled();
    await h.c.begin(h.owner, USAGE).catch(() => {});
    expect(h.add, "Add's path is the profile's own sign-in's, not the usage one's").not.toHaveBeenCalled();
    await h.c.close();
  });
});

describe("Disconnect after a finished usage sign-in (Prism P2)", () => {
  async function signedIn() {
    const h = rig();
    await h.c.begin(h.owner, USAGE);
    await vi.advanceTimersByTimeAsync(1500);
    const v = h.c.snapshot(h.owner, USAGE).login!;
    await h.c.input(h.owner, USAGE, v.id, v.revision, { kind: "code", value: "AbCd-1234" });
    h.state.auth = "valid"; h.state.alive = false; h.state.pane = "Login successful.";
    await vi.advanceTimersByTimeAsync(600);
    expect(h.c.snapshot(h.owner, USAGE)).toMatchObject({ pending: [], ready: true, login: { phase: "done" } });
    return h;
  }
  it("done → disconnect → reopen: not signed in (state invalid, Claude pending, ready false), even though the finished run said done; the account's own state stays", async () => {
    const h = await signedIn();
    h.state.auth = "valid"; await h.c.refresh(h.owner, OWN, true);   // the account's own login, read before the disconnect
    h.state.auth = "invalid";   // the usage folder is gone
    h.c.forget(USAGE);
    const reopened = await h.c.refresh(h.owner, USAGE);
    expect(reopened).toMatchObject({ states: { "claude-code": "invalid" }, pending: ["claude-code"], ready: false, login: null });
    expect((await h.c.refresh(h.owner, USAGE, true)).states["claude-code"], "a forced read too").toBe("invalid");
    expect(h.c.snapshot(h.owner, OWN).states["claude-code"], "the account's own read is not dropped").toBe("valid");
  });
  it("a probe already under way when the disconnect lands cannot put its old answer back", async () => {
    const h = rig();
    let finish!: (v: "valid") => void;
    h.checkAuth.mockImplementationOnce(() => new Promise(r => { finish = r; }));
    const reading = h.c.refresh(h.owner, USAGE);
    await vi.advanceTimersByTimeAsync(0);
    h.c.forget(USAGE);
    finish("valid"); await reading;
    expect(h.c.snapshot(h.owner, USAGE).states["claude-code"]).toBe("unknown");
    expect((await h.c.refresh(h.owner, USAGE)).states["claude-code"], "the next read probes again").toBe("invalid");
  });
  it("forget(usage) leaves the account's own finished run (and its done) as it is", async () => {
    const h = rig();
    await h.c.begin(h.owner, OWN); await vi.advanceTimersByTimeAsync(1500);
    const v = h.c.snapshot(h.owner, OWN).login!;
    await h.c.input(h.owner, OWN, v.id, v.revision, { kind: "code", value: "AbCd-1234" });
    h.state.auth = "valid"; h.state.alive = false; h.state.pane = "Login successful.";
    await vi.advanceTimersByTimeAsync(600);
    h.c.forget(USAGE);
    expect(h.c.snapshot(h.owner, OWN)).toMatchObject({ login: { phase: "done" }, ready: true });
  });
  it("a sign-in still running is kept (it holds the window; its own end says what happened)", async () => {
    const h = rig();
    await h.c.begin(h.owner, USAGE); await vi.advanceTimersByTimeAsync(1500);
    h.c.forget(USAGE);
    expect(h.c.snapshot(h.owner, USAGE).login?.phase).toBe("code");
    await h.c.cancel(h.owner, USAGE);
  });
});

describe("FleetManager: what a usage sign-in may touch", () => {
  function fleet(offered: boolean) {
    vi.useFakeTimers();
    const dir = temp(); addAccount(dir, "Han2");
    const fm = new FleetManager(dir) as any; fm.fleetConfig = { defaults: {}, instances: {} };
    const sessions = new WebSessionStore({}); fm.webSessions = sessions; Object.defineProperty(fm, "webToken", { get: () => "scratch-token" });
    const owner = sessions.create({ tier: "admin", surface: "local", label: "Scratch browser", tokenEpoch: tokenEpoch("scratch-token") }).record;
    vi.spyOn(fm, "isCliInstalledOffLoop").mockResolvedValue(true);
    vi.spyOn(fm, "usageSigninOffered").mockImplementation((profile: unknown) => offered && profile === "Han2");
    const notice = vi.spyOn(fm, "notifyFleetError").mockImplementation(() => {});
    const recovery = vi.spyOn(fm, "recoverBackendInstances").mockResolvedValue({ woken: [], restarted: [], pending: [] });
    const keepAlive = vi.spyOn(fm, "keepAliveAfterSignIn").mockImplementation(() => {});
    const models = vi.spyOn(fm, "modelsAfterSignIn").mockImplementation(() => {});
    const usageRead = vi.spyOn(fm, "usageAfterSignIn").mockImplementation(() => {});
    const service = fm.profileSignIns as ProfileSignIns, deps = (service as unknown as { deps: ProfileSignInDeps }).deps;
    return { fm, dir, owner, service, deps, notice, recovery, keepAlive, models, usageRead };
  }
  it("offered only where M-4298 offers it (an AgEnD-saved setup-token); a read of a usage login that was never made makes nothing", async () => {
    const no = fleet(false);
    expect(no.deps.known("claude-code", "Han2", true)).toBe("unknown");
    expect(no.deps.allowed!("claude-code", "Han2", true)).toBe(false);
    const yes = fleet(true);
    expect(yes.deps.known("claude-code", "Han2", true)).toBe("exists");
    expect(yes.deps.known("claude-code", "Other", true)).toBe("unknown");
    expect(yes.deps.allowed!("claude-code", "Han2", true)).toBe(true);
    expect(await yes.deps.checkAuth("claude-code", "Han2", true)).toBe("invalid");
    expect(existsSync(join(yes.dir, "credential-profiles", "claude-code-usage")), "a probe makes no folder").toBe(false);
  });
  it.skipIf(process.platform === "darwin")("rechecks the Default revision and only refreshes usage after sign-in", () => {
    const h = fleet(false);
    h.fm.usageSigninOffered.mockRestore();
    const vault = new ClaudeCredentialVault(h.dir);
    const actor = { adapterId: "host", userId: "operator" }, value = "synthetic-" + "x".repeat(48);
    try {
      const original = vault.write(null, 0, { kind: "setup-token", value }, actor);
      const profile = defaultUsageTarget(h.dir)!;
      expect(h.deps.known("claude-code", profile, true)).toBe("exists");
      expect(h.deps.allowed!("claude-code", profile, true)).toBe(true);
      expect(h.deps.allowed!("claude-code", "default", true)).toBe(false);
      h.deps.changed!({ backend: "claude-code", profile, usage: true, phase: "done" }, h.owner, true);
      expect(h.usageRead).toHaveBeenCalledOnce();
      for (const effect of [h.recovery, h.models, h.keepAlive]) expect(effect).not.toHaveBeenCalled();
      expect(vault.metadata(null)).toEqual(original);
      vault.write(null, 1, { kind: "setup-token", value: value + "next" }, actor);
      expect(h.deps.known("claude-code", profile, true)).toBe("unknown");
      expect(h.deps.allowed!("claude-code", profile, true)).toBe(false);
    } finally { vault.close(); }
  });

  it.skipIf(process.platform === "darwin")("a no-op renewal overrides a cached valid dialog probe, matching Default card and sidebar (#5675)", async () => {
    const h = fleet(false);
    h.fm.usageSigninOffered.mockRestore();
    const vault = new ClaudeCredentialVault(h.dir);
    try {
      vault.write(null, 0, { kind: "setup-token", value: "synthetic-" + "x".repeat(48) }, { adapterId: "host", userId: "operator" });
      const profile = defaultUsageTarget(h.dir)!;
      const target = { backend: "claude-code", usage: true as const, profile };
      const folder = claudeUsageSigninDir(h.dir, profile)!;
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      const grant = { accessToken: "synthetic", refreshToken: "synthetic", expiresAt: Date.now() + 1000, refreshTokenExpiresAt: Date.now() + 86400000 };
      writeFileSync(join(folder, ".credentials.json"), JSON.stringify({ claudeAiOauth: grant }));
      vi.spyOn(h.fm, "checkClaudeSubscription").mockResolvedValue("valid");
      expect((await h.service.refresh(h.owner, target)).ready).toBe(true);
      vi.setSystemTime(grant.expiresAt + 1);
      const status = vi.fn(async () => ({ code: 0, loggedIn: true }));
      expect(await refreshUsageSignin(h.dir, profile, status)).toBe("transient");
      expect(usageSigninView(h.dir, profile)).toMatchObject({ connected: false, renewalPending: true });
      expect(await h.service.refresh(h.owner, target)).toMatchObject({
        states: { "claude-code": "invalid" }, ready: false, usageRenewalNeeded: true,
      });
      // M-5059: the panel now offers Renew for a pending Default sign-in, as for a named one (no new sign-in asked).
      const row = h.fm.usagePanelRow({ id: "claude" });
      expect(row).toMatchObject({ canRenewUsageSignin: true });
      expect(row.needsUsageSignin).toBeUndefined();
    } finally { vault.close(); }
  });

  function renewable() {
    const h = fleet(true);
    vi.spyOn(h.fm, "claudeCredentialMetadata").mockReturnValue({ profile: "Han2", source: "managed", kind: "setup-token", state: "verified" });
    const dir = claudeUsageSigninDir(h.dir, "Han2")!;
    mkdirSync(dir, { recursive: true });
    const file = join(dir, ".credentials.json");
    const save = (expiresAt: number | undefined, refreshTokenExpiresAt?: number) => writeFileSync(file, JSON.stringify({ claudeAiOauth: {
      accessToken: "synthetic", refreshToken: "synthetic-refresh", expiresAt, refreshTokenExpiresAt,
    } }));
    save(Date.now() - 1000);
    const status = vi.spyOn(keepAliveRunners, "claudeStatus").mockResolvedValue({ code: 0, loggedIn: true });
    const fallback = vi.spyOn(keepAliveRunners, "claudeFallback").mockResolvedValue({ code: 0 });
    return { ...h, dir, file, save, status, fallback, renew: (current = () => true) => h.fm.renewUsageSignin("Han2", current) };
  }
  describe("the usage panel refresh", () => {
    afterEach(() => {
      rememberSeat("Han2", "unknown");
      setUsageProvidersForTests(null);
      setUsageFetcherForTests(null);
      vi.unstubAllEnvs();
    });
    const panel = async (id = "claude:Han2") => {
      const h = renewable();
      vi.stubEnv("AGEND_HOME", h.fm.dataDir);
      const fetch = vi.fn(async (): Promise<Omit<ProviderUsage, "id" | "name">> => ({ status: "ok", metrics: [] }));
      setUsageProvidersForTests([{ id, name: "Demo", profile: "Han2", fetch }]);
      setUsageFetcherForTests(null);
      await getUsageSnapshot();
      fetch.mockClear();
      h.fm.getActiveUsageProviderIds = () => new Set([id]);
      return { ...h, fetch, press: (warned = true, current = () => true) => h.fm.refreshAccountUsage(id, 1, current, warned) };
    };

    // M-4801 (spec choice, user 12-18 via M-4767): a plain refresh never spends model quota. The one paid step, the fixed
    // Haiku fallback, runs only for the explicit, labelled press (the eligible full-view ↻, or Settings' Renew now), and
    // once however often it is pressed. Plain: the panel's poll and Refresh all (the dashboard GET, with and without force),
    // get_usage and get_usage(force) (the same snapshot), and a row press without the explicit action (compact ↻, an
    // expanded compact card, and an older tab's renewIfDue, which the route maps to a plain press).
    it("a plain refresh never spends quota; only the explicit, labelled press may, once", async () => {
      const h = await panel();   // the usage sign-in has expired: due for renewal
      const dashboard = (query: string) => new Promise<void>((resolve) => {
        const res = { writeHead: vi.fn(), end: () => resolve() };
        handleUsageRequest({ method: "GET", headers: {} } as unknown as import("node:http").IncomingMessage,
          res as unknown as import("node:http").ServerResponse, new URL("http://localhost/api/ai-usage?keys=1" + query), h.fm);
      });
      for (const force of [false, true, false, true]) {
        await getUsageSnapshot(force, h.fm.getActiveUsageProviderIds());   // get_usage / get_usage(force)
        await dashboard(force ? "&force=1" : "");                            // the poll / Refresh all
        await vi.advanceTimersByTimeAsync(31_000);
      }
      for (let i = 0; i < 3; i++) {
        expect(await h.press(false)).not.toBeNull();   // compact ↻, expanded compact card, an older tab's renewIfDue
        await vi.advanceTimersByTimeAsync(31_000);
      }
      expect(h.fallback).not.toHaveBeenCalled();
      // The explicit press: twice at once, then again, still a single paid request. (The fallback renews the grant.)
      h.fallback.mockImplementation(async () => { h.save(Date.now() + 8 * 3_600_000); return { code: 0 }; });
      const [a, b] = await Promise.all([h.press(true), h.press(true)]);
      expect([a?.result, b?.result].filter(Boolean)).toContain("renewed");
      expect(h.fallback).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(31_000);
      await h.press(false);
      await getUsageSnapshot(true, h.fm.getActiveUsageProviderIds());
      expect(h.fallback).toHaveBeenCalledOnce();
      // Due again, and this time the fallback is slow and doesn't renew: Settings' Renew now and the row's explicit press
      // overlapping still make one paid request (the account's reservation), not one each.
      h.save(Date.now() - 1000);
      await vi.advanceTimersByTimeAsync(31_000);
      h.fallback.mockImplementation(() => new Promise(resolve => setTimeout(() => resolve({ code: 0 }), 1_000)));
      const both = Promise.all([h.renew(), h.press(true)]);
      await vi.advanceTimersByTimeAsync(2_000);
      await both;
      expect(h.fallback).toHaveBeenCalledTimes(2);
    });

    it("reports a healthy login's full-round cooldown without renewing or reading twice", async () => {
      const h = await panel();
      h.save(Date.now() + 3_600_000);
      await getUsageSnapshot(true);
      h.fetch.mockClear();
      await vi.advanceTimersByTimeAsync(13_000);
      expect(await h.press(false)).toMatchObject({ result: null, retryAfterSec: 17 });
      expect(h.fetch).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(17_000);
      expect(await h.press(false)).not.toHaveProperty("retryAfterSec");
      expect(h.fetch).toHaveBeenCalledOnce();
      expect(h.status).not.toHaveBeenCalled();
      expect(h.fallback).not.toHaveBeenCalled();
    });

    it("stops before the fallback and provider read if the usage panel is disabled during status", async () => {
      const h = await panel();
      h.status.mockImplementationOnce(async () => {
        h.fm.fleetConfig.web = { usage_panel: false };
        return { code: 0, loggedIn: true };
      });
      expect(await h.press()).toBeNull();
      expect(h.status).toHaveBeenCalledOnce();
      expect(h.fallback).not.toHaveBeenCalled();
      expect(h.fetch).not.toHaveBeenCalled();
    });

    it("passes the completed status check through the named Claude host row", async () => {
      const h = renewable();
      vi.stubEnv("AGEND_HOME", h.fm.dataDir);
      const fetch = vi.fn(async () => ({ status: "ok" as const, metrics: [] }));
      setUsageProvidersForTests([{ id: "claude", name: "Claude", fetch }]);
      setUsageFetcherForTests(null);
      await getUsageSnapshot();
      fetch.mockClear();
      h.fm.getActiveUsageProviderIds = () => new Set(["claude:Han2"]);
      expect(await h.fm.refreshAccountUsage("claude:Han2", 1, () => true, true)).toMatchObject({ result: "pending" });
      expect(h.status).toHaveBeenCalledOnce();
      expect(fetch).toHaveBeenCalledOnce();
      expect(fetch).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ profile: "Han2", statusChecked: true }));
    });

    it.each(["status", "fallback"])("reads the renewed account when a background round caches the old hint during %s", async phase => {
      const h = await panel();
      // The old snapshot will expire during the press. The background read
      // finishes before the new grant is saved, and found no meters.
      const poll = async () => {
        vi.setSystemTime(Date.now() + 301_000);
        await getUsageSnapshot();
      };
      if (phase === "status") h.status.mockImplementationOnce(async () => {
        await poll();
        return { code: 0, loggedIn: true };
      });
      h.fallback.mockImplementationOnce(async () => {
        if (phase === "fallback") await poll();
        h.save(Date.now() + 8 * 3_600_000);
        h.fetch.mockResolvedValueOnce({ status: "ok", via: "usage-signin", plan: "Team",
          metrics: [{ type: "percent", label: "Weekly", used: 82 }] });
        return { code: 0 };
      });
      const result = await h.press();
      expect(result).toMatchObject({ result: "renewed", providers: [{ id: "claude:Han2", plan: "Team", metrics: [{ used: 82 }] }] });
      expect((await getUsageSnapshot()).providers[0]?.plan).toBe("Team");
      expect(h.status).toHaveBeenCalledOnce();
      expect(h.fallback).toHaveBeenCalledOnce();
      expect(h.fetch).toHaveBeenCalledTimes(2);
    });

    it("renews on a warned press inside the full-read floor and waits out the floor before fetching meters", async () => {
      const h = await panel();
      await getUsageSnapshot(true);
      h.fetch.mockClear();
      await vi.advanceTimersByTimeAsync(13_000);
      h.fallback.mockImplementationOnce(async () => {
        h.save(Date.now() + 3_600_000);
        h.fetch.mockResolvedValueOnce({ status: "ok", via: "usage-signin", plan: "Team",
          metrics: [{ type: "percent", label: "Weekly", used: 82 }] });
        return { code: 0 };
      });
      const press = h.press();
      await vi.advanceTimersByTimeAsync(16_999);
      expect(h.status).toHaveBeenCalledOnce();
      expect(h.fallback).toHaveBeenCalledOnce();
      expect(h.fetch).not.toHaveBeenCalled();
      expect((await getUsageSnapshot()).providers[0]?.metrics).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(await press).toMatchObject({ result: "renewed", providers: [{ plan: "Team" }] });
      expect(h.fetch).toHaveBeenCalledOnce();
    });

    it.each([0, 18_000])("limits pending renewal started inside the full-read floor even if fallback takes %i ms", async delay => {
      const h = await panel();
      await getUsageSnapshot(true);
      h.fetch.mockClear();
      await vi.advanceTimersByTimeAsync(13_000);
      // A slow fallback can finish after the full-read floor. The pending
      // press still gets no meter read, and its own cooldown starts at completion.
      h.fallback.mockImplementationOnce(async () => {
        vi.setSystemTime(Date.now() + delay);
        return { code: 0 };
      });
      expect(await h.press()).toMatchObject({ result: "pending" });
      expect(h.fetch).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await h.press()).toMatchObject({ result: null });
      expect(h.status).toHaveBeenCalledOnce();
      expect(h.fallback).toHaveBeenCalledOnce();
      expect(h.fetch).not.toHaveBeenCalled();
    });

    it.each(["oauth", "missing", "expired", "ended", "due", "healthy", "unknown expiry", "different seat", "other account",
      "needs replacement", "disconnected"])("advertises and rechecks the dual login for %s", async mode => {
      const h = await panel();
      if (mode === "missing") rmSync(h.file);
      if (mode === "ended") h.save(Date.now() - 2000, Date.now() - 1000);
      if (mode === "due") h.save(Date.now() + 120_000);
      if (mode === "healthy") h.save(Date.now() + 600_000);
      if (mode === "unknown expiry") h.save(undefined);
      if (mode === "different seat") rememberSeat("Han2", "different");
      if (mode === "oauth") h.fm.claudeCredentialMetadata.mockReturnValue({ source: "subscription" });
      if (["needs replacement", "disconnected", "other account"].includes(mode)) {
        h.fm.claudeCredentialMetadata.mockReturnValue({ source: "managed", kind: "setup-token",
          profile: mode === "other account" ? "Other" : "Han2",
          state: mode === "disconnected" ? "not-connected" : mode === "needs replacement" ? "needs-replacement" : "verified" });
      }
      const session = h.fm.webSessions.create({ tier: "admin", surface: "local", label: "test", tokenEpoch: tokenEpoch("scratch-token") });
      const row = await new Promise<{ canRenewUsageSignin?: boolean; needsUsageSignin?: boolean; usageSigninMismatch?: boolean }>(resolve => {
        const req = { method: "GET", headers: { cookie: "agend_session=" + session.sessionId } };
        const res = { writeHead: vi.fn(), end: (body: string) => resolve(JSON.parse(body).providers[0]) };
        handleUsageRequest(req as import("node:http").IncomingMessage, res as unknown as import("node:http").ServerResponse,
          new URL("http://localhost/api/ai-usage?keys=1"), h.fm);
      });
      const due = mode === "expired" || mode === "due";
      expect(row.canRenewUsageSignin).toBe(due ? true : undefined);
      expect(row.usageSigninMismatch).toBe(mode === "different seat" ? true : undefined);
      expect(row.needsUsageSignin).toBe(mode === "missing" ? true : undefined);
      const result = await h.press(true); // Even a stale or forged opt-in must pass the live check.
      expect(h.fallback).toHaveBeenCalledTimes(due ? 1 : 0);
      expect(h.status).toHaveBeenCalledTimes(due || mode === "unknown expiry" ? 1 : 0);
      if (mode === "ended") expect(result.result).toBe("ended");
      expect(result.providers[0].usageSigninMismatch).toBe(mode === "different seat" ? true : undefined);
      expect(result.providers[0].canRenewUsageSignin).toBe(due ? true : undefined);
      expect(h.fetch).toHaveBeenCalledOnce();
    });

    it.each(["seat", "token"])("rechecks a changed %s after status before spending quota", async mode => {
      const h = await panel();
      h.status.mockImplementationOnce(async () => {
        if (mode === "seat") rememberSeat("Han2", "different");
        else h.fm.claudeCredentialMetadata.mockReturnValue(null);
        return { code: 0, loggedIn: true };
      });
      const result = await h.press();
      expect(h.fallback).not.toHaveBeenCalled();
      expect(result.providers[0]).not.toHaveProperty("canRenewUsageSignin");
    });

    it.each([["success", "renewed"], ["blanked", "ended"], ["error", "pending"]])(
      "reserves the profile during a free status check and releases it after %s", async (mode, expected) => {
        const h = await panel();
        h.save(undefined);
        const logout = vi.spyOn(keepAliveRunners, "claudeLogout").mockResolvedValue(undefined as never);
        let release!: () => void;
        const wait = new Promise<void>(resolve => { release = resolve; });
        h.status.mockImplementationOnce(async () => {
          await wait;
          if (mode === "error") throw new Error("offline");
          if (mode === "blanked") writeFileSync(h.file, JSON.stringify({ claudeAiOauth: {} }));
          else h.save(Date.now() + 3_600_000);
          return { code: 0, loggedIn: true };
        });
        const press = h.press(false);
        await vi.advanceTimersByTimeAsync(0);
        try {
          expect(h.status).toHaveBeenCalledOnce();
          expect(await h.fm.disconnectUsageSignin("Han2", "tab")).toBe(false);
          expect(logout).not.toHaveBeenCalled();
          await expect(h.service.begin(h.owner, USAGE)).rejects.toThrow("signin_busy");
        } finally { release(); }
        expect(await press).toMatchObject({ result: expected });
        expect(h.fallback).not.toHaveBeenCalled();
        expect(await h.fm.disconnectUsageSignin("Han2", "tab")).toBe(true);
        expect(logout).toHaveBeenCalledOnce();
      });

    it.each(["connect", "disconnect"])("skips free status while %s owns the profile", async mode => {
      const h = await panel();
      h.save(undefined);
      let release!: () => void;
      const wait = new Promise<void>(resolve => { release = resolve; });
      vi.spyOn(keepAliveRunners, "claudeLogout").mockImplementation(async () => { await wait; return { code: 0 }; });
      vi.spyOn(h.service, "signingIn").mockReturnValue(mode === "connect");
      const disconnect = mode === "disconnect" ? h.fm.disconnectUsageSignin("Han2", "tab") : null;
      try {
        expect(await h.press(false)).toMatchObject({ result: null });
        expect(h.status).not.toHaveBeenCalled();
        expect(h.fallback).not.toHaveBeenCalled();
      } finally { release(); await disconnect; }
    });

    it("expands idle defaults only for an admin session, including a targeted press", async () => {
      const h = fleet(false);
      vi.stubEnv("AGEND_HOME", h.dir);
      const { bindGuestRequest } = await import("../src/web-guest-access.js");
      const ids = ["codex", "grok", "kiro", "muse", "antigravity", "other"];
      const providers = ids.map(id => ({ id, name: id, fetch: vi.fn(async () => ({
        status: "ok" as const, metrics: id === "muse" ? [] : [{ label: "Weekly", type: "percent" as const, used: 14 }],
      })) }));
      setUsageProvidersForTests(providers);
      setUsageFetcherForTests(null);
      h.fm.getActiveUsageProviderIds = () => new Set(["grok"]);
      const view = async (who: "admin" | "read" | "guest" | "public" | "fixed" | "fixed-read") => {
        const remote = who === "public" || who.startsWith("fixed"), exposureId = "e".repeat(32);
        const session = h.fm.webSessions.create({ tier: who === "read" || who === "fixed-read" ? "read" : "admin",
          surface: remote ? "gateway" : "local", ...(remote ? { exposureId } : {}), label: "test", tokenEpoch: tokenEpoch("scratch-token") });
        const req = { method: "GET", headers: { cookie: (remote ? "__Host-" : "") + "agend_session=" + session.sessionId } };
        if (remote) {
          const { bindGatewayRequest } = await import("../src/web-request-context.js");
          bindGatewayRequest(req as never, { surface: "gateway", exposureId, expectedOrigin: "https://test.example", isCurrent: () => true,
            ...(who.startsWith("fixed") ? { named: true } : {}) });
        }
        if (who === "guest") bindGuestRequest(req, { owner: { adapterId: "test", userId: "guest" }, scope: () => new Set<string>(), current: () => true });
        return new Promise<string[]>(resolve => {
          const res = { writeHead: vi.fn(), end: (body: string) => resolve(JSON.parse(body).providers.map((p: ProviderUsage) => p.id)) };
          handleUsageRequest(req as import("node:http").IncomingMessage, res as unknown as import("node:http").ServerResponse,
            new URL("http://localhost/api/ai-usage?keys=1&admin=1"), h.fm);
        });
      };
      expect(await view("admin")).toEqual(["codex", "grok", "kiro", "antigravity"]);
      expect(await h.fm.refreshAccountUsage("codex", 1, () => true, false, false)).toBeNull();
      expect(await h.fm.refreshAccountUsage("codex", 1, () => true, false, true)).toMatchObject({ providers: [{ id: "codex" }] });
      expect(await h.fm.refreshAccountUsage("other", 1, () => true, false, true)).toBeNull();
      expect(await h.fm.refreshAccountUsage("kiro", 1, () => false, false, true)).toBeNull();
      for (const who of ["guest", "read", "public", "fixed-read"] as const) expect(await view(who)).toEqual(["grok"]);
      // M-4753: the admin's fixed (named) link sees what the local dashboard does; the temporary link ("public") does not.
      expect(await view("fixed")).toEqual(["codex", "grok", "kiro", "antigravity"]);
      expect((await getUsageSnapshot(false, h.fm.getActiveUsageProviderIds())).providers.map(p => p.id)).toEqual(["grok"]);
      expect(providers.map(p => p.fetch.mock.calls.length)).toEqual([2, 1, 1, 1, 1, 1]);
    });

    it("marks only eligible Claude rows in an admin session, without changing the shared rows", async () => {
      const h = await panel();
      const rows = ["claude:Han2", "codex:Han2", "claude:other"].map(id => ({ id, profile: "Han2" }));
      const view = (tier: string) => {
        const session = h.fm.webSessions.create({ tier, surface: "local", label: "test", tokenEpoch: tokenEpoch("scratch-token") });
        return h.fm.accountUsageForPanel({ method: "GET", headers: { cookie: "agend_session=" + session.sessionId } },
          new URL("http://localhost/api/ai-usage"), rows);
      };
      expect(view("admin").map((row: any) => row.canRenewUsageSignin)).toEqual([true, undefined, undefined]);
      expect(view("read")).toEqual(rows);
      expect(rows[0]).not.toHaveProperty("canRenewUsageSignin");
      rememberSeat("Han2", "different");
      expect(view("admin").map((row: any) => row.usageSigninMismatch)).toEqual([true, undefined, undefined]);
      expect(view("read")).toEqual(rows);
      expect(rows[0]).not.toHaveProperty("usageSigninMismatch");
    });

    it("checks status, attempts one bounded fallback, then reads this row once and floors repeated clicks", async () => {
      const h = await panel();
      h.fallback.mockImplementationOnce(async () => { h.save(Date.now() + 3_600_000); return { code: 0 }; });
      expect(await h.press()).toMatchObject({ result: "renewed" });
      await h.press();
      expect(h.status).toHaveBeenCalledOnce();
      expect(h.fallback).toHaveBeenCalledOnce();
      expect(h.fallback.mock.calls[0]![0]).toBe(h.dir);
      expect(h.status.mock.invocationCallOrder[0]!).toBeLessThan(h.fallback.mock.invocationCallOrder[0]!);
      expect(h.fallback.mock.invocationCallOrder[0]!).toBeLessThan(h.fetch.mock.invocationCallOrder[0]!);
      expect(h.fetch).toHaveBeenCalledOnce();
      expect(h.usageRead).not.toHaveBeenCalled();
    });

    it.each([
      { expiry: "in two minutes", offset: 120_000, checks: 1, requests: 1, result: "renewed" },
      { expiry: "at five minutes", offset: 300_000, checks: 1, requests: 1, result: "renewed" },
      { expiry: "outside the window", offset: 300_001, checks: 0, requests: 0, result: null },
      { expiry: "unknown", offset: undefined, checks: 1, requests: 0, result: "pending" },
    ])("limits quota use when expiry is $expiry", async ({ offset, checks, requests, result }) => {
      const h = await panel();
      h.save(offset === undefined ? undefined : Date.now() + offset);
      h.fallback.mockImplementationOnce(async () => { h.save(Date.now() + 3_600_000); return { code: 0 }; });
      expect(await h.press()).toMatchObject({ result });
      expect(h.status).toHaveBeenCalledTimes(checks);
      expect(h.fallback).toHaveBeenCalledTimes(requests);
      expect(h.fetch).toHaveBeenCalledOnce();
    });

    it.each([-1, 120_000])("plain refresh checks a due login for free (expiry offset %i)", async offset => {
      const h = await panel();
      h.save(Date.now() + offset);
      expect(await h.press(false)).toMatchObject({ result: "pending" });
      expect(h.status).toHaveBeenCalledOnce();
      expect(h.fallback).not.toHaveBeenCalled();
      expect(h.fetch).toHaveBeenCalledOnce();
    });

    it.each(["healthy", "other CLI", "other mode", "missing", "ended"])("refreshes without manual renewal for %s", async mode => {
      const h = await panel(mode === "other CLI" ? "codex:Han2" : "claude:Han2");
      if (mode === "healthy") h.save(Date.now() + 3_600_000);
      if (mode === "other mode") h.fm.claudeCredentialMetadata.mockReturnValue(null);
      if (mode === "missing") rmSync(h.file);
      if (mode === "ended") h.save(0);
      expect(await h.press(true)).toMatchObject({ result: mode === "ended" ? "ended" : null });
      expect(h.status).not.toHaveBeenCalled();
      expect(h.fallback).not.toHaveBeenCalled();
      expect(h.fetch).toHaveBeenCalledOnce();
    });

    it.each(["rotated", "revoked", "pending"])("checks the file and session after status (%s)", async mode => {
      const h = await panel();
      let live = true;
      h.status.mockImplementationOnce(async () => {
        if (mode === "rotated") h.save(Date.now() + 3_600_000);
        if (mode === "revoked") live = false;
        return { code: 0, loggedIn: true };
      });
      const result = await h.press(true, () => live);
      if (mode === "revoked") expect(result).toBeNull();
      else expect(result.result).toBe(mode === "pending" ? "pending" : "renewed");
      expect(h.fallback).toHaveBeenCalledTimes(mode === "pending" ? 1 : 0);
    });
  });

  it("backs off only confirmed unchanged status across keeper and reads, capped at one hour", async () => {
    const h = renewable();
    const run = h.fm.usageSigninStatus;
    await keepUsageSigninsAlive(h.fm.dataDir, run);
    let calls = 1;
    for (const minutes of [2, 4, 8, 16, 32, 60, 60]) {
      vi.setSystemTime(Date.now() + minutes * 60_000 - 1);
      await refreshUsageSignin(h.fm.dataDir, "Han2", run);
      expect(h.status).toHaveBeenCalledTimes(calls);
      vi.setSystemTime(Date.now() + 1);
      await keepUsageSigninsAlive(h.fm.dataDir, run);
      expect(h.status).toHaveBeenCalledTimes(++calls);
    }
    expect(h.fallback).not.toHaveBeenCalled();
  });
  it.each(["manual", "sign-in", "renewed", "unconfirmed"])("resets the retry interval after %s", async mode => {
    const h = renewable();
    const check = () => keepUsageSigninsAlive(h.fm.dataDir, h.fm.usageSigninStatus);
    await check();
    vi.setSystemTime(Date.now() + 120_000);
    await check();
    vi.setSystemTime(Date.now() + 120_000);
    await check();
    expect(h.status).toHaveBeenCalledTimes(2);
    if (mode === "manual") {
      expect(await h.renew()).toBe("pending");
    } else if (mode === "sign-in") {
      h.deps.changed!({ backend: "claude-code", profile: "Han2", usage: true, phase: "done" }, h.owner, true);
      await check();
    } else {
      vi.setSystemTime(Date.now() + 120_000);
      if (mode === "renewed") h.status.mockImplementationOnce(async () => {
        h.save(Date.now() + 8 * 3600_000);
        return { code: 0, loggedIn: true };
      });
      else h.status.mockResolvedValueOnce({ code: 0, loggedIn: null });
      await check();
      if (mode === "renewed") vi.setSystemTime(Date.now() + 8 * 3600_000);
    }
    expect(h.status).toHaveBeenCalledTimes(3);
    vi.setSystemTime(Date.now() + 120_000);
    await check();
    expect(h.status).toHaveBeenCalledTimes(4);
    vi.setSystemTime(Date.now() + 120_000);
    await check();
    expect(h.status).toHaveBeenCalledTimes(mode === "sign-in" ? 4 : 5);
  });
  it.each([null, 1])("never sends a model request after status returns %s", async code => {
    const h = renewable();
    h.status.mockResolvedValueOnce({ code, loggedIn: true });
    expect(await h.renew()).toBe("pending");
    expect(h.fallback).not.toHaveBeenCalled();
  });
  it("a changed but still expired grant is neither renewed nor eligible for fallback", async () => {
    const h = renewable();
    h.status.mockImplementationOnce(async () => { h.save(Date.now() - 1); return { code: 0, loggedIn: true }; });
    expect(await h.renew()).toBe("pending");
    expect(h.fallback).not.toHaveBeenCalled();
  });
  it("a blanked login with the same expiry is no longer due", async () => {
    const h = renewable();
    h.status.mockImplementationOnce(async () => {
      writeFileSync(h.file, JSON.stringify({ claudeAiOauth: { expiresAt: Date.now() - 1000, accessToken: "", refreshToken: "" } }));
      return { code: 0, loggedIn: true };
    });
    expect(await h.renew()).toBe("ended");
    expect(h.fallback).not.toHaveBeenCalled();
  });
  it("a profile withdrawn during status cannot use the fallback", async () => {
    const h = renewable();
    h.status.mockImplementationOnce(async () => {
      h.fm.usageSigninOffered.mockReturnValue(false);
      return { code: 0, loggedIn: true };
    });
    expect(await h.renew()).toBe("pending");
    expect(h.fallback).not.toHaveBeenCalled();
  });
  it("a replacement file with identical dates cannot inherit the press", async () => {
    const h = renewable();
    h.status.mockImplementationOnce(async () => {
      writeFileSync(h.file + ".new", readFileSync(h.file));
      renameSync(h.file + ".new", h.file);
      return { code: 0, loggedIn: true };
    });
    expect(await h.renew()).toBe("pending");
    expect(h.fallback).not.toHaveBeenCalled();
  });
  it("refuses a hardlink created while status runs even when expiry advances", async () => {
    const h = renewable();
    h.status.mockImplementationOnce(async () => {
      h.save(Date.now() + 3600_000);
      linkSync(h.file, h.file + ".link");
      return { code: 0, loggedIn: true };
    });
    expect(await h.renew()).toBe("ended");
    expect(h.fallback).not.toHaveBeenCalled();
  });
  it.skipIf(process.platform === "win32").each(["hardlink", "directory"])("refuses a linked %s before status", async kind => {
    const h = renewable();
    if (kind === "hardlink") linkSync(h.file, h.file + ".link");
    else {
      renameSync(h.dir, h.dir + "-real");
      symlinkSync(h.dir + "-real", h.dir);
    }
    expect(await h.renew()).toBe("ended");
    expect(h.status).not.toHaveBeenCalled();
    expect(h.fallback).not.toHaveBeenCalled();
  });
  it("a different due expiry found by the keeper starts a fresh retry schedule", async () => {
    const h = renewable();
    const check = () => keepUsageSigninsAlive(h.fm.dataDir, h.fm.usageSigninStatus);
    await check();
    vi.setSystemTime(Date.now() + 120_000);
    await check();
    h.save(Date.now() - 1);
    await check();
    expect(h.status).toHaveBeenCalledTimes(3);
    vi.setSystemTime(Date.now() + 120_000);
    await check();
    expect(h.status).toHaveBeenCalledTimes(4);
  });
  it("manual renewal tries status first and one fixed fallback in the usage folder, then checks the file", async () => {
    const h = renewable();
    h.fallback.mockImplementation(async () => { h.save(Date.now() + 8 * 3600_000); return { code: 0 }; });
    expect(await h.renew()).toBe("renewed");
    expect(h.status).toHaveBeenCalledWith(h.dir, h.dir, expect.any(AbortSignal));
    expect(h.fallback).toHaveBeenCalledWith(h.dir, h.dir, expect.any(AbortSignal));
    expect(h.status.mock.invocationCallOrder[0]).toBeLessThan(h.fallback.mock.invocationCallOrder[0]!);
    expect(h.fallback).toHaveBeenCalledOnce();
    expect(h.usageRead).toHaveBeenCalledOnce();
    await h.renew();
    expect(h.status).toHaveBeenCalledOnce();
    expect(h.fallback).toHaveBeenCalledOnce();
  });
  it("no fallback after status renews, after revocation or on a blanked grant", async () => {
    const h = renewable();
    h.status.mockImplementationOnce(async () => { h.save(Date.now() + 3600_000); return { code: 0, loggedIn: true }; });
    expect(await h.renew()).toBe("renewed");
    h.save(Date.now() - 1);
    let allowed = true;
    h.status.mockImplementationOnce(async () => { allowed = false; return { code: 0, loggedIn: true }; });
    expect(await h.renew(() => allowed)).toBe("pending");
    h.status.mockImplementationOnce(async () => { h.save(0); return { code: 0, loggedIn: true }; });
    expect(await h.renew()).toBe("ended");
    expect(h.fallback).not.toHaveBeenCalled();
  });
  it("one press excludes a concurrent press and disconnect, and a zero exit with no rotation is still pending", async () => {
    const h = renewable();
    const first = h.renew();
    expect(await h.renew()).toBeNull();
    expect(await h.fm.disconnectUsageSignin("Han2", "test")).toBe(false);
    expect(await first).toBe("pending");
    expect(h.status).toHaveBeenCalledOnce();
    expect(h.fallback).toHaveBeenCalledOnce();
    expect(h.usageRead).not.toHaveBeenCalled();
    expect(await h.renew()).toBe("pending");
    expect(h.status).toHaveBeenCalledTimes(2);
  });
  it.skipIf(process.platform === "win32")("manual renewal refuses a linked credential file", async () => {
    const h = renewable();
    rmSync(h.file);
    const other = join(temp(), "other");
    writeFileSync(other, JSON.stringify({ claudeAiOauth: { accessToken: "test", refreshToken: "test", expiresAt: 1 } }));
    symlinkSync(other, h.file);
    expect(await h.renew()).toBe("ended");
    expect(h.status).not.toHaveBeenCalled();
    expect(h.fallback).not.toHaveBeenCalled();
  });
  it("Disconnect drops the dialog's answer for that usage sign-in only (Prism P2)", async () => {
    const h = fleet(true);
    mkdirSync(claudeUsageSigninDir(h.dir, "Han2")!, { recursive: true, mode: 0o700 });
    const logout = vi.spyOn(keepAliveRunners, "claudeLogout").mockResolvedValue(undefined as never);
    const forget = vi.spyOn(h.service, "forget");
    expect(await h.fm.disconnectUsageSignin("Han2", "test")).toBe(true);
    expect(logout).toHaveBeenCalledTimes(1);
    expect(forget.mock.calls).toEqual([[USAGE]]);
  });
  it("Disconnect is refused while a sign-in of that account runs (its folder would go from under the login)", async () => {
    const h = fleet(true);
    mkdirSync(claudeUsageSigninDir(h.dir, "Han2")!, { recursive: true, mode: 0o700 });
    const logout = vi.spyOn(keepAliveRunners, "claudeLogout").mockResolvedValue(undefined as never);
    vi.spyOn(h.service, "signingIn").mockImplementation((b: string, p: string) => b === "claude-code" && p === "Han2");
    expect(await h.fm.disconnectUsageSignin("Han2", "test")).toBe(false);
    expect(logout).not.toHaveBeenCalled();
    expect(existsSync(claudeUsageSigninDir(h.dir, "Han2")!)).toBe(true);
  });
  it("a Disconnect holding its logout reserves the profile: a usage sign-in and a second Disconnect are refused until it is done; then a sign-in starts (Prism)", async () => {
    const h = fleet(true);
    const dir = claudeUsageSigninDir(h.dir, "Han2")!;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    let release!: () => void;
    const logout = vi.spyOn(keepAliveRunners, "claudeLogout").mockImplementation(() => new Promise(r => { release = () => r(undefined as never); }) as never);
    const transport = { start: vi.fn(async () => {}), capture: vi.fn(async () => PANE), status: vi.fn(async () => ({ alive: true })), write: vi.fn(async () => {}), close: vi.fn(async () => {}) };
    (h.deps as any).transport = () => transport; (h.deps as any).checkAuth = async () => "invalid";
    const disconnecting = h.fm.disconnectUsageSignin("Han2", "tab 1");
    await vi.advanceTimersByTimeAsync(0);
    expect(logout).toHaveBeenCalledTimes(1);
    await expect(h.service.begin(h.owner, USAGE), "another tab's Connect while the logout is held").rejects.toThrow("signin_busy");
    await expect(h.service.begin(h.owner, { backend: "claude-code", profile: "han2", usage: true }), "the same account in another case").rejects.toThrow();
    expect(await h.fm.disconnectUsageSignin("Han2", "tab 2"), "a second Disconnect").toBe(false);
    expect(transport.start).not.toHaveBeenCalled();
    release(); expect(await disconnecting).toBe(true);
    expect(existsSync(dir)).toBe(false);
    await h.service.begin(h.owner, USAGE);
    expect(transport.start, "after the Disconnect, Connect starts").toHaveBeenCalledTimes(1);
    await h.service.cancel(h.owner, USAGE);
  });
  it("the fleet's transport for a usage target launches in the usage folder; for the account's own target, in the account's folder (Fable)", async () => {
    const h = fleet(true);
    const factory = vi.mocked(createStructuredSignInTransport);
    const real = (await vi.importActual<typeof import("../src/structured-signin-transport.js")>("../src/structured-signin-transport.js")).createStructuredSignInTransport;
    const launch = async (target: { backend: string; profile: string; usage?: true }) => {
      factory.mockClear();
      h.deps.transport(target as never);
      expect(factory).toHaveBeenCalledTimes(1);
      const native: TerminalBackend = { start: vi.fn(async () => {}), sendInput: vi.fn(async () => {}), resize: vi.fn(async () => {}), capture: vi.fn(async () => "pane"),
        paneStatus: vi.fn(async () => ({ alive: true })), kill: vi.fn(async () => {}) };
      const t = real({ ...factory.mock.calls[0]![0], native, env: { HOME: temp(), PATH: "/stub/bin" } });
      await t.start({ argv: ["claude", "auth", "login"], profile: "Han2", logoutArgv: ["claude", "auth", "logout"] }, new AbortController().signal);
      const command = vi.mocked(native.start).mock.calls[0]![0].command; await t.close();
      return command;
    };
    const usage = await launch(USAGE);
    expect(usage).toContain(`'CLAUDE_CONFIG_DIR=${claudeUsageSigninDir(h.dir, "Han2")}'`);
    expect(usage).not.toContain(`CLAUDE_CONFIG_DIR=${profileHome(h.dir, "Han2")}'`);
    expect(usage).toMatch(/logout.*&&.*login/);   // Sign in again's logout too: one environment for the whole command
    const own = await launch(OWN);
    expect(own).toContain(`'CLAUDE_CONFIG_DIR=${profileHome(h.dir, "Han2")}'`);
    expect(own).not.toContain("claude-code-usage");
  });
  it("done: Usage reads again; no agent is restarted, and the account's models and keep-alive are not touched; starting gives the usage-named notice", () => {
    const h = fleet(true);
    h.deps.changed!({ backend: "claude-code", profile: "Han2", usage: true, phase: "starting" }, h.owner, false);
    expect(h.notice).toHaveBeenCalledTimes(1);
    expect(String(h.notice.mock.calls[0]![0])).toContain(t("login.usage_label", "Han2"));
    h.deps.changed!({ backend: "claude-code", profile: "Han2", usage: true, phase: "done" }, h.owner, true);
    expect(h.usageRead).toHaveBeenCalledTimes(1);
    for (const spy of [h.recovery, h.keepAlive, h.models]) expect(spy).not.toHaveBeenCalled();
    // The account's own sign-in, as before: its agents are brought back.
    h.deps.changed!({ backend: "claude-code", profile: "Han2", phase: "done" }, h.owner, true);
    expect(h.recovery).toHaveBeenCalledTimes(1);
  });
});

describe("the route: ?backend=claude-code&profile=<name>&usage=1", () => {
  const rigs: { server: Server; service: ProfileSignIns }[] = [];
  afterEach(async () => { for (const r of rigs.splice(0)) { await r.service.close(); r.server.closeAllConnections(); await new Promise<void>(res => r.server.close(() => res())); } });
  async function http() {
    const token = "scratch-fleet-token", sessions = new WebSessionStore({});
    const h = rig({ current: owner => sessions.findByHandle((owner as { handle: string }).handle) === owner && sessions.isCurrent(owner as any, tokenEpoch(token)) });
    const context = { webToken: token, webSessions: sessions, profileSignIns: h.c, browserBackendSignIns: { refresh: vi.fn(async () => ({})) } } as unknown as WebApiContext;
    const server = createServer((req, res) => { if (!handleWebRequest(req, res, new URL(req.url!, origin), context)) { res.writeHead(404); res.end(); } });
    await new Promise<void>(r => server.listen(0, "127.0.0.1", r)); const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    rigs.push({ server, service: h.c });
    const made = sessions.create({ tier: "admin", surface: "local", label: "scratch browser", tokenEpoch: tokenEpoch(token) });
    const headers = { cookie: `agend_session=${made.sessionId}`, origin, "x-agend-csrf": csrfTokenFor(made.sessionId), "content-type": "application/json" } as Record<string, string>;
    const call = (query: string, body?: unknown) => new Promise<{ status: number; body: any }>((ok, fail) => {
      const req = request(origin + "/ui/browser-backend-signins" + query, { method: body ? "POST" : "GET", headers }, res => {
        let raw = ""; res.on("data", c => { raw += c; }); res.on("end", () => { try { ok({ status: res.statusCode!, body: JSON.parse(raw) }); } catch (e) { fail(e); } });
      }); req.on("error", fail); req.end(body ? JSON.stringify(body) : undefined);
    });
    vi.useRealTimers();
    return { ...h, call };
  }
  it("accepts a revision-bound Default only for the Claude usage flow", async () => {
    const h = await http();
    const profile = "@default-12345678-1234-1234-1234-123456789abc-3";
    const base = "?backend=claude-code&profile=" + encodeURIComponent(profile);
    expect((await h.call(base)).status).toBe(404);
    expect((await h.call(base + "&usage=1", { operation: "start", backend: "claude-code" })).status).toBe(200);
    expect(h.transportFor).toHaveBeenCalledWith({ backend: "claude-code", profile, usage: true });
    expect(h.add).not.toHaveBeenCalled();
  });
  it("reads and starts the usage sign-in of that account (the transport is built for the usage folder)", async () => {
    const h = await http();
    const read = await h.call("?backend=claude-code&profile=Han2&usage=1");
    expect(read.status).toBe(200); expect(read.body.target).toEqual(USAGE);
    const started = await h.call("?backend=claude-code&profile=Han2&usage=1", { operation: "start", backend: "claude-code" });
    expect(started.status).toBe(200);
    expect(h.transportFor).toHaveBeenCalledWith(USAGE);
    await h.call("?backend=claude-code&profile=Han2&usage=1", { operation: "cancel" });
  });
  it.each([["?backend=claude-code&profile=Han2&usage=0"], ["?backend=claude-code&profile=Han2&usage=true"], ["?backend=antigravity&profile=Han2&usage=1"],
    ["?backend=claude-code&usage=1"], ["?backend=claude-code&profile=Han2&usage=1&x=1"], ["?backend=claude-code&profile=Han2&usage=1&usage=1"]])("%s is not an address (404)", async (q) => {
    const h = await http();
    expect((await h.call(q)).status).toBe(404);
    expect(h.transport.start).not.toHaveBeenCalled();
  });
});

describe("the dialog: Connect / Sign in again on the usage line", () => {
  let p: AppPage, S: any, shell: any, i18n: any;
  const reqs: string[] = [];
  beforeAll(async () => {
    p = page({ url: "http://127.0.0.1:19281/settings/accounts", storage: { agend_tour_done: "1" } });
    (globalThis as any).fetch = async (url: string, init: any = {}) => { reqs.push(`${init.method || "GET"} ${url}`); return { ok: true, status: 200, json: async () => ({ selected: ["claude-code"], pending: ["claude-code"], skipped: [], states: { "claude-code": "invalid" }, login: null, ready: false, target: USAGE }) }; };
    shell = await import("/assets/app-shell.js"); i18n = await import("/assets/app-i18n.js"); S = await import("/ui/js/backend-signin.js");
  });
  afterAll(() => { p.restore(); delete (globalThis as any).fetch; });
  it.each([["en", "Connect an AI account: Claude Code · usage sign-in of Han2"], ["zh-TW", "連接 AI 帳號：Claude Code · Han2 的用量登入"]])(
    "%s: the code-paste dialog on the usage endpoint, titled for the usage sign-in, with no temporary public link or terminal fallback", async (lang, title) => {
      await p.unmount(); reqs.length = 0; i18n.setLang(lang, { store: false }); shell.shellStore.set({ dialog: null });
      S.openUsageSignIn("Han2");
      const dialog = shell.shellStore.get().dialog;
      expect(dialog.Component).toBe(S.BrowserSignInDialog);
      expect(dialog.props).toEqual({ backend: "claude-code", profile: "Han2", usage: true });
      await p.mount(hh(dialog.Component, dialog.props)); await settle(10);
      expect(reqs[0]).toBe("GET /ui/browser-backend-signins?backend=claude-code&profile=Han2&usage=1");
      // The page's shared status read (GET /ui/backend-login) is not a sign-in; the web-terminal window's check/start are.
      expect(reqs.filter(u => u.startsWith("POST /ui/backend-login")), "the web-terminal flow is not used").toEqual([]);
      expect(p.root.querySelector(".dlg-title").textContent).toBe(title);
      const text = p.root.textContent;
      for (const gone of ["temporary public link", "臨時公開連結", "access code", "一次性存取碼"]) expect(text, gone).not.toContain(gone);
      expect(p.root.querySelector("[data-signin-console-note]"), "no terminal fallback: it would sign in the account's own login").toBeNull();
    });
});
