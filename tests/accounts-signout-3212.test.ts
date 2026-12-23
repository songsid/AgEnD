/**
 * #3212 PR 3: Settings → AI accounts & keys → Sign out (accounts-signout.ts), on a real scratch disk with the CLI stood in.
 * - Each CLI's own logout, run as a launch runs it: Claude Code `auth logout`, Codex `logout`, Kiro `logout`, with the
 *   profile's variable (CLAUDE_CONFIG_DIR / CODEX_HOME / XDG_DATA_HOME) for a named account and none for the default;
 *   a CLI with no logout is refused, as is an unconfirmed request, an invalid name, a folder that is not AgEnD's own and
 *   a sign-in running — none of them runs anything. A logout that fails (non-zero, killed, not found) is said.
 * - Claude Code's backups that still name the account: every one in a named profile's folder; in the default sign-in's
 *   folder only the ones this logout wrote. Never a link.
 * - macOS: AgEnD never deletes a Keychain item; one still found after the logout (named profile: the service named after
 *   its folder; default: the unsuffixed one) is reported. Elsewhere the Keychain is never asked.
 * - FleetManager: refused while a sign-in for it runs (case-insensitive, and the window held for its backend); the log
 *   says who signed out which account, then the sign-ins are read again. Remove on macOS runs Claude Code's logout first,
 *   only after every Remove check passed (a refused Remove logs nobody out), and reports an item left.
 * - The route: the local admin session only; strict body ({ profile, confirm: true }).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer, request, type Server } from "node:http";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { signOutAccount, removeClaudeBackups, SIGN_OUT, CLAUDE_DEFAULT_KEYCHAIN_SERVICE } from "../src/accounts-signout.js";
import { claudeKeychainService } from "../src/backend/claude-code.js";
import { credentialProfileHome } from "../src/backend/credential-profile.js";
import { WebSessionStore, csrfTokenFor, tokenEpoch } from "../src/web-session.js";
import { handleWebRequest, type WebApiContext } from "../src/web-api.js";
import { FleetManager } from "../src/fleet-manager.js";
import { LoginWindowLock } from "../src/login-window-lock.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const scratch = () => { const d = mkdtempSync(join(tmpdir(), "agend-signout-")); dirs.push(d); return d; };
const fsMine = { uid: process.getuid!(), defaultHome: () => null };
function profileDir(backend = "claude-code", name = "work") {
  const data = scratch(), home = join(data, "credential-profiles", backend, name);
  mkdirSync(home, { recursive: true });
  return { data, home };
}
function runner(code: number | null = 0, onRun?: () => void) {
  const runs: Array<{ binary: string; args: readonly string[]; env: NodeJS.ProcessEnv }> = [];
  return { runs, run: async (binary: string, args: readonly string[], env: NodeJS.ProcessEnv) => { runs.push({ binary, args, env }); onRun?.(); return { code }; } };
}
const noKeychain = async () => { throw new Error("the Keychain is asked only on macOS"); };

describe("Sign out: refusals run nothing", () => {
  it("a CLI with no logout, no confirmation, an invalid name, a folder that isn't AgEnD's own, a sign-in running", async () => {
    const { data } = profileDir();
    const r = runner();
    const go = (over: Record<string, unknown>) => signOutAccount(data, { backend: "claude-code", profile: "work", confirm: true, signingIn: false, ...over } as any, { run: r.run, keychainHas: noKeychain, platform: "linux", fs: fsMine });
    for (const backend of ["grok", "opencode", "muse", "nope", "__proto__"]) expect(await go({ backend }), backend).toEqual({ ok: false, error: "unsupported" });
    for (const confirm of [false, "yes", 1, undefined]) expect(await go({ confirm }), String(confirm)).toEqual({ ok: false, error: "confirm" });
    for (const profile of ["../x", "CON", "a.", ""]) expect(await go({ profile }), profile).toEqual({ ok: false, error: "name" });
    expect(await go({ profile: "missing" })).toEqual({ ok: false, error: "missing" });
    expect(await go({ signingIn: true })).toEqual({ ok: false, error: "signing_in" });
    const other = scratch(); mkdirSync(join(other, "x"), { recursive: true });
    const linked = scratch(); mkdirSync(join(linked, "credential-profiles", "claude-code"), { recursive: true });
    symlinkSync(join(other, "x"), join(linked, "credential-profiles", "claude-code", "work"));
    expect(await signOutAccount(linked, { backend: "claude-code", profile: "work", confirm: true, signingIn: false }, { run: r.run, keychainHas: noKeychain, platform: "linux", fs: fsMine })).toEqual({ ok: false, error: "unsafe" });
    expect(r.runs).toEqual([]);
  });
});

describe("Sign out: each CLI's own logout, with the account's variable", () => {
  it("named accounts: claude auth logout / codex logout / kiro-cli logout, each with its profile's folder", async () => {
    for (const [backend, variable] of [["claude-code", "CLAUDE_CONFIG_DIR"], ["codex", "CODEX_HOME"], ["kiro-cli", "XDG_DATA_HOME"]] as const) {
      const { data } = profileDir(backend);
      const r = runner();
      expect(await signOutAccount(data, { backend, profile: "work", confirm: true, signingIn: false }, { run: r.run, keychainHas: noKeychain, platform: "linux", env: { PATH: "/bin" }, fs: fsMine })).toEqual({ ok: true });
      expect(r.runs.map((x) => [x.binary, x.args, x.env[variable], x.env.PATH])).toEqual([[SIGN_OUT[backend]!.binary, SIGN_OUT[backend]!.args, credentialProfileHome(data, backend, "work"), "/bin"]]);
    }
    expect(SIGN_OUT["claude-code"]).toEqual({ binary: "claude", args: ["auth", "logout"] });
    expect([SIGN_OUT.codex!.args, SIGN_OUT["kiro-cli"]!.args]).toEqual([["logout"], ["logout"]]);
  });
  it("the default sign-in: the fleet's own environment, no profile variable added", async () => {
    const data = scratch(), r = runner();
    expect(await signOutAccount(data, { backend: "codex", profile: null, confirm: true, signingIn: false }, { run: r.run, keychainHas: noKeychain, platform: "linux", env: { PATH: "/bin" }, fs: fsMine })).toEqual({ ok: true });
    expect(r.runs[0]!.env).toEqual({ PATH: "/bin" });
  });
  it("a logout that fails — non-zero, killed, not found, throws — is said", async () => {
    for (const run of [runner(1).run, runner(null).run, async () => { throw new Error("spawn ENOENT"); }]) {
      const { data } = profileDir("codex");
      expect(await signOutAccount(data, { backend: "codex", profile: "work", confirm: true, signingIn: false }, { run, keychainHas: noKeychain, platform: "linux", fs: fsMine })).toEqual({ ok: false, error: "failed" });
    }
  });
});

describe("Claude Code's backups that still name the account", () => {
  it("named profile: every .claude.json backup goes; a link is never followed; other files stay", async () => {
    const { data, home } = profileDir();
    const backups = join(home, "backups"); mkdirSync(backups);
    const outside = scratch(); writeFileSync(join(outside, "keep"), "x");
    writeFileSync(join(backups, ".claude.json.backup.1"), "{}"); writeFileSync(join(backups, ".claude.json.backup.2"), "{}");
    writeFileSync(join(backups, "notes.txt"), "mine"); symlinkSync(join(outside, "keep"), join(backups, ".claude.json.backup.link"));
    const r = runner(0, () => writeFileSync(join(backups, ".claude.json.backup.3"), "{\"oauthAccount\":{}}"));
    expect(await signOutAccount(data, { backend: "claude-code", profile: "work", confirm: true, signingIn: false }, { run: r.run, keychainHas: noKeychain, platform: "linux", fs: fsMine })).toEqual({ ok: true });
    expect(readdirSync(backups).sort()).toEqual([".claude.json.backup.link", "notes.txt"]);
    expect(existsSync(join(outside, "keep"))).toBe(true);
  });
  it("the default sign-in's folder: only the backups this logout wrote (older ones are the person's own)", async () => {
    const cfg = scratch(), backups = join(cfg, "backups"); mkdirSync(backups);
    writeFileSync(join(backups, ".claude.json.backup.old"), "{}");
    const past = new Date(Date.now() - 3_600_000); utimesSync(join(backups, ".claude.json.backup.old"), past, past);
    const saved = process.env.CLAUDE_CONFIG_DIR; process.env.CLAUDE_CONFIG_DIR = cfg;
    try {
      const r = runner(0, () => writeFileSync(join(backups, ".claude.json.backup.new"), "{}"));
      expect(await signOutAccount(scratch(), { backend: "claude-code", profile: null, confirm: true, signingIn: false }, { run: r.run, keychainHas: noKeychain, platform: "linux", fs: fsMine })).toEqual({ ok: true });
      expect(readdirSync(backups)).toEqual([".claude.json.backup.old"]);
    } finally { if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = saved; }
  });
  it("removeClaudeBackups: no backups folder, or a linked one, removes nothing", () => {
    const cfg = scratch(), outside = scratch(); writeFileSync(join(outside, ".claude.json.backup.1"), "{}");
    expect(removeClaudeBackups(cfg, { all: true })).toBe(0);
    symlinkSync(outside, join(cfg, "backups"));
    expect(removeClaudeBackups(cfg, { all: true })).toBe(0);
    expect(existsSync(join(outside, ".claude.json.backup.1"))).toBe(true);
  });
});

describe("macOS Keychain: never deleted by AgEnD, reported when one is left", () => {
  it("named profile: the service named after its folder; default: the unsuffixed one; elsewhere never asked", async () => {
    const { data, home } = profileDir();
    const asked: string[] = [];
    const has = (left: boolean) => async (service: string) => { asked.push(service); return left; };
    expect(await signOutAccount(data, { backend: "claude-code", profile: "work", confirm: true, signingIn: false }, { run: runner().run, keychainHas: has(false), platform: "darwin", fs: fsMine })).toEqual({ ok: true });
    expect(await signOutAccount(data, { backend: "claude-code", profile: "work", confirm: true, signingIn: false }, { run: runner().run, keychainHas: has(true), platform: "darwin", fs: fsMine })).toEqual({ ok: true, keychainLeft: true });
    expect(await signOutAccount(data, { backend: "claude-code", profile: null, confirm: true, signingIn: false }, { run: runner().run, keychainHas: has(true), platform: "darwin", fs: fsMine })).toEqual({ ok: true, keychainLeft: true });
    expect(asked).toEqual([claudeKeychainService(home), claudeKeychainService(home), CLAUDE_DEFAULT_KEYCHAIN_SERVICE]);
    expect(claudeKeychainService(home)).toMatch(/^Claude Code-credentials-[0-9a-f]{8}$/);
    expect(await signOutAccount(data, { backend: "codex", profile: null, confirm: true, signingIn: false }, { run: runner().run, keychainHas: noKeychain, platform: "darwin", fs: fsMine })).toEqual({ ok: true });
  });
});

describe("FleetManager", () => {
  const signOut = (fm: any, ...a: unknown[]): Promise<any> => (FleetManager.prototype as any).signOutAccount.call(fm, ...a);
  const remove = (fm: any, ...a: unknown[]): Promise<any> => (FleetManager.prototype as any).removeAccountProfile.call(fm, ...a);
  const self = (data: string, over: Record<string, unknown> = {}) => {
    const info = vi.fn(), events: unknown[] = [];
    return { info, events, fm: <any>{
      dataDir: data, logger: { info, debug: vi.fn() }, fleetConfig: { defaults: {}, instances: {} }, sseClients: new Set(),
      accountUses: () => ({ agents: [], classic: [], fleetDefaults: new Map() }),
      loginWindow: new LoginWindowLock(), loginController: { signingIn: () => false, activeBackend: null },
      removalRequest: (FleetManager.prototype as any).removalRequest,
      withAccountWriter: (FleetManager.prototype as any).withAccountWriter, accountWriters: new Set(),
      forgetSignInIdentities: () => events.push("forget"), backendAvailability: { refresh: async (b: string[]) => { events.push(["refresh", b]); } },
      accountSignOutDeps: { platform: "linux", run: runner().run, keychainHas: noKeychain }, ...over,
    } };
  };
  it("signs out, logs who signed out which account (no path), reads the sign-ins again", async () => {
    const { data } = profileDir();
    const s = self(data);
    expect(await signOut(s.fm, "claude-code", "work", true, "Firefox on Linux")).toEqual({ ok: true });
    expect(s.info).toHaveBeenCalledWith({ backend: "claude-code", profile: "work", by: "Firefox on Linux" }, "Account signed out from Settings → AI accounts & keys");
    expect(JSON.stringify(s.info.mock.calls)).not.toContain(data);
    expect(s.events).toEqual(["forget", ["refresh", ["claude-code"]]]);
    expect(await signOut(s.fm, "claude-code", null, true, "x")).toEqual({ ok: true });
    expect(s.info).toHaveBeenLastCalledWith({ backend: "claude-code", profile: "(default)", by: "x" }, "Account signed out from Settings → AI accounts & keys");
  });
  it("refused while a sign-in for it runs: the controller (any letter case), or the window held for its backend", async () => {
    const { data } = profileDir();
    const r = runner();
    const s = self(data, { loginController: { signingIn: (b: string, p: string | null) => b === "claude-code" && (p ?? "").toLowerCase() === "work", activeBackend: "claude-code" },
      accountSignOutDeps: { platform: "linux", run: r.run, keychainHas: noKeychain } });
    expect(await signOut(s.fm, "claude-code", "work", true, "x")).toEqual({ ok: false, error: "signing_in" });
    s.fm.loginController = { signingIn: () => false, activeBackend: null };
    const held = s.fm.loginWindow.tryClaim("web", "claude-code");         // a sign-in or install holds its backend's window
    expect(await signOut(s.fm, "claude-code", "work", true, "x")).toEqual({ ok: false, error: "signing_in" });
    s.fm.loginWindow.release(held);
    expect(r.runs).toEqual([]);
    // AGEND-203: another backend's window does not hold this logout up.
    const elsewhere = s.fm.loginWindow.tryClaim("web", "codex");
    expect(await signOut(s.fm, "claude-code", "work", true, "x")).toEqual({ ok: true });
    s.fm.loginWindow.release(elsewhere);
  });
  it("Remove on macOS: Claude Code's own logout first — only once every Remove check passed; an item left is reported", async () => {
    const { data, home } = profileDir("claude-code", "spare");
    const r = runner();
    const s = self(data, { accountSignOutDeps: { platform: "darwin", run: r.run, keychainHas: async () => true },
      accountUses: () => ({ agents: [{ name: "dev", backend: "claude-code", profile: "spare" }], classic: [], fleetDefaults: new Map() }) });
    expect((await remove(s.fm, "claude-code", "spare", "spare", "x")).error).toBe("in_use");
    expect(await remove(s.fm, "claude-code", "spare", "wrong", "x")).toEqual({ ok: false, error: "confirm" });
    expect([r.runs.length, existsSync(home)]).toEqual([0, true]);               // a refused Remove logs nobody out
    s.fm.accountUses = () => ({ agents: [], classic: [], fleetDefaults: new Map() });
    expect(await remove(s.fm, "claude-code", "spare", "spare", "x")).toEqual({ ok: true, keychainLeft: true });
    expect(r.runs.map((x) => [x.binary, x.args, x.env.CLAUDE_CONFIG_DIR])).toEqual([["claude", ["auth", "logout"], credentialProfileHome(data, "claude-code", "spare")]]);
    expect(existsSync(home)).toBe(false);
  });
  it("Remove on macOS: a logout that fails deletes nothing; elsewhere no logout runs", async () => {
    const { data, home } = profileDir("claude-code", "spare");
    const failing = self(data, { accountSignOutDeps: { platform: "darwin", run: runner(1).run, keychainHas: noKeychain } });
    expect(await remove(failing.fm, "claude-code", "spare", "spare", "x")).toEqual({ ok: false, error: "failed" });
    expect(existsSync(home)).toBe(true);
    const r = runner();
    const linux = self(data, { accountSignOutDeps: { platform: "linux", run: r.run, keychainHas: noKeychain } });
    expect(await remove(linux.fm, "claude-code", "spare", "spare", "x")).toEqual({ ok: true });
    expect(r.runs).toEqual([]);
  });
});

describe("the route", () => {
  const servers: Server[] = [];
  afterEach(async () => { for (const s of servers.splice(0)) await new Promise<void>(r => s.close(() => r())); });
  it("the local admin session only; { profile, confirm: true }; refusals keep their code; an item left is said", async () => {
    const token = "signout-scratch-token", sessions = new WebSessionStore({});
    const out = vi.fn(async (_b: string, _p: unknown, _c: unknown, _by: string) => ({ ok: true } as any));
    const ctx = { webToken: token, webSessions: sessions, signOutAccount: out } as unknown as WebApiContext;
    const server = createServer((req, res) => { if (!handleWebRequest(req, res, new URL(req.url!, "http://localhost"), ctx)) { res.writeHead(404); res.end(); } });
    servers.push(server); await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const as = (tier: "admin" | "read") => { const m = sessions.create({ tier, surface: "local", label: "Firefox", tokenEpoch: tokenEpoch(token) });
      return { cookie: `agend_session=${m.sessionId}`, origin, "x-agend-csrf": csrfTokenFor(m.sessionId), "content-type": "application/json" } as Record<string, string>; };
    const call = (headers: Record<string, string>, body: unknown, path = "/ui/accounts/claude-code/signout") => new Promise<{ status: number; body: any }>((resolve, reject) => {
      const data = Buffer.from(JSON.stringify(body));
      const r = request(`${origin}${path}`, { method: "POST", headers: { ...headers, "content-length": String(data.length) } }, res => {
        const c: Buffer[] = []; res.on("data", x => c.push(x)); res.on("end", () => { const raw = Buffer.concat(c).toString(); resolve({ status: res.statusCode!, body: raw ? JSON.parse(raw) : null }); });
      }); r.on("error", reject); r.end(data);
    });
    expect((await call(as("read"), { profile: "work", confirm: true })).status).toBe(403);
    expect((await call(as("admin"), { profile: "work", confirm: false })).status).toBe(400);
    expect((await call(as("admin"), { profile: "work" })).status).toBe(400);
    expect(out).not.toHaveBeenCalled();
    expect(await call(as("admin"), { profile: "work", confirm: true })).toEqual({ status: 200, body: { signedOut: "work" } });
    expect(out).toHaveBeenLastCalledWith("claude-code", "work", true, "Firefox");
    out.mockResolvedValueOnce({ ok: true, keychainLeft: true });
    expect(await call(as("admin"), { profile: null, confirm: true })).toEqual({ status: 200, body: { signedOut: null, keychainLeft: true } });
    for (const [error, status] of [["unsupported", 400], ["signing_in", 409], ["failed", 500], ["missing", 404]] as const) {
      out.mockResolvedValueOnce({ ok: false, error });
      expect(await call(as("admin"), { profile: "work", confirm: true }), error).toEqual({ status, body: { error } });
    }
  });
});

describe("#3305 review: what can change while a logout runs", () => {
  const deferred = () => { let release!: () => void; const p = new Promise<void>((r) => { release = r; }); return { p, release }; };
  /** A logout held until released; `during` runs once it has started. */
  const held = (during: () => void | Promise<void>, code: number | null = 0) => {
    const gate = deferred(); let started!: () => void; const began = new Promise<void>((r) => { started = r; });
    return { gate, began, run: async () => { started(); await gate.p; return { code }; }, during };
  };
  it("P1: a profile folder swapped for a link (or another folder) during the logout is refused, and nothing outside is touched", async () => {
    for (const swap of ["link", "folder"] as const) {
      const { data, home } = profileDir();
      const outside = scratch(); mkdirSync(join(outside, "backups")); writeFileSync(join(outside, "backups", ".claude.json.backup.123"), "{}");
      const h = held(() => {});
      const p = signOutAccount(data, { backend: "claude-code", profile: "work", confirm: true, signingIn: false }, { run: h.run, keychainHas: noKeychain, platform: "linux", fs: fsMine });
      await h.began;
      renameSync(home, home + ".aside");
      if (swap === "link") symlinkSync(outside, home); else { mkdirSync(join(home, "backups"), { recursive: true }); writeFileSync(join(home, "backups", ".claude.json.backup.9"), "{}"); }
      h.gate.release();
      expect(await p, swap).toEqual({ ok: false, error: "unsafe" });
      expect(existsSync(join(outside, "backups", ".claude.json.backup.123")), swap).toBe(true);
      if (swap === "folder") expect(existsSync(join(home, "backups", ".claude.json.backup.9"))).toBe(true);
    }
  });
  it("P2-4: a backup that was in the default folder before the logout stays, however recent; only the new one goes", async () => {
    const cfg = scratch(), backups = join(cfg, "backups"); mkdirSync(backups);
    writeFileSync(join(backups, ".claude.json.backup.recent"), "{}");          // written a moment before: still the person's
    const saved = process.env.CLAUDE_CONFIG_DIR; process.env.CLAUDE_CONFIG_DIR = cfg;
    try {
      expect(await signOutAccount(scratch(), { backend: "claude-code", profile: null, confirm: true, signingIn: false }, { run: runner().run, keychainHas: noKeychain, platform: "linux", fs: fsMine })).toEqual({ ok: true });
      expect(readdirSync(backups)).toEqual([".claude.json.backup.recent"]);    // a logout that wrote nothing deletes nothing
      const r = runner(0, () => writeFileSync(join(backups, ".claude.json.backup.new"), "{}"));
      await signOutAccount(scratch(), { backend: "claude-code", profile: null, confirm: true, signingIn: false }, { run: r.run, keychainHas: noKeychain, platform: "linux", fs: fsMine });
      expect(readdirSync(backups)).toEqual([".claude.json.backup.recent"]);
    } finally { if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = saved; }
  });

  const fmSelf = (data: string, run: any, platform = "darwin") => ({
    dataDir: data, logger: { info: vi.fn(), debug: vi.fn() }, fleetConfig: { defaults: {}, instances: {} }, sseClients: new Set(),
    accountUses: () => ({ agents: [] as any[], classic: [], fleetDefaults: new Map() }),
    loginWindow: new LoginWindowLock(), loginController: { signingIn: () => false, activeBackend: null } as any,
    removalRequest: (FleetManager.prototype as any).removalRequest,
    withAccountWriter: (FleetManager.prototype as any).withAccountWriter, accountWriters: new Set(),
    reopenLoginWindow: (FleetManager.prototype as any).reopenLoginWindow, loginReopenGen: 0, structuredLoginCleanupFailed: false,
    forgetSignInIdentities: () => {}, backendAvailability: { refresh: async () => {} },
    accountSignOutDeps: { platform, run, keychainHas: async () => false },
  } as any);
  const remove = (fm: any, ...a: unknown[]): Promise<any> => (FleetManager.prototype as any).removeAccountProfile.call(fm, ...a);
  const signOut = (fm: any, ...a: unknown[]): Promise<any> => (FleetManager.prototype as any).signOutAccount.call(fm, ...a);
  it("P2-2: Remove on macOS proves it all again after the logout — a new user, a sign-in, unreadable rooms, another folder: kept", async () => {
    const cases: Array<[string, (fm: any, data: string, home: string) => void, unknown]> = [
      ["a new user", (fm) => { fm.accountUses = () => ({ agents: [{ name: "late", backend: "claude-code", profile: "spare" }], classic: [], fleetDefaults: new Map() }); }, "in_use"],
      ["a sign-in", (fm) => { fm.loginController = { signingIn: (_b: string, p: string) => p === "spare", activeBackend: "claude-code" }; }, "signing_in"],
      ["unreadable rooms", (_fm, data) => { writeFileSync(join(data, "classicBot.yaml"), "channels: [1]\n"); }, "users_unknown"],
      ["another folder", (_fm, _d, home) => { renameSync(home, home + ".aside"); mkdirSync(home); }, "unsafe"],
    ];
    for (const [what, change, error] of cases) {
      const { data, home } = profileDir("claude-code", "spare");
      let fm: any;
      const h = held(() => {});
      fm = fmSelf(data, h.run);
      const p = remove(fm, "claude-code", "spare", "spare", "x");
      await h.began; change(fm, data, home); h.gate.release();
      expect((await p).error, what).toBe(error);
      expect(existsSync(home), what).toBe(true);
    }
    const { data, home } = profileDir("claude-code", "spare");                // control: nothing changed
    expect(await remove(fmSelf(data, runner().run), "claude-code", "spare", "spare", "x")).toEqual({ ok: true });
    expect(existsSync(home)).toBe(false);
  });
  it("P2-3: a logout holds the login window until its cleanup is done — no sign-in or second logout meanwhile, either order", async () => {
    const { data } = profileDir();
    const h = held(() => {});
    const fm = fmSelf(data, h.run, "linux");
    const p = signOut(fm, "claude-code", "work", true, "x");
    await h.began;
    expect(fm.loginWindow.tryClaim("web", "claude-code"), "a sign-in can't start").toBe(null);
    expect(await signOut(fm, "claude-code", null, true, "x"), "nor a second logout of the same backend").toEqual({ ok: false, error: "signing_in" });
    h.gate.release(); expect(await p).toEqual({ ok: true });
    const after = fm.loginWindow.tryClaim("web", "claude-code");
    expect(after, "released once done").not.toBe(null);
    const r = runner(); fm.accountSignOutDeps = { platform: "linux", run: r.run, keychainHas: noKeychain };
    expect(await signOut(fm, "claude-code", "work", true, "x"), "a sign-in first refuses the logout").toEqual({ ok: false, error: "signing_in" });
    expect(r.runs).toEqual([]);
    fm.loginWindow.release(after);
    fm.accountSignOutDeps = { platform: "linux", run: async () => { throw new Error("boom"); }, keychainHas: noKeychain };
    expect(await signOut(fm, "claude-code", "work", true, "x")).toEqual({ ok: false, error: "failed" });
    expect(fm.loginWindow.tryClaim("web", "claude-code"), "released after an error too").not.toBe(null);
  });
});

