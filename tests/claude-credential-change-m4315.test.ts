/**
 * M-4315: a credential change asks every agent before it quiets any (a busy one refuses it with every agent as it was:
 * no stop, no restart), and a paused agent no longer blocks it: its CLI has exited, so it is held (its wake waits for
 * the change) and starts on the new credential when it next wakes; it is never stopped or restarted.
 */
import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changeIdleClaudeCredential, type ClaudeCredentialConsumer } from "../src/claude-credential-change.js";
import { ClaudeCredentialVault } from "../src/claude-credential-vault.js";
import { FleetManager } from "../src/fleet-manager.js";
import { LoginWindowLock } from "../src/login-window-lock.js";
import { Daemon } from "../src/daemon.js";
import { TurnReplyGuard } from "../src/turn-reply-guard.js";

const cleanup: Array<() => void> = [];
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); for (const fn of cleanup.splice(0).reverse()) fn(); });
const actor = { adapterId: "host", userId: "operator" }, value = "synthetic-" + "x".repeat(48);

function consumer(name: string, calls: string[], opts: { ready?: boolean; paused?: boolean } = {}): ClaudeCredentialConsumer {
  return {
    name,
    ready: async () => { calls.push(`ready:${name}`); return opts.ready ?? true; },
    holdPaused: () => opts.paused ? () => { calls.push(`release:${name}`); } : null,
    quiesce: async () => { calls.push(`quiesce:${name}`); return true; },
    stop: async () => { calls.push(`stop:${name}`); },
    current: () => true,
    recover: async () => { calls.push(`recover:${name}`); },
  };
}
const port = (consumers: ClaudeCredentialConsumer[], calls: string[]) => ({
  consumers, assertCurrent: () => {}, restart: true,
  commit: vi.fn(() => { calls.push("commit"); return { revision: 2 } as never; }),
  releaseStarts: () => { calls.push("releaseStarts"); },
});

it("a refusal after N agents that could be quieted quiets none of them: no stop, no restart, no commit", async () => {
  const calls: string[] = [];
  const p = port([consumer("a", calls), consumer("b", calls), consumer("c", calls), consumer("busy", calls, { ready: false })], calls);
  await expect(changeIdleClaudeCredential(p)).rejects.toThrow("in-use");
  expect(calls).toEqual(["ready:a", "ready:b", "ready:c", "ready:busy", "releaseStarts"]);
  expect(p.commit).not.toHaveBeenCalled();
});

it("a paused agent goes through: held, never quieted, stopped or restarted; released after the commit and the start gate", async () => {
  const calls: string[] = [];
  const out = await changeIdleClaudeCredential(port([consumer("idle", calls), consumer("sleeping", calls, { paused: true })], calls));
  expect(calls).toEqual(["ready:idle", "quiesce:idle", "stop:idle", "commit", "releaseStarts", "release:sleeping", "recover:idle"]);
  expect(out).toMatchObject({ stopped: ["idle"], restarted: ["idle"], paused: ["sleeping"], pending: [] });
});

it("a busy agent still refuses the change beside a paused one, whose hold is released", async () => {
  const calls: string[] = [];
  const p = port([consumer("sleeping", calls, { paused: true }), consumer("busy", calls, { ready: false })], calls);
  await expect(changeIdleClaudeCredential(p)).rejects.toThrow("in-use");
  expect(calls).toEqual(["ready:busy", "releaseStarts", "release:sleeping"]);
  expect(p.commit).not.toHaveBeenCalled();
});

it("only paused agents: the change commits with nobody stopped or restarted", async () => {
  const calls: string[] = [];
  const out = await changeIdleClaudeCredential(port([consumer("one", calls, { paused: true }), consumer("two", calls, { paused: true })], calls));
  expect(calls).toEqual(["commit", "releaseStarts", "release:one", "release:two"]);
  expect(out).toMatchObject({ stopped: [], restarted: [], paused: ["one", "two"] });
});

function claudeDaemon(state: "active" | "paused") {
  const daemon: any = Object.create(Daemon.prototype);
  Object.defineProperty(daemon, "paneHost", { value: { getPanePid: vi.fn(async () => 123) }, writable: true, configurable: true });
  Object.assign(daemon, { requestContextCalls: new Map(), backend: { binaryName: "claude" }, spawnGeneration: 1, launchFenceEpoch: 1, pauseWakeState: state,
    spawning: false, healthCheckPaused: state === "paused", deliveryWritesStopping: false, startupAborted: false, deliveryEpoch: 0, turnReplyGuard: new TurnReplyGuard(),
    tmux: { getWindowId: () => "@fixture" }, tmuxSessionName: "fixture", usesNativePane: () => false, paneWriteLock: { run: vi.fn(async (fn: any) => fn()) },
    isPaneAuthoritativelyIdle: vi.fn(async () => true), claudeCredentialWakeHold: null });
  return daemon;
}

it("the readiness check changes nothing: an idle agent stays unfenced, a busy one is not ready", async () => {
  const idle = claudeDaemon("active");
  expect(await idle.claudeCredentialReady()).toBe(true);
  expect(idle.deliveryWritesStopping).toBe(false); expect(idle.credentialChangeIncarnation ?? null).toBeNull(); expect(idle.deliveryEpoch).toBe(0);
  const busy = claudeDaemon("active"); busy.isPaneAuthoritativelyIdle.mockResolvedValue(false);
  expect(await busy.claudeCredentialReady()).toBe(false);
  const turn = claudeDaemon("active"); turn.turnReplyGuard.arm({ chatId: "fixture-room" });
  expect(await turn.claudeCredentialReady()).toBe(false);
  // The quiesce that follows still fences, as before.
  expect(await idle.quiesceClaudeCredential()).toBe(true); expect(idle.deliveryWritesStopping).toBe(true);
});

