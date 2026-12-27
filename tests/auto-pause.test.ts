import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { AutoPauseController, Daemon, readLastInboundAt, writeLastInboundAt } from "../src/daemon.js";
import { TopicCommands } from "../src/topic-commands.js";
import { TmuxManager } from "../src/tmux-manager.js";
import { tmuxBinary } from "../src/tmux-binary.js";
import pino from "pino";
import type { Logger } from "../src/logger.js";

const rootLogger = pino({ level: "silent" }) as Logger;

describe("AutoPauseController", () => {
  it("requests pause after the user-inactivity threshold while idle", () => {
    const controller = new AutoPauseController(15_000, 1_000);

    expect(controller.observe("idle", 1_000)).toBe(false);
    expect(controller.observe("idle", 15_999)).toBe(false);
    expect(controller.observe("idle", 16_000)).toBe(true);

    controller.markPaused(16_000);
    expect(controller.isPaused).toBe(true);
    expect(controller.lastPausedAt).toBe(16_000);
    expect(controller.observe("idle", 60_000)).toBe(false);
  });

  it("does not reset inactivity while working, but only pauses once idle", () => {
    const controller = new AutoPauseController(10_000, 0);

    expect(controller.observe("working", 9_000)).toBe(false);
    expect(controller.observe("working", 20_000)).toBe(false);
    expect(controller.observe("idle", 20_000)).toBe(true);
  });

  it("resets inactivity when a new channel message arrives", () => {
    const controller = new AutoPauseController(10_000, 0);
    controller.recordActivity(15_000);

    expect(controller.observe("idle", 20_000)).toBe(false);
    expect(controller.observe("idle", 25_000)).toBe(true);
  });

  it("persists the last inbound time across controller recreation", () => {
    const instanceDir = join(tmpdir(), `agend-last-inbound-${process.pid}-${Date.now()}`);
    mkdirSync(instanceDir, { recursive: true });
    try {
      writeLastInboundAt(instanceDir, 1_000);
      const restored = readLastInboundAt(instanceDir, 20_000);
      expect(restored).toBe(1_000);

      const restartedController = new AutoPauseController(10_000, restored!);
      expect(restartedController.observe("idle", 20_000)).toBe(true);
    } finally {
      rmSync(instanceDir, { recursive: true, force: true });
    }
  });

  it("disables auto-pause when threshold is zero", () => {
    const controller = new AutoPauseController(0);
    expect(controller.observe("idle", 0)).toBe(false);
    expect(controller.observe("idle", 60 * 60_000)).toBe(false);
  });

  it("wakes before delivery and returns to active", async () => {
    const controller = new AutoPauseController(1);
    controller.markPaused(100);
    const wake = vi.fn(async () => {});

    await controller.wakeOnDeliver(wake);

    expect(wake).toHaveBeenCalledOnce();
    expect(controller.isPaused).toBe(false);
  });

  it("stays paused when wake fails", async () => {
    const controller = new AutoPauseController(1);
    controller.markPaused(100);

    await expect(controller.wakeOnDeliver(async () => {
      throw new Error("ready timeout");
    })).rejects.toThrow("ready timeout");
    expect(controller.isPaused).toBe(true);
  });
});

/** Guard: our sessions must never appear on the live default server. */
function assertNoLiveLeak(listLive: () => string | null): void {
  const live = listLive();
  if (live === null) return;
  expect(live, "test session leaked onto the live tmux server").not.toMatch(/agend-(auto-pause|pause-soak)-/);
}

