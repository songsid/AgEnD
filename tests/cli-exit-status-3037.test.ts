import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Daemon } from "../src/daemon.js";
import { DEFAULT_INSTANCE_CONFIG } from "../src/config.js";
import { TmuxManager } from "../src/tmux-manager.js";

const roots: string[] = [];
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function rig(provider = "claude") {
  vi.useFakeTimers();
  const root = mkdtempSync(join(tmpdir(), "agend-cli-exit-3037-")); roots.push(root);
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  const daemon = new Daemon("worker", { ...structuredClone(DEFAULT_INSTANCE_CONFIG), working_directory: root,
    restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0, health_check_interval_ms: 25 },
  }, root, false, { binaryName: provider, getErrorPatterns: () => [] } as never, undefined, { child: () => logger } as never);
  const read = vi.fn(async () => "1  1234\n");
  const manager = new TmuxManager("private-exit-test", "@1", undefined, { isFor: () => true, read });
  const kill = vi.spyOn(manager, "killWindow").mockResolvedValue();
  vi.spyOn(manager, "capturePaneWithHistory").mockResolvedValue("CLI closed its terminal");
  const d = daemon as any; d.tmux = manager;
  d.stopInstanceStateMonitor = vi.fn(); d.startInstanceStateMonitor = vi.fn();
  d.checkMcpServerAlive = vi.fn(); d.spawnClaudeWindow = vi.fn();
  const ended = vi.fn(); daemon.on("supervision_ended", ended);
  return { daemon, d, read, kill, ended, logger };
}
it.each(["claude", "codex"])("%s waits for the real zero status after tmux first reports only a dead PTY", async provider => {
  const r = rig(provider);
  r.read.mockResolvedValueOnce("1  1234\n").mockResolvedValue("1 0 1234\n");
  r.d.startHealthCheck(); await vi.advanceTimersByTimeAsync(25);
  expect(r.kill).not.toHaveBeenCalled(); expect(r.ended).not.toHaveBeenCalled();
  // Its MCP child goes away on an ordinary CLI shutdown too; it must not schedule a competing revival.
  expect(r.d.checkMcpServerAlive).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1_250);
  expect(r.ended).toHaveBeenCalledOnce(); expect(r.ended.mock.calls[0][0]).toMatchObject({ name: "worker", exitCode: 0 });
  expect(r.daemon.getProcessStatus()).toBe("stopped"); expect(r.d.healthCheckPaused).toBe(true);
  expect(r.d.crashCount).toBe(0); expect(r.d.spawnClaudeWindow).not.toHaveBeenCalled(); expect(r.kill).toHaveBeenCalledOnce();
});
it("an eventually nonzero exit stays a crash, never a normal-exit offer", async () => {
  const r = rig(); r.read.mockResolvedValueOnce("1  1234\n").mockResolvedValue("1 7 1234\n");
  r.d.startHealthCheck(); await vi.advanceTimersByTimeAsync(1_275);
  expect(r.daemon.getProcessStatus()).toBe("crashed"); expect(r.ended.mock.calls[0][0].exitCode).not.toBe(0);
  expect(r.logger.warn).toHaveBeenCalledWith(expect.objectContaining({ exitCode: 7 }), expect.stringContaining("process exited"));
});
it("a permanently missing status is bounded and is never guessed to be zero", async () => {
  const r = rig(); r.d.startHealthCheck(); await vi.advanceTimersByTimeAsync(2_025);
  expect(r.read.mock.calls.length).toBeGreaterThan(1); expect(r.read.mock.calls.length).toBeLessThanOrEqual(5);
  expect(r.daemon.getProcessStatus()).toBe("crashed"); expect(r.d.healthCheckPaused).toBe(true);
  expect(r.ended).toHaveBeenCalledOnce(); expect(r.ended.mock.calls[0][0].exitCode).toBeUndefined();
});
it("failed status rechecks retain unknown rather than inventing a normal exit", async () => {
  const r = rig(); r.read.mockResolvedValueOnce("1  1234\n").mockResolvedValue("");
  r.d.startHealthCheck(); await vi.advanceTimersByTimeAsync(1_275);
  expect(r.ended).toHaveBeenCalledOnce(); expect(r.ended.mock.calls[0][0].exitCode).toBeUndefined();
  expect(r.daemon.getProcessStatus()).toBe("crashed"); expect(r.read).toHaveBeenCalledTimes(5);
});
it("a positively live CLI still receives its MCP liveness check", async () => {
  const r = rig(); r.read.mockResolvedValue("0  \n");
  r.d.startHealthCheck(); await vi.advanceTimersByTimeAsync(25);
  expect(r.d.checkMcpServerAlive).toHaveBeenCalledOnce(); expect(r.ended).not.toHaveBeenCalled();
  expect(r.kill).not.toHaveBeenCalled(); expect(r.d.healthCheckTimer).not.toBeNull();
});
it("a changed launch during the exit-status wait cannot stop or report on the replacement", async () => {
  const r = rig(); r.read.mockResolvedValueOnce("1  1234\n").mockResolvedValue("1 0 1234\n");
  r.d.startHealthCheck(); await vi.advanceTimersByTimeAsync(25); r.d.spawnGeneration++;
  await vi.advanceTimersByTimeAsync(250);
  expect(r.ended).not.toHaveBeenCalled(); expect(r.kill).not.toHaveBeenCalled(); expect(r.d.spawnClaudeWindow).not.toHaveBeenCalled();
});
it("a pane that is alive on recheck is monitored again without an exit or respawn", async () => {
  const r = rig(); r.read.mockResolvedValueOnce("1  1234\n").mockResolvedValue("0  1234\n");
  r.d.startHealthCheck(); await vi.advanceTimersByTimeAsync(275);
  expect(r.ended).not.toHaveBeenCalled(); expect(r.kill).not.toHaveBeenCalled(); expect(r.d.spawnClaudeWindow).not.toHaveBeenCalled();
  expect(r.d.healthCheckTimer).not.toBeNull();
});