it("only a paused Claude agent is held; once held, a second hold is refused until the release", () => {
  expect(claudeDaemon("active").holdPausedClaudeCredential()).toBeNull();
  const waking = claudeDaemon("paused"); waking.pauseWakeState = "waking"; expect(waking.holdPausedClaudeCredential()).toBeNull();
  const native = claudeDaemon("paused"); native.usesNativePane = () => true; expect(native.holdPausedClaudeCredential()).toBeNull();
  const codex = claudeDaemon("paused"); codex.backend = { binaryName: "codex" }; expect(codex.holdPausedClaudeCredential()).toBeNull();
  const paused = claudeDaemon("paused");
  const release = paused.holdPausedClaudeCredential(); expect(release).toBeTypeOf("function");
  expect(paused.holdPausedClaudeCredential()).toBeNull();
  release(); expect(paused.holdPausedClaudeCredential()).toBeTypeOf("function");
});

it("a held paused agent's wake waits for the release before it spawns", async () => {
  const daemon = claudeDaemon("paused");
  daemon.assertSessionOomAdmission = () => {}; daemon.staleAuthIssue = () => null;
  const spawned = vi.fn(() => { throw new Error("spawn reached"); });
  daemon.beginSpawn = spawned;
  const release = daemon.holdPausedClaudeCredential();
  const woke = daemon.wake(1000).catch((err: Error) => err.message);
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(spawned).not.toHaveBeenCalled();
  release();
  expect(await woke).toBe("spawn reached");
  expect(spawned).toHaveBeenCalledOnce();
});

function rig(daemonExtra: Record<string, unknown>) {
  const home = mkdtempSync(join(tmpdir(), "claude-change-m4315-")); cleanup.push(() => rmSync(home, { recursive: true, force: true }));
  vi.stubEnv("HOME", home); vi.stubEnv("AGEND_HOME", home); vi.stubEnv("CLAUDE_CONFIG_DIR", join(home, "claude"));
  const v = new ClaudeCredentialVault(home); v.write(null, 0, { kind: "api-key", value }, actor); v.close();
  const fm: any = Object.create(FleetManager.prototype), epochs = new Map([["helper", 1]]), config = { backend: "claude-code", working_directory: home };
  const daemon = { getConfigSnapshot: () => config, quiesceClaudeCredential: vi.fn(async () => true), claudeCredentialRetired: vi.fn(async () => true), ...daemonExtra };
  Object.defineProperty(fm, "daemons", { value: new Map([["helper", daemon]]), writable: true, configurable: true });
  Object.assign(fm, { dataDir: home, fleetConfig: { defaults: { backend: "claude-code" }, instances: { helper: config } }, settingsGeneration: 1, shuttingDown: false,
    loginWindow: new LoginWindowLock(), claudeCredentialChanges: new Map(), credentialLeases: new Map(), keepAliveRenewing: new Map(),
    credentialOrphans: new Map(), accountWriters: new Set(), sseClients: new Set(),
    lifecycle: { epochOf: (name: string) => epochs.get(name) ?? 0, runTransition: async (name: string, fn: any) => fn({ name, token: Symbol(name) }) },
    accountUses: () => ({ agents: [{ name: "helper", backend: "claude-code", profile: null }], classic: [], fleetDefaults: new Map() }), keepAliveInUse: () => false,
    stopInstance: vi.fn(async () => ({ backgroundWorkEnded: false })), startInstance: vi.fn(async () => {}), forgetSignInIdentities: vi.fn(), usageAfterSignIn: vi.fn() });
  const view = fm.claudeCredentialConsumers(null);
  const change = () => fm.changeClaudeCredential(null, 1, { kind: "setup-token", value }, actor, { restart: true, consumersRevision: view.revision }, () => true);
  return { fm, daemon, change };
}

it("through FleetManager: a paused agent's account changes; it is not stopped or started, and its hold ends", async () => {
  const release = vi.fn();
  const r = rig({ holdPausedClaudeCredential: vi.fn(() => release), claudeCredentialReady: vi.fn(async () => true) });
  const out = await r.change();
  expect(out).toMatchObject({ credential: { kind: "setup-token", revision: 2 }, paused: ["helper"], stopped: [], restarted: [] });
  expect(r.daemon.quiesceClaudeCredential).not.toHaveBeenCalled();
  expect(r.fm.stopInstance).not.toHaveBeenCalled(); expect(r.fm.startInstance).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledOnce(); expect(r.fm.claudeCredentialChanges.size).toBe(0);
});

it("through FleetManager: an agent that is not ready refuses the change before anything is quieted, stopped or saved", async () => {
  const r = rig({ holdPausedClaudeCredential: vi.fn(() => null), claudeCredentialReady: vi.fn(async () => false) });
  await expect(r.change()).rejects.toThrow("in-use");
  expect(r.daemon.quiesceClaudeCredential).not.toHaveBeenCalled();
  expect(r.fm.stopInstance).not.toHaveBeenCalled(); expect(r.fm.startInstance).not.toHaveBeenCalled();
  expect(r.fm.claudeCredentialMetadata(null)).toMatchObject({ kind: "api-key", revision: 1 });
});
