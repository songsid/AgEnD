/** Real manager, daemon, task board and SQLite; no native CLI, tmux or network. */
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const io = vi.hoisted(() => ({ forbidden: vi.fn(() => { throw Error("forbidden native recovery effect"); }) }));
vi.mock("node:child_process", async load => ({ ...await load<typeof import("node:child_process")>(), exec: io.forbidden, execFile: io.forbidden,
  execFileSync: io.forbidden, execSync: io.forbidden, spawn: io.forbidden, spawnSync: io.forbidden, fork: io.forbidden }));
vi.mock("node:net", async load => ({ ...await load<typeof import("node:net")>(), createServer: io.forbidden, connect: io.forbidden, createConnection: io.forbidden }));
vi.mock("../src/backend/factory.js", () => ({ createBackend: io.forbidden }));
vi.mock("../src/logger.js", async load => ({ ...await load<typeof import("../src/logger.js")>(), createLogger: () => pino({ level: "silent" }) }));
import { AntigravityBackend } from "../src/backend/antigravity.js";
import { CodexBackend } from "../src/backend/codex.js";
import { GrokBackend } from "../src/backend/grok.js";
import { MuseBackend } from "../src/backend/muse.js";
import { KiroBackend } from "../src/backend/kiro.js";
import { OpenCodeBackend } from "../src/backend/opencode.js";
import { OpenCode2Backend } from "../src/backend/opencode2.js";
import { Daemon } from "../src/daemon.js";
import { FleetManager } from "../src/fleet-manager.js";
import { Scheduler } from "../src/scheduler/index.js";
import { recoveryKey } from "../src/working-recovery.js";
import { EventLog } from "../src/event-log.js";
import { installFleetProcessHandlers } from "../src/fleet-process-handlers.js";
import { beginUpdateProgress, markUpdateInProgress, setUpdateProgressStage } from "../src/update-marker.js";
const roots: string[] = [], fleets: any[] = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  vi.spyOn(performance, "now").mockImplementation(() => Date.now()); io.forbidden.mockClear();
});
afterEach(() => {
  for (const fm of fleets.splice(0)) { fm.taskBoardWaker?.stop(); fm.deliveryOutbox?.close(); fm.scheduler?.db.close(); fm.eventLog?.close(); }
  vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs();
  roots.splice(0).forEach(p => rmSync(p, { recursive: true, force: true })); expect(io.forbidden).not.toHaveBeenCalled();
});
function fixture(cli = "claude-code", previous: string | null = "owned-session") {
  const root = mkdtempSync(join(tmpdir(), "working-recovery-fleet-")); roots.push(root);
  vi.stubEnv("AGEND_HOME", root); vi.stubEnv("HOME", root);
  const fm = new FleetManager(root) as any; fleets.push(fm);
  fm.fleetConfig = { defaults: { delivery_worker: "off" }, instances: {
    worker: { backend: cli, working_directory: root }, general: { backend: "claude-code", working_directory: root, general_topic: true },
  }, web: { log_tab: true } };
  fm.scheduleDeliveryOutboxPump = vi.fn(); fm.emitSseEvent = vi.fn();
  fm.scheduler = new Scheduler(join(root, "scheduler.db"), () => {}, { max_schedules: 100, default_timezone: "UTC", retry_count: 3, retry_interval_ms: 1000 }, () => true);
  fm.attachTaskBoard(fm.scheduler.db); fm.eventLog = new EventLog(join(root, "events.db"));
  fm.ensureDeliveryOutbox(); clearInterval(fm.workingRecoveryTimer);
  let level = "normal";
  vi.spyOn(fm.memoryPressure, "snapshot").mockImplementation(() => ({ level, sampledAt: Date.now(), recovering: false }));
  vi.spyOn(fm.stormWindow, "isActive").mockReturnValue(false);
  const backend: any = { binaryName: "fixture", getReadyPattern: () => /^READY$/m, getBusyPattern: () => /BUSY/,
    readInputRow: (pane: string) => ({ text: pane.includes("DRAFT") ? "draft" : "", collapsedPastes: 0 }), getSessionId: () => "owned-session" };
  const dir = fm.getInstanceDir("worker"); mkdirSync(dir, { recursive: true, mode: 0o700 });
  const d = new Daemon("worker", fm.fleetConfig.instances.worker, dir, true, backend, undefined, pino({ level: "silent" }) as any) as any;
  d.processStatus = "running"; d.instanceState = "idle"; d.recoveryBootSettled = true; d.saveSessionId();
  d.ipcServer = { broadcast: vi.fn() }; d.mcpServerAlive = () => ({ alive: true, source: "connection" });
  d.start = d.wake = d.pushChannelMessage = io.forbidden;
  if (cli === "claude-code") d.trySpawn = io.forbidden;
  else {
    d.trySpawnInsideGate = vi.fn(async () => true);
    d.ensureBackendAgent = vi.fn(async () => {});
  }
  const paste = vi.fn(async (_text, opts) => opts.guard()), enter = vi.fn(async () => true);
  d.tmux = { capturePane: vi.fn(async () => "READY"), getPaneInputMode: vi.fn(async () => "raw"),
    pasteBuffer: paste, sendSpecialKey: enter, getWindowId: () => "@scratch" };
  d.waitForInputTransientToClear = vi.fn(async () => true); d.confirmSubmitted = vi.fn(async () => "submitted");
  d.setDeliveryOutboxPort(fm.deliveryOutbox);
  // A published General owner, so a regression that posts to General has somewhere to post. No General handler is driven.
  fm.daemons.set("general", { bootId: "general-fixture" }); fm.lifecycle.daemons.set("worker", d);
  const board = fm.scheduler.db.board, actor = { kind: "instance", name: "worker" } as const;
  // This scratch folder has no repository. Keep the setup claim's Git lookup out of
  // the recovery I/O assertion. workspace-route-3153 exercises the real reader.
  board.setReviewHeadReader(async () => null);
  const created = board.createCards(actor, { cards: [{ title: "private task text", assignee: "worker" }] }).cards[0];
  board.moveCard(actor, created.code, "claimed"); const card = board.findCard(created.uuid);
  const old: any = { version: 1, managerBootId: "previous-manager", observedAt: 1, reason: "before_stop", lastActivityAt: 1,
    observation: { ...d.getWorkingStateObservation(), sessionId: previous, executionState: "working" }, references: [{ kind: "task", id: card.uuid, version: card.version, status: card.status }], totalReferences: 1, unavailable: [] };
  fm.deliveryOutbox.observeWorkingState("worker", old);
  fm.onDaemonReady("worker", d.bootId); // real publication discovers the retained prior snapshot
  const stable = async () => { fm.startupComplete = true; fm.workingRecovery.ready(); fm.workingRecovery.tick(); await vi.advanceTimersByTimeAsync(120_000); fm.workingRecovery.tick(); };
  const dispatch = async () => {
    const row = fm.deliveryOutbox.claimNext(fm.managerBootId, (name: string) => name === "worker" ? d.bootId : null, new Set(), (r: any) => fm.recoveryDeliveryEligible(r));
    if (row) { const sending = fm.dispatchDurableDelivery(row); await vi.advanceTimersByTimeAsync(1000); await sending; }
    return row;
  };
  return { fm, d, dir, card, board, paste, enter, stable, dispatch, pressure: (v: string) => { level = v; } };
}
describe("#2473 manager recovery wiring", () => {
  it.each(["manual_restart", "update", "host_update"])("records completed SIGTERM shutdown intent as %s", async cause => {
    const f = fixture(); f.fm.daemons.delete("general");
    f.d.stop = vi.fn(async () => {});
    vi.spyOn(f.fm.memoryPressure, "sample").mockReturnValue({ level: "normal" });
    if (cause === "update") {
      beginUpdateProgress(f.fm.dataDir, { adapterId: "fixture", chatId: "chat", messageId: "message" });
      setUpdateProgressStage(f.fm.dataDir, "stopping");
    }
    if (cause === "host_update") markUpdateInProgress(f.fm.dataDir);
    const events = new Map<string, (...args: any[]) => any>();
    const runtime = { on: (event: string, fn: (...args: any[]) => any) => events.set(event, fn), exit: vi.fn() };
    installFleetProcessHandlers({ dataDir: f.fm.dataDir, manager: f.fm, runtime: runtime as any,
      describeSignal: () => "inert SIGTERM", console: { log: vi.fn(), error: vi.fn() } });
    await events.get("SIGTERM")!();
    expect(f.d.stop).toHaveBeenCalledOnce(); expect(runtime.exit).toHaveBeenCalledWith(0);
    expect(f.fm.deliveryOutbox.workingRecovery.beginRun("next-manager", 123, Date.now())).toBe(cause === "host_update" ? "update" : cause);
  });
  it("recovery decisions go to the Log only: General gets no working-recovery summary", async () => {
    const f = fixture(), outbox = f.fm.deliveryOutbox, store = outbox.workingRecovery;
    // The outbox stamps its manager ID, so seed the prior's actual previous-run
    // shape explicitly rather than passing an ignored managerBootId to observe().
    const prior = outbox.getWorkingState("worker").prior;
    prior.managerBootId = "previous-manager";
    outbox.db.prepare("UPDATE working_state_journal SET prior_json=? WHERE instance_name='worker'").run(JSON.stringify(prior));
    outbox.db.prepare("DELETE FROM working_recovery_episodes WHERE instance_name='worker'").run();
    f.fm.lastActivity.set("worker", 12345);
    f.fm.observeWorkingState("worker", "published");
    expect(store.get("worker").group).toBe(f.fm.managerBootId);
    const info = vi.spyOn(f.fm.logger, "info").mockImplementation(() => {});
    await f.stable(); f.fm.workingRecovery.tick();
    expect(f.fm.deliveryOutbox.listPending().filter((r: any) => r.targetInstance === "general")).toEqual([]);
    expect(f.fm.deliveryOutbox.listPending().filter((r: any) => String(r.payload?.content).includes("working-recovery-summary"))).toEqual([]);
    expect(info.mock.calls.filter((args: any[]) => args[1] === "Interrupted work recovery summary queued for General")).toEqual([]);
    expect(f.fm.eventLog.query({ instance: "general", type: "working_state" })).toEqual([]);
    // The decision itself is still in the interrupted instance's Log.
    expect(info.mock.calls.filter((args: any[]) => args[1] === "Interrupted work recovery decision").length).toBeGreaterThan(0);
    expect(f.fm.eventLog.query({ instance: "worker", type: "working_state" }).some((e: any) => e.payload.outcome === "admitted")).toBe(true);
  });
  it("a Claude replacement remains session_unknown until its existing checkpoint proves a session", () => {
    const f = fixture(); expect(f.d.getWorkingRecoveryState().sessionId).toBe("owned-session");
    f.d.beginSpawn(); f.d.endSpawn();
    expect(f.d.getWorkingRecoveryState().sessionId).toBeNull();
    expect(f.fm.workingRecovery.verdict(f.fm.deliveryOutbox.workingRecovery.get("worker"))).toMatchObject({ outcome: "deferred", reason: "session_unknown" });
    f.d.saveSessionId();
    expect(f.d.getWorkingRecoveryState().sessionId).toBe("owned-session");
  });
  it("SIGUSR2 reaches the real in-process restart entry and refreshes its requested cause", async () => {
    const f = fixture(); f.fm.configPath = join(f.fm.dataDir, "fleet.yaml"); f.fm.daemons.delete("general");
    f.fm.probeCliEnvs = vi.fn(); f.d.waitForIdle = vi.fn(async () => {});
    f.fm.clearStatuslineWatchers = vi.fn(() => { throw Error("inert restart boundary"); });
    const actual = f.fm.restartInstances.bind(f.fm); f.fm.restartInstances = vi.fn(actual);
    f.fm.onGracefulRestartSignal(vi.fn());
    await expect(f.fm.restartInstances.mock.results[0].value).rejects.toThrow("inert restart boundary");
    expect(f.fm.workingRecoveryCause).toBe("manual_restart");
    expect(f.fm.deliveryOutbox.workingRecovery.beginRun("next-manager", 123, Date.now())).toBe("manual_restart");
  });
  it("a recovery row cannot wake a paused target, while ordinary queued work still can", async () => {
    const f = fixture(); await f.stable();
    f.fm.fleetConfig.defaults.delivery_worker = "wake_only"; f.d.pauseWakeState = "paused";
    const wake = vi.spyOn(f.fm.lifecycle, "wake").mockImplementation(async () => { f.d.pauseWakeState = "active"; });
    vi.spyOn(f.fm, "getInstanceStatus").mockReturnValue("paused");
    const coordinator = f.fm.createWakeCoordinator(); coordinator.start();
    try {
      await vi.advanceTimersByTimeAsync(10); expect(wake).not.toHaveBeenCalled();
      f.fm.deliveryOutbox.admitSystemNotice("worker", "ordinary-work", "ordinary work");
      coordinator.kick(); await vi.advanceTimersByTimeAsync(10); expect(wake).toHaveBeenCalledOnce();
    } finally { coordinator.stop(); }
  });
  it("withdraws an admitted continuation when ordinary work arrives for the same target", async () => {
    const f = fixture(); await f.stable(); const episode = f.fm.deliveryOutbox.workingRecovery.get("worker");
    const row = f.fm.deliveryOutbox.get(episode.deliveryId);
    f.fm.deliveryOutbox.admitSystemNotice("worker", "newer-work", "ordinary work");
    expect(f.fm.recoveryDeliveryEligible(row)).toBe(false);
    expect(f.fm.deliveryOutbox.get(row.deliveryId).state).toBe("cancelled");
    expect(f.paste).not.toHaveBeenCalled();
  });
  it("rechecks recovery authority after the actual writer's awaited capture", async () => {
    const f = fixture(); await f.stable();
    f.d.tmux.capturePane.mockImplementation(async () => {
      f.fm.fleetConfig.instances.worker.resume_interrupted_work = false; return "READY";
    });
    const row = await f.dispatch(); expect(row).toBeDefined();
    expect(f.paste).not.toHaveBeenCalled(); expect(f.enter).not.toHaveBeenCalled();
    expect(f.fm.deliveryOutbox.get(row.deliveryId).state).toBe("retry_wait");
  });
  it("records a prior restart request separately from the unknown observed interruption cause", async () => {
    const f = fixture(); f.fm.workingRecoveryCause = "manual_restart";
    const info = vi.spyOn(f.fm.logger, "info").mockImplementation(() => {});
    await f.stable();
    const entry = f.fm.eventLog.query({ instance: "worker", type: "working_state" })
      .find((e: any) => e.payload.reason === "advisory_background_unknown");
    expect(entry.payload).toMatchObject({ observedCause: "unknown_interruption", requestedAction: "manual_restart" });
    expect(entry.payload.message).toContain("observed cause unknown_interruption; prior requested action manual_restart");
    expect(info).toHaveBeenCalledWith(expect.objectContaining({ observedCause: "unknown_interruption", requestedAction: "manual_restart" }),
      "Interrupted work recovery decision");
  });
  it("General's own continuation is delivered and nothing else is queued for it", async () => {
    const f = fixture();
    f.fm.fleetConfig.instances.worker.general_topic = true;
    f.fm.fleetConfig.instances.general.general_topic = false;
    await f.stable();
    const pending = () => f.fm.deliveryOutbox.listPending();
    expect(pending()).toHaveLength(1);
    const row = await f.dispatch();
    expect(row.kind).toBe("working_recovery");
    expect(f.paste).toHaveBeenCalledOnce(); expect(f.enter).toHaveBeenCalledOnce();
    expect(f.fm.deliveryOutbox.get(row.deliveryId).state).toBe("delivered");
    expect(f.fm.deliveryOutbox.getWorkingState("worker").current.observation.recoveryDeliveryId).toBe(row.deliveryId);
    f.fm.workingRecovery.tick(); f.fm.workingRecovery.tick();
    expect(pending()).toEqual([]);
  });
  it("keeps the confirmed work interval across real beginSpawn and session re-checkpoint", async () => {
    const f = fixture(); await f.stable(); const row = await f.dispatch();
    expect(f.fm.deliveryOutbox.get(row.deliveryId).state).toBe("delivered");
    const original = f.fm.deliveryOutbox.getWorkingState("worker").current;
    f.d.beginSpawn(); f.d.endSpawn();
    f.fm.observeWorkingState("worker", "process"); // ownership is unknown during launch
    expect(f.fm.deliveryOutbox.getWorkingState("worker").current.observation.sessionId).toBeNull();
    f.d.saveSessionId();
    const replacement = f.fm.deliveryOutbox.getWorkingState("worker").current;
    expect(replacement.observation.recoveryDeliveryId).toBe(row.deliveryId);
    expect(recoveryKey("worker", replacement)).toBe(recoveryKey("worker", original));
  });
  it("publishes newly owned session metadata from the existing checkpoint without waiting for a state edge", () => {
    const f = fixture(), outbox = f.fm.deliveryOutbox;
    f.d.ownedWorkingSession = null; f.fm.observeWorkingState("worker", "process");
    expect(outbox.getWorkingState("worker").current.observation.sessionId).toBeNull();
    f.d.saveSessionId();
    expect(outbox.getWorkingState("worker").current.observation.sessionId).toBe("owned-session");
    const revision = outbox.getWorkingState("worker").revision;
    f.d.saveSessionId(); expect(outbox.getWorkingState("worker").revision).toBe(revision);
  });
  it("captures the task boundary before full shutdown closes the scheduler", async () => {
    const f = fixture(), outbox = f.fm.deliveryOutbox;
    // This scenario starts with current work, without a prior interruption.
    (outbox as any).db.prepare("UPDATE working_state_journal SET prior_json=NULL").run();
    f.fm.daemons.delete("general");
    f.d.stop = vi.fn(async () => { f.d.publishWorkingState("before_stop"); });
    vi.spyOn(f.fm.memoryPressure, "sample").mockReturnValue({ level: "normal" });
    f.d.instanceState = "working";
    await f.fm.stopAll();
    const prior = outbox.getWorkingState("worker")?.prior;
    expect(prior?.references).toEqual([{ kind: "task", id: f.card.uuid, version: f.card.version, status: "claimed" }]);
    expect(prior?.unavailable).toEqual([]); expect(f.d.stop).toHaveBeenCalledOnce();
  });
  it("publishes, revalidates a real claimed card, and dispatches one background-unknown advisory without a human turn", async () => {
    const f = fixture(); expect(f.fm.deliveryOutbox.workingRecovery.get("worker")?.outcome).toBe("deferred");
    await f.stable(); expect(f.fm.workingRecovery.stable()).toBe(true);
    expect(f.fm.workingRecovery.verdict(f.fm.deliveryOutbox.workingRecovery.get("worker"))).toMatchObject({ outcome: "ready", advisory: true });
    expect(f.fm.deliveryOutbox.workingRecovery.get("worker").outcome).toBe("admitted");
    const row = await f.dispatch(); expect(row).toBeDefined();
    expect(f.paste).toHaveBeenCalledOnce(); expect(f.enter).toHaveBeenCalledOnce();
    const text = f.paste.mock.calls[0][0]; expect(text).toContain("background state is unknown"); expect(text).toContain(f.card.uuid);
    expect(text).not.toContain("private task text"); expect(f.d.turnReplyGuard.snapshot()).toBeNull();
    expect(f.fm.deliveryOutbox.get(row.deliveryId).state).toBe("delivered"); expect(await f.dispatch()).toBeUndefined();
    expect(f.fm.deliveryOutbox.listPending().find((r: any) => r.targetInstance === "general")).toBeUndefined();
    expect(f.fm.eventLog.query({ instance: "worker", type: "working_state" }).some((e: any) => JSON.stringify(e).includes("advisory_background_unknown"))).toBe(true);
    expect(f.fm.deliveryOutbox.openReplyObligations("worker")).toEqual([]);
  });
  it.each(["known_background", "unknown_owner", "pressure", "opt_out"])("holds %s, preserving the episode until the condition clears", async condition => {
    const f = fixture();
    if (condition === "known_background") f.d.workingBackgroundObservation = true;
    if (condition === "unknown_owner") f.d.ownedWorkingSession = null;
    if (condition === "pressure") f.pressure("elevated");
    if (condition === "opt_out") f.fm.fleetConfig.instances.worker.resume_interrupted_work = false;
    await f.stable(); expect(await f.dispatch()).toBeUndefined(); expect(f.paste).not.toHaveBeenCalled();
    expect(f.fm.deliveryOutbox.workingRecovery.get("worker")?.outcome).toBe("deferred");
    expect(f.fm.deliveryOutbox.listPending().find((r: any) => r.targetInstance === "general")).toBeUndefined();
    f.d.workingBackgroundObservation = null; f.d.ownedWorkingSession = "owned-session"; f.pressure("normal");
    f.fm.fleetConfig.instances.worker.resume_interrupted_work = true;
    f.fm.workingRecovery.tick(); await vi.advanceTimersByTimeAsync(30_000); f.fm.workingRecovery.tick();
    expect(await f.dispatch()).toBeDefined(); expect(f.paste).toHaveBeenCalledOnce();
  });
  it("a hot per-instance opt-out holds an already admitted row, with no loss of the journal or duplicate admission", async () => {
    const f = fixture(); await f.stable(); const key = f.fm.deliveryOutbox.workingRecovery.get("worker").key;
    f.fm.fleetConfig.instances.worker.resume_interrupted_work = false;
    expect(await f.dispatch()).toBeUndefined(); expect(f.fm.deliveryOutbox.workingRecovery.get("worker").key).toBe(key);
    expect(f.fm.deliveryOutbox.getWorkingState("worker")).toBeDefined();
    f.fm.fleetConfig.instances.worker.resume_interrupted_work = true; expect(await f.dispatch()).toBeDefined();
    expect(f.paste).toHaveBeenCalledOnce();
  });
  it("its own real working observation during paste does not cancel the owned Enter", async () => {
    const f = fixture(); await f.stable();
    f.paste.mockImplementation(async (_text, options) => {
      f.d.applyInstanceStateSnapshot({ state: "working", observedAt: Date.now(), stateChangedAt: Date.now(), unchangedForMs: 0 });
      expect(options.guard()).toBe(true); return true;
    });
    const row = await f.dispatch(); expect(f.paste).toHaveBeenCalledOnce(); expect(f.enter).toHaveBeenCalledOnce();
    expect(f.fm.deliveryOutbox.get(row.deliveryId).state).toBe("delivered");
    expect(f.d.getWorkingRecoveryState().nativeWork).toBe(true);
  });
  it("rechecks the claimed task after admission and does not drive a completed card", async () => {
    const f = fixture(); await f.stable(); f.board.moveCard({ kind: "instance", name: "worker" }, f.card.code, "done", { result: "Fixture task complete; inert assertions checked." });
    expect(await f.dispatch()).toBeUndefined(); expect(f.paste).not.toHaveBeenCalled();
    expect(f.fm.deliveryOutbox.listPending().filter((r: any) => r.targetInstance === "worker")).toEqual([]);
  });
});

