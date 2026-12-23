/**
 * #5669 (M-4973): Antigravity account switch keeps the conversation by using
 * a per-agent `<instanceDir>/agy-home` folder and symlinking only
 * `antigravity-oauth-token` to the active account's file (like Codex `auth.json`),
 * resuming with `--conversation <id>`.
 */
import Database from "better-sqlite3";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearAntigravityAgentTokenCopies, signOutAccount } from "../src/accounts-signout.js";
import { readAntigravityIdentityIn } from "../src/antigravity-identity.js";
import { antigravityStoreHasLogin, readAntigravityStoreMeta } from "../src/antigravity-store.js";
import { AntigravityBackend } from "../src/backend/antigravity.js";
import { FleetManager } from "../src/fleet-manager.js";
import { LoginWindowLock } from "../src/login-window-lock.js";
import {
  AGY_LAUNCH_ID_ENV,
  AGY_MIGRATION_MARKER,
  AGY_STATUSLINE_DATA_FILE,
  agyConversationDbExists,
  antigravityAgentConversationsDir,
  antigravityAgentHome,
  consumeAgyMigrationHandover,
  ensureAntigravityAgentHome,
  linkAntigravityAuthFile,
  migrateLegacyAntigravityConversation,
  readRecordedAgyConversationId,
  writeAgyStatusLineScript,
} from "../src/backend/antigravity-home.js";
import { credentialProfileHome, credentialSwitchStartsFresh } from "../src/backend/credential-profile.js";

const dirs: string[] = [];
const scratch = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "agend-5669-")));
  dirs.push(d);
  return d;
};
const savedEnv = { gemini: process.env.GEMINI_HOME, agend: process.env.AGEND_HOME };
afterEach(() => {
  for (const d of dirs.splice(0)) {
    // Restore perms on any read-only dirs created by tests before cleanup
    try {
      const restore = (p: string) => {
        try { chmodSync(p, 0o700); } catch { /* ignore */ }
        try {
          for (const e of readdirSync(p, { withFileTypes: true })) {
            if (e.isDirectory() && !e.isSymbolicLink()) restore(join(p, e.name));
          }
        } catch { /* ignore */ }
      };
      restore(d);
    } catch { /* ignore */ }
    rmSync(d, { recursive: true, force: true });
  }
  if (savedEnv.gemini === undefined) delete process.env.GEMINI_HOME; else process.env.GEMINI_HOME = savedEnv.gemini;
  if (savedEnv.agend === undefined) delete process.env.AGEND_HOME; else process.env.AGEND_HOME = savedEnv.agend;
});

type PB = Array<[number, number | string | PB]>;
const varint = (n: number): number[] => { const out: number[] = []; do { let b = n % 128; n = Math.floor(n / 128); if (n) b |= 0x80; out.push(b); } while (n); return out; };
const pb = (fields: PB): Buffer => Buffer.from(fields.flatMap(([n, v]) => {
  if (typeof v === "number") return [...varint(n * 8), ...varint(v)];
  const body = typeof v === "string" ? Buffer.from(v) : pb(v);
  return [...varint(n * 8 + 2), ...varint(body.length), ...body];
}));
const ts = (ms: number): PB => [[1, Math.floor(ms / 1000)], [2, (ms % 1000) * 1e6]];

function makeConvDb(
  convDir: string,
  id: string,
  workspace: string,
  createdMs: number,
  opts: { wal?: boolean; stepText?: string } = {},
): string {
  mkdirSync(convDir, { recursive: true });
  const dbPath = join(convDir, `${id}.db`);
  const db = new Database(dbPath);
  if (opts.wal) db.pragma("journal_mode = WAL");
  db.exec(`
    CREATE TABLE trajectory_meta (trajectory_id TEXT PRIMARY KEY, cascade_id TEXT);
    CREATE TABLE trajectory_metadata_blob (id TEXT PRIMARY KEY, data BLOB);
    CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB, step_payload BLOB);
  `);
  db.prepare("INSERT INTO trajectory_meta VALUES (?, ?)").run(`traj-${id}`, id);
  db.prepare("INSERT INTO trajectory_metadata_blob VALUES ('main', ?)").run(
    pb([[1, [[1, pathToFileURL(workspace).href]]], [2, ts(createdMs)]]),
  );
  db.prepare("INSERT INTO steps VALUES (0, 14, ?, ?)").run(
    pb([[1, ts(createdMs + 1000)]]),
    Buffer.from(opts.stepText ?? `payload-${id}`),
  );
  if (opts.wal) {
    // Keep a second row in WAL without forcing checkpoint to prove private-copy checkpointing works.
    db.pragma("wal_autocheckpoint = 0");
    db.prepare("INSERT INTO steps VALUES (1, 15, ?, ?)").run(
      pb([[1, ts(createdMs + 2000)]]),
      Buffer.from(`wal-row-${id}`),
    );
  }
  db.close();
  return dbPath;
}

function writeToken(folder: string, email: string) {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const tok = { access_token: `tok-${email}`, refresh_token: `ref-${email}`, token_type: "Bearer", expiry: "2099-01-01T00:00:00Z", id_token_email: email };
  writeFileSync(join(folder, "antigravity-oauth-token"), JSON.stringify({ token: tok, id_token_email: email }), { mode: 0o600 });
}