describe("Daemon auto-pause lifecycle", () => {
  const sessions: string[] = [];
  const dirs: string[] = [];
  // #1361: these tests need real panes, so tmux is not stubbed — but the
  // sessions must live on a private server, never the live default one.
  // TmuxManager.socketName is null until setSocketName.
  const TMUX_SOCKET = "agend-test-auto-pause";

  beforeEach(() => {
    TmuxManager.setSocketName(TMUX_SOCKET);
  });

  afterEach(async () => {
    await Promise.all(sessions.splice(0).map(name => TmuxManager.killSession(name)));
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
    try {
      execFileSync(tmuxBinary(), ["-L", TMUX_SOCKET, "kill-server"], { stdio: "ignore" });
    } catch { /* private server may not exist when nothing spawned */ }
    TmuxManager.setSocketName(null);
    // The global native guard rejects a default-socket call BEFORE execution,
    // including errors swallowed by cleanup. Never inspect the live server.
  });

  it("keeps General exempt even when auto_pause_after is configured", () => {
    const instanceDir = join(tmpdir(), `agend-general-no-auto-pause-${process.pid}-${Date.now()}`);
    dirs.push(instanceDir);
    mkdirSync(instanceDir, { recursive: true });
    const daemon = new Daemon("general-discord", {
      working_directory: "/tmp",
      general_topic: true,
      auto_pause_after: 1,
      restart_policy: { max_retries: 1, backoff: "linear", reset_after: 0 },
      context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 },
      log_level: "error",
    }, instanceDir, true, undefined, undefined, rootLogger);

    expect((daemon as any).autoPauseController.observe("idle", Date.now() + 24 * 60 * 60_000))
      .toBe(false);
  });

  it("#3035 review: an agent named general but unticked (general_topic: false) is a worker — it auto-pauses; named general alone still does not", () => {
    const make = (extra: Record<string, unknown>) => {
      const instanceDir = join(tmpdir(), `agend-general-unticked-${process.pid}-${Date.now()}-${Math.random()}`);
      dirs.push(instanceDir);
      mkdirSync(instanceDir, { recursive: true });
      return new Daemon("general", { working_directory: "/tmp", auto_pause_after: 1, ...extra,
        restart_policy: { max_retries: 1, backoff: "linear", reset_after: 0 }, context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 }, log_level: "error",
      } as never, instanceDir, true, undefined, undefined, rootLogger);
    };
    expect((make({ general_topic: false }) as any).autoPauseController.observe("idle", Date.now() + 2 * 60_000)).toBe(true);
    expect((make({}) as any).autoPauseController.observe("idle", Date.now() + 24 * 60 * 60_000)).toBe(false);
  });

  it("stops the pane process, preserves the window, and wakes before reuse", async () => {
    const session = `agend-auto-pause-${process.pid}-${Date.now()}`;
    const instanceDir = join(tmpdir(), session);
    sessions.push(session);
    dirs.push(instanceDir);
    mkdirSync(instanceDir, { recursive: true });

    await TmuxManager.ensureSession(session);
    const tmux = new TmuxManager(session, "");
    const windowId = await tmux.createWindow("env PS1='> ' bash --noprofile --norc", "/tmp", "auto-pause");
    await tmux.setRemainOnExit();
    await vi.waitFor(async () => expect((await tmux.capturePane()).trim()).toBe(">"), { timeout: 5_000 });   // M-5706: its idle prompt

    const daemon = new Daemon("auto-pause", {
      working_directory: "/tmp",
      auto_pause_after: 30,
      restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 },
      context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 },
      log_level: "error",
    }, instanceDir, false, {
      getQuitCommand: () => "exit",
      getSessionId: () => null,
      getReadyPattern: () => /^>$/m,
      getErrorPatterns: () => [{ pattern: /NEVER_MATCH/, type: "crash", action: "notify", message: "test" }],
      getRuntimeDialogs: () => [],
    } as any, undefined, rootLogger);
    (daemon as any).tmux = tmux;

    const paused = vi.fn(), resumed = vi.fn();
    daemon.on("auto_paused", paused);
    daemon.on("auto_woke", resumed);
    await daemon.pause("warm_cap");
    expect(paused).toHaveBeenCalledWith(expect.objectContaining({ reason: "warm_cap" }));

    expect(daemon.isPaused).toBe(true);
    expect(tmux.getWindowId()).toBe(windowId);
    expect(await tmux.isWindowAlive()).toBe(true);
    expect(await tmux.getPaneStatus()).toMatchObject({ alive: false });
    expect(existsSync(join(instanceDir, "paused"))).toBe(true);

    const trySpawn = vi.spyOn(daemon as any, "trySpawn").mockResolvedValue(true);
    (daemon as any).errorWaitingForRecovery = true;
    (daemon as any).errorDetectedAt = 100;
    (daemon as any).errorRecoveryDeadlineAt = 200;
    (daemon as any).activeErrorPatternKey = "auth_error:AUTH";
    await daemon.wake(1_000, "operator");
    expect(resumed).toHaveBeenCalledWith(expect.objectContaining({ reason: "operator", durationMs: expect.any(Number) }));
    expect(trySpawn).toHaveBeenCalledWith(true, 1_000);
    expect(daemon.isPaused).toBe(false);
    expect((daemon as any).errorWaitingForRecovery).toBe(false);
    expect((daemon as any).errorRecoveryDeadlineAt).toBe(0);
    expect((daemon as any).activeErrorPatternKey).toBeNull();
    expect(existsSync(join(instanceDir, "paused"))).toBe(false);
    (daemon as any).freezeRuntimeMonitors();
  });

  it("restores monitor timers without listener leaks across 10 pause/wake cycles", async () => {
    const session = `agend-pause-soak-${process.pid}-${Date.now()}`;
    const instanceDir = join(tmpdir(), session);
    sessions.push(session);
    dirs.push(instanceDir);
    mkdirSync(instanceDir, { recursive: true });

    await TmuxManager.ensureSession(session);
    const tmux = new TmuxManager(session, "");
    await tmux.createWindow("env PS1='> ' bash --noprofile --norc", "/tmp", "pause-soak");
    await tmux.setRemainOnExit();
    await vi.waitFor(async () => expect((await tmux.capturePane()).trim()).toBe(">"), { timeout: 5_000 });   // M-5706: its idle prompt

    const backend = {
      getQuitCommand: () => "exit",
      getSessionId: () => null,
      getReadyPattern: () => /^>$/m,
      getErrorPatterns: () => [{ pattern: /NEVER_MATCH/, type: "crash", action: "notify", message: "test" }],
      getRuntimeDialogs: () => [],
    } as any;
    const daemon = new Daemon("pause-soak", {
      working_directory: "/tmp",
      auto_pause_after: 30,
      restart_policy: { max_retries: 1, backoff: "linear", reset_after: 0 },
      context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 },
      log_level: "error",
    }, instanceDir, false, backend, undefined, rootLogger);
    (daemon as any).tmux = tmux;

    const transcript = {
      stop: vi.fn(), startPolling: vi.fn(), resetOffset: vi.fn(), initialize: vi.fn(async () => {}),
    };
    const guardian = { stop: vi.fn(), startWatching: vi.fn() };
    (daemon as any).transcriptMonitor = transcript;
    (daemon as any).guardian = guardian;
    vi.spyOn(daemon as any, "trySpawn").mockResolvedValue(true);
    const listenerBaseline = daemon.eventNames().reduce((total, event) => total + daemon.listenerCount(event), 0);

    for (let i = 0; i < 10; i++) {
      await daemon.pause();
      expect((daemon as any).instanceStateMonitorTimer).toBeNull();
      expect((daemon as any).errorMonitorTimer).toBeNull();
      expect((daemon as any).healthCheckTimer).toBeNull();
      await daemon.wake(1_000);
      expect((daemon as any).instanceStateMonitorTimer).not.toBeNull();
      expect((daemon as any).errorMonitorTimer).not.toBeNull();
      expect((daemon as any).healthCheckTimer).not.toBeNull();
    }

    expect(transcript.stop).toHaveBeenCalledTimes(10);
    expect(transcript.startPolling).toHaveBeenCalledTimes(10);
    expect(guardian.stop).toHaveBeenCalledTimes(10);
    expect(guardian.startWatching).toHaveBeenCalledTimes(10);
    expect(daemon.eventNames().reduce((total, event) => total + daemon.listenerCount(event), 0)).toBe(listenerBaseline);
    (daemon as any).freezeRuntimeMonitors();
  }, 20_000);
});

