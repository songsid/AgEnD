/**
 * M-5466 step 2 (S-678): a shared agent whose CLI stopped at its sign-in screen read as "idle" or "working" in the Hub, and
 * questions went to it in silence. It is reported as paused (signed out), and an agent at work never is.
 * The panes are the CLIs' real screens (tests/fixtures), read by the real Daemon, PaneStateMachine and backends; tmux is a stub.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TEST_KIRO_COMPAT } from "./helpers/kiro-compat.js";
import { Daemon, PaneStateMachine } from "../src/daemon.js";
import { FleetManager } from "../src/fleet-manager.js";
import { ClaudeCodeBackend } from "../src/backend/claude-code.js";
import { CodexBackend } from "../src/backend/codex.js";
import { GrokBackend } from "../src/backend/grok.js";
import { KiroBackend } from "../src/backend/kiro.js";
import { MuseBackend } from "../src/backend/muse.js";
import { AntigravityBackend } from "../src/backend/antigravity.js";
import { agentPresence } from "../src/hub/member/room-ask.js";

const pane = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", name), "utf-8");
const cleanups: (() => void)[] = [];
afterEach(() => { for (const f of cleanups.splice(0)) f(); vi.useRealTimers(); });

const make: Record<string, (dir: string) => unknown> = {
  "claude-code": dir => new ClaudeCodeBackend(dir), codex: dir => new CodexBackend(dir), grok: dir => new GrokBackend(dir),
  "kiro-cli": dir => new KiroBackend(dir, TEST_KIRO_COMPAT), muse: dir => new MuseBackend(dir), antigravity: dir => new AntigravityBackend(dir),
};

/** The real daemon of a running agent, its terminal showing `screen`, and what its Fleet tells the Hub. */
function agent(name: string, screen: string) {
  vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  const dir = mkdtempSync(join(tmpdir(), "agend-s678-")), log: any = { debug() {}, info() {}, warn() {}, error() {}, child: () => log };
  const backend = make[name]!(dir) as any;
  const d = new Daemon("worker", { working_directory: dir, backend: name, log_level: "silent", restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 },
    context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 } } as any, dir, false, backend, undefined, log) as any;
  let now = screen;
  const keys = vi.fn(async () => true);
  d.tmux = { capturePane: async () => now, isWindowAlive: async () => true, getWindowId: () => "@1", sendSpecialKey: keys, sendKeys: keys, pasteText: keys, pasteBuffer: keys };
  d.processStatus = "running"; d.instanceStateMonitorActive = true; d.instanceStateReadyPattern = backend.getReadyPattern();
  d.instanceStateMachine = new PaneStateMachine(backend.getReadyPattern(), 600_000, Date.now(), backend.getBusyPattern?.() ?? null);
  d.instanceStateMachine.recordOutput(); d.instanceState = "working"; d.ipcServer = { broadcast() {}, send() {} };
  d.on("pty_error", () => {});
  const fm = new FleetManager(dir) as any;
  fm.logger = log; fm.fleetConfig = { instances: { worker: { working_directory: dir, backend: name } }, defaults: {} };
  fm.getInstanceStatus = () => "running"; fm.lifecycle.daemons.set("worker", d); vi.spyOn(fm.lifecycle, "isPaused").mockReturnValue(false);
  cleanups.push(() => { d.freezeRuntimeMonitors(); fm.stormWindow.shutdown(); rmSync(dir, { recursive: true, force: true }); });
  /** What the Hub gets after the monitors saw `next` for `ms`. */
  const seen = async (next = now, ms = 12_000) => {
    now = next;
    for (let i = 0; i < ms; i += 1_000) { await d.captureAndEvaluateInstanceState("state_query"); await vi.advanceTimersByTimeAsync(1_000); }
    fm.cacheInstanceExecutionState("worker", d.getInstanceStateSnapshot());
    return agentPresence(fm.hubAgentState("worker"));
  };
  return { d, fm, seen, keys, monitor: () => d.startErrorMonitor() };
}
const SIGNED_OUT = { state: "paused", reason: "auth" };