describe("#3305 review r1 remainders", () => {
  const deferred = () => { let release!: () => void; const p = new Promise<void>((r) => { release = r; }); return { p, release }; };
  const fmSelf = (data: string, run: any) => ({
    dataDir: data, logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() }, fleetConfig: { defaults: {}, instances: {} }, sseClients: new Set(),
    accountUses: () => ({ agents: [] as any[], classic: [], fleetDefaults: new Map() }),
    loginWindow: new LoginWindowLock(), loginController: { signingIn: () => false, activeBackend: null } as any,
    removalRequest: (FleetManager.prototype as any).removalRequest,
    withAccountWriter: (FleetManager.prototype as any).withAccountWriter, accountWriters: new Set(),
    reopenLoginWindow: (FleetManager.prototype as any).reopenLoginWindow, loginReopenGen: 0, structuredLoginCleanupFailed: false,
    forgetSignInIdentities: () => {}, backendAvailability: { refresh: async () => {} },
    accountSignOutDeps: { platform: "linux", run, keychainHas: noKeychain },
  } as any);
  const signOut = (fm: any, ...a: unknown[]): Promise<any> => (FleetManager.prototype as any).signOutAccount.call(fm, ...a);

  it("P1: the default folder swapped for a link during the logout — refused, the other folder's backups kept", async () => {
    const parent = scratch(), cfg = join(parent, "claude"); mkdirSync(join(cfg, "backups"), { recursive: true });
    const other = scratch(); mkdirSync(join(other, "backups")); writeFileSync(join(other, "backups", ".claude.json.backup.77"), "{}");
    const saved = process.env.CLAUDE_CONFIG_DIR; process.env.CLAUDE_CONFIG_DIR = cfg;
    try {
      const gate = deferred(); let began!: () => void; const started = new Promise<void>((r) => { began = r; });
      const run = async () => { began(); await gate.p; return { code: 0 }; };
      const p = signOutAccount(scratch(), { backend: "claude-code", profile: null, confirm: true, signingIn: false }, { run, keychainHas: noKeychain, platform: "linux", fs: fsMine });
      await started; renameSync(cfg, cfg + ".aside"); symlinkSync(other, cfg); gate.release();
      expect(await p).toEqual({ ok: false, error: "unsafe" });
      expect(existsSync(join(other, "backups", ".claude.json.backup.77"))).toBe(true);
    } finally { if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = saved; }
  });
  it("P2-3: a logout whose window was closed and reopened meanwhile cleans nothing and is not a success; the new owner is untouched", async () => {
    const { data, home } = profileDir();
    const gate = deferred(); let began!: () => void; const started = new Promise<void>((r) => { began = r; });
    let ended!: () => void; const gone = new Promise<void>((r) => { ended = r; });
    const fm = fmSelf(data, async () => { began(); await gate.p; return { code: 0, gone }; });
    const p = signOut(fm, "claude-code", "work", true, "x");
    await started;
    fm.loginWindow.close();                                                  // the fleet stops …
    fm.reopenLoginWindow();                                                  // … and starts again while the old logout's CLI runs
    expect(fm.loginWindow.tryClaim("web", "claude-code"), "no new sign-in while the old logout's CLI is alive").toBe(null);
    mkdirSync(join(home, "backups")); writeFileSync(join(home, "backups", ".claude.json.backup.new-owner"), "{}");
    gate.release();
    expect(await p).toEqual({ ok: false, error: "failed" });
    expect(existsSync(join(home, "backups", ".claude.json.backup.new-owner")), "nothing cleaned after losing the writer").toBe(true);
    ended(); await new Promise((r) => setTimeout(r, 5));
    const fresh = fm.loginWindow.tryClaim("web", "claude-code");
    expect(fresh, "admission reopens once the old CLI is gone").not.toBe(null);
  });
  it("P2-5: a child whose end is unknown keeps sign-in closed after the failed answer; its exit reopens it; a confirmed exit releases at once", async () => {
    const { data } = profileDir();
    let ended!: () => void; const gone = new Promise<void>((r) => { ended = r; });
    const fm = fmSelf(data, async () => ({ code: null, timedOut: true, gone }));
    expect(await signOut(fm, "claude-code", "work", true, "x")).toEqual({ ok: false, error: "failed" });
    expect(fm.loginWindow.tryClaim("web", "claude-code"), "held while the child may still write").toBe(null);
    ended(); await new Promise((r) => setTimeout(r, 5));
    const after = fm.loginWindow.tryClaim("web", "claude-code"); expect(after).not.toBe(null); fm.loginWindow.release(after);
    const ok = fmSelf(data, async () => ({ code: 0, gone: Promise.resolve() }));
    expect(await signOut(ok, "claude-code", "work", true, "x")).toEqual({ ok: true });
    await new Promise((r) => setTimeout(r, 5));
    expect(ok.loginWindow.tryClaim("web", "codex"), "a confirmed end releases").not.toBe(null);
  });
});

