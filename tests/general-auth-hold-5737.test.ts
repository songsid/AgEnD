/**
 * #5737 (2.4.3, macOS, General on Claude Code): General's Claude sign-in expired. Every incoming message gave the pair
 * "🔑 Claude login expired — needs re-login (/login)" and, 5 s later, "✅ general-discord: recovered after 5s", eight times
 * in two days, while General did no work. The log:
 *   PTY error detected: Claude login expired — errorType "auth_error", action "pause"
 *   (general-discord): auth-error pause failed — Error: General cannot be paused
 *   PTY error recovered — agent is ready again (downtime_s: 5)
 * pause() refuses General by design, so the auth pause never landed, and the ready prompt "recovered" an agent whose
 * sign-in was still expired. M-4293's sign-in hold (deliveries wait, the sender is told once) only started from Claude's
 * own transcript record, and even then the ready prompt still announced a recovery.
 *
 * Expected: General with a confirmed auth error holds (the M-4293 hold) instead of trying to pause: one 🔑, its messages
 * wait, no ✅ while the sign-in is still expired. A token-free auth check that passes ends it: General restarts (its CLI
 * holds the old login in memory) and one ✅ says so. Other agents still pause as before.
 *
 * Isolation: temp dirs; no tmux, no CLI, no network (the auth check runner is stubbed).
 */
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Daemon } from "../src/daemon.js";
import { InstanceLifecycle, type LifecycleContext } from "../src/instance-lifecycle.js";
import { setAuthCheckRunnerForTests } from "../src/login-flows.js";
import { FleetManager } from "../src/fleet-manager.js";
import { setLocale } from "../src/locale.js";
import type { Logger } from "../src/logger.js";