describe("an agent at its CLI's sign-in screen is paused in the Hub", () => {
  const screens: [string, string][] = [
    ["claude-code", "claude-2.1.348-onboarding-login-method.pane.txt"], ["claude-code", "claude-2.1.314-onboarding-oauth-url.pane.txt"],
    ["codex", "codex-audit-0167/01670/signin-menu.pane.txt"], ["codex", "codex-audit-0167/01670/signin-another-way.pane.txt"], ["codex", "codex-0160-login.pane.txt"], ["codex", "codex-0156-signin.pane.txt"],
    ["kiro-cli", "kiro-3.6.0-audit/expired-tui-120.pane.txt"], ["kiro-cli", "kiro-3.6.0-audit/expired-v3-80.pane.txt"],
    ["antigravity", "agy-1.3.1-logged-out.pane.txt"], ["antigravity", "agy-1.0.10-logged-out.pane.txt"], ["muse", "muse-1.5.4/logged-out.pane.txt"],
    ["grok", "grok-1.0.77-audit/1.0.77-login/01-tui-nokey.pane.txt"], ["grok", "grok-1.0.89-audit/panes/110-no-key.pane.txt"],
  ];
  it.each(screens)("%s: %s", async (name, file) => {
    const a = agent(name, pane(file)); a.monitor();
    expect(await a.seen()).toEqual(SIGNED_OUT);
    // It stays so however long it waits there, and a read that is too old proves nothing.
    expect(await a.seen(undefined, 60_000)).toEqual(SIGNED_OUT);
    a.d.tmux.capturePane = async () => { throw Error("gone"); }; await vi.advanceTimersByTimeAsync(16_000); expect(a.d.signInNeeded()).toBeNull();
  });
  it.each(screens.filter(([name]) => name === "codex" || name === "grok"))("%s: %s with anything new below it is not the screen any more", (name, file) => {
    const cli = make[name]!("/nowhere") as any;
    expect(cli.signInScreenActive(pane(file))).toBe(true); expect(cli.signInScreenActive(pane(file).trimEnd() + "\n• I read the sign-in page you pasted.\n")).toBe(false);
  });
  it("one look is not enough", async () => {
    const a = agent("codex", pane("codex-0160-login.pane.txt")); a.monitor();
    await vi.advanceTimersByTimeAsync(5_100); expect(a.d.signInNeeded()).toBeNull();
    await vi.advanceTimersByTimeAsync(5_000); expect(a.d.signInNeeded()).toBe("screen");
  });
});