function setupWorld() {
  const root = scratch();
  const agendHome = join(root, "agend");
  const userHome = join(root, "home");
  const defAcct = join(userHome, ".gemini", "antigravity-cli");
  const workDir = join(root, "workspace");
  mkdirSync(defAcct, { recursive: true });
  mkdirSync(workDir, { recursive: true });
  process.env.AGEND_HOME = agendHome;
  const acct = (profile: string | null) => profile ? credentialProfileHome(agendHome, "antigravity", profile) : defAcct;
  const makeAgent = (name: string) => {
    const instanceDir = join(agendHome, "instances", name);
    mkdirSync(instanceDir, { recursive: true });
    const be = new AntigravityBackend(instanceDir, userHome, agendHome);
    (be as unknown as { binaryPath: string }).binaryPath = "/usr/bin/agy";
    return { instanceDir, be };
  };
  return { root, agendHome, userHome, defAcct, workDir, acct, makeAgent };
}

const UUID_A = "11111111-1111-4111-8111-111111111111";
const UUID_B = "22222222-2222-4222-8222-222222222222";
const UUID_C = "33333333-3333-4333-8333-333333333333";

describe("#5669: Antigravity per-agent home, token symlink & --conversation resume", () => {
  it("credentialSwitchStartsFresh('antigravity') is false", () => {
    expect(credentialSwitchStartsFresh("antigravity")).toBe(false);
  });

  it("keyring-only safety: when the default account has no token file, launch stays legacy (no pin, no --app_data_dir, no agy-home)", () => {
    const w = setupWorld();
    const { instanceDir, be } = w.makeAgent("keyring-agent");
    const cfg = { workingDirectory: w.workDir, instanceDir, instanceName: "keyring-agent", mcpServers: {} } as never;
    be.writeConfig(cfg);
    const cmd = be.buildCommand(cfg);
    expect(cmd).toBe("/usr/bin/agy --dangerously-skip-permissions --continue");
    expect(existsSync(antigravityAgentHome(instanceDir))).toBe(false);
  });

  it("file-based default account uses per-agent agy-home, symlinks only antigravity-oauth-token, and re-points only the link on account switch with --conversation <id>", () => {
    const w = setupWorld();
    writeToken(w.acct(null), "default@example.invalid");
    writeToken(w.acct("han"), "han@example.invalid");
    const { instanceDir, be } = w.makeAgent("dev");

    const cfgDefault = { workingDirectory: w.workDir, instanceDir, instanceName: "dev", mcpServers: {} } as never;
    be.writeConfig(cfgDefault);
    const cmd1 = be.buildCommand(cfgDefault);

    const agyHome = antigravityAgentHome(instanceDir);
    expect(lstatSync(agyHome).isDirectory()).toBe(true);
    expect(lstatSync(agyHome).mode & 0o777).toBe(0o700);
    // Token is a symlink to default account's real file
    const tokenLink = join(agyHome, "antigravity-oauth-token");
    expect(lstatSync(tokenLink).isSymbolicLink()).toBe(true);
    expect(resolve(dirname(tokenLink), readlinkSync(tokenLink))).toBe(join(w.acct(null), "antigravity-oauth-token"));
    // Launch uses pin + --app_data_dir pointing to agy-home (relative to ~/.gemini) and NO --continue on brand new agent
    expect(cmd1).toContain("SSH_CONNECTION='127.0.0.1 0 127.0.0.1 0'");
    expect(cmd1).toContain(`${AGY_LAUNCH_ID_ENV}=`);
    const appDirMatch = /'--app_data_dir' '([^']+)'/.exec(cmd1);
    expect(appDirMatch).not.toBeNull();
    expect(isAbsolute(appDirMatch![1]!)).toBe(false);
    expect(resolve(homedir(), ".gemini", appDirMatch![1]!)).toBe(agyHome);
    expect(cmd1).not.toContain("--continue");
    expect(cmd1).not.toContain("--conversation");
    expect(be.launchedConversation()).toBe("fresh");

    // Simulate agy writing a conversation DB + statusLine reporting UUID_A
    makeConvDb(antigravityAgentConversationsDir(instanceDir), UUID_A, w.workDir, Date.UTC(2026, 11, 21, 10));
    writeFileSync(join(instanceDir, "session-id"), UUID_A);

    // Now switch to "han": re-points ONLY antigravity-oauth-token symlink, keeps DB in agy-home, resumes with --conversation UUID_A
    const cfgHan = {
      workingDirectory: w.workDir, instanceDir, instanceName: "dev", mcpServers: {},
      backendOptions: { credential_profile: "han" },
    } as never;
    be.writeConfig(cfgHan);
    const cmd2 = be.buildCommand(cfgHan);

    expect(lstatSync(tokenLink).isSymbolicLink()).toBe(true);
    expect(resolve(dirname(tokenLink), readlinkSync(tokenLink))).toBe(join(w.acct("han"), "antigravity-oauth-token"));
    expect(existsSync(join(antigravityAgentConversationsDir(instanceDir), `${UUID_A}.db`))).toBe(true);
    expect(cmd2).toContain(`--conversation '${UUID_A}'`);
    expect(cmd2).not.toContain("--continue");
    expect(be.launchedConversation()).toBe("own");
    // Account folders still hold zero copied conversations
    expect(existsSync(join(w.acct("han"), "conversations"))).toBe(false);
  });

  it("recovers when agy replaces the token symlink with a real file (keeps copy, warns, re-links)", () => {
    const w = setupWorld();
    writeToken(w.acct("han"), "han@example.invalid");
    const { instanceDir, be } = w.makeAgent("dev");
    const cfg = {
      workingDirectory: w.workDir, instanceDir, instanceName: "dev", mcpServers: {},
      backendOptions: { credential_profile: "han" },
    } as never;
    be.writeConfig(cfg);

    const agyHome = antigravityAgentHome(instanceDir);
    const tokenLink = join(agyHome, "antigravity-oauth-token");
    // Simulate agy atomic-renaming a real file over the symlink during refresh
    rmSync(tokenLink);
    writeFileSync(tokenLink, JSON.stringify({ token: { access_token: "forked" } }), { mode: 0o600 });
    expect(lstatSync(tokenLink).isSymbolicLink()).toBe(false);

    be.writeConfig(cfg);
    expect(lstatSync(tokenLink).isSymbolicLink()).toBe(true);
    expect(resolve(dirname(tokenLink), readlinkSync(tokenLink))).toBe(join(w.acct("han"), "antigravity-oauth-token"));
    const warning = be.consumeLaunchWarning();                       // no address and no refresh token to compare (M-5372)
    expect(warning).toContain("could not confirm that dev's own Antigravity login");
    expect(warning).not.toMatch(/tok-|ref-|forked/);
    const backups = readdirSync(agyHome).filter(n => n.startsWith("antigravity-oauth-token.replaced-"));
    expect(backups).toHaveLength(1);
    expect(lstatSync(join(agyHome, backups[0]!)).mode & 0o777).toBe(0o600);

    // A second refresh-rename keeps only the newest backup (no unbounded stale token copies)
    rmSync(tokenLink);
    writeFileSync(tokenLink, JSON.stringify({ token: { access_token: "forked-2" } }), { mode: 0o600 });
    writeFileSync(join(agyHome, "antigravity-oauth-token.replaced-1"), "older", { mode: 0o600 });
    be.writeConfig(cfg);
    expect(lstatSync(tokenLink).isSymbolicLink()).toBe(true);
    const backupsAfter = readdirSync(agyHome).filter(n => n.startsWith("antigravity-oauth-token.replaced-"));
    expect(backupsAfter).toHaveLength(1);
    expect(backupsAfter[0]).not.toBe("antigravity-oauth-token.replaced-1");
  });

  it("sign-out isolation: removing account A's token unlinks agent 1's stale link without affecting account B or dropping agent 1 out of agy-home", () => {
    const w = setupWorld();
    writeToken(w.acct("a"), "a@example.invalid");
    writeToken(w.acct("b"), "b@example.invalid");
    const a1 = w.makeAgent("agent-a"), a2 = w.makeAgent("agent-b");

    const cfgA = { workingDirectory: w.workDir, instanceDir: a1.instanceDir, instanceName: "agent-a", mcpServers: {}, backendOptions: { credential_profile: "a" } } as never;
    const cfgB = { workingDirectory: w.workDir, instanceDir: a2.instanceDir, instanceName: "agent-b", mcpServers: {}, backendOptions: { credential_profile: "b" } } as never;
    a1.be.writeConfig(cfgA); a2.be.writeConfig(cfgB);

    // Sign out account A (delete its token file)
    rmSync(join(w.acct("a"), "antigravity-oauth-token"));

    // Next start of agent-a stays in agy-home (does NOT fall back to keyring) and unlinks stale token link
    a1.be.writeConfig(cfgA);
    const cmdA = a1.be.buildCommand(cfgA);
    expect(existsSync(join(antigravityAgentHome(a1.instanceDir), "antigravity-oauth-token"))).toBe(false);
    expect(cmdA).toContain("SSH_CONNECTION=");
    expect(cmdA).toContain("--app_data_dir");

    // Account B and agent-b are completely untouched
    const linkB = join(antigravityAgentHome(a2.instanceDir), "antigravity-oauth-token");
    expect(lstatSync(linkB).isSymbolicLink()).toBe(true);
    expect(existsSync(join(w.acct("b"), "antigravity-oauth-token"))).toBe(true);
  });

  it("signOutAccount clears replaced real token copies + .replaced-* backups for that account's agents and stops running agents on it, leaving other accounts untouched", async () => {
    const w = setupWorld();
    writeToken(w.acct("a"), "a@example.invalid");
    writeToken(w.acct("b"), "b@example.invalid");
    const a1 = w.makeAgent("agent-a"), a2 = w.makeAgent("agent-b");

    const cfgA = { workingDirectory: w.workDir, instanceDir: a1.instanceDir, instanceName: "agent-a", mcpServers: {}, backendOptions: { credential_profile: "a" } } as never;
    const cfgB = { workingDirectory: w.workDir, instanceDir: a2.instanceDir, instanceName: "agent-b", mcpServers: {}, backendOptions: { credential_profile: "b" } } as never;
    a1.be.writeConfig(cfgA); a2.be.writeConfig(cfgB);

    // Simulate agy 1.6.1 replacing both symlinks with real files on hourly refresh + an older .replaced-* copy
    const homeA = antigravityAgentHome(a1.instanceDir);
    const homeB = antigravityAgentHome(a2.instanceDir);
    rmSync(join(homeA, "antigravity-oauth-token"));
    writeFileSync(join(homeA, "antigravity-oauth-token"), JSON.stringify({ token: { access_token: "refreshed-a" } }), { mode: 0o600 });
    writeFileSync(join(homeA, "antigravity-oauth-token.replaced-123"), "old-copy-a", { mode: 0o600 });
    rmSync(join(homeB, "antigravity-oauth-token"));
    writeFileSync(join(homeB, "antigravity-oauth-token"), JSON.stringify({ token: { access_token: "refreshed-b" } }), { mode: 0o600 });

    const stopped: string[] = [];
    const fm: any = {
      dataDir: w.agendHome,
      logger: { info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
      fleetConfig: { defaults: {}, instances: {} },
      sseClients: new Set(),
      daemons: new Map([["agent-a", {}], ["agent-b", {}]]),
      stopInstance: vi.fn(async (name: string) => { stopped.push(name); }),
      accountUses: () => ({
        agents: [
          { name: "agent-a", backend: "antigravity", profile: "a" },
          { name: "agent-b", backend: "antigravity", profile: "b" },
        ],
        classic: [],
        fleetDefaults: new Map(),
      }),
      loginWindow: new LoginWindowLock(),
      loginController: { signingIn: () => false, activeBackend: null },
      withAccountWriter: (FleetManager.prototype as any).withAccountWriter,
      accountWriters: new Set(),
      forgetSignInIdentities: () => {},
      backendAvailability: { refresh: async () => {} },
      accountSignOutDeps: { platform: "linux", run: async () => ({ code: 0 }), keychainHas: async () => false, verify: async () => "invalid" },
    };

    const res = await (FleetManager.prototype as any).signOutAccount.call(fm, "antigravity", "a", true, "test");
    expect(res).toEqual({ ok: true });
    // Account A's token AND agent-a's replaced real file AND .replaced-* backup are all gone
    expect(existsSync(join(w.acct("a"), "antigravity-oauth-token"))).toBe(false);
    expect(existsSync(join(homeA, "antigravity-oauth-token"))).toBe(false);
    expect(existsSync(join(homeA, "antigravity-oauth-token.replaced-123"))).toBe(false);
    // Only agent-a was stopped; account B and agent-b's replaced real file are completely untouched
    expect(stopped).toEqual(["agent-a"]);
    expect(existsSync(join(w.acct("b"), "antigravity-oauth-token"))).toBe(true);
    expect(existsSync(join(homeB, "antigravity-oauth-token"))).toBe(true);

    // Direct signOutAccount also unlinks symlinks in unlisted instances pointing at the signed-out account
    writeToken(w.acct("a"), "a@example.invalid");
    const a3 = w.makeAgent("agent-a3");
    a3.be.writeConfig({ workingDirectory: w.workDir, instanceDir: a3.instanceDir, instanceName: "agent-a3", mcpServers: {}, backendOptions: { credential_profile: "a" } } as never);
    const out2 = await signOutAccount(w.agendHome, { backend: "antigravity", profile: "a", confirm: true, signingIn: false }, {
      run: async () => ({ code: 0 }), keychainHas: async () => false, verify: async () => "invalid",
    });
    expect(out2).toEqual({ ok: true });
    expect(existsSync(join(antigravityAgentHome(a3.instanceDir), "antigravity-oauth-token"))).toBe(false);
  });

  it("clearAntigravityAgentTokenCopies boundary: keeps non-bound agents' symlinks to OTHER accounts and refuses non-owned/symlinked agentTokenHomes", async () => {
    const w = setupWorld();
    writeToken(w.acct("a"), "a@example.invalid");
    writeToken(w.acct("b"), "b@example.invalid");

    // Non-bound agent-a-link points to account A; non-bound agent-b-link points to account B
    const aLink = w.makeAgent("unbound-a");
    const bLink = w.makeAgent("unbound-b");
    aLink.be.writeConfig({ workingDirectory: w.workDir, instanceDir: aLink.instanceDir, instanceName: "unbound-a", mcpServers: {}, backendOptions: { credential_profile: "a" } } as never);
    bLink.be.writeConfig({ workingDirectory: w.workDir, instanceDir: bLink.instanceDir, instanceName: "unbound-b", mcpServers: {}, backendOptions: { credential_profile: "b" } } as never);

    // Build 4 invalid agentTokenHomes targets, each with both antigravity-oauth-token and .replaced-1
    const seedVictim = (dir: string) => {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(join(dir, "antigravity-oauth-token"), "keep-me", { mode: 0o600 });
      writeFileSync(join(dir, "antigravity-oauth-token.replaced-1"), "keep-backup", { mode: 0o600 });
    };
    // (1) Path outside instances/
    const outsideHome = join(w.root, "outside-dir", "agy-home");
    seedVictim(outsideHome);
    // (2) Deeper path under instances/
    const deeperHome = join(w.agendHome, "instances", "nested", "sub", "agy-home");
    seedVictim(deeperHome);
    // (3) Symlinked <name> directory under instances/
    const symInstTarget = join(w.root, "sym-inst-target");
    const symInstRealHome = join(symInstTarget, "agy-home");
    seedVictim(symInstRealHome);
    const symInstLink = join(w.agendHome, "instances", "sym-inst");
    symlinkSync(symInstTarget, symInstLink);
    // (4) Symlinked agy-home inside a real <name> directory
    const symHomeTarget = join(w.root, "sym-home-target");
    seedVictim(symHomeTarget);
    const realInstDir = join(w.agendHome, "instances", "real-inst-sym-home");
    mkdirSync(realInstDir, { recursive: true, mode: 0o700 });
    const symHomeLink = join(realInstDir, "agy-home");
    symlinkSync(symHomeTarget, symHomeLink);

    // Also test direct clearAntigravityAgentTokenCopies and signOutAccount with all 4 rejected entries
    const out = await signOutAccount(w.agendHome, { backend: "antigravity", profile: "a", confirm: true, signingIn: false }, {
      run: async () => ({ code: 0 }),
      keychainHas: async () => false,
      verify: async () => "invalid",
      agentTokenHomes: [outsideHome, deeperHome, join(symInstLink, "agy-home"), symHomeLink],
    });
    expect(out).toEqual({ ok: true });

    // Non-bound agent pointing to A was unlinked; non-bound agent pointing to B KEPT its symlink intact
    expect(existsSync(join(antigravityAgentHome(aLink.instanceDir), "antigravity-oauth-token"))).toBe(false);
    const bTok = join(antigravityAgentHome(bLink.instanceDir), "antigravity-oauth-token");
    expect(lstatSync(bTok).isSymbolicLink()).toBe(true);
    expect(resolve(dirname(bTok), readlinkSync(bTok))).toBe(join(w.acct("b"), "antigravity-oauth-token"));

    // All 4 non-owned / symlinked targets were left completely untouched
    for (const dir of [outsideHome, deeperHome, symInstRealHome, symHomeTarget]) {
      expect(readFileSync(join(dir, "antigravity-oauth-token"), "utf8")).toBe("keep-me");
      expect(readFileSync(join(dir, "antigravity-oauth-token.replaced-1"), "utf8")).toBe("keep-backup");
    }

    // Calling clearAntigravityAgentTokenCopies directly with an invalid root still leaves them untouched
    clearAntigravityAgentTokenCopies(w.agendHome, w.acct("a"), [outsideHome, deeperHome, join(symInstLink, "agy-home"), symHomeLink]);
    for (const dir of [outsideHome, deeperHome, symInstRealHome, symHomeTarget]) {
      expect(existsSync(join(dir, "antigravity-oauth-token"))).toBe(true);
      expect(existsSync(join(dir, "antigravity-oauth-token.replaced-1"))).toBe(true);
    }
  });

  it("stale account folder file (expired access_token while agent refreshed its own copy) still reads connected + hasRefresh + identity", () => {
    const w = setupWorld();
    const expiredIso = "2020-01-01T00:00:00.000Z";
    mkdirSync(w.acct("han"), { recursive: true, mode: 0o700 });
    writeFileSync(
      join(w.acct("han"), "antigravity-oauth-token"),
      JSON.stringify({ token: { access_token: "stale-at", refresh_token: "valid-rt", expiry: expiredIso }, id_token_email: "han@example.invalid" }),
      { mode: 0o600 },
    );
    expect(antigravityStoreHasLogin(w.acct("han"))).toBe(true);
    expect(readAntigravityStoreMeta(w.acct("han"))).toEqual({
      state: "ok", hasRefresh: true, expiresAt: Date.parse(expiredIso),
    });
    expect(readAntigravityIdentityIn(w.acct("han"))).toEqual({ maskedEmail: "han@example.invalid" });
  });

  it("refuses symlinked agy-home, symlinked conversations dir, symlinked account folder, or symlinked account token", () => {
    const w = setupWorld();
    const decoy = scratch();

    // Symlinked agy-home
    const a1 = w.makeAgent("sym-home");
    symlinkSync(decoy, antigravityAgentHome(a1.instanceDir));
    expect(() => ensureAntigravityAgentHome(a1.instanceDir)).toThrow(/symlink/);

    // Symlinked account folder
    const a2 = w.makeAgent("sym-acct");
    const agyHome2 = ensureAntigravityAgentHome(a2.instanceDir);
    const symAcct = join(w.root, "sym-acct-dir");
    symlinkSync(decoy, symAcct);
    expect(() => linkAntigravityAuthFile(agyHome2, symAcct)).toThrow(/symlink/);

    // Symlinked account token file
    const realAcct = join(w.root, "real-acct");
    mkdirSync(realAcct, { recursive: true });
    writeFileSync(join(decoy, "tok"), "{}");
    symlinkSync(join(decoy, "tok"), join(realAcct, "antigravity-oauth-token"));
    expect(() => linkAntigravityAuthFile(agyHome2, realAcct)).toThrow(/symlink/);
  });

  it("per-instance statusLine script records conversation_id + context % (mode 0600) and prints Context N% used", () => {
    const w = setupWorld();
    const { instanceDir, be } = w.makeAgent("sl-agent");
    const script = writeAgyStatusLineScript(instanceDir);
    const run = spawnSync("bash", [script], {
      input: JSON.stringify({ conversation_id: UUID_A, context_window: { used_percentage: 37.4 } }),
      encoding: "utf8",
      env: { ...process.env, [AGY_LAUNCH_ID_ENV]: "launch-1" },
    });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout.trim()).toBe("Context 37% used");
    const dataPath = join(instanceDir, AGY_STATUSLINE_DATA_FILE);
    expect(lstatSync(dataPath).mode & 0o777).toBe(0o600);
    expect(readRecordedAgyConversationId(instanceDir, "launch-1")).toBe(UUID_A);
    expect(readRecordedAgyConversationId(instanceDir, "launch-2")).toBeNull();
    expect(be.getSessionId()).toBe(UUID_A);

    // skipResume clears stale statusline data and omits both --conversation and --continue
    writeToken(w.acct(null), "default@example.invalid");
    const cfgFresh = { workingDirectory: w.workDir, instanceDir, instanceName: "sl-agent", mcpServers: {}, skipResume: true } as never;
    be.writeConfig(cfgFresh);
    const cmd = be.buildCommand(cfgFresh);
    expect(existsSync(dataPath)).toBe(false);
    expect(cmd).not.toContain("--conversation");
    expect(cmd).not.toContain("--continue");
  });

  it("resume DB guard: recorded UUID with missing or symlinked <agy-home>/conversations/<id>.db launches without --conversation", () => {
    const w = setupWorld();
    writeToken(w.acct("han"), "han@example.invalid");
    const { instanceDir, be } = w.makeAgent("resume-guard");
    const cfg = {
      workingDirectory: w.workDir, instanceDir, instanceName: "resume-guard", mcpServers: {},
      backendOptions: { credential_profile: "han" },
    } as never;

    // 1. Recorded UUID with NO <agy-home>/conversations/<id>.db -> must NOT pass --conversation
    writeFileSync(join(instanceDir, "session-id"), UUID_A);
    be.writeConfig(cfg);
    const agyHome = antigravityAgentHome(instanceDir);
    expect(agyConversationDbExists(agyHome, UUID_A)).toBe(false);
    expect(agyConversationDbExists(agyHome, "../escape")).toBe(false);
    const cmdMissing = be.buildCommand(cfg);
    expect(cmdMissing).not.toContain("--conversation");
    expect(cmdMissing).not.toContain("--continue");
    expect(be.launchedConversation()).toBe("fresh");

    // 2. Recorded UUID where <agy-home>/conversations/<id>.db is a SYMLINK to an outside real DB -> must NOT pass --conversation
    const outsideDir = scratch();
    const outsideDb = makeConvDb(outsideDir, UUID_A, w.workDir, Date.UTC(2026, 11, 21, 10));
    const linkDb = join(antigravityAgentConversationsDir(instanceDir), `${UUID_A}.db`);
    symlinkSync(outsideDb, linkDb);
    expect(agyConversationDbExists(agyHome, UUID_A)).toBe(false);
    const cmdSymlink = be.buildCommand(cfg);
    expect(cmdSymlink).not.toContain("--conversation");
    expect(cmdSymlink).not.toContain("--continue");

    // 3. Regular DB in this agent's own agy-home -> resumes with --conversation
    rmSync(linkDb);
    makeConvDb(antigravityAgentConversationsDir(instanceDir), UUID_A, w.workDir, Date.UTC(2026, 11, 21, 10));
    expect(agyConversationDbExists(agyHome, UUID_A)).toBe(true);
    const cmdReal = be.buildCommand(cfg);
    expect(cmdReal).toContain(`--conversation '${UUID_A}'`);
  });
});

