/**
 * #5741: "Keep connection alive" never renewed the shared Antigravity sign-in while an agent ran on it. Since #5670 each
 * agent's agy home links to the shared token; agy's own renewal renames a new file over that link, so from then on the
 * agent renews its own copy, and keep-alive left the in-use sign-in alone ("its use keeps it renewed") — the shared token
 * (which the usage panel reads) lapsed. On the real FleetManager admission, the real link and the real keep-alive service.
 * Inert: scratch AGEND_HOME and GEMINI_HOME, no daemon process, agy replaced by a stub that writes a fake token file.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("../src/logger.js", async original => {
  const silent: Record<string, unknown> = new Proxy({}, { get: (_t, key) => (key === "child" ? () => silent : key === "level" ? "silent" : () => {}) });
  return { ...await original<typeof import("../src/logger.js")>(), createLogger: () => silent };
});
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const home = mkdtempSync(join(tmpdir(), "agend-5741-home-"));
const gemini = mkdtempSync(join(tmpdir(), "agend-5741-gemini-"));
process.env.AGEND_HOME = home;
process.env.GEMINI_HOME = gemini;
const { FleetManager } = await import("../src/fleet-manager.js");
const { SignInKeepAlive } = await import("../src/signin-keepalive.js");
const { linkAntigravityAuthFile } = await import("../src/backend/antigravity-home.js");
const { readAntigravityStoreMeta } = await import("../src/antigravity-store.js");
const { credentialProfileHome } = await import("../src/backend/credential-profile.js");

const MIN = 60_000, NOW = Date.UTC(2026, 11, 22, 9, 0, 0);
const TOKEN = "antigravity-oauth-token";
/** A fake token file (no real value): only its expiry is read back. */
function tokenFile(path: string, expiresAt: number) {
  writeFileSync(path, JSON.stringify({ token: { token_type: "Bearer", access_token: "fake-at", refresh_token: "fake-rt", expiry: new Date(expiresAt).toISOString() }, auth_method: "oauth" }), { mode: 0o600 });
}
/** What agy 1.6 does when it renews: writes a temp file and renames it over the token path (the link). */
function agyRenewsItsOwnCopy(agyHome: string, expiresAt: number) {
  const tmp = join(agyHome, `${TOKEN}.tmp`);
  tokenFile(tmp, expiresAt);
  renameSync(tmp, join(agyHome, TOKEN));
}

let dir: string, fm: any;
const shared = join(gemini, "antigravity-cli");
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "agend-5741-"));
  mkdirSync(join(dir, "w"));
  mkdirSync(shared, { recursive: true, mode: 0o700 });
  mkdirSync(credentialProfileHome(dir, "antigravity", "work"), { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, "fleet.yaml"), [
    "health_port: 0",
    "instances:",
    `  ag:\n    working_directory: ${join(dir, "w")}\n    backend: antigravity`,
    `  agw:\n    working_directory: ${join(dir, "w")}\n    backend: antigravity\n    backend_options:\n      antigravity:\n        credential_profile: work`,
    `  gpt:\n    working_directory: ${join(dir, "w")}\n    backend: codex`,
  ].join("\n") + "\n");
  fm = new FleetManager(dir);
  const q = () => {}; fm.logger = { info: q, warn: q, error: q, debug: q, trace: q, fatal: q, child: () => fm.logger };
  fm.loadConfig(join(dir, "fleet.yaml"));
});
afterEach(() => { fm.credentialLeases.clear(); fm.daemons?.clear?.(); });
afterAll(() => { for (const d of [dir, home, gemini]) rmSync(d, { recursive: true, force: true }); });

/** The sign-in's saved record (the service's file is shared by these tests: find it by its profile). */
const recordOf = (ka: InstanceType<typeof SignInKeepAlive>, profile: string | null) => ka.list().find(x => x.backend === "antigravity" && x.profile === profile)!.record;
const running = (name: string) => fm.daemons.set(name, { getConfigSnapshot: () => fm.fleetConfig.instances[name] });
function service(folder: (profile: string | null) => string, namedProfile = "work") {
  const models = vi.fn(async (launch: unknown) => {
    tokenFile(join(folder(launch === null ? null : namedProfile), TOKEN), NOW + 60 * MIN);   // agy models renewed the account's own file
    return { code: 0, signedOut: false };
  });
  const runners = { claudeStatus: vi.fn(), claudeFallback: vi.fn(), codexRefresh: vi.fn(), antigravityModels: models };
  const logged: unknown[] = [];
  const ka = new SignInKeepAlive({ dataDir: dir, now: () => NOW, log: (...a) => { logged.push(a); }, homeOf: (_b, p) => folder(p),
    acquire: (b, p) => fm.acquireKeepAliveRun(b, p), changed: () => {}, runners: runners as any });
  return { ka, models, logged };
}