describe("a working agent is never paused by this", () => {
  const ready: Record<string, string> = { "claude-code": "claude-2.1.348-after-turn.pane.txt", codex: "codex-audit-0167/01670/idle.pane.txt", "kiro-cli": "kiro-3.6.0-audit/v3-after-turn-120.pane.txt", muse: "muse-1.5.4/idle.pane.txt" };
  const busy: Record<string, string> = { "claude-code": "claude-2.1.348-busy-no-statusline.pane.txt", codex: "codex-audit-0167/01670/busy.pane.txt", "kiro-cli": "kiro-3.6.0-audit/v3-working-120.pane.txt" };
  const login: Record<string, string> = { "claude-code": "claude-2.1.348-onboarding-login-method.pane.txt", codex: "codex-audit-0167/01670/signin-menu.pane.txt", "kiro-cli": "kiro-3.6.0-audit/expired-tui-120.pane.txt" };
  it.each(Object.entries(busy))("%s at work or at its prompt, though its conversation quotes the sign-in screen", async (name, file) => {
    const a = agent(name, pane(file)); a.monitor();
    expect((await a.seen()).reason).not.toBe("auth");
    const quoted = pane(login[name]!).trimEnd() + "\n";
    expect((await a.seen(quoted + pane(file))).reason).not.toBe("auth");
    expect((await a.seen(quoted + pane(ready[name]!))).reason).not.toBe("auth");
  });
  it.each(["claude-code", "codex", "kiro-cli"])("%s signed in again at its own screen: not paused any more, with the old screen still above its prompt", async name => {
    const a = agent(name, pane(login[name]!)); a.monitor(); expect(await a.seen()).toEqual(SIGNED_OUT);
    expect((await a.seen(pane(login[name]!).trimEnd() + "\n" + pane(busy[name]!))).reason).not.toBe("auth");
    expect(a.d.signInNeeded()).toBeNull();
  });
  it.each([true, false])("reads that overlap: a sign-in read that ends after a newer read of a working pane says nothing (output seen meanwhile: %s; #5909 review)", async outputSeen => {
    const a = agent("codex", ""), menu = pane(login.codex!), work = pane(busy.codex!), reads: ((p: string) => void)[] = [];
    a.d.tmux.capturePane = () => new Promise<string>(done => { reads.push(done); });
    a.monitor(); await vi.advanceTimersByTimeAsync(5_000); expect(reads).toHaveLength(1);
    reads.shift()!(menu); await vi.advanceTimersByTimeAsync(0); a.d.clearInteractionConfirmation(); expect(a.d.signInSeen).not.toBeNull();
    await vi.advanceTimersByTimeAsync(5_000); const late = reads.splice(0); expect(late).toHaveLength(1);      // the poll at 10 s hangs
    await vi.advanceTimersByTimeAsync(1_000); const query = a.d.captureAndEvaluateInstanceState("state_query"); await vi.advanceTimersByTimeAsync(0);
    reads.splice(0).forEach(done => done(work)); await query; expect(a.d.signInNeeded()).toBeNull();
    if (!outputSeen) a.d.instanceStateLastOutputAt = 0;
    late.forEach(done => done(menu)); await vi.advanceTimersByTimeAsync(0);
    expect(a.d.signInNeeded()).toBeNull(); expect(a.d.signInSeen).toBeNull();
  });
  it.each([false, true])("any newer read without the screen ends it at once, whichever monitor made it (overtaken by output: %s)", async overtaken => {
    const a = agent("codex", pane(login.codex!)); a.monitor(); await a.seen(); expect(a.d.signInNeeded()).toBe("screen");
    a.d.tmux.capturePane = async () => { if (overtaken) a.d.instanceStateLastOutputAt = Date.now() + 1; return pane(busy.codex!); };
    await a.d.captureAndEvaluateInstanceState("state_query"); expect(a.d.signInNeeded()).toBeNull();
  });
  it("after a gap in the reads the screen has to be confirmed again (#5909 review)", async () => {
    const a = agent("codex", ""), menu = pane(login.codex!), read = async (p: string | null) => { a.d.tmux.capturePane = async () => { if (p === null) throw Error("no read"); return p; };
      await a.d.captureAndEvaluateInstanceState("state_query"); a.d.clearInteractionConfirmation(); };
    await read(menu); expect(a.d.signInNeeded()).toBeNull();
    for (let i = 0; i < 4; i++) { await vi.advanceTimersByTimeAsync(5_000); await read(null); }
    await read(menu); expect(a.d.signInNeeded()).toBeNull();
    await vi.advanceTimersByTimeAsync(1_000); await read(menu); expect(a.d.signInNeeded()).toBe("screen");
  });
  it("a sign-in that Claude said had ended: paused while it waits, not while it works, gone when it answers", async () => {
    const a = agent("claude-code", pane("claude-2.1.348-after-turn.pane.txt"));
    a.d.noteClaudeSignInLost(null);
    expect(a.d.signInNeeded()).toBe("ended");
    expect(await a.seen()).toEqual(SIGNED_OUT);
    expect(agentPresence({ process: "running", execution: "working", signedOut: "ended" })).toEqual({ state: "working" });
    a.d.endClaudeSignInLost(); expect(a.d.signInNeeded()).toBeNull();
    expect((await a.seen()).reason).not.toBe("auth");
  });
  it("text that only looks like a failed sign-in doesn't count", () => {
    const a = agent("kiro-cli", ""), ep = a.d.backend.getErrorPatterns().find((e: any) => e.type === "auth_error");
    a.d.emitErrorPattern(ep, "auth", "You are not logged in", Date.now());
    expect(a.d.signInNeeded()).toBeNull();
  });
  it("a new start of the CLI forgets the old screen", async () => {
    const a = agent("codex", pane(login.codex!)); a.monitor(); await a.seen(); expect(a.d.signInNeeded()).toBe("screen");
    a.d.spawnGeneration++; expect(a.d.signInNeeded()).toBeNull();
  });
  it("a stopped, paused or crashed agent keeps its own state", () => {
    expect(agentPresence({ process: "stopped", execution: null, signedOut: "screen" })).toEqual({ state: "paused", reason: "stopped" });
    expect(agentPresence({ process: "paused", execution: null, pauseReason: "idle", signedOut: "ended" })).toEqual({ state: "idle" });
    expect(agentPresence({ process: "paused", execution: null, pauseReason: "quota", signedOut: "screen" })).toEqual({ state: "paused", reason: "quota" });
  });
});

describe("the agents that can take no Hub question", () => {
  it("one that runs over ACP or in the Windows runtime; a paused or busy one can", () => {
    const { fm } = agent("claude-code", ""), of = (config: object) => { fm.lifecycle.daemons.delete("worker"); fm.fleetConfig.instances.worker = { working_directory: "/tmp", ...config }; return fm.hubQuestionRefusal("worker"); };
    expect(fm.hubQuestionRefusal("worker")).toBeNull();
    expect(of({ backend: "opencode", cli_adapter: "acp" })).toBe("acp");
    expect(of({ backend: "codex", runtime: "windows", native_adapter: "exec", machine_id: "m" })).toBe("windows");
    expect(of({ backend: "claude-code" })).toBeNull();
  });
});