describe("#5669: one-time read-only migration for existing agents", () => {
  it("prefers recorded session-id over a newer workspace DB, checkpoints WAL ONLY on the private copy, and never writes to a 0500 read-only account folder", () => {
    const w = setupWorld();
    writeToken(w.acct(null), "default@example.invalid");
    const srcConv = join(w.acct(null), "conversations");
    // Older DB (recorded) with uncheckpointed WAL row + newer DB (unrecorded)
    makeConvDb(srcConv, UUID_A, w.workDir, Date.UTC(2026, 11, 20, 10), { wal: true, stepText: "recorded-a" });
    makeConvDb(srcConv, UUID_B, w.workDir, Date.UTC(2026, 11, 21, 10), { stepText: "newer-b" });

    const { instanceDir, be } = w.makeAgent("legacy-recorded");
    writeFileSync(join(instanceDir, "session-id"), UUID_A);

    // Lock down the source account folder & conversations dir to 0500 (strictly read-only!)
    chmodSync(srcConv, 0o500);
    chmodSync(w.acct(null), 0o500);

    const cfg = { workingDirectory: w.workDir, instanceDir, instanceName: "legacy-recorded", mcpServers: {} } as never;
    be.writeConfig(cfg);
    const cmd = be.buildCommand(cfg);

    const agyHome = antigravityAgentHome(instanceDir);
    const migratedDb = join(agyHome, "conversations", `${UUID_A}.db`);
    expect(existsSync(migratedDb)).toBe(true);
    expect(existsSync(join(agyHome, "conversations", `${UUID_B}.db`))).toBe(false);
    expect(cmd).toContain(`--conversation '${UUID_A}'`);

    // Verify WAL row was folded into the private copy cleanly
    const db = new Database(migratedDb, { readonly: true });
    const rows = db.prepare("SELECT idx, step_payload FROM steps ORDER BY idx").all() as Array<{ idx: number; step_payload: Buffer }>;
    db.close();
    expect(rows.map(r => r.step_payload.toString())).toEqual(["recorded-a", `wal-row-${UUID_A}`]);

    // Marker written and handover NOT written on clean migration
    const marker = JSON.parse(readFileSync(join(agyHome, AGY_MIGRATION_MARKER), "utf8"));
    expect(marker).toMatchObject({ migrated: true, conversationId: UUID_A, source: "recorded" });
    expect(consumeAgyMigrationHandover(instanceDir)).toBeNull();
  });

  it("falls back to newest matching workspace DB, copies annotations + brain skipping symlinks, and never re-runs", () => {
    const w = setupWorld();
    writeToken(w.acct(null), "default@example.invalid");
    const srcConv = join(w.acct(null), "conversations");
    makeConvDb(srcConv, UUID_A, w.workDir, Date.UTC(2026, 11, 20, 10));
    makeConvDb(srcConv, UUID_B, w.workDir, Date.UTC(2026, 11, 21, 10));
    // Sidecars for UUID_B, including a symlink that must be skipped
    mkdirSync(join(w.acct(null), "annotations"), { recursive: true });
    writeFileSync(join(w.acct(null), "annotations", `${UUID_B}.pbtxt`), 'title:"Work B"\n');
    const brainSrc = join(w.acct(null), "brain", UUID_B);
    mkdirSync(brainSrc, { recursive: true });
    writeFileSync(join(brainSrc, "note.md"), "hello");
    const outsideSecret = join(w.root, "outside.txt");
    writeFileSync(outsideSecret, "do-not-copy");
    symlinkSync(outsideSecret, join(brainSrc, "escape.txt"));

    const { instanceDir } = w.makeAgent("legacy-ws");
    const agyHome = ensureAntigravityAgentHome(instanceDir);
    const res1 = migrateLegacyAntigravityConversation({
      instanceDir,
      agyHome,
      sourceAccountFolder: w.acct(null),
      sourceProfile: null,
      workingDirectory: w.workDir,
      peerWorkingDirectories: () => [join(w.root, "other-ws")],
    });
    expect(res1).toEqual({ status: "migrated", conversationId: UUID_B, source: "workspace" });
    expect(readFileSync(join(instanceDir, "session-id"), "utf8").trim()).toBe(UUID_B);
    expect(readFileSync(join(agyHome, "annotations", `${UUID_B}.pbtxt`), "utf8")).toContain("Work B");
    expect(readFileSync(join(agyHome, "brain", UUID_B, "note.md"), "utf8")).toBe("hello");
    expect(existsSync(join(agyHome, "brain", UUID_B, "escape.txt"))).toBe(false);

    // Idempotent: second call does nothing
    const res2 = migrateLegacyAntigravityConversation({
      instanceDir, agyHome, sourceAccountFolder: w.acct(null), sourceProfile: null, workingDirectory: w.workDir,
    });
    expect(res2).toEqual({ status: "already_done" });
  });

  it("shared-workspace guard: skips ambiguous migration, never fails launch, and writes a one-time handover note", () => {
    const w = setupWorld();
    writeToken(w.acct(null), "default@example.invalid");
    makeConvDb(join(w.acct(null), "conversations"), UUID_A, w.workDir, Date.UTC(2026, 11, 21, 10));

    const { instanceDir, be } = w.makeAgent("shared-agent");
    const cfg = {
      workingDirectory: w.workDir, instanceDir, instanceName: "shared-agent", mcpServers: {},
      peerWorkingDirectories: () => [w.workDir],
    } as never;
    be.writeConfig(cfg);
    const cmd = be.buildCommand(cfg);

    const agyHome = antigravityAgentHome(instanceDir);
    expect(readdirSync(join(agyHome, "conversations"))).toEqual([]);
    expect(cmd).not.toContain("--conversation");
    expect(cmd).not.toContain("--continue");
    const handover = consumeAgyMigrationHandover(instanceDir);
    expect(handover).toContain("shared with another Antigravity agent");
    expect(consumeAgyMigrationHandover(instanceDir)).toBeNull(); // consumed once
  });

  it("migration symlink skips: refuses symlinked .db, symlinked .db-wal (ineligible), symlinked annotations/<id>.pbtxt, and symlinked brain/<id>/ entries", () => {
    const w = setupWorld();
    writeToken(w.acct(null), "default@example.invalid");
    const outside = scratch();
    const outsideSecretFile = join(outside, "secret.txt");
    writeFileSync(outsideSecretFile, "TOP-SECRET-OUTSIDE");
    const outsideSecretDir = join(outside, "secret-dir");
    mkdirSync(outsideSecretDir, { recursive: true });
    writeFileSync(join(outsideSecretDir, "nested.txt"), "NESTED-SECRET");
    const outsideDb = makeConvDb(outside, UUID_C, w.workDir, Date.UTC(2026, 11, 21, 12));

    const srcConv = join(w.acct(null), "conversations");
    mkdirSync(srcConv, { recursive: true });
    // Newer DB (UUID_C) is a SYMLINK to an outside real DB -> must NOT be copied
    symlinkSync(outsideDb, join(srcConv, `${UUID_C}.db`));
    // Next-newest DB (UUID_B) is a real DB whose -wal is a SYMLINK to an outside file -> DB is INELIGIBLE
    makeConvDb(srcConv, UUID_B, w.workDir, Date.UTC(2026, 11, 21, 11));
    symlinkSync(outsideSecretFile, join(srcConv, `${UUID_B}.db-wal`));
    // Oldest DB (UUID_A) is a real DB with NO symlinked WAL -> eligible, but its annotation and brain entries are symlinks
    makeConvDb(srcConv, UUID_A, w.workDir, Date.UTC(2026, 11, 21, 10));
    mkdirSync(join(w.acct(null), "annotations"), { recursive: true });
    symlinkSync(outsideSecretFile, join(w.acct(null), "annotations", `${UUID_A}.pbtxt`));
    const brainSrc = join(w.acct(null), "brain", UUID_A);
    mkdirSync(brainSrc, { recursive: true });
    writeFileSync(join(brainSrc, "real.md"), "safe-note");
    symlinkSync(outsideSecretFile, join(brainSrc, "sym-file.txt"));
    symlinkSync(outsideSecretDir, join(brainSrc, "sym-dir"));

    // Workspace-scan migration must reject UUID_C (symlinked .db) and UUID_B (symlinked .db-wal),
    // pick UUID_A, and skip the symlinked annotation + symlinked brain file/dir.
    const a1 = w.makeAgent("sym-mig-ws");
    const agyHome1 = ensureAntigravityAgentHome(a1.instanceDir);
    const res1 = migrateLegacyAntigravityConversation({
      instanceDir: a1.instanceDir,
      agyHome: agyHome1,
      sourceAccountFolder: w.acct(null),
      sourceProfile: null,
      workingDirectory: w.workDir,
    });
    expect(res1).toEqual({ status: "migrated", conversationId: UUID_A, source: "workspace" });
    expect(existsSync(join(agyHome1, "conversations", `${UUID_A}.db`))).toBe(true);
    expect(existsSync(join(agyHome1, "conversations", `${UUID_B}.db`))).toBe(false);
    expect(existsSync(join(agyHome1, "conversations", `${UUID_B}.db-wal`))).toBe(false);
    expect(existsSync(join(agyHome1, "conversations", `${UUID_C}.db`))).toBe(false);
    expect(existsSync(join(agyHome1, "annotations", `${UUID_A}.pbtxt`))).toBe(false);
    expect(readFileSync(join(agyHome1, "brain", UUID_A, "real.md"), "utf8")).toBe("safe-note");
    expect(existsSync(join(agyHome1, "brain", UUID_A, "sym-file.txt"))).toBe(false);
    expect(existsSync(join(agyHome1, "brain", UUID_A, "sym-dir"))).toBe(false);

    // Recorded session-id pointing at a DB with a symlinked -wal is also ineligible (falls back / never copies symlinked WAL)
    const a2 = w.makeAgent("sym-mig-rec-wal");
    writeFileSync(join(a2.instanceDir, "session-id"), UUID_B);
    const agyHome2 = ensureAntigravityAgentHome(a2.instanceDir);
    const res2 = migrateLegacyAntigravityConversation({
      instanceDir: a2.instanceDir,
      agyHome: agyHome2,
      sourceAccountFolder: w.acct(null),
      sourceProfile: null,
      workingDirectory: w.workDir,
    });
    expect(res2).toEqual({ status: "migrated", conversationId: UUID_A, source: "workspace" });
    expect(existsSync(join(agyHome2, "conversations", `${UUID_B}.db`))).toBe(false);

    // A symlinked brain/<id> root directory itself is also skipped
    rmSync(brainSrc, { recursive: true, force: true });
    symlinkSync(outsideSecretDir, brainSrc);
    const a3 = w.makeAgent("sym-mig-brain-root");
    const agyHome3 = ensureAntigravityAgentHome(a3.instanceDir);
    const res3 = migrateLegacyAntigravityConversation({
      instanceDir: a3.instanceDir,
      agyHome: agyHome3,
      sourceAccountFolder: w.acct(null),
      sourceProfile: null,
      workingDirectory: w.workDir,
    });
    expect(res3).toEqual({ status: "migrated", conversationId: UUID_A, source: "workspace" });
    expect(existsSync(join(agyHome3, "brain", UUID_A))).toBe(false);
  });
});