describe("#5741: an Antigravity sign-in its agents use is still renewed", () => {
  it("the agent's link was replaced by agy's own renewal: keep-alive still renews the shared token (and leaves the agent's copy alone)", async () => {
    tokenFile(join(shared, TOKEN), NOW - 2 * 60 * MIN);                      // lapsed: what the usage panel showed
    const agyHome = join(dir, "instances", "ag", "agy-home");
    mkdirSync(agyHome, { recursive: true, mode: 0o700 });
    expect(linkAntigravityAuthFile(agyHome, shared).status).toBe("linked");
    agyRenewsItsOwnCopy(agyHome, NOW + 40 * MIN);
    expect(lstatSync(join(agyHome, TOKEN)).isSymbolicLink()).toBe(false);   // the link is gone until the agent restarts
    const agentCopy = readFileSync(join(agyHome, TOKEN), "utf8");
    running("ag");
    const { ka, models, logged } = service(() => shared);
    expect(ka.set("antigravity", null, true)).toEqual({ ok: true });
    await ka.tick({ only: { backend: "antigravity", profile: null } });
    expect(models).toHaveBeenCalledTimes(1);
    expect(recordOf(ka, null)).toMatchObject({ outcome: "refreshed", expiresAt: NOW + 60 * MIN });
    expect(readAntigravityStoreMeta(shared)).toMatchObject({ state: "ok", expiresAt: NOW + 60 * MIN });
    expect(readFileSync(join(agyHome, TOKEN), "utf8")).toBe(agentCopy);
    expect(JSON.stringify(logged)).not.toMatch(/fake-at|fake-rt/);           // dates only, never a token value
    // The agent's next start links to the renewed shared token again (as today: the replaced copy is set aside).
    expect(linkAntigravityAuthFile(agyHome, shared).status).toBe("recovered_replaced");
    expect(lstatSync(join(agyHome, TOKEN)).isSymbolicLink()).toBe(true);
    expect(realpathSync(join(agyHome, TOKEN))).toBe(realpathSync(join(shared, TOKEN)));
  });
  it("a named account an agent runs on: the same", async () => {
    const work = credentialProfileHome(dir, "antigravity", "work");
    tokenFile(join(work, TOKEN), NOW - MIN);
    running("agw");
    const { ka, models } = service(p => (p === "work" ? work : shared));
    expect(ka.set("antigravity", "work", true)).toEqual({ ok: true });
    await ka.tick({ only: { backend: "antigravity", profile: "work" } });
    expect(models).toHaveBeenCalledTimes(1);
    expect(recordOf(ka, "work")).toMatchObject({ outcome: "refreshed" });
  });
  it("still left alone while an agent is starting on it or a sign-in for it runs; the run holds starts on it until done", async () => {
    const lease = await fm.admitCredentialUse("ag", fm.fleetConfig.instances.ag, "antigravity", () => {});
    expect(fm.acquireKeepAliveRun("antigravity", null)).toBe("in_use");       // starting: it is linking to the shared file now
    lease.published(); running("ag");
    const hold = fm.acquireKeepAliveRun("antigravity", null);                 // running: renewed beside it
    expect(typeof hold).toBe("object");
    let admitted = false;
    const second = fm.admitCredentialUse("ag2", { ...fm.fleetConfig.instances.ag }, "antigravity", () => {}).then((h: any) => { admitted = true; return h; });
    await new Promise(r => setTimeout(r, 20));
    expect(admitted).toBe(false);                                             // a start waits for the renewal
    hold.release();
    (await second)?.release?.();
    lease.release();
  });
  it("an \"in use\" record (an agent was starting, or saved before this fix) is looked at again on the five-minute look even while the token is not due: no stale \"in use\" line", async () => {
    tokenFile(join(shared, TOKEN), NOW + 40 * MIN);                           // valid, not due
    const { ka, models } = service(() => shared);
    expect(ka.set("antigravity", null, true)).toEqual({ ok: true });
    const lease = await fm.admitCredentialUse("ag", fm.fleetConfig.instances.ag, "antigravity", () => {});
    await ka.tick({ only: { backend: "antigravity", profile: null } });
    expect(recordOf(ka, null)).toMatchObject({ outcome: "in_use" });
    lease.published(); running("ag");
    await ka.tick({});
    expect(recordOf(ka, null)).toMatchObject({ outcome: "not_needed", expiresAt: NOW + 40 * MIN });   // admitted, read: still valid
    expect(models).not.toHaveBeenCalled();                                    // not due: no process
    expect(fm.keepAliveRenewing.size).toBe(0);                                // its hold was released
    lease.release();
  });
  it("Codex is unchanged: a sign-in a running agent uses is never refreshed beside it (single-use refresh tokens)", () => {
    running("gpt");
    expect(fm.acquireKeepAliveRun("codex", null)).toBe("in_use");
  });
});