describe("paused status visibility", () => {
  it("includes the paused instance count in /status", async () => {
    const commands = new TopicCommands({
      fleetConfig: {
        defaults: {},
        instances: {
          sleeping: { backend: "codex" },
          active: { backend: "kiro-cli" },
          ready: { backend: "claude-code" },
          frozen: { backend: "gemini-cli" },
        },
      },
      dataDir: "/tmp/agend-auto-pause-status-test",
      getInstanceStatus: (name: string) => name === "sleeping" ? "paused" : "running",
      getInstanceExecutionState: (name: string) => name === "active" ? "working"
        : name === "ready" ? "idle"
          : name === "frozen" ? "stuck"
            : name === "classic-room-1234" ? "idle" : null,
      costGuard: null,
      getAdapterStates: () => new Map(),
      instanceIpcClients: new Map([["active", {}], ["ready", {}], ["frozen", {}], ["classic-room-1234", {}]]),
      classicChannels: {
        getAll: () => [{ instanceName: "classic-room-1234", name: "room", channelId: "1234" }],
        getBackendByInstance: () => "codex",
      },
    } as any);

    const status = await commands.getStatusText();
    expect(status).toContain("Paused instances: 1");
    // #1052: Model column after Backend (M-3943: Profile between them); single merged State column; no
    // Status-icon or IPC columns. No modelDisplayForInstance stub here, so
    // every row shows the "default" fallback.
    expect(status).toContain("| sleeping | codex | - | default | - | - | ⏸ paused |");
    expect(status).toContain("| active | kiro-cli | - | default | - | - | 🔵 working |");
    expect(status).toContain("| ready | claude-code | - | default | - | - | 🟢 idle |");
    expect(status).toContain("| frozen | gemini-cli | - | default | - | - | 🔴 stuck |");
    expect(status).toContain("| classic-room-1234 | codex | - | default | - | - | 🟢 idle |");
  });

  it("/sysinfo is system-level only — the instance table moved to /status", async () => {
    const commands = new TopicCommands({
      fleetConfig: { defaults: {}, instances: {} },
      getSysInfo: () => ({
        uptime_seconds: 3660,
        memory_mb: { rss: 1, heapUsed: 1, heapTotal: 2 },
        instances: [
          { name: "busy", status: "running", state: "working", ipc: true, costCents: 0, rateLimits: null },
        ],
        fleet_cost_cents: 0,
        fleet_cost_limit_cents: 0,
        running_count: 1,
        paused_count: 0,
        fleet_mem_mb: 512,
        system_mem_gb: { used: 8.5, total: 16.0 },
      }),
      getInstanceStatus: () => "running",
      getInstanceExecutionState: () => "stuck",
      instanceIpcClients: new Map(),
      classicChannels: {
        getAll: () => [{ instanceName: "classic-lab-5678", name: "lab", channelId: "5678" }],
      },
      costGuard: null,
    } as any);

    // Default (Telegram): markdown table format
    const native = createRequire(import.meta.url)("node:child_process");
    const original = native.execFileSync;
    const version = vi.spyOn(native, "execFileSync").mockImplementation((...values: unknown[]) => {
      const [file, args] = values as [string, string[]];
      // AgEnD's own tmux, by its resolved path (never PATH's): its version is the fixture's.
      if (/(^|\/)tmux$/.test(file) && args.join(" ") === "-V") return "tmux 3.5 (fixture)";
      return original(...values);
    });
    syncBuiltinESMExports();
    let sysinfo: string;
    try { sysinfo = commands.getSysInfoText(); }
    finally { version.mockRestore(); syncBuiltinESMExports(); }
    // System facts stay (and OS/Node/tmux are new).
    expect(sysinfo).toContain("| Uptime | 1h 1m |");
    expect(sysinfo).toContain(`| Node | ${process.version} |`);
    expect(sysinfo).toContain("| OS |");
    expect(sysinfo).toContain("| tmux |");
    expect(sysinfo).toContain("| tmux | tmux 3.5 (fixture) |");
    // Fleet summary lines (now multi-line for mobile readability)
    expect(sysinfo).toContain("Instances: 1 running, 0 paused");
    expect(sysinfo).toContain("Fleet Mem: 0.5 GB");
    expect(sysinfo).toContain("System Memory: 8.5 / 16 GB");
    // Each metric on separate line (no | separators)
    expect(sysinfo).not.toContain("Instances: 1 running, 0 paused |");
    // Instance information is /status's job now — even instances the sys-info
    // payload still carries must not be rendered here.
    expect(sysinfo).not.toContain("| busy |");
    expect(sysinfo).not.toContain("classic-lab-5678");
  });

  it("/sysinfo uses plain lines for Discord (no markdown table)", () => {
    const commands = new TopicCommands({
      fleetConfig: { defaults: {}, instances: {} },
      getSysInfo: () => ({
        uptime_seconds: 3660,
        memory_mb: { rss: 256, heapUsed: 100, heapTotal: 200 },
        instances: [],
        fleet_cost_cents: 0,
        fleet_cost_limit_cents: 0,
        running_count: 5,
        paused_count: 3,
        fleet_mem_mb: 2048,
        system_mem_gb: { used: 12.5, total: 32.0 },
      }),
      getInstanceStatus: () => "running",
      getInstanceExecutionState: () => "idle",
      instanceIpcClients: new Map(),
      classicChannels: { getAll: () => [] },
      costGuard: null,
    } as any);

    const discordSysinfo = commands.getSysInfoText({ platform: "discord" });
    // Discord format: plain key-value lines, no table syntax
    expect(discordSysinfo).toContain("Uptime: 1h 1m");
    expect(discordSysinfo).toContain(`Node: ${process.version}`);
    expect(discordSysinfo).toContain("Memory: 256 MB RSS");
    expect(discordSysinfo).toContain("Heap: 100 / 200 MB");
    // Fleet summary lines (multi-line for mobile readability)
    expect(discordSysinfo).toContain("Instances: 5 running, 3 paused");
    expect(discordSysinfo).toContain("Fleet Mem: 2.0 GB");
    expect(discordSysinfo).toContain("System Memory: 12.5 / 32 GB");
    // Each metric on separate line (no | separators)
    expect(discordSysinfo).not.toContain("Instances: 5 running, 3 paused |");
    // Resources section still present
    expect(discordSysinfo).toContain("📚");
    expect(discordSysinfo).toContain("https://songsid.github.io/AgEnD");
    // No markdown table syntax
    expect(discordSysinfo).not.toContain("|--------|");
    expect(discordSysinfo).not.toContain("| Metric |");
  });

  it("running_count and paused_count include Classic instances (M1 regression)", () => {
    // #695 fix: counts must include Classic instances to match /api/fleet roster
    const commands = new TopicCommands({
      fleetConfig: { defaults: {}, instances: { worker: { backend: "codex" } } },
      getSysInfo: () => ({
        uptime_seconds: 100,
        memory_mb: { rss: 1, heapUsed: 1, heapTotal: 2 },
        instances: [{ name: "worker", status: "running", state: "idle", ipc: true, costCents: 0, rateLimits: null }],
        fleet_cost_cents: 0,
        fleet_cost_limit_cents: 0,
        // These counts should include Classic instances (2 running: 1 fleet + 1 classic, 1 paused classic)
        running_count: 2,
        paused_count: 1,
        fleet_mem_mb: null,
        system_mem_gb: { used: 4.0, total: 8.0 },
      }),
      getInstanceStatus: () => "running",
      getInstanceExecutionState: () => "idle",
      instanceIpcClients: new Map(),
      classicChannels: {
        getAll: () => [
          { instanceName: "classic-active-1", name: "active", channelId: "1" },
          { instanceName: "classic-sleeping-2", name: "sleeping", channelId: "2" },
        ],
      },
      costGuard: null,
    } as any);

    const sysinfo = commands.getSysInfoText();
    // Fleet summary line must show combined counts (fleet + Classic)
    expect(sysinfo).toContain("Instances: 2 running, 1 paused");
  });
});

describe("live-server leak guard (#1361 review)", () => {
  it("rejects a leaked listing for either session prefix", () => {
    expect(() => assertNoLiveLeak(() => "agend-auto-pause-66-123: 1 windows (created X) [80x24]")).toThrow();
    expect(() => assertNoLiveLeak(() => "agend-pause-soak-66-123: 1 windows (created X) [80x24]")).toThrow();
  });

  it("passes a clean listing and an unreachable server", () => {
    expect(() => assertNoLiveLeak(() => "agend: 1 windows (created X) [80x24]")).not.toThrow();
    expect(() => assertNoLiveLeak(() => "")).not.toThrow();
    expect(() => assertNoLiveLeak(() => null)).not.toThrow();
  });
});