// #5867: pipe-pane belongs to the window. Exercise the real health tick and
// log attachment, replacing only the dead window and the physical launch.
async function crash(opts: { fresh?: boolean; conflict?: boolean; lightweight?: boolean; firstFailed?: boolean; spawnFailed?: boolean; attachFailed?: boolean; hold?: "launch" | "pipe" | "snapshot" } = {}) {
  const { d, read, logger } = rig();
  d.config.restart_policy.max_retries = 1;
  d.config.lightweight = !!opts.lightweight;
  d.paneTransport = { listWindows: async () => [] };
  d.checkpointSessionId = vi.fn();
  d.resetTranscriptBeforeAdmission = async () => true;
  d.writeRotationSnapshot = vi.fn();
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  d.injectSnapshotMessage = vi.fn(async () => { if (opts.hold === "snapshot") await pending; });
  d.reconcileQueuedHandoffs = vi.fn(async () => {});
  const status = vi.spyOn(d, "setProcessStatus");
  read.mockResolvedValue("1 7 1234\n");
  if (opts.conflict) d.tmux.capturePaneWithHistory.mockResolvedValue("Session is currently running");
  const oldPipe = vi.spyOn(d.tmux, "pipeOutput").mockResolvedValue(undefined);
  if (opts.firstFailed) {
    oldPipe.mockRejectedValueOnce(new Error("dead before attach"));
    await d.attachPipePaneLog();
    expect(logger.warn).toHaveBeenCalledWith(expect.anything(), expect.stringContaining("Failed to attach pipe-pane"));
  }
  const pipe = vi.fn(async (_path: string) => { if (opts.hold === "pipe") await pending; });
  if (opts.attachFailed) pipe.mockRejectedValueOnce(new Error("pipe unavailable"));
  const recovered = vi.fn();
  d.on("crash_respawn", recovered);
  d.spawnClaudeWindow.mockImplementation(async () => {
    if (opts.spawnFailed) throw new Error("launch failed");
    d.tmux = { getWindowId: () => "@2", pipeOutput: pipe, getPaneStatus: async () => ({ alive: true }) };
    if (opts.hold === "launch") await pending;
    return !opts.fresh;
  });
  d.startHealthCheck();
  await vi.advanceTimersByTimeAsync(opts.conflict ? 2025 : 1025);
  expect(d.spawnClaudeWindow).toHaveBeenCalledOnce();
  expect(oldPipe).toHaveBeenCalledTimes(opts.firstFailed ? 1 : 0);
  return { d, pipe, recovered, logger, release, status };
}