describe("M-4934 tmux recovery across a fleet update", () => {
  const id = "00000000-0000-7000-8000-000000000175";
  const pane = (file: string) => readFileSync(join(import.meta.dirname, "fixtures", file), "utf8");
  // Supply the selected launch plan, never the operator's real CLI configuration.
  const cases = [
    ["codex", CodexBackend, { resumedRollout: { id }, isolatedCodexHome: "scratch" }, pane("codex-audit-0175/01750/idle.pane.txt")],
    ["muse", MuseBackend, { launchedSessionId: id }, pane("muse-1.4.28-queue/idle-after-run.pane.txt")],
    ["grok", GrokBackend, { deliverySessionId: id }, pane("grok-1.0.112-audit/panes/main-idle.pane.txt")],
    ["opencode", OpenCodeBackend, { launchedSessionId: id }, pane("opencode-1.18.34-ready-after-tool-auto.pane.txt")],
    ["opencode2", OpenCode2Backend, { session: id }, pane("opencode2-2.5.1-idle-context.pane.txt")],
    ["kiro-cli", KiroBackend, { activeUi: "legacy", builtLaunch: { engine: "v1" }, activePlan: { mode: "resume", id } }, "51% !>"],
  ] as const;
  for (const [cli, Backend, plan, screen] of cases) {
    async function launch(previous: string | null) {
      const f = fixture(cli, previous);
      const b = Object.assign(Object.create(Backend.prototype), plan);
      const target = f.d.backend;
      target.workingSessionId = b.workingSessionId.bind(b);
      target.getSessionId = () => "unrelated-cwd-checkpoint";
      if (b.emptyRecoveryInput) {
        delete target.readInputRow;
        target.emptyRecoveryInput = b.emptyRecoveryInput.bind(b);
      } else target.readInputRow = b.readInputRow.bind(b);
      target.getReadyPattern = b.getReadyPattern.bind(b);
      f.d.tmux.capturePane.mockResolvedValue(screen);
      await f.d.trySpawn();
      expect(f.d.getWorkingStateObservation().sessionId).toBe(id);
      f.d.saveSessionId();
      expect(f.d.getWorkingRecoveryState().sessionId).toBe(id);
      return f;
    }
    it(cli + " resumes the same conversation and submits once", async () => {
      const f = await launch(id);
      await f.stable();
      await f.dispatch();
      f.fm.workingRecovery.tick();
      await f.dispatch();
      expect(f.paste).toHaveBeenCalledOnce();
      expect(f.enter).toHaveBeenCalledOnce();
    });
    it(cli + " never nudges a replacement session", async () => {
      const f = await launch("old-private-session");
      const info = vi.spyOn(f.fm.logger, "info").mockImplementation(() => {});
      await f.stable();
      expect(f.fm.deliveryOutbox.workingRecovery.get("worker").reason).toBe("session_changed");
      expect(f.fm.deliveryOutbox.listPending()).toHaveLength(0);
      const log = info.mock.calls.find((a: any[]) => a[1] === "Interrupted work recovery decision")?.[0];
      expect(log).toMatchObject({ previousSessionPresent: true, liveSessionPresent: true, sameSession: false });
      expect(JSON.stringify(log)).not.toContain(id);
      expect(JSON.stringify(log)).not.toContain("old-private-session");
    });
    it(cli + " never pastes over a draft", async () => {
      const f = await launch(id);
      const draft = screen.replace("Ask Codex to do anything", "draft").replace("51% !>", "51% !> draft").replace(/❯(?= *[│]?$)/m, "❯ draft")
        .replace(/\n  ┃\n  ┃\n  ┃\n/, "\n  ┃\n  ┃  draft\n  ┃\n");
      expect(draft).not.toBe(screen);
      if (cli === "muse") expect(f.d.backend.readInputRow(draft)?.text).toBe("draft");
      f.d.tmux.capturePane.mockResolvedValue(draft);
      await f.stable();
      expect(await f.dispatch()).toBeTruthy();
      expect(f.paste).not.toHaveBeenCalled();
    });
  }

  it("does not paste to a Codex pane that switched threads after admission", async () => {
    const f = fixture("codex", id);
    const backend = Object.assign(Object.create(CodexBackend.prototype), { isolatedCodexHome: "scratch" });
    f.d.recordWorkingSession(id);
    delete f.d.backend.readInputRow;
    f.d.backend.emptyRecoveryInput = backend.emptyRecoveryInput.bind(backend);
    f.d.backend.getReadyPattern = backend.getReadyPattern.bind(backend);
    const screen = pane("codex-audit-0175/01750/idle.pane.txt").replace(id, id.slice(0, -1) + "6");
    expect(backend.readRawPasteSession(screen)?.sessionId).toBe(id.slice(0, -1) + "6");
    f.d.tmux.capturePane.mockResolvedValue(screen);
    await f.stable();
    expect(await f.dispatch()).toBeTruthy();
    expect(f.paste).not.toHaveBeenCalled();
  });

  it("logs the missing side for a Claude child without guessing the prior session", async () => {
    const f = fixture("claude-code", null);
    await f.stable();
    const log = f.fm.eventLog.query({ instance: "worker", type: "working_state" })
      .find((e: any) => e.payload.reason === "session_unknown");
    expect(log.payload).toMatchObject({ previousSessionPresent: false, liveSessionPresent: true, sameSession: null });
    expect(f.fm.deliveryOutbox.listPending()).toHaveLength(0);
  });

  it("Muse pins the explicit resume argument and clears it on a fresh command", () => {
    const { dir } = fixture();
    const b = Object.assign(Object.create(MuseBackend.prototype), { instanceDir: dir, binaryPath: "muse" });
    writeFileSync(join(dir, "session-id"), id);
    const config = { instanceName: "worker", instanceDir: dir, workingDirectory: dir };
    expect(b.buildCommand(config)).toContain("resume " + id);
    expect(b.workingSessionId()).toBe(id);
    b.buildCommand({ ...config, skipResume: true });
    expect(b.workingSessionId()).toBeNull();
  });

  it("12-21 Antigravity --continue sends one card-only advisory, without inferring an id", async () => {
    const f = fixture("antigravity", null);
    f.d.backend.readInputRow = AntigravityBackend.prototype.readInputRow;
    f.d.backend.getReadyPattern = AntigravityBackend.prototype.getReadyPattern;
    f.d.tmux.capturePane.mockResolvedValue(pane("agy-1.3.1-idle-after-reply.pane.txt"));
    await f.d.trySpawn();
    await f.stable();
    const row = await f.dispatch();
    expect(row.payload.content).toContain("Advisory: AgEnD could not confirm this is the same conversation");
    expect(row.payload.content).toContain(f.card.uuid);
    expect(row.payload.content).not.toContain("private task text");
    f.fm.workingRecovery.tick();
    expect(f.fm.deliveryOutbox.listPending()).toHaveLength(0);
    expect(f.enter).toHaveBeenCalledOnce();
    const event = f.fm.eventLog.query({ instance: "worker", type: "working_state" })
      .find((e: any) => e.payload.outcome === "admitted");
    expect(event.payload).toMatchObject({ previousSessionPresent: false, liveSessionPresent: false,
      sameSession: null, reason: "advisory_session_unverified" });
  });

  it("does not turn a failed or fresh Antigravity launch into --continue", async () => {
    const f = fixture("antigravity", null);
    f.d.trySpawnInsideGate.mockResolvedValueOnce(false);
    await f.d.trySpawn();
    expect(f.d.getWorkingRecoveryState().unverifiedContinue).toBe(false);
    f.d.skipResume = true;
    await f.d.trySpawn();
    await f.stable();
    expect(f.fm.deliveryOutbox.listPending()).toHaveLength(0);
  });
});
