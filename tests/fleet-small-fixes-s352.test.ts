import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("../src/sd-notify.js", () => ({ sdNotify: vi.fn(), sdNotifyBlocking: vi.fn(), setSdNotifyWarn: vi.fn(), startSdWatchdog: () => setInterval(() => {}, 10_000) }));
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FleetManager } from "../src/fleet-manager.js";
import { InstanceLifecycle, WAKE_UNSUPERVISED_ERROR, type LifecycleContext } from "../src/instance-lifecycle.js";
import { outboundHandlers } from "../src/outbound-handlers.js";

/** S-352 (S-342 findings 8, 12, 13). F4/F6/F7/F9 have their own files; see the PR body. */

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const noop = () => {};

describe("F8: waking an instance whose supervision ended", () => {
  function lifecycleWith(daemon: Record<string, unknown>) {
    const dir = mkdtempSync(join(tmpdir(), "agend-s352-")); dirs.push(dir);
    const known: Record<string, unknown> = {
      fleetConfig: { instances: { worker: { backend: "claude-code" } }, defaults: {} },
      logger: { info: noop, warn: noop, error: noop, debug: noop },
      eventLog: null,
      getInstanceDir: () => dir,
    };
    // Every other context hook (watchers, topic notices) is a no-op here.
    const ctx = new Proxy(known, { get: (t, k: string) => k in t ? t[k] : (k === "then" ? undefined : noop) }) as unknown as LifecycleContext;
    const lifecycle = new InstanceLifecycle(ctx);
    lifecycle.daemons.set("worker", daemon as never);
    return lifecycle;
  }

  it("refuses instead of reporting success while the CLI stays down", async () => {
    const wake = vi.fn(async () => {});
    const lifecycle = lifecycleWith({ isPaused: false, errorStateCause: "unsupervised", wake });
    await expect(lifecycle.wake("worker", 1_000)).rejects.toThrow(WAKE_UNSUPERVISED_ERROR);
    expect(wake).not.toHaveBeenCalled();
  });

  it("wake_instance says so in the leader's exact words; other wake errors keep their form", async () => {
    expect(WAKE_UNSUPERVISED_ERROR).toBe("The agent's CLI has stopped and won't restart by itself. Restart the agent instead.");
    const call = async (error: Error) => {
      const respond = vi.fn();
      const ctx = { explicitWake: async () => { throw error; }, lifecycle: {} };
      await outboundHandlers.get("wake_instance")!(ctx as never, { name: "worker" }, respond,
        { instanceName: "caller", requestId: undefined, fleetRequestId: undefined, senderSessionName: undefined } as never);
      return respond.mock.calls[0];
    };
    expect(await call(new Error(WAKE_UNSUPERVISED_ERROR))).toEqual([null,
      "Failed to wake 'worker'. The agent's CLI has stopped and won't restart by itself. Restart the agent instead."]);
    expect(await call(new Error("Cannot wake stopped instance 'worker'"))).toEqual([null, "Failed to wake 'worker': Cannot wake stopped instance 'worker'"]);
  });

  it("still wakes a paused instance and treats a supervised running one as already awake", async () => {
    const paused = vi.fn(async () => {});
    await lifecycleWith({ isPaused: true, errorStateCause: null, wake: paused }).wake("worker", 1_000);
    expect(paused).toHaveBeenCalledTimes(1);
    const running = vi.fn(async () => {});
    await lifecycleWith({ isPaused: false, errorStateCause: null, wake: running }).wake("worker", 1_000);
    expect(running).toHaveBeenCalledTimes(1);
  });
});

