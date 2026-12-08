import * as daemonModule from "../src/daemon.js";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TmuxManager } from "../src/tmux-manager.js";
import { resetTmuxResolution } from "../src/tmux-binary.js";
import { realGuardDeps } from "../src/bundled-tmux-guard.js";

/**
 * sol (PR-B round 5, B1): a createWindow() whose exec timed out may still have
 * created the window while its id was never learned. killWindowConfirmed()
 * must find it by NAME, remove it, and confirm absence; it never reports a
 * clean result on a guess.
 */
function have(bin: string): boolean {
  try { execFileSync(bin, ["-L", "agend-test-availability", "-V"], { stdio: "ignore" }); return true; } catch { return false; }
}
// M-3823: kill-server returning is not a teardown barrier for an immediate new-session on that same socket.
// A fresh socket per case keeps the next test from connecting to the previous server while it exits (26.04 CI).
let SOCK = `agtkw${process.pid}-uninitialized`;
const ORIGINAL_TMUX_TMPDIR = process.env.TMUX_TMPDIR;
let socketRoot: string;
beforeEach(() => {
  SOCK = `agtkw${process.pid}-${randomUUID()}`;
  // Keep the Unix socket address short, and own its dead files as well as the live server.
  socketRoot = realpathSync(mkdtempSync("/tmp/agtkw-"));
  process.env.TMUX_TMPDIR = socketRoot;
});
const tmux = (...args: string[]) => execFileSync("tmux", ["-L", SOCK, ...args], { encoding: "utf8" });

const ORIGINAL_PATH = process.env.PATH ?? "";
// M-2457: TmuxManager runs AGEND_TMUX_BIN (else the bundle), never PATH's tmux. Point it at the tmux this file's own
// server runs, so client and server are one binary; a failing wrapper replaces it for a single test.
const SYSTEM_TMUX = (() => { try { return execFileSync("sh", ["-c", "command -v tmux"], { encoding: "utf8" }).trim(); } catch { return ""; } })();
const useTmux = (bin: string) => { process.env.AGEND_TMUX_BIN = bin; resetTmuxResolution(); };
const PREV_BIN = process.env.AGEND_TMUX_BIN;
if (SYSTEM_TMUX) useTmux(SYSTEM_TMUX);
afterEach(() => {
  vi.unstubAllEnvs();
  process.env.PATH = ORIGINAL_PATH;
  if (SYSTEM_TMUX) useTmux(SYSTEM_TMUX);
  try { tmux("kill-server"); } catch { /* gone */ }
  TmuxManager.setSocketName(null);
  if (ORIGINAL_TMUX_TMPDIR === undefined) delete process.env.TMUX_TMPDIR;
  else process.env.TMUX_TMPDIR = ORIGINAL_TMUX_TMPDIR;
  rmSync(socketRoot, { recursive: true, force: true });
});

/** AgEnD's tmux becomes a wrapper that fails (exit 75) for the given subcommand and execs the real tmux otherwise. */
function failingTmux(subcommand: string): string {
  const dir = mkdtempSync(join(tmpdir(), "agend-tmuxwrap-"));
  writeFileSync(join(dir, "tmux"), `#!/bin/sh\nfor a in "$@"; do if [ "$a" = ${subcommand} ]; then exit 75; fi; done\nexec "${SYSTEM_TMUX}" "$@"\n`);
  chmodSync(join(dir, "tmux"), 0o755);
  useTmux(join(dir, "tmux"));
  return dir;
}

