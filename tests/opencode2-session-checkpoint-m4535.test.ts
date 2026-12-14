/**
 * M-4535: OpenCode 2 allocates its --session id in memory inside buildCommand().
 * Persist <instanceDir>/session-id immediately when startup/wake succeeds and
 * on idle observations (just like opencode 1.x), so a SIGKILL, OOM or host
 * reboot before stop/pause resumes the same conversation instead of starting fresh.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Daemon } from "../src/daemon.js";
import type { Logger } from "../src/logger.js";
import { OpenCode2Backend } from "../src/backend/opencode2.js";
import * as discovery from "../src/backend/opencode2-probe.js";
import type { CliBackendConfig } from "../src/backend/types.js";
import type { TmuxManager } from "../src/tmux-manager.js";

const rootLogger = pino({ level: "silent" }) as Logger;
type AnyDaemon = Record<string, any>;

let root: string;
let instanceDir: string;
let binPath: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "agend-m4535-"));
  instanceDir = join(root, "instances", "oc2-agent");
  mkdirSync(instanceDir, { recursive: true, mode: 0o700 });
  binPath = join(root, "opencode");
  writeFileSync(binPath, "#!/bin/sh\n", { mode: 0o755 });
  vi.spyOn(discovery, "discoverOpenCode2").mockResolvedValue({ path: binPath, version: "2.5.1" });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
});

const savedSessionFile = () => {
  const p = join(instanceDir, "session-id");
  return existsSync(p) ? readFileSync(p, "utf8").trim() : null;
};
const savedOwnerFile = () => {
  const p = join(instanceDir, "session-id.backend");
  return existsSync(p) ? readFileSync(p, "utf8").trim() : null;
};

async function makeInstance(opts: { alive?: boolean; skipResume?: boolean } = {}) {
  const backend = new OpenCode2Backend(instanceDir);
  await backend.assertLaunchSupported();
  const d = new Daemon("oc2-agent", {
    working_directory: root,
    backend: "opencode2",
    restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0, health_check_interval_ms: 1_000 },
    context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 },
    hang_detector: { enabled: false, timeout_minutes: 10, idle_debounce_ms: 10 },
    log_level: "silent",
  } as any, instanceDir, false, backend, undefined, rootLogger) as AnyDaemon;

  const commands: string[] = [];
  d.tmux = {
    killWindow: vi.fn().mockResolvedValue(undefined),
    capturePaneWithHistory: vi.fn().mockResolvedValue("shift+tab agents  ctrl+p commands"),
  } as unknown as TmuxManager;
  d.killProcessTree = vi.fn().mockResolvedValue(undefined);
  d.noteStartupPaneForBackendOutage = vi.fn().mockResolvedValue(undefined);
  d.failStartupIfBackendUnreachable = vi.fn().mockResolvedValue(undefined);
  d.beginSpawn = vi.fn();
  d.endSpawn = vi.fn();
  d.skipResume = opts.skipResume ?? false;

  const config = (): CliBackendConfig => ({
    instanceName: "oc2-agent",
    workingDirectory: root,
    instanceDir,
    instructions: "fixture",
    model: "local/probe",
    mcpServers: {},
    skipResume: d.skipResume,
  });

  d.trySpawn = vi.fn(async () => {
    const c = config();
    backend.writeConfig(c);
    commands.push(backend.buildCommand(c));
    return opts.alive ?? true;
  });

  return { d, backend, commands };
}

describe("M-4535: OpenCode 2 session-id checkpointing", () => {
  it("persists session-id at launch so killing without stop/pause resumes the exact same session", async () => {
    // First boot: fresh instanceDir, no session-id on disk yet.
    const first = await makeInstance({ alive: true });
    expect(savedSessionFile()).toBeNull();

    await first.d.spawnClaudeWindow();
    const launchedId = first.backend.getSessionId();
    expect(launchedId).toMatch(/^ses_[A-Za-z0-9]{26}$/);
    expect(first.commands).toHaveLength(1);
    expect(first.commands[0]).toContain(`--standalone --session ${launchedId}`);
    // Checkpointed immediately at launch — before any idle edge, stop(), or pause().
    expect(savedSessionFile()).toBe(launchedId);
    expect(savedOwnerFile()).toBe("opencode2");

    // Simulate SIGKILL / OOM / host reboot: drop the first Daemon and Backend with no stop()/pause().
    const second = await makeInstance({ alive: true });
    await second.d.spawnClaudeWindow();
    expect(second.commands).toHaveLength(1);
    expect(second.commands[0]).toContain(`--standalone --session ${launchedId}`);
    expect(second.backend.getSessionId()).toBe(launchedId);
    expect(savedSessionFile()).toBe(launchedId);
  });

  it("checkpoints session-id on idle observations without rewriting when already current", async () => {
    const { d, backend } = await makeInstance({ alive: true });
    await d.spawnClaudeWindow();
    const id = backend.getSessionId()!;
    expect(savedSessionFile()).toBe(id);

    // Remove session-id as if launch persistence had been lost; idle observation must restore it.
    unlinkSync(join(instanceDir, "session-id"));
    expect(savedSessionFile()).toBeNull();

    const resetSpy = vi.spyOn(d, "resetInboundPresentation");
    const now = Date.now();
    d.instanceState = "working";
    d.applyInstanceStateSnapshot({ state: "idle", unchangedForMs: 0, observedAt: now, stateChangedAt: now });
    expect(savedSessionFile()).toBe(id);
    expect(resetSpy).not.toHaveBeenCalled();

    // A repeated idle observation with the same id is a no-op (no spurious inbound reset).
    d.applyInstanceStateSnapshot({ state: "idle", unchangedForMs: 1_000, observedAt: now + 1_000, stateChangedAt: now });
    expect(savedSessionFile()).toBe(id);
    expect(resetSpy).not.toHaveBeenCalled();
  });

  it.each([
    [false, /CLI startup failed with a session to resume/],
    [true, /CLI failed to start after retry/],
  ])("does not persist an unstarted session-id when launch fails (skipResume=%s)", async (skipResume, pattern) => {
    const { d } = await makeInstance({ alive: false, skipResume });
    await expect(d.spawnClaudeWindow()).rejects.toThrow(pattern);
    expect(savedSessionFile()).toBeNull();
  });

  it("persists the newly allocated session-id after a skipResume fresh start", async () => {
    const oldId = "ses_" + "a".repeat(26);
    writeFileSync(join(instanceDir, "session-id"), oldId);
    writeFileSync(join(instanceDir, "session-id.backend"), "opencode2");

    const { d, backend, commands } = await makeInstance({ alive: true, skipResume: true });
    await d.spawnClaudeWindow();

    const freshId = backend.getSessionId();
    expect(freshId).toMatch(/^ses_[A-Za-z0-9]{26}$/);
    expect(freshId).not.toBe(oldId);
    expect(commands[0]).toContain(`--standalone --session ${freshId}`);
    expect(savedSessionFile()).toBe(freshId);
  });

  it("persists session-id when waking from pause if no session-id file is on disk", async () => {
    const { d, backend } = await makeInstance({ alive: true });
    d.pauseWakeState = "paused";
    d.healthCheckPaused = true;
    d.autoPauseController = { wakeOnDeliver: async (fn: () => Promise<void>) => fn() };
    d.resetTranscriptBeforeAdmission = vi.fn().mockResolvedValue(true);
    d.clearErrorRecoveryGate = vi.fn();
    d.resumeRuntimeMonitors = vi.fn();
    d.publishWorkingState = vi.fn();
    d.broadcastFleetMessage = vi.fn();

    expect(savedSessionFile()).toBeNull();
    await d.wake(30_000, "message");

    const wokenId = backend.getSessionId();
    expect(wokenId).toMatch(/^ses_[A-Za-z0-9]{26}$/);
    expect(savedSessionFile()).toBe(wokenId);
  });
});