describe("F12: shutdown clears every notice batch and both update timers", () => {
  it("leaves no timer behind", async () => {
    const fm = Object.create(FleetManager.prototype) as FleetManager & Record<string, any>;
    const fired = vi.fn();
    const timer = () => setTimeout(fired, 50);
    Object.assign(fm, {
      logger: { debug: noop, info: noop, warn: noop, error: noop },
      shuttingDown: false,
      ipcStoppingInstances: new Set<string>(),
      stormWindow: { shutdown: noop },
      spawnGate: { shutdown: noop },
      memoryPressure: { stop: noop, sample: () => ({ level: "normal" }) },
      stopCliEnvProbes: noop,
      startupRetries: new Map(),
      startupRetryNotices: new Map(),
      unsupportedCliNotices: new Map([["r", { names: ["a"], timer: timer() }]]),
      kiroIncompatNotices: new Map([["r", { names: ["a"], timer: timer() }]]),
      updateHandbackTimer: timer(),
      updateControlTimer: setInterval(fired, 20),
      cancelButtons: new Map(), cancelButtonPublications: new Map(), cancelButtonIdleRetireTimers: new Map(),
      pendingClassicStarts: new Map(), pendingNonceButtons: new Map(), mirrorBuffer: new Map(),
      adapterState: new Map(), adapters: new Map(), adapter: null,
      lifecycle: { daemons: new Map() }, instanceIpcClients: new Map(), worlds: new Map(),
      topicArchiver: { stop: noop }, clearStatuslineWatchers: noop, shutdownLoginWindows: async () => {},
      costGuard: { stop: noop }, dailySummary: { stop: noop }, dailyTipScheduler: { stop: noop },
      scheduler: { shutdown: noop }, controlClient: { stop: noop }, retirePendingNoncePrompts: async () => {},
    });
    // The stub runs out past the adapters, as in nonce-button-shutdown.test.ts; the timer sweep comes before that.
    await fm["doStopAll"]().catch(() => {});
    expect(fm["unsupportedCliNotices"].size).toBe(0);
    expect(fm["kiroIncompatNotices"].size).toBe(0);
    expect(fm["updateHandbackTimer"]).toBeNull();
    expect(fm["updateControlTimer"]).toBeNull();
    await new Promise(r => setTimeout(r, 120));
    expect(fired).not.toHaveBeenCalled();
  });
});

describe("F13: secret and binding jobs, and the reconciled-result memo, are bounded", () => {
  it("drops a finished job after its TTL, with its session and settlement, and keeps running ones", () => {
    const fm: Record<string, any> = Object.create(FleetManager.prototype);   // a stub: private fields set by name
    const now = 10 * 60 * 60_000, hour = 60 * 60_000;
    const maps = ["providerSecret", "connectionSecret", "connectionBinding"] as const;
    for (const m of maps) {
      fm[`${m}Jobs`] = new Map([
        ["old", { status: "done", finishedAt: now - hour - 1 }],
        ["recent", { status: "done", finishedAt: now - hour + 1 }],
        ["running", { status: "running" }],
      ]);
      fm[`${m}JobSession`] = new Map([["old", "s"], ["recent", "s"], ["running", "s"]]);
    }
    fm["settingsJobSettlements"] = new Map([["old", Promise.resolve()], ["recent", Promise.resolve()]]);
    fm["pruneSettingsJobs"](now);
    for (const m of maps) {
      expect([...fm[`${m}Jobs`].keys()]).toEqual(["recent", "running"]);
      expect([...fm[`${m}JobSession`].keys()]).toEqual(["recent", "running"]);
    }
    expect([...fm["settingsJobSettlements"].keys()]).toEqual(["recent"]);
  });

  it("caps reconciledRemoteResults, oldest first", () => {
    const fm: Record<string, any> = Object.create(FleetManager.prototype);
    fm["reconciledRemoteResults"] = new Set<string>();
    const cap = (FleetManager as unknown as { RECONCILED_REMOTE_RESULTS_CAP: number }).RECONCILED_REMOTE_RESULTS_CAP;
    for (let i = 0; i < cap + 10; i++) fm["rememberReconciledRemoteResult"](`k${i}`);
    expect(fm["reconciledRemoteResults"].size).toBe(cap);
    expect(fm["reconciledRemoteResults"].has("k0")).toBe(false);
    expect(fm["reconciledRemoteResults"].has(`k${cap + 9}`)).toBe(true);
  });
});