const logger = pino({ level: "silent" }) as Logger;
const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "agend-5737-")); dirs.push(d); return d; };
const savedHome = process.env.AGEND_HOME, savedConfigDir = process.env.CLAUDE_CONFIG_DIR;
beforeEach(() => { process.env.AGEND_HOME = tmp(); delete process.env.CLAUDE_CONFIG_DIR; });
afterEach(() => {
  setAuthCheckRunnerForTests(null); setLocale("en"); vi.useRealTimers();
  if (savedHome === undefined) delete process.env.AGEND_HOME; else process.env.AGEND_HOME = savedHome;
  if (savedConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = savedConfigDir;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** The live 2.1.340 pane of an expired login (M-4293's fixture): a ready prompt under the login error. */
const PANE = readFileSync(join(__dirname, "fixtures", "claude-2.1.340-login-time-limit-m4293.pane.txt"), "utf8");

function claudeDaemon(name = "general") {
  const dir = tmp();
  const daemon = new Daemon(name, { working_directory: dir, log_level: "silent", backend: "claude-code" } as any, dir, false, undefined, undefined, logger) as any;
  const recovered: unknown[] = [];
  daemon.on("pty_recovered", (e: unknown) => recovered.push(e));
  /** The auth error armed the recovery gate 5 s ago; the pane now shows a ready prompt again. */
  const promptBack = () => {
    daemon.errorWaitingForRecovery = true; daemon.errorDetectedAt = Date.now() - 5_000; daemon.errorRecoveryDeadlineAt = Date.now() + 60_000;
    daemon.lastDetectedErrorType = "auth_error";
    daemon.evaluateErrorPatterns(PANE, [], /❯/, Date.now());
  };
  return { daemon, recovered, promptBack };
}

describe("#5737: a ready prompt is no recovery while the sign-in hold holds", () => {
  it("held: the gate clears quietly, no pty_recovered (no ✅), and deliveries still wait", () => {
    const { daemon, recovered, promptBack } = claudeDaemon();
    expect(daemon.holdForEndedSignIn()).toBe(true);
    promptBack();
    expect(daemon.errorWaitingForRecovery, "the gate itself is done with").toBe(false);
    expect(recovered, "no 'recovered' while the sign-in is still expired").toEqual([]);
    expect(daemon.authFailureUnresolved).toBe(true);
    expect(daemon.notAcceptingReason()).toBe("Its login is failing.");
  });

  it("control: with no hold, the same ready prompt still recovers (the old path is unchanged)", () => {
    const { recovered, promptBack } = claudeDaemon();
    promptBack();
    expect(recovered).toEqual([{ name: "general", downtime_s: 5 }]);
  });
});

/** General ("general") and one other Claude Code agent; the CLI's token-free login check is stubbed. */
function fleet(opts: { loggedIn: () => boolean }) {
  setAuthCheckRunnerForTests(async () => ({ code: 0, output: JSON.stringify({ loggedIn: opts.loggedIn() }) }));
  const notifyInstanceTopic = vi.fn();
  const warn = vi.fn();
  const restartSingleInstance = vi.fn(async () => {});
  const ctx = {
    fleetConfig: { instances: { general: { backend: "claude-code", general_topic: true }, agent: { backend: "claude-code" } }, defaults: {} },
    logger: { info() {}, warn, error() {}, debug() {} }, eventLog: null, isPlannedRestart: () => false,
    notifyInstanceTopic, offerBackendLogin: vi.fn(async () => {}), webhookEmit: vi.fn(), clearCancelButton: vi.fn(), checkModelFailover() {},
    restartSingleInstance, getInstanceDir: (n: string) => `/nonexistent/${n}`, setTopicIcon: vi.fn(), touchActivity: vi.fn(),
    credentialProfileOf: (FleetManager.prototype as any).credentialProfileOf,
  } as unknown as LifecycleContext;
  const lc = new InstanceLifecycle(ctx);
  const pause = vi.spyOn(lc, "pause").mockImplementation(async () => {});
  const daemonFor = (name: string) => {
    let held = false;
    const d = Object.assign(new EventEmitter(), {
      requestPauseWhenIdle: vi.fn(), clearSuspectedAuthFailure: vi.fn(() => true), confirmAuthFailure: vi.fn(() => true),
      holdForEndedSignIn: vi.fn(() => { held = true; return true; }),
      claudeSignInLostIssue: vi.fn(() => held ? { since: 1 } : null),
    });
    lc.attachIncidentHandlers(name, d as any); lc.daemons.set(name, d as any);
    return d;
  };
  const authText = (d: EventEmitter, name: string) =>
    d.emit("pty_error", { name, type: "auth_error", action: "pause", message: "Claude login expired — needs re-login (/login)" });
  const notices = (name: string) => notifyInstanceTopic.mock.calls.filter(c => c[0] === name).map(c => String(c[1]));
  return { lc, pause, daemonFor, authText, notices, warn, restartSingleInstance };
}
const settle = () => new Promise(res => setTimeout(res, 30));

describe("#5737: General with an expired sign-in holds instead of trying to pause", () => {
  it("one 🔑, the sign-in hold starts, no pause attempt (no 'auth-error pause failed'), and a second message adds nothing", async () => {
    const f = fleet({ loggedIn: () => false });
    const general = f.daemonFor("general");
    f.authText(general, "general");
    await vi.waitFor(() => expect(general.holdForEndedSignIn).toHaveBeenCalledTimes(1));
    await settle();
    expect(f.pause).not.toHaveBeenCalled();
    expect(general.requestPauseWhenIdle).not.toHaveBeenCalled();
    expect(f.warn.mock.calls.map(c => c[1])).not.toContain("auth-error pause failed");
    expect(f.notices("general").filter(n => n.startsWith("🔑"))).toHaveLength(1);
    f.authText(general, "general");
    await settle();
    expect(f.notices("general").filter(n => n.startsWith("🔑")), "one 🔑 per episode").toHaveLength(1);
    expect(f.notices("general").some(n => n.startsWith("✅")), "no ✅ while still signed out").toBe(false);
  });

  it("control: another agent with the same auth error still pauses for auth, as before", async () => {
    const f = fleet({ loggedIn: () => false });
    const agent = f.daemonFor("agent");
    f.authText(agent, "agent");
    await vi.waitFor(() => expect(f.pause).toHaveBeenCalledWith("agent", "auth"));
    expect(agent.holdForEndedSignIn).not.toHaveBeenCalled();
  });

  it("a token-free check that passes ends it: General restarts once and one ✅ says so; a failing check changes nothing", async () => {
    let loggedIn = false;
    const f = fleet({ loggedIn: () => loggedIn });
    const general = f.daemonFor("general");
    vi.spyOn(InstanceLifecycle as any, "GENERAL_SIGNIN_RECHECK_MS", "get").mockReturnValue(40);
    f.authText(general, "general");
    await vi.waitFor(() => expect(general.holdForEndedSignIn).toHaveBeenCalled());
    await new Promise(res => setTimeout(res, 150));
    expect(f.restartSingleInstance, "still signed out: no restart").not.toHaveBeenCalled();
    expect(f.notices("general").some(n => n.startsWith("✅"))).toBe(false);
    loggedIn = true;
    await vi.waitFor(() => expect(f.restartSingleInstance).toHaveBeenCalledWith("general"));
    await new Promise(res => setTimeout(res, 150));
    expect(f.restartSingleInstance).toHaveBeenCalledTimes(1);
    expect(f.notices("general").filter(n => n.startsWith("✅"))).toHaveLength(1);
  });
});