describe("#3305 review r2 remainders", () => {
  const deferred = () => { let release!: () => void; const p = new Promise<void>((r) => { release = r; }); return { p, release }; };
  it("P1: backups that could not be listed before the logout are unknown, not none — nothing is deleted", async () => {
    const cfg = scratch(), backups = join(cfg, "backups"); mkdirSync(backups);
    writeFileSync(join(backups, ".claude.json.backup.personal"), "{}");
    chmodSync(backups, 0o000);                                              // unreadable when the snapshot is taken
    const saved = process.env.CLAUDE_CONFIG_DIR; process.env.CLAUDE_CONFIG_DIR = cfg;
    try {
      const run = async () => { chmodSync(backups, 0o755); return { code: 0 }; };   // readable again by the cleanup
      expect(await signOutAccount(scratch(), { backend: "claude-code", profile: null, confirm: true, signingIn: false }, { run, keychainHas: noKeychain, platform: "linux", fs: fsMine })).toEqual({ ok: true });
      expect(readdirSync(backups)).toEqual([".claude.json.backup.personal"]);
    } finally { chmodSync(backups, 0o755); if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = saved; }
  });
  it("P2-3: a newer stop cancels a reopen still waiting for an old logout's CLI", async () => {
    const { data } = profileDir();
    let ended!: () => void; const gone = new Promise<void>((r) => { ended = r; });
    const fm: any = {
      dataDir: data, logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() }, eventLog: null, fleetConfig: { defaults: {}, instances: {} }, sseClients: new Set(),
      loginWindow: new LoginWindowLock(), loginController: { signingIn: () => false, activeBackend: null, shutdown: async () => {} },
      withAccountWriter: (FleetManager.prototype as any).withAccountWriter, accountWriters: new Set(),
      reopenLoginWindow: (FleetManager.prototype as any).reopenLoginWindow, loginReopenGen: 0, structuredLoginCleanupFailed: false,
      forgetSignInIdentities: () => {}, backendAvailability: { refresh: async () => {} },
      accountSignOutDeps: { platform: "linux", run: async () => ({ code: null, timedOut: true, gone }), keychainHas: noKeychain },
    };
    await (FleetManager.prototype as any).signOutAccount.call(fm, "claude-code", "work", true, "x");   // its CLI's end is unknown
    fm.loginWindow.close(); fm.reopenLoginWindow();                            // stop, start: the reopen waits
    const stopping = (FleetManager.prototype as any).shutdownLoginWindows.call(fm);   // a newer stop
    ended(); await stopping; await new Promise((r) => setTimeout(r, 5));
    expect(fm.loginWindow.tryClaim("web", "claude-code"), "the old reopen does not open a stopped fleet").toBe(null);
    fm.reopenLoginWindow();                                                    // the next start reopens at once (nothing pending)
    expect(fm.loginWindow.tryClaim("web", "claude-code")).not.toBe(null);
  });
});
