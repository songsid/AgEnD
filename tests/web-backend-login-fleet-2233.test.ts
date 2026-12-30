/**
 * #2233: FleetManager's side of a dashboard sign-in — who counts as a local admin session, and what is answered before
 * the controller runs (a CLI that is not installed, a removed backend). A FleetManager on a scratch directory, never
 * started; the controller's start is a spy.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FleetManager } from "../src/fleet-manager.js";
import { BACKEND_INSTALLATION_INFO } from "../src/instance-lifecycle.js";
import { t } from "../src/locale.js";
import { WebSessionStore, tokenEpoch } from "../src/web-session.js";
import { dashboardSignInSupported } from "../src/web-backend-login.js";

const dirs: string[] = [];
afterEach(() => { vi.restoreAllMocks(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function makeFleet(installed: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "agend-web-login-")); dirs.push(dir);
  const fm = new FleetManager(dir) as any;
  fm.fleetConfig = { defaults: {}, instances: {} };
  const have = new Set(installed);
  vi.spyOn(fm, "isCliInstalled").mockImplementation((b: unknown) => have.has(b as string));
  vi.spyOn(fm, "isCliInstalledOffLoop").mockImplementation(async (b: unknown) => have.has(b as string));
  const start = vi.fn(async (b: string) => `started:${b}`);
  fm.loginController = { start, webAccessToken: vi.fn(), isActiveFor: vi.fn(() => false), isActive: () => false };
  const sessions = new WebSessionStore({});
  fm.webSessions = sessions;
  const token = { value: "fleet-web-token" as string | null };
  Object.defineProperty(fm, "webToken", { get: () => token.value, configurable: true });   // the real one reads <dataDir>/web.token
  return { fm, start, sessions, token };
}
const chat = { adapter: {} as never, adapterId: "web", chatId: "web", userId: "web:x" };

describe("#2233 FleetManager: a dashboard sign-in", () => {
  it("an admin session of the current token counts (M-3278: the public link's too); read, guest, revoked and an older token do not", () => {
    const { fm, sessions, token } = makeFleet([]);
    const make = (tier: "admin" | "read" | "guest", surface: "local" | "gateway" = "local", epoch = tokenEpoch("fleet-web-token")) =>
      sessions.create({ tier, surface, label: "x", tokenEpoch: epoch, ...(surface === "gateway" ? { exposureId: "e".repeat(32) } : {}), ...(tier === "guest" ? { owner: { adapterId: "discord", userId: "g" } } : {}) }).record.handle;
    const admin = make("admin");
    expect(fm.isLocalAdminSession(admin)).toBe(true);
    expect(fm.isLocalAdminSession(make("read"))).toBe(false);
    expect(fm.isLocalAdminSession(make("guest"))).toBe(false);
    expect(fm.isLocalAdminSession(make("admin", "gateway"))).toBe(true);    // M-3278: the public link's admin session counts too
    expect(fm.isLocalAdminSession(make("read", "gateway"))).toBe(false);
    expect(fm.isLocalAdminSession(make("admin", "local", tokenEpoch("an-older-token")))).toBe(false);
    expect(fm.isLocalAdminSession("0".repeat(16))).toBe(false);
    sessions.revokeByHandle(admin);
    expect(fm.isLocalAdminSession(admin)).toBe(false);
    token.value = null;
    expect(fm.isLocalAdminSession(make("admin"))).toBe(false);
  });

  it("a CLI that is not installed gets its install command; a removed backend its replacement; an installed one reaches the controller", async () => {
    const { fm, start } = makeFleet(["claude"]);
    expect(await fm.startWebDashboardLogin("codex", chat, {})).toBe(t("login.web_dashboard_not_installed", "codex", BACKEND_INSTALLATION_INFO.codex!.install));
    expect(await fm.startWebDashboardLogin("gemini-cli", chat, {})).toMatch(/gemini-cli was removed/);
    expect(start).not.toHaveBeenCalled();
    vi.spyOn(fm, "isCliInstalled").mockReturnValue(true);
    vi.spyOn(fm, "isCliInstalledOffLoop").mockResolvedValue(true);
    expect(await fm.startWebDashboardLogin("claude", chat, { skipAuthCheck: true })).toBe("started:claude");
    expect(start).toHaveBeenCalledWith("claude", chat, { skipAuthCheck: true });
  });

  it("the registry's notice is said like a web sign-in's: in General, with the device and the session's short handle", () => {
    const { fm } = makeFleet([]);
    const notify = vi.spyOn(fm, "notifyFleetError").mockImplementation(() => {});
    (fm.webBackendLogins as any).deps.notice({ shown: "claude-code", label: "Chrome on Windows", handle: "0123456789abcdef" });
    expect(notify).toHaveBeenCalledWith(t("login.web_dashboard_notice", "claude-code", "Chrome on Windows", "01234567"), { tone: "info" });
    fm.webBackendLogins.dispose();
  });
});

describe("#2233 part 2: what the dashboard offers to sign in", () => {
  it("Settings' list: each backend's default login as the snapshot has it, then each credential profile an agent uses (once)", () => {
    const { fm } = makeFleet(["claude", "codex"]);
    fm.fleetConfig = { defaults: {}, instances: {
      a: { working_directory: "/w", backend: "claude-code", backend_options: { "claude-code": { credential_profile: "work" } } },
      b: { working_directory: "/w", backend: "claude-code", backend_options: { "claude-code": { credential_profile: "work" } } },
      c: { working_directory: "/w", backend: "codex" },
    } };
    vi.spyOn(fm, "backendAvailabilityRows").mockReturnValue([
      { backend: "claude-code", state: "usable" }, { backend: "codex", state: "not_signed_in" },
      { backend: "antigravity", state: "not_signed_in" }, { backend: "grok", state: "not_installed" }, { backend: "opencode", state: "usable" },
      { backend: "kiro-cli", state: "too_old" },
    ]);
    expect(fm.backendSignInTargets()).toEqual([
      { backend: "claude-code", state: "usable", signIn: true },
      { backend: "codex", state: "not_signed_in", signIn: true },
      { backend: "antigravity", state: "not_signed_in", signIn: false, hostCommand: "agy" },
      { backend: "grok", state: "not_installed", signIn: false, install: BACKEND_INSTALLATION_INFO.grok!.install },
      { backend: "opencode", state: "usable", signIn: false },
      { backend: "kiro-cli", state: "too_old", signIn: false, update: BACKEND_INSTALLATION_INFO["kiro-cli"]!.install },
      { backend: "claude-code", profile: "work", state: "not_signed_in", signIn: true },
    ]);
  });

  it("AGEND-113: Antigravity's default login can be signed in from the dashboard with agy >= 1.5.0 (`agy acp --login`); an older agy keeps 'Sign in on the host' and is told to update; chat's /login stays declined", () => {
    const { fm } = makeFleet([]);
    const rows = (version: string | null, state = "not_signed_in") => {
      vi.spyOn(fm, "backendAvailabilityRows").mockReturnValue([{ backend: "antigravity", state, version }] as never);
      return fm.backendSignInTargets();
    };
    expect(rows("1.5.3")).toEqual([{ backend: "antigravity", state: "not_signed_in", signIn: true }]);
    expect(rows("1.5.0", "usable")).toEqual([{ backend: "antigravity", state: "usable", signIn: true }]);
    const install = BACKEND_INSTALLATION_INFO.antigravity!.install;
    expect(rows("1.4.9")).toEqual([{ backend: "antigravity", state: "not_signed_in", signIn: false, hostCommand: "agy", update: install }]);
    // A version that was not read yet is not "too old": no update hint, and no button either.
    expect(rows(null)).toEqual([{ backend: "antigravity", state: "not_signed_in", signIn: false, hostCommand: "agy" }]);
    expect(rows("1.5.3", "not_installed")).toEqual([{ backend: "antigravity", state: "not_installed", signIn: false, hostCommand: "agy", install }]);
    expect(dashboardSignInSupported("antigravity")).toBe(false);
  });

  it("AGEND-274: a host that cannot read agy's version (no network namespace: Docker, some WSL, macOS) signs it in when the file itself has `acp --login`; a known old version still cannot, and neither can an agy that was not checked", () => {
    const { fm } = makeFleet([]);
    const rows = (over: object) => {
      vi.spyOn(fm, "backendAvailabilityRows").mockReturnValue([{ backend: "antigravity", state: "not_signed_in", version: null, ...over }] as never);
      return fm.backendSignInTargets()[0];
    };
    expect(rows({ structuredLogin: true })).toEqual({ backend: "antigravity", state: "not_signed_in", signIn: true });
    expect(rows({ structuredLogin: false })).toEqual({ backend: "antigravity", state: "not_signed_in", signIn: false, hostCommand: "agy" });
    expect(rows({ structuredLogin: null })).toMatchObject({ signIn: false, hostCommand: "agy" });
    expect(rows({})).toMatchObject({ signIn: false, hostCommand: "agy" });
    expect(rows({ version: "1.4.9", structuredLogin: true })).toMatchObject({ signIn: false, hostCommand: "agy", update: BACKEND_INSTALLATION_INFO.antigravity!.install });
  });

  it("AGEND-274: a named Antigravity account is signed in from the dashboard on the same host (version unknown, the file has the command)", () => {
    const { fm } = makeFleet([]);
    fm.fleetConfig = { defaults: {}, instances: { g: { working_directory: "/w", backend: "antigravity", backend_options: { antigravity: { credential_profile: "work" } } } } };
    const named = (row: object) => {
      vi.spyOn(fm, "backendAvailabilityRows").mockReturnValue([{ backend: "antigravity", state: "not_signed_in", version: null, ...row }] as never);
      return fm.backendSignInTargets().find((t: { profile?: string }) => t.profile === "work")!.signIn;
    };
    expect(named({ structuredLogin: true })).toBe(true);
    expect(named({ structuredLogin: false })).toBe(false);
    expect(named({})).toBe(false);
    expect(named({ state: "not_installed", structuredLogin: true })).toBe(false);
  });


  it("a paused-for-sign-in agent's item names its login when the dashboard can sign it in (claude and, #3212 PR 4, kiro profiles included), else nothing", () => {
    const { fm } = makeFleet([]);
    fm.fleetConfig = { defaults: {}, instances: {
      a: { working_directory: "/w", backend: "claude-code", backend_options: { "claude-code": { credential_profile: "work" } } },
      k: { working_directory: "/w", backend: "kiro-cli", backend_options: { "kiro-cli": { credential_profile: "team" } } },
      g: { working_directory: "/w", backend: "antigravity" },
      x: { working_directory: "/w", backend: "codex" },
    } };
    expect(["a", "k", "g", "x"].map(n => fm.signInFor(n))).toEqual([
      { backend: "claude-code", profile: "work" }, { backend: "kiro-cli", profile: "team" }, null, { backend: "codex" }]);
  });
});