describe.skipIf(!have("tmux"))("TmuxManager.killWindowConfirmed", () => {
  it("M-4261: A’s stale id cannot kill B’s window on a fresh server", async () => {
    TmuxManager.setSocketName(SOCK);
    const id = tmux("-f", "/dev/null", "new-session", "-d", "-s", "s", "-n", "agent-b", "-P", "-F", "#{window_id}", "sleep 100").trim();
    const instanceDir = join(socketRoot, "agent-a");
    mkdirSync(instanceDir);
    writeFileSync(join(instanceDir, "window-id"), id);
    const checkpointSessionId = vi.fn();
    const self = {
      name: "agent-a", instanceDir, tmuxSessionName: "s",
      checkpointSessionId,
    };
    await (daemonModule.Daemon.prototype as any).retireSavedTmuxWindow.call(self);
    expect(checkpointSessionId).not.toHaveBeenCalled();
    const bound = new TmuxManager("s", id);
    expect(await bound.killWindowIfNamed("agent-a")).toBe(false); // orphan stop also uses the guard
    expect(tmux("display-message", "-p", "-t", id, "#{window_name}").trim()).toBe("agent-b");
  });

  it("M-4261: startup checks Unicode names without a UTF-8 locale and rechecks after checkpointing", async () => {
    TmuxManager.setSocketName(SOCK);
    for (const name of ["LANG", "LC_ALL", "LC_CTYPE"]) vi.stubEnv(name, undefined);
    tmux("-f", "/dev/null", "new-session", "-d", "-s", "s", "-n", "keeper", "sleep 100");
    const id = tmux("new-window", "-a", "-t", "s", "-n", "agent-企劃", "-P", "-F", "#{window_id}", "sleep 100").trim();
    const instanceDir = join(socketRoot, "agent-a");
    mkdirSync(instanceDir);
    writeFileSync(join(instanceDir, "window-id"), id);
    const checkpointSessionId = vi.fn().mockImplementationOnce(() => { tmux("rename-window", "-t", id, "agent-b"); });
    const self = {
      name: "agent-企劃", instanceDir, tmuxSessionName: "s",
      checkpointSessionId,
    };
    await (daemonModule.Daemon.prototype as any).retireSavedTmuxWindow.call(self);
    expect(checkpointSessionId).toHaveBeenCalledOnce();
    expect(tmux("display-message", "-p", "-t", id, "#{window_name}").trim()).toBe("agent-b");
    expect(await new TmuxManager("s", id).killWindowIfNamed("agent-b")).toBe(true);

    const owned = tmux("new-window", "-a", "-t", "s", "-n", "agent-企劃", "-P", "-F", "#{window_id}", "sleep 100").trim();
    writeFileSync(join(instanceDir, "window-id"), owned);
    await (daemonModule.Daemon.prototype as any).retireSavedTmuxWindow.call({ ...self, logger: { info: vi.fn() } });
    expect(checkpointSessionId).toHaveBeenCalledTimes(2);
    expect(tmux("list-windows", "-t", "s", "-F", "#{window_name}").trim()).toBe("keeper");
  });

  it("kills a window known only by name and confirms it is gone", async () => {
    TmuxManager.setSocketName(SOCK);
    tmux("-f", "/dev/null", "new-session", "-d", "-s", "s", "-x", "80", "-y", "24", "sleep 100");
    expect(tmux("display-message", "-p", "#{socket_path}")).toContain(`${socketRoot}/`);
    // `-a` (insert after current) as production createWindow does: a bare
    // `new-window -t s` right after a fresh `new-session -d` races tmux's
    // window indexing and fails with "index 0 in use" about 40% of the time.
    tmux("new-window", "-a", "-t", "s", "-n", "agend-login-codex", "sleep 100");   // the id is never captured
    const tm = new TmuxManager("s", "");
    (tm as unknown as { pendingWindowName: string | null }).pendingWindowName = "agend-login-codex";
    expect(tmux("list-windows", "-t", "s", "-F", "#{window_name}")).toContain("agend-login-codex");
    expect(await tm.killWindowConfirmed()).toBe(true);
    expect(tmux("list-windows", "-t", "s", "-F", "#{window_name}")).not.toContain("agend-login-codex");
  });

  it("returns true for a window that never existed and false when tmux cannot be asked", async () => {
    TmuxManager.setSocketName(SOCK);
    tmux("-f", "/dev/null", "new-session", "-d", "-s", "s", "sleep 100");
    const tm = new TmuxManager("s", "");
    (tm as unknown as { pendingWindowName: string | null }).pendingWindowName = "agend-login-never";
    expect(await tm.killWindowConfirmed()).toBe(true);
    tmux("kill-server");
    // kill-server acknowledges the command before its listener has necessarily closed.
    // Keep the absent-server assertion separate from the transient shutdown state.
    const guard = realGuardDeps(socketRoot, false, SOCK);
    await expect.poll(() => guard.accepts(SOCK), { timeout: 5_000 }).toBe(false);
    // No server at all: positively no window either.
    expect(await tm.killWindowConfirmed()).toBe(true);
    // Unknown (socket exists but tmux cannot answer) is exercised at the unit level via the LoginTmux seam.
  });

  it("B1 (round 7): duplicates by name are all killed (in parallel) and confirmed", async () => {
    TmuxManager.setSocketName(SOCK);
    tmux("-f", "/dev/null", "new-session", "-d", "-s", "s", "sleep 100");
    for (let i = 0; i < 3; i++) tmux("new-window", "-a", "-t", "s", "-n", "agend-login-dup", "sleep 100");
    const tm = new TmuxManager("s", "");
    (tm as unknown as { pendingWindowName: string | null }).pendingWindowName = "agend-login-dup";
    expect(tmux("list-windows", "-t", "s", "-F", "#{window_name}").split("\n").filter(n => n === "agend-login-dup")).toHaveLength(3);
    expect(await tm.killWindowConfirmed()).toBe(true);
    expect(tmux("list-windows", "-t", "s", "-F", "#{window_name}")).not.toContain("agend-login-dup");
  });

  it("B1 (round 7): createWindow fails CLOSED when the duplicate check cannot run — no window is created", async () => {
    TmuxManager.setSocketName(SOCK);
    tmux("-f", "/dev/null", "new-session", "-d", "-s", "s", "sleep 100");
    const dir = failingTmux("list-windows");
    try {
      const tm = new TmuxManager("s", "");
      await expect(tm.createWindow("sleep 100", "/tmp", "agend-login-x")).rejects.toThrow();
    } finally {
      useTmux(SYSTEM_TMUX);
      rmSync(dir, { recursive: true, force: true });
    }
    expect(tmux("list-windows", "-t", "s", "-F", "#{window_name}")).not.toContain("agend-login-x");
  });

  it("B1 (round 7): ensureSession rejects when has-session cannot be determined instead of creating a session on a guess", async () => {
    TmuxManager.setSocketName(SOCK);
    const dir = failingTmux("has-session");
    try {
      await expect(TmuxManager.ensureSession("s2")).rejects.toThrow(/could not be determined/);
    } finally {
      useTmux(SYSTEM_TMUX);
      rmSync(dir, { recursive: true, force: true });
    }
    expect(await TmuxManager.sessionExistsStrict("s2")).toBe(false);         // positively absent (no server) → false, no throw
  });

  it("by id: kills and confirms, and is idempotent", async () => {
    TmuxManager.setSocketName(SOCK);
    tmux("-f", "/dev/null", "new-session", "-d", "-s", "s", "sleep 100");
    const tm = new TmuxManager("s", "");
    const id = await tm.createWindow("sleep 100", "/tmp", "agend-login-grok");
    expect(id).toMatch(/^@\d+$/);
    expect(await tm.killWindowConfirmed()).toBe(true);
    expect(await tm.killWindowConfirmed()).toBe(true);
    expect(tmux("list-windows", "-t", "s", "-F", "#{window_id}")).not.toContain(id);
  });
});