describe("M-5625: ClassicBot and a named Antigravity account", () => {
  const room = "classic-room";
  const backend = "antigravity";
  const profile = "Han";
  const config = { backend, backend_options: { antigravity: { credential_profile: profile } } };
  const file = () => join(dir, "classicBot.yaml");
  const bind = (instance = room) => writeFileSync(file(), [
    "channels:", "  room1:", "    channelId: '1'", "    adapterId: telegram", "    instanceName: " + instance,
    "    backend: antigravity", "    backend_options:", "      antigravity:", "        credential_profile: Han",
  ].join("\n") + "\n");
  afterEach(() => { rmSync(file(), { force: true }); vi.restoreAllMocks(); });

  it.each(["stopped", "running"])("renews the account beside running agents and a %s room", async state => {
    bind();
    const account = credentialProfileHome(dir, backend, profile);
    mkdirSync(account, { recursive: true, mode: 0o700 });
    tokenFile(join(account, TOKEN), NOW - MIN);
    vi.spyOn(fm, "isClassicInstance").mockImplementation(name => name === room);
    const users = state === "running" ? ["one", "two", room] : ["one", "two"];
    for (const name of users) {
      const home = join(fm.getInstanceDir(name), "agy-home");
      mkdirSync(home, { recursive: true, mode: 0o700 });
      linkAntigravityAuthFile(home, account);
      agyRenewsItsOwnCopy(home, NOW + 40 * MIN);
      const lease = await fm.admitCredentialUse(name, config, backend, () => {});
      fm.daemons.set(name, { getConfigSnapshot: () => config });
      lease.published();
    }
    const { ka, models } = service(p => p === profile ? account : shared, profile);
    expect(ka.set(backend, profile, true)).toEqual({ ok: true });
    await ka.tick({ only: { backend, profile } });
    expect(recordOf(ka, profile)).toMatchObject({ outcome: "refreshed", expiresAt: NOW + 60 * MIN });
    expect(models).toHaveBeenCalledWith(expect.objectContaining({ args: ["--app_data_dir", expect.stringContaining(profile)] }), expect.anything(), expect.anything());
    expect(readAntigravityStoreMeta(account)).toMatchObject({ expiresAt: NOW + 60 * MIN });
    for (const name of users) expect(readAntigravityStoreMeta(join(fm.getInstanceDir(name), "agy-home"))).toMatchObject({ expiresAt: NOW + 40 * MIN });
  });

  it("holds a room mid-start and a running room without an isolated home", async () => {
    bind("legacy-room");
    vi.spyOn(fm, "isClassicInstance").mockReturnValue(true);
    const lease = await fm.admitCredentialUse("legacy-room", config, backend, () => {});
    expect(fm.acquireKeepAliveRun(backend, profile)).toBe("in_use");
    fm.daemons.set("legacy-room", { getConfigSnapshot: () => config });
    lease.published();
    expect(fm.acquireKeepAliveRun(backend, profile)).toBe("in_use");
    lease.release();
  });

  it("still holds for an active sign-in, an orphan, or unreadable room configuration", () => {
    bind();
    const original = fm.profileSignInsInstance;
    try {
      fm.profileSignInsInstance = { signingIn: () => true };
      expect(fm.acquireKeepAliveRun(backend, profile)).toBe("in_use");
    } finally { fm.profileSignInsInstance = original; }
    const id = Symbol();
    fm.credentialOrphans.set(id, { key: fm.credentialKey(backend, profile), ended: async () => false });
    try { expect(fm.acquireKeepAliveRun(backend, profile)).toBe("in_use"); }
    finally { fm.credentialOrphans.delete(id); }
    writeFileSync(file(), "channels: []\n");
    expect(fm.acquireKeepAliveRun(backend, profile)).toBe("in_use");
  });
});
