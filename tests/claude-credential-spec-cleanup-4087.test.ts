import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeCodeBackend } from "../src/backend/claude-code.js";
import { Daemon } from "../src/daemon.js";
import { TmuxManager } from "../src/tmux-manager.js";

// M-4087: every Claude launch writes claude-credential-<uuid>.json; only a full stop removed it, so wakes piled them up.
const spec = (n: number) => `claude-credential-${String(n).padStart(8, "0")}-1111-4222-8333-444455556666.json`;
let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "agend-4087-")); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); rmSync(dir, { recursive: true, force: true }); });

function seed(names: string[]) { for (const n of names) writeFileSync(join(dir, n), "{}"); }

describe("ClaudeCodeBackend.launchSpawned (M-4087)", () => {
  it("removes earlier launches' specs and half-written .tmp specs, keeps the live launch's spec and everything else", () => {
    seed([spec(1), spec(2), `${spec(3)}.tmp`, spec(9), "statusline.json", "claude-credential-notauuid.json", `${spec(4)}.bak`, "mcp-config.json"]);
    const backend = new ClaudeCodeBackend(dir);
    (backend as any).managedLaunch = { path: join(dir, spec(9)) };
    backend.launchSpawned();
    expect(readdirSync(dir).sort()).toEqual([spec(9), `${spec(4)}.bak`, "claude-credential-notauuid.json", "mcp-config.json", "statusline.json"].sort());
  });

  it("with no managed launch (signed-in profile, plain launch) every leftover spec goes", () => {
    seed([spec(1), spec(2), "statusline.json"]);
    new ClaudeCodeBackend(dir).launchSpawned();
    expect(readdirSync(dir)).toEqual(["statusline.json"]);
  });

  it("never throws: a missing instance folder is a no-op", () => {
    expect(() => new ClaudeCodeBackend(join(dir, "missing")).launchSpawned()).not.toThrow();
  });
});

describe("the daemon clears the previous launch's spec only once the new window is up (M-4087)", () => {
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), child: () => logger } as any;
  function daemon(): any {
    const instanceDir = join(dir, "instance");
    mkdirSync(instanceDir, { recursive: true });
    const d: any = new Daemon("worker", {
      working_directory: dir, backend: "claude-code",
      restart_policy: { max_retries: 5, backoff: "linear", reset_after: 0, health_check_interval_ms: 1_000 },
      context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 },
      hang_detector: { enabled: false, timeout_minutes: 10, idle_debounce_ms: 10 },
      log_level: "silent",
    } as any, instanceDir, false, { binaryName: "claude", getReadyPattern: () => /❯/ } as any, undefined, logger);
    d.checkMcpServerAlive = () => {};
    d.setProcessStatus("running");
    vi.spyOn(TmuxManager, "sessionExists").mockResolvedValue(true);
    vi.spyOn(TmuxManager, "getServerPid").mockResolvedValue(4242);
    vi.spyOn(TmuxManager, "ensureSession").mockResolvedValue(undefined);
    return d;
  }
  function wire(d: any, order: string[], respawn: () => Promise<void>) {
    d.tmux = {
      getWindowId: () => "@1",
      respawnWindow: vi.fn(async () => { order.push("respawnWindow"); await respawn(); }),
      createWindow: vi.fn(async () => { order.push("createWindow"); return "@2"; }),
      setRemainOnExit: vi.fn(async () => {}),
      pipeOutput: vi.fn(async () => {}),
    };
    d.bindInstanceStateOutputListener = () => { throw new Error("stop after spawn"); };
    d.backend = {
      binaryName: "claude", buildCommand: vi.fn(() => "claude"), getReadyPattern: () => /❯/,
      writeConfig: vi.fn(() => { order.push("writeConfig"); }),
      launchSpawned: vi.fn(() => { order.push("launchSpawned"); }),
    };
  }

  it("wake (respawn-window -k): writeConfig → respawnWindow → launchSpawned", async () => {
    const order: string[] = []; const d = daemon(); wire(d, order, async () => {});
    await expect(d.trySpawnInsideGate(true)).rejects.toThrow(/stop after spawn/);
    expect(order).toEqual(["writeConfig", "respawnWindow", "launchSpawned"]);
  });

  it("crash respawn (new window): createWindow → launchSpawned", async () => {
    const order: string[] = []; const d = daemon(); wire(d, order, async () => {});
    await expect(d.trySpawnInsideGate(false)).rejects.toThrow(/stop after spawn/);
    expect(order).toEqual(["writeConfig", "createWindow", "launchSpawned"]);
  });

  it("a respawn that fails leaves the specs alone (the old CLI may still be running on its spec)", async () => {
    const order: string[] = []; const d = daemon(); wire(d, order, async () => { throw new Error("respawn failed"); });
    await expect(d.trySpawnInsideGate(true)).rejects.toThrow(/respawn failed/);
    expect(d.backend.launchSpawned).not.toHaveBeenCalled();
  });

  it("end to end with the real backend: the earlier launch's spec is gone after the wake, the live one stays", async () => {
    const order: string[] = []; const d = daemon(); wire(d, order, async () => {});
    const instanceDir = join(dir, "instance");
    writeFileSync(join(instanceDir, spec(1)), "{}");
    const real = new ClaudeCodeBackend(instanceDir);
    d.backend.launchSpawned = () => {
      expect(existsSync(join(instanceDir, spec(1)))).toBe(true);   // still there until the window is up
      (real as any).managedLaunch = { path: join(instanceDir, spec(2)) };
      writeFileSync(join(instanceDir, spec(2)), "{}");
      real.launchSpawned();
    };
    await expect(d.trySpawnInsideGate(true)).rejects.toThrow(/stop after spawn/);
    expect(existsSync(join(instanceDir, spec(1)))).toBe(false);
    expect(existsSync(join(instanceDir, spec(2)))).toBe(true);
  });
});