it.each([{}, { fresh: true }, { firstFailed: true }, { conflict: true, fresh: true }])(
  "reattaches output.log to the replacement before announcing recovery %j", async opts => {
    const { d, pipe, recovered } = await crash(opts);
    expect(recovered).toHaveBeenCalledOnce();
    expect(pipe.mock.calls).toEqual([[join(d.instanceDir, "output.log")]]);
    expect(pipe.mock.invocationCallOrder[0]).toBeLessThan(recovered.mock.invocationCallOrder[0]!);
  },
);
it("does not enable logging on lightweight recovery", async () => {
  const { pipe, recovered } = await crash({ lightweight: true });
  expect(recovered).toHaveBeenCalledOnce();
  expect(pipe).not.toHaveBeenCalled();
});
it("does not attach or announce recovery when launch fails", async () => {
  const { pipe, recovered } = await crash({ spawnFailed: true });
  expect(recovered).not.toHaveBeenCalled();
  expect(pipe).not.toHaveBeenCalled();
});
it("warns on a failed reattach without losing the recovered CLI", async () => {
  const { logger, recovered } = await crash({ attachFailed: true });
  expect(logger.warn).toHaveBeenCalledWith(expect.anything(), expect.stringContaining("Failed to attach pipe-pane"));
  expect(recovered).toHaveBeenCalledOnce();
});

it.each(["pane", "generation"])("drops the attach if the %s changes during rotation", async change => {
  const { d } = rig();
  const original = vi.spyOn(d.tmux, "pipeOutput").mockResolvedValue(undefined);
  const replacement = vi.fn(async () => {});
  const attaching = d.attachPipePaneLog();
  if (change === "pane") d.tmux = { pipeOutput: replacement };
  else d.spawnGeneration++;
  await attaching;
  expect(original).not.toHaveBeenCalled();
  expect(replacement).not.toHaveBeenCalled();
});

it.each([
  { conflict: false, fresh: false, change: "stop" },
  { conflict: true, fresh: true, change: "stop" },
  { conflict: false, fresh: false, change: "pane" },
  { conflict: false, fresh: true, change: "generation" },
  { conflict: true, fresh: true, change: "generation" },
])("cancels stale recovery while pipeOutput waits %j", async opts => {
  const { d, pipe, recovered, release, status } = await crash({ ...opts, hold: "pipe" });
  expect(pipe).toHaveBeenCalledOnce();
  const snapshot = join(d.instanceDir, "rotation-state.json");
  writeFileSync(snapshot, "next launch");
  if (opts.change === "stop") d.freezeRuntimeMonitors();
  else if (opts.change === "pane") d.tmux = { getWindowId: () => "@3" };
  else d.spawnGeneration++;
  release();
  await vi.advanceTimersByTimeAsync(0);
  expect(readFileSync(snapshot, "utf8")).toBe("next launch");
  expect(d.injectSnapshotMessage).not.toHaveBeenCalled();
  expect(status).not.toHaveBeenCalledWith("running");
  expect(d.reconcileQueuedHandoffs).not.toHaveBeenCalled();
  expect(recovered).not.toHaveBeenCalled();
  if (opts.change === "stop") expect(d.healthCheckTimer).toBeNull();
  else expect(d.healthCheckTimer).not.toBeNull();
});

it.each(["launch", "snapshot"] as const)("does not announce recovery after a stop during %s", async hold => {
  const { d, pipe, recovered, release, status } = await crash({ fresh: true, hold });
  if (hold === "snapshot") expect(d.injectSnapshotMessage).toHaveBeenCalledOnce();
  d.freezeRuntimeMonitors();
  release();
  await vi.advanceTimersByTimeAsync(0);
  expect(pipe).toHaveBeenCalledTimes(hold === "launch" ? 0 : 1);
  expect(status).not.toHaveBeenCalledWith("running");
  expect(d.reconcileQueuedHandoffs).not.toHaveBeenCalled();
  expect(recovered).not.toHaveBeenCalled();
});