// Real OS acceptance for #2806: two harmless processes, exclusively our socket.
describe.skipIf(!have("tmux"))("#2806 failed startup cannot kill the active neighbour", () => {
  it("leaves both windows alive when disposal runs before the failed daemon owns a window", async () => {
    const { Daemon } = daemonModule;
    const { InstanceLifecycle } = await import("../src/instance-lifecycle.js");
    TmuxManager.setSocketName(SOCK);
    tmux("-f", "/dev/null", "new-session", "-d", "-s", "s", "-n", "neighbour", "sleep 100");
    tmux("new-window", "-a", "-t", "s", "-n", "other", "sleep 100");
    const neighbour = tmux("list-windows", "-t", "s", "-F", "#{window_id} #{window_name}")
      .trim().split("\n").find(line => line.endsWith(" neighbour"))!.split(" ")[0];
    tmux("select-window", "-t", `s:${neighbour}`);
    const pid = await TmuxManager.getPanePid("s", neighbour);
    expect(pid).toBeGreaterThan(1);
    // Proves the dangerous empty selector really resolves to this neighbour.
    expect(Number(tmux("list-panes", "-t", "s:", "-F", "#{pane_pid}").trim())).toBe(pid);
    const dir = mkdtempSync(join(tmpdir(), "agend-pre-window-"));
    try {
      const logger = { info() {}, debug() {}, warn() {}, error() {} };
      const daemon = new Daemon("failed", { working_directory: dir, log_level: "silent" } as any,
        dir, false, undefined, undefined, { child: () => logger } as any) as any;
      daemon.tmuxSessionName = "s";
      daemon.tmux = new TmuxManager("s", "");
      daemon.start = async () => { throw new Error("retained session needs repair"); };
      await expect(InstanceLifecycle.startOrDispose(daemon, "failed", logger as any)).rejects.toThrow("retained session needs repair");
      // Allow a mistakenly signalled process to be reaped before testing liveness.
      await new Promise(resolve => setTimeout(resolve, 100));
      expect(process.kill(pid!, 0)).toBe(true);
      expect(tmux("list-windows", "-t", "s", "-F", "#{window_id}").trim().split("\n")).toHaveLength(2);
      // Owned cleanup still works and only kills its exact window.
      const owned = new TmuxManager("s", neighbour);
      daemon.tmux = owned;
      await daemon.killProcessTree("SIGTERM", "private acceptance: owned pane only");
      await expect.poll(() => owned.getPaneStatus()).toBeNull();
      expect(await owned.killWindowConfirmed()).toBe(true);
      expect(tmux("list-windows", "-t", "s", "-F", "#{window_name}").trim()).toBe("other");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

// Leave the environment as found for the rest of this worker.
afterAll(() => { if (PREV_BIN === undefined) delete process.env.AGEND_TMUX_BIN; else process.env.AGEND_TMUX_BIN = PREV_BIN; resetTmuxResolution(); });
